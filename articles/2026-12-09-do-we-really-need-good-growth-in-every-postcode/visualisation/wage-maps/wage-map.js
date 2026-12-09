/* Where wages are earned vs received: 3D prism maps for Figures 1-4.
 *
 * Embed:  <div class="wm3d" data-view="gb"></div>
 *         + d3 v7, topojson-client v3, then this script (see embed/ for WordPress blocks).
 * Options (data-*): view   = gb | gse | north | midlands
 *                   src    = TopoJSON built by prep_maps.py (default: data/wages_lad08.json
 *                            next to this script)
 *                   metric = total (default) | density   (height = £ or £ per km²)
 *                   notes  = on (default) | off
 *                   intro  = on (default) | off          (grow the towers on first view)
 *                   theme  = auto (default) | light | dark
 *                            auto follows the page: dark when the background behind the
 *                            chart is dark, and it updates if the page theme changes
 *                   ramp   = heat (default) | blue
 *                   frame  = card (default) | none     (none: no card background, border or corners)
 *
 * Rendering is plain canvas 2D: an oblique orthographic view of the projected map,
 * each area extruded by its wage bill. Walls that face the viewer are drawn with
 * directional shading, and areas are painted back to front in an order worked out
 * from their shared borders, so tall towers overlap their neighbours correctly.
 */
