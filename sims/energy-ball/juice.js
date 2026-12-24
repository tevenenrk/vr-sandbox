// "Mięso" gry: liczby obrażeń, kurz spod nóg w niskim locie, pierścień turbo, płynne zwolnienie czasu, jakość efektów.
import * as THREE from 'three';
import { scene, state, camera, renderer, makeCanvasTex, clamp, rand } from './core.js';

const _c = new THREE.Vector3(), _v = new THREE.Vector3();
// --- napisy przy trafieniu ---
const pops = [];
for (let i = 0; i < 10; i++) {
  const c = makeCanvasTex(256, 80);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: c.tex, transparent: true, depthWrite: false, depthTest: false, fog: false }));
  s.renderOrder = 25; s.visible = false; scene.add(s);
  pops.push({ s, c, t: 9, v: new THREE.Vector3(), num: 0, size: 1, key: null });
}
function paint(p, text, color) {
  const g = p.c.ctx;
  g.clearRect(0, 0, 256, 80);
  g.font = `italic 900 ${text.length > 9 ? 36 : 54}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 9; g.strokeStyle = 'rgba(10,8,20,0.85)'; g.strokeText(text, 128, 42);
  g.fillStyle = color; g.fillText(text, 128, 42);
  p.c.tex.needsUpdate = true;
}
export function popup(text, pos, color = '#ffffff', size = 1) {
  const p = pops.reduce((a, b) => (b.t > a.t ? b : a));
  p.t = 0; p.size = size; p.key = null; p.s.visible = true;
  p.s.position.copy(pos); p.v.set(rand(-0.4, 0.4), 1.5, rand(-0.4, 0.4));
  paint(p, text, color);
  return p;
}
// obrażenia: kolejne trafienia tego samego celu w krótkim czasie sumują się w jedną liczbę
export function popDamage(key, dmg, pos) {
  let p = pops.find(q => q.key === key && q.t < 0.22);
  if (p) { p.num += dmg; p.t = 0.05; p.s.position.copy(pos); } else { p = popup('', pos); p.key = key; p.num = dmg; }
  const n = Math.round(p.num);
  p.size = clamp(0.7 + n / 45, 0.7, 1.7);
  paint(p, String(n), n >= 30 ? '#ff7a2a' : n >= 12 ? '#ffd84a' : '#ffffff');
}
// --- kurz: jedna chmura punktów ---
const ND = 220, D = [];
const dp = new Float32Array(ND * 3), ds = new Float32Array(ND * 2), dc = new Float32Array(ND * 3);
const dg = new THREE.BufferGeometry();
dg.setAttribute('position', new THREE.BufferAttribute(dp, 3)); dg.setAttribute('aS', new THREE.BufferAttribute(ds, 2)); dg.setAttribute('aC', new THREE.BufferAttribute(dc, 3));
const dustMat = new THREE.ShaderMaterial({
  uniforms: { uH: { value: 800 } }, transparent: true, depthWrite: false,
  vertexShader: `attribute vec2 aS; attribute vec3 aC; varying float vA; varying vec3 vC; uniform float uH;
    void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); float z = max(0.1, -mv.z); vC = aC;
      vA = aS.y * smoothstep(0.7, 3.0, z); // tuż przed oczami znika
      gl_PointSize = min(420.0, aS.x * uH * projectionMatrix[1][1] / z); gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `varying float vA; varying vec3 vC;
    void main() { vec2 q = gl_PointCoord - 0.5; float d = length(q) * 2.0; float a = smoothstep(1.0, 0.1, d) * vA; if (a < 0.01) discard; gl_FragColor = vec4(vC, a); }`,
});
const dustPts = new THREE.Points(dg, dustMat); dustPts.frustumCulled = false; dustPts.renderOrder = 1; scene.add(dustPts);
for (let i = 0; i < ND; i++) D.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), t: 9, life: 1, s: 1, g: 1, a: 0 });
let di = 0;
export function dust(p, v, size, life = 1.4, col = [0.72, 0.52, 0.36], a = 0.45) {
  const k = di = (di + 1) % ND, d = D[k];
  d.p.copy(p); d.v.copy(v); d.t = 0; d.life = life; d.s = size; d.a = a;
  dc[k * 3] = col[0]; dc[k * 3 + 1] = col[1]; dc[k * 3 + 2] = col[2]; dg.attributes.aC.needsUpdate = true;
}
export function dustBurst(p, n, speed, size, col) {
  n = Math.round(n * state.q);
  for (let i = 0; i < n; i++) { const a = rand(0, 6.28); dust(p, _v.set(Math.cos(a) * speed * rand(0.4, 1), rand(0.4, 1.4), Math.sin(a) * speed * rand(0.4, 1)), size * rand(0.6, 1.2), rand(0.8, 1.7), col); }
}
export function rotateJuice(rot, q) { for (const d of D) if (d.t < d.life) { rot(d.p); d.v.applyQuaternion(q); } for (const p of pops) if (p.s.visible) rot(p.s.position); for (const r of rings) if (r.m.visible) { rot(r.m.position); r.m.quaternion.premultiply(q); } }
// --- pierścień powietrza (turbo, unik) ---
const rings = [];
for (let i = 0; i < 4; i++) {
  const m = new THREE.Mesh(new THREE.TorusGeometry(1, 0.035, 6, 48), new THREE.MeshBasicMaterial({ color: 0xdff2ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  m.visible = false; scene.add(m); rings.push({ m, t: 9, s: 1 });
}
export function airRing(p, dir, s = 4) {
  const r = rings.reduce((a, b) => (b.t > a.t ? b : a));
  r.t = 0; r.s = s; r.m.visible = true; r.m.position.copy(p); r.m.quaternion.setFromUnitVectors(_v.set(0, 0, 1), _c.copy(dir).normalize());
}
export function updateJuice(dt) {
  camera.getWorldPosition(_c);
  for (const p of pops) {
    if (!p.s.visible) continue;
    p.t += dt;
    if (p.t > 0.95) { p.s.visible = false; p.t = 9; continue; }
    p.s.position.addScaledVector(p.v, dt); p.v.multiplyScalar(Math.pow(0.15, dt));
    // rozmiar kątowy prawie stały — czytelne z daleka, małe z bliska
    const d = p.s.position.distanceTo(_c), punch = p.t < 0.12 ? 1 + (0.12 - p.t) * 5 : 1, w = Math.max(0.16, Math.pow(d, 0.85) * 0.13) * p.size * punch;
    p.s.scale.set(w, w * 0.3125, 1);
    p.s.material.opacity = clamp((0.95 - p.t) / 0.3, 0, 1);
  }
  dustMat.uniforms.uH.value = (renderer.xr.isPresenting ? 1700 : renderer.domElement.height) * 0.5;
  for (let i = 0; i < ND; i++) {
    const d = D[i];
    if (d.t < d.life) {
      d.t += dt; d.p.addScaledVector(d.v, dt); d.v.multiplyScalar(Math.pow(0.18, dt));
      const k = d.t / d.life;
      dp[i * 3] = d.p.x; dp[i * 3 + 1] = d.p.y; dp[i * 3 + 2] = d.p.z;
      ds[i * 2] = d.s * (0.6 + 1.6 * Math.sqrt(k)); ds[i * 2 + 1] = d.a * Math.min(1, k * 8) * Math.max(0, 1 - k);
    } else ds[i * 2 + 1] = 0;
  }
  dg.attributes.position.needsUpdate = true; dg.attributes.aS.needsUpdate = true;
  for (const r of rings) {
    if (!r.m.visible) continue;
    r.t += dt; const k = r.t / 0.55;
    if (k >= 1) { r.m.visible = false; r.t = 9; continue; }
    r.m.scale.setScalar(r.s * (0.35 + 1.5 * (1 - Math.pow(1 - k, 3)))); r.m.material.opacity = 0.55 * (1 - k);
  }
}
// --- jakość: gdy gogle nie wyrabiają, najpierw ubywa dymu, iskier i drobnych skał ---
const Q = { t: 0, n: 0, good: 0 };
export function tuneQuality(realDt) {
  if (!renderer.xr.isPresenting) { Q.t = Q.n = 0; return; }
  Q.t += realDt; Q.n++;
  if (Q.n < 60) return;
  const s = renderer.xr.getSession(), want = 1 / ((s && s.frameRate) || 72), avg = Q.t / Q.n;
  Q.t = Q.n = 0;
  if (avg > want * 1.12) { state.q = Math.max(0.35, state.q - 0.15); Q.good = 0; }
  else if (++Q.good > 10) { state.q = Math.min(1, state.q + 0.08); Q.good = 0; }
}
