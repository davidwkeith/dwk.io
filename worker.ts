// The dwk.io Worker: every @dwk/workers endpoint package composed in front of
// the static site (Workers Static Assets in `dist/`). The mount table lives in
// `worker/mounts.ts`, each package's config in `worker/config.ts`, and the
// binding union in `worker/env.ts`; `cloudflare.config.ts` declares the bindings.
import { createMicrosubPoller, createMicrosubQueueConsumer } from "@dwk/microsub";
import { createSolidPodGc, type SolidPodGcHandler } from "@dwk/solid-pod";
import { createWebmentionQueueConsumer } from "@dwk/webmention";
import { createWebSubQueueConsumer } from "@dwk/websub";
import * as config from "./worker/config";
import type { Ctx, Env } from "./worker/env";
import { dispatch, findMount, siteFetch } from "./worker/mounts";
import { withObjects } from "./worker/objects";
import { sendPostWebmentions } from "./worker/outbox";
import { backfeedFediverse } from "./worker/backfeed";
import { publishChangedTopics } from "./worker/publish";
import { serveSite } from "./worker/site";
import { publishArticles } from "./worker/standard-site";
import { formResult, isFormSubmission } from "./worker/webmentions";

// The Durable Objects this Worker serves (declared in `cloudflare.config.ts`,
// reached through `worker/objects.ts`).
export { ActivityPubObject } from "@dwk/activitypub";
export { AtprotoRepoObject } from "@dwk/atproto-pds";
export { RemoteStorageObject } from "@dwk/remotestorage";
export { SolidPodObject } from "@dwk/solid-pod";
export { WebAuthnObject } from "@dwk/webauthn";

// Worker-generated responses skip `public/_headers`, so they get the relevant
// security headers here. A handler's own CSP (the login page's form-action)
// wins, and a WebSocket upgrade is passed through untouched.
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};

function secure(original: Response) {
  if (original.status === 101 || (original as { webSocket?: unknown }).webSocket) return original;
  const res = new Response(original.body, original);
  // The packages for storage (/storage, /pod, /dav) send only `sandbox` with a file. A browser applies both policies.
  if (res.headers.get("content-security-policy") === "sandbox") {
    res.headers.append("content-security-policy", SECURITY_HEADERS["Content-Security-Policy"]);
  }
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!res.headers.has(name)) res.headers.set(name, value);
  }
  return res;
}

// Queue names from cloudflare.config.ts; each consumer is a package's.
const QUEUES = {
  webmention: "dwk-webmention-verify",
  websub: "dwk-websub",
  microsub: "dwk-microsub",
} as const;

/** What an app calls to register and to sign in with the Mastodon API. */
const APP_SIGN_IN_PATHS = new Set(["/api/v1/apps", "/oauth/token", "/oauth/revoke"]);
/** Where an app starts a sign-in with its own address, which the server then fetches. */
const AUTHORIZE_PATHS = new Set([config.auth.authorize, config.oidc.authorize].map((url) => new URL(url).pathname));

/** The rate limiter for a public endpoint that costs work or storage for each request. */
function limiterFor(request: Request, pathname: string, env: Env) {
  if (pathname === "/webmention") return env.WEBMENTION_RATE_LIMITER;
  if (request.method === "POST" && APP_SIGN_IN_PATHS.has(pathname)) return env.APP_RATE_LIMITER;
  if (AUTHORIZE_PATHS.has(pathname)) return env.APP_RATE_LIMITER;
  return undefined;
}

type ScheduledController = Parameters<SolidPodGcHandler>[0];
interface QueueBatch {
  readonly queue: string;
}

