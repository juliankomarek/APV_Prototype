import * as THREE from "three";
import {OrbitControls} from "three/addons/controls/OrbitControls.js";
import {Line2} from "three/addons/lines/Line2.js";
import {LineGeometry} from "three/addons/lines/LineGeometry.js";
import {LineMaterial} from "three/addons/lines/LineMaterial.js";
import {CSS2DObject, CSS2DRenderer} from "three/addons/renderers/CSS2DRenderer.js";

const PALETTE = {
  series: ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"],
  other: "#666666",
  noise: "#9c9c9c",
};
const INK_COLOR = "#191919";
const FINAL_COLOR = INK_COLOR;
const TRUNK_COLOR = "#7a6a58";
const TRUNK_H = 2.5;
const CROWN_H = 5;
const SURROUND_PAD = 150;
const TILE_ZOOM = 18;
const TILE_SIZE = 256;
const OSM_CREDIT = "© OpenStreetMap contributors";
const GROUND_Y = -0.2;
const ZONE_FILL_Y = 0.01;
const ZONE_FILL_OPACITY = 0.3;
const ZONE_LINE_Y = 0.1;
const DENSITY_OPACITY = 0.7;
const OSM_TREE_CROWN_COLOR = "#8fae86";
const OSM_TREE_TRUNK_COLOR = "#8b7d6b";
const OSM_TREE_HEIGHT = 8;
const OSM_TREE_CROWN = 5;
const ASSUMED_BUILDING_HEIGHT = 10;
const CONTOUR_LEVELS = Array.from({length: 9}, (_, i) => (i + 1) / 10);
const INDEX_CONTOUR = 0.5;
const CLICK_TOLERANCE = 4;
const TEMP_CELL = 1;
const TEMP_PAD = 10;
const TEMP_BAR_W = 0.15;
const TEMP_BAR_H = 1;
const TEMP_MIN = 25;
const TEMP_MAX = 33;
const TEMP_RAMP = ["#2c7bb6", "#abd9e9", "#ffffbf", "#fdae61", "#d7191c"];
const TEMP_BAR_MODES = [
  ["off", "Off"],
  ["planting", "Planting areas"],
  ["all", "Everywhere"],
];
const COIN_R = 0.4;
const COIN_H = 0.08;
const COIN_Y = 0.03;
const COIN_RAMP = ["#8ce99a", "#51cf66", "#37b24d", "#2b8a3e", "#1e6b30", "#134a20"];
const WALL_SHADE = 0.8;
const WALL_MIN_T = 0.01;
const PLAN_AREA_Y = 0.02;
const HELP_TEXT = "Click a tree, building, cluster shape or temperature bar for details. "
  + "Drag to orbit, right drag or Shift and drag to pan, scroll to zoom, double-click a spot to orbit around it. "
  + "Drag a final tree to move it, and click a cluster row above to get a suggested spot for one.";

const MODES = [
  ["density", "Density landscape"],
  ["scene", "Scene with buildings"],
];

const COLOR_BY = [
  ["cluster", "Cluster"],
  ["session", "Session"],
];

const TREE_TAGS = [
  ["species", "Species"],
  ["species:de", "Species (German)"],
  ["genus", "Genus"],
  ["taxon", "Taxon"],
  ["leaf_type", "Leaf type"],
  ["leaf_cycle", "Leaf cycle"],
  ["height", "Height"],
  ["diameter_crown", "Crown diameter"],
  ["circumference", "Trunk circumference"],
  ["denotation", "Denotation"],
  ["start_date", "Planted"],
];

const IMAGERY = {
  osm: {label: "OpenStreetMap", url: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`, credit: OSM_CREDIT},
  carto: {
    label: "CARTO light (OSM data)",
    keyed: true,
    url: (z, x, y) => withCartoKey(`https://${"abcd"[(x + y) % 4]}.basemaps.cartocdn.com/light_all/${z}/${x}/${y}.png`),
    credit: `${OSM_CREDIT}, © CARTO`,
  },
  none: {label: "None (plain)", url: null, credit: OSM_CREDIT},
};

const DENSITY_PARAMS = [
  {key: "bandwidth", label: "Bandwidth", min: 1, max: 8, step: 0.5, unit: "m"},
  {key: "densityHeight", label: "Peak height", min: 0, max: 40, step: 0.25, unit: "m"},
];

const MODE_NOTES = {
  scene: () => [
    `Crowns have the ${CANOPY_R} m canopy radius from the geojson.`,
    `Tree height is assumed at ${TRUNK_H + CROWN_H} m, since the logs do not contain it.`,
    "Cluster shapes rise 1 m for every session that contributed a tree.",
  ],
  density: () => [
    `Surface height and color show tree density with a ${state.bandwidth} m bandwidth.`,
    "Both are scaled to the densest spot of all sessions together, so single sessions can be compared with each other.",
    `Contour lines mark every 10 % of that peak, the thicker one ${INDEX_CONTOUR * 100} %.`,
    "Planted trees lie on the ground as coins, shaded green by session.",
    "Where a planting area cuts into the landscape, a wall closes the cut.",
  ],
};

const state = {
  siteId: SITES[0].id,
  mode: "density",
  algo: "sdbscan",
  params: defaultParams(),
  imagery: "osm",
  hulls: true,
  tempBars: "planting",
  coins: true,
  zones: true,
  colorBy: "cluster",
  session: -1,
  zoneRadius: ZONE_R_DEFAULT,
  bandwidth: 3,
  densityHeight: 15,
  placing: false,
  suggestion: null,
};

const currentSite = () => siteById(state.siteId);
const clusterColor = (label) => clusterCss(label, PALETTE);
const activeZones = () => (state.zones ? zonesFor(currentSite(), state.zoneRadius) : null);
const singleSession = () => state.session >= 0;
const v3 = (x, y, h) => new THREE.Vector3(x, h, -y);
const infoTable = (rows) => `<table><tbody>${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join("")}</tbody></table>`;

