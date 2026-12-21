/**
 * phoenix.js — Phượng hoàng 3D chi tiết, dựng hoàn toàn bằng code (Three.js), có sẵn hành động.
 * Không cần file model (.glb/.fbx). Chỉ phụ thuộc: three (r152+). Chạy trên trình duyệt.
 *
 * Chi tiết:
 *  - Lông tơ mịn phủ thân/ngực/cổ/đầu/đùi (kỹ thuật "fur shells", có rung theo gió)
 *  - Túm lông tơ bông xù ở ngực, bụng, cổ, mép cánh, đùi, gốc đuôi
 *  - Lông vũ có cuống lông, sợi lông (barbs), khe tách, phần lông tơ ở gốc
 *  - Lông vảy xếp lớp phủ lưng, cổ, đầu
 *  - Cánh 3 lớp lông phủ + lông sơ cấp/thứ cấp + lông cánh con (alula)
 *  - Đuôi dài uốn lượn, chóp lông có "mắt" như lông công, 2 dải đuôi siêu dài
 *  - Mắt có con ngươi + viền, mỏ 2 hàm, chân có móng vuốt (tự co khi bay)
 *
 * Cách dùng:
 *   import * as THREE from 'three';
 *   import { Phoenix } from './phoenix.js';
 *
 *   const phoenix = new Phoenix({ scale: 1 });
 *   phoenix.addTo(scene);                        // thêm chim + hiệu ứng lửa vào scene
 *   phoenix.root.position.set(0, 2, 0);          // di chuyển / xoay bằng phoenix.root
 *   phoenix.setViewportHeight(renderer.domElement.height); // gọi lại khi resize
 *
 *   // trong vòng lặp render:
 *   phoenix.update(clock.getDelta());
 *
 *   phoenix.play('fly');               // hành động lặp:   idle | fly | glide | dive
 *   await phoenix.play('attack');      // hành động 1 lần: attack | rebirth (trả về Promise)
 *
 * Hướng: chim nhìn về trục +Z, nên phoenix.root.lookAt(target) sẽ quay đầu chim về target.
 * Đổi màu: new Phoenix({ colors: { base: 0x0a2a8a, mid: 0x1e90ff, tip: 0xbff6ff, body: 0x1a5fd0 } })
 * Giảm tải cho máy yếu: new Phoenix({ quality: 'low' })
 */
import * as THREE from 'three';

const DEFAULT_COLORS = {
  base: 0xa30d08,   // gốc lông (đỏ thẫm)
  mid: 0xff4f12,    // giữa lông (cam lửa)
  tip: 0xffd25a,    // chóp lông (vàng kim)
  body: 0xd2410e,   // thân + lông tơ
  eye: 0xfff1a8,    // tròng mắt phát sáng
  beak: 0xffb836,   // mỏ, chân
  claw: 0x2a1408,   // móng vuốt
  light: 0xff6a22,  // ánh sáng toả ra quanh chim
};

/** Thông số của từng hành động. Hành động lặp (loop) được nội suy mượt sang nhau. */
export const PHOENIX_ACTIONS = {
  idle:    { loop: true, flapSpeed: 4.5, flapAmp: 0.32, flapBase: 0.12, fold: 0.45, pitch: -0.12, bob: 0.12, tailAmp: 0.22, emit: 45,  glow: 1.0, legs: 0.25, curl: 0.15 },
  fly:     { loop: true, flapSpeed: 10,  flapAmp: 0.85, flapBase: 0.08, fold: 0.1,  pitch: 0.12,  bob: 0.05, tailAmp: 0.45, emit: 130, glow: 1.3, legs: 1.35, curl: 0.9 },
  glide:   { loop: true, flapSpeed: 1.8, flapAmp: 0.06, flapBase: 0.04, fold: 0.0,  pitch: 0.04,  bob: 0.08, tailAmp: 0.3,  emit: 70,  glow: 1.1, legs: 1.4,  curl: 0.9 },
  dive:    { loop: true, flapSpeed: 3,   flapAmp: 0.05, flapBase: 0.3,  fold: 1.15, pitch: 0.85,  bob: 0.02, tailAmp: 0.6,  emit: 220, glow: 1.6, legs: 1.5,  curl: 1.0 },
  attack:  { loop: false, duration: 1.8 },  // ngửa người, giương vuốt rồi phun lửa
  rebirth: { loop: false, duration: 2.6 },  // co lại thành tro, bùng nổ, tái sinh
};
const PARAM_KEYS = ['flapSpeed', 'flapAmp', 'flapBase', 'fold', 'pitch', 'bob', 'tailAmp', 'emit', 'glow', 'legs', 'curl'];

const V3 = THREE.Vector3;
const _v = new V3();
const _vel = new V3();
const _dir = new V3();
const _scl = new V3();
const rand = (a, b) => a + Math.random() * (b - a);
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const easeOutBack = (x) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2; };

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gradient(pal, t, out) {
  t = clamp01(t);
  if (t < 0.5) return out.copy(pal.base).lerp(pal.mid, t * 2);
  return out.copy(pal.mid).lerp(pal.tip, (t - 0.5) * 2);
}

// ============================================================ TEXTURE LÔNG (vẽ bằng canvas)

const VANE_CFG = {
  // lông bay: dài, hơi lệch, có khe tách
  flight: { w: 128, h: 512, seed: 11, width: 0.94, fluff: 0.12, slant: 0.32, splits: 4, asym: 0.28,
    prof: (t) => Math.pow(t, 0.3) * Math.sqrt(Math.max(0, 1 - Math.pow(t, 5))) },
  // lông phủ / lông vảy: tròn, nhiều lông tơ ở gốc
  covert: { w: 128, h: 256, seed: 23, width: 0.95, fluff: 0.3, slant: 0.22, splits: 1, asym: 0,
    prof: (t) => Math.pow(t, 0.25) * Math.sqrt(Math.max(0, 1 - Math.pow(t, 2.2))) },
  // lông đuôi: thân mảnh, sợi thưa, chóp có "mắt"
  plume:  { w: 128, h: 1024, seed: 37, width: 0.92, fluff: 0.05, slant: 0.5, splits: 7, asym: 0, eye: true,
    prof: (t) => {
      const stem = 0.34 * Math.pow(t, 0.3) * Math.sqrt(Math.max(0, 1 - t ** 6));
      const e = (t - 0.86) / 0.13;
      return Math.max(stem, e * e < 1 ? Math.sqrt(1 - e * e) : 0);
    } },
};

