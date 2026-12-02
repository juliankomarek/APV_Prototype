const Clustering = (() => {
  const {distanceMatrix} = Geometry;

  const sortedRows = (D) => D.map((row) => [...row].sort((a, b) => a - b));

  const expandClusters = (n, neighbors, isCore) => {
    const labels = new Array(n).fill(-2);
    let next = 0;
    for (let i = 0; i < n; i++) {
      if (labels[i] !== -2) continue;
      const N = neighbors(i);
      if (!isCore(i, N)) {
        labels[i] = -1;
        continue;
      }
      const c = next++;
      labels[i] = c;
      const queue = [...N];
      while (queue.length) {
        const j = queue.pop();
        if (labels[j] === -1) {
          labels[j] = c;
          continue;
        }
        if (labels[j] !== -2) continue;
        labels[j] = c;
        const Nj = neighbors(j);
        if (isCore(j, Nj)) queue.push(...Nj);
      }
    }
    return labels;
  };

  const withinRadius = (pts, eps) => {
    const D = distanceMatrix(pts);
    return (i) => D[i].flatMap((d, j) => (d <= eps ? [j] : []));
  };

  const sessionDbscan = (pts, {eps, minSessions}) => {
    const isCore = (i, N) => N.length >= 2 && new Set(N.map((j) => pts[j].session)).size >= minSessions;
    return {labels: expandClusters(pts.length, withinRadius(pts, eps), isCore)};
  };

  const sessionCoreDistances = (pts, minSessions) => distanceMatrix(pts)
    .map((row, i) => {
      const others = row.map((d, j) => [d, j]).filter(([, j]) => j !== i).sort((a, b) => a[0] - b[0]);
      if (!others.length) return Infinity;
      const sessions = new Set([pts[i].session]);
      let needed = others[0][0];
      for (const [d, j] of others) {
        if (sessions.size >= minSessions) break;
        sessions.add(pts[j].session);
        needed = Math.max(needed, d);
      }
      return sessions.size >= minSessions ? needed : Infinity;
    })
    .filter(Number.isFinite)
    .sort((a, b) => a - b);

  const minimumSpanningTree = (n, weight) => {
    const inTree = new Array(n).fill(false);
    const best = new Array(n).fill(Infinity);
    const from = new Array(n).fill(-1);
    const edges = [];
    best[0] = 0;
    for (let it = 0; it < n; it++) {
      let u = -1;
      for (let i = 0; i < n; i++) {
        if (!inTree[i] && (u === -1 || best[i] < best[u])) u = i;
      }
      inTree[u] = true;
      if (from[u] >= 0) edges.push([from[u], u, best[u]]);
      for (let v = 0; v < n; v++) {
        if (inTree[v]) continue;
        const w = weight(u, v);
        if (w < best[v]) {
          best[v] = w;
          from[v] = u;
        }
      }
    }
    return edges.sort((a, b) => a[2] - b[2]);
  };

  const singleLinkageTree = (n, sortedEdges) => {
    const uf = [...Array(n).keys()];
    const find = (a) => {
      while (uf[a] !== a) {
        uf[a] = uf[uf[a]];
        a = uf[a];
      }
      return a;
    };
    const compNode = [...Array(n).keys()];
    const nodes = Array.from({length: n}, () => ({size: 1}));
    for (const [a, b, w] of sortedEdges) {
      const ra = find(a);
      const rb = find(b);
      const left = compNode[ra];
      const right = compNode[rb];
      nodes.push({left, right, dist: w, size: nodes[left].size + nodes[right].size});
      uf[rb] = ra;
      compNode[ra] = nodes.length - 1;
    }
    return nodes;
  };

  const HDBSCAN_ROOT = 0;

  const condenseTree = (nodes, n, minSize) => {
    const leavesOf = (node) => {
      const out = [];
      const stack = [node];
      while (stack.length) {
        const k = stack.pop();
        if (k < n) out.push(k);
        else stack.push(nodes[k].left, nodes[k].right);
      }
      return out;
    };
    const birth = [0];
    const parentOf = [-1];
    const childClusters = [[]];
    const fallOut = [[]];
    const pointParent = new Array(n).fill(HDBSCAN_ROOT);
    const stack = [[nodes.length - 1, HDBSCAN_ROOT]];
    while (stack.length) {
      const [node, label] = stack.pop();
      const nd = nodes[node];
      const lambda = nd.dist > 0 ? 1 / nd.dist : 1e12;
      const kids = [nd.left, nd.right];
      if (kids.every((k) => nodes[k].size >= minSize)) {
        for (const k of kids) {
          const cl = birth.length;
          birth[cl] = lambda;
          parentOf[cl] = label;
          childClusters[cl] = [];
          fallOut[cl] = [];
          childClusters[label].push({cl, lambda, size: nodes[k].size});
          stack.push([k, cl]);
        }
        continue;
      }
      for (const k of kids) {
        if (nodes[k].size >= minSize) {
          stack.push([k, label]);
          continue;
        }
        for (const leaf of leavesOf(k)) {
          fallOut[label].push(lambda);
          pointParent[leaf] = label;
        }
      }
    }
    return {birth, parentOf, childClusters, fallOut, pointParent};
  };

  const selectStableClusters = ({birth, childClusters, fallOut}) => {
    const stability = birth.map((b, cl) => {
      const fromPoints = fallOut[cl].reduce((s, lam) => s + (lam - b), 0);
      const fromSplits = childClusters[cl].reduce((s, c) => s + (c.lambda - b) * c.size, 0);
      return fromPoints + fromSplits;
    });
    const selected = new Array(birth.length).fill(false);
    const deselectBelow = (cl) => {
      for (const c of childClusters[cl]) {
        selected[c.cl] = false;
        deselectBelow(c.cl);
      }
    };
    for (let cl = birth.length - 1; cl > HDBSCAN_ROOT; cl--) {
      const kids = childClusters[cl];
      if (!kids.length) {
        selected[cl] = true;
        continue;
      }
      const childSum = kids.reduce((s, c) => s + stability[c.cl], 0);
      if (childSum > stability[cl]) {
        stability[cl] = childSum;
      } else {
        selected[cl] = true;
        deselectBelow(cl);
      }
    }
    return selected;
  };

  const hdbscan = (pts, {minClusterSize}) => {
    const n = pts.length;
    const minSize = Math.max(2, minClusterSize);
    if (n < minSize) return {labels: new Array(n).fill(-1), lines: []};
    const D = distanceMatrix(pts);
    const core = sortedRows(D).map((row) => row[minSize - 1]);
    const edges = minimumSpanningTree(n, (i, j) => Math.max(core[i], core[j], D[i][j]));
    const tree = condenseTree(singleLinkageTree(n, edges), n, minSize);
    const selected = selectStableClusters(tree);
    const labels = tree.pointParent.map((p) => {
      let q = p;
      while (q !== HDBSCAN_ROOT && !selected[q]) q = tree.parentOf[q];
      return q === HDBSCAN_ROOT ? -1 : q;
    });
    return {labels, lines: edges.map(([a, b]) => [a, b])};
  };

  const hillClimb = (pts, bandwidth) => {
    const h2 = 2 * bandwidth * bandwidth;
    return pts.map((p) => {
      let x = p.x;
      let y = p.y;
      for (let it = 0; it < 500; it++) {
        let w = 0;
        let sx = 0;
        let sy = 0;
        for (const q of pts) {
          const k = Math.exp(-((x - q.x) ** 2 + (y - q.y) ** 2) / h2);
          w += k;
          sx += k * q.x;
          sy += k * q.y;
        }
        const nx = sx / w;
        const ny = sy / w;
        const moved = Math.hypot(nx - x, ny - y);
        x = nx;
        y = ny;
        if (moved < 1e-5) break;
      }
      return {x, y};
    });
  };

  const groupModes = (modes, tolerance) => {
    const centers = [];
    const raw = modes.map((m) => {
      const hit = centers.findIndex((c) => Math.hypot(c.x - m.x, c.y - m.y) < tolerance);
      if (hit >= 0) return hit;
      centers.push(m);
      return centers.length - 1;
    });
    return {centers, raw};
  };

  const meanShift = (pts, {bandwidth, minSize}) => {
    const {centers, raw} = groupModes(hillClimb(pts, bandwidth), bandwidth / 2);
    const sizes = centers.map((_, c) => raw.filter((r) => r === c).length);
    const labels = raw.map((r) => (sizes[r] >= minSize ? r : -1));
    return {labels, marks: centers.filter((_, c) => sizes[c] >= minSize).map((c) => ({...c, kind: "density peak"}))};
  };

  const LINKAGE_UPDATE = {
    single: (dca, dcb) => Math.min(dca, dcb),
    complete: (dca, dcb) => Math.max(dca, dcb),
    average: (dca, dcb, h, na, nb) => (na * dca + nb * dcb) / (na + nb),
    ward: (dca, dcb, h, na, nb, nc) => Math.sqrt(((na + nc) * dca * dca + (nb + nc) * dcb * dcb - nc * h * h) / (na + nb + nc)),
  };

  const agglomerative = (pts, {linkage, cut, minSize}) => {
    const n = pts.length;
    if (n < 2) return {labels: new Array(n).fill(minSize <= 1 ? 0 : -1), merges: []};
    const D = distanceMatrix(pts);
    const M = Array.from({length: 2 * n}, () => new Float64Array(2 * n));
    D.forEach((row, i) => row.forEach((d, j) => {
      M[i][j] = d;
    }));
    const size = new Array(2 * n).fill(1);
    const update = LINKAGE_UPDATE[linkage];
    let active = [...Array(n).keys()];
    const merges = [];
    while (active.length > 1) {
      let a = -1;
      let b = -1;
      for (let p = 0; p < active.length; p++) {
        for (let q = p + 1; q < active.length; q++) {
          if (a === -1 || M[active[p]][active[q]] < M[a][b]) {
            a = active[p];
            b = active[q];
          }
        }
      }
      const h = M[a][b];
      const id = n + merges.length;
      size[id] = size[a] + size[b];
      merges.push({a, b, height: h, size: size[id]});
      for (const c of active) {
        if (c === a || c === b) continue;
        const d = update(M[c][a], M[c][b], h, size[a], size[b], size[c]);
        M[id][c] = d;
        M[c][id] = d;
      }
      active = active.filter((x) => x !== a && x !== b);
      active.push(id);
    }
    const parent = [...Array(2 * n).keys()];
    merges.forEach((m, k) => {
      if (m.height > cut) return;
      parent[m.a] = n + k;
      parent[m.b] = n + k;
    });
    const rootOf = (i) => {
      let r = i;
      while (parent[r] !== r) r = parent[r];
      return r;
    };
    const roots = [...Array(n).keys()].map(rootOf);
    const counts = roots.reduce((m, r) => m.set(r, (m.get(r) || 0) + 1), new Map());
    return {labels: roots.map((r) => (counts.get(r) >= minSize ? r : -1)), merges};
  };

  return {sessionDbscan, sessionCoreDistances, hdbscan, meanShift, agglomerative};
})();
