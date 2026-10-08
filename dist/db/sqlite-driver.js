"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SqliteDriver = void 0;
const node_sqlite_1 = require("node:sqlite");
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const base_1 = require("./base");
/**
 * SQLite driver (local development and the test suite).
 *
 * `node:sqlite` is synchronous, so every async method resolves immediately in
 * practice. Transactions are serialised through a promise queue: once a
 * `tx()` body awaits, another request could otherwise interleave queries
 * between BEGIN and COMMIT on the shared connection.
 */
class SqliteDriver extends base_1.BaseDriver {
    engine = 'sqlite';
    nowExpr = "datetime('now')";
    db;
    queue = Promise.resolve();
    constructor(file) {
        super();
        let dbFile = file;
        if (file !== ':memory:') {
            const dir = node_path_1.default.dirname(file);
            try {
                if (!node_fs_1.default.existsSync(dir))
                    node_fs_1.default.mkdirSync(dir, { recursive: true });
            }
            catch {
                // Fallback to temp dir on read-only filesystems (e.g. Vercel serverless)
                const tmpDir = node_path_1.default.join('/tmp', 'derrick-motors', 'data');
                try {
                    if (!node_fs_1.default.existsSync(tmpDir))
                        node_fs_1.default.mkdirSync(tmpDir, { recursive: true });
                }
                catch {
                    // ignore
                }
                dbFile = node_path_1.default.join(tmpDir, node_path_1.default.basename(file));
            }
        }
        this.db = new node_sqlite_1.DatabaseSync(dbFile);
        this.addInit(async () => {
            this.db.exec('PRAGMA journal_mode = WAL');
            this.db.exec('PRAGMA busy_timeout = 5000');
            this.db.exec('PRAGMA foreign_keys = ON');
        });
    }
    params(params) {
        return (0, base_1.normalizeParams)(params);
    }
    async all(sql, params) {
        await this.ready();
        return this.db.prepare(sql).all(...this.params(params));
    }
    async get(sql, params) {
        await this.ready();
        return this.db.prepare(sql).get(...this.params(params));
    }
    async run(sql, params) {
        await this.ready();
        const r = this.db.prepare(sql).run(...this.params(params));
        return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
    }
    async insert(sql, params) {
        const result = await this.run(sql, params);
        return result.lastInsertRowid;
    }
    async exec(sql) {
        await this.ready();
        this.db.exec(sql);
    }
    async columns(table) {
        await this.ready();
        const rows = this.db
            .prepare(`PRAGMA table_info(${(0, base_1.assertIdentifier)(table)})`)
            .all();
        return rows.map((row) => row.name);
    }
    tx(fn) {
        const run = this.queue.then(() => this.runTx(fn), () => this.runTx(fn));
        this.queue = run.catch(() => undefined);
        return run;
    }
    async runTx(fn) {
        await this.ready();
        this.db.exec('BEGIN');
        try {
            const result = await fn();
            this.db.exec('COMMIT');
            return result;
        }
        catch (err) {
            try {
                this.db.exec('ROLLBACK');
            }
            catch {
                /* connection already rolled back */
            }
            throw err;
        }
    }
}
exports.SqliteDriver = SqliteDriver;
//# sourceMappingURL=sqlite-driver.js.map