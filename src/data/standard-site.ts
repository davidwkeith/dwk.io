import type { Publication } from "@dwk/standard-site/records";
import { site } from "./site";

/**
 * The site as a Standard.site publication (https://standard.site): Bluesky shows a link to an
 * article with this name. The records are in the Bluesky account of the site; worker/standard-site.ts
 * writes them. Both the build (HeadLink.astro) and the Worker use this file.
 */
export const publication: Publication = {
  did: site.identity.atprotoDid,
  // Never change it: another key is another publication, and subscribers stay with the old one.
  rkey: "3n5ku2ismousm",
  url: site.url,
  name: site.title,
  description: site.description,
};
