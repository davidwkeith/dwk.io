// Which Micropub posts are articles, and where the Standard.site record of each one
// is. The post's page (worker/posts.ts) and the job that writes the records
// (worker/standard-site.ts) must agree on both.
import type { PostRecord } from "@dwk/micropub";
import { standardSiteLinks } from "@dwk/standard-site/records";
import { publication } from "../src/data/standard-site";
import { escapeHtml } from "./html";

/** A post with one of these is a response to another page, also when it has a name. */
const RESPONSES = ["in-reply-to", "like-of", "repost-of", "bookmark-of", "rsvp"];

/** An article has a name. A note does not, and the record needs a title. */
export function isArticle({ properties }: PostRecord) {
  const name: unknown = properties.name?.[0];
  return typeof name === "string" && name.trim() !== "" && !RESPONSES.some((key) => properties[key]?.length);
}

/** The article's place in the publication. The address of its record comes from these two. */
export function placeOf(record: PostRecord, publishedAt: Date) {
  return { path: record.url.slice(publication.url.length), publishedAt };
}

/** The `<link>` elements that name an article's record on its page. */
export function articleLinks(record: PostRecord, publishedAt: Date) {
  return standardSiteLinks(publication, placeOf(record, publishedAt))
    .map(({ rel, href }) => `<link rel="${rel}" href="${escapeHtml(href)}">`)
    .join("");
}
