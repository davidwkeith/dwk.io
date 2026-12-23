// The owner's fediverse identity: `@dwk@dwk.io` is the self-hosted actor, set
// up as the target of a Mastodon `Move` from the old instance account.
import { env as testEnv, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { buildActorDocument, createActivityPub, deriveIris } from "@dwk/activitypub";
import { activitypub } from "../worker/config";
import type { Env } from "../worker/env";
import { withObjects } from "../worker/objects";

const actor = "https://dwk.io/users/dwk";

describe("webfinger", () => {
  it.each(["acct:dwk@dwk.io", actor, "https://dwk.io", "https://dwk.io/"])("resolves %s to the self-hosted actor", async (resource) => {
    const res = await SELF.fetch(`https://dwk.io/.well-known/webfinger?resource=${encodeURIComponent(resource)}`);
    expect(res.status).toBe(200);
    const jrd = (await res.json()) as { subject: string; links: { rel: string; href?: string }[] };
    expect(jrd.subject).toBe("acct:dwk@dwk.io");
    expect(jrd.links.find((l) => l.rel === "self")?.href).toBe(actor);
  });
});

describe("actor", () => {
  it("names the Mastodon account it migrates from in alsoKnownAs", () => {
    const config = activitypub({ ACTIVITYPUB_PUBLIC_KEY_PEM: "test-pem" } as Env);
    expect(config.actor.username).toBe("dwk");
    expect(config.actor.alsoKnownAs).toEqual(["https://xn--4t8h.dwk.io/users/dwk"]);
  });

  it("carries a header image that the site serves to other origins", async () => {
    const config = activitypub({ ACTIVITYPUB_PUBLIC_KEY_PEM: "test-pem" } as Env);
    const doc = buildActorDocument(deriveIris(config.baseUrl, "dwk"), config.actor, "test-pem");
    const url = "https://dwk.io/img/fediverse-header.webp";
    expect(doc.image).toEqual({ type: "Image", url });
    const res = await SELF.fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    await res.arrayBuffer();
  });

  it("lists the old account's profile fields as rel=me links, and the site links back to the actor's url", async () => {
    const config = activitypub({ ACTIVITYPUB_PUBLIC_KEY_PEM: "test-pem" } as Env);
    const doc = buildActorDocument(deriveIris(config.baseUrl, "dwk"), config.actor, "test-pem");
    const invisible = (text: string) => `<span class="invisible">${text}</span>`;
    // The text content is the whole href: Mastodon verifies no field where they differ.
    const field = (name: string, href: string, label: string) => ({
      type: "PropertyValue",
      name,
      value: `<a href="${href}" rel="me nofollow noopener" target="_blank">${invisible("https://")}${label}${href.endsWith("/") ? invisible("/") : ""}</a>`,
    });
    expect(doc.attachment).toEqual([
      field("Me", "https://dwk.io/", "dwk.io"),
      field("Blog", "https://pulletsforever.com/", "pulletsforever.com"),
      field("Gravatar", "https://gravatar.com/pleasantlyd3d4dc66b9", "gravatar.com/pleasantlyd3d4dc66b9"),
      field("Keybase", "https://keybase.io/dwkeith", "keybase.io/dwkeith"),
    ]);
    // Mastodon marks a field verified when the page has a rel="me" link whose href
    // equals the actor's url, trailing slash included.
    expect(config.actor.url).toBe("https://dwk.io/");
    const home = await (await SELF.fetch("https://dwk.io/")).text();
    expect(home).toMatch(/<a rel="[^"]*\bme\b[^"]*"[^>]*href="https:\/\/dwk\.io\/"/);
  });
});

describe("integrity proofs (FEP-8b32)", () => {
  async function keys() {
    const rsa = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const spki = (await crypto.subtle.exportKey("spki", rsa.publicKey)) as ArrayBuffer;
    const pem = `-----BEGIN PUBLIC KEY-----\n${btoa(String.fromCharCode(...new Uint8Array(spki))).match(/.{1,64}/g)!.join("\n")}\n-----END PUBLIC KEY-----\n`;
    const ed = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    return { pem, jwk: JSON.stringify(await crypto.subtle.exportKey("jwk", ed.privateKey)) };
  }
  const actorDoc = async (env: Env) => {
    const res = await createActivityPub(activitypub(env))(new Request(actor, { headers: { accept: "application/activity+json" } }), env, {} as never);
    return (await res.json()) as { assertionMethod?: unknown };
  };

  it("publishes the actor's Ed25519 Multikey when ACTIVITYPUB_INTEGRITY_KEY is set", async () => {
    const { pem, jwk } = await keys();
    const env = { ...withObjects(testEnv), ACTIVITYPUB_PUBLIC_KEY_PEM: pem, ACTIVITYPUB_INTEGRITY_KEY: jwk } as Env;
    expect(activitypub(env).integrityKey).toMatchObject({ kty: "OKP", crv: "Ed25519" });
    expect(JSON.stringify((await actorDoc(env)).assertionMethod)).toContain(`${actor}#ed25519-key`);
  });

  it("leaves deliveries with only the HTTP signature when it isn't", async () => {
    const { pem } = await keys();
    const env = { ...withObjects(testEnv), ACTIVITYPUB_PUBLIC_KEY_PEM: pem } as Env;
    expect(activitypub(env).integrityKey).toBeUndefined();
    expect((await actorDoc(env)).assertionMethod).toBeUndefined();
  });
});
