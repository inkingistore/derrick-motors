/* ========================================
   DERRICK Motors Admin Panel
   ======================================== */

const $ = (sel) => document.querySelector(sel);

let cars = [];

// Neutral placeholder for records that have no vehicle image (never an actual car).
const NO_IMAGE = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%221200%22 height=%22750%22%3E%3Crect width=%221200%22 height=%22750%22 fill=%22%23141418%22/%3E%3Ctext x=%2250%25%22 y=%2250%25%22 fill=%22%239a9aa4%22 font-size=%2248%22 font-family=%22Arial,sans-serif%22 font-weight=%22bold%22 text-anchor=%22middle%22 dy=%22.3em%22%3ENta shusho%3C/text%3E%3C/svg%3E';

/* ===== Helpers ===== */
async function api(url, options = {}) {
    const res = await fetch(url, {
        credentials: 'include',
        headers: options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
        ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        if (res.status === 401 && !url.includes('/api/admin/login') && !url.includes('/api/admin/me')) {
            $('#loginScreen').style.display = 'flex';
            $('#dashboard').style.display = 'none';
            throw new Error('Session expired — please sign in again');
        }
        throw new Error(data.error || 'Request failed');
    }
    return data;
}

function showToast(message, type = 'success') {
    const existing = document.querySelector('.toast');
    if (existing) existing.remove();
    const toast = document.createElement('div');
    toast.className = `toast ${type === 'error' ? 'error' : ''}`;
    toast.innerHTML = `<i class="fas ${type === 'error' ? 'fa-exclamation-circle' : 'fa-check-circle'}"></i><span>${message}</span>`;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 3500);
}

function formatRWF(price) {
    return 'RWF ' + Number(price || 0).toLocaleString('en-US');
}

const badgeColors = {
    'Popular': '#ef4444',
    'New': '#f59e0b',
    'Long Range': '#3b82f6'
};

function badgeStyle(badge) {
    const color = badgeColors[badge];
    if (!color) return '';
    return `background:rgba(239,68,68,0);color:${color};border-color:rgba(239,68,68,0)`;
}

/* ===== Auth ===== */
async function checkAuth() {
    try {
        const data = await api('/api/admin/me');
        if (data.isAdmin) {
            showDashboard();
        }
    } catch (e) {
        // not authenticated, stay on login
    }
}

async function initLogin() {
    $('#loginForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const password = $('#password').value;
        $('#loginError').textContent = '';
        $('#loginBtn').disabled = true;
        $('#loginBtn').innerHTML = '<span>Signing in...</span><i class="fas fa-spinner fa-spin"></i>';

        try {
            await api('/api/admin/login', {
                method: 'POST',
                body: JSON.stringify({ password })
            });
            showDashboard();
        } catch (err) {
            $('#loginError').textContent = err.message || 'Unable to sign in';
        } finally {
            $('#loginBtn').disabled = false;
            $('#loginBtn').innerHTML = '<span>Sign In</span><i class="fas fa-arrow-right"></i>';
        }
    });

    $('#togglePassword').addEventListener('click', () => {
        const input = $('#password');
        const icon = $('#togglePassword i');
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        icon.className = show ? 'fas fa-eye-slash' : 'fas fa-eye';
    });
}

function showDashboard() {
    $('#loginScreen').style.display = 'none';
    $('#dashboard').style.display = 'block';
    $('#password').value = '';
    $('#loginError').textContent = '';
    loadCars();
    loadSettings();
    loadCategories();
    if (typeof window.__loadLeads === 'function') window.__loadLeads();
    if (typeof window.__loadCharging === 'function') window.__loadCharging();
}

async function initLogout() {
    $('#logoutBtn').addEventListener('click', async () => {
        try { await api('/api/admin/logout', { method: 'POST' }); } catch (e) {}
        $('#dashboard').style.display = 'none';
        $('#loginScreen').style.display = 'flex';
    });
}

/* ===== Settings ===== */
function setHeroStatus(message, type = '') {
    const el = $('#heroStatus');
    el.textContent = message;
    el.className = 'settings-status' + (type ? ` ${type}` : '');
}

async function loadSettings() {
    try {
        const data = await api('/api/settings');
        updateHeroPreview(data.heroImage || '');
        setHeroStatus('');
    } catch (err) {
        setHeroStatus(err.message, 'error');
    }
}

function updateHeroPreview(image) {
    if (image) {
        $('#heroPreviewImg').src = image;
        $('#heroPreviewImg').style.display = 'block';
        $('#heroPreviewPlaceholder').style.display = 'none';
    } else {
        $('#heroPreviewImg').style.display = 'none';
        $('#heroPreviewPlaceholder').style.display = 'flex';
    }
}

async function uploadHero(file) {
    if (file.size > 5 * 1024 * 1024) {
        setHeroStatus('Image too large (max 5MB)', 'error');
        return;
    }
    const formData = new FormData();
    formData.append('image', file);
    formData.append('purpose', 'hero');

    const btn = $('#heroUploadBtn');
    btn.disabled = true;
    btn.innerHTML = '<span>Uploading...</span><i class="fas fa-spinner fa-spin"></i>';
    setHeroStatus('');

    try {
        const data = await api('/api/admin/upload', { method: 'POST', body: formData });
        const settings = await api('/api/settings', {
            method: 'PUT',
            body: JSON.stringify({ heroImage: data.path })
        });
        updateHeroPreview(settings.heroImage || '');
        setHeroStatus('Hero image updated — visible on the site now.');
        showToast('Hero image updated');
    } catch (err) {
        setHeroStatus('Upload failed: ' + err.message, 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="fas fa-cloud-upload-alt"></i> Upload New';
        $('#heroImageFile').value = '';
    }
}

function initSettings() {
    $('#heroUploadBtn').addEventListener('click', () => $('#heroImageFile').click());
    $('#heroImageFile').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (file) await uploadHero(file);
    });

    $('#heroResetBtn').addEventListener('click', () => {
        askConfirm(
            'Reset the hero image back to the default?',
            async () => {
                try {
                    const settings = await api('/api/settings', {
                        method: 'PUT',
                        body: JSON.stringify({ heroImage: '' })
                    });
                    updateHeroPreview(settings.heroImage || '');
                    setHeroStatus('Hero image reset to default.');
                    showToast('Hero image reset');
                } catch (err) {
                    setHeroStatus(err.message, 'error');
                }
            },
            'Reset Hero'
        );
    });
}

