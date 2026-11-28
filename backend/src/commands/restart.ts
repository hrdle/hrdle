// `restart` command - restart the registered service (systemd on Linux, launchd on macOS)

import { existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { IDENTITY, SERVICE } from '../../../shared/identity';
import { t } from '../i18n';

export interface RestartDeps {
  platform: NodeJS.Platform;
  home: string;
  uid: number;
  exists: (path: string) => boolean;
  run: (cmd: string[]) => { exitCode: number; stdout: string; stderr: string };
  sleep: (ms: number) => Promise<void>;
}

const defaultDeps = (): RestartDeps => ({
  platform: platform(),
  home: homedir(),
  uid: process.getuid?.() ?? 501,
  exists: existsSync,
  run: (cmd) => {
    const result = Bun.spawnSync(cmd, { stdout: 'pipe', stderr: 'pipe' });
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
    };
  },
  sleep: (ms) => Bun.sleep(ms),
});

/**
 * A server that finds its port taken by another one exits cleanly, and the
 * service manager starts it again. A single look can land on one of those
 * short-lived processes, so the same PID has to be there twice.
 */
const SETTLE_MS = 5000;
const CONFIRM_MS = 3000;

function servicePid(deps: RestartDeps): string | null {
  if (deps.platform === 'darwin') {
    const { stdout } = deps.run(['launchctl', 'list', SERVICE.launchdServerLabel]);
    return stdout.match(/"PID"\s*=\s*(\d+)/)?.[1] ?? null;
  }
  const { stdout } = deps.run([
    'systemctl', '--user', 'show', SERVICE.systemctl, '--property=MainPID', '--value',
  ]);
  const pid = stdout.trim();
  return pid && pid !== '0' ? pid : null;
}

/** Returns false when the service could not be restarted or did not stay up. */
export async function restartService(deps: RestartDeps = defaultDeps()): Promise<boolean> {
  const darwin = deps.platform === 'darwin';
  const definition = darwin
    ? join(deps.home, 'Library', 'LaunchAgents', SERVICE.launchdServerPlist)
    : join(deps.home, '.config', 'systemd', 'user', SERVICE.unitFile);

  if (!deps.exists(definition)) {
    console.error(t('restart.notRegistered'));
    console.error(`  ${t('restart.registerHint', { bin: IDENTITY.binaryName })}`);
    console.error(`  ${t('restart.manualHint')}`);
    return false;
  }

  const domain = `gui/${deps.uid}`;
  let result = deps.run(
    darwin
      ? ['launchctl', 'kickstart', '-k', `${domain}/${SERVICE.launchdServerLabel}`]
      : ['systemctl', '--user', 'restart', SERVICE.systemctl],
  );
  // kickstart only knows loaded jobs; one that was booted out has to be loaded.
  if (darwin && result.exitCode !== 0) {
    result = deps.run(['launchctl', 'bootstrap', domain, definition]);
  }
  if (result.exitCode !== 0) {
    console.error(t('restart.failed'));
    console.error(result.stderr.trim());
    return false;
  }

  await deps.sleep(SETTLE_MS);
  const first = servicePid(deps);
  await deps.sleep(CONFIRM_MS);
  const second = servicePid(deps);

  if (!first || first !== second) {
    const logs = darwin
      ? `tail ~/${IDENTITY.dataDirName}/${IDENTITY.binaryName}.log`
      : `journalctl --user -u ${SERVICE.systemctl} -n 50`;
    console.error(t('restart.didNotStay'));
    console.error(`  ${t('restart.portHint', { product: IDENTITY.productName })}`);
    console.error(`  ${t('restart.retryHint', { bin: IDENTITY.binaryName })}`);
    console.error(`  ${t('restart.logsHint', { command: logs })}`);
    return false;
  }

  console.log(t('restart.done', { pid: second ?? '' }));
  return true;
}
