// The Solid-OIDC provider at /oidc (@dwk/solid-oidc) and the /pod that trusts
// it. The flow itself is the package's and tested there; this is the
// composition: discovery, CORS, the owner sign-in redirect, the WebID's
// issuer, and the pod accepting the provider's DPoP-bound tokens.
import { generateSigningJwk, importSigningKey, mintAccessToken, type Jwk } from "@dwk/solid-oidc";
import { env, SELF } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as config from "../worker/config";
import { signConsent, verifyLoginRequest } from "../worker/login";

const encoder = new TextEncoder();

function base64url(bytes: ArrayBuffer | Uint8Array) {
  let binary = "";
  for (const b of new Uint8Array(bytes)) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const sha256 = async (text: string) => base64url(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
const segment = (value: unknown) => base64url(encoder.encode(JSON.stringify(value)));

/** A client's DPoP key: its RFC 7638 thumbprint and a proof signer. */
async function dpopKey() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const { kty, crv, x, y } = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  const jwk = { kty, crv, x, y };
  return {
    jkt: await sha256(JSON.stringify({ crv, kty, x, y })),
    async proof(htm: string, htu: string, token?: string) {
      const input = `${segment({ typ: "dpop+jwt", alg: "ES256", jwk })}.${segment({
        jti: crypto.randomUUID(),
        htm,
        htu,
        iat: Math.floor(Date.now() / 1000),
        ...(token ? { ath: await sha256(token) } : {}),
      })}`;
      const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, encoder.encode(input));
      return `${input}.${base64url(signature)}`;
    },
  };
}

async function accessToken(signingKey: Jwk, jkt: string) {
  const { token } = await mintAccessToken(await importSigningKey(signingKey), {
    issuer: config.oidc.issuer,
    webid: config.ownerWebId,
    clientId: "https://app.example/id",
    scope: "openid webid",
    jkt,
    audience: ["solid"],
    lifetimeSeconds: 300,
    now: Math.floor(Date.now() / 1000),
  });
  return token;
}

const put = async (url: string, token: string, key: Awaited<ReturnType<typeof dpopKey>>) =>
  SELF.fetch(url, {
    method: "PUT",
    headers: { authorization: `DPoP ${token}`, dpop: await key.proof("PUT", url, token), "content-type": "text/plain" },
    body: "hello from Solid-OIDC",
  });

describe("Solid-OIDC provider", () => {
  // The provider looks for the Client ID Document of an app. This one has none.
  beforeAll(() => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === "https://app.example/id") return new Response(null, { status: 404 });
      throw new TypeError(`no network in tests: ${url}`);
    });
  });

  afterAll(() => vi.unstubAllGlobals());

  it("serves discovery at the site origin, readable cross-origin", async () => {
    const res = await SELF.fetch(config.oidc.discovery, { headers: { origin: "https://app.example" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toMatchObject({
      issuer: "https://dwk.io",
      authorization_endpoint: config.oidc.authorize,
      token_endpoint: config.oidc.token,
      jwks_uri: config.oidc.jwks,
    });
  });

  it("answers the token endpoint's CORS preflight", async () => {
    const res = await SELF.fetch(config.oidc.token, { method: "OPTIONS", headers: { origin: "https://app.example" } });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-headers")).toContain("DPoP");
  });

  it("publishes only the public half of its key", async () => {
    const { keys } = (await (await SELF.fetch(config.oidc.jwks)).json()) as { keys: Record<string, unknown>[] };
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ kty: "EC", crv: "P-256", alg: "ES256" });
    expect(keys[0]).not.toHaveProperty("d");
  });

  // Penny's redirect_uri is a bare origin, which @dwk/solid-oidc normalizes to
  // `https://app.example/`: the login page, the consent, and the token
  // exchange must all still agree.
  it.each(["https://app.example/callback", "https://app.example"])("signs in a client whose redirect_uri is %s", async (redirectUri) => {
    const verifier = "a-pkce-code-verifier-of-at-least-43-characters";
    const params = {
      response_type: "code",
      client_id: "https://app.example/id",
      redirect_uri: redirectUri,
      scope: "openid webid",
      state: "s",
      code_challenge: await sha256(verifier),
      code_challenge_method: "S256",
    };
    const res = await SELF.fetch(`${config.oidc.authorize}?${new URLSearchParams(params)}`, { redirect: "manual" });
    expect(res.status).toBe(302);
    // A navigation, not a cross-origin fetch: no CORS on the authorize endpoint.
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    const loginUrl = new URL(res.headers.get("location")!);
    expect(`${loginUrl.origin}${loginUrl.pathname}`).toBe(config.auth.login);
    expect(loginUrl.searchParams.get("flow")).toBe("solid-oidc");

    // The login page accepts the request, and shows the canonical redirect.
    const login = await verifyLoginRequest(env as never, loginUrl.searchParams);
    expect(login?.req.redirectUri).toBe(new URL(redirectUri).href);

    // Approving (the page's POST, minus Cloudflare Access) sends the browser back with a consent.
    const consent = await signConsent(env as never, login!.req, "solid-oidc");
    const back = await SELF.fetch(`${config.oidc.authorize}?${new URLSearchParams({ ...params, consent })}`, { redirect: "manual" });
    expect(back.status).toBe(302);
    const code = new URL(back.headers.get("location")!).searchParams.get("code");
    expect(code).toBeTruthy();

    // The client exchanges the code with the redirect_uri it sent, as sent.
    const key = await dpopKey();
    const token = await SELF.fetch(config.oidc.token, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", dpop: await key.proof("POST", config.oidc.token) },
      body: new URLSearchParams({ grant_type: "authorization_code", code: code!, redirect_uri: redirectUri, client_id: params.client_id, code_verifier: verifier }).toString(),
    });
    expect(token.status, await token.clone().text()).toBe(200);
    expect(await token.json()).toMatchObject({ token_type: "DPoP" });
  });

  it("sends an app without a document only to its own origin", async () => {
    const query = new URLSearchParams({
      response_type: "code",
      client_id: "https://app.example/id",
      redirect_uri: "https://other.example/callback",
      scope: "openid webid",
      code_challenge: await sha256("a-pkce-code-verifier-of-at-least-43-characters"),
      code_challenge_method: "S256",
    });
    const res = await SELF.fetch(`${config.oidc.authorize}?${query}`, { redirect: "manual" });
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
  });

  it("is named as the issuer in the WebID profile, which names the pod", async () => {
    const card = await (await SELF.fetch("https://dwk.io/profile/card")).text();
    expect(card).toContain("solid:oidcIssuer <https://dwk.io>");
    expect(card).toContain("pim:storage <https://dwk.io/pod/>");
  });

  it("is not configured without its signing key", () => {
    expect(() => config.solidOidc({ ...env, OIDC_SIGNING_KEY: undefined })).toThrow(config.NotConfiguredError);
  });
});

