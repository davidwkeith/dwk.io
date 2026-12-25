// Following an account, or answering a post, from another fediverse site:
// `/authorize_interaction`, which asks for the owner's password first.
import { env as testEnv, runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as config from "../site-worker/config";
import type { Env } from "../site-worker/env";
import { withObjects } from "../site-worker/objects";
import { siteFetch } from "../site-worker/route";
import { actorEnv, submitPassword } from "./actor";

const profile = "https://social.example/@alice";
const alice = "https://social.example/users/alice";
const page = (uri: string) => `https://dwk.io/authorize_interaction?uri=${encodeURIComponent(uri)}`;

// With a real key: without one the actor drops the follow from its queue when the alarm
// runs, and the page offers it again.
let env: Env;
const stub = () => {
  const { ACTOR } = withObjects(testEnv);
  return ACTOR.get(ACTOR.idFromName(config.actorIri));
};

beforeAll(async () => {
  env = await actorEnv();
  const actor = { id: alice, type: "Person", preferredUsername: "alice", name: "Alice", url: profile, inbox: `${alice}/inbox` };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === profile || url === alice) return new Response(JSON.stringify(actor), { headers: { "content-type": "application/activity+json" } });
    throw new TypeError(`no network in tests: ${url}`);
  });
  return async () => {
    // The follow waits in a queue. Empty it, so that no alarm tries to send it after the stub is gone.
    await runInDurableObject(stub(), async (_actor, state) => {
      state.storage.sql.exec("DELETE FROM pending_accept");
      state.storage.sql.exec("DELETE FROM delivery");
      await state.storage.deleteAlarm();
    });
    vi.unstubAllGlobals();
  };
});

const send = (url: string, init?: RequestInit) => siteFetch(env)(url, { redirect: "manual", ...init });

/** The owner's session cookie. */
async function signIn() {
  const res = await submitPassword(env, await send(page(profile)));
  expect(res.status).toBe(303);
  expect(res.headers.get("location")).toBe(page(profile));
  const cookie = res.headers.get("set-cookie")!;
  expect(cookie).toMatch(/^__Host-interaction=[^;]+; Path=\/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax$/);
  return cookie.split(";")[0]!;
}

describe("remote follow", () => {
  it("is where WebFinger and Mastodon's own default send the browser", async () => {
    const res = await send("https://dwk.io/.well-known/webfinger?resource=acct:dwk@dwk.io");
    const { links } = (await res.json()) as { links: { rel: string; template?: string }[] };
    const template = (rel: string) => links.find((l) => l.rel === rel)?.template;
    expect(template("http://ostatus.org/schema/1.0/subscribe")).toBe("https://dwk.io/authorize_interaction?uri={uri}");
    expect(template("https://w3id.org/fep/3b86/Follow")).toBe("https://dwk.io/authorize_interaction?uri={object}");
  });

  it("shows nothing to a visitor, and follows nobody for one", async () => {
    const forged = `__Host-interaction=${Math.floor(Date.now() / 1000) + 600}.${"A".repeat(43)}`;
    const visitors: Record<string, string>[] = [{}, { cookie: forged }];
    for (const headers of visitors) {
      const res = await send(page(profile), { headers });
      expect(res.status).toBe(401);
      const html = await res.text();
      expect(html).toContain('name="password"');
      expect(html).not.toContain("Alice");
      expect((await send(page(profile), { method: "POST", headers, body: new URLSearchParams({ actor: alice, token: "x" }) })).status).toBe(401);
    }
    const wrong = await submitPassword(env, await send(page(profile)), "wrong");
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("set-cookie")).toBeNull();
  });

  it("signs the owner out when the password changes", async () => {
    const cookie = await signIn();
    expect((await send(page(profile), { headers: { cookie } })).status).toBe(200);
    const changed = { ...env, INDIEAUTH_OWNER_PASSWORD: "a new password" };
    expect((await siteFetch(changed)(page(profile), { headers: { cookie } })).status).toBe(401);
  });

  it("only goes back to its own page after the sign-in", async () => {
    const res = await SELF.fetch("https://dwk.io/authorize_interaction/sign-in", {
      method: "POST",
      headers: { "cf-connecting-ip": crypto.randomUUID() },
      body: new URLSearchParams({ password: testEnv.INDIEAUTH_OWNER_PASSWORD!, query: "//evil.example/?uri=x" }),
      redirect: "manual",
    });
    expect(new URL(res.headers.get("location")!).origin).toBe("https://dwk.io");
    expect(new URL(res.headers.get("location")!).pathname).toBe("/authorize_interaction");
  });

  it("follows the account when the owner presses Follow, and not before", async () => {
    const headers = { cookie: await signIn() };
    const first = await (await send(page(profile), { headers })).text();
    expect(first).toContain("@alice@social.example");
    expect(first).toContain("as @dwk@dwk.io");
    // A second look still offers it: the first one followed nobody.
    const html = await (await send(page(profile), { headers })).text();
    const token = /name="token" value="([^"]+)"/.exec(html)![1]!;

    const form = { method: "POST", body: new URLSearchParams({ actor: alice, token }) };
    const done = await send(page(profile), { ...form, headers: { ...headers, origin: "https://dwk.io" } });
    expect(done.status).toBe(303);
    // Also after a delivery that failed: the follow stays in the queue for the next try.
    await runDurableObjectAlarm(stub());
    expect(await (await send(page(profile), { headers })).text()).toContain("Follow request sent");
  });

  it("offers a reply, a like and a boost for the owner's own post", async () => {
    const id = `${config.actorIri}/outbox/1/object`;
    const object = { id, type: "Note", attributedTo: config.actorIri, content: "<p>Hello from home</p>" };
    const post = { id: `${config.actorIri}/outbox/1`, type: "Create", actor: config.actorIri, to: ["https://www.w3.org/ns/activitystreams#Public"], object };
    await runInDurableObject(stub(), async (_actor, state) => {
      state.storage.sql.exec("INSERT INTO outbox (id, json, published_at) VALUES (?, ?, ?)", post.id, JSON.stringify(post), Date.now());
    });
    const html = await (await send(page(id), { headers: { cookie: await signIn() } })).text();
    expect(html).toContain("Hello from home");
    for (const action of ["reply", "like", "boost"]) expect(html).toContain(`value="${action}"`);
  });
});
