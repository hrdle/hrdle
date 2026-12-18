# ターミナル描画の作り直し — 調査と設計

ブランチ `exp/terminal-state-render` の調査結果。試作は `proto/` の下にある。

- `proto/cellwire/` は描画側を Hrdle から切り離したパッケージ（API と README あり、未公開）
- `proto/bench/` は計測ハーネス（`bun run-bench.ts`）と結果（`RESULTS.md`）
- `proto/research/` は Rex のデータ接続を調べたときの記録

## 1. 要点

1. **Rex は画面の「状態」を出せる。ただし差分としてではない。** データ接続
   （`rex.data.terminal.v1`）は、接続の最初に **libghostty-vt 公式のスナップショット
   （`GHOSTSNP`）** を 1 回送り、その後は PTY の生の出力をそのまま流す。セルの差分は
   流れない。スナップショットは Ghostty 公式の libghostty-vt（wasm）でそのまま復元できた。
   「スナップショット + 生の出力」をサーバ側の libghostty-vt に入れると、Rex と同じ画面を
   Hrdle のバックエンドが持てる。
2. **今の Hrdle は「生の出力を xterm.js で解釈」ではない。** 出力はきっかけとして使うだけで、
   1 ペインにつき最大 5 回/秒、Rex に `format vt` で**スクロールバックごと画面全体**を読み
   直させ、その文字列を JSON で送っている。ブラウザ側はそれを VT に組み直して xterm.js に
   書く。
3. **今の作りには不具合がある（計測中に見つかった）。** スクロールバックが約 1MB を超えると
   Rex の `format` が `too_large`（応答 1MiB 上限）で失敗し、`readScreen` が null を返すので
   **そのペインの画面が更新されなくなる**。本番の Rex 1.0.1 で、自分の検証用セッションに
   `seq 1 200000` を流して再現した（`control response exceeds 1048576 bytes`）。
   再接続しても最初の 1 枚が描けない。これは移行とは別に、すぐ直す価値がある（§10 の手順 0）。
4. **試作（cellwire）は動いた。** サーバ側に公式 libghostty-vt（wasm、vt-1.1.0 を
   ゼロからビルド）を置き、変わったセルだけをバイナリで送り、ブラウザは WebGPU（無ければ
   Canvas 2D）で描く。5 つの録画（大量出力・全画面更新・htop・claude・日本語と絵文字）を
   1 フレームずつ再生しても、ブラウザ側の画面は libghostty-vt の画面とセル単位で一致し、
   計測の全 81 回で Rex の `format text` とも一致した。ハードウェアの WebGPU で描いた画面
   （日本語、絵文字の ZWJ・国旗・肌の色、罫線、色、太字、下線、カーソル）と、Canvas 2D の
   代替を agent-browser で、それぞれスクリーンショットで確かめた（§11）。
5. **数字（§6）：** 今の作りと比べると、通信量は 1/6〜1/11（全画面更新は 7 割）、
   描画 1 回の p95 は 0.6〜2.7ms。box を 32 並べると、xterm 側は WebGL コンテキストを 16
   失い CPU 150%・フレーム落ち 35〜52 回、cellwire は CPU 25%・フレーム落ち 0。
   ただし**生の出力をそのまま送るのと比べると、htop と日本語ではバイト数が多い**
   （約 2 倍と 1.2 倍。deflate を付ければ数 KiB の差）。そして**コストはサーバに移る**
   （全画面 16 box でサーバ CPU 82%）。

## 2. 今の流れ（Rex → Hrdle → ブラウザ）

```
agent --PTY--> Rex ──(データ接続: GHOSTSNP + 生の出力)──> RexPaneStream
                                                          │ 出力は「何か変わった」の合図としてだけ使う
                                                          v
                         schedulePush（50ms 待って、最短 200ms 間隔）
                                                          │
           Rex: format {format:'vt', extra_cursor:true} + size + modes   ← 毎回スクロールバックごと
                                                          v
             PaneViewport JSON {lines[], cursor, modes, historySize, offset, atTail}
                                                          │ /ws/mux（テキスト、圧縮なし）
                                                          v
   viewportToVTSequence → term.write（xterm.js 6、scrollback 0、WebGL addon、Unicode 11）
```

| 何を | どこで |
|---|---|
| データ接続の受け取り。WELCOME と GHOSTSNP を捨て、出力を `onFrame` に渡す | `backend/src/services/backend/rex-transport.ts:129-132` |
| 画面の読み取り（`format vt` + `size` + `modes`）。最後の `rows` 行だけ使う | `rex-transport.ts:277` `readScreen`、`:174` `parseScreen` |
| 出力が来たら push を予約 | `backend/src/services/control-session.ts:415` |
| viewport の組み立て。offset>0 は `read 'recent'`（最大 1000 行） | `control-session.ts:1276` `captureViewport`、`:35` `READ_CAP` |
| push の間隔（50ms / 200ms）と JSON 送信 | `backend/src/routes/mux/viewport-push.ts:7,14,57` |
| JSON → VT 文字列（ライトモードは色を調整） | `frontend/src/utils/viewport-render.ts:14`、`light-truecolor.ts` |
| xterm.js の設定、WebGL context loss 時の作り直し | `frontend/src/components/Terminal.tsx:373`、`:449` 付近 |
| スクロール（サーバに offset を聞き、届くまで手元の行をつなぐ） | `frontend/src/utils/pane-viewport-store.ts` |