// Browser Solid apps (Penny) fetch the WebID and the pod cross-origin.
describe("Solid CORS", () => {
  const origin = "https://penny.example";

  it.each(["https://dwk.io/profile/card", "https://dwk.io/pod/"])("answers the preflight for %s", async (url) => {
    const res = await SELF.fetch(url, {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": "GET", "access-control-request-headers": "authorization,dpop" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(origin);
    expect(res.headers.get("access-control-allow-headers")).toBe("authorization,dpop");
  });

  it("lets the app read the WebID and the pod's responses", async () => {
    const card = await SELF.fetch("https://dwk.io/profile/card", { headers: { origin } });
    expect(card.headers.get("access-control-allow-origin")).toBe(origin);
    // Even a 401, so the app can read WWW-Authenticate.
    const pod = await SELF.fetch("https://dwk.io/pod/", { headers: { origin } });
    expect(pod.headers.get("access-control-allow-origin")).toBe(origin);
    expect(pod.headers.get("access-control-expose-headers")).toContain("WWW-Authenticate");
  });

  it("varies on Origin even when the request has none", async () => {
    const card = await SELF.fetch("https://dwk.io/profile/card");
    expect(card.headers.get("access-control-allow-origin")).toBeNull();
    expect(card.headers.get("vary")).toContain("Origin");
  });
});

describe("the pod trusts the provider", () => {
  it("accepts a write with the provider's DPoP-bound token", async () => {
    const key = await dpopKey();
    const token = await accessToken(JSON.parse(env.OIDC_SIGNING_KEY!) as Jwk, key.jkt);
    const url = `https://dwk.io/pod/oidc-${crypto.randomUUID()}.txt`;
    const res = await put(url, token, key);
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    const read = await SELF.fetch(url, { headers: { origin: "https://app.example", authorization: `DPoP ${token}`, dpop: await key.proof("GET", url, token) } });
    expect(read.headers.get("access-control-allow-origin")).toBe("https://app.example");
    expect(await read.text()).toBe("hello from Solid-OIDC");
  });

  it("refuses a token signed by any other key", async () => {
    const key = await dpopKey();
    const token = await accessToken(await generateSigningJwk(), key.jkt);
    const res = await put(`https://dwk.io/pod/oidc-${crypto.randomUUID()}.txt`, token, key);
    expect(res.status).toBe(401);
  });
});
