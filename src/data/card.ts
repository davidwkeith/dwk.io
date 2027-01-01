import { site } from './site';

/** The picture that other sites show on the card of a link to a page (`og:image`). */
export interface CardImage {
  src: string;
  alt?: string;
  width: number;
  height: number;
}

/** The size that Bluesky, Mastodon and others ask for, about 1.91:1. */
export const cardSize = { width: 1200, height: 630 };

/** For the pages without a picture of their own. */
export const defaultCard: CardImage = { src: site.defaultOgImage, width: 420, height: 420 };

/** The card that src/pages/img/cards/[...id].png.ts makes from a project's `hero`. */
export function projectCard(id: string, hero?: { alt: string }): CardImage | undefined {
  return hero && { src: `/img/cards/${id}.png`, alt: hero.alt, ...cardSize };
}
