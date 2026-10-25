// Car agent chat widget — embed on any page with:
//   <div id="ca-root"></div>
// Configure: window.CAR_AGENT = { api: "https://your-host/api/chat", title, subtitle, business }
// Then: <script src="https://your-host/widget.js"></script>

(function () {
  var cfg = window.CAR_AGENT || {};
  var API = cfg.api || "/api/chat";
  var BIZ = cfg.business || "DERRICK Motors";
  var PHONE = cfg.phone || "+250 796 882 681";
  var WA = cfg.whatsapp || "https://wa.me/250796882681";
  var WA_TEXT = encodeURIComponent(
    "Hello " + BIZ + "! I found your website and I would like to ask about a car."
  );

  if (document.getElementById("ca-widget")) return;

  var root = document.getElementById("ca-root") || document.body;
  var container = document.createElement("div");
  container.id = "ca-widget";
  container.innerHTML =
    '<button id="ca-launcher" aria-label="Open chat" title="Chat with us">💬</button>' +
    '<div id="ca-box" class="ca-hidden" role="dialog" aria-label="Chat with ' + BIZ + '">' +
      '<div id="ca-header">' +
        '<div id="ca-avatar" aria-hidden="true">🚗</div>' +
        '<div id="ca-hmeta">' +
          '<div id="ca-title"></div>' +
          '<div id="ca-sub">Online — replies instantly</div>' +
        "</div>" +
        '<button id="ca-close" aria-label="Close chat">✕</button>' +
      "</div>" +
      '<div id="ca-messages" role="log" aria-live="polite"></div>' +
      '<div id="ca-chips"></div>' +
      '<div id="ca-input-row">' +
        '<input id="ca-input" type="text" autocomplete="off" aria-label="Message" placeholder="Ask about cars, prices, payment plans…" />' +
        '<button id="ca-send" aria-label="Send message">➤</button>' +
      "</div>" +
      '<div id="ca-foot">' +
        '<a id="ca-wa" href="' + WA + "?text=" + WA_TEXT + '" target="_blank" rel="noopener">WhatsApp</a>' +
        '<a id="ca-call" href="tel:' + PHONE.replace(/[^+\d]/g, "") + '">Call</a>' +
      "</div>" +
    "</div>";

  var style = document.createElement("link");
  style.rel = "stylesheet";
  style.href = cfg.css || "/widget.css";
  document.head.appendChild(style);
  root.appendChild(container);

  var $ = function (id) {
    return document.getElementById(id);
  };
  var box = $("ca-box");
  var launcher = $("ca-launcher");
  var closeBtn = $("ca-close");
  var msgs = $("ca-messages");
  var chipsRow = $("ca-chips");
  var input = $("ca-input");
  var sendBtn = $("ca-send");
  $("ca-title").textContent = cfg.title || BIZ + " Concierge";
  if (cfg.subtitle) $("ca-sub").textContent = cfg.subtitle;

  // The launcher floats in the bottom-right corner of the viewport. On the
  // homepage it can land on top of the hero payment cards, so hide it while
  // the card block reaches into that corner and show it again once it clears.
  var heroPay = null;
  var chatOpen = false;
  var payZone = null;
  var payZoneW = -1;
  var payZoneH = -1;

  function launcherZone() {
    if (!payZone || payZoneW !== window.innerWidth || payZoneH !== window.innerHeight) {
      // Zone geometry mirrors #ca-launcher in widget.css (size + offset).
      var cs = window.getComputedStyle(launcher);
      var w = parseFloat(cs.width) || 60;
      var h = parseFloat(cs.height) || 60;
      var r = parseFloat(cs.right) || 20;
      var b = parseFloat(cs.bottom) || 20;
      var left = window.innerWidth - r - w;
      var top = window.innerHeight - b - h;
      payZone = { left: left, top: top, right: left + w, bottom: top + h };
      payZoneW = window.innerWidth;
      payZoneH = window.innerHeight;
    }
    return payZone;
  }

  function syncLauncher() {
    if (chatOpen) return;
    if (!heroPay) {
      launcher.classList.remove("ca-hidden");
      return;
    }
    var z = launcherZone();
    var r = heroPay.getBoundingClientRect();
    var hits =
      r.right > z.left && r.left < z.right && r.bottom > z.top && r.top < z.bottom;
    if (hits) launcher.classList.add("ca-hidden");
    else launcher.classList.remove("ca-hidden");
  }

  function initPayGuard() {
    heroPay = document.querySelector(".hero-pay");
    if (!heroPay) return;
    window.addEventListener("scroll", syncLauncher, { passive: true });
    window.addEventListener("resize", syncLauncher);
    window.addEventListener("load", syncLauncher);
    syncLauncher();
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initPayGuard);
  } else {
    initPayGuard();
  }

  var history = [];
  var carFacts = {};
  var busy = false;

  function scrollDown() {
    msgs.scrollTop = msgs.scrollHeight;
  }

  function addMsg(text, who) {
    var d = document.createElement("div");
    d.className = "ca-msg " + (who === "user" ? "ca-user" : "ca-bot");
    d.textContent = text;
    msgs.appendChild(d);
    scrollDown();
    return d;
  }

  function addCarCard(car) {
    var d = document.createElement("div");
    d.className = "ca-msg ca-car";

    var photo = "";
    if (car.image) {
      photo = '<img class="ca-car-photo" alt="" loading="lazy" src="' + encodeURI(car.image) + '" />';
    }

    var specs = [car.year, car.fuel, car.transmission, car.category]
      .filter(Boolean)
      .join(" · ");

    var cta = '<a class="ca-car-cta" href="' + WA + "?text=" +
      encodeURIComponent("Hello " + BIZ + "! I am interested in the " + (car.name || "") + " (" + formatPrice(car.price) + " RWF).") +
      '" target="_blank" rel="noopener">Ask about this car</a>';

    d.innerHTML =
      photo +
      '<div class="ca-car-body">' +
        '<div class="ca-car-name">' + escapeHtml(car.name || "Car") + "</div>" +
        '<div class="ca-car-price">' + formatPrice(car.price) + " RWF</div>" +
        (specs ? '<div class="ca-car-specs">' + escapeHtml(specs) + "</div>" : "") +
        cta +
      "</div>";

    msgs.appendChild(d);
    scrollDown();
  }

  function addHint(text) {
    var d = document.createElement("div");
    d.className = "ca-msg ca-hint";
    d.textContent = text;
    msgs.appendChild(d);
    scrollDown();
  }

  function addTyping() {
    var d = document.createElement("div");
    d.className = "ca-typing";
    d.innerHTML = "<i></i><i></i><i></i>";
    msgs.appendChild(d);
    scrollDown();
    return d;
  }

  function addWaButton() {
    var a = document.createElement("a");
    a.className = "ca-wa-btn";
    a.href = WA + "?text=" + encodeURIComponent("Hello DERRICK Motors, I need help finding a car.");
    a.target = "_blank";
    a.rel = "noopener";
    a.innerHTML = "Chat on WhatsApp";
    msgs.appendChild(a);
    scrollDown();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function formatPrice(n) {
    var num = Number(n);
    if (!isFinite(num)) return String(n == null ? "" : n);
    return String(num).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  }

  // Show the card whenever the assistant's reply names one of our cars.
  function extractCarCards(text) {
    var out = [];
    var seen = [];
    Object.keys(carFacts).forEach(function (key) {
      var car = carFacts[key];
      if (seen.indexOf(car) !== -1) return;
      if (text.indexOf(key) !== -1) {
        seen.push(car);
        out.push(car);
      }
    });
    return out;
  }

  function setBusy(state) {
    busy = state;
    sendBtn.disabled = state;
    input.disabled = state;
  }

  function send(text) {
    var msg = String(text || "").trim();
    if (!msg || busy) return;
    addMsg(msg, "user");
    input.value = "";
    history.push({ role: "user", content: msg });
    setBusy(true);
    var typing = addTyping();

    fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: history }),
    })
      .then(function (r) {
        return r.json().then(function (j) {
          return { ok: r.ok, j: j };
        });
      })
      .then(function (res) {
        if (!res.ok) {
          var err = new Error((res.j && res.j.error) || "request failed");
          err.code = res.j && res.j.code;
          throw err;
        }
        var reply = String((res.j && res.j.reply) || "").trim();
        typing.remove();
        history.push({ role: "assistant", content: reply });
        addMsg(reply, "bot");
        extractCarCards(reply).forEach(addCarCard);
        chipsRow.classList.add("ca-hidden");
      })
      .catch(function (e) {
        typing.remove();
        if (e && (e.code === "assistant_busy" || e.code === "assistant_unavailable")) {
          // The assistant cannot answer (all models rate-limited, or no API key
          // on this deploy): give the visitor the phone number instead of a
          // dead chat box.
          addMsg(
            e.code === "assistant_unavailable"
              ? "Our assistant is not available right now. Message us on WhatsApp or call and a human will help straight away."
              : "Our assistant is busy right now, so replies are paused. Message us on WhatsApp or call and a human will help straight away.",
            "bot"
          );
          addWaButton();
          return;
        }
        addMsg(
          "Sorry, I am having trouble connecting right now. Please try again in a moment, or reach us on WhatsApp." +
            (cfg.debug ? " (" + e.message + ")" : ""),
          "bot"
        );
      })
      .then(function () {
        setBusy(false);
        input.focus();
      });
  }

  function addChips() {
    var opts = cfg.chips || [
      "Show me all cars",
      "Under 15M RWF",
      "SUV",
      "Payment plan?",
      "WhatsApp me",
    ];
    opts.forEach(function (c) {
      var b = document.createElement("button");
      b.className = "ca-chip";
      b.type = "button";
      b.textContent = c;
      b.addEventListener("click", function () {
        send(c);
      });
      chipsRow.appendChild(b);
    });
  }

  function openChat() {
    chatOpen = true;
    box.classList.remove("ca-hidden");
    launcher.classList.add("ca-hidden");
    if (!history.length) {
      addMsg(
        "Hello! I am the " + BIZ + " concierge. I can show you our cars and prices, work out your ideal monthly payments, or arrange a test drive. What are you looking for?",
        "bot"
      );
      addChips();
    }
    input.focus();
  }

  function closeChat() {
    chatOpen = false;
    box.classList.add("ca-hidden");
    syncLauncher();
  }

  launcher.addEventListener("click", openChat);
  closeBtn.addEventListener("click", closeChat);
  sendBtn.addEventListener("click", function () {
    send(input.value);
  });
  input.addEventListener("keydown", function (e) {
    if (e.key === "Enter") {
      e.preventDefault();
      send(input.value);
    }
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && !box.classList.contains("ca-hidden")) closeChat();
  });

  // Preload inventory so the assistant can render rich car cards.
  fetch(API.replace(/\/chat.*$/, "/cars"))
    .then(function (r) {
      return r.json();
    })
    .then(function (data) {
      var list = Array.isArray(data && data.cars) ? data.cars : [];
      list.forEach(function (c) {
        var info = {
          name: c.name || "",
          price: c.price,
          image: c.image,
          year: c.year,
          fuel: c.fuel,
          transmission: c.transmission,
          category: c.category,
        };
        if (c.name) carFacts[c.name] = info;
        carFacts[c.id] = info;
      });
    })
    .catch(function () {});
})();