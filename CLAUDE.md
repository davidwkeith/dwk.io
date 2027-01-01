# dwk.io

DWK's home page: projects, posts, and a CV, plus the IndieWeb and fediverse endpoints of `dwk.io`. It will also be the alpha test site for the development of [Anglesite](https://github.com/Anglesite/Anglesite), DWK's macOS app that lets non-technical people edit and publish their own website.

## Anglesite

- **Today:** Anglesite can open this site, but it does not build or deploy it. This repo was not made from [Anglesite's site template](https://github.com/Anglesite/Anglesite/tree/main/Resources/Template): the content collections, `src/data/`, and `worker/` are its own.
- **Shared code:** Anglesite composes the Worker of each site from the same [`@dwk` packages](https://github.com/davidwkeith/workers) ([how](https://github.com/Anglesite/Anglesite/blob/main/docs/architecture.md#first-party-infrastructure)). A package fault that you find here can thus also affect Anglesite sites.
- **Package format:** Anglesite opens a site only if it has `.site-config` and `astro.config.ts`. The build here does not read `.site-config`. Keep `CF_PROJECT_NAME=dwk` in it: Anglesite then sees that this Worker exists and does not replace it.
- **App-owned files:** `scripts/anglesite-harness.ts`, `scripts/editor-write-reload.ts`, `scripts/component-harness.ts` and `scripts/harness/` are exact copies from the template, for the editors in `astro dev`. Do not edit them. Anglesite restores them, and adds the rest of its `scripts/` and `src/lib/`, when it opens the site.
- **Decided (Dec 23, 2026):** `dwk.io` will use the Worker that Anglesite configures, not its own. [`docs/anglesite-worker.md`](docs/anglesite-worker.md) has the steps, what must not be lost, and the tests. Do not publish the site from Anglesite before step 3 there. `test/identity.test.ts` holds the addresses and data that must stay the same: do not change it to make a new Worker pass.
- **Profile in two places:** `.site-config` (`AP_*`) and `anglesite.json` repeat the fediverse profile from `src/data/site.ts` for Anglesite's Worker. Change them together.
- **The live profile can differ from both:** the owner can change the name, bio, links, avatar and header in a Mastodon app (`editableProfile` in `worker/config.ts`). That value is stored in the actor's Durable Object and wins over `src/data/`, part by part.
- **Not decided:** what else the alpha test changes here (the build, the content model). Ask DWK before you change the site to agree with Anglesite.

## Commands

- `npm run dev` — Astro dev server with live reload
- `npm run build` — Production build (outputs to `dist/`), including SRI hashing and security.txt signing, then the Worker bundle (`.cloudflare/output/`)
- `npm run dev:worker` — The whole Worker on the last build, with local D1, R2, Queues and Durable Objects
- `npm run check` — TypeScript check (includes `test/`)
- `npm test` — Build, then run the Vitest suite in `test/` inside workerd (`@cloudflare/vitest-plugin`, bindings from `cloudflare.config.ts`); CI runs `check` and `test` on every PR (`.github/workflows/test.yml`)
- `npm run preview` — Preview production build locally
- `npm run deploy` — Build and deploy to the `dwk` Cloudflare Worker (static assets)
- `ACTIVITYPUB_PUBLISH_TOKEN=… node scripts/refollow.mjs following_accounts.csv [--dry-run]` — after the Mastodon `Move`, re-follow from `/users/dwk` every account in the old account's Follows export (WebFinger, falling back to the old instance's lookup API). It skips accounts already in `/users/dwk/following` and ones a previous run sent a Follow to (`<csv>.sent.json`); `--resend` posts those again that the actor still lists as not accepted, so an account that was unfollowed since, or that rejected the follow, gets no new one

## Architecture

**Astro config:** `astro.config.ts` — static output, sitemap integration. Source in `src/`, output to `dist/`.

**Content pipeline:**

1. Astro content collections with `glob` loader for projects (`src/content/` + `src/content.config.ts`)
2. `.astro` components and pages processed by Astro
3. Project `hero` images go through `astro:assets` at build time; images in `public/img/` are served as they are. `src/pages/img/cards/[...id].png.ts` makes the link card picture (`og:image`) of each project from its `hero`; a page without one shows the portrait (`src/data/card.ts`)
4. Post-build: the `src/integrations/postbuild.ts` Astro integration (`astro:build:done` hook, registered last in `astro.config.ts`) adds SHA-384 SRI integrity attributes to local CSS/JS, then signs security.txt with OpenPGP when `GPG_PRIVATE_KEY` is set (env or `.env`)

**Global data** (`src/data/`):

- `site.ts` — Site metadata (title, URL, social links, head links, identity endpoints)
- `navigation.ts` — Nav menu items
- `schema.ts` — Schema.org Person JSON-LD template
- `cv.ts` — CV content for `/cv/`; its `headline` is also the intro on the home page

**Layouts** (`src/layouts/`):

- `BaseLayout.astro` — Root HTML document structure
- `ProjectLayout.astro` — Project detail pages

**Components** (`src/components/`):

- `.astro` files for site chrome, head partials, and reusable UI elements
- CSS: `src/styles/global.css` for global styles, plus scoped component styles

**Projects** are single files, `src/content/projects/<name>.md`, with their images next to them (frontmatter schema: `src/content.config.ts`). `now: true` in a project's frontmatter puts it under **Now** on the home page (cards with the `hero` image as logo); the rest go in the **Archive** list.

**Endpoints:** Static `.ts` files in `src/pages/` generate feeds (`feed.xml`, `feed.json`), `llms.txt`, `robots.txt`, `humans.txt`, and `.well-known/` files (security.txt, did.json, etc.). WebFinger and host-meta are served dynamically by the Worker (see Deploy).

**CSP and headers:** `public/_headers` file sets Content Security Policy and other security headers (read by Workers Static Assets). The CSP is `'self'`-only apart from: the Green Web badge (`app.greenweb.org`, which redirects to a presigned `s3.nl-ams.scw.cloud` URL), Cloudflare Web Analytics (auto-injected beacon), and `'inline-speculation-rules'`. `Cross-Origin-Resource-Policy` is `same-origin` except on the icons and `/img/*`, which are `cross-origin` so other sites (Quill showing the IndieAuth profile photo, feed readers) can display them. No inline styles: `style="…"` attributes are blocked, and `build.inlineStylesheets: 'never'` keeps Astro from inlining small CSS as `<style>`.

**Deploy:** Cloudflare Worker `dwk` (Workers Static Assets), deployed by Workers Builds on every push to `main` (`npm run deploy` does the same by hand) with the [Cloudflare CLI](https://developers.cloudflare.com/cf/), `cf`. `cloudflare.config.ts` is the Worker's config; `wrangler.config.ts` has only the build settings of Wrangler, which stays a dev dependency as the bundler. For an Astro project `cf build` runs only `astro build`, so `src/integrations/worker-build.ts` bundles the Worker into `.cloudflare/output/` at the end of it, with the build command `cf` uses for projects without a framework (`cf-wrangler build`). Workers Builds runs `npx cf deploy --force` for `main` (`--force` replaces changes made in the dashboard or through the API) and `npx cf previews deploy` for other branches. `worker.ts` handles the www → apex redirect, routes the paths in `worker/mounts.ts` to the `@dwk` packages, and otherwise serves the site through `worker/site.ts`: `dist/` plus Micropub posts and received webmentions, rendered at request time (see below). Worker-generated responses don't get `public/_headers` rules (`worker.ts` adds the security headers itself), and `npm run dev` doesn't run the Worker (nor does `cf dev`, which starts Astro's server); test it with `npm run dev:worker` after a build (local D1, R2, Queues, Durable Objects, and the cron via the Local Explorer API). `public/_redirects` must use relative URLs only; cross-host redirects go in `worker.ts`. This is a Worker, not a Pages project — don't use `wrangler pages deploy`.

**@dwk/workers composition:** every endpoint package from [davidwkeith/workers](https://github.com/davidwkeith/workers) is mounted in this one Worker, mirroring that repo's `packages/conformance-target` (the reference composition) with this site's identity:

- `worker/env.ts` — `Env`, the union of every package's binding fragment plus this site's secrets.
- `worker/config.ts` — one config per package, built from `src/data/site.ts`. `USERNAME` (`dwk`, from `site.identity.fediverse`) is the self-hosted ActivityPub actor's handle: `acct:dwk@dwk.io` resolves to the actor at `/users/dwk`, whose `alsoKnownAs` names the Mastodon account at `xn--4t8h.dwk.io` it is the `Move` target of.
- `worker/mounts.ts` — the mount table (path → package handler, first match wins; unmatched paths fall through to the static site). Handlers build lazily, so a mount whose secret is unset answers 503 while the rest of the site keeps serving. `siteFetch` carries the Worker's requests to its own site (Micropub syndicating through the actor's `/publish`, the WebSub hub fetching the feeds): on its Custom Domain a `fetch` to `dwk.io` answers 522, so they are dispatched in-process to the mount or the static site.
- `worker/owner.ts` — the owner-only test surfaces behind the `OWNER_TOKEN` bearer: `POST /admin/init` (one-time D1 schema init; run it after the first deploy) and `POST /webmention/send`.
- `worker/posts.ts` — Micropub posts on the site: new posts get `/posts/<slug>` URLs (no trailing slash: on a slug collision `@dwk/micropub` appends `-xxxx`); the Worker renders `/posts/` (h-feed) and each permalink (h-entry) from the `@dwk/micropub` D1 store into the static `/post-shell/` page (itself a 404 and left out of the sitemap), and `worker/site.ts` adds them to `feed.xml`/`feed.json` and `llms.txt` and serves `/sitemap-posts.xml` (listed in `sitemap-index.xml` through `@astrojs/sitemap`'s `customSitemaps`). Drafts and posts with `visibility: private` or `contacts` (or any value the page doesn't know) are never served; unlisted ones only at their permalink.
- `worker/fediverse-posts.ts` — a page for each public post of the actor. A post from a Mastodon app has only the address of its AS2 object (`/users/dwk/outbox/<id>/object`), and apps give that as its link. A request with `Accept: text/html` gets the post as an h-entry in `/post-shell/`; every other client gets the AS2 document. A Micropub post's fediverse copy still redirects to its `/posts/<slug>`. These pages take no webmentions and are not in `/posts/`, the feeds or the sitemap.
- `worker/outbox.ts` — outgoing webmentions for posts. `@dwk/micropub` has no publish hook, so the cron compares each post with the version it last sent for (`dwk_webmention_outbox` table) and notifies the links in its response context and content (other sites only; not syndication links or photos): new and edited posts' old and new targets, and, via `resendForDeletedSource` and the `webmentions_sent` log, a deleted (410) or now-hidden (404: a draft, private or for contacts only) post's targets. At most 10 targets per run; failed deliveries are logged, not retried.
- `worker/backfeed.ts` — fediverse backfeed: the cron reads the replies, likes and boosts of the actor's Notes (`listInteractions` from `@dwk/activitypub`, a snapshot of what currently stands, without replies and boosts that are not for the public) and files each as a verified mention on the post its Note was syndicated from (the Note's `url`), reply HTML sanitized with `@dwk/mf2`'s allowlist. Only http(s) sources are filed. It tracks what it filed, with a fingerprint, in `dwk_fediverse_backfeed`, so unchanged interactions cost no D1 write, and removes those that were undone or deleted, never anyone else's mentions; a full 1000-item snapshot may have cut the oldest off, so that run removes nothing. At most 10 stores and removals per run (the cron's jobs share one invocation's D1 query limit); the rest follow on later runs. Bluesky responses come in through Bridgy as ordinary webmentions.
- `worker/webmentions.ts` — fills each `[data-webmentions]` element (the `Webmentions.astro` component, on project pages and posts) with that page's verified mentions from the `@dwk/webmention` inbox, whose content goes through `sanitizeHtml` of `@dwk/mf2` again, so that older rows follow the rules of the installed version. Authors' photos go through `/webmention-avatar` (the CSP keeps images on this origin): only photos of mentions in the inbox, raster types under 256 KB, cached a day. The component's form posts to `/webmention`; a browser submission (`Accept: text/html`) is redirected back to the page with `?webmention=<outcome>#webmentions`, which the page shows as a notice, while senders' own requests still get the endpoint's 202/400. Both modules use `HTMLRewriter`, so none of this shows under `npm run dev`.
- `worker/standard-site.ts`, `worker/articles.ts` — the site's articles as [Standard.site](https://standard.site) records in the owner's Bluesky account (`src/data/standard-site.ts` names the publication), for a better link card there. An article is a project page, or a listed Micropub post with a name that is not a response; notes get no record. The records are public: never pass a post that is not in the site's own lists. The Worker reads the project pages from `dist/standard-site/projects.json` (`src/pages/standard-site/projects.json.ts`), which has no public address. A project's record key comes from its file name and its `date`: change neither, or the page gets another record. The cron compares the articles with the records, at most 3 changes in each run, so an article that is deleted or made private loses its record soon after. A rollback to a version from before the project pages deletes their records; the next deploy writes them again. Nothing is written until the owner connects the account at `/auth/login?flow=standard-site`. That page and `/standard-site/*` answer 404 on every host but `dwk.io`: a Preview with another `TOKEN_SIGNING_KEY` would replace the client key in the shared D1 database. Do not let Anglesite write these records too (`publishToAtmosphere` in its settings): a site has one writer. When Anglesite takes over, it must use the same publication key, or each article gets a second record: `docs/anglesite-worker.md` has the steps.
- `worker/login.ts` — the Cloudflare Access-guarded owner sign-in used by all three OAuth servers (IndieAuth, the Mastodon-app flow, and Solid-OIDC, kept apart by a signed `flow` field). A request for the MCP server gets a page of its own, where the owner ticks each kind of access.
- `worker/mcp.ts`, `worker/mcp-access.ts` — the [MCP](https://modelcontextprotocol.io/specification) server at `/mcp`, for AI apps such as Claude and ChatGPT. The tools come from the packages (`micropub_publish`, `microsub_list_channels`, `microsub_get_timeline`, `webmention_list_received`, `solid_pod_read`), and each has one of the four `mcp:*` scopes. An app gets a scope only when the owner ticks it at `/auth/login`, where posting and the pod start without a tick. Keep it so: the other tools return text from strangers, which can try to give the app instructions. An app signs in at the IndieAuth server with the address of its [metadata document](https://claude.com/docs/connectors/building/authentication#dcr-and-cimd-details) as `client_id`. `@dwk/indieauth` reads that document (`clientIdMetadataDocuments` in `worker/config.ts`) and sends the answer only to an address that it lists, for Claude Code one at `http://localhost`. An IndieAuth app with only a web page at its `client_id` keeps to the origin of that page, and one whose address gives an error or a redirect is refused. Any program on a computer can listen at localhost and use the name of another app, so both consent pages show the host of the address and warn about localhost (`returnNote` in `worker/login.ts`): keep that, and never approve such a request without the owner. The token is a Bearer token, the only kind in the MCP specification, and lasts 30 days. Its `aud` must be exactly `https://dwk.io/mcp`, so no token of another app opens the server, and its tokens open nothing else. No tool writes to the pod or posts as the fediverse actor. A post from an app is not syndicated, and its HTML is cleaned as that of a webmention. Don't test `micropub_publish` on a Preview: it writes to the live D1 database (`dryRun: true` writes nothing).
- `worker/sign-in-look.ts` — the look of every page at `/auth/login`, also those of `@dwk/activitypub` and `@dwk/standard-site`: the site's theme with the Anglesite icon, after the design of [Anglesite's sign-in pages](https://github.com/Anglesite/Anglesite/pull/2939). It adds the head and the `<main>` of the static `/auth-shell/` page (`src/pages/auth-shell.astro`, itself a 404 and left out of the sitemap) to the finished response, so a package needs no theme option. These pages approve access to the site. DWK decided that they have no header or footer; keep scripts, speculation rules and other hosts' resources out of the shell too. The look adds only `style-src 'self'; img-src 'self'` to a page's own CSP. Without the shell, the pages stay plain and sign-in still works.

| Path | Package |
|---|---|
| `/.well-known/webfinger`, `/.well-known/host-meta[.json]` | `@dwk/webfinger`, `@dwk/host-meta` |
| `/.well-known/oauth-authorization-server`, `/auth/authorize`, `/auth/token`, `/auth/revocation`, `/auth/introspect` | `@dwk/indieauth` (`/auth/login` is the owner sign-in; introspection only when `INTROSPECTION_TOKEN` is set). `/auth/authorize` and `/oidc/authorize` fetch the address of the app before anyone signs in, so they share the limit of `APP_RATE_LIMITER`: 20 req/60s per IP |
| `/.well-known/openid-configuration`, `/oidc/{authorize,token,jwks}` | `@dwk/solid-oidc` (issuer `https://dwk.io`, named as `solid:oidcIssuer` in the WebID at `/profile/card`; CORS-open for browser Solid apps; consent through `/auth/login`, for a `redirect_uri` that the app's [Client ID Document](https://solidproject.org/TR/solid-oidc) lists, or on the app's own origin when it has no document) |
| `/micropub`, `/media/*` | `@dwk/micropub` (syndicates to the actor when `ACTIVITYPUB_PUBLISH_TOKEN` is set: the Note links back to the post as its `url`, and the post records the Note as its `u-syndication`; deleting the post retracts the Note with a `Delete`) |
| `/microsub` | `@dwk/microsub` (feeds polled by the cron → `dwk-microsub` queue) |
| `/mcp`, `/.well-known/oauth-protected-resource/mcp` | `@dwk/mcp` with the tools of four other packages (`worker/mcp.ts`). The second address is the [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) document that sends an app to the IndieAuth server |
| `/webmention` (+ `/webmention/send`) | `@dwk/webmention` (verification on the `dwk-webmention-verify` queue, inbox in D1, 30 req/60s per IP) |
| `/websub` | `@dwk/websub` hub for `/`, `/feed.xml`, `/feed.json`, `/posts/` (`dwk-websub` queue; the cron pings it when a deploy changes a topic, via `worker/publish.ts`) |
| `/authorize_interaction` | `@dwk/activitypub`'s remote-interaction page: another fediverse site sends the owner here to follow an account, or to reply to, like or boost a post. It redirects to `/auth/login?flow=interaction`, the path that Cloudflare Access guards, and the page shows there. WebFinger names it |
| `/users/dwk*`, `/inbox`, `/.well-known/nodeinfo`, `/nodeinfo/*` | `@dwk/activitypub` (per-actor Durable Object `ACTOR`). `/users/dwk/quote_authorizations/<id>` is public: other servers read there that a quote of a post has permission. A new public or unlisted post from an app permits everyone to quote it. A post from the site (Micropub), or from before quotes, has no policy, so its quotes are refused until the owner sets one in an app |
| `/api/v1/*`, `/api/v2/*`, `/oauth/{authorize,token,revoke,userinfo}` | `@dwk/mastodon-api` over the same actor. `POST` to `/api/v1/apps`, `/oauth/token` and `/oauth/revoke` has a limit of 20 req/60s per IP (`APP_RATE_LIMITER`). `allowWrites` is on: an app that the owner approved with the `write` or `follow` scope can post (also with pictures or a poll, or at a later time), reply, edit, delete, pin, vote, like, boost, quote (with the permission of the quoted author), bookmark, follow, mute, block (also a whole server) and report, and keep lists and filters. An open app gets new posts through a WebSocket at `/api/v1/streaming`, so a response of this mount must keep its `webSocket`. The pictures are in the `dwk-media` bucket under `mastodon/`, without their EXIF data, and are public at `/api/v1/media/files/*`. A post from an app is only on the fediverse side, not a page of the site. The other way round, an app cannot edit or delete the Note that a site post was syndicated to (`422`): the site has the original, so use Micropub |
| `/storage/<account>/*` | `@dwk/remotestorage` (Durable Object `STORAGE`). The `OWNER_TOKEN` bearer opens only the account `dwk` (`authorizeAccount` in `worker/config.ts`; without it the package refuses the owner too) |
| `/pod/*`, `/dav/*`, `/dav-credentials` | `@dwk/solid-pod`: one pod (Durable Object `POD`) with two doors. `/pod` is the Solid door, and `/dav` is the WebDAV door for a file manager: `/dav/x` is the file `/pod/x`. Only an app password opens `/dav`, and `/dav-credentials` makes, lists and ends these (**Finder**, below). `/pod` accepts the `OWNER_TOKEN` bearer or a DPoP-bound Solid-OIDC token from `/oidc` (two handlers over one pod: a package `authenticate` hook replaces the token verifier); the pod fetches the JWKS through `siteFetch` |
| `/webauthn/*` | `@dwk/webauthn` (Durable Object `WEBAUTHN`; registration is owner-only) |
| `/credentials/*` | `@dwk/vc` (issuance/status owner-only; `did:web:dwk.io` resolves to the static `did.json`) |
| `/.well-known/site.standard.publication`, `/standard-site/*` | `@dwk/standard-site` (verification address, OAuth client metadata and callback; the owner's page is `/auth/login?flow=standard-site`, which Cloudflare Access guards) |
| `/xrpc/*` | `@dwk/atproto-pds` (Durable Object `REPO`); `/.well-known/atproto-did` and `did.json` stay the static Bluesky identity |
| `/profile/card`, `/webmention-qa-source` | the owner WebID (Turtle; names `/oidc` as `solid:oidcIssuer` and `/pod/` as `pim:storage`, CORS-open like `/pod` for browser Solid apps) and the webmention.rocks/sender source page |

All D1 bindings point at the one `dwk-indieauth` database (the free-plan database limit is maxed out); the packages' table names are disjoint. R2 buckets `dwk-blobs` and `dwk-media`, queues `dwk-webmention-verify`/`dwk-websub`/`dwk-microsub`, and the `*/15 * * * *` cron (pod blob GC + Microsub polling + WebSub publish pings + outgoing webmentions + fediverse backfeed + Standard.site records) are declared in `cloudflare.config.ts`. Branch previews use the same config with `isPreview` set: the D1 database, buckets, and queues are shared with production, the queue consumers and cron only run in production, and Durable Object namespaces are isolated per preview. That isolation needs `worker/objects.ts`: a Durable Object *binding* in a preview reaches production's objects, so the Worker takes its namespaces from `exports` in `cloudflare:workers` instead. Never add a `bindings.durableObject()` to the config. The owner logs in at `/auth/login` behind a Cloudflare Access app (`ACCESS_TEAM_DOMAIN`/`ACCESS_AUD` vars); the Worker verifies the Access JWT itself because `*.workers.dev` previews bypass Access. The dwk.io zone's SSL/TLS encryption mode must be **Full (strict)**: a Worker subrequest to any hostname in its own zone, even a DNS-only one such as the Mastodon instance at `xn--4t8h.dwk.io`, goes through Cloudflare's proxy with the zone's mode, and under Flexible the origin's HTTP→HTTPS redirect loops (`too_many_redirects`), so inbound ActivityPub signatures from that instance fail with `key_unresolved`. `/auth/token` issues DPoP-bound tokens to clients that send a proof, and to the rest (most Micropub/Microsub clients) an unbound Bearer token: Micropub, Microsub and MCP scopes only, 30 days (as are DPoP-bound tokens: clients like Quill never refresh), revocable (`bearerTokens` in `worker/config.ts`; Micropub and Microsub set `acceptBearerTokens`).

**Secrets:** set with `npx cf workers secrets update <NAME> --worker dwk --type secret_text`, value on stdin (production), or in `.dev.vars` (local, gitignored; template: `.dev.vars.example`). A mount whose secret is unset answers `503 not_configured` naming the binding, so the site keeps serving. `TOKEN_SIGNING_KEY` is the only one every deploy needs.

| Secret | Used by | Value |
|---|---|---|
| `TOKEN_SIGNING_KEY` | IndieAuth tokens, login/consent tokens, Micropub, Microsub, MCP, Mastodon API | random |
| `OWNER_TOKEN` | `/admin/init`, `/webmention/send`, pod and remoteStorage writes, `/dav-credentials`, WebAuthn registration, VC issuance | random; keep it, it is the owner's bearer |
| `INTROSPECTION_TOKEN` | the bearer resource servers send to `/auth/introspect` (IndieAuth §6.1); unset, the endpoint isn't served or advertised | random; give it to the resource server |
| `ACTIVITYPUB_PUBLIC_KEY_PEM`, `ACTIVITYPUB_PRIVATE_KEY_PEM` | the actor's signatures (the public half is published in the actor document) | RSA 2048 PEMs |
| `ACTIVITYPUB_INTEGRITY_KEY` | FEP-8b32 `eddsa-jcs-2022` proofs on the actor's deliveries; the public half is published as the actor's `#ed25519-key` `Multikey`. Unset, deliveries carry only the HTTP signature | Ed25519 private JWK |
| `WEB_PUSH_KEY` | [push notifications](https://github.com/davidwkeith/workers/blob/main/packages/activitypub/README.md#push-notifications-to-mastodon-apps) to the owner's Mastodon apps. Unset, an app cannot subscribe. A new key ends every subscription: turn push off and on again in each app. A malformed key stops the actor and the Mastodon API, so do the check below | P-256 private JWK; a key of its own |
| `ACTIVITYPUB_PUBLISH_TOKEN` | `POST /users/dwk/outbox` and `/publish`; also turns on Micropub → fediverse syndication | random; keep it |
| `ATPROTO_PASSWORD`, `ATPROTO_JWT_SECRET` | `com.atproto.server.createSession` (identifier `dwk.io`) and its JWTs | random; keep the password |
| `VC_SIGNING_KEY` | signs credentials and status lists as `did:web:dwk.io#key-0` | P-256 private JWK |
| `OIDC_SIGNING_KEY` | the Solid-OIDC provider's ES256 access and ID tokens (public half at `/oidc/jwks`) | P-256 private JWK; rotating it invalidates outstanding tokens |
| `WEBDAV_PEPPER` | app-password hashing for the WebDAV door | random |

One-time setup, from a checkout of `main` after `npm ci` and `npx cf auth login` (`accountId` is pinned in `cloudflare.config.ts`; `cf` does not use a Wrangler login). Values that are needed again are kept in a shell variable and echoed once so they can go into a password manager; piping `openssl` straight into `cf` loses them.

```sh
# Reads the value from stdin.
secret() { npx cf workers secrets update "$1" --worker dwk --type secret_text; }

# Resources the bindings reference (the deploy fails until they exist).
npx cf r2 buckets create --name dwk-blobs
npx cf r2 buckets create --name dwk-media
npx cf queues create --queue-name dwk-webmention-verify
npx cf queues create --queue-name dwk-websub
npx cf queues create --queue-name dwk-microsub

# Random secrets whose value is never needed again.
for name in TOKEN_SIGNING_KEY ATPROTO_JWT_SECRET WEBDAV_PEPPER; do
  openssl rand -base64 32 | tr -d '\n' | secret "$name"
done

# Random secrets that are also bearer tokens or passwords: keep the echoed values.
for name in OWNER_TOKEN ACTIVITYPUB_PUBLISH_TOKEN ATPROTO_PASSWORD INTROSPECTION_TOKEN; do
  value=$(openssl rand -base64 32 | tr -d '\n'); echo "$name=$value"
  printf '%s' "$value" | secret "$name"
done

# ActivityPub actor keypair: files, not the interactive prompt, so the multi-line PEM stays intact.
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out ap.pem
openssl pkey -in ap.pem -pubout -out ap.pub.pem
secret ACTIVITYPUB_PUBLIC_KEY_PEM < ap.pub.pem
secret ACTIVITYPUB_PRIVATE_KEY_PEM < ap.pem
rm ap.pem ap.pub.pem

# ActivityPub FEP-8b32 integrity key (optional).
node -e "crypto.subtle.generateKey({name:'Ed25519'},true,['sign']).then(async k=>process.stdout.write(JSON.stringify(await crypto.subtle.exportKey('jwk',k.privateKey))))" > ap-integrity.jwk
secret ACTIVITYPUB_INTEGRITY_KEY < ap-integrity.jwk
rm ap-integrity.jwk

# Push notifications to Mastodon apps (optional).
node -e "crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(async k=>process.stdout.write(JSON.stringify(await crypto.subtle.exportKey('jwk',k.privateKey))))" > web-push.jwk
secret WEB_PUSH_KEY < web-push.jwk
rm web-push.jwk
# Check, after a few seconds: this prints the public key. If it fails, delete the secret:
# npx cf workers secrets delete WEB_PUSH_KEY --worker dwk
curl -s https://dwk.io/api/v2/instance | grep -o '"vapid":{[^}]*}'
# Then sign out of the Mastodon app and in again: some apps read the key only when you sign in.

# VC issuer key.
node -e "crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(async k=>process.stdout.write(JSON.stringify(await crypto.subtle.exportKey('jwk',k.privateKey))))" > vc.jwk
secret VC_SIGNING_KEY < vc.jwk
rm vc.jwk

# Solid-OIDC provider key (same one-liner, a separate key).
node -e "crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(async k=>process.stdout.write(JSON.stringify(await crypto.subtle.exportKey('jwk',k.privateKey))))" > oidc.jwk
secret OIDC_SIGNING_KEY < oidc.jwk
rm oidc.jwk

# After the first deploy with the secrets in place (a secret put redeploys; allow a few seconds):
# create the D1 tables of the packages that expose a schema-init API. Idempotent.
curl -X POST https://dwk.io/admin/init -H "Authorization: Bearer $OWNER_TOKEN"
```

**Finder** shows the files of the pod at `https://dwk.io/dav/` (**Go > Connect to Server**). It needs an app password:

```sh
# The answer shows the username and the password (`secret`) one time. Add "expiresAt" (milliseconds) for an end date.
curl -X POST https://dwk.io/dav-credentials -H "Authorization: Bearer $OWNER_TOKEN" \
  -H "Content-Type: application/json" -d '{"label":"Finder","scope":{"modes":["read","write"]}}'
curl https://dwk.io/dav-credentials -H "Authorization: Bearer $OWNER_TOKEN"   # list, with each credentialId
curl -X DELETE "https://dwk.io/dav-credentials?id=<credentialId>" -H "Authorization: Bearer $OWNER_TOKEN"   # end one
```

- An app password opens **all** files of the pod, also the private ones, to read and to write. `"modes":["read"]` makes one that only reads, and `"pathPrefix":"/pod/photos"` in `scope` limits it to one folder. It does not open `/pod` itself. It cannot open or edit the access rules (`.acl`), but when it deletes a file, the rules of that file go too. A file that is deleted and written again gets the rules of its folder, so do not keep a private file in a public folder.
- A file from Finder gets the access rules of its folder. So it is private, unless the owner made that folder public. An app that the owner approved for the pod (a Solid app, or an AI app with `mcp:pod`) can read it too.
- Until January 2027, `/dav` was a pod of its own, under the name `https://dwk.io/dav`. It had no files. The object is still stored, and nothing shows it. Its app passwords do not open `/dav` now.

**Queue retries:** the webmention and WebSub consumers try a failed message again 10 times, in about 4 hours (`RETRIES` in `cloudflare.config.ts`; the packages set the delays). What still fails goes to `dwk-webmention-verify-dead` or `dwk-websub-dead`. No code reads these two queues, and the free plan [deletes a message after 24 hours](https://developers.cloudflare.com/queues/platform/limits/). To look: `npx cf queues list` for the ID, then `npx cf queues messages peek <queue-id>`. Don't paste that output into an issue or a chat: a WebSub subscription request contains the subscriber's `hub.secret` in plain text. Only a message that the package asks to retry gets there: a webmention whose source answers `403`, or a WebSub subscriber that does not confirm its subscription, is dropped at the first try. A webmention over the inbox's daily limit does not get there either: the package tries it again every 9 hours, so the 24-hour limit deletes it first. `dwk-microsub` keeps the default of 3 retries, because the cron polls each feed again after 15 minutes.

Each Preview holds its own copy of the five Durable Object namespaces, and the free plan allows 100 per account: past about 19 Previews, new ones fail to deploy (`code: 10067`). `.github/workflows/preview-cleanup.yml` deletes a PR's Preview when the PR is merged or closed (secret `CLOUDFLARE_API_TOKEN`, Workers Scripts: Edit, in the repository's `Cloudflare` environment); delete older ones by hand with `npx cf previews delete <branch> --worker dwk --force`.

Previews do not inherit production secrets. Set a Preview's own when you deploy it by hand: `npx cf previews deploy --secrets-file <file>` (JSON or `.env` format), or set them once for every future Preview in the dashboard ([Settings → Variables and secrets → **Previews Base**](https://developers.cloudflare.com/workers/previews/configuration/#dashboard-configuration)); `cf` 1.3 has no command for that.

## Testing

- Unit tests import `worker/` modules directly; integration tests drive the whole Worker through `SELF.fetch` with local D1 seeded via the packages' own stores. Local D1 persists across tests, so call `resetD1()` (`test/reset.ts`) in `beforeEach`. It empties the tables and does not drop them: the packages make their D1 tables one time for each isolate. For the same reason, deploy again after you delete one of these tables from the live database.
- Test secrets are fixed values in `miniflare.bindings` (`vitest.config.ts`: `TOKEN_SIGNING_KEY`, `INTROSPECTION_TOKEN`, `OIDC_SIGNING_KEY`); tests that need keypairs (`test/syndication.test.ts`) generate them and pass their own `env`. No secret file is needed, locally or in CI. The suite is hermetic: the plugin would otherwise fill the test `env` from a local `.dev.vars` or `.env` (GPG key and API token included), so `vitest.config.ts` turns `.env` loading off and blanks every key a `.dev.vars` defines.
- `cloudflare:test` is typed by the minimal `test/cloudflare-test.d.ts`, not `@cloudflare/workers-types`: the real types make the `@dwk` packages' binding types disagree in `worker/env.ts`. `cf` installs that package, so `worker/cloudflare-workers.d.ts` replaces it with an untyped module.
- Spy on `env.WEBSUB_QUEUE.send` (see `test/publish.test.ts`) so the hub's queue consumer doesn't fetch the real dwk.io.
- With npm 10, `npm install` of vitest packages fails with `Cannot read properties of null (reading 'edgesOut')` (an arborist bug); use `npx npm@11 install …`. `npm ci` is unaffected.

## Key Conventions

- Nothing validates the contents of the Schema.org JSON-LD: a project must have a `schema` key, but one without `@type` silently becomes a `CreativeWork`; other pages without `@type` only log a build warning. Check changes with the [Schema.org validator](https://validator.schema.org/).
- Images require alt text (`alt=""` if decorative). The build fails when a project's `hero` or an Astro `<Image>` has no `alt`; nothing checks a plain `<img>` or a Markdown image.
- 1990s retro theme: monospace typography (Courier New), silver/gray light mode, dark cyan/blue dark mode. Both modes supported via `prefers-color-scheme`.
- Speculation Rules API (`type="speculationrules"`) for moderate-eagerness prerender — use `is:inline` to prevent Astro from processing the script tag.
