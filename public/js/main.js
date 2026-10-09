// DERRICK Motors — front-end logic
(function () {
    'use strict';

    const BRAND_PARAM = { name: 'DERRICK Motors', slogan: 'Fine automobiles, honest prices.' };

    // Elements
    const carsGrid = document.getElementById('carsGrid');
    const emptyState = document.getElementById('emptyState');
    const filterTabs = document.getElementById('filterTabs');
    const sortSel = document.getElementById('sortSel');
    const statCars = document.getElementById('statCars');
    const carInterest = document.getElementById('carInterest');
    const mobileToggle = document.getElementById('mobileToggle');
    const backToTop = document.getElementById('backToTop');
    const toast = document.getElementById('toast');
    const carModal = document.getElementById('carModal');
    const contactForm = document.getElementById('contactForm');

    let cars = [];
    let activeFilter = 'all';

    // ===== Helpers =====
    function fmtPrice(n) {
        return String(Number(n) || 0).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    }
    function showToast(msg) {
        toast.textContent = msg;
        toast.classList.add('show');
        clearTimeout(toast._t);
        toast._t = setTimeout(() => toast.classList.remove('show'), 3200);
    }
    function catLabel(cat) {
        const map = { city: 'City', sedan: 'Sedan', suv: 'SUV', pickup: 'Pickup', hatchback: 'Hatchback', mpv: 'MPV' };
        return map[String(cat || '').toLowerCase()] || String(cat || 'Car').toUpperCase();
    }
    function carSpecsHtml(c) {
        const parts = [];
        if (c.year) parts.push(`<span class="car-spec">🧭 ${c.year}</span>`);
        if (c.fuel) parts.push(`<span class="car-spec">⛽ ${c.fuel}</span>`);
        if (c.transmission) parts.push(`<span class="car-spec">⚙️ ${c.transmission}</span>`);
        if (c.mileage) parts.push(`<span class="car-spec">🛣 ${fmtPrice(c.mileage)} km</span>`);
        if (c.range) parts.push(`<span class="car-spec">🔋 ${c.range}</span>`);
        if (!parts.length && c.location) parts.push(`<span class="car-spec">📍 ${c.location}</span>`);
        return parts.join('');
    }

    // ===== Load cars =====
    async function loadCars() {
        try {
            const res = await fetch('/api/cars');
            const data = await res.json();
            cars = Array.isArray(data.cars) ? data.cars : [];
            renderFilters();
            renderGrid();
            fillInterestSelect();
            fillCalcSelect();
            if (statCars) statCars.textContent = (cars.length || 0) + '+';
            const hmCars = document.getElementById('hmCars');
            if (hmCars) hmCars.textContent = cars.length ? String(cars.length) : '—';
            const heroImg = document.getElementById('heroImg');
            const featured = cars.find((c) => c.image);
            if (heroImg && featured) heroImg.src = featured.image;
        } catch (e) {
            console.error('Failed to load cars', e);
            if (emptyState) emptyState.style.display = 'block';
        }
    }

    // ===== Filters =====
    function buildCategories() {
        const set = new Set();
        cars.forEach((c) => { if (c.category) set.add(String(c.category).toLowerCase()); });
        return ['all', ...set];
    }
    function renderFilters() {
        if (!filterTabs) return;
        const cats = buildCategories();
        filterTabs.innerHTML = '';
        cats.forEach((cat) => {
            const btn = document.createElement('button');
            btn.className = 'filter-chip' + (cat === activeFilter ? ' active' : '');
            btn.dataset.filter = cat;
            btn.textContent = cat === 'all' ? 'All' : catLabel(cat);
            btn.addEventListener('click', () => {
                activeFilter = cat;
                renderFilters();
                renderGrid();
            });
            filterTabs.appendChild(btn);
        });
    }

    // ===== Grid =====
    function filteredCars() {
        let list = cars.slice();
        if (activeFilter !== 'all') {
            list = list.filter((c) => String(c.category || '').toLowerCase() === activeFilter);
        }
        list = filteredByBrand(list);
        const v = sortSel ? sortSel.value : 'featured';
        if (v === 'price-asc') list.sort((a, b) => a.price - b.price);
        else if (v === 'price-desc') list.sort((a, b) => b.price - a.price);
        else if (v === 'newest') list.sort((a, b) => (b.year || 0) - (a.year || 0));
        else list.sort((a, b) => (Number(b.featured) - Number(a.featured)) || (b.year || 0) - (a.year || 0));
        return list;
    }
    function renderGrid() {
        if (!carsGrid) return;
        const list = filteredCars();
        carsGrid.innerHTML = '';
        if (emptyState) emptyState.style.display = list.length ? 'none' : 'block';
        list.forEach((c) => {
            const card = document.createElement('div');
            card.className = 'car-card';
            const img = c.image || 'https://images.unsplash.com/photo-1503376780353-7e6692767b70?w=800&q=80';
            const badge = c.badge
                ? `<span class="car-badge badge-${c.badge.toLowerCase() === 'new' ? 'new' : 'sale'}">${c.badge}</span>`
                : '';
            const featureChip = c.featured
                ? '<span class="car-featured-tag"><i class="fas fa-star"></i> Featured</span>'
                : '';
            const soldOverlay = c.status === 'sold'
                ? '<span class="car-sold-tag"><i class="fas fa-check-circle"></i> Sold</span>'
                : '';
            const photos = 1 + (Array.isArray(c.gallery) ? c.gallery.length : 0);
            const photoChip = photos > 1
                ? `<span class="car-photo-count"><i class="fas fa-camera"></i>${photos}</span>`
                : '';
            card.className = 'car-card reveal';
            card.innerHTML = `
                <div class="car-card-img">
                    ${badge}
                    ${featureChip}
                    ${soldOverlay}
                    <span class="car-cat">${catLabel(c.category)}</span>
                    ${photoChip}
                    <span class="car-zoom-hint" aria-hidden="true"><i class="fas fa-expand"></i></span>
                    <img src="${img}" alt="${escapeHtml(c.name || '')}" loading="lazy" onerror="this.src='https://images.unsplash.com/photo-1503376780353-7e6692767b70?w=800&q=80'">
                </div>
                <div class="car-body">
                    <h3 class="car-name">${escapeHtml(c.name || '')}</h3>
                    <div class="car-specs">${carSpecsHtml(c)}</div>
                    <div class="car-price-meta">
                        <div class="car-price">${fmtPrice(c.price)} <small>RWF</small></div>
                        <div class="car-trust"><i class="fas fa-circle-check"></i> Price includes taxes</div>
                    </div>
                    <div class="car-card-cta">
                        <button class="btn btn-view">View Details <i class="fas fa-arrow-right"></i></button>
                    </div>
                </div>`;
            card.querySelector('.btn-view').addEventListener('click', (e) => { e.stopPropagation(); openModal(c); });
            const cardImg = card.querySelector('.car-card-img');
            if (cardImg) {
                cardImg.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (window.VehicleViewer) window.VehicleViewer.open(c, 0);
                });
                cardImg.setAttribute('role', 'button');
                cardImg.setAttribute('tabindex', '0');
                cardImg.setAttribute('aria-label', 'View photos of ' + (c.name || 'this car'));
            }
            card.addEventListener('click', () => openModal(c));
            carsGrid.appendChild(card);
            observeReveal(card);
        });
    }

    function escapeHtml(s) {
        return String(s || '').replace(/[&<>"']/g, (m) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        }[m]));
    }

    // ===== Scroll reveal =====
    let revealObserver = null;
    if ('IntersectionObserver' in window) {
        revealObserver = new IntersectionObserver((entries) => {
            entries.forEach((en) => {
                if (en.isIntersecting) {
                    en.target.classList.add('in');
                    revealObserver.unobserve(en.target);
                }
            });
        }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    }
    function observeReveal(el) {
        if (!el) return;
        if (revealObserver) revealObserver.observe(el);
        else el.classList.add('in');
    }

    // ===== Interest select =====
    function fillInterestSelect() {
        if (!carInterest) return;
        carInterest.innerHTML = '<option value="">Choose a car</option>';
        cars.forEach((c) => {
            const opt = document.createElement('option');
            opt.value = c.id;
            opt.textContent = c.name;
            carInterest.appendChild(opt);
        });
    }

    // ===== Ideni calculator =====
    const calcCar = document.getElementById('calcCar');
    const calcMonths = document.getElementById('calcMonths');
    const calcMonthsVal = document.getElementById('calcMonthsVal');
    const calcPrice = document.getElementById('calcPrice');
    const calcDown = document.getElementById('calcDown');
    const calcMonthly = document.getElementById('calcMonthly');
    const DOWN_PCT = 30;

    function fillCalcSelect() {
        if (!calcCar) return;
        calcCar.innerHTML = '';
        cars.forEach((c) => {
            const o = document.createElement('option');
            o.value = c.id;
            o.textContent = c.name;
            calcCar.appendChild(o);
        });
        if (cars.length) updateCalc();
    }
    function updateCalc() {
        const car = (cars.find((c) => String(c.id) === String(calcCar.value)) || cars[0]);
        if (!car || !calcPrice) return;
        const price = Number(car.price) || 0;
        const months = Number(calcMonths.value) || 3;
        const down = Math.round((price * DOWN_PCT) / 100);
        const monthly = Math.round((price - down) / months);
        calcPrice.textContent = fmtPrice(price) + ' RWF';
        calcDown.textContent = fmtPrice(down) + ' RWF';
        calcMonthly.textContent = fmtPrice(monthly) + ' RWF';
        if (calcMonthsVal) calcMonthsVal.textContent = months + ' months';
    }
    if (calcCar) calcCar.addEventListener('change', updateCalc);
    if (calcMonths) calcMonths.addEventListener('input', updateCalc);

    // ===== Financing options =====
    // The server sends a computed `financingSummary` (enabled methods only,
    // with validated figures). `financingFallback` keeps older cached cars
    // working until their next save.
    function financingFallback(c) {
        const price = Number(c.price) || 0;
        const fin = c.financing || {};
        const opts = [];
        if (fin.cash !== false) {
            opts.push({ method: 'cash', name: 'Cash', upfront: price, remaining: 0, documents: [], verified: false, draft: true, draftNotice: null, disclaimer: '' });
        }
        if (fin.tungaTaxi) {
            const up = Math.round(price * 0.10);
            opts.push({ method: 'tungaTaxi', name: 'Tunga Taxi', depositPercent: 10, upfront: up, remaining: Math.max(0, price - up), documents: [], verified: false, draft: true, disclaimer: '' });
        }
        if (fin.tungaIyawe) {
            const up = Math.round(price * 0.20);
            opts.push({ method: 'tungaIyawe', name: 'Tunga Iyawe', depositPercent: 20, upfront: up, remaining: Math.max(0, price - up), documents: [], verified: false, draft: true, disclaimer: '' });
        }
        if (fin.withoutBank) {
            const up = fin.withoutBankUpfront != null ? Number(fin.withoutBankUpfront) : null;
            const rem = fin.withoutBankRemaining != null ? Number(fin.withoutBankRemaining) : (up != null ? Math.max(0, price - up) : null);
            opts.push({ method: 'withoutBank', name: 'Without Bank / Direct Installment', upfront: up, remaining: rem, repaymentMonths: fin.withoutBankPeriodMonths ?? null, monthlyPayment: fin.withoutBankMonthlyPayment ?? null, documents: [], conditions: fin.withoutBankNotes || '', verified: false, draft: true, disclaimer: '' });
        }
        return opts;
    }

    function renderFinancing(c) {
        const el = document.getElementById('modalFinancing');
        if (!el) return;
        const options = Array.isArray(c.financingSummary) && c.financingSummary.length
            ? c.financingSummary
            : financingFallback(c);
        if (!options.length) { el.style.display = 'none'; return; }

        const cards = options.map((o) => {
            const figures = [];
            if (o.upfront != null) {
                const pct = o.depositPercent != null ? ` (${o.depositPercent}%)` : '';
                figures.push(`<div class="fin-figure"><span>Upfront payment${pct}</span><strong>${fmtPrice(o.upfront)} RWF</strong></div>`);
            }
            if (o.remaining != null) {
                figures.push(`<div class="fin-figure"><span>Remaining balance</span><strong>${fmtPrice(o.remaining)} RWF</strong></div>`);
            }
            if (o.repaymentMonths != null) {
                figures.push(`<div class="fin-figure"><span>Repayment period</span><strong>${o.repaymentMonths} months</strong></div>`);
            }
            if (o.monthlyPayment != null) {
                figures.push(`<div class="fin-figure"><span>Monthly payment</span><strong>${fmtPrice(o.monthlyPayment)} RWF</strong></div>`);
            }
            const docs = Array.isArray(o.documents) && o.documents.length
                ? `<div class="fin-block"><h5>Required documents</h5><ul>${o.documents.map((d) => `<li>${escapeHtml(d)}</li>`).join('')}</ul></div>`
                : '';
            const elig = o.eligibility ? `<div class="fin-block"><h5>Eligibility</h5><p>${escapeHtml(o.eligibility)}</p></div>` : '';
            const cond = o.conditions ? `<div class="fin-block"><h5>Important conditions</h5><p>${escapeHtml(o.conditions)}</p></div>` : '';
            const charges = o.extraCharges ? `<div class="fin-block"><h5>Other charges</h5><p>${escapeHtml(o.extraCharges)}</p></div>` : '';
            const instr = o.instructions ? `<p class="fin-instr">${escapeHtml(o.instructions)}</p>` : '';
            const verified = o.verified && o.verifiedAt
                ? `<p class="fin-verified"><i class="fas fa-circle-check"></i> Requirements verified ${escapeHtml(o.verifiedAt)}</p>` : '';
            const draft = o.draft && o.draftNotice
                ? `<p class="fin-draft"><i class="fas fa-triangle-exclamation"></i> ${escapeHtml(o.draftNotice)}</p>` : '';
            const disc = o.disclaimer ? `<p class="fin-disclaimer">${escapeHtml(o.disclaimer)}</p>` : '';
            return `<div class="fin-option">
                <div class="fin-option-head"><strong>${escapeHtml(o.name)}</strong></div>
                <div class="fin-option-body">
                    <div class="fin-figures">${figures.join('')}</div>
                    ${docs}${elig}${cond}${charges}${instr}${verified}${draft}${disc}
                    <button type="button" class="btn btn-view fin-cta" data-financing="${o.method}"><i class="fas fa-hand-holding-dollar"></i> Request assistance</button>
                </div>
            </div>`;
        }).join('');

        el.innerHTML = '<h4 class="car-financing-title">Purchasing &amp; financing options</h4>' + cards;
        el.style.display = '';
        el.querySelectorAll('.fin-cta').forEach((btn) => {
            btn.addEventListener('click', () => requestFinancing(c, btn.dataset.financing));
        });
    }

    const FINANCING_LABELS = {
        cash: 'Cash',
        tungaTaxi: 'Tunga Taxi',
        tungaIyawe: 'Tunga Iyawe',
        withoutBank: 'Without Bank / Direct Installment',
    };

    function requestFinancing(c, method) {
        closeModal();
        if (carInterest && c && c.id != null) carInterest.value = String(c.id);
        const note = document.getElementById('contactFinancingNote');
        if (note) {
            note.textContent = `I'd like help applying for: ${FINANCING_LABELS[method] || 'financing'}.`;
            note.style.display = '';
        }
        const contact = document.getElementById('contact');
        if (contact) contact.scrollIntoView({ behavior: 'smooth' });
        showToast('Tell us how we can help — a real person replies within 24 hours.');
    }

    // ===== Modal =====
    let modalIndex = 0;
    function openModal(c) {
        if (!carModal) return;
        const mainImg = document.getElementById('modalMainImg');
        const thumbs = document.getElementById('modalThumbs');
        const specs = document.getElementById('modalSpecs');
        const images = [];
        if (c.image) images.push(c.image);
        if (Array.isArray(c.gallery)) images.push(...c.gallery);

        mainImg.src = c.image || 'https://images.unsplash.com/photo-1503376780353-7e6692767b70?w=800&q=80';
        document.getElementById('modalCat').textContent = catLabel(c.category);
        document.getElementById('modalName').textContent = c.name || '';
        specs.innerHTML = ['year', 'price', 'fuel', 'transmission', 'mileage', 'range', 'battery', 'body', 'color', 'condition', 'location']
            .filter((k) => c[k] !== undefined && c[k] !== null && c[k] !== '')
            .map((k) => {
                const label = { year: 'Year', price: 'Price', fuel: 'Fuel', transmission: 'Transmission', mileage: 'Mileage', range: 'Range', battery: 'Battery', body: 'Body', color: 'Color', condition: 'Condition', location: 'Location' }[k];
                const val = k === 'price' ? fmtPrice(c.price) + ' RWF' : (k === 'mileage' ? fmtPrice(c.mileage) + ' km' : c[k]);
                return `<div class="car-modal-spec"><span>${label}</span><strong>${val}</strong></div>`;
            }).join('');
        const descEl = document.getElementById('modalDesc');
        if (descEl) {
            descEl.textContent = c.description || '';
            descEl.style.display = c.description ? '' : 'none';
        }
        document.getElementById('modalPrice').innerHTML = fmtPrice(c.price) + ' RWF <small>· ' + catLabel(c.category) + '</small>';
        const mt = document.getElementById('modalTrust');
        if (mt) {
            mt.innerHTML = '<span><i class="fas fa-lock"></i> No hidden fees</span>';
        }
        renderFinancing(c);
        document.getElementById('modalNotes').textContent = c.notes || '';

        thumbs.innerHTML = '';
        images.forEach((src, i) => {
            const t = document.createElement('img');
            t.src = src;
            t.alt = 'Car photo';
            if (i === 0) t.classList.add('active');
            t.addEventListener('click', () => {
                mainImg.src = src;
                modalIndex = i;
                thumbs.querySelectorAll('img').forEach((x) => x.classList.remove('active'));
                t.classList.add('active');
            });
            thumbs.appendChild(t);
        });

        modalIndex = 0;
        mainImg.onclick = () => {
            if (window.VehicleViewer) window.VehicleViewer.open(c, modalIndex);
        };

        const wa = document.getElementById('modalWhatsApp');
        wa.href = 'https://wa.me/250796882681?text=' + encodeURIComponent('Hello, I am interested in ' + (c.name || 'this car') + ' at ' + fmtPrice(c.price) + ' RWF.');
        const bookBtn = document.getElementById('modalBook');
        if (c.status === 'sold') {
            bookBtn.disabled = true;
            bookBtn.innerHTML = '<i class="fas fa-check-circle"></i> Sold';
        } else {
            bookBtn.disabled = false;
            bookBtn.innerHTML = '<i class="fas fa-calendar-check"></i> Test Drive';
        }
        document.getElementById('modalBook').onclick = () => {
            if (carInterest) {
                carInterest.value = String(c.id);
                carInterest.scrollIntoView({ behavior: 'smooth' });
            }
            closeModal();
            document.getElementById('firstName').focus();
        };

        carModal.classList.add('open');
        document.body.style.overflow = 'hidden';
    }
    function closeModal() {
        if (!carModal) return;
        carModal.classList.remove('open');
        document.body.style.overflow = '';
    }

    // ===== Nav filters from footer brand links =====
    let brandFilter = '';
    document.querySelectorAll('.brand-link').forEach((a) => {
        a.addEventListener('click', (e) => {
            e.preventDefault();
            brandFilter = (a.dataset.brand || '').toLowerCase();
            activeFilter = 'all';
            renderFilters();
            renderGrid();
            document.getElementById('inventory').scrollIntoView({ behavior: 'smooth' });
        });
    });
    function filteredByBrand(list) {
        return brandFilter ? list.filter((c) => String(c.name || '').toLowerCase().includes(brandFilter)) : list;
    }

    // ===== Contact form =====
    if (contactForm) {
        contactForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const name = document.getElementById('firstName').value + ' ' + document.getElementById('lastName').value;
            const phone = document.getElementById('phone').value;
            const interest = carInterest ? carInterest.options[carInterest.selectedIndex].text : '';
            fetch('/api/leads', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: name.trim(), phone: phone.trim(), interest: interest.trim() }),
            }).then((res) => {
                if (!res.ok) throw new Error();
                showToast('Thank you! We will call you within 24 hours. 🤝');
                contactForm.reset();
            }).catch(() => showToast('Please try again.'));
        });
    }

    // ===== Header scroll state =====
    const headerEl = document.querySelector('.header');
    if (headerEl) {
        const onScroll = () => headerEl.classList.toggle('scrolled', window.scrollY > 12);
        onScroll();
        window.addEventListener('scroll', onScroll, { passive: true });
    }

    // ===== Generic UI =====
    if (mobileToggle) {
        const nav = document.querySelector('.header-nav');
        const setOpen = (open) => {
            if (!nav) return;
            nav.style.display = open ? 'flex' : '';
            mobileToggle.setAttribute('aria-expanded', String(open));
            mobileToggle.innerHTML = open ? '<i class="fas fa-times"></i>' : '<i class="fas fa-bars"></i>';
        };
        mobileToggle.addEventListener('click', () => {
            const open = !nav || nav.style.display !== 'flex';
            setOpen(open);
        });
        if (nav) nav.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => setOpen(false)));
    }
    if (backToTop) {
        window.addEventListener('scroll', () => {
            backToTop.style.display = window.scrollY > 600 ? 'flex' : 'none';
        });
        backToTop.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
    }
    if (carModal) carModal.addEventListener('click', (e) => { if (e.target === carModal) closeModal(); });
    document.getElementById('carModalClose')?.addEventListener('click', closeModal);
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        if (window.VehicleViewer && window.VehicleViewer.isOpen()) return;
        closeModal();
    });

    // Newsletter-less footer messages
    document.querySelectorAll('[data-message]').forEach((a) => {
        a.addEventListener('click', (e) => { e.preventDefault(); showToast(a.dataset.message); });
    });

    // Reveal on scroll for the main content blocks
    document.querySelectorAll('.section-head, .plan, .feature, .promise, .calc-box, .contact-info, .contact-form')
        .forEach((el) => { el.classList.add('reveal'); observeReveal(el); });

    // Refresh the inventory when the tab becomes visible again so a car added
    // in the admin panel shows up without a manual hard refresh.
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') loadCars();
    });

    // Init
    loadCars();
})();