import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { connect } from 'node:net';
import { join } from 'node:path';

/**
 * Where herdr is on this machine, for the commands that move off it
 * (`migrate-rex`, `cleanup-herdr`).
 *
 * Delete this file with those commands, a month after the release that
 * switches to Rex.
 */

/**
 * Name of the herdr session to run against, or null for the default one.
 *
 * A named session is a separate herdr server with its own socket, workspaces
 * and persisted state, which is how two builds of this app share a machine
 * without seeing each other's panes.
 */
function herdrSessionName(): string | null {
  return process.env.HERDR_SESSION || null;
}

export function herdrSocketPath(): string {
  // HERDR_SESSION is checked first, and this order matters: herdr exports
  // HERDR_SOCKET_PATH into every pane it runs (alongside HERDR_PANE_ID and
  // friends), so a copy of this app launched from a terminal inside another
  // copy inherits a socket nobody chose. Letting that win would silently attach
  // the two to the same herdr server — the collision named sessions exist to
  // prevent, reached by the one route where it looks like it is working.
  const session = herdrSessionName();
  // Verified against herdr 0.7.4: `herdr --session <name> server` reports this
  // path, and `herdr session list --json` returns it as `socket_path`. Reading
  // it from the CLI would be sturdier, but this is called once per RPC
  // connection — and it has to answer before the session exists, which is
  // exactly when it is not in that listing.
  if (session) {
    return `${homedir()}/.config/herdr/sessions/${session}/herdr.sock`;
  }

  // No session named: an inherited or explicit socket is all we have to go on.
  if (process.env.HERDR_SOCKET_PATH) return process.env.HERDR_SOCKET_PATH;

  return `${homedir()}/.config/herdr/herdr.sock`;
}

let cachedHerdrBinary: string | null | undefined;

/**
 * Absolute path to the herdr binary, or null when it isn't installed.
 *
 * PATH alone isn't enough: herdr's install script drops the binary in
 * `~/.local/bin`, which systemd (`zsh -lc` never sources .zshrc) and launchd
 * leave out of PATH — so a service that works interactively fails at boot.
 * Spawns must use the resolved absolute path, not the bare name.
 */
export function herdrBinaryPath(): string | null {
  if (cachedHerdrBinary !== undefined) return cachedHerdrBinary;

  const override = process.env.HERDR_BIN;
  if (override && existsSync(override)) {
    cachedHerdrBinary = override;
    return cachedHerdrBinary;
  }

  const which = Bun.spawnSync(['which', 'herdr']);
  if (which.exitCode === 0) {
    const resolved = which.stdout.toString().trim();
    if (resolved) {
      cachedHerdrBinary = resolved;
      return cachedHerdrBinary;
    }
  }

  const candidates = [
    join(homedir(), '.local', 'bin', 'herdr'), // install.sh
    '/opt/homebrew/bin/herdr', // brew (Apple Silicon)
    '/usr/local/bin/herdr', // brew (Intel) / manual
    '/usr/bin/herdr', // distro package
  ];
  cachedHerdrBinary = candidates.find((p) => existsSync(p)) ?? null;
  return cachedHerdrBinary;
}

/** Whether a herdr server answers on its socket. */
export function herdrIsRunning(): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = connect(herdrSocketPath());
    sock.once('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.once('error', () => resolve(false));
  });
}

/**
 * The command that stops herdr for good on this machine. `herdr server stop`
 * alone is undone in seconds where setup made herdr a service (systemd
 * Restart=always, launchd KeepAlive), and an enabled service would bring it
 * back at the next boot, resuming agents that now run on Rex as well.
 */
export function herdrStopCommand(home = homedir(), platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') {
    const plist = join(home, 'Library', 'LaunchAgents', 'com.herdr.server.plist');
    if (existsSync(plist)) {
      const domain = `gui/${process.getuid?.() ?? 501}`;
      return `launchctl bootout ${domain} ${plist}; launchctl disable ${domain}/com.herdr.server`;
    }
  } else if (existsSync(join(home, '.config', 'systemd', 'user', 'herdr.service'))) {
    return 'systemctl --user disable --now herdr.service';
  }
  return 'herdr server stop';
}
