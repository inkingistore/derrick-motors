import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cors from 'cors';
import morgan from 'morgan';
import path from 'path';
import { config } from './config';
import { createStatelessSession } from './middleware/stateless-session';
import { assertProductionEnv } from './lib/production-env';
import { ensureDirs, PUBLIC_DIR, DATA_DIR, UPLOAD_DIR, HERO_UPLOAD_DIR } from './lib/paths';
import { adminAuthRouter } from './routes/admin-auth';
import { carsRouter } from './routes/cars';
import { chatRouter } from './routes/chat';
import { whatsappRouter } from './routes/whatsapp';
import { scrapeRouter } from './routes/scrape';
import { enrichRouter } from './routes/enrich';
import { leadsRouter } from './routes/leads';
import { chargingRouter } from './routes/charging';
import { discoveryRouter } from './routes/discovery';
import { crmRouter } from './routes/crm';
import { vehicleRequestsRouter } from './routes/vehicle-requests';
import { cronRouter } from './routes/cron';
import { settingsRouter, categoriesRouter } from './routes/settings';
import { healthRouter } from './routes/health';
import { adminPageRouter } from './routes/admin-page';
import { pagesRouter } from './routes/pages';
import { seoRouter } from './routes/seo';
import { dbReady } from './db';
import { ensureCrmSchema } from './db/crm-schema';
import { ensureCustomerSchema } from './db/customer-schema';
import { customersRouter } from './routes/customers';
import { ensureEmployeeSchema } from './db/employee-schema';
import { ensureAuthSessionSchema } from './db/auth-session-schema';
import { ensureWorkSchema } from './db/work-schema';
import { tasksRouter } from './routes/tasks';
import { financeRouter } from './routes/finance';
import { loansRouter } from './routes/loans';
import { contractsRouter } from './routes/contracts';
import { reportsRouter } from './routes/reports';
import { ensureWhatsAppSchema } from './db/whatsapp-schema';
import { ensureBrokerApplicationSchema } from './db/broker-application-schema';
import { ensureVehicleRequestSchema } from './db/vehicle-request-schema';
import { ensureContractSchema } from './db/contract-schema';
import { ownerApprovalsRouter } from './routes/owner-approvals';
import { showroomPartnershipsRouter } from './routes/showroom-partnerships';
import { notificationsRouter } from './routes/notifications';
import { ensureNotificationsSchema } from './db/notifications-schema';

/**
 * The old `.html` addresses are the same content as the clean URLs. A 301 tells
 * search engines which URL is canonical instead of indexing both. `/car.html`
 * without an id has no content of its own, so it goes to the inventory.
 */
const LEGACY_PAGE_REDIRECTS: Record<string, string> = {
  '/index.html': '/',
  '/charging.html': '/charging',
  '/financing.html': '/financing',
  '/contact.html': '/contact',
  '/amabwiriza.html': '/amabwiriza',
  '/ev-hub.html': '/electric-cars-rwanda',
  '/privacy-policy.html': '/privacy-policy',
  '/terms-of-service.html': '/terms-of-service',
  '/data-deletion.html': '/data-deletion',
};

