"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.storageConfigured = storageConfigured;
exports.parseSupabaseRef = parseSupabaseRef;
exports.isOwnedImage = isOwnedImage;
exports.storeUpload = storeUpload;
exports.removeStoredImage = removeStoredImage;
exports.removeStoredImages = removeStoredImages;
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const supabase_js_1 = require("@supabase/supabase-js");
const paths_1 = require("./paths");
let cachedRemote = null;
function storageConfigured() {
    return Boolean((process.env.SUPABASE_URL || '').trim() &&
        (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim());
}
const OBJECT_RE = /\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/;
/** Splits a Supabase object public URL into bucket + name, or null. */
function parseSupabaseRef(ref) {
    const m = ref.match(OBJECT_RE);
    if (!m)
        return null;
    return { bucket: decodeURIComponent(m[1]), name: decodeURIComponent(m[2]) };
}
function remote() {
    if (cachedRemote)
        return cachedRemote;
    const url = (process.env.SUPABASE_URL || '').trim();
    const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
    if (!url || !key)
        throw new Error('Supabase Storage is not configured');
    const client = (0, supabase_js_1.createClient)(url, key, {
        auth: { persistSession: false, autoRefreshToken: false },
    });
    cachedRemote = {
        async upload(name, buffer, contentType) {
            const bucket = name.startsWith('hero-') ? 'hero' : 'cars';
            const { error } = await client.storage
                .from(bucket)
                .upload(name, buffer, { contentType, upsert: false });
            if (error)
                throw new Error(`Supabase upload failed: ${error.message}`);
            return `${url.replace(/\/$/, '')}/storage/v1/object/public/${bucket}/${name}`;
        },
        async remove(ref) {
            const parsed = parseSupabaseRef(ref);
            if (!parsed)
                return;
            const { error } = await client.storage.from(parsed.bucket).remove([parsed.name]);
            if (error)
                throw new Error(`Supabase remove failed: ${error.message}`);
        },
    };
    return cachedRemote;
}
/** True for anything this deployment owns (local uploads or our Supabase bucket). */
function isOwnedImage(ref) {
    if (!ref || typeof ref !== 'string')
        return false;
    if (ref.startsWith('/images/cars/') || ref.startsWith('/images/hero/'))
        return true;
    return ref.startsWith('http') && parseSupabaseRef(ref) !== null;
}
/**
 * Persists an uploaded image and returns its address. The filename scheme is
 * kept from the previous disk-based uploader so URLs remain indistinguishable
 * from before for anything that already stored one.
 */
async function storeUpload(file, purpose) {
    const ext = node_path_1.default.extname(file.originalname).toLowerCase();
    const name = `${purpose}-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext || '.jpg'}`;
    if (storageConfigured()) {
        // Durable storage is the source of truth in production. If it fails we must
        // NOT quietly fall back to the ephemeral serverless /tmp: that would hand
        // back a URL that 404s on the next cold start. Surfacing the error lets the
        // admin see (and fix) a missing bucket or bad credential immediately.
        return remote().upload(name, file.buffer, file.mimetype || 'image/jpeg');
    }
    const dir = purpose === 'hero' ? paths_1.HERO_UPLOAD_DIR : paths_1.UPLOAD_DIR;
    try {
        if (!node_fs_1.default.existsSync(dir))
            node_fs_1.default.mkdirSync(dir, { recursive: true });
        node_fs_1.default.writeFileSync(node_path_1.default.join(dir, name), file.buffer);
        return `/images/${purpose === 'hero' ? 'hero' : 'cars'}/${name}`;
    }
    catch (err) {
        console.error('[storage] local write failed:', err.message);
        // Fallback to /tmp
        const tmpDir = '/tmp/derrick-motors';
        try {
            if (!node_fs_1.default.existsSync(tmpDir))
                node_fs_1.default.mkdirSync(tmpDir, { recursive: true });
            const subdir = purpose === 'hero' ? node_path_1.default.join(tmpDir, 'uploads-hero') : node_path_1.default.join(tmpDir, 'uploads-cars');
            if (!node_fs_1.default.existsSync(subdir))
                node_fs_1.default.mkdirSync(subdir, { recursive: true });
            node_fs_1.default.writeFileSync(node_path_1.default.join(subdir, name), file.buffer);
            return `/images/${purpose === 'hero' ? 'hero' : 'cars'}/${name}`;
        }
        catch (e2) {
            throw new Error(`Failed to store image: ${e2.message}`);
        }
    }
}
/** Deletes one image wherever it lives; never throws on a missing file. */
async function removeStoredImage(ref) {
    if (!isOwnedImage(ref))
        return;
    if (ref.startsWith('/images/cars/') || ref.startsWith('/images/hero/')) {
        await node_fs_1.default.promises.unlink(node_path_1.default.join(paths_1.PUBLIC_DIR, ref)).catch(() => { });
        return;
    }
    if (storageConfigured()) {
        try {
            await remote().remove(ref);
        }
        catch (err) {
            console.error(`[storage] remove failed: ${err.message}`);
        }
    }
}
function removeStoredImages(refs) {
    return Promise.all(refs.map((ref) => removeStoredImage(ref))).then(() => undefined);
}
//# sourceMappingURL=storage.js.map