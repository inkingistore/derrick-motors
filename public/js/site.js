// DERRICK Motors — shared site chrome + helpers
//
// Renders the header and footer on every public page so navigation stays
// identical, and exposes `window.DM` with the small helpers (money format,
// escaping, financing renderer) that the page scripts share.
(function () {
    'use strict';

    var PHONE_DISPLAY = '+250 796 882 681';
    var PHONE_TEL = '+250796882681';
    var WA_NUMBER = '250796882681';
    var EMAIL = 'info@derrickmotors.rw';

    // One brand lockup, used by both the header and the footer so they can
    // never drift apart. The logo PNG has a solid black background and the
    // chrome is dark, so it sits flush; `alt` carries the name for screen
    // readers and for the case when the image fails to load.
    var LOGO_SRC = '/images/logo-header.png';
    function brandLockup() {
        return '<a href="/" class="brand" aria-label="DERRICK Motors">' +
            '<img class="brand-logo" src="' + LOGO_SRC + '" width="216" height="54" alt="DERRICK Motors" decoding="async">' +
            '</a>';
    }

    // Social profiles. Each is independent: they were all pointing at WhatsApp,
    // which sent every icon to the same chat. Set a real profile URL here and
    // the matching icon links to it; leave one blank and its icon is dropped
    // rather than rendered as a dead or misleading link.
    var SOCIAL = {
        whatsapp: 'https://wa.me/' + WA_NUMBER,
        facebook: '',
        instagram: '',
        // Tracking params (?_r=1&_t=…) stripped: they are per-share noise and
        // would be baked into every page of the site.
        tiktok: 'https://www.tiktok.com/@derrick_motors'
    };

    function waLink(text) {
        return 'https://wa.me/' + WA_NUMBER + '?text=' + encodeURIComponent(text || 'Muraho DERRICK Motors! Ndashaka kumenya kuri imodoka.');
    }

    /** One footer social icon, or '' when the profile has no URL yet. */
    function socialIcon(key, label, icon, extraClass) {
        var href = SOCIAL[key];
        if (!href) return '';
        return '<a href="' + escapeHtml(href) + '"' + (extraClass ? ' class="' + extraClass + '"' : '') +
            ' target="_blank" rel="noopener" aria-label="' + escapeHtml(label) + '"><i class="' + icon + '"></i></a>';
    }

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    function fmtPrice(n) {
        return String(Number(n) || 0).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    }

    // A listing without a positive price is shown as "price on request"; it is
    // never displayed as "0 RWF", which would be a false price claim.
    function hasPrice(n) {
        return Number(n) > 0;
    }

    var CAT_LABELS = {
        city: 'Umujyi',
        sedan: 'Sedan',
        suv: 'SUV',
        pickup: 'Pickup',
        hatchback: 'Hatchback',
        mpv: 'MPV',
        van: 'Van',
        bus: 'Bisi',
        truck: 'Imodoka y\'ibintu'
    };
    function catLabel(cat) {
        var key = String(cat || '').toLowerCase();
        return CAT_LABELS[key] || String(cat || 'Imodoka').toUpperCase();
    }

    // The dealership is electric-vehicle-only: a listing only belongs in the
    // public inventory when it is a battery-electric vehicle. This keeps older
    // or legacy records (e.g. petrol) editable in the admin while never showing
    // them to customers as buyable inventory.
    function isEligibleEV(c) {
        return /electric/i.test(String((c && c.fuel) || ''));
    }

    // Neutral placeholder for a missing/broken vehicle photo. Intentional:
    // never substitute an unrelated car image when a record has no art.
    var NO_IMAGE = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%221200%22 height=%22750%22%3E%3Crect width=%221200%22 height=%22750%22 fill=%22%23141418%22/%3E%3Ctext x=%2250%25%22 y=%2250%25%22 fill=%22%239a9aa4%22 font-size=%2248%22 font-family=%22Arial,sans-serif%22 font-weight=%22bold%22 text-anchor=%22middle%22 dy=%22.3em%22%3ENta shusho%3C/text%3E%3C/svg%3E';

    // Image fallback. Inline onerror attributes are blocked by the site's CSP
    // (script-src-attr 'none'), so broken images are handled here instead.
    // Mark an <img> with data-fallback="noimg" to opt in.
    document.addEventListener('error', function (e) {
        var img = e.target;
        if (!img || img.tagName !== 'IMG' || img.dataset.fallback !== 'noimg' || img.dataset.fallbackDone) return;
        img.dataset.fallbackDone = '1';
        img.src = NO_IMAGE;
    }, true);

    function primaryImage(car) {
        return (car && (car.image || (Array.isArray(car.gallery) && car.gallery[0]))) || NO_IMAGE;
    }

    var toastEl = null;
    function showToast(msg) {
        if (!toastEl) {
            toastEl = document.createElement('div');
            toastEl.className = 'toast';
            document.body.appendChild(toastEl);
        }
        toastEl.textContent = msg;
        toastEl.classList.add('show');
        clearTimeout(toastEl._t);
        toastEl._t = setTimeout(function () { toastEl.classList.remove('show'); }, 3600);
    }

    // ===== Financing =====
    // The server sends a computed `financingSummary` (enabled methods only,
    // with validated figures). `financingFallback` keeps older cached cars
    // working until their next save.
    function financingFallback(c) {
        var price = Number(c.price) || 0;
        var fin = c.financing || {};
        var opts = [];
        if (fin.cash !== false) {
            opts.push({ method: 'cash', name: 'Cash', upfront: price, remaining: 0, documents: [], verified: false, draft: true, draftNotice: null, disclaimer: '' });
        }
        if (fin.tungaTaxi) {
            var up = Math.round(price * 0.10);
            opts.push({ method: 'tungaTaxi', name: 'Tunga Taxi', depositPercent: 10, upfront: up, remaining: Math.max(0, price - up), documents: [], verified: false, draft: true, disclaimer: '' });
        }
        if (fin.tungaIyawe) {
            var up2 = Math.round(price * 0.20);
            opts.push({ method: 'tungaIyawe', name: 'Tunga Iyawe', depositPercent: 20, upfront: up2, remaining: Math.max(0, price - up2), documents: [], verified: false, draft: true, disclaimer: '' });
        }
        if (fin.withoutBank) {
            var up3 = fin.withoutBankUpfront != null ? Number(fin.withoutBankUpfront) : null;
            var rem = fin.withoutBankRemaining != null ? Number(fin.withoutBankRemaining) : (up3 != null ? Math.max(0, price - up3) : null);
            opts.push({ method: 'withoutBank', name: 'Without Bank / Direct Installment', upfront: up3, remaining: rem, repaymentMonths: fin.withoutBankPeriodMonths != null ? fin.withoutBankPeriodMonths : null, monthlyPayment: fin.withoutBankMonthlyPayment != null ? fin.withoutBankMonthlyPayment : null, documents: [], conditions: fin.withoutBankNotes || '', verified: false, draft: true, disclaimer: '' });
        }
        return opts;
    }

    function financingOptions(c) {
        if (Array.isArray(c.financingSummary) && c.financingSummary.length) return c.financingSummary;
        return financingFallback(c);
    }

    /**
     * Render the per-vehicle financing section into `el`.
     * `onRequest(method)` is called when a customer asks for help.
     */
    function renderFinancing(el, c, onRequest) {
        if (!el) return;
        var options = financingOptions(c);
        if (!options.length) { el.style.display = 'none'; return; }

        var cards = options.map(function (o) {
            var figures = [];
            if (o.upfront != null) {
                var pct = o.depositPercent != null ? ' (' + o.depositPercent + '%)' : '';
                figures.push('<div class="fin-figure"><span>Kwishyura mbere' + pct + '</span><strong>' + fmtPrice(o.upfront) + ' RWF</strong></div>');
            }
            if (o.remaining != null) {
                figures.push('<div class="fin-figure"><span>Asigaye</span><strong>' + fmtPrice(o.remaining) + ' RWF</strong></div>');
            }
            if (o.repaymentMonths != null) {
                figures.push('<div class="fin-figure"><span>Igihe cyo kwishyura</span><strong>' + o.repaymentMonths + ' amezi</strong></div>');
            }
            if (o.monthlyPayment != null) {
                figures.push('<div class="fin-figure"><span>Ku kwezi</span><strong>' + fmtPrice(o.monthlyPayment) + ' RWF</strong></div>');
            }
            var docs = Array.isArray(o.documents) && o.documents.length
                ? '<div class="fin-block"><h5>Inyandiko zisabwa</h5><ul>' + o.documents.map(function (d) { return '<li>' + escapeHtml(d) + '</li>'; }).join('') + '</ul></div>'
                : '';
            var elig = o.eligibility ? '<div class="fin-block"><h5>Ibisabwa</h5><p>' + escapeHtml(o.eligibility) + '</p></div>' : '';
            var cond = o.conditions ? '<div class="fin-block"><h5>Ibindi byo kumenya</h5><p>' + escapeHtml(o.conditions) + '</p></div>' : '';
            var charges = o.extraCharges ? '<div class="fin-block"><h5>Andi mafaranga</h5><p>' + escapeHtml(o.extraCharges) + '</p></div>' : '';
            var instr = o.instructions ? '<p class="fin-instr">' + escapeHtml(o.instructions) + '</p>' : '';
            var verified = o.verified && o.verifiedAt
                ? '<p class="fin-verified"><i class="fas fa-circle-check"></i> Byemejwe ' + escapeHtml(o.verifiedAt) + '</p>' : '';
            var draft = o.draft && o.draftNotice
                ? '<p class="fin-draft"><i class="fas fa-triangle-exclamation"></i> ' + escapeHtml(o.draftNotice) + '</p>' : '';
            var disc = o.disclaimer ? '<p class="fin-disclaimer">' + escapeHtml(o.disclaimer) + '</p>' : '';
            return '<div class="fin-option">' +
                '<div class="fin-option-head"><strong>' + escapeHtml(o.name) + '</strong></div>' +
                '<div class="fin-option-body">' +
                    '<div class="fin-figures">' + figures.join('') + '</div>' +
                    docs + elig + cond + charges + instr + verified + draft + disc +
                    '<button type="button" class="btn btn-view fin-cta" data-financing="' + escapeHtml(o.method) + '"><i class="fas fa-hand-holding-dollar"></i> Saba ubufasha</button>' +
                '</div>' +
            '</div>';
        }).join('');

        el.innerHTML = '<h4 class="car-financing-title">UBURYO WAYIGURAMO</h4>' + cards;
        el.style.display = '';
        el.querySelectorAll('.fin-cta').forEach(function (btn) {
            btn.addEventListener('click', function () {
                if (typeof onRequest === 'function') onRequest(btn.dataset.financing);
            });
        });
    }

    // ===== Chrome =====
    // WhatsApp lives in the header actions only: the top-right button next to
    // the phone number. It used to appear here in the nav as well, which read
    // as a duplicate on pages with little content, such as EV Charging.
    var NAV = [
        { href: '/', label: 'Ahabanza' },
        { href: '/#inventory', label: 'Imodoka' },
        { href: '/contact', label: 'Test Drive' },
        { href: '/charging', label: 'EV Charging' }
    ];

    function currentPath() {
        return window.location.pathname.replace(/\/+$/, '') || '/';
    }

    function renderHeader(mount) {
        var path = currentPath();
        var links = NAV.map(function (n) {
            var active = (n.href === '/' && path === '/') || (n.href !== '/' && path.indexOf(n.href) === 0);
            var cls = active ? 'active' : '';
            return '<a href="' + n.href + '" class="' + cls + '">' + escapeHtml(n.label) + '</a>';
        }).join('');

        mount.innerHTML =
            '<header class="header">' +
                '<div class="header-inner">' +
                    brandLockup() +
                    '<nav class="header-nav" id="headerNav">' + links + '</nav>' +
                    '<div class="header-actions">' +
                        '<a href="tel:' + PHONE_TEL + '" class="header-phone" aria-label="Hamagara ' + PHONE_DISPLAY + '"><i class="fas fa-phone"></i><span>' + PHONE_DISPLAY + '</span></a>' +
                        '<a href="' + waLink() + '" class="btn btn-ghost btn-wa" target="_blank" rel="noopener"><i class="fab fa-whatsapp"></i> <span class="wa-text">WhatsApp</span></a>' +
                        '<button class="mobile-toggle" id="mobileToggle" aria-label="Menu" aria-expanded="false"><i class="fas fa-bars"></i></button>' +
                    '</div>' +
                '</div>' +
            '</header>';

        var header = mount.querySelector('.header');
        var nav = mount.querySelector('#headerNav');
        var toggle = mount.querySelector('#mobileToggle');
        var onScroll = function () { header.classList.toggle('scrolled', window.scrollY > 12); };
        onScroll();
        window.addEventListener('scroll', onScroll, { passive: true });

        var setOpen = function (open) {
            nav.style.display = open ? 'flex' : '';
            toggle.setAttribute('aria-expanded', String(open));
            toggle.innerHTML = open ? '<i class="fas fa-times"></i>' : '<i class="fas fa-bars"></i>';
        };
        toggle.addEventListener('click', function () {
            setOpen(nav.style.display !== 'flex');
        });
        nav.querySelectorAll('a').forEach(function (a) {
            a.addEventListener('click', function () { setOpen(false); });
        });
    }

    function renderFooter(mount) {
        mount.innerHTML =
            '<footer class="footer">' +
                '<div class="footer-grid">' +
                    '<div>' +
                        brandLockup() +
                        '<p style="margin-top:14px;font-size:13px;color:var(--muted)">Dukurikire cyangwa utwandikire — urugendo rwo kubona imodoka yawe rutangirira hano.</p>' +
                        '<div class="footer-social">' +
                            socialIcon('whatsapp', 'WhatsApp', 'fab fa-whatsapp', 'wa') +
                            socialIcon('tiktok', 'TikTok', 'fab fa-tiktok') +
                            socialIcon('facebook', 'Facebook', 'fab fa-facebook-f') +
                            socialIcon('instagram', 'Instagram', 'fab fa-instagram') +
                        '</div>' +
                    '</div>' +
                    '<div>' +
                        '<h4>Imodoka</h4>' +
                        '<ul>' +
                            '<li><a href="/electric-cars-rwanda">Imodoka z\'amashanyarazi</a></li>' +
                            '<li><a href="/#inventory">Imodoka zihari</a></li>' +
                            '<li><a href="/charging">EV Charging</a></li>' +
                            '<li><a href="/contact">Test Drive</a></li>' +
                            '<li><a href="/contact">Tuvugishe</a></li>' +
                        '</ul>' +
                    '</div>' +
                    '<div>' +
                        '<h4>Amakuru</h4>' +
                        '<ul>' +
                            '<li><a href="/financing">Ubwishyu</a></li>' +
                            '<li><a href="/amabwiriza">Amabwiriza</a></li>' +
                            '<li><a href="/amabwiriza#privacy">Privacy Policy</a></li>' +
                            '<li><a href="/amabwiriza#terms">Terms</a></li>' +
                        '</ul>' +
                    '</div>' +
                    '<div>' +
                        '<h4>Twandikire</h4>' +
                        '<ul>' +
                            '<li><a href="tel:' + PHONE_TEL + '">' + PHONE_DISPLAY + '</a></li>' +
                            '<li><a href="mailto:' + EMAIL + '">' + EMAIL + '</a></li>' +
                            '<li><a href="/contact">Kigali — Kicukiro</a></li>' +
                            '<li><a href="/contact">Mon–Sat · 8–18</a></li>' +
                        '</ul>' +
                    '</div>' +
                '</div>' +
                '<div class="footer-bottom">© 2026 DERRICK Motors</div>' +
            '</footer>';
    }

    function buildChrome() {
        var headerMount = document.querySelector('[data-site="header"]');
        if (headerMount) renderHeader(headerMount);

        var footerMount = document.querySelector('[data-site="footer"]');
        if (footerMount) renderFooter(footerMount);

        // Back-to-top, created once per page.
        if (!document.getElementById('backToTop')) {
            var btn = document.createElement('button');
            btn.className = 'back-to-top';
            btn.id = 'backToTop';
            btn.setAttribute('aria-label', 'Subira hejuru');
            btn.innerHTML = '<i class="fas fa-chevron-up"></i>';
            document.body.appendChild(btn);
            window.addEventListener('scroll', function () {
                btn.style.display = window.scrollY > 600 ? 'flex' : 'none';
            }, { passive: true });
            btn.addEventListener('click', function () { window.scrollTo({ top: 0, behavior: 'smooth' }); });
        }

        document.querySelectorAll('[data-message]').forEach(function (a) {
            a.addEventListener('click', function (e) { e.preventDefault(); showToast(a.dataset.message); });
        });
    }

    // Service worker registration lives here (an external file) rather than an
    // inline <script>, which the site's Content-Security-Policy blocks.
    if ('serviceWorker' in navigator) {
        window.addEventListener('load', function () {
            navigator.serviceWorker.register('/sw.js').catch(function () {});
        });
    }

    window.DM = {
        PHONE_DISPLAY: PHONE_DISPLAY,
        PHONE_TEL: PHONE_TEL,
        WA_NUMBER: WA_NUMBER,
        EMAIL: EMAIL,
        waLink: waLink,
        escapeHtml: escapeHtml,
        fmtPrice: fmtPrice,
        hasPrice: hasPrice,
        catLabel: catLabel,
        isEligibleEV: isEligibleEV,
        primaryImage: primaryImage,
        NO_IMAGE: NO_IMAGE,
        showToast: showToast,
        financingOptions: financingOptions,
        renderFinancing: renderFinancing
    };

    buildChrome();
})();
