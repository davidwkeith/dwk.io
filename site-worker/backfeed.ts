// Fediverse backfeed: replies, likes and boosts of the actor's Notes become
// responses on the posts they were syndicated from. Bridgy can't log into a
// self-hosted actor, so the cron reads them straight from its inbox
// (`listInteractions`, a snapshot: undone and deleted ones are gone) and
// reconciles the webmention inbox against it. What this job filed is tracked
// in its own table, so it only ever removes its own mentions, and with a
// fingerprint, so an unchanged interaction costs no D1 write.
import { listInteractions, resolveConfig, type Interaction } from "@dwk/activitypub";
import { sanitizeHtml } from "@dwk/mf2";
import { createD1Inbox, type VerifiedMention } from "@dwk/webmention";
import { activityPubConfig } from "#anglesite-worker";
import { site } from "../src/data/site";
import * as config from "./config";
import { anglesiteEnv, type Env } from "./env";
import { httpUrl } from "./html";

// Shares the dwk-indieauth database; the name is disjoint from every package's.
const TABLE = "dwk_fediverse_backfeed";

/** The most interactions `listInteractions` returns; a full page may be cut short. */
const SNAPSHOT_LIMIT = 1000;
/**
 * Stores and removals per run (about two D1 queries each): the cron shares one
 * invocation, and its D1 query limit, with the other jobs. The rest wait for the next run.
 */
export const MAX_CHANGES_PER_RUN = 10;

/** An interaction as a mention on the site post its Note was syndicated from, if any. */
async function toMention(item: Interaction): Promise<VerifiedMention | null> {
  const target = httpUrl(item.objectUrl);
  // Likes and boosts link to the remote activity, whose id is whatever the peer sent.
  const source = httpUrl(item.url);
  if (!target || !source || new URL(target).origin !== site.url) return null;
  const publishedAt = Date.parse(item.published) || Date.now();
  // Reply HTML comes from any fediverse server: the same allowlist as received webmentions.
  const content = item.content ? await sanitizeHtml(item.content, { baseUrl: item.url, maxTextLength: 2000 }) : "";
  return {
    source,
    target,
    verifiedAt: publishedAt,
    publishedAt,
    interactionType: item.type,
    author: {
      ...(item.actor.name ? { name: item.actor.name } : {}),
      url: httpUrl(item.actor.url) ?? httpUrl(item.actor.id) ?? source,
      ...(item.actor.icon ? { photo: item.actor.icon } : {}),
    },
    ...(content ? { content } : {}),
  };
}

export async function backfeedFediverse(env: Env): Promise<void> {
  const actorEnv = anglesiteEnv(env);
  const actorConfig = activityPubConfig(new Request(config.actorIri), actorEnv);
  // No actor keys, no actor: nothing to backfeed (its address answers 503 too).
  if (!actorConfig) return;
  const db = env.WEBMENTION_INBOX!;
  const inbox = createD1Inbox(db);
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ${TABLE} (source TEXT NOT NULL, target TEXT NOT NULL, fingerprint TEXT, PRIMARY KEY (source, target))`,
    )
    .run();

  const items = await listInteractions({ config: resolveConfig(actorConfig), actor: actorEnv.ACTOR, limit: SNAPSHOT_LIMIT });
  // A full page may have left the oldest interactions out: then they can't be told apart from
  // undone ones, so this run only adds and updates.
  const complete = items.length < SNAPSHOT_LIMIT;
  const wanted = new Map<string, VerifiedMention>();
  for (const item of items) {
    const mention = await toMention(item);
    if (mention) wanted.set(`${mention.source} ${mention.target}`, mention);
  }

  const filed = new Map<string, string | null>();
  const rows = await db.prepare(`SELECT source, target, fingerprint FROM ${TABLE}`).all<{ source: string; target: string; fingerprint: string | null }>();
  for (const row of rows.results) filed.set(`${row.source} ${row.target}`, row.fingerprint);

  let budget = MAX_CHANGES_PER_RUN;
  if (complete) {
    for (const key of filed.keys()) {
      if (wanted.has(key) || budget <= 0) continue;
      // Undone, deleted, or its post is gone: take it off the page.
      const [source, target] = key.split(" ") as [string, string];
      await inbox.remove(source, target);
      await db.prepare(`DELETE FROM ${TABLE} WHERE source = ? AND target = ?`).bind(source, target).run();
      budget--;
    }
  }
  for (const [key, mention] of wanted) {
    if (budget <= 0) break;
    const fingerprint = JSON.stringify(mention);
    if (filed.get(key) === fingerprint) continue;
    await inbox.store(mention);
    await db
      .prepare(`INSERT OR REPLACE INTO ${TABLE} (source, target, fingerprint) VALUES (?, ?, ?)`)
      .bind(mention.source, mention.target, fingerprint)
      .run();
    budget--;
  }
}
