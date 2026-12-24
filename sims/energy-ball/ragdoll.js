// Bezwładne ciało: 15 punktów połączonych więzami (PBD). Po mocnym ciosie postać naprawdę leci,
// koziołkuje, odbija się od skał, zsuwa po zboczach i układa na ziemi.
// Model (szkielet Mixamo) jest potem ustawiany według tych punktów w enemy.js.
import * as THREE from 'three';
import { clamp, rand } from './core.js';

const NAMES = ['hip', 'chest', 'head', 'lS', 'rS', 'lE', 'rE', 'lH', 'rH', 'lP', 'rP', 'lK', 'rK', 'lF', 'rF'];
const BONES = { hip: 'Hips', chest: 'Spine2', head: 'Head', lS: 'LeftArm', rS: 'RightArm', lE: 'LeftForeArm', rE: 'RightForeArm', lH: 'LeftHand', rH: 'RightHand',
  lP: 'LeftUpLeg', rP: 'RightUpLeg', lK: 'LeftLeg', rK: 'RightLeg', lF: 'LeftFoot', rF: 'RightFoot' };
const RAD = { hip: 0.13, chest: 0.16, head: 0.12, lS: 0.09, rS: 0.09, lE: 0.06, rE: 0.06, lH: 0.06, rH: 0.06, lP: 0.1, rP: 0.1, lK: 0.08, rK: 0.08, lF: 0.07, rF: 0.07 };
const MASS = { hip: 4, chest: 4, head: 1.6, lS: 1.5, rS: 1.5, lE: 0.8, rE: 0.8, lH: 0.6, rH: 0.6, lP: 2, rP: 2, lK: 1.2, rK: 1.2, lF: 0.9, rF: 0.9 };
// sztywne odcinki i "nie bliżej niż" (ułamek długości wyprostowanej kończyny)
const STICKS = [['hip', 'chest'], ['chest', 'head'], ['chest', 'lS'], ['chest', 'rS'], ['lS', 'rS'], ['head', 'lS'], ['head', 'rS'], ['hip', 'lP'], ['hip', 'rP'], ['lP', 'rP'], ['chest', 'lP'], ['chest', 'rP'],
  ['lS', 'lE'], ['rS', 'rE'], ['lE', 'lH'], ['rE', 'rH'], ['lP', 'lK'], ['rP', 'rK'], ['lK', 'lF'], ['rK', 'rF']];
const APART = [['lH', 'lS', 0.16], ['rH', 'rS', 0.16], ['lF', 'lP', 0.32], ['rF', 'rP', 0.32], ['lK', 'rK', 0.15], ['lF', 'rF', 0.14], ['lH', 'chest', 0.2], ['rH', 'chest', 0.2], ['head', 'hip', 0.42],
  ['lK', 'chest', 0.3], ['rK', 'chest', 0.3], ['lS', 'rP', 0.38], ['rS', 'lP', 0.38], ['lE', 'chest', 0.17], ['rE', 'chest', 0.17], ['lH', 'rH', 0.1]];

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _n = new THREE.Vector3(), _z = new THREE.Vector3();
const _m = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);