function drawVaneTexture(cfg) {
  const { w: W, h: H } = cfg;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  const r = mulberry32(cfg.seed);
  const cx = W / 2, half = cx * cfg.width;
  const splits = Array.from({ length: cfg.splits }, () => ({ t: 0.25 + r() * 0.65, side: r() < 0.5 ? -1 : 1, size: 0.006 + r() * 0.016 }));
  g.lineCap = 'round';

  // sợi lông (barbs)
  for (let y = H; y > 0; y -= 1.1) {
    const t = 1 - y / H;
    for (const s of [-1, 1]) {
      const wpx = cfg.prof(t) * half * (s < 0 ? 1 - cfg.asym : 1);
      if (wpx < 1) continue;
      if (splits.some((q) => q.side === s && Math.abs(t - q.t) < q.size)) continue; // khe tách
      if (t < cfg.fluff) { // phần lông tơ ở gốc: sợi mềm, xoăn
        const len = wpx * (0.8 + r() * 0.9) + 6;
        const v = (200 + r() * 55) | 0;
        g.strokeStyle = `rgba(${v},${v},${v},${0.45 + r() * 0.35})`;
        g.lineWidth = 1.2;
        g.beginPath();
        g.moveTo(cx, y);
        g.bezierCurveTo(cx + s * len * 0.3, y - r() * 14, cx + s * len * 0.7, y + (r() - 0.5) * 20, cx + s * len, y - r() * 18);
        g.stroke();
        continue;
      }
      const band = 0.88 + 0.12 * Math.sin(t * 70);       // vân ngang nhẹ
      const v = Math.min(255, (180 + r() * 70) * band) | 0;
      g.strokeStyle = `rgba(${v},${v},${v},${0.82 + r() * 0.18})`;
      g.lineWidth = 1.5;
      const ex = cx + s * wpx * (0.94 + r() * 0.1), ey = y - wpx * cfg.slant;
      g.beginPath();
      g.moveTo(cx, y);
      g.quadraticCurveTo(cx + s * wpx * 0.5, y - wpx * cfg.slant * 0.25, ex, ey);
      g.stroke();
    }
  }

  // "mắt" lông công ở chóp lông đuôi
  if (cfg.eye) {
    const ey = H * (1 - 0.86), ry = H * 0.12, rx = half * 0.95;
    const rings = [[1.0, 255], [0.8, 70], [0.62, 240], [0.4, 30], [0.18, 255]];
    g.globalAlpha = 0.92;
    for (const [k, v] of rings) {
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.beginPath();
      g.ellipse(cx, ey, rx * k, ry * k, 0, 0, Math.PI * 2);
      g.fill();
    }
    g.globalAlpha = 0.18;
    g.strokeStyle = '#fff';
    g.lineWidth = 1;
    for (let y = ey + ry; y > ey - ry; y -= 3) {
      g.beginPath(); g.moveTo(cx, y); g.lineTo(cx - rx, y - rx * 0.4); g.moveTo(cx, y); g.lineTo(cx + rx, y - rx * 0.4); g.stroke();
    }
    g.globalAlpha = 1;
  }

  // cuống lông (rachis): to ở gốc, nhỏ dần lên chóp
  g.fillStyle = 'rgb(255,250,240)';
  g.beginPath();
  g.moveTo(cx - 2.6, H);
  g.lineTo(cx - 0.6, H * 0.02);
  g.lineTo(cx + 0.6, H * 0.02);
  g.lineTo(cx + 2.6, H);
  g.fill();
  return cv;
}

function drawDownTexture() {
  const S = 256;
  const cv = document.createElement('canvas');
  cv.width = S; cv.height = S;
  const g = cv.getContext('2d');
  const r = mulberry32(5);
  const cx = S / 2, by = S * 0.97;
  g.lineCap = 'round';
  for (let i = 0; i < 150; i++) {
    const a = -Math.PI / 2 + (r() - 0.5) * Math.PI * 0.95;
    const len = S * (0.45 + r() * 0.5);
    const ex = cx + Math.cos(a) * len * 0.55, ey = by + Math.sin(a) * len;
    const v = (210 + r() * 45) | 0;
    g.strokeStyle = `rgba(${v},${v},${v},${0.5 + r() * 0.4})`;
    g.lineWidth = 1.3 + r() * 0.9;
    g.beginPath();
    g.moveTo(cx + (r() - 0.5) * 6, by);
    g.bezierCurveTo(
      cx + (ex - cx) * 0.3 + (r() - 0.5) * 40, by + (ey - by) * 0.4,
      cx + (ex - cx) * 0.75 + (r() - 0.5) * 40, by + (ey - by) * 0.75,
      ex, ey);
    g.stroke();
    g.lineWidth = 0.8;
    for (let k = 0; k < 6; k++) {                 // sợi lông con (barbules)
      const tt = 0.3 + k * 0.11;
      const px = cx + (ex - cx) * tt + (r() - 0.5) * 8, py = by + (ey - by) * tt;
      g.beginPath(); g.moveTo(px, py); g.lineTo(px + (r() - 0.5) * 14, py - r() * 10); g.stroke();
    }
  }
  return cv;
}

function canvasTexture(cv) {
  const t = new THREE.CanvasTexture(cv);
  t.anisotropy = 4;
  return t;
}

// ============================================================ HÌNH HỌC LÔNG

/** Một chiếc lông: nằm phẳng trên mặt XZ, gốc ở (0,0,0), chóp hướng -Z, có gờ cuống lông, uốn cong. */
function featherGeometry(length, width, pal, { bias = 0, curve = 0.08, ridge = 0.02, segments = 8 } = {}) {
  const g = new THREE.PlaneGeometry(width, length, 2, segments);
  g.translate(0, length / 2, 0);
  const pos = g.attributes.position;
  const col = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    gradient(pal, pos.getY(i) / length + bias, c);
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.rotateX(-Math.PI / 2);
  for (let i = 0; i < pos.count; i++) {
    const d = -pos.getZ(i) / length;
    const across = 1 - Math.min(1, Math.abs(pos.getX(i)) / (width * 0.5));
    pos.setY(i, -curve * length * d * d + ridge * across * (1 - d * 0.7));
  }
  g.computeVertexNormals();
  return g;
}

/** Gom nhiều lông thành 1 InstancedMesh (nhanh). item: { p:[x,y,z], r:[rx,ry,rz] | q:Quaternion, w, L, c:[r,g,b] } */
function featherRow(geo, mat, items) {
  const im = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new V3(), p = new V3(), c = new THREE.Color();
  items.forEach((it, i) => {
    if (it.q) q.copy(it.q); else q.setFromEuler(e.set(...(it.r || [0, 0, 0])));
    s.set(it.w, it.L, it.L);
    p.fromArray(it.p);
    im.setMatrixAt(i, m.compose(p, q, s));
    im.setColorAt(i, c.setRGB(...(it.c || [1, 1, 1])));
  });
  im.count = items.length;
  im.frustumCulled = false;
  return im;
}

