// Tryb „Mała planeta”: kula z terenem i oceanem, miasteczka, drzewa, ludzie twojej wielkości,
// statki na orbicie. Wszystko da się zniszczyć — a w pełni naładowana wielka kula rozsadza planetę.
// Planeta obraca się pod graczem (gracz zawsze „na górze”), dzięki temu cała mechanika z osią Y działa bez zmian.
import * as THREE from 'three';
import { mergeVertices, mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as city from './city.js';
import { initShatter, startShatter, updateShatter, endShatter, shatterState, T_CRACK, T_GATHER, shardAt, blastShards, shardsLeft, startGather, NPLATES } from './shatter.js';
import { scene, rand, clamp, smooth, glowTex } from './core.js';
import { boom } from './fx.js';
import { sfx } from './audio.js';

export const R0 = 160;                       // promień planety
const SEA = R0 - 0.8;                        // poziom oceanu
export const CENTER = new THREE.Vector3(0, -R0, 0);
export const ARENA_RADIUS = 1e6;
export const MAX_Y = 70;                     // maksymalna wysokość lotu nad planetą
export const FOG_DENSITY = 0;

const Y = new THREE.Vector3(0, 1, 0);
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _q = new THREE.Quaternion(), _qi = new THREE.Quaternion(), _m = new THREE.Matrix4(), _s = new THREE.Vector3();

export const planet = new THREE.Group();     // wszystko, co jest na planecie i obraca się z nią
planet.position.copy(CENTER);
export const env = new THREE.Group();        // kosmos (nie obraca się)
env.visible = false;
planet.visible = false;
scene.add(env, planet);
export const stats = { buildings: 0, buildings0: 1, people: 0, people0: 1, ships: 0, destroyed: 0 };
let alive = true;

// ---------------------------------------------------------------------------
// Teren: szum 3D na kierunku + kratery
// ---------------------------------------------------------------------------
function hash(x, y, z) { const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return h - Math.floor(h); }
function vnoise(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  let xf = x - xi, yf = y - yi, zf = z - zi;
  xf = xf * xf * (3 - 2 * xf); yf = yf * yf * (3 - 2 * yf); zf = zf * zf * (3 - 2 * zf);
  const l = (a, b, t) => a + (b - a) * t;
  return l(l(l(hash(xi, yi, zi), hash(xi + 1, yi, zi), xf), l(hash(xi, yi + 1, zi), hash(xi + 1, yi + 1, zi), xf), yf),
    l(l(hash(xi, yi, zi + 1), hash(xi + 1, yi, zi + 1), xf), l(hash(xi, yi + 1, zi + 1), hash(xi + 1, yi + 1, zi + 1), xf), yf), zf);
}
function fbm(x, y, z) { let a = 0.5, f = 1, s = 0; for (let i = 0; i < 4; i++) { s += a * vnoise(x * f, y * f, z * f); f *= 2.03; a *= 0.5; } return s; }
function baseH(d) {
  const n = fbm(d.x * 2.2 + 5.1, d.y * 2.2 + 1.3, d.z * 2.2 - 3.7);
  let h = (n - 0.47) * 24;
  if (h > 2) h += (fbm(d.x * 6 + 11, d.y * 6, d.z * 6) - 0.45) * 14 * smooth(2, 8, h);
  return h;
}
const craters = [];
function craterSum(d) {
  let s = 0;
  for (const c of craters) {
    const dot = d.x * c.c.x + d.y * c.c.y + d.z * c.c.z;
    if (dot < c.cosExt) continue;
    const k = Math.acos(Math.min(1, dot)) * R0 / c.R;
    if (k < 1) s -= c.D * (1 - k * k);
    s += c.D * 0.4 * Math.exp(-Math.pow((k - 1) / 0.24, 2));
  }
  return s;
}
function radiusLocal(d) { return Math.max(R0 * 0.35, R0 + baseH(d) + craterSum(d)); }
// kierunek w układzie planety dla punktu w świecie
function localDir(p, out) {
  out.subVectors(p, planet.position);
  _qi.copy(planet.quaternion).invert();
  return out.applyQuaternion(_qi).normalize();
}

// --- siatka planety ---
let geo, dirs, base, radii, colors, colors0, mark;
const surfMat = new THREE.MeshLambertMaterial({ vertexColors: true });
// fala w gruncie (uW: kierunek + promień czoła, uWA: wysokość) i żar świeżych kraterów (uH, uHk)
const NW = 3, NH = 4;
const surfU = {
  uW: { value: Array.from({ length: NW }, () => new THREE.Vector4(0, 1, 0, 0)) }, uWA: { value: new Float32Array(NW) },
  uH: { value: Array.from({ length: NH }, () => new THREE.Vector4(0, 1, 0, 1)) }, uHk: { value: new Float32Array(NH) },
};
surfMat.onBeforeCompile = (sh) => {
  Object.assign(sh.uniforms, surfU);
  sh.vertexShader = `uniform vec4 uW[${NW}]; uniform float uWA[${NW}]; varying vec3 vDir;\n` + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
    vDir = normalize(position);
    for (int i = 0; i < ${NW}; i++) if (uWA[i] > 0.0) {
      float x = (acos(clamp(dot(vDir, uW[i].xyz), -1.0, 1.0)) * ${R0.toFixed(1)} - uW[i].w) / 5.0;
      transformed += vDir * uWA[i] * exp(-x * x);
    }`);
  sh.fragmentShader = `uniform vec4 uH[${NH}]; uniform float uHk[${NH}]; varying vec3 vDir;\n` + sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
    for (int i = 0; i < ${NH}; i++) if (uHk[i] > 0.0) {
      float a = acos(clamp(dot(normalize(vDir), uH[i].xyz), -1.0, 1.0)) * ${R0.toFixed(1)} / uH[i].w;
      float g = smoothstep(0.75, 0.0, a + (vColor.g - 0.15) * 0.8) * uHk[i];
      totalEmissiveRadiance += vec3(1.0, 0.25, 0.04) * g + vec3(0.7, 0.6, 0.3) * g * g * g;
    }`);
};
const heats = Array.from({ length: NH }, () => 0);
let heatI = 0;
const surface = new THREE.Mesh(undefined, surfMat);
planet.add(surface);
const C_SAND = new THREE.Color(0xd9c48c), C_GRASS = new THREE.Color(0x5d9a3c), C_GRASS2 = new THREE.Color(0x3f7a30),
  C_ROCK = new THREE.Color(0x8a7866), C_SNOW = new THREE.Color(0xf4f6f8), C_SEABED = new THREE.Color(0x5f7d6e),
  C_SCORCH = new THREE.Color(0x2e221a), C_GLASS = new THREE.Color(0x16110e);
