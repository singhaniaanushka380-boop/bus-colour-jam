// Level generator ("Bus Rush": 4/8-seat cars, 12/16-seat minivans, 24/32/40-seat coaches; 8 facing directions
// (N/E/S/W + four 45-degree diagonals); mystery vehicles; tunnel spawners).
// 1. Vehicles are placed one by one so each new one has a clear road ahead (=> the grid can always be emptied).
//    Some vehicles whose tail touches the grid edge get a TUNNEL: extra vehicles queued in a garage behind them.
// 2. A random valid tap order T is chosen. The passenger queue is written in a "fill order" F that is T with
//    limited shuffling (window 1-4), so the 4 bays are always enough. T is stored as `plan` and proven by replay.
// 3. Difficulty is matched to a target random-play win rate for the level number.
//
//   node tools/generate-levels.mjs                      -> rewrites src/data/levels.js (200 levels)
//   node tools/generate-levels.mjs --from 1 --to 50 --json part1.json
//   node tools/generate-levels.mjs --merge part1.json part2.json ...
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLevel, validateRaw, packQueue, CELLS_BY_CAP, DIAGONALS, stepCells, bodyCorners } from '../src/data/levelFormat.js';
import { randomWinRate, jamCount, replay } from '../src/systems/PuzzleValidator.js';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/data/levels.js');
const INTRO = ['r', 'b', 'y', 'g', 'k', 'o', 's', 'p', 'a', 'n']; // order in which colours appear
const DIRS = ['N', 'E', 'S', 'W'];
const D = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0], A: [1, -1], B: [1, 1], C: [-1, 1], D: [-1, -1] };

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const shuffle = (arr, r) => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };
const pick = (arr, r) => arr[Math.floor(r() * arr.length)];

const PLACES = ['Central', 'Harbour', 'Sunny Park', 'Old Town', 'Market', 'Airport', 'Stadium', 'Museum', 'Riverside', 'Hilltop',
  'Garden', 'Uptown', 'Lakeview', 'Station', 'Plaza', 'Campus', 'Seaside', 'Metro', 'Bridge', 'Downtown'];
const KINDS = ['Depot', 'Stop', 'Terminal', 'Junction', 'Rush', 'Square', 'Gate', 'Loop', 'Crossing', 'Hub'];
const levelName = (id) => `${PLACES[(id * 7) % PLACES.length]} ${KINDS[Math.floor((id - 1) / 20) % KINDS.length]}`;


