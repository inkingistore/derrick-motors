"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.adminAuthRouter = void 0;
const express_1 = require("express");
const path_1 = __importDefault(require("path"));
const crypto_1 = __importDefault(require("crypto"));
const config_1 = require("../config");
const require_admin_1 = require("../middleware/require-admin");
const upload_1 = require("../lib/upload");
const resize_1 = require("../lib/resize");
const storage_1 = require("../lib/storage");
const rate_limit_1 = require("../lib/rate-limit");
exports.adminAuthRouter = (0, express_1.Router)();
/**
 * Constant-time password comparison. Both sides are hashed to a fixed size
 * first so `timingSafeEqual` cannot leak the stored length.
 */
function safeEqual(a, b) {
    const ha = crypto_1.default.createHash('sha256').update(String(a)).digest();
    const hb = crypto_1.default.createHash('sha256').update(String(b)).digest();
    return crypto_1.default.timingSafeEqual(ha, hb);
}
exports.adminAuthRouter.post('/login', async (req, res) => {
    try {
        const ip = (0, rate_limit_1.clientIp)(req);
        // Rate limiting is best-effort: if the counter store is unavailable we must
        // still let a legitimate admin in rather than turning every login into a 500.
        try {
            const limit = await (0, rate_limit_1.consumeRateLimit)(`admin-login:${ip}`, config_1.config.auth.loginMaxAttempts, config_1.config.auth.loginWindowMs);
            if (!limit.allowed) {
                return res
                    .status(429)
                    .json({ error: 'Too many login attempts — please wait a few minutes and try again.' });
            }
        }
        catch (limitErr) {
            console.error('[admin.login] rate limit unavailable:', limitErr.message);
        }
        const { password } = req.body || {};
        if (!config_1.config.adminPassword) {
            return res.status(500).json({ error: 'Admin password not configured' });
        }
        if (safeEqual(String(password || ''), config_1.config.adminPassword)) {
            req.__setStatelessSession?.({ isAdmin: true });
            if (!req.session?.isAdmin)
                req.session = { isAdmin: true };
            return res.json({ ok: true });
        }
        res.status(401).json({ error: 'Wrong password' });
    }
    catch (err) {
        console.error('[admin.login] error:', err.message, err);
        const detail = req.query && req.query.debug === '1' ? err.stack || err.message : undefined;
        res.status(500).json({ error: 'Internal Server Error', ...(detail ? { detail } : {}) });
    }
});
exports.adminAuthRouter.post('/logout', (req, res) => {
    req.__clearStatelessSession?.();
    req.session = {};
    res.json({ ok: true });
});
exports.adminAuthRouter.get('/me', (req, res) => {
    res.json({ isAdmin: !!(req.session && req.session.isAdmin) });
});
// Upload an image (admin only). purpose=car -> /images/cars/, purpose=hero -> /images/hero/
// On Vercel the image goes to Supabase Storage and `path` is an absolute URL.
// A numeric `resize` field (max width in px, e.g. 1600 for gallery photos)
// downscales the image server-side first; the main car photo and hero are
// uploaded without it and always keep their original full quality.
exports.adminAuthRouter.post('/upload', require_admin_1.requireAdmin, upload_1.upload.single('image'), async (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'No image uploaded' });
    }
    const purpose = req.body && req.body.purpose === 'hero' ? 'hero' : 'car';
    const requestedWidth = req.body && typeof req.body.resize === 'string' ? Number.parseInt(req.body.resize, 10) : NaN;
    let buffer = req.file.buffer;
    let mimetype = req.file.mimetype;
    let ext = path_1.default.extname(req.file.originalname).toLowerCase();
    if (Number.isInteger(requestedWidth) && requestedWidth > 0 && requestedWidth <= 4096) {
        const resized = await (0, resize_1.resizeToWidth)(buffer, requestedWidth);
        if (resized) {
            buffer = resized.buffer;
            mimetype = resized.mimetype;
            ext = `.${resized.ext}`;
        }
    }
    try {
        const storedPath = await (0, storage_1.storeUpload)({ originalname: `upload${ext}`, buffer, mimetype }, purpose);
        res.status(201).json({ path: storedPath });
    }
    catch (err) {
        console.error('[upload] failed to store image:', err.message, err);
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to store image' });
    }
});
//# sourceMappingURL=admin-auth.js.map