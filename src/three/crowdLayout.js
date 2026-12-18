// Pure geometry of the crowd area (no three.js): an oval RING (4 tracks = concentric ellipses round a small island) with the exit
// neck at the bottom, a long "U" channel on each side (an arm rising to the top corner and bending into the ring) and a band over
// the top of the ring. Everything is 4 passengers wide. Units are world units; `cs` scales the whole thing with the screen width.
const PI = Math.PI;
const RING_ROWS = 34;
const STEP = 0.5; // degrees between outline points (squarer rings need many points on their straight parts)
const RAD = PI / 180;

export const BASE = { ALONG: 0.5, LANE_W: 2.3, ISL_X: 2.85, ISL_Z: 1.07, RING_DROP: 6.7, ARM_X: 5.7, ARM_Y0: 3.7, ARM_TOP: 7.1, JOIN_A: 80, RING_KX: 1.3, JOIN_PHI: 38, BAND_A: 78 };

/**
 * Five ring shapes, one per stage. Same rules and topology everywhere (4 tracks, two arms, a gate at the bottom); only the outline
 * changes: N is the "squareness" of the ring (2 = ellipse, > 2 squarer, < 2 pointier), ISL_X / ISL_Z the size of the island.
 */
export const VARIANTS = [
  { name: 'Classic', N: 2, ISL_X: 2.85, ISL_Z: 1.07 },
  { name: 'Racetrack', N: 3.4, ISL_X: 2.95, ISL_Z: 0.95 },
  { name: 'Round', N: 2, ISL_X: 2.2, ISL_Z: 1.75 },
  { name: 'Block', N: 5, ISL_X: 2.7, ISL_Z: 1.15 },
  { name: 'Diamond', N: 1.55, ISL_X: 3.0, ISL_Z: 1.3 },
];
/** Stage 0..4 of a level (matches the difficulty tiers). */
export function stageOf(id) {
  return id <= 20 ? 0 : id <= 100 ? 1 : id <= 300 ? 2 : id <= 600 ? 3 : 4;
}
// point on the (super)ellipse of radii rx, rz at angle a (degrees, 0 = top, clockwise), centre (0, cz)
function sup(N, rx, rz, a, cz, sgn = 1) {
  const s = Math.sin(a * RAD); const c = Math.cos(a * RAD);
  const e = 2 / N;
  return [sgn * rx * Math.sign(s) * Math.abs(s) ** e, cz - rz * Math.sign(c) * Math.abs(c) ** e];
}

