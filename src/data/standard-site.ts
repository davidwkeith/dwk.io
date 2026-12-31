import type { Publication } from "@dwk/standard-site/records";
import { site } from "./site";

/**
 * The site as a Standard.site publication (https://standard.site): Bluesky shows a link to an
 * article with this name. The records are in the Bluesky account of the site; worker/standard-site.ts
 * writes them. Both the build (HeadLink.astro) and the Worker use this file.
 */
export const publication: Publication = {
  did: site.identity.atprotoDid,
  // Never change it: another key is another publication. Subscribers stay with the old one, and each
  // article gets a second record. Anglesite must use this key too when it writes the records.
  rkey: "3n5ku2ismousm",
  url: site.url,
  name: site.title,
  description: site.description,
};

/**
 * A project page's place in the publication. Its record's key comes from these two, so a new file
 * name or a new `date` in the frontmatter gives the page another record. Anglesite takes the same
 * two values from the same file.
 */
export function projectPlace(id: string, date: Date) {
  return { path: new URL(`/${id}/`, site.url).pathname, publishedAt: date };
}
