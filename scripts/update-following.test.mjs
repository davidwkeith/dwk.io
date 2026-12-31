// Tests for update-following.mjs, with sample data. They run in Node, not in
// workerd as test/ does, because the script uses node:sqlite.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { build, chooseShows, compare, DEFAULTS, flat, looksPrivate, pick, readOpml, readShowFeed, readShows, render, Stop } from "./update-following.mjs";

// The form that NetNewsWire writes: feeds without a folder first, no document around them.
const OPML = `	<outline text="A &amp; B" title="A &amp; B" description="" type="rss" version="RSS" htmlUrl="http://a.example/" xmlUrl="http://a.example/feed?format=rss&amp;all=1"/>
	<outline text="Web" title="Web">
		<outline text="It&apos;s &lt;new&gt;" title="x" description="" type="rss" version="RSS" htmlUrl="" xmlUrl="https://new.example/feed.xml"/>
		<outline text="Members" title="x" description="" type="rss" version="RSS" htmlUrl="https://paid.example/" xmlUrl="https://paid.example/feed?token=abc"/>
		<outline text="Secret hobby" title="x" description="" type="rss" version="RSS" htmlUrl="https://hobby.example/" xmlUrl="https://hobby.example/feed"/>
	</outline>
	<outline text="Empty" title="Empty"/>
	<outline text="My Sites" title="My Sites">
		<outline text="Mine" title="Mine" description="" type="rss" version="RSS" htmlUrl="https://mine.example/" xmlUrl="https://mine.example/feed"/>
	</outline>
`;

test("reads the list of NetNewsWire", () => {
  const feeds = readOpml(OPML);
  assert.deepEqual(feeds[0], { folder: undefined, name: "A & B", feed: "http://a.example/feed?format=rss&all=1", page: "http://a.example/" });
  assert.deepEqual(feeds.map(({ folder, name }) => [folder, name]), [
    [undefined, "A & B"],
    ["Web", "It's <new>"],
    ["Web", "Members"],
    ["Web", "Secret hobby"],
    ["My Sites", "Mine"],
  ]);
});

test("does not accept a list with holes in it", () => {
  for (const broken of ["", "missing value", OPML.replace("</outline>", ""), OPML.replace('xmlUrl="https://new', "xmlUrl=https://new")]) {
    assert.throws(() => readOpml(broken), Stop);
  }
});

test("leaves out what is private, and says so without the address", () => {
  const { following, left } = build(
    [...readOpml(OPML), { name: "dwk", feed: "https://www.dwk.io/feed.xml", page: "" }, { name: "Again", feed: "https://a.example/feed?format=rss&all=1", page: "" }],
    { ...DEFAULTS, never: ["secret HOBBY"] },
  );
  assert.deepEqual(following, [
    { feeds: [{ name: "A & B", feed: "https://a.example/feed?format=rss&all=1", page: "https://a.example/" }] },
    { folder: "Web", feeds: [{ name: "It's <new>", feed: "https://new.example/feed.xml", page: "https://new.example/" }] },
  ]);
  assert.equal(left.length, 1);
  assert.match(left[0], /^Members: .*paid\.example/);
  assert.doesNotMatch(left[0], /token|abc/);
  assert.equal(flat(build(readOpml(OPML), { ...DEFAULTS, allow: ["Members"] }).following).length, 4);
});

test("a refused name also refuses its address under another name", () => {
  const entries = [{ name: "The Show Podcast", feed: "http://feeds.example/show", page: "" }, { name: "The Show", feed: "https://feeds.example/show", page: "", public: true }];
  for (const list of [entries, entries.toReversed()]) assert.deepEqual(build(list, { ...DEFAULTS, never: ["The Show Podcast"] }).following, []);
});

test("knows an address that can have a key in it", () => {
  for (const address of [
    "https://me:pw@a.example/feed",
    "https://www.patreon.com/rss/show?auth=x",
    "https://api.example/feed/podcast/1/private/x.rss",
    "https://feeds.example/podcasts/a1b2c3d4e5f6a7b8c9",
    "https://a.example/0b1c2d3e-aaaa-bbbb-cccc-0123456789ab.rss",
    "https://a.example/1a2b3c4d5e6f78",
    "https://a.example/rss/483920174839201748",
    "https://a.example/f/kdjfhgkwjehrtkjwhert",
    "https://a.example/f/aB3-dE5fG7hJ9k-Lm2nP4qR6s",
    "https://a.example/feed#token=abc",
  ]) assert.equal(looksPrivate(address), true, address);
  for (const address of [
    "https://a.example/feed.xml?format=rss",
    "https://a.example/2026/a-long-address-with-many-words-and-1-number/feed",
    "https://a.example/thegreenwebfoundation/index.xml",
    "https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijk1234567890x",
  ]) assert.equal(looksPrivate(address), false, address);
});

test("lists an address from the public directory also when it has a random part", () => {
  const show = { public: true, folder: "Podcasts", name: "Show", feed: "https://feeds.example/public/5f3e1b2a9c8d7e6f5a4b3c2d", page: "https://show.example/" };
  assert.equal(flat(build([show], DEFAULTS).following).length, 1);
  assert.equal(flat(build([{ ...show, public: undefined }], DEFAULTS).following).length, 0);
});