export function buildCrowd(cs, qBot, variant = 0) {
  const V = VARIANTS[variant] || VARIANTS[0]; const N = V.N;
  const LW = BASE.LANE_W * cs; const IX = V.ISL_X * cs; const IZ = V.ISL_Z * cs;
  const cz = qBot - BASE.RING_DROP * cs;
  const along = BASE.ALONG * cs;
  const OX = IX + LW * BASE.RING_KX + 0.2 * cs; const OZ = IZ + LW + 0.2 * cs;
  const qs = [0, 1, 2, 3].map((k) => ((k + 0.5) / 4) * LW);
  const ring = (rx, rz, sgn, a0, a1, step) => {
    const o = [];
    for (let a = a0; step < 0 ? a >= a1 : a <= a1; a += step) o.push(sup(N, rx, rz, a, cz, sgn));
    return o;
  };
  const bez = (p0, p1, p2, p3, n) => {
    const o = [];
    for (let i = 1; i <= n; i++) {
      const t = i / n; const u = 1 - t;
      o.push([u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]]);
    }
    return o;
  };
  const finish = (tracks) => {
    const pts = tracks[1].map((p, i) => [(p[0] + tracks[2][i][0]) / 2, (p[1] + tracks[2][i][1]) / 2]);
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    return { pts, cum, len: cum[cum.length - 1], tracks };
  };
  // ---- the two U lanes: exit -> ring bottom -> bend out -> up the arm
  // all four tracks start at the same angle, where the middle track is +-0.55 cs from the centre line (an ellipse: the classic 174 degrees)
  const startA = N === 2 ? 174 : 180 - Math.asin(Math.min(1, (0.55 * cs) / (IX + LW * BASE.RING_KX * 0.5)) ** (N / 2)) / RAD;
  const armLanes = [-1, 1].map((sgn) => {
    const joinIdx = [];
    const tracks = qs.map((q) => {
      const o = ring(IX + q * BASE.RING_KX, IZ + q, sgn, startA, BASE.JOIN_A, -STEP);
      joinIdx.push(o.length - 1);
      const p0 = o[o.length - 1];
      const pr = o[o.length - 2];
      const e = [sgn * (BASE.ARM_X * cs + q), cz - BASE.ARM_Y0 * cs];
      const h = Math.hypot(e[0] - p0[0], e[1] - p0[1]) * 0.5;
      // the strip leaves the ring at an angle (outwards and up), like the arms of the reference, not along the ring
      const phi = BASE.JOIN_PHI * RAD;
      const c1 = [p0[0] + sgn * Math.cos(phi) * h, p0[1] - Math.sin(phi) * h];
      const c2 = [e[0], e[1] + h * 0.9];
      o.push(...bez(p0, c1, c2, e, 18));
      const top = cz - BASE.ARM_TOP * cs;
      for (let k = 1; k <= 8; k++) o.push([e[0], e[1] + ((top - e[1]) * k) / 8]);
      return o;
    });
    const ln = finish(tracks);
    ln.sgn = sgn;
    ln.join = joinIdx[0];
    return ln;
  });
  // ---- band over the top of the ring (front = its left end)
  const bandTracks = qs.map((q) => ring(IX + q * BASE.RING_KX, IZ + q, 1, -BASE.BAND_A, BASE.BAND_A, STEP));
  const band = finish(bandTracks);
  band.sgn = 0;
  const lanes = [...armLanes, band];

  // ---- rails (white walls) as polylines
  const chaikin = (pts) => { // rounds the corners (endpoints stay put)
    let q = pts;
    for (let it = 0; it < 2; it++) {
      const o = [q[0]];
      for (let i = 0; i < q.length - 1; i++) {
        const a = q[i]; const b = q[i + 1];
        o.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
      }
      o.push(q[q.length - 1]);
      q = o;
    }
    return q;
  };
  const push = (arr, pts, closed = false) => { if (pts.length > 1) arr.push({ pts: closed || pts.length < 4 ? pts : chaikin(pts), closed }); };
  const rails = [];
  const edge = (A, B, k, d) => {
    const dx = A[k][0] - B[k][0]; const dz = A[k][1] - B[k][1]; const l = Math.hypot(dx, dz) || 1;
    return [A[k][0] + (dx / l) * d, A[k][1] + (dz / l) * d];
  };
  push(rails, ring(IX - 0.14 * cs, IZ - 0.14 * cs, 1, 0, 360, STEP * 2), true); // island
  const basin = []; // the basin-side walls of the arms (used to close the ring rim)
  armLanes.forEach((ln) => {
    const t0 = ln.tracks[0]; const t3 = ln.tracks[3];
    let run = [];
    t3.forEach((_, k) => {
      const o = edge(t3, t0, k, 0.3 * cs);
      if (Math.abs(o[0]) < 1.3 * cs && o[1] > cz + 1.2 * cs) { push(rails, run); run = []; } else run.push(o); // neck stays open
    });
    push(rails, run); // outer wall: ring bottom -> bend -> arm
    // basin-side wall of the arm: only the part outside the ring, so the circle itself stays open
    const out = (p) => (Math.abs(p[0] / (OX + 0.9 * cs)) ** N + Math.abs((p[1] - cz) / (OZ + 0.9 * cs)) ** N) > 1;
    let k0 = ln.join;
    while (k0 < t0.length - 1 && !out(edge(t0, t3, k0, 0.3 * cs))) k0++;
    const inner = t0.slice(k0).map((_, k) => edge(t0, t3, k + k0, 0.3 * cs));
    basin.push(inner);
  });
  // rim over the top of the ring: stops where it meets an arm wall
  const rim = (sgn) => {
    const o = [];
    for (let a = 0; a <= 130; a += STEP) {
      const p = sup(N, OX, OZ, a, cz, sgn);
      if (a > BASE.JOIN_A - 30) break; // open where the arms come in
      o.push(p);
    }
    return o;
  };
  const rl = rim(-1).reverse(); const rr = rim(1);
  // one continuous wall: left arm's inner wall -> rim over the top of the circle -> right arm's inner wall
  push(rails, [...basin[0].slice().reverse(), ...rl, ...rr.slice(1), ...basin[1]]);
  push(rails, [[-1.25 * cs, cz + IZ + LW + 0.15 * cs], [-1.25 * cs, qBot + 0.4]]);
  push(rails, [[1.25 * cs, cz + IZ + LW + 0.15 * cs], [1.25 * cs, qBot + 0.4]]);
  return { variant, N, cz, lanes, rails, along, LW, IX, IZ, zTop: cz - BASE.ARM_TOP * cs, half: BASE.ARM_X * cs + LW + 0.3 * cs };
}

/** World position (x, z) and heading of slot k (0 = front) of a lane: rows of four, one passenger per track, snake order. */
export function slotOf(crowd, cs, lane, k, QW = 4) {
  const row = Math.floor(k / QW);
  const c = k - row * QW;
  const track = row % 2 ? QW - 1 - c : c;
  const ln = crowd.lanes[lane];
  const d = Math.min((ln.d0 ?? 0.3 * cs) + row * crowd.along, ln.len);
  const { cum } = ln;
  let lo = 1; let hi = cum.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < d) lo = mid + 1; else hi = mid; }
  const span = cum[lo] - cum[lo - 1] || 1;
  const f = Math.min(1, Math.max(0, (d - cum[lo - 1]) / span));
  const a = ln.tracks[track][lo - 1]; const b = ln.tracks[track][lo];
  const m0 = ln.pts[lo - 1]; const m1 = ln.pts[lo];
  return { x: a[0] + (b[0] - a[0]) * f, z: a[1] + (b[1] - a[1]) * f, dx: m0[0] - m1[0], dz: m0[1] - m1[1] };
}

