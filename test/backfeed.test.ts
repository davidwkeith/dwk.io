// Fediverse backfeed (worker/backfeed.ts): replies, likes and boosts of the
// actor's Notes show up on the posts they were syndicated from, and go away
// when withdrawn. Inbound activities are written straight into the actor's
// inbox, as its (signature-verified) inbox handler would store them.
import { createIndieAuthStore, signAccessToken } from "@dwk/indieauth";
import { createMicropub, createMicropubStore, FEDIVERSE_TARGET_UID } from "@dwk/micropub";
import { env, runInDurableObject } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { backfeedFediverse } from "../worker/backfeed";
import * as config from "../worker/config";
import type { Ctx, Env } from "../worker/env";
import { siteFetch } from "../worker/mounts";
import { resetD1 } from "./reset";

const ALICE = "https://remote.example/users/alice";
const BOB = "https://other.example/users/bob";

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
    ...env,
    ACTIVITYPUB_PUBLISH_TOKEN: "test-publish-token",
    ACTIVITYPUB_PUBLIC_KEY_PEM: pem("PUBLIC KEY", (await crypto.subtle.exportKey("spki", keys.publicKey)) as ArrayBuffer),
    ACTIVITYPUB_PRIVATE_KEY_PEM: pem("PRIVATE KEY", (await crypto.subtle.exportKey("pkcs8", keys.privateKey)) as ArrayBuffer),
  };
}

async function bearer(scope: string) {
  const minted = await signAccessToken(env.TOKEN_SIGNING_KEY!, { issuer: "https://dwk.io", me: config.me, clientId: "https://quill.p3k.io/", scope, lifetimeSeconds: 3600 });
  await createIndieAuthStore(env).recordToken({ jti: minted.claims.jti, clientId: "https://quill.p3k.io/", me: config.me, scope, jkt: "", issuedAt: minted.claims.iat, expiresAt: minted.claims.exp });
  return minted.token;
}

beforeEach(async () => {
  await resetD1();
  await createIndieAuthStore(env).init();
  await createMicropubStore(env).init();
});

it("shows fediverse replies and likes on the syndicated post, and drops withdrawn ones", async () => {
  const apEnv = await actorEnv();
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} } as unknown as Ctx;
  const res = await createMicropub(config.micropub(apEnv, siteFetch(apEnv)))(
    new Request("https://dwk.io/micropub", {
      method: "POST",
      headers: { authorization: `Bearer ${await bearer("create")}` },
      body: new URLSearchParams({ h: "entry", content: "Hello, fediverse", "mp-syndicate-to": FEDIVERSE_TARGET_UID }),
    }),
    apEnv,
    ctx,
  );
  await Promise.all(pending);
  const permalink = res.headers.get("location")!;
  const [note] = (await createMicropubStore(apEnv).getPost(permalink))!.properties.syndication as string[];

  const stub = apEnv.ACTOR.get(apEnv.ACTOR.idFromName(config.actorIri));
  await runInDurableObject(stub, (_i, state) => {
    const sql = state.storage.sql;
    sql.exec(
      `INSERT INTO actor_cache (actor, json, fetched_at) VALUES (?, ?, ?)`,
      ALICE,
      JSON.stringify({ id: ALICE, name: "Alice", url: "https://remote.example/@alice", icon: { type: "Image", url: "https://remote.example/a.png" } }),
      Date.now(),
    );
    const reply = {
      id: "https://remote.example/activities/r1",
      type: "Create",
      actor: ALICE,
      object: {
        id: "https://remote.example/notes/r1",
        type: "Note",
        attributedTo: ALICE,
        inReplyTo: note,
        url: "https://remote.example/@alice/r1",
        content: '<p>Nice post!</p><script>alert(1)</script>',
        published: "2026-12-01T00:00:00Z",
      },
    };
    const like = { id: "https://other.example/likes/1", type: "Like", actor: BOB, object: note };
    // `target` is what @dwk/activitypub's #storeInbox records: the post a reply answers or a like names.
    for (const [activity, target] of [[reply, note], [like, note]] as const) {
      sql.exec(
        `INSERT INTO inbox (id, json, received_at, type, target) VALUES (?, ?, ?, ?, ?)`,
        activity.id,
        JSON.stringify(activity),
        Date.now(),
        activity.type,
        target,
      );
    }
  });

  await backfeedFediverse(apEnv);
  let html = await (await siteFetch(apEnv)(permalink)).text();
  expect(html).toContain("Replies (1)");
  expect(html).toContain("<p>Nice post!</p>");
  expect(html).not.toContain("alert(1)");
  expect(html).toContain('href="https://remote.example/@alice"');
  expect(html).toContain('href="https://remote.example/@alice/r1"');
  expect(html).toContain("Likes (1)");

  // Bob undoes his like: the inbox row goes, and so does the mention.
  await runInDurableObject(stub, (_i, state) => void state.storage.sql.exec(`DELETE FROM inbox WHERE id = ?`, "https://other.example/likes/1"));
  await backfeedFediverse(apEnv);
  html = await (await siteFetch(apEnv)(permalink)).text();
  expect(html).toContain("Replies (1)");
  expect(html).not.toContain("Likes (");

  // Running again changes nothing.
  await backfeedFediverse(apEnv);
  expect(await (await siteFetch(apEnv)(permalink)).text()).toContain("Replies (1)");
});

it("does nothing without the actor's keys", async () => {
  await expect(backfeedFediverse({ ...env, ACTIVITYPUB_PUBLIC_KEY_PEM: undefined })).resolves.toBeUndefined();
});
