const AGREEMENT_STEPS = [4, 8, 12];
const HEAT_CONTOURS = [0.2, 0.4, 0.6, 0.8];

const VIEWS = [
  ["combined", "All sessions combined"],
  ["single", "One session"],
  ["grid", "Sessions side by side"],
];

const STYLES = [
  ["points", "Points and hulls"],
  ["canopy", "Canopy circles"],
  ["heat", "Density heatmap"],
  ["agreement", "Agreement between sessions"],
];

const STYLE_PARAMS = {
  heat: {key: "heatBandwidth", label: "Bandwidth", min: 1, max: 8, step: 0.5, unit: "m"},
  agreement: {key: "agreeRadius", label: "Agreement radius", min: 1, max: 10, step: 0.25, unit: "m"},
};

const OSM_ATTRIBUTION = "&copy; <a href=\"https://www.openstreetmap.org/copyright\">OpenStreetMap</a> contributors";
const OSM_TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const BASEMAPS = {
  osmgrey: {label: "OpenStreetMap (grey)", url: OSM_TILES, opts: {maxNativeZoom: 19, maxZoom: 22, className: "tiles-grey", attribution: OSM_ATTRIBUTION}},
  osm: {label: "OpenStreetMap", url: OSM_TILES, opts: {maxNativeZoom: 19, maxZoom: 22, attribution: OSM_ATTRIBUTION}},
  carto: {
    label: "CARTO light (OSM data)",
    keyed: true,
    url: "https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png",
    opts: {subdomains: "abcd", maxNativeZoom: 20, maxZoom: 22, attribution: `${OSM_ATTRIBUTION} &copy; <a href="https://carto.com/attributions">CARTO</a>`},
  },
  none: {label: "None (plain)", url: null},
};

const PANEL_HTML = "<div><h2></h2><p class=\"sub\"></p></div><div class=\"params\"></div><div class=\"stats\"></div>"
  + "<div class=\"note hidden\"></div><div class=\"map placing-target\"></div><div class=\"chart hidden\"></div><div class=\"table\"></div>";

const state = {
  siteId: SITES[0].id,
  view: "combined",
  sessionIdx: 0,
  gridAlgo: "sdbscan",
  style: "points",
  basemap: "osmgrey",
  context: true,
  sync: true,
  zones: true,
  zoneRadius: ZONE_R_DEFAULT,
  heatBandwidth: 3,
  agreeRadius: CANOPY_R,
  visible: new Set(Object.keys(ALGOS)),
  params: defaultParams(),
  placing: false,
  suggestion: null,
};

const panelsEl = $("panels");
let panels = [];
let syncing = false;
let theme = readTheme();
let currentPlan = null;

function readTheme() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name) => cs.getPropertyValue(name).trim();
  return {
    surface: v("--surface"), ink: v("--ink"), ink2: v("--ink-2"), grid: v("--grid"), axis: v("--axis"),
    noise: v("--noise"), other: v("--other"), series: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => v(`--series-${i}`)),
  };
}

const currentSite = () => siteById(state.siteId);
const currentZones = () => (state.zones ? zonesFor(currentSite(), state.zoneRadius) : null);

const pct = (v) => `${v.toFixed(0)} %`;
const fmtP = (p) => (p < 0.001 ? "< 0.001" : p.toFixed(3));

const clusterColor = (label) => clusterCss(label, theme);
const agreementColor = (n) => SEQ_RAMP[AGREEMENT_STEPS[Math.min(n, 3) - 1]];
const membership = (res, label) => (label >= 0 ? `Cluster ${res.clusters[label].name}` : "Noise");
const sessionCount = (pts) => new Set(pts.map((t) => t.session)).size;

const methodRun = (panel) => ({algo: panel.algo, site: currentSite(), pts: panel.pts, ptsKey: panel.ptsKey, params: state.params[panel.algo]});

function visibleAlgos() {
  return Object.keys(ALGOS).filter((k) => state.visible.has(k) && !(state.view === "single" && ALGOS[k].kind === "test"));
}

