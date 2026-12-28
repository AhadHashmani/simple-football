/*
 * Simple Football - visual effects (RBR VFX).
 * Built by Ahad Hashmani.
 *
 * Two layers sit over the game and under the HTML menus:
 *   1. Effekseer WebGL layer (fx/effekseer.min.js + fx/effekseer.wasm):
 *      golden firework bursts and star sparkles on a score.
 *   2. A small 2D canvas layer: gold shock rings, a soft glow and confetti.
 *
 * The game's own scoreboard (RBC27 "match.step" modifier) tells us when a
 * team scores. This file never changes gameplay.
 *
 * Turn it off with ?fx=0 or localStorage.setItem('rbr-fx', 'off').
 * Add ?fx=demo to the URL to preview the touchdown show after load.
 */
(function (root) {
  "use strict";
  if (!root || root.RBRVFX) return;
  var doc = root.document;
  var ID = "reloaded-vfx";
  var params;
  try { params = new URLSearchParams(root.location.search); } catch (_) { params = { get: function () { return null; } }; }
  var reduce = false;
  try { reduce = !!root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (_) {}
  var saved = null;
  try { saved = root.localStorage.getItem("rbr-fx"); } catch (_) {}
  // Respect the phone's reduced-motion and data-saver settings.
  var slowData = false;
  try { slowData = !!(root.navigator.connection && root.navigator.connection.saveData); } catch (_) {}
  var enabled = params.get("fx") !== "0" && saved !== "off" &&
    !(saved === null && (reduce || slowData));

  // Effect sizes, in Effekseer units. The camera sits 60 units back with a
  // 30 degree field of view, so the visible half-height at z=0 is ~16 units.
  var FOV = 30, DIST = 60, NEAR = 1, FAR = 1000;
  var SCALE = {
    fireworks: 2.4,
    sparks: 5.0,
    goalSparks: 2.8
  };

  var canvas = null, gl = null, ctx = null, aspect = 16 / 9, booting = null, readyResolve;
  var effects = {}, handles = [], running = false, lastTime = 0;
  var ready = new Promise(function (res) { readyResolve = res; });

  function log() {
    try { console.log.apply(console, ["[RBR VFX]"].concat([].slice.call(arguments))); } catch (_) {}
  }

  function ensureStyle() {
    if (doc.getElementById("rbr-fx-style")) return;
    var style = doc.createElement("style");
    style.id = "rbr-fx-style";
    // Do not draw over the "turn your phone sideways" cover.
    style.textContent = "@media (orientation:portrait) and (max-width:900px){#rbr-fx,#rbr-fx2d{display:none!important}}";
    doc.head.appendChild(style);
  }

  // ======================================================== Effekseer layer
  function ensureCanvas() {
    if (canvas) return;
    ensureStyle();
    canvas = doc.createElement("canvas");
    canvas.id = "rbr-fx";
    canvas.setAttribute("aria-hidden", "true");
    // Above the game canvas (auto), below every HTML menu screen (99990+).
    // The canvas is opaque black and uses CSS screen blending, so black adds
    // nothing and bright particles glow over the game. This keeps additive
    // effects clean on a transparent page (no dark boxes around particles).
    canvas.style.cssText = "position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none;" +
      "z-index:99989;background:#000;mix-blend-mode:screen;";
    doc.body.appendChild(canvas);
    canvas.addEventListener("webglcontextlost", function (e) {
      e.preventDefault();
      stopLoop();
      handles = [];
    }, false);
  }

  function sizeCanvas() {
    var w = Math.max(1, root.innerWidth || 1280);
    var h = Math.max(1, root.innerHeight || 720);
    var ratio = w / h;
    if (!isFinite(ratio) || ratio <= 0) ratio = 16 / 9;
    // A fixed 540-pixel-tall backing store is sharp enough for particles and
    // cheap on phones. Effekseer keeps this size; CSS stretches it if needed.
    var bh = 540, bw = Math.max(2, Math.min(1920, Math.round(bh * ratio)));
    canvas.width = bw;
    canvas.height = bh;
    aspect = bw / bh;
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = doc.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error("Could not load " + src)); };
      doc.head.appendChild(s);
    });
  }

  function loadEffect(name, url) {
    return new Promise(function (resolve) {
      effects[name] = ctx.loadEffect(url, 1.0,
        function () { resolve(true); },
        function (msg, path) { log("effect failed:", name, msg, path); resolve(false); });
    });
  }

  function boot() {
    if (booting) return booting;
    booting = new Promise(function (resolve) {
      if (!enabled) return resolve(false);
      try {
        ensureCanvas();
        if (!root.CSS || !root.CSS.supports || !root.CSS.supports("mix-blend-mode", "screen")) {
          log("This browser cannot blend the effects layer; effects are off.");
          return resolve(false);
        }
        var attrs = {
          alpha: false, depth: true, stencil: false, antialias: false,
          premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: "low-power"
        };
        gl = canvas.getContext("webgl", attrs) || canvas.getContext("experimental-webgl", attrs);
        if (!gl) { log("WebGL is not available."); return resolve(false); }
        sizeCanvas();
        loadScript("fx/effekseer.min.js").then(function () {
          return new Promise(function (res, rej) {
            root.effekseer.initRuntime("fx/effekseer.wasm", res, function () { rej(new Error("Effekseer runtime failed.")); });
          });
        }).then(function () {
          if (!enabled) return false;
          ctx = root.effekseer.createContext();
          ctx.init(gl, { instanceMaxCount: 96, squareMaxCount: 4000 });
          // We own this WebGL context, so Effekseer does not need to restore
          // OpenGL state after every draw.
          ctx.setRestorationOfStatesFlag(false);
          var base = "fx/effects/";
          return Promise.all([
            loadEffect("fireworks", base + "00_Basic/Simple_Turbulence_Fireworks.efkefc"),
            loadEffect("sparks", base + "celebration/iwai-ume.efkefc")
          ]).then(function () { return true; });
        }).then(function (ok) {
          if (ok) log("Effekseer effects ready.");
          resolve(!!ok);
        }).catch(function (err) {
          log("Effekseer off:", err && err.message || err);
          resolve(false);
        });
      } catch (err) {
        log("Effekseer off:", err && err.message || err);
        resolve(false);
      }
    }).then(function (ok) {
      readyResolve(!!ok);
      if (ok && params.get("fx") === "demo") demo();
      return ok;
    });
    return booting;
  }

  function clear() {
    if (!gl) return;
    try {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.depthMask(true);
      gl.colorMask(true, true, true, true);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    } catch (_) {}
  }

  function frame(t) {
    if (!running || !ctx) return;
    if (doc.hidden) { stopLoop(); clear(); return; }
    var dt = lastTime ? Math.min(2.5, (t - lastTime) / (1000 / 60)) : 1;
    lastTime = t;
    clear();
    ctx.update(dt);
    ctx.setProjectionPerspective(FOV, aspect, NEAR, FAR);
    ctx.setCameraLookAt(0, 0, DIST, 0, 0, 0, 0, 1, 0);
    ctx.draw();
    handles = handles.filter(function (h) { return h.exists; });
    if (handles.length) root.requestAnimationFrame(frame);
    else { running = false; clear(); }
  }

  function ensureLoop() {
    if (running) return;
    running = true;
    lastTime = 0;
    root.requestAnimationFrame(frame);
  }

  function stopLoop() {
    running = false;
    lastTime = 0;
  }

  function world(nx, ny) {
    var halfH = Math.tan(FOV * Math.PI / 360) * DIST;
    return { x: nx * halfH * aspect, y: ny * halfH };
  }

  // nx, ny are screen coordinates from -1 to 1 (center is 0,0; +y is up).
  function spawn(name, nx, ny, opts) {
    if (!enabled || !ctx) return null;
    var fx = effects[name];
    if (!fx) return null;
    opts = opts || {};
    var p = world(nx, ny);
    var h = ctx.play(fx, p.x, p.y, opts.z || 0);
    if (!h) return null;
    var s = opts.scale;
    if (s != null) h.setScale(s, s, s);
    if (opts.speed != null) h.setSpeed(opts.speed);
    if (opts.seed != null) h.setRandomSeed(opts.seed);
    handles.push(h);
    ensureLoop();
    return h;
  }

  function later(delay, fn) {
    root.setTimeout(function () { if (enabled) fn(); }, delay);
  }

  // ============================================================ 2D layer
  var c2 = null, g2 = null, W = 0, H = 0, dpr = 1;
  var parts = [], rings = [], flash = null, running2 = false, last2 = 0;
  var GOLD = "255,210,90", CREAM = "255,246,214";
  var CONFETTI = ["#ffd24a", "#fff3c4", "#ffb347", "#b388ff", "#ffffff", "#7c4dff", "#ff8a5c"];

  function unit() { return Math.max(0.65, Math.min(1.45, (H || 720) / 720)); }

  function ensure2D() {
    if (c2) return true;
    if (!doc.body) return false;
    ensureStyle();
    c2 = doc.createElement("canvas");
    c2.id = "rbr-fx2d";
    c2.setAttribute("aria-hidden", "true");
    c2.style.cssText = "position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:99988;";
    doc.body.appendChild(c2);
    g2 = c2.getContext("2d");
    if (!g2) { c2.remove(); c2 = null; return false; }
    resize2D();
    return true;
  }

  function resize2D() {
    if (!c2 || !g2) return;
    W = Math.max(1, root.innerWidth || 1280);
    H = Math.max(1, root.innerHeight || 720);
    dpr = Math.min(2, root.devicePixelRatio || 1);
    var bw = Math.round(W * dpr), bh = Math.round(H * dpr);
    if (c2.width !== bw || c2.height !== bh) { c2.width = bw; c2.height = bh; }
    g2.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function clear2() {
    if (g2) { try { g2.clearRect(0, 0, W, H); } catch (_) {} }
  }

  function confetti(n) {
    if (!ensure2D()) return;
    var u = unit();
    for (var i = 0; i < n; i++) {
      parts.push({
        kind: 1,
        x: Math.random() * W,
        y: -30 * u - Math.random() * H * 0.45,
        vx: (Math.random() - 0.5) * 110 * u,
        vy: (130 + Math.random() * 170) * u,
        w: (5 + Math.random() * 5) * u,
        h: (8 + Math.random() * 7) * u,
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 11,
        color: CONFETTI[(Math.random() * CONFETTI.length) | 0],
        phase: Math.random() * Math.PI * 2,
        sway: (24 + Math.random() * 54) * u,
        life: 0, ttl: 3.0 + Math.random() * 1.6
      });
    }
    ensure2DLoop();
  }

  function sparks(n, cx, cy, power) {
    if (!ensure2D()) return;
    var u = unit();
    power = power || 1;
    for (var i = 0; i < n; i++) {
      var a = -Math.PI / 2 + (Math.random() - 0.5) * 2.5;
      var sp = (150 + Math.random() * 430) * power * u;
      parts.push({
        kind: 2, x: cx, y: cy,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        r: (1.5 + Math.random() * 2.7) * u,
        color: Math.random() < 0.35 ? CREAM : GOLD,
        life: 0, ttl: 0.55 + Math.random() * 0.85
      });
    }
    ensure2DLoop();
  }

  function ring(delay, maxR, width) {
    if (!ensure2D()) return;
    rings.push({
      delay: delay || 0, t: 0, ttl: 0.85,
      maxR: maxR * H, width: (width || 5) * unit()
    });
    ensure2DLoop();
  }

  function ensure2DLoop() {
    if (running2) return;
    running2 = true;
    last2 = 0;
    root.requestAnimationFrame(frame2);
  }

  function frame2(t) {
    if (!running2 || !g2) return;
    if (doc.hidden) { running2 = false; clear2(); return; }
    var dt = last2 ? Math.min(0.05, (t - last2) / 1000) : 0.016;
    last2 = t;
    // The CSS size can change without a resize event (for example when the
    // phone hides its address bar). Re-read it cheaply.
    if (root.innerWidth !== W || root.innerHeight !== H) resize2D();
    g2.clearRect(0, 0, W, H);
    if (flash) {
      flash.t += dt;
      drawFlash();
      if (flash.t >= flash.ttl) flash = null;
    }
    drawRings(dt);
    drawParts(dt);
    if (flash || rings.length || parts.length) root.requestAnimationFrame(frame2);
    else running2 = false;
  }

  function drawFlash() {
    var p = Math.min(1, flash.t / flash.ttl);
    var alpha = Math.sin(Math.PI * p) * flash.strength;
    if (alpha <= 0.004) return;
    var cx = W * 0.5, cy = H * 0.44, rad = H * 0.62;
    var grad = g2.createRadialGradient(cx, cy, 0, cx, cy, rad);
    grad.addColorStop(0, "rgba(" + CREAM + "," + alpha + ")");
    grad.addColorStop(0.45, "rgba(" + GOLD + "," + (alpha * 0.45) + ")");
    grad.addColorStop(1, "rgba(" + GOLD + ",0)");
    g2.save();
    g2.globalCompositeOperation = "lighter";
    g2.fillStyle = grad;
    g2.fillRect(0, 0, W, H);
    g2.restore();
  }

  function easeOut(p) { return 1 - Math.pow(1 - p, 3); }

  function drawRings(dt) {
    if (!rings.length) return;
    g2.save();
    g2.globalCompositeOperation = "lighter";
    for (var i = rings.length - 1; i >= 0; i--) {
      var r = rings[i];
      if (r.delay > 0) { r.delay -= dt; continue; }
      r.t += dt;
      var p = Math.min(1, r.t / r.ttl);
      if (p >= 1) { rings.splice(i, 1); continue; }
      var radius = easeOut(p) * r.maxR;
      var alpha = Math.pow(1 - p, 1.4) * 0.95;
      g2.lineWidth = Math.max(1, r.width * (1 - p * 0.65));
      g2.strokeStyle = "rgba(" + GOLD + "," + alpha + ")";
      g2.beginPath();
      g2.arc(W * 0.5, H * 0.45, radius, 0, Math.PI * 2);
      g2.stroke();
      g2.lineWidth = Math.max(1, r.width * 0.28 * (1 - p));
      g2.strokeStyle = "rgba(" + CREAM + "," + (alpha * 0.8) + ")";
      g2.beginPath();
      g2.arc(W * 0.5, H * 0.45, radius, 0, Math.PI * 2);
      g2.stroke();
    }
    g2.restore();
  }

  function drawParts(dt) {
    if (!parts.length) return;
    var u = unit();
    g2.save();
    // Sparks glow with additive blending; confetti uses normal paper colours.
    for (var i = parts.length - 1; i >= 0; i--) {
      var p = parts[i];
      p.life += dt;
      if (p.life >= p.ttl) { parts.splice(i, 1); continue; }
      if (p.kind === 1) {
        // Confetti paper: falls, sways and tumbles.
        p.vy = Math.min(360 * u, p.vy + 260 * u * dt);
        p.vx *= (1 - 0.6 * dt);
        p.x += (p.vx + Math.sin(p.phase + p.life * 3.1) * p.sway) * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        var fadeIn = Math.min(1, p.life / 0.12);
        var fadeOut = Math.min(1, (p.ttl - p.life) / 0.55);
        g2.save();
        g2.globalAlpha = Math.max(0, Math.min(fadeIn, fadeOut));
        g2.globalCompositeOperation = "source-over";
        g2.translate(p.x, p.y);
        g2.rotate(p.rot);
        g2.scale(1, 0.45 + 0.55 * Math.abs(Math.sin(p.phase + p.life * 5.2)));
        g2.fillStyle = p.color;
        g2.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        g2.restore();
      } else {
        // Gold sparks: short radial burst with gravity.
        p.vy += 520 * u * dt;
        p.vx *= (1 - 1.4 * dt);
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        var a = Math.pow(1 - p.life / p.ttl, 1.3);
        g2.globalCompositeOperation = "lighter";
        g2.fillStyle = "rgba(" + p.color + "," + (a * 0.28) + ")";
        g2.beginPath();
        g2.arc(p.x, p.y, p.r * 2.5, 0, Math.PI * 2);
        g2.fill();
        g2.fillStyle = "rgba(" + p.color + "," + a + ")";
        g2.beginPath();
        g2.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        g2.fill();
        g2.globalCompositeOperation = "source-over";
      }
    }
    g2.restore();
  }

  function celebrate2D(touchdown, fieldGoal) {
    if (!enabled) return;
    if (!ensure2D()) return;
    var cx = W * 0.5, cy = H * 0.45;
    if (touchdown) {
      flash = { t: 0, ttl: 0.55, strength: 0.2 };
      ring(0, 0.42, 6.5);
      ring(0.12, 0.56, 3.6);
      sparks(48, cx, cy, 1.0);
      confetti(92);
    } else if (fieldGoal) {
      flash = { t: 0, ttl: 0.4, strength: 0.1 };
      ring(0, 0.3, 5);
      sparks(22, cx, cy, 0.72);
    }
    ensure2DLoop();
  }

  // ============================================================ shows
  function fireworkBursts() {
    var spots = [
      [-0.6, 0.4, 0], [0.55, 0.48, 130], [-0.04, 0.14, 280],
      [-0.3, 0.65, 430], [0.32, 0.24, 580]
    ];
    spots.forEach(function (spot) {
      later(spot[2], function () {
        spawn("fireworks", spot[0], spot[1], {
          scale: SCALE.fireworks, seed: (Date.now() ^ (spot[2] * 7919)) >>> 0
        });
      });
    });
  }

  function touchdown() {
    if (!enabled) return Promise.resolve(false);
    celebrate2D(true, false);
    return boot().then(function (ok) {
      if (!ok) return false;
      spawn("sparks", 0, 0.06, { scale: SCALE.sparks });
      fireworkBursts();
      return true;
    });
  }

  function fieldGoal() {
    if (!enabled) return Promise.resolve(false);
    celebrate2D(false, true);
    return boot().then(function (ok) {
      if (!ok) return false;
      spawn("sparks", 0, 0.05, { scale: SCALE.goalSparks });
      return true;
    });
  }

  function fireworks() {
    if (!enabled) return Promise.resolve(false);
    celebrate2D(true, false);
    return boot().then(function (ok) {
      if (!ok) return false;
      spawn("sparks", 0, 0.06, { scale: SCALE.sparks });
      fireworkBursts();
      return true;
    });
  }

  function demo() {
    touchdown();
    later(1100, function () { fieldGoal(); });
    return ready;
  }

  // ============================================================ score watch
  // Reads the controller score after every game step. A 6-point (or college
  // overtime 7/8-point) jump is a touchdown; a 3-point jump is a field goal.
  // The show plays for the player's team (both sides in two-player games).
  var watch = { controller: null, scores: [0, 0] };

  function step(_, c) {
    if (!c || !c.gmlteam_score) return;
    var a = Number(c.gmlteam_score[0]) || 0;
    var b = Number(c.gmlteam_score[1]) || 0;
    if (watch.controller !== c) {
      watch.controller = c;
      watch.scores = [a, b];
      return;
    }
    var prev = watch.scores;
    watch.scores = [a, b];
    if (!enabled) return;
    var human = Number(c.gmlhuman_team);
    for (var side = 0; side < 2; side++) {
      var added = (side === 0 ? a : b) - prev[side];
      if (added <= 0) continue;
      var ours = !(human === 0 || human === 1) || human === side;
      if (added >= 6 || (c.gmlcollege_overtime && (added === 7 || added === 8))) {
        if (ours) touchdown();
        else fieldGoal();
      } else if (added === 3 && ours) {
        fieldGoal();
      }
    }
  }

  try {
    if (root.RBC27 && root.RBC27.modifiers) {
      root.RBC27.modifiers("match.step").add(ID, step);
    }
  } catch (err) { log("score hook failed:", err && err.message || err); }

  function stopAll() {
    handles = [];
    parts = [];
    rings = [];
    flash = null;
    running2 = false;
    if (ctx) { try { ctx.stopAll(); } catch (_) {} }
    stopLoop();
    clear();
    clear2();
  }

  function setEnabled(on) {
    enabled = !!on;
    try { root.localStorage.setItem("rbr-fx", enabled ? "on" : "off"); } catch (_) {}
    if (!enabled) stopAll();
    else boot();
  }

  doc.addEventListener("visibilitychange", function () {
    if (doc.hidden) {
      stopLoop();
      running2 = false;
      clear();
      clear2();
    } else {
      if (ctx && handles.some(function (h) { return h.exists; })) ensureLoop();
      if (parts.length || rings.length || flash) ensure2DLoop();
    }
  });
  root.addEventListener("resize", resize2D);

  // Start loading in the background after the page settles, so the first
  // touchdown is instant and the boot screen is never slowed down.
  root.addEventListener("load", function () {
    if (!enabled) return;
    var kick = function () { boot(); ensure2D(); };
    if (root.requestIdleCallback) root.requestIdleCallback(kick, { timeout: 4000 });
    else root.setTimeout(kick, 2500);
  });

  root.RBRVFX = {
    ID: ID,
    enabled: function () { return enabled; },
    setEnabled: setEnabled,
    ready: ready,
    fireworks: fireworks,
    fieldGoal: fieldGoal,
    touchdown: touchdown,
    demo: demo,
    stop: stopAll,
    // Exposed for tests and the debug console.
    step: step,
    status: function () {
      return {
        enabled: enabled, ready: !!(booting && effects.fireworks), running: running,
        handles: handles.length,
        effects: Object.keys(effects).filter(function (k) { return !!effects[k]; }),
        layer2d: !!g2, parts: parts.length, rings: rings.length,
        scale: SCALE
      };
    }
  };
})(typeof window !== "undefined" ? window : null);
