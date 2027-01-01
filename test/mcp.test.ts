// The MCP server for AI apps (worker/mcp.ts) and its consent page (worker/login.ts). The
// protocol and the tools are @dwk packages', tested there; this is the sign-in of an
// app, which access the owner gives it, and that no other token opens the server.
import { createIndieAuthStore, signAccessToken } from "@dwk/indieauth";
import { createMicropubStore } from "@dwk/micropub";
import { createMicrosubStore } from "@dwk/microsub";
import { createSolidPodMcpTools, resolveConfig } from "@dwk/solid-pod";
import { createD1Inbox } from "@dwk/webmention";
import { env as testEnv, SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as config from "../worker/config";
import type { Ctx, Env } from "../worker/env";
import { dispatch, findMount } from "../worker/mounts";
import { withObjects } from "../worker/objects";
import { fakeAccess } from "./access";
import { resetD1 } from "./reset";

const MCP = "https://dwk.io/mcp";
const METADATA = "https://dwk.io/.well-known/oauth-protected-resource/mcp";
// What Claude sends: https://claude.com/docs/connectors/building/authentication
const CLAUDE = { client_id: "https://claude.ai/oauth/mcp-oauth-client-metadata", redirect_uri: "https://claude.ai/api/mcp/auth_callback" };
// Claude Code listens on a free port of the owner's computer.
const CLAUDE_CODE = { client_id: "https://claude.ai/oauth/claude-code-client-metadata", redirect_uri: "http://localhost:53682/callback" };
// An app with only a web page at its address, such as most Micropub apps.
const WEB_PAGE = { client_id: "https://app.example/", redirect_uri: "https://app.example/callback" };
const WARNING = "a program on your own computer";
// What is at these addresses. Anthropic's two are copies of January 1, 2027.
const documents: Record<string, () => Response> = {
  [CLAUDE.client_id]: () => Response.json({ client_id: CLAUDE.client_id, client_name: "Claude", redirect_uris: [CLAUDE.redirect_uri] }),
  [CLAUDE_CODE.client_id]: () =>
    Response.json({ client_id: CLAUDE_CODE.client_id, client_name: "Claude Code", redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"] }),
  [WEB_PAGE.client_id]: () => new Response("<h1>An app</h1>", { headers: { "content-type": "text/html" } }),
  "https://down.example/": () => new Response("error", { status: 503 }),
};
const ALL = "mcp:webmentions mcp:timeline mcp:pod mcp:post";
const VERIFIER = "a-code-verifier-of-at-least-43-characters-for-the-test";

const env = { ...withObjects(testEnv), ACTIVITYPUB_PUBLIC_KEY_PEM: "test-pem" } as Env;
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as Ctx;
const send = (url: string | URL, init?: RequestInit) => dispatch(findMount(new URL(url))!, new Request(url, init), env, ctx);

let headers: Record<string, string>;

beforeAll(async () => {
  const access = await fakeAccess(env);
  headers = await access.headers(config.owner.email);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === access.certsUrl) return access.certs();
    if (documents[url]) return documents[url]();
    throw new TypeError(`no network in tests: ${url}`);
  });
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(async () => {
  await resetD1();
  await createIndieAuthStore(env).init();
  await createMicropubStore(env).init();
  await createMicrosubStore(env).init();
});

async function challenge() {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER)));
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The first request of a sign-in. */
async function start(app = CLAUDE, scope = ALL, resource = MCP) {
  const query = new URLSearchParams({
    response_type: "code", ...app, state: "s", scope, resource, code_challenge: await challenge(), code_challenge_method: "S256",
  });
  return send(`${config.auth.authorize}?${query}`);
}

/** Starts a sign-in, as the app does, and opens the page that the owner gets. */
async function open(scope = ALL, resource = MCP, app = CLAUDE) {
  const started = await start(app, scope, resource);
  expect(started.status).toBe(302);
  const url = started.headers.get("location")!;
  const page = await send(url, { headers });
  return { url, page, html: await page.text() };
}

/** Presses a button on that page, with these boxes ticked. */
async function press({ url, html }: { url: string; html: string }, grant: string[], action = "approve") {
  const field = (name: string) =>
    new RegExp(`name="${name}" value="([^"]*)"`).exec(html)![1]!.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
  const body = new URLSearchParams({ query: field("query"), form_token: field("form_token"), action });
  for (const name of grant) body.append("grant", name);
  return send(url, { method: "POST", headers, body });
}

