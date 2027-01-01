// Each mounted @dwk package's config, built from `site.ts` and the Worker's
// bindings (no package reads env directly — spec/composition-contract.md in
// davidwkeith/workers). One function per package, so a missing secret only
// disables the mount that needs it (see `worker/mounts.ts`).
import { remoteInteractionLinks, type ActivityPubConfig, type RemoteInteractionOptions } from "@dwk/activitypub";
import type { AtprotoPdsConfig } from "@dwk/atproto-pds";
import type { HostMetaConfig } from "@dwk/host-meta";
import type { IndieAuthConfig } from "@dwk/indieauth";
import { consoleLogger } from "@dwk/log";
import type { MastodonApiConfig } from "@dwk/mastodon-api";
import { FEDIVERSE_TARGET_UID, type MicropubConfig } from "@dwk/micropub";
import type { MicrosubConfig } from "@dwk/microsub";
import { parseScopes, remoteStorageLink, type RemoteStorageConfig } from "@dwk/remotestorage";
import type { Jwk, SolidOidcConfig } from "@dwk/solid-oidc";
import type { SolidPodConfig, SolidPodWebdavConfig } from "@dwk/solid-pod";
import type { VcConfig } from "@dwk/vc";
import type { WebAuthnConfig } from "@dwk/webauthn";
import type { ResourceRecord, WebfingerConfig } from "@dwk/webfinger";
import type { WebmentionConfig } from "@dwk/webmention";
import type { WebSubConfig } from "@dwk/websub";
import { schema } from "../src/data/schema";
import { homeUrl, site } from "../src/data/site";
import type { Env } from "./env";
import { mcpScopeNames } from "./mcp-access";
import { generatePostUrl } from "./posts";
import { isSignedIn, notAuthorized, signLoginRequest, verifyConsent, type GrantRequest } from "./login";
import { hasBearer, isOwner } from "./owner";

export const logger = consoleLogger({ minLevel: "info" });

/**
 * Local part of the owner's `acct:` handle (`@dwk@dwk.io`) and the self-hosted
 * ActivityPub actor's username.
 */
export const USERNAME = site.identity.fediverse.handle;

/**
 * The actor's join date: the first version of this Worker with the `@dwk`
 * packages. Not midnight UTC, which an app in California shows as the day before.
 */
const JOINED = "2026-10-21T17:03:01.000Z";

export const host = new URL(site.url).host;
/** The owner's IndieAuth profile URL. */
export const me = homeUrl;
/** The owner's WebID (owner of the Solid pod); served from `/profile/card`. */
export const ownerWebId = `${site.url}/profile/card#me`;
export const owner = { email: site.social.email.replace(/^mailto:/, ""), me, webid: ownerWebId, issuer: site.url };

export const auth = {
  authorize: `${site.url}/auth/authorize`,
  token: `${site.url}/auth/token`,
  revocation: `${site.url}/auth/revocation`,
  introspection: `${site.url}/auth/introspect`,
  login: `${site.url}/auth/login`,
  /** Mastodon-app OAuth (served by @dwk/mastodon-api). */
  mastodonAuthorize: `${site.url}/oauth/authorize`,
};

/**
 * The Solid-OIDC provider (@dwk/solid-oidc), under `/oidc` so its authorize and
 * token endpoints stay clear of IndieAuth's. The issuer is the site origin,
 * which the WebID profile names as its `solid:oidcIssuer`.
 */
export const oidc = {
  issuer: site.url,
  mountPath: "/oidc",
  authorize: `${site.url}/oidc/authorize`,
  token: `${site.url}/oidc/token`,
  jwks: `${site.url}/oidc/jwks`,
  discovery: `${site.url}/.well-known/openid-configuration`,
};

/**
 * Where another fediverse site sends the owner to follow an account from here.
 * It is the path Mastodon uses when WebFinger gives no template.
 */
export const interaction = `${site.url}/authorize_interaction`;

export const actorIri = `${site.url}/users/${USERNAME}`;

