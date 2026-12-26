import { IDENTITY, userAgent } from '../../../shared/identity';
import { t } from '../i18n';
import { VERSION } from '../version';

const GITHUB_REPO = IDENTITY.repo;

export interface GitHubRelease {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  assets: {
    name: string;
    browser_download_url: string;
  }[];
}

interface GitHubTokenInfo {
  token: string;
  source: 'GITHUB_TOKEN' | 'GH_TOKEN' | 'gh CLI';
}

export function getGitHubToken(): GitHubTokenInfo | null {
  if (process.env.GITHUB_TOKEN) {
    return { token: process.env.GITHUB_TOKEN, source: 'GITHUB_TOKEN' };
  }
  if (process.env.GH_TOKEN) {
    return { token: process.env.GH_TOKEN, source: 'GH_TOKEN' };
  }
  try {
    const proc = Bun.spawnSync(['gh', 'auth', 'token'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (proc.exitCode === 0) {
      const token = new TextDecoder().decode(proc.stdout).trim();
      if (token) return { token, source: 'gh CLI' };
    }
  } catch {
    // gh not installed — fall through
  }
  return null;
}

/**
 * The published releases, newest first as GitHub lists them. A page of 100
 * rather than `releases/latest`: the timer wants the newest release on its own
 * line, and once a later line is published that is no longer the latest.
 */
export async function getReleases(tokenInfo: GitHubTokenInfo | null): Promise<GitHubRelease[] | null> {
  const headers: Record<string, string> = {
    'Accept': 'application/vnd.github.v3+json',
    'User-Agent': userAgent(VERSION),
  };
  if (tokenInfo) {
    headers.Authorization = `Bearer ${tokenInfo.token}`;
  }

  try {
    const response = await fetch(
      `https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=100`,
      { headers }
    );

    if (response.ok) {
      const releases: GitHubRelease[] = await response.json();
      return releases.filter((r) => !r.draft && !r.prerelease);
    }
    if (response.status === 404) {
      return null;
    }
    if (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0') {
      console.error(`${t(tokenInfo ? 'update.rateLimitedAuth' : 'update.rateLimitedAnon')}`);
      const resetHeader = response.headers.get('x-ratelimit-reset');
      if (resetHeader) {
        const resetDate = new Date(parseInt(resetHeader, 10) * 1000);
        console.error(`   ${t('update.rateLimitResetAt', { time: resetDate.toLocaleString() })}`);
      }
      if (!tokenInfo) {
        console.error(`${t('update.rateLimitHintAnon')}`);
        console.error('   - export GITHUB_TOKEN=<token>');
        console.error('   - gh auth login');
      }
      return null;
    }
    throw new Error(`GitHub API error: ${response.status}`);
  } catch (_error) {
    console.error(`${t('update.githubConnectionFailed')}`);
    return null;
  }
}

/**
 * The newest release tag, for callers that only want to *report* whether one
 * exists — the dashboard's version panel. `checkAndUpdate` remains the only
 * path that acts on it.
 */
export async function fetchLatestReleaseTag(): Promise<string | null> {
  const releases = await getReleases(getGitHubToken());
  return releases ? (pickReleases(releases, VERSION).newest?.tag_name ?? null) : null;
}

function parseVersion(version: string): number[] {
  // Remove 'v' prefix if present
  const clean = version.replace(/^v/, '');
  return clean.split('.').map(n => parseInt(n, 10));
}

export function isNewerVersion(latest: string, current: string): boolean {
  const latestParts = parseVersion(latest);
  const currentParts = parseVersion(current);

  for (let i = 0; i < Math.max(latestParts.length, currentParts.length); i++) {
    const l = latestParts[i] || 0;
    const c = currentParts[i] || 0;
    if (l > c) return true;
    if (l < c) return false;
  }
  return false;
}

/**
 * The release line a version belongs to: the major, or `0.<minor>` while the
 * major is 0. A release that cannot be taken unattended - one that needs
 * something installed first, or changes what the server runs on - starts a new
 * line, and the timer never crosses one.
 */
function releaseLine(version: string): string {
  const [major = 0, minor = 0] = parseVersion(version);
  return major === 0 ? `0.${minor}` : `${major}`;
}

/** Whether `hrdle update --auto` may install `latest` over `current`. */
export function isAutoUpdatable(latest: string, current: string): boolean {
  return isNewerVersion(latest, current) && releaseLine(latest) === releaseLine(current);
}

/**
 * The newest release of all, which `hrdle update` by hand installs, and the
 * newest on `current`'s line, which is all the timer may install. They differ
 * once a new line is published, and the old line can still get a patch.
 */
export function pickReleases<R extends { tag_name: string }>(
  releases: R[],
  current: string,
): { newest: R | null; inLine: R | null } {
  let newest: R | null = null;
  let inLine: R | null = null;
  for (const r of releases) {
    if (!newest || isNewerVersion(r.tag_name, newest.tag_name)) newest = r;
    if (
      releaseLine(r.tag_name) === releaseLine(current) &&
      (!inLine || isNewerVersion(r.tag_name, inLine.tag_name))
    ) {
      inLine = r;
    }
  }
  return { newest, inLine };
}
