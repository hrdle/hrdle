// CLI argument parser and commands
import { t } from './i18n';
import { IDENTITY } from '../../shared/identity';
import { VERSION } from './version';

/**
 * The port, from identity. Spelled out, it survives a rename in the
 * worst way: `--help` reads its number from identity and says one thing, while
 * the server binds the other. A renamed build then goes for the port the
 * product it replaces is already serving on, and dies with EADDRINUSE on a
 * machine where both are installed.
 *
 * There is deliberately no dev branch here. One used to sit in front of this,
 * picking `devPort` when `--watch` appeared in argv — but bun does not pass
 * `--watch` to the script, so it was false in every run and the explicit
 * `-p` in the dev script was what actually chose the port. The dev
 * script passes `-p` instead.
 */
const DEFAULT_PORT = IDENTITY.defaultPort;

interface CliOptions {
  command: 'serve' | 'setup' | 'uninstall' | 'restart' | 'update' | 'status' | 'notify' | 'help' | 'version' | 'debug' | 'glasses' | 'address' | 'stt-prompt' | 'location' | 'activity' | 'lan' | 'speaker' | 'alert' | 'migrate-rex' | 'cleanup-herdr';
  port: number;
  host: string;
  password?: string;
  updateCheck?: boolean;
  updateAuto?: boolean;
  debugSubcommand?: 'enable' | 'disable' | 'profile' | 'status';
  debugPort?: number;
  debugSeconds?: number;
  glassesText?: string;
  glassesKind?: 'waiting' | 'info';
  /** `--choices`, for `glasses`. */
  choices?: string[];
  /** Positional words after the verb, in order. */
  /** Whether `-p` was actually given. `port` always holds a number, so without
   *  this a command cannot tell a chosen port from the default. */
  portExplicit?: boolean;
  /** `--session`, shared by every command that addresses one. */
  session?: string;
  sttPromptText?: string;
  sttPromptClear?: boolean;
  sttGlossary?: boolean;
  sttPromptReplace?: boolean;
  migrateApply?: boolean;
  migrateFrom?: string;
  migrateForce?: boolean;
  /** `--json`, for `location` and `activity`. */
  json?: boolean;
  /** `--accel`, for `activity`. */
  accelSeconds?: number;
  /** Everything after `lan`, `speaker` or `alert`, which have flags of their own. */
  lanArgs?: string[];
}