// Parking-lot silhouettes (every level gets its own shape, like in the reference game).
const TEMPLATES = ['frame', 'circle', 'diamond', 'ring', 'cross', 'dframe', 'hourglass', 'blocks', 'tri', 'rect', 'circle', 'frame', 'ring', 'diamond'];
export function maskFor(tpl, n) {
  const c = (n - 1) / 2;
  const t = Math.max(2, Math.round(n / 4));
  switch (tpl) {
    case 'frame': return (x, y) => Math.min(x, y, n - 1 - x, n - 1 - y) < t;
    case 'dframe': return (x, y) => { const m = Math.min(x, y, n - 1 - x, n - 1 - y); return m < 2 || (m >= 3 && m < 5); };
    case 'circle': return (x, y) => Math.hypot(x - c, y - c) <= n / 2;
    case 'ring': return (x, y) => { const d = Math.hypot(x - c, y - c); return d <= n / 2 && d >= n / 4; };
    case 'diamond': return (x, y) => Math.abs(x - c) + Math.abs(y - c) <= n / 2 + 0.5;
    case 'cross': return (x, y) => Math.abs(x - c) <= n / 6 + 0.6 || Math.abs(y - c) <= n / 6 + 0.6;
    case 'blocks': return (x, y) => (x < n * 0.5 && y < n * 0.5 - 0.5) || (x >= n * 0.5 && y >= n * 0.5 + 0.5) || (x < n * 0.3 && y >= n * 0.5 + 0.5) || (x >= n * 0.7 && y < n * 0.5 - 0.5);
    case 'tri': return (x, y) => x <= y;
    case 'hourglass': return (x, y) => Math.abs(x - c) <= Math.abs(y - c) + 0.6;
    default: return () => true;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// DIFFICULTY SCHEDULE (what the levels are tuned to). "pass rate" = share of random-play games that are won (see randomWinRate).
//   levels 1-3: 100%  |  4-6: 95%  |  7-10: 90%
//   from 11: every 3rd level is HARD (80%), every 5th SUPER HARD (60%); from level 150 hard = 75% and super hard = 50%
//   from level 150 every 2nd level is a 100% breather (unless it is a hard / super hard level)
//   from level 51 every 3rd level is an AD LEVEL: all 4 bays open (+ the 3 locked "+" slots) and is brutal without an extra slot (<= ~25% pass),
//   the player opens a "+" slot by watching a rewarded ad (then the pass rate is that of a normal hard level)
//   all other levels: a baseline that slowly falls from 92% (level 11) to 80% (level 1000)
export const TOTAL = 1000;
/** Passengers per level: levels 1-10 have 104, then +4 (one row of the circle) with every level, up to what 26 vehicles can carry. */
export const paxFor = (id) => Math.min(960, 104 + 4 * Math.max(0, id - 10));
// Ad levels: every 3rd level from 51 on, thinned out evenly so that exactly 30% of all 1000 levels are ad levels (300).
const AD_LEVELS = (() => {
  const every3 = [];
  for (let L = 51; L <= TOTAL; L++) if (L % 3 === 0) every3.push(L);
  const drop = every3.length - Math.round(TOTAL * 0.3);
  const keep = new Set(every3);
  for (let i = 0; i < every3.length; i++) if (Math.floor(((i + 1) * drop) / every3.length) > Math.floor((i * drop) / every3.length)) keep.delete(every3[i]);
  return keep;
})();
export function targetFor(L) {
  if (L <= 3) return { kind: null, t: 1, tol: 0.0, name: 'tutorial' };
  if (L <= 6) return { kind: null, t: 0.95, tol: 0.04, name: 'tutorial' };
  if (L <= 10) return { kind: null, t: 0.9, tol: 0.05, name: 'easy' };
  const late = L >= 150;
  const hard = late ? 0.75 : 0.8;
  const sup = late ? 0.5 : 0.6;
  if (AD_LEVELS.has(L)) return { kind: 'ad', t: 0.2, tol: 0.12, aided: hard, name: 'ad' };
  if (L % 5 === 0) return { kind: 'super', t: sup, tol: 0.07, name: 'super' };
  if (L % 3 === 0) return { kind: 'hard', t: hard, tol: 0.06, name: 'hard' };
  if (late && L % 2 === 0) return { kind: null, t: 1, tol: 0.0, name: 'breather' };
  const base = 0.92 - 0.12 * ((L - 11) / 989);
  return { kind: null, t: base, tol: 0.05, name: 'normal' };
}

/** Difficulty ladder: step s -> (colours, passengers on the circle, bays). Higher = harder. */
const SPLIT_STEPS = 8; // steps 9..16: more and more vehicles get their passengers in TWO groups (the 2nd group arrives later), so they hold a bay half-full
// the circle is ALWAYS full (136 passengers): difficulty comes from colours, split groups and vehicles, never from an emptier circle
export const MAX_STEP = 8 + SPLIT_STEPS; // 16
export function ladder(s, forceBays = 0) {
  s = Math.max(0, Math.min(MAX_STEP, s));
  const nCol = Math.min(10, 2 + s);
  const ring = 136; let bays = 4;
  if (forceBays) bays = Math.min(bays, forceBays);
  const k = Math.max(0, s - 8);
  return { nCol, ring, bays, split: k ? 0.12 + 0.1 * k : 0, gap: 2 + Math.floor(k / 3) };
}

const lerp = (a, b, t) => a + (b - a) * t;
export function spec(id, s = 0, t = targetFor(id)) {
  const p = (id - 1) / (TOTAL - 1);
  const pax = paxFor(id);
  const avgSeat = 21 + 17 * Math.min(1, Math.pow(id / 220, 0.8)); // vehicles get bigger as the levels go on
  const A = Math.max(5, Math.min(26, Math.round(pax / avgSeat)));
  const q = Math.max(0, Math.min(1, (avgSeat - 17) / 22));
  const lenMix = [0.6, 1, 1, 1].map((v, i) => lerp(v, [0.05, 0.2, 0.45, 0.75][i], q));
  const big = A > 17;
  const tpl = id <= 5 || big ? (big && id % 2 ? 'circle' : 'rect') : TEMPLATES[(id * 7 + Math.floor(id / 9)) % TEMPLATES.length];
  // smallest square grid whose silhouette offers ~3.7 cells per vehicle (dense, like the reference game)
  let n = 5;
  for (; n < 12; n++) {
    const m = maskFor(tpl, n);
    let cells = 0;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m(x, y)) cells++;
    if (cells >= A * 3.7 + 2) break;
  }
  const lad = ladder(s);
  let tunnels = id < 20 ? 0 : Math.min(3, 1 + Math.floor((id - 20) / 250)) + (t.kind && id >= 40 ? 1 : 0);
  tunnels = Math.max(0, Math.min(tunnels, Math.floor((MAX_VEHICLES_LEVEL - A) / 2)));
  const mysteryFrac = id < 12 ? 0 : Math.min(0.45, 0.1 + p * 0.4);
  const nCol = Math.max(2, Math.min(lad.nCol, A));
  const window = Math.min(lad.bays - 1, id <= 3 ? 1 : id <= 10 ? 2 : 3);
  const diagFrac = id < 8 ? 0 : Math.min(0.38, 0.12 + p * 0.3);
  return { A, pax, w: n, h: n, tpl, lenMix, diagFrac, tunnels, mysteryFrac, nCol, window, ring: lad.ring, bays: lad.bays, split: lad.split, gap: lad.gap, challenge: false, target: t.t };
}
const MAX_VEHICLES_LEVEL = 30;

function chooseColours(s, count, r) {
  const idx = Math.max(2, Math.min(10, s.nCol, count));
  const newest = INTRO[idx - 1];
  const pool = INTRO.slice(0, Math.min(10, idx + 2)).filter((c) => c !== newest);
  shuffle(pool, r);
  return [newest, ...pool.slice(0, idx - 1)];
}

/** Probability of each capacity class (only 3..7 are used = 12,16,24,32,40 seats), derived from the old length mix. */
function capWeights(q) {
  const P2 = q[0]; const P3 = q[1] - q[0]; const P4 = q[2] - q[1]; const P5 = q[3] - q[2]; const P6 = 1 - q[3];
  const w = [0.6 * P2, 0.4 * P2 + 0.5 * P3, 0.5 * P3 + 0.4 * P4, 0.6 * P4, 0.6 * P5, 0.4 * P5 + 0.5 * P6, 0.5 * P6];
  // The game now only has FIVE vehicle sizes (12, 16, 24, 32, 40 seats = classes 3..7): fold the two smallest classes upwards.
  w[2] += w[0]; w[3] += w[1]; w[0] = 0; w[1] = 0;
  return w;
}
function pickCap(q, r) {
  const w = capWeights(q);
  let x = r() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < w.length; i++) { x -= w[i]; if (x < 0) return i + 1; }
  return 7;
}

