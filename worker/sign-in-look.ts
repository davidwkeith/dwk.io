// The look of the owner's pages at /auth/login: the site's theme with the Anglesite
// icon, and no header or footer. It is the design of Anglesite's `sign-in-look.ts`
// (https://github.com/Anglesite/Anglesite/pull/2939), whose Worker this site will use.
//
// worker/login.ts and two @dwk packages make these pages, each as a plain document
// with its own strict Content-Security-Policy. This adds the head and the <main> of
// the static /auth-shell/ page to the finished response. So a package needs no theme
// option, and what a page says, posts and allows stays its own.
import type { Env } from "./env";
import { escapeHtml, isHtml, rewriter } from "./html";

export const AUTH_SHELL_PATH = "/auth-shell/";

/** What the look loads, all from this site: the stylesheets and the icon. No script. */
const LOOK_SOURCES = "style-src 'self'; img-src 'self'";
/** For an error that came as text, without a policy. */
const ERROR_POLICY = "default-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";

/** What the shell adds to a page's `<head>`, and before and after its content. */
async function readShell(env: Env, base: string) {
  const shell = await env.ASSETS.fetch(new Request(new URL(AUTH_SHELL_PATH, base)));
  const [, head, before, after] =
    /<head>([\s\S]*)<\/head>\s*<body>([\s\S]*)<div data-page(?:="")?><\/div>([\s\S]*)<\/body>/.exec(shell.ok ? await shell.text() : "") ?? [];
  return head && before && after ? { head, before, after } : undefined;
}

/** An error that answers a form as plain text, as a page for the browser that sent the form. */
async function errorPage(response: Response) {
  const message = escapeHtml(await response.text());
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("content-security-policy", ERROR_POLICY);
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign-in problem</title></head>` +
      `<body><h1>${message}</h1><p>Go back in your browser to try again.</p></body></html>`,
    { status: response.status, headers },
  );
}

/** `response` in the site's look, when it is a page. Everything else passes through. */
export async function withSiteLook(request: Request, env: Env, response: Response): Promise<Response> {
  const isFormError =
    request.method === "POST" &&
    response.status >= 400 &&
    (response.headers.get("content-type") ?? "").startsWith("text/plain") &&
    (request.headers.get("accept") ?? "").includes("text/html");
  const page = isFormError ? await errorPage(response) : response;
  const policy = page.headers.get("content-security-policy");
  if (!isHtml(page) || !policy) return page;
  // Sign-in has to work without its looks: with no shell, the page stays plain.
  const shell = await readShell(env, request.url).catch(() => undefined);
  if (!shell) return page;
  const dressed = rewriter()
    .on("head", { element: (el) => void el.append(shell.head, { html: true }) })
    .on("body", { element: (el) => void el.prepend(shell.before, { html: true }).append(shell.after, { html: true }) })
    .transform(page);
  const result = new Response(dressed.body, dressed);
  // At the end: a browser ignores a directive that the page's own policy already has.
  result.headers.set("content-security-policy", `${policy}; ${LOOK_SOURCES}`);
  result.headers.set("x-robots-tag", "noindex");
  return result;
}
