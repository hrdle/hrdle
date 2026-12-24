import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { IDENTITY } from "../../../../shared/identity";
import type { ViewerSummary } from "../../../../shared/types";
import { fileTypeKey, rememberedViewer, rememberViewer, viewersFor } from "../file-viewers";
import { isSensitivePath } from "../sensitive-files";

const original = globalThis.localStorage;
const store = new Map<string, string>();
globalThis.localStorage = {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => void store.set(k, v),
	removeItem: (k: string) => void store.delete(k),
	clear: () => store.clear(),
	key: () => null,
	length: 0,
} as Storage;
afterAll(() => {
	globalThis.localStorage = original;
});
beforeEach(() => store.clear());

const viewer = (name: string, extensions: string[], mimeTypes: string[] = []): ViewerSummary => ({
	name,
	title: name,
	extensions,
	mimeTypes,
});

describe("isSensitivePath", () => {
	test.each([
		"/home/u/app/.env",
		"/home/u/app/.env.local",
		"/home/u/app/prod.env",
		"/home/u/.ssh/config",
		"/home/u/.ssh/id_ed25519.pub",
		"/home/u/certs/server.pem",
		"/home/u/certs/server.KEY",
		"/home/u/.aws/credentials",
		"/home/u/.config/gh/hosts.yml",
		"/home/u/.netrc",
		`/home/u/${IDENTITY.dataDirName}/even-agent.json`,
		"/home/u/app/github_token.txt",
		"/home/u/app/client_secret.json",
		"/home/u/.claude/.credentials.json",
		"/home/u/.codex/auth.json",
		"/home/u/infra/terraform.tfstate",
		"/home/u/app/.envrc",
		"/home/u/app/.env-production",
		"/home/u/app/.env_backup",
		"/home/u/app/.dev.vars",
		"/home/u/keys/id_rsa.bak",
		"/home/u/keys/id_ed25519-work",
		"/home/u/keys/key.pem.bak",
		"/home/u/infra/terraform.tfstate.backup",
		"/home/u/app/.mcp.json",
		"/home/u/.claude.json",
		"/home/u/.claude/settings.json",
		"/home/u/app/.claude/settings.local.json",
		"/home/u/.zshenv",
		"/home/u/.zsh_history",
		"/home/u/.bash_history",
		"/home/u/app/.git/config",
		"/home/u/.kube2/kubeconfig",
		"/home/u/app/service-account.json",
		"/home/u/.config/rclone/rclone.conf",
		"/home/u/site/wp-config.php",
		"/home/u/app/.env~",
		"/home/u/.claude/settings.json.bak",
		"/home/u/app/.git/config.orig",
		"/home/u/.claude/settings.json-old",
		"/home/u/app/.git/config_old",
		"/home/u/.netrc-old",
		"/home/u/.npmrc_old",
		"/home/u/.claude.json-old",
		"/home/u/.claude/settings.json.bak2",
		"/home/u/.claude/settings.json.2026-12-20",
		"/home/u/app/.git/config.bak-20261220",
		"/home/u/.claude/settings.json.new",
		"/home/u/app/.git/config.rej",
		"/home/u/.zshrc.~1~",
		"/home/u/.claude/settings.json (1)",
		"/home/u/app/.git/modules/lib/config",
		"/home/u/app/.git/worktrees/wt/config.worktree",
	])("%s may hold a secret", (path) => {
		expect(isSensitivePath(path)).toBe(true);
	});

	test.each(["/home/u/app/README.md", "/home/u/app/src/environment.ts", "/home/u/app/keyboard.css", "/home/u/app/data.csv", "/home/u/app/notes.md.bak", "/home/u/app/history.md", "/home/u/app/src/config.ts", "/home/u/app/settings.json.bak", "/home/u/app/config.orig", "/home/u/app/package.json-old", "/home/u/app/src/config.ts.bak", "/home/u/app/whats_new.md", "/home/u/app/.git/HEAD", "/home/u/app/.git/modules/lib/HEAD"])(
		"%s is an ordinary file",
		(path) => {
			expect(isSensitivePath(path)).toBe(false);
		},
	);
});

describe("viewersFor", () => {
	const viewers = [viewer("slides", ["md"]), viewer("pics", [], ["image/*"]), viewer("csv", ["csv"], ["text/csv"])];

	test("by extension, whatever its case", () => {
		expect(viewersFor("/a/Notes.MD", "text/markdown", viewers).map((v) => v.name)).toEqual(["slides"]);
	});

	test("by MIME type, a family included", () => {
		expect(viewersFor("/a/photo", "image/png", viewers).map((v) => v.name)).toEqual(["pics"]);
		expect(viewersFor("/a/table.tsv", "text/csv; charset=utf-8", viewers).map((v) => v.name)).toEqual(["csv"]);
	});

	test("an extension matches the end of the name, not the middle", () => {
		expect(viewersFor("/a/md.txt", "text/plain", viewers)).toEqual([]);
	});
});

describe("remembered viewer", () => {
	test("is per file type", () => {
		rememberViewer("/a/one.md", "slides");
		expect(rememberedViewer("/b/two.MD")).toBe("slides");
		expect(rememberedViewer("/b/two.txt")).toBeNull();
		rememberViewer("/b/two.md", null);
		expect(rememberedViewer("/a/one.md")).toBeNull();
	});

	test("a file without an extension is remembered by its name", () => {
		expect(fileTypeKey("/a/Dockerfile")).toBe("dockerfile");
		expect(fileTypeKey("/a/.bashrc")).toBe(".bashrc");
		expect(fileTypeKey("/a/x.tar.gz")).toBe(".gz");
	});

	test("never applies to, nor is set from, a file that may hold a secret", () => {
		rememberViewer("/a/notes.txt", "plain");
		expect(rememberedViewer("/home/u/.ssh/notes.txt")).toBeNull();
		rememberViewer("/a/.env", "plain");
		expect(rememberedViewer("/a/.env")).toBeNull();
		expect(store.size).toBe(1);
	});
});
