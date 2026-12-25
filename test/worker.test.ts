// What `worker.ts` and `anglesiteEnv` do between Cloudflare and Anglesite's Worker.
import { createMicropubStore } from "@dwk/micropub";
import { createD1Inbox } from "@dwk/webmention";
import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import cloudflareConfig from "../cloudflare.config";
import { anglesiteEnv, type Ctx, type Env } from "../site-worker/env";
import { siteFetch } from "../site-worker/route";
import * as worker from "../worker";
import { AS2, actorEnv, micropub } from "./actor";
import { resetD1 } from "./reset";

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as Ctx;

beforeEach(async () => {
  await resetD1();
  await createMicropubStore(env).init();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("exports every Durable Object class of the live Worker", async () => {
  // A deploy that leaves one out fails, and one that deletes one loses its data.
  const live = ["ActivityPubObject", "AtprotoRepoObject", "RemoteStorageObject", "SolidPodObject", "WebAuthnObject"];
  const exported = Object.keys(worker).filter((name) => name !== "default").sort();
  expect(exported).toEqual(live);
  const config = (cloudflareConfig as unknown as (context: { isPreview: boolean }) => { worker: { exports: object } })({ isPreview: false });
  expect(Object.keys(config.worker.exports).sort()).toEqual(live);
});

it("checks a webmention from the queue that has the live messages", async () => {
  const source = "https://source.example/reply";
  const target = "https://dwk.io/";
  vi.stubGlobal("fetch", async () =>
    new Response(`<div class="h-entry"><a class="u-in-reply-to" href="${target}">Hi</a></div>`, { headers: { "content-type": "text/html" } }));
  const message = { id: "1", timestamp: new Date(), attempts: 1, body: { source, target }, ack: vi.fn(), retry: vi.fn() };
  const batch = { queue: "dwk-webmention-verify", messages: [message], ackAll: vi.fn(), retryAll: vi.fn() };
  await worker.default.queue(batch, env, ctx);
  expect(message.retry).not.toHaveBeenCalled();
  expect((await createD1Inbox(env.WEBMENTION_INBOX!).list(target)).map((mention) => mention.source)).toEqual([source]);
});

it("does not drop the messages of a queue that it doesn't know", async () => {
  const batch = { queue: "dwk-other", messages: [], ackAll: vi.fn(), retryAll: vi.fn() };
  await expect(worker.default.queue(batch, env, ctx)).rejects.toThrow('unknown queue "dwk-other"');
});

it("never uses the AP_* secrets that the live Worker also has", async () => {
  const others = { AP_PRIVATE_KEY: "other", AP_PUBLIC_KEY: "other", AP_PUBLISH_TOKEN: "other" };
  const target = { ...(await actorEnv()), ...others } as Env;
  expect(anglesiteEnv(target)).toMatchObject({
    AP_PRIVATE_KEY: target.ACTIVITYPUB_PRIVATE_KEY_PEM,
    AP_PUBLIC_KEY: target.ACTIVITYPUB_PUBLIC_KEY_PEM,
    AP_PUBLISH_TOKEN: "test-publish-token",
  });
  // Also when this site's own secrets are not set.
  const { AP_PRIVATE_KEY, AP_PUBLIC_KEY, AP_PUBLISH_TOKEN } = anglesiteEnv({ ...env, ...others } as Env);
  expect([AP_PRIVATE_KEY, AP_PUBLIC_KEY, AP_PUBLISH_TOKEN]).toEqual([undefined, undefined, undefined]);
});

it("takes only signed deliveries at the shared inbox, whatever their type", async () => {
  const fetchSite = siteFetch(await actorEnv());
  for (const type of [AS2, "application/json", "application/x-www-form-urlencoded"]) {
    const res = await fetchSite("https://dwk.io/inbox", { method: "POST", headers: { "content-type": type }, body: "{}" });
    expect(res.status, type).toBe(401);
  }
});

it("keeps the site up when the secrets are not set", async () => {
  const fetchSite = siteFetch({ ...env, TOKEN_SIGNING_KEY: "", INDIEAUTH_OWNER_PASSWORD: "", OIDC_SIGNING_KEY: "" });
  expect((await fetchSite("https://dwk.io/")).status).toBe(200);
  for (const path of ["/authorize", "/users/dwk", "/oidc/jwks", "/oauth/authorize", "/authorize_interaction"]) {
    expect((await fetchSite(`https://dwk.io${path}`)).status, path).toBe(503);
  }
});

it("limits the attempts to guess the owner's password", async () => {
  const headers = { "cf-connecting-ip": "192.0.2.7" };
  const statuses: number[] = [];
  for (let i = 0; i < 25; i++) {
    const body = new URLSearchParams({ password: `guess ${i}`, query: "uri=https://a.example/x" });
    statuses.push((await SELF.fetch("https://dwk.io/authorize_interaction/sign-in", { method: "POST", headers, body })).status);
  }
  expect(statuses[0]).toBe(401);
  expect(statuses.at(-1)).toBe(429);
});

it("shows only public and unlisted posts", async () => {
  // Anglesite's apps can also send a post for the owner's contacts only.
  for (const visibility of ["contacts", "private"]) {
    const res = await micropub(env, "create", { h: "entry", content: `For ${visibility}`, visibility });
    expect(res.status).toBe(201);
    const location = res.headers.get("location")!;
    expect(new URL(location).pathname).toMatch(/^\/posts\//);
    expect((await SELF.fetch(location)).status).toBe(404);
    for (const path of ["/posts/", "/feed.xml", "/feed.json", "/llms.txt", "/sitemap-posts.xml"]) {
      expect(await (await SELF.fetch(`https://dwk.io${path}`)).text(), path).not.toContain(`For ${visibility}`);
    }
  }
});

it("lets Micropub and Microsub apps that run in a browser call it", async () => {
  for (const path of ["/micropub", "/media", "/microsub"]) {
    const headers = { origin: "https://app.example", "access-control-request-method": "POST" };
    const res = await SELF.fetch(`https://dwk.io${path}`, { method: "OPTIONS", headers });
    expect([res.status, res.headers.get("access-control-allow-origin")], path).toEqual([204, "*"]);
  }
});
