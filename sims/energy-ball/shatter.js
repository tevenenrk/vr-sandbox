// Rozpad planety. Skorupa jest z góry podzielona na nieregularne płyty (z prawdziwej siatki terenu,
// więc widać na nich kratery, lasy i brzegi mórz). Fazy:
//   1. pęknięcia biegną od miejsca trafienia i obiegają całą planetę, z ziemi biją gejzery ognia,
//   2. płyty odrywają się jedna po drugiej, w szczelinach świeci jądro,
//   3. jądro się zapada i wybucha: płyty odlatują, obracając się i stygnąc, wokół rozchodzi się pierścień,
//   4. odłamki wyhamowują i lewitują — zostaje pole skał, między którymi można swobodnie latać
//      (są twarde, dają się popchnąć i rozbić). Na życzenie gracza zbierają się z powrotem w planetę.
// Ruch wszystkich płyt liczy shader (jedno wywołanie rysowania).
import * as THREE from 'three';
import { scene, rand, clamp, smooth, glowTex } from './core.js';
import { boom } from './fx.js';
import { sfx } from './audio.js';

const NP = 54;                                   // liczba płyt
export const T_CRACK = 3.4, T_LIFT = 3.6, T_IMPLODE = 0.7; // czasy faz (s)
const T_BURST = T_CRACK + T_LIFT + T_IMPLODE;
const LAYERS = [0.955, 0.86, 0.62];              // warstwy boku płyty (ułamek promienia); dalej wierzchołek
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _n = new THREE.Vector3();
const _q = new THREE.Quaternion();

let seeds = [], surfR;
const MAXBITS = 420;
let R0, group, mesh, geo, crackMesh, core, coreGlow, ringMesh, ring2, bits;
let sdirs, border, vSrc, nTop, sideEdges, nSideStart, plates = [];
const uniforms = {
  uOff: { value: Array.from({ length: NP }, () => new THREE.Vector3()) },
  uRot: { value: Array.from({ length: NP }, () => new THREE.Vector4(0, 0, 0, 1)) },
  uHeat: { value: 0 },
};
const NOISE = /* glsl */`
  float h3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float vn(vec3 x) { vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(h3(i), h3(i + vec3(1,0,0)), f.x), mix(h3(i + vec3(0,1,0)), h3(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(h3(i + vec3(0,0,1)), h3(i + vec3(1,0,1)), f.x), mix(h3(i + vec3(0,1,1)), h3(i + vec3(1,1,1)), f.x), f.y), f.z); }`;

// do której płyty należy kierunek (z poszarpanymi krawędziami)
const _j = [0, 0, 0];
function jag(x, y, z) {
  const j = 0.05;
  _j[0] = x + j * Math.sin(y * 19 + z * 7) + 0.02 * Math.sin(z * 53);
  _j[1] = y + j * Math.sin(z * 17 + x * 9) + 0.02 * Math.sin(x * 47);
  _j[2] = z + j * Math.sin(x * 23 + y * 5) + 0.02 * Math.sin(y * 61);
}
const score = (s) => (_j[0] * s.d.x + _j[1] * s.d.y + _j[2] * s.d.z) * s.w;
function classify(x, y, z) {
  jag(x, y, z);
  let best = -9, bi = 0;
  for (let k = 0; k < NP; k++) { const v = score(seeds[k]); if (v > best) { best = v; bi = k; } }
  return bi;
}