- **再接続：** subscribe するとすぐ 1 枚目の viewport を送る。画面全体の JSON 1 通。
- **スクロールバック：** ブラウザは持たない（`scrollback: 0`）。スクロールすると offset を
  サーバに聞き、サーバは `read 'recent'` でスクロールバックを読み直して切り出す。
- **リサイズ：** レイアウトはサーバの分割木で決まり、ペインの PTY を個別にリサイズする。
  ブラウザは `setExactSize()` で合わせる。

## 3. Rex のデータ接続が出すもの

`rex api describe data.connect`、`help.all`（`proto/research/help-all.json`）、実際に流れた
フレーム（`proto/research/frames-*/`）で確認した。

1. `data.connect {session_id, block_id, data_ref_id:'terminal', subprotocol:'rex.data.terminal.v1'}`
   でチケットをもらい、`/api/data` に WebSocket を張って `[0x01, チケット]` を送る。
2. 返ってくるのは WELCOME（先頭 `0x81`、32 バイト）、次に **GHOSTSNP** のスナップショット
   1 つ、その後は PTY の生のバイト列（細かく分かれて届く）。
3. GHOSTSNP は libghostty-vt の `src/terminal/snapshot/envelope.zig` の形式（magic
   `GHOSTSNP`、envelope version 1）。公式 wasm の `ghostty_snapshot_decoder_*` で復元でき、
   80x24・カーソル (59,0)・プロンプト行まで戻った。
4. **スナップショットにはスクロールバックも入っていて、長いと何通にも分かれる。**
   自分の検証用セッション（`seq 1 200000` の後）では 1,255,619 バイト、64KiB ずつ 20 通に
   分かれて届いた。終わりは中身のレコード（タグ・長さ・CRC）を辿って FINISH を見つけるしか
   分からず、**同じ通の FINISH の後ろに出力が続いていることがある**（1,720 バイトの通の
   うち、スナップショットは 1,603 バイトで、残り 117 バイトは出力だった）。
   `cellwire/src/server/snapshot-reader.ts` がこれを切り出す。
5. **スナップショットは「今の画面」→ READY → 「スクロールバック（新しい順）」の順に並ぶ。**
   上の例では READY までが 23,140 バイト。画面だけなら 1.9〜3.4ms、2.9MB で復元でき、
   スクロールバックを全部（141,725 行）戻すと 38〜47ms、**wasm のメモリ 70MB**。
   公式の圧縮オプション（`COMPRESS_HISTORY`）は wasm32 のビルドでは効かなかった。
   新しい行から決まった行数だけ戻せる（`historyRows`）：1 万行で 9.1ms、8.9MB。
6. 今の Hrdle（`RexPaneStream`）は先頭が `GHOSTSNP` の 1 通だけを捨てるので、2 通目以降の
   スナップショットの断片を「出力」として `onFrame` に渡している。今は出力を合図としてしか
   使っていないので画面は壊れないが、カーソルと代替画面の推定（`ControlSession` が出力を
   走査している）はスナップショットのバイナリを読んでいる。
7. `help.all` にこのワイヤ形式の説明は無い。ブロックのメソッドで状態に近いのは `format`
   （text / html / vt、スクロールバック込み、1 応答 1MiB まで、超えたら `max_bytes` と
   `blob_read` で分けて読む）、`size`、`modes`。**変わった所だけを返す API は無い。**

Rex に入れてほしいもの（理想）：

- データ接続の新しいサブプロトコル（例 `rex.data.screen.v1`）で、Rex が持っている画面から
  **クライアントごとの差分**（セル、スクロール量、カーソル、モード）を流す。mosh と同じく
  「クライアントが受け取ったと返したもの」との差を送る。cellwire の `ScreenEncoder` と
  `CellwireStream` がちょうどその形で、Rex 側に同じものがあれば Hrdle のバックエンドの wasm
  は要らなくなる。
- 少なくとも、スクロールバックの行に**単調に増える番号**を付けて「N 行目から M 行」を読める
  ようにする（今は `format` がスクロールバック全体を返すだけで、1MiB を超えると分割読みが要る）。

それまでは **Hrdle のバックエンドが libghostty-vt を持つ**（試作はこちら）。
GHOSTSNP から始めるので、接続した時点の Rex の画面と完全に一致し、その後は同じ出力を同じ
ライブラリで解釈するのでずれない。Rex 自体が libghostty-vt で状態を持っているので、
解釈の違いが出にくい組み合わせになる。

## 4. 試作の作り（cellwire）

```
Rex データ接続 ─ GHOSTSNP ─> LibGhosttyVt.restore()   （ブロックごとに wasm インスタンス 1 つ）
               ─ 生の出力 ─> VtTerminal.write()
                                   │  render state の dirty 行だけ読む
                                   v
                 ScreenEncoder（クライアントに送った画面の影を持ち、違うセルだけ書く）
                                   │  CellwireStream: ack で歩調を合わせる（未 ack 2 枚、最短 16ms）
                                   v
               バイナリ WS ──> CellGrid.apply() ──> GpuView（WebGPU） / Canvas2DView
                                   ^                       │
                                   └──── ack {seq} ────────┘
```

