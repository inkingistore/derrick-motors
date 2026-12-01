import { Router, type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { PUBLIC_DIR } from '../lib/paths';
import { db, dbReady } from '../db';
import { withdrawnCarIds } from '../services/crm-publish';
import {
  carMeta,
  EV_HUB_PATH,
  evHubMeta,
  isElectric,
  isIndexable,
  notFoundMeta,
  renderCarPage,
  renderEvHubPage,
} from '../services/seo';
import type { Car } from '../types';

/**
 * Clean URLs for the public site's dedicated pages.
 *
 * The public site is static HTML; this only maps friendly paths onto the
 * matching file so links read naturally (`/charging`, not `/charging.html`)
 * and a vehicle keeps a shareable `/car/:id` address. The page body itself is
 * rendered client-side against the public `/api/cars` endpoint, while the head
 * (title, description, canonical, Open Graph, JSON-LD) is filled in here so a
 * crawler and a link preview see the vehicle without running JavaScript.
 */
export const pagesRouter = Router();

const PAGES: Record<string, string> = {
  '/charging': 'charging.html',
  '/financing': 'financing.html',
  '/contact': 'contact.html',
  '/amabwiriza': 'amabwiriza.html',
  '/privacy-policy': 'privacy-policy.html',
  '/terms-of-service': 'terms-of-service.html',
  '/data-deletion': 'data-deletion.html',
};

function sendPage(file: string) {
  return (_req: Request, res: Response) => {
    // HTML is never cached so a deploy is picked up on the next navigation.
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(PUBLIC_DIR, file));
  };
}

let carShell: string | null = null;

/** The static vehicle page shell, read once per process. */
function carShellHtml(): string {
  if (carShell === null) {
    carShell = fs.readFileSync(path.join(PUBLIC_DIR, 'car.html'), 'utf8');
  }
  return carShell;
}

let evHubShell: string | null = null;

/** The static electric-car hub shell; the inventory itself is injected below. */
function evHubShellHtml(): string {
  if (evHubShell === null) {
    evHubShell = fs.readFileSync(path.join(PUBLIC_DIR, 'ev-hub.html'), 'utf8');
  }
  return evHubShell;
}

/** Up to three other public cars, preferring the same category and brand. */
async function relatedCars(car: Car, withdrawn: Set<number>): Promise<Car[]> {
  const all = await db.cars.all();
  const score = (candidate: Car): number =>
    (candidate.category && candidate.category === car.category ? 2 : 0) +
    (candidate.brand && candidate.brand === car.brand ? 1 : 0);

  return all
    .filter((candidate) => candidate.id !== car.id && isIndexable(candidate) && !withdrawn.has(candidate.id))
    .sort(
      (a, b) =>
        score(b) - score(a) ||
        Number(b.year ?? 0) - Number(a.year ?? 0) ||
        a.id - b.id
    )
    .slice(0, 3);
}

/**
 * `/electric-cars-rwanda`
 *
 * The crawlable inventory landing page. The intro, buying steps and FAQ are in
 * the shell; this fills the current listings and their ItemList/FAQ structured
 * data. Only indexable cars are shown, so a sold or withdrawn listing never
 * reappears here after it leaves the catalog.
 */
async function evHubPage(_req: Request, res: Response, next: NextFunction): Promise<void> {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  try {
    await dbReady;
    const withdrawn = await withdrawnCarIds();
    const cars = (await db.cars.all())
      .filter((car) => isIndexable(car) && !withdrawn.has(car.id))
      .sort(
        (a, b) =>
          Number(Boolean(b.featured)) - Number(Boolean(a.featured)) ||
          Number(b.year ?? 0) - Number(a.year ?? 0) ||
          a.id - b.id
      );

    res.type('html').send(renderEvHubPage(evHubShellHtml(), evHubMeta(cars), cars));
  } catch (err) {
    next(err);
  }
}

/**
 * `/car/:id`
 *
 * - A valid electric listing gets 200 with its own title/canonical/JSON-LD.
 * - A withdrawn listing keeps its URL and its "no longer offered" explanation
 *   (OD-14, W-A) but is marked `noindex` and stays out of the sitemap.
 * - An unknown, non-numeric, or non-electric id is a real 404 (the same page
 *   shell shows the branded "not found" state, without inventing a canonical).
 */
async function carPage(req: Request, res: Response, next: NextFunction): Promise<void> {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  try {
    await dbReady;
    const id = Number(req.params.id);
    const car = Number.isInteger(id) && id > 0 ? await db.cars.get(id) : null;

    if (!car || !isElectric(car)) {
      res.status(404).type('html').send(renderCarPage(carShellHtml(), notFoundMeta()));
      return;
    }

    const withdrawnIds = await withdrawnCarIds();
    const withdrawn = withdrawnIds.has(car.id);
    const related = withdrawn ? [] : await relatedCars(car, withdrawnIds);
    res.status(200).type('html').send(
      renderCarPage(carShellHtml(), carMeta(car, { withdrawn }), {
        car,
        related,
      })
    );
  } catch (err) {
    next(err);
  }
}

/**
 * Vercel serves the static `*.html` files before the app, so the `.html`
 * redirect in `app.ts` only runs locally. The `vercel.json` redirect therefore
 * sends `/car.html` to `/car`, keeping the query string; this turns
 * `/car?id=13` into the canonical `/car/13` (and a bare `/car` into the
 * inventory). Both requests are permanent, so a legacy link still lands on the
 * same vehicle.
 */
pagesRouter.get(EV_HUB_PATH, evHubPage);

pagesRouter.get('/car', (req, res) => {
  const id = String((req.query as Record<string, unknown>).id ?? '').trim();
  res.redirect(301, /^[1-9]\d*$/.test(id) ? `/car/${id}` : '/#inventory');
});

pagesRouter.get('/car/:id', carPage);

for (const [route, file] of Object.entries(PAGES)) {
  pagesRouter.get(route, sendPage(file));
}
