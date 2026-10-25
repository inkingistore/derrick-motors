import { Router } from 'express';
import { db, dbReady } from '../db';
import { withdrawnCarIds } from '../services/crm-publish';
import { isIndexable, robotsTxt, sitemapXml } from '../services/seo';
import type { Car } from '../types';

/**
 * Machine-readable public files.
 *
 * Mounted before `express.static` in `app.ts` so these routes win over any
 * leftover file in `public/`. The host comes from `config.siteUrl`, which keeps
 * the sitemap, robots.txt and every canonical tag on the same origin.
 */
export const seoRouter = Router();

seoRouter.get('/robots.txt', (_req, res) => {
  res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(robotsTxt());
});

seoRouter.get('/sitemap.xml', async (_req, res) => {
  let cars: Car[] = [];
  try {
    await dbReady;
    const all = await db.cars.all();
    const withdrawn = await withdrawnCarIds();
    cars = all.filter((car) => isIndexable(car) && !withdrawn.has(car.id));
  } catch (err) {
    // A sitemap is not worth a 500: the static pages below are always valid.
    // Log it so a broken database is still visible in the deploy logs.
    console.error('[sitemap] could not read inventory:', (err as Error).message);
  }

  res
    .type('application/xml')
    .set('Cache-Control', 'public, max-age=0, s-maxage=600, stale-while-revalidate=86400')
    .send(sitemapXml(cars));
});
