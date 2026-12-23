# dwk.io

DWK's Cyber Home: a personal portfolio and project showcase. [Astro](https://astro.build/) builds the static
site, and a [Cloudflare Worker](https://developers.cloudflare.com/workers/) serves it together with the
[`@dwk` IndieWeb and fediverse endpoints](https://github.com/davidwkeith/workers).

[CLAUDE.md](CLAUDE.md) describes the architecture, the endpoints, the Worker's secrets, and the tests.

## Development

Use Node.js 22, the version that [CI](.github/workflows/test.yml) uses.

```sh
npm ci               # Install the dependencies
npm run dev          # Astro dev server with live reload (does not run the Worker)
npm run check        # Type-check the site, the Worker, and the tests
npm run build        # Production build (outputs to dist/)
npm run preview      # Preview the production build
npm run dev:worker   # Run the Worker locally on the last build
npm test             # Build, then run the Worker tests
npm run deploy       # Build and deploy to Cloudflare Workers
```

For `npm run dev:worker`, copy [`.dev.vars.example`](.dev.vars.example) to `.dev.vars` and set the secrets.
Each push to `main` deploys automatically, so you do not usually need `npm run deploy`.

At the end of each build, [`src/integrations/postbuild.ts`](src/integrations/postbuild.ts):

- adds SRI integrity hashes to the local CSS and JS
- signs `security.txt` with OpenPGP, when `GPG_PRIVATE_KEY` is set

### security.txt signing key

The build signs the file, so `GPG_PRIVATE_KEY` (and `GPG_PASSPHRASE`, if the key has one) must be **build**
secrets: Cloudflare dashboard → Workers → `dwk` → Settings → Build →
[Build variables and secrets](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/#build-variables-and-secrets).
Runtime secrets (`cf workers secrets update`) are visible only to `worker.ts` and do not work here. If the key is
missing, the Cloudflare build of `main` fails, and other builds skip the signature.

A build variable can hold at most [5 KB](https://developers.cloudflare.com/workers/ci-cd/builds/limits-and-pricing/#definitions),
and the dashboard removes newlines. Thus, export only the Ed25519 signing subkey, base64-encoded on one line
(`pbcopy` is the macOS clipboard):

```sh
gpg --armor --export-options export-minimal --export-filter keep-uid='mbox = me@dwk.io' \
  --export-secret-subkeys '859CD007DE0F1C29!' | base64 | tr -d '\n' | pbcopy
```

For a local build, put the same values in `.env` (template: [`.env.example`](.env.example)). There, you can
also use the armored key as it is, but put it in double quotes: without them, only its first line is read.
