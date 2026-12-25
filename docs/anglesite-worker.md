# Move dwk.io to Anglesite's Worker

DWK decided on December 23, 2026 that dwk.io will use the Worker that
[Anglesite](https://github.com/Anglesite/Anglesite) configures, and not its own. This page says what
each part becomes, what must not be lost, and how each step is tested and undone.

The first tables compare the Worker that this repo had until step 2 with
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

## The copy of Anglesite's Worker

Since step 2, `worker/` is a copy of
[`Resources/Template/worker`](https://github.com/Anglesite/Anglesite/tree/8736aca9/Resources/Template/worker)
at commit `8736aca9`, without its tests. `scripts/experiments-paths.ts`, `src/lib/` and `utm-codes.json`
are the files that it needs. `site-worker/` and `worker.ts` are this site's own code.

`worker/worker.ts` has these changes, each with `dwk.io:` in its comment. **Anglesite needs the same ones
before step 3**, or the app's publish removes them:

| Change | Why |
| --- | --- |
| `SITE`: options for Micropub, the hub and the pod | Posts at `/posts/`, the hub's topics, and requests to the site itself (Cloudflare answers `522` to a Worker that fetches its own Custom Domain) |
| `SITE.indieAuth` | An app gets the owner's name and photo at sign-in, and a token that is bound to its key lives 30 days, not one hour |
| The Solid-OIDC sign-in page lets its form go on to the app | Chrome blocks the redirect if not. This is a fault in Anglesite |
| `SITE.keepsMastodonApprovals` | At the first request with `MASTODON_API_WRITES_SINCE`, Anglesite signs out the Mastodon apps that can post. Here they could post before, so they stay signed in |
| `url` and `discoverable` of the actor | The actor's document as it was |
| Links and addresses in WebFinger | The profile page, and `https://dwk.io/` as an address |
| `OPTIONS` at `/micropub`, `/media` and `/microsub` | Apps that run in a browser |
| All of `/inbox` to the actor when `INBOX_KV` is not bound | There is no form for messages from visitors |

Posts and profile changes from Mastodon apps, push notifications, `/authorize_interaction` and the join date
are in Anglesite since [pull request 2738](https://github.com/Anglesite/Anglesite/pull/2738). For step 3,
`.site-config` needs `MASTODON_API_WRITES_SINCE` and `AP_PUBLISHED` with the values in `site-worker/env.ts`.
Another time in the first one signs out each Mastodon app that can post.

This site has newer `@dwk` packages than the template at that commit. Anglesite needs the same ones before
step 3, or the app's publish goes back to the older ones.

To update the copy, compare it with the template at the new commit, keep these changes, and write the new
commit here.

## What each endpoint becomes

This was the state on December 23. [Step 2](#step-2-what-changes) says what changed since.


| Now | In the template | Result |
| --- | --- | --- |
| `/.well-known/webfinger` | The same | Only `acct:` addresses resolve, not `https://dwk.io/`. No remoteStorage link |
| `/users/dwk*`, NodeInfo | `/users/site*` | **Blocks the move** until the address is a setting |
| `/inbox` (shared inbox) | Messages from visitors | **Blocks the move** |
| `/authorize_interaction` | None | Removed. A follow, reply, like or boost from another site's page stops |
| `/auth/{authorize,token,revocation}` | `/authorize`, `/token`, `/revocation` | Apps must sign in again. Update the links in `src/data/site.ts` |
| `/auth/login` with Cloudflare Access | A page that asks for the owner's password (`INDIEAUTH_OWNER_PASSWORD`) | A different way to sign in |
| `/auth/introspect` | None | Removed |
| `/micropub`, `/media` | The same, but it accepts only DPoP tokens | **Blocks the move** for apps such as Quill, which use Bearer tokens |
| `/microsub` | The same, but only DPoP tokens. It polls each hour, not each 15 minutes | As for Micropub |
| `/webmention` | The same. No limit for each address | Received webmentions are the same data |
| `/websub` | The same | The topics change |
| `/api/v1`, `/api/v2`, `/oauth/*` (Mastodon apps) | None. The app's catalog lists it, but the template has no code for it | **Blocks the move**: Mastodon apps would stop |
| `/.well-known/host-meta` | None. In the catalog only | Removed. [No current fediverse server needs it](https://github.com/Anglesite/Anglesite/issues/1242) |
| `/oidc/*`, `/profile/card` | `/oidc/*`, but nothing serves `/profile/card` | Make `/profile/card` a static file |
| `/pod`, `/dav` | The same paths, but one pod at the site's root | The present pods stay stored, and nothing shows them |
| `/storage`, `/webauthn`, `/credentials`, `/xrpc` | None. In the catalog only | For tests only. Removed, unless DWK wants them |
| Posts at `/posts/<slug>`, shown at once | The app pulls new posts into git, and they show after the next publish | A different way to publish. There are no public posts now |
| Webmentions put in the page by the Worker | The app pulls them into git (`data/interactions/`) | The component on the page changes |
| Outgoing webmentions, fediverse replies on posts (cron) | The app does this, not a cron | It occurs when the app is open |

## Steps

Each step is a different change. Do not start one before the one above it is live and tested.

1. **Anglesite.** Add what "Blocks the move" above names, and let the app take over a Worker that
   exists: its name, D1 database, bucket and queues. Merged on December 24, and not yet tested on a live
   site.
2. **The code.** [What changes](#step-2-what-changes) is below. Replace `worker/` here with the
   template's, and keep `cloudflare.config.ts` and `worker.ts`, which becomes a small entry point for
   the template's `worker/worker.ts`. Workers Builds continues to publish. Keep all five Durable Object
   classes in the code and in `exports`, also those that nothing uses.
3. **The app publishes.** Turn off Workers Builds, then publish from Anglesite. This must wait for
   [Anglesite's change to `cf`](https://github.com/Anglesite/Anglesite/issues/2081): this Worker uses
   `exports`, and Cloudflare
   [does not let it go back](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#constraints-and-limitations)
   to the `migrations` that the app writes now. Here the signing key changes.
4. **Clean up.** Delete the classes, secrets, queue and bucket that nothing uses. A deleted class
   [loses its data permanently](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#delete-a-durable-object-class).

### Step 2: what changes

**Stays the same:** the actor's address, document, keys and followers, posts, webmentions, feeds, the
tokens of the apps that are signed in now, push notifications, and all addresses under `/api/`, `/oauth/`,
`/oidc/`, `/micropub`, `/microsub`, `/webmention` and `/websub`.

**Changes:**

- The owner signs in with a password (`INDIEAUTH_OWNER_PASSWORD`), not with Cloudflare Access.
- IndieAuth moves from `/auth/authorize`, `/auth/token` and `/auth/revocation` to `/authorize`, `/token` and
  `/revocation`. An app finds the new address at its next sign-in.
- Mastodon apps show the name of the server as "David W. Keith", with no contact address.
- `/pod` and `/dav` show one new, empty pod. Only a Solid-OIDC token opens `/pod`, not `OWNER_TOKEN`.

**Stops:** `/storage`, `/webauthn`, `/credentials`, `/xrpc`, `/auth/introspect`, `/.well-known/host-meta`,
`/admin/init`, `/webmention/send` and `/webmention-qa-source`. Their data stays until step 4.

**Before the merge,** which deploys it:

1. Test Anglesite's Worker on a small site.
2. Make a strong password in a password manager, and set it as the secret `INDIEAUTH_OWNER_PASSWORD`.
   `CLAUDE.md` has the command. Without it, no app can sign in, and the Mastodon API and
   `/authorize_interaction` answer `503`, also for apps that are signed in.
3. Write down the D1 bookmark and the ID of the live version, as [below](#how-to-undo-a-step).

Do these three before the merge, not after it. On December 24, 2026 a merge without the password
([#139](https://github.com/davidwkeith/dwk.io/pull/139)) stopped the Mastodon API, and
[#140](https://github.com/davidwkeith/dwk.io/pull/140) took it back.

**After the merge,** first sign in at `/authorize_interaction`: a Preview has no password, so it does not test
the sign-in. Then do the tests below. When they pass, delete the Cloudflare Access app for `/auth/login`.
The secrets `OWNER_TOKEN`, `INTROSPECTION_TOKEN`, `ATPROTO_*`, `VC_SIGNING_KEY`, `AP_PRIVATE_KEY`,
`AP_PUBLIC_KEY` and `AP_PUBLISH_TOKEN` have no use, but keep them until step 4: the version before needs
some of them.

## Tests before a step is live

- `test/identity.test.ts` must pass with no change. It checks the actor's address, key address, inboxes,
  handle, join date, WebFinger answer and old account, the followers stored under that address, and the redirect
  from `www`. It uses only `worker.ts`, so it passed with the old Worker and with the new one.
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