### 送るデータの形

詳細は `proto/cellwire/src/protocol.ts` の先頭コメント。

- **FRAME**：ヘッダ 27 バイト（種類、フラグ、seq、桁数・行数、カーソル、スクロールバック
  の行数、既定の前景・背景色）、このフレームで初めて使うスタイル、スクロール量、変わった
  セルの連なり（行、桁、セル列）。キーフレームは全行を含む。
- **セル列**は同じスタイルの区切りで、ASCII の連なりは UTF-8 そのまま（1 セル 1 バイト）、
  全角の連なり、書記素クラスタ（絵文字の ZWJ 列、国旗、肌の色）、全角の右半分、1 セルだけ
  の場合はコードポイント 1 つ。
- **スタイル**は接続ごとの表（前景、背景、属性で 7 バイト）。セルは小さい番号で指す。
  キーフレームで表を作り直す。
- **スクロール**は、行のハッシュを比べて「上に N 行ずれた」と分かれば、スクロール量 +
  新しい行だけを送る（`seq` を流したときに効く）。
- **歩調合わせ**：未 ack が 2 枚あるとサーバは待ち、その間の出力は次の 1 枚にまとめる。
  遅い回線では古い画面の列ではなく、新しい画面が少なく届く。
- クライアントからは JSON で `ack`、`keyframe`、`history`、（アプリが中継する）`input`、`resize`。

### 描画

- `CellwireGpu` は 1 ページに GPU デバイス 1 つ。`renderAll()` は変わった box をすべて
  1 つのコマンドエンコーダに積み、submit は 1 回。box ごとにキャンバスはあるが、WebGL
  コンテキストを box の数だけ作らない（Chrome は 16 で古いものから捨てる）。
- グリフはブラウザのフォント（日本語と絵文字もシステムのフォント）で 1 回だけラスタライズ
  し、2048² のアトラスに置く。全角は 2 セル分の枠。絵文字はカラーのまま描く。
- 反転、太字、斜体、薄字、不可視、下線、取り消し線、カーソルに対応。

## 5. 計測の方法

`proto/bench/run-bench.ts` 1 本で繰り返せる（`--repeat 3`、`--only <場面>`、
`--modes viewport,raw,cellwire`）。

- **Rex はハーネス専用のものを起こす**（`rex server run --listen unix://bench/run/rex.sock
  --state-dir ... --config ...`、環境変数は最小限）。ユーザーの Rex とセッションには触らない。
- **同じ入力：** 録画（`bench/rec/*.rec`、120x36 で `record.ts` が録ったチャンクと時刻）を、
  box ごとに Rex のブロックの中で `replay.ts` が元の時間どおりに書く。全 box が準備できて
  から一斉に始める。
- **3 つの作り：**
  - `viewport` — 今の Hrdle。Hrdle 自身の `rexTransport.readScreen` を呼び、同じ 50ms /
    200ms の間隔で PaneViewport JSON を送り、ブラウザは `viewportToVTSequence` で
    xterm.js（WebGL）に書く。
  - `raw` — 生の出力をそのまま送り、ブラウザの xterm.js（WebGL）が解釈する。最初の状態は
    `format vt`（分割読み）。ユーザーが言う「今の作り（生の出力を xterm.js で解釈）」はこちら
    に当たる。
  - `cellwire` — 新しい作り。
- **ブラウザ：** Playwright の Chromium（ヘッドレス）を Vulkan で起動し、このマシンの GPU
  （AMD Renoir、RADV）で WebGL も WebGPU もハードウェアで動かす。1 box は 1200x800、
  16/32 box は 4 列に並べてフォント 7px。
- **測るもの：** ブラウザが受け取ったバイト数とメッセージ数、1 回の描画にかかった時間
  （xterm は内部の `_renderRows`、cellwire は `renderAll`）、requestAnimationFrame の間隔
  （25ms を超えたら 1 回のフレーム落ち）、ブラウザの全プロセスの CPU と RSS（`/proc`）、
  CDP の main thread 時間と JS ヒープ、サーバと Rex の CPU、Rex への読み取り回数、WebGL
  context lost の回数、終わった時点の画面が Rex の `format text` と一致したか、
  再接続（全 box を張り直して最初の 1 枚が描けるまでのバイト数と時間）。

## 6. 計測結果

`proto/bench/RESULTS.md`（生の表）と `proto/bench/results/2026-12-18T08-50-16-681Z.json`（全 81 回分）。
各ケース 3 回の中央値。「今」は今の Hrdle（PaneViewport JSON → xterm.js）、「raw」は生の出力 → xterm.js、
「cellwire」が新しい作り（ハードウェア WebGPU）。受信 KiB はブラウザが受け取った合計
（再生時間 + 2.5 秒の間）。画面一致は終わった時点の画面が Rex の `format text` と同じだった box の数（3 回分の合計）。

