// The articles as Standard.site records (worker/standard-site.ts). The package has
// its own tests; these are for what the site decides: which posts are articles,
// who the owner is, and what the pages say.
import { createMicropubStore } from "@dwk/micropub";
import { documentRkey } from "@dwk/standard-site/records";
import { env, SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { site } from "../src/data/site";
import { publication } from "../src/data/standard-site";
import * as config from "../worker/config";
import type { Ctx, Env } from "../worker/env";
import { dispatch, findMount } from "../worker/mounts";
import { articles, postArticles, projectArticles, publishArticles, standardSite } from "../worker/standard-site";
import { fakeAccess } from "./access";
import { resetD1 } from "./reset";

const PUBLICATION = `at://${site.identity.atprotoDid}/site.standard.publication/`;
const PAGE = "https://dwk.io/auth/login?flow=standard-site";
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as Ctx;
const send = (url: string, init?: RequestInit) => dispatch(findMount(new URL(url))!, new Request(url, init), env as Env, ctx);

const store = () => createMicropubStore(env);
async function post(slug: string, properties: Record<string, unknown[]>) {
  await store().insertPost({ url: `https://dwk.io/posts/${slug}`, type: "h-entry", properties, now: 1_760_000_000 });
}
const paths = async () => (await postArticles(env as Env)).map((a) => a.path).sort();

beforeEach(async () => {
  await resetD1();
  await store().init();
});

/** Each page's date is the one in its frontmatter. The keys come from Anglesite's code for the same rule. */
const PROJECTS = {
  "/anglesite/": ["2026-05-11T00:00:00.000Z", "3mljxqry2utc2"],
  "/crontab-clock/": ["2021-10-27T04:49:24.215Z", "3ijdtcqz3myuk"],
  "/fractionformatter/": ["2020-05-07T04:49:24.215Z", "3h72yhgzlvvjg"],
  "/majordomo/": ["2026-04-06T00:00:00.000Z", "3mirxgktsr4gk"],
  "/noodle/": ["2026-02-04T00:00:00.000Z", "3mdykyfq2yvbj"],
  "/pulletsforever/": ["2002-12-23T04:49:24.215Z", "2xmhzxveu3m5c"],
  "/specification-literacy/": ["2026-05-11T00:00:00.000Z", "3mljxqry25q6l"],
} as const;

describe("which posts are articles", () => {
  it("is a public post with a name", async () => {
    await post("article", {
      name: ["An article"],
      content: [{ html: "<p>One <em>two</em></p>" }],
      published: ["2026-12-01T10:00:00-08:00"],
      category: ["web"],
    });
    await post("note", { content: ["A note"] });
    await post("empty-name", { name: [" "], content: ["A note"] });
    expect(await postArticles(env as Env)).toEqual([
      {
        path: "/posts/article",
        title: "An article",
        publishedAt: new Date("2026-12-01T18:00:00Z"),
        updatedAt: new Date(1_760_000_000_000),
        description: "One two",
        tags: ["web"],
        textContent: "One two",
      },
    ]);
  });

  it("has the text of its HTML, with the words apart and the entities decoded", async () => {
    await post("article", {
      name: ["An article"],
      content: [{ html: "<h2>One</h2><ul><li>Two &amp; three</li><li>it&#x2019;s &#8220;four&#8221;</li></ul><!-- <b>not</b> this --><p>&amp;lt; five<br>six &#xD800;</p>" }],
    });
    const [article] = await postArticles(env as Env);
    expect(article!.textContent).toBe("One Two & three it\u2019s \u201cfour\u201d &lt; five six &#xD800;");
    expect(article!.description).toBe(article!.textContent);
  });

  it("stays in the list when a property has no value", async () => {
    await post("article", { name: ["An article"], category: ["web", null], photo: [null] });
    await post("other", { name: ["Other"] });
    expect(await paths()).toEqual(["/posts/article", "/posts/other"]);
    expect((await SELF.fetch("https://dwk.io/posts/article")).status).toBe(200);
  });

  it("is never a post that is not for everyone", async () => {
    const name = ["Secret"];
    await post("draft", { name, "post-status": ["draft"] });
    await post("private", { name, visibility: ["private"] });
    await post("contacts", { name, visibility: ["contacts"] });
    await post("unlisted", { name, visibility: ["unlisted"] });
    await post("unknown", { name, visibility: ["friends"] });
    await post("both", { name, visibility: ["public", "private"] });
    await post("deleted", { name });
    await store().setDeleted("https://dwk.io/posts/deleted", true, 1_760_000_100);
    await post("public", { name, visibility: ["public"] });
    expect(await paths()).toEqual(["/posts/public"]);
  });

  it("is never a response to another page", async () => {
    for (const key of ["in-reply-to", "like-of", "repost-of", "bookmark-of"]) {
      await post(key, { name: ["Named"], [key]: ["https://alice.example/"] });
    }
    expect(await paths()).toEqual([]);
  });
});

describe("the pages", () => {
  const links = async (path: string) => {
    const html = await (await SELF.fetch(`https://dwk.io${path}`)).text();
    return [...html.matchAll(/<link rel="(site\.standard\.\w+)" href="([^"]+)"/g)].map(([, rel, href]) => ({ rel, href }));
  };

  it("name the publication on the home page, and nothing on other pages", async () => {
    expect(await links("/")).toEqual([{ rel: "site.standard.publication", href: expect.stringContaining(PUBLICATION) }]);
    expect(await links("/cv/")).toEqual([]);
    expect(await links("/posts/")).toEqual([]);
  });

  it("name the record of an article, but not of a note or an unlisted post", async () => {
    await post("article", { name: ["An article"], content: ["Text"] });
    await post("note", { content: ["A note"] });
    await post("unlisted", { name: ["Unlisted"], visibility: ["unlisted"] });
    const [document, publication] = await links("/posts/article");
    expect(document).toEqual({ rel: "site.standard.document", href: expect.stringMatching(/^at:\/\/did:plc:\w+\/site\.standard\.document\/\w{13}$/) });
    expect(publication!.rel).toBe("site.standard.publication");
    expect(await links("/posts/note")).toEqual([]);
    expect(await links("/posts/unlisted")).toEqual([]);
  });

  it("agree with the verification address", async () => {
    const response = await SELF.fetch("https://dwk.io/.well-known/site.standard.publication");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe((await links("/"))[0]!.href);
  });
});

describe("the owner's page", () => {
  let access: Awaited<ReturnType<typeof fakeAccess>>;
  beforeAll(async () => {
    access = await fakeAccess(env as Env);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === access.certsUrl) return access.certs();
      throw new TypeError(`no network in tests: ${url}`);
    });
  });
  afterAll(() => vi.unstubAllGlobals());

  it("is behind Cloudflare Access, for the owner only", async () => {
    expect((await send("https://dwk.io/standard-site")).headers.get("location")).toBe(PAGE);
    expect((await send(PAGE)).status).toBe(403);
    expect((await send(PAGE, { method: "POST" })).status).toBe(403);
    expect((await send(PAGE, { headers: await access.headers("mallory@example.com") })).status).toBe(403);
    const page = await send(PAGE, { headers: await access.headers(config.owner.email) });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("No account is connected");
  });

  it("leaves the client key of the site alone on every other host", async () => {
    const METADATA = "/standard-site/client-metadata.json";
    const keyOf = async () => JSON.stringify(await (await send(`https://dwk.io${METADATA}`)).json());
    const before = await keyOf();
    // A Preview has the same database, and can have another secret.
    const preview = { ...env, TOKEN_SIGNING_KEY: "another-secret-of-a-preview-0123456789" } as unknown as Env;
    const PREVIEW = "https://branch-dwk.example.workers.dev";
    const headers = await access.headers(config.owner.email);
    for (const path of [METADATA, "/standard-site/callback", "/auth/login?flow=standard-site"]) {
      const url = new URL(path, PREVIEW);
      expect((await dispatch(findMount(url)!, new Request(url, { headers }), preview, ctx)).status).toBe(404);
    }
    const wellKnown = new URL("/.well-known/site.standard.publication", PREVIEW);
    expect((await dispatch(findMount(wellKnown)!, new Request(wellKnown), preview, ctx)).status).toBe(200);
    expect(await keyOf()).toBe(before);
  });

  it("leaves the other sign-ins on the same path alone", () => {
    expect(findMount(new URL("https://dwk.io/auth/login"))?.name).toBe("login");
    expect(findMount(new URL("https://dwk.io/auth/login?flow=mastodon"))?.name).toBe("login");
    expect(findMount(new URL("https://dwk.io/auth/login?flow=interaction"))?.name).toContain("remote interaction");
  });
});

