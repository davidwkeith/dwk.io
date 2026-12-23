import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { AstroIntegration } from 'astro';

/**
 * Bundle worker.ts and `dist/` into the Build Output that `cf deploy` uploads
 * (`.cloudflare/output/`). For an Astro project, `cf build` runs only
 * `astro build` and expects it to write that output. The Cloudflare adapter
 * would, but this site is static files behind a Worker of its own, so this runs
 * the build delegate that `cf` uses for projects without a framework: Wrangler's
 * bundler, with `cloudflare.config.ts` and `wrangler.config.ts`.
 */
export default function workerBuild(): AstroIntegration {
  let delegate: string;
  return {
    name: 'dwk:worker-build',
    hooks: {
      'astro:config:done': ({ config }) => {
        delegate = fileURLToPath(new URL('node_modules/wrangler/bin/cf-wrangler.js', config.root));
      },
      'astro:build:done': ({ logger }) => {
        // `cf previews deploy` sets CLOUDFLARE_PREVIEW_BUILD, which reaches the
        // config as `isPreview`.
        execFileSync(process.execPath, [delegate, 'build'], { stdio: 'inherit' });
        logger.info('Worker: wrote .cloudflare/output.');
      },
    },
  };
}
