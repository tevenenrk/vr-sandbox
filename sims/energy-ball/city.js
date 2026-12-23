// Miasta na małej planecie: wysokie budynki z pięter, które zawalają się na różne sposoby
// (rozerwanie wybuchem, przewrócenie, złożenie się piętro po piętrze), gruz, kurz i fala
// uderzeniowa biegnąca po powierzchni. Wszystko w układzie planety (środek = 0,0,0) i na
// instancjach — kilka wywołań rysowania niezależnie od liczby odłamków.
import * as THREE from 'three';
import { rand, clamp } from './core.js';
import { sfx } from './audio.js';

const Y = new THREE.Vector3(0, 1, 0);
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3(), _s = new THREE.Vector3();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _m = new THREE.Matrix4();
const _col = new THREE.Color();

let planet, R0, groundR;          // podpinane przez initCity
const isAlive = () => env.alive();
const env = { alive: () => true };
const G = 13;                     // grawitacja gruzu (trochę mocniejsza niż ziemska, żeby się nie dłużyło)

// ---------------------------------------------------------------------------
// Tekstury i geometria
// ---------------------------------------------------------------------------
function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
// segment wieży = dwie kondygnacje okien; okna świecące osobno (mapa emisji)
const lit = Array.from({ length: 12 }, () => Math.random() < 0.45);
const windows = (g, on, off, frame) => {
  for (let r = 0; r < 2; r++) for (let k = 0; k < 6; k++) {
    const x = 8 + k * 20.4, y = 10 + r * 32;
    if (frame) { g.fillStyle = frame; g.fillRect(x - 2, y - 2, 17, 22); }
    const c = lit[r * 6 + k] ? on : off;
    if (c) { g.fillStyle = c; g.fillRect(x, y, 13, 18); }
  }
};
const floorTex = canvasTex(128, 64, (g) => {
  g.fillStyle = '#c9ccd2'; g.fillRect(0, 0, 128, 64);
  g.fillStyle = '#8f949c'; g.fillRect(0, 0, 128, 4); g.fillRect(0, 32, 128, 3);
  windows(g, '#ffe6a0', '#2b3646', '#a4a9b2');
});
const floorGlow = canvasTex(128, 64, (g) => { g.fillStyle = '#000'; g.fillRect(0, 0, 128, 64); windows(g, '#8a6a30', null, null); });
const houseTex = canvasTex(128, 128, (g) => {
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#d8d8d8'; g.fillRect(0, 62, 128, 4);
  for (let r = 0; r < 2; r++) for (let k = 0; k < 4; k++) {
    if (r === 1 && k === 1) { g.fillStyle = '#6a4630'; g.fillRect(38, 84, 20, 44); continue; }
    g.fillStyle = '#e9e9e9'; g.fillRect(8 + k * 30, 14 + r * 66, 22, 30);
    g.fillStyle = (r + k) % 3 ? '#3a4a60' : '#ffe6a0'; g.fillRect(10 + k * 30, 16 + r * 66, 18, 26);
  }
});
// sześcian o środku w zerze; góra i dół dostają gładki kawałek tekstury (dach, strop)
function blockGeo() {
  const g = new THREE.BoxGeometry(1, 1, 1);
  const uv = g.attributes.uv, n = g.attributes.normal;
  for (let i = 0; i < uv.count; i++) if (Math.abs(n.getY(i)) > 0.5) uv.setXY(i, 0.012, 0.75);
  return g;
}
const MAXH = 130, MAXF = 340, MAXRUB = 420, MAXROCK = 240;
const inst = (geo, mat, n) => {
  const m = new THREE.InstancedMesh(geo, mat, n);
  m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  m.setColorAt(0, _col.set(0xffffff));
  for (let i = 0; i < n; i++) m.setMatrixAt(i, ZERO);
  return m;
};
const houses = inst(blockGeo(), new THREE.MeshLambertMaterial({ map: houseTex }), MAXH);
const roofs = inst(new THREE.ConeGeometry(0.76, 1, 4).rotateY(Math.PI / 4), new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), MAXH);
const floors = inst(blockGeo(), new THREE.MeshLambertMaterial({ map: floorTex, emissive: 0xffffff, emissiveMap: floorGlow }), MAXF);
const rubble = inst(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0xffffff }), MAXRUB);
const rocks = inst(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), MAXROCK);
export const meshes = [houses, roofs, floors, rubble, rocks];

