// Micropub → fediverse syndication: a post with `mp-syndicate-to` reaches the
// ActivityPub actor's outbox through the publish endpoint, dispatched
// in-process (worker/mounts.ts `siteFetch`), since on its Custom Domain the
// Worker can't fetch its own hostname. The actor's secrets are test-only.
import { createIndieAuthStore, signAccessToken } from "@dwk/indieauth";
import { createMicropub, createMicropubStore, FEDIVERSE_TARGET_UID } from "@dwk/micropub";
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as config from "../worker/config";
import type { Ctx, Env } from "../worker/env";
import worker from "../worker";
import { signConsent } from "../worker/login";
import { siteFetch } from "../worker/mounts";
import { withObjects } from "../worker/objects";
import { resetD1 } from "./reset";

function pem(label: string, der: ArrayBuffer) {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  return `-----BEGIN ${label}-----\n${b64.match(/.{1,64}/g)!.join("\n")}\n-----END ${label}-----\n`;
}

async function actorEnv(): Promise<Env> {
  const keys = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  return {
    ...withObjects(env),
    ACTIVITYPUB_PUBLISH_TOKEN: "test-publish-token",
    ACTIVITYPUB_PUBLIC_KEY_PEM: pem("PUBLIC KEY", (await crypto.subtle.exportKey("spki", keys.publicKey)) as ArrayBuffer),
    ACTIVITYPUB_PRIVATE_KEY_PEM: pem("PRIVATE KEY", (await crypto.subtle.exportKey("pkcs8", keys.privateKey)) as ArrayBuffer),
  };
}

async function bearer(scope: string) {
  const minted = await signAccessToken(env.TOKEN_SIGNING_KEY!, {
    issuer: "https://dwk.io",
    me: config.me,
    clientId: "https://quill.p3k.io/",
    scope,
    lifetimeSeconds: 3600,
  });
  await createIndieAuthStore(env).recordToken({
    jti: minted.claims.jti,
    clientId: "https://quill.p3k.io/",
    me: config.me,
    scope,
    jkt: "",
    issuedAt: minted.claims.iat,
    expiresAt: minted.claims.exp,
  });
  return minted.token;
}

/** An access token of a Mastodon app that the owner approved. */
async function appToken(apEnv: Env) {
  const send = siteFetch(apEnv);
  const redirectUri = "https://app.example/callback";
  const scope = "read write";
  const post = async (path: string, fields: Record<string, string>) => {
    const res = await send(`https://dwk.io${path}`, { method: "POST", body: new URLSearchParams(fields) });
    expect(res.status, path).toBe(200);
    return (await res.json()) as Record<string, string>;
  };
  const app = await post("/api/v1/apps", { client_name: "Test", redirect_uris: redirectUri, scopes: scope });
  const client = { client_id: app.client_id!, redirect_uri: redirectUri };
  // The approval on the login page, minus Cloudflare Access.
  const consent = await signConsent(
    apEnv, { clientId: client.client_id, redirectUri, state: "s", codeChallenge: "", scopes: scope.split(" "), resources: [] }, "mastodon",
  );
  const query = new URLSearchParams({ response_type: "code", ...client, scope, state: "s", consent });
  const back = await send(`https://dwk.io/oauth/authorize?${query}`, { redirect: "manual" });
  const code = new URL(back.headers.get("location")!).searchParams.get("code")!;
  return (await post("/oauth/token", { grant_type: "authorization_code", ...client, client_secret: app.client_secret!, code })).access_token!;
}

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
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} } as unknown as Ctx;
    const micropub = createMicropub(config.micropub(apEnv, siteFetch(apEnv)));

    const res = await micropub(
      new Request("https://dwk.io/micropub", {
        method: "POST",
        headers: { authorization: `Bearer ${await bearer("create")}` },
        body: new URLSearchParams({ h: "entry", content: "Hello, fediverse", "mp-syndicate-to": FEDIVERSE_TARGET_UID }),
      }),
      apEnv,
      ctx,
    );
    expect(res.status).toBe(201);
    await Promise.all(pending);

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
    const deleted = await micropub(
      new Request("https://dwk.io/micropub", {
        method: "POST",
        headers: { authorization: `Bearer ${await bearer("delete")}` },
        body: new URLSearchParams({ action: "delete", url: permalink }),
      }),
      apEnv,
      ctx,
    );
    expect(deleted.status).toBe(204);
    await Promise.all(pending);
    expect((await siteFetch(apEnv)(permalink)).status).toBe(410);
    const gone = await siteFetch(apEnv)(copy!, { headers: { accept: "application/activity+json" } });
    expect(gone.status).toBe(410);
    expect(await gone.json()).toMatchObject({ id: copy, type: "Tombstone", formerType: "Note" });

    const toSelf = networkFetch.mock.calls.filter(([input]) => new URL(input instanceof Request ? input.url : String(input)).origin === "https://dwk.io");
    expect(toSelf).toEqual([]);
  });

  it("lets a Mastodon app edit and delete its own post, not the copy of a site post", async () => {
    const apEnv = await actorEnv();
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} } as unknown as Ctx;
    const created = await createMicropub(config.micropub(apEnv, siteFetch(apEnv)))(
      new Request("https://dwk.io/micropub", {
        method: "POST",
        headers: { authorization: `Bearer ${await bearer("create")}` },
        body: new URLSearchParams({ h: "entry", content: "From the site", "mp-syndicate-to": FEDIVERSE_TARGET_UID }),
      }),
      apEnv,
      ctx,
    );
    expect(created.status).toBe(201);
    await Promise.all(pending);

    const authorization = `Bearer ${await appToken(apEnv)}`;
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
    const headers = { authorization: `Bearer ${await appToken(apEnv)}`, upgrade: "websocket" };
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
