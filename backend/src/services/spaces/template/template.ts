import appTs from './app.ts.tmpl' with { type: 'text' };
import indexHtml from './index.html.tmpl' with { type: 'text' };
import schemaSql from './schema.sql.tmpl' with { type: 'text' };
import spaceJson from './space.json.tmpl' with { type: 'text' };

/** The files a new space starts from, by the name each has in the space's folder. */
export const SPACE_TEMPLATE: ReadonlyArray<{ name: string; content: string }> = [
  { name: 'app.ts', content: appTs },
  { name: 'index.html', content: indexHtml },
  { name: 'schema.sql', content: schemaSql },
  { name: 'space.json', content: spaceJson },
];
