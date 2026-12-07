import { defineCollection } from 'astro:content';
import { z } from 'astro/zod';
import { glob } from 'astro/loaders';

const projects = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/projects' }),
  schema: ({ image }) => z.object({
    title: z.string(),
    description: z.string().optional(),
    date: z.coerce.date(),
    // Shown under "Now" on the home page; the rest go in the archive.
    now: z.boolean().default(false),
    tags: z.array(z.string()).default(['project']),
    hero: z.object({
      src: image(),
      alt: z.string(),
      title: z.string().optional(),
      caption: z.string().optional(),
    }).optional(),
    schema: z.record(z.string(), z.any()),
  }),
});

export const collections = { projects };