const SEAT_OF = { 3: 12, 4: 16, 5: 24, 6: 32, 7: 40 };
/** Capacity classes of the A vehicles so that they carry exactly s.pax .. s.pax+14 passengers. */
function fitCaps(s, r) {
  const caps = [];
  for (let i = 0; i < s.A; i++) caps.push(Math.max(3, pickCap(s.lenMix, r)));
  const total = () => caps.reduce((a, c) => a + SEAT_OF[c], 0);
  for (let g = 0; g < 400; g++) {
    const t = total();
    if (t < s.pax) { const k = Math.floor(r() * caps.length); if (caps[k] < 7) caps[k]++; }
    else if (t > s.pax + 14) { const k = Math.floor(r() * caps.length); if (caps[k] > 3) caps[k]--; }
    else break;
  }
  return total() >= s.pax && total() <= s.pax + 14 ? caps.sort((a, b) => b - a) : null; // big vehicles are placed first
}

function placeVehicles(s, r) {
  const inMask = maskFor(s.tpl, s.w);
  const occ = new Set();
  const resv = new Set(); // cells beside the body of diagonal vehicles
  const out = [];
  const caps = s.pax ? fitCaps(s, r) : null;
  if (s.pax && !caps) return null;
  for (let i = 0; i < s.A; i++) {
    const cap = caps ? caps[i] : pickCap(s.lenMix, r);
    const len = CELLS_BY_CAP[cap];
    let placed = null;
    let bestScore = -1;
    let found = 0;
    for (let t = 0; t < 900 && found < 10; t++) {
      const x = Math.floor(r() * s.w);
      const y = Math.floor(r() * s.h);
      let dir;
      if (r() < s.diagFrac) {
        dir = pick(DIAGONALS, r);
        if (r() < 0.6) dir = (x < s.w / 2 ? (y < s.h / 2 ? 'D' : 'C') : (y < s.h / 2 ? 'A' : 'B'));
      } else {
        dir = pick(['N', 'E', 'S', 'W'], r);
        if (r() < 0.6) { // mostly point at the nearest edge: neat, readable patterns
          const dd = [['W', x], ['E', s.w - 1 - x], ['N', y], ['S', s.h - 1 - y]];
          dd.sort((p, q) => p[1] - q[1]);
          dir = dd[r() < 0.75 ? 0 : 1][0];
        }
      }
      const [dx, dy] = D[dir];
      const cells = [];
      let ok = true;
      for (let k = 0; k < len && ok; k++) {
        const cx = x - dx * k;
        const cy = y - dy * k;
        if (cx < 0 || cy < 0 || cx >= s.w || cy >= s.h || !inMask(cx, cy) || occ.has(`${cx},${cy}`) || resv.has(`${cx},${cy}`)) ok = false;
        cells.push(`${cx},${cy}`);
      }
      if (!ok) continue;
      const own = new Set(cells);
      const corners = bodyCorners(cells.map((c) => c.split(',').map(Number)), dx, dy);
      if (corners.some(([cx, cy]) => occ.has(`${cx},${cy}`))) continue;
      // clear road ahead (diagonal steps also need their two corner cells)
      let px = x;
      let py = y;
      for (;;) {
        const step = stepCells(px, py, dx, dy).filter(([cx, cy]) => cx >= 0 && cy >= 0 && cx < s.w && cy < s.h);
        if (!step.length) break;
        if (step.some(([cx, cy]) => occ.has(`${cx},${cy}`) && !own.has(`${cx},${cy}`))) { ok = false; break; }
        px += dx; py += dy;
      }
      if (ok) {
        // prefer spots next to vehicles that are already there => dense, readable clusters
        let nb = 0;
        for (const c of cells) {
          const [cx, cy] = c.split(',').map(Number);
          for (let ax = -1; ax <= 1; ax++) for (let ay = -1; ay <= 1; ay++) if (occ.has(`${cx + ax},${cy + ay}`)) nb++;
        }
        const score = (i === 0 ? 0 : nb) + r() * 1.5;
        found++;
        if (score > bestScore) { bestScore = score; placed = { cap, len, dir, x, y, cells, corners }; }
      }
    }
    if (!placed) return null;
    placed.cells.forEach((c) => occ.add(c));
    placed.corners.forEach(([cx, cy]) => resv.add(`${cx},${cy}`));
    out.push(placed);
  }
  return out;
}