function treeCss(site, t, label) {
  const zones = activeZones();
  if (zones) return zoneTreeCss(site, t, zones.hits, singleSession());
  return state.colorBy === "session" ? sessionCss(site, t.session) : clusterColor(label);
}

const sessionGreen = (site, si) => rampCss(site.sessions.length > 1 ? si / (site.sessions.length - 1) : 0, 0, COIN_RAMP.length - 1, COIN_RAMP);
const coinCss = (site, t) => (activeZones()?.hits.has(t) ? ZONE_COLOR : sessionGreen(site, t.session));

const stage = $("view3d");
const renderer = new THREE.WebGLRenderer({antialias: true});
renderer.setPixelRatio(window.devicePixelRatio);
stage.append(renderer.domElement);
const labelRenderer = new CSS2DRenderer();
labelRenderer.domElement.className = "labels3d";
stage.append(labelRenderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color("#f2f2f2");
scene.add(new THREE.HemisphereLight("#ffffff", "#bbbbbb", 1.5));
const sun = new THREE.DirectionalLight("#ffffff", 2);
sun.position.copy(v3(-60, 60, 85));
scene.add(sun);

const camera = new THREE.PerspectiveCamera(45, 1, 1, 5000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.zoomToCursor = true;
controls.screenSpacePanning = false;
controls.minDistance = 5;
controls.maxDistance = 1500;
controls.maxPolarAngle = Math.PI / 2 - 0.05;

const groundGroup = new THREE.Group();
const osmTreeGroup = new THREE.Group();
const buildingGroup = new THREE.Group();
const dynamicGroup = new THREE.Group();
scene.add(groundGroup, osmTreeGroup, buildingGroup, dynamicGroup);

const textureCache = new Map();
const zoneTextures = new Map();
const lineMaterials = [];
const raycaster = new THREE.Raycaster();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
let planTexture = null;
let groundRequest = 0;
let downAt = null;
let drag = null;

function resize() {
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  renderer.setSize(w, h);
  labelRenderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  lineMaterials.forEach((m) => m.resolution.set(w, h));
}

function clearGroup(group) {
  group.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) o.material.dispose();
  });
  group.clear();
}

function addLine(points, css, width, opacity = 1) {
  const geometry = new LineGeometry();
  geometry.setPositions(points.flatMap((p) => [p.x, p.y, p.z]));
  const material = new LineMaterial({color: new THREE.Color(css), linewidth: width, transparent: opacity < 1, opacity});
  material.resolution.set(stage.clientWidth, stage.clientHeight);
  lineMaterials.push(material);
  const line = new Line2(geometry, material);
  dynamicGroup.add(line);
  return line;
}

function addLabel(position, text) {
  const label = new CSS2DObject(Object.assign(document.createElement("div"), {className: "label3d", textContent: text}));
  label.position.copy(position);
  label.center.set(0.5, 1);
  dynamicGroup.add(label);
  return label;
}

function addTree(p, crownCss, opacity, userData) {
  const material = (css) => new THREE.MeshLambertMaterial({color: css, transparent: opacity < 1, opacity});
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.24, TRUNK_H, 12), material(TRUNK_COLOR));
  trunk.position.copy(v3(p.x, p.y, TRUNK_H / 2));
  const crown = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), material(crownCss));
  crown.scale.set(CANOPY_R, CROWN_H / 2, CANOPY_R);
  crown.position.copy(v3(p.x, p.y, TRUNK_H + CROWN_H / 2));
  [trunk, crown].forEach((mesh) => Object.assign(mesh.userData, userData));
  dynamicGroup.add(trunk, crown);
}

const flatShape = (ring) => new THREE.Shape(ring.map((p) => new THREE.Vector2(p.x, p.y)));
const closed = (ring) => [...ring, ring[0]];

function lyingDown(geometry) {
  geometry.rotateX(-Math.PI / 2);
  return geometry;
}

function lambertCache() {
  const cache = new Map();
  return (css, opacity = 1) => {
    const key = `${css}|${opacity}`;
    if (!cache.has(key)) cache.set(key, new THREE.MeshLambertMaterial({color: css, transparent: opacity < 1, opacity}));
    return cache.get(key);
  };
}

function canvasTexture(canvas) {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const tileX = (lon) => Math.floor(((lon + 180) / 360) * 2 ** TILE_ZOOM);
const tileY = (lat) => Math.floor(((1 - Math.asinh(Math.tan(lat * DEG)) / Math.PI) / 2) * 2 ** TILE_ZOOM);
const tileLon = (x) => (x / 2 ** TILE_ZOOM) * 360 - 180;
const tileLat = (y) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** TILE_ZOOM))) / DEG;

function loadTile(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

async function buildGroundTexture(site, def) {
  const [[s, w], [n, e]] = site.boundsLL(SURROUND_PAD);
  const x0 = tileX(w);
  const x1 = tileX(e);
  const y0 = tileY(n);
  const y1 = tileY(s);
  const canvas = Object.assign(document.createElement("canvas"), {width: (x1 - x0 + 1) * TILE_SIZE, height: (y1 - y0 + 1) * TILE_SIZE});
  const c2d = canvas.getContext("2d");
  const jobs = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      jobs.push(loadTile(def.url(TILE_ZOOM, x, y)).then((img) => {
        if (img) c2d.drawImage(img, (x - x0) * TILE_SIZE, (y - y0) * TILE_SIZE);
        return Boolean(img);
      }));
    }
  }
  const loaded = await Promise.all(jobs);
  const texture = canvasTexture(canvas);
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return {
    texture,
    nw: site.fromLL(tileLat(y0), tileLon(x0)),
    se: site.fromLL(tileLat(y1 + 1), tileLon(x1 + 1)),
    failed: loaded.filter((ok) => !ok).length,
    total: loaded.length,
  };
}

