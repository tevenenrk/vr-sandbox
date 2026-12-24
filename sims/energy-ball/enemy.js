// Przeciwnik: lata po kanionie, strzela, wchodzi w walkę wręcz, reaguje na ciosy,
// upada, wbija się w ściany i wraca.
import * as THREE from 'three';
import { scene, UP, glowTex, makeLimb, makeJoint, setLimb, solveIK, twoBone, makeCanvasTex, rand, clamp } from './core.js';
import * as canyon from './world.js';
import { boom } from './fx.js';
import { sfx } from './audio.js';
import { Ragdoll, hitSpin } from './ragdoll.js';
import { dustBurst } from './juice.js';

// świat, w którym walczy rywal (kanion albo planeta) — podmieniany przez setEnemyWorld
let world = canyon, ARENA_RADIUS = canyon.ARENA_RADIUS;
export function setEnemyWorld(w) { world = w; ARENA_RADIUS = w.ARENA_RADIUS; }
const heightAt = (x, z) => world.heightAt(x, z), impact = (p, R, n) => world.impact(p, R, n),
  wallDecal = (p, n, R) => world.wallDecal(p, n, R), spawnDebris = (p, R, n) => world.spawnDebris(p, R, n), normalAt = (x, z, o) => world.normalAt(x, z, o), pillarHit = (p, m, n) => world.pillarHit(p, m, n), isOpen = (x, z, r) => world.isOpen(x, z, r);

