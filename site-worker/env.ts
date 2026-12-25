// The Worker's bindings (`cloudflare.config.ts` and the secrets), and how they
// become the `env` that Anglesite's Worker reads. That Worker takes a site's
// settings from variables, which the app writes when it publishes. Until the app
// publishes this site, they come from `src/data/` here.
import type { ActivityPubEnv } from "@dwk/activitypub";
import type { MicropubConfig, MicropubEnv } from "@dwk/micropub";
import type { MicrosubEnv } from "@dwk/microsub";
import type { SolidPodEnv } from "@dwk/solid-pod";
import type { WebmentionEnv, WebmentionHandler } from "@dwk/webmention";
import type { WebSubConfig, WebSubEnv } from "@dwk/websub";
import anglesite from "../anglesite.json";
import { schema } from "../src/data/schema";
import { site } from "../src/data/site";
import * as config from "./config";
import { withObjects } from "./objects";
import { siteFetch } from "./route";

// Minimal shape of the native Workers Rate Limiting binding; no published
// package exports this type, and the Workers runtime globals aren't loaded
// into this (Astro, DOM-lib) TypeScript project.
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** The Workers `ExecutionContext`, borrowed from a package handler signature. */
export type Ctx = Parameters<WebmentionHandler>[2];

export interface Env extends WebmentionEnv, MicropubEnv, MicrosubEnv, WebSubEnv, Omit<SolidPodEnv, "POD"> {
  readonly ASSETS: { fetch(request: Request): Promise<Response> };
  readonly WEBMENTION_RATE_LIMITER: RateLimiter;
  readonly APP_RATE_LIMITER: RateLimiter;
  /** Counts the sign-in attempts. Not in a Preview, where nobody can sign in. */
  readonly SOCIAL_KV?: { get(key: string): Promise<string | null>; put(key: string, value: string): Promise<void> };

  // Secrets. A feature whose secret is unset answers 503, and the rest of the
  // site keeps serving. CLAUDE.md says what each one is.
  readonly INDIEAUTH_OWNER_PASSWORD?: string;
  readonly ACTIVITYPUB_PUBLIC_KEY_PEM?: string;
  readonly ACTIVITYPUB_PRIVATE_KEY_PEM?: string;
  readonly ACTIVITYPUB_INTEGRITY_KEY?: string;
  readonly ACTIVITYPUB_PUBLISH_TOKEN?: string;
  readonly WEB_PUSH_KEY?: string;
  readonly OIDC_SIGNING_KEY?: string;
}

/** What Anglesite's Worker reads (`WorkerEnv` in `worker/worker.ts`), as far as this site sets it. */
export interface AnglesiteEnv extends Env {
  readonly ACTOR: ActivityPubEnv["ACTOR"];
  readonly POD: SolidPodEnv["POD"];
  readonly SITE_URL: string;
  readonly INDIEAUTH_BEARER_TOKENS_SINCE: string;
  readonly AP_PRIVATE_KEY?: string;
  readonly AP_PUBLIC_KEY?: string;
  readonly AP_PUBLISH_TOKEN?: string;
  readonly AP_INTEGRITY_KEY?: string;
  readonly AP_ACTOR_SLUG: string;
  readonly AP_USERNAME: string;
  readonly AP_SHARED_INBOX: "true";
  readonly AP_DISPLAY_NAME: string;
  readonly AP_ICON: string;
  readonly AP_ALSO_KNOWN_AS: string;
  readonly AP_PROFILE: string;
  readonly AP_PUBLISHED: string;
  readonly MASTODON_API: "true";
  readonly MASTODON_API_WRITES_SINCE: string;
  /** `SiteOptions` in `worker/worker.ts`. */
  readonly SITE: {
    readonly indieAuth: typeof config.indieAuth;
    readonly micropub: Pick<MicropubConfig, "generatePostUrl" | "syndicateTo" | "fediverse">;
    readonly websub: Pick<WebSubConfig, "allowedTopics" | "fetch">;
    readonly solidPod: { readonly fetch: typeof fetch };
    readonly keepsMastodonApprovals: true;
  };
}

/** `env` for Anglesite's Worker. */
export function anglesiteEnv(env: Env): AnglesiteEnv {
  const { fediverse } = site.identity;
  return {
    ...withObjects(env),
    SITE_URL: site.url,
    // Before the first token of this site, so that apps such as Quill stay signed in.
    INDIEAUTH_BEARER_TOKENS_SINCE: "2026-10-21T00:00:00Z",
    // The live Worker also has secrets named AP_*. They are possibly another key, so
    // these names must always replace them, also with nothing.
    AP_PRIVATE_KEY: env.ACTIVITYPUB_PRIVATE_KEY_PEM,
    AP_PUBLIC_KEY: env.ACTIVITYPUB_PUBLIC_KEY_PEM,
    AP_PUBLISH_TOKEN: env.ACTIVITYPUB_PUBLISH_TOKEN,
    AP_INTEGRITY_KEY: env.ACTIVITYPUB_INTEGRITY_KEY,
    // The last part of the actor's address, which its followers are stored under.
    AP_ACTOR_SLUG: fediverse.handle,
    AP_USERNAME: fediverse.handle,
    AP_SHARED_INBOX: "true",
    AP_DISPLAY_NAME: schema.author.name,
    AP_ICON: schema.author.image,
    AP_ALSO_KNOWN_AS: fediverse.alsoKnownAs.join(","),
    AP_PROFILE: JSON.stringify({
      summary: anglesite.fediverse.bio,
      image: anglesite.fediverse.banner,
      fields: anglesite.fediverse.links,
    }),
    AP_PUBLISHED: config.JOINED,
    MASTODON_API: "true",
    // Apps can also post and change the profile. A new time here signs out each app that can.
    MASTODON_API_WRITES_SINCE: "2026-12-24T00:00:00Z",
    SITE: {
      indieAuth: config.indieAuth,
      micropub: config.micropub(env),
      websub: { ...config.websubTopics, fetch: siteFetch(env) },
      solidPod: { fetch: siteFetch(env) },
      keepsMastodonApprovals: true,
    },
  };
}
