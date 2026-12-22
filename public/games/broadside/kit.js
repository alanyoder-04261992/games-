// Small tools the 3D sea and the ships share: repeatable random numbers, tileable noise, textures
// drawn in code, and the list of geometries and materials that many objects use at once.
import * as THREE from '../../vendor/three/three.webgpu.min.js';

export const std = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.15, ...extra });
export const clamp01 = (x) => Math.min(1, Math.max(0, x));
export const lerp = (a, b, k) => a + (b - a) * k;
export const smooth = (a, b, x) => {
  const k = clamp01((x - a) / (b - a));
  return k * k * (3 - 2 * k);
};

export function seeded(seed) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Smooth value noise on a P x P lattice that wraps, so textures made from it tile. Returns 0..1.
export function valueNoise(seed, P = 64) {
  const r = seeded(seed);
  const v = Float32Array.from({ length: P * P }, () => r());
  const at = (x, y) => v[(((y % P) + P) % P) * P + (((x % P) + P) % P)];
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    let fx = x - xi, fy = y - yi;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    return lerp(lerp(at(xi, yi), at(xi + 1, yi), fx), lerp(at(xi, yi + 1), at(xi + 1, yi + 1), fx), fy);
  };
}
// Several octaves of it, still 0..1 (x and y in lattice steps).
export const fbm = (noise, x, y, octaves = 4) => {
  let sum = 0, amp = 0.5, total = 0;
  for (let k = 0; k < octaves; k++) {
    sum += amp * noise(x, y);
    total += amp;
    amp *= 0.5;
    x *= 2;
    y *= 2;
  }
  return sum / total;
};

export function canvasTexture(w, h, draw, { srgb = true, repeat = false } = {}) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}
// A canvas texture filled pixel by pixel: `at(x, y)` (0..1 each) returns [r, g, b, a], 0..1 each.
export const pixelTexture = (w, h, at, options) =>
  canvasTexture(
    w,
    h,
    (g) => {
      const img = g.createImageData(w, h);
      for (let y = 0, i = 0; y < h; y++)
        for (let x = 0; x < w; x++, i += 4) {
          const c = at((x + 0.5) / w, (y + 0.5) / h);
          for (let k = 0; k < 4; k++) img.data[i + k] = clamp01(c[k]) * 255;
        }
      g.putImageData(img, 0, 0);
    },
    options,
  );

// Lighten and darken what is already on a canvas: `k(u, v)` is the factor. Worked out for every
// second pixel each way, which is plenty for soft mottling and four times quicker.
export function mottle(g, w, h, k) {
  const img = g.getImageData(0, 0, w, h);
  for (let y = 0; y < h; y += 2)
    for (let x = 0; x < w; x += 2) {
      const f = k(x / w, y / h);
      for (const i of [y * w + x, y * w + x + 1, (y + 1) * w + x, (y + 1) * w + x + 1]) for (let c = i * 4; c < i * 4 + 3; c++) img.data[c] *= f;
    }
  g.putImageData(img, 0, 0);
}

// Geometries, materials and textures used by many objects at once. disposeTree() frees
// everything else an object owns (a board's labels, a ghost's squares) and leaves these alone.
const SHARED = new WeakSet();
export const share = (...xs) => xs.forEach((x) => SHARED.add(x));
export function disposeTree(root) {
  root.traverse((o) => {
    // sprites all share one built-in quad, so only their materials are theirs
    if (o.geometry && !o.isSprite && !SHARED.has(o.geometry)) o.geometry.dispose();
    for (const m of [o.material].flat()) {
      if (!m || SHARED.has(m)) continue;
      if (m.map && !SHARED.has(m.map)) m.map.dispose();
      m.dispose();
    }
  });
}
