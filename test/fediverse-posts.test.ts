// The page a browser gets at the address of a post on the actor, which is the link
// that Mastodon apps give for it. Other servers keep getting the AS2 document there.
import { env as testEnv, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { noteView } from "../site-worker/fediverse-posts";
import type { Env } from "../site-worker/env";
import { siteFetch } from "../site-worker/route";

const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const AS2 = "application/activity+json";
const PUBLIC = "https://www.w3.org/ns/activitystreams#Public";
const TOKEN = "test-publish-token";

const env: Env = { ...testEnv, ACTIVITYPUB_PUBLISH_TOKEN: TOKEN, ACTIVITYPUB_PUBLIC_KEY_PEM: "test-pem", ACTIVITYPUB_PRIVATE_KEY_PEM: "test-pem" };

const send = (path: string, body: unknown) =>
  siteFetch(env)(`https://dwk.io/users/dwk/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
async function publish(input: Record<string, unknown>) {
  const res = await send("publish", { kind: "note", ...input });
  expect(res.status).toBe(201);
  return ((await res.json()) as { object: { id: string } }).object.id;
}
const open = (url: string, accept = BROWSER, method = "GET") => siteFetch(env)(url, { method, headers: { accept }, redirect: "manual" });

describe("the page of a post on the actor", () => {
  it("is what a browser gets, and the AS2 document is what a server gets", async () => {
    const id = await publish({
      content: "<p>Neighborhood rat control</p>",
      attachments: [{ type: "Image", url: "https://dwk.io/api/v1/media/files/a.jpg", mediaType: "image/jpeg", name: 'A "hawk"' }],
    });
    const page = await open(id);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(page.headers.get("vary")).toBe("accept");
    expect(page.headers.get("x-robots-tag")).toBeNull();
    const html = await page.text();
    expect(html).toContain("<title>Neighborhood rat control — ");
    expect(html).toContain('<div class="e-content p-name"><p>Neighborhood rat control</p></div>');
    expect(html).toContain('src="https://dwk.io/api/v1/media/files/a.jpg" alt="A &quot;hawk&quot;"');
    expect(html).toContain(`<link rel="canonical" href="${id}"`);
    expect(html).not.toContain('name="target"');

    for (const accept of [AS2, `${AS2}, application/ld+json, text/html;q=0.1`, "*/*"]) {
      const document = await open(id, accept);
      expect(document.headers.get("content-type")).toContain("json");
      expect(await document.json()).toMatchObject({ id, type: "Note" });
    }
    const head = await open(id, BROWSER, "HEAD");
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("sends the browser on when the post has a page of its own", async () => {
    const res = await open(await publish({ content: "x", url: "https://dwk.io/posts/x" }));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://dwk.io/posts/x");
  });

  it("shows a deleted post as gone, and an unknown one as not found", async () => {
    const id = await publish({ content: "<p>Oops, a secret</p>" });
    await send("outbox", { type: "Delete", object: id });
    const gone = await open(id);
    expect(gone.status).toBe(410);
    expect(gone.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await gone.text()).not.toContain("secret");
    expect((await open("https://dwk.io/users/dwk/outbox/none/object")).status).toBe(404);
  });

  it("does not show a post that is not for everyone", async () => {
    const statusFor = async (slug: string, to: string) => {
      const id = `https://dwk.io/users/dwk/outbox/${slug}/object`;
      const object = { id, type: "Note", content: "<p>For some</p>", to: [to] };
      expect((await send("outbox", { type: "Create", to: [to], object })).status).toBe(201);
      const res = await open(id);
      expect((await res.text()).includes("For some")).toBe(res.status === 200);
      return res.status;
    };
    expect(await statusFor("everyone", PUBLIC)).toBe(200);
    expect(await statusFor("followers", "https://dwk.io/users/dwk/followers")).toBe(404);
  });
});

