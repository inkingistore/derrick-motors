/* ==========================================================================
   Full-screen vehicle image viewer
   Zoom (buttons, wheel, pinch), pan, swipe/keyboard navigation, thumbnails.
   Self-contained so the vehicle details page stays untouched.
   ========================================================================== */
(function () {
  'use strict';

  var MIN_SCALE = 1;
  var MAX_SCALE = 5;
  var SWIPE_PX = 55;
  var DOUBLE_TAP_MS = 320;
  var DRAG_THRESHOLD = 8;
  var FALLBACK_IMG = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%221200%22 height=%22750%22%3E%3Crect width=%221200%22 height=%22750%22 fill=%22%23141418%22/%3E%3Ctext x=%2250%25%22 y=%2250%25%22 fill=%22%239a9aa4%22 font-size=%2248%22 font-family=%22Arial,sans-serif%22 font-weight=%22bold%22 text-anchor=%22middle%22 dy=%22.3em%22%3ENta shusho%3C/text%3E%3C/svg%3E';

  var st = {
    built: false,
    open: false,
    car: null,
    images: [],
    index: 0,
    scale: 1,
    x: 0,
    y: 0,
    dragging: false,
    moved: false,
    startX: 0,
    startY: 0,
    baseX: 0,
    baseY: 0,
    pinch: null,
    lastTapAt: 0,
    prevOverflow: '',
    lastFocus: null
  };

  var pointers = new Map();
  var root, elTitle, elCount, elStage, elImg, elPrev, elNext, elThumbs, elZoomVal, elClose;

  /* ---------------- helpers ---------------- */

  function clampNum(v, min, max) {
    if (!isFinite(v)) return min;
    return Math.min(max, Math.max(min, v));
  }

  function wrapIndex(i) {
    var n = st.images.length;
    if (!n) return 0;
    return ((i % n) + n) % n;
  }

  // Ask resizable hosts for a bigger original. Every other URL is used exactly
  // as stored so local uploads and scraped images are never touched.
  function hiRes(url) {
    if (!url) return '';
    if (/images\.unsplash\.com/.test(url) && /[?&]w=/.test(url)) {
      return url.replace(/([?&])w=\d+/, '$1w=2000').replace(/([?&])q=\d+/, '$1q=85');
    }
    return url;
  }

  function loRes(url) {
    if (!url) return '';
    if (/images\.unsplash\.com/.test(url) && /[?&]w=/.test(url)) {
      return url.replace(/([?&])w=\d+/, '$1w=140').replace(/([?&])q=\d+/, '$1q=60');
    }
    return url;
  }

  function collectImages(car) {
    var out = [];
    if (car.image) out.push(car.image);
    if (Array.isArray(car.gallery)) {
      car.gallery.forEach(function (g) {
        if (g && out.indexOf(g) === -1) out.push(g);
      });
    }
    return out;
  }

  /* ---------------- markup ---------------- */

  function build() {
    if (st.built) return;

    root = document.createElement('div');
    root.className = 'vw';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Vehicle photo viewer');
    root.innerHTML = [
      '<div class="vw-top">',
      '<div class="vw-title"></div>',
      '<div class="vw-count" aria-live="polite"></div>',
      '<button class="vw-iconbtn vw-close" type="button" aria-label="Close viewer"><i class="fas fa-times"></i></button>',
      '</div>',
      '<div class="vw-stage">',
      '<img class="vw-img" alt="" decoding="async" draggable="false">',
      '<button class="vw-nav prev" type="button" aria-label="Previous photo"><i class="fas fa-chevron-left"></i></button>',
      '<button class="vw-nav next" type="button" aria-label="Next photo"><i class="fas fa-chevron-right"></i></button>',
      '</div>',
      '<div class="vw-bottom">',
      '<div class="vw-thumbs"></div>',
      '<div class="vw-tools">',
      '<button class="vw-iconbtn sm" type="button" data-act="zoom-out" aria-label="Zoom out"><i class="fas fa-minus"></i></button>',
      '<span class="vw-zoomval">100%</span>',
      '<button class="vw-iconbtn sm" type="button" data-act="zoom-in" aria-label="Zoom in"><i class="fas fa-plus"></i></button>',
      '<button class="vw-iconbtn sm" type="button" data-act="zoom-reset" aria-label="Reset zoom"><i class="fas fa-compress"></i></button>',
      '</div>',
      '<p class="vw-hint">Drag to pan · Scroll or pinch to zoom · Double-click to zoom · Arrow keys to browse · Esc to close</p>',
      '</div>'
    ].join('');

    document.body.appendChild(root);

    elTitle = root.querySelector('.vw-title');
    elCount = root.querySelector('.vw-count');
    elStage = root.querySelector('.vw-stage');
    elImg = root.querySelector('.vw-img');
    elPrev = root.querySelector('.vw-nav.prev');
    elNext = root.querySelector('.vw-nav.next');
    elThumbs = root.querySelector('.vw-thumbs');
    elZoomVal = root.querySelector('.vw-zoomval');
    elClose = root.querySelector('.vw-close');

    wire();
    st.built = true;
  }

  /* ---------------- control hardening ---------------- */

  // The nav/zoom/close controls live INSIDE .vw-stage, which is also the gesture
  // surface for pan and swipe. Without isolation, a tap on Next is seen by the
  // stage as a tap: two quick taps collapse into the double-tap zoom handler
  // instead of advancing two photos, and finger drift pans the photo while the
  // button is held. Controls therefore stop their pointer events from reaching
  // the stage, and their click is cancelled so no implicit form submit or other
  // default action can run.
  function hardenControl(el, onClick) {
    el.setAttribute('type', 'button');
    ['pointerdown', 'pointerup', 'mousedown', 'touchstart', 'touchend', 'dblclick'].forEach(function (type) {
      el.addEventListener(type, function (e) { e.stopPropagation(); });
    });
    el.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
  }

  function wire() {
    hardenControl(elClose, close);
    hardenControl(elPrev, function () { go(-1); });
    hardenControl(elNext, function () { go(1); });

    root.querySelectorAll('[data-act]').forEach(function (btn) {
      hardenControl(btn, function () {
        var act = btn.getAttribute('data-act');
        if (act === 'zoom-in') zoomBy(1.4, 0, 0);
        else if (act === 'zoom-out') zoomBy(1 / 1.4, 0, 0);
        else resetView();
      });
    });

    // Close when the empty backdrop is tapped, but never while inspecting.
    elStage.addEventListener('click', function (e) {
      if (e.target !== elStage) return;
      if (st.scale > MIN_SCALE + 0.001) return;
      close();
    });

    elStage.addEventListener('wheel', function (e) {
      if (!st.open) return;
      e.preventDefault();
      var p = pointFromEvent(e);
      zoomBy(e.deltaY < 0 ? 1.18 : 1 / 1.18, p.x, p.y);
    }, { passive: false });

    elStage.addEventListener('pointerdown', onPointerDown);
    elStage.addEventListener('pointermove', onPointerMove);
    elStage.addEventListener('pointerup', onPointerUp);
    elStage.addEventListener('pointercancel', onPointerUp);
    elStage.addEventListener('dblclick', function (e) {
      // A double-tap that started on a control is a double-click on that
      // control, never a zoom request.
      if (e.target && e.target.closest && e.target.closest('button, img')) return;
      e.preventDefault();
      toggleZoomAt(e);
    });

    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', function () {
      if (!st.open) return;
      clampPan();
      apply();
    });
  }

  /* ---------------- image + state ---------------- */

  function show(index, reset) {
    st.index = wrapIndex(index);
    var raw = st.images[st.index];

    elImg.onerror = function () {
      if (elImg.getAttribute('data-fallback') === '1') {
        elImg.src = FALLBACK_IMG;
        return;
      }
      elImg.setAttribute('data-fallback', '1');
      elImg.src = raw;
    };
    elImg.removeAttribute('data-fallback');
    elImg.src = hiRes(raw);
    elImg.alt = (st.car && st.car.name ? st.car.name : 'Vehicle') + ' photo ' + (st.index + 1);

    if (reset !== false) resetView();
    updateHud();
    syncThumbs();
    preload(st.index - 1);
    preload(st.index + 1);
  }

  function preload(index) {
    var src = st.images[wrapIndex(index)];
    if (!src) return;
    var im = new Image();
    im.src = hiRes(src);
  }

  // Navigation wraps in both directions: Next on the last photo returns to the
  // first and Previous on the first returns to the last. Every boundary therefore
  // has a real target, so a press can never fall through to a browser default.
  function go(delta) {
    if (st.images.length < 2) return;
    show(st.index + delta);
  }

  function renderThumbs() {
    elThumbs.innerHTML = '';
    if (st.images.length < 2) {
      elThumbs.hidden = true;
      return;
    }
    elThumbs.hidden = false;
    st.images.forEach(function (src, i) {
      var t = document.createElement('img');
      t.src = loRes(src);
      t.alt = 'Photo ' + (i + 1);
      t.loading = 'lazy';
      t.decoding = 'async';
      t.setAttribute('role', 'button');
      t.setAttribute('tabindex', '0');
      ['pointerdown', 'pointerup', 'mousedown', 'touchstart', 'dblclick'].forEach(function (type) {
        t.addEventListener(type, function (e) { e.stopPropagation(); });
      });
      t.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        show(i);
      });
      elThumbs.appendChild(t);
    });
  }

  function syncThumbs() {
    var kids = elThumbs.querySelectorAll('img');
    for (var i = 0; i < kids.length; i++) {
      var on = i === st.index;
      kids[i].classList.toggle('is-active', on);
      if (on && kids[i].scrollIntoView) {
        kids[i].scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
  }

  function updateHud() {
    elCount.textContent = (st.index + 1) + ' / ' + st.images.length;
    var multi = st.images.length > 1;
    elPrev.hidden = !multi;
    elNext.hidden = !multi;
  }

  function updateZoomVal() {
    elZoomVal.textContent = Math.round(st.scale * 100) + '%';
  }

  /* ---------------- zoom + pan ---------------- */

  function pointFromEvent(e) {
    var r = elStage.getBoundingClientRect();
    return {
      x: e.clientX - (r.left + r.width / 2),
      y: e.clientY - (r.top + r.height / 2)
    };
  }

  function zoomBy(factor, cx, cy) {
    zoomTo(st.scale * factor, cx, cy);
  }

  function zoomTo(next, cx, cy) {
    var target = clampNum(next, MIN_SCALE, MAX_SCALE);
    var k = target / (st.scale || 1);
    st.x = cx - (cx - st.x) * k;
    st.y = cy - (cy - st.y) * k;
    st.scale = target;
    if (st.scale <= MIN_SCALE + 0.0001) {
      st.scale = MIN_SCALE;
      st.x = 0;
      st.y = 0;
    }
    clampPan();
    apply();
  }

  function resetView() {
    st.scale = MIN_SCALE;
    st.x = 0;
    st.y = 0;
    apply();
  }

  function toggleZoomAt(e) {
    if (st.scale > MIN_SCALE + 0.001) {
      zoomTo(MIN_SCALE, 0, 0);
      return;
    }
    var p = pointFromEvent(e);
    zoomTo(2.4, p.x, p.y);
  }

  // Keep the scaled image covering the stage so it can never be dragged away.
  function clampPan() {
    if (st.scale <= MIN_SCALE) {
      st.x = 0;
      st.y = 0;
      return;
    }
    var w = elImg.offsetWidth * st.scale;
    var h = elImg.offsetHeight * st.scale;
    var maxX = Math.max(0, (w - elStage.clientWidth) / 2);
    var maxY = Math.max(0, (h - elStage.clientHeight) / 2);
    st.x = clampNum(st.x, -maxX, maxX);
    st.y = clampNum(st.y, -maxY, maxY);
  }

  function apply() {
    elImg.classList.toggle('is-dragging', st.dragging);
    elImg.style.transform =
      'translate3d(' + st.x.toFixed(2) + 'px,' + st.y.toFixed(2) + 'px,0) scale(' + st.scale.toFixed(3) + ')';
    elStage.classList.toggle('is-zoomed', st.scale > MIN_SCALE + 0.001);
    elStage.classList.toggle('is-dragging', st.dragging);
    updateZoomVal();
  }

  /* ---------------- gestures ---------------- */

  function pinchState() {
    var pts = Array.from(pointers.values());
    var a = pts[0];
    var b = pts[1];
    return {
      dist: Math.hypot(a.x - b.x, a.y - b.y),
      cx: (a.x + b.x) / 2,
      cy: (a.y + b.y) / 2
    };
  }

  function midpointInStage(a, b) {
    var r = elStage.getBoundingClientRect();
    return {
      x: (a.x + b.x) / 2 - (r.left + r.width / 2),
      y: (a.y + b.y) / 2 - (r.top + r.height / 2)
    };
  }

  function onPointerDown(e) {
    if (!st.open) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // Belt and braces: never start a pan/pinch from a control.
    if (e.target && e.target.closest && e.target.closest('button, img')) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { elStage.setPointerCapture(e.pointerId); } catch (_) { }

    if (pointers.size === 1) {
      st.moved = false;
      st.dragging = false;
      st.startX = e.clientX;
      st.startY = e.clientY;
      st.baseX = st.x;
      st.baseY = st.y;
    } else if (pointers.size === 2) {
      var p = pinchState();
      var mid = midpointInStage(pointers.values().next().value, Array.from(pointers.values())[1]);
      st.pinch = { dist: p.dist || 1, cx: mid.x, cy: mid.y, scale: st.scale, x: st.x, y: st.y };
    }
  }

  function onPointerMove(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size >= 2) {
      var pts = Array.from(pointers.values());
      var p = pinchState();
      var mid = midpointInStage(pts[0], pts[1]);
      st.scale = clampNum(st.pinch.scale * (p.dist / (st.pinch.dist || 1)), MIN_SCALE, MAX_SCALE);
      st.x = st.pinch.x + (mid.x - st.pinch.cx);
      st.y = st.pinch.y + (mid.y - st.pinch.cy);
      clampPan();
      apply();
      return;
    }

    var dx = e.clientX - st.startX;
    var dy = e.clientY - st.startY;
    if (!st.moved && Math.abs(dx) + Math.abs(dy) > DRAG_THRESHOLD) {
      st.moved = true;
      st.dragging = true;
      apply();
    }
    if (!st.moved) return;
    st.x = st.baseX + dx;
    st.y = st.baseY + dy;
    clampPan();
    apply();
  }

  function onPointerUp(e) {
    pointers.delete(e.pointerId);
    try { elStage.releasePointerCapture(e.pointerId); } catch (_) { }
    if (!st.open) return;

    if (pointers.size >= 2) {
      return;
    }

    if (pointers.size === 1) {
      // One finger lifted during a pinch: re-anchor so nothing jumps.
      var only = Array.from(pointers.values())[0];
      st.startX = only.x;
      st.startY = only.y;
      st.baseX = st.x;
      st.baseY = st.y;
      st.moved = false;
      st.pinch = null;
      st.dragging = false;
      apply();
      return;
    }

    st.pinch = null;
    st.dragging = false;

    var dx = e.clientX - st.startX;
    var dy = e.clientY - st.startY;

    if (st.scale <= MIN_SCALE + 0.001 && Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.4) {
      go(dx < 0 ? 1 : -1);
      return;
    }

    clampPan();
    apply();

    if (st.moved) return;

    var now = Date.now();
    if (now - st.lastTapAt < DOUBLE_TAP_MS) {
      st.lastTapAt = 0;
      toggleZoomAt(e);
    } else {
      st.lastTapAt = now;
    }
  }

  function onKeyDown(e) {
    if (!st.open) return;
    var handled = true;
    switch (e.key) {
      case 'Escape': close(); break;
      case 'ArrowRight': go(1); break;
      case 'ArrowLeft': go(-1); break;
      case 'Home': show(0); break;
      case 'End': show(st.images.length - 1); break;
      case '+': case '=': zoomBy(1.4, 0, 0); break;
      case '-': case '_': zoomBy(1 / 1.4, 0, 0); break;
      case '0': resetView(); break;
      default: handled = false;
    }
    if (handled) e.preventDefault();
  }

  /* ---------------- open / close ---------------- */

  function open(car, index) {
    if (!car) return;
    build();
    try {
      st.car = car;
      st.images = collectImages(car);
      if (!st.images.length) return;

      elTitle.textContent = car.name || 'Vehicle';
      renderThumbs();
      show(index || 0);

      st.lastFocus = document.activeElement;
      st.prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      // Pin overscroll for the whole document so pull-to-refresh and the
      // overscroll history gestures cannot fire while browsing photos.
      document.documentElement.classList.add('vw-scroll-lock');
      root.classList.add('vw-open');
      st.open = true;
      elClose.focus({ preventScroll: true });
    } catch (err) {
      // Never leave the visitor with a dead click: show the panel and report.
      console.error('viewer open failed:', err);
      st.images = [FALLBACK_IMG];
      show(0);
      elTitle.textContent = (car && car.name) || 'Vehicle';
      root.classList.add('vw-open');
      st.open = true;
    }
  }

  function close() {
    if (!st.open) return;
    st.open = false;
    root.classList.remove('vw-open');
    document.documentElement.classList.remove('vw-scroll-lock');
    document.body.style.overflow = st.prevOverflow || '';
    st.prevOverflow = '';
    pointers.clear();
    st.pinch = null;
    resetView();
    if (st.lastFocus && st.lastFocus.focus) {
      try { st.lastFocus.focus({ preventScroll: true }); } catch (_) { }
    }
  }

  window.VehicleViewer = {
    open: open,
    close: close,
    isOpen: function () { return st.open; }
  };
})();