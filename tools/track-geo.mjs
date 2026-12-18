// Writes the geometry of every ring variant (rails + lane tracks, in world units) to a JSON file for tools/make-track-art.py
import fs from 'node:fs';
import { buildCrowd, buildRing, VARIANTS } from '../src/three/crowdLayout.js';
const cs = 6.5 / 8.3; // the same cs / qBot the art mapping was fitted with (ART in TerminalStage.js)
const out = VARIANTS.map((v, i) => {
  const c = buildCrowd(cs, -4.85, i); const r = buildRing(c, cs);
  return { name: v.name, cs, LW: c.LW, rails: c.rails.map((q) => q.pts), lanes: c.lanes.map((l) => l.tracks), ring: r.tracks };
});
fs.writeFileSync(process.argv[2] || '/tmp/track-geo.json', JSON.stringify(out));
console.log('geometry of', out.length, 'variants written');