/* ===== Categories ===== */
let categories = [];

function setCategoryStatus(message, type = '') {
    const el = $('#categoryStatus');
    if (!el) return;
    el.textContent = message;
    el.className = 'settings-status' + (type ? ` ${type}` : '');
}

function renderCategoryChips() {
    const chips = $('#categoryChips');
    if (!chips) return;
    chips.innerHTML = '';
    categories.forEach(cat => {
        const chip = document.createElement('div');
        chip.className = 'category-chip';
        chip.innerHTML = `
            <span>${escapeHtml(cat)}</span>
            <button type="button" class="category-chip-remove" data-cat="${escapeHtml(cat)}" aria-label="Delete category ${escapeHtml(cat)}"><i class="fas fa-times"></i></button>
        `;
        chips.appendChild(chip);
    });
    chips.querySelectorAll('.category-chip-remove').forEach(btn => {
        btn.addEventListener('click', () => deleteCategory(btn.dataset.cat));
    });
}

async function saveCategories() {
    try {
        categories = await api('/api/categories', {
            method: 'PUT',
            body: JSON.stringify({ categories })
        });
        renderCategoryChips();
        populateCategorySelect('');
        return true;
    } catch (err) {
        setCategoryStatus(err.message, 'error');
        return false;
    }
}

async function addCategory(name) {
    const clean = String(name || '').trim().toLowerCase();
    if (!clean) return;
    if (categories.includes(clean)) {
        setCategoryStatus(`"${clean}" already exists`, 'error');
        return;
    }
    categories.push(clean);
    const ok = await saveCategories();
    if (ok) {
        setCategoryStatus(`Added "${clean}"`);
        showToast(`Category "${clean}" added`);
    }
}

function deleteCategory(name) {
    askConfirm(
        `Delete category "${name}"? Cars already using it will still appear on the site, but it will not be offered for new cars.`,
        async () => {
            categories = categories.filter(c => c !== name);
            const ok = await saveCategories();
            if (ok) {
                setCategoryStatus(`Deleted "${name}"`);
                showToast(`Category "${name}" deleted`);
            }
        },
        'Delete Category'
    );
}

function populateCategorySelect(selected) {
    const select = $('#carCategory');
    if (!select) return;
    const options = [...categories];
    if (selected && !options.includes(selected)) options.unshift(selected);
    select.innerHTML = '';
    options.forEach(cat => {
        const opt = document.createElement('option');
        opt.value = cat;
        opt.textContent = cat.charAt(0).toUpperCase() + cat.slice(1);
        select.appendChild(opt);
    });
    if (selected) select.value = selected;
}

/** Fills the Year dropdown newest-first (current year down to 1990). */
function populateYearSelect(selected) {
    const select = $('#carYear');
    if (!select) return;
    const thisYear = new Date().getFullYear();
    const options = [];
    for (let y = thisYear; y >= 1990; y--) options.push(y);
    const selNum = Number(selected || '');
    if (selNum && !options.includes(selNum)) options.push(selNum); // out-of-range years (e.g. classics)
    options.sort((a, b) => b - a);
    select.innerHTML = '';
    options.forEach(y => {
        const opt = document.createElement('option');
        opt.value = String(y);
        opt.textContent = String(y);
        select.appendChild(opt);
    });
    select.value = selNum ? String(selNum) : String(thisYear);
}

async function loadCategories() {
    try {
        categories = await api('/api/categories');
        renderCategoryChips();
        populateCategorySelect('');
    } catch (err) {
        setCategoryStatus(err.message, 'error');
    }
}

function initCategories() {
    $('#addCategoryBtn').addEventListener('click', () => {
        const input = $('#newCategoryName');
        addCategory(input.value);
        input.value = '';
    });
    $('#newCategoryName').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            const input = $('#newCategoryName');
            addCategory(input.value);
            input.value = '';
        }
    });
}

/* ===== Confirm modal ===== */
let pendingConfirmAction = null;

function askConfirm(message, onConfirm, title = 'Confirm') {
    pendingConfirmAction = onConfirm;
    $('#confirmTitle').innerHTML = '<i class="fas fa-trash"></i> ' + escapeHtml(title);
    $('#confirmText').textContent = message;
    $('#confirmModal').style.display = 'flex';
}

function closeConfirm() {
    $('#confirmModal').style.display = 'none';
    pendingConfirmAction = null;
}

function initConfirmModal() {
    $('#confirmOkBtn').addEventListener('click', async () => {
        const action = pendingConfirmAction;
        closeConfirm();
        if (action) await action();
    });
    $('#confirmCancel').addEventListener('click', closeConfirm);
    $('#confirmClose').addEventListener('click', closeConfirm);
    $('#confirmModal').addEventListener('click', (e) => {
        if (e.target === $('#confirmModal')) closeConfirm();
    });
}

/* ===== Cars CRUD ===== */
async function loadCars() {
    try {
        const data = await api('/api/cars');
        cars = data.cars || [];
        renderCars(cars);
    } catch (err) {
        showToast(err.message, 'error');
    }
}

