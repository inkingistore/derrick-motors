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
    $('#dashboard').style.display = 'flex';
    $('#password').value = '';
    $('#loginError').textContent = '';
    if (!window.__routerReady) { initRouter(); window.__routerReady = true; }
    loadCategories();
    switchView(viewFromHash(), { force: true });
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
const INV_PAGE_SIZE = 10;
let invPage = 1;
let invQuery = {};

async function loadCars() {
    const tbody = $('#carsTableBody');
    try {
        const data = await api('/api/cars');
        cars = data.cars || [];
        populateInvCategoryFilter();
        invPage = 1;
        renderInventory();
    } catch (err) {
        if (tbody) tbody.innerHTML = `<tr><td colspan="7"><span class="settings-status error">${escapeHtml(err.message)}</span></td></tr>`;
        $('#carCount').textContent = 'Inventory unavailable';
        showToast(err.message, 'error');
    }
}

function populateInvCategoryFilter() {
    const sel = $('#invCategoryFilter');
    if (!sel) return;
    const current = sel.value;
    const cats = Array.isArray(categories) ? categories : [];
    sel.innerHTML = '<option value="">All categories</option>'
        + cats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    if (current) sel.value = current;
}

function invFiltered() {
    const q = (invQuery.search || '').trim().toLowerCase();
    const status = invQuery.status || '';
    const category = invQuery.category || '';
    let list = cars.slice();

    if (q) {
        list = list.filter((c) => [c.name, c.brand, c.category, c.location, c.year, c.vin]
            .some((v) => String(v ?? '').toLowerCase().includes(q)));
    }
    if (status) list = list.filter((c) => (c.status || 'available') === status);
    if (category) list = list.filter((c) => c.category === category);

    const by = {
        'newest': (a, b) => Number(b.id || 0) - Number(a.id || 0),
        'oldest': (a, b) => Number(a.id || 0) - Number(b.id || 0),
        'price-asc': (a, b) => Number(a.price || 0) - Number(b.price || 0),
        'price-desc': (a, b) => Number(b.price || 0) - Number(a.price || 0),
        'year': (a, b) => Number(b.year || 0) - Number(a.year || 0),
        'make': (a, b) => String(a.name || '').localeCompare(String(b.name || '')),
    };
    list.sort(by[invQuery.sort] || by.newest);
    return list;
}

function renderInventory() {
    const total = cars.length;
    const list = invFiltered();
    const pages = Math.max(1, Math.ceil(list.length / INV_PAGE_SIZE));
    if (invPage > pages) invPage = pages;
    const start = (invPage - 1) * INV_PAGE_SIZE;
    const pageItems = list.slice(start, start + INV_PAGE_SIZE);

    $('#carCount').textContent = `${total} vehicle${total === 1 ? '' : 's'} in inventory`;

    const table = $('#carsTableWrap')?.querySelector('.cars-table');
    const empty = $('#emptyState');
    const noResults = $('#invNoResults');
    const pager = $('#invPager');

    if (total === 0) {
        if (table) table.style.display = 'none';
        if (empty) empty.style.display = 'block';
        if (noResults) noResults.style.display = 'none';
        if (pager) pager.style.display = 'none';
    } else if (list.length === 0) {
        if (table) table.style.display = 'none';
        if (empty) empty.style.display = 'none';
        if (noResults) noResults.style.display = 'block';
        if (pager) pager.style.display = 'none';
    } else {
        if (table) table.style.display = '';
        if (empty) empty.style.display = 'none';
        if (noResults) noResults.style.display = 'none';
        if (pager) pager.style.display = list.length > INV_PAGE_SIZE ? 'flex' : 'none';
    }

    const info = $('#invPageInfo');
    if (info) info.textContent = list.length
        ? `Showing ${start + 1}–${Math.min(start + INV_PAGE_SIZE, list.length)} of ${list.length}`
        : '';
    if ($('#invPrev')) $('#invPrev').disabled = invPage <= 1;
    if ($('#invNext')) $('#invNext').disabled = invPage >= pages;

    renderCarRows(pageItems);
}

