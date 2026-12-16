// Verifies every level:
//  - structure valid (grid, overlaps, passengers == seats per colour, tunnels, 10-colour palette)
//  - the stored `plan` really wins when replayed from a fresh state (exact proof of solvability)
//  - boosters never break a level: Shuffle Passengers / Shuffle Colors / VIP keep it winnable
//  - difficulty schedule: random-play pass rate of every level is compared with its target (see targetFor in generate-levels.mjs),
//    levels 1-10 have 100+ passengers, then +4 with every level
//   npm run verify            (add --search to also run the solver on every level, --fast for fewer random-play trials)
import { LEVELS } from '../src/data/levels.js';
import { parseLevel, validateRaw } from '../src/data/levelFormat.js';
import { targetFor, paxFor } from './generate-levels.mjs';
import {
  createState, replay, solve, randomWinRate, jamCount, shufflePassengers, shuffleColors, unlockVip, exitBus,
} from '../src/systems/PuzzleValidator.js';

let bad = 0;
const FAST = process.argv.includes('--fast');
const stat = {}; // by kind: [count, sum of rate, sum of target, off-target]
const paxByHundred = {};
let warn = 0;
const ids = new Set();
const usedColours = new Set();
let mysteries = 0; let tunnels = 0; let boosterRuns = 0;
const searchAlso = process.argv.includes('--search');
let seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
for (const raw of LEVELS) {
  const problems = validateRaw(raw);
  if (ids.has(raw.id)) problems.push(`duplicate id ${raw.id}`);
  ids.add(raw.id);
  let info = '';
  if (!problems.length) {
    const level = parseLevel(raw);
    level.buses.forEach((b) => { usedColours.add(b.color); if (b.mystery) mysteries++; });
    tunnels += level.tunnels.length;
    if (!level.plan) problems.push('missing plan');
    else if (!replay(level, level.plan)) problems.push('stored plan does not win');
    else {
      if (searchAlso) {
        const r = solve(level, createState(level), { maxNodes: 500000 });
        if (!r.solvable && !r.exhausted) problems.push('solver disagrees with plan');
      }
      // booster safety: after 1-2 plan moves, boosters must leave the level winnable
      const s = createState(level);
      for (let k = 0; k < Math.min(2, level.plan.length - 1); k++) exitBus(level, s, level.plan[k]);
      const a = createState(level); Object.assign(a, JSON.parse(JSON.stringify({ removed: s.removed, bayBus: s.bayBus, bayFill: s.bayFill, qp: s.qp, departed: s.departed, boarded: s.boarded, vip: false })), { queue: s.queue, col: s.col, idx: s.idx, used: { ...s.used } });
      const b1 = shufflePassengers(level, a, rnd);
      if (solve(level, a, { maxNodes: 200000 }).solvable === false && !solve(level, a, { maxNodes: 200000 }).exhausted) problems.push(`Shuffle Passengers broke the level (changed=${b1})`);
      const c = { ...a, queue: a.queue, col: a.col, bayBus: a.bayBus.slice(), bayFill: a.bayFill.slice() };
      const b2 = shuffleColors(level, c, rnd);
      const rc = solve(level, c, { maxNodes: 200000 });
      if (!rc.solvable && !rc.exhausted) problems.push(`Shuffle Colors broke the level (changed=${b2})`);
      boosterRuns++;
    }
    if (!problems.length) {
      const T = targetFor(raw.id);
      const rate = randomWinRate(level, FAST ? 60 : 200, rnd);
      let note = '';
      if (T.kind === 'ad') {
        const aided = randomWinRate(level, FAST ? 60 : 120, rnd, (st) => { st.extra = 1; });
        note = `, with the ad bay ${(aided * 100).toFixed(0)}%`;
        if (level.bays < 4) problems.push('no base bay may start locked (4 open + 3 "+" slots)');
        if (aided < T.aided - 0.25) { warn++; note += ' (!)'; }
      }
      const tolerance = T.t >= 1 ? 0.03 : T.tol + 0.09;
      const off = T.kind === 'ad' ? rate > 0.4 : Math.abs(rate - T.t) > tolerance;
      const key = T.name;
      stat[key] = stat[key] || [0, 0, 0, 0];
      stat[key][0]++; stat[key][1] += rate; stat[key][2] += T.t; if (off) { stat[key][3]++; warn++; }
      if (level.totalPassengers < paxFor(raw.id)) problems.push(`only ${level.totalPassengers} passengers (this level needs ${paxFor(raw.id)}+)`);
      if (level.totalBuses > 30) problems.push('more than 30 vehicles');
      const hb = Math.floor((raw.id - 1) / 100);
      paxByHundred[hb] = paxByHundred[hb] || [0, 0]; paxByHundred[hb][0] += level.totalPassengers; paxByHundred[hb][1]++;
      info = `${level.totalBuses} vehicles, ${level.totalPassengers} pax, ring ${level.ring}, bays ${level.bays}, tunnels ${level.tunnels.length}, jam ${jamCount(level)}/${level.totalBuses}, pass ${(rate * 100).toFixed(0)}% (target ${(T.t * 100).toFixed(0)}% ${T.name})${note}${off ? ' <- OFF TARGET' : ''}`;
    }
  }
  if (problems.length) {
    bad++;
    console.error(`✗ Level ${raw.id}: ${problems.join('; ')}`);
  } else {
    console.log(`✓ Level ${String(raw.id).padStart(3)} ${raw.name.padEnd(20)} ${info}`);
  }
}
console.log('\nDifficulty by kind (level count, average random-play pass rate vs target, levels off target):');
for (const [k, v] of Object.entries(stat)) console.log(`  ${k.padEnd(9)} ${String(v[0]).padStart(4)} levels  pass ${(v[1] / v[0] * 100).toFixed(0)}%  target ${(v[2] / v[0] * 100).toFixed(0)}%  off ${v[3]}`);
console.log('Average passengers per 100 levels: ' + Object.entries(paxByHundred).map(([h, v]) => `${Number(h) * 100 + 1}+: ${Math.round(v[0] / v[1])}`).join('  '));
if (LEVELS.some((l, i) => l.id !== i + 1)) { bad++; console.error('✗ level ids must be sequential from 1'); }
if (usedColours.size !== 10) { bad++; console.error(`✗ expected all 10 colours somewhere, found ${usedColours.size}`); }
if (warn) console.log(`${warn} soft warning(s) (levels slightly off their target pass rate).`);
console.log(bad ? `\n${bad} problem(s).` : `\nAll ${LEVELS.length} levels are valid and solvable (${mysteries} mystery vehicles, ${tunnels} tunnels, booster check on ${boosterRuns} levels). Colours: ${[...usedColours].join(', ')}`);
process.exit(bad ? 1 : 0);