function renderCars(list) {
    $('#carCount').textContent = `${list.length} car${list.length === 1 ? '' : 's'} in stock`;
    const tbody = $('#carsTableBody');
    const empty = $('#emptyState');

    tbody.innerHTML = '';
    if (list.length === 0) {
        $('#carsTableWrap').querySelector('.cars-table').style.display = 'none';
        empty.style.display = 'block';
        return;
    }
    $('#carsTableWrap').querySelector('.cars-table').style.display = '';
    empty.style.display = 'none';

    list.forEach(car => {
        const tr = document.createElement('tr');

        const thumb = car.image
            ? `<img class="car-thumb" src="${car.image}" alt="${car.name}" onerror="this.outerHTML='<div class=&quot;car-thumb placeholder&quot;><i class=&quot;fas fa-car&quot;></i></div>'">`
            : `<div class="car-thumb placeholder"><i class="fas fa-car"></i></div>`;
        const badge = car.badge ? `<span class="car-badge-pill">${car.badge}</span>` : '';
        const yearBadge = car.year ? `<span class="year-pill">${car.year}</span>` : '';
        const statusPill = car.status && car.status !== 'available'
            ? `<span class="status-pill status-${car.status}">${car.status}</span>`
            : '';
        const featuredBtn = car.featured
            ? '<button class="row-action featured" data-id="' + car.id + '" title="Unfeature car"><i class="fas fa-star" style="color:var(--color-primary)"></i></button>'
            : '<button class="row-action featured" data-id="' + car.id + '" title="Feature this car"><i class="far fa-star"></i></button>';

        tr.innerHTML = `
            <td>${thumb}</td>
            <td class="car-name-cell">${escapeHtml(car.name)}${yearBadge}${badge}${statusPill}</td>
            <td><span class="category-pill">${escapeHtml(car.category)}</span></td>
            <td class="price-cell">${formatRWF(car.price)}</td>
            <td>${escapeHtml(car.range)}</td>
            <td class="location-cell">${escapeHtml(car.location || '')}</td>
            <td>
                <div class="row-actions">
                    ${featuredBtn}
                    <button class="row-action edit" data-id="${car.id}" title="Edit"><i class="fas fa-pen"></i></button>
                    <button class="row-action delete" data-id="${car.id}" title="Delete"><i class="fas fa-trash"></i></button>
                </div>
            </td>
        `;
        tbody.appendChild(tr);
    });

    // Bind row actions
    tbody.querySelectorAll('.row-action.edit').forEach(btn => {
        btn.addEventListener('click', () => openModal(cars.find(c => c.id === Number(btn.dataset.id))));
    });
    tbody.querySelectorAll('.row-action.delete').forEach(btn => {
        btn.addEventListener('click', () => deleteCar(Number(btn.dataset.id)));
    });
    tbody.querySelectorAll('.row-action.featured').forEach(btn => {
        btn.addEventListener('click', async () => {
            const car = cars.find(c => c.id === Number(btn.dataset.id));
            if (!car) return;
            try {
                await api(`/api/cars/${car.id}`, {
                    method: 'PUT',
                    body: JSON.stringify({ featured: !car.featured })
                });
                loadCars();
            } catch (err) {
                showToast(err.message, 'error');
            }
        });
    });
}

function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[c]);
}

async function deleteCar(id) {
    const car = cars.find(c => c.id === id);
    if (!car) return;

    askConfirm(
        `Delete "${car.name}" from your inventory? This action cannot be undone.`,
        async () => {
            try {
                await api(`/api/cars/${id}`, { method: 'DELETE' });
                showToast(`"${car.name}" deleted`);
                loadCars();
            } catch (err) {
                showToast(err.message, 'error');
            }
        },
        'Delete Car'
    );
}

/* ===== Modal ===== */
let tempGallery = [];
// Gallery files still uploading (labels only) — rendered as spinner placeholders
// so the user immediately sees each photo being added instead of waiting.
let pendingGallery = [];

// Track in-flight photo uploads so the form can't be saved before every photo
// has finished uploading (which left listings with no main image). The UI
// reflects the state too: main-photo box shows "Uploading…" and the Save button
// is relabelled, so on a phone it is obvious why the button is waiting.
let uploadsInFlight = 0;

function setPhotoUploading(uploading) {
    const status = $('#uploadStatus');
    if (status) status.style.display = uploading ? 'flex' : 'none';
}

function setSaveButtonState() {
    const btn = $('#saveCarBtn');
    if (!btn) return;
    if (uploadsInFlight > 0) {
        btn.disabled = true;
        btn.innerHTML = '<span>Uploading photo…</span><i class="fas fa-spinner fa-spin"></i>';
    } else {
        btn.disabled = false;
        btn.innerHTML = '<span>Save Car</span><i class="fas fa-check"></i>';
    }
}

function beginUpload() {
    uploadsInFlight += 1;
    setPhotoUploading(true);
    setSaveButtonState();
}
function endUpload() {
    uploadsInFlight = Math.max(0, uploadsInFlight - 1);
    if (uploadsInFlight === 0) setPhotoUploading(false);
    setSaveButtonState();
}

/** Filled in automatically for new cars so the listing always starts with a sentence. */
const DEFAULT_DESCRIPTION = 'This car is available now at DERRICK Motors in Kigali — contact us for a test drive and more details.';

/* ===== Financing requirements editor ===== */
const FINANCING_METHODS = ['cash', 'tungaTaxi', 'tungaIyawe', 'withoutBank'];
const FINANCING_METHOD_LABELS = {
    cash: 'Cash',
    tungaTaxi: 'Tunga Taxi',
    tungaIyawe: 'Tunga Iyawe',
    withoutBank: 'Without Bank / Direct Installment',
};
const FINANCING_DEFAULT_PERCENT = { tungaTaxi: 10, tungaIyawe: 20 };
const FINANCING_DRAFT_DOCS = {
    cash: [],
    tungaTaxi: ['Valid national ID', 'Driving licence', 'Proof of income'],
    tungaIyawe: ['Valid national ID', 'Proof of income', 'Bank or mobile-money statements'],
    withoutBank: ['Valid national ID', 'Proof of address', 'Guarantor or referee details'],
};

function financingDefaults() {
    const methods = {};
    FINANCING_METHODS.forEach((m) => {
        methods[m] = {
            enabled: m === 'cash',
            depositPercent: FINANCING_DEFAULT_PERCENT[m] || null,
            upfrontAmount: null,
            remaining: null,
            repaymentMonths: null,
            monthlyPayment: null,
            extraCharges: '',
            documents: FINANCING_DRAFT_DOCS[m].slice(),
            eligibility: '',
            conditions: '',
            instructions: '',
            verified: false,
            verifiedAt: null,
        };
    });
    return methods;
}

