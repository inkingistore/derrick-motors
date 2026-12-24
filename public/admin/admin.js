/* ========================================
   DERRICK Motors Admin Panel
   ======================================== */

const $ = (sel) => document.querySelector(sel);

let cars = [];
let currentSession = { isAdmin: false, employee: null, permissions: [], roleMeta: null };

/* ===== Appearance ===== */
const THEME_KEY = 'dm-admin-theme';
const THEME_CHOICES = ['light', 'dark', 'system'];
const THEME_COLORS = { dark: '#111820', light: '#F4F6F8' };
let themePreference = readThemePreference();

function normalizeThemePreference(value) {
    const candidate = String(value || '').toLowerCase();
    return THEME_CHOICES.includes(candidate) ? candidate : null;
}

function readThemePreference() {
    try {
        return normalizeThemePreference(localStorage.getItem(THEME_KEY)) || 'system';
    } catch (error) {
        return 'system';
    }
}

function effectiveTheme(preference) {
    if (preference !== 'system') return preference;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function themeLabel(preference) {
    return preference === 'light' ? 'Light' : preference === 'dark' ? 'Dark' : 'System';
}

function themeIcon(preference) {
    return preference === 'light' ? 'fa-sun' : preference === 'dark' ? 'fa-moon' : 'fa-circle-half-stroke';
}

function applyThemePreference(preference, options = {}) {
    const next = normalizeThemePreference(preference) || 'system';
    const resolved = effectiveTheme(next);
    themePreference = next;

    const root = document.documentElement;
    root.setAttribute('data-theme', resolved);
    root.setAttribute('data-theme-preference', next);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', THEME_COLORS[resolved] || THEME_COLORS.dark);

    if (options.persist !== false) {
        try { localStorage.setItem(THEME_KEY, next); } catch (error) { /* preference still applies for this page */ }
    }
    renderThemeControls();
}

function renderThemeControls() {
    const label = themeLabel(themePreference);
    const button = $('#themeBtn');
    if (button) {
        button.setAttribute('aria-label', `Appearance: ${label.toLowerCase()} theme`);
        button.title = themePreference === 'system' ? `Appearance: System (${effectiveTheme('system')} now)` : `Appearance: ${label}`;
    }
    const icon = $('#themeIcon');
    if (icon) icon.className = `fas ${themeIcon(themePreference)}`;
    const current = $('#themeLabel');
    if (current) current.textContent = label;

    document.querySelectorAll('[data-theme-choice]').forEach((choice) => {
        choice.setAttribute('aria-checked', choice.dataset.themeChoice === themePreference ? 'true' : 'false');
    });
}

function setThemeStatus(message, type = '') {
    const status = $('#themePreferenceStatus');
    if (!status) return;
    status.textContent = message;
    status.className = `settings-status theme-preference-status${type ? ` ${type}` : ''}`;
}

function closeThemeMenu() {
    const menu = $('#themeMenu');
    const button = $('#themeBtn');
    if (menu) menu.classList.remove('open');
    if (button) button.setAttribute('aria-expanded', 'false');
}

function syncThemeFromSession(theme) {
    const preference = normalizeThemePreference(theme);
    if (!preference) return;
    applyThemePreference(preference, { persist: true });
    setThemeStatus(preference === 'system'
        ? 'Following your device setting.'
        : `${themeLabel(preference)} theme saved to your account.`);
}

async function saveThemePreference(preference) {
    return api('/api/admin/preferences', {
        method: 'PUT',
        body: JSON.stringify({ theme: preference }),
    });
}

function initThemeControls() {
    const button = $('#themeBtn');
    const menu = $('#themeMenu');
    button?.addEventListener('click', (event) => {
        event.stopPropagation();
        const open = menu?.classList.toggle('open');
        button.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) menu?.querySelector('[data-theme-choice][aria-checked="true"]')?.focus();
    });

    document.querySelectorAll('[data-theme-choice]').forEach((choice) => {
        choice.addEventListener('click', async () => {
            const preference = normalizeThemePreference(choice.dataset.themeChoice) || 'system';
            applyThemePreference(preference, { persist: true });
            closeThemeMenu();
            setThemeStatus('Saving to your account…');
            try {
                await saveThemePreference(preference);
                setThemeStatus(preference === 'system'
                    ? 'Saved. This account now follows your device setting.'
                    : `Saved. This account uses the ${themeLabel(preference).toLowerCase()} theme.`);
            } catch (error) {
                setThemeStatus('Saved on this device only. Account sync failed — try again.', 'error');
            }
        });
    });

    document.addEventListener('click', (event) => {
        if (!menu || !menu.classList.contains('open')) return;
        if (event.target === button || button?.contains(event.target)) return;
        if (!menu.contains(event.target)) closeThemeMenu();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && menu?.classList.contains('open')) {
            closeThemeMenu();
            button?.focus();
        }
    });
    menu?.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        const choices = [...menu.querySelectorAll('[data-theme-choice]')];
        const index = choices.indexOf(document.activeElement);
        if (index < 0) return;
        event.preventDefault();
        const next = event.key === 'ArrowDown'
            ? (index + 1) % choices.length
            : (index - 1 + choices.length) % choices.length;
        choices[next].focus();
    });

    if (window.matchMedia) {
        const media = window.matchMedia('(prefers-color-scheme: dark)');
        const onSchemeChange = () => {
            if (themePreference === 'system') applyThemePreference('system', { persist: false });
        };
        if (media.addEventListener) media.addEventListener('change', onSchemeChange);
        else if (media.addListener) media.addListener(onSchemeChange);
    }

    applyThemePreference(themePreference, { persist: false });
}

// Neutral placeholder for records that have no vehicle image (never an actual car).
const NO_IMAGE = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%221200%22 height=%22750%22%3E%3Crect width=%221200%22 height=%22750%22 fill=%22%23141418%22/%3E%3Ctext x=%2250%25%22 y=%2250%25%22 fill=%22%239a9aa4%22 font-size=%2248%22 font-family=%22Arial,sans-serif%22 font-weight=%22bold%22 text-anchor=%22middle%22 dy=%22.3em%22%3ENta shusho%3C/text%3E%3C/svg%3E';
const NO_IMAGE_SMALL = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2296%22 height=%2296%22%3E%3Crect width=%2296%22 height=%2296%22 fill=%22%23141418%22/%3E%3Ctext x=%2250%25%22 y=%2250%25%22 fill=%22%239a9aa4%22 font-size=%2212%22 text-anchor=%22middle%22 dy=%22.3em%22%3ENo image%3C/text%3E%3C/svg%3E';

// Image fallback. Inline onerror attributes are blocked by the admin CSP
// (script-src-attr 'none'), so <img data-fallback="..."> is handled here:
// noimg = large placeholder, thumb = small placeholder, hide = hide the image,
// car-icon = replace the image with a car-icon tile.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!img || img.tagName !== 'IMG' || !img.dataset.fallback || img.dataset.fallbackDone) return;
  img.dataset.fallbackDone = '1';
  switch (img.dataset.fallback) {
    case 'noimg': img.src = NO_IMAGE; break;
    case 'thumb': img.src = NO_IMAGE_SMALL; break;
    case 'hide': img.style.display = 'none'; break;
    case 'car-icon': img.outerHTML = '<div class="car-thumb placeholder"><i class="fas fa-car"></i></div>'; break;
  }
}, true);

/* ===== Helpers ===== */
function whatsAppTimeoutMs(url, method = 'GET') {
    if (!url.startsWith('/api/whatsapp/')) return 0;
    const m = String(method || 'GET').toUpperCase();
    const path = url.split('?')[0];

    // Meta-bound / potentially slow external operations keep explicit generous budgets.
    if (path === '/api/whatsapp/templates/sync') return 60000;
    if (path.endsWith('/send-template') || path.endsWith('/send-media') || /\/conversations\/\d+\/messages$/.test(path)) return 45000;
    if (/^\/api\/whatsapp\/numbers\/[^/]+\/(verify|register|connect|subscribe|sync-profile|token|use-env-waba|sync-waba)$/.test(path)) return 45000;
    if (/^\/api\/whatsapp\/numbers\/[^/]+\/embedded-signup\/complete$/.test(path)) return 60000;

    // DB-backed reads can be slow on cold starts; keep bounded but above observed latency.
    if (m === 'GET') return 45000;

    // Mutations (labels/notes/transfers/settings) are DB-bound but should still be bounded.
    return 30000;
}

function annotateApiError(err, fallbackCategory = 'api_error') {
    if (!err || typeof err !== 'object') return err;
    if (!err.category) {
        if (err.code === 'request_timeout') err.category = 'timeout';
        else if (err.name === 'AbortError') err.category = 'aborted';
        else if (typeof err.status === 'number' && err.status >= 500) err.category = 'server_error';
        else if (typeof err.status === 'number' && err.status >= 400) err.category = 'request_error';
        else err.category = fallbackCategory;
    }
    return err;
}

async function api(url, options = {}) {
    // WhatsApp requests must never leave the Inbox on an infinite spinner. A
    // slow upload elsewhere is unaffected because every other URL keeps the
    // previous no-timeout behaviour unless it asks for one explicitly.
    const method = (options.method || 'GET').toUpperCase();
    const { timeoutMs = whatsAppTimeoutMs(url, method), signal, ...fetchOptions } = options;
    const defaultHeaders = fetchOptions.body instanceof FormData ? {} : { 'Content-Type': 'application/json' };
    let controller = null;
    let timer = null;
    let requestSignal = signal;
    if (!requestSignal && timeoutMs > 0) {
        controller = new AbortController();
        requestSignal = controller.signal;
        timer = setTimeout(() => controller.abort(), timeoutMs);
    }
    try {
        const res = await fetch(url, {
            credentials: 'include',
            ...fetchOptions,
            ...(requestSignal ? { signal: requestSignal } : {}),
            headers: { ...defaultHeaders, ...(fetchOptions.headers || {}) }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            if (res.status === 401 && !url.includes('/api/admin/login') && !url.includes('/api/admin/employee-login') && !url.includes('/api/admin/me')) {
                $('#loginScreen').style.display = 'flex';
                $('#dashboard').style.display = 'none';
                throw new Error('Session expired - please sign in again');
            }
            const error = new Error(data.error || 'Request failed');
            error.status = res.status;
            error.data = data;
            if (data && typeof data.details === 'object' && data.details) error.details = data.details;
            if (data && data.code) error.code = data.code;
            throw annotateApiError(error, 'request_error');
        }
        return data;
    } catch (err) {
        if (controller && controller.signal.aborted) {
            const timeoutError = new Error('The request took too long. Check the connection and try again.');
            timeoutError.code = 'request_timeout';
            timeoutError.category = 'timeout';
            timeoutError.isTimeout = true;
            timeoutError.timeoutMs = timeoutMs;
            timeoutError.endpoint = url.split('?')[0];
            throw timeoutError;
        }
        throw annotateApiError(err, err?.name === 'TypeError' ? 'network_error' : 'api_error');
    } finally {
        if (timer) clearTimeout(timer);
    }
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
    return 'RWF ' + String(Number(price || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

// Lets admins type "34M" or "34.5M" instead of the full figure.
function normalizePriceShorthand(raw) {
    const text = String(raw || '').trim();
    const match = text.match(/^(\d+(?:[.,]\d+)?)\s*(k|m|thousand|million)$/i);
    if (!match) return Number(text.replace(/[^\d.]/g, '')) || 0;
    const amount = parseFloat(match[1].replace(',', '.'));
    const factor = /k|thousand/i.test(match[2]) ? 1000 : 1000000;
    return Math.round(amount * factor);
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
        if (data.isAdmin || data.employee) {
            currentSession = { ...data, permissions: data.permissions || [], roleMeta: data.roleMeta || null };
            syncThemeFromSession(data.theme);
            showDashboard();
        }
    } catch (e) {
        // not authenticated, stay on login
    }
}

async function initLogin() {
    const showRecovery = () => {
        $('#loginError').textContent = '';
        $('#loginForm').hidden = true;
        $('#forgotPasswordBtn').hidden = true;
        $('#loginHelpText').hidden = true;
        $('#recoveryPanel').hidden = false;
        const email = ($('#employeeEmail').value || '').trim();
        $('#recoveryEmail').value = email;
        $('#recoveryCompleteEmail').value = email;
        $('#recoveryRequestMessage').textContent = '';
        $('#recoveryCompleteError').textContent = '';
        $('#recoveryCompleteMessage').textContent = '';
    };
    const hideRecovery = () => {
        $('#recoveryPanel').hidden = true;
        $('#loginForm').hidden = false;
        $('#forgotPasswordBtn').hidden = false;
        $('#loginHelpText').hidden = false;
        $('#loginError').textContent = '';
    };

    $('#forgotPasswordBtn')?.addEventListener('click', showRecovery);
    $('#recoveryBackBtn')?.addEventListener('click', hideRecovery);

    $('#recoveryRequestForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = $('#recoveryRequestBtn');
        btn.disabled = true;
        $('#recoveryRequestMessage').textContent = 'Submitting request...';
        try {
            const email = $('#recoveryEmail').value.trim();
            const data = await api('/api/admin/recovery/request', {
                method: 'POST',
                body: JSON.stringify({ email }),
            });
            $('#recoveryRequestMessage').textContent = data.message || 'If that email belongs to an active employee, the Managing Director has been notified.';
            $('#recoveryCompleteEmail').value = email;
            $('#recoveryEmail').value = '';
        } catch (err) {
            $('#recoveryRequestMessage').textContent = err.message || 'Could not submit request';
        } finally {
            btn.disabled = false;
        }
    });

    $('#recoveryCompleteForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = $('#recoveryCompleteBtn');
        btn.disabled = true;
        $('#recoveryCompleteError').textContent = '';
        $('#recoveryCompleteMessage').textContent = '';
        try {
            const email = $('#recoveryCompleteEmail').value.trim();
            const data = await api('/api/admin/recovery/complete', {
                method: 'POST',
                body: JSON.stringify({
                    email,
                    code: $('#recoveryCode').value.trim(),
                    newPassword: $('#recoveryNewPassword').value,
                }),
            });
            $('#recoveryCode').value = '';
            $('#recoveryNewPassword').value = '';
            $('#employeeEmail').value = email;
            $('#password').value = '';
            hideRecovery();
            $('#loginError').textContent = data.message || 'Password updated. Sign in with your new password.';
        } catch (err) {
            $('#recoveryCompleteError').textContent = err.message || 'Could not reset password';
        } finally {
            btn.disabled = false;
        }
    });

    $('#toggleRecoveryPassword').addEventListener('click', () => {
        const input = $('#recoveryNewPassword');
        const icon = $('#toggleRecoveryPassword i');
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        icon.className = show ? 'fas fa-eye-slash' : 'fas fa-eye';
    });

    // One unified login endpoint; the server resolves owner vs employee from email + password.
    $('#loginForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = $('#employeeEmail').value.trim();
        const password = $('#password').value;
        $('#loginError').textContent = '';
        $('#loginBtn').disabled = true;
        $('#loginBtn').innerHTML = '<span>Signing in...</span><i class="fas fa-spinner fa-spin"></i>';

        try {
            const remember = $('#rememberSession') ? $('#rememberSession').checked : true;
            const session = await api('/api/admin/login', {
                method: 'POST',
                body: JSON.stringify({ email, password, remember }),
            });
            try {
                const me = await api('/api/admin/me');
                currentSession = { ...me, permissions: me.permissions || [], roleMeta: me.roleMeta || null, theme: me.theme || session.theme };
            } catch {
                const isOwner = session.principal?.type === 'owner';
                currentSession = isOwner
                    ? { isAdmin: true, employee: null, permissions: ['*'], roleMeta: null, theme: session.theme }
                    : { isAdmin: false, employee: session.employee || null, permissions: [], roleMeta: null, theme: session.theme };
            }
            syncThemeFromSession(currentSession.theme);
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
    $('#employeeEmail').value = '';
    $('#recoveryCode').value = '';
    $('#recoveryNewPassword').value = '';
    $('#recoveryPanel').hidden = true;
    $('#loginForm').hidden = false;
    $('#forgotPasswordBtn').hidden = false;
    $('#loginHelpText').hidden = false;
    $('#loginError').textContent = '';
    applyRoleNavigation();
    if (!window.__routerReady) { initRouter(); window.__routerReady = true; }
    loadCategories();
    switchView(viewFromHash(), { force: true });
}

async function initLogout() {
    $('#logoutBtn').addEventListener('click', async () => {
        try { await api('/api/admin/logout', { method: 'POST' }); } catch (e) {}
        currentSession = { isAdmin: false, employee: null };
        if (window.location.hash) history.replaceState(null, '', window.location.pathname + window.location.search);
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

async function loadVehicleRequests() {
    const box = $('#vrList');
    if (!box) return;
    box.innerHTML = '<span class="settings-status">Loading...</span>';
    try {
        const status = $('#vrStatusFilter')?.value || '';
        const search = $('#vrSearch')?.value?.trim() || '';
        const params = new URLSearchParams();
        if (status) params.set('status', status);
        if (search) params.set('search', search);
        const data = await api(`/api/vehicle-requests?${params.toString()}`);
        const rows = data.requests || [];
        box.innerHTML = rows.length
            ? rows.map((r) => `<div class="list-row"><div class="row-main"><div class="row-title">${escapeHtml(r.make)} ${escapeHtml(r.model)}</div><div class="row-meta">${escapeHtml(r.status || '')} · ${escapeHtml(r.preferredLocation || 'Any location')} · ${escapeHtml(r.currency || 'RWF')} ${escapeHtml(String(r.budgetRwf || ''))} · Brokers: ${(r.brokers || []).length}</div></div><div class="row-actions"><button type="button" class="btn-ghost" data-vr-send="${r.id}"><i class="fas fa-paper-plane"></i> Send to Brokers</button><button type="button" class="btn-ghost" data-vr-retry="${r.id}"><i class="fas fa-rotate"></i> Retry failed</button></div><span class="disc-pill muted">${escapeHtml(r.publicId || '')}</span></div>`).join('')
            : '<span class="settings-status">No vehicle requests yet.</span>';
        loadAmbiguousDeliveries();

        box.querySelectorAll('[data-vr-send]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                if (!confirm('Send this request to the selected brokers?')) return;
                try {
                    const data = await api(`/api/vehicle-requests/${btn.dataset.vrSend}/send`, { method: 'POST', body: JSON.stringify({ confirm: true }) });
                    showToast(`Sent: ${data.results?.filter((x) => x.status === 'SENT').length || 0}`);
                    await loadVehicleRequests();
                } catch (err) { showToast(err.message, 'error'); }
            });
        });
        box.querySelectorAll('[data-vr-retry]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                try {
                    const data = await api(`/api/vehicle-requests/${btn.dataset.vrRetry}/retry-failed`, { method: 'POST' });
                    showToast(`Retried: ${data.results?.length || 0}`);
                    await loadVehicleRequests();
                } catch (err) { showToast(err.message, 'error'); }
            });
        });
    } catch (err) {
        box.innerHTML = `<span class="settings-status error">${escapeHtml(err.message || 'Could not load vehicle requests')}</span>`;
    }
}

$('#vrSearch')?.addEventListener('input', () => loadVehicleRequests());
$('#vrStatusFilter')?.addEventListener('change', () => loadVehicleRequests());
let vrSelectedBrokers = new Set();

async function loadVrBrokers() {
    const box = $('#vrBrokerList');
    if (!box) return;
    const q = ($('#vrBrokerSearch')?.value || '').trim().toLowerCase();
    try {
        const data = await api('/api/vehicle-requests/brokers');
        const brokers = (data.brokers || []).filter((b) => !q || `${b.full_name || ''} ${b.phone || ''} ${b.location || ''} ${b.vehicle_categories || ''} ${b.vehicle_brands || ''}`.toLowerCase().includes(q));
        box.innerHTML = brokers.length
            ? brokers.map((b) => `<label class="list-row"><input type="checkbox" data-vr-broker="${b.customer_id}" ${vrSelectedBrokers.has(Number(b.customer_id)) ? 'checked' : ''}> <div class="row-main"><div class="row-title">${escapeHtml(b.full_name || 'Broker')}</div><div class="row-meta">${escapeHtml(b.phone || '')} · ${escapeHtml(b.location || '')} · ${escapeHtml(b.vehicle_categories || '')} · ${escapeHtml(b.vehicle_brands || '')}</div></div></label>`).join('')
            : '<span class="settings-status">No approved brokers found.</span>';
        box.querySelectorAll('input[data-vr-broker]').forEach((cb) => {
            cb.addEventListener('change', () => {
                const id = Number(cb.dataset.vrBroker);
                if (cb.checked) vrSelectedBrokers.add(id); else vrSelectedBrokers.delete(id);
                renderVrSelectedBrokers();
                updateVrSummary();
            });
        });
    } catch (err) {
        box.innerHTML = `<span class="settings-status error">${escapeHtml(err.message)}</span>`;
    }
}

function renderVrSelectedBrokers() {
    const box = $('#vrSelectedBrokers');
    if (!box) return;
    box.innerHTML = vrSelectedBrokers.size
        ? [...vrSelectedBrokers].map((id) => `<div class="list-row"><div class="row-main"><div class="row-title">Broker #${id}</div></div><button type="button" class="btn-ghost" data-vr-remove="${id}">Remove</button></div>`).join('')
        : '<span class="settings-status">No brokers selected.</span>';
    box.querySelectorAll('[data-vr-remove]').forEach((btn) => {
        btn.addEventListener('click', () => {
            vrSelectedBrokers.delete(Number(btn.dataset.vrRemove));
            renderVrSelectedBrokers();
            updateVrSummary();
            loadVrBrokers();
        });
    });
}

function updateVrSummary() {
    const el = $('#vrSummary');
    if (!el) return;
    const make = $('#vrMake')?.value?.trim() || '';
    const model = $('#vrModel')?.value?.trim() || '';
    const budget = $('#vrBudget')?.value?.trim() || '';
    const channel = $('#vrChannel')?.value || '';
    el.textContent = `${make} ${model} · Budget ${budget || 'not set'} · ${vrSelectedBrokers.size} broker(s) · Channel ${channel || 'not selected'}`;
}

async function loadVrChannels() {
    const select = $('#vrChannel');
    if (!select) return;
    try {
        const data = await api('/api/whatsapp/numbers');
        const numbers = data.numbers || [];
        select.innerHTML = '<option value="">Select number</option>' + numbers.map((n) => `<option value="${n.id}">${escapeHtml(n.displayNumber || n.phoneNumberId)}</option>`).join('');
    } catch (err) {
        select.innerHTML = '<option value="">Unable to load numbers</option>';
    }
}

function openVrModal() {
    vrSelectedBrokers = new Set();
    $('#vrId').value = '';
    $('#vrMake').value = '';
    $('#vrModel').value = '';
    $('#vrYearMin').value = '';
    $('#vrYearMax').value = '';
    $('#vrCondition').value = '';
    $('#vrBudget').value = '';
    $('#vrLocation').value = '';
    $('#vrBattery').value = '';
    $('#vrMileage').value = '';
    $('#vrSpecs').value = '';
    $('#vrNotes').value = '';
    $('#vrBrokerSearch').value = '';
    renderVrSelectedBrokers();
    updateVrSummary();
    loadVrBrokers();
    loadVrChannels();
    $('#vrModal').style.display = 'flex';
}

function closeVrModal() {
    const modal = $('#vrModal');
    if (modal) modal.style.display = 'none';
}

$('#vrAddBtn')?.addEventListener('click', openVrModal);
$('#vrModalClose')?.addEventListener('click', closeVrModal);
$('#vrCancelBtn')?.addEventListener('click', closeVrModal);
$('#vrBrokerSearch')?.addEventListener('input', () => loadVrBrokers());
['vrMake','vrModel','vrBudget','vrChannel'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', updateVrSummary);
    document.getElementById(id)?.addEventListener('change', updateVrSummary);
});
$('#vrSaveBtn')?.addEventListener('click', async () => {
    const make = $('#vrMake').value.trim();
    const model = $('#vrModel').value.trim();
    if (!make || !model) {
        showToast('Make and model are required', 'error');
        return;
    }
    const payload = {
        make,
        model,
        preferredYearMin: $('#vrYearMin').value ? Number($('#vrYearMin').value) : null,
        preferredYearMax: $('#vrYearMax').value ? Number($('#vrYearMax').value) : null,
        vehicleCondition: $('#vrCondition').value || null,
        budgetRwf: normalizePriceShorthand($('#vrBudget').value),
        preferredLocation: $('#vrLocation').value.trim() || null,
        batteryCapacityKwh: $('#vrBattery').value.trim() || null,
        mileageMaxKm: $('#vrMileage').value ? Number($('#vrMileage').value) : null,
        additionalSpecs: $('#vrSpecs').value.trim() || null,
        adminNotes: $('#vrNotes').value.trim() || null,
        whatsappNumberId: $('#vrChannel').value ? Number($('#vrChannel').value) : null,
        brokerIds: [...vrSelectedBrokers],
    };
    try {
        await api('/api/vehicle-requests', { method: 'POST', body: JSON.stringify(payload) });
        showToast('Vehicle request created');
        closeVrModal();
        await loadVehicleRequests();
    } catch (err) { showToast(err.message, 'error'); }
});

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
            ? `<img class="car-thumb" src="${car.image}" alt="${car.name}" data-fallback="car-icon">`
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
// The gallery position a replacement upload will overwrite, or -1 when idle.
let galleryReplaceIndex = -1;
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
    $('#carDescription').value = car ? (car.description || '') : DEFAULT_DESCRIPTION;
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
    $('#galleryReplaceFile').value = '';
    galleryReplaceIndex = -1;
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
            <img src="${escapeHtml(src)}" alt="Gallery photo ${i + 1}" data-fallback="thumb">
            <button type="button" class="gallery-replace" data-index="${i}" aria-label="Replace photo" title="Replace photo"><i class="fas fa-arrows-rotate"></i></button>
            <button type="button" class="gallery-remove" data-index="${i}" aria-label="Remove photo" title="Remove photo"><i class="fas fa-times"></i></button>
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
            const index = Number(btn.dataset.index);
            const removed = tempGallery[index];
            tempGallery.splice(index, 1);
            // Removing the photo that is currently the main image must remove it
            // from the listing too; otherwise the saved main photo restores it.
            if (removed && removed === $('#carImage').value) {
                $('#carImage').value = tempGallery[0] || '';
                updateUploadUI($('#carImage').value);
            }
            renderGalleryThumbs();
        });
    });

    wrap.querySelectorAll('.gallery-replace').forEach(btn => {
        btn.addEventListener('click', () => {
            galleryReplaceIndex = Number(btn.dataset.index);
            $('#galleryReplaceFile').click();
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
        const previous = $('#carImage').value;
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
            // Replacing the main photo also replaces its gallery copy, so the old
            // photo disappears from the listing instead of lingering as an extra.
            const galleryIndex = previous ? tempGallery.indexOf(previous) : -1;
            if (galleryIndex !== -1) tempGallery[galleryIndex] = data.path;
            renderGalleryThumbs();
        } catch (err) {
            showToast('Upload failed: ' + err.message, 'error');
            updateUploadUI($('#carImage').value);
        } finally {
            endUpload();
        }
    });

    $('#removePhoto').addEventListener('click', (e) => {
        e.stopPropagation();
        const current = $('#carImage').value;
        // If the main photo is also in the gallery, delete it there too; a clear
        // alone would be overwritten by the gallery fallback when the car saves.
        const galleryIndex = current ? tempGallery.indexOf(current) : -1;
        if (galleryIndex !== -1) tempGallery.splice(galleryIndex, 1);
        $('#carImage').value = tempGallery[0] || '';
        $('#carImageFile').value = '';
        updateUploadUI($('#carImage').value);
        renderGalleryThumbs();
    });

    $('#addGalleryBtn').addEventListener('click', () => $('#galleryImageFiles').click());
    $('#galleryImageFiles').addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []);
        if (files.length) await uploadGalleryFiles(files);
        $('#galleryImageFiles').value = '';
    });

    $('#galleryReplaceFile').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        const index = galleryReplaceIndex;
        e.target.value = '';
        galleryReplaceIndex = -1;
        if (!file || index < 0 || !tempGallery[index]) return;
        if (file.size > 5 * 1024 * 1024) {
            showToast('Image is too large (max 5MB)', 'error');
            return;
        }

        const previous = tempGallery[index];
        const formData = new FormData();
        formData.append('image', file);
        formData.append('resize', String(GALLERY_IMAGE_WIDTH));
        beginUpload();
        try {
            const data = await api('/api/admin/upload', { method: 'POST', body: formData });
            tempGallery[index] = data.path;
            if ($('#carImage').value === previous) {
                $('#carImage').value = data.path;
                updateUploadUI(data.path);
            }
            renderGalleryThumbs();
        } catch (err) {
            showToast('Upload failed: ' + err.message, 'error');
        } finally {
            endUpload();
        }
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
            price: normalizePriceShorthand($('#carPrice').value),
            year: Number($('#carYear').value),
            location: $('#carLocation').value.trim(),
            range: $('#carRange').value.trim(),
            battery: $('#carBattery').value.trim(),

            status: $('#carStatus').value,
            condition: $('#carCondition').value.trim(),
            transmission: $('#carTransmission').value.trim(),
            fuel: $('#carFuel').value.trim(),
            mileage: $('#carMileage').value.trim(),
            color: $('#carColor').value.trim(),
            description: $('#carDescription').value.trim(),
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
    const scrapedSitesList = $('#scrapedSitesList');
    const scrapeBackfillBtn = $('#scrapeBackfillBtn');
    const scrapeBackfillStatus = $('#scrapeBackfillStatus');

    let scrapedCars = [];
    let selectedScrapeIds = new Set();

    function setStatus(el, text, isError) {
        el.textContent = text;
        el.style.color = isError ? 'var(--color-danger)' : 'var(--color-primary-light)';
    }

    function relativeDay(iso) {
        if (!iso) return '';
        const then = new Date(iso);
        if (isNaN(then.getTime())) return '';
        const days = Math.floor((Date.now() - then.getTime()) / 86400000);
        if (days <= 0) return 'today';
        if (days === 1) return 'yesterday';
        if (days < 30) return days + ' days ago';
        const months = Math.floor(days / 30);
        return months === 1 ? 'a month ago' : months + ' months ago';
    }

    /* Every website that has returned cars, newest activity first. */
    async function loadScrapedSites() {
        if (!scrapedSitesList) return;
        try {
            const data = await api('/api/scrape/sites');
            const sites = data.sites || [];
            if (!sites.length) {
                scrapedSitesList.innerHTML = '<div class="settings-status">No sites yet. Scan a car URL and any site that returns cars will be listed here.</div>';
                return;
            }
            scrapedSitesList.innerHTML = '';
            sites.forEach((s) => {
                const row = document.createElement('div');
                row.style.cssText = 'display:flex;gap:10px;align-items:center;background:var(--bg-soft);border:1px solid var(--border);border-radius:8px;padding:8px 10px';
                const parts = [];
                if (s.found) parts.push(`${s.found} found on the page`);
                parts.push(`${s.carCount} imported`);
                if (s.scans) parts.push(`${s.scans} scan${s.scans === 1 ? '' : 's'}`);
                const backfilled = s.origin === 'backfill'
                    ? '<span title="Reconstructed from cars already in stock, not a logged scrape" style="font-size:11px;color:var(--text-muted);border:1px solid var(--border);border-radius:4px;padding:0 4px;margin-left:6px">from stock</span>'
                    : '';
                row.innerHTML = `
                    <i class="fas fa-globe" style="color:var(--color-primary-light)"></i>
                    <div style="flex:1;min-width:0">
                        <div style="font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis">${escapeHtml(s.host)}${backfilled}</div>
                        <div style="font-size:12px;color:var(--text-muted)">${escapeHtml(parts.join(' · '))} · last ${escapeHtml(relativeDay(s.lastSeenAt) || 'unknown')}</div>
                    </div>
                    <button class="btn-ghost" type="button" title="Use this site again"><i class="fas fa-rotate-right"></i> Reuse</button>`;
                row.querySelector('button').addEventListener('click', () => {
                    scrapeUrl.value = 'https://' + s.host;
                    scrapeUrl.focus();
                });
                scrapedSitesList.appendChild(row);
            });
        } catch (err) {
            scrapedSitesList.innerHTML = `<div class="settings-status">${escapeHtml(err.message)}</div>`;
        }
    }
    window.__loadScrapedSites = loadScrapedSites;

    /* Rebuilds the list from the cars already in stock. Additive: it never
       overwrites a site a real scrape has already recorded. */
    scrapeBackfillBtn?.addEventListener('click', async () => {
        scrapeBackfillBtn.disabled = true;
        scrapeBackfillBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Rebuilding...';
        setStatus(scrapeBackfillStatus, '');
        try {
            const data = await api('/api/scrape/sites/backfill', { method: 'POST' });
            const added = data.added || 0;
            setStatus(
                scrapeBackfillStatus,
                added
                    ? `Added ${added} site(s) found in your stock.`
                    : 'No new sites found in your stock.'
            );
            loadScrapedSites();
        } catch (err) {
            setStatus(scrapeBackfillStatus, err.message, true);
        } finally {
            scrapeBackfillBtn.disabled = false;
            scrapeBackfillBtn.innerHTML = '<i class="fas fa-clock-rotate-left"></i> Rebuild history from stock';
        }
    });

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
                <img src="${c.image || NO_IMAGE}" alt="" style="width:64px;height:44px;object-fit:cover;border-radius:6px" data-fallback="hide">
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
            const done = (data.summary?.published || data.imported || data.drafts || 0);
            setStatus(scrapeStatus, data.message || `Imported ${done} car(s).`);
            if (done) aiEnrichBox.style.display = 'block';
            window.__lastImported = [];
            loadCars();
            loadScrapedSites();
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
// The photo list being edited in the review modal, and the pending upload slot.
let discImages = [];
let discImageUpload = null;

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
                <img class="disc-thumb" src="${escapeHtml(discThumb(v))}" alt="" loading="lazy" data-fallback="noimg">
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
        <div class="disc-inline-form" style="margin-top:10px">
            <input type="text" inputmode="numeric"
                data-disc-price-input="${v.id}"
                placeholder="Retail price in RWF"
                aria-label="Retail price in RWF for ${escapeHtml(discTitle(v))}"
                value="${v.retail_price_rwf || (v.source_currency === 'RWF' ? (v.source_price || '') : '')}">
            <button type="button" class="btn-primary" data-disc-save-price="${v.id}"><i class="fas fa-tag"></i> Save price</button>
            <span class="settings-status" style="flex:1 1 240px">Manual RWF price; the source price is never converted.</span>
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

function discImageSection(v) {
    const locked = !!v.published_car_id;
    const imgs = discImages;
    const grid = imgs.length
        ? `<div class="disc-image-grid">${imgs.map((url, i) => `
            <div class="disc-image-card">
                <img src="${escapeHtml(url)}" alt="Photo ${i + 1}" loading="lazy" data-fallback="noimg">
                ${locked ? '' : `<div class="disc-image-actions">
                    <button type="button" class="btn-ghost" data-disc-image-replace="${i}" title="Replace this photo"><i class="fas fa-arrows-rotate"></i> Replace</button>
                    <button type="button" class="btn-danger" data-disc-image-remove="${i}" title="Delete this photo"><i class="fas fa-trash"></i> Delete</button>
                </div>`}
            </div>`).join('')}</div>`
        : '<div class="disc-card-body">No images recorded.</div>';

    return `<div class="disc-section" id="discImageSection">
        <div class="disc-card-head">
            <h4>Photos (${imgs.length})</h4>
            ${locked ? '' : '<button type="button" class="btn-ghost" data-disc-image-add><i class="fas fa-plus"></i> Add photo</button>'}
        </div>
        <div class="disc-card-body">${locked
            ? 'This draft is published. Delete or replace photos on the inventory item so the change reaches the website.'
            : 'Delete a wrong photo or replace it with one you own. The first photo is the cover; replacing keeps the position in the gallery.'}</div>
        ${grid}
        ${locked ? '' : '<input type="file" id="discImageFile" accept=".jpg,.jpeg,.png,.webp" hidden>'}
        <span class="settings-status" id="discImageStatus"></span>
    </div>`;
}

function renderDiscVehicle() {
    const body = $('#discModalBody');
    if (!body || !discVehicle) return;
    const v = discVehicle.vehicle;

    let html = '';

    // Summary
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
    </div>`;

    html += discImageSection(v);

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
            <input type="number" id="disc-retail" min="0" step="1000" placeholder="e.g. 32000000" value="${v.retail_price_rwf || (v.source_currency === 'RWF' ? (v.source_price || '') : '')}">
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
        discImages = Array.isArray(discVehicle.vehicle?.images) ? [...discVehicle.vehicle.images] : [];
        discImageUpload = null;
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
    discImages = [];
    discImageUpload = null;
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
    const value = normalizePriceShorthand(document.getElementById('disc-retail')?.value || 0);
    await api(`/api/discovery/vehicles/${id}/price`, {
        method: 'POST',
        body: JSON.stringify({ retailPriceRwf: value })
    });
}

async function discSaveCardPrice(id, input, button) {
    const value = normalizePriceShorthand(input?.value || 0);
    if (!(value > 0)) {
        showToast('Enter a retail price greater than zero', 'error');
        input?.focus();
        return;
    }

    if (button) button.disabled = true;
    try {
        await api(`/api/discovery/vehicles/${id}/price`, {
            method: 'POST',
            body: JSON.stringify({ retailPriceRwf: value })
        });
        showToast('Retail price saved');
        await loadDiscDrafts();
    } catch (err) {
        showToast(err.message, 'error');
    } finally {
        if (button) button.disabled = false;
    }
}

async function discPersistImages(nextImages) {
    const id = discVehicle?.vehicle?.id;
    if (!id) return;

    const data = await api(`/api/discovery/vehicles/${id}/images`, {
        method: 'PUT',
        body: JSON.stringify({ images: nextImages })
    });

    discImages = Array.isArray(data.images) ? [...data.images] : [];
    const v = discVehicle.vehicle;
    v.images = discImages;
    v.primary_image = data.primaryImage ?? null;
    v.images_stored = data.imagesStored ?? 0;

    const section = document.getElementById('discImageSection');
    if (section) section.outerHTML = discImageSection(v);
    await loadDiscDrafts();
}

function discDeleteImage(index) {
    if (!discImages[index]) return;
    askConfirm('Delete this photo? The stored copy is removed. You can upload another photo afterwards.', async () => {
        try {
            await discPersistImages(discImages.filter((_, i) => i !== index));
            showToast('Photo deleted');
        } catch (err) {
            showToast(err.message, 'error');
        }
    }, 'Delete photo');
}

async function onDiscModalChange(e) {
    if (e.target.id !== 'discImageFile') return;

    const file = e.target.files?.[0];
    e.target.value = '';
    const pending = discImageUpload;
    if (!file || !pending) return;
    if (file.size > 5 * 1024 * 1024) {
        showToast('Image is too large (max 5MB)', 'error');
        discImageUpload = null;
        return;
    }

    const status = document.getElementById('discImageStatus');
    if (status) status.textContent = 'Uploading…';

    try {
        const formData = new FormData();
        formData.append('image', file);
        formData.append('purpose', 'car');
        formData.append('resize', '1600');
        const uploaded = await api('/api/admin/upload', { method: 'POST', body: formData });

        const next = [...discImages];
        if (pending.mode === 'replace' && pending.index >= 0 && pending.index < next.length) {
            next[pending.index] = uploaded.path;
        } else {
            next.push(uploaded.path);
        }
        await discPersistImages(next);
        showToast(pending.mode === 'replace' ? 'Photo replaced' : 'Photo added');
    } catch (err) {
        showToast(err.message, 'error');
        if (status) status.textContent = '';
    } finally {
        discImageUpload = null;
    }
}

async function onDiscModalClick(e) {
    const imageBtn = e.target.closest('[data-disc-image-add], [data-disc-image-replace], [data-disc-image-remove]');
    if (imageBtn) {
        if (!discVehicle?.vehicle?.id) return;
        if (imageBtn.hasAttribute('data-disc-image-remove')) {
            discDeleteImage(Number(imageBtn.dataset.discImageRemove));
            return;
        }

        const input = document.getElementById('discImageFile');
        if (!input) return;
        if (imageBtn.hasAttribute('data-disc-image-replace')) {
            discImageUpload = { mode: 'replace', index: Number(imageBtn.dataset.discImageReplace) };
        } else {
            discImageUpload = { mode: 'add', index: -1 };
        }
        input.value = '';
        input.click();
        return;
    }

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
                <img class="disc-thumb" src="${escapeHtml(item.image || NO_IMAGE)}" alt="" loading="lazy" data-fallback="noimg">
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

    $('#discDrafts')?.addEventListener('click', async (e) => {
        const save = e.target.closest('[data-disc-save-price]');
        if (save) {
            const id = Number(save.dataset.discSavePrice);
            const input = document.querySelector(`[data-disc-price-input="${id}"]`);
            await discSaveCardPrice(id, input, save);
            return;
        }
        const btn = e.target.closest('[data-disc-open]');
        if (btn) openDiscVehicle(Number(btn.dataset.discOpen));
    });
    $('#discDrafts')?.addEventListener('keydown', async (e) => {
        if (e.key !== 'Enter') return;
        const input = e.target.closest('[data-disc-price-input]');
        if (!input) return;
        e.preventDefault();
        const id = Number(input.dataset.discPriceInput);
        await discSaveCardPrice(id, input, document.querySelector(`[data-disc-save-price="${id}"]`));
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
    $('#discModalBody')?.addEventListener('change', onDiscModalChange);
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && $('#discModal')?.style.display === 'flex') closeDiscModal();
    });

    window.__loadDiscovery = loadDiscovery;
}

function employeeAllowedViews() {
    if (currentSession.isAdmin) return Object.keys(VIEWS);
    const perms = new Set(currentSession.permissions || []);
    const has = (p) => perms.has(p);
    const views = ['dashboard']; // every employee gets a workspace dashboard
    if (has('customers.read')) views.push('customers');
    if (has('tasks.read')) views.push('tasks');
    if (has('leads.read')) views.push('leads');
    if (has('whatsapp.read')) views.push('whatsapp');
    if (has('crm.read')) views.push('crm');
    if (has('finance.read')) views.push('finance');
    if (has('loans.read')) views.push('loans');
    if (has('cars.read')) views.push('inventory');
    if (has('reports.read')) views.push('reports');
    if (has('vehicle-requests.read')) views.push('vehicle-requests');
    if (has('charging.read')) views.push('charging');
    if (has('discovery.read')) views.push('discovery');
    if (has('showroom.read')) views.push('showroom');
    if (has('contracts.read')) views.push('contracts');
    if (has('notifications.read')) views.push('notifications');
    // fallback for legacy role-only sessions and compatibility checks
    const byRole = {
        sales: ['customers', 'tasks', 'leads', 'whatsapp'],
        operations: ['customers', 'tasks', 'whatsapp', 'crm'],
        finance: ['customers', 'tasks', 'finance', 'loans'],
        viewer: ['reports'],
    };
    if (views.length === 1) return byRole[currentSession.employee?.role] || ['dashboard'];
    return [...new Set(views)];
}

function employeeAvatarHtml(employee, sizeClass = '') {
    const name = String(employee?.fullName || 'Employee').trim();
    const initials = name.split(/\s+/).slice(0, 2).map((p) => p.charAt(0).toUpperCase()).join('') || 'EM';
    const photo = employee?.profileImagePath ? `<img src="${escapeHtml(employee.profileImagePath)}" alt="">` : `<span>${escapeHtml(initials)}</span>`;
    return `<span class="ewc-avatar ${sizeClass}" aria-hidden="true">${photo}</span>`;
}

function renderEmployeeWorkspace() {
    const badge = document.querySelector('.admin-badge');
    const name = currentSession.employee?.fullName || (currentSession.isAdmin ? 'Owner' : 'Employee');
    const role = currentSession.employee?.role || (currentSession.isAdmin ? 'owner' : '');
    const dept = currentSession.employee?.department || '';
    const pos = currentSession.employee?.position || '';
    if (badge) badge.textContent = currentSession.isAdmin ? 'Owner access' : `${name}${pos ? ' — ' + pos : ''}`;
    let panel = document.getElementById('employeeWorkspaceCard');
    if (!panel) {
        const sidebar = document.querySelector('.app-sidebar') || document.querySelector('.sidebar');
        if (!sidebar) return;
        panel = document.createElement('div');
        panel.id = 'employeeWorkspaceCard';
        panel.className = 'employee-workspace-card';
        const foot = sidebar.querySelector('.sidebar-foot');
        if (foot) sidebar.insertBefore(panel, foot);
        else sidebar.appendChild(panel);
    }
    if (currentSession.isAdmin) {
        panel.innerHTML = `<div class="ewc-head">${employeeAvatarHtml({ fullName: 'Owner' })}<div><div class="ewc-name">Owner</div><div class="ewc-meta">Managing Director / Admin</div></div></div><div class="ewc-meta">Full access</div>`;
        return;
    }
    const responsibilities = (currentSession.roleMeta?.responsibilities || []).slice(0, 4).map(r => `<li>${escapeHtml(r)}</li>`).join('');
    panel.innerHTML = `
      <div class="ewc-head">${employeeAvatarHtml(currentSession.employee)}<div>
        <div class="ewc-name">${escapeHtml(name)}</div>
        <div class="ewc-meta">${escapeHtml(pos || currentSession.roleMeta?.defaultPosition || role)}${dept ? ' · ' + escapeHtml(dept) : ''}</div>
      </div></div>
      <div class="ewc-meta">Role: ${escapeHtml(role)} · Status: ${escapeHtml(currentSession.employee?.status || 'active')}</div>
      ${responsibilities ? `<ul class="ewc-list">${responsibilities}</ul>` : ''}
    `;
}

function applyRoleNavigation() {
    const owner = !!currentSession.isAdmin;
    const allowed = new Set(employeeAllowedViews());
    document.querySelectorAll('.owner-only').forEach((el) => { el.hidden = !owner; });
    document.querySelectorAll('.employee-only').forEach((el) => { el.hidden = owner; });
    document.querySelectorAll('.nav-item[data-view]').forEach((el) => {
        const view = el.dataset.view;
        el.hidden = owner ? false : !allowed.has(view);
    });
    const heading = document.getElementById('dashHeading');
    if (heading) heading.textContent = owner ? 'Executive Overview' : 'My Workspace';
    const subtitle = document.getElementById('dashSubtitle');
    if (subtitle) subtitle.textContent = owner ? 'A clear view of customers, operations and business performance.' : 'Your role, responsibilities, assigned tasks and pending activity.';
    renderEmployeeWorkspace();
    if (!owner && !allowed.has(viewFromHash())) {
        window.location.hash = '#/dashboard';
    }
}

async function loadEmployees() {
    const tbody = $('#employeeRows');
    if (!tbody) return;
    tbody.innerHTML = '<tr><td colspan="5">Loading employees...</td></tr>';
    try {
        const data = await api('/api/admin/employees');
        const rows = data.employees || [];
        $('#employeeCount').textContent = `${rows.length} account${rows.length === 1 ? '' : 's'}`;
        tbody.innerHTML = rows.length ? rows.map((employee) => {
            const perms = Array.isArray(employee.permissions) ? employee.permissions : [];
            const permSummary = perms.length ? `${perms.length} permission${perms.length === 1 ? '' : 's'}` : 'No permissions';
            const statusClass = employee.status === 'active' ? 'active' : (employee.status === 'suspended' ? 'warning' : 'inactive');
            const statusLabel = employee.status === 'active' ? 'Active' : employee.status === 'suspended' ? 'Suspended' : employee.status === 'archived' ? 'Archived' : (employee.status || 'Unknown');
            return `<tr>
            <td><strong>${escapeHtml(employee.fullName || '')}</strong><div class="muted small">${escapeHtml(employee.email || '')}${employee.phone ? ` &middot; ${escapeHtml(employee.phone)}` : ''}</div><div class="muted small">${escapeHtml(employee.position || '')}</div></td>
            <td>${escapeHtml(employee.department || '-')}<div class="muted small">${escapeHtml(employee.role || '')}</div></td>
            <td><span class="status-pill status-${statusClass}">${escapeHtml(statusLabel)}</span></td>
            <td><div class="muted small">${escapeHtml(permSummary)}</div></td>
            <td><button class="btn-ghost btn-sm employee-manage" data-id="${Number(employee.id)}"><i class="fas fa-sliders"></i> Manage</button></td>
        </tr>`;
        }).join('') : '<tr><td colspan="5">No employees created yet.</td></tr>';
        window.__employeeRows = rows;
    } catch (err) { tbody.innerHTML = `<tr><td colspan="5" class="error">${escapeHtml(err.message)}</td></tr>`; }
    if (currentSession.isAdmin) loadRecoveryRequests();
}

async function loadRecoveryRequests() {
    const tbody = $('#recoveryRequestRows');
    if (!tbody || !currentSession.isAdmin) return;
    try {
        const data = await api('/api/admin/recovery/requests');
        const rows = Array.isArray(data.requests) ? data.requests : [];
        $('#recoveryRequestCount').textContent = `${rows.length} request${rows.length === 1 ? '' : 's'}`;
        const labels = { pending: 'Awaiting verification', issued: 'Code issued', used: 'Used', revoked: 'Revoked', expired: 'Expired' };
        const pills = { pending: 'warning', issued: 'active', used: 'inactive', revoked: 'inactive', expired: 'inactive' };
        tbody.innerHTML = rows.length ? rows.map((r) => {
            const status = String(r.status || '');
            const canIssue = status === 'pending';
            const canRevoke = status === 'pending' || status === 'issued';
            return `<tr>
                <td><strong>${escapeHtml(r.employeeName || r.email)}</strong><div class="muted small">${escapeHtml(r.email || '')}</div></td>
                <td><span class="status-pill status-${pills[status] || 'inactive'}">${escapeHtml(labels[status] || status)}</span></td>
                <td class="muted small">${escapeHtml(String(r.requestedAt || ''))}</td>
                <td class="muted small">${escapeHtml(String(r.expiresAt || '-'))}</td>
                <td><div class="inline-actions">${canIssue ? `<button class="btn-primary btn-sm recovery-issue" data-id="${Number(r.id)}"><i class="fas fa-key"></i> Issue code</button>` : ''}${canRevoke ? `<button class="btn-ghost btn-sm recovery-revoke" data-id="${Number(r.id)}">Revoke</button>` : ''}</div></td>
            </tr>`;
        }).join('') : '<tr><td colspan="5">No password recovery requests.</td></tr>';
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="5" class="error">${escapeHtml(err.message)}</td></tr>`;
    }
}

function showRecoveryCodeDialog(code, expiresAt) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.innerHTML = `<div class="modal modal-sm">
            <div class="modal-header"><div><h3>Single-use recovery code</h3><p class="muted small" style="margin:4px 0 0">Shown once — verify identity before sharing</p></div><button type="button" class="modal-close" aria-label="Close"><i class="fas fa-xmark"></i></button></div>
            <div class="modal-body">
                <p class="muted small">This code expires in 15 minutes and can only be redeemed once. It is not stored in plain text and cannot be shown again.</p>
                <div class="recovery-code-display">${escapeHtml(code)}</div>
                <p class="muted small">Expires: ${escapeHtml(String(expiresAt || ''))}</p>
            </div>
            <div class="modal-footer">
                <button type="button" class="btn-ghost" data-copy><i class="fas fa-copy"></i> Copy</button>
                <button type="button" class="btn-primary" data-done>Done</button>
            </div>
        </div>`;
        const close = () => { overlay.remove(); resolve(); };
        overlay.querySelector('.modal-close')?.addEventListener('click', close);
        overlay.querySelector('[data-copy]')?.addEventListener('click', async () => {
            try { await navigator.clipboard.writeText(code); showToast('Recovery code copied.'); } catch { /* clipboard unavailable */ }
        });
        overlay.querySelector('[data-done]')?.addEventListener('click', close);
        document.body.appendChild(overlay);
    });
}

function openEmployeeDialog({ title, subtitle = '', fields = [], permissionGroups = null, submitLabel = 'Save', danger = false }) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        const fieldHtml = fields.map((f) => {
            const val = f.value == null ? '' : String(f.value);
            const attrs = `name="${escapeHtml(f.name)}" ${f.required ? 'required' : ''} ${f.minLength ? `minlength="${Number(f.minLength)}"` : ''} placeholder="${escapeHtml(f.placeholder || '')}"`;
            let control;
            if (f.type === 'select') {
                control = `<select ${attrs}>${(f.options || []).map((o) => `<option value="${escapeHtml(o.value)}" ${String(o.value) === val ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('')}</select>`;
            } else if (f.type === 'textarea') {
                control = `<textarea ${attrs} rows="3">${escapeHtml(val)}</textarea>`;
            } else {
                control = `<input type="${escapeHtml(f.type || 'text')}" ${attrs} value="${escapeHtml(val)}">`;
            }
            return `<label class="employee-dialog-field">${escapeHtml(f.label)}${control}${f.help ? `<small class="muted">${escapeHtml(f.help)}</small>` : ''}</label>`;
        }).join('');
        const permHtml = permissionGroups ? permissionGroups.map((group) => `
          <div class="employee-perm-group">
            <h4>${escapeHtml(group.group)}</h4>
            <div class="employee-perm-grid">${group.items.map((item) => `
              <label class="employee-perm-option"><input type="checkbox" name="perm" value="${escapeHtml(item.key)}" ${item.checked ? 'checked' : ''}><span>${escapeHtml(item.label)}${item.override ? ' <em class="muted small">(override)</em>' : ''}</span></label>
            `).join('')}</div>
          </div>`).join('') : '';
        overlay.innerHTML = `<div class="modal ${permissionGroups ? 'modal-md' : 'modal-sm'}">
          <div class="modal-header"><div><h3>${escapeHtml(title)}</h3>${subtitle ? `<p class="muted small" style="margin:4px 0 0">${escapeHtml(subtitle)}</p>` : ''}</div><button type="button" class="modal-close" aria-label="Close"><i class="fas fa-xmark"></i></button></div>
          <form>
            <div class="modal-body">
              <div class="employee-dialog-error error" hidden></div>
              ${fieldHtml}
              ${permHtml}
            </div>
            <div class="modal-footer">
              <button type="button" class="btn-ghost" data-cancel>Cancel</button>
              <button type="submit" class="${danger ? 'btn-danger' : 'btn-primary'}">${escapeHtml(submitLabel)}</button>
            </div>
          </form>
        </div>`;
        document.body.appendChild(overlay);
        const form = overlay.querySelector('form');
        const errorBox = overlay.querySelector('.employee-dialog-error');
        let settled = false;
        const close = (value) => {
            if (settled) return;
            settled = true;
            document.removeEventListener('keydown', onKey);
            overlay.remove();
            resolve(value);
        };
        const onKey = (e) => { if (e.key === 'Escape') close(null); };
        document.addEventListener('keydown', onKey);
        overlay.querySelector('.modal-close').addEventListener('click', () => close(null));
        overlay.querySelector('[data-cancel]').addEventListener('click', () => close(null));
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            errorBox.hidden = true;
            const data = {};
            fields.forEach((f) => { data[f.name] = String(form.elements[f.name]?.value ?? '').trim(); });
            if (permissionGroups) {
                data.permissions = Array.from(form.querySelectorAll('input[name="perm"]:checked')).map((el) => el.value);
            }
            close(data);
        });
        overlay.querySelector('input,select,textarea')?.focus?.();
    });
}

function initEmployeeManagement() {
    const roleOptions = [
        { value: 'sales', label: 'Sales' },
        { value: 'finance', label: 'Finance' },
        { value: 'operations', label: 'Operations' },
        { value: 'finance_operations', label: 'Finance & Operations' },
        { value: 'manager', label: 'Manager' },
        { value: 'support', label: 'Support' },
        { value: 'viewer', label: 'Viewer' },
    ];
    const deptOptions = ['Management', 'Sales', 'Finance', 'Operations', 'Finance & Operations', 'Support'].map((d) => ({ value: d, label: d }));
    const statusOptions = ['active', 'suspended', 'disabled', 'archived'].map((s) => ({ value: s, label: s }));

    $('#employeeRefresh')?.addEventListener('click', loadEmployees);
    $('#recoveryRequestsRefresh')?.addEventListener('click', loadRecoveryRequests);
    $('#recoveryRequestRows')?.addEventListener('click', async (event) => {
        const issueBtn = event.target.closest('.recovery-issue');
        const revokeBtn = event.target.closest('.recovery-revoke');
        const id = Number(issueBtn?.dataset.id || revokeBtn?.dataset.id || 0);
        if (!Number.isSafeInteger(id) || id < 1) return;
        try {
            if (issueBtn) {
                issueBtn.disabled = true;
                const issued = await api(`/api/admin/recovery/requests/${id}/issue`, { method: 'POST' });
                await showRecoveryCodeDialog(String(issued.code || ''), issued.expiresAt);
                showToast('Recovery code issued.');
            } else {
                revokeBtn.disabled = true;
                await api(`/api/admin/recovery/requests/${id}/revoke`, { method: 'POST' });
                showToast('Recovery request revoked.');
            }
            await loadRecoveryRequests();
        } catch (err) {
            showToast(err.message || 'Could not update recovery request');
        } finally {
            if (issueBtn) issueBtn.disabled = false;
            if (revokeBtn) revokeBtn.disabled = false;
        }
    });
    $('#employeeCreate')?.addEventListener('click', async () => {
        const status = $('#employeeStatus');
        status.textContent = 'Creating...';
        try {
            await api('/api/admin/employees', { method: 'POST', body: JSON.stringify({
                fullName: $('#employeeName').value, email: $('#employeeEmailNew').value, phone: $('#employeePhone').value || null,
                role: $('#employeeRole').value, password: $('#employeePassword').value,
                department: $('#employeeDepartment')?.value || null,
                position: $('#employeePosition')?.value || null,
                responsibilities: $('#employeeResponsibilities')?.value || null,
            }) });
            ['employeeName','employeeEmailNew','employeePhone','employeePassword','employeePosition','employeeResponsibilities'].forEach((id) => { const el = $('#'+id); if (el) el.value = ''; });
            status.textContent = 'Employee account created.';
            await loadEmployees();
        } catch (err) { status.textContent = err.message; }
    });
    $('#employeeRows')?.addEventListener('click', async (event) => {
        const manageBtn = event.target.closest('.employee-manage');
        if (!manageBtn) return;
        const id = Number(manageBtn.dataset.id);
        const row = (window.__employeeRows || []).find((r) => Number(r.id) === id);
        if (!row) return;

        const action = await openEmployeeDialog({
            title: row.fullName || 'Employee account',
            subtitle: `${row.email || ''} · ${row.role || ''} · ${row.department || 'No department'}`,
            submitLabel: 'Continue',
            fields: [
                { name: 'action', label: 'What do you want to do?', type: 'select', value: 'edit', options: [
                    { value: 'edit', label: 'Edit details' },
                    { value: 'permissions', label: 'Manage permissions' },
                    { value: 'reset', label: 'Reset password' },
                    { value: row.status === 'active' ? 'suspend' : 'activate', label: row.status === 'active' ? 'Deactivate (suspend) account' : 'Activate account' },
                    { value: 'archive', label: 'Archive account (safe remove)' },
                    { value: 'delete', label: 'Delete permanently (only if no linked records)' },
                ] },
            ],
        });
        if (!action) return;

        if (action.action === 'edit') {
            const result = await openEmployeeDialog({
                title: 'Edit employee',
                subtitle: row.email || '',
                fields: [
                    { name: 'fullName', label: 'Full name', value: row.fullName || '', required: true },
                    { name: 'email', label: 'Email', type: 'email', value: row.email || '', required: true },
                    { name: 'role', label: 'Role', type: 'select', value: row.role || 'sales', options: roleOptions },
                    { name: 'department', label: 'Department', type: 'select', value: row.department || 'Sales', options: deptOptions },
                    { name: 'position', label: 'Position', value: row.position || '' },
                    { name: 'status', label: 'Account status', type: 'select', value: row.status || 'active', options: statusOptions },
                    { name: 'responsibilities', label: 'Responsibilities', type: 'textarea', value: row.responsibilities || '' },
                ],
            });
            if (!result) return;
            try {
                await api(`/api/admin/employees/${id}`, { method: 'PATCH', body: JSON.stringify(result) });
                showToast('Employee updated.');
                await loadEmployees();
            } catch (err) { showToast(err.message, 'error'); }
            return;
        }

        if (action.action === 'permissions') {
            try {
                const data = await api(`/api/admin/employees/${id}/permissions`);
                const defaults = new Set(data.defaults || []);
                const effective = new Set(data.effective || []);
                const overrides = data.overrides || {};
                const catalog = data.catalog || [];
                const groups = [];
                catalog.forEach((perm) => {
                    let group = groups.find((g) => g.group === perm.group);
                    if (!group) { group = { group: perm.group, items: [] }; groups.push(group); }
                    group.items.push({ key: perm.key, label: perm.label, checked: effective.has(perm.key), override: Object.prototype.hasOwnProperty.call(overrides, perm.key) });
                });
                const result = await openEmployeeDialog({
                    title: 'Employee permissions',
                    subtitle: `${data.employee?.fullName || ''} · Role: ${data.employee?.role || ''} · Checked = effective access`,
                    submitLabel: 'Save permissions',
                    permissionGroups: groups,
                });
                if (!result) return;
                const chosen = new Set(result.permissions || []);
                const patch = {};
                catalog.forEach((perm) => {
                    patch[perm.key] = chosen.has(perm.key) === defaults.has(perm.key) ? null : chosen.has(perm.key);
                });
                await api(`/api/admin/employees/${id}/permissions`, { method: 'PUT', body: JSON.stringify({ overrides: patch }) });
                showToast('Permissions updated.');
                await loadEmployees();
            } catch (err) { showToast(err.message, 'error'); }
            return;
        }

        if (action.action === 'reset') {
            const result = await openEmployeeDialog({
                title: 'Reset employee password',
                subtitle: 'Share the temporary password securely. Existing sessions will be signed out.',
                submitLabel: 'Reset password',
                fields: [{ name: 'password', label: 'New temporary password', type: 'password', required: true, minLength: 12, help: 'At least 12 characters' }],
            });
            if (!result) return;
            try { await api(`/api/admin/employees/${id}/reset-password`, { method: 'POST', body: JSON.stringify({ password: result.password }) }); showToast('Password reset. The employee must sign in again.'); }
            catch (err) { showToast(err.message, 'error'); }
            return;
        }

        if (action.action === 'suspend' || action.action === 'activate') {
            const next = action.action === 'activate' ? 'active' : 'suspended';
            try { await api(`/api/admin/employees/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status: next }) }); showToast(next === 'active' ? 'Employee activated.' : 'Employee suspended.'); await loadEmployees(); }
            catch (err) { showToast(err.message, 'error'); }
            return;
        }

        if (action.action === 'archive') {
            const confirm = await openEmployeeDialog({
                title: 'Archive employee',
                subtitle: 'They will be signed out immediately and cannot log in again. Historical records remain intact.',
                submitLabel: 'Archive account',
                danger: true,
                fields: [{ name: 'confirm', label: 'Type ARCHIVE to confirm', value: '', required: true, placeholder: 'ARCHIVE' }],
            });
            if (!confirm || String(confirm.confirm).trim().toUpperCase() !== 'ARCHIVE') return;
            try { await api(`/api/admin/employees/${id}/archive`, { method: 'POST' }); showToast('Employee archived.'); await loadEmployees(); }
            catch (err) { showToast(err.message, 'error'); }
            return;
        }

        if (action.action === 'delete') {
            const confirm = await openEmployeeDialog({
                title: 'Delete employee permanently',
                subtitle: 'This only works when the employee has no linked records. If linked records exist, the system will refuse and you should archive/deactivate instead.',
                submitLabel: 'Delete permanently',
                danger: true,
                fields: [{ name: 'confirm', label: 'Type DELETE to confirm', value: '', required: true, placeholder: 'DELETE' }],
            });
            if (!confirm || String(confirm.confirm).trim().toUpperCase() !== 'DELETE') return;
            try { await api(`/api/admin/employees/${id}`, { method: 'DELETE' }); showToast('Employee deleted.'); await loadEmployees(); }
            catch (err) { showToast(err.message, 'error'); }
            return;
        }
    });
}

/* ===== Sessions & Devices ===== */
function sessionDeviceLabel(s) {
    return [s.deviceType, s.os, s.browser].filter((x) => x && x !== 'Unknown').join(' · ') || 'Unknown device';
}
function sessionStatusLabel(s) {
    if (s.status === 'active') return 'Active';
    if (s.status === 'logged_out') return 'Logged out';
    if (s.status === 'expired') return 'Expired';
    if (s.status === 'revoked') return 'Revoked';
    return escapeHtml(String(s.status || ''));
}
async function loadSessions() {
    if (!currentSession.isAdmin) return;
    const rows = $('#sessionRows');
    const eventRows = $('#loginEventRows');
    if (!rows) return;
    rows.innerHTML = '<tr><td colspan="6">Loading sessions...</td></tr>';
    if (eventRows) eventRows.innerHTML = '<tr><td colspan="4">Loading login history...</td></tr>';
    try {
        const [sessionData, eventData] = await Promise.all([
            api('/api/admin/sessions'),
            api('/api/admin/login-events'),
        ]);
        const sessions = sessionData.sessions || [];
        if ($('#sessionCount')) $('#sessionCount').textContent = `${sessions.filter((s) => s.status === 'active').length} active / ${sessions.length} total`;
        rows.innerHTML = sessions.length ? sessions.map((s) => {
            const who = s.email || (s.principalType === 'owner' ? 'Managing Director' : `Employee #${s.employeeId || ''}`);
            const statusClass = s.status === 'active' ? 'active' : s.status === 'revoked' ? 'warning' : 'inactive';
            return `<tr>
                <td><strong>${escapeHtml(who)}</strong><div class="muted small">${escapeHtml(s.role || s.principalType || '')}</div></td>
                <td>${escapeHtml(sessionDeviceLabel(s))}${s.ipAddress ? `<div class="muted small">${escapeHtml(s.ipAddress)}</div>` : ''}</td>
                <td class="muted small">${escapeHtml(s.createdAt || '')}</td>
                <td class="muted small">${escapeHtml(s.lastSeenAt || '')}</td>
                <td><span class="status-pill status-${statusClass}">${sessionStatusLabel(s)}</span>${s.current ? '<div class="muted small">This device</div>' : ''}</td>
                <td>${s.status === 'active' ? `<div class="inline-actions">${s.current ? '<span class="muted small">Current session</span>' : `<button class="btn-ghost btn-sm session-revoke" data-session-id="${Number(s.id)}">Revoke device</button>`}${s.employeeId ? `<button class="btn-ghost btn-sm session-revoke-all" data-employee-id="${Number(s.employeeId)}">Revoke all</button>` : ''}</div>` : '-'}</td>
            </tr>`;
        }).join('') : '<tr><td colspan="6">No login sessions recorded yet.</td></tr>';

        const events = eventData.events || [];
        if ($('#loginEventCount')) $('#loginEventCount').textContent = `${events.length} recent events`;
        if (eventRows) eventRows.innerHTML = events.length ? events.map((e) => `<tr>
            <td>${escapeHtml(e.email || (e.principalType === 'owner' ? 'Managing Director' : 'Unknown'))}</td>
            <td><span class="status-pill status-${e.success ? 'active' : 'warning'}">${e.success ? 'Success' : 'Failed'}</span>${e.failureReason ? `<div class="muted small">${escapeHtml(e.failureReason)}</div>` : ''}</td>
            <td>${escapeHtml(sessionDeviceLabel(e))}</td>
            <td class="muted small">${escapeHtml(e.createdAt || '')}</td>
        </tr>`).join('') : '<tr><td colspan="4">No login events yet.</td></tr>';
    } catch (err) {
        rows.innerHTML = `<tr><td colspan="6" class="error-text">${escapeHtml(err.message || 'Could not load sessions')}</td></tr>`;
    }
}

async function openMyDevicesDialog() {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.innerHTML = `<div class="modal modal-md">
        <div class="modal-header"><div><h3>My active devices</h3><p class="muted small">Sessions signed in with your employee account.</p></div><button type="button" class="modal-close" aria-label="Close"><i class="fas fa-xmark"></i></button></div>
        <div class="modal-body"><div id="myDevicesList" class="muted">Loading…</div></div>
        <div class="modal-footer"><button type="button" class="btn-ghost" data-cancel>Close</button><button type="button" class="btn-danger" id="myDevicesRevokeAll">Sign out all my devices</button></div>
    </div>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    const cleanup = () => { document.removeEventListener('keydown', onKey); close(); };
    overlay.querySelector('.modal-close').addEventListener('click', cleanup);
    overlay.querySelector('[data-cancel]').addEventListener('click', cleanup);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(); });
    overlay.querySelector('#myDevicesRevokeAll').addEventListener('click', async () => {
        try {
            await api('/api/admin/my-sessions/revoke-all', { method: 'POST' });
            cleanup();
            showToast('Signed out from all devices.');
            $('#loginScreen').style.display = 'flex';
            $('#dashboard').style.display = 'none';
        } catch (err) { showToast(err.message, 'error'); }
    });
    try {
        const { sessions = [] } = await api('/api/admin/my-sessions');
        const active = sessions.filter((s) => s.status === 'active');
        const list = overlay.querySelector('#myDevicesList');
        if (list) list.innerHTML = active.length ? active.map((s) => `<div class="my-device-row">
            <strong>${escapeHtml(sessionDeviceLabel(s))}</strong>${s.current ? ' <span class="muted small">(this device)</span>' : ''}
            <div class="muted small">Signed in ${escapeHtml(s.createdAt || '')} · Last seen ${escapeHtml(s.lastSeenAt || '')}</div>
        </div>`).join('') : 'No active sessions found.';
    } catch (err) {
        const list = overlay.querySelector('#myDevicesList');
        if (list) list.textContent = err.message || 'Could not load your devices.';
    }
}

function initSessions() {
    $('#myDevicesBtn')?.addEventListener('click', openMyDevicesDialog);
    $('#sessionsRefresh')?.addEventListener('click', loadSessions);
    $('#sessionRows')?.addEventListener('click', async (event) => {
        const one = event.target.closest('.session-revoke');
        const all = event.target.closest('.session-revoke-all');
        try {
            if (one) {
                await api(`/api/admin/sessions/${Number(one.dataset.sessionId)}/revoke`, { method: 'POST' });
                showToast('Device session revoked.');
            } else if (all) {
                await api(`/api/admin/employees/${Number(all.dataset.employeeId)}/revoke-sessions`, { method: 'POST' });
                showToast('All sessions revoked for employee.');
            } else return;
            await loadSessions();
        } catch (err) { showToast(err.message, 'error'); }
    });
}

/* ===== Owner Approval Center ===== */
async function loadOwnerApprovals() {
    if (!currentSession.isAdmin) return;
    const customerRows = $('#approvalCustomerRows');
    if (!customerRows) return;
    const financeRows = $('#approvalFinanceRows');
    const referralRows = $('#approvalReferralRows');
    const loanRows = $('#approvalLoanRows');
    for (const node of [customerRows, financeRows, referralRows, loanRows]) if (node) node.innerHTML = '<tr><td colspan="5">Loading…</td></tr>';
    try {
        const { approvals = {}, counts = {} } = await api('/api/owner-approvals');
        const customers = approvals.customers || [];
        const cases = approvals.commissionCases || [];
        const referrals = approvals.referrals || [];
        const loans = approvals.loans || [];
        if ($('#approvalCustomerCount')) $('#approvalCustomerCount').textContent = `${counts.customers || 0} awaiting review`;
        if ($('#approvalFinanceCount')) $('#approvalFinanceCount').textContent = `${counts.commissionCases || 0} awaiting terms approval`;
        customerRows.innerHTML = customers.length ? customers.map(c => `<tr>
            <td><strong>${escapeHtml(c.name)}</strong><div class="muted small">${escapeHtml(c.phone || 'No phone')}</div></td>
            <td>${escapeHtml(c.source_type || 'unknown')}<div class="muted small">${escapeHtml(c.referrer_name || c.source_name || 'No referrer declared')}</div></td>
            <td><span class="status-pill">${escapeHtml(c.source_review_status || 'pending')}</span></td>
            <td>${c.showroom_help_approved_at ? (c.showroom_help_required ? 'Approved: required' : 'Approved: not required') : 'Not reviewed'}</td>
            <td><button class="btn-primary btn-sm" data-owner-customer-review="${Number(c.id)}" data-source-status="${escapeHtml(c.source_review_status || 'pending')}" data-showroom-reviewed="${c.showroom_help_approved_at ? '1' : '0'}">Review customer</button></td>
        </tr>`).join('') : '<tr><td colspan="5">No customer decisions are waiting.</td></tr>';
        financeRows.innerHTML = cases.length ? cases.map(c => `<tr><td><strong>${escapeHtml(c.customer_name)}</strong><div class="muted small">${escapeHtml(c.vehicle_description)}</div></td><td>${escapeHtml(c.referrer_name || 'No referrer')}</td><td>${c.expected_commission_rwf == null ? 'Not set' : `${Number(c.expected_commission_rwf).toLocaleString()} RWF`}</td><td><button class="btn-primary btn-sm" data-finance-approve="${Number(c.id)}">Set &amp; approve terms</button></td></tr>`).join('') : '<tr><td colspan="4">No commission terms are waiting.</td></tr>';
        referralRows.innerHTML = referrals.length ? referrals.map(r => `<tr><td>${escapeHtml(r.customer_name)}</td><td>${escapeHtml(r.dealer_name)}</td><td>${escapeHtml(r.referral_code)}</td><td><span class="status-pill">${escapeHtml(r.status)}</span></td><td>${escapeHtml(r.created_at || '')}</td></tr>`).join('') : '<tr><td colspan="5">No showroom referral milestones to review.</td></tr>';
        loanRows.innerHTML = loans.length ? loans.map(l => `<tr><td>${escapeHtml(l.customer_name)}<div class="muted small">${escapeHtml(l.vehicle_description)}</div></td><td>${escapeHtml(l.bank_name)}</td><td>${Number(l.requested_amount_rwf || 0).toLocaleString()} RWF</td><td>${l.approved_amount_rwf == null ? '—' : `${Number(l.approved_amount_rwf).toLocaleString()} RWF`}</td><td><span class="status-pill">${escapeHtml(l.status)}</span></td></tr>`).join('') : '<tr><td colspan="5">No recent bank decisions recorded.</td></tr>';
    } catch (err) {
        customerRows.innerHTML = `<tr><td colspan="5" class="error-text">${escapeHtml(err.message || 'Could not load owner approvals')}</td></tr>`;
    }
}
function initOwnerApprovals() {
    $('#approvalsRefresh')?.addEventListener('click', loadOwnerApprovals);
    $('#approvalCustomerRows')?.addEventListener('click', async event => {
        const button = event.target.closest('[data-owner-customer-review]');
        if (!button) return;
        const id = Number(button.dataset.ownerCustomerReview);
        const sourceStatus = button.dataset.sourceStatus;
        let sourceDecision;
        if (sourceStatus !== 'approved' && sourceStatus !== 'rejected') {
            const answer = prompt('Verify customer source: enter approved or rejected', 'approved');
            if (!answer) return;
            sourceDecision = answer.trim().toLowerCase();
            if (!['approved','rejected'].includes(sourceDecision)) return showToast('Enter approved or rejected', 'error');
        }
        let showroomHelpRequired;
        if (button.dataset.showroomReviewed !== '1') {
            const answer = prompt('Does this customer genuinely need showroom assistance? Enter yes or no', 'no');
            if (answer === null) return;
            const normalized = answer.trim().toLowerCase();
            if (!['yes','no'].includes(normalized)) return showToast('Enter yes or no', 'error');
            showroomHelpRequired = normalized === 'yes';
        }
        try {
            await api(`/api/customers/${id}/owner-approval`, { method:'PATCH', body:JSON.stringify({ sourceDecision, showroomHelpRequired, note:'Owner Approval Center decision' }) });
            await loadOwnerApprovals(); showToast('Owner decision saved.');
        } catch (err) { showToast(err.message || 'Could not save owner decision', 'error'); }
    });
}

/* ===== Finance Desk ===== */
async function loadFinanceDesk() {
    if (!currentSession.isAdmin) return;
    const caseRows = $('#financeCaseRows');
    const payoutRows = $('#financePayoutRows');
    if (!caseRows || !payoutRows) return;
    caseRows.innerHTML = '<tr><td colspan="7">Loading…</td></tr>';
    payoutRows.innerHTML = '<tr><td colspan="6">Loading…</td></tr>';
    try {
        const [caseData, payoutData, customerData] = await Promise.all([
            api('/api/finance/cases'), api('/api/finance/payouts'), api('/api/customers')
        ]);
        const cases = caseData.cases || [];
        const payouts = payoutData.payouts || [];
        const customers = customerData.customers || [];
        if ($('#financeCaseCount')) $('#financeCaseCount').textContent = `${cases.length} case${cases.length === 1 ? '' : 's'}`;
        const approvedCustomers = customers.filter(c => c.sourceReviewStatus === 'approved');
        const customerSelect = $('#financeCustomerId');
        if (customerSelect) customerSelect.innerHTML = '<option value="">Select owner-approved customer</option>' + approvedCustomers.map(c => `<option value="${Number(c.id)}">${escapeHtml(c.name)} · ${escapeHtml(c.phone || 'No phone')}</option>`).join('');
        const receiptSelect = $('#financeReceiptCaseId');
        if (receiptSelect) receiptSelect.innerHTML = '<option value="">Select approved case</option>' + cases.filter(c => c.owner_approved_at && c.status !== 'received').map(c => `<option value="${Number(c.id)}">${escapeHtml(c.customer_name)} · ${escapeHtml(c.vehicle_description)}</option>`).join('');
        caseRows.innerHTML = cases.length ? cases.map(c => {
            const terms = c.owner_approved_at ? `${Number(c.partner_share_pct || 0)}% showroom · ${c.referrer_compensation_type === 'percentage_of_net' ? `${Number(c.referrer_share_pct || 0)}% referrer net` : c.referrer_compensation_type === 'fixed_total' ? `${Number(c.referrer_fixed_rwf || 0).toLocaleString()} RWF fixed` : 'No referrer share'}` : 'Awaiting owner approval';
            return `<tr><td><strong>${escapeHtml(c.customer_name)}</strong><div class="muted small">${escapeHtml(c.vehicle_description)}</div></td><td>${escapeHtml(c.dealer_name || '—')}</td><td>${c.expected_commission_rwf == null ? '—' : `${Number(c.expected_commission_rwf).toLocaleString()} RWF`}</td><td>${Number(c.received_rwf || 0).toLocaleString()} RWF</td><td>${escapeHtml(terms)}</td><td><span class="status-pill">${escapeHtml(c.status)}</span></td><td>${!c.owner_approved_at ? `<button class="btn-ghost btn-sm" data-finance-approve="${Number(c.id)}">Approve terms</button>` : 'Approved'}</td></tr>`;
        }).join('') : '<tr><td colspan="7">No commission cases yet.</td></tr>';
        payoutRows.innerHTML = payouts.length ? payouts.map(p => `<tr><td>${escapeHtml(p.recipient_name)}</td><td>${escapeHtml(p.customer_name)}</td><td>${escapeHtml(p.payout_type)}</td><td>${Number(p.amount_rwf).toLocaleString()} RWF</td><td><span class="status-pill">${escapeHtml(p.status)}</span></td><td>${p.status === 'pending' ? `<button class="btn-ghost btn-sm" data-payout-approve="${Number(p.id)}">Approve</button>` : p.status === 'approved' ? `<button class="btn-primary btn-sm" data-payout-paid="${Number(p.id)}">Mark paid</button>` : '—'}</td></tr>`).join('') : '<tr><td colspan="6">No payouts recorded.</td></tr>';
    } catch (err) {
        caseRows.innerHTML = `<tr><td colspan="7" class="error-text">${escapeHtml(err.message || 'Could not load finance cases')}</td></tr>`;
        payoutRows.innerHTML = '<tr><td colspan="6">Finance payouts unavailable.</td></tr>';
    }
}
function initFinanceDesk() {
    $('#financeRefresh')?.addEventListener('click', loadFinanceDesk);
    $('#financeCaseForm')?.addEventListener('submit', async e => {
        e.preventDefault(); const form = e.currentTarget; const status = $('#financeCaseStatus');
        const fd = new FormData(form); const body = Object.fromEntries(fd.entries());
        for (const key of ['customerId','dealerId','salePriceRwf','expectedCommissionRwf']) body[key] = body[key] ? Number(body[key]) : null;
        try { await api('/api/finance/cases', { method:'POST', body:JSON.stringify(body) }); form.reset(); status.textContent = 'Commission case created. Approve terms before recording receipts.'; await loadFinanceDesk(); }
        catch (err) { status.textContent = err.message || 'Could not create case'; }
    });
    $('#financeReceiptForm')?.addEventListener('submit', async e => {
        e.preventDefault(); const form=e.currentTarget; const status=$('#financeReceiptStatus'); const fd=new FormData(form); const body=Object.fromEntries(fd.entries());
        body.amountRwf=Number(body.amountRwf);
        try { await api(`/api/finance/cases/${Number(body.caseId)}/receipts`, { method:'POST', body:JSON.stringify(body) }); form.reset(); status.textContent='Receipt recorded; generated payouts are awaiting approval.'; await loadFinanceDesk(); }
        catch(err) { status.textContent=err.message || 'Could not record receipt'; }
    });
    document.addEventListener('click', async e => {
        const approveCase=e.target.closest('[data-finance-approve]');
        const approvePay=e.target.closest('[data-payout-approve]');
        const paid=e.target.closest('[data-payout-paid]');
        try {
            if (approveCase) {
                const compensationType=prompt('Referrer compensation: none, percentage_of_net, or fixed_total','none');
                if (!compensationType) return;
                const partnerShareInput=prompt('Set this case’s showroom partner share percentage (0–100). Enter 0 if no showroom share applies.');
                if(partnerShareInput===null || partnerShareInput.trim()==='') return;
                const partnerSharePct=Number(partnerShareInput);
                if(!Number.isInteger(partnerSharePct) || partnerSharePct<0 || partnerSharePct>100){ showToast('Enter a whole percentage from 0 to 100.','error'); return; }
                const body={compensationType,partnerSharePct,agreementNote:'Owner-approved in Finance Desk'};
                if(compensationType==='percentage_of_net') body.sharePct=Number(prompt('Referrer percentage of net after showroom share','0'));
                if(compensationType==='fixed_total') body.fixedAmountRwf=Number(prompt('Fixed referrer amount (RWF)','0'));
                await api(`/api/finance/cases/${Number(approveCase.dataset.financeApprove)}/owner-approval`,{method:'PATCH',body:JSON.stringify(body)});
                await loadFinanceDesk(); showToast('Commission terms approved.');
            } else if (approvePay) {
                await api(`/api/finance/payouts/${Number(approvePay.dataset.payoutApprove)}`,{method:'PATCH',body:JSON.stringify({action:'approve'})});
                await loadFinanceDesk(); showToast('Payout approved.');
            } else if (paid) {
                const paymentReference=prompt('Enter payment reference'); if(!paymentReference) return;
                await api(`/api/finance/payouts/${Number(paid.dataset.payoutPaid)}`,{method:'PATCH',body:JSON.stringify({action:'mark_paid',paymentReference})});
                await loadFinanceDesk(); showToast('Payout marked as paid.');
            }
        } catch(err) { showToast(err.message || 'Finance action failed','error'); }
    });
}

/* ===== Bank Loan Management ===== */
async function loadLoans() {
    if (!currentSession.isAdmin) return;
    const rows = $('#loanRows'); if (!rows) return;
    rows.innerHTML = '<tr><td colspan="7">Loading…</td></tr>';
    try {
        const [data, customersData] = await Promise.all([api('/api/loans'), api('/api/customers')]);
        const loans = data.loans || []; const customers = customersData.customers || [];
        if ($('#loanCount')) $('#loanCount').textContent = `${loans.length} application${loans.length === 1 ? '' : 's'}`;
        const select = $('#loanCustomerId');
        if (select) select.innerHTML = '<option value="">Select customer</option>' + customers.map(c => `<option value="${Number(c.id)}">${escapeHtml(c.name)} · ${escapeHtml(c.phone || 'No phone')}</option>`).join('');
        rows.innerHTML = loans.length ? loans.map(l => `<tr><td><strong>${escapeHtml(l.customer_name)}</strong><div class="muted small">${escapeHtml(l.vehicle_description)}</div></td><td>${escapeHtml(l.bank_name)}</td><td>${Number(l.requested_amount_rwf).toLocaleString()} RWF</td><td>${l.approved_amount_rwf == null ? '—' : `${Number(l.approved_amount_rwf).toLocaleString()} RWF`}</td><td>${escapeHtml(l.next_followup_at || '—')}</td><td><span class="status-pill">${escapeHtml(l.status)}</span></td><td><button class="btn-ghost btn-sm" data-loan-status="${Number(l.id)}">Update status</button> <button class="btn-ghost btn-sm" data-loan-commission="${Number(l.id)}" data-loan-customer="${Number(l.customer_id)}">Create commission case</button></td></tr>`).join('') : '<tr><td colspan="7">No loan applications yet.</td></tr>';
    } catch (err) { rows.innerHTML = `<tr><td colspan="7" class="error-text">${escapeHtml(err.message || 'Could not load loan applications')}</td></tr>`; }
}
function initLoans() {
    $('#loansRefresh')?.addEventListener('click', loadLoans);
    $('#loanCreateForm')?.addEventListener('submit', async e => {
        e.preventDefault(); const form=e.currentTarget; const status=$('#loanCreateStatus'); const body=Object.fromEntries(new FormData(form).entries());
        for (const key of ['customerId','requestedAmountRwf','depositAmountRwf','termMonths','assignedEmployeeId']) body[key]=body[key] === '' ? null : Number(body[key]);
        try { await api('/api/loans',{method:'POST',body:JSON.stringify(body)}); form.reset(); status.textContent='Loan application created.'; await loadLoans(); }
        catch(err) { status.textContent=err.message || 'Could not create loan application'; }
    });
    $('#loanRows')?.addEventListener('click', async e => {
        const button=e.target.closest('[data-loan-status]'); if(!button)return;
        const status=prompt('Enter status: draft, submitted, under_review, approved, rejected, disbursed, withdrawn','under_review'); if(!status)return;
        const body={status};
        if(status==='approved') { const amount=prompt('Approved amount (RWF)'); if(amount===null)return; body.approvedAmountRwf=Number(amount); }
        if(status==='rejected') { const reason=prompt('Bank rejection reason'); if(!reason)return; body.rejectionReason=reason; }
        try { await api(`/api/loans/${Number(button.dataset.loanStatus)}/status`,{method:'PATCH',body:JSON.stringify(body)}); await loadLoans(); showToast('Loan status updated.'); }
        catch(err) { showToast(err.message || 'Could not update loan status','error'); }
    });
    $('#loanRows')?.addEventListener('click', async e => {
        const btn = e.target.closest('[data-loan-commission]'); if (!btn) return;
        const loanId = Number(btn.dataset.loanCommission);
        const customerId = Number(btn.dataset.loanCustomer);
        const vehicle = prompt('Vehicle description for the commission case'); if (vehicle === null) return;
        const salePrice = prompt('Sale price (RWF, optional)'); if (salePrice === null) return;
        const expected = prompt('Expected commission (RWF, optional)'); if (expected === null) return;
        const body = { customerId, vehicleDescription: vehicle || 'Vehicle from loan', loanId };
        if (salePrice.trim()) body.salePriceRwf = Number(salePrice);
        if (expected.trim()) body.expectedCommissionRwf = Number(expected);
        try { await api('/api/finance/cases', { method:'POST', body:JSON.stringify(body) }); showToast('Commission case created from loan.'); await loadFinanceDesk(); }
        catch (err) { showToast(err.message || 'Could not create commission case','error'); }
    });
}


async function loadWhatsAppInbox() {
    const rows = $('#waMessageRows');
    const status = $('#waConnectionStatus');
    const dot = $('#waConnectionDot');
    const details = $('#waConnectionDetails');
    try {
        const [connection, history] = await Promise.all([
            api('/api/whatsapp/status'),
            api('/api/whatsapp/messages?limit=200' + ($('#waPhoneFilter')?.value.trim() ? '&phone=' + encodeURIComponent($('#waPhoneFilter').value.trim()) : ''))
        ]);
        const ready = Boolean(connection.configured && connection.signatureConfigured);
        if (status) { status.textContent = ready ? 'Connected' : 'Needs setup'; status.className = 'status-pill ' + (ready ? 'status-active' : 'status-pending'); }
        if (dot) dot.className = 'wa-connection-dot ' + (ready ? 'ok' : 'warn');
        if (details) details.textContent = connection.missing?.length ? 'Missing server settings: ' + connection.missing.join(', ') : 'Meta Cloud API credentials are present. Webhook signature verification is enabled.';
        const diagnostics = $('#waDiagnostics');
        // Keep setup warnings inside Diagnostics panel (gear button). Do not auto-open a banner.
        if (diagnostics && ready) diagnostics.open = false;
        const messages = history.messages || [];
        await loadAmbiguousWebhookEvents();
        if (rows) rows.innerHTML = messages.length ? messages.map(m => '<tr><td>' + escapeHtml(new Date(m.createdAt).toLocaleString()) + '</td><td>' + escapeHtml(m.phone) + '</td><td>' + (m.direction === 'inbound' ? 'Incoming' : 'Outgoing') + '</td><td class="wa-message-cell">' + escapeHtml(m.body) + '</td><td>' + escapeHtml(m.deliveryStatus) + '</td></tr>').join('') : '<tr><td colspan="5">No WhatsApp messages recorded yet.</td></tr>';
    } catch (err) {
        if (rows) rows.innerHTML = '<tr><td colspan="5">' + escapeHtml(err.message || 'Could not load WhatsApp inbox') + '</td></tr>';
        if (status) status.textContent = 'Unavailable';
        if (dot) dot.className = 'wa-connection-dot warn';
    }
    if (selectedWhatsAppConversation) enableWhatsAppComposer();
    else disableWhatsAppComposer();
    ensureWhatsAppRealtime();
}

function disableWhatsAppComposer() {
    const input = $('#waReplyInput');
    const btn = $('#waReplyBtn');
    const templateBtn = $('#waSendTemplateBtn');
    const tpl = $('#waReplyTemplate');
    const params = $('#waReplyTemplateParams');
    const takeover = $('#waTakeoverBtn');
    const resume = $('#waResumeAiBtn');
    if (input) { input.disabled = true; input.placeholder = 'Select a conversation to reply'; input.value = ''; }
    if (btn) btn.disabled = true;
    if (templateBtn) templateBtn.disabled = true;
    if (tpl) tpl.disabled = true;
    if (params) { params.disabled = true; params.value = ''; }
    if (takeover) takeover.disabled = true;
    if (resume) resume.disabled = true;
    const title = $('#waThreadTitle'); if (title) title.textContent = 'Select a conversation';
    const subtitle = $('#waThreadSubtitle'); if (subtitle) subtitle.textContent = 'Choose a customer to view messages';
    const meta = $('#waThreadMeta'); if (meta) { meta.innerHTML = ''; meta.style.display = 'none'; }
    const avatar = $('#waThreadAvatar'); if (avatar) avatar.textContent = '?';
    const handling = $('#waHandlingStatus'); if (handling) { handling.textContent = 'AI handling'; handling.className = 'status-pill wa-handling-pill is-ai'; }
    const thread = $('#waThread');
    if (thread) thread.innerHTML = '<div class="wa-thread-empty"><i class="fab fa-whatsapp" aria-hidden="true"></i><strong>No conversation selected</strong><span>Choose a customer on the left to read the thread and reply.</span></div>';
    const details = $('#waCustomerDetails'); if (details) details.innerHTML = '<span class="settings-status">Select a conversation to view details.</span>';
    const notes = $('#waConversationNotes'); if (notes) notes.innerHTML = '';
    const history = $('#waTransferHistory'); if (history) history.innerHTML = '';
}

function enableWhatsAppComposer() {
    const input = $('#waReplyInput');
    const btn = $('#waReplyBtn');
    const templateBtn = $('#waSendTemplateBtn');
    const tpl = $('#waReplyTemplate');
    const params = $('#waReplyTemplateParams');
    if (input) { input.disabled = false; input.placeholder = 'Reply to customer'; }
    if (btn) btn.disabled = false;
    if (templateBtn) templateBtn.disabled = false;
    if (tpl) tpl.disabled = false;
    if (params) params.disabled = false;
}

function syncWhatsAppHandlingButtons(mode) {
    const takeover = $('#waTakeoverBtn');
    const resume = $('#waResumeAiBtn');
    if (takeover) takeover.disabled = mode === 'human';
    if (resume) resume.disabled = mode !== 'human';
    const handling = $('#waHandlingStatus');
    if (handling) {
        const human = mode === 'human';
        handling.textContent = human ? 'Human handling' : 'AI handling';
        handling.className = 'status-pill wa-handling-pill ' + (human ? 'is-human' : 'is-ai');
    }
    const handover = $('#waHandoverText');
    if (handover) handover.textContent = mode === 'human' ? 'A staff member is handling this conversation. AI replies are paused until someone resumes AI.' : 'AI is handling this conversation. Take over when a human needs to reply manually.';
}

async function loadAmbiguousWebhookEvents() {
    const box = $('#waWebhookReviewEvents');
    if (!box || !currentSession.isAdmin) return;
    try {
        const data = await api('/api/whatsapp/webhook-events/ambiguous');
        const events = data.events || [];
        box.innerHTML = events.length ? events.map((event) => '<div class="list-row"><div class="row-main"><div class="row-title">Webhook event #' + Number(event.id) + ' - ' + escapeHtml(event.status) + '</div><div class="row-meta">Received ' + escapeHtml(event.receivedAt || '') + ' - Attempts ' + Number(event.attempts || 0) + '</div><div class="muted small">' + escapeHtml(event.errorMessage || 'Processing outcome unknown') + '</div></div><div class="row-actions"><button type="button" class="btn-ghost btn-sm" data-wa-event-review="' + Number(event.id) + '">Mark reviewed</button></div></div>').join('') : '<span class="settings-status">No webhook events require review.</span>';
        box.querySelectorAll('[data-wa-event-review]').forEach((button) => button.addEventListener('click', async () => {
            const note = prompt('Record how you reviewed this event. Do not choose resend unless you have independently confirmed the previous reply was not sent.', 'Checked WhatsApp inbox and Meta delivery status; handled manually');
            if (!note?.trim()) return;
            try {
                await api('/api/whatsapp/webhook-events/' + Number(button.dataset.waEventReview) + '/review', { method: 'POST', body: JSON.stringify({ note }) });
                showToast('Webhook event marked reviewed. No message was resent.');
                await loadAmbiguousWebhookEvents();
            } catch (err) { showToast(err.message || 'Could not review webhook event', 'error'); }
        }));
    } catch (err) {
        box.innerHTML = '<span class="settings-status error">' + escapeHtml(err.message || 'Could not load webhook review events') + '</span>';
    }
    const manualBox = $('#waManualSendReviewEvents');
    if (!manualBox || !currentSession.isAdmin) return;
    try {
        const data = await api('/api/whatsapp/manual-sends/ambiguous');
        const events = data.events || [];
        manualBox.innerHTML = events.length ? events.map((event) => '<div class="list-row"><div class="row-main"><div class="row-title">Manual ' + escapeHtml(event.messageType) + ' send #' + Number(event.id) + ' - ' + escapeHtml(event.status) + '</div><div class="row-meta">Conversation #' + Number(event.conversationId) + ' - ' + escapeHtml(event.recipientPhone) + ' - ' + escapeHtml(event.createdAt || '') + '</div><div class="muted small">' + escapeHtml(event.errorMessage || 'Delivery outcome unknown') + (event.wamid ? ' - Meta ID ' + escapeHtml(event.wamid) : '') + '</div></div><div class="row-actions"><button type="button" class="btn-ghost btn-sm" data-wa-manual-review="' + Number(event.id) + '">Mark reviewed</button></div></div>').join('') : '<span class="settings-status">No manual sends require review.</span>';
        manualBox.querySelectorAll('[data-wa-manual-review]').forEach((button) => button.addEventListener('click', async () => {
            const note = prompt('Record how you verified this manual send. Marking reviewed does not resend it.', 'Checked WhatsApp conversation and Meta delivery status');
            if (!note?.trim()) return;
            try {
                await api('/api/whatsapp/manual-sends/' + Number(button.dataset.waManualReview) + '/review', { method: 'POST', body: JSON.stringify({ note }) });
                showToast('Manual send marked reviewed. No message was resent.');
                await loadAmbiguousWebhookEvents();
            } catch (err) { showToast(err.message || 'Could not review manual send', 'error'); }
        }));
    } catch (err) {
        manualBox.innerHTML = '<span class="settings-status error">' + escapeHtml(err.message || 'Could not load manual send review events') + '</span>';
    }
}

let selectedWhatsAppConversation = null;
let waConversationListToken = 0;
let waSelectedConversationToken = 0;
let waConversationFilter = 'all';
let waConversationSearch = '';
let waConversationOffset = 0;
const waConversationPageSize = 50;
let waConversationsCache = [];
let waConversationsHasMore = true;
let waConversationsLoadingMore = false;
let waConversationsObserver = null;
let waConversationsSentinel = null;
let waLastConversationsSignature = '';
let waLastThreadSignature = '';
let waThreadRefreshToken = 0;
let waReplyToMessage = null; // {id, wamid, preview, direction, messageType}
let waPendingAttachment = null; // {file, url, kind}
let waLabelsCache = [];
const WA_CACHE_TTL_MS = 60000; // 60s: fresh enough for admin state; manual refresh/mutations bypass.
let waNumbersCache = null; // { numbers, employees, fetchedAt }
let waNumbersInflight = null;
let waNumbersRequestToken = 0;
let waTemplatesCache = null; // { templates, fetchedAt }
let waTemplatesInflight = null;
let waTemplatesRequestToken = 0;
let waLabelFilterId = '';
const WA_SELECTED_CONVERSATION_KEY = 'waSelectedConversation';

function readStoredWhatsAppConversation() {
    try { const id = Number(sessionStorage.getItem(WA_SELECTED_CONVERSATION_KEY)); return Number.isSafeInteger(id) && id > 0 ? id : null; } catch (_) { return null; }
}
function storeWhatsAppConversation(id) {
    try { if (id) sessionStorage.setItem(WA_SELECTED_CONVERSATION_KEY, String(id)); else sessionStorage.removeItem(WA_SELECTED_CONVERSATION_KEY); } catch (_) {}
}

function selectStoredOrFirstWhatsAppConversation() {
    if (selectedWhatsAppConversation) return;
    const view = document.getElementById('view-whatsapp');
    if (!view || view.hidden) return;
    const stored = readStoredWhatsAppConversation();
    const storedConversation = stored ? waConversationsCache.find((c) => Number(c.id) === stored) : null;
    if (storedConversation) { loadWhatsAppConversation(stored, { markRead: true, persist: true }); return; }
    const first = waConversationsCache[0];
    if (first) loadWhatsAppConversation(Number(first.id), { markRead: false, persist: false });
}

function whatsAppShortTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const now = new Date();
    if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
function whatsAppDayLabel(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const now = new Date();
    if (date.toDateString() === now.toDateString()) return 'Today';
    const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
    const options = { weekday: 'short', month: 'short', day: 'numeric' };
    if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric';
    return date.toLocaleDateString([], options);
}
function whatsAppDeliveryMeta(status) {
    const value = String(status || '').toLowerCase();
    if (['failed', 'error', 'undelivered'].includes(value)) return { icon: 'fa-circle-exclamation', label: 'Failed', failed: true };
    if (value === 'read') return { icon: 'fa-check-double', label: 'Read', read: true };
    if (value === 'delivered') return { icon: 'fa-check-double', label: 'Delivered' };
    if (['sent', 'accepted', 'received'].includes(value)) return { icon: 'fa-check', label: value === 'received' ? 'Received' : 'Sent' };
    if (['pending', 'queued', 'sending'].includes(value)) return { icon: 'fa-clock', label: 'Pending' };
    return { icon: 'fa-check', label: value ? value.replace(/_/g, ' ') : 'Sent' };
}
function setWhatsAppConversationSelection(id) {
    const target = Number(id);
    document.querySelectorAll('[data-wa-conversation]').forEach((row) => {
        const selected = Number(row.dataset.waConversation) === target;
        row.classList.toggle('is-selected', selected);
        row.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
}
function markWhatsAppConversationRead(id) {
    const cached = waConversationsCache.find((c) => Number(c.id) === Number(id));
    if (cached && Number(cached.unreadCount || 0) !== 0) { cached.unreadCount = 0; renderWhatsAppConversationView(); return; }
    const row = document.querySelector('[data-wa-conversation="' + Number(id) + '"]');
    if (!row) return;
    row.classList.remove('is-unread');
    row.querySelector('.wa-unread-badge')?.remove();
}
function whatsAppEmptyState(icon, title, text) {
    return '<div class="wa-thread-empty"><i class="fas ' + escapeHtml(icon) + '" aria-hidden="true"></i><strong>' + escapeHtml(title) + '</strong><span>' + escapeHtml(text) + '</span></div>';
}
function whatsAppConversationsSignature(conversations) {
    return JSON.stringify(conversations.map((c) => [c.id, c.updatedAt, c.unreadCount, c.handlingMode, c.status, c.lastMessagePreview, c.customerName, c.assignedEmployeeName, c.employeeId, (c.labels||[]).map((l)=>l.id).join(',')]));
}
function waFilteredConversations() {
    let conversations = waConversationsCache.slice();
    if (waConversationSearch.trim()) {
        const q = waConversationSearch.trim().toLowerCase();
        conversations = conversations.filter((c) => String(c.customerPhone || '').toLowerCase().includes(q) || String(c.customerName || '').toLowerCase().includes(q));
    }
    if (waConversationFilter === 'unread') conversations = conversations.filter((c) => Number(c.unreadCount || 0) > 0);
    else if (waConversationFilter === 'assigned') conversations = conversations.filter((c) => c.employeeId && Number(c.employeeId) === Number(currentSession?.employee?.id || 0));
    else if (waConversationFilter === 'ai') conversations = conversations.filter((c) => (c.handlingMode || 'ai') !== 'human');
    else if (waConversationFilter === 'human') conversations = conversations.filter((c) => c.handlingMode === 'human');
    if (waLabelFilterId) {
        const lid = Number(waLabelFilterId);
        conversations = conversations.filter((c) => Array.isArray(c.labels) && c.labels.some((l) => Number(l.id) === lid));
    }
    return conversations;
}
function clearWhatsAppReplyTarget() {
    waReplyToMessage = null;
    const ctx = $('#waReplyContext');
    if (ctx) { ctx.innerHTML = ''; ctx.hidden = true; }
    const bar = $('#waReplyContextBar');
    if (bar) { bar.innerHTML = ''; bar.hidden = true; }
}
function setWhatsAppReplyTarget(message) {
    const preview = message.body || (message.mediaFilename ? message.mediaFilename : '[Original message unavailable]');
    waReplyToMessage = {
        id: Number(message.id),
        wamid: message.wamid || message.replyToWamid || null,
        preview: String(preview),
        direction: message.direction || '',
        messageType: message.messageType || 'text'
    };
    const html = '<span class="wa-reply-context-text"><i class="fas fa-reply" aria-hidden="true"></i> <span class="wa-reply-context-preview">' + escapeHtml(String(preview).slice(0, 120)) + '</span></span>'
        + '<button type="button" class="wa-reply-cancel" data-wa-clear-reply aria-label="Cancel reply">&times;</button>';
    const ctx = $('#waReplyContext');
    if (ctx) { ctx.innerHTML = html; ctx.hidden = false; }
    const bar = $('#waReplyContextBar');
    if (bar) { bar.innerHTML = html; bar.hidden = false; }
}
function waDetectMediaKind(file) {
    const type = String((file && file.type) || '').toLowerCase();
    if (type.startsWith('image/')) return 'image';
    if (type.startsWith('audio/')) return 'audio';
    const name = String((file && file.name) || '').toLowerCase();
    const dot = name.lastIndexOf('.');
    const ext = dot >= 0 ? name.slice(dot) : '';
    const imageExt = ['.jpg', '.jpeg', '.png', '.webp'];
    const audioExt = ['.ogg', '.mp3', '.m4a', '.aac', '.amr', '.opus', '.webm'];
    const docExt = ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.txt'];
    if (imageExt.includes(ext)) return 'image';
    if (audioExt.includes(ext)) return 'audio';
    if (docExt.includes(ext) || type === 'application/pdf' || type === 'text/plain' || type.indexOf('document') !== -1 || type.indexOf('sheet') !== -1) return 'document';
    return '';
}
function clearWhatsAppPendingAttachment() {
    if (waPendingAttachment && waPendingAttachment.url) {
        try { URL.revokeObjectURL(waPendingAttachment.url); } catch (_) {}
    }
    waPendingAttachment = null;
    const box = $('#waAttachmentPreview');
    if (box) { box.innerHTML = ''; box.hidden = true; }
    const input = $('#waAttachmentInput');
    if (input) input.value = '';
}
function renderWhatsAppAttachmentPreview(attachment) {
    const box = $('#waAttachmentPreview');
    if (!box || !attachment) return;
    const name = attachment.file && attachment.file.name ? attachment.file.name : 'Attachment';
    const size = attachment.file && attachment.file.size ? Math.max(1, Math.round(attachment.file.size / 1024)) + ' KB' : '';
    const kind = attachment.kind || 'file';
    const icon = kind === 'image' ? 'fa-image' : (kind === 'audio' ? 'fa-music' : 'fa-file-lines');
    box.innerHTML = '<div class="wa-attachment-card">'
        + ((kind === 'image' && attachment.url) ? '<img class="wa-attachment-thumb" src="' + escapeHtml(attachment.url) + '" alt="">' : '<span class="wa-attachment-icon"><i class="fas ' + icon + '" aria-hidden="true"></i></span>')
        + '<span class="wa-attachment-meta"><strong>' + escapeHtml(name) + '</strong><span>' + escapeHtml(kind) + (size ? ' - ' + escapeHtml(size) : '') + '</span></span>'
        + '<button type="button" class="wa-attachment-remove" data-wa-clear-attachment aria-label="Remove attachment">&times;</button>'
        + '</div>';
    box.hidden = false;
}
function bindWhatsAppThreadActions(messages) {
    const thread = $('#waThread');
    if (!thread) return;
    thread.querySelectorAll('[data-wa-reply-to]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const id = Number(btn.dataset.waReplyTo);
            const message = (messages || []).find((m) => Number(m.id) === id);
            if (message) setWhatsAppReplyTarget(message);
        });
    });
}
function renderWhatsAppConversationLabels(conversationLabels) {
    const box = $('#waConversationLabels');
    if (!box) return;
    const labels = Array.isArray(conversationLabels) ? conversationLabels : [];
    box.innerHTML = labels.length
        ? labels.map((l) => waLabelChip(l, { removable: true })).join('')
        : '<span class="settings-status">No labels on this conversation.</span>';
}
async function loadWhatsAppLabels(options = {}) {
    const silent = options.silent === true;
    try {
        const data = await api('/api/whatsapp/labels');
        waLabelsCache = (data && data.labels) || [];
        const filter = $('#waLabelFilter');
        if (filter) {
            const current = waLabelFilterId || filter.value || '';
            filter.innerHTML = '<option value="">All labels</option>' + waLabelsCache.map((l) => '<option value="' + Number(l.id) + '">' + escapeHtml(l.name) + '</option>').join('');
            if (current) filter.value = String(current);
        }
        const assign = $('#waLabelAssignSelect');
        if (assign) {
            const currentAssign = assign.value || '';
            assign.innerHTML = '<option value="">Assign label...</option>' + waLabelsCache.map((l) => '<option value="' + Number(l.id) + '">' + escapeHtml(l.name) + '</option>').join('');
            if (currentAssign) assign.value = currentAssign;
        }
        const manager = $('#waLabelManager');
        if (manager) {
            manager.innerHTML = waLabelsCache.length
                ? waLabelsCache.map((l) => '<div class="wa-label-manager-row">' + waLabelChip(l) + '<button type="button" class="btn-ghost btn-sm wa-label-delete" data-wa-delete-label="' + Number(l.id) + '" aria-label="Delete label">Delete</button></div>').join('')
                : '<span class="settings-status">No labels created yet.</span>';
        }
    } catch (err) {
        if (!silent && err && err.status !== 403 && err.status !== 401) showToast(err.message || 'Could not load labels', 'error');
    }
}
function waLabelChip(label, opts = {}) {
    const removable = opts.removable === true;
    const color = label.color ? String(label.color) : '';
    const style = color ? ' style="--wa-label-color:' + escapeHtml(color) + '"' : '';
    return '<span class="wa-label-chip"' + style + ' data-wa-label-id="' + Number(label.id) + '">'
        + '<span class="wa-label-dot"></span><span class="wa-label-name">' + escapeHtml(label.name) + '</span>'
        + (removable ? '<button type="button" class="wa-label-remove" data-wa-remove-label="' + Number(label.id) + '" aria-label="Remove label">&times;</button>' : '')
        + '</span>';
}

function whatsAppConversationRowInner(c) {
    const unread = Number(c.unreadCount || 0);
    const human = c.handlingMode === 'human';
    const name = c.customerName || c.customerPhone || 'Unknown customer';
    const preview = String(c.lastMessagePreview || '').trim() || (human ? 'Human handling' : 'AI handling');
    const assignment = c.assignedEmployeeName || (c.employeeId ? 'Employee #' + Number(c.employeeId) : 'Unassigned');
    const initials = (name || '?').trim().split(/\s+/).slice(0,2).map(p=>p[0]).join('').toUpperCase() || '?';
    const labels = Array.isArray(c.labels) ? c.labels.slice(0, 2) : [];
    const labelsHtml = labels.length ? '<span class="wa-row-labels">' + labels.map(l => waLabelChip(l)).join('') + '</span>' : '';
    return '<span class="wa-avatar" aria-hidden="true">' + escapeHtml(initials) + '</span>'
        + '<span class="wa-conversation-main">'
        + '<span class="wa-conversation-top"><span class="wa-name">' + escapeHtml(name) + '</span><span class="wa-time">' + escapeHtml(whatsAppShortTime(c.updatedAt)) + '</span></span>'
        + '<span class="wa-preview">' + escapeHtml(preview) + '</span>'
        + labelsHtml
        + '<span class="wa-assignment">' + escapeHtml(assignment) + (c.status && c.status !== 'open' ? ' - ' + escapeHtml(c.status) : '') + '</span>'
        + '</span>'
        + '<span class="wa-conversation-side">'
        + (unread > 0 ? '<span class="wa-unread-badge" aria-label="' + unread + ' unread">' + (unread > 99 ? '99+' : unread) + '</span>' : '<span style="width:20px;height:20px"></span>')
        + '<i class="fas ' + (human ? 'fa-user-check human' : 'fa-robot') + ' wa-mode-icon" aria-hidden="true" title="' + (human ? 'Human handling' : 'AI handling') + '"></i>'
        + '</span>';
}
function renderWhatsAppConversations(conversations) {
    const list = $('#waConversationList');
    if (!list) return;
    // Remove any stale non-conversation nodes except the sentinel (we'll re-append it).
    for (const child of [...list.children]) {
        if (child.id === 'waConversationSentinel') continue;
        if (!child.matches('[data-wa-conversation]')) child.remove();
    }
    const seen = new Set();
    for (const c of conversations) {
        const id = Number(c.id); seen.add(id);
        let row = list.querySelector('[data-wa-conversation="' + id + '"]');
        if (!row) {
            row = document.createElement('button');
            row.type = 'button';
            row.className = 'wa-conversation';
            row.dataset.waConversation = String(id);
            row.addEventListener('click', () => loadWhatsAppConversation(Number(row.dataset.waConversation), { openChat: true }));
        }
        const selected = Number(selectedWhatsAppConversation) === id;
        const unread = Number(c.unreadCount || 0);
        const name = c.customerName || c.customerPhone || 'Unknown customer';
        row.className = 'wa-conversation' + (selected ? ' is-selected' : '') + (unread > 0 ? ' is-unread' : '');
        row.setAttribute('aria-pressed', selected ? 'true' : 'false');
        row.setAttribute('aria-label', name + (unread > 0 ? ', ' + unread + ' unread' : ''));
        row.innerHTML = whatsAppConversationRowInner(c);
        list.appendChild(row);
    }
    for (const child of [...list.children]) {
        if (child.id === 'waConversationSentinel') continue;
        if (!child.matches('[data-wa-conversation]') || !seen.has(Number(child.dataset.waConversation))) child.remove();
    }
    if (!conversations.length) {
        // Keep the sentinel (hidden) but show a compact empty state.
        for (const child of [...list.children]) {
            if (child.id !== 'waConversationSentinel') child.remove();
        }
        const empty = document.createElement('div');
        empty.className = 'wa-list-empty';
        const filtering = !!(waConversationSearch || waConversationFilter !== 'all' || waLabelFilterId);
        empty.innerHTML = '<i class="fas fa-comments" aria-hidden="true"></i><span>' + escapeHtml(filtering ? 'No conversations match this filter.' : 'No conversations yet.') + '</span>';
        list.appendChild(empty);
    }
    if (waConversationsSentinel) list.appendChild(waConversationsSentinel);
    list.dataset.waRendered = '1';
}
function renderWhatsAppConversationView() {
    const list = $('#waConversationList');
    if (!list) return false;
    const conversations = waFilteredConversations();
    const count = $('#waConversationCount');
    if (count) count.textContent = conversations.length + ' ' + (conversations.length === 1 ? 'conversation' : 'conversations');
    const signature = whatsAppConversationsSignature(conversations);
    const hasRendered = list.dataset.waRendered === '1';
    if (signature === waLastConversationsSignature && hasRendered) return false;
    waLastConversationsSignature = signature;
    const previousScroll = list.scrollTop;
    renderWhatsAppConversations(conversations);
    list.scrollTop = previousScroll;
    return true;
}
function waSetConversationLoading(loading) {
    const el = $('#waConvLoading');
    if (el) {
        el.hidden = !loading;
        el.textContent = loading ? 'Loading conversations...' : '';
    }
}

function waEnsureConversationObserver() {
    const list = $('#waConversationList');
    if (!list) return;
    if (waConversationsSentinel && waConversationsSentinel.isConnected) return;
    waConversationsSentinel = document.createElement('div');
    waConversationsSentinel.id = 'waConversationSentinel';
    waConversationsSentinel.className = 'wa-conversation-sentinel';
    waConversationsSentinel.setAttribute('aria-hidden', 'true');
    list.appendChild(waConversationsSentinel);
    if (waConversationsObserver) { try { waConversationsObserver.disconnect(); } catch (_) {} }
    if (typeof IntersectionObserver === 'undefined') return;
    waConversationsObserver = new IntersectionObserver((entries) => {
        const entry = entries[0];
        if (!entry || !entry.isIntersecting) return;
        if (waConversationsLoadingMore || !waConversationsHasMore) return;
        void waLoadMoreConversations();
    }, { root: list, rootMargin: '180px 0px', threshold: 0 });
    waConversationsObserver.observe(waConversationsSentinel);
}

function waMaybeFillConversationViewport() {
    const list = $('#waConversationList');
    if (!list || waConversationsLoadingMore || !waConversationsHasMore) return;
    // If the list has no scrollbar yet (e.g. filters reduced visible rows), load the next page.
    const scrollable = list.scrollHeight - list.clientHeight > 40;
    if (!scrollable) void waLoadMoreConversations();
}

async function waLoadMoreConversations() {
    if (waConversationsLoadingMore || !waConversationsHasMore) return;
    waConversationsLoadingMore = true;
    waSetConversationLoading(true);
    waConversationOffset += waConversationPageSize;
    try {
        await loadWhatsAppConversations({ append: true });
    } finally {
        waConversationsLoadingMore = false;
        waSetConversationLoading(false);
    }
}

async function loadWhatsAppConversations(options = {}) {
    const list = $('#waConversationList');
    if (!list) return;
    const silent = options.silent === true;
    const append = options.append === true;
    const reset = options.reset === true;
    // Don't let background refreshes race with an in-flight infinite-scroll append.
    if (waConversationsLoadingMore && !append && !reset) return;
    const hasRendered = list.dataset.waRendered === '1';
    if (reset) {
        waConversationOffset = 0;
        waConversationsHasMore = true;
        waConversationsCache = [];
        waLastConversationsSignature = '';
    }
    const loadToken = ++waConversationListToken;
    if (!hasRendered && !append) list.innerHTML = '<span class="settings-status">Loading conversations...</span>';
    try {
        const params = new URLSearchParams();
        if (append) {
            params.set('limit', String(waConversationPageSize));
            params.set('offset', String(waConversationOffset));
        } else {
            const loadedCount = Math.max(waConversationPageSize, waConversationOffset + waConversationPageSize);
            params.set('limit', String(Math.min(300, loadedCount)));
            params.set('offset', '0');
        }
        const data = await api('/api/whatsapp/conversations?' + params.toString());
        if (loadToken !== waConversationListToken && list.dataset.waRendered === '1') return;
        const incoming = data.conversations || [];
        if (append) {
            const seen = new Set(waConversationsCache.map((c) => Number(c.id)));
            for (const c of incoming) { if (!seen.has(Number(c.id))) waConversationsCache.push(c); }
            if (incoming.length < waConversationPageSize) waConversationsHasMore = false;
            // If API returned nothing, don't advance offset again on next attempt.
            if (incoming.length === 0) waConversationsHasMore = false;
        } else {
            waConversationsCache = incoming;
            // When reloading all loaded-so-far pages, keep hasMore only if we filled the requested window.
            const requested = Number(params.get('limit') || waConversationPageSize);
            waConversationsHasMore = incoming.length >= requested && requested < 300;
            // If we had not loaded more pages yet, normal first page rule.
            if (waConversationOffset === 0) waConversationsHasMore = incoming.length >= waConversationPageSize;
            // Ensure offset represents loaded pages boundary for next append.
            if (waConversationOffset === 0) {
                // keep at 0; next append will increment
            } else {
                // align offset to actual loaded cache size boundary (page-sized)
                waConversationOffset = Math.max(0, (Math.ceil(waConversationsCache.length / waConversationPageSize) - 1) * waConversationPageSize);
            }
        }
        renderWhatsAppConversationView();
        waEnsureConversationObserver();
        selectStoredOrFirstWhatsAppConversation();
        const pageInfo = $('#waConvPageInfo');
        if (pageInfo) pageInfo.textContent = waConversationsCache.length ? ('Showing ' + waConversationsCache.length) : '';
        waSetConversationLoading(false);
        waMaybeFillConversationViewport();
    } catch (err) {
        if (append) waConversationOffset = Math.max(0, waConversationOffset - waConversationPageSize);
        if (loadToken !== waConversationListToken) return;
        waSetConversationLoading(false);
        if (hasRendered || append) { if (!silent) showToast(err.message || 'Could not refresh conversations', 'error'); return; }
        list.innerHTML = '<span class="settings-status error">' + escapeHtml(err.message || 'Could not load conversations') + '</span> <button type="button" class="btn-ghost btn-sm" data-wa-conv-retry>Retry</button>';
        list.querySelector('[data-wa-conv-retry]')?.addEventListener('click', () => loadWhatsAppConversations({ reset: true }));
    }
}

function waBubbleStatusIcon(meta) {
    if (!meta) return '';
    const cls = meta.read ? ' read' : (meta.failed ? ' failed' : '');
    return '<span class="wa-msg-status' + cls + '" title="' + escapeHtml(meta.label) + '"><i class="fas ' + meta.icon + '" aria-hidden="true"></i></span>';
}

function waMessageMediaHtml(message) {
    const type = String(message.messageType || 'text').toLowerCase();
    const status = String(message.mediaStatus || '');
    const hasMedia = message.mediaId || message.mediaStoragePath;
    if (!['image', 'document', 'audio', 'voice'].includes(type) || !hasMedia) return '';
    const mediaUrl = '/api/whatsapp/media/' + encodeURIComponent(String(message.id));
    if (status !== 'downloaded' && !message.mediaStoragePath) {
        return '<div class="wa-media-state"><i class="fas fa-triangle-exclamation"></i> Media unavailable</div>';
    }
    if (type === 'image') {
        return '<div class="wa-media wa-media-image"><img src="' + mediaUrl + '" alt="' + escapeHtml(message.mediaFilename || 'Image') + '" loading="lazy"></div>';
    }
    if (type === 'audio' || type === 'voice') {
        return '<div class="wa-media wa-media-audio"><audio controls preload="none" src="' + mediaUrl + '"></audio></div>';
    }
    const name = message.mediaFilename || 'Document';
    const size = message.mediaSize ? ' (' + Math.max(1, Math.round(Number(message.mediaSize) / 1024)) + ' KB)' : '';
    return '<a class="wa-media wa-media-doc" href="' + mediaUrl + '" target="_blank" rel="noopener">'
        + '<i class="fas fa-file-lines" aria-hidden="true"></i>'
        + '<span class="wa-media-doc-meta"><strong>' + escapeHtml(name) + '</strong><span>' + escapeHtml(String(message.mediaMimeType || 'document')) + escapeHtml(size) + '</span></span>'
        + '<span class="wa-media-doc-action">Open</span></a>';
}

function waReplyPreviewHtml(message) {
    if (!message.replyToWamid && !message.replyToMessageId) return '';
    const preview = message.replyToPreview || '[Original message unavailable]';
    return '<div class="wa-quoted"><span class="wa-quoted-label">Reply</span><span class="wa-quoted-body">' + escapeHtml(preview) + '</span></div>';
}

function whatsAppThreadMarkup(messages) {
    if (!messages.length) return whatsAppEmptyState('fa-message', 'No messages yet', 'The customer has not sent a message in this conversation.');
    let previousDay = '';
    return messages.map((message) => {
        const day = whatsAppDayLabel(message.createdAt);
        const divider = day !== previousDay ? '<div class="wa-day-sep"><span>' + escapeHtml(day) + '</span></div>' : '';
        previousDay = day;
        const outbound = message.direction === 'outbound';
        const delivery = outbound ? whatsAppDeliveryMeta(message.deliveryStatus) : null;
        const body = message.body || '[' + String(message.messageType || 'message').replace(/_/g, ' ') + ']';
        const media = waMessageMediaHtml(message);
        const showBody = !(media && /^\[(Image|Audio|Voice note|Document|Video)\]/i.test(body));
        const replyAction = message.wamid ? '<button type="button" class="wa-msg-action" data-wa-reply-to="' + Number(message.id) + '" title="Reply"><i class="fas fa-reply"></i></button>' : '';
        return divider + '<div class="wa-msg-row ' + (outbound ? 'out' : 'in') + '" data-wa-msg-id="' + Number(message.id) + '">'
            + '<div class="wa-bubble ' + (outbound ? 'out' : 'in') + '">'
            + waReplyPreviewHtml(message)
            + media
            + (showBody ? '<div class="wa-bubble-text">' + escapeHtml(body) + '</div>' : '')
            + '<div class="wa-bubble-meta"><span>' + escapeHtml(whatsAppShortTime(message.createdAt)) + '</span>' + waBubbleStatusIcon(delivery) + replyAction + '</div>'
            + '</div></div>';
    }).join('');
}

function renderWhatsAppCustomerDetails(conversation, customer) {
    const box = $('#waCustomerDetails');
    if (!box) return;
    const phone = customer?.primaryPhone || conversation.customerPhone || '';
    const name = customer?.name || conversation.customerName || phone || 'Unknown contact';
    const meta = (phone && phone !== name) ? phone : (customer?.email || '');
    const initials = String(name).trim().split(/\s+/).filter(Boolean).slice(0,2).map(p => p[0]).join('').toUpperCase() || '?';
    const rows = [];
    const add = (k,v) => { if (v === null || v === undefined || v === '') return; rows.push('<div class="wa-kv"><span class="k">' + escapeHtml(k) + '</span><span class="v">' + escapeHtml(String(v)) + '</span></div>'); };
    add('Status', customer?.status || (conversation.customerId ? 'Linked' : 'Unlinked'));
    add('Lead source', customer?.sourceType || customer?.sourceName || '');
    add('Referrer', (customer?.referrerName || customer?.referrerPhone) ? [customer?.referrerName, customer?.referrerPhone].filter(Boolean).join(' / ') : '');
    add('Vehicle interest', customer?.vehicleInterest || '');
    if (customer?.budgetMin || customer?.budgetMax) add('Budget', [customer?.budgetMin, customer?.budgetMax].filter(v=>v!=null).map(v=>Number(v).toLocaleString()+' RWF').join(' - '));
    add('Assigned employee', conversation.assignedEmployeeName || (conversation.employeeId ? 'Employee #' + conversation.employeeId : 'Unassigned'));
    add('Handling', conversation.handlingMode === 'human' ? 'Human handling' : 'AI handling');
    if (customer?.email && customer.email !== meta) add('Email', customer.email);
    const openLink = conversation.customerId ? '<a class="btn-ghost btn-sm wa-open-customer-link" href="#/customers" data-wa-open-customer="' + Number(conversation.customerId) + '"><i class="fas fa-arrow-up-right-from-square"></i> Open customer record</a>' : '<span class="muted small">No linked customer record.</span>';
    box.innerHTML = '<div class="wa-customer-card wa-customer-card-profile">'
        + '<div class="wa-customer-avatar" aria-hidden="true">' + escapeHtml(initials) + '</div>'
        + '<div class="wa-customer-name">' + escapeHtml(name) + '</div>'
        + (meta ? '<div class="wa-customer-phone">' + escapeHtml(meta) + '</div>' : '')
        + '<div class="wa-customer-actions">' + openLink + '</div>'
        + '</div>'
        + '<div class="wa-detail-section"><div class="wa-detail-section-title">CRM details</div><div class="wa-customer-kv">' + (rows.join('') || '<span class="settings-status">No extra CRM details available.</span>') + '</div></div>';
    box.querySelector('[data-wa-open-customer]')?.addEventListener('click', (e) => {
        const id = Number(e.currentTarget.dataset.waOpenCustomer);
        try { sessionStorage.setItem('crmFocusCustomerId', String(id)); } catch (_) {}
    });
}

async function loadWhatsAppConversation(id, options = {}) {
    const silent = options.silent === true;
    const loadToken = ++waSelectedConversationToken;
    const threadToken = ++waThreadRefreshToken;
    const nextId = Number(id);
    if (nextId !== Number(selectedWhatsAppConversation)) {
        clearWhatsAppReplyTarget();
        clearWhatsAppPendingAttachment();
    }
    selectedWhatsAppConversation = nextId;
    if (options.persist !== false) storeWhatsAppConversation(selectedWhatsAppConversation);
    setWhatsAppConversationSelection(id);
    enableWhatsAppComposer();
    // Small screens: switch to the chat pane only when the user explicitly opens a
    // conversation. Auto-selection on load and silent background refreshes must not
    // push the user out of the list (or close the details panel) on their own.
    if (options.openChat === true) {
        $('#waWorkspace')?.classList.add('mobile-chat');
        $('#waWorkspace')?.classList.remove('mobile-details');
    }
    if (options.markRead !== false) {
        api('/api/whatsapp/conversations/' + id + '/read', { method: 'POST' })
            .then(() => markWhatsAppConversationRead(id))
            .catch(() => {});
    }
    const details = $('#waCustomerDetails');
    const thread = $('#waThread');
    const title = $('#waThreadTitle');
    const subtitle = $('#waThreadSubtitle');
    const notesBox = $('#waConversationNotes');
    const historyBox = $('#waTransferHistory');
    if (!silent) {
        if (details) details.innerHTML = '<span class="settings-status">Loading...</span>';
        if (thread) thread.innerHTML = '<span class="settings-status">Loading messages...</span>';
        if (notesBox) notesBox.innerHTML = '<span class="settings-status">Loading notes...</span>';
        if (historyBox) historyBox.innerHTML = '<span class="settings-status">Loading transfer history...</span>';
    }
    try {
        const [convData, msgData] = await Promise.all([
            api('/api/whatsapp/conversations/' + id),
            api('/api/whatsapp/conversations/' + id + '/messages')
        ]);
        if (id !== selectedWhatsAppConversation || loadToken !== waSelectedConversationToken) return;
        const conv = convData.conversation;
        const customer = convData.customer || null;
        const name = customer?.name || conv.customerName || conv.customerPhone || 'Unknown customer';
        if (title) title.textContent = name;
        if (subtitle) subtitle.textContent = conv.customerPhone ? String(conv.customerPhone) : (conv.assignedEmployeeName ? 'Assigned to ' + conv.assignedEmployeeName : 'Conversation');
        const avatar = $('#waThreadAvatar'); if (avatar) avatar.textContent = (name || '?').trim().split(/\s+/).slice(0,2).map(p=>p[0]).join('').toUpperCase() || '?';
        const meta = $('#waThreadMeta');
        if (meta) {
            const parts = [];
            if (conv.customerPhone) parts.push('<span><i class="fas fa-phone"></i> ' + escapeHtml(conv.customerPhone) + '</span>');
            if (conv.phoneNumberId) {
                const waNum = Array.isArray(waNumbersCache?.numbers) ? waNumbersCache.numbers.find((n) => String(n.phoneNumberId || '') === String(conv.phoneNumberId)) : null;
                const senderLabel = waNum?.displayNumber ? (waNum.displayNumber + ' (ID: ' + String(conv.phoneNumberId) + ')') : ('ID: ' + String(conv.phoneNumberId));
                parts.push('<span><i class="fas fa-hashtag"></i> Sender WA: ' + escapeHtml(senderLabel) + '</span>');
            }
            parts.push('<span><i class="fas fa-' + (conv.handlingMode === 'human' ? 'user-check' : 'robot') + '"></i> ' + (conv.handlingMode === 'human' ? 'Human handling' : 'AI handling') + '</span>');
            parts.push('<span><i class="fas fa-user-tag"></i> ' + escapeHtml(conv.assignedEmployeeName || 'Unassigned') + '</span>');
            parts.push('<span><i class="fas fa-clock"></i> 24-hour window</span>');
            parts.push('<span><i class="fas fa-circle"></i> ' + escapeHtml(conv.status || 'open') + '</span>');
            meta.innerHTML = parts.join('');
            meta.style.display = parts.length ? '' : 'none';
        }
        syncWhatsAppHandlingButtons(conv.handlingMode || 'ai');
        renderWhatsAppCustomerDetails(conv, customer);
        renderWhatsAppConversationLabels(conv.labels || convData.labels || []);
        const messages = (msgData.messages || []).slice().sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
        waLastThreadSignature = JSON.stringify([Number(id), messages.map((m) => [m.id, m.direction, m.body, m.deliveryStatus, m.createdAt, m.replyToMessageId, m.replyToWamid, m.mediaStatus, m.mediaStoragePath, m.messageType])]);
        if (thread && threadToken === waThreadRefreshToken) {
            thread.innerHTML = whatsAppThreadMarkup(messages);
            bindWhatsAppThreadActions(messages);
            requestAnimationFrame(() => { thread.scrollTop = thread.scrollHeight; });
        }
        // notes
        const notes = convData.notes || [];
        if (notesBox) notesBox.innerHTML = notes.length ? notes.map((n) => '<div class="list-row"><div class="row-main"><div class="row-title">' + escapeHtml(n.authorName || 'Staff') + '</div><div class="row-meta">' + escapeHtml(new Date(n.createdAt).toLocaleString()) + '</div><div class="muted small">' + escapeHtml(n.body || '') + '</div></div></div>').join('') : '<span class="settings-status">No internal notes yet.</span>';
        // transfer history from activity
        const acts = (convData.activity || []).filter((a) => a.action === 'whatsapp.conversation.transferred' || a.action === 'whatsapp.conversation.handover');
        if (historyBox) historyBox.innerHTML = acts.length ? acts.slice(0,10).map((a) => '<div class="list-row"><div class="row-main"><div class="row-title">' + escapeHtml(a.action.replace('whatsapp.conversation.','').replace('.', ' ')) + '</div><div class="row-meta">' + escapeHtml(new Date(a.createdAt).toLocaleString()) + (a.actorName ? ' - ' + escapeHtml(a.actorName) : '') + '</div><div class="muted small">' + escapeHtml((a.details && (a.details.reason || a.details.to || a.details.mode)) ? JSON.stringify(a.details) : '') + '</div></div></div>').join('') : '<span class="settings-status">No transfer/handling history yet.</span>';
        // preload transfer select
        await ensureWhatsAppTransferEmployees();
        const transferSel = $('#waTransferEmployee');
        if (transferSel && conv.employeeId) transferSel.value = String(conv.employeeId);
    } catch (err) {
        if (id !== selectedWhatsAppConversation || loadToken !== waSelectedConversationToken) return;
        if (details) details.innerHTML = '<span class="settings-status error">' + escapeHtml(err.message) + '</span>';
        if (thread) thread.innerHTML = '<span class="settings-status error">' + escapeHtml(err.message) + '</span>';
    }
}

async function ensureWhatsAppTransferEmployees() {
    const sel = $('#waTransferEmployee');
    if (!sel || sel.dataset.loaded === '1') return;
    try {
        const data = await api('/api/admin/employees');
        const emps = (data.employees || data || []).filter(e => e && e.id);
        sel.innerHTML = '<option value="">Select employee</option>' + emps.map(e => '<option value="' + Number(e.id) + '">' + escapeHtml(e.name || e.email || ('Employee #' + e.id)) + '</option>').join('');
        sel.dataset.loaded = '1';
    } catch (_) { /* non-admins may not load; keep empty */ }
}

async function refreshWhatsAppSilently() {
    const active = selectedWhatsAppConversation;
    await loadWhatsAppConversations({ silent: true });
    if (active) {
        try { await loadWhatsAppConversation(active, { silent: true, persist: false }); } catch (_) {}
    }
}
window.refreshWhatsAppInbox = refreshWhatsAppSilently;

async function sendWhatsAppReply() {
    const input = $('#waReplyInput');
    const btn = $('#waReplyBtn');
    if (!selectedWhatsAppConversation) { showToast('Select a conversation first', 'error'); return; }
    const message = input ? input.value.trim() : '';
    if (!message && !waPendingAttachment) return;
    if (btn) btn.disabled = true;
    try {
        const idempotencyKey = (crypto.randomUUID ? crypto.randomUUID() : ('wa-' + Date.now() + '-' + Math.random().toString(16).slice(2)));
        let res;
        if (waPendingAttachment && waPendingAttachment.file) {
            const formData = new FormData();
            formData.append('file', waPendingAttachment.file);
            if (message) formData.append('caption', message);
            if (waReplyToMessage && waReplyToMessage.id) formData.append('replyToMessageId', String(waReplyToMessage.id));
            res = await api('/api/whatsapp/conversations/' + selectedWhatsAppConversation + '/media', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: formData });
            clearWhatsAppPendingAttachment();
        } else {
            const payload = { body: message };
            if (waReplyToMessage && waReplyToMessage.id) payload.replyToMessageId = waReplyToMessage.id;
            res = await api('/api/whatsapp/conversations/' + selectedWhatsAppConversation + '/reply', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(payload) });
        }
        if (input) input.value = '';
        clearWhatsAppReplyTarget();
        if (res && res.warning) showToast(res.warning, 'error');
        await loadWhatsAppConversation(selectedWhatsAppConversation, { silent: true, persist: false });
        await loadWhatsAppConversations({ silent: true });
        loadWhatsAppInbox().catch(()=>{});
    } catch (err) {
        const code = err?.code || err?.data?.code;
        if (code === 'whatsapp_number_not_ready') {
            const d = (err && typeof err.data === 'object' && err.data) ? err.data : err;
            const missing = [];
            if (String(d.verificationStatus || '') !== 'verified') missing.push('Meta verification');
            if (d.cloudApiRegistered !== true) missing.push('Cloud API registration');
            if (String(d.connectionStatus || '') !== 'connected') missing.push('connection');
            const id = d.phoneNumberId ? (' (Phone ID: ' + String(d.phoneNumberId) + ')') : '';
            showToast('Cannot send' + id + ': ' + (missing.length ? 'missing ' + missing.join(', ') : 'number is not ready for Cloud API') + '.', 'error');
        } else {
            showToast(err.message || 'Could not send WhatsApp reply', 'error');
        }
    } finally {
        if (btn) btn.disabled = false;
        input?.focus();
    }
}

async function sendWhatsAppTemplateReply() {
    if (!selectedWhatsAppConversation) { showToast('Select a conversation first', 'error'); return; }
    const templateName = $('#waReplyTemplate')?.value || '';
    const languageCode = ($('#waReplyTemplate')?.selectedOptions?.[0]?.dataset?.language) || 'en';
    const raw = ($('#waReplyTemplateParams')?.value || '').trim();
    const bodyParameters = raw ? raw.split('|').map(s=>s.trim()).filter(Boolean) : [];
    if (!templateName) { showToast('Choose an approved template', 'error'); return; }
    const btn = $('#waSendTemplateBtn');
    if (btn) btn.disabled = true;
    try {
        const payload = { name: templateName, language: languageCode, parameters: bodyParameters };
        if (waReplyToMessage && waReplyToMessage.id) payload.replyToMessageId = waReplyToMessage.id;
        const res = await api('/api/whatsapp/conversations/' + selectedWhatsAppConversation + '/template', { method: 'POST', headers: { 'Idempotency-Key': (crypto.randomUUID ? crypto.randomUUID() : ('wa-' + Date.now() + '-' + Math.random().toString(16).slice(2))) }, body: JSON.stringify(payload) });
        if (res && res.warning) showToast(res.warning, 'error');
        clearWhatsAppReplyTarget();
        showToast('Template sent.');
        await loadWhatsAppConversation(selectedWhatsAppConversation, { silent: true, persist: false });
        await loadWhatsAppConversations({ silent: true });
    } catch (err) {
        const code = err?.code || err?.data?.code;
        if (code === 'whatsapp_number_not_ready') {
            const d = (err && typeof err.data === 'object' && err.data) ? err.data : err;
            const missing = [];
            if (String(d.verificationStatus || '') !== 'verified') missing.push('Meta verification');
            if (d.cloudApiRegistered !== true) missing.push('Cloud API registration');
            if (String(d.connectionStatus || '') !== 'connected') missing.push('connection');
            const id = d.phoneNumberId ? (' (Phone ID: ' + String(d.phoneNumberId) + ')') : '';
            showToast('Cannot send template' + id + ': ' + (missing.length ? 'missing ' + missing.join(', ') : 'number is not ready for Cloud API') + '.', 'error');
        } else {
            showToast(err.message || 'Could not send template', 'error');
        }
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function setWhatsAppHandling(mode) {
    if (!selectedWhatsAppConversation) return;
    try {
        await api('/api/whatsapp/conversations/' + selectedWhatsAppConversation + '/handling', { method: 'PATCH', body: JSON.stringify({ mode }) });
        showToast(mode === 'human' ? 'Conversation handed to human.' : 'AI handling resumed.');
        await loadWhatsAppConversation(selectedWhatsAppConversation, { silent: true, persist: false });
        await loadWhatsAppConversations({ silent: true });
    } catch (err) {
        showToast(err.message || 'Could not update handling mode', 'error');
    }
}

function renderWhatsAppTemplates(templates) {
    const sel = $('#waReplyTemplate');
    const list = $('#waTemplateList');
    if (sel) {
        const current = sel.value;
        sel.innerHTML = '<option value="">Choose approved template</option>' + templates.filter(t => t.status === 'APPROVED' || t.status === 'approved' || !t.status).map(t => '<option value="' + escapeHtml(t.name) + '" data-language="' + escapeHtml(t.language || 'en') + '">' + escapeHtml(t.name) + ' (' + escapeHtml(t.language || 'en') + ')' + (t.status ? ' - ' + escapeHtml(t.status) : '') + '</option>').join('');
        if (current) sel.value = current;
    }
    if (list) {
        list.innerHTML = templates.length ? templates.map(t => '<div class="list-row"><div class="row-main"><div class="row-title">' + escapeHtml(t.name) + '</div><div class="row-meta">' + escapeHtml(t.language || 'en') + (t.category ? ' - ' + escapeHtml(t.category) : '') + (t.status ? ' - ' + escapeHtml(t.status) : '') + '</div></div><div class="row-actions"><button type="button" class="btn-ghost btn-sm" data-wa-template-delete="' + escapeHtml(t.name) + '" data-wa-template-lang="' + escapeHtml(t.language || 'en') + '">Remove</button></div></div>').join('') : '<span class="settings-status">No templates saved yet.</span>';
        list.querySelectorAll('[data-wa-template-delete]').forEach(btn => btn.addEventListener('click', async () => {
            if (!confirm('Remove template ' + btn.dataset.waTemplateDelete + '?')) return;
            try { await api('/api/whatsapp/templates/' + encodeURIComponent(btn.dataset.waTemplateDelete) + '?language=' + encodeURIComponent(btn.dataset.waTemplateLang || 'en'), { method: 'DELETE' }); waTemplatesCache = null; await loadWhatsAppTemplates({ force: true }); }
            catch (err) { showToast(err.message || 'Could not remove template', 'error'); }
        }));
    }
}

async function loadWhatsAppTemplates(options = {}) {
    const list = $('#waTemplateList');
    const force = options.force === true;
    const cacheFresh = !!(waTemplatesCache?.templates && (Date.now() - (waTemplatesCache.fetchedAt || 0) < WA_CACHE_TTL_MS));
    if (!force && cacheFresh) {
        renderWhatsAppTemplates(waTemplatesCache.templates);
        return waTemplatesCache;
    }
    if (waTemplatesInflight) return waTemplatesInflight; // in-flight request is already a network fetch (dedupe)
    const previous = waTemplatesCache?.templates || null;
    const requestToken = ++waTemplatesRequestToken;
    const run = (async () => {
        try {
            const data = await api('/api/whatsapp/templates');
            const templates = data.templates || [];
            if (requestToken !== waTemplatesRequestToken) return null; // stale response; newer request owns state
            waTemplatesCache = { templates, fetchedAt: Date.now() };
            renderWhatsAppTemplates(templates);
            return waTemplatesCache;
        } catch (err) {
            if (requestToken !== waTemplatesRequestToken) return null; // stale error; newer request owns state
            const message = err?.code === 'request_timeout'
                ? 'Templates are taking too long to load. Showing the last loaded templates if available.'
                : (err?.message || 'Could not load templates');
            if (previous && list) {
                renderWhatsAppTemplates(previous);
                const note = document.createElement('div');
                note.className = 'settings-status error';
                note.style.marginTop = '8px';
                note.innerHTML = escapeHtml(message) + ' <button type="button" class="btn-ghost btn-sm" data-wa-templates-retry>Retry</button>';
                list.appendChild(note);
                note.querySelector('[data-wa-templates-retry]')?.addEventListener('click', () => loadWhatsAppTemplates({ force: true }));
            } else if (list) {
                list.innerHTML = '<span class="settings-status error">' + escapeHtml(message) + '</span> <button type="button" class="btn-ghost btn-sm" data-wa-templates-retry>Retry</button>';
                list.querySelector('[data-wa-templates-retry]')?.addEventListener('click', () => loadWhatsAppTemplates({ force: true }));
            }
            return null;
        } finally {
            if (requestToken === waTemplatesRequestToken) waTemplatesInflight = null;
        }
    })();
    waTemplatesInflight = run;
    return waTemplatesInflight;
}

function renderWhatsAppNumbers(numbers, employees) {
    const list = $('#waNumberList');
    const employeeSelect = $('#waNumberEmployeeId');
    if (employeeSelect) {
        const current = employeeSelect.value;
        employeeSelect.innerHTML = '<option value="">Company / shared inbox (no assigned employee)</option>' + employees.map(e => '<option value="' + Number(e.id) + '">' + escapeHtml(e.name || e.email || ('Employee #' + e.id)) + '</option>').join('');
        if (current) employeeSelect.value = current;
    }
    const embeddedEmployeeSelect = $('#waEmbeddedEmployeeId');
    if (embeddedEmployeeSelect) {
        const current = embeddedEmployeeSelect.value;
        embeddedEmployeeSelect.innerHTML = '<option value="">Company / shared inbox (no assigned employee)</option>' + employees.map(e => '<option value="' + Number(e.id) + '">' + escapeHtml(e.name || e.email || ('Employee #' + e.id)) + '</option>').join('');
        if (current) embeddedEmployeeSelect.value = current;
    }
    if (!list) return;
    const waStateLabels = { local: 'Locally saved', verified: 'Meta verified', registered: 'Cloud API registered', ready: 'Connected and ready' };
    const waOnboardingLabels = {
        standalone_cloud_api: 'Standalone Cloud API',
        business_app_active: 'Business App active',
        coexistence_onboarding_pending: 'Coexistence pending',
        coexistence_active: 'Coexistence active',
        migration_registration_required: 'Registration required',
        disconnected: 'Disconnected / offboarded',
        error_needs_owner_action: 'Needs owner review',
    };
    list.innerHTML = numbers.length ? numbers.map(n => {
        const id = Number(n.id);
        const verificationStatus = String(n.verificationStatus || 'unverified');
        const cloudRegistered = n.cloudApiRegistered === true;
        const connectionStatus = String(n.connectionStatus || 'disconnected');
        const onboardingState = String(n.onboardingState || 'standalone_cloud_api');
        const standalone = onboardingState === 'standalone_cloud_api';
        const readyForSending = n.readyForSending === undefined
            ? (connectionStatus === 'connected' && verificationStatus === 'verified' && cloudRegistered)
            : n.readyForSending === true;
        const state = n.registrationState || (readyForSending ? 'ready' : (cloudRegistered ? 'registered' : (verificationStatus === 'verified' ? 'verified' : 'local')));
        const hasToken = !!n.hasToken;
        const waSyncStatus = String(n.coexistenceSyncStatus || 'not_requested');
        const waSyncLabels = {
            in_progress: 'History sync in progress',
            complete: 'History sync complete',
            declined: 'History sharing declined',
            needs_owner_action: 'History sync needs review',
        };
        const actions = [];
        if (standalone) {
            if (state === 'local') actions.push('<button type="button" class="btn-ghost btn-sm" data-wa-number-verify="' + id + '">Verify with Meta</button>');
            if (state === 'verified') actions.push('<button type="button" class="btn-ghost btn-sm" data-wa-number-register="' + id + '">Register for Cloud API</button>');
            if (state === 'registered') actions.push('<button type="button" class="btn-ghost btn-sm" data-wa-number-connect="' + id + '">Connect</button>');
        }
        actions.push('<button type="button" class="btn-ghost btn-sm" data-wa-number-edit-waba="' + id + '">Set WABA</button>');
        const statusPill = (ok, label) => '<span class="status-pill ' + (ok ? 'status-active' : 'status-pending') + '">' + escapeHtml(label) + '</span>';
        return '<div class="list-row" style="align-items:flex-start;gap:10px;flex-wrap:wrap">'
            + '<div class="row-main" style="min-width:240px">'
            +   '<div class="row-title">' + escapeHtml(n.displayNumber || n.phoneNumberId) + '</div>'
            +   '<div class="row-meta">Phone ID: ' + escapeHtml(n.phoneNumberId) + (n.wabaId ? '  ·  WABA: ' + escapeHtml(n.wabaId) : '') + (n.employeeName ? '  ·  ' + escapeHtml(n.employeeName) : '  ·  Shared inbox') + '</div>'
            +   '<div class="row-meta" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">'
            +     statusPill(verificationStatus === 'verified', 'Meta verification: ' + (verificationStatus === 'verified' ? 'Verified' : verificationStatus))
            +     statusPill(cloudRegistered, 'Cloud API: ' + (cloudRegistered ? 'Registered' : 'Not registered'))
            +     statusPill(readyForSending, 'Connection: ' + (readyForSending ? 'Connected and ready' : (connectionStatus === 'connected' ? 'Connected (not ready for sending)' : connectionStatus)))
            +     statusPill(hasToken, 'Token: ' + (hasToken ? 'Available' : 'Missing'))
            +     (waSyncStatus !== 'not_requested' ? statusPill(waSyncStatus === 'complete', 'Sync: ' + (waSyncLabels[waSyncStatus] || waSyncStatus)) : '')
            +     statusPill(onboardingState === 'coexistence_active' || onboardingState === 'standalone_cloud_api', 'Onboarding: ' + (waOnboardingLabels[onboardingState] || onboardingState))
            +   '</div>'
            +   '<div class="muted small" style="margin-top:6px">Overall: ' + escapeHtml(waStateLabels[state] || state) + '. Token value is never shown.</div>'
            +   (Array.isArray(n.missingSteps) && n.missingSteps.length ? '<div class="muted small" style="margin-top:4px">Missing: ' + escapeHtml(n.missingSteps.join(', ')) + '</div>' : '')
            +   (n.coexistenceSyncErrorCode ? '<div class="muted small" style="margin-top:4px">Sync error code: ' + escapeHtml(String(n.coexistenceSyncErrorCode)) + '</div>' : '')
            + '</div>'
            + '<div class="row-actions" style="flex-direction:column;align-items:flex-start;gap:8px;min-width:260px">'
            +   '<div style="display:flex;gap:6px;flex-wrap:wrap">' + actions.join('') + '</div>'
            +   '<div style="display:flex;gap:6px;flex-wrap:wrap;width:100%">'
            +     '<input type="password" autocomplete="off" spellcheck="false" data-wa-token-input="' + id + '" placeholder="Per-number access token" aria-label="Per-number access token" style="flex:1;min-width:180px">'
            +     '<button type="button" class="btn-primary btn-sm" data-wa-number-save-token="' + id + '">' + (hasToken ? 'Update Token' : 'Save Token') + '</button>'
            +   '</div>'
            +   '<div class="muted small">Owner only. Token is stored securely and never displayed.</div>'
            + '</div>'
            + '</div>';
    }).join('') : '<span class="settings-status">No WhatsApp numbers registered yet.</span>';
}

async function loadWhatsAppNumbers(options = {}) {
    const list = $('#waNumberList');
    if (!list || !currentSession?.isAdmin) return;
    const force = options.force === true;
    const cacheFresh = !!(waNumbersCache?.numbers && (Date.now() - (waNumbersCache.fetchedAt || 0) < WA_CACHE_TTL_MS));
    if (!force && cacheFresh) {
        renderWhatsAppNumbers(waNumbersCache.numbers, waNumbersCache.employees || []);
        return waNumbersCache;
    }
    if (waNumbersInflight) return waNumbersInflight; // in-flight request is already a network fetch (dedupe)
    const previous = waNumbersCache;
    const requestToken = ++waNumbersRequestToken;
    const run = (async () => {
        try {
            const [numberData, employeeData] = await Promise.all([api('/api/whatsapp/numbers'), api('/api/admin/employees')]);
            const employees = employeeData.employees || employeeData || [];
            const numbers = numberData.numbers || [];
            if (requestToken !== waNumbersRequestToken) return null; // stale response; newer request owns state
            waNumbersCache = { numbers, employees, fetchedAt: Date.now() };
            renderWhatsAppNumbers(numbers, employees);
            return waNumbersCache;
        } catch (err) {
            if (requestToken !== waNumbersRequestToken) return null; // stale error; newer request owns state
            const message = err?.code === 'request_timeout'
                ? 'WhatsApp numbers are taking too long to load. Showing the last loaded numbers if available.'
                : (err?.message || 'Could not load WhatsApp numbers');
            if (previous?.numbers) {
                renderWhatsAppNumbers(previous.numbers, previous.employees || []);
                const note = document.createElement('div');
                note.className = 'settings-status error';
                note.style.marginTop = '8px';
                note.innerHTML = escapeHtml(message) + ' <button type="button" class="btn-ghost btn-sm" data-wa-numbers-retry>Retry</button>';
                list.appendChild(note);
                note.querySelector('[data-wa-numbers-retry]')?.addEventListener('click', () => loadWhatsAppNumbers({ force: true }));
            } else {
                list.innerHTML = '<span class="settings-status error">' + escapeHtml(message) + '</span> <button type="button" class="btn-ghost btn-sm" data-wa-numbers-retry>Retry</button>';
                list.querySelector('[data-wa-numbers-retry]')?.addEventListener('click', () => loadWhatsAppNumbers({ force: true }));
            }
            return null;
        } finally {
            if (requestToken === waNumbersRequestToken) waNumbersInflight = null;
        }
    })();
    waNumbersInflight = run;
    return waNumbersInflight;
}

$('#waReplyBtn')?.addEventListener('click', sendWhatsAppReply);
$('#waReplyInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendWhatsAppReply();
    }
});
$('#waTakeoverBtn')?.addEventListener('click', () => setWhatsAppHandling('human'));
$('#waResumeAiBtn')?.addEventListener('click', () => setWhatsAppHandling('ai'));

const originalLoadWhatsAppInbox = loadWhatsAppInbox;
loadWhatsAppInbox = async function (options = {}) {
    const force = options.force === true;
    // Start realtime first so a slow legacy status/messages request cannot
    // delay updates to the shared conversation list.
    ensureWhatsAppRealtime();
    // The conversation list is the screen the user opened. Give it a short head
    // start before the secondary status/history/template panels compete for the
    // same database pool, but do not serialize them behind a slow list request.
    const listPromise = loadWhatsAppConversations();
    await Promise.race([listPromise, new Promise((resolve) => setTimeout(resolve, 1500))]);
    await Promise.allSettled([
        listPromise,
        originalLoadWhatsAppInbox(),
        loadWhatsAppTemplates({ force }),
        loadWhatsAppNumbers({ force }),
        loadWhatsAppLabels(),
    ]);
};

$('#waRefreshBtn')?.addEventListener('click', () => loadWhatsAppInbox({ force: true }));
const waDiagnostics = $('#waDiagnostics');
const waDiagnosticsToggle = $('#waDiagnosticsToggle');
if (waDiagnostics && waDiagnosticsToggle) {
    const syncWaDiagnostics = () => {
        waDiagnosticsToggle.setAttribute('aria-expanded', String(waDiagnostics.open));
        waDiagnosticsToggle.classList.toggle('is-active', waDiagnostics.open);
    };
    waDiagnosticsToggle.addEventListener('click', () => {
        waDiagnostics.open = !waDiagnostics.open;
        syncWaDiagnostics();
    });
    waDiagnostics.addEventListener('toggle', syncWaDiagnostics);
    syncWaDiagnostics();
}
$('#waConversationSearch')?.addEventListener('input', (e) => {
    waConversationSearch = e.target.value;
    renderWhatsAppConversationView();
    waMaybeFillConversationViewport();
});
document.querySelectorAll('.wa-filter-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('.wa-filter-chip').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        waConversationFilter = btn.dataset.waFilter || 'all';
        renderWhatsAppConversationView();
        waMaybeFillConversationViewport();
    });
});
$('#waSendTemplateBtn')?.addEventListener('click', sendWhatsAppTemplateReply);
$('#waNoteSaveBtn')?.addEventListener('click', async () => {
    if (!selectedWhatsAppConversation) { showToast('Select a conversation first', 'error'); return; }
    const input = $('#waNoteInput');
    const body = input?.value.trim();
    if (!body) return;
    try {
        await api('/api/whatsapp/conversations/' + selectedWhatsAppConversation + '/notes', { method: 'POST', body: JSON.stringify({ body }) });
        if (input) input.value = '';
        await loadWhatsAppConversation(selectedWhatsAppConversation, { silent: true, persist: false });
        showToast('Note added.');
    } catch (err) { showToast(err.message || 'Could not add note', 'error'); }
});
$('#waTransferBtn')?.addEventListener('click', async () => {
    if (!selectedWhatsAppConversation) { showToast('Select a conversation first', 'error'); return; }
    const employeeId = Number($('#waTransferEmployee')?.value);
    const reason = ($('#waTransferReason')?.value || '').trim();
    if (!employeeId) { showToast('Select an employee to assign/transfer to', 'error'); return; }
    try {
        await api('/api/whatsapp/conversations/' + selectedWhatsAppConversation + '/transfer', { method: 'POST', body: JSON.stringify({ toEmployeeId: employeeId, reason }) });
        showToast('Conversation assigned.');
        const reasonInput = $('#waTransferReason'); if (reasonInput) reasonInput.value = '';
        await loadWhatsAppConversation(selectedWhatsAppConversation, { silent: true, persist: false });
        await loadWhatsAppConversations({ silent: true });
    } catch (err) { showToast(err.message || 'Could not assign conversation', 'error'); }
});
$('#waOpenContactBtn')?.addEventListener('click', () => {
    const ws = $('#waWorkspace');
    if (!ws) return;
    ws.classList.toggle('show-details');
    ws.classList.toggle('mobile-details');
});
$('#waCloseDetailsBtn')?.addEventListener('click', () => {
    const ws = $('#waWorkspace');
    if (!ws) return;
    ws.classList.remove('show-details', 'mobile-details');
});
$('#waMobileBackBtn')?.addEventListener('click', () => {
    const ws = $('#waWorkspace');
    if (!ws) return;
    ws.classList.remove('mobile-chat', 'mobile-details');
});
$('#waEmojiBtn')?.addEventListener('click', () => { $('#waReplyInput')?.focus(); });
$('#waRailLogoutBtn')?.addEventListener('click', () => $('#logoutBtn')?.click());
$('#waAttachBtn')?.addEventListener('click', () => {
    if (!selectedWhatsAppConversation) { showToast('Select a conversation first', 'error'); return; }
    const input = $('#waAttachmentInput');
    if (!input) return;
    input.value = '';
    input.click();
});
$('#waAttachmentInput')?.addEventListener('change', () => {
    const input = $('#waAttachmentInput');
    if (!input || !input.files || !input.files.length) return;
    const file = input.files[0];
    const kind = waDetectMediaKind(file);
    if (!kind) { showToast('Only image, document, and audio/voice files are supported', 'error'); input.value = ''; return; }
    if (waPendingAttachment && waPendingAttachment.url) { try { URL.revokeObjectURL(waPendingAttachment.url); } catch (_) {} }
    waPendingAttachment = { file, url: URL.createObjectURL(file), kind };
    renderWhatsAppAttachmentPreview(waPendingAttachment);
});
$('#waLabelFilter')?.addEventListener('change', (e) => {
    waLabelFilterId = e.target.value || '';
    renderWhatsAppConversationView();
    waMaybeFillConversationViewport();
});
$('#waCreateLabelBtn')?.addEventListener('click', async () => {
    const nameInput = $('#waNewLabelName');
    const name = nameInput ? nameInput.value.trim() : '';
    if (!name) { showToast('Label name is required', 'error'); return; }
    try {
        await api('/api/whatsapp/labels', { method: 'POST', body: JSON.stringify({ name }) });
        if (nameInput) nameInput.value = '';
        await loadWhatsAppLabels();
        await loadWhatsAppConversations({ silent: true });
        if (selectedWhatsAppConversation) await loadWhatsAppConversation(selectedWhatsAppConversation, { silent: true, persist: false });
    } catch (err) { showToast(err.message || 'Could not create label', 'error'); }
});
$('#waLabelAssignBtn')?.addEventListener('click', async () => {
    const convId = selectedWhatsAppConversation;
    if (!convId) { showToast('Select a conversation first', 'error'); return; }
    const labelId = Number($('#waLabelAssignSelect')?.value);
    if (!Number.isSafeInteger(labelId) || labelId <= 0) { showToast('Choose a label', 'error'); return; }
    try {
        await api('/api/whatsapp/conversations/' + convId + '/labels', { method: 'POST', body: JSON.stringify({ labelId }) });
        await loadWhatsAppConversation(convId, { silent: true, persist: false });
        await loadWhatsAppConversations({ silent: true });
    } catch (err) { showToast(err.message || 'Could not assign label', 'error'); }
});
document.addEventListener('click', async (e) => {
    const clearReply = e.target.closest('[data-wa-clear-reply]');
    if (clearReply) { clearWhatsAppReplyTarget(); return; }
    const clearAttachment = e.target.closest('[data-wa-clear-attachment]');
    if (clearAttachment) { clearWhatsAppPendingAttachment(); return; }
    const removeLabel = e.target.closest('[data-wa-remove-label]');
    if (removeLabel) {
        const labelId = Number(removeLabel.dataset.waRemoveLabel);
        const convId = Number(selectedWhatsAppConversation);
        if (!convId || !Number.isSafeInteger(labelId) || labelId <= 0) return;
        try {
            await api('/api/whatsapp/conversations/' + convId + '/labels/' + labelId, { method: 'DELETE' });
            await loadWhatsAppConversation(convId, { silent: true, persist: false });
            await loadWhatsAppConversations({ silent: true });
        } catch (err) { showToast(err.message || 'Could not remove label', 'error'); }
        return;
    }
    const deleteLabel = e.target.closest('[data-wa-delete-label]');
    if (deleteLabel) {
        const labelId = Number(deleteLabel.dataset.waDeleteLabel);
        if (!Number.isSafeInteger(labelId) || labelId <= 0) return;
        if (!confirm('Delete this label from all conversations?')) return;
        try {
            await api('/api/whatsapp/labels/' + labelId, { method: 'DELETE' });
            if (Number(waLabelFilterId) === labelId) waLabelFilterId = '';
            await loadWhatsAppLabels();
            await loadWhatsAppConversations({ silent: true });
            if (selectedWhatsAppConversation) await loadWhatsAppConversation(selectedWhatsAppConversation, { silent: true, persist: false });
        } catch (err) { showToast(err.message || 'Could not delete label', 'error'); }
        return;
    }
});
$('#waTemplateSyncBtn')?.addEventListener('click', async () => {
    const btn = $('#waTemplateSyncBtn');
    if (btn) btn.disabled = true;
    try {
        const data = await api('/api/whatsapp/templates/sync', { method: 'POST', body: JSON.stringify({}) });
        showToast('Templates synced from Meta (' + ((data.templates || []).length) + ').');
        await loadWhatsAppTemplates({ force: true });
    } catch (err) { showToast(err.message || 'Could not sync templates', 'error'); }
    finally { if (btn) btn.disabled = false; }
});
$('#waTemplateAddBtn')?.addEventListener('click', async () => {
    const name = ($('#waTemplateName')?.value || '').trim();
    const language = ($('#waTemplateLanguage')?.value || 'en').trim() || 'en';
    if (!name) { showToast('Template name is required', 'error'); return; }
    try {
        await api('/api/whatsapp/templates', { method: 'POST', body: JSON.stringify({ name, language }) });
        const n=$('#waTemplateName'); if(n) n.value='';
        showToast('Template saved.');
        await loadWhatsAppTemplates({ force: true });
    } catch (err) { showToast(err.message || 'Could not save template', 'error'); }
});
const waToolsPanel = () => $('#waComposerTools');
    const setWaToolsOpen = (open) => {
        const panel = waToolsPanel();
        const btn = $('#waToolsBtn');
        if (panel) panel.hidden = !open;
        btn?.setAttribute('aria-expanded', open ? 'true' : 'false');
        btn?.classList.toggle('is-open', open);
    };
    $('#waToolsBtn')?.addEventListener('click', () => {
        const panel = waToolsPanel();
        setWaToolsOpen(Boolean(panel?.hidden));
    });
    $('#waToolsCloseBtn')?.addEventListener('click', () => setWaToolsOpen(false));
    $('#waReplyInput')?.addEventListener('input', (e) => {
        const el = e.target;
        if (!(el instanceof HTMLTextAreaElement)) return;
        el.style.height = 'auto';
        el.style.height = Math.min(el.scrollHeight, 160) + 'px';
    });
    // Conversation pagination is handled by infinite scroll (IntersectionObserver) in loadWhatsAppConversations/waLoadMoreConversations.
/* Save Token reliability helpers (kept together for focused tests). */
const waSavingTokenIds = new Set();
let waTokenStatusCheckInflight = null;

function waTokenSaveErrorMessage(err) {
    if (err?.status === 401 || err?.category === 'auth' || /Session expired/i.test(String(err?.message || ''))) return 'Session expired — sign in again before saving a token.';
    if (err?.status === 403) return 'Only the owner can save WhatsApp access tokens.';
    if (err?.status === 404) return 'That WhatsApp number no longer exists.';
    if (err?.status === 400 || err?.category === 'validation') return 'The token was rejected. Check the value and try again.';
    if (err?.code === 'whatsapp_token_db_error' || err?.category === 'db') return 'Could not save the token because of a database error. The token was not cleared.';
    if ((err?.status || 0) >= 500 || err?.category === 'server_error') return 'Could not save the token because of a server error. The token was not cleared.';
    return 'Could not save the token. The token was not cleared.';
}

// Boolean-only status check. Uses a short bound and never re-renders the row,
// so an uncertain save does not destroy the token still in the input.
function checkWhatsAppTokenStatus(id) {
    if (waTokenStatusCheckInflight) return waTokenStatusCheckInflight;
    waTokenStatusCheckInflight = (async () => {
        const data = await api('/api/whatsapp/numbers', { timeoutMs: 15000 });
        const numbers = Array.isArray(data?.numbers) ? data.numbers : [];
        const number = numbers.find((n) => Number(n?.id) === id);
        return { found: !!number, hasToken: number?.hasToken === true };
    })().finally(() => { waTokenStatusCheckInflight = null; });
    return waTokenStatusCheckInflight;
}

async function saveWhatsAppNumberToken(saveTokenBtn) {
    const id = Number(saveTokenBtn.dataset?.waNumberSaveToken);
    if (!Number.isSafeInteger(id) || id <= 0 || waSavingTokenIds.has(id)) return;
    const row = saveTokenBtn.closest?.('.list-row');
    const input = row?.querySelector?.('[data-wa-token-input="' + id + '"]');
    const accessToken = String(input?.value || '').trim();
    if (!accessToken) { showToast('Enter the per-number access token first.', 'error'); input?.focus?.(); return; }

    const originalLabel = saveTokenBtn.textContent;
    waSavingTokenIds.add(id);
    saveTokenBtn.disabled = true;
    saveTokenBtn.setAttribute?.('aria-busy', 'true');
    saveTokenBtn.textContent = 'Saving…';
    try {
        await api('/api/whatsapp/numbers/' + id + '/token', { method: 'POST', body: JSON.stringify({ accessToken }) });

        // The POST confirms persistence; a forced reload must independently confirm
        // token status before clearing the input or claiming Available/Missing.
        let fresh = null;
        let refreshError = null;
        try {
            fresh = await loadWhatsAppNumbers({ force: true });
        } catch (err) {
            refreshError = err;
        }

        const numbers = !refreshError && Array.isArray(fresh?.numbers) ? fresh.numbers : null;
        const number = numbers ? numbers.find((n) => Number(n?.id) === id) : null;
        const confirmedTrue = number?.hasToken === true;
        const confirmedFalse = numbers !== null && number != null && number?.hasToken !== true;

        if (confirmedTrue) {
            if (input) input.value = '';
            showToast('Access token saved securely.', 'success');
        } else if (confirmedFalse) {
            showToast('Token save completed, but the server response did not confirm the token is saved. The token was not cleared.', 'error');
        } else {
            showToast('Token save succeeded, but its status could not be confirmed. The token was not cleared. Refresh status before re-entering the token.', 'error');
        }
    } catch (err) {
        if (err?.code === 'request_timeout' || err?.category === 'timeout') {
            let status = null;
            try { status = await checkWhatsAppTokenStatus(id); } catch (_statusErr) { /* still uncertain */ }
            if (status?.hasToken === true) {
                if (input) input.value = '';
                showToast('The request timed out, but the token is now saved. Token status confirmed.', 'success');
                void loadWhatsAppNumbers({ force: true }).catch(() => {});
            } else {
                showToast('Saving timed out; persistence is uncertain. Check token status before re-entering the token.', 'error');
            }
            return;
        }
        showToast(waTokenSaveErrorMessage(err), 'error');
    } finally {
        waSavingTokenIds.delete(id);
        saveTokenBtn.disabled = false;
        saveTokenBtn.textContent = originalLabel;
        saveTokenBtn.removeAttribute?.('aria-busy');
    }
}

$('#waNumbersRefreshBtn')?.addEventListener('click', () => loadWhatsAppNumbers({ force: true }));
$('#waNumberList')?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-wa-number-verify]');
    if (button) {
        const id = Number(button.dataset.waNumberVerify);
        if (!Number.isSafeInteger(id) || id <= 0) return;
        button.disabled = true;
        try {
            await api(`/api/whatsapp/numbers/${Number(button.dataset.waNumberVerify)}/verify`, { method: 'POST', body: JSON.stringify({}) });
            showToast('WhatsApp number verified.');
            await loadWhatsAppNumbers({ force: true });
            await loadWhatsAppInbox();
        } catch (err) {
            const details = err?.details && typeof err.details === 'object' ? ' (' + Object.entries(err.details).map(([k,v]) => k + ': ' + String(v)).join(', ') + ')' : '';
            showToast((err.message || 'Could not verify WhatsApp number') + details, 'error');
        } finally {
            button.disabled = false;
        }
        return;
    }
    const registerBtn = event.target.closest('[data-wa-number-register]');
    if (registerBtn) {
        const id = Number(registerBtn.dataset.waNumberRegister);
        if (!Number.isSafeInteger(id) || id <= 0) return;
        const pin = prompt('6-digit registration PIN for this number', '');
        if (pin === null) return;
        const trimmedPin = String(pin || '').trim();
        if (!/^\d{6}$/.test(trimmedPin)) { showToast('A 6-digit PIN is required', 'error'); return; }
        registerBtn.disabled = true;
        try {
            await api('/api/whatsapp/numbers/' + id + '/register', { method: 'POST', body: JSON.stringify({ pin: trimmedPin }) });
            showToast('Number registered for the Cloud API.');
            await loadWhatsAppNumbers({ force: true });
            await loadWhatsAppInbox();
        } catch (err) {
            const details = err?.details && typeof err.details === 'object' ? ' (' + Object.entries(err.details).map(([k,v]) => k + ': ' + String(v)).join(', ') + ')' : '';
            showToast((err.message || 'Could not register number for the Cloud API') + details, 'error');
        }
        finally { registerBtn.disabled = false; }
        return;
    }
    const connectBtn = event.target.closest('[data-wa-number-connect]');
    if (connectBtn) {
        const id = Number(connectBtn.dataset.waNumberConnect);
        if (!Number.isSafeInteger(id) || id <= 0) return;
        connectBtn.disabled = true;
        try {
            await api('/api/whatsapp/numbers/' + id + '/connect', { method: 'POST', body: JSON.stringify({}) });
            showToast('Number connected and ready.');
            await loadWhatsAppNumbers({ force: true });
            await loadWhatsAppInbox();
        } catch (err) {
            const details = err?.details && typeof err.details === 'object' ? ' (' + Object.entries(err.details).map(([k,v]) => k + ': ' + String(v)).join(', ') + ')' : '';
            showToast((err.message || 'Could not connect WhatsApp number') + details, 'error');
        }
        finally { connectBtn.disabled = false; }
        return;
    }
    const saveTokenBtn = event.target.closest('[data-wa-number-save-token]');
    if (saveTokenBtn) {
        await saveWhatsAppNumberToken(saveTokenBtn);
        return;
    }
    const editBtn = event.target.closest('[data-wa-number-edit-waba]');
    if (!editBtn) return;
    const id = Number(editBtn.dataset.waNumberEditWaba);
    if (!Number.isSafeInteger(id) || id <= 0) return;
    const row = editBtn.closest('.list-row');
    const meta = row?.querySelector('.row-meta')?.textContent || '';
    const match = meta.match(/WABA:\s*(.*)/);
    const current = match ? match[1].trim() : '';
    const entered = prompt('WABA ID for this number (leave blank to fetch from Meta, Cancel to keep unchanged)', current && current !== 'not set' ? current : '');
    if (entered === null) return;
    editBtn.disabled = true;
    try {
        if (entered.trim()) {
            await api('/api/whatsapp/numbers/' + id, { method: 'PATCH', body: JSON.stringify({ wabaId: entered.trim() }) });
        } else {
            try {
                await api('/api/whatsapp/numbers/' + id + '/use-env-waba', { method: 'POST', body: JSON.stringify({}) });
            } catch (envErr) {
                await api('/api/whatsapp/numbers/' + id + '/sync-waba', { method: 'POST', body: JSON.stringify({}) });
            }
        }
        await loadWhatsAppNumbers({ force: true });
    } catch (err) {
        showToast(err.message || 'Could not update WABA ID', 'error');
    } finally {
        editBtn.disabled = false;
    }
});
function waEmbeddedSetProgress(message, isError = false) {
    const el = $('#waEmbeddedSignupProgress');
    if (!el) return;
    el.textContent = message || '';
    el.style.color = isError ? 'var(--danger, #b42318)' : '';
}

function waEmbeddedRenderSteps(steps) {
    const el = $('#waEmbeddedSignupSteps');
    if (!el) return;
    const labels = {
        exchangeToken: 'Exchange authorization code',
        subscribeWaba: 'Subscribe WABA to app',
        saveNumber: 'Save number configuration',
        storeToken: 'Store access token securely',
        verifyNumber: 'Verify number with Meta',
        coexistenceOnboarding: 'Confirm Business App coexistence',
        registerNumber: 'Register number for Cloud API',
        connectNumber: 'Connect number',
    };
    const icons = { pending: 'fa-circle', ok: 'fa-check-circle', failed: 'fa-times-circle', skipped: 'fa-minus-circle' };
    const colors = { pending: '#6b7280', ok: '#059669', failed: '#dc2626', skipped: '#6b7280' };
    const entries = Object.entries(steps || {});
    el.innerHTML = entries.map(([key, value]) => {
        const label = labels[key] || key;
        const icon = icons[value] || icons.pending;
        const color = colors[value] || colors.pending;
        return `<div style="display:flex;gap:8px;align-items:center;color:${color}"><i class="fas ${icon}" style="width:14px"></i><span>${escapeHtml(label)}: ${escapeHtml(String(value))}</span></div>`;
    }).join('');
}

let _fbSdkPromise = null;
function loadFacebookSdk(appId, graphApiVersion) {
    if (window.FB && _fbSdkPromise) return _fbSdkPromise;
    if (_fbSdkPromise) return _fbSdkPromise;
    _fbSdkPromise = new Promise((resolve, reject) => {
        if (window.FB) {
            try { window.FB.init({ appId, cookie: false, xfbml: false, version: graphApiVersion || 'v26.0' }); } catch (_) {}
            return resolve(window.FB);
        }
        const prev = window.fbAsyncInit;
        window.fbAsyncInit = function () {
            try { if (typeof prev === 'function') prev(); } catch (_) {}
            try {
                window.FB.init({ appId, cookie: false, xfbml: false, version: graphApiVersion || 'v26.0' });
                resolve(window.FB);
            } catch (err) { reject(err); }
        };
        const existing = document.getElementById('facebook-jssdk');
        if (existing) { existing.addEventListener('error', () => reject(new Error('Facebook SDK failed to load'))); return; }
        const js = document.createElement('script');
        js.id = 'facebook-jssdk';
        js.async = true;
        js.defer = true;
        js.crossOrigin = 'anonymous';
        js.src = 'https://connect.facebook.net/en_US/sdk.js';
        js.onerror = () => reject(new Error('Facebook SDK failed to load. Check network/CSP/ad blocker.'));
        document.head.appendChild(js);
        setTimeout(() => { if (!window.FB) reject(new Error('Facebook SDK timed out loading')); }, 15000);
    });
    return _fbSdkPromise;
}

/** v4/v5 Embedded Signup differences are isolated here; no state is inferred client-side. */
function waEmbeddedSignupExtras(version, coexistenceOn) {
    if (version === 'v5') {
        return coexistenceOn
            ? { version: 'v5' }
            : { version: 'v5', features: [{ name: 'whatsapp_business_app_onboarding', enabled: false }] };
    }
    return coexistenceOn
        ? { version: 'v4', featureType: 'whatsapp_business_app_onboarding' }
        : { version: 'v4' };
}

function waParseEmbeddedSignupSession(version, data) {
    const root = data && typeof data === 'object' ? data : {};
    const type = String(root.type || '');
    if (type !== 'WA_EMBEDDED_SIGNUP') throw new Error('Invalid Embedded Signup session response.');
    const event = String(root.event || '').toUpperCase();
    const inner = root.data && typeof root.data === 'object' ? root.data : {};
    const phoneNumberId = String(inner.phone_number_id || inner.phoneNumberId || '').trim();
    let wabaId;
    if (version === 'v5') {
        const ids = Array.isArray(inner.messaging_account_ids) ? inner.messaging_account_ids : [];
        wabaId = String(ids[0] || '').trim();
    } else {
        wabaId = String(inner.waba_id || inner.wabaId || '').trim();
    }
    if (!/^\d{5,30}$/.test(phoneNumberId) || !/^\d{5,30}$/.test(wabaId)) {
        throw new Error('Embedded Signup did not return valid Meta IDs.');
    }
    return {
        phoneNumberId,
        wabaId,
        event,
        isOnBusinessApp: inner.is_on_biz_app === true,
        raw: root,
    };
}

/** Embedded Signup posts session info from Meta-controlled origins only. */
const WA_EMBEDDED_SIGNUP_ORIGINS = [
    'https://facebook.com',
    'https://www.facebook.com',
    'https://web.facebook.com',
];
function waIsTrustedEmbeddedSignupMessage(event) {
    let origin;
    try { origin = new URL(String(event && event.origin || '')).origin; } catch (_) { return false; }
    if (!WA_EMBEDDED_SIGNUP_ORIGINS.includes(origin)) return false;
    // A same-window post (or an untrusted synthetic event) is never accepted.
    if (!event.source || event.source === window) return false;
    if (event.isTrusted === false) return false;
    return true;
}

function waitForEmbeddedSignupSession(timeoutMs = 120000, version = 'v4') {
    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            window.removeEventListener('message', handler);
            reject(new Error('Embedded Signup timed out or was closed before completion.'));
        }, timeoutMs);
        function handler(event) {
            if (!waIsTrustedEmbeddedSignupMessage(event)) return;
            const data = event && event.data;
            if (!data || typeof data !== 'object') return;
            const type = String(data.type || '');
            if (type !== 'WA_EMBEDDED_SIGNUP') return;
            const payload = data.data && typeof data.data === 'object' ? data.data : {};
            const eventName = String(data.event || payload.event || '').toUpperCase();
            if (eventName === 'FINISH' || eventName === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                window.removeEventListener('message', handler);
                try {
                    resolve(waParseEmbeddedSignupSession(version, data));
                } catch (err) {
                    reject(err instanceof Error ? err : new Error('Invalid Embedded Signup session response.'));
                }
            } else if (eventName === 'CANCEL') {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                window.removeEventListener('message', handler);
                reject(new Error('Embedded Signup was cancelled.'));
            } else if (eventName === 'ERROR') {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                window.removeEventListener('message', handler);
                reject(new Error(String(payload.error_message || payload.error || 'Embedded Signup failed.')));
            }
        }
        window.addEventListener('message', handler);
    });
}

async function startWhatsAppEmbeddedSignup() {
    const btn = $('#waEmbeddedSignupBtn');
    const pin = String($('#waEmbeddedPin')?.value || '').trim();
    const displayNumberFallback = String($('#waEmbeddedDisplayNumber')?.value || '').trim();
    const employeeIdRaw = String($('#waEmbeddedEmployeeId')?.value || '').trim();
    const employeeId = employeeIdRaw ? Number(employeeIdRaw) : null;
    waEmbeddedRenderSteps({});

    const confirmed = confirm(
        'Start Meta WhatsApp Embedded Signup now?\n\n' +
        'This will open Meta/Facebook and can create a real onboarding session for the selected WhatsApp Business assets. ' +
        'Do this only after Meta App Dashboard setup/permissions are approved.\n\n' +
        'Continue?'
    );
    if (!confirmed) {
        waEmbeddedSetProgress('Embedded Signup cancelled before launch.');
        return;
    }

    if (btn) btn.disabled = true;
    waEmbeddedSetProgress('Loading Meta configuration...');
    try {
        const config = await api('/api/whatsapp/embedded-signup/config', { method: 'GET' });
        const appId = String(config.appId || '').trim();
        const configId = String(config.configId || '').trim();
        const graphApiVersion = String(config.graphApiVersion || 'v26.0').trim();
        const version = String(config.embeddedSignupVersion || 'v4') === 'v5' ? 'v5' : 'v4';
        if (config.embeddedSignupVersionWarning) showToast(String(config.embeddedSignupVersionWarning), 'error');
        const coexistenceOn = config.coexistenceEnabled === true;
        if (!appId) throw new Error('WA_APP_ID is not configured on the server.');
        if (!configId) throw new Error('WA_EMBEDDED_SIGNUP_CONFIG_ID is not configured on the server.');
        if (!coexistenceOn && !/^\d{6}$/.test(pin)) {
            waEmbeddedSetProgress('Enter the 6-digit Cloud API registration PIN before starting Embedded Signup.', true);
            $('#waEmbeddedPin')?.focus();
            return;
        }

        waEmbeddedSetProgress('Loading Facebook SDK...');
        await loadFacebookSdk(appId, graphApiVersion);

        waEmbeddedSetProgress('Waiting for Meta Embedded Signup. Complete the Meta dialog, then return here...');
        const sessionPromise = waitForEmbeddedSignupSession(180000, version);
        const loginPromise = new Promise((resolve, reject) => {
            window.FB.login((response) => {
                if (response && response.authResponse && response.authResponse.code) {
                    resolve(response.authResponse);
                } else {
                    reject(new Error('Meta login did not return an authorization code.'));
                }
            }, {
                config_id: configId,
                response_type: 'code',
                override_default_response_type: true,
                extras: waEmbeddedSignupExtras(version, coexistenceOn)
            });
        });

        const [auth, sessionInfo] = await Promise.all([loginPromise, sessionPromise]);
        const code = String(auth.code || '').trim();
        const wabaId = String(sessionInfo.wabaId || '').trim();
        const phoneNumberId = String(sessionInfo.phoneNumberId || '').trim();
        if (!code) throw new Error('Missing Embedded Signup authorization code.');
        if (!wabaId || !phoneNumberId) throw new Error('Embedded Signup did not return WABA ID and Phone Number ID.');

        let displayNumber = displayNumberFallback;
        if (!displayNumber) {
            displayNumber = String(prompt('Display phone number for this WhatsApp number (e.g. +2507...)', '') || '').trim();
        }
        if (!displayNumber) throw new Error('Display number is required to save the WhatsApp number.');

        waEmbeddedSetProgress('Exchanging code and completing onboarding on the server...');
        waEmbeddedRenderSteps({
            exchangeToken: 'pending', subscribeWaba: 'pending', saveNumber: 'pending', storeToken: 'pending', verifyNumber: 'pending',
            coexistenceOnboarding: coexistenceOn ? 'pending' : 'skipped', registerNumber: 'pending', connectNumber: 'pending'
        });

        const resp = await fetch('/api/whatsapp/numbers/embedded-signup/complete', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code, wabaId, phoneNumberId, displayNumber, pin, employeeId, embeddedSignupVersion: version, signupSession: sessionInfo.raw }),
        });
        const result = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            if (result && result.steps) waEmbeddedRenderSteps(result.steps);
            throw new Error(result.error || 'Embedded Signup failed.');
        }
        waEmbeddedRenderSteps(result.steps || {});
        waEmbeddedSetProgress(coexistenceOn ? 'WhatsApp Business App coexistence confirmed and connected.' : 'WhatsApp number connected and ready.');
        showToast('WhatsApp number onboarded successfully.');
        await loadWhatsAppNumbers({ force: true });
        await loadWhatsAppInbox();
    } catch (err) {
        const msg = (err && err.message) ? err.message : 'Embedded Signup failed.';
        waEmbeddedSetProgress(msg, true);
        showToast(msg, 'error');
        // Refresh list so partial progress (e.g. saved/verified) is visible.
        await loadWhatsAppNumbers().catch(() => {});
    } finally {
        if (btn) btn.disabled = false;
    }
}

$('#waEmbeddedSignupBtn')?.addEventListener('click', (e) => { e.preventDefault(); startWhatsAppEmbeddedSignup(); });

$('#waNumberCreateForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const payload = Object.fromEntries(new FormData(form).entries());
    payload.employeeId = String(payload.employeeId || '').trim() ? Number(payload.employeeId) : null;
    const status = $('#waNumberCreateStatus');
    status.textContent = 'Registering…';
    try {
        await api('/api/whatsapp/numbers', { method: 'POST', body: JSON.stringify(payload) });
        form.reset();
        status.textContent = 'WhatsApp number registered. Verify it in Meta, register it for the Cloud API and connect it.';
        await loadWhatsAppNumbers({ force: true });
        await loadWhatsAppInbox();
    } catch (err) { status.textContent = err.message || 'Could not register WhatsApp number.'; }
});
$('#waWebhookReviewRefresh')?.addEventListener('click', loadAmbiguousWebhookEvents);
$('#waTemplateSyncBtn')?.addEventListener('click', async () => {
    const entered = prompt('WABA ID (leave blank to use the registered WhatsApp number)');
    if (entered === null) return;
    const wabaId = entered.trim();
    try {
        const result = await api('/api/whatsapp/templates/sync', { method: 'POST', body: JSON.stringify(wabaId ? { wabaId } : {}), timeoutMs: 60000 });
        showToast(`Synced ${Number(result.synced || 0)} templates from Meta.`);
        await loadWhatsAppTemplates({ force: true });
    } catch (err) { showToast(err.message || 'Meta template sync failed', 'error'); }
});
$('#waPhoneFilter')?.addEventListener('change', loadWhatsAppInbox);

/* ======================================================================
 * App shell: one view per section, driven by the URL hash so every section
 * has its own route and can be deep-linked. Markup for each view lives in
 * index.html; this only shows one at a time and runs its loader.
 * ==================================================================== */
const VIEWS = {
    dashboard: { title: 'Dashboard', subtitle: 'Business overview', load: () => loadDashboard() },
    'access-denied': { title: 'Access not assigned', subtitle: 'Contact the owner to request access', load: () => {} },
    inventory: { title: 'Vehicle Inventory', subtitle: 'Every vehicle in stock', load: () => loadCars() },
    'vehicle-requests': { title: 'Vehicle Requests', subtitle: 'Broker vehicle requests and selected channels', load: () => loadVehicleRequests() },
    customers: { title: 'Customers', subtitle: 'Canonical customer profiles. Original inquiries remain preserved separately.', load: () => loadCustomers() },
    tasks: { title: 'Follow-up Center', subtitle: 'Due work, outcomes, and next actions', load: () => { if (window.loadFollowupCenter) window.loadFollowupCenter(); } },
    leads: { title: 'Leads & Follow-ups', subtitle: 'Original inquiries saved by the AI assistant', load: () => { if (window.__loadLeads) window.__loadLeads(); } },
    whatsapp: { title: 'WhatsApp Inbox', subtitle: 'Official WhatsApp Business conversations', load: () => loadWhatsAppInbox() },
    testdrives: { title: 'Test Drives', subtitle: 'Filtered view of customer leads', load: () => loadTestDrives() },
    charging: { title: 'Charging Stations', subtitle: 'Source status and sync health', load: () => { if (window.__loadCharging) window.__loadCharging(); } },
    catalogue: { title: 'EV Catalogue & Imports', subtitle: 'Discover and import EV drafts', load: () => { if (window.__loadDiscovery) window.__loadDiscovery(); } },

    crm: { title: 'Dealers & Partners', subtitle: 'Dealers, models, vehicles and offers', load: () => { if (window.__loadCrm) window.__loadCrm(); } },
    ai: { title: 'Vehicle Scraper & Imports', subtitle: 'Source and import vehicles', load: () => { if (window.__loadScrapedSites) window.__loadScrapedSites(); } },
    reports: { title: 'Reports & Analytics', subtitle: 'Computed from live records', load: () => loadReports() },
    settings: { title: 'Website Settings', subtitle: 'Your public site', load: () => { loadSettings(); loadCategories(); } },
    system: { title: 'System Settings', subtitle: 'Integrations and health', load: () => loadSystem() },
    employees: { title: 'Employee Management', subtitle: 'Staff accounts and access permissions', load: () => loadEmployees() },
    sessions: { title: 'Sessions & Devices', subtitle: 'Active logins, device recognition and login history', load: () => loadSessions() },
    approvals: { title: 'Owner Approvals', subtitle: 'Owner decisions and verification queue', load: () => loadOwnerApprovals() },
    finance: { title: 'Finance Desk', subtitle: 'Commission receipts, owner-approved shares and payouts', load: () => loadFinanceDesk() },
    loans: { title: 'Loan Applications', subtitle: 'Customer financing applications and bank follow-ups', load: () => loadLoans() },
    contracts: { title: 'Contracts', subtitle: 'Customer installment-sale agreements', load: () => loadContracts() },
};

let currentView = null;

function viewFromHash() {
    const m = String(window.location.hash || '').match(/^#\/([a-z-]+)/i);
    const name = m ? m[1].toLowerCase() : 'dashboard';
    return VIEWS[name] ? name : 'dashboard';
}

function switchView(name, options = {}) {
    if (!VIEWS[name]) name = 'dashboard';
    if (!currentSession.isAdmin && currentSession.employee && !employeeAllowedViews().includes(name)) name = employeeAllowedViews()[0] || 'access-denied';
    if (currentView === name && !options.force) return;
    currentView = name;

    const sectionName = VIEWS[name].section || name;
    document.querySelectorAll('.view').forEach((v) => { v.hidden = v.id !== `view-${sectionName}`; });
    document.querySelectorAll('.nav-item[data-view]').forEach((a) => {
        a.classList.toggle('active', a.dataset.view === name);
    });

    document.querySelectorAll('[data-view-link]').forEach((a) => {
        const active = a.dataset.viewLink === name;
        a.classList.toggle('is-active', active);
        if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    // Tasks & Reminders deep-links into the follow-up tab of the customer workspace.
    // Tasks & Reminders deep-links into the follow-up tab of the customer workspace.
    if (sectionName === 'customers') setCustomerWorkspace(name === 'tasks' ? 'followups' : 'add');

    const isWhatsAppWorkspace = sectionName === 'whatsapp';
    document.body.classList.toggle('wa-fullscreen', isWhatsAppWorkspace);
    $('#dashboard')?.classList.toggle('wa-fullscreen', isWhatsAppWorkspace);

    const meta = VIEWS[name];
    if ($('#pageTitle')) $('#pageTitle').textContent = meta.title;
    if ($('#pageSubtitle')) $('#pageSubtitle').textContent = meta.subtitle || '';
    document.title = `${meta.title} - DERRICK Motors Admin`;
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

/* ===== Role-dependent employee workspace dashboard ===== */
async function loadEmployeeDashboard() {
    const grid = $('#dashMetrics');
    if (!grid) return;
    const emp = currentSession.employee || {};
    const role = emp.role || 'employee';
    const meta = currentSession.roleMeta || {};
    const perms = new Set(currentSession.permissions || []);
    const month = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date());
    if ($('#dashCurrentMonth')) $('#dashCurrentMonth').textContent = month;
    grid.innerHTML = metricSkeleton().repeat(5);

    const [tasksResult, customersResult, notificationsResult, activityResult] = await Promise.allSettled([
        perms.has('tasks.read') ? api('/api/tasks') : Promise.resolve({ tasks: [] }),
        perms.has('customers.read') ? api('/api/customers') : Promise.resolve({ customers: [] }),
        perms.has('notifications.read') ? api('/api/notifications') : Promise.resolve({ notifications: [], unreadCount: 0 }),
        api('/api/admin/my-activity'),
    ]);
    const tasks = (tasksResult.status === 'fulfilled' && tasksResult.value.tasks) || [];
    const myTasks = tasks.filter((t) => Number(t.assignedEmployeeId) === Number(emp.id));
    const pending = myTasks.filter((t) => !['completed', 'cancelled'].includes(t.status));
    const now = new Date();
    const overdue = pending.filter((t) => t.dueAt && new Date(t.dueAt) < now);
    const today = pending.filter((t) => t.dueAt && new Date(t.dueAt).toDateString() === now.toDateString());
    const upcoming = pending.filter((t) => t.dueAt && new Date(t.dueAt) > now && new Date(t.dueAt).toDateString() !== now.toDateString());
    const customers = (customersResult.status === 'fulfilled' && customersResult.value.customers) || [];
    const notifications = (notificationsResult.status === 'fulfilled' && notificationsResult.value.notifications) || [];
    const unreadCount = (notificationsResult.status === 'fulfilled' && Number(notificationsResult.value.unreadCount)) || 0;
    const recentActivity = (activityResult.status === 'fulfilled' && activityResult.value.activity) || [];
    const fmt = (value) => value ? escapeHtml(String(value).slice(0, 16).replace('T', ' ')) : '-';

    const profile = $('#employeeDashboardProfile');
    if (profile) {
        const rawResponsibilities = emp.responsibilities || meta.responsibilities || [];
        const responsibilities = (Array.isArray(rawResponsibilities) ? rawResponsibilities : String(rawResponsibilities).split(/[\n,;]+/))
            .map((r) => String(r).trim()).filter(Boolean);
        profile.innerHTML = `
          <div class="ewc-profile-main">
            ${employeeAvatarHtml(emp, 'ewc-avatar-lg')}
            <div>
              <div class="ewc-profile-name">${escapeHtml(emp.fullName || 'Employee')}</div>
              <div class="ewc-meta">${escapeHtml(emp.position || meta.defaultPosition || role)}${emp.department || meta.department ? ' · ' + escapeHtml(emp.department || meta.department) : ''}</div>
              <div class="ewc-profile-badges">
                <span class="status-pill status-${emp.status === 'active' ? 'active' : 'inactive'}">${escapeHtml(emp.status || 'active')}</span>
                <span class="ewc-chip">Role: ${escapeHtml(role)}</span>
                <span class="ewc-chip">${perms.size} permissions</span>
                ${emp.lastLoginAt ? `<span class="ewc-chip">Last login: ${fmt(emp.lastLoginAt)}</span>` : ''}
              </div>
            </div>
          </div>
          ${responsibilities.length ? `<div class="ewc-resp"><strong>Responsibilities</strong><ul class="ewc-list">${responsibilities.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul></div>` : ''}
        `;
    }

    const cards = [
        { label: 'My open tasks', value: pending.length, tone: 'info' },
        { label: 'Overdue', value: overdue.length, tone: overdue.length ? 'danger' : '' },
        { label: 'Due today', value: today.length, tone: today.length ? 'warning' : '' },
        { label: 'Unread notifications', value: unreadCount, tone: unreadCount ? 'info' : '' },
        { label: perms.has('customers.read') ? 'My customers' : 'Recent activities', value: perms.has('customers.read') ? customers.length : recentActivity.length, tone: '' },
    ];
    grid.innerHTML = cards.map((c) => `<div class="metric-card ${c.tone || ''}"><span class="metric-label">${escapeHtml(c.label)}</span><strong class="metric-value">${Number(c.value)}</strong></div>`).join('');

    const taskRows = (list) => list.length ? list.slice(0, 5).map((t) => `<div class="list-row"><div class="row-main"><div class="row-title">${escapeHtml(t.title)}</div><div class="row-meta">${escapeHtml(t.status)} · Due ${fmt(t.dueAt)}</div></div></div>`).join('') : '<span class="settings-status">Nothing here.</span>';
    if ($('#dashTodayFollowups')) $('#dashTodayFollowups').innerHTML = taskRows(today);
    if ($('#dashOverdueFollowups')) $('#dashOverdueFollowups').innerHTML = taskRows(overdue);
    if ($('#dashUpcomingFollowups')) $('#dashUpcomingFollowups').innerHTML = taskRows(upcoming);
    const recentHeading = document.querySelector('#view-dashboard .executive-panel:nth-of-type(2) .panel-head h3, #view-dashboard .executive-work-grid:last-of-type .executive-panel:nth-child(2) h3');
    if (recentHeading) recentHeading.textContent = 'Notifications & recent activity';
    if ($('#dashRecentLeads')) {
        const notifRows = notifications.slice(0, 5).map((n) => `<div class="list-row"><div class="row-main"><div class="row-title">${n.readAt ? '' : '<i class="fas fa-circle small"></i> '}${escapeHtml(n.title || n.message || 'Notification')}</div><div class="row-meta">${fmt(n.createdAt)}</div></div></div>`).join('');
        const activityRows = recentActivity.slice(0, 5).map((a) => `<div class="list-row"><div class="row-main"><div class="row-title">${escapeHtml(a.action)}</div><div class="row-meta">${escapeHtml(a.subjectType)} #${Number(a.subjectId)} · ${fmt(a.createdAt)}</div></div></div>`).join('');
        $('#dashRecentLeads').innerHTML = (notifRows || '<span class="settings-status">No notifications.</span>') + (activityRows ? `<div class="ewc-divider"></div><strong class="ewc-subhead">Recent activity</strong>${activityRows}` : '');
    }
}

/* ===== Executive Overview (only verified live records are counted) ===== */
async function loadDashboard() {
    if (!currentSession.isAdmin) return loadEmployeeDashboard();
    const grid = $('#dashMetrics');
    if (!grid) return;
    const month = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date());
    if ($('#dashCurrentMonth')) $('#dashCurrentMonth').textContent = month;
    grid.innerHTML = metricSkeleton().repeat(6);
    if ($('#dashRecentInventory')) $('#dashRecentInventory').innerHTML = '<span class="settings-status">Loading…</span>';
    if ($('#dashRecentLeads')) $('#dashRecentLeads').innerHTML = '<span class="settings-status">Loading…</span>';
    if ($('#dashIntegrations')) $('#dashIntegrations').innerHTML = '<span class="settings-status">Loading…</span>';

    // These endpoints contain existing live records. CRM counts are optional so
    // an unavailable CRM schema never prevents the public inventory/lead view.
    const [carsR, leadsR, dealersR] = await Promise.allSettled([
        api('/api/cars'), api('/api/leads'), api('/api/crm/dealers')
    ]);
    const carList = carsR.status === 'fulfilled' ? (carsR.value.cars || []) : null;
    const leadList = leadsR.status === 'fulfilled' ? (leadsR.value.leads || []) : null;
    const dealerList = dealersR.status === 'fulfilled' ? (dealersR.value.dealers || []) : null;

    const thisMonthStart = new Date();
    thisMonthStart.setDate(1); thisMonthStart.setHours(0, 0, 0, 0);
    const monthLeads = leadList
        ? leadList.filter((l) => l.at && Number.isFinite(new Date(l.at).getTime()) && new Date(l.at) >= thisMonthStart).length
        : null;
    const activeDealers = dealerList ? dealerList.filter((d) => d.status === 'active').length : null;

    // Finance figures are derived only from recorded commission receipts and payout obligations.
    const financeBox = $('#dashFinanceMetrics');
    if (financeBox) {
        try {
            const finance = (await api('/api/finance/summary')).summary || {};
            const rwf = (value) => `${new Intl.NumberFormat('en-RW', { maximumFractionDigits: 0 }).format(Number(value || 0))} RWF`;
            const metrics = [
                ['Commission received', rwf(finance.received_rwf), 'Recorded receipt entries'],
                ['Expected commission', rwf(finance.expected_rwf), 'Expected, not yet fully received'],
                ['Showroom partner payouts', rwf(finance.partner_payable_rwf), 'Pending or approved payouts'],
                ['Referral rewards payable', rwf(finance.referrer_payable_rwf), 'Confidential internal amount'],
                ['Derrick Motors net commission', rwf(finance.net_after_payouts_rwf), 'After recorded payout obligations'],
                ['Outstanding commission', rwf(finance.outstanding_expected_rwf), 'Expected balance not yet received']
            ];
            financeBox.innerHTML = metrics.map(([label, value, sub]) => `<div class="finance-metric"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(sub)}</small></div>`).join('');
        } catch (err) {
            financeBox.innerHTML = `<div class="executive-empty"><strong>Finance summary unavailable</strong><p>${escapeHtml(err.message || 'Finance data could not be loaded.')}</p></div>`;
        }
    }

    const cards = [
        { label: 'New inquiries this month', value: monthLeads === null ? '—' : monthLeads, sub: leadList ? `${leadList.length} total saved inquiries` : errorText(leadsR), icon: 'fa-user-plus', empty: monthLeads === null, error: monthLeads === null },
        { label: 'Vehicles listed', value: carList === null ? '—' : carList.length, sub: carList ? `${carList.filter((c) => (c.status || 'available') === 'available').length} currently available` : errorText(carsR), icon: 'fa-car-side', empty: carList === null, error: carList === null },
        { label: 'Active deals', value: '—', sub: 'Customer deal workflow not connected', icon: 'fa-handshake', empty: true },
        { label: 'Pending bank loans', value: '—', sub: 'Loan tracking not connected', icon: 'fa-building-columns', empty: true },
        { label: 'Completed broker sales', value: '—', sub: 'Verified purchase records not connected', icon: 'fa-circle-check', empty: true },
        { label: 'Active showroom partners', value: activeDealers === null ? '—' : activeDealers, sub: dealerList ? `${dealerList.length} showroom records in CRM` : 'Showroom CRM unavailable', icon: 'fa-store', empty: activeDealers === null, error: activeDealers === null },
    ];
    grid.innerHTML = cards.map(metricCard).join('');

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);

    const renderTaskList = (el, tasks, emptyText) => {
        if (!el) return;
        el.innerHTML = tasks.length
            ? tasks.slice(0, 6).map((task) => `<div class="list-row"><span class="row-icon"><i class="fas fa-calendar-check"></i></span><div class="row-main"><div class="row-title">${escapeHtml(task.title)}</div><div class="row-meta">${escapeHtml(task.customerName || 'Customer')} - ${escapeHtml(task.employeeName || 'Employee')} - Due ${escapeHtml((task.dueAt || '').slice(0, 16).replace('T', ' '))}</div></div><span class="disc-pill ${task.priority === 'urgent' || task.priority === 'high' ? 'warn' : 'muted'}">${escapeHtml(task.priority)}</span></div>`).join('')
            : `<div class="executive-empty"><span class="empty-icon"><i class="fas fa-calendar-check"></i></span><strong>${emptyText}</strong><p>New follow-ups will appear here automatically.</p></div>`;
    };

    try {
        const taskData = await api('/api/tasks');
        const openTasks = (taskData.tasks || []).filter((task) => !['completed', 'cancelled'].includes(task.status) && task.dueAt);
        const classifier = (window.DMFollowup && window.DMFollowup.classifyFollowups) || function (tasks, now) {
            const start = new Date(now); start.setHours(0,0,0,0);
            const end = new Date(now); end.setHours(23,59,59,999);
            const today = [], overdue = [], upcoming = [];
            for (const task of tasks || []) {
                if (!task || !task.dueAt) continue;
                const due = new Date(task.dueAt);
                if (due < start) overdue.push(task);
                else if (due > end) upcoming.push(task);
                else today.push(task);
            }
            return { today, overdue, upcoming };
        };
        const classified = classifier(openTasks, new Date());
        const todayTasks = classified.today;
        const overdueTasks = classified.overdue;
        const upcomingTasks = classified.upcoming;

        renderTaskList($('#dashTodayFollowups'), todayTasks, 'No tasks due today');
        renderTaskList($('#dashOverdueFollowups'), overdueTasks, 'No overdue tasks');
        renderTaskList($('#dashUpcomingFollowups'), upcomingTasks, 'No upcoming tasks');
    } catch (err) {
        const msg = `<span class="settings-status error">${escapeHtml(err.message || 'Task feed unavailable')}</span>`;
        ['#dashTodayFollowups', '#dashOverdueFollowups', '#dashUpcomingFollowups'].forEach((sel) => {
            const el = $(sel);
            if (el) el.innerHTML = msg;
        });
    }

    const inv = $('#dashRecentInventory');
    if (inv) {
        if (!carList) inv.innerHTML = `<span class="settings-status error">${escapeHtml(errorText(carsR))}</span>`;
        else {
            const recent = carList.slice().sort((a, b) => Number(b.id || 0) - Number(a.id || 0)).slice(0, 5);
            inv.innerHTML = recent.length ? recent.map(carRowHtml).join('') : '<span class="settings-status">No vehicles yet. Add your first from Vehicle Inventory.</span>';
        }
    }

    const leadsBox = $('#dashRecentLeads');
    if (leadsBox) {
        if (!leadList) leadsBox.innerHTML = `<span class="settings-status error">${escapeHtml(errorText(leadsR))}</span>`;
        else {
            const recent = leadList.slice().reverse().slice(0, 5);
            leadsBox.innerHTML = recent.length ? recent.map(leadCardHtml).join('') : '<span class="settings-status">No customer inquiries yet.</span>';
        }
    }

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

    let reportData = null;
    let reportError = null;
    try { reportData = await api('/api/reports'); }
    catch (err) { reportError = err; }
    const results = reportData ? [
        { status: 'fulfilled', value: { cars: reportData.cars || [] } },
        { status: 'fulfilled', value: { leads: reportData.leads || [] } },
        { status: 'fulfilled', value: { customers: reportData.customers || [] } },
        { status: 'fulfilled', value: { loans: reportData.loans || [] } },
        { status: 'fulfilled', value: { referrals: reportData.referrals || [] } },
        { status: 'fulfilled', value: reportData.financeSummary || { summary: {} } },
        { status: 'fulfilled', value: reportData.financeCases || { cases: [] } },
        { status: 'fulfilled', value: reportData.payouts || { payouts: [] } },
    ] : Array.from({ length: 8 }, () => ({ status: 'rejected', reason: reportError }));
    const [carsR, leadsR, customersR, loansR, referralsR, financeSummaryR, financeCasesR, payoutsR] = results;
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

    const renderBreakdown = (selector, response, key, emptyText, statusLabels = {}) => {
        const el = $(selector);
        if (!el) return;
        if (response.status !== 'fulfilled') {
            el.innerHTML = `<span class="settings-status error">${escapeHtml(response.reason?.message || 'Data unavailable')}</span>`;
            return;
        }
        const rows = response.value[key] || [];
        if (!rows.length) { el.innerHTML = `<span class="settings-status">${escapeHtml(emptyText)}</span>`; return; }
        const counts = rows.reduce((acc, row) => {
            const status = String(row.status || 'unspecified');
            acc[status] = (acc[status] || 0) + 1;
            return acc;
        }, {});
        const total = rows.length;
        el.innerHTML = Object.entries(counts).sort((a,b) => b[1]-a[1]).map(([status,count]) =>
            `<div class="list-row"><div class="row-main"><div class="row-title">${escapeHtml(statusLabels[status] || status.replaceAll('_',' '))}</div><div class="row-meta">${Math.round(count * 100 / total)}% of recorded records</div></div><strong>${count}</strong></div>`
        ).join('') + `<div class="settings-status">${total} recorded records</div>`;
    };

    renderBreakdown('#reportCustomers', customersR, 'customers', 'No customer records are available yet.', {
        prospect: 'Prospects', active: 'Active customers', inactive: 'Inactive', archived: 'Archived'
    });
    renderBreakdown('#reportLoans', loansR, 'loans', 'No loan applications are available yet.', {
        draft: 'Draft', submitted: 'Submitted', under_review: 'Under review', approved: 'Approved', rejected: 'Rejected', disbursed: 'Disbursed', withdrawn: 'Withdrawn'
    });
    renderBreakdown('#reportReferrals', referralsR, 'referrals', 'No showroom referrals are available yet.', {
        sent: 'Sent', accepted: 'Accepted', visit_confirmed: 'Visit confirmed', purchase_confirmed: 'Purchase confirmed', declined: 'Declined', expired: 'Expired'
    });

    const financeEl = $('#reportFinance');
    if (financeEl) {
        if (financeSummaryR.status !== 'fulfilled') {
            financeEl.innerHTML = `<span class="settings-status error">${escapeHtml(financeSummaryR.reason?.message || 'Finance data unavailable')}</span>`;
        } else {
            const f = financeSummaryR.value.summary || {};
            const moneyRows = [
                ['Commission received', f.received_rwf], ['Expected commission', f.expected_rwf],
                ['Showroom payouts payable', f.partner_payable_rwf], ['Referrer rewards payable', f.referrer_payable_rwf],
                ['Net after committed/paid payouts', f.net_after_payouts_rwf], ['Outstanding expected', f.outstanding_expected_rwf]
            ];
            financeEl.innerHTML = moneyRows.map(([label,value]) =>
                `<div class="list-row"><div class="row-main"><div class="row-title">${escapeHtml(label)}</div></div><strong>${value == null ? '—' : formatRWF(Number(value))}</strong></div>`
            ).join('');
            if (financeCasesR.status === 'fulfilled') financeEl.innerHTML += `<div class="settings-status">${(financeCasesR.value.cases || []).length} commission cases recorded</div>`;
            if (payoutsR.status === 'fulfilled') financeEl.innerHTML += `<div class="settings-status">${(payoutsR.value.payouts || []).length} payout records recorded</div>`;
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
    $('#dashCreateFollowupBtn')?.addEventListener('click', () => { window.location.hash = '#/tasks'; });
    $('#dashSearchVehicleBtn')?.addEventListener('click', () => { window.location.hash = '#/inventory'; });
    $('#dashOpenWhatsAppBtn')?.addEventListener('click', () => { window.location.hash = '#/whatsapp'; });
    $('#dashScheduleTestDriveBtn')?.addEventListener('click', () => { window.location.hash = '#/testdrives'; });
    $('#dashAddCustomerBtn')?.addEventListener('click', () => { window.location.hash = '#/customers'; });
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
    initFinanceDesk();
    initSessions();
initOwnerApprovals();
    initLoans();
    initThemeControls();
    initLogin();
    initEmployeeManagement();
    initLogout();
    initModal();
    initSettings();
    initCategories();
    initConfirmModal();
    initAiTools();
    initCharging();
    initDiscovery();
    initCrm();
    initCustomers();
    initInventoryControls();
    initDashboardActions();
    // Let admins type "34M" / "34.5M" in any price field.
    document.addEventListener('blur', function (e) {
        var t = e.target;
        if (t && (t.id === 'carPrice' || (t.hasAttribute && t.hasAttribute('data-disc-price-input')))) {
            t.value = normalizePriceShorthand(t.value);
        }
    }, true);
    checkAuth();
});

/* ========================================
   Customer Office (canonical Customer 360 profiles)
   ======================================== */
let customerSearchTimer = null;
let customerEmployees = [];

/** Switch between the three jobs in the Customer workspace. */
function setCustomerWorkspace(tab) {
    const valid = ['add', 'followups', 'directory'].includes(tab) ? tab : 'add';
    document.querySelectorAll('#customerWorkspace [data-customer-tab]').forEach((button) => {
        const active = button.dataset.customerTab === valid;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('#customerWorkspace [data-customer-panel]').forEach((panel) => {
        panel.hidden = panel.dataset.customerPanel !== valid;
    });
}

async function loadCustomerEmployees() {
    if (!currentSession.isAdmin) return [];
    try {
        const data = await api('/api/admin/employees');
        customerEmployees = (data.employees || []).filter((employee) => employee.status === 'active');
    } catch { customerEmployees = []; }
    const options = '<option value="">Select employee</option>' + customerEmployees.map((e) => `<option value="${Number(e.id)}">${escapeHtml(e.fullName)} · ${escapeHtml(e.role)}</option>`).join('');
    const taskSelect = $('#taskEmployeeId');
    if (taskSelect) taskSelect.innerHTML = options;
    const taskEmployeeField = $('#taskEmployeeField');
    if (!currentSession.isAdmin) {
        if (taskEmployeeField) taskEmployeeField.hidden = true;
        if (taskSelect) taskSelect.required = false;
    }
    return customerEmployees;
}

async function loadCustomerTasks() {
    const tbody = $('#taskRows');
    if (!tbody) return;
    tbody.innerHTML = '<tr><td colspan="7">Loading follow-ups…</td></tr>';
    try {
        const data = await api('/api/tasks');
        const tasks = data.tasks || [];
        tbody.innerHTML = tasks.length ? tasks.map((task) => `<tr>
            <td><strong>${escapeHtml(task.title)}</strong>${task.description ? `<div class="muted small">${escapeHtml(task.description)}</div>` : ''}</td>
            <td>${escapeHtml(task.customerName || '—')}</td><td>${escapeHtml(task.employeeName || '—')}</td>
            <td>${escapeHtml((task.dueAt || '').replace('T', ' ').slice(0, 16))}</td>
            <td><span class="status-pill">${escapeHtml(task.priority)}</span></td>
            <td><span class="status-pill">${escapeHtml(task.status)}</span></td>
            <td>${task.status === 'completed' || task.status === 'cancelled' ? '—' : `<button class="btn-ghost btn-sm" data-task-complete="${Number(task.id)}">Complete</button>`}</td>
        </tr>`).join('') : '<tr><td colspan="7">No follow-ups have been created yet.</td></tr>';
    } catch (err) { tbody.innerHTML = `<tr><td colspan="7" class="error-text">${escapeHtml(err.message || 'Could not load tasks')}</td></tr>`; }
}

async function loadCustomers() {
    // These depend on an authenticated session, so they belong here (not in
    // initCustomers, which runs before login and would render stale 401 errors).
    await loadCustomerEmployees();
    await loadCustomerTasks();
    const canWriteCustomers = currentSession.isAdmin || currentSession.employee?.role === 'sales';
    const createPanel = document.querySelector('.customer-create-panel');
    if (createPanel) createPanel.hidden = !canWriteCustomers;
    const activeCustomerTab = document.querySelector('#customerWorkspace [data-customer-tab].active');
    if (!canWriteCustomers && activeCustomerTab?.dataset.customerTab === 'add') setCustomerWorkspace('directory');
    const body = $('#customerTableBody');
    if (!body) return;
    body.innerHTML = '<tr><td colspan="7">Loading customers…</td></tr>';
    const params = new URLSearchParams();
    const search = $('#customerSearch')?.value.trim();
    const status = $('#customerStatusFilter')?.value;
    if (search) params.set('search', search);
    if (status) params.set('status', status);
    try {
        const data = await api(`/api/customers?${params.toString()}`);
        const rows = data.customers || [];
        const customerSelect = $('#taskCustomerId');
        if (customerSelect) customerSelect.innerHTML = '<option value="">Select customer</option>' + rows.map((c) => `<option value="${Number(c.id)}">${escapeHtml(c.name)} · ${escapeHtml(c.phone || 'No phone')}</option>`).join('');
        if ($('#customerCount')) $('#customerCount').textContent = `${rows.length} customer${rows.length === 1 ? '' : 's'}`;
        const employeeOptions = '<option value="">Assign employee…</option>' + customerEmployees.map((e) => `<option value="${Number(e.id)}">${escapeHtml(e.fullName)}</option>`).join('');
        const assignments = currentSession.isAdmin ? await Promise.all(rows.map(async (c) => { try { const a = await api(`/api/customers/${Number(c.id)}/assignment`); return [c.id, a.assignment || null]; } catch { return [c.id, null]; } })) : [];
        const assignmentMap = new Map(assignments);
        body.innerHTML = rows.length ? rows.map((c) => { const assignment = assignmentMap.get(c.id); return `<tr>
            <td><strong>${escapeHtml(c.name)}</strong><div class="muted small">${escapeHtml(c.publicId)}</div></td>
            <td>${escapeHtml(c.phone || '—')}</td><td>${escapeHtml(c.whatsapp || '—')}</td>
            <td><span class="status-pill">${escapeHtml(c.status)}</span><div class="muted small">Source: ${escapeHtml(c.sourceType || 'unknown')} · Review: ${escapeHtml(c.sourceReviewStatus || 'pending')}</div><div class="muted small">Showroom help: ${c.showroomHelpApprovedAt ? (c.showroomHelpRequired ? 'Approved' : 'Not required') : 'Not reviewed'}</div></td>
            <td>${escapeHtml((c.createdAt || '').slice(0, 10) || '—')}</td>
            <td>${currentSession.isAdmin ? `<div class="customer-assignment-control"><span class="muted small">${escapeHtml(assignment?.employeeName || 'Unassigned')}</span><select aria-label="Assign employee" data-assignee-select="${Number(c.id)}">${employeeOptions}</select><button type="button" class="btn-ghost btn-sm" data-assign-customer="${Number(c.id)}">Assign</button></div>` : escapeHtml('Your assignment')}</td>
            <td>${currentSession.isAdmin ? `<button type="button" class="btn-ghost btn-sm" data-customer-owner-review="${Number(c.id)}">Owner review</button>` : ''} ${canWriteCustomers ? `<button type="button" class="btn-ghost btn-sm" data-customer-archive="${Number(c.id)}">Archive</button>` : ''}</td>
        </tr>`; }).join('') : '<tr><td colspan="7">No customer profiles found. Add a customer above or link an existing inquiry.</td></tr>';
    } catch (err) {
        body.innerHTML = `<tr><td colspan="7" class="error-text">${escapeHtml(err.message || 'Could not load customers')}</td></tr>`;
        if ($('#customerCount')) $('#customerCount').textContent = 'Unavailable';
    }
}

function initCustomers() {
    document.querySelectorAll('#customerWorkspace [data-customer-tab]').forEach((button) => {
        button.addEventListener('click', () => setCustomerWorkspace(button.dataset.customerTab));
    });
    $('#customerRefresh')?.addEventListener('click', () => loadCustomers());
    $('#taskRefresh')?.addEventListener('click', loadCustomerTasks);
    $('#taskCreateForm')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const payload = Object.fromEntries(new FormData(form).entries());
        payload.customerId = Number(payload.customerId);
        if (currentSession.isAdmin) payload.employeeId = Number(payload.employeeId);
        else delete payload.employeeId;
        payload.dueAt = new Date(payload.dueAt).toISOString();
        const status = $('#taskCreateStatus');
        status.textContent = 'Saving…';
        try { await api('/api/tasks', { method: 'POST', body: JSON.stringify(payload) }); form.reset(); status.textContent = 'Follow-up created.'; await loadCustomerTasks(); }
        catch (err) { status.textContent = err.message || 'Could not create follow-up.'; }
    });
    $('#taskRows')?.addEventListener('click', async (event) => {
        const button = event.target.closest('[data-task-complete]');
        if (!button) return;
        button.disabled = true;
        try { await api(`/api/tasks/${Number(button.dataset.taskComplete)}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'completed' }) }); await loadCustomerTasks(); }
        catch (err) { showToast(err.message || 'Could not update task', 'error'); button.disabled = false; }
    });
    $('#customerTableBody')?.addEventListener('click', async (event) => {
        const reviewButton = event.target.closest('[data-customer-owner-review]');
        if (reviewButton) {
            const customerId = Number(reviewButton.dataset.customerOwnerReview);
            const sourceDecision = prompt('Customer source decision: approved or rejected', 'approved');
            if (!sourceDecision) return;
            if (!['approved', 'rejected'].includes(sourceDecision)) { showToast('Enter approved or rejected', 'error'); return; }
            const showroomAnswer = prompt('Does this customer need showroom assistance? Enter yes or no', 'no');
            if (!showroomAnswer) return;
            const normalized = showroomAnswer.trim().toLowerCase();
            if (!['yes', 'no'].includes(normalized)) { showToast('Enter yes or no', 'error'); return; }
            try {
                await api(`/api/customers/${customerId}/owner-approval`, { method: 'PATCH', body: JSON.stringify({ sourceDecision, showroomHelpRequired: normalized === 'yes', note: 'Owner review from Customer Office' }) });
                await loadCustomers(); showToast('Customer source and showroom assistance decision saved.');
            } catch (err) { showToast(err.message || 'Owner review failed', 'error'); }
            return;
        }
        const assignButton = event.target.closest('[data-assign-customer]');
        if (assignButton) {
            const customerId = Number(assignButton.dataset.assignCustomer);
            const employeeId = Number($(`[data-assignee-select="${customerId}"]`)?.value);
            if (!employeeId) { showToast('Select an employee first', 'error'); return; }
            assignButton.disabled = true;
            try { await api(`/api/customers/${customerId}/assignment`, { method: 'POST', body: JSON.stringify({ employeeId, note: 'Assigned from Customer Office' }) }); await loadCustomers(); showToast('Customer assigned.'); }
            catch (err) { showToast(err.message || 'Could not assign customer', 'error'); assignButton.disabled = false; }
            return;
        }
    });
    $('#customerRefresh')?.addEventListener('click', loadCustomers);
    $('#customerStatusFilter')?.addEventListener('change', loadCustomers);
    $('#customerSearch')?.addEventListener('input', () => {
        clearTimeout(customerSearchTimer);
        customerSearchTimer = setTimeout(loadCustomers, 250);
    });
    $('#customerCreateForm')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const button = form.querySelector('button[type="submit"]');
        const status = $('#customerCreateStatus');
        const payload = Object.fromEntries(new FormData(form).entries());
        if (payload.budgetMin && payload.budgetMax && Number(payload.budgetMin) > Number(payload.budgetMax)) {
            if (status) status.textContent = 'Minimum budget cannot exceed maximum budget.';
            return;
        }
        button.disabled = true;
        if (status) status.textContent = 'Saving…';
        try {
            const result = await api('/api/customers', { method: 'POST', body: JSON.stringify(payload) });
            form.reset();
            if (status) status.textContent = result.candidates?.length ? `Created. Review ${result.candidates.length} possible duplicate(s).` : 'Customer created.';
            await loadCustomers();
        } catch (err) {
            if (status) status.textContent = err.message || 'Could not create customer.';
        } finally { button.disabled = false; }
    });
    $('#customerTableBody')?.addEventListener('click', async (event) => {
        const button = event.target.closest('[data-customer-archive]');
        if (!button) return;
        const id = Number(button.dataset.customerArchive);
        if (!Number.isSafeInteger(id) || id <= 0) return;
        if (!window.confirm('Archive this customer profile? The history will be retained.')) return;
        button.disabled = true;
        try { await api(`/api/customers/${id}/archive`, { method: 'POST', body: JSON.stringify({ reason: 'Archived from Customer Office' }) }); await loadCustomers(); }
        catch (err) { showToast(err.message || 'Could not archive customer', 'error'); button.disabled = false; }
    });
}

/* ========================================
   CRM (internal dealers, models, vehicles, offers)
   ======================================== */

/**
 * The internal CRM.
 *
 * Everything here talks to the real `/api/crm/*` routes through `api()`, which
 * carries the admin session cookie and surfaces the server's own error text.
 * There is no mock data on any path.
 *
 * Two rules shape the whole module:
 *
 *  - **Privacy.** A dealer name, contact, asking price or offer photo is never
 *    rendered outside this authenticated view, and no screen builds a public
 *    storage URL. Photos show a reference, not a link.
 *  - **No implicit writes.** Nothing activates, publishes, merges or deletes on
 *    its own. Every state change is a button the administrator pressed, and the
 *    destructive-looking ones go through `askConfirm`.
 *
 * All values that reach the DOM pass through `escapeHtml`, because dealer names
 * and notes are user-controlled text.
 */

const CRM_TABS = ['overview', 'dealers', 'partners', 'models', 'vehicles', 'offers', 'duplicates', 'activity', 'brokers'];

/** Cached lists so search filters without a round trip per keystroke. */
const crmCache = { dealers: [], models: [], vehicles: [], offers: [], activity: [], listings: [], partnerships: [], referrals: [], summary: null };

/**
 * The duplicate bands the API accepts (`DUPLICATE_SCORES` in `crm-types.ts`).
 * Kept here so the "Flag duplicate" action records the OD-3 scorer's own band —
 * a definite VIN match must not be stored as merely "possible".
 */
const DUPLICATE_SCORE_BANDS = ['definite', 'probable', 'possible', 'none'];

let crmTab = 'overview';

/** Whole RWF only (OD-7). Renders a number with thousands separators. */
function crmMoney(v) {
    if (v === null || v === undefined || v === '') return '—';
    const n = Number(v);
    if (!Number.isFinite(n)) return escapeHtml(String(v));
    return `${n.toLocaleString('en-US')} RWF`;
}

/** A small pill for status-shaped values. */
function crmPill(text, tone = '') {
    const cls = tone ? `crm-pill crm-pill-${tone}` : 'crm-pill';
    return `<span class="${cls}">${escapeHtml(String(text ?? '—'))}</span>`;
}

function crmToneForStatus(status) {
    const s = String(status || '');
    if (s === 'active' || s === 'available' || s === 'confirmed') return 'ok';
    if (s === 'draft' || s === 'prospect' || s === 'unknown' || s === 'unconfirmed') return 'warn';
    if (s === 'withdrawn' || s === 'inactive' || s === 'archived' || s === 'expired') return 'muted';
    return '';
}

function crmTimestamp(v) {
    if (!v) return '—';
    return escapeHtml(String(v).replace('T', ' ').slice(0, 19));
}

/** An empty state, so a screen with no rows never looks broken. */
function crmEmpty(message, actionHtml = '') {
    return `<div class="crm-empty">
        <i class="fas fa-inbox"></i>
        <p>${escapeHtml(message)}</p>
        ${actionHtml}
    </div>`;
}

/** A labeled value row used across the read-only detail lists. */
function crmField(label, value) {
    return `<div class="crm-field"><span>${escapeHtml(label)}</span><strong>${value}</strong></div>`;
}

/**
 * Renders the schema-missing state.
 *
 * While the CRM schema is unregistered (the PostgreSQL gate is still open), a
 * running app has no CRM tables and `/api/crm/*` answers 500. That is a state to
 * explain, not a blank screen — so the panel names the cause and the remedy.
 */
function crmShowGateNotice(on) {
    const el = $('#crmGateNotice');
    if (!el) return;
    el.hidden = !on;
    el.innerHTML = on
        ? '<i class="fas fa-triangle-exclamation"></i> <strong>CRM schema not initialised.</strong> ' +
          'The internal tables do not exist in this database yet, so these screens have nothing to read. ' +
          'Dealer, offer and photo data stays private either way.'
        : '';
}

/** `true` when a failed request looks like a missing-table error rather than a bug. */
function crmLooksUninitialised(err) {
    const m = String((err && err.message) || '').toLowerCase();
    return m.includes('no such table') || m.includes('does not exist') || m.includes('relation');
}

/* ===== Tab switching ===== */

function crmSwitchTab(name) {
    if (!CRM_TABS.includes(name)) name = 'overview';
    crmTab = name;

    document.querySelectorAll('#crmTabs .disc-tab').forEach((b) => {
        b.classList.toggle('active', b.dataset.crmTab === name);
    });
    CRM_TABS.forEach((t) => {
        const p = $(`#crm-panel-${t}`);
        if (p) p.hidden = t !== name;
    });

    if (name === 'overview') loadCrmOverview();
    if (name === 'dealers') loadCrmDealers();
    if (name === 'partners') loadCrmPartnerships();
    if (name === 'models') loadCrmModels();
    if (name === 'vehicles') loadCrmVehicles();
    if (name === 'offers') loadCrmOffers();
    if (name === 'duplicates') loadCrmDuplicates();
    if (name === 'activity') loadCrmActivity();
    if (name === 'brokers') loadCrmBrokers();
}

/* ===== Dashboard ===== */

async function loadCrmOverview() {
    const metrics = $('#crmMetrics');
    const attention = $('#crmAttention');
    if (!metrics) return;

    metrics.innerHTML = metricSkeleton().repeat(5);
    attention.innerHTML = '<span class="settings-status">Loading…</span>';

    try {
        const s = await api('/api/crm/summary');
        crmCache.summary = s;
        crmShowGateNotice(false);

        metrics.innerHTML = [
            metricCard({ label: 'Dealers', value: s.dealers, icon: 'fa-handshake', sub: 'All recorded dealers' }),
            metricCard({ label: 'Vehicle models', value: s.models, icon: 'fa-layer-group', sub: 'Canonical models' }),
            metricCard({ label: 'Physical vehicles', value: s.vehicles, icon: 'fa-car-side', sub: 'Individual units' }),
            metricCard({
                label: 'Active offers',
                value: s.activeOffers,
                icon: 'fa-tags',
                sub: `${s.offers} offer${s.offers === 1 ? '' : 's'} in total`,
            }),
            metricCard({
                label: 'Pending duplicate reviews',
                value: s.pendingDuplicates,
                icon: 'fa-clone',
                sub: s.pendingDuplicates === 0 ? 'Nothing awaiting a decision' : 'Flagged, not yet decided',
            }),
        ].join('');

        if (s.dealers === 0 && s.models === 0 && s.vehicles === 0 && s.offers === 0) {
            attention.innerHTML = crmEmpty(
                'No CRM records yet. Add a dealer first, then a vehicle model, then a physical vehicle, then an offer.',
                '<button type="button" class="btn-primary" id="crmEmptyAddDealer"><i class="fas fa-plus"></i> Add dealer</button>'
            );
            $('#crmEmptyAddDealer')?.addEventListener('click', () => crmSwitchTab('dealers'));
            return;
        }

        const stale = await api('/api/crm/dealer-offers/stale').catch(() => ({ offers: [] }));
        const rows = [];

        if (stale.offers.length) {
            rows.push(`<div class="crm-attention-row"><i class="fas fa-clock"></i>
                <span><strong>${stale.offers.length}</strong> offer${stale.offers.length === 1 ? '' : 's'} past the freshness window.</span>
                <button type="button" class="btn-ghost" id="crmGoStale">Review offers</button></div>`);
        }
        if (s.pendingDuplicates) {
            rows.push(`<div class="crm-attention-row"><i class="fas fa-clone"></i>
                <span><strong>${s.pendingDuplicates}</strong> duplicate flag${s.pendingDuplicates === 1 ? '' : 's'} awaiting a decision.</span>
                <button type="button" class="btn-ghost" id="crmGoDuplicates">Review duplicates</button></div>`);
        }

        attention.innerHTML = rows.length
            ? rows.join('')
            : crmEmpty('Nothing needs attention right now.');

        $('#crmGoStale')?.addEventListener('click', () => crmSwitchTab('offers'));
        $('#crmGoDuplicates')?.addEventListener('click', () => crmSwitchTab('duplicates'));
    } catch (err) {
        crmShowGateNotice(crmLooksUninitialised(err));
        metrics.innerHTML = '';
        attention.innerHTML = `<span class="settings-status">${escapeHtml(err.message)}</span>`;
    }
}

/* ===== Dealers ===== */

async function loadCrmDealers() {
    const box = $('#crmDealers');
    if (!box) return;
    box.innerHTML = '<span class="settings-status">Loading…</span>';
    try {
        const data = await api('/api/crm/dealers');
        crmCache.dealers = data.dealers || [];
        crmShowGateNotice(false);
        renderCrmDealers();
    } catch (err) {
        crmShowGateNotice(crmLooksUninitialised(err));
        box.innerHTML = `<span class="settings-status">${escapeHtml(err.message)}</span>`;
    }
}

function renderCrmDealers() {
    const box = $('#crmDealers');
    if (!box) return;

    const q = ($('#crmDealerSearch')?.value || '').trim().toLowerCase();
    const list = q
        ? crmCache.dealers.filter((d) =>
              [d.name, d.legalName, d.city, d.phone, d.email, d.location]
                  .filter(Boolean)
                  .some((v) => String(v).toLowerCase().includes(q))
          )
        : crmCache.dealers;

    if (!crmCache.dealers.length) {
        box.innerHTML = crmEmpty('No dealers yet.', '<button type="button" class="btn-primary" id="crmEmptyDealer"><i class="fas fa-plus"></i> Add dealer</button>');
        $('#crmEmptyDealer')?.addEventListener('click', () => openCrmDealerForm());
        return;
    }
    if (!list.length) {
        box.innerHTML = crmEmpty('No dealer matches that search.');
        return;
    }

    box.innerHTML = list
        .map((d) => {
            const contact = [d.phone, d.email].filter(Boolean).map(escapeHtml).join(' · ') || 'No contact recorded';
            const where = [d.city, d.country].filter(Boolean).map(escapeHtml).join(', ');
            return `<div class="crm-row" data-dealer="${d.id}">
                <div class="crm-row-main">
                    <div class="crm-row-title">${escapeHtml(d.name)} ${crmPill(d.status, crmToneForStatus(d.status))}</div>
                    <div class="crm-row-sub">${contact}${where ? ' · ' + where : ''}</div>
                    ${d.notes ? `<div class="crm-row-note">${escapeHtml(d.notes)}</div>` : ''}
                </div>
                <div class="crm-row-actions">
                    <button type="button" class="btn-ghost" data-dealer-edit="${d.id}"><i class="fas fa-pen"></i> Edit</button>
                    ${
                        d.archivedAt
                            ? ''
                            : `<button type="button" class="btn-ghost" data-dealer-archive="${d.id}"><i class="fas fa-box-archive"></i> Archive</button>`
                    }
                </div>
            </div>`;
        })
        .join('');

    box.querySelectorAll('[data-dealer-edit]').forEach((b) =>
        b.addEventListener('click', () => openCrmDealerForm(Number(b.dataset.dealerEdit)))
    );
    box.querySelectorAll('[data-dealer-archive]').forEach((b) =>
        b.addEventListener('click', () => {
            const id = Number(b.dataset.dealerArchive);
            // Archiving is deliberate, not a delete: the dealer and its history
            // stay in the record and are simply retired from active use.
            askConfirm(
                'Archive this dealer? It stays in history with its offers and is retired from active use.',
                async () => {
                    try {
                        await api(`/api/crm/dealers/${id}/archive`, {
                            method: 'POST',
                            body: JSON.stringify({ reason: 'archived from admin' }),
                        });
                        showToast('Dealer archived');
                        await loadCrmDealers();
                    } catch (err) {
                        showToast(err.message, 'error');
                    }
                },
                'Archive dealer'
            );
        })
    );
}

function openCrmDealerForm(id = null) {
    const d = id ? crmCache.dealers.find((x) => x.id === id) : null;
    const body = `
        <div class="form-group">
            <label for="crmDName">Name <span class="req">*</span></label>
            <input type="text" id="crmDName" maxlength="200" value="${escapeHtml(d?.name || '')}" required>
            <div id="crmDNameWarning" class="muted small" hidden></div>
        </div>
        <div class="form-group">
            <label for="crmDLegal">Legal name</label>
            <input type="text" id="crmDLegal" maxlength="200" value="${escapeHtml(d?.legalName || '')}">
        </div>
        <div class="crm-form-grid">
            <div class="form-group">
                <label for="crmDPhone">Phone</label>
                <input type="text" id="crmDPhone" maxlength="40" value="${escapeHtml(d?.phone || '')}">
            </div>
            <div class="form-group">
                <label for="crmDEmail">Email</label>
                <input type="email" id="crmDEmail" maxlength="200" value="${escapeHtml(d?.email || '')}">
            </div>
        </div>
        <div class="crm-form-grid">
            <div class="form-group">
                <label for="crmDWhatsapp">WhatsApp</label>
                <input type="text" id="crmDWhatsapp" maxlength="40" value="${escapeHtml(d?.whatsapp || '')}">
            </div>
            <div class="form-group">
                <label for="crmDLocation">Location</label>
                <input type="text" id="crmDLocation" maxlength="200" value="${escapeHtml(d?.location || '')}">
            </div>
        </div>
        <div class="crm-form-grid">
            <div class="form-group">
                <label for="crmDCity">City</label>
                <input type="text" id="crmDCity" maxlength="100" value="${escapeHtml(d?.city || '')}">
            </div>
            <div class="form-group">
                <label for="crmDStatus">Status</label>
                <select id="crmDStatus">
                    ${['prospect', 'active', 'inactive']
                        .map((s) => `<option value="${s}"${(d?.status || 'prospect') === s ? ' selected' : ''}>${s}</option>`)
                        .join('')}
                </select>
            </div>
        </div>
        <div class="form-group">
            <label for="crmDNotes">Notes</label>
            <textarea id="crmDNotes" rows="3" maxlength="2000">${escapeHtml(d?.notes || '')}</textarea>
        </div>
        <p class="muted small">Dealers have no login and no self-service access. This contact detail stays internal and is never published on the website.</p>
    `;

    openCrmModal(d ? 'Edit dealer' : 'Add dealer', body, async () => {
        const payload = {
            name: $('#crmDName').value.trim(),
            legalName: $('#crmDLegal').value.trim(),
            phone: $('#crmDPhone').value.trim(),
            email: $('#crmDEmail').value.trim(),
            whatsapp: $('#crmDWhatsapp').value.trim(),
            location: $('#crmDLocation').value.trim(),
            city: $('#crmDCity').value.trim(),
            status: $('#crmDStatus').value,
            notes: $('#crmDNotes').value.trim(),
        };
        if (!payload.name) throw new Error('Name is required');

        if (d) {
            await api(`/api/crm/dealers/${d.id}`, { method: 'PUT', body: JSON.stringify(payload) });
            await api(`/api/crm/dealers/${d.id}/status`, { method: 'POST', body: JSON.stringify({ status: payload.status }) });
            showToast('Dealer updated');
        } else {
            await api('/api/crm/dealers', { method: 'POST', body: JSON.stringify(payload) });
            showToast('Dealer created');
        }
        await loadCrmDealers();
    });

    // Non-blocking duplicate-name warning (plan §7.1). It only ever informs:
    // the save above proceeds whether or not a look-alike is shown.
    crmWarnDuplicateDealerName($('#crmDName'), $('#crmDNameWarning'), d?.id ?? null);
}

/**
 * Attaches a live, informational duplicate-name warning to a dealer name field.
 *
 * Suggests only — never blocks the save and never merges. A failed lookup is
 * silent: a warning feature must not become a reason a form cannot be used.
 */
function crmWarnDuplicateDealerName(input, warning, excludeId) {
    if (!input || !warning) return;
    let timer = null;

    const check = async () => {
        const name = input.value.trim();
        if (!name) {
            warning.hidden = true;
            warning.textContent = '';
            return;
        }
        try {
            const data = await api(
                `/api/crm/dealers/candidates?name=${encodeURIComponent(name)}` +
                    (excludeId ? `&excludeId=${encodeURIComponent(excludeId)}` : '')
            );
            const matches = data.candidates || [];
            if (!matches.length) {
                warning.hidden = true;
                warning.textContent = '';
                return;
            }
            warning.innerHTML = `<i class="fas fa-triangle-exclamation"></i> ${matches.length} dealer${
                matches.length === 1 ? '' : 's'
            } already use this name: ${matches.map((x) => escapeHtml(x.name)).join(', ')}. You can still save — nothing is merged.`;
            warning.hidden = false;
        } catch {
            warning.hidden = true;
        }
    };

    input.addEventListener('input', () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(check, 350);
    });
    input.addEventListener('blur', check);
}

/* ===== Showroom partnerships and customer referrals ===== */
async function loadCrmPartnerships() {
    const partnershipsBox = $('#crmPartnerships');
    const referralsBox = $('#crmReferrals');
    if (!partnershipsBox || !referralsBox) return;
    partnershipsBox.innerHTML = '<span class="settings-status">Loading…</span>';
    referralsBox.innerHTML = '<span class="settings-status">Loading…</span>';
    try {
        const [p, r] = await Promise.all([api('/api/crm/partnerships'), api('/api/crm/referrals')]);
        crmCache.partnerships = p.partnerships || [];
        crmCache.referrals = r.referrals || [];
        partnershipsBox.innerHTML = crmCache.partnerships.length ? crmCache.partnerships.map((x) => `
            <div class="crm-row"><div class="crm-row-main"><div class="crm-row-title">${escapeHtml(x.dealer_name || 'Showroom')} ${crmPill(x.status, crmToneForStatus(x.status))}</div>
            <div class="crm-row-sub">Partner share: ${Number(x.partner_share_pct)}% of commission received · Referral protection: ${x.protection_days ? `${Number(x.protection_days)} days` : 'Not set'}</div>
            ${x.agreement_reference ? `<div class="crm-row-note">Agreement: ${escapeHtml(x.agreement_reference)}</div>` : ''}</div>
            <div class="crm-row-actions"><button type="button" class="btn-ghost btn-sm" data-crm-partnership-status="${Number(x.id)}">Update status</button></div></div>`).join('') : crmEmpty('No showroom partnerships have been recorded yet.');
        referralsBox.innerHTML = crmCache.referrals.length ? crmCache.referrals.map((x) => `
            <div class="crm-row"><div class="crm-row-main"><div class="crm-row-title">${escapeHtml(x.customer_name || 'Customer')} → ${escapeHtml(x.dealer_name || 'Showroom')} ${crmPill(x.status, crmToneForStatus(x.status))}</div>
            <div class="crm-row-sub">Referral: ${escapeHtml(x.referral_code)} · Sent: ${escapeHtml(x.sent_at || '—')} · By: ${escapeHtml(x.sent_by || '—')}</div>
            ${x.confirmation_note ? `<div class="crm-row-note">${escapeHtml(x.confirmation_note)}</div>` : ''}</div>
            <div class="crm-row-actions"><button type="button" class="btn-ghost btn-sm" data-crm-referral-status="${Number(x.id)}">Update milestone</button></div></div>`).join('') : crmEmpty('No customer referrals have been sent yet.');
    } catch (err) {
        partnershipsBox.innerHTML = `<span class="settings-status">${escapeHtml(err.message)}</span>`;
        referralsBox.innerHTML = '<span class="settings-status">Referral data could not be loaded.</span>';
    }
}

/* ===== Vehicle models ===== */

async function loadCrmModels() {
    const box = $('#crmModels');
    if (!box) return;
    box.innerHTML = '<span class="settings-status">Loading…</span>';
    try {
        const data = await api('/api/crm/vehicle-models');
        crmCache.models = data.models || [];
        crmShowGateNotice(false);
        renderCrmModels();
    } catch (err) {
        crmShowGateNotice(crmLooksUninitialised(err));
        box.innerHTML = `<span class="settings-status">${escapeHtml(err.message)}</span>`;
    }
}

function crmModelLabel(m) {
    return [m.make, m.model].filter(Boolean).join(' ') +
        (m.variant ? ` ${m.variant}` : '') +
        (m.trim ? ` ${m.trim}` : '') +
        (m.modelYear ? ` (${m.modelYear})` : '');
}

function renderCrmModels() {
    const box = $('#crmModels');
    if (!box) return;

    const q = ($('#crmModelSearch')?.value || '').trim().toLowerCase();
    const list = q
        ? crmCache.models.filter((m) =>
              [m.make, m.model, m.variant, m.trim, m.modelYear].filter(Boolean).some((v) => String(v).toLowerCase().includes(q))
          )
        : crmCache.models;

    if (!crmCache.models.length) {
        box.innerHTML = crmEmpty('No vehicle models yet.', '<button type="button" class="btn-primary" id="crmEmptyModel"><i class="fas fa-plus"></i> Add model</button>');
        $('#crmEmptyModel')?.addEventListener('click', () => openCrmModelForm());
        return;
    }
    if (!list.length) {
        box.innerHTML = crmEmpty('No model matches that search.');
        return;
    }

    box.innerHTML = list
        .map((m) => {
            const specs = [
                m.bodyStyle ? escapeHtml(m.bodyStyle) : '',
                m.powertrainType ? escapeHtml(m.powertrainType) : '',
            ].filter(Boolean).join(' · ');
            const flagged = m.duplicateOfId !== null && m.duplicateDecision === null;
            const published = Boolean(m.publishedCarId);
            const priceLabel = m.listingPriceRwf ? formatRWF(m.listingPriceRwf) : 'no price set';
            // The two gates the publish route enforces, shown here so the admin
            // sees why a button is unavailable before clicking it.
            const canPublish = !published && !flagged && Boolean(m.listingPriceRwf);
            const publishBtn = published
                ? `<button type="button" class="btn-ghost" data-model-withdraw="${m.id}"><i class="fas fa-eye-slash"></i> Withdraw</button>`
                : `<button type="button" class="btn-ghost" data-model-publish="${m.id}" ${canPublish ? '' : 'disabled'}><i class="fas fa-upload"></i> Publish</button>`;
            return `<div class="crm-row">
                <div class="crm-row-main">
                    <div class="crm-row-title">${escapeHtml(crmModelLabel(m))}
                        ${crmPill(m.reviewStatus, crmToneForStatus(m.reviewStatus))}
                        ${crmPill(m.publicationStatus)}
                        ${flagged ? crmPill('possible duplicate', 'warn') : ''}
                        ${published ? crmPill(`listing #${m.publishedCarId}`, 'ok') : ''}
                    </div>
                    <div class="crm-row-sub">
                        ${specs ? specs + ' · ' : ''}<strong>${escapeHtml(priceLabel)}</strong> · <code>${escapeHtml(m.publicId)}</code>
                    </div>
                </div>
                <div class="crm-row-actions">
                    <button type="button" class="btn-ghost" data-model-price="${m.id}"><i class="fas fa-tag"></i> Price</button>
                    ${publishBtn}
                    <button type="button" class="btn-ghost" data-model-candidates="${m.id}"><i class="fas fa-clone"></i> Candidates</button>
                    <button type="button" class="btn-ghost" data-model-edit="${m.id}"><i class="fas fa-pen"></i> Edit</button>
                </div>
            </div>`;
        })
        .join('');

    box.querySelectorAll('[data-model-edit]').forEach((b) =>
        b.addEventListener('click', () => openCrmModelForm(Number(b.dataset.modelEdit)))
    );
    box.querySelectorAll('[data-model-candidates]').forEach((b) =>
        b.addEventListener('click', () => crmShowModelCandidates(Number(b.dataset.modelCandidates)))
    );
    box.querySelectorAll('[data-model-price]').forEach((b) =>
        b.addEventListener('click', () => crmOpenModelPrice(Number(b.dataset.modelPrice)))
    );
    box.querySelectorAll('[data-model-publish]').forEach((b) =>
        b.addEventListener('click', () => crmPublishModel(Number(b.dataset.modelPublish)))
    );
    box.querySelectorAll('[data-model-withdraw]').forEach((b) =>
        b.addEventListener('click', () => crmWithdrawModel(Number(b.dataset.modelWithdraw)))
    );
}

/**
 * Sets the model's public listing price — the number the publish gate copies into
 * the public listing. It is the administrator's own number, never a dealer's
 * asking price (which stays private).
 */
function crmOpenModelPrice(id) {
    const m = crmCache.models.find((x) => x.id === id);
    if (!m) return;
    const body = `
        <div class="crm-form-grid">
            <div class="form-group">
                <label for="crmMPrice">Listing price (RWF)</label>
                <input type="number" id="crmMPrice" min="1" step="1" value="${m.listingPriceRwf ?? ''}" placeholder="e.g. 25000000">
                <small class="muted">Whole Rwandan francs. This is the Derrick Motors price shown publicly; a dealer's asking price is never used.</small>
            </div>
        </div>
    `;
    openCrmModal('Listing price — ' + crmModelLabel(m), body, async () => {
        const raw = $('#crmMPrice').value.trim();
        const price = raw === '' ? null : Number(raw);
        if (price !== null && (!Number.isInteger(price) || price <= 0)) {
            throw new Error('Enter a whole number greater than zero, or leave it blank to clear.');
        }
        await api(`/api/crm/vehicle-models/${m.id}/listing-price`, {
            method: 'POST',
            body: JSON.stringify({ listingPriceRwf: price }),
        });
        showToast('Listing price saved');
        await loadCrmModels();
    });
}

/**
 * Publishes the model as its single public listing.
 *
 * The server is the source of truth for every refusal; this only surfaces the
 * reason. Publishing is idempotent server-side, so a double click cannot create
 * two listings.
 */
async function crmPublishModel(id) {
    const m = crmCache.models.find((x) => x.id === id);
    if (!m) return;
    if (!window.confirm(`Publish "${crmModelLabel(m)}" as a public website listing?`)) return;
    try {
        const res = await api(`/api/crm/vehicle-models/${id}/publish`, { method: 'POST', body: '{}' });
        showToast(`Published as website listing #${res.carId}`);
        await loadCrmModels();
    } catch (err) {
        showToast(err.message, 'error');
    }
}

/**
 * Withdraws a published listing (OD-14, W-A). The website listing is removed from
 * the public catalog but its page still resolves and its record is kept.
 */
async function crmWithdrawModel(id) {
    const m = crmCache.models.find((x) => x.id === id);
    if (!m) return;
    if (!window.confirm(`Withdraw the public listing for "${crmModelLabel(m)}"?\n\nThe record is kept and /car/${m.publishedCarId} still resolves, but the listing leaves the catalog.`)) return;
    try {
        await api(`/api/crm/vehicle-models/${id}/withdraw`, { method: 'POST', body: '{}' });
        showToast('Listing withdrawn');
        await loadCrmModels();
    } catch (err) {
        showToast(err.message, 'error');
    }
}

/**
 * Shows near-match candidates for a model.
 *
 * Informational only: it lists evidence and offers a duplicate flag. It never
 * merges, and picking a candidate does not delete or alter either record.
 */
async function crmShowModelCandidates(id) {
    const m = crmCache.models.find((x) => x.id === id);
    if (!m) return;

    let candidates = [];
    let failed = null;
    try {
        // Send the distinguishing fields too, so the OD-3 scorer can reach its
        // `probable` band ("same make, model, year and variant") instead of being
        // pinned at `possible`. Omitted fields simply fall back to the old query.
        const params = new URLSearchParams({ make: m.make, model: m.model });
        if (m.modelYear) params.set('modelYear', String(m.modelYear));
        if (m.variant) params.set('variant', m.variant);
        if (m.trim) params.set('trim', m.trim);
        if (m.bodyStyle) params.set('bodyStyle', m.bodyStyle);
        if (m.powertrainType) params.set('powertrainType', m.powertrainType);
        const data = await api(`/api/crm/vehicle-models/candidates?${params.toString()}`);
        candidates = data.candidates || [];
    } catch (err) {
        failed = err;
    }

    const others = candidates.filter((c) => c.model && c.model.id !== m.id).map((c) => ({ ...c.model, exact: c.exact, match: c.match }));
    const body = `
        <p class="muted small" style="margin-top:0">
            Possible matches for <strong>${escapeHtml(crmModelLabel(m))}</strong>. These are suggestions for a human to compare —
            nothing is merged automatically, and both records always remain.
        </p>
        ${failed ? `<span class="settings-status">${escapeHtml(failed.message)}</span>` : ''}
        ${
            others.length
                ? others
                      .map(
                          (c) => `<div class="crm-row">
                    <div class="crm-row-main">
                        <div class="crm-row-title">${escapeHtml(crmModelLabel(c))} ${c.exact ? crmPill('same key', 'warn') : ''}</div>
                        <div class="crm-row-sub">Score: ${escapeHtml(c.match ? c.match.confidence : '—')}</div>
                    </div>
                    <div class="crm-row-actions">
                        <button type="button" class="btn-ghost" data-flag-dup="${c.id}" data-flag-dup-score="${escapeHtml(c.match ? c.match.confidence : 'possible')}"><i class="fas fa-flag"></i> Flag duplicate</button>
                    </div>
                </div>`
                      )
                      .join('')
                : crmEmpty('No other model resembles this one.')
        }
    `;

    openCrmModal('Duplicate candidates', body, async () => {}, { hideSave: true });
    $('#crmModalBody')
        .querySelectorAll('[data-flag-dup]')
        .forEach((b) =>
            b.addEventListener('click', async () => {
                try {
                    // Record the OD-3 scorer's own band rather than a constant, so a
                    // definite VIN match is not stored as merely "possible". Falls
                    // back to "possible" only if the band is missing.
                    const band = DUPLICATE_SCORE_BANDS.includes(b.dataset.flagDupScore)
                        ? b.dataset.flagDupScore
                        : 'possible';
                    await api(`/api/crm/vehicle-models/${m.id}/duplicate`, {
                        method: 'POST',
                        body: JSON.stringify({ duplicateOfId: Number(b.dataset.flagDup), score: band }),
                    });
                    showToast('Flagged for review');
                    closeCrmModal();
                    await loadCrmModels();
                } catch (err) {
                    showToast(err.message, 'error');
                }
            })
        );
}

function openCrmModelForm(id = null) {
    const m = id ? crmCache.models.find((x) => x.id === id) : null;
    const body = `
        <div class="crm-form-grid">
            <div class="form-group">
                <label for="crmMMake">Make <span class="req">*</span></label>
                <input type="text" id="crmMMake" maxlength="100" value="${escapeHtml(m?.make || '')}" required>
            </div>
            <div class="form-group">
                <label for="crmMModel">Model <span class="req">*</span></label>
                <input type="text" id="crmMModel" maxlength="100" value="${escapeHtml(m?.model || '')}" required>
            </div>
        </div>
        <div class="crm-form-grid">
            <div class="form-group">
                <label for="crmMVariant">Variant</label>
                <input type="text" id="crmMVariant" maxlength="100" value="${escapeHtml(m?.variant || '')}">
            </div>
            <div class="form-group">
                <label for="crmMTrim">Trim</label>
                <input type="text" id="crmMTrim" maxlength="100" value="${escapeHtml(m?.trim || '')}">
            </div>
        </div>
        <div class="crm-form-grid">
            <div class="form-group">
                <label for="crmMYear">Model year</label>
                <input type="number" id="crmMYear" min="1900" max="2100" value="${m?.modelYear ?? ''}">
            </div>
            <div class="form-group">
                <label for="crmMBody">Body style</label>
                <input type="text" id="crmMBody" maxlength="50" value="${escapeHtml(m?.bodyStyle || '')}">
            </div>
        </div>
        <div class="form-group">
            <label for="crmMPowertrain">Powertrain</label>
            <input type="text" id="crmMPowertrain" maxlength="20" value="${escapeHtml(m?.powertrainType || '')}" placeholder="e.g. BEV">
        </div>
        <p class="muted small">Two models that look identical are allowed: make, model and year suggest a match but never enforce one, so distinct trims are never merged.</p>
    `;

    openCrmModal(m ? 'Edit vehicle model' : 'Add vehicle model', body, async () => {
        const payload = {
            make: $('#crmMMake').value.trim(),
            model: $('#crmMModel').value.trim(),
            variant: $('#crmMVariant').value.trim(),
            trim: $('#crmMTrim').value.trim(),
            modelYear: $('#crmMYear').value ? Number($('#crmMYear').value) : null,
            bodyStyle: $('#crmMBody').value.trim(),
            powertrainType: $('#crmMPowertrain').value.trim(),
        };
        if (!payload.make || !payload.model) throw new Error('Make and model are required');

        if (m) {
            await api(`/api/crm/vehicle-models/${m.id}`, { method: 'PUT', body: JSON.stringify(payload) });
            showToast('Model updated');
        } else {
            await api('/api/crm/vehicle-models', { method: 'POST', body: JSON.stringify(payload) });
            showToast('Model created');
        }
        await loadCrmModels();
    });
}

/* ===== Physical vehicles ===== */

async function loadCrmVehicles() {
    const box = $('#crmVehicles');
    if (!box) return;
    box.innerHTML = '<span class="settings-status">Loading…</span>';
    try {
        const data = await api('/api/crm/physical-vehicles');
        crmCache.vehicles = data.vehicles || [];
        // Listings ride along so a linked unit can show the listing's name
        // rather than a bare id. Failure is non-fatal: the row falls back to #id.
        if (!crmCache.listings.length) {
            crmCache.listings = (await api('/api/crm/listings').catch(() => ({ listings: [] }))).listings || [];
        }
        crmShowGateNotice(false);
        renderCrmVehicles();
    } catch (err) {
        crmShowGateNotice(crmLooksUninitialised(err));
        box.innerHTML = `<span class="settings-status">${escapeHtml(err.message)}</span>`;
    }
}

function crmModelNameFor(modelId) {
    const m = crmCache.models.find((x) => x.id === modelId);
    return m ? crmModelLabel(m) : `Model #${modelId}`;
}

/** The name of a linked website listing, once listings have been loaded. */
function crmListingNameFor(carsId) {
    const car = (crmCache.listings || []).find((c) => c.id === carsId);
    if (!car) return '';
    return car.year ? `${car.name} (${car.year})` : car.name;
}

function renderCrmVehicles() {
    const box = $('#crmVehicles');
    if (!box) return;

    const q = ($('#crmVehicleSearch')?.value || '').trim().toLowerCase();
    const list = q
        ? crmCache.vehicles.filter((v) => {
              const model = crmModelNameFor(v.modelId);
              return [v.internalRef, v.vin, v.plate, v.location, model]
                  .filter(Boolean)
                  .some((x) => String(x).toLowerCase().includes(q));
          })
        : crmCache.vehicles;

    if (!crmCache.vehicles.length) {
        box.innerHTML = crmEmpty('No physical vehicles yet.', '<button type="button" class="btn-primary" id="crmEmptyVehicle"><i class="fas fa-plus"></i> Add vehicle</button>');
        $('#crmEmptyVehicle')?.addEventListener('click', () => openCrmVehicleForm());
        return;
    }
    if (!list.length) {
        box.innerHTML = crmEmpty('No vehicle matches that search.');
        return;
    }

    box.innerHTML = list
        .map((v) => {
            const details = [
                v.mileageKm !== null && v.mileageKm !== undefined ? `${Number(v.mileageKm).toLocaleString('en-US')} km` : '',
                v.exteriorColor ? escapeHtml(v.exteriorColor) : '',
                v.condition ? escapeHtml(v.condition) : '',
                v.location ? escapeHtml(v.location) : '',
            ].filter(Boolean).join(' · ');
            const flagged = v.duplicateOfId !== null && v.duplicateDecision === null;
            return `<div class="crm-row">
                <div class="crm-row-main">
                    <div class="crm-row-title"><code>${escapeHtml(v.internalRef)}</code>
                        ${crmPill(v.operationalStatus, crmToneForStatus(v.operationalStatus))}
                        ${flagged ? crmPill('possible duplicate', 'warn') : ''}
                    </div>
                    <div class="crm-row-sub">${escapeHtml(crmModelNameFor(v.modelId))}${details ? ' · ' + details : ''}</div>
                    ${v.vin || v.plate ? `<div class="crm-row-note">${[v.vin ? 'VIN ' + escapeHtml(v.vin) : '', v.plate ? 'Plate ' + escapeHtml(v.plate) : ''].filter(Boolean).join(' · ')}</div>` : ''}
                    ${
                        v.carsId
                            ? `<div class="crm-row-note"><i class="fas fa-link"></i> Website listing #${v.carsId}${
                                  crmListingNameFor(v.carsId) ? ' — ' + escapeHtml(crmListingNameFor(v.carsId)) : ''
                              }</div>`
                            : ''
                    }
                </div>
                <div class="crm-row-actions">
                    <button type="button" class="btn-ghost" data-vehicle-candidates="${v.id}"><i class="fas fa-clone"></i> Candidates</button>
                    <button type="button" class="btn-ghost" data-vehicle-edit="${v.id}"><i class="fas fa-pen"></i> Edit</button>
                </div>
            </div>`;
        })
        .join('');

    box.querySelectorAll('[data-vehicle-edit]').forEach((b) =>
        b.addEventListener('click', () => openCrmVehicleForm(Number(b.dataset.vehicleEdit)))
    );
    box.querySelectorAll('[data-vehicle-candidates]').forEach((b) =>
        b.addEventListener('click', () => crmShowVehicleCandidates(Number(b.dataset.vehicleCandidates)))
    );
}

async function crmShowVehicleCandidates(id) {
    let candidates = [];
    let failed = null;
    try {
        const data = await api(`/api/crm/physical-vehicles/${id}/candidates`);
        candidates = data.candidates || [];
    } catch (err) {
        failed = err;
    }

    const rows = candidates.filter((c) => c.vehicle).map((c) => ({ ...c.vehicle, score: c.score, reason: c.reason, match: c.match }));
    const body = `
        <p class="muted small" style="margin-top:0">
            Computed evidence for unit #${id}. This suggests only — no record is merged, altered or removed.
        </p>
        ${failed ? `<span class="settings-status">${escapeHtml(failed.message)}</span>` : ''}
        ${
            rows.length
                ? rows
                      .map(
                          (c) => `<div class="crm-row">
                    <div class="crm-row-main">
                        <div class="crm-row-title">${escapeHtml(c.label || c.internalRef || ('Vehicle #' + c.id))} ${crmPill(c.score || '—', 'warn')}</div>
                        <div class="crm-row-sub">${escapeHtml(c.reason || '')}</div>
                    </div>
                    <div class="crm-row-actions">
                        <button type="button" class="btn-ghost" data-flag-vdup="${c.id}" data-flag-vdup-score="${escapeHtml(c.match ? c.match.confidence : 'possible')}"><i class="fas fa-flag"></i> Flag duplicate</button>
                    </div>
                </div>`
                      )
                      .join('')
                : crmEmpty('No other unit resembles this one.')
        }
    `;

    openCrmModal('Duplicate evidence', body, async () => {}, { hideSave: true });
    $('#crmModalBody')
        .querySelectorAll('[data-flag-vdup]')
        .forEach((b) =>
            b.addEventListener('click', async () => {
                try {
                    // Record the OD-3 scorer's own band rather than a constant (see the
                    // model-level action above for the rationale).
                    const band = DUPLICATE_SCORE_BANDS.includes(b.dataset.flagVdupScore)
                        ? b.dataset.flagVdupScore
                        : 'possible';
                    await api(`/api/crm/physical-vehicles/${id}/duplicate`, {
                        method: 'POST',
                        body: JSON.stringify({ duplicateOfId: Number(b.dataset.flagVdup), score: band }),
                    });
                    showToast('Flagged for review');
                    closeCrmModal();
                    await loadCrmVehicles();
                } catch (err) {
                    showToast(err.message, 'error');
                }
            })
        );
}

/**
 * The "choose an existing website listing" picker (Step A).
 *
 * Read-only by construction: it calls `GET /api/crm/listings` to search the
 * public inventory and stores only a `cars.id` on the CRM unit. It never offers
 * to create, edit or publish a listing.
 */
let crmListingTimer = null;

/** Shows which listing is currently linked to the unit being edited. */
function crmRenderChosenListing() {
    const box = $('#crmVListingChosen');
    if (!box) return;
    const id = Number($('#crmVListing').value) || null;
    if (!id) {
        box.innerHTML = '';
        return;
    }
    const car = (crmCache.listings || []).find((c) => c.id === id);
    box.innerHTML = `<div class="crm-chooser-chosen-row">
        <i class="fas fa-link"></i>
        <span>${car ? `${escapeHtml(car.name)}${car.year ? ` (${escapeHtml(String(car.year))})` : ''}` : `Inventory #${id}`}</span>
        ${car && car.status ? crmPill(car.status, crmToneForStatus(car.status)) : ''}
        <button type="button" class="btn-ghost" id="crmVListingClear"><i class="fas fa-xmark"></i> Unlink</button>
    </div>`;
    $('#crmVListingClear')?.addEventListener('click', () => {
        $('#crmVListing').value = '';
        crmRenderChosenListing();
    });
}

/** Searches the existing inventory and renders pickable rows. Never links on its own. */
async function crmSearchListings(term) {
    const results = $('#crmVListingResults');
    if (!results) return;
    const q = String(term || '').trim();

    try {
        const data = await api(`/api/crm/listings?q=${encodeURIComponent(q)}`);
        crmCache.listings = data.listings || [];
        crmRenderChosenListing();

        // With no search term, show the server's soft suggestions when it has any.
        const shown = q
            ? data.listings || []
            : data.suggested && data.suggested.length
              ? data.suggested
              : data.listings || [];

        if (!shown.length) {
            results.innerHTML = q
                ? '<div class="crm-chooser-empty">No listing matches that search.</div>'
                : '<div class="crm-chooser-empty">No website listings to choose from.</div>';
            return;
        }

        // Cap the rendered list: this is a picker, not a browser.
        results.innerHTML = shown
            .slice(0, 40)
            .map(
                (c) => `<button type="button" class="crm-chooser-item" data-listing-pick="${c.id}">
                    <span class="crm-chooser-name">${escapeHtml(c.name)}${c.year ? ` <span class="muted">(${escapeHtml(String(c.year))})</span>` : ''}</span>
                    ${c.status ? crmPill(c.status, crmToneForStatus(c.status)) : ''}
                    <span class="crm-chooser-id">#${c.id}</span>
                </button>`
            )
            .join('');

        results.querySelectorAll('[data-listing-pick]').forEach((b) =>
            b.addEventListener('click', () => {
                $('#crmVListing').value = b.dataset.listingPick;
                results.innerHTML = '';
                const search = $('#crmVListingSearch');
                if (search) search.value = '';
                crmRenderChosenListing();
            })
        );
    } catch (err) {
        results.innerHTML = `<div class="crm-chooser-empty">${escapeHtml(err.message)}</div>`;
    }
}

function initCrmListingChooser() {
    const search = $('#crmVListingSearch');
    if (!search) return;
    crmRenderChosenListing();

    search.addEventListener('input', () => {
        clearTimeout(crmListingTimer);
        crmListingTimer = setTimeout(() => crmSearchListings(search.value), 200);
    });
    search.addEventListener('focus', () => crmSearchListings(search.value));
}

function openCrmVehicleForm(id = null) {
    const v = id ? crmCache.vehicles.find((x) => x.id === id) : null;
    const modelOptions = crmCache.models
        .map((m) => `<option value="${m.id}"${v?.modelId === m.id ? ' selected' : ''}>${escapeHtml(crmModelLabel(m))}</option>`)
        .join('');

    const body = `
        <div class="form-group">
            <label for="crmVModel">Canonical model <span class="req">*</span></label>
            <select id="crmVModel" ${crmCache.models.length ? '' : 'disabled'}>
                <option value="">Select a model…</option>
                ${modelOptions}
            </select>
            ${crmCache.models.length ? '' : '<p class="muted small">Add a vehicle model first — every unit belongs to a canonical model.</p>'}
        </div>

        <!-- Step A: link to an existing website listing, read-only. -->
        <div class="form-group">
            <label for="crmVListingSearch">Existing website listing</label>
            <div class="search-field">
                <i class="fas fa-globe"></i>
                <input type="search" id="crmVListingSearch" placeholder="Search your inventory by name, brand or year…" autocomplete="off">
            </div>
            <input type="hidden" id="crmVListing" value="${v?.carsId ?? ''}">
            <div id="crmVListingChosen" class="crm-chooser-chosen"></div>
            <div id="crmVListingResults" class="crm-chooser"></div>
            <p class="muted small">
                Optional. Pick the listing this car already has on the website. This only records a link — your
                website listing is not created, changed, published or unpublished from here, and its retail price is
                never touched.
            </p>
        </div>

        <div class="crm-form-grid">
            <div class="form-group">
                <label for="crmVVin">VIN</label>
                <input type="text" id="crmVVin" maxlength="40" value="${escapeHtml(v?.vin || '')}">
            </div>
            <div class="form-group">
                <label for="crmVPlate">Plate</label>
                <input type="text" id="crmVPlate" maxlength="20" value="${escapeHtml(v?.plate || '')}">
            </div>
        </div>
        <div class="crm-form-grid">
            <div class="form-group">
                <label for="crmVMileage">Mileage (km)</label>
                <input type="number" id="crmVMileage" min="0" step="1" value="${v?.mileageKm ?? ''}">
            </div>
            <div class="form-group">
                <label for="crmVCondition">Condition</label>
                <input type="text" id="crmVCondition" maxlength="40" value="${escapeHtml(v?.condition || '')}">
            </div>
        </div>
        <div class="crm-form-grid">
            <div class="form-group">
                <label for="crmVExterior">Exterior colour</label>
                <input type="text" id="crmVExterior" maxlength="50" value="${escapeHtml(v?.exteriorColor || '')}">
            </div>
            <div class="form-group">
                <label for="crmVInterior">Interior colour</label>
                <input type="text" id="crmVInterior" maxlength="50" value="${escapeHtml(v?.interiorColor || '')}">
            </div>
        </div>
        <div class="crm-form-grid">
            <div class="form-group">
                <label for="crmVLocation">Location</label>
                <input type="text" id="crmVLocation" maxlength="200" value="${escapeHtml(v?.location || '')}">
            </div>
            <div class="form-group">
                <label for="crmVOperational">Operational status</label>
                <select id="crmVOperational">
                    ${['available', 'reserved', 'sold', 'in_transit', 'unknown']
                        .map((s) => `<option value="${s}"${(v?.operationalStatus || 'unknown') === s ? ' selected' : ''}>${s.replace('_', ' ')}</option>`)
                        .join('')}
                </select>
            </div>
        </div>
        <p class="muted small">This is an internal record of one physical car. Its status is separate from anything on the public site.</p>
    `;

    openCrmModal(v ? 'Edit physical vehicle' : 'Add physical vehicle', body, async () => {
        const modelId = Number($('#crmVModel').value);
        if (!modelId) throw new Error('A canonical model is required');
        const payload = {
            vin: $('#crmVVin').value.trim(),
            plate: $('#crmVPlate').value.trim(),
            mileageKm: $('#crmVMileage').value === '' ? null : Number($('#crmVMileage').value),
            condition: $('#crmVCondition').value.trim(),
            exteriorColor: $('#crmVExterior').value.trim(),
            interiorColor: $('#crmVInterior').value.trim(),
            location: $('#crmVLocation').value.trim(),
            operationalStatus: $('#crmVOperational').value,
            // Step A link. Empty string means "no listing chosen" and must clear
            // an existing link, so it is sent as an explicit null.
            carsId: $('#crmVListing').value === '' ? null : Number($('#crmVListing').value),
        };
        if (payload.mileageKm !== null && payload.mileageKm < 0) throw new Error('Mileage cannot be negative');
        if (v) {
            await api(`/api/crm/physical-vehicles/${v.id}`, { method: 'PUT', body: JSON.stringify(payload) });
            showToast('Vehicle updated');
        } else {
            await api('/api/crm/physical-vehicles', { method: 'POST', body: JSON.stringify({ ...payload, modelId }) });
            showToast('Vehicle created');
        }
        await loadCrmVehicles();
    });

    // The picker lives in the modal body, so it is wired after the body exists.
    initCrmListingChooser();
}

/* ===== Dealer offers ===== */

async function loadCrmOffers() {
    const box = $('#crmOffers');
    if (!box) return;
    box.innerHTML = '<span class="settings-status">Loading…</span>';
    try {
        // Dealers and vehicles are loaded alongside offers because a row shows
        // the dealer's name and the vehicle's internal reference. Without them
        // the row would fall back to "#1" for both, which is unreadable.
        const [data] = await Promise.all([
            api('/api/crm/dealer-offers'),
            crmCache.dealers.length ? Promise.resolve(null) : loadCrmDealers().catch(() => null),
            crmCache.vehicles.length ? Promise.resolve(null) : loadCrmVehicles().catch(() => null),
        ]);
        crmCache.offers = data.offers || [];
        crmShowGateNotice(false);
        renderCrmOffers();
    } catch (err) {
        crmShowGateNotice(crmLooksUninitialised(err));
        box.innerHTML = `<span class="settings-status">${escapeHtml(err.message)}</span>`;
    }
}

function crmDealerNameFor(dealerId) {
    const d = crmCache.dealers.find((x) => x.id === dealerId);
    return d ? d.name : `Dealer #${dealerId}`;
}

function renderCrmOffers() {
    const box = $('#crmOffers');
    if (!box) return;

    const q = ($('#crmOfferSearch')?.value || '').trim().toLowerCase();
    const list = q
        ? crmCache.offers.filter((o) => {
              const dealer = crmDealerNameFor(o.dealerId);
              const vehicle = (crmCache.vehicles.find((v) => v.id === o.physicalVehicleId) || {}).internalRef || '';
              return [dealer, vehicle, o.status, o.availability, String(o.askingPrice ?? '')]
                  .some((x) => String(x).toLowerCase().includes(q));
          })
        : crmCache.offers;

    if (!crmCache.offers.length) {
        box.innerHTML = crmEmpty('No dealer offers yet.', '<button type="button" class="btn-primary" id="crmEmptyOffer"><i class="fas fa-plus"></i> Add offer</button>');
        $('#crmEmptyOffer')?.addEventListener('click', () => openCrmOfferForm());
        return;
    }
    if (!list.length) {
        box.innerHTML = crmEmpty('No offer matches that search.');
        return;
    }

    box.innerHTML = list
        .map((o) => {
            const vehicle = crmCache.vehicles.find((v) => v.id === o.physicalVehicleId);
            const verified = o.verifiedAt ? `verified ${crmTimestamp(o.verifiedAt)}` : 'never verified';
            const isActive = o.status === 'active';
            return `<div class="crm-row">
                <div class="crm-row-main">
                    <div class="crm-row-title">${escapeHtml(crmDealerNameFor(o.dealerId))} → <code>${escapeHtml(vehicle?.internalRef || `#${o.physicalVehicleId}`)}</code>
                        ${crmPill(o.status, crmToneForStatus(o.status))}
                        ${crmPill(o.availability, crmToneForStatus(o.availability))}
                    </div>
                    <div class="crm-row-sub">
                        <strong>${crmMoney(o.askingPrice)}</strong> · ${escapeHtml(verified)}
                        ${o.sourceUrl ? ` · <a href="${escapeHtml(o.sourceUrl)}" target="_blank" rel="noopener noreferrer">source</a>` : ''}
                    </div>
                    ${o.notes ? `<div class="crm-row-note">${escapeHtml(o.notes)}</div>` : ''}
                </div>
                <div class="crm-row-actions">
                    <button type="button" class="btn-ghost" data-offer-photos="${o.id}"><i class="fas fa-image"></i> Photos</button>
                    <button type="button" class="btn-ghost" data-offer-price="${o.id}"><i class="fas fa-money-bill-wave"></i> Price</button>
                    <button type="button" class="btn-ghost" data-offer-verify="${o.id}" ${isActive ? '' : 'disabled title="Activate the offer first"'}><i class="fas fa-check"></i> Verify</button>
                    ${
                        isActive
                            ? `<button type="button" class="btn-ghost" data-offer-withdraw="${o.id}"><i class="fas fa-ban"></i> Withdraw</button>`
                            : `<button type="button" class="btn-ghost" data-offer-activate="${o.id}" ${o.status === 'withdrawn' || o.status === 'archived' ? 'disabled' : ''}><i class="fas fa-circle-check"></i> Activate</button>`
                    }
                    ${
                        o.status === 'archived'
                            ? ''
                            : `<button type="button" class="btn-ghost" data-offer-archive="${o.id}"><i class="fas fa-box-archive"></i> Archive</button>`
                    }
                    <button type="button" class="btn-ghost" data-offer-edit="${o.id}"><i class="fas fa-pen"></i> Edit</button>
                </div>
            </div>`;
        })
        .join('');

    box.querySelectorAll('[data-offer-edit]').forEach((b) => b.addEventListener('click', () => openCrmOfferForm(Number(b.dataset.offerEdit))));
    box.querySelectorAll('[data-offer-photos]').forEach((b) => b.addEventListener('click', () => crmShowOfferPhotos(Number(b.dataset.offerPhotos))));
    box.querySelectorAll('[data-offer-price]').forEach((b) => b.addEventListener('click', () => crmPromptPrice(Number(b.dataset.offerPrice))));
    box.querySelectorAll('[data-offer-verify]').forEach((b) => b.addEventListener('click', () => crmOfferAction(Number(b.dataset.offerVerify), 'verify', 'Offer marked verified')));
    box.querySelectorAll('[data-offer-withdraw]').forEach((b) =>
        b.addEventListener('click', () => {
            const id = Number(b.dataset.offerWithdraw);
            askConfirm('Withdraw this offer? It stays in history but is no longer active.', async () => {
                await crmOfferAction(id, 'withdraw', 'Offer withdrawn', { reason: 'withdrawn from admin' });
            }, 'Withdraw offer');
        })
    );
    box.querySelectorAll('[data-offer-activate]').forEach((b) => b.addEventListener('click', () => crmOfferAction(Number(b.dataset.offerActivate), 'activate', 'Offer activated')));
    box.querySelectorAll('[data-offer-archive]').forEach((b) =>
        b.addEventListener('click', () => {
            const id = Number(b.dataset.offerArchive);
            // Archive is the deliberate retirement that keeps evidence, unlike
            // withdraw which only ends active use. History is preserved either way.
            askConfirm(
                'Archive this offer? It is retired from active use and kept as history for evidence.',
                async () => {
                    await crmOfferAction(id, 'archive', 'Offer archived', { reason: 'archived from admin' });
                },
                'Archive offer'
            );
        })
    );
}

/** Runs a one-shot offer transition and refreshes the list. */
async function crmOfferAction(id, action, successMsg, payload = {}) {
    try {
        await api(`/api/crm/dealer-offers/${id}/${action}`, { method: 'POST', body: JSON.stringify(payload) });
        showToast(successMsg);
        await loadCrmOffers();
    } catch (err) {
        // The one-active-offer rule answers 409 with a plain sentence; show it.
        showToast(err.message, 'error');
    }
}

function crmPromptPrice(id) {
    const o = crmCache.offers.find((x) => x.id === id);
    const body = `
        <div class="form-group">
            <label for="crmOPriceNew">Asking price (whole RWF)</label>
            <input type="number" id="crmOPriceNew" min="0" step="1" value="${o?.askingPrice ?? ''}">
            <p class="muted small">Whole RWF only. Decimal amounts are rejected. This is the dealer's asking price and is never published as a retail price.</p>
        </div>
    `;
    openCrmModal('Record asking price', body, async () => {
        const raw = $('#crmOPriceNew').value;
        if (raw === '') throw new Error('Enter an amount, or leave the field and cancel');
        const n = Number(raw);
        if (!Number.isInteger(n)) throw new Error('Price must be a whole number of RWF');
        if (n < 0) throw new Error('Price cannot be negative');

        await api(`/api/crm/dealer-offers/${id}/price`, { method: 'POST', body: JSON.stringify({ askingPrice: n }) });
        showToast('Price recorded');
        await loadCrmOffers();
    });
}

function openCrmOfferForm(id = null) {
    const o = id ? crmCache.offers.find((x) => x.id === id) : null;
    const dealerOptions = crmCache.dealers
        .map((d) => `<option value="${d.id}"${o?.dealerId === d.id ? ' selected' : ''}>${escapeHtml(d.name)}</option>`)
        .join('');
    const vehicleOptions = crmCache.vehicles
        .map((v) => `<option value="${v.id}"${o?.physicalVehicleId === v.id ? ' selected' : ''}>${escapeHtml(v.internalRef)} — ${escapeHtml(crmModelNameFor(v.modelId))}</option>`)
        .join('');

    const canPick = crmCache.dealers.length > 0 && crmCache.vehicles.length > 0;

    const body = `
        ${canPick ? '' : '<div class="notice"><i class="fas fa-circle-info"></i> Add at least one dealer and one physical vehicle before creating an offer.</div>'}
        <div class="form-group">
            <label for="crmODealer">Dealer <span class="req">*</span></label>
            <select id="crmODealer" ${o ? 'disabled' : ''}>
                <option value="">Select a dealer…</option>
                ${dealerOptions}
            </select>
        </div>
        <div class="form-group">
            <label for="crmOVehicle">Physical vehicle <span class="req">*</span></label>
            <select id="crmOVehicle" ${o ? 'disabled' : ''}>
                <option value="">Select a vehicle…</option>
                ${vehicleOptions}
            </select>
        </div>
        <div class="crm-form-grid">
            <div class="form-group">
                <label for="crmOPrice">Asking price (whole RWF)</label>
                <input type="number" id="crmOPrice" min="0" step="1" value="${o?.askingPrice ?? ''}">
            </div>
            <div class="form-group">
                <label for="crmOCurrency">Currency</label>
                <input type="text" id="crmOCurrency" maxlength="3" value="${escapeHtml(o?.currency || 'RWF')}">
            </div>
        </div>
        <div class="form-group">
            <label for="crmOAvailability">Availability</label>
            <select id="crmOAvailability">
                ${['unknown', 'unconfirmed', 'confirmed', 'withdrawn', 'expired']
                    .map((s) => `<option value="${s}"${(o?.availability || 'unknown') === s ? ' selected' : ''}>${s}</option>`)
                    .join('')}
            </select>
            <p class="muted small">Availability is what the dealer reported, not a guarantee. Public wording always says to contact Derrick Motors to confirm.</p>
        </div>
        <div class="form-group">
            <label for="crmOSource">Source URL</label>
            <input type="url" id="crmOSource" maxlength="500" value="${escapeHtml(o?.sourceUrl || '')}">
        </div>
        <div class="form-group">
            <label for="crmONotes">Notes</label>
            <textarea id="crmONotes" rows="3" maxlength="2000">${escapeHtml(o?.notes || '')}</textarea>
        </div>
        ${o ? '' : '<p class="muted small">A new offer is saved as a draft. Activate it deliberately — at most one offer per dealer and vehicle may be active at a time.</p>'}
    `;

    openCrmModal(o ? 'Edit offer' : 'Add dealer offer', body, async () => {
        const priceRaw = $('#crmOPrice').value;
        let askingPrice = null;
        if (priceRaw !== '') {
            const n = Number(priceRaw);
            if (!Number.isInteger(n)) throw new Error('Price must be a whole number of RWF');
            if (n < 0) throw new Error('Price cannot be negative');
            askingPrice = n;
        }

        if (o) {
            await api(`/api/crm/dealer-offers/${o.id}`, {
                method: 'PUT',
                body: JSON.stringify({
                    currency: $('#crmOCurrency').value.trim(),
                    sourceUrl: $('#crmOSource').value.trim(),
                    notes: $('#crmONotes').value.trim(),
                }),
            });
            await api(`/api/crm/dealer-offers/${o.id}/availability`, {
                method: 'POST',
                body: JSON.stringify({ availability: $('#crmOAvailability').value }),
            });
            if (askingPrice !== (o.askingPrice ?? null)) {
                await api(`/api/crm/dealer-offers/${o.id}/price`, { method: 'POST', body: JSON.stringify({ askingPrice }) });
            }
            showToast('Offer updated');
        } else {
            const dealerId = Number($('#crmODealer').value);
            const physicalVehicleId = Number($('#crmOVehicle').value);
            if (!dealerId) throw new Error('A dealer is required');
            if (!physicalVehicleId) throw new Error('A physical vehicle is required');
            await api('/api/crm/dealer-offers', {
                method: 'POST',
                body: JSON.stringify({
                    dealerId,
                    physicalVehicleId,
                    askingPrice,
                    currency: $('#crmOCurrency').value.trim() || 'RWF',
                    availability: $('#crmOAvailability').value,
                    sourceUrl: $('#crmOSource').value.trim(),
                    notes: $('#crmONotes').value.trim(),
                }),
            });
            showToast('Offer created as a draft');
        }
        await loadCrmOffers();
    });
}

/**
 * Shows an offer's photo references, with the explicit representative decision
 * (OD-5) and a short-lived preview (T-B4, OD-4 / P1).
 *
 * Under the approved private-storage decision (P1) the bytes live in a private
 * bucket. The only way they become reachable is `GET …/photos/previews`, which
 * mints a **short-lived signed URL** after the admin check — so this screen
 * fetches that and shows a thumbnail when a signed URL exists, and the stored
 * reference as text when it does not. It **never** fabricates a public URL, and
 * marking a photo representative is a separate, explicit click.
 */
async function crmShowOfferPhotos(offerId) {
    let photos = [];
    let previews = new Map();
    let representative = [];
    let failed = null;
    try {
        const data = await api(`/api/crm/dealer-offers/${offerId}/photos`);
        photos = data.photos || [];
        representative = data.representative || [];
        // The signed-URL preview is best-effort: storage may be unconfigured, in
        // which case every previewUrl is null and the row shows text instead.
        try {
            const preview = await api(`/api/crm/dealer-offers/${offerId}/photos/previews`);
            previews = new Map((preview.photos || []).map((p) => [p.id, p.previewUrl]));
        } catch {
            previews = new Map();
        }
    } catch (err) {
        failed = err;
    }

    const body = `
        <p class="muted small" style="margin-top:0">
            Photo references. Images are held in private storage and are reached only through short-lived signed URLs —
            no public URL is ever created for a dealer photo. Marking one representative is the explicit decision that
            allows a photo to be considered for public use.
        </p>
        ${failed ? `<span class="settings-status">${escapeHtml(failed.message)}</span>` : ''}
        ${
            photos.length
                ? photos
                      .map((p) => {
                          const previewUrl = previews.get(p.id) || null;
                          return `<div class="crm-row">
                    <div class="crm-row-main">
                        <div class="crm-row-title"><code>${escapeHtml(p.url)}</code>
                            ${p.isRepresentative ? crmPill('representative', 'ok') : ''}
                            ${p.archivedAt ? crmPill('archived', 'muted') : ''}
                        </div>
                        <div class="crm-row-sub">position ${p.position}${p.attribution ? ' · ' + escapeHtml(p.attribution) : ''}
                            ${previewUrl ? ' · <a href="' + escapeHtml(previewUrl) + '" target="_blank" rel="noopener">preview (temporary)</a>' : ' · preview unavailable (storage not configured)'}
                        </div>
                    </div>
                    ${
                        p.archivedAt
                            ? ''
                            : `<div class="crm-row-actions">
                        <button type="button" class="btn-ghost" data-photo-rep="${p.id}" data-photo-rep-on="${p.isRepresentative ? '0' : '1'}">
                            <i class="fas fa-star"></i> ${p.isRepresentative ? 'Unmark' : 'Mark'} representative
                        </button>
                        <button type="button" class="btn-ghost" data-photo-archive="${p.id}"><i class="fas fa-box-archive"></i> Archive</button>
                    </div>`
                    }
                </div>`;
                      })
                      .join('')
                : crmEmpty('No photos recorded for this offer.')
        }
        <div class="crm-form-grid" style="margin-top:14px">
            <div class="form-group">
                <label for="crmPhotoRef">Add a photo reference</label>
                <input type="text" id="crmPhotoRef" maxlength="500" placeholder="e.g. offers/2026/abc.jpg">
            </div>
        </div>
        <button type="button" class="btn-ghost" id="crmPhotoAdd"><i class="fas fa-plus"></i> Attach reference</button>
        <p class="muted small">${representative.length} photo${representative.length === 1 ? '' : 's'} currently marked representative.</p>
    `;

    openCrmModal('Offer photos', body, async () => {}, { hideSave: true });
    $('#crmPhotoAdd')?.addEventListener('click', async () => {
        const ref = ($('#crmPhotoRef')?.value || '').trim();
        if (!ref) return showToast('Enter a reference first', 'error');
        try {
            await api(`/api/crm/dealer-offers/${offerId}/photos`, { method: 'POST', body: JSON.stringify({ reference: ref }) });
            showToast('Reference stored');
            closeCrmModal();
            crmShowOfferPhotos(offerId);
        } catch (err) {
            showToast(err.message, 'error');
        }
    });
    $('#crmModalBody')
        ?.querySelectorAll('[data-photo-rep]')
        .forEach((b) =>
            b.addEventListener('click', async () => {
                try {
                    await api(`/api/crm/offer-photos/${b.dataset.photoRep}/representative`, {
                        method: 'POST',
                        body: JSON.stringify({ isRepresentative: b.dataset.photoRepOn === '1' }),
                    });
                    showToast('Representative decision recorded');
                    closeCrmModal();
                    crmShowOfferPhotos(offerId);
                } catch (err) {
                    showToast(err.message, 'error');
                }
            })
        );
    $('#crmModalBody')
        ?.querySelectorAll('[data-photo-archive]')
        .forEach((b) =>
            b.addEventListener('click', async () => {
                try {
                    await api(`/api/crm/offer-photos/${b.dataset.photoArchive}/archive`, {
                        method: 'POST',
                        body: JSON.stringify({}),
                    });
                    showToast('Photo archived');
                    closeCrmModal();
                    crmShowOfferPhotos(offerId);
                } catch (err) {
                    showToast(err.message, 'error');
                }
            })
        );
}

/* ===== Duplicate review ===== */

async function loadCrmDuplicates() {
    const box = $('#crmDuplicates');
    if (!box) return;
    box.innerHTML = '<span class="settings-status">Loading…</span>';
    try {
        const [m, v] = await Promise.all([
            api('/api/crm/vehicle-models').catch(() => ({ models: [] })),
            api('/api/crm/physical-vehicles').catch(() => ({ vehicles: [] })),
        ]);
        crmCache.models = m.models || [];
        crmCache.vehicles = v.vehicles || [];
        crmShowGateNotice(false);
        renderCrmDuplicates();
    } catch (err) {
        crmShowGateNotice(crmLooksUninitialised(err));
        box.innerHTML = `<span class="settings-status">${escapeHtml(err.message)}</span>`;
    }
}

function renderCrmDuplicates() {
    const box = $('#crmDuplicates');
    if (!box) return;

    const flaggedModels = crmCache.models.filter((m) => m.duplicateOfId !== null);
    const flaggedVehicles = crmCache.vehicles.filter((v) => v.duplicateOfId !== null);

    if (!flaggedModels.length && !flaggedVehicles.length) {
        box.innerHTML = crmEmpty('No suspected duplicates. Nothing has been flagged for review.');
        return;
    }

    const modelRows = flaggedModels
        .map((m) => {
            const other = crmCache.models.find((x) => x.id === m.duplicateOfId);
            const decided = m.duplicateDecision !== null;
            return `<div class="crm-row">
                <div class="crm-row-main">
                    <div class="crm-row-title">${escapeHtml(crmModelLabel(m))}
                        ${crmPill(m.duplicateScore || 'possible', 'warn')}
                        ${decided ? crmPill('decided: ' + m.duplicateDecision, 'ok') : crmPill('awaiting decision')}
                    </div>
                    <div class="crm-row-sub">Looks like: ${other ? escapeHtml(crmModelLabel(other)) : `#${m.duplicateOfId}`}${decided ? ` · by ${escapeHtml(m.duplicateDecidedBy || '—')} at ${crmTimestamp(m.duplicateDecidedAt)}` : ''}</div>
                </div>
                ${
                    decided
                        ? ''
                        : `<div class="crm-row-actions">
                            <button type="button" class="btn-ghost" data-model-same="${m.id}"><i class="fas fa-clone"></i> Mark same</button>
                            <button type="button" class="btn-ghost" data-model-distinct="${m.id}"><i class="fas fa-check"></i> Mark distinct</button>
                        </div>`
                }
            </div>`;
        })
        .join('');

    const vehicleRows = flaggedVehicles
        .map((v) => {
            const decided = v.duplicateDecision !== null;
            return `<div class="crm-row">
                <div class="crm-row-main">
                    <div class="crm-row-title"><code>${escapeHtml(v.internalRef)}</code>
                        ${crmPill(v.duplicateScore || 'possible', 'warn')}
                        ${decided ? crmPill('decided: ' + v.duplicateDecision, 'ok') : crmPill('awaiting decision')}
                    </div>
                    <div class="crm-row-sub">Looks like unit #${v.duplicateOfId}${decided ? ` · decided at ${crmTimestamp(v.duplicateDecidedAt)}` : ''}</div>
                </div>
                ${
                    decided
                        ? ''
                        : `<div class="crm-row-actions">
                            <button type="button" class="btn-ghost" data-vehicle-same="${v.id}"><i class="fas fa-clone"></i> Mark same</button>
                            <button type="button" class="btn-ghost" data-vehicle-distinct="${v.id}"><i class="fas fa-check"></i> Mark distinct</button>
                        </div>`
                }
            </div>`;
        })
        .join('');

    box.innerHTML =
        (modelRows ? `<h4 class="crm-subhead">Vehicle models</h4>${modelRows}` : '') +
        (vehicleRows ? `<h4 class="crm-subhead">Physical vehicles</h4>${vehicleRows}` : '');

    const decide = async (kind, id, decision) => {
        try {
            await api(`/api/crm/${kind === 'model' ? 'vehicle-models' : 'physical-vehicles'}/${id}/duplicate`, {
                method: 'POST',
                body: JSON.stringify({ decision }),
            });
            showToast(decision === 'same' ? 'Recorded as the same' : 'Recorded as distinct');
            await loadCrmDuplicates();
        } catch (err) {
            showToast(err.message, 'error');
        }
    };

    box.querySelectorAll('[data-model-same]').forEach((b) => b.addEventListener('click', () => decide('model', Number(b.dataset.modelSame), 'same')));
    box.querySelectorAll('[data-model-distinct]').forEach((b) => b.addEventListener('click', () => decide('model', Number(b.dataset.modelDistinct), 'distinct')));
    box.querySelectorAll('[data-vehicle-same]').forEach((b) => b.addEventListener('click', () => decide('vehicle', Number(b.dataset.vehicleSame), 'same')));
    box.querySelectorAll('[data-vehicle-distinct]').forEach((b) => b.addEventListener('click', () => decide('vehicle', Number(b.dataset.vehicleDistinct), 'distinct')));
}

/* ===== Activity history ===== */

async function loadCrmActivity() {
    const box = $('#crmActivity');
    if (!box) return;
    box.innerHTML = '<span class="settings-status">Loading…</span>';
    try {
        const data = await api('/api/crm/activity?limit=200');
        crmCache.activity = data.events || [];
        crmShowGateNotice(false);
        renderCrmActivity();
    } catch (err) {
        crmShowGateNotice(crmLooksUninitialised(err));
        box.innerHTML = `<span class="settings-status">${escapeHtml(err.message)}</span>`;
    }
}

async function loadCrmBrokers() {
    const box = $('#crmBrokers');
    if (!box) return;
    box.innerHTML = '<span class="settings-status">Loading...</span>';
    try {
        const data = await api('/api/whatsapp/broker-applications');
        const apps = data.applications || [];
        crmShowGateNotice(false);
        if (!apps.length) {
            box.innerHTML = crmEmpty('No broker applications yet.');
            return;
        }
        box.innerHTML = apps.map((a) => `
            <div class="crm-row">
                <div class="crm-row-main">
                    <div class="crm-row-title">${escapeHtml(a.full_name || 'Unnamed applicant')}</div>
                    <div class="crm-row-sub">${escapeHtml(a.phone || '')} · ${escapeHtml(a.location || 'Location not provided')} · ${escapeHtml(a.vehicle_categories || 'Categories not provided')}</div>
                    <div class="crm-row-sub">Status: ${escapeHtml(a.status || 'PENDING_APPROVAL')} · Submitted ${escapeHtml(a.submitted_at || '')}</div>
                </div>
                <div class="crm-row-actions">
                    ${a.status === 'PENDING_APPROVAL' ? `
                        <button type="button" class="btn-primary" data-broker-approve="${a.id}"><i class="fas fa-check"></i> Approve</button>
                        <button type="button" class="btn-danger" data-broker-reject="${a.id}"><i class="fas fa-xmark"></i> Reject</button>
                    ` : ''}
                </div>
            </div>
        `).join('');

        box.querySelectorAll('[data-broker-approve]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                try {
                    await api(`/api/whatsapp/broker-applications/${btn.dataset.brokerApprove}`, { method: 'PATCH', body: JSON.stringify({ action: 'approve' }) });
                    showToast('Broker application approved');
                    await loadCrmBrokers();
                } catch (err) { showToast(err.message, 'error'); }
            });
        });
        box.querySelectorAll('[data-broker-reject]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const reason = prompt('Rejection reason:');
                if (!reason) return;
                try {
                    await api(`/api/whatsapp/broker-applications/${btn.dataset.brokerReject}`, { method: 'PATCH', body: JSON.stringify({ action: 'reject', reason }) });
                    showToast('Broker application rejected');
                    await loadCrmBrokers();
                } catch (err) { showToast(err.message, 'error'); }
            });
        });
    } catch (err) {
        crmShowGateNotice(crmLooksUninitialised(err));
        box.innerHTML = `<span class="settings-status">${escapeHtml(err.message)}</span>`;
    }
}

function crmActionLabel(action) {
    return String(action || '').replace(/_/g, ' ');
}

/** A subject token (`dealer_offer`) shown as words, without the underscore. */
function crmSubjectLabel(subject) {
    return String(subject || '').replace(/_/g, ' ');
}

function renderCrmActivity() {
    const box = $('#crmActivity');
    if (!box) return;

    const q = ($('#crmActivityFilter')?.value || '').trim().toLowerCase();
    const list = q ? crmCache.activity.filter((e) => String(e.action).toLowerCase().includes(q)) : crmCache.activity;

    if (!crmCache.activity.length) {
        box.innerHTML = crmEmpty('No activity recorded yet. Actions taken here are logged automatically.');
        return;
    }
    if (!list.length) {
        box.innerHTML = crmEmpty('No activity matches that filter.');
        return;
    }

    box.innerHTML = list
        .map((e) => {
            let detail = '';
            if (e.detailJson) {
                try {
                    const parsed = JSON.parse(e.detailJson);
                    detail = Object.keys(parsed).length ? JSON.stringify(parsed) : '';
                } catch {
                    detail = '';
                }
            }
            return `<div class="crm-row crm-row-tight">
                <div class="crm-row-main">
                    <div class="crm-row-title">${escapeHtml(crmActionLabel(e.action))} ${crmPill(crmSubjectLabel(e.subjectType), 'muted')}</div>
                    <div class="crm-row-sub">#${e.subjectId} · ${crmTimestamp(e.createdAt)} · by ${escapeHtml(e.actor || 'admin')}</div>
                    ${detail ? `<div class="crm-row-note"><code>${escapeHtml(detail)}</code></div>` : ''}
                </div>
            </div>`;
        })
        .join('');
}

/* ===== CRM modal ===== */

let crmModalSaveHandler = null;

function openCrmModal(title, bodyHtml, onSave, options = {}) {
    const modal = $('#crmModal');
    if (!modal) return;
    $('#crmModalTitle').textContent = title;
    $('#crmModalBody').innerHTML = bodyHtml;
    $('#crmModalSave').hidden = !!options.hideSave;
    crmModalSaveHandler = onSave;
    modal.style.display = 'flex';
}

function closeCrmModal() {
    const modal = $('#crmModal');
    if (modal) modal.style.display = 'none';
    crmModalSaveHandler = null;
}

function setCrmModalBusy(busy) {
    const btn = $('#crmModalSave');
    if (!btn) return;
    btn.disabled = busy;
    btn.innerHTML = busy
        ? '<i class="fas fa-spinner fa-spin"></i> Saving…'
        : '<i class="fas fa-floppy-disk"></i> Save';
}

function initCrm() {
    const tabs = $('#crmTabs');
    if (!tabs) return;

    tabs.querySelectorAll('.disc-tab').forEach((b) =>
        b.addEventListener('click', () => crmSwitchTab(b.dataset.crmTab))
    );

    $('#crmRefreshBtn')?.addEventListener('click', () => crmSwitchTab(crmTab));
    $('#crmPartnershipAddBtn')?.addEventListener('click', async () => {
        const dealers = crmCache.dealers || [];
        if (!dealers.length) await loadCrmDealers().catch(() => {});
        const dealerId = prompt('Dealer ID for this partnership');
        if (!dealerId) return;
        const share = prompt('Partner share % (default 20)', '20');
        if (share === null) return;
        const protection = prompt('Referral protection days (blank for none)', '');
        const notes = prompt('Agreement notes (optional)', '');
        try {
            await api('/api/crm/partnerships', { method: 'POST', body: JSON.stringify({
                dealerId: Number(dealerId),
                partnerSharePct: Number(share) || 20,
                protectionDays: protection ? Number(protection) : undefined,
                agreementNotes: notes || undefined,
            }) });
            showToast('Partnership created.');
            await loadCrmPartnerships();
        } catch (err) { showToast(err.message || 'Could not create partnership', 'error'); }
    });
    $('#crmReferralAddBtn')?.addEventListener('click', async () => {
        const customers = (await api('/api/customers')).customers || [];
        const partnerships = crmCache.partnerships || [];
        if (!partnerships.length) await loadCrmPartnerships().catch(() => {});
        const customerId = prompt('Customer ID');
        if (!customerId) return;
        const partnershipId = prompt('Partnership ID');
        if (!partnershipId) return;
        const vehicleInterest = prompt('Vehicle interest (optional)', '');
        const quoted = prompt('Quoted price RWF (optional)', '');
        try {
            await api('/api/crm/referrals', { method: 'POST', body: JSON.stringify({
                customerId: Number(customerId),
                partnershipId: Number(partnershipId),
                vehicleInterest: vehicleInterest || undefined,
                quotedPriceRwf: quoted ? Number(quoted) : undefined,
            }) });
            showToast('Referral sent.');
            await loadCrmPartnerships();
        } catch (err) { showToast(err.message || 'Could not send referral', 'error'); }
    });
    $('#crmPartnerships')?.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-crm-partnership-status]');
        if (!btn) return;
        const id = Number(btn.dataset.crmPartnershipStatus);
        const status = prompt('New status: pending, active, suspended, ended');
        if (!status) return;
        try {
            await api(`/api/crm/partnerships/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
            await loadCrmPartnerships();
            showToast('Partnership updated.');
        } catch (err) { showToast(err.message || 'Could not update partnership', 'error'); }
    });
    $('#crmReferrals')?.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-crm-referral-status]');
        if (!btn) return;
        const id = Number(btn.dataset.crmReferralStatus);
        const status = prompt('New milestone: accepted, visit_confirmed, purchase_confirmed, declined, expired');
        if (!status) return;
        const note = prompt('Confirmation note (required for visit/purchase)') || '';
        try {
            await api(`/api/crm/referrals/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status, confirmationNote: note }) });
            await loadCrmPartnerships();
            showToast('Referral milestone updated.');
        } catch (err) { showToast(err.message || 'Could not update referral', 'error'); }
    });
    $('#crmDealerSearch')?.addEventListener('input', renderCrmDealers);
    $('#crmModelSearch')?.addEventListener('input', renderCrmModels);
    $('#crmVehicleSearch')?.addEventListener('input', renderCrmVehicles);
    $('#crmOfferSearch')?.addEventListener('input', renderCrmOffers);
    $('#crmActivityFilter')?.addEventListener('input', renderCrmActivity);

    // Add buttons must load the lists those forms depend on first.
    $('#crmDealerAddBtn')?.addEventListener('click', () => openCrmDealerForm());
    $('#crmModelAddBtn')?.addEventListener('click', () => openCrmModelForm());
    $('#crmVehicleAddBtn')?.addEventListener('click', async () => {
        if (!crmCache.models.length) await loadCrmModels().catch(() => {});
        openCrmVehicleForm();
    });
    $('#crmOfferAddBtn')?.addEventListener('click', async () => {
        await Promise.all([loadCrmDealers().catch(() => {}), loadCrmVehicles().catch(() => {})]);
        openCrmOfferForm();
    });

    $('#crmModalClose')?.addEventListener('click', closeCrmModal);
    $('#crmModalCancel')?.addEventListener('click', closeCrmModal);
    $('#crmModal')?.addEventListener('click', (e) => {
        if (e.target === $('#crmModal')) closeCrmModal();
    });

    // Saving twice is prevented by disabling the button while the request is in
    // flight, and the form is only closed once the write succeeded — so a failed
    // request leaves the administrator's typed values in place.
    $('#crmModalSave')?.addEventListener('click', async () => {
        if (!crmModalSaveHandler) return;
        setCrmModalBusy(true);
        try {
            await crmModalSaveHandler();
            closeCrmModal();
        } catch (err) {
            showToast(err.message, 'error');
        } finally {
            setCrmModalBusy(false);
        }
    });

    window.__loadCrm = () => crmSwitchTab(crmTab);
}


/* ===== Service worker (admin PWA) =====
   Registered here rather than from an inline <script> in index.html so the
   site's Content-Security-Policy (script-src 'self', no unsafe-inline) allows
   it — an inline registration was being blocked and never ran. */
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
}
/* ===== Contracts (demo) ===== */

let currentContractId = null;
let allContracts = [];
const contractNames = { customers: new Map(), vehicles: new Map() };

async function loadContractNames() {
    try {
        const [customerData, vehicleData] = await Promise.all([
            api('/api/customers'),
            api('/api/crm/physical-vehicles'),
        ]);
        contractNames.customers = new Map((customerData.customers || []).map((c) => [Number(c.id), c.name]));
        contractNames.vehicles = new Map((vehicleData.vehicles || []).map((v) => [Number(v.id), v.internalRef || `Unit #${v.id}`]));
    } catch { /* Names are a presentation aid; the agreement list still renders. */ }
}

function contractStatusTone(status) {
    if (['active', 'fully_paid', 'ownership_transferred', 'signed'].includes(status)) return 'positive';
    if (['pending_approval', 'approved'].includes(status)) return 'info';
    if (['cancelled', 'archived'].includes(status)) return 'neutral';
    return 'warn';
}

function contractStatusLabel(status) {
    return String(status || '').replace(/_/g, ' ').replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

async function loadContracts() {
    const rows = $('#contractRows');
    if (rows) rows.innerHTML = '<tr><td colspan="8">Loading…</td></tr>';
    try {
        const data = await api('/api/contracts');
        allContracts = data.contracts || [];
        await loadContractNames();
        renderContractKpis(allContracts);
        renderContractRows();
        if ($('#contractCount')) $('#contractCount').textContent = `${allContracts.length} contract${allContracts.length === 1 ? '' : 's'}`;
    } catch (err) {
        if (rows) rows.innerHTML = `<tr><td colspan="8" class="error-text">${escapeHtml(err.message || 'Could not load contracts')}</td></tr>`;
    }
}
function renderContractKpis(list) {
    const el = $('#contractKpis');
    if (!el) return;
    const total = list.length;
    const draft = list.filter(c => c.status === 'draft').length;
    const pending = list.filter(c => c.status === 'pending_approval').length;
    const active = list.filter(c => c.status === 'active').length;
    const paid = list.filter(c => c.status === 'fully_paid').length;
    const outstanding = list.reduce((s, c) => s + Math.max(0, Number(c.agreedPriceRwf) - 0), 0);
    el.innerHTML = [
        { label: 'Total contracts', value: total, sub: 'All records' },
        { label: 'Draft', value: draft, sub: 'Awaiting submission' },
        { label: 'Pending approval', value: pending, sub: 'Owner review' },
        { label: 'Active', value: active, sub: 'In progress' },
        { label: 'Fully paid', value: paid, sub: 'Completed' },
        { label: 'Total agreed value', value: outstanding.toLocaleString() + ' RWF', sub: 'Sum of contract prices' },
    ].map(k => `<div class="contract-kpi"><span class="label">${escapeHtml(k.label)}</span><span class="value">${escapeHtml(String(k.value))}</span><span class="sub">${escapeHtml(k.sub)}</span></div>`).join('');
}
function renderContractRows() {
    const rows = $('#contractRows');
    if (!rows) return;
    const q = String($('#contractSearch')?.value || '').toLowerCase();
    const st = $('#contractStatusFilter')?.value || '';
    const filtered = allContracts.filter(c => {
        const customer = contractNames.customers.get(Number(c.customerId)) || '';
        const vehicle = contractNames.vehicles.get(Number(c.physicalVehicleId)) || '';
        const matchesText = !q || [c.contractReference, customer, vehicle].some((v) => String(v || '').toLowerCase().includes(q));
        return matchesText && (!st || c.status === st);
    });
    rows.innerHTML = filtered.length ? filtered.map(c => {
        const customer = contractNames.customers.get(Number(c.customerId)) || `Customer #${Number(c.customerId)}`;
        const vehicle = c.physicalVehicleId == null ? '—' : (contractNames.vehicles.get(Number(c.physicalVehicleId)) || `Unit #${Number(c.physicalVehicleId)}`);
        return `<tr>
            <td><strong>${escapeHtml(c.contractReference)}</strong>${c.ownerReviewRequired ? ' <span class="muted small">(review)</span>' : ''}</td>
            <td>${escapeHtml(customer)}</td>
            <td>${escapeHtml(vehicle)}</td>
            <td class="price-cell">${Number(c.agreedPriceRwf).toLocaleString()}</td>
            <td class="muted">—</td>
            <td class="muted">—</td>
            <td><span class="pill ${contractStatusTone(c.status)}">${escapeHtml(contractStatusLabel(c.status))}</span></td>
            <td><div class="row-actions">
                <button class="btn-ghost btn-sm" data-contract-view="${Number(c.id)}">Open</button>
                <button class="btn-ghost btn-sm" data-contract-preview="${Number(c.id)}">Preview</button>
            </div></td>
        </tr>`;
    }).join('') : '<tr><td colspan="8" class="table-empty">No contracts match this search.</td></tr>';
}

function initContracts() {
    $('#contractsRefresh')?.addEventListener('click', loadContracts);
    $('#contractSearch')?.addEventListener('input', renderContractRows);
    $('#contractStatusFilter')?.addEventListener('change', renderContractRows);
    $('#viewSampleContract')?.addEventListener('click', () => window.open('/contract-demo.html', '_blank'));
    document.querySelectorAll('#contractTabs button').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#contractTabs button').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
        });
    });
    $('#createDemoContract')?.addEventListener('click', async () => {
        const status = $('#contractCreateStatus');
        if (status) status.textContent = 'Creating…';
        try {
            const contract = await api('/api/contracts/demo', { method:'POST', body: JSON.stringify({}) });
            currentContractId = contract.contract.id;
            if (status) status.textContent = `Created ${contract.contract.contractReference}. Open it below.`;
            await loadContracts();
            showContractDetail(currentContractId);
        } catch (err) {
            if (status) status.textContent = err.message || 'Failed to create demo contract';
        }
    });
    document.addEventListener('click', async (e) => {
        const viewBtn = e.target.closest('[data-contract-view]');
        if (viewBtn) { showContractDetail(Number(viewBtn.dataset.contractView)); return; }
        const previewBtn = e.target.closest('[data-contract-preview]');
        if (previewBtn) { window.open(`/contract-preview.html?id=${previewBtn.dataset.contractPreview}`, '_blank'); return; }
    });
    $('#btnSubmit')?.addEventListener('click', async () => runContractAction('submit'));
    $('#btnApprove')?.addEventListener('click', async () => runContractAction('approve'));
    $('#btnActivate')?.addEventListener('click', async () => runContractAction('activate'));
    $('#btnPreview')?.addEventListener('click', () => { if (currentContractId) window.open(`/contract-preview.html?id=${currentContractId}`, '_blank'); });
    $('#btnPay')?.addEventListener('click', async () => runContractAction('pay'));
    $('#btnReverse')?.addEventListener('click', () => openReverseModal());
    $('#revCancel')?.addEventListener('click', closeReverseModal);
    $('#revSubmit')?.addEventListener('click', runReverse);
    $('#btnRecompute')?.addEventListener('click', async () => runContractAction('recompute'));
    $('#btnTransfer')?.addEventListener('click', async () => runContractAction('transfer'));
}

async function showContractDetail(id) {
    currentContractId = id;
    const panel = $('#contractDetailPanel');
    const pre = $('#contractDetail');
    if (panel) panel.hidden = false;
    try {
        const d = await api(`/api/contracts/${id}`);
        const c = d.contract;
        const insts = d.installments || [];
        const pays = d.payments || [];
        const totalPaid = pays.reduce((s, p) => s + Number(p.amountRwf || 0), 0);
        const outstanding = Number(c.agreedPriceRwf) - totalPaid;
        const unallocated = pays.reduce((s, p) => s + Math.max(0, Number(p.amountRwf) - (d.allocations || []).filter(a => a.paymentId === p.id && a.status === 'active').reduce((x, a) => x + Number(a.allocatedAmountRwf), 0)), 0);
        const fmt = (n) => Number(n).toLocaleString();
        if (pre) pre.innerHTML = `
            <div><strong>${escapeHtml(c.contractReference)}</strong> — <span class="pill ${contractStatusTone(c.status)}">${escapeHtml(contractStatusLabel(c.status))}</span>${c.ownerReviewRequired ? ' <span class="muted small">(owner review)</span>' : ''}</div>
            <div class="muted small">Customer ID: ${escapeHtml(String(c.customerId))} · Vehicle ID: ${c.physicalVehicleId == null ? '-' : escapeHtml(String(c.physicalVehicleId))} · Created ${escapeHtml(c.createdAt)}</div>
            <div style="margin-top:8px"><strong>Price:</strong> ${fmt(c.agreedPriceRwf)} RWF · <strong>Deposit:</strong> ${fmt(c.depositRwf)} RWF · <strong>Paid:</strong> ${fmt(totalPaid)} RWF · <strong>Outstanding:</strong> ${fmt(outstanding)} RWF · <strong>Unallocated credit:</strong> ${fmt(unallocated)} RWF</div>
            <div><strong>Approval:</strong> ${escapeHtml(c.approvedBy || 'not approved')} ${c.approvedAt ? '(' + escapeHtml(c.approvedAt) + ')' : ''} · <strong>Signed version:</strong> ${c.approvedVersionId == null ? '-' : c.approvedVersionId}</div>
            <div><strong>Transfer:</strong> ${d.transfers && d.transfers.length ? d.transfers.map(t => escapeHtml(t.status)).join(', ') : 'none'}</div>
            <div style="margin-top:8px"><strong>Installments (${insts.length})</strong></div>
            <table class="data-table" style="font-size:12px"><thead><tr><th>#</th><th>Type</th><th>Due</th><th>Amount</th><th>Status</th></tr></thead><tbody>
                ${insts.map(i => `<tr><td>${i.sequence}</td><td>${escapeHtml(i.installmentType)}</td><td>${escapeHtml(i.dueDate)}</td><td>${fmt(i.amountRwf)}</td><td>${escapeHtml(i.status)}</td></tr>`).join('') || '<tr><td colspan="5">none</td></tr>'}
            </tbody></table>
            <div style="margin-top:8px"><strong>Payments (${pays.length})</strong></div>
            <table class="data-table" style="font-size:12px"><thead><tr><th>Date</th><th>Reference</th><th>Amount</th><th>Status</th></tr></thead><tbody>
                ${pays.map(p => `<tr><td>${escapeHtml(p.receivedAt)}</td><td>${escapeHtml(p.paymentReference)}</td><td>${fmt(p.amountRwf)}</td><td>${escapeHtml(p.status)}</td></tr>`).join('') || '<tr><td colspan="4">none</td></tr>'}
            </tbody></table>
            <div style="margin-top:8px"><strong>Documents:</strong> ${(d.documents||[]).map(x=>escapeHtml(x.language)+'/'+escapeHtml(x.status)).join(', ') || 'none'}</div>
            <div><strong>Audit events:</strong> ${(d.approvals||[]).length}</div>
        `;
    } catch (err) {
        if (pre) pre.textContent = err.message || 'Failed to load contract';
    }
}

async function runContractAction(action) {
    if (!currentContractId) return;
    const status = $('#contractActionStatus');
    if (status) status.textContent = 'Working…';
    try {
        const id = currentContractId;
        if (action === 'submit') await api(`/api/contracts/${id}/submit`, { method:'POST', body: JSON.stringify({}) });
        else if (action === 'approve') await api(`/api/contracts/${id}/approve`, { method:'POST', body: JSON.stringify({ note:'Owner approved demo contract' }) });
        else if (action === 'activate') await api(`/api/contracts/${id}/activate`, { method:'POST', body: JSON.stringify({}) });
        else if (action === 'pay') {
            const d = await api(`/api/contracts/${id}`);
            const insts = d.installments || [];
            const p = await api(`/api/contracts/${id}/payments`, { method:'POST', body: JSON.stringify({ amountRwf: d.contract.agreedPriceRwf, receivedAt: new Date().toISOString(), paymentReference: 'DEMO-PAY-1' }) });
            for (const inst of insts) {
                await api(`/api/contracts/${id}/allocations`, { method:'POST', body: JSON.stringify({ paymentId: p.payment.id, installmentId: inst.id, amountRwf: inst.amountRwf }) });
            }
        } else if (action === 'recompute') await api(`/api/contracts/${id}/recompute`, { method:'POST', body: JSON.stringify({}) });
        else if (action === 'transfer') {
            const d = await api(`/api/contracts/${id}`);
            const t = await api(`/api/contracts/${id}/transfers`, { method:'POST', body: JSON.stringify({ registeredOwnerType:'individual', registeredOwnerName:'Demo Registered Owner', initiatedBy:'admin' }) });
            await api(`/api/contracts/transfers/${t.transfer.id}/status`, { method:'PATCH', body: JSON.stringify({ status:'verified', note:'verified' }) });
            await api(`/api/contracts/transfers/${t.transfer.id}/status`, { method:'PATCH', body: JSON.stringify({ status:'completed', note:'completed' }) });
        }
        if (status) status.textContent = `${action} done.`;
        await loadContracts();
        showContractDetail(id);
    } catch (err) {
        if (status) status.textContent = err.message || 'Action failed';
    }
}

function openReverseModal() {
    const m = $('#reverseModal');
    if (m) m.classList.add('open');
}
function closeReverseModal() {
    const m = $('#reverseModal');
    if (m) m.classList.remove('open');
}
async function runReverse() {
    if (!currentContractId) return;
    const status = $('#contractActionStatus');
    const btn = $('#revSubmit');
    if (btn) btn.disabled = true;
    const pid = Number($('#revPaymentId')?.value);
    const amount = Number($('#revAmount')?.value);
    const reason = String($('#revReason')?.value || '').trim();
    if (!pid || !amount || !reason) { if (status) status.textContent = 'Payment ID, amount and reason are required.'; if (btn) btn.disabled = false; return; }
    if (!confirm('Confirm reversal? This cannot be undone.')) { if (btn) btn.disabled = false; return; }
    if (status) status.textContent = 'Working…';
    try {
        await api(`/api/contracts/payments/${pid}/reverse`, { method:'POST', body: JSON.stringify({ reversalType: 'partial', amountRwf: amount, reason }) });
        if (status) status.textContent = 'Reversal recorded.';
        closeReverseModal();
        await loadContracts();
        showContractDetail(currentContractId);
    } catch (err) {
        if (status) status.textContent = err.message || 'Reversal failed';
    } finally {
        if (btn) btn.disabled = false;
    }
}

window.__loadContracts = loadContracts;
// hook into init
const _origInitRouter = initRouter;
// register load when view switches handled by VIEWS load; ensure initContracts called
setTimeout(() => { try { initContracts(); } catch (e) {} }, 0);
/* ===== Sidebar groups collapsible + breadcrumbs ===== */
(function initSidebarGroups() {
    const state = JSON.parse(localStorage.getItem('sidebarGroups') || '{}');
    document.querySelectorAll('.nav-group').forEach((g, idx) => {
        const title = g.querySelector('.nav-group-title');
        const key = title ? title.textContent.trim() : String(idx);
        if (state[key] === 'collapsed') g.classList.add('collapsed');
        if (title) title.addEventListener('click', () => {
            g.classList.toggle('collapsed');
            state[key] = g.classList.contains('collapsed') ? 'collapsed' : 'expanded';
            localStorage.setItem('sidebarGroups', JSON.stringify(state));
        });
    });
})();

function updateBreadcrumb(name) {
    const el = document.getElementById('breadcrumb');
    if (!el) return;
    const meta = (window.VIEWS && VIEWS[name]) ? VIEWS[name] : {};
    // Prefer the human label from the sidebar ("Dashboard") over the raw route slug ("dashboard").
    const navLabel = document.querySelector('.nav-item[data-view="' + String(name).replace(/["\\]/g, '') + '"] span');
    const title = meta.title || (navLabel && navLabel.textContent.trim()) || name;
    el.innerHTML = `<a href="#/dashboard">Home</a><span class="sep">/</span><span>${escapeHtml(title)}</span>`;
}

const _origSwitchView2 = switchView;
// wrap switchView to update breadcrumb
const _switchViewOrig = switchView;
switchView = function(name, options) {
    _switchViewOrig(name, options);
    try { updateBreadcrumb(name); } catch (e) {}
};
/* ===== Contract creation wizard ===== */
let wizStep = 1;
let wizSelectedCustomer = null;
let wizSelectedVehicle = null;
let wizCustomerTimer = null;
let wizVehicleTimer = null;
const wizCache = { customers: [], vehicles: [], models: new Map(), listings: new Map(), vehiclesLoaded: false };

const wizMoney = (value) => `${new Intl.NumberFormat('en-RW', { maximumFractionDigits: 0 }).format(Number(value || 0))} RWF`;

function wizSetStatus(message, isError = false) {
    const el = $('#wizStatus');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('error', Boolean(isError));
}

function wizVehicleLabel(vehicle) {
    const model = wizCache.models.get(Number(vehicle.modelId));
    const name = model ? crmModelLabel(model) : `Vehicle model #${Number(vehicle.modelId)}`;
    return `${vehicle.internalRef || `Unit #${vehicle.id}`} · ${name}`;
}

function wizVehicleMeta(vehicle) {
    return [vehicle.plate, vehicle.vin, vehicle.operationalStatus].filter(Boolean).join(' · ');
}

function wizSelectCustomer(customer) {
    wizSelectedCustomer = customer;
    $('#wizCustomerId').value = String(customer.id);
    $('#wizCustomerName').textContent = customer.name;
    $('#wizCustomerMeta').textContent = [customer.publicId, customer.phone, customer.city].filter(Boolean).join(' · ') || `Customer #${customer.id}`;
    $('#wizCustomerChosen').hidden = false;
    $('#wizCustomerResults').hidden = true;
    $('#wizCustomerSearch').value = '';
    wizSetStatus('');
}

function wizClearCustomer() {
    wizSelectedCustomer = null;
    $('#wizCustomerId').value = '';
    $('#wizCustomerChosen').hidden = true;
    $('#wizCustomerSearch').value = '';
}

function wizSelectVehicle(vehicle) {
    wizSelectedVehicle = vehicle;
    $('#wizVehicleId').value = String(vehicle.id);
    $('#wizVehicleName').textContent = wizVehicleLabel(vehicle);
    $('#wizVehicleMeta').textContent = wizVehicleMeta(vehicle) || `CRM unit #${vehicle.id}`;
    $('#wizVehicleChosen').hidden = false;
    $('#wizVehicleResults').hidden = true;
    $('#wizVehicleSearch').value = '';
}

function wizClearVehicle() {
    wizSelectedVehicle = null;
    $('#wizVehicleId').value = '';
    $('#wizVehicleChosen').hidden = true;
    $('#wizVehicleSearch').value = '';
}

/** Search the real customer directory; never creates a profile from the wizard. */
async function wizSearchCustomers(term) {
    const results = $('#wizCustomerResults');
    const q = term.trim();
    if (q.length < 2) { results.hidden = true; results.innerHTML = ''; return; }
    try {
        const data = await api(`/api/customers?search=${encodeURIComponent(q)}`);
        const matches = (data.customers || []).filter((c) => c.status !== 'archived').slice(0, 8);
        wizCache.customers = matches;
        results.innerHTML = matches.length
            ? matches.map((c) => `<button type="button" class="picker-option" data-wiz-customer="${Number(c.id)}"><strong>${escapeHtml(c.name)}</strong><small>${escapeHtml(c.publicId || `Customer #${c.id}`)}${c.phone ? ` · ${escapeHtml(c.phone)}` : ''}${c.city ? ` · ${escapeHtml(c.city)}` : ''}</small></button>`).join('')
            : '<div class="picker-empty">No customer profiles match that search.</div>';
        results.hidden = false;
    } catch (err) {
        results.innerHTML = `<div class="picker-empty">${escapeHtml(err.message || 'Customer search is unavailable.')}</div>`;
        results.hidden = false;
    }
}

/** Load the CRM unit list once, then filter it locally as the operator types. */
async function wizEnsureVehicles() {
    if (wizCache.vehiclesLoaded) return;
    const [vehiclesData, modelsData, carsData] = await Promise.all([
        api('/api/crm/physical-vehicles'),
        api('/api/crm/vehicle-models'),
        api('/api/cars'),
    ]);
    wizCache.models = new Map((modelsData.models || []).map((m) => [Number(m.id), m]));
    wizCache.listings = new Map((carsData.cars || []).map((c) => [Number(c.id), c]));
    wizCache.vehicles = (vehiclesData.vehicles || []).filter((v) => !v.archivedAt);
    wizCache.vehiclesLoaded = true;
}

function wizSearchVehicles(term) {
    const results = $('#wizVehicleResults');
    const q = term.trim().toLowerCase();
    if (q.length < 2) { results.hidden = true; results.innerHTML = ''; return; }
    const matches = wizCache.vehicles.filter((v) => {
        const listing = wizCache.listings.get(Number(v.carsId));
        return [v.internalRef, v.plate, v.vin, wizVehicleLabel(v), listing?.name]
            .some((value) => String(value || '').toLowerCase().includes(q));
    }).slice(0, 8);
    results.innerHTML = matches.length
        ? matches.map((v) => `<button type="button" class="picker-option" data-wiz-vehicle="${Number(v.id)}"><strong>${escapeHtml(wizVehicleLabel(v))}</strong><small>${escapeHtml(wizVehicleMeta(v) || `CRM unit #${v.id}`)}</small></button>`).join('')
        : '<div class="picker-empty">No registered vehicle matches that search.</div>';
    results.hidden = false;
}

/** Mirrors the backend schedule: deposit first, floor-split balance, remainder last. */
function wizTerms() {
    const price = Number($('#wizPrice').value || 0);
    const deposit = Number($('#wizDeposit').value || 0);
    const term = Number($('#wizTerm').value || 0);
    const start = $('#wizStart').value || '';
    let message = '';
    if (!Number.isFinite(price) || price <= 0) message = 'Enter a selling price greater than zero.';
    else if (!Number.isFinite(deposit) || deposit < 0) message = 'Deposit cannot be negative.';
    else if (deposit > price) message = 'Deposit cannot exceed the selling price.';
    else if (!Number.isSafeInteger(term) || term < 1) message = 'Enter a whole number of months (at least 1).';
    else if (!start) message = 'Choose a start date.';
    const error = $('#wizTermsError');
    if (error) error.textContent = message;
    const preview = $('#wizInstallmentPreview');
    if (preview) {
        if (message) preview.textContent = 'Enter the price, deposit and term to see the installment preview.';
        else {
            const balance = price - deposit;
            const monthly = Math.floor(balance / term);
            const last = balance - monthly * (term - 1);
            preview.innerHTML = `<span>Balance financed</span><strong>${wizMoney(balance)}</strong><span>Installment preview</span><strong>${wizMoney(monthly)} × ${term - 1} · ${wizMoney(last)} final</strong>`;
        }
    }
    return { price, deposit, term, start, valid: !message };
}

function wizRenderSummary() {
    const terms = wizTerms();
    const balance = terms.price - terms.deposit;
    const monthly = terms.term ? Math.floor(balance / terms.term) : 0;
    const last = terms.term ? balance - monthly * (terms.term - 1) : 0;
    const rows = [
        ['Customer', wizSelectedCustomer?.name || 'Not selected'],
        ['Vehicle', wizSelectedVehicle ? wizVehicleLabel(wizSelectedVehicle) : 'Not linked'],
        ['Agreed price', wizMoney(terms.price)],
        ['Deposit (first installment)', wizMoney(terms.deposit)],
        ['Balance financed', wizMoney(balance)],
        ['Term', `${terms.term} month${terms.term === 1 ? '' : 's'} from ${terms.start || '—'}`],
        ['Schedule preview', `${wizMoney(monthly)} × ${Math.max(0, terms.term - 1)} · ${wizMoney(last)} final`],
    ];
    const summary = $('#wizSummary');
    if (summary) summary.innerHTML = rows.map(([label, value], i) => `<div class="review-item${i === 0 || i === 1 ? ' wide' : ''}"><span>${escapeHtml(label)}</span><strong>${escapeHtml(String(value))}</strong></div>`).join('');
    return terms;
}

function showWizStep(n, options = {}) {
    if (!options.skipValidation) {
        if (n > wizStep && wizStep === 1 && !wizSelectedCustomer) { wizSetStatus('Select an existing customer to continue.', true); return; }
        if (n > wizStep && wizStep === 3 && !wizTerms().valid) { wizSetStatus('Complete the payment terms to continue.', true); return; }
    }
    wizStep = Math.min(4, Math.max(1, n));
    document.querySelectorAll('#wizardSteps .wizard-step').forEach((s) => {
        const sn = Number(s.dataset.step);
        s.classList.toggle('active', sn === wizStep);
        s.classList.toggle('done', sn < wizStep);
    });
    document.querySelectorAll('#wizardModal .wizard-panel').forEach((p) => {
        p.classList.toggle('active', Number(p.dataset.panel) === wizStep);
    });
    $('#wizPrev').style.display = wizStep > 1 ? '' : 'none';
    $('#wizNext').style.display = wizStep < 4 ? '' : 'none';
    $('#wizSubmit').hidden = wizStep !== 4;
    if (wizStep === 4) wizRenderSummary();
    wizSetStatus('');
}

function openWizard() {
    wizSelectedCustomer = null;
    wizSelectedVehicle = null;
    wizCache.customers = [];
    $('#wizCustomerId').value = '';
    $('#wizCustomerSearch').value = '';
    $('#wizCustomerResults').hidden = true;
    $('#wizCustomerChosen').hidden = true;
    wizClearVehicle();
    $('#wizPrice').value = '';
    $('#wizDeposit').value = '';
    $('#wizTerm').value = '';
    $('#wizStart').value = new Date().toISOString().slice(0, 10);
    $('#wizTermsError').textContent = '';
    $('#wizInstallmentPreview').textContent = 'Enter the price, deposit and term to see the installment preview.';
    showWizStep(1, { skipValidation: true });
    const modal = $('#wizardModal');
    if (modal) modal.classList.add('open');
    // Best effort: search still works if the CRM schema has not been initialized.
    wizEnsureVehicles().catch(() => { wizCache.vehicles = []; wizCache.vehiclesLoaded = true; });
}

function closeWizard() {
    const modal = $('#wizardModal');
    if (modal) modal.classList.remove('open');
}

async function submitWizard() {
    const status = $('#wizStatus');
    const btn = $('#wizSubmit');
    const terms = wizRenderSummary();
    if (!wizSelectedCustomer || !terms.valid) {
        wizSetStatus('Check the customer and payment terms before creating the draft.', true);
        return;
    }
    if (btn) btn.disabled = true;
    wizSetStatus('Creating draft…');
    try {
        const body = {
            customerId: Number(wizSelectedCustomer.id),
            physicalVehicleId: wizSelectedVehicle ? Number(wizSelectedVehicle.id) : null,
            agreedPriceRwf: terms.price,
            depositRwf: terms.deposit,
            termMonths: terms.term,
            startDate: terms.start,
            languagePrimary: 'en',
        };
        const c = await api('/api/contracts', { method: 'POST', body: JSON.stringify(body) });
        closeWizard();
        await loadContracts();
        showContractDetail(c.contract.id);
        showToast(`Draft ${c.contract.contractReference} created.`);
    } catch (err) {
        wizSetStatus(err.message || 'Could not create the contract.', true);
    } finally {
        if (btn) btn.disabled = false;
    }
}

// wire
document.addEventListener('DOMContentLoaded', () => {
    $('#openContractWizard')?.addEventListener('click', openWizard);
    $('#wizPrev')?.addEventListener('click', () => showWizStep(wizStep - 1, { skipValidation: true }));
    $('#wizNext')?.addEventListener('click', () => showWizStep(wizStep + 1));
    $('#wizCancel')?.addEventListener('click', closeWizard);
    $('#wizSubmit')?.addEventListener('click', submitWizard);
    $('#wizardModal')?.addEventListener('click', (event) => { if (event.target.id === 'wizardModal') closeWizard(); });

    $('#wizCustomerSearch')?.addEventListener('input', (event) => {
        clearTimeout(wizCustomerTimer);
        wizCustomerTimer = setTimeout(() => wizSearchCustomers(event.target.value), 220);
    });
    $('#wizCustomerResults')?.addEventListener('click', (event) => {
        const option = event.target.closest('[data-wiz-customer]');
        if (!option) return;
        const customer = wizCache.customers.find((c) => Number(c.id) === Number(option.dataset.wizCustomer));
        if (customer) wizSelectCustomer(customer);
    });
    $('#wizCustomerClear')?.addEventListener('click', wizClearCustomer);

    const queueVehicleSearch = (value) => {
        clearTimeout(wizVehicleTimer);
        wizVehicleTimer = setTimeout(() => wizSearchVehicles(value), 180);
    };
    $('#wizVehicleSearch')?.addEventListener('input', (event) => queueVehicleSearch(event.target.value));
    $('#wizVehicleSearch')?.addEventListener('change', (event) => queueVehicleSearch(event.target.value));
    $('#wizVehicleSearch')?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); wizSearchVehicles(event.target.value); }
    });
    $('#wizVehicleResults')?.addEventListener('click', (event) => {
        const option = event.target.closest('[data-wiz-vehicle]');
        if (!option) return;
        const vehicle = wizCache.vehicles.find((v) => Number(v.id) === Number(option.dataset.wizVehicle));
        if (vehicle) wizSelectVehicle(vehicle);
    });
    $('#wizVehicleClear')?.addEventListener('click', wizClearVehicle);

    ['#wizPrice', '#wizDeposit', '#wizTerm', '#wizStart'].forEach((selector) => {
        $(selector)?.addEventListener('input', wizTerms);
        $(selector)?.addEventListener('change', wizTerms);
    });

    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        closeWizard();
        closeReverseModal();
    });
});

// Real-time WhatsApp Inbox updates.
let waRealtimeSource = null;
let waRealtimeFallbackTimer = null;
let waRealtimeRetryTimer = null;
let waRealtimeRetryDelay = 3000;
let waRealtimeConnected = false;
let waRealtimeToastShownAt = 0;
let waLastEventId = '';

function refreshWhatsAppSilently() {
    if (document.hidden) return;
    const view = document.getElementById('view-whatsapp');
    if (!view || view.hidden) return;
    const previousConversationSignature = waLastConversationsSignature;
    loadWhatsAppConversations({ silent: true }).then(() => {
        if (waLastConversationsSignature && waLastConversationsSignature !== previousConversationSignature) showWhatsAppRealtimeToast();
    }).catch(() => {});
    if (selectedWhatsAppConversation) refreshWhatsAppThread().catch(() => {});
}

function showWhatsAppRealtimeToast() {
    const now = Date.now();
    if (now - waRealtimeToastShownAt < 4000) return;
    waRealtimeToastShownAt = now;
    if (typeof showToast === 'function') showToast('New WhatsApp activity', 'info');
}

function startWhatsAppPollingFallback() {
    if (waRealtimeFallbackTimer) return;
    waRealtimeFallbackTimer = setInterval(refreshWhatsAppSilently, 10000);
}

function stopWhatsAppPollingFallback() {
    if (waRealtimeFallbackTimer) {
        clearInterval(waRealtimeFallbackTimer);
        waRealtimeFallbackTimer = null;
    }
}

function scheduleWhatsAppRealtimeReconnect() {
    if (waRealtimeRetryTimer || document.hidden) return;
    const delay = waRealtimeRetryDelay;
    waRealtimeRetryDelay = Math.min(waRealtimeRetryDelay * 2, 30000);
    waRealtimeRetryTimer = setTimeout(() => {
        waRealtimeRetryTimer = null;
        ensureWhatsAppRealtime();
    }, delay);
}

function whatsAppRealtimeUrl() {
    const url = new URL('/api/whatsapp/events', window.location.origin);
    if (waLastEventId) url.searchParams.set('lastEventId', waLastEventId);
    return url.toString();
}

function ensureWhatsAppRealtime() {
    if (waRealtimeSource) return;
    if (!('EventSource' in window)) {
        startWhatsAppPollingFallback();
        return;
    }
    try {
        const source = new EventSource(whatsAppRealtimeUrl());
        source.onopen = () => {
            waRealtimeConnected = true;
            waRealtimeRetryDelay = 3000;
            stopWhatsAppPollingFallback();
        };
        source.onmessage = (event) => {
            if (event.lastEventId) waLastEventId = event.lastEventId;
            refreshWhatsAppSilently();
        };
        source.addEventListener('ready', (event) => {
            waRealtimeConnected = true;
            waRealtimeRetryDelay = 3000;
            stopWhatsAppPollingFallback();
            if (event.lastEventId) waLastEventId = event.lastEventId;
            // A reconnect may have missed events while the stream was down.
            refreshWhatsAppSilently();
        });
        source.addEventListener('bye', () => {
            // The server closes just before the serverless limit. Reconnect
            // immediately from the last id; polling covers the gap.
            try { source.close(); } catch (_) {}
            waRealtimeSource = null;
            waRealtimeConnected = false;
            startWhatsAppPollingFallback();
            scheduleWhatsAppRealtimeReconnect();
        });
        source.onerror = () => {
            waRealtimeConnected = false;
            try { source.close(); } catch (_) {}
            waRealtimeSource = null;
            startWhatsAppPollingFallback();
            scheduleWhatsAppRealtimeReconnect();
        };
        waRealtimeSource = source;
    } catch (_) {
        startWhatsAppPollingFallback();
        scheduleWhatsAppRealtimeReconnect();
    }
}

window.addEventListener('beforeunload', () => {
    if (waRealtimeSource) {
        try { waRealtimeSource.close(); } catch (_) {}
        waRealtimeSource = null;
    }
    stopWhatsAppPollingFallback();
    if (waRealtimeRetryTimer) {
        clearTimeout(waRealtimeRetryTimer);
        waRealtimeRetryTimer = null;
    }
});
document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    refreshWhatsAppSilently();
    if (!waRealtimeSource) {
        waRealtimeRetryDelay = 3000;
        ensureWhatsAppRealtime();
    }
});

async function refreshWhatsAppThread() {
    const conversationId = selectedWhatsAppConversation;
    if (!conversationId) return;
    const thread = $('#waThread');
    if (!thread) return;
    const loadToken = waSelectedConversationToken;
    const refreshToken = ++waThreadRefreshToken;
    try {
        const msgData = await api(`/api/whatsapp/conversations/${conversationId}/messages`);
        // The user may have switched conversation while this request was in
        // flight; never paint one thread over another. A slower older refresh
        // must not overwrite the result of a newer one.
        if (conversationId !== selectedWhatsAppConversation || loadToken !== waSelectedConversationToken || refreshToken !== waThreadRefreshToken) return;
        const messages = (msgData.messages || []).slice().sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
        const signature = JSON.stringify([Number(conversationId), messages.map((m) => [m.id, m.direction, m.body, m.deliveryStatus, m.createdAt])]);
        if (signature === waLastThreadSignature) return;
        const wasNearBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 90;
        const previousScroll = thread.scrollTop;
        thread.innerHTML = whatsAppThreadMarkup(messages);
        waLastThreadSignature = signature;
        if (wasNearBottom) requestAnimationFrame(() => { thread.scrollTop = thread.scrollHeight; });
        else thread.scrollTop = previousScroll;
    } catch (_) {}
}