/**
 * The feeds that DWK follows and shares with everyone:
 * `/.well-known/following.opml` (https://followspec.org). The folders and the
 * order are those of NetNewsWire; the feeds without a folder come first.
 * Subscriptions can show private interests: add a feed only when DWK says that
 * it can be public.
 */
export interface FollowedFeed {
  /** The name that a feed reader shows. */
  name: string;
  /** The Atom or RSS feed. */
  feed: string;
  /** The page that the feed belongs to. */
  page: string;
}

export interface FeedFolder {
  /** Absent for the feeds that are not in a folder. */
  folder?: string;
  feeds: FollowedFeed[];
}

export const following: FeedFolder[] = [
  {
    feeds: [
      { name: 'Absurdly Optimized', feed: 'https://www.absurdlyoptimized.com/feed.xml', page: 'https://www.absurdlyoptimized.com/' },
      { name: 'Anthropocene', feed: 'https://www.anthropocenemagazine.org/feed/', page: 'https://www.anthropocenemagazine.org/' },
      { name: 'Chris Burnell', feed: 'https://chrisburnell.com/feed.xml', page: 'https://chrisburnell.com/' },
      { name: 'COYOTE', feed: 'https://www.coyotemedia.org/latest/rss/', page: 'https://www.coyotemedia.org/' },
      { name: 'Design Issues for the World Wide Web', feed: 'https://www.w3.org/DesignIssues/rss-feed.xml', page: 'https://www.w3.org/DesignIssues/' },
      { name: 'Dissent Magazine', feed: 'https://www.dissentmagazine.org/online-articles/feed/', page: 'https://dissentmagazine.org/online-articles/' },
      { name: 'Effective Altruism Forum', feed: 'https://forum.effectivealtruism.org/feed.xml', page: 'https://forum.effectivealtruism.org/' },
      { name: 'Fight for the Future', feed: 'https://www.fightforthefuture.org/news/feed.xml', page: 'https://www.fightforthefuture.org/' },
      { name: 'Geese Magazine', feed: 'https://www.geesemag.com/feed.xml', page: 'https://www.geesemag.com/articles/' },
      { name: 'Hypercritical', feed: 'https://hypercritical.co/feeds/main', page: 'https://hypercritical.co/' },
      { name: 'JAG’s Workshop', feed: 'https://jagsworkshop.com/rss/', page: 'https://jagsworkshop.com/' },
      { name: 'Knowable Magazine', feed: 'https://knowablemagazine.org/rss', page: 'https://knowablemagazine.org/' },
      { name: 'LessWrong', feed: 'https://www.lesswrong.com/feed.xml?view=curated-rss', page: 'https://www.lesswrong.com/' },
      { name: 'LOW←TECH MAGAZINE', feed: 'https://solar.lowtechmagazine.com/index.xml', page: 'https://solar.lowtechmagazine.com/' },
      { name: 'More Perfect Union', feed: 'https://perfectunion.us/feed/', page: 'https://perfectunion.us/' },
      { name: 'PortSwigger Research', feed: 'https://portswigger.net/research/rss', page: 'https://portswigger.net/research' },
      { name: 'The Data Drop', feed: 'https://sheets.works/feed.xml', page: 'https://sheets.works/data-viz' },
      { name: 'The Tech Policy Press Podcast', feed: 'https://feeds.captivate.fm/techpolicypress/', page: 'https://techpolicy.press/' },
      { name: 'Worse on Purpose', feed: 'https://rss.beehiiv.com/feeds/J17ICFTI1f.xml', page: 'https://www.worseonpurpose.com/' },
      { name: 'xkcd', feed: 'https://xkcd.com/rss.xml', page: 'https://xkcd.com/' },
    ],
  },
  {
    folder: 'Apple',
    feeds: [
      { name: 'Basic Apple Guy', feed: 'https://basicappleguy.com/basicappleblog?format=rss', page: 'https://basicappleguy.com/' },
      { name: 'MacRumors', feed: 'https://feeds.macrumors.com/MacRumors-All', page: 'https://www.macrumors.com/' },
      { name: 'TidBITS', feed: 'https://tidbits.com/feed/', page: 'https://tidbits.com/' },
      { name: 'WebKit', feed: 'https://webkit.org/feed', page: 'https://webkit.org/' },
    ],
  },
  {
    folder: 'Blogs',
    feeds: [
      { name: '2389 Research, Inc', feed: 'https://2389.ai/index.xml', page: 'https://2389.ai/' },
      { name: 'Adam Aaronson', feed: 'https://aaronson.org/feed.xml', page: 'https://aaronson.org/' },
      { name: 'Adjacent to Greatness | Scott Knaster | Substack', feed: 'https://scottknaster.substack.com/feed', page: 'https://scottknaster.substack.com/' },
      { name: 'Alex Cash', feed: 'https://alex.cash/feed.xml', page: 'https://alex.cash/' },
      { name: 'Amateur Technology', feed: 'https://davidlang.substack.com/feed', page: 'https://davidlang.substack.com/' },
      { name: 'AttributedStrings', feed: 'https://www.attributedstrings.com/rss/', page: 'https://www.attributedstrings.com/' },
      { name: 'Christian Selig', feed: 'https://christianselig.com/index.xml', page: 'https://christianselig.com/' },
      { name: 'Cybercultural: Internet History and Its Impact on Our Culture', feed: 'https://cybercultural.com/feed.xml', page: 'https://cybercultural.com/' },
      { name: 'Democracy Americana', feed: 'https://steady.page/democracyamericana/rss', page: 'https://steady.page/democracyamericana' },
      { name: 'Future Distributors – Distributing the Future since 1983', feed: 'https://www.futuredistributors.com/feed/', page: 'https://www.futuredistributors.com/' },
      { name: 'Hackaday | Fresh Hacks Every Day', feed: 'https://hackaday.com/feed/', page: 'https://hackaday.com/' },
      { name: 'Julia Evans', feed: 'https://jvns.ca/atom.xml', page: 'https://jvns.ca/' },
      { name: 'kottke.org', feed: 'https://feeds.kottke.org/main', page: 'https://kottke.org/' },
      { name: 'Make: on Substack', feed: 'https://makezine.substack.com/feed', page: 'https://makezine.substack.com/' },
      { name: 'National Tech Committee', feed: 'https://tech.dsausa.org/feed/', page: 'https://tech.dsausa.org/' },
      { name: 'Oh Bother...', feed: 'https://altonbrown.com/feed/', page: 'https://altonbrown.com/' },
      { name: 'Pairadocs Farm', feed: 'https://pairadocs.farm/rss.xml', page: 'https://pairadocs.farm/' },
      { name: 'Parakeet', feed: 'https://parakeet.co/feed.xml', page: 'https://parakeet.co/' },
      { name: 'Stories Told by Morgan Gold', feed: 'https://morgangold.substack.com/feed', page: 'https://morgangold.substack.com/' },
      { name: 'Superbetsy', feed: 'https://www.superbetsy.com/3/feed', page: 'https://www.superbetsy.com/blog' },
      { name: 'The Equation', feed: 'https://blog.ucs.org/feed/', page: 'https://blog.ucs.org/' },
      { name: 'The Obsessor', feed: 'https://www.theobsessor.com/rss/', page: 'https://www.theobsessor.com/' },
      { name: 'The Pudding', feed: 'https://pudding.cool/rss.xml', page: 'https://pudding.cool/' },
      { name: 'Thoughts of Thinkymeat', feed: 'https://thinkymeat.neocities.org/feed.xml', page: 'https://thinkymeat.neocities.org/' },
      { name: 'Unsung', feed: 'https://unsung.aresluna.org/feed.xml', page: 'https://unsung.aresluna.org/' },
      { name: 'Wait But Why', feed: 'https://waitbutwhy.com/feed', page: 'https://waitbutwhy.com/' },
      { name: 'Where That Leads', feed: 'https://www.wherethatleads.com/rss/', page: 'https://www.wherethatleads.com/' },
    ],
  },
  {
    folder: 'Food',
    feeds: [
      { name: 'CrimethInc.', feed: 'https://crimethinc.com/feed', page: 'https://crimethinc.com/' },
      { name: 'Eater - All', feed: 'https://www.eater.com/rss/index.xml', page: 'https://www.eater.com/' },
      { name: 'Edible San Francisco', feed: 'https://ediblesanfrancisco.com/feed/', page: 'https://ediblesanfrancisco.com/' },
    ],
  },
  {
    folder: 'Local',
    feeds: [
      { name: '3MULES.COM', feed: 'https://3mules.com/feed/', page: 'https://3mules.com/' },
      { name: 'CalMatters', feed: 'https://calmatters.org/feed/', page: 'https://calmatters.org/' },
      { name: 'Local News Matters', feed: 'https://localnewsmatters.org/feed/', page: 'https://localnewsmatters.org/' },
      { name: 'News - Silicon Valley Bicycle Coalition', feed: 'https://bikesiliconvalley.org/news?format=rss', page: 'https://bikesiliconvalley.org/news/' },
      { name: 'San Jose Inside', feed: 'https://www.sanjoseinside.com/feed/', page: 'https://www.sanjoseinside.com/' },
      { name: 'San José Spotlight', feed: 'https://sanjosespotlight.com/feed/', page: 'https://sanjosespotlight.com/' },
      { name: 'The Bold Italic', feed: 'https://www.thebolditalic.com/rss/', page: 'https://www.thebolditalic.com/' },
      { name: 'The Silicon Valley Voice', feed: 'https://www.svvoice.com/feed/', page: 'https://www.svvoice.com/' },
    ],
  },
  {
    folder: 'News',
    feeds: [
      { name: 'CA Programs Feed', feed: 'https://programs.dsireusa.org/rss/state/6', page: 'https://programs.dsireusa.org/' },
      { name: 'Democratic Left', feed: 'https://democraticleft.dsausa.org/feed/', page: 'https://democraticleft.dsausa.org/' },
      { name: 'Democratic Left Archive - Democratic Socialists of America (DSA)', feed: 'https://www.dsausa.org/democratic-left/feed/', page: 'https://www.dsausa.org/democratic-left/' },
      { name: 'Our World in Data', feed: 'https://ourworldindata.org/atom.xml', page: 'https://ourworldindata.org/' },
      { name: 'ProPublica', feed: 'https://www.propublica.org/feeds/propublica/main', page: 'https://www.propublica.org/' },
      { name: 'Quanta Magazine', feed: 'https://www.quantamagazine.org/feed', page: 'https://www.quantamagazine.org/' },
      { name: 'The Markup - All Stories', feed: 'https://themarkup.org/feeds/rss.xml', page: 'https://themarkup.org/' },
      { name: 'Vox - All', feed: 'https://www.vox.com/rss/index.xml', page: 'https://www.vox.com/' },
    ],
  },
  {
    folder: 'Tech',
    feeds: [
      { name: 'Ars Technica', feed: 'http://feeds.arstechnica.com/arstechnica/index/', page: 'https://arstechnica.com/' },
      { name: 'Building ActivityPub', feed: 'https://activitypub.ghost.org/rss/', page: 'https://activitypub.ghost.org/' },
      { name: 'Crazy Stupid Tech', feed: 'https://crazystupidtech.com/rss', page: 'https://crazystupidtech.com/' },
      { name: 'Disconnect', feed: 'https://www.disconnect.blog/feed', page: 'https://disconnect.blog/' },
      { name: 'Events - CHM', feed: 'https://computerhistory.org/events/feed', page: 'https://computerhistory.org/events/' },
      { name: 'Fershad Irani', feed: 'https://fershad.com/feed.xml', page: 'https://fershad.com/' },
      { name: 'Freethink', feed: 'https://www.freethink.com/feed/all', page: 'https://www.freethink.com/' },
      { name: 'inessential.com', feed: 'https://inessential.com/xml/rss.xml', page: 'https://inessential.com/' },
      { name: 'Internet Archive Blogs', feed: 'https://blog.archive.org/feed/', page: 'https://blog.archive.org/' },
      { name: 'Latent.Space | Substack', feed: 'https://www.latent.space/feed', page: 'https://latent.space/' },
      { name: 'Mastodon Blog', feed: 'https://blog.joinmastodon.org/index.xml', page: 'https://blog.joinmastodon.org/' },
      { name: 'One Useful Thing', feed: 'https://www.oneusefulthing.org/feed', page: 'https://www.oneusefulthing.org/' },
      { name: 'Original Prusa 3D Printers', feed: 'https://blog.prusa3d.com/feed/', page: 'https://blog.prusa3d.com/' },
      { name: 'Simon Willison’s Weblog', feed: 'https://simonwillison.net/atom/everything/', page: 'https://simonwillison.net/' },
      { name: 'Skeuomorphic Design: Lessons from Apple\'s Golden Era', feed: 'https://skeuomorphic.design/feed', page: 'https://skeuomorphic.design/' },
      { name: 'Swift.org', feed: 'https://www.swift.org/atom.xml', page: 'https://www.swift.org/' },
      { name: 'Techmeme', feed: 'https://www.techmeme.com/feed.xml', page: 'https://www.techmeme.com/' },
      { name: 'The Cloudflare Blog', feed: 'https://blog.cloudflare.com/rss/', page: 'https://blog.cloudflare.com/' },
      { name: 'The Future is NOT Self-Hosted', feed: 'https://www.drewlyton.com/rss/', page: 'https://www.drewlyton.com/' },
      { name: 'The Pragmatic Engineer | Gergely Orosz | Substack', feed: 'https://newsletter.pragmaticengineer.com/feed', page: 'https://newsletter.pragmaticengineer.com/' },
      { name: 'Tools – OpenAlternative', feed: 'https://openalternative.co/rss.xml', page: 'https://openalternative.co/' },
    ],
  },
  {
    folder: 'Urban Infrastructure',
    feeds: [
      { name: 'Bike to Everything', feed: 'https://biketoeverything.com/feed/', page: 'https://biketoeverything.com/' },
      { name: 'Parking Reform Network', feed: 'https://parkingreform.org/feed/', page: 'https://parkingreform.org/' },
    ],
  },
  {
    folder: 'WebDev',
    feeds: [
      { name: 'Green Software Foundation', feed: 'https://greensoftware.foundation/rss.xml', page: 'https://greensoftware.foundation/' },
      { name: 'Green Web Foundation', feed: 'https://www.thegreenwebfoundation.org/feed/', page: 'https://www.thegreenwebfoundation.org/' },
      { name: 'Mayank', feed: 'https://blog.mayank.co/rss.xml', page: 'https://blog.mayank.co/' },
    ],
  },
];
