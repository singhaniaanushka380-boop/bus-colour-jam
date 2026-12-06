// Models: flat top-down vehicle sprites (beetle 12, sedan 16, van 24, long van 32, bus 40 seats; roof arrow baked into the art),
// a tunnel garage, and the geometry for the instanced glossy passenger pawns.
import * as THREE from 'three';
import { COLORS } from '../config.js';
import { CELLS_BY_CAP, SEATS_BY_CAP } from '../data/levelFormat.js';

// ---- shared resources (never disposed with a level)
const shared = new Set();
const keep = (o) => { shared.add(o); return o; };
export const isShared = (o) => shared.has(o);

const lambertCache = new Map();
export function lambert(hex) {
  if (!lambertCache.has(hex)) lambertCache.set(hex, keep(new THREE.MeshLambertMaterial({ color: hex })));
  return lambertCache.get(hex);
}

function rrShape(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

/** Rounded slab: length along X, width along Z, height along Y, centred on the origin. */
export function slab(len, wid, height, radius, bevel = 0.04) {
  const g = new THREE.ExtrudeGeometry(rrShape(len, wid, radius), {
    depth: height, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 6,
  });
  g.translate(0, 0, -height / 2);
  g.rotateX(-Math.PI / 2);
  return g;
}

const geoCache = new Map();
const geo = (key, make) => {
  if (!geoCache.has(key)) geoCache.set(key, keep(make()));
  return geoCache.get(key);
};
/** Cached geometry for repeated scenery pieces (kept for the whole session). */
export const sharedGeo = geo;

function questionTexture() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const g = c.getContext('2d');
  g.clearRect(0, 0, 128, 128);
  g.fillStyle = '#ffffff';
  g.font = 'bold 118px "Trebuchet MS", Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 10;
  g.strokeStyle = '#1b2a52';
  g.strokeText('?', 64, 70);
  g.fillText('?', 64, 70);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
let qTex = null;

const M = {
  glass: keep(new THREE.MeshStandardMaterial({ color: 0x1d2b46, roughness: 0.1, metalness: 0.3 })),
  tyre: keep(new THREE.MeshLambertMaterial({ color: 0x1b1d26 })),
  hub: keep(new THREE.MeshLambertMaterial({ color: 0xd6dcea })),
  arrow: keep(new THREE.MeshBasicMaterial({ color: 0xffffff })),
  arrowEdge: keep(new THREE.MeshBasicMaterial({ color: 0x1b2a52 })),
  head: keep(new THREE.MeshBasicMaterial({ color: 0xfff6c8 })),
  tail: keep(new THREE.MeshBasicMaterial({ color: 0xff4040 })),
  hit: keep(new THREE.MeshBasicMaterial({ visible: false })),
  dark: keep(new THREE.MeshLambertMaterial({ color: 0x2a2f3d })),
  concrete: keep(new THREE.MeshLambertMaterial({ color: 0xc9d0de })),
};
export const MYSTERY_HEX = 0x30343d;

// ---- vehicles: flat top-down sprites (public/assets/veh/v<seats>_<colour>.webp) lying on the ground, nose = image top.
// Aspect ratio (width / length) of every sprite; the plane is `len - 0.1` cells long.
const ASPECT = { 3: 151 / 304, 4: 137 / 304, 5: 131 / 304, 6: 169 / 464, 7: 133 / 464 };
const TYPE_NAMES = { 3: 'Beetle', 4: 'Sedan', 5: 'Van', 6: 'Long Van', 7: 'Bus' };
const loader = new THREE.TextureLoader();
const vehTex = new Map();
function vehicleTexture(cap, colorName) {
  const key = `${SEATS_BY_CAP[cap]}_${colorName}`;
  if (!vehTex.has(key)) {
    const t = keep(loader.load(`assets/veh/v${key}.webp`));
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    vehTex.set(key, t);
  }
  return vehTex.get(key);
}

/**
 * Vehicle facing +X, centred on the origin, lying flat. `cap` = capacity class 3..7 (12/16/24/32/40 seats).
 * `mystery` vehicles use the dark "mystery" sprite with a "?" until revealed.
 */
export function buildVehicle(colorName, cap, mystery = false) {
  const len = CELLS_BY_CAP[cap];
  const L = len - 0.1;
  const W = Math.min(0.98, L * ASPECT[cap]);
  const g = new THREE.Group();
  const planeGeo = geo(`vp${cap}`, () => new THREE.PlaneGeometry(W, L).rotateX(-Math.PI / 2).rotateY(-Math.PI / 2));
  const mat = new THREE.MeshBasicMaterial({ map: vehicleTexture(cap, mystery ? 'mystery' : colorName), transparent: true, depthWrite: false });
  const body = new THREE.Mesh(planeGeo, mat);
  body.position.y = 0.06;
  body.renderOrder = 10;
  g.add(body);
  // crossfade layer (colour changes / mystery reveal) and glow layer (hint, blocked flash)
  const fadeMat = new THREE.MeshBasicMaterial({ map: vehicleTexture(cap, colorName), transparent: true, opacity: 0, depthWrite: false });
  const fade = new THREE.Mesh(planeGeo, fadeMat);
  fade.position.y = 0.062;
  fade.renderOrder = 11;
  fade.visible = false;
  g.add(fade);
  const glowMat = new THREE.MeshBasicMaterial({ map: vehicleTexture(cap, colorName), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
  const glowMesh = new THREE.Mesh(planeGeo, glowMat);
  glowMesh.position.y = 0.064;
  glowMesh.renderOrder = 12;
  glowMesh.visible = false;
  g.add(glowMesh);

  if (!qTex) qTex = keep(questionTexture());
  const qMat = new THREE.MeshBasicMaterial({ map: qTex, transparent: true, depthWrite: false });
  const q = new THREE.Mesh(geo('qplane', () => new THREE.PlaneGeometry(0.62, 0.62).rotateX(-Math.PI / 2)), qMat);
  q.position.set(-L / 2 + 0.55, 0.07, 0);
  q.renderOrder = 13;
  q.visible = mystery;
  g.add(q);

  const hit = new THREE.Mesh(geo(`hit${cap}`, () => new THREE.BoxGeometry(L, 0.5, Math.max(W, 0.9))), M.hit);
  hit.position.y = 0.2;
  g.add(hit);

  const api = {
    group: g, color: colorName, len, cap, type: TYPE_NAMES[cap], hit, index: -1, mystery, revealed: !mystery, decal: q, decalMat: qMat,
    /** additive tint (0 = none) used for the hint pulse / blocked flash */
    glow(hex, amount) {
      glowMesh.visible = amount > 0.001;
      glowMat.color.setHex(hex || 0xffffff);
      glowMat.opacity = Math.min(1, amount);
    },
    /** Draws `colorName` over the current look with opacity t (0..1); at t >= 1 the base sprite switches. */
    blendTo(colorName2, t) {
      fadeMat.map = vehicleTexture(cap, colorName2);
      fadeMat.needsUpdate = true;
      fade.visible = t > 0 && t < 1;
      fadeMat.opacity = t;
      if (t >= 1) {
        mat.map = fadeMat.map;
        mat.needsUpdate = true;
        glowMat.map = fadeMat.map;
        glowMat.needsUpdate = true;
      }
    },
    setLook(name) {
      mat.map = vehicleTexture(cap, name);
      mat.needsUpdate = true;
      glowMat.map = vehicleTexture(cap, name === 'mystery' ? api.color : name);
      glowMat.needsUpdate = true;
      fade.visible = false;
    },
    setColor(name) {
      api.color = name;
      if (api.revealed) api.setLook(name);
    },
    setRevealed(on) {
      api.revealed = on;
      api.setLook(on ? api.color : 'mystery');
      q.visible = !on && api.mystery;
    },
    dispose() { mat.dispose(); fadeMat.dispose(); glowMat.dispose(); qMat.dispose(); },
  };
  hit.userData.bus = api;
  return api;
}

/** Tunnel garage (opening faces +X). */
export function buildGarage() {
  const g = new THREE.Group();
  const add = (w, h, d, x, y, z, mat) => {
    const m = new THREE.Mesh(geo(`gar${w}|${h}|${d}`, () => new THREE.BoxGeometry(w, h, d)), mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  };
  add(1.2, 1.3, 0.2, -0.5, 0.65, 0, M.dark); // back wall (dark inside)
  add(1.0, 0.18, 1.3, -0.05, 1.3, 0, M.concrete); // lintel
  add(1.0, 1.2, 0.16, -0.05, 0.6, 0.58, M.concrete); // pillars
  add(1.0, 1.2, 0.16, -0.05, 0.6, -0.58, M.concrete);
  add(0.08, 0.12, 1.1, 0.46, 1.32, 0, M.arrow); // white mouth trim
  return g;
}

/** Shared geometry for the instanced stickman crowd (pivots at hip / shoulder for limb swing). */
export function pawnGeometries() {
  return {
    // chubby gummy people: a fat rounded body, a round head and two stubby arms (pivot at the shoulder), one colour
    body: geo('px-body', () => new THREE.CapsuleGeometry(0.34, 0.12, 5, 14)),
    head: geo('px-head', () => new THREE.SphereGeometry(0.22, 16, 12)),
    arm: geo('px-arm', () => new THREE.CapsuleGeometry(0.125, 0.2, 4, 10).translate(0, -0.2, 0)),
  };
}
export const SKIN_TONES = [0xffd9b8, 0xf1c08f, 0xd9a066, 0xa8734a, 0x7a4d2e];

/** Frees everything under `obj` that is not a shared cached resource. */
export function disposeTree(obj) {
  obj.traverse((o) => {
    if (o.geometry && !isShared(o.geometry)) o.geometry.dispose();
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    mats.forEach((m) => { if (!isShared(m)) m.dispose(); });
    if (o.isInstancedMesh && o.dispose) o.dispose();
  });
}