function panelSpecs() {
  const site = currentSite();
  const bySession = (si) => ({
    pts: site.trees.filter((t) => t.session === si),
    ctx: site.trees.filter((t) => t.session !== si),
    ptsKey: `s${si}`,
  });
  if (state.view === "grid") {
    return site.sessions.map((s, si) => ({
      algo: state.gridAlgo,
      title: `S${s.no} · ${s.start.slice(5)}`,
      sub: `${s.trees.length} ${plural(s.trees.length, "tree")} · session ${s.short}`,
      ownParams: false,
      ...bySession(si),
    }));
  }
  const trees = state.view === "single" ? bySession(state.sessionIdx) : {pts: site.trees, ctx: [], ptsKey: "all"};
  return visibleAlgos().map((algo) => ({algo, title: ALGOS[algo].name, sub: ALGOS[algo].blurb, ownParams: true, ...trees}));
}

function createPanel(spec, site, view) {
  const el = document.createElement("section");
  el.className = "panel";
  el.innerHTML = PANEL_HTML;
  el.querySelector("h2").textContent = spec.title;
  el.querySelector(".sub").textContent = spec.sub;
  panelsEl.append(el);
  if (spec.ownParams) methodControls(el.querySelector(".params"), spec.algo, state.params[spec.algo], () => renderAll(spec.algo));
  else el.querySelector(".params").remove();

  const mapEl = el.querySelector(".map");
  const map = L.map(mapEl, {preferCanvas: true, renderer: L.canvas({tolerance: 6}), zoomSnap: 0.25, maxZoom: 22});
  map.createPane("heat").style.zIndex = 350;
  L.control.scale({imperial: false}).addTo(map);
  if (view) map.setView(view.center, view.zoom, {animate: false});
  else map.fitBounds(site.boundsLL(3));

  const panel = {...spec, siteId: site.id, el, map, mapEl, tiles: null, layer: L.layerGroup().addTo(map)};
  map.on("move", () => syncFrom(panel));
  map.on("click", (e) => {
    if (state.placing) placeFinalTree(site, site.fromLL(e.latlng.lat, e.latlng.lng), state.zoneRadius);
  });
  el.querySelector(".table").addEventListener("click", (e) => {
    const row = e.target.closest("tr[data-cluster]");
    if (row) suggestFor(panel, Number(row.dataset.cluster));
  });
  return panel;
}

function rebuild() {
  const view = panels.length && panels[0].siteId === state.siteId
    ? {center: panels[0].map.getCenter(), zoom: panels[0].map.getZoom()}
    : null;
  panelsEl.style.minHeight = `${panelsEl.offsetHeight}px`;
  panels.forEach((p) => p.map.remove());
  panelsEl.innerHTML = "";
  const site = currentSite();
  panels = panelSpecs().map((spec) => createPanel(spec, site, view));
  if (!panels.length) panelsEl.innerHTML = "<p class=\"empty\">No method is selected, pick some under Methods.</p>";
  applyBasemap();
  updateToolbar();
  renderAll();
  panelsEl.style.minHeight = "";
  showZoneStatus(false);
  updatePlanStatus();
}

function syncFrom(src) {
  if (!state.sync || syncing) return;
  syncing = true;
  const center = src.map.getCenter();
  const zoom = src.map.getZoom();
  panels.forEach((p) => {
    if (p !== src) p.map.setView(center, zoom, {animate: false});
  });
  syncing = false;
}

function applyBasemap() {
  const bm = BASEMAPS[state.basemap];
  const url = bm.keyed ? cartoKey() && withCartoKey(bm.url) : bm.url;
  panels.forEach((p) => {
    if (p.tiles) p.map.removeLayer(p.tiles);
    p.tiles = url ? L.tileLayer(url, bm.opts).addTo(p.map) : null;
    p.mapEl.classList.toggle("no-tiles", !url);
  });
}

function showZoneStatus(rerender) {
  $("zone-status").textContent = zoneStatusText(currentSite(), state.zoneRadius);
  if (rerender) renderAll();
}

function zoneColor({panel, site}, t, colorOutside) {
  const zones = currentZones();
  if (!zones || !(colorOutside || zones.hits.has(t))) return null;
  return zoneTreeCss(site, t, zones.hits, panel.ptsKey !== "all");
}

