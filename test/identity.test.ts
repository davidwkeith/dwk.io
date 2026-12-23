// What must stay the same when dwk.io moves to the Worker that Anglesite
// configures (docs/anglesite-worker.md). Other servers keep these addresses, and
// the actor's followers are stored under its address, so a changed value here
// loses followers. The tests drive the Worker's own entry point: they must also
// pass, with no change but the names of the secrets, on the new Worker.
import { env, runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import anglesite from "../anglesite.json";
import siteConfig from "../.site-config?raw";
import { schema } from "../src/data/schema";
import { site } from "../src/data/site";
import worker from "../worker.ts";
import { activitypub } from "../worker/config";
import type { Ctx, Env } from "../worker/env";
import { withObjects } from "../worker/objects";

const actor = "https://dwk.io/users/dwk";
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as Ctx;
const AS2 = "application/activity+json";

let bindings: Env;

beforeAll(async () => {
  const keys = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const spki = (await crypto.subtle.exportKey("spki", keys.publicKey)) as ArrayBuffer;
  const b64 = btoa(String.fromCharCode(...new Uint8Array(spki)));
  bindings = { ...env, ACTIVITYPUB_PUBLIC_KEY_PEM: `-----BEGIN PUBLIC KEY-----\n${b64.match(/.{1,64}/g)!.join("\n")}\n-----END PUBLIC KEY-----\n` };
});

const get = (url: string) => worker.fetch(new Request(url, { headers: { accept: AS2 }, redirect: "manual" }), bindings, ctx);
const deliver = (url: string) =>
  worker.fetch(new Request(url, { method: "POST", headers: { "content-type": AS2 }, body: JSON.stringify({ type: "Follow" }) }), bindings, ctx);

describe("the fediverse actor", () => {
  it("keeps its address, its key's address, its inboxes and its handle", async () => {
    const res = await get(actor);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id: actor,
      preferredUsername: "dwk",
      inbox: `${actor}/inbox`,
      outbox: `${actor}/outbox`,
      followers: `${actor}/followers`,
      following: `${actor}/following`,
      publicKey: { id: `${actor}#main-key`, owner: actor },
      endpoints: { sharedInbox: "https://dwk.io/inbox" },
      alsoKnownAs: ["https://xn--4t8h.dwk.io/users/dwk"],
    });
  });

  it("finds the followers stored under its address", async () => {
    const { ACTOR } = withObjects(bindings);
    // Creates the object's tables.
    await (await get(`${actor}/followers`)).arrayBuffer();
    await runInDurableObject(ACTOR.get(ACTOR.idFromName(actor)), (_instance, state) => {
      const now = Date.now();
      state.storage.sql.exec(
        "INSERT INTO followers (actor, inbox, added_at, accepted_at) VALUES (?, ?, ?, ?)",
        "https://social.example/users/alice", "https://social.example/users/alice/inbox", now, now,
      );
    });
    const followers = (await (await get(`${actor}/followers`)).json()) as { totalItems: number };
    expect(followers.totalItems).toBe(1);
  });

  // Servers that know the actor keep using the shared inbox they saved. A Worker
  // with another use for /inbox would drop their posts, replies and follows.
  it.each([`${actor}/inbox`, "https://dwk.io/inbox"])("takes deliveries at %s, and refuses an unsigned one", async (inbox) => {
    const res = await deliver(inbox);
    await res.arrayBuffer();
    expect(res.status).toBe(401);
  });
});

describe("the site's address", () => {
  it("sends www.dwk.io to dwk.io, so there is one actor and not two", async () => {
    const res = await get("https://www.dwk.io/users/dwk");
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(actor);
  });
});

describe("the profile for Anglesite's Worker", () => {
  const setting = (key: string) => siteConfig.split("\n").find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1);
  const absolute = (path: string | undefined) => new URL(path ?? "", site.url).href;

  it("has the same handle, picture and old account in .site-config", () => {
    expect(setting("AP_USERNAME")).toBe(site.identity.fediverse.handle);
    expect(absolute(setting("AP_ICON"))).toBe(schema.author.image);
    expect(setting("AP_ALSO_KNOWN_AS")?.split(",")).toEqual([...site.identity.fediverse.alsoKnownAs]);
  });

  it("has the same bio, banner and links in anglesite.json", () => {
    const { bio, banner, links } = anglesite.fediverse;
    expect(bio.split("\n\n").map((paragraph) => `<p>${paragraph}</p>`).join("")).toBe(site.identity.fediverse.bio);
    expect(absolute(banner)).toBe(site.identity.fediverse.header);
    expect(links).toEqual(activitypub(bindings).actor.fields);
  });
});
