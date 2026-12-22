// Hexstead surfaces: what the ground, beach, sea, sky light, timber and shingles are made of.
//
// Everything is generated here (no image files). A few tileable noise fields are computed once
// and turned into colour + relief textures for each terrain; the materials sample them in island
// space, so the ground runs on naturally from tile to tile instead of repeating per tile.
import * as THREE from '../../vendor/three/three.webgpu.min.js';
import {
  abs, attribute, dot, float, floor, fract, hash, materialColor, max, mix, normalLocal, normalViewGeometry, positionLocal, positionWorld, sin, smoothstep,
  step, texture, transformNormalToView, uniform, vec2, vec3,
} from '../../vendor/three/three.tsl.min.js';

// ---------------------------------------------------------------------
// tileable noise fields (S×S floats, 0..1)
// ---------------------------------------------------------------------
const S = 512;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const rnd = (a, b, c) => {
  let h = Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ Math.imul(c, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

// add one octave of smooth value noise with `cells` lattice cells across the tile
function octave(out, cells, amp, seed) {
  const lat = new Float32Array(cells * cells);
  for (let i = 0; i < lat.length; i++) lat[i] = rnd(i % cells, (i / cells) | 0, seed);
  const step1 = cells / S;
  for (let y = 0; y < S; y++) {
    const fy = y * step1, y0 = fy | 0, ty = fy - y0, sy = ty * ty * (3 - 2 * ty);
    const r0 = y0 * cells, r1 = ((y0 + 1) % cells) * cells;
    for (let x = 0; x < S; x++) {
      const fx = x * step1, x0 = fx | 0, tx = fx - x0, sx = tx * tx * (3 - 2 * tx);
      const x1 = (x0 + 1) % cells;
      const a = lat[r0 + x0] + (lat[r0 + x1] - lat[r0 + x0]) * sx;
      const b = lat[r1 + x0] + (lat[r1 + x1] - lat[r1 + x0]) * sx;
      out[y * S + x] += (a + (b - a) * sy) * amp;
    }
  }
}
function fbm(cells, octaves, seed) {
  const out = new Float32Array(S * S);
  let amp = 1, sum = 0;
  for (let o = 0; o < octaves; o++) {
    octave(out, cells << o, amp, seed + o);
    sum += amp;
    amp *= 0.55;
  }
  // stretch to use the whole 0..1 range
  for (let i = 0; i < out.length; i++) out[i] = clamp01((out[i] / sum - 0.5) * 1.9 + 0.5);
  return out;
}
// cells of stones or cracked earth: distance to the nearest cell edge, and a tone per cell
function cells(n, seed) {
  const px = new Float32Array(n * n), py = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) {
    px[i] = 0.15 + 0.7 * rnd(i, 1, seed);
    py[i] = 0.15 + 0.7 * rnd(i, 2, seed);
  }
  const edge = new Float32Array(S * S), tone = new Float32Array(S * S);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const fx = (x / S) * n, fy = (y / S) * n, cx = fx | 0, cy = fy | 0;
      let d1 = 9, d2 = 9, id = 0;
      for (let j = -1; j <= 1; j++)
        for (let i = -1; i <= 1; i++) {
          const k = ((cy + j + n) % n) * n + ((cx + i + n) % n);
          const dx = cx + i + px[k] - fx, dy = cy + j + py[k] - fy;
          const d = dx * dx + dy * dy;
          if (d < d1) (d2 = d1), (d1 = d), (id = k);
          else if (d < d2) d2 = d;
        }
      edge[y * S + x] = Math.sqrt(d2) - Math.sqrt(d1);
      tone[y * S + x] = rnd(id, 7, seed);
    }
  return { edge, tone };
}

function dataTexture(data, srgb) {
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}
const rgb = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};