/** Merge a stored financing object (new or legacy shape) over the defaults. */
function financingConfigFor(fin) {
    const methods = financingDefaults();
    const f = fin || {};
    FINANCING_METHODS.forEach((m) => {
        const stored = f.methods && f.methods[m] ? f.methods[m] : null;
        if (stored) {
            methods[m] = Object.assign(methods[m], stored, {
                documents: Array.isArray(stored.documents) ? stored.documents : methods[m].documents,
            });
        } else {
            methods[m].enabled = m === 'cash' ? f.cash !== false : !!f[m];
            if (m === 'withoutBank') {
                methods[m].upfrontAmount = f.withoutBankUpfront ?? null;
                methods[m].repaymentMonths = f.withoutBankPeriodMonths ?? null;
                methods[m].monthlyPayment = f.withoutBankMonthlyPayment ?? null;
                methods[m].remaining = f.withoutBankRemaining ?? null;
                methods[m].conditions = f.withoutBankNotes || '';
            }
        }
    });
    return methods;
}

function renderFinancingEditor(fin) {
    const wrap = $('#financingEditor');
    if (!wrap) return;
    const methods = financingConfigFor(fin);

    wrap.innerHTML = FINANCING_METHODS.map((m) => {
        const c = methods[m];
        const isCash = m === 'cash';
        const isTunga = m === 'tungaTaxi' || m === 'tungaIyawe';

        const figures = isCash ? '' : `
            <div class="fin-editor-grid">
                ${isTunga ? `
                <div class="form-group">
                    <label>Deposit % of price</label>
                    <input type="number" min="0" max="100" step="0.1" data-method="${m}" data-field="depositPercent" value="${c.depositPercent ?? ''}" placeholder="e.g. ${FINANCING_DEFAULT_PERCENT[m] || ''}">
                </div>` : ''}
                <div class="form-group">
                    <label>Fixed upfront (RWF)${isTunga ? ' — overrides %' : ''}</label>
                    <input type="number" min="0" data-method="${m}" data-field="upfrontAmount" value="${c.upfrontAmount ?? ''}" placeholder="Optional">
                </div>
                <div class="form-group">
                    <label>Remaining balance (RWF)</label>
                    <input type="number" min="0" data-method="${m}" data-field="remaining" value="${c.remaining ?? ''}" placeholder="Auto from price">
                </div>
                <div class="form-group">
                    <label>Repayment period (months)</label>
                    <input type="number" min="0" data-method="${m}" data-field="repaymentMonths" value="${c.repaymentMonths ?? ''}" placeholder="Optional">
                </div>
                <div class="form-group">
                    <label>Monthly payment (RWF)</label>
                    <input type="number" min="0" data-method="${m}" data-field="monthlyPayment" value="${c.monthlyPayment ?? ''}" placeholder="Optional">
                </div>
                <div class="form-group">
                    <label>Additional charges</label>
                    <input type="text" data-method="${m}" data-field="extraCharges" value="${escapeHtml(c.extraCharges || '')}" placeholder="Optional">
                </div>
            </div>`;

        return `
        <div class="fin-editor-card">
            <label class="checkbox-label fin-editor-toggle">
                <input type="checkbox" data-method="${m}" data-field="enabled" ${c.enabled ? 'checked' : ''}>
                <span><strong>${FINANCING_METHOD_LABELS[m]}</strong></span>
            </label>
            <div class="fin-editor-fields" data-method-fields="${m}" style="display:${c.enabled ? 'grid' : 'none'}">
                ${figures}
                <div class="form-group">
                    <label>Required documents (one per line)</label>
                    <textarea rows="3" data-method="${m}" data-field="documents" placeholder="One document per line">${escapeHtml((c.documents || []).join('\n'))}</textarea>
                </div>
                <div class="fin-editor-grid">
                    <div class="form-group">
                        <label>Eligibility conditions</label>
                        <textarea rows="2" data-method="${m}" data-field="eligibility" placeholder="Who qualifies">${escapeHtml(c.eligibility || '')}</textarea>
                    </div>
                    <div class="form-group">
                        <label>Important conditions</label>
                        <textarea rows="2" data-method="${m}" data-field="conditions" placeholder="Conditions the customer must read">${escapeHtml(c.conditions || '')}</textarea>
                    </div>
                </div>
                <div class="form-group">
                    <label>Customer-facing instructions</label>
                    <textarea rows="2" data-method="${m}" data-field="instructions" placeholder="How to proceed">${escapeHtml(c.instructions || '')}</textarea>
                </div>
                <div class="fin-editor-verify">
                    <label class="checkbox-label">
                        <input type="checkbox" data-method="${m}" data-field="verified" ${c.verified ? 'checked' : ''}>
                        <span>Requirements verified by admin</span>
                    </label>
                    <div class="form-group">
                        <label>Last verified</label>
                        <input type="date" data-method="${m}" data-field="verifiedAt" value="${c.verifiedAt || ''}">
                    </div>
                </div>
            </div>
        </div>`;
    }).join('');

    wrap.querySelectorAll('input[data-field="enabled"]').forEach((cb) => {
        cb.addEventListener('change', () => {
            const fields = wrap.querySelector(`[data-method-fields="${cb.dataset.method}"]`);
            if (fields) fields.style.display = cb.checked ? 'grid' : 'none';
        });
    });
}

function collectFinancing() {
    const wrap = $('#financingEditor');
    const methods = {};
    FINANCING_METHODS.forEach((m) => {
        const q = (f) => wrap.querySelector(`[data-method="${m}"][data-field="${f}"]`);
        const num = (f) => {
            const el = q(f);
            if (!el || el.value === '') return null;
            const n = Number(el.value);
            return Number.isFinite(n) ? n : null;
        };
        methods[m] = {
            enabled: q('enabled') ? q('enabled').checked : false,
            depositPercent: num('depositPercent'),
            upfrontAmount: num('upfrontAmount'),
            remaining: num('remaining'),
            repaymentMonths: num('repaymentMonths'),
            monthlyPayment: num('monthlyPayment'),
            extraCharges: q('extraCharges') ? q('extraCharges').value.trim() : '',
            documents: q('documents')
                ? q('documents').value.split('\n').map((s) => s.trim()).filter(Boolean)
                : [],
            eligibility: q('eligibility') ? q('eligibility').value.trim() : '',
            conditions: q('conditions') ? q('conditions').value.trim() : '',
            instructions: q('instructions') ? q('instructions').value.trim() : '',
            verified: q('verified') ? q('verified').checked : false,
            verifiedAt: q('verifiedAt') && q('verifiedAt').value ? q('verifiedAt').value : null,
        };
    });
    return methods;
}

