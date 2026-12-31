import type { APIRoute } from 'astro';
import { following, type FollowedFeed } from '../../data/following';
import { site } from '../../data/site';
import { escapeXml } from '../../lib/xml';

const outline = ({ name, feed, page }: FollowedFeed) =>
  `<outline type="rss" text="${escapeXml(name)}" xmlUrl="${escapeXml(feed)}" htmlUrl="${escapeXml(page)}"/>`;

// FollowSpec (https://followspec.org): an OPML 2.0 subscription list
// (https://opml.org/spec2.opml#subscriptionLists). Each feed must have `type`,
// `text` and `xmlUrl`; `type="rss"` is also used for Atom. A folder is an
// outline that contains the feeds. The content type and the CORS header are in
// public/_headers.
export const GET: APIRoute = () => {
  const lines = following.flatMap(({ folder, feeds }) =>
    folder === undefined
      ? feeds.map((feed) => `    ${outline(feed)}`)
      : [`    <outline text="${escapeXml(folder)}">`, ...feeds.map((feed) => `      ${outline(feed)}`), '    </outline>']);
  return new Response(`<?xml version="1.0" encoding="utf-8"?>
<opml version="2.0">
  <head>
    <title>${escapeXml(`${site.title}: feeds I follow`)}</title>
    <ownerId>${escapeXml(`${site.url}/`)}</ownerId>
  </head>
  <body>
${lines.join('\n')}
  </body>
</opml>
`);
};
