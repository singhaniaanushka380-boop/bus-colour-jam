// Pure geometry of the crowd area (no three.js): an oval RING (4 tracks = concentric ellipses round a small island) with the exit
// neck at the bottom, a long "U" channel on each side (an arm rising to the top corner and bending into the ring) and a band over
// the top of the ring. Everything is 4 passengers wide. Units are world units; `cs` scales the whole thing with the screen width.
const PI = Math.PI;
const RAD = PI / 180;

export const BASE = { ALONG: 0.5, LANE_W: 2.2, ISL_X: 1.7, ISL_Z: 0.5, RING_DROP: 4.4, ARM_X: 4.5, ARM_Y0: 1.6, ARM_TOP: 4.0, JOIN_A: 122, BAND_A: 78 };

export function buildCrowd(cs, qBot) {
  const LW = BASE.LANE_W * cs; const IX = BASE.ISL_X * cs; const IZ = BASE.ISL_Z * cs;
  const cz = qBot - BASE.RING_DROP * cs;
  const along = BASE.ALONG * cs;
  const OX = IX + LW + 0.2 * cs; const OZ = IZ + LW + 0.2 * cs;
  const qs = [0, 1, 2, 3].map((k) => ((k + 0.5) / 4) * LW);
  const ring = (rx, rz, sgn, a0, a1, step) => {
    const o = [];
    for (let a = a0; step < 0 ? a >= a1 : a <= a1; a += step) o.push([sgn * rx * Math.sin(a * RAD), cz - rz * Math.cos(a * RAD)]);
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
  const armLanes = [-1, 1].map((sgn) => {
    const joinIdx = [];
    const tracks = qs.map((q) => {
      const o = ring(IX + q, IZ + q, sgn, 174, BASE.JOIN_A, -2);
      joinIdx.push(o.length - 1);
      const p0 = o[o.length - 1];
      const pr = o[o.length - 2];
      const tx = p0[0] - pr[0]; const tz = p0[1] - pr[1]; const tl = Math.hypot(tx, tz) || 1;
      const e = [sgn * (BASE.ARM_X * cs + q), cz - BASE.ARM_Y0 * cs];
      const h = Math.hypot(e[0] - p0[0], e[1] - p0[1]) * 0.5;
      const c1 = [p0[0] + (tx / tl) * h, p0[1] + (tz / tl) * h];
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
  const bandTracks = qs.map((q) => ring(IX + q, IZ + q, 1, -BASE.BAND_A, BASE.BAND_A, 2));
  const band = finish(bandTracks);
  band.sgn = 0;
  const lanes = [...armLanes, band];

  // ---- rails (white walls) as polylines
  const push = (arr, pts, closed = false) => { if (pts.length > 1) arr.push({ pts, closed }); };
  const rails = [];
  const edge = (A, B, k, d) => {
    const dx = A[k][0] - B[k][0]; const dz = A[k][1] - B[k][1]; const l = Math.hypot(dx, dz) || 1;
    return [A[k][0] + (dx / l) * d, A[k][1] + (dz / l) * d];
  };
  push(rails, ring(IX - 0.14 * cs, IZ - 0.14 * cs, 1, 0, 360, 4), true); // island
  const basin = []; // the basin-side walls of the arms (used to close the ring rim)
  armLanes.forEach((ln) => {
    const t0 = ln.tracks[0]; const t3 = ln.tracks[3];
    let run = [];
    t3.forEach((_, k) => {
      const o = edge(t3, t0, k, 0.3 * cs);
      if (Math.abs(o[0]) < 1.3 * cs && o[1] > cz + 1.2 * cs) { push(rails, run); run = []; } else run.push(o); // neck stays open
    });
    push(rails, run); // outer wall: ring bottom -> bend -> arm
    const inner = t0.slice(ln.join).map((_, k) => edge(t0, t3, k + ln.join, 0.3 * cs));
    push(rails, inner); // basin-side wall of the arm
    basin.push(inner);
  });
  // rim over the top of the ring: stops where it meets an arm wall
  const rim = (sgn) => {
    const o = [];
    for (let a = 0; a <= 130; a += 2) {
      const p = [sgn * OX * Math.sin(a * RAD), cz - OZ * Math.cos(a * RAD)];
      const near = basin.some((w) => w.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 0.28 * cs));
      if (near) break;
      o.push(p);
    }
    return o;
  };
  const rl = rim(-1).reverse(); const rr = rim(1);
  push(rails, rl.concat(rr.slice(1)));
  push(rails, [[-1.25 * cs, cz + IZ + LW + 0.15 * cs], [-1.25 * cs, qBot + 0.4]]);
  push(rails, [[1.25 * cs, cz + IZ + LW + 0.15 * cs], [1.25 * cs, qBot + 0.4]]);
  return { cz, lanes, rails, along, LW, IX, IZ, zTop: cz - BASE.ARM_TOP * cs, half: BASE.ARM_X * cs + LW + 0.3 * cs };
}

/** World position (x, z) and heading of slot k (0 = front) of a lane: rows of four, one passenger per track, snake order. */
export function slotOf(crowd, cs, lane, k, QW = 4) {
  const row = Math.floor(k / QW);
  const c = k - row * QW;
  const track = row % 2 ? QW - 1 - c : c;
  const ln = crowd.lanes[lane];
  const d = Math.min(0.3 * cs + row * crowd.along, ln.len);
  const { cum } = ln;
  let lo = 1; let hi = cum.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < d) lo = mid + 1; else hi = mid; }
  const span = cum[lo] - cum[lo - 1] || 1;
  const f = Math.min(1, Math.max(0, (d - cum[lo - 1]) / span));
  const a = ln.tracks[track][lo - 1]; const b = ln.tracks[track][lo];
  const m0 = ln.pts[lo - 1]; const m1 = ln.pts[lo];
  return { x: a[0] + (b[0] - a[0]) * f, z: a[1] + (b[1] - a[1]) * f, dx: m0[0] - m1[0], dz: m0[1] - m1[1] };
}

const smooth = (u) => (u >= 1 ? 1 : u <= 0 ? 0 : u * u * (3 - 2 * u));

/**
 * The conveyor: ONE closed clockwise loop through the whole crowd area.
 *   right arm (top -> down) -> ring bottom (right -> left, the gate sits at its middle) -> left arm (up)
 *   -> hidden tunnel -> band over the ring (left -> right) -> hidden tunnel -> back to the right arm top.
 * The two tunnels are virtual stretches of the loop where passengers are shrunk to nothing, so the wrap is seamless and the
 * spacing stays equal all the way round. Returns the loop description used by `loopPose`.
 */
export function buildLoop(crowd) {
  const [lw, rw, band] = crowd.lanes;
  const { cz, IX, IZ, LW, along } = crowd;
  const qs = [0, 1, 2, 3].map((k) => ((k + 0.5) / 4) * LW);
  const tracks = qs.map((q, t) => {
    const join = [];
    for (let a = 176; a <= 184; a += 2) join.push([(IX + q) * Math.sin(a * PI / 180), cz - (IZ + q) * Math.cos(a * PI / 180)]);
    return [...rw.tracks[t].slice().reverse(), ...join, ...lw.tracks[t]];
  });
  const gateIdx = rw.tracks[0].length + 2;
  const pts = tracks[1].map((p, i) => [(p[0] + tracks[2][i][0]) / 2, (p[1] + tracks[2][i][1]) / 2]);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const lens = (poly) => { const c = [0]; for (let i = 1; i < poly.length; i++) c.push(c[i - 1] + Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1])); return c; };
  const A = { tracks, pts, cum, len: cum[cum.length - 1], tcum: tracks.map(lens) };
  const B = { tracks: band.tracks, pts: band.pts, cum: band.cum, len: band.len, tcum: band.tracks.map(lens) };
  const h = 2 * along;
  const total = A.len + B.len + 2 * h;
  const rows = Math.floor(total / along);
  const gateD = cum[gateIdx];
  // Every track is driven by the centre-line distance D, mapped piece by piece onto its own length (so inner tracks are not
  // squeezed in the bends: spacing along each track stays uniform).
  const knots = [0, gateD, A.len, A.len + h, A.len + h + B.len, total];
  const tKnots = tracks.map((_, t) => {
    const a = A.tcum[t]; const b = B.tcum[t];
    return [0, a[gateIdx], a[a.length - 1], a[a.length - 1] + h, a[a.length - 1] + h + b[b.length - 1], 0];
  });
  return { A, B, h, ramp: 1.5 * along, total, rows, pitch: total / rows, gateD, knots, tKnots };
}