// colour map (alpha = height) and slope map (dh/dx, dh/dz in r, g) from a per-pixel recipe
function bake(recipe, relief) {
  const h = new Float32Array(S * S);
  const col = new Uint8Array(S * S * 4);
  const c = [0, 0, 0];
  for (let i = 0; i < S * S; i++) {
    h[i] = recipe(i, i % S, (i / S) | 0, c);
    col[i * 4] = clamp01(c[0] / 255) * 255;
    col[i * 4 + 1] = clamp01(c[1] / 255) * 255;
    col[i * 4 + 2] = clamp01(c[2] / 255) * 255;
    col[i * 4 + 3] = clamp01(h[i]) * 255;
  }
  const slope = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const dx = h[y * S + ((x + 1) % S)] - h[y * S + ((x + S - 1) % S)];
      const dy = h[((y + 1) % S) * S + x] - h[((y + S - 1) % S) * S + x];
      slope[i * 4] = clamp01(dx * relief + 0.5) * 255;
      slope[i * 4 + 1] = clamp01(dy * relief + 0.5) * 255;
      slope[i * 4 + 3] = 255;
    }
  return { map: dataTexture(col, true), slope: dataTexture(slope, false) };
}

const mix3 = (out, a, b, k) => {
  for (let i = 0; i < 3; i++) out[i] = a[i] + (b[i] - a[i]) * k;
};
const toward = (out, b, k) => {
  for (let i = 0; i < 3; i++) out[i] += (b[i] - out[i]) * k;
};
const ss = (a, b, v) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// 1 at `lo` and below, 0 at `hi` and above (smoothstep with its edges in the defined order)
const falls = (hi, lo, x) => smoothstep(lo, hi, x).oneMinus();

