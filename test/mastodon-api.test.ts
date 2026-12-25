// The client API for Mastodon apps (@dwk/mastodon-api, tested there). This is the
// composition: what an app can read or write before the owner approves it, and that the
// paths of Ice Cubes' Trending tab reach the package.
import { env as testEnv } from "cloudflare:test";
import { expect, it } from "vitest";
import { site } from "../src/data/site";
import type { Ctx, Env } from "../worker/env";
import { dispatch, findMount } from "../worker/mounts";
import { withObjects } from "../worker/objects";

const env = { ...withObjects(testEnv), ACTIVITYPUB_PUBLIC_KEY_PEM: "test-pem" } as Env;
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as Ctx;

const send = (path: string, init?: RequestInit) => {
  const url = new URL(path, "https://dwk.io");
  return dispatch(findMount(url)!, new Request(url, init), env, ctx);
};
const post = async (path: string, fields: Record<string, string>) => {
  const response = await send(path, { method: "POST", body: new URLSearchParams(fields) });
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, string>;
};

it("lets only the owner's own token change the profile", async () => {
  const app = await post("/api/v1/apps", { client_name: "Test", redirect_uris: "urn:ietf:wg:oauth:2.0:oob", scopes: "read write" });
  const { access_token } = await post("/oauth/token", {
    grant_type: "client_credentials", client_id: app.client_id!, client_secret: app.client_secret!, scope: "read write",
  });
  const save = async (headers: Record<string, string>) =>
    (await send("/api/v1/accounts/update_credentials", {
      method: "PATCH", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ note: "changed" }),
    })).status;
  // 401 and 422, not 404: the route is on.
  expect(await save({})).toBe(401);
  expect(await save({ authorization: `Bearer ${access_token}` })).toBe(422);
  const actor = (await (await send("/users/dwk")).json()) as { summary: string };
  expect(actor.summary).toBe(site.identity.fediverse.bio);
});

it("lets only the owner's own token write", async () => {
  const app = await post("/api/v1/apps", { client_name: "Test", redirect_uris: "urn:ietf:wg:oauth:2.0:oob", scopes: "read write follow" });
  const { access_token } = await post("/oauth/token", {
    grant_type: "client_credentials", client_id: app.client_id!, client_secret: app.client_secret!, scope: "read write follow",
  });
  const write = async (path: string, headers: Record<string, string>) =>
    (await send(path, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ status: "written by an app" }) })).status;
  const account = `r_${btoa("https://social.example/users/alice").replace(/=+$/, "")}`;
  for (const path of ["/api/v1/statuses", "/api/v2/media", "/api/v1/statuses/1/favourite", "/api/v1/statuses/1/reblog", "/api/v1/statuses/1/bookmark", "/api/v1/statuses/1/pin", "/api/v1/lists", "/api/v2/filters", ...["follow", "mute", "block"].map((action) => `/api/v1/accounts/${account}/${action}`)]) {
    // 401 and 422, not 404: the route is on.
    expect(await write(path, {}), path).toBe(401);
    expect(await write(path, { authorization: `Bearer ${access_token}` }), path).toBe(422);
  }
  const outbox = await (await send("/users/dwk/outbox?page=1")).text();
  expect(outbox).not.toContain("written by an app");
});

it("gives an app that the owner did not approve no posts", async () => {
  const app = await post("/api/v1/apps", { client_name: "Test", redirect_uris: "urn:ietf:wg:oauth:2.0:oob" });
  const { access_token } = await post("/oauth/token", {
    grant_type: "client_credentials", client_id: app.client_id!, client_secret: app.client_secret!,
  });
  const authorization = `Bearer ${access_token}`;
  expect((await send("/api/v1/apps/verify_credentials", { headers: { authorization } })).status).toBe(200);
  for (const path of ["/api/v1/accounts/1/statuses", "/api/v1/timelines/home", "/api/v1/notifications", "/api/v2/notifications", "/api/v2/search?q=a"]) {
    expect((await send(path, { headers: { authorization } })).status, path).toBe(422);
  }
});

it("sends /oauth/userinfo to the package, which asks for a token", async () => {
  expect((await send("/oauth/userinfo")).status).toBe(401);
});

it("answers the Trending tab with empty lists, not a 404", async () => {
  for (const path of ["/api/v1/trends/tags", "/api/v1/trends/statuses", "/api/v1/trends/links"]) {
    const response = await send(path);
    expect(response.status, path).toBe(200);
    expect(await response.json(), path).toEqual([]);
  }
});
