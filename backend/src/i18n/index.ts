// Simple i18n for CLI/backend messages
// Detects language from LANG/LC_ALL environment variables
// Translations are embedded for single binary support

import { IDENTITY, SERVICE } from '../../../shared/identity';

type TranslationKey = string;
type Translations = Record<string, unknown>;

// Embedded translations for single binary support
const translations: Record<string, Translations> = {
  en: {
    cli: {
      usage: "Usage:",
      serverStart: "{{bin}} [options]           Start server",
      options: "Options:",
      optionPort: "-p, --port <number>    Port number (default: {{port}})",
      optionHost: "-H, --host <address>   Bind address (default: 0.0.0.0)",
      optionPassword: "-P, --password <pass>  Authentication password",
      optionHelp: "-h, --help             Show help",
      optionVersion: "-v, --version          Show version",
      commands: "Commands:",
      cmdSetup: "setup [-P <password>]  Register systemd service",
      cmdStatus: "status                 Show service status",
      cmdUpdate: "update                 Update from GitHub",
      examples: "Examples:",
      exampleStart: "{{bin}}                      Start server (default: {{port}})",
      exampleWithPort: "{{bin}} -p 8080 -P secret    Start on port 8080 with password",
      errorInvalidPort: "Error: Invalid port number",
      errorNoHost: "Error: Host not specified",
      errorNoPassword: "Error: Password not specified",
      errorUnknownOption: "Error: Unknown option: {{option}}",
      errorUnknownCommand: "Error: Unknown command: {{command}}"
    },
    server: {
      tailscaleNotFound: "Error: tailscale command not found",
      tailscaleNotRunning: "Error: Cannot get Tailscale status",
      tailscaleCheckRunning: "Check if Tailscale is running",
      tailscaleParseError: "Error: Cannot parse Tailscale status",
      tailscaleCertError: "Error: Failed to generate Tailscale certificate",
      herdrNotFound: "Error: herdr command not found",
      herdrInstallHint: "Install: curl -fsSL https://herdr.dev/install.sh | sh (or brew install herdr)",
      herdrStartFailed: "Error: failed to start herdr server",
      passwordEnabled: "Password auth: Enabled",
      passwordNotSet: "Password not set: Use -P option to set",
      serverStarting: "Server starting on {{url}}"
    },
    setup: {
      herdrTitle: "herdr backend setup",
      rexTitle: "Rex (needed from {{version}})",
      rexReady: "Rex is installed and its server starts on its own",
      rexMissing: "warning: Rex is not installed. {{version}} runs on Rex instead of herdr. Install it now with:",
      rexDownload: "warning: Rex is not installed. {{version}} runs on Rex instead of herdr. Install it now from:",
      rexServerInstalled: "Set up the Rex server to start at boot",
      rexOpenApp: "warning: Rex is installed but its server is not running. Open the Rex app once: it registers its server to start at login.",
      rexServerFailed: "warning: Could not set up the Rex server to start at boot. Run it yourself:",
      herdrNotFound: "warning: herdr was not found. Install it first:",
      herdrInstallHint: "curl -fsSL https://herdr.dev/install.sh | sh (or brew install herdr)",
      herdrConfigCreated: "Created herdr config: {{path}}",
      herdrConfigMissingResume: "warning: Existing herdr config.toml has no resume_agents_on_restore.",
      herdrConfigResumeHint: "   Add [session] resume_agents_on_restore = true",
      herdrServiceFile: "herdr service file: {{path}}",
      herdrAlreadyRunning: "warning: herdr server is already running outside launchd. Switch manually:",
      herdrSystemdOutside: "warning: herdr server is running outside systemd. Switch manually:",
      herdrStartedLaunchd: "Started herdr server with launchd",
      herdrEnabledSystemd: "Enabled herdr service with systemd",
      herdrStartFailed: "warning: Failed to start herdr service",
      herdrIntegrationConfigured: "Configured herdr {{agent}} integration",
      herdrIntegrationFailed: "warning: Failed to install herdr {{agent}} integration:",
      hermesPaneEnvConfigured: "Set Hermes to record the herdr pane each session starts in",
      hermesPaneEnvFailed: "warning: Could not set Hermes profile {{profile}} to record its pane: {{error}}",
      agentsNotInitialized: "warning: {{agents}} are installed, but their configuration is not initialized.",
      agentsNotFound: "warning: Claude Code / Codex were not found.",
      agentInitHint: "   Start an agent once, then run {{bin}} setup again",
      codexHooksInstalled: "Merged Codex hooks into ~/.codex/hooks.json",
      codexHooksInstallFailed: "warning: Failed to merge Codex hooks into hooks.json:",
      macTitle: "{{product}} setup (macOS)",
      keychainSaved: "Saved password to Keychain (service: {{keychain}})",
      keychainFailed: "warning: Failed to save password to Keychain",
      serviceFile: "Service file: {{path}}",
      updateServiceFile: "Update service file: {{path}}",
      serviceStarted: "Service started",
      serviceStartFailed: "warning: Failed to start service",
      autoUpdateEnabled: "Automatic updates enabled (daily at 4:00)",
      managementCommands: "Management commands:",
      herdrManualSwitch: "   (Agent conversations resume automatically when resume_agents_on_restore is enabled)",
      setupTitle: "{{product}} setup",
      envFile: "Environment file: {{path}}",
      updateTimerFile: "Update timer file: {{path}}",
      autoUpdateTimerEnabled: "Automatic update timer enabled",
      serviceEnableFailed: "warning: Failed to enable service",
      serviceEnabled: "Service enabled and started",
      commands: "Commands:",
      cmdRestart: "systemctl --user restart {{service}}   # Restart",
      cmdStop: "systemctl --user stop {{service}}      # Stop",
      cmdLogs: "journalctl --user -u {{service}} -f    # View logs",
      enablingAutostart: "Enabling autostart on boot...",
      autostartEnabled: "Autostart on boot enabled",
      autostartFailed: "Failed to enable autostart. Run manually:",
      autostartCommand: "loginctl enable-linger $USER",
      passwordNotSetEnv: "Password not set: Edit ~/.config/{{configDir}}/env"
    },
    uninstall: {
      hermesPaneEnvRemoved: "Removed the pane variables hrdle added to Hermes",
      hermesPaneEnvFailed: "warning: Could not remove the pane variables from Hermes profile {{profile}}: {{error}}",
      title: "{{product}} Uninstall",
      removedService: "Removed service",
      removedUpdate: "Removed update service",
      removedTimer: "Removed update timer",
      notFound: "Not found (skipped)",
      done: "Service uninstalled successfully",
      logsHint: "To remove logs and data",
      configHint: "To remove config"
    },
    restart: {
      notRegistered: "error: the service is not registered.",
      registerHint: "To register it: {{bin}} setup",
      manualHint: "If you started the server by hand, stop it (Ctrl+C) and start it again.",
      failed: "error: could not restart the service.",
      didNotStay: "error: the service did not stay up after the restart.",
      portHint: "A {{product}} server started by hand may be holding the port.",
      retryHint: "Stop it, then run: {{bin}} restart",
      logsHint: "Logs: {{command}}",
      done: "Service restarted (PID {{pid}})"
    },
    status: {
      startCommand: "To start: systemctl --user start {{service}}",
      tailscaleConnected: "Tailscale: Connected",
      tailscaleDisconnected: "Tailscale: Disconnected"
    },
    update: {
      githubConnectionFailed: "Failed to connect to GitHub API",
      serviceRestarted: "Service restarted",
      manualRestartRequired: "Manual restart required: systemctl --user restart {{service}}",
      authUsing: "Using GitHub token from {{source}}",
      rateLimitedAnon: "GitHub API rate limit exceeded (60/hr for unauthenticated requests)",
      rateLimitedAuth: "GitHub API rate limit exceeded",
      rateLimitHintAnon: "Hint: Authenticate to raise the limit to 5000/hr",
      rateLimitResetAt: "Resets at: {{time}}"
    },
    usage: {
      limitReached: "Limit reached",
      willHitLimit: "Will hit limit in {{time}} at this pace"
    },
    widget: {
      needsYou: "Waiting on you: {{count}}",
      needsNone: "Nothing waiting on you",
      question: "question",
      permission: "permission",
      more: "and {{count}} more",
      status: "Working {{working}} · Unseen {{unseen}}",
      main: "Main:",
      mainNone: "Main: nothing yet",
      groupNeedsYou: "Waiting",
      groupUnseen: "Unseen",
      groupWorking: "Working",
      usage: "Claude 5h {{fiveHour}}% · week {{sevenDay}}%",
      weekdays: "Sun,Mon,Tue,Wed,Thu,Fri,Sat",
      clock: "{{weekday}} {{month}}/{{day}} {{time}}"
    },
    evenAgent: {
      noMain: "The main is not running. Turn it on in Hrdle's settings.",
      blocked: "The main is waiting for an answer on its screen. Answer it in Hrdle first.",
      failed: "Could not reach the main.",
      stillWorking: "Still working on it. The answer will be in the main's chat in Hrdle.",
      busy: "The main is still answering the last thing you said. Ask again once it is done."
    }
  },
  ja: {
    cli: {
      usage: "使い方:",
      serverStart: "{{bin}} [オプション]           サーバー起動",
      options: "オプション:",
      optionPort: "-p, --port <number>    ポート番号 (デフォルト: {{port}})",
      optionHost: "-H, --host <address>   バインドアドレス (デフォルト: 0.0.0.0)",
      optionPassword: "-P, --password <pass>  認証パスワード",
      optionHelp: "-h, --help             ヘルプを表示",
      optionVersion: "-v, --version          バージョンを表示",
      commands: "コマンド:",
      cmdSetup: "setup [-P <password>]  systemdサービスを登録",
      cmdStatus: "status                 サービス状態を表示",
      cmdUpdate: "update                 GitHubから更新",
      examples: "例:",
      exampleStart: "{{bin}}                      サーバー起動（本番: {{port}}）",
      exampleWithPort: "{{bin}} -p 8080 -P secret    ポート8080、パスワード付きで起動",
      errorInvalidPort: "エラー: 無効なポート番号",
      errorNoHost: "エラー: ホストが指定されていません",
      errorNoPassword: "エラー: パスワードが指定されていません",
      errorUnknownOption: "エラー: 不明なオプション: {{option}}",
      errorUnknownCommand: "エラー: 不明なコマンド: {{command}}"
    },
    server: {
      tailscaleNotFound: "エラー: tailscale コマンドが見つかりません",
      tailscaleNotRunning: "エラー: Tailscale の状態を取得できません",
      tailscaleCheckRunning: "Tailscale が起動しているか確認してください",
      tailscaleParseError: "エラー: Tailscale のステータスを解析できません",
      tailscaleCertError: "エラー: Tailscale 証明書の生成に失敗しました",
      herdrNotFound: "エラー: herdr コマンドが見つかりません",
      herdrInstallHint: "インストール: curl -fsSL https://herdr.dev/install.sh | sh (または brew install herdr)",
      herdrStartFailed: "エラー: herdr サーバの起動に失敗しました",
      passwordEnabled: "パスワード認証: 有効",
      passwordNotSet: "パスワード未設定: -P オプションで設定を推奨",
      serverStarting: "サーバー起動: {{url}}"
    },
    setup: {
      herdrTitle: "herdr バックエンドのセットアップ",
      rexTitle: "Rex（{{version}} から必要）",
      rexReady: "Rex は入っていて、サーバーも自動で起動します",
      rexMissing: "警告: Rex が入っていません。{{version}} からは herdr ではなく Rex の上で動きます。今のうちに入れてください:",
      rexDownload: "警告: Rex が入っていません。{{version}} からは herdr ではなく Rex の上で動きます。今のうちにここから入れてください:",
      rexServerInstalled: "Rex のサーバーを起動時に立ち上がるよう設定しました",
      rexOpenApp: "警告: Rex は入っていますが、サーバーが動いていません。Rex のアプリを一度開いてください。ログイン時にサーバーが起動するよう登録されます。",
      rexServerFailed: "警告: Rex のサーバーを起動時に立ち上がるよう設定できませんでした。次のコマンドを実行してください:",
      herdrNotFound: "警告: herdr が見つかりません。先にインストールしてください:",
      herdrInstallHint: "curl -fsSL https://herdr.dev/install.sh | sh (または brew install herdr)",
      herdrConfigCreated: "herdr 設定を作成: {{path}}",
      herdrConfigMissingResume: "警告: 既存の herdr config.toml に resume_agents_on_restore がありません。",
      herdrConfigResumeHint: "   [session] resume_agents_on_restore = true を追加してください",
      herdrServiceFile: "herdr サービスファイル: {{path}}",
      herdrAlreadyRunning: "警告: herdr サーバが launchd 管理外です。切替は手動で行ってください:",
      herdrSystemdOutside: "警告: herdr サーバが systemd 管理外で稼働中です。切替は手動で:",
      herdrStartedLaunchd: "herdr サーバを launchd で起動しました",
      herdrEnabledSystemd: "herdr サーバを systemd で常駐化しました",
      herdrStartFailed: "警告: herdr サービスの起動に失敗しました",
      herdrIntegrationConfigured: "herdr {{agent}} integration を設定しました",
      herdrIntegrationFailed: "警告: herdr {{agent}} integration の設定に失敗しました:",
      hermesPaneEnvConfigured: "Hermes が、セッションを始めた herdr のペインを記録するよう設定しました",
      hermesPaneEnvFailed: "警告: Hermes のプロファイル {{profile}} にペインを記録する設定ができませんでした: {{error}}",
      agentsNotInitialized: "警告: {{agents}} はインストールされていますが、設定が初期化されていません。",
      agentsNotFound: "警告: Claude Code / Codex が見つかりません。",
      agentInitHint: "   エージェントを一度起動してから {{bin}} setup を再実行してください",
      codexHooksInstalled: "Codex hook を ~/.codex/hooks.json に統合しました",
      codexHooksInstallFailed: "警告: Codex hook の hooks.json 統合に失敗しました:",
      macTitle: "{{product}} セットアップ (macOS)",
      keychainSaved: "パスワードを Keychain に保存しました (service: {{keychain}})",
      keychainFailed: "警告: Keychain への保存に失敗しました",
      serviceFile: "サービスファイル: {{path}}",
      updateServiceFile: "更新サービスファイル: {{path}}",
      serviceStarted: "サービスを起動しました",
      serviceStartFailed: "警告: サービスの起動に失敗しました",
      autoUpdateEnabled: "自動更新を有効化しました（毎日4:00）",
      managementCommands: "管理コマンド:",
      herdrManualSwitch: "   (resume_agents_on_restore 有効ならエージェント会話は自動復元されます)",
      setupTitle: "{{product}} セットアップ",
      envFile: "環境変数ファイル: {{path}}",
      updateTimerFile: "更新タイマーファイル: {{path}}",
      autoUpdateTimerEnabled: "自動更新タイマーを有効化しました",
      serviceEnableFailed: "警告: サービスの有効化に失敗しました",
      serviceEnabled: "サービスを有効化・起動しました",
      commands: "コマンド:",
      cmdRestart: "systemctl --user restart {{service}}   # 再起動",
      cmdStop: "systemctl --user stop {{service}}      # 停止",
      cmdLogs: "journalctl --user -u {{service}} -f    # ログ表示",
      enablingAutostart: "PC起動時の自動起動を有効化中...",
      autostartEnabled: "PC起動時の自動起動を有効化しました",
      autostartFailed: "自動起動の有効化に失敗しました。手動で実行してください:",
      autostartCommand: "loginctl enable-linger $USER",
      passwordNotSetEnv: "パスワード未設定: ~/.config/{{configDir}}/env を編集してください"
    },
    uninstall: {
      hermesPaneEnvRemoved: "hrdle が Hermes に追加したペインの変数を外しました",
      hermesPaneEnvFailed: "警告: Hermes のプロファイル {{profile}} からペインの変数を外せませんでした: {{error}}",
      title: "{{product}} アンインストール",
      removedService: "サービスを削除しました",
      removedUpdate: "更新サービスを削除しました",
      removedTimer: "更新タイマーを削除しました",
      notFound: "見つかりません（スキップ）",
      done: "サービスのアンインストールが完了しました",
      logsHint: "ログとデータを削除するには",
      configHint: "設定を削除するには"
    },
    restart: {
      notRegistered: "エラー: サービスが登録されていません。",
      registerHint: "登録するには: {{bin}} setup",
      manualHint: "手動で起動したサーバーは、停止 (Ctrl+C) してから起動し直してください。",
      failed: "エラー: サービスを再起動できませんでした。",
      didNotStay: "エラー: 再起動後、サービスが動き続けませんでした。",
      portHint: "手動で起動した {{product}} サーバーがポートを使っている可能性があります。",
      retryHint: "停止してから実行してください: {{bin}} restart",
      logsHint: "ログ: {{command}}",
      done: "サービスを再起動しました (PID {{pid}})"
    },
    status: {
      startCommand: "起動するには: systemctl --user start {{service}}",
      tailscaleConnected: "Tailscale: 接続中",
      tailscaleDisconnected: "Tailscale: 未接続"
    },
    update: {
      githubConnectionFailed: "GitHub APIへの接続に失敗しました",
      serviceRestarted: "サービスを再起動しました",
      manualRestartRequired: "手動で再起動してください: systemctl --user restart {{service}}",
      authUsing: "GitHub token を使用中 (取得元: {{source}})",
      rateLimitedAnon: "GitHub API のレート制限に到達しました (未認証時は 60/時)",
      rateLimitedAuth: "GitHub API のレート制限に到達しました",
      rateLimitHintAnon: "ヒント: 認証すると上限が 5000/時 に拡大されます",
      rateLimitResetAt: "リセット時刻: {{time}}"
    },
    usage: {
      limitReached: "リミット到達中",
      willHitLimit: "このペースで{{time}}後にリミット到達"
    },
    widget: {
      needsYou: "あなた待ち {{count}}",
      needsNone: "あなた待ちなし",
      question: "質問",
      permission: "許可",
      more: "ほか{{count}}件",
      status: "作業中 {{working}} · 未読 {{unseen}}",
      main: "メイン:",
      mainNone: "メイン: まだ報告なし",
      groupNeedsYou: "あなた待ち",
      groupUnseen: "未読",
      groupWorking: "作業中",
      usage: "Claude 5h {{fiveHour}}% · 週 {{sevenDay}}%",
      weekdays: "日,月,火,水,木,金,土",
      clock: "{{month}}/{{day}}({{weekday}}) {{time}}"
    },
    evenAgent: {
      noMain: "メインが動いていません。Hrdle の設定でオンにしてください。",
      blocked: "メインが画面の質問への答えを待っています。先に Hrdle で答えてください。",
      failed: "メインに届けられませんでした。",
      stillWorking: "まだ作業中です。答えは Hrdle のメインのチャットに出ます。",
      busy: "メインはまだ前の話に答えています。終わってからもう一度話しかけてください。"
    }
  }
};

