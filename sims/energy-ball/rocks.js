// Odłamki skał w kanionie: jeden InstancedMesh (jedno wywołanie rysowania) i prosta fizyka —
// odbicia od terenu i filarów, toczenie po zboczach, zderzenia między głazami, pękanie, unoszenie aurą.
import * as THREE from 'three';
import { scene, state, clamp, rand } from './core.js';
import { sfx } from './audio.js';

const MAX = 320;
export const debrisGeo = new THREE.DodecahedronGeometry(1, 0);
export const debrisMat = new THREE.MeshLambertMaterial({ color: 0xa0664a, flatShading: true });
const mesh = new THREE.InstancedMesh(debrisGeo, new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), MAX);
mesh.frustumCulled = false; mesh.count = 0;
mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
mesh.setColorAt(0, new THREE.Color(1, 1, 1));
scene.add(mesh);
export const rocks = [];
let world = null, tick = 0, thud = 0;
export function initRocks(w) { world = w; }

const _n = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _t = new THREE.Vector3(), _s = new THREE.Vector3();
const _q = new THREE.Quaternion(), _m = new THREE.Matrix4(), _col = new THREE.Color();
const BASE = new THREE.Color(0xa0664a), HOT = new THREE.Color(2.6, 0.75, 0.2);

export function addRock(p, v, s, hot = 0, life = rand(18, 28)) {
  const cap = Math.round(MAX * (0.45 + 0.55 * state.q));
  if (rocks.length >= cap) {
    // miejsce zwalnia najdrobniejszy z kilku najstarszych
    let k = 0;
    for (let i = 1; i < Math.min(24, rocks.length); i++) if (rocks[i].s < rocks[k].s) k = i;
    rocks.splice(k, 1);
  }
  const r = { p: p.clone(), v: v.clone(), s, sy: rand(0.6, 1), sz: rand(0.75, 1.1), q: new THREE.Quaternion().random(), w: new THREE.Vector3(rand(-5, 5), rand(-5, 5), rand(-5, 5)), hot, life, still: 0, asleep: false, lift: 0, thrown: 0, tint: rand(0.8, 1.15) };
  rocks.push(r);
  return r;
}
export function updateRocks(dt) {
  tick++; thud = Math.max(0, thud - dt);
  for (let i = rocks.length - 1; i >= 0; i--) {
    const r = rocks[i];
    r.life -= dt; r.hot = Math.max(0, r.hot - dt); r.thrown = Math.max(0, r.thrown - dt);
    if (r.life <= 0) { rocks.splice(i, 1); continue; }
    if (r.asleep) continue;
    if (!r.lift) r.v.y -= 9.8 * dt;
    r.p.addScaledVector(r.v, dt);
    const ws = r.w.length();
    if (ws > 0.05) r.q.premultiply(_q.setFromAxisAngle(_a.copy(r.w).divideScalar(ws), ws * dt)).normalize();
    if (r.lift) continue;
    const rad = r.s * 0.78, g = world.heightAt(r.p.x, r.p.z);
    if (r.p.y < g + rad) {
      world.normalAt(r.p.x, r.p.z, _n);
      r.p.y = g + rad;
      const vn = r.v.dot(_n);
      if (vn < 0) {
        r.v.addScaledVector(_n, -vn * (vn < -1.5 ? 1.34 : 1));
        if (vn < -1.5) r.v.multiplyScalar(0.82);
        if (vn < -6 && r.s > 0.5 && thud <= 0) { thud = 0.11; sfx.punch(clamp(r.s * 0.3, 0.1, 0.6), r.p); }
        // duży głaz pęka przy mocnym uderzeniu
        if (vn < -15 && r.s > 0.9) { rocks.splice(i, 1); split(r); continue; }
      }
      r.v.multiplyScalar(Math.exp(-dt * (1.1 + 1.2 * _n.y)));
      r.w.lerp(_t.crossVectors(_n, r.v).divideScalar(Math.max(0.05, rad)), 1 - Math.exp(-dt * 10)); // toczenie
      if (r.v.lengthSq() < 0.16 && _n.y > 0.8) { r.still += dt; if (r.still > 0.35) { r.asleep = true; r.v.set(0, 0, 0); r.w.set(0, 0, 0); } } else r.still = 0;
    }
    if (((i + tick) & 1) && r.v.lengthSq() > 1 && world.pillarHit(r.p, rad, _n)) {
      const vn = r.v.dot(_n);
      if (vn < 0) r.v.addScaledVector(_n, -vn * 1.4);
      r.p.addScaledVector(_n, 0.1);
    }
  }
  if (tick & 1) collide();
  draw();
}
function split(r) {
  for (let k = 0; k < 4; k++) addRock(_a.copy(r.p).add(_b.set(rand(-1, 1), rand(0, 1), rand(-1, 1)).multiplyScalar(r.s * 0.5)), _t.copy(r.v).multiplyScalar(0.6).add(_b.multiplyScalar(5)), r.s * rand(0.35, 0.6), r.hot, r.life);
}
// zderzenia głaz–głaz (tylko większe; śpiące budzą się po uderzeniu)
function collide() {
  for (let i = 0; i < rocks.length; i++) {
    const a = rocks[i];
    if (a.asleep || a.s < 0.18) continue;
    for (let j = 0; j < rocks.length; j++) {
      const b = rocks[j];
      if (j === i || b.s < 0.18 || (!b.asleep && j < i)) continue;
      const R = (a.s + b.s) * 0.8, dx = b.p.x - a.p.x;
      if (dx > R || dx < -R) continue;
      const dz = b.p.z - a.p.z, dy = b.p.y - a.p.y, d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > R * R || d2 < 1e-6) continue;
      const d = Math.sqrt(d2), ma = a.s ** 3, mb = b.s ** 3, ka = mb / (ma + mb), kb = 1 - ka;
      _n.set(dx / d, dy / d, dz / d);
      const pen = (R - d) * 0.5;
      a.p.addScaledVector(_n, -pen * ka); if (!b.asleep) b.p.addScaledVector(_n, pen * kb);
      const rel = _a.subVectors(b.v, a.v).dot(_n);
      if (rel < 0) {
        a.v.addScaledVector(_n, rel * 1.25 * ka); b.v.addScaledVector(_n, -rel * 1.25 * kb);
        if (b.asleep && -rel * kb > 0.7) { b.asleep = false; b.still = 0; }
      }
    }
  }
}
function draw() {
  let n = 0;
  for (const r of rocks) {
    const k = Math.min(1, r.life);
    mesh.setMatrixAt(n, _m.compose(r.p, r.q, _s.set(r.s, r.s * r.sy, r.s * r.sz).multiplyScalar(k)));
    _col.copy(BASE).multiplyScalar(r.tint); if (r.hot > 0) _col.lerp(HOT, Math.min(1, r.hot * 0.5));
    mesh.setColorAt(n++, _col);
  }
  mesh.count = n;
  mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true;
}
// podmuch rozrzuca leżące głazy
export function blastRocks(p, R, power) {
  for (const r of rocks) {
    const d = _a.subVectors(r.p, p).length();
    if (d > R) continue;
    r.asleep = false; r.still = 0;
    r.v.addScaledVector(_a.divideScalar(d || 1), power * (1 - d / R) / (0.6 + r.s)).y += power * 0.35 * (1 - d / R) / (0.6 + r.s);
  }
}
// ciało w ruchu (gracz, rywal) roztrąca głazy
export function pushRocks(p, v, R) {
  const sp = v.length();
  if (sp < 2) return;
  for (const r of rocks) {
    if (r.lift || r.p.distanceToSquared(p) > (R + r.s) ** 2) continue;
    r.asleep = false; r.still = 0;
    r.v.lerp(_a.subVectors(r.p, p).normalize().multiplyScalar(sp * 0.5).addScaledVector(v, 0.7), 0.6 / (0.6 + r.s));
  }
}
// aura przy ziemi unosi głazy wokół gracza; po puszczeniu lecą w target (albo na boki)
let spawnT = 0;
export function auraRocks(head, dt, active, target) {
  let lifted = 0;
  const g = world.heightAt(head.x, head.z), near = active && head.y - g < 5;
  for (const r of rocks) {
    if (near && !r.lift && lifted < 16 && r.s > 0.12 && r.s < 1.6 && Math.hypot(r.p.x - head.x, r.p.z - head.z) < 13) { r.lift = rand(0.6, 1); r.asleep = false; r.life = Math.max(r.life, 12); r.ang = Math.atan2(r.p.z - head.z, r.p.x - head.x); r.rad = Math.max(3.2, Math.hypot(r.p.x - head.x, r.p.z - head.z) * 0.8); }
    if (!r.lift) continue;
    lifted++;
    if (near) {
      r.ang += dt * 0.5 * r.lift;
      _t.set(head.x + Math.cos(r.ang) * r.rad, head.y + (r.lift - 0.75) * 4 + 0.4, head.z + Math.sin(r.ang) * r.rad);
      r.v.lerp(_t.sub(r.p).multiplyScalar(1.6), 1 - Math.exp(-dt * 3));
    } else {
      r.lift = 0; r.thrown = 2.5;
      if (target) r.v.subVectors(target, r.p).normalize().multiplyScalar(rand(26, 36)).y += r.p.distanceTo(target) * 0.16;
      else r.v.subVectors(r.p, head).setY(0).normalize().multiplyScalar(rand(8, 14)).y += 3;
    }
  }
  if (near && lifted < 10 && (spawnT -= dt) <= 0) {
    spawnT = 0.22;
    const a = rand(0, 6.28), d = rand(3, 7), x = head.x + Math.cos(a) * d, z = head.z + Math.sin(a) * d;
    addRock(_a.set(x, world.heightAt(x, z), z), _b.set(0, 2, 0), rand(0.18, 0.55), 0, 16);
  }
  return lifted;
}
// rozpędzony głaz trafiający w kulę o środku c; zwraca głaz albo null
export function rockHit(c, R, minSpeed = 9) {
  for (const r of rocks) if (r.thrown > 0 && r.s > 0.15 && r.v.lengthSq() > minSpeed * minSpeed && r.p.distanceToSquared(c) < (R + r.s) ** 2) { r.thrown = 0; return r; }
  return null;
}
