const SpatialStats = (() => {
  const {distanceMatrix, randomInPolygon, circleRing, mulberry32, quantile} = Geometry;

  const SCAN_MIN_R = 1;

  const scanCircles = (pts, env, maxR, keepMembers) => {
    const N = pts.length;
    const T = env.cells.length;
    const out = [];
    pts.forEach((p, i) => {
      const dp = pts.map((q, j) => [Math.hypot(q.x - p.x, q.y - p.y), j]).sort((a, b) => a[0] - b[0]);
      const dc = env.cells.map((q) => Math.hypot(q.x - p.x, q.y - p.y)).filter((d) => d <= Math.max(maxR, SCAN_MIN_R)).sort((a, b) => a - b);
      let ci = 0;
      for (let m = 1; m < N; m++) {
        const r = dp[m][0];
        if (r > maxR) break;
        if (m + 1 < N && dp[m + 1][0] === r) continue;
        const c = m + 1;
        const rEff = Math.max(r, SCAN_MIN_R);
        while (ci < dc.length && dc[ci] <= rEff) ci++;
        const E = N * Math.max(ci, 1) / T;
        if (c <= E) continue;
        const llr = c * Math.log(c / E) + (N - c > 0 ? (N - c) * Math.log((N - c) / (N - E)) : 0);
        out.push(keepMembers ? {i, r, c, E, llr, members: dp.slice(0, m + 1).map((d) => d[1])} : {llr});
      }
    });
    return out;
  };

  const kulldorff = (pts, {maxR, alpha}, env) => {
    const N = pts.length;
    const R = 199;
    if (N < 2) return {labels: new Array(N).fill(-1), areas: [], nullLLR: [], candidates: []};
    const circles = scanCircles(pts, env, maxR, true).sort((a, b) => b.llr - a.llr);
    const taken = new Set();
    const candidates = [];
    for (const c of circles) {
      if (candidates.length >= 10) break;
      if (c.members.some((m) => taken.has(m))) continue;
      c.members.forEach((m) => taken.add(m));
      candidates.push(c);
    }
    const rand = mulberry32(7);
    const nullLLR = Array.from({length: R}, () => {
      const sim = randomInPolygon(env.region, N, rand);
      return scanCircles(sim, env, maxR, false).reduce((m, c) => Math.max(m, c.llr), 0);
    }).sort((a, b) => a - b);
    candidates.forEach((c) => {
      c.p = (1 + nullLLR.filter((v) => v >= c.llr).length) / (R + 1);
    });
    const significant = candidates.filter((c) => c.p <= alpha);
    const labels = new Array(N).fill(-1);
    significant.forEach((c, k) => c.members.forEach((m) => {
      labels[m] = k;
    }));
    const areas = significant.map((c, k) => ({
      ring: circleRing(pts[c.i].x, pts[c.i].y, Math.max(c.r, 0.5) + 0.4),
      raw: k,
      tip: `${c.c} trees where ${c.E.toFixed(2)} were expected · LLR ${c.llr.toFixed(2)} · p = ${c.p.toFixed(3)}`,
    }));
    return {labels, areas, nullLLR, candidates, critical: quantile(nullLLR, 1 - alpha)};
  };

  const R_GRID = Array.from({length: 30}, (_, i) => (i + 1) * 0.5);

  const nearestOtherSession = (P, sessions) => {
    const D = distanceMatrix(P);
    return D.map((row, i) => row.reduce((m, d, j) => (sessions[j] !== sessions[i] && d < m ? d : m), Infinity));
  };

  const ripleyL = (P, area) => {
    const N = P.length;
    const D = distanceMatrix(P);
    const pairs = D.flatMap((row, i) => row.filter((_, j) => j !== i)).sort((a, b) => a - b);
    let k = 0;
    return R_GRID.map((r) => {
      while (k < pairs.length && pairs[k] <= r) k++;
      const K = area * k / (N * (N - 1));
      return Math.sqrt(K / Math.PI) - r;
    });
  };

  const agreementAt = (nearest, r) => 100 * nearest.filter((d) => d <= r).length / nearest.length;

  const envelope = (sims, obs) => obs.map((_, i) => {
    const col = sims.map((s) => s[i]).sort((a, b) => a - b);
    return {lo: quantile(col, 0.025), hi: quantile(col, 0.975), mean: col.reduce((s, v) => s + v, 0) / col.length};
  });

  const compare = (obsValue, simValues) => {
    const sorted = [...simValues].sort((a, b) => a - b);
    return {
      obs: obsValue,
      mean: sorted.reduce((s, v) => s + v, 0) / sorted.length,
      lo: quantile(sorted, 0.025),
      hi: quantile(sorted, 0.975),
      p: (1 + sorted.filter((v) => v >= obsValue).length) / (sorted.length + 1),
    };
  };

  const randomComparison = (pts, {radius, sims}, env) => {
    const N = pts.length;
    const sessions = pts.map((p) => p.session);
    const rand = mulberry32(11);
    const obsNearest = nearestOtherSession(pts, sessions);
    const obsL = ripleyL(pts, env.area);
    const simNearest = [];
    const simL = [];
    for (let s = 0; s < sims; s++) {
      const P = randomInPolygon(env.region, N, rand);
      simNearest.push(nearestOtherSession(P, sessions));
      simL.push(ripleyL(P, env.area));
    }
    const envL = envelope(simL, obsL);
    const meanL = envL.map((e) => e.mean);
    const maxDev = (curve) => Math.max(...curve.map((v, i) => Math.abs(v - meanL[i])));
    const devObs = maxDev(obsL);
    const pL = (1 + simL.filter((c) => maxDev(c) >= devObs).length) / (sims + 1);
    const obsA = R_GRID.map((r) => agreementAt(obsNearest, r));
    const envA = envelope(simNearest.map((nr) => R_GRID.map((r) => agreementAt(nr, r))), obsA);
    const at = (r) => ({r, ...compare(agreementAt(obsNearest, r), simNearest.map((nr) => agreementAt(nr, r)))});
    return {
      rs: R_GRID,
      L: {obs: obsL, env: envL, p: pL},
      A: {obs: obsA, env: envA},
      chosen: at(radius),
      rows: [...new Set([2, CANOPY_R, 5, 8, radius])].sort((a, b) => a - b).map(at),
      nearest: obsNearest,
      sims,
    };
  };

  return {kulldorff, randomComparison};
})();