| 場面 | box | 作り | 受信 KiB | 描画 p95 ms | フレーム落ち | ブラウザ CPU % | main thread ms | JS ヒープ MB | サーバ CPU % | Rex CPU % | 画面一致 | 再接続 KiB | WebGL lost |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| bulk | 1 | 今 | 0.6 | 8.30 | 0 | 6 | 41 | 4.2 | 1.0 | 7.8 | 0/3 | 0.0 | 0 |
| bulk | 1 | raw | 2,303.5 | 7.70 | 1 | 30 | 303 | 4.4 | 1.3 | 7.4 | 3/3 | 841.8 | 0 |
| bulk | 1 | **cellwire** | 3.8 | 6.30 | 0 | 6 | 52 | 3.2 | 5.0 | 7.0 | 3/3 | 4.5 | 0 |
| fullscreen | 1 | 今 | 5,150.4 | 15.10 | 1 | 21 | 1,079 | 6.8 | 2.2 | 6.8 | 3/3 | 0.9 | 0 |
| fullscreen | 1 | raw | 14,104.5 | 4.60 | 2 | 32 | 1,822 | 8.7 | 1.3 | 4.1 | 3/3 | 0.4 | 0 |
| fullscreen | 1 | **cellwire** | 3,709.2 | 0.60 | 0 | 16 | 483 | 3.4 | 18.8 | 4.2 | 3/3 | 4.5 | 0 |
| htop | 1 | 今 | 677.1 | 3.20 | 0 | 7 | 365 | 6.1 | 1.0 | 2.0 | 3/3 | 10.7 | 0 |
| htop | 1 | raw | 63.7 | 2.80 | 0 | 7 | 337 | 5.4 | 0.2 | 0.5 | 3/3 | 6.9 | 0 |
| htop | 1 | **cellwire** | 118.7 | 0.90 | 0 | 5 | 251 | 3.5 | 1.5 | 0.5 | 3/3 | 5.2 | 0 |
| claude | 1 | 今 | 319.6 | 5.00 | 0 | 7 | 490 | 4.8 | 0.5 | 1.5 | 3/3 | 5.9 | 0 |
| claude | 1 | raw | 103.4 | 4.20 | 0 | 7 | 503 | 5.5 | 0.3 | 0.5 | 3/3 | 5.2 | 0 |
| claude | 1 | **cellwire** | 49.8 | 1.80 | 0 | 6 | 365 | 3.1 | 1.0 | 0.5 | 3/3 | 6.8 | 0 |
| cjk | 1 | 今 | 395.4 | 4.80 | 0 | 7 | 358 | 6.3 | 1.0 | 3.0 | 3/3 | 6.9 | 0 |
| cjk | 1 | raw | 30.2 | 1.70 | 0 | 12 | 654 | 6.1 | 0.5 | 1.1 | 3/3 | 32.9 | 0 |
| cjk | 1 | **cellwire** | 35.6 | 0.80 | 0 | 11 | 420 | 4.0 | 4.2 | 1.1 | 3/3 | 6.7 | 0 |
| claude | 16 | 今 | 5,114.2 | 1.60 | 0 | 15 | 1,228 | 10.7 | 2.9 | 14.9 | 48/48 | 94.6 | 0 |
| claude | 16 | raw | 1,654.5 | 1.60 | 0 | 15 | 1,108 | 9.0 | 1.0 | 3.7 | 48/48 | 82.9 | 0 |
| claude | 16 | **cellwire** | 795.7 | 2.70 | 0 | 13 | 732 | 3.9 | 6.3 | 4.0 | 48/48 | 109.2 | 0 |
| htop | 16 | 今 | 10,834.2 | 1.00 | 0 | 23 | 1,499 | 7.8 | 4.5 | 20.5 | 48/48 | 170.9 | 0 |
| htop | 16 | raw | 1,019.8 | 1.30 | 0 | 14 | 871 | 7.7 | 0.9 | 3.0 | 48/48 | 110.4 | 0 |
| htop | 16 | **cellwire** | 1,898.9 | 1.60 | 0 | 14 | 655 | 3.0 | 10.2 | 3.5 | 48/48 | 83.6 | 0 |
| fullscreen | 16 | 今 | 82,104.0 | 5.00 | 89 | 110 | 5,813 | 35.4 | 17.3 | 74.4 | 48/48 | 13.9 | 0 |
| fullscreen | 16 | raw | 225,671.4 | 2.30 | 97 | 134 | 9,097 | 13.1 | 8.5 | 40.7 | 48/48 | 6.6 | 0 |
| fullscreen | 16 | **cellwire** | 13,267.5 | 1.00 | 0 | 28 | 999 | 3.2 | 82.4 | 42.9 | 48/48 | 72.1 | 0 |
| htop | 32 | 今 | 21,668.3 | 21.10 | 52 | 147 | 14,702 | 12.3 | 7.6 | 31.6 | 96/96 | 341.8 | 16 |
| htop | 32 | raw | 2,039.6 | 22.80 | 35 | 150 | 15,762 | 9.0 | 1.3 | 4.6 | 96/96 | 220.8 | 16 |
| htop | 32 | **cellwire** | 3,797.4 | 1.40 | 0 | 25 | 1,122 | 3.1 | 18.8 | 6.4 | 96/96 | 167.2 | 0 |

