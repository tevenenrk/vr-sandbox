// Miasta na małej planecie. Budynek to konstrukcja z bloków (4 na piętro): trafienie wyrywa bloki w miejscu
// uderzenia, a potem liczy się podparcie — gdy reszta nie utrzyma góry, wieża trzeszczy i wali się w stronę
// ubytku, uderza w sąsiadów i rozpada się na gruz, który toczy się i układa w stosy. Do tego kurz i fala
// uderzeniowa biegnąca po powierzchni. Wszystko w układzie planety (środek = 0,0,0) i na
// instancjach — kilka wywołań rysowania niezależnie od liczby odłamków.
import * as THREE from 'three';
import { rand, clamp, state } from './core.js';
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
// dolna część tekstury = wnętrze widoczne w wyrwie: stropy, ściany działowe, pręty
const interior = (g, y0, h, rows) => {
  g.fillStyle = '#4a443e'; g.fillRect(0, y0, 128, h);
  for (let r = 0; r < rows; r++) {
    const y = y0 + r * h / rows;
    g.fillStyle = '#2b2724'; g.fillRect(0, y + 8, 128, h / rows - 12);
    g.fillStyle = '#6b6055'; for (const x of [18, 57, 96]) g.fillRect(x, y + 8, 5, h / rows - 8);
    g.fillStyle = '#a29a90'; g.fillRect(0, y, 128, 8);
    g.fillStyle = '#7a4a30'; for (let x = 6; x < 128; x += 13) g.fillRect(x, y + 7, 2, 6);
  }
};
const floorTex = canvasTex(128, 128, (g) => {
  g.fillStyle = '#c9ccd2'; g.fillRect(0, 0, 128, 64);
  g.fillStyle = '#8f949c'; g.fillRect(0, 0, 128, 4); g.fillRect(0, 32, 128, 3);
  windows(g, '#ffe6a0', '#2b3646', '#a4a9b2');
  interior(g, 64, 64, 2);
});
const floorGlow = canvasTex(128, 128, (g) => { g.fillStyle = '#000'; g.fillRect(0, 0, 128, 128); windows(g, '#8a6a30', null, null); });
const houseTex = canvasTex(128, 192, (g) => {
  interior(g, 128, 64, 2);
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#d8d8d8'; g.fillRect(0, 62, 128, 4);
  for (let r = 0; r < 2; r++) for (let k = 0; k < 4; k++) {
    if (r === 1 && k === 1) { g.fillStyle = '#6a4630'; g.fillRect(38, 84, 20, 44); continue; }
    g.fillStyle = '#e9e9e9'; g.fillRect(8 + k * 30, 14 + r * 66, 22, 30);
    g.fillStyle = (r + k) % 3 ? '#3a4a60' : '#ffe6a0'; g.fillRect(10 + k * 30, 16 + r * 66, 18, 26);
  }
});
// blok budynku: ściany zewnętrzne to lokalne +X i +Z (elewacja), −X i −Z to wnętrze, góra i dół — strop.
// f = jaka część tekstury (od góry) to elewacja
function blockGeo(f) {
  const g = new THREE.BoxGeometry(1, 1, 1), uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    const face = i >> 2, u = uv.getX(i), v = uv.getY(i);
    if (face === 2 || face === 3) uv.setXY(i, 0.012, 1 - f * 0.25);
    else if (face === 0 || face === 4) uv.setXY(i, (face ? 0.5 : 0) + u * 0.5, 1 - f + v * f);
    else uv.setXY(i, u, v * (1 - f));
  }
  return g;
}
const MAXH = 130, MAXF = 340, MAXRUB = 520, MAXROCK = 240;
const inst = (geo, mat, n) => {
  const m = new THREE.InstancedMesh(geo, mat, n);
  m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  m.setColorAt(0, _col.set(0xffffff));
  for (let i = 0; i < n; i++) m.setMatrixAt(i, ZERO);
  return m;
};
const houses = inst(blockGeo(2 / 3), new THREE.MeshLambertMaterial({ map: houseTex }), MAXH * 4);
const roofs = inst(new THREE.ConeGeometry(0.76, 1, 4).rotateY(Math.PI / 4), new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), MAXH);
const floors = inst(blockGeo(0.5), new THREE.MeshLambertMaterial({ map: floorTex, emissive: 0xffffff, emissiveMap: floorGlow }), MAXF * 4);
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
    s: s.clone(), frag: !!o.frag, life: o.life ?? 60, rest: false, t: 0, col: o.col, dead: false,
    src: o.src || null, vol: s.x * s.y * s.z, bound: s.length() / 2, I: s.lengthSq() / 14, still: 0, cov: null, tough: rand(6, 11) };
  bodies.push(b);
  return b;
}
// gniazdo instancji zajmowane po kolei — najstarszy kawałek znika
function takeSlot(mesh, key, max) {
  const i = ring[key]; ring[key] = (i + 1) % max;
  for (const b of bodies) if (b.mesh === mesh && b.i === i) { b.dead = true; uncover(b); break; }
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
// --- stosy gruzu: siatka komórek na powierzchni pamięta wysokość gruntu i tego, co już na nim leży ---
const CELL = 2.5;
let grid = new Map(), groundVer = 0;
function gcell(p) {
  const k = R0 / p.length() / CELL, x = Math.round(p.x * k), y = Math.round(p.y * k), z = Math.round(p.z * k);
  const key = (x + 256) * 262144 + (y + 256) * 512 + z + 256;
  let c = grid.get(key);
  if (!c) grid.set(key, c = { h: 0, on: [], ver: -1, g: 0 });
  if (c.ver !== groundVer) { c.ver = groundVer; c.g = groundR(_gd.copy(p).normalize()); }
  return c;
}
const _gd = new THREE.Vector3(), _g1 = new THREE.Vector3(), _g2 = new THREE.Vector3(), _gp = new THREE.Vector3();
let avgG = 0;                     // średnia wysokość gruntu wokół ostatnio badanego punktu
// normalna powierzchni razem ze stosem (z niej bierze się zsuwanie i naturalny kąt zsypu)
function surfNormal(p, up, out) {
  tangent(up, 0, _g1); _g2.crossVectors(up, _g1);
  avgG = 0;
  const H = (d, s) => { const c = gcell(_gp.copy(p).addScaledVector(d, s * CELL)); avgG += c.g / 4; return c.g + Math.min(c.h, 9); };
  const a = clamp((H(_g1, 1) - H(_g1, -1)) / (2 * CELL), -1.2, 1.2), b = clamp((H(_g2, 1) - H(_g2, -1)) / (2 * CELL), -1.2, 1.2);
  return out.copy(up).addScaledVector(_g1, -a).addScaledVector(_g2, -b).normalize();
}
// leżąca bryła podnosi poziom w zajętych komórkach
function cover(b, up) {
  tangent(up, 0, _g1); _g2.crossVectors(up, _g1);
  const A = axes(b), ext = (d) => Math.abs(A[0].dot(d)) + Math.abs(A[1].dot(d)) + Math.abs(A[2].dot(d));
  const ex = ext(_g1), ez = ext(_g2), ey = ext(up);
  const nx = Math.max(1, Math.round(ex * 1.7 / CELL)), nz = Math.max(1, Math.round(ez * 1.7 / CELL));
  const add = Math.min(ey * 1.7, b.vol / (nx * nz * CELL * CELL));
  b.cov = [];
  const o = _g1.clone(), q = _g2.clone();
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
    const c = gcell(_gp.copy(b.p).addScaledVector(o, (i - (nx - 1) / 2) * CELL).addScaledVector(q, (j - (nz - 1) / 2) * CELL));
    c.h += add; c.on.push(b); b.cov.push([c, add]);
  }
}
// bryła znika albo rusza: to, co na niej leżało, traci oparcie
function uncover(b) {
  if (!b.cov) return;
  const cov = b.cov; b.cov = null;
  for (const [c, add] of cov) {
    c.h = Math.max(0, c.h - add);
    const i = c.on.indexOf(b); if (i >= 0) c.on.splice(i, 1);
    for (const o of c.on.slice()) if (o.p.lengthSq() > b.p.lengthSq()) wake(o);
  }
}
function wake(b) { if (!b.rest) return; b.rest = false; b.still = 0; b.t = Math.min(b.t, 1); uncover(b); }

