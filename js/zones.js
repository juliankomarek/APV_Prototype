const ZONE_SOURCE_FILE = "data/exclusion-zones.geojson";
const ZONE_SITE_REACH = 150;
const ZONE_R_DEFAULT = 2;
const ZONE_R_PARAM = {label: "Zone radius", min: 1, max: 6, step: 0.5, unit: "m"};
const ZONE_PAD = 40;
const ZONE_CELL = 0.5;
const ZONE_COLOR = "#e03131";
const CLEAR_COLOR = "#2f9e44";
const ZONE_KINDS = {
  building: {what: "a building", one: "building", many: "buildings"},
  tree: {what: "a tree mapped in OpenStreetMap", one: "mapped tree", many: "mapped trees"},
  fountain: {what: "a fountain", one: "fountain", many: "fountains"},
  statue: {what: "a statue or monument", one: "statue or monument", many: "statues and monuments"},
};
const STALE_STORAGE_PREFIXES = ["apv.features.", "apv.buildings.", "apv.osm.v1.", "apv.osm.v2."];

STALE_STORAGE_PREFIXES.forEach((prefix) => Object.keys(localStorage).filter((k) => k.startsWith(prefix)).forEach((k) => localStorage.removeItem(k)));

const zoneKind = (kind) => ZONE_KINDS[kind] || {what: `an area marked ${kind}`, one: `${kind} area`, many: `${kind} areas`};

const zoneEntries = new Map();

function geometryParts(g) {
  if (!g) return [];
  if (g.type === "Point") return [[g.coordinates]];
  if (g.type === "MultiPoint") return g.coordinates.map((c) => [c]);
  if (g.type === "LineString") return [g.coordinates];
  if (g.type === "MultiLineString") return g.coordinates;
  if (g.type === "Polygon") return [g.coordinates[0]];
  if (g.type === "MultiPolygon") return g.coordinates.map((polygon) => polygon[0]);
  return [];
}

function zoneSourcesBySite(geojson) {
  const bySite = new Map(SITES.map((site) => [site.id, {buildings: [], trees: [], objects: []}]));
  geojson.features.forEach(({properties, geometry}) => {
    const p = properties || {};
    const parts = geometryParts(geometry).filter((part) => part.length);
    if (!parts.length) return;
    const [lon, lat] = parts[0][0];
    const site = SITES.find((s) => s.id === p.site) || SITES.find((s) => Geometry.nearBox(s.extent, s.fromLL(lat, lon), ZONE_SITE_REACH));
    if (!site) return;
    const local = (part) => part.map(([x, y]) => site.fromLL(y, x));
    const sources = bySite.get(site.id);
    const name = p.name || "";
    const kind = p.kind || "restricted";
    if (kind === "building") {
      parts.filter((part) => part.length >= 4).forEach((part) => sources.buildings.push({ring: local(part), name, height: p.height || "", levels: p.levels || ""}));
    } else if (kind === "tree" && geometry.type === "Point") {
      sources.trees.push({...local(parts[0])[0], tags: p.tags || {}, row: Boolean(p.row)});
    } else {
      parts.forEach((part) => sources.objects.push({kind, name, pts: local(part)}));
    }
  });
  return bySite;
}

function loadZoneSources(onLoaded) {
  fetch(ZONE_SOURCE_FILE)
    .then((resp) => {
      if (!resp.ok) throw new Error(`${ZONE_SOURCE_FILE} answered with HTTP ${resp.status}`);
      return resp.json();
    })
    .then((geojson) => zoneSourcesBySite(geojson).forEach((sources, id) => zoneEntries.set(id, {sources})))
    .catch((err) => SITES.forEach((site) => zoneEntries.set(site.id, {error: err.message})))
    .then(onLoaded);
}

const zoneSources = (site) => zoneEntries.get(site.id)?.sources || null;

function zonesFor(site, radius) {
  const entry = zoneEntries.get(site.id);
  if (!entry || !entry.sources) return null;
  if (!entry.zones || entry.zones.radius !== radius) entry.zones = exclusionZones(site, entry.sources, radius);
  return entry.zones;
}