export function createApp(): Express {
  ensureDirs();

  const app = express();

  // Mapbox GL is only reachable when a token is configured, so the policy stays
  // tight for sites that do not use the map. Mapbox additionally needs a worker
  // (blob:) and its own event/tile hosts.
  const mapbox = config.charging.map.mapboxToken
    ? ['https://api.mapbox.com', 'https://events.mapbox.com']
    : [];

  // Security headers
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://cdnjs.cloudflare.com', ...mapbox],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'https://cdnjs.cloudflare.com', ...mapbox],
          imgSrc: ["'self'", 'data:', 'https:'],
          scriptSrc: ["'self'", 'https://cdnjs.cloudflare.com', ...mapbox],
          connectSrc: ["'self'", ...mapbox],
          workerSrc: ["'self'", 'blob:', ...mapbox],
          childSrc: ["'self'", 'blob:'],
        },
      },
    })
  );

  // Enable gzip compression
  app.use(compression());

  // CORS for API access. Same-origin (the site and its admin live on one
  // domain) needs no special headers; only explicitly allowlisted origins may
  // do cross-origin requests with credentials, so a hostile page can never
  // ride on the browser's admin session.
  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin) return cb(null, false);
        if (config.corsOrigins.includes(origin)) return cb(null, origin);
        cb(null, false);
      },
      credentials: true,
    })
  );

  // Request logging
  app.use(morgan('combined'));

  // Parse JSON and URL-encoded bodies. The raw bytes are kept for the WhatsApp
  // webhook, whose `X-Hub-Signature-256` is an HMAC over exactly those bytes.
  // Meta history chunks can be several MB, so only the webhook route gets a
  // higher bounded limit; every other JSON route stays at 512kb.
  const captureRawBody = (req: Request, _res: Response, buf: Buffer) => {
    (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
  };
  app.use('/api/whatsapp/webhook', express.json({ limit: '4mb', verify: captureRawBody }));
  app.use(
    express.json({
      limit: '512kb',
      verify: captureRawBody,
    })
  );
  app.use(express.urlencoded({ extended: true }));

  // Admin sessions (stateless signed cookies — no server-side store).
  // Works on Vercel serverless without external DB/KV.
  // Fail fast, with a list of names (never values), when a production deploy is
  // missing a required variable.
  assertProductionEnv();

  // Vercel sits behind a proxy; trust the forwarded headers so `secure` cookies
  // and `req.protocol` are correct.
  app.set('trust proxy', 1);

  app.use(
    createStatelessSession({
      cookieName: 'admin_session',
      secret: config.sessionSecret,
      ttlMs: config.sessionTtl,
      secureAuto: true,
      sameSite: 'lax',
      httpOnly: true,
    })
  );

  // Serve uploaded photos from wherever they are configured to live. Mounted
  // before the public dir so these always win, including when UPLOAD_DIR sits
  // outside the public folder (for example on a mounted volume).
  app.use(
    '/images/cars',
    express.static(UPLOAD_DIR, { maxAge: '7d', fallthrough: true })
  );
  app.use(
    '/images/hero',
    express.static(HERO_UPLOAD_DIR, { maxAge: '7d', fallthrough: true })
  );

  // Canonicalise the legacy `.html` addresses (308/301 are permanent; GET/HEAD
  // only, so an API-style POST to one of these paths is not silently rewritten).
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path === '/car.html') {
      const id = String((req.query as Record<string, unknown>).id ?? '').trim();
      return res.redirect(301, /^[1-9]\d*$/.test(id) ? `/car/${id}` : '/#inventory');
    }
    const target = LEGACY_PAGE_REDIRECTS[req.path];
    if (!target) return next();
    res.redirect(301, target);
  });

  // Sitemap and robots.txt are generated (the sitemap includes live inventory
  // and both must use the canonical www host). Mounted before the static dir so
  // a leftover file can never shadow them.
  app.use('/', seoRouter);

  // Serve static files
  app.use(
    express.static(PUBLIC_DIR, {
      setHeaders: (res, path) => {
        if (path.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
      },
    })
  );

  // Routes
  // Wait for the one-time local JSON import before entering API handlers.
  // Initialization errors fail closed with 503; requests must not run against
  // a partially initialized database. PostgreSQL schema init remains lazy and
  // is checked by the driver's ready promise on the first query.
  app.use((_req, res, next) => {
    dbReady.then(() => next(), (err) => {
      console.error('[db] startup initialization failed:', (err as Error)?.message || 'unknown error');
      res.status(503).json({ error: 'Database initialization failed' });
    });
  });

  app.use('/api/admin', adminAuthRouter);
  app.use('/api/cars', carsRouter);
  app.use('/api/chat', chatRouter);
  app.use('/api/whatsapp', whatsappRouter);
  app.use('/api/scrape', scrapeRouter);
  app.use('/api/ai/enrich', enrichRouter);
  app.use('/api/leads', leadsRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/categories', categoriesRouter);
  app.use('/api/charging', chargingRouter);
  app.use('/api/discovery', discoveryRouter);
  // Internal CRM: dealers, models, units, offers, photos, activity. Every route
  // is `requireAdmin`; nothing here is reachable from the public site. The CRM
  // schema is registered here as an additive init task, so the admin screens have
  // tables to read and write. It creates only new CRM tables and never touches
  // `cars`, `leads` or any public table.
  ensureCrmSchema();
  // Customer 360 is additive. crm-schema.ts queues customers first because its
  // partnership/finance tables declare PostgreSQL foreign keys to customers(id);
  // CRM then creates the shared activity_events table before requests are served.
  ensureCustomerSchema();
  ensureEmployeeSchema();
  ensureAuthSessionSchema();
  ensureNotificationsSchema();
  ensureWorkSchema();
  ensureWhatsAppSchema();
  ensureBrokerApplicationSchema();
  ensureVehicleRequestSchema();
  ensureContractSchema();
  app.use('/api/crm', crmRouter);
  app.use('/api/vehicle-requests', vehicleRequestsRouter);
  app.use('/api/customers', customersRouter);
  app.use('/api/tasks', tasksRouter);
  app.use('/api/finance', financeRouter);
  app.use('/api/loans', loansRouter);
app.use('/api/contracts', contractsRouter);
  app.use('/api/reports', reportsRouter);
  app.use('/api/owner-approvals', ownerApprovalsRouter);
  app.use('/api/showroom-partnerships', showroomPartnershipsRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/cron', cronRouter);
  app.use('/api/health', healthRouter);

  // Admin panel page
  app.use('/admin', adminPageRouter);

  // Dedicated public pages (clean URLs) served from the static directory.
  app.use('/', pagesRouter);

  // 404 handler for API routes
  app.use('/api/*', (_req, res) => {
    res.status(404).json({
      error: 'Not Found',
      message: 'API endpoint does not exist',
    });
  });

  // Any other unmatched path is a broken link, not an API call: serve the
  // branded 404 page instead of Express's bare default so a mistyped URL still
  // looks like the site.
  app.use((_req: Request, res: Response) => {
    res.status(404);
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(PUBLIC_DIR, '404.html'));
  });

  // Error handling middleware
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
    // Keep stack traces server-side; clients only ever see a generic message.
    console.error(`[error] ${req.method} ${req.originalUrl}`, err.stack || err);

    let status = 500;
    if ((err as NodeJS.ErrnoException & { name?: string }).name === 'MulterError') {
      status = 400;
    }
    const message =
      config.nodeEnv === 'production' && status === 500
        ? 'Internal Server Error'
        : err.message || 'Internal Server Error';
    res.status(status).json({ error: message });
  });

  return app;
}