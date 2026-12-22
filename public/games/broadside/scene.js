// Broadside 3D sea (three.js r187). Everything is modelled in code: a wind-blown ocean (sea.js)
// under a physically based sky with drifting clouds, two charts marked out on the water with float
// lines and buoys, a fleet of warships (ships.js), shells that arc in, plumes of white water on a
// miss, fireballs that boil into black smoke on a hit, scorched decks, ships that heel over and
// settle in an oil slick, weathered islands with surf, a lighthouse and gulls. Bloom makes
// fire and lights glow. The enemy grid sits to the north, your own fleet to the south. "Low"
// quality drops reflections and bloom.
// Renders with WebGPURenderer, which falls back to WebGL 2 by itself where WebGPU is missing.
import * as THREE from '../../vendor/three/three.webgpu.min.js';
import { pass, context, renderOutput, rangeFogFactor, vec2, vec3, vec4, uniform, uv, texture, time, mix, smoothstep } from '../../vendor/three/three.tsl.min.js';
import { mergeGeometries } from '../../vendor/three/addons/utils/BufferGeometryUtils.js';
import { SkyMesh } from '../../vendor/three/addons/objects/SkyMesh.js';
import { bloom } from '../../vendor/three/addons/tsl/display/BloomNode.js';
import { SHIPS, shipCells, COLS } from './engine.js';
import { std, seeded, valueNoise, fbm, canvasTexture, pixelTexture, share, disposeTree, lerp, smooth, clamp01 } from './kit.js';
import { Sea, waveTexture, foamLace } from './sea.js';
import { buildShip, MAT } from './ships.js';

export const FLEET_COLORS = ['#2f6fd6', '#c8372d'];
const OVERLAY = 1; // render layer the water's reflection camera doesn't see

const ease = {
  out: (t) => 1 - (1 - t) ** 3,
  inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
};
const glowTexture = (inner, outer) =>
  canvasTexture(128, 128, (g, w) => {
    const gr = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
    gr.addColorStop(0, inner);
    gr.addColorStop(0.4, outer);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, w, w);
  });
// A billow of smoke or steam: ragged edges, lit from the upper left like everything else.
const puffTexture = (seed) => {
  const noise = valueNoise(seed, 32);
  const body = (u, v) => {
    const d = Math.hypot(u - 0.5, v - 0.5) * 2;
    return smooth(1, 0.15, d + (fbm(noise, u * 5, v * 5, 4) - 0.5) * 1.1);
  };
  return pixelTexture(128, 128, (u, v) => {
    const a = body(u, v);
    const light = clamp01(0.66 + (a - body(u - 0.07, v - 0.09)) * 0.9 + (0.5 - v) * 0.35);
    return [light, light, light, a * clamp01((1 - Math.hypot(u - 0.5, v - 0.5) * 2) * 4) * 0.92];
  });
};
// A tongue of flame: broad and solid at the foot, torn and pointed at the top.
const flameTexture = (seed) => {
  const noise = valueNoise(seed, 32);
  return pixelTexture(96, 128, (u, v) => {
    const up = 1 - v;
    const sway = (noise(up * 4, 2.5) - 0.5) * 0.3 * up;
    const wide = 0.4 * (1 - up) ** 0.6 * smooth(-0.05, 0.22, up) + 0.02;
    const d = Math.abs(u - 0.5 - sway) / wide + (fbm(noise, u * 7, v * 5, 3) - 0.5) * (0.6 + up);
    const a = smooth(1, 0.25, d) * smooth(0, 0.1, up) * smooth(1, 0.85, up);
    return [1, 0.72 + 0.28 * a, 0.5 + 0.5 * a * a, a];
  });
};
// Flung water: a loose cloud of droplets.
const sprayTexture = () => {
  const noise = valueNoise(51, 64), fine = valueNoise(52, 64);
  return pixelTexture(128, 128, (u, v) => {
    const d = Math.hypot(u - 0.5, v - 0.5) * 2;
    const drops = smooth(0.56, 0.8, noise(u * 30, v * 30)) * 0.5 + smooth(0.62, 0.85, fine(u * 63, v * 63)) * 0.6;
    return [0.93, 0.97, 1, clamp01(drops * 0.7 + smooth(0.9, 0, d) * 0.4) * smooth(1, 0.1, d + (noise(u * 6, v * 6) - 0.5) * 0.7)];
  });
};
// A column of white water: streaks that fray toward the top.
const plumeTexture = () => {
  const noise = valueNoise(61, 64);
  return pixelTexture(128, 256, (u, v) => {
    const up = 1 - v;
    const wide = 0.16 + 0.26 * up ** 0.8;
    const streak = fbm(noise, u * 18, v * 5, 4);
    const d = Math.abs(u - 0.5) / wide + (streak - 0.5) * (0.5 + up * 1.3);
    const a = smooth(1.05, 0.35, d) * smooth(1, 0.6, up + (streak - 0.5) * 0.7) * smooth(0.04, 0.4, up);
    const light = 0.72 + 0.28 * smooth(0.75, 0.25, u) + (streak - 0.5) * 0.25;
    return [light * 0.95, light * 0.98, light, a * 0.95];
  });
};
// Churned water left on the surface: a broken ring of foam.
const surgeTexture = () => {
  const noise = valueNoise(71, 64);
  return pixelTexture(256, 256, (u, v) => {
    const d = Math.hypot(u - 0.5, v - 0.5) * 2;
    const n = 1 - Math.abs(fbm(noise, u * 12, v * 12, 3) - 0.5) * 9; // thin threads
    const band = smooth(0.3, 0.68, d) * smooth(0.98, 0.72, d);
    return [0.9, 0.95, 0.97, clamp01(n * 0.9 + 0.12) * band + clamp01(n) * smooth(0.75, 0.1, d) * 0.45];
  });
};
// a soft bright ring that fades to nothing inside and out (shockwaves)
const ringTexture = () =>
  canvasTexture(256, 256, (g, w) => {
    const gr = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
    gr.addColorStop(0, 'rgba(255,255,255,0)');
    gr.addColorStop(0.62, 'rgba(255,255,255,0)');
    gr.addColorStop(0.82, 'rgba(255,255,255,0.9)');
    gr.addColorStop(0.9, 'rgba(255,255,255,0.35)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, w, w);
  });
// a burn mark: charred middle, scorched brown edge, ragged and soft
const burnTexture = () =>
  canvasTexture(256, 256, (g, w) => {
    const r = seeded(31);
    for (let k = 0; k < 26; k++) {
      const a = r() * 6.28, d = r() * w * 0.2;
      const x = w / 2 + Math.cos(a) * d, y = w / 2 + Math.sin(a) * d, rad = w * (0.12 + r() * 0.2);
      const gr = g.createRadialGradient(x, y, 0, x, y, rad);
      gr.addColorStop(0, 'rgba(12,8,6,0.55)');
      gr.addColorStop(0.6, 'rgba(45,25,12,0.3)');
      gr.addColorStop(1, 'rgba(60,35,15,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, w, w);
    }
  });
// a spreading oil slick: dark, with a faint rainbow sheen round the edge
const oilTexture = () =>
  canvasTexture(256, 256, (g, w) => {
    const r = seeded(77);
    for (let k = 0; k < 18; k++) {
      const x = w / 2 + (r() - 0.5) * w * 0.4, y = w / 2 + (r() - 0.5) * w * 0.4, rad = w * (0.18 + r() * 0.18);
      const gr = g.createRadialGradient(x, y, 0, x, y, rad);
      gr.addColorStop(0, 'rgba(8,10,12,0.5)');
      gr.addColorStop(0.7, 'rgba(20,24,30,0.35)');
      gr.addColorStop(0.85, `hsla(${Math.floor(r() * 360)},50%,40%,0.05)`);
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, w, w);
    }
  });
function labelTexture(text, color = '#ffffff') {
  return canvasTexture(128, 128, (g, w) => {
    g.font = '800 72px Inter, Arial, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 10;
    g.strokeStyle = 'rgba(5,25,45,0.55)';
    g.strokeText(text, w / 2, w / 2 + 4);
    g.fillStyle = color;
    g.fillText(text, w / 2, w / 2 + 4);
  });
}

// A chart laid on the water: faintly checkered squares tinted by side, crisp anti-aliased grid
// lines (drawn into the texture so they stay thicker than one pixel), little ticks where lines
// cross, and a soft glow round the frame. `pad` squares of margin hold the glow.
function gridTexture(N, pad, mine) {
  const cell = N > 10 ? 72 : 88;
  const size = Math.round((N + pad * 2) * cell);
  const o = pad * cell; // where the grid starts in the texture
  const tint = mine ? [38, 112, 150] : [128, 52, 54];
  const glow = mine ? '150,210,235' : '240,150,125';
  const t = canvasTexture(size, size, (g) => {
    g.clearRect(0, 0, size, size);
    // glow outside the frame
    for (let k = 6; k >= 1; k--) {
      g.strokeStyle = `rgba(${glow},${0.012 * (7 - k)})`;
      g.lineWidth = k * 7;
      g.strokeRect(o, o, N * cell, N * cell);
    }
    g.clearRect(o, o, N * cell, N * cell);
    // squares: a faint checker, darker toward the middle so the edge reads as a shallow rim
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        const d = Math.max(Math.abs(x - (N - 1) / 2), Math.abs(y - (N - 1) / 2)) / (N / 2);
        const a = 0.13 + ((x + y) % 2) * 0.05 + d * 0.04;
        g.fillStyle = `rgba(${tint[0]},${tint[1]},${tint[2]},${a})`;
        g.fillRect(o + x * cell, o + y * cell, cell, cell);
      }
    // grid lines
    g.strokeStyle = 'rgba(220,236,244,0.42)';
    g.lineWidth = 2;
    g.beginPath();
    for (let k = 1; k < N; k++) {
      g.moveTo(o + k * cell, o);
      g.lineTo(o + k * cell, o + N * cell);
      g.moveTo(o, o + k * cell);
      g.lineTo(o + N * cell, o + k * cell);
    }
    g.stroke();
    // little crosses where the lines meet
    g.strokeStyle = 'rgba(240,248,252,0.6)';
    g.lineWidth = 2.5;
    g.beginPath();
    const s = cell * 0.09;
    for (let y = 1; y < N; y++)
      for (let x = 1; x < N; x++) {
        g.moveTo(o + x * cell - s, o + y * cell);
        g.lineTo(o + x * cell + s, o + y * cell);
        g.moveTo(o + x * cell, o + y * cell - s);
        g.lineTo(o + x * cell, o + y * cell + s);
      }
    g.stroke();
    // inner edge
    g.strokeStyle = `rgba(${glow},0.3)`;
    g.lineWidth = 3;
    g.strokeRect(o + 4, o + 4, N * cell - 8, N * cell - 8);
  });
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.anisotropy = 16;
  return t;
}
// a flat square outline of side `s` and line width `w`, lying on the water
function frameGeometry(s, w) {
  const outer = new THREE.Shape();
  outer.moveTo(-s / 2, -s / 2);
  outer.lineTo(s / 2, -s / 2);
  outer.lineTo(s / 2, s / 2);
  outer.lineTo(-s / 2, s / 2);
  outer.closePath();
  const r = s / 2 - w;
  const hole = new THREE.Path();
  hole.moveTo(-r, -r);
  hole.lineTo(-r, r);
  hole.lineTo(r, r);
  hole.lineTo(r, -r);
  hole.closePath();
  outer.holes.push(hole);
  return new THREE.ShapeGeometry(outer).rotateX(-Math.PI / 2);
}

