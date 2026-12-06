import { rexVersionService } from './rex-version';

/**
 * Updates Rex and restarts its server, from the dashboard's button. The
 * restart ends every pane's program, and Rex starts again the ones whose
 * resume command it trusts, so it happens only when someone asks for it.
 *
 * It outlives its request: the installer downloads a release, which can take
 * longer than a browser waits, so the caller polls `status()`.
 */

const INSTALL_SCRIPT = 'curl -fsSL https://pkgs.superlogical.com/rex/install.sh | sh -s -- --user';
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

type Run = (argv: string[], timeoutMs: number) => Promise<{ ok: boolean; out: string }>;

const run: Run = async (argv, timeoutMs) => {
  const proc = Bun.spawn(argv, { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  try {
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { ok: (await proc.exited) === 0, out: `${out}${err}`.trim() };
  } finally {
    clearTimeout(timer);
  }
};

/** The last lines say why an installer failed; the rest is its progress. */
function tail(out: string): string {
  return out.split('\n').slice(-5).join('\n');
}

export class RexUpdater {
  private applying = false;
  private error: string | null = null;

  constructor(private readonly exec: Run = run) {}

  status(): { applying: boolean; error: string | null } {
    return { applying: this.applying, error: this.error };
  }

  /** `install` false restarts the server only, for a rex already installed but not yet running. */
  start(install: boolean): boolean {
    if (this.applying) return false;
    this.applying = true;
    this.error = null;
    void this.apply(install)
      .catch((err: unknown) => {
        this.error = err instanceof Error ? err.message : String(err);
        console.error('[rex-update]', this.error);
      })
      .finally(() => {
        this.applying = false;
        rexVersionService.invalidate();
      });
    return true;
  }

  private async apply(install: boolean): Promise<void> {
    if (install) {
      console.log('[rex-update] running the Rex installer');
      const r = await this.exec(['sh', '-c', INSTALL_SCRIPT], INSTALL_TIMEOUT_MS);
      if (!r.ok) throw new Error(`the Rex installer failed: ${tail(r.out) || 'no output'}`);
    }
    console.log('[rex-update] restarting the Rex server');
    const r = await this.exec(['systemctl', '--user', 'restart', 'rex.service'], 60_000);
    if (!r.ok) throw new Error(`could not restart the Rex server: ${tail(r.out) || 'no output'}`);
  }
}

export const rexUpdater = new RexUpdater();
