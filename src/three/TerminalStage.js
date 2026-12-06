// The 3D bus terminal (Three.js): station platform with a winding passenger queue at the top, 4 active bays + 1 VIP bay
// in the middle, and the jammed parking grid (drawn as a diamond) at the bottom. Glossy toy vehicles, stickman
// passengers, soft shadows. The stage knows NOTHING about the rules: GameScene feeds it events from PuzzleValidator.
import * as THREE from 'three';
import { Anim } from './Anim.js';
import {
  buildVehicle, buildGarage, pawnGeometries, disposeTree, lambert, sharedGeo,
} from './Models.js';
import { COLORS, GAME_W, GAME_H } from '../config.js';
import { isSpawned, isRevealed, bayOpen, TOTAL_BAYS, VIP_BAY } from '../systems/PuzzleValidator.js';

// ---- tunable look & feel -------------------------------------------------------------------
export const LIGHT = {
  hemiSky: 0xf2f8ff, hemiGround: 0xa9c58f, hemi: 0.7, // ambient fill
  sun: 0xfff6e2, sunI: 0.62, sunPos: [-6, 16, 7], // key light (casts the soft shadows)
  shadowSize: 1024, // 1024 is kind to phones; 2048 is picked automatically on strong desktops
};
export const CAMERA = { fov: 36, pitchDeg: 58, marginTop: 124, marginBottom: 108, usable: { side: 0.97 } }; // margins in design pixels (HUD above, button dock below)
export const COLORS_UI = { free: 0xffffff, taken: 0xffb02e, vip: 0xffd23f };
const PI = Math.PI;

