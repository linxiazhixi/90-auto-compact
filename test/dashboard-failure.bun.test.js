import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { mkdir, writeFile } from "node:fs/promises";
import plugin from "../src/plugin-host.js";
import { dashboardHost, createDashboardHost } from "../src/dashboard-host.js";
import { onRequest, onProvider, onEvent } from "../src/guard.middleware.js";
import { ROUND_MARKER } from "../src/request-scope.js";

test("occupied dashboard port leaves plugin startup and compaction guard working", async () => {
  const directory = await mkdtemp(join(tmpdir(), "xingchi-port-conflict-"));
  const occupied = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("occupied") });
  try {
    expect(await plugin.server({ directory }, { panelPort: occupied.port })).toEqual({});
    const host = dashboardHost();
    expect(host.server).toBeNull();
    expect(host.error).toBeTruthy();
    expect(typeof host.store.record).toBe("function");
    const ctx = { agent: "codex", protocol: "responses", path: "/v1/responses",
      provider: { origin: "https://api.xingchiapi.com" }, state: {}, options: {} };
    const body = onRequest({ input: [], [ROUND_MARKER]: {
      version: 2, id: "port-conflict-session", windowId: "w", token: "fixture",
      counts: { xingchi: 89 },
    } }, ctx);
    onProvider(body, ctx);
    const event = { type: "response.completed", response: { status: "completed",
      usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } } };
    const result = onEvent(event, ctx);
    expect(result.response.usage.total_tokens).toBe(10000000);
    expect(result.response.usage.x_magpie_xingchi_progress.limit).toBe(90);
  } finally {
    dashboardHost().close();
    occupied.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
});

test("overlapping hosts recover on the same port and reject the previous token", async () => {
  const directory = await mkdtemp(join(tmpdir(), "xingchi-port-recovery-"));
  const occupied = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("occupied") });
  const port = occupied.port;
  const host = createDashboardHost({ directory }, { panelPort: port }, { retryDelayMs: 20 });
  let next;
  try {
    expect(host.server).toBeNull();
    occupied.stop(true);
    for (let attempt = 0; attempt < 100 && !host.server; attempt++) await Bun.sleep(20);
    expect(host.server).not.toBeNull();
    expect(host.error).toBeNull();
    const base = `http://127.0.0.1:${port}/`;
    const html = await (await fetch(base)).text();
    const token = /let token = "([a-f0-9]{64})"/.exec(html)[1];
    expect((await fetch(`${base}api/sessions`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
    // A replacement host initially overlaps, then takes the same port without
    // a Magpie restart once the original host exits.
    next = createDashboardHost({ directory }, { panelPort: port }, { retryDelayMs: 20 });
    host.close();
    for (let attempt = 0; attempt < 100 && !next.server; attempt++) await Bun.sleep(20);
    expect(next.server).not.toBeNull();
    const stale = await fetch(`${base}api/sessions`, { headers: { Authorization: `Bearer ${token}` } });
    expect(stale.status).toBe(403);
    expect(stale.headers.get("X-Magpie-Session-Expired")).toBe("1");
    const unrelated = await fetch(`${base}api/sessions`, { headers: { Origin: "https://unrelated.example" } });
    expect(unrelated.status).toBe(403);
    expect(unrelated.headers.get("Access-Control-Allow-Origin")).toBeNull();
  } finally {
    host.close();
    next?.close();
    occupied.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
});

test("dashboard actions clean deleted rows and re-add a manually removed row at its actual count", async () => {
  const directory = await mkdtemp(join(tmpdir(), "xingchi-dashboard-actions-"));
  const codexHome = join(directory, "codex");
  const rollout = join(codexHome, "sessions", "rollout-active-session.jsonl");
  await mkdir(join(codexHome, "sessions"), { recursive: true });
  await writeFile(rollout, "");
  const database = new Database(join(codexHome, "state_5.sqlite"));
  database.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT, rollout_path TEXT)");
  database.query("INSERT INTO threads VALUES ('active-session', 'Active', ?)").run(rollout);
  database.close();
  const host = createDashboardHost({ directory }, { panelPort: 0 }, { codexHome });
  try {
    const base = `http://127.0.0.1:${host.server.port}/`;
    const html = await (await fetch(base)).text();
    const token = /let token = "([a-f0-9]{64})"/.exec(html)[1];
    const headers = { Authorization: `Bearer ${token}` };
    const call = (path, method = "GET") => fetch(`${base}${path}`, { method, headers });
    await host.store.record({ id: "active-session", rounds: 7, limit: 90, updatedAt: 1, observedAt: 1 });
    await host.store.record({ id: "missing-session", rounds: 12, limit: 90, updatedAt: 1, observedAt: 1 });
    let response = await call("api/sessions");
    expect((await response.json()).sessions.map(row => row.id)).toEqual(["active-session"]);

    response = await call("api/sessions/cleanup", "POST");
    expect(await response.json()).toEqual({ removed: 1 });
    response = await call("api/sessions", "POST");
    expect(response.status).toBe(405);

    response = await call("api/sessions/xingchi/active-session", "DELETE");
    expect(await response.json()).toEqual({ removed: 1 });
    response = await call("api/sessions");
    expect((await response.json()).sessions).toEqual([]);

    await host.store.record({ id: "active-session", rounds: 37, limit: 90, updatedAt: 2, observedAt: 2 });
    response = await call("api/sessions");
    expect((await response.json()).sessions.map(row => [row.id, row.rounds]))
      .toEqual([["active-session", 37]]);
  } finally {
    host.close();
    await rm(directory, { recursive: true, force: true });
  }
});