録画の長さ：bulk 0.2 秒、fullscreen 10 秒、htop 14 秒、claude 21 秒、cjk 13 秒。

### 読み方

- **今の作りとの比較（同じ「サーバが画面を持つ」型どうし）：** cellwire は通信量が
  claude で 1/6、htop で 1/6、日本語で 1/11、全画面更新で 7 割、16 box の claude で 1/6、
  全画面 16 box で 1/6。しかも今の作りは 1 秒に最大 5 枚しか送らない（途中の画面は捨てて
  いる）のに対し、cellwire は最大 60 枚近く送ってこの量。Rex の CPU は、今の作りが毎回
  スクロールバックごと読み直すぶん高い（全画面 16 box で 74% → 43%、htop 16 box で
  21% → 3.5%）。
- **raw（生の出力を xterm で解釈）との比較：** 大量出力（1/600）、全画面更新（1/4〜1/17）、
  claude（約半分）では cellwire が少ない。**htop（約 2 倍）と日本語（約 1.2 倍）では
  raw の方が少ない。** 生の出力が数バイトのカーソル移動と書き換えで済む場面では、
  セルの連なりを送る方が大きくなる。
- **描画時間：** cellwire の 1 回の描画（全 box をまとめた `renderAll`）の p95 は
  0.6〜2.7ms。xterm（`_renderRows`）は 1 box で 1.7〜15ms。全画面更新で今の作りは 15ms。
- **box を並べたとき：** 32 box では xterm の 2 つの作りは **WebGL コンテキストを 16 失い**
  （Chrome の上限）、ブラウザ CPU 147〜150%、描画 p95 21〜23ms、フレーム落ち 35〜52 回。
  cellwire は GPU デバイス 1 つで、CPU 25%、p95 1.4ms、フレーム落ち 0。全画面 16 box でも
  xterm 側は 89〜97 回落ち、cellwire は 0。
- **ブラウザのメモリ：** JS ヒープは cellwire が 3〜4MB で、xterm 側の 4〜35MB より小さい
  （32 box で 3.1MB 対 9〜12MB）。ブラウザ全体の RSS はヘッドレス Chromium 全体の値で、
  1 box ではほぼ同じ（約 1.1GB）、32 box で xterm 側 2.2〜2.4GB に対し cellwire 1.1GB。
- **コストはサーバに移る：** サーバの CPU は cellwire が一番高い（全画面 16 box で 82%、
  htop 32 box で 19%）。libghostty-vt の解釈と、送った画面との比較の分。1 フレームの作成は
  1 box で p50 0.2〜3.5ms、p95 0.9〜5ms（下の表）。
- **再接続：** cellwire はキーフレーム 1 枚（1 box で 4.5〜6.8KiB）。raw はスクロール
  バックごと送るので大量出力の後は 842KiB。今の作りは大量出力の後は**描けない**
  （bulk の「画面一致 0/3」と再接続 0KiB はこれ。§1-3）。複数 box の再接続時間（2〜5 秒）は
  3 つの作りとも同じくらいで、計測の作りに原因がありそうなので表に入れていない。
- **画面の一致：** 今の作りの bulk を除き、81 回すべての box で Rex と一致した。

### per-message deflate を付けたら（録画から計算）

`proto/bench/wire-size.ts`。cellwire は 16ms ごとに 1 枚にまとめた場合。Hrdle の WebSocket は
今、圧縮していない。

| 場面 | raw | raw + deflate | cellwire | cellwire + deflate | 1 フレームの作成 p50 / p95 / 最大 ms |
|---|---:|---:|---:|---:|---|
| htop | 63.7 KiB | 11.1 KiB | 123.0 KiB | 19.5 KiB | 1.01 / 2.66 / 7.34 |
| claude | 103.4 KiB | 10.8 KiB | 53.9 KiB | 9.3 KiB | 0.18 / 0.92 / 2.58 |
| cjk | 29.9 KiB | 4.6 KiB | 39.8 KiB | 6.3 KiB | 1.02 / 1.34 / 3.14 |
| fullscreen | 13.8 MiB | 2.0 MiB | 3.6 MiB | 512 KiB | 3.53 / 5.03 / 9.46 |
| bulk | 2.0 MiB | 648 KiB | 10.7 KiB | 2.8 KiB | 0.92 / 1.99 / 1.99 |

deflate を付けると htop と日本語の差は数 KiB に縮む。スマホの回線向けには付ける価値がある
（ブラウザ側の展開の CPU は測っていない）。

### 遅延

- 今の作り：出力から最短 50ms 待ち、前回から 200ms 空くまで待ち、Rex に全画面を読ませて
  から送る。最悪 200ms + Rex の読み取り。
- cellwire：未 ack が 2 枚未満なら最短 16ms 間隔で送る。足されるのはフレーム作成の
  1〜5ms。回線が遅いときは ack が遅れるぶん送る間隔が広がり、古い画面の列が溜まらない。
- 試作は同じマシンの中で測ったので、実際の回線での体感は測っていない。


## 7. 再接続