/** Thrown when a mount's required secret is unset; the mount answers 503. */
export class NotConfiguredError extends Error {
  constructor(readonly binding: string) {
    super(`missing secret ${binding}`);
    this.name = "NotConfiguredError";
  }
}

function requireSecret<K extends keyof Env & string>(env: Env, name: K): NonNullable<Env[K]> {
  const value = env[name];
  if (value === undefined || value === null || value === "") throw new NotConfiguredError(name);
  return value as NonNullable<Env[K]>;
}

// ---------------------------------------------------------------------------
// Discovery

// The owner's handle (`@dwk@dwk.io`): the self-hosted ActivityPub actor plus
// remoteStorage discovery for the `/storage/<USERNAME>` account. The site's
// URLs resolve to it too, so IndieWeb profiles discover the actor.
const ownerAccount: ResourceRecord = {
  subject: `acct:${USERNAME}@${host}`,
  aliases: [actorIri],
  links: [
    { rel: "http://webfinger.net/rel/profile-page", type: "text/html", href: me },
    { rel: "self", type: "application/activity+json", href: actorIri },
    ...remoteInteractionLinks(interaction),
    remoteStorageLink({ storageRoot: `${site.url}/storage/${USERNAME}`, authEndpoint: auth.authorize }),
  ],
};

export const webfinger: WebfingerConfig = {
  resources: {
    [`acct:${USERNAME}@${host}`]: ownerAccount,
    [actorIri]: ownerAccount,
    [site.url]: ownerAccount,
    [me]: ownerAccount,
  },
  logger,
};

export const hostMeta: HostMetaConfig = { webfingerUrl: `${site.url}/.well-known/webfinger`, logger };

// ---------------------------------------------------------------------------
// Identity

/** Scopes the IndieAuth server issues: Micropub's, Microsub's, and those of the MCP server. */
const scopesSupported = ["profile", "email", "create", "update", "delete", "media", "read", "follow", "mute", "block", "channels", ...mcpScopeNames];

/**
 * Most Micropub and Microsub clients, and all MCP ones, can't do DPoP, so a token request without
 * a proof gets an unbound Bearer token, carrying only these resource scopes;
 * one with a proof is still DPoP-bound. Clients like Quill never refresh, so
 * tokens live 30 days (revocable at /auth/revocation; the Bearer lifetime may
 * not exceed the access-token one).
 */
const TOKEN_LIFETIME_SECONDS = 30 * 24 * 60 * 60;
const bearerTokens = { lifetimeSeconds: TOKEN_LIFETIME_SECONDS, scopes: scopesSupported.filter((s) => s !== "profile" && s !== "email") };

export function indieauth(env: Env): IndieAuthConfig {
  return {
    baseUrl: site.url,
    authorizationEndpoint: auth.authorize,
    tokenEndpoint: auth.token,
    revocationEndpoint: auth.revocation,
    scopesSupported,
    accessTokenLifetimeSeconds: TOKEN_LIFETIME_SECONDS,
    bearerTokens,
    // Token introspection (IndieAuth §6.1) for resource servers elsewhere, which
    // authenticate with the INTROSPECTION_TOKEN bearer. Served and advertised
    // only when that secret is set.
    ...(env.INTROSPECTION_TOKEN
      ? { introspectionEndpoint: auth.introspection, authorizeIntrospection: (req: Request) => hasBearer(req, env.INTROSPECTION_TOKEN) }
      : {}),
    // Claude Code and other MCP apps name themselves by the address of a JSON document,
    // which lists where the answer can go, also at `http://localhost`. The server reads
    // it. The consent page (worker/login.ts) has to show the host of that address, and a
    // warning for localhost: any program there can use the name of another app.
    clientIdMetadataDocuments: true,
    // Only issue tokens for resource servers on this site.
    resourceIndicatorPolicy: (resource) => new URL(resource).origin === site.url,
    // The owner signs in at /auth/login behind Cloudflare Access (worker/login.ts);
    // the approval comes back as a signed consent token.
    async approveAuthorization(req, httpRequest) {
      const url = new URL(httpRequest.url);
      const consent = url.searchParams.get("consent");
      if (consent && (await verifyConsent(env, consent, req, "indieauth"))) {
        return {
          me,
          scopes: req.scopes,
          profile: {
            name: schema.author.name,
            url: me,
            photo: schema.author.image,
            ...(req.scopes.includes("email") ? { email: owner.email } : {}),
          },
        };
      }
      url.searchParams.delete("consent");
      url.searchParams.set("flow", "indieauth");
      url.searchParams.set("login", await signLoginRequest(env, req, "indieauth"));
      return Response.redirect(`${auth.login}${url.search}`, 302);
    },
    logger,
  };
}

