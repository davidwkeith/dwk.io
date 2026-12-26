#!/usr/bin/env node
// Update src/data/following.ts, the public list at /.well-known/following.opml,
// from the apps on this Mac: the subscriptions in NetNewsWire, and the followed
// shows in Apple Podcasts that DWK played often enough lately.
//
//   node scripts/update-following.mjs [--dry-run]
//
// Open NetNewsWire first and let it sync. The script shows what would change,
// and asks before it writes the file. It does not commit or publish: a pull
// request does, and its merge deploys the site.
//
// The settings are in ~/.config/dwk.io/following.json, which the first run
// makes. They are not in this repo, because they name what must stay private:
//
//   account       the NetNewsWire account
//   skipFolders   NetNewsWire folders that are not for the public list
//   podcasts      a show is listed when `episodes` or more were played in the last `days`
//   always        shows to list even when they are not played that often
//   never         feeds and shows that stay private (the script adds the ones that you choose)
//   allow         feeds to list although their address looks private
//
// An address with a key in it (a paid show, a private feed) must not get into
// the list, the output or a commit. So the script does not read the addresses in
// the Podcasts library: it asks Apple's public directory for them
// (https://performance-partners.apple.com/search-api) and lists nothing that is
// not there. It also leaves out each address that looks private.
//
// Options: --dry-run (show the changes, write nothing), --opml <file> (an OPML
// export in place of the NetNewsWire app), --no-podcasts (keep the shows that
// are in the list now), --library <file> (another Podcasts database),
// --settings <file>.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const LIST = fileURLToPath(new URL("../src/data/following.ts", import.meta.url));
const LIBRARY = join(homedir(), "Library/Group Containers/243LU875E5.groups.com.apple.podcasts/Documents/MTLibrary.sqlite");
/** DWK's own sites, which are in the reader but are not feeds that DWK follows. */
const OWN_HOSTS = ["dwk.io", "pulletsforever.com"];

export const DEFAULTS = {
  account: "iCloud",
  skipFolders: ["My Sites"],
  podcasts: { folder: "Podcasts", days: 90, episodes: 3 },
  always: [],
  never: [],
  allow: [],
};

/** A problem that the message explains, so the stack trace is not useful. */
export class Stop extends Error {}

const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const has = (names, name) => names.some((other) => same(other, name));

// ---- NetNewsWire

// https://github.com/Ranchero-Software/NetNewsWire/blob/main/Mac/Resources/NetNewsWire.sdef
const READ_ACCOUNT = `on run {wanted}
  if application "NetNewsWire" is not running then error "NetNewsWire is not open."
  tell application "NetNewsWire"
    repeat with anAccount in accounts
      if (id of anAccount) is wanted or (name of anAccount) is wanted then return opml representation of anAccount
    end repeat
  end tell
  error "NetNewsWire has no account with the name " & wanted & "."
end run`;