- **今：** 画面全体の JSON 1 通（120x36 で数 KB〜十数 KB）。ただしスクロールバックが
  1MiB を超えたブロックでは読めず、描けない（§1-3）。
- **cellwire：** サーバは画面の状態を持っているので、新しい接続にはキーフレーム 1 枚を
  送るだけ。Rex に何も聞かない。ブラウザが前の接続の画面を持っていれば、その seq を言って
  差分だけにすることもできる（未実装。キーフレームで十分小さい）。
- **バックエンドの再起動：** Rex にデータ接続を張り直すと GHOSTSNP がもう一度来るので、
  そこから作り直せる。Rex の再起動も同じ。

## 8. スクロールバック

- サーバの libghostty-vt がスクロールバックを持つ（試作は 10,000 行）。ブラウザは
  `history {start, count}` で必要な行だけもらい、手元に最大 5,000 行置く。スクロールで
  画面外に出た行は、ブラウザ側でも自動で履歴に積む。
- 今の `read 'recent'`（1000 行まで、毎回全体を読む）より軽く、上限も無くなる。
- **未解決：** 行の番号を「いま持っている一番古い行を 0」としているので、上限で古い行が
  捨てられると番号がずれる。単調に増える行番号（通し番号）を持たせる必要がある。
- GHOSTSNP にはスクロールバックが入っている（§3）。全部戻すとメモリが大きいので、
  バックエンドは新しい方から決まった行数（例 1 万行、約 9MB）だけ戻し、それより古い行は
  必要になったときに Rex の `format` を分割読みする（Rex に範囲読みが入るまで）。

## 9. 選択とコピー、IME、入力

キャンバスの上に DOM を重ねる。ターミナルの中身の描画だけを GPU に任せ、文字を扱う所は
DOM のまま、という分け方。

- **選択とコピー：** `GpuView.cellAt(x, y)` でポインタ位置をセルにし、選択範囲は DOM の
  半透明の四角で描く。テキストは `CellGrid.textRange()`（全角の右半分と書記素クラスタを
  正しく扱う）。今の `SelectionOverlay` と `useSelectionMode` はセル座標で動いているので、
  計測元を xterm の `_core` から `GpuView` に替えるだけで済む見込み。
- **IME：** 隠した `<textarea>` をカーソルのセルの位置に置き、`compositionstart/update/end`
  を受ける。変換中の文字列はその textarea（または DOM の下線付きスパン）でカーソル位置に
  出す。今の xterm も同じ仕組みなので、挙動はそろえやすい。モバイルのソフトキーボードと
  入力欄（`InputBar`、`Keyboard`）は今のまま使える。
- **キー入力：** xterm.js がしていたキー → バイト列の変換（矢印、Ctrl、Alt、アプリケーション
  カーソルモード、bracketed paste、Kitty キーボード）を自前で持つ必要がある。
  libghostty-vt には公式のキーエンコーダ（`ghostty_key_encoder_*`）があるので、それを
  ブラウザ側で使う（render-state 抜きの小さいビルドで足りる）か、サーバ側で使う。
- **マウス：** モード（`MOUSE_TRACKING`）はフレームのフラグで届く。SGR のマウス報告を作る
  のは小さい。
- **リンク：** 今の `terminal-links.ts` は行のテキストから作っているので、`CellGrid.rowText()`
  に替えれば動く。OSC 8 のハイパーリンクは未対応。

## 10. モバイル

- **Pad 6S Pro（Snapdragon 8 Gen 2、Adreno 740、Android 14）の WebGPU は測っていない。**
  端末に触れていない。Chrome は Android 12 以降の Qualcomm / ARM GPU で WebGPU を既定で
  有効にしている（Chrome 121 から）ので、動く見込みは高いが、確かめるまでは「見込み」。
  確かめ方：端末の Chrome で `proto/bench` の計測ページを開くか、
  `navigator.gpu.requestAdapter()` を評価する（`chrome-debug` スキル）。
- 描画側は box の数が増えても GPU デバイス 1 つ、submit 1 回なので、モバイルで一番効くのは
  「WebGL コンテキストの上限と、その再作成のちらつき」が無くなる点。
- 帯域：スマホ回線では、今の「全画面 JSON を 5 回/秒」より、変わった所だけの方がずっと
  少ない（§6）。per-message deflate を付ければさらに 1/4〜1/7（§6 の表の下）。

## 11. WebGPU が無いとき

`CellwireGpu.create()` は WebGPU が無いと null を返し、同じ `CellGrid` を
`Canvas2DView`（実装済み、dirty 行だけ描き直す）で描く。Canvas 2D でも、ブラウザで端末を
解釈しない、送る量が少ない、という利点はそのまま残る。

- WebGPU の無い環境：古い Safari（iOS 26 より前）、Firefox の一部、Linux の Chrome の一部。
- **ソフトウェアの WebGPU（GPU の無いヘッドレス Chromium、agent-browser の `--webgpu`）では
  試作は正しく描けなかった**（背景だけ、または白い四角）。エラーは出ず、原因は突き止めて
  いない。ハードウェアの WebGPU（このマシンの AMD GPU、Vulkan）では正しく描ける。
  `navigator.gpu` があっても描けない環境があるので、起動時に 1 文字描いて読み戻す自己診断を
  して、だめなら Canvas 2D に切り替える仕組みが要る（未実装）。