function printHelp(): void {
  console.log(`
${IDENTITY.productName} v${VERSION} - ${IDENTITY.tagline}

${t('cli.usage')}
  ${t('cli.serverStart')}
  ${IDENTITY.binaryName} setup [options]     Register service (systemd on Linux, launchd on macOS)
  ${IDENTITY.binaryName} uninstall           Remove service registration
  ${IDENTITY.binaryName} restart             Restart the registered service
  ${IDENTITY.binaryName} update [options]    Check and apply updates
  ${IDENTITY.binaryName} status              Show service status
  ${IDENTITY.binaryName} address             Print where this server can be reached: the short
                            address for the glasses app's Connect step, and the
                            URL for a browser
  ${IDENTITY.binaryName} migrate-rex         Show how herdr's workspaces would be made on Rex
                            (--apply to make them, after stopping herdr)
  ${IDENTITY.binaryName} cleanup-herdr       Show what the herdr setup left on this machine
                            (--apply to take it back; herdr itself is kept.
                            Refused while herdr holds workspaces not on Rex
                            yet, unless --force)
  ${IDENTITY.binaryName} notify              Send hook event (reads JSON from stdin)
  ${IDENTITY.binaryName} glasses <text>      Post a self-note to the G2 glasses relay channel
                            [--kind waiting|info] [--choices "a,b"] [--session <id>]
                            (session is auto-resolved: cwd → process ancestors)
  ${IDENTITY.binaryName} stt-prompt [words]  Words this session's speech is made of. They lead
                            the vocabulary sent with its transcriptions, ahead
                            of the shared glossary. No argument prints what is
                            set; words are added to the list, --replace swaps
                            it and --clear removes it. A workspace that speaks
                            none of this product's words takes --no-glossary
                            and gets the whole budget for its own. A word may
                            carry how it is said, "Hrdle=ハードル", which the
                            engine installed on this machine needs
                            [--session <id>] [--replace] [--glossary|--no-glossary]
  ${IDENTITY.binaryName} location            Where the phone is: asks the companion app, then the
                            glasses app, whichever has location sharing on, and
                            prints the position, accuracy, age and which app
                            answered [--json]
  ${IDENTITY.binaryName} activity            How the person is moving (still, on foot, cycling, in a
                            vehicle), since when, and how sure the phone is,
                            through the companion app. --accel <1-30> also
                            reads the accelerometer for that many seconds.
                            Exits 4 when the phone is not connected
                            [--accel <seconds>] [--json]
  ${IDENTITY.binaryName} lan <sub>           The LAN the phone is on, through the companion app:
                            info | scan | http | forward | unpair
                            ("${IDENTITY.binaryName} lan" alone explains each)
  ${IDENTITY.binaryName} speaker <sub>       Sound from the phone, its screen locked or not, through
                            the companion app:
                            play | say | pause | resume | stop | volume | status
                            ("${IDENTITY.binaryName} speaker" alone explains each)
  ${IDENTITY.binaryName} alert <text>        A notification on the phone that sounds and vibrates,
                            through the companion app. Exits 0 only when the
                            phone showed it, 4 when it is not connected
                            [--title <text>] [--json]
  ${IDENTITY.binaryName} debug <sub>         Toggle Bun inspector mode on the running service
                            sub: enable | disable | profile | status

${t('cli.options')}
  ${t('cli.optionPort')}
  ${t('cli.optionHost')}
  ${t('cli.optionPassword')}

update options:
  --check                Check only (no update)
  --auto                 Auto-update mode (for timer)

debug options:
  --port <port>          Inspector port (default 9229)
  --seconds <n>          For 'profile' sub: enable for N seconds then auto-disable

${t('cli.examples')}
  ${t('cli.exampleStart')}
  ${t('cli.exampleWithPort')}
  ${IDENTITY.binaryName} setup -P secret      Register service with password (stored in Keychain on macOS)
  ${IDENTITY.binaryName} update               Update to latest
`);
}

function printVersion(): void {
  console.log(`${IDENTITY.binaryName} v${VERSION}`);
}