const _ax = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
// półosie bryły w układzie planety
function axes(b) {
  const box = b.mesh === rocks ? 0.8 : 0.5;
  _ax[0].set(b.s.x * box, 0, 0).applyQuaternion(b.q); _ax[1].set(0, b.s.y * box, 0).applyQuaternion(b.q); _ax[2].set(0, 0, b.s.z * box).applyQuaternion(b.q);
  return _ax;
}
const _up = new THREE.Vector3(), _nn = new THREE.Vector3(), _r = new THREE.Vector3(), _vr = new THREE.Vector3(), _tt = new THREE.Vector3(), _x = new THREE.Vector3();
// impuls w punkcie styku r (od środka bryły): odbicie, tarcie i moment obrotowy. Zwraca prędkość uderzenia.
function contact(b, r, n, mu) {
  _vr.copy(b.w).cross(r).add(b.v);
  const vn = _vr.dot(n);
  if (vn >= 0) return 0;
  const jn = -vn * (vn < -2 ? 1.16 : 1) / (1 + _x.copy(r).cross(n).lengthSq() / b.I);
  _tt.copy(_vr).addScaledVector(n, -vn);
  const vt = _tt.length();
  b.v.addScaledVector(n, jn); b.w.addScaledVector(_x.copy(r).cross(n), jn / b.I);
  if (vt > 1e-3) {
    _tt.divideScalar(vt);
    const jt = Math.min(mu * jn, vt / (1 + _x.copy(r).cross(_tt).lengthSq() / b.I));
    b.v.addScaledVector(_tt, -jt); b.w.addScaledVector(_x.copy(r).cross(_tt), -jt / b.I);
  }
  return -vn;
}
let breakBudget = 0, bodyTick = 0;
// jeden krok bryły; zwraca true, gdy się rozpadła
function stepBody(b, dt, alive, tick) {
  _up.copy(b.p).normalize();
  if (alive) b.v.addScaledVector(_up, -G * dt); // po wybuchu planety nic nie ciągnie do środka
  b.p.addScaledVector(b.v, dt);
  const w = b.w.length();
  if (w > 9) b.w.multiplyScalar(9 / w);
  if (w > 0.01) b.q.premultiply(_q.setFromAxisAngle(_a.copy(b.w).normalize(), Math.min(w, 9) * dt)).normalize();
  if (!alive) return false;
  const len = b.p.length(), c = gcell(b.p), rock = b.mesh === rocks;
  // ściany i dachy stojących budynków; duży kawałek uszkadza to, w co trafił
  if (tick && len < R0 + 90 && len > c.g && (b.t > 0.6 || !b.src) && b.v.lengthSq() > 4) {
    const h = buildingAt(b.p, 0);
    if (h) {
      _nn.copy(h.n);
      const t = h.b, hit = Math.max(0, -b.v.dot(_nn));
      if (b.vol > 30 && hit > 6 && breakBudget > 0) {
        const at = b.p.clone(), v = b.v.clone();
        hitBuilding(t, at, 2.6 * Math.min(1.25, Math.cbrt(b.vol / 180)) * Math.min(1.2, hit / 13), v.clone().normalize(), 0.5);
        if (b.frag) { breakBudget--; crush(b, at, v.multiplyScalar(0.35)); return true; }
      }
      b.p.addScaledVector(_nn, Math.min(h.depth, 0.6));
      contact(b, _r.copy(_nn).multiplyScalar(-Math.min(b.s.x, b.s.y, b.s.z) * 0.5), _nn, 0.5);
      if (_nn.dot(_up) > 0.8 && b.v.lengthSq() < 2) { b.v.multiplyScalar(0.8); b.w.multiplyScalar(0.8); }
    }
  }
  if (len > c.g + c.h + b.bound + 2.5) { b.still = 0; return false; }
  // podłoże: grunt razem z tym, co już na nim leży
  _up.copy(b.p).normalize();
  surfNormal(b.p, _up, _nn);
  const base = (avgG * 2 + c.g) / 3 + Math.min(c.h, 9);
  const d0 = (b.p.length() - base) * _nn.dot(_up);
  let pen = 0, sum = 0;
  if (rock) { const rad = b.s.x * 0.8; pen = rad - d0; if (pen > 0) { sum = 1; _r.copy(_nn).multiplyScalar(-rad); } }
  else {
    const A = axes(b);
    _r.set(0, 0, 0);
    for (let i = 0; i < 8; i++) {
      _a.copy(A[0]).multiplyScalar(i & 1 ? 1 : -1).addScaledVector(A[1], i & 2 ? 1 : -1).addScaledVector(A[2], i & 4 ? 1 : -1);
      const d = -(d0 + _a.dot(_nn)) + 0.03;
      if (d > 0) { _r.addScaledVector(_a, d); sum += d; pen = Math.max(pen, d); }
    }
    if (sum) _r.divideScalar(sum);
  }
  if (!sum || pen <= 0) { b.still = 0; return false; }
  const hit = contact(b, _r, _nn, rock ? 0.5 : 0.62);
  if (b.frag && hit > b.tough && breakBudget > 0) {
    breakBudget--;
    crush(b, b.p.clone().addScaledVector(_nn, pen), b.v.clone().multiplyScalar(0.8));
    return true;
  }
  if (hit > 6 && b.vol > 3) puff(_a.copy(b.p).add(_r), _b.copy(_nn).multiplyScalar(1.5), Math.min(5, b.bound * 0.7), 2.5, 1.6);
  b.p.addScaledVector(_nn, Math.max(0, pen - 0.03) * (pen > 1 ? 0.35 : 0.8));
  b.w.multiplyScalar(Math.exp(-dt * (rock ? 1.2 : 3))); b.v.multiplyScalar(Math.exp(-dt * 0.5));
  const slow = b.v.lengthSq() < 0.5 && b.w.lengthSq() < 0.35;
  b.still = slow ? b.still + dt : 0;
  if (b.still > 0.25 || (b.t > 7 && b.v.lengthSq() < 4)) { b.rest = true; b.v.set(0, 0, 0); b.w.set(0, 0, 0); cover(b, _up); }
  return false;
}
function crush(b, p, v) { b.mesh.setMatrixAt(b.i, ZERO); b.mesh.instanceMatrix.needsUpdate = true; b.dead = true; shatter(p, b.q, b.s, v, b.col, b.vol > 60 ? 6 : 4); }
const bigs = [];
// duże kawałki rozpychają się nawzajem, zamiast przenikać
function collideBigs() {
  bigs.length = 0;
  for (const b of bodies) if (b.frag && !b.rest && !b.dead && b.t > 0.25 && bigs.push(b) >= 60) break;
  for (let i = 0; i < bigs.length; i++) for (let j = i + 1; j < bigs.length; j++) {
    const a = bigs[i], b = bigs[j], R = (Math.min(a.s.x, a.s.y, a.s.z) + Math.min(b.s.x, b.s.y, b.s.z)) * 0.48;
    _a.subVectors(b.p, a.p);
    const d2 = _a.lengthSq();
    if (d2 > R * R || d2 < 1e-4) continue;
    const d = Math.sqrt(d2); _a.divideScalar(d);
    const push = Math.min(0.25, (R - d) * 0.3), vn = _b.subVectors(b.v, a.v).dot(_a);
    a.p.addScaledVector(_a, -push); b.p.addScaledVector(_a, push);
    if (vn < 0) { a.v.addScaledVector(_a, vn * 0.55); b.v.addScaledVector(_a, -vn * 0.55); }
  }
}
function updateBodies(dt) {
  const alive = isAlive();
  breakBudget = 5; bodyTick++;
  const touched = new Set(), sub = dt > 0.026 ? 2 : 1;
  if (alive) collideBigs();
  for (let n = bodies.length - 1; n >= 0; n--) {
    const b = bodies[n];
    if (b.dead) { bodies.splice(n, 1); continue; }
    b.life -= dt; b.t += dt;
    if (b.hot > 0) {
      b.hot = Math.max(0, b.hot - dt * 0.4);
      rocks.setColorAt(b.i, _col.setRGB(0.25 + b.hot * 3.7, 0.15 + b.hot * 1.15, 0.08 + b.hot * 0.25)); rocks.instanceColor.needsUpdate = true;
    }
    if (b.life <= 0) { uncover(b); b.mesh.setMatrixAt(b.i, ZERO); touched.add(b.mesh); b.dead = true; bodies.splice(n, 1); continue; }
    if (b.rest && b.life > 1 && b.shown) continue;
    if (!b.rest) for (let k = 0; k < sub && !b.dead && !b.rest; k++) stepBody(b, dt / sub, alive, k === 0 && (n + bodyTick) % 3 === 0);
    if (b.dead) continue;               // rozbita — zniknie z listy w następnej klatce
    b.shown = b.rest;
    const k = Math.min(1, b.life);
    b.mesh.setMatrixAt(b.i, _m.compose(b.p, b.q, _s.copy(b.s).multiplyScalar(k)));
    touched.add(b.mesh);
  }
  for (const m of touched) m.instanceMatrix.needsUpdate = true;
}
// ktoś przelatuje przez gruz albo wpada w stos (układ planety)
export function pushBodies(p, v, R) {
  const sp = v.length();
  if (sp < 3) return;
  for (const b of bodies) {
    const rr = R + Math.min(b.bound, 2);
    if (b.dead || b.vol > 40 || b.p.distanceToSquared(p) > rr * rr) continue;
    wake(b);
    _b.subVectors(b.p, p).normalize();
    b.v.addScaledVector(v, 0.35).addScaledVector(_b, sp * 0.25).addScaledVector(_up.copy(b.p).normalize(), sp * 0.12).clampLength(0, 22);
    b.w.set(rand(-4, 4), rand(-4, 4), rand(-4, 4));
  }
}
// bryła rozpada się na gruz i chmurę kurzu
function shatter(p, q, s, v, color, n = 6) {
  const up = p.clone().normalize();
  n = Math.max(2, Math.round(n * (0.4 + 0.6 * state.q)));
  for (let k = 0; k < n; k++) {
    _a.set(rand(-0.4, 0.4), rand(-0.3, 0.4), rand(-0.4, 0.4)).multiply(s).applyQuaternion(q);
    _b.copy(_a).normalize().multiplyScalar(rand(1.5, 5)).addScaledVector(up, rand(0, 3.5)).add(v);
    // płyty ścian i stropów: szerokie i cienkie, trochę drobnicy
    const slab = k % 3 !== 2;
    _c.set(s.x * rand(0.35, 0.75), slab ? rand(0.35, 0.8) : rand(0.8, 1.7), slab ? s.z * rand(0.3, 0.6) : rand(0.8, 2));
    addRubble(_d.copy(p).add(_a), _b, _c, color ?? 0x9a9a98, { spin: 3, life: rand(70, 110) });
  }
  const sz = Math.max(s.x, s.z) * 0.5;
  for (let k = 0; k < 2; k++) {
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
  bodies.length = 0; waves.length = 0; grid = new Map();
  for (const m of waveMeshes) endWave({ mesh: m });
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
// --- konstrukcja: n pięter po 4 bloki. Blok c stoi w ćwiartce: 0 (+x+z), 1 (+x−z), 2 (−x−z), 3 (−x+z);
// sąsiedzi to c±1, naprzeciw jest c+2 ---
const QX = [1, 1, -1, -1], QZ = [1, -1, -1, 1];
const YAW = [0, 1, 2, 3].map(c => new THREE.Quaternion().setFromAxisAngle(Y, c * Math.PI / 2));
const has = (b, k, c) => k >= 0 && k < b.n && b.hp[k * 4 + (c & 3)] > 0;
const countAt = (b, k) => { let m = 0; for (let c = 0; c < 4; c++) if (has(b, k, c)) m++; return m; };
export const cellsLeft = (b) => { let m = 0; for (const h of b.hp) if (h > 0) m++; return m; };
function frame(b, n0, mesh, i0) {
  Object.assign(b, { n: n0, n0, i0, mesh, hp: new Float32Array(n0 * 4).fill(1), down: false, shake: 0, fail: null, h: n0 * b.sh });
  for (let j = 0; j < n0 * 4; j++) mesh.setColorAt(i0 + j, _col.set(b.col));
  base(b); buildings.push(b); setB(b);
  return b;
}
export function addHouse(d, yaw) {
  if (nHouses >= MAXH) return null;
  const i = nHouses++;
  const b = { type: 'house', d, yaw, w: rand(8, 12), dp: rand(8, 12), sh: rand(7, 11), rh: rand(3, 5), i, setback: 99, roof: true,
    col: HOUSE_COL[i % HOUSE_COL.length], rcol: ROOF_COL[i % ROOF_COL.length] };
  roofs.setColorAt(i, _col.set(b.rcol));
  return frame(b, 1, houses, i * 4);
}
export function addTower(d, yaw, tall) {
  const n = tall ? Math.round(rand(7, 10)) : Math.round(rand(4, 7));
  if (nFloors + n > MAXF) return null;
  const w = rand(11, 16), setback = Math.random() < 0.45 ? Math.round(n * rand(0.5, 0.7)) : 99;
  const b = { type: 'tower', d, yaw, w, dp: w * rand(0.8, 1.1), sh: rand(5.2, 6.2), setback, col: TOWER_COL[Math.floor(rand(0, TOWER_COL.length))] };
  frame(b, n, floors, nFloors * 4);
  nFloors += n;
  return b;
}
export function finishCity() {
  for (const m of [houses, roofs, floors]) { m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true; }
}
const segScale = (b, k) => (k >= b.setback ? 0.72 : 1);
// środek bloku w układzie budynku i jego wymiary (w osiach bloku)
function cellPos(b, k, c, out) { const s = segScale(b, k) / 4; return out.set(QX[c] * b.w * s, (k + 0.5) * b.sh, QZ[c] * b.dp * s); }
function cellSize(b, k, c, out) { const s = segScale(b, k) / 2; return c & 1 ? out.set(b.dp * s, b.sh, b.w * s) : out.set(b.w * s, b.sh, b.dp * s); }
const _cq = new THREE.Quaternion(), _cs = new THREE.Vector3();
function setB(b, tilt = 0) {
  _q.copy(b.q);
  if (tilt) _q.multiply(_q2.setFromAxisAngle(AX[0], tilt));
  for (let k = 0; k < b.n; k++) for (let c = 0; c < 4; c++) {
    if (!has(b, k, c)) continue;          // wyrwany blok żyje już jako osobna bryła
    cellPos(b, k, c, _a).applyQuaternion(_q).addScaledVector(b.d, b.r);
    b.mesh.setMatrixAt(b.i0 + k * 4 + c, _m.compose(_a, _cq.copy(_q).multiply(YAW[c]), cellSize(b, k, c, _cs)));
  }
  b.mesh.instanceMatrix.needsUpdate = true;
  if (b.roof) {
    _a.set(0, b.sh + b.rh / 2, 0).applyQuaternion(_q).addScaledVector(b.d, b.r);
    roofs.setMatrixAt(b.i, _m.compose(_a, _q, _s.set(b.w * 1.05, b.rh, b.dp * 1.05)));
    roofs.instanceMatrix.needsUpdate = true;
  }
}
const AX = [new THREE.Vector3(1, 0, 0)];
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

let onDown = null;
// po ubytku: nowa wysokość i czy budynek liczy się jako zburzony
function measure(b) {
  while (b.n > 0 && !countAt(b, b.n - 1)) b.n--;
  b.h = b.n * b.sh;
  if (!b.down && cellsLeft(b) <= b.n0 * 2) { b.down = true; onDown && onDown(b); }
}
// blok odrywa się: jako cała bryła albo od razu w gruz
function detach(b, k, c, vel, crushed) {
  b.hp[k * 4 + c] = 0;
  const i = b.i0 + k * 4 + c;
  const p = cellPos(b, k, c, new THREE.Vector3()).applyQuaternion(b.q).addScaledVector(b.d, b.r), q = _cq.copy(b.q).multiply(YAW[c]).clone(), s = cellSize(b, k, c, new THREE.Vector3());
  if (crushed) { b.mesh.setMatrixAt(i, ZERO); b.mesh.instanceMatrix.needsUpdate = true; shatter(p, q, s, vel, b.col, 5); }
  else addBody(b.mesh, i, p, vel, q, s.multiplyScalar(0.97), { frag: true, col: b.col, spin: 1.3, life: 90, src: b });
}
function dropRoof(b, vel, dir) {
  if (!b.roof) return;
  b.roof = false;
  _a.set(0, b.sh + b.rh / 2, 0).applyQuaternion(b.q).addScaledVector(b.d, b.r);
  addBody(roofs, b.i, _a, vel, b.q, _s.set(b.w, b.rh, b.dp), { frag: true, col: b.rcol, w: new THREE.Vector3().crossVectors(b.d, dir).multiplyScalar(rand(0.4, 1.1)), life: 80, src: b });
}
const _e = new THREE.Vector3(), _cp = new THREE.Vector3(), _bq = new THREE.Quaternion();
// Uderzenie w punkcie E (układ planety). R = promień rażenia: bloki bliżej niż R wylatują, dalsze pękają
// i kolejne trafienie je dokończy. dir = kierunek pędu (albo null: na zewnątrz od E).
export function hitBuilding(b, E, R, dir, power = 1) {
  if (b.n <= 0) return 0;
  _e.copy(E).addScaledVector(b.d, -b.r).applyQuaternion(_bq.copy(b.q).invert());
  let lost = 0, hurt = 0;
  const out = [];
  for (let k = 0; k < b.n; k++) for (let c = 0; c < 4; c++) {
    if (!has(b, k, c)) continue;
    cellPos(b, k, c, _cp);
    const s = segScale(b, k) / 4;
    const d = Math.hypot(Math.max(0, Math.abs(_e.x - _cp.x) - b.w * s), Math.max(0, Math.abs(_e.y - _cp.y) - b.sh / 2), Math.max(0, Math.abs(_e.z - _cp.z) - b.dp * s));
    const dmg = Math.pow(R / (d + 1.2), 1.5);
    if (dmg < 0.12) continue;
    const j = k * 4 + c;
    if (dmg < b.hp[j]) { b.hp[j] -= dmg; hurt += dmg; continue; }
    out.push([k, c, dmg]);
  }
  for (const [k, c, dmg] of out) {
    const v = new THREE.Vector3();
    if (dir) v.copy(dir).multiplyScalar(5 + Math.min(8, dmg * 2));
    else { cellPos(b, k, c, _cp).sub(_e).normalize().applyQuaternion(b.q); v.copy(_cp).multiplyScalar(3 + Math.min(13, dmg * 2.5)); }
    v.addScaledVector(b.d, rand(1, 4) + Math.min(5, dmg * 0.7)).multiplyScalar(power);
    detach(b, k, c, v, dmg > 4 || Math.random() < 0.25);
    lost++;
  }
  if (hurt > 0.2 || lost) {
    shakeB(b, 0.5 + Math.min(1, hurt * 0.3 + lost * 0.2));
    // odłupane kawałki elewacji
    const up = b.d;
    for (let k = 0; k < 3; k++) {
      tangent(up, rand(0, 6.28), _d);
      addRubble(_a.copy(E).addScaledVector(_d, 0.6), _b.copy(_d).multiplyScalar(rand(2, 6)).addScaledVector(up, rand(1, 4)), _c.set(rand(0.5, 1.5), rand(0.25, 0.6), rand(0.5, 1.3)), b.col, { life: 40 });
    }
    puff(_a.copy(E), _b.copy(up).multiplyScalar(2), 2.5, 3, 2);
  }
  if (lost) { rumble(E, 0.6 + Math.min(1, lost * 0.12)); measure(b); settle(b); }
  return lost;
}
// Czy to, co zostało, utrzyma górę? Sprawdza podparcie od dołu; najsłabsze piętro pęka po chwili trzeszczenia.
function settle(b) {
  if (b.type === 'house') {
    const m = countAt(b, 0);
    if (b.roof && m < 3) { failDir(b, 0, _dir); dropRoof(b, _b.copy(_dir).multiplyScalar(2).clone(), _dir.clone()); }
    if (m === 1) for (let c = 0; c < 4; c++) if (has(b, 0, c)) { cellPos(b, 0, c, _cp).setY(0).normalize().applyQuaternion(b.q); detach(b, 0, c, _cp.clone().multiplyScalar(1.5), false); }
    measure(b);
    return;
  }
  // bloki wiszące w powietrzu odpadają
  for (let k = 1; k < b.n; k++) for (let c = 0; c < 4; c++) {
    if (!has(b, k, c) || has(b, k - 1, c)) continue;
    if ((has(b, k, c + 1) && has(b, k - 1, c + 1)) || (has(b, k, c + 3) && has(b, k - 1, c + 3))) continue;
    if (countAt(b, k - 1)) detach(b, k, c, new THREE.Vector3(), false);
  }
  measure(b);
  if (b.fail) return;
  let above = cellsLeft(b);
  for (let k = 0; k < b.n - 1; k++) {
    const m = countAt(b, k); above -= m;
    const diag = m === 2 && has(b, k, 0) === has(b, k, 2);
    const max = m === 4 ? 99 : m === 3 ? 16 : m === 2 ? (diag ? 8 : 2) : 0;
    if (above <= max) continue;
    b.fail = { t: m === 0 ? 0 : rand(0.35, 1.2), k, dir: failDir(b, k, new THREE.Vector3()), mode: m === 0 || diag ? 'pan' : 'topple' };
    shakeB(b, 1.4);
    return;
  }
}
// w stronę, gdzie zabrakło podparcia
function failDir(b, k, out) {
  out.set(0, 0, 0);
  for (let c = 0; c < 4; c++) if (has(b, k, c)) { out.x -= QX[c]; out.z -= QZ[c]; }
  if (out.lengthSq() < 0.1) return tangent(b.d, rand(0, 6.28), out);
  return out.normalize().applyQuaternion(b.q);
}
// zawal budynek od piętra `from` w górę. dir = kierunek przewracania (styczny), mode: topple / pan
function collapse(b, from, dir, mode, power = 1) {
  if (b.n <= from) return;
  b.fail = null;
  if (b.type === 'house') return breakHouse(b, dir, power, mode === 'pan');
  const cells = [];
  for (let k = from; k < b.n; k++) for (let c = 0; c < 4; c++) if (has(b, k, c)) { cells.push({ k, c }); b.hp[k * 4 + c] = 0; }
  if (!cells.length) return measure(b);
  const H = (b.n - from) * b.sh;
  measure(b);
  const at = _t.copy(b.d).multiplyScalar(b.r + from * b.sh + 1);
  rumble(at, 0.8 + H * 0.02);
  dustRing(at, b.d, b.w * 0.5, 6, b.w * 0.4, 7);
  groups.push({ b, cells, from, k0: from, t: 0, y: 0, vy: 0, th: 0, mode, dir: dir.clone(), H,
    ax: new THREE.Vector3().crossVectors(b.d, dir).normalize(), om: mode === 'topple' ? 0.12 * power : rand(0.015, 0.05), lost: 0 });
}
const _t = new THREE.Vector3();
// dom: ściany wypadają płytami, dach leci osobno
function breakHouse(b, dir, power, soft) {
  dropRoof(b, dir.clone().multiplyScalar(soft ? 1 : rand(5, 10) * power).addScaledVector(b.d, soft ? 0 : rand(5, 10) * power), dir);
  for (let c = 0; c < 4; c++) {
    if (!has(b, 0, c)) continue;
    cellPos(b, 0, c, _cp).setY(0).normalize().applyQuaternion(b.q);
    const v = _cp.clone().multiplyScalar(soft ? 1 : 3).addScaledVector(dir, soft ? 0.5 : rand(5, 11) * power).addScaledVector(b.d, soft ? 0 : rand(2, 6) * power);
    detach(b, 0, c, v, soft || Math.random() < 0.5);
  }
  _t.copy(b.d).multiplyScalar(b.r + 2);
  rumble(_t, 0.7);
  dustRing(_t, b.d, b.w * 0.45, 4, b.w * 0.4, 6);
  measure(b);
}

const _gq = new THREE.Quaternion(), _gv = new THREE.Vector3(), _bp = [], _bqs = [];
for (let i = 0; i < 12; i++) { _bp.push(new THREE.Vector3()); _bqs.push(new THREE.Quaternion()); }
function updateGroups(dt) {
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i], b = g.b;
    g.t += dt;
    const baseR = b.r + g.k0 * b.sh;
    if (g.mode === 'topple') {
      // wieża obraca się wokół krawędzi podstawy jak ścięte drzewo; góra zostaje w tyle, więc cała się wygina
      g.om += 1.5 * (G / Math.max(g.H, 8)) * Math.sin(g.th + 0.06) * dt;
      g.th += g.om * dt;
      const nf = Math.max(1, Math.round(g.H / b.sh)), lag = Math.min(0.3, g.th * 0.35);
      // oś wieży piętro po piętrze
      _gv.copy(b.d).multiplyScalar(baseR).addScaledVector(g.dir, b.w * 0.45);
      for (let f = 0; f < nf; f++) {
        _bqs[f].setFromAxisAngle(g.ax, g.th - lag * Math.pow(f / nf, 1.5));
        _a.copy(b.d).multiplyScalar(b.sh).applyQuaternion(_bqs[f]);
        _bp[f].copy(_gv).addScaledVector(_a, 0.5);
        _gv.add(_a);
      }
      let hit = g.th > 1.35;
      const place = (e) => {
        const f = e.k - g.k0;
        cellPos(b, e.k, e.c, _a).setY(0).applyQuaternion(b.q).addScaledVector(g.dir, -b.w * 0.45).applyQuaternion(_bqs[f]).add(_bp[f]);
        _gq.copy(_bqs[f]).multiply(b.q).multiply(YAW[e.c]);
      };
      const crash = [];
      for (const e of g.cells) {
        place(e);
        b.mesh.setMatrixAt(b.i0 + e.k * 4 + e.c, _m.compose(_a, _gq, cellSize(b, e.k, e.c, _cs)));
        if (g.th < 0.3 || e.k - g.k0 < 1) continue;
        const c = gcell(_a);
        if (_a.length() < c.g + c.h * 0.6 + b.sh * 0.45) hit = true;
        else { const h = buildingAt(_a, 0.5); if (h && h.b !== b) { hit = true; if (crash.length < 3 && !crash.some(o => o[0] === h.b)) crash.push([h.b, _a.clone()]); } }
      }
      b.mesh.instanceMatrix.needsUpdate = true;
      if (Math.random() < dt * 9) { tangent(b.d, rand(0, 6.28), _d); puff(_c.copy(b.d).multiplyScalar(baseR + rand(0, 3)).addScaledVector(_d, b.w * 0.5), _b.copy(_d).multiplyScalar(4), b.w * 0.3, b.w * 0.3, 2.2); }
      if (!hit) continue;
      // uderzenie: konstrukcja puszcza, każdy blok leci dalej z prędkością, którą miał w obrocie
      const hinge = _c.copy(b.d).multiplyScalar(baseR).addScaledVector(g.dir, b.w * 0.45).clone();
      for (const e of g.cells) {
        place(e);
        _b.copy(g.ax).multiplyScalar(g.om).cross(_gv.subVectors(_a, hinge)).clampLength(0, 24);
        addBody(b.mesh, b.i0 + e.k * 4 + e.c, _a, _b, _gq, cellSize(b, e.k, e.c, _cs).multiplyScalar(0.97), { frag: true, col: b.col, w: g.ax.clone().multiplyScalar(g.om * rand(0.6, 1.2)), life: 90, src: b });
      }
      groups.splice(i, 1);
      const v = g.dir.clone();
      for (const [o, p] of crash) hitBuilding(o, p, clamp(g.om * g.H * 0.3, 3, 9), v, 0.6);
      rumble(_a, 1.4);
    } else {
      // składa się w dół: najniższe piętro pęka, wyższe siadają na nim, a rozpęd kruszy też piętra poniżej
      g.vy = Math.min(19, g.vy + 8.5 * dt);
      g.y += g.vy * dt;
      g.th += g.om * dt * (1 + g.y * 0.12);
      while (g.cells.length && (g.cells[0].k - g.from + 0.55) * b.sh - g.y < 0) {
        const k = g.cells[0].k;
        const fl = _t.copy(b.d).multiplyScalar(b.r + g.from * b.sh + 1).clone();
        while (g.cells.length && g.cells[0].k === k) {
          const e = g.cells.shift();
          b.mesh.setMatrixAt(b.i0 + k * 4 + e.c, ZERO);
          _cp.set(QX[e.c] * b.w * 0.25, 0, QZ[e.c] * b.dp * 0.25).applyQuaternion(b.q);
          shatter(fl.clone().add(_cp), b.q, cellSize(b, k, e.c, new THREE.Vector3()).setY(b.sh * 0.5), _cp.clone().normalize().multiplyScalar(rand(2, 5)), b.col, 3);
        }
        g.lost++;
        dustRing(fl, b.d, b.w * 0.55, 4, b.w * 0.42, 9);
        if (g.lost % 2) rumble(fl, 0.9);
        g.vy *= 0.8;
        if (g.from > 0 && g.cells.length && g.vy > 5) {
          // piętro pod spodem nie wytrzymuje uderzenia
          for (let c = 0; c < 4; c++) if (g.from <= b.n && has(b, g.from - 1, c)) detach(b, g.from - 1, c, new THREE.Vector3(), true);
          g.from--; measure(b);
        }
      }
      _gq.setFromAxisAngle(g.ax, Math.min(0.5, g.th));
      for (const e of g.cells) {
        cellPos(b, e.k, e.c, _a).applyQuaternion(b.q).addScaledVector(b.d, -g.k0 * b.sh - g.y).applyQuaternion(_gq).addScaledVector(b.d, baseR);
        b.mesh.setMatrixAt(b.i0 + e.k * 4 + e.c, _m.compose(_a, _q.copy(_gq).multiply(b.q).multiply(YAW[e.c]), cellSize(b, e.k, e.c, _cs)));
      }
      b.mesh.instanceMatrix.needsUpdate = true;
      if (!g.cells.length) { groups.splice(i, 1); settle(b); }
    }
  }
  for (let i = shaking.length - 1; i >= 0; i--) {
    const b = shaking[i];
    b.shake -= dt;
    if (b.fail) {
      // trzeszczy i sypie się, zanim runie
      const f = b.fail; f.t -= dt; b.shake = Math.max(b.shake, 0.4);
      if (Math.random() < dt * 14) {
        tangent(b.d, rand(0, 6.28), _d);
        _a.copy(b.d).multiplyScalar(b.r + (f.k + rand(0, 1)) * b.sh).addScaledVector(_d, b.w * 0.45);
        puff(_a, _b.copy(_d).multiplyScalar(2), 2, 2.5, 1.6);
        addRubble(_a, _b, _c.set(rand(0.4, 1.2), rand(0.25, 0.5), rand(0.4, 1)), b.col, { life: 30 });
      }
      if (f.t <= 0) {
        // resztki pękniętego piętra kruszą się pod ciężarem
        for (let c = 0; c < 4; c++) if (has(b, f.k, c)) detach(b, f.k, c, f.dir.clone().multiplyScalar(-2), true);
        collapse(b, f.k + 1, f.dir, f.mode);
      }
    }
    const tilt = b.shake > 0 && b.n > 0 ? Math.sin(b.shake * 26) * 0.016 * Math.min(1, b.shake) : 0;
    if (b.n > 0) setB(b, tilt);
    if (b.shake <= 0 || b.n <= 0) { b.shake = 0; shaking.splice(i, 1); }
  }
}
function shakeB(b, t) { if (!shaking.includes(b)) shaking.push(b); b.shake = Math.max(b.shake, t); }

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
  const E = c.clone().multiplyScalar(pr);
  for (const b of buildings) {
    if (b.n <= 0) continue;
    const dist = Math.acos(Math.min(1, b.d.dot(c))) * R0 - b.w * 0.7;
    if (dist > Rm || pr - b.r - Rm > b.h + 2) continue;
    hitBuilding(b, E, Rm * (soft ? 0.4 : 0.62), null, clamp(0.7 + Rm / 50, 0.75, 1.6));
  }
  // podmuch zmiata gruz: im bliżej i im lżejszy kawałek, tym dalej leci
  if (!soft) for (const b of bodies) {
    if (b.dead) continue;
    _b.subVectors(b.p, E);
    const d = _b.length();
    if (d > Rm) continue;
    wake(b);
    _a.copy(b.p).normalize();
    const k = (1 - d / Rm) * clamp(3 / Math.cbrt(b.vol + 1), 0.45, 1.6);
    b.v.addScaledVector(_b.divideScalar(d || 1), k * rand(10, 18)).addScaledVector(_a, k * rand(6, 12)).clampLength(0, 30);
    b.w.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(5 * k);
  }
}
// teren się zmienił: gruz opada, budynki podmyte kraterem walą się do niego
export function groundChanged(c, Rm) {
  groundVer++;
  for (const b of bodies) if (b.rest && Math.acos(Math.min(1, _a.copy(b.p).normalize().dot(c))) * R0 < Rm * 1.6) wake(b);
  for (const b of buildings) {
    if (b.n <= 0) continue;
    const dist = Math.acos(Math.min(1, b.d.dot(c))) * R0;
    if (dist > Rm * 1.7) continue;
    const r = groundR(b.d) - SINK;
    if (Math.abs(r - b.r) > 3.5) { collapse(b, 0, away(b, c).negate().clone(), dist > Rm * 0.35 ? 'topple' : 'pan'); continue; }
    b.r = r;
    setB(b);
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
      const dir = away(b, w.c).clone();
      if (w.kill) collapse(b, 0, dir, Math.random() < 0.6 ? 'topple' : 'pan', 1.2);
      else if (s > 0.62) collapse(b, 0, dir, 'topple', 1 + s * 1.5);
      else if (s > 0.3) {
        // słabsza fala wyrywa dolne piętra od strony wybuchu — reszta zależy od podparcia
        hitBuilding(b, _t.copy(b.d).multiplyScalar(b.r + b.sh * rand(0.5, 1.4)).addScaledVector(dir, -b.w * 0.5).addScaledVector(_c.crossVectors(b.d, dir), b.w * rand(-0.25, 0.25)).clone(), 1.5 + s * 3.6, dir, 0.7);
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
const hitInfo = { b: null, h: 0, depth: 0, n: new THREE.Vector3() };
export function buildingAt(p, margin = 0) {
  const len = p.length();
  _a.copy(p).divideScalar(len);
  for (const b of buildings) {
    if (b.n <= 0 || len > b.r + b.h + margin || len < b.r - 2) continue;
    if (b.d.dot(_a) < 0.985) continue;
    _b.copy(p).addScaledVector(b.d, -b.r).applyQuaternion(_q.copy(b.q).invert());
    const kf = clamp(Math.floor(_b.y / b.sh), 0, b.n - 1), s = segScale(b, kf);
    const hx = b.w * s / 2 + margin, hz = b.dp * s / 2 + margin;
    if (Math.abs(_b.x) > hx || Math.abs(_b.z) > hz || _b.y > b.h + margin) continue;
    if (!has(b, kf, _b.x >= 0 ? (_b.z >= 0 ? 0 : 1) : (_b.z < 0 ? 2 : 3))) continue;   // dziura w budynku
    const px = hx - Math.abs(_b.x), pz = hz - Math.abs(_b.z), py = b.h + margin - _b.y;
    if (py < px && py < pz) hitInfo.n.set(0, 1, 0); else if (px < pz) hitInfo.n.set(Math.sign(_b.x), 0, 0); else hitInfo.n.set(0, 0, Math.sign(_b.z));
    hitInfo.n.applyQuaternion(b.q);
    hitInfo.b = b; hitInfo.h = _b.y; hitInfo.depth = Math.min(px, pz, py);
    return hitInfo;
  }
  return null;
}
// staranowanie w locie: budynek łamie się na wysokości uderzenia
export function ram(p, dir) {
  const h = buildingAt(p, 0.6);
  if (!h) return false;
  const b = h.b, d = dir.clone();
  // tunel na wylot: bloki na torze lotu; czy reszta ustoi, rozstrzyga podparcie
  for (let k = 0; k < 3; k++) hitBuilding(b, _t.copy(p).addScaledVector(d, k * 4.5).clone(), 3, d, 1.1);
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
export const debug = { ground: (d) => groundR(d), bodies, groups, dust, collapse, shockwave };
