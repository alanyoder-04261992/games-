// Broadside's ocean: wind-driven waves at four sizes, water that is dark in the troughs and lets
// light through the crests, Fresnel reflections of the sky and ships, sun glitter, and whitecaps
// where the wind gusts. One flat plane; everything happens in its TSL shader.
import * as THREE from '../../vendor/three/three.webgpu.min.js';
import { uniform, texture, vec2, vec3, float, positionWorld, cameraPosition, normalize, max, min, dot, pow, length, mix, smoothstep, reflector } from '../../vendor/three/three.tsl.min.js';
import { seeded, valueNoise, fbm, clamp01 } from './kit.js';

function dataTexture(size, data) {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

// One tile of open sea: the surface normal in rgb and the height in alpha. A sum of waves that
// mostly run with the wind (toward +x, a little +y), short ones much lower than long ones, with
// the crests sharpened the way wind sharpens them.
let waveTex = null;
export function waveTexture() {
  if (waveTex) return waveTex;
  const S = 512;
  const r = seeded(21);
  const h = new Float32Array(S * S);
  for (let k = 0; k < 44; k++) {
    const f = 2 + Math.floor(r() ** 1.7 * 26);
    const dir = 0.35 + (r() - 0.5) * (1.3 + f * 0.05);
    const fx = Math.round(Math.cos(dir) * f), fy = Math.round(Math.sin(dir) * f);
    if (!fx && !fy) continue;
    const amp = (0.6 + r() * 0.8) / Math.hypot(fx, fy) ** 1.15;
    const ph = r() * 6.283;
    // sin(a + b) from tables of a and b, so the whole tile takes milliseconds
    const sx = new Float32Array(S), cx = new Float32Array(S), sy = new Float32Array(S), cy = new Float32Array(S);
    for (let i = 0; i < S; i++) {
      const a = (fx * i * 6.283185) / S + ph, b = (fy * i * 6.283185) / S;
      sx[i] = Math.sin(a);
      cx[i] = Math.cos(a);
      sy[i] = Math.sin(b);
      cy[i] = Math.cos(b);
    }
    for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) h[i] += amp * (sx[x] * cy[y] + cx[x] * sy[y]);
  }
  let lo = Infinity, hi = -Infinity;
  for (const v of h) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  for (let i = 0; i < h.length; i++) h[i] = ((h[i] - lo) / (hi - lo)) ** 1.35;
  const at = (x, y) => h[((y + S) % S) * S + ((x + S) % S)];
  const data = new Uint8Array(S * S * 4);
  for (let y = 0, i = 0; y < S; y++)
    for (let x = 0; x < S; x++, i += 4) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * 22, dy = (at(x, y + 1) - at(x, y - 1)) * 22;
      const len = Math.hypot(dx, dy, 1);
      data[i] = (-dx / len / 2 + 0.5) * 255;
      data[i + 1] = (-dy / len / 2 + 0.5) * 255;
      data[i + 2] = (1 / len / 2 + 0.5) * 255;
      data[i + 3] = at(x, y) * 255;
    }
  waveTex = dataTexture(S, data);
  return waveTex;
}

// Foam that tiles: tangled threads of bubbles, thick in some places and torn open in others.
let foamTex = null;
export function foamLace() {
  if (foamTex) return foamTex;
  const S = 256;
  const a = valueNoise(5, 8), b = valueNoise(6, 8), warp = valueNoise(7, 8);
  const thread = (n, x, y) => 1 - Math.min(1, Math.abs(fbm(n, x, y, 4) - 0.5) * 6);
  const data = new Uint8Array(S * S * 4);
  for (let y = 0, i = 0; y < S; y++)
    for (let x = 0; x < S; x++, i += 4) {
      const u = (x / S) * 8, v = (y / S) * 8;
      const wx = (warp(u, v) - 0.5) * 1.4, wy = (warp(u + 3.7, v + 1.9) - 0.5) * 1.4;
      const k = Math.max(thread(a, u + wx, v + wy), thread(b, u - wy, v + wx) * 0.8) * (0.45 + 0.75 * fbm(b, u + 2, v + 5, 3));
      data[i] = data[i + 1] = data[i + 2] = clamp01(k) * 255;
      data[i + 3] = 255;
    }
  foamTex = dataTexture(S, data);
  return foamTex;
}

