export const site = {
  title: "DWK's Cyber Home",
  description: "David W. Keith's personal website.",
  url: "https://dwk.io",
  language: "en",
  fediverseCreator: "@dwk@dwk.io",
  copyright: `CC-BY-4.0 David W. Keith ${new Date().getFullYear()}`,
  rating: "general",
  colorScheme: { content: "dark light" },
  hasNavigation: true,
  logo: {
    src: "/img/memoji.png",
    alt: "Memoji of DWK's head",
  },
  defaultOgImage: "/img/memoji.png",
  // WebSub hub; the home page, the feeds, and /posts/ are its topics (site-worker/config.ts).
  hub: "https://dwk.io/websub",
  headLinks: [
    // Served by @dwk/indieauth in Anglesite's Worker (worker/).
    { rel: "indieauth-metadata", href: "https://dwk.io/.well-known/oauth-authorization-server" },
    { rel: "authorization_endpoint", href: "https://dwk.io/authorize" },
    { rel: "token_endpoint", href: "https://dwk.io/token" },
    // Served by the other @dwk packages there.
    { rel: "webmention", href: "https://dwk.io/webmention" },
    { rel: "micropub", href: "https://dwk.io/micropub" },
    { rel: "microsub", href: "https://dwk.io/microsub" },
    { rel: "code-repository", href: "https://github.com/davidwkeith/dwk.io.git" },
    { rel: "content-repository", href: "https://github.com/davidwkeith/dwk.io.git" },
    { rel: "issues", href: "https://github.com/davidwkeith/dwk.io/issues" },
    { rel: "code-license", href: "https://opensource.org/license/isc-license-txt" },
    { rel: "content-license", href: "https://spdx.org/licenses/CC-BY-4.0.html" },
    { rel: "donation", href: "https://www.buymeacoffee.com/davidwkeith" },
    { rel: "root", href: "https://dwk.io/" },
  ],
  social: {
    blog: "https://pulletsforever.com",
    bluesky: "https://bsky.app/profile/dwk.io",
    facebook: "https://www.facebook.com/davidwkeith",
    github: "https://github.com/davidwkeith",
    gitlab: "https://gitlab.com/davidwkeith",
    keybase: "https://keybase.io/dwkeith",
    linkedin: "https://www.linkedin.com/in/davidwkeith",
    reddit: "https://www.reddit.com/user/dwkeith",
    email: "mailto:me@dwk.io",
  },
  identity: {
    securityContact: "mailto:security@dwk.io",
    // OpenPGP key that signs security.txt; each entry becomes an RFC 9116 Encryption: field.
    securityEncryption: [
      "https://keys.openpgp.org/vks/v1/by-fingerprint/DFE7AF6BB47A3B7580F50C1D2D75DC350399F54C",
      "https://keybase.io/dwkeith/pgp_keys.asc?fingerprint=dfe7af6bb47a3b7580f50c1d2d75dc350399f54c",
    ],
    // The self-hosted ActivityPub actor (site-worker/env.ts), `@dwk@dwk.io`.
    fediverse: {
      handle: "dwk",
      // The name, bio, links and header here, and the avatar (`schema.author.image`), are the
      // starting values: one that is changed in a Mastodon app is stored with the actor, and
      // wins (`editableProfile`, worker/worker.ts).
      bio: "<p>Former engineer at Apple, Nest, Google, and Tara AI. Now supporting AP CS education, non-profits, leftist political candidates, and open source.</p><p>AI is a tool exploited by capitalists. Don’t hate the tool; hate the system.</p>",
      // Banner on the Mastodon profile, 1500×500.
      header: "https://dwk.io/img/fediverse-header.webp",
      gravatar: "https://gravatar.com/pleasantlyd3d4dc66b9",
      // Accounts this actor migrated from: Mastodon's `Move` requires the
      // origin's actor IRI here before it redirects followers.
      alsoKnownAs: ["https://xn--4t8h.dwk.io/users/dwk"],
    },
    nostr: { handle: "dwk", pubkey: "096a5ff28249cae96026c34167163991fb6e9729fe6257c688b40fa7e684698c" },
    atprotoDid: "did:plc:rxtknc5m5ixmscnq3xdamqxc",
    didDocument: {
      services: [
        { id: "website", type: "LinkedDomains", endpoint: "https://dwk.io" },
        { id: "bluesky", type: "LinkedDomains", endpoint: "https://bsky.app/profile/dwk.io" },
      ],
    },
  },
} as const;

/**
 * The home page's address. Its trailing slash matters: programs that compare
 * addresses as text (Mastodon's rel="me" check, microformats parsers) treat
 * `https://dwk.io` as a different one. `site.url` is the origin, for building
 * other addresses and for values that are origins.
 */
export const homeUrl = `${site.url}/`;