function readNetNewsWire(account) {
  try {
    return execFileSync("osascript", ["-e", READ_ACCOUNT, account], { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    throw new Stop(
      `NetNewsWire did not give its list: ${String(error.stderr || error.message).trim()}\n` +
        "Open NetNewsWire, let it sync, and try again. If macOS blocks it: System Settings > Privacy & Security > Automation.",
    );
  }
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (text) =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : (ENTITIES[name] ?? all));

/** The feeds of an OPML list, with the folder of each. */
export function readOpml(opml) {
  const feeds = [];
  const open = [];
  let found = 0;
  for (const [tag, attributes, empty] of opml.matchAll(/<outline((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<\/outline\s*>/g)) {
    if (attributes === undefined) {
      open.pop();
      continue;
    }
    found++;
    const values = {};
    for (const [, key, double, single] of attributes.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) values[key] = plain(double ?? single);
    const name = (values.text || values.title || "").trim();
    if (values.xmlUrl) feeds.push({ folder: open.findLast((folder) => folder), name, feed: values.xmlUrl.trim(), page: (values.htmlUrl ?? "").trim() });
    if (!empty) open.push(values.xmlUrl ? "" : name);
  }
  // Better no list than a list with holes in it.
  if (found === 0 || found !== opml.match(/<outline\b/g).length || open.length > 0) throw new Stop("The OPML list is empty or not complete.");
  return feeds;
}

// ---- Apple Podcasts

/**
 * The shows in the Podcasts library, with the number of episodes played since
 * `since`. The library keeps one date for each episode, its last play, in
 * seconds from 2001. The feed addresses stay unread: see the top of this file.
 */
export async function readShows(path, since) {
  const { DatabaseSync } = await import("node:sqlite");
  let database;
  try {
    // While Podcasts is closed, there is no log (-wal) file, and a normal open would make one
    // in the folder of Podcasts. `immutable` prevents that. With a log, it would miss the latest plays.
    const location = pathToFileURL(path);
    if (!existsSync(`${path}-wal`)) location.searchParams.set("immutable", "1");
    database = new DatabaseSync(location, { readOnly: true });
    return database
      .prepare(
        `SELECT p.ZTITLE AS name, p.ZSTORECOLLECTIONID AS id,
                p.ZSUBSCRIBED = 1 AND coalesce(p.ZISIMPLICITLYFOLLOWED, 0) <> 1 AND coalesce(p.ZHIDDEN, 0) <> 1 AS followed,
                count(e.Z_PK) AS episodes
         FROM ZMTPODCAST p LEFT JOIN ZMTEPISODE e ON e.ZPODCAST = p.Z_PK AND e.ZLASTDATEPLAYED >= ?
         WHERE p.ZTITLE IS NOT NULL
         GROUP BY p.Z_PK ORDER BY p.ZTITLE COLLATE NOCASE`,
      )
      .all(since.getTime() / 1000 - 978_307_200)
      .map(({ name, id, followed, episodes }) => ({ name: name.trim(), id: id > 0 ? id : undefined, followed: followed === 1, episodes }));
  } catch (error) {
    throw new Stop(
      `The Podcasts library did not open: ${error.message}\n` +
        "Open Podcasts once and try again. If macOS blocks it: System Settings > Privacy & Security > Full Disk Access, for your terminal app.\n" +
        "To update the other feeds only, use --no-podcasts.",
    );
  } finally {
    database?.close();
  }
}

/** The shows for the list, by the settings. `never` also applies to them, in `build`. */
export const chooseShows = (shows, { podcasts, always }) =>
  shows.filter(({ name, followed, episodes }) => has(always, name) || (followed && episodes >= podcasts.episodes));

const get = (url) => fetch(url, { signal: AbortSignal.timeout(20_000) });

/** What Apple's public directory has for these shows, by their Apple ID. */
async function lookUp(ids) {
  if (ids.length === 0) return new Map();
  const res = await get(`https://itunes.apple.com/lookup?id=${ids.join(",")}`).catch((error) => ({ ok: false, status: error.message }));
  if (!res.ok) throw new Stop(`Apple's podcast directory did not answer (${res.status}). Try again later, or use --no-podcasts.`);
  return new Map((await res.json()).results.map((show) => [show.collectionId, show]));
}

/** The website that a podcast feed names, or `private` when it asks not to be in directories. */
export function readShowFeed(xml) {
  const channel = xml.split(/<item[\s>]/, 1)[0];
  if (/<itunes:block>\s*yes\s*<\/itunes:block>/i.test(channel)) return { private: true };
  const link = channel.replace(/<image>[\s\S]*?<\/image>/g, "").match(/<link>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/link>/)?.[1];
  return { page: link && plain(link) };
}

/** The list entries for these shows, and why the others have none. */
async function findShows(shows, folder, current) {
  const known = await lookUp(shows.flatMap(({ id }) => id ?? []));
  const results = await Promise.all(
    shows.map(async ({ name, id }) => {
      const show = known.get(id);
      if (!show?.feedUrl) return { left: `${name}: no public feed in Apple's directory` };
      const feed = secure(show.feedUrl);
      const before = current.find((entry) => entry.feed === feed);
      // A server that is down for a moment must not remove a show from the list.
      const xml = await get(feed)
        .then((res) => (res.ok ? res.text() : undefined))
        .catch(() => undefined);
      if (xml === undefined) return before ? { entry: { ...before, folder, public: true } } : { left: `${name}: its public feed did not answer` };
      const read = readShowFeed(xml);
      if (read.private) return { left: `${name}: its feed asks not to be listed` };
      return { entry: { public: true, folder, name, feed, page: read.page || `https://podcasts.apple.com/podcast/id${id}` } };
    }),
  );
  return { entries: results.flatMap(({ entry }) => entry ?? []), left: results.flatMap(({ left }) => left ?? []) };
}

// ---- The list

const secure = (url) => url.replace(/^http:\/\//i, "https://");

/**
 * True when an address can have a personal key in it: a user name, a parameter
 * for a key, or a long random part. A wrong "true" costs a line in `allow`; a
 * wrong "false" publishes the key.
 */
export function looksPrivate(address) {
  const url = new URL(address);
  if (url.username || url.password || url.hash) return true;
  for (const [key, value] of url.searchParams) {
    // YouTube's feed addresses: the ID is that of a public channel or playlist.
    if (/^(channel|playlist)_id$/.test(key)) continue;
    if (/key|token|auth|secret|sig|pass|user|member|session|hash|code|^(u|uid|pw|t|k)$/i.test(key) || random(value)) return true;
  }
  return url.pathname.split("/").some((part) => /^private$/i.test(part) || random(part));
}

/** Looks at the parts between hyphens and dots, so that a long title made of words is not "random". */
const random = (text) =>
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(text) ||
  text.split(/[^\w-]+/).some(
    (word) =>
      // base64url, where a hyphen is part of the key.
      (word.length >= 20 && /[a-z]/.test(word) && /[A-Z]/.test(word) && /\d/.test(word)) ||
      word.split("-").some(
        (run) => run.length >= 12 && (/^\d+$/.test(run) || (/\d/.test(run) && /[a-z]/i.test(run)) || (run.length >= 16 && /[bcdfghjklmnpqrstvwxz]{6}/i.test(run))),
      ),
  );

/** The new list, in the order of the entries, and the feeds that it leaves out. */
export function build(entries, { skipFolders, never, allow }) {
  const folders = new Map([[undefined, []]]);
  const left = [];
  const seen = new Set();
  // A show can have another name in the other app, so a refused name also refuses its address.
  const refused = new Set(entries.filter(({ name }) => has(never, name)).map(({ feed }) => secure(feed)));
  for (const { folder, name, feed: address, page, public: isPublic } of entries) {
    if (folder && has(skipFolders, folder)) continue;
    const feed = secure(address);
    if (!name || !URL.canParse(feed) || !feed.startsWith("https://")) {
      left.push(`${name || "A feed without a name"}: its address is not usable`);
      continue;
    }
    const { host } = new URL(feed);
    if (OWN_HOSTS.includes(host.replace(/^www\./, "")) || refused.has(feed) || seen.has(feed)) continue;
    // An address from Apple's directory is public, also when it has a random part.
    if (!isPublic && looksPrivate(feed) && !has(allow, name)) {
      left.push(`${name}: the address at ${host} looks private (to list it, add the name to "allow" in the settings)`);
      continue;
    }
    seen.add(feed);
    if (!folders.has(folder)) folders.set(folder, []);
    // A page address can have a key too. Then the site's home page is sufficient.
    const link = secure(page);
    const usable = URL.canParse(link) && link.startsWith("https://") && !looksPrivate(link);
    folders.get(folder).push({ name, feed, page: usable ? link : `${new URL(feed).origin}/` });
  }
  const following = [...folders].filter(([, feeds]) => feeds.length > 0).map(([folder, feeds]) => (folder === undefined ? { feeds } : { folder, feeds }));
  return { following, left };
}

export const flat = (following) => following.flatMap(({ folder, feeds }) => feeds.map((feed) => ({ folder, ...feed })));

/** What is different in the new list. A feed is the same feed while its address is the same. */
export function compare(before, after) {
  const old = new Map(flat(before).map((entry) => [entry.feed, entry]));
  const now = new Map(flat(after).map((entry) => [entry.feed, entry]));
  return {
    added: [...now.values()].filter(({ feed }) => !old.has(feed)),
    removed: [...old.values()].filter(({ feed }) => !now.has(feed)),
    changed: [...now.values()].filter((entry) => {
      const was = old.get(entry.feed);
      return was && ["folder", "name", "page"].some((key) => was[key] !== entry[key]);
    }),
  };
}

/** `source` (src/data/following.ts) with another list. The text above the list stays. */
export function render(source, following) {
  const start = "export const following: FeedFolder[] = [\n";
  const end = source.indexOf(start);
  if (end < 0) throw new Stop("src/data/following.ts does not have the list where this script writes it.");
  const quote = (text) => `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\s+/g, " ")}'`;
  const lines = following.flatMap(({ folder, feeds }) => [
    "  {",
    ...(folder === undefined ? [] : [`    folder: ${quote(folder)},`]),
    "    feeds: [",
    ...feeds.map(({ name, feed, page }) => `      { name: ${quote(name)}, feed: ${quote(feed)}, page: ${quote(page)} },`),
    "    ],",
    "  },",
  ]);
  return `${source.slice(0, end)}${start}${lines.join("\n")}\n];\n`;
}

/** The entries for an answer such as "2 5" or "2, 5", or undefined when it is something else. */
export function pick(answer, entries) {
  const numbers = answer.split(/[\s,]+/).filter(Boolean).map(Number);
  return numbers.every((number) => Number.isInteger(number) && number >= 1 && number <= entries.length) ? numbers.map((number) => entries[number - 1]) : undefined;
}

// ---- The run

async function readSettings(path, write) {
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (write) await saveSettings(path, DEFAULTS);
    return DEFAULTS;
  }
  try {
    const settings = JSON.parse(text);
    return { ...DEFAULTS, ...settings, podcasts: { ...DEFAULTS.podcasts, ...settings.podcasts } };
  } catch (error) {
    throw new Stop(`${path} is not correct JSON: ${error.message}`);
  }
}

async function saveSettings(path, settings) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
}

async function main() {
  const { values: options } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      library: { type: "string", default: LIBRARY },
      "no-podcasts": { type: "boolean", default: false },
      opml: { type: "string" },
      settings: { type: "string", default: join(homedir(), ".config/dwk.io/following.json") },
    },
  });
  const dryRun = options["dry-run"];
  if (!process.features.typescript) throw new Stop("This script needs Node.js 22.18 or later.");
  if (!dryRun && !process.stdin.isTTY) throw new Stop("The script asks before it writes. Run it in a terminal, or use --dry-run.");

  let settings = await readSettings(options.settings, !dryRun);
  const { folder, days } = settings.podcasts;
  const { following: before } = await import(pathToFileURL(LIST).href);
  const current = flat(before);

  const subscriptions = readOpml(options.opml ? await readFile(options.opml, "utf8") : readNetNewsWire(settings.account));
  const podcasts = options["no-podcasts"]
    ? { entries: current.filter((entry) => entry.folder === folder).map((entry) => ({ ...entry, public: true })), left: [] }
    : await findShows(chooseShows(await readShows(options.library, new Date(Date.now() - days * 86_400_000)), settings), folder, current);
  // The subscriptions come first, so a show that is also in NetNewsWire stays in its folder there.
  const entries = [...subscriptions, ...podcasts.entries];

  const show = () => {
    const { following, left } = build(entries, settings);
    const { added, removed, changed } = compare(before, following);
    const print = (title, lines) => lines.length > 0 && console.log(`\n${title}\n${lines.map((line) => `  ${line}`).join("\n")}`);
    const label = (entry) => `${entry.name} (${entry.folder ?? "no folder"})`;
    print("Left out:", [...podcasts.left, ...left]);
    print("Removed:", removed.map(label));
    print("Changed name, folder or page:", changed.length > 20 ? [`${changed.length} feeds`] : changed.map(label));
    print("New, and public after you publish:", added.map((entry, index) => `${index + 1}. ${label(entry)}  ${entry.feed}`));
    const upToDate = added.length + removed.length + changed.length === 0;
    if (upToDate) console.log("\nThe list is up to date.");
    return { following, added, upToDate };
  };

  let { following, added, upToDate } = show();
  if (upToDate) return;
  if (dryRun) return console.log("\nNothing is written (--dry-run).");

  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    while (added.length > 0) {
      const secret = pick(await terminal.question("\nNumbers of new feeds that must stay private (for example 2 5), or Enter for none: "), added);
      if (!secret) continue;
      if (secret.length === 0) break;
      settings = { ...settings, never: [...new Set([...settings.never, ...secret.map(({ name }) => name)])] };
      await saveSettings(options.settings, settings);
      // Show the result again: a refused name can also remove another feed.
      ({ following, added, upToDate } = show());
      if (upToDate) return;
    }
    const count = flat(following).length;
    if (!/^y(es)?$/i.test((await terminal.question(`Write the list of ${count} feeds? [y/N] `)).trim())) return console.log("Nothing is written.");
  } finally {
    terminal.close();
  }
  await writeFile(LIST, render(await readFile(LIST, "utf8"), following));
  console.log(`
src/data/following.ts is updated. To publish it:

  git switch -c update-following
  git commit -m "Update the public feed list" src/data/following.ts
  git push -u origin update-following
  gh pr create --fill

The merge of that pull request deploys the site.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Stop ? error.message : error);
    process.exitCode = 1;
  });
}
