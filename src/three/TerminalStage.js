// The 3D bus terminal (Three.js): station platform with a winding passenger queue at the top, 4 active bays + 1 VIP bay
// in the middle, and the jammed parking grid (drawn as a diamond) at the bottom. Glossy toy vehicles, stickman
// passengers, soft shadows. The stage knows NOTHING about the rules: GameScene feeds it events from PuzzleValidator.
import * as THREE from 'three';
import { Anim } from './Anim.js';
import {
  buildVehicle, buildGarage, pawnGeometries, disposeTree, lambert, sharedGeo,
} from './Models.js';
import { COLORS, GAME_W, GAME_H } from '../config.js';
import { buildCrowd, buildRing, ringPose, ringArc, slotOf, BASE } from './crowdLayout.js';
import { isSpawned, isRevealed, bayOpen, remainingQueue, RING_SEATS, TOTAL_BAYS, VIP_BAY } from '../systems/PuzzleValidator.js';

// ---- tunable look & feel -------------------------------------------------------------------
export const LIGHT = {
  hemiSky: 0xf2f8ff, hemiGround: 0xa9c58f, hemi: 0.7, // ambient fill
  sun: 0xfff6e2, sunI: 0.62, sunPos: [-6, 16, 7], // key light (casts the soft shadows)
  shadowSize: 1024, // 1024 is kind to phones; 2048 is picked automatically on strong desktops
};
export const CAMERA = { fov: 36, pitchDeg: 58, marginTop: 130, marginBottom: 108, usable: { side: 0.97 } }; // margins in design pixels (HUD above, button dock below)
export const COLORS_UI = { free: 0xffffff, taken: 0xffb02e, vip: 0xffd23f };
const PI = Math.PI;

// ---- layout constants (world units; 1 grid cell = 1 unit) -----------------------------------
const ART_CUT = 130; const STRIP0 = 130; const STRIP1 = 250; // rows of ground_track.webp: dropped top, and the straight piece of the arms that is repeated
// vertical lines of the art where the left / right arm (with its rails) can slide outwards as one piece
const ART_COLS = [0, 70, 275, 615, 955, 1165, 1230]; const ART_SHIFT = [-1, -1, -1, 0, 1, 1, 1]; const ART_SPLIT = 335;
const ARM_STRIPS = 5; // how many copies (must match BASE.ARM_TOP in crowdLayout.js)
const LOT_K = 1.0; // the parking grid and the vehicles parked in it are drawn this much bigger (1 cell = LOT_K world units)
const CROWD_K = 1.25; // scale of the green crowd area relative to the screen width
const UP = 1.4; // the road, bays and parking lot sit this much closer to the crowd (white ground higher, green smaller)
const BAY_DROP = 0.6; // the row of bays sits this much further down on the asphalt
const NOSE_Z = -3.9 - UP + BAY_DROP; // north end of the bays
const BAY_LEN = 2.4;
const BAY_W = 1.05;
const BAY_STEP = 1.58; // centre-to-centre distance of neighbouring bays
const TILT = (-18 * PI) / 180; // every bay leans 18 degrees (top end to the right)
const AXX = -Math.sin(TILT); // unit vector along a bay, pointing at its nose
const AXZ = -Math.cos(TILT);
const ROAD_Z = -0.7 - UP; // road in front of the bays
const DEP_Z = -4.3 - UP; // departure lane in front of the queue
const ROAD_TOP = DEP_Z - 0.1; // north kerb: the asphalt covers the lower end of the exit tubes in the art
const Q_BOT = -4.85; // z of the queue exit (bottom of the crowd loop)
const QW = 4; // passengers side by side in the crowd lane (a row of four boards together)
const PS = 1.05; // passenger scale (a little bigger than the spacing so the crowd packs tight)
const PAX_Y = 0.04;
const POOL_EXTRA = 44; // spare instances for passengers that are running to their vehicle
const IDLE_V = 2; // speed of the circle (world units / s) while nobody is boarding
const MERGE_T = 0.45; // seconds an arm passenger takes to step onto the moving circle
const BOOST_V = 14; // top conveyor speed while passengers are called to the gate
const HOLD_V = 5; // circle speed while the player keeps a finger on the parking lot
const CRAWL_V = 0.7; // while a vehicle is being boarded the conveyor creeps so the whole colour run can reach the gate
const GATE_W = 0.25; // a row that is only this far past the gate still leaves now (otherwise it rides round again)
const mod = (a, n) => ((a % n) + n) % n;


/** Solid rail (a flat-topped wall) along a polyline on the ground: width `w`, height `h`. Corners are mitred. */
function railGeometry(pts, closed, w, h) {
  const n = pts.length;
  const pos = [];
  const idx = [];
  const nrm = (i) => {
    const a = pts[(i - 1 + n) % n]; const b = pts[(i + 1) % n];
    const p = closed || (i > 0 && i < n - 1) ? [b[0] - a[0], b[1] - a[1]] : i === 0 ? [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]] : [pts[n - 1][0] - pts[n - 2][0], pts[n - 1][1] - pts[n - 2][1]];
    const l = Math.hypot(p[0], p[1]) || 1;
    return [-p[1] / l, p[0] / l];
  };
  for (let i = 0; i < n; i++) {
    const [nx, nz] = nrm(i);
    const [x, z] = pts[i];
    const hw = w / 2;
    // 4 vertices per point: left-bottom, left-top, right-top, right-bottom
    pos.push(x + nx * hw, 0, z + nz * hw, x + nx * hw, h, z + nz * hw, x - nx * hw, h, z - nz * hw, x - nx * hw, 0, z - nz * hw);
  }
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = i * 4; const b = ((i + 1) % n) * 4;
    for (let k = 0; k < 3; k++) { // left wall, top, right wall
      const p0 = a + k; const p1 = a + k + 1; const q0 = b + k; const q1 = b + k + 1;
      idx.push(p0, q0, p1, p1, q0, q1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const THEMES = [
  { name: 'park', sky: 0xc9ecff, top: 0x74dd24, low: 0xdde1ee, grid: 0xcdd2e3, bush: 0x3ea34a, path: 0xf1e2b6, shelter: false },
  { name: 'city', sky: 0xcfd8ee, top: 0x74dd24, low: 0xdde1ee, grid: 0xcdd2e3, bush: 0x4aa35a, path: 0xc2c8dc, shelter: true },
  { name: 'meadow', sky: 0xd8f3ff, top: 0x74dd24, low: 0xe2e5ef, grid: 0xcdd2e3, bush: 0x2f9a56, path: 0xf3dfa8, shelter: false },
  { name: 'autumn', sky: 0xffefd2, top: 0x74dd24, low: 0xe9e1d2, grid: 0xd6cdb9, bush: 0xc8641e, path: 0xf1dcae, shelter: false },
  { name: 'snow', sky: 0xe3f1ff, top: 0x74dd24, low: 0xe3ecf6, grid: 0xcad7e6, bush: 0x4a9a74, path: 0xffffff, shelter: true },
];

let artTexCache = null;
const v3 = (x, y, z) => new THREE.Vector3(x, y, z);
const heading = (dx, dz) => Math.atan2(-dz, dx);
function smoothPath(pts, radius = 0.6, steps = 7) {
  if (pts.length < 3) return pts.map((p) => p.clone());
  const out = [pts[0].clone()];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1];
    const v = pts[i];
    const b = pts[i + 1];
    const da = a.clone().sub(v);
    const db = b.clone().sub(v);
    if (da.length() < 1e-4 || db.length() < 1e-4) continue;
    const ra = Math.min(radius, da.length() / 2);
    const rb = Math.min(radius, db.length() / 2);
    const p1 = v.clone().add(da.normalize().multiplyScalar(ra));
    const p2 = v.clone().add(db.normalize().multiplyScalar(rb));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const u = 1 - t;
      out.push(v3(u * u * p1.x + 2 * u * t * v.x + t * t * p2.x, 0, u * u * p1.z + 2 * u * t * v.z + t * t * p2.z));
    }
  }
  out.push(pts[pts.length - 1].clone());
  return out;
}


