# Hrdle

日本語 | [English](README.md)

**コーディングエージェントを、スマホで始めて、グラスで答える。**

Hrdle は Claude Code、Codex、Grok、Kimi、OpenCode、pi、Hermes を手元のマシン
（ヘッドレスで可）で動かし、スマホ・タブレット・EVEN Realities G2 グラスから操作できる
ようにします。他のツールは、机で始めた仕事を外から見るためのもの。Hrdle は、机に
向かわずに仕事を始めるためのものです。

動作確認済みなのは Claude Code と Hermes だけです。Codex、Grok、Kimi、OpenCode、pi は
各 CLI に合わせて実装していますが、まだ検証していません。

> **Rex への移行を準備中です。** Hrdle はエージェントを動かす土台にしている端末多重化ツール
> [herdr](https://herdr.dev/) を、Rex に置き換える準備をしています。切り替えまでは herdr の
> ままで、下のインストールも herdr を入れます。いまお使いの環境には、切り替える前にお知らせします。

![Hrdle デモ — スマホからセッションを始め、質問にタップで答え、ファイルをその場で直し、G2 グラスからの声の返事がエージェントに届くまで](docs/demo-ja.gif)

フル動画: [34秒](https://github.com/hrdle/hrdle/releases/download/v0.3.238/hrdle-promo-short-ja.mp4) · [53秒](https://github.com/hrdle/hrdle/releases/download/v0.3.238/hrdle-promo-full-ja.mp4) — [English](https://github.com/hrdle/hrdle/releases/download/v0.3.238/hrdle-promo-short-en.mp4)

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
- **G2 なら手ぶらで** — 会話を読み、声かリングで答え、エージェント自身からの一行メモも受け取れます。音声認識は自分のサーバで行います。
- **G2 のダッシュボードと Even AI から** — アプリを開かなくても、ウィジェットで「あなた待ち」とメインの最新の返答が見られます（Even アプリ 2.5 以降）。Even AI のカスタムエージェントを、メイン（一覧の先頭に置かれる Claude Code のワークスペース）につなぐこともできます。Even AI に話しかけると、自分のマシンのメインが答えます。入力する URL とトークンは、設定画面とグラスのセットアップガイドの最後にあります。
- **複数マシンを一つの一覧に** — tailnet 上のサーバを自動で見つけ、セッション・履歴・使用量をまとめて表示します。
- **ファイル・履歴・使用量** — エージェントが触ったファイルをその場で直し、過去の会話を検索・再開し、使用量を上限と並べて見られます。

## Even Terminal との違い

Even Realities 自身も、G2 からコーディングエージェントにつなぐ
[Even Terminal](https://www.npmjs.com/package/@evenrealities/even-terminal)
（`npm install -g @evenrealities/even-terminal`、Node 22.19 以上）を出しています。PC で
動かして Even アプリと QR コードでペアリングし、エージェントは Even Terminal 自身が
動かします。Claude なら Agent SDK で保存済みセッションを一覧から選んで続けるか、
`even-terminal claude` で起動した端末を使います。外からは Tailscale か公開トンネル
経由でつなぎます。

Hrdle が違うところ:

- **いま動いているセッションそのもの。** Hrdle は herdr のワークスペースを直接操作する
  ので、机・スマホ・グラスが同じ一つのプロセスを見ています。別の端末で動いている
  セッションを保存済みの記録から再開すると、同じ会話に二つ目のプロセスが立ちます。
- **複数セッションを一度に。** 「あなた待ち」の一覧を、スマホでも G2 ダッシュボードの
  ウィジェットでも、複数マシンまとめて見られます。
- **Even AI からも。** Even AI のカスタムエージェントに、メインのワークスペースが答えます。
- **tailnet の中で完結。** スマホとグラスは Tailscale 越しに自分のサーバへつながり、
  公開トンネルは使いません。音声認識も自分のサーバから、自分の Groq キーで行います。

Even Terminal のほうが手軽なところ: グラスのメーカー製でインストールは一つ、herdr も
Tailscale も要らず、Hrdle が対応していないエージェント（Cursor、OpenClaw、
Antigravity）も動かせます。Hrdle は両方が必要で、グラスアプリは
EVEN Hub のストア審査を通るため、修正が届くまで数日かかることがあります。

## インストール

[Tailscale](https://tailscale.com/)（一度だけ `sudo tailscale set --operator=$USER`）と、
エージェントが一つ以上あれば、あとはこれだけです。

```bash
curl -fsSL https://raw.githubusercontent.com/hrdle/hrdle/main/install.sh | bash
```

[herdr](https://herdr.dev/) が無ければ入れ、自動で再起動・更新するサービスを登録し、
開く URL を表示します。パスワードは `hrdle setup -P <パスワード>` で設定できます。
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
hrdle send <target> ...  # ペインに入力する（他のマシンでも可）
hrdle peek <target>      # ペインを読む
```

ほかは `hrdle --help` を見てください。

## 開発

```bash
bun install
bun run dev      # http://localhost:5174
bun run test
bun run lint
```

Bun・Hono・React で、herdr のソケット API の上に作っています。サービス・ルート・
コンポーネントの全体図は [`architecture.html`](https://raw.githack.com/hrdle/hrdle/main/architecture.html)。
グラスアプリは [`glasses/`](glasses/README.md) にあります。

## ライセンス

MIT