export function build(id, s, r) {
  const lay = placeVehicles(s, r);
  if (!lay) return null;
  // tunnels: heads whose garage cell (one behind the tail) lies outside the grid
  const veh = lay.map((v) => ({ ...v }));
  const chains = [];
  const eligible = shuffle(lay.map((v, i) => i).filter((i) => {
    const v = lay[i]; const [dx, dy] = D[v.dir];
    if (dx !== 0 && dy !== 0) return false; // garages need a straight vehicle
    const gx = v.x - dx * v.len; const gy = v.y - dy * v.len;
    return gx < 0 || gy < 0 || gx >= s.w || gy >= s.h;
  }), r);
  for (let c = 0; c < s.tunnels && c < eligible.length; c++) {
    const head = eligible[c];
    const members = [head];
    const extra = r() < 0.35 ? 2 : 1;
    for (let e = 0; e < extra; e++) { veh.push({ ...lay[head], follower: true }); members.push(veh.length - 1); }
    chains.push(members);
  }
  const total = veh.length;
  const cols = chooseColours(s, total, r);
  const colour = [...cols];
  while (colour.length < total) colour.push(pick(cols, r));
  shuffle(colour, r);
  const mystery = veh.map(() => r() < s.mysteryFrac);
  const vehicles = veh.map((v, i) => `${mystery[i] ? '?' : ''}${colour[i]}${v.cap}${v.dir}${v.x.toString(36)}${v.y.toString(36)}`);
  const raw0 = { id, name: 'x', w: s.w, h: s.h, vehicles, tunnels: chains, queue: 'r' };
  const tmp = parseLevel(raw0);
  // random valid tap order
  const T = [];
  let mask = 0;
  while (T.length < total) {
    const free = tmp.buses.filter((b) => !(mask & (1 << b.i)) && (b.block & ~mask) === 0 && (b.after < 0 || (mask & (1 << b.after))));
    if (!free.length) return null;
    const b = pick(free, r);
    T.push(b.i);
    mask |= 1 << b.i;
  }
  // fill order = T with limited shuffling => at most `window` vehicles wait in bays at once
  const pending = T.slice();
  const F = [];
  while (pending.length) F.push(pending.splice(Math.floor(r() * Math.min(s.window, pending.length)), 1)[0]);
  // split colour groups: a vehicle takes its first part of passengers now, the rest a few vehicles later => it holds its bay half-full
  const chunks = F.map((vi) => ({ vi, n: tmp.buses[vi].seats, done: false }));
  for (let i = 0; i < chunks.length && s.split > 0; i++) {
    const c = chunks[i];
    if (c.done || c.n < 12 || r() >= s.split) continue;
    const n1 = Math.max(4, Math.round(c.n * (0.3 + 0.3 * r())));
    const at = Math.min(chunks.length, i + 1 + 1 + Math.floor(r() * s.gap));
    chunks.splice(at, 0, { vi: c.vi, n: c.n - n1, done: true });
    c.n = n1; c.done = true;
  }
  const queue = chunks.map((c) => colour[c.vi].repeat(c.n)).join('');
  return { vehicles, tunnels: chains, queue, plan: T.map((i) => i.toString(36)).join('') };
}

