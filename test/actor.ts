// Test secrets for the ActivityPub actor, and the owner's side of a sign-in.
import { createIndieAuthStore, signAccessToken } from "@dwk/indieauth";
import { env } from "cloudflare:test";
import { expect } from "vitest";
import * as config from "../site-worker/config";
import type { Ctx, Env } from "../site-worker/env";
import { handle, siteFetch } from "../site-worker/route";

export const PASSWORD = "test-owner-password";
export const AS2 = "application/activity+json";

function pem(label: string, der: ArrayBuffer) {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  return `-----BEGIN ${label}-----\n${b64.match(/.{1,64}/g)!.join("\n")}\n-----END ${label}-----\n`;
}

/** The Worker's bindings with a real key pair for the actor, and `secrets`. */
export async function actorEnv(secrets: Partial<Env> = {}): Promise<Env> {
  const keys = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  return {
    ...env,
    ACTIVITYPUB_PUBLISH_TOKEN: "test-publish-token",
    ACTIVITYPUB_PUBLIC_KEY_PEM: pem("PUBLIC KEY", (await crypto.subtle.exportKey("spki", keys.publicKey)) as ArrayBuffer),
    ACTIVITYPUB_PRIVATE_KEY_PEM: pem("PRIVATE KEY", (await crypto.subtle.exportKey("pkcs8", keys.privateKey)) as ArrayBuffer),
    ...secrets,
  };
}

/** A request to the Worker, and what it left for later (`waitUntil`). */
export async function send(target: Env, request: Request): Promise<Response> {
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} } as unknown as Ctx;
  const response = await handle(request, target, ctx);
  await Promise.all(pending);
  return response;
}

/** A Bearer token as the IndieAuth server mints it for Quill. */
export async function bearer(scope: string) {
  const clientId = "https://quill.p3k.io/";
  const minted = await signAccessToken(env.TOKEN_SIGNING_KEY!, { issuer: "https://dwk.io", me: config.me, clientId, scope, lifetimeSeconds: 3600 });
  const { jti, iat, exp } = minted.claims;
  await createIndieAuthStore(env).recordToken({ jti, clientId, me: config.me, scope, jkt: "", issuedAt: iat, expiresAt: exp });
  return minted.token;
}

export const micropub = async (target: Env, scope: string, fields: Record<string, string>) =>
  send(target, new Request("https://dwk.io/micropub", {
    method: "POST",
    headers: { authorization: `Bearer ${await bearer(scope)}` },
    body: new URLSearchParams(fields),
  }));

/** The hidden fields and the target of a page's form. */
export function formOf(html: string) {
  const attribute = (tag: string, name: string) =>
    new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]?.replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
  const action = attribute(/<form[^>]*>/.exec(html)![0], "action")!;
  const fields = new URLSearchParams();
  for (const [tag] of html.matchAll(/<input type="hidden"[^>]*>/g)) fields.append(attribute(tag, "name")!, attribute(tag, "value")!);
  return { action, fields };
}

/** Fills in the owner's password on a sign-in page, as the owner does. */
export async function submitPassword(target: Env, page: Response, password = PASSWORD): Promise<Response> {
  const html = await page.text();
  if (!html.includes("<form")) throw new Error(`no sign-in form: ${page.status} ${html}`);
  const { action, fields } = formOf(html);
  fields.set("password", password);
  return siteFetch(target)(new URL(action, "https://dwk.io"), {
    method: "POST",
    // The Worker limits the attempts of each address.
    headers: { "cf-connecting-ip": crypto.randomUUID() },
    body: fields,
    redirect: "manual",
  });
}

/** An access token of a Mastodon app that the owner approved, and the page that asked for it. */
export async function appToken(target: Env, scope = "read write") {
  const fetchSite = siteFetch(target);
  const redirectUri = "icecubesapp://oauth";
  const post = async (path: string, fields: Record<string, string>) => {
    const res = await fetchSite(`https://dwk.io${path}`, { method: "POST", headers: { "cf-connecting-ip": crypto.randomUUID() }, body: new URLSearchParams(fields) });
    expect(res.status, path).toBe(200);
    return (await res.json()) as Record<string, string>;
  };
  const app = await post("/api/v1/apps", { client_name: "Test", redirect_uris: redirectUri, scopes: scope });
  const client = { client_id: app.client_id!, redirect_uri: redirectUri };
  const query = new URLSearchParams({ response_type: "code", ...client, scope, state: "s" });
  const page = await fetchSite(`https://dwk.io/oauth/authorize?${query}`, { redirect: "manual" });
  expect(page.status).toBe(200);
  const consent = await page.clone().text();
  const approved = await submitPassword(target, page);
  expect(approved.status).toBe(303);
  const back = await fetchSite(approved.headers.get("location")!, { redirect: "manual" });
  const location = back.headers.get("location")!;
  expect(location).toMatch(/^icecubesapp:/);
  const code = new URL(location).searchParams.get("code")!;
  const { access_token } = await post("/oauth/token", { grant_type: "authorization_code", ...client, client_secret: app.client_secret!, code });
  return { token: access_token!, consent };
}
