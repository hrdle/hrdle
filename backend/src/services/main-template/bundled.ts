// Written by scripts/vendor-space-template.ts from template 0.1.0. Do not edit.
import f0 from './bundle/template.json.tmpl' with { type: 'text' };
import f1 from './bundle/rules/main.md.tmpl' with { type: 'text' };
import f2 from './bundle/rules/spaces.md.tmpl' with { type: 'text' };
import f3 from './bundle/skills/new-space/SKILL.md.tmpl' with { type: 'text' };
import f4 from './bundle/skills/new-space/template/app.ts.tmpl' with { type: 'text' };
import f5 from './bundle/skills/new-space/template/index.html.tmpl' with { type: 'text' };
import f6 from './bundle/skills/new-space/template/schema.sql.tmpl' with { type: 'text' };
import f7 from './bundle/skills/new-space/template/space.json.tmpl' with { type: 'text' };
import f8 from './bundle/initial/CLAUDE.md.tmpl' with { type: 'text' };
import f9 from './bundle/partials/contract.md.tmpl' with { type: 'text' };

/** The template repository's files, by their path there. */
export const BUNDLED_FILES: Readonly<Record<string, string>> = {
  "template.json": f0,
  "rules/main.md": f1,
  "rules/spaces.md": f2,
  "skills/new-space/SKILL.md": f3,
  "skills/new-space/template/app.ts": f4,
  "skills/new-space/template/index.html": f5,
  "skills/new-space/template/schema.sql": f6,
  "skills/new-space/template/space.json": f7,
  "initial/CLAUDE.md": f8,
  "partials/contract.md": f9,
};
