// The pod's second door, for Finder: /dav shows the files of /pod, and only an app
// password from /dav-credentials opens it.
import { createSolidPodWebdav, createSolidPodWebdavCredentials } from "@dwk/solid-pod";
import { env as testEnv, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { solidPod } from "../worker/config";
import type { Ctx, Env } from "../worker/env";
import { siteFetch } from "../worker/mounts";
import { withObjects } from "../worker/objects";

const TOKEN = "test-owner-token";
const env = { ...withObjects(testEnv), OWNER_TOKEN: TOKEN } as Env;
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as Ctx;
const owner = { authorization: `Bearer ${TOKEN}` };
const text = { "content-type": "text/plain" };

type HeaderMap = Record<string, string>;
type Scope = { modes: ("read" | "write")[]; pathPrefix?: string };

async function send(method: string, path: string, headers: HeaderMap = {}, body?: string) {
  const res = await siteFetch(env)(`https://dwk.io${path}`, { method, headers, ...(body === undefined ? {} : { body }) });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

const newPassword = (scope: Scope) => JSON.stringify({ label: "Finder", scope });
const basic = ({ username, secret }: { username: string; secret: string }) => ({ authorization: `Basic ${btoa(`${username}:${secret}`)}` });

/** Make an app password, as the owner does. */
async function appPassword(scope: Scope = { modes: ["read", "write"] }) {
  const made = await send("POST", "/dav-credentials", { ...owner, "content-type": "application/json" }, newPassword(scope));
  expect(made.status).toBe(201);
  const credential = JSON.parse(made.body) as { username: string; secret: string; credentialId: string };
  return { ...credential, finder: basic(credential) };
}

/** A name that no other test uses. */
const newName = () => `${crypto.randomUUID()}.txt`;

describe("/dav shows the files of /pod", () => {
  it("has a file that was written at /pod", async () => {
    const { finder } = await appPassword();
    const name = newName();
    expect((await send("PUT", `/pod/${name}`, { ...owner, ...text }, "from the pod")).status).toBe(201);
    expect((await send("GET", `/dav/${name}`, finder)).body).toBe("from the pod");
    const list = await send("PROPFIND", "/dav/", { ...finder, depth: "1" });
    expect(list.status).toBe(207);
    expect(list.body).toContain(`<D:href>/dav/${name}</D:href>`);
    expect(list.body).not.toContain("/pod/");
  });

  it("writes, renames and deletes at both", async () => {
    const { finder } = await appPassword();
    const [folder, name] = [crypto.randomUUID(), newName()];
    expect((await send("MKCOL", `/dav/${folder}/`, finder)).status).toBe(201);
    expect((await send("PUT", `/dav/${folder}/${name}`, { ...finder, ...text }, "from Finder")).status).toBe(201);
    expect((await send("GET", `/pod/${folder}/${name}`, owner)).body).toBe("from Finder");

    const destination = `https://dwk.io/dav/${folder}/new-${name}`;
    expect((await send("MOVE", `/dav/${folder}/${name}`, { ...finder, destination })).status).toBe(201);
    expect((await send("GET", `/pod/${folder}/${name}`, owner)).status).toBe(404);
    expect((await send("GET", `/pod/${folder}/new-${name}`, owner)).body).toBe("from Finder");

    expect((await send("DELETE", `/dav/${folder}/new-${name}`, finder)).status).toBe(204);
    expect((await send("GET", `/pod/${folder}/new-${name}`, owner)).status).toBe(404);
  });

  it("lets a file run no script, load nothing and show in no frame", async () => {
    const { finder } = await appPassword();
    const page = `/dav/${crypto.randomUUID()}.html`;
    expect((await send("PUT", page, finder, "<p>Hi</p>")).status).toBe(201);
    const res = await SELF.fetch(`https://dwk.io${page}`, { headers: finder });
    expect(await res.text()).toBe("<p>Hi</p>");
    expect(res.headers.get("content-security-policy")).toBe("sandbox, default-src 'none'; frame-ancestors 'none'");
  });

  it("does not show the pod that /dav had before, and leaves it as it was", async () => {
    const before = { ...solidPod(env), baseUrl: "https://dwk.io/dav" };
    const ask = (handler: ReturnType<typeof createSolidPodWebdav>, method: string, path: string, headers: HeaderMap, body?: string) =>
      handler(new Request(`https://dwk.io${path}`, { method, headers, ...(body === undefined ? {} : { body }) }), env, ctx);
    const made = await ask(createSolidPodWebdavCredentials(before), "POST", "/dav-credentials", owner, newPassword({ modes: ["read", "write"] }));
    const old = basic((await made.json()) as { username: string; secret: string });
    const name = newName();
    const put = await ask(createSolidPodWebdav(before), "PUT", `/dav/${name}`, { ...old, ...text }, "an old file");
    await put.arrayBuffer();
    expect(put.status).toBe(201);

    const { finder } = await appPassword();
    expect((await send("GET", `/dav/${name}`, old)).status).toBe(401);
    expect((await send("GET", `/dav/${name}`, finder)).status).toBe(404);
    // A step back to the version before shows it again.
    expect(await (await ask(createSolidPodWebdav(before), "GET", `/dav/${name}`, old)).text()).toBe("an old file");
  });
});

describe("who can open /dav", () => {
  it("nobody without an app password", async () => {
    const { username, finder } = await appPassword();
    const name = newName();
    expect((await send("PUT", `/dav/${name}`, { ...finder, ...text }, "private")).status).toBe(201);
    for (const headers of [{}, basic({ username, secret: "wrong" }), basic({ username: "wdav-nobody", secret: "wrong" }), owner] as HeaderMap[]) {
      for (const method of ["GET", "PUT", "DELETE", "PROPFIND"]) {
        expect((await send(method, `/dav/${name}`, headers)).status, method).toBe(401);
      }
    }
    // A file from Finder is private at the other door too, which takes no app password.
    for (const headers of [{}, finder] as HeaderMap[]) expect((await send("GET", `/pod/${name}`, headers)).status).toBe(401);
    expect((await send("GET", `/pod/${name}`, owner)).body).toBe("private");
  });

  it("only the owner can make, list and end an app password", async () => {
    const { credentialId, finder } = await appPassword();
    for (const headers of [{}, { authorization: "Bearer wrong" }, finder] as HeaderMap[]) {
      expect((await send("GET", "/dav-credentials", headers)).status).toBe(401);
      expect((await send("POST", "/dav-credentials", headers, newPassword({ modes: ["read"] }))).status).toBe(401);
      expect((await send("DELETE", `/dav-credentials?id=${credentialId}`, headers)).status).toBe(401);
    }
    expect((await send("GET", "/dav-credentials", owner)).body).toContain(credentialId);
    expect((await send("PROPFIND", "/dav/", { ...finder, depth: "0" })).status).toBe(207);
    expect((await send("DELETE", `/dav-credentials?id=${credentialId}`, owner)).status).toBe(204);
    expect((await send("PROPFIND", "/dav/", { ...finder, depth: "0" })).status).toBe(401);
  });

  it("keeps an app password to its limits, and the access rules out of sight", async () => {
    const [folder, name] = [crypto.randomUUID(), newName()];
    expect((await send("PUT", `/pod/${folder}/${name}`, { ...owner, ...text }, "in")).status).toBe(201);
    expect((await send("PUT", `/pod/${name}`, { ...owner, ...text }, "out")).status).toBe(201);
    const { finder } = await appPassword({ modes: ["read"], pathPrefix: `/pod/${folder}` });
    expect((await send("GET", `/dav/${folder}/${name}`, finder)).body).toBe("in");
    expect((await send("PUT", `/dav/${folder}/${name}`, { ...finder, ...text }, "changed")).status).toBe(403);
    expect((await send("GET", `/dav/${name}`, finder)).status).toBe(403);

    const all = (await appPassword()).finder;
    for (const method of ["GET", "PUT", "DELETE"]) expect((await send(method, `/dav/${name}.acl`, all)).status).toBe(404);
  });
});
