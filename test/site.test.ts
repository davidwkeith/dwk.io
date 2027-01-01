// The site as the Worker serves it: `dist/` plus Micropub posts and received
// webmentions from local D1.
import { createMicropubStore } from "@dwk/micropub";
import { createD1Inbox } from "@dwk/webmention";
import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { site } from "../src/data/site";
import { resetD1 } from "./reset";

const NOW = 1_760_000_000;

async function post(slug: string, properties: Record<string, unknown[]>) {
  await createMicropubStore(env).insertPost({ url: `https://dwk.io/posts/${slug}`, type: "h-entry", properties, now: NOW });
}

const get = (path: string) => SELF.fetch(`https://dwk.io${path}`, { redirect: "manual" });

beforeEach(async () => {
  await resetD1();
  await createMicropubStore(env).init();
  await post("hello", {
    name: ["Hello IndieWeb"],
    content: [{ html: "<p>First post.</p>" }],
    category: ["indieweb"],
    published: ["2026-10-20T10:00:00Z"],
    syndication: ["https://bsky.app/profile/dwk.io/post/abc"],
  });
  await post("note", { content: ['A note "><script>alert(1)</script>'], "in-reply-to": ["https://example.com/post"], published: ["2026-10-21T10:00:00Z"] });
  await post("draft", { name: ["Draft"], content: ["x"], "post-status": ["draft"] });
  await post("private", { name: ["Private"], content: ["x"], visibility: ["private"] });
  await post("contacts", { name: ["Contacts"], content: ["x"], visibility: ["contacts"] });
  await post("unlisted", { name: ["Unlisted"], content: ["x"], visibility: ["unlisted"] });
});