export class Sea extends THREE.Mesh {
  constructor(geometry, { waves, sunDirection, sunColor = 0xfff0d8, camera, resolutionScale = 0.4 }) {
    super(geometry, new THREE.MeshBasicNodeMaterial());
    this.isSea = true;
    this.time = uniform(0); // its own clock, so the swell can run slower than real time
    this.camera = camera;
    const t = this.time;
    const sunDir = uniform(sunDirection.clone());
    const sun = uniform(new THREE.Color(sunColor));
    const p = positionWorld.xz;
    // the same tile at four sizes, each turned and drifting its own way so no pattern repeats
    const turned = (a) => vec2(p.x.mul(Math.cos(a)).sub(p.y.mul(Math.sin(a))), p.x.mul(Math.sin(a)).add(p.y.mul(Math.cos(a))));
    const wave = (tile, angle, vx, vy) => {
      const s = texture(waves, turned(angle).div(tile).sub(vec2(t.mul(vx), t.mul(vy))));
      const n = s.xy.mul(2).sub(1);
      // turn the slope back into world space
      const c = Math.cos(angle), k = Math.sin(angle);
      return { slope: vec2(n.x.mul(c).add(n.y.mul(k)), n.y.mul(c).sub(n.x.mul(k))), h: s.a };
    };
    const swell = wave(47, 0.2, 0.012, 0.003);
    const sea = wave(13.7, -0.25, 0.03, 0.008);
    const chop = wave(5.9, 0.6, 0.05, 0.012);
    const ripple = wave(2.3, -0.7, 0.07, 0.02);
    const gust = smoothstep(0.25, 0.62, swell.h); // cat's paws: rougher patches
    const slope = swell.slope
      .mul(0.18)
      .add(sea.slope.mul(0.36))
      .add(chop.slope.mul(0.4))
      .add(ripple.slope.mul(mix(float(0.1), float(0.26), gust)));
    const height = swell.h.mul(0.3).add(sea.h.mul(0.42)).add(chop.h.mul(0.28));
    const N = normalize(vec3(slope.x, 1, slope.y));
    const toEye = cameraPosition.sub(positionWorld);
    const dist = length(toEye);
    const V = toEye.div(dist);
    const facing = max(dot(N, V), 0);
    const fresnel = pow(float(1).sub(facing), 5).mul(0.98).add(0.02);

    // the mirror image, pulled about by the waves (less far away, where it would only shimmer)
    const mirror = reflector({ resolutionScale });
    mirror.uvNode = mirror.uvNode.add(slope.mul(vec2(0.5, 0.9)).mul(float(0.02).add(float(1).div(dist.add(4)))));
    mirror.reflector.getVirtualCamera(camera).layers.set(0); // charts and labels stay out of it
    this.add(mirror.target);
    this.mirror = mirror;
    const sky = min(mirror.rgb.mul(0.8), vec3(0.62, 0.68, 0.74)); // no smears from the glare round the sun

    // light coming back up out of the water: near black-blue in the troughs, green-blue where the
    // sun shines through the tops of the waves
    const lit = max(dot(N, sunDir), 0);
    const deep = vec3(0.004, 0.026, 0.046);
    const through = vec3(0.014, 0.115, 0.14);
    const body = mix(deep, through, smoothstep(0.25, 0.75, height).mul(0.5).add(smoothstep(0.42, 0.82, lit).mul(0.5)));
    // sun glitter: small facets that happen to throw the sun at the eye
    const H = normalize(V.add(sunDir));
    const glint = pow(max(dot(N, H), 0), 260).mul(3.6).add(pow(max(dot(N, H), 0), 24).mul(0.075));
    // whitecaps: small torn flecks where wavelets top a crest in the windy patches
    const lace = texture(foamLace(), p.div(1.9).add(slope.mul(0.3)).sub(vec2(t.mul(0.05), 0))).r;
    const cap = smoothstep(0.66, 0.9, chop.h.mul(0.45).add(ripple.h.mul(0.55))).mul(smoothstep(0.46, 0.74, sea.h.mul(0.7).add(gust.mul(0.3))));
    // hardly any over the charts (they lie within 7 squares of the middle), where white means a miss
    const open = smoothstep(6.5, 11, max(p.x.abs(), p.y.abs().sub(7))).mul(0.85).add(0.15);
    const foam = min(cap.mul(smoothstep(0.15, 0.65, lace)).mul(1.2), float(0.7)).mul(open);
    const water = mix(body, sky, fresnel).add(sun.mul(glint));
    this.material.colorNode = mix(water, vec3(0.62, 0.7, 0.74), foam);
  }
  dispose() {
    this.mirror.dispose();
    this.material.dispose();
    this.geometry.dispose();
  }
}
