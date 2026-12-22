// Broadside's warships, modelled in code. Hulls are lofted from cross-sections: a raked, flared
// bow, a foredeck that rises toward it, a rounded stern. On top go gun houses on barbettes, a
// stepped superstructure with portholes and doors, tripod masts with rigging, raked funnels, boats
// on davits, directors, life rafts and anti-aircraft tubs. A model is built once per ship class and
// merged into one mesh per material, so all that detail costs only a handful of draw calls.
import * as THREE from '../../vendor/three/three.webgpu.min.js';
import { positionLocal, uv, vec3, sin, time } from '../../vendor/three/three.tsl.min.js';
import { mergeGeometries } from '../../vendor/three/addons/utils/BufferGeometryUtils.js';
import { SHIPS } from './engine.js';
import { std, seeded, valueNoise, fbm, canvasTexture, pixelTexture, mottle, share, lerp, smooth, clamp01 } from './kit.js';

// ---------------------------------------------------------------------
// paint
// ---------------------------------------------------------------------
// The hull sides. Across: 1.6 squares of ship. Up: keel (0) to deck edge (1), with the waterline
// at HULL_WL. Antifouling red, a black boot-topping, weathered grey plates, portholes, rust.
const HULL_WL = 0.36;
function hullTexture(base, seed) {
  const noise = valueNoise(seed, 32);
  const t = canvasTexture(
    1024,
    256,
    (g, w, h) => {
      const r = seeded(seed);
      const up = (f) => (1 - f) * h; // canvas row at a height fraction
      g.fillStyle = base;
      g.fillRect(0, 0, w, h);
      // big soft patches where the paint has faded or been touched up
      mottle(g, w, h, (u, v) => 1 + (fbm(noise, u * 8, v * 4, 3) - 0.5) * 0.28 + (noise(u * 32, 3.3 + v * 1.5) - 0.5) * 0.14);
      // plates: some a shade off their neighbours, thin seams between
      for (let row = 0; row < 3; row++) {
        const y0 = up(HULL_WL + 0.07 + (row + 1) * 0.19), ph = 0.19 * h;
        for (let x = (row % 2) * -64; x < w; x += 128) {
          g.globalAlpha = r() * 0.09;
          g.fillStyle = r() < 0.5 ? '#000' : '#fff';
          g.fillRect(x, y0, 128, ph);
          g.globalAlpha = 0.3;
          g.fillStyle = '#10151a';
          g.fillRect(x, y0, 1.2, ph);
        }
        g.fillRect(0, y0, w, 1);
      }
      // portholes along the upper deck, a few weeping rust
      for (let x = 14; x < w; x += 32) {
        if (r() < 0.16) continue;
        const y = up(0.79);
        if (r() < 0.4) {
          const len = 20 + r() * 50;
          const rs = g.createLinearGradient(0, y, 0, y + len);
          rs.addColorStop(0, 'rgba(98,52,26,0.5)');
          rs.addColorStop(1, 'rgba(98,52,26,0)');
          g.globalAlpha = 0.8;
          g.fillStyle = rs;
          g.fillRect(x - 1.5, y, 3, len);
        }
        g.globalAlpha = 1;
        g.fillStyle = 'rgba(190,198,204,0.55)';
        g.beginPath();
        g.ellipse(x, y, 5, 6.5, 0, 0, 6.3);
        g.fill();
        g.fillStyle = '#0d1318';
        g.beginPath();
        g.ellipse(x, y, 3.8, 5, 0, 0, 6.3);
        g.fill();
      }
      // salt and grime rising from the waterline
      const grime = g.createLinearGradient(0, up(HULL_WL + 0.02), 0, up(HULL_WL + 0.3));
      grime.addColorStop(0, 'rgba(38,40,34,0.6)');
      grime.addColorStop(1, 'rgba(38,40,34,0)');
      g.fillStyle = grime;
      g.fillRect(0, up(HULL_WL + 0.3), w, 0.3 * h);
      // black boot-topping, red below
      g.fillStyle = '#14181b';
      g.fillRect(0, up(HULL_WL + 0.07), w, 0.12 * h);
      g.fillStyle = '#5b2019';
      g.fillRect(0, up(HULL_WL - 0.05), w, h);
      // a shadow line under the deck edge
      g.fillStyle = 'rgba(0,0,0,0.3)';
      g.fillRect(0, 0, w, 3);
    },
    { repeat: true },
  );
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// Superstructure plating. Lower half: walls one deck high (portholes, doors, pipes, streaks), dark
// where they meet the deck. Upper half: deck-house roofs. uvs come from boxUV() below.
const WALL = 0.13; // one deck, in squares
function houseTexture(base) {
  const t = canvasTexture(
    1024,
    256,
    (g, w, h) => {
      const r = seeded(41);
      const noise = valueNoise(8, 32);
      g.fillStyle = base;
      g.fillRect(0, 0, w, h);
      mottle(g, w, h, (u, v) => (v < 0.5 ? 0.8 : 1) * (1 + (fbm(noise, u * 16, v * 8, 3) - 0.5) * 0.26));
      // roof plating
      g.globalAlpha = 0.25;
      g.fillStyle = '#0c1014';
      for (let x = 0; x < w; x += 64) g.fillRect(x, 0, 1, h / 2);
      for (let y = 0; y < h / 2; y += 32) g.fillRect(0, y, w, 1);
      // walls: canvas rows h/2 (top of the wall) to h (deck)
      const top = h / 2;
      g.globalAlpha = 1;
      const shade = g.createLinearGradient(0, top, 0, h);
      shade.addColorStop(0, 'rgba(0,0,0,0.32)');
      shade.addColorStop(0.1, 'rgba(0,0,0,0)');
      shade.addColorStop(0.6, 'rgba(0,0,0,0.05)');
      shade.addColorStop(1, 'rgba(0,0,0,0.5)');
      g.fillStyle = shade;
      g.fillRect(0, top, w, h / 2);
      for (let x = 20; x < w; x += 46) {
        const kind = r();
        if (kind < 0.2) {
          // a watertight door
          g.fillStyle = 'rgba(18,24,29,0.55)';
          g.fillRect(x - 11, top + 42, 22, 74);
          g.fillStyle = 'rgba(255,255,255,0.12)';
          g.fillRect(x - 8, top + 46, 16, 66);
        } else if (kind < 0.86) {
          g.fillStyle = 'rgba(235,240,243,0.4)';
          g.beginPath();
          g.ellipse(x, top + 50, 9, 11, 0, 0, 6.3);
          g.fill();
          g.fillStyle = '#10181f';
          g.beginPath();
          g.ellipse(x, top + 50, 6.5, 8.5, 0, 0, 6.3);
          g.fill();
        }
        if (r() < 0.35) {
          const rs = g.createLinearGradient(0, top + 58, 0, h);
          rs.addColorStop(0, 'rgba(96,56,32,0.4)');
          rs.addColorStop(1, 'rgba(96,56,32,0)');
          g.fillStyle = rs;
          g.fillRect(x - 2 + r() * 14, top + 58, 3, h / 2 - 58);
        }
      }
    },
    { repeat: true },
  );
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// Decks, one tile per square: narrow scrubbed teak planks, or painted steel with welds and wear.
function deckTexture(teak) {
  const noise = valueNoise(teak ? 3 : 14, 64);
  const r = seeded(teak ? 5 : 6);
  const rows = 28;
  const planks = Array.from({ length: rows }, () => ({ tone: 0.88 + r() * 0.2, butts: [r(), r()] }));
  const [cr, cg, cb] = teak ? [0.5, 0.415, 0.315] : [0.3, 0.335, 0.36];
  const size = teak ? 384 : 256;
  return pixelTexture(
    size,
    size,
    (u, v) => {
      const wear = fbm(noise, u * 8, v * 8, 3) - 0.5;
      let k = 1 + wear * 0.4;
      if (teak) {
        const row = Math.floor(v * rows), f = v * rows - row, p = planks[row];
        k *= p.tone * (1 + (noise(u * 6, v * 256) - 0.5) * 0.16);
        if (f < 0.13 || p.butts.some((b) => Math.abs(u - b) < 0.003)) k *= 0.66;
      } else {
        if ((u * 4) % 1 < 0.012 || (v * 5) % 1 < 0.014) k *= 0.72;
        if (noise(u * 64, v * 64) > 0.9) k *= 1.12;
      }
      return [cr * k, cg * k, cb * k, 1];
    },
    { repeat: true },
  );
}

// the submarine's rubber tiles, streaked with salt
function subTexture() {
  const noise = valueNoise(23, 32);
  return pixelTexture(
    256,
    256,
    (u, v) => {
      let k = 1 + (fbm(noise, u * 8, v * 8, 4) - 0.5) * 0.7;
      if ((u * 8) % 1 < 0.05 || (v * 8) % 1 < 0.05) k *= 0.7;
      const salt = Math.max(0, noise(u * 32, v * 4) - 0.75) * 0.25;
      return [0.115 * k + salt, 0.13 * k + salt, 0.145 * k + salt, 1];
    },
    { repeat: true },
  );
}

// soft darkness where something stands on the deck
const contactTexture = () =>
  pixelTexture(64, 64, (u, v) => {
    const edge = (x) => smooth(0, 0.24, Math.min(x, 1 - x));
    return [0, 0, 0, edge(u) * edge(v) * 0.62];
  });

function numberTexture(text) {
  return canvasTexture(128, 64, (g, w, h) => {
    g.font = '900 50px Inter, Arial, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 5;
    g.strokeStyle = 'rgba(12,16,20,0.75)';
    g.strokeText(text, w / 2 + 2, h / 2 + 5);
    g.fillStyle = '#dfe3e5';
    g.fillText(text, w / 2, h / 2 + 3);
  });
}

export const MAT = {
  hull: std('#ffffff', { map: hullTexture('#5b656c', 7), roughness: 0.62, metalness: 0.1 }),
  hullWhite: std('#ffffff', { map: hullTexture('#c9ccca', 9), roughness: 0.5, metalness: 0.05 }),
  edge: std('#4a535a', { roughness: 0.7, metalness: 0.1 }), // waterways and gutters along the deck edge
  deck: std('#ffffff', { map: deckTexture(false), roughness: 0.85, metalness: 0.05 }),
  teak: std('#ffffff', { map: deckTexture(true), roughness: 0.88, metalness: 0 }),
  house: std('#ffffff', { map: houseTexture('#7a848b'), roughness: 0.6, metalness: 0.1 }),
  houseWhite: std('#ffffff', { map: houseTexture('#cfd1ce'), roughness: 0.5, metalness: 0.05 }),
  fit: std('#6c767d', { roughness: 0.6, metalness: 0.15 }), // fittings painted like the ship
  gun: std('#59636a', { roughness: 0.55, metalness: 0.25 }),
  dark: std('#1d2226', { roughness: 0.65, metalness: 0.3 }),
  glass: std('#0b141b', { roughness: 0.12, metalness: 0.6 }),
  white: std('#c4c7c5', { roughness: 0.55, metalness: 0 }),
  radar: std('#59636a', { roughness: 0.6, metalness: 0.2, side: THREE.DoubleSide }),
  canvas: std('#8d8a7c', { roughness: 0.95, metalness: 0 }), // boat covers, blast bags, rafts
  red: std('#a3281d', { roughness: 0.6, metalness: 0 }),
  orange: std('#c4571c', { roughness: 0.65, metalness: 0 }),
  sub: std('#ffffff', { map: subTexture(), roughness: 0.58, metalness: 0.15 }),
  wreck: std('#2c3136', { roughness: 0.8, metalness: 0.3 }),
  rail: new THREE.LineBasicMaterial({ color: '#8f989e', transparent: true, opacity: 0.8 }),
  wire: new THREE.LineBasicMaterial({ color: '#20262b', transparent: true, opacity: 0.55 }),
  contact: new THREE.MeshBasicMaterial({ map: contactTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
  navRed: new THREE.MeshBasicMaterial({ color: new THREE.Color(7, 0.35, 0.2), toneMapped: false }),
  navGreen: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 6, 1), toneMapped: false }),
  navWhite: new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 5.6, 4.6), toneMapped: false }),
};
share(...Object.values(MAT));