const bayTex = {};
function bayTexture(key) {
  const vip = key === 'vip';
  if (bayTex[key]) return bayTex[key];
  const c = document.createElement('canvas');
  c.width = 384; c.height = 876; // 3x the drawing size: crisp, smooth edges even on big phone screens
  const g = c.getContext('2d');
  g.scale(3, 3);
  const x = 7; const y = 7; const w = 114; const h = 278; const r = 30;
  // slate fill inside the outline
  g.fillStyle = 'rgba(40,48,80,0.38)';
  g.beginPath();
  g.moveTo(x, y + h); g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y);
  g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h); g.closePath();
  g.fill();
  g.strokeStyle = '#ffffff';
  g.lineWidth = 9;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.beginPath();
  // rounded outline with a small notch (gap) in the middle of the bottom edge
  g.moveTo(x + w * 0.3, y + h); g.lineTo(x, y + h); g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y);
  g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h); g.lineTo(x + w * 0.7, y + h);
  g.stroke();
  if (vip) {
    g.save();
    g.translate(64, 150);
    g.rotate(-Math.PI / 2);
    g.fillStyle = '#ffffff';
    g.font = 'bold 66px Arial, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('VIP', 0, 0);
    g.restore();
  }
  if (key === 'plus') {
    g.lineWidth = 12;
    g.beginPath(); g.moveTo(64, 115); g.lineTo(64, 185); g.moveTo(29, 150); g.lineTo(99, 150); g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8; // stays sharp at the slanted camera angle
  bayTex[key] = t;
  return t;
}

let tileTex = null;
function tileTexture() {
  if (tileTex) return tileTex;
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#f4efe2'; g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#dfe8f5'; g.fillRect(0, 0, 32, 32); g.fillRect(32, 32, 32, 32);
  g.strokeStyle = '#c9d3e4'; g.lineWidth = 2; g.strokeRect(0, 0, 64, 64);
  tileTex = new THREE.CanvasTexture(c);
  tileTex.colorSpace = THREE.SRGBColorSpace;
  tileTex.wrapS = THREE.RepeatWrapping;
  tileTex.wrapT = THREE.RepeatWrapping;
  return tileTex;
}

