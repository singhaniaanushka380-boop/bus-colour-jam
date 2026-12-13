// Pure rules engine (no Phaser / Three) shared by the game, the hint system, the boosters and the Node level tools.
//
// RULES
//  1. Tap a vehicle: it drives straight ahead (the way its roof arrow points) out of the grid. Every cell ahead
//     must be free of other vehicles, otherwise it bumps.
//  2. It then parks in a free ACTIVE BAY (4 bays; a 5th VIP bay can be unlocked). No free bay = it cannot leave.
//  3. Passengers standing ON THE CIRCLE (the first RING_SEATS passengers of the queue; the arms wait behind it) board a parked
//     vehicle of exactly their colour, wherever they stand on the circle. When several parked vehicles could board, the one
//     whose colour stands nearest the front of the queue goes first. Passengers keep boarding immediately (chain reaction).
//  4. A vehicle with every seat taken departs and frees its bay.
//  5. Win: every vehicle has departed. Lose ("Out of Space"): no vehicle can leave and nobody can board.
//  Tunnels: a vehicle waiting in a garage drives out when the vehicle in front of it has left.
//  Mystery vehicles hide their colour while another vehicle blocks them (display only - rules use the real colour).

import { BAYS, RING_SEATS } from '../data/levelFormat.js';

export const EXTRA_BAYS = 3; // the three green "+" slots (unlocked by watching a rewarded ad)
export const VIP_BAY = BAYS; // index of the VIP bay
export const TOTAL_BAYS = BAYS + 1 + EXTRA_BAYS; // 4 active + VIP + 3 extra

/** { colour: [queue positions, ascending] } */
export function indexQueue(queue) {
  const idx = {};
  for (let i = 0; i < queue.length; i++) (idx[queue[i]] || (idx[queue[i]] = [])).push(i);
  return idx;
}
export { RING_SEATS };
const lowerBound = (arr, x) => { let lo = 0; let hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < x) lo = m + 1; else hi = m; } return lo; };
/** Place (0 = front) of the next passenger of colour c among everybody still waiting. */
function placeOf(state, c) {
  const p = state.idx[c][state.used[c] || 0];
  let before = p;
  for (const d of Object.keys(state.idx)) before -= Math.min(state.used[d] || 0, lowerBound(state.idx[d], p));
  return before;
}
const remainingOf = (state, c) => (state.idx[c] ? state.idx[c].length : 0) - (state.used[c] || 0);

/** Colours of the passengers still waiting, in queue order (what the crowd on screen has to look like). */
export function remainingQueue(state) {
  const all = [];
  for (const c of Object.keys(state.idx)) for (let k = state.used[c] || 0; k < state.idx[c].length; k++) all.push([state.idx[c][k], c]);
  all.sort((a, b) => a[0] - b[0]);
  return all.map((x) => x[1]);
}

function frontColour(s) {
  let best = null;
  let bestRank = Infinity;
  for (const c of Object.keys(s.idx)) {
    const u = s.used[c] || 0;
    if (u < s.idx[c].length && s.idx[c][u] < bestRank) { bestRank = s.idx[c][u]; best = c; }
  }
  return best;
}

export function createState(level) {
  return {
    idx: indexQueue(level.queue), // passenger positions per colour (static)
    used: {}, // how many passengers of each colour have boarded
    removed: 0, // vehicles that have left the grid (parked or departed)
    bayBus: new Array(TOTAL_BAYS).fill(-1),
    bayFill: new Array(TOTAL_BAYS).fill(0),
    queue: level.queue, // colour per passenger (replaced by the Shuffle Passengers booster)
    qp: 0, // passengers already boarded
    col: level.buses.map((b) => b.color), // current colour per vehicle (Shuffle Colors booster may change it)
    ring: level.ring || RING_SEATS, // how many passengers stand on the circle (and can board)
    vip: false,
    lock: Math.max(0, BAYS - (level.bays || BAYS)), // base bays that start LOCKED (hard levels): the highest ones, opened like "+" slots
    extra: 0, // how many of the "+" slots are open
    departed: 0,
    boarded: 0,
  };
}

