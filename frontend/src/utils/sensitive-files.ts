import { IDENTITY } from "../../../shared/identity";

/**
 * Files that may hold a secret: keys, tokens, passwords. They open in the
 * built-in viewer whatever viewer was chosen for their type, because a viewer
 * is code the main wrote and its frame cannot be proven to send nothing
 * (WebRTC is outside CSP). Picking a viewer for one such file still works,
 * once, and is not remembered.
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
const SECRET_SUBDIRS = [".config/gh", ".config/gcloud", ".local/share/keyrings"];

const SECRET_NAMES = new Set([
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
const SECRET_WORDS = /(secret|token|passw(or)?d|credential|private[_-]?key|api[_-]?key)/i;

export function isSensitivePath(path: string): boolean {
	const parts = path.split("/").filter(Boolean);
	const name = (parts.at(-1) ?? "").toLowerCase();
	const dirs = parts.slice(0, -1).map((p) => p.toLowerCase());
	if (dirs.some((d) => SECRET_DIRS.has(d))) return true;
	const joined = `/${dirs.join("/")}/`;
	if (SECRET_SUBDIRS.some((sub) => joined.includes(`/${sub}/`))) return true;
	if (name === ".env" || name.startsWith(".env.") || name.endsWith(".env")) return true;
	if (SECRET_NAMES.has(name)) return true;
	if (/^id_[a-z0-9]+$/.test(name)) return true;
	const ext = /\.([^.]+)$/.exec(name)?.[1];
	if (ext && SECRET_EXTENSIONS.has(ext)) return true;
	return SECRET_WORDS.test(name);
}