// ---------------------------------------------------------------------
// the island's surfaces
// ---------------------------------------------------------------------
export function makeSurfaces({ top }) {
  const broad = fbm(4, 4, 11), mid = fbm(12, 4, 23), fine = fbm(48, 3, 37);
  const grain = new Float32Array(S * S);
  for (let i = 0; i < grain.length; i++) grain[i] = rnd(i, 3, 5);
  const slabs = cells(9, 3), gravel = cells(34, 9);

  // a shared noise texture for shaders: broad, mid, fine, grain
  const nd = new Uint8Array(S * S * 4);
  for (let i = 0; i < S * S; i++) {
    nd[i * 4] = broad[i] * 255;
    nd[i * 4 + 1] = mid[i] * 255;
    nd[i * 4 + 2] = fine[i] * 255;
    nd[i * 4 + 3] = grain[i] * 255;
  }
  const noise = dataTexture(nd, false);

  const P = Object.fromEntries(
    Object.entries({
      grassD: '#44682a', grass: '#6c9236', grassL: '#9dba52', dry: '#a99a55',
      moss: '#3f5a29', mossL: '#66803a', litter: '#66502f', litterD: '#33281a',
      soil: '#7b5b33', straw: '#c3a057', strawL: '#dcc27f',
      clayD: '#7c3c22', clay: '#ab5a36', clayL: '#cc8559',
      rockD: '#50555a', rock: '#7c8184', rockL: '#a6a8a5', dust: '#94897a',
      duneD: '#bf965d', dune: '#dab87e', duneL: '#eed7a6',
      sandD: '#a98a58', sand: '#c4a570', sandL: '#d8bf8e', shell: '#f6ecd8',
      dirtD: '#5a4128', dirt: '#83623e', dirtL: '#a88760',
    }).map(([k, v]) => [k, rgb(v)]),
  );
  const TAU = Math.PI * 2;
  const recipes = {
    // meadow: clumps of deeper and sun-bleached grass, blades, a little bare earth
    pasture: [(i, x, y, c) => {
      const b = broad[i], m = mid[i], f = fine[i], g = grain[i];
      mix3(c, P.grassD, P.grass, clamp01(m * 0.7 + f * 0.6));
      toward(c, P.grassL, ss(0.45, 0.95, b * 0.5 + f * 0.6) * 0.75);
      toward(c, P.dry, ss(0.66, 0.92, b) * 0.5);
      toward(c, g > 0.5 ? P.grassL : P.grassD, Math.abs(g - 0.5) * 0.5);
      return f * 0.6 + m * 0.25 + g * 0.18;
    }, 1.5],
    // woodland floor: moss, and leaf litter where the canopy is thick
    forest: [(i, x, y, c) => {
      const m = mid[i], f = fine[i], g = grain[i];
      mix3(c, P.moss, P.mossL, f * 0.8 + g * 0.2);
      toward(c, P.litter, ss(0.5, 0.8, m * 0.7 + f * 0.35) * 0.75);
      toward(c, P.litterD, ss(0.55, 0.1, f) * 0.6);
      if (g > 0.965) toward(c, P.dry, 0.55);
      return f * 0.7 + g * 0.25;
    }, 1.6],
    // stubble and tilled soil under the wheat
    fields: [(i, x, y, c) => {
      const m = mid[i], f = fine[i], g = grain[i];
      const furrow = 0.5 + 0.5 * Math.sin((y / S) * TAU * 18 + m * 1.6);
      mix3(c, P.soil, P.straw, clamp01(furrow * 0.6 + f * 0.55));
      toward(c, P.strawL, ss(0.6, 1, g * 0.6 + f * 0.5) * 0.6);
      return furrow * 0.45 + f * 0.35 + g * 0.15;
    }, 1.8],
    // sun-baked clay, cracked into plates
    clay: [(i, x, y, c) => {
      const m = mid[i], f = fine[i], crack = ss(0.0, 0.09, slabs.edge[i] + (f - 0.5) * 0.05);
      mix3(c, P.clay, P.clayL, clamp01(m * 0.6 + slabs.tone[i] * 0.35 + (f - 0.5) * 0.4));
      toward(c, P.clayD, (1 - crack) * 0.8);
      toward(c, P.clayD, ss(0.6, 0.2, m) * 0.35);
      return crack * 0.55 + f * 0.3 + grain[i] * 0.08;
    }, 1.7],
    // broken stone: gravel and dust between worn slabs
    quarry: [(i, x, y, c) => {
      const b = broad[i], m = mid[i], f = fine[i];
      const stones = ss(0.02, 0.2, gravel.edge[i]);
      mix3(c, P.rockD, P.rock, clamp01(gravel.tone[i] * 0.55 + f * 0.6));
      toward(c, P.rockL, ss(0.55, 0.95, gravel.tone[i] * 0.6 + m * 0.5) * 0.7);
      const dust = ss(0.35, 0.65, b * 0.55 + m * 0.5); // drifts of grit bury most of the stones
      toward(c, P.rockD, (1 - stones) * 0.5);
      toward(c, P.dust, dust * 0.8);
      toward(c, f > 0.5 ? P.rockL : P.rockD, Math.abs(f - 0.5) * 0.7);
      return stones * (0.35 + gravel.tone[i] * 0.35) * (1 - dust * 0.8) + f * 0.35;
    }, 1.6],
    // wind-rippled dunes
    desert: [(i, x, y, c) => {
      const b = broad[i], f = fine[i];
      const rip = 0.5 + 0.5 * Math.sin((y / S) * TAU * 16 + Math.sin((x / S) * TAU) * 1.4 + b * 7);
      mix3(c, P.dune, P.duneL, clamp01(rip * 0.6 + f * 0.4));
      toward(c, P.duneD, ss(0.4, 0, rip) * 0.45);
      toward(c, P.duneD, (grain[i] - 0.5) * 0.25);
      return rip * 0.6 + f * 0.15;
    }, 2.4],
    beach: [(i, x, y, c) => {
      const b = broad[i], m = mid[i], f = fine[i], g = grain[i];
      mix3(c, P.sand, P.sandL, clamp01(m * 0.6 + f * 0.4));
      toward(c, P.sandD, ss(0.5, 0.15, b * 0.5 + f * 0.5) * 0.6);
      if (g > 0.988) toward(c, P.shell, 0.8);
      else if (g < 0.014) toward(c, P.dirt, 0.7);
      return m * 0.6 + f * 0.35 + g * 0.1;
    }, 1.6],
    // trodden earth: the lanes between the lots
    dirt: [(i, x, y, c) => {
      const m = mid[i], f = fine[i], pebble = gravel.tone[i] > 0.86 ? ss(0.05, 0.2, gravel.edge[i]) : 0;
      mix3(c, P.dirtD, P.dirt, clamp01(m * 0.6 + f * 0.6));
      toward(c, P.dirtL, ss(0.55, 0.95, f * 0.6 + m * 0.45) * 0.7);
      toward(c, P.rockL, pebble * 0.6);
      return f * 0.5 + pebble * 0.4 + grain[i] * 0.1;
    }, 1.6],
  };
  const baked = Object.fromEntries(Object.entries(recipes).map(([k, [fn, relief]]) => [k, bake(fn, relief)]));

  // where things stand, the ground is darker: painted per island by setShade()
  const shadeCanvas = document.createElement('canvas');
  shadeCanvas.width = shadeCanvas.height = 1024;
  const sg = shadeCanvas.getContext('2d');
  sg.fillStyle = '#fff';
  sg.fillRect(0, 0, 1024, 1024);
  const shadeTex = new THREE.CanvasTexture(shadeCanvas);
  shadeTex.flipY = false;
  shadeTex.anisotropy = 4;
  const shadeSize = uniform(12);
  const shadeAt = texture(shadeTex, positionWorld.xz.div(shadeSize).add(0.5)).r;
  function setShade(spots, size, lots) {
    shadeSize.value = size;
    const k = 1024 / size;
    sg.globalCompositeOperation = 'source-over';
    sg.fillStyle = '#fff';
    sg.fillRect(0, 0, 1024, 1024);
    sg.globalCompositeOperation = 'multiply';
    const blob = ({ x, z, r, a }) => {
      const cx = (x + size / 2) * k, cy = (z + size / 2) * k, rr = Math.max(2, r * k);
      const gr = sg.createRadialGradient(cx, cy, rr * 0.15, cx, cy, rr);
      const v = Math.round(255 * (1 - a));
      gr.addColorStop(0, `rgb(${v},${v},${v})`);
      gr.addColorStop(1, '#fff');
      sg.fillStyle = gr;
      sg.fillRect(cx - rr, cy - rr, rr * 2, rr * 2);
    };
    // the lots stand a step above the sand, which darkens round their feet but not on top
    for (const q of lots) blob({ x: q.x, z: q.z, r: 1.3, a: 0.75 });
    sg.globalCompositeOperation = 'source-over';
    sg.fillStyle = '#fff';
    for (const q of lots) {
      sg.beginPath();
      for (let i = 0; i < 6; i++) sg.lineTo((q.x + Math.cos(((60 * i - 30) * Math.PI) / 180) * 1.01 + size / 2) * k, (q.z + Math.sin(((60 * i - 30) * Math.PI) / 180) * 1.01 + size / 2) * k);
      sg.fill();
    }
    sg.globalCompositeOperation = 'multiply';
    spots.forEach(blob);
    shadeTex.needsUpdate = true;
  }

  // view-space normal of near-level ground tilted by a slope texture sample
  const tilt = (slope, k) => transformNormalToView(normalLocal.add(vec3(slope.x.negate(), 0, slope.y.negate()).mul(k)).normalize());
  const slopeOf = (tex, uv) => texture(tex, uv).rg.sub(0.5).mul(2);

  // ---------- tile tops ----------
  // cap edge is 0.827 from the centre; the outer band wears away to a trodden dirt lane
  const p = positionLocal;
  const hexDist = max(abs(p.x), max(abs(p.x.mul(0.5).add(p.z.mul(0.8660254))), abs(p.x.mul(0.5).sub(p.z.mul(0.8660254)))));
  const guv = positionWorld.xz.mul(0.58);
  const nBroad = texture(noise, positionWorld.xz.mul(0.083));
  const nMid = texture(noise, positionWorld.xz.mul(0.9));
  const lane = smoothstep(0.7, 0.81, hexDist.add(nMid.g.sub(0.5).mul(0.2)).add(nMid.b.sub(0.5).mul(0.07)));
  function terrain(t) {
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0, emissive: '#000000' });
    const a = texture(baked[t].map, guv), d = texture(baked.dirt.map, guv.mul(1.3));
    const sA = slopeOf(baked[t].slope, guv), sD = slopeOf(baked.dirt.slope, guv.mul(1.3));
    const varied = a.rgb.mul(nBroad.r.mul(0.34).add(0.85));
    // sand and gravel lots wear to a lane of their own colour rather than brown earth
    const own = { desert: 0.8, quarry: 0.45, clay: 0.45 }[t] || 0;
    m.colorNode = mix(varied, mix(d.rgb, varied.mul(0.82), own), lane).mul(shadeAt).mul(materialColor);
    m.normalNode = tilt(mix(sA, sD, lane), 0.75);
    return m;
  }

  // ---------- tile sides: turf edge, topsoil, clay, stones ----------
  const rimTint = { forest: '#4a4a26', pasture: '#6d7a35', fields: '#97773f', clay: '#94502f', quarry: '#77756f', desert: '#c6a26a' };
  function side(t) {
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 });
    const w = positionWorld;
    const suv = vec2(w.x.add(w.z.mul(0.7)).mul(0.9), w.y.mul(1.6));
    const n = texture(noise, suv), d = texture(baked.dirt.map, suv.mul(1.2));
    const h = w.y.add(n.g.sub(0.5).mul(0.05));
    const tint = new THREE.Color(rimTint[t]);
    const soil = d.rgb.mul(mix(vec3(1.05, 0.92, 0.78), vec3(0.72, 0.62, 0.52), smoothstep(0.17, 0.25, h)));
    m.colorNode = mix(soil, vec3(tint.r, tint.g, tint.b).mul(n.b.mul(0.6).add(0.7)), smoothstep(top - 0.055, top - 0.02, h)).mul(smoothstep(0.08, 0.2, w.y).mul(0.45).add(0.55));
    return m;
  }

  // ---------- beach ----------
  const beach = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
  {
    const buv = positionWorld.xz.mul(0.5);
    const c = texture(baked.beach.map, buv);
    const wetLine = positionWorld.y.add(nMid.g.sub(0.5).mul(0.03));
    const wet = falls(0.052, 0.018, wetLine);
    beach.colorNode = c.rgb.mul(nBroad.r.mul(0.22).add(0.9)).mul(mix(vec3(1), vec3(0.5, 0.45, 0.4), wet)).mul(shadeAt);
    beach.roughnessNode = mix(float(0.96), float(0.38), wet);
    beach.normalNode = tilt(slopeOf(baked.beach.slope, buv), wet.oneMinus().mul(0.55).add(0.1));
  }

  // ---------- sea ----------
  // The mesh carries the water's depth at each vertex. Shallows are clear over the sand, then
  // turquoise, then deep blue; wavelets come from two drifting copies of one slope texture and
  // foam rolls in along the shore.
  const time = uniform(0);
  const waves = bake((i) => mid[i] * 0.65 + fine[i] * 0.35, 1.1).slope;
  const sea = new THREE.MeshStandardNodeMaterial({ transparent: true, metalness: 0 });
  {
    const w = positionWorld.xz;
    const depth = attribute('depth', 'float');
    const s1 = slopeOf(waves, w.mul(0.21).add(vec2(time.mul(0.011), time.mul(0.007))));
    const s2 = slopeOf(waves, w.mul(0.47).add(vec2(time.mul(-0.016), time.mul(0.013))));
    const far = smoothstep(8, 40, w.length());
    const slope = s1.add(s2.mul(0.8));
    const n1 = texture(noise, w.mul(0.33).add(vec2(time.mul(0.008), 0)));
    const n2 = texture(noise, w.mul(1.1).sub(vec2(0, time.mul(0.01))));
    const patch = n1.r.sub(0.5);
    const d = depth.add(patch.mul(depth.min(0.5)).mul(0.5));
    const shallow = vec3(0.21, 0.6, 0.52), middle = vec3(0.028, 0.27, 0.33), deep = vec3(0.006, 0.075, 0.15);
    const body = mix(mix(shallow, middle, smoothstep(0.02, 0.45, d)), deep, smoothstep(0.4, 2.2, d));
    // foam: a restless edge where the water meets the sand, and broken lines rolling in
    const roll = sin(depth.mul(62).add(time.mul(0.9)).add(n1.g.mul(9))).mul(0.5).add(0.5);
    const lines = smoothstep(0.8, 0.98, roll).mul(falls(0.17, 0.03, depth)).mul(smoothstep(0.38, 0.62, n2.g));
    const lip = falls(0.022, 0.0, depth.add(n2.g.sub(0.5).mul(0.02)).add(sin(time.mul(0.7).add(n1.g.mul(8))).mul(0.005)));
    const foam = max(lines.mul(0.75), lip.mul(n2.b.mul(0.5).add(0.5))).clamp(0, 1);
    sea.colorNode = mix(body, vec3(0.92, 0.96, 0.96), foam);
    sea.opacityNode = max(smoothstep(-0.004, 0.05, depth).mul(0.4).add(smoothstep(0.03, 0.34, depth).mul(0.4)).add(smoothstep(0.3, 1, depth).mul(0.2)), foam.mul(0.9));
    sea.roughnessNode = mix(mix(float(0.1), float(0.32), far), float(0.8), foam);
    sea.normalNode = transformNormalToView(vec3(slope.x.negate(), 1, slope.y.negate()).mul(vec3(far.oneMinus().mul(0.16).add(0.05), 1, far.oneMinus().mul(0.16).add(0.05))).normalize());
  }

  // ---------- timber, siding and shingles ----------
  // Painted by position on the piece, so the same plain boxes read as built from boards.
  const grainAt = (uv) => texture(noise, uv);
  // sawn boards along x: grain, and gaps between planks across z
  function planks(color, { width = 0.05, axis = 'x', wear = 0.25 } = {}) {
    const m = new THREE.MeshStandardNodeMaterial({ color, roughness: 0.85, metalness: 0 });
    const along = axis === 'x' ? p.x : p.z, across = axis === 'x' ? p.z : p.x;
    const row = across.div(width);
    const id = floor(row);
    const g = grainAt(vec2(along.mul(0.8).add(id.mul(0.37)), across.add(p.y).mul(9)));
    const gap = smoothstep(0.0, 0.1, fract(row)).mul(falls(1.0, 0.9, fract(row)));
    m.colorNode = materialColor.mul(g.g.mul(0.55).add(0.68)).mul(hash(id.add(50)).mul(wear).add(1 - wear / 2)).mul(gap.mul(0.5).add(0.5));
    return m;
  }
  // a painted, weathered board wall: 'lap' = horizontal clapboards, 'batten' = upright barn boards
  function siding(color, kind) {
    const m = new THREE.MeshStandardNodeMaterial({ color, roughness: 0.72, metalness: 0 });
    const lap = kind === 'lap';
    const row = lap ? p.y.div(0.0185) : p.x.add(p.z).div(0.024);
    const f = fract(row), id = floor(row);
    const uv = lap ? vec2(p.x.add(p.z).mul(1.4), p.y.mul(12)) : vec2(p.x.add(p.z).mul(12), p.y.mul(1.4));
    const n = grainAt(uv);
    const line = lap ? smoothstep(0.0, 0.16, f).mul(0.45).add(0.55).mul(f.mul(-0.12).add(1.06)) : smoothstep(0.0, 0.1, f).mul(falls(1.0, 0.9, f)).mul(0.4).add(0.6);
    const worn = smoothstep(0.76, 0.94, n.g.add(n.b.mul(0.25)).sub(0.08)).mul(0.4);
    const paint = materialColor.mul(hash(id.add(20)).mul(0.14).add(0.9)).mul(n.b.mul(0.2).add(0.88));
    m.colorNode = mix(paint, vec3(0.36, 0.27, 0.18), worn).mul(line).mul(smoothstep(-0.02, 0.07, p.y).mul(0.3).add(0.7));
    return m;
  }
  // overlapping shingles: rows down the slope, staggered, each its own shade
  function shingles(color) {
    const m = new THREE.MeshStandardNodeMaterial({ color, roughness: 0.88, metalness: 0 });
    const row = p.y.div(0.0165), rid = floor(row), rf = fract(row);
    const colm = p.z.div(0.026).add(rid.mul(0.5));
    const cid = floor(colm), cf = fract(colm);
    const shade = hash(rid.mul(37).add(cid).add(400)).mul(0.42).add(0.74);
    const edge = smoothstep(0.0, 0.22, rf).mul(0.45).add(0.55).mul(smoothstep(0.0, 0.1, cf).mul(0.3).add(0.7));
    m.colorNode = materialColor.mul(shade).mul(edge).mul(grainAt(vec2(p.z, p.x).mul(5)).b.mul(0.3).add(0.85));
    return m;
  }
  // a painted timber rail: colour first, bare wood showing only where it has rubbed
  function paintedLog(color) {
    const m = new THREE.MeshStandardNodeMaterial({ color, roughness: 0.62, metalness: 0 });
    const n = grainAt(vec2(p.x.mul(0.9).add(positionWorld.x.mul(0.31)), p.z.add(p.y).mul(6).add(positionWorld.z.mul(0.23))));
    const rub = smoothstep(0.7, 0.86, n.g).mul(0.6);
    const seam = smoothstep(0.0, 0.006, abs(p.z)).mul(0.45).add(0.55);
    m.colorNode = mix(materialColor.mul(n.b.mul(0.3).add(0.82)), vec3(0.4, 0.28, 0.17), rub).mul(seam);
    return m;
  }
  function stone(color) {
    const m = new THREE.MeshStandardNodeMaterial({ color, roughness: 0.95, metalness: 0 });
    const rid = floor(p.y.div(0.016)), cid = floor(p.x.add(p.z).div(0.03).add(rid.mul(0.5)));
    m.colorNode = materialColor.mul(hash(rid.mul(31).add(cid).add(300)).mul(0.5).add(0.68)).mul(grainAt(vec2(p.x.add(p.z), p.y).mul(6)).b.mul(0.4).add(0.8));
    return m;
  }

  // Rock faces: the vertex colours carry slope, moss and snow; grain and cracks are projected
  // from the sides and from above so cliffs don't smear.
  function rockFace() {
    const m = new THREE.MeshStandardNodeMaterial({ vertexColors: true, flatShading: true, roughness: 0.94, metalness: 0 });
    const w = positionWorld;
    const a = grainAt(vec2(w.x.add(w.z.mul(0.6)).mul(1.9), w.y.mul(1.5))), b = grainAt(w.xz.mul(1.7));
    m.colorNode = materialColor.mul(a.g.mul(0.45).add(a.b.mul(0.35)).add(b.g.mul(0.35)).add(0.42));
    return m;
  }

  // ---------- plants ----------
  // Leaf cards keep the normals of the crown they belong to on both faces (three would flip them
  // on the back), so a tree shades as one soft round mass. Tops lean a little in the wind.
  const bend = (amount) => {
    const h = max(positionLocal.y.sub(top), 0);
    const gust = sin(time.mul(1.3).add(positionLocal.x.mul(1.7)).add(positionLocal.z.mul(1.1))).add(sin(time.mul(2.9).add(positionLocal.x.mul(5)).add(positionLocal.z.mul(4))).mul(0.35));
    return positionLocal.add(vec3(1, 0, 0.45).mul(gust.mul(h).mul(amount)));
  };
  function foliage(atlas) {
    const m = new THREE.MeshStandardNodeMaterial({ map: atlas, vertexColors: true, alphaTest: 0.36, side: THREE.DoubleSide, roughness: 0.9, metalness: 0 });
    m.normalNode = normalViewGeometry.normalize();
    m.positionNode = bend(0.022);
    return m;
  }
  function grassy() {
    const m = new THREE.MeshStandardNodeMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.9, metalness: 0 });
    m.positionNode = bend(0.09);
    return m;
  }

  return {
    terrain, side, beach, sea, time, setShade, planks, siding, shingles, paintedLog, stone, rockFace, foliage, grassy,
    dispose() {
      for (const b of Object.values(baked)) (b.map.dispose(), b.slope.dispose());
      waves.dispose();
      noise.dispose();
      shadeTex.dispose();
    },
  };
}