/**
 * Sets the powertrain <select>. Any value that exists as an option is picked;
 * a legacy value (e.g. "petrol") is preserved as an extra "(existing)" option
 * so editing an old listing never clears it; an empty value selects the first
 * (EV) option so the required field is always valid.
 */
function setFuelSelect(value) {
    var fuelSel = $('#carFuel');
    if (!fuelSel || !fuelSel.options.length) return;
    // Drop any option a previous edit added for a legacy value, so repeatedly
    // editing an old listing never stacks duplicate choices.
    fuelSel.querySelectorAll('option[data-legacy="1"]').forEach(function (o) { o.remove(); });
    var val = String(value || '').trim().toLowerCase();
    if (val) {
        var match = Array.prototype.find.call(fuelSel.options, function (o) { return String(o.value).toLowerCase() === val; });
        if (match) {
            fuelSel.value = match.value;
            return;
        }
        var legacyFuel = document.createElement('option');
        legacyFuel.value = value;
        legacyFuel.textContent = value + ' (existing)';
        legacyFuel.dataset.legacy = '1';
        fuelSel.appendChild(legacyFuel);
        legacyFuel.selected = true;
        return;
    }
    fuelSel.selectedIndex = 0;
}

function openModal(car = null) {
    $('#modalTitle').textContent = car ? 'Edit Car' : 'Add Car';
    $('#carId').value = car ? car.id : '';
    $('#carName').value = car ? car.name : '';
    populateCategorySelect(car ? car.category : '');
    $('#carPrice').value = car ? car.price : '';
    $('#carBadge').value = car ? (car.badge || '') : '';
    $('#carRange').value = car ? (car.range || '') : '';
    $('#carBattery').value = car ? (car.battery || '') : '';
    populateYearSelect(car ? car.year : new Date().getFullYear());
    $('#carLocation').value = car ? (car.location || '') : '';
    $('#carImage').value = car ? (car.image || '') : '';
    $('#carStatus').value = car ? (car.status || 'available') : 'available';
    $('#carCondition').value = car ? (car.condition || '') : '';
    $('#carTransmission').value = car ? (car.transmission || '') : '';
    // The fuel <select> now offers only EV options; preserve any legacy value
    // (e.g. a petrol listing) so editing an old record never silently clears it.
    // New cars default to the first option: with no selection the required
    // <select> is invalid, so the browser silently blocks the form submit on
    // mobile and "Save Car" appears to do nothing.
    setFuelSelect(car ? (car.fuel || '') : '');
    $('#carMileage').value = car ? (car.mileage || '') : '';
    $('#carColor').value = car ? (car.color || '') : '';
    $('#carBrand').value = car ? (car.brand || '') : '';
    $('#carVin').value = car ? (car.vin || '') : '';
    $('#carDescription').value = car ? (car.description || '') : DEFAULT_DESCRIPTION;
    $('#carNotes').value = car ? (car.notes || '') : '';
    $('#carKeywords').value = car ? (car.keywords || '') : '';
    $('#carFeatured').checked = !!(car && car.featured);
    // Financing
    renderFinancingEditor(car ? car.financing : null);
    tempGallery = Array.isArray(car?.gallery) ? [...car.gallery] : [];
    $('#formError').textContent = '';
    updateUploadUI(car ? car.image : '');
    renderGalleryThumbs();
    $('#carModal').style.display = 'flex';
    const scrollBox = $('#carModal').querySelector('.modal');
    if (scrollBox) scrollBox.scrollTop = 0;
}

function closeModal() {
    uploadsInFlight = 0;
    pendingGallery = [];
    setPhotoUploading(false);
    setSaveButtonState();
    $('#carModal').style.display = 'none';
    $('#carForm').reset();
    $('#carImageFile').value = '';
    $('#galleryImageFiles').value = '';
    tempGallery = [];
    renderGalleryThumbs();
}

function updateUploadUI(image) {
    if (image) {
        $('#previewImg').src = image;
        $('#uploadPreview').style.display = 'block';
        $('#uploadPlaceholder').style.display = 'none';
    } else {
        $('#uploadPreview').style.display = 'none';
        $('#uploadPlaceholder').style.display = 'block';
    }
}

/* ===== Gallery thumbs ===== */
function renderGalleryThumbs() {
    const wrap = $('#galleryThumbs');
    if (!wrap) return;
    if (!tempGallery.length && !pendingGallery.length) {
        wrap.innerHTML = '';
        return;
    }
    const done = tempGallery.map((src, i) => `
        <div class="gallery-thumb">
            <img src="${escapeHtml(src)}" alt="Gallery photo ${i + 1}" onerror="this.onerror=null;this.src='data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2296%22 height=%2296%22%3E%3Crect width=%2296%22 height=%2296%22 fill=%22%23141418%22/%3E%3Ctext x=%2250%25%22 y=%2250%25%22 fill=%22%239a9aa4%22 font-size=%2212%22 text-anchor=%22middle%22 dy=%22.3em%22%3ENo image%3C/text%3E%3C/svg%3E'">
            <button type="button" class="gallery-remove" data-index="${i}" aria-label="Remove photo"><i class="fas fa-times"></i></button>
        </div>
    `).join('');
    const pending = pendingGallery.map((name) => `
        <div class="gallery-thumb gallery-thumb-pending" title="${escapeHtml(name)}">
            <span class="gallery-upload-spin"><i class="fas fa-spinner fa-spin"></i></span>
            <span class="gallery-upload-name">${escapeHtml(name)}</span>
        </div>
    `).join('');
    wrap.innerHTML = done + pending;

    wrap.querySelectorAll('.gallery-remove').forEach(btn => {
        btn.addEventListener('click', () => {
            tempGallery.splice(Number(btn.dataset.index), 1);
            renderGalleryThumbs();
        });
    });
}

