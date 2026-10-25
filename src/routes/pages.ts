import { Router, type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { PUBLIC_DIR } from '../lib/paths';
import { db, dbReady } from '../db';
import { withdrawnCarIds } from '../services/crm-publish';
import { carMeta, isElectric, notFoundMeta, renderCarPage } from '../services/seo';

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

    const withdrawn = (await withdrawnCarIds()).has(car.id);
    res.status(200).type('html').send(renderCarPage(carShellHtml(), carMeta(car, { withdrawn })));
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
pagesRouter.get('/car', (req, res) => {
  const id = String((req.query as Record<string, unknown>).id ?? '').trim();
  res.redirect(301, /^[1-9]\d*$/.test(id) ? `/car/${id}` : '/#inventory');
});

pagesRouter.get('/car/:id', carPage);

for (const [route, file] of Object.entries(PAGES)) {
  pagesRouter.get(route, sendPage(file));
}