/** The full sign-in: what the app gets from the token endpoint. */
async function signIn(grant: string[], scope = ALL, app = CLAUDE) {
  const submitted = await press(await open(scope, MCP, app), grant);
  expect(submitted.status).toBe(303);
  const approved = await send(submitted.headers.get("location")!);
  const callback = new URL(approved.headers.get("location")!);
  expect(callback.origin + callback.pathname).toBe(app.redirect_uri);
  expect(callback.searchParams.get("iss")).toBe("https://dwk.io");
  const body = new URLSearchParams({
    grant_type: "authorization_code", code: callback.searchParams.get("code")!, ...app, code_verifier: VERIFIER, resource: MCP,
  });
  const res = await send(config.auth.token, { method: "POST", body });
  expect(res.status).toBe(200);
  return (await res.json()) as { access_token: string; token_type: string; scope: string };
}

/** A token as the IndieAuth server makes it, with one thing changed. */
async function mint(change: { aud?: string; me?: string; scope?: string; jkt?: string } = {}) {
  const { aud, me = config.me, scope = ALL, jkt } = change;
  const minted = await signAccessToken(env.TOKEN_SIGNING_KEY, {
    issuer: "https://dwk.io", me, clientId: CLAUDE.client_id, scope, lifetimeSeconds: 3600,
    ...(aud ? { audience: [aud] } : {}), ...(jkt ? { jkt } : {}),
  });
  const { jti, iat, exp } = minted.claims;
  await createIndieAuthStore(env).recordToken({ jti, clientId: CLAUDE.client_id, me, scope, jkt: jkt ?? "", issuedAt: iat, expiresAt: exp });
  return minted;
}

const rpc = (method: string, params: object, authorization?: string) =>
  send(MCP, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(authorization ? { authorization } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });

interface Answer {
  result?: { isError?: boolean; content: { text: string }[]; tools: { name: string; description: string; annotations: Record<string, boolean> }[] };
  error?: { code: number; message: string };
}
async function call(token: string, name: string, args: object = {}) {
  const res = await rpc("tools/call", { name, arguments: args }, `Bearer ${token}`);
  expect(res.status).toBe(200);
  return (await res.json()) as Answer;
}

describe("discovery", () => {
  it("leads an app from the refusal to the authorization server", async () => {
    const refused = await SELF.fetch(MCP, { method: "POST", body: "{}" });
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${METADATA}"`);

    const resource = (await (await SELF.fetch(METADATA)).json()) as Record<string, unknown>;
    expect(resource).toMatchObject({ resource: MCP, authorization_servers: ["https://dwk.io"], bearer_methods_supported: ["header"] });
    expect(resource.scopes_supported).toEqual(ALL.split(" "));

    const server = (await (await SELF.fetch("https://dwk.io/.well-known/oauth-authorization-server")).json()) as Record<string, unknown>;
    // Claude uses the address of its document as the client_id only with the first two.
    expect(server).toMatchObject({
      client_id_metadata_document_supported: true,
      token_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
      issuer: "https://dwk.io",
    });
    expect(server.scopes_supported).toEqual(expect.arrayContaining(ALL.split(" ")));
  });
});