function treeTip(site, t, line) {
  const s = site.sessions[t.session];
  const hit = currentZones()?.hits.get(t);
  const removal = currentPlan.removed.get(t);
  return `<b>S${s.no}</b> · ${s.start}<br>Tree ${t.idx} of ${t.of}<br>${line}`
    + `${hit ? `<br><b>${zoneReason(hit)}</b>` : ""}${removal ? `<br><b>${removedReason(removal)}</b>` : ""}`;
}

const fadeIfRemoved = (t, style) => (currentPlan.removed.has(t) ? {...style, opacity: 0.35, fillOpacity: style.fillOpacity * 0.3} : style);

function treeMarker(site, t, style, tip) {
  return L.circleMarker(site.latLng(t), fadeIfRemoved(t, style)).bindTooltip(tip, {direction: "top", offset: [0, -style.radius]});
}

const filledDot = (radius, fillColor) => ({radius, color: theme.surface, weight: 2, fillColor, fillOpacity: 1});
const hollowDot = (radius, color) => ({radius, color, weight: 1.5, fillColor: theme.surface, fillOpacity: 1});

function drawContext({panel, site}) {
  if (!state.context) return;
  panel.ctx.forEach((t) => {
    L.circleMarker(site.latLng(t), {radius: 2.5, stroke: false, fillColor: theme.noise, fillOpacity: 0.5, interactive: false}).addTo(panel.layer);
  });
}

function drawZones({panel, site}) {
  const zones = currentZones();
  if (!zones || !zones.rings.length) return;
  L.polygon(zones.rings.map((ring) => ring.map(site.latLng)), {
    color: ZONE_COLOR, weight: 1.5, opacity: 0.9, fillColor: ZONE_COLOR, fillOpacity: 0.2, fillRule: "evenodd", interactive: false,
  }).addTo(panel.layer);
}

function drawRegion({panel, site}) {
  L.polygon(site.env.region.map(site.latLng), {color: theme.ink2, weight: 1, opacity: 0.7, fill: false, interactive: false}).addTo(panel.layer);
}

function drawAreas({panel, res, site}) {
  res.areas.forEach((a) => {
    const color = clusterColor(a.label);
    L.polygon(a.ring.map(site.latLng), {color, weight: 1, opacity: 0.8, fillColor: color, fillOpacity: 0.18})
      .bindTooltip(a.tip, {sticky: true})
      .addTo(panel.layer);
  });
  res.outlines.forEach((o) => {
    const color = clusterColor(o.label);
    L.polygon(o.ring.map(site.latLng), {color, weight: 1.5, opacity: 0.9, fillColor: color, fillOpacity: 0.05, interactive: false}).addTo(panel.layer);
  });
}

function drawHulls({panel, res, site}, {fillOpacity, weight, colored}) {
  res.clusters.forEach((c) => {
    const hull = Geometry.paddedHull(c.members.map((i) => panel.pts[i]), 2);
    const sum = summarize(site, panel.pts, c.members);
    const color = clusterColor(c.id);
    L.polygon(hull.map(site.latLng), {color: colored ? color : theme.ink, weight, opacity: 0.9, fillColor: color, fillOpacity})
      .bindTooltip(`<b>${c.name}</b> · ${sum.n} trees from ${sum.sessions.length} sessions<br>${sum.sessions.join(" ")}`, {sticky: true})
      .addTo(panel.layer);
    const top = hull.reduce((a, p) => (p.y > a.y ? p : a), hull[0]);
    L.marker(site.latLng(top), {
      icon: L.divIcon({className: "", html: `<span class="cl-label"><i style="background:${color}"></i>${c.name}</span>`, iconSize: [0, 0]}),
      interactive: false,
      keyboard: false,
    }).addTo(panel.layer);
  });
}

function drawTrees(ctx, {radius, fill, hollow, zoneColors}) {
  const {panel, res, site} = ctx;
  panel.pts.forEach((t, i) => {
    const label = res.labels[i];
    const zone = zoneColor(ctx, t, zoneColors);
    const style = zone || label >= 0 ? filledDot(radius, zone || fill(label)) : hollowDot(radius, hollow);
    treeMarker(site, t, style, treeTip(site, t, membership(res, label))).addTo(panel.layer);
  });
}

