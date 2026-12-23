import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { AstroIntegration, AstroIntegrationLogger } from 'astro';
import * as openpgp from 'openpgp';
import { parse, serialize, type DefaultTreeAdapterTypes } from 'parse5';

/**
 * Post-build steps that operate on the finished output in `dist/`:
 * SRI hashes on local CSS/JS, then an OpenPGP signature on security.txt.
 */
export default function postbuild(): AstroIntegration {
  return {
    name: 'dwk:postbuild',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const buildDir = fileURLToPath(dir);
        await addSriHashes(buildDir, logger);
        // Signing must run last: anything that touches security.txt afterwards
        // would invalidate the signature.
        await signSecurityTxt(buildDir, logger);
      },
    },
  };
}

/** Add SHA-384 integrity attributes to local <link rel="stylesheet"> and <script src> tags. */
async function addSriHashes(buildDir: string, logger: AstroIntegrationLogger) {
  const files = await fs.readdir(buildDir, { recursive: true });
  const htmlFiles = files.filter((file) => file.endsWith('.html'));
  const hashes = new Map<string, string>();

  for (const file of htmlFiles) {
    const htmlPath = path.join(buildDir, file);
    const document = parse(await fs.readFile(htmlPath, 'utf8'));
    let changed = false;

    for (const el of elements(document)) {
      const url = localAssetUrl(el);
      if (url === undefined) continue;
      const assetPath = path.join(buildDir, url.split(/[?#]/)[0]);
      let integrity = hashes.get(assetPath);
      if (!integrity) {
        try {
          const digest = crypto.createHash('sha384').update(await fs.readFile(assetPath)).digest('base64');
          integrity = `sha384-${digest}`;
          hashes.set(assetPath, integrity);
        } catch (e) {
          logger.warn(`SRI: could not read ${assetPath}: ${(e as Error).message}`);
          continue;
        }
      }
      setAttribute(el, 'integrity', integrity);
      setAttribute(el, 'crossorigin', 'anonymous');
      changed = true;
    }

    if (changed) await fs.writeFile(htmlPath, serialize(document));
  }
  logger.info(`SRI: hashed ${hashes.size} asset(s).`);
}

/** Every element below `node`, in document order. */
function* elements(node: DefaultTreeAdapterTypes.ParentNode): Generator<DefaultTreeAdapterTypes.Element> {
  for (const child of node.childNodes) {
    if (!('tagName' in child)) continue;
    yield child;
    yield* elements(child);
  }
}

/** The URL of a `<script src>` or `<link rel="stylesheet" href>` that this build wrote. */
function localAssetUrl(el: DefaultTreeAdapterTypes.Element): string | undefined {
  const attr = (name: string) => el.attrs.find((a) => a.name === name)?.value;
  let url: string | undefined;
  if (el.tagName === 'script') url = attr('src');
  else if (el.tagName === 'link' && attr('rel') === 'stylesheet') url = attr('href');
  // Skip absolute, protocol-relative and data: URLs.
  return url === undefined || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url) ? undefined : url;
}

function setAttribute(el: DefaultTreeAdapterTypes.Element, name: string, value: string) {
  const existing = el.attrs.find((a) => a.name === name);
  if (existing) existing.value = value;
  else el.attrs.push({ name, value });
}

/**
 * Sign .well-known/security.txt with an OpenPGP cleartext signature (RFC 9116 §2.3).
 * Uses GPG_PRIVATE_KEY and optional GPG_PASSPHRASE; skipped when no key is set,
 * except on production Workers Builds, where a missing key fails the build.
 */
async function signSecurityTxt(buildDir: string, logger: AstroIntegrationLogger) {
  try {
    process.loadEnvFile(); // local .env; never overrides variables already set
  } catch {
    // no .env file
  }

  // The dashboard's secret field strips newlines, which breaks ASCII armor, so the build
  // secret holds the armored key base64-encoded on one line. Local .env can stay armored.
  let armoredKey = process.env.GPG_PRIVATE_KEY?.trim();
  if (armoredKey && !armoredKey.startsWith('-----BEGIN')) {
    armoredKey = Buffer.from(armoredKey, 'base64').toString('utf8');
  }
  // Workers Builds sets WORKERS_CI; the key must be a *build* secret there, not a runtime secret.
  const isProductionCi = process.env.WORKERS_CI === '1' && process.env.WORKERS_CI_BRANCH === 'main';
  if (!armoredKey && isProductionCi) {
    throw new Error('PGP: GPG_PRIVATE_KEY build secret is not set; refusing to deploy unsigned security.txt.');
  }
  if (!armoredKey) {
    logger.warn('PGP: GPG_PRIVATE_KEY not set, skipping security.txt signing.');
    return;
  }

  let privateKey = await openpgp.readPrivateKey({ armoredKey });
  if (!privateKey.isDecrypted()) {
    const passphrase = process.env.GPG_PASSPHRASE;
    if (!passphrase) throw new Error('PGP: key is passphrase-protected but GPG_PASSPHRASE is not set.');
    privateKey = await openpgp.decryptKey({ privateKey, passphrase });
  }

  const securityTxtPath = path.join(buildDir, '.well-known', 'security.txt');
  const message = await openpgp.createCleartextMessage({ text: await fs.readFile(securityTxtPath, 'utf8') });
  await fs.writeFile(securityTxtPath, await openpgp.sign({ message, signingKeys: privateKey }));
  logger.info('PGP: signed security.txt.');
}
