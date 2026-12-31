// The site's look on the owner's pages at /auth/login (worker/sign-in-look.ts). The
// pages approve access to the site, so these tests are mostly for what stays out.
import { env as testEnv, SELF } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as config from "../worker/config";
import type { Ctx, Env } from "../worker/env";
import { signLoginRequest } from "../worker/login";
import { dispatch, findMount } from "../worker/mounts";
import { withObjects } from "../worker/objects";
import { withSiteLook } from "../worker/sign-in-look";
import { fakeAccess } from "./access";

const LOGIN = config.auth.login;
const LOOK = "; style-src 'self'; img-src 'self'";
const profile = "https://social.example/@alice";
const alice = "https://social.example/users/alice";
const env = { ...withObjects(testEnv), ACTIVITYPUB_PUBLIC_KEY_PEM: "test-pem" } as Env;
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as Ctx;
const send = (url: string, init?: RequestInit, bindings = env) => dispatch(findMount(new URL(url))!, new Request(url, init), bindings, ctx);

let headers: Record<string, string>;

beforeAll(async () => {
  const access = await fakeAccess(env);
  headers = await access.headers(config.owner.email);
  const actor = { id: alice, type: "Person", preferredUsername: "alice", name: "Alice", url: profile, inbox: `${alice}/inbox` };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === access.certsUrl) return access.certs();
    if (url === profile || url === alice) return Response.json(actor, { headers: { "content-type": "application/activity+json" } });
    throw new TypeError(`no network in tests: ${url}`);
  });
});
afterAll(() => vi.unstubAllGlobals());

async function consentUrl(clientId = "https://app.example/", redirectUri = "https://app.example/callback") {
  const grant = { clientId, redirectUri, state: "s", codeChallenge: "c", scopes: ["create"], resources: [] };
  const login = await signLoginRequest(env, grant, "indieauth");
  return `${LOGIN}?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state: "s", code_challenge: "c", scope: "create", flow: "indieauth", login })}`;
}

const cases: [string, number, string, () => Promise<Response>][] = [
  ["the consent page", 200, "Approve sign-in", async () => send(await consentUrl(), { headers })],
  ["an expired request", 400, "This request expired or is invalid", () => send(LOGIN, { headers })],
  ["an expired form", 400, "This request expired", () => send(LOGIN, { method: "POST", headers, body: new URLSearchParams({ query: "x" }) })],
  ["a visitor who is not the owner", 403, "Not authorized", () => send(LOGIN)],
  ["the follow page", 200, "Follow this account?", () => send(`${LOGIN}?flow=interaction&uri=${encodeURIComponent(profile)}`, { headers })],
  ["the Standard.site page", 200, "Standard.site", () => send(`${LOGIN}?flow=standard-site`, { headers })],
];