// Detect language from environment
function detectLanguage(): string {
  const langEnv = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '';

  // Check for Japanese locale (ja_JP, ja_JP.UTF-8, etc.)
  if (langEnv.startsWith('ja')) {
    return 'ja';
  }

  // Default to English
  return 'en';
}

const currentLanguage = detectLanguage();

/** Which language this host speaks, for text composed rather than looked up. */
export function currentLocale(): string {
  return currentLanguage;
}

// Get nested value from object using dot notation
function getNestedValue(obj: Translations, key: string): string | undefined {
  const parts = key.split('.');
  let current: unknown = obj;

  for (const part of parts) {
    if (current && typeof current === 'object' && part in current) {
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }

  return typeof current === 'string' ? current : undefined;
}

// Translation function with interpolation support
/**
 * Always available to every message, so the catalog can name the product
 * without hard-coding it and no call site has to remember to pass it.
 *
 * Note for a rename: the CLI help aligns its columns with literal spaces, so a
 * name of a different length needs those adjusted. `hrdle` and `hrdle` are both
 * five characters, which is luck rather than design.
 */
const IDENTITY_PARAMS: Record<string, string | number> = {
  product: IDENTITY.productName,
  bin: IDENTITY.binaryName,
  port: IDENTITY.defaultPort,
  service: SERVICE.systemctl,
  configDir: IDENTITY.configDirName,
  keychain: IDENTITY.keychainService,
};

export function t(key: TranslationKey, params?: Record<string, string | number>): string {
  return tIn(currentLanguage, key, params);
}

/**
 * `t` in a language other than this host's, for text read by someone whose
 * language the request names (the glasses widget). An unknown one is English.
 */
export function tIn(language: string, key: TranslationKey, params?: Record<string, string | number>): string {
  const translation = getNestedValue(translations[language] ?? translations.en, key)
    || getNestedValue(translations.en, key)
    || key;

  // Caller-supplied values win, so a message can override one of these if it
  // ever needs to talk about something other than the running build.
  const values = params ? { ...IDENTITY_PARAMS, ...params } : IDENTITY_PARAMS;

  // Replace {{param}} with values
  return translation.replace(/\{\{(\w+)\}\}/g, (_, paramKey) => {
    return values[paramKey]?.toString() ?? `{{${paramKey}}}`;
  });
}
