- A space lives in `spaces/<name>/`. `<name>` is its URL: lowercase ASCII
  letters, digits, `-` and `_`, starting with a letter or digit.
- `app.ts` default-exports a Hono app. {{product}} runs it in its own process
  on the first request, and restarts it when a `.ts`, `.js`, `.sql` or `.json`
  file in the folder changes. `index.html` is read per request, so it needs no
  restart.
- Data goes in `c.env.DB`, which speaks Cloudflare D1's API:
  `prepare(sql).bind(...).all()` (`{ results }`), `.first()`, `.first("col")`,
  `.run()`, `.raw()`, plus `DB.batch([...])`. Never write the database file
  directly.
- `schema.sql` runs on every start: every statement must be safe to repeat
  (`CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`). To change a
  table later, add an `ALTER TABLE` only through a guard the app checks itself,
  or a new table.
- The page is served under `/spaces/<name>/`, so it uses relative URLs only
  (`fetch("api/items")`, never `"/api/items"`).
- The page runs sandboxed in its own origin: `localStorage`, `sessionStorage`
  and cookies are not available. Keep state in the database.
- Packages are imported by name and fetched on first run. Do not add a
  `package.json` or run `bun install`: a `node_modules` folder turns that off.
- `space.json` holds the `title` and one-line `description` shown in the
  person's list of spaces. Write both in the person's language.
- `space.json` also says which template the space started from: `template.version`,
  and `template.runtime`, the contract with {{product}} its code is written for. Keep
  both as they are.
- The order of that list and which spaces are off it are kept in
  `.{{binary}}/spaces.json`, which {{product}} writes. Leave it alone; a space
  taken off the list is still there and still served.
- Design for a phone first, dark and light (`prefers-color-scheme`), with
  touch targets at least 44px tall.
- `screenshot.png` in the folder is the space's picture: shown beside it
  in the list and under every link to it in the chat. After making a space or
  changing how it looks, save one at phone size (390x844) from a headless
  browser, showing the space in use rather than empty.
