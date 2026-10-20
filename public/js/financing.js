/**
 * Financing requirements dialog.
 *
 * One dialog serves both Tunga options. The trigger carries a data-req key and
 * the content lives here, so adding an option is a data change, not markup.
 *
 * Only documents supplied by Derrick Motors appear here. Nothing states or
 * implies an approval, a fee, an interest rate or a repayment period: those are
 * the provider's to set and are confirmed in the written agreement.
 */
(function () {
    'use strict';

    // Deposit percentages are fixed by the products and must not be recalculated.
    var REQ_DETAILS = {
        'tunga-taxi': {
            cat: 'Tunga Taxi',
            title: 'Ibisabwa kuri Tunga Taxi',
            sub: 'Ku muntu ushaka imodoka y\u2019akazi ka taxi. Igiciro cy\u2019imodoka kigira 10% by\u2019ishyura ry\u2019ibanze.',
            required: [
                'Indangamuntu y\u2019usaba n\u2019iy\u2019uwo bashakanye, niba ahari.',
                'Uruhushya rwo gutwara ibinyabiziga (Driving License).',
                'Icyemezo cy\u2019uko yishyuye 10% by\u2019agaciro k\u2019imodoka yahisemo.',
                'Icyemezo cya Tax Clearance kigaragaza ko adafitiye RRA ideni.',
                'Bank statement y\u2019umwaka umwe.',
                'MTN statement y\u2019amezi 3.',
                'Icyemezo cy\u2019uko ari ingaragu cyangwa icy\u2019uko yashyingiwe.'
            ],
            supporting: [
                'Icyemezo cya RURA ku muntu wari usanzwe akora akazi ka taxi.',
                'Icyemezo cya RDB.',
                'Carte Jaune.',
                'Ibyangombwa bya taxi, niba asanzwe abifite. Niba atabifite, Derrick Motors imufasha kumenya uko yabibona.',
                'Ibyangombwa by\u2019ibindi bikorwa cyangwa umutungo bimwinjiriza, niba bihari.',
                'Icyemezo cya koperative yakoreragamo cyangwa contrôle technique y\u2019imodoka yari asanzwe atwara, ku muntu ubifite.'
            ]
        },
        'tunga-iyawe': {
            cat: 'Tunga Iyawe',
            title: 'Ibisabwa kuri Tunga Iyawe',
            sub: 'Ku muntu ushaka imodoka yo kwifashisha ku giti cye. Igiciro cy\u2019imodoka kigira 20% by\u2019ishyura ry\u2019ibanze.',
            required: [
                'Indangamuntu y\u2019usaba n\u2019iy\u2019uwo bashakanye, niba ahari.',
                'Icyemezo cy\u2019uko yishyuye 20% by\u2019agaciro k\u2019imodoka yahisemo.',
                'Uruhushya rwo gutwara ibinyabiziga (Driving License).',
                'Bank statement y\u2019umwaka umwe.',
                'MTN statement y\u2019amezi 3.',
                'Icyemezo cya Tax Clearance kigaragaza ko adafitiye RRA ideni.',
                'Ibyangombwa by\u2019ibindi bikorwa cyangwa umutungo bimwinjiriza, niba bihari.'
            ],
            supporting: []
        }
    };

    var overlay = document.getElementById('reqModal');
    if (!overlay) return;

    var panel = overlay.querySelector('.fin-modal');
    var elCat = document.getElementById('reqCat');
    var elTitle = document.getElementById('reqTitle');
    var elSub = document.getElementById('reqSub');
    var elContent = document.getElementById('reqContent');
    var elClose = document.getElementById('reqClose');
    var lastFocus = null;

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    /** A numbered list, rendered from document start so the numbers are the real order. */
    function listHtml(items) {
        return '<ol class="fin-req-list">' + items.map(function (item) {
            return '<li>' + escapeHtml(item) + '</li>';
        }).join('') + '</ol>';
    }

    function blockHtml(heading, note, items) {
        return '<section class="fin-req-block">' +
            '<h3 class="fin-req-heading">' + escapeHtml(heading) + '</h3>' +
            (note ? '<p class="fin-req-note">' + escapeHtml(note) + '</p>' : '') +
            listHtml(items) +
            '</section>';
    }

    function render(key) {
        var data = REQ_DETAILS[key];
        if (!data) return false;

        elCat.textContent = data.cat;
        elTitle.textContent = data.title;
        elSub.textContent = data.sub || '';

        var html = blockHtml('Ibisabwa', '', data.required);
        if (data.supporting && data.supporting.length) {
            html += blockHtml(
                'Ibyangombwa by\u2019inyongera',
                'Igihe bihari.',
                data.supporting
            );
        }
        // Restated in the dialog, because a reader who opens it may not scroll back.
        html += '<p class="fin-req-foot">Ibi ni ibisobanuro rusange, ntabwo ari icyemezo cy\u2019uko inguzanyo yemewe. ' +
            'Ibisabwa, amafaranga y\u2019ibanze n\u2019amasezerano byemezwa mu nyandiko n\u2019umufatanyabikorwa.</p>';

        elContent.innerHTML = html;
        return true;
    }

    /* ---------------- focus handling ---------------- */

    function focusables() {
        return Array.prototype.filter.call(
            panel.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'),
            function (el) { return el.offsetParent !== null; }
        );
    }

    function onKeyDown(e) {
        if (e.key === 'Escape') {
            e.preventDefault();
            close();
            return;
        }
        if (e.key !== 'Tab') return;
        // Keep focus inside the dialog while it is open.
        var items = focusables();
        if (!items.length) return;
        var first = items[0];
        var last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus({ preventScroll: true });
        } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus({ preventScroll: true });
        }
    }

    function open(key, trigger) {
        if (!render(key)) return;
        lastFocus = trigger || document.activeElement;
        overlay.classList.add('open');
        document.body.style.overflow = 'hidden';
        document.addEventListener('keydown', onKeyDown);
        // Focus the dialog itself, so a screen reader reads the heading first.
        panel.focus({ preventScroll: true });
    }

    function close() {
        overlay.classList.remove('open');
        document.body.style.overflow = '';
        document.removeEventListener('keydown', onKeyDown);
        if (lastFocus && lastFocus.focus) {
            try { lastFocus.focus({ preventScroll: true }); } catch (_) { /* element gone */ }
        }
        lastFocus = null;
    }

    /* ---------------- wiring ---------------- */

    Array.prototype.forEach.call(
        document.querySelectorAll('[data-req]'),
        function (btn) {
            btn.addEventListener('click', function () {
                open(btn.getAttribute('data-req'), btn);
            });
        }
    );

    if (elClose) elClose.addEventListener('click', close);

    // Click the backdrop, but not the dialog, to dismiss.
    overlay.addEventListener('click', function (e) {
        if (e.target === overlay) close();
    });

    // Deep links (#tunga-taxi) open the dialog, so a shared link lands on the
    // requirements rather than just the card.
    function openFromHash() {
        var key = (location.hash || '').replace(/^#/, '');
        if (!REQ_DETAILS[key]) return;
        var trigger = document.querySelector('[data-req="' + key + '"]');
        if (trigger) open(key, trigger);
    }
    openFromHash();
    window.addEventListener('hashchange', function () {
        if (!overlay.classList.contains('open')) openFromHash();
    });
})();