const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _n = new THREE.Vector3();
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _e = new THREE.Euler();
const Z = new THREE.Vector3(0, 0, 1);
const RIG_BONES = ['Hips', 'Spine2', 'Head', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'RightForeArm', 'RightHand',
  'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'RightUpLeg', 'RightLeg', 'RightFoot'];

// poziomy agresji rywala: odstępy między strzałami, szarżami do zwarcia i ciosami, czas ostrzeżenia,
// szansa na serię i blok, mnożnik obrażeń, siła fali w pojedynku
export const AGGR = [
  { name: 'Bierny', blast: null, rush: null, atk: null, tele: 0.9, combo: 0, block: 0.08, dodge: 0, dmg: 0.5, beam: 1.0, engageCD: 8 },
  { name: 'Łatwy', blast: [6, 10], rush: [22, 32], atk: [1.8, 2.8], tele: 0.85, combo: 0.08, block: 0.12, dodge: 0.12, dmg: 0.7, beam: 1.35, engageCD: 7 },
  { name: 'Normalny', blast: [4, 6.5], rush: [14, 22], atk: [1.1, 2.0], tele: 0.7, combo: 0.22, block: 0.2, dodge: 0.28, dmg: 1, beam: 1.75, engageCD: 6 },
  { name: 'Trudny', blast: [2.4, 4], rush: [8, 13], atk: [0.55, 1.1], tele: 0.5, combo: 0.45, block: 0.3, dodge: 0.45, dmg: 1.4, beam: 2.2, engageCD: 4 },
];
// profile treningowe: manekin (podlatuje, nie atakuje) i powolny napastnik (do nauki bloków)
export const TRAIN = {
  dummy: { name: 'Trening', blast: null, rush: [2, 3], atk: null, tele: 1, combo: 0, block: 0, dmg: 0.3, beam: 1.0, engageCD: 2 },
  idle: { name: 'Trening', blast: null, rush: null, atk: null, tele: 1, combo: 0, block: 0, dmg: 0.3, beam: 1.0, engageCD: 6 },
  attacker: { name: 'Trening', blast: null, rush: [2, 3], atk: [1.6, 2.2], tele: 1.3, combo: 0, block: 0, dmg: 0.3, beam: 1.0, engageCD: 2 },
};
// słaby wojownik na planecie: rzadko szarżuje, bije lekko i nie zmienia form
export const MINION = { name: 'Wojownik', blast: [6, 11], rush: [30, 55], atk: [2.2, 3.4], tele: 0.95, combo: 0, block: 0.05, dodge: 0.08, dmg: 0.35, beam: 0.6, engageCD: 9 };
const MINION_HP = 34;
const MAX_FORMS = [0, 1, 1, 2];
const roll = (r) => (r ? rand(r[0], r[1]) : Infinity);
const ZONES = ['high', 'left', 'right', 'low'];
const ZONE_NAMES = { high: 'z góry', left: 'z lewej', right: 'z prawej', low: 'dołem' };

// reakcje na trafienie: przesunięcie i obrót ciała (w układzie rywala, przód = +Z do gracza)
// sprężyna: ręce i nogi ruszają z bezwładnością i lekko przelatują cel, zamiast sunąć jednostajnie
const _sa = new THREE.Vector3();
function spring(x, v, target, dt, k = 150, c = 17) {
  const n = dt > 0.02 ? 3 : 1, h = dt / n;
  for (let i = 0; i < n; i++) { v.addScaledVector(_sa.subVectors(target, x).multiplyScalar(k).addScaledVector(v, -c), h); x.addScaledVector(v, h); }
}
const _lv = new THREE.Vector3(), _o = new THREE.Vector3(), _hq = new THREE.Quaternion(), _hq2 = new THREE.Quaternion(), _hv = new THREE.Vector3(), _hv2 = new THREE.Vector3();
// dołóż obrót (w świecie) do kości
function turnBone(bone, q) {
  bone.getWorldQuaternion(_hq2).premultiply(q);
  bone.parent.getWorldQuaternion(_q).invert();
  bone.quaternion.copy(_q.multiply(_hq2));
  bone.updateMatrixWorld(true);
}
// stany, w których ciałem rządzi fizyka (ragdoll.js)
const LIMP = new Set(['launched', 'falling', 'ko', 'down', 'embedded']);
const RAGWORLD = { heightAt, normalAt, pillarHit };
const inSpace = () => !!(world.inSpace && world.inSpace());
const TWIST = { hookL: 5, hookR: -5 };
const REACTIONS = {
  head_back: { rx: -0.45, py: 0.05, pz: -0.18 },
  uppercut: { rx: -0.8, py: 0.35, pz: -0.1 },
  crush: { rx: 0.6, py: -0.45, pz: -0.05, knees: 0.35 },
  fold: { rx: 0.7, py: -0.1, pz: -0.3, arms: 1 },
  hookL: { ry: 0.7, rz: -0.35, px: 0.18 },
  hookR: { ry: -0.7, rz: 0.35, px: -0.18 },
};

export class Enemy {
  constructor({ minion = false } = {}) {
    this.minion = minion;
    if (minion) this.trainProfile = MINION;
    this.root = new THREE.Group();
    this.body = new THREE.Group();      // warstwa animacji reakcji
    this.root.add(this.body);
    scene.add(this.root);
    const lam = (color, emissive = 0) => new THREE.MeshLambertMaterial({ color, emissive });
    this.armor = lam(0x8a1a32);
    this.suit = lam(0x24252d);
    this.skin = lam(0x9d8ad8);
    this.mats = [this.armor, this.suit, this.skin];
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0xff3030 });
    const B = this.body;

    const torso = makeLimb(this.suit, 0.16); setLimb(torso, _v1.set(0, 0, 0), _v2.set(0, 0.55, 0));
    const chest = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.3, 0.27), this.armor); chest.position.set(0, 0.4, 0.01);
    const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.18, 0.1, 12), this.armor); belt.position.y = 0.03;
    const neck = makeLimb(this.skin, 0.06); setLimb(neck, _v1.set(0, 0.52, 0), _v2.set(0, 0.64, 0));
    this.head = new THREE.Group();
    this.head.position.y = 0.64;
    const headM = new THREE.Mesh(new THREE.SphereGeometry(0.12, 18, 14), this.skin); headM.position.y = 0.08; headM.scale.set(1, 1.1, 1);
    const helm = new THREE.Mesh(new THREE.SphereGeometry(0.125, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), this.armor); helm.position.y = 0.1;
    this.head.add(headM, helm);
    for (const s of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 6), eyeMat); eye.position.set(s * 0.043, 0.095, 0.105); eye.scale.set(1.4, 0.7, 0.5);
      const horn = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.16, 8), this.armor); horn.position.set(s * 0.09, 0.22, -0.02); horn.rotation.z = -s * 0.5;
      this.head.add(eye, horn);
      const pad = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 8), this.armor); pad.position.set(s * 0.25, 0.53, 0); pad.scale.set(1, 0.7, 1);
      B.add(pad);
    }
    B.add(torso, chest, belt, neck, this.head);
    this.rig = null;
    this.model = null;

    this.limbs = {};
    for (const side of ['left', 'right']) {
      const s = side === 'left' ? 1 : -1;
      const L = {
        s,
        upper: makeLimb(this.suit, 0.05), elbow: makeJoint(this.suit, 0.05), fore: makeLimb(this.skin, 0.042),
        fist: makeJoint(this.armor, 0.055),
        thigh: makeLimb(this.suit, 0.07), knee: makeJoint(this.armor, 0.065), shin: makeLimb(this.suit, 0.055),
        boot: makeJoint(this.armor, 0.07),
        fistV: new THREE.Vector3(), footV: new THREE.Vector3(), from: new THREE.Vector3(),
        fistT: new THREE.Vector3(s * 0.17, 0.45, 0.3), footT: new THREE.Vector3(s * 0.12, -0.78, -0.1),
      };
      B.add(L.upper, L.elbow, L.fore, L.fist, L.thigh, L.knee, L.shin, L.boot);
      this.limbs[side] = L;
    }
    this.primParts = [...B.children];

    this.auraMat = new THREE.SpriteMaterial({ map: glowTex, color: 0xff3048, blending: THREE.AdditiveBlending, transparent: true, opacity: 0.35, depthWrite: false });
    this.aura = new THREE.Sprite(this.auraMat);
    this.aura.position.y = 0.3; this.aura.scale.set(1.6, 2.4, 1);
    this.root.add(this.aura);

    const hb = makeCanvasTex(256, 40);
    this.hb = hb;
    this.hpSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: hb.tex, depthWrite: false, transparent: true }));
    this.hpSprite.position.y = 1.15; this.hpSprite.scale.set(0.6, 0.094, 1);
    this.root.add(this.hpSprite);

    this.markMat = new THREE.SpriteMaterial({ map: glowTex, color: 0xff2020, blending: THREE.AdditiveBlending, transparent: true, opacity: 0, depthWrite: false, depthTest: false });
    this.marker = new THREE.Sprite(this.markMat);
    this.marker.renderOrder = 20;
    scene.add(this.marker);

    this.pos = this.root.position;
    // ruch ciała: prędkość zmierzona z pozycji, przechył, skręt tułowia, spojrzenie
    this.lastPos = new THREE.Vector3(); this.mv = new THREE.Vector3(); this.lag = new THREE.Vector3();
    this.spine = new THREE.Vector3(); this.phase = Math.random() * 6.28; this.arc = 0; this.blastW = 0; this.blastR = 0; this.toe = 0; this.look = 0;
    this.palmMat = new THREE.SpriteMaterial({ map: glowTex, color: 0xff5040, blending: THREE.AdditiveBlending, transparent: true, opacity: 0, depthWrite: false });
    this.palm = new THREE.Sprite(this.palmMat);
    this.body.add(this.palm);
    this.vel = new THREE.Vector3();
    this.rag = new Ragdoll();
    this.ragPos = new THREE.Vector3(); this.ragVel = new THREE.Vector3(); this.hipOff = new THREE.Vector3(); this.pinTo = new THREE.Vector3(); this.wallN = new THREE.Vector3(0, 0, 1);
    this.slamCD = 0; this.twist = 0; this.newSpin = false; this.catchAir = false; this.stunT = 0; this.evadeCD = 0;
    this.level = 1;
    this.aggr = 2;
    this.maxHp = minion ? MINION_HP : 120;
    this.flash = 0;
    this.recoil = new THREE.Vector3();
    this.chestW = new THREE.Vector3();
    this.headW = new THREE.Vector3();
    this.reaction = null;
    this.guardT = 0;
    this.pendingLaunch = null;
    this.spawn(true);
  }

  spawn(first = false) {
    this.hp = this.maxHp;
    this.rag.on = false; this.stunT = 0;
    this.body.quaternion.identity(); this.body.position.set(0, 0, 0);
    this.form = 0;
    this.powerup = 0;
    this.state = 'fly';
    this.timer = 0;
    this.vel.set(0, 0, 0);
    this.wp = new THREE.Vector3(); this.blastW = this.blastR = 0;
    this.wpT = 0;
    this.blastT = roll(this.A.blast);
    this.rushT = roll(this.A.rush);
    this.engageCD = 2;
    this.attack = null;
    this.atkT = 1.4;
    this.combo = 0;
    this.meleeT = 0;
    this.spin = new THREE.Vector3();
    this.root.visible = true;
    this.root.quaternion.identity();
    this.reaction = null;
    this.pendingLaunch = null;
    if (first) this.pos.set(6, heightAt(6, -32) + 5, -32);
    else {
      for (let i = 0; i < 30; i++) {
        const a = Math.random() * Math.PI * 2, d = rand(25, 50);
        const x = Math.sin(a) * d, z = -10 + Math.cos(a) * d;
        if (isOpen(x, z, 4)) { this.pos.set(x, heightAt(x, z) + 6, z); break; }
      }
    }
    this.drawHp();
  }

  drawHp() {
    const { ctx, tex } = this.hb;
    ctx.clearRect(0, 0, 256, 40);
    ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(0, 0, 256, 40);
    ctx.fillStyle = '#ff3a4a'; ctx.fillRect(4, 4, 248 * Math.max(0, this.hp / this.maxHp), 32);
    ctx.fillStyle = '#fff'; ctx.font = 'bold 24px system-ui, sans-serif';
    ctx.fillText(this.minion ? 'Wojownik' : `Rywal  poz. ${this.level}`, 10, 29);
    tex.needsUpdate = true;
  }

  get hittable() { return this.root.visible && this.state !== 'ko' && this.state !== 'gone'; }
  get radius() { return 0.55; }
  chest(out) {
    if (this.rig) return this.rig.bones.Spine2.getWorldPosition(out);
    return out.set(0, 0.35, 0).applyMatrix4(this.body.matrixWorld);
  }

  // --- własny model (szkielet Mixamo) ------------------------------------------------
  setModel(scene) {
    const bones = {};
    const mats = [];
    scene.traverse((o) => {
      if (o.isBone) bones[o.name.replace(/^mixamorig[:_]?/i, '')] = o;
      if (o.isMesh) {
        o.frustumCulled = false;
        for (const m of (Array.isArray(o.material) ? o.material : [o.material])) if (m && m.emissive) mats.push(m);
      }
    });
    const missing = RIG_BONES.filter(n => !bones[n]);
    if (missing.length) return { ok: false, missing };
    this.clearModel();
    // skala do ~1,8 m, stopy na wysokości stóp rywala, wyśrodkowanie
    scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(scene);
    const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
    const s = 1.8 / Math.max(0.01, size.y);
    scene.scale.multiplyScalar(s);
    scene.position.set(-center.x * s, -box.min.y * s, -center.z * s);
    const wrap = new THREE.Group();
    wrap.position.y = -0.86;
    wrap.add(scene);
    this.body.add(wrap);
    this.model = wrap;
    const rest = [];
    scene.traverse((o) => { if (o.isBone) rest.push([o, o.quaternion.clone()]); });
    this.rig = { bones, rest, mats };
    for (const p of this.primParts) p.visible = false;
    return { ok: true };
  }
  clearModel() {
    if (this.model) this.body.remove(this.model);
    this.model = null;
    this.rig = null;
    for (const p of this.primParts) p.visible = true;
  }
  applyRig(ctx) {
    const { bones, rest } = this.rig;
    for (const [b, q] of rest) b.quaternion.copy(q);
    this.root.updateMatrixWorld(true);
    this.body.getWorldQuaternion(_q2);
    if (this.rag.on) { this.applyLimp(bones); return; }
    // skręt i pochylenie tułowia rozłożone na kręgosłup (barki idą za ciosem)
    const sp = this.spine;
    if (Math.abs(sp.x) + Math.abs(sp.y) + Math.abs(sp.z) > 0.01) {
      _hq.setFromEuler(_e.set(sp.x / 2, sp.y / 2, sp.z / 2)); _hq.premultiply(_q2).multiply(_hq2.copy(_q2).invert());
      const q = _hq.clone();
      for (const n of ['Spine', 'Spine2']) if (bones[n]) turnBone(bones[n], q);
    }
    for (const side of ['left', 'right']) {
      const L = this.limbs[side], P = side === 'left' ? 'Left' : 'Right';
      const tgt = this.body.localToWorld(_v1.copy(L.fistT));
      twoBone(bones[P + 'Arm'], bones[P + 'ForeArm'], bones[P + 'Hand'], tgt, _n.set(L.s * 0.6, -1, -0.5).applyQuaternion(_q2));
      const ft = this.body.localToWorld(_v1.copy(L.footT));
      twoBone(bones[P + 'UpLeg'], bones[P + 'Leg'], bones[P + 'Foot'], ft, _n.set(L.s * 0.12, 0.2, 1).applyQuaternion(_q2));
      // w locie palce stóp obciągnięte
      if (this.toe > 0.02) turnBone(bones[P + 'Foot'], _hq.setFromAxisAngle(_hv.set(1, 0, 0).applyQuaternion(_q2), this.toe));
    }
    // głowa patrzy na gracza (także gdy ciało jest pochylone w szarży)
    if (this.look > 0.02 && ctx && ctx.head) {
      _hv.set(0, 0, 1).applyQuaternion(_q2).applyQuaternion(_hq.identity());
      bones.Head.getWorldPosition(_hv2); _hv2.subVectors(ctx.head, _hv2).normalize();
      const ang = Math.min(1.25, _hv.angleTo(_hv2)) * this.look;
      _hv.cross(_hv2);
      if (_hv.lengthSq() > 1e-6) {
        _hv.normalize();
        if (bones.Neck) turnBone(bones.Neck, _hq.setFromAxisAngle(_hv, ang * 0.4));
        turnBone(bones.Head, _hq.setFromAxisAngle(_hv, ang * 0.6));
      }
    }
  }

  // kości według punktów bezwładnego ciała
  applyLimp(bones) {
    const K = this.rag.k;
    // klatka względem miednicy → zgięcie kręgosłupa
    _hq.copy(this.rag.chestQ).multiply(_hq2.copy(this.rag.hipQ).invert());
    if (_hq.w < 0) _hq.set(-_hq.x, -_hq.y, -_hq.z, -_hq.w);
    const half = new THREE.Quaternion().slerp(_hq, clamp(1.1 / Math.max(0.01, 2 * Math.acos(clamp(_hq.w, -1, 1))), 0, 1) * 0.5);
    for (const n of ['Spine', 'Spine2']) if (bones[n]) turnBone(bones[n], half);
    for (const [P, S, E, H, U, L, F] of [['Left', 'lS', 'lE', 'lH', 'lP', 'lK', 'lF'], ['Right', 'rS', 'rE', 'rH', 'rP', 'rK', 'rF']]) {
      _n.addVectors(K[S].p, K[H].p).multiplyScalar(-0.5).add(K[E].p);
      if (_n.lengthSq() < 1e-4) _n.set(0, 0, -1).applyQuaternion(this.rag.chestQ);
      twoBone(bones[P + 'Arm'], bones[P + 'ForeArm'], bones[P + 'Hand'], K[H].p, _n.normalize());
      _n.addVectors(K[U].p, K[F].p).multiplyScalar(-0.5).add(K[L].p);
      if (_n.lengthSq() < 1e-4) _n.set(0, 0, 1).applyQuaternion(this.rag.hipQ);
      twoBone(bones[P + 'UpLeg'], bones[P + 'Leg'], bones[P + 'Foot'], K[F].p, _n.normalize());
    }
  }

  faceTowards(target, dt, rate = 8) {
    _v1.subVectors(target, this.pos); _v1.y = 0;
    if (_v1.lengthSq() < 1e-4) return;
    _m.lookAt(_v1.normalize(), _v2.set(0, 0, 0), UP);
    _q.setFromRotationMatrix(_m);
    this.root.quaternion.slerp(_q, 1 - Math.exp(-dt * rate));
  }

  pickWaypoint(head) {
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * Math.PI * 2, d = rand(9, 22);
      const x = head.x + Math.sin(a) * d, z = head.z + Math.cos(a) * d;
      if (Math.hypot(x, z) > ARENA_RADIUS - 8 || !isOpen(x, z, 2)) continue;
      const g = heightAt(x, z);
      this.wp.set(x, Math.max(g + 2.5, head.y + rand(-1, 6)), z);
      this.wpT = rand(2.5, 4.5);
      this.arc = rand(-0.7, 0.7);
      return;
    }
    this.wp.set(head.x, head.y + 3, head.z);
    this.wpT = 2;
  }

  // --- trafienia ---------------------------------------------------------------
  damage(d) {
    this.onDamage && this.onDamage(Math.min(d, this.hp));
    this.hp -= d;
    this.flash = 1;
    this.drawHp();
    if (this.hp <= 0 && this.state !== 'ko') {
      this.hp = 0;
      this.drawHp();
      this.state = 'ko';
      this.timer = 0;
      this.attack = null;
      this.markMat.opacity = 0;
      if (this.vel.lengthSq() < 4) this.vel.set(0, 3, 0);
      this.onKO && this.onKO();
      return true;
    }
    return false;
  }
  react(type, amp = 1) {
    if (!REACTIONS[type]) type = 'head_back';
    this.reaction = { type, t: 0, dur: 0.32 + amp * 0.18, amp };
    // ręce i nogi szarpnięte uderzeniem (sprężyny same wrócą do gardy)
    for (const L of Object.values(this.limbs)) { L.fistV.add(_sa.set(rand(-1.5, 1.5), rand(-1, 2), 3.2).multiplyScalar(amp)); L.footV.add(_sa.set(rand(-0.6, 0.6), 0, 1.6).multiplyScalar(amp)); }
  }
  hitByBall(dmg, dir, strong, ctx) {
    if (this.remote) { this.flash = 1; this.react('head_back', strong ? 1.5 : 1); ctx.netHit && ctx.netHit({ dmg, dir: dir.toArray(), strong, ball: true }); return; }
    if (!this.hittable) return;
    const wasMelee = this.state === 'melee';
    if (this.damage(dmg)) { this.vel.copy(dir).multiplyScalar(strong ? 25 : 10); if (wasMelee) ctx.meleeEnd(); return; }
    this.react('head_back', strong ? 1.5 : 1);
    if (strong) this.launch(_v1.copy(dir).multiplyScalar(22).addScaledVector(UP, 4), ctx);
    else if (!wasMelee) { this.fall(_v1.copy(dir).multiplyScalar(9).addScaledVector(UP, 1)); }
    else this.recoil.addScaledVector(dir, 0.25);
  }
  // cios wręcz: reakcja zależna od kierunku; przy mocnym ciosie wyrzut po krótkiej chwili
  get A() { return this.trainProfile || AGGR[this.aggr] || AGGR[2]; }
  setTraining(name) { this.trainProfile = name ? TRAIN[name] : null; this.rushT = roll(this.A.rush); this.blastT = roll(this.A.blast); this.atkT = roll(this.A.atk); }
  get formMul() { return 1 + this.form * 0.3; }
  // gotowy na kolejny cios dopiero, gdy wróci po odrzucie i skończy reakcję
  readyForHit() {
    if (this.state !== 'melee') return true;
    return this.recoil.length() < 0.5 && (!this.reaction || this.reaction.t > this.reaction.dur * 0.6);
  }
  // czy pora na przemianę (mniej życia → wyższa forma)
  wantsPowerUp() {
    if (this.remote || this.trainProfile || this.state !== 'fly' || !this.hittable) return false;
    const max = MAX_FORMS[this.aggr] || 0;
    if (this.form >= max) return false;
    const th = this.form === 0 ? 0.5 : 0.25;
    return this.hp < this.maxHp * th;
  }
  powerUp() {
    this.form++;
    this.hp = Math.min(this.maxHp, this.hp + this.maxHp * 0.2);
    this.drawHp();
  }
  setAggr(i) {
    this.aggr = Math.max(0, Math.min(AGGR.length - 1, i));
    this.blastT = Math.min(this.blastT, roll(this.A.blast));
    this.rushT = roll(this.A.rush);
  }
  // pozycja dłoni (środek) do ładowania fali
  handsCenter(out) { return this.body.localToWorld(out.set(0, 0.42, 0.42)); }
  canCharge() { return !this.minion && this.hittable && (this.state === 'fly' || this.state === 'rush'); }
  startCharging() { this.state = 'charging'; this.timer = 0; this.attack = null; this.markMat.opacity = 0; }
  startStruggle() { this.state = 'struggle'; this.timer = 0; }
  endStruggle() { if (this.state === 'struggle' || this.state === 'charging') { this.state = 'fly'; this.wpT = 0; this.rushT = roll(this.A.rush); this.engageCD = 3; } }
  beamForce() { return this.A.beam * (1 + (this.level - 1) * 0.08) * (1 + this.form * 0.25); }

  // knock: odrzut na kilka metrów po słabszym ciosie (potem wraca do zwarcia)
  hitMelee(dmg, dir, launchVel, ctx, reaction = 'head_back', strong = false, knock = 0, extra = {}) {
    if (this.remote) {
      this.flash = 1; this.react(reaction, strong ? 1.7 : 1);
      ctx.netHit && ctx.netHit({ dmg, dir: dir.toArray(), launch: launchVel ? launchVel.toArray() : null, knock, reaction, ...extra });
      return;
    }
    if (!this.hittable) return;
    this.twist = TWIST[reaction] || 0;
    const wasMelee = this.state === 'melee';
    if (this.damage(dmg)) { this.vel.copy(launchVel || _v1.copy(dir).multiplyScalar(8)); if (wasMelee) ctx.meleeEnd(); return; }
    this.react(reaction, strong ? 1.7 : 1);
    this.attack = null;
    this.markMat.opacity = 0;
    if (launchVel) {
      if (wasMelee) this.pendingLaunch = { v: launchVel.clone(), t: 0.09 };
      else this.launch(launchVel, ctx);
    } else if (wasMelee) {
      this.recoil.addScaledVector(dir, knock || (strong ? 0.45 : 0.22));
      if (knock > 1) this.recoil.addScaledVector(UP, knock * 0.12);
      this.atkT = Math.max(this.atkT, 0.6 + knock * 0.2); // chwila oszołomienia
    } else this.fall(_v1.copy(dir).multiplyScalar(7));
  }
  launch(v, ctx) {
    const wasMelee = this.state === 'melee';
    this.state = 'launched';
    this.timer = 0;
    this.vel.copy(v);
    this.attack = null;
    this.pendingLaunch = null;
    this.markMat.opacity = 0;
    this.newSpin = true; this.catchAir = false; this.rag.pin = null;
    if (wasMelee) ctx.meleeEnd();
    this.engageCD = 2.5;
  }
  // słabsze trafienie w locie: traci równowagę; czasem łapie ją jeszcze w powietrzu
  fall(v) { this.state = 'falling'; this.timer = 0; this.vel.copy(v); this.newSpin = true; this.catchAir = Math.random() < 0.55; this.rag.pin = null; }
  // unik przed kulą: krótki zryw w bok
  evade(dir) {
    if (this.state !== 'fly' || this.evadeCD > 0 || this.blastW > 0) return false;
    this.evadeCD = 2.2;
    this.vel.addScaledVector(dir, 21); this.wpT = Math.max(this.wpT, 0.6); this.wp.copy(this.pos).addScaledVector(dir, 7);
    return true;
  }
  // idealny blok albo unik gracza: rywal traci rytm i odsłania się
  stagger(t = 1.4) { this.stunT = t; this.attack = null; this.combo = 0; this.markMat.opacity = 0; this.react('head_back', 1.1); }
  blocksHit(charge, attackerForm = 0) {
    if (this.remote || this.state !== 'melee' || this.reaction || this.stunT > 0) return false;
    const b = Math.random() < this.A.block * (charge < 0.35 ? 1.4 : 0.5);
    if (b && charge >= 0.7 && attackerForm > this.form) return 'pierced';
    if (b) this.guardT = 0.4;
    return b;
  }

  // --- bezwładne ciało -----------------------------------------------------------
  joint(name, out) {
    if (this.rig) return this.rig.bones[name].getWorldPosition(out);
    const s = name.startsWith('Left') ? 1 : -1, L = this.limbs[s > 0 ? 'left' : 'right'];
    switch (name.replace(/^(Left|Right)/, '')) {
      case 'Hips': out.set(0, 0, 0); break;
      case 'Spine2': out.set(0, 0.4, 0); break;
      case 'Head': out.set(0, 0.66, 0); break;
      case 'Arm': out.set(s * 0.24, 0.5, 0); break;
      case 'ForeArm': out.copy(L.elbow.position); break;
      case 'Hand': out.copy(L.fist.position); break;
      case 'UpLeg': out.set(s * 0.1, -0.02, 0); break;
      case 'Leg': out.copy(L.knee.position); break;
      default: out.copy(L.boot.position);
    }
    return this.body.localToWorld(out);
  }
  syncRag() { this.pos.copy(this.rag.k.hip.p); this.ragPos.copy(this.pos); this.vel.copy(this.rag.vel); this.ragVel.copy(this.vel); }
  updateRag(dt, ctx) {
    const R = this.rag, space = inSpace();
    this.slamCD -= dt;
    if (!R.on) {
      this.root.updateMatrixWorld(true);
      this.joint('Hips', _v1); this.hipOff.copy(this.body.worldToLocal(_v1));
      R.start((n, o) => this.joint(n, o), this.vel, hitSpin(this.vel, this.twist, _o));
      this.slamCD = 0;
    } else {
      // ktoś z zewnątrz przesunął ciało albo zmienił mu prędkość (kolejny cios, teleport)
      if (_v1.subVectors(this.pos, this.ragPos).lengthSq() > 1e-4) R.shift(_v1);
      if (_v1.subVectors(this.vel, this.ragVel).lengthSq() > 0.25) R.impulse(_v1, this.newSpin ? hitSpin(this.vel, this.twist, _o) : null);
    }
    this.newSpin = false;
    const pre = _hv2.copy(R.vel), st = this.state;
    if (R.pin) R.pin.lerp(this.pinTo, 1 - Math.exp(-dt * 14));
    const hit = R.step(dt, { gravity: space ? 0 : st === 'launched' ? (this.timer > 0.35 ? 10 : 0.5) : 11, drag: space ? 0.45 : 0.88, world: RAGWORLD });
    // skraj areny
    const hip = R.k.hip.p, r = Math.hypot(hip.x, hip.z);
    if (r > ARENA_RADIUS) { R.shift(_v1.set(hip.x, 0, hip.z).multiplyScalar(ARENA_RADIUS / r - 1)); R.impulse(_v1.set(R.vel.x * -1.3, 0, R.vel.z * -1.3), null); }
    if (hit && hit.speed > 4 && this.slamCD <= 0) this.smash(hit, pre, ctx);
    this.syncRag();
    const T = this.timer;
    if (R.pin && this.state === 'ko' && T > 1) { R.pin = null; R.impulse(_v1.copy(this.wallN).multiplyScalar(3), null); this.syncRag(); }
    switch (this.state) {
      case 'embedded':
        if (T > 1.1) { R.pin = null; R.impulse(_v1.copy(this.wallN).multiplyScalar(3.5), null); this.syncRag(); this.state = 'falling'; this.timer = 0; this.catchAir = false; }
        break;
      case 'launched':
      case 'falling':
        if (R.calm > 0.3) { this.state = 'down'; this.timer = 0; }
        else if (T > (space ? (this.state === 'launched' ? 2.4 : 1.5) : 7)) this.recover();
        else if (this.catchAir && this.state === 'falling' && T > 0.8 && this.pos.y - heightAt(this.pos.x, this.pos.z) > 4) this.recover();
        break;
      case 'down':
        if (T > 1.2) this.recover();
        break;
      case 'ko':
        if (T > (this.minion ? 2.2 : 3.2)) {
          boom(this.pos, this.minion ? 0.9 : 1.4, { color: 0xff4060, hot: 0xffd0d0, spark: 0xffc0c0 });
          sfx.explode(this.pos, 1.4);
          this.root.visible = false;
          this.state = 'gone';
          this.timer = 0;
        }
    }
  }
  // uderzenie ciałem w ziemię albo ścianę: krater, wbicie w skałę, odbicie
  smash(hit, pre, ctx) {
    const R = this.rag, point = hit.point.clone(), n = hit.n.clone(), speed = hit.speed;
    this.slamCD = 0.35;
    if (speed <= 11) {
      sfx.punch(Math.min(0.5, speed * 0.04), point);
      dustBurst(point, 5, 1.5, 0.5);
      if (this.state === 'launched') { this.state = 'falling'; this.timer = 0; }
      return;
    }
    const size = 1.3 + speed * 0.07, steep = hit.wall || n.y < 0.6;
    if (hit.wall) { wallDecal(point, n, size * 0.9); spawnDebris(point, size, n); } else impact(point, size, _n);
    boom(point, 0.5 + speed * 0.03, { big: true, ground: n.y > 0.6, color: 0xff7a30, hot: 0xffe0a0, spark: 0xffd090 });
    sfx.explode(point, 0.6 + speed * 0.03);
    dustBurst(point, 14, 7, 1.4);
    ctx.onSlam && ctx.onSlam(point, speed);
    // na planecie rozpędzony wojownik przebija budynek i leci dalej
    if (this.minion && hit.wall) { R.ghost = 0.3; R.impulse(_v1.copy(pre).multiplyScalar(0.6).sub(R.vel), null); }
    else if (steep && speed > 15 && this.state !== 'ko' && !inSpace()) {
      this.state = 'embedded'; this.timer = 0; this.wallN.copy(n);
      R.scaleVel(0.3);
      R.pin = R.k.chest.p.clone();
      // wyrwa cofnęła skałę — wbij go aż do nowej powierzchni
      this.pinTo.copy(point).addScaledVector(n, 0.12);
      if (!hit.wall) for (let s = 0; s < size * 4; s += 0.25) { _v1.copy(point).addScaledVector(n, -s); if (_v1.y < heightAt(_v1.x, _v1.z) + 0.15) { this.pinTo.copy(_v1).addScaledVector(n, 0.12); break; } }
    } else { R.scaleVel(0.7); if (this.state === 'launched') { this.state = 'falling'; this.timer = 0; } }
    this.syncRag();
    if (this.state !== 'ko') this.damage(Math.min(25, speed * 0.4));
  }
  // z powrotem pod kontrolą: zachowaj ułożenie ciała, dalej prowadzi je animacja wstawania
  endRag() {
    const R = this.rag;
    if (_v1.subVectors(this.pos, this.ragPos).lengthSq() > 1e-4) R.shift(_v1);
    R.frames(); R.on = false; R.pin = null;
    _v1.set(0, 0, 1).applyQuaternion(R.hipQ); _v1.y = 0;
    if (_v1.lengthSq() < 0.05) _v1.set(0, 1, 0).applyQuaternion(R.hipQ).setY(0);
    _q.setFromAxisAngle(UP, Math.atan2(_v1.x, _v1.z));
    this.root.quaternion.copy(_q);
    this.body.quaternion.copy(_q.invert().multiply(R.hipQ));
    this.body.position.set(0, 0, 0);
    this.pos.copy(R.k.hip.p).sub(_v1.copy(this.hipOff).applyQuaternion(R.hipQ));
    this.lastPos.copy(this.pos); this.mv.set(0, 0, 0);
    for (const L of Object.values(this.limbs)) { L.fistV.set(0, 0, 0); L.footV.set(0, 0, 0); }
  }

  // --- AI ------------------------------------------------------------------------
  // --- tryb gry we dwoje: rywal = drugi gracz (pozycje z sieci) --------------------
  setRemote(on) {
    this.remote = on ? { has: false, head: new THREE.Vector3(), fwd: new THREE.Vector3(0, 0, 1), hands: { left: new THREE.Vector3(), right: new THREE.Vector3() }, feet: { left: new THREE.Vector3(), right: new THREE.Vector3() }, vel: new THREE.Vector3(), st: 'fly', aura: 0 } : null;
    this.attack = null; this.markMat.opacity = 0; this.reaction = null; this.pendingLaunch = null;
    if (!on) this.spawn();
  }
  applyRemote(m) {
    const R = this.remote;
    if (!R) return;
    R.has = true;
    R.head.fromArray(m.h); R.fwd.set(m.f[0], 0, m.f[1]).normalize();
    R.hands.left.fromArray(m.lh); R.hands.right.fromArray(m.rh);
    R.feet.left.fromArray(m.lf); R.feet.right.fromArray(m.rf);
    R.vel.fromArray(m.v || [0, 0, 0]);
    R.st = m.st || 'fly';
    R.aura = m.au || 0;
    if (Math.round(this.hp) !== Math.round(m.hp) || this.maxHp !== m.mhp) { this.hp = m.hp; this.maxHp = m.mhp; this.drawHp(); }
    this.form = m.fm || 0;
  }
  updateRemote(dt, t, ctx) {
    const R = this.remote;
    this.root.visible = R.has;
    if (!R.has) return;
    this.state = R.st === 'launched' ? 'launched' : 'fly';
    this.vel.copy(R.vel);
    // miednica pod głową drugiego gracza
    _v1.copy(R.head).addScaledVector(UP, -0.68).addScaledVector(R.fwd, -0.08);
    if (this.pos.distanceTo(_v1) > 6) this.pos.copy(_v1); else this.pos.lerp(_v1, 1 - Math.exp(-dt * 18));
    _m.lookAt(R.fwd, _v2.set(0, 0, 0), UP);
    _q.setFromRotationMatrix(_m);
    this.root.quaternion.slerp(_q, 1 - Math.exp(-dt * 12));
    this.pose(dt, t, ctx);
  }

  update(dt, t, ctx) {
    if (this.remote) { this.timer += dt; this.flash = Math.max(0, this.flash - dt * 4); this.updateRemote(dt, t, ctx); return; }
    this.timer += dt;
    this.engageCD -= dt;
    this.evadeCD -= dt;
    if (this.rag.on && !LIMP.has(this.state)) this.endRag();
    this.guardT = Math.max(0, this.guardT - dt);
    this.blastR = Math.max(0, this.blastR - dt);
    if (this.state !== 'fly' && this.blastW > 0) { this.blastW = 0; this.blastT = roll(this.A.blast); }
    this.flash = Math.max(0, this.flash - dt * 4);
    this.recoil.multiplyScalar(Math.pow(0.18, dt)); // odrzut powoli wygasa → rywal wraca do zwarcia
    const head = ctx.head;
    const dist = this.pos.distanceTo(head);
    const lvl = this.level;

    if (this.pendingLaunch) {
      this.pendingLaunch.t -= dt;
      if (this.pendingLaunch.t <= 0) this.launch(this.pendingLaunch.v, ctx);
    }

    switch (this.state) {
      case 'fly': {
        this.wpT -= dt;
        const far = this.pos.distanceTo(this.wp);
        if (this.wpT <= 0) this.pickWaypoint(head);
        else if (far < 2 && this.wpT > 1.2) this.wpT = rand(0.4, 1.2);       // dolot: chwila zawisu
        // przelot łukiem z rozpędem i wyhamowaniem przed celem
        _v1.subVectors(this.wp, this.pos);
        _v2.crossVectors(UP, _v1).multiplyScalar(this.arc * clamp(far / 14, 0, 1));
        _v1.add(_v2).normalize().multiplyScalar(Math.min(9 + lvl, far * 1.7));
        this.vel.lerp(_v1, 1 - Math.exp(-dt * 2.4));
        this.moveFlying(dt);
        this.faceTowards(head, dt, 4);
        this.blastT -= dt;
        // strzał: najpierw wyciąga rękę i zbiera energię, dopiero potem odpala
        if (this.blastT <= 0 && dist > 6 && dist < 45 && this.blastW <= 0) { this.blastT = 1e3; this.blastW = 0.5; }
        if (this.blastW > 0) {
          this.blastW -= dt;
          if (this.blastW <= 0) {
            this.blastT = roll(this.A.blast) / (1 + lvl * 0.08);
            this.blastR = 0.35;
            this.limbs.right.fist.getWorldPosition(_v2);
            _v1.copy(head).addScaledVector(UP, -0.2).sub(_v2).normalize();
            ctx.fireBlast(_v2.clone(), _v1.clone(), this);
          }
        }
        this.rushT -= dt;
        // kilku wojowników: naraz szarżuje najwyżej jeden (ctx.mayRush)
        if (this.rushT <= 0) { if (!ctx.mayRush || ctx.mayRush(this)) { this.state = 'rush'; this.timer = 0; } else this.rushT = rand(3, 7); }
        if (dist < 2.8 && this.engageCD <= 0 && (!ctx.mayMelee || ctx.mayMelee(this))) this.enterMelee(ctx);
        break;
      }
      case 'rush': {
        _v1.subVectors(head, this.pos).normalize().multiplyScalar(15 + lvl);
        this.vel.lerp(_v1, 1 - Math.exp(-dt * 3));
        this.moveFlying(dt);
        this.faceTowards(head, dt, 8);
        if (dist < 2.6) { if (!ctx.mayMelee || ctx.mayMelee(this)) this.enterMelee(ctx); else { this.state = 'fly'; this.rushT = roll(this.A.rush); } }
        if (this.timer > 6) { this.state = 'fly'; this.rushT = roll(this.A.rush); }
        break;
      }
      case 'melee': this.updateMelee(dt, t, ctx); break;
      case 'charging':
      case 'struggle':
        this.vel.multiplyScalar(Math.pow(0.02, dt));
        this.pos.addScaledVector(this.vel, dt);
        if (this.pos.y < heightAt(this.pos.x, this.pos.z) + 1.3) this.pos.y += dt * 3;
        this.faceTowards(head, dt, 6);
        if (this.state === 'charging' && this.timer > 15) this.endStruggle();
        break;
      case 'falling': case 'launched': case 'down': case 'embedded': case 'ko': this.updateRag(dt, ctx); break;
      case 'recover':
        this.pos.y += 4 * dt * Math.min(1, this.timer * 2.5);
        this.faceTowards(head, dt, 3);
        if (this.timer > 1.2) { this.state = 'fly'; this.wpT = 0; this.rushT = roll(this.A.rush); this.engageCD = 2; }
        break;
      case 'gone':
        if (this.timer > 3 && !this.minion) { this.level++; this.maxHp = 120 + (this.level - 1) * 30; this.spawn(); }
        break;
    }
    this.pose(dt, t, ctx);
  }

  moveFlying(dt) {
    this.pos.addScaledVector(this.vel, dt);
    const g = heightAt(this.pos.x, this.pos.z);
    _v2.copy(this.pos).addScaledVector(this.vel, 0.7);
    if (heightAt(_v2.x, _v2.z) > this.pos.y - 1) this.vel.y += 25 * dt;
    if (this.pos.y < g + 1.3) this.pos.y += (g + 1.3 - this.pos.y) * (1 - Math.exp(-dt * 8));
    const r = Math.hypot(this.pos.x, this.pos.z);
    if (r > ARENA_RADIUS - 4) { this.pos.x *= (ARENA_RADIUS - 4) / r; this.pos.z *= (ARENA_RADIUS - 4) / r; }
    if (pillarHit(this.pos, 0.6, _n)) this.pos.addScaledVector(_n, 0.3);
    if (!(world.inSpace && world.inSpace())) this.pos.y = Math.min(this.pos.y, 80);
  }

  recover() { this.state = 'recover'; this.timer = 0; this.vel.set(0, 0, 0); this.reaction = null; }

  enterMelee(ctx) {
    ctx.onEnterMelee && ctx.onEnterMelee(this);
    this.state = 'melee';
    this.timer = 0;
    this.meleeT = 0;
    this.atkT = roll(this.A.atk) * 0.8;
    this.attack = null;
    this.combo = 0;
    this.vel.set(0, 0, 0);
    ctx.meleeStart();
  }
  leaveMelee(ctx) {
    this.state = 'fly';
    this.attack = null;
    this.pendingLaunch = null;
    this.markMat.opacity = 0;
    this.engageCD = this.A.engageCD;
    this.wpT = 0;
    ctx.meleeEnd();
  }

  attackPoint(zone, ctx, out) {
    out.copy(ctx.head);
    switch (zone) {
      case 'high': return out.addScaledVector(UP, 0.08).addScaledVector(ctx.bodyFwd, 0.28);
      case 'left': return out.addScaledVector(ctx.right, -0.3).addScaledVector(UP, -0.12).addScaledVector(ctx.bodyFwd, 0.18);
      case 'right': return out.addScaledVector(ctx.right, 0.3).addScaledVector(UP, -0.12).addScaledVector(ctx.bodyFwd, 0.18);
      default: return out.addScaledVector(UP, -0.55).addScaledVector(ctx.bodyFwd, 0.32);
    }
  }

  updateMelee(dt, t, ctx) {
    this.meleeT += dt;
    this.stunT -= dt;
    // ruch w walce: krążenie na boki, kołysanie, odskok po trafieniu
    const sway = Math.sin(this.meleeT * 1.3) * 0.32 + Math.sin(this.meleeT * 3.1) * 0.06;
    const dash = this.attack && !this.attack.struck ? -0.15 * Math.min(1, this.attack.t / this.attack.dur) : 0;
    _v1.copy(ctx.anchor || ctx.head).addScaledVector(ctx.bodyFwd, 1.25 + dash).addScaledVector(ctx.right, sway)
      .addScaledVector(UP, -0.68 + Math.sin(this.meleeT * 2.4) * 0.05).add(this.recoil);
    const g = heightAt(_v1.x, _v1.z);
    if (_v1.y < g + 0.85) _v1.y = g + 0.85;
    this.pos.lerp(_v1, 1 - Math.exp(-dt * 7));
    this.faceTowards(ctx.head, dt, 10);
    if (this.pendingLaunch) return;
    if (this.pos.distanceTo(ctx.head) > 8 || this.meleeT > 30) { this.leaveMelee(ctx); return; }
    if (this.recoil.length() > 0.8) { if (this.attack && !this.attack.struck) { this.attack = null; this.markMat.opacity = 0; } return; }

    const tele = Math.max(0.36, this.A.tele - (this.level - 1) * 0.04) * (this.combo > 0 ? 0.7 : 1);
    if (!this.attack) {
      if (this.stunT > 0) return;           // wytrącony z rytmu — czas na kontrę
      this.atkT -= dt;
      if (this.atkT <= 0 && !this.reaction && this.A.atk) {
        const zone = ZONES[Math.floor(Math.random() * ZONES.length)];
        const hand = zone === 'left' ? 'right' : zone === 'right' ? 'left' : (Math.random() < 0.5 ? 'left' : 'right');
        // naładowany cios (pomarańczowy znacznik) — przebija blok, jeśli rywal ma wyższą formę
        const charged = Math.random() < 0.15 + this.form * 0.2;
        this.attack = { zone, t: 0, dur: tele * (charged ? 1.25 : 1), hand, struck: false, charged };
        this.markMat.color.setHex(charged ? 0xff8a10 : 0xff2020);
        if (this.combo === 0 && Math.random() < this.A.combo + (this.level - 1) * 0.04) this.combo = 1 + Math.floor(Math.random() * 2);
        sfx.warn();
        ctx.announce && ctx.announce(`Cios ${ZONE_NAMES[zone]}! Blokuj (X/A)`);
      }
    } else {
      const A = this.attack;
      A.t += dt;
      const target = this.attackPoint(A.zone, ctx, _v2);
      this.marker.position.copy(target);
      const k = Math.min(1, A.t / A.dur);
      this.marker.scale.setScalar(0.12 + 0.18 * k);
      this.markMat.opacity = 0.35 + 0.5 * k * (0.6 + 0.4 * Math.sin(A.t * 40));
      if (!A.struck && A.t >= A.dur) {
        A.struck = true;
        this.markMat.opacity = 0;
        const blocked = ctx.checkBlock(target, A.zone);
        if (blocked && A.charged && this.form > ctx.playerForm()) {
          ctx.onPierced(target.clone());
          ctx.hurtPlayer((7 + this.level * 1.5) * this.A.dmg * this.formMul * 0.6, target.clone());
        } else if (blocked) {
          ctx.onBlocked(target.clone());
          this.recoil.addScaledVector(ctx.bodyFwd, 0.3);
          this.react('head_back', 0.6);
          this.combo = 0;
        } else {
          ctx.hurtPlayer((7 + this.level * 1.5) * this.A.dmg * this.formMul, target.clone());
        }
      }
      if (A.t > A.dur + 0.22) {
        this.attack = null;
        if (this.combo > 0) { this.combo--; this.atkT = 0.12; }
        else this.atkT = roll(this.A.atk) / (1 + (this.level - 1) * 0.08);
      }
    }
  }

  // --- animacja proceduralna ----------------------------------------------------
  pose(dt, t, ctx) {
    const st = this.state, rag = this.rag.on;
    const lerpK = 1 - Math.exp(-dt * 12);

    // warstwa reakcji (ciało odchyla się, kuli, skręca)
    let R = null, amp = 0;
    if (rag) this.reaction = null;
    if (this.reaction) {
      const r = this.reaction;
      r.t += dt;
      const k = r.t / r.dur;
      if (k >= 1) this.reaction = null;
      else { R = REACTIONS[r.type]; amp = r.amp * (k < 0.15 ? k / 0.15 : Math.pow(1 - (k - 0.15) / 0.85, 1.5)); }
    }
    // prędkość w układzie ciała: przechył w stronę lotu, kończyny zostają z tyłu
    const live = !this.remote;
    _lv.subVectors(this.pos, this.lastPos).divideScalar(Math.max(dt, 1e-3)).clampLength(0, 45);
    this.lastPos.copy(this.pos);
    _lv.applyQuaternion(_q2.copy(this.root.quaternion).invert());
    this.lag.subVectors(_lv, this.mv).clampLength(0, 12);
    this.mv.lerp(_lv, 1 - Math.exp(-dt * 7));
    const mv = this.mv, ph = this.phase, A = this.attack;
    let lx = 0, ly = 0, lz = 0, by = 0, sx = 0, sy = 0, sz = 0, toe = 0, look = 0;
    if (live) {
      if (st === 'fly') {
        lx = clamp(mv.z * 0.055, -0.4, 0.75); lz = clamp(-mv.x * 0.055, -0.55, 0.55); ly = clamp(mv.x * 0.03, -0.35, 0.35);
        by = Math.sin(t * 1.7 + ph) * 0.05; toe = 0.6; look = 1;
        sx = Math.sin(t * 1.7 + ph + 0.8) * 0.03 - lx * 0.3;
        if (this.blastW > 0) { sy = 0.5; sx -= 0.05; } else if (this.blastR > 0) { sy = -0.45 * this.blastR / 0.35; sx = -0.15 * this.blastR / 0.35; }
      } else if (st === 'rush') {
        const k = Math.min(1, this.timer * 2.5);
        lx = 1.12 * k; lz = clamp(-mv.x * 0.04, -0.5, 0.5); sx = -0.2 * k; sy = -0.3 * k; toe = 0.8; look = 1;
      } else if (st === 'melee') {
        by = -0.03 + Math.abs(Math.sin(t * 4.2 + ph)) * 0.035; look = 1;
        lz = clamp(-mv.x * 0.1, -0.2, 0.2); lx = 0.08 + clamp(mv.z * 0.06, -0.2, 0.25); sy = 0.22 + Math.sin(t * 2.1 + ph) * 0.05; sx = 0.1;
        if (A) {
          // zamach skręca barki do tyłu, uderzenie wyrzuca je do przodu
          const k = A.t / A.dur, h = this.limbs[A.hand].s;
          const tw = k < 0.8 ? 0.55 * Math.min(1, k * 2) : k < 1 ? 0.55 - 1.2 * Math.pow((k - 0.8) / 0.2, 2) : -0.65 * Math.max(0, 1 - (A.t - A.dur) / 0.26);
          if (A.zone === 'low') { lx = -0.22 * Math.min(1, k * 1.5); sy = -h * tw * 0.6; } else { sy = h * tw; if (k >= 0.8) lx += 0.14; }
          if (A.zone === 'high') sx += k < 0.8 ? -0.2 : 0.3;
        }
      } else if (st === 'charging' || st === 'struggle') { lx = st === 'struggle' ? 0.22 : 0.05; sx = 0.12; look = 1; by = Math.sin(t * 24) * 0.004; }
      else if (st === 'recover') { const k = clamp(this.timer / 1.2, 0, 1); lx = 0.55 * (1 - k); sx = 0.45 * (1 - k); look = k; }
    }
    const se = 1 - Math.exp(-dt * (A && A.t > A.dur * 0.78 ? 30 : 9));
    this.spine.x += (sx - this.spine.x) * se; this.spine.y += (sy - this.spine.y) * se; this.spine.z += (sz - this.spine.z) * se;
    this.toe += (toe - this.toe) * lerpK; this.look += ((R ? 0.2 : look) - this.look) * lerpK;
    const tgt = _e.set(lx + (R ? (R.rx || 0) * amp : 0), ly + (R ? (R.ry || 0) * amp : 0), lz + (R ? (R.rz || 0) * amp : 0));
    _q.setFromEuler(tgt);
    if (rag) {
      this.rag.frames();
      this.root.quaternion.identity();
      this.body.quaternion.copy(this.rag.hipQ);
      this.body.position.copy(this.hipOff).applyQuaternion(this.rag.hipQ).negate();
      this.spine.set(0, 0, 0); this.toe = this.look = 0;
      this.root.updateMatrixWorld(true);
    } else this.body.quaternion.slerp(_q, R ? 0.6 : 1 - Math.exp(-dt * (st === 'recover' ? 3.5 : 8)));
    _v3.set(R ? (R.px || 0) * amp : 0, by + (R ? (R.py || 0) * amp : 0), R ? (R.pz || 0) * amp : 0);
    if (!rag) this.body.position.lerp(_v3, R ? 0.6 : lerpK);
    this.head.rotation.x = R ? (R.rx || 0) * amp * 0.6 : this.head.rotation.x * (1 - lerpK);

    for (const side of ['left', 'right']) {
      const L = this.limbs[side], s = L.s;
      const fist = _v1, foot = _v2;
      let snap = false;
      if (this.remote && this.remote.has) {
        this.body.worldToLocal(fist.copy(this.remote.hands[side]));
        this.body.worldToLocal(foot.copy(this.remote.feet[side]));
        snap = true;
      } else if (rag) {
        const K = this.rag.k;
        this.body.worldToLocal(fist.copy(s > 0 ? K.lH.p : K.rH.p));
        this.body.worldToLocal(foot.copy(s > 0 ? K.lF.p : K.rF.p));
        snap = true;
      } else if (this.powerup > 0) {
        // przemiana: pięści przy biodrach, ciało drży
        fist.set(s * 0.34, -0.02, 0.1); foot.set(s * 0.22, -0.8, 0.02);
      } else if (st === 'recover') {
        const k = clamp(this.timer / 1.2, 0, 1);
        fist.set(s * (0.2 + 0.05 * k), -0.05 + 0.2 * k, 0.32 - 0.16 * k); foot.set(s * 0.13, -0.42 - 0.3 * k, 0.12 - 0.2 * k);
      } else if (st === 'rush') {
        // lot ciosem do przodu: prawa pięść prowadzi, lewa przy biodrze, nogi wyciągnięte
        if (s < 0) fist.set(-0.1, 1.0, 0.18); else fist.set(0.3, 0.06, -0.02);
        foot.set(s * 0.08, s > 0 ? -0.84 : -0.7, -0.06 - (s < 0 ? 0.14 : 0) + Math.sin(t * 9 + s) * 0.03);
      } else if (st === 'charging') {
        fist.set(s * 0.07, 0.4 + Math.sin(t * 20) * 0.01, 0.38); foot.set(s * 0.16, -0.78, 0.0);
      } else if (st === 'struggle') {
        fist.set(s * 0.06, 0.45, 0.6); foot.set(s * 0.2, -0.75, -0.15);
      } else if (st === 'melee') {
        // garda i postawa bokiem: lewa noga z przodu, drobne kroki przy krążeniu
        const step = Math.sin(t * 7 + (s > 0 ? 0 : Math.PI)) * clamp(Math.abs(mv.x) * 0.2, 0, 0.12);
        fist.set(s * 0.15, (s > 0 ? 0.5 : 0.44) + Math.sin(t * 4.2 + s + ph) * 0.025, s > 0 ? 0.36 : 0.24);
        foot.set(s * 0.15 + step * Math.sign(mv.x || 1), -0.78 + Math.max(0, step) * 0.6, s > 0 ? 0.2 : -0.2);
        if (this.guardT > 0) fist.set(-s * 0.04, 0.62, 0.3); // garda: skrzyżowane ręce
        if (R && R.arms) fist.set(s * 0.25, 0.15, 0.15);
        if (R && R.knees) foot.y += R.knees * amp;
        if (A && A.hand === side) {
          const k = A.t / A.dur, kick = A.zone === 'low', lim = kick ? foot : fist, cur = kick ? L.footT : L.fistT;
          const wind = kick ? _v3.set(s * 0.16, -0.2, 0.16) : A.zone === 'high' ? _v3.set(s * 0.25, 0.9, -0.12) : _v3.set(s * 0.46, 0.5, -0.2);
          if (k < 0.8) { lim.lerp(wind, 1 - Math.pow(1 - Math.min(1, k * 1.7), 2)); L.from.copy(cur); }
          else {
            // uderzenie przyspiesza do samego trafienia, chwilę trzyma i wraca
            const tg = this.body.worldToLocal(this.attackPoint(A.zone, ctx, _o));
            if (kick) { tg.clampLength(0, 1.05); tg.y = clamp(tg.y, -0.6, 0.35); } else { tg.clampLength(0, 1.4); tg.y = clamp(tg.y, -0.2, 1.05); }
            if (k < 1) { const e = Math.pow((k - 0.8) / 0.2, 2.2); lim.lerpVectors(L.from, tg, e); if (A.zone === 'left' || A.zone === 'right') lim.x += s * 0.22 * Math.sin(e * Math.PI); }
            else { const b = clamp((A.t - A.dur - 0.07) / 0.2, 0, 1); lim.lerpVectors(tg, _v3.copy(lim), b * b); }
            cur.copy(lim); (kick ? L.footV : L.fistV).set(0, 0, 0);
          }
        }
      } else {
        // zawis i przelot: jedna noga podkurczona, ręce luźno, wszystko zostaje lekko w tyle za ruchem
        const b = Math.sin(t * 1.7 + ph + s * 0.6);
        fist.set(s * 0.29, 0.1 + b * 0.025, 0.14); foot.set(s * 0.11, s > 0 ? -0.79 : -0.6, (s > 0 ? -0.1 : -0.02) + b * 0.03);
        _o.copy(mv).multiplyScalar(-0.022).addScaledVector(this.lag, -0.012).clampLength(0, 0.3);
        fist.add(_o); foot.addScaledVector(_o, 1.3); foot.y = Math.max(foot.y, -0.84);
        if (s < 0 && this.blastW > 0) fist.set(-0.12, 0.56, 0.56 - 0.12 * Math.sin(Math.min(1, this.blastW / 0.5) * Math.PI));
        else if (s < 0 && this.blastR > 0) fist.set(-0.14, 0.56 + this.blastR * 0.3, 0.6 - this.blastR * 0.8);
        else if (s > 0 && this.blastW > 0) fist.set(0.3, 0.2, -0.05);
      }
      if (snap) { L.fistT.copy(fist); L.footT.copy(foot); } else {
        spring(L.fistT, L.fistV, fist, dt, st === 'melee' ? 260 : 130, st === 'melee' ? 24 : 16);
        spring(L.footT, L.footV, foot, dt, st === 'melee' ? 220 : 90, st === 'melee' ? 22 : 13);
      }
      const S = _v3.set(s * 0.24, 0.5, 0);
      const E = solveIK(S, L.fistT, 0.28, 0.27, _n.set(s * 0.6, -1, -0.5), new THREE.Vector3());
      setLimb(L.upper, S, E); L.elbow.position.copy(E); setLimb(L.fore, E, L.fistT); L.fist.position.copy(L.fistT);
      const H = new THREE.Vector3(s * 0.1, -0.02, 0);
      const K = solveIK(H, L.footT, 0.42, 0.42, _n.set(0, 0.2, 1), new THREE.Vector3());
      setLimb(L.thigh, H, K); L.knee.position.copy(K); setLimb(L.shin, K, L.footT); L.boot.position.copy(L.footT);
    }
    // energia zbierana w dłoni przed strzałem
    const pw = this.blastW > 0 ? 1 - this.blastW / 0.5 : 0;
    this.palmMat.opacity = pw; this.palm.visible = pw > 0.01;
    if (pw) { this.palm.position.copy(this.limbs.right.fistT); this.palm.scale.setScalar(0.12 + pw * 0.4); }
    const flying = st === 'fly' || st === 'rush';
    this.auraMat.opacity = Math.min(1, (flying ? 0.35 + (st === 'rush' ? 0.3 : 0) : st === 'melee' ? 0.25 : 0.1) + this.form * 0.15 + this.powerup * 0.6);
    const as = (1 + this.form * 0.25 + this.powerup * (1.2 + Math.sin(t * 25) * 0.15));
    this.aura.scale.set(1.6 * as, 2.4 * as, 1);
    this.auraMat.color.setHex(this.form >= 2 ? 0xff1a6a : this.form === 1 ? 0xff2a3a : 0xff3048);
    if (this.powerup > 0) {
      this.body.position.x += (Math.random() - 0.5) * 0.03 * this.powerup;
      this.head.rotation.x = -0.35 * this.powerup;
    }
    for (const m of this.mats) m.emissive.setRGB(this.flash, this.flash * 0.9, this.flash * 0.8);
    if (this.rig) for (const m of this.rig.mats) m.emissive.setRGB(this.flash * 0.8, this.flash * 0.7, this.flash * 0.6);
 if (this.remote) this.auraMat.opacity = Math.min(1, 0.15 + this.remote.aura * 0.6 + this.form * 0.15);
    this.hpSprite.visible = this.root.visible && st !== 'gone' && st !== 'melee';
    this.root.updateMatrixWorld();
    if (this.rig && this.root.visible) this.applyRig(ctx);
    this.chest(this.chestW);
    if (this.rig) this.rig.bones.Head.getWorldPosition(this.headW).addScaledVector(UP, 0.06);
    else this.headW.set(0, 0.72, 0).applyMatrix4(this.body.matrixWorld);
  }
}
