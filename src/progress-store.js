import { readdir, readFile, stat, mkdir, writeFile, rename } from "node:fs/promises";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { Database } from "bun:sqlite";
import { API_SITES } from "./policy.js";

export const PROGRESS_FIELD = "x_magpie_xingchi_progress";
const SITE_IDS = new Set(API_SITES.map((site) => site.id));

function progressKey(row) {
  return `${row.siteId}\0${row.id}`;
}

function sessionId(value) {
  if (typeof value !== "string") return "";
  const id = value.trim();
  return /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(id) ? id : "";
}

export function progressFromReply(reply, ctx) {
  if (ctx.success !== true || !["local", "magpie-key"].includes(ctx.origin)) return null;
  const progress = reply?.usage?.[PROGRESS_FIELD];
  if (!progress || ![1, 2].includes(progress.version) || !Number.isSafeInteger(progress.rounds) ||
      progress.rounds < 1 || !Number.isSafeInteger(progress.limit) || progress.limit < 1) return null;
  if (progress.siteId !== undefined && !SITE_IDS.has(progress.siteId)) return null;
  const siteId = progress.siteId || "xingchi";
  const metadata = ctx.request?.client_metadata || {};
  const id = sessionId(ctx.session) || sessionId(metadata.thread_id) || sessionId(ctx.request?.prompt_cache_key);
  if (!id) return null;
  if (progress.version === 2) {
    if (typeof progress.windowId !== "string" || !progress.windowId ||
        typeof progress.token !== "string" || !progress.token || !sessionId(progress.id)) return null;
    if (progress.increment !== undefined &&
        (!Number.isSafeInteger(progress.increment) || progress.increment < 1)) return null;
  }
  return {
    id: progress.version === 2 ? progress.id : id, siteId, rounds: progress.rounds, limit: progress.limit,
    ...(progress.version === 2 ? {
      version: 2, windowId: progress.windowId, token: progress.token,
      increment: progress.increment || 1,
    } : {}),
    signalSent: progress.signalSent === true,
    updatedAt: Date.now(),
  };
}

async function optionalDirectory(path) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function existing(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

// Read a consistent catalog snapshot without writing, migrating, or checkpointing
// Codex's database. Missing catalogs fall back to rollout files.
async function catalog(codexHome) {
  const files = (await optionalDirectory(codexHome))
    .filter((entry) => /^state_\d+\.sqlite$/.test(entry.name))
    .sort((a, b) => Number(b.name.match(/\d+/)[0]) - Number(a.name.match(/\d+/)[0]));
  if (!files.length) return null;
  const path = join(codexHome, files[0].name);
  const db = new Database(path, { readonly: true, create: false });
  try {
    db.exec("PRAGMA query_only = ON");
    return new Map(db.query("SELECT id, title, rollout_path FROM threads").all()
      .map((row) => [row.id, { title: row.title || "", path: row.rollout_path || "" }]));
  } finally {
    db.close();
  }
}

async function rolloutIndex(codexHome, wanted) {
  const found = new Map();
  async function visit(path) {
    for (const entry of await optionalDirectory(path)) {
      if (entry.isDirectory()) await visit(join(path, entry.name));
      else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        for (const id of wanted) {
          if (entry.name.endsWith(`-${id}.jsonl`) || entry.name === `${id}.jsonl`) {
            found.set(id, join(path, entry.name));
          }
        }
      }
    }
  }
  await visit(join(codexHome, "sessions"));
  await visit(join(codexHome, "archived_sessions"));
  return found;
}

async function trashedSessions(dataDirectory) {
  const ids = new Set();
  const root = join(dataDirectory, "trash", "sessions", "codex");
  for (const entry of await optionalDirectory(root)) {
    if (!entry.isDirectory()) continue;
    try {
      const record = JSON.parse(await readFile(join(root, entry.name, "session.json"), "utf8"));
      if (record.agent === "codex" && typeof record.id === "string") ids.add(record.id);
    } catch (error) {
      // An in-progress trash operation may not have written its manifest yet.
      if (error.code !== "ENOENT") throw error;
    }
  }
  return ids;
}