function groundTexture(site) {
  const key = `${site.id}|${state.imagery}`;
  if (!textureCache.has(key)) textureCache.set(key, buildGroundTexture(site, IMAGERY[state.imagery]));
  return textureCache.get(key);
}

function addGround(minX, maxX, minY, maxY, material) {
  const mesh = new THREE.Mesh(lyingDown(new THREE.PlaneGeometry(maxX - minX, maxY - minY)), material);
  mesh.position.set((minX + maxX) / 2, GROUND_Y, -(minY + maxY) / 2);
  groundGroup.add(mesh);
}

async function applyGround() {
  const site = currentSite();
  const def = IMAGERY[state.imagery];
  const request = ++groundRequest;
  const missingKey = def.keyed && !cartoKey();
  $("credit").textContent = def.credit;
  $("ground-status").textContent = missingKey ? "The CARTO basemap needs an API key, enter it in the CARTO key field." : "";
  if (!def.url || missingKey) {
    clearGroup(groundGroup);
    const e = site.extent;
    addGround(e.minX - SURROUND_PAD, e.maxX + SURROUND_PAD, e.minY - SURROUND_PAD, e.maxY + SURROUND_PAD, new THREE.MeshBasicMaterial({color: "#ecebe6"}));
    return;
  }
  const ground = await groundTexture(site);
  if (request !== groundRequest) return;
  clearGroup(groundGroup);
  addGround(ground.nw.x, ground.se.x, ground.se.y, ground.nw.y, new THREE.MeshBasicMaterial({map: ground.texture}));
  if (ground.failed) $("ground-status").textContent = `${ground.failed} of ${ground.total} map tiles could not be loaded.`;
}

function osmTree(t, name) {
  const taggedHeight = parseFloat(t.tags.height);
  const taggedCrown = parseFloat(t.tags.diameter_crown);
  const height = Number.isFinite(taggedHeight) ? Math.min(40, Math.max(2, taggedHeight)) : OSM_TREE_HEIGHT;
  const crown = Number.isFinite(taggedCrown) ? Math.min(25, Math.max(1, taggedCrown)) : OSM_TREE_CROWN;
  const rows = TREE_TAGS.filter(([k]) => t.tags[k]).map(([k, label]) => [label, esc(t.tags[k])]);
  const assumed = Number.isFinite(taggedHeight) && Number.isFinite(taggedCrown) ? "" : ", partly assumed";
  rows.push(["Drawn as", `${height} m tall, ${crown} m crown${assumed}`]);
  return {x: t.x, y: t.y, height, crown, info: {name: `${name} from OpenStreetMap`, html: infoTable(rows)}};
}

function treeInstances(trees) {
  const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 8), new THREE.MeshLambertMaterial({color: OSM_TREE_TRUNK_COLOR}), trees.length);
  const crowns = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshLambertMaterial({color: OSM_TREE_CROWN_COLOR}), trees.length);
  const matrix = new THREE.Matrix4();
  const upright = new THREE.Quaternion();
  trees.forEach((t, i) => {
    const trunkH = t.height * 0.35;
    const crownH = t.height - trunkH;
    trunks.setMatrixAt(i, matrix.compose(v3(t.x, t.y, trunkH / 2), upright, new THREE.Vector3(0.15, trunkH, 0.15)));
    crowns.setMatrixAt(i, matrix.compose(v3(t.x, t.y, trunkH + crownH / 2), upright, new THREE.Vector3(t.crown / 2, crownH / 2, t.crown / 2)));
  });
  const infos = trees.map((t) => t.info);
  [trunks, crowns].forEach((mesh) => {
    mesh.computeBoundingSphere();
    mesh.userData.infos = infos;
  });
  return [trunks, crowns];
}

function buildingHeight(b) {
  const h = parseFloat(b.height);
  if (Number.isFinite(h)) return {height: h, source: "height tag", assumed: false};
  const levels = parseFloat(b.levels);
  if (Number.isFinite(levels)) return {height: levels * 3 + 1, source: `${levels} levels × 3 m`, assumed: false};
  return {height: ASSUMED_BUILDING_HEIGHT, source: "assumed, no height in OSM", assumed: true};
}

function drawBuildings(buildings) {
  const knownMaterial = new THREE.MeshLambertMaterial({color: "#cfcfcf"});
  const assumedMaterial = new THREE.MeshLambertMaterial({color: "#e8e8e8"});
  const edges = new THREE.LineBasicMaterial({color: "#8a8a8a", transparent: true, opacity: 0.6});
  buildings.forEach((b) => {
    const {height, source, assumed} = buildingHeight(b);
    const geometry = lyingDown(new THREE.ExtrudeGeometry(flatShape(b.ring), {depth: height, bevelEnabled: false}));
    const mesh = new THREE.Mesh(geometry, assumed ? assumedMaterial : knownMaterial);
    mesh.userData.info = {name: b.name || "Building", html: `Height ${height.toFixed(1)} m (${esc(source)})`};
    buildingGroup.add(mesh, new THREE.LineSegments(new THREE.EdgesGeometry(geometry), edges));
  });
}

function osmStatus(site) {
  $("zone-status").textContent = zoneStatusText(site, state.zoneRadius);
  const sources = zoneSources(site);
  const assumedCount = sources ? sources.buildings.filter((b) => buildingHeight(b).assumed).length : 0;
  $("building-status").textContent = sources
    ? `${sources.buildings.length} buildings from OpenStreetMap, ${assumedCount} of them with an assumed height of ${ASSUMED_BUILDING_HEIGHT} m (lighter grey).`
    : "";
}

function drawOsm(site) {
  clearGroup(buildingGroup);
  clearGroup(osmTreeGroup);
  const sources = zoneSources(site);
  if (!sources) return;
  drawBuildings(sources.buildings);
  const trees = sources.trees.map((t) => osmTree(t, t.row ? "Tree in a tree row" : "Tree"));
  if (trees.length) osmTreeGroup.add(...treeInstances(trees));
}