// ---------------------------------------------------------------------------
// IndieWeb publishing and reading

/**
 * `siteFetch` carries the syndication request to the actor's publish endpoint
 * (worker/mounts.ts): a Worker on a Custom Domain can't `fetch` its own
 * hostname (Cloudflare answers 522), so it never goes over the network.
 */
export function micropub(env: Env, siteFetch?: typeof fetch): MicropubConfig {
  const publishToken = env.ACTIVITYPUB_PUBLISH_TOKEN;
  return {
    baseUrl: site.url,
    me,
    generatePostUrl,
    // Accept the IndieAuth server's Bearer tokens (`bearerTokens` above).
    acceptBearerTokens: true,
    syndicateTo: [{ uid: FEDIVERSE_TARGET_UID, name: `@${USERNAME}@${host}` }],
    // Micropub → fediverse syndication rides the actor's owner publish
    // endpoint, so it is only on when that endpoint is (same token).
    ...(publishToken
      ? { fediverse: { publishUrl: `${actorIri}/publish`, publishToken, ...(siteFetch ? { fetch: siteFetch } : {}) } }
      : {}),
    logger,
  };
}

export const microsub: MicrosubConfig = { baseUrl: site.url, me, acceptBearerTokens: true, logger };

export const webmention: WebmentionConfig = { baseUrl: site.url, logger };

export const websub: WebSubConfig = {
  baseUrl: site.url,
  hubUrl: site.hub,
  // The site's feeds are the topics this hub distributes.
  allowedTopics: [me, `${site.url}/feed.xml`, `${site.url}/feed.json`, `${site.url}/posts/`],
  logger,
};

// ---------------------------------------------------------------------------
// Fediverse

export function activitypub(env: Env): ActivityPubConfig {
  return {
    baseUrl: site.url,
    actor: {
      username: USERNAME,
      name: schema.author.name,
      summary: site.identity.fediverse.bio,
      icon: schema.author.image,
      image: site.identity.fediverse.header,
      url: me,
      discoverable: true,
      // The same join date for the apps of people on other servers.
      published: JOINED,
      // The Mastodon account this actor is the `Move` target of.
      alsoKnownAs: site.identity.fediverse.alsoKnownAs,
      // The old Mastodon account's profile fields. Mastodon shows a link verified when
      // the page it names links back to `url` with rel="me" (the site's footer does) and
      // the link's text equals its href.
      fields: [
        { name: "Me", value: me },
        { name: "Blog", value: site.social.blog },
        { name: "Gravatar", value: site.identity.fediverse.gravatar },
        { name: "Keybase", value: site.social.keybase },
      ],
    },
    publicKeyPem: requireSecret(env, "ACTIVITYPUB_PUBLIC_KEY_PEM"),
    privateKeyPem: env.ACTIVITYPUB_PRIVATE_KEY_PEM,
    // FEP-8b32: deliveries also carry an eddsa-jcs-2022 proof, verifiable after forwarding.
    ...(env.ACTIVITYPUB_INTEGRITY_KEY ? { integrityKey: JSON.parse(env.ACTIVITYPUB_INTEGRITY_KEY) as JsonWebKey } : {}),
    // A mention, like, boost or new follower also reaches a Mastodon app that is closed. The
    // subscriptions are in AUTH_DB. Each push service that an app chooses can read `contact`.
    ...(env.WEB_PUSH_KEY ? { webPush: { privateKey: JSON.parse(env.WEB_PUSH_KEY) as JsonWebKey, contact: me } } : {}),
    publishToken: env.ACTIVITYPUB_PUBLISH_TOKEN,
    // The owner can change the name, the bio, the fields, the avatar (`icon`) and the
    // header (`image`) above in a Mastodon app. A change is stored with the actor
    // and wins over the value here.
    editableProfile: true,
    logger,
  };
}

