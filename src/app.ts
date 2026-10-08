import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cors from 'cors';
import morgan from 'morgan';
import session from 'express-session';
import path from 'path';
import { config } from './config';
import { createSessionStore } from './lib/session-store';
import { ensureDirs, PUBLIC_DIR, DATA_DIR, UPLOAD_DIR, HERO_UPLOAD_DIR } from './lib/paths';
import { adminAuthRouter } from './routes/admin-auth';
import { carsRouter } from './routes/cars';
import { chatRouter } from './routes/chat';
import { whatsappRouter } from './routes/whatsapp';
import { scrapeRouter } from './routes/scrape';
import { enrichRouter } from './routes/enrich';
import { leadsRouter } from './routes/leads';
import { chargingRouter } from './routes/charging';
import { cronRouter } from './routes/cron';
import { settingsRouter, categoriesRouter } from './routes/settings';
import { healthRouter } from './routes/health';
import { adminPageRouter } from './routes/admin-page';
import { dbReady } from './db';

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
          imgSrc: ["'self'", 'data:', 'https:', 'http:'],
          scriptSrc: ["'self'", 'https://cdnjs.cloudflare.com', ...mapbox],
          scriptSrcAttr: ["'unsafe-inline'"],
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

  // Parse JSON and URL-encoded bodies
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // Admin sessions. Postgres-backed on Vercel/Supabase so logins survive cold
  // starts and are shared across instances; file-backed for local development.
  const SESSION_DIR = path.join(DATA_DIR, 'sessions');
  if (config.nodeEnv === 'production' && !process.env.SESSION_SECRET) {
    throw new Error('SESSION_SECRET must be set in production');
  }
  if (config.nodeEnv === 'production' && !process.env.ADMIN_PASSWORD) {
    throw new Error('ADMIN_PASSWORD must be set in production');
  }

  // Vercel sits behind a proxy; trust the forwarded headers so `secure` cookies
  // and `req.protocol` are correct.
  app.set('trust proxy', 1);

  app.use(
    session({
      secret: config.sessionSecret,
      store: createSessionStore(SESSION_DIR),
      resave: false,
      saveUninitialized: false,
      rolling: true,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        // 'auto' -> Secure whenever the request arrives over HTTPS, which is
        // always true behind Vercel's proxy, and never locally over HTTP.
        secure: 'auto',
        maxAge: config.sessionTtl,
      },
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
  // Waits for the database driver and the one-time JSON import to settle
  // before any request reaches a handler (SQLite boot and Postgres lazy init
  // both finish through this promise; failures are logged, never fatal).
  app.use((_req, _res, next) => {
    dbReady.then(() => next(), () => next());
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
  app.use('/api/cron', cronRouter);
  app.use('/api/health', healthRouter);

  // Admin panel page
  app.use('/admin', adminPageRouter);

  // 404 handler for API routes
  app.use('/api/*', (_req, res) => {
    res.status(404).json({
      error: 'Not Found',
      message: 'API endpoint does not exist',
    });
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