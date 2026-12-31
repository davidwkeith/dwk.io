// HTML helpers for the pages the Worker renders or rewrites (received
// webmentions, Micropub posts).

// Minimal shape of the Workers HTMLRewriter; the Workers runtime globals
// aren't loaded into this (Astro, DOM-lib) TypeScript project.
export interface RewriterElement {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): RewriterElement;
  removeAttribute(name: string): RewriterElement;
  setInnerContent(content: string, options?: { html: boolean }): RewriterElement;
  append(content: string, options?: { html: boolean }): RewriterElement;
  prepend(content: string, options?: { html: boolean }): RewriterElement;
  before(content: string, options?: { html: boolean }): RewriterElement;
  remove(): RewriterElement;
}
interface Rewriter {
  on(selector: string, handlers: { element(element: RewriterElement): void | Promise<void> }): Rewriter;
  transform(response: Response): Response;
}
declare const HTMLRewriter: { new (): Rewriter };

export function rewriter(): Rewriter {
  return new HTMLRewriter();
}

export function isHtml(response: Response) {
  return (response.headers.get("content-type") ?? "").startsWith("text/html");
}

export function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** After the end of one of these, the next text is a new line on the page. */
const BLOCK_END = /<(?:br|hr)\b[^>]*>|<\/(?:address|article|aside|blockquote|dd|div|dl|dt|figcaption|figure|h[1-6]|li|ol|p|pre|section|table|td|th|tr|ul)>/gi;

/** The text of a post's HTML, on one line. It is plain text: escape it before it goes into a page. */
export function textOf(html: string) {
  return html
    .replace(/<!--[^]*?-->/g, "")
    .replace(BLOCK_END, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi, (entity, decimal?: string, hex?: string, name?: string) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? entity;
      const code = decimal ? parseInt(decimal, 10) : parseInt(hex!, 16);
      // Not a character: too large, or half of a pair.
      return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? entity : String.fromCodePoint(code);
    })
    .replace(/\s+/g, " ")
    .trim();
}

/** `value` when it is an absolute http(s) URL, else undefined: never emit a `javascript:` href. */
export function httpUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** Matches the date format of the static pages (`ProjectLayout.astro`). */
export function formatDate(date: Date) {
  return date.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}

export function timeTag(date: Date, className = "dt-published") {
  return `<time class="${className}" datetime="${date.toISOString()}">${formatDate(date)}</time>`;
}
