import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AstroIntegration } from 'astro';

/**
 * Bundle worker.ts and `dist/` into the Build Output that `cf deploy` uploads
 * (`.cloudflare/output/`). For an Astro project, `cf build` runs only
 * `astro build` and expects it to write that output. The Cloudflare adapter
 * would, but this site is static files behind a Worker of its own, so this runs
 * the build delegate that `cf` uses for projects without a framework: Wrangler's
 * bundler, with `cloudflare.config.ts` and `wrangler.config.ts`.
 *
 * It does nothing in a build that `cf` didn't start (`npm run build`): while
 * Workers Builds still deploys with Wrangler, `wrangler deploy` and
 * `wrangler preview` refuse to run when that output is present. `cf` sets
 * CLOUDFLARE_CF_AUTH on the commands it starts. It isn't documented; if a later
 * version drops it, `cf` stops with "No Build Output found" and deploys nothing.
 */
export default function workerBuild(): AstroIntegration {
  let delegate: string;
  let output: URL;
  return {
    name: 'dwk:worker-build',
    hooks: {
      'astro:config:done': ({ config }) => {
        delegate = fileURLToPath(new URL('node_modules/wrangler/bin/cf-wrangler.js', config.root));
        output = new URL('.cloudflare/output/', config.root);
      },
      // Without this, `cf deploy` could upload the output of an earlier build.
      'astro:build:start': () => {
        rmSync(output, { recursive: true, force: true });
      },
      'astro:build:done': ({ logger }) => {
        if (!process.env.CLOUDFLARE_CF_AUTH) return;
        // `cf previews deploy` sets CLOUDFLARE_PREVIEW_BUILD, which reaches the
        // config as `isPreview`.
        execFileSync(process.execPath, [delegate, 'build'], { stdio: 'inherit' });
        logger.info('Worker: wrote .cloudflare/output.');
      },
    },
  };
}
