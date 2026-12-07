const PLAN_STORAGE = "apv.plan";
const PLAN_R_DEFAULT = 5;
const PLAN_R_PARAM = {label: "Area of effect", min: 1, max: 15, step: 0.5, unit: "m"};
const PLAN_AREA_CELL = 0.25;
const PLAN_AREA_COLOR = "#82c91e";
const PLAN_AREA_OPACITY = 0.35;

const planListeners = [];
let planStore = readPlan();

function readPlan() {
  const empty = {radius: PLAN_R_DEFAULT, sites: {}};
  try {
    const stored = JSON.parse(localStorage.getItem(PLAN_STORAGE));
    return stored && typeof stored.radius === "number" && stored.sites ? stored : empty;
  } catch {
    return empty;
  }
}

const notifyPlan = (external) => planListeners.forEach((listener) => listener(external));
const onPlanChange = (listener) => planListeners.push(listener);

function changePlan(update) {
  update(planStore);
  localStorage.setItem(PLAN_STORAGE, JSON.stringify(planStore));
  notifyPlan(false);
}

window.addEventListener("storage", (e) => {
  if (e.key !== PLAN_STORAGE) return;
  planStore = readPlan();
  notifyPlan(true);
});

const planRadius = () => planStore.radius;
const setPlanRadius = (radius) => changePlan((stored) => {
  stored.radius = radius;
});

const storedFinals = (stored, site) => stored.sites[site.id] || (stored.sites[site.id] = []);
const roundCoord = (v) => Math.round(v * 1e7) / 1e7;

function storedPoint(site, p) {
  const [lat, lon] = site.latLng(p);
  return {lat: roundCoord(lat), lon: roundCoord(lon)};
}

function checkPlacement(site, p, zoneRadius) {
  const {checked, hit} = zoneCheck(site, p, zoneRadius);
  if (hit) return {ok: false, message: `${zoneReasonText(hit)}, so no final tree can be placed there.`};
  return {ok: true, message: checked ? "" : "The exclusion zones could not be checked, so this final tree may stand inside one."};
}

function placeFinalTree(site, p, zoneRadius, index = -1) {
  const check = checkPlacement(site, p, zoneRadius);
  showNotice(check.message);
  if (!check.ok) {
    notifyPlan(false);
    return;
  }
  changePlan((stored) => {
    const finals = storedFinals(stored, site);
    if (index < 0) finals.push(storedPoint(site, p));
    else finals[index] = storedPoint(site, p);
  });
}

function removeFinalTree(site, index) {
  changePlan((stored) => storedFinals(stored, site).splice(index, 1));
}

function sitePlan(site, zoneRadius) {
  const radius = planStore.radius;
  const finals = (planStore.sites[site.id] || []).map(({lat, lon}, index) => ({...site.fromLL(lat, lon), lat, lon, index, name: `F${index + 1}`}));
  const zones = zonesFor(site, zoneRadius);
  const reach = (x, y) => finals.reduce((most, f) => Math.max(most, radius - Math.hypot(x - f.x, y - f.y)), -Infinity);
  const coverAt = zones ? (x, y) => Math.min(reach(x, y), zoneMarginAt(zones, x, y)) : reach;
  const removed = new Map();
  site.trees.forEach((t) => {
    if (zones?.hits.has(t)) return;
    const nearest = finals.reduce((best, f) => {
      const d = Math.hypot(t.x - f.x, t.y - f.y);
      return d <= radius && (!best || d < best.d) ? {final: f, d} : best;
    }, null);
    if (nearest) removed.set(t, nearest);
  });
  return {
    radius,
    finals,
    removed,
    coverAt,
    covers: (x, y) => coverAt(x, y) > 0,
    removedBy: (f) => site.trees.filter((t) => removed.get(t)?.final === f),
  };
}

function planAreaImage(plan) {
  if (!plan.finals.length) return null;
  const res = PLAN_AREA_CELL;
  const pad = plan.radius + res;
  const b = Geometry.bbox(plan.finals);
  const x0 = b.minX - pad;
  const y0 = b.maxY + pad;
  const cols = Math.ceil((b.maxX - b.minX + 2 * pad) / res);
  const rows = Math.ceil((b.maxY - b.minY + 2 * pad) / res);
  const canvas = Object.assign(document.createElement("canvas"), {width: cols, height: rows});
  const c2d = canvas.getContext("2d");
  const img = c2d.createImageData(cols, rows);
  const [red, green, blue] = hexToRgb(PLAN_AREA_COLOR);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const alpha = Math.max(0, Math.min(1, plan.coverAt(x0 + (c + 0.5) * res, y0 - (r + 0.5) * res) / res + 0.5));
      if (alpha > 0) img.data.set([red, green, blue, Math.round(alpha * 255)], (r * cols + c) * 4);
    }
  }
  c2d.putImageData(img, 0, 0);
  return {canvas, x0, y0, cols, rows, res};
}

function clusterSuggestion(site, cluster, pts, zoneRadius) {
  const members = cluster.members.map((i) => pts[i]);
  const cx = mean(members.map((t) => t.x));
  const cy = mean(members.map((t) => t.y));
  const free = members.filter((t) => !zoneCheck(site, t, zoneRadius).hit);
  if (!free.length) return {spot: null, message: `All trees of ${cluster.name} are inside an exclusion zone, so there is no suggested spot.`};
  const distance = (t) => Math.hypot(t.x - cx, t.y - cy);
  const best = free.reduce((a, t) => (distance(t) < distance(a) ? t : a));
  return {
    spot: {x: best.x, y: best.y, cluster: cluster.name},
    message: `The suggested spot for ${cluster.name} is its tree closest to the center outside all exclusion zones, click it to place a final tree.`,
  };
}

const uncoveredRuns = (line, covers) => line
  .reduce((runs, p) => {
    if (!covers(p.x, p.y)) runs.at(-1).push(p);
    else if (runs.at(-1).length) runs.push([]);
    return runs;
  }, [[]])
  .filter((run) => run.length >= 2);

const removedReason = (removal) => `Removed by final tree ${removal.final.name}, ${removal.d.toFixed(1)} m away`;

function removedList(site, plan, f) {
  const trees = plan.removedBy(f);
  if (!trees.length) return "Removes no planted tree.";
  const names = trees.map((t) => `S${site.sessions[t.session].no} tree ${t.idx}`).join(", ");
  return `Removes ${trees.length} planted ${plural(trees.length, "tree")}: ${names}.`;
}

function planSummaryText(site, zoneRadius) {
  const {finals, removed, radius} = sitePlan(site, zoneRadius);
  if (!finals.length) return "No final trees placed yet.";
  return `${finals.length} final ${plural(finals.length, "tree")} with a ${radius} m area of effect remove ${removed.size} of ${site.trees.length} planted trees.`;
}

function planLegendKeys(plan, finalCss) {
  if (!plan.finals.length) return [];
  return [
    legendKey(`<span class="sw final" style="background:${finalCss}"></span>Final tree, removes the planted trees in its planting area`),
    legendKey(`<span class="sw sq" style="background:${PLAN_AREA_COLOR};opacity:${PLAN_AREA_OPACITY}"></span>Planting area, ${plan.radius} m around final trees and cut at exclusion zones`),
    legendKey("<span class=\"sw\" style=\"background:var(--noise);opacity:.35\"></span>Removed planted tree, faded"),
  ];
}