describe("posts", () => {
  it("canonicalizes the index to a trailing slash and permalinks to none", async () => {
    expect((await get("/posts")).headers.get("location")).toBe("https://dwk.io/posts/");
    expect((await get("/posts/hello/")).headers.get("location")).toBe("https://dwk.io/posts/hello");
  });

  it("lists public posts newest first as an h-feed, leaving out drafts, private, contacts-only, and unlisted ones", async () => {
    const res = await get("/posts/");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<div class="h-feed">');
    expect(html.indexOf("/posts/note")).toBeLessThan(html.indexOf("/posts/hello"));
    for (const slug of ["draft", "private", "contacts", "unlisted"]) expect(html).not.toContain(`/posts/${slug}`);
    // The index takes no webmentions.
    expect(html).not.toContain("data-webmentions");
    // Each entry carries its content, for readers following the h-feed: a
    // named post keeps its name apart, a note's content is its name.
    expect(html).toContain('<h3 class="p-name"><a href="https://dwk.io/posts/hello">Hello IndieWeb</a></h3><div class="e-content"><p>First post.</p></div>');
    expect(html).toContain('<div class="e-content p-name"><p>A note &quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;</p></div>');
    expect(html).toContain('<a class="u-url u-uid" href="https://dwk.io/posts/note">');
    // It's a WebSub topic, so it names its hub.
    expect(res.headers.get("link")).toBe('<https://dwk.io/websub>; rel="hub", <https://dwk.io/posts/>; rel="self"');
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  });

  it("renders a permalink as an h-entry with its head filled in", async () => {
    const res = await get("/posts/hello");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await res.text();
    expect(html).toContain("<title>Hello IndieWeb — DWK's Cyber Home</title>");
    expect(html).toContain('<link rel="canonical" href="https://dwk.io/posts/hello">');
    expect(html).toContain('<meta property="og:type" content="article">');
    expect(html).toContain('"@type":"BlogPosting"');
    expect(html).toContain('<article class="h-entry"><h2 class="p-name">Hello IndieWeb</h2>');
    expect(html).toContain('<span class="p-category">indieweb</span>');
    // Other sites are labelled by host.
    expect(html).toContain('class="u-syndication" rel="syndication" href="https://bsky.app/profile/dwk.io/post/abc">bsky.app</a>');
    expect(html).toContain('data-webmentions="https://dwk.io/posts/hello"');
    expect(html).toContain('<input type="hidden" name="target" value="https://dwk.io/posts/hello">');
  });

  it("escapes a note's text, in the body and in the head's attributes, and links its reply context", async () => {
    const html = await (await get("/posts/note")).text();
    expect(html).toContain("A note &quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
    // The title lands in quoted attributes too (og:title etc.); `"` must not close them.
    expect(html).not.toContain('"><script>');
    expect(html).toContain('<a class="u-in-reply-to" href="https://example.com/post">');
  });

  it("serves unlisted posts at their permalink but never drafts, private, contacts-only, or unknown posts", async () => {
    expect((await get("/posts/unlisted")).status).toBe(200);
    for (const path of ["/posts/draft", "/posts/private", "/posts/contacts", "/posts/missing"]) expect((await get(path)).status).toBe(404);
  });

  it("hides a post if any of its values hides it, as after an update that adds one", async () => {
    await post("published", { content: ["x"], "post-status": ["published"], visibility: ["public"] });
    await post("now-draft", { content: ["x"], "post-status": ["published", "draft"] });
    await post("now-contacts", { content: ["x"], visibility: ["public", "contacts"] });
    expect((await get("/posts/published")).status).toBe(200);
    const list = await (await get("/posts/")).text();
    for (const slug of ["now-draft", "now-contacts"]) {
      expect((await get(`/posts/${slug}`)).status).toBe(404);
      expect(list).not.toContain(`/posts/${slug}`);
    }
  });

  it("hides a post whose visibility it doesn't know", async () => {
    await post("circle", { name: ["Circle"], content: ["x"], visibility: ["circle"] });
    expect((await get("/posts/circle")).status).toBe(404);
    expect(await (await get("/posts/")).text()).not.toContain("/posts/circle");
  });

  it("keeps the shell from being a page of its own", async () => {
    for (const path of ["/post-shell", "/post-shell/"]) expect((await get(path)).status).toBe(404);
  });
});

describe("feeds", () => {
  it("merges public posts into the JSON Feed by date", async () => {
    const feed = (await (await get("/feed.json")).json()) as { items: { url: string; title?: string; date_published: string }[]; hubs: unknown };
    const urls = feed.items.map((i) => i.url);
    expect(urls.slice(0, 2)).toEqual(["https://dwk.io/posts/note", "https://dwk.io/posts/hello"]);
    expect(urls).toContain("https://dwk.io/anglesite/");
    expect(urls.some((u) => /draft|private|contacts|unlisted/.test(u))).toBe(false);
    // A note has no title; the projects keep theirs.
    expect(feed.items[0].title).toBeUndefined();
    const dates = feed.items.map((i) => i.date_published);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(feed.hubs).toEqual([{ type: "WebSub", url: "https://dwk.io/websub" }]);
  });

  it("names the home page with its trailing slash, but never changes the Atom feed's id", async () => {
    // Every page and feed names the site by one address, as programs that compare
    // them as text (Mastodon's rel="me" check, microformats parsers) need.
    for (const path of ["/", "/cv/", "/anglesite/", "/posts/", "/posts/hello"]) {
      const html = await (await get(path)).text();
      expect(html, path).toContain('href="https://dwk.io/"');
      expect(html, path).not.toContain('href="https://dwk.io"');
    }
    const json = (await (await get("/feed.json")).json()) as { home_page_url: string; author: { url: string } };
    expect(json.home_page_url).toBe("https://dwk.io/");
    expect(json.author.url).toBe("https://dwk.io/");
    const xml = await (await get("/feed.xml")).text();
    expect(xml).toContain('<link href="https://dwk.io/" rel="alternate" type="text/html"/>');
    expect(xml).toContain("<uri>https://dwk.io/</uri>");
    expect(xml).toContain("<id>https://dwk.io</id>");
  });

  it("links the home page to the Gravatar profile with rel=me", async () => {
    // A Mastodon profile page links to its fields this way, and Gravatar's Mastodon
    // connection relies on the account linking back.
    expect(await (await get("/")).text()).toContain(`<link rel="me" href="${site.identity.fediverse.gravatar}">`);
  });

  it("serves the JSON Feed as application/feed+json and HTML with its charset", async () => {
    expect((await get("/feed.json")).headers.get("content-type")).toBe("application/feed+json; charset=utf-8");
    for (const path of ["/", "/anglesite/", "/posts/hello"]) {
      expect((await get(path)).headers.get("content-type"), path).toBe("text/html; charset=utf-8");
    }
  });

  it("adds public posts to the Atom feed as entries", async () => {
    const xml = await (await get("/feed.xml")).text();
    expect(xml).toContain("<entry><title>Hello IndieWeb</title>");
    expect(xml).toContain("<id>https://dwk.io/posts/hello</id>");
    expect(xml).toContain('<category term="indieweb"/>');
    for (const slug of ["draft", "private", "contacts", "unlisted"]) expect(xml).not.toContain(`/posts/${slug}`);
    expect(xml.trimEnd().endsWith("</feed>")).toBe(true);
  });
});

describe("webmentions", () => {
  it("shows a page's verified mentions, whichever trailing-slash form they target", async () => {
    const inbox = createD1Inbox(env.WEBMENTION_INBOX!);
    await inbox.store({ source: "https://alice.example/reply", target: "https://dwk.io/anglesite/", verifiedAt: Date.now(), interactionType: "reply", author: { name: "Alice" }, content: "<p>Nice work!</p>" });
    await inbox.store({ source: "https://bob.example/like", target: "https://dwk.io/anglesite", verifiedAt: Date.now(), interactionType: "like", author: { name: "Bob" } });
    const html = await (await get("/anglesite/")).text();
    expect(html).toContain("Replies (1)");
    expect(html).toContain("<p>Nice work!</p>");
    expect(html).toContain("Likes (1)");
  });

  it("cleans a reply's stored content again, for rows from an older version", async () => {
    const inbox = createD1Inbox(env.WEBMENTION_INBOX!);
    const content = '<p onclick="x()">Nice <b>work</b></p><script>alert(1)</script><a href="https://alice.example/more">more</a>';
    await inbox.store({ source: "https://alice.example/old", target: "https://dwk.io/anglesite/", verifiedAt: Date.now(), interactionType: "reply", author: { name: "Alice" }, content });
    const html = await (await get("/anglesite/")).text();
    expect(html).toContain('<div class="e-content p-name"><p>Nice <b>work</b></p><a href="https://alice.example/more" rel="ugc nofollow">more</a></div>');
    expect(html).not.toContain("alert(1)");
  });

  it("says so when a page has none", async () => {
    expect(await (await get("/anglesite/")).text()).toContain('<div data-webmentions="https://dwk.io/anglesite/"><p>No responses yet.</p></div>');
  });
});

describe("sitemap and llms.txt", () => {
  it("lists the posts' sitemap in the index", async () => {
    const index = await (await get("/sitemap-index.xml")).text();
    expect(index).toContain("<loc>https://dwk.io/sitemap-0.xml</loc>");
    expect(index).toContain("<loc>https://dwk.io/sitemap-posts.xml</loc>");
  });

  it("redirects /sitemap.xml to the index", async () => {
    const res = await get("/sitemap.xml");
    expect(res.status).toBe(301);
    expect(new URL(res.headers.get("location")!, "https://dwk.io").pathname).toBe("/sitemap-index.xml");
  });

  it("maps the posts index and every listed post, with lastmod", async () => {
    const res = await get("/sitemap-posts.xml");
    expect(res.headers.get("content-type")).toBe("application/xml; charset=utf-8");
    const xml = await res.text();
    expect(xml).toContain("<loc>https://dwk.io/posts/</loc>");
    expect(xml).toContain("<url><loc>https://dwk.io/posts/hello</loc><lastmod>2025-10-09T08:53:20.000Z</lastmod></url>");
    expect(xml).toContain("<loc>https://dwk.io/posts/note</loc>");
    for (const slug of ["draft", "private", "contacts", "unlisted"]) expect(xml).not.toContain(`/posts/${slug}`);
  });

  it("is still a valid sitemap when the posts can't be read", async () => {
    await resetD1();
    const xml = await (await get("/sitemap-posts.xml")).text();
    expect(xml).toMatch(/^<\?xml[^>]*><urlset [^>]*><url><loc>https:\/\/dwk\.io\/posts\/<\/loc><\/url><\/urlset>$/);
  });

  it("adds a Posts section to llms.txt, ahead of Optional", async () => {
    const text = await (await get("/llms.txt")).text();
    expect(text).toContain("- [Hello IndieWeb](https://dwk.io/posts/hello): First post.");
    expect(text).toContain("All posts: https://dwk.io/posts/");
    expect(text.indexOf("## Projects")).toBeLessThan(text.indexOf("## Posts"));
    expect(text.indexOf("## Posts")).toBeLessThan(text.indexOf("## Optional"));
    for (const slug of ["draft", "private", "contacts", "unlisted"]) expect(text).not.toContain(`/posts/${slug}`);
  });

  it("leaves llms.txt as built when the posts can't be read", async () => {
    await resetD1();
    expect(await (await get("/llms.txt")).text()).not.toContain("## Posts");
  });
});

describe("cross-origin embedding", () => {
  it("lets other sites show the profile photo and images, but not embed pages", async () => {
    for (const path of ["/icon-512.png", "/img/memoji.png"]) {
      expect((await get(path)).headers.get("cross-origin-resource-policy"), path).toBe("cross-origin");
    }
    expect((await get("/")).headers.get("cross-origin-resource-policy")).toBe("same-origin");
  });
});

describe("link cards", () => {
  const meta = (html: string, name: string) => html.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`))?.[1];

  it("shows a project's own picture, in the size that the page declares", async () => {
    const html = await (await get("/anglesite/")).text();
    const image = meta(html, "og:image")!;
    expect(image).toBe("https://dwk.io/img/cards/anglesite.png");
    expect(meta(html, "twitter:image")).toBe(image);
    expect(meta(html, "og:image:alt")).toMatch(/^Anglesite logo/);
    expect(meta(html, "twitter:card")).toBe("summary_large_image");

    const res = await get(new URL(image).pathname);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    // Width and height are at bytes 16 and 20 of a PNG file.
    const png = new DataView(await res.arrayBuffer());
    expect([png.getUint32(16), png.getUint32(20)].map(String)).toEqual([meta(html, "og:image:width"), meta(html, "og:image:height")]);
  });

  it("shows the portrait on the other pages", async () => {
    // A project without a picture, the home page, and a post.
    for (const path of ["/specification-literacy/", "/", "/posts/hello"]) {
      const html = await (await get(path)).text();
      expect(meta(html, "og:image"), path).toBe("https://dwk.io/img/memoji.png");
      expect(meta(html, "twitter:card"), path).toBe("summary");
    }
  });
});

describe("authorship", () => {
  it("names the author visibly on h-feeds and h-entries, with nothing hidden", async () => {
    for (const path of ["/", "/anglesite/", "/posts/", "/posts/hello"]) {
      const html = await (await get(path)).text();
      expect(html, path).toMatch(/class="p-author h-card" href="https:\/\/dwk\.io\/"/);
      expect(html, path).not.toMatch(/<[^>]*class="[^"]*(p-author|u-url)[^"]*"[^>]*\shidden/);
    }
  });

  it("gives the representative h-card a visible photo and note", async () => {
    const html = await (await get("/")).text();
    expect(html).toContain('<img class="u-photo" src="/icon-512.png"');
    expect(html).toMatch(/<span class="p-note"[^>]*>Software Engineer &amp; Educator — Specification Literacy<\/span>/);
  });
});