function renderCarRows(list) {
    const tbody = $('#carsTableBody');
    tbody.innerHTML = '';

    list.forEach(car => {
        const tr = document.createElement('tr');

        const thumb = car.image
            ? `<img class="car-thumb" src="${car.image}" alt="${car.name}" onerror="this.outerHTML='<div class=&quot;car-thumb placeholder&quot;><i class=&quot;fas fa-car&quot;></i></div>'">`
            : `<div class="car-thumb placeholder"><i class="fas fa-car"></i></div>`;
        const badge = car.badge ? `<span class="car-badge-pill">${escapeHtml(car.badge)}</span>` : '';
        const yearBadge = car.year ? `<span class="year-pill">${car.year}</span>` : '';
        const status = car.status || 'available';
        const statusPill = `<span class="status-pill status-${escapeHtml(status)}">${escapeHtml(status)}</span>`;
        const featuredBtn = car.featured
            ? '<button class="row-action featured" data-id="' + car.id + '" title="Unfeature car" aria-label="Unfeature car"><i class="fas fa-star" style="color:var(--color-primary)"></i></button>'
            : '<button class="row-action featured" data-id="' + car.id + '" title="Feature this car" aria-label="Feature this car"><i class="far fa-star"></i></button>';

        tr.innerHTML = `
            <td class="cell-vehicle">
                <div class="vehicle-cell">
                    ${thumb}
                    <div class="vehicle-meta">
                        <div class="vehicle-name">${escapeHtml(car.name)}</div>
                        ${(yearBadge || badge) ? `<div class="vehicle-tags">${yearBadge}${badge}</div>` : ''}
                    </div>
                </div>
            </td>
            <td><span class="category-pill">${escapeHtml(car.category || '—')}</span></td>
            <td class="price-cell">${formatRWF(car.price)}</td>
            <td class="range-cell">${escapeHtml(car.range || '—')}</td>
            <td class="location-cell">${escapeHtml(car.location || '—')}</td>
            <td>${statusPill}</td>
            <td>
                <div class="row-actions">
                    <a class="row-action view" href="/car/${car.id}" target="_blank" rel="noopener" title="View on site" aria-label="View ${escapeHtml(car.name)} on site"><i class="fas fa-eye"></i></a>
                    ${featuredBtn}
                    <button class="row-action edit" data-id="${car.id}" title="Edit" aria-label="Edit ${escapeHtml(car.name)}"><i class="fas fa-pen"></i></button>
                    <button class="row-action delete" data-id="${car.id}" title="Delete" aria-label="Delete ${escapeHtml(car.name)}"><i class="fas fa-trash"></i></button>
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

/* ===== EV Catalogue Discovery =====
 * The dashboard for the automated EV importer. Five screens over one subsystem:
 * discover and run sources, manage sources, review drafts, resolve duplicates,
 * read history and errors, and move data in and out as CSV.
 *
 * Two rules the UI enforces on itself, because the server enforces them too:
 * a retail price is only ever typed here by a person, and Publish is a separate,
 * deliberate press that no other screen can trigger.
 */
const DISC_STATUS = {
    DISCOVERED: { label: 'Discovered', tone: 'muted' },
    PENDING_REVIEW: { label: 'Pending review', tone: 'warn' },
    NEEDS_DATA: { label: 'Needs data', tone: 'warn' },
    VERIFIED: { label: 'Verified', tone: 'ok' },
    PRICED: { label: 'Priced', tone: 'ok' },
    APPROVED: { label: 'Approved', tone: 'ok' },
    PUBLISHED: { label: 'Published', tone: 'ok' },
    POSSIBLE_DUPLICATE: { label: 'Possible duplicate', tone: 'bad' },
    REJECTED: { label: 'Rejected', tone: 'bad' },
    ARCHIVED: { label: 'Archived', tone: 'muted' },
    SOURCE_UNAVAILABLE: { label: 'Source unavailable', tone: 'bad' }
};

const DISC_IMPORT_COLUMNS = [
    'make', 'model', 'variant', 'model_year', 'vin', 'powertrain_type', 'vehicle_condition',
    'body_style', 'transmission', 'battery_capacity_kwh', 'electric_range_km', 'motor_power_kw',
    'mileage_km', 'exterior_color', 'interior_color', 'seat_count', 'drivetrain',
    'source_price', 'source_currency', 'retail_price_rwf', 'source_url', 'source_key',
    'availability_status'
];

/** Fields the review modal lets a person correct. Everything else stays source-owned. */
const DISC_EDIT_FIELDS = [
    ['make', 'Make', 'text'],
    ['model', 'Model', 'text'],
    ['variant', 'Variant', 'text'],
    ['modelYear', 'Model year', 'number'],
    ['vin', 'VIN', 'text'],
    ['powertrainType', 'Powertrain (BEV only is eligible)', 'text'],
    ['vehicleCondition', 'Condition', 'text'],
    ['bodyStyle', 'Body style', 'text'],
    ['vehicleType', 'Vehicle type', 'text'],
    ['transmission', 'Transmission', 'text'],
    ['mileageKm', 'Mileage (km)', 'number'],
    ['batteryCapacityKwh', 'Battery (kWh)', 'number'],
    ['electricRangeKm', 'Range (km)', 'number'],
    ['motorPowerKw', 'Motor power (kW)', 'number'],
    ['drivetrain', 'Drivetrain', 'text'],
    ['exteriorColor', 'Exterior colour', 'text'],
    ['interiorColor', 'Interior colour', 'text'],
    ['seatCount', 'Seats', 'number'],
    ['availabilityStatus', 'Availability', 'text'],
    ['chargingSpecifications', 'Charging', 'textarea']
];

/**
 * Camel-case edit field → the snake_case column the row actually returns.
 * The write API speaks camelCase (it matches the importer's own names) while a
 * stored row comes back with database column names, so the form has to translate.
 */
const DISC_COLUMN = {
    modelYear: 'model_year',
    powertrainType: 'powertrain_type',
    vehicleCondition: 'vehicle_condition',
    bodyStyle: 'body_style',
    vehicleType: 'vehicle_type',
    mileageKm: 'mileage_km',
    batteryCapacityKwh: 'battery_capacity_kwh',
    electricRangeKm: 'electric_range_km',
    motorPowerKw: 'motor_power_kw',
    chargingSpecifications: 'charging_specifications',
    exteriorColor: 'exterior_color',
    interiorColor: 'interior_color',
    seatCount: 'seat_count',
    availabilityStatus: 'availability_status'
};

function discColumn(field) {
    return DISC_COLUMN[field] || field;
}

let discActiveTab = 'overview';
let discVehicle = null;

function discSetStatus(el, message, isError) {
    if (!el) return;
    el.textContent = message || '';
    el.className = 'settings-status' + (isError ? ' error' : '');
}

function discStatusPill(status) {
    const s = DISC_STATUS[status] || { label: status || 'Unknown', tone: 'muted' };
    return `<span class="disc-pill ${s.tone}">${escapeHtml(s.label)}</span>`;
}

function discPowertrainPill(p) {
    if (!p) return '<span class="disc-pill muted">Powertrain unknown</span>';
    const tone = p === 'BEV' ? 'ok' : p === 'UNKNOWN' ? 'warn' : 'bad';
    return `<span class="disc-pill ${tone}">${escapeHtml(p)}</span>`;
}

function discSourcePrice(v) {
    if (v.source_price == null) return '—';
    return `${v.source_currency || ''} ${Number(v.source_price).toLocaleString('en-US')}`.trim();
}

function discReferenceRange(v) {
    if (v.reference_price_min_rwf == null && v.reference_price_max_rwf == null) return '—';
    const min = v.reference_price_min_rwf != null ? Number(v.reference_price_min_rwf).toLocaleString('en-US') : '?';
    const max = v.reference_price_max_rwf != null ? Number(v.reference_price_max_rwf).toLocaleString('en-US') : '?';
    return `RWF ${min} – ${max}`;
}

function discTitle(v) {
    return [v.make, v.model, v.variant].filter(Boolean).join(' ') || `Discovery #${v.id}`;
}

function discThumb(v) {
    const imgs = Array.isArray(v.images) ? v.images : [];
    return imgs.length ? imgs[0] : NO_IMAGE;
}

/* --- Overview ---------------------------------------------------------- */

function discRunRow(run, detailed) {
    const state = run.error
        ? '<span class="disc-pill bad">Failed</span>'
        : run.status === 'partial'
            ? '<span class="disc-pill warn">Partial</span>'
            : run.status === 'success'
                ? '<span class="disc-pill ok">Success</span>'
                : `<span class="disc-pill muted">${escapeHtml(run.status || 'unknown')}</span>`;

    const when = run.started_at ? new Date(run.started_at).toLocaleString() : '';

    return `<div class="disc-card">
        <div class="disc-card-head">
            <div class="disc-card-title"><i class="fas fa-rotate"></i><span>${escapeHtml(run.source_key)}</span></div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${state}<span class="settings-status" style="margin:0;width:auto">${escapeHtml(when)}</span></div>
        </div>
        <div class="disc-meta">
            <div><span>Trigger:</span> <strong>${escapeHtml(run.trigger || 'manual')}</strong></div>
            <div><span>Found:</span> <strong>${run.found || 0}</strong></div>
            <div><span>New drafts:</span> <strong>${run.imported || 0}</strong></div>
            <div><span>Updated:</span> <strong>${run.updated || 0}</strong></div>
            <div><span>Duplicate links:</span> <strong>${run.duplicates || 0}</strong></div>
            <div><span>Skipped (not EV):</span> <strong>${run.skipped_ineligible || 0}</strong></div>
            ${detailed ? `<div><span>Invalid:</span> <strong>${run.skipped_invalid || 0}</strong></div>
            <div><span>Pages fetched:</span> <strong>${run.http_requests || 0}</strong></div>
            <div><span>Robots refusals:</span> <strong>${run.robots_disallowed || 0}</strong></div>` : ''}
        </div>
        ${run.error ? `<div class="disc-access-note" style="border-color:var(--color-danger);color:var(--color-danger)">${escapeHtml(run.error)}</div>` : ''}
    </div>`;
}

function discRenderOverview(data) {
    const counts = data.counts || {};
    const stats = [
        ['Drafts held', counts.total || 0, false],
        ['Awaiting a price', counts.awaitingPrice || 0, true],
        ['Ready to approve', counts.approving || 0, true],
        ['Published', counts.published || 0, false],
        ['Possible duplicates', counts.duplicates || 0, (counts.duplicates || 0) > 0]
    ];

    const statsEl = $('#discStats');
    if (statsEl) {
        statsEl.innerHTML = stats.map(([label, value, attention]) =>
            `<div class="disc-stat${attention && value ? ' attention' : ''}"><span>${escapeHtml(label)}</span><strong>${value}</strong></div>`
        ).join('');
    }

    const enabledSources = (data.sources || []).filter((s) => s.enabled).length;
    const runnable = (data.sources || []).filter((s) => s.runnable).length;
    const hint = $('#discHint');
    if (hint) {
        hint.className = 'settings-status';
        hint.textContent =
            `${enabledSources} of ${(data.sources || []).length} sources enabled (${runnable} can run here). ` +
            `Catalog accepts: ${(data.allowedPowertrains || []).join(', ') || 'BEV'}. ` +
            'Imports are drafts until you price and approve them.';
    }

    const runsEl = $('#discRecentRuns');
    if (runsEl) {
        runsEl.innerHTML = (data.recentRuns || []).length
            ? data.recentRuns.slice(0, 5).map((r) => discRunRow(r, false)).join('')
            : '<span class="settings-status">No runs recorded yet.</span>';
    }

    const ref = data.referencePrices || {};
    if ($('#discRefMin')) $('#discRefMin').value = ref.minRwf ?? '';
    if ($('#discRefMax')) $('#discRefMax').value = ref.maxRwf ?? '';
    if ($('#discRefLabel')) $('#discRefLabel').value = ref.label ?? '';
}

async function loadDiscovery() {
    try {
        const data = await api('/api/discovery/overview');
        discRenderOverview(data);
    } catch (err) {
        discSetStatus($('#discHint'), err.message, true);
    }
}

async function discRunAll() {
    const btn = $('#discRunAllBtn');
    if (btn) btn.disabled = true;
    discSetStatus($('#discRunStatus'), 'Running enabled sources… this can take a moment.');
    try {
        const data = await api('/api/discovery/run', { method: 'POST' });
        const outcomes = data.outcomes || [];
        discSetStatus(
            $('#discRunStatus'),
            outcomes.length
                ? outcomes.map((o) => `${o.sourceKey}: ${o.status} (new ${o.imported})`).join(' · ')
                : 'No source is enabled. Enable one on the Sources tab, or run a single source.'
        );
        await loadDiscovery();
    } catch (err) {
        discSetStatus($('#discRunStatus'), err.message, true);
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function discSaveReference() {
    const el = $('#discRefStatus');
    try {
        await api('/api/discovery/reference-prices', {
            method: 'PUT',
            body: JSON.stringify({
                minRwf: $('#discRefMin')?.value || null,
                maxRwf: $('#discRefMax')?.value || null,
                label: $('#discRefLabel')?.value || null
            })
        });
        discSetStatus(el, 'Saved.');
    } catch (err) {
        discSetStatus(el, err.message, true);
    }
}

/* --- Sources ----------------------------------------------------------- */

function discSourceCard(s) {
    const canToggle = s.runnable || s.enabled;
    const statePill = !s.runnable
        ? '<span class="disc-pill bad">Cannot run here</span>'
        : s.lastError
            ? '<span class="disc-pill bad">Last run failed</span>'
            : s.lastSuccessAt
                ? '<span class="disc-pill ok">Healthy</span>'
                : '<span class="disc-pill muted">Not run yet</span>';

    const config = JSON.stringify(s.config ?? {}, null, 2);
    const lastRun = s.lastSuccessAt ? new Date(s.lastSuccessAt).toLocaleString() : 'never';

    return `<div class="disc-card">
        <div class="disc-card-head">
            <div class="disc-card-title">
                <i class="fas fa-plug"></i>
                <span>${escapeHtml(s.name)}</span>
                <span class="disc-pill muted">${escapeHtml(s.kind)}</span>
                <span class="disc-pill muted">tier ${escapeHtml(s.tier || '')}</span>
                ${statePill}
                ${s.enabled ? '<span class="disc-pill ok">Enabled</span>' : '<span class="disc-pill muted">Disabled</span>'}
            </div>
            <label style="display:flex;gap:6px;align-items:center;font-size:12.5px;color:var(--text-muted);cursor:${canToggle ? 'pointer' : 'not-allowed'}">
                <input type="checkbox" data-disc-toggle="${escapeHtml(s.key)}" ${s.enabled ? 'checked' : ''} ${canToggle ? '' : 'disabled'}>
                <span>Enable</span>
            </label>
        </div>
        <div class="disc-card-body">
            ${escapeHtml(s.baseUrl || 'no base url')}${s.language ? ' · ' + escapeHtml(s.language) : ''}${s.country ? ' · ' + escapeHtml(s.country) : ''} · access: ${escapeHtml(s.accessMode || '')} · last success: ${escapeHtml(lastRun)}
        </div>
        ${s.accessNote ? `<div class="disc-access-note">${escapeHtml(s.accessNote)}</div>` : ''}
        ${s.licenseNote ? `<div class="disc-access-note">${escapeHtml(s.licenseNote)}</div>` : ''}
        ${s.lastError && s.runnable ? `<div class="disc-access-note" style="border-color:var(--color-danger);color:var(--color-danger)">${escapeHtml(s.lastError)}</div>` : ''}
        <div class="disc-card-actions">
            <button type="button" class="btn-ghost" data-disc-run="${escapeHtml(s.key)}"><i class="fas fa-play"></i> Run now</button>
            <button type="button" class="btn-ghost" data-disc-config="${escapeHtml(s.key)}"><i class="fas fa-sliders"></i> Configure</button>
        </div>
        <div class="disc-config" id="disc-config-${escapeHtml(s.key)}" hidden>
            <textarea id="disc-config-text-${escapeHtml(s.key)}" spellcheck="false">${escapeHtml(config)}</textarea>
            <div class="disc-card-actions">
                <button type="button" class="btn-primary" data-disc-config-save="${escapeHtml(s.key)}"><i class="fas fa-floppy-disk"></i> Save config</button>
                <span class="settings-status" style="flex:1 1 240px">Values shown as •••••• are left unchanged. Typical page source config: {"urls": ["https://site.example/ev"], "followLinks": true, "allowImageReuse": false}</span>
            </div>
        </div>
    </div>`;
}

async function loadDiscSources() {
    const box = $('#discSources');
    if (!box) return;
    box.innerHTML = '<span class="settings-status">Loading…</span>';
    try {
        const data = await api('/api/discovery/sources');
        box.innerHTML = (data.sources || []).length
            ? data.sources.map(discSourceCard).join('')
            : '<span class="settings-status">No sources registered.</span>';
    } catch (err) {
        box.innerHTML = `<span class="settings-status error">${escapeHtml(err.message)}</span>`;
    }
}

async function onDiscSourceChange(e) {
    const toggle = e.target.closest('[data-disc-toggle]');
    if (!toggle) return;
    const key = toggle.dataset.discToggle;
    const enabled = toggle.checked;
    try {
        await api(`/api/discovery/sources/${encodeURIComponent(key)}`, {
            method: 'PATCH',
            body: JSON.stringify({ enabled })
        });
        showToast(enabled ? 'Source enabled' : 'Source disabled');
        await loadDiscSources();
        await loadDiscovery();
    } catch (err) {
        toggle.checked = !enabled;
        showToast(err.message, 'error');
    }
}

async function onDiscSourceClick(e) {
    const runBtn = e.target.closest('[data-disc-run]');
    if (runBtn) {
        const key = runBtn.dataset.discRun;
        runBtn.disabled = true;
        const original = runBtn.innerHTML;
        runBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Running…';
        try {
            const data = await api(`/api/discovery/sources/${encodeURIComponent(key)}/run`, { method: 'POST' });
            const o = data.outcome || {};
            showToast(`${key}: found ${o.found || 0}, new ${o.imported || 0}, not EV ${o.skippedIneligible || 0}`);
            await loadDiscovery();
            await loadDiscSources();
        } catch (err) {
            showToast(err.message, 'error');
        } finally {
            runBtn.disabled = false;
            runBtn.innerHTML = original;
        }
        return;
    }

    const cfgBtn = e.target.closest('[data-disc-config]');
    if (cfgBtn) {
        const box = document.getElementById(`disc-config-${cfgBtn.dataset.discConfig}`);
        if (box) box.hidden = !box.hidden;
        return;
    }

    const saveBtn = e.target.closest('[data-disc-config-save]');
    if (saveBtn) {
        const key = saveBtn.dataset.discConfigSave;
        const area = document.getElementById(`disc-config-text-${key}`);
        if (!area) return;
        let config;
        try {
            config = JSON.parse(area.value || '{}');
        } catch {
            showToast('Config must be valid JSON', 'error');
            return;
        }
        // The server masks header values on read. Sending the mask back would
        // overwrite a real token with dots, so masked entries are dropped and
        // the stored secret survives. Clear a field to actually remove it.
        if (config && typeof config === 'object' && config.headers && typeof config.headers === 'object') {
            const cleaned = {};
            let any = false;
            for (const [name, value] of Object.entries(config.headers)) {
                if (value === '••••••') continue;
                cleaned[name] = value;
                any = true;
            }
            if (any) config.headers = cleaned;
            else delete config.headers;
        }
        try {
            await api(`/api/discovery/sources/${encodeURIComponent(key)}`, {
                method: 'PATCH',
                body: JSON.stringify({ config })
            });
            showToast('Source configuration saved');
            await loadDiscSources();
        } catch (err) {
            showToast(err.message, 'error');
        }
    }
}

/* --- Drafts ------------------------------------------------------------ */

function discDraftCard(v) {
    return `<div class="disc-card">
        <div class="disc-card-head">
            <div class="disc-card-title">
                <img class="disc-thumb" src="${escapeHtml(discThumb(v))}" alt="" loading="lazy" onerror="this.onerror=null;this.src='${NO_IMAGE}'">
                <span>${escapeHtml(discTitle(v))}</span>
                ${v.model_year ? `<span class="disc-pill muted">${escapeHtml(v.model_year)}</span>` : ''}
            </div>
            <button type="button" class="btn-primary" data-disc-open="${v.id}">Review</button>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">
            ${discStatusPill(v.review_status)}
            ${discPowertrainPill(v.powertrain_type)}
            ${v.images_stored ? '<span class="disc-pill ok">Images stored</span>' : '<span class="disc-pill muted">Images: reference only</span>'}
            ${v.published_car_id ? `<span class="disc-pill ok">Inventory #${v.published_car_id}</span>` : ''}
        </div>
        <div class="disc-meta">
            <div><span>Source price:</span> <strong>${escapeHtml(discSourcePrice(v))}</strong></div>
            <div><span>Retail:</span> <strong>${v.retail_price_rwf ? escapeHtml(formatRWF(v.retail_price_rwf)) : 'not set'}</strong></div>
            <div><span>Battery:</span> <strong>${v.battery_capacity_kwh != null ? escapeHtml(v.battery_capacity_kwh + ' kWh') : '—'}</strong></div>
            <div><span>Range:</span> <strong>${v.electric_range_km != null ? escapeHtml(v.electric_range_km + ' km') : '—'}</strong></div>
            <div><span>Source:</span> <strong>${escapeHtml(v.source_name || '—')}</strong></div>
            <div><span>Completeness:</span> <strong>${v.data_completeness != null ? escapeHtml(v.data_completeness + '%') : '—'}</strong></div>
        </div>
    </div>`;
}

async function loadDiscDrafts() {
    const box = $('#discDrafts');
    if (!box) return;
    const params = new URLSearchParams();
    const search = $('#discDraftSearch')?.value.trim();
    const status = $('#discDraftStatusFilter')?.value;
    if (search) params.set('search', search);
    if (status) params.set('status', status);

    box.innerHTML = '<span class="settings-status">Loading…</span>';
    try {
        const data = await api(`/api/discovery/vehicles?${params.toString()}`);
        const vehicles = data.vehicles || [];
        if ($('#discDraftCount')) $('#discDraftCount').textContent = `${vehicles.length} shown`;
        box.innerHTML = vehicles.length
            ? vehicles.map(discDraftCard).join('')
            : '<span class="settings-status">Nothing here yet. Run a source on the Discover tab.</span>';
    } catch (err) {
        box.innerHTML = `<span class="settings-status error">${escapeHtml(err.message)}</span>`;
    }
}

/* --- Duplicates -------------------------------------------------------- */

function discDuplicateCard(v) {
    return `<div class="disc-card">
        <div class="disc-card-head">
            <div class="disc-card-title">
                <i class="fas fa-clone"></i>
                <span>${escapeHtml(discTitle(v))}</span>
                ${v.model_year ? `<span class="disc-pill muted">${escapeHtml(v.model_year)}</span>` : ''}
            </div>
            ${discStatusPill(v.review_status)}
        </div>
        <div class="disc-card-body">
            Held as discovery #${v.id}${v.duplicate_of_id ? ` · possibly the same car as discovery #${v.duplicate_of_id}` : ''}${v.duplicate_score != null ? ` · match score ${escapeHtml(String(v.duplicate_score))}` : ''}${v.source_url ? ` · <a href="${escapeHtml(v.source_url)}" target="_blank" rel="noopener">source</a>` : ''}
        </div>
        <div class="disc-card-actions">
            <button type="button" class="btn-primary" data-disc-open="${v.id}"><i class="fas fa-eye"></i> Review</button>
            ${v.duplicate_of_id ? `<button type="button" class="btn-ghost" data-disc-dup-absorb="${v.id}" data-disc-dup-target="${v.duplicate_of_id}"><i class="fas fa-object-group"></i> Same car — keep one</button>` : ''}
            <button type="button" class="btn-ghost" data-disc-dup-distinct="${v.id}"><i class="fas fa-code-branch"></i> Different car</button>
        </div>
    </div>`;
}

async function loadDiscDuplicates() {
    const box = $('#discDuplicates');
    if (!box) return;
    box.innerHTML = '<span class="settings-status">Loading…</span>';
    try {
        const data = await api('/api/discovery/vehicles?duplicates=true');
        const vehicles = data.vehicles || [];
        box.innerHTML = vehicles.length
            ? vehicles.map(discDuplicateCard).join('')
            : '<span class="settings-status">No possible duplicates waiting.</span>';
    } catch (err) {
        box.innerHTML = `<span class="settings-status error">${escapeHtml(err.message)}</span>`;
    }
}

async function discResolveDuplicate(id, decision, target) {
    try {
        const data = await api(`/api/discovery/vehicles/${id}/duplicate`, {
            method: 'POST',
            body: JSON.stringify({ decision, duplicateOfId: target })
        });
        showToast(data.removed ? 'Duplicate absorbed into the original' : 'Marked as a different car');
        await loadDiscDuplicates();
        await loadDiscovery();
        if (discVehicle && discVehicle.vehicle.id === id && data.removed) closeDiscModal();
        else if (discVehicle && discVehicle.vehicle.id === id) await openDiscVehicle(id);
    } catch (err) {
        showToast(err.message, 'error');
    }
}

/* --- Runs and errors --------------------------------------------------- */

async function loadDiscRuns() {
    const box = $('#discRuns');
    if (!box) return;
    box.innerHTML = '<span class="settings-status">Loading…</span>';
    try {
        const data = await api('/api/discovery/runs?limit=50');
        const runs = data.runs || [];
        box.innerHTML = runs.length
            ? runs.map((r) => discRunRow(r, true)).join('')
            : '<span class="settings-status">No runs recorded yet.</span>';
    } catch (err) {
        box.innerHTML = `<span class="settings-status error">${escapeHtml(err.message)}</span>`;
    }
}

function discErrorCard(err) {
    return `<div class="disc-card">
        <div class="disc-card-head">
            <div class="disc-card-title"><i class="fas fa-triangle-exclamation" style="color:var(--color-danger)"></i><span>${escapeHtml(err.source_key)}</span><span class="disc-pill muted">${escapeHtml(err.stage || 'error')}</span></div>
            <span class="settings-status" style="margin:0;width:auto">${escapeHtml(err.created_at ? new Date(err.created_at).toLocaleString() : '')}</span>
        </div>
        <div class="disc-card-body">${escapeHtml(err.message || '')}</div>
        ${err.source_url ? `<div class="disc-access-note">${escapeHtml(err.source_url)}</div>` : ''}
    </div>`;
}

async function loadDiscErrors() {
    const box = $('#discErrors');
    if (!box) return;
    box.innerHTML = '<span class="settings-status">Loading…</span>';
    try {
        const data = await api('/api/discovery/errors');
        const errors = data.errors || [];
        discSetStatus($('#discErrorsStatus'), `${errors.length} recorded`);
        box.innerHTML = errors.length
            ? errors.map(discErrorCard).join('')
            : '<span class="settings-status">No errors recorded. That is the good outcome.</span>';
    } catch (err) {
        box.innerHTML = `<span class="settings-status error">${escapeHtml(err.message)}</span>`;
    }
}

function discClearErrors() {
    askConfirm('Clear the extraction error log? History of past failures is lost; runs themselves are kept.', async () => {
        try {
            const data = await api('/api/discovery/errors', { method: 'DELETE' });
            showToast(`Cleared ${data.cleared || 0} error(s)`);
            await loadDiscErrors();
        } catch (err) {
            showToast(err.message, 'error');
        }
    }, 'Clear error log');
}

/* --- CSV --------------------------------------------------------------- */

async function discExportCsv() {
    const status = $('#discExportStatusFilter')?.value || '';
    try {
        const res = await fetch(`/api/discovery/export.csv${status ? `?status=${encodeURIComponent(status)}` : ''}`, {
            credentials: 'include'
        });
        if (!res.ok) throw new Error('Export failed');
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `discovery-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    } catch (err) {
        showToast(err.message, 'error');
    }
}

function discReadCsvFile() {
    const file = $('#discCsvFile')?.files?.[0];
    if (!file) return;
    if ($('#discCsvFileName')) $('#discCsvFileName').textContent = file.name;
    const reader = new FileReader();
    reader.onload = () => {
        if ($('#discCsvText')) $('#discCsvText').value = String(reader.result || '');
    };
    reader.readAsText(file);
}

async function discImportCsv() {
    const el = $('#discCsvStatus');
    const csv = $('#discCsvText')?.value || '';
    if (!csv.trim()) {
        discSetStatus(el, 'Choose a file or paste CSV text first.', true);
        return;
    }
    const btn = $('#discCsvImportBtn');
    if (btn) btn.disabled = true;
    discSetStatus(el, 'Importing…');
    try {
        const data = await api('/api/discovery/import.csv', { method: 'POST', body: JSON.stringify({ csv }) });
        const detail = (data.errors || []).slice(0, 3).map((e) => `row ${e.row}: ${e.message}`).join('; ');
        discSetStatus(
            el,
            `Imported ${data.imported} draft(s); ${data.skippedIneligible} ineligible; ${data.invalid} invalid.${detail ? ' ' + detail : ''}`
        );
        if (data.acceptedColumns && $('#discCsvColumns')) {
            $('#discCsvColumns').textContent = data.acceptedColumns.join(', ');
        }
        await loadDiscovery();
    } catch (err) {
        discSetStatus(el, err.message, true);
    } finally {
        if (btn) btn.disabled = false;
    }
}

/* --- Review modal ------------------------------------------------------ */

function discFieldRow(field, label, value, type) {
    if (type === 'textarea') {
        return `<div style="grid-column:1/-1"><label for="disc-f-${field}">${escapeHtml(label)}</label><textarea id="disc-f-${field}" rows="2">${escapeHtml(value ?? '')}</textarea></div>`;
    }
    const step = type === 'number' ? ' step="any"' : '';
    return `<div><label for="disc-f-${field}">${escapeHtml(label)}</label><input id="disc-f-${field}" type="${type}"${step} value="${escapeHtml(value ?? '')}"></div>`;
}

function discCategoryOptions(selected) {
    const list = Array.isArray(categories) && categories.length
        ? categories
        : ['city', 'sedan', 'suv', 'pickup', 'hatchback', 'mpv'];
    // The empty value lets the server derive a category from the body style,
    // which is the honest default when the administrator has not chosen one.
    const auto = `<option value=""${selected ? '' : ' selected'}>Auto from body style</option>`;
    return auto + list
        .map((c) => `<option value="${escapeHtml(c)}"${c === selected ? ' selected' : ''}>${escapeHtml(c)}</option>`)
        .join('');
}

function renderDiscVehicle() {
    const body = $('#discModalBody');
    if (!body || !discVehicle) return;
    const v = discVehicle.vehicle;

    let html = '';

    // Summary
    const imgs = Array.isArray(v.images) ? v.images : [];
    html += `<div class="disc-section">
        <div class="disc-card-head">
            <div class="disc-card-title"><span>${escapeHtml(discTitle(v))}</span></div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
                ${discStatusPill(v.review_status)}
                ${discPowertrainPill(v.powertrain_type)}
                ${v.images_stored ? '<span class="disc-pill">Images stored</span>' : '<span class="disc-pill muted">Images: source links only</span>'}
            </div>
        </div>
        <div class="disc-card-body">
            Discovery #${v.id} · source: ${escapeHtml(v.source_name || '—')}${v.source_url ? ` · <a href="${escapeHtml(v.source_url)}" target="_blank" rel="noopener">open listing</a>` : ''}${v.external_id ? ` · external id ${escapeHtml(v.external_id)}` : ''}
        </div>
        ${imgs.length ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">${imgs.slice(0, 8).map((u) => `<img class="disc-thumb" src="${escapeHtml(u)}" alt="" loading="lazy" onerror="this.onerror=null;this.src='${NO_IMAGE}'">`).join('')}</div>` : '<div class="disc-card-body">No images recorded.</div>'}
    </div>`;

    // Duplicate review
    if (v.review_status === 'POSSIBLE_DUPLICATE' || v.duplicate_of_id) {
        const original = discVehicle.duplicateOf
            ? [discVehicle.duplicateOf.make, discVehicle.duplicateOf.model, discVehicle.duplicateOf.variant, discVehicle.duplicateOf.modelYear].filter(Boolean).join(' ')
            : null;
        html += `<div class="disc-section">
            <h4>Duplicate review</h4>
            <div class="disc-warning">
                This record may be the same physical car as discovery #${v.duplicate_of_id ?? '?'}${v.duplicate_score != null ? ` (match score ${escapeHtml(String(v.duplicate_score))})` : ''}.
                ${v.duplicate_decision ? ` Reviewer decision recorded: ${escapeHtml(v.duplicate_decision)}.` : ' Resolve it before approving.'}
            </div>
            ${original ? `<div class="disc-card-body">Possible original: ${escapeHtml(original)}${discVehicle.duplicateOf.sourceUrl ? ` · <a href="${escapeHtml(discVehicle.duplicateOf.sourceUrl)}" target="_blank" rel="noopener">source</a>` : ''}</div>` : ''}
            <div class="disc-card-actions">
                <button type="button" class="btn-ghost" data-disc-action="dup-distinct"><i class="fas fa-code-branch"></i> Different car</button>
                ${v.duplicate_of_id ? `<button type="button" class="btn-ghost" data-disc-action="dup-absorb"><i class="fas fa-object-group"></i> Same car — keep one</button>` : ''}
            </div>
        </div>`;
    }

    // Prices — three separate values, never interchanged
    html += `<div class="disc-section">
        <h4>Prices</h4>
        <div class="disc-prices">
            <div class="disc-price-box"><span>Source price</span><strong>${escapeHtml(discSourcePrice(v))}</strong></div>
            <div class="disc-price-box"><span>Reference range (advisory)</span><strong>${escapeHtml(discReferenceRange(v))}</strong></div>
            <div class="disc-price-box"><span>Retail price (RWF)</span><strong>${v.retail_price_rwf ? formatRWF(v.retail_price_rwf) : 'Not set'}</strong></div>
        </div>
        <div class="disc-inline-form" style="margin-top:12px">
            <input type="number" id="disc-retail" min="0" step="1000" placeholder="e.g. 32000000" value="${v.retail_price_rwf || ''}">
            <button type="button" class="btn-primary" data-disc-action="save-price"><i class="fas fa-tag"></i> Save retail price</button>
            <span class="settings-status" style="flex:1 1 240px">${v.retail_price_rwf ? 'Clear the field and save to return it to unpriced.' : 'Approval and publishing both require a retail price.'}</span>
        </div>
    </div>`;

    // Specifications
    html += `<div class="disc-section">
        <h4>Specifications</h4>
        <div class="disc-field-grid">
            ${DISC_EDIT_FIELDS.map(([field, label, type]) => discFieldRow(field, label, v[discColumn(field)], type === 'textarea' ? 'textarea' : type)).join('')}
        </div>
        <div class="disc-card-actions">
            <button type="button" class="btn-primary" data-disc-action="save-fields"><i class="fas fa-floppy-disk"></i> Save changes</button>
            <span class="settings-status" style="flex:1 1 240px">Clearing a field stores it as unknown — the site never invents a value.</span>
        </div>
    </div>`;

    // Source links
    const links = discVehicle.sourceLinks || [];
    html += `<div class="disc-section">
        <h4>Sources for this vehicle (${links.length})</h4>
        <div class="disc-links">
            ${links.length ? links.map((l) => `<div>${escapeHtml(l.source_key)} — <a href="${escapeHtml(l.source_url)}" target="_blank" rel="noopener">${escapeHtml(l.source_url)}</a>${l.source_price != null ? ` · ${escapeHtml(`${l.source_currency || ''} ${Number(l.source_price).toLocaleString('en-US')}`.trim())}` : ''}</div>`).join('') : '<span class="settings-status">No source links recorded.</span>'}
        </div>
    </div>`;

    // Decision
    html += `<div class="disc-section">
        <h4>Decision</h4>
        <div class="disc-inline-form">
            <button type="button" class="btn-primary" data-disc-action="approve"><i class="fas fa-check"></i> Approve</button>
            <select id="disc-publish-category">${discCategoryOptions(null)}</select>
            <button type="button" class="btn-primary" data-disc-action="publish"><i class="fas fa-rocket"></i> Publish to inventory</button>
            <button type="button" class="btn-ghost" data-disc-action="reject"><i class="fas fa-ban"></i> Reject</button>
            <button type="button" class="btn-danger" data-disc-action="delete"><i class="fas fa-trash"></i> Delete draft</button>
        </div>
        <div class="disc-card-body">Publishing copies this vehicle into the public inventory at its retail price and records where it came from. It is the only action that makes a discovery visible to customers.</div>
    </div>`;

    // Audit
    const decisions = discVehicle.decisions || [];
    html += `<div class="disc-section">
        <h4>Audit trail</h4>
        <div class="disc-audit">
            ${decisions.length
                ? decisions.map((d) => `<div><strong>${escapeHtml(d.action)}</strong> by ${escapeHtml(d.actor || 'admin')} · ${escapeHtml(d.created_at ? new Date(d.created_at).toLocaleString() : '')}${d.detail ? ` — ${escapeHtml(d.detail)}` : ''}</div>`).join('')
                : '<span class="settings-status">No decisions recorded yet.</span>'}
        </div>
    </div>`;

    body.innerHTML = html;
}

async function openDiscVehicle(id) {
    const modal = $('#discModal');
    if (!modal) return;
    $('#discModalTitle').textContent = `Discovery #${id}`;
    $('#discModalBody').innerHTML = '<span class="settings-status">Loading…</span>';
    modal.style.display = 'flex';
    try {
        discVehicle = await api(`/api/discovery/vehicles/${id}`);
        $('#discModalTitle').textContent = `Discovery #${id} — ${discTitle(discVehicle.vehicle)}`;
        renderDiscVehicle();
    } catch (err) {
        $('#discModalBody').innerHTML = `<span class="settings-status error">${escapeHtml(err.message)}</span>`;
    }
}

function closeDiscModal() {
    const modal = $('#discModal');
    if (modal) modal.style.display = 'none';
    discVehicle = null;
}

async function discSaveFields() {
    const id = discVehicle?.vehicle?.id;
    if (!id) return;
    const patch = {};
    for (const [field] of DISC_EDIT_FIELDS) {
        const el = document.getElementById(`disc-f-${field}`);
        if (el) patch[field] = el.value;
    }
    await api(`/api/discovery/vehicles/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

async function discSavePrice() {
    const id = discVehicle?.vehicle?.id;
    if (!id) return;
    const value = Number(document.getElementById('disc-retail')?.value || 0);
    await api(`/api/discovery/vehicles/${id}/price`, {
        method: 'POST',
        body: JSON.stringify({ retailPriceRwf: value })
    });
}

async function onDiscModalClick(e) {
    const btn = e.target.closest('[data-disc-action]');
    if (!btn) return;
    const id = discVehicle?.vehicle?.id;
    if (!id) return;
    const action = btn.dataset.discAction;

    const refresh = async () => {
        await loadDiscovery();
        await loadDiscDrafts();
    };

    try {
        if (action === 'save-fields') {
            await discSaveFields();
            showToast('Specifications saved');
            await openDiscVehicle(id);
            await refresh();
        } else if (action === 'save-price') {
            await discSavePrice();
            showToast('Retail price saved');
            await openDiscVehicle(id);
            await refresh();
        } else if (action === 'approve') {
            await api(`/api/discovery/vehicles/${id}/approve`, { method: 'POST' });
            showToast('Approved — ready to publish');
            await openDiscVehicle(id);
            await refresh();
        } else if (action === 'reject') {
            const reason = window.prompt('Reason for rejecting (optional):');
            if (reason === null) return;
            await api(`/api/discovery/vehicles/${id}/reject`, { method: 'POST', body: JSON.stringify({ reason }) });
            showToast('Rejected');
            await openDiscVehicle(id);
            await refresh();
        } else if (action === 'publish') {
            const category = document.getElementById('disc-publish-category')?.value || '';
            const data = await api(`/api/discovery/vehicles/${id}/publish`, { method: 'POST', body: JSON.stringify({ category }) });
            showToast(`Published as inventory item #${data.carId}`);
            await openDiscVehicle(id);
            await refresh();
        } else if (action === 'delete') {
            askConfirm('Delete this draft? Nothing published is affected.', async () => {
                try {
                    await api(`/api/discovery/vehicles/${id}`, { method: 'DELETE' });
                    showToast('Draft deleted');
                    closeDiscModal();
                    await refresh();
                } catch (err) {
                    showToast(err.message, 'error');
                }
            }, 'Delete draft');
        } else if (action === 'dup-distinct') {
            await api(`/api/discovery/vehicles/${id}/duplicate`, { method: 'POST', body: JSON.stringify({ decision: 'distinct' }) });
            showToast('Marked as a different car');
            await openDiscVehicle(id);
            await loadDiscDuplicates();
            await refresh();
        } else if (action === 'dup-absorb') {
            const target = discVehicle.vehicle.duplicate_of_id;
            askConfirm('Confirm this is the same physical car as the original? Its source links move to the original and this record is removed.', async () => {
                try {
                    await api(`/api/discovery/vehicles/${id}/duplicate`, {
                        method: 'POST',
                        body: JSON.stringify({ decision: 'duplicate', duplicateOfId: target })
                    });
                    showToast('Duplicate absorbed into the original');
                    closeDiscModal();
                    await loadDiscDuplicates();
                    await refresh();
                } catch (err) {
                    showToast(err.message, 'error');
                }
            }, 'Confirm duplicate');
        }
    } catch (err) {
        showToast(err.message, 'error');
    }
}

/* --- Search & Import --------------------------------------------------- */

let discSearchItems = [];

function discSearchModePill(mode) {
    if (mode === 'live') return '<span class="disc-pill ok">Live search</span>';
    if (mode === 'filter') return '<span class="disc-pill warn">Filtered pages</span>';
    return '<span class="disc-pill muted">Not searchable</span>';
}

function discSearchSourceLine(s) {
    const detail = s.searched
        ? s.mode === 'live'
            ? `Queried ${escapeHtml(s.pagesRead[0] || 'the source')}`
            : `Read ${s.pagesRead.length} page(s) and filtered them`
        : escapeHtml(s.skippedReason || 'Ready to search');
    const pages =
        s.searched && s.pagesRead.length
            ? `<div class="disc-access-note">${s.pagesRead.map((u) => escapeHtml(u)).join('<br>')}</div>`
            : '';
    const note = s.verificationNote ? `<div class="settings-status" style="margin-top:4px">${escapeHtml(s.verificationNote)}</div>` : '';
    return `<div class="disc-card" style="padding:10px 12px">
        <div class="disc-card-head" style="margin:0">
            <div class="disc-card-title"><i class="fas fa-plug"></i><span>${escapeHtml(s.sourceName)}</span>${discSearchModePill(s.mode)}</div>
            <span class="settings-status" style="margin:0;width:auto">${s.searched ? `${s.items} result(s)` : 'skipped'}</span>
        </div>
        <div class="settings-status" style="margin-top:6px">${detail}</div>
        ${note}
        ${pages}
    </div>`;
}

function discRenderSources(sources) {
    const searchable = sources.filter((s) => !s.skippedReason);
    const live = searchable.filter((s) => s.mode === 'live').length;
    const filtered = searchable.filter((s) => s.mode === 'filter').length;
    const skipped = sources.length - searchable.length;
    return `<div class="settings-status">${live} live · ${filtered} filtered pages · ${skipped} skipped (a source is only queried while it is enabled)</div>
        <div style="display:grid;gap:8px;margin-top:8px">${sources.map(discSearchSourceLine).join('')}</div>`;
}

async function loadDiscSearchSources() {
    const box = $('#discSearchSources');
    if (!box) return;
    box.innerHTML = '<span class="settings-status">Reading the source list…</span>';
    try {
        const data = await api('/api/discovery/search?meta=1');
        box.innerHTML = discRenderSources(data.sources || []);
    } catch (err) {
        box.innerHTML = `<span class="settings-status error">${escapeHtml(err.message)}</span>`;
    }
}

function discSearchItemTitle(item) {
    return item.title || [item.make, item.model, item.variant].filter(Boolean).join(' ') || 'Unknown vehicle';
}

function discSearchItemPrice(item) {
    if (item.sourcePrice == null) return '—';
    return `${item.sourceCurrency || ''} ${Number(item.sourcePrice).toLocaleString('en-US')}`.trim();
}

function discSearchResultCard(item, index) {
    return `<div class="disc-card">
        <div class="disc-card-head">
            <div class="disc-card-title">
                <input type="checkbox" data-disc-search-pick="${index}" ${item.alreadyImported ? 'disabled' : ''} title="Select this listing">
                <img class="disc-thumb" src="${escapeHtml(item.image || NO_IMAGE)}" alt="" loading="lazy" onerror="this.onerror=null;this.src='${NO_IMAGE}'">
                <span>${escapeHtml(discSearchItemTitle(item))}</span>
                ${item.modelYear ? `<span class="disc-pill muted">${escapeHtml(item.modelYear)}</span>` : ''}
                ${discSearchModePill(item.origin)}
            </div>
            ${item.alreadyImported ? '<span class="disc-pill ok">Already imported</span>' : ''}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">
            ${discPowertrainPill(item.powertrainType)}
            <span class="disc-pill muted">${escapeHtml(item.sourceName || item.sourceKey)}</span>
        </div>
        <div class="disc-meta">
            <div><span>Source price:</span> <strong>${escapeHtml(discSearchItemPrice(item))}</strong></div>
            <div><span>Year:</span> <strong>${item.modelYear != null ? escapeHtml(item.modelYear) : '—'}</strong></div>
            <div><span>Listing:</span> <strong><a href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener">open source</a></strong></div>
        </div>
    </div>`;
}

function discRenderSearchResults(data) {
    const box = $('#discSearchResults');
    if (!box) return;
    discSearchItems = data.items || [];
    if (!discSearchItems.length) {
        box.innerHTML = '<span class="settings-status">No listing matched. If a source was skipped, the reason is shown above.</span>';
        return;
    }
    box.innerHTML = discSearchItems.map(discSearchResultCard).join('');
}

async function discRunSearch() {
    const params = new URLSearchParams();
    const q = $('#discSearchQuery')?.value.trim();
    if (q) params.set('q', q);
    const make = $('#discSearchMake')?.value.trim();
    if (make) params.set('make', make);
    const model = $('#discSearchModel')?.value.trim();
    if (model) params.set('model', model);
    const yearFrom = $('#discSearchYearFrom')?.value;
    if (yearFrom) params.set('yearFrom', yearFrom);
    const yearTo = $('#discSearchYearTo')?.value;
    if (yearTo) params.set('yearTo', yearTo);
    if ($('#discSearchAllPowertrains')?.checked) params.set('allPowertrains', 'true');

    const btn = $('#discSearchBtn');
    if (btn) btn.disabled = true;
    discSetStatus($('#discSearchStatus'), 'Searching the enabled sources…');
    try {
        const data = await api(`/api/discovery/search?${params.toString()}`);
        discRenderSearchResults(data);
        if ($('#discSearchSources')) $('#discSearchSources').innerHTML = discRenderSources(data.sources || []);
        const counts = data.counts || {};
        discSetStatus(
            $('#discSearchStatus'),
            `${counts.items || 0} result(s): ${counts.live || 0} live, ${counts.filtered || 0} filtered; ${counts.skipped || 0} source(s) skipped.`
        );
        discUpdateImportButton();
    } catch (err) {
        discSetStatus($('#discSearchStatus'), err.message, true);
    } finally {
        if (btn) btn.disabled = false;
    }
}

function discSelectedSearchItems() {
    const picked = [];
    document.querySelectorAll('[data-disc-search-pick]').forEach((el) => {
        if (!el.checked) return;
        const item = discSearchItems[Number(el.dataset.discSearchPick)];
        if (item) picked.push({ sourceKey: item.sourceKey, sourceUrl: item.sourceUrl });
    });
    return picked;
}

function discUpdateImportButton() {
    const picked = discSelectedSearchItems();
    const btn = $('#discSearchImportBtn');
    if (btn) btn.disabled = picked.length === 0;
}

async function discImportSelected() {
    const items = discSelectedSearchItems();
    if (!items.length) return;
    const btn = $('#discSearchImportBtn');
    if (btn) btn.disabled = true;
    discSetStatus($('#discSearchImportStatus'), `Importing ${items.length} listing(s)…`);

    try {
        const data = await api('/api/discovery/search/import', {
            method: 'POST',
            body: JSON.stringify({ items })
        });
        const s = data.summary || {};
        // Re-run the search so freshly imported listings show as already imported.
        await discRunSearch();
        discSetStatus(
            $('#discSearchImportStatus'),
            `New ${s.imported || 0}, updated ${s.updated || 0}, duplicate ${s.duplicates || 0}, not EV ${s.ineligible || 0}, refused ${(s.refused || 0) + (s.blocked || 0)}, invalid ${s.invalid || 0}. They are drafts until you price and approve them.`
        );
        const problems = (s.ineligible || 0) + (s.refused || 0) + (s.blocked || 0) + (s.invalid || 0) + (s.errors || 0);
        showToast(`Imported ${s.imported || 0} draft(s)${problems ? ` · ${problems} not imported` : ''}`, problems ? 'error' : undefined);
        window.__loadDiscovery?.();
    } catch (err) {
        discSetStatus($('#discSearchImportStatus'), err.message, true);
    } finally {
        if (btn) btn.disabled = false;
        discUpdateImportButton();
    }
}

/* --- Tabs and init ----------------------------------------------------- */

function discSwitchTab(name) {
    discActiveTab = name;
    document.querySelectorAll('[data-disc-tab]').forEach((b) => {
        b.classList.toggle('active', b.dataset.discTab === name);
    });
    document.querySelectorAll('.disc-panel').forEach((p) => {
        p.hidden = p.id !== `disc-panel-${name}`;
    });

    const loaders = {
        overview: loadDiscovery,
        sources: loadDiscSources,
        drafts: loadDiscDrafts,
        search: loadDiscSearchSources,
        duplicates: loadDiscDuplicates,
        runs: loadDiscRuns,
        errors: loadDiscErrors,
        csv: () => {
            if ($('#discCsvColumns') && !$('#discCsvColumns').textContent.trim()) {
                $('#discCsvColumns').textContent = DISC_IMPORT_COLUMNS.join(', ');
            }
        }
    };
    (loaders[name] || (() => {}))();
}

function initDiscovery() {
    $('#discTabs')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-disc-tab]');
        if (btn) discSwitchTab(btn.dataset.discTab);
    });

    $('#discRunAllBtn')?.addEventListener('click', discRunAll);
    $('#discRefreshBtn')?.addEventListener('click', () => loadDiscovery());
    $('#discRefSaveBtn')?.addEventListener('click', discSaveReference);

    $('#discSources')?.addEventListener('click', onDiscSourceClick);
    $('#discSources')?.addEventListener('change', onDiscSourceChange);

    $('#discDrafts')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-disc-open]');
        if (btn) openDiscVehicle(Number(btn.dataset.discOpen));
    });
    $('#discDraftRefresh')?.addEventListener('click', loadDiscDrafts);
    $('#discDraftStatusFilter')?.addEventListener('change', loadDiscDrafts);
    let draftSearchTimer = null;
    $('#discDraftSearch')?.addEventListener('input', () => {
        clearTimeout(draftSearchTimer);
        draftSearchTimer = setTimeout(loadDiscDrafts, 300);
    });

    $('#discSearchBtn')?.addEventListener('click', discRunSearch);
    $('#discSearchReloadBtn')?.addEventListener('click', loadDiscSearchSources);
    $('#discSearchImportBtn')?.addEventListener('click', discImportSelected);
    $('#discSearchQuery')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') discRunSearch();
    });
    $('#discSearchResults')?.addEventListener('change', (e) => {
        if (e.target.matches('[data-disc-search-pick]')) discUpdateImportButton();
    });
    $('#discSearchSelectAll')?.addEventListener('change', () => {
        const on = $('#discSearchSelectAll').checked;
        document.querySelectorAll('[data-disc-search-pick]').forEach((el) => {
            if (!el.disabled) el.checked = on;
        });
        discUpdateImportButton();
    });

    $('#discDuplicates')?.addEventListener('click', (e) => {
        const open = e.target.closest('[data-disc-open]');
        if (open) return openDiscVehicle(Number(open.dataset.discOpen));
        const absorb = e.target.closest('[data-disc-dup-absorb]');
        if (absorb) return discResolveDuplicate(Number(absorb.dataset.discDupAbsorb), 'duplicate', Number(absorb.dataset.discDupTarget));
        const distinct = e.target.closest('[data-disc-dup-distinct]');
        if (distinct) return discResolveDuplicate(Number(distinct.dataset.discDupDistinct), 'distinct');
    });

    $('#discErrorsRefresh')?.addEventListener('click', loadDiscErrors);
    $('#discErrorsClear')?.addEventListener('click', discClearErrors);

    $('#discExportBtn')?.addEventListener('click', discExportCsv);
    $('#discCsvFileBtn')?.addEventListener('click', () => $('#discCsvFile')?.click());
    $('#discCsvFile')?.addEventListener('change', discReadCsvFile);
    $('#discCsvImportBtn')?.addEventListener('click', discImportCsv);

    $('#discModalClose')?.addEventListener('click', closeDiscModal);
    $('#discModalCancel')?.addEventListener('click', closeDiscModal);
    $('#discModal')?.addEventListener('click', (e) => {
        if (e.target.id === 'discModal') closeDiscModal();
    });
    $('#discModalBody')?.addEventListener('click', onDiscModalClick);
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && $('#discModal')?.style.display === 'flex') closeDiscModal();
    });

    window.__loadDiscovery = loadDiscovery;
}

