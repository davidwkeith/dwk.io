# Move dwk.io to Anglesite's Worker

DWK decided on December 23, 2026 that dwk.io will use the Worker that
[Anglesite](https://github.com/Anglesite/Anglesite) configures, and not its own. This page says what
each part becomes, what must not be lost, and how each step is tested and undone.

It compares `worker/` here with
[the template's Worker](https://github.com/Anglesite/Anglesite/blob/23f2f830b5448bcbe54c5a2e6bb7d6ac2cbb1529/Resources/Template/worker/worker.ts)
and [the configuration that the app writes](https://github.com/Anglesite/Anglesite/blob/23f2f830b5448bcbe54c5a2e6bb7d6ac2cbb1529/Sources/AnglesiteCore/Cloudflare/WorkerComposition.swift).
Both use the same versions of the `@dwk` packages that they have in common. So the stored data has the
same format, and the move is about addresses, names and missing parts.

## What must not be lost

| What | Where it is | What would lose it | How it is kept |
| --- | --- | --- | --- |
| Followers, following, inbox and outbox, and the lists, pins and private notes from Mastodon apps | The `ActivityPubObject` Durable Object of the Worker `dwk`, under the name `https://dwk.io/users/dwk` | A new Worker name, a new class name, or the template's fixed address `/users/site`: each one gives an empty object | The same Worker, the same class, and a setting for the actor's address in Anglesite |
| The actor's address | `/users/dwk` | The same as above. Mastodon does not move followers without a new `Move` | The same setting |
| Deliveries from other servers | `/inbox`, the shared inbox that the actor's document names | The template uses `/inbox` for messages from visitors, and has no shared inbox. Servers keep the old address for some time | The template must accept ActivityPub deliveries at `/inbox` |
| The profile, as changed in a Mastodon app: name, bio, links, avatar and header | The same object, under the key `profileEdit` | The template does not set [`editableProfile`](https://github.com/davidwkeith/workers/blob/main/packages/activitypub/README.md#edit-the-profile-from-an-app). The profile would go back to the values in `anglesite.json`, and followers would get that | Set it in the template before step 2 |
| The join date of the account | `actor.published` and `createdAt`, one constant in `worker/config.ts` | The template sets neither. Other sites would show the day they first saw the account, and the owner's app would show 1969 | Set both in the template before step 2 |
| The signing key | `ACTIVITYPUB_PRIVATE_KEY_PEM` and `ACTIVITYPUB_PUBLIC_KEY_PEM`. Cloudflare does not show the value of a secret | The template reads `AP_PRIVATE_KEY` and `AP_PUBLIC_KEY`, and the app makes its own pair | Step 2 passes the present key under the new names. Step 3 changes to the app's key: see below |
| The second key, for [proofs on deliveries](https://codeberg.org/fediverse/fep/src/branch/main/fep/8b32/fep-8b32.md) | `ACTIVITYPUB_INTEGRITY_KEY`, shown as `#ed25519-key` in the actor's document | The template does not use one, so the key and the proofs stop. Followers stay, because deliveries keep the HTTP signature | Add it to the template in step 1. If that is not done, step 2 drops it, and DWK must agree first |
| Push notifications to Mastodon apps | `WEB_PUSH_KEY`, and the table `mastodon_push_subscriptions` in the D1 database `dwk-indieauth` | A new key or a new database. Alerts then stop until push is turned off and on again in each app | Pass the same key, and keep the database |
| Webmentions, posts, IndieAuth tokens, Microsub channels, filters from Mastodon apps | The D1 database `dwk-indieauth` | The app makes a new database, `dwk-social` | The app must use the database that exists |
| Photos sent with Micropub | The R2 bucket `dwk-media` | Nothing: the app uses the same name | |
| Pictures sent from Mastodon apps, in posts and in the profile | The files are in the R2 bucket `dwk-media`, under `mastodon/`. The table `mastodon_media` in the D1 database `dwk-indieauth` has their list. `/api/v1/media/files/*` serves them | A new database, or a Worker without that address. Posts that are out, and the avatar and the header, would then show no picture | Keep the bucket, the database and the address |
| The files in the Solid pod, and the app passwords for Finder | The `SolidPodObject` Durable Object of the Worker `dwk`, under the name `https://dwk.io/pod`. The content of most files is in the R2 bucket `dwk-blobs`. `/pod` and `/dav` show the same files | The template's pod has the address of the site, `https://dwk.io`. That is another object, and an empty one | Set the pod's `baseUrl` to `https://dwk.io/pod` in step 2, and give the template's WebDAV door the `mountPath` `/dav` (`@dwk/solid-pod` 1.0.0-beta.12 or later). Keep the bucket and `WEBDAV_PEPPER` |
| Webmentions that wait for a check | The queue `dwk-webmention-verify` | The template reads only queues whose name ends in `-webmention`. It takes messages from others and drops them | A new queue, `dwk-webmention`. Let the old one become empty first |
| One actor, not two | `worker.ts` sends `www.dwk.io` to `dwk.io` | The template uses the address of each request, so `www.dwk.io` would become a second actor | A redirect in the template, or a Cloudflare redirect rule |

The names of the two other queues (`dwk-websub`, `dwk-microsub`) already agree.

### The signing key

Other servers save the actor's public key. When a signature does not agree,
[Mastodon gets the key again](https://github.com/mastodon/mastodon/blob/main/app/controllers/concerns/signature_verification.rb)
and then accepts it. So a new key at the same address does not lose followers there. Other server
software was not checked. Change the key alone, not together with other changes, and send one test
post before more posts.

The Worker already has secrets with the names `AP_PRIVATE_KEY`, `AP_PUBLIC_KEY` and
`AP_PUBLISH_TOKEN`. This repo never used them, so they are possibly a different key. Do not use them
as they are.

### Standard.site records

Each article's record key comes from three things: the publication's key, the article's path, and its
date ([the rule](https://github.com/davidwkeith/workers/blob/main/spec/packages/standard-site.md#records)).
If one of them changes, the article gets a second record. So in step 3:

1. Put the publication's key from `src/data/standard-site.ts` into `.site-config` as
   `ATPROTO_SITE_ID` **before** the first publish from Anglesite. Without it, Anglesite makes a new
   publication, and subscribers stay with the old one. The app reads a key there since
   [Anglesite pull request 2820](https://github.com/Anglesite/Anglesite/pull/2820), which must be
   merged first.
2. Compare an article's address before and after the move. The Worker's posts are at `/posts/<slug>`,
   and Anglesite's pages end in a slash, as `/posts/<slug>/`. The path in the record must be the one
   of the page, so do not change the path in the record only. Compare the dates too: they must be the
   same to the millisecond. The project pages stay the same: Anglesite takes the path (`/<name>/`, with
   the slash) and the `date` from the same files. `test/standard-site.test.ts` has their keys, made with
   the code of Anglesite's template. The links in the pages come from this repo, so they prove nothing
   about the app: compare the keys of the records that the app writes.
3. If the address and the date stay the same, press **Disconnect, and leave the records** at `/auth/login?flow=standard-site`
   and leave the records. If one of them changes, delete all records there instead. Anglesite does not
   know the records of the Worker, so it cannot delete them later. The publication keeps its key in
   both cases. After **Delete all records of this site, then disconnect**, wait until the page says **No account is connected**: the
   Worker deletes a few records every 15 minutes, and the publication's record is one of them. If you
   continue too soon, the Worker can delete the one that Anglesite wrote.
4. Only then connect the Bluesky account in Anglesite, and publish. Its setting **Publish posts to the
   Atmosphere** is on from the start, so a publish before that would give two writers.

### The MCP server

`worker/mcp.ts` stores nothing of its own. The tools read the same D1 database and the same pod object as
the endpoints, so the move loses no data. To keep the server after step 2, the template needs these parts:

- **The mount and the tools.** `createMcp` at `/mcp`, with the tools of the packages that the site
  has. The template's pod is at the site's root, so its tool needs no change to the paths.
- **The RFC 9728 document** at `/.well-known/oauth-protected-resource/mcp`, with the template's issuer.
- **Bearer tokens** for the `mcp:*` scopes. The template accepts only DPoP tokens, and the
  [MCP specification](https://modelcontextprotocol.io/specification/latest/basic/authorization#access-token-usage)
  has only Bearer tokens. This is the same gap that blocks Micropub and Microsub below. Keep the
  exact check of `aud`.
- **`clientIdMetadataDocuments: true`** in the config of `@dwk/indieauth` (1.2.0 or later). Without it,
  [Claude asks for dynamic registration](https://claude.com/docs/connectors/building/authentication#dcr-and-cimd-details),
  which the package does not have, and Claude Code cannot get its answer at `http://localhost`.
- **The consent page with one box for each scope**, in the template's page that asks for the owner's
  password. It must also show the host of the `redirect_uri`, with a warning for localhost.

If the template does not have them at step 2, `/mcp` stops, and nothing else does.

## What each endpoint becomes

| Now | In the template | Result |
| --- | --- | --- |
| `/.well-known/webfinger` | The same | Only `acct:` addresses resolve, not `https://dwk.io/`. No remoteStorage link |
| `/users/dwk*`, NodeInfo | `/users/site*` | **Blocks the move** until the address is a setting |
| `/inbox` (shared inbox) | Messages from visitors | **Blocks the move** |
| `/authorize_interaction` | None | Removed. A follow, reply, like or boost from another site's page stops |
| `/auth/{authorize,token,revocation}` | `/authorize`, `/token`, `/revocation` | Apps must sign in again. Update the links in `src/data/site.ts` |
| `/auth/login` with Cloudflare Access | A page that asks for the owner's password (`INDIEAUTH_OWNER_PASSWORD`) | A different way to sign in. Its pages have the same look, from the template's `sign-in-look.ts` ([#2939](https://github.com/Anglesite/Anglesite/pull/2939)): remove `worker/sign-in-look.ts` and `src/pages/auth-shell.astro` here |
| `/auth/introspect` | None | Removed |
| `/micropub`, `/media` | The same, but it accepts only DPoP tokens | **Blocks the move** for apps such as Quill, which use Bearer tokens |
| `/microsub` | The same, but only DPoP tokens. It polls each hour, not each 15 minutes | As for Micropub |
| `/mcp` and its document under `/.well-known` (AI apps) | None | Removed, unless the template gets it: see [The MCP server](#the-mcp-server). Apps must sign in again in both cases |
| `/webmention` | The same. No limit for each address | Received webmentions are the same data |
| `/websub` | The same | The topics change |
| `/api/v1`, `/api/v2`, `/oauth/*` (Mastodon apps) | None. The app's catalog lists it, but the template has no code for it | **Blocks the move**: Mastodon apps would stop |
| `/.well-known/host-meta` | None. In the catalog only | Removed. [No current fediverse server needs it](https://github.com/Anglesite/Anglesite/issues/1242) |
| `/oidc/*`, `/profile/card` | `/oidc/*`, but nothing serves `/profile/card` | Make `/profile/card` a static file |
| `/pod`, `/dav`, `/dav-credentials` | The same paths, but the pod is at the site's root, and `/dav` does not show the files of `/pod` | With no change in the template, the files stay stored and nothing shows them: see [What must not be lost](#what-must-not-be-lost). Only a Solid app's token opens `/pod` and `/dav-credentials` there, not `OWNER_TOKEN` |
| `/storage`, `/webauthn`, `/credentials`, `/xrpc` | None. In the catalog only | For tests only. Removed, unless DWK wants them |
| Posts at `/posts/<slug>`, shown at once | The app pulls new posts into git, and they show after the next publish | A different way to publish. There are no public posts now |
| Webmentions put in the page by the Worker | The app pulls them into git (`data/interactions/`) | The component on the page changes |
| Standard.site records of the articles (cron) | The app writes them when it publishes | **One writer only.** DWK decided on December 26, 2026: the Worker writes them now, and Anglesite after the move. The app writes records only when it publishes, and only for the articles in the site's files. So it cannot write one for a Micropub post, which is in D1, until step 3 puts these posts in git. In step 2 the Worker stays the writer, with the new owner sign-in in `authenticateOwner`. Step 3 changes the writer: see [Standard.site records](#standardsite-records) |
| Outgoing webmentions, fediverse replies on posts (cron) | The app does this, not a cron | It occurs when the app is open |

## Steps

Each step is a different change. Do not start one before the one above it is live and tested.

1. **Anglesite.** Add what "Blocks the move" above names, and let the app take over a Worker that
   exists: its name, D1 database, bucket and queues.
2. **The code.** Replace `worker/` here with the template's, and keep `cloudflare.config.ts` and
   `worker.ts`, which becomes a small entry point for the template's `worker/worker.ts`. Workers
   Builds continues to publish. Keep all five Durable Object classes in the code and in
   `exports`, also those that nothing uses.
3. **The app publishes.** Turn off Workers Builds, then publish from Anglesite. This must wait for
   [Anglesite's change to `cf`](https://github.com/Anglesite/Anglesite/issues/2081): this Worker uses
   `exports`, and Cloudflare
   [does not let it go back](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#constraints-and-limitations)
   to the `migrations` that the app writes now. Here the signing key changes.
4. **Clean up.** Delete the classes, secrets, queue and bucket that nothing uses. A deleted class
   [loses its data permanently](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#delete-a-durable-object-class).

## Tests before a step is live

- `test/identity.test.ts` must pass with no change. It checks the actor's address, key address, inboxes,
  handle, join date, WebFinger answer and old account, the followers stored under that address, and the redirect
  from `www`. It uses only `worker.ts`, so it also runs after `worker/` is replaced.
- Use `npm run dev:worker` for tests that write. A branch preview has its own Durable Objects, but it
  writes to the **live** D1 database, bucket and queues.
- Before and after, compare the number of followers at `/users/dwk/followers` and the number of rows
  in the D1 tables.
- After, from a test account: follow, reply, and see that a new post arrives. Then sign in with a
  Micropub app and a Mastodon app.

## How to undo a step

- Before each step, write down the
  [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) bookmark of
  `dwk-indieauth`, and the ID of the live Worker version.
- **Step 2:** go back to that version. Cloudflare
  [does not go back past a change of the Durable Object classes](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#constraints-and-limitations),
  so step 2 changes none of them. Data that arrived after the step stays in the object.
- **Step 3:** turn on Workers Builds again and deploy `main`. The secrets with the old names stay until
  step 4, so the old key can come back.
- **Step 4** cannot be undone.