export function cloneState(s) {
  return {
    idx: s.idx, used: { ...s.used },
    removed: s.removed, bayBus: s.bayBus.slice(), bayFill: s.bayFill.slice(), queue: s.queue, qp: s.qp,
    col: s.col, ring: s.ring, vip: s.vip, lock: s.lock || 0, extra: s.extra || 0, departed: s.departed, boarded: s.boarded,
  };
}

export const bayOpen = (state, i) => (i < BAYS ? i < BAYS - (state.lock || 0) : i === VIP_BAY ? !!state.vip : i - VIP_BAY - 1 < (state.extra || 0));
/** Lowest free bay. `avoid` (bit mask) = bays whose last vehicle is still pulling out on screen: used only if nothing else is free,
 *  so a tapped vehicle never waits for a bay that is visually busy while another one is really empty. */
export const findFreeBay = (state, avoid = 0) => {
  for (let i = 0; i < TOTAL_BAYS; i++) if (bayOpen(state, i) && state.bayBus[i] < 0 && !((avoid >> i) & 1)) return i;
  for (let i = 0; i < TOTAL_BAYS; i++) if (bayOpen(state, i) && state.bayBus[i] < 0) return i;
  return -1;
};

/** Has this vehicle been pushed out of its garage yet (always true for normal vehicles)? */
export const isSpawned = (level, state, i) => {
  const a = level.buses[i].after;
  return a < 0 || (state.removed & (1 << a)) !== 0;
};

export function isBusFree(level, state, i) {
  const b = level.buses[i];
  if (state.removed & (1 << i)) return false;
  if (!isSpawned(level, state, i)) return false;
  return (b.block & ~state.removed) === 0;
}

/** Mystery vehicles show their colour once nothing blocks them any more. */
export const isRevealed = (level, state, i) => !level.buses[i].mystery || (level.buses[i].block & ~state.removed) === 0;

/** Why can't this vehicle leave? -> { reason: 'bus'|'bay'|'gone', blockers: [idx] } or null when it can. */
export function whyBlocked(level, state, i) {
  const b = level.buses[i];
  if (state.removed & (1 << i)) return { reason: 'gone' };
  const left = b.block & ~state.removed;
  if (left) {
    const blockers = [];
    for (let k = 0; k < level.buses.length; k++) if ((left & (1 << k)) && isSpawned(level, state, k)) blockers.push(k);
    return { reason: 'bus', blockers };
  }
  if (findFreeBay(state) < 0) return { reason: 'bay' };
  return null;
}

export function legalMoves(level, state) {
  if (findFreeBay(state) < 0) return [];
  const m = [];
  for (let i = 0; i < level.buses.length; i++) if (isBusFree(level, state, i)) m.push(i);
  return m;
}

export const isWon = (level, state) => state.departed === level.buses.length;
export const isStuck = (level, state) => !isWon(level, state) && legalMoves(level, state).length === 0;

/** Passengers board (chain reaction) until nobody can. Mutates state, returns events. */
export function settle(level, state) {
  const events = [];
  for (;;) {
    let best = -1;
    let bestRank = Infinity;
    for (let bay = 0; bay < TOTAL_BAYS; bay++) {
      const bi = state.bayBus[bay];
      if (bi < 0 || state.bayFill[bay] >= level.buses[bi].seats) continue;
      const c = state.col[bi];
      if (remainingOf(state, c) <= 0 || placeOf(state, c) >= state.ring) continue; // not on the circle yet
      const rank = state.idx[c][state.used[c] || 0]; // where the next passenger of this colour stands in the queue
      if (best < 0 || rank < bestRank || (rank === bestRank && (state.bayFill[bay] > state.bayFill[best] || (state.bayFill[bay] === state.bayFill[best] && bi < state.bayBus[best])))) { best = bay; bestRank = rank; }
    }
    if (best < 0) break;
    const bus = state.bayBus[best];
    const colour = state.col[bus];
    const seat = state.bayFill[best];
    state.used[colour] = (state.used[colour] || 0) + 1;
    state.qp++;
    state.bayFill[best]++;
    state.boarded++;
    events.push({ type: 'board', bus, bay: best, seat, color: colour });
    if (state.bayFill[best] >= level.buses[bus].seats) {
      state.bayBus[best] = -1;
      state.bayFill[best] = 0;
      state.departed++;
      events.push({ type: 'depart', bus, bay: best });
    }
  }
  return events;
}

