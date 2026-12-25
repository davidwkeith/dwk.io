// Minimal shape of the `cloudflare:test` module from @cloudflare/vitest-plugin.
// Its own types need @cloudflare/workers-types, which this (Astro, DOM-lib)
// TypeScript project doesn't load: the @dwk packages' binding types stop
// agreeing with each other once it's present (see site-worker/env.ts).
declare module "cloudflare:test" {
  /** The Worker's bindings, as cloudflare.config.ts declares them. */
  export const env: import("../site-worker/env").Env;
  /** The Worker's default export, for integration tests. */
  export const SELF: { fetch(input: string | Request, init?: RequestInit): Promise<Response> };
  /** Run code inside a Durable Object instance, with its storage. */
  export function runInDurableObject<R>(
    stub: unknown,
    callback: (instance: unknown, state: { storage: { sql: { exec(query: string, ...bindings: unknown[]): unknown }; deleteAlarm(): Promise<void> } }) => R | Promise<R>,
  ): Promise<R>;
  /** Run the object's alarm now, if one is set. */
  export function runDurableObjectAlarm(stub: unknown): Promise<boolean>;
}
