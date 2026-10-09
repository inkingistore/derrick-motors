"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.carsRouter = void 0;
const express_1 = require("express");
const db_1 = require("../db");
const require_admin_1 = require("../middleware/require-admin");
const inventory_1 = require("../services/inventory");
const storage_1 = require("../lib/storage");
exports.carsRouter = (0, express_1.Router)();
const VALID_STATUS = new Set(['available', 'reserved', 'sold']);
function optStr(v) {
    if (v === undefined || v === null)
        return '';
    return String(v).trim();
}
function optNumStr(v) {
    if (v === undefined || v === null)
        return null;
    const s = String(v).trim();
    return s === '' ? null : s;
}
function optBool(v) {
    return v === true || v === 'true' || v === 1 || v === '1' || v === 'on';
}
/** Returns a valid status, or undefined to keep the current value / omit. */
function parseStatus(v) {
    const s = String(v ?? '').trim().toLowerCase();
    if (!s)
        return undefined;
    if (!VALID_STATUS.has(s))
        return undefined;
    return s;
}
/** Optional free-text fields stored alongside the core listing fields. */
const TEXT_FIELDS = [
    'fuel',
    'transmission',
    'body',
    'mileage',
    'color',
    'brand',
    'condition',
    'description',
    'notes',
    'notesExtra',
    'keywords',
];
function textFields(body) {
    const out = {};
    for (const key of TEXT_FIELDS) {
        const v = body[key];
        if (v !== undefined && v !== null && v !== '')
            out[key] = String(v).trim();
    }
    return out;
}
exports.carsRouter.get('/', async (_req, res) => {
    res.json({ cars: await db_1.db.cars.all() });
});
exports.carsRouter.post('/', require_admin_1.requireAdmin, async (req, res) => {
    const body = req.body || {};
    const { name, category, price } = body;
    if (!name || !category || !price) {
        return res.status(400).json({ error: 'Name, category and price are required' });
    }
    const status = parseStatus(body.status);
    if (body.status !== undefined && body.status !== null && body.status !== '' && !status) {
        return res.status(400).json({ error: 'Status must be one of: available, reserved, sold' });
    }
    const galleryArr = Array.isArray(body.gallery)
        ? body.gallery.filter((p) => typeof p === 'string' && p.trim())
        : [];
    // Parse financing
    let financing = undefined;
    if (body.financing && typeof body.financing === 'object') {
        const f = body.financing;
        const fFin = {
            cash: f.cash === true || f.cash === 'true' || f.cash === 1 || f.cash === '1',
            tungaTaxi: f.tungaTaxi === true || f.tungaTaxi === 'true' || f.tungaTaxi === 1 || f.tungaTaxi === '1',
            tungaIyawe: f.tungaIyawe === true || f.tungaIyawe === 'true' || f.tungaIyawe === 1 || f.tungaIyawe === '1',
            withoutBank: f.withoutBank === true || f.withoutBank === 'true' || f.withoutBank === 1 || f.withoutBank === '1',
        };
        if (fFin.withoutBank) {
            fFin.withoutBankUpfront = (f.withoutBankUpfront !== undefined && f.withoutBankUpfront !== null && f.withoutBankUpfront !== '') ? Number(f.withoutBankUpfront) : null;
            fFin.withoutBankPeriodMonths = (f.withoutBankPeriodMonths !== undefined && f.withoutBankPeriodMonths !== null && f.withoutBankPeriodMonths !== '') ? Number(f.withoutBankPeriodMonths) : null;
            fFin.withoutBankMonthlyPayment = (f.withoutBankMonthlyPayment !== undefined && f.withoutBankMonthlyPayment !== null && f.withoutBankMonthlyPayment !== '') ? Number(f.withoutBankMonthlyPayment) : null;
            fFin.withoutBankRemaining = (f.withoutBankRemaining !== undefined && f.withoutBankRemaining !== null && f.withoutBankRemaining !== '') ? Number(f.withoutBankRemaining) : null;
            if (f.withoutBankNotes)
                fFin.withoutBankNotes = String(f.withoutBankNotes).trim();
            if (fFin.withoutBankUpfront !== null && fFin.withoutBankUpfront < 0) {
                return res.status(400).json({ error: 'Invalid Without Bank upfront amount' });
            }
            if (fFin.withoutBankPeriodMonths !== null && fFin.withoutBankPeriodMonths < 0) {
                return res.status(400).json({ error: 'Invalid Without Bank period' });
            }
        }
        financing = fFin;
    }
    const car = {
        id: await db_1.db.cars.nextId(),
        name: String(name).trim(),
        category: String(category).trim(),
        price: Number(price) || 0,
        year: body.year ? Number(body.year) || null : null,
        location: optNumStr(body.location),
        range: optStr(body.range),
        battery: optStr(body.battery),
        badge: optStr(body.badge),
        image: optStr(body.image),
        gallery: galleryArr,
        ...(status ? { status } : {}),
        ...(body.featured !== undefined ? { featured: optBool(body.featured) } : {}),
        ...textFields(body),
        ...(financing ? { financing } : {}),
    };
    await db_1.db.cars.insert(car);
    (0, inventory_1.invalidateCarCache)();
    res.status(201).json({ car });
});
exports.carsRouter.put('/:id', require_admin_1.requireAdmin, async (req, res) => {
    const id = Number(req.params.id);
    const existing = await db_1.db.cars.get(id);
    if (!existing) {
        return res.status(404).json({ error: 'Car not found' });
    }
    const body = req.body || {};
    const updated = { ...existing };
    if (body.name !== undefined)
        updated.name = String(body.name).trim();
    if (body.category !== undefined)
        updated.category = String(body.category).trim();
    if (body.price !== undefined)
        updated.price = Number(body.price) || 0;
    if (body.year !== undefined)
        updated.year = body.year ? Number(body.year) || null : null;
    if (body.location !== undefined)
        updated.location = optNumStr(body.location);
    if (body.range !== undefined)
        updated.range = optStr(body.range);
    if (body.battery !== undefined)
        updated.battery = optStr(body.battery);
    if (body.badge !== undefined)
        updated.badge = optStr(body.badge);
    if (body.image !== undefined)
        updated.image = optStr(body.image);
    if (body.status !== undefined && body.status !== null && body.status !== '') {
        const status = parseStatus(body.status);
        if (!status) {
            return res.status(400).json({ error: 'Status must be one of: available, reserved, sold' });
        }
        updated.status = status;
    }
    if (body.featured !== undefined)
        updated.featured = optBool(body.featured);
    for (const [key, value] of Object.entries(textFields(body))) {
        updated[key] = value;
    }
    if (body.financing !== undefined) {
        if (body.financing && typeof body.financing === 'object') {
            const f = body.financing;
            const financing = {
                cash: f.cash === true || f.cash === 'true' || f.cash === 1 || f.cash === '1',
                tungaTaxi: f.tungaTaxi === true || f.tungaTaxi === 'true' || f.tungaTaxi === 1 || f.tungaTaxi === '1',
                tungaIyawe: f.tungaIyawe === true || f.tungaIyawe === 'true' || f.tungaIyawe === 1 || f.tungaIyawe === '1',
                withoutBank: f.withoutBank === true || f.withoutBank === 'true' || f.withoutBank === 1 || f.withoutBank === '1',
            };
            if (financing.withoutBank) {
                financing.withoutBankUpfront = (f.withoutBankUpfront !== undefined && f.withoutBankUpfront !== null && f.withoutBankUpfront !== '') ? Number(f.withoutBankUpfront) : null;
                financing.withoutBankPeriodMonths = (f.withoutBankPeriodMonths !== undefined && f.withoutBankPeriodMonths !== null && f.withoutBankPeriodMonths !== '') ? Number(f.withoutBankPeriodMonths) : null;
                financing.withoutBankMonthlyPayment = (f.withoutBankMonthlyPayment !== undefined && f.withoutBankMonthlyPayment !== null && f.withoutBankMonthlyPayment !== '') ? Number(f.withoutBankMonthlyPayment) : null;
                financing.withoutBankRemaining = (f.withoutBankRemaining !== undefined && f.withoutBankRemaining !== null && f.withoutBankRemaining !== '') ? Number(f.withoutBankRemaining) : null;
                if (f.withoutBankNotes)
                    financing.withoutBankNotes = String(f.withoutBankNotes).trim();
                if (financing.withoutBankUpfront !== null && financing.withoutBankUpfront < 0) {
                    return res.status(400).json({ error: 'Invalid Without Bank upfront amount' });
                }
                if (financing.withoutBankPeriodMonths !== null && financing.withoutBankPeriodMonths < 0) {
                    return res.status(400).json({ error: 'Invalid Without Bank period' });
                }
            }
            updated.financing = financing;
        }
        else {
            updated.financing = undefined;
        }
    }
    if (Array.isArray(body.gallery)) {
        const oldGallery = Array.isArray(updated.gallery) ? updated.gallery : [];
        updated.gallery = body.gallery.filter((p) => typeof p === 'string');
        const newSet = new Set(updated.gallery);
        await (0, storage_1.removeStoredImages)(oldGallery.filter((p) => (0, storage_1.isOwnedImage)(p) && !newSet.has(p)));
    }
    const saved = await db_1.db.cars.update(id, updated);
    (0, inventory_1.invalidateCarCache)();
    res.json({ car: saved });
});
exports.carsRouter.delete('/:id', require_admin_1.requireAdmin, async (req, res) => {
    const id = Number(req.params.id);
    const removed = await db_1.db.cars.get(id);
    if (!removed) {
        return res.status(404).json({ error: 'Car not found' });
    }
    await db_1.db.cars.remove(id);
    (0, inventory_1.invalidateCarCache)();
    // Best effort: clean up images only from this deployment's own storage
    // (local uploads or our Supabase objects); remote scraped URLs are kept.
    const imageRefs = [
        removed.image,
        ...(Array.isArray(removed.gallery) ? removed.gallery : []),
    ];
    const refsToRemove = imageRefs.filter((p) => typeof p === 'string' && (0, storage_1.isOwnedImage)(p));
    await (0, storage_1.removeStoredImages)(refsToRemove);
    res.json({ ok: true });
});
//# sourceMappingURL=cars.js.map