(function () {
  'use strict';
  if (window.__wm3dLoaded) return;
  window.__wm3dLoaded = true;
  // Data sits next to this script unless a chart names its own file.
  const SCRIPT = document.currentScript && document.currentScript.src;
  const DEFAULT_SRC = SCRIPT ? new URL('data/wages_lad08.json', SCRIPT).href : 'data/wages_lad08.json';
  const d3 = window.d3, topojson = window.topojson;

  // ---------- constants ----------
  // Colour scales, low to high, each with a light- and a dark-surface version. Lightness
  // runs one way only (low values recede into the surface, high values stand out), so
  // order survives greyscale and colour-blindness; the hue turn through ECO yellow,
  // orange, pink and purple makes large gaps between areas stand out.
  const RAMPS = {
    heat: {
      light: ['#f3e8d3', '#f1db9f', '#f7bc50', '#f18426', '#e24635', '#b11b55', '#691b6e', '#33164e'],
      dark: ['#3d285c', '#682a7a', '#a62675', '#da354e', '#ef6c22', '#f5a939', '#f6d97e', '#fcf5cb'],
    },
    blue: { // the first draft's one-hue scale, kept for comparison
      light: ['#e6eef5', '#c3d9ea', '#8fbde0', '#579dd2', '#2a7cbf', '#155b9c', '#0d3d6e', '#082442'],
      dark: ['#223f5e', '#23588a', '#1c77b8', '#2098db', '#36bdf2', '#5eddfe', '#8af5ff'],
    },
  };
  // Canvas colours per surface. Walls are the top colour mixed towards `shadeTo`.
  const THEMES = {
    light: {
      nodata: '#d5dbe1', ctxFill: 'rgba(18,43,57,0.045)', ctxStroke: 'rgba(18,43,57,0.10)',
      shadow: 'rgba(18,43,57,0.20)', shadowFill: '#e8ecf0', shadeTo: [18, 43, 57],
      wall: [0.58, 0.07], foot: 'rgba(18,43,57,0.22)', edge: 'rgba(255,255,255,0.75)', edgeFlat: 'rgba(255,255,255,0.85)',
      hover: '#0063af',
    },
    dark: {
      nodata: '#3b4a56', ctxFill: 'rgba(120,150,170,0.10)', ctxStroke: 'rgba(160,185,205,0.10)',
      shadow: 'rgba(0,0,0,0.55)', shadowFill: '#0b1c27', shadeTo: [5, 14, 20],
      wall: [0.50, 0.09], foot: 'rgba(4,14,22,0.40)', edge: 'rgba(255,255,255,0.22)', edgeFlat: 'rgba(255,255,255,0.14)',
      hover: '#5ec6ec',
    },
  };
  const REGION_NAMES = {
    NE: 'North East', NW: 'North West', YH: 'Yorkshire and The Humber', EM: 'East Midlands',
    WM: 'West Midlands', EE: 'East of England', LN: 'London', SE: 'South East',
    SW: 'South West', WA: 'Wales', SC: 'Scotland',
  };
  const VIEWS = {
    // side: on wide screens, text sits alongside the map rather than above and below it.
    // drop: areas not drawn (still counted in the totals). Shetland would add ~15% to the height.
    gb: { kicker: 'Great Britain', inName: 'Great Britain', codes: null, n: 10, aspect: 1.02, mAspect: 0.98, yaw: -6,
      side: true, sideAspect: 0.76, drop: ['00RD'] },
    gse: { kicker: 'Greater South East', inName: 'the Greater South East', codes: ['LN', 'SE', 'EE'], n: 8, aspect: 0.74, mAspect: 0.98, yaw: -8 },
    north: { kicker: 'North of England', inName: 'the North of England', codes: ['NE', 'NW', 'YH'], n: 8, aspect: 0.86, mAspect: 0.98, yaw: -8 },
    midlands: { kicker: 'Midlands', inName: 'the Midlands', codes: ['EM', 'WM'], n: 8, aspect: 0.7, mAspect: 0.95, yaw: -8 },
  };
  const PITCH0 = 50;           // camera elevation above the horizon, degrees
  const TOWER = 0.36;          // tallest tower (City of London) as a share of chart width
  const LIGHT = [-0.5, 0.866]; // ground-plane light direction (from front-left)
  const REDUCED = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- formatting ----------
  function fmt(m) { // £m -> text
    if (m == null || isNaN(m)) return 'no data';
    if (m >= 1e6) return '£' + (m / 1e6).toFixed(2) + 'tn';
    if (m >= 995) return '£' + (m / 1e3).toFixed(1) + 'bn';
    return '£' + Math.round(m / 10) * 10 + 'm';
  }
  const pct = (x) => (100 * x).toFixed(1) + '%';
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const rad = (d) => d * Math.PI / 180;
  function cross(ax, ay, bx, by, cx, cy, dx, dy) { // do segments AB and CD intersect?
    const o = (px, py, qx, qy, rx, ry) => Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
    return o(ax, ay, bx, by, cx, cy) !== o(ax, ay, bx, by, dx, dy) && o(cx, cy, dx, dy, ax, ay) !== o(cx, cy, dx, dy, bx, by);
  }

  // ---------- styles (scoped, injected once) ----------
  // Light is the default, to sit on ECO's white article page. Dark applies when the page
  // behind the chart is dark, or when the embed sets data-theme="dark".
  const CSS = `
.wm3d{--bg:#ffffff;--bg2:#edf1f5;--ink:#122b39;--ink2:#43586a;--ink3:#687c8d;--accent:#0063af;--hl:#0063af;
 --rule:rgba(18,43,57,.12);--halo:rgba(255,255,255,.92);--leader:rgba(18,43,57,.38);--dot:#122b39;--dot-ring:#fff;
 --seg-bg:rgba(18,43,57,.05);--seg-on:#122b39;--seg-on-ink:#fff;--tip-bg:rgba(255,255,255,.98);--tip-shadow:rgba(18,43,57,.18);
 --card-border:#e3e8ee;
 font-family:"Circular Std",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;
 color:var(--ink);max-width:820px;margin:0 auto;-webkit-font-smoothing:antialiased;line-height:1.4;text-align:left}
.wm3d[data-mode="dark"]{--bg:#122b39;--bg2:#0c1f2b;--ink:#eef3f7;--ink2:#b4c8d8;--ink3:#7f97aa;--accent:#5ec6ec;--hl:#5ec6ec;
 --rule:rgba(180,200,216,.16);--halo:rgba(12,31,43,.85);--leader:rgba(180,200,216,.45);--dot:#eef3f7;--dot-ring:#122b39;
 --seg-bg:rgba(255,255,255,.06);--seg-on:#eef3f7;--seg-on-ink:#122b39;--tip-bg:rgba(9,24,34,.96);--tip-shadow:rgba(0,0,0,.35);
 --card-border:transparent}
.wm3d *,.wm3d *::before,.wm3d *::after{box-sizing:border-box}
.wm3d .wm-card{background:radial-gradient(120% 90% at 50% 38%,#ffffff 0%,#f7f9fb 55%,var(--bg2) 100%);
 border:1px solid var(--card-border);border-radius:12px;overflow:hidden;position:relative}
.wm3d[data-mode="dark"] .wm-card{background:radial-gradient(120% 90% at 50% 38%,#173546 0%,var(--bg) 55%,var(--bg2) 100%)}
.wm3d .wm-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:16px 18px 0;flex-wrap:wrap}
.wm3d .wm-kicker{font-size:11.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--accent);font-weight:600;margin:0}
.wm3d .wm-title{font-size:21px;font-weight:600;letter-spacing:-.01em;margin:3px 0 0;color:var(--ink);line-height:1.2}
.wm3d .wm-sub{font-size:13px;color:var(--ink2);margin:3px 0 0}
.wm3d .wm-sub b{color:var(--ink);font-weight:600}
.wm3d .wm-seg{display:inline-flex;background:var(--seg-bg);border:1px solid var(--rule);border-radius:999px;padding:3px;gap:2px;flex:none}
.wm3d .wm-seg button{all:unset;cursor:pointer;font-size:12.5px;font-weight:500;color:var(--ink2);padding:6px 13px;border-radius:999px;
 transition:background .2s,color .2s;white-space:nowrap;font-family:inherit}
.wm3d .wm-seg button:hover{color:var(--ink)}
.wm3d .wm-seg button[aria-pressed="true"]{background:var(--seg-on);color:var(--seg-on-ink);font-weight:600}
.wm3d .wm-seg button:focus-visible{outline:2px solid var(--hl);outline-offset:2px}
.wm3d .wm-stage{position:relative;width:100%;touch-action:pan-y;cursor:grab;outline:none;user-select:none;-webkit-user-select:none}
.wm3d .wm-stage.dragging{cursor:grabbing}
.wm3d .wm-stage:focus-visible{box-shadow:inset 0 0 0 2px var(--hl)}
.wm3d canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
.wm3d svg.wm-labels{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible}
.wm3d .wm-labels text{font-family:inherit;paint-order:stroke;stroke:var(--halo);stroke-width:3px;stroke-linejoin:round}
.wm3d .wm-labels .nm{font-size:13px;font-weight:600;fill:var(--ink)}
.wm3d .wm-labels .vl{font-size:11.5px;fill:var(--ink2)}
.wm3d .wm-labels path{fill:none;stroke:var(--leader);stroke-width:1}
.wm3d .wm-labels circle{fill:var(--dot);stroke:var(--dot-ring);stroke-width:1.5}
.wm3d .wm-labels g.on .nm{fill:var(--hl)}
.wm3d .wm-labels g.on path{stroke:var(--hl)}
.wm3d .wm-tip{position:absolute;z-index:5;pointer-events:none;background:var(--tip-bg);border:1px solid var(--rule);
 border-radius:8px;padding:9px 11px;font-size:12.5px;color:var(--ink2);width:max-content;max-width:250px;opacity:0;transition:opacity .12s;
 box-shadow:0 8px 24px var(--tip-shadow)}
.wm3d .wm-tip.on{opacity:1}
.wm3d .wm-tip .t{font-size:14px;font-weight:600;color:var(--ink);line-height:1.25}
.wm3d .wm-tip .r{font-size:11px;color:var(--ink3);margin-bottom:6px}
.wm3d .wm-tip table{border-collapse:collapse;width:100%}
.wm3d .wm-tip td{padding:1px 0;vertical-align:baseline}
.wm3d .wm-tip td+td{text-align:right;padding-left:12px;color:var(--ink);font-weight:600}
.wm3d .wm-tip tr.cur td:first-child{color:var(--ink)}
.wm3d .wm-tip tr.cur td+td{color:var(--hl)}
.wm3d .wm-tip .net{margin-top:6px;padding-top:6px;border-top:1px solid var(--rule);font-size:12px;line-height:1.35}
.wm3d .wm-tip .net b{color:var(--ink)}
.wm3d .wm-tip .est{margin-top:5px;font-size:11px;color:var(--ink3);line-height:1.35}
.wm3d .wm-reset{all:unset;position:absolute;right:12px;bottom:10px;font-size:12px;color:var(--ink2);cursor:pointer;
 background:var(--tip-bg);border:1px solid var(--rule);border-radius:999px;padding:5px 11px;font-family:inherit;transition:opacity .2s}
.wm3d .wm-reset:hover{color:var(--ink)}
.wm3d .wm-reset[hidden]{display:none}
.wm3d .wm-hint{position:absolute;left:14px;bottom:10px;font-size:11.5px;color:var(--ink3);pointer-events:none;transition:opacity .4s}
.wm3d .wm-hint.gone{opacity:0}
.wm3d .wm-foot{display:flex;justify-content:space-between;align-items:flex-end;gap:16px 24px;padding:4px 18px 16px;flex-wrap:wrap}
.wm3d .wm-kpi{display:flex;align-items:baseline;gap:10px;min-width:0;flex:1 1 260px}
.wm3d .wm-kpi .n{font-size:34px;line-height:1;font-weight:600;color:var(--ink);letter-spacing:-.02em;flex:none}
.wm3d .wm-kpi .t{font-size:13px;color:var(--ink2);line-height:1.35;max-width:300px}
.wm3d .wm-legend{flex:0 1 250px;min-width:200px}
.wm3d .wm-legend .lt{font-size:11.5px;color:var(--ink2);margin-bottom:4px}
.wm3d .wm-legend svg{display:block;width:100%;height:28px;overflow:visible}
.wm3d .wm-legend text{font-size:10.5px;fill:var(--ink3);font-family:inherit}
.wm3d .wm-legend line{stroke:var(--ink3)}
.wm3d .wm-notes{font-size:11.5px;color:var(--ink3);margin:8px 2px 0;line-height:1.45}
.wm3d .wm-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.wm3d.wm-side .wm-head{position:absolute;z-index:3;left:0;top:0;width:var(--side-w);flex-direction:column;
 align-items:flex-start;flex-wrap:nowrap;gap:12px;padding:18px 0 0 18px;pointer-events:none}
.wm3d.wm-side .wm-title{font-size:17.5px}
.wm3d.wm-side .wm-sub{font-size:12.5px}
.wm3d.wm-side .wm-seg{pointer-events:auto;flex-direction:column;align-items:stretch;border-radius:12px}
.wm3d.wm-side .wm-seg button{padding:6px 12px;font-size:12.5px;border-radius:9px}
.wm3d.wm-side .wm-foot{position:static;padding:0}
.wm3d.wm-side .wm-kpi{position:absolute;z-index:3;left:18px;bottom:16px;width:calc(var(--side-w) - 24px);
 flex-direction:column;align-items:flex-start;gap:6px;pointer-events:none}
.wm3d.wm-side .wm-kpi .n{font-size:32px}
.wm3d.wm-side .wm-kpi .t{font-size:12.5px}
.wm3d.wm-side .wm-legend{position:absolute;z-index:3;right:16px;top:16px;width:190px;min-width:0;flex:none;pointer-events:none}
.wm3d.wm-side .wm-hint{left:auto;right:14px}
/* data-frame="none": no card, the map sits straight on the page like ECO's other charts */
.wm3d[data-frame="none"] .wm-card{background:none;border:0;border-radius:0;overflow:visible}
.wm3d[data-frame="none"] .wm-head{padding-left:0;padding-right:0}
.wm3d[data-frame="none"] .wm-foot{padding-left:0;padding-right:0}
.wm3d[data-frame="none"].wm-side .wm-head{padding-left:0}
.wm3d[data-frame="none"].wm-side .wm-kpi{left:0}
.wm3d[data-frame="none"].wm-side .wm-legend{right:0}
.wm3d[data-frame="none"] .wm-hint{left:0}
.wm3d[data-frame="none"].wm-side .wm-hint{left:auto;right:0}
@media (max-width:560px){
 .wm3d .wm-head{padding:13px 13px 0}
 .wm3d .wm-title{font-size:18px}
 .wm3d .wm-seg{width:100%}
 .wm3d .wm-seg button{flex:1;text-align:center;padding:7px 8px}
 .wm3d .wm-foot{padding:2px 13px 13px}
 .wm3d .wm-kpi .n{font-size:28px}
 .wm3d .wm-labels .nm{font-size:11.5px}
 .wm3d .wm-labels .vl{font-size:10.5px}
}`;
  function injectCSS() {
    if (document.getElementById('wm3d-css')) return;
    const s = document.createElement('style');
    s.id = 'wm3d-css';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  // ---------- data loading + one-off geometry prep (shared between charts) ----------
  const cache = {};
  function load(src) {
    if (!cache[src]) cache[src] = d3.json(src).then(prepare);
    return cache[src];
  }

  function prepare(topo) {
    const obj = topo.objects.la;
    const geoms = obj.geometries;
    const proj = d3.geoTransverseMercator().rotate([2, 0]).scale(1).translate([0, 0]);

    // Areas: projected (planar, y down) polygons, orientation, label point.
    const feats = topojson.feature(topo, obj).features.map((f, i) => {
      const p = f.properties;
      const polys = (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates).map((poly) => {
        const rings = poly.map((ring) => {
          const a = new Float64Array(ring.length * 2);
          ring.forEach((c, j) => { const q = proj(c); a[2 * j] = q[0]; a[2 * j + 1] = q[1]; });
          return a;
        });
        return { rings, area: shoelace(rings[0]) };
      });
      polys.sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
      polys.forEach((pl) => { pl.s = Math.sign(pl.area) || 1; });
      const main = polys[0].rings[0];
      return {
        i, id: p.id, name: p.n, region: p.r, w: p.w, s: p.s, area: p.a, parent: p.p || '', flags: p.f || '',
        polys, cen: labelPoint(main), s0: polys[0].s,
      };
    });

    // Shared borders: for each pair of neighbours, the planar vector from start to end
    // of their shared arcs, in the first area's direction of travel. Which of the two is
    // "in front" for any rotation follows from this vector alone (see order()).
    const arcEnds = decodeArcEnds(topo).map((e) => [proj(e[0]), proj(e[1])]);
    const refs = geoms.map((g) => flatArcs(g.arcs));
    const nb = topojson.neighbors(geoms);
    const pairs = [];
    nb.forEach((list, a) => list.forEach((b) => {
      if (b <= a) return;
      const inB = new Set(refs[b].map((r) => (r < 0 ? ~r : r)));
      let dx = 0, dy = 0;
      refs[a].forEach((r) => {
        const k = r < 0 ? ~r : r;
        if (!inB.has(k)) return;
        const [s, e] = r < 0 ? [arcEnds[k][1], arcEnds[k][0]] : arcEnds[k];
        dx += e[0] - s[0]; dy += e[1] - s[1];
      });
      if (dx || dy) pairs.push({ a, b, dx, dy });
    }));

    let vmaxT = 0, vmaxD = 0;
    feats.forEach((f) => {
      if (f.w == null) return;
      vmaxT = Math.max(vmaxT, f.w, f.s);
      vmaxD = Math.max(vmaxD, f.w / f.area, f.s / f.area);
    });
    return { topo, feats, pairs, vmaxT, vmaxD, proj };
  }

  function shoelace(r) {
    let s = 0;
    for (let j = 0; j < r.length - 2; j += 2) s += r[j] * r[j + 3] - r[j + 2] * r[j + 1];
    return s / 2;
  }
  function labelPoint(r) { // area-weighted centroid of a ring
    let a = 0, x = 0, y = 0;
    for (let j = 0; j < r.length - 2; j += 2) {
      const c = r[j] * r[j + 3] - r[j + 2] * r[j + 1];
      a += c; x += (r[j] + r[j + 2]) * c; y += (r[j + 1] + r[j + 3]) * c;
    }
    return a ? [x / (3 * a), y / (3 * a)] : [r[0], r[1]];
  }
  function flatArcs(arcs) {
    const out = [];
    (function walk(a) { if (typeof a === 'number') out.push(a); else if (a) a.forEach(walk); })(arcs);
    return out;
  }
  function decodeArcEnds(topo) {
    const t = topo.transform;
    return topo.arcs.map((arc) => {
      let x = 0, y = 0, first = null;
      for (const p of arc) {
        if (t) { x += p[0]; y += p[1]; } else { x = p[0]; y = p[1]; }
        if (!first) first = [x, y];
      }
      const f = (q) => (t ? [q[0] * t.scale[0] + t.translate[0], q[1] * t.scale[1] + t.translate[1]] : q);
      return [f(first), f([x, y])];
    });
  }

  // ---------- one chart ----------
  function Chart(root) {
    const view = VIEWS[root.dataset.view] || VIEWS.gb;
    const metric = root.dataset.metric === 'density' ? 'density' : 'total';
    if (!root.dataset.src) root.dataset.src = DEFAULT_SRC;
    const st = {
      root, view, metric, mode: 0, modeT: 0, grow: REDUCED ? 1 : 0,
      yaw: rad(view.yaw), pitch: rad(PITCH0), hover: -1, pinned: false,
      W: 0, H: 0, dpr: 1, order: [], labels: [],
    };
    this.st = st;
    st.theme = resolveTheme(root);
    root.dataset.mode = st.theme;
    charts.push(st);
    build(st);
    load(root.dataset.src).then((data) => {
      st.data = data;
      setup(st);
      resize(st);
      observe(st);
    }).catch((err) => {
      st.stage.innerHTML = '<p style="padding:40px 20px;color:#b4c8d8;font-size:14px">The map could not be loaded.</p>';
      console.error(err);
    });
  }

  function el(tag, cls, parent, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    if (parent) parent.appendChild(e);
    return e;
  }

  function build(st) {
    const root = st.root;
    root.innerHTML = '';
    const card = el('div', 'wm-card', root);
    const head = el('div', 'wm-head', card);
    const titles = el('div', 'wm-titles', head);
    el('p', 'wm-kicker', titles, st.view.kicker);
    st.titleEl = el('p', 'wm-title', titles);
    st.subEl = el('p', 'wm-sub', titles);
    const seg = el('div', 'wm-seg', head);
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Show wages by');
    st.btns = [['Where people work', 0], ['Where people live', 1]].map(([label, m]) => {
      const b = el('button', null, seg, label);
      b.type = 'button';
      b.setAttribute('aria-pressed', m === 0 ? 'true' : 'false');
      b.addEventListener('click', () => setMode(st, m));
      return b;
    });

    st.stage = el('div', 'wm-stage', card);
    st.stage.tabIndex = 0;
    st.stage.setAttribute('role', 'img');
    st.canvas = el('canvas', null, st.stage);
    st.ctx = st.canvas.getContext('2d');
    st.svg = d3.select(st.stage).append('svg').attr('class', 'wm-labels').attr('aria-hidden', 'true');
    st.tip = el('div', 'wm-tip', st.stage);
    st.reset = el('button', 'wm-reset', st.stage, 'Reset view');
    st.reset.type = 'button';
    st.reset.hidden = true;
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    st.hint = el('div', 'wm-hint', st.stage, coarse ? 'Swipe sideways to rotate · tap an area for details' : 'Drag to rotate · hover over an area for details');

    const foot = el('div', 'wm-foot', card);
    const kpi = el('div', 'wm-kpi', foot);
    kpi.setAttribute('aria-live', 'polite');
    st.kpiN = el('span', 'n', kpi);
    st.kpiT = el('span', 't', kpi);
    const leg = el('div', 'wm-legend', foot);
    st.legEl = leg;
    st.legT = el('div', 'lt', leg);
    st.legSvg = d3.select(leg).append('svg');
    st.sr = el('div', 'wm-sr', card);
    if (st.root.dataset.notes !== 'off') st.notes = el('p', 'wm-notes', root);
  }

  function setup(st) {
    // Per-chart views of the shared features: geometry and data are read through to the
    // shared object, while screen positions, heights and label layout stay per chart.
    st.F = st.data.feats.map((f) => Object.create(f));
    const feats = st.F;
    const codes = st.view.codes;
    const drop = new Set(st.view.drop || []);
    const region = feats.filter((f) => !codes || codes.includes(f.region));
    st.items = region.filter((f) => !drop.has(f.id)).map((f) => f.i);
    const inView = new Set(st.items);
    const inRegion = new Set(region.map((f) => f.i));
    st.context = feats.filter((f) => !inRegion.has(f.i)).map((f) => f.i);
    st.pairs = st.data.pairs.filter((p) => inView.has(p.a) && inView.has(p.b));

    // Value accessors for the chosen metric.
    const dens = st.metric === 'density';
    st.val = (f, m) => {
      if (f.w == null) return null;
      const v = f.w + (f.s - f.w) * m;
      return dens ? v / f.area : v;
    };
    st.vmax = dens ? st.data.vmaxD : st.data.vmaxT;
    // Log scale, eased so ordinary districts sit at the quiet end of the ramp and the
    // big job centres take the strong colours.
    const lo = dens ? 0.5 : 250, hi = dens ? st.data.vmaxD : 50000;
    const logT = d3.scaleLog().domain([lo, hi]).range([0, 1]).clamp(true);
    st.colorT = (v) => Math.pow(logT(v), 1.3);
    st.rampName = RAMPS[st.root.dataset.ramp] ? st.root.dataset.ramp : 'heat';

    // Region outline, for the drop shadow under the prisms.
    const geoms = st.data.topo.objects.la.geometries.filter((g, i) => inView.has(i));
    st.outline = projectGeo(topojson.merge(st.data.topo, geoms), st.data.proj);

    // Labelled areas: the biggest workplace wage bills in the view.
    const ranked = region.filter((f) => f.w != null).sort((a, b) => b.w - a.w); // dropped areas still count
    st.top = ranked.slice(0, st.view.n);
    const sum = (arr, k) => arr.reduce((t, f) => t + f[k], 0);
    st.tot = { w: sum(ranked, 'w'), s: sum(ranked, 's') };
    st.topShare = { w: sum(st.top, 'w') / st.tot.w, s: sum(st.top, 's') / st.tot.s };

    st.labelSel = st.svg.selectAll('g').data(st.top).join('g').each(function (f) {
      const g = d3.select(this);
      g.append('path');
      g.append('circle').attr('r', 2.6);
      g.append('text').attr('class', 'nm').text(f.name);
      g.append('text').attr('class', 'vl');
    });
    st.labelSel.each(function (f) { f._lw = Math.max(this.querySelector('.nm').getComputedTextLength(), 40); });

    st.sr.textContent = srSummary(st);
    st.stage.setAttribute('aria-label', `3D map of ${st.view.inName}: each area is raised by its annual wage bill. ` +
      'Use the buttons above to switch between where people work and where they live; arrow keys rotate the view.');
    if (st.notes) st.notes.innerHTML = notesText(st);
    st.T = THEMES[st.theme];
    st.ramp = d3.interpolateRgbBasis(RAMPS[st.rampName][st.theme]);
    legend(st);
    text(st);
    bind(st);
  }

  function projectGeo(geom, proj) {
    const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
    return polys.map((poly) => poly.map((ring) => {
      const a = new Float64Array(ring.length * 2);
      ring.forEach((c, j) => { const q = proj(c); a[2 * j] = q[0]; a[2 * j + 1] = q[1]; });
      return a;
    }));
  }

  // ---------- view: fit, transform, paint order ----------
  function resize(st) {
    const W = st.root.clientWidth || 700;
    const narrow = W < 560;
    const side = !!st.view.side && W >= 640;
    const aspect = side ? st.view.sideAspect : narrow ? st.view.mAspect : st.view.aspect;
    const H = Math.round(clamp(W * aspect, side ? 460 : 360, side ? 640 : 820));
    st.W = W; st.H = H; st.narrow = narrow; st.side = side;
    st.sideW = Math.round(clamp(W * 0.3, 220, 270));
    st.root.classList.toggle('wm-side', side);
    st.root.style.setProperty('--side-w', st.sideW + 'px');
    st.legendBottom = side ? st.legEl.offsetTop + st.legEl.offsetHeight : 0;
    st.dpr = Math.min(window.devicePixelRatio || 1, 2);
    st.stage.style.height = H + 'px';
    st.canvas.width = Math.round(W * st.dpr);
    st.canvas.height = Math.round(H * st.dpr);
    st.unit = TOWER * Math.min(W, 820) * (narrow ? 1.15 : 1);
    viewChanged(st, true);
  }

  // Screen height (px) of an area's prism for a value.
  function hpx(st, v) {
    if (v == null) return 0;
    return (v / st.vmax) * st.unit * (Math.cos(st.pitch) / Math.cos(rad(PITCH0)));
  }

  function viewChanged(st, refit) {
    const feats = st.F;
    const cy = Math.cos(st.yaw), sy = Math.sin(st.yaw), sp = Math.sin(st.pitch);
    if (refit || st.fitYaw !== st.yaw || st.fitPitch !== st.pitch) fit(st, cy, sy, sp);
    const { k, ox, oy, cx, cyy } = st.fitv;
    const tx = (x, y) => ox + k * (cy * (x - cx) - sy * (y - cyy));
    const ty = (x, y) => oy + k * sp * (sy * (x - cx) + cy * (y - cyy));
    st.tx = tx; st.ty = ty;

    // Ground-level screen coordinates for every area drawn.
    const all = st.items.concat(st.context);
    all.forEach((i) => {
      const f = feats[i];
      f.scr = f.polys.map((pl) => pl.rings.map((r) => {
        const o = new Float32Array(r.length);
        for (let j = 0; j < r.length; j += 2) { o[j] = tx(r[j], r[j + 1]); o[j + 1] = ty(r[j], r[j + 1]); }
        return o;
      }));
      f.sx = tx(f.cen[0], f.cen[1]); f.sy = ty(f.cen[0], f.cen[1]);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      f.scr.forEach((pl) => { const r = pl[0]; for (let j = 0; j < r.length; j += 2) { x0 = Math.min(x0, r[j]); x1 = Math.max(x1, r[j]); y0 = Math.min(y0, r[j + 1]); y1 = Math.max(y1, r[j + 1]); } });
      f.bb = [x0, y0, x1, y1];
    });
    st.outlineScr = st.outline.map((poly) => poly.map((r) => {
      const o = new Float32Array(r.length);
      for (let j = 0; j < r.length; j += 2) { o[j] = tx(r[j], r[j + 1]); o[j + 1] = ty(r[j], r[j + 1]); }
      return o;
    }));
    paintBase(st);
    order(st, cy, sy);
    layoutLabels(st);
    const moved = Math.abs(st.yaw - rad(st.view.yaw)) > 0.01 || Math.abs(st.pitch - rad(PITCH0)) > 0.01;
    st.reset.hidden = !moved;
    draw(st);
  }

  // Scale and offset so the whole view, tallest towers included, fits the stage.
  function fit(st, cy, sy, sp) {
    const feats = st.F;
    const lw = st.top ? Math.max(...st.top.slice(0, 6).map((f) => f._lw)) : 80;
    const lwAll = st.top ? Math.max(...st.top.map((f) => f._lw)) : 80;
    let gL = Math.min(150, st.W * 0.19), gR = gL;
    if (st.side) { gL = st.sideW + 8; gR = clamp(lwAll + 34, 110, st.W * 0.26); } // text left, labels right
    else if (st.narrow) { gL = 6; gR = clamp(lw + 24, 70, st.W * 0.34); }
    const padT = 14, padB = 12;
    let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
    st.items.forEach((i) => {
      const f = feats[i];
      f.polys.forEach((pl) => {
        const r = pl.rings[0];
        for (let j = 0; j < r.length; j += 2) { xmin = Math.min(xmin, r[j]); xmax = Math.max(xmax, r[j]); ymin = Math.min(ymin, r[j + 1]); ymax = Math.max(ymax, r[j + 1]); }
      });
    });
    const cx = (xmin + xmax) / 2, cyy = (ymin + ymax) / 2;
    // Rotated extents, and each area's northernmost rotated point with its tallest height.
    let rx0 = Infinity, rx1 = -Infinity, ry1 = -Infinity;
    const tops = [];
    st.items.forEach((i) => {
      const f = feats[i];
      let fy0 = Infinity;
      f.polys.forEach((pl) => {
        const r = pl.rings[0];
        for (let j = 0; j < r.length; j += 2) {
          const x = cy * (r[j] - cx) - sy * (r[j + 1] - cyy);
          const y = sy * (r[j] - cx) + cy * (r[j + 1] - cyy);
          rx0 = Math.min(rx0, x); rx1 = Math.max(rx1, x); ry1 = Math.max(ry1, y); fy0 = Math.min(fy0, y);
        }
      });
      const h = Math.max(hpx(st, st.val(f, 0)), hpx(st, st.val(f, 1)));
      tops.push([fy0, h]);
    });
    const Wa = st.W - gL - gR, Ha = st.H - padT - padB;
    const top = (k) => Math.min(...tops.map(([y, h]) => k * sp * y - h));
    const span = (k) => k * sp * ry1 - top(k);
    let lo = 0, hi = Wa / (rx1 - rx0);
    if (span(hi) > Ha) { for (let n = 0; n < 40; n++) { const m = (lo + hi) / 2; if (span(m) > Ha) hi = m; else lo = m; } } else lo = hi;
    const k = lo;
    const ox = gL + (Wa - k * (rx1 - rx0)) / 2 - k * rx0;
    const oy = padT + (Ha - span(k)) / 2 - top(k);
    st.fitv = { k, ox, oy, cx, cyy };
    st.fitYaw = st.yaw; st.fitPitch = st.pitch;
  }

  // Back-to-front paint order. For two neighbours, the one whose shared border faces
  // the viewer (its outward normal points down the screen) is behind the other. Areas
  // with no constraint between them are ordered by how far back their centre sits.
  function order(st, cy, sy) {
    const feats = st.F;
    const idx = new Map(st.items.map((i, n) => [i, n]));
    const N = st.items.length;
    const out = Array.from({ length: N }, () => []);
    const indeg = new Int32Array(N);
    st.pairs.forEach((p) => {
      const a = idx.get(p.a), b = idx.get(p.b);
      const w = -feats[p.a].s0 * (cy * p.dx - sy * p.dy);
      if (Math.abs(w) < 1e-9) return;
      const [from, to] = w > 0 ? [a, b] : [b, a];
      out[from].push(to); indeg[to]++;
    });
    const depth = st.items.map((i) => feats[i].sy);
    const done = new Uint8Array(N);
    const res = [];
    for (let step = 0; step < N; step++) {
      let best = -1;
      for (let n = 0; n < N; n++) if (!done[n] && indeg[n] === 0 && (best < 0 || depth[n] < depth[best])) best = n;
      if (best < 0) { // a cycle: break it at the area furthest back
        for (let n = 0; n < N; n++) if (!done[n] && (best < 0 || depth[n] < depth[best])) best = n;
      }
      done[best] = 1; res.push(st.items[best]);
      out[best].forEach((t) => indeg[t]--);
    }
    st.order = res;
  }

  // ---------- painting ----------
  function pathRings(ctx, rings, dy) {
    rings.forEach((r) => {
      ctx.moveTo(r[0], r[1] - dy);
      for (let j = 2; j < r.length; j += 2) ctx.lineTo(r[j], r[j + 1] - dy);
      ctx.closePath();
    });
  }

  // Static layer: neighbouring context and the shadow under the view's land.
  function paintBase(st) {
    const c = st.base || (st.base = document.createElement('canvas'));
    c.width = st.canvas.width; c.height = st.canvas.height;
    const ctx = c.getContext('2d');
    ctx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
    ctx.clearRect(0, 0, st.W, st.H);
    if (st.context.length) {
      ctx.beginPath();
      st.context.forEach((i) => st.F[i].scr.forEach((pl) => pathRings(ctx, pl, 0)));
      ctx.fillStyle = st.T.ctxFill;
      ctx.fill('evenodd');
      ctx.strokeStyle = st.T.ctxStroke;
      ctx.lineWidth = 0.6;
      ctx.stroke();
    }
    ctx.save();
    ctx.beginPath();
    st.outlineScr.forEach((pl) => pathRings(ctx, pl, -3));
    ctx.shadowColor = st.T.shadow;
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = st.T.shadowFill;
    ctx.fill('evenodd');
    ctx.restore();
  }

  function colourOf(st, v) {
    return v == null ? d3.rgb(st.T.nodata) : d3.rgb(st.ramp(st.colorT(Math.max(v, 1e-9))));
  }
  // A colour in shadow: mixed towards the theme's shadow colour (f = 1 is unshaded).
  function shade(st, c, f) {
    const t = st.T.shadeTo;
    return `rgb(${Math.round(t[0] + (c.r - t[0]) * f)},${Math.round(t[1] + (c.g - t[1]) * f)},${Math.round(t[2] + (c.b - t[2]) * f)})`;
  }

  function draw(st) {
    if (!st.data || !st.order.length) return;
    const ctx = st.ctx, feats = st.F;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, st.canvas.width, st.canvas.height);
    ctx.drawImage(st.base, 0, 0);
    ctx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
    ctx.lineJoin = 'round';
    const sp = Math.sin(st.pitch);
    const lx = LIGHT[0], ly = LIGHT[1];

    for (const i of st.order) {
      const f = feats[i];
      const v = st.val(f, st.modeT);
      const h = hpx(st, v) * st.grow;
      f.h = h;
      const c = colourOf(st, v);
      const hov = st.hover === i;
      const top = hov ? d3.rgb(c).brighter(st.theme === 'dark' ? 0.35 : 0.2) : c;

      if (h > 0.35) {
        // Walls: segments whose outward normal faces the viewer, bucketed by light.
        const buckets = [new Path2D(), new Path2D(), new Path2D(), new Path2D(), new Path2D()];
        const all = new Path2D();
        f.scr.forEach((pl, pi) => {
          const s = f.polys[pi].s;
          pl.forEach((r) => {
            for (let j = 0; j < r.length - 2; j += 2) {
              const x0 = r[j], y0 = r[j + 1], x1 = r[j + 2], y1 = r[j + 3];
              const dx = x1 - x0;
              if (s * dx >= 0) continue;
              const dyg = (y1 - y0) / sp;
              const len = Math.hypot(dx, dyg) || 1;
              const nx = s * dyg / len, ny = -s * dx / len;
              const lam = Math.max(0, nx * lx + ny * ly);
              const b = Math.min(4, Math.floor(lam * 5));
              for (const p of [buckets[b], all]) {
                p.moveTo(x0, y0); p.lineTo(x1, y1); p.lineTo(x1, y1 - h); p.lineTo(x0, y0 - h); p.closePath();
              }
            }
          });
        });
        const [w0, w1] = st.T.wall;
        ctx.fillStyle = shade(st, c, w0 - 0.12);
        ctx.fill(all);
        buckets.forEach((p, b) => { ctx.fillStyle = shade(st, c, w0 + w1 * b); ctx.fill(p); });
        const g = ctx.createLinearGradient(0, f.bb[1] - h, 0, f.bb[3]);
        g.addColorStop(0, 'rgba(255,255,255,0.05)');
        g.addColorStop(1, st.T.foot);
        ctx.fillStyle = g;
        ctx.fill(all);
      }
      ctx.beginPath();
      f.scr.forEach((pl) => pathRings(ctx, pl, h));
      ctx.fillStyle = top.formatRgb();
      ctx.fill('evenodd');
      ctx.lineWidth = hov ? 1.6 : 0.55;
      ctx.strokeStyle = hov ? st.T.hover : (h > 2 ? st.T.edge : st.T.edgeFlat);
      ctx.stroke();
    }
    drawLabels(st);
  }

  // ---------- labels ----------
  // Positions are set per view (from the taller of the two modes), so labels stay put
  // when the mode changes and only the leader lines follow the towers.
  function layoutLabels(st) {
    if (!st.top) return;
    const { W, H } = st;
    const n = st.narrow ? Math.min(5, st.top.length) : st.top.length;
    const oneCol = st.narrow || st.side;
    const yTop = st.side ? st.legendBottom + 14 : 22;
    const gap = st.narrow ? 26 : 31;
    let mx0 = Infinity, mx1 = -Infinity;
    st.items.forEach((i) => { const b = st.F[i].bb; mx0 = Math.min(mx0, b[0]); mx1 = Math.max(mx1, b[2]); });
    const left = [], right = [];
    st.top.forEach((f, r) => {
      f._show = r < n;
      if (!f._show) return;
      const hmax = Math.max(hpx(st, st.val(f, 0)), hpx(st, st.val(f, 1)));
      f._ay = f.sy - hmax;
      f._ty = f._ay;
      (!oneCol && f.sx < (mx0 + mx1) / 2 ? left : right).push(f);
    });
    const place = (arr) => { // stack in a column: push down, pull back up from the bottom
      arr.sort((a, b) => a._ty - b._ty);
      arr.forEach((f, j) => { f._ly = Math.max(f._ty, j ? arr[j - 1]._ly + gap : yTop); });
      for (let j = arr.length - 1; j >= 0; j--) {
        arr[j]._ly = Math.min(arr[j]._ly, j < arr.length - 1 ? arr[j + 1]._ly - gap : H - 28);
      }
      arr.forEach((f, j) => { f._ly = Math.max(f._ly, j ? arr[j - 1]._ly + gap : yTop); });
      // Swap neighbouring labels whose leader lines would cross.
      const slots = arr.map((f) => f._ly);
      const X = arr === left ? Lx0 : Rx0;
      for (let it = 0; it < 12; it++) {
        let swapped = false;
        for (let j = 0; j + 1 < arr.length; j++) {
          const a = arr[j], b = arr[j + 1];
          if (cross(a.sx, a._ay, X, slots[j], b.sx, b._ay, X, slots[j + 1])) { arr[j] = b; arr[j + 1] = a; swapped = true; }
        }
        if (!swapped) break;
      }
      arr.forEach((f, j) => { f._ly = slots[j]; });
    };
    const lw = Math.max(40, ...left.map((f) => f._lw)), rw = Math.max(40, ...right.map((f) => f._lw));
    const Lx0 = clamp(mx0 - 16, lw + 12, W / 2 - 30);
    const Rx0 = st.narrow ? W - rw - 10 : clamp(mx1 + 16, W / 2 + (st.side ? 0 : 30), W - rw - 12);
    place(left); place(right);
    left.forEach((f) => { f._side = -1; f._lx = Lx0; });
    right.forEach((f) => { f._side = 1; f._lx = Rx0; });
  }

  function drawLabels(st) {
    if (!st.labelSel) return;
    const mode = st.modeT;
    st.labelSel.attr('display', (f) => (f._show ? null : 'none')).classed('on', (f) => f.i === st.hover)
      .each(function (f) {
        if (!f._show) return;
        const g = d3.select(this);
        const ax = f.sx, ay = f.sy - (f.h || 0);
        const x = f._lx, y = f._ly;
        const anchor = f._side < 0 ? 'end' : 'start';
        const ex = x + (f._side < 0 ? 6 : -6);
        g.select('path').attr('d', `M${ax},${ay}L${ex + (f._side < 0 ? 12 : -12)},${y - 4}L${ex},${y - 4}`);
        g.select('circle').attr('cx', ax).attr('cy', ay);
        g.select('.nm').attr('x', x).attr('y', y).attr('text-anchor', anchor);
        g.select('.vl').attr('x', x).attr('y', y + 13).attr('text-anchor', anchor).text(fmt(f.w + (f.s - f.w) * mode));
      });
  }

  // ---------- text, legend, notes ----------
  function text(st) {
    const live = st.mode === 1;
    st.titleEl.textContent = live ? 'Where wages are received' : 'Where wages are earned';
    st.subEl.innerHTML = (live ? 'Wages of people living in each area' : 'Wages paid by jobs in each area') +
      ` · <b>${fmt(live ? st.tot.s : st.tot.w)}</b> a year, 2025`;
    st.kpiT.textContent = live
      ? `of wages in ${st.view.inName} go to people living in those same ${st.top.length} areas`
      : `of wages in ${st.view.inName} are paid by jobs in its ${st.top.length} biggest workplace areas`;
    st.btns.forEach((b, m) => b.setAttribute('aria-pressed', m === st.mode ? 'true' : 'false'));
  }
  function kpiNumber(st) {
    st.kpiN.textContent = pct(st.topShare.w + (st.topShare.s - st.topShare.w) * st.modeT);
  }

  function legend(st) {
    const dens = st.metric === 'density';
    st.legT.textContent = dens ? 'Height and colour: wage bill per km²' : 'Height and colour: annual wage bill';
    const svg = st.legSvg;
    svg.selectAll('*').remove();
    const w = 250, id = 'wmg' + Math.random().toString(36).slice(2, 8);
    svg.attr('viewBox', `0 0 ${w} 28`).attr('preserveAspectRatio', 'none');
    const grad = svg.append('defs').append('linearGradient').attr('id', id);
    d3.range(0, 1.0001, 0.1).forEach((t) => grad.append('stop').attr('offset', t).attr('stop-color', st.ramp(t)));
    svg.append('rect').attr('width', w).attr('height', 8).attr('rx', 2).attr('fill', `url(#${id})`);
    const ticks = dens ? [10, 100, 1000, 10000] : [1000, 3000, 10000, 30000];
    const lab = dens ? (v) => (v >= 1000 ? '£' + v / 1000 + 'bn' : '£' + v + 'm') : (v) => fmt(v).replace('.0bn', 'bn');
    ticks.forEach((v) => {
      const x = st.colorT(v) * w;
      svg.append('line').attr('x1', x).attr('x2', x).attr('y1', 8).attr('y2', 12);
      const anchor = x < 18 ? 'start' : x > w - 18 ? 'end' : 'middle';
      svg.append('text').attr('x', anchor === 'start' ? 0 : x).attr('y', 23).attr('text-anchor', anchor).text(lab(v));
    });
  }

  function notesText(st) {
    const lad08 = /lad08/.test(st.root.dataset.src);
    const base = 'Annual wage bill = jobs × mean weekly pay × 52 (ONS ASHE 2025, tables 7.1a and 8.1a). ';
    const geo = lad08
      ? 'Shown on pre-2009 local authority boundaries: areas merged since 2009 are estimated by splitting their 2025 authority using 2010 wage-bill shares. '
      : 'Shown on 2025 local authority boundaries. ';
    return base + geo + 'Resident figures for City of London and Amber Valley are imputed. Source: ONS.';
  }

  function srSummary(st) {
    return `Largest workplace wage bills in ${st.view.inName}: ` +
      st.top.map((f) => `${f.name} ${fmt(f.w)} earned there, ${fmt(f.s)} earned by residents`).join('; ') + '.';
  }

  // ---------- tooltip ----------
  function tipHTML(st, f) {
    if (f.w == null) return `<div class="t">${f.name}</div><div class="r">No data</div>`;
    const net = f.w - f.s;
    const share = (k) => pct(f[k] / st.tot[k]);
    const cur = (m) => (st.mode === m ? ' class="cur"' : '');
    let h = `<div class="t">${f.name}</div><div class="r">${REGION_NAMES[f.region] || ''}</div><table>` +
      `<tr${cur(0)}><td>Paid by jobs here</td><td>${fmt(f.w)}</td></tr>` +
      `<tr${cur(1)}><td>Earned by residents</td><td>${fmt(f.s)}</td></tr></table>`;
    h += `<div class="net">${net >= 0
      ? `<b>Net exporter:</b> jobs here pay ${fmt(net)} more than residents earn`
      : `<b>Net importer:</b> residents earn ${fmt(-net)} more than jobs here pay`}` +
      `<br>${share(st.mode ? 's' : 'w')} of ${st.view.inName}’s total</div>`;
    if (f.flags.includes('s')) h += `<div class="est">Estimated: part of ${f.parent} since 2009, split using 2010 shares.</div>`;
    if (f.flags.includes('r')) h += '<div class="est">Resident figure imputed.</div>';
    return h;
  }

  function showTip(st, i, px, py) {
    const tip = st.tip;
    if (i < 0) { tip.classList.remove('on'); return; }
    const f = st.F[i];
    tip.innerHTML = tipHTML(st, f);
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = px + 14, y = py + 14;
    if (x + tw > st.W - 6) x = px - tw - 14;
    if (y + th > st.H - 6) y = py - th - 14;
    tip.style.left = clamp(x, 6, st.W - tw - 6) + 'px';
    tip.style.top = clamp(y, 6, st.H - th - 6) + 'px';
    tip.classList.add('on');
  }

  // Front-most area under a point. A prism covers (x, y) when the column from y down
  // to y + h at x crosses its base polygon.
  function hit(st, x, y) {
    const feats = st.F;
    for (let n = st.order.length - 1; n >= 0; n--) {
      const f = feats[st.order[n]];
      const h = f.h || 0;
      if (x < f.bb[0] || x > f.bb[2] || y < f.bb[1] - h - 1 || y > f.bb[3] + 1) continue;
      const ys = [];
      f.scr.forEach((pl) => pl.forEach((r) => {
        for (let j = 0; j < r.length - 2; j += 2) {
          const x0 = r[j], x1 = r[j + 2];
          if ((x0 <= x) !== (x1 <= x)) ys.push(r[j + 1] + (x - x0) / (x1 - x0) * (r[j + 3] - r[j + 1]));
        }
      }));
      ys.sort((a, b) => a - b);
      for (let j = 0; j + 1 < ys.length; j += 2) if (ys[j + 1] >= y && ys[j] <= y + h) return f.i;
    }
    return -1;
  }

  // ---------- interaction ----------
  function setMode(st, m) {
    if (m === st.mode) return;
    st.mode = m;
    text(st);
    tween(st, 'modeT', m, REDUCED ? 0 : 950, d3.easeCubicInOut);
    if (st.hover >= 0 && st.tip.classList.contains('on')) st.tip.innerHTML = tipHTML(st, st.F[st.hover]);
  }

  const anims = new Map();
  function tween(st, key, to, ms, ease, done) {
    const from = st[key];
    const t0 = performance.now();
    const list = anims.get(st) || {};
    list[key] = { from, to, t0, ms, ease, done };
    anims.set(st, list);
    tick();
  }
  let raf = 0;
  function tick() {
    if (raf) return;
    raf = requestAnimationFrame((now) => {
      raf = 0;
      let again = false;
      anims.forEach((list, st) => {
        let changed = false, view = false;
        Object.keys(list).forEach((key) => {
          const a = list[key];
          const t = a.ms ? clamp((now - a.t0) / a.ms, 0, 1) : 1;
          st[key] = a.from + (a.to - a.from) * a.ease(t);
          changed = true;
          if (key === 'yaw' || key === 'pitch') view = true;
          if (t >= 1) { delete list[key]; if (a.done) a.done(); } else again = true;
        });
        if (changed) {
          if (view) viewChanged(st); else draw(st);
          kpiNumber(st);
        }
        if (!Object.keys(list).length) anims.delete(st);
      });
      if (again) tick();
    });
  }

  function bind(st) {
    const stage = st.stage;
    let drag = null;
    const pos = (e) => { const r = stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const dims = () => (st.hint.classList.add('gone'));

    stage.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || e.target === st.reset) return;
      drag = { x: e.clientX, y: e.clientY, yaw: st.yaw, pitch: st.pitch, touch: e.pointerType !== 'mouse', moved: false, id: e.pointerId };
    });
    stage.addEventListener('pointermove', (e) => {
      const [x, y] = pos(e);
      if (drag && drag.id === e.pointerId) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) > 5) {
          if (drag.touch && Math.abs(dy) > Math.abs(dx)) { drag = null; return; } // let the page scroll
          drag.moved = true;
          stage.classList.add('dragging');
          try { stage.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
          st.hover = -1; showTip(st, -1); dims();
        }
        if (drag.moved) {
          st.yaw = clamp(drag.yaw + rad(dx * 0.3), rad(-75), rad(75));
          if (!drag.touch) st.pitch = clamp(drag.pitch + rad(dy * 0.25), rad(22), rad(88));
          viewChanged(st);
          return;
        }
      }
      if (st.pinned || e.pointerType !== 'mouse') return;
      const i = hit(st, x, y);
      if (i !== st.hover) { st.hover = i; draw(st); }
      showTip(st, i, x, y);
    });
    const end = (e) => {
      if (!drag) return;
      const tap = !drag.moved;
      drag = null;
      stage.classList.remove('dragging');
      if (tap && e.type === 'pointerup') {
        const [x, y] = pos(e);
        const i = hit(st, x, y);
        st.pinned = i >= 0 && e.pointerType !== 'mouse';
        st.hover = i; draw(st); showTip(st, i, x, y);
      }
    };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
    stage.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'mouse' || drag) return;
      st.hover = -1; showTip(st, -1); draw(st);
    });
    stage.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: [-6, 0], ArrowRight: [6, 0], ArrowUp: [0, -5], ArrowDown: [0, 5] }[e.key];
      if (step) {
        e.preventDefault();
        st.yaw = clamp(st.yaw + rad(step[0]), rad(-75), rad(75));
        st.pitch = clamp(st.pitch + rad(step[1]), rad(22), rad(88));
        viewChanged(st); dims();
      } else if (e.key === 'r' || e.key === 'Escape') resetView(st);
    });
    st.reset.addEventListener('click', () => resetView(st));
    let rt = 0;
    const onResize = () => { clearTimeout(rt); rt = setTimeout(() => { if (st.root.clientWidth !== st.W) resize(st); }, 60); };
    if (window.ResizeObserver) new ResizeObserver(onResize).observe(st.root);
    else window.addEventListener('resize', onResize);
  }

  function resetView(st) {
    tween(st, 'yaw', rad(st.view.yaw), 650, d3.easeCubicInOut);
    tween(st, 'pitch', rad(PITCH0), 650, d3.easeCubicInOut);
  }

  // Grow the prisms when the chart first scrolls into view.
  function observe(st) {
    kpiNumber(st);
    if (REDUCED || !window.IntersectionObserver || st.root.dataset.intro === 'off') {
      st.grow = 1; viewChanged(st, true); return;
    }
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((en) => en.isIntersecting)) return;
      io.disconnect();
      setTimeout(() => tween(st, 'grow', 1, 1700, d3.easeCubicInOut), 250);
    }, { threshold: 0.35 });
    io.observe(st.stage);
  }

  // ---------- theme ----------
  // Follow the page: dark when the nearest opaque background behind the chart is dark,
  // unless the embed forces data-theme="light" or "dark".
  const charts = [];
  function resolveTheme(root) {
    const forced = root.dataset.theme;
    if (forced === 'light' || forced === 'dark') return forced;
    for (let n = root.parentElement; n; n = n.parentElement) {
      const m = getComputedStyle(n).backgroundColor.match(/[\d.]+/g);
      if (!m || (m.length > 3 && +m[3] < 0.5)) continue;
      const lum = (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255;
      return lum < 0.45 ? 'dark' : 'light';
    }
    return 'light';
  }
  function applyTheme(st) {
    const t = resolveTheme(st.root);
    if (t === st.theme) return;
    st.theme = t;
    st.root.dataset.mode = t;
    if (!st.T) return; // not set up yet: setup() reads st.theme
    st.T = THEMES[t];
    st.ramp = d3.interpolateRgbBasis(RAMPS[st.rampName][t]);
    legend(st);
    paintBase(st);
    draw(st);
  }
  // Check soon after a change, and again once any background transition has settled.
  let themeTimers = [];
  function recheckThemes() {
    themeTimers.forEach(clearTimeout);
    themeTimers = [40, 450, 1100].map((ms) => setTimeout(() => charts.forEach(applyTheme), ms));
  }
  function watchThemes() {
    if (watchThemes.done || !window.MutationObserver) return;
    watchThemes.done = true;
    const mo = new MutationObserver(recheckThemes);
    const opts = { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] };
    mo.observe(document.documentElement, opts);
    if (document.body) mo.observe(document.body, opts);
    document.querySelectorAll('.wm3d').forEach((el) => mo.observe(el, { attributes: true, attributeFilter: ['data-theme'] }));
    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) mq.addEventListener('change', recheckThemes);
    }
  }

  // ---------- boot ----------
  function boot() {
    injectCSS();
    document.querySelectorAll('.wm3d:not([data-ready])').forEach((root) => {
      root.dataset.ready = '1';
      root._wm3d = new Chart(root);
    });
    watchThemes();
  }
  window.wm3dBoot = boot;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