// What carries a fleet's colour: turret roofs and funnel bands (so friends can tell ships apart
// from the air) and an ensign that ripples in the wind. Built once per colour.
const fleetCache = new Map();
function fleetMats(color) {
  let f = fleetCache.get(color);
  if (!f) {
    const flag = new THREE.MeshStandardNodeMaterial({ color, side: THREE.DoubleSide, roughness: 0.9, metalness: 0 });
    // pinned at the hoist (u = 0), waving more and more toward the fly
    const u = uv().x;
    const wave = sin(u.mul(9).sub(time.mul(7))).mul(u).mul(0.022);
    flag.positionNode = positionLocal.add(vec3(0, wave.mul(0.35).sub(u.mul(u).mul(0.012)), wave));
    f = { band: std(new THREE.Color(color).multiplyScalar(0.62), { roughness: 0.65, metalness: 0.05 }), flag };
    fleetCache.set(color, f);
    share(...Object.values(f));
  }
  return f;
}
const HULL_NUMBERS = { flagship: '01', dreadnought: '24', frigate: '47', cutter: '63', patrol: '88' };
const numberMats = {};
const numberMat = (id) => {
  if (!numberMats[id]) {
    numberMats[id] = std('#ffffff', { map: numberTexture(HULL_NUMBERS[id]), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    share(numberMats[id]);
  }
  return numberMats[id];
};

// ---------------------------------------------------------------------
// hulls
// ---------------------------------------------------------------------
const KEEL = -0.13;
const DECK = 0.115; // deck height amidships
// The lines of a hull: half its breadth, its length and height at t (stern 0 .. bow 1) and
// v (keel 0 .. deck 1).
function hullLines(L, W, { bow = 0.44, stern = 0.2, sheer = 0.075, rake = 0.17, transom = 0.35 } = {}) {
  const deckOf = (t) => DECK + sheer * smooth(0.45, 1.05, t) ** 1.4 + 0.012 * smooth(0.3, 0, t);
  return {
    L,
    W,
    deckOf,
    half(t, v) {
      let f = 1;
      if (t > 1 - bow) f *= 1 - ((t - 1 + bow) / bow) ** lerp(1.45, 2.5, v * v); // fine below, flared above
      if (t < stern) {
        const s = (stern - t) / stern;
        f *= Math.sqrt(Math.max(0, 1 - s ** lerp(2, 3.4, v))) * (1 - 0.16 * s * (1 - v)) * (1 - transom * 0.2 * s);
      }
      return (W / 2) * f * lerp(0.7, 1, smooth(0, 0.42, v));
    },
    x: (t, v) => lerp(-L / 2 + 0.07 * (1 - v), L / 2 - rake * (1 - v) ** 1.2, t),
    y: (t, v) => (v < HULL_WL ? lerp(KEEL, 0.005, v / HULL_WL) : lerp(0.005, deckOf(t), (v - HULL_WL) / (1 - HULL_WL))),
    deckAt: (x) => deckOf(clamp01((x + L / 2) / L)) - 0.012,
    halfAt(x, v = 1) {
      return this.half(clamp01((x + L / 2) / L), v);
    },
  };
}
// stations along the hull, closer together at the ends where it curves
const STATIONS = Array.from({ length: 41 }, (_, k) => {
  const u = k / 40;
  return lerp(u, (1 - Math.cos(u * Math.PI)) / 2, 0.75);
});
const ROWS = [0, 0.18, HULL_WL, 0.46, 0.6, 0.74, 0.88, 1];
function grid(cols, rows, at) {
  const pos = [], uvs = [], idx = [];
  for (let i = 0; i < cols; i++)
    for (let j = 0; j < rows; j++) {
      const [x, y, z, u, v] = at(i, j);
      pos.push(x, y, z);
      uvs.push(u, v);
      if (i < cols - 1 && j < rows - 1) {
        const a = i * rows + j, b = a + rows;
        idx.push(a, b, b + 1, a, b + 1, a + 1);
      }
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
const hullSide = (h, s) =>
  grid(STATIONS.length, ROWS.length, (i, j) => {
    // walk starboard bow-ward and port stern-ward so both sides face outward
    const t = STATIONS[s > 0 ? i : STATIONS.length - 1 - i], v = ROWS[j];
    const x = h.x(t, v);
    return [x, h.y(t, v), s * h.half(t, v), x / 1.6 + 0.5, v];
  });
// the deck between two fractions of its half-breadth, just below the top of the plating
const deckStrip = (h, from, to, drop = 0.012) =>
  grid(STATIONS.length, 2, (i, j) => {
    const t = STATIONS[i], b = h.half(t, 1), x = h.x(t, 1);
    const z = b * (j ? from : to);
    return [x, h.deckOf(t) - drop, z, x, z];
  });

// ---------------------------------------------------------------------
// building a model out of parts
// ---------------------------------------------------------------------
class Model {
  constructor(id) {
    this.id = id;
    this.parts = new Map(); // material key -> geometries
    this.lines = { rail: [], wire: [] };
    this.funnels = [];
    this.radars = []; // [x, y, z, size]
    this.flags = []; // [x, y, z, size]
    this.lamps = []; // [material key, x, y, z]
    this.tops = []; // [from x, to x, height] of what stands on the deck, for fires
  }
  put(mat, geo, x = 0, y = 0, z = 0, { rx = 0, ry = 0, rz = 0 } = {}) {
    let g = geo.index ? geo.toNonIndexed() : geo;
    if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
    g.translate(x, y, z);
    if (mat === 'house' || mat === 'houseWhite') boxUV(g, y);
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
    if (!this.parts.has(mat)) this.parts.set(mat, []);
    this.parts.get(mat).push(g);
    return this;
  }
  // a block standing on height y, its edges chamfered so they catch the light; `top` narrows the
  // roof (1 = straight sides) and `lean` slides it aft
  block(mat, w, h, d, x, y, z = 0, { top = 1, lean = 0, ry = 0, c = 0.012 } = {}) {
    const e = Math.min(c, w / 4, d / 4, h / 3);
    const s = new THREE.Shape();
    const a = w / 2 - e, b = d / 2 - e;
    s.moveTo(-a, -d / 2);
    s.lineTo(a, -d / 2);
    s.lineTo(w / 2, -b);
    s.lineTo(w / 2, b);
    s.lineTo(a, d / 2);
    s.lineTo(-a, d / 2);
    s.lineTo(-w / 2, b);
    s.lineTo(-w / 2, -b);
    s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: h, bevelEnabled: false }).rotateX(-Math.PI / 2);
    if (top !== 1 || lean) {
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const k = p.getY(i) / h;
        p.setX(i, p.getX(i) * lerp(1, top, k) - lean * k);
        p.setZ(i, p.getZ(i) * lerp(1, top, k));
      }
      g.computeVertexNormals();
    }
    return this.put(mat, g, x, y, z, { ry });
  }
  tube(mat, r1, r2, h, x, y, z = 0, { seg = 14, rx = 0, rz = 0, ry = 0 } = {}) {
    return this.put(mat, new THREE.CylinderGeometry(r1, r2, h, seg).translate(0, h / 2, 0), x, y, z, { rx, ry, rz });
  }
  contact(w, d, x, y, z = 0) {
    return this.put('contact', new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), x, y + 0.003, z);
  }
  line(kind, ...points) {
    for (let k = 0; k + 1 < points.length; k++) this.lines[kind].push(...points[k], ...points[k + 1]);
    return this;
  }
}
// walls take the lower half of the house texture (one deck high), roofs the upper half
function boxUV(g, y0) {
  const p = g.attributes.position, n = g.attributes.normal, t = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const nx = Math.abs(n.getX(i)), ny = Math.abs(n.getY(i)), nz = Math.abs(n.getZ(i));
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    if (ny > 0.75) t.setXY(i, x, 0.53 + clamp01(z + 0.35) * 0.6);
    else t.setXY(i, nx > nz ? z + 0.37 : x, clamp01((y - y0) / WALL) * 0.48 + 0.005);
  }
}

