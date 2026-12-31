import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import anglesiteHarness from './scripts/anglesite-harness';
import postbuild from './src/integrations/postbuild';
import workerBuild from './src/integrations/worker-build';

export default defineConfig({
  site: 'https://dwk.io',
  output: 'static',
  compressHTML: true,
  build: {
    // CSP style-src is 'self' only, so never inline small stylesheets as <style>.
    inlineStylesheets: 'never',
  },
  markdown: {
    // Shiki writes inline style="…" attributes, which the CSP blocks; global.css styles <pre>/<code>.
    syntaxHighlight: false,
  },
  integrations: [
    // Anglesite's block and component editors. It does nothing outside `astro dev`.
    anglesiteHarness(),
    // The Worker renders posts into /post-shell/, and takes the frame of the sign-in
    // pages from /auth-shell/; neither is a page of its own.
    // It serves the posts' own sitemap (worker/site.ts), listed in the index here.
    sitemap({ filter: (page) => !/\/(?:post|auth)-shell\//.test(page), customSitemaps: ['https://dwk.io/sitemap-posts.xml'] }),
    // Keep after the others so it sees every file they write.
    postbuild(),
    // Keep last: it copies the finished dist/ into the Build Output for `cf`.
    workerBuild(),
  ],
});
