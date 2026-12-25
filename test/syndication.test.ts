// Micropub → fediverse syndication: a post with `mp-syndicate-to` reaches the
// ActivityPub actor's outbox through the publish endpoint, dispatched
// in-process (site-worker/route.ts `siteFetch`), since on its Custom Domain the
// Worker can't fetch its own hostname. The actor's secrets are test-only.
import { createIndieAuthStore } from "@dwk/indieauth";
import { createMicropubStore, FEDIVERSE_TARGET_UID } from "@dwk/micropub";
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ctx } from "../site-worker/env";
import { siteFetch } from "../site-worker/route";
import worker from "../worker";
import { actorEnv, appToken, micropub } from "./actor";
import { resetD1 } from "./reset";

beforeEach(async () => {
  await resetD1();
  await createIndieAuthStore(env).init();
  await createMicropubStore(env).init();
});

afterEach(() => vi.restoreAllMocks());

describe("Micropub → fediverse syndication", () => {
  it("publishes the post to the actor's outbox, and retracts it on delete, without fetching dwk.io over the network", async () => {
    const apEnv = await actorEnv();
    const networkFetch = vi.spyOn(globalThis, "fetch");
    const res = await micropub(apEnv, "create", { h: "entry", content: "Hello, fediverse", "mp-syndicate-to": FEDIVERSE_TARGET_UID });
    expect(res.status).toBe(201);

    const outbox = await siteFetch(apEnv)("https://dwk.io/users/dwk/outbox", { headers: { accept: "application/activity+json" } });
    expect(((await outbox.json()) as { totalItems: number }).totalItems).toBe(1);

    // The post records its fediverse copy (u-syndication), and the copy
    // dereferences, linking back to the post.
    const permalink = res.headers.get("location")!;
    const post = await createMicropubStore(apEnv).getPost(permalink);
    const [copy] = (post?.properties.syndication ?? []) as string[];
    expect(copy).toMatch(/^https:\/\/dwk\.io\/users\/dwk\/outbox\/[0-9a-f-]+\/object$/);
    const note = await siteFetch(apEnv)(copy!, { headers: { accept: "application/activity+json" } });
    expect(await note.json()).toMatchObject({ id: copy, type: "Note", url: permalink });
    // A browser following the u-syndication link lands back on the post.
    const browser = await siteFetch(apEnv)(copy!, { headers: { accept: "text/html" }, redirect: "manual" });
    expect(browser.status).toBe(302);
    expect(browser.headers.get("location")).toBe(permalink);
    expect(await (await siteFetch(apEnv)(permalink)).text()).toContain(`class="u-syndication" rel="syndication" href="${copy}">Fediverse</a>`);

    // Deleting the post retracts its fediverse copy: the Note becomes a Tombstone.
    const deleted = await micropub(apEnv, "delete", { action: "delete", url: permalink });
    expect(deleted.status).toBe(204);
    expect((await siteFetch(apEnv)(permalink)).status).toBe(410);
    const gone = await siteFetch(apEnv)(copy!, { headers: { accept: "application/activity+json" } });
    expect(gone.status).toBe(410);
    expect(await gone.json()).toMatchObject({ id: copy, type: "Tombstone", formerType: "Note" });

    const toSelf = networkFetch.mock.calls.filter(([input]) => new URL(input instanceof Request ? input.url : String(input)).origin === "https://dwk.io");
    expect(toSelf).toEqual([]);
  });

  it("keeps a post off the fediverse when the app doesn't ask for it", async () => {
    const apEnv = await actorEnv();
    const count = async () =>
      ((await (await siteFetch(apEnv)("https://dwk.io/users/dwk/outbox", { headers: { accept: "application/activity+json" } })).json()) as { totalItems: number }).totalItems;
    const before = await count();
    expect((await micropub(apEnv, "create", { h: "entry", content: "Only on the site" })).status).toBe(201);
    expect(await count()).toBe(before);
  });

  it("lets a Mastodon app edit and delete its own post, not the copy of a site post", async () => {
    const apEnv = await actorEnv();
    const created = await micropub(apEnv, "create", { h: "entry", content: "From the site", "mp-syndicate-to": FEDIVERSE_TARGET_UID });
    expect(created.status).toBe(201);

    const authorization = `Bearer ${(await appToken(apEnv)).token}`;
    const api = (method: string, path: string, body?: Record<string, string>) =>
      siteFetch(apEnv)(`https://dwk.io/api/v1/${path}`, { method, headers: { authorization }, body: body && new URLSearchParams(body) });
    const posts = async () => (await (await api("GET", "accounts/1/statuses")).json()) as { id: string; content: string }[];

    const copy = (await posts()).find((status) => status.content.includes("From the site"))!;
    expect(copy).toBeDefined();
    expect((await api("PUT", `statuses/${copy.id}`, { status: "Changed" })).status).toBe(422);
    expect((await api("DELETE", `statuses/${copy.id}`)).status).toBe(422);

    const sent = await api("POST", "statuses", { status: "From an app" });
    expect(sent.status).toBe(200);
    const { id } = (await sent.json()) as { id: string };
    const edited = await api("PUT", `statuses/${id}`, { status: "Changed" });
    expect(edited.status).toBe(200);
    expect(((await edited.json()) as { content: string }).content).toContain("Changed");
    expect((await posts()).find((status) => status.id === copy.id)?.content).toBe(copy.content);
    expect((await api("DELETE", `statuses/${id}`)).status).toBe(200);
    expect((await posts()).map((status) => status.id)).not.toContain(id);
  });

  it("keeps the WebSocket of a Mastodon app's live updates", async () => {
    const apEnv = await actorEnv();
    const headers = { authorization: `Bearer ${(await appToken(apEnv)).token}`, upgrade: "websocket" };
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as Ctx;
    const res = await worker.fetch(new Request("https://dwk.io/api/v1/streaming?stream=user", { headers }), apEnv, ctx);
    expect(res.status).toBe(101);
    const socket = (res as unknown as { webSocket: { accept(): void; close(code: number): void } }).webSocket;
    expect(socket).toBeTruthy();
    socket.accept();
    socket.close(1000);
  });

  it("serves the site's own feeds in-process, as the WebSub hub fetches them", async () => {
    const networkFetch = vi.spyOn(globalThis, "fetch");
    const res = await siteFetch(env)("https://dwk.io/feed.xml");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<feed");
    expect(networkFetch).not.toHaveBeenCalled();
  });

  it("leaves other sites to an ordinary fetch", async () => {
    const networkFetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));
    await siteFetch(env)("https://example.com/");
    expect(networkFetch).toHaveBeenCalledOnce();
  });
});
