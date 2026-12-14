import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { API_SITES } from "./policy.js";

const sites = new Set(API_SITES.map(site => site.id));

export function createChannelCounter({ dataDirectory }) {
  const directory = join(dataDirectory, "90-auto-compact");
  const path = join(directory, "channel-counts.sqlite");
  let ready;
  let db;
  async function database() {
    if (!ready) ready = (async () => {
      await mkdir(directory, { recursive: true });
      db = new Database(path, { create: true });
      db.exec(`PRAGMA busy_timeout = 500;
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS counts (
          id TEXT, window_id TEXT, site_id TEXT, rounds INTEGER NOT NULL,
          PRIMARY KEY (id, window_id, site_id));
        CREATE TABLE IF NOT EXISTS completions (
          token TEXT PRIMARY KEY, id TEXT, window_id TEXT, site_id TEXT, rounds INTEGER NOT NULL);`);
      return db;
    })();
    return ready;
  }
  return {
    path,
    async prepare({ id, windowId }, token = randomUUID()) {
      const db = await database();
      const counts = Object.fromEntries([...sites].map(site => [site, 0]));
      for (const row of db.query("SELECT site_id, rounds FROM counts WHERE id=? AND window_id=?").all(id, windowId)) {
        if (sites.has(row.site_id)) counts[row.site_id] = row.rounds;
      }
      return { version: 2, id, windowId, token, counts };
    },
    async complete(progress) {
      const { id, windowId, siteId, token } = progress;
      const increment = progress.increment === undefined ? 1 : progress.increment;
      if (!id || !windowId || !sites.has(siteId) || typeof token !== "string" || !token) {
        throw new Error("Invalid successful request identity");
      }
      if (!Number.isSafeInteger(increment) || increment < 1) throw new Error("Invalid round increment");
      const db = await database();
      const result = db.transaction(() => {
        const duplicate = db.query("SELECT rounds FROM completions WHERE token=?").get(token);
        if (duplicate) return { rounds: duplicate.rounds, duplicate: true };
        db.query(`INSERT INTO counts (id,window_id,site_id,rounds) VALUES (?,?,?,?)
          ON CONFLICT(id,window_id,site_id) DO UPDATE SET rounds=rounds+excluded.rounds`)
          .run(id, windowId, siteId, increment);
        const { rounds } = db.query("SELECT rounds FROM counts WHERE id=? AND window_id=? AND site_id=?")
          .get(id, windowId, siteId);
        db.query("INSERT INTO completions VALUES (?,?,?,?,?)").run(token, id, windowId, siteId, rounds);
        return { rounds, duplicate: false };
      }).immediate();
      return { ...progress, ...result };
    },
    close() { db?.close(); },
  };
}