export function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {
    command: 'serve',
    port: DEFAULT_PORT,
    host: '0.0.0.0',
  };

  let unknownWord: string | undefined;
  let i = 0;
  while (i < args.length) {
    const arg = args[i];

    switch (arg) {
      case 'setup':
        options.command = 'setup';
        break;
      case 'uninstall':
        options.command = 'uninstall';
        break;
      case 'restart':
        options.command = 'restart';
        break;
      case 'update':
        options.command = 'update';
        break;
      case 'status':
        options.command = 'status';
        break;
      case 'address':
        options.command = 'address';
        break;
      case 'location':
        options.command = 'location';
        break;
      case 'activity':
        options.command = 'activity';
        break;
      case '--accel': {
        i++;
        const seconds = Number(args[i]);
        if (!(seconds >= 1 && seconds <= 30)) {
          console.error('--accel takes a number of seconds from 1 to 30');
          process.exit(2);
        }
        options.accelSeconds = seconds;
        break;
      }
      case 'lan':
      case 'speaker':
      case 'alert':
        options.command = arg;
        options.lanArgs = args.slice(i + 1);
        i = args.length;
        break;
      case '--json':
        options.json = true;
        break;
      case 'migrate-rex':
        options.command = 'migrate-rex';
        break;
      case 'cleanup-herdr':
        options.command = 'cleanup-herdr';
        break;
      case '--apply':
        options.migrateApply = true;
        break;
      case '--force':
        options.migrateForce = true;
        break;
      case '--from':
        i++;
        if (!args[i]) {
          console.error('--from takes the path of a herdr session.json');
          process.exit(1);
        }
        options.migrateFrom = args[i];
        break;
      case 'notify':
        options.command = 'notify';
        break;
      case 'glasses': {
        options.command = 'glasses';
        const next = args[i + 1];
        if (next && !next.startsWith('-')) {
          options.glassesText = next;
          i++;
        }
        break;
      }
      case '--kind': {
        i++;
        const kind = args[i];
        if (kind !== 'waiting' && kind !== 'info') {
          console.error('--kind takes either waiting or info');
          process.exit(1);
        }
        options.glassesKind = kind;
        break;
      }
      case '--choices':
        i++;
        if (!args[i]) {
          console.error('--choices takes a comma-separated list of choices');
          process.exit(1);
        }
        options.choices = args[i].split(',').map((c) => c.trim()).filter((c) => c.length > 0);
        break;
      case '--session':
        i++;
        if (!args[i]) {
          console.error('--session takes a session id');
          process.exit(1);
        }
        options.session = args[i];
        break;
      case 'stt-prompt': {
        options.command = 'stt-prompt';
        const next = args[i + 1];
        if (next && !next.startsWith('-')) {
          options.sttPromptText = next;
          i++;
        }
        break;
      }
      case '--clear':
        options.sttPromptClear = true;
        break;
      case '--replace':
        options.sttPromptReplace = true;
        break;
      case '--no-glossary':
        options.sttGlossary = false;
        break;
      case '--glossary':
        options.sttGlossary = true;
        break;
      case 'debug': {
        options.command = 'debug';
        // Next non-flag arg is the sub-command.
        const sub = args[i + 1];
        if (sub === 'enable' || sub === 'disable' || sub === 'profile' || sub === 'status') {
          options.debugSubcommand = sub;
          i++;
        } else {
          options.debugSubcommand = 'status';
        }
        break;
      }
      case '--seconds':
        i++;
        options.debugSeconds = parseInt(args[i], 10);
        if (Number.isNaN(options.debugSeconds) || options.debugSeconds < 1) {
          console.error('--seconds must be a positive integer');
          process.exit(1);
        }
        break;
      case '-h':
      case '--help':
        options.command = 'help';
        break;
      case '-v':
      case '--version':
        options.command = 'version';
        break;
      case '-p':
      case '--port':
        i++;
        options.port = parseInt(args[i], 10);
        if (Number.isNaN(options.port) || options.port < 1 || options.port > 65535) {
          console.error(`${t('cli.errorInvalidPort')}`);
          process.exit(1);
        }
        options.portExplicit = true;
        break;
      case '-H':
      case '--host':
        i++;
        options.host = args[i];
        if (!options.host) {
          console.error(`${t('cli.errorNoHost')}`);
          process.exit(1);
        }
        break;
      case '-P':
      case '--password':
        i++;
        options.password = args[i];
        if (!options.password) {
          console.error(`${t('cli.errorNoPassword')}`);
          process.exit(1);
        }
        break;
      case '--check':
        options.updateCheck = true;
        break;
      case '--auto':
        options.updateAuto = true;
        break;
      default:
        if (arg.startsWith('-')) {
          console.error(`${t('cli.errorUnknownOption', { option: arg })}`);
          console.error(`Help: ${IDENTITY.binaryName} --help`);
          process.exit(1);
        }
        // A bare word belonging to `stt-prompt` reaches here whenever a flag
        // came between it and the command. Dropping it made the write a
        // silent no-op that printed the current value instead - a write
        // command that reports success by showing you the thing it did not
        // change.
        if (options.command === 'stt-prompt' && options.sttPromptText === undefined) {
          options.sttPromptText = arg;
        }
        unknownWord ??= arg;
    }
    i++;
  }

  // Left to fall through, a mistyped command started a second server in the
  // foreground, which then held the port the service needs.
  if (options.command === 'serve' && unknownWord !== undefined) {
    console.error(t('cli.errorUnknownCommand', { command: unknownWord }));
    console.error(`Help: ${IDENTITY.binaryName} --help`);
    process.exit(1);
  }

  return options;
}

