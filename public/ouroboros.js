/* [OUROBOROS 20261205] [TIMELINE 20261205] MOSCH Ouroboros torus + revision timeline. No external deps. */
(function () {
  'use strict';

  var SEEN_KEY = 'mosch-ouroboros-last-seen-id';
  var MAX_FPS = 30;
  var FRAME_MS = 1000 / MAX_FPS;
  var STOPS = [
    [0.00, 11, 42, 107],
    [0.35, 63, 169, 255],
    [0.70, 255, 210, 122],
    [1.00, 255, 255, 255]
  ];

  function $(id) { return document.getElementById(id); }
  function prefersReduced() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  function hash01(i, j) {
    var n = (i * 374761393 + j * 668265263) | 0;
    n = (n ^ (n >>> 13)) * 1274126177;
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  }
  function lerpColor(t, soft) {
    if (soft) t = 0.12 + t * 0.62;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    var a = STOPS[0], b = STOPS[STOPS.length - 1];
    for (var i = 0; i < STOPS.length - 1; i++) {
      if (t >= STOPS[i][0] && t <= STOPS[i + 1][0]) { a = STOPS[i]; b = STOPS[i + 1]; break; }
    }
    var u = (t - a[0]) / ((b[0] - a[0]) || 1);
    return [
      (a[1] + (b[1] - a[1]) * u) | 0,
      (a[2] + (b[2] - a[2]) * u) | 0,
      (a[3] + (b[3] - a[3]) * u) | 0
    ];
  }
  function cssRgb(c, a) {
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
  }
  function heatAt(v, tFlow, soft) {
    return lerpColor(0.5 * (1 - Math.cos(v - tFlow)), soft);
  }

  function buildMesh(nu, nv, jitter) {
    var R = 1, r = 0.38, pts = [], edges = [], seen = {};
    var i, j, u, v, rr, c, stride = nv + 1;
    for (i = 0; i <= nu; i++) {
      for (j = 0; j <= nv; j++) {
        u = (i / nu) * Math.PI * 2;
        v = (j / nv) * Math.PI * 2;
        rr = r + (jitter ? (hash01(i % nu, j % nv) - 0.5) * 0.045 : 0);
        c = R + rr * Math.cos(v);
        pts.push({ x: c * Math.cos(u), y: rr * Math.sin(v), z: c * Math.sin(u), v: v });
      }
    }
    function edge(a, b) {
      var k = a < b ? a + '_' + b : b + '_' + a;
      if (seen[k]) return;
      seen[k] = 1;
      edges.push([a, b]);
    }
    for (i = 0; i < nu; i++) {
      for (j = 0; j < nv; j++) {
        var a = i * stride + j;
        var b = (i + 1) * stride + j;
        var c2 = (i + 1) * stride + (j + 1);
        var d = i * stride + (j + 1);
        if ((i + j) % 2 === 0) {
          edge(a, b); edge(b, c2); edge(c2, a);
          edge(a, c2); edge(c2, d); edge(d, a);
        } else {
          edge(a, b); edge(b, d); edge(d, a);
          edge(b, c2); edge(c2, d); edge(d, b);
        }
      }
    }
    return { pts: pts, edges: edges };
  }

  var meshLo = buildMesh(12, 6, false);
  var meshHi = buildMesh(26, 10, true);

  function project(p, ax, ay, bob, w, h) {
    var cy = Math.cos(ax), sy = Math.sin(ax);
    var y = p.y * cy - p.z * sy;
    var z = p.y * sy + p.z * cy;
    var cx = Math.cos(ay), sx = Math.sin(ay);
    var x = p.x * cx - z * sx;
    z = p.x * sx + z * cx;
    y += bob;
    var cam = 3.15;
    var depth = z + cam;
    var s = (Math.min(w, h) * 0.92) / depth;
    return { x: w * 0.5 + x * s, y: h * 0.5 - y * s, depth: depth, v: p.v };
  }

  function drawTorus(canvas, opt) {
    if (!canvas) return;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    var w = canvas.width, h = canvas.height;
    var fine = !!opt.fine;
    var soft = !fine;
    var reduced = !!opt.reduced;
    var t = reduced ? 0 : (opt.t || 0);
    var mesh = fine ? meshHi : meshLo;
    var ax = 0.55 + (reduced ? 0 : Math.sin(t * 0.35) * 0.04);
    var ay = reduced ? 0.7 : t * 0.45;
    var bob = reduced ? 0 : Math.sin(t * 0.9) * 0.04;
    var flow = reduced ? 0 : t * 1.15;
    var i, a, b, pa, pb, mid, alpha, lw, colA, colB, k, segs;

    ctx.clearRect(0, 0, w, h);
    var g = ctx.createRadialGradient(w * 0.5, h * 0.52, w * 0.05, w * 0.5, h * 0.5, w * 0.62);
    g.addColorStop(0, 'rgba(6,10,22,0.55)');
    g.addColorStop(0.7, 'rgba(4,6,14,0.2)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    var proj = [];
    for (i = 0; i < mesh.pts.length; i++) proj[i] = project(mesh.pts[i], ax, ay, bob, w, h);

    var list = [];
    for (i = 0; i < mesh.edges.length; i++) {
      a = mesh.edges[i][0]; b = mesh.edges[i][1];
      list.push({ a: a, b: b, z: (proj[a].depth + proj[b].depth) * 0.5 });
    }
    list.sort(function (p, q) { return q.z - p.z; });

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    var baseW = fine ? 1.15 : 0.85;
    var glowW = fine ? 3.2 : 2.1;
    segs = fine ? 3 : 2;

    for (i = 0; i < list.length; i++) {
      pa = proj[list[i].a];
      pb = proj[list[i].b];
      mid = (pa.depth + pb.depth) * 0.5;
      alpha = fine ? (0.22 + 0.72 * (3.6 - mid) / 2.2) : (0.18 + 0.55 * (3.6 - mid) / 2.2);
      if (alpha < 0.06) continue;
      if (alpha > 0.95) alpha = 0.95;
      colA = heatAt(pa.v, flow, soft);
      colB = heatAt(pb.v, flow, soft);
      // faint glow pass
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.strokeStyle = cssRgb(colA, alpha * 0.22);
      ctx.lineWidth = glowW;
      ctx.stroke();
      // colored segments along the edge
      for (k = 0; k < segs; k++) {
        var t0 = k / segs, t1 = (k + 1) / segs;
        var x0 = pa.x + (pb.x - pa.x) * t0, y0 = pa.y + (pb.y - pa.y) * t0;
        var x1 = pa.x + (pb.x - pa.x) * t1, y1 = pa.y + (pb.y - pa.y) * t1;
        var u = (t0 + t1) * 0.5;
        var c = [
          (colA[0] + (colB[0] - colA[0]) * u) | 0,
          (colA[1] + (colB[1] - colA[1]) * u) | 0,
          (colA[2] + (colB[2] - colA[2]) * u) | 0
        ];
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.strokeStyle = cssRgb(c, alpha);
        ctx.lineWidth = baseW;
        ctx.stroke();
      }
    }

    if (fine) {
      for (i = 0; i < proj.length; i++) {
        a = proj[i];
        alpha = 0.35 + 0.55 * (3.6 - a.depth) / 2.2;
        if (alpha < 0.2) continue;
        ctx.beginPath();
        ctx.arc(a.x, a.y, 1.15, 0, Math.PI * 2);
        ctx.fillStyle = cssRgb(heatAt(a.v, flow, soft), Math.min(1, alpha + 0.15));
        ctx.fill();
      }
    }
  }

  function fitCanvas(c, cssW, cssH) {
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var w = Math.max(1, Math.round(cssW * dpr));
    var h = Math.max(1, Math.round(cssH * dpr));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    c.style.width = cssW + 'px';
    c.style.height = cssH + 'px';
  }

  function parseAt(at) {
    if (!at) return 0;
    if (/^\d{4}-\d{2}-\d{2}$/.test(at)) return Date.parse(at + 'T00:00:00-05:00');
    var t = Date.parse(at);
    return isNaN(t) ? 0 : t;
  }
  function fmtWhen(at) {
    if (!at) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(at)) {
      var p = at.split('-').map(Number);
      return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    }
    var d = new Date(at);
    if (isNaN(d.getTime())) return String(at);
    return d.toLocaleString('en-US', {
      timeZone: 'America/New_York',
      month: 'short', day: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit'
    }) + ' ET';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  var state = {
    open: false,
    data: { loop: { name: 'Ouroboros', cadence_days: 3 }, revisions: [] },
    selected: null,
    view: { k: 1, x: 0 },
    raf: 0,
    lastFrame: 0,
    visible: true,
    reduced: prefersReduced(),
    t0: performance.now(),
    drag: null,
    pinch: null
  };

  function newestId(revs) {
    if (!revs || !revs.length) return '';
    var best = revs[0];
    for (var i = 1; i < revs.length; i++) if (parseAt(revs[i].at) >= parseAt(best.at)) best = revs[i];
    return best.id;
  }

  function applyPulse() {
    var tog = $('ouroToggle');
    if (!tog) return;
    var id = newestId(state.data.revisions || []);
    var seen = '';
    try { seen = localStorage.getItem(SEEN_KEY) || ''; } catch (e) {}
    if (id && id !== seen) tog.classList.add('pulse');
    else tog.classList.remove('pulse');
  }
  function markSeen() {
    var id = newestId(state.data.revisions || []);
    try { if (id) localStorage.setItem(SEEN_KEY, id); } catch (e) {}
    var tog = $('ouroToggle');
    if (tog) tog.classList.remove('pulse');
  }

  function renderDots() {
    var el = $('ouroDots');
    if (!el) return;
    var revs = (state.data.revisions || []).slice().sort(function (a, b) { return parseAt(a.at) - parseAt(b.at); });
    var nid = newestId(revs);
    el.innerHTML = revs.map(function (r) {
      return '<i class="' + (r.id === nid ? 'new' : '') + '" title="' + esc(r.version + ' · ' + r.title) + '"></i>';
    }).join('');
  }

  function renderDetail(r) {
    var el = $('ouroDetail');
    if (!el) return;
    if (!r) { el.innerHTML = '<div class="k">Select a version on the timeline.</div>'; return; }
    var src = r.source === 'ouroboros' ? 'Ouroboros' : (r.source || 'manual');
    var scores = '';
    if (r.scores && typeof r.scores === 'object') {
      scores = '<div class="k">Weighted score</div><div>frequency ' + esc(r.scores.frequency) +
        ' · severity ' + esc(r.scores.severity) + ' · credibility ' + esc(r.scores.credibility) +
        (r.scores.weighted != null ? ' · weighted ' + esc(r.scores.weighted) : '') + '</div>';
    }
    var links = '';
    if (r.sources && r.sources.length) {
      links = '<div class="k">Sources</div><ul>' + r.sources.map(function (s) {
        var href = typeof s === 'string' ? s : (s.url || '');
        var lab = typeof s === 'string' ? s : (s.label || s.url || '');
        if (!href) return '<li>' + esc(lab) + '</li>';
        return '<li><a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + esc(lab) + '</a></li>';
      }).join('') + '</ul>';
    }
    el.innerHTML =
      '<div class="ouro-d-ver">' + esc(r.version) + '</div>' +
      '<div class="ouro-d-title">' + esc(r.title) + '</div>' +
      '<div class="k">' + esc(fmtWhen(r.at)) + ' · source: ' + esc(src) + '</div>' +
      '<div class="k" style="margin-top:8px">What changed</div><div>' + esc(r.changed) + '</div>' +
      '<div class="k" style="margin-top:8px">Why</div><div>' + esc(r.why || '') + '</div>' +
      scores + links;
  }

  var nodeLayout = [];
  function drawTimeline() {
    var c = $('ouroTl');
    if (!c || !state.open) return;
    var wrap = c.parentElement;
    var cssW = Math.max(160, (wrap && wrap.clientWidth) || c.clientWidth || 320);
    var cssH = 88;
    fitCanvas(c, cssW, cssH);
    var ctx = c.getContext('2d');
    var w = c.width, h = c.height, dpr = w / cssW;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    var revs = (state.data.revisions || []).slice().sort(function (a, b) { return parseAt(a.at) - parseAt(b.at); });
    if (!revs.length) return;

    var times = revs.map(function (r) { return parseAt(r.at); });
    var t0 = times[0], t1 = times[times.length - 1];
    if (t1 <= t0) t1 = t0 + 1;
    var pad = 22;
    var inner = cssW - pad * 2;
    function tx(t) { return pad + state.view.x + ((t - t0) / (t1 - t0)) * inner * state.view.k; }

    var y = 40;
    ctx.beginPath();
    ctx.moveTo(pad, y);
    ctx.lineTo(cssW - pad, y);
    ctx.strokeStyle = 'rgba(63,169,255,0.28)';
    ctx.lineWidth = 1;
    ctx.stroke();

    nodeLayout = [];
    var i, r, x, sel, xs = [];
    for (i = 0; i < revs.length; i++) xs[i] = tx(times[i]);
    var minSep = 22;
    for (var pass = 0; pass < 10; pass++) {
      for (i = 1; i < xs.length; i++) if (xs[i] < xs[i - 1] + minSep) xs[i] = xs[i - 1] + minSep;
    }
    if (xs.length && xs[xs.length - 1] > cssW - pad) {
      var overflow = xs[xs.length - 1] - (cssW - pad);
      for (i = 1; i < xs.length; i++) xs[i] -= overflow;
      if (xs.length > 1 && xs[1] < xs[0] + minSep) {
        for (i = 0; i < xs.length; i++) xs[i] = pad + (i / (xs.length - 1)) * inner;
      }
    }
    for (i = 0; i < revs.length; i++) {
      r = revs[i];
      x = xs[i];
      sel = state.selected && state.selected.id === r.id;
      nodeLayout.push({ r: r, x: x, y: y });
      ctx.beginPath();
      ctx.arc(x, y, sel ? 7 : 5, 0, Math.PI * 2);
      ctx.fillStyle = sel ? '#ffd27a' : '#3fa9ff';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = sel ? 1.4 : 0.8;
      ctx.stroke();
      // tiny diamond overlay for an icon-like node
      ctx.beginPath();
      ctx.moveTo(x, y - 3);
      ctx.lineTo(x + 3, y);
      ctx.lineTo(x, y + 3);
      ctx.lineTo(x - 3, y);
      ctx.closePath();
      ctx.fillStyle = sel ? '#fff' : 'rgba(255,255,255,0.7)';
      ctx.fill();
      ctx.font = '10px ui-sans-serif, system-ui, sans-serif';
      ctx.fillStyle = 'rgba(236,236,238,0.8)';
      ctx.textAlign = 'center';
      ctx.fillText(r.version, x, y + (i % 2 === 0 ? 20 : 32));
    }
  }

  function hitNode(cssX, cssY) {
    var best = null, bestD = 16, i, n, d;
    for (i = 0; i < nodeLayout.length; i++) {
      n = nodeLayout[i];
      d = Math.hypot(cssX - n.x, cssY - n.y);
      if (d < bestD) { bestD = d; best = n.r; }
    }
    return best;
  }

  function clampView() {
    if (state.view.k < 1) state.view.k = 1;
    if (state.view.k > 8) state.view.k = 8;
    var c = $('ouroTl');
    var w = (c && parseFloat(c.style.width)) || 320;
    var maxX = 20, minX = -((state.view.k - 1) * (w - 44) + 20);
    if (state.view.x > maxX) state.view.x = maxX;
    if (state.view.x < minX) state.view.x = minX;
  }

  function zoomAt(cssX, factor) {
    var c = $('ouroTl');
    var w = (c && parseFloat(c.style.width)) || 320;
    var pad = 22;
    var inner = w - pad * 2;
    // x = pad + view.x + u * inner * k   => keep cssX fixed
    var u = (cssX - pad - state.view.x) / (inner * state.view.k || 1);
    state.view.k *= factor;
    clampView();
    state.view.x = cssX - pad - u * inner * state.view.k;
    clampView();
    drawTimeline();
  }

  function bindTimeline() {
    var c = $('ouroTl');
    if (!c || c._ouroBound) return;
    c._ouroBound = true;
    c.addEventListener('wheel', function (e) {
      e.preventDefault();
      zoomAt(e.offsetX, e.deltaY < 0 ? 1.12 : 1 / 1.12);
    }, { passive: false });
    c.addEventListener('pointerdown', function (e) {
      c.setPointerCapture(e.pointerId);
      state.drag = { x: e.offsetX, vx: state.view.x, moved: false };
    });
    c.addEventListener('pointermove', function (e) {
      if (state.pinch && state.pinch.ids.length === 2) return;
      if (!state.drag) return;
      var dx = e.offsetX - state.drag.x;
      if (Math.abs(dx) > 3) state.drag.moved = true;
      state.view.x = state.drag.vx + dx;
      clampView();
      drawTimeline();
    });
    function endDrag(e) {
      if (state.drag && !state.drag.moved) {
        var hit = hitNode(e.offsetX, e.offsetY);
        if (hit) { state.selected = hit; renderDetail(hit); drawTimeline(); }
      }
      state.drag = null;
    }
    c.addEventListener('pointerup', endDrag);
    c.addEventListener('pointercancel', function () { state.drag = null; });

    var tips = {};
    c.addEventListener('touchstart', function (e) {
      if (e.touches.length === 2) {
        var a = e.touches[0], b = e.touches[1];
        var rec = c.getBoundingClientRect();
        state.pinch = {
          dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
          mid: ((a.clientX + b.clientX) / 2) - rec.left,
          k: state.view.k
        };
      }
    }, { passive: true });
    c.addEventListener('touchmove', function (e) {
      if (!state.pinch || e.touches.length !== 2) return;
      e.preventDefault();
      var a = e.touches[0], b = e.touches[1];
      var dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (!state.pinch.dist) return;
      zoomAt(state.pinch.mid, (dist / state.pinch.dist) * (state.pinch.k / state.view.k));
      state.pinch.dist = dist;
      state.pinch.k = state.view.k;
    }, { passive: false });
    c.addEventListener('touchend', function () { if (!this.touches || this.touches.length < 2) state.pinch = null; });
    void tips;
  }

  function setOpen(on) {
    state.open = !!on;
    var bar = $('ouroBar'), tog = $('ouroToggle'), panel = $('ouroPanel');
    if (bar) bar.classList.toggle('open', state.open);
    if (tog) tog.setAttribute('aria-expanded', state.open ? 'true' : 'false');
    if (panel) {
      if (state.open) panel.removeAttribute('hidden');
      else panel.setAttribute('hidden', '');
    }
    if (state.open) {
      markSeen();
      bindTimeline();
      if (!state.selected) {
        var revs = (state.data.revisions || []).slice().sort(function (a, b) { return parseAt(a.at) - parseAt(b.at); });
        state.selected = revs[revs.length - 1] || null;
      }
      renderDetail(state.selected);
      requestAnimationFrame(function () {
        var hero = $('ouroHero');
        if (hero) fitCanvas(hero, Math.min(180, hero.parentElement ? hero.parentElement.clientWidth : 180), 180);
        drawTimeline();
        paint(performance.now(), true);
      });
    }
  }

  function paint(now, force) {
    if (!force && document.hidden) return;
    if (!force && !state.visible) return;
    var mini = $('ouroMini'), hero = $('ouroHero');
    var t = (now - state.t0) / 1000;
    if (mini) {
      var r = mini.getBoundingClientRect();
      if (r.width && r.height) {
        fitCanvas(mini, 22, 22);
        drawTorus(mini, { fine: false, t: t, reduced: state.reduced });
      }
    }
    if (state.open && hero) {
      var hr = hero.getBoundingClientRect();
      if (hr.width && hr.height) {
        fitCanvas(hero, Math.max(80, hr.width), Math.max(80, hr.height));
        drawTorus(hero, { fine: true, t: t, reduced: state.reduced });
      }
    }
  }

  function loop(now) {
    state.raf = requestAnimationFrame(loop);
    if (document.hidden || !state.visible) return;
    if (state.reduced) {
      if (!state._staticDrawn) { paint(now, true); state._staticDrawn = true; }
      return;
    }
    if (now - state.lastFrame < FRAME_MS) return;
    state.lastFrame = now;
    paint(now, false);
  }

  async function loadRevisions() {
    try {
      var r = await fetch('/revisions.json', { cache: 'no-store' });
      if (r.ok) return await r.json();
    } catch (e) {}
    var el = $('mosh-revisions-fallback') || $('mosch-revisions-fallback');
    if (el) {
      try { return JSON.parse(el.textContent); } catch (e2) {}
    }
    return { loop: { name: 'Ouroboros', cadence_days: 3, status: 'planned' }, revisions: [] };
  }

  function onKey(e) {
    if (e.key === 'Escape' && state.open) setOpen(false);
  }
  function onPointer(e) {
    if (!state.open) return;
    var bar = $('ouroBar');
    if (bar && !bar.contains(e.target)) setOpen(false);
  }

  async function init() {
    var bar = $('ouroBar');
    if (!bar) return;
    state.reduced = prefersReduced();
    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      var onMq = function () { state.reduced = mq.matches; state._staticDrawn = false; paint(performance.now(), true); };
      if (mq.addEventListener) mq.addEventListener('change', onMq);
      else if (mq.addListener) mq.addListener(onMq);
    }
    state.data = await loadRevisions();
    if (!state.data.revisions) state.data.revisions = [];
    renderDots();
    applyPulse();
    var cap = $('ouroCaption');
    if (cap) {
      var days = (state.data.loop && state.data.loop.cadence_days) || 3;
      cap.textContent = 'Ouroboros timeline · future entries every ' + days + ' days';
    }
    var tog = $('ouroToggle');
    if (tog) tog.addEventListener('click', function () { setOpen(!state.open); });
    var close = $('ouroClose');
    if (close) close.addEventListener('click', function (e) { e.stopPropagation(); setOpen(false); });
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    window.addEventListener('resize', function () { if (state.open) drawTimeline(); state._staticDrawn = false; });
    if (typeof IntersectionObserver === 'function') {
      var io = new IntersectionObserver(function (ents) {
        state.visible = !!(ents[0] && ents[0].isIntersecting);
        if (state.visible) state._staticDrawn = false;
      });
      io.observe(bar);
    }
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { state._staticDrawn = false; paint(performance.now(), true); }
    });
    var mini = $('ouroMini');
    if (mini) fitCanvas(mini, 22, 22);
    paint(performance.now(), true);
    state.raf = requestAnimationFrame(loop);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
