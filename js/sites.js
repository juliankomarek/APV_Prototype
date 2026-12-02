const DEG = Math.PI / 180;
const EARTH_R = 6371008.8;
const CANOPY_R = 3.25;
const REGION_PAD = 3;
const DENSITY_CELL = 0.5;

const parseTime = (s) => new Date(s.replace(" ", "T")).getTime();
const mean = (values) => values.reduce((s, v) => s + v, 0) / values.length;

function buildSite(site) {
  const coords = site.sessions.flatMap((s) => s.trees);
  const lat0 = mean(coords.map((c) => c[0]));
  const lon0 = mean(coords.map((c) => c[1]));
  const kx = EARTH_R * DEG * Math.cos(lat0 * DEG);
  const ky = EARTH_R * DEG;
  const fromLL = (lat, lon) => ({x: (lon - lon0) * kx, y: (lat - lat0) * ky});
  const toLL = (x, y) => [lat0 + y / ky, lon0 + x / kx];

  const t0 = parseTime(site.sessions[0].start);
  const sessions = site.sessions.map((s, i) => ({
    ...s, no: i + 1, short: s.id.slice(0, 8), time: s.start.slice(11, 16), t: (parseTime(s.start) - t0) / 60000,
  }));
  const trees = sessions.flatMap((s, si) => s.trees.map(([lat, lon], ti) => ({
    lat, lon, ...fromLL(lat, lon), session: si, t: s.t, idx: ti + 1, of: s.trees.length,
  })));
  const extent = Geometry.bbox(trees);
  const region = Geometry.paddedHull(trees, REGION_PAD);
  return {
    ...site,
    sessions,
    trees,
    extent,
    env: {region, area: Geometry.polygonArea(region), cells: Geometry.gridInPolygon(region, 0.5)},
    toLL,
    fromLL,
    latLng: (p) => toLL(p.x, p.y),
    boundsLL: (pad) => [toLL(extent.minX - pad, extent.minY - pad), toLL(extent.maxX + pad, extent.maxY + pad)],
  };
}

const SITES = APV_DATA.sites.map(buildSite);
const siteById = (id) => SITES.find((s) => s.id === id);

function kdeAt(pts, x, y, h) {
  const h2 = 2 * h * h;
  const reach = (4 * h) ** 2;
  return pts.reduce((s, p) => {
    const d2 = (x - p.x) ** 2 + (y - p.y) ** 2;
    return d2 < reach ? s + Math.exp(-d2 / h2) : s;
  }, 0);
}

function kdeGrid(pts, site, h, res = DENSITY_CELL) {
  const e = site.extent;
  const pad = 10;
  const x0 = e.minX - pad;
  const y0 = e.maxY + pad;
  const cols = Math.ceil((e.maxX - e.minX + 2 * pad) / res);
  const rows = Math.ceil((e.maxY - e.minY + 2 * pad) / res);
  const v = new Float32Array(cols * rows);
  let max = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const s = kdeAt(pts, x0 + (c + 0.5) * res, y0 - (r + 0.5) * res, h);
      v[r * cols + c] = s;
      if (s > max) max = s;
    }
  }
  return {x0, y0, cols, rows, res, v, max};
}

const densityPeakCache = new Map();

function densityPeak(site, bandwidth) {
  const key = `${site.id}|${bandwidth}`;
  if (!densityPeakCache.has(key)) densityPeakCache.set(key, kdeGrid(site.trees, site, bandwidth).max || 1);
  return densityPeakCache.get(key);
}

function relativeDensityGrid(pts, site, bandwidth) {
  const peak = densityPeak(site, bandwidth);
  const grid = kdeGrid(pts, site, bandwidth);
  return {...grid, v: grid.v.map((v) => Math.min(1, v / peak))};
}

function agreementCounts(allTrees, pts, radius) {
  return pts.map((p) => new Set(allTrees
    .filter((q) => q.session !== p.session && Math.hypot(q.x - p.x, q.y - p.y) <= radius)
    .map((q) => q.session)).size);
}