export async function runCli(options: CliOptions): Promise<'serve' | 'exit'> {
  switch (options.command) {
    case 'help':
      printHelp();
      return 'exit';

    case 'version':
      printVersion();
      return 'exit';

    case 'setup':
      await runSetup(options);
      return 'exit';

    case 'uninstall':
      await runUninstall();
      return 'exit';

    case 'restart':
      await runRestart();
      return 'exit';

    case 'update':
      await runUpdate(options);
      return 'exit';

    case 'status':
      await runStatus();
      return 'exit';

    case 'address':
      await runAddress(options.port);
      return 'exit';

    case 'migrate-rex': {
      const { runMigrateRex } = await import('./commands/migrate-rex');
      await runMigrateRex({ apply: !!options.migrateApply, from: options.migrateFrom });
      return 'exit';
    }

    case 'cleanup-herdr': {
      const { runCleanupHerdr } = await import('./commands/cleanup-herdr');
      await runCleanupHerdr({ apply: !!options.migrateApply, force: !!options.migrateForce });
      return 'exit';
    }

    case 'notify':
      await runNotify(options);
      return 'exit';

    case 'glasses':
      await runGlasses(options);
      return 'exit';

    case 'stt-prompt':
      await runSttPromptCommand(options);
      return 'exit';

    case 'location': {
      const { runLocation } = await import('./commands/location');
      await runLocation({ port: options.port, json: options.json });
      return 'exit';
    }

    case 'activity': {
      const { runActivity } = await import('./commands/activity');
      await runActivity({ port: options.port, json: options.json, accelSeconds: options.accelSeconds });
      return 'exit';
    }

    case 'lan': {
      const { runLan } = await import('./commands/lan');
      await runLan(options.lanArgs ?? [], options.port);
      return 'exit';
    }

    case 'speaker': {
      const { runSpeaker } = await import('./commands/speaker');
      await runSpeaker(options.lanArgs ?? [], options.port);
      return 'exit';
    }

    case 'alert': {
      const { runAlert } = await import('./commands/alert');
      await runAlert(options.lanArgs ?? [], options.port);
      return 'exit';
    }

    case 'debug':
      await runDebug(options);
      return 'exit';

    case 'serve':
      return 'serve';
  }
}

async function runSetup(options: CliOptions): Promise<void> {
  const { setupService } = await import('./commands/setup');
  await setupService(options.port, options.password, !!options.portExplicit);
}

async function runUninstall(): Promise<void> {
  const { uninstallService } = await import('./commands/uninstall');
  await uninstallService();
}

async function runRestart(): Promise<void> {
  const { restartService } = await import('./commands/restart');
  if (!(await restartService())) process.exit(1);
}

async function runUpdate(options: CliOptions): Promise<void> {
  const { checkAndUpdate } = await import('./commands/update');
  await checkAndUpdate(options.updateCheck ?? false, options.updateAuto ?? false);
}

async function runNotify(options: CliOptions): Promise<void> {
  const { sendNotify } = await import('./commands/notify');
  await sendNotify(options.port);
}

async function runGlasses(options: CliOptions): Promise<void> {
  const { runGlasses: impl } = await import('./commands/glasses');
  await impl({
    text: options.glassesText,
    kind: options.glassesKind ?? (options.choices?.length ? 'waiting' : 'info'),
    choices: options.choices,
    session: options.session,
    port: options.port,
  });
}

async function runSttPromptCommand(options: CliOptions): Promise<void> {
  const { runSttPrompt } = await import('./commands/stt-prompt');
  // Three states, and `undefined` is not "empty": no argument means show, and
  // only --clear removes what is set. A bare `hrdle stt-prompt` wiping the
  // session's vocabulary would be the kind of surprise this whole issue is
  // about.
  await runSttPrompt({
    text: options.sttPromptClear ? null : options.sttPromptText,
    replace: options.sttPromptReplace,
    glossary: options.sttGlossary,
    session: options.session,
    port: options.port,
  });
}

async function runStatus(): Promise<void> {
  const { showStatus } = await import('./commands/status');
  await showStatus();
}

async function runAddress(port: number): Promise<void> {
  const { showAddress } = await import('./commands/address');
  showAddress(port);
}

async function runDebug(options: CliOptions): Promise<void> {
  const { runDebug: runDebugImpl } = await import('./commands/debug');
  // `options.port` is the server port; reuse the original DEFAULT_PORT default
  // for that and let debug.ts pick the inspector port itself when the user
  // hasn't passed an explicit override (we don't currently expose a separate
  // `--inspect-port` flag — debug.ts defaults to 9229).
  await runDebugImpl({
    sub: options.debugSubcommand ?? 'status',
    seconds: options.debugSeconds,
  });
}