export function createProgressStore({
  dataDirectory,
  codexHome = process.env.CODEX_HOME || join(homedir(), ".codex"),
}) {
  const path = join(dataDirectory, "xingchi-api-95", "progress.json");
  let rows = new Map();
  let ready;
  let queue = Promise.resolve();
  let lastRefresh = 0;
  let warning = "";

  async function load() {
    if (!ready) ready = (async () => {
      try {
        const state = JSON.parse(await readFile(path, "utf8"));
        if (state.version !== 1 || !Array.isArray(state.sessions)) throw new Error("Unsupported progress file");
        rows = new Map(state.sessions.filter((row) => sessionId(row.id)).map((row) => {
          const normalized = { ...row, siteId: SITE_IDS.has(row.siteId) ? row.siteId : "xingchi" };
          return [progressKey(normalized), normalized];
        }));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    })();
    await ready;
  }

  async function commit(next) {
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.next`;
    await writeFile(temporary, JSON.stringify({ version: 1, sessions: [...next.values()] }), { mode: 0o600 });
    await rename(temporary, path);
    rows = next;
  }

  function serial(operation) {
    const task = queue.then(async () => { await load(); return operation(); });
    queue = task.catch(() => {});
    return task;
  }

  async function synchronize() {
    const deleted = await trashedSessions(dataDirectory);
    const native = await catalog(codexHome);
    const wanted = [...new Set([...rows.values()].map((row) => row.id))].filter((id) =>
      !native?.has(id) && !deleted.has(id) && ![...rows.values()].some((row) => row.id === id && native !== null && row.catalogSeen));
    const rollouts = wanted.length ? await rolloutIndex(codexHome, wanted) : new Map();
    const next = new Map(rows);
    let changed = false;
    for (const [key, row] of rows) {
      const id = row.id;
      const entry = native?.get(id);
      // A successful catalog snapshot missing a previously cataloged thread
      // represents deletion even if an orphan rollout remains on disk.
      const catalogDeleted = native !== null && row.catalogSeen && !entry;
      const pathNow = entry?.path || rollouts.get(id);
      const fileDeleted = !entry && row.path && !pathNow && !await existing(row.path);
      if (deleted.has(id) || catalogDeleted || fileDeleted) {
        next.delete(key);
        changed = true;
        continue;
      }
      if (entry || pathNow) {
        const title = entry?.title || row.title || id;
        const catalogSeen = Boolean(row.catalogSeen || entry);
        if (row.path !== pathNow || row.title !== title || row.catalogSeen !== catalogSeen || !row.bound) {
          next.set(key, { ...row, path: pathNow || row.path, title, catalogSeen, bound: true });
          changed = true;
        }
      }
    }
    if (changed) await commit(next);
  }

  async function inspectExistingSessions() {
    // Complete every read before removing anything. If any source is locked or
    // unreadable, callers retain all rows instead of treating that as deletion.
    if (!(await stat(codexHome)).isDirectory()) throw new Error("Codex home unavailable");
    const deleted = await trashedSessions(dataDirectory);
    const native = await catalog(codexHome);
    const rollouts = await rolloutIndex(codexHome, [...new Set([...rows.values()].map((row) => row.id))]);
    return { deleted, native, rollouts };
  }

  return {
    path,
    record(progress) {
      return serial(async () => {
        const normalized = { ...progress, siteId: SITE_IDS.has(progress.siteId) ? progress.siteId : "xingchi" };
        const key = progressKey(normalized);
        const old = rows.get(key);
        // Completion notifications can finish out of order. Their captured
        // observation time is set in onRequest, before any response arrives.
        if (old?.version === 2 && normalized.version === 2 && old.windowId === normalized.windowId) {
          if (old.rounds >= normalized.rounds) return;
        } else if (old && old.observedAt > progress.observedAt) return;
        const next = new Map(rows);
        next.set(key, { ...old, ...normalized });
        if (next.size > 512) {
          const oldest = [...next.values()].sort((a, b) => a.updatedAt - b.updatedAt);
          for (const row of oldest.slice(0, next.size - 512)) next.delete(progressKey(row));
        }
        await commit(next);
        lastRefresh = 0;
      });
    },
    snapshot(force = false) {
      return serial(async () => {
        if (force || Date.now() - lastRefresh >= 1500) {
          try {
            await synchronize();
            warning = "";
          } catch {
            // A locked/unreadable catalog must never be interpreted as empty.
            warning = "暂时无法核对会话删除状态，已保留上次记录。";
          }
          lastRefresh = Date.now();
        }
        const sessions = [...rows.values()].filter((row) => row.bound)
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .map(({ id, siteId, title, rounds, limit, signalSent, updatedAt, version }) => ({
            id, siteId, title, rounds, limit, signalSent, updatedAt, estimated: version !== 2,
          }));
        return { sessions, warning, pending: rows.size - sessions.length, refreshedAt: Date.now() };
      });
    },
    remove(id, siteId = "xingchi") {
      const validId = sessionId(id);
      if (!validId || !SITE_IDS.has(siteId)) return Promise.reject(new Error("Invalid session ID or site"));
      return serial(async () => {
        const next = new Map(rows);
        const removed = next.delete(progressKey({ id: validId, siteId }));
        if (removed) await commit(next);
        lastRefresh = 0;
        return { removed: removed ? 1 : 0 };
      });
    },
    cleanupDeleted() {
      return serial(async () => {
        const { deleted, native, rollouts } = await inspectExistingSessions();
        const next = new Map(rows);
        let removed = 0;
        for (const [key, row] of rows) {
          const id = row.id;
          const existsInCatalog = native?.has(id) === true;
          const catalogDeleted = native !== null && row.catalogSeen && !existsInCatalog;
          const existsInRollouts = existsInCatalog || rollouts.has(id) || Boolean(row.path && await existing(row.path));
          if (deleted.has(id) || catalogDeleted || (!existsInCatalog && !existsInRollouts)) {
            next.delete(key);
            removed++;
          }
        }
        if (removed) await commit(next);
        lastRefresh = 0;
        return { removed };
      });
    },
  };
}