function zoneFeatures(sources) {
  const isRing = (pts) => pts.length >= 4 && pts[0].x === pts.at(-1).x && pts[0].y === pts.at(-1).y;
  return [
    ...sources.buildings.map((b) => ({kind: "building", name: b.name, pts: b.ring, area: true})),
    ...sources.trees.map((t) => ({kind: "tree", name: t.tags.species || t.tags.genus || "", pts: [{x: t.x, y: t.y}]})),
    ...sources.objects.map((o) => ({kind: o.kind, name: o.name, pts: o.pts, area: isRing(o.pts)})),
  ].filter((f) => f.pts.length).map((f) => ({...f, box: Geometry.bbox(f.pts)}));
}

function featureDistance(f, p) {
  const pts = f.pts;
  if (pts.length === 1) return Math.hypot(p.x - pts[0].x, p.y - pts[0].y);
  if (f.area && Geometry.pointInPolygon(p, pts)) return 0;
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) d = Math.min(d, Geometry.segmentDistance(p, pts[i - 1], pts[i]));
  return d;
}

function zoneHit(features, p, radius) {
  return features.reduce((best, f) => {
    if (!Geometry.nearBox(f.box, p, radius)) return best;
    const d = featureDistance(f, p);
    return d <= radius && (!best || d < best.d) ? {kind: f.kind, name: f.name, d} : best;
  }, null);
}

function distanceField(site, reach) {
  const e = site.extent;
  const res = ZONE_CELL;
  const cols = Math.ceil((e.maxX - e.minX + 2 * ZONE_PAD) / res);
  const rows = Math.ceil((e.maxY - e.minY + 2 * ZONE_PAD) / res);
  return {x0: e.minX - ZONE_PAD, y0: e.maxY + ZONE_PAD, cols, rows, res, reach, dist: new Float32Array(cols * rows).fill(reach)};
}

const cellX = (f, c) => f.x0 + (c + 0.5) * f.res;
const cellY = (f, r) => f.y0 - (r + 0.5) * f.res;
const colRange = (f, minX, maxX) => [Math.max(1, Math.floor((minX - f.x0) / f.res)), Math.min(f.cols - 2, Math.ceil((maxX - f.x0) / f.res))];
const rowRange = (f, minY, maxY) => [Math.max(1, Math.floor((f.y0 - maxY) / f.res)), Math.min(f.rows - 2, Math.ceil((f.y0 - minY) / f.res))];

function fieldOverlaps(f, box) {
  return box.maxX >= f.x0 - f.reach && box.minX <= f.x0 + f.cols * f.res + f.reach
    && box.maxY >= f.y0 - f.rows * f.res - f.reach && box.minY <= f.y0 + f.reach;
}

function stampSegment(f, a, b) {
  const far = f.reach;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const [r0, r1] = rowRange(f, Math.min(a.y, b.y) - far, Math.max(a.y, b.y) + far);
  for (let r = r0; r <= r1; r++) {
    const y = cellY(f, r);
    const ts = dy === 0 ? [0, 1] : [(y - far - a.y) / dy, (y + far - a.y) / dy].map((t) => Math.max(0, Math.min(1, t)));
    const xs = ts.map((t) => a.x + t * dx);
    const [c0, c1] = colRange(f, Math.min(...xs) - far, Math.max(...xs) + far);
    for (let c = c0; c <= c1; c++) {
      const px = cellX(f, c) - a.x;
      const py = y - a.y;
      const t = len2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy);
      const k = r * f.cols + c;
      if (d < f.dist[k]) f.dist[k] = d;
    }
  }
}

function fillRing(f, ring) {
  const b = Geometry.bbox(ring);
  const [r0, r1] = rowRange(f, b.minY, b.maxY);
  for (let r = r0; r <= r1; r++) {
    const y = cellY(f, r);
    const xs = [];
    for (let i = 1; i < ring.length; i++) {
      const p = ring[i - 1];
      const q = ring[i];
      if ((p.y > y) !== (q.y > y)) xs.push(p.x + ((y - p.y) * (q.x - p.x)) / (q.y - p.y));
    }
    xs.sort((m, n) => m - n);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const c0 = Math.max(1, Math.ceil((xs[i] - f.x0) / f.res - 0.5));
      const c1 = Math.min(f.cols - 2, Math.floor((xs[i + 1] - f.x0) / f.res - 0.5));
      for (let c = c0; c <= c1; c++) f.dist[r * f.cols + c] = 0;
    }
  }
}

