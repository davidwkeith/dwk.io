// The site's look for the owner's pages at /auth/login. worker/login.ts and two
// @dwk packages make these pages, each as a plain document with its own strict
// Content-Security-Policy. This adds the site's stylesheet and header to the
// finished response (from the static /auth-shell/ page), so a package needs no
// theme option, and what a page says, posts and allows stays its own.
import type { Env } from "./env";
import { isHtml, rewriter } from "./html";

export const AUTH_SHELL_PATH = "/auth-shell/";

/** What the frame loads: the site's own stylesheets and header images, no script. */
const FRAME_SOURCES = "style-src 'self'; img-src 'self'";

/** What the shell adds to a page's `<head>`, and before and after its content. */
async function readFrame(env: Env, base: string) {
  const shell = await env.ASSETS.fetch(new Request(new URL(AUTH_SHELL_PATH, base)));
  const [, head, before, after] =
    /<head>([\s\S]*)<\/head>\s*<body>([\s\S]*)<div data-page(?:="")?><\/div>([\s\S]*)<\/body>/.exec(shell.ok ? await shell.text() : "") ?? [];
  return head && before && after ? { head, before, after } : undefined;
}

/** `response` in the site's frame. Anything but a page with a policy of its own passes through. */
export async function withAuthFrame(response: Response, request: Request, env: Env): Promise<Response> {
  const policy = response.headers.get("content-security-policy");
  if (!isHtml(response) || !policy) return response;
  // Sign-in has to work without its looks: with no shell, the page stays plain.
  const frame = await readFrame(env, request.url).catch(() => undefined);
  if (!frame) return response;
  const framed = rewriter()
    .on("head", { element: (el) => void el.append(frame.head, { html: true }) })
    .on("body", { element: (el) => void el.prepend(frame.before, { html: true }).append(frame.after, { html: true }) })
    .transform(response);
  const page = new Response(framed.body, framed);
  // At the end: a browser ignores a directive that the page's own policy already has.
  page.headers.set("content-security-policy", `${policy}; ${FRAME_SOURCES}`);
  page.headers.set("x-robots-tag", "noindex");
  return page;
}