function treeInfo({site, res, plan}, t, i) {
  const s = site.sessions[t.session];
  const label = res.labels[i];
  const zones = activeZones();
  const hit = zones?.hits.get(t);
  const removal = plan.removed.get(t);
  const zoneRows = zones
    ? [["Exclusion zone", hit ? zoneReason(hit) : `Outside all zones, more than ${zones.radius} m from buildings, mapped trees, fountains, statues and monuments`]]
    : [];
  const planRows = removal ? [["Final tree", removedReason(removal)]] : [];
  return {
    name: `S${s.no} · tree ${t.idx}`,
    html: infoTable([
      ["Session", `S${s.no} · ${s.start} · ${s.short}`],
      ["Tree", `${t.idx} of ${t.of}`],
      ["Cluster", label >= 0 ? res.clusters[label].name : "Noise"],
      ["Coordinates", `${t.lat.toFixed(6)}, ${t.lon.toFixed(6)}`],
      ...zoneRows,
      ...planRows,
    ]),
  };
}

function finalTreeInfo({site, plan}, f) {
  return {
    name: `Final tree ${f.name}`,
    html: infoTable([
      ["Removes", esc(removedList(site, plan, f))],
      ["Coordinates", `${f.lat.toFixed(6)}, ${f.lon.toFixed(6)}`],
    ]) + `<button class="btn" type="button" data-remove-final="${f.index}">Remove final tree</button>`,
  };
}

function clusterInfo(name, summary) {
  return {
    name,
    html: infoTable([
      ["Trees", summary.n],
      ["Sessions", `${summary.sessions.length} · ${summary.sessions.join(" ")}`],
    ]),
  };
}

function densify(ring, step) {
  return closed(ring).flatMap((p, i, all) => {
    if (i === 0) return [p];
    const q = all[i - 1];
    const n = Math.max(1, Math.ceil(Math.hypot(p.x - q.x, p.y - q.y) / step));
    return Array.from({length: n}, (_, k) => ({x: q.x + ((p.x - q.x) * (k + 1)) / n, y: q.y + ((p.y - q.y) * (k + 1)) / n}));
  });
}

function clusterGeometry({site, pts}, c) {
  const members = c.members.map((i) => pts[i]);
  return {
    hull: Geometry.paddedHull(members, 2),
    cx: mean(members.map((t) => t.x)),
    cy: mean(members.map((t) => t.y)),
    summary: summarize(site, pts, c.members),
  };
}

function addHullPrism(ctx, c, bottom, top, text) {
  const {hull, cx, cy, summary} = clusterGeometry(ctx, c);
  const color = clusterColor(c.id);
  const geometry = lyingDown(new THREE.ExtrudeGeometry(flatShape(hull), {depth: top - bottom, bevelEnabled: false}));
  const prism = new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({color, transparent: true, opacity: 0.18, depthWrite: false}));
  prism.userData.info = clusterInfo(c.name, summary);
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), new THREE.LineBasicMaterial({color, transparent: true, opacity: 0.9}));
  prism.position.y = bottom;
  edges.position.y = bottom;
  dynamicGroup.add(prism, edges);
  addLabel(v3(cx, cy, top + 1), text);
}

function drawGroundExtras({site, res}) {
  res.areas.forEach((a) => {
    const area = new THREE.Mesh(
      lyingDown(new THREE.ShapeGeometry(flatShape(a.ring))),
      new THREE.MeshBasicMaterial({color: clusterColor(a.label), transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide}),
    );
    area.position.y = 0.03;
    area.userData.info = {name: "Area", html: a.tip};
    dynamicGroup.add(area);
  });
  res.outlines.forEach((o) => addLine(closed(o.ring).map((p) => v3(p.x, p.y, 0.08)), clusterColor(o.label), 2, 0.9));
  if (ALGOS[state.algo].region) addLine(closed(site.env.region).map((p) => v3(p.x, p.y, 0.06)), "#666666", 1.5, 0.7);
}

function zoneTexture(site, zones) {
  const known = zoneTextures.get(site.id);
  if (known && known.zones === zones) return known.texture;
  if (known) known.texture.dispose();
  const {cols, rows, res, v} = zones.grid;
  const canvas = Object.assign(document.createElement("canvas"), {width: cols, height: rows});
  const c2d = canvas.getContext("2d");
  const img = c2d.createImageData(cols, rows);
  const [r, g, b] = hexToRgb(ZONE_COLOR);
  for (let k = 0; k < v.length; k++) {
    const alpha = Math.max(0, Math.min(1, (v[k] + zones.radius) / res + 0.5));
    if (alpha > 0) img.data.set([r, g, b, Math.round(alpha * 255)], k * 4);
  }
  c2d.putImageData(img, 0, 0);
  const texture = canvasTexture(canvas);
  zoneTextures.set(site.id, {zones, texture});
  return texture;
}

function drawZones({site}) {
  const zones = activeZones();
  if (!zones) return;
  const {x0, y0, cols, rows, res} = zones.grid;
  const material = new THREE.MeshBasicMaterial({map: zoneTexture(site, zones), transparent: true, opacity: ZONE_FILL_OPACITY, depthWrite: false});
  const fill = new THREE.Mesh(lyingDown(new THREE.PlaneGeometry(cols * res, rows * res)), material);
  fill.position.set(x0 + (cols * res) / 2, ZONE_FILL_Y, -(y0 - (rows * res) / 2));
  fill.renderOrder = -1;
  dynamicGroup.add(fill);
  zones.rings.forEach((ring) => {
    addLine(ring.map((p) => v3(p.x, p.y, ZONE_LINE_Y)), ZONE_COLOR, 2, 0.9).renderOrder = -1;
  });
}

const temperatureCss = (temp) => rampCss((temp - TEMP_MIN) / (TEMP_MAX - TEMP_MIN), 0, TEMP_RAMP.length - 1, TEMP_RAMP);

