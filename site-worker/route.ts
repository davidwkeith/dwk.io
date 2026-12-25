// Where a request goes. Anglesite's Worker (`worker/`) answers the paths that it
// claims, and the rest is this site: `dist/`, with the posts and the webmentions
// that `site-worker/site.ts` puts in.
import anglesite, { matchRoute } from "#anglesite-worker";
import { site } from "../src/data/site";
import { withOidcCors, withSolidCors } from "./cors";
import { anglesiteEnv, type Ctx, type Env } from "./env";
import { withPostPages } from "./fediverse-posts";
import { profileCard } from "./profile-card";
import { serveSite } from "./site";

export type Handler = (request: Request, env: Env, ctx: Ctx) => Promise<Response>;

// Worker-generated responses skip `public/_headers`, so they get the relevant
// security headers here. A handler's own CSP (a sign-in page's form-action)
// wins, and a WebSocket upgrade is passed through untouched.
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};

export function secure(original: Response) {
  if (original.status === 101 || (original as { webSocket?: unknown }).webSocket) return original;
  const res = new Response(original.body, original);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!res.headers.has(name)) res.headers.set(name, value);
  }
  return res;
}

const isUnder = (pathname: string, ...roots: readonly string[]) =>
  roots.some((root) => pathname === root || pathname.startsWith(`${root}/`));

const callAnglesite: Handler = (request, env, ctx) => anglesite.fetch(request, anglesiteEnv(env), ctx);

// Without its key, `@dwk/indieauth` throws. A Preview has no secrets, and the rest
// of Anglesite's Worker answers 503 there.
const INDIEAUTH = ["/authorize", "/token", "/revocation", "/.well-known/oauth-authorization-server"];
const notConfigured: Handler = async () => new Response("IndieAuth is not configured", { status: 503 });

/** The handler of a path that is not a page of the site, or `null`. */
export function endpointFor(pathname: string): Handler | null {
  if (pathname === "/profile/card") return withSolidCors(async () => profileCard());
  if (!matchRoute(pathname)) return null;
  // Browser Solid apps call these from another origin.
  if (pathname === "/.well-known/openid-configuration" || isUnder(pathname, "/oidc")) return withOidcCors(callAnglesite);
  if (isUnder(pathname, "/pod")) return withSolidCors(callAnglesite);
  // A browser that opens a post of the actor gets a page, not the AS2 document.
  if (isUnder(pathname, "/users")) return withPostPages(callAnglesite);
  if (INDIEAUTH.includes(pathname)) {
    return (request, env, ctx) => (env.TOKEN_SIGNING_KEY ? callAnglesite : notConfigured)(request, env, ctx);
  }
  return callAnglesite;
}

export const handle: Handler = async (request, env, ctx) => {
  const endpoint = endpointFor(new URL(request.url).pathname);
  return endpoint ? secure(await endpoint(request, env, ctx)) : serveSite(request, env);
};

/**
 * `fetch` for the Worker's requests to its own site: Micropub syndicating
 * through the actor's publish endpoint, the WebSub hub fetching the feeds it
 * distributes, the pod reading the sign-in server's keys. On its Custom Domain
 * the Worker can't reach its own hostname over the network (Cloudflare answers
 * 522), so a request for this site is handled in-process; anything else is an
 * ordinary `fetch`. The callee gets no execution context of its own: only
 * endpoints that don't need `waitUntil` are called so.
 */
export function siteFetch(env: Env): typeof fetch {
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as Ctx;
  return async (input, init) => {
    const request = new Request(input, init);
    return new URL(request.url).origin === site.url ? handle(request, env, ctx) : fetch(request);
  };
}
