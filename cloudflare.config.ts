// The Worker's configuration for `cf` (Cloudflare's CLI): name, bindings,
// triggers and Durable Objects. Build settings are in `wrangler.config.ts`.
// https://developers.cloudflare.com/cf/projects/cloudflare-config/
import { bindings, defineConfig, exports, triggers } from "cf/config";

// The D1 free-plan database limit is maxed out, so every D1 binding points at
// the one `dwk-indieauth` database: each package creates its own tables there
// (names checked disjoint across the cohort), so sharing is safe.
const d1 = () => bindings.d1({ name: "dwk-indieauth", id: "1c0d0b8a-87e3-4858-89f9-0fea65dedf3f" });

// Async work: Webmention verification, WebSub fan-out, Microsub polling.
// worker.ts knows these names.
const QUEUES = ["dwk-webmention-verify", "dwk-websub", "dwk-microsub"] as const;

// How long a consumer tries a message again. The packages set the delay before each
// retry: 30 seconds, doubled each time, up to an hour. So 10 retries last about 4 hours,
// and the default of 3 lasts 3.5 minutes. A message that still fails goes to the
// dead-letter queue, which the deploy makes if it doesn't exist. `dwk-microsub` keeps the
// default: the cron polls every feed again after 15 minutes.
// https://developers.cloudflare.com/queues/configuration/dead-letter-queues/
const RETRIES: Partial<Record<(typeof QUEUES)[number], { maxRetries: number; deadLetterQueue: string }>> = {
  "dwk-webmention-verify": { maxRetries: 10, deadLetterQueue: "dwk-webmention-verify-dead" },
  "dwk-websub": { maxRetries: 10, deadLetterQueue: "dwk-websub-dead" },
};

export default defineConfig(({ isPreview }) => ({
  // Pins cf to this account when a login can reach several.
  accountId: "a512f9f4b2868e12e6ad44a191fd5b96",
  worker: {
    name: "dwk",
    entrypoint: "./worker.ts",
    compatibilityDate: "2026-02-18",
    compatibilityFlags: ["nodejs_compat"],
    assets: {
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "404-page",
      runWorkerFirst: true,
    },
    // Mirrors the dashboard's Observability settings so deploys don't revert
    // them. Traffic is low enough to keep every request (sampling rate 1 = 100%).
    observability: {
      logs: { enabled: true, headSamplingRate: 1, invocationLogs: true, persist: true },
      traces: { enabled: true, headSamplingRate: 1, persist: true },
      issues: { enabled: true },
    },
    // Anglesite's Worker (worker/) composes the @dwk/workers endpoint packages. Each
    // binding below is one that it reads (`WorkerEnv` in worker/worker.ts). Its
    // settings are in site-worker/env.ts, and CLAUDE.md lists the secrets. Previews
    // get the same bindings: the D1 database, the R2 buckets and the queues are shared
    // with production.
    env: {
      ASSETS: bindings.assets(),
      // Counts the attempts to sign in with the owner's password, which has no other
      // guard. The namespace is `dwk-social-kv`. A Preview has no password, so it gets no
      // namespace either.
      ...(isPreview ? {} : { SOCIAL_KV: bindings.kv({ id: "7dcbdfd249814468a3cbf6f7b9675ecf" }) }),
      // Blob bodies for the pod (BLOBS), and the pictures from Micropub and Mastodon apps (MEDIA).
      BLOBS: bindings.r2({ name: "dwk-blobs" }),
      MEDIA: bindings.r2({ name: "dwk-media" }),
      AUTH_DB: d1(),
      WEBMENTION_INBOX: d1(),
      MICROPUB_DB: d1(),
      MICROSUB_DB: d1(),
      WEBSUB_DB: d1(),
      GC_DB: d1(),
      WEBMENTION_QUEUE: bindings.queue({ name: "dwk-webmention-verify" }),
      WEBSUB_QUEUE: bindings.queue({ name: "dwk-websub" }),
      MICROSUB_QUEUE: bindings.queue({ name: "dwk-microsub" }),
      // Caps abuse of the public POST /webmention endpoint, which triggers an
      // outbound fetch per accepted request. The namespace is an arbitrary
      // account-unique id, not a created resource.
      WEBMENTION_RATE_LIMITER: bindings.rateLimit({ namespace: "1", simple: { limit: 30, period: 60 } }),
      // The same for an app's sign-in with the Mastodon API (one uses two or
      // three of these requests): an app registers itself without the owner.
      APP_RATE_LIMITER: bindings.rateLimit({ namespace: "2", simple: { limit: 20, period: 60 } }),
    },
    // The Durable Objects that worker.ts exports. The site uses the first two, and
    // the other three only keep their data until step 4 in docs/anglesite-worker.md.
    // The code reaches them through `exports` (site-worker/objects.ts). Don't bind them
    // in `env` as well: a `bindings.durableObject()` in a Preview calls the
    // production objects, while `ctx.exports` gives each Preview its own.
    // https://developers.cloudflare.com/workers/previews/resources/#use-cf-configuration
    exports: {
      ActivityPubObject: exports.durableObject({ storage: "sqlite" }),
      SolidPodObject: exports.durableObject({ storage: "sqlite" }),
      RemoteStorageObject: exports.durableObject({ storage: "sqlite" }),
      WebAuthnObject: exports.durableObject({ storage: "sqlite" }),
      AtprotoRepoObject: exports.durableObject({ storage: "sqlite" }),
    },
    // Production's Worker runs the queue consumers and the cron; a Preview can't.
    // The cron: R2 orphan-blob GC for the pods, the Microsub feed poller, WebSub
    // publish pings for changed feeds, and webmentions for new/edited/deleted
    // posts (worker.ts `scheduled`).
    triggers: isPreview
      ? []
      : [triggers.scheduled({ schedule: "*/15 * * * *" }), ...QUEUES.map((name) => triggers.queue({ name, ...RETRIES[name] }))],
  },
}));