function drawLines({panel, res, site}) {
  (res.lines || []).forEach(([a, b]) => {
    L.polyline([site.latLng(panel.pts[a]), site.latLng(panel.pts[b])], {color: theme.ink2, weight: 1, opacity: 0.55, interactive: false}).addTo(panel.layer);
  });
}

function drawMarks({panel, res, site}) {
  (res.marks || []).forEach((m) => {
    L.marker(site.latLng(m), {icon: L.divIcon({className: "peak-mark", iconSize: [12, 12]}), keyboard: false})
      .bindTooltip(m.kind, {direction: "top"})
      .addTo(panel.layer);
  });
}

function densityImage(grid, covers) {
  const canvas = Object.assign(document.createElement("canvas"), {width: grid.cols, height: grid.rows});
  const c2d = canvas.getContext("2d");
  const img = c2d.createImageData(grid.cols, grid.rows);
  grid.v.forEach((t, k) => {
    if (t < 0.02) return;
    const cell = Geometry.gridCell(grid, k);
    if (!covers(cell.x, cell.y)) img.data.set([...densityRgb(t), Math.round(255 * Math.min(0.9, 0.25 + 0.65 * t))], k * 4);
  });
  c2d.putImageData(img, 0, 0);
  return canvas.toDataURL();
}

function finalTreePopup(site, f) {
  const el = document.createElement("div");
  el.innerHTML = `<b>Final tree ${f.name}</b><br>${esc(removedList(site, currentPlan, f))}<br>`;
  const remove = Object.assign(document.createElement("button"), {type: "button", className: "btn", textContent: "Remove final tree"});
  remove.addEventListener("click", () => removeFinalTree(site, f.index));
  el.append(remove);
  return el;
}

function drawFinalTrees({panel, site}) {
  currentPlan.finals.forEach((f) => {
    const area = L.circle(site.latLng(f), {
      radius: currentPlan.radius, color: theme.ink, weight: 1.5, dashArray: "4 4", fillColor: theme.ink, fillOpacity: 0.06, interactive: false,
    }).addTo(panel.layer);
    const marker = L.marker(site.latLng(f), {icon: L.divIcon({className: "final-mark", html: f.name, iconSize: [22, 22]}), draggable: true, keyboard: false})
      .bindTooltip(`<b>Final tree ${f.name}</b><br>${esc(removedList(site, currentPlan, f))}`, {direction: "top", offset: [0, -11]})
      .bindPopup(finalTreePopup(site, f))
      .addTo(panel.layer);
    marker.on("drag", () => area.setLatLng(marker.getLatLng()));
    marker.on("dragend", () => {
      const {lat, lng} = marker.getLatLng();
      placeFinalTree(site, site.fromLL(lat, lng), state.zoneRadius, f.index);
    });
  });
}

function drawSuggestion({panel, site}) {
  const spot = state.suggestion;
  if (!spot) return;
  L.marker(site.latLng(spot), {icon: L.divIcon({className: "suggest-mark", html: spot.cluster, iconSize: [22, 22]}), keyboard: false})
    .bindTooltip(`Suggested spot for a final tree in ${spot.cluster}, click to place it`, {direction: "top", offset: [0, -11]})
    .on("click", () => {
      state.suggestion = null;
      placeFinalTree(site, spot, state.zoneRadius);
    })
    .addTo(panel.layer);
}

function suggestFor(panel, clusterId) {
  const cluster = clusterMethod(methodRun(panel)).clusters[clusterId];
  const {spot, message} = clusterSuggestion(currentSite(), cluster, panel.pts, state.zoneRadius);
  state.suggestion = spot;
  showNotice(message);
  renderAll();
}

