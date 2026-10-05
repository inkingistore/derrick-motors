const express = require('express');
const helmet = require('helmet');
const compression = require('compression');
const cors = require('cors');
const morgan = require('morgan');
const session = require('express-session');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
require('dotenv').config();

const aiAgent = require('./src/ai-agent');
const scraper = require('./src/scraper');
const aiEnrich = require('./src/ai-enrich');
const db = require('./src/db');

const app = express();
const PORT = process.env.PORT || 3000;

const AI_PROVIDER = (process.env.AI_PROVIDER || 'gemini').toLowerCase();
let carCache = null;
function cachedCars() {
    if (carCache === null) carCache = loadCars();
    return carCache;
}
function invalidateCarCache() { carCache = null; }

const DATA_DIR = path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(__dirname, 'public', 'images', 'cars');
const HERO_UPLOAD_DIR = path.join(__dirname, 'public', 'images', 'hero');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(HERO_UPLOAD_DIR)) fs.mkdirSync(HERO_UPLOAD_DIR, { recursive: true });

const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || '').trim();
const SESSION_SECRET = process.env.SESSION_SECRET || 'volt-rwanda-dev-secret';

function loadCars() {
    return db.cars.all();
}

const DEFAULT_CATEGORIES = db.settings.defaults().categories;

function loadSettings() {
    const stored = db.settings.get('site') || {};
    const merged = { heroImage: '', categories: [...DEFAULT_CATEGORIES], ...stored };
    merged.heroImage = typeof merged.heroImage === 'string' ? merged.heroImage : '';
    merged.categories = Array.isArray(merged.categories) && merged.categories.length
        ? [...new Set(merged.categories.map(c => String(c).trim().toLowerCase()).filter(Boolean))]
        : [...DEFAULT_CATEGORIES];
    return merged;
}

function saveSettings(settings) {
    db.settings.set('site', settings);
}

// Security headers
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://cdnjs.cloudflare.com"],
            fontSrc: ["'self'", "https://fonts.gstatic.com", "https://cdnjs.cloudflare.com"],
            imgSrc: ["'self'", "data:", "https:", "http:"],
            scriptSrc: ["'self'", "https://cdnjs.cloudflare.com"],
            // Allow inline event handlers (e.g. car thumbnail onerror fallbacks)
            scriptSrcAttr: ["'unsafe-inline'"]
        }
    }
}));

// Enable gzip compression
app.use(compression());

// CORS for API access
app.use(cors({ origin: true, credentials: true }));

// Request logging
app.use(morgan('combined'));

// Parse JSON and URL-encoded bodies
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Admin sessions
class FileStore extends session.Store {
    constructor(dir) {
        super();
        this.dir = dir;
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    }

    _file(sid) {
        return path.join(this.dir, sid + '.json');
    }

    get(sid, cb) {
        fs.readFile(this._file(sid), 'utf8', (err, data) => {
            if (err) return cb(null, null);
            try { cb(null, JSON.parse(data)); } catch (e) { cb(null, null); }
        });
    }

    set(sid, sess, cb) {
        fs.writeFile(this._file(sid), JSON.stringify(sess), (err) => {
            if (cb) cb(err);
        });
    }

    destroy(sid, cb) {
        fs.unlink(this._file(sid), () => {
            if (cb) cb(null);
        });
    }

    touch(sid, sess, cb) {
        this.set(sid, sess, cb);
    }
}

const SESSION_DIR = path.join(DATA_DIR, 'sessions');
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000; // 30 days

if (fs.existsSync(SESSION_DIR)) {
    fs.readdirSync(SESSION_DIR).forEach((f) => {
        const p = path.join(SESSION_DIR, f);
        try {
            if (Date.now() - fs.statSync(p).mtimeMs > SESSION_TTL) fs.unlinkSync(p);
        } catch (e) { /* ignore */ }
    });
}

app.use(session({
    secret: SESSION_SECRET,
    store: new FileStore(SESSION_DIR),
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: SESSION_TTL
    }
}));