describe("the look of the site", () => {
  it.each(cases)("is on %s", async (_name, status, title, open) => {
    const page = await open();
    expect(page.status).toBe(status);
    const html = await page.text();

    // The site's stylesheet, as the build wrote it, and its icon and <main> around the content.
    const cv = await (await SELF.fetch("https://dwk.io/cv/")).text();
    const styles = (text: string) => [...text.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(([link]) => link);
    expect(styles(cv)[0]).toContain("integrity=");
    expect(styles(html)[0]).toBe(styles(cv)[0]);
    expect(styles(html)).toHaveLength(2);
    expect(html).toMatch(/<body>\s*<main>\s*<img class="anglesite-icon"[^>]* alt="Anglesite">\s*<h1>[\s\S]*<\/main>\s*<\/body>/);
    // One <h1>, the page's own: the script of the follow page writes the answer there.
    expect([...html.matchAll(/<h1[^>]*>([^<]*)/g)].map(([, text]) => text)).toEqual([title]);

    // No header or footer, no script or inline style, and no other host.
    expect(html).not.toMatch(/<header|<nav|<footer|<script|<style| style=|<iframe|<base/);
    for (const [, url] of html.matchAll(/<(?:link|img)[^>]* (?:href|src)="([^"]*)"/g)) expect(url).toMatch(/^\/(?!\/)/);

    const policy = page.headers.get("content-security-policy")!;
    expect(policy).toMatch(/^default-src 'none'; /);
    expect(policy.endsWith(LOOK)).toBe(true);
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("base-uri 'none'");
    expect(policy).not.toContain("script-src");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("keeps the values of a request escaped", async () => {
    const html = await (await send(await consentUrl(`https://app.example/"><script>alert(1)</script>`), { headers })).text();
    expect(html).toContain("&#60;script&#62;");
    expect(html).not.toContain("<script");
  });

  it("does not replace what a page allows, or its script", async () => {
    const own = "default-src 'none'; style-src 'none'; script-src 'nonce-x'; connect-src 'self'; form-action 'self'";
    const body = `<!doctype html><html lang="en"><head><meta http-equiv="refresh" content="0;url=https://a.example/"><title>T</title></head><body><h1>T</h1><script nonce="x">1</script></body></html>`;
    const page = new Response(body, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": own, "set-cookie": "a=b" } });
    const framed = await withSiteLook(new Request(LOGIN), env, page);
    // A browser reads only the first style-src.
    expect(framed.headers.get("content-security-policy")).toBe(own + LOOK);
    expect(framed.headers.get("set-cookie")).toBe("a=b");
    const html = await framed.text();
    expect(html).toContain(`<meta http-equiv="refresh" content="0;url=https://a.example/"><title>T</title>`);
    expect(html).toMatch(/<main><img [^>]*><h1>T<\/h1><script nonce="x">1<\/script><\/main>/);
  });

  it("leaves redirects and other answers alone", async () => {
    const json = await send(`${LOGIN}?flow=interaction&check=${encodeURIComponent(alice)}`, { headers });
    expect(await json.json()).toEqual({ following: false, requested: false });
    expect(json.headers.has("x-robots-tag")).toBe(false);
    expect((await send(LOGIN, { method: "PUT", headers })).status).toBe(405);
  });

  it("is on an error that answers a form as text, for a browser only", async () => {
    const url = `${LOGIN}?flow=standard-site`;
    const form = (accept: string) => ({ method: "POST", headers: { ...headers, origin: "https://dwk.io", accept }, body: new URLSearchParams({ action: "<b>" }) });
    const page = await send(url, form("text/html,*/*;q=0.8"));
    expect(page.status).toBe(400);
    expect(page.headers.get("content-security-policy")).toBe(`default-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'${LOOK}`);
    expect(await page.text()).toContain("<h1>Unknown action</h1><p>Go back");
    const text = await send(url, form("*/*"));
    expect(text.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await text.text()).toBe("Unknown action");

    const post = new Request(url, { method: "POST", headers: { accept: "text/html" } });
    const hostile = await withSiteLook(post, env, new Response("<script>1</script>", { status: 500, headers: { "content-type": "text/plain" } }));
    expect(await hostile.text()).toContain("<h1>&lt;script&gt;1&lt;/script&gt;</h1>");
  });

  it("is not needed to sign in", async () => {
    const down = () => {
      throw new Error("down");
    };
    const assets = [async () => new Response("no", { status: 404 }), down];
    for (const fetch of assets) {
      const page = await send(await consentUrl(), { headers }, { ...env, ASSETS: { fetch } } as unknown as Env);
      expect(page.status).toBe(200);
      expect(page.headers.get("content-security-policy")).not.toContain("style-src");
      expect(await page.text()).toContain(`<button name="action" value="approve">`);
    }
  });

  it("comes from a shell that is not a page itself", async () => {
    for (const path of ["/auth-shell", "/auth-shell/"]) expect((await SELF.fetch(`https://dwk.io${path}`)).status).toBe(404);
    expect(await (await SELF.fetch("https://dwk.io/sitemap-0.xml")).text()).not.toContain("-shell");
  });
});
