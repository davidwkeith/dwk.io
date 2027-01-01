// The owner's sign-in page (worker/login.ts): the approval has to get back to the app.
import { env as testEnv } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as config from "../worker/config";
import type { Ctx, Env } from "../worker/env";
import { signLoginRequest } from "../worker/login";
import { dispatch, findMount } from "../worker/mounts";
import { withObjects } from "../worker/objects";
import { fakeAccess } from "./access";

const env = { ...withObjects(testEnv), ACTIVITYPUB_PUBLIC_KEY_PEM: "test-pem" } as Env;
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as Ctx;
const send = (url: string | URL, init?: RequestInit) => dispatch(findMount(new URL(url))!, new Request(url, init), env, ctx);

let headers: Record<string, string>;

beforeAll(async () => {
  const access = await fakeAccess(env);
  headers = await access.headers(config.owner.email);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === access.certsUrl) return access.certs();
    throw new TypeError(`no network in tests: ${url}`);
  });
});

afterAll(() => vi.unstubAllGlobals());

const formAction = (page: Response) => /form-action ([^;]*);/.exec(page.headers.get("content-security-policy") ?? "")?.[1];

/** The consent page for a request that an approval hook signed. */
async function consentPage(redirectUri: string) {
  const grant = { clientId: "app", redirectUri, state: "s", codeChallenge: "", scopes: ["read"], resources: [] };
  const login = await signLoginRequest(env, grant, "mastodon");
  const query = new URLSearchParams({ client_id: "app", redirect_uri: redirectUri, state: "s", scope: "read", flow: "mastodon", login });
  const page = await send(`${config.auth.login}?${query}`, { headers });
  expect(page.status).toBe(200);
  return page;
}

describe("owner sign-in", () => {
  // Browsers apply form-action to the redirects after the form, too. With the wrong
  // source there, WebKit drops the last one and the Approve button does nothing.
  it.each([
    ["icecubesapp://", "'self' icecubesapp:"],
    ["com.example.app:/callback", "'self' com.example.app:"],
    ["https://elk.example/callback?x=1", "'self' https://elk.example"],
    ["http://localhost:8080/callback", "'self' http://localhost:8080"],
    ["http://127.0.0.1:8080/callback", "'self' http://127.0.0.1:8080"],
    // A policy has no syntax for an IPv6 address, so browsers ignore one.
    ["http://[::1]:8080/callback", "'self' http:"],
    ["javascript:alert(1)", "'self'"],
    ["data:text/html,x", "'self'"],
  ])("lets the form return to %s", async (redirectUri, expected) => {
    expect(formAction(await consentPage(redirectUri))).toBe(expected);
  });

  // Any program on the computer can listen there, whatever app the request names.
  it.each([
    ["http://localhost:8080/callback", "localhost:8080", true],
    ["http://127.0.0.1:8080/callback", "127.0.0.1:8080", true],
    ["http://[::1]:8080/callback", "[::1]:8080", true],
    ["https://elk.example/callback", "elk.example", false],
    ["https://elk.example@other.example/", "other.example", false],
    ["https://localhost.example/", "localhost.example", false],
    ["icecubesapp://", "icecubesapp:", false],
  ])("shows where %s is, and warns about the owner's computer", async (redirectUri, place, warns) => {
    const html = await (await consentPage(redirectUri)).text();
    expect(html).toContain(`<strong>${place}</strong>`);
    expect(html.includes("a program on your own computer")).toBe(warns);
  });

  describe("for a phone app", () => {
    const app = { redirect_uri: "icecubesapp://", scope: "read write follow push" };

    /** Registers the app, opens its sign-in, and presses a button on the consent page. */
    async function press(action: "approve" | "deny") {
      const registration = { client_name: "Ice Cubes", redirect_uris: app.redirect_uri, scopes: app.scope };
      const created = await send("https://dwk.io/api/v1/apps", { method: "POST", body: new URLSearchParams(registration) });
      const client = (await created.json()) as { client_id: string; client_secret: string };

      const query = new URLSearchParams({ response_type: "code", client_id: client.client_id, ...app });
      const start = await send(`${config.auth.mastodonAuthorize}?${query}`);
      expect(start.status).toBe(302);
      const loginUrl = start.headers.get("location")!;
      const html = await (await send(loginUrl, { headers })).text();
      const field = (name: string) =>
        new RegExp(`name="${name}" value="([^"]*)"`).exec(html)![1]!.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));

      const body = new URLSearchParams({ query: field("query"), form_token: field("form_token"), action });
      const submitted = await send(loginUrl, { method: "POST", headers, body });
      expect(submitted.status).toBe(303);
      return { client, location: submitted.headers.get("location")! };
    }

    it("returns to the app with a code that gets a token", async () => {
      const { client, location } = await press("approve");
      const approved = await send(location);
      expect(approved.status).toBe(302);
      const callback = new URL(approved.headers.get("location")!);
      expect(callback.protocol).toBe("icecubesapp:");

      const fields = {
        grant_type: "authorization_code", code: callback.searchParams.get("code")!, redirect_uri: app.redirect_uri,
        client_id: client.client_id, client_secret: client.client_secret,
      };
      const token = await send("https://dwk.io/oauth/token", { method: "POST", body: new URLSearchParams(fields) });
      expect(token.status).toBe(200);
      const { access_token } = (await token.json()) as { access_token: string };
      const account = await send("https://dwk.io/api/v1/accounts/verify_credentials", { headers: { authorization: `Bearer ${access_token}` } });
      expect(account.status).toBe(200);
      expect(await account.json()).toMatchObject({ username: "dwk" });
    });

    it("returns to the app when the owner presses Deny", async () => {
      const { location } = await press("deny");
      expect(location).toMatch(/^icecubesapp:\/\/\?/);
      expect(new URL(location).searchParams.get("error")).toBe("access_denied");
    });
  });
});
