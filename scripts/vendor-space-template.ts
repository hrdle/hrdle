#!/usr/bin/env bun
/**
 * Copy a checkout of the template repository into the binary's bundled copy:
 *
 *   bun scripts/vendor-space-template.ts ~/repos/space-template
 *
 * The bundled copy is what a machine that cannot reach GitHub is given, so
 * vendor a tag, not a working tree. Every file gains `.tmpl`, which keeps the
 * template's own `app.ts` out of this repository's typecheck and lint, and
 * `bundled.ts` is written to import each of them.
 */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

interface Entry {
  from: string;
}

const source = process.argv[2];
if (!source) {
  console.error('usage: bun scripts/vendor-space-template.ts <checkout of the template repository>');
  process.exit(1);
}

const root = resolve(source);
const target = resolve(import.meta.dir, '../backend/src/services/main-template/bundle');
const manifest = JSON.parse(await readFile(join(root, 'template.json'), 'utf-8')) as {
  version: string;
  managed: Entry[];
  initial: Entry[];
  samples?: Entry[];
  greeting?: string;
  partials: Record<string, string>;
};
const paths = [
  'template.json',
  ...manifest.managed.map((e) => e.from),
  ...manifest.initial.map((e) => e.from),
  ...(manifest.samples ?? []).map((e) => e.from),
  ...(manifest.greeting ? [manifest.greeting] : []),
  ...Object.values(manifest.partials),
];

await rm(target, { recursive: true, force: true });
for (const path of paths) {
  const to = join(target, `${path}.tmpl`);
  await mkdir(dirname(to), { recursive: true });
  await cp(join(root, path), to);
}

const imports = paths.map((p, i) => `import f${i} from './bundle/${p}.tmpl' with { type: 'text' };`);
const entries = paths.map((p, i) => `  ${JSON.stringify(p)}: f${i},`);
await writeFile(
  resolve(target, '../bundled.ts'),
  `// Written by scripts/vendor-space-template.ts from template ${manifest.version}. Do not edit.
${imports.join('\n')}

/** The template repository's files, by their path there. */
export const BUNDLED_FILES: Readonly<Record<string, string>> = {
${entries.join('\n')}
};
`,
);
console.log(`vendored template ${manifest.version}: ${paths.length} files`);
