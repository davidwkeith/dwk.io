// What this site sets for itself: its addresses, and the options of the packages
// that its own code uses. The rest is Anglesite's Worker's (`worker/`), and gets its
// settings from `anglesiteEnv` (site-worker/env.ts).
import { consoleLogger } from "@dwk/log";
import { FEDIVERSE_TARGET_UID, type MicropubConfig } from "@dwk/micropub";
import type { WebSubConfig } from "@dwk/websub";
import { schema } from "../src/data/schema";
import { homeUrl, site } from "../src/data/site";
import type { Env } from "./env";
import { generatePostUrl } from "./posts";
import { siteFetch } from "./route";

export const logger = consoleLogger({ minLevel: "info" });

/** Local part of `@dwk@dwk.io`, and the last part of the actor's address. */
export const USERNAME = site.identity.fediverse.handle;

/**
 * The actor's join date: the first version of this Worker with the `@dwk`
 * packages. Not midnight UTC, which an app in California shows as the day before.
 */
export const JOINED = "2026-10-21T17:03:01.000Z";

export const host = new URL(site.url).host;
/** The owner's IndieAuth profile URL. */
export const me = homeUrl;
/** The owner's WebID (owner of the Solid pod); served from `/profile/card`. */
export const ownerWebId = `${site.url}/profile/card#me`;
export const actorIri = `${site.url}/users/${USERNAME}`;

/** What an app gets at an IndieAuth sign-in: also a photo to show, and 30 days, as clients such as Quill never refresh. */
export const indieAuth = {
  profile: (scopes: readonly string[]) => ({
    name: schema.author.name,
    photo: schema.author.image,
    ...(scopes.includes("email") ? { email: site.social.email.replace(/^mailto:/, "") } : {}),
  }),
  accessTokenLifetimeSeconds: 30 * 24 * 60 * 60,
};

/**
 * A post gets its address here, under `/posts/`, and goes to the fediverse only when
 * the app asks for that target. The package then records the Note as the post's copy
 * and retracts it when the post is deleted.
 *
 * `siteFetch` carries that request to the actor's publish endpoint: a Worker on a
 * Custom Domain can't `fetch` its own hostname (Cloudflare answers 522).
 */
export function micropub(env: Env): Pick<MicropubConfig, "generatePostUrl" | "syndicateTo" | "fediverse"> {
  const publishToken = env.ACTIVITYPUB_PUBLISH_TOKEN;
  return {
    generatePostUrl,
    syndicateTo: [{ uid: FEDIVERSE_TARGET_UID, name: `@${USERNAME}@${host}` }],
    ...(publishToken ? { fediverse: { publishUrl: `${actorIri}/publish`, publishToken, fetch: siteFetch(env) } } : {}),
  };
}

/** The pages and feeds that this site's hub distributes. */
export const websubTopics = { allowedTopics: [me, `${site.url}/feed.xml`, `${site.url}/feed.json`, `${site.url}/posts/`] };

export const websub: WebSubConfig = { baseUrl: site.url, hubUrl: site.hub, ...websubTopics, logger };