// podział siatki (raz, przy wczytaniu) — topologia się nie zmienia, przy wybuchu wpisujemy tylko pozycje
export function initShatter(o) {
  R0 = o.R0; group = o.planet; surfR = o.groundR;
  const { dirs, index } = o, nV = dirs.length / 3, nF = index.length / 3;
  seeds = [];
  while (seeds.length < NP) {
    const d = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
    if (seeds.every(s => s.d.dot(d) < 0.955)) seeds.push({ d, w: rand(0.93, 1.05) });
    else if (Math.random() < 0.01) seeds.push({ d, w: 0.97 });
  }
  const vp = new Uint8Array(nV);
  for (let i = 0; i < nV; i++) vp[i] = classify(dirs[i * 3], dirs[i * 3 + 1], dirs[i * 3 + 2]);
  const fp = new Uint8Array(nF), near = new Uint8Array(nV);
  for (let f = 0; f < nF; f++) {
    const a = index[f * 3], b = index[f * 3 + 1], c = index[f * 3 + 2];
    fp[f] = vp[b] === vp[c] ? vp[b] : vp[a];
    if (vp[a] !== vp[b] || vp[b] !== vp[c]) near[a] = near[b] = near[c] = 1;
  }
  // wierzchołki powielone na granicach płyt
  const first = new Int32Array(nV).fill(-1), firstP = new Uint8Array(nV), extra = new Map();
  const src = [], pl = [], idx = new Uint32Array(nF * 3);
  const vert = (v, p) => {
    if (first[v] < 0) { first[v] = src.length; firstP[v] = p; src.push(v); pl.push(p); return first[v]; }
    if (firstP[v] === p) return first[v];
    const key = v * NP + p; let i = extra.get(key);
    if (i === undefined) { i = src.length; extra.set(key, i); src.push(v); pl.push(p); }
    return i;
  };
  const edges = new Map(); sideEdges = [];
  for (let f = 0; f < nF; f++) {
    const p = fp[f];
    for (let e = 0; e < 3; e++) {
      const a = index[f * 3 + e], b = index[f * 3 + (e + 1) % 3];
      idx[f * 3 + e] = vert(a, p);
      if (!near[a] || !near[b]) continue;
      const key = Math.min(a, b) * nV + Math.max(a, b), o2 = edges.get(key);
      if (o2 === undefined) edges.set(key, { p, a, b });
      else if (o2.p !== p) { sideEdges.push([o2.a, o2.b, o2.p], [a, b, p]); }
    }
  }
  nTop = src.length;
  // wygładź ząbkowaną granicę: każdy punkt krawędzi przesuwa się ku swoim sąsiadom na tej krawędzi
  sdirs = dirs.slice();
  const nb = border = new Map();
  for (const [a, b] of sideEdges) { for (const [u, v] of [[a, b], [b, a]]) { let l = nb.get(u); if (!l) nb.set(u, l = new Set()); l.add(v); } }
  for (let it = 0; it < 4; it++) {
    const prev = sdirs.slice();
    for (const [v, l] of nb) {
      _a.set(0, 0, 0);
      for (const u of l) _a.add(_b.set(prev[u * 3], prev[u * 3 + 1], prev[u * 3 + 2]));
      _a.divideScalar(l.size).lerp(_b.set(prev[v * 3], prev[v * 3 + 1], prev[v * 3 + 2]), 0.4).normalize();
      sdirs[v * 3] = _a.x; sdirs[v * 3 + 1] = _a.y; sdirs[v * 3 + 2] = _a.z;
    }
  }
  // boki: pasy warstw + trójkąt do wierzchołka klina
  const L = LAYERS.length, tris = [...idx];
  nSideStart = nTop;
  let n = nTop;
  for (const [, , p] of sideEdges) {
    // po 2 wierzchołki na warstwę (0 = powierzchnia) i 1 na czubek
    for (let k = 0; k <= L; k++) { pl.push(p, p); }
    pl.push(p);
    for (let k = 0; k < L; k++) { const t = n + k * 2; tris.push(t + 1, t, t + 2, t + 1, t + 2, t + 3); }
    const t = n + L * 2; tris.push(t + 1, t, n + (L + 1) * 2);
    n += (L + 1) * 2 + 1;
  }
  vSrc = Int32Array.from(src);
  geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  geo.setAttribute('aGlow', new THREE.BufferAttribute(new Float32Array(n), 1));
  geo.setAttribute('aPlate', new THREE.BufferAttribute(Float32Array.from(pl), 1));
  geo.setIndex(new THREE.BufferAttribute(Uint32Array.from(tris), 1));

  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = `uniform vec3 uOff[${NP}]; uniform vec4 uRot[${NP}]; attribute float aPlate; attribute float aGlow; varying float vGlow; varying vec3 vP;
      vec3 qrot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }\n` + sh.vertexShader
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n int pid = int(aPlate + 0.5); objectNormal = qrot(uRot[pid], objectNormal);')
      .replace('#include <begin_vertex>', 'vec3 transformed = qrot(uRot[pid], position) + uOff[pid]; vGlow = aGlow; vP = position;');
    sh.fragmentShader = 'uniform float uHeat; varying float vGlow; varying vec3 vP;\n' + NOISE + '\n' + sh.fragmentShader
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        { float g = clamp(vGlow * 1.2 + (vn(vP * 0.09) * 0.6 + vn(vP * 0.3) * 0.4 - 0.55) * 0.9 * smoothstep(0.0, 0.2, vGlow), 0.0, 1.0) * uHeat;
          totalEmissiveRadiance += vec3(1.0, 0.2, 0.03) * g * 0.9 + vec3(0.8, 0.5, 0.16) * pow(g, 4.0); }`);
  };
  mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false; mesh.visible = false;
  group.add(mesh);

  // świecące szczeliny: wstęga wzdłuż każdej granicy
  const half = sideEdges.length / 2, cg = new THREE.BufferGeometry(), ci = [];
  cg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(half * 12), 3));
  cg.setAttribute('aD', new THREE.BufferAttribute(new Float32Array(half * 8), 2)); // odległość od trafienia, strona wstęgi
  for (let i = 0; i < half; i++) { const t = i * 4; ci.push(t, t + 1, t + 2, t + 2, t + 1, t + 3); }
  cg.setIndex(ci);
  crackMesh = new THREE.Mesh(cg, new THREE.ShaderMaterial({
    uniforms: { uFront: { value: 0 }, uT: { value: 0 }, uK: { value: 1 } }, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`attribute vec2 aD; varying vec2 vD; varying vec3 vP;
      void main() { vD = aD; vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`uniform float uFront; uniform float uT; uniform float uK; varying vec2 vD; varying vec3 vP;
      ${NOISE}
      void main() {
        float age = (uFront - vD.x) / 60.0;
        if (age < 0.0) discard;
        float w = clamp(age * 0.8, 0.12, 1.0);                   // szczelina otwiera się z czasem
        float e = 1.0 - smoothstep(w * 0.25, w, abs(vD.y));
        float n = 0.6 + 0.6 * vn(vP * 0.25 + vec3(0.0, uT * 1.5, 0.0));
        float tip = exp(-age * 6.0);
        vec3 c = mix(vec3(1.0, 0.25, 0.03), vec3(1.0, 0.85, 0.5), e * e * n + tip);
        gl_FragColor = vec4(c, e * n * uK * (0.85 + tip));
      }`,
  }));
  crackMesh.frustumCulled = false; crackMesh.visible = false; crackMesh.renderOrder = 1;
  group.add(crackMesh);

  // jądro: kula płynnej skały
  core = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uHot: { value: 0 }, uA: { value: 1 } }, transparent: true,
    vertexShader: 'varying vec3 vP; varying vec3 vN; varying vec3 vV; void main() { vP = position; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }',
    fragmentShader: `uniform float uT; uniform float uHot; uniform float uA; varying vec3 vP; varying vec3 vN; varying vec3 vV;\n${NOISE}
      void main() {
        float n = vn(vP * 7.0 + vec3(0.0, uT * 0.5, 0.0)) * 0.65 + vn(vP * 19.0 - vec3(uT * 0.8)) * 0.35;
        float f = abs(dot(normalize(vN), normalize(vV)));
        vec3 c = mix(vec3(0.45, 0.05, 0.01), vec3(1.0, 0.42, 0.06), smoothstep(0.3, 0.6, n));
        c = mix(c, vec3(1.0, 0.86, 0.5), smoothstep(0.62, 0.85, n + uHot * 0.5));
        gl_FragColor = vec4(c * (0.75 + uHot * 0.5), uA * mix(1.0, smoothstep(0.0, 0.7, f), step(uA, 0.99)));
      }`,
  }));
  core.visible = false;
  coreGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xff7a28, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, fog: false }));
  coreGlow.visible = false;
  const ringMat = () => new THREE.ShaderMaterial({
    uniforms: { uA: { value: 0 }, uC: { value: new THREE.Color(1, 0.7, 0.4) } }, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    vertexShader: 'varying float vR; void main() { vR = length(position.xy); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform float uA; uniform vec3 uC; varying float vR; void main() { float k = (vR - 0.7) / 0.3; float a = pow(k, 3.0) * smoothstep(1.0, 0.94, k); gl_FragColor = vec4(uC + pow(k, 8.0) * 0.5, a * uA); }',
  });
  ringMesh = new THREE.Mesh(new THREE.RingGeometry(0.7, 1, 128, 6), ringMat());
  ring2 = new THREE.Mesh(ringMesh.geometry, ringMat());
  for (const r of [ringMesh, ring2]) { r.visible = false; r.frustumCulled = false; }
  // drobne odłamki
  bits = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), MAXBITS);
  bits.frustumCulled = false; bits.visible = false;
  scene.add(core, coreGlow, ringMesh, ring2, bits);

  plates = seeds.map((s, i) => ({ i, d: s.d, c: new THREE.Vector3(), n: 0, off: new THREE.Vector3(), q: new THREE.Quaternion(), ax: new THREE.Vector3(), v: new THREE.Vector3(), pivot: new THREE.Vector3(), rot: 0 }));
  for (let i = 0; i < nTop; i++) { const p = plates[pl[i]], v = src[i]; p.c.x += dirs[v * 3]; p.c.y += dirs[v * 3 + 1]; p.c.z += dirs[v * 3 + 2]; p.n++; }
  for (const p of plates) if (p.n) p.c.normalize(); else p.c.copy(p.d);
  // kula otaczająca klin (do szybkich testów zderzeń)
  for (const p of plates) { p.mid = p.c.clone().multiplyScalar(R0 * 0.74); p.R = R0 * 0.4; }
  for (let i = 0; i < nTop; i++) { const p = plates[pl[i]], v = src[i] * 3; p.R = Math.max(p.R, _a.set(dirs[v], dirs[v + 1], dirs[v + 2]).multiplyScalar(R0 * 1.06).distanceTo(p.mid)); }
}