// ---------------------------------------------------------------------
// particles: fire, smoke, spray, flashes (sprites, recycled)
// ---------------------------------------------------------------------
// Colours a flame passes through as it burns out: white-gold, orange, dull red.
const FLAME = [[3.8, 2, 0.6], [3.2, 0.95, 0.12], [0.9, 0.1, 0.01]];
// On Low nothing is tone mapped after blending, so the same flame has to start out redder and dimmer.
const FLAME_LOW = [[1.5, 0.46, 0.05], [1.1, 0.18, 0.01], [0.4, 0.02, 0]];
class Particles {
  constructor(scene) {
    this.scene = scene;
    this.live = [];
    this.flame = FLAME;
    // Each kind has a few drawings of itself, and a pool per drawing, so a recycled sprite keeps
    // its texture and blending (no material rebuild).
    this.kinds = {
      fire: [101, 102, 103].map(flameTexture),
      ball: [111, 112].map(puffTexture), // burning gas in an explosion
      flash: [glowTexture('rgba(255,250,225,1)', 'rgba(255,165,60,0.55)')],
      smoke: [121, 122, 123].map(puffTexture),
      spray: [sprayTexture()],
      plume: [plumeTexture()],
    };
    this.pool = Object.fromEntries(Object.entries(this.kinds).map(([k, v]) => [k, v.map(() => [])]));
  }
  // `stretch` is height over width; `flame` runs through the FLAME colours; `to` is a colour to
  // fade to; `turn` how far the drawing may be rotated.
  spawn(kind, pos, { vel = [0, 0, 0], life = 1, size = [0.3, 0.6], color = 0xffffff, to = null, opacity = 1, gravity = 0, drag = 0, spin = 0, stretch = 1, flame = false, turn = 0.5, fadeIn = 0.12 } = {}) {
    if (this.live.length > 900) return;
    const glows = kind === 'fire' || kind === 'flash' || kind === 'ball';
    const n = Math.floor(Math.random() * this.kinds[kind].length);
    let sp = this.pool[kind][n].pop();
    if (!sp) {
      sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.kinds[kind][n], transparent: true, depthWrite: false, blending: glows ? THREE.AdditiveBlending : THREE.NormalBlending }));
      if (kind === 'plume' || kind === 'fire') sp.center.set(0.5, 0.06); // stands on its foot
      sp.userData = { kind, n };
    }
    const m = sp.material;
    m.color.set(color);
    if (glows && !flame) m.color.multiplyScalar(5); // bright enough to glow
    m.rotation = (Math.random() - 0.5) * 2 * turn;
    m.opacity = 0;
    sp.position.copy(pos);
    sp.scale.set(size[0], size[0] * stretch, 1);
    sp.renderOrder = glows ? 4 : 3;
    this.scene.add(sp);
    this.live.push({ sp, vel: new THREE.Vector3(...vel), life, age: 0, size, opacity, gravity, drag, spin, stretch, flame, fadeIn, from: to == null ? null : m.color.clone(), to: to == null ? null : new THREE.Color(to) });
  }
  update(dt) {
    this.live = this.live.filter((p) => {
      p.age += dt;
      const k = p.age / p.life;
      const m = p.sp.material;
      if (k >= 1) {
        this.scene.remove(p.sp);
        this.pool[p.sp.userData.kind][p.sp.userData.n].push(p.sp);
        return false;
      }
      p.vel.y -= p.gravity * dt;
      if (p.drag) p.vel.multiplyScalar(Math.exp(-p.drag * dt));
      p.sp.position.addScaledVector(p.vel, dt);
      const s = lerp(p.size[0], p.size[1], p.drag ? 1 - (1 - k) ** 2 : k);
      p.sp.scale.set(s, s * p.stretch, 1);
      m.opacity = p.opacity * (k < p.fadeIn ? k / p.fadeIn : 1 - ((k - p.fadeIn) / (1 - p.fadeIn)) ** 1.4);
      m.rotation += p.spin * dt;
      if (p.flame) {
        const i = k < 0.45 ? 0 : 1, f = k < 0.45 ? k / 0.45 : (k - 0.45) / 0.55;
        m.color.setRGB(...[0, 1, 2].map((c) => lerp(this.flame[i][c], this.flame[i + 1][c], f)));
      } else if (p.to) m.color.lerpColors(p.from, p.to, k);
      return true;
    });
  }
}

// Land: a dome worn into ridges and gullies, coloured by height and slope (wet rock and sand at
// the water, scrub above, bare stone where it is steep).
function islandGeometry(s, seed) {
  const noise = valueNoise(seed, 32);
  const rings = 32, around = 96;
  const pos = [], col = [], idx = [];
  const high = (a, r) => {
    const x = Math.cos(a) * r, y = Math.sin(a) * r;
    const coast = 0.72 + 0.34 * fbm(noise, 6 + Math.cos(a) * 1.7, 6 + Math.sin(a) * 1.7, 3);
    const q = r / coast;
    const ridge = 1 - Math.abs(fbm(noise, 9 + x * 2.1, 9 + y * 2.1, 4) - 0.5) * 2.4;
    const dome = Math.max(-0.12, 1 - q ** 1.7);
    return s * 0.5 * (dome * (0.3 + 0.6 * ridge * smooth(1, 0.3, q)) + (fbm(noise, 3 + x * 9, 3 + y * 9, 3) - 0.5) * 0.09 * smooth(1.1, 0.8, q));
  };
  const c = new THREE.Color();
  for (let i = 0; i <= rings; i++)
    for (let j = 0; j < around; j++) {
      const a = (j / around) * Math.PI * 2, r = (i / rings) * 1.12;
      const h = high(a, r);
      pos.push(Math.cos(a) * r * s, h, Math.sin(a) * r * s * 0.72);
      const steep = Math.abs(high(a, r + 0.03) - h) / (0.03 * s) + Math.abs(high(a + 0.05, r) - h) / (0.05 * s * Math.max(r, 0.1));
      const n = fbm(noise, 2 + Math.cos(a) * r * 14, 2 + Math.sin(a) * r * 14, 3);
      const k = h / s;
      if (k < 0.012) c.set('#3a362e');
      else if (k < 0.045) c.set('#8d7f62');
      else c.set(steep + n * 1.1 > 1.3 ? '#67604f' : n > 0.5 ? '#3c4a2a' : '#4b5631');
      c.multiplyScalar(0.7 + n * 0.55);
      col.push(c.r, c.g, c.b);
      if (i < rings) {
        const p = i * around + j, q = i * around + ((j + 1) % around);
        idx.push(p, q, p + around, q, q + around, p + around);
      }
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
// Paint a geometry one colour through its vertices, ready to merge with others.
function tinted(geo, color, x = 0, y = 0, z = 0) {
  const g = (geo.index ? geo.toNonIndexed() : geo).translate(x, y, z);
  const c = new THREE.Color(color);
  g.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: g.attributes.position.count }, () => [c.r, c.g, c.b]).flat(), 3));
  g.deleteAttribute('uv');
  return g;
}
const lathe = (points, seg = 14) => new THREE.LatheGeometry(points.map(([x, y]) => new THREE.Vector2(x, y)), seg);
// A moored can buoy: weedy waterline, painted body, a dark cage and cap on top.
const canBuoy = (paint) =>
  mergeGeometries([
    tinted(lathe([[0.058, -0.06], [0.07, -0.02], [0.072, 0.012]]), '#2a2d22'),
    tinted(lathe([[0.072, 0.012], [0.07, 0.05], [0.045, 0.085], [0.03, 0.09]]), paint),
    tinted(new THREE.CylinderGeometry(0.018, 0.03, 0.055, 8), '#2b3035', 0, 0.115, 0),
    tinted(new THREE.CylinderGeometry(0.024, 0.024, 0.01, 10), paint, 0, 0.147, 0),
  ]);
