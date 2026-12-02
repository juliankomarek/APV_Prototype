const Geometry = (() => {
  const distanceMatrix = (pts) => pts.map((a) => pts.map((b) => Math.hypot(a.x - b.x, a.y - b.y)));

  const convexHull = (points) => {
    const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const half = (seq) => seq.reduce((acc, p) => {
      while (acc.length >= 2 && cross(acc[acc.length - 2], acc[acc.length - 1], p) <= 0) acc.pop();
      acc.push(p);
      return acc;
    }, []);
    const lower = half(sorted);
    const upper = half([...sorted].reverse());
    return lower.slice(0, -1).concat(upper.slice(0, -1));
  };

  const circleRing = (x, y, r, steps = 48) => Array.from({length: steps}, (_, k) => ({
    x: x + r * Math.cos(2 * Math.PI * k / steps),
    y: y + r * Math.sin(2 * Math.PI * k / steps),
  }));

  const paddedHull = (points, pad) => convexHull(points.flatMap((p) => circleRing(p.x, p.y, pad, 16)));

  const polygonArea = (ring) => Math.abs(ring.reduce((s, p, i) => {
    const q = ring[(i + 1) % ring.length];
    return s + p.x * q.y - q.x * p.y;
  }, 0)) / 2;

  const bbox = (ring) => ({
    minX: Math.min(...ring.map((p) => p.x)),
    maxX: Math.max(...ring.map((p) => p.x)),
    minY: Math.min(...ring.map((p) => p.y)),
    maxY: Math.max(...ring.map((p) => p.y)),
  });

  const nearBox = (box, p, reach) => p.x >= box.minX - reach && p.x <= box.maxX + reach && p.y >= box.minY - reach && p.y <= box.maxY + reach;

  const pointInPolygon = (p, ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  };

  const segmentDistance = (p, a, b) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  };

  const randomInPolygon = (ring, n, rand) => {
    const b = bbox(ring);
    const out = [];
    while (out.length < n) {
      const p = {x: b.minX + rand() * (b.maxX - b.minX), y: b.minY + rand() * (b.maxY - b.minY)};
      if (pointInPolygon(p, ring)) out.push(p);
    }
    return out;
  };

  const gridInPolygon = (ring, size) => {
    const b = bbox(ring);
    const cells = [];
    for (let x = b.minX + size / 2; x < b.maxX; x += size) {
      for (let y = b.minY + size / 2; y < b.maxY; y += size) {
        if (pointInPolygon({x, y}, ring)) cells.push({x, y});
      }
    }
    return cells;
  };

  const gridCell = (grid, k) => ({
    x: grid.x0 + (k % grid.cols + 0.5) * grid.res,
    y: grid.y0 - (Math.floor(k / grid.cols) + 0.5) * grid.res,
  });

  const contourSegments = (grid, level) => {
    const segs = [];
    const X = (c) => grid.x0 + (c + 0.5) * grid.res;
    const Y = (r) => grid.y0 - (r + 0.5) * grid.res;
    const val = (r, c) => grid.v[r * grid.cols + c];
    for (let r = 0; r < grid.rows - 1; r++) {
      for (let c = 0; c < grid.cols - 1; c++) {
        const corners = [
          [val(r, c), X(c), Y(r)],
          [val(r, c + 1), X(c + 1), Y(r)],
          [val(r + 1, c + 1), X(c + 1), Y(r + 1)],
          [val(r + 1, c), X(c), Y(r + 1)],
        ];
        const hits = [];
        for (let k = 0; k < 4; k++) {
          const [v1, x1, y1] = corners[k];
          const [v2, x2, y2] = corners[(k + 1) % 4];
          if ((v1 >= level) !== (v2 >= level)) {
            const t = (level - v1) / (v2 - v1);
            hits.push({x: x1 + t * (x2 - x1), y: y1 + t * (y2 - y1)});
          }
        }
        if (hits.length >= 2) segs.push([hits[0], hits[1]]);
        if (hits.length === 4) segs.push([hits[2], hits[3]]);
      }
    }
    return segs;
  };

  const chainSegments = (segs) => {
    const key = (p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`;
    const ends = new Map();
    segs.forEach((s, i) => s.forEach((p) => {
      const k = key(p);
      if (!ends.has(k)) ends.set(k, []);
      ends.get(k).push(i);
    }));
    const used = new Uint8Array(segs.length);
    const next = (p) => (ends.get(key(p)) || []).find((i) => !used[i]);
    const grow = (line) => {
      for (let i = next(line.at(-1)); i !== undefined; i = next(line.at(-1))) {
        used[i] = 1;
        const [a, b] = segs[i];
        line.push(key(a) === key(line.at(-1)) ? b : a);
      }
      return line;
    };
    return segs.flatMap((s, i) => {
      if (used[i]) return [];
      used[i] = 1;
      return [grow(grow([s[0], s[1]]).reverse())];
    });
  };

  const mulberry32 = (seed) => () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const quantile = (sorted, q) => {
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.min(lo + 1, sorted.length - 1);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  };

  return {
    distanceMatrix, convexHull, circleRing, paddedHull, polygonArea, bbox, nearBox, pointInPolygon, segmentDistance,
    randomInPolygon, gridInPolygon, gridCell, contourSegments, chainSegments, mulberry32, quantile,
  };
})();
