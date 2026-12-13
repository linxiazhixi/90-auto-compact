import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createProgressStore } from "./progress-store.js";
import { API_SITES } from "./policy.js";
import { createChannelCounter } from "./channel-counter.js";

let active;

export function createDashboardHost(input = {}, options = {}, { retryDelayMs = 1000, codexHome } = {}) {
  const port = Number.isInteger(options.panelPort) && options.panelPort >= 0 && options.panelPort < 65536
    ? options.panelPort : 3499;
  const directory = input.directory || process.env.XDG_CONFIG_HOME && join(process.env.XDG_CONFIG_HOME, "magpie");
  if (!directory) throw new Error("Magpie did not provide a data directory");
  const store = createProgressStore({ dataDirectory: directory, codexHome });
  const counter = createChannelCounter({ dataDirectory: directory });
  const token = randomBytes(32).toString("hex");
  const uiRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "ui");
  let retry;
  let closed = false;
  const host = {
    store, counter, server: null, error: null,
    close() {
      closed = true;
      clearTimeout(retry);
      host.server?.stop(true);
      host.server = null;
    },
  };
  function start() {
    if (closed || host.server) return;
    try {
      host.server = Bun.serve({
        hostname: "127.0.0.1",
        port,
        async fetch(request) {
          const url = new URL(request.url);
          if (request.headers.get("host") !== `127.0.0.1:${host.server?.port || port}`) return new Response("Forbidden", { status: 403 });
          const headers = {
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors *",
          };
          if (url.pathname === "/api/sessions" || /^\/api\/sessions\/[^/]+(?:\/[^/]+)?$/.test(url.pathname)) {
            const origin = request.headers.get("origin");
            if (origin && origin !== "null" && origin !== url.origin) return new Response("Forbidden", { status: 403 });
            if (origin) headers["Access-Control-Allow-Origin"] = origin;
            headers["Vary"] = "Origin";
            headers["Access-Control-Allow-Methods"] = "GET, HEAD, POST, DELETE, OPTIONS";
            headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
            headers["Access-Control-Expose-Headers"] = "X-Magpie-Session-Expired";
            if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
            // A sandboxed frame has Origin:null. A random per-process token stops
            // unrelated local sites from reading session titles and identifiers.
            if (request.headers.get("authorization") !== `Bearer ${token}`) {
              return new Response("Forbidden", { status: 403,
                headers: { ...headers, "X-Magpie-Session-Expired": "1" } });
            }
            if (url.pathname === "/api/sessions" && ["GET", "HEAD"].includes(request.method)) {
              return Response.json(await store.snapshot(), { headers });
            }
            if (url.pathname === "/api/sessions/cleanup" && request.method === "POST") {
              try {
                return Response.json(await store.cleanupDeleted(), { headers });
              } catch {
                return Response.json({ error: "暂时无法核对本机会话；没有清理任何记录。" }, { status: 503, headers });
              }
            }
            const match = /^\/api\/sessions\/([^/]+)(?:\/([^/]+))?$/.exec(url.pathname);
            if (match && request.method === "DELETE") {
              let siteId = match[2] ? match[1] : "xingchi";
              const rawId = match[2] || match[1];
              let id;
              try { siteId = decodeURIComponent(siteId); id = decodeURIComponent(rawId); }
              catch { /* rejected below */ }
              if (!id || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(id) ||
                  !API_SITES.some(site => site.id === siteId)) {
                return Response.json({ error: "无效的会话 ID。" }, { status: 400, headers });
              }
              try {
                return Response.json(await store.remove(id, siteId), { headers });
              } catch {
                return Response.json({ error: "无法保存面板记录，移除失败。" }, { status: 503, headers });
              }
            }
            return new Response("Method not allowed", { status: 405, headers });
          }
          if (url.pathname !== "/" || request.method !== "GET") return new Response("Not found", { status: 404 });
          const html = (await Bun.file(join(uiRoot, "dashboard.html")).text())
            .replace("__SESSION_TOKEN__", token);
          return new Response(html, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
        },
      });
      if (host.error) console.info(`[xingchi-guard] Dashboard recovered on port ${port}`);
      host.error = null;
    } catch (cause) {
      // Overlapping hosts can briefly hold the same port during reload.
      // Keep the guard loaded, then bind once the previous host releases it.
      if (!host.error) console.warn(`[xingchi-guard] Dashboard unavailable on port ${port}; retrying automatically; compaction guard remains enabled: ${String(cause)}`);
      host.error = String(cause);
      retry = setTimeout(start, retryDelayMs);
      retry.unref?.();
    }
  }
  start();
  return host;
}

export function dashboardHost(input = {}, options = {}) {
  if (!active) active = createDashboardHost(input, options);
  return active;
}