// ---------------------------------------------------------------------
// shape of the shore
// ---------------------------------------------------------------------
// Distance of the waterline from the centre at angle `a` (in units before the island is
// stretched): never a clean circle, with a small sandy point where the dice land.
export function coastAt(a) {
  const point = Math.atan2(Math.sin(a - 0.64), Math.cos(a - 0.64));
  return 4.96 + 0.07 * Math.sin(a * 3 + 0.6) + 0.055 * Math.sin(a * 5 + 2.1) + 0.035 * Math.sin(a * 11 + 0.3) + 0.018 * Math.sin(a * 23 + 1.7) + 0.38 * Math.exp(-((point / 0.24) ** 2));
}
const CREST = 0.6; // width of the sloping beach above the water
// ground height at (r, a): level sand, falling away faster and faster into the sea
export function shoreHeight(r, a, base) {
  const t = Math.max(0, (r - (coastAt(a) - CREST)) / CREST);
  return t < 1 ? base * (1 - t ** 1.6) : -base * (t - 1) * (1.6 + (t - 1) * 1.1);
}

// a polar sheet: rings of `radii(a)[i]` around the island, `y(r, a)` high, stretched by rx, rz
function sheet(rings, segs, radius, y, rx, rz, depth) {
  const pos = [], dep = [], idx = [];
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * Math.PI * 2, r = radius(i, a);
      pos.push(Math.cos(a) * r * rx, y(r, a), Math.sin(a) * r * rz);
      if (depth) dep.push(depth(r, a));
      if (i) {
        const k = (j + 1) % segs, p0 = (i - 1) * segs, p1 = i * segs;
        idx.push(p0 + j, p0 + k, p1 + j, p0 + k, p1 + k, p1 + j);
      }
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  if (depth) g.setAttribute('depth', new THREE.Float32BufferAttribute(dep, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
export function beachGeometry(rx, rz, base) {
  const rings = 26;
  return sheet(rings, 200, (i, a) => {
    if (i < 4) return [0.01, 2, 3.4, 4.1][i];
    if (i === rings - 1) return coastAt(a) + 6;
    return coastAt(a) - CREST + ((i - 4) / (rings - 6)) * 1.9;
    // it levels out into a shelf, so there is always seabed behind the clear water
  }, (r, a) => Math.max(-0.42, shoreHeight(r, a, base)), rx, rz);
}
export function seaGeometry(rx, rz, base) {
  const rings = 34;
  return sheet(rings, 200, (i, a) => {
    const c = coastAt(a) - 0.12;
    return i < 22 ? c + (i / 21) ** 1.5 * 2.4 : c + 2.4 + ((i - 21) / 12) ** 2.4 * 58;
  }, () => 0, rx, rz, (r, a) => Math.min(6, -shoreHeight(r, a, base)));
}

// ---------------------------------------------------------------------
// sky light
// ---------------------------------------------------------------------
// The open sky the island reflects and is lit by: deep blue overhead, bright haze round the
// horizon, a broad glow about the sun and a few soft clouds; sunlit sea below.
export function skyScene(sunDir) {
  const s = new THREE.Scene();
  const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide });
  const d = positionLocal.normalize();
  const up = d.y.clamp(0, 1);
  const zenith = vec3(0.13, 0.32, 0.72), horizon = vec3(0.95, 1.08, 1.2), ground = vec3(0.2, 0.24, 0.22);
  const sd = sunDir.clone().normalize();
  const glow = max(dot(d, vec3(sd.x, sd.y, sd.z)), 0);
  const cloud = smoothstep(0.35, 0.9, sin(d.x.mul(5.1).add(d.z.mul(3.3))).mul(sin(d.z.mul(6.7).sub(d.x.mul(2.2)))).add(sin(d.x.mul(11).add(d.z.mul(9))).mul(0.3))).mul(smoothstep(0.1, 0.35, up));
  const sky = mix(horizon, zenith, up.pow(0.55)).add(vec3(1.5, 1.2, 0.8).mul(glow.pow(24))).add(vec3(0.5, 0.42, 0.3).mul(glow.pow(5)));
  m.colorNode = mix(ground, mix(sky, vec3(1.25, 1.25, 1.25), cloud.mul(0.45)), step(0, d.y));
  s.add(new THREE.Mesh(new THREE.SphereGeometry(10, 48, 32), m));
  return s;
}
