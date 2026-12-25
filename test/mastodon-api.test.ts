// The client API for Mastodon apps (@dwk/mastodon-api, tested there). This is the
// composition: what an app can read or write before the owner approves it, and that the
// paths of Ice Cubes' Trending tab reach the package.
import { env as testEnv } from "cloudflare:test";
import { expect, it } from "vitest";
import { site } from "../src/data/site";
import type { Env } from "../site-worker/env";
import { siteFetch } from "../site-worker/route";
import { actorEnv, appToken } from "./actor";

const env: Env = { ...testEnv, ACTIVITYPUB_PUBLIC_KEY_PEM: "test-pem", ACTIVITYPUB_PRIVATE_KEY_PEM: "test-pem" };

const send = (path: string, init?: RequestInit) => siteFetch(env)(new URL(path, "https://dwk.io"), init);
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
  expect(actor.summary).toContain(site.identity.fediverse.bio.split("\n")[0]);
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
  expect((await send("/oauth/userinfo", { method: "POST" })).status).toBe(401);
});

it("answers the Trending tab with empty lists, not a 404", async () => {
  for (const path of ["/api/v1/trends/tags", "/api/v1/trends/statuses", "/api/v1/trends/links"]) {
    const response = await send(path);
    expect(response.status, path).toBe(200);
    expect(await response.json(), path).toEqual([]);
  }
});

it("lets an app that the owner approved change the profile and post a picture", async () => {
  const apEnv = await actorEnv();
  const read = await appToken(apEnv, "read");
  expect(read.consent).toContain("It can't post or change anything.");
  const { token, consent } = await appToken(apEnv, "read write follow");
  expect(consent).toContain("<strong>post, reply, follow, report, block accounts or whole servers, and change the profile</strong>");
  const call = (path: string, init: RequestInit, bearer = token) =>
    siteFetch(apEnv)(`https://dwk.io${path}`, { ...init, headers: { authorization: `Bearer ${bearer}` } });

  // One red pixel. Larger than nothing, and a form, which the limit for sign-in requests must let through.
  const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
  const form = () => {
    const data = new FormData();
    data.set("file", new File([png], "red.png", { type: "image/png" }));
    // More than 16 KB in all.
    data.set("unused", "x".repeat(20_000));
    return data;
  };
  expect((await call("/api/v2/media", { method: "POST", body: form() }, read.token)).status).toBe(403);
  const uploaded = await call("/api/v2/media", { method: "POST", body: form() });
  expect(uploaded.status, await uploaded.clone().text()).toBe(200);
  const { url } = (await uploaded.json()) as { url: string };
  const picture = await siteFetch(apEnv)(url);
  expect(picture.headers.get("content-type")).toBe("image/png");

  const saved = await call("/api/v1/accounts/update_credentials", { method: "PATCH", body: new URLSearchParams({ note: "changed in an app" }) });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({ created_at: expect.stringContaining("2026-10-21") });
  const actor = await siteFetch(apEnv)("https://dwk.io/users/dwk", { headers: { accept: "application/activity+json" } });
  expect(((await actor.json()) as { summary: string }).summary).toContain("changed in an app");
});

it("keeps the apps that the owner approved before this Worker signed in, and signs them out for a new setting", async () => {
  const apEnv = await actorEnv();
  const { token } = await appToken(apEnv, "read write follow");
  // The token is in the database, as from the Worker before this one, and the setting is not.
  await apEnv.AUTH_DB.prepare("DELETE FROM anglesite_settings_seen").run();
  const post = () =>
    siteFetch(apEnv)("https://dwk.io/api/v1/statuses", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: new URLSearchParams({ status: "Hello" }) });
  expect((await post()).status).toBe(200);
  const seen = () => apEnv.AUTH_DB.prepare("SELECT value FROM anglesite_settings_seen WHERE name = 'mastodon-writes'").first("value");
  expect(await seen()).toBe("2026-12-24T00:00:00Z");

  // As if the last setting was another one.
  await apEnv.AUTH_DB.prepare("UPDATE anglesite_settings_seen SET value = '2026-12-23T00:00:00Z'").run();
  expect((await post()).status).toBe(401);
});