// The pegs that mark shots: a spar buoy with a ball on its staff, easy to read from high up.
const sparBuoy = (paint) =>
  mergeGeometries([
    tinted(lathe([[0.0005, -0.05], [0.085, -0.03], [0.1, 0.01], [0.092, 0.05], [0.04, 0.075], [0.02, 0.08]], 18), paint),
    tinted(new THREE.TorusGeometry(0.099, 0.012, 6, 20).rotateX(Math.PI / 2), '#23282c', 0, 0.012, 0),
    tinted(new THREE.CylinderGeometry(0.014, 0.02, 0.13, 8), '#30363b', 0, 0.135, 0),
    tinted(new THREE.SphereGeometry(0.05, 14, 10), paint, 0, 0.225, 0),
  ]);

// ---------------------------------------------------------------------
// the scene
// ---------------------------------------------------------------------
// Starts the renderer (asynchronous: WebGPU hands out its device through promises) and builds the
// sea. WebGPU where the browser has a usable adapter, WebGL 2 otherwise. Asking for an adapter
// first lets a browser without one go straight to the WebGL 2 backend instead of through the
// renderer's own fallback (same result, minus a console warning); the renderer still falls back
// by itself if WebGPU fails later in start-up. Rejects when neither is available.
export async function createScene(container, options = {}) {
  let forceWebGL = !navigator.gpu;
  if (!forceWebGL) {
    try {
      forceWebGL = !(await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }));
    } catch {
      forceWebGL = true;
    }
  }
  if (forceWebGL) {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) throw new Error('Neither WebGPU nor WebGL 2 is available');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  const renderer = new THREE.WebGPURenderer({ antialias: true, powerPreference: 'high-performance', forceWebGL });
  try {
    await renderer.init();
  } catch (e) {
    renderer.dispose();
    throw e;
  }
  return buildScene(container, renderer, options);
}

