"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createApp = createApp;
const express_1 = __importDefault(require("express"));
const helmet_1 = __importDefault(require("helmet"));
const compression_1 = __importDefault(require("compression"));
const cors_1 = __importDefault(require("cors"));
const morgan_1 = __importDefault(require("morgan"));
const path_1 = __importDefault(require("path"));
const config_1 = require("./config");
const stateless_session_1 = require("./middleware/stateless-session");
const paths_1 = require("./lib/paths");
const admin_auth_1 = require("./routes/admin-auth");
const cars_1 = require("./routes/cars");
const chat_1 = require("./routes/chat");
const whatsapp_1 = require("./routes/whatsapp");
const scrape_1 = require("./routes/scrape");
const enrich_1 = require("./routes/enrich");
const leads_1 = require("./routes/leads");
const charging_1 = require("./routes/charging");
const discovery_1 = require("./routes/discovery");
const cron_1 = require("./routes/cron");
const settings_1 = require("./routes/settings");
const health_1 = require("./routes/health");
const admin_page_1 = require("./routes/admin-page");
const pages_1 = require("./routes/pages");
const db_1 = require("./db");
function createApp() {
    (0, paths_1.ensureDirs)();
    const app = (0, express_1.default)();
    // Mapbox GL is only reachable when a token is configured, so the policy stays
    // tight for sites that do not use the map. Mapbox additionally needs a worker
    // (blob:) and its own event/tile hosts.
    const mapbox = config_1.config.charging.map.mapboxToken
        ? ['https://api.mapbox.com', 'https://events.mapbox.com']
        : [];
    // Security headers
    app.use((0, helmet_1.default)({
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
    }));
    // Enable gzip compression
    app.use((0, compression_1.default)());
    // CORS for API access. Same-origin (the site and its admin live on one
    // domain) needs no special headers; only explicitly allowlisted origins may
    // do cross-origin requests with credentials, so a hostile page can never
    // ride on the browser's admin session.
    app.use((0, cors_1.default)({
        origin: (origin, cb) => {
            if (!origin)
                return cb(null, false);
            if (config_1.config.corsOrigins.includes(origin))
                return cb(null, origin);
            cb(null, false);
        },
        credentials: true,
    }));
    // Request logging
    app.use((0, morgan_1.default)('combined'));
    // Parse JSON and URL-encoded bodies
    app.use(express_1.default.json());
    app.use(express_1.default.urlencoded({ extended: true }));
    // Admin sessions (stateless signed cookies — no server-side store).
    // Works on Vercel serverless without external DB/KV.
    if (config_1.config.nodeEnv === 'production' && !process.env.SESSION_SECRET) {
        throw new Error('SESSION_SECRET must be set in production');
    }
    if (config_1.config.nodeEnv === 'production' && !process.env.ADMIN_PASSWORD) {
        throw new Error('ADMIN_PASSWORD must be set in production');
    }
    // Vercel sits behind a proxy; trust the forwarded headers so `secure` cookies
    // and `req.protocol` are correct.
    app.set('trust proxy', 1);
    app.use((0, stateless_session_1.createStatelessSession)({
        cookieName: 'admin_session',
        secret: config_1.config.sessionSecret,
        ttlMs: config_1.config.sessionTtl,
        secureAuto: true,
        sameSite: 'lax',
        httpOnly: true,
    }));
    // Serve uploaded photos from wherever they are configured to live. Mounted
    // before the public dir so these always win, including when UPLOAD_DIR sits
    // outside the public folder (for example on a mounted volume).
    app.use('/images/cars', express_1.default.static(paths_1.UPLOAD_DIR, { maxAge: '7d', fallthrough: true }));
    app.use('/images/hero', express_1.default.static(paths_1.HERO_UPLOAD_DIR, { maxAge: '7d', fallthrough: true }));
    // Serve static files
    app.use(express_1.default.static(paths_1.PUBLIC_DIR, {
        setHeaders: (res, path) => {
            if (path.endsWith('.html')) {
                res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            }
        },
    }));
    // Routes
    // Waits for the database driver and the one-time JSON import to settle
    // before any request reaches a handler (SQLite boot and Postgres lazy init
    // both finish through this promise; failures are logged, never fatal).
    app.use((_req, _res, next) => {
        db_1.dbReady.then(() => next(), () => next());
    });
    app.use('/api/admin', admin_auth_1.adminAuthRouter);
    app.use('/api/cars', cars_1.carsRouter);
    app.use('/api/chat', chat_1.chatRouter);
    app.use('/api/whatsapp', whatsapp_1.whatsappRouter);
    app.use('/api/scrape', scrape_1.scrapeRouter);
    app.use('/api/ai/enrich', enrich_1.enrichRouter);
    app.use('/api/leads', leads_1.leadsRouter);
    app.use('/api/settings', settings_1.settingsRouter);
    app.use('/api/categories', settings_1.categoriesRouter);
    app.use('/api/charging', charging_1.chargingRouter);
    app.use('/api/discovery', discovery_1.discoveryRouter);
    app.use('/api/cron', cron_1.cronRouter);
    app.use('/api/health', health_1.healthRouter);
    // Admin panel page
    app.use('/admin', admin_page_1.adminPageRouter);
    // Dedicated public pages (clean URLs) served from the static directory.
    app.use('/', pages_1.pagesRouter);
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
    app.use((_req, res) => {
        res.status(404);
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.sendFile(path_1.default.join(paths_1.PUBLIC_DIR, '404.html'));
    });
    // Error handling middleware
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    app.use((err, req, res, _next) => {
        // Keep stack traces server-side; clients only ever see a generic message.
        console.error(`[error] ${req.method} ${req.originalUrl}`, err.stack || err);
        let status = 500;
        if (err.name === 'MulterError') {
            status = 400;
        }
        const message = config_1.config.nodeEnv === 'production' && status === 500
            ? 'Internal Server Error'
            : err.message || 'Internal Server Error';
        res.status(status).json({ error: message });
    });
    return app;
}
//# sourceMappingURL=app.js.map