const STYLE_RENDERERS = {
  points(ctx) {
    drawHulls(ctx, {fillOpacity: 0.12, weight: 2, colored: true});
    drawLines(ctx);
    drawTrees(ctx, {radius: 5, fill: clusterColor, hollow: theme.noise, zoneColors: true});
  },
  canopy(ctx) {
    const {panel, res, site} = ctx;
    panel.pts.forEach((t, i) => {
      const label = res.labels[i];
      const zone = zoneColor(ctx, t, true);
      const color = zone || clusterColor(label);
      L.circle(site.latLng(t), fadeIfRemoved(t, {radius: CANOPY_R, color, weight: 1, opacity: 0.9, fillColor: color, fillOpacity: !zone && label < 0 ? 0.12 : 0.32}))
        .bindTooltip(treeTip(site, t, membership(res, label)), {sticky: true})
        .addTo(panel.layer);
      L.circleMarker(site.latLng(t), {radius: 1.5, stroke: false, fillColor: theme.ink, fillOpacity: 0.9, interactive: false}).addTo(panel.layer);
    });
    drawHulls(ctx, {fillOpacity: 0, weight: 1.5, colored: true});
  },
  heat(ctx) {
    const {panel, site} = ctx;
    const grid = relativeDensityGrid(panel.pts, site, state.heatBandwidth);
    const bounds = [site.toLL(grid.x0, grid.y0 - grid.rows * grid.res), site.toLL(grid.x0 + grid.cols * grid.res, grid.y0)];
    const covers = currentPlan.covers;
    L.imageOverlay(densityImage(grid, covers), bounds, {pane: "heat", interactive: false}).addTo(panel.layer);
    HEAT_CONTOURS.forEach((level) => {
      const segs = Geometry.contourSegments(grid, level)
        .filter(([a, b]) => !covers((a.x + b.x) / 2, (a.y + b.y) / 2))
        .map((seg) => seg.map(site.latLng));
      if (segs.length) L.polyline(segs, {color: theme.ink2, weight: 1, opacity: 0.8, interactive: false}).addTo(panel.layer);
    });
    drawHulls(ctx, {fillOpacity: 0, weight: 1.5, colored: false});
    drawTrees(ctx, {radius: 3.5, fill: () => theme.ink, hollow: theme.ink});
  },
  agreement(ctx) {
    const {panel, res, site} = ctx;
    const r = state.agreeRadius;
    const counts = agreementCounts(site.trees, panel.pts, r);
    drawHulls(ctx, {fillOpacity: 0, weight: 1.5, colored: false});
    panel.pts.forEach((t, i) => {
      const n = counts[i];
      const zone = zoneColor(ctx, t, false);
      const style = zone || n > 0 ? filledDot(5, zone || agreementColor(n)) : hollowDot(5, theme.noise);
      const line = `${membership(res, res.labels[i])} · ${n} other ${plural(n, "session")} within ${r} m`;
      treeMarker(site, t, style, treeTip(site, t, line)).addTo(panel.layer);
    });
  },
};

function renderPanel(panel) {
  if (ALGOS[panel.algo].kind === "test") {
    renderTestPanel(panel);
    return;
  }
  const site = currentSite();
  const res = clusterMethod(methodRun(panel));
  const ctx = {panel, res, site};
  panel.layer.clearLayers();
  drawContext(ctx);
  drawZones(ctx);
  if (ALGOS[panel.algo].region) drawRegion(ctx);
  drawAreas(ctx);
  STYLE_RENDERERS[state.style](ctx);
  drawMarks(ctx);
  drawFinalTrees(ctx);
  drawSuggestion(ctx);
  const sessions = sessionCount(panel.pts);
  const removed = panel.pts.filter((t) => currentPlan.removed.has(t)).length;
  panel.el.querySelector(".stats").innerHTML = `${clusterCountsHtml(res)} · ${panel.pts.length} trees from ${sessions} ${plural(sessions, "session")}`
    + `${removed ? ` · ${removed} removed by final trees` : ""}`;
  renderNote(panel);
  renderChart(panel, res);
  panel.el.querySelector(".table").innerHTML = clusterTable(site, panel.pts, res, clusterColor);
}