// a gun house on its barbette, trained forward (+x) or aft
function turret(m, x, y, { s = 1, barrels = 2, aft = false, barbette = 0, elev = 0.07 } = {}) {
  const d = aft ? -1 : 1;
  const ry = aft ? Math.PI : 0;
  m.contact(0.36 * s, 0.32 * s, x, y);
  if (barbette) m.tube('fit', 0.088 * s, 0.09 * s, barbette, x, y, 0, { seg: 20 });
  const base = y + barbette;
  m.tube('dark', 0.084 * s, 0.084 * s, 0.014 * s, x, base, 0, { seg: 20 });
  // the house: a sloped face, a flat roof, the back overhanging
  const p = new THREE.Shape();
  for (const [k, [a, b]] of [[-0.115, 0.012], [0.07, 0], [0.105, 0.022], [0.055, 0.068], [-0.095, 0.076], [-0.125, 0.045]].entries()) (k ? p.lineTo(a, b) : p.moveTo(a, b));
  p.closePath();
  const W = 0.15;
  const house = new THREE.ExtrudeGeometry(p, { depth: W - 0.02, bevelEnabled: true, bevelThickness: 0.01, bevelSize: 0.008, bevelSegments: 1 }).translate(0, 0, -(W - 0.02) / 2);
  m.put('gun', house.scale(s, s, s), x, base + 0.02 * s, 0, { ry });
  // the roof in the fleet's colour, a little smaller than the house
  m.put('band', new THREE.BoxGeometry(0.135 * s, 0.006, 0.12 * s), x - d * 0.02 * s, base + 0.105 * s, 0, { rz: -d * 0.053 });
  // rangefinder ears
  m.tube('gun', 0.013 * s, 0.013 * s, 0.19 * s, x - d * 0.07 * s, base + 0.066 * s, -0.095 * s, { seg: 8, rx: Math.PI / 2 });
  for (let k = 0; k < barrels; k++) {
    const z = (k - (barrels - 1) / 2) * 0.045 * s;
    const lie = { seg: 10, rz: -d * (Math.PI / 2 - elev) };
    m.tube('canvas', 0.013 * s, 0.019 * s, 0.035 * s, x + d * 0.082 * s, base + 0.058 * s, z, lie);
    m.tube('gun', 0.0088 * s, 0.0125 * s, 0.23 * s, x + d * 0.09 * s, base + 0.058 * s, z, lie);
    m.tube('dark', 0.0105 * s, 0.0105 * s, 0.014 * s, x + d * 0.305 * s, base + 0.0735 * s, z, lie);
  }
}
// a small secondary mount on the beam, trained outward
function mount(m, x, y, z, s = 1) {
  const o = Math.sign(z) || 1;
  m.contact(0.12 * s, 0.12 * s, x, y, z);
  m.block('gun', 0.075 * s, 0.045 * s, 0.07 * s, x, y, z, { top: 0.8 });
  for (const k of [-1, 1]) m.tube('dark', 0.0045 * s, 0.0055 * s, 0.09 * s, x + k * 0.014 * s, y + 0.027 * s, z + o * 0.03 * s, { seg: 6, rx: o * 1.35 });
}
// an anti-aircraft tub: a splinter shield with a light gun pointing up
function tub(m, x, y, z, s = 1) {
  m.put('fit', new THREE.CylinderGeometry(0.036 * s, 0.034 * s, 0.028 * s, 14, 1, true), x, y + 0.014 * s, z);
  m.tube('dark', 0.034 * s, 0.034 * s, 0.004, x, y, z, { seg: 14 });
  m.tube('dark', 0.0035 * s, 0.0045 * s, 0.075 * s, x, y + 0.014 * s, z, { seg: 5, rx: Math.sign(z) * 0.75 });
}
// a raked funnel: tapering oval casing, the fleet's band, a black cap with a dark mouth, a steam pipe
function funnel(m, x, y, r, h, { mat = 'house', rake = 0.06 } = {}) {
  const oval = (g) => g.scale(1.35, 1, 0.92);
  const lie = { rz: rake };
  m.contact(r * 4.2, r * 3.2, x, y);
  m.put('fit', oval(new THREE.CylinderGeometry(r * 1.16, r * 1.22, h * 0.14, 20)).translate(0, h * 0.07, 0), x, y);
  const body = oval(new THREE.CylinderGeometry(r * 0.9, r, h, 20, 1, true)).translate(0, h / 2, 0);
  m.put(mat === 'house' ? 'fit' : 'white', body, x, y, 0, lie);
  m.put('band', oval(new THREE.CylinderGeometry(r * 0.935, r * 0.955, h * 0.15, 20, 1, true)).translate(0, h * 0.66, 0), x, y, 0, lie);
  m.put('dark', oval(new THREE.CylinderGeometry(r * 0.95, r * 0.93, h * 0.12, 20)).translate(0, h * 0.95, 0), x, y, 0, lie);
  m.put('fit', oval(new THREE.TorusGeometry(r * 0.92, r * 0.07, 6, 22).rotateX(Math.PI / 2)).translate(0, h * 1.01, 0), x, y, 0, lie);
  m.tube('fit', r * 0.1, r * 0.1, h * 1.02, x + r * 1.42, y, 0, { seg: 6, rz: rake });
  m.funnels.push([x - Math.sin(rake) * h, y + h * 1.05, 0]);
}
// a ship's boat under a canvas cover, hanging from two davits
function boat(m, x, y, z, s = 1, cover = 'canvas') {
  const hull = new THREE.SphereGeometry(1, 12, 6, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2).scale(0.085 * s, 0.03 * s, 0.026 * s);
  const top = new THREE.SphereGeometry(1, 12, 4, 0, Math.PI * 2, 0, Math.PI / 2).scale(0.085 * s, 0.012 * s, 0.026 * s);
  m.put('white', hull, x, y + 0.045 * s, z);
  m.put(cover, top, x, y + 0.045 * s, z);
  for (const k of [-1, 1]) {
    m.tube('fit', 0.004, 0.005, 0.08 * s, x + k * 0.055 * s, y, z - Math.sign(z) * 0.03 * s, { seg: 5, rx: Math.sign(z) * 0.35 });
  }
}
// a mast with yards, rigging to the deck, a turning radar at the top and a signal lamp
function mast(m, x, y, h, { tripod = false, rig = 0.5, radar = 1, spread = 0.1 } = {}) {
  m.tube('fit', 0.007, 0.013, h, x, y, 0, { seg: 8 });
  if (tripod) for (const s of [-1, 1]) m.tube('fit', 0.006, 0.009, Math.hypot(h * 0.72, 0.14), x - 0.13, y, s * 0.065, { seg: 6, rz: -Math.atan2(0.125, h * 0.72), rx: -s * Math.atan2(0.06, h * 0.72) });
  m.block('dark', 0.01, 0.009, 0.26, x, y + h * 0.78, 0, { c: 0.002 });
  m.block('dark', 0.01, 0.007, 0.16, x, y + h * 0.9, 0, { c: 0.002 });
  m.tube('fit', 0.024, 0.02, 0.02, x, y + h * 0.62, 0, { seg: 10 });
  if (radar) m.radars.push([x, y + h + 0.012, 0, radar]);
  m.lamps.push(['navWhite', x, y + h + 0.045, 0]);
  const top = [x, y + h * 0.9, 0];
  for (const s of [-1, 1]) {
    m.line('wire', [x, y + h * 0.78, s * 0.12], [x - rig * 0.4, y, s * spread]);
    m.line('wire', [x, y + h * 0.78, s * 0.12], [x + rig * 0.25, y, s * spread]);
  }
  return top;
}
// guard rails: a top wire and stanchions just inside the deck edge
function rails(m, h, from = 0.02, to = 0.985, high = 0.05) {
  const n = Math.round(h.L * 13);
  for (const s of [-1, 1]) {
    let last = null;
    for (let k = 0; k <= n; k++) {
      const t = lerp(from, to, k / n);
      const x = h.x(t, 1), y = h.deckOf(t) - 0.006, z = s * h.half(t, 1) * 0.97;
      m.line('rail', [x, y, z], [x, y + high, z]);
      if (last) {
        m.line('rail', last, [x, y + high, z]);
        m.line('rail', [last[0], last[1] - high / 2, last[2]], [x, y + high / 2, z]);
      }
      last = [x, y + high, z];
    }
  }
}
// what every foredeck has: anchor chains, a capstan pair, bollards, a breakwater, an anchor each side
function foredeck(m, h, x) {
  const y = h.deckAt(x);
  for (const s of [-1, 1]) {
    m.block('dark', 0.34, 0.006, 0.01, x + 0.05, y - 0.002, s * 0.035, { ry: s * 0.06, c: 0.001 });
    m.tube('gun', 0.016, 0.02, 0.028, x - 0.06, y - 0.004, s * 0.05, { seg: 10 });
    m.tube('dark', 0.008, 0.009, 0.022, x + 0.12, y + 0.006, s * 0.075, { seg: 8 });
    m.block('fit', 0.012, 0.035, 0.16, x - 0.17, y - 0.014, s * 0.07, { ry: s * 0.5, c: 0.002 });
    const ax = h.L / 2 - 0.34;
    m.block('dark', 0.035, 0.045, 0.012, ax, 0.07, s * (h.halfAt(ax, 0.75) + 0.012), { ry: -s * 0.42, c: 0.004 });
  }
}
const ventilators = (m, h, spots) => {
  for (const [x, z] of spots) {
    const y = h.deckAt(x);
    m.tube('fit', 0.011, 0.013, 0.045, x, y, z, { seg: 8 });
    m.put('fit', new THREE.SphereGeometry(0.018, 8, 6), x + 0.004, y + 0.05, z);
  }
};
const rafts = (m, y, spots) => {
  for (const [x, z] of spots) m.put('canvas', new THREE.TorusGeometry(0.024, 0.008, 5, 12).rotateX(Math.PI / 2).scale(1.5, 1, 0.8), x, y + 0.008, z);
};

