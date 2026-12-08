// Fediverse backfeed: replies, likes and boosts of the actor's Notes become
// responses on the posts they were syndicated from. Bridgy can't log into a
// self-hosted actor, so the cron reads them straight from its inbox
// (`listInteractions`, a snapshot: undone and deleted ones are gone) and
// reconciles the webmention inbox against it. What this job filed is tracked
// in its own table, so it only ever removes its own mentions.
import { listInteractions, resolveConfig, type Interaction } from "@dwk/activitypub";
import { sanitizeHtml } from "@dwk/mf2";
import { createD1Inbox, type VerifiedMention } from "@dwk/webmention";
import { site } from "../src/data/site";
import * as config from "./config";
import type { Env } from "./env";

// Shares the dwk-indieauth database; the name is disjoint from every package's.
const TABLE = "dwk_fediverse_backfeed";

const TYPES = { reply: "reply", like: "like", repost: "repost" } as const;

/** An interaction as a mention on the site post its Note was syndicated from, if any. */
async function toMention(item: Interaction): Promise<VerifiedMention | null> {
  const target = item.objectUrl;
  if (!target || new URL(target).origin !== site.url) return null;
  const publishedAt = Date.parse(item.published) || Date.now();
  // Reply HTML comes from any fediverse server: the same allowlist as received webmentions.
  const content = item.content ? await sanitizeHtml(item.content, { baseUrl: item.url, maxTextLength: 2000 }) : "";
  return {
    source: item.url,
    target,
    verifiedAt: publishedAt,
    publishedAt,
    interactionType: TYPES[item.type],
    author: {
      ...(item.actor.name ? { name: item.actor.name } : {}),
      url: item.actor.url ?? item.actor.id,
      ...(item.actor.icon ? { photo: item.actor.icon } : {}),
    },
    ...(content ? { content } : {}),
  };
}

export async function backfeedFediverse(env: Env): Promise<void> {
  // No actor keys, no actor: nothing to backfeed (the mount answers 503 too).
  if (!env.ACTIVITYPUB_PUBLIC_KEY_PEM) return;
  const db = env.WEBMENTION_INBOX!;
  const inbox = createD1Inbox(db);
  await db.prepare(`CREATE TABLE IF NOT EXISTS ${TABLE} (source TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (source, target))`).run();

  const items = await listInteractions({ config: resolveConfig(config.activitypub(env)), actor: env.ACTOR });
  const wanted = new Map<string, VerifiedMention>();
  for (const item of items) {
    const mention = await toMention(item);
    if (mention) wanted.set(`${mention.source} ${mention.target}`, mention);
  }

  const filed = await db.prepare(`SELECT source, target FROM ${TABLE}`).all<{ source: string; target: string }>();
  for (const { source, target } of filed.results) {
    if (wanted.has(`${source} ${target}`)) continue;
    // Undone, deleted, or its post is gone: take it off the page.
    await inbox.remove(source, target);
    await db.prepare(`DELETE FROM ${TABLE} WHERE source = ? AND target = ?`).bind(source, target).run();
  }
  for (const mention of wanted.values()) {
    await inbox.store(mention);
    await db.prepare(`INSERT OR IGNORE INTO ${TABLE} (source, target) VALUES (?, ?)`).bind(mention.source, mention.target).run();
  }
}
