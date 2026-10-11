// DERRICK Motors — contact / test drive page
(function () {
    'use strict';

    var DM = window.DM;
    var carInterest = document.getElementById('carInterest');
    var form = document.getElementById('contactForm');
    var note = document.getElementById('contactFinancingNote');
    var params = new URLSearchParams(window.location.search);

    var carParam = params.get('car');
    var financing = params.get('financing');
    var intent = params.get('intent');

    var FIN_LABELS = {
        cash: 'Cash',
        tungaTaxi: 'Tunga Taxi',
        tungaIyawe: 'Tunga Iyawe',
        withoutBank: 'Without Bank / Direct Installment'
    };

    if (intent === 'request') {
        var title = document.getElementById('contactFormTitle');
        if (title) title.textContent = 'Saba iyi modoka';
        var heading = document.getElementById('contactHeading');
        if (heading) heading.textContent = 'Saba iyi modoka';
        document.title = 'Saba iyi modoka — DERRICK Motors';
    }

    fetch('/api/cars')
        .then(function (res) { return res.json(); })
        .then(function (data) {
            var cars = (Array.isArray(data.cars) ? data.cars : []).filter(function (c) { return c.status !== 'sold' && DM.isEligibleEV(c); });
            carInterest.innerHTML = '<option value="">Hitamo imodoka</option>';
            cars.forEach(function (c) {
                var o = document.createElement('option');
                o.value = String(c.id);
                o.textContent = (c.name || 'Imodoka') + ' · ' + DM.fmtPrice(c.price) + ' RWF';
                carInterest.appendChild(o);
            });
            if (carParam) {
                var match = cars.find(function (c) {
                    return String(c.id) === String(carParam) || String(c.name || '').toLowerCase() === carParam.toLowerCase();
                });
                if (match) carInterest.value = String(match.id);
                else if (Array.prototype.some.call(carInterest.options, function (o) { return o.value === carParam; })) {
                    carInterest.value = carParam;
                }
            }
        })
        .catch(function () { /* the form still works without the list */ });

    if (financing && FIN_LABELS[financing] && note) {
        note.textContent = 'Nifuza ubufasha ku buryo bwo kwishyura: ' + FIN_LABELS[financing] + '.';
        note.style.display = '';
    }

    if (form) {
        form.addEventListener('submit', function (e) {
            e.preventDefault();
            var name = (document.getElementById('firstName').value + ' ' + document.getElementById('lastName').value).trim();
            var phone = document.getElementById('phone').value.trim();
            var opt = carInterest.options[carInterest.selectedIndex];
            var interest = opt && opt.value ? opt.text : 'Ikibazo rusange';
            if (financing && FIN_LABELS[financing]) interest += ' — ' + FIN_LABELS[financing];

            fetch('/api/leads', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: name, phone: phone, interest: interest })
            }).then(function (res) {
                if (!res.ok) throw new Error();
                DM.showToast('Murakoze! Turakuhamagara mu masaha 24. 🤝');
                form.reset();
                if (note) note.style.display = 'none';
            }).catch(function () {
                DM.showToast('Ongera ugerageze.');
            });
        });
    }
})();
