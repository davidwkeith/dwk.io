// The Durable Objects, reached through the Worker's own exports instead of
// `env` bindings: `cloudflare.config.ts` declares the classes, and each Worker
// Preview gets its own namespaces, where a binding would call production's.
// https://developers.cloudflare.com/workers/previews/resources/#use-cf-configuration
import { exports } from "cloudflare:workers";
import type { Env } from "./env";

type Objects = Pick<Env, "ACTOR" | "POD" | "STORAGE" | "WEBAUTHN" | "REPO">;

/** `env` with each Durable Object namespace under the name its package reads. */
export function withObjects(env: Omit<Env, keyof Objects>): Env {
  return {
    ...env,
    ACTOR: exports.ActivityPubObject,
    POD: exports.SolidPodObject,
    STORAGE: exports.RemoteStorageObject,
    WEBAUTHN: exports.WebAuthnObject,
    REPO: exports.AtprotoRepoObject,
  };
}