// ---------------------------------------------------------------------------
const S = { on: false, t: 0, burst: false, lifted: false, filled: false, hit: new THREE.Vector3(), up: new THREE.Vector3(), geyser: 0, pops: 0, bits: [], data: null };
export const shatterState = S;

// hitLocal — miejsce trafienia (układ planety, kierunek), playerLocal — kierunek do gracza
export function startShatter(hitLocal, playerLocal) {
  S.on = true; S.t = 0; S.burst = S.lifted = S.filled = S.imploded = S.gather = false; S.bt = 0; S.geyser = 0; S.pops = 0;
  S.hit.copy(hitLocal).normalize(); S.up.copy(playerLocal).normalize();
  uniforms.uHeat.value = 1;
  for (const p of plates) {
    const ang = Math.acos(clamp(p.c.dot(S.hit), -1, 1));
    p.delay = ang / Math.PI * T_LIFT * 0.55 + rand(0, 0.35);
    // płyty przy graczu nie lecą mu w twarz: rozsuwają się na boki i zapadają
    p.nearK = smooth(0.72, 0.97, p.c.dot(S.up));
    p.side = new THREE.Vector3().copy(p.c).addScaledVector(S.up, -p.c.dot(S.up));
    if (p.side.lengthSq() < 0.002) p.side.set(1, 0, 0).addScaledVector(S.up, -S.up.x);
    p.side.normalize();
    p.ax.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
    p.lift = rand(7, 24); p.turn = rand(0.05, 0.22); p.rot = 0; p.spin = rand(0.08, 0.4);
    p.hp = 5; p.dead = false; p.push = 0; p.ph = rand(0, 6.28);
    p.off.set(0, 0, 0); p.q.identity(); p.o = new THREE.Vector3();
    p.pivot.copy(p.c).multiplyScalar(R0 * 0.88);
  }
  sfx.transform(3);
}
// pozycje płyt i szczelin z aktualnego terenu (już po kraterze od trafienia)
function fill(D) {
  const { colors, normals } = D, dirs = sdirs, radii = D.radii.slice();
  // wysokości na granicach wygładzone tak samo jak położenie (inaczej na stokach robią się zęby)
  for (let it = 0; it < 4; it++) {
    const next = [];
    for (const [v, l] of border) { let s = 0; for (const u of l) s += radii[u]; next.push(v, s / l.size * 0.6 + radii[v] * 0.4); }
    for (let i = 0; i < next.length; i += 2) radii[next[i]] = next[i + 1];
  }
  const P = geo.attributes.position.array, N = geo.attributes.normal.array, C = geo.attributes.color.array, Gl = geo.attributes.aGlow.array;
  for (let i = 0; i < nTop; i++) {
    const v = vSrc[i] * 3, r = radii[vSrc[i]];
    P[i * 3] = dirs[v] * r; P[i * 3 + 1] = dirs[v + 1] * r; P[i * 3 + 2] = dirs[v + 2] * r;
    N[i * 3] = normals[v]; N[i * 3 + 1] = normals[v + 1]; N[i * 3 + 2] = normals[v + 2];
    C[i * 3] = colors[v]; C[i * 3 + 1] = colors[v + 1]; C[i * 3 + 2] = colors[v + 2];
    Gl[i] = 0;
  }
  const L = LAYERS.length, CP = crackMesh.geometry.attributes.position.array, CD = crackMesh.geometry.attributes.aD.array;
  const COL = [[0.42, 0.33, 0.24], [0.34, 0.25, 0.18], [0.2, 0.12, 0.09], [0.12, 0.05, 0.03]], GLOW = [0, 0.02, 0.24, 0.62];
  let n = nSideStart, e = 0;
  const jit = (v, k) => 1 + 0.03 * Math.sin(v * 12.9898 + k * 4.1);
  for (const [a, b, p] of sideEdges) {
    const pc = plates[p].c;
    _a.set(dirs[a * 3], dirs[a * 3 + 1], dirs[a * 3 + 2]); _b.set(dirs[b * 3], dirs[b * 3 + 1], dirs[b * 3 + 2]);
    const ra = radii[a], rb = radii[b];
    _n.subVectors(_b, _a).cross(_c.addVectors(_a, _b)).normalize(); // na zewnątrz płyty
    const put = (i, d, r, k, v, shrink) => {
      const f = r * jit(v, k), x = d.x + (pc.x - d.x) * shrink, y = d.y + (pc.y - d.y) * shrink, z = d.z + (pc.z - d.z) * shrink;
      P[i * 3] = x * f; P[i * 3 + 1] = y * f; P[i * 3 + 2] = z * f;
      N[i * 3] = _n.x; N[i * 3 + 1] = _n.y; N[i * 3 + 2] = _n.z;
      const c = COL[Math.min(k, 3)], s = 0.85 + 0.3 * Math.abs(Math.sin(v * 7.7 + k));
      C[i * 3] = c[0] * s; C[i * 3 + 1] = c[1] * s; C[i * 3 + 2] = c[2] * s; Gl[i] = GLOW[Math.min(k, 3)];
    };
    P[n * 3] = _a.x * ra; P[n * 3 + 1] = _a.y * ra; P[n * 3 + 2] = _a.z * ra;
    for (let k = 0; k <= L; k++) {
      const f = k ? LAYERS[k - 1] : 1, sh = k < 2 ? 0 : k === 2 ? 0.12 : 0.4;
      put(n + k * 2, _a, k ? R0 * f : ra / jit(a, 0), k, a, sh); put(n + k * 2 + 1, _b, k ? R0 * f : rb / jit(b, 0), k, b, sh);
    }
    put(n + (L + 1) * 2, pc, R0 * 0.36, 3, p, 0); Gl[n + (L + 1) * 2] = 1;
    n += (L + 1) * 2 + 1;
    if (e % 2 === 0) {
      const i = e / 2, w = 1.3 + 0.9 * Math.abs(Math.sin(a * 3.3));
      const sea = R0 - 0.8;
      for (let k = 0; k < 4; k++) {
        const d = k < 2 ? _a : _b, r = Math.max(k < 2 ? ra : rb, sea) + 0.5, s = k % 2 ? 1 : -1;
        CP[i * 12 + k * 3] = d.x * r + _n.x * s * w; CP[i * 12 + k * 3 + 1] = d.y * r + _n.y * s * w; CP[i * 12 + k * 3 + 2] = d.z * r + _n.z * s * w;
        CD[i * 8 + k * 2] = Math.acos(clamp(d.dot(S.hit), -1, 1)) * R0; CD[i * 8 + k * 2 + 1] = s;
      }
    }
    e++;
  }
  for (const k of ['position', 'normal', 'color', 'aGlow']) geo.attributes[k].needsUpdate = true;
  for (const k of ['position', 'aD']) crackMesh.geometry.attributes[k].needsUpdate = true;
}
function setPlates() {
  for (const p of plates) {
    _q.setFromAxisAngle(p.ax, p.rot); p.q.copy(_q);
    // obrót wokół środka płyty, nie planety
    _a.copy(p.pivot).applyQuaternion(_q);
    p.off.copy(p.pivot).sub(_a).add(p.o);
    if (p.dead) p.off.set(0, 1e6, 0);              // rozbita — poza zasięgiem kamery
    uniforms.uOff.value[p.i].copy(p.off); uniforms.uRot.value[p.i].set(_q.x, _q.y, _q.z, _q.w);
  }
}
const front = () => S.t * (Math.PI * R0) / (T_CRACK * 0.92);
function randOnFront(out, spread) {
  // punkt na pękniętym już obszarze, najchętniej po stronie gracza
  for (let i = 0; i < 12; i++) {
    out.copy(S.up).add(_b.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(spread)).normalize();
    if (Math.acos(clamp(out.dot(S.hit), -1, 1)) * R0 < front()) return true;
  }
  return false;
}
// hooks: data() → tablice terenu, onLift() → schowaj zwykłą powierzchnię, onBurst(), head = pozycja gracza w świecie
export function updateShatter(dt, hooks) {
  if (!S.on) return;
  S.t += dt;
  const t = S.t, center = group.position;
  if (!S.filled) { S.filled = true; fill(hooks.data()); crackMesh.visible = true; crackMesh.material.uniforms.uK.value = 1; }
  const cu = crackMesh.material.uniforms;
  cu.uFront.value = front(); cu.uT.value = t;
  core.material.uniforms.uT.value = t;

  // gejzery ognia ze szczelin (nie tuż przy graczu, żeby błysk nie zasłaniał widoku)
  if (t > 0.5 && t < T_BURST - 0.5) {
    S.geyser -= dt;
    if (S.geyser <= 0) {
      S.geyser = rand(0.18, 0.42);
      if (randOnFront(_a, 0.55)) {
        const p = group.localToWorld(_a.multiplyScalar(R0 + 1).clone());
        if (p.distanceTo(hooks.head) > 45) {
          boom(p, rand(2.5, 5.5), { light: false, color: 0xff6a20, hot: 0xffe0a0, spark: 0xffb060, dome: false, flash: 0.5, smoke: false, ringGrow: 1.5, flatRing: false });
          sfx.explode(p, 1.6);
        }
      }
    }
  }
  if (t >= T_CRACK && !S.lifted) {
    S.lifted = true;
    mesh.visible = true;
    core.visible = coreGlow.visible = true;
    core.material.uniforms.uA.value = 1;
    hooks.onLift();
    sfx.explode(center, 6);
  }
  if (S.lifted && !S.burst) {
    const lt = t - T_CRACK, im = clamp((lt - T_LIFT) / T_IMPLODE, 0, 1);
    for (const p of plates) {
      const k = smooth(0, T_LIFT * 0.62, lt - p.delay), e = k * k * (1 - 0.35 * im);
      p.o.copy(p.c).multiplyScalar(e * p.lift * (1 - p.nearK * 1.5)).addScaledVector(p.side, e * p.nearK * p.lift * 1.3);
      p.rot = e * p.turn * (1 - 0.6 * p.nearK);
    }
    setPlates();
    cu.uK.value = Math.max(0, 1 - lt / 1.5);
    const breathe = 1 + Math.sin(t * 9) * 0.012;
    core.position.copy(center); core.scale.setScalar(R0 * (0.8 - 0.42 * im * im) * breathe);
    core.material.uniforms.uHot.value = 0.15 + 0.35 * clamp(lt / T_LIFT, 0, 1) + im * 0.8;
    coreGlow.position.copy(center); coreGlow.scale.setScalar(R0 * (2.3 - im * 1.1)); coreGlow.material.opacity = 0.35 * clamp(lt, 0, 1);
    if (im > 0 && !S.imploded) { S.imploded = true; sfx.tone({ type: 'sine', f0: 36, f1: 190, gain: 0.6, dur: T_IMPLODE }); }
    if (lt >= T_LIFT + T_IMPLODE) doBurst(hooks);
  }
  if (S.gather) gatherUp(dt); else if (S.burst) afterBurst(dt, hooks);
}
function doBurst(hooks) {
  S.burst = true; S.bt = 0;
  crackMesh.visible = false;
  hooks.onBurst();
  const center = group.position;
  for (const s of [3, 8, 8]) sfx.explode(center, s);
  for (const p of plates) {
    const sp = rand(16, 44) * (1 - 0.35 * p.nearK);
    // z dala od gracza: im bliżej osi gracza, tym bardziej w bok i w dół
    p.v.copy(p.c).multiplyScalar(sp * (1 - 1.15 * p.nearK)).addScaledVector(p.side, sp * p.nearK * 1.25);
    p.spin = rand(0.06, 0.34) * (Math.random() < 0.5 ? -1 : 1);
  }
  // drobnica: rój skał, w większości w płaszczyźnie pierścienia
  S.bits.length = 0;
  const up = _c.copy(S.up).applyQuaternion(group.quaternion).clone();
  for (let i = 0; i < 200; i++) {
    const d = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
    const u = d.dot(up);
    if (u > 0.55) d.addScaledVector(up, -u * 1.4).normalize();
    const s = Math.pow(Math.random(), 3) * 8 + 0.8;
    S.bits.push({ p: center.clone().addScaledVector(d, R0 * rand(0.3, 0.8)), v: d.clone().multiplyScalar(rand(12, 62)), s, ax: new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize(), w: rand(0.4, 2.5), r: rand(0, 6), hot: rand(0.4, 1) });
  }
  bits.visible = true;
  for (const [r, tilt] of [[ringMesh, 0.18], [ring2, 0.9]]) {
    r.visible = true; r.position.copy(center); r.scale.setScalar(R0 * 0.5);
    r.lookAt(_a.copy(center).add(_b.set(rand(-tilt, tilt), 1, rand(-tilt, tilt)).normalize()));
  }
}
const _m = new THREE.Matrix4(), _s = new THREE.Vector3(), _col = new THREE.Color();
function afterBurst(dt, hooks) {
  S.bt += dt;
  const bt = S.bt, center = group.position;
  // hamowanie: po kilkunastu sekundach zostaje lewitujące pole odłamków
  const drag = Math.pow(0.85, dt), slow = Math.pow(0.9, dt);
  for (const p of plates) {
    p.o.addScaledVector(p.v, dt); p.v.multiplyScalar(drag);
    p.o.addScaledVector(p.c, Math.cos(bt * 0.35 + p.ph) * 0.45 * dt * Math.min(1, bt / 8)); // powolne unoszenie się
    p.rot += p.spin * dt;
    if (Math.abs(p.spin) > 0.025) p.spin *= slow;
  }
  setPlates();
  uniforms.uHeat.value = Math.max(0.12, 1.15 - bt * 0.085); // płyty stygną
  // jądro: rozszerza się tylko do wnętrza dawnej planety i gaśnie
  const ce = 1 - Math.pow(1 - clamp(bt / 0.9, 0, 1), 3);
  core.scale.setScalar(R0 * (0.38 + ce * 0.42 + bt * 0.012));
  core.material.uniforms.uHot.value = Math.max(0, 1.3 - bt * 0.5);
  core.material.uniforms.uA.value = Math.max(0, 0.95 - bt / 4.2);
  core.visible = bt < 4;
  coreGlow.material.opacity = Math.max(0, 0.6 - bt / 7); coreGlow.scale.setScalar(R0 * (1.6 + ce * 0.9)); coreGlow.visible = bt < 4.2;
  ringMesh.scale.setScalar(R0 * 0.5 + bt * 330); ringMesh.material.uniforms.uA.value = Math.max(0, 1 - bt / 6);
  ring2.scale.setScalar(R0 * 0.4 + bt * 190); ring2.material.uniforms.uA.value = Math.max(0, 0.6 - bt / 6);
  for (let i = 0; i < S.bits.length; i++) {
    const b = S.bits[i];
    b.p.addScaledVector(b.v, dt); b.v.multiplyScalar(drag); b.r += b.w * dt; if (b.w > 0.15) b.w *= slow; b.hot = Math.max(0, b.hot - dt * 0.12);
    bits.setMatrixAt(i, _m.compose(b.p, _q.setFromAxisAngle(b.ax, b.r), _s.setScalar(b.s)));
    bits.setColorAt(i, _col.setRGB(0.3 + b.hot * 3, 0.24 + b.hot * 0.9, 0.2 + b.hot * 0.15));
  }
  bits.count = S.bits.length;
  bits.instanceMatrix.needsUpdate = true; bits.instanceColor.needsUpdate = true;
  ringMesh.visible = ring2.visible = bt < 6;
  // wtórne wybuchy na odlatujących płytach
  S.pops -= dt;
  if (S.pops <= 0 && bt < 7) {
    S.pops = rand(0.25, 0.6) * (1 + bt * 0.2);
    const p = plates[Math.floor(Math.random() * plates.length)];
    const w = group.localToWorld(_a.copy(p.pivot).applyQuaternion(p.q).add(p.off).clone());
    if (w.distanceTo(hooks.head) > 80) { boom(w, rand(5, 11), { light: false, color: 0xff6a20, hot: 0xffe8c0, spark: 0xffb060, smoke: false, flash: 0.5 }); sfx.explode(w, 2.5); }
  }
}
// ---------------------------------------------------------------------------
// Pole odłamków: zderzenia i rozbijanie
// ---------------------------------------------------------------------------
const _l = new THREE.Vector3(), _g = new THREE.Vector3(), _w = new THREE.Vector3(), _iq = new THREE.Quaternion();
// głębokość punktu w klinie (m, ujemna = na zewnątrz); l = punkt w układzie nieruszonej płyty
function plateDepth(p, l) {
  const r = l.length();
  if (r < 1) return -R0 * 0.36;
  const k = r / R0;
  // tak samo zwężają się warstwy boku w fill()
  const sh = k > 0.955 ? 0 : k > 0.86 ? (0.955 - k) / 0.095 * 0.12 : k > 0.62 ? 0.12 + (0.86 - k) / 0.24 * 0.28 : 0.4 + (0.62 - k) / 0.26 * 0.6;
  if (sh >= 0.97) return r - R0 * 0.38;
  const f = 1 / (1 - sh);
  let x = p.c.x + (l.x / r - p.c.x) * f, y = p.c.y + (l.y / r - p.c.y) * f, z = p.c.z + (l.z / r - p.c.z) * f;
  const n = Math.hypot(x, y, z) || 1; x /= n; y /= n; z /= n;
  jag(x, y, z);
  const me = seeds[p.i], v = score(me);
  let side = 1e9;
  for (let j = 0; j < NP; j++) {
    if (j === p.i) continue;
    const s = seeds[j], d = (v - score(s)) / Math.max(0.2, s.d.distanceTo(me.d));
    if (d < side) side = d;
  }
  return Math.min(side * r * (1 - sh), surfR(_g.set(x, y, z)) - r, r - R0 * 0.36);
}
const hit = { plate: null, bit: null, depth: 0 };
// odłamek w punkcie świata (z marginesem); out = kierunek "na zewnątrz"
export function shardAt(world, margin, out) {
  if (!S.burst || S.gather) return null;
  for (const b of S.bits) {
    const d = b.s * 0.85 + margin - _w.subVectors(world, b.p).length();
    if (b.s < 1.2 || d < 0) continue;
    if (out) out.copy(_w).normalize();
    hit.plate = null; hit.bit = b; hit.depth = d;
    return hit;
  }
  for (const p of plates) {
    if (p.dead) continue;
    // świat → układ planety → układ płyty przed obrotem
    _w.copy(world).sub(group.position).applyQuaternion(_iq.copy(group.quaternion).invert());
    _l.copy(_w).sub(p.off).applyQuaternion(_iq.copy(p.q).invert());
    if (_l.distanceTo(p.mid) > p.R + margin) continue;
    const d = plateDepth(p, _l) + margin;
    if (d < 0) continue;
    if (out) {
      const e = 0.6, x = _l.x, y = _l.y, z = _l.z, d0 = d - margin;
      const gx = plateDepth(p, _l.set(x + e, y, z)) - d0, gy = plateDepth(p, _l.set(x, y + e, z)) - d0, gz = plateDepth(p, _l.set(x, y, z + e)) - d0;
      out.set(-gx, -gy, -gz);
      if (out.lengthSq() < 1e-8) out.copy(p.c);
      out.normalize().applyQuaternion(p.q).applyQuaternion(group.quaternion);
    }
    hit.plate = p; hit.bit = null; hit.depth = d;
    return hit;
  }
  return null;
}
const plateCenter = (p, out) => out.copy(p.mid).applyQuaternion(p.q).add(p.off).applyQuaternion(group.quaternion).add(group.position);
function addBit(b) {
  if (S.bits.length < MAXBITS) { S.bits.push(b); return; }
  // najmniejszy z kilku losowych ustępuje miejsca
  let m = Math.floor(rand(0, MAXBITS));
  for (let k = 0; k < 6; k++) { const j = Math.floor(rand(0, MAXBITS)); if (S.bits[j].s < S.bits[m].s) m = j; }
  S.bits[m] = b;
}
function crumble(at, R, n, size, push) {
  for (let i = 0; i < n; i++) {
    _a.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
    addBit({ p: at.clone().addScaledVector(_a, R * rand(0.1, 0.8)), v: _a.clone().multiplyScalar(rand(3, 13)).addScaledVector(push, rand(0.4, 1.2)), s: size * rand(0.4, 1.3),
      ax: new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize(), w: rand(0.3, 2), r: rand(0, 6), hot: rand(0.3, 1) });
  }
}
// wybuch o sile `power` (promień krateru w m / 5): popycha, rozkręca i rozbija odłamki. Zwraca liczbę rozbitych płyt
export function blastShards(world, power) {
  if (!S.burst || S.gather) return 0;
  const reach = power * 5;
  let broken = 0;
  for (const p of plates) {
    if (p.dead) continue;
    const c = plateCenter(p, new THREE.Vector3()), d = Math.max(0, c.distanceTo(world) - p.R * 0.75);
    if (d > reach) continue;
    const k = 1 - 0.7 * d / reach, dir = c.clone().sub(world).normalize();
    p.hp -= power * k;
    if (p.hp <= 0) {
      p.dead = true; broken++;
      crumble(c, p.R * 0.75, 26, 6.5, dir.clone().multiplyScalar(6 + power));
      boom(c, clamp(5 + power, 5, 12), { light: false, color: 0xff6a20, hot: 0xffe0b0, spark: 0xffb060, smoke: false, flash: 0.4 });
      sfx.explode(c, 4);
      continue;
    }
    p.v.addScaledVector(dir.applyQuaternion(_iq.copy(group.quaternion).invert()), power * 2.2 * k);
    p.spin += Math.sign(p.spin || 1) * power * 0.03 * k;
  }
  for (let i = S.bits.length - 1; i >= 0; i--) {
    const b = S.bits[i], d = b.p.distanceTo(world) - b.s;
    if (d > reach) continue;
    const k = 1 - 0.8 * Math.max(0, d) / reach;
    _b.subVectors(b.p, world).normalize();
    if (b.s > 1.6 && b.s < power * 6 * k) {
      // skała pęka na mniejsze
      const s = b.s, at = b.p.clone(), v = _b.clone().multiplyScalar(5 + power * 2);
      S.bits.splice(i, 1);
      crumble(at, s, 4, s * 0.45, v);
      continue;
    }
    b.v.addScaledVector(_b, (6 + power * 4) * k / Math.max(1, b.s * 0.3)); b.w += rand(0.5, 2) * k; b.hot = Math.max(b.hot, 0.5 * k);
  }
  return broken;
}
export const shardsLeft = () => { let n = 0; for (const p of plates) if (!p.dead) n++; return n; };
export const NPLATES = NP;
// odłamki wracają na miejsce i składają się w planetę
export const T_GATHER = 3;
export function startGather() {
  S.gather = true; S.gt = 0;
  for (const p of plates) { if (p.dead) { p.dead = false; p.o.copy(p.c).multiplyScalar(rand(200, 400)); } p.rot = ((p.rot + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI; }
  coreGlow.visible = core.visible = false;
  sfx.tone({ type: 'sine', f0: 60, f1: 260, gain: 0.5, dur: T_GATHER });
}
function gatherUp(dt) {
  S.gt += dt;
  const k = Math.exp(-dt * (1.5 + S.gt * 1.6));
  for (const p of plates) { p.o.multiplyScalar(k); p.rot *= k; }
  setPlates();
  for (let i = 0; i < S.bits.length; i++) {
    const b = S.bits[i];
    b.p.sub(group.position).multiplyScalar(Math.pow(0.35, dt)).add(group.position); b.s *= Math.pow(0.3, dt);
    bits.setMatrixAt(i, _m.compose(b.p, _q.setFromAxisAngle(b.ax, b.r), _s.setScalar(b.s)));
  }
  bits.instanceMatrix.needsUpdate = true;
}
export function endShatter() {
  S.on = S.burst = S.lifted = S.gather = false;
  for (const o of [mesh, crackMesh, core, coreGlow, ringMesh, ring2, bits]) o.visible = false;
}