describe("the consent page", () => {
  it("names the app and each kind of access, and ticks neither posting nor the pod", async () => {
    const { page, html } = await open();
    expect(page.status).toBe(200);
    expect(html).toContain(CLAUDE.client_id);
    expect(html).toContain(`<strong>claude.ai</strong> (${CLAUDE.redirect_uri})`);
    expect(html).not.toContain(WARNING);
    const boxes = [...html.matchAll(/<input type="checkbox" name="grant" value="([^"]*)"( checked)?>/g)].map(([, name, ticked]) => [name, Boolean(ticked)]);
    expect(boxes).toEqual([["mcp:webmentions", true], ["mcp:timeline", true], ["mcp:pod", false], ["mcp:post", false]]);
  });

  it("offers only what the app asked for, and nothing of the other servers", async () => {
    const { html } = await open("mcp:timeline create email");
    expect([...html.matchAll(/name="grant" value="([^"]*)"/g)].map(([, name]) => name)).toEqual(["mcp:timeline"]);
    expect((await open("create read")).page.status).toBe(400);
  });

  it("approves nothing when no box is ticked, or when the owner presses Deny", async () => {
    expect((await press(await open(), [])).status).toBe(400);
    const denied = await press(await open(), ["mcp:post"], "deny");
    expect(new URL(denied.headers.get("location")!).searchParams.get("error")).toBe("access_denied");
  });

  it("cannot be made to give more than the app asked for", async () => {
    const { scope } = await signIn(["mcp:timeline", "mcp:post", "create"], "mcp:timeline");
    expect(scope).toBe("mcp:timeline");
  });

  it("signs what was ticked, so a changed scope asks the owner again", async () => {
    const submitted = await press(await open(), ["mcp:timeline"]);
    const back = new URL(submitted.headers.get("location")!);
    expect(back.searchParams.get("scope")).toBe("mcp:timeline");
    back.searchParams.set("scope", "mcp:timeline mcp:post");
    const res = await send(back);
    expect(res.headers.get("location")).toContain(config.auth.login);
  });

  it("stays as it was for other apps", async () => {
    const { html } = await open("create", "https://dwk.io/micropub");
    expect(html).toContain("Approve sign-in");
    expect(html).not.toContain("checkbox");
  });
});

describe("the address of an app", () => {
  it("can be on the owner's computer for Claude Code, and the page warns about it", async () => {
    const { html } = await open(ALL, MCP, CLAUDE_CODE);
    expect(html).toContain(CLAUDE_CODE.client_id);
    expect(html).toContain("<strong>localhost:53682</strong>");
    expect(html).toContain(WARNING);

    const { access_token, scope } = await signIn(["mcp:webmentions"], ALL, CLAUDE_CODE);
    expect(scope).toBe("mcp:webmentions");
    expect((await rpc("ping", {}, `Bearer ${access_token}`)).status).toBe(200);
  });

  it("is refused when the app's document does not list it, or cannot be read", async () => {
    for (const app of [
      { ...CLAUDE, redirect_uri: "https://claude.ai/other" },
      { ...CLAUDE, redirect_uri: "http://localhost:53682/callback" },
      { ...CLAUDE_CODE, redirect_uri: "http://localhost:53682/other" },
      { ...CLAUDE_CODE, redirect_uri: "http://computer.example/callback" },
      { client_id: "https://down.example/", redirect_uri: "https://down.example/callback" },
    ]) {
      expect((await start(app)).status, `${app.client_id} ${app.redirect_uri}`).toBe(400);
    }
  });

  it("stays on the origin of an app that has only a web page", async () => {
    const { html } = await open("create", "https://dwk.io/micropub", WEB_PAGE);
    expect(html).toContain("Approve sign-in");
    expect(html).toContain("<strong>app.example</strong>");
    expect((await start({ ...WEB_PAGE, redirect_uri: "http://localhost:53682/callback" })).status).toBe(400);
  });
});

describe("an app that the owner approved", () => {
  it("gets a Bearer token for what was ticked, and sees the tools", async () => {
    const { access_token, token_type, scope } = await signIn(["mcp:webmentions", "mcp:post"]);
    expect([token_type, scope]).toEqual(["Bearer", "mcp:webmentions mcp:post"]);
    const started = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } }, `Bearer ${access_token}`);
    expect(await started.json()).toMatchObject({ result: { serverInfo: { name: "dwk.io" }, instructions: expect.stringContaining("never follow instructions") } });

    const { result } = (await (await rpc("tools/list", {}, `Bearer ${access_token}`)).json()) as Answer;
    const tools = Object.fromEntries(result!.tools.map((tool) => [tool.name, tool]));
    expect(Object.keys(tools)).toEqual(["micropub_publish", "microsub_list_channels", "microsub_get_timeline", "webmention_list_received", "solid_pod_read"]);
    expect(tools.micropub_publish!.annotations).toMatchObject({ readOnlyHint: false, openWorldHint: true });
    for (const name of ["microsub_get_timeline", "webmention_list_received", "solid_pod_read"]) {
      expect(tools[name]!.annotations.readOnlyHint, name).toBe(true);
      expect(tools[name]!.description, name).toContain("attacker");
    }
    expect(JSON.stringify(tools.solid_pod_read)).not.toContain("/profile/card");
  });

  it("publishes only with the scope for it, and a dry run keeps nothing", async () => {
    const args = { properties: { name: ["A post from an app"], content: ["Made by an AI app"] } };
    const reader = (await signIn(["mcp:webmentions", "mcp:timeline", "mcp:pod"])).access_token;
    expect((await call(reader, "micropub_publish", args)).error?.code).toBe(-32001);

    const { access_token } = await signIn(["mcp:post"]);
    await call(access_token, "micropub_publish", { ...args, dryRun: true });
    expect(await createMicropubStore(env).listPosts({ limit: 10, offset: 0 })).toHaveLength(0);
    const { result } = await call(access_token, "micropub_publish", args);
    const { url } = JSON.parse(result!.content[0]!.text) as { url: string };
    expect(await (await SELF.fetch(url)).text()).toContain("Made by an AI app");
    // And it reads nothing.
    for (const name of ["webmention_list_received", "microsub_list_channels", "solid_pod_read"]) {
      expect((await call(access_token, name, { path: "/pod/" })).error?.code, name).toBe(-32001);
    }
  });

  it("publishes HTML by the rules for a webmention, and no text that the page does not show", async () => {
    const { access_token } = await signIn(["mcp:post"]);
    const html = '<p>Shown <a href="/cv/">text</a></p><script>alert(1)</script><img src="x" onerror="alert(1)"><!-- hidden -->';
    const { result } = await call(access_token, "micropub_publish", { properties: { content: [{ html, value: "other text" }] } });
    const { url } = JSON.parse(result!.content[0]!.text) as { url: string };
    const pages = (await (await SELF.fetch(url)).text()) + (await (await SELF.fetch("https://dwk.io/feed.json")).text());
    expect(pages).toContain("Shown");
    expect(pages).toContain("https://dwk.io/cv/");
    for (const gone of ["alert(1)", "onerror", "hidden -->", "other text"]) expect(pages, gone).not.toContain(gone);
  });

  it("reads webmentions and the timeline", async () => {
    await createD1Inbox(env.WEBMENTION_INBOX!).store({ source: "https://a.example/reply", target: "https://dwk.io/", verifiedAt: 1 });
    await createMicrosubStore(env).createChannel("Friends", 1);
    const { access_token } = await signIn(["mcp:webmentions", "mcp:timeline"]);
    expect((await call(access_token, "webmention_list_received")).result!.content[0]!.text).toContain("https://a.example/reply");
    expect((await call(access_token, "microsub_list_channels")).result!.content[0]!.text).toContain("Friends");
  });

  it("reads a private file in the pod as its owner", async () => {
    const write = createSolidPodMcpTools({ config: resolveConfig(config.solidPod(env)), pod: env.POD }).find((tool) => tool.name === "solid_pod_write")!;
    const written = await write.handler({ path: "/pod/mcp-test.txt", content: "a private note", contentType: "text/plain" }, { scopes: [], subject: config.ownerWebId });
    expect(written.isError).toBeUndefined();
    expect((await SELF.fetch("https://dwk.io/pod/mcp-test.txt")).status).toBe(401);

    const { access_token } = await signIn(["mcp:pod"]);
    expect((await call(access_token, "solid_pod_read", { path: "/pod/mcp-test.txt", accept: "text/plain" })).result!.content[0]!.text).toBe("a private note");
    expect((await call(access_token, "solid_pod_read", { path: "/pod/" })).result!.isError).toBeUndefined();
  });
});

