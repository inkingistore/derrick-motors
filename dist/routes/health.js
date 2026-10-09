"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.healthRouter = void 0;
const express_1 = require("express");
const connection_1 = require("../db/connection");
const storage_1 = require("../lib/storage");
exports.healthRouter = (0, express_1.Router)();
exports.healthRouter.get('/', (_req, res) => {
    res.status(200).json({
        status: 'ok',
        service: 'DERRICK Motors - AI Car Dealership',
        timestamp: new Date().toISOString(),
        // Non-secret diagnostics: which persistence backends are active. Handy for
        // confirming a production deploy is durable instead of writing to an
        // ephemeral serverless /tmp.
        db: connection_1.sql.engine,
        storage: (0, storage_1.storageConfigured)() ? 'supabase' : 'local',
    });
});
//# sourceMappingURL=health.js.map