/** Rải lông lên bề mặt elipsoid, lông nằm xuôi theo hướng `flow`, xếp chồng như vảy. */
function surfaceItems({ count, center, radii, rot = null, flow, filter = () => true, lift = 0.03, tilt = 0.25,
  L, w, tint = null, seed = 1, avoid = [] }) {
  const r = mulberry32(seed);
  const items = [];
  const qr = rot ? new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)) : null;
  const c = new V3(...center), f = new V3(...flow).normalize();
  const u = new V3(), p = new V3(), n = new V3(), t = new V3(), x = new V3(), z = new V3();
  const basis = new THREE.Matrix4(), q = new THREE.Quaternion(), qt = new THREE.Quaternion();
  const AX = new V3(1, 0, 0), AY = new V3(0, 1, 0);
  const pick = ([a, b]) => a + r() * (b - a);
  for (let i = 0; i < count; i++) {
    const yy = 1 - (2 * (i + 0.5)) / count, rr = Math.sqrt(1 - yy * yy), ph = i * 2.399963;
    u.set(Math.cos(ph) * rr, yy, Math.sin(ph) * rr);
    if (!filter(u)) continue;
    p.set(u.x * radii[0], u.y * radii[1], u.z * radii[2]);
    n.set(u.x / radii[0], u.y / radii[1], u.z / radii[2]).normalize();
    if (qr) { p.applyQuaternion(qr); n.applyQuaternion(qr); }
    p.add(c);
    if (avoid.some(([a, rad]) => p.distanceTo(a) < rad)) continue;
    t.copy(f).addScaledVector(n, -f.dot(n));
    if (t.lengthSq() < 0.02) continue;
    t.normalize();
    z.copy(t).negate();
    x.crossVectors(n, z);
    basis.makeBasis(x, n, z);
    q.setFromRotationMatrix(basis);
    q.multiply(qt.setFromAxisAngle(AX, tilt + (r() - 0.5) * 0.15));
    q.multiply(qt.setFromAxisAngle(AY, (r() - 0.5) * 0.35));
    const s = 0.85 + r() * 0.3;
    items.push({
      p: p.clone().addScaledVector(n, lift).toArray(),
      q: q.clone(),
      L: pick(L) * s,
      w: pick(w) * s,
      c: tint ? tint(u, r) : [1, 1, 1],
    });
  }
  return items;
}

// ============================================================ HẠT LỬA