function methodNotes(algoKey, sessions) {
  const algo = ALGOS[algoKey];
  const minSessions = state.params.sdbscan.minSessions;
  const notes = [];
  if (algoKey === "sdbscan" && sessions < minSessions) {
    notes.push(`Only ${sessions} ${plural(sessions, "session is", "sessions are")} shown, so with min. sessions at ${minSessions} no tree can seed a cluster.`);
  }
  if (algoKey === "hdbscan" && state.style === "points") notes.push("Grey lines show the minimum spanning tree over mutual reachability distances.");
  if (algoKey === "meanshift") notes.push(`The peaks are the hilltops of the density heatmap when both use the same bandwidth, and the heatmap currently uses ${state.heatBandwidth} m.`);
  if (algo.region) notes.push(`The study area is the grey outline, all placements of the site plus ${REGION_PAD} m.`);
  if (algoKey === "kulldorff") notes.push("Significance comes from 199 random placements inside that area.");
  if (algoKey === "mctest") {
    notes.push("Random trees are placed uniformly inside the outline and keep their session membership.");
    notes.push("The space where trees can really be planted is smaller, so this comparison tends to overstate clustering.");
  }
  if (algo.heavy) notes.push("Sliders apply when released.");
  return notes;
}

function renderNote(panel) {
  const notes = methodNotes(panel.algo, sessionCount(panel.pts));
  const el = panel.el.querySelector(".note");
  el.textContent = notes.join(" ");
  el.classList.toggle("hidden", !notes.length);
}

function renderChart(panel, res) {
  const kind = ALGOS[panel.algo].chart;
  const chart = kind && Charts.build(kind, {pts: panel.pts, res, params: state.params[panel.algo], site: currentSite(), theme, colorOf: clusterColor});
  const el = panel.el.querySelector(".chart");
  el.innerHTML = "";
  el.classList.toggle("hidden", !chart);
  if (chart) Charts.append(el, chart);
}

function distanceRanges(rs, flags) {
  const out = [];
  let start = null;
  rs.forEach((r, i) => {
    if (flags[i] && start === null) start = r;
    const closes = start !== null && (!flags[i] || i === rs.length - 1);
    if (closes) {
      const end = flags[i] ? r : rs[i - 1];
      out.push(start === end ? `${start} m` : `${start} to ${end} m`);
      start = null;
    }
  });
  return out;
}

function testSummary(res, radius) {
  const c = res.chosen;
  const above = distanceRanges(res.rs, res.L.obs.map((v, i) => v > res.L.env[i].hi));
  const below = distanceRanges(res.rs, res.L.obs.map((v, i) => v < res.L.env[i].lo));
  const agreement = [
    `<b>${pct(c.obs)}</b> of trees have a tree from another session within ${radius} m.`,
    `Random placement gives ${pct(c.mean)} (95 % range ${pct(c.lo)} to ${pct(c.hi)}), p = ${fmtP(c.p)}.`,
  ];
  const ripley = [`Ripley's L test from 0.5 to 15 m: p = ${fmtP(res.L.p)}.`];
  if (above.length) ripley.push(`More clustered than random at ${above.join(", ")}.`);
  if (below.length) ripley.push(`More evenly spaced than random at ${below.join(", ")}.`);
  if (!above.length && !below.length) ripley.push("No distance stands out from random.");
  return `${agreement.join(" ")}<br>${ripley.join(" ")}`;
}

function renderTestPanel(panel) {
  const site = currentSite();
  const radius = state.params.mctest.radius;
  const res = runMethod(methodRun(panel));
  panel.layer.clearLayers();
  drawRegion({panel, site});
  panel.pts.forEach((t, i) => {
    const d = res.nearest[i];
    const style = d <= radius ? filledDot(5, theme.series[0]) : hollowDot(5, theme.noise);
    const line = Number.isFinite(d) ? `Nearest tree of another session: ${d.toFixed(1)} m` : "No tree of another session";
    treeMarker(site, t, style, treeTip(site, t, line)).addTo(panel.layer);
  });
  drawFinalTrees({panel, site});
  panel.el.querySelector(".stats").innerHTML = testSummary(res, radius);
  renderNote(panel);

  const chartEl = panel.el.querySelector(".chart");
  chartEl.innerHTML = "";
  Charts.append(chartEl, Charts.curve(theme, res.rs, res.A.obs, res.A.env, {
    yUnit: "%",
    fmt: pct,
    marker: radius,
    caption: [
      "Share of trees with a tree from another session within distance r.",
      "The blue line is observed, the shaded band is the 95 % range of random placements and the grey line their mean.",
    ],
  }));
  Charts.append(chartEl, Charts.curve(theme, res.rs, res.L.obs, res.L.env, {
    yUnit: "m",
    fmt: (v) => `${v.toFixed(2)} m`,
    caption: [
      "Ripley's L(r) minus r, which stays near zero for random placement.",
      "Above the band means more clustered than random at that distance, below means more evenly spaced.",
    ],
  }));
  chartEl.classList.remove("hidden");

  const body = res.rows.map((r) => `<tr><td>${r.r} m</td><td>${pct(r.obs)}</td><td>${pct(r.mean)}</td><td>${pct(r.lo)} to ${pct(r.hi)}</td><td>${fmtP(r.p)}</td></tr>`).join("");
  panel.el.querySelector(".table").innerHTML = "<table><thead><tr><th>Agreement radius</th><th>Observed</th><th>Random mean</th><th>95 % range</th><th>p</th></tr></thead>"
    + `<tbody>${body}</tbody></table>`;
}

