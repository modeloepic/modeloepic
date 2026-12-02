/* Epic v64 — Botón «Cancelar suscripción» en Mi cuenta.
 *
 * Orden de Fernando (2026-12-01): colocar en la parte de los
 * afiliados (Mi cuenta, ruta #/cuenta) un botón para quien quiera
 * cancelar su suscripción.
 *
 * El cobro vive en Whop, así que la cancelación real se hace ahí
 * (docs.whop.com: Perfil → Orders → elegir la suscripción →
 * «Cancel membership»; el acceso se conserva hasta el fin del
 * periodo ya pagado y llega un correo de confirmación). Este script:
 *   1. Lee la sesión del propio cliente y SUS suscripciones (la
 *      misma lectura con su token que hace payment-return.js).
 *   2. Si tiene suscripciones cancelables (active / trialing /
 *      past_due con periodo vigente), inyecta en Mi cuenta una
 *      tarjeta discreta (.cx-block) que las lista con su fecha de
 *      acceso y un botón «Cancelar suscripción».
 *   3. El botón abre una ventana (.cx-*) con los pasos exactos y el
 *      botón «Ir a Whop para cancelar» → https://whop.com/orders.
 *   4. Si una suscripción ya está en estado «canceling», la tarjeta
 *      lo dice («cancelación ya programada») sin botón para esa.
 * Sin sesión o sin suscripciones, no se muestra nada. Es aditivo:
 * no toca el bundle compilado; un observador recoloca la tarjeta si
 * React re-renderiza. Bilingüe vía localStorage["epic-lang"].
 */
