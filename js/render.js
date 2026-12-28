/*
 * Simple Football - "Stadium Render" post-processing layer (RBR Render).
 * Built by Ahad Hashmani.
 *
 * The game is a 2D pixel-art canvas. This layer copies the game frame into
 * WebGL and draws it back with film-style effects:
 *   - color grading: filmic curve, teal-green field, indigo shadows, warm
 *     highlights, vignette and fine grain
 *   - emissive bloom: bright pixels (lights, white text) glow softly
 *   - PBR relight: a normal + wetness texture made in code feeds a small
 *     PBR (GGX) lighting model that highlights edges and wet turf
 *   - planar reflection: the bright stand band and the floodlights mirror on
 *     a virtual wet-turf plane below the stand line
 *   - volumetric light: screen-space light rays and soft floodlight shafts
 *   - procedural instancing: one instanced draw call renders dust motes,
 *     crowd camera flashes and floodlight glows (no sprite textures)
 *
 * The game stays 2D. These are screen-space effects over its picture, not 3D.
 * Turn it off with ?render=0 or localStorage.setItem('rbr-render', 'off').
 * ?renderq=0.5..1 sets the internal render scale (for tests).
 */
(function (root) {
  "use strict";
  if (!root || root.RBRRender) return;
  var doc = root.document;
  var ID = "reloaded-render";
  var params;
  try { params = new URLSearchParams(root.location.search); } catch (_) { params = { get: function () { return null; } }; }
  var reduce = false;
  try { reduce = !!root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (_) {}
  var saved = null;
  try { saved = root.localStorage.getItem("rbr-render"); } catch (_) {}
  var enabled = params.get("render") !== "0" && saved !== "off";
  var baseQ = 1, fixedQ = false;
  try {
    if (params.get("renderq") != null) { baseQ = Number(params.get("renderq")) || 1; fixedQ = true; }
  } catch (_) {}
  baseQ = Math.max(0.3, Math.min(1, baseQ));

  // Look controls (tuned for the field, the stands and the purple cards).
  var EXPOSURE = 0.97;
  var BLOOM_AMOUNT = 0.55;
  var BLOOM_THRESHOLD = 0.62;
  var LIGHT_AMOUNT = 1.0;

  var canvas = null, gl = null, gl2 = false, instExt = null, gameCanvas = null;
  var booting = null, readyResolve, broken = false;
  var ready = new Promise(function (res) { readyResolve = res; });
  if (!enabled) readyResolve(false);

  var raf = 0, running = false, lastT = 0;
  var W = 0, H = 0, texGame = null, texPBR = null, texEmpty = null, bloomA = null, bloomB = null;
  var sceneA = null, sceneB = null, prevScene = null;
  var progs = {}, quadBuf = null, instBuf = null, instCount = 0;
  var rect = { left: -1, top: -1, width: 0, height: 0 };
  var modeMix = 0;
  var adapt = 1, qualityDrops = 0, framesDrawn = 0, shown = false;
  var perfWin = { n: 0, ms: 0 };
  var bloomStatus = 0, instErr = 0, fboErr = 0;

  function log() {
    try { console.log.apply(console, ["[RBR Render]"].concat([].slice.call(arguments))); } catch (_) {}
  }

  // ============================================================ shaders
  var FRAG_HEAD = "#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n";

  var VERT_QUAD = [
    "attribute vec2 aPos;",
    "varying vec2 vUv;",
    "void main() {",
    "  vUv = aPos * 0.5 + 0.5;",
    "  gl_Position = vec4(aPos, 0.0, 1.0);",
    "}"
  ].join("\n");

  // Bright pass at quarter resolution: finds emissive pixels over a soft knee.
  var FRAG_BRIGHT = FRAG_HEAD + [
    "varying vec2 vUv;",
    "uniform sampler2D uTex;",
    "uniform vec2 uTexel;",
    "uniform float uThreshold;",
    "void main() {",
    "  vec2 u = vec2(vUv.x, 1.0 - vUv.y);",
    "  vec2 o = uTexel * 0.25;",
    "  vec4 g0 = texture2D(uTex, u + vec2(-o.x, -o.y));",
    "  vec4 g1 = texture2D(uTex, u + vec2( o.x, -o.y));",
    "  vec4 g2 = texture2D(uTex, u + vec2(-o.x,  o.y));",
    "  vec4 g3 = texture2D(uTex, u + vec2( o.x,  o.y));",
    "  vec3 c = (g0.rgb * g0.a + g1.rgb * g1.a + g2.rgb * g2.a + g3.rgb * g3.a) * 0.25;",
    "  float m = max(c.r, max(c.g, c.b));",
    "  float k = smoothstep(uThreshold, uThreshold + 0.30, m);",
    "  vec3 e = c * k;",
    "  e += c * smoothstep(0.85, 1.0, m) * 0.8;",
    "  gl_FragColor = vec4(min(e, vec3(1.0)), 1.0);",
    "}"
  ].join("\n");

  // Separable 5-tap gaussian (9-tap weights with linear sampling).
  var FRAG_BLUR = FRAG_HEAD + [
    "varying vec2 vUv;",
    "uniform sampler2D uTex;",
    "uniform vec2 uDir;",
    "void main() {",
    "  vec3 c = texture2D(uTex, vUv).rgb * 0.227027;",
    "  c += (texture2D(uTex, vUv + uDir * 1.384615).rgb + texture2D(uTex, vUv - uDir * 1.384615).rgb) * 0.316216;",
    "  c += (texture2D(uTex, vUv + uDir * 3.230769).rgb + texture2D(uTex, vUv - uDir * 3.230769).rgb) * 0.070270;",
    "  gl_FragColor = vec4(c, 1.0);",
    "}"
  ].join("\n");

  // Final frame: PBR relight, bloom, reflection, rays, grading.
  var FRAG_COMPOSE = FRAG_HEAD + [
    "varying vec2 vUv;",
    "uniform sampler2D uGame;",
    "uniform sampler2D uBloom;",
    "uniform sampler2D uPBR;",
    "uniform sampler2D uPrev;",
    "uniform vec2 uTexel;",
    "uniform float uTime;",
    "uniform float uAspect;",
    "uniform float uMode;",
    "uniform vec3 uTune;",
    "float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }",
    "float lumAt(vec2 uv) {",
    "  vec4 t = texture2D(uGame, uv);",
    "  return luma(t.rgb) * step(0.5, t.a);",
    "}",
    "void main() {",
    "  vec2 gUv = vec2(vUv.x, 1.0 - vUv.y);",
    "  vec4 g = texture2D(uGame, gUv);",
    // On phones the game does not keep its drawing buffer. If a frame copy
    // comes back empty, show the last good graded frame for that one frame
    // instead of flashing the plain canvas. The very first frame is clear.
    "  if (g.a < 0.5) { gl_FragColor = texture2D(uPrev, vUv); return; }",
    "  vec3 base = g.rgb;",
    "  float ty = 1.0 - vUv.y;",
    "  float field = smoothstep(0.015, 0.15, base.g - max(base.r, base.b));",
    "  float horizon = 0.205;",
    // Generated PBR material texture: rg = micro normal, b = wetness.
    "  vec2 pUv = vec2(vUv.x * uAspect, vUv.y) * 2.3;",
    "  vec4 pbr = texture2D(uPBR, pUv);",
    "  float wet = pbr.b;",
    "  vec2 mn = pbr.rg * 2.0 - 1.0;",
    // 2.5D normal from luminance edges plus the turf micro normal.
    "  float hl = lumAt(gUv - vec2(uTexel.x, 0.0) * 1.5);",
    "  float hr = lumAt(gUv + vec2(uTexel.x, 0.0) * 1.5);",
    "  float hd = lumAt(gUv - vec2(0.0, uTexel.y) * 1.5);",
    "  float hu = lumAt(gUv + vec2(0.0, uTexel.y) * 1.5);",
    "  vec2 grad = vec2(hr - hl, hu - hd);",
    "  vec3 n = normalize(vec3(-grad * 1.7 + mn * (0.07 + 0.19 * wet) * field, 1.0));",
    // PBR-style relight: relief shading and GGX specular sheen.
    "  vec3 L1 = normalize(vec3(-0.42, 0.58, 0.70));",
    "  vec3 L2 = normalize(vec3(0.55, 0.28, 0.78));",
    "  float ndl1 = max(dot(n, L1), 0.0);",
    "  float ndl2 = max(dot(n, L2), 0.0);",
    "  float relief = (ndl1 - L1.z) * 1.35 + (ndl2 - L2.z) * 0.55;",
    "  vec3 lit = base * (1.0 + clamp(relief, -0.5, 0.5) * 0.28 * uMode);",
    "  float rough = mix(0.9, 0.22, wet);",
    "  vec3 V = vec3(0.0, 0.0, 1.0);",
    "  vec3 Hv = normalize(L1 + V);",
    "  float ndh = max(dot(n, Hv), 0.0);",
    "  float a2 = rough * rough; a2 *= a2;",
    "  float den = ndh * ndh * (a2 - 1.0) + 1.0;",
    "  float D = a2 / (3.14159 * den * den + 0.0001);",
    "  float F = 0.04 + 0.96 * pow(1.0 - max(dot(V, Hv), 0.0), 5.0);",
    "  float ggx = D * F * 0.25;",
    "  float sheen = (ggx * 6.0 + pow(ndh, mix(8.0, 70.0, wet)) * 0.05) * (field * (0.25 + 0.9 * wet) + (1.0 - field) * 0.03);",
    "  lit += vec3(1.0, 0.93, 0.80) * sheen * uMode * 0.55 * uTune.z;",
    // Emissive bloom.
    "  vec3 bloom = texture2D(uBloom, vUv).rgb;",
    "  lit += bloom * vec3(1.0, 0.94, 0.82) * uTune.y;",
    // Planar reflection on a virtual wet-turf plane at the stand line.
    "  if (ty > horizon && uMode > 0.002) {",
    "    float below = ty - horizon;",
    "    float rfade = smoothstep(0.0, 0.022, below) * exp(-below * 2.8);",
    "    float wob = sin(below * 120.0 - uTime * 1.6 + sin(vUv.x * 26.0 + 1.3) * 1.5) * 0.011 * below;",
    "    vec2 ruv = vec2(vUv.x + wob, 1.0 - (horizon - below * 0.9));",
    "    vec3 refl = texture2D(uBloom, clamp(ruv, vec2(0.002), vec2(0.998))).rgb;",
    "    vec3 fg = vec3(0.0);",
    "    for (int i = 0; i < 4; i++) {",
    "      float fx = 0.10 + 0.27 * float(i);",
    "      float dx = (vUv.x - fx) * uAspect;",
    "      float col = exp(-dx * dx / (0.005 + 0.045 * below)) * exp(-below * 2.6);",
    "      float rip = 0.55 + 0.45 * sin(below * 150.0 - uTime * 1.3 + float(i) * 1.9);",
    "      fg += vec3(1.0, 0.86, 0.62) * col * rip;",
    "    }",
    "    lit += (refl * 1.15 + fg * 0.34) * rfade * (0.2 + 0.8 * field) * uMode * uTune.z;",
    "  }",
    // Volumetric light: radial rays toward the top light plus soft shafts.
    "  if (uMode > 0.002) {",
    "    vec2 luv = vec2(0.5, 1.0 - 0.035);",
    "    vec2 delta = (vUv - luv) * (0.88 / 8.0);",
    "    vec2 p = vUv;",
    "    float decay = 1.0;",
    "    vec3 rays = vec3(0.0);",
    "    for (int i = 0; i < 8; i++) {",
    "      p -= delta;",
    "      rays += texture2D(uBloom, clamp(p, vec2(0.002), vec2(0.998))).rgb * decay;",
    "      decay *= 0.86;",
    "    }",
    "    rays *= 0.16;",
    "    float dn = texture2D(uPBR, vec2(vUv.x * 0.55 + uTime * 0.006, vUv.y * 0.22 + uTime * 0.010)).g;",
    "    float shafts = 0.0;",
    "    for (int i = 0; i < 4; i++) {",
    "      float sx = 0.10 + 0.27 * float(i);",
    "      float bx = sx + (sx - 0.5) * ty * 0.62;",
    "      float dx = (vUv.x - bx) * uAspect;",
    "      float w = 0.03 + 0.09 * ty;",
    "      shafts += exp(-dx * dx / (w * w));",
    "    }",
    "    shafts *= smoothstep(0.0, 0.06, ty) * exp(-ty * 2.1) * (0.35 + 0.65 * dn);",
    "    lit += (rays * vec3(1.0, 0.93, 0.82) + vec3(1.0, 0.84, 0.58) * shafts * 0.085) * uMode * uTune.z;",
    "  }",
    // Color grading: soft filmic roll-off, rich but close to the original colors.
    "  vec3 c = lit * uTune.x;",
    "  vec3 f = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);",
    "  c = mix(c, f, 0.18);",
    "  float l = luma(c);",
    "  c = mix(vec3(l), c, 1.08);",
    "  float hi = smoothstep(0.20, 0.85, l);",
    "  c *= mix(vec3(0.94, 0.955, 1.06), vec3(1.045, 1.015, 0.955), hi);",
    "  c = clamp(c, 0.0, 1.0);",
    "  c = mix(c, c * c * (3.0 - 2.0 * c), 0.14);",
    "  c += vec3(0.014, 0.006, 0.026) * (1.0 - smoothstep(0.0, 0.28, l));",
    "  vec2 vc = (vUv - 0.5) * vec2(uAspect * 0.70, 1.0);",
    "  float vig = smoothstep(0.86, 0.26, length(vc));",
    "  c *= mix(0.80, 1.0, vig);",
    "  float gr = fract(sin(dot(vUv * vec2(1280.0, 720.0) + fract(uTime) * 41.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;",
    "  c += gr * 0.013 * (0.6 + 0.4 * (1.0 - l));",
    "  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);",
    "}"
  ].join("\n");

  // Instanced overlay: soft glows made from a bare quad and per-instance data.
  var VERT_INST = [
    "precision highp float;",
    "attribute vec2 aCorner;",
    "attribute vec4 aData;",
    "attribute vec4 aColor;",
    "attribute vec4 aAnim;",
    "uniform float uTime;",
    "uniform float uAspect;",
    "uniform float uMode;",
    "varying vec2 vP;",
    "varying vec4 vCol;",
    "varying float vKind;",
    "void main() {",
    "  float kind = aData.w;",
    "  float t = uTime;",
    "  vec2 pos = aData.xy;",
    "  float alpha = aColor.a;",
    "  if (kind < 0.5) {",
    "    float x = fract(aData.x + sin(t * 0.16 * aAnim.x + aAnim.y * 6.2831) * 0.022 + t * 0.0035 * (aAnim.w - 0.5));",
    "    float y = fract(aData.y - t * aAnim.x * 0.011);",
    "    pos = vec2(x, y);",
    "    alpha *= 0.3 + 0.7 * pow(0.5 + 0.5 * sin(t * (0.9 + aAnim.z * 2.0) + aAnim.y * 6.2831), 2.0);",
    "  } else if (kind < 1.5) {",
    "    float f1 = pow(max(sin(t * aAnim.x * 1.15 + aAnim.y * 6.2831), 0.0), 36.0);",
    "    float f2 = pow(max(sin(t * aAnim.x * 0.43 + aAnim.y * 13.7), 0.0), 52.0);",
    "    alpha *= clamp(f1 + 0.7 * f2, 0.0, 1.0);",
    "  } else if (kind < 2.5) {",
    "    alpha *= 0.9 + 0.1 * sin(t * 1.05 + aAnim.y * 6.2831);",
    "  } else {",
    "    alpha *= 0.85 + 0.15 * sin(t * 2.3 + aAnim.y * 6.2831 + sin(t * 0.7 + aAnim.y * 4.0) * 2.0);",
    "  }",
    "  alpha *= uMode;",
    "  vec2 uv = vec2(pos.x, 1.0 - pos.y);",
    "  uv += vec2(aCorner.x / uAspect, aCorner.y) * aData.z;",
    "  vP = aCorner;",
    "  vCol = vec4(aColor.rgb, alpha);",
    "  vKind = kind;",
    "  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);",
    "}"
  ].join("\n");

  var FRAG_INST = FRAG_HEAD + [
    "varying vec2 vP;",
    "varying vec4 vCol;",
    "varying float vKind;",
    "void main() {",
    "  float d = length(vP);",
    "  if (d >= 1.0) discard;",
    "  float soft = 1.0 - d;",
    "  vec3 col;",
    "  if (vKind < 0.5) {",
    "    float core = pow(soft, 9.0);",
    "    col = vCol.rgb * (pow(soft, 5.0) * 0.8 + core * 1.5);",
    "  } else if (vKind < 1.5) {",
    "    col = vec3(1.0, 0.97, 0.90) * (pow(soft, 3.0) * 0.45 + pow(soft, 14.0) * 2.2);",
    "  } else if (vKind < 2.5) {",
    "    col = vec3(1.0, 0.88, 0.68) * (pow(soft, 2.4) * 0.5 + pow(soft, 8.0) * 1.1);",
    "  } else {",
    "    col = vec3(1.0, 0.96, 0.86) * (pow(soft, 2.2) * 0.35 + pow(soft, 9.0) * 2.6);",
    "  }",
    // Additive with premultiplied colour; alpha is left as composed.
    "  gl_FragColor = vec4(col * vCol.a, 0.0);",
    "}"
  ].join("\n");

  // ============================================================ GL helpers
  function compile(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      var info = gl.getShaderInfoLog(s);
      gl.deleteShader(s);
      throw new Error("shader: " + info);
    }
    return s;
  }

  function makeProgram(vsSrc, fsSrc, attribs) {
    var p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fsSrc));
    for (var i = 0; i < (attribs ? attribs.length : 0); i++) gl.bindAttribLocation(p, i, attribs[i]);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("link: " + gl.getProgramInfoLog(p));
    var o = { p: p, u: {} };
    var n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (var k = 0; k < n; k++) {
      var ui = gl.getActiveUniform(p, k);
      if (ui) o.u[String(ui.name).replace(/\[0\]$/, "")] = gl.getUniformLocation(p, ui.name);
    }
    return o;
  }

  function makeTex() {
    var t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  function makeTarget(w, h) {
    var t = makeTex();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    var f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    var st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (st !== gl.FRAMEBUFFER_COMPLETE) bloomStatus = st;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex: t, fbo: f, w: w, h: h };
  }

  function freeTarget(o) {
    if (!o || !gl) return;
    try { gl.deleteTexture(o.tex); gl.deleteFramebuffer(o.fbo); } catch (_) {}
  }

  function setTex(unit, tex, loc) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (loc != null) gl.uniform1i(loc, unit);
  }

  // Tileable value-noise PBR texture: rg = micro normal, b = wetness, a = grain.
  function makePBR() {
    var N = 256;
    var data = new Uint8Array(N * N * 4);
    function hash(ix, iy, seed) {
      var h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      h = (h ^ (h >>> 16)) >>> 0;
      return h / 4294967295;
    }
    function noise(x, y, freq, seed) {
      var fx = x * freq, fy = y * freq;
      var x0 = Math.floor(fx), y0 = Math.floor(fy);
      var tx = fx - x0, ty = fy - y0;
      var sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      var wx0 = ((x0 % freq) + freq) % freq, wy0 = ((y0 % freq) + freq) % freq;
      var wx1 = (wx0 + 1) % freq, wy1 = (wy0 + 1) % freq;
      var a = hash(wx0, wy0, seed), b = hash(wx1, wy0, seed);
      var c = hash(wx0, wy1, seed), d = hash(wx1, wy1, seed);
      return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    }
    function fbm(x, y, base, seed, oct) {
      var s = 0, amp = 0.5, norm = 0, f = base;
      for (var i = 0; i < oct; i++) {
        s += noise(x, y, f, seed + i * 31) * amp;
        norm += amp; amp *= 0.5; f *= 2;
      }
      return s / norm;
    }
    var height = new Float32Array(N * N);
    var x, y;
    for (y = 0; y < N; y++) for (x = 0; x < N; x++) height[y * N + x] = fbm(x / N, y / N, 8, 7, 3);
    for (y = 0; y < N; y++) for (x = 0; x < N; x++) {
      var i = (y * N + x) * 4;
      var hx0 = height[y * N + ((x - 1 + N) % N)], hx1 = height[y * N + ((x + 1) % N)];
      var hy0 = height[((y - 1 + N) % N) * N + x], hy1 = height[((y + 1) % N) * N + x];
      var nx = (hx1 - hx0) * 5.5, ny = (hy1 - hy0) * 5.5;
      data[i] = Math.max(0, Math.min(255, Math.round((0.5 + nx * 0.5) * 255)));
      data[i + 1] = Math.max(0, Math.min(255, Math.round((0.5 + ny * 0.5) * 255)));
      var wet = (fbm(x / N, y / N, 3, 73, 4) - 0.36) / 0.28;
      data[i + 2] = Math.round(Math.max(0, Math.min(1, wet)) * 255);
      data[i + 3] = Math.round(noise(x / N, y / N, 64, 211) * 255);
    }
    var t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    return t;
  }

  // One buffer of instances: x, y (0..1, y down), size, kind | rgb, alpha |
  // speed, phase, twinkle, direction.
  function makeInstances() {
    var list = [];
    var seed = 1234567;
    function r() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }
    var i;
    // Dust motes that drift up through the light shafts.
    for (i = 0; i < 70; i++) {
      list.push({
        x: 0.04 + r() * 0.92, y: 0.08 + r() * 0.80,
        size: 0.004 + r() * 0.008, kind: 0,
        cr: 1.0, cg: 0.86 + r() * 0.12, cb: 0.58 + r() * 0.3, ca: 0.35 + r() * 0.45,
        speed: 0.5 + r() * 1.2, phase: r(), tw: 0.4 + r() * 0.8, dir: r()
      });
    }
    // Camera flashes in the crowd band.
    for (i = 0; i < 34; i++) {
      list.push({
        x: 0.03 + r() * 0.94, y: 0.02 + r() * 0.155,
        size: 0.012 + r() * 0.02, kind: 1,
        cr: 1, cg: 0.97, cb: 0.9, ca: 0.55 + r() * 0.45,
        speed: 0.5 + r() * 1.3, phase: r(), tw: 1, dir: 0
      });
    }
    // Floodlight banks along the top of the stands: a soft halo, then three
    // small hot lamps on top. The compose shader mirrors these same x
    // positions on the wet turf.
    for (i = 0; i < 4; i++) {
      var bx = 0.10 + 0.27 * i;
      list.push({
        x: bx, y: 0.026, size: 0.16, kind: 2,
        cr: 1, cg: 0.9, cb: 0.72, ca: 0.16,
        speed: 1, phase: i * 0.27, tw: 1, dir: 0
      });
      for (var j = -1; j <= 1; j++) {
        list.push({
          x: bx + j * 0.021, y: 0.02 + (j === 0 ? -0.004 : 0.003), size: 0.0115 + r() * 0.002, kind: 3,
          cr: 1, cg: 0.95, cb: 0.82, ca: 0.8 + r() * 0.15,
          speed: 1, phase: i * 0.31 + j * 0.17 + r() * 0.2, tw: 1, dir: 0
        });
      }
    }
    var arr = new Float32Array(list.length * 12);
    for (i = 0; i < list.length; i++) {
      var d = list[i], o = i * 12;
      arr[o] = d.x; arr[o + 1] = d.y; arr[o + 2] = d.size; arr[o + 3] = d.kind;
      arr[o + 4] = d.cr; arr[o + 5] = d.cg; arr[o + 6] = d.cb; arr[o + 7] = d.ca;
      arr[o + 8] = d.speed; arr[o + 9] = d.phase; arr[o + 10] = d.tw; arr[o + 11] = d.dir;
    }
    instCount = list.length;
    instBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
  }

  // ============================================================ layer setup
  function isMobile() {
    try {
      var P = root.RBC27PerfMode;
      if (P) return !!(P.appleMobile || P.android);
    } catch (_) {}
    return /Android|iPhone|iPad|iPod/i.test((root.navigator && root.navigator.userAgent) || "");
  }

  function baseScale() {
    var perf = false;
    try { perf = !!(root.RBC27PerfMode && root.RBC27PerfMode.on && root.RBC27PerfMode.on()); } catch (_) {}
    if (perf) return 0.9;
    return isMobile() ? 0.85 : 1;
  }

  function renderScale() {
    return Math.max(0.3, Math.min(1, baseQ * baseScale() * adapt));
  }

  function createCanvas() {
    if (canvas) return;
    canvas = doc.createElement("canvas");
    canvas.id = "rbr-render";
    canvas.setAttribute("aria-hidden", "true");
    canvas.style.cssText = "position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none;" +
      "z-index:2;background:transparent;image-rendering:auto;visibility:hidden;display:none;";
    doc.body.appendChild(canvas);
  }

  function hideCanvas(hide) {
    if (!canvas) return;
    canvas.style.display = hide ? "none" : "";
    if (hide) canvas.style.visibility = "hidden";
  }

  function onLost(e) {
    if (e && e.preventDefault) e.preventDefault();
    broken = true;
    running = false;
    hideCanvas(true);
    log("WebGL context lost; render layer off.");
  }

  function fail(err) {
    if (err && !broken) log("off:", err && err.message || err);
    broken = true;
    running = false;
    if (raf) { try { root.cancelAnimationFrame(raf); } catch (_) {} }
    raf = 0;
    hideCanvas(true);
  }

  function boot() {
    if (broken) return Promise.resolve(false);
    if (booting) return booting;
    if (!enabled) return Promise.resolve(false);
    booting = new Promise(function (resolve) {
      try {
        gameCanvas = doc.getElementById("canvas");
        if (!gameCanvas) { log("game canvas not found."); return resolve(false); }
        createCanvas();
        var attrs = {
          alpha: true, depth: false, stencil: false, antialias: false,
          premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: "default"
        };
        gl = canvas.getContext("webgl2", attrs) || canvas.getContext("webgl", attrs) ||
          canvas.getContext("experimental-webgl", attrs);
        if (!gl) { log("WebGL is not available."); hideCanvas(true); return resolve(false); }
        gl2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;
        instExt = gl2 ? gl : gl.getExtension("ANGLE_instanced_arrays");

        progs.bright = makeProgram(VERT_QUAD, FRAG_BRIGHT, ["aPos"]);
        progs.blur = makeProgram(VERT_QUAD, FRAG_BLUR, ["aPos"]);
        progs.compose = makeProgram(VERT_QUAD, FRAG_COMPOSE, ["aPos"]);
        if (instExt) {
          progs.inst = makeProgram(VERT_INST, FRAG_INST, ["aCorner", "aData", "aColor", "aAnim"]);
          makeInstances();
        }

        quadBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

        texGame = makeTex();
        texPBR = makePBR();
        texEmpty = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texEmpty);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.CULL_FACE);
        gl.disable(gl.BLEND);
        canvas.addEventListener("webglcontextlost", onLost, false);

        hideCanvas(false);
        running = true;
        lastT = 0;
        raf = root.requestAnimationFrame(render);
        log("ready" + (gl2 ? " (WebGL2)" : " (WebGL1)") + (instExt ? " with instancing." : "."));
        resolve(true);
      } catch (err) {
        log("off:", err && err.message || err);
        broken = true;
        try { hideCanvas(true); } catch (_) {}
        resolve(false);
      }
    }).then(function (ok) { readyResolve(!!ok); return !!ok; });
    return booting;
  }

  // ============================================================ frame loop
  function workNeeded() {
    var home = doc.getElementById("rbc-home");
    if (home) {
      if (home.style.display !== "none" && getComputedStyle(home).display !== "none") return false;
    }
    var Hm = root.RBC27Home;
    if (Hm && Hm.state && Hm.state.ready === false) return false;
    return true;
  }

  function syncLayout() {
    var c = gameCanvas;
    if (!c) return;
    var r = c.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || !c.width || !c.height) { W = 0; H = 0; return; }
    if (r.left !== rect.left || r.top !== rect.top || r.width !== rect.width || r.height !== rect.height) {
      rect = { left: r.left, top: r.top, width: r.width, height: r.height };
      canvas.style.left = r.left + "px";
      canvas.style.top = r.top + "px";
      canvas.style.width = r.width + "px";
      canvas.style.height = r.height + "px";
    }
    var s = renderScale();
    var w = Math.max(16, Math.round(c.width * s));
    var h = Math.max(16, Math.round(c.height * s));
    if (w > 1920) { h = Math.max(9, Math.round(h * 1920 / w)); w = 1920; }
    if (w !== W || h !== H) {
      W = w; H = h;
      canvas.width = W;
      canvas.height = H;
      if (texGame) { try { gl.deleteTexture(texGame); } catch (_) {} }
      texGame = makeTex();
      freeTarget(bloomA); freeTarget(bloomB);
      freeTarget(sceneA); freeTarget(sceneB);
      var bw = Math.max(2, Math.floor(W / 4)), bh = Math.max(2, Math.floor(H / 4));
      bloomA = makeTarget(bw, bh);
      bloomB = makeTarget(bw, bh);
      sceneA = makeTarget(W, H);
      sceneB = makeTarget(W, H);
      prevScene = null;
    }
  }

  function drawQuad(prog) {
    gl.useProgram(prog.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  // The blur kernel weights add up to 1, so a zero offset gives an exact copy.
  function blit(tex, fbo, w, h, dx, dy) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(progs.blur.p);
    setTex(0, tex, progs.blur.u.uTex);
    if (progs.blur.u.uDir) gl.uniform2f(progs.blur.u.uDir, dx || 0, dy || 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function blur(src, dst, dx, dy, radius) {
    blit(src.tex, dst.fbo, dst.w, dst.h, dx * radius, dy * radius);
  }

  function drawInstanced(t, mode) {
    var P = progs.inst, U = P.u;
    gl.useProgram(P.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    if (gl2) gl.vertexAttribDivisor(0, 0); else instExt.vertexAttribDivisorANGLE(0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
    var stride = 48;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 16);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 32);
    if (gl2) {
      gl.vertexAttribDivisor(1, 1); gl.vertexAttribDivisor(2, 1); gl.vertexAttribDivisor(3, 1);
    } else {
      instExt.vertexAttribDivisorANGLE(1, 1); instExt.vertexAttribDivisorANGLE(2, 1); instExt.vertexAttribDivisorANGLE(3, 1);
    }
    if (U.uTime) gl.uniform1f(U.uTime, t);
    if (U.uAspect) gl.uniform1f(U.uAspect, W / H);
    if (U.uMode) gl.uniform1f(U.uMode, mode);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    if (gl2) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, instCount);
    else instExt.drawArraysInstancedANGLE(gl.TRIANGLE_STRIP, 0, 4, instCount);
    if (!instErr && framesDrawn < 60) instErr = gl.getError();
    gl.disable(gl.BLEND);
    gl.disableVertexAttribArray(1);
    gl.disableVertexAttribArray(2);
    gl.disableVertexAttribArray(3);
    if (gl2) {
      gl.vertexAttribDivisor(1, 0); gl.vertexAttribDivisor(2, 0); gl.vertexAttribDivisor(3, 0);
    } else {
      instExt.vertexAttribDivisorANGLE(1, 0); instExt.vertexAttribDivisorANGLE(2, 0); instExt.vertexAttribDivisorANGLE(3, 0);
    }
  }

  // If frames stay slow in a match, draw fewer internal pixels.
  function sampleTime(dtMs) {
    if (fixedQ || !(dtMs > 0) || dtMs > 200) return;
    perfWin.n++; perfWin.ms += dtMs;
    if (perfWin.n < 150) return;
    var avg = perfWin.ms / perfWin.n;
    perfWin.n = 0; perfWin.ms = 0;
    if (avg > 38 && adapt > 0.68) {
      adapt = Math.max(0.66, adapt - 0.12);
      qualityDrops++;
      log("slow frames (" + avg.toFixed(1) + " ms): scale " + renderScale().toFixed(2));
    }
  }

  function render(now) {
    raf = 0;
    if (!running || broken) return;
    raf = root.requestAnimationFrame(render);
    if (!enabled || doc.hidden || !gl) return;
    try {
      if (!workNeeded()) { lastT = 0; return; }
      var dtMs = lastT ? now - lastT : 16.7;
      lastT = now;
      syncLayout();
      if (!W || !H) return;
      if (!(dtMs > 0) || dtMs > 250) dtMs = 16.7;
      var dt = dtMs / 1000;
      var gameplay = false;
      try { gameplay = !!(root.RBC27Display && root.RBC27Display.status().mode === "gameplay"); } catch (_) {}
      var target = gameplay ? 1 : 0;
      modeMix += (target - modeMix) * Math.min(1, dt * 6);
      if (target === 0 && modeMix < 0.01) modeMix = 0;
      if (target === 1 && modeMix > 0.99) modeMix = 1;

      var tVis = reduce ? 0 : now * 0.001;
      if (!fboErr && framesDrawn < 60) fboErr = gl.getError();

      // 0) copy the game frame into a texture
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texGame);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, gameCanvas);
      gl.disable(gl.BLEND);

      // 1) bright pass to quarter resolution
      gl.bindFramebuffer(gl.FRAMEBUFFER, bloomA.fbo);
      gl.viewport(0, 0, bloomA.w, bloomA.h);
      gl.useProgram(progs.bright.p);
      setTex(0, texGame, progs.bright.u.uTex);
      if (progs.bright.u.uTexel) gl.uniform2f(progs.bright.u.uTexel, 1 / bloomA.w, 1 / bloomA.h);
      if (progs.bright.u.uThreshold) gl.uniform1f(progs.bright.u.uThreshold, BLOOM_THRESHOLD);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // 2) two blur passes (tight, then wide)
      blur(bloomA, bloomB, 1 / bloomA.w, 0, 1.0);
      blur(bloomB, bloomA, 0, 1 / bloomA.h, 1.0);
      blur(bloomA, bloomB, 1 / bloomA.w, 0, 2.2);
      blur(bloomB, bloomA, 0, 1 / bloomA.h, 2.2);

      // 3) compose into a ping-pong target, then present it on screen. The
      // previous target stays readable, so an empty phone frame can repeat it.
      var cur = prevScene === sceneA ? sceneB : sceneA;
      gl.bindFramebuffer(gl.FRAMEBUFFER, cur.fbo);
      gl.viewport(0, 0, W, H);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      var C = progs.compose, U = C.u;
      gl.useProgram(C.p);
      setTex(0, texGame, U.uGame);
      setTex(1, bloomA.tex, U.uBloom);
      setTex(2, texPBR, U.uPBR);
      setTex(3, prevScene ? prevScene.tex : texEmpty, U.uPrev);
      if (U.uTexel) gl.uniform2f(U.uTexel, 1 / W, 1 / H);
      if (U.uTime) gl.uniform1f(U.uTime, tVis);
      if (U.uAspect) gl.uniform1f(U.uAspect, W / H);
      if (U.uMode) gl.uniform1f(U.uMode, modeMix);
      if (U.uTune) gl.uniform3f(U.uTune, EXPOSURE, BLOOM_AMOUNT, LIGHT_AMOUNT);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      blit(cur.tex, null, W, H, 0, 0);
      prevScene = cur;

      // 4) instanced glows (off for reduced motion)
      if (progs.inst && instExt && instCount && !reduce && modeMix > 0.01) drawInstanced(tVis, modeMix);

      if (!shown) { shown = true; canvas.style.visibility = "visible"; }
      framesDrawn++;
      if (target === 1 && framesDrawn > 60) sampleTime(dtMs);
    } catch (err) {
      fail(err);
    }
  }

  // ============================================================ controls
  function setEnabled(on) {
    enabled = !!on;
    try { root.localStorage.setItem("rbr-render", enabled ? "on" : "off"); } catch (_) {}
    if (!enabled) {
      shown = false;
      if (canvas) { canvas.style.visibility = "hidden"; }
      hideCanvas(true);
    } else if (!broken) {
      boot().then(function (ok) { if (ok) hideCanvas(false); });
    }
  }

  function status() {
    return {
      enabled: enabled, broken: broken, running: running, ready: !!(booting && progs.compose),
      gl2: gl2, instancing: !!instExt, instances: instCount,
      scale: +renderScale().toFixed(2), base: baseScale(), size: [W, H],
      mode: +modeMix.toFixed(2), frames: framesDrawn, drops: qualityDrops, reduce: reduce,
      bloomStatus: bloomStatus, fboErr: fboErr, instErr: instErr
    };
  }

  // Start after the page settles, so the boot screen is never slowed down.
  root.addEventListener("load", function () {
    if (!enabled) return;
    var kick = function () { boot(); };
    if (root.requestIdleCallback) root.requestIdleCallback(kick, { timeout: 3000 });
    else root.setTimeout(kick, 1500);
  });

  root.RBRRender = {
    ID: ID,
    enabled: function () { return enabled && !broken; },
    setEnabled: setEnabled,
    ready: ready,
    status: status
  };
})(typeof window !== "undefined" ? window : null);