// ---------------------------------------------------------------------
// the classes. Bow toward +x, centred on the origin, waterline at y = 0
// ---------------------------------------------------------------------
const lengthOf = (id) => SHIPS[id].len * 0.94;

function shell(m, h, { hull = 'hull', deck = 'deck' } = {}) {
  m.lines3 = h;
  m.put(hull, hullSide(h, 1)).put(hull, hullSide(h, -1));
  m.put(deck, deckStrip(h, -0.9, 0.9));
  m.put('edge', deckStrip(h, 0.9, 0.995)).put('edge', deckStrip(h, -0.995, -0.9));
  rails(m, h);
  // jackstaff at the bow, ensign staff at the stern
  const bx = h.L / 2 - 0.09, sx = -h.L / 2 + 0.06;
  m.tube('fit', 0.003, 0.004, 0.09, bx, h.deckAt(bx), 0, { seg: 5 });
  m.tube('fit', 0.004, 0.005, 0.2, sx, h.deckAt(sx), 0, { seg: 5, rz: 0.22 });
  m.flags.push([sx - 0.045, h.deckAt(sx) + 0.155, 0, 1.15]);
  const lx = h.L * 0.05;
  m.lamps.push(['navRed', lx, h.deckAt(lx) + 0.05, -h.halfAt(lx) + 0.02], ['navGreen', lx, h.deckAt(lx) + 0.05, h.halfAt(lx) - 0.02]);
}
// a lookout platform: deck-house, windows all round, an overhanging roof, wings to each side
function bridge(m, x, y, { w = 0.2, d = 0.24, h = 0.075, mat = 'house', wings = 0.4 } = {}) {
  m.block(mat, w, h, d, x, y, 0, { c: 0.03 });
  m.block('glass', w + 0.006, h * 0.34, d + 0.006, x, y + h * 0.5, 0, { c: 0.032 });
  for (let k = -3; k <= 3; k++) m.block('fit', 0.004, h * 0.36, 0.005, x + w / 2 + 0.003, y + h * 0.49, (k * d) / 8, { c: 0.001 });
  m.block(mat, w + 0.03, 0.01, d + 0.03, x, y + h, 0, { c: 0.035 });
  if (wings) m.block('fit', w * 0.5, 0.02, wings, x + 0.01, y, 0, { c: 0.01 });
}
// a gun director: a drum with a long rangefinder arm
function director(m, x, y, s = 1) {
  m.tube('fit', 0.034 * s, 0.042 * s, 0.05 * s, x, y, 0, { seg: 14 });
  m.block('gun', 0.07 * s, 0.035 * s, 0.075 * s, x, y + 0.05 * s, 0, { c: 0.014 });
  m.tube('gun', 0.01 * s, 0.01 * s, 0.24 * s, x + 0.012, y + 0.068 * s, -0.12 * s, { seg: 8, rx: Math.PI / 2 });
}

