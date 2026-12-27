import { env } from "cloudflare:test";

/** The tables that the site's own code reads and writes. */
const TABLES = [
  [env.MICROPUB_DB, "posts"],
  [env.WEBMENTION_INBOX!, "webmentions"],
  [env.WEBMENTION_INBOX!, "webmentions_sent"],
  [env.MICROPUB_DB, "dwk_webmention_outbox"],
  [env.WEBSUB_DB, "dwk_websub_published"],
] as const;

/**
 * Empty these tables. Local D1 outlives a single test here. The tables stay,
 * because a store makes its table only one time for each isolate.
 */
export async function resetD1() {
  for (const [db, table] of TABLES) {
    const found = await db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").bind(table).first();
    if (found) await db.prepare(`DELETE FROM ${table}`).run();
  }
}