const TIPS = {
  1: 'Tap a vehicle whose roof arrow points to a clear road. It drives to a bay and passengers of its colour hop in!',
  2: 'Vehicles cannot drive through other vehicles. Free the way first.',
  3: 'Passengers standing on the circle board the parked vehicle of their own colour. Park one and watch them run to it!',
  4: 'There are only 4 bays! A vehicle keeps its bay until every seat is taken.',
  5: 'Small cars have 12-16 seats, vans 24-32 and the big bus 40. Boosters can help when you are stuck.',
};

const seededRate = (level, trials, seed, setup) => randomWinRate(level, trials, mulberry(seed), setup);

/** Builds level `id` and tunes it to its target pass rate. `hint` = difficulty step to start the search from. */
export function generateLevel(id, onProgress, hint = null) {
  const T = targetFor(id);
  const tuneP = (id - 1) / (TOTAL - 1);
  let step = hint ?? Math.round(Math.max(0, Math.min(MAX_STEP, (1 - T.t) * 14 + tuneP * 6)));
  const seedBase = id * 7919 + 13;
  const seen = new Set();
  let best = null;
  const why = { nolay: 0, dup: 0, invalid: 0, jam: 0, noplan: 0, pax: 0, ok: 0 };
  const stepTried = {};
  for (let a = 0; a < 3000; a++) {
    const r = mulberry(seedBase + a * 104729);
    const s = spec(id, step, T);
    
    const b = build(id, s, r);
    if (!b) { why.nolay++; step = Math.max(0, step - (a % 3 === 2 ? 1 : 0)); continue; }
    const key = b.vehicles.join() + b.queue + step;
    if (seen.has(key)) { why.dup++; continue; }
    seen.add(key);
    const raw = { id, name: levelName(id), w: s.w, h: s.h, vehicles: b.vehicles, queue: packQueue(b.queue), plan: b.plan };
    if (b.tunnels.length) raw.tunnels = b.tunnels;
    if (s.ring < 136) raw.ring = s.ring;
    if (s.bays < 4) raw.bays = s.bays;
    if (T.kind) raw.kind = T.kind;
    if (TIPS[id]) raw.tip = TIPS[id];
    if (validateRaw(raw).length) { why.invalid++; continue; }
    const level = parseLevel(raw);
    if (level.totalPassengers < paxFor(id)) { why.pax++; continue; }
    if (id > 2 && jamCount(level) / level.totalBuses < (id <= 6 ? 0.3 : id <= 12 ? 0.4 : 0.45)) { why.jam++; continue; }
    if (!replay(level, level.plan)) { why.noplan++; continue; }
    why.ok++;
    stepTried[step] = (stepTried[step] || 0) + 1;
    let rate = seededRate(level, 60, a * 31 + 1);
    const lo = T.kind === 'ad' ? 0.02 : T.t - T.tol - 0.12;
    const hi = T.kind === 'ad' ? 0.5 : T.t + T.tol + 0.12;
    let err = Math.abs(rate - T.t);
    let aided = null;
    if (rate >= lo && rate <= hi) {
      rate = seededRate(level, 200, a * 31 + 2);
      err = Math.abs(rate - T.t);
      if (T.kind === 'ad') {
        aided = seededRate(level, 120, a * 31 + 3, (st) => { st.extra = 1; });
        if (aided < T.aided - 0.2) err += 1; // must be clearly winnable once the ad has opened the extra bay
      }
    }
    const passes = T.t >= 1 ? rate >= 0.995 : err <= T.tol;
    if (!best || err < best.err) best = { raw, err, rate, aided, a, step };
    if (passes && (T.kind !== 'ad' || (aided !== null && aided >= T.aided - 0.2))) break;
    // closed loop: too easy -> harder step, too hard -> easier step (bigger jumps when far from the target)
    const gap = rate - T.t;
    if (T.t >= 1 ? rate < 0.995 : gap < -T.tol) step = Math.max(0, step - Math.max(1, Math.round(Math.abs(gap) * 10)));
    else if (gap > T.tol) step = Math.min(MAX_STEP, step + Math.max(1, Math.round(gap * 10)));
    if (process.env.GEN_DEBUG) console.log(`   id ${id} a ${a} step ${s.nCol}/${s.ring}/${s.bays} pax ${level.totalPassengers} rate ${rate.toFixed(2)} -> step ${step}`);
  }
  if (process.env.GEN_DEBUG) console.log('   why', JSON.stringify(why));
  if (!best) throw new Error(`could not generate level ${id} ${JSON.stringify(why)}`);
  if (onProgress) onProgress(id, best);
  return best.raw;
}

const fmt = (raw) => {
  const o = { id: raw.id, name: raw.name, w: raw.w, h: raw.h, vehicles: raw.vehicles };
  if (raw.tunnels) o.tunnels = raw.tunnels;
  o.queue = raw.queue; o.plan = raw.plan;
  if (raw.ring) o.ring = raw.ring;
  if (raw.bays) o.bays = raw.bays;
  if (raw.kind) o.kind = raw.kind;
  if (raw.challenge) o.challenge = true;
  if (raw.tip) o.tip = raw.tip;
  return '  ' + JSON.stringify(o).replace(/"(\w+)":/g, '$1:').replace(/"/g, "'") + ',';
};

function writeLevels(levels) {
  const firstDiag = levels.find((l) => l.vehicles.some((v) => /[ABCD]/.test(v[2] === undefined ? '' : (v[0] === '?' ? v[3] : v[2]))));
  if (firstDiag && !firstDiag.tip) firstDiag.tip = 'Some vehicles face diagonally (45 degrees). They drive straight along their roof arrow, so keep both corners clear.';
  const body = levels.map(fmt).join('\n');
  fs.writeFileSync(OUT, `// ${levels.length} levels (see levelFormat.js for the format; queues are run-length coded, e.g. 16b12y).\n// Generated by tools/generate-levels.mjs - every level is proven solvable by replaying its stored \`plan\`\n// (npm run verify). Feel free to hand-edit levels, then run \`npm run verify\`.\nexport const LEVELS = [\n${body}\n];\n`);
  console.log(`wrote ${levels.length} levels -> ${OUT}`);
}

const argv = process.argv.slice(2);
const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
if (import.meta.url === `file://${process.argv[1]}`) {
  if (argv.includes('--merge')) {
    const files = argv.slice(argv.indexOf('--merge') + 1);
    const all = files.flatMap((f) => JSON.parse(fs.readFileSync(f, 'utf8'))).sort((a, b) => a.id - b.id);
    all.forEach((l, i) => { if (l.id !== i + 1) throw new Error(`gap before level ${l.id}`); });
    const firstMystery = all.find((l) => l.vehicles.some((v) => v[0] === '?'));
    const firstTunnel = all.find((l) => l.tunnels);
    if (firstMystery && !firstMystery.tip) firstMystery.tip = 'Vehicles marked ? hide their colour until the vehicle blocking them drives away.';
    if (firstTunnel && !firstTunnel.tip) firstTunnel.tip = 'A garage pushes out a new vehicle as soon as the one in front of it leaves.';
    const firstAd = all.find((l) => l.kind === 'ad');
    if (firstAd && !firstAd.tip) firstAd.tip = 'Tough level! Stuck? Tap a green + slot to open an extra parking slot with coins or a short ad.';
    const firstRing = all.find((l) => l.ring);
    if (firstRing && !firstRing.tip) firstRing.tip = 'Only the passengers standing on the circle can board. The rest wait in the two queues above.';
    all.forEach((l) => { const lv = parseLevel(l); if (!replay(lv, lv.plan)) throw new Error(`bad ${l.id}`); });
    writeLevels(all);
  } else {
    const from = Number(arg('--from') || 1);
    const to = Number(arg('--to') || TOTAL);
    const res = [];
    const hints = {};
    for (let id = from; id <= to; id++) {
      const T = targetFor(id);
      res.push(generateLevel(id, (i, b) => { hints[T.name] = b.step; console.log(`level ${i} ${T.name}: win-rate ${(b.rate * 100).toFixed(0)}% (target ${(T.t * 100).toFixed(0)}%${b.aided !== null ? `, with ad ${(b.aided * 100).toFixed(0)}%` : ''}) step ${b.step} attempt ${b.a}`); }, hints[T.name] ?? null));
    }
    if (arg('--json')) fs.writeFileSync(arg('--json'), JSON.stringify(res));
    else writeLevels(res);
  }
}
