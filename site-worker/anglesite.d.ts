// The types of `#anglesite-worker`: `worker/worker.ts`, the copy of Anglesite's
// Worker (docs/anglesite-worker.md). package.json's `imports` gives TypeScript this
// file and the bundlers the code. The code is checked on its own (`tsc -p worker`),
// with the Workers runtime's types, which this DOM-lib project can't load (see
// site-worker/cloudflare-workers.d.ts).
import type { ActivityPubConfig } from "@dwk/activitypub";
import type { AnglesiteEnv, Ctx } from "./env";

declare const worker: {
  fetch(request: Request, env: AnglesiteEnv, ctx: Ctx): Promise<Response>;
  queue(batch: { readonly queue: string }, env: AnglesiteEnv, ctx: Ctx): Promise<void>;
  scheduled(controller: { readonly cron: string; readonly scheduledTime: number }, env: AnglesiteEnv, ctx: Ctx): Promise<void>;
};
export default worker;

/** The route that claims `pathname`, or `null`. */
export function matchRoute(pathname: string): { readonly path: string } | null;
/** The actor's config, or `null` without its keys. */
export function activityPubConfig(request: Request, env: AnglesiteEnv): ActivityPubConfig | null;
export { ActivityPubObject } from "@dwk/activitypub";
export { SolidPodObject } from "@dwk/solid-pod";
