// MapRenderer: camera, cached raster tiles at several zoom levels, live bridges, the leaning
// building/tree layer and labels. Draws into a single 2D canvas.
//
// What is drawn how, by zoom (device pixels per metre):
//   below 1.25   everything is baked into the ground tiles (buildings with a fixed oblique lean)
//   1.25 to 5    ground tiles + a baked transparent overlay tile layer (buildings, tree crowns) that
//                goes above vehicles and people
//   above 5      ground tiles + buildings and trees drawn live, leaning with the camera position
// Overpass decks are always drawn live between the two, so traffic can pass under and over them.
import { C } from './style.js';
import { makeTextures } from './textures.js';
import { GroundBaker } from './ground.js';
import { BuildingLayer } from './buildings.js';

const TS = 512; // raster tile size in pixels
const MIN_L = -4; // 0.0625 px per metre (8192 m per tile)
const MAX_L = 5; // 32 px per metre (16 m per tile)
const GROUND = 0;
const OVER = 1;
const HAS_OFFSCREEN = typeof OffscreenCanvas !== 'undefined' && !!OffscreenCanvas.prototype.transferToImageBitmap;

const MAJOR = ['näsinneula', 'tuomiokirkko', 'nokia arena', 'tampere-talo', 'särkänniemi', 'ratinan stadion', 'pyynikin näkötorni', 'rautatieasema', 'kalevan kirkko', 'aleksanterin kirkko', 'vapriikki', 'hervannan vesitorni', 'pääkirjasto metso', 'koskikeskus', 'kauppahalli', 'haulitorni', 'raatihuone', 'kauppakeskus ratina', 'finlaysonin palatsi', 'tampereen yliopisto', 'tays', 'hakametsä', 'tullikamari', 'näsilinna', 'tampereen teatteri', 'ortodoksinen kirkko', 'messukylän kirkko', 'duo', 'ikea', 'ideapark', 'tesoman', 'lielahtikeskus', 'viinikan kirkko', 'pyynikin kesäteatteri', 'muumimuseo', 'työväen teatteri'];

const tileKey = (kind, L, rx, ry) => ((kind * 16 + L + 8) * 4096 + ry) * 4096 + rx;

function nearLine(p, x, y, lim) {
  const l2 = lim * lim;
  for (let i = 2; i < p.length; i += 2) {
    const dx = p[i] - p[i - 2];
    const dy = p[i + 1] - p[i - 1];
    const len2 = dx * dx + dy * dy;
    let u = len2 > 0 ? ((x - p[i - 2]) * dx + (y - p[i - 1]) * dy) / len2 : 0;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const qx = x - p[i - 2] - u * dx;
    const qy = y - p[i - 1] - u * dy;
    if (qx * qx + qy * qy < l2) return true;
  }
  return false;
}
function inRing(x, y, r) {
  let inside = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    if (r[i + 1] > y !== r[j + 1] > y && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) inside = !inside;
  }
  return inside;
}

