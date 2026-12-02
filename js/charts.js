const Charts = (() => {
  const W = 380;
  const H = 140;
  const M = {l: 46, r: 12, t: 12, b: 30};
  const PLOT_W = W - M.l - M.r;
  const PLOT_H = H - M.t - M.b;

  const pathData = (points) => points.map(([px, py], i) => `${i ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`).join("");

  function svgEl(tag, attrs, text) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function niceStep(range, count) {
    const raw = range / count;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const norm = raw / mag;
    return (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  }

  function axisTicks(min, max, count) {
    const top = max - min < 1e-9 ? min + 1 : max;
    const step = niceStep(top - min, count);
    const lo = Math.floor(min / step + 1e-9) * step;
    const hi = Math.ceil(top / step - 1e-9) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toFixed(6)));
    return {lo, hi, ticks};
  }

  function fmtTick(v, unit) {
    const abs = Math.abs(v);
    const s = Number.isInteger(v) || abs >= 100 ? String(Math.round(v)) : abs >= 1 ? v.toFixed(1) : v.toFixed(2);
    return unit ? `${s} ${unit}` : s;
  }

  const text = (f, x, y, anchor, content, color = f.theme.ink2) => {
    f.svg.append(svgEl("text", {x, y, "text-anchor": anchor, "font-size": 10, fill: color}, content));
  };

  const titled = (f, tag, attrs, title) => {
    const el = svgEl(tag, attrs);
    el.append(svgEl("title", {}, title));
    f.svg.append(el);
  };

  function frame(theme, {yMin = 0, yMax, yUnit = "", xMin, xMax, xUnit = "", xLabel = ""}) {
    const f = {svg: svgEl("svg", {viewBox: `0 0 ${W} ${H}`, role: "img"}), theme, x: null};
    const ya = axisTicks(yMin, yMax, 3);
    f.y = (v) => M.t + PLOT_H * (1 - (Math.max(ya.lo, Math.min(ya.hi, v)) - ya.lo) / (ya.hi - ya.lo));
    ya.ticks.forEach((tick) => {
      f.svg.append(svgEl("line", {x1: M.l, x2: W - M.r, y1: f.y(tick), y2: f.y(tick), stroke: tick === 0 ? theme.axis : theme.grid, "stroke-width": 1}));
      text(f, M.l - 5, f.y(tick) + 3.5, "end", fmtTick(tick, yUnit));
    });
    if (xMin !== undefined) {
      const xa = axisTicks(xMin, xMax, 4);
      f.x = (v) => M.l + PLOT_W * (v - xa.lo) / (xa.hi - xa.lo);
      xa.ticks.forEach((tick) => text(f, f.x(tick), H - M.b + 13, "middle", fmtTick(tick, xUnit)));
    }
    text(f, W - M.r, H - 3, "end", xLabel);
    return f;
  }

  const indexX = (n) => (i) => M.l + PLOT_W * (n > 1 ? i / (n - 1) : 0.5);

  function linePath(f, points, color, width) {
    f.svg.append(svgEl("path", {d: pathData(points), fill: "none", stroke: color, "stroke-width": width, "stroke-linejoin": "round", "stroke-linecap": "round"}));
  }

  function hitDot(f, px, py, title, {r = 5, fill = "transparent", stroke = "none"} = {}) {
    titled(f, "circle", {cx: px, cy: py, r, fill, stroke, "stroke-width": 2}, title);
  }

  function refLineY(f, value, label) {
    const yy = f.y(value);
    f.svg.append(svgEl("line", {x1: M.l, x2: W - M.r, y1: yy, y2: yy, stroke: f.theme.ink, "stroke-width": 1}));
    text(f, W - M.r, yy - 4, "end", label, f.theme.ink);
  }

  function refLineX(f, value, label) {
    const xx = f.x(value);
    const right = xx > W * 0.7;
    f.svg.append(svgEl("line", {x1: xx, x2: xx, y1: M.t, y2: H - M.b, stroke: f.theme.ink, "stroke-width": 1}));
    text(f, right ? xx - 4 : xx + 4, M.t + 9, right ? "end" : "start", label, f.theme.ink);
  }

  const chart = (f, ...caption) => ({svg: f.svg, caption});

  const BUILDERS = {
    coreDist({pts, params, theme}) {
      const values = Clustering.sessionCoreDistances(pts, params.minSessions);
      if (values.length < 2) return null;
      const f = frame(theme, {yMax: Math.max(values.at(-1), params.eps) * 1.05, yUnit: "m", xLabel: "trees, sorted by distance"});
      const x = indexX(values.length);
      linePath(f, values.map((v, i) => [x(i), f.y(v)]), theme.series[0], 2);
      values.forEach((v, i) => hitDot(f, x(i), f.y(v), `${v.toFixed(2)} m`));
      refLineY(f, params.eps, `radius ${params.eps} m`);
      const sessions = `${params.minSessions} ${plural(params.minSessions, "session")}`;
      return chart(f,
        `Radius each tree needs to seed a cluster, so that it has a neighbor and its neighborhood spans ${sessions}, sorted.`,
        "Trees below the radius line can seed a cluster, and where the curve bends upward is a natural radius.");
    },

    dendro({pts, res, params, theme, colorOf}) {
      const n = pts.length;
      const merges = res.merges;
      if (!merges || !merges.length) return null;
      const order = [];
      const stack = [n + merges.length - 1];
      while (stack.length) {
        const k = stack.pop();
        if (k < n) order.push(k);
        else stack.push(merges[k - n].b, merges[k - n].a);
      }
      const f = frame(theme, {yMax: Math.max(merges.at(-1).height, params.cut) * 1.05, yUnit: "m", xLabel: "trees in dendrogram order"});
      const x = indexX(n);
      const nodes = new Map(order.map((leaf, i) => [leaf, {x: x(i), y: f.y(0), label: res.labels[leaf]}]));
      merges.forEach((m, k) => {
        const a = nodes.get(m.a);
        const b = nodes.get(m.b);
        const same = a.label === b.label && a.label >= 0 && m.height <= params.cut;
        const yy = f.y(m.height);
        titled(f, "path", {
          d: `M${a.x.toFixed(1)},${a.y.toFixed(1)}V${yy.toFixed(1)}H${b.x.toFixed(1)}V${b.y.toFixed(1)}`,
          fill: "none", stroke: same ? colorOf(a.label) : theme.ink2, "stroke-width": same ? 1.5 : 1,
        }, `merge of ${m.size} trees at ${m.height.toFixed(2)} m`);
        nodes.set(n + k, {x: (a.x + b.x) / 2, y: yy, label: same ? a.label : -2});
      });
      refLineY(f, params.cut, `cut ${params.cut} m`);
      return chart(f,
        "Each bracket joins two groups at the height of their linkage distance.",
        "Branches below the cut line form the clusters, colored like the map.");
    },

    scan({res, params, theme}) {
      if (!res.nullLLR || !res.nullLLR.length) return null;
      const top = Math.max(...res.nullLLR, ...res.candidates.map((c) => c.llr), res.critical) * 1.05 || 1;
      const bins = 24;
      const counts = new Array(bins).fill(0);
      res.nullLLR.forEach((v) => {
        counts[Math.min(bins - 1, Math.floor(v / top * bins))]++;
      });
      const f = frame(theme, {yMax: Math.max(...counts), xMin: 0, xMax: top, xLabel: "log-likelihood ratio of the strongest circle"});
      const bw = f.x(top / bins) - f.x(0);
      counts.forEach((c, i) => {
        if (!c) return;
        const yy = f.y(c);
        titled(f, "rect", {x: f.x(i * top / bins) + 1, y: yy, width: Math.max(1, bw - 2), height: f.y(0) - yy, fill: theme.axis}, `${c} random runs`);
      });
      refLineX(f, res.critical, `p = ${params.alpha}`);
      let significantCount = 0;
      res.candidates.slice(0, 6).forEach((c) => {
        const xx = f.x(c.llr);
        const significant = c.p <= params.alpha;
        f.svg.append(svgEl("line", {
          x1: xx, x2: xx, y1: M.t + 14, y2: H - M.b,
          stroke: significant ? theme.ink : theme.ink2, "stroke-width": significant ? 1.5 : 1,
        }));
        if (significant) text(f, xx, M.t + 22, "middle", `C${res.remap.get(significantCount++) + 1}`, theme.ink);
      });
      return chart(f,
        "Grey bars show the strongest circle found in each of 199 random placements.",
        "Vertical lines are the circles found in the real data, and those right of the p line are significant clusters.");
    },
  };

  const build = (kind, ctx) => BUILDERS[kind](ctx);

  function curve(theme, rs, obs, env, {yUnit, fmt, marker, caption}) {
    const all = [...obs, ...env.map((e) => e.lo), ...env.map((e) => e.hi)];
    const f = frame(theme, {yMin: Math.min(0, ...all), yMax: Math.max(...all), yUnit, xMin: 0, xMax: rs.at(-1), xUnit: "m", xLabel: "distance r"});
    const band = [...rs.map((r, i) => [f.x(r), f.y(env[i].hi)]), ...rs.map((r, i) => [f.x(r), f.y(env[i].lo)]).reverse()];
    f.svg.append(svgEl("path", {d: `${pathData(band)}Z`, fill: theme.series[0], "fill-opacity": 0.12, stroke: "none"}));
    linePath(f, rs.map((r, i) => [f.x(r), f.y(env[i].mean)]), theme.ink2, 1);
    linePath(f, rs.map((r, i) => [f.x(r), f.y(obs[i])]), theme.series[0], 2);
    rs.forEach((r, i) => hitDot(f, f.x(r), f.y(obs[i]), `${r} m: observed ${fmt(obs[i])}, random ${fmt(env[i].lo)} to ${fmt(env[i].hi)}`));
    if (marker !== undefined) refLineX(f, marker, `${marker} m`);
    return chart(f, ...caption);
  }

  function append(el, {svg, caption}) {
    el.append(svg, Object.assign(document.createElement("p"), {className: "cap", textContent: caption.join(" ")}));
  }

  return {build, curve, append};
})();