(function () {
  "use strict";

  var SB_URL = "https://rhrkmcfbcdnwjjhtupqx.supabase.co";
  var ANON_KEY =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJocmttY2ZiY2Rud2pqaHR1cHF4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI0OTQyNjAsImV4cCI6MjEwODA3MDI2MH0.3oEIBUxPdOEj9swiIReTYNMkcepxCB8oiiIz_ks-ckA";
  var WHOP_ORDERS = "https://whop.com/orders";
  var BLOCK_ID = "cancel-subscription-block";
  var OVERLAY_ID = "cancel-subscription-overlay";
  var CHECK_MS = 2000;
  var FETCH_EVERY_MS = 60000;

  var SPORTS = {
    futbol: { es: "Fútbol", en: "Soccer" },
    ncaaf: { es: "NCAAF", en: "NCAAF" },
    nba: { es: "NBA", en: "NBA" },
    nhl: { es: "NHL", en: "NHL" },
    mlb: { es: "MLB", en: "MLB" },
    total: { es: "Acceso total", en: "Full access" },
  };
  var PLANS = {
    mensual: { es: "Mensual", en: "Monthly" },
    semanal: { es: "Semanal", en: "Weekly" },
  };
  var CANCELLABLE = { active: 1, trialing: 1, past_due: 1 };

  var TXT = {
    es: {
      title: "Cancelar suscripción",
      activeLabel: "Tus suscripciones activas:",
      accessUntil: "acceso hasta el",
      cancelingNote: "Cancelación ya programada:",
      accessEnds: "tu acceso termina el",
      modalTitle: "Cancelar tu suscripción",
      modalIntro:
        "El cobro de tu suscripción lo gestiona Whop, así que la cancelación se hace ahí. Toma menos de un minuto:",
      steps: [
        "Toca «Ir a Whop para cancelar» aquí abajo (se abre en otra pestaña).",
        "Inicia sesión en Whop con el mismo correo de tu cuenta Epic.",
        "Ve a tu perfil → «Orders» (Pedidos).",
        "Toca tu suscripción de Epic y elige «Cancel membership».",
      ],
      modalNote:
        "Conservas tu acceso hasta el fin del periodo ya pagado y no se te vuelve a cobrar. Whop te enviará un correo confirmando la cancelación. Si tienes dos deportes activos, cancela cada suscripción por separado.",
      goWhop: "Ir a Whop para cancelar",
      notNow: "Ahora no",
    },
    en: {
      title: "Cancel subscription",
      activeLabel: "Your active subscriptions:",
      accessUntil: "access until",
      cancelingNote: "Cancellation already scheduled:",
      accessEnds: "your access ends on",
      modalTitle: "Cancel your subscription",
      modalIntro:
        "Your subscription is billed through Whop, so the cancellation happens there. It takes less than a minute:",
      steps: [
        "Tap “Go to Whop to cancel” below (it opens in a new tab).",
        "Sign in to Whop with the same email as your Epic account.",
        "Go to your profile → “Orders”.",
        "Tap your Epic subscription and choose “Cancel membership”.",
      ],
      modalNote:
        "You keep your access until the end of the period you already paid for, and you won't be charged again. Whop will email you a cancellation confirmation. If you have two sports active, cancel each subscription separately.",
      goWhop: "Go to Whop to cancel",
      notNow: "Not now",
    },
  };

  function lang() {
    try {
      return window.localStorage.getItem("epic-lang") === "en" ? "en" : "es";
    } catch (e) {
      return "es";
    }
  }

  function onAccountRoute() {
    return (window.location.hash || "").indexOf("#/cuenta") === 0;
  }

  function readSession() {
    try {
      for (var i = 0; i < window.localStorage.length; i++) {
        var k = window.localStorage.key(i);
        if (!k || k.indexOf("sb-") !== 0 || k.indexOf("-auth-token") < 0) {
          continue;
        }
        var raw = window.localStorage.getItem(k);
        if (!raw) continue;
        var parsed = JSON.parse(raw);
        var sess = Array.isArray(parsed) ? parsed[0] : parsed;
        if (sess && sess.access_token && sess.user && sess.user.id) {
          return sess;
        }
      }
    } catch (e) {}
    return null;
  }

  /* Estado: última lectura de suscripciones del usuario en sesión. */
  var state = {
    userId: null,
    fetchedAt: 0,
    fetching: false,
    cancellable: [],
    canceling: [],
    signature: "",
  };

  function fmtDate(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    try {
      return d.toLocaleDateString(lang() === "en" ? "en-US" : "es", {
        day: "numeric",
        month: "long",
        year: "numeric",
      });
    } catch (e) {
      return d.toISOString().slice(0, 10);
    }
  }

  function subLine(row, mode) {
    var L = lang();
    var t = TXT[L];
    var sport = SPORTS[row.sport]
      ? SPORTS[row.sport][L]
      : String(row.sport || "");
    var plan = PLANS[row.plan] ? PLANS[row.plan][L] : "";
    var when = fmtDate(row.ends_at);
    var head = sport + (plan ? " · " + plan : "");
    if (mode === "canceling") {
      return head + (when ? " — " + t.accessEnds + " " + when : "");
    }
    return head + (when ? " — " + t.accessUntil + " " + when : "");
  }

  function fetchSubs(sess, done) {
    var url =
      SB_URL +
      "/rest/v1/subscriptions?user_id=eq." +
      encodeURIComponent(sess.user.id) +
      "&select=sport,plan,status,ends_at";
    fetch(url, {
      headers: {
        "apikey": ANON_KEY,
        Authorization: "Bearer " + sess.access_token,
      },
    })
      .then(function (r) {
        return r.ok ? r.json() : [];
      })
      .then(function (rows) {
        var now = Date.now();
        var cancellable = [];
        var canceling = [];
        (rows || []).forEach(function (row) {
          var ends = row.ends_at ? new Date(row.ends_at).getTime() : Infinity;
          if (!(ends > now)) return;
          if (CANCELLABLE[row.status]) cancellable.push(row);
          else if (row.status === "canceling") canceling.push(row);
        });
        done(cancellable, canceling);
      })
      .catch(function () {
        done(null, null);
      });
  }

  function refresh(force) {
    var sess = readSession();
    if (!sess) {
      state.userId = null;
      state.cancellable = [];
      state.canceling = [];
      state.signature = "";
      return;
    }
    if (state.userId !== sess.user.id) {
      state.userId = sess.user.id;
      state.fetchedAt = 0;
      state.cancellable = [];
      state.canceling = [];
      state.signature = "";
    }
    var stale = Date.now() - state.fetchedAt > FETCH_EVERY_MS;
    if (!force && !stale) return;
    if (state.fetching) return;
    state.fetching = true;
    fetchSubs(sess, function (cancellable, canceling) {
      state.fetching = false;
      if (!cancellable) return; /* error de red: conservar lo anterior */
      state.fetchedAt = Date.now();
      state.cancellable = cancellable;
      state.canceling = canceling;
      state.signature = JSON.stringify([cancellable, canceling]);
      render();
    });
  }

  /* Ancla en Mi cuenta: tras la tarjeta de código si existe; si no,
     tras el bloque de canje; si no, antes del botón de cerrar
     sesión; como último recurso, al final de <main>. */
  function findAnchor() {
    var cta = document.getElementById("promo-cta-block");
    if (cta && cta.parentElement) return { node: cta, after: true };
    var needles = [
      "¿Recibiste un código promocional?",
      "Received a promo code?",
      "Código guardado",
      "Saved code",
    ];
    var all = document.querySelectorAll("h2, h3, h4, p, div, span");
    for (var i = 0; i < all.length; i++) {
      var txt = (all[i].textContent || "").trim();
      for (var j = 0; j < needles.length; j++) {
        if (txt === needles[j] || txt.indexOf(needles[j]) === 0) {
          var node = all[i];
          for (var up = 0; up < 4 && node.parentElement; up++) {
            node = node.parentElement;
            if (node.querySelector && node.querySelector("input, button")) {
              return { node: node, after: true };
            }
          }
          if (all[i].parentElement) {
            return { node: all[i].parentElement, after: true };
          }
        }
      }
    }
    var btns = document.querySelectorAll("button, a");
    for (var b = 0; b < btns.length; b++) {
      var label = (btns[b].textContent || "").trim();
      if (
        label === "Cerrar sesión" ||
        label === "Sign out" ||
        label === "Log out"
      ) {
        return { node: btns[b], after: false };
      }
    }
    var main = document.querySelector("main");
    if (main) return { node: main, after: true };
    return null;
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function closeModal() {
    var ov = document.getElementById(OVERLAY_ID);
    if (ov && ov.parentElement) ov.parentElement.removeChild(ov);
  }

  function openModal() {
    closeModal();
    var t = TXT[lang()];
    var ov = el("div", "cx-overlay");
    ov.id = OVERLAY_ID;
    var box = el("div", "cx-box");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", t.modalTitle);

    var close = el("button", "cx-close", "✕");
    close.type = "button";
    close.setAttribute("aria-label", t.notNow);
    close.addEventListener("click", closeModal);
    box.appendChild(close);

    box.appendChild(el("p", "cx-title", t.modalTitle));
    box.appendChild(el("p", "cx-sub", t.modalIntro));

    var list = el("ol", "cx-steps");
    t.steps.forEach(function (s) {
      list.appendChild(el("li", null, s));
    });
    box.appendChild(list);

    if (state.cancellable.length) {
      var subs = el("div", "cx-subs");
      subs.appendChild(el("p", "cx-subs-label", t.activeLabel));
      state.cancellable.forEach(function (row) {
        subs.appendChild(el("p", "cx-sub-line", subLine(row, "active")));
      });
      box.appendChild(subs);
    }

    box.appendChild(el("p", "cx-note", t.modalNote));

    var go = el("button", "cx-go", t.goWhop);
    go.type = "button";
    go.addEventListener("click", function () {
      window.open(WHOP_ORDERS, "_blank", "noopener");
      closeModal();
    });
    box.appendChild(go);

    var later = el("button", "cx-later", t.notNow);
    later.type = "button";
    later.addEventListener("click", closeModal);
    box.appendChild(later);

    ov.appendChild(box);
    ov.addEventListener("click", function (e) {
      if (e.target === ov) closeModal();
    });
    document.body.appendChild(ov);
  }

  function buildBlock() {
    var t = TXT[lang()];
    var block = el("section", "cx-block");
    block.id = BLOCK_ID;
    block.setAttribute("data-cx-sig", state.signature + "|" + lang());
    block.appendChild(el("p", "cx-block-title", t.title));
    if (state.cancellable.length) {
      var list = el("div", "cx-list");
      state.cancellable.forEach(function (row) {
        list.appendChild(el("p", "cx-line", subLine(row, "active")));
      });
      block.appendChild(list);
      var btn = el("button", "cx-btn", t.title);
      btn.type = "button";
      btn.addEventListener("click", openModal);
      block.appendChild(btn);
    }
    state.canceling.forEach(function (row) {
      block.appendChild(
        el("p", "cx-canceling", t.cancelingNote + " " + subLine(row, "canceling"))
      );
    });
    return block;
  }

  function render() {
    var block = document.getElementById(BLOCK_ID);
    if (!onAccountRoute() || !state.userId) {
      if (block && block.parentElement) block.parentElement.removeChild(block);
      closeModal();
      return;
    }
    if (!state.cancellable.length && !state.canceling.length) {
      if (block && block.parentElement) block.parentElement.removeChild(block);
      return;
    }
    var sig = state.signature + "|" + lang();
    if (block && block.getAttribute("data-cx-sig") === sig) {
      /* Ya está y está bien colocada si sigue en el DOM. */
      return;
    }
    if (block && block.parentElement) block.parentElement.removeChild(block);
    var anchor = findAnchor();
    if (!anchor || !anchor.node || !anchor.node.parentElement) return;
    var fresh = buildBlock();
    if (anchor.after) {
      anchor.node.parentElement.insertBefore(fresh, anchor.node.nextSibling);
    } else {
      anchor.node.parentElement.insertBefore(fresh, anchor.node);
    }
  }

  function tick() {
    refresh(false);
    render();
  }

  window.addEventListener("hashchange", function () {
    setTimeout(function () {
      refresh(true);
      render();
    }, 150);
  });
  window.addEventListener("focus", function () {
    refresh(false);
  });
  setInterval(tick, CHECK_MS);
  tick();
})();