function styleLegendKeys(zones) {
  const clusterKeys = zones
    ? [legendKey("Colored outlines show the clusters, labeled C1, C2 and so on by size")]
    : [legendKey(`${theme.series.slice(0, 3).map(swatch).join("")}Cluster members, labeled C1, C2 and so on by size`), legendKey(`${HOLLOW_SWATCH}Noise`)];
  const outlineKey = legendKey("Outlines and labels C1, C2 mark clusters");
  switch (state.style) {
    case "points":
      return clusterKeys;
    case "canopy":
      return [...clusterKeys, legendKey(`Circles use the ${CANOPY_R} m radius from the geojson`)];
    case "heat":
      return [
        densityRampKey("High tree density, scaled to all sessions of the site"),
        legendKey("Contours at 20, 40, 60 and 80 %"),
        legendKey(`${swatch("var(--ink)")}Cluster member`),
        legendKey(`${HOLLOW_SWATCH}Noise`),
        outlineKey,
      ];
    case "agreement":
      return [
        legendKey(`Other sessions with a tree within ${state.agreeRadius} m:`),
        legendKey(`${HOLLOW_SWATCH}none`),
        ...["1", "2", "3 or more"].map((label, i) => legendKey(`${swatch(agreementColor(i + 1))}${label}`)),
        outlineKey,
      ];
    default:
      return [];
  }
}

function renderLegend() {
  const zones = currentZones();
  const shown = new Set(panels.map((p) => p.algo));
  const keys = [
    ...(zones ? zoneLegendKeys(currentSite(), state.view !== "combined", state.zoneRadius) : []),
    ...styleLegendKeys(zones),
    ...planLegendKeys(currentPlan, "var(--ink)"),
  ];
  if (shown.has("meanshift")) {
    keys.push(legendKey("<span class=\"peak-mark\" style=\"width:12px;height:12px;display:inline-block\"></span>Density peak found by mean shift"));
  }
  if (shown.has("kulldorff")) keys.push(legendKey("Shaded circles show the significant hotspots of the Kulldorff scan"));
  if (state.context && state.view !== "combined") {
    keys.push(legendKey(`<span class="sw" style="background:${theme.noise};opacity:.5;width:6px;height:6px"></span>Other sessions`));
  }
  $("legend").innerHTML = keys.join("");
}

function renderChips() {
  const el = $("chips");
  el.innerHTML = "";
  METHOD_FAMILIES.forEach((family) => {
    const group = document.createElement("span");
    group.className = "chip-group";
    group.append(Object.assign(document.createElement("span"), {className: "lbl", textContent: family}));
    Object.entries(ALGOS).filter(([, a]) => a.family === family).forEach(([k, a]) => {
      const b = Object.assign(document.createElement("button"), {type: "button", className: "chip", textContent: a.short, title: a.blurb});
      b.setAttribute("aria-pressed", String(state.visible.has(k)));
      b.addEventListener("click", () => {
        if (state.visible.has(k)) state.visible.delete(k);
        else state.visible.add(k);
        rebuild();
      });
      group.append(b);
    });
    el.append(group);
  });
}