/** Gallery photos are downscaled automatically to this width (fit, no crop). */
const GALLERY_IMAGE_WIDTH = 1600;

async function uploadGalleryFiles(files) {
    for (const file of files) {
        if (file.size > 5 * 1024 * 1024) {
            showToast('One or more files are over 5MB — skipped.', 'error');
            continue;
        }
        const label = file.name || 'Photo';
        pendingGallery.push(label);
        renderGalleryThumbs();

        const formData = new FormData();
        formData.append('image', file);
        formData.append('resize', String(GALLERY_IMAGE_WIDTH));
        beginUpload();
        try {
            const data = await api('/api/admin/upload', { method: 'POST', body: formData });
            tempGallery.push(data.path);
        } catch (err) {
            showToast('Upload failed: ' + err.message, 'error');
        } finally {
            pendingGallery.shift(); // uploads run sequentially, so FIFO is correct
            endUpload();
        }
    }
    renderGalleryThumbs();
}

function initModal() {
    $('#addCarBtn').addEventListener('click', () => openModal());
    $('#modalClose').addEventListener('click', closeModal);
    $('#modalCancel').addEventListener('click', closeModal);

    $('#carModal').addEventListener('click', (e) => {
        if (e.target === $('#carModal')) closeModal();
    });

    $('#uploadBox').addEventListener('click', () => $('#carImageFile').click());
    $('#carImageFile').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        if (file.size > 5 * 1024 * 1024) {
            showToast('Image is too large (max 5MB)', 'error');
            return;
        }
        $('#previewImg').src = URL.createObjectURL(file);
        $('#uploadPreview').style.display = 'block';
        $('#uploadPlaceholder').style.display = 'none';

        // Upload immediately
        const formData = new FormData();
        formData.append('image', file);
        beginUpload();
        try {
            const data = await api('/api/admin/upload', { method: 'POST', body: formData });
            $('#carImage').value = data.path;
        } catch (err) {
            showToast('Upload failed: ' + err.message, 'error');
            updateUploadUI($('#carImage').value);
        } finally {
            endUpload();
        }
    });

    $('#removePhoto').addEventListener('click', (e) => {
        e.stopPropagation();
        $('#carImage').value = '';
        $('#carImageFile').value = '';
        updateUploadUI('');
    });

    $('#addGalleryBtn').addEventListener('click', () => $('#galleryImageFiles').click());
    $('#galleryImageFiles').addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []);
        if (files.length) await uploadGalleryFiles(files);
        $('#galleryImageFiles').value = '';
    });

    $('#carForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        $('#formError').textContent = '';

        if (uploadsInFlight > 0) {
            $('#formError').textContent = `Photos are still uploading (${uploadsInFlight} left) — they appear automatically. Wait a moment, then tap Save Car again.`;
            return;
        }

        const id = $('#carId').value;
        const payload = {
            name: $('#carName').value.trim(),
            category: $('#carCategory').value,
            price: Number($('#carPrice').value),
            year: Number($('#carYear').value),
            location: $('#carLocation').value.trim(),
            range: $('#carRange').value.trim(),
            battery: $('#carBattery').value.trim(),
            badge: $('#carBadge').value.trim(),
            status: $('#carStatus').value,
            condition: $('#carCondition').value.trim(),
            transmission: $('#carTransmission').value.trim(),
            fuel: $('#carFuel').value.trim(),
            mileage: $('#carMileage').value.trim(),
            color: $('#carColor').value.trim(),
            brand: $('#carBrand').value.trim(),
            vin: $('#carVin').value.trim().toUpperCase(),
            description: $('#carDescription').value.trim(),
            notes: $('#carNotes').value.trim(),
            keywords: $('#carKeywords').value.trim(),
            featured: $('#carFeatured').checked,
            image: $('#carImage').value || tempGallery[0] || '',
            gallery: tempGallery,
            financing: { methods: collectFinancing() },
        };

        if (!payload.name || !payload.category || !payload.price || !payload.year || !payload.location) {
            $('#formError').textContent = 'Name, category, price, year and location are required.';
            return;
        }

        const btn = $('#saveCarBtn');
        btn.disabled = true;
        btn.innerHTML = '<span>Saving...</span><i class="fas fa-spinner fa-spin"></i>';

        try {
            if (id) {
                await api(`/api/cars/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
                showToast('Car updated');
            } else {
                await api('/api/cars', { method: 'POST', body: JSON.stringify(payload) });
                showToast('Car added to your site');
            }
            closeModal();
            loadCars();
        } catch (err) {
            $('#formError').textContent = err.message;
        } finally {
            btn.disabled = false;
            btn.innerHTML = '<span>Save Car</span><i class="fas fa-check"></i>';
        }
    });
}

/* ===== AI Tools (Scraper + Enrich + Leads) ===== */
function initAiTools() {
    const scrapeBtn = $('#scrapeBtn');
    const scrapeUrl = $('#scrapeUrl');
    const scrapeStatus = $('#scrapeStatus');
    const scrapeResults = $('#scrapeResults');
    const scrapePreview = $('#scrapePreview');
    const scrapeImportBtn = $('#scrapeImportBtn');
    const scrapeCount = $('#scrapeCount');
    const aiEnrichBox = $('#aiEnrichBox');
    const enrichImportedBtn = $('#enrichImportedBtn');

    let scrapedCars = [];
    let selectedScrapeIds = new Set();

    function setStatus(el, text, isError) {
        el.textContent = text;
        el.style.color = isError ? 'var(--color-danger)' : 'var(--color-primary-light)';
    }

    scrapeBtn.addEventListener('click', async () => {
        const url = scrapeUrl.value.trim();
        if (!url) { setStatus(scrapeStatus, 'Paste a URL first.', true); return; }
        scrapeBtn.disabled = true;
        scrapeBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Scanning...';
        setStatus(scrapeStatus, 'Scanning ' + url + ' ...');
        scrapeResults.style.display = 'none';
        selectedScrapeIds.clear();

        try {
            const data = await api('/api/scrape/scan', { method: 'POST', body: JSON.stringify({ url }) });
            scrapedCars = data.cars || [];
            if (!scrapedCars.length) {
                setStatus(scrapeStatus, 'No cars found. The site may block bots or use a different structure.', true);
            } else {
                setStatus(scrapeStatus, `Found ${data.count} car(s) from "${data.siteName || 'site'}".`);
                renderScrapePreview();
                scrapeResults.style.display = 'block';
            }
        } catch (err) {
            setStatus(scrapeStatus, err.message, true);
        } finally {
            scrapeBtn.disabled = false;
            scrapeBtn.innerHTML = '<i class="fas fa-search"></i> Scan';
        }
    });
    scrapeUrl.addEventListener('keydown', (e) => { if (e.key === 'Enter') scrapeBtn.click(); });

    function renderScrapePreview() {
        scrapePreview.innerHTML = '';
        scrapedCars.forEach((c, idx) => {
            const row = document.createElement('label');
            row.style.cssText = 'display:flex;gap:10px;align-items:center;background:var(--bg-soft);border:1px solid var(--border);border-radius:8px;padding:8px 10px;cursor:pointer';
            const gallery = Array.isArray(c.gallery) ? c.gallery : [];
            const photoCount = 1 + gallery.length;
            const photoBadge = photoCount > 1
                ? `<span title="${photoCount} photos" style="display:inline-flex;align-items:center;gap:4px;margin-top:3px;font-size:11px;color:var(--text-muted)"><i class="fas fa-images"></i>${photoCount} photos</span>`
                : '';
            row.innerHTML = `
                <input type="checkbox" data-sidx="${idx}" ${selectedScrapeIds.has(idx) ? 'checked' : ''} style="accent-color:var(--color-primary)">
                <img src="${c.image || NO_IMAGE}" alt="" style="width:64px;height:44px;object-fit:cover;border-radius:6px" onerror="this.style.display='none'">
                <div style="flex:1;min-width:0">
                    <div style="font-weight:600;font-size:13px">${c.name || '(no title)'}</div>
                    <div style="font-size:12px;color:var(--text-muted)">${c.year || '?'} · ${c.fuel || c.body || 'car'} · ${c.mileage ? c.mileage + ' km' : ''}</div>
                    ${photoBadge}
                </div>
                <div style="font-weight:700;font-size:13px;white-space:nowrap">${Number(c.price) ? 'RWF ' + Number(c.price).toLocaleString('en-US') : 'price?'}</div>`;
            row.querySelector('input').addEventListener('change', (ev) => {
                if (ev.target.checked) selectedScrapeIds.add(idx); else selectedScrapeIds.delete(idx);
                updateScrapeSummary();
            });
            scrapePreview.appendChild(row);
        });
        updateScrapeSummary();
    }

    function updateScrapeSummary() {
        if (!selectedScrapeIds.size) {
            scrapeCount.textContent = '';
        } else {
            scrapeCount.textContent = selectedScrapeIds.size + ' selected';
        }
    }

    scrapeImportBtn.addEventListener('click', async () => {
        const ids = [...selectedScrapeIds];
        if (!ids.length) { setStatus(scrapeStatus, 'Select at least one car to import.', true); return; }
        if (ids.length > 40) { setStatus(scrapeStatus, 'Import in batches of 40 or fewer.', true); return; }
        const items = ids.map((i) => scrapedCars[i]);
        scrapeImportBtn.disabled = true;
        scrapeImportBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Importing...';
        setStatus(scrapeStatus, `Importing ${ids.length} car(s)...`);

        try {
            const data = await api('/api/scrape/import', { method: 'POST', body: JSON.stringify({ items }) });
            setStatus(scrapeStatus, `Imported ${data.imported} car(s).`);
            if (data.imported) aiEnrichBox.style.display = 'block';
            window.__lastImported = data.cars;
            loadCars();
            scrapeResults.style.display = 'none';
        } catch (err) {
            setStatus(scrapeStatus, err.message, true);
        } finally {
            scrapeImportBtn.disabled = false;
            scrapeImportBtn.innerHTML = '<i class="fas fa-cloud-arrow-down"></i> Import Selected';
        }
    });

    enrichImportedBtn.addEventListener('click', async () => {
        const imported = window.__lastImported || [];
        if (!imported.length) return;
        enrichImportedBtn.disabled = true;
        enrichImportedBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Enriching...';
        try {
            const ids = imported.map((c) => String(c.id));
            const data = await api('/api/ai/enrich', { method: 'POST', body: JSON.stringify({ cars: ids }) });
            showToast(`Enriched ${data.updated} car(s)`);
            aiEnrichBox.style.display = 'none';
            loadCars();
        } catch (err) {
            showToast(err.message, 'error');
        } finally {
            enrichImportedBtn.disabled = false;
            enrichImportedBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> Enrich Imported with AI';
        }
    });

    // Enrich all cars
    const enrichAllBtn = $('#enrichAllBtn');
    const enrichAllStatus = $('#enrichAllStatus');
    const enrichProgress = $('#enrichProgress');

    enrichAllBtn.addEventListener('click', async () => {
        enrichAllBtn.disabled = true;
        enrichAllBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Enriching...';
        enrichProgress.style.display = 'block';
        enrichProgress.innerHTML = '<div>Starting AI enrichment...</div>';
        try {
            const data = await api('/api/ai/enrich', { method: 'POST', body: JSON.stringify({}) });
            enrichProgress.innerHTML = '<div><i class="fas fa-check-circle" style="color:var(--color-primary)"></i> Done. Updated ' + data.updated + ' car(s).</div>';
            enrichAllStatus.textContent = data.updated + ' enriched';
            showToast(`Enriched ${data.updated} car(s)`);
            loadCars();
        } catch (err) {
            enrichProgress.innerHTML = '<div style="color:var(--color-danger)">Error: ' + err.message + '</div>';
            showToast(err.message, 'error');
        } finally {
            enrichAllBtn.disabled = false;
            enrichAllBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> Enrich All Cars';
        }
    });

    // Leads
    async function loadLeads() {
        const listEl = $('#leadsList');
        try {
            const data = await api('/api/leads');
            const leads = data.leads || [];
            if (!leads.length) {
                listEl.innerHTML = '<span class="settings-status">No leads yet. Ask the AI agent to save one by chatting on the site.</span>';
                return;
            }
            listEl.innerHTML = leads.slice().reverse().slice(0, 20).map((l, i) => `
                <div style="background:var(--bg-soft);border:1px solid var(--border);border-radius:8px;padding:10px;font-size:13px">
                    <div style="display:flex;justify-content:space-between;gap:8px">
                        <strong>${l.name || 'Customer'}</strong>
                        <span style="color:var(--text-muted);font-size:12px">${l.at ? new Date(l.at).toLocaleString() : ''}</span>
                    </div>
                    <div style="color:var(--color-primary-light);margin-top:2px">📞 ${l.phone || '-'}</div>
                    <div style="color:var(--text-muted);margin-top:2px">🚗 ${l.interest || 'General interest'}</div>
                </div>`).join('');
        } catch (err) {
            if (!/Session expired/.test(err.message)) {
                listEl.innerHTML = '<span class="settings-status" style="color:var(--color-danger)">' + err.message + '</span>';
            }
        }
    }
    window.__loadLeads = loadLeads;
    $('#refreshLeadsBtn').addEventListener('click', loadLeads);
}

/* ===== EV Charging Data =====
 * Monitoring only: shows which sources are connected, whether the last run
 * succeeded, and how many records moved. Credentials are never sent here.
 */
function setChargingStatus(message, isError) {
    const el = $('#chargingSyncStatus');
    if (!el) return;
    el.textContent = message || '';
    el.className = 'settings-status' + (isError ? ' error' : '');
}

function chargingSourceRow(p) {
    const state = !p.configured
        ? '<span class="settings-status">No credentials — skipped</span>'
        : p.lastError
            ? '<span class="settings-status error">Last run failed</span>'
            : p.lastSuccessAt
                ? '<span class="settings-status">OK</span>'
                : '<span class="settings-status">Not run yet</span>';

    const last = p.lastSuccessAt
        ? new Date(p.lastSuccessAt).toLocaleString()
        : p.lastError
            ? p.lastError
            : 'no successful run yet';

    const access = p.accessNote ? `<div class="settings-status" style="margin-top:4px">${escapeHtml(p.accessNote)}</div>` : '';

    return `<div style="border:1px solid var(--border);border-radius:8px;padding:10px;background:var(--bg-soft)">
        <div style="display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap">
            <strong style="font-size:14px">${escapeHtml(p.displayName)} <span class="settings-status">(${escapeHtml(p.kind)})</span></strong>
            ${state}
        </div>
        <div class="settings-status" style="margin-top:4px">
            ${escapeHtml(String(p.stationsImported || 0))} stations owned · last success: ${escapeHtml(last)}
        </div>
        ${access}
    </div>`;
}

function chargingRunRow(run) {
    const ok = run.status === 'success' || run.status === 'partial';
    const colour = ok ? '' : 'error';
    const counts = [
        `imported ${run.imported}`,
        `updated ${run.updated}`,
        `deactivated ${run.deactivated}`,
        `merged ${run.duplicatesMerged}`,
        `skipped ${run.skippedInvalid}`,
    ].join(' · ');

    return `<div style="border:1px solid var(--border);border-radius:8px;padding:10px;background:var(--bg-soft)">
        <div style="display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap">
            <strong style="font-size:14px">${escapeHtml(run.provider)}</strong>
            <span class="settings-status ${colour}">${escapeHtml(run.status)}${
                run.finishedAt ? ' · ' + escapeHtml(new Date(run.finishedAt).toLocaleString()) : ''
            }</span>
        </div>
        <div class="settings-status" style="margin-top:4px">${escapeHtml(counts)}</div>
        ${run.error ? `<div class="settings-status error" style="margin-top:4px">${escapeHtml(run.error)}</div>` : ''}
    </div>`;
}

async function loadChargingHealth() {
    const sources = $('#chargingSources');
    const runs = $('#chargingRuns');
    const hint = $('#chargingSourcesHint');
    if (!sources || !runs) return;

    try {
        const data = await api('/api/charging/health');
        const configured = data.providers.filter((p) => p.configured).length;

        if (hint) {
            hint.textContent = `${configured} of ${data.providers.length} sources have credentials. ` +
                `${data.totalStations} stations currently published.`;
        }

        sources.innerHTML = data.providers.length
            ? data.providers.map(chargingSourceRow).join('')
            : '<span class="settings-status">No sources registered.</span>';

        runs.innerHTML = data.recentRuns.length
            ? data.recentRuns.map(chargingRunRow).join('')
            : '<span class="settings-status">No sync runs recorded yet.</span>';
    } catch (err) {
        sources.innerHTML = `<span class="settings-status error">${escapeHtml(err.message)}</span>`;
        runs.innerHTML = '';
    }
}

async function runChargingSync() {
    const btn = $('#chargingSyncBtn');
    if (btn) btn.disabled = true;
    setChargingStatus('Syncing… this can take a moment.');
    try {
        const data = await api('/api/charging/sync', { method: 'POST' });
        const summary = data.results
            .map((r) => `${r.providerKey}: ${r.status}`)
            .join(' · ');
        setChargingStatus(`Done — ${summary}`);
        await loadChargingHealth();
    } catch (err) {
        setChargingStatus(err.message, true);
    } finally {
        if (btn) btn.disabled = false;
    }
}

function initCharging() {
    $('#chargingSyncBtn')?.addEventListener('click', runChargingSync);
    $('#chargingRefreshBtn')?.addEventListener('click', loadChargingHealth);
    window.__loadCharging = loadChargingHealth;
}

/* ===== Init ===== */
document.addEventListener('DOMContentLoaded', () => {
    initLogin();
    initLogout();
    initModal();
    initSettings();
    initCategories();
    initConfirmModal();
    initAiTools();
    initCharging();
    checkAuth();
});

/* ===== Service worker (admin PWA) =====
   Registered here rather than from an inline <script> in index.html so the
   site's Content-Security-Policy (script-src 'self', no unsafe-inline) allows
   it — an inline registration was being blocked and never ran. */
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
}