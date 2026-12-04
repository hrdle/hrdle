import { Hono } from "hono";

// env.DB speaks Cloudflare D1's API: prepare(sql).bind(...).all() / first() / run().
type Env = { Bindings: { DB: any } };

const app = new Hono<Env>();
const DAY = /^\d{4}-\d{2}-\d{2}$/;

app.get("/", async (c) => c.html(await Bun.file(new URL("./index.html", import.meta.url)).text()));

// Days are the page's own dates: the person's day ends at their midnight, not the server's.
app.get("/api/state", async (c) => {
  const from = c.req.query("from") ?? "";
  if (!DAY.test(from)) return c.json({ error: "from must be YYYY-MM-DD" }, 400);
  const { results: habits } = await c.env.DB.prepare("SELECT id, name FROM habits ORDER BY id").all();
  const { results: checks } = await c.env.DB.prepare("SELECT habit_id, day FROM checks WHERE day >= ?").bind(from).all();
  const seeded = (await c.env.DB.prepare("SELECT value FROM meta WHERE key = 'seeded'").first("value")) !== null;
  return c.json({ habits, checks, seeded });
});

// The first habits come from the page, in the language it is read in.
app.post("/api/seed", async (c) => {
  const { names } = await c.req.json<{ names: string[] }>();
  const done = await c.env.DB.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('seeded', '1')").run();
  if (done.meta?.changes === 0) return c.json({ ok: true });
  const now = Date.now();
  await c.env.DB.batch(
    (names ?? []).slice(0, 5).map((name) =>
      c.env.DB.prepare("INSERT INTO habits (name, created_at) VALUES (?, ?)").bind(String(name).slice(0, 40), now),
    ),
  );
  return c.json({ ok: true });
});

app.post("/api/habits", async (c) => {
  const { name } = await c.req.json<{ name: string }>();
  if (!name?.trim()) return c.json({ error: "name is required" }, 400);
  await c.env.DB.prepare("INSERT INTO habits (name, created_at) VALUES (?, ?)").bind(name.trim().slice(0, 40), Date.now()).run();
  return c.json({ ok: true });
});

app.delete("/api/habits/:id", async (c) => {
  const id = c.req.param("id");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM checks WHERE habit_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM habits WHERE id = ?").bind(id),
  ]);
  return c.json({ ok: true });
});

app.put("/api/checks", async (c) => {
  const { habitId, day, done } = await c.req.json<{ habitId: number; day: string; done: boolean }>();
  if (!DAY.test(day ?? "")) return c.json({ error: "day must be YYYY-MM-DD" }, 400);
  const sql = done
    ? "INSERT OR IGNORE INTO checks (habit_id, day) VALUES (?, ?)"
    : "DELETE FROM checks WHERE habit_id = ? AND day = ?";
  await c.env.DB.prepare(sql).bind(habitId, day).run();
  return c.json({ ok: true });
});

export default app;