// Serve static files
app.use(express.static(path.join(__dirname, 'public'), {
    setHeaders: (res, path) => {
        if (path.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
    }
}));

// Image uploads (cars by default, hero when purpose=hero)
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const purpose = req.body && req.body.purpose === 'hero' ? 'hero' : 'car';
        cb(null, purpose === 'hero' ? HERO_UPLOAD_DIR : UPLOAD_DIR);
    },
    filename: (req, file, cb) => {
        const purpose = req.body && req.body.purpose === 'hero' ? 'hero' : 'car';
        const ext = path.extname(file.originalname).toLowerCase();
        cb(null, `${purpose}-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const allowed = ['.jpg', '.jpeg', '.png', '.webp'];
        const ext = path.extname(file.originalname).toLowerCase();
        if (allowed.includes(ext)) {
            cb(null, true);
        } else {
            cb(new Error('Only images are allowed (JPG, PNG, WEBP)'));
        }
    }
});

// ===== Helper: admin-only guard =====
function requireAdmin(req, res, next) {
    if (req.session && req.session.isAdmin) return next();
    res.status(401).json({ error: 'Unauthorized' });
}

// ===== Admin auth =====
app.post('/api/admin/login', (req, res) => {
    const { password } = req.body || {};
    if (!ADMIN_PASSWORD) {
        return res.status(500).json({ error: 'Admin password not configured' });
    }
    if (password === ADMIN_PASSWORD) {
        req.session.isAdmin = true;
        return res.json({ ok: true });
    }
    res.status(401).json({ error: 'Wrong password' });
});

app.post('/api/admin/logout', (req, res) => {
    req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/admin/me', (req, res) => {
    res.json({ isAdmin: !!(req.session && req.session.isAdmin) });
});

// ===== Cars API =====
app.get('/api/cars', (req, res) => {
    res.json({ cars: loadCars() });
});

app.post('/api/cars', requireAdmin, (req, res) => {
    const { name, category, price, range, battery, badge, image, gallery, year, location } = req.body || {};
    if (!name || !category || !price) {
        return res.status(400).json({ error: 'Name, category and price are required' });
    }

    const galleryArr = Array.isArray(gallery) ? gallery.filter(p => typeof p === 'string') : [];

    const car = {
        id: db.cars.nextId(),
        name: String(name).trim(),
        category: String(category).trim(),
        price: Number(price) || 0,
        year: year ? Number(year) || null : null,
        location: String(location || '').trim() || null,
        range: String(range || ''),
        battery: String(battery || ''),
        badge: String(badge || ''),
        image: String(image || ''),
        gallery: galleryArr
    };

    db.cars.insert(car);
    invalidateCarCache();
    res.status(201).json({ car });
});

app.put('/api/cars/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.cars.get(id);
    if (!existing) {
        return res.status(404).json({ error: 'Car not found' });
    }

    const { name, category, price, range, battery, badge, image, gallery, year, location } = req.body || {};
    const updated = { ...existing };
    if (name !== undefined) updated.name = String(name).trim();
    if (category !== undefined) updated.category = String(category).trim();
    if (price !== undefined) updated.price = Number(price) || 0;
    if (year !== undefined) updated.year = year ? Number(year) || null : null;
    if (location !== undefined) updated.location = String(location || '').trim() || null;
    if (range !== undefined) updated.range = String(range);
    if (battery !== undefined) updated.battery = String(battery);
    if (badge !== undefined) updated.badge = String(badge);
    if (image !== undefined) updated.image = String(image);
    if (Array.isArray(gallery)) {
        const oldGallery = Array.isArray(updated.gallery) ? updated.gallery : [];
        updated.gallery = gallery.filter(p => typeof p === 'string');
        // Remove local files that were in old gallery but not in new
        const newSet = new Set(updated.gallery);
        for (const p of oldGallery) {
            if (!newSet.has(p) && p.startsWith('/images/cars/')) {
                fs.unlink(path.join(__dirname, 'public', p), () => {});
            }
        }
    }

    db.cars.update(id, updated);
    invalidateCarCache();
    res.json({ car: updated });
});

app.delete('/api/cars/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const removed = db.cars.get(id);
    if (!removed) {
        return res.status(404).json({ error: 'Car not found' });
    }

    db.cars.remove(id);
    invalidateCarCache();

    // Remove uploaded image file(s) if they live on this server
    const filesToRemove = [];
    if (removed.image && removed.image.startsWith('/images/cars/')) {
        filesToRemove.push(removed.image);
    }
    if (Array.isArray(removed.gallery)) {
        for (const p of removed.gallery) {
            if (p.startsWith('/images/cars/')) filesToRemove.push(p);
        }
    }
    for (const p of filesToRemove) {
        fs.unlink(path.join(__dirname, 'public', p), () => {});
    }

    res.json({ ok: true });
});

// ===== AI tools =====

// ===== Shared AI brain (website chat widget + WhatsApp assistant) =====
// opts.senderPhone lets WhatsApp auto-fill the customer's phone when a lead
// is saved without one.
async function agentReply(messages, opts = {}) {
    const cars = cachedCars();
    const systemPrompt = aiAgent.buildSystemPrompt({ cars, env: process.env });

    const tools = [
        {
            name: 'search_cars',
            description: 'Search available cars by name, brand, category (city/sedan/suv/pickup/hatchback/mpv), budget (min/max price in RWF), year, fuel.',
            parameters: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: 'Free text query' },
                    minPrice: { type: 'number', description: 'Minimum price RWF' },
                    maxPrice: { type: 'number', description: 'Maximum price RWF' },
                },
            },
        },
        {
            name: 'loan_plan',
            description: 'Calculate an installment (ideni) payment plan for a car price.',
            parameters: {
                type: 'object',
                properties: { price: { type: 'number', description: 'Selling price in RWF' } },
                required: ['price'],
            },
        },
        {
            name: 'save_lead',
            description: 'Save a customer lead when they ask to be contacted, booked for a test drive, or share their phone.',
            parameters: {
                type: 'object',
                properties: {
                    name: { type: 'string' },
                    phone: { type: 'string' },
                    interest: { type: 'string' },
                },
            },
        },
    ];

    async function runTool(name, args) {
        const all = cachedCars().filter((c) => c.status !== 'sold');
        switch (name) {
            case 'search_cars': {
                const q = String(args.query || '').toLowerCase().trim();
                const words = q.split(/\s+/).filter(Boolean);
                let results = all;
                if (args.minPrice != null) results = results.filter((c) => c.price >= args.minPrice);
                if (args.maxPrice != null) results = results.filter((c) => c.price <= args.maxPrice);
                if (words.length) {
                    results = results.filter((c) => {
                        const hay = [c.name, c.category, c.fuel, c.transmission, c.body, c.location, c.notes || '', c.keywords || '']
                            .join(' ').toLowerCase();
                        return words.every((w) => hay.includes(w));
                    });
                }
                return {
                    count: results.length,
                    cars: results.map((c) => ({
                        id: c.id, name: c.name, price: c.price, year: c.year, category: c.category,
                        fuel: c.fuel, transmission: c.transmission, body: c.body, mileage: c.mileage,
                        range: c.range, battery: c.battery, image: c.image, location: c.location, notes: c.notes,
                    })),
                };
            }
            case 'loan_plan': {
                const price = Number(args.price) || 0;
                const downPct = Number(process.env.DOWN_PAYMENT_PERCENT || 30);
                const minM = Number(process.env.LOAN_MONTHS_MIN || 3);
                const maxM = Number(process.env.LOAN_MONTHS_MAX || 6);
                const down = Math.round(price * (downPct / 100));
                const base = price - down;
                const months = [];
                for (let m = minM; m <= maxM; m++) {
                    months.push({ months: m, total: base, monthly: Math.round(base / m) });
                }
                return { price, downPayment: down, cash: price, options: months };
            }
            case 'save_lead': {
                const phone = String(args.phone || '').trim() || String(opts.senderPhone || '').trim();
                const lead = db.leads.add({ name: args.name || '', phone, interest: args.interest || '', at: new Date().toISOString() });
                console.log('\n=== NEW LEAD ===');
                console.log(JSON.stringify(lead, null, 2));
                console.log('================\n');
                return { ok: true, message: 'Customer saved. We will call them shortly.' };
            }
            default:
                return { ok: false, error: 'Unknown tool' };
        }
    }

    return aiAgent.completeWithTools({
        provider: AI_PROVIDER,
        messages,
        systemPrompt,
        tools,
        runTool,
    });
}

// Chat with the AI sales agent (website chat widget).
app.post('/api/chat', async (req, res) => {
    const { messages } = req.body;
    if (!Array.isArray(messages) || !messages.length) {
        return res.status(400).json({ error: 'messages required' });
    }
    try {
        const reply = await agentReply(messages);
        res.json({ reply });
    } catch (err) {
        console.error('chat error:', err.message);
        res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
});

// ===== AI WhatsApp assistant (Meta Cloud API) =====
const whatsapp = require('./src/whatsapp');
const waHistory = new Map();
const WA_HISTORY_MAX = 40;

async function waAgentReply(from, text) {
    const history = waHistory.get(from) || [];
    history.push({ role: 'user', content: String(text).trim() });
    const trimmed = history.slice(-WA_HISTORY_MAX);
    const reply = await agentReply(trimmed, { senderPhone: from });
    waHistory.set(from, [...trimmed, { role: 'assistant', content: reply }].slice(-WA_HISTORY_MAX));
    return reply;
}

// Webhook verification — called once by Meta when you set the webhook URL.
app.get('/api/whatsapp/webhook', (req, res) => {
    const challenge = whatsapp.handleVerification(req.query);
    if (challenge !== null) return res.type('text/plain').send(challenge);
    res.status(403).send('Webhook verification failed');
});

// Incoming WhatsApp messages.
app.post('/api/whatsapp/webhook', async (req, res) => {
    res.status(200).json({ ok: true });
    try {
        const results = await whatsapp.handleWebhook(req.body, waAgentReply);
        for (const r of results) {
            if (r.error) console.log(`[WhatsApp] ${r.from}: ERROR ${r.error}`);
        }
        if (results.length) console.log(`[WhatsApp] handled ${results.length} message(s)`);
    } catch (err) {
        console.error('[WhatsApp] webhook error:', err.message);
    }
});

// Config status — handy to confirm the webhook is ready.
app.get('/api/whatsapp/status', (_req, res) => {
    res.json({ configured: whatsapp.isConfigured(), missing: whatsapp.missingConfig() });
});

// Scrape a car listing URL and return candidates.
app.post('/api/scrape/scan', requireAdmin, async (req, res) => {
    const { url } = req.body || {};
    if (!url || typeof url !== 'string') return res.status(400).json({ error: 'url required' });
    try {
        const result = await scraper.scanCarUrl(url);
        res.json(result);
    } catch (err) {
        console.error('scrape error:', err.message);
        res.status(500).json({ error: err.message || 'Scrape failed' });
    }
});

// Import scraped/selected candidates into inventory.
app.post('/api/scrape/import', requireAdmin, (req, res) => {
    const { items } = req.body || {};
    if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'items required' });

    const created = [];
    for (const it of items) {
        if (!it.name) continue;
        const yearMatch = String(it.year || it.name || '').match(/\b(19|20)\d{2}\b/);
        const car = {
            name: String(it.name).trim().slice(0, 120),
            category: String(it.category || it.body || 'sedan').toLowerCase(),
            price: Number(it.price) || 0,
            year: yearMatch ? Number(yearMatch[0]) : (Number(it.year) || null),
            location: String(it.location || 'Kigali').trim() || null,
            range: String(it.range || ''),
            battery: String(it.battery || ''),
            badge: String(it.badge || ''),
            image: String(it.image || ''),
            gallery: Array.isArray(it.gallery) ? it.gallery : [],
            source_url: String(it.url || ''),
            notes: String(it.notes || ''),
            status: 'available',
        };
        const saved = db.cars.insert(car);
        created.push(saved);
    }
    invalidateCarCache();
    res.status(201).json({ imported: created.length, cars: created });
});

// AI-enrich one or more cars (fill description, notes, keywords, category, fuel, transmission).
app.post('/api/ai/enrich', requireAdmin, async (req, res) => {
    const { cars } = req.body || {};
    const ids = Array.isArray(cars) && cars.length
        ? cars.map(String)
        : cachedCars().map((c) => String(c.id));
    const list = cachedCars().filter((c) => ids.includes(String(c.id)));

    if (!list.length) return res.status(400).json({ error: 'No cars to enrich' });

    try {
        const results = await aiEnrich.enrichCars(list, { provider: AI_PROVIDER });
        let updated = 0;
        const perCar = results.map((r) => {
            if (r.error || !r.enriched) return { id: r.car.id, ok: false, error: r.error || 'No output' };
            const current = db.cars.get(r.car.id);
            if (current) {
                const e = r.enriched;
                if (e.description) current.notes = e.description;
                if (e.notes && !current.notesExtra) current.notesExtra = e.notes;
                if (e.keywords) current.keywords = e.keywords;
                if (e.categoryGuess) current.category = e.categoryGuess;
                if (e.fuelGuess) current.fuel = e.fuelGuess;
                if (e.transmissionGuess) current.transmission = e.transmissionGuess;
                db.cars.update(r.car.id, current);
                updated++;
            }
            return { id: r.car.id, ok: true };
        });
        invalidateCarCache();
        res.json({ updated, results: perCar });
    } catch (err) {
        console.error('enrich error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// List saved leads (admin).
app.get('/api/leads', requireAdmin, (_req, res) => {
    res.json({ leads: db.leads.all() });
});

// Save a lead directly from the site contact form (public, no AI key needed).
app.post('/api/leads', (req, res) => {
    try {
        const name = String((req.body && req.body.name) || '').trim();
        const phone = String((req.body && req.body.phone) || '').trim();
        const interest = String((req.body && req.body.interest) || '').trim();
        if (!name || !phone) {
            return res.status(400).json({ error: 'Name and phone are required.' });
        }
        const lead = db.leads.add({ name, phone, interest: interest || 'General interest', at: new Date().toISOString() });
        res.status(201).json({ ok: true, lead });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Upload an image (admin only). purpose=car -> /images/cars/, purpose=hero -> /images/hero/
app.post('/api/admin/upload', requireAdmin, upload.single('image'), (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'No image uploaded' });
    }
    const purpose = req.body && req.body.purpose === 'hero' ? 'hero' : 'cars';
    res.status(201).json({ path: `/images/${purpose}/${req.file.filename}` });
});

// ===== Site settings =====
app.get('/api/settings', (req, res) => {
    res.json(loadSettings());
});

app.put('/api/settings', requireAdmin, (req, res) => {
    const settings = loadSettings();
    const { heroImage } = req.body || {};

    if (heroImage !== undefined && typeof heroImage !== 'string') {
        return res.status(400).json({ error: 'Invalid hero image value' });
    }

    // Delete the previous locally-uploaded hero photo when replaced
    if (heroImage !== undefined) {
        const oldHero = settings.heroImage;
        settings.heroImage = heroImage;
        if (oldHero && oldHero !== heroImage && oldHero.startsWith('/images/hero/')) {
            const filePath = path.join(__dirname, 'public', oldHero);
            fs.unlink(filePath, () => {});
        }
    }

    saveSettings(settings);
    res.json(settings);
});

// ===== Car categories =====
app.get('/api/categories', (req, res) => {
    res.json(loadSettings().categories);
});

app.put('/api/categories', requireAdmin, (req, res) => {
    const settings = loadSettings();
    const { categories } = req.body || {};
    if (!Array.isArray(categories)) {
        return res.status(400).json({ error: 'categories must be an array' });
    }
    const clean = [...new Set(categories.map(c => String(c).trim().toLowerCase()).filter(Boolean))];
    settings.categories = clean;
    saveSettings(settings);
    res.json(settings.categories);
});

// ===== Admin panel page =====
app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin', 'index.html'));
});

// API health check endpoint
app.get('/api/health', (req, res) => {
    res.status(200).json({
        status: 'ok',
        service: 'DERRICK Motors - AI Car Dealership',
        timestamp: new Date().toISOString()
    });
});

// 404 handler for API routes
app.use('/api/*', (req, res) => {
    res.status(404).json({
        error: 'Not Found',
        message: 'API endpoint does not exist'
    });
});

// Error handling middleware
app.use((err, req, res, next) => {
    console.error(err.stack);
    res.status(err.status || 500).json({
        error: err.message || 'Internal Server Error'
    });
});

// Start server (export for testing, listen only when run directly)
if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`========================================`);
        console.log(`  DERRICK Motors - AI Car Dealership`);
        console.log(`  Server running on http://localhost:${PORT}`);
        console.log(`  Admin panel at http://localhost:${PORT}/admin`);
        console.log(`  AI agent: ${AI_PROVIDER}`);
        console.log(`  Environment: ${process.env.NODE_ENV || 'development'}`);
        console.log(`========================================`);
    });
}

module.exports = app;// restart-test
