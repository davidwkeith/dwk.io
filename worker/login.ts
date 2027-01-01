// Owner login for @dwk/indieauth, the Mastodon-app OAuth server, and
// @dwk/solid-oidc. Each library leaves authentication to the
// site: their `approveAuthorization` hooks send the browser here, Cloudflare
// Access authenticates the owner, and an approval redirects back to the
// authorization endpoint with a short-lived signed consent token.
import type { AuthorizationRequest } from "@dwk/indieauth";
import { isMcpRequest, MCP_SCOPES, requestedMcpScopes } from "./mcp-access";

export interface LoginEnv {
  /** Signs consent and form tokens, domain-separated from access tokens. */
  readonly TOKEN_SIGNING_KEY: string;
  /** Zero Trust team domain, e.g. `example.cloudflareaccess.com`. */
  readonly ACCESS_TEAM_DOMAIN: string;
  /** Application Audience (AUD) tag of the Access app guarding the login path. */
  readonly ACCESS_AUD: string;
}

const TOKEN_TTL_SECONDS = 300;
// Long enough to finish the Access one-time-PIN email round trip.
const LOGIN_TTL_SECONDS = 900;
const encoder = new TextEncoder();

function base64url(bytes: ArrayBuffer | Uint8Array) {
  let binary = "";
  for (const b of new Uint8Array(bytes)) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(text: string) {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function hmac(key: string, fields: readonly string[]) {
  const cryptoKey = await crypto.subtle.importKey(
    "raw", encoder.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  // JSON keeps field boundaries unambiguous even if a value contains a newline.
  return base64url(await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(JSON.stringify(fields))));
}

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Tokens are `<expiry>.<hmac>`; the purpose is the first signed field so a
// form token can never be replayed as a consent token or vice versa.
async function signToken(key: string, purpose: string, fields: readonly string[], ttl = TOKEN_TTL_SECONDS) {
  const exp = String(Math.floor(Date.now() / 1000) + ttl);
  return `${exp}.${await hmac(key, [purpose, exp, ...fields])}`;
}

async function verifyToken(key: string, purpose: string, token: string, fields: readonly string[]) {
  const [exp, sig] = token.split(".");
  if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
  return timingSafeEqual(sig, await hmac(key, [purpose, exp, ...fields]));
}

/** Which OAuth server the sign-in is for; each has its own authorize URL. */
export type Flow = "indieauth" | "mastodon" | "solid-oidc";
const FLOWS: readonly Flow[] = ["indieauth", "mastodon", "solid-oidc"];

export type GrantRequest = Pick<AuthorizationRequest, "clientId" | "redirectUri" | "state" | "codeChallenge" | "scopes" | "resources">;

// Everything the approval grants. Signing the scopes and resources (not just
// the request identity) stops a parameter edited after consent from widening
// it, and signing the flow stops a consent for one server approving the other.
function grantFields(req: GrantRequest, flow: Flow) {
  return [flow, req.clientId, req.redirectUri, req.state, req.codeChallenge, JSON.stringify(req.scopes), JSON.stringify(req.resources ?? [])];
}

/**
 * Signed by `approveAuthorization` when it sends the browser to log in. Only a
 * request @dwk/indieauth has already validated (redirect_uri allowed for the
 * client, PKCE present) carries one, so the login page never acts on, or
 * redirects to, parameters that skipped that check.
 */
export function signLoginRequest(env: LoginEnv, req: GrantRequest, flow: Flow) {
  return signToken(env.TOKEN_SIGNING_KEY, "dwk-login", grantFields(req, flow), LOGIN_TTL_SECONDS);
}

export function signConsent(env: LoginEnv, req: GrantRequest, flow: Flow) {
  return signToken(env.TOKEN_SIGNING_KEY, "dwk-consent", grantFields(req, flow));
}

export function verifyConsent(env: LoginEnv, token: string, req: GrantRequest, flow: Flow) {
  return verifyToken(env.TOKEN_SIGNING_KEY, "dwk-consent", token, grantFields(req, flow));
}

/** The login request in `params`, if an `approveAuthorization` hook signed it. */
export async function verifyLoginRequest(env: LoginEnv, params: URLSearchParams) {
  const flow = flowFromQuery(params);
  const req = requestFromQuery(params, flow);
  return (await verifyToken(env.TOKEN_SIGNING_KEY, "dwk-login", params.get("login") ?? "", grantFields(req, flow))) ? { flow, req } : null;
}

function flowFromQuery(params: URLSearchParams): Flow {
  const flow = params.get("flow");
  return FLOWS.find((f) => f === flow) ?? "indieauth";
}

/** WHATWG serialization, as `@dwk/solid-oidc` passes it on; unparseable input unchanged. */
export function normalizeUrl(value: string) {
  try {
    return new URL(value).href;
  } catch {
    return value;
  }
}

// Mirrors how each server parses the request, so the fields signed here match
// what its approval hook sees when the browser comes back. The Mastodon app
// flow has no PKCE challenge or resource indicators in its validated request,
// and the Solid-OIDC one no resource indicators. @dwk/solid-oidc hands its hook
// redirect_uri normalized (`https://app` → `https://app/`), and redirects to
// that form, so the consent page shows and verifies the canonical URL (not a
// homograph or a `\@` lookalike). @dwk/mastodon-api passes it on raw.
function requestFromQuery(params: URLSearchParams, flow: Flow): GrantRequest {
  const indieauth = flow === "indieauth";
  return {
    clientId: params.get("client_id") ?? "",
    redirectUri: flow === "solid-oidc" ? normalizeUrl(params.get("redirect_uri") ?? "") : (params.get("redirect_uri") ?? ""),
    state: params.get("state") ?? "",
    codeChallenge: flow === "mastodon" ? "" : (params.get("code_challenge") ?? ""),
    scopes: (params.get("scope") ?? "").split(/\s+/).filter(Boolean),
    resources: indieauth ? [...new Set(params.getAll("resource"))] : [],
  };
}

interface Jwk { kid: string; kty: string; n: string; e: string }
let accessKeys: { team: string; fetchedAt: number; keys: Jwk[] } | undefined;

async function accessKey(team: string, kid: string) {
  const fresh = accessKeys?.team === team && Date.now() - accessKeys.fetchedAt < 3_600_000;
  if (!fresh || !accessKeys!.keys.some((k) => k.kid === kid)) {
    const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
    if (!res.ok) return undefined;
    accessKeys = { team, fetchedAt: Date.now(), keys: ((await res.json()) as { keys: Jwk[] }).keys };
  }
  return accessKeys!.keys.find((k) => k.kid === kid);
}

/** Whether Cloudflare Access vouches for the owner on this request. */
export async function isSignedIn(request: Request, env: LoginEnv, owner: Pick<Owner, "email">) {
  return (await accessEmail(request, env))?.toLowerCase() === owner.email.toLowerCase();
}

/** The answer on the login path to a request Access doesn't vouch for. */
export function notAuthorized() {
  return page("Not authorized", "<h1>Not authorized</h1><p>Sign in through Cloudflare Access as the site owner.</p>", 403, "'none'");
}

/** The verified email from the Access JWT, or `undefined` if there isn't a valid one. */
async function accessEmail(request: Request, env: LoginEnv) {
  const jwt = request.headers.get("Cf-Access-Jwt-Assertion");
  const [header, payload, signature] = jwt?.split(".") ?? [];
  if (!header || !payload || !signature || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return undefined;
  try {
    const { alg, kid } = JSON.parse(new TextDecoder().decode(fromBase64url(header)));
    if (alg !== "RS256") return undefined;
    const jwk = await accessKey(env.ACCESS_TEAM_DOMAIN, kid);
    if (!jwk) return undefined;
    const key = await crypto.subtle.importKey(
      "jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"],
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5", key, fromBase64url(signature), encoder.encode(`${header}.${payload}`),
    );
    if (!valid) return undefined;
    const claims = JSON.parse(new TextDecoder().decode(fromBase64url(payload)));
    const now = Date.now() / 1000;
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== `https://${env.ACCESS_TEAM_DOMAIN}` || !audiences.includes(env.ACCESS_AUD)) return undefined;
    if (typeof claims.exp !== "number" || claims.exp < now || (claims.nbf && claims.nbf > now)) return undefined;
    return typeof claims.email === "string" ? claims.email : undefined;
  } catch {
    return undefined;
  }
}

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// Schemes that the browser handles itself, so no app can own them.
const BROWSER_SCHEMES = new Set(["about:", "blob:", "data:", "file:", "filesystem:", "javascript:", "vbscript:", "view-source:"]);

/**
 * The form-action sources of the consent page. form-action also governs the
 * redirects after submit, so it has to allow the client's redirect_uri as well
 * as this site. A phone or desktop app redirects to a scheme of its own, such as
 * `icecubesapp://`, which has no origin (`URL.origin` is "null"): name the scheme.
 * Also for an IPv6 address such as `http://[::1]`, which a policy cannot name.
 */
function formActionFor(redirectUri: string) {
  const { protocol, origin, hostname } = new URL(redirectUri);
  if ((protocol === "https:" || protocol === "http:") && !hostname.startsWith("[")) return `'self' ${origin}`;
  return BROWSER_SCHEMES.has(protocol) ? "'self'" : `'self' ${protocol}`;
}

/** Whether an address is on the computer of the person who opens it. */
const isLoopback = (hostname: string) => hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "[::1]" || /^127(\.\d+){3}$/.test(hostname);

/**
 * Where the answer goes, with the host apart from the rest of the address. An app on
 * the owner's computer gets it at `localhost`, and no one can tell which program
 * listens there, whatever the `client_id` says. So these get a warning
 * (https://modelcontextprotocol.io/specification/latest/basic/authorization/security-considerations).
 */
function returnNote(redirectUri: string) {
  const { host, hostname, protocol } = new URL(redirectUri);
  const place = host && (protocol === "https:" || protocol === "http:") ? host : protocol;
  const note = `<p>You'll be sent back to <strong>${escapeHtml(place)}</strong> (${escapeHtml(redirectUri)})</p>`;
  if (!isLoopback(hostname)) return note;
  return `${note}
<p role="alert"><strong>The answer goes to a program on your own computer.</strong> Any program there can use the name of this app. Approve only if you started this sign-in a moment ago.</p>`;
}

/** A plain page: worker/sign-in-look.ts adds the site's look. */
function page(title: string, body: string, status: number, formAction: string) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head><body>${body}</body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": `default-src 'none'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`,
        "X-Content-Type-Options": "nosniff",
        "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}

/**
 * The consent page for an AI app that wants to use the MCP server. The owner ticks
 * what the app gets, so that reading and publishing are separate decisions.
 */
function mcpPage(req: GrantRequest, email: string, hiddenFields: string) {
  const requested = requestedMcpScopes(req);
  if (!requested.length) {
    return page("Nothing to approve", "<h1>Nothing to approve</h1><p>The app asked for no access that this site can give.</p>", 400, "'none'");
  }
  const boxes = requested.map((name) => {
    const { label, note, ticked } = MCP_SCOPES[name];
    return `<p><label><input type="checkbox" name="grant" value="${name}"${ticked ? " checked" : ""}> <strong>${escapeHtml(label)}.</strong> ${escapeHtml(note)}</label></p>`;
  });
  return page(
    "Approve an AI app",
    `<h1>Approve an AI app</h1>
<p><strong>${escapeHtml(req.clientId)}</strong> wants to use this site for you.</p>
<form method="post">
${hiddenFields}
<fieldset><legend>It can:</legend>
${boxes.join("\n")}
</fieldset>
<p>Webmentions, feeds and files can hold text from other people, and such a text can try to give the app instructions. Let an app publish only if it asks you before each post.</p>
<p>The access ends after 30 days.</p>
${returnNote(req.redirectUri)}
<p>Signed in through Cloudflare Access as ${escapeHtml(email)}.</p>
<button name="action" value="approve">Approve</button>
<button name="action" value="deny">Deny</button>
</form>`,
    200,
    formActionFor(req.redirectUri),
  );
}

/**
 * `GET /auth/login` renders the consent page; `POST /auth/login` approves or
 * denies. Both require a valid Access JWT for the owner's email.
 */
export interface Owner {
  /** Email Cloudflare Access must vouch for. */
  readonly email: string;
  /** Canonical profile URL the approval signs in as. */
  readonly me: string;
  /** WebID a Solid-OIDC approval signs in as. */
  readonly webid: string;
  /** Issuer identifier, sent as `iss` on denial redirects (RFC 9207). */
  readonly issuer: string;
}

export async function handleLogin(request: Request, env: LoginEnv, owner: Owner, authorizeUrls: Readonly<Record<Flow, string>>) {
  const email = await accessEmail(request, env);
  if (!email || email.toLowerCase() !== owner.email.toLowerCase()) return notAuthorized();

  if (request.method === "GET") {
    const query = new URL(request.url).search.slice(1);
    const params = new URLSearchParams(query);
    const login = await verifyLoginRequest(env, params);
    if (!login) {
      return page("Expired", "<h1>This request expired or is invalid</h1><p>Start the sign-in again from the app.</p>", 400, "'none'");
    }
    const { flow, req } = login;
    const formToken = await signToken(env.TOKEN_SIGNING_KEY, "dwk-login-form", [query]);
    const hiddenFields = `<input type="hidden" name="query" value="${escapeHtml(query)}">
<input type="hidden" name="form_token" value="${escapeHtml(formToken)}">`;
    if (isMcpRequest(req)) return mcpPage(req, email, hiddenFields);
    const scopes = req.scopes.length
      ? `<ul>${req.scopes.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>`
      : "<p>No scopes: sign-in only.</p>";
    const resources = (req.resources ?? []).length
      ? `<p>For use at:</p><ul>${(req.resources ?? []).map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ul>`
      : "";
    return page(
      "Approve sign-in",
      `<h1>Approve sign-in</h1>
<p><strong>${escapeHtml(req.clientId)}</strong> wants to sign you in as <strong>${escapeHtml(flow === "solid-oidc" ? owner.webid : owner.me)}</strong>.</p>
<p>Requested scopes:</p>${scopes}${resources}
${returnNote(req.redirectUri)}
<p>Signed in through Cloudflare Access as ${escapeHtml(email)}.</p>
<form method="post">
${hiddenFields}
<button name="action" value="approve">Approve</button>
<button name="action" value="deny">Deny</button>
</form>`,
      200,
      formActionFor(req.redirectUri),
    );
  }

  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });

  const form = await request.formData();
  const query = String(form.get("query") ?? "");
  if (!(await verifyToken(env.TOKEN_SIGNING_KEY, "dwk-login-form", String(form.get("form_token") ?? ""), [query]))) {
    return page("Expired", "<h1>This request expired</h1><p>Start the sign-in again from the app.</p>", 400, "'none'");
  }
  const params = new URLSearchParams(query);
  const flow = flowFromQuery(params);
  const req = requestFromQuery(params, flow);

  if (form.get("action") !== "approve") {
    const denied = new URL(req.redirectUri);
    denied.searchParams.set("error", "access_denied");
    denied.searchParams.set("state", req.state);
    denied.searchParams.set("iss", owner.issuer);
    return Response.redirect(denied.toString(), 303);
  }

  // The token gets what the owner ticked, and never more than the app asked for.
  if (isMcpRequest(req)) {
    const ticked = form.getAll("grant");
    const granted = requestedMcpScopes(req).filter((name) => ticked.includes(name));
    if (!granted.length) {
      return page("Nothing is ticked", "<h1>Nothing is ticked</h1><p>Go back, and tick what the app can do, or press Deny.</p>", 400, "'none'");
    }
    params.set("scope", granted.join(" "));
  }

  params.delete("login");
  params.delete("flow");
  params.set("consent", await signConsent(env, requestFromQuery(params, flow), flow));
  return Response.redirect(`${authorizeUrls[flow]}?${params}`, 303);
}
