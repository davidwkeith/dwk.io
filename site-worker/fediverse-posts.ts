// Pages for the posts of the ActivityPub actor. A post from a Mastodon app has only
// its address in the outbox (`/users/dwk/outbox/<id>/object`), which serves the AS2
// document. The apps give that address as the post's link, so a browser that opens it
// gets a page here, in the static `/post-shell/` as a Micropub post does.
import { wantsActivityJson } from "@dwk/activitypub";
import { schema } from "../src/data/schema";
import { site } from "../src/data/site";
import type { Ctx, Env } from "./env";
import { escapeHtml, formatDate, httpUrl, timeTag } from "./html";
import { fillShell, SHELL_PATH } from "./posts";

type Handler = (request: Request, env: Env, ctx: Ctx) => Promise<Response>;

const PUBLIC = "https://www.w3.org/ns/activitystreams#Public";
const OBJECT_PATH = new RegExp(`^/users/${site.identity.fediverse.handle}/outbox/[^/]+/object$`);

/** The fields of an AS2 post that the page shows. */
export interface Note {
  readonly id: string;
  readonly name?: unknown;
  readonly summary?: unknown;
  readonly sensitive?: unknown;
  readonly content?: unknown;
  readonly published?: unknown;
  readonly updated?: unknown;
  readonly to?: unknown;
  readonly inReplyTo?: unknown;
  readonly attachment?: unknown;
  /** The options of a poll (`Question`): one choice, or more than one. */
  readonly oneOf?: unknown;
  readonly anyOf?: unknown;
  readonly endTime?: unknown;
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);
const string = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

