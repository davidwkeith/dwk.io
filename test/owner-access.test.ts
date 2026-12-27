// Who can use the owner's storage, passkey registration and credentials. Since 1.0.0
// the packages refuse everyone when the site gives them no rule.
import { createRemoteStorage } from "@dwk/remotestorage";
import { env as testEnv } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { ownerWebId, remotestorage } from "../worker/config";
import type { Ctx, Env } from "../worker/env";
import { siteFetch } from "../worker/mounts";
import { withObjects } from "../worker/objects";

const TOKEN = "test-owner-token";
const env = { ...withObjects(testEnv), OWNER_TOKEN: TOKEN } as Env;
const owner = { authorization: `Bearer ${TOKEN}` };

async function status(path: string, init: RequestInit = {}) {
  const res = await siteFetch(env)(`https://dwk.io${path}`, init);
  await res.arrayBuffer();
  return res.status;
}

describe("the remoteStorage of the owner", () => {
  const note = "/storage/dwk/notes/a.txt";
  const put = { method: "PUT", body: "hello" };
  const asText = { ...owner, "content-type": "text/plain" };

  it("opens for the owner's token", async () => {
    expect(await status(note, { ...put, headers: asText })).toBe(201);
    const res = await siteFetch(env)(`https://dwk.io${note}`, { headers: owner });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello");
    expect(await status("/storage/dwk/notes/", { headers: owner })).toBe(200);
  });

  it("refuses a request with no token or a wrong one", async () => {
    expect(await status(note)).toBe(401);
    expect(await status(note, { headers: { authorization: "Bearer wrong" } })).toBe(401);
  });

  it("opens no other account for the owner's token", async () => {
    expect(await status("/storage/someone/notes/a.txt", { ...put, headers: asText })).toBe(403);
    expect(await status("/storage/someone/notes/", { headers: owner })).toBe(403);
  });

  it("refuses a token of someone else, also one named as the account", async () => {
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as Ctx;
    const open = async (subject: string | undefined) => {
      const { scopes } = (await remotestorage(env).authenticate!(new Request("https://dwk.io/", { headers: owner })))!;
      const storage = createRemoteStorage({ ...remotestorage(env), authenticate: () => ({ scopes, ...(subject ? { subject } : {}) }) });
      const res = await storage(new Request(`https://dwk.io${note}`), env, ctx);
      await res.arrayBuffer();
      return res.status;
    };
    expect(await open(ownerWebId)).toBe(200);
    for (const subject of ["https://other.example/profile/card#me", "dwk", undefined]) expect(await open(subject)).toBe(403);
  });
});

describe("passkeys and credentials", () => {
  const post = (body: unknown, headers = {}) => ({
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

  it("let only the owner register a passkey", async () => {
    const user = { user: { id: "b3duZXI", name: "dwk", displayName: "DWK" } };
    expect(await status("/webauthn/register/options", post(user))).toBe(401);
    expect(await status("/webauthn/register/options", post(user, owner))).toBe(200);
    expect(await status("/webauthn/authenticate/options", post({}))).toBe(200);
  });

  it("let only the owner issue a credential or change its status", async () => {
    for (const path of ["/credentials/issue", "/credentials/status"]) {
      expect(await status(path, post({}))).toBe(401);
      expect(await status(path, post({}, owner))).not.toBe(401);
    }
  });
});
