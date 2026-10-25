// DERRICK Motors — homepage inventory
//
// Loads every published, available vehicle and gives the customer search,
// filtering, sorting and "load more" paging. Selecting a vehicle opens its
// dedicated detail page (/car/:id); tapping the photo opens the full-screen
// viewer so the gallery stays one tap away.
(function () {
    'use strict';

    var DM = window.DM;

    var carsGrid = document.getElementById('carsGrid');
    var emptyState = document.getElementById('emptyState');
    var emptyMessage = document.getElementById('emptyMessage');
    var invCount = document.getElementById('invCount');
    var loadMoreBtn = document.getElementById('loadMore');
    var toast = document.getElementById('toast');

    var PAGE_SIZE = 9;

    var state = {
        search: '',
        brand: '',
        priceMin: null,
        priceMax: null,
        category: '',
        fuel: '',
        yearMin: null,
        yearMax: null,
        transmission: '',
        mileageMax: null,
        financing: '',
        sort: 'newest',
        page: 0
    };

    var cars = [];

    // ===== Helpers =====
    function brandOf(c) {
        if (c.brand) return String(c.brand).trim();
        var tokens = String(c.name || '').trim().split(/\s+/).filter(Boolean);
        // Names often lead with the model year ("2025 Lexus LX"); skip it.
        while (tokens.length && /^\d{4}$/.test(tokens[0])) tokens.shift();
        return tokens.length ? tokens[0] : '';
    }
    function mileageOf(c) {
        var n = Number(String(c.mileage || '').replace(/[^\d]/g, ''));
        return isFinite(n) && n > 0 ? n : null;
    }
    function specsHtml(c) {
        var parts = [];
        if (c.year) parts.push('<span class="car-spec">' + c.year + '</span>');
        if (c.fuel) parts.push('<span class="car-spec">' + DM.escapeHtml(c.fuel) + '</span>');
        if (c.transmission) parts.push('<span class="car-spec">' + DM.escapeHtml(c.transmission) + '</span>');
        var km = mileageOf(c);
        if (km) parts.push('<span class="car-spec">' + DM.fmtPrice(km) + ' km</span>');
        if (c.range) parts.push('<span class="car-spec">' + DM.escapeHtml(c.range) + '</span>');
        return parts.join('');
    }

    // ===== Load =====
    function loadCars() {
        fetch('/api/cars')
            .then(function (res) { return res.json(); })
            .then(function (data) {
                var all = Array.isArray(data.cars) ? data.cars : [];
                // Only published, still-available EVs belong in the collection.
                cars = all.filter(function (c) { return c.status !== 'sold' && DM.isEligibleEV(c); });
                buildFilterOptions();
                state.page = 0;
                render();

                var hmCars = document.getElementById('hmCars');
                if (hmCars) hmCars.textContent = cars.length ? String(cars.length) : '—';

                var heroImg = document.getElementById('heroImg');
                var featured = cars.find(function (c) { return c.image; });
                if (heroImg && featured) heroImg.src = featured.image;
            })
            .catch(function (err) {
                console.error('Failed to load cars', err);
                if (emptyState) emptyState.style.display = 'block';
                if (emptyMessage) emptyMessage.textContent = 'Ntibishoboye kuzana imodoka. Ongera ugerageze.';
            });
    }

    // ===== Filter option lists =====
    function fillSelect(sel, values, labeler) {
        if (!sel) return;
        var current = sel.value;
        sel.innerHTML = '<option value="">Byose</option>';
        values.forEach(function (v) {
            var o = document.createElement('option');
            o.value = v;
            o.textContent = labeler ? labeler(v) : v;
            sel.appendChild(o);
        });
        if (current) sel.value = current;
    }

    function unique(list) {
        var seen = {};
        var out = [];
        list.forEach(function (v) {
            var key = String(v || '').trim();
            if (!key) return;
            var k = key.toLowerCase();
            if (seen[k]) return;
            seen[k] = true;
            out.push(key);
        });
        return out.sort(function (a, b) { return a.localeCompare(b); });
    }

    function buildFilterOptions() {
        var brands = unique(cars.map(brandOf));
        var cats = unique(cars.map(function (c) { return c.category; }));
        var fuels = unique(cars.map(function (c) { return c.fuel; }));
        var trans = unique(cars.map(function (c) { return c.transmission; }));

        fillSelect(document.getElementById('fBrand'), brands);
        fillSelect(document.getElementById('fCategory'), cats, DM.catLabel);
        fillSelect(document.getElementById('fFuel'), fuels);
        fillSelect(document.getElementById('fTransmission'), trans);
    }

    // ===== Filtering / sorting =====
    function matchesFinancing(c) {
        if (!state.financing) return true;
        return DM.financingOptions(c).some(function (o) { return o.method === state.financing && o.enabled !== false; });
    }
    function haystack(c) {
        return [c.name, c.brand, c.category, c.fuel, c.transmission, c.color, c.description, c.keywords, c.notes]
            .filter(Boolean).join(' ').toLowerCase();
    }

    function filteredCars() {
        var q = state.search.trim().toLowerCase();
        var list = cars.filter(function (c) {
            if (q && haystack(c).indexOf(q) === -1) return false;
            if (state.brand && brandOf(c).toLowerCase() !== state.brand.toLowerCase()) return false;
            if (state.category && String(c.category || '').toLowerCase() !== state.category.toLowerCase()) return false;
            if (state.fuel && String(c.fuel || '').toLowerCase() !== state.fuel.toLowerCase()) return false;
            if (state.transmission && String(c.transmission || '').toLowerCase() !== state.transmission.toLowerCase()) return false;

            var price = Number(c.price) || 0;
            if (state.priceMin != null && price < state.priceMin) return false;
            if (state.priceMax != null && price > state.priceMax) return false;

            var year = Number(c.year) || 0;
            if (state.yearMin != null && year < state.yearMin) return false;
            if (state.yearMax != null && year > state.yearMax) return false;

            var km = mileageOf(c);
            if (state.mileageMax != null && km != null && km > state.mileageMax) return false;

            if (!matchesFinancing(c)) return false;
            return true;
        });

        var s = state.sort;
        if (s === 'price-asc') list.sort(function (a, b) { return (a.price || 0) - (b.price || 0); });
        else if (s === 'price-desc') list.sort(function (a, b) { return (b.price || 0) - (a.price || 0); });
        else if (s === 'year-desc') list.sort(function (a, b) { return (b.year || 0) - (a.year || 0); });
        else if (s === 'year-asc') list.sort(function (a, b) { return (a.year || 0) - (b.year || 0); });
        else if (s === 'mileage-asc') list.sort(function (a, b) {
            var am = mileageOf(a); var bm = mileageOf(b);
            if (am == null && bm == null) return 0;
            if (am == null) return 1;
            if (bm == null) return -1;
            return am - bm;
        });
        else list.sort(function (a, b) {
            return (Number(b.featured) - Number(a.featured)) || ((b.year || 0) - (a.year || 0));
        });
        return list;
    }

    // ===== Card =====
    function cardHtml(c) {
        var img = DM.primaryImage(c);
        var badge = c.badge
            ? '<span class="car-badge badge-' + (String(c.badge).toLowerCase() === 'new' ? 'new' : 'sale') + '">' + DM.escapeHtml(c.badge) + '</span>'
            : '';
        var featureChip = c.featured ? '<span class="car-featured-tag"><i class="fas fa-star"></i> Featured</span>' : '';
        var reserved = c.status === 'reserved' ? '<span class="car-sold-tag car-reserved-tag"><i class="fas fa-clock"></i> Yafashwe</span>' : '';
        var photos = 1 + (Array.isArray(c.gallery) ? c.gallery.length : 0);
        var photoChip = photos > 1 ? '<span class="car-photo-count"><i class="fas fa-camera"></i>' + photos + '</span>' : '';
        var href = '/car/' + encodeURIComponent(c.id);
        // OD-1 (Option 1A): derived, additive. Present only when the listing's
        // representative offer is not fresh; existing cars omit it entirely.
        var caution = c.availabilityNote
            ? '<div class="car-availability"><i class="fas fa-circle-info"></i> ' + DM.escapeHtml(c.availabilityNote) + '</div>'
            : '';

        return '<a class="car-card reveal" href="' + href + '" data-id="' + DM.escapeHtml(c.id) + '" aria-label="Reba ' + DM.escapeHtml(c.name || 'imodoka') + '">' +
            '<div class="car-card-img">' +
                badge + featureChip + reserved +
                '<span class="car-cat">' + DM.escapeHtml(DM.catLabel(c.category)) + '</span>' +
                photoChip +
                '<span class="car-zoom-hint" aria-hidden="true"><i class="fas fa-expand"></i></span>' +
                '<img src="' + DM.escapeHtml(img) + '" alt="' + DM.escapeHtml(c.name || '') + '" loading="lazy" onerror="this.onerror=null;this.src=DM.NO_IMAGE">' +
            '</div>' +
            '<div class="car-body">' +
                '<h3 class="car-name">' + DM.escapeHtml(c.name || '') + '</h3>' +
                '<div class="car-specs">' + specsHtml(c) + '</div>' +
                '<div class="car-price-meta">' +
                    '<div class="car-price">' + (DM.hasPrice(c.price) ? DM.fmtPrice(c.price) + ' <small>RWF</small>' : 'Saba igiciro') + '</div>' +
                    (DM.hasPrice(c.price) ? '<div class="car-trust"><i class="fas fa-circle-check"></i> Igiciro kirimo imisoro</div>' : '') +
                '</div>' +
                caution +
                '<div class="car-card-cta"><span class="btn btn-view">Reba birambuye <i class="fas fa-arrow-right"></i></span></div>' +
            '</div>' +
        '</a>';
    }

    // ===== Render =====
    var revealObserver = ('IntersectionObserver' in window)
        ? new IntersectionObserver(function (entries) {
            entries.forEach(function (en) {
                if (en.isIntersecting) {
                    en.target.classList.add('in');
                    revealObserver.unobserve(en.target);
                }
            });
        }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' })
        : null;
    function observeReveal(el) {
        if (!el) return;
        if (revealObserver) revealObserver.observe(el);
        else el.classList.add('in');
    }

    function render() {
        if (!carsGrid) return;
        var all = filteredCars();
        var shown = all.slice(0, (state.page + 1) * PAGE_SIZE);
        carsGrid.innerHTML = shown.map(cardHtml).join('');

        carsGrid.querySelectorAll('.car-card').forEach(function (card) {
            observeReveal(card);
            var car = cars.find(function (x) { return String(x.id) === String(card.dataset.id); });
            var img = card.querySelector('.car-card-img');
            if (img && car) {
                img.setAttribute('role', 'button');
                img.setAttribute('tabindex', '0');
                img.setAttribute('aria-label', 'Reba amafoto ya ' + (car.name || 'imodoka'));
                var openViewer = function (e) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (window.VehicleViewer) window.VehicleViewer.open(car, 0);
                };
                img.addEventListener('click', openViewer);
                img.addEventListener('keydown', function (e) {
                    if (e.key === 'Enter' || e.key === ' ') openViewer(e);
                });
            }
        });

        if (emptyState) emptyState.style.display = all.length ? 'none' : 'block';
        var filtering = state.search || state.brand || state.category || state.fuel || state.transmission ||
            state.priceMin != null || state.priceMax != null || state.yearMin != null || state.yearMax != null ||
            state.mileageMax != null || state.financing;
        if (invCount) {
            invCount.textContent = all.length
                ? (all.length + ' imodoka' + (filtering ? ' zisubijwe' : ' zihari'))
                : '';
        }
        if (loadMoreBtn) loadMoreBtn.style.display = shown.length < all.length ? '' : 'none';
    }

    // ===== Wiring =====
    function readFilters() {
        function num(id) {
            var el = document.getElementById(id);
            if (!el || el.value === '') return null;
            var n = Number(el.value);
            return isFinite(n) ? n : null;
        }
        function val(id) {
            var el = document.getElementById(id);
            return el ? el.value : '';
        }
        state.search = val('invSearch');
        state.brand = val('fBrand');
        state.category = val('fCategory');
        state.fuel = val('fFuel');
        state.transmission = val('fTransmission');
        state.financing = val('fFinancing');
        state.priceMin = num('fPriceMin');
        state.priceMax = num('fPriceMax');
        state.yearMin = num('fYearMin');
        state.yearMax = num('fYearMax');
        state.mileageMax = num('fMileageMax');
        state.sort = val('sortSel') || 'newest';
    }

    // The filter/sort panels are collapsed by default, so the buttons carry
    // an active state when something other than the default is chosen.
    var FILTER_IDS = ['fBrand', 'fCategory', 'fFuel', 'fTransmission', 'fFinancing', 'fPriceMin', 'fPriceMax', 'fYearMin', 'fYearMax', 'fMileageMax'];
    function syncControlState() {
        var filtersBtn = document.getElementById('openFilters');
        if (filtersBtn) {
            var active = FILTER_IDS.some(function (id) {
                var el = document.getElementById(id);
                return el && el.value !== '';
            });
            filtersBtn.classList.toggle('is-active', active);
        }
        var sortBtn = document.getElementById('openSort');
        var sortSel = document.getElementById('sortSel');
        if (sortBtn && sortSel) sortBtn.classList.toggle('is-active', sortSel.value !== 'newest');
    }

    function onFilterChange() {
        readFilters();
        state.page = 0;
        syncControlState();
        render();
    }

    ['invSearch', 'fBrand', 'fCategory', 'fFuel', 'fTransmission', 'fFinancing', 'fPriceMin', 'fPriceMax', 'fYearMin', 'fYearMax', 'fMileageMax', 'sortSel'].forEach(function (id) {
        var el = document.getElementById(id);
        if (!el) return;
        var evt = (id === 'invSearch' || el.tagName === 'INPUT') ? 'input' : 'change';
        el.addEventListener(evt, onFilterChange);
        if (evt === 'input') el.addEventListener('change', onFilterChange);
    });

    var invReset = document.getElementById('invReset');
    if (invReset) invReset.addEventListener('click', function () {
        ['invSearch', 'fBrand', 'fCategory', 'fFuel', 'fTransmission', 'fFinancing', 'fPriceMin', 'fPriceMax', 'fYearMin', 'fYearMax', 'fMileageMax'].forEach(function (id) {
            var el = document.getElementById(id);
            if (el) el.value = '';
        });
        var s = document.getElementById('sortSel');
        if (s) s.value = 'newest';
        onFilterChange();
    });

    if (loadMoreBtn) loadMoreBtn.addEventListener('click', function () {
        state.page += 1;
        render();
    });

    // Filter/sort panels: collapsed behind their buttons at every width.
    var invFilters = document.getElementById('invFilters');
    var invSort = document.getElementById('invSort');
    var openFilters = document.getElementById('openFilters');
    var openSort = document.getElementById('openSort');
    function setPanel(panel, button, expanded) {
        if (panel) panel.classList.toggle('open', expanded);
        if (button) button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    }
    if (openFilters && invFilters) openFilters.addEventListener('click', function () {
        var expanded = !invFilters.classList.contains('open');
        setPanel(invFilters, openFilters, expanded);
        if (expanded) setPanel(invSort, openSort, false);
    });
    if (openSort && invSort) openSort.addEventListener('click', function () {
        var expanded = !invSort.classList.contains('open');
        setPanel(invSort, openSort, expanded);
        if (expanded) setPanel(invFilters, openFilters, false);
    });
    document.addEventListener('keydown', function (evt) {
        if (evt.key !== 'Escape') return;
        setPanel(invFilters, openFilters, false);
        setPanel(invSort, openSort, false);
    });
    syncControlState();

    // Refresh when the tab becomes visible again so a car added in the admin
    // panel shows up without a manual hard refresh.
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') loadCars();
    });

    loadCars();
})();