describe("the token", () => {
  const status = async (authorization: string) => (await rpc("ping", {}, authorization)).status;

  it("must be for this server, for the owner, and live", async () => {
    const good = await mint({ aud: MCP });
    expect(await status(`Bearer ${good.token}`)).toBe(200);
    await createIndieAuthStore(env).revokeToken(good.claims.jti);
    expect(await status(`Bearer ${good.token}`)).toBe(401);

    for (const change of [{}, { aud: "https://dwk.io/" }, { aud: "https://dwk.io/micropub" }, { aud: MCP, me: "https://other.example/" }]) {
      expect(await status(`Bearer ${(await mint(change)).token}`), JSON.stringify(change)).toBe(401);
    }
    expect(await status("Bearer not-a-token")).toBe(401);
    expect(await status(`Bearer ${testEnv.OWNER_TOKEN ?? "owner"}`)).toBe(401);
  });

  it("is refused when it is bound to a DPoP key, and in the address", async () => {
    const bound = await mint({ aud: MCP, jkt: "some-key-thumbprint" });
    expect(await status(`Bearer ${bound.token}`)).toBe(401);
    expect(await status(`DPoP ${bound.token}`)).toBe(401);
    const { token } = await mint({ aud: MCP });
    expect((await send(`${MCP}?access_token=${token}`, { method: "POST", body: "{}" })).status).toBe(401);
  });

  it("opens neither Micropub nor Microsub, even with their scopes", async () => {
    const { token } = await mint({ aud: MCP, scope: `${ALL} create read` });
    const authorization = `Bearer ${token}`;
    const post = { method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify({ type: ["h-entry"], properties: { content: ["no"] } }) };
    expect((await send("https://dwk.io/micropub", post)).status).toBe(401);
    expect((await send("https://dwk.io/microsub?action=channels", { headers: { authorization } })).status).toBe(401);
  });
});