const CLASSES = {
  flagship(m) {
    const h = hullLines(lengthOf('flagship'), 0.72, { bow: 0.46, stern: 0.22 });
    shell(m, h, { deck: 'teak' });
    const y = DECK - 0.012;
    foredeck(m, h, 1.86);
    turret(m, 1.42, h.deckAt(1.42), { s: 1.3, barrels: 3 });
    turret(m, 1.0, h.deckAt(1.0), { s: 1.3, barrels: 3, barbette: 0.085 });
    turret(m, -1.42, y, { s: 1.3, barrels: 3, aft: true });
    m.contact(1.7, 0.62, -0.12, y);
    m.block('house', 1.42, 0.1, 0.44, -0.16, y, 0, { c: 0.08 });
    m.block('house', 0.72, 0.1, 0.34, 0.12, y + 0.1, 0, { c: 0.07 });
    m.contact(0.7, 0.36, 0.2, y + 0.2);
    // the forward tower, stepped back as it climbs
    m.tube('fit', 0.085, 0.09, 0.14, 0.52, y + 0.1, 0, { seg: 18 });
    m.block('house', 0.34, 0.11, 0.28, 0.32, y + 0.2, 0, { c: 0.05 });
    bridge(m, 0.36, y + 0.31, { w: 0.24, d: 0.27, wings: 0.46 });
    m.block('house', 0.19, 0.1, 0.19, 0.31, y + 0.385, 0, { top: 0.85, c: 0.03 });
    m.block('fit', 0.24, 0.012, 0.25, 0.31, y + 0.485, 0, { c: 0.04 });
    director(m, 0.33, y + 0.495, 1.15);
    mast(m, 0.2, y + 0.38, 0.42, { tripod: true, rig: 0.4, radar: 1.1 });
    funnel(m, -0.08, y + 0.19, 0.082, 0.27);
    funnel(m, -0.44, y + 0.09, 0.082, 0.33);
    // after superstructure
    m.block('house', 0.26, 0.11, 0.26, -0.74, y + 0.1, 0, { c: 0.05 });
    director(m, -0.76, y + 0.21, 0.95);
    mast(m, -0.64, y + 0.2, 0.36, { rig: -0.4, radar: 0 });
    for (const s of [-1, 1]) {
      for (const x of [0.42, 0.14, -0.2, -0.5]) mount(m, x, y + (x > 0.6 ? 0 : 0.1), s * 0.19, 0.95);
      for (const x of [-0.92, 0.66]) tub(m, x, y, s * 0.25);
      for (const x of [0.06, 0.24]) tub(m, x, y + 0.2, s * 0.135, 0.9);
      tub(m, -1.0, y, s * 0.13);
      tub(m, -1.95, h.deckAt(-1.95), s * 0.1);
      boat(m, -0.24, y, s * 0.29, 1.05);
      boat(m, -0.5, y, s * 0.29, 1.05);
      m.tube('fit', 0.006, 0.01, 0.3, -0.98, y, s * 0.2, { seg: 6, rz: -1.0, ry: 0 }); // boat cranes
    }
    rafts(m, y, [[0.8, 0.22], [0.8, -0.22], [-1.12, 0.24], [-1.12, -0.24], [-1.78, 0.12], [-1.78, -0.12]]);
    ventilators(m, h, [[0.72, 0.14], [0.72, -0.14], [-1.0, 0.0], [1.72, 0.1], [1.72, -0.1]]);
    m.tops.push([-0.86, 0.6, 0.33]);
  },
  dreadnought(m) {
    const h = hullLines(lengthOf('dreadnought'), 0.66, { bow: 0.42, stern: 0.22, rake: 0.1, sheer: 0.05 });
    shell(m, h, { deck: 'teak' });
    const y = DECK - 0.012;
    foredeck(m, h, 1.5);
    turret(m, 1.1, h.deckAt(1.1), { s: 1.2 });
    turret(m, 0.72, h.deckAt(0.72), { s: 1.2, barbette: 0.08 });
    turret(m, -0.78, y, { s: 1.2, aft: true, barbette: 0.08 });
    turret(m, -1.16, y, { s: 1.2, aft: true });
    m.contact(1.2, 0.56, 0, y);
    m.block('house', 0.98, 0.1, 0.4, 0, y, 0, { c: 0.08 });
    m.tube('fit', 0.075, 0.08, 0.13, 0.36, y + 0.1, 0, { seg: 18 });
    m.block('house', 0.28, 0.1, 0.28, 0.2, y + 0.1, 0, { c: 0.05 });
    bridge(m, 0.23, y + 0.2, { w: 0.2, d: 0.24, wings: 0.42 });
    m.block('house', 0.13, 0.06, 0.15, 0.19, y + 0.285, 0, { c: 0.03 });
    mast(m, 0.13, y + 0.2, 0.52, { tripod: true, rig: 0.4 });
    director(m, 0.2, y + 0.345, 0.95);
    funnel(m, -0.08, y + 0.09, 0.085, 0.33, { rake: 0.03 });
    funnel(m, -0.32, y + 0.09, 0.066, 0.29, { rake: 0.03 });
    m.block('house', 0.16, 0.09, 0.2, -0.46, y + 0.1, 0, { c: 0.04 });
    director(m, -0.47, y + 0.19, 0.8);
    for (const s of [-1, 1]) {
      for (const x of [0.36, 0.08, -0.2, -0.42]) mount(m, x, y, s * 0.245, 0.9);
      tub(m, 0.52, y, s * 0.2);
      tub(m, -0.58, y, s * 0.2);
      boat(m, -0.2, y + 0.1, s * 0.17, 0.95);
      boat(m, 0.02, y + 0.1, s * 0.17, 0.95);
    }
    rafts(m, y, [[0.54, 0.12], [0.54, -0.12], [-0.98, 0.2], [-0.98, -0.2]]);
    ventilators(m, h, [[0.9, 0.16], [0.9, -0.16], [-0.6, 0.0], [-1.5, 0.08], [-1.5, -0.08]]);
    m.tops.push([-0.56, 0.44, 0.27]);
  },
  // a destroyer-like escort: gun forward, torpedo tubes amidships, depth charges aft
  frigate(m) {
    const h = hullLines(lengthOf('frigate'), 0.5, { bow: 0.5, stern: 0.2, sheer: 0.085, rake: 0.16 });
    shell(m, h);
    const y = DECK - 0.012;
    foredeck(m, h, 1.04);
    turret(m, 0.8, h.deckAt(0.8), { s: 0.8, barrels: 2 });
    turret(m, 0.56, h.deckAt(0.56), { s: 0.8, barrels: 2, barbette: 0.06 });
    turret(m, -0.96, y, { s: 0.8, aft: true });
    m.contact(0.5, 0.4, 0.22, y);
    m.block('house', 0.42, 0.1, 0.3, 0.22, y, 0, { c: 0.06 });
    m.block('house', 0.24, 0.08, 0.24, 0.26, y + 0.1, 0, { c: 0.05 });
    bridge(m, 0.27, y + 0.18, { w: 0.15, d: 0.2, h: 0.065, wings: 0.32 });
    director(m, 0.23, y + 0.25, 0.75);
    mast(m, 0.1, y + 0.1, 0.5, { tripod: true, rig: 0.35, radar: 0.85 });
    m.block('house', 0.5, 0.06, 0.2, -0.26, y, 0, { c: 0.04 });
    funnel(m, -0.12, y + 0.05, 0.06, 0.25, { rake: 0.12 });
    funnel(m, -0.38, y + 0.05, 0.056, 0.23, { rake: 0.12 });
    // a bank of torpedo tubes on a turntable
    m.contact(0.3, 0.26, -0.64, y);
    m.tube('gun', 0.06, 0.07, 0.03, -0.64, y, 0, { seg: 16 });
    for (let k = -1.5; k <= 1.5; k++) m.tube('gun', 0.0145, 0.0145, 0.26, -0.77, y + 0.046, k * 0.033, { seg: 10, rz: -Math.PI / 2 });
    m.block('house', 0.14, 0.08, 0.14, -0.8, y, 0, { c: 0.03 });
    for (const s of [-1, 1]) {
      tub(m, 0.02, y + 0.06, s * 0.13);
      tub(m, -0.52, y, s * 0.17);
      boat(m, -0.24, y, s * 0.18, 0.85);
      m.block('dark', 0.16, 0.025, 0.035, -1.26, h.deckAt(-1.26), s * 0.09, { c: 0.006 }); // depth-charge rails
    }
    rafts(m, y, [[0.46, 0.16], [0.46, -0.16], [-1.1, 0.12], [-1.1, -0.12]]);
    ventilators(m, h, [[-0.5, 0.06], [-0.5, -0.06]]);
    m.tops.push([-0.5, 0.42, 0.25]);
  },
  // a white coast-guard cutter with a red slash and a helicopter deck
  cutter(m) {
    const h = hullLines(lengthOf('cutter'), 0.56, { bow: 0.46, stern: 0.14, sheer: 0.1, rake: 0.18 });
    shell(m, h, { hull: 'hullWhite' });
    const y = DECK - 0.012;
    foredeck(m, h, 1.02);
    turret(m, 0.76, h.deckAt(0.76), { s: 0.75, barrels: 1 });
    // the slash, laid on the plating
    for (const s of [-1, 1])
      for (const [x, w] of [[0.5, 0.07], [0.42, 0.025]]) {
        const g = grid(5, 6, (i, j) => {
          const v = lerp(HULL_WL + 0.09, 0.985, (s > 0 ? j : 5 - j) / 5);
          const px = x + (i / 4 - 0.5) * w + (v - 0.7) * 0.12;
          const t = clamp01((px + h.L / 2) / h.L);
          return [h.x(t, v), h.y(t, v), s * (h.half(t, v) + 0.004), 0, 0];
        });
        m.put('red', g);
      }
    m.contact(1.0, 0.46, 0.06, y);
    m.block('houseWhite', 0.84, 0.11, 0.38, 0.08, y, 0, { c: 0.06 });
    m.block('houseWhite', 0.46, 0.09, 0.32, 0.22, y + 0.11, 0, { c: 0.06 });
    bridge(m, 0.3, y + 0.2, { w: 0.24, d: 0.3, mat: 'houseWhite', wings: 0.42 });
    mast(m, 0.18, y + 0.2, 0.4, { rig: 0.3 });
    funnel(m, -0.12, y + 0.1, 0.075, 0.18, { mat: 'white', rake: 0.1 });
    m.block('houseWhite', 0.24, 0.1, 0.28, -0.24, y + 0.11, 0, { c: 0.03 });
    // the flight deck and its painted ring
    m.contact(0.75, 0.52, -0.86, y);
    m.block('deck', 0.68, 0.014, 0.46, -0.86, y + 0.004, 0, { c: 0.05 });
    m.put('white', new THREE.RingGeometry(0.15, 0.165, 36).rotateX(-Math.PI / 2), -0.86, y + 0.0205, 0);
    for (const s of [-1, 1]) {
      m.block('white', 0.09, 0.001, 0.012, -0.86, y + 0.0195, s * 0.035, { c: 0.001 });
      boat(m, 0.1, y + 0.11, s * 0.18, 0.95, 'orange');
      boat(m, -0.14, y + 0.0, s * 0.215, 0.9, 'orange');
      rafts(m, y, [[0.56, s * 0.16]]);
    }
    m.block('white', 0.012, 0.001, 0.07, -0.86, y + 0.0195, 0, { c: 0.001 });
    m.tops.push([-0.36, 0.5, 0.32]);
  },
  patrol(m) {
    const h = hullLines(lengthOf('patrol'), 0.44, { bow: 0.55, stern: 0.08, sheer: 0.075, rake: 0.16 });
    shell(m, h);
    const y = DECK - 0.012;
    turret(m, 0.5, h.deckAt(0.5), { s: 0.62, barrels: 1 });
    m.contact(0.66, 0.36, 0.0, y);
    m.block('house', 0.52, 0.08, 0.28, 0, y, 0, { c: 0.05 });
    m.block('house', 0.24, 0.08, 0.23, 0.07, y + 0.08, 0, { top: 0.88, lean: 0.015, c: 0.035 });
    m.block('glass', 0.235, 0.03, 0.225, 0.064, y + 0.115, 0, { top: 0.95, lean: 0.004, c: 0.035 });
    mast(m, -0.02, y + 0.15, 0.26, { rig: 0.3, radar: 0.75, spread: 0.08 });
    funnel(m, -0.2, y + 0.07, 0.042, 0.1, { rake: 0.15 });
    // an inflatable on its cradle, tubs and rafts
    m.put('dark', new THREE.CapsuleGeometry(0.016, 0.16, 3, 8).rotateZ(Math.PI / 2), -0.52, y + 0.035, 0.05);
    m.put('dark', new THREE.CapsuleGeometry(0.016, 0.16, 3, 8).rotateZ(Math.PI / 2), -0.52, y + 0.035, -0.05);
    m.block('orange', 0.18, 0.016, 0.09, -0.52, y + 0.022, 0, { c: 0.01 });
    for (const s of [-1, 1]) {
      tub(m, -0.3, y, s * 0.14, 0.95);
      rafts(m, y, [[0.33, s * 0.11]]);
    }
    m.tube('dark', 0.008, 0.009, 0.02, 0.72, h.deckAt(0.72), 0, { seg: 8 });
    m.tops.push([-0.26, 0.26, 0.26]);
  },
  // mostly under water: a rounded pressure hull, a flat casing, the sail
  submarine(m) {
    const L = lengthOf('submarine');
    const R = 0.165;
    const pts = Array.from({ length: 33 }, (_, k) => {
      const u = k / 32;
      const nose = u > 0.86 ? Math.sqrt(Math.max(0, 1 - ((u - 0.86) / 0.14) ** 2.2)) : 1;
      const tail = u < 0.32 ? 1 - ((0.32 - u) / 0.32) ** 2 * 0.93 : 1;
      return new THREE.Vector2(Math.max(0.0005, R * nose * tail), lerp(-L / 2, L / 2, u));
    });
    m.put('sub', new THREE.LatheGeometry(pts, 28).rotateZ(-Math.PI / 2), 0, -0.055, 0);
    m.block('sub', L * 0.66, 0.03, 0.15, 0.06, 0.088, 0, { c: 0.05, top: 0.96 });
    m.contact(0.62, 0.22, 0.28, 0.118);
    // the sail: a thin teardrop
    const foil = new THREE.Shape();
    foil.moveTo(0.19, 0);
    foil.bezierCurveTo(0.17, 0.065, 0.02, 0.062, -0.2, 0);
    foil.bezierCurveTo(0.02, -0.062, 0.17, -0.065, 0.19, 0);
    m.put('sub', new THREE.ExtrudeGeometry(foil, { depth: 0.19, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.008, bevelSegments: 2, curveSegments: 14 }).rotateX(-Math.PI / 2), 0.28, 0.115, 0);
    const band = new THREE.ExtrudeGeometry(foil, { depth: 0.022, bevelEnabled: false, curveSegments: 14 }).rotateX(-Math.PI / 2).scale(1.06, 1, 1.22);
    m.put('band', band, 0.28, 0.245, 0);
    m.block('sub', 0.1, 0.012, 0.36, 0.34, 0.215, 0, { c: 0.03 });
    m.block('glass', 0.012, 0.018, 0.05, 0.452, 0.283, 0, { c: 0.004 });
    m.tube('dark', 0.006, 0.008, 0.17, 0.32, 0.31, 0, { seg: 8 });
    m.tube('dark', 0.005, 0.007, 0.12, 0.25, 0.31, 0, { seg: 8 });
    m.tube('fit', 0.004, 0.005, 0.2, 0.17, 0.31, 0, { seg: 6 });
    m.block('sub', 0.13, 0.2, 0.014, -L / 2 + 0.12, -0.1, 0, { top: 0.75, c: 0.004 });
    m.block('sub', 0.11, 0.012, 0.36, -L / 2 + 0.15, -0.055, 0, { c: 0.03 });
    for (const x of [0.86, -0.3, -0.62]) m.tube('dark', 0.03, 0.03, 0.004, x, 0.118, 0, { seg: 14 });
    for (const s of [-1, 1]) {
      m.line('rail', [1.0, 0.118, s * 0.045], [1.0, 0.16, s * 0.045], [0.52, 0.16, s * 0.055], [0.52, 0.118, s * 0.055]);
      m.line('rail', [0.76, 0.118, s * 0.05], [0.76, 0.16, s * 0.05]);
    }
    m.line('wire', [0.46, 0.3, 0], [1.24, 0.1, 0]).line('wire', [0.1, 0.3, 0], [-1.05, 0.05, 0]);
    m.flags.push([0.17, 0.47, 0, 1]);
    m.tops.push([0.06, 0.5, 0.32]);
    m.lines3 = {
      L,
      W: 0.3,
      deckAt: (x) => (Math.abs(x - 0.06) < L * 0.33 ? 0.118 : 0.075),
      // where the round hull meets the water
      half(t) {
        const p = pts[Math.round(clamp01(t) * 32)];
        return Math.sqrt(Math.max(0.0001, p.x ** 2 - 0.055 ** 2));
      },
      x: (t) => lerp(-L / 2, L / 2, t),
    };
  },
};

