// The dwk.io Worker: Anglesite's Worker (`worker/`, a copy) with the static site
// behind it (Workers Static Assets in `dist/`). `site-worker/` has what is still
// this site's own: the posts and webmentions in the pages, and the jobs that send
// and collect them. `cloudflare.config.ts` declares the bindings.
// docs/anglesite-worker.md says which part goes away when.
import { DurableObject } from "cloudflare:workers";
import anglesite, { ActivityPubObject, SolidPodObject } from "#anglesite-worker";
import { backfeedFediverse } from "./site-worker/backfeed";
import * as config from "./site-worker/config";
import { anglesiteEnv, type Ctx, type Env } from "./site-worker/env";
import { sendPostWebmentions } from "./site-worker/outbox";
import { publishChangedTopics } from "./site-worker/publish";
import { handle, secure } from "./site-worker/route";
import { formResult, isFormSubmission } from "./site-worker/webmentions";

// The Durable Objects this Worker serves (declared in `cloudflare.config.ts`,
// reached through `site-worker/objects.ts`).
export { ActivityPubObject, SolidPodObject };

// Nothing uses these three any more. They are here because a deploy without a class
// that exists fails, and one that deletes a class deletes its data for good: that is
// step 4 in docs/anglesite-worker.md. Empty classes keep the data and never read it.
export class RemoteStorageObject extends DurableObject {}
export class WebAuthnObject extends DurableObject {}
export class AtprotoRepoObject extends DurableObject {}

/**
 * The queue names in cloudflare.config.ts, as the ends that Anglesite's Worker looks
 * for. It drops the messages of a queue whose name it doesn't know.
 */
const QUEUES: Readonly<Record<string, string>> = {
  "dwk-webmention-verify": "dwk-webmention",
  "dwk-websub": "dwk-websub",
  "dwk-microsub": "dwk-microsub",
};

/** What an app calls to register and to sign in with the Mastodon API. */
const APP_SIGN_IN_PATHS = new Set(["/api/v1/apps", "/oauth/token", "/oauth/revoke"]);

/** Whether the sender's address is still within the limit of a public endpoint. */
async function isWithin(limiter: Env["APP_RATE_LIMITER"], request: Request) {
  const { success } = await limiter.limit({ key: request.headers.get("cf-connecting-ip") ?? "unknown" });
  return success;
}

interface ScheduledController {
  readonly cron: string;
  readonly scheduledTime: number;
}
interface QueueBatch {
  readonly queue: string;
  readonly messages: readonly unknown[];
  ackAll(): void;
  retryAll(options?: { delaySeconds?: number }): void;
}

export default {
  async fetch(request: Request, env: Env, ctx: Ctx): Promise<Response> {
    const url = new URL(request.url);
    // www.dwk.io/* → dwk.io/*: a cross-host redirect, which the Static Assets
    // `_redirects` file does not support.
    if (url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.toString(), 301);
    }
    if (request.method === "POST" && APP_SIGN_IN_PATHS.has(url.pathname) && !(await isWithin(env.APP_RATE_LIMITER, request))) {
      // An app in a browser can read the answer only with the CORS header, and
      // expects the error format of the Mastodon API.
      return secure(Response.json({ error: "Too many requests" }, { status: 429, headers: { "access-control-allow-origin": "*", "retry-after": "60" } }));
    }
    try {
      const response = url.pathname === "/webmention" ? await receiveWebmention(request, env, ctx) : await handle(request, env, ctx);
      // A refused write can leave the request body unread; cancel it so the
      // stream is marked used before `cf-wrangler dev`'s middleware looks at it.
      if (request.body !== null && !request.bodyUsed) ctx.waitUntil(request.body.cancel().catch(() => undefined));
      return response;
    } catch (error) {
      config.logger.error("worker.unhandled_error", { path: url.pathname, error: error instanceof Error ? error.name : "unknown" });
      console.error(`dwk: unhandled error at ${url.pathname}`, error);
      return secure(new Response("Internal Server Error", { status: 500 }));
    }
  },

  async queue(batch: QueueBatch, env: Env, ctx: Ctx): Promise<void> {
    const queue = QUEUES[batch.queue];
    if (!queue) throw new Error(`dwk: unknown queue "${batch.queue}"`);
    const renamed: QueueBatch = {
      queue,
      messages: batch.messages,
      ackAll: () => batch.ackAll(),
      retryAll: (options) => batch.retryAll(options),
    };
    return anglesite.queue(renamed, anglesiteEnv(env), ctx);
  },

  async scheduled({ scheduledTime }: ScheduledController, env: Env, ctx: Ctx): Promise<void> {
    const siteEnv = anglesiteEnv(env);
    const jobs = {
      // Anglesite's Worker tells its two jobs apart by their schedules.
      "pod blob GC": () => anglesite.scheduled({ cron: "*/5 * * * *", scheduledTime }, siteEnv, ctx),
      // Enqueue a poll job per followed Microsub feed.
      "microsub poll": () => anglesite.scheduled({ cron: "0 * * * *", scheduledTime }, siteEnv, ctx),
      // Ping the WebSub hub for each feed a deploy changed.
      "websub publish": () => publishChangedTopics(env),
      // Send (or retract) webmentions for new, edited, and deleted posts.
      "webmention send": () => sendPostWebmentions(env),
      // Show fediverse replies, likes and boosts on the posts they answer.
      "fediverse backfeed": () => backfeedFediverse(env),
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

/**
 * The webmention endpoint. A person submitting a page's "send a Webmention" form
 * gets sent back to that page with a notice, not the endpoint's bare 202
 * (site-worker/webmentions.ts).
 */
async function receiveWebmention(request: Request, env: Env, ctx: Ctx): Promise<Response> {
  const isForm = isFormSubmission(request);
  const copy = isForm ? request.clone() : null;
  // The form is parsed only after the rate limiter has let the request through.
  const answer = async (response: Response) => {
    const form = await copy?.formData().catch(() => null);
    return secure(form ? await formResult(form, response) : response);
  };
  if (request.method === "POST") {
    // Each accepted request makes the queue consumer fetch an arbitrary
    // source URL, so cap abuse of this public endpoint per sender IP.
    if (!(await isWithin(env.WEBMENTION_RATE_LIMITER, request))) return answer(new Response("Too Many Requests", { status: 429 }));
  }
  return answer(await handle(request, env, ctx));
}