/**
 * The circle: a closed clockwise ring (4 concentric ellipse tracks round the island) that the passengers ride. Every track carries
 * its own passengers at an equal spacing (outer tracks hold more) and all of them move at the same speed. It also fixes where each
 * arm's queue starts (just clear of the ring) and where an arm's front passenger steps onto each track (`entries`).
 */
export function buildRing(crowd, cs) {
  const { cz, IX, IZ, LW, along, N = 2 } = crowd;
  const qs = [0, 1, 2, 3].map((k) => ((k + 0.5) / 4) * LW);
  const tracks = qs.map((q) => {
    const o = [];
    for (let a = 0; a <= 360; a += STEP) o.push(sup(N, IX + q * BASE.RING_KX, IZ + q, a, cz));
    return o;
  });
  const lens = (poly) => { const c = [0]; for (let i = 1; i < poly.length; i++) c.push(c[i - 1] + Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1])); return c; };
  const tcum = tracks.map(lens);
  const tlen = tcum.map((c) => c[c.length - 1]);
  // rows of four side by side (one passenger per track, on the same radial line): every track holds the same number of rows,
  // so the rows stay together all the way round (the outer tracks just have wider gaps between their passengers)
  const rows = RING_ROWS; // always 34 rows of four = 136 seats (the rules rely on it); a bigger ring just spaces the rows a little wider
  const tp = tlen.map((l) => l / rows);
  const seats = [];
  for (let i = 0; i < rows; i++) for (let t = 0; t < 4; t++) seats.push({ t, i, base: tlen[t] * 0.44 });
  const ring = { tracks, tcum, tlen, tp, seats, rows, flowLen: tlen[1], entries: [], armRows: [] };
  // each arm's queue starts a little way up the bend, so the front passenger can step onto the ring
  const clear = 0.12 * cs; // keep arm passengers this far from every ring track
  const dense = [];
  tracks.forEach((t) => t.forEach((p) => dense.push(p)));
  crowd.lanes.slice(0, 2).forEach((ln, li) => {
    let i0 = ln.join;
    for (; i0 < ln.pts.length - 1; i0++) {
      let ok = true;
      for (let t = 0; t < 4 && ok; t++) {
        const p = ln.tracks[t][i0];
        for (let k = 0; k < dense.length; k++) if (Math.hypot(p[0] - dense[k][0], p[1] - dense[k][1]) < clear) { ok = false; break; }
      }
      if (ok) break;
    }
    ln.d0 = ln.cum[i0];
    ring.armRows[li] = Math.max(1, Math.floor((ln.len - ln.d0 - 0.2 * cs) / along) + 1);
    const f = slotOf(crowd, cs, li, 0, 4);
    ring.entries[li] = tracks.map((tr, t) => {
      let best = 0; let bd = 1e9;
      tr.forEach((p, k) => { const d = Math.hypot(p[0] - f.x, p[1] - f.z); if (d < bd) { bd = d; best = k; } });
      return tcum[t][best];
    });
  });
  return ring;
}

/** Pose on ring track t at arc distance S: {x, z, dx, dz}. dx/dz = direction of travel (clockwise). */
export function ringPose(ring, t, S, out = {}) {
  const T = ring.tlen[t];
  S = ((S % T) + T) % T;
  const cum = ring.tcum[t];
  let lo = 1; let hi = cum.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < S) lo = mid + 1; else hi = mid; }
  const span = cum[lo] - cum[lo - 1] || 1;
  const f = Math.min(1, Math.max(0, (S - cum[lo - 1]) / span));
  const a = ring.tracks[t][lo - 1]; const b = ring.tracks[t][lo];
  out.x = a[0] + (b[0] - a[0]) * f;
  out.z = a[1] + (b[1] - a[1]) * f;
  out.dx = b[0] - a[0];
  out.dz = b[1] - a[1];
  return out;
}

/**
 * Arc distance on ring track t for fraction `fr` (0..1) round the ring, 0 = top, clockwise. The fraction is measured along the middle
 * track (equal spacing there) and the same point of the ellipse is used on every track, so the four of a row share one radial line.
 */
export function ringArc(ring, t, fr) {
  const m = ring.tcum[1];
  const target = (((fr % 1) + 1) % 1) * ring.tlen[1];
  let lo = 1; let hi = m.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (m[mid] < target) lo = mid + 1; else hi = mid; }
  const idx = lo - 1 + (target - m[lo - 1]) / ((m[lo] - m[lo - 1]) || 1);
  const c = ring.tcum[t];
  const i0 = Math.floor(idx);
  return c[i0] + (c[Math.min(i0 + 1, c.length - 1)] - c[i0]) * (idx - i0);
}