function date(value: unknown) {
  const parsed = new Date(string(value) ?? NaN);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

/** The text of a post's HTML, on one line, for the title and the description. */
function textOf(html: string) {
  return html
    .replace(/<br\s*\/?>|<\/p>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

// `@dwk/activitypub` starts a quote with the link to the quoted post, for apps that do not show quotes.
const QUOTE_LINK = /^<p class="quote-inline">[^]*?<\/p>/;

const cut = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

function attachmentHtml(value: unknown) {
  const { url, name, mediaType, type, width, height } = (value ?? {}) as Record<string, unknown>;
  const src = httpUrl(url);
  if (!src) return "";
  const alt = escapeHtml(string(name) ?? "");
  const isImage = type === "Image" || (typeof mediaType === "string" && mediaType.startsWith("image/"));
  // The CSP only loads images from this origin; link the rest.
  if (!isImage || new URL(src).origin !== site.url) return `<p><a href="${escapeHtml(src)}">${alt || "Attachment"}</a></p>`;
  const size = Number.isInteger(width) && Number.isInteger(height) ? ` width="${width}" height="${height}"` : "";
  return `<img class="u-photo" src="${escapeHtml(src)}" alt="${alt}"${size}>`;
}

/** With the time, because a poll can end minutes after its post. The Worker's clock is UTC. */
function pollEnd(end: Date) {
  const iso = end.toISOString();
  return `<p>The poll ${end.getTime() <= Date.now() ? "ended" : "ends"} on <time datetime="${iso}">${formatDate(end)}, ${iso.slice(11, 16)} UTC</time></p>`;
}

/** The options of a poll, with their votes when the poll does not hide them, and its end. */
function pollHtml({ oneOf, anyOf, endTime }: Note) {
  const options = list(anyOf ?? oneOf).map((option) => {
    const { name, replies } = (option ?? {}) as { name?: unknown; replies?: { totalItems?: unknown } | null };
    const votes = replies?.totalItems;
    const count = typeof votes === "number" ? ` (${votes} ${votes === 1 ? "vote" : "votes"})` : "";
    return `<li>${escapeHtml(string(name) ?? "")}${count}</li>`;
  });
  if (options.length === 0) return "";
  const end = date(endTime);
  return `<ul>${options.join("")}</ul>${end ? pollEnd(end) : ""}`;
}

export function noteView(note: Note) {
  // The owner's own HTML; the CSP still keeps any script in it from running.
  const content = string(note.content) ?? "";
  const name = string(note.name);
  const warning = string(note.summary);
  const published = date(note.published);
  // A content warning also stands in for the text in the title and in link previews.
  const text = warning ?? textOf(content.replace(QUOTE_LINK, ""));
  const replyTo = httpUrl(note.inReplyTo);
  // Without a warning, `sensitive` is about the pictures alone, as Mastodon shows it.
  const attachments = list(note.attachment).map(attachmentHtml).join("");
  const main =
    `<div class="e-content${name ? "" : " p-name"}">${content}</div>` +
    pollHtml(note) +
    (attachments && note.sensitive === true && !warning ? `<details><summary>Sensitive content</summary>${attachments}</details>` : attachments);
  const body =
    `<article class="h-entry">` +
    (name ? `<h2 class="p-name">${escapeHtml(name)}</h2>` : "") +
    (replyTo ? `<p>In reply to <a class="u-in-reply-to" href="${escapeHtml(replyTo)}">${escapeHtml(replyTo)}</a></p>` : "") +
    (warning ? `<details><summary class="p-summary">${escapeHtml(warning)}</summary>${main}</details>` : main) +
    `<ul class="post-metadata"><li><a class="u-url u-uid" href="${escapeHtml(note.id)}">${published ? timeTag(published) : "Link to this post"}</a></li>` +
    `<li>by <a class="p-author h-card" href="${escapeHtml(schema.author.url)}">${escapeHtml(schema.author.name)}</a></li></ul>` +
    `</article>`;
  return {
    title: name ?? (cut(text, 60) || "Post"),
    description: cut(text, 200) || `A post by ${schema.author.name}.`,
    body,
    published,
    updated: date(note.updated) ?? published,
    // Unlisted posts name the public in `cc` only.
    isListed: list(note.to).includes(PUBLIC),
  };
}

async function notePage(note: Note, env: Env): Promise<Response> {
  const view = noteView(note);
  const page = fillShell(await env.ASSETS.fetch(new Request(new URL(SHELL_PATH, site.url))), {
    url: note.id,
    title: view.title,
    description: view.description,
    body: view.body,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "SocialMediaPosting",
      headline: view.title,
      ...(view.published ? { datePublished: view.published.toISOString() } : {}),
      ...(view.updated ? { dateModified: view.updated.toISOString() } : {}),
      author: schema.author,
      url: note.id,
    },
    isEntry: true,
    takesMentions: false,
  });
  const res = new Response(page.body, page);
  res.headers.set("link", `<${note.id}>; rel="alternate"; type="application/activity+json"`);
  if (!view.isListed) res.headers.set("x-robots-tag", "noindex");
  return res;
}

/** Whether a browser asks. A client that accepts anything, or names an AS2 type, keeps the AS2 document. */
function wantsPage(request: Request) {
  const accept = request.headers.get("accept");
  return !!accept && accept.toLowerCase().includes("text/html") && !wantsActivityJson(accept);
}

/** Answer a browser that opens one of the actor's posts with a page; leave all else to the actor. */
export function withPostPages(actor: Handler): Handler {
  return async (request, env, ctx) => {
    const isRead = request.method === "GET" || request.method === "HEAD";
    if (!isRead || !OBJECT_PATH.test(new URL(request.url).pathname) || !wantsPage(request)) return actor(request, env, ctx);

    // The actor hides the posts that are not for everyone, applies edits, and redirects
    // a browser to the page of a post that has one (a syndicated Micropub post).
    const answer = await actor(new Request(request.url, { headers: request.headers }), env, ctx);
    let page: Response;
    if (answer.status === 200) {
      page = await notePage((await answer.json()) as Note, env);
    } else if (answer.status === 404 || answer.status === 410) {
      const notFound = await env.ASSETS.fetch(new Request(new URL("/404-not-found/", site.url)));
      page = new Response(notFound.body, { status: answer.status, headers: notFound.headers });
    } else {
      return answer;
    }
    page.headers.set("content-type", "text/html; charset=utf-8");
    page.headers.set("vary", "accept");
    return request.method === "HEAD" ? new Response(null, page) : page;
  };
}