export default {
  async fetch(request: Request, bindings: Env, ctx: Ctx): Promise<Response> {
    const env = withObjects(bindings);
    const url = new URL(request.url);
    // www.dwk.io/* → dwk.io/*: a cross-host redirect, which the Static Assets
    // `_redirects` file does not support.
    if (url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.toString(), 301);
    }
    const mount = findMount(url);
    // The static site, with Micropub posts and received webmentions rendered in.
    if (!mount) return serveSite(request, env);

    // A person submitting a page's "send a Webmention" form gets sent back to
    // that page with a notice, not the endpoint's bare 202 (worker/webmentions.ts).
    // The form is parsed only after the rate limiter has let the request through.
    const browserForm = url.pathname === "/webmention" && isFormSubmission(request);
    const readForm = () => request.clone().formData().catch(() => null);

    // Each accepted webmention makes the queue consumer fetch an arbitrary
    // source URL, each new app is stored, and a sign-in fetches the address of
    // the app, so cap abuse per sender IP.
    const limiter = limiterFor(request, url.pathname, env);
    if (limiter) {
      const key = request.headers.get("cf-connecting-ip") ?? "unknown";
      const { success } = await limiter.limit({ key });
      if (!success) {
        // An app in a browser can read the answer only with the CORS header, and
        // expects the error format of the Mastodon API.
        const limited =
          APP_SIGN_IN_PATHS.has(url.pathname)
            ? Response.json({ error: "Too many requests" }, { status: 429, headers: { "access-control-allow-origin": "*", "retry-after": "60" } })
            : new Response("Too Many Requests", { status: 429 });
        const form = browserForm ? await readForm() : null;
        return secure(form ? await formResult(form, limited) : limited);
      }
    }
    const form = browserForm ? await readForm() : null;

    try {
      const dispatched = await dispatch(mount, request, env, ctx);
      const response = secure(form ? await formResult(form, dispatched) : dispatched);
      // A refused write can leave the request body unread; cancel it so the
      // stream is marked used before `cf-wrangler dev`'s middleware looks at it.
      if (request.body !== null && !request.bodyUsed) ctx.waitUntil(request.body.cancel().catch(() => undefined));
      return response;
    } catch (error) {
      config.logger.error("mount.unhandled_error", { mount: mount.name, error: error instanceof Error ? error.name : "unknown" });
      console.error(`dwk: unhandled error in ${mount.name}`, error);
      return secure(new Response("Internal Server Error", { status: 500 }));
    }
  },

  async queue(batch: QueueBatch, bindings: Env, ctx: Ctx): Promise<void> {
    const env = withObjects(bindings);
    switch (batch.queue) {
      case QUEUES.webmention:
        return createWebmentionQueueConsumer(config.webmention)(batch as never, env, ctx);
      case QUEUES.websub:
        // The hub fetches this site's own feeds; see `siteFetch`.
        return createWebSubQueueConsumer({ ...config.websub, fetch: siteFetch(env) })(batch as never, env, ctx);
      case QUEUES.microsub:
        return createMicrosubQueueConsumer(config.microsub)(batch as never, env, ctx);
      default:
        throw new Error(`dwk: unknown queue "${batch.queue}"`);
    }
  },

  async scheduled(event: ScheduledController, bindings: Env, ctx: Ctx): Promise<void> {
    const env = withObjects(bindings);
    const jobs = {
      // solid-pod and remotestorage share the @dwk/store GC schema and the
      // same BLOBS/GC_DB bindings, so one collector pass covers both.
      "pod blob GC": () => createSolidPodGc(config.solidPod(env))(event, env, ctx),
      // Enqueue a poll job per followed Microsub feed.
      "microsub poll": () => createMicrosubPoller(config.microsub)(event as never, env, ctx as never),
      // Ping the WebSub hub for each feed a deploy changed.
      "websub publish": () => publishChangedTopics(env),
      // Send (or retract) webmentions for new, edited, and deleted posts.
      "webmention send": () => sendPostWebmentions(env),
      // Show fediverse replies, likes and boosts on the posts they answer.
      "fediverse backfeed": () => backfeedFediverse(env),
      // Keep the Standard.site records of the articles equal to the posts.
      "standard.site publish": () => publishArticles(env),
    };
    // Each job runs to completion whatever the other does; a failure is
    // logged, then rethrown so the invocation still reports it.
    const results = await Promise.allSettled(Object.values(jobs).map((run) => run()));
    const failed = results.flatMap((result, i) =>
      result.status === "rejected" ? [{ job: Object.keys(jobs)[i], reason: result.reason as unknown }] : [],
    );
    for (const { job, reason } of failed) {
      config.logger.error("scheduled.failed", { job, error: reason instanceof Error ? reason.name : "unknown" });
      console.error(`dwk: scheduled job "${job}" failed`, reason);
    }
    if (failed.length) throw new Error(`dwk: ${failed.length} scheduled job(s) failed: ${failed.map((f) => f.job).join(", ")}`);
  },
};
