// The public list of followed feeds (https://followspec.org).
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { following } from "../src/data/following";

const get = () => SELF.fetch("https://dwk.io/.well-known/following.opml", { headers: { accept: "text/x-opml" } });

/** The document's folders and feeds, in order, with their attributes unescaped. */
function read(opml: string) {
  const plain = (value: string) =>
    value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const folders: { folder?: string; feeds: Record<string, string>[] }[] = [{ feeds: [] }];
  for (const [, attributes, empty] of opml.matchAll(/<outline ([^<>]*?)(\/?)>/g)) {
    const values = Object.fromEntries([...attributes!.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key!, plain(value!)]));
    if (empty) folders.at(-1)!.feeds.push(values);
    else folders.push({ folder: values.text!, feeds: [] });
  }
  return folders;
}

describe("/.well-known/following.opml", () => {
  it("is OPML that every site can read", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/x-opml; charset=utf-8");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const opml = await res.text();
    expect(opml).toMatch(/^<\?xml version="1\.0" encoding="utf-8"\?>\n<opml version="2\.0">/);
    // Each folder that opens also closes.
    expect(opml.match(/<\/outline>/g)?.length ?? 0).toBe(following.filter(({ folder }) => folder !== undefined).length);
  });

  it("lists every folder and feed, with the attributes that OPML requires", async () => {
    expect(read(await (await get()).text())).toEqual(
      following.map(({ folder, feeds }) => ({
        ...(folder === undefined ? {} : { folder }),
        feeds: feeds.map(({ name, feed, page }) => ({ type: "rss", text: name, xmlUrl: feed, htmlUrl: page })),
      })),
    );
  });

  it("names each feed once, by a full address", () => {
    const feeds = following.flatMap((folder) => folder.feeds);
    expect(new Set(feeds.map(({ feed }) => feed)).size).toBe(feeds.length);
    for (const { name, feed, page } of feeds) {
      expect(name).not.toBe("");
      expect(new URL(feed).protocol).toMatch(/^https?:$/);
      expect(new URL(page).protocol).toBe("https:");
    }
  });
});