export class TerminalStage {
  constructor(game) {
    this.game = game;
    this.ok = false;
    this.visible = false;
    this.t = 0;
    this.anim = new Anim();
    this.level = null;
    this.lg = null;
    this.buses = [];
    this.slots = []; // the circle's seats (rows of four); null = empty
    this.ringList = []; // passengers on the circle in queue order
    this.arms = [{ list: [] }, { list: [] }]; // the two waiting arms (left first)
    this.merging = []; // arm passengers stepping onto the circle
    this.claims = []; // boarding calls (FIFO): a passenger of the front colour is brought to the gate
    this.flow = null; // loop distance of the leading passenger (advances every frame)
    this.vFlow = IDLE_V;
    this.holdUntil = 0;
    this._pp = { x: 0, z: 0, dx: 1, dz: 0, s: 1 };
    this.q = [];
    this.qNext = 0;
    this.gone = new Set();
    this.hitList = [];
    this.hint = null;
    this.designH = GAME_H; // height of the design space (GameScene makes it taller on tall phones)
    this.rect = { left: 0, top: 0, width: GAME_W, height: GAME_H, ww: GAME_W, wh: GAME_H };
    this.colorCache = new Map();
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    } catch (e) {
      console.warn('[BusColorJam] WebGL unavailable', e);
      return;
    }
    this.ok = true;
    const low = (navigator.hardwareConcurrency || 4) <= 4;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, low ? 1.5 : 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.root = document.createElement('div');
    this.root.id = 'three-root';
    this.root.style.display = 'none';
    const el = this.renderer.domElement;
    el.style.position = 'absolute';
    el.style.pointerEvents = 'none';
    el.style.display = 'block';
    this.root.appendChild(el);
    document.body.insertBefore(this.root, document.body.firstChild);
    el.addEventListener('webglcontextlost', (e) => e.preventDefault());

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xbfe6ff);
    this.camera = new THREE.PerspectiveCamera(CAMERA.fov, GAME_W / GAME_H, 0.5, 300);
    this.raycaster = new THREE.Raycaster();
    this._d = new THREE.Object3D();
    this._mG = new THREE.Matrix4();
    this._mP = new THREE.Matrix4();
    this._mM = new THREE.Matrix4();
    this._mQ = new THREE.Matrix4();
    this._vs = new THREE.Vector3();
    this._buildLights();
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200).rotateX(-PI / 2), lambert(0x7bd957));
    ground.position.y = -0.08;
    ground.receiveShadow = true;
    this.scene.add(ground);
    this.ground = ground;

    this._onResize = () => this.syncRect();
    window.addEventListener('resize', this._onResize);
    window.addEventListener('orientationchange', this._onResize);
    game.scale.on('resize', this._onResize);
    this.syncRect();
  }

  // ------------------------------------------------------------------ canvas / camera
  syncRect() {
    if (!this.ok) return;
    const r = this.game.canvas.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    // the 3D world fills the WHOLE window (no empty bars above/below the 540x960 UI area); the camera frames the UI area
    const el = this.renderer.domElement;
    const ww = window.innerWidth; const wh = window.innerHeight;
    el.style.position = 'fixed';
    el.style.left = '0px';
    el.style.top = '0px';
    el.style.width = `${ww}px`;
    el.style.height = `${wh}px`;
    this.renderer.setSize(ww, wh, false);
    this.rect = { left: r.left, top: r.top, width: r.width, height: r.height, ww, wh };
    const aspect = ww / wh;
    if (Math.abs(aspect - this.camera.aspect) > 1e-4 || this._rectKey !== `${r.left}|${r.top}|${r.width}|${r.height}`) {
      this._rectKey = `${r.left}|${r.top}|${r.width}|${r.height}`;
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
      if (this.level) this._fitCamera();
    }
  }

  /** The design space (540 x H) changed height: refit the camera. */
  setDesignHeight(H) {
    this.designH = H;
    if (this.ok) this.syncRect();
    if (this.ok && this.level) this._fitCamera();
  }

  show() {
    if (!this.ok) return;
    this.root.style.display = 'block';
    this.visible = true;
    this.syncRect();
  }

  hide() {
    if (!this.ok) return;
    this.root.style.display = 'none';
    this.visible = false;
  }

  /** The area between the HUD (top) and the button dock (bottom), converted to NDC of the full-window canvas. */
  _usableNdc() {
    const k = CAMERA.usable;
    const R = this.rect;
    const H = this.designH;
    const yTop = CAMERA.marginTop; const yBot = H - CAMERA.marginBottom;
    const toY = (yd) => 1 - 2 * ((R.top + (yd / H) * R.height) / R.wh);
    const toX = (xd) => 2 * ((R.left + (xd * 0.5 + 0.5) * R.width) / R.ww) - 1;
    return { top: toY(yTop), bottom: toY(yBot), side: Math.max(Math.abs(toX(k.side)), Math.abs(toX(-k.side))) };
  }

  /** Aims the camera so the whole terminal fits inside the area not covered by the HUD. */
  _fitCamera() {
    const { Rr, zMax, zMin } = this.L;
    const cam = this.camera;
    const u = this._usableNdc();
    const p = (CAMERA.pitchDeg * PI) / 180;
    const up = v3(0, Math.cos(p), -Math.sin(p));
    const corners = [];
    for (const x of [-(Rr + 0.4), Rr + 0.4]) for (const z of [zMin, zMax]) for (const y of [0, 1.2]) corners.push(v3(x, y, z));
    const target = v3(0, 0, (zMin + zMax) / 2);
    let dist = 20;
    const place = () => {
      cam.position.set(target.x, target.y + Math.sin(p) * dist, target.z + Math.cos(p) * dist);
      cam.lookAt(target);
      cam.updateMatrixWorld(true);
    };
    const bbox = () => {
      let minX = 9; let maxX = -9; let minY = 9; let maxY = -9;
      for (const c of corners) {
        const q = c.clone().project(cam);
        minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
        minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
      }
      return { minX, maxX, minY, maxY };
    };
    const fits = () => {
      const b = bbox();
      return b.maxX <= u.side && b.minX >= -u.side && b.maxY <= u.top && b.minY >= u.bottom;
    };
    for (let iter = 0; iter < 3; iter++) {
      let lo = 6;
      let hi = 120;
      for (let k = 0; k < 24; k++) {
        dist = (lo + hi) / 2;
        place();
        if (fits()) hi = dist; else lo = dist;
      }
      dist = hi;
      place();
      const b = bbox();
      // spare vertical room goes mostly to the bottom: the crowd starts right under the HUD
      const total = Math.max(0, (u.top - b.maxY) + (b.minY - u.bottom));
      const wanted = u.top - 0 * total - (b.maxY - b.minY) / 2;
      const dy = (b.minY + b.maxY) / 2 - wanted;
      const H = dist * Math.tan((CAMERA.fov * PI) / 360);
      target.addScaledVector(up, dy * H);
    }
    place();
  }

  /** World point -> design-space (540x960) coordinates for Phaser labels. */
  project(x, y, z) {
    const q = v3(x, y, z).project(this.camera);
    const R = this.rect;
    return { x: (((q.x * 0.5 + 0.5) * R.ww - R.left) / R.width) * GAME_W, y: (((1 - (q.y * 0.5 + 0.5)) * R.wh - R.top) / R.height) * this.designH };
  }

  _buildLights() {
    const k = PI; // three r155+ uses physical units: x PI matches the classic look
    this.scene.add(new THREE.HemisphereLight(LIGHT.hemiSky, LIGHT.hemiGround, LIGHT.hemi * k));
    const sun = new THREE.DirectionalLight(LIGHT.sun, LIGHT.sunI * k);
    sun.position.set(...LIGHT.sunPos);
    sun.target.position.set(0, 0, 4);
    sun.castShadow = true;
    const hi = (navigator.hardwareConcurrency || 4) > 4 && window.devicePixelRatio <= 2;
    sun.shadow.mapSize.set(hi ? 2048 : LIGHT.shadowSize, hi ? 2048 : LIGHT.shadowSize);
    const sc = sun.shadow.camera;
    sc.left = -13; sc.right = 13; sc.top = 17; sc.bottom = -17; sc.near = 2; sc.far = 60;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    this.scene.add(sun, sun.target);
    this.sun = sun;
  }

  _box(parent, w, h, d, color, x, y, z, { shadow = false, receive = true } = {}) {
    const m = new THREE.Mesh(sharedGeo(`box${w}|${h}|${d}`, () => new THREE.BoxGeometry(w, h, d)), lambert(color));
    m.position.set(x, y, z);
    m.castShadow = shadow;
    m.receiveShadow = receive;
    parent.add(m);
    return m;
  }

  // ------------------------------------------------------------------ level
  _clearLevel() {
    this.anim.clear();
    this._clearHint();
    if (this.lg) {
      this.scene.remove(this.lg);
      disposeTree(this.lg);
      this.lg = null;
    }
    this.buses = [];
    this.claims.forEach((c) => c.res(false));
    this.claims = [];
    this.ringList = [];
    this.merging = [];
    this.flow = null;
    this.hitList = [];
    this.garages = [];
  }

  load(level) {
    if (!this.ok) return;
    this._clearLevel();
    this.level = level;
    const { w, h } = level;
    const lotCZ = ROAD_Z + 0.9 + (h * LOT_K) / 2;
    const Rr = Math.max((w * LOT_K) / 2 + 1.5, 6.1);
    const theme = THEMES[(level.id * 5 + Math.floor(level.id / 4)) % THEMES.length];
    // the crowd area (ring, U lanes, band) scales with the screen width
    const cs = ((Rr + 0.4) / 8.3) * CROWD_K; // CROWD_K < 1: the whole crowd area (track art, ring, passengers) shrinks together, proportions unchanged
    const crowd = buildCrowd(cs, Q_BOT);
    const { cz, lanes, along } = crowd;
    const ring = buildRing(crowd, cs);
    if (ring.seats.length !== RING_SEATS) console.warn(`ring has ${ring.seats.length} seats, rules assume ${RING_SEATS}`);
    this.L = {
      w, h, lotCZ, Rr, zMax: lotCZ + (h * LOT_K) / 2 + 0.7, zMin: cz - (crowd.IZ + crowd.LW + 0.2 * cs) - 0.4 * cs, // the camera frames the circle; the arms run on past the top of the screen cz, cs, along, crowd,
      bayX: Array.from({ length: TOTAL_BAYS }, (_, i) => ((i === VIP_BAY ? 0 : i < VIP_BAY ? i + 1 : i) - 3.5) * BAY_STEP),
      lanes, ring, theme,
    };
    const L = this.L;
    const lg = new THREE.Group();
    this.lg = lg;
    this.scene.add(lg);
    this.scene.background.setHex(theme.sky);
    this.ground.material.color.setHex(0x67f905); // the lime of the track art

    // the world: themed ground behind, asphalt road band with the bays, pavement for the parking grid
    const roadTop = ROAD_TOP;
    const roadBot = ROAD_Z + 0.5;
    this._box(lg, 80, 0.1, roadBot - roadTop, 0x454b5f, 0, -0.044, (roadTop + roadBot) / 2); // top at 0.006: above the art (0.001)
    this._box(lg, 80, 0.12, 0.12, 0xf1f3f8, 0, 0.0, roadTop, { receive: false }); // kerbs
    this._box(lg, 80, 0.12, 0.12, 0xf1f3f8, 0, 0.0, roadBot, { receive: false });
    this._box(lg, 80, 0.1, 40, theme.low, 0, -0.05, roadBot + 20);
    const lot = new THREE.Group();
    lot.position.set(0, 0, lotCZ);
    lg.add(lot);

    // the track art (rails, grass, trees, flowers, rocks) lies flat on the ground, scaled with the crowd area. Pixel -> world
    // mapping was fitted on the art: 65.375 px per unit horizontally, 65 vertically, x = 0 at px 614.75, queue exit z at py 1015.5
    const ART = { w: 1230, h: 1045, ax: 65.375, az: 65, bx: 614.75, bz: 1015.5 };
    if (!artTexCache) {
      artTexCache = new THREE.TextureLoader().load('assets/ground_track.webp'); // loaded once, kept for the session
      artTexCache.colorSpace = THREE.SRGBColorSpace;
      artTexCache.anisotropy = 4;
    }
    const artTex = artTexCache;
    // The arms run on past the top edge of the screen, leaning outwards (BASE.ARM_SPLAY). The art's own arm ends (rows 0..ART_CUT: rail
    // caps, trees) are dropped and a clean straight piece of the arms (rows STRIP0..STRIP1) is repeated upwards, every second copy
    // mirrored so the seams match. Above row ART_SPLIT the ground is drawn as bands whose left / right parts slide outwards.
    const zOf = (row) => Q_BOT + ((row - ART.bz) / ART.az) * cs;
    const z0 = zOf(ART_SPLIT);
    const pos = []; const uvs = []; const idx = [];
    const band = (rowA, rowB, vA, vB, zA, zB) => { // zA: far (top) edge, zB: near edge; vA / vB: texture rows there
      const base = pos.length / 3;
      for (const [z, v] of [[zA, vA], [zB, vB]]) {
        const sh = BASE.ARM_SPLAY * Math.max(0, z0 - z);
        ART_COLS.forEach((u, i) => { pos.push(((u - ART.bx) / ART.ax) * cs + ART_SHIFT[i] * sh, 0.001, z); uvs.push(u / ART.w, v); });
      }
      const n = ART_COLS.length;
      for (let i = 0; i < n - 1; i++) idx.push(base + i, base + n + i, base + i + 1, base + i + 1, base + n + i, base + n + i + 1);
    };
    band(0, 0, 1 - ART_SPLIT / ART.h, 0, z0, zOf(ART.h)); // the lower art, as it is
    band(0, 0, 1 - ART_CUT / ART.h, 1 - ART_SPLIT / ART.h, zOf(ART_CUT), z0); // the arms up to the cut
    const stripH = ((STRIP1 - STRIP0) / ART.az) * cs;
    for (let k = 0; k < ARM_STRIPS; k++) {
      const mirrored = k % 2 === 0; // the first copy continues the art upwards, so it is turned upside down
      const vA = 1 - STRIP0 / ART.h; const vB = 1 - STRIP1 / ART.h;
      band(0, 0, mirrored ? vB : vA, mirrored ? vA : vB, zOf(ART_CUT) - (k + 1) * stripH, zOf(ART_CUT) - k * stripH);
    }
    const artGeo = new THREE.BufferGeometry();
    artGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    artGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    artGeo.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    artGeo.setIndex(idx);
    const art = new THREE.Mesh(artGeo, new THREE.MeshLambertMaterial({ map: artTex }));
    art.receiveShadow = true;
    lg.add(art);

    // 4 active bays, the VIP bay (leftmost) and three green "+" slots: thin rounded outlines painted on the asphalt
    this.bayFrames = [];
    this.bayMeshes = [];
    for (let i = 0; i < TOTAL_BAYS; i++) {
      const mat = new THREE.MeshBasicMaterial({ map: bayTexture('bay'), transparent: true, color: COLORS_UI.free });
      const m = new THREE.Mesh(sharedGeo('bayplane', () => new THREE.PlaneGeometry(BAY_W, BAY_LEN).rotateX(-PI / 2)), mat);
      m.position.set(L.bayX[i], 0.03, NOSE_Z + BAY_LEN / 2);
      m.rotation.y = TILT;
      lg.add(m);
      this.bayFrames.push(mat);
      this.bayMeshes.push(m);
    }
    this.vipCover = { visible: false, material: { opacity: 0 } };

    // tunnel garages behind the head of every chain
    this.garages = [];
    level.tunnels.forEach((chain) => {
      const head = level.buses[chain[0]];
      const gx = head.x - head.dx * head.len - (w - 1) / 2;
      const gy = head.y - head.dy * head.len - (h - 1) / 2;
      const pos = this.lotToWorld(gx, gy);
      const gar = buildGarage();
      gar.position.set(pos.x, 0, pos.z);
      gar.rotation.y = heading(head.dx, head.dy);
      gar.scale.setScalar(LOT_K);
      lg.add(gar);
      this.garages.push(gar);
    });

    // vehicles
    level.buses.forEach((b, i) => {
      const obj = buildVehicle(b.color, b.cap, b.mystery);
      obj.index = i;
      obj.hit.userData.index = i;
      lg.add(obj.group);
      this.buses.push({ obj, where: 'lot', bay: -1 });
    });

    // instanced stickman crowd: 6 draw calls for the whole queue
    const cap = L.ring.seats.length + L.ring.armRows[0] * QW + L.ring.armRows[1] * QW + POOL_EXTRA;
    const g = pawnGeometries();
    const mk = (geom, shadow) => {
      const m = new THREE.InstancedMesh(geom, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0.0 }), cap); // glossy pawns
      m.castShadow = shadow;
      m.frustumCulled = false;
      lg.add(m);
      return m;
    };
    this.parts = { body: mk(g.body, true), head: mk(g.head, true), armL: mk(g.arm, false), armR: mk(g.arm, false) };
    this.cap = cap;
    this.free = [];
    this._hideAll();
    this._fitCamera();
  }


  /** Benches and flowering bushes on the lawn round the crowd lanes. */
  _buildProps(lg, th, Rr) {
    // scenery from the track art: trees in the corners, flowers, grass tufts and rocks round the crowd area (positions in
    // 1/65 "crowd units" of the art, relative to the middle of the circle)
    const { cs, cz } = this.L;
    const at = (u, v) => ({ x: ((u - 615) / 65) * cs, z: cz + ((v - 575) / 65) * cs });
    const add = (geom, mat, x, y, z, sx = 1, sy = 1, sz = 1, shadow = false) => {
      const m = new THREE.Mesh(geom, mat);
      m.position.set(x, y, z);
      m.scale.set(sx, sy, sz);
      m.castShadow = shadow;
      lg.add(m);
      return m;
    };
    const sph = sharedGeo('pr-sph', () => new THREE.SphereGeometry(0.5, 12, 9));
    const cone = sharedGeo('pr-cone', () => new THREE.ConeGeometry(0.07, 0.45, 5));
    const trunk = sharedGeo('pr-trunk', () => new THREE.CylinderGeometry(0.12, 0.17, 0.6, 8));
    const trees = [[60, 35], [1175, 35], [75, 935], [1165, 865]];
    trees.forEach(([u, v]) => {
      const p = at(u, v);
      const k = cs * 1.05;
      add(trunk, lambert(0x8a5a32), p.x, 0.3 * k, p.z, k, k, k, true);
      [[0, 0.95, 0, 0.8], [-0.34, 0.72, 0.1, 0.55], [0.34, 0.74, -0.05, 0.55], [0.05, 1.3, 0.05, 0.5]].forEach(([dx, dy, dz, r], i) =>
        add(sph, lambert(i % 2 ? 0x3fc03a : 0x2fae34), p.x + dx * k, dy * k, p.z + dz * k, r * 1.7 * k, r * 1.55 * k, r * 1.7 * k, true));
    });
    const white = lambert(0xffffff);
    const yellow = lambert(0xffd23f);
    [[885, 85], [45, 455], [105, 695], [1180, 465], [1135, 710], [975, 1130 - 120], [290, 1015 - 60], [1025, 1010 - 60]].forEach(([u, v]) => {
      if (v > 1040) return;
      const p = at(u, v);
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        add(sph, white, p.x + Math.cos(a) * 0.1 * cs, 0.04, p.z + Math.sin(a) * 0.1 * cs, 0.17 * cs, 0.07 * cs, 0.17 * cs);
      }
      add(sph, yellow, p.x, 0.07, p.z, 0.15 * cs, 0.1 * cs, 0.15 * cs);
    });
    const grass = lambert(0x35b52a);
    [[215, 45], [350, 295], [880, 295], [80, 545], [60, 790], [330, 1090 - 100], [965, 925], [1155, 555]].forEach(([u, v]) => {
      const p = at(u, v);
      [[-0.1, 0, -0.25], [0.1, 0.02, 0.25], [0, -0.06, 0]].forEach(([dx, dz, tilt]) => {
        const m = add(cone, grass, p.x + dx * cs, 0.2 * cs, p.z + dz * cs, cs, cs * 1.1, cs);
        m.rotation.z = tilt;
      });
    });
    const rock = lambert(0xb9bcc4);
    [[1100, 960], [210, 1010]].forEach(([u, v]) => {
      const p = at(u, v);
      add(sph, rock, p.x, 0.1 * cs, p.z, 0.55 * cs, 0.32 * cs, 0.45 * cs, true);
    });
  }

  _colorOf(name) {
    if (!this.colorCache.has(name)) this.colorCache.set(name, new THREE.Color(COLORS[name].main));
    return this.colorCache.get(name);
  }

  _hideAll() {
    this.free = [];
    this.claims.forEach((c) => c.res(false));
    this.claims = [];
    this.slots = this.L ? new Array(this.L.ring.seats.length).fill(null) : [];
    this.ringList = [];
    this.arms = [{ list: [] }, { list: [] }];
    this.merging = [];
    this._mM.makeScale(0.0001, 0.0001, 0.0001);
    this._mM.setPosition(0, -50, 0);
    for (let i = this.cap - 1; i >= 0; i--) {
      Object.values(this.parts).forEach((m) => m.setMatrixAt(i, this._mM));
      this.free.push(i);
    }
    this.pawnDirty = true;
  }

  /** Writes the pose of one stickman: position, facing, walking phase/amplitude, scale. */
  _pose(slot, x, y, z, yaw, phase, amp, s = 1) {
    const G = this._mG;
    const P = this._mP;
    const M = this._mM;
    const k = Math.sin(phase * 2) * 0.07 * amp; // squash & stretch while walking
    G.makeRotationY(yaw);
    G.scale(this._vs.set(s * PS * this.L.cs * (1 + k), s * PS * this.L.cs * (1 - k), s * PS * this.L.cs * (1 + k)));
    G.setPosition(x, y, z);
    const part = (mesh, oy) => {
      P.makeTranslation(0, oy, 0);
      M.multiplyMatrices(G, P);
      mesh.setMatrixAt(slot, M);
    };
    part(this.parts.body, 0.46);
    part(this.parts.head, 0.92);
    // arms: hang from the shoulders, splayed outwards a little and swinging while walking (forward = +X, sides = +/-Z)
    const swing = Math.sin(phase * 2) * 0.7 * amp;
    const arm = (mesh, side) => {
      P.makeRotationZ(swing * side); // swing forward / back about the shoulder
      P.multiply(this._mQ.makeRotationX(-side * 0.8)); // splay outwards
      P.setPosition(0, 0.58, side * 0.37);
      M.multiplyMatrices(G, P);
      mesh.setMatrixAt(slot, M);
    };
    arm(this.parts.armL, -1);
    arm(this.parts.armR, 1);
    this.pawnDirty = true;
  }

  _paint(slot, colorName) {
    const c = this._colorOf(colorName);
    this.parts.body.setColorAt(slot, c);
    this.parts.head.setColorAt(slot, c);
    this.parts.armL.setColorAt(slot, c);
    this.parts.armR.setColorAt(slot, c);
    Object.values(this.parts).forEach((m) => { if (m.instanceColor) m.instanceColor.needsUpdate = true; });
  }

  _release(slot) {
    this._mM.makeScale(0.0001, 0.0001, 0.0001);
    this._mM.setPosition(0, -50, 0);
    Object.values(this.parts).forEach((m) => m.setMatrixAt(slot, this._mM));
    this.free.push(slot);
    this.pawnDirty = true;
  }

  /** Arc position of circle seat j on its own track (rows are `tp` apart, so the spacing is equal all round). */
  _seatS(j) {
    const { ring } = this.L;
    const sv = ring.seats[j];
    // same angle on every track: rows of four stay together on one radial line while the circle turns (flow = distance on the
    // middle track)
    return ringArc(ring, sv.t, 0.44 + this.flow / ring.flowLen - sv.i / ring.rows);
  }

  _seatPose(j) {
    return ringPose(this.L.ring, this.L.ring.seats[j].t, this._seatS(j), this._pp);
  }

  /** Signed distance of seat j to the gate (positive = still to ride, negative = already past it). */
  _gateSigned(j) {
    // measured on the middle track for the whole row, so the four passengers of a row reach the gate in the very same frame
    const { ring } = this.L;
    const T = ring.flowLen;
    const S = mod(0.44 + this.flow / T - ring.seats[j].i / ring.rows, 1) * T;
    return mod(T / 2 - S + T / 2, T) - T / 2;
  }

  /** Ride distance until the passenger in seat j can leave at the gate: <= 0 means it may leave now. */
  _toGate(j) {
    const sg = this._gateSigned(j);
    return sg >= -GATE_W ? sg : sg + this.L.ring.flowLen;
  }

  /** World position / facing of queue place k (0 = front) in arm `a`; k may be fractional while the queue shuffles forward. */
  _armXZ(a, k) {
    const { crowd, cs } = this.L;
    const kk = Math.max(0, k);
    const i0 = Math.floor(kk);
    const f = kk - i0;
    const p = slotOf(crowd, cs, a, i0, QW);
    const o = { x: p.x, z: p.z, yaw: heading(p.dx, p.dz) };
    if (f > 1e-3) {
      const b = slotOf(crowd, cs, a, i0 + 1, QW);
      o.x += (b.x - p.x) * f;
      o.z += (b.z - p.z) * f;
    }
    return o;
  }

  // ------------------------------------------------------------------ positions
  lotToWorld(lx, lz) {
    return { x: lx * LOT_K, z: this.L.lotCZ + lz * LOT_K };
  }
  parkScale(len) { return Math.min(1, (BAY_LEN - 0.25) / len); }
  /** Distance from the bay's centre back along its axis to a parked vehicle's centre (negative = towards the nose). */
  _parkOff(len) { return BAY_LEN / 2 - 0.2 - (len * this.parkScale(len)) / 2; }
  busLotPose(i) {
    const b = this.level.buses[i];
    const cx = b.x - (b.dx * (b.len - 1)) / 2 - (this.L.w - 1) / 2;
    const cy = b.y - (b.dy * (b.len - 1)) / 2 - (this.L.h - 1) / 2;
    const p = this.lotToWorld(cx, cy);
    const wdx = b.dx;
    const wdz = b.dy;
    return { x: p.x, z: p.z, rot: heading(wdx, wdz), wdx, wdz, lx: cx, lz: cy };
  }
  busCenter(i) { return this.buses[i].obj.group.position; }
  bayWorld(bay, len) {
    const o = this._parkOff(len);
    return v3(this.L.bayX[bay] + AXX * o, 0, NOSE_Z + BAY_LEN / 2 + AXZ * o);
  }
  /** World point just below the bay's open end (where the remaining-seats badge sits). */
  bayBadge(bay) {
    const o = BAY_LEN / 2 + 0.5;
    return v3(this.L.bayX[bay] - AXX * o, 0.05, NOSE_Z + BAY_LEN / 2 - AXZ * o);
  }
  /** Centre of the bay's nose end (where passengers step in). */
  bayNose(bay) {
    return v3(this.L.bayX[bay] + AXX * (BAY_LEN / 2 - 0.2), 0, NOSE_Z + BAY_LEN / 2 + AXZ * (BAY_LEN / 2 - 0.2));
  }

  /** Look of one bay: locked VIP = gold, locked "+" slot = green plus, open = white outline, taken = amber. */
  _bayLook(k, state) {
    const mat = this.bayFrames[k];
    mat.opacity = 1;
    if (!bayOpen(state, k)) {
      if (k === VIP_BAY) { mat.map = bayTexture('vip'); mat.color.setHex(COLORS_UI.vip); } else { mat.map = bayTexture('plus'); mat.color.setHex(0x5fe07a); mat.opacity = 0.85; }
    } else {
      mat.map = bayTexture(k === VIP_BAY ? 'vip' : 'bay');
      mat.color.setHex(state.bayBus[k] >= 0 ? COLORS_UI.taken : COLORS_UI.free);
    }
    mat.needsUpdate = true;
  }

  /** A locked bay (VIP or "+") was opened. */
  openBay(bay, animate) {
    const mat = this.bayFrames[bay];
    mat.map = bayTexture(bay === VIP_BAY ? 'vip' : 'bay');
    mat.color.setHex(COLORS_UI.free);
    mat.opacity = 1;
    mat.needsUpdate = true;
    if (!animate) return Promise.resolve();
    const m = this.bayMeshes[bay];
    return this.anim.tween({ dur: 450, ease: 'out', update: (t) => { const k = 1 + Math.sin(t * PI) * 0.18; m.scale.set(k, 1, k); } }).then(() => m.scale.set(1, 1, 1));
  }

  setVip(unlocked, animate) { return unlocked ? this.openBay(VIP_BAY, animate) : Promise.resolve(); }

  /** Which bay is under this screen point (design coordinates)? -1 if none. */
  /** Hold a finger on the parking lot -> the circle spins fast; let go -> it eases back. */
  setSpinFast(on) { this.spinFast = !!on; }

  /** Is this screen point on the parking lot (the grid where the vehicles wait, empty cells included)? */
  pickLot(x, y) {
    if (!this.ok || !this.lg) return false;
    const R = this.rect;
    this.raycaster.setFromCamera({ x: ((R.left + (x / GAME_W) * R.width) / R.ww) * 2 - 1, y: -(((R.top + (y / this.designH) * R.height) / R.wh) * 2 - 1) }, this.camera);
    this.lg.updateMatrixWorld(true);
    const ray = this.raycaster.ray;
    const o = this.lg.worldToLocal(ray.origin.clone());
    const d = this.lg.worldToLocal(ray.origin.clone().add(ray.direction)).sub(o);
    if (Math.abs(d.y) < 1e-6) return false;
    const t = -o.y / d.y;
    if (t <= 0) return false;
    const px = o.x + d.x * t; const pz = o.z + d.z * t;
    const { w, h, lotCZ } = this.L;
    const m = 0.5; // a little margin around the grid
    return Math.abs(px) <= (w * LOT_K) / 2 + m && Math.abs(pz - lotCZ) <= (h * LOT_K) / 2 + m;
  }

  pickBay(x, y) {
    if (!this.ok) return -1;
    const px = -AXZ; const pz = AXX; // sideways unit vector of a bay
    for (let k = 0; k < TOTAL_BAYS; k++) {
      const cx = this.L.bayX[k]; const cz = NOSE_Z + BAY_LEN / 2;
      const quad = [[-0.62, -BAY_LEN / 2], [0.62, -BAY_LEN / 2], [0.62, BAY_LEN / 2], [-0.62, BAY_LEN / 2]].map(([sx, sa]) => this.project(cx + px * sx + AXX * -sa, 0, cz + pz * sx + AXZ * -sa));
      let inside = false;
      for (let i = 0, j = 3; i < 4; j = i++) {
        const a = quad[i]; const b = quad[j];
        if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
      }
      if (inside) return k;
    }
    return -1;
  }

  // ------------------------------------------------------------------ state sync (start, undo, revive)
  sync(state) {
    if (!this.ok) return;
    this.anim.clear();
    this._clearHint();
    const lvl = this.level;
    this.hitList = [];
    lvl.buses.forEach((b, i) => {
      const e = this.buses[i];
      const g = e.obj.group;
      e.obj.glow(0, 0);
      e.obj.setColor(state.col[i]);
      e.obj.setRevealed(isRevealed(lvl, state, i));
      g.scale.setScalar(LOT_K);
      g.userData.ps = LOT_K;
      g.visible = true;
      const bay = state.bayBus.indexOf(i);
      if (bay >= 0) {
        const p = this.bayWorld(bay, b.len);
        g.position.set(p.x, 0, p.z);
        g.rotation.y = PI / 2 + TILT;
        g.scale.setScalar(this.parkScale(b.len));
        g.userData.ps = this.parkScale(b.len);
        e.where = 'bay'; e.bay = bay;
        e.obj.setRevealed(true);
      } else if (state.removed & (1 << i)) {
        g.visible = false; e.where = 'gone'; e.bay = -1;
      } else {
        const p = this.busLotPose(i);
        g.position.set(p.x, 0, p.z);
        g.rotation.y = p.rot;
        e.bay = -1;
        if (isSpawned(lvl, state, i)) { e.where = 'lot'; this.hitList.push(e.obj.hit); } else { e.where = 'garage'; g.visible = false; }
      }
    });
    this.bayFrames.forEach((m, k) => this._bayLook(k, state));
    this.vipCover.visible = !state.vip;
    this.resetQueue(remainingQueue(state), 0, false, state.ring);
  }

  /** (Re)builds the crowd from `queue` starting at passenger `qp`: the circle is filled first, then the left arm, then the right arm. */
  resetQueue(queue, qp, pop = false, ringCap = RING_SEATS) {
    this._hideAll();
    this.ringCap = Math.min(ringCap, this.L.ring.seats.length); // passengers standing on the circle at most
    this.q = queue;
    this.qNext = qp;
    this.spawnIdx = qp;
    this.gone = new Set(); // hidden-pool passengers that already left (they must not be spawned again)
    const { ring } = this.L;
    if (this.flow == null) this.flow = 0;
    this.vFlow = IDLE_V;
    this.holdUntil = 0;
    for (let j = 0; j < this.slots.length && j < this.ringCap && this.spawnIdx < queue.length; j++) {
      const rec = this._spawn(this.spawnIdx, pop);
      if (!rec) break;
      this.spawnIdx++;
      rec.j = j;
      this.slots[j] = rec;
      this.ringList.push(rec);
    }
    this.arms.forEach((_, a) => this._fillArm(a, pop));
  }

  /** Arm passengers come from the pool in queue order; only the last arm is refilled once play has started. */
  _fillArm(a, pop) {
    const arm = this.arms[a];
    const cap = this.L.ring.armRows[a] * QW;
    for (;;) {
      while (this.spawnIdx < this.q.length && this.gone.has(this.spawnIdx)) this.spawnIdx++;
      if (arm.list.length >= cap || this.spawnIdx >= this.q.length) break;
      const rec = this._spawn(this.spawnIdx, pop);
      if (!rec) break;
      this.spawnIdx++;
      rec.a = a;
      rec.d = arm.list.length;
      arm.list.push(rec);
    }
    arm.list.forEach((r, i) => { r.target = i; });
  }

  _spawn(idx, pop) {
    const slot = this.free.pop();
    if (slot === undefined) return null;
    const color = this.q[idx];
    const rec = { idx, slot, color, d: 0, target: 0, j: -1, a: -1, claimed: false, merging: false, seed: idx * 7, s: pop ? 0.01 : 1, born: pop ? this.t : -9, phase: idx };
    this._paint(slot, color);
    return rec;
  }

  // ------------------------------------------------------------------ interaction
  pick(x, y) {
    if (!this.ok || !this.hitList.length) return -1;
    const R = this.rect;
    this.raycaster.setFromCamera({ x: ((R.left + (x / GAME_W) * R.width) / R.ww) * 2 - 1, y: -(((R.top + (y / this.designH) * R.height) / R.wh) * 2 - 1) }, this.camera);
    this.lg.updateMatrixWorld(true);
    const hits = this.raycaster.intersectObjects(this.hitList, false);
    return hits.length ? hits[0].object.userData.index : -1;
  }

  // ------------------------------------------------------------------ animation
  _follow(group, pts, speed, ease = 'sine', scaleTo = null) {
    const s0 = group.scale.x;
    const lens = [0];
    for (let i = 1; i < pts.length; i++) lens.push(lens[i - 1] + pts[i].distanceTo(pts[i - 1]));
    const total = lens[lens.length - 1] || 1;
    let seg = 1;
    return this.anim.tween({
      dur: (total / speed) * 1000, ease,
      update: (e) => {
        if (scaleTo != null) group.scale.setScalar(s0 + (scaleTo - s0) * e);
        const s = e * total;
        while (seg < pts.length - 1 && lens[seg] < s) seg++;
        while (seg > 1 && lens[seg - 1] > s) seg--;
        const a = pts[seg - 1];
        const b = pts[seg];
        const span = lens[seg] - lens[seg - 1] || 1;
        const t = Math.min(1, Math.max(0, (s - lens[seg - 1]) / span));
        group.position.set(a.x + (b.x - a.x) * t, 0, a.z + (b.z - a.z) * t);
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        if (dx * dx + dz * dz > 1e-8) group.rotation.y = heading(dx, dz);
      },
    });
  }

  _routeToBay(i, bay) {
    const { Rr, w, h } = this.L;
    const b = this.level.buses[i];
    const pose = this.busLotPose(i);
    const g = this.buses[i].obj.group.position;
    // distance along the roof arrow until the vehicle has left the lot (works for the 45-degree diagonals too)
    const tx = b.dx > 0 ? w / 2 + 1.3 - pose.lx : b.dx < 0 ? pose.lx + w / 2 + 1.3 : Infinity;
    const tz = b.dy > 0 ? h / 2 + 1.3 - pose.lz : b.dy < 0 ? pose.lz + h / 2 + 1.3 : Infinity;
    const t = Math.min(tx, tz);
    const E = this.lotToWorld(pose.lx + b.dx * t, pose.lz + b.dy * t);
    const pts = [v3(g.x, 0, g.z)];
    if (b.dy < 0) {
      pts.push(v3(E.x, 0, ROAD_Z)); // straight north onto the road in front of the bays
    } else {
      const side = b.dx !== 0 ? b.dx : (E.x >= 0 ? 1 : -1);
      const rx = side * Math.max(Rr, Math.abs(E.x));
      pts.push(v3(E.x, 0, E.z), v3(rx, 0, E.z), v3(rx, 0, ROAD_Z));
    }
    const park = this.bayWorld(bay, b.len);
    const kk = (ROAD_Z - park.z) / Math.cos(TILT); // back along the bay axis down to the road
    pts.push(v3(park.x + Math.sin(TILT) * kk, 0, ROAD_Z), park);
    return smoothPath(pts);
  }

  /** Vehicle leaves its grid cell, drives out along its arrow and parks nose-first in `bay`. */
  async driveToBay(i, bay) {
    const e = this.buses[i];
    e.where = 'bay'; e.bay = bay;
    e.obj.setRevealed(true);
    this.hitList = this.hitList.filter((h) => h !== e.obj.hit);
    this.bayFrames[bay].color.setHex(COLORS_UI.taken);
    this._clearHint();
    const pts = this._routeToBay(i, bay);
    const ps = this.parkScale(this.level.buses[i].len);
    const ok = await this._follow(e.obj.group, pts, 12, 'out', ps); // fast from the first frame (no slow ease-in): the tapped vehicle leaves at once
    if (ok) { e.obj.group.rotation.y = PI / 2 + TILT; e.obj.group.userData.ps = ps; }
    return ok;
  }

  async departBus(i, bay) {
    const e = this.buses[i];
    const { Rr } = this.L;
    const start = e.obj.group.position;
    const kk = (start.z - DEP_Z) / Math.cos(TILT); // straight out of the nose along the bay axis
    const pts = smoothPath([v3(start.x, 0, start.z), v3(start.x + AXX * kk, 0, DEP_Z), v3(Rr + 5, 0, DEP_Z)], 0.8);
    this.bayFrames[bay].color.setHex(COLORS_UI.free);
    e.where = 'gone';
    const ok = await this._follow(e.obj.group, pts, 9, 'in');
    if (ok) e.obj.group.visible = false;
    return ok;
  }

  /** A garage pushes its next vehicle out into the freed cells. */
  async emerge(i) {
    const e = this.buses[i];
    const b = this.level.buses[i];
    const pose = this.busLotPose(i);
    const g = e.obj.group;
    const sx = pose.x - pose.wdx * b.len * LOT_K;
    const sz = pose.z - pose.wdz * b.len * LOT_K;
    g.position.set(sx, 0, sz);
    g.rotation.y = pose.rot;
    g.visible = true;
    e.where = 'lot';
    const ok = await this.anim.tween({ dur: 550, ease: 'out', update: (t) => g.position.set(sx + (pose.x - sx) * t, 0, sz + (pose.z - sz) * t) });
    if (ok) this.hitList.push(e.obj.hit);
    return ok;
  }

  /**
   * Calls a passenger of the next colour to a vehicle. The circle speeds up until that passenger reaches the gate; then it runs
   * out and jumps in. If the colour is still waiting in an arm the call waits until it has stepped onto the circle.
   * Resolves true once the passenger is inside.
   */
  boardOne(busIdx, bay, seat = 0, ready = null, colour = null) {
    const color = colour ?? this.q[this.qNext++]; // free boarding: the vehicle names the colour it wants
    if (!color) { this._squash(this.buses[busIdx].obj.group); return Promise.resolve(true); }
    return new Promise((res) => { this.claims.push({ rec: null, color, busIdx, bay, seat, res, ready }); this._assign(); });
  }

  /** Gives every waiting call the passenger it is meant for: the front-most of its colour, who is standing on the circle. He rides the
   *  circle to the open way and leaves there. Arms never send anybody out; if he is still stepping onto the circle the call waits. */
  _assign() {
    for (const c of this.claims) {
      if (c.rec) continue;
      let best = null;
      for (const r of this.ringList) {
        if (r.claimed || r.color !== c.color) continue;
        if (!best || r.idx < best.idx) best = r;
      }
      if (!best) {
        // still in an arm: wait. (Nobody of that colour anywhere = nothing to wait for.)
        const there = this.arms.some((a) => a.list.some((r) => r.color === c.color)) || this._nextHidden(c.color) >= 0;
        if (!there) c.nobody = true;
        continue;
      }
      if (best.merging) continue; // stepping onto the circle right now
      best.claimed = true;
      c.rec = best; // he rides the circle to the open way (the gate) and only runs out from there, see update()
    }
    const none = this.claims.filter((c) => c.nobody && !c.rec);
    if (none.length) { this.claims = this.claims.filter((c) => !none.includes(c)); none.forEach((c) => c.res(true)); }
  }

  /** Index of the next passenger in the hidden pool (not on screen yet) with this colour, or -1. */
  _nextHidden(color) {
    for (let k = this.spawnIdx; k < this.q.length; k++) if (this.q[k] === color) return k;
    return -1;
  }

  /** Arm passengers step onto the circle as empty seats pass their entry (left arm first, then the right one). */
  _feedCircle() {
    const { ring } = this.L;
    const a = this.arms[0].list.length ? 0 : this.arms[1].list.length ? 1 : -1;
    if (a < 0) return;
    const arm = this.arms[a];
    const T1 = ring.flowLen;
    const ahead = this.vFlow * MERGE_T;
    for (let i = 0; i < ring.rows && arm.list.length; i++) {
      const empty = [];
      for (let t = 0; t < 4; t++) if (!this.slots[i * 4 + t]) empty.push(i * 4 + t);
      if (!empty.length) continue;
      // a row of the circle passes the arm's entry: the next passengers of the arm (they stand four side by side) step onto its empty
      // seats all together, so the rows of four stay whole
      const S = mod(0.44 + this.flow / T1 - i / ring.rows, 1) * T1;
      const dist = mod(ring.entries[a][1] - S, T1);
      if (dist < ahead || dist > ahead + ring.tp[1] * 0.9) continue;
      const n = Math.min(empty.length, arm.list.length, this.ringCap - this.ringList.length);
      if (n <= 0) return; // the circle already holds as many passengers as this level allows
      const balls = arm.list.slice(0, n);
      if (balls.some((b) => b.s < 1)) return; // still popping in
      for (const ball of balls) {
        const bt = Math.round(ball.d) % QW;
        const col = Math.floor(Math.round(ball.d) / QW) % 2 ? QW - 1 - bt : bt;
        let bk = 0; let bd = Infinity;
        empty.forEach((j, k) => { const d = Math.abs(ring.seats[j].t - col); if (d < bd) { bd = d; bk = k; } });
        const j = empty.splice(bk, 1)[0];
        ball.from = this._armXZ(a, ball.d);
        ball.merging = true;
        ball.j = j;
        ball.mt = 0;
        this.slots[j] = ball;
        this.ringList.push(ball);
        this.merging.push(ball);
      }
      arm.list.splice(0, n);
      arm.list.forEach((r, k) => { r.target = k; });
    }
  }

  /** A called passenger has reached the gate: leave the conveyor, run out through the exit gap and straight to the vehicle's door. */
  _startRun(c, start = null) {
    const { rec, busIdx, bay, seat } = c;
    let from;
    if (start) {
      from = { x: start.x, z: start.z }; // a passenger from an arm / the pool walks straight out
    } else {
      const i = this.ringList.indexOf(rec);
      if (i >= 0) this.ringList.splice(i, 1);
      const p = this._seatPose(rec.j);
      from = { x: p.x, z: p.z };
      this.slots[rec.j] = null;
    }
    const e = this.buses[busIdx];
    const nose = this.bayNose(bay);
    const side = ((seat % 4) - 1.5) * 0.2; // a row of four steps in side by side
    const door = v3(nose.x + AXX * 0.45 - AXZ * side, PAX_Y, nose.z + AXZ * 0.45 + AXX * side);
    const pts = [v3(from.x, 0, from.z), v3(0, 0, ROAD_TOP + 0.15), v3(door.x, 0, door.z)];
    const l1 = pts[0].distanceTo(pts[1]);
    const l2 = pts[1].distanceTo(pts[2]);
    const run = ((l1 + l2) / 10) * 1000;
    const hop = 220;
    let phase = rec.phase;
    // the passenger runs to the vehicle's door at once (even while the vehicle is still driving into its bay), then hops in as soon as it is parked
    this.anim.tween({
      dur: run, ease: 'linear',
      update: (pr) => {
        const sd = pr * (l1 + l2);
        const a = sd < l1 ? pts[0] : pts[1];
        const b = sd < l1 ? pts[1] : pts[2];
        const u = sd < l1 ? sd / l1 : (sd - l1) / l2;
        phase += 0.9;
        this._pose(rec.slot, a.x + (b.x - a.x) * u, PAX_Y + Math.abs(Math.sin(phase)) * 0.08, a.z + (b.z - a.z) * u, heading(b.x - a.x, b.z - a.z), phase, 1.4, 1);
      },
    }).then((ok) => (ok ? Promise.resolve(c.ready || true) : false)).then((ok) => {
      if (!ok) return false;
      return this.anim.tween({
        dur: hop, ease: 'linear',
        update: (u) => this._pose(rec.slot, door.x + (nose.x - AXX * 0.1 - door.x) * u, PAX_Y + Math.sin(u * PI) * 0.55 + u * 0.3, door.z + (nose.z - AXZ * 0.1 - door.z) * u, heading(AXX, AXZ), 0, 0, 1 - u * 0.85),
      });
    }).then((ok) => {
      this._release(rec.slot);
      if (ok) this._squash(e.obj.group); // little bounce runs on its own: the vehicle may leave the same instant
      c.res(!!ok);
    });
  }

  _squash(group) {
    return this.anim.tween({
      dur: 160, ease: 'sine',
      update: (t) => { const k = Math.sin(t * PI); const b = group.userData.ps || 1; group.scale.set(b * (1 + k * 0.04), b * (1 - k * 0.06), b * (1 + k * 0.04)); },
    }).then(() => { const b = group.userData.ps || 1; group.scale.set(b, b, b); });
  }

  bump(i) {
    const e = this.buses[i];
    const g = e.obj.group;
    const base = g.position.clone();
    const pose = this.busLotPose(i);
    e.obj.glow(0xff2a2a, 0.5);
    return this.anim.tween({
      dur: 420, ease: 'linear',
      update: (t) => {
        const k = Math.sin(t * PI * 5) * 0.1 * (1 - t);
        g.position.set(base.x + pose.wdx * k, 0, base.z + pose.wdz * k);
        e.obj.glow(0xff2a2a, 0.5 * (1 - t));
      },
    }).then(() => { g.position.copy(base); e.obj.glow(0, 0); });
  }

  flashBlockers(list) {
    list.forEach((i) => {
      const o = this.buses[i].obj;
      this.anim.tween({ dur: 700, ease: 'linear', update: (t) => o.glow(0xffa000, 0.65 * (1 - t)) }).then(() => o.glow(0, 0));
    });
  }

  flashBays(state) {
    this.bayFrames.forEach((m, k) => {
      if (state && !bayOpen(state, k)) return;
      this.anim.tween({ dur: 500, ease: 'linear', update: (t) => m.color.setHex(Math.floor(t * 6) % 2 ? 0xffffff : 0xff4b4b) }).then(() => m.color.setHex(COLORS_UI.taken));
    });
  }

  /** Mystery vehicle shows its true colour. */
  async reveal(i) {
    const o = this.buses[i].obj;
    if (o.revealed) return true;
    o.revealed = true;
    o.decal.visible = false;
    const g = o.group;
    return this.anim.tween({
      dur: 380, ease: 'out',
      update: (t) => { o.blendTo(o.color, t); const k = (g.userData.ps || 1) * (1 + Math.sin(t * PI) * 0.1); g.scale.set(k, k, k); },
    }).then(() => { g.scale.setScalar(g.userData.ps || 1); o.setLook(o.color); return true; });
  }

  /** Shuffle Vehicle Colors: every changed vehicle blends to its new colour. */
  recolor(col, state) {
    const jobs = [];
    this.buses.forEach((e, i) => {
      if (e.where === 'gone' || e.obj.color === col[i]) return;
      const o = e.obj;
      o.color = col[i];
      if (!o.revealed) return;
      const g = o.group;
      jobs.push(this.anim.tween({
        dur: 520, ease: 'out',
        update: (t) => { o.blendTo(col[i], t); const k = (g.userData.ps || 1) * (1 + Math.sin(t * PI) * 0.12); g.scale.set(k, k, k); },
      }).then(() => { g.scale.setScalar(g.userData.ps || 1); o.setLook(col[i]); }));
    });
    return Promise.all(jobs);
  }

  /** VIP bay unlocked. */
  // ------------------------------------------------------------------ hint arrow
  setHint(i) {
    this._clearHint();
    if (i == null || i < 0 || !this.ok) return;
    const arrow = new THREE.Mesh(
      sharedGeo('hintcone', () => new THREE.ConeGeometry(0.26, 0.55, 12).rotateX(PI)),
      new THREE.MeshBasicMaterial({ color: 0xffd31a }),
    );
    this.lg.add(arrow);
    this.hint = { i, arrow };
  }

  _clearHint() {
    if (!this.hint) return;
    this.lg?.remove(this.hint.arrow);
    this.buses[this.hint.i]?.obj.glow(0, 0);
    this.hint = null;
  }

  // ------------------------------------------------------------------ frame
  update(dtSec) {
    if (!this.ok || !this.visible || !this.level) return;
    const dt = Math.min(dtSec, 0.05);
    this.t += dt;
    this.anim.update(dt * 1000);
    if (this.hint) {
      const e = this.buses[this.hint.i];
      const c = e.obj.group.position;
      this.hint.arrow.position.set(c.x, 1.9 + Math.sin(this.t * 6) * 0.14, c.z);
      this.hint.arrow.rotation.y = this.t * 2;
      e.obj.glow(0xffd31a, 0.28 + 0.22 * Math.sin(this.t * 6));
    }
    // the circle: everybody rides clockwise; it speeds up while a called passenger is on its way to the gate
    const ring = this.L.ring;
    this._assign();
    let want = IDLE_V;
    const placed = this.claims.filter((c) => c.rec);
    if (this.claims.length) {
      want = this.claims.length > placed.length ? Math.max(IDLE_V, 5) : IDLE_V;
      if (placed.length) {
        const near = Math.min(...placed.map((c) => this._toGate(c.rec.j)));
        want = Math.min(BOOST_V, Math.max(CRAWL_V, near * 5, want > IDLE_V ? want : 0));
      }
      this.holdUntil = this.t + 0.3;
    } else if (this.t < this.holdUntil) want = CRAWL_V;
    if (this.spinFast) want = Math.max(want, HOLD_V);
    this.vFlow += (want - this.vFlow) * Math.min(1, dt * (want > this.vFlow ? 6 : 9));
    const adv = this.vFlow * dt;
    const arrived = placed.filter((c) => !c.rec.merging && this._toGate(c.rec.j) <= adv + 1e-4);
    this.flow += adv;
    if (arrived.length) {
      this.claims = this.claims.filter((c) => !arrived.includes(c));
      arrived.forEach((c) => this._startRun(c));
    }
    const walk = 6 + this.vFlow * 1.1;
    this.ringList.forEach((r) => {
      if (r.s < 1) r.s = Math.min(1, (this.t - r.born) / 0.3);
      r.phase += dt * walk;
      const p = this._seatPose(r.j);
      let x = p.x; let z = p.z; let yaw = heading(p.dx, p.dz);
      if (r.merging) {
        r.mt = Math.min(1, r.mt + dt / MERGE_T);
        const e = r.mt * r.mt * (3 - 2 * r.mt);
        x = r.from.x + (p.x - r.from.x) * e;
        z = r.from.z + (p.z - r.from.z) * e;
        yaw = heading(p.x - r.from.x, p.z - r.from.z) * (1 - e) + yaw * e;
        if (r.mt >= 1) { r.merging = false; this.merging = this.merging.filter((m) => m !== r); }
      }
      this._pose(r.slot, x, PAX_Y + Math.abs(Math.sin(r.phase)) * 0.035, z, yaw, r.phase, 0.7, Math.max(0.0001, r.s));
    });
    // the arms: the queue shuffles forward as the front passenger leaves
    const k = Math.min(1, dt * 9);
    this.arms.forEach((arm, a) => {
      arm.list.forEach((r) => {
        if (r.target !== r.d) r.d += (r.target - r.d) * k;
        if (Math.abs(r.target - r.d) < 1e-3) r.d = r.target;
        if (r.s < 1) r.s = Math.min(1, (this.t - r.born) / 0.3);
        const moving = Math.abs(r.target - r.d) > 0.02;
        if (moving) r.phase += dt * 16;
        const p = this._armXZ(a, r.d);
        const bob = Math.abs(Math.sin(this.t * 2.4 + r.seed)) * 0.015;
        this._pose(r.slot, p.x, PAX_Y + bob, p.z, p.yaw, r.phase, moving ? 1.2 : 0, Math.max(0.0001, r.s));
      });
    });
    this._feedCircle();
    if (this.spawnIdx < this.q.length && this.arms[1].list.length < ring.armRows[1] * QW) this._fillArm(1, true); // the pool refills the last arm
    if (this.pawnDirty) {
      Object.values(this.parts).forEach((m) => { m.instanceMatrix.needsUpdate = true; });
      this.pawnDirty = false;
    }
    this.renderer.render(this.scene, this.camera);
  }
}

let stage = null;
export function getStage(game) {
  if (!stage) stage = new TerminalStage(game);
  return stage;
}
