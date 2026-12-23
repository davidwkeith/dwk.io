// Build settings for `cf build`, which bundles worker.ts with Wrangler's
// bundler (esbuild). Everything else is in `cloudflare.config.ts`.
// https://developers.cloudflare.com/cf/wrangler/migrate/#build-settings
import { defineWranglerConfig } from "wrangler/experimental-config";

export default defineWranglerConfig({
  assetsDirectory: "./dist",
  types: { generate: false },
});
