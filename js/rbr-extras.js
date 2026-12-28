/*
 * Simple Football extras: RUN PAD and ABILITIES card.
 * Built by Ahad Hashmani.
 *
 * RUN PAD
 * A left-hand pad that appears when YOU carry the ball on offense. It gives
 * the ball carrier a heading in any direction (up, down, left, right and the
 * diagonals, including backwards), the way a controller's left stick does.
 *  - Drag on the pad: he runs the way you drag. Lift: he keeps that heading.
 *  - Tap the pad (no drag): back to the normal straight auto-run.
 *  - Double-tap the pad: dive (the game's own dive).
 * The pad is read by the touch-stick mod (offense-touch) through
 * window.RBRPad.heading() and window.RBRPad.takeDive(). It also works when
 * DRAG TO RUN (OPTIONS > GAMEPLAY) is off. Offline only; online matches keep
 * their own controls.
 *
 * ABILITIES CARD
 * A small card at the top left with the ball carrier's name, overall rating
 * and ability bars (speed, strength, stamina, skill and, where the player has
 * them, catching and accuracy). It reads the same player record the game
 * shows on the player card and changes nothing in gameplay.
 *
 * Turn it off with ?pad=0 or localStorage.setItem('sf-runpad', 'off').
 */
(function (root) {
  "use strict";
  if (!root || !root.document || root.RBRPad) return;
  var doc = root.document;
  var params;
  try { params = new URLSearchParams(root.location.search); } catch (_) { params = { get: function () { return null; } }; }
  var saved = null;
  try { saved = root.localStorage.getItem("sf-runpad"); } catch (_) {}
  var on = params.get("pad") !== "0" && saved !== "off";
  var reduce = false;
  try { reduce = !!root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (_) {}

  var DEAD = 9;            // pixels of drag before a direction is taken
  var FLICK_MS = 160;      // shorter than this: a tap
  var TAP_PX = 12;         // moved less than this: a tap
  var DOUBLE_TAP_MS = 320;

  var heading = null;      // degrees (0 = right, 90 = up), or null = auto-run
  var press = null, lastTapUp = 0, divePending = false;
  var carrierKey = null, cardKey = "";

  // ------------------------------------------------------------ game state
  function now() { return Date.now(); }
  function ball() {
    try { var id = root.global && root.global.gmlmaster_ball; return id != null && id !== -4 ? root.GetWithArray(id)[0] : null; }
    catch (_) { return null; }
  }
  // The player you carry with, or null.
  function carrier() {
    try {
      if (!root.RBC27) return null;
      if (root.RBC27.online && root.RBC27.online()) return null;
      var disp = root.RBC27Display;
      if (disp && typeof disp.status === "function" && disp.status().mode !== "gameplay") return null;
      var c = root.RBC27.controller(), b = ball();
      if (!c || !b) return null;
      if (Number(c.gmlstate) !== 2 || Number(c.gmlkicking) !== 0 || c.rbLivePunt) return null;
      var s = Number(b.gmlstate);
      if ((s !== 5 && s !== 9) || b.gmlis_dead) return null;
      if (Number(c.gmlpossession) !== Number(c.gmlhuman_team)) return null;
      var h = b.gmlholder;
      if (h == null || h === -4) return null;
      var p = root.GetWithArray(h)[0];
      if (!p || !p.gmloffense || p.gmldead) return null;
      return p;
    } catch (_) { return null; }
  }
  function attrMap(p) {
    try {
      var m = p && p.gmlpmap;
      if (!m || m === -4) return null;
      var f = root.ds_map_find_value;
      if (typeof f !== "function") return null;
      function raw(k) {
        var v = f(m, k);
        return (v === undefined || v === null || v === -4) ? null : v;
      }
      return {
        str: function (k) { var v = raw(k); return typeof v === "string" && v ? v : null; },
        num: function (k) { var v = raw(k); if (v == null) return null; var n = Number(v); return isFinite(n) ? n : null; }
      };
    } catch (_) { return null; }
  }
  function norm10(v) { return v == null ? null : Math.max(0, Math.min(10, v > 10 ? v / 10 : v)); }

  // ------------------------------------------------------------------- DOM
  var css = doc.createElement("style");
  css.id = "sf-extras-style";
  css.textContent =
    "@media (orientation:portrait) and (max-width:900px){#sf-pad,#sf-card{display:none!important}}" +
    "#sf-pad,#sf-card{position:fixed;z-index:99986;pointer-events:none;font-family:'Courier New',ui-monospace,monospace;" +
    "color:#fff;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent;text-transform:uppercase;letter-spacing:.06em}" +
    "#sf-pad{left:max(10px,env(safe-area-inset-left));bottom:max(8px,env(safe-area-inset-bottom));" +
    "width:clamp(96px,34vmin,160px);aspect-ratio:1;pointer-events:auto;touch-action:none;display:none;" +
    "filter:drop-shadow(0 3px 8px rgba(0,0,0,.55))}" +
    "#sf-pad.sf-on{display:block}" +
    "#sf-pad .sf-ring{position:absolute;inset:0;border-radius:50%;border:2px solid rgba(232,200,106,.75);" +
    "background:radial-gradient(circle at 50% 42%,rgba(72,46,104,.78),rgba(22,14,36,.82) 70%);" +
    "box-shadow:inset 0 0 0 2px rgba(27,18,38,.8),0 0 0 1px rgba(27,18,38,.6);box-sizing:border-box}" +
    "#sf-pad.sf-live .sf-ring{border-color:#e8c86a;box-shadow:inset 0 0 0 2px rgba(27,18,38,.8),0 0 14px rgba(232,200,106,.55)}" +
    "#sf-pad .sf-arrow{position:absolute;color:rgba(232,200,106,.62);font-size:clamp(10px,3.2vmin,15px);line-height:1;" +
    "transform:translate(-50%,-50%);font-weight:700;text-shadow:0 1px 0 #1b1226}" +
    "#sf-pad .sf-arrow.sf-hit{color:#fff3c4;text-shadow:0 0 6px rgba(232,200,106,.95)}" +
    "#sf-pad .sf-knob{position:absolute;left:50%;top:50%;width:34%;height:34%;margin:-17% 0 0 -17%;border-radius:50%;" +
    "background:radial-gradient(circle at 40% 32%,#f6dc93,#b59b5f 58%,#6c5624);border:2px solid #1b1226;box-sizing:border-box;" +
    "transition:transform .07s linear;display:flex;align-items:center;justify-content:center;" +
    "font-size:clamp(6px,1.9vmin,9px);color:#1b1226;font-weight:700;letter-spacing:0}" +
    "@media (prefers-reduced-motion:no-preference){#sf-pad .sf-knob{transition:transform .09s ease-out}}" +
    "#sf-pad .sf-tag{position:absolute;left:50%;bottom:-2px;transform:translate(-50%,100%);white-space:nowrap;" +
    "font-size:clamp(7px,2vmin,10px);color:#e8c86a;text-shadow:0 1px 0 #1b1226,0 0 6px rgba(0,0,0,.8)}" +
    "#sf-card{left:max(10px,env(safe-area-inset-left));top:max(8px,env(safe-area-inset-top));min-width:clamp(136px,36vmin,178px);" +
    "max-width:52vmin;display:none;padding:6px 8px 7px;background:linear-gradient(160deg,rgba(57,39,81,.92),rgba(20,13,32,.92));" +
    "border:2px solid #b59b5f;border-radius:7px;box-shadow:0 3px 10px rgba(0,0,0,.5),inset 0 0 0 1px rgba(27,18,38,.9);" +
    "font-size:clamp(8px,2.1vmin,11px);line-height:1.25;box-sizing:border-box}" +
    "#sf-card.sf-on{display:block}" +
    "#sf-card .sf-head{display:flex;align-items:baseline;gap:6px;justify-content:space-between;margin-bottom:4px}" +
    "#sf-card .sf-name{color:#fff;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
    "#sf-card .sf-ovr{flex:none;background:#e8c86a;color:#1b1226;font-weight:700;padding:0 4px;border-radius:3px;letter-spacing:0}" +
    "#sf-card .sf-row{display:grid;grid-template-columns:3.2em 1fr;align-items:center;gap:5px;margin-top:2px}" +
    "#sf-card .sf-lab{color:#e8c86a}" +
    "#sf-card .sf-bar{display:block;height:clamp(5px,1.4vmin,7px);background:rgba(255,255,255,.12);border-radius:2px;overflow:hidden}" +
    "#sf-card .sf-bar i{display:block;height:100%;background:linear-gradient(90deg,#8a6c2f,#e8c86a 70%,#fff3c4);border-radius:2px}";
  if (on) doc.head.appendChild(css);

  // Pad: ring with 8 small arrow marks and a moving knob.
  var ARROWS = [
    ["\u25B2", 90], ["\u25B6", 0], ["\u25BC", 270], ["\u25C0", 180],
    ["\u25E4", 135], ["\u25E5", 45], ["\u25E3", 315], ["\u25E2", 225]
  ];
  var pad, knob, arrowEls = [];
  function buildPad() {
    pad = doc.createElement("div");
    pad.id = "sf-pad";
    pad.setAttribute("aria-hidden", "true");
    var ring = doc.createElement("div");
    ring.className = "sf-ring";
    pad.appendChild(ring);
    ARROWS.forEach(function (a) {
      var r = 42, rad = a[1] * Math.PI / 180;
      var el = doc.createElement("span");
      el.className = "sf-arrow";
      el.textContent = a[0];
      el.style.left = (50 + Math.cos(rad) * r) + "%";
      el.style.top = (50 - Math.sin(rad) * r) + "%";
      el.dataset.dir = String(a[1]);
      pad.appendChild(el);
      arrowEls.push(el);
    });
    knob = doc.createElement("div");
    knob.className = "sf-knob";
    knob.textContent = "AUTO";
    pad.appendChild(knob);
    var tag = doc.createElement("span");
    tag.className = "sf-tag";
    tag.textContent = "RUN PAD \u2022 DRAG TO STEER \u2022 TAP = AUTO \u2022 2\u00D7 = DIVE";
    pad.appendChild(tag);
    doc.body.appendChild(pad);

    pad.addEventListener("pointerdown", function (e) {
      if (!pad.classList.contains("sf-on")) return;
      e.preventDefault();
      try { pad.setPointerCapture(e.pointerId); } catch (_) {}
      if (e.pointerType === "mouse" && e.button !== 0) return;
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, t0: now(), moved: 0 };
      pad.classList.add("sf-live");
    }, { passive: false });
    pad.addEventListener("pointermove", function (e) {
      if (!press || e.pointerId !== press.id) return;
      e.preventDefault();
      var dx = e.clientX - press.x, dy = e.clientY - press.y, d = Math.hypot(dx, dy);
      press.moved = Math.max(press.moved, d);
      if (d >= DEAD) {
        // GameMaker direction: 0 = right, 90 = up (screen y is down).
        heading = typeof root.point_direction === "function" ? root.point_direction(0, 0, dx, dy)
          : ((Math.atan2(-dy, dx) * 180 / Math.PI) % 360 + 360) % 360;
        paint();
      }
    }, { passive: false });
    function lift(e) {
      if (!press || e.pointerId !== press.id) return;
      var p = press;
      press = null;
      pad.classList.remove("sf-live");
      var t = now(), quick = t - p.t0 < FLICK_MS;
      if (p.moved < TAP_PX) {
        if (quick && t - lastTapUp < DOUBLE_TAP_MS) { lastTapUp = 0; divePending = true; }
        else { lastTapUp = t; heading = null; }
      }
      paint();
    }
    pad.addEventListener("pointerup", lift);
    pad.addEventListener("pointercancel", lift);
  }

  // Abilities card.
  var card, cardName, cardOvr, cardBars;
  var BARS = [["SPD", "speed"], ["STR", "strength"], ["STA", "stamina"], ["SKL", "skill"], ["CTH", "catching"], ["ACC", "accuracy"]];
  function buildCard() {
    card = doc.createElement("div");
    card.id = "sf-card";
    card.setAttribute("aria-hidden", "true");
    card.innerHTML = '<div class="sf-head"><span class="sf-name"></span><span class="sf-ovr"></span></div><div class="sf-rows"></div>';
    cardName = card.querySelector(".sf-name");
    cardOvr = card.querySelector(".sf-ovr");
    cardBars = card.querySelector(".sf-rows");
    doc.body.appendChild(card);
  }

  function paint() {
    if (!pad) return;
    var h = heading;
    if (h == null) {
      knob.style.transform = "translate(0,0)";
      knob.textContent = "AUTO";
    } else {
      var rad = h * Math.PI / 180;
      var off = pad.clientWidth * 0.2;
      knob.style.transform = "translate(" + (Math.cos(rad) * off).toFixed(1) + "px," + (-Math.sin(rad) * off).toFixed(1) + "px)";
      knob.textContent = "";
    }
    for (var i = 0; i < arrowEls.length; i++) {
      var el = arrowEls[i], dir = Number(el.dataset.dir);
      var hit = false;
      if (h != null) {
        var diff = Math.abs(((h - dir + 540) % 360) - 180);
        hit = diff <= 22.5; // the nearest of 8 directions lights up
      }
      el.classList.toggle("sf-hit", hit);
    }
  }

  // Fill the abilities card when the carrier changes.
  function showCarrier(p) {
    if (!card) return;
    var at = attrMap(p);
    var key = p.id + ":" + (p.gmlpmap || "");
    if (at) {
      var first = at.str("fname"), last = at.str("lname");
      var name = [first, last].filter(Boolean).join(" ") || "BALL CARRIER";
      var ovr = at.num("rb_ea_ovr");
      var vals = BARS.map(function (b) { return [b[0], norm10(at.num(b[1]))]; }).filter(function (b) { return b[1] != null; });
      if (ovr == null && vals.length) {
        var four = BARS.slice(0, 4).map(function (b) { return norm10(at.num(b[1])); }).filter(function (v) { return v != null; });
        if (four.length) ovr = Math.round(four.reduce(function (a, b) { return a + b; }, 0) / four.length * 10);
      }
      key += "|" + name + "|" + ovr + "|" + vals.map(function (b) { return b[0] + Math.round(b[1] * 10); }).join(",");
      if (key !== cardKey) {
        cardKey = key;
        cardName.textContent = name;
        cardOvr.textContent = "OVR " + (ovr == null ? "--" : Math.round(ovr));
        cardOvr.style.display = ovr == null ? "none" : "";
        cardBars.innerHTML = vals.map(function (b) {
          return '<div class="sf-row"><span class="sf-lab">' + b[0] + '</span><span class="sf-bar"><i style="width:' + (b[1] * 10).toFixed(0) + '%"></i></span></div>';
        }).join("");
      }
    } else if (key !== cardKey) {
      cardKey = key;
      cardName.textContent = "BALL CARRIER";
      cardOvr.style.display = "none";
      cardBars.innerHTML = "";
    }
  }

  // Keep the pad above the bottom scoreboard banner, which sits over the field.
  function placePad() {
    var bottom = 8;
    try {
      var bug = doc.getElementById("rbc-scorebug");
      if (bug) {
        var r = bug.getBoundingClientRect();
        if (r.height > 0 && r.width > 0) {
          var over = root.innerHeight - r.top;
          if (over > bottom) bottom = Math.round(over + 6);
        }
      }
    } catch (_) {}
    pad.style.bottom = "max(" + bottom + "px, env(safe-area-inset-bottom))";
  }

  // ---------------------------------------------------------------- loop
  var frame = 0, lastShow = false;
  function tick() {
    if (!on) return;
    frame++;
    if (!pad && doc.body) { buildPad(); buildCard(); paint(); }
    if (!pad) return;
    if (frame % 2 === 1 && frame > 1) return; // check state every other frame
    var p = carrier();
    var showNow = !!p;
    if (showNow !== lastShow) {
      lastShow = showNow;
      pad.classList.toggle("sf-on", showNow);
      card.classList.toggle("sf-on", showNow);
      if (!showNow && press) { press = null; pad.classList.remove("sf-live"); }
      if (showNow) placePad();
    }
    if (showNow && frame % 30 === 0) placePad();
    if (p) {
      if (carrierKey !== p.id) { carrierKey = p.id; heading = null; press = null; lastTapUp = 0; paint(); }
      showCarrier(p);
    }
  }
  function loop() { try { tick(); } catch (err) { /* never break the game */ } root.requestAnimationFrame(loop); }
  if (on) root.requestAnimationFrame(loop);

  root.RBRPad = {
    enabled: on,
    heading: function () { return lastShow && heading != null ? heading : null; },
    takeDive: function () { var d = divePending; divePending = false; return d; },
    state: function () { return { on: lastShow, heading: heading, pressed: !!press, dive: divePending }; }
  };
})(typeof window !== "undefined" ? window : null);