// The strip of water along a hull: u runs round the ship, v from the plating (0) outward (1). The
// scene draws lapping foam on it.
function skirtGeometry(h, sub) {
  const N = 48;
  const ring = [];
  const v = HULL_WL;
  for (let k = 0; k <= N; k++) ring.push([k / N, 1]);
  for (let k = N; k >= 0; k--) ring.push([k / N, -1]);
  const pts = ring.map(([t, s]) => [h.x(sub ? lerp(0.05, 0.97, t) : t, v), s * h.half(sub ? lerp(0.05, 0.97, t) : t, v)]);
  let run = 0;
  const M = pts.length;
  return grid(M + 1, 4, (i, j) => {
    const [x, z] = pts[i % M], a = pts[(i - 1 + M) % M], b = pts[(i + 1) % M];
    if (j === 0 && i) run += Math.hypot(x - a[0], z - a[1]);
    // outward normal of the outline (the outline runs clockwise seen from above)
    let nx = -(b[1] - a[1]), nz = b[0] - a[0];
    const n = Math.hypot(nx, nz) || 1;
    nx /= n;
    nz /= n;
    if (nx * x * 0.05 + nz * z < 0 && Math.abs(z) > 0.01) {
      nx = -nx;
      nz = -nz;
    }
    const out = [-0.03, 0.03, 0.09, 0.17][j];
    return [x + nx * out, 0, z + nz * out, run, j / 3];
  });
}