// ---------------------------------------------------------------------------
// Kurz: jeden instancjonowany billboard (przezroczystość, rozmiar i kolor na cząstkę)
// ---------------------------------------------------------------------------
const MAXD = 260;
const dust = (() => {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const at = (n) => new THREE.InstancedBufferAttribute(new Float32Array(MAXD * n), n).setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('aPos', at(4)); g.setAttribute('aCol', at(4));
  const tex = canvasTex(128, 128, (c) => {
    for (let i = 0; i < 18; i++) {
      const x = 64 + rand(-26, 26), y = 64 + rand(-26, 26), r = rand(18, 36);
      const gr = c.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, 'rgba(255,255,255,0.3)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = gr; c.fillRect(0, 0, 128, 128);
    }
  });
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: tex } }, transparent: true, depthWrite: false,
    vertexShader: /* glsl */`attribute vec4 aPos; attribute vec4 aCol; varying vec4 vC; varying vec2 vUv;
      void main() {
        vec4 mv = modelViewMatrix * vec4(aPos.xyz, 1.0);
        float a = float(gl_InstanceID) * 2.4, c = cos(a), s = sin(a);
        vUv = position.xy * 0.5 + 0.5;
        // blisko oczu kurz znika, żeby nie zasłaniał widoku
        vC = aCol; vC.a *= smoothstep(2.0, 16.0, -mv.z - aPos.w * 0.6);
        mv.xy += mat2(c, s, -s, c) * position.xy * aPos.w;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`uniform sampler2D map; varying vec4 vC; varying vec2 vUv;
      void main() { float a = texture2D(map, vUv).a * vC.a; if (a < 0.01) discard; gl_FragColor = vec4(vC.rgb, a);
        #include <colorspace_fragment>
      }`,
  });
  const m = new THREE.Mesh(g, mat);
  m.frustumCulled = false; m.renderOrder = 3;
  return { m, g, items: Array.from({ length: MAXD }, () => ({ life: 0, max: 1, p: new THREE.Vector3(), v: new THREE.Vector3() })), i: 0 };
})();
meshes.push(dust.m);
// kurz w punkcie p (układ planety); rgb 0–1
export function puff(p, v, size, grow, life, rgb = [0.34, 0.28, 0.22], alpha = 0.7) {
  const d = dust.items[dust.i]; dust.i = (dust.i + 1) % MAXD;
  d.p.copy(p); d.v.copy(v); d.size = size; d.grow = grow; d.life = d.max = life; d.rgb = rgb; d.a = alpha;
}
function updateDust(dt) {
  const P = dust.g.attributes.aPos, C = dust.g.attributes.aCol;
  const drag = Math.pow(0.35, dt);
  for (let i = 0; i < MAXD; i++) {
    const d = dust.items[i];
    if (d.life <= 0) { P.array[i * 4 + 3] = 0; C.array[i * 4 + 3] = 0; continue; }
    d.life -= dt;
    d.p.addScaledVector(d.v, dt); d.v.multiplyScalar(drag);
    d.size += d.grow * dt * (0.3 + d.life / d.max);
    const k = Math.max(0, d.life / d.max);
    P.setXYZW(i, d.p.x, d.p.y, d.p.z, d.size);
    C.setXYZW(i, d.rgb[0], d.rgb[1], d.rgb[2], d.a * Math.min(1, k * 1.6) * Math.min(1, (1 - k) * 12 + 0.2));
  }
  P.needsUpdate = C.needsUpdate = true;
}
function dustRing(center, up, r, n, size, speed, rgb) {
  for (let k = 0; k < n; k++) {
    tangent(up, k / n * 6.28 + rand(-0.3, 0.3), _d);
    puff(_c.copy(center).addScaledVector(_d, r), _b.copy(_d).multiplyScalar(speed * rand(0.7, 1.3)).addScaledVector(up, rand(1, 4)), size * rand(0.7, 1.2), size * 0.9, rand(2.2, 4), rgb);
  }
}
// kierunek styczny do powierzchni pod kątem a
const _t1 = new THREE.Vector3(), _t2 = new THREE.Vector3();
function tangent(up, a, out) {
  _t1.set(1, 0, 0); if (Math.abs(up.x) > 0.8) _t1.set(0, 0, 1);
  _t1.addScaledVector(up, -_t1.dot(up)).normalize(); _t2.crossVectors(up, _t1);
  return out.copy(_t1).multiplyScalar(Math.cos(a)).addScaledVector(_t2, Math.sin(a));
}

// ---------------------------------------------------------------------------
// Swobodne bryły: gruz, skały, oderwane piętra i dachy
// ---------------------------------------------------------------------------
const bodies = [];
const ring = { rub: 0, rock: 0 };
function addBody(mesh, i, p, v, q, s, o = {}) {
  const b = { mesh, i, p: p.clone(), v: v.clone(), q: q.clone(), w: o.w || new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(o.spin ?? 5),
    s: s.clone(), frag: !!o.frag, life: o.life ?? 60, rest: false, t: 0, col: o.col, dead: false };
  bodies.push(b);
  return b;
}
// gniazdo instancji zajmowane po kolei — najstarszy kawałek znika
function takeSlot(mesh, key, max) {
  const i = ring[key]; ring[key] = (i + 1) % max;
  for (const b of bodies) if (b.mesh === mesh && b.i === i) { b.dead = true; break; }
  return i;
}
export function addRubble(p, v, s, color, o) {
  const i = takeSlot(rubble, 'rub', MAXRUB);
  rubble.setColorAt(i, _col.set(color)); rubble.instanceColor.needsUpdate = true;
  _q.set(rand(-1, 1), rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
  return addBody(rubble, i, p, v, _q, s, o);
}
export function addRock(p, v, r, hot = false, life = 14) {
  const i = takeSlot(rocks, 'rock', MAXROCK);
  // świeżo wyrwana skała żarzy się i stygnie
  rocks.setColorAt(i, hot ? _col.setRGB(4, 1.3, 0.35) : _col.setHex(0x8a6a4e)); rocks.instanceColor.needsUpdate = true;
  _q.set(rand(-1, 1), rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
  const b = addBody(rocks, i, p, v, _q, _s.set(r, r * rand(0.6, 1.1), r), { life });
  b.hot = hot ? 1 : 0;
  return b;
}
const AX = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
// oprzyj bryłę płasko na gruncie: najbliższa ściana do dołu
function layFlat(b, up, k) {
  let best = 0, bi = 1;
  for (let i = 0; i < 3; i++) { const d = _a.copy(AX[i]).applyQuaternion(b.q).dot(up); if (Math.abs(d) > Math.abs(best)) { best = d; bi = i; } }
  _a.copy(AX[bi]).applyQuaternion(b.q); if (best < 0) _a.negate();
  _q2.setFromUnitVectors(_a, up); _q.copy(_q2).multiply(b.q);
  b.q.slerp(_q, k);
}
const _up = new THREE.Vector3();
let breakBudget = 0;
function updateBodies(dt) {
  const alive = isAlive();
  breakBudget = 6;
  const touched = new Set();
  for (let n = bodies.length - 1; n >= 0; n--) {
    const b = bodies[n];
    if (b.dead) { bodies.splice(n, 1); continue; }
    b.life -= dt; b.t += dt;
    if (b.hot > 0) {
      b.hot = Math.max(0, b.hot - dt * 0.4);
      rocks.setColorAt(b.i, _col.setRGB(0.25 + b.hot * 3.7, 0.15 + b.hot * 1.15, 0.08 + b.hot * 0.25)); rocks.instanceColor.needsUpdate = true;
    }
    if (b.life <= 0) { b.mesh.setMatrixAt(b.i, ZERO); touched.add(b.mesh); bodies.splice(n, 1); continue; }
    if (b.rest && b.life > 1) continue;
    if (!b.rest) {
      _up.copy(b.p).normalize();
      if (alive) b.v.addScaledVector(_up, -G * dt); // po wybuchu planety nic nie ciągnie do środka
      b.p.addScaledVector(b.v, dt);
      const w = b.w.length();
      if (w > 0.01) b.q.premultiply(_q.setFromAxisAngle(_a.copy(b.w).divideScalar(w), w * dt));
      if (alive) {
        // podparcie zależne od ułożenia bryły
        let ext = 0;
        for (let i = 0; i < 3; i++) ext += Math.abs(_a.copy(AX[i]).applyQuaternion(b.q).dot(_up)) * b.s.getComponent(i) * (b.mesh === rocks ? 0.8 : 0.42);
        _up.copy(b.p).normalize();
        const r = groundR(_up) + ext * 0.85;
        if (b.p.length() < r) {
          const vn = b.v.dot(_up);
          if (b.frag && vn < -5 && breakBudget > 0) {
            breakBudget--;
            b.mesh.setMatrixAt(b.i, ZERO); touched.add(b.mesh);
            const hit = b.p.clone().setLength(r);
            bodies.splice(n, 1);
            shatter(hit, b.q, b.s, b.v.addScaledVector(_up, -vn * 1.1).multiplyScalar(0.5), b.col);
            continue;
          }
          b.p.setLength(r);
          b.v.addScaledVector(_up, -vn * 1.22).multiplyScalar(0.55);
          b.w.multiplyScalar(0.45);
          if (b.mesh !== rocks) layFlat(b, _up, 0.45);
          if (b.v.lengthSq() < 2.2) { b.rest = true; if (b.mesh !== rocks) layFlat(b, _up, 0.85); }
        }
      }
    }
    const k = Math.min(1, b.life);
    b.mesh.setMatrixAt(b.i, _m.compose(b.p, b.q, _s.copy(b.s).multiplyScalar(k)));
    touched.add(b.mesh);
  }
  for (const m of touched) m.instanceMatrix.needsUpdate = true;
}
// bryła rozpada się na gruz i chmurę kurzu
function shatter(p, q, s, v, color, n = 6) {
  const up = p.clone().normalize();
  for (let k = 0; k < n; k++) {
    _a.set(rand(-0.4, 0.4), rand(-0.3, 0.4), rand(-0.4, 0.4)).multiply(s).applyQuaternion(q);
    _b.copy(_a).normalize().multiplyScalar(rand(2, 7)).addScaledVector(up, rand(1, 5)).add(v);
    // płyty ścian i stropów: szerokie i cienkie, trochę drobnicy
    const slab = k % 3 !== 2;
    _c.set(s.x * rand(0.25, 0.5), slab ? rand(0.4, 0.9) : rand(0.8, 1.8), slab ? s.z * rand(0.2, 0.42) : rand(0.8, 2));
    addRubble(_d.copy(p).add(_a), _b, _c, color ?? 0x9a9a98, { spin: 3, life: rand(70, 110) });
  }
  const sz = Math.max(s.x, s.z) * 0.5;
  for (let k = 0; k < 3; k++) {
    tangent(up, rand(0, 6.28), _d);
    puff(_a.copy(p).addScaledVector(_d, sz * rand(0.2, 1)), _b.copy(_d).multiplyScalar(rand(3, 8)).addScaledVector(up, rand(1, 4)), sz * 0.7, sz * 0.8, rand(2, 3.8));
  }
}

// ---------------------------------------------------------------------------
// Budynki
// ---------------------------------------------------------------------------
export const buildings = [];
const shaking = [], groups = [];
let nFloors = 0, nHouses = 0;
const SINK = 0.8;
const HOUSE_COL = [0xf2e6d0, 0xe8d2b0, 0xd9e4ee, 0xf0d8d8, 0xe6efd8, 0xf0c8a0], ROOF_COL = [0xb2442e, 0x8a3a24, 0x4a5a7a, 0x6a4a3a];
const TOWER_COL = [0xffffff, 0xd6e2f0, 0xeadfce, 0xc4ccd8, 0xf0d0b8];

export function clearCity() {
  buildings.length = shaking.length = groups.length = 0;
  for (const b of bodies) b.mesh.setMatrixAt(b.i, ZERO);
  bodies.length = 0; waves.length = 0;
  nFloors = nHouses = 0;
  for (const m of [houses, roofs, floors, rubble, rocks]) { for (let i = 0; i < m.count; i++) m.setMatrixAt(i, ZERO); m.instanceMatrix.needsUpdate = true; }
  for (const d of dust.items) d.life = 0;
}
// czy miejsce jest wolne (budynki nie nachodzą na siebie)
export function freeSpot(d, w) {
  for (const b of buildings) if (Math.acos(Math.min(1, b.d.dot(d))) * R0 < (b.w + w) * 0.62 + 1.5) return false;
  return true;
}
function base(b) {
  b.r = groundR(b.d) - SINK;
  b.q = new THREE.Quaternion().setFromUnitVectors(Y, b.d).multiply(_q.setFromAxisAngle(Y, b.yaw));
}
export function addHouse(d, yaw) {
  if (nHouses >= MAXH) return null;
  const i = nHouses++;
  const b = { type: 'house', d, yaw, w: rand(8, 12), dp: rand(8, 12), h: rand(7, 11), rh: rand(3, 5), i, n: 1, hp: 3, down: false,
    col: HOUSE_COL[i % HOUSE_COL.length], rcol: ROOF_COL[i % ROOF_COL.length], shake: 0 };
  houses.setColorAt(i, _col.set(b.col)); roofs.setColorAt(i, _col.set(b.rcol));
  base(b); buildings.push(b); setHouse(b);
  return b;
}
export function addTower(d, yaw, tall) {
  const n = tall ? Math.round(rand(7, 10)) : Math.round(rand(4, 7));
  if (nFloors + n > MAXF) return null;
  const w = rand(11, 16), setback = Math.random() < 0.45 ? Math.round(n * rand(0.5, 0.7)) : 99;
  const b = { type: 'tower', d, yaw, w, dp: w * rand(0.8, 1.1), sh: rand(5.2, 6.2), n, n0: n, i0: nFloors, hp: 7, down: false, setback,
    col: TOWER_COL[Math.floor(rand(0, TOWER_COL.length))], shake: 0 };
  b.h = n * b.sh;
  nFloors += n;
  for (let k = 0; k < n; k++) floors.setColorAt(b.i0 + k, _col.set(b.col));
  base(b); buildings.push(b); setTower(b);
  return b;
}
export function finishCity() {
  for (const m of [houses, roofs, floors]) { m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true; }
}
const segScale = (b, k) => (k >= b.setback ? 0.72 : 1);
function setTower(b, tilt = 0) {
  _q.copy(b.q);
  if (tilt) _q.multiply(_q2.setFromAxisAngle(AX[0], tilt));
  for (let k = 0; k < b.n; k++) {
    const s = segScale(b, k);
    _a.set(0, (k + 0.5) * b.sh, 0).applyQuaternion(_q).addScaledVector(b.d, b.r);
    floors.setMatrixAt(b.i0 + k, _m.compose(_a, _q, _s.set(b.w * s, b.sh, b.dp * s)));
  }
  floors.instanceMatrix.needsUpdate = true;
}
function setHouse(b, tilt = 0) {
  _q.copy(b.q);
  if (tilt) _q.multiply(_q2.setFromAxisAngle(AX[0], tilt));
  _a.set(0, b.h / 2, 0).applyQuaternion(_q).addScaledVector(b.d, b.r);
  houses.setMatrixAt(b.i, _m.compose(_a, _q, _s.set(b.w, b.h, b.dp)));
  _a.set(0, b.h + b.rh / 2, 0).applyQuaternion(_q).addScaledVector(b.d, b.r);
  roofs.setMatrixAt(b.i, _m.compose(_a, _q, _s.set(b.w * 1.05, b.rh, b.dp * 1.05)));
  houses.instanceMatrix.needsUpdate = roofs.instanceMatrix.needsUpdate = true;
}
export function countStanding() {
  let n = 0;
  for (const b of buildings) if (!b.down) n++;
  return n;
}

// dźwięk zawalenia (nie częściej niż co chwilę, inaczej robi się szum)
let lastRumble = -9;
function rumble(p, size) {
  const t = performance.now() / 1000;
  if (t - lastRumble < 0.16) return;
  lastRumble = t;
  sfx.explode(planet.localToWorld(_a.copy(p)), size);
}

// zawal budynek od segmentu `from` w górę. dir = kierunek przewracania (styczny), mode: blast / topple / pan
let onDown = null;
function collapse(b, from, dir, mode, power = 1) {
  if (b.n <= 0) return;
  if (b.type === 'house') return collapseHouse(b, dir, mode, power);
  if (b.n - from < 1) return;
  if (from <= 1) from = 0;
  const top = b.n;
  b.n = from; b.h = from * b.sh;
  if (!b.down && from <= b.n0 / 2) { b.down = true; onDown && onDown(b); }
  const segs = [];
  for (let k = from; k < top; k++) segs.push(k);
  rumble(_c.copy(b.d).multiplyScalar(b.r + from * b.sh), 0.8 + segs.length * 0.12);
  dustRing(_t.copy(b.d).multiplyScalar(b.r + from * b.sh + 2), b.d, b.w * 0.5, 7, b.w * 0.42, 7);
  if (mode === 'blast') {
    // rozerwany: każde piętro leci osobno, niższe mocniej
    for (const k of segs) {
      const s = segScale(b, k), hk = (k - from + 0.5) / segs.length;
      _a.set(0, (k + 0.5) * b.sh, 0).applyQuaternion(b.q).addScaledVector(b.d, b.r);
      tangent(b.d, rand(0, 6.28), _b);
      _b.multiplyScalar(0.35).addScaledVector(dir, 1).multiplyScalar((13 - hk * 7) * power * rand(0.8, 1.2)).addScaledVector(b.d, rand(3, 9) * power);
      addBody(floors, b.i0 + k, _a, _b, b.q, _s.set(b.w * s, b.sh, b.dp * s), { frag: true, col: b.col, spin: 1.6, life: 90 });
    }
    return;
  }
  const g = { b, segs, from, t: 0, y: 0, vy: 0, th: 0, mode, dir: dir.clone(), H: segs.length * b.sh,
    ax: new THREE.Vector3().crossVectors(b.d, dir).normalize(), om: mode === 'topple' ? 0.16 * power : rand(0.015, 0.05), lost: 0 };
  groups.push(g);
}
const _t = new THREE.Vector3(), NOVEL = new THREE.Vector3();
function collapseHouse(b, dir, mode, power) {
  if (b.ruin && mode !== 'blast') return;
  if (!b.down) { b.down = true; onDown && onDown(b); }
  _t.copy(b.d).multiplyScalar(b.r + 2);
  rumble(_t, 0.7);
  dustRing(_t, b.d, b.w * 0.45, 5, b.w * 0.4, 6);
  if (mode === 'blast') {
    b.n = 0; b.h = 0;
    houses.setMatrixAt(b.i, ZERO); houses.instanceMatrix.needsUpdate = true;
    _a.copy(b.d).multiplyScalar(b.r + 7);
    addBody(roofs, b.i, _a, _b.copy(dir).multiplyScalar(rand(6, 13) * power).addScaledVector(b.d, rand(9, 15) * power), b.q, _s.set(b.w, b.rh, b.dp), { spin: 2.4, life: 80 });
    for (let k = 0; k < 7; k++) {
      _a.set(rand(-0.5, 0.5) * b.w, rand(0.1, 0.9) * 7, rand(-0.5, 0.5) * b.dp).applyQuaternion(b.q);
      _b.copy(_a).addScaledVector(b.d, -_a.dot(b.d)).normalize().multiplyScalar(4).addScaledVector(dir, rand(5, 13) * power).addScaledVector(b.d, rand(4, 12) * power);
      _a.addScaledVector(b.d, b.r);
      addRubble(_a, _b, _c.set(b.w * rand(0.25, 0.5), rand(0.35, 0.7), rand(2, 4.5)), b.col, { spin: 4, life: rand(70, 110) });
    }
    return;
  }
  b.ruin = true;
  groups.push({ b, house: true, t: 0, mode, dir: dir.clone(), ax: new THREE.Vector3().crossVectors(b.d, dir).normalize(), h0: b.h, dur: rand(0.9, 1.4) });
}

function updateGroups(dt) {
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i], b = g.b;
    g.t += dt;
    if (g.house) {
      // dom: ściany siadają, dach opada na gruzy i zostaje przekrzywiony
      const k = Math.min(1, g.t / g.dur), e = k * k;
      const hh = g.h0 * (1 - 0.82 * e);
      if (b.n <= 0) { groups.splice(i, 1); continue; }
      b.h = hh;
      _q.setFromAxisAngle(g.ax, 0.1 * e).multiply(b.q);
      _a.copy(b.d).multiplyScalar(b.r + hh / 2);
      houses.setMatrixAt(b.i, _m.compose(_a, _q, _s.set(b.w * (1 + 0.12 * e), hh, b.dp * (1 + 0.12 * e))));
      _q.setFromAxisAngle(g.ax, 0.32 * e).multiply(b.q);
      _a.copy(b.d).multiplyScalar(b.r + hh + b.rh * 0.42).addScaledVector(g.dir, 2.2 * e);
      roofs.setMatrixAt(b.i, _m.compose(_a, _q, _s.set(b.w * 1.05, b.rh * (1 - 0.25 * e), b.dp * 1.05)));
      houses.instanceMatrix.needsUpdate = roofs.instanceMatrix.needsUpdate = true;
      if (!g.mid && k > 0.45) {
        g.mid = true;
        for (let j = 0; j < 4; j++) {
          tangent(b.d, rand(0, 6.28), _d);
          _a.copy(b.d).multiplyScalar(b.r + 3).addScaledVector(_d, b.w * 0.5);
          addRubble(_a, _b.copy(_d).multiplyScalar(rand(2, 5)).addScaledVector(b.d, 2), _c.set(rand(2, 4.5), rand(0.35, 0.7), rand(1.5, 3)), b.col, { spin: 2.5, life: rand(70, 110) });
        }
      }
      if (k >= 1) { dustRing(_t.copy(b.d).multiplyScalar(b.r + 1.5), b.d, b.w * 0.6, 6, b.w * 0.4, 5); groups.splice(i, 1); }
      continue;
    }
    const baseR = b.r + g.from * b.sh;
    if (g.mode === 'topple') {
      // wieża obraca się wokół krawędzi podstawy jak ścięte drzewo, potem pęka w locie
      g.om += 1.6 * (G / g.H) * Math.sin(g.th + 0.06) * dt;
      g.th += g.om * dt;
      const brk = g.th > 0.62;
      _q.setFromAxisAngle(g.ax, g.th); _q2.copy(_q).multiply(b.q);
      for (const k of g.segs) {
        const s = segScale(b, k);
        _a.copy(b.d).multiplyScalar((k - g.from + 0.5) * b.sh).addScaledVector(g.dir, -b.w * 0.45).applyQuaternion(_q);
        if (brk) { _b.copy(g.ax).multiplyScalar(g.om).cross(_a); }
        _a.addScaledVector(b.d, baseR).addScaledVector(g.dir, b.w * 0.45);
        if (brk) addBody(floors, b.i0 + k, _a, _b, _q2, _s.set(b.w * s, b.sh, b.dp * s), { frag: true, col: b.col, w: g.ax.clone().multiplyScalar(g.om * rand(0.7, 1.4)), life: 90 });
        else floors.setMatrixAt(b.i0 + k, _m.compose(_a, _q2, _s.set(b.w * s, b.sh, b.dp * s)));
      }
      floors.instanceMatrix.needsUpdate = true;
      if (Math.random() < dt * 9) { tangent(b.d, rand(0, 6.28), _d); puff(_a.copy(b.d).multiplyScalar(baseR + rand(0, 3)).addScaledVector(_d, b.w * 0.5), _b.copy(_d).multiplyScalar(4), b.w * 0.3, b.w * 0.3, 2.2); }
      if (brk) groups.splice(i, 1);
    } else {
      // składa się w dół: najniższe piętro pęka, wyższe siadają na nim
      g.vy = Math.min(19, g.vy + 8.5 * dt);
      g.y += g.vy * dt;
      g.th += g.om * dt * (1 + g.y * 0.12);
      while (g.segs.length && (g.segs[0] - g.from + 0.55) * b.sh - g.y < 0) {
        const k = g.segs.shift(), s = segScale(b, k);
        floors.setMatrixAt(b.i0 + k, ZERO);
        _t.copy(b.d).multiplyScalar(baseR + 1.2 + g.lost * 0.5);
        g.lost++;
        shatter(_t, b.q, _s.set(b.w * s * 1.15, b.sh * 0.5, b.dp * s * 1.15).clone(), NOVEL, b.col, g.segs.length ? 4 : 6);
        dustRing(_t, b.d, b.w * 0.55, 5, b.w * 0.42, 9);
        if (g.lost % 2) rumble(_t, 0.9);
        g.vy *= 0.8;
      }
      _q.setFromAxisAngle(g.ax, Math.min(0.5, g.th)); _q2.copy(_q).multiply(b.q);
      for (const k of g.segs) {
        const s = segScale(b, k);
        _a.copy(b.d).multiplyScalar((k - g.from + 0.5) * b.sh - g.y).applyQuaternion(_q).addScaledVector(b.d, baseR);
        floors.setMatrixAt(b.i0 + k, _m.compose(_a, _q2, _s.set(b.w * s, b.sh, b.dp * s)));
      }
      floors.instanceMatrix.needsUpdate = true;
      if (!g.segs.length) groups.splice(i, 1);
    }
  }
  for (let i = shaking.length - 1; i >= 0; i--) {
    const b = shaking[i];
    b.shake -= dt;
    const tilt = b.shake > 0 && b.n > 0 && !b.ruin ? Math.sin(b.shake * 26) * 0.022 * Math.min(1, b.shake) : 0;
    if (b.n > 0 && !b.ruin) { if (b.type === 'house') setHouse(b, tilt); else setTower(b, tilt); }
    if (b.shake <= 0) shaking.splice(i, 1);
  }
}
function shakeB(b, t) { if (b.shake <= 0) shaking.push(b); b.shake = Math.max(b.shake, t); }

// ---------------------------------------------------------------------------
// Uszkodzenia od wybuchu. c = kierunek środka, pr = odległość wybuchu od środka planety, Rm = promień (m)
// ---------------------------------------------------------------------------
const _dir = new THREE.Vector3();
function away(b, c) {
  _dir.subVectors(b.d, c); _dir.addScaledVector(b.d, -_dir.dot(b.d));
  if (_dir.lengthSq() < 1e-8) tangent(b.d, rand(0, 6.28), _dir);
  return _dir.normalize();
}
export function blastCity(c, pr, Rm, soft = false) {
  for (const b of buildings) {
    if (b.n <= 0) continue;
    const dist = Math.acos(Math.min(1, b.d.dot(c))) * R0 - b.w * 0.5;
    if (dist > Rm) continue;
    const hp = pr - b.r;
    if (hp - Rm > b.h + 2) continue;              // wybuch wysoko nad dachem
    // słabe trafienia tylko kruszą, aż budynek się podda
    if (Rm < b.hp && !soft) {
      b.hp -= Rm; shakeB(b, 0.9);
      const at = clamp(hp, 1, Math.max(1, b.h));
      for (let k = 0; k < 3; k++) {
        _a.copy(b.d).multiplyScalar(b.r + at).addScaledVector(away(b, c), -b.w * 0.5);
        addRubble(_a, _b.copy(_dir).multiplyScalar(-rand(2, 6)).addScaledVector(b.d, rand(1, 4)), _c.set(rand(0.6, 1.6), rand(0.3, 0.7), rand(0.6, 1.4)), b.col, { life: 40 });
      }
      puff(_a, _b, 2.5, 3, 2);
      continue;
    }
    const near = dist < Rm * 0.45;
    const cut = b.type === 'tower' ? clamp(Math.floor((hp - Rm * 0.7) / b.sh), 0, b.n - 1) : 0;
    collapse(b, cut, away(b, c), soft ? 'pan' : near ? 'blast' : 'topple', clamp(0.7 + Rm / 45, 0.8, 1.7));
  }
  // leżący gruz też podrywa
  if (!soft) for (const b of bodies) {
    if (!b.rest) continue;
    _a.copy(b.p).normalize();
    const dist = Math.acos(Math.min(1, _a.dot(c))) * R0;
    if (dist > Rm) continue;
    b.rest = false;
    _b.copy(b.p).addScaledVector(c, -b.p.length()).normalize();
    b.v.copy(_b).multiplyScalar(rand(4, 14)).addScaledVector(_a, rand(5, 13));
    b.w.set(rand(-4, 4), rand(-4, 4), rand(-4, 4));
  }
}
// teren się zmienił: gruz opada, budynki podmyte kraterem się składają
export function groundChanged(c, Rm) {
  for (const b of bodies) if (b.rest && Math.acos(Math.min(1, _a.copy(b.p).normalize().dot(c))) * R0 < Rm * 1.6) b.rest = false;
  for (const b of buildings) {
    if (b.n <= 0 || Math.acos(Math.min(1, b.d.dot(c))) * R0 > Rm * 1.7) continue;
    const r = groundR(b.d) - SINK;
    if (Math.abs(r - b.r) > 3.5) { collapse(b, 0, away(b, c).negate(), 'pan'); continue; }
    if (b.ruin) continue;
    b.r = r;
    if (b.type === 'house') setHouse(b); else setTower(b);
  }
}

// ---------------------------------------------------------------------------
// Fala uderzeniowa: biegnie po krzywiźnie planety, niesie ścianę kurzu i dopiero gdy dotrze do
// budynku, przewraca go (dalej — składa, jeszcze dalej — tylko trzęsie)
// ---------------------------------------------------------------------------
export const waves = [];
const SEG = 72, ROWS = 4;
class WaveMesh {
  constructor() {
    const g = new THREE.BufferGeometry(), idx = [];
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array((SEG + 1) * ROWS * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const col = new Float32Array((SEG + 1) * ROWS * 4);
    // rzędy: ogon kurzu, grzbiet, czoło, świecąca krawędź
    const C = [[0.3, 0.23, 0.17, 0], [0.42, 0.33, 0.24, 0.68], [0.62, 0.52, 0.4, 0.5], [0.9, 0.8, 0.62, 0]];
    for (let r = 0; r < ROWS; r++) for (let s = 0; s <= SEG; s++) for (let k = 0; k < 4; k++) col[(r * (SEG + 1) + s) * 4 + k] = C[r][k];
    g.setAttribute('color', new THREE.BufferAttribute(col, 4));
    for (let r = 0; r < ROWS - 1; r++) for (let s = 0; s < SEG; s++) { const a = r * (SEG + 1) + s, b = a + SEG + 1; idx.push(a, b, a + 1, a + 1, b, b + 1); }
    g.setIndex(idx);
    this.mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    this.m = new THREE.Mesh(g, this.mat);
    this.m.frustumCulled = false; this.m.visible = false; this.m.renderOrder = 2;
    this.used = false;
    this.noise = Array.from({ length: SEG + 1 }, (_, i) => 0.7 + 0.5 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.6)));
    this.noise[SEG] = this.noise[0];
  }
  set(w) {
    const p = this.m.geometry.attributes.position, k = 1 - w.front / w.max;
    const H = w.height * Math.min(1, w.front / 12) * (0.35 + 0.65 * k), L = Math.min(w.front * 0.6, 9 + w.height * 1.6);
    const off = [-L, -L * 0.3, 0, 1.5], up = [0.3, 1, 0.45, 0.1];
    for (let s = 0; s <= SEG; s++) {
      tangent(w.c, s / SEG * Math.PI * 2, _d);
      const n = this.noise[s];
      let r = 0;
      for (let q = 0; q < ROWS; q++) {
        const a = Math.max(0, w.front + off[q] * (0.8 + n * 0.3)) / R0;
        _a.copy(w.c).multiplyScalar(Math.cos(a)).addScaledVector(_d, Math.sin(a));
        if (q === 0 || q === 2) r = Math.max(groundR(_a), R0 - 0.8);
        _a.multiplyScalar(r + H * up[q] * n);
        p.setXYZ(q * (SEG + 1) + s, _a.x, _a.y, _a.z);
      }
    }
    p.needsUpdate = true;
    this.mat.opacity = Math.min(1, k * 2);
  }
}
const waveMeshes = [new WaveMesh(), new WaveMesh(), new WaveMesh()];
for (const w of waveMeshes) meshes.push(w.m);
// c = kierunek, Rm = promień krateru; opts.max — zasięg, opts.speed, opts.kill (fala globalna: niszczy wszystko)
export function shockwave(c, Rm, o = {}) {
  const mesh = waveMeshes.find(m => !m.used) || null;
  const w = { c: c.clone(), front: Rm * 0.6, max: o.max ?? Rm * 2.3 + 14, speed: o.speed ?? 34 + Rm * 0.9, height: o.height ?? clamp(Rm * 0.16, 1.5, 9), kill: !!o.kill, mesh, amp: clamp(Rm * 0.035, 0.3, 2.4), Rm, dustT: 0, hit: new Set() };
  if (mesh) { mesh.used = true; mesh.m.visible = true; mesh.set(w); }
  waves.push(w);
  while (waves.length > 6) endWave(waves.shift());
  return w;
}
function endWave(w) { if (w.mesh) { w.mesh.used = false; w.mesh.m.visible = false; } }
let onFront = null;
function updateWaves(dt) {
  for (let i = waves.length - 1; i >= 0; i--) {
    const w = waves[i];
    const prev = w.front;
    w.front += w.speed * dt;
    if (!w.kill) w.speed *= Math.pow(0.62, dt);
    if (w.front >= w.max || !isAlive()) { endWave(w); waves.splice(i, 1); continue; }
    if (w.mesh) w.mesh.set(w);
    const s = w.kill ? 1 : 1 - (w.front - w.Rm) / (w.max - w.Rm);
    const c0 = Math.cos(prev / R0), c1 = Math.cos(w.front / R0);
    for (const b of buildings) {
      if (b.n <= 0 || w.hit.has(b)) continue;
      const dot = b.d.dot(w.c);
      if (dot > c0 || dot < c1) continue;
      w.hit.add(b);
      if (w.kill) collapse(b, 0, away(b, w.c), Math.random() < 0.5 ? 'topple' : 'pan', 1.2);
      else if (s > 0.62) collapse(b, 0, away(b, w.c), 'topple', 0.8 + s * 0.5);
      else if (s > 0.36) {
        if (Math.random() < 0.6) collapse(b, 0, away(b, w.c), 'pan');
        else if (b.type === 'tower') collapse(b, Math.max(2, Math.floor(b.n * rand(0.45, 0.75))), away(b, w.c), 'topple', 0.8);
        else shakeB(b, 1.6);
      } else shakeB(b, 1.2 + s);
    }
    onFront && onFront(w, c0, c1, s);
    // kłęby kurzu na czole fali
    w.dustT += dt * Math.min(60, 14 + w.front * 0.5) * Math.max(0.2, s);
    while (w.dustT > 1) {
      w.dustT--;
      tangent(w.c, rand(0, 6.28), _d);
      const a = w.front / R0;
      _t.copy(w.c).multiplyScalar(Math.cos(a)).addScaledVector(_d, Math.sin(a));
      const h = w.height;
      puff(_a.copy(_t).multiplyScalar(groundR(_t) + h * 0.4), _b.copy(_d).multiplyScalar(w.speed * 0.35).addScaledVector(_t, rand(1, 4)), h * rand(0.7, 1.2), h * 0.7, rand(1.6, 3));
    }
  }
}

// ---------------------------------------------------------------------------
// Kolizje z budynkami (punkt w układzie planety). n = normalna ściany w układzie planety
// ---------------------------------------------------------------------------
const hitInfo = { b: null, h: 0, n: new THREE.Vector3() };
export function buildingAt(p, margin = 0) {
  const len = p.length();
  _a.copy(p).divideScalar(len);
  for (const b of buildings) {
    if (b.n <= 0 || len > b.r + b.h + margin || len < b.r - 2) continue;
    if (b.d.dot(_a) < 0.985) continue;
    _b.copy(p).addScaledVector(b.d, -b.r).applyQuaternion(_q.copy(b.q).invert());
    const s = b.type === 'tower' && _b.y > b.setback * b.sh ? 0.72 : 1;
    const hx = b.w * s / 2 + margin, hz = b.dp * s / 2 + margin;
    if (Math.abs(_b.x) > hx || Math.abs(_b.z) > hz || _b.y > b.h + margin) continue;
    const px = hx - Math.abs(_b.x), pz = hz - Math.abs(_b.z), py = b.h + margin - _b.y;
    if (py < px && py < pz) hitInfo.n.set(0, 1, 0); else if (px < pz) hitInfo.n.set(Math.sign(_b.x), 0, 0); else hitInfo.n.set(0, 0, Math.sign(_b.z));
    hitInfo.n.applyQuaternion(b.q);
    hitInfo.b = b; hitInfo.h = _b.y;
    return hitInfo;
  }
  return null;
}
// staranowanie w locie: budynek łamie się na wysokości uderzenia
export function ram(p, dir) {
  const h = buildingAt(p, 0.6);
  if (!h) return false;
  const b = h.b;
  _dir.copy(dir).addScaledVector(b.d, -dir.dot(b.d));
  if (_dir.lengthSq() < 0.01) tangent(b.d, 0, _dir);
  _dir.normalize();
  const d = _dir.clone(), cut = b.type === 'tower' ? clamp(Math.floor(h.h / b.sh), 0, b.n - 1) : 0;
  collapse(b, cut, d, b.type === 'house' ? 'blast' : 'topple', 1.1);
  return true;
}

export function initCity(o) {
  planet = o.planet; R0 = o.R0; groundR = o.groundR; env.alive = o.alive; onDown = o.onDown; onFront = o.onFront;
  for (const m of meshes) planet.add(m);
}
export function setCityVisible(v) { for (const m of [houses, roofs, floors, rubble, rocks]) m.visible = v; if (!v) for (const w of waveMeshes) { w.used = false; w.m.visible = false; } }
export function setRocksVisible(v) { rocks.visible = v; }
export function updateCity(dt) {
  updateWaves(dt);
  updateGroups(dt);
  updateBodies(dt);
  updateDust(dt);
}
export const debug = { bodies, groups, dust };
