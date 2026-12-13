import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const html = await readFile(new URL("../ui/dashboard.html", import.meta.url), "utf8");
const oldToken = "a".repeat(64);
const newToken = "b".repeat(64);
const source = /<script>([\s\S]*?)<\/script>/.exec(html)[1].replace("__SESSION_TOKEN__", oldToken);

async function boot(replies) {
  const calls = [];
  const nodes = new Map();
  const element = () => ({ value: "", textContent: "", hidden: false, disabled: false,
    children: [], style: {}, dataset: {}, addEventListener(type, handler) { this[`on${type}`] = handler; },
    setAttribute(name, value) { this[name] = value; },
    replaceChildren(...children) { this.children = children; }, append(...children) { this.children.push(...children); } });
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const context = {
    URLSearchParams, AbortSignal, Date, parent: {}, window: {},
    location: { search: "?theme=light" },
    document: { hidden: false, documentElement: { dataset: {} },
      getElementById: node, querySelector: () => element(),
      querySelectorAll: () => ["all", "xingchi", "omniai", "apikey-casa", "chatflowsai"].map(site => {
        const button = node(`site-${site}`);
        button.dataset.site = site;
        return button;
      }),
      createElement: element, addEventListener() {} },
    ResizeObserver: class { observe() {} }, setInterval() {},
    fetch: async (url, options) => {
      calls.push({ url, options });
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      assert.ok(reply, "unexpected request");
      return reply;
    },
  };
  vm.runInNewContext(source, context);
  // Drain the async startup refresh, including token renewal and JSON parsing.
  for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
  return { calls, nodes };
}

async function drain() {
  for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
}

test("open dashboard renews an expired host token then resumes polling", async () => {
  const result = await boot([
    new Response("Forbidden", { status: 403, headers: { "X-Magpie-Session-Expired": "1" } }),
    new Response(`let token = "${newToken}";`),
    Response.json({ sessions: [], pending: 0, refreshedAt: Date.now() }),
  ]);
  assert.deepEqual(result.calls.map(c => c.url), ["api/sessions", "./", "api/sessions"]);
  assert.equal(result.calls[0].options.headers.Authorization, `Bearer ${oldToken}`);
  assert.equal(result.calls[2].options.headers.Authorization, `Bearer ${newToken}`);
  assert.equal(result.nodes.get("notice").hidden, true);
  assert.equal(typeof result.nodes.get("cleanup").onclick, "function");
});

test("session delete control removes only that row and refreshes the panel", async () => {
  const session = { id: "active-session", siteId: "xingchi", title: "Active", rounds: 37, limit: 90, signalSent: false, updatedAt: Date.now() };
  const result = await boot([
    Response.json({ sessions: [session], pending: 0, refreshedAt: Date.now() }),
    Response.json({ removed: 1 }),
    Response.json({ sessions: [], pending: 0, refreshedAt: Date.now() }),
  ]);
  const remove = result.nodes.get("rows").children[0].children[5].children[0];
  assert.match(remove.title, /只移除面板记录/);
  remove.onclick();
  await drain();
  assert.equal(result.calls[1].url, "api/sessions/xingchi/active-session");
  assert.equal(result.calls[1].options.method, "DELETE");
  assert.equal(result.nodes.get("result").textContent.includes("重新显示"), true);
  assert.deepEqual(result.calls.map(call => call.url), ["api/sessions", "api/sessions/xingchi/active-session", "api/sessions"]);
});

test("cleanup control posts cleanup and reports the removed record count", async () => {
  const result = await boot([
    Response.json({ sessions: [], pending: 1, refreshedAt: Date.now() }),
    Response.json({ removed: 1 }),
    Response.json({ sessions: [], pending: 0, refreshedAt: Date.now() }),
  ]);
  result.nodes.get("cleanup").onclick();
  await drain();
  assert.equal(result.calls[1].url, "api/sessions/cleanup");
  assert.equal(result.calls[1].options.method, "POST");
  assert.match(result.nodes.get("result").textContent, /清理 1 条/);
});

test("four site filters show separate counts and isolate a shared conversation", async () => {
  const siteIds = ["xingchi", "omniai", "apikey-casa", "chatflowsai"];
  const result = await boot([Response.json({
    sessions: siteIds.map((siteId, i) => ({ id:"shared-session", siteId, title:"Shared", rounds:40 + i,
      limit:90, updatedAt:Date.now() })), pending:0, refreshedAt:Date.now(),
  })]);
  assert.equal(result.nodes.get("rows").children.length, 4);
  for (const site of siteIds) {
    const filter = result.nodes.get(`site-${site}`);
    assert.match(filter.textContent, / · 1$/);
    filter.onclick();
    assert.equal(filter["aria-pressed"], "true");
    const visible = result.nodes.get("rows").children;
    assert.equal(visible.length, 1);
    assert.equal(visible[0].children[0].textContent, filter.textContent.replace(/ · 1$/, ""));
  }
  result.nodes.get("site-all").onclick();
  assert.equal(result.nodes.get("rows").children.length, 4);
});

test("ordinary forbidden response does not renew credentials", async () => {
  const result = await boot([new Response("Forbidden", { status: 403 })]);
  assert.equal(result.calls.length, 1);
  assert.equal(result.nodes.get("notice").hidden, false);
});

test("legacy history estimates are labelled until a verified site count arrives", async () => {
  const result = await boot([Response.json({
    sessions: [{ id:"legacy", siteId:"omniai", rounds:5, limit:90, estimated:true, updatedAt:Date.now() }],
    pending:0, refreshedAt:Date.now(),
  })]);
  assert.equal(result.nodes.get("rows").children[0].children[3].textContent, "旧版估算 · 待更新");
});

test("service unavailability preserves the page and reports a recoverable error", async () => {
  const result = await boot([new TypeError("connection refused")]);
  assert.equal(result.calls.length, 1);
  assert.match(result.nodes.get("notice").textContent, /暂时无法读取/);
});
