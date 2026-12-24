// Following an account from another fediverse site: `/authorize_interaction`
// sends the browser to the Access-guarded login path, and the page shows there.
import { env as testEnv, runInDurableObject, SELF } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as config from "../worker/config";
import type { Ctx, Env } from "../worker/env";
import { dispatch, findMount } from "../worker/mounts";
import { withObjects } from "../worker/objects";

const profile = "https://social.example/@alice";
const alice = "https://social.example/users/alice";
const target = `https://dwk.io/auth/login?uri=${encodeURIComponent(profile)}&flow=interaction`;
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as Ctx;

let env: Env;
let keys: CryptoKeyPair;

const b64url = (data: string | ArrayBuffer) =>
  btoa(typeof data === "string" ? data : String.fromCharCode(...new Uint8Array(data))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A JWT as Cloudflare Access puts on a request to the login path. */
async function accessJwt(email: string) {
  const payload = {
    iss: `https://${env.ACCESS_TEAM_DOMAIN}`, aud: [env.ACCESS_AUD], email, exp: Math.floor(Date.now() / 1000) + 600,
  };
  const input = `${b64url(JSON.stringify({ alg: "RS256", kid: "test" }))}.${b64url(JSON.stringify(payload))}`;
  return `${input}.${b64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(input)))}`;
}

beforeAll(async () => {
  env = { ...withObjects(testEnv), ACTIVITYPUB_PUBLIC_KEY_PEM: "test-pem" } as Env;
  keys = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", keys.publicKey)) as JsonWebKey;
  const actor = { id: alice, type: "Person", preferredUsername: "alice", name: "Alice", url: profile, inbox: `${alice}/inbox` };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === `https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`) return Response.json({ keys: [{ ...jwk, kid: "test" }] });
    if (url === profile || url === alice) return new Response(JSON.stringify(actor), { headers: { "content-type": "application/activity+json" } });
    throw new TypeError(`no network in tests: ${url}`);
  });
  return async () => {
    // The follow waits in a queue. Empty it, so that no alarm tries to send it after the stub is gone.
    await runInDurableObject(env.ACTOR.get(env.ACTOR.idFromName(config.actorIri)), async (_actor, state) => {
      state.storage.sql.exec("DELETE FROM pending_accept");
      await state.storage.deleteAlarm();
    });
    vi.unstubAllGlobals();
  };
});

afterEach(() => vi.restoreAllMocks());

const send = (url: string, init?: RequestInit) => dispatch(findMount(new URL(url))!, new Request(url, init), env, ctx);

describe("remote follow", () => {
  it("is where WebFinger and Mastodon's own default send the browser", async () => {
    const res = await SELF.fetch("https://dwk.io/.well-known/webfinger?resource=acct:dwk@dwk.io");
    const { links } = (await res.json()) as { links: { rel: string; template?: string }[] };
    const template = (rel: string) => links.find((l) => l.rel === rel)?.template;
    expect(template("http://ostatus.org/schema/1.0/subscribe")).toBe("https://dwk.io/authorize_interaction?uri={uri}");
    expect(template("https://w3id.org/fep/3b86/Follow")).toBe("https://dwk.io/authorize_interaction?uri={object}");
  });

  it("sends the browser to the guarded login path with the address intact", async () => {
    const res = await send(`${config.interaction}?uri=${encodeURIComponent(profile)}`);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(target);
  });

  it("shows nothing to a visitor whom Access does not name as the owner", async () => {
    const visitors: Record<string, string>[] = [{}, { "Cf-Access-Jwt-Assertion": await accessJwt("someone@example.com") }];
    for (const headers of visitors) {
      const res = await send(target, { headers });
      expect(res.status).toBe(403);
      expect(await res.text()).not.toContain("Alice");
    }
  });

  it("follows the account when the owner presses Follow, and not before", async () => {
    const headers = { "Cf-Access-Jwt-Assertion": await accessJwt(config.owner.email) };
    const page = await (await send(target, { headers })).text();
    expect(page).toContain("@alice@social.example");
    expect(page).toContain("as @dwk@dwk.io");
    // A second look still offers it: the first one followed nobody.
    const html = await (await send(target, { headers })).text();
    const token = /name="token" value="([^"]+)"/.exec(html)![1]!;

    const form = { method: "POST", body: new URLSearchParams({ actor: alice, token }) };
    expect((await send(target, form)).status).toBe(403);
    const done = await send(target, { ...form, headers: { ...headers, origin: "https://dwk.io" } });
    expect(done.status).toBe(303);
    expect(await (await send(target, { headers })).text()).toContain("Follow request sent");
  });

  it("leaves the OAuth sign-ins on the same path alone", () => {
    expect(findMount(new URL("https://dwk.io/auth/login?flow=mastodon"))?.name).toBe("login");
    expect(findMount(new URL("https://dwk.io/auth/login"))?.name).toBe("login");
  });
});
