const minSizeParam = (value) => ({key: "minSize", label: "Min. cluster size", min: 1, max: 8, step: 1, value});

const ALGOS = {
  sdbscan: {
    family: "Density-based",
    short: "Session-aware DBSCAN",
    name: "Session-aware DBSCAN",
    blurb: "Groups trees that have neighbors within a fixed radius, and a tree only seeds a cluster when its neighborhood spans several sessions.",
    params: [
      {key: "eps", label: "Radius", min: 1, max: 15, step: 0.5, unit: "m", value: 5},
      {key: "minSessions", label: "Min. sessions", min: 1, max: 6, step: 1, value: 2},
    ],
    run: Clustering.sessionDbscan,
    chart: "coreDist",
  },
  hdbscan: {
    family: "Density-based",
    short: "HDBSCAN",
    name: "HDBSCAN",
    blurb: "Builds a density hierarchy and keeps the most stable clusters, without a fixed radius.",
    params: [{key: "minClusterSize", label: "Min. cluster size", min: 2, max: 10, step: 1, value: 3}],
    run: Clustering.hdbscan,
  },
  meanshift: {
    family: "Density-based",
    short: "Mean shift",
    name: "Mean shift (KDE peaks)",
    blurb: "Moves every tree uphill on a smoothed density surface, and trees reaching the same peak form a cluster.",
    params: [{key: "bandwidth", label: "Bandwidth", min: 1, max: 10, step: 0.5, unit: "m", value: 3}, {...minSizeParam(2), max: 6}],
    run: Clustering.meanShift,
  },
  agglo: {
    family: "Hierarchical",
    short: "Agglomerative",
    name: "Agglomerative clustering",
    blurb: "Merges the two closest groups step by step, and cutting the dendrogram at a height gives the clusters.",
    params: [
      {key: "linkage", label: "Linkage", options: [["complete", "Complete"], ["average", "Average"], ["single", "Single"], ["ward", "Ward"]], value: "complete"},
      {key: "cut", label: "Cut height", min: 1, max: 40, step: 0.5, unit: "m", value: 6},
      minSizeParam(3),
    ],
    run: Clustering.agglomerative,
    chart: "dendro",
  },
  kulldorff: {
    family: "Spatial statistics",
    short: "Kulldorff scan",
    name: "Kulldorff spatial scan",
    blurb: "Scans circles around every tree and keeps those holding significantly more trees than random placement would.",
    params: [
      {key: "maxR", label: "Max. radius", min: 2, max: 15, step: 0.5, unit: "m", value: 8},
      {key: "alpha", label: "Significance level", min: 0.01, max: 0.2, step: 0.01, value: 0.05},
    ],
    run: SpatialStats.kulldorff,
    region: true,
    heavy: true,
    chart: "scan",
  },
  mctest: {
    family: "Spatial statistics",
    short: "Random comparison",
    name: "Comparison with random placement",
    blurb: "Compares the real placements with random placements in the same area, for clustering and for agreement between sessions.",
    params: [
      {key: "radius", label: "Agreement radius", min: 1, max: 10, step: 0.25, unit: "m", value: 3.25},
      {key: "sims", label: "Random runs", min: 99, max: 999, step: 100, value: 199},
    ],
    run: SpatialStats.randomComparison,
    region: true,
    heavy: true,
    kind: "test",
  },
};

const METHOD_FAMILIES = [...new Set(Object.values(ALGOS).map((a) => a.family))];

const defaultParams = () => Object.fromEntries(Object.entries(ALGOS).map(([k, a]) => [k, Object.fromEntries(a.params.map((p) => [p.key, p.value]))]));

const methodResults = new Map();

function runMethod({algo, site, pts, ptsKey, params}) {
  const key = `${site.id}|${ptsKey}|${algo}|${JSON.stringify(params)}`;
  if (!methodResults.has(key)) {
    if (methodResults.size > 400) methodResults.clear();
    methodResults.set(key, ALGOS[algo].run(pts, params, site.env));
  }
  return methodResults.get(key);
}

const clusterMethod = (run) => normalizeClusters(runMethod(run), run.pts);

function normalizeClusters(res, pts) {
  const groups = new Map();
  res.labels.forEach((l, i) => {
    if (l < 0) return;
    if (!groups.has(l)) groups.set(l, []);
    groups.get(l).push(i);
  });
  const meanX = (members) => members.reduce((s, i) => s + pts[i].x, 0) / members.length;
  const ordered = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || meanX(a[1]) - meanX(b[1]));
  const remap = new Map(ordered.map(([l], i) => [l, i]));
  const clusters = ordered.map(([, members], i) => ({id: i, name: `C${i + 1}`, members}));
  const labels = res.labels.map((l) => (l >= 0 ? remap.get(l) : -1));
  const noise = labels.flatMap((l, i) => (l < 0 ? [i] : []));
  const relabel = (items) => (items || []).map((a) => ({...a, label: remap.has(a.raw) ? remap.get(a.raw) : -1}));
  return {...res, labels, clusters, noise, remap, areas: relabel(res.areas), outlines: relabel(res.outlines)};
}

function summarize(site, pts, members) {
  const sessions = [...new Set(members.map((i) => pts[i].session))].sort((a, b) => a - b);
  return {n: members.length, sessions: sessions.map((s) => `S${site.sessions[s].no}`)};
}

const clusterCountsHtml = (res) => {
  const k = res.clusters.length;
  return `<b>${k}</b> ${plural(k, "cluster")} · <b>${res.noise.length}</b> noise`;
};

function clusterTable(site, pts, res, colorOf) {
  const pickable = "title=\"Click to suggest a spot for a final tree\"";
  const rows = res.clusters.map((c) => [`data-cluster="${c.id}" ${pickable}`, `${swatch(colorOf(c.id))}${c.name}`, summarize(site, pts, c.members)]);
  if (res.noise.length) rows.push(["", `${HOLLOW_SWATCH}Noise`, summarize(site, pts, res.noise)]);
  const body = rows.map(([attrs, name, s]) => `<tr ${attrs}><td>${name}</td><td>${s.n}</td><td>${s.sessions.length} · ${s.sessions.join(" ")}</td></tr>`).join("");
  return `<table><thead><tr><th>Cluster</th><th>Trees</th><th>Sessions</th></tr></thead><tbody>${body}</tbody></table>`;
}

function methodSelect(select, value, onChange) {
  select.innerHTML = Object.entries(ALGOS)
    .filter(([, a]) => a.kind !== "test")
    .map(([k, a]) => `<option value="${k}">${a.name}</option>`)
    .join("");
  select.value = value;
  select.addEventListener("change", () => onChange(select.value));
}

function methodControls(container, algo, params, onChange) {
  container.innerHTML = "";
  const def = ALGOS[algo];
  def.params.forEach((p) => paramControl(container, p, () => params[p.key], (v) => {
    params[p.key] = v;
    onChange();
  }, !def.heavy));
}
