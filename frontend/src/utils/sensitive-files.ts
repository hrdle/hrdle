import { IDENTITY } from "../../../shared/identity";

/**
 * Files that may hold a secret: keys, tokens, passwords. They open in the
 * built-in viewer whatever viewer was chosen for their type. A viewer's frame
 * stops accidents, not every way out (`services/viewers/viewer-frame.ts` on
 * the server lists what it does not stop), so for these files this check is
 * the guard. Picking a viewer for one such file still works, once, and is not
 * remembered.
 *
 * Errs on the side of catching too much: a false match costs a tap, a miss
 * costs the secret.
 */

/** A folder anywhere in the path that holds credentials as a whole. */
const SECRET_DIRS = new Set([
	".ssh",
	".gnupg",
	".aws",
	".azure",
	".kube",
	".docker",
	".password-store",
	".1password",
	IDENTITY.dataDirName,
]);

/** A folder pair, `<parent>/<child>`, where the whole folder is credentials. */
const SECRET_SUBDIRS = [".config/gh", ".config/gcloud", ".config/rclone", ".config/op", ".local/share/keyrings"];

/** A file at the end of a path: a settings file that is where keys are written. */
const SECRET_SUFFIXES = [".claude/settings.json", ".claude/settings.local.json", ".git/config"];

const SECRET_NAMES = new Set([
	".dev.vars",
	".mcp.json",
	".claude.json",
	"kubeconfig",
	"wp-config.php",
	// Where a shell's environment, and so its keys, are set, and where a
	// command line typed with a key in it is kept.
	".zshenv",
	".zshrc",
	".zprofile",
	".zlogin",
	".bashrc",
	".bash_profile",
	".bash_login",
	".profile",
	".netrc",
	".npmrc",
	".pypirc",
	".git-credentials",
	".pgpass",
	".htpasswd",
	"credentials",
	"credentials.json",
	".credentials.json",
	"auth.json",
	"id_rsa",
	"id_dsa",
	"id_ecdsa",
	"id_ed25519",
	"known_hosts",
	"authorized_keys",
]);

const SECRET_EXTENSIONS = new Set([
	"pem",
	"key",
	"crt",
	"cer",
	"der",
	"p12",
	"pfx",
	"jks",
	"keystore",
	"kdbx",
	"gpg",
	"asc",
	"ovpn",
	"tfstate",
	"tfvars",
]);

/** Words in a file's name that say what it holds. */
const SECRET_WORDS = /(secret|token|passw(or)?d|credential|private[_-]?key|api[_-]?key|service[_-]?account|kubeconfig)/i;

/** A copy left beside the original says what the original holds. */
const BACKUP = /(\.(bak|backup|old|orig|save|swp|tmp|copy|\d+)|~)$/;

export function isSensitivePath(path: string): boolean {
	const parts = path.split("/").filter(Boolean);
	let name = (parts.at(-1) ?? "").toLowerCase();
	const dirs = parts.slice(0, -1).map((p) => p.toLowerCase());
	if (dirs.some((d) => SECRET_DIRS.has(d))) return true;
	const joined = `/${dirs.join("/")}/`;
	if (SECRET_SUBDIRS.some((sub) => joined.includes(`/${sub}/`))) return true;
	while (BACKUP.test(name)) name = name.replace(BACKUP, "");
	if (SECRET_SUFFIXES.some((suffix) => `${joined}${name}`.endsWith(`/${suffix}`))) return true;
	if (name.startsWith(".env") || name.endsWith(".env") || name.includes(".env.")) return true;
	if (SECRET_NAMES.has(name)) return true;
	if (/^id_(rsa|dsa|ecdsa|ed25519)/.test(name) || /history$/.test(name)) return true;
	if (name.split(".").slice(1).some((ext) => SECRET_EXTENSIONS.has(ext))) return true;
	return SECRET_WORDS.test(name);
}