function styleControls() {
  const container = $("style-params");
  container.innerHTML = "";
  Object.entries(STYLE_PARAMS).forEach(([style, param]) => {
    const styleName = STYLES.find(([key]) => key === style)[1];
    const box = Object.assign(document.createElement("fieldset"), {disabled: state.style !== style, title: `Used by the ${styleName} style`});
    paramControl(box, param, () => state[param.key], (v) => {
      state[param.key] = v;
      renderAll();
    });
    container.append(box);
  });
}

function updateToolbar() {
  const site = currentSite();
  $("session-group").disabled = state.view !== "single";
  $("algo-group").disabled = state.view !== "grid";
  $("chips-group").disabled = state.view === "grid";
  $("context").disabled = state.view === "combined";
  $("session").innerHTML = site.sessions
    .map((s, i) => `<option value="${i}"${i === state.sessionIdx ? " selected" : ""}>S${s.no} · ${s.start.slice(5, 16)} · ${s.trees.length} trees · ${s.short}</option>`)
    .join("");
  methodControls($("algo-params"), state.gridAlgo, state.params[state.gridAlgo], () => renderAll(state.gridAlgo));
  renderChips();
  styleControls();
}

function renderAll(onlyAlgo) {
  currentPlan = sitePlan(currentSite());
  panels.forEach((p) => {
    if (!onlyAlgo || p.algo === onlyAlgo) renderPanel(p);
  });
  renderLegend();
}

function setSession(i) {
  const n = currentSite().sessions.length;
  state.sessionIdx = (i + n) % n;
  rebuild();
}

const updatePlanStatus = () => {
  $("plan-status").textContent = planSummaryText(currentSite());
};

function setPlacing(on) {
  state.placing = on;
  $("place-final").setAttribute("aria-pressed", String(on));
  document.body.classList.toggle("placing", on);
  updatePlanStatus();
}

function planSlider() {
  $("plan-params").innerHTML = "";
  paramControl($("plan-params"), PLAN_R_PARAM, planRadius, setPlanRadius);
}

siteSwitch($("site"), () => state.siteId, (v) => {
  state.siteId = v;
  state.sessionIdx = 0;
  state.suggestion = null;
  rebuild();
});
segmented($("view"), VIEWS, () => state.view, (v) => {
  state.view = v;
  rebuild();
});
segmented($("style"), STYLES, () => state.style, (v) => {
  state.style = v;
  updateToolbar();
  renderAll();
});
methodSelect($("algo"), state.gridAlgo, (v) => {
  state.gridAlgo = v;
  rebuild();
});
basemapSelect($("basemap"), BASEMAPS, state.basemap);
cartoKeyField($("carto-key"), () => {
  basemapSelect($("basemap"), BASEMAPS, state.basemap);
  applyBasemap();
});
$("basemap").addEventListener("change", (e) => {
  state.basemap = e.target.value;
  applyBasemap();
});
$("session").addEventListener("change", (e) => setSession(Number(e.target.value)));
$("prev").addEventListener("click", () => setSession(state.sessionIdx - 1));
$("next").addEventListener("click", () => setSession(state.sessionIdx + 1));
onCheck("context", (on) => {
  state.context = on;
  renderAll();
});
onCheck("sync", (on) => {
  state.sync = on;
});
onCheck("zones", (on) => {
  state.zones = on;
  renderAll();
});
paramControl($("zone-params"), ZONE_R_PARAM, () => state.zoneRadius, (v) => {
  state.zoneRadius = v;
  showZoneStatus(true);
});
$("place-final").addEventListener("click", () => setPlacing(!state.placing));
planSlider();
onPlanChange((external) => {
  if (external) planSlider();
  renderAll();
  updatePlanStatus();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    state.suggestion = null;
    setPlacing(false);
    renderAll();
    return;
  }
  if (state.view !== "single" || ["INPUT", "SELECT"].includes(e.target.tagName)) return;
  if (e.key === "ArrowLeft") setSession(state.sessionIdx - 1);
  if (e.key === "ArrowRight") setSession(state.sessionIdx + 1);
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  theme = readTheme();
  renderAll();
});

rememberSections();
rebuild();
loadZoneSources(() => showZoneStatus(true));