/**
 * The remote-follow page shows on the login path, the only one that Cloudflare
 * Access guards. `/authorize_interaction` sends the browser there, with
 * `flow=interaction` to keep it apart from the OAuth sign-ins.
 */
export function remoteInteraction(env: Env): Omit<RemoteInteractionOptions, "config" | "actor"> {
  return {
    signingKey: env.TOKEN_SIGNING_KEY,
    async authenticateOwner(request) {
      const url = new URL(request.url);
      if (url.pathname === new URL(auth.login).pathname) return (await isSignedIn(request, env, owner)) || notAuthorized();
      url.searchParams.set("flow", "interaction");
      return Response.redirect(`${auth.login}${url.search}`, 303);
    },
  };
}

export function mastodonApi(env: Env): Omit<MastodonApiConfig, "backend"> {
  return {
    baseUrl: site.url,
    instance: { title: site.title, description: site.description, contactEmail: owner.email, languages: [site.language] },
    account: {
      username: USERNAME,
      displayName: schema.author.name,
      note: site.identity.fediverse.bio,
      url: me,
      avatar: schema.author.image,
      header: site.identity.fediverse.header,
      // Without it clients render the epoch.
      createdAt: JOINED,
    },
    // An app that the owner approved with the `write` or `follow` scope can post (also
    // a poll, or at a later time), reply, edit, delete, pin, vote, like, boost, bookmark,
    // follow, mute, block (also a whole server) and report as @dwk@dwk.io, and keep lists
    // and filters. A Note that a site post was syndicated to is not the app's to
    // edit or delete (422). With the `MEDIA` bucket, it can also post pictures and change
    // the avatar and the header.
    allowWrites: true,
    // Same Access-guarded login as IndieAuth, under its own flow name so a
    // consent token from one flow can never approve the other.
    async approveAuthorization(req, httpRequest) {
      const url = new URL(httpRequest.url);
      const grant: GrantRequest = {
        clientId: req.clientId,
        redirectUri: req.redirectUri,
        state: req.state ?? "",
        codeChallenge: "",
        scopes: req.scopes,
        resources: [],
      };
      const consent = url.searchParams.get("consent");
      if (consent && (await verifyConsent(env, consent, grant, "mastodon"))) return { approved: true };
      url.searchParams.delete("consent");
      url.searchParams.set("flow", "mastodon");
      url.searchParams.set("login", await signLoginRequest(env, grant, "mastodon"));
      return Response.redirect(`${auth.login}${url.search}`, 302);
    },
  };
}

export function solidOidc(env: Env): SolidOidcConfig {
  return {
    issuer: oidc.issuer,
    mountPath: oidc.mountPath,
    signingKey: JSON.parse(requireSecret(env, "OIDC_SIGNING_KEY")) as Jwk,
    // Same Access-guarded login again, under its own flow name. The package has
    // checked that the client's Client ID Document lists the redirect_uri, or,
    // without a document, that it is on the client's own origin. Who the client is
    // stays the owner's decision, so the consent page shows it and its redirect.
    async approveAuthorization(req, httpRequest) {
      const url = new URL(httpRequest.url);
      const grant: GrantRequest = {
        clientId: req.clientId,
        redirectUri: req.redirectUri,
        state: req.state ?? "",
        codeChallenge: req.codeChallenge,
        scopes: req.scope.split(/\s+/).filter(Boolean),
        resources: [],
      };
      const consent = url.searchParams.get("consent");
      if (consent && (await verifyConsent(env, consent, grant, "solid-oidc"))) return { webid: ownerWebId, scope: req.scope };
      url.searchParams.delete("consent");
      url.searchParams.set("flow", "solid-oidc");
      url.searchParams.set("login", await signLoginRequest(env, grant, "solid-oidc"));
      return Response.redirect(`${auth.login}${url.search}`, 302);
    },
    logger,
  };
}