/** Hệ hạt lửa trong không gian thế giới (để để lại vệt lửa khi chim bay). */
class FireParticles {
  constructor(max, pal) {
    this.max = max;
    this.next = 0;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.vel = new Float32Array(max * 3);
    this.age = new Float32Array(max);
    this.life = new Float32Array(max);
    this.size0 = new Float32Array(max);
    this._c = new THREE.Color();
    const hot = pal.tip.clone().lerp(new THREE.Color(1, 1, 1), 0.55);
    this.stops = [hot, pal.tip.clone(), pal.mid.clone(), pal.base.clone(), pal.base.clone().multiplyScalar(0.15)];

    const g = new THREE.BufferGeometry();
    const attr = (arr, n) => new THREE.BufferAttribute(arr, n).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', attr(this.pos, 3));
    g.setAttribute('pColor', attr(this.col, 3));
    g.setAttribute('pSize', attr(this.size, 1));
    g.setAttribute('pAlpha', attr(this.alpha, 1));

    this.material = new THREE.ShaderMaterial({
      uniforms: { uHeight: { value: 800 } },
      vertexShader: /* glsl */`
        attribute vec3 pColor;
        attribute float pSize;
        attribute float pAlpha;
        uniform float uHeight;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = pColor;
          vAlpha = pAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = pSize * projectionMatrix[1][1] * uHeight * 0.5 / max(-mv.z, 0.001);
        }`,
      fragmentShader: /* glsl */`
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          if (d > 1.0) discard;
          gl_FragColor = vec4(vColor, pow(1.0 - d, 1.8) * vAlpha);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(g, this.material);
    this.points.frustumCulled = false;
    this.points.name = 'PhoenixFire';
  }

  spawn(p, v, life, size) {
    const i = this.next;
    this.next = (i + 1) % this.max;
    const j = i * 3;
    this.pos[j] = p.x; this.pos[j + 1] = p.y; this.pos[j + 2] = p.z;
    this.vel[j] = v.x; this.vel[j + 1] = v.y; this.vel[j + 2] = v.z;
    this.age[i] = 0;
    this.life[i] = life;
    this.size0[i] = size;
  }

  update(dt) {
    const drag = Math.exp(-1.6 * dt), lift = 1.6 * dt;
    const st = this.stops, n = st.length - 1, c = this._c;
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue;
      const a = (this.age[i] += dt);
      if (a >= this.life[i]) { this.life[i] = 0; this.alpha[i] = 0; this.size[i] = 0; continue; }
      const t = a / this.life[i], j = i * 3;
      this.vel[j] *= drag;
      this.vel[j + 1] = this.vel[j + 1] * drag + lift;
      this.vel[j + 2] *= drag;
      this.pos[j] += this.vel[j] * dt;
      this.pos[j + 1] += this.vel[j + 1] * dt;
      this.pos[j + 2] += this.vel[j + 2] * dt;
      const f = t * n, k = Math.min(n - 1, Math.floor(f));
      c.copy(st[k]).lerp(st[k + 1], f - k);
      this.col[j] = c.r; this.col[j + 1] = c.g; this.col[j + 2] = c.b;
      this.alpha[i] = (1 - t) * (1 - t) * Math.min(1, a * 12);
      this.size[i] = this.size0[i] * (0.6 + t * 0.9);
    }
    const at = this.points.geometry.attributes;
    at.position.needsUpdate = at.pColor.needsUpdate = at.pSize.needsUpdate = at.pAlpha.needsUpdate = true;
  }

  dispose() { this.points.geometry.dispose(); this.material.dispose(); }
}

// ============================================================ PHƯỢNG HOÀNG

export class Phoenix {
  /**
   * @param {object} [opts]
   * @param {number} [opts.scale=1]            kích thước (sải cánh ≈ 7 đơn vị khi scale = 1)
   * @param {object} [opts.colors]             ghi đè màu (xem DEFAULT_COLORS)
   * @param {'high'|'low'} [opts.quality='high'] 'low' = ít lớp lông tơ hơn, nhẹ máy hơn
   * @param {number} [opts.maxParticles=2500]
   * @param {boolean} [opts.light=true]        có gắn PointLight phát sáng quanh chim không
   * @param {string} [opts.action='idle']      hành động ban đầu
   */
  constructor(opts = {}) {
    const colors = { ...DEFAULT_COLORS, ...(opts.colors || {}) };
    this.colors = colors;
    this.palette = { base: new THREE.Color(colors.base), mid: new THREE.Color(colors.mid), tip: new THREE.Color(colors.tip) };
    this.quality = opts.quality === 'low' ? 'low' : 'high';

    this.root = new THREE.Group();        // dùng cái này để đặt vị trí / xoay / lookAt
    this.root.name = 'Phoenix';
    this.root.scale.setScalar(opts.scale ?? 1);
    this.body = new THREE.Group();        // nhóm bên trong, dùng cho animation
    this.root.add(this.body);

    this.fx = new FireParticles(opts.maxParticles ?? 2500, this.palette);

    this.time = 0;
    this.flapPhase = 0;
    this.loopState = PHOENIX_ACTIONS[opts.action]?.loop ? opts.action : 'idle';
    this.state = this.loopState;
    this.actionTime = 0;
    this.params = { ...PHOENIX_ACTIONS[this.loopState] };
    this.onActionEnd = null;              // callback(tenHanhDong) khi attack / rebirth kết thúc
    this._emitAcc = 0;
    this._jaw = 0;
    this._thrust = 0;
    this._resolve = null;
    this._burstDone = false;
    this._furTime = { value: 0 };
    this._furMats = [];
    this._textures = [];

    this._buildMaterials();
    this._build(opts.light !== false);
  }

  /** Danh sách tên hành động. */
  static get actions() { return Object.keys(PHOENIX_ACTIONS); }

  /** Tên hành động đang chạy. */
  get action() { return this.state; }

  addTo(scene) { scene.add(this.root); scene.add(this.fx.points); return this; }

  removeFrom(scene) { scene.remove(this.root); scene.remove(this.fx.points); return this; }

  /** Chiều cao canvas tính bằng pixel thật (renderer.domElement.height) để kích thước hạt lửa đúng. */
  setViewportHeight(h) { this.fx.material.uniforms.uHeight.value = h; }

  /**
   * Chạy một hành động. Hành động lặp đổi trạng thái nền; hành động 1 lần chạy xong
   * sẽ quay lại trạng thái nền và resolve Promise.
   */
  play(name) {
    const def = PHOENIX_ACTIONS[name];
    if (!def) { console.warn(`[Phoenix] Không có hành động "${name}". Có: ${Phoenix.actions.join(', ')}`); return Promise.resolve(false); }
    if (def.loop) {
      this.loopState = name;
      if (PHOENIX_ACTIONS[this.state].loop) this.state = name;
      return Promise.resolve(true);
    }
    if (this._resolve) this._resolve(false);
    this.state = name;
    this.actionTime = 0;
    this._burstDone = false;
    return new Promise((r) => { this._resolve = r; });
  }

  update(dt) {
    dt = Math.min(dt, 0.05);
    this.time += dt;
    const t = this.time;
    const tp = { ...PHOENIX_ACTIONS[this.loopState] };
    let jawOpen = 0, thrust = 0, breath = false, burst = false, scale = 1;

    // ---- hành động 1 lần ----
    if (this.state === 'attack') {
      const a = (this.actionTime += dt);
      if (a < 0.45) {                       // ngửa người, giương vuốt
        const k = a / 0.45;
        Object.assign(tp, { pitch: -0.55, flapSpeed: 9, flapAmp: 0.9, flapBase: 0.35, fold: 0.1, glow: 1.6, legs: -0.6, curl: -0.3 });
        jawOpen = 0.2 * k; thrust = -0.25 * k;
      } else if (a < 1.35) {                // phun lửa
        Object.assign(tp, { pitch: -0.12, flapSpeed: 7, flapAmp: 0.5, flapBase: 0.2, fold: 0.15, glow: 2.2, legs: -0.3, curl: 0.2 });
        jawOpen = 0.55; thrust = 0.18; breath = true;
      }
      if (a >= PHOENIX_ACTIONS.attack.duration) this._endAction();
    } else if (this.state === 'rebirth') {
      const a = (this.actionTime += dt);
      if (a < 0.9) {                        // co lại thành tro
        const k = a / 0.9;
        scale = 1 - k * 0.95;
        Object.assign(tp, { flapSpeed: 14, flapAmp: 0.3, flapBase: 0.8, fold: 1.2, emit: 420, glow: 2.5 + k * 2, legs: 1.5, curl: 1 });
      } else if (a < 1.3) {                 // bùng nổ
        scale = 0.05;
        Object.assign(tp, { emit: 0, glow: 4 });
        if (!this._burstDone) { this._burstDone = true; burst = true; }
      } else if (a < 2.3) {                 // tái sinh
        scale = Math.max(0.05, easeOutBack((a - 1.3) / 1.0));
        Object.assign(tp, { flapSpeed: 10, flapAmp: 1.0, flapBase: 0.2, fold: 0, emit: 260, glow: 2.0 });
      }
      if (a >= PHOENIX_ACTIONS.rebirth.duration) { scale = 1; this._endAction(); }
    }

    // ---- nội suy mượt thông số ----
    const p = this.params;
    const k = 1 - Math.exp(-dt * 4);
    for (const key of PARAM_KEYS) p[key] += (tp[key] - p[key]) * k;
    const k2 = 1 - Math.exp(-dt * 12);
    this._jaw += (jawOpen - this._jaw) * k2;
    this._thrust += (thrust - this._thrust) * k2;

    // ---- cánh ----
    this.flapPhase += dt * p.flapSpeed;
    const flap = Math.sin(this.flapPhase);
    const upstroke = Math.max(0, Math.cos(this.flapPhase));
    for (const w of this.wings) {
      w.shoulder.rotation.z = p.flapBase + flap * p.flapAmp;
      w.shoulder.rotation.y = p.fold * 0.35;
      w.shoulder.rotation.x = -flap * 0.15 * p.flapAmp;
      w.outer.rotation.z = Math.sin(this.flapPhase - 0.7) * p.flapAmp * 0.55 + p.flapBase * 0.3;
      w.outer.rotation.y = p.fold + upstroke * 0.4 * p.flapAmp;
    }

    // ---- thân, đầu, mào, chân ----
    this.body.position.y = Math.sin(t * 1.6) * p.bob - flap * 0.06 * p.flapAmp;
    this.body.rotation.x = p.pitch + flap * 0.03;
    this.body.rotation.z = Math.sin(t * 0.9) * 0.04;
    this.body.scale.setScalar(scale);
    this.body.visible = scale > 0.06;

    this.head.rotation.x = -p.pitch * 0.55 + Math.sin(t * 1.3) * 0.04;
    this.head.rotation.y = Math.sin(t * 0.6) * (this.loopState === 'idle' ? 0.15 : 0.05);
    this.head.position.z = this._headZ + this._thrust;
    this.jaw.rotation.x = this._jaw;
    this.crest.forEach((f, i) => { f.rotation.x = f.userData.base + Math.sin(t * 6 + i) * 0.05 + p.pitch * 0.3; });

    for (const leg of this.legs) {
      leg.hip.rotation.x = p.legs + Math.sin(t * 2 + leg.phase) * 0.04;
      for (const toe of leg.toes) toe.rotation.x = p.curl * (toe.userData.back ? -1 : 1);
    }

    // ---- đuôi uốn lượn ----
    this.tail.rotation.x = -p.pitch * 0.35;
    const amp = p.tailAmp;
    for (const pl of this.plumes) {
      const attr = pl.mesh.geometry.attributes.position, a = attr.array, b = pl.base;
      for (let i = 0; i < a.length; i += 3) {
        const d = Math.max(0, -b[i + 2]) / pl.L, w = d * d;
        a[i] = b[i] + Math.sin(d * 3 - t * 2.2 + pl.phase) * amp * 0.35 * w * pl.sway;
        a[i + 1] = b[i + 1] + Math.sin(d * 5.5 - t * 5 + pl.phase) * amp * 0.6 * w * pl.sway;
      }
      attr.needsUpdate = true;
      pl.mesh.geometry.computeVertexNormals();
    }

    // ---- phát sáng ----
    const flick = 0.92 + 0.08 * Math.sin(t * 9);
    for (const m of this._featherMats) m.emissiveIntensity = 0.55 * p.glow * flick;
    for (const m of this._furMats) m.emissiveIntensity = 0.32 * p.glow;
    this.bodyMat.emissiveIntensity = 0.3 * p.glow;
    this._furTime.value = t;
    if (this.light) this.light.intensity = 6 * p.glow * (0.8 + 0.2 * Math.sin(t * 13) * Math.sin(t * 7.3));

    // ---- hạt lửa ----
    this.root.updateMatrixWorld(true);
    const rs = this.root.getWorldScale(_scl).x;
    const ws = rs * scale;

    this._emitAcc += p.emit * dt;
    let n = Math.min(300, Math.floor(this._emitAcc));
    this._emitAcc -= n;
    while (n-- > 0 && this.body.visible) {
      const e = this.emitters[(Math.random() * this.emitters.length) | 0];
      e.getWorldPosition(_v);
      _v.x += rand(-0.12, 0.12) * ws; _v.y += rand(-0.12, 0.12) * ws; _v.z += rand(-0.12, 0.12) * ws;
      _vel.set(rand(-0.3, 0.3), rand(0.2, 0.8), rand(-0.3, 0.3)).multiplyScalar(ws);
      this.fx.spawn(_v, _vel, rand(0.5, 1.1), rand(0.22, 0.45) * ws);
    }

    if (breath) {
      this.beakTip.getWorldPosition(_v);
      this.head.getWorldDirection(_dir);
      const count = Math.round(520 * dt) + 1;
      for (let i = 0; i < count; i++) {
        _vel.copy(_dir).multiplyScalar(rand(5, 8) * rs);
        _vel.x += rand(-1.2, 1.2) * rs; _vel.y += rand(-1.2, 1.2) * rs; _vel.z += rand(-1.2, 1.2) * rs;
        this.fx.spawn(_v, _vel, rand(0.45, 0.8), rand(0.35, 0.7) * rs);
      }
    }

    if (burst) {
      this.body.getWorldPosition(_v);
      for (let i = 0; i < 650; i++) {
        _vel.randomDirection().multiplyScalar(rand(2.5, 6.5) * rs);
        this.fx.spawn(_v, _vel, rand(0.9, 1.6), rand(0.4, 0.85) * rs);
      }
    }

    this.fx.update(dt);
  }

  dispose() {
    const mats = new Set();
    this.root.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) mats.add(o.material);
    });
    mats.forEach((m) => m.dispose());
    this._textures.forEach((t) => t.dispose());
    this.fx.dispose();
  }

  // ------------------------------------------------------------------ nội bộ

  _endAction() {
    const ended = this.state;
    this.state = this.loopState;
    this.actionTime = 0;
    const r = this._resolve;
    this._resolve = null;
    if (r) r(true);
    if (this.onActionEnd) this.onActionEnd(ended);
  }

  _buildMaterials() {
    const c = this.colors;
    const hasDOM = typeof document !== 'undefined';
    const tex = (cv) => { const t = canvasTexture(cv); this._textures.push(t); return t; };
    const glowHook = (sh) => {
      // phần phát sáng ăn theo màu thật của lông (gradient + texture)
      sh.fragmentShader = sh.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance *= diffuseColor.rgb;'
      );
    };
    const featherMat = (map, alphaTest) => {
      const m = new THREE.MeshStandardMaterial({
        vertexColors: true, side: THREE.DoubleSide, roughness: 0.6, metalness: 0.05,
        emissive: 0xffaa66, emissiveIntensity: 0.55,
        map: hasDOM ? map() : null, alphaTest: hasDOM ? alphaTest : 0,
      });
      m.onBeforeCompile = glowHook;
      return m;
    };
    this.matFlight = featherMat(() => tex(drawVaneTexture(VANE_CFG.flight)), 0.35);
    this.matCovert = featherMat(() => tex(drawVaneTexture(VANE_CFG.covert)), 0.35);
    this.matPlume = featherMat(() => tex(drawVaneTexture(VANE_CFG.plume)), 0.3);
    this.matDown = featherMat(() => tex(drawDownTexture()), 0.22);
    this._featherMats = [this.matFlight, this.matCovert, this.matPlume, this.matDown];

    this.bodyMat = new THREE.MeshStandardMaterial({ color: c.body, emissive: c.body, emissiveIntensity: 0.3, roughness: 0.7 });
    this.beakMat = new THREE.MeshStandardMaterial({ color: c.beak, emissive: c.beak, emissiveIntensity: 0.25, roughness: 0.35, metalness: 0.3 });
    this.clawMat = new THREE.MeshStandardMaterial({ color: c.claw, roughness: 0.3, metalness: 0.5 });
    this.eyeMat = new THREE.MeshBasicMaterial({ color: c.eye });
    this.pupilMat = new THREE.MeshBasicMaterial({ color: 0x050202 });
  }

  /** Lông tơ mịn: nhiều lớp vỏ phồng dần theo pháp tuyến, mỗi lớp cắt thành sợi bằng shader. */
  _fur(baseMesh, len, density) {
    const layers = this.quality === 'low' ? 6 : 14;
    const timeU = this._furTime;
    for (let l = 1; l <= layers; l++) {
      const level = l / layers;
      const m = new THREE.MeshStandardMaterial({ color: this.colors.body, emissive: this.colors.body, emissiveIntensity: 0.32, roughness: 0.85 });
      m.defines = { USE_UV: '' };
      m.onBeforeCompile = (sh) => {
        sh.uniforms.uLevel = { value: level };
        sh.uniforms.uLen = { value: len };
        sh.uniforms.uDensity = { value: new THREE.Vector2(density[0], density[1]) };
        sh.uniforms.uTime = timeU;
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nuniform float uLevel;\nuniform float uLen;\nuniform float uTime;')
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            float furW = 1.0 + 0.18 * sin(uTime * 6.0 + position.x * 23.0 + position.z * 17.0);
            transformed += normal * uLevel * uLen * furW;
            transformed.z -= uLevel * uLevel * uLen * 0.8;
            transformed.y -= uLevel * uLevel * uLen * 0.3;`);
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', `#include <common>
            uniform float uLevel;
            uniform vec2 uDensity;
            float furHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`)
          .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
            vec2 furCell = vUv * uDensity;
            vec2 furId = floor(furCell);
            vec2 furF = fract(furCell) - 0.5;
            float furH = mix(0.35, 1.0, furHash(furId));
            if (uLevel > furH) discard;
            if (length(furF) > 0.55 * (1.0 - uLevel / furH) + 0.05) discard;`)
          .replace('#include <color_fragment>', `#include <color_fragment>
            diffuseColor.rgb *= mix(vec3(0.5, 0.35, 0.3), vec3(1.3, 1.15, 0.85), uLevel);`)
          .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
            totalEmissiveRadiance *= mix(0.3, 1.4, uLevel);`);
      };
      this._furMats.push(m);
      baseMesh.add(new THREE.Mesh(baseMesh.geometry, m));
    }
  }

  _build(withLight) {
    const pal = this.palette, bm = this.bodyMat;
    const body = this.body;
    const mesh = (g, m) => new THREE.Mesh(g, m);
    const unit = {
      flight: featherGeometry(1, 1, pal, { bias: 0.05, curve: 0.08, ridge: 0.03 }),
      covert: featherGeometry(1, 1, pal, { bias: -0.1, curve: 0.12, ridge: 0.04, segments: 4 }),
      down: featherGeometry(1, 1, pal, { bias: 0.15, curve: -0.05, ridge: 0, segments: 2 }),
    };
    const row = (geo, mat, items, parent) => { const im = featherRow(geo, mat, items); parent.add(im); return im; };
    const hi = this.quality !== 'low';
    this.emitters = [];

    // ---------------- Thân
    const torso = mesh(new THREE.SphereGeometry(0.5, 48, 32), bm);
    torso.scale.set(0.78, 0.74, 1.5);
    body.add(torso);
    this._fur(torso, 0.05, [220, 110]);
    const chest = mesh(new THREE.SphereGeometry(0.36, 32, 24), bm);
    chest.position.set(0, 0.02, 0.42);
    chest.scale.set(1, 1.05, 1.15);
    body.add(chest);
    this._fur(chest, 0.06, [160, 80]);
    const neck = mesh(new THREE.CylinderGeometry(0.15, 0.25, 0.62, 24, 6), bm);
    neck.position.set(0, 0.36, 0.72);
    neck.rotation.x = 0.65;
    body.add(neck);
    this._fur(neck, 0.04, [100, 50]);

    const torsoR = [0.39, 0.37, 0.75];
    // lông vảy phủ lưng + hông
    row(unit.covert, this.matCovert, surfaceItems({
      count: hi ? 560 : 300, center: [0, 0, 0], radii: torsoR, flow: [0, 0, -1],
      filter: (u) => u.y > -0.3, lift: 0.035, tilt: 0.22, L: [0.26, 0.34], w: [0.16, 0.2], seed: 3,
      tint: (u, r) => { const b = 0.88 + u.y * 0.2 + r() * 0.12; return [b, b * 0.95, b * 0.9]; },
    }), body);
    // lông tơ bông ở bụng
    row(unit.down, this.matDown, surfaceItems({
      count: hi ? 300 : 160, center: [0, 0, 0], radii: torsoR, flow: [0, -0.3, -1],
      filter: (u) => u.y < -0.2, lift: 0.02, tilt: 0.75, L: [0.2, 0.28], w: [0.2, 0.28], seed: 5,
      tint: (u, r) => { const b = 1.0 + r() * 0.2; return [b, b * 0.92, b * 0.85]; },
    }), body);
    // ngực bông xù
    row(unit.down, this.matDown, surfaceItems({
      count: hi ? 170 : 90, center: [0, 0.02, 0.42], radii: [0.36, 0.378, 0.414], flow: [0, -0.4, -1],
      filter: (u) => u.z > -0.1, lift: 0.03, tilt: 0.65, L: [0.2, 0.26], w: [0.2, 0.26], seed: 7,
      tint: (u, r) => { const b = 1.05 + r() * 0.2; return [b, b, b * 0.9]; },
    }), body);
    // lông cổ (hackles) + vòng lông tơ quanh gốc cổ
    const neckE = { center: [0, 0.36, 0.72], radii: [0.2, 0.36, 0.2], rot: [0.65, 0, 0], flow: [0, -0.8, -0.6] };
    row(unit.covert, this.matCovert, surfaceItems({
      ...neckE, count: hi ? 220 : 120, lift: 0.025, tilt: 0.25, L: [0.16, 0.21], w: [0.09, 0.11], seed: 9,
      tint: (u, r) => { const b = 1.0 + r() * 0.15; return [b, b, b * 0.92]; },
    }), body);
    row(unit.down, this.matDown, surfaceItems({
      ...neckE, count: hi ? 90 : 50, filter: (u) => u.y < -0.25, lift: 0.02, tilt: 0.9, L: [0.22, 0.3], w: [0.22, 0.3], seed: 13,
    }), body);

    // ---------------- Đầu
    const head = (this.head = new THREE.Group());
    this._headZ = 1.0;
    head.position.set(0, 0.68, this._headZ);
    body.add(head);
    const skull = mesh(new THREE.SphereGeometry(0.21, 32, 24), bm);
    skull.scale.set(0.9, 0.95, 1.2);
    head.add(skull);
    this._fur(skull, 0.025, [140, 70]);

    const upper = mesh(new THREE.ConeGeometry(0.075, 0.34, 16).rotateX(Math.PI / 2), this.beakMat);
    upper.position.set(0, -0.01, 0.34);
    upper.rotation.x = 0.12;
    head.add(upper);
    const cere = mesh(new THREE.SphereGeometry(0.085, 16, 12), this.beakMat);   // gốc mỏ
    cere.scale.set(1, 0.8, 0.6);
    cere.position.set(0, 0.0, 0.2);
    head.add(cere);
    this.jaw = new THREE.Group();
    this.jaw.position.set(0, -0.07, 0.18);
    head.add(this.jaw);
    const lower = mesh(new THREE.ConeGeometry(0.05, 0.24, 12).rotateX(Math.PI / 2), this.beakMat);
    lower.position.set(0, 0, 0.12);
    this.jaw.add(lower);
    this.beakTip = new THREE.Object3D();
    this.beakTip.position.set(0, -0.05, 0.52);
    head.add(this.beakTip);

    const eyeAvoid = [];
    for (const s of [1, -1]) {
      const eyeG = new THREE.Group();
      eyeG.position.set(s * 0.125, 0.06, 0.12);
      eyeG.lookAt(new V3(s * 1.0, 0.25, 0.75).add(eyeG.position));  // nhìn sang bên, hơi về trước
      head.add(eyeG);
      eyeG.add(mesh(new THREE.SphereGeometry(0.04, 16, 12), this.eyeMat));
      const pupil = mesh(new THREE.SphereGeometry(0.022, 12, 10), this.pupilMat);
      pupil.position.z = 0.025;
      pupil.scale.set(1, 1.25, 0.5);
      eyeG.add(pupil);
      const ring = mesh(new THREE.TorusGeometry(0.043, 0.009, 8, 24), this.beakMat);
      ring.position.z = 0.012;
      eyeG.add(ring);
      eyeAvoid.push([eyeG.position.clone(), 0.075]);
    }
    // lông nhỏ phủ đỉnh đầu + gáy
    row(unit.covert, this.matCovert, surfaceItems({
      count: hi ? 180 : 100, center: [0, 0, 0], radii: [0.189, 0.2, 0.252], flow: [0, 0.25, -1],
      filter: (u) => u.z < 0.35, avoid: eyeAvoid, lift: 0.015, tilt: 0.3, L: [0.09, 0.12], w: [0.06, 0.08], seed: 17,
      tint: () => [1.15, 1.05, 0.9],
    }), head);
    // mào: lông đuôi thu nhỏ có "mắt" ở chóp
    this.crest = [];
    for (let i = 0; i < 7; i++) {
      const o = i - 3;
      const L = 0.5 + (3 - Math.abs(o)) * 0.12;
      const f = mesh(featherGeometry(L, 0.12, pal, { bias: 0.15, curve: 0, ridge: 0.01, segments: 6 }), this.matPlume);
      const base = 0.55 + Math.abs(o) * 0.1;
      f.position.set(0, 0.14, -0.05);
      f.rotation.set(base, o * 0.2, Math.PI / 2);
      f.userData.base = base;
      head.add(f);
      this.crest.push(f);
    }

    // ---------------- Cánh (bên phải là bản soi gương của bên trái)
    this.wings = [];
    const innerLen = 1.15, outerLen = 1.25;
    for (const side of [1, -1]) {
      const mirror = new THREE.Group();
      mirror.scale.x = side;
      mirror.position.set(0, 0.22, 0.3);
      body.add(mirror);
      const shoulder = new THREE.Group();
      shoulder.position.set(0.28, 0, 0);
      mirror.add(shoulder);
      shoulder.add(mesh(new THREE.CylinderGeometry(0.045, 0.09, innerLen, 10).rotateZ(-Math.PI / 2).translate(innerLen / 2, 0, 0), bm));

      const along = (n, len, fn) => Array.from({ length: n }, (_, i) => fn(i, i / (n - 1), len * (i / (n - 1))));
      // lông thứ cấp
      row(unit.flight, this.matFlight, along(11, innerLen, (i, u, x) => ({
        p: [0.04 + x * 0.97, -0.01 - i * 0.002, 0.05], r: [0, -0.05 * u, 0], L: 0.95 + u * 0.3, w: 0.3, c: [1, 1, 1],
      })), shoulder);
      // lông phủ lớn
      row(unit.covert, this.matCovert, along(11, innerLen, (i, u, x) => ({
        p: [0.02 + x * 0.97, 0.025 + i * 0.002, 0.07], r: [0.04, 0, 0], L: 0.5, w: 0.26, c: [1, 0.8, 0.7],
      })), shoulder);
      // lông phủ giữa
      row(unit.covert, this.matCovert, along(12, innerLen, (i, u, x) => ({
        p: [0.02 + x * 0.97, 0.045 + i * 0.002, 0.09], r: [0.06, 0, 0], L: 0.3, w: 0.2, c: [0.95, 0.65, 0.55],
      })), shoulder);
      // lông tơ mép cánh
      row(unit.down, this.matDown, along(hi ? 20 : 12, innerLen, (i, u, x) => ({
        p: [x, 0.06, 0.11], r: [0.5, (i % 2 ? 0.2 : -0.2), 0], L: 0.22, w: 0.22, c: [1.05, 0.9, 0.8],
      })), shoulder);

      const outer = new THREE.Group();
      outer.position.set(innerLen, 0, 0);
      shoulder.add(outer);
      outer.add(mesh(new THREE.CylinderGeometry(0.025, 0.045, outerLen, 8).rotateZ(-Math.PI / 2).translate(outerLen / 2, 0, 0), bm));
      // lông sơ cấp (xoè ra ở đầu cánh)
      row(unit.flight, this.matFlight, along(10, outerLen, (i, u, x) => ({
        p: [x, -0.01 - i * 0.002, 0.04], r: [0, -u * 0.95, 0], L: 0.95 + u * 0.55, w: 0.27 - u * 0.04, c: [1.05, 1.05, 1.05],
      })), outer);
      // lông phủ sơ cấp
      row(unit.covert, this.matCovert, along(9, outerLen, (i, u, x) => ({
        p: [x, 0.025 + i * 0.002, 0.06], r: [0.04, -u * 0.55, 0], L: 0.52, w: 0.24, c: [1, 0.82, 0.72],
      })), outer);
      row(unit.covert, this.matCovert, along(10, outerLen, (i, u, x) => ({
        p: [x, 0.045 + i * 0.002, 0.08], r: [0.06, -u * 0.3, 0], L: 0.28, w: 0.18, c: [0.95, 0.65, 0.55],
      })), outer);
      row(unit.down, this.matDown, along(hi ? 12 : 7, outerLen * 0.8, (i, u, x) => ({
        p: [x, 0.06, 0.09], r: [0.5, (i % 2 ? 0.2 : -0.2), 0], L: 0.18, w: 0.18, c: [1.05, 0.9, 0.8],
      })), outer);
      // lông cánh con (alula)
      row(unit.flight, this.matFlight, [0, 1, 2].map((i) => ({
        p: [0.03 + i * 0.03, 0.07, 0.08], r: [0.1, -0.35 - i * 0.12, 0], L: 0.36 - i * 0.05, w: 0.12, c: [1.15, 1.1, 1],
      })), outer);

      const tip = new THREE.Object3D();
      tip.position.set(outerLen + 1.1, 0, -0.85);
      outer.add(tip);
      const mid = new THREE.Object3D();
      mid.position.set(outerLen * 0.5 + 0.55, 0, -1.1);
      outer.add(mid);
      this.emitters.push(tip, tip, mid);
      this.wings.push({ shoulder, outer });
    }

    // ---------------- Chân + móng vuốt
    this.legs = [];
    for (const s of [1, -1]) {
      const hip = new THREE.Group();
      hip.position.set(s * 0.17, -0.2, -0.05);
      body.add(hip);
      const thigh = mesh(new THREE.SphereGeometry(0.12, 24, 16), bm);
      thigh.scale.set(0.9, 1.3, 1);
      thigh.position.y = -0.06;
      hip.add(thigh);
      this._fur(thigh, 0.04, [80, 40]);
      row(unit.down, this.matDown, surfaceItems({
        count: hi ? 60 : 30, center: [0, -0.06, 0], radii: [0.108, 0.156, 0.12], flow: [0, -1, -0.3],
        filter: (u) => u.y < 0.5, lift: 0.015, tilt: 0.7, L: [0.14, 0.19], w: [0.14, 0.19], seed: 19 + s,
      }), hip);
      const shin = mesh(new THREE.CylinderGeometry(0.028, 0.034, 0.34, 10).translate(0, -0.17, 0), this.beakMat);
      shin.position.y = -0.18;
      hip.add(shin);
      for (let k = 0; k < 5; k++) {                     // vảy chân
        const sc = mesh(new THREE.TorusGeometry(0.033, 0.006, 6, 16), this.beakMat);
        sc.rotation.x = Math.PI / 2;
        sc.position.y = -0.24 - k * 0.055;
        hip.add(sc);
      }
      const foot = new THREE.Group();
      foot.position.y = -0.52;
      hip.add(foot);
      const toes = [];
      for (const [ang, len, back] of [[-0.45, 0.16, false], [0, 0.19, false], [0.45, 0.16, false], [Math.PI, 0.11, true]]) {
        const toe = new THREE.Group();
        toe.rotation.order = 'YXZ';
        toe.rotation.y = ang;
        toe.userData.back = back;
        foot.add(toe);
        toe.add(mesh(new THREE.CylinderGeometry(0.014, 0.02, len, 8).rotateX(Math.PI / 2).translate(0, 0, len / 2), this.beakMat));
        const claw = mesh(new THREE.ConeGeometry(0.016, 0.075, 8).rotateX(Math.PI / 2).translate(0, 0, 0.035), this.clawMat);
        claw.position.z = len;
        claw.rotation.x = 0.6;
        toe.add(claw);
        toes.push(toe);
      }
      this.legs.push({ hip, toes, phase: s });
    }

    // ---------------- Đuôi
    const tail = (this.tail = new THREE.Group());
    tail.position.set(0, 0.06, -0.7);
    body.add(tail);
    this.plumes = [];
    const addPlume = (L, W, rot, phase, sway, emit) => {
      const g = featherGeometry(L, W, pal, { bias: 0.05, curve: 0.04, ridge: 0.025, segments: 32 });
      const m = mesh(g, this.matPlume);
      m.rotation.set(...rot);
      tail.add(m);
      this.plumes.push({ mesh: m, base: Float32Array.from(g.attributes.position.array), L, phase, sway });
      if (emit) {
        const e = new THREE.Object3D();
        e.position.set(0, 0, -L * 0.88);
        m.add(e);
        this.emitters.push(e, e);
      }
    };
    const N = 9;
    for (let i = 0; i < N; i++) {
      const o = i - (N - 1) / 2;
      const L = 2.3 + (4 - Math.abs(o)) * 0.28;
      addPlume(L, 0.42, [-0.22 + Math.abs(o) * 0.03, o * 0.11, o * 0.04], i * 0.7, 1, i % 2 === 1);
    }
    addPlume(4.2, 0.26, [-0.35, 0.32, 0.25], 2.1, 1.4, true);   // 2 dải đuôi siêu dài
    addPlume(4.2, 0.26, [-0.35, -0.32, -0.25], 0.4, 1.4, true);
    // lông phủ gốc đuôi + lông tơ
    row(unit.covert, this.matCovert, Array.from({ length: 9 }, (_, i) => {
      const o = i - 4;
      return { p: [o * 0.05, 0.07 + Math.abs(o) * -0.005, 0.12], r: [-0.12, o * 0.17, 0], L: 0.85, w: 0.3, c: [1, 0.85, 0.75] };
    }), tail);
    row(unit.covert, this.matCovert, Array.from({ length: 7 }, (_, i) => {
      const o = i - 3;
      return { p: [o * 0.05, 0.1, 0.25], r: [-0.08, o * 0.2, 0], L: 0.5, w: 0.24, c: [0.95, 0.7, 0.6] };
    }), tail);
    row(unit.down, this.matDown, Array.from({ length: hi ? 22 : 12 }, (_, i) => {
      const a = (i / (hi ? 22 : 12)) * Math.PI * 2;
      return { p: [Math.cos(a) * 0.14, Math.sin(a) * 0.1 - 0.02, 0.2], r: [0.3, Math.cos(a) * 0.6, 0], L: 0.24, w: 0.24, c: [1.05, 0.95, 0.85] };
    }), tail);

    const back = new THREE.Object3D();
    back.position.set(0, 0.2, -0.3);
    body.add(back);
    this.emitters.push(back);

    if (withLight) {
      this.light = new THREE.PointLight(this.colors.light, 6, 7, 2);
      this.light.position.set(0, 0.3, 0.2);
      body.add(this.light);
    }
  }
}

export default Phoenix;