function buildSurface() {
  let g = new THREE.IcosahedronGeometry(1, 56);
  g.deleteAttribute('uv'); g.deleteAttribute('normal');
  g = mergeVertices(g, 1e-5);
  const pos = g.attributes.position;
  dirs = new Float32Array(pos.count * 3);
  base = new Float32Array(pos.count);
  radii = new Float32Array(pos.count);
  colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    _v1.fromBufferAttribute(pos, i).normalize();
    dirs[i * 3] = _v1.x; dirs[i * 3 + 1] = _v1.y; dirs[i * 3 + 2] = _v1.z;
    const h = baseH(_v1);
    base[i] = h;
    radii[i] = R0 + h;
    pos.setXYZ(i, _v1.x * radii[i], _v1.y * radii[i], _v1.z * radii[i]);
    if (h < -0.8) c.copy(C_SEABED);
    else if (h < 0.5) c.copy(C_SAND);
    else if (h < 6) c.copy(C_GRASS).lerp(C_GRASS2, vnoise(_v1.x * 20, _v1.y * 20, _v1.z * 20));
    else if (h < 11) c.copy(C_ROCK);
    else c.copy(C_SNOW);
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.computeVertexNormals();
  geo = g;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), R0 * 1.4);
  surface.geometry = g;
  colors0 = colors.slice();
  mark = new Uint8Array(pos.count);
}
// nowa planeta: ten sam ląd bez kraterów
function resetSurface() {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) { const r = radii[i] = R0 + base[i]; pos.setXYZ(i, dirs[i * 3] * r, dirs[i * 3 + 1] * r, dirs[i * 3 + 2] * r); }
  colors.set(colors0);
  geo.computeVertexNormals();
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), R0 * 1.4);
  pos.needsUpdate = geo.attributes.color.needsUpdate = true;
}
// normalne tylko dla ruszonych wierzchołków (całość trwałaby zbyt długo w goglach)
function localNormals() {
  const P = geo.attributes.position.array, N = geo.attributes.normal.array, I = geo.index.array;
  for (let i = 0; i < mark.length; i++) if (mark[i]) N[i * 3] = N[i * 3 + 1] = N[i * 3 + 2] = 0;
  for (let f = 0; f < I.length; f += 3) {
    const a = I[f], b = I[f + 1], c = I[f + 2];
    if (!(mark[a] | mark[b] | mark[c])) continue;
    const A = a * 3, B = b * 3, C = c * 3;
    const ux = P[B] - P[A], uy = P[B + 1] - P[A + 1], uz = P[B + 2] - P[A + 2], vx = P[C] - P[A], vy = P[C + 1] - P[A + 1], vz = P[C + 2] - P[A + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (mark[a]) { N[A] += nx; N[A + 1] += ny; N[A + 2] += nz; }
    if (mark[b]) { N[B] += nx; N[B + 1] += ny; N[B + 2] += nz; }
    if (mark[c]) { N[C] += nx; N[C + 1] += ny; N[C + 2] += nz; }
  }
  for (let i = 0; i < mark.length; i++) if (mark[i]) {
    const k = i * 3, l = Math.hypot(N[k], N[k + 1], N[k + 2]) || 1;
    N[k] /= l; N[k + 1] /= l; N[k + 2] /= l; mark[i] = 0;
  }
  geo.attributes.normal.needsUpdate = true;
}

const ocean = new THREE.Mesh(new THREE.SphereGeometry(SEA, 72, 48), new THREE.MeshPhongMaterial({ color: 0x2a6fb8, transparent: true, opacity: 0.86, shininess: 90, specular: 0x88aaff }));
planet.add(ocean);
// atmosfera: świeci tym mocniej, im bliżej powierzchni przechodzi promień wzroku (liczone z geometrii,
// więc wygląda dobrze także od środka)
const atmo = new THREE.Mesh(new THREE.SphereGeometry(R0 * 1.75, 48, 32), new THREE.ShaderMaterial({
  uniforms: { uColor: { value: new THREE.Color(0x4a90ff) }, uK: { value: 1 } },
  vertexShader: /* glsl */`varying vec3 vP; varying vec3 vC;
    void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vP = mv.xyz; vC = (modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz; gl_Position = projectionMatrix * mv; }`,
  fragmentShader: /* glsl */`uniform vec3 uColor; uniform float uK; varying vec3 vP; varying vec3 vC;
    void main() {
      vec3 d = normalize(vP);
      float b = dot(d, vC) > 0.0 ? length(cross(d, vC)) : length(vC);
      float g = exp(-max(0.0, b - ${R0.toFixed(1)}) / 13.0);
      gl_FragColor = vec4(mix(uColor, vec3(0.75, 0.88, 1.0), g * g * 0.35), g * 0.75 * uK);
    }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.BackSide,
}));
planet.add(atmo);

// ---------------------------------------------------------------------------
// Kosmos: gwiazdy, słońce, światło
// ---------------------------------------------------------------------------
{
  const n = 2500, p = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    _v1.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize().multiplyScalar(2600);
    p[i * 3] = _v1.x; p[i * 3 + 1] = _v1.y; p[i * 3 + 2] = _v1.z;
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  env.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 1.8, sizeAttenuation: false, fog: false })));
  const sunDir = new THREE.Vector3(0.6, 0.55, -0.6).normalize();
  const sun = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xfff2d0, fog: false, depthWrite: false }));
  sun.position.copy(sunDir).multiplyScalar(2400); sun.scale.setScalar(420);
  env.add(sun);
  const dl = new THREE.DirectionalLight(0xfff4e0, 2.6); dl.position.copy(sunDir).multiplyScalar(100);
  env.add(dl, dl.target);
  env.add(new THREE.HemisphereLight(0xa8c4ff, 0x3a3630, 1.25));
  env.add(new THREE.AmbientLight(0x6a6c78, 0.9));
}

// ---------------------------------------------------------------------------
// Miasteczka, drzewa, ludzie (instancje — lekkie dla gogli)
// ---------------------------------------------------------------------------
function placeOn(d, yaw, sx, sy, sz, out, lift = 0) {
  const r = radiusLocal(d) + lift;
  _q.setFromUnitVectors(Y, d);
  _qi.setFromAxisAngle(Y, yaw);
  _q.multiply(_qi);
  return out.compose(_v1.copy(d).multiplyScalar(r), _q, _s.set(sx, sy, sz));
}
const MAXT = 260, MAXP = 170;
const trunkGeo = new THREE.CylinderGeometry(0.18, 0.25, 1.4, 6).translate(0, 0.7, 0);
const crownGeo = new THREE.ConeGeometry(1.3, 3.6, 7).translate(0, 3.0, 0);
const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshLambertMaterial({ color: 0x6b4a2e }), MAXT);
const crowns = new THREE.InstancedMesh(crownGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), MAXT);
// człowiek: jedna geometria z oznaczonymi kończynami — chód, bieg i machanie liczy shader,
// więc cały tłum to nadal jedno wywołanie rysowania
const personGeo = (() => {
  const part = (g, limb, col, cloth) => {
    g.deleteAttribute('uv');
    const n = g.attributes.position.count, c = new THREE.Color(col), C = new Float32Array(n * 3), L = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { C[i * 3] = c.r; C[i * 3 + 1] = c.g; C[i * 3 + 2] = c.b; L[i * 2] = limb; L[i * 2 + 1] = cloth; }
    g.setAttribute('color', new THREE.BufferAttribute(C, 3)); g.setAttribute('aLimb', new THREE.BufferAttribute(L, 2));
    return g.index ? g.toNonIndexed() : g;
  };
  const SKIN = 0xd9a578, HAIR = 0x3a2618, PANTS = 0x39414f, SHOE = 0x22242a;
  const tube = (r0, r1, len, x, top) => new THREE.CylinderGeometry(r0, r1, len, 7, 4).translate(x, top - len / 2, 0);
  const list = [
    part(new THREE.CylinderGeometry(0.19, 0.15, 0.5, 9, 1).scale(1, 1, 0.62).translate(0, 1.13, 0), 0, 0xffffff, 1),
    part(new THREE.SphereGeometry(0.19, 9, 5, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.35, 0.62).translate(0, 1.38, 0), 0, 0xffffff, 1),
    part(new THREE.CylinderGeometry(0.155, 0.16, 0.16, 9).scale(1, 1, 0.68).translate(0, 0.86, 0), 0, PANTS, 0),
    part(new THREE.CylinderGeometry(0.05, 0.06, 0.12, 7).translate(0, 1.47, 0), 0, SKIN, 0),
    part(new THREE.SphereGeometry(0.115, 10, 8).scale(0.92, 1.12, 1).translate(0, 1.61, 0), 0, SKIN, 0),
    part(new THREE.SphereGeometry(0.125, 10, 5, 0, Math.PI * 2, 0, Math.PI * 0.52).rotateX(0.35).translate(0, 1.63, 0.012), 0, HAIR, 0),
  ];
  for (const s of [-1, 1]) {
    const arm = s < 0 ? 1 : 2, leg = s < 0 ? 3 : 4;
    list.push(part(tube(0.058, 0.042, 0.56, s * 0.235, 1.38), arm, 0xffffff, 1),
      part(new THREE.SphereGeometry(0.05, 6, 5).translate(s * 0.235, 0.8, 0), arm, SKIN, 0),
      part(tube(0.085, 0.055, 0.8, s * 0.092, 0.88), leg, PANTS, 0),
      part(new THREE.BoxGeometry(0.1, 0.08, 0.25).translate(s * 0.092, 0.04, -0.05), leg, SHOE, 0));
  }
  return mergeGeometries(list);
})();
// aAnim: faza kroku, rozmach, ręce w górze (0–1), bezwładne machanie (0–1)
const personAnim = new THREE.InstancedBufferAttribute(new Float32Array(MAXP * 4), 4).setUsage(THREE.DynamicDrawUsage);
personGeo.setAttribute('aAnim', personAnim);
const personMat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
personMat.onBeforeCompile = (sh) => {
  sh.vertexShader = `attribute vec2 aLimb; attribute vec4 aAnim;
    vec3 rx(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c); }
    vec3 rz(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x * c - p.y * s, p.x * s + p.y * c, p.z); }
    // kąt w biodrze/barku, zgięcie kolana/łokcia, odchylenie w bok
    vec3 limbAngles() {
      float l = aLimb.x, ph = aAnim.x, am = aAnim.y;
      bool leg = l > 2.5; float side = (l < 1.5 || (l > 2.5 && l < 3.5)) ? -1.0 : 1.0;
      float w = ph + (side > 0.0 ? 3.14159 : 0.0) + (leg ? 0.0 : 3.14159);
      float up = leg ? 0.0 : aAnim.z, fl = aAnim.w;
      float a = sin(w) * am * (leg ? 0.62 : 0.55) + (leg ? 0.06 * am : 0.0);
      float b = leg ? -am * 1.15 * max(0.0, cos(w)) * step(0.02, am) : 0.12 + am * 0.75;
      float o = leg ? 0.0 : side * 0.07;
      a = mix(a, 2.75 + sin(ph * 1.3 + side) * 0.3, up); b = mix(b, 0.35 + 0.3 * sin(ph * 1.7 + side * 2.0), up); o = mix(o, -side * 0.25, up);
      a += fl * sin(ph * 1.6 + l * 2.1) * 1.3; b = mix(b, leg ? -0.7 : 0.8, fl); o += fl * side * (0.6 + 0.4 * sin(ph + l));
      return vec3(a, b, o);
    }
    vec3 limb(vec3 p, bool isN) {
      if (aLimb.x < 0.5) return p;
      vec3 k = limbAngles(); bool leg = aLimb.x > 2.5;
      float side = (aLimb.x < 1.5 || (leg && aLimb.x < 3.5)) ? -1.0 : 1.0;
      vec3 top = vec3(side * (leg ? 0.092 : 0.235), leg ? 0.88 : 1.36, 0.0), mid = vec3(top.x, leg ? 0.47 : 1.08, 0.0);
      float low = smoothstep(mid.y + 0.07, mid.y - 0.07, position.y);
      if (isN) return rz(rx(rx(p, k.y * low), k.x), k.z);
      p = rx(p - mid, k.y * low) + mid - top;
      return rz(rx(p, k.x), k.z) + top;
    }\n` + sh.vertexShader
    .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n objectNormal = limb(objectNormal, true);')
    .replace('#include <begin_vertex>', 'vec3 transformed = limb(position, false);')
    .replace('#include <color_vertex>', 'vColor = mix(color, instanceColor, aLimb.y);');
};
const people = new THREE.InstancedMesh(personGeo, personMat, MAXP);
for (const m of [trunks, crowns, people]) { m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); planet.add(m); }
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

const items = { trees: [], people: [] };
const fallingTrees = [];
const towns = [];
function randLandDir(minH = 0.5, maxH = 5, near = null, spread = 0) {
  for (let i = 0; i < 200; i++) {
    if (near) { _v2.copy(near).add(_v3.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(spread)).normalize(); }
    else _v2.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
    const h = baseH(_v2);
    if (h > minH && h < maxH) return _v2.clone();
  }
  return null;
}
function populate() {
  for (const k in items) items[k].length = 0;
  towns.length = 0;
  for (let i = 0; i < 9; i++) { const d = randLandDir(0.8, 4); if (d) towns.push(d); }
  city.clearCity();
  fallingTrees.length = 0;
  towns.forEach((town, ti) => {
    // pierwsze miasto ma w środku plac — tu startuje gracz
    const place = (spread, w, add) => {
      for (let tries = 0; tries < 14; tries++) {
        const d = randLandDir(0.4, 7, town, spread);
        if (!d || !city.freeSpot(d, w) || (ti === 0 && Math.acos(Math.min(1, d.dot(town))) * R0 < 24 + w * 0.5)) continue;
        return add(d);
      }
      return null;
    };
    const grid = rand(0, 1.57);                                  // ulice w jednym kierunku
    const yaw = () => grid + Math.floor(rand(0, 4)) * Math.PI / 2 + rand(-0.08, 0.08);
    const nT = 3 + Math.floor(rand(0, 3));
    for (let k = 0; k < nT; k++) place(ti ? 0.17 : 0.24, 14, (d) => city.addTower(d, yaw(), k < 2));
    const nH = 10 + Math.floor(rand(0, 5));
    for (let k = 0; k < nH; k++) place(0.26, 10, (d) => city.addHouse(d, yaw()));
  });
  city.finishCity();
  let tr = 0;
  for (let k = 0; k < MAXT; k++) {
    const d = randLandDir(0.6, 9);
    if (!d || !city.freeSpot(d, 3) || towns[0].dot(d) > 0.9975) continue;
    const s = rand(0.8, 1.6);
    items.trees.push({ d, yaw: rand(0, 6.28), s, alive: true, i: tr });
    crowns.setColorAt(tr, new THREE.Color().setHSL(rand(0.27, 0.36), rand(0.4, 0.6), rand(0.22, 0.34)));
    tr++;
  }
  trunks.count = crowns.count = tr;
  const clothes = [0xc0392b, 0x2e86de, 0xf1c40f, 0x27ae60, 0x8e44ad, 0xe67e22, 0xecf0f1, 0x34495e];
  for (let k = 0; k < MAXP; k++) {
    const town = towns[k % towns.length];
    const d = randLandDir(0.3, 7, town, 0.1) || randLandDir();
    const h = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)); h.addScaledVector(d, -h.dot(d)).normalize();
    items.people.push({ d, h, ht: h.clone(), v: 0, up: 0, amp: 0, idle: rand(-8, 3), check: rand(0, 0.4), i: k, state: 'walk', speed: rand(0.9, 1.6), panic: 0, phase: rand(0, 6), pos: new THREE.Vector3(), vel: new THREE.Vector3(), spin: new THREE.Vector3(), t: 0, home: town });
    people.setColorAt(k, new THREE.Color(clothes[k % clothes.length]));
  }
  people.count = MAXP;
  for (const m of [crowns, people]) if (m.instanceColor) m.instanceColor.needsUpdate = true;
  refreshStatic();
  stats.buildings = stats.buildings0 = city.buildings.length;
  stats.people0 = MAXP;
}
function setTree(t) {
  placeOn(t.d, t.yaw, t.s, t.s, t.s, _m, -0.2);
  if (t.th) { _m.decompose(_v1, _q, _s); _q.premultiply(_qi.setFromAxisAngle(t.ax, t.th)); _m.compose(_v1, _q, _s); }
  trunks.setMatrixAt(t.i, _m); crowns.setMatrixAt(t.i, _m);
}
function refreshStatic() {
  for (const t of items.trees) {
    if (t.alive) setTree(t); else { trunks.setMatrixAt(t.i, ZERO); crowns.setMatrixAt(t.i, ZERO); }
  }
  trunks.instanceMatrix.needsUpdate = crowns.instanceMatrix.needsUpdate = true;
}
// drzewo kładzie się od podmuchu
function fellTree(t, c, power) {
  if (t.ax) return;
  _v1.subVectors(t.d, c); _v1.addScaledVector(t.d, -_v1.dot(t.d)).normalize();
  t.ax = new THREE.Vector3().crossVectors(t.d, _v1).normalize(); t.th = 0.001; t.om = 0.6 + power * 2.2;
  fallingTrees.push(t);
}
function updateTrees(dt) {
  if (!fallingTrees.length) return;
  for (let i = fallingTrees.length - 1; i >= 0; i--) {
    const t = fallingTrees[i];
    t.om += 3 * Math.sin(t.th + 0.1) * dt; t.th = Math.min(1.45, t.th + t.om * dt);
    if (t.alive) setTree(t);
    if (t.th >= 1.45 || !t.alive) fallingTrees.splice(i, 1);
  }
  trunks.instanceMatrix.needsUpdate = crowns.instanceMatrix.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Odłamki skał (w układzie planety, grawitacja do środka) i głazy unoszone aurą
// ---------------------------------------------------------------------------
export const debrisGeo = new THREE.DodecahedronGeometry(1, 0);
export const debrisMat = new THREE.MeshLambertMaterial({ color: 0x8a6a4e, flatShading: true });
const addDebris = (local, vel, s, hot = false, life = 14) => city.addRock(local, vel, s, hot, life);
export function spawnDebris(pos, R, normal) {
  const local = planet.worldToLocal(pos.clone());
  const up = local.clone().normalize();
  const n = Math.min(48, Math.round(8 + R * 2.2));
  for (let i = 0; i < n; i++) {
    const v = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).addScaledVector(up, 1.6).normalize().multiplyScalar(rand(4, 12) * Math.sqrt(R / 3));
    addDebris(local.clone().addScaledVector(up, 0.5), v, rand(0.15, 0.6) * Math.min(4, 0.6 + R * 0.12), i % 3 === 0);
  }
  void normal;
}

// głazy podnoszone przez aurę przy ziemi
const lev = [];
let auraCraterT = 0, auraR = 0;
// głazy rzucone po puszczeniu aury: [ciało, czas]
const thrownRocks = [];
export function rockHit(c, R) {
  planet.worldToLocal(_sp.copy(c));
  for (let i = thrownRocks.length - 1; i >= 0; i--) {
    const [b] = thrownRocks[i];
    if (b.dead || b.rest || (thrownRocks[i][1] -= 1 / 72) < 0) { thrownRocks.splice(i, 1); continue; }
    if (b.p.distanceTo(_sp) < R + b.s.x) { thrownRocks.splice(i, 1); return { s: b.s.x, v: b.v.clone().applyQuaternion(planet.quaternion) }; }
  }
  return null;
}
export function auraTick(head, dt, level, active, target = null) {
  lastHead.copy(head);
  if (!alive) return;
  const g = heightAt(head.x, head.z);
  const near = active && head.y - g < 14 && g > -1e8;
  if (near) {
    // krater pod stopami rośnie od samej poświaty
    auraCraterT -= dt;
    auraR = Math.min(28, auraR + dt * (2 + level * 4));
    if (auraCraterT <= 0) {
      auraCraterT = 0.45;
      const p = _v3.set(head.x, g, head.z);
      crater(p, Math.max(4, auraR), 0.12, false);
      if (lev.length < 40) {
        for (let k = 0; k < 3; k++) {
          const a = rand(0, 6.28), r = rand(3, 10);
          const w = _v1.set(head.x + Math.cos(a) * r, 0, head.z + Math.sin(a) * r);
          w.y = heightAt(w.x, w.z);
          if (w.y < -1e8) continue;
          const local = planet.worldToLocal(w.clone());
          const m = new THREE.Mesh(debrisGeo, debrisMat);
          const s = rand(0.25, 1.1);
          m.scale.setScalar(s);
          m.position.copy(local);
          planet.add(m);
          lev.push({ m, s, a, r, h: 0, top: rand(2, 9), sp: rand(0.6, 1.4) });
        }
      }
    }
  } else auraR = Math.max(0, auraR - dt * 6);
  // unoszenie (w kierunku "w górę" od środka planety) i wolne krążenie
  for (let i = lev.length - 1; i >= 0; i--) {
    const L = lev[i];
    if (active) {
      L.h = Math.min(L.top, L.h + dt * L.sp * (0.6 + level));
      _v1.copy(L.m.position).normalize();
      const r0 = radiusLocal(_v1);
      L.m.position.setLength(r0 + L.s * 0.5 + L.h);
      L.m.rotation.x += dt * L.sp; L.m.rotation.y += dt * L.sp * 1.3;
    } else {
      // aura zgasła → głazy lecą w wojownika, na którego patrzysz, albo po prostu spadają
      const v = new THREE.Vector3();
      if (target && L.h > 0.5) {
        planet.worldToLocal(_v1.copy(target)).sub(L.m.position);
        const d = _v1.length();
        v.copy(_v1).multiplyScalar(32 / (d || 1)).addScaledVector(_v2.copy(L.m.position).normalize(), d * 0.2);
      }
      const b = addDebris(L.m.position.clone(), v, L.s, false, 7);
      if (b && v.x) thrownRocks.push([b, 3]);
      planet.remove(L.m);
      lev.splice(i, 1);
    }
  }
}

// ---------------------------------------------------------------------------
// Kratery i niszczenie
// ---------------------------------------------------------------------------
function crater(pointWorld, Rm, depthK = 0.5, scorch = true) {
  if (!alive) return;
  const c = localDir(pointWorld, new THREE.Vector3());
  // najpierw podmuch (budynki dostają od wysokości wybuchu), potem dziura w ziemi
  city.blastCity(c, Math.max(radiusLocal(c), _v1.subVectors(pointWorld, planet.position).length()), Rm * (scorch ? 1 : 0.8), !scorch);
  if (scorch && Rm > 6) { surfU.uH.value[heatI].set(c.x, c.y, c.z, Rm); heats[heatI] = Math.min(1.3, 0.55 + Rm / 45); heatI = (heatI + 1) % NH; }
  const D = Rm * depthK;
  const ext = Math.min(Math.PI, Rm * 1.6 / R0);
  craters.push({ c, R: Rm, D, cosExt: Math.cos(ext) });
  if (craters.length > 500) { let m = 0; for (let i = 1; i < craters.length; i++) if (craters[i].R * craters[i].D < craters[m].R * craters[m].D) m = i; craters.splice(m, 1); }
  const pos = geo.attributes.position, col = geo.attributes.color;
  const cosExt = Math.cos(ext);
  const cc = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const dx = dirs[i * 3], dy = dirs[i * 3 + 1], dz = dirs[i * 3 + 2];
    const dot = dx * c.x + dy * c.y + dz * c.z;
    if (dot < cosExt) continue;
    const k = Math.acos(Math.min(1, dot)) * R0 / Rm;
    let delta = 0;
    if (k < 1) delta -= D * (1 - k * k);
    delta += D * 0.4 * Math.exp(-Math.pow((k - 1) / 0.24, 2));
    radii[i] = Math.max(R0 * 0.35, radii[i] + delta);
    pos.setXYZ(i, dx * radii[i], dy * radii[i], dz * radii[i]);
    mark[i] = 1;
    if (scorch && k < 1.15) {
      cc.setRGB(col.getX(i), col.getY(i), col.getZ(i)).lerp(k < 0.45 ? C_GLASS : C_SCORCH, (1 - k / 1.15) * 0.85);
      col.setXYZ(i, cc.r, cc.g, cc.b);
    } else if (!scorch && k < 1) {
      cc.setRGB(col.getX(i), col.getY(i), col.getZ(i)).lerp(C_ROCK, 0.15);
      col.setXYZ(i, cc.r, cc.g, cc.b);
    }
  }
  pos.needsUpdate = true; col.needsUpdate = true;
  localNormals();
  city.groundChanged(c, Rm);
  destroyNear(c, Rm * 1.15);
}
// drzewa i ludzie w promieniu wybuchu (kierunek c w układzie planety)
function throwPerson(pr, c) {
  pr.state = 'fly'; pr.t = 0;
  pr.pos.copy(pr.d).multiplyScalar(radiusLocal(pr.d) + 0.3);
  _v1.subVectors(pr.d, c).normalize();
  pr.vel.copy(_v1).multiplyScalar(rand(6, 14)).addScaledVector(pr.d, rand(8, 16));
  pr.spin.set(rand(-5, 5), rand(-3, 3), rand(-5, 5));
}
function scare(pr, c) {
  pr.panic = rand(5, 9); pr.idle = -rand(4, 10); pr.wave = Math.random() < 0.45;
  // uciekaj od wybuchu (kierunek styczny do powierzchni)
  _v1.subVectors(pr.d, c);
  pr.ht.copy(_v1).addScaledVector(pr.d, -_v1.dot(pr.d));
  if (pr.ht.lengthSq() < 1e-8) pr.ht.copy(pr.h);
  pr.ht.normalize();
}
function destroyNear(c, Rm) {
  const cosA = Math.cos(Rm / R0), cosFlee = Math.cos((Rm + 45) / R0);
  for (const b of items.trees) {
    if (!b.alive || b.d.dot(c) < cosA) continue;
    b.alive = false;
    const p = b.d.clone().multiplyScalar(radiusLocal(b.d) + 2);
    for (let k = 0; k < 2; k++) {
      const v = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).addScaledVector(b.d, 1.5).normalize().multiplyScalar(rand(5, 14));
      city.addRubble(p, v, k ? new THREE.Vector3(1.6, 1.4, 1.6).multiplyScalar(b.s) : new THREE.Vector3(0.4, 3 * b.s, 0.4), k ? 0x2f5a26 : 0x5a3c24, { life: 25 });
    }
  }
  refreshStatic();
  for (const pr of items.people) {
    if (pr.state !== 'walk') continue;
    const dot = pr.d.dot(c);
    if (dot >= cosA) throwPerson(pr, c); else if (dot >= cosFlee) scare(pr, c);
  }
}
// czoło fali uderzeniowej dotarło do pasa między c1 a c0 (cosinusy kątów); s = siła 0–1
function onFront(w, c0, c1, s) {
  for (const t of items.trees) {
    if (!t.alive || t.ax) continue;
    const dot = t.d.dot(w.c);
    if (dot <= c0 && dot > c1 && s > 0.15) fellTree(t, w.c, s);
  }
  for (const pr of items.people) {
    if (pr.state !== 'walk') continue;
    const dot = pr.d.dot(w.c);
    if (dot <= c0 && dot > c1) { if (s > 0.45) throwPerson(pr, w.c); else scare(pr, w.c); }
  }
}
export function impact(point, R, outNormal = new THREE.Vector3()) {
  if (!alive) return outNormal.set(0, 1, 0);
  const Rm = Math.min(60, R * 5);
  crater(point, Rm);
  spawnDebris(point, Math.min(Rm, 30), outNormal);
  if (Rm > 8) city.shockwave(localDir(point, _v3), Rm);
  return outNormal.subVectors(point, planet.position).normalize();
}
// trafienie w ścianę budynku: podmuch na tej wysokości, a gdy grunt jest blisko — także krater
export function wallDecal(point, n, R) {
  if (!alive) {
    // w polu odłamków trafienie popycha albo rozbija skałę
    if (!inSpace()) return;
    const n0 = blastShards(point, Math.min(17, R));
    stats.destroyed += n0;
    planet.worldToLocal(_sp.copy(point));
    for (let k = 0; k < 5; k++) city.puff(_sp, _sf.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(3 + R * 2), 1 + R * 0.8, 2 + R, rand(1.5, 3));
    return;
  }
  const Rm = Math.min(60, R * 5), c = localDir(point, new THREE.Vector3());
  const pr = _v1.subVectors(point, planet.position).length(), h = pr - radiusLocal(c);
  if (h < Rm * 0.7) { crater(point, Math.max(3, Rm * (1 - 0.6 * h / Rm))); if (Rm > 8) city.shockwave(c, Rm * 0.8); }
  else city.blastCity(c, pr, Rm);
}
// ściany budynków są twarde (dla gracza, wojowników i pocisków)
export function pillarHit(p, margin, outN) {
  if (!alive) return !!shardAt(p, margin, outN);
  const h = city.buildingAt(planet.worldToLocal(_sp.copy(p)), margin);
  if (!h) return false;
  if (outN) outN.copy(h.n).applyQuaternion(planet.quaternion);
  return true;
}
// lot przez gruz i ciała wpadające w stosy rozrzucają kawałki
export function pushRocks(p, v, R) {
  if (!alive) return;
  _qi.copy(planet.quaternion).invert();
  city.pushBodies(planet.worldToLocal(_sp.copy(p)), _sf.copy(v).applyQuaternion(_qi), R);
}
// turbo lot przebija budynek na wylot
export function ram(p, dir) {
  if (!alive) return false;
  return city.ram(planet.worldToLocal(_sp.copy(p)), _sf.copy(dir).applyQuaternion(_qi.copy(planet.quaternion).invert()));
}
export function isOpen() { return true; }
// wysokość gruntu na szczycie planety (działa też, gdy planeta dopiero się składa)
export function homeY() { const d = localDir(_sp.set(0, R0, 0).add(CENTER), new THREE.Vector3()); return CENTER.y + Math.max(radiusLocal(d), R0 + baseH(d)); }
// po wybuchu nie ma już planety, tylko pole lewitujących odłamków
export function inSpace() { return shatterState.burst && !shatterState.gather; }
export const spaceReady = () => inSpace() && shatterState.bt > 5;
// ile trzeba odsunąć punkt od odłamka (0 = nic nie dotyka); kierunek w outN
export function shardPush(p, margin, outN) { const h = shardAt(p, margin, outN); return h ? h.depth : 0; }
export const shardCount = () => `${shardsLeft()}/${NPLATES}`;
// zbierz odłamki w nową planetę (na życzenie gracza)
export function rebuild() {
  if (!inSpace() || shatterState.bt < 2) return false;
  startGather();
  return true;
}

// ---------------------------------------------------------------------------
// Zapytania o teren (gracz zawsze w okolicy "góry" planety)
// ---------------------------------------------------------------------------
export function heightAt(x, z) {
  if (!alive) return -1e9;
  _v1.set(x, planet.position.y + R0, z); // przybliżony punkt na powierzchni nad (x, z)
  const r = radiusLocal(localDir(_v1, _v3));
  const h2 = r * r - x * x - z * z;
  if (h2 <= 0) return -1e9;
  return planet.position.y + Math.sqrt(h2);
}
export function below(p, off = 0) {
  if (!alive) return false;
  const dist = _v1.subVectors(p, planet.position).length();
  return dist - off < radiusLocal(localDir(p, _v2));
}
export function normalAt(x, z, out) { return out.set(x, heightAt(x, z) - planet.position.y, z).normalize(); }
export function findSurface(a, b, out) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 12; i++) {
    const m = (lo + hi) / 2;
    out.lerpVectors(a, b, m);
    if (below(out)) hi = m; else lo = m;
  }
  return out.lerpVectors(a, b, lo);
}

// ---------------------------------------------------------------------------
// Statki na orbicie (własne projekty: spodek i myśliwiec)
// ---------------------------------------------------------------------------
function makeSaucer() {
  const g = new THREE.Group();
  const hull = new THREE.Mesh(new THREE.SphereGeometry(3, 24, 10), new THREE.MeshLambertMaterial({ color: 0x9aa4b2 }));
  hull.scale.set(1, 0.28, 1);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1.2, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x7fdcff, emissive: 0x1a5070 }));
  dome.position.y = 0.5;
  g.add(hull, dome);
  for (let i = 0; i < 8; i++) {
    const l = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: i % 2 ? 0xffd040 : 0x60ffb0, blending: THREE.AdditiveBlending, depthWrite: false }));
    l.position.set(Math.cos(i / 8 * 6.28) * 2.9, 0, Math.sin(i / 8 * 6.28) * 2.9); l.scale.setScalar(0.9);
    g.add(l);
  }
  return g;
}
function makeFighter() {
  const g = new THREE.Group();
  const mat = new THREE.MeshLambertMaterial({ color: 0xc8ccd4 });
  const body = new THREE.Mesh(new THREE.ConeGeometry(0.9, 5, 8).rotateX(Math.PI / 2), mat);
  const wing = new THREE.Mesh(new THREE.BoxGeometry(6, 0.15, 1.6), new THREE.MeshLambertMaterial({ color: 0x8a2a3a }));
  wing.position.z = -0.8;
  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.15, 1.2, 1.2), mat); fin.position.set(0, 0.6, -1.6);
  const eng = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0x6fd0ff, blending: THREE.AdditiveBlending, depthWrite: false }));
  eng.position.z = -2.7; eng.scale.setScalar(1.8);
  g.add(body, wing, fin, eng);
  return g;
}
const ships = [];
function spawnShip(s) {
  s.axis = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
  s.base = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)); s.base.addScaledVector(s.axis, -s.base.dot(s.axis)).normalize();
  s.alt = rand(25, 150); s.ang = rand(0, 6.28); s.speed = rand(0.02, 0.05) * (Math.random() < 0.5 ? 1 : -1);
  s.alive = true; s.wreck = null; s.respawn = 0;
  s.mesh.visible = true;
}
function initShips() {
  for (const s of ships) planet.remove(s.mesh);
  ships.length = 0;
  for (let i = 0; i < 10; i++) {
    const s = { mesh: i % 3 === 0 ? makeSaucer() : makeFighter(), radius: 5 };
    planet.add(s.mesh);
    spawnShip(s);
    ships.push(s);
  }
}
const _sp = new THREE.Vector3(), _sf = new THREE.Vector3();
function updateShips(dt) {
  let n = 0;
  for (const s of ships) {
    if (s.alive) {
      n++;
      s.ang += s.speed * dt;
      _sp.copy(s.base).applyAxisAngle(s.axis, s.ang).multiplyScalar(R0 + s.alt);
      _sf.crossVectors(s.axis, _sp).normalize().multiplyScalar(Math.sign(s.speed));
      s.mesh.position.copy(_sp);
      _m.lookAt(_v1.set(0, 0, 0), _sf, _v2.copy(_sp).normalize());
      s.mesh.quaternion.setFromRotationMatrix(_m);
      s.mesh.rotateY(Math.PI); // +Z w przód
    } else if (s.wreck) {
      // wrak spada na planetę, dymiąc
      const w = s.wreck;
      _v1.copy(s.mesh.position).normalize();
      w.vel.addScaledVector(_v1, -12 * dt);
      s.mesh.position.addScaledVector(w.vel, dt);
      s.mesh.rotateX(dt * 3); s.mesh.rotateZ(dt * 2);
      w.smoke -= dt;
      if (w.smoke <= 0) { w.smoke = 0.12; boom(planet.localToWorld(s.mesh.position.clone()), 0.5, { light: false, fire: false, sparks: false, smoke: true, dome: false, flash: 0.2, color: 0x553322 }); }
      if (alive && s.mesh.position.length() < radiusLocal(_v1) + 1) {
        const p = planet.localToWorld(s.mesh.position.clone());
        impact(p, 3);
        boom(p, 2, { big: true, ground: true, color: 0xff7a30, hot: 0xffe0a0, spark: 0xffd090 });
        sfx.explode(p, 2);
        s.wreck = null; s.mesh.visible = false; s.respawn = rand(8, 15);
      } else if (!alive && s.mesh.position.length() < 30) { s.wreck = null; s.mesh.visible = false; s.respawn = 10; }
    } else {
      s.respawn -= dt;
      if (s.respawn <= 0 && alive) spawnShip(s);
    }
  }
  stats.ships = n;
}
// trafienie statku pociskiem (pozycja w świecie). Zwraca true, jeśli trafiono.
export function hitShips(posWorld, r) {
  for (const s of ships) {
    if (!s.alive) continue;
    s.mesh.getWorldPosition(_v1);
    if (_v1.distanceTo(posWorld) < s.radius + r) {
      s.alive = false;
      boom(_v1.clone(), 1.6, { big: true, color: 0xff8a30, hot: 0xffffff, spark: 0xffd090 });
      sfx.explode(_v1, 2);
      _sf.crossVectors(s.axis, s.mesh.position).normalize().multiplyScalar(Math.sign(s.speed) * (R0 + s.alt) * Math.abs(s.speed) * 0.4);
      // poszycie rozrywa się na blachy, które spadają na planetę
      for (let k = 0; k < 12; k++) {
        const v = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(14).add(_sf);
        city.addRubble(s.mesh.position, v, new THREE.Vector3(rand(0.6, 2.2), rand(0.08, 0.2), rand(0.5, 1.6)), k % 3 ? 0xa8b0bc : 0x8a2a3a, { spin: 9, life: 30 });
      }
      s.wreck = { vel: _sf.clone().addScaledVector(_v2.copy(s.mesh.position).normalize(), -6), smoke: 0 };
      stats.destroyed++;
      return true;
    }
  }
  return false;
}
// najbliższy statek w stożku przed pociskiem (do naprowadzania kul)
export function nearestShip(pos, dir, cosMax, out) {
  let best = null, bd = Infinity;
  for (const s of ships) {
    if (!s.alive) continue;
    s.mesh.getWorldPosition(_v1);
    _v2.subVectors(_v1, pos);
    const d = _v2.length();
    if (d < 1 || d > 400 || _v2.dot(dir) / d < cosMax) continue;
    if (d < bd) { bd = d; best = out.copy(_v1); }
  }
  return best;
}
// cele do wspomagania celowania
export function aimTargets(out) {
  out.length = 0;
  for (const s of ships) if (s.alive) out.push(s.mesh.getWorldPosition(new THREE.Vector3()));
  return out;
}

// ---------------------------------------------------------------------------
// Ludzie: spacer po planecie, ucieczka przed wybuchami, wyrzucanie w powietrze
// ---------------------------------------------------------------------------
const _eu = new THREE.Euler(), _pq = new THREE.Quaternion(), _pm = new THREE.Matrix4(), _pf = new THREE.Vector3();
const _hl = new THREE.Vector3(), _px = new THREE.Vector3(), _tq = new THREE.Quaternion();
const X = new THREE.Vector3(1, 0, 0);
// obracaj się płynnie w stronę ht (z ograniczoną szybkością)
function steer(p, rate, dt) {
  p.ht.addScaledVector(p.d, -p.ht.dot(p.d));
  if (p.ht.lengthSq() < 1e-8) p.ht.copy(p.h); p.ht.normalize();
  const ang = Math.atan2(_px.crossVectors(p.h, p.ht).dot(p.d), p.h.dot(p.ht));
  p.h.applyAxisAngle(p.d, clamp(ang, -rate * dt, rate * dt));
  p.h.addScaledVector(p.d, -p.h.dot(p.d)).normalize();
}
// ustaw postać: d = miejsce, h = przód, tilt = pochylenie do przodu, lift = wysokość nad gruntem
function putPerson(p, r, tilt) {
  _m.lookAt(_v1.set(0, 0, 0), p.h, p.d);
  _pq.setFromRotationMatrix(_m);
  if (tilt) _pq.multiply(_tq.setFromAxisAngle(X, -tilt));
  people.setMatrixAt(p.i, _pm.compose(_v2.copy(p.d).multiplyScalar(r), _pq, _s.set(1, 1, 1)));
}
function updatePeople(dt, t) {
  let alivePeople = 0;
  localDir(lastHead, _hl);
  const A = personAnim.array;
  for (const p of items.people) {
    let flail = 0, armsUp = 0;
    const k8 = 1 - Math.exp(-dt * 7);
    if (p.state === 'walk') {
      alivePeople++;
      p.panic = Math.max(0, p.panic - dt);
      p.idle -= dt;
      const run = p.panic > 0;
      // spacer z przystankami: staje, rozgląda się, a gdy gracz jest blisko — patrzy na niego
      if (p.idle < -12 && !run) { p.idle = rand(2, 6); p.greet = Math.random() < 0.35; }
      const stop = !run && p.idle > 0;
      const near = _hl.dot(p.d) > 0.982;
      if (stop) {
        if (near) { p.ht.subVectors(_hl, p.d); armsUp = p.greet && p.idle < 2.2 && p.idle > 0.4 ? 1 : 0; }
        else if (Math.random() < dt * 0.6) p.ht.applyAxisAngle(p.d, rand(-1.3, 1.3));
      } else if (Math.random() < dt * (run ? 1.2 : 0.35)) p.ht.applyAxisAngle(p.d, rand(-0.7, 0.7));
      // co jakiś czas sprawdź, czy przed nogami nie ma wody albo ściany
      p.check -= dt;
      if (p.check <= 0 && !stop) {
        p.check = rand(0.25, 0.4);
        _pf.copy(p.d).addScaledVector(p.h, (run ? 3.5 : 1.8) / R0).normalize();
        const r = radiusLocal(_pf);
        if (r < R0 - 0.5) { p.ht.copy(p.h).negate(); p.check = 1.2; }
        else if (city.buildingAt(_px.copy(_pf).multiplyScalar(r + 1), 0.3) && !city.buildingAt(_px.copy(p.d).multiplyScalar(radiusLocal(p.d) + 1), 0)) {
          p.ht.copy(p.h).applyAxisAngle(p.d, (p.i % 2 ? 1 : -1) * rand(1.2, 2)); p.check = 0.7;
        }
      }
      steer(p, run ? 6 : 2.6, dt);
      const goal = stop ? 0 : p.speed * (run ? 3.3 : 1);
      p.v += (goal - p.v) * (1 - Math.exp(-dt * (run ? 5 : 3)));
      p.d.addScaledVector(p.h, p.v * dt / R0).normalize();
      // krok dopasowany do prędkości, żeby stopy się nie ślizgały
      p.phase += dt * (p.v < 0.15 ? 1.6 : 6.28 * p.v / (1.15 + p.v * 0.3));
      p.amp += (clamp(0.25 + p.v * 0.42, 0, 1.35) * Math.min(1, p.v * 2) - p.amp) * k8;
      if (run && p.wave) armsUp = 1;
      putPerson(p, radiusLocal(p.d) + Math.abs(Math.cos(p.phase)) * 0.035 * p.amp - 0.02, run ? 0.2 : p.v * 0.03);
    } else if (p.state === 'fly') {
      p.t += dt; flail = 1; p.phase += dt * 9; p.amp = 0;
      _v1.copy(p.pos).normalize();
      p.vel.addScaledVector(_v1, -9.8 * dt);
      p.pos.addScaledVector(p.vel, dt);
      _pq.setFromEuler(_eu.set(p.spin.x * p.t, p.spin.y * p.t, p.spin.z * p.t));
      // obrót wokół środka ciała, nie stóp
      _v2.set(0, -0.9, 0).applyQuaternion(_pq).add(p.pos).addScaledVector(_v1, 0.9);
      people.setMatrixAt(p.i, _pm.compose(_v2, _pq, _s.set(1, 1, 1)));
      if ((alive && p.t > 0.3 && p.pos.length() < radiusLocal(_v1) + 0.2) || p.t > 12) {
        // ląduje twarzą do ziemi i jeszcze kawałek sunie; część osób po chwili wstaje i ucieka
        p.d.copy(p.pos).normalize(); p.vel.addScaledVector(p.d, -p.vel.dot(p.d));
        p.v = Math.min(7, p.vel.length());
        if (p.v > 0.1) p.h.copy(p.vel).normalize(); else p.h.addScaledVector(p.d, -p.h.dot(p.d)).normalize();
        p.state = 'dead'; p.t = 0; p.rises = Math.random() < 0.55 && radiusLocal(p.d) > R0 - 0.8;
      }
    } else if (p.state === 'dead') {
      p.t += dt;
      p.v *= Math.pow(0.05, dt); p.d.addScaledVector(p.h, p.v * dt / R0).normalize(); p.h.addScaledVector(p.d, -p.h.dot(p.d)).normalize();
      p.amp = 0;
      const up = p.rises ? smooth(2, 3.1, p.t) : 0;
      flail = 0.45 * (1 - up);
      putPerson(p, radiusLocal(p.d) + 0.14 * (1 - up), 1.5 * (1 - up));
      if (p.rises) { alivePeople++; if (p.t > 3.1) { p.state = 'walk'; p.panic = rand(4, 8); p.wave = false; p.v = 0; p.ht.copy(p.h).applyAxisAngle(p.d, Math.PI * rand(0.7, 1.3)); } }
      else if (p.t > 3.5) { p.state = 'gone'; p.t = 0; people.setMatrixAt(p.i, ZERO); }
    } else if (p.state === 'gone') {
      // po chwili z domów wychodzą nowi mieszkańcy
      p.t += dt;
      if (p.t > 25 && alive) {
        const d = randLandDir(0.3, 7, p.home, 0.1);
        if (d) { p.d.copy(d); p.state = 'walk'; p.panic = 0; p.v = 0; }
      }
    }
    p.up += (armsUp - p.up) * k8;
    const j = p.i * 4;
    A[j] = p.phase; A[j + 1] = p.amp; A[j + 2] = p.up; A[j + 3] = flail;
  }
  people.instanceMatrix.needsUpdate = true; personAnim.needsUpdate = true;
  stats.people = alivePeople;
}

// ---------------------------------------------------------------------------
// Zniszczenie planety (w pełni naładowana wielka kula)
// ---------------------------------------------------------------------------
const DS = { on: false };
const lastHead = new THREE.Vector3(0, 2, 0);
export function isAlive() { return alive; }
export function destroyPlanet(pointWorld) {
  if (!alive || DS.on) return;
  DS.on = true;
  const hit = localDir(pointWorld, new THREE.Vector3());
  startShatter(hit, localDir(lastHead, new THREE.Vector3()));
  // fala obiega całą planetę razem z pęknięciami i kładzie wszystko po drodze
  city.shockwave(hit, 20, { max: Math.PI * R0 * 0.98, speed: Math.PI * R0 / (T_CRACK * 0.95), height: 10, kill: true });
}
const hooks = {
  head: lastHead,
  data: () => ({ dirs, radii, colors, normals: geo.attributes.normal.array }),
  // zwykłą powierzchnię zastępują płyty
  onLift() {
    alive = false;
    for (const o of [surface, ocean, trunks, crowns, people]) o.visible = false;
    city.clearCity(); city.setCityVisible(false);
    for (const L of lev) planet.remove(L.m);
    lev.length = 0;
    // kłęby pyłu wokół gracza maskują podmianę
    const up = localDir(lastHead, new THREE.Vector3());
    for (let k = 0; k < 40; k++) {
      _v1.copy(up).add(_v2.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(0.42)).normalize();
      city.puff(_v2.copy(_v1).multiplyScalar(R0 + 2), _v3.copy(_v1).multiplyScalar(rand(4, 12)), rand(6, 12), 6, rand(2.5, 5), [0.2, 0.12, 0.08], 0.6);
    }
  },
  onBurst() {
    for (const s of ships) if (s.alive) { s.alive = false; s.mesh.visible = false; s.respawn = 999; }
  },
};
function regenerate() {
  endShatter();
  DS.on = false;
  craters.length = 0;
  heats.fill(0);
  resetSurface();
  populate();
  initShips();
  alive = true;
  env.position.set(0, 0, 0);
  for (const o of [surface, ocean, atmo, trunks, crowns, people]) o.visible = true;
  city.setCityVisible(true);
  ocean.material.opacity = 0.86; ocean.material.emissive.setRGB(0, 0, 0); ocean.scale.setScalar(1);
  atmo.material.uniforms.uColor.value.setHex(0x4a90ff); atmo.material.uniforms.uK.value = 1;
}
function updateDestruction(dt) {
  if (!DS.on) return;
  updateShatter(dt, hooks);
  const t = shatterState.t;
  if (!shatterState.lifted) {
    // ocean wrze, czerwienieje i znika; drży cały glob
    const k = clamp(t / T_CRACK, 0, 1);
    ocean.material.emissive.setRGB(1, 0.3, 0.05).multiplyScalar(k * 0.9);
    ocean.material.opacity = 0.86 * (1 - smooth(0.55, 1, k)); ocean.scale.setScalar(1 - k * 0.012);
    atmo.material.uniforms.uColor.value.setRGB(0.07 + k * 0.9, 0.28 - k * 0.12, 1 - k * 0.96); atmo.material.uniforms.uK.value = 1 - k * 0.45;
  }
  const shake = shatterState.burst ? 0 : clamp(t / T_CRACK, 0, 1);
  planet.position.copy(CENTER).add(_v1.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(shake * 0.35));
  if (shatterState.burst) {
    planet.position.copy(CENTER);
    const bt = shatterState.bt;
    atmo.material.uniforms.uK.value = Math.max(0, 0.55 - bt / 2);
    // gwiazdy i słońce podążają za graczem — może odlecieć dowolnie daleko
    env.position.copy(lastHead);
    if (bt > 1.5) city.setRocksVisible(true);
    if (shatterState.gather && shatterState.gt > T_GATHER) regenerate();
  }
}
// żar kraterów stygnie, fale w gruncie podążają za ścianą kurzu
function updateSurfaceFx(dt) {
  for (let i = 0; i < NH; i++) { heats[i] = Math.max(0, heats[i] - dt * 0.14); surfU.uHk.value[i] = heats[i]; }
  for (let i = 0; i < NW; i++) {
    const w = city.waves[city.waves.length - 1 - i];
    if (w) { surfU.uW.value[i].set(w.c.x, w.c.y, w.c.z, w.front); surfU.uWA.value[i] = w.amp * (1 - w.front / w.max) * (w.kill ? 1.6 : 1); }
    else surfU.uWA.value[i] = 0;
  }
}
export function destructionText() {
  if (!DS.on) return '';
  if (shatterState.gather) return 'Odłamki składają się w planetę…';
  if (shatterState.burst) return shatterState.bt < 5 ? 'PLANETA ZNISZCZONA!' : shatterState.bt < 11 ? 'Lataj między odłamkami.  B = nowa planeta' : '';
  return shatterState.lifted ? 'Skorupa się rozpada!' : 'Planeta pęka!';
}

// ---------------------------------------------------------------------------
// Obrót planety pod graczem: gracz zostaje "na górze". Zwraca kwaternion obrotu (do przeniesienia
// na obiekty w świecie: pociski, wybuchy) albo null.
// ---------------------------------------------------------------------------
const _rq = new THREE.Quaternion();
export function recenter(head) {
  if (!alive || DS.on) return null;
  _v1.subVectors(head, planet.position);
  if (_v1.lengthSq() < 1) return null;
  _v1.normalize();
  if (_v1.y > 0.99999) return null;
  _rq.setFromUnitVectors(_v1, Y);
  planet.quaternion.premultiply(_rq);
  return _rq;
}

export function updateWorld(dt) {
  const t = performance.now() / 1000;
  if (alive) { updatePeople(dt, t); }
  updateShips(dt);
  updateTrees(dt);
  city.updateCity(dt);
  updateSurfaceFx(dt);
  updateDestruction(dt);
}
export function setWorldMode() {
  env.visible = true; planet.visible = true;
  scene.fog = null;
  scene.background = new THREE.Color(0x02030a);
}

// --- start: planeta z miasteczkiem dokładnie pod graczem ---
export function init() {
  buildSurface();
  city.initCity({ planet, R0, groundR: radiusLocal, alive: () => alive, onFront, onDown: () => { stats.buildings = Math.max(0, stats.buildings - 1); stats.destroyed++; } });
  initShatter({ planet, R0, groundR: radiusLocal, dirs, index: geo.index.array });
  populate();
  initShips();
  if (towns[0]) {
    _q.setFromUnitVectors(towns[0], Y);
    planet.quaternion.copy(_q);
  }
  setWorldMode();
}
export const debugPeople = items.people;