- 試作の Canvas 2D は下線を描いていない（未実装）。
- WebGL2 版を書く選択肢もあるが、box ごとにコンテキストが要る問題が戻るので、優先度は低い。
- 試作の Canvas 2D は、グリフを毎回 `fillText` している。WebGPU と同じアトラスを
  `drawImage` で使えば速くなる（未実装）。

## 12. libghostty-vt（公式）を wasm で使う

ghostty-web には依存しない（v0.4.0、2025 年 12 月で止まっている）。Ghostty 公式の
libghostty-vt を、公式のソースからこのリポジトリのスクリプトでビルドする。

### ビルド

```bash
cd proto/cellwire
bun run build:wasm         # scripts/build-libghostty-vt.sh
# = git clone --depth 1 --branch vt-1.1.0 https://github.com/ghostty-org/ghostty
#   zig build -Demit-lib-vt -Dtarget=wasm32-freestanding -Doptimize=ReleaseSmall
```

- Zig 0.17.0 以上が要る（このマシンは 0.17.1）。
- `VT_FEATURES=-all,+render-state` で render state だけの小さいビルド。
- 公式がビルド済みの wasm を `release.files.ghostty.org/libghostty-vt/<版>/` に minisign の
  署名付きで出している。CI ではそちらを検証して使うのが早い。
- SIMD128 を使うので、ブラウザで動かすなら Chrome 91、Firefox 89、Safari 16.4 以上。
  （試作はサーバ側の Bun で動かしている。）

### 大きさ（vt-1.1.0、ReleaseSmall、実測）

| ビルド | そのまま | gzip -9 | brotli -q11 | ビルド時間 |
|---|---|---|---|---|
| 全部入り | 969,905 B | 314,358 B | 245,705 B | 2 分 33 秒 |
| render state だけ | 639,361 B | 185,450 B | 143,631 B | 30 秒 |
| （参考）ghostty-web 0.4.0 の wasm | 423,045 B | | | |

`wasm-opt -O3` でさらに 1 割ほど縮む。試作はサーバ側で使うので、ブラウザの読み込み量には
入らない。

### ライセンス

- libghostty-vt：MIT（"Mitchell Hashimoto, Ghostty contributors"）。
- リンクされるもの：highway（Apache-2.0 または BSD-3-Clause）、simdutf（Apache-2.0
  または MIT）、translate_c（MIT）、uucode（MIT かつ Unicode-3.0）、wuffs（Apache-2.0
  または MIT）。aro はビルド時だけ。
- どれも Hrdle の配布に支障は無い。配布物に MIT と Unicode-3.0 の表記を入れる。

### API の安定性

- `vt-1.0.0` から semver。CI で ABI のゴールデン（wasm を含む）を照合している。
  試作は 1.1.0 の公開 C API だけを使っている（`ghostty_terminal_*`、`ghostty_render_state_*`、
  `ghostty_grid_ref_*`、`ghostty_formatter_*`、`ghostty_snapshot_decoder_*`）。
- **ABI の約束の外にあるもの：**
  - `GhosttyCell` の生のビット配置。試作は `ghostty_type_json`（ライブラリ自身が出す型の
    説明）から読むので、配置が変わっても追従する。
  - **スナップショットの形式**（「ライブラリとは別に版を持ち、ABI の約束に含まない」と
    明記）。Rex と Hrdle の libghostty-vt の版が離れると、GHOSTSNP が読めなくなる
    おそれがある。envelope の version を見て、読めなければ `format vt` の分割読みで
    初期化する逃げ道を用意する。
- 試作で分かった注意：1 つの wasm インスタンスに複数の端末を作らない（ghostty-web では
  メモリが壊れた）。公式版でも、端末ごとにインスタンスを分けている。1 端末あたり 2〜2.5MB。

## 13. 段階的な移行

| 段階 | 中身 | 見積もり | 外から見える変化 |
|---|---|---|---|
| 0 | `readScreen` を 1MiB で失敗しないようにする（`max_bytes` + 末尾だけ読む、または `read 'visible'`） | 0.5 日 | 大量出力の後に固まらない |
| 1 | バックエンドがブロックごとに libghostty-vt を持つ（GHOSTSNP + 生の出力）。`captureViewport` を Rex への `format` ではなく手元の状態から作る。プロトコルとブラウザは今のまま | 3〜5 日 | Rex への読み取りがほぼ無くなる。push を 5 回/秒より速くできる |
| 2 | `/ws/mux` に cellwire のバイナリフレームを足し、ブラウザに `CellGrid` + Canvas 2D / WebGPU の描画を入れる（機能フラグ）。DOM の選択・IME・キー入力・マウス・リンク・ライトモードの色調整・フォントの読み込み・DPR・リサイズ | 2〜3 週間 | フラグを入れた人だけ新しい描画 |
| 3 | スクロールバックを `history` に置き換え、一覧のサムネイルを同じ GPU デバイスで描く。xterm.js を外す | 1〜2 週間 | 一覧が軽い、コンテキスト上限が無い |
| 4 | Rex に差分のサブプロトコルが入ったら、バックエンドの wasm を外して中継だけにする | Rex 次第 | バックエンドの CPU とメモリが減る |