export class Ragdoll {
  constructor() {
    this.on = false;
    this.k = {};
    this.list = NAMES.map((name) => (this.k[name] = { name, p: new THREE.Vector3(), prev: new THREE.Vector3(), v: new THREE.Vector3(), r: RAD[name], w: 1 / MASS[name], m: MASS[name], hit: false, n: new THREE.Vector3(), vn: 0 }));
    this.mass = this.list.reduce((s, q) => s + q.m, 0);
    this.sticks = STICKS.map(([a, b]) => ({ a: this.k[a], b: this.k[b], d: 0.2 }));
    this.apart = APART.map(([a, b, d]) => ({ a: this.k[a], b: this.k[b], d }));
    this.vel = new THREE.Vector3();
    this.pin = null;              // punkt, w którym klatka jest wbita w ścianę
    this.calm = 0; this.ghost = 0;
    this.hipQ = new THREE.Quaternion(); this.chestQ = new THREE.Quaternion();
    this.contact = { point: new THREE.Vector3(), n: new THREE.Vector3(), speed: 0, wall: false };
  }
  // start z aktualnej pozy; get(name, out) → pozycja stawu w świecie
  start(get, vel, spin) {
    this.on = true; this.pin = null; this.calm = 0; this.ghost = 0;
    for (const q of this.list) { get(BONES[q.name], q.p); q.prev.copy(q.p); q.v.set(0, 0, 0); q.hit = false; }
    for (const s of this.sticks) s.d = Math.max(0.03, s.a.p.distanceTo(s.b.p));
    this.vel.set(0, 0, 0);
    this.impulse(vel, spin);
  }
  // zmiana prędkości całości; kończyny ruszają z opóźnieniem, więc ciało "łamie się" za ciosem
  impulse(dv, spin) {
    this.com(_c);
    for (const q of this.list) {
      const lag = q.name === 'hip' || q.name === 'chest' ? 1.12 : /[HF]$/.test(q.name) ? 0.72 : 0.95;
      q.v.addScaledVector(dv, lag);
      if (spin) q.v.add(_a.crossVectors(spin, _b.subVectors(q.p, _c)));
    }
    this.meanVel();
    this.calm = 0;
  }
  com(out) { out.set(0, 0, 0); for (const q of this.list) out.addScaledVector(q.p, q.m); return out.divideScalar(this.mass); }
  meanVel() { this.vel.set(0, 0, 0); for (const q of this.list) this.vel.addScaledVector(q.v, q.m); return this.vel.divideScalar(this.mass); }
  shift(d) { for (const q of this.list) { q.p.add(d); q.prev.add(d); } }
  scaleVel(k) { for (const q of this.list) q.v.multiplyScalar(k); this.meanVel(); }
  // obrót świata (planeta obraca się pod graczem)
  transform(rot, quat) {
    for (const q of this.list) { rot(q.p); rot(q.prev); q.v.applyQuaternion(quat); }
    if (this.pin) rot(this.pin);
    this.vel.applyQuaternion(quat);
  }