function mockTemperature(plan, x, y) {
  const base = 31 + 1.2 * Math.sin(x / 9) * Math.cos(y / 7) + 0.6 * Math.sin((x + y) / 4);
  const shade = plan.finals.reduce((most, f) => Math.max(most, 1 - Math.hypot(x - f.x, y - f.y) / plan.radius), 0);
  return base - 4 * shade;
}

function cellCenters(min, max) {
  const from = Math.floor((min - TEMP_PAD) / TEMP_CELL) * TEMP_CELL;
  const count = Math.ceil((max + TEMP_PAD - from) / TEMP_CELL);
  return Array.from({length: count}, (_, i) => from + (i + 0.5) * TEMP_CELL);
}

function drawTemperature({site, plan}) {
  if (state.tempBars === "off") return;
  const e = site.extent;
  const r = plan.radius;
  const box = Geometry.bbox([{x: e.minX, y: e.minY}, {x: e.maxX, y: e.maxY}, ...plan.finals.flatMap((f) => [{x: f.x - r, y: f.y - r}, {x: f.x + r, y: f.y + r}])]);
  const ys = cellCenters(box.minY, box.maxY);
  const cells = cellCenters(box.minX, box.maxX)
    .flatMap((x) => ys.map((y) => ({x, y})))
    .filter((c) => state.tempBars === "all" || plan.covers(c.x, c.y))
    .map((c) => ({...c, temp: mockTemperature(plan, c.x, c.y)}));
  if (!cells.length) return;
  const bars = new THREE.InstancedMesh(new THREE.BoxGeometry(TEMP_BAR_W, TEMP_BAR_H, TEMP_BAR_W), new THREE.MeshLambertMaterial(), cells.length);
  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();
  cells.forEach((c, i) => {
    bars.setMatrixAt(i, matrix.makeTranslation(v3(c.x, c.y, TEMP_BAR_H / 2)));
    bars.setColorAt(i, color.set(temperatureCss(c.temp)));
  });
  bars.computeBoundingSphere();
  bars.userData.infos = cells.map((c) => {
    const [lat, lon] = site.latLng(c);
    return {
      name: "Temperature bar",
      html: infoTable([
        ["Temperature", `${c.temp.toFixed(1)} °C, mock data`],
        ["Cell", `${TEMP_CELL} × ${TEMP_CELL} m`],
        ["Coordinates", `${lat.toFixed(6)}, ${lon.toFixed(6)}`],
      ]),
    };
  });
  dynamicGroup.add(bars);
}

function surfaceHeight({site, pts, plan}) {
  const peak = densityPeak(site, state.bandwidth);
  return (x, y) => (plan.covers(x, y) ? 0 : Math.min(1, kdeAt(pts, x, y, state.bandwidth) / peak) * state.densityHeight);
}

function densityVertices(heightOf, shade) {
  const positions = [];
  const colors = [];
  const color = new THREE.Color();
  const add = (x, y, h, t) => {
    positions.push(x, h + 0.02, -y);
    color.setRGB(...densityRgb(t).map((v) => (v / 255) * shade), THREE.SRGBColorSpace);
    colors.push(color.r, color.g, color.b, Math.min(1, t / 0.06));
    return positions.length / 3 - 1;
  };
  const geometry = (indices) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
    g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(colors), 4));
    if (indices) g.setIndex(new THREE.BufferAttribute(new Uint32Array(indices), 1));
    g.computeVertexNormals();
    return g;
  };
  return {add: (x, y, t) => add(x, y, heightOf(t), t), addAt: add, geometry};
}

const densityMaterial = () => new THREE.MeshLambertMaterial({vertexColors: true, transparent: true, opacity: DENSITY_OPACITY, side: THREE.DoubleSide});

function cutWalls(cuts, heightOf) {
  const wall = densityVertices(heightOf, WALL_SHADE);
  cuts.filter(([p, q]) => Math.max(p.t, q.t) >= WALL_MIN_T).forEach(([p, q]) => {
    wall.add(p.x, p.y, p.t);
    wall.add(q.x, q.y, q.t);
    wall.addAt(q.x, q.y, 0, q.t);
    wall.add(p.x, p.y, p.t);
    wall.addAt(q.x, q.y, 0, q.t);
    wall.addAt(p.x, p.y, 0, p.t);
  });
  return new THREE.Mesh(wall.geometry(null), densityMaterial());
}

function densitySurface(grid, heightOf, coverAt) {
  const surface = densityVertices(heightOf, 1);
  const n = grid.rows * grid.cols;
  const field = new Float32Array(n);
  const points = [];
  for (let k = 0; k < n; k++) {
    const cell = Geometry.gridCell(grid, k);
    field[k] = coverAt(cell.x, cell.y);
    points.push({...cell, t: grid.v[k], index: surface.add(cell.x, cell.y, grid.v[k])});
  }
  const crossings = new Map();
  const crossing = (a, b) => {
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (!crossings.has(key)) {
      const s = field[a] / (field[a] - field[b]);
      const p = points[a];
      const q = points[b];
      const x = p.x + (q.x - p.x) * s;
      const y = p.y + (q.y - p.y) * s;
      const t = p.t + (q.t - p.t) * s;
      crossings.set(key, {x, y, t, index: surface.add(x, y, t)});
    }
    return crossings.get(key);
  };
  const indices = [];
  const cuts = [];
  const clip = (triangle) => {
    const kept = triangle.map((k) => field[k] <= 0);
    const count = kept.filter(Boolean).length;
    if (count === 3) indices.push(...triangle);
    if (count === 0 || count === 3) return;
    const odd = kept.indexOf(count === 1);
    const [a, b, c] = [0, 1, 2].map((i) => triangle[(odd + i) % 3]);
    const p = crossing(a, b);
    const q = crossing(a, c);
    if (count === 1) indices.push(a, p.index, q.index);
    else indices.push(p.index, b, c, p.index, c, q.index);
    cuts.push([p, q]);
  };
  for (let r = 0; r < grid.rows - 1; r++) {
    for (let c = 0; c < grid.cols - 1; c++) {
      const a = r * grid.cols + c;
      const below = a + grid.cols;
      clip([a, below, a + 1]);
      clip([a + 1, below, below + 1]);
    }
  }
  return [new THREE.Mesh(surface.geometry(indices), densityMaterial()), cutWalls(cuts, heightOf)];
}