/* ======================================================================
 * App shell: one view per section, driven by the URL hash so every section
 * has its own route and can be deep-linked. Markup for each view lives in
 * index.html; this only shows one at a time and runs its loader.
 * ==================================================================== */
const VIEWS = {
    dashboard: { title: 'Dashboard', subtitle: 'Business overview', load: () => loadDashboard() },
    inventory: { title: 'Vehicle Inventory', subtitle: 'Every vehicle in stock', load: () => loadCars() },
    leads: { title: 'Customers & Leads', subtitle: 'Saved by the AI assistant', load: () => { if (window.__loadLeads) window.__loadLeads(); } },
    testdrives: { title: 'Test Drives', subtitle: 'Filtered view of customer leads', load: () => loadTestDrives() },
    charging: { title: 'EV Charging Stations', subtitle: 'Source status and sync health', load: () => { if (window.__loadCharging) window.__loadCharging(); } },
    catalogue: { title: 'EV Catalogue & Imports', subtitle: 'Discover and import EV drafts', load: () => { if (window.__loadDiscovery) window.__loadDiscovery(); } },
    ai: { title: 'AI Tools', subtitle: 'Scrape and enrich inventory', load: () => {} },
    reports: { title: 'Reports & Analytics', subtitle: 'Computed from live records', load: () => loadReports() },
    settings: { title: 'Website Settings', subtitle: 'Your public site', load: () => { loadSettings(); loadCategories(); } },
    system: { title: 'System Settings', subtitle: 'Integrations and health', load: () => loadSystem() },
};

