"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.FileStore = void 0;
exports.createSessionStore = createSessionStore;
const express_session_1 = __importDefault(require("express-session"));
const connect_pg_simple_1 = __importDefault(require("connect-pg-simple"));
const pg_1 = __importDefault(require("pg"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const pg_driver_1 = require("../db/pg-driver");
const paths_1 = require("./paths");
/**
 * File-backed session store.
 *
 * Used only for local development. JSON files on disk cannot survive a
 * serverless cold start and are invisible to other instances, so production
 * uses `createSessionStore()` below with the Postgres store instead.
 */
class FileStore extends express_session_1.default.Store {
    dir;
    constructor(dir) {
        super();
        this.dir = dir;
        if (!fs_1.default.existsSync(dir))
            fs_1.default.mkdirSync(dir, { recursive: true });
    }
    _file(sid) {
        return path_1.default.join(this.dir, sid + '.json');
    }
    get(sid, cb) {
        fs_1.default.readFile(this._file(sid), 'utf8', (err, data) => {
            if (err)
                return cb(null, null);
            try {
                cb(null, JSON.parse(data));
            }
            catch {
                cb(null, null);
            }
        });
    }
    set(sid, sess, cb) {
        fs_1.default.writeFile(this._file(sid), JSON.stringify(sess), (err) => {
            if (cb)
                cb(err);
        });
    }
    destroy(sid, cb) {
        fs_1.default.unlink(this._file(sid), () => {
            if (cb)
                cb(null);
        });
    }
    touch(sid, sess, cb) {
        this.set(sid, sess, cb);
    }
}
exports.FileStore = FileStore;
let sessionPool = null;
function pgSessionPool() {
    if (sessionPool)
        return sessionPool;
    const url = (process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '').trim();
    sessionPool = new pg_1.default.Pool({
        connectionString: url,
        max: 3,
        ...(0, pg_driver_1.pgSslFor)(url),
    });
    return sessionPool;
}
/**
 * Picks the right session store for the runtime.
 *
 * - `DATABASE_URL` / `SUPABASE_DB_URL` set -> connect-pg-simple on the shared
 *   Postgres (Supabase) database. Sessions survive cold starts, are shared
 *   across instances, and the table is created automatically.
 * - otherwise -> FileStore (local development, unchanged).
 */
function createSessionStore(dir) {
    const url = (process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '').trim();
    if (url) {
        const PgStore = (0, connect_pg_simple_1.default)(express_session_1.default);
        return new PgStore({
            pool: pgSessionPool(),
            tableName: 'sessions',
            createTableIfMissing: true,
            // Keep the table tidy without hammering Postgres on every write.
            pruneSessionInterval: 15 * 60,
        });
    }
    if (process.env.NODE_ENV === 'production') {
        console.error('[sessions] DATABASE_URL/SUPABASE_DB_URL not set in production; falling back to FileStore (ephemeral). ' +
            'Admin sessions will NOT survive cold starts/reloads. Set a Postgres URL to persist sessions.');
    }
    return new FileStore(dir ?? path_1.default.join(paths_1.DATA_DIR, 'sessions'));
}
//# sourceMappingURL=session-store.js.map