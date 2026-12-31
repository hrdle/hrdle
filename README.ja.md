# Hrdle

日本語 | [English](README.md)

**Rex で動いているコーディングエージェントに、G2 グラスとスマホから、自分の tailnet 越しに答える。**

Hrdle は Claude Code、Codex、Grok、OpenCode、pi、Hermes、Sakana Code、Antigravity CLI を手元のマシン
（ヘッドレスで可）で動かし、スマホ・タブレット・EVEN Realities G2 グラスから操作できる
ようにします。Claude アプリの Remote Control は Claude Code 用、ChatGPT アプリのリモート
接続は Codex 用です。Hrdle では、Rex で動くこれらのエージェントをすべて一つの一覧で
扱え、そこから新しく始めることもできます。

端末からサーバへは [Tailscale](https://tailscale.com/) でつなぎます。ただし、tailnet の
外に出るものもあります。音声認識に Groq など外部のサーバを選んだときの音声、ブラウザのプッシュ通知
（暗号化され、ブラウザの提供元のプッシュサービスを通ります）、G2 のウィジェットが
[転送用のサーバ](https://github.com/hrdle/hrdle-relay)に送る自分のサーバのアドレス
（表示内容は送られません）です。Even AI は Even Realities 自身のサービスで、
エージェントとモデル提供元との通信も通常どおり行われます。

検証しているのは、普段 Hrdle と使っている Claude Code だけです。Codex、Grok、OpenCode、
pi、Hermes、Sakana Code、Antigravity CLI は各 CLI に合わせて実装していますが未検証で、粗いところがあるかもしれません。

https://github.com/user-attachments/assets/68379be3-61b3-4aa6-94a1-8d37c8a06ebd

Even G2 のウィジェット、Even AI からメインへの指示、スペースとして作った3Dレースゲーム、Rex を再起動しても戻るセッション（Mac の Rex アプリと Linux サーバ、55秒）。[English](https://github.com/user-attachments/assets/1da7606f-c106-4308-8833-12b3a838236d)

<table>
<tr>
<td align="center"><img src="docs/screenshots/phone-question.png" width="220" alt="スマホのチャットビュー。エージェントの質問がタップで答えるカードになっている"><br><sub>質問には、タップで答える</sub></td>
<td align="center"><img src="docs/screenshots/phone-board.png" width="220" alt="ボード表示。セッションを、あなたに何を求めているかで分けて並べる"><br><sub>誰があなたを待っているか</sub></td>
<td align="center"><img src="docs/screenshots/glasses-voice.png" width="220" alt="G2 の画面に、声で話した返事の下書きが出ている"><br><sub>G2 から声で返事</sub></td>
</tr>
</table>

## できること

- **どこからでも始める** — スマホでフォルダ・エージェント・マシンを選ぶだけ。エージェントは最初の指示を待つ状態で立ち上がります。
- **全エージェントにチャット** — 質問や許可の確認はタップで答えるカードに。文字・画像・スラッシュコマンドを送れて、途中で止めることもできます。ただし Codex は例外で、確認はカードにならずターミナルに出ます。
- **誰があなたを待っているか** — セッションを「あなた待ち・完了・作業中・待機」に分けて表示。通知はスマホかグラスに届きます。
- **G2 なら手ぶらで** — 会話を読み、声かリングで答え、エージェント自身からの一行メモも受け取れます。音声認識は、自分のキーで使う Groq、自分で選んだサーバ、自分のマシンの中で動く Haas（日本語専用、Linux のみ）から選べます。
- **G2 のダッシュボードと Even AI から** — アプリを開かなくても、ウィジェットで「あなた待ち」とメインの最新の返答が見られます（Even アプリ 2.5 以降）。Even AI のカスタムエージェントを、メイン（一覧の先頭に置かれる Claude Code のワークスペース）につなぐこともできます。Even AI に話しかけると、自分のマシンのメインが答えます。入力する URL とトークンは、設定画面とグラスのセットアップガイドの最後にあります。
- **複数マシンを一つの一覧に** — tailnet 上のサーバを自動で見つけ、セッション・履歴・使用量をまとめて表示します。
- **ファイル・履歴・使用量** — エージェントが触ったファイルをその場で直し、過去の会話を検索・再開し、使用量を上限と並べて見られます。

## Even Terminal との違い

Even Realities 自身も、G2 からコーディングエージェントにつなぐ
[Even Terminal](https://www.npmjs.com/package/@evenrealities/even-terminal)
（`npm install -g @evenrealities/even-terminal`、Node 22.19 以上）を出しています。PC で
動かして Even アプリと QR コードでペアリングし、エージェントは Even Terminal 自身が
動かします。Claude なら Agent SDK で保存済みセッションを一覧から選んで続けるか、
`even-terminal claude` で起動した端末を使います。外からは、Tailscale、公開トンネル
（`--expose`）、またはそのどちらも要らない Even Realities のクラウド経由（`--cloud`）で
つなぎます。

Hrdle が違うところ:

- **いま動いているセッションそのもの。** Hrdle は Rex のセッションを直接操作する
  ので、机・スマホ・グラスが同じ一つのプロセスを見ています。別の端末で動いている
  セッションを保存済みの記録から再開すると、同じ会話に二つ目のプロセスが立ちます。
- **複数セッションを一度に。** 「あなた待ち」の一覧を、スマホでも G2 ダッシュボードの
  ウィジェットでも、複数マシンまとめて見られます。
- **Even AI からも。** Even AI のカスタムエージェントに、メインのワークスペースが答えます。
- **セッションの操作に中継を使わない。** `--cloud` は Even Realities のクラウドを経由
  しますが、Hrdle ではスマホとグラスが Tailscale 越しに自分のサーバへつながります。
  中継サービスも公開トンネルも要りません。音声は自分のサーバに届き、そこから自分のキーで Groq に送るか、
  Haas（日本語専用、Linux のみ）ならサーバの中で文字にします。

Even Terminal のほうが手軽なところ: グラスのメーカー製でインストールは一つ、Rex も
Tailscale も要らず（外からつなぐときも）、Hrdle が対応していないエージェント（Cursor、OpenClaw）も
動かせます。Hrdle は両方が必要で、グラスアプリは EVEN Hub のストア審査を通るため、
修正が届くまで数日かかることがあります。

## こういう人には別の製品が向いています

| こういう人 | 向いている製品 |
|---|---|
| Claude Code だけを使い、VPN を入れたくない | [Claude Code Remote Control](https://code.claude.com/docs/en/remote-control)。フォルダで `claude remote-control` を動かしておけば、Claude アプリからそこで新しく始められます。Claude の有料プランが必要で、接続中の会話記録は Anthropic のサーバに保存されます |
| Mac か Windows で Codex だけを使う | [ChatGPT アプリの Codex](https://developers.openai.com/codex/remote-connections)。スマホから新しく始め、コマンドを承認し、差分を見られます |
| Rex・tmux・Herdr をスマホの専用アプリで使いたい | [Moshi](https://getmoshi.app/docs/rex)。iOS と Android に対応し、ロック画面から承認できます。チャット表示と無制限の承認は[有料](https://getmoshi.app/pricing)です |
| Mac・iPhone・iPad で Rex そのものを使いたい | [Rex の公式アプリ](https://www.superlogical.com/rex/)。セッションを「作業中・あなた待ち・完了」に分ける表示と通知があります |
| G2 を持っていて、導入を一つで済ませたい | [Even Terminal](https://www.npmjs.com/package/@evenrealities/even-terminal)。違いは上の節のとおりです |
| Rex を使わず、複数のエージェントを PC とスマホのアプリで扱いたい | [T3 Code](https://github.com/pingdotgg/t3code) か [Paseo](https://github.com/getpaseo/paseo)。どちらもオープンソースです |

## インストール

[Tailscale](https://tailscale.com/)（一度だけ `sudo tailscale set --operator=$USER`）、
[Rex](https://www.superlogical.com/rex/)、エージェントが一つ以上必要です。Rex は、Linux では
無ければインストーラが入れます。Mac では先に Rex のアプリを入れてください。あとはこれだけです。

```bash
curl -fsSL https://raw.githubusercontent.com/hrdle/hrdle/main/install.sh | bash
```

自動で再起動・更新するサービスを登録し、開く URL を表示します。パスワードは `hrdle setup -P <パスワード>` で設定できます。
設定しないと、tailnet 上の誰でも開けます。

グラスで使うなら、[セットアップガイド](https://hrdle-setup.abe00makoto.workers.dev)
に沿えばマシンからグラスまで10分ほどで終わります。

<details>
<summary>手動インストール</summary>

[Releases](https://github.com/hrdle/hrdle/releases/latest) から `hrdle-linux-x64` か
`hrdle-macos-arm64` をダウンロードし、実行権限を付けて PATH に置き、`hrdle setup`
を実行します。

</details>

## コマンド

```bash
hrdle                    # ポート 5924 で起動（-p ポート、-P パスワード）
hrdle setup / uninstall  # サービスの登録 / 解除
hrdle update             # 最新版に更新
hrdle status / restart   # サービスの状態 / 再起動
hrdle address            # このサーバのアドレス（グラスとブラウザ用）
```

ほかは `hrdle --help` を見てください。

更新してもブラウザに古い画面が出続けるときは、サーバの `/clear-cache` を開いてください。

## 開発

```bash
bun install
bun run dev      # http://localhost:5174
bun run test
bun run lint
```

Bun・Hono・React で、Rex の制御 API の上に作っています。サービス・ルート・
コンポーネントの全体図は [`architecture.html`](https://raw.githack.com/hrdle/hrdle/main/architecture.html)。
グラスアプリは [`glasses/`](glasses/README.md) にあります。

## ライセンス

MIT
