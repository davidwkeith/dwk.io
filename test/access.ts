// Cloudflare Access as the login path sees it: its public keys and the JWT it
// puts on a request.
import type { Env } from "../worker/env";

const b64url = (data: string | ArrayBuffer) =>
  btoa(typeof data === "string" ? data : String.fromCharCode(...new Uint8Array(data))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Each test file needs only one: worker/login.ts keeps the keys that it fetched. */
export async function fakeAccess(env: Env) {
  const keys = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", keys.publicKey)) as JsonWebKey;
  return {
    /** Where the Worker fetches the public keys, and what it gets there. */
    certsUrl: `https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`,
    certs: () => Response.json({ keys: [{ ...jwk, kid: "test" }] }),
    /** The request headers for a visitor who signed in to Access as `email`. */
    async headers(email: string): Promise<Record<string, string>> {
      const payload = {
        iss: `https://${env.ACCESS_TEAM_DOMAIN}`, aud: [env.ACCESS_AUD], email, exp: Math.floor(Date.now() / 1000) + 600,
      };
      const input = `${b64url(JSON.stringify({ alg: "RS256", kid: "test" }))}.${b64url(JSON.stringify(payload))}`;
      const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(input));
      return { "Cf-Access-Jwt-Assertion": `${input}.${b64url(signature)}` };
    },
  };
}