const RENDERERS = {
  scene(ctx) {
    const {site, pts, res, plan} = ctx;
    const material = lambertCache();
    const trunkGeometry = new THREE.CylinderGeometry(0.18, 0.24, TRUNK_H, 12);
    const crownGeometry = new THREE.SphereGeometry(1, 24, 16);
    pts.forEach((t, i) => {
      const label = res.labels[i];
      const info = treeInfo(ctx, t, i);
      const removed = plan.removed.has(t);
      const noise = !activeZones() && state.colorBy === "cluster" && label < 0;
      const trunk = new THREE.Mesh(trunkGeometry, material(TRUNK_COLOR, removed ? 0.3 : 1));
      trunk.position.copy(v3(t.x, t.y, TRUNK_H / 2));
      const crown = new THREE.Mesh(crownGeometry, material(treeCss(site, t, label), removed ? 0.15 : noise ? 0.45 : 0.85));
      crown.scale.set(CANOPY_R, CROWN_H / 2, CANOPY_R);
      crown.position.copy(v3(t.x, t.y, TRUNK_H + CROWN_H / 2));
      trunk.userData.info = info;
      crown.userData.info = info;
      dynamicGroup.add(trunk, crown);
    });
    if (!state.hulls) return;
    res.clusters.forEach((c) => {
      const n = summarize(site, pts, c.members).sessions.length;
      addHullPrism(ctx, c, 0.05, n, `${c.name} · ${n} ${plural(n, "session")}`);
    });
  },
  density(ctx) {
    const {site, pts, res, plan} = ctx;
    const heightOf = (t) => t * state.densityHeight;
    const surfaceAt = surfaceHeight(ctx);
    const grid = relativeDensityGrid(pts, site, state.bandwidth);
    dynamicGroup.add(...densitySurface(grid, heightOf, plan.coverAt));
    CONTOUR_LEVELS.forEach((level) => {
      const index = level === INDEX_CONTOUR;
      Geometry.chainSegments(Geometry.contourSegments(grid, level))
        .flatMap((line) => uncoveredRuns(line, plan.covers))
        .forEach((line) => addLine(line.map((p) => v3(p.x, p.y, heightOf(level) + 0.06)), INK_COLOR, index ? 2.5 : 1.2, index ? 0.85 : 0.45));
    });
    if (state.coins) {
      const material = lambertCache();
      const coinGeometry = new THREE.CylinderGeometry(COIN_R, COIN_R, COIN_H, 24);
      pts.forEach((t, i) => {
        const coin = new THREE.Mesh(coinGeometry, material(coinCss(site, t), plan.removed.has(t) ? 0.3 : 1));
        coin.position.copy(v3(t.x, t.y, COIN_Y + COIN_H / 2));
        coin.userData.info = treeInfo(ctx, t, i);
        dynamicGroup.add(coin);
      });
    }
    if (!state.hulls) return;
    res.clusters.forEach((c) => {
      const {hull, cx, cy} = clusterGeometry(ctx, c);
      uncoveredRuns(densify(hull, DENSITY_CELL), plan.covers)
        .forEach((run) => addLine(run.map((p) => v3(p.x, p.y, surfaceAt(p.x, p.y) + 0.12)), clusterColor(c.id), 2));
      addLabel(v3(cx, cy, surfaceAt(cx, cy) + 1), c.name);
    });
  },
};

function drawPlanArea({plan}) {
  if (planTexture) planTexture.dispose();
  const area = planAreaImage(plan);
  planTexture = area && canvasTexture(area.canvas);
  if (!area) return;
  const {x0, y0, cols, rows, res} = area;
  const material = new THREE.MeshBasicMaterial({map: planTexture, transparent: true, opacity: PLAN_AREA_OPACITY, depthWrite: false});
  const fill = new THREE.Mesh(lyingDown(new THREE.PlaneGeometry(cols * res, rows * res)), material);
  fill.position.set(x0 + (cols * res) / 2, PLAN_AREA_Y, -(y0 - (rows * res) / 2));
  fill.renderOrder = -1;
  dynamicGroup.add(fill);
}

function drawPlan(ctx) {
  const {plan} = ctx;
  drawPlanArea(ctx);
  plan.finals.forEach((f) => {
    const userData = {finalIndex: f.index, info: finalTreeInfo(ctx, f)};
    addTree(f, FINAL_COLOR, 1, userData);
    addLabel(v3(f.x, f.y, TRUNK_H + CROWN_H + 0.5), f.name).userData.finalIndex = f.index;
  });
  const spot = state.suggestion;
  if (!spot) return;
  addTree(spot, FINAL_COLOR, 0.3, {suggestion: true});
  addLabel(v3(spot.x, spot.y, TRUNK_H + CROWN_H + 0.5), `Suggested for ${spot.cluster}, click to place`);
}

function legendKeys({site, plan}, zones) {
  const keys = [];
  const scene = state.mode === "scene";
  const coins = !scene && state.coins;
  if (!scene) keys.push(densityRampKey("High tree density"));
  if (state.tempBars !== "off") {
    const colors = Array.from({length: 8}, (_, i) => temperatureCss(TEMP_MIN + (i / 7) * (TEMP_MAX - TEMP_MIN)));
    keys.push(rampKey(`${TEMP_MIN} °C`, colors, `${TEMP_MAX} °C, mock temperature`));
  }
  if (zones) keys.push(...zoneLegendKeys(site, singleSession(), zones.radius).slice(0, scene ? 3 : coins ? 2 : 1));
  if (coins) keys.push(rampKey("S1", site.sessions.map((s, i) => sessionGreen(site, i)), `S${site.sessions.length}, planted trees by session`));
  else if (scene && !zones && state.colorBy === "session") keys.push(sessionRampKey(site, "trees by session"));
  if (zoneSources(site)?.trees.length) keys.push(legendKey(`${swatch(OSM_TREE_CROWN_COLOR)}Tree mapped in OpenStreetMap`));
  keys.push(...planLegendKeys(plan, FINAL_COLOR));
  return keys;
}

