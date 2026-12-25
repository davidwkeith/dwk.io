// Micropub and Microsub clients that can't do DPoP: the IndieAuth server issues
// them unbound Bearer tokens (`INDIEAUTH_BEARER_TOKENS_SINCE` in
// site-worker/env.ts), and the resource servers accept those. The token endpoint
// itself is @dwk/indieauth's and tested there; this is the composition.
import { createIndieAuthStore, signAccessToken } from "@dwk/indieauth";
import { createMicropubStore } from "@dwk/micropub";
import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { schema } from "../src/data/schema";
import { site } from "../src/data/site";
import * as config from "../site-worker/config";
import { submitPassword } from "./actor";
import { resetD1 } from "./reset";

const MICROPUB = "https://dwk.io/micropub";

/** A token as the IndieAuth server mints it: unbound unless a `jkt` is given. */
async function mint(scope: string, jkt?: string) {
  const minted = await signAccessToken(env.TOKEN_SIGNING_KEY!, {
    issuer: "https://dwk.io",
    me: config.me,
    clientId: "https://quill.p3k.io/",
    scope,
    ...(jkt ? { jkt } : {}),
    lifetimeSeconds: 3600,
  });
  await createIndieAuthStore(env).recordToken({
    jti: minted.claims.jti,
    clientId: "https://quill.p3k.io/",
    me: config.me,
    scope,
    jkt: jkt ?? "",
    issuedAt: minted.claims.iat,
    expiresAt: minted.claims.exp,
  });
  return minted;
}

const post = (authorization: string) =>
  SELF.fetch(MICROPUB, {
    method: "POST",
    headers: { "content-type": "application/json", authorization },
    body: JSON.stringify({ type: ["h-entry"], properties: { content: ["Posted with a Bearer token"] } }),
    redirect: "manual",
  });

beforeEach(async () => {
  await resetD1();
  await createIndieAuthStore(env).init();
  await createMicropubStore(env).init();
});

describe("Bearer tokens", () => {
  it("are issued for an app without DPoP, for 30 days, when the owner enters the password", async () => {
    const verifier = "a-pkce-code-verifier-of-at-least-43-characters";
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    const client = { client_id: "https://quill.p3k.io/", redirect_uri: "https://quill.p3k.io/auth/callback" };
    const query = new URLSearchParams({
      ...client, response_type: "code", state: "s", scope: "profile email create media", code_challenge_method: "S256",
      code_challenge: btoa(String.fromCharCode(...digest)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""),
    });
    const ask = () => SELF.fetch(`https://dwk.io/authorize?${query}`, { redirect: "manual" });
    expect((await submitPassword(env, await ask(), "wrong")).status).toBe(401);
    const approved = await submitPassword(env, await ask());
    expect(approved.status).toBe(303);
    const back = await SELF.fetch(approved.headers.get("location")!, { redirect: "manual" });
    const code = new URL(back.headers.get("location")!).searchParams.get("code")!;
    const res = await SELF.fetch("https://dwk.io/token", {
      method: "POST",
      headers: { accept: "application/json" },
      body: new URLSearchParams({ ...client, grant_type: "authorization_code", code, code_verifier: verifier }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    const token = (await res.json()) as { access_token: string; me: string; profile: unknown };
    // Quill shows these.
    expect(token.profile).toEqual({ url: "https://dwk.io/", name: schema.author.name, photo: schema.author.image, email: site.social.email.replace("mailto:", "") });
    expect(config.indieAuth.profile(["profile"])).not.toHaveProperty("email");
    expect(token).toMatchObject({ me: "https://dwk.io/", token_type: "Bearer", scope: "create media", expires_in: 30 * 24 * 60 * 60 });
    expect((await post(`Bearer ${token.access_token}`)).status).toBe(201);
  });

  it("are issued where the site says", async () => {
    const metadata = (await (await SELF.fetch("https://dwk.io/.well-known/oauth-authorization-server")).json()) as Record<string, string>;
    const home = await (await SELF.fetch("https://dwk.io/")).text();
    for (const rel of ["authorization_endpoint", "token_endpoint"]) {
      expect(home).toMatch(new RegExp(`<link rel="${rel}" href="${metadata[rel]}"`));
    }
  });

  it("let a client post through Micropub, and the post shows on the site", async () => {
    const { token } = await mint("create");
    const res = await post(`Bearer ${token}`);
    expect(res.status).toBe(201);
    const location = res.headers.get("location")!;
    expect(location).toMatch(/^https:\/\/dwk\.io\/posts\/[0-9a-z-]+$/);
    expect(await (await SELF.fetch(location)).text()).toContain("Posted with a Bearer token");
  });

  it("let Quill post, which sends the token in both the header and the form body", async () => {
    const { token } = await mint("create");
    const res = await SELF.fetch(MICROPUB, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      body: new URLSearchParams({ h: "entry", access_token: token, content: "Posted from Quill" }),
      redirect: "manual",
    });
    expect(res.status).toBe(201);
  });

  it("are refused under the DPoP scheme, and once revoked", async () => {
    const { token, claims } = await mint("create");
    expect((await post(`DPoP ${token}`)).status).toBe(401);
    await createIndieAuthStore(env).revokeToken(claims.jti);
    expect((await post(`Bearer ${token}`)).status).toBe(401);
  });

  it("don't stand in for a DPoP-bound token sent without its proof", async () => {
    const { token } = await mint("create", "some-key-thumbprint");
    expect((await post(`Bearer ${token}`)).status).toBe(401);
  });
});