const models = new Map();
function modelFor(id) {
  let built = models.get(id);
  if (built) return built;
  const m = new Model(id);
  CLASSES[id](m);
  const meshes = [];
  for (const [key, geos] of m.parts) {
    const g = mergeGeometries(geos);
    geos.forEach((x) => x.dispose());
    share(g);
    meshes.push([key, g]);
  }
  const lines = [];
  for (const [key, seg] of Object.entries(m.lines)) {
    if (!seg.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(seg, 3));
    share(g);
    lines.push([key, g]);
  }
  const skirt = skirtGeometry(m.lines3, id === 'submarine');
  share(skirt);
  built = { m, h: m.lines3, meshes, lines, skirt };
  models.set(id, built);
  return built;
}

const navGeo = new THREE.SphereGeometry(0.011, 8, 6);
const flagGeo = new THREE.PlaneGeometry(0.15, 0.09, 10, 3).translate(0.075, 0, 0).rotateY(Math.PI); // hoist at the origin, flying aft
const numberGeo = new THREE.PlaneGeometry(0.17, 0.085);
const radarGeo = mergeGeometries([
  new THREE.CylinderGeometry(0.008, 0.008, 0.03, 6),
  new THREE.CylinderGeometry(0.055, 0.055, 0.15, 10, 1, true, -0.55, 1.1).rotateX(Math.PI / 2).scale(1, 0.5, 1).translate(-0.03, 0.028, 0),
]);
share(navGeo, flagGeo, numberGeo, radarGeo);