  // jeden krok; zwraca najmocniejsze zderzenie tułowia albo null
  step(dt, { gravity, drag, world }) {
    const n = Math.max(1, Math.min(4, Math.ceil(dt / 0.0125))), h = dt / n;
    const C = this.contact; C.speed = 0;
    let touching = false;
    this.ghost = Math.max(0, this.ghost - dt);
    if (h < 1e-5) return null;
    const dk = Math.pow(drag, h), limbs = this.limbs || (this.limbs = [['lP', 'lK', 'lF', 1], ['rP', 'rK', 'rF', 1], ['lS', 'lE', 'lH', -1], ['rS', 'rE', 'rH', -1]]);
    for (let s = 0; s < n; s++) {
      this.meanVel();
      for (const q of this.list) {
        q.v.y -= gravity * h;
        q.v.multiplyScalar(dk).lerp(this.vel, 0.5 * h);
        q.v.clampLength(0, 75);
        q.prev.copy(q.p);
        q.p.addScaledVector(q.v, h);
        q.hit = false;
      }
      for (let it = 0; it < 5; it++) {
        for (const c of this.sticks) this.solve(c, false);
        for (const c of this.apart) this.solve(c, true);
        if (it === 1 || it === 3) this.hinges(limbs);
        if (this.pin) this.k.chest.p.copy(this.pin);
      }
      // teren i ściany
      const nearWall = this.ghost <= 0 && world.pillarHit(this.k.chest.p, 1.3, _n);
      for (const q of this.list) {
        if (this.pin && q.name === 'chest') continue;
        const g = world.heightAt(q.p.x, q.p.z), pen = g + q.r - q.p.y;
        if (pen > 0 && g > -1e8) {
          world.normalAt(q.p.x, q.p.z, _n);
          // głęboko pod terenem wracamy prosto w górę, płytko — wzdłuż normalnej
          if (pen > 1.2) q.p.y += pen; else q.p.addScaledVector(_n, pen * Math.max(0.35, _n.y));
          this.touch(q, _n, false);
        }
        if (nearWall && world.pillarHit(q.p, q.r, _n)) {
          for (let k = 0; k < 6 && world.pillarHit(q.p, q.r, _a); k++) q.p.addScaledVector(_n, 0.05);
          this.touch(q, _n, true);
        }
      }
      for (const q of this.list) {
        const pre = q.vn;
        q.v.subVectors(q.p, q.prev).divideScalar(h);
        if (!q.hit) continue;
        touching = true;
        const vn = q.v.dot(q.n);
        q.v.addScaledVector(q.n, -vn);
        q.v.multiplyScalar(Math.max(0, 1 - 5 * h) * (pre < -3 ? 0.85 : 1));              // tarcie
        q.v.addScaledVector(q.n, pre < -2.5 ? -pre * 0.34 : clamp(vn, 0, 0.6));            // odbicie
      }
    }
    this.meanVel();
    this.calm = touching && this.vel.length() < 1.3 ? this.calm + dt : 0;
    return C.speed > 0 ? C : null;
  }
  touch(q, n, wall) {
    q.hit = true; q.n.copy(n);
    q.vn = q.v.dot(n);
    if (q.r < 0.1) return;
    const sp = Math.max(-this.vel.dot(n), this.vel.length() * 0.45 * (this.vel.dot(n) < -1 ? 1 : 0));
    if (sp > this.contact.speed) { this.contact.speed = sp; this.contact.n.copy(n); this.contact.point.copy(q.p).addScaledVector(n, -q.r); this.contact.wall = wall; }
  }
  solve(c, min) {
    _a.subVectors(c.b.p, c.a.p);
    const d = _a.length() || 1e-5;
    if (min && d >= c.d) return;
    const k = (d - c.d) / d / (c.a.w + c.b.w);
    c.a.p.addScaledVector(_a, k * c.a.w);
    c.b.p.addScaledVector(_a, -k * c.b.w);
  }
  // kolana zginają się tylko do tyłu, łokcie tylko do przodu
  hinges(limbs) {
    const K = this.k;
    _a.subVectors(K.lP.p, K.rP.p); _b.subVectors(K.chest.p, K.hip.p);
    _z.crossVectors(_a, _b).normalize();
    for (const [a, m, b, dir] of limbs) {
      const A = K[a], M = K[m], B = K[b];
      const d = _c.addVectors(A.p, B.p).multiplyScalar(-0.5).add(M.p).dot(_z) * dir;
      if (d < 0) { M.p.addScaledVector(_z, -d * dir * 0.6); A.p.addScaledVector(_z, d * dir * 0.15); B.p.addScaledVector(_z, d * dir * 0.3); }
    }
  }
  basis(x, y, out) {
    _a.copy(x).normalize(); _z.crossVectors(_a, y).normalize(); _b.crossVectors(_z, _a);
    return out.setFromRotationMatrix(_m.makeBasis(_a, _b, _z));
  }
  // orientacja miednicy i klatki (przód = +Z, lewa = +X)
  frames() {
    const K = this.k;
    this.basis(_c.subVectors(K.lP.p, K.rP.p), _n.subVectors(K.chest.p, K.hip.p), this.hipQ);
    this.basis(_c.subVectors(K.lS.p, K.rS.p), _n.subVectors(K.head.p, K.chest.p), this.chestQ);
  }
}
// obrót nadawany ciosem: ciało odchyla się w stronę lotu, sierpowy dodatkowo okręca
export function hitSpin(vel, twist, out) {
  const s = vel.length();
  return out.crossVectors(UP, vel).normalize().multiplyScalar(Math.min(7, 1.5 + s * 0.2)).add(_a.set(rand(-1.2, 1.2), rand(-1, 1) + twist, rand(-1.2, 1.2)));
}
