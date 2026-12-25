// CORS for browser Solid apps, which call the sign-in server, the WebID and the
// pod from another origin. Anglesite's Worker adds none.
import type { Handler } from "./route";

// Browser Solid apps call the provider's discovery, JWKS, and token endpoints
// cross-origin. Their responses carry no cookies or ambient credentials, so any
// origin may read them. The authorize endpoint is a top-level navigation.
const OIDC_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, DPoP",
  "Access-Control-Max-Age": "86400",
};

export function withOidcCors(handler: Handler): Handler {
  return async (request, env, ctx) => {
    if (new URL(request.url).pathname === "/oidc/authorize") return handler(request, env, ctx);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: OIDC_CORS });
    const original = await handler(request, env, ctx);
    const response = new Response(original.body, original);
    for (const [name, value] of Object.entries(OIDC_CORS)) response.headers.set(name, value);
    return response;
  };
}

// Browser Solid apps (Penny, Mashlib) read the WebID and the pod cross-origin,
// with Authorization and DPoP headers. Per the Solid Protocol (§8.1) the
// server echoes the request's Origin and exposes the headers apps read. No
// cookie authenticates these paths, so allowing credentials grants nothing.
const SOLID_CORS_EXPOSE = [
  "Accept-Patch", "Accept-Post", "Accept-Put", "Allow", "Content-Location", "ETag", "Last-Modified",
  "Link", "Location", "Updates-Via", "Vary", "WAC-Allow", "WWW-Authenticate",
].join(", ");

export function withSolidCors(handler: Handler): Handler {
  return async (request, env, ctx) => {
    const origin = request.headers.get("origin");
    if (!origin) {
      // The CORS headers depend on Origin, so a copy cached without them must
      // not be served to a request that has one.
      const original = await handler(request, env, ctx);
      const response = new Response(original.body, original);
      response.headers.append("Vary", "Origin");
      return response;
    }
    const cors: Record<string, string> = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Expose-Headers": SOLID_CORS_EXPOSE,
      Vary: "Origin",
    };
    if (request.method === "OPTIONS" && request.headers.has("access-control-request-method")) {
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS, POST, PUT, PATCH, DELETE",
          "Access-Control-Allow-Headers": request.headers.get("access-control-request-headers") ?? "",
          "Access-Control-Max-Age": "86400",
        },
      });
    }
    const original = await handler(request, env, ctx);
    const response = new Response(original.body, original);
    for (const [name, value] of Object.entries(cors)) {
      if (name === "Vary") response.headers.append(name, value);
      else response.headers.set(name, value);
    }
    return response;
  };
}
