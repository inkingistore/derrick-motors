// DERRICK Motors — dedicated vehicle detail page (/car/:id)
(function () {
    'use strict';

    var DM = window.DM;

    var content = document.getElementById('pdContent');
    var missing = document.getElementById('pdMissing');

    function carId() {
        var fromQuery = new URLSearchParams(window.location.search).get('id');
        if (fromQuery) return fromQuery;
        var parts = window.location.pathname.split('/').filter(Boolean);
        var last = parts[parts.length - 1];
        if (last && last !== 'car') return decodeURIComponent(last);
        return '';
    }

    // Only the facts a buyer actually needs to compare cars. Marketing copy,
    // the brand (already in the title) and the always-electric fuel type are
    // deliberately left out to keep the page readable.
    var SPEC_LABELS = {
        year: 'Umwaka',
        transmission: 'Transmission',
        mileage: 'Kilometrage',
        range: 'Range',
        battery: 'Batiri',
        body: 'Ubwoko bw\'umubiri',
        color: 'Ibara',
        condition: 'Imiterere'
    };

    function specValue(c, key) {
        if (key === 'mileage') return DM.fmtPrice(String(c.mileage).replace(/[^\d]/g, '')) + ' km';
        return c[key];
    }

    function imagesOf(c) {
        var out = [];
        if (c.image) out.push(c.image);
        if (Array.isArray(c.gallery)) {
            c.gallery.forEach(function (g) { if (g && out.indexOf(g) === -1) out.push(g); });
        }
        return out;
    }

    function requestUrl(c, intent, method) {
        var params = new URLSearchParams();
        params.set('car', String(c.id));
        if (intent) params.set('intent', intent);
        if (method) params.set('financing', method);
        return '/contact?' + params.toString();
    }

    // The canonical host is whatever the server injected into the page (from
    // SITE_URL), so a preview deployment does not advertise the live www host.
    var SITE_ORIGIN = (function () {
        var link = document.getElementById('pdCanonical');
        try {
            return new URL(link.href, window.location.href).origin;
        } catch (e) {
            return 'https://www.derrickmotors.rw';
        }
    })();

    function absImage(src) {
        var s = String(src || '');
        if (!s || /^data:/i.test(s)) return SITE_ORIGIN + '/images/og-image.png';
        if (/^https?:\/\//i.test(s)) return s;
        if (s.indexOf('//') === 0) return 'https:' + s;
        return SITE_ORIGIN + (s.charAt(0) === '/' ? s : '/' + s);
    }

    function setMeta(attr, name, value) {
        var el = document.querySelector('meta[' + attr + '="' + name + '"]');
        if (el) el.setAttribute('content', value);
    }

    function renderCar(c) {
        var priceLabel = DM.hasPrice(c.price) ? DM.fmtPrice(c.price) + ' RWF' : 'Saba igiciro';
        var title = (c.name || 'Imodoka') + ' — DERRICK Motors';
        var description = (c.name || 'Imodoka') + ' — ' + priceLabel + '. Electric ' +
            DM.catLabel(c.category) + " i Kigali: reba amafoto, ibipimo n'uburyo bwo kuyigura. DERRICK Motors.";
        var canonical = SITE_ORIGIN + '/car/' + encodeURIComponent(c.id);
        var image = absImage(DM.primaryImage(c));

        document.title = title;
        setMeta('name', 'description', description);
        setMeta('name', 'twitter:title', title);
        setMeta('name', 'twitter:description', description);
        setMeta('name', 'twitter:image', image);
        setMeta('property', 'og:title', title);
        setMeta('property', 'og:description', description);
        setMeta('property', 'og:url', canonical);
        setMeta('property', 'og:image', image);
        var canon = document.getElementById('pdCanonical');
        if (canon) canon.setAttribute('href', canonical);

        document.getElementById('pdCrumbs').innerHTML =
            '<a href="/">Ahabanza</a><i class="fas fa-chevron-right"></i>' +
            '<a href="/electric-cars-rwanda">Imodoka z\'amashanyarazi</a><i class="fas fa-chevron-right"></i>' +
            '<span>' + DM.escapeHtml(c.name || '') + '</span>';

        document.getElementById('pdCat').textContent = DM.catLabel(c.category);
        document.getElementById('pdName').textContent = c.name || '';
        document.getElementById('pdPrice').innerHTML = DM.escapeHtml(priceLabel) + ' <small>· ' + DM.escapeHtml(DM.catLabel(c.category)) + '</small>';
        var trust = document.querySelector('.pd-trust');
        if (trust) trust.style.display = DM.hasPrice(c.price) ? '' : 'none';

        document.getElementById('pdSpecs').innerHTML = Object.keys(SPEC_LABELS)
            .filter(function (k) { return c[k] !== undefined && c[k] !== null && c[k] !== ''; })
            .map(function (k) {
                return '<div class="pd-spec"><span>' + SPEC_LABELS[k] + '</span><strong>' + DM.escapeHtml(specValue(c, k)) + '</strong></div>';
            }).join('');

        var desc = document.getElementById('pdDesc');
        var fullDesc = (c.description || '').trim();
        desc.style.display = fullDesc ? '' : 'none';
        if (!fullDesc) {
            desc.textContent = '';
        } else if (fullDesc.length <= 260) {
            desc.textContent = fullDesc;
        } else {
            var shortDesc = fullDesc.slice(0, 260).replace(/\\s+\\S*$/, '') + '…';
            desc.textContent = shortDesc;
            var toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'pd-desc-toggle';
            toggle.textContent = 'Soma byose';
            toggle.style.cssText = 'margin-top:8px;background:none;border:none;color:var(--gold,#c9a227);cursor:pointer;font:inherit;padding:0;';
            toggle.addEventListener('click', function () {
                if (desc.dataset.expanded === '1') {
                    desc.textContent = shortDesc;
                    desc.dataset.expanded = '0';
                    toggle.textContent = 'Soma byose';
                } else {
                    desc.textContent = fullDesc;
                    desc.dataset.expanded = '1';
                    toggle.textContent = 'Funga';
                }
            });
            desc.parentNode.insertBefore(toggle, desc.nextSibling);
        }

        // Gallery
        var imgs = imagesOf(c);
        var mainImg = document.getElementById('pdMainImg');
        var main = imgs[0] || DM.primaryImage(c);
        mainImg.src = main;
        mainImg.alt = (c.name || 'Imodoka');
        var thumbs = document.getElementById('pdThumbs');
        thumbs.innerHTML = '';
        if (imgs.length > 1) {
            imgs.forEach(function (src, i) {
                var t = document.createElement('img');
                t.src = src;
                t.alt = (c.name || 'Imodoka') + ' — ifoto ' + (i + 1);
                t.loading = 'lazy';
                if (i === 0) t.classList.add('active');
                t.addEventListener('click', function () {
                    mainImg.src = src;
                    thumbs.querySelectorAll('img').forEach(function (x) { x.classList.remove('active'); });
                    t.classList.add('active');
                });
                thumbs.appendChild(t);
            });
        } else {
            thumbs.style.display = 'none';
        }
        document.getElementById('pdMainWrap').addEventListener('click', function () {
            var start = imgs.indexOf(mainImg.src.indexOf('http') === 0 ? mainImg.getAttribute('src') : mainImg.src);
            if (window.VehicleViewer) window.VehicleViewer.open(c, start > -1 ? start : 0);
        });

        // Actions
        document.getElementById('pdRequest').setAttribute('href', requestUrl(c, 'request'));
        document.getElementById('pdTestDrive').setAttribute('href', requestUrl(c, 'testdrive'));
        document.getElementById('pdWhatsApp').setAttribute('href', DM.waLink('Muraho DERRICK Motors! Nifuza ' + (c.name || 'iyi modoka') + ' (' + priceLabel + ').'));

        if (c.status === 'reserved') {
            var req = document.getElementById('pdRequest');
            req.innerHTML = '<i class="fas fa-clock"></i> YAFASHWE — SABA AMAKURU';
        }

        // Financing
        DM.renderFinancing(document.getElementById('pdFinancing'), c, function (method) {
            window.location.href = requestUrl(c, 'request', method);
        });

        content.hidden = false;
    }

    function showMissing() {
        if (missing) missing.hidden = false;
        if (content) content.hidden = true;
    }

    function showWithdrawn() {
        if (missing) missing.hidden = true;
        if (content) content.hidden = true;
        var w = document.getElementById('pdWithdrawn');
        if (w) w.hidden = false;
    }

    function render(c) {
        // OD-1: a derived availability caution, shown only when present.
        var noteEl = document.getElementById('pdAvailability');
        if (noteEl) {
            if (c.availabilityNote) {
                noteEl.textContent = c.availabilityNote;
                noteEl.hidden = false;
            } else {
                noteEl.hidden = true;
            }
        }
        renderCar(c);
    }

    fetch('/api/cars')
        .then(function (res) { return res.json(); })
        .then(function (data) {
            var id = carId();
            var cars = Array.isArray(data.cars) ? data.cars : [];
            var car = cars.find(function (c) { return String(c.id) === String(id); });
            if (car) {
                // Non-electric records are not publicly buyable inventory.
                if (!DM.isEligibleEV(car)) { showMissing(); return; }
                render(car);
                return;
            }
            // Not in the catalog feed. It may be a withdrawn listing, whose row is
            // kept and whose `/car/:id` URL must still resolve (OD-14, W-A).
            return fetch('/api/cars/' + encodeURIComponent(id))
                .then(function (res) { return res.ok ? res.json() : null; })
                .then(function (detail) {
                    var found = detail && detail.car;
                    if (found && found.withdrawn) { showWithdrawn(); return; }
                    if (found && DM.isEligibleEV(found)) { render(found); return; }
                    showMissing();
                });
        })
        .catch(function (err) {
            console.error('Failed to load car', err);
            showMissing();
        });
})();
