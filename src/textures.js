// Procedural textures and sprites (no image files needed).

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function canvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}
// draw fn at all 9 wrap offsets so the texture tiles seamlessly
function wrapDraw(ctx, size, x, y, r, fn) {
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      const px = x + dx * size;
      const py = y + dy * size;
      if (px + r < 0 || px - r > size || py + r < 0 || py - r > size) continue;
      fn(px, py);
    }
}
function periodicNoise(size, cells, rnd) {
  const g = new Float32Array(cells * cells);
  for (let i = 0; i < g.length; i++) g[i] = rnd();
  const out = new Float32Array(size * size);
  const f = cells / size;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const gx = x * f;
      const gy = y * f;
      const x0 = Math.floor(gx);
      const y0 = Math.floor(gy);
      const fx = gx - x0;
      const fy = gy - y0;
      const sx = fx * fx * (3 - 2 * fx);
      const sy = fy * fy * (3 - 2 * fy);
      const x1 = (x0 + 1) % cells;
      const y1 = (y0 + 1) % cells;
      const a = g[y0 * cells + x0];
      const b = g[y0 * cells + x1];
      const c = g[y1 * cells + x0];
      const d = g[y1 * cells + x1];
      out[y * size + x] = a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    }
  return out;
}

function makeGrain() {
  const c = canvas(256);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(256, 256);
  const rnd = mulberry(11);
  for (let i = 0; i < 256 * 256; i++) {
    const v = 128 + (rnd() + rnd() - 1) * 26;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
function makeBlotch() {
  const size = 256;
  const c = canvas(size);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const rnd = mulberry(23);
  const n1 = periodicNoise(size, 4, rnd);
  const n2 = periodicNoise(size, 16, rnd);
  const n3 = periodicNoise(size, 64, rnd);
  for (let i = 0; i < size * size; i++) {
    const v = 128 + (n1[i] - 0.5) * 70 + (n2[i] - 0.5) * 46 + (n3[i] - 0.5) * 26;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
function makeGrass() {
  const size = 128; // 8 m at 16 px/m
  const c = canvas(size);
  const ctx = c.getContext('2d');
  const rnd = mulberry(5);
  for (let i = 0; i < 520; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const light = rnd() < 0.45;
    ctx.strokeStyle = light ? `rgba(222,240,160,${0.1 + rnd() * 0.14})` : `rgba(40,82,30,${0.08 + rnd() * 0.14})`;
    ctx.lineWidth = 1 + rnd() * 1.2;
    ctx.lineCap = 'round';
    const a = -Math.PI / 2 + (rnd() - 0.5) * 1.2;
    const l = 1.5 + rnd() * 3.5;
    wrapDraw(ctx, size, x, y, 6, (px, py) => {
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.cos(a) * l, py + Math.sin(a) * l);
      ctx.stroke();
    });
  }
  return c;
}
function makeLitter() {
  // forest floor: needles, moss patches, twigs
  const size = 128;
  const c = canvas(size);
  const ctx = c.getContext('2d');
  const rnd = mulberry(8);
  for (let i = 0; i < 260; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const r = 1 + rnd() * 3.5;
    const t = rnd();
    ctx.fillStyle = t < 0.4 ? `rgba(40,70,30,${0.1 + rnd() * 0.12})` : t < 0.75 ? `rgba(150,130,80,${0.08 + rnd() * 0.1})` : `rgba(190,215,130,${0.08 + rnd() * 0.1})`;
    wrapDraw(ctx, size, x, y, r, (px, py) => {
      ctx.beginPath();
      ctx.ellipse(px, py, r, r * (0.5 + rnd() * 0.5), rnd() * 3, 0, 6.3);
      ctx.fill();
    });
  }
  return c;
}
function makeCanopy() {
  // dense tree crowns seen from above, used for forests at low zoom
  const size = 64;
  const c = canvas(size);
  const ctx = c.getContext('2d');
  const rnd = mulberry(3);
  ctx.fillStyle = '#4a7a41';
  ctx.fillRect(0, 0, size, size);
  const cols = ['#3d6b3a', '#46763f', '#52854a', '#5c9051', '#356238', '#4d7f52', '#689a56'];
  for (let i = 0; i < 150; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const r = 2 + rnd() * 2.6;
    const col = cols[Math.floor(rnd() * cols.length)];
    wrapDraw(ctx, size, x, y, r + 2, (px, py) => {
      ctx.fillStyle = 'rgba(20,45,28,0.35)';
      ctx.beginPath();
      ctx.arc(px + 0.9, py - 0.8, r, 0, 6.3);
      ctx.fill();
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, 6.3);
      ctx.fill();
      ctx.fillStyle = 'rgba(190,225,130,0.22)';
      ctx.beginPath();
      ctx.arc(px - r * 0.3, py + r * 0.3, r * 0.45, 0, 6.3);
      ctx.fill();
    });
  }
  return c;
}
function makePaving() {
  const size = 64; // 4 m at 16 px/m; stones 0.5 x 0.25 m
  const c = canvas(size);
  const ctx = c.getContext('2d');
  const rnd = mulberry(41);
  for (let row = 0; row < 16; row++)
    for (let col = 0; col < 8; col++) {
      const x = col * 8 + (row % 2) * 4;
      const v = rnd();
      ctx.fillStyle = v < 0.5 ? `rgba(0,0,0,${v * 0.1})` : `rgba(255,255,255,${(v - 0.5) * 0.12})`;
      ctx.fillRect(x % size, row * 4, 8, 4);
      if (x + 8 > size) ctx.fillRect(0, row * 4, x + 8 - size, 4);
    }
  ctx.strokeStyle = 'rgba(60,55,45,0.2)';
  ctx.lineWidth = 0.6;
  ctx.beginPath();
  for (let row = 0; row <= 16; row++) {
    ctx.moveTo(0, row * 4 + 0.5);
    ctx.lineTo(size, row * 4 + 0.5);
    for (let col = 0; col <= 8; col++) {
      const x = col * 8 + (row % 2) * 4 + 0.5;
      ctx.moveTo(x % size, row * 4);
      ctx.lineTo(x % size, row * 4 + 4);
    }
  }
  ctx.stroke();
  return c;
}
function makeCobble() {
  const size = 64; // 4 m; stones ~0.2 m
  const c = canvas(size);
  const ctx = c.getContext('2d');
  const rnd = mulberry(77);
  for (let row = 0; row < 18; row++)
    for (let col = 0; col < 18; col++) {
      const x = (col + 0.5 + (row % 2) * 0.5 + (rnd() - 0.5) * 0.2) * (size / 18);
      const y = (row + 0.5 + (rnd() - 0.5) * 0.2) * (size / 18);
      const v = rnd();
      ctx.fillStyle = v < 0.5 ? `rgba(30,25,20,${0.08 + v * 0.2})` : `rgba(255,250,235,${(v - 0.5) * 0.3})`;
      wrapDraw(ctx, size, x, y, 2, (px, py) => {
        ctx.beginPath();
        ctx.ellipse(px, py, 1.5, 1.3, 0, 0, 6.3);
        ctx.fill();
      });
    }
  return c;
}
function makeWaves() {
  const size = 256; // 32 m at 8 px/m
  const c = canvas(size);
  const ctx = c.getContext('2d');
  const rnd = mulberry(19);
  ctx.lineCap = 'round';
  for (let i = 0; i < 150; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const l = 8 + rnd() * 22;
    const light = rnd() < 0.55;
    ctx.strokeStyle = light ? `rgba(225,243,255,${0.07 + rnd() * 0.1})` : `rgba(10,45,95,${0.05 + rnd() * 0.08})`;
    ctx.lineWidth = 1 + rnd() * 1.4;
    const bend = (rnd() - 0.5) * 5;
    wrapDraw(ctx, size, x, y, l, (px, py) => {
      ctx.beginPath();
      ctx.moveTo(px - l / 2, py);
      ctx.quadraticCurveTo(px, py + bend, px + l / 2, py + (rnd() - 0.5) * 2);
      ctx.stroke();
    });
  }
  return c;
}
function makeSpeckle(seed, dark, light, count) {
  const size = 64;
  const c = canvas(size);
  const ctx = c.getContext('2d');
  const rnd = mulberry(seed);
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = rnd() < 0.5 ? dark.replace('A', (0.1 + rnd() * 0.2).toFixed(2)) : light.replace('A', (0.1 + rnd() * 0.2).toFixed(2));
    const r = 0.5 + rnd() * 1.2;
    ctx.fillRect(rnd() * size, rnd() * size, r, r);
  }
  return c;
}
function makeReeds() {
  const size = 64; // 8 m at 8 px/m
  const c = canvas(size);
  const ctx = c.getContext('2d');
  const rnd = mulberry(55);
  for (let i = 0; i < 70; i++) {
    const x = rnd() * size;
    const y = 3 + rnd() * (size - 6);
    ctx.strokeStyle = rnd() < 0.5 ? 'rgba(60,110,90,0.35)' : 'rgba(90,140,170,0.3)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 2.5 + rnd() * 2, y);
    ctx.stroke();
  }
  return c;
}
function makeFurrows() {
  const size = 32; // 4 m at 8 px/m
  const c = canvas(size);
  const ctx = c.getContext('2d');
  for (let y = 0; y < size; y += 4) {
    ctx.fillStyle = 'rgba(110,95,40,0.13)';
    ctx.fillRect(0, y, size, 1.6);
    ctx.fillStyle = 'rgba(255,250,200,0.1)';
    ctx.fillRect(0, y + 2, size, 1);
  }
  return c;
}
function makeGraves() {
  const size = 96; // 12 m at 8 px/m
  const c = canvas(size);
  const ctx = c.getContext('2d');
  const rnd = mulberry(90);
  for (let row = 0; row < 4; row++)
    for (let col = 0; col < 6; col++) {
      if (rnd() < 0.2) continue;
      const x = col * 16 + 5 + rnd() * 2;
      const y = row * 24 + 8 + rnd() * 2;
      ctx.fillStyle = 'rgba(30,40,30,0.25)';
      ctx.fillRect(x + 1, y - 1, 6, 3);
      ctx.fillStyle = rnd() < 0.5 ? '#8f9290' : '#6f7272';
      ctx.fillRect(x, y, 6, 3);
    }
  return c;
}

// ---------------------------------------------------------------- trees
const TREE_PAL = [
  // broadleaf, birch, spruce, pine, bush: [outline, base, mid, light]
  ['#35652e', '#4a8539', '#5d9a45', '#83bb58'],
  ['#557f35', '#74a245', '#8fb957', '#b6d578'],
  ['#1f4430', '#2c5a3b', '#3b6f48', '#5a8d5d'],
  ['#2f5540', '#44704f', '#55865c', '#7ba673'],
  ['#3f6f33', '#57903f', '#6aa54b', '#8ec564'],
];
const TREE_S = 128; // sprite size in pixels
function treeSprite(type, variant, dark) {
  const S = TREE_S;
  const R = (S * 43) / 96;
  const c = canvas(S);
  const ctx = c.getContext('2d');
  const rnd = mulberry(1000 + type * 37 + variant * 101);
  const [co, cb, cm, cl] = TREE_PAL[type];
  ctx.translate(S / 2, S / 2);
  ctx.rotate(variant * 1.9);
  const blob = (n, ring, rad, jitter, col) => {
    ctx.fillStyle = col;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rnd() * 0.6;
      const d = ring * R * (0.75 + rnd() * 0.5);
      const r = rad * R * (0.8 + rnd() * jitter);
      ctx.beginPath();
      ctx.arc(Math.cos(a) * d, Math.sin(a) * d, r, 0, 6.3);
      ctx.fill();
    }
  };
  if (type === 2) {
    // spruce: layered star
    const star = (spikes, r0, r1, col, rot) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      for (let i = 0; i < spikes * 2; i++) {
        const a = rot + (i / (spikes * 2)) * Math.PI * 2;
        const r = (i % 2 ? r1 : r0) * R * (0.92 + rnd() * 0.16);
        ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.closePath();
      ctx.fill();
    };
    star(13, 1, 0.66, co, 0);
    star(13, 0.9, 0.58, cb, 0.05);
    star(11, 0.64, 0.4, cm, 0.4);
    star(8, 0.36, 0.2, cl, 0.9);
  } else if (type === 3) {
    // pine: irregular open clumps
    blob(6, 0.56, 0.44, 0.3, co);
    blob(6, 0.54, 0.38, 0.3, cb);
    blob(5, 0.4, 0.3, 0.4, cm);
    blob(4, 0.3, 0.16, 0.5, cl);
  } else {
    const lobes = type === 1 ? 11 : type === 4 ? 6 : 9;
    blob(lobes, 0.56, 0.44, 0.25, co);
    ctx.beginPath();
    ctx.fillStyle = co;
    ctx.arc(0, 0, R * 0.6, 0, 6.3);
    ctx.fill();
    blob(lobes, 0.52, 0.4, 0.25, cb);
    ctx.beginPath();
    ctx.fillStyle = cb;
    ctx.arc(0, 0, R * 0.58, 0, 6.3);
    ctx.fill();
    blob(type === 1 ? 9 : 7, 0.34, 0.3, 0.4, cm);
    blob(type === 1 ? 8 : 5, 0.3, 0.15, 0.6, cl);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  // directional light: sun from the south-west (lower left), shade on the north-east
  ctx.globalCompositeOperation = 'source-atop';
  const g = ctx.createLinearGradient(S * 0.2, S * 0.8, S * 0.8, S * 0.2);
  g.addColorStop(0, 'rgba(255,255,190,0.16)');
  g.addColorStop(0.5, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,20,30,0.34)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  if (dark) {
    ctx.fillStyle = 'rgba(8,24,22,0.3)';
    ctx.fillRect(0, 0, S, S);
  }
  ctx.globalCompositeOperation = 'source-over';
  return c;
}
function shadowSprite() {
  const S = 64;
  const c = canvas(S);
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(S / 2, S / 2, S * 0.18, S / 2, S / 2, S / 2);
  g.addColorStop(0, 'rgba(12,26,32,0.36)');
  g.addColorStop(0.7, 'rgba(12,26,32,0.26)');
  g.addColorStop(1, 'rgba(12,26,32,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  return c;
}


// Window grid textures: one cell = one bay wide and one storey high, transparent where the wall shows.
// A sheet of WIN_NX x WIN_NY cells: a wall gets its windows as a piece of the sheet drawn onto it, which
// the browser does in batches. (Filling each wall with a repeating pattern, as before, cost a state
// change per wall and was the most expensive thing in a frame.)
export const WIN_NX = 16;
export const WIN_NY = 8;
function windowTexture(kind, cell) {
  const c = canvas(cell * WIN_NX, cell * WIN_NY);
  const ctx = c.getContext('2d');
  const rnd = mulberry(kind === 'res' ? 301 : kind === 'com' ? 302 : 303);
  for (let j = 0; j < WIN_NY; j++)
    for (let i = 0; i < WIN_NX; i++) {
      const x = i * cell;
      const y = j * cell;
      if (kind === 'church' || kind === 'slit') {
        // One tall window per bay, the whole height of the wall (y runs up the wall): a pointed one
        // with a light surround for a church, a narrow slit for modern concrete.
        const slit = kind === 'slit';
        const w = (slit ? 0.11 : 0.26) * cell;
        const x0 = x + cell / 2 - w / 2;
        const y0 = y + (slit ? 0.03 : 0.16) * cell;
        const y1 = y + (slit ? 0.97 : 0.66) * cell;
        const tip = slit ? y1 : y + 0.84 * cell;
        const shape = (grow) => {
          ctx.beginPath();
          ctx.moveTo(x0 - grow, y0 - grow);
          ctx.lineTo(x0 + w + grow, y0 - grow);
          ctx.lineTo(x0 + w + grow, y1);
          ctx.lineTo(x0 + w / 2, tip + grow * 1.6);
          ctx.lineTo(x0 - grow, y1);
          ctx.closePath();
          ctx.fill();
        };
        if (!slit && cell >= 48) {
          ctx.fillStyle = 'rgba(238,232,214,0.6)';
          shape(Math.max(1, cell / 28));
        }
        ctx.fillStyle = slit ? 'rgba(44,52,66,0.82)' : 'rgba(34,42,62,0.92)';
        shape(0);
        ctx.fillStyle = 'rgba(170,200,230,0.2)';
        ctx.fillRect(x0, y0 + (y1 - y0) * 0.5, w, (y1 - y0) * 0.5);
        continue;
      }
      let wx = 0.2;
      let ww = 0.6;
      let wy = 0.24; // measured from the floor line upwards
      let wh = 0.5;
      if (kind === 'com') {
        wx = 0.04;
        ww = 0.92;
        wy = 0.2;
        wh = 0.62;
      } else if (kind === 'ind') {
        wx = 0.3;
        ww = 0.4;
        wy = 0.52;
        wh = 0.26;
      }
      const tone = rnd();
      ctx.fillStyle = tone < 0.7 ? 'rgba(52,64,82,0.9)' : tone < 0.88 ? 'rgba(74,92,112,0.9)' : 'rgba(118,128,122,0.9)';
      ctx.fillRect(x + wx * cell, y + wy * cell, ww * cell, wh * cell);
      // reflection and frame
      ctx.fillStyle = 'rgba(190,215,235,0.22)';
      ctx.fillRect(x + wx * cell, y + (wy + wh * 0.55) * cell, ww * cell, wh * 0.45 * cell);
      ctx.fillStyle = 'rgba(245,245,238,0.5)';
      ctx.fillRect(x + wx * cell, y + (wy + wh) * cell - 1, ww * cell, Math.max(1, cell / 32));
      if (kind === 'res' && cell >= 48) {
        ctx.fillStyle = 'rgba(232,232,224,0.55)';
        ctx.fillRect(x + (wx + ww / 2) * cell - 1, y + wy * cell, 2, wh * cell);
      }
    }
  return c;
}

export const TREE_VARIANTS = 3;
export const TREE_SPRITE_SCALE = 96 / 86; // sprite size relative to crown diameter
// crown height above ground as a multiple of crown radius, per tree type
export const TREE_HEIGHT = [3.1, 3.9, 5.8, 4.4, 1.1];

export function makeTextures() {
  const scratch = canvas(4).getContext('2d');
  const pat = (cv, pxPerM) => {
    const p = scratch.createPattern(cv, 'repeat');
    if (pxPerM) p.setTransform(new DOMMatrix().scale(1 / pxPerM));
    return p;
  };
  const trees = [];
  const treesDark = [];
  for (let t = 0; t < 5; t++) {
    trees.push([]);
    treesDark.push([]);
    for (let v = 0; v < TREE_VARIANTS; v++) {
      trees[t].push(treeSprite(t, v, false));
      treesDark[t].push(treeSprite(t, v, true));
    }
  }
  const canopy = makeCanopy();
  // all tree sprites in one image: the browser can then draw thousands of them in a few batches
  const treeAtlas = canvas(TREE_S * TREE_VARIANTS * 2, TREE_S * 5);
  const actx = treeAtlas.getContext('2d');
  for (let t = 0; t < 5; t++)
    for (let v = 0; v < TREE_VARIANTS; v++) {
      actx.drawImage(trees[t][v], v * 2 * TREE_S, t * TREE_S);
      actx.drawImage(treesDark[t][v], (v * 2 + 1) * TREE_S, t * TREE_S);
    }
  const windows = {};
  for (const kind of ['res', 'com', 'ind', 'church', 'slit']) {
    windows[kind] = { big: { cell: 64, sheet: windowTexture(kind, 64) }, small: { cell: 20, sheet: windowTexture(kind, 20) } };
  }
  return {
    treeAtlas,
    treeCell: TREE_S,
    windows,
    grainCanvas: makeGrain(),
    grain: null, // created per use (identity pattern)
    blotch: pat(makeBlotch(), 1),
    grass: pat(makeGrass(), 16),
    litter: pat(makeLitter(), 16),
    canopyCanvas: canopy,
    paving: pat(makePaving(), 16),
    cobble: pat(makeCobble(), 16),
    waves: pat(makeWaves(), 8),
    wavesCanvas: makeWaves(),
    sand: pat(makeSpeckle(61, 'rgba(120,100,60,A)', 'rgba(255,250,220,A)', 500), 16),
    gravel: pat(makeSpeckle(62, 'rgba(70,60,45,A)', 'rgba(255,250,235,A)', 420), 16),
    asphalt: pat(makeSpeckle(63, 'rgba(20,22,28,A)', 'rgba(215,220,230,A)', 360), 16),
    reeds: pat(makeReeds(), 8),
    furrows: pat(makeFurrows(), 8),
    graves: pat(makeGraves(), 8),
    trees,
    treesDark,
    treeShadow: shadowSprite(),
    makePattern: pat,
  };
}
