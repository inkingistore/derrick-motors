"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SESSION_DIR = exports.HERO_UPLOAD_DIR = exports.UPLOAD_DIR = exports.DATA_DIR = exports.PUBLIC_DIR = exports.ROOT = void 0;
exports.ensureDirs = ensureDirs;
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
exports.ROOT = path_1.default.resolve(__dirname, '../..');
exports.PUBLIC_DIR = path_1.default.join(exports.ROOT, 'public');
/**
 * Everything the app writes lives under DATA_DIR so that a single mounted
 * volume can hold it all. On a host with a persistent disk, point DATA_DIR at
 * that mount and the database, sessions and uploads all persist together.
 */
const isServerless = !!(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.FUNCTIONS_EMULATOR);
const TMP = isServerless ? '/tmp' : exports.ROOT;
exports.DATA_DIR = process.env.DATA_DIR
    ? path_1.default.resolve(process.env.DATA_DIR)
    : path_1.default.join(isServerless ? '/tmp' : exports.ROOT, 'data');
/** Uploaded photos are configurable so they can live on the same volume. */
exports.UPLOAD_DIR = process.env.UPLOAD_DIR
    ? path_1.default.resolve(process.env.UPLOAD_DIR)
    : (isServerless ? path_1.default.join('/tmp', 'derrick-motors', 'uploads-cars') : path_1.default.join(exports.PUBLIC_DIR, 'images', 'cars'));
exports.HERO_UPLOAD_DIR = process.env.HERO_UPLOAD_DIR
    ? path_1.default.resolve(process.env.HERO_UPLOAD_DIR)
    : (isServerless ? path_1.default.join('/tmp', 'derrick-motors', 'uploads-hero') : path_1.default.join(exports.PUBLIC_DIR, 'images', 'hero'));
exports.SESSION_DIR = process.env.SESSION_DIR
    ? path_1.default.resolve(process.env.SESSION_DIR)
    : path_1.default.join(exports.DATA_DIR, 'sessions');
function ensureDirs() {
    const fallbackBase = '/tmp/derrick-motors';
    try {
        if (!fs_1.default.existsSync(fallbackBase))
            fs_1.default.mkdirSync(fallbackBase, { recursive: true });
    }
    catch {
        // ignore
    }
    const candidates = [exports.DATA_DIR, exports.UPLOAD_DIR, exports.HERO_UPLOAD_DIR, exports.SESSION_DIR];
    for (let i = 0; i < candidates.length; i++) {
        const dir = candidates[i];
        try {
            if (!fs_1.default.existsSync(dir))
                fs_1.default.mkdirSync(dir, { recursive: true });
        }
        catch (err) {
            const fallback = path_1.default.join(fallbackBase, ['data', 'uploads-cars', 'uploads-hero', 'sessions'][i] || String(i));
            try {
                if (!fs_1.default.existsSync(fallback))
                    fs_1.default.mkdirSync(fallback, { recursive: true });
                // redirect
                if (i === 0)
                    exports.DATA_DIR = fallback;
                if (i === 1)
                    exports.UPLOAD_DIR = fallback;
                if (i === 2)
                    exports.HERO_UPLOAD_DIR = fallback;
                if (i === 3)
                    exports.SESSION_DIR = fallback;
                console.warn(`[paths] using fallback dir ${fallback} for ${dir}`);
            }
            catch {
                console.warn(`[paths] cannot create directory ${dir}: ${err.message}`);
            }
        }
    }
}
//# sourceMappingURL=paths.js.map