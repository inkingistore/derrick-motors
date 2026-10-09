import { Router, type Request, type Response } from 'express';
import path from 'path';
import { PUBLIC_DIR } from '../lib/paths';

/**
 * Clean URLs for the public site's dedicated pages.
 *
 * The public site is static HTML; this only maps friendly paths onto the
 * matching file so links read naturally (`/charging`, not `/charging.html`)
 * and a vehicle keeps a shareable `/car/:id` address. The actual rendering is
 * client-side against the public `/api/cars` endpoint.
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

pagesRouter.get('/car/:id', sendPage('car.html'));

for (const [route, file] of Object.entries(PAGES)) {
  pagesRouter.get(route, sendPage(file));
}
