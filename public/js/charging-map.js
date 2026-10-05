// Mapbox map for the EV charging section.
//
// The map is a view over whatever the server already published: it never
// hard-codes a location and never calls a provider directly. If no Mapbox token
// is configured the map is simply not created and the station list still works.
(function () {
    'use strict';

    const container = document.getElementById('chargingMap');
    const note = document.getElementById('chargingMapNote');
    if (!container) return;

    // Pinned to a known release; overridable so it can be bumped without a code change.
    const GL_VERSION = '3.32.0';
    const FALLBACK_STYLE = 'mapbox://styles/mapbox/dark-v11';
    const RWANDA_BOUNDS = [
        [28.8, -2.9],
        [31.0, -1.0],
    ];

    let map = null;
    let mapboxgl = null;
    let markers = [];
    let config = null;
    let ready = false;
    let pending = [];

    function setNote(message) {
        if (!note) return;
        note.textContent = message || '';
        note.style.display = message ? '' : 'none';
    }

    function loadScript(src) {
        return new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = src;
            script.async = true;
            script.onload = resolve;
            script.onerror = () => reject(new Error(`failed to load ${src}`));
            document.head.appendChild(script);
        });
    }

    function loadStylesheet(href) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        document.head.appendChild(link);
    }

    function popupHtml(station) {
        const esc = (value) =>
            String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                '"': '&quot;',
                "'": '&#39;',
            })[ch]);

        const where = [station.city, station.country].filter(Boolean).map(esc).join(', ');
        const operator = station.operator ? esc(station.operator) : '';
        const power = (station.maxPowerKw ? `${station.maxPowerKw} kW` : 'Power not published');
        const plugs = (station.connectorTypes || []).join(', ') || 'Connectors not published';

        // Same rule as the cards: only a live status may be shown as availability.
        const availability = station.availabilityIsLive
            ? `<strong style="color:#2ecc71">${esc(station.availability)}</strong>`
            : '<span style="opacity:.75">Availability unavailable</span>';

        const directions = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
            `${station.latitude},${station.longitude}`
        )}`;

        return `
            <div style="font-family:inherit;min-width:190px">
                <strong style="font-size:15px">${esc(station.name || 'Charging station')}</strong>
                ${operator ? `<div style="opacity:.75;font-size:13px">${operator}</div>` : ''}
                ${where ? `<div style="opacity:.75;font-size:13px">${where}</div>` : ''}
                <div style="margin-top:8px;font-size:13px">${esc(plugs)} · ${esc(power)}</div>
                <div style="margin-top:6px;font-size:13px">${availability}</div>
                <a href="${esc(directions)}" target="_blank" rel="noopener"
                   style="display:inline-block;margin-top:10px;font-size:13px;font-weight:600">Directions →</a>
            </div>`;
    }

    function markerElement(station) {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'ch-map-pin' + (station.availabilityIsLive ? ' is-live' : '');
        el.setAttribute('aria-label', station.name || 'Charging station');
        return el;
    }

    function clearMarkers() {
        for (const marker of markers) marker.remove();
        markers = [];
    }

    function render(stations) {
        const mappable = (stations || []).filter(
            (station) => station.latitude != null && station.longitude != null
        );

        // Before Mapbox has loaded, hold the data and draw it as soon as it is ready.
        if (!ready) {
            pending = mappable;
            return;
        }

        clearMarkers();

        if (!mappable.length) {
            setNote('No mapped locations yet — station coordinates come from the connected data sources.');
            return;
        }

        const bounds = new mapboxgl.LngLatBounds();
        for (const station of mappable) {
            const marker = new mapboxgl.Marker({ element: markerElement(station), anchor: 'bottom' })
                .setLngLat([station.longitude, station.latitude])
                .setPopup(
                    new mapboxgl.Popup({ offset: 18, closeButton: false, maxWidth: '280px' }).setHTML(
                        popupHtml(station)
                    )
                )
                .addTo(map);
            markers.push(marker);
            bounds.extend([station.longitude, station.latitude]);
        }

        setNote(
            `${mappable.length} location${mappable.length === 1 ? '' : 's'} on the map`
        );

        if (mappable.length === 1) {
            map.flyTo({ center: [mappable[0].longitude, mappable[0].latitude], zoom: 14 });
        } else {
            map.fitBounds(bounds, { padding: 64, maxZoom: 15, duration: 0 });
        }
    }

    async function initMap(mapConfig) {
        config = mapConfig;
        loadStylesheet(
            `https://api.mapbox.com/mapbox-gl-js/v${GL_VERSION}/css/mapbox-gl.css`
        );
        await loadScript(
            `https://api.mapbox.com/mapbox-gl-js/v${GL_VERSION}/mapbox-gl.js`
        );

        // The script defines the global; keep it local rather than leaking it.
        mapboxgl = window.mapboxgl;
        if (!mapboxgl) throw new Error('Mapbox GL did not initialise');

        mapboxgl.accessToken = config.token;
        map = new mapboxgl.Map({
            container,
            style: config.style || FALLBACK_STYLE,
            center: config.center || [30.0619, -1.9441],
            zoom: config.zoom || 11,
            attributionControl: true,
        });
        map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), 'top-right');
        map.addControl(
            new mapboxgl.AttributionControl({ compact: true, customAttribution: 'DERRICK Motors' })
        );

        map.on('error', (event) => {
            // A missing/invalid token or style must not break the page.
            setNote('The map could not be loaded. The station list below is still up to date.');
            if (event && event.error) console.warn('[charging-map]', event.error.message);
        });

        map.on('load', () => {
            container.style.visibility = 'visible';
            ready = true;
            const queued = pending;
            pending = [];
            render(queued);
        });
    }

    async function init() {
        let meta;
        try {
            const res = await fetch('/api/charging/meta');
            if (!res.ok) return;
            meta = await res.json();
        } catch {
            return;
        }

        // No token configured: no map, no error, the list carries the section.
        if (!meta || !meta.map || !meta.map.token) {
            container.remove();
            return;
        }

        try {
            await initMap(meta.map);
        } catch {
            container.remove();
        }
    }

    // Reuse the station list already fetched for the cards so the map and the
    // filters can never disagree.
    document.addEventListener('charging:stations', (event) => {
        render(event.detail && event.detail.stations);
    });

    // The map only has something to show once the list has loaded.
    const listReady = new Promise((resolve) => {
        document.addEventListener('charging:stations', function once(event) {
            document.removeEventListener('charging:stations', once);
            resolve(event.detail && event.detail.stations);
        });
    });

    Promise.all([init(), listReady])
        .then(([, stations]) => render(stations))
        .catch(() => {
            /* the list is the source of truth; the map is optional */
        });
})();