function exclusionZones(site, sources, radius) {
  const features = zoneFeatures(sources);
  const field = distanceField(site, radius + 1);
  features.filter((f) => fieldOverlaps(field, f.box)).forEach((f) => {
    if (f.pts.length === 1) stampSegment(field, f.pts[0], f.pts[0]);
    for (let i = 1; i < f.pts.length; i++) stampSegment(field, f.pts[i - 1], f.pts[i]);
    if (f.area) fillRing(field, f.pts);
  });
  const {x0, y0, cols, rows, res, dist} = field;
  const grid = {x0, y0, cols, rows, res, v: dist.map((d) => -d)};
  const hits = new Map(site.trees.map((t) => [t, zoneHit(features, t, radius)]).filter(([, hit]) => hit));
  const counts = new Map(Object.keys(ZONE_KINDS).map((kind) => [kind, 0]));
  features.forEach((f) => counts.set(f.kind, (counts.get(f.kind) || 0) + 1));
  return {
    radius,
    grid,
    hits,
    features,
    rings: Geometry.chainSegments(Geometry.contourSegments(grid, -radius)).filter((ring) => ring.length >= 4),
    counts,
  };
}

function zoneMarginAt(zones, x, y) {
  const {x0, y0, cols, rows, res, v} = zones.grid;
  const fx = (x - x0) / res - 0.5;
  const fy = (y0 - y) / res - 0.5;
  const c = Math.floor(fx);
  const r = Math.floor(fy);
  if (c < 0 || r < 0 || c >= cols - 1 || r >= rows - 1) return Infinity;
  const sx = fx - c;
  const sy = fy - r;
  const at = (rr, cc) => v[rr * cols + cc];
  const top = at(r, c) * (1 - sx) + at(r, c + 1) * sx;
  const bottom = at(r + 1, c) * (1 - sx) + at(r + 1, c + 1) * sx;
  return -(top * (1 - sy) + bottom * sy) - zones.radius;
}

function zoneCheck(site, p, radius) {
  const zones = zonesFor(site, radius);
  return zones ? {checked: true, hit: zoneHit(zones.features, p, radius)} : {checked: false, hit: null};
}

function zoneReasonText(hit) {
  const what = `${zoneKind(hit.kind).what}${hit.name ? ` (${hit.name})` : ""}`;
  return hit.d === 0 ? `Inside an exclusion zone, on ${what}` : `Inside an exclusion zone, ${hit.d.toFixed(1)} m from ${what}`;
}

const zoneReason = (hit) => esc(zoneReasonText(hit));

function zoneStatusText(site, radius) {
  const entry = zoneEntries.get(site.id);
  if (!entry) return `Loading the exclusion zones from ${ZONE_SOURCE_FILE}…`;
  if (entry.error) {
    return `Exclusion zones could not be loaded: ${entry.error}. `
      + `The page has to be served over HTTP, for example with python3 -m http.server, and ${ZONE_SOURCE_FILE} is made with python3 tools/build_zones.py.`;
  }
  const {counts, hits} = zonesFor(site, radius);
  const parts = [...counts].map(([kind, count]) => `${count} ${plural(count, zoneKind(kind).one, zoneKind(kind).many)}`);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  return `Exclusion zones from ${list}, ${hits.size} of ${site.trees.length} planted trees are within ${radius} m of one.`;
}

const zoneTreeCss = (site, t, hits, single) => (hits.has(t) ? ZONE_COLOR : single ? CLEAR_COLOR : sessionCss(site, t.session));

function zoneLegendKeys(site, single, radius) {
  return [
    legendKey(`<span class="sw sq zone"></span>Exclusion zone, ${radius} m around buildings, mapped trees, fountains, statues and monuments`),
    legendKey(`${swatch(ZONE_COLOR)}Tree inside a zone`),
    single ? legendKey(`${swatch(CLEAR_COLOR)}Tree outside all zones`) : sessionRampKey(site, "trees outside all zones by session"),
  ];
}