// ---------------------------------------------------------------------------
// Storage: the Solid pod and its WebDAV door, remoteStorage

/**
 * Owner authentication for the test surfaces: the OWNER_TOKEN bearer resolves
 * to the owner WebID.
 */
function podAuthenticate(env: Env): SolidPodConfig["authenticate"] {
  return async (request) =>
    (await isOwner(env, request)) ? { webid: ownerWebId, jti: crypto.randomUUID(), jkt: "dwk-owner" } : null;
}

export function solidPod(env: Env): SolidPodConfig {
  return { baseUrl: `${site.url}/pod`, owner: ownerWebId, authenticate: podAuthenticate(env), logger };
}

/**
 * The same `/pod`, verifying DPoP-bound Solid-OIDC access tokens from this
 * site's provider (`solidPod` above serves the OWNER_TOKEN bearer). `siteFetch`
 * carries the JWKS fetch in-process (worker/mounts.ts).
 */
export function solidPodOidc(siteFetch: typeof fetch): SolidPodConfig {
  return { baseUrl: `${site.url}/pod`, owner: ownerWebId, issuer: oidc.issuer, jwksUri: oidc.jwks, fetch: siteFetch, logger };
}

/**
 * The WebDAV door to the same `/pod`, for a file manager such as Finder: `/dav/x` is the
 * file `/pod/x`. An app password opens it, and `solidPod` is also the config that makes
 * these (`/dav-credentials`), because each pod has its own.
 */
export function webdav(env: Env): SolidPodWebdavConfig {
  return { ...solidPod(env), mountPath: "/dav" };
}

export function remotestorage(env: Env): RemoteStorageConfig {
  return {
    baseUrl: site.url,
    parsePath: (pathname) => {
      const match = /^\/storage\/([^/]+)(\/.*)?$/.exec(pathname);
      if (!match || match[1] === undefined) return null;
      return { account: decodeURIComponent(match[1]), path: match[2] ?? "/" };
    },
    // The OWNER_TOKEN bearer gets read-write on every module; anything else is
    // anonymous (public document reads only).
    authenticate: async (request) =>
      (await isOwner(env, request)) ? { scopes: parseScopes("*:rw"), subject: ownerWebId } : null,
    // The package compares the subject with the account name, and the owner's is a WebID.
    authorizeAccount: ({ subject }, account) => subject === ownerWebId && account === USERNAME,
    logger,
  };
}

// ---------------------------------------------------------------------------
// Credentials: passkeys, Verifiable Credentials, AT Protocol

export function webauthn(env: Env): WebAuthnConfig {
  return {
    rpId: host,
    rpName: site.title,
    origin: site.url,
    // Registration binds a passkey to a caller-supplied user id, so only the
    // owner may register; authentication ceremonies are open by design.
    authorize: async (operation, request) => operation.startsWith("authenticate/") || (await isOwner(env, request)),
    logger,
  };
}

export function vc(env: Env): VcConfig {
  return {
    baseUrl: site.url,
    status: { enabled: true },
    // Issuance and status updates are owner-only; verification is public.
    authorize: (_operation, request) => isOwner(env, request),
    logger,
  };
}

// did:web:dwk.io resolves to the static /.well-known/did.json (the site's
// LinkedDomains document) and /.well-known/atproto-did stays the real
// Bluesky did:plc, so this PDS is reachable at /xrpc/* for testing only.
export function atproto(env: Env): AtprotoPdsConfig {
  return {
    baseUrl: site.url,
    password: env.ATPROTO_PASSWORD,
    jwtSecret: env.ATPROTO_JWT_SECRET,
    logger,
  };
}