// A ship lying along +x (bow at +x), centred on the origin, waterline at y = 0. `foam` is the
// material for the water lapping round it (left out for the placement ghost).
export function buildShip(id, flagColor = '#ffffff', foam = null) {
  const { m, h, meshes, lines, skirt } = modelFor(id);
  const paint = fleetMats(flagColor);
  const g = new THREE.Group();
  const mesh = (geo, mat, cast = true) => {
    const o = new THREE.Mesh(geo, mat);
    o.castShadow = cast;
    o.receiveShadow = true;
    g.add(o);
    return o;
  };
  for (const [key, geo] of meshes) {
    const o = mesh(geo, key === 'band' ? paint.band : MAT[key], key !== 'contact');
    if (key === 'contact') o.userData.decal = true;
  }
  for (const [key, geo] of lines) g.add(new THREE.LineSegments(geo, MAT[key]));
  for (const [x, y, z, s] of m.flags) {
    const f = mesh(flagGeo, paint.flag);
    f.position.set(x, y, z);
    f.scale.setScalar(s);
  }
  for (const [key, x, y, z] of m.lamps) {
    const lamp = mesh(navGeo, MAT[key], false);
    lamp.position.set(x, y, z);
    lamp.userData.lamp = true;
  }
  const radars = m.radars.map(([x, y, z, s]) => {
    const r = mesh(radarGeo, MAT.radar);
    r.position.set(x, y, z);
    r.scale.setScalar(s);
    r.rotation.y = Math.random() * 6;
    return r;
  });
  if (HULL_NUMBERS[id]) {
    // on both bows, turned and tilted to lie on the flare
    const x = h.L * 0.29, v = 0.76, e = 0.05;
    const t = (x + h.L / 2) / h.L;
    const yaw = Math.atan2(h.half(t - e, v) - h.half(t + e, v), 2 * e * h.L);
    const tilt = Math.atan2(h.half(t, v + 0.12) - h.half(t, v - 0.12), h.y(t, v + 0.12) - h.y(t, v - 0.12));
    for (const s of [-1, 1]) {
      const n = mesh(numberGeo, numberMat(id), false);
      n.userData.decal = true;
      n.position.set(h.x(t, v), h.y(t, v), s * (h.half(t, v) + 0.004));
      n.rotation.set(tilt, s > 0 ? yaw : Math.PI - yaw, 0, 'YXZ');
      n.renderOrder = 1;
    }
  }
  if (foam) {
    const f = mesh(skirt, foam, false);
    f.position.y = 0.014;
    f.renderOrder = 1;
    f.userData = { decal: true, foam: true };
  }
  // small stuff and flat decals stay out of the water's mirror (it only draws layer 0)
  g.traverse((o) => (o.isLine || o.userData.decal || o.userData.lamp) && o.layers.set(1));
  g.userData = {
    id,
    len: SHIPS[id].len,
    funnels: m.funnels.map((p) => new THREE.Vector3(...p)),
    radars,
    beam: h.W,
    deckAt: h.deckAt,
    // how high to light a fire at x along the ship: on the deck, or on top of what stands there
    topAt: (x) => m.tops.reduce((y, [a, b, top]) => (x > a - 0.1 && x < b + 0.1 ? Math.max(y, top) : y), h.deckAt(x) + 0.08),
  };
  return g;
}
