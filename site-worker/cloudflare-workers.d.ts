// Minimal shape of the runtime's `cloudflare:workers` module. The Workers
// runtime types aren't loaded into this (Astro, DOM-lib) TypeScript project:
// the @dwk packages' binding types stop agreeing with each other once they are
// present (see site-worker/env.ts).
declare module "cloudflare:workers" {
  type AnglesiteEnv = import("./env").AnglesiteEnv;
  /** The namespaces of the Durable Objects that worker.ts exports. */
  export const exports: {
    readonly ActivityPubObject: AnglesiteEnv["ACTOR"];
    readonly SolidPodObject: AnglesiteEnv["POD"];
  };
  /** The base class of a Durable Object. */
  export class DurableObject {
    constructor(state: unknown, env: unknown);
  }
}

// `cf` installs this package, which the @dwk packages import their binding
// types from without declaring it. Loading it brings back the disagreement
// above, so its types stay `any` here, as they are when it isn't installed.
declare module "@cloudflare/workers-types";