function renderSide(ctx) {
  const {site, pts, res, plan} = ctx;
  const zones = activeZones();
  const keys = legendKeys(ctx, zones);
  const session = site.sessions[state.session];
  const scope = session ? `session S${session.no} started at ${session.time}` : "all sessions";
  const inside = zones ? pts.filter((t) => zones.hits.has(t)).length : 0;
  const removed = pts.filter((t) => plan.removed.has(t)).length;
  $("side").innerHTML = [
    `<h2>${ALGOS[state.algo].name}</h2>`,
    `<div>${clusterCountsHtml(res)} · ${pts.length} of ${site.trees.length} trees, ${scope}</div>`,
    zones ? `<div><b>${inside}</b> of ${pts.length} shown trees are inside an exclusion zone.</div>` : "",
    removed ? `<div><b>${removed}</b> of ${pts.length} shown trees are removed by final trees.</div>` : "",
    state.tempBars === "planting" && !plan.finals.length ? "<div>Temperature bars show only inside planting areas, place a final tree to see them.</div>" : "",
    `<div class="note">${MODE_NOTES[state.mode]().join(" ")}</div>`,
    keys.length ? `<div class="legend">${keys.join("")}</div>` : "",
    clusterTable(site, pts, res, clusterColor),
    `<div class="status">${HELP_TEXT}</div>`,
  ].join("");
}

function currentCtx() {
  const site = currentSite();
  const single = singleSession();
  const pts = single ? site.trees.filter((t) => t.session === state.session) : site.trees;
  const ptsKey = single ? `s${state.session}` : "all";
  const res = clusterMethod({algo: state.algo, site, pts, ptsKey, params: state.params[state.algo]});
  return {site, pts, res, plan: sitePlan(site, state.zoneRadius)};
}

function render() {
  const ctx = currentCtx();
  clearGroup(dynamicGroup);
  lineMaterials.length = 0;
  drawGroundExtras(ctx);
  drawZones(ctx);
  drawTemperature(ctx);
  RENDERERS[state.mode](ctx);
  drawPlan(ctx);
  renderSide(ctx);
  const colorBy = $("color-by-group");
  const density = state.mode === "density";
  colorBy.disabled = state.zones || density;
  colorBy.title = density
    ? "Planted trees are shaded green by session in the density landscape"
    : state.zones ? "Trees are colored by exclusion zone while the zones are shown" : "";
}

function renderControls() {
  methodControls($("algo-params"), state.algo, state.params[state.algo], render);
  const modeParams = $("mode-params");
  modeParams.innerHTML = "";
  modeParams.disabled = state.mode !== "density";
  $("coins").disabled = state.mode !== "density";
  $("coins").closest("label").title = state.mode === "density" ? "" : "Used in the density landscape view";
  DENSITY_PARAMS.forEach((p) => paramControl(modeParams, p, () => state[p.key], (v) => {
    state[p.key] = v;
    render();
  }));
}

function showDetails(info) {
  const el = $("details");
  el.classList.toggle("hidden", !info);
  el.innerHTML = info ? `<button class="close" type="button" aria-label="Close details">×</button><h2>${esc(info.name)}</h2>${info.html}` : "";
}

function syncSessionControls() {
  const site = currentSite();
  const options = [[-1, `All sessions · ${site.trees.length} trees`], ...site.sessions.map((s, i) => [i, `S${s.no} · ${s.time} · ${s.trees.length} trees · ${s.short}`])];
  $("session").innerHTML = options.map(([v, label]) => `<option value="${v}"${v === state.session ? " selected" : ""}>${label}</option>`).join("");
}

function setSession(i) {
  const n = currentSite().sessions.length + 1;
  state.session = ((i + 1 + n) % n) - 1;
  syncSessionControls();
  showDetails(null);
  render();
}

function resetView() {
  const heading = 25 * DEG;
  const pitch = -35 * DEG;
  const direction = v3(Math.sin(heading) * Math.cos(pitch), Math.cos(heading) * Math.cos(pitch), Math.sin(pitch));
  controls.target.set(0, 3, 0);
  camera.position.copy(controls.target).addScaledVector(direction, -150);
  controls.update();
}

