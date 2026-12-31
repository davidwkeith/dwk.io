// The site's articles as Standard.site records in the owner's Bluesky account
// (https://standard.site), so that Bluesky shows a better card for their links.
// @dwk/standard-site writes them; this file gives it the articles (the project
// pages and the posts with a name), and says who the owner is. The cron compares
// the records with them, so an edit, a deletion or a post that became private
// reaches the account within 15 minutes, if few articles changed.
import { syncStandardSite, type StandardDocument, type StandardSiteConfig } from "@dwk/standard-site";
import { publication } from "../src/data/standard-site";
import { site } from "../src/data/site";
import { isArticle, placeOf } from "./articles";
import * as config from "./config";
import type { Env } from "./env";
import { isSignedIn, notAuthorized } from "./login";
import { allListedPosts, viewOf } from "./posts";

/** Where the package's own endpoints are: its OAuth client metadata and callback. */
export const BASE_PATH = "/standard-site";
/** The `flow` of the login path that shows the owner's page. */
export const FLOW = "standard-site";

/** The project pages, from the build (src/pages/standard-site/projects.json.ts). */
export async function projectArticles(env: Env): Promise<StandardDocument[]> {
  const response = await env.ASSETS.fetch(new Request(`${site.url}${BASE_PATH}/projects.json`));
  // Do not go on without them: the job would delete their records.
  if (!response.ok) throw new Error(`projects.json: ${response.status}`);
  return (await response.json()) as StandardDocument[];
}

/**
 * Every post that is an article for everyone. The records are public, so only posts
 * that are in the site's own lists are here: no draft, private, contacts-only or
 * unlisted one.
 */
export async function postArticles(env: Env): Promise<StandardDocument[]> {
  return (await allListedPosts(env)).filter(isArticle).map((record) => {
    const view = viewOf(record);
    return {
      ...placeOf(record, view.published),
      title: view.title,
      updatedAt: view.updated,
      description: view.summary,
      tags: view.categories,
      textContent: view.text,
    };
  });
}

export function standardSite(env: Env): StandardSiteConfig {
  return {
    publication,
    clientName: site.title,
    basePath: BASE_PATH,
    // Cloudflare Access guards only the login path, so the owner's page is there.
    ownerUrl: `${config.auth.login}?flow=${FLOW}`,
    authenticateOwner: async (request) => (await isSignedIn(request, env, config.owner)) || notAuthorized(),
    icon: {
      // Change the key when the picture changes: the next run then uploads it.
      key: "icon-512",
      mimeType: "image/png",
      async load() {
        const response = await env.ASSETS.fetch(new Request(`${site.url}/icon-512.png`));
        if (!response.ok) throw new Error(`icon-512.png: ${response.status}`);
        return new Uint8Array(await response.arrayBuffer());
      },
    },
    // A change costs two D1 queries, and the cron's jobs share one invocation's limit.
    maxWritesPerRun: 3,
    logger: config.logger,
  };
}

/** Everything that has a record. The job deletes the record of an article that is not here. */
export async function articles(env: Env): Promise<StandardDocument[]> {
  return [...(await projectArticles(env)), ...(await postArticles(env))];
}

/** One run. Does nothing until the owner connects the account. */
export async function publishArticles(env: Env, options: Pick<StandardSiteConfig, "fetch"> = {}) {
  // If the pages or the posts cannot be read, this throws and no record changes.
  return syncStandardSite({ ...standardSite(env), ...options }, env, await articles(env));
}
