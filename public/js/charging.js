// EV charging listings for DERRICK Motors.
//
// Every station shown here comes from the server (/api/charging). Nothing is
// hard-coded, no provider endpoint is called from the browser, and the
// availability wording is exactly what the server decided: when a provider has
// no live status we say so rather than guessing.
(function () {
    'use strict';

    const grid = document.getElementById('chargingGrid');
    const emptyState = document.getElementById('chargingEmpty');
    const coverageNote = document.getElementById('chargingCoverage');
    const form = document.getElementById('chargingFilters');
    if (!grid) return;

    const cityInput = document.getElementById('chargingCity');
    const connectorSel = document.getElementById('chargingConnector');
    const powerSel = document.getElementById('chargingPower');
    const minPowerSel = document.getElementById('chargingMinPower');

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;',
        })[ch]);
    }

    const CONNECTOR_LABEL = {
        CCS2: 'CCS2',
        CCS1: 'CCS1',
        TYPE2: 'Type 2',
        TYPE1: 'Type 1',
        CHADEMO: 'CHAdeMO',
        GB_T_DC: 'GB/T DC',
        GB_T_AC: 'GB/T AC',
        NACS: 'NACS',
        UNKNOWN: 'Unlisted connector',
    };

    function connectorLabel(type) {
        return CONNECTOR_LABEL[type] || String(type || 'Connector');
    }

    function directionsUrl(station) {
        if (station.latitude == null || station.longitude == null) return null;
        const q = [station.latitude, station.longitude].join(',');
        return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
    }

    function availabilityHtml(station) {
        // Only a genuinely live status may be presented as availability.
        if (!station.availabilityIsLive) {
            return '<span class="ch-status ch-status-unknown">Availability unavailable</span>';
        }
        const status = escapeHtml(station.availability || '');
        const when = station.lastSyncedAt
            ? `<span class="ch-status-when">as of ${escapeHtml(String(station.lastSyncedAt).slice(0, 16).replace('T', ' '))}</span>`
            : '';
        return `<span class="ch-status ch-status-live">${status}</span>${when}`;
    }

    function connectorsHtml(station) {
        const seen = new Map();
        for (const connector of station.connectors || []) {
            const key = `${connector.type}|${connector.powerType}|${connector.maxPowerKw}`;
            const existing = seen.get(key);
            if (existing) existing.quantity += Number(connector.quantity) || 1;
            else {
                seen.set(key, {
                    type: connector.type,
                    powerType: connector.powerType,
                    maxPowerKw: connector.maxPowerKw,
                    quantity: Number(connector.quantity) || 1,
                });
            }
        }

        const parts = [];
        for (const connector of seen.values()) {
            const power = connector.maxPowerKw ? ` · ${connector.maxPowerKw} kW` : '';
            const kind = connector.powerType === 'DC' ? 'DC' : connector.powerType === 'AC' ? 'AC' : '';
            const qty = connector.quantity > 1 ? ` ×${connector.quantity}` : '';
            parts.push(
                `<span class="car-spec"><i class="fas fa-bolt"></i> ${escapeHtml(
                    connectorLabel(connector.type)
                )}${kind ? ' ' + kind : ''}${escapeHtml(power)}${escapeHtml(qty)}</span>`
            );
        }
        return parts.join('') || '<span class="car-spec">Connector details not published</span>';
    }

    function cardHtml(station) {
        const where = [station.city, station.country].filter(Boolean).map(escapeHtml).join(', ');
        const operator = station.operator
            ? `<div class="ch-operator">${escapeHtml(station.operator)}</div>`
            : '';
        const address = station.address ? `<div class="ch-address">${escapeHtml(station.address)}</div>` : '';
        const maps = directionsUrl(station);
        const mapsLink = maps
            ? `<a class="ch-link" href="${escapeHtml(maps)}" target="_blank" rel="noopener">Directions <i class="fas fa-arrow-up-right-from-square"></i></a>`
            : '';
        const source = station.source
            ? `<div class="ch-source">Source: ${escapeHtml(station.source)}${
                  station.sourceUrl
                      ? ` · <a href="${escapeHtml(station.sourceUrl)}" target="_blank" rel="noopener">reference</a>`
                      : ''
              }</div>`
            : '';

        return `
        <article class="car-card ch-card">
            <div class="car-card-img ch-img">
                <i class="fas fa-bolt ch-icon" aria-hidden="true"></i>
            </div>
            <div class="car-body">
                <h3 class="car-name">${escapeHtml(station.name || 'Charging station')}</h3>
                ${operator}
                ${address}
                <div class="ch-meta">${where}</div>
                <div class="car-specs">${connectorsHtml(station)}</div>
                <div class="ch-availability">${availabilityHtml(station)}</div>
                ${source}
                <div class="ch-actions">${mapsLink}</div>
            </div>
        </article>`;
    }

    function showError(message) {
        grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;text-align:center;padding:32px;color:var(--muted)">
            <i class="fas fa-triangle-exclamation" style="font-size:24px;margin-bottom:10px;display:block"></i>
            ${escapeHtml(message)}
        </div>`;
        emptyState.style.display = 'none';
    }

    function currentQuery() {
        const params = new URLSearchParams();
        const city = cityInput && cityInput.value.trim();
        if (city) params.set('city', city);
        if (connectorSel && connectorSel.value) params.set('connector_type', connectorSel.value);
        if (powerSel && powerSel.value) params.set('power_type', powerSel.value);
        if (minPowerSel && minPowerSel.value) params.set('min_power_kw', minPowerSel.value);
        return params.toString();
    }

    let connectedNames = [];
    let baseCoverageNote = '';

    /** Publishes the current result so the map and the list never disagree. */
    function announce(stations) {
        document.dispatchEvent(
            new CustomEvent('charging:stations', { detail: { stations: stations || [] } })
        );
    }

    function renderCoverage() {
        if (!coverageNote) return;
        const note = baseCoverageNote || '';
        coverageNote.textContent = connectedNames.length
            ? `${note} Currently connected: ${connectedNames.join(', ')}.`
            : note;
    }

    async function loadStations() {
        const query = currentQuery();
        let payload;
        try {
            const res = await fetch(`/api/charging/stations${query ? `?${query}` : ''}`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            payload = await res.json();
        } catch (err) {
            // Never render "no stations" when the truth is "we could not load them".
            showError('Charging data could not be loaded right now. Please try again shortly.');
            return;
        }

        const stations = payload.stations || [];
        if (payload.coverageNote) baseCoverageNote = payload.coverageNote;
        renderCoverage();
        announce(stations);

        if (!stations.length) {
            grid.innerHTML = '';
            emptyState.style.display = '';
            return;
        }

        emptyState.style.display = 'none';
        grid.innerHTML = stations.map(cardHtml).join('');
    }

    async function loadMeta() {
        try {
            const res = await fetch('/api/charging/meta');
            if (!res.ok) return;
            const meta = await res.json();
            if (meta.coverageNote) baseCoverageNote = meta.coverageNote;
            connectedNames = (meta.providers && meta.providers.names) || [];
            renderCoverage();
        } catch {
            /* the coverage line is optional; the station list is what matters */
        }
    }

    let requested = false;
    function loadOnce() {
        if (requested) return;
        requested = true;
        loadMeta();
        loadStations();
    }

    if (form) {
        form.addEventListener('submit', (event) => {
            event.preventDefault();
            loadStations();
        });
        for (const control of [connectorSel, powerSel, minPowerSel]) {
            control?.addEventListener('change', loadStations);
        }
    }

    // Load on DOM ready rather than from a scroll/visibility observer: the
    // payload is small and observers silently never fire in some embedded and
    // background-tab contexts, which would leave the section permanently empty.
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', loadOnce, { once: true });
    } else {
        loadOnce();
    }
})();
