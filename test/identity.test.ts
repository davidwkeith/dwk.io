// What must stay the same when dwk.io moves to the Worker that Anglesite
// configures (docs/anglesite-worker.md). Other servers keep these addresses, and
// the actor's followers are stored under its address, so a changed value here
// loses followers. This file must pass on the new Worker with no change, so it
// uses only the entry point, worker.ts: import nothing from worker/, which the
// move replaces.
import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import anglesite from "../anglesite.json";
import siteConfig from "../.site-config?raw";
import { schema } from "../src/data/schema";
import { site } from "../src/data/site";
import worker from "../worker.ts";

const actor = "https://dwk.io/users/dwk";
const ctx = { waitUntil() {}, passThroughOnException() {} };
const AS2 = "application/activity+json";

interface ActorDocument {
  summary: string;
  icon: { url: string };
  image: { url: string };
  attachment: { name: string; value: string }[];
}

let bindings: Record<string, unknown>;

function pem(label: string, der: ArrayBuffer) {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  return `-----BEGIN ${label}-----\n${b64.match(/.{1,64}/g)!.join("\n")}\n-----END ${label}-----\n`;
}

beforeAll(async () => {
  const keys = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const publicKey = pem("PUBLIC KEY", (await crypto.subtle.exportKey("spki", keys.publicKey)) as ArrayBuffer);
  const privateKey = pem("PRIVATE KEY", (await crypto.subtle.exportKey("pkcs8", keys.privateKey)) as ArrayBuffer);
  bindings = {
    ...env,
    ACTIVITYPUB_PUBLIC_KEY_PEM: publicKey,
    ACTIVITYPUB_PRIVATE_KEY_PEM: privateKey,
    // The names that Anglesite's Worker reads.
    AP_PUBLIC_KEY: publicKey,
    AP_PRIVATE_KEY: privateKey,
  };
});

const send = (url: string, init: RequestInit): Promise<Response> =>
  worker.fetch(new Request(url, init), bindings as never, ctx as never);
const get = (url: string) => send(url, { headers: { accept: AS2 }, redirect: "manual" });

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
      published: "2026-10-21T17:03:01.000Z",
    });
  });

  // The actor's document and the WebFinger answer can disagree, and other servers
  // find `@dwk@dwk.io` only through the second one.
  it("is what @dwk@dwk.io resolves to", async () => {
    const res = await get("https://dwk.io/.well-known/webfinger?resource=acct:dwk@dwk.io");
    expect(res.status).toBe(200);
    const jrd = (await res.json()) as { subject?: string; links: { rel: string; href?: string }[] };
    expect(jrd.subject).toBe("acct:dwk@dwk.io");
    expect(jrd.links.find((link) => link.rel === "self")?.href).toBe(actor);
  });

  it("finds the followers stored under its address", async () => {
    const objects = exports.ActivityPubObject;
    // Creates the object's tables.
    await (await get(`${actor}/followers`)).arrayBuffer();
    await runInDurableObject(objects.get(objects.idFromName(actor)), (_instance, state) => {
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
    const res = await send(inbox, { method: "POST", headers: { "content-type": AS2 }, body: JSON.stringify({ type: "Follow" }) });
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

  const profile = async () => (await (await get(actor)).json()) as ActorDocument;

  it("has the same handle, picture and old account in .site-config", async () => {
    expect(setting("AP_USERNAME")).toBe(site.identity.fediverse.handle);
    expect(absolute(setting("AP_ICON"))).toBe(schema.author.image);
    expect(setting("AP_ALSO_KNOWN_AS")?.split(",")).toEqual([...site.identity.fediverse.alsoKnownAs]);
    expect((await profile()).icon.url).toBe(schema.author.image);
  });

  it("has the same bio, banner and links in anglesite.json as the actor shows", async () => {
    const { bio, banner, links } = anglesite.fediverse;
    const { summary, image, attachment } = await profile();
    expect(summary).toBe(bio.split("\n\n").map((paragraph) => `<p>${paragraph}</p>`).join(""));
    expect(image.url).toBe(absolute(banner));
    expect(attachment.map(({ name, value }) => ({ name, value: /href="([^"]+)"/.exec(value)?.[1] }))).toEqual(
      links.map(({ name, value }) => ({ name, value: new URL(value).href })),
    );
  });
});