describe("the permission to quote a post", () => {
  it("is open to every server, at its own address on the actor", async () => {
    const quoted = await publish({ content: "<p>Quote me</p>" });
    const approval = "https://dwk.io/users/dwk/quote_authorizations/1";
    const post = "https://other.example/posts/1";
    const objects = exports.ActivityPubObject;
    await runInDurableObject(objects.get(objects.idFromName("https://dwk.io/users/dwk")), (_instance, state) => {
      state.storage.sql.exec(
        `INSERT INTO quote (post, actor, quoted, state, approval) VALUES (?, 'https://other.example/users/a', ?, 'accepted', ?)`,
        post,
        quoted,
        approval,
      );
    });
    for (const accept of [AS2, BROWSER]) {
      const res = await open(approval, accept);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/activity+json");
      expect(await res.json()).toMatchObject({
        id: approval,
        type: "QuoteAuthorization",
        attributedTo: "https://dwk.io/users/dwk",
        interactingObject: post,
        interactionTarget: quoted,
      });
    }
    expect((await open("https://dwk.io/users/dwk/quote_authorizations/2", AS2)).status).toBe(404);
  });
});

describe("noteView", () => {
  const id = "https://dwk.io/users/dwk/outbox/1/object";

  it("keeps the text behind a content warning, also in the title and the description", () => {
    const view = noteView({ id, summary: "Spoiler", content: "<p>The butler</p>", to: [PUBLIC] });
    expect(view.title).toBe("Spoiler");
    expect(view.description).toBe("Spoiler");
    expect(view.body).toMatch(/<details><summary class="p-summary">Spoiler<\/summary>.*The butler.*<\/details>/);
  });

  it("hides only the pictures when a sensitive post has no warning", () => {
    const attachment = [{ type: "Image", url: "https://dwk.io/api/v1/media/files/a.jpg", name: "A" }];
    const view = noteView({ id, content: "<p>Look</p>", sensitive: true, attachment });
    expect(view.title).toBe("Look");
    expect(view.body).toMatch(/<p>Look<\/p><\/div><details><summary>Sensitive content<\/summary><img [^>]*><\/details>/);
  });

  it("shows the options of a poll, and the votes only when they are known", () => {
    const poll = { id, content: "<p>Tea or coffee?</p>", endTime: "2999-12-26T08:05:00Z" };
    const open = noteView({ ...poll, oneOf: [{ name: "Tea <b>", replies: { totalItems: 1 } }, { name: "Coffee", replies: { totalItems: 2 } }] });
    expect(open.body).toContain("<ul><li>Tea &lt;b&gt; (1 vote)</li><li>Coffee (2 votes)</li></ul><p>The poll ends on <time datetime=\"2999-12-26T08:05:00.000Z\">December 26, 2999, 08:05 UTC</time></p>");
    const hidden = noteView({ ...poll, anyOf: [{ name: "Tea", replies: { totalItems: null } }, { name: "Coffee" }] });
    expect(hidden.body).toContain("<ul><li>Tea</li><li>Coffee</li></ul>");
    expect(noteView({ ...poll, oneOf: [{ name: "Tea" }], endTime: "2026-10-26T08:05:00Z" }).body).toContain("<p>The poll ended on <time");
    expect(noteView({ id, content: "x" }).body).not.toContain("The poll");
  });

  it("links the post it answers, and never a script address", () => {
    const reply = noteView({ id, content: "<p>Yes &amp; no<br>ok</p>", inReplyTo: "https://social.example/1", to: [PUBLIC] });
    expect(reply.title).toBe("Yes & no ok");
    expect(reply.body).toContain('class="u-in-reply-to" href="https://social.example/1"');
    expect(noteView({ id, content: "x", inReplyTo: "javascript:alert(1)" }).body).not.toContain("javascript:");
  });

  it("names a quote by its own text, and links the quoted post on the page", () => {
    const link = '<p class="quote-inline">RE: <a href="https://social.example/1" rel="nofollow noopener">https://social.example/1</a></p>';
    const quote = noteView({ id, content: `${link}<p>So true</p>` });
    expect(quote.title).toBe("So true");
    expect(quote.description).toBe("So true");
    expect(quote.body).toContain(`${link}<p>So true</p>`);
    expect(noteView({ id, content: link }).title).toBe("Post");
  });

  it("knows an unlisted post, and links a picture from another site", () => {
    const view = noteView({ id, content: "x", to: ["https://dwk.io/users/dwk/followers"], attachment: { type: "Image", url: "https://other.example/a.png" } });
    expect(view.isListed).toBe(false);
    expect(view.body).toContain('<a href="https://other.example/a.png">Attachment</a>');
  });
});