test("counts the episodes played lately, while Podcasts has the library open", async () => {
  const folder = mkdtempSync(join(tmpdir(), "podcasts-"));
  const path = join(folder, "MTLibrary.sqlite");
  const now = new Date("2026-12-26T12:00:00Z");
  const played = (days) => now.getTime() / 1000 - days * 86_400 - 978_307_200;
  const podcasts = new DatabaseSync(path);
  try {
    // The columns that the script uses; the real tables have more.
    podcasts.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE ZMTPODCAST (Z_PK INTEGER PRIMARY KEY, ZTITLE VARCHAR, ZSTORECOLLECTIONID INTEGER, ZSUBSCRIBED INTEGER, ZISIMPLICITLYFOLLOWED INTEGER, ZHIDDEN INTEGER, ZFEEDURL VARCHAR);
      CREATE TABLE ZMTEPISODE (Z_PK INTEGER PRIMARY KEY, ZPODCAST INTEGER, ZLASTDATEPLAYED TIMESTAMP);
      INSERT INTO ZMTPODCAST VALUES (1, 'Regular', 101, 1, 0, 0, 'x'), (2, 'Seldom', 102, 1, 0, 0, 'x'), (3, 'Not followed', 103, 0, 0, 0, 'x'),
        (4, 'Paid', 0, 1, 0, 0, 'https://paid.example/?key=1'), (5, 'Long ago', 105, 1, NULL, NULL, 'x');`);
    const add = podcasts.prepare("INSERT INTO ZMTEPISODE (ZPODCAST, ZLASTDATEPLAYED) VALUES (?, ?)");
    for (const [show, ...days] of [[1, 1, 30, 89], [2, 1, 2, 91], [3, 1, 2, 3], [4, 1, 2, 3, 4], [5, 200, 201, 202]]) for (const day of days) add.run(show, played(day));
    add.run(1, null);

    const shows = await readShows(path, new Date(now.getTime() - 90 * 86_400_000));
    assert.deepEqual(shows, [
      { name: "Long ago", id: 105, followed: true, episodes: 0 },
      { name: "Not followed", id: 103, followed: false, episodes: 3 },
      { name: "Paid", id: undefined, followed: true, episodes: 4 },
      { name: "Regular", id: 101, followed: true, episodes: 3 },
      { name: "Seldom", id: 102, followed: true, episodes: 2 },
    ]);
    const names = (settings) => chooseShows(shows, { ...DEFAULTS, ...settings }).map(({ name }) => name);
    assert.deepEqual(names({}), ["Paid", "Regular"]);
    assert.deepEqual(names({ always: ["long ago"] }), ["Long ago", "Paid", "Regular"]);
    assert.deepEqual(names({ podcasts: { episodes: 2 } }), ["Paid", "Regular", "Seldom"]);

    // Podcasts is closed now: the read must not leave files in its folder.
    podcasts.close();
    assert.equal((await readShows(path, now)).length, 5);
    assert.deepEqual(readdirSync(folder), ["MTLibrary.sqlite"]);
  } finally {
    if (podcasts.isOpen) podcasts.close();
    rmSync(folder, { recursive: true });
  }
  await assert.rejects(readShows(path, now), Stop);
});

test("reads the website of a show, and the request not to be listed", () => {
  const feed = (channel) => `<rss><channel><atom:link href="https://feed.example/" rel="self"/>${channel}<item><link>https://item.example/</link></item></channel></rss>`;
  assert.deepEqual(readShowFeed(feed("<image><link>https://image.example/</link></image><link>https://show.example/?a=1&amp;b=2</link>")), { page: "https://show.example/?a=1&b=2" });
  assert.deepEqual(readShowFeed(feed("<link><![CDATA[https://show.example/]]></link>")), { page: "https://show.example/" });
  assert.deepEqual(readShowFeed(feed("")), { page: undefined });
  assert.deepEqual(readShowFeed(feed("<itunes:block>Yes</itunes:block>")), { private: true });
});

test("shows what is new, gone and different", () => {
  const feed = (name, page = "https://a.example/") => ({ name, feed: `https://${name}.example/feed`, page });
  const { added, removed, changed } = compare([{ feeds: [feed("a"), feed("b"), feed("c")] }], [{ feeds: [feed("a")] }, { folder: "F", feeds: [feed("b"), feed("d")] }]);
  assert.deepEqual([added, removed, changed].map((list) => list.map(({ name }) => name)), [["d"], ["c"], ["b"]]);
});

test("accepts only the numbers of the list", () => {
  assert.deepEqual(pick("", ["a", "b"]), []);
  assert.deepEqual(pick(" 2, 1", ["a", "b"]), ["b", "a"]);
  for (const answer of ["3", "0", "a", "1.5"]) assert.equal(pick(answer, ["a", "b"]), undefined);
});

test("writes the present list as it is", async () => {
  const path = new URL("../src/data/following.ts", import.meta.url);
  const source = readFileSync(path, "utf8");
  const { following } = await import(path.href);
  assert.equal(render(source, following), source);
  assert.match(render(source, [{ feeds: [{ name: "It's \\ new", feed: "f", page: "p" }] }]), /name: 'It\\'s \\\\ new'/);
});