段階 1 だけでも、Rex の負荷、不具合、push の間隔の問題は片付く。段階 2 からが描画の作り
直し。

## 14. ghostty-web を中間段階にする案との比較

| | ghostty-web を挟む | cellwire（本案） |
|---|---|---|
| 何をするか | xterm.js を ghostty-web（xterm 互換 API、libghostty の wasm、Canvas 2D）に差し替える | ブラウザは解釈せず、サーバから届いたセルを描くだけ |
| 端末の解釈 | ブラウザ | サーバ（いずれ Rex） |
| Rex の画面とのずれ | 起こりうる（解釈が 2 か所） | 起こらない（GHOSTSNP から同じライブラリ） |
| 保守 | v0.4.0（2025-12）で止まっている。coder のフォークに独自の export | 公式の libghostty-vt（semver、ABI 照合） |
| 複数の端末 | 1 インスタンスに複数作るとメモリが壊れた。大量出力の後 1 端末 13.6MB | 端末ごとにインスタンス、1 端末 2〜2.5MB |
| 描画 | 端末ごとに Canvas 2D | GPU デバイス 1 つ、submit 1 回 |
| 移行の手間 | API が xterm 互換なので小さい | 選択・IME・キー入力を作る分大きい |

ghostty-web を挟んでも、得られるのは「xterm.js と別の解釈器」だけで、今の
「全画面 JSON を 5 回/秒」という送り方も、ブラウザで解釈するという前提も変わらない。
依存先にしない方針もあり、**中間段階としては採らない**。代わりに段階 1（バックエンドに
公式 libghostty-vt）が、同じ「Ghostty の解釈に寄せる」効果を、ブラウザを触らずに得る
中間段階になる。

## 15. リスク

- **スナップショットの形式が ABI の外：** Rex と Hrdle の libghostty-vt の版がずれると
  GHOSTSNP が読めなくなるかもしれない。版を見て、だめなら `format vt` で初期化する。
- **バックエンドのメモリと CPU：** ブロックごとに wasm 2〜3MB、スクロールバック 1 万行で
  約 9MB、14 万行を全部戻すと 70MB（wasm のメモリは縮まないので、端末を作り直すまで
  戻らない）。戻す行数に上限を付ける。フレーム 1 枚の作成は 1 box で 0.2〜3ms（§6）。32 box が全画面で動き続けると
  サーバの CPU が要る。差分は「変わったときだけ」なので、普段は小さい。
- **小さな書き換えでは生の出力に負ける：** htop や 1 文字ずつの更新では、セル差分の方が
  バイト数が多い。per-message deflate で差は縮む（§6）。必要なら「セルの連なり」の
  符号化をさらに詰める（前のフレームとの差分の XOR など）。
- **キー入力の変換を自前で持つ：** xterm.js が長年積み上げた細部（修飾キー、IME 確定と
  Enter の順番、モバイルのキーボード）を作り直すことになる。libghostty-vt のキーエンコーダ
  で一部は賄える。
- **フォントとグリフ：** ブラウザの `fillText` で描くので、合字（ligature）は出ない。
  罫線やブロック要素を数式で描く（Ghostty 本体のように）と見た目は良くなるが未実装。
- **ライトモード：** 今の `light-truecolor` と `minimumContrastRatio` を描画側で
  再現する必要がある（シェーダで色を変えるのは簡単）。
- **WebGPU の実機差：** モバイルの WebGPU は測っていない（§10）。ソフトウェアの WebGPU では
  描けなかった（§11）。GPU の浮動小数の割り算が近似なせいでアトラスの位置がずれ、特定の
  グリフが消える不具合も試作中に 1 つ見つけて直した。実機ごとの確認が要る。
  Canvas 2D で動くことは確かめた。

## 16. 測れなかったこと

- Pad 6S Pro など実機での WebGPU の有無と速さ。
- 実際の回線（遅延・帯域の制限）での体感。試作は同じマシンの中で測った。
- per-message deflate を有効にしたときのブラウザ側の CPU（バイト数は録画から計算した）。
- IME と選択（試作は描画とプロトコルだけ）。
- ソフトウェアの WebGPU で描けない原因（§11）。
- 複数 box の再接続にかかる時間（2〜5 秒と出たが、3 つの作りとも同じで、計測側の問題と
  見ている）。

## 17. 決めてほしいこと

1. **段階 0（1MiB で固まる不具合）を先に本線で直すか。** 移行と関係なく効く。
2. **段階 1 に進むか。** バックエンドに公式 libghostty-vt（wasm、約 1MB）を入れる。
   これで Rex への全画面の読み直しが無くなる。
3. **Rex に差分のサブプロトコル（またはスクロールバックの範囲読み）を頼むか。** 頼めるなら
   段階 4 を見据えて、cellwire の形をそのまま提案に使える。
4. **段階 2 の描画を WebGPU 前提にするか、Canvas 2D から始めるか。** 実機の WebGPU を
   確かめてから決めるのが安全。
