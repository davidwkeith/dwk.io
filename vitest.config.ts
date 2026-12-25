// Tests run inside workerd with the Worker's own bindings from
// cloudflare.config.ts (local D1, queues, Durable Objects, and ASSETS from
// `dist/`, so `npm test` builds first). https://developers.cloudflare.com/workers/testing/vitest-integration/
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The plugin fills the test env from a local `.dev.vars` (or, without one, `.env`,
// which also holds the build's GPG key). Keep the suite hermetic: skip `.env`,
// and blank every key a `.dev.vars` defines (an empty secret reads as unset).
process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = "false";
const localDevVars = existsSync(".dev.vars")
  ? Object.fromEntries(Object.keys(parseEnv(readFileSync(".dev.vars", "utf8"))).map((key) => [key, ""]))
  : {};

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      // Test-only signing keys, and the owner's password, so that what
      // needs them (IndieAuth, Micropub, Microsub, Solid-OIDC) serves instead of answering 503.
      miniflare: {
        // cloudflare.config.ts has no assets directory (wrangler.config.ts does),
        // and without one the plugin drops the ASSETS binding.
        assets: { directory: "./dist", binding: "ASSETS" },
        bindings: {
          ...localDevVars,
          TOKEN_SIGNING_KEY: "test-signing-key",
          INDIEAUTH_OWNER_PASSWORD: "test-owner-password",
          OIDC_SIGNING_KEY: JSON.stringify({
            kty: "EC",
            crv: "P-256",
            x: "TxlOPVrcLOll3ZGWHihz77vkfFKxVsV7Ho6yDuX0FYM",
            y: "bGMp1HFSpRabVnMPlhkxoWUzEsBROXXmCBXauJ74tac",
            d: "aaLq1jTu0Pad9mZHYDb3FjNKCHkSEr7Jt5r-6GDg6KY",
          }),
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    // n3 (via @dwk/solid-pod) pulls in CommonJS readable-stream, which the
    // module runner can't evaluate unbundled; the esbuild bundle of the deployed Worker copes the same way.
    deps: { optimizer: { ssr: { enabled: true, include: ["n3"] } } },
  },
});