const _seg = { x: 0, z: 0 };
/**
 * Position of a passenger at loop distance D on (fractional) track `tr` (0..3). Returns {x, z, dx, dz, s} where (dx, dz) is the
 * direction of travel and s (0..1) is the size factor (0 inside the tunnels, easing in/out at their mouths).
 */
export function loopPose(loop, D, tr, out = {}) {
  const T = loop.total;
  D = ((D % T) + T) % T;
  const { A, B, h, ramp } = loop;
  let seg = A; let d = D; let hidden = false;
  if (D < A.len) { seg = A; d = D; } else if (D < A.len + h) { seg = A; d = A.len; hidden = true; } else if (D < A.len + h + B.len) { seg = B; d = D - A.len - h; } else { seg = B; d = B.len; hidden = true; }
  const { cum } = seg;
  let lo = 1; let hi = cum.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < d) lo = mid + 1; else hi = mid; }
  const span = cum[lo] - cum[lo - 1] || 1;
  const f = Math.min(1, Math.max(0, (d - cum[lo - 1]) / span));
  const ta = Math.min(3, Math.max(0, Math.floor(tr)));
  const tb = Math.min(3, ta + 1);
  const ft = Math.min(1, Math.max(0, tr - ta));
  const pt = (t) => {
    const a = seg.tracks[t][lo - 1]; const b = seg.tracks[t][lo];
    _seg.x = a[0] + (b[0] - a[0]) * f; _seg.z = a[1] + (b[1] - a[1]) * f;
    return _seg;
  };
  const x0 = pt(ta).x; const z0 = _seg.z;
  pt(tb);
  out.x = x0 + (_seg.x - x0) * ft;
  out.z = z0 + (_seg.z - z0) * ft;
  out.dx = seg.pts[lo][0] - seg.pts[lo - 1][0];
  out.dz = seg.pts[lo][1] - seg.pts[lo - 1][1];
  out.s = hidden ? 0 : smooth(Math.min(d, seg.len - d) / ramp);
  return out;
}
