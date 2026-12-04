import { Hono } from "hono";

// env.DB speaks Cloudflare D1's API: prepare(sql).bind(...).all() / first() / run().
type Env = { Bindings: { DB: any } };

const app = new Hono<Env>();

// Read on every request, so an edit to the page shows on the next reload.
app.get("/", async (c) => c.html(await Bun.file(new URL("./index.html", import.meta.url)).text()));

app.get("/api/items", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM items ORDER BY done, created_at DESC").all();
  return c.json(results);
});

app.post("/api/items", async (c) => {
  const { text } = await c.req.json<{ text: string }>();
  if (!text?.trim()) return c.json({ error: "text is required" }, 400);
  await c.env.DB.prepare("INSERT INTO items (text, created_at) VALUES (?, ?)").bind(text.trim(), Date.now()).run();
  return c.json({ ok: true });
});

app.patch("/api/items/:id", async (c) => {
  const { done } = await c.req.json<{ done: boolean }>();
  await c.env.DB.prepare("UPDATE items SET done = ? WHERE id = ?").bind(done ? 1 : 0, c.req.param("id")).run();
  return c.json({ ok: true });
});

app.delete("/api/items/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM items WHERE id = ?").bind(c.req.param("id")).run();
  return c.json({ ok: true });
});

export default app;