/** Sends vehicle `i` out of the grid. Returns { ok, reason?, events } and mutates state when ok. */
export function exitBus(level, state, i, avoid = 0) {
  const why = whyBlocked(level, state, i);
  if (why) return { ok: false, ...why, events: [] };
  const bay = findFreeBay(state, avoid);
  state.removed |= 1 << i;
  state.bayBus[bay] = i;
  state.bayFill[bay] = 0;
  const events = [{ type: 'park', bus: i, bay }];
  events.push(...settle(level, state));
  return { ok: true, events };
}

export function stateKey(state) {
  const bays = [];
  for (let k = 0; k < TOTAL_BAYS; k++) if (state.bayBus[k] >= 0) bays.push(state.bayBus[k] * 16 + state.bayFill[k]);
  bays.sort((a, b) => a - b);
  return `${state.removed}|${bays.join(',')}|${state.qp}|${state.vip ? 1 : 0}${state.extra || 0}${state.lock || 0}`;
}

/** Depth-first search with a dead-state memo. Moves are vehicle indices; a winning line has one move per vehicle. */
export function solve(level, start, { maxNodes = 400000 } = {}) {
  const dead = new Set();
  let nodes = 0;
  const path = [];
  const rec = (s) => {
    if (isWon(level, s)) return true;
    if (++nodes > maxNodes) return false;
    const key = stateKey(s);
    if (dead.has(key)) return false;
    const front = frontColour(s);
    const moves = legalMoves(level, s).sort((a, b) => {
      const sa = s.col[a] === front ? 0 : 1;
      const sb = s.col[b] === front ? 0 : 1;
      return sa - sb || a - b;
    });
    for (const m of moves) {
      const n = cloneState(s);
      exitBus(level, n, m);
      path.push(m);
      if (rec(n)) return true;
      path.pop();
    }
    dead.add(key);
    return false;
  };
  const ok = rec(cloneState(start));
  return { solvable: ok, path: ok ? path.slice() : [], nodes, exhausted: !ok && nodes > maxNodes };
}

/** Next move that still leads to victory (null when none). Falls back to the stored plan on big searches. */
export function hintMove(level, state) {
  if (isWon(level, state)) return null;
  const r = solve(level, state, { maxNodes: 60000 });
  if (r.solvable && r.path.length) return r.path[0];
  if (r.exhausted && level.plan) {
    const legal = legalMoves(level, state);
    const next = level.plan.find((b) => !(state.removed & (1 << b)));
    if (next !== undefined && legal.includes(next)) return next;
    return legal.length ? legal[0] : null;
  }
  return null;
}

export function replay(level, path) {
  const s = createState(level);
  for (const m of path) if (!exitBus(level, s, m).ok) return false;
  return isWon(level, s);
}

/** Share of uniformly-random playthroughs that win (difficulty gauge used by the level generator). */
export function randomWinRate(level, trials, rnd = Math.random, setup = null) {
  let wins = 0;
  for (let t = 0; t < trials; t++) {
    const s = createState(level);
    if (setup) setup(s); // e.g. open extra bays
    for (;;) {
      if (isWon(level, s)) { wins++; break; }
      const m = legalMoves(level, s);
      if (!m.length) break;
      exitBus(level, s, m[Math.floor(rnd() * m.length)]);
    }
  }
  return wins / trials;
}

export function jamCount(level) {
  return level.buses.filter((b) => b.block !== 0).length;
}

// ------------------------------------------------------------------ boosters
/** Booster 1: unlock the 5th (VIP) bay. */
export function unlockVip(state) {
  state.vip = true;
  return state;
}

/** Unlock the next green "+" slot (rewarded ad). Returns the bay index, or -1 if all are open. */
export function unlockExtra(state) {
  if ((state.lock || 0) > 0) { // a base bay that this level started without comes first
    state.lock--;
    return BAYS - state.lock - 1;
  }
  if ((state.extra || 0) >= EXTRA_BAYS) return -1;
  state.extra = (state.extra || 0) + 1;
  return VIP_BAY + state.extra;
}

/** Next locked bay (VIP first, then the "+" slots), or -1. */
export function nextLockedBay(state) {
  if ((state.lock || 0) > 0) return BAYS - state.lock;
  for (let i = BAYS; i < TOTAL_BAYS; i++) if (!bayOpen(state, i)) return i;
  return -1;
}