// ---- layout constants (world units; 1 grid cell = 1 unit) -----------------------------------
const NOSE_Z = -3.9; // north end of the bays
const BAY_LEN = 2.4;
const BAY_W = 1.05;
const BAY_STEP = 1.45; // centre-to-centre distance of neighbouring bays
const TILT = (18 * PI) / 180; // every bay leans 18 degrees (top end to the left)
const AXX = -Math.sin(TILT); // unit vector along a bay, pointing at its nose
const AXZ = -Math.cos(TILT);
const ROAD_Z = -0.7; // road in front of the bays
const DEP_Z = -4.3; // departure lane in front of the queue
const Q_BOT = -4.85; // z of the queue exit (bottom of the crowd loop)
const QW = 4; // passengers side by side in the crowd lane (a row of four boards together)
const LANE_W = 2.2; // width of the crowd lane = four tracks of passengers
const ALONG = 0.55; // spacing between rows along the lane
const PS = 0.86; // passenger scale
const ISL_X = 2.26; // the small island inside the ring
const ISL_Z = 0.57;
const ARM_LEN = 3.2; // the arms rise this far above the ring centre line
const BAND_A = 24; // the band over the top of the ring covers this many degrees to each side of the top
const RING_DROP = 4.4; // ring centre sits this far north of the exit line Q_BOT
const PAX_Y = 0.04;
const POOL_EXTRA = 12;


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
  { name: 'park', sky: 0xc9ecff, top: 0x7ccd52, low: 0xdde1ee, grid: 0xcdd2e3, bush: 0x3ea34a, path: 0xf1e2b6, shelter: false },
  { name: 'city', sky: 0xcfd8ee, top: 0x74c653, low: 0xdde1ee, grid: 0xcdd2e3, bush: 0x4aa35a, path: 0xc2c8dc, shelter: true },
  { name: 'meadow', sky: 0xd8f3ff, top: 0x9bd95a, low: 0xe2e5ef, grid: 0xcdd2e3, bush: 0x2f9a56, path: 0xf3dfa8, shelter: false },
  { name: 'autumn', sky: 0xffefd2, top: 0x86c94f, low: 0xe9e1d2, grid: 0xd6cdb9, bush: 0xc8641e, path: 0xf1dcae, shelter: false },
  { name: 'snow', sky: 0xe3f1ff, top: 0x7fd05b, low: 0xe3ecf6, grid: 0xcad7e6, bush: 0x4a9a74, path: 0xffffff, shelter: true },
];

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
  c.width = 128; c.height = 292;
  const g = c.getContext('2d');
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
    this.qrec = new Map();
    this.q = [];
    this.qNext = 0;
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
      // spare vertical room goes mostly to the bottom: the crowd starts right under the HUD like the reference
      const total = Math.max(0, (u.top - b.maxY) + (b.minY - u.bottom));
      const wanted = u.top - 0.3 * total - (b.maxY - b.minY) / 2;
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
    this.qrec = new Map();
    this.hitList = [];
    this.garages = [];
  }

  load(level) {
    if (!this.ok) return;
    this._clearLevel();
    this.level = level;
    const { w, h } = level;
    const lotCZ = ROAD_Z + 0.9 + h / 2;
    const Rr0 = Math.max(w / 2 + 1.5, 6.1);
    // the crowd (ring, lanes, pawns) is scaled with the screen width so the ring fills about 3/4 of it, like the reference
    const cs = Math.min(1.7, Math.max(1.2, (0.72 * (Rr0 + 0.4)) / (0.87 * (ISL_X + LANE_W + 0.3))));
    const Rr = Math.max(Rr0, (ISL_X + LANE_W) * cs + 0.6);
    const LW = LANE_W * cs; const IX = ISL_X * cs; const IZ = ISL_Z * cs;
    const theme = THEMES[(level.id * 5 + Math.floor(level.id / 4)) % THEMES.length];
    // Crowd: an oval RING, exactly 4 passengers wide (4 tracks = concentric ellipses round a small island), with an ARM
    // rising straight up on each side. Lane 0/1 (left/right) start at the exit (bottom of the ring, next to the neck), run up
    // the side of the ring and carry on up the arm. Lane 2 is the band across the top of the ring between the two arms.
    // Row r of a lane stands at the same ring angle (or height) on all four tracks.
    const cz = Q_BOT - RING_DROP * cs;
    const armLen = ARM_LEN * cs;
    const lanes = [-1, 1].map((sgn) => {
      const trackPts = (q) => {
        const out = [];
        const rx = IX + q; const rz = IZ + q;
        for (let a = 174; a >= 90; a -= 2) {
          const t = (a * PI) / 180;
          out.push([sgn * rx * Math.sin(t), cz - rz * Math.cos(t)]);
        }
        for (let k = 1; k <= 12; k++) out.push([sgn * rx, cz - (k / 12) * armLen]);
        return out;
      };
      const tracks = [0, 1, 2, 3].map((k) => trackPts(((k + 0.5) / 4) * LW));
      const pts = trackPts(LW / 2);
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
      return { pts, cum, len: cum[cum.length - 1], tracks, sgn };
    });
    {
      const trackPts = (q) => {
        const out = [];
        const rx = IX + q; const rz = IZ + q;
        for (let a = -BAND_A; a <= BAND_A; a += 2) {
          const t = (a * PI) / 180;
          out.push([rx * Math.sin(t), cz - rz * Math.cos(t)]);
        }
        return out;
      };
      const tracks = [0, 1, 2, 3].map((k) => trackPts(((k + 0.5) / 4) * LW));
      const pts = trackPts(LW / 2);
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
      lanes.push({ pts, cum, len: cum[cum.length - 1], tracks, sgn: 0 });
    }
    const along = ALONG * cs;
    const visOf = lanes.map((ln) => Math.floor((ln.len - 0.6 * cs) / along) * QW);
    this.L = {
      w, h, lotCZ, Rr, zMax: lotCZ + h / 2 + 0.7, zMin: cz - 3.4 * cs, cz, cs, along,
      bayX: Array.from({ length: TOTAL_BAYS }, (_, i) => ((i === VIP_BAY ? 0 : i < VIP_BAY ? i + 1 : i) - 3.5) * BAY_STEP),
      lanes, visOf, theme,
    };
    const L = this.L;
    const lg = new THREE.Group();
    this.lg = lg;
    this.scene.add(lg);
    this.scene.background.setHex(theme.sky);
    this.ground.material.color.setHex(theme.top);

    // the world: themed ground behind, asphalt road band with the bays, pavement for the parking grid
    const roadTop = Q_BOT + 0.45;
    const roadBot = ROAD_Z + 0.5;
    this._box(lg, 80, 0.1, roadBot - roadTop, 0x454b5f, 0, -0.05, (roadTop + roadBot) / 2);
    this._box(lg, 80, 0.12, 0.12, 0xf1f3f8, 0, 0.0, roadTop, { receive: false }); // kerbs
    this._box(lg, 80, 0.12, 0.12, 0xf1f3f8, 0, 0.0, roadBot, { receive: false });
    this._box(lg, 80, 0.1, 40, theme.low, 0, -0.05, roadBot + 20);
    const lot = new THREE.Group();
    lot.position.set(0, 0, lotCZ);
    lg.add(lot);
    for (let i = 0; i <= w; i++) this._box(lot, 0.025, 0.02, h, theme.grid, i - w / 2, 0.01, 0, { receive: false });
    for (let j = 0; j <= h; j++) this._box(lot, w, 0.02, 0.025, theme.grid, 0, 0.01, j - h / 2, { receive: false });

    // white curbs: solid, thick rails (continuous ribbons, not dots): the island, the outer edge of the ring (open at the
    // neck) and the two walls of the neck
    const rails = [];
    const push = (pts, closed = false) => { if (pts.length > 1) rails.push({ pts, closed }); };
    const ell = (rx, rz, a0, a1, step) => { const o = []; for (let a = a0; a <= a1; a += step) { const t = (a * PI) / 180; o.push([rx * Math.sin(t), cz - rz * Math.cos(t)]); } return o; };
    const OX = IX + LW + 0.2; const OZ = IZ + LW + 0.2;
    push(ell(IX - 0.14, IZ - 0.14, 0, 360, 4), true);
    const neckA = (Math.asin(Math.min(1, (1.3 * cs) / OX)) * 180) / PI; // angle of the neck opening seen from the ring centre
    const topA = (Math.asin(Math.min(1, (IX - 0.14) / OX)) * 180) / PI; // where the top rail meets the inner wall of an arm
    [-1, 1].forEach((sg) => {
      // outer rail: ring bottom (open at the neck) -> side of the ring -> up the arm
      const o = ell(sg * OX, OZ, 180 - neckA, 90, -3).map(([x, z]) => [x, z]);
      o.push([sg * OX, cz - armLen]);
      push(o);
      // inner wall of the arm, from the island up to the arm top
      push([[sg * (IX - 0.14), cz], [sg * (IX - 0.14), cz - armLen]]);
    });
    push(ell(OX, OZ, -topA, topA, 3)); // rail over the top of the ring, between the arms
    push([[-1.25 * cs, cz + IZ + LW + 0.15], [-1.25 * cs, Q_BOT + 0.4]]);
    push([[1.25 * cs, cz + IZ + LW + 0.15], [1.25 * cs, Q_BOT + 0.4]]);
    const curbMat = lambert(0xf6f8fc);
    curbMat.side = THREE.DoubleSide;
    rails.forEach((r) => {
      const m = new THREE.Mesh(railGeometry(r.pts, r.closed, 0.36, 0.24), curbMat);
      m.receiveShadow = true;
      lg.add(m);
    });
    this._buildProps(lg, theme, Rr);
    // little white gate booth at the edge of the road
    this._box(lg, 1.0, 0.75, 0.7, 0xf4f6fb, 2.3, 0.37, ROAD_Z + 0.55, { shadow: true });
    this._box(lg, 1.12, 0.1, 0.82, 0x8a93a8, 2.3, 0.8, ROAD_Z + 0.55, { shadow: true });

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
    const cap = L.visOf.reduce((a, b) => a + b, 0) + POOL_EXTRA;
    const g = pawnGeometries();
    const mk = (geom, shadow) => {
      const m = new THREE.InstancedMesh(geom, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0.0 }), cap); // glossy pawns
      m.castShadow = shadow;
      m.frustumCulled = false;
      lg.add(m);
      return m;
    };
    this.parts = { body: mk(g.body, true), head: mk(g.head, true) };
    this.cap = cap;
    this.free = [];
    this._hideAll();
    this._fitCamera();
  }


  /** Benches and flowering bushes on the lawn round the crowd lanes. */
  _buildProps(lg, th, Rr) {
    const bush = (x, z, k, flowers) => {
      const m = new THREE.Mesh(sharedGeo('bush', () => new THREE.SphereGeometry(0.34, 12, 9)), lambert(th.bush));
      m.position.set(x, 0.18 * k, z);
      m.scale.set(k, 0.75 * k, k);
      m.castShadow = true;
      lg.add(m);
      if (flowers) {
        [[0.25, 0.3, 0xff7ac0], [-0.2, 0.35, 0xffffff], [0.05, 0.42, 0xffd23f]].forEach(([dx, dz, c]) => {
          const f = new THREE.Mesh(sharedGeo('flower', () => new THREE.SphereGeometry(0.06, 6, 5)), lambert(c));
          f.position.set(x + dx * k, 0.4 * k, z + dz * k * 0.5);
          lg.add(f);
        });
      }
    };
    for (const sgn of [-1, 1]) {
      const x = sgn * (Rr - 0.55);
      bush(x, Q_BOT - 0.7, 1.0, true);
      bush(x - sgn * 0.6, Q_BOT - 1.4, 0.7, false);
      if (Rr > 6.6) {
        this._box(lg, 0.8, 0.07, 0.26, 0x9b6a3c, x - sgn * 1.4, 0.3, Q_BOT - 0.9, { shadow: true });
        this._box(lg, 0.8, 0.24, 0.05, 0x9b6a3c, x - sgn * 1.4, 0.46, Q_BOT - 1.05);
      }
      // a round tree behind each lane
      const trunk = new THREE.Mesh(sharedGeo('trunk', () => new THREE.CylinderGeometry(0.12, 0.16, 0.7, 8)), lambert(0x8a5a32));
      trunk.position.set(sgn * (Rr + 0.6), 0.35, Q_BOT - 2.6);
      trunk.castShadow = true;
      lg.add(trunk);
      const crown = new THREE.Mesh(sharedGeo('crown', () => new THREE.SphereGeometry(0.62, 14, 10)), lambert(th.bush));
      crown.position.set(sgn * (Rr + 0.6), 1.05, Q_BOT - 2.6);
      crown.castShadow = true;
      lg.add(crown);
      // island between the lanes
      bush(sgn * 0.9, Q_BOT - 4.2, 0.8, sgn > 0);
    }
  }

  _colorOf(name) {
    if (!this.colorCache.has(name)) this.colorCache.set(name, new THREE.Color(COLORS[name].main));
    return this.colorCache.get(name);
  }

  _hideAll() {
    this.free = [];
    this.qrec = new Map();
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
    part(this.parts.body, 0.4);
    part(this.parts.head, 0.84);
    this.pawnDirty = true;
  }

  _paint(slot, colorName) {
    const c = this._colorOf(colorName);
    this.parts.body.setColorAt(slot, c);
    this.parts.head.setColorAt(slot, c);
    Object.values(this.parts).forEach((m) => { if (m.instanceColor) m.instanceColor.needsUpdate = true; });
  }

  _release(slot) {
    this._mM.makeScale(0.0001, 0.0001, 0.0001);
    this._mM.setPosition(0, -50, 0);
    Object.values(this.parts).forEach((m) => m.setMatrixAt(slot, this._mM));
    this.free.push(slot);
    this.pawnDirty = true;
  }

  /** World position of slot k (0 = front) of a lane: rows of four, one passenger per track, snake order so neighbours stay adjacent. */
  _slot(lane, k) {
    const row = Math.floor(k / QW);
    const c = k - row * QW;
    const track = row % 2 ? QW - 1 - c : c;
    const ln = this.L.lanes[lane];
    const d = Math.min(0.3 * this.L.cs + row * this.L.along, ln.len);
    const { cum } = ln;
    let lo = 1; let hi = cum.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < d) lo = mid + 1; else hi = mid; }
    const span = cum[lo] - cum[lo - 1] || 1;
    const f = Math.min(1, Math.max(0, (d - cum[lo - 1]) / span));
    const a = ln.tracks[track][lo - 1]; const b = ln.tracks[track][lo];
    const m0 = ln.pts[lo - 1]; const m1 = ln.pts[lo];
    return { x: a[0] + (b[0] - a[0]) * f, z: a[1] + (b[1] - a[1]) * f, yaw: heading(m0[0] - m1[0], m0[1] - m1[1]) };
  }

  slotXZ(lane, k) {
    const kk = Math.max(0, k);
    const i0 = Math.floor(kk);
    const f = kk - i0;
    const a = this._slot(lane, i0);
    if (f < 1e-3) return a;
    const b = this._slot(lane, i0 + 1);
    return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f, yaw: a.yaw };
  }

  // ------------------------------------------------------------------ positions
  lotToWorld(lx, lz) {
    return { x: lx, z: this.L.lotCZ + lz };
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
      g.scale.set(1, 1, 1);
      g.userData.ps = 1;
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
    this.resetQueue(state.queue, state.qp);
  }

  /** (Re)builds the visible crowd from `queue` starting at passenger `qp`. Colour runs alternate between the two lanes. */
  resetQueue(queue, qp, pop = false) {
    this._hideAll();
    this.q = queue;
    this.qNext = qp;
    const n = queue.length;
    this.laneOf = new Int8Array(n);
    this.rankOf = new Int32Array(n);
    this.laneList = this.L.lanes.map(() => []);
    let lane = 0;
    for (let i = 0; i < n; i++) {
      if (i > 0 && queue[i] !== queue[i - 1]) lane = (lane + 1) % this.L.lanes.length; // colour blocks take turns on the lanes
      this.laneOf[i] = lane;
      this.rankOf[i] = this.laneList[lane].length;
      this.laneList[lane].push(i);
    }
    this.laneHead = this.L.lanes.map(() => 0);
    for (let i = 0; i < qp; i++) this.laneHead[this.laneOf[i]]++;
    this.laneNext = [...this.laneHead];
    this.L.lanes.forEach((_, i) => this._topUp(i, pop));
  }

  _topUp(lane, pop) {
    const list = this.laneList[lane];
    while (this.laneNext[lane] < list.length && this.laneNext[lane] - this.laneHead[lane] < this.L.visOf[lane]) {
      this._spawn(list[this.laneNext[lane]], pop);
      this.laneNext[lane]++;
    }
  }

  _spawn(idx, pop) {
    if (idx >= this.q.length || this.qrec.has(idx)) return null;
    const slot = this.free.pop();
    if (slot === undefined) return null;
    const lane = this.laneOf[idx];
    const rel = this.rankOf[idx] - this.laneHead[lane];
    const rec = { idx, slot, lane, d: rel, target: rel, seed: idx * 7, s: pop ? 0.01 : 1, born: pop ? this.t : -9, phase: idx };
    this._paint(slot, this.q[idx]);
    this.qrec.set(idx, rec);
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
    const ok = await this._follow(e.obj.group, pts, 8, 'sine', ps);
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
    const sx = pose.x - pose.wdx * b.len;
    const sz = pose.z - pose.wdz * b.len;
    g.position.set(sx, 0, sz);
    g.rotation.y = pose.rot;
    g.visible = true;
    e.where = 'lot';
    const ok = await this.anim.tween({ dur: 550, ease: 'out', update: (t) => g.position.set(sx + (pose.x - sx) * t, 0, sz + (pose.z - sz) * t) });
    if (ok) this.hitList.push(e.obj.hit);
    return ok;
  }

  /** The front passenger runs to the vehicle's door, jumps in; resolves true when inside. */
  boardOne(busIdx, bay, seat = 0) {
    const idx = this.qNext++;
    const rec = this.qrec.get(idx);
    this.qrec.delete(idx);
    const lane = this.laneOf[idx];
    this.laneHead[lane]++;
    this.qrec.forEach((r) => { if (r.lane === lane) r.target = this.rankOf[r.idx] - this.laneHead[lane]; });
    this._topUp(lane, true);
    const e = this.buses[busIdx];
    if (!rec) { this._squash(e.obj.group); return Promise.resolve(true); }
    const from = this.slotXZ(lane, rec.d);
    const nose = this.bayNose(bay);
    const side = ((seat % 4) - 1.5) * 0.2; // a row of four steps in side by side
    const door = v3(nose.x + AXX * 0.45 - AXZ * side, PAX_Y, nose.z + AXZ * 0.45 + AXX * side);
    // run out through the exit gap, then straight to the vehicle's door
    const pts = [v3(from.x, 0, from.z), v3(0, 0, Q_BOT + 0.1), v3(door.x, 0, door.z)];
    const l1 = pts[0].distanceTo(pts[1]);
    const l2 = pts[1].distanceTo(pts[2]);
    const run = ((l1 + l2) / 7) * 1000;
    const hop = 220;
    let phase = rec.phase;
    return this.anim.tween({
      dur: run + hop, ease: 'linear',
      update: (p) => {
        const t = p * (run + hop);
        if (t < run) {
          const sd = (t / run) * (l1 + l2);
          const a = sd < l1 ? pts[0] : pts[1];
          const b = sd < l1 ? pts[1] : pts[2];
          const u = sd < l1 ? sd / l1 : (sd - l1) / l2;
          phase += 0.9;
          this._pose(rec.slot, a.x + (b.x - a.x) * u, PAX_Y + Math.abs(Math.sin(phase)) * 0.08, a.z + (b.z - a.z) * u, heading(b.x - a.x, b.z - a.z), phase, 1.4, 1);
        } else {
          const u = (t - run) / hop;
          this._pose(rec.slot, door.x + (nose.x - AXX * 0.1 - door.x) * u, PAX_Y + Math.sin(u * PI) * 0.55 + u * 0.3, door.z + (nose.z - AXZ * 0.1 - door.z) * u, heading(AXX, AXZ), 0, 0, 1 - u * 0.85);
        }
      },
    }).then((ok) => {
      this._release(rec.slot);
      if (ok) this._squash(e.obj.group); // little bounce runs on its own: the vehicle may leave the same instant
      return !!ok;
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
    // the queue: shuffle forward, idle bob, the front passenger hops
    const k = Math.min(1, dt * 9);
    this.qrec.forEach((r) => {
      const moving = Math.abs(r.target - r.d) > 0.02;
      if (r.target !== r.d) r.d += (r.target - r.d) * k;
      if (r.s < 1) r.s = Math.min(1, (this.t - r.born) / 0.3);
      const p = this.slotXZ(r.lane, r.d);
      const front = r.idx === this.qNext;
      if (moving) r.phase += dt * 16;
      const bob = front ? Math.abs(Math.sin(this.t * 5)) * 0.09 : Math.abs(Math.sin(this.t * 2.4 + r.seed)) * 0.015;
      const yaw = front ? heading(0, 1) : p.yaw;
      this._pose(r.slot, p.x, PAX_Y + bob, p.z, yaw, r.phase, moving ? 1.2 : 0, Math.max(0.01, r.s));
    });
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
