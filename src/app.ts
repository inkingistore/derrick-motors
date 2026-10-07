import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cors from 'cors';
import morgan from 'morgan';
import session from 'express-session';
import fs from 'fs';
import path from 'path';
import { config } from './config';
import { FileStore } from './lib/session-store';
import { ensureDirs, PUBLIC_DIR, DATA_DIR, UPLOAD_DIR, HERO_UPLOAD_DIR } from './lib/paths';
import { adminAuthRouter } from './routes/admin-auth';
import { carsRouter } from './routes/cars';
import { chatRouter } from './routes/chat';
import { whatsappRouter } from './routes/whatsapp';
import { scrapeRouter } from './routes/scrape';
import { enrichRouter } from './routes/enrich';
import { leadsRouter } from './routes/leads';
import { chargingRouter } from './routes/charging';
import { registerProviders } from './services/charging/sync';
import { settingsRouter, categoriesRouter } from './routes/settings';
import { healthRouter } from './routes/health';
import { adminPageRouter } from './routes/admin-page';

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

  // CORS for API access
  app.use(cors({ origin: true, credentials: true }));

  // Request logging
  app.use(morgan('combined'));

  // Parse JSON and URL-encoded bodies
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // Admin sessions (file-backed)
  const SESSION_DIR = path.join(DATA_DIR, 'sessions');
  if (fs.existsSync(SESSION_DIR)) {
    fs.readdirSync(SESSION_DIR).forEach((f) => {
      const p = path.join(SESSION_DIR, f);
      try {
        if (Date.now() - fs.statSync(p).mtimeMs > config.sessionTtl) fs.unlinkSync(p);
      } catch {
        /* ignore */
      }
    });
  }

  app.use(
    session({
      secret: config.sessionSecret,
      store: new FileStore(SESSION_DIR),
      resave: false,
      saveUninitialized: false,
      rolling: true,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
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
  // Registers charging providers up-front so the admin monitoring view always
  // has a row to show, even before the first sync runs.
  registerProviders();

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
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err.stack);
    res.status(500).json({
      error: err.message || 'Internal Server Error',
    });
  });

  return app;
}