export class MapRenderer {
  constructor(canvas, data) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.data = data;
    this.tex = makeTextures();
    this.baker = new GroundBaker(this.tex);
    this.buildings = new BuildingLayer(data, this.tex);
    this.cam = { x: 0, y: 0, zoom: 4 }; // zoom = CSS pixels per metre
    // Depth look: walls lean away from a vanishing point that sits `tilt` view heights below the
    // screen centre, as seen from a virtual camera `camHeight` view heights up. tilt / camHeight is
    // the constant oblique lean (metres of wall shown per metre of height at the screen centre).
    this.tilt = 1.05;
    this.camHeight = 3.2;
    this.lean = true;
    // Optional world point { x, y } (usually the player). Buildings, tree crowns and bridge decks
    // that would hide it are drawn see-through. focusLevel: 0 on the ground, 1 on a bridge deck.
    this.focus = null;
    this.focusLevel = 0;
    // true while the player is inside a tunnel: the surface is dimmed and the tunnels are shown
    this.underground = false;
    this.minCamHeight = 110;
    this.raster = new Map();
    this.pools = [[], []];
    this.bakeTargets = [null, null];
    this.frame = 0;
    this.maxRaster = 260;
    this.maxBakesPerFrame = 3;
    this.showLabels = true;
    // How much is drawn of the buildings near the camera, 3 (everything) down to 0:
    //   3  windows on every wall that can show them, roof outlines
    //   2  windows on large walls only, no roof outlines
    //   1  no windows
    //   0  buildings come from baked tiles with a fixed lean, as they do when zoomed out
    // The game lowers it when frames arrive late (the pace keeper in main.js).
    this.detail = 3;
    this.labelSprites = new Map();
    this.bakeBudget = 9;
    this.stats = { bakes: 0, bakeMs: 0, raster: 0, lod: 0, decks: 0 };
    this.grain = this.ctx.createPattern(this.tex.grainCanvas, 'repeat');
    this.labelBoxes = [];
    this.deckList = [];
    this.seen = new Set();
    for (const l of data.landmarks) {
      const n = l.n.toLowerCase();
      l.major = MAJOR.some((m) => n.includes(m)) ? 1 : 0;
    }
    this.resize();
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.dpr = dpr;
    this.W = w;
    this.H = h;
  }

  // CSS pixel position -> world metres
  screenToWorld(sx, sy) {
    const z = this.cam.zoom;
    return { x: this.cam.x + (sx - this.canvas.clientWidth / 2) / z, y: this.cam.y + (sy - this.canvas.clientHeight / 2) / z };
  }
  worldToScreen(x, y) {
    const z = this.cam.zoom;
    return { x: (x - this.cam.x) * z + this.canvas.clientWidth / 2, y: (y - this.cam.y) * z + this.canvas.clientHeight / 2 };
  }
  // Set the context transform so drawing happens in world metres.
  applyWorld(ctx = this.ctx) {
    const z = this.cam.zoom * this.dpr;
    ctx.setTransform(z, 0, 0, z, this.W / 2 - this.cam.x * z, this.H / 2 - this.cam.y * z);
  }
  zoomToFit(margin = 0.96) {
    const b = this.data.bounds;
    return Math.min(this.canvas.clientWidth / (b.maxX - b.minX), this.canvas.clientHeight / (b.maxY - b.minY)) * margin;
  }

  view() {
    const z = this.cam.zoom * this.dpr;
    const W = this.W;
    const H = this.H;
    const hw = W / 2 / z;
    const hh = H / 2 / z;
    const viewH = hh * 2;
    let vy = this.cam.y;
    let Hc = 1e7;
    if (this.lean) {
      // Below about 5 px/m buildings come from baked tiles with a plain oblique lean. Fade the
      // perspective part in between 5 and 9 px/m (by moving the virtual camera up and away) so the
      // hand-over between baked and live buildings is seamless.
      const f = Math.max(0.03, Math.min(1, (z - 5) / 4));
      Hc = Math.max(this.camHeight * viewH, this.minCamHeight) / f;
      vy = this.cam.y + (this.tilt * viewH) / f;
    }
    const f = this.focus && !this.underground ? this.focus : null;
    return {
      fx: f ? (f.x - this.cam.x) * z + W / 2 : undefined,
      fy: f ? (f.y - this.cam.y) * z + H / 2 : undefined,
      z, W, H, cx: this.cam.x, cy: this.cam.y,
      x0: this.cam.x - hw, x1: this.cam.x + hw, y0: this.cam.y - hh, y1: this.cam.y + hh,
      vx: this.cam.x, vy, Hc,
      D: Math.hypot(hw, Math.abs(vy - this.cam.y) + hh), // farthest view corner from the vanishing point
    };
  }

  lodFor(z) {
    return Math.max(MIN_L, Math.min(MAX_L, Math.ceil(Math.log2(z / 1.25))));
  }

  // Turn the leaning 3D look on or off (off = strict top-down). Rebuilds the tile cache.
  setLean(on) {
    if (this.lean === on) return;
    this.lean = on;
    for (const e of this.raster.values()) this.release(e);
    this.raster.clear();
    this._overview = null;
  }

  // ------------------------------------------------------------------ raster tiles
  rasterRange(L) {
    const b = this.data.bounds;
    const ws = TS / 2 ** L;
    return { ws, nx: Math.ceil((b.maxX - b.minX) / ws), ny: Math.ceil((b.maxY - b.minY) / ws) };
  }

  dataTilesFor(L, rx, ry) {
    const b = this.data.bounds;
    const s = 2 ** L;
    const ws = TS / s;
    const x0 = b.minX + rx * ws;
    const y0 = b.minY + ry * ws;
    const out = [];
    let ready = true;
    if (L >= 0) {
      const t = this.data.tile('hi', rx >> L, ry >> L);
      if (t) out.push(t);
      else if (this.data.inBounds('hi', rx >> L, ry >> L)) ready = false;
    } else {
      const ls = this.data.meta.lo.tileSize;
      const lx0 = Math.floor((x0 - b.minX) / ls);
      const ly0 = Math.floor((y0 - b.minY) / ls);
      const lx1 = Math.floor((x0 + ws - 1 - b.minX) / ls);
      const ly1 = Math.floor((y0 + ws - 1 - b.minY) / ls);
      for (let ly = ly0; ly <= ly1; ly++)
        for (let lx = lx0; lx <= lx1; lx++) {
          if (!this.data.inBounds('lo', lx, ly)) continue;
          const t = this.data.tile('lo', lx, ly);
          if (t) out.push(t);
          else ready = false;
        }
    }
    return ready ? out : null;
  }

  // Canvas to bake into. With OffscreenCanvas one shared canvas per kind is reused and the result
  // is handed over as an ImageBitmap (cheap for the browser to keep and draw); otherwise every
  // tile keeps its own canvas.
  bakeTarget(kind) {
    if (HAS_OFFSCREEN) {
      let t = this.bakeTargets[kind];
      if (!t) {
        const cv = new OffscreenCanvas(TS, TS);
        t = this.bakeTargets[kind] = { cv, ctx: cv.getContext('2d', { alpha: kind === OVER }) };
      }
      return t;
    }
    const cv = this.pools[kind].pop() || Object.assign(document.createElement('canvas'), { width: TS, height: TS });
    return { cv, ctx: cv.getContext('2d', { alpha: kind === OVER }) };
  }
  finishBake(target) {
    return HAS_OFFSCREEN ? target.cv.transferToImageBitmap() : target.cv;
  }
  release(e) {
    if (!e.img) return;
    if (e.img.close) e.img.close();
    else if (this.pools[e.kind].length < 24) this.pools[e.kind].push(e.img);
    e.img = null;
  }

  bake(kind, L, rx, ry, tiles) {
    const b = this.data.bounds;
    const s = 2 ** L;
    const ws = TS / s;
    const x0 = b.minX + rx * ws;
    const y0 = b.minY + ry * ws;
    const target = this.bakeTarget(kind);
    const ctx = target.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    const oblique = this.lean ? this.tilt / this.camHeight : 0;
    if (kind === OVER) {
      ctx.clearRect(0, 0, TS, TS);
      let count = 0;
      for (const t of tiles) {
        ctx.save();
        ctx.setTransform(s, 0, 0, s, (t.ox - x0) * s, (t.oy - y0) * s);
        ctx.beginPath();
        ctx.rect(0, 0, t.size, t.size);
        ctx.clip();
        count += this.baker.drawOverlay(ctx, t, { s, L, view: [x0 - t.ox, y0 - t.oy, x0 - t.ox + ws, y0 - t.oy + ws], oblique });
        ctx.restore();
      }
      if (!count) {
        if (!HAS_OFFSCREEN) this.pools[kind].push(target.cv);
        return null; // nothing above the ground here
      }
      return this.finishBake(target);
    }
    ctx.fillStyle = '#9fab8e';
    ctx.fillRect(0, 0, TS, TS);
    for (const t of tiles) {
      ctx.save();
      ctx.setTransform(s, 0, 0, s, (t.ox - x0) * s, (t.oy - y0) * s);
      ctx.beginPath();
      ctx.rect(0, 0, t.size, t.size);
      ctx.clip();
      ctx.fillStyle = C.land;
      ctx.fillRect(0, 0, t.size, t.size);
      const view = [x0 - t.ox, y0 - t.oy, x0 - t.ox + ws, y0 - t.oy + ws];
      const o = { s, L, view, buildings: L <= 0, trees: L <= 0, decks: L >= 1, oblique };
      if (L >= 0) this.baker.drawHi(ctx, t, o);
      else this.baker.drawLo(ctx, t, o);
      ctx.restore();
    }
    // large-scale colour variation in world space, then fine grain in pixel space
    ctx.globalCompositeOperation = 'soft-light';
    if (L >= 0) {
      ctx.setTransform(s, 0, 0, s, -x0 * s, -y0 * s);
      ctx.globalAlpha = 0.42;
      ctx.fillStyle = this.tex.blotch;
      ctx.fillRect(x0, y0, ws, ws);
    } else {
      // zoomed out: keep the mottling at screen scale instead of shrinking it into a dot grid
      ctx.setTransform(2, 0, 0, 2, 0, 0);
      ctx.globalAlpha = 0.26;
      ctx.fillStyle = this.tex.blotch;
      ctx.fillRect(0, 0, TS / 2, TS / 2);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'overlay';
    ctx.globalAlpha = 0.34;
    ctx.fillStyle = this.grain;
    ctx.fillRect(0, 0, TS, TS);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    return this.finishBake(target);
  }

  getRaster(kind, L, rx, ry) {
    const e = this.raster.get(tileKey(kind, L, rx, ry));
    if (e) e.used = this.frame;
    return e;
  }

  evictRaster() {
    if (this.raster.size <= this.maxRaster) return;
    const list = [];
    for (const [k, e] of this.raster) if (e.L !== MIN_L && e.used < this.frame - 2) list.push([k, e]);
    list.sort((a, b) => a[1].used - b[1].used);
    const drop = Math.min(list.length, this.raster.size - Math.floor(this.maxRaster * 0.85));
    for (let i = 0; i < drop; i++) {
      this.raster.delete(list[i][0]);
      this.release(list[i][1]);
    }
  }

  // Draw one tile layer over the view, falling back to coarser cached levels while baking.
  // Missing tiles are appended to `missing`.
  drawTiles(v, L, kind, missing) {
    const ctx = this.ctx;
    const b = this.data.bounds;
    const { ws, nx, ny } = this.rasterRange(L);
    // the overlay layer leans north by up to ~0.35 x building height, so look a little further south
    const padS = kind === OVER ? 40 : 0;
    const rx0 = Math.max(0, Math.floor((v.x0 - b.minX) / ws));
    const rx1 = Math.min(nx - 1, Math.floor((v.x1 - b.minX) / ws));
    const ry0 = Math.max(0, Math.floor((v.y0 - b.minY) / ws));
    const ry1 = Math.min(ny - 1, Math.floor((v.y1 + padS - b.minY) / ws));
    const sx = (wx) => Math.round((wx - v.cx) * v.z + v.W / 2);
    const sy = (wy) => Math.round((wy - v.cy) * v.z + v.H / 2);
    const minUp = kind === OVER ? 1 : MIN_L;
    for (let ry = ry0; ry <= ry1; ry++)
      for (let rx = rx0; rx <= rx1; rx++) {
        const wx = b.minX + rx * ws;
        const wy = b.minY + ry * ws;
        const dx = sx(wx);
        const dy = sy(wy);
        const dw = sx(wx + ws) - dx;
        const dh = sy(wy + ws) - dy;
        const e = this.getRaster(kind, L, rx, ry);
        if (e) {
          if (e.img) ctx.drawImage(e.img, dx, dy, dw, dh);
          continue;
        }
        const ddx = rx + 0.5 - (v.cx - b.minX) / ws;
        const ddy = ry + 0.5 - (v.cy - b.minY) / ws;
        missing.push({ kind, L, rx, ry, d: ddx * ddx + ddy * ddy + kind * 0.6 });
        // fallback: nearest coarser ancestor that is already baked
        let drawn = false;
        for (let up = 1; L - up >= minUp && !drawn; up++) {
          const pe = this.getRaster(kind, L - up, rx >> up, ry >> up);
          if (!pe) continue;
          drawn = true;
          if (!pe.img) break;
          const f = 1 << up;
          const ssz = TS / f;
          ctx.drawImage(pe.img, (rx % f) * ssz, (ry % f) * ssz, ssz, ssz, dx, dy, dw, dh);
        }
        if (!drawn && kind === GROUND) {
          ctx.fillStyle = C.land;
          ctx.fillRect(dx, dy, dw, dh);
        }
      }
  }

  processBakes(missing) {
    const t0 = performance.now();
    // keep the coarsest overview level around as a universal fallback and for minimaps
    const base = this.rasterRange(MIN_L);
    for (let ry = 0; ry < base.ny; ry++)
      for (let rx = 0; rx < base.nx; rx++) if (!this.getRaster(GROUND, MIN_L, rx, ry)) missing.push({ kind: GROUND, L: MIN_L, rx, ry, d: 1e6 });
    missing.sort((a, b) => a.d - b.d);
    let baked = 0;
    for (const m of missing) {
      const tiles = this.dataTilesFor(m.L, m.rx, m.ry);
      if (!tiles) continue;
      if (baked > 0 && (baked >= this.maxBakesPerFrame || performance.now() - t0 > this.bakeBudget)) break;
      const img = this.bake(m.kind, m.L, m.rx, m.ry, tiles);
      this.raster.set(tileKey(m.kind, m.L, m.rx, m.ry), { img, kind: m.kind, L: m.L, used: this.frame });
      baked++;
    }
    if (baked) {
      this.stats.bakes += baked;
      this.stats.bakeMs = performance.now() - t0;
      if (!this.stats.baseReady && this.overview()) this.stats.baseReady = Math.round(performance.now());
      this.evictRaster();
    }
    return missing.length - baked;
  }

  // The whole map as one small canvas (for minimaps). Returns null until the base level is ready.
  overview() {
    if (this._overview) return this._overview;
    const base = this.rasterRange(MIN_L);
    const tiles = [];
    for (let ry = 0; ry < base.ny; ry++)
      for (let rx = 0; rx < base.nx; rx++) {
        const e = this.getRaster(GROUND, MIN_L, rx, ry);
        if (!e || !e.img) return null;
        tiles.push({ rx, ry, img: e.img });
      }
    const b = this.data.bounds;
    const s = 2 ** MIN_L;
    const cv = document.createElement('canvas');
    cv.width = Math.round((b.maxX - b.minX) * s);
    cv.height = Math.round((b.maxY - b.minY) * s);
    const c = cv.getContext('2d');
    for (const t of tiles) c.drawImage(t.img, t.rx * TS, t.ry * TS);
    this._overview = cv;
    return cv;
  }

  // ------------------------------------------------------------------ bridges and tunnels
  // Collect structures of the tiles in view, each once (ways are stored in every tile they touch).
  gather(v, itemsOf, out) {
    out.length = 0;
    const seen = this.seen;
    seen.clear();
    const b = this.data.bounds;
    const s = this.data.meta.hi.tileSize;
    const pad = 30;
    for (let ty = Math.floor((v.y0 - pad - b.minY) / s); ty <= Math.floor((v.y1 + pad - b.minY) / s); ty++)
      for (let tx = Math.floor((v.x0 - pad - b.minX) / s); tx <= Math.floor((v.x1 + pad - b.minX) / s); tx++) {
        const t = this.data.tile('hi', tx, ty);
        if (!t) continue;
        for (const it of itemsOf(t)) {
          if (it.key !== null) {
            if (seen.has(it.key)) continue;
            seen.add(it.key);
          }
          const bb = it.kind === 0 ? it.a.bb : it.r.bb;
          if (bb[2] + t.ox < v.x0 - pad || bb[0] + t.ox > v.x1 + pad || bb[3] + t.oy < v.y0 - pad || bb[1] + t.oy > v.y1 + pad) continue;
          out.push(it);
        }
      }
    return out;
  }

  // Overpass decks, drawn above ground-level sprites. A deck over the focus point turns see-through.
  drawDecks(ctx, v, L) {
    const items = this.gather(v, (t) => this.baker.deckItems(t), this.deckList);
    this.stats.decks = items.length;
    if (!items.length) return;
    items.sort((a, b) => a.ly - b.ly);
    const f = this.focus && this.focusLevel < 1 && !this.underground ? this.focus : null;
    for (const it of items) {
      it.alpha = 1;
      if (!f) continue;
      const lx = f.x - it.t.ox;
      const ly = f.y - it.t.oy;
      if (it.kind === 0) {
        const bb = it.a.bb;
        if (lx > bb[0] - 2 && lx < bb[2] + 2 && ly > bb[1] - 2 && ly < bb[3] + 2 && inRing(lx, ly, it.a.rings[0])) it.alpha = 0.3;
      } else {
        const r = it.r;
        const w = (it.kind === 2 ? 4.6 : r.w) / 2 + 1.6;
        if (lx > r.bb[0] - w && lx < r.bb[2] + w && ly > r.bb[1] - w && ly < r.bb[3] + w && nearLine(r.pts, lx, ly, w)) it.alpha = 0.3;
      }
    }
    const o = { s: v.z, L, view: null };
    const z = v.z;
    for (let i = 0; i < items.length; ) {
      let j = i;
      while (j < items.length && items[j].ly === items[i].ly) j++;
      for (let pass = 0; pass < 3; pass++)
        for (let k = i; k < j; k++) {
          const it = items[k];
          const t = it.t;
          ctx.globalAlpha = it.alpha;
          ctx.setTransform(z, 0, 0, z, (t.ox - v.cx) * z + v.W / 2, (t.oy + (pass === 0 ? 0.9 : 0) - v.cy) * z + v.H / 2);
          if (it.kind === 0) {
            // slabs are stored clipped per tile with an overlap: keep each piece to its own tile
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, -1, t.size, t.size + 1);
            ctx.clip();
            this.baker.deckPass(ctx, it, pass, o);
            ctx.restore();
          } else this.baker.deckPass(ctx, it, pass, o);
        }
      i = j;
    }
    ctx.globalAlpha = 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  // Underground view: dim the surface and show the tunnels.
  drawTunnels(ctx, v, L) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = 'rgba(8,11,18,0.64)';
    ctx.fillRect(0, 0, v.W, v.H);
    const items = this.gather(v, (t) => this.baker.tunnelItems(t), this.deckList);
    const o = { s: v.z, L, view: null };
    const z = v.z;
    for (let pass = 0; pass < 2; pass++)
      for (const it of items) {
        const t = it.t;
        ctx.setTransform(z, 0, 0, z, (t.ox - v.cx) * z + v.W / 2, (t.oy - v.cy) * z + v.H / 2);
        this.baker.tunnelPass(ctx, it, pass, o);
      }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  // ------------------------------------------------------------------ frame
  // hooks (all optional), each called as fn(ctx, view):
  //   ground   sprites standing on the ground: under bridge decks, buildings and tree crowns
  //   deck     sprites on a bridge deck: above the deck, under buildings and tree crowns
  //   tunnel   sprites inside a tunnel (only called while `underground` is true)
  //   overlay  drawn last, above everything
  render(hooks = {}) {
    this.frame++;
    this.data.frame = this.frame;
    const ctx = this.ctx;
    const v = this.view();
    const L = this.lodFor(v.z);
    this.stats.lod = L;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'low';
    ctx.fillStyle = '#8f9b84';
    ctx.fillRect(0, 0, v.W, v.H);
    const missing = [];
    this.drawTiles(v, L, GROUND, missing);
    if (hooks.ground) {
      hooks.ground(ctx, v);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    if (L >= 1) {
      this.drawDecks(ctx, v, L);
      if (hooks.deck) {
        hooks.deck(ctx, v);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      }
      this.buildings.quality = Math.max(0, this.detail - 1);
      if (L >= 3 && this.detail > 0) this.buildings.draw(ctx, v, true);
      else {
        this.drawTiles(v, L, OVER, missing);
        this.buildings.stats.buildings = 0;
        this.buildings.stats.trees = 0;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
    }
    this.pendingBakes = this.processBakes(missing);
    this.stats.raster = this.raster.size;
    if (this.showLabels) this.labels(ctx, v, L);
    if (this.underground) {
      this.drawTunnels(ctx, v, L);
      if (hooks.tunnel) {
        hooks.tunnel(ctx, v);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      }
    }
    if (hooks.overlay) {
      hooks.overlay(ctx, v);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
  }

  // ------------------------------------------------------------------ labels
  // A label as a small picture, drawn once in the current font and kept: measuring and drawing
  // outlined text for every label in every frame is slow.
  labelSprite(ctx, text, style) {
    const key = ctx.font + style[0] + text;
    let s = this.labelSprites.get(key);
    if (!s) {
      const w = ctx.measureText(text).width;
      const pad = Math.ceil(ctx.lineWidth) + 2;
      const cv = document.createElement('canvas');
      cv.width = Math.ceil(w) + pad * 2;
      cv.height = Math.ceil(parseFloat(ctx.font.match(/([0-9.]+)px/)[1]) * 1.5) + pad * 2;
      const c = cv.getContext('2d');
      c.font = ctx.font;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.lineJoin = 'round';
      c.lineWidth = ctx.lineWidth;
      c.strokeStyle = style[1];
      c.strokeText(text, cv.width / 2, cv.height / 2);
      c.fillStyle = style[0];
      c.fillText(text, cv.width / 2, cv.height / 2);
      s = { cv, w };
      if (this.labelSprites.size > 700) this.labelSprites.delete(this.labelSprites.keys().next().value);
      this.labelSprites.set(key, s);
    }
    return s;
  }
  place(ctx, text, x, y, size, style, v, angle = 0) {
    const s = this.labelSprite(ctx, text, style);
    const w = s.w;
    const h = size * 1.2;
    const box = angle ? [x - w / 2, y - w / 2, x + w / 2, y + w / 2] : [x - w / 2 - 4, y - h / 2 - 2, x + w / 2 + 4, y + h / 2 + 2];
    if (box[2] < 0 || box[0] > v.W || box[3] < 0 || box[1] > v.H) return false;
    for (const o of this.labelBoxes) if (!(box[2] < o[0] || box[0] > o[2] || box[3] < o[1] || box[1] > o[3])) return false;
    this.labelBoxes.push(box);
    if (angle) {
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      ctx.setTransform(ca, sa, -sa, ca, x, y);
      ctx.drawImage(s.cv, -s.cv.width / 2, -s.cv.height / 2);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    } else ctx.drawImage(s.cv, Math.round(x - s.cv.width / 2), Math.round(y - s.cv.height / 2));
    return true;
  }

  labels(ctx, v, L) {
    const d = this.dpr;
    const zc = this.cam.zoom;
    this.labelBoxes.length = 0;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const sx = (x) => (x - v.cx) * v.z + v.W / 2;
    const sy = (y) => (y - v.cy) * v.z + v.H / 2;
    const WHITE = ['#ffffff', 'rgba(18,26,40,0.78)'];
    const WATER = ['#e9f6ff', 'rgba(22,66,108,0.75)'];
    const GREEN = ['#f1ffe2', 'rgba(30,70,34,0.75)'];
    const font = (px, weight = 600, italic = false) => {
      ctx.font = `${italic ? 'italic ' : ''}${weight} ${Math.round(px * d)}px "Segoe UI", system-ui, sans-serif`;
      ctx.lineWidth = Math.max(2.5, px * d * 0.24);
    };
    // landmarks first (most specific), then districts, water and parks
    if (zc >= 0.45) {
      font(zc >= 2 ? 13 : 12, 700);
      for (const l of this.data.landmarks) {
        if (!l.major && zc < 1.6) continue;
        if (l.k === 'historic' && zc < 3 && !l.major) continue;
        const x = sx(l.x);
        const y = sy(l.y);
        if (x < -100 || x > v.W + 100 || y < -30 || y > v.H + 30) continue;
        if (l.major) this.place(ctx, l.n, x, y, 13 * d, WHITE, v);
      }
      if (zc >= 1.6) {
        font(11, 600);
        for (const l of this.data.landmarks) {
          if (l.major) continue;
          if (l.k === 'historic' && zc < 3) continue;
          if (l.k === 'attraction' && zc < 2.6) continue;
          const x = sx(l.x);
          const y = sy(l.y);
          if (x < -100 || x > v.W + 100 || y < -30 || y > v.H + 30) continue;
          this.place(ctx, l.n, x, y, 11 * d, WHITE, v);
        }
      }
    }
    for (const p of this.data.places) {
      const x = sx(p.x);
      const y = sy(p.y);
      if (x < -200 || x > v.W + 200 || y < -40 || y > v.H + 40) continue;
      const k = p.k;
      if (k === 'suburb') {
        if (zc > 1.3 || zc < 0.035) continue;
        font(zc < 0.08 ? 11 : 14, 700);
        this.place(ctx, p.n.toUpperCase(), x, y, 14 * d, WHITE, v);
      } else if (k === 'neighbourhood' || k === 'quarter') {
        if (zc > 2.2 || zc < 0.16) continue;
        font(12, 600);
        this.place(ctx, p.n, x, y, 12 * d, WHITE, v);
      } else if (k === 'water' || k === 'bay') {
        const big = p.area > 2e6;
        if (zc > 3 || (!big && zc < (p.area > 60000 ? 0.12 : 0.5))) continue;
        font(big ? 17 : 12, 600, true);
        this.place(ctx, p.n, x, y, (big ? 17 : 12) * d, WATER, v);
      } else if (k === 'park') {
        if (zc > 4 || zc < (p.area > 250000 ? 0.12 : 0.5)) continue;
        font(12, 600, true);
        this.place(ctx, p.n, x, y, 12 * d, GREEN, v);
      } else if (k === 'island' || k === 'islet' || k === 'peak' || k === 'cape') {
        if (zc > 5 || zc < 0.55) continue;
        font(11, 600, true);
        this.place(ctx, p.n, x, y, 11 * d, k === 'peak' ? GREEN : WHITE, v);
      } else if (k === 'square' || k === 'locality') {
        if (zc > 6 || zc < 1.1) continue;
        font(11, 600);
        this.place(ctx, p.n, x, y, 11 * d, WHITE, v);
      }
    }
    // street names
    if (zc >= 2.3 && L >= 1) {
      const px = Math.round(Math.max(10.5, Math.min(14, zc * 1.5)) * 2) / 2; // in half pixels: the labels are kept as pictures
      font(px, 600);
      const seen = new Set();
      const b = this.data.bounds;
      const s = this.data.meta.hi.tileSize;
      for (let ty = Math.floor((v.y0 - b.minY) / s); ty <= Math.floor((v.y1 - b.minY) / s); ty++)
        for (let tx = Math.floor((v.x0 - b.minX) / s); tx <= Math.floor((v.x1 - b.minX) / s); tx++) {
          const t = this.data.tile('hi', tx, ty, false);
          if (!t) continue;
          let cand = t.cache.streetLabels;
          if (!cand) {
            cand = t.cache.streetLabels = [];
            for (const r of t.roads) {
              if (!r.n || r.tn || r.fw) continue;
              const car = r.st ? r.st.car : !['footway', 'path', 'cycleway', 'steps', 'track'].includes(r.k);
              if (!car && r.k !== 'pedestrian') continue;
              const p = r.pts;
              let len = 0;
              for (let i = 2; i < p.length; i += 2) len += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
              if (len < 45) continue;
              // midpoint along the line
              let acc = 0;
              for (let i = 2; i < p.length; i += 2) {
                const sl = Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
                if (acc + sl >= len / 2) {
                  const u = (len / 2 - acc) / sl;
                  let a = Math.atan2(p[i + 1] - p[i - 1], p[i] - p[i - 2]);
                  if (a > Math.PI / 2) a -= Math.PI;
                  if (a < -Math.PI / 2) a += Math.PI;
                  cand.push({ n: r.n, x: t.ox + p[i - 2] + (p[i] - p[i - 2]) * u, y: t.oy + p[i - 1] + (p[i + 1] - p[i - 1]) * u, a, len });
                  break;
                }
                acc += sl;
              }
            }
            cand.sort((p1, p2) => p2.len - p1.len);
          }
          for (const c of cand) {
            if (seen.has(c.n)) continue;
            const x = sx(c.x);
            const y = sy(c.y);
            if (x < 40 || x > v.W - 40 || y < 20 || y > v.H - 20) continue;
            if (c.len * v.z < this.labelSprite(ctx, c.n, WHITE).w * 0.9) continue;
            if (this.place(ctx, c.n, x, y, px * d, WHITE, v, c.a)) seen.add(c.n);
          }
        }
    }
  }
}