const updatePlanStatus = () => {
  $("plan-status").textContent = planSummaryText(currentSite(), state.zoneRadius);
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

function suggestFor(clusterId) {
  const {site, pts, res} = currentCtx();
  const {spot, message} = clusterSuggestion(site, res.clusters[clusterId], pts, state.zoneRadius);
  state.suggestion = spot;
  showNotice(message);
  render();
}

function selectSite(id) {
  state.siteId = id;
  state.session = -1;
  state.suggestion = null;
  const site = currentSite();
  syncSessionControls();
  showDetails(null);
  drawOsm(site);
  render();
  resetView();
  applyGround();
  osmStatus(site);
  updatePlanStatus();
}

function onZoneSourcesLoaded() {
  const site = currentSite();
  osmStatus(site);
  drawOsm(site);
  render();
  updatePlanStatus();
}

function pointerAt(event) {
  const rect = renderer.domElement.getBoundingClientRect();
  return new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
}

function hitsAt(event, groups) {
  raycaster.setFromCamera(pointerAt(event), camera);
  return raycaster.intersectObjects(groups.filter((g) => g.visible), true);
}

function groundPointAt(event) {
  raycaster.setFromCamera(pointerAt(event), camera);
  const hit = raycaster.ray.intersectPlane(groundPlane, new THREE.Vector3());
  return hit && {x: hit.x, y: -hit.z};
}

const infoOf = (hit) => hit.object.userData.info || hit.object.userData.infos?.[hit.instanceId];
const movedSinceDown = (e) => !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > CLICK_TOLERANCE;

function startDrag(e) {
  const hit = hitsAt(e, [dynamicGroup]).find((h) => h.object.userData.finalIndex !== undefined);
  const from = hit && groundPointAt(e);
  if (!from) return;
  const index = hit.object.userData.finalIndex;
  const objects = dynamicGroup.children.filter((o) => o.userData.finalIndex === index).map((o) => [o, o.position.clone()]);
  controls.enabled = false;
  drag = {index, from, to: null, objects};
}

function moveDrag(e) {
  const to = movedSinceDown(e) && groundPointAt(e);
  if (!to) return;
  drag.to = to;
  drag.objects.forEach(([o, base]) => o.position.set(base.x + to.x - drag.from.x, base.y, base.z - (to.y - drag.from.y)));
}

function endDrag() {
  const {index, from, to} = drag;
  drag = null;
  controls.enabled = true;
  const site = currentSite();
  const f = sitePlan(site, state.zoneRadius).finals[index];
  if (to && f) placeFinalTree(site, {x: f.x + to.x - from.x, y: f.y + to.y - from.y}, state.zoneRadius, index);
}

function handleClick(e) {
  const site = currentSite();
  const hits = hitsAt(e, [dynamicGroup, buildingGroup, osmTreeGroup, groundGroup]);
  if (hits.some((h) => h.object.userData.suggestion)) {
    const spot = state.suggestion;
    state.suggestion = null;
    placeFinalTree(site, spot, state.zoneRadius);
    return;
  }
  const first = hits.find((h) => h.object.isMesh);
  if (state.placing && first && first.object.userData.finalIndex === undefined) {
    placeFinalTree(site, {x: first.point.x, y: -first.point.z}, state.zoneRadius);
    return;
  }
  const hit = hits.find(infoOf);
  showDetails(hit ? infoOf(hit) : null);
}

renderer.domElement.addEventListener("pointerdown", (e) => {
  downAt = [e.clientX, e.clientY];
  if (e.button === 0) startDrag(e);
});
renderer.domElement.addEventListener("pointermove", (e) => {
  if (drag) moveDrag(e);
});
renderer.domElement.addEventListener("pointerup", (e) => {
  const clicked = e.button === 0 && !movedSinceDown(e);
  if (drag) endDrag();
  if (clicked) handleClick(e);
});
renderer.domElement.addEventListener("dblclick", (e) => {
  const hit = hitsAt(e, [dynamicGroup, buildingGroup, osmTreeGroup, groundGroup]).find((h) => h.object.isMesh);
  if (hit) controls.target.copy(hit.point);
});

siteSwitch($("site"), () => state.siteId, selectSite);
segmented($("mode"), MODES, () => state.mode, (v) => {
  state.mode = v;
  renderControls();
  render();
});
segmented($("color-by"), COLOR_BY, () => state.colorBy, (v) => {
  state.colorBy = v;
  render();
});
$("reset-view").addEventListener("click", resetView);
$("session").addEventListener("change", (e) => setSession(Number(e.target.value)));
$("prev").addEventListener("click", () => setSession(state.session - 1));
$("next").addEventListener("click", () => setSession(state.session + 1));
paramControl($("zone-params"), ZONE_R_PARAM, () => state.zoneRadius, (v) => {
  state.zoneRadius = v;
  osmStatus(currentSite());
  render();
  updatePlanStatus();
});
methodSelect($("algo"), state.algo, (v) => {
  state.algo = v;
  renderControls();
  render();
});
basemapSelect($("imagery"), IMAGERY, state.imagery);
cartoKeyField($("carto-key"), () => {
  [...textureCache.keys()].filter((k) => k.endsWith("|carto")).forEach((k) => textureCache.delete(k));
  basemapSelect($("imagery"), IMAGERY, state.imagery);
  applyGround();
});
$("imagery").addEventListener("change", (e) => {
  state.imagery = e.target.value;
  applyGround();
});
onCheck("hulls", (on) => {
  state.hulls = on;
  render();
});
segmented($("temp-bars"), TEMP_BAR_MODES, () => state.tempBars, (v) => {
  state.tempBars = v;
  render();
});
onCheck("coins", (on) => {
  state.coins = on;
  render();
});
onCheck("zones", (on) => {
  state.zones = on;
  render();
});
onCheck("buildings", (on) => {
  buildingGroup.visible = on;
});
$("place-final").addEventListener("click", () => setPlacing(!state.placing));
$("details").addEventListener("click", (e) => {
  const remove = e.target.closest("[data-remove-final]");
  if (remove) removeFinalTree(currentSite(), Number(remove.dataset.removeFinal));
  if (remove || e.target.closest(".close")) showDetails(null);
});
$("side").addEventListener("click", (e) => {
  const row = e.target.closest("tr[data-cluster]");
  if (row) suggestFor(Number(row.dataset.cluster));
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    state.suggestion = null;
    showDetails(null);
    setPlacing(false);
    render();
    return;
  }
  if (["INPUT", "SELECT"].includes(e.target.tagName)) return;
  if (e.key === "ArrowLeft") setSession(state.session - 1);
  if (e.key === "ArrowRight") setSession(state.session + 1);
});
rememberSections();
planSlider();
onPlanChange((external) => {
  if (external) planSlider();
  render();
  updatePlanStatus();
});

new ResizeObserver(resize).observe(stage);
resize();
renderControls();
selectSite(state.siteId);
loadZoneSources(onZoneSourcesLoaded);
renderer.setAnimationLoop(() => {
  controls.update();
  renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
});
