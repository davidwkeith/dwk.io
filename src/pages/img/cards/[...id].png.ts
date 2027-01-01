import { join } from 'node:path';
import type { APIRoute, GetStaticPaths, ImageMetadata } from 'astro';
import { getCollection } from 'astro:content';
import sharp from 'sharp';
import { cardSize } from '../../../data/card';

/** The card picture of each project that has a `hero`: the hero in the middle of a silver ground. */
export const getStaticPaths = (async () => {
  const projects = await getCollection('projects');
  return projects.flatMap(({ id, data }) => (data.hero ? [{ params: { id }, props: { image: data.hero.src } }] : []));
}) satisfies GetStaticPaths;

/** The pictures by source path: a `hero` itself has only the address of its built copy. */
const images = import.meta.glob<ImageMetadata>('/src/content/projects/**/*.{avif,gif,jpeg,jpg,png,svg,webp}', { eager: true, import: 'default' });

const SILVER = '#c0c0c0';
const MARGIN = 55;
/** A small bitmap gets blurred when it is enlarged more than this. */
const MAX_ENLARGE = 3;

export const GET: APIRoute<{ image: ImageMetadata }> = async ({ props: { image } }) => {
  const source = Object.keys(images).find((path) => images[path]?.src === image.src);
  if (!source) throw new Error(`No source file for ${image.src}`);

  const box = { width: cardSize.width - 2 * MARGIN, height: cardSize.height - 2 * MARGIN };
  const isSvg = image.format === 'svg';
  const scale = Math.min(box.width / image.width, box.height / image.height, isSvg ? Infinity : MAX_ENLARGE);
  const width = Math.round(image.width * scale);

  // An SVG has 72 dots per inch at its own size, so more of them draw it sharp at the new size.
  const hero = await sharp(join(process.cwd(), source), isSvg ? { density: Math.max(72, 72 * scale) } : {}).resize({ width }).png().toBuffer();
  const card = await sharp({ create: { ...cardSize, channels: 3, background: SILVER } })
    .composite([{ input: hero }])
    .png({ palette: true })
    .toBuffer();
  return new Response(new Uint8Array(card), { headers: { 'Content-Type': 'image/png' } });
};
