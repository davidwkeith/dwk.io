// The per-IP limits of the endpoints that anyone can call and that cost work or
// storage for each request (worker.ts).
import { env as testEnv } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../worker";
import type { Ctx, Env } from "../worker/env";

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as Ctx;
const limiter = (success: boolean) => ({ limit: vi.fn(async (_options: { key: string }) => ({ success })) });

let webmentions: ReturnType<typeof limiter>;
let apps: ReturnType<typeof limiter>;

const send = (path: string, init: RequestInit = {}) => {
  const env = { ...testEnv, WEBMENTION_RATE_LIMITER: webmentions, APP_RATE_LIMITER: apps } as unknown as Env;
  const headers = { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "192.0.2.7" };
  return worker.fetch(new Request(`https://dwk.io${path}`, { method: "POST", headers, ...init }), env, ctx);
};

beforeEach(() => {
  webmentions = limiter(false);
  apps = limiter(false);
});

describe("rate limits", () => {
  it.each(["/api/v1/apps", "/oauth/token", "/oauth/revoke"])("limits POST %s for each address", async (path) => {
    const res = await send(path, { body: "client_name=x" });
    expect(res.status).toBe(429);
    // Readable for an app in a browser, in the error format of the Mastodon API.
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("retry-after")).toBe("60");
    expect(await res.json()).toEqual({ error: "Too many requests" });
    expect(apps.limit).toHaveBeenCalledExactlyOnceWith({ key: "192.0.2.7" });
    expect(webmentions.limit).not.toHaveBeenCalled();
  });

  it.each(["/auth/authorize", "/oidc/authorize"])("limits %s, which fetches the address of the app", async (path) => {
    const res = await send(`${path}?client_id=https://app.example/`, { method: "GET" });
    expect(res.status).toBe(429);
    expect(await res.text()).toBe("Too Many Requests");
    expect(apps.limit).toHaveBeenCalledExactlyOnceWith({ key: "192.0.2.7" });
  });

  it("limits /webmention on its own", async () => {
    expect((await send("/webmention", { body: "source=x&target=y" })).status).toBe(429);
    expect(webmentions.limit).toHaveBeenCalledExactlyOnceWith({ key: "192.0.2.7" });
    expect(apps.limit).not.toHaveBeenCalled();
  });

  it("lets a request below the limit through to the package", async () => {
    apps = limiter(true);
    const res = await send("/oauth/token", { body: "" });
    expect(apps.limit).toHaveBeenCalledOnce();
    // The mount answers: 503, because the tests have no actor key.
    expect(res.status).toBe(503);
  });

  it("does not limit the other requests of an app", async () => {
    await send("/api/v1/apps", { method: "OPTIONS", headers: { origin: "https://app.example", "access-control-request-method": "POST" } });
    await send("/api/v1/instance", { method: "GET" });
    expect(apps.limit).not.toHaveBeenCalled();
  });
});