describe("the project pages", () => {
  it("are all articles, with a fixed address and date", async () => {
    const projects = await projectArticles(env as Env);
    // These records are in the account. If a key changes, the page gets another record, and the
    // links to the old one stop. Anglesite must make the same keys (docs/anglesite-worker.md).
    expect(Object.fromEntries(projects.map((p) => [p.path, [p.publishedAt, documentRkey(publication, p)]]))).toEqual(PROJECTS);
    for (const project of projects) {
      expect(project.title).toBeTruthy();
      expect(project.description).toBeTruthy();
      expect(project.textContent!.length).toBeGreaterThan(20);
      expect(project.textContent).not.toMatch(/<|&\w+;/);
    }
  });

  it("name their own record, at their canonical address", async () => {
    for (const [path, [, rkey]] of Object.entries(PROJECTS)) {
      const html = await (await SELF.fetch(`https://dwk.io${path}`)).text();
      expect(html).toContain(`<link rel="canonical" href="https://dwk.io${path}">`);
      expect(html).toContain(`<link rel="site.standard.document" href="at://${site.identity.atprotoDid}/site.standard.document/${rkey}">`);
      expect(html.match(/rel="site\.standard\./g)).toHaveLength(2);
    }
  });

  it("keep their records when the list cannot be read", async () => {
    const ASSETS = { fetch: async () => new Response("Not found", { status: 404 }) };
    await expect(publishArticles({ ...env, ASSETS } as unknown as Env)).rejects.toThrow("projects.json: 404");
  });

  it("have a list that is only for the Worker", async () => {
    expect((await SELF.fetch("https://dwk.io/standard-site/projects.json")).status).toBe(404);
  });
});

describe("the job", () => {
  it("gets the project pages and the posts, because it deletes the record of all else", async () => {
    await post("article", { name: ["An article"] });
    await post("note", { content: ["A note"] });
    expect((await articles(env as Env)).map((a) => a.path)).toEqual([...Object.keys(PROJECTS), "/posts/article"]);
  });

  it("does nothing before the owner connects the account", async () => {
    await post("article", { name: ["An article"] });
    const fetch = vi.fn();
    expect(await publishArticles(env as Env, { fetch })).toMatchObject({ status: "not_connected", written: 0 });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("has an icon that fits", async () => {
    const icon = await standardSite(env as Env).icon!.load();
    expect(icon.length).toBeGreaterThan(1000);
    expect(icon.length).toBeLessThan(1_000_000);
    // PNG, 512 × 512.
    expect([...icon.slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
    expect([...icon.slice(16, 24)]).toEqual([0, 0, 2, 0, 0, 0, 2, 0]);
  });
});