let currentView = null;

function viewFromHash() {
    const m = String(window.location.hash || '').match(/^#\/([a-z-]+)/i);
    const name = m ? m[1].toLowerCase() : 'dashboard';
    return VIEWS[name] ? name : 'dashboard';
}

function switchView(name, options = {}) {
    if (!VIEWS[name]) name = 'dashboard';
    if (currentView === name && !options.force) return;
    currentView = name;

    document.querySelectorAll('.view').forEach((v) => { v.hidden = v.id !== `view-${name}`; });
    document.querySelectorAll('.nav-item[data-view]').forEach((a) => {
        a.classList.toggle('active', a.dataset.view === name);
    });

    const meta = VIEWS[name];
    if ($('#pageTitle')) $('#pageTitle').textContent = meta.title;
    if ($('#pageSubtitle')) $('#pageSubtitle').textContent = meta.subtitle || '';
    document.title = `${meta.title} · DERRICK Motors Admin`;
    closeNav();
    try { meta.load(); } catch (err) { /* a view loader must never blank the shell */ }
}

function closeNav() {
    const app = $('#dashboard');
    if (app) app.classList.remove('nav-open');
}

function initRouter() {
    window.addEventListener('hashchange', () => switchView(viewFromHash()));
    $('#sidebarToggle')?.addEventListener('click', () => {
        const app = $('#dashboard');
        if (!app) return;
        if (window.matchMedia('(max-width: 900px)').matches) app.classList.toggle('nav-open');
        else app.classList.toggle('sidebar-collapsed');
    });
    $('#appScrim')?.addEventListener('click', closeNav);
}

/* ===== Shared render helpers ===== */
function metricCard(c) {
    return `<div class="metric${c.empty ? ' is-empty' : ''}">
        <div class="metric-top">
            <span class="metric-label">${escapeHtml(c.label)}</span>
            <span class="metric-icon"><i class="fas ${c.icon || 'fa-chart-simple'}"></i></span>
        </div>
        <span class="metric-value">${escapeHtml(String(c.value))}</span>
        <span class="metric-sub${c.error ? ' error' : ''}">${escapeHtml(c.sub || '')}</span>
    </div>`;
}
function metricSkeleton() {
    return '<div class="metric skeleton"><div class="skeleton-bar w80"></div><div class="skeleton-bar w60"></div><div class="skeleton-bar w40"></div></div>';
}
function carRowHtml(car) {
    const thumb = car.image
        ? `<img class="car-thumb" src="${escapeHtml(car.image)}" alt="">`
        : '<div class="car-thumb placeholder"><i class="fas fa-car"></i></div>';
    const status = car.status || 'available';
    return `<div class="list-row">
        ${thumb}
        <div class="row-main">
            <div class="row-title">${escapeHtml(car.name)} <span class="status-pill status-${escapeHtml(status)}">${escapeHtml(status)}</span></div>
            <div class="row-meta">${escapeHtml(car.category || 'Uncategorised')} · ${escapeHtml(car.location || 'No location set')}</div>
        </div>
        <div class="row-time price-cell">${formatRWF(car.price)}</div>
    </div>`;
}
function leadCardHtml(l) {
    return `<div class="lead-card">
        <div class="lead-head">
            <span class="lead-name">${escapeHtml(l.name || 'Customer')}</span>
            <span class="lead-time">${l.at ? escapeHtml(new Date(l.at).toLocaleString()) : ''}</span>
        </div>
        <div class="lead-line"><i class="fas fa-phone"></i> ${escapeHtml(l.phone || 'Not provided')}</div>
        <div class="lead-line"><i class="fas fa-car"></i> ${escapeHtml(l.interest || 'General interest')}</div>
    </div>`;
}
function integrationRow(name, iconClass, state, detail) {
    const pill = state === true ? '<span class="disc-pill ok">Connected</span>'
        : state === false ? '<span class="disc-pill muted">Not configured</span>'
            : state === 'off' ? '<span class="disc-pill warn">Disabled</span>'
                : '<span class="disc-pill warn">Unknown</span>';
    return `<div class="list-row">
        <span class="row-icon"><i class="${iconClass}"></i></span>
        <div class="row-main">
            <div class="row-title">${escapeHtml(name)}</div>
            <div class="row-meta">${escapeHtml(detail)}</div>
        </div>
        ${pill}
    </div>`;
}

/* ===== Dashboard (all figures from live endpoints) ===== */
async function loadDashboard() {
    const grid = $('#dashMetrics');
    if (!grid) return;
    grid.innerHTML = metricSkeleton().repeat(4);
    if ($('#dashRecentInventory')) $('#dashRecentInventory').innerHTML = '<span class="settings-status">Loading…</span>';
    if ($('#dashRecentLeads')) $('#dashRecentLeads').innerHTML = '<span class="settings-status">Loading…</span>';
    if ($('#dashIntegrations')) $('#dashIntegrations').innerHTML = '<span class="settings-status">Loading…</span>';

    // Numbers first: the charging probe can be slow, it must never delay these.
    const [carsR, leadsR] = await Promise.allSettled([api('/api/cars'), api('/api/leads')]);
    const carList = carsR.status === 'fulfilled' ? (carsR.value.cars || []) : null;
    const leadList = leadsR.status === 'fulfilled' ? (leadsR.value.leads || []) : null;

    const cards = [];
    if (carList) {
        const byStatus = (s) => carList.filter((c) => (c.status || 'available') === s).length;
        const value = carList.reduce((sum, c) => sum + Number(c.price || 0), 0);
        cards.push({ label: 'Vehicles in stock', value: carList.length, sub: `${carList.filter((c) => c.featured).length} featured`, icon: 'fa-car-side' });
        cards.push({ label: 'Available', value: byStatus('available'), sub: 'Ready to sell', icon: 'fa-circle-check' });
        cards.push({ label: 'Reserved', value: byStatus('reserved'), sub: 'Held for a customer', icon: 'fa-clock' });
        cards.push({ label: 'Sold', value: byStatus('sold'), sub: 'Completed sales', icon: 'fa-handshake' });
        cards.push({ label: 'Inventory value', value: formatRWF(value), sub: 'Sum of listed prices', icon: 'fa-coins' });
    } else {
        cards.push({ label: 'Inventory', value: '—', sub: errorText(carsR), icon: 'fa-triangle-exclamation', empty: true, error: true });
    }
    if (leadList) {
        const week = Date.now() - 7 * 24 * 60 * 60 * 1000;
        const recent = leadList.filter((l) => l.at && new Date(l.at).getTime() >= week).length;
        cards.push({ label: 'Leads saved', value: leadList.length, sub: `${recent} in the last 7 days`, icon: 'fa-users' });
    } else {
        cards.push({ label: 'Leads saved', value: '—', sub: errorText(leadsR), icon: 'fa-triangle-exclamation', empty: true, error: true });
    }
    grid.innerHTML = cards.map(metricCard).join('');

    // Recent inventory
    const inv = $('#dashRecentInventory');
    if (inv) {
        if (!carList) {
            inv.innerHTML = `<span class="settings-status error">${escapeHtml(errorText(carsR))}</span>`;
        } else {
            const recent = carList.slice().sort((a, b) => Number(b.id || 0) - Number(a.id || 0)).slice(0, 5);
            inv.innerHTML = recent.length
                ? recent.map(carRowHtml).join('')
                : '<span class="settings-status">No vehicles yet. Add your first from Vehicle Inventory.</span>';
        }
    }

    // Recent leads
    const leadsBox = $('#dashRecentLeads');
    if (leadsBox) {
        if (!leadList) {
            leadsBox.innerHTML = `<span class="settings-status error">${escapeHtml(errorText(leadsR))}</span>`;
        } else {
            const recent = leadList.slice().reverse().slice(0, 5);
            leadsBox.innerHTML = recent.length
                ? recent.map(leadCardHtml).join('')
                : '<span class="settings-status">No customer leads yet.</span>';
        }
    }

    // Integrations render after the numbers, so a slow probe never blocks them.
    loadDashboardIntegrations();
}

async function loadDashboardIntegrations() {
    const integ = $('#dashIntegrations');
    if (!integ) return;
    const [chargeR, discR, waR] = await Promise.allSettled([
        api('/api/charging/health'),
        api('/api/discovery/overview'),
        api('/api/whatsapp/status'),
    ]);
    const rows = [];
    if (waR.status === 'fulfilled') {
        const configured = !!waR.value.configured;
        rows.push(integrationRow('WhatsApp assistant', 'fab fa-whatsapp', configured,
            configured ? 'Credentials present on the server.' : 'Not configured — add WhatsApp credentials to enable.'));
    } else {
        rows.push(integrationRow('WhatsApp assistant', 'fab fa-whatsapp', null, 'Status unavailable.'));
    }
    if (chargeR.status === 'fulfilled') {
        const d = chargeR.value;
        const providers = d.providers || [];
        const configured = providers.filter((p) => p.configured).length;
        rows.push(integrationRow('EV charging sources', 'fas fa-bolt', configured > 0,
            `${configured} of ${providers.length} sources have credentials · ${d.totalStations || 0} stations published.`));
    } else {
        rows.push(integrationRow('EV charging sources', 'fas fa-bolt', null, 'Status unavailable.'));
    }
    if (discR.status === 'fulfilled') {
        const d = discR.value;
        const sources = d.sources || [];
        const enabled = sources.filter((s) => s.enabled).length;
        rows.push(integrationRow('Catalogue discovery', 'fas fa-globe', sources.length ? (enabled > 0 ? true : 'off') : null,
            `${enabled} of ${sources.length} sources enabled for import.`));
    } else {
        rows.push(integrationRow('Catalogue discovery', 'fas fa-globe', null, 'Status unavailable.'));
    }
    integ.innerHTML = rows.join('');
}
function errorText(result) {
    return `Unavailable: ${(result && result.reason && result.reason.message) || 'request failed'}`;
}

/* ===== Test drives — a filtered view of leads, never a booking ===== */
async function loadTestDrives() {
    const el = $('#testDriveList');
    const count = $('#testDriveCount');
    if (!el) return;
    el.innerHTML = '<span class="settings-status">Loading…</span>';
    try {
        const data = await api('/api/leads');
        const leads = data.leads || [];
        const matches = leads.filter((l) => /test[\s-]?drive|testdrive|kugerageza|gerageza/i.test(String(l.interest || '')));
        if (count) count.textContent = matches.length ? `${matches.length} lead${matches.length === 1 ? '' : 's'}` : '';
        el.innerHTML = matches.length
            ? matches.slice().reverse().map(leadCardHtml).join('')
            : '<span class="settings-status">No lead currently mentions a test drive. This list only shows leads whose recorded interest says so.</span>';
    } catch (err) {
        el.innerHTML = `<span class="settings-status error">${escapeHtml(err.message)}</span>`;
    }
}

/* ===== Reports & analytics — computed from live records only ===== */
async function loadReports() {
    const grid = $('#reportMetrics');
    if (grid) grid.innerHTML = metricSkeleton().repeat(4);

    const results = await Promise.allSettled([api('/api/cars'), api('/api/leads')]);
    const carsR = results[0];
    const leadsR = results[1];
    const carList = carsR.status === 'fulfilled' ? (carsR.value.cars || []) : null;
    const leadList = leadsR.status === 'fulfilled' ? (leadsR.value.leads || []) : null;

    if (grid) {
        if (!carList) {
            grid.innerHTML = metricCard({ label: 'Inventory', value: '—', sub: errorText(carsR), icon: 'fa-triangle-exclamation', empty: true, error: true });
        } else {
            const value = carList.reduce((s, c) => s + Number(c.price || 0), 0);
            const avg = carList.length ? Math.round(value / carList.length) : 0;
            const withRange = carList.filter((c) => c.range).length;
            grid.innerHTML = [
                { label: 'Vehicles', value: carList.length, sub: 'In inventory', icon: 'fa-car-side' },
                { label: 'Inventory value', value: formatRWF(value), sub: 'Sum of listed prices', icon: 'fa-coins' },
                { label: 'Average price', value: formatRWF(avg), sub: 'Across all vehicles', icon: 'fa-scale-balanced' },
                { label: 'Leads saved', value: leadList ? leadList.length : '—', sub: leadList ? 'All time' : 'Unavailable', icon: 'fa-users', empty: !leadList, error: !leadList },
                { label: 'With range data', value: withRange, sub: `${carList.length - withRange} missing`, icon: 'fa-battery-three-quarters' },
            ].map(metricCard).join('');
        }
    }

    const countBy = (list, key) => list.reduce((m, item) => {
        const k = String(item[key] || 'Unspecified');
        m[k] = (m[k] || 0) + 1;
        return m;
    }, {});
    const barList = (counts, emptyText) => {
        const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
        if (!entries.length) return `<span class="settings-status">${emptyText}</span>`;
        const max = Math.max(...entries.map((e) => e[1]));
        return entries.map(([label, n]) => `<div class="disc-section">
            <div class="list-row" style="display:block">
                <div class="row-title">${escapeHtml(label)} <span class="row-time">${n}</span></div>
                <div class="bar-track"><div class="bar-fill" style="width:${Math.round((n / max) * 100)}%"></div></div>
            </div>`).join('');
    };

    if (carList) {
        if ($('#reportCategories')) $('#reportCategories').innerHTML = barList(countBy(carList, 'category'), 'No vehicles yet.');
        // Only count a make when a vehicle actually records one, so a stock with
        // no brand set reads as a prompt rather than a wall of "Unspecified".
        const brandCounts = carList.reduce((m, c) => {
            const b = String(c.brand || '').trim();
            if (b) m[b] = (m[b] || 0) + 1;
            return m;
        }, {});
        if ($('#reportBrands')) $('#reportBrands').innerHTML = barList(brandCounts, 'No make recorded on any vehicle yet — add a brand when editing a vehicle.');
    } else {
        if ($('#reportCategories')) $('#reportCategories').innerHTML = `<span class="settings-status error">${escapeHtml(errorText(carsR))}</span>`;
        if ($('#reportBrands')) $('#reportBrands').innerHTML = `<span class="settings-status error">${escapeHtml(errorText(carsR))}</span>`;
    }

    const leadsBox = $('#reportLeads');
    if (leadsBox) {
        if (!leadList) {
            leadsBox.innerHTML = `<span class="settings-status error">${escapeHtml(errorText(leadsR))}</span>`;
        } else if (!leadList.length) {
            leadsBox.innerHTML = '<span class="settings-status">No leads recorded yet.</span>';
        } else {
            const week = Date.now() - 7 * 24 * 60 * 60 * 1000;
            const recent = leadList.filter((l) => l.at && new Date(l.at).getTime() >= week).length;
            const testDrive = leadList.filter((l) => /test[\s-]?drive|kugerageza|gerageza/i.test(String(l.interest || ''))).length;
            leadsBox.innerHTML = [
                { label: 'Total leads', value: leadList.length, sub: 'All time', icon: 'fa-users' },
                { label: 'Last 7 days', value: recent, sub: 'New enquiries', icon: 'fa-calendar-week' },
                { label: 'Mention test drive', value: testDrive, sub: 'Interest text only, not bookings', icon: 'fa-car' },
            ].map(metricCard).join('');
        }
    }
}

/* ===== System settings & integrations ===== */
async function loadSystem() {
    const statusEl = $('#systemStatus');
    const integEl = $('#systemIntegrations');
    const advEl = $('#systemAdvanced');
    if (statusEl) statusEl.innerHTML = '<span class="settings-status">Loading…</span>';
    if (integEl) integEl.innerHTML = '<span class="settings-status">Loading…</span>';
    if (advEl) advEl.innerHTML = '<span class="settings-status">Loading…</span>';

    // Health and environment details answer quickly; render them first.
    const [healthR] = await Promise.allSettled([api('/api/health')]);

    if (statusEl) {
        if (healthR.status === 'fulfilled') {
            const h = healthR.value;
            const ok = String(h.status || '').toLowerCase() === 'ok';
            statusEl.innerHTML = `<div class="list-row">
                <span class="row-icon"><i class="fas fa-heart-pulse"></i></span>
                <div class="row-main">
                    <div class="row-title">API ${escapeHtml(String(h.status || 'unknown'))}</div>
                    <div class="row-meta">${escapeHtml(h.service || 'Service')} · ${escapeHtml(h.time || h.timestamp || '')}</div>
                </div>
                ${ok ? '<span class="disc-pill ok">Reachable</span>' : '<span class="disc-pill warn">Check</span>'}
            </div>`;
        } else {
            statusEl.innerHTML = `<span class="settings-status error">${escapeHtml(errorText(healthR))}</span>`;
        }
    }

    // Integrations next: the charging probe can take a few seconds, so it never
    // holds back the health panel above.
    if (integEl) {
        const [waR, chargeR, discR] = await Promise.allSettled([
            api('/api/whatsapp/status'),
            api('/api/charging/health'),
            api('/api/discovery/overview'),
        ]);
        const rows = [];
        if (waR.status === 'fulfilled') {
            const configured = !!waR.value.configured;
            rows.push(integrationRow('WhatsApp assistant', 'fab fa-whatsapp', configured,
                configured ? 'Credentials present on the server.' : 'Not configured — add WhatsApp credentials to enable.'));
        } else {
            rows.push(integrationRow('WhatsApp assistant', 'fab fa-whatsapp', null, 'Status unavailable.'));
        }
        if (chargeR.status === 'fulfilled') {
            (chargeR.value.providers || []).forEach((p) => {
                const configured = !!p.configured;
                const detail = configured
                    ? `${p.stationsImported || 0} stations owned · last success: ${p.lastSuccessAt ? new Date(p.lastSuccessAt).toLocaleString() : 'never'}`
                    : 'No credentials on the server — skipped.';
                rows.push(integrationRow(String(p.displayName || p.providerKey), 'fas fa-bolt', configured, detail));
            });
            if (!(chargeR.value.providers || []).length) {
                rows.push(integrationRow('EV charging sources', 'fas fa-bolt', null, 'No charging sources registered.'));
            }
        } else {
            rows.push(integrationRow('EV charging sources', 'fas fa-bolt', null, errorText(chargeR)));
        }
        if (discR.status === 'fulfilled') {
            const d = discR.value;
            const sources = d.sources || [];
            const enabled = sources.filter((s) => s.enabled).length;
            rows.push(integrationRow('Catalogue discovery', 'fas fa-globe', sources.length ? (enabled > 0 ? true : 'off') : null,
                `${enabled} of ${sources.length} sources enabled. Imported vehicles stay drafts until priced and approved.`));
        } else {
            rows.push(integrationRow('Catalogue discovery', 'fas fa-globe', null, 'Status unavailable.'));
        }
        integEl.innerHTML = rows.join('');
    }

    if (advEl) {
        const rows = [];
        if (healthR.status === 'fulfilled') {
            const h = healthR.value;
            if (h.db) rows.push(['Data store', String(h.db)]);
            if (h.storage) rows.push(['Media storage', String(h.storage)]);
            if (h.runtime) rows.push(['Runtime', String(h.runtime)]);
            if (h.commit) rows.push(['Build', String(h.commit)]);
            if (h.env && typeof h.env === 'object') {
                Object.entries(h.env).forEach(([k, v]) => rows.push([k, v ? 'configured' : 'not set']));
            }
        } else {
            rows.push(['Health', errorText(healthR)]);
        }
        advEl.innerHTML = rows.length
            ? rows.map(([k, v]) => `<div class="list-row"><div class="row-main"><div class="row-title">${escapeHtml(k)}</div></div><span class="disc-pill muted">${escapeHtml(String(v))}</span></div>`).join('')
            : '<span class="settings-status">Nothing to show.</span>';
    }
}

/* ===== Init ===== */
function initDashboardActions() {
    $('#dashLeadsBtn')?.addEventListener('click', () => { window.location.hash = '#/leads'; });
    $('#dashAddCarBtn')?.addEventListener('click', () => openModal());
    $('#testDriveRefresh')?.addEventListener('click', loadTestDrives);
    $('#systemRefresh')?.addEventListener('click', loadSystem);
    $('#discRefToggle')?.addEventListener('click', () => {
        const panel = $('#discRefPanel');
        if (panel) panel.hidden = !panel.hidden;
    });
}

function initInventoryControls() {
    const search = $('#invSearch');
    let timer = null;
    search?.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => { invQuery.search = search.value; invPage = 1; renderInventory(); }, 200);
    });
    $('#invStatusFilter')?.addEventListener('change', (e) => { invQuery.status = e.target.value; invPage = 1; renderInventory(); });
    $('#invCategoryFilter')?.addEventListener('change', (e) => { invQuery.category = e.target.value; invPage = 1; renderInventory(); });
    $('#invSort')?.addEventListener('change', (e) => { invQuery.sort = e.target.value; invPage = 1; renderInventory(); });

    const reset = () => {
        invQuery = {};
        invPage = 1;
        if (search) search.value = '';
        const sf = $('#invStatusFilter'); if (sf) sf.value = '';
        const cf = $('#invCategoryFilter'); if (cf) cf.value = '';
        const sortSel = $('#invSort'); if (sortSel) sortSel.value = 'recent';
        renderInventory();
    };
    $('#invClearFilters')?.addEventListener('click', reset);
    $('#invNoResultsReset')?.addEventListener('click', reset);
    $('#invPrev')?.addEventListener('click', () => { if (invPage > 1) { invPage -= 1; renderInventory(); } });
    $('#invNext')?.addEventListener('click', () => { invPage += 1; renderInventory(); });
}

document.addEventListener('DOMContentLoaded', () => {
    initLogin();
    initLogout();
    initModal();
    initSettings();
    initCategories();
    initConfirmModal();
    initAiTools();
    initCharging();
    initDiscovery();
    initInventoryControls();
    initDashboardActions();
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