const shuffled = (arr, rnd) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

/**
 * Booster 2: re-orders the waiting queue so colours that parked vehicles need come to the front, and the rest follows
 * a winning order. The result is always checked with the solver; the state stays winnable whenever it was winnable.
 * Returns true when the queue changed.
 */
export function shufflePassengers(level, state, rnd = Math.random) {
  if (level) return false; // free boarding: the order of the waiting passengers no longer matters, nothing to arrange
  const remaining = state.queue.length - state.qp;
  if (remaining < 2) return false;
  const base = solve(level, state, { maxNodes: 80000 });
  const lotOrder = base.solvable ? base.path : level.buses.map((b) => b.i).filter((i) => !(state.removed & (1 << i)));
  const parked = [];
  state.bayBus.forEach((bi, bay) => { if (bi >= 0) parked.push({ bi, free: level.buses[bi].seats - state.bayFill[bay], fill: state.bayFill[bay] }); });
  parked.sort((a, b) => b.fill - a.fill);
  const build = (window) => {
    const pending = lotOrder.slice();
    const order = [];
    while (pending.length) {
      const pickIdx = Math.floor(rnd() * Math.min(window, pending.length));
      order.push(pending.splice(pickIdx, 1)[0]);
    }
    const q = [];
    parked.forEach((p) => { for (let k = 0; k < p.free; k++) q.push(state.col[p.bi]); });
    order.forEach((bi) => { for (let k = 0; k < level.buses[bi].seats; k++) q.push(state.col[bi]); });
    return q;
  };
  const same = (a, b) => a.length === b.length && a.every((c, i) => c === b[i]);
  const current = state.queue.slice(state.qp);
  for (const window of [3, 3, 2, 2, 1]) {
    const q = build(window);
    if (q.length !== current.length || same(q, current)) continue;
    const trial = cloneState(state);
    trial.queue = q;
    trial.qp = 0;
    if (!base.solvable || solve(level, trial, { maxNodes: 80000 }).solvable) {
      state.queue = q;
      state.qp = 0;
      return true;
    }
  }
  return false;
}

/**
 * Booster 3: randomly re-assigns the colours of the vehicles that are still in the parking grid so that they fit
 * the upcoming queue (every colour keeps exactly as many seats as people waiting). Returns true when changed.
 */
export function shuffleColors(level, state, rnd = Math.random) {
  const lot = [];
  level.buses.forEach((b, i) => { if (!(state.removed & (1 << i))) lot.push(i); });
  if (lot.length < 2) return false;
  const need = {};
  for (const c of Object.keys(state.idx)) need[c] = remainingOf(state, c);
  state.bayBus.forEach((bi, bay) => { if (bi >= 0) need[state.col[bi]] = (need[state.col[bi]] || 0) - (level.buses[bi].seats - state.bayFill[bay]); });
  const colours = Object.keys(need).filter((c) => need[c] > 0);
  const results = [];
  let nodes = 0;
  const rec = (order, k, left, assign) => {
    if (results.length >= 12 || ++nodes > 60000) return;
    if (k === order.length) { if (colours.every((c) => left[c] === 0)) results.push(assign.slice()); return; }
    const seats = level.buses[order[k]].seats;
    for (const c of shuffled(colours, rnd)) {
      if (left[c] >= seats) { left[c] -= seats; assign[k] = c; rec(order, k + 1, left, assign); left[c] += seats; }
    }
  };
  const order = shuffled(lot, rnd);
  rec(order, 0, { ...need }, []);
  const apply = (assign) => { const col = state.col.slice(); order.forEach((bi, k) => { col[bi] = assign[k]; }); return col; };
  const differs = (col) => lot.some((bi) => col[bi] !== state.col[bi]);
  const wasSolvable = solve(level, state, { maxNodes: 60000 }).solvable;
  for (const assign of results) {
    const col = apply(assign);
    if (!differs(col)) continue;
    const trial = cloneState(state);
    trial.col = col;
    if (!wasSolvable || solve(level, trial, { maxNodes: 60000 }).solvable) { state.col = col; return true; }
  }
  return false;
}
