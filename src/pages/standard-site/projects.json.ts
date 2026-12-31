import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { projectPlace } from '../../data/standard-site';
import { textOf } from '../../../worker/html';

/**
 * The project pages for worker/standard-site.ts, which writes their Standard.site records. The
 * Worker cannot read the content collection, so it reads this file from the static assets. Its
 * address answers 404: `/standard-site/*` is a mount (worker/mounts.ts).
 */
export const GET: APIRoute = async () => {
  const projects = await getCollection('projects');
  return new Response(JSON.stringify(projects.map(({ id, data, rendered }) => ({
    ...projectPlace(id, data.date),
    title: data.title,
    description: data.description,
    tags: data.tags,
    textContent: textOf(rendered?.html ?? ''),
  }))));
};