function buildScene(container, renderer, { onCell, onHover, quality = 'high' } = {}) {
  let high = quality !== 'low';
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, high ? 2 : 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.82;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.domElement.className = 'bs-gl';
  container.append(renderer.domElement);

  const scene = new THREE.Scene();
  const fog = new THREE.Fog('#9fb8c8', 38, 210);
  scene.fog = fog;

  // a mid-morning sun low on the viewer's left: long shadows, one bright side and one dark
  const sunDir = new THREE.Vector3(-0.64, 0.52, 0.42).normalize();
  // the sky's clouds drift with TSL's global `time` (seconds since the renderer started)
  const makeSky = () => {
    const sky = new SkyMesh();
    sky.scale.setScalar(900);
    sky.turbidity.value = 2;
    sky.rayleigh.value = 2.1;
    sky.mieCoefficient.value = 0.004;
    sky.mieDirectionalG.value = 0.86;
    sky.sunPosition.value.copy(sunDir);
    sky.cloudCoverage.value = 0.24;
    sky.cloudDensity.value = 0.45;
    sky.cloudScale.value = 0.00028;
    sky.cloudSpeed.value = 0.00004;
    return sky;
  };
  const sky = makeSky();
  // the sky seen behind the boards is a touch deeper than the one that lights them, so the bright
  // horizon doesn't wash the bloom over everything at low camera angles
  sky.material.colorNode = sky.material.colorNode.mul(vec4(0.5, 0.56, 0.62, 1));
  scene.add(sky);
  // light the scene with the sky itself (a second sky, baked once into a PMREM environment map)
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envSky = makeSky();
  envScene.add(envSky);
  const envTarget = pmrem.fromScene(envScene);
  envSky.geometry.dispose();
  envSky.material.dispose();
  scene.environment = envTarget.texture;
  scene.environmentIntensity = 0.12; // the sun does most of the work, or nothing casts a shadow

  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 2000);
  camera.layers.enable(OVERLAY); // labels and grid lines: seen by the camera, kept out of reflections
  scene.add(new THREE.HemisphereLight('#c3d9ee', '#16384a', 0.55));
  const sun = new THREE.DirectionalLight('#ffe6c0', 7.5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(high ? 2048 : 1024, high ? 2048 : 1024);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.012;
  sun.shadow.radius = 2;
  scene.add(sun, sun.target);
  const flashLight = new THREE.PointLight('#ffb050', 0, 10, 1.6);
  scene.add(flashLight);

  // ocean: the full wave shader with reflections on High, a cheaper shiny surface on Low (which
  // tiles its own copy of the waves)
  const waves = waveTexture();
  const lowWaves = waves.clone();
  lowWaves.repeat.set(75, 75);
  let water = null;
  function makeWater() {
    if (water) {
      scene.remove(water);
      if (water.isSea) water.dispose();
      else {
        water.material.dispose();
        water.geometry.dispose();
      }
    }
    const geo = new THREE.PlaneGeometry(600, 600);
    if (high) {
      water = new Sea(geo, { waves, sunDirection: sunDir, camera });
    } else {
      water = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: '#0a3a4e', roughness: 0.22, metalness: 0.1, normalMap: lowWaves, normalScale: new THREE.Vector2(0.55, 0.55) }));
      water.receiveShadow = true;
    }
    water.rotation.x = -Math.PI / 2;
    scene.add(water);
  }
  makeWater();
  // the Sea doesn't take shadows itself: a see-through sheet over the boards catches the ships'
  const shade = new THREE.Mesh(new THREE.PlaneGeometry(44, 60).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ color: '#000a12', opacity: 0.62, depthWrite: false }));
  shade.position.y = 0.008;
  shade.receiveShadow = true;
  shade.visible = high;
  shade.layers.set(OVERLAY);
  scene.add(shade);
  // foam lapping round the hulls: lace that crowds the plating and breaks up away from it
  const lapFoam = new THREE.MeshBasicNodeMaterial({ color: '#c9d6da', transparent: true, depthWrite: false, side: THREE.DoubleSide });
  {
    const at = uv();
    const lace = texture(foamLace(), vec2(at.x.mul(0.55).add(time.mul(0.012)), at.y.mul(0.13).sub(time.mul(0.01)))).r;
    const wash = texture(waves, vec2(at.x.mul(0.21).sub(time.mul(0.03)), time.mul(0.02))).a; // the swell rising and falling along the side
    const reach = wash.mul(0.8).add(0.15);
    lapFoam.opacityNode = smoothstep(at.y.sub(reach).add(0.72), at.y.sub(reach).add(1.3), lace.add(0.2)).mul(at.y.oneMinus()).mul(0.75);
  }
  share(lapFoam);

  // bloom makes fire, flashes and lamps glow (High only): a 4x MSAA half-float scene pass plus
  // bloom, tone mapped and converted to sRGB once at the end (the pipeline's output transform).
  // The pipeline follows the renderer's size and pixel ratio by itself.
  let pipeline = null;
  let pipeNodes = [];
  function makePipeline() {
    pipeline?.dispose();
    pipeNodes.forEach((n) => n.dispose());
    pipeline = null;
    pipeNodes = [];
    if (!high) return;
    const scenePass = pass(scene, camera, { samples: 4 });
    const color = scenePass.getTextureNode('output');
    // only things brighter than sunlit white (fire, flashes, lamps) cross the glow threshold
    const glow = bloom(color, 0.7, 0.45, 5.5);
    pipeline = new THREE.RenderPipeline(renderer, color.add(glow));
    pipeNodes = [glow, scenePass];
  }

  const surgeTex = surgeTexture();
  // distant islands, with surf along the shore
  {
    const land = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0 });
    const surf = new THREE.MeshBasicMaterial({ map: surgeTex, color: '#c4d2d6', transparent: true, opacity: 0.55, depthWrite: false });
    for (const [k, [x, z, s, turn]] of [[-38, -46, 9, 0.4], [30, -54, 12, 2.2], [54, -20, 8, 4], [-57, 4, 8, 5.2], [4, -92, 17, 1]].entries()) {
      const isl = new THREE.Mesh(islandGeometry(s, 40 + k), land);
      isl.position.set(x, -0.06 * s * 0.5, z);
      isl.rotation.y = turn;
      const wash = new THREE.Mesh(new THREE.PlaneGeometry(s * 2.5, s * 1.85).rotateX(-Math.PI / 2), surf);
      wash.position.set(x, 0.02, z);
      wash.rotation.y = turn;
      wash.layers.set(OVERLAY);
      scene.add(isl, wash);
    }
  }
  // a lighthouse on the north-west island, its lamp flashing every few seconds
  const lighthouse = new THREE.Group();
  {
    const white = std('#f1efe8', { roughness: 0.7, metalness: 0 });
    const red = std('#b8322a', { roughness: 0.65, metalness: 0 });
    for (let k = 0; k < 5; k++) {
      const r0 = 0.62 - k * 0.07, r1 = r0 - 0.07;
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, 0.7, 20), k % 2 ? red : white);
      seg.position.y = 0.35 + k * 0.7;
      lighthouse.add(seg);
    }
    const gallery = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.08, 20), std('#2a3036'));
    gallery.position.y = 3.55;
    const lampHouse = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.24, 0.4, 16), std('#2b3a44', { roughness: 0.1, metalness: 0.6 }));
    lampHouse.position.y = 3.8;
    const roof = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.3, 16), red);
    roof.position.y = 4.15;
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.17, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(14, 11, 6), toneMapped: false }));
    lamp.position.y = 3.82;
    lighthouse.add(gallery, lampHouse, roof, lamp);
    lighthouse.userData.lamp = lamp;
    lighthouse.position.set(-37.2, 2.3, -44.6);
    lighthouse.scale.setScalar(0.8);
    lighthouse.traverse((m) => m.isMesh && (m.castShadow = false));
    scene.add(lighthouse);
  }
  // gulls wheeling high over the water
  const gulls = [];
  {
    const wingGeo = new THREE.BufferGeometry();
    wingGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.05, 0, 0, -0.05, 0.17, 0.03, -0.01, 0, 0, 0.05, 0.17, 0.03, -0.01, 0.17, 0.03, 0.075, 0.17, 0.03, 0.075, 0.17, 0.03, -0.01, 0.34, 0.005, -0.035, 0.17, 0.03, 0.075, 0.34, 0.005, -0.035, 0.34, 0.005, 0.005], 3)); // bent at the wrist
    wingGeo.computeVertexNormals();
    const tipGeo = new THREE.BufferGeometry();
    tipGeo.setAttribute('position', new THREE.Float32BufferAttribute([0.34, 0.005, 0.005, 0.34, 0.005, -0.035, 0.45, -0.015, -0.085], 3));
    tipGeo.computeVertexNormals();
    const wingMat = std('#c3c8cb', { side: THREE.DoubleSide, roughness: 0.9, metalness: 0 });
    const tipMat = std('#30363c', { side: THREE.DoubleSide, roughness: 0.9, metalness: 0 });
    const bodyGeo = new THREE.LatheGeometry([[0, -0.13], [0.022, -0.1], [0.036, 0], [0.026, 0.07], [0.022, 0.1], [0.009, 0.125], [0, 0.15]].map(([x, y]) => new THREE.Vector2(x, y)), 8).rotateX(Math.PI / 2);
    const r = seeded(12);
    for (let k = 0; k < 5; k++) {
      const gull = new THREE.Group();
      const body = new THREE.Mesh(bodyGeo, wingMat);
      const wings = [1, -1].map((s) => {
        const pivot = new THREE.Group();
        const w = new THREE.Mesh(wingGeo, wingMat);
        const tip = new THREE.Mesh(tipGeo, tipMat);
        pivot.add(w, tip);
        pivot.scale.x = s;
        pivot.userData.s = s;
        gull.add(pivot);
        return pivot;
      });
      gull.add(body);
      gull.scale.setScalar(0.5);
      gull.userData = { wings, r: 7 + r() * 9, h: 3.2 + r() * 2, speed: (0.12 + r() * 0.08) * (r() < 0.5 ? 1 : -1), a: r() * 6.28, cx: (r() - 0.5) * 8, cz: (r() - 0.5) * 12, flap: r() * 6 };
      gulls.push(gull);
      scene.add(gull);
    }
  }

  const particles = new Particles(scene);
  const world = new THREE.Group();
  scene.add(world);

  let N = 10;
  let boardZ = [0, 0]; // board 0 = mine (south), board 1 = enemy (north), in screen terms
  let boards = [];
  let anims = [];
  let fires = []; // { pos, rate, acc, smoke }
  let shake = 0;
  let destroyed = false;
  let aim = { board: null, enabled: false };
  let hover = null;
  let pointer = null; // where the pointer rests on the sea, so the reticle can follow aim changes

  const cellPos = (b, i, y = 0) => new THREE.Vector3((i % N) - (N - 1) / 2, y, boardZ[b] + Math.floor(i / N) - (N - 1) / 2);

  // ---------- grids ----------
  const buoyGeos = [canBuoy('#a8271b'), canBuoy('#b9bab2')];
  const buoyMat = std('#ffffff', { vertexColors: true, roughness: 0.6, metalness: 0.05 });
  const lampGeo = new THREE.SphereGeometry(0.016, 8, 6);
  const lampMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(7, 3.4, 0.6), toneMapped: false });
  share(...buoyGeos, buoyMat, lampGeo, lampMat);
  function buildBoards(size) {
    // the old boards' water patches, grid lines, labels, markers and ships go with them
    for (const B of boards) disposeTree(B.group);
    world.clear();
    N = size;
    const gap = 3;
    boardZ = [N / 2 + gap / 2, -(N / 2 + gap / 2)];
    boards = [0, 1].map((b) => {
      const g = new THREE.Group();
      const z = boardZ[b];
      // the chart painted on the water: tinted squares, soft grid lines and a faint glow round the edge
      // (one texture, a little larger than the grid so the frame's glow has room)
      const pad = 0.35;
      const patch = new THREE.Mesh(
        new THREE.PlaneGeometry(N + pad * 2, N + pad * 2).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ map: gridTexture(N, pad, b === 0), transparent: true, depthWrite: false }),
      );
      patch.position.set(0, 0.02, z);
      patch.renderOrder = 1;
      // the float line strung between the buoys, in the side's colour
      const frame = new THREE.Mesh(
        frameGeometry(N + 0.05, 0.035),
        new THREE.MeshBasicMaterial({ color: b === 0 ? '#9fd6ee' : '#f0937a', transparent: true, opacity: 0.8, depthWrite: false }),
      );
      frame.position.set(0, 0.03, z);
      frame.renderOrder = 1;
      // buoys around the edge
      const buoys = [];
      for (let k = 0; k <= N * 4; k++) {
        const side = Math.floor(k / N) % 4;
        const t = (k % N) - N / 2;
        const [x, zz] = [[t, -N / 2], [N / 2, t], [-t, N / 2], [-N / 2, -t]][side];
        const m = new THREE.Mesh(buoyGeos[k % 2], buoyMat);
        if (k % N === 0) m.scale.setScalar(1.7); // the corners stand taller
        m.position.set(x, 0.03, zz + z);
        m.castShadow = true;
        m.userData.phase = k * 0.7;
        if (k % 2 === 0) {
          // a little lamp on every other buoy, blinking out of step
          const lamp = new THREE.Mesh(lampGeo, lampMat);
          lamp.position.y = 0.165;
          m.add(lamp);
          m.userData.lamp = lamp;
        }
        buoys.push(m);
      }
      // coordinates
      const labels = new THREE.Group();
      for (let k = 0; k < N; k++) {
        const a = new THREE.Sprite(new THREE.SpriteMaterial({ map: labelTexture(COLS[k]), depthWrite: false }));
        a.scale.set(0.55, 0.55, 1);
        a.position.set(k - (N - 1) / 2, 0.35, z - N / 2 - 0.55);
        const n = new THREE.Sprite(new THREE.SpriteMaterial({ map: labelTexture(String(k + 1)), depthWrite: false }));
        n.scale.set(0.55, 0.55, 1);
        n.position.set(-N / 2 - 0.6, 0.35, z + k - (N - 1) / 2);
        labels.add(a, n);
      }
      const markers = new THREE.Group();
      const ships = new THREE.Group();
      for (const o of [patch, frame, labels]) o.traverse((m) => m.layers.set(OVERLAY));
      g.add(patch, frame, labels, markers, ships, ...buoys);
      world.add(g);
      return { group: g, markers, ships, buoys, shots: new Map(), shipObjs: new Map(), patch };
    });
    // aim reticle
    reticle.visible = false;
    world.add(reticle);
    world.add(ghost);
    const span = N + 6;
    Object.assign(sun.shadow.camera, { left: -span, right: span, top: span * 1.6, bottom: -span * 1.6, near: 1, far: 80 });
    sun.shadow.camera.updateProjectionMatrix();
    sun.position.copy(sunDir).multiplyScalar(32);
    sun.target.position.set(0, 0, 0);
    fires = [];
  }

  const reticle = new THREE.Group();
  {
    const m = new THREE.MeshBasicMaterial({ color: '#ffdd55', transparent: true, opacity: 0.95, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.36, 40).rotateX(-Math.PI / 2), m);
    const sq = new THREE.Mesh(new THREE.RingGeometry(0.47, 0.5, 4, 1).rotateX(-Math.PI / 2).rotateY(Math.PI / 4), m);
    reticle.add(ring, sq);
    for (const [x, z] of [[0.18, 0], [-0.18, 0], [0, 0.18], [0, -0.18]]) {
      const bar = new THREE.Mesh(new THREE.PlaneGeometry(Math.abs(x) ? 0.16 : 0.03, Math.abs(z) ? 0.16 : 0.03).rotateX(-Math.PI / 2), m);
      bar.position.set(x * 1.55, 0, z * 1.55);
      reticle.add(bar);
    }
    reticle.position.y = 0.05;
  }

  // ---------- markers ----------
  const markMat = std('#ffffff', { vertexColors: true, roughness: 0.5, metalness: 0 });
  const hitMat = std('#ffffff', { vertexColors: true, roughness: 0.45, metalness: 0, emissive: '#ff1a08', emissiveIntensity: 0.55 });
  const missGeo = sparBuoy('#d5d6cf'), hitGeo = sparBuoy('#c21f12');
  const flatGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const missRingMat = new THREE.MeshBasicMaterial({ map: surgeTex, transparent: true, opacity: 0.5, depthWrite: false });
  const scorchMat = new THREE.MeshBasicMaterial({ map: burnTexture(), transparent: true, opacity: 0.95, depthWrite: false });
  const plankGeo = new THREE.BoxGeometry(0.17, 0.016, 0.04);
  share(markMat, hitMat, missGeo, hitGeo, surgeTex, flatGeo, missRingMat, scorchMat, plankGeo);

  function addMarker(b, shot, onShip) {
    const B = boards[b];
    if (B.shots.has(shot.i)) return;
    const g = new THREE.Group();
    const p = cellPos(b, shot.i);
    g.position.copy(p);
    if (shot.hit) {
      const x = onShip ? burnShip(b, shot.i, p) : null;
      if (!onShip) {
        // burning oil and wreckage round a red marker
        const sc = new THREE.Mesh(flatGeo, scorchMat);
        sc.position.y = 0.025;
        sc.rotation.y = shot.i;
        sc.scale.set(1.05, 1, 0.95);
        sc.renderOrder = 2; // over the chart
        const buoy = new THREE.Mesh(hitGeo, hitMat);
        buoy.castShadow = true;
        g.add(sc, buoy);
        for (let k = 0; k < 4; k++) {
          const a = shot.i * 2.1 + k * 1.7;
          const bit = new THREE.Mesh(plankGeo, MAT.wreck);
          bit.position.set(Math.cos(a) * 0.27, 0.012, Math.sin(a) * 0.25);
          bit.rotation.set(0.1, a * 1.9, 0.12);
          bit.scale.setScalar(0.6 + (k % 3) * 0.25);
          bit.castShadow = true;
          g.add(bit);
        }
      }
      fires.push({ pos: p.clone().add(onShip ? new THREE.Vector3(0, x ?? 0.2, 0) : new THREE.Vector3(0.12, 0.02, 0.1)), acc: Math.random(), smoke: Math.random(), size: onShip ? 1 : 0.8, board: b, i: shot.i });
    } else {
      const buoy = new THREE.Mesh(missGeo, markMat);
      buoy.castShadow = true;
      const ring = new THREE.Mesh(flatGeo, missRingMat);
      ring.position.y = 0.025;
      ring.scale.set(0.7, 1, 0.7);
      ring.rotation.y = shot.i;
      ring.renderOrder = 2;
      g.add(buoy, ring);
      g.userData.bob = Math.random() * 6;
    }
    B.markers.add(g);
    B.shots.set(shot.i, g);
  }

  // A scorch mark on the deck of the ship at square i (it rolls and sinks with the ship). Returns
  // how high the fire there burns.
  const burnGeo = new THREE.PlaneGeometry(0.62, 1).rotateX(-Math.PI / 2);
  const burnMat = new THREE.MeshStandardMaterial({ map: burnTexture(), transparent: true, depthWrite: false, roughness: 1, metalness: 0, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  const oilGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const oilTex = oilTexture();
  share(burnGeo, burnMat, oilGeo, oilTex);
  function burnShip(b, i, p) {
    for (const obj of boards[b].shipObjs.values()) {
      const u = obj.userData;
      const cells = shipCells(N, u.x, u.y, u.dir, u.len);
      if (!cells?.includes(i)) continue;
      obj.updateWorldMatrix(true, false);
      const local = obj.worldToLocal(p.clone());
      const d = new THREE.Mesh(burnGeo, burnMat);
      const y0 = u.deckAt(local.x - 0.25), y1 = u.deckAt(local.x + 0.25);
      d.position.set(local.x, Math.max(u.deckAt(local.x), (y0 + y1) / 2) + 0.006, 0);
      d.rotation.z = Math.atan2(y1 - y0, 0.5);
      d.scale.set(0.9 + Math.random() * 0.3, 1, u.beam * 0.92);
            d.renderOrder = 1;
      obj.add(d);
      return u.topAt(local.x);
    }
    return null;
  }
  // a slick of oil and wreckage spreading where a ship went down
  function addSlick(b, obj, animate) {
    if (obj.userData.slick) return;
    const m = new THREE.Mesh(oilGeo, new THREE.MeshBasicMaterial({ map: oilTex, transparent: true, opacity: 0.8, depthWrite: false }));
    m.position.copy(obj.userData.base).setY(0.025);
    m.rotation.y = obj.userData.dir === 'v' ? Math.PI / 2 : 0;
    m.renderOrder = 1;
    const full = new THREE.Vector3(obj.userData.len + 0.6, 1, 1.5);
    obj.userData.slick = m;
    boards[b].markers.add(m);
    if (!animate) return m.scale.copy(full);
    m.scale.set(0.01, 1, 0.01);
    anims.push({ t0: performance.now() + 1800, dur: 5000, step: (k) => m.scale.copy(full).multiplyScalar(0.25 + 0.75 * ease.out(k)).setY(1) });
  }

  // ---------- ships ----------
  function placeShip(b, ship, color) {
    const obj = buildShip(ship.id, color, lapFoam);
    const cells = ship.cells || shipCells(N, ship.x, ship.y, ship.dir, SHIPS[ship.id].len);
    const c = cells.reduce((v, i) => v.add(cellPos(b, i)), new THREE.Vector3()).multiplyScalar(1 / cells.length);
    obj.position.copy(c);
    obj.rotation.order = 'YXZ'; // turn first, then x rolls and z pitches whichever way it lies
    obj.rotation.y = ship.dir === 'v' ? -Math.PI / 2 : 0;
    obj.userData.base = c.clone();
    obj.userData.phase = Math.random() * 6;
    return obj;
  }

  function syncShips(b, ships, color, { animateSink = false } = {}) {
    const B = boards[b];
    const want = new Map((ships || []).map((sh) => [sh.id, sh]));
    for (const [id, obj] of B.shipObjs) {
      const sh = want.get(id);
      if (!sh || sh.x !== obj.userData.x || sh.y !== obj.userData.y || sh.dir !== obj.userData.dir) {
        B.ships.remove(obj);
        B.shipObjs.delete(id);
        disposeTree(obj); // moving a ship while placing (or Shuffle) builds a new one
      }
    }
    for (const [id, sh] of want) {
      let obj = B.shipObjs.get(id);
      if (!obj) {
        obj = placeShip(b, sh, color);
        Object.assign(obj.userData, { x: sh.x, y: sh.y, dir: sh.dir });
        B.ships.add(obj);
        B.shipObjs.set(id, obj);
        if (sh.sunk && !animateSink) {
          setSunk(obj, 1);
          addSlick(b, obj, false);
        }
      }
      if (sh.sunk && !obj.userData.sinking) {
        obj.userData.sinking = true;
        if (animateSink) sinkShip(b, obj);
        else {
          setSunk(obj, 1);
          addSlick(b, obj, false);
        }
      }
    }
  }
  // A sunk ship heels over and settles by the stern with its decks awash. Funnels, guns and masts
  // stay in sight, so the chart still shows which squares it covered.
  function setSunk(obj, k) {
    const u = obj.userData;
    obj.position.y = u.base.y - ({ submarine: 0.08, patrol: 0.11 }[u.id] ?? 0.16) * k;
    obj.rotation.x = (u.dir === 'v' ? -0.44 : 0.44) * k;
    obj.rotation.z = 0.018 * k;
    if (k > 0.25 && !u.dark) {
      u.dark = true; // lights out, and no more foam along the side
      for (const o of obj.children) if (o.userData.lamp || o.userData.foam) o.visible = false;
    }
  }
  function sinkShip(b, obj, delay = 600) {
    addSlick(b, obj, true);
    anims.push({
      t0: performance.now() + delay,
      dur: 3200,
      step: (k) => setSunk(obj, ease.inOut(k)),
      start() {
        // a burst of bubbles and steam as it goes under
        for (let n = 0; n < 24; n++)
          particles.spawn('smoke', obj.position.clone().add(new THREE.Vector3((Math.random() - 0.5) * obj.userData.len, 0.1, (Math.random() - 0.5) * 0.6)), {
            vel: [0, 0.5 + Math.random() * 0.6, 0],
            life: 2 + Math.random(),
            size: [0.4, 1.4],
            color: 0xc3ccd0,
            opacity: 0.6,
          });
      },
    });
  }
  // fires on a sunk ship go out
  function quenchFires(b, cells) {
    fires = fires.filter((f) => !(f.board === b && cells.includes(f.i)));
  }

  // ---------- placement ghost ----------
  const ghost = new THREE.Group();
  const ghostOk = new THREE.MeshBasicMaterial({ color: '#2fe37a', transparent: true, opacity: 0.42, depthWrite: false });
  const ghostBad = new THREE.MeshBasicMaterial({ color: '#ff6b6b', transparent: true, opacity: 0.42, depthWrite: false });
  // a ship waiting to be placed (tapped once, tap again to drop it in): solid green, squares pulsing
  const ghostShip = new THREE.MeshStandardMaterial({ color: '#0b8a3a', emissive: '#06451d', emissiveIntensity: 0.5, roughness: 0.5, metalness: 0.1, transparent: true, opacity: 0.92 });
  share(ghostOk, ghostBad, ghostShip);
  let ghostPulse = false;
  let ghostKey = null;
  function setGhost(g) {
    // the ghost is rebuilt as the pointer crosses squares; skip it when nothing would change
    const key = g ? `${N}:${g.id}:${g.x}:${g.y}:${g.dir}:${g.ok}:${!!g.preview}` : null;
    if (key === ghostKey) return;
    ghostKey = key;
    disposeTree(ghost);
    ghost.clear();
    ghostPulse = !!g?.preview;
    ghostOk.opacity = 0.42;
    if (!g) return;
    const obj = buildShip(g.id, '#ffffff');
    obj.traverse((m) => {
      if (!m.isMesh) return;
      if (m.userData.decal) return void (m.visible = false);
      m.material = g.ok ? (g.preview ? ghostShip : ghostOk) : ghostBad;
      m.castShadow = false;
    });
    const cells = [];
    for (let k = 0; k < SHIPS[g.id].len; k++) {
      const cx = g.dir === 'h' ? g.x + k : g.x;
      const cy = g.dir === 'v' ? g.y + k : g.y;
      cells.push([cx, cy]);
    }
    const cx = cells.reduce((a, [x]) => a + x, 0) / cells.length;
    const cy = cells.reduce((a, [, y]) => a + y, 0) / cells.length;
    obj.position.set(cx - (N - 1) / 2, 0.1, boardZ[0] + cy - (N - 1) / 2);
    obj.rotation.y = g.dir === 'v' ? -Math.PI / 2 : 0;
    ghost.add(obj);
    for (const [x, y] of cells) {
      if (x < 0 || y < 0 || x >= N || y >= N) continue;
      const sq = new THREE.Mesh(new THREE.PlaneGeometry(0.92, 0.92).rotateX(-Math.PI / 2), g.ok ? ghostOk : ghostBad);
      sq.position.set(x - (N - 1) / 2, 0.04, boardZ[0] + y - (N - 1) / 2);
      sq.renderOrder = 2;
      ghost.add(sq);
    }
  }

  // ---------- shots ----------
  const shellGeo = new THREE.SphereGeometry(0.07, 12, 8);
  const shellMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 7, 3), toneMapped: false });
  function fire({ board, i, hit, sunk, from }, done) {
    const target = cellPos(board, i, hit ? 0.2 : 0);
    // shells come in from the other side's fleet
    const src = new THREE.Vector3((Math.random() - 0.5) * N * 0.6, 0.6, boardZ[from ?? 1 - board] + (board === 0 ? -N * 0.3 : N * 0.3));
    const shell = new THREE.Mesh(shellGeo, shellMat);
    world.add(shell);
    const peak = 3 + src.distanceTo(target) * 0.18;
    // muzzle flash where it was fired from
    particles.spawn('flash', src, { life: 0.35, size: [0.6, 2.2], color: 0xffd28a });
    particles.spawn('ball', src, { life: 0.4, size: [0.3, 1.1], flame: true, turn: 3 });
    for (let k = 0; k < 8; k++) particles.spawn('smoke', src, { vel: [(Math.random() - 0.5) * 2, 0.5 + Math.random() * 0.4, (Math.random() - 0.5) * 2], drag: 2, life: 2 + Math.random(), size: [0.35, 1.6], color: 0x8c7f70, to: 0xb4b8ba, opacity: 0.6 });
    const dur = 950;
    anims.push({
      t0: performance.now(),
      dur,
      step(k) {
        const p = new THREE.Vector3().lerpVectors(src, target, k);
        p.y += Math.sin(Math.PI * k) * peak;
        shell.position.copy(p);
        if (Math.random() < 0.9) particles.spawn('smoke', p, { life: 0.6, size: [0.08, 0.3], color: 0xc2c8cc, opacity: 0.35 });
      },
      done() {
        world.remove(shell);
        if (hit) explode(target, !!sunk);
        else splash(target);
        done?.();
      },
    });
  }
  // a near miss: a tall plume of white water shoots up, topples and falls back as spray, and
  // leaves a spreading ring of foam
  function splash(p) {
    for (let k = 0; k < 4; k++)
      particles.spawn('plume', new THREE.Vector3(p.x + (Math.random() - 0.5) * 0.16, 0, p.z + (Math.random() - 0.5) * 0.16), {
        life: 1.05 + k * 0.16,
        size: [0.34 + k * 0.05, 0.8 + k * 0.1],
        stretch: 2.9 - k * 0.45,
        drag: 0.001,
        opacity: 0.9,
        turn: 0.1,
        fadeIn: 0.06,
      });
    for (let k = 0; k < 26; k++) {
      const a = Math.random() * 6.28, out = 0.25 + Math.random() * 0.9;
      particles.spawn('spray', new THREE.Vector3(p.x + Math.cos(a) * 0.12, 0.1, p.z + Math.sin(a) * 0.12), {
        vel: [Math.cos(a) * out, 2.2 + Math.random() * 3.2, Math.sin(a) * out],
        gravity: 7,
        life: 0.8 + Math.random() * 0.6,
        size: [0.16, 0.55],
        opacity: 0.8,
        turn: 3,
      });
    }
    for (let k = 0; k < 8; k++) particles.spawn('smoke', new THREE.Vector3(p.x + (Math.random() - 0.5) * 0.35, 0.08, p.z + (Math.random() - 0.5) * 0.35), { vel: [(Math.random() - 0.5) * 0.9, 0.35, (Math.random() - 0.5) * 0.9], drag: 2, life: 0.8 + Math.random() * 0.4, size: [0.25, 0.6], color: 0xe6eef1, opacity: 0.75, fadeIn: 0.05 });
    // mist drifting off
    for (let k = 0; k < 7; k++)
      particles.spawn('smoke', new THREE.Vector3(p.x + (Math.random() - 0.5) * 0.3, 0.2 + Math.random() * 0.8, p.z), { vel: [0.25 + Math.random() * 0.2, 0.15, (Math.random() - 0.5) * 0.3], life: 1.6 + Math.random(), size: [0.4, 1.3], color: 0xdfe8ec, opacity: 0.32, fadeIn: 0.3 });
    // its own material (each ring fades on its own), freed when it has spread out
    const ring = new THREE.Mesh(flatGeo, new THREE.MeshBasicMaterial({ map: surgeTex, transparent: true, opacity: 0.95, depthWrite: false }));
    ring.position.copy(p).setY(0.03);
    ring.rotation.y = Math.random() * 6;
    ring.renderOrder = 2;
    world.add(ring);
    anims.push({
      t0: performance.now(),
      dur: 3200,
      step(k) {
        const s = 0.5 + ease.out(k) * 2;
        ring.scale.set(s, 1, s);
        ring.material.opacity = 0.95 * (1 - k) ** 1.3;
      },
      done() {
        world.remove(ring);
        ring.material.dispose(); // the foam texture is shared
      },
    });
    shake = Math.max(shake, 0.05);
  }
  function explode(p, big) {
    flashLight.position.copy(p).add(new THREE.Vector3(0, 0.6, 0));
    flashLight.intensity = big ? 70 : 38;
    const at = (spread, up) => new THREE.Vector3(p.x + (Math.random() - 0.5) * spread, p.y + up, p.z + (Math.random() - 0.5) * spread);
    particles.spawn('flash', at(0, 0.2), { life: 0.2, size: [0.5, big ? 2.6 : 1.7], color: 0xffb060, opacity: 0.7, fadeIn: 0.02 });
    // a fireball boiling up and out
    for (let k = 0; k < (big ? 26 : 15); k++) {
      const a = Math.random() * 6.28, out = Math.random() * (big ? 1.9 : 1.3);
      particles.spawn('ball', at(0.2, 0.12), { vel: [Math.cos(a) * out, 0.6 + Math.random() * (big ? 2.4 : 1.7), Math.sin(a) * out], drag: 2.4, life: 0.45 + Math.random() * 0.55, size: [0.2, (big ? 1.05 : 0.75) * (0.7 + Math.random() * 0.6)], flame: true, opacity: 0.75, spin: Math.random() - 0.5, turn: 3, fadeIn: 0.04 });
    }
    // that turns to thick black smoke and thins as it climbs downwind
    for (let k = 0; k < (big ? 24 : 13); k++) {
      const a = Math.random() * 6.28, out = Math.random() * 0.9;
      particles.spawn('smoke', at(0.35, 0.3), { vel: [Math.cos(a) * out + 0.25, 0.9 + Math.random() * 1.2, Math.sin(a) * out], drag: 0.7, life: 2.4 + Math.random() * 1.8, size: [0.35, (big ? 2 : 1.5) * (0.7 + Math.random() * 0.5)], color: 0x2b2622, to: 0x77787a, opacity: 0.62, spin: (Math.random() - 0.5) * 0.4, fadeIn: 0.16 });
    }
    // water thrown up alongside
    for (let k = 0; k < 3; k++) particles.spawn('plume', at(0.7, -p.y), { life: 0.8 + Math.random() * 0.3, size: [0.2, 0.5], stretch: 2, opacity: 0.6, turn: 0.35, fadeIn: 0.06 });
    // glowing embers that arc out and fall
    for (let k = 0; k < (big ? 46 : 26); k++) {
      const a = Math.random() * 6.28;
      const sp = 0.8 + Math.random() * 2.8;
      particles.spawn('flash', at(0.1, 0.2), { vel: [Math.cos(a) * sp, 2 + Math.random() * 3.4, Math.sin(a) * sp], gravity: 8, life: 0.7 + Math.random() * 0.9, size: [0.07, 0.03], color: 0xffa650, fadeIn: 0.02 });
    }
    // a shockwave racing out across the water
    const ring = new THREE.Mesh(shockGeo, new THREE.MeshBasicMaterial({ map: shockTex, color: new THREE.Color(1, 0.8, 0.6), transparent: true, opacity: 0.4, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending }));
    ring.position.copy(p).setY(0.03);
    world.add(ring);
    anims.push({
      t0: performance.now(),
      dur: 650,
      step(k) {
        ring.scale.setScalar(0.3 + ease.out(k) * (big ? 3.4 : 2.2));
        ring.material.opacity = 0.4 * (1 - k) ** 2;
      },
      done() {
        world.remove(ring);
        ring.material.dispose();
      },
    });
    // debris: chunks of plating spinning off and splashing down
    for (let k = 0; k < (big ? 14 : 8); k++) {
      const chunk = new THREE.Mesh(debrisGeo, k % 3 ? MAT.wreck : MAT.dark);
      chunk.scale.setScalar(0.5 + Math.random());
      chunk.position.copy(p).add(new THREE.Vector3(0, 0.25, 0));
      chunk.castShadow = true;
      world.add(chunk);
      const a = Math.random() * 6.28;
      const v = new THREE.Vector3(Math.cos(a) * (1 + Math.random() * 2), 3 + Math.random() * 3, Math.sin(a) * (1 + Math.random() * 2));
      const spin = new THREE.Vector3(Math.random() * 12, Math.random() * 12, Math.random() * 12);
      let prev = 0;
      anims.push({
        t0: performance.now(),
        dur: 1600,
        step(k2) {
          const dt = (k2 - prev) * 1.6;
          prev = k2;
          v.y -= 9.8 * dt;
          chunk.position.addScaledVector(v, dt);
          chunk.rotation.x += spin.x * dt;
          chunk.rotation.y += spin.y * dt;
          chunk.rotation.z += spin.z * dt;
          if (chunk.position.y < 0) {
            if (chunk.visible) particles.spawn('spray', chunk.position.clone().setY(0.02), { vel: [0, 1.1, 0], gravity: 5, life: 0.5, size: [0.12, 0.34], opacity: 0.8 });
            chunk.visible = false;
          }
        },
        done: () => world.remove(chunk),
      });
    }
    shake = Math.max(shake, big ? 0.35 : 0.2);
  }
  const shockGeo = new THREE.PlaneGeometry(1.4, 1.4).rotateX(-Math.PI / 2);
  const shockTex = ringTexture();
  const debrisGeo = new THREE.BoxGeometry(0.06, 0.02, 0.05);
  share(shellGeo, shellMat, shockGeo, shockTex, debrisGeo);

  // ---------- picking ----------
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  function cellAt(ev) {
    const rect = renderer.domElement.getBoundingClientRect();
    ndc.set(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = new THREE.Vector3();
    if (!ray.ray.intersectPlane(plane, hit)) return null;
    for (const b of [0, 1]) {
      const x = Math.floor(hit.x + N / 2);
      const y = Math.floor(hit.z - boardZ[b] + N / 2);
      if (x >= 0 && y >= 0 && x < N && y < N) return { board: b, x, y, i: y * N + x };
    }
    return null;
  }
  const el = renderer.domElement;
  let down = null;
  const onDown = (ev) => (down = { x: ev.clientX, y: ev.clientY, t: performance.now() });
  const onUp = (ev) => {
    if (!down) return;
    const moved = Math.hypot(ev.clientX - down.x, ev.clientY - down.y);
    down = null;
    if (moved > 10) return;
    const c = cellAt(ev);
    if (c) onCell?.(c.board, c.i, c.x, c.y);
  };
  const onMove = (ev) => {
    pointer = { clientX: ev.clientX, clientY: ev.clientY };
    const c = cellAt(ev);
    const key = c ? `${c.board}:${c.i}` : null;
    if (key === hover) return;
    hover = key;
    updateReticle(c);
    onHover?.(c?.board ?? null, c?.i ?? null, c?.x, c?.y);
  };
  el.addEventListener('pointerdown', onDown);
  el.addEventListener('pointerup', onUp);
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerleave', () => {
    hover = null;
    pointer = null;
    updateReticle(null);
    onHover?.(null, null);
  });
  function updateReticle(c) {
    const show = c && aim.enabled && c.board === aim.board && !boards[c.board]?.shots.has(c.i);
    reticle.visible = !!show;
    el.style.cursor = show ? 'crosshair' : '';
    if (show) reticle.position.copy(cellPos(c.board, c.i, 0.05));
  }

  // ---------- camera ----------
  let focus = 1;
  const camState = { pos: new THREE.Vector3(0, 30, 30), look: new THREE.Vector3() };
  function camFor(b) {
    const w = container.clientWidth || 1, h = container.clientHeight || 1;
    const aspect = w / h;
    const fit = aspect >= 1.15 ? 1 : Math.min(2.2, (1.15 / aspect) ** 0.95);
    const dist = (N * 1.12 + 3.5) * fit;
    const look = new THREE.Vector3(0, 0, boardZ[b] + 0.6);
    const pos = look.clone().add(new THREE.Vector3(0, dist * 0.82, dist * 0.62));
    return { pos, look };
  }
  // stop any camera move in flight (it would otherwise keep flying to the board it set out for)
  function stopCamera() {
    for (const a of anims) if (a.camera) a.cancelled = true;
    anims = anims.filter((a) => !a.camera);
  }
  function setFocus(b, animate = true) {
    focus = b;
    const to = camFor(b);
    stopCamera();
    if (!animate) {
      camState.pos.copy(to.pos);
      camState.look.copy(to.look);
      return;
    }
    const from = { pos: camState.pos.clone(), look: camState.look.clone() };
    anims.push({
      camera: true,
      t0: performance.now(),
      dur: 1100,
      step(k) {
        const e = ease.inOut(k);
        camState.pos.lerpVectors(from.pos, to.pos, e);
        camState.pos.y += Math.sin(Math.PI * e) * 2.5;
        camState.look.lerpVectors(from.look, to.look, e);
      },
    });
  }
  const ro = new ResizeObserver(() => {
    const w = container.clientWidth, h = container.clientHeight;
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    if (!anims.some((a) => a.camera)) setFocus(focus, false);
  });
  ro.observe(container);

  // ---------- loop ----------
  const timer = new THREE.Timer();
  const smokeAt = new THREE.Vector3();
  function frame(ts) {
    if (destroyed || document.hidden) return;
    timer.update(ts);
    const t = timer.getElapsed();
    const dt = Math.min(0.05, timer.getDelta());
    const now = performance.now();
    if (high) water.time.value += dt;
    else lowWaves.offset.set(-t * 0.006, -t * 0.002);
    for (const B of boards) {
      for (const m of B.buoys) {
        m.position.y = 0.03 + Math.sin(t * 1.6 + m.userData.phase) * 0.025;
        if (m.userData.lamp) m.userData.lamp.visible = Math.sin(t * 2.2 + m.userData.phase * 3) > 0.8;
      }
      // a little smoke from the funnels of ships still afloat
      for (const s of B.ships.children) {
        if (s.userData.sinking || !s.userData.funnels?.length) continue;
        s.userData.smoke = (s.userData.smoke || Math.random()) + dt * 2.2;
        while (s.userData.smoke > 1) {
          s.userData.smoke -= 1;
          for (const f of s.userData.funnels) {
            s.localToWorld(smokeAt.copy(f));
            particles.spawn('smoke', smokeAt, { vel: [0.28, 0.24 + Math.random() * 0.14, -0.08], life: 3, size: [0.09, 0.62], color: 0x4a4a49, to: 0x9aa0a4, opacity: 0.32 });
          }
        }
      }
      for (const g of B.markers.children) if (g.userData.bob != null) g.children[0].position.y = Math.sin(t * 1.8 + g.userData.bob) * 0.02; // the buoy bobs, its foam stays on the surface
      for (const s of B.ships.children)
        if (!s.userData.sinking) {
          for (const r of s.userData.radars || []) r.rotation.y += dt * 1.8;
          s.position.y = s.userData.base.y + Math.sin(t * 1.1 + s.userData.phase) * 0.02;
          s.rotation.x = Math.sin(t * 0.9 + s.userData.phase) * 0.025;
          s.rotation.z = Math.sin(t * 0.7 + s.userData.phase * 2) * 0.006;
        }
    }
    // gulls: glide most of the time, flap now and then
    for (const gl of gulls) {
      const u = gl.userData;
      u.a += u.speed * dt;
      const x = u.cx + Math.cos(u.a) * u.r, z = u.cz + Math.sin(u.a) * u.r;
      gl.position.set(x, u.h + Math.sin(t * 0.7 + u.flap) * 0.4, z);
      gl.visible = gl.position.distanceTo(camera.position) > 7; // never right in front of the camera
      // face along the circle, banked into the turn
      gl.rotation.set(0, -u.a - (u.speed > 0 ? 0 : Math.PI), u.speed > 0 ? -0.35 : 0.35, 'YXZ');
      const flapping = Math.sin(t * 0.5 + u.flap) > 0.2;
      const wing = flapping ? Math.sin(t * 9 + u.flap) * 0.55 : 0.12;
      for (const w of u.wings) w.rotation.z = wing * w.userData.s;
    }
    // the lighthouse lamp flashes
    lighthouse.userData.lamp.visible = (t % 4) < 0.6;
    // burning hits
    for (const f of fires) {
      f.acc += dt * 15;
      while (f.acc > 1) {
        f.acc -= 1;
        const s = f.size * (0.6 + Math.random() * 0.8);
        particles.spawn('fire', new THREE.Vector3(f.pos.x + (Math.random() - 0.5) * 0.34 * f.size, f.pos.y - 0.04, f.pos.z + (Math.random() - 0.5) * 0.16 * f.size), { vel: [0.06, 0.2 + Math.random() * 0.25, 0], life: 0.4 + Math.random() * 0.4, size: [0.26 * s, 0.2 * s], stretch: 1.35, flame: true, opacity: 0.6, turn: 0.4 });
      }
      f.smoke += dt * 2.6;
      while (f.smoke > 1) {
        f.smoke -= 1;
        particles.spawn('smoke', new THREE.Vector3(f.pos.x + 0.04, f.pos.y + 0.22 * f.size, f.pos.z), { vel: [0.24 + Math.random() * 0.1, 0.62 + Math.random() * 0.25, -0.06], drag: 0.25, life: 2.8 + Math.random(), size: [0.16 * f.size, 1.05 * f.size], color: 0x26221f, to: 0x6c6d70, opacity: 0.5, spin: (Math.random() - 0.5) * 0.5 });
      }
      if (Math.random() < dt * 1.5) particles.spawn('flash', f.pos, { vel: [(Math.random() - 0.5) * 0.5, 0.9 + Math.random() * 0.8, (Math.random() - 0.5) * 0.4], life: 0.9, size: [0.03, 0.015], color: 0xff9a48 });
    }
    if (ghost.children.length) ghost.children[0].position.y = 0.1 + Math.sin(t * 4) * 0.03;
    if (ghostPulse) ghostOk.opacity = 0.4 + Math.sin(t * 5) * 0.18;
    reticle.rotation.y = t * 0.8;
    const rs = 1 + Math.sin(t * 6) * 0.06;
    reticle.scale.set(rs, 1, rs);
    flashLight.intensity *= 0.86;
    // Step a snapshot of the running animations. A done() may start new ones (a shell landing
    // starts its explosion or splash, which push their shockwave, ring and debris animations):
    // those go into a fresh list and are merged back, rather than being pushed onto the array
    // being filtered and then dropped when the filter's result replaces it.
    const running = anims;
    anims = [];
    const still = running.filter((a) => {
      if (a.cancelled) return false;
      if (now < a.t0) return true;
      if (!a.started) {
        a.started = true;
        a.start?.();
      }
      const k = Math.min(1, (now - a.t0) / a.dur);
      a.step(k);
      if (k >= 1) {
        a.done?.();
        return false;
      }
      return true;
    });
    anims = still.concat(anims);
    particles.update(dt);
    camera.position.copy(camState.pos);
    if (shake > 0.002) {
      camera.position.add(new THREE.Vector3((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake));
      shake *= 0.9;
    }
    // a slow, gentle sway so the sea never looks frozen
    camera.position.x += Math.sin(t * 0.21) * 0.12;
    camera.position.y += Math.sin(t * 0.33) * 0.06;
    camera.lookAt(camState.look);
    if (pipeline) pipeline.render();
    else renderer.render(scene, camera);
  }
  {
    const w = container.clientWidth, h = container.clientHeight;
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }
  // Two ways to finish a frame, as under WebGL:
  // - High: the bloom pipeline renders linear HDR and tone-maps + sRGB-encodes once at the end.
  // - Low: no pipeline. Every material tone-maps (ACES; toneMapped: false skips it), encodes to
  //   sRGB and then fogs toward the sRGB fog colour as it draws, the way the WebGL renderer drew
  //   straight to the screen. With NoToneMapping + linear output on the renderer there is no
  //   half-float framebuffer and no full-screen output pass: anti-aliasing goes straight to the
  //   canvas, and see-through layers blend in display space as they used to.
  // Off-screen renders (shadow maps, the sea's reflection) stay linear in both.
  const linearContext = renderer.contextNode;
  const fogSRGB = uniform(fog.color.clone().convertLinearToSRGB());
  const directContext = context({
    ...linearContext.getFlowContextData(),
    getOutput: (color, builder) => {
      if (builder.renderer.getRenderTarget() !== null) return color;
      const mat = builder.material;
      const out = renderOutput(color, mat?.toneMapped === false ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping, THREE.SRGBColorSpace);
      out.premultipliedAlpha = !!mat?.premultipliedAlpha;
      if (!mat || mat.fog === false) return out;
      return vec4(mix(out.rgb, fogSRGB, rangeFogFactor(fog.near, fog.far)), out.a);
    },
  });
  function applyOutputStyle() {
    // swapping the context node changes every render object's cache key, so materials rebuild once
    renderer.contextNode = high ? linearContext : directContext;
    renderer.toneMapping = high ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    renderer.outputColorSpace = high ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace;
    particles.flame = high ? FLAME : FLAME_LOW;
    scene.fog = high ? fog : null; // on Low the fog is added in the materials' output instead
  }
  applyOutputStyle();
  makePipeline(); // after applyOutputStyle: the pipeline takes the renderer's tone mapping when built
  buildBoards(10);
  renderer.setAnimationLoop(frame);

  return {
    get quality() {
      return high ? 'high' : 'low';
    },
    // High: reflections, bloom, sharper shadows. Low: cheaper water, no bloom.
    setQuality(q) {
      const next = q !== 'low';
      if (next === high) return;
      high = next;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, high ? 2 : 1.5));
      renderer.setSize(container.clientWidth, container.clientHeight, false);
      sun.shadow.mapSize.set(high ? 2048 : 1024, high ? 2048 : 1024); // the shadow map resizes itself
      shade.visible = high; // on Low the water itself takes the shadows
      makeWater();
      applyOutputStyle();
      makePipeline();
    },
    setSize(size) {
      if (size === N && boards.length) return;
      buildBoards(size);
      setFocus(focus, false);
      const intro = camState.pos.clone();
      camState.pos.add(new THREE.Vector3(-6, 10, 8));
      const from = camState.pos.clone();
      anims.push({ camera: true, t0: performance.now() + 100, dur: 1800, step: (k) => camState.pos.lerpVectors(from, intro, ease.inOut(k)) });
    },
    get size() {
      return N;
    },
    focus: () => focus,
    // place the camera by hand (used to render the home-page thumbnail)
    setCamera(pos, look) {
      stopCamera();
      camState.pos.set(...pos);
      camState.look.set(...look);
    },
    boardZ: (b) => boardZ[b],
    setFocus,
    setAim(board, enabled) {
      aim = { board, enabled };
      // show (or hide) the reticle under a pointer already resting on the sea (the camera may
      // have moved since it last moved, so look again at which square it is over)
      updateReticle(pointer && cellAt(pointer));
    },
    syncShips,
    addMarker,
    quenchFires,
    sinkLater: (b, id, delay) => {
      const obj = boards[b].shipObjs.get(id);
      if (obj && !obj.userData.sinking) {
        obj.userData.sinking = true;
        sinkShip(b, obj, delay);
      }
    },
    hasMarker: (b, i) => boards[b]?.shots.has(i),
    clearBoard(b) {
      const B = boards[b];
      disposeTree(B.markers);
      disposeTree(B.ships);
      B.markers.clear();
      B.shots.clear();
      B.ships.clear();
      B.shipObjs.clear();
      fires = fires.filter((f) => f.board !== b);
    },
    fire,
    setGhost,
    destroy() {
      destroyed = true;
      renderer.setAnimationLoop(null);
      ro.disconnect();
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointermove', onMove);
      pipeline?.dispose();
      pipeNodes.forEach((n) => n.dispose());
      if (water?.isSea) water.dispose();
      else water?.material.dispose();
      envTarget.dispose();
      pmrem.dispose();
      renderer.dispose();
      el.remove();
    },
  };
}
