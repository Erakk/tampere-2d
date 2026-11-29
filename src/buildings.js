// Buildings and trees with depth: walls and crowns lean away from a vanishing point
// (GTA-style top-down perspective), so the city is more than a field of roofs.
import { SUN, buildingColours, buildingLook, shade, hash01 } from './style.js';
import { TREE_HEIGHT, TREE_SPRITE_SCALE, TREE_VARIANTS, WIN_NX, WIN_NY } from './textures.js';

// Minimum-area oriented bounding box (searching the polygon's own edge directions).
export function obbOf(r) {
  let best = null;
  const n = r.length;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    let ux = r[j] - r[i];
    let uy = r[j + 1] - r[i + 1];
    const l = Math.hypot(ux, uy);
    if (l < 0.3) continue;
    ux /= l;
    uy /= l;
    let u0 = Infinity;
    let u1 = -Infinity;
    let v0 = Infinity;
    let v1 = -Infinity;
    for (let k = 0; k < n; k += 2) {
      const pu = r[k] * ux + r[k + 1] * uy;
      const pv = -r[k] * uy + r[k + 1] * ux;
      if (pu < u0) u0 = pu;
      if (pu > u1) u1 = pu;
      if (pv < v0) v0 = pv;
      if (pv > v1) v1 = pv;
    }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) best = { area, ux, uy, u0, u1, v0, v1 };
  }
  if (!best) return null;
  let { ux, uy } = best;
  let hu = (best.u1 - best.u0) / 2;
  let hv = (best.v1 - best.v0) / 2;
  const cu = (best.u0 + best.u1) / 2;
  const cv = (best.v0 + best.v1) / 2;
  const cx = cu * ux - cv * uy;
  const cy = cu * uy + cv * ux;
  if (hv > hu) {
    [ux, uy] = [-uy, ux];
    [hu, hv] = [hv, hu];
  }
  return { cx, cy, ux, uy, hu, hv };
}

function clipHalf(r, px, py, nx, ny) {
  const out = [];
  const on = [];
  const n = r.length;
  let ax = r[n - 2];
  let ay = r[n - 1];
  let da = (ax - px) * nx + (ay - py) * ny;
  for (let i = 0; i < n; i += 2) {
    const bx = r[i];
    const by = r[i + 1];
    const db = (bx - px) * nx + (by - py) * ny;
    if (da >= 0 !== db >= 0) {
      const t = da / (da - db);
      out.push(ax + (bx - ax) * t, ay + (by - ay) * t);
      on.push(1);
    }
    if (db >= 0) {
      out.push(bx, by);
      on.push(db < 0.05 ? 1 : 0);
    }
    ax = bx;
    ay = by;
    da = db;
  }
  if (out.length < 6) return null;
  return { p: new Float32Array(out), on: new Uint8Array(on) };
}

const GABLE = new Set(['gabled', 'gambrel', 'saltbox', 'half-hipped', 'mansard', 'round', 'gabled_height_moved', 'double_saltbox', 'quadruple_saltbox', 'side_hipped', 'hipped']);
const HIP = new Set(['hipped', 'side_hipped', 'half-hipped', 'mansard']);
const PYR = new Set(['pyramidal', 'cone']);
// How wide a dome and an onion dome are on the way up: [height 0..1, width as a share of the base].
const PROFILE = {
  dome: [[0, 1], [0.2, 0.98], [0.4, 0.92], [0.58, 0.82], [0.74, 0.66], [0.87, 0.46], [0.96, 0.24], [1, 0.08]],
  onion: [[0, 0.74], [0.08, 0.96], [0.2, 1.08], [0.33, 1.04], [0.46, 0.9], [0.58, 0.7], [0.69, 0.5], [0.79, 0.33], [0.88, 0.19], [0.95, 0.09], [1, 0.03]],
};

function hipFacets(ring, obb) {
  const { cx, cy, ux, uy, hu, hv } = obb;
  const rl = Math.max(0, hu - hv);
  const R0 = [cx - ux * rl, cy - uy * rl];
  const R1 = [cx + ux * rl, cy + uy * rl];
  const facets = [];
  for (let i = 0; i < 8; i += 2) {
    const j = (i + 2) % 8;
    const ax = ring[i];
    const ay = ring[i + 1];
    const bx = ring[j];
    const by = ring[j + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const l = Math.hypot(dx, dy) || 1;
    const nx = dy / l;
    const ny = -dx / l;
    const along = Math.abs((dx * ux + dy * uy) / l) > 0.7;
    if (along && rl > 0.25) {
      const near0 = (ax - R0[0]) ** 2 + (ay - R0[1]) ** 2 < (ax - R1[0]) ** 2 + (ay - R1[1]) ** 2;
      const Ra = near0 ? R0 : R1;
      const Rb = near0 ? R1 : R0;
      facets.push({ p: new Float32Array([ax, ay, bx, by, Rb[0], Rb[1], Ra[0], Ra[1]]), on: new Uint8Array([0, 0, 1, 1]), nx, ny });
    } else {
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      const R = (mx - R0[0]) ** 2 + (my - R0[1]) ** 2 < (mx - R1[0]) ** 2 + (my - R1[1]) ** 2 ? R0 : R1;
      facets.push({ p: new Float32Array([ax, ay, bx, by, R[0], R[1]]), on: new Uint8Array([0, 0, 1]), nx, ny });
    }
  }
  return facets;
}

// The upright pieces of wall between the eaves and a roof that rises above them along the outline:
// gable ends, and the high sides of a lean-to roof. Same form as a roof facet (see prepRoof).
function skirtsOf(facets) {
  const out = [];
  for (const f of facets) {
    const p = f.p;
    const on = f.on;
    const n = on.length;
    for (let k = 0; k < n; k++) {
      const m = (k + 1) % n;
      if (on[k] < 0.03 && on[m] < 0.03) continue; // along the eaves
      if (on[k] > 0.97 && on[m] > 0.97 && f.ridge) continue; // along the ridge, inside the roof
      const ax = p[k * 2];
      const ay = p[k * 2 + 1];
      const bx = p[m * 2];
      const by = p[m * 2 + 1];
      const dx = bx - ax;
      const dy = by - ay;
      const l = Math.hypot(dx, dy);
      if (l < 0.05) continue;
      out.push({ p: new Float32Array([ax, ay, bx, by, bx, by, ax, ay]), on: new Float32Array([0, 0, on[m], on[k]]), nx: dy / l, ny: -dx / l });
    }
  }
  return out;
}

// Roof geometry in tile-local metres, or null for a flat roof:
//   { type, rh, facets, skirts }   planes. A facet is an outline p with, for every point, how far up
//                                  it is between the eaves (0) and the top of the roof (1): on.
//   { type: 'dome' | 'onion', rh, cx, cy, levels }   the outline itself, shrunk level by level.
export function prepRoof(b) {
  if (b.roof !== undefined) return b.roof;
  let roof = null;
  const look = buildingLook(b);
  const rs = look.rs || b.rs;
  const ring = b.rings[0];
  const wallH = b.h - (b.mh || 0);
  const n = ring.length;
  if (rs && rs !== 'flat' && b.rings.length === 1 && n >= 6 && n <= 128) {
    const obb = obbOf(ring);
    if (obb && obb.hv > 0.4) {
      // a roof height that is written down is used as it is, however steep; a guessed one stays modest
      const given = b.rh > 0 ? Math.max(0.3, Math.min(b.rh, wallH - 0.3)) : 0;
      let ax = 0;
      let ay = 0;
      for (let i = 0; i < n; i += 2) {
        ax += ring[i];
        ay += ring[i + 1];
      }
      ax /= n / 2;
      ay /= n / 2;
      if (PYR.has(rs)) {
        const rh = given || Math.max(0.5, Math.min(obb.hv * 1.2, wallH * 0.9));
        const facets = [];
        for (let i = 0; i < n; i += 2) {
          const j = (i + 2) % n;
          const dx = ring[j] - ring[i];
          const dy = ring[j + 1] - ring[i + 1];
          const l = Math.hypot(dx, dy);
          if (l < 0.05) continue;
          facets.push({ p: new Float32Array([ring[i], ring[i + 1], ring[j], ring[j + 1], ax, ay]), on: new Uint8Array([0, 0, 1]), nx: dy / l, ny: -dx / l });
        }
        roof = { type: 'pyramid', rh, facets, cx: ax, cy: ay };
      } else if (PROFILE[rs]) {
        const rh = given || Math.max(0.5, Math.min(obb.hv * (rs === 'onion' ? 2 : 0.9), wallH * 0.8));
        roof = { type: rs, rh, cx: ax, cy: ay, levels: PROFILE[rs].map(([f, s]) => ({ f, s })) };
      } else if (rs === 'skillion') {
        // one plane, falling the way roof:direction says (otherwise across the building)
        let dx = -obb.uy;
        let dy = obb.ux;
        if (b.rd !== undefined) {
          dx = Math.sin((b.rd * Math.PI) / 180);
          dy = -Math.cos((b.rd * Math.PI) / 180);
        }
        let lo = Infinity;
        let hi = -Infinity;
        for (let i = 0; i < n; i += 2) {
          const s = ring[i] * dx + ring[i + 1] * dy;
          if (s < lo) lo = s;
          if (s > hi) hi = s;
        }
        if (hi - lo > 0.3) {
          const rh = given || Math.max(0.3, Math.min((hi - lo) * 0.3, wallH * 0.45, 3.5));
          const on = new Float32Array(n / 2);
          for (let i = 0; i < n; i += 2) on[i / 2] = 1 - (ring[i] * dx + ring[i + 1] * dy - lo) / (hi - lo);
          const facets = [{ p: Float32Array.from(ring), on, nx: dx, ny: dy }];
          roof = { type: 'skillion', rh, facets, skirts: skirtsOf(facets) };
        }
      } else if (GABLE.has(rs)) {
        let ux = obb.ux;
        let uy = obb.uy;
        let half = obb.hv;
        if (b.ro) {
          [ux, uy] = [-uy, ux];
          half = obb.hu;
        }
        const rh = given || Math.max(0.5, Math.min(half * 0.52, wallH * 0.62, 6));
        if (HIP.has(rs) && n === 8 && !b.ro) roof = { type: 'hipped', rh, facets: hipFacets(ring, obb) };
        else {
          const A = clipHalf(ring, obb.cx, obb.cy, -uy, ux);
          const B = clipHalf(ring, obb.cx, obb.cy, uy, -ux);
          if (A && B) {
            const facets = [{ ...A, nx: -uy, ny: ux, ridge: 1 }, { ...B, nx: uy, ny: -ux, ridge: 1 }];
            roof = { type: 'gabled', rh, facets, skirts: skirtsOf(facets) };
          }
        }
      }
    }
  }
  if (roof && roof.facets) for (const f of roof.facets) f.lit = f.nx * SUN.x + f.ny * SUN.y;
  b.roof = roof;
  return roof;
}

function pointInRing(x, y, r) {
  let inside = false;
  const n = r.length;
  let px = r[n - 2];
  let py = r[n - 1];
  for (let i = 0; i < n; i += 2) {
    const cx = r[i];
    const cy = r[i + 1];
    if (cy > y !== py > y && x < ((px - cx) * (y - cy)) / (py - cy) + cx) inside = !inside;
    px = cx;
    py = cy;
  }
  return inside;
}

// A polygon with holes as ONE closed outline: every hole is joined to the outer ring by a
// zero-width cut. Browsers fill single-outline shapes on the GPU but fall back to a slow path
// for shapes made of several outlines, so this matters a lot for courtyard buildings.
function cross(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}
function cuts(px, py, qx, qy, ring) {
  const n = ring.length;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    const ax = ring[i];
    const ay = ring[i + 1];
    const bx = ring[j];
    const by = ring[j + 1];
    if ((ax === px && ay === py) || (bx === px && by === py) || (ax === qx && ay === qy) || (bx === qx && by === qy)) continue;
    const d1 = cross(ax, ay, bx, by, px, py);
    const d2 = cross(ax, ay, bx, by, qx, qy);
    const d3 = cross(px, py, qx, qy, ax, ay);
    const d4 = cross(px, py, qx, qy, bx, by);
    if (d1 > 0 !== d2 > 0 && d3 > 0 !== d4 > 0) return true;
  }
  return false;
}
function keyhole(rings) {
  let outer = Array.from(rings[0]);
  const holes = rings.slice(1).map((r) => Array.from(r));
  for (let hi = 0; hi < holes.length; hi++) {
    const hole = holes[hi];
    const cand = [];
    for (let i = 0; i < outer.length; i += 2)
      for (let j = 0; j < hole.length; j += 2) cand.push([(outer[i] - hole[j]) ** 2 + (outer[i + 1] - hole[j + 1]) ** 2, i, j]);
    cand.sort((a, b) => a[0] - b[0]);
    let found = null;
    for (let c = 0; c < cand.length && c < 80; c++) {
      const i = cand[c][1];
      const j = cand[c][2];
      const px = outer[i];
      const py = outer[i + 1];
      const qx = hole[j];
      const qy = hole[j + 1];
      if (cuts(px, py, qx, qy, outer)) continue;
      let bad = false;
      for (let h2 = hi; h2 < holes.length && !bad; h2++) bad = cuts(px, py, qx, qy, holes[h2]);
      if (!bad) {
        found = [i, j];
        break;
      }
    }
    if (!found) return null;
    const [i, j] = found;
    outer = outer.slice(0, i + 2).concat(hole.slice(j), hole.slice(0, j + 2), outer.slice(i));
  }
  return outer;
}
function ringToPath(r) {
  const p = new Path2D();
  p.moveTo(r[0], r[1]);
  for (let i = 2; i < r.length; i += 2) p.lineTo(r[i], r[i + 1]);
  p.closePath();
  return p;
}

const WINDOW_KINDS = new Set(['apartments', 'commercial', 'public', 'block', 'terrace', 'house', 'industrial', 'church', 'parking', 'tower']);
const CHURCHY = /kirkko|kappeli|tapuli|church|chapel/i;
const UNIT_KINDS = new Set(['apartments', 'commercial', 'public', 'block', 'industrial', 'parking']);

export function prepDynamic(b, t) {
  if (b.dyn) return b.dyn;
  const col = buildingColours(b);
  const roof = prepRoof(b);
  const h = b.h;
  const mh = b.mh || 0;
  const he = roof ? Math.max(mh + 0.3, h - roof.rh) : h;
  const E = [];
  const elen = [];
  const cols = [];
  const lit = [];
  let convex = b.rings.length === 1;
  let sign = 0;
  let area = 0;
  for (let ri = 0; ri < b.rings.length; ri++) {
    const ring = b.rings[ri];
    const n = ring.length;
    for (let i = 0; i < n; i += 2) {
      const j = (i + 2) % n;
      const ax = ring[i] + t.ox;
      const ay = ring[i + 1] + t.oy;
      const bx = ring[j] + t.ox;
      const by = ring[j + 1] + t.oy;
      const dx = bx - ax;
      const dy = by - ay;
      if (ri === 0) area += ring[i] * ring[j + 1] - ring[j] * ring[i + 1];
      const l = Math.hypot(dx, dy);
      if (l < 0.05) continue;
      const nx = dy / l;
      const ny = -dx / l;
      const dot = nx * SUN.x + ny * SUN.y;
      E.push(ax, ay, bx, by, nx, ny);
      elen.push(l);
      cols.push(shade(col.wall, 0.8 + 0.2 * dot));
      lit.push(dot > 0 ? 1 : 0);
      if (convex) {
        const k = (j + 2) % n;
        const cr = dx * (ring[k + 1] + t.oy - by) - dy * (ring[k] + t.ox - bx);
        if (Math.abs(cr) > 0.05) {
          if (sign === 0) sign = Math.sign(cr);
          else if (Math.sign(cr) !== sign) convex = false;
        }
      }
    }
  }
  area = Math.abs(area) / 2;
  // rooftop machinery for large flat roofs
  let units = null;
  if (!roof && area > 260 && UNIT_KINDS.has(b.k) && !b.mh) {
    units = [];
    const want = Math.min(7, 1 + Math.floor(area / 420));
    const bb = b.lbb;
    const ring = b.rings[0];
    for (let i = 0, tries = 0; i < want && tries < 40; tries++) {
      const x = bb[0] + hash01(b.id, 100 + tries * 3) * (bb[2] - bb[0]);
      const y = bb[1] + hash01(b.id, 101 + tries * 3) * (bb[3] - bb[1]);
      const w = 1.4 + hash01(b.id, 102 + tries * 3) * 2.4;
      const hh = 1.2 + hash01(b.id, 103 + tries * 3) * 1.6;
      let ok = true;
      for (const [ox, oy] of [[-1.5, -1.5], [w + 1.5, -1.5], [-1.5, hh + 1.5], [w + 1.5, hh + 1.5]]) {
        if (!pointInRing(x + ox, y + oy, ring)) ok = false;
        for (let h2 = 1; h2 < b.rings.length && ok; h2++) if (pointInRing(x + ox, y + oy, b.rings[h2])) ok = false;
      }
      if (!ok) continue;
      units.push(x, y, w, hh);
      i++;
    }
    if (!units.length) units = null;
  }
  let floors = Math.max(1, Math.round(b.lv || (he - mh) / 3.1));
  // What the walls show. A church has a row of tall windows, not the storeys of a block of flats;
  // a mast, a water tower or a look-out tower has plain walls.
  const look = buildingLook(b);
  const churchy = b.k === 'church' || CHURCHY.test(b.n || b.pn || '');
  const glassy = b.k === 'commercial' || b.k === 'parking';
  let winTex = glassy ? 'com' : b.k === 'industrial' ? 'ind' : 'res';
  let bay = glassy || b.k === 'industrial' ? 5.2 : 2.7;
  let win = WINDOW_KINDS.has(b.k) && he - mh >= 2.4 && !b.mh;
  if (look.win === 'none') win = false;
  else if (look.win) {
    winTex = look.win;
    bay = look.bay || 3.6;
    floors = 1;
  } else if (churchy && (b.k === 'church' || b.k === 'tower')) {
    winTex = 'church';
    bay = 4.4;
    floors = Math.max(1, Math.round((he - mh) / 13));
    win = win && he - mh >= 5;
  } else if (b.k === 'tower') win = false;
  // roof outline as a single closed shape (holes joined by cuts), plus one path per ring for edges
  let roofPath = b.path;
  if (b.rings.length > 1) {
    const merged = keyhole(b.rings);
    if (merged) roofPath = ringToPath(merged);
  }
  const ringPaths = b.rings.length > 1 ? b.rings.map(ringToPath) : [b.path];
  const d = {
    roofPath, ringPaths, elen, winTex, bay,
    ox: t.ox, oy: t.oy, cx: (b.bb[0] + b.bb[2]) / 2, cy: (b.bb[1] + b.bb[3]) / 2,
    wall: col.wall, roofCol: col.roof, roofEdge: shade(col.roof, 0.7), roofLit: shade(col.roof, 1.14), roofDark: shade(col.roof, 0.86),
    wallLit: shade(col.wall, 0.96), wallDark: shade(col.wall, 0.66), unitCol: shade(col.roof, 1.22), unitShade: shade(col.roof, 0.62),
    E: new Float32Array(E), cols, lit, convex, roof, he, h, mh, floors, units, win,
    // a cross on the spires and domes of a church
    cross: churchy && !!roof && b.h >= 13 && ((roof.type === 'pyramid' && roof.rh >= 5) || roof.type === 'onion' || roof.type === 'dome'),
  };
  if (roof) {
    if (roof.facets) for (const f of roof.facets) f.col = shade(col.roof, 1 + 0.17 * f.lit);
    if (roof.skirts) for (const f of roof.skirts) f.col = shade(col.wall, 0.8 + 0.2 * (f.nx * SUN.x + f.ny * SUN.y));
    if (roof.levels) for (const l of roof.levels) l.col = shade(col.roof, 0.74 + 0.5 * l.f);
  }
  b.dyn = d;
  return d;
}


// Do two quads (4 points each, at Q[i * 8] and Q[j * 8]) overlap on screen by more than a pixel?
// Walls that only share a corner do not count.
function quadsOverlap(Q, i, j) {
  const a = i * 8;
  const b = j * 8;
  for (let s = 0; s < 2; s++) {
    const m = s ? b : a;
    for (let e = 0; e < 8; e += 2) {
      const f = (e + 2) & 7;
      let nx = Q[m + f + 1] - Q[m + e + 1];
      let ny = Q[m + e] - Q[m + f];
      const l = Math.hypot(nx, ny);
      if (l < 1e-6) continue;
      nx /= l;
      ny /= l;
      let a0 = Infinity;
      let a1 = -Infinity;
      let b0 = Infinity;
      let b1 = -Infinity;
      for (let p = 0; p < 8; p += 2) {
        const da = Q[a + p] * nx + Q[a + p + 1] * ny;
        const db = Q[b + p] * nx + Q[b + p + 1] * ny;
        if (da < a0) a0 = da;
        if (da > a1) a1 = da;
        if (db < b0) b0 = db;
        if (db > b1) b1 = db;
      }
      if (a1 - b0 < 1 || b1 - a0 < 1) return false; // a line between them
    }
  }
  return true;
}

// ---------------------------------------------------------------- buildings made of parts
// A church with towers, a tower with a pod on it, a hall with a higher block in the middle: mapped as
// separate parts that stand in and on each other. Sorting parts by distance, as whole buildings are,
// puts a spire under the roof it rises from. So the parts of one building are drawn as one thing, in
// sections from the ground up: every part is cut at the height where a neighbouring part ends, and a
// section is drawn after everything that starts below it.
function prepGroup(g) {
  const all = g.all;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of all) {
    const bb = b.bb;
    if (bb[0] < x0) x0 = bb[0];
    if (bb[1] < y0) y0 = bb[1];
    if (bb[2] > x1) x1 = bb[2];
    if (bb[3] > y1) y1 = bb[3];
  }
  g.cx = (x0 + x1) / 2;
  g.cy = (y0 + y1) / 2;
  const topOf = (d) => d.he + (d.roof ? d.roof.rh * 0.5 : 0);
  for (const b of all) {
    const d = b.dyn;
    const bb = b.bb;
    const area = (bb[2] - bb[0]) * (bb[3] - bb[1]);
    const cuts = [];
    for (const o of all) {
      if (o === b) continue;
      const ob = o.bb;
      if (ob[0] > bb[2] + 0.5 || ob[2] < bb[0] - 0.5 || ob[1] > bb[3] + 0.5 || ob[3] < bb[1] - 0.5) continue;
      const oArea = (ob[2] - ob[0]) * (ob[3] - ob[1]);
      const top = topOf(o.dyn);
      if (top <= d.mh + 1 || top >= d.he - 2) continue;
      // Every section draws the walls again, so a part is cut only where it changes the picture:
      // where something sits on or round it higher up (the pod of a tower), or where it is a tower
      // rising well above a bigger body beside it (a church tower over the nave). The wings of an
      // ordinary block, a storey or two apart, are fine as they are.
      const stacked = o.dyn.mh > d.mh + 1 && oArea >= area * 0.6;
      const tower = o.dyn.mh <= d.mh + 1 && d.he - top >= 6 && oArea >= area * 1.2;
      if (stacked || tower) cuts.push(top);
    }
    cuts.sort((p, q) => p - q);
    const cut = [d.mh];
    for (const c of cuts) if (c - cut[cut.length - 1] > 2 && cut.length < 5) cut.push(c);
    cut.push(d.he);
    d.cut = cut;
  }
  g.n = all.length;
}

const TILE_MARGIN = 90;

// Buildings and trees close to the camera, drawn every frame so that walls and crowns lean with the
// view (see MapRenderer.view). Everything is drawn as single simple shapes, one fill each: thousands
// of those are cheap, while compound paths and strokes are not.
export class BuildingLayer {
  constructor(data, tex) {
    this.data = data;
    this.tex = tex;
    this.list = [];
    this.tiles = [];
    this.keys = new Float32Array(4096);
    this.order = [];
    this.treeBuf = new Float32Array(4096 * 4);
    this.vis = [];
    this.stats = { buildings: 0, trees: 0 };
    this.windows = true;
    // 2: windows on every wall big enough to show them and roof outlines, 1: windows on large walls
    // only, 0: none. Set by the renderer from its `detail`.
    this.quality = 2;
    this.batch = true;
    this.quads = new Float32Array(64 * 8);
    this.groups = new Map(); // id of a building -> its parts as one thing to draw
    this.frame = 0;
    this.sections = [];
  }

  collect(v) {
    const list = this.list;
    list.length = 0;
    this.tiles.length = 0;
    const frame = ++this.frame;
    const groups = this.groups;
    const live = [];
    const b = this.data.bounds;
    const s = this.data.meta.hi.tileSize;
    const tx0 = Math.floor((v.x0 - TILE_MARGIN - b.minX) / s);
    const tx1 = Math.floor((v.x1 + TILE_MARGIN - b.minX) / s);
    const ty0 = Math.floor((v.y0 - TILE_MARGIN - b.minY) / s);
    const ty1 = Math.floor((v.y1 + TILE_MARGIN - b.minY) / s);
    for (let ty = ty0; ty <= ty1; ty++)
      for (let tx = tx0; tx <= tx1; tx++) {
        const t = this.data.tile('hi', tx, ty);
        if (!t) continue;
        this.tiles.push(t);
        for (const bd of t.bld) {
          if (bd.g || bd.hp) continue;
          const reach = Math.min(0.75, bd.h / v.Hc) * v.D + 2;
          const bb = bd.bb;
          if (bb[2] + reach < v.x0 || bb[0] - reach > v.x1 || bb[3] + reach < v.y0 || bb[1] - reach > v.y1) continue;
          if (!bd.dyn) prepDynamic(bd, t);
          if (!bd.of) {
            list.push(bd);
            continue;
          }
          let g = groups.get(bd.of);
          if (!g) groups.set(bd.of, (g = { parts: [], all: [], n: 0, frame: 0, cx: 0, cy: 0 }));
          if (g.frame !== frame) {
            g.frame = frame;
            g.parts.length = 0;
            live.push(g);
          }
          if (bd.grp !== g) {
            bd.grp = g;
            g.all.push(bd);
          }
          g.parts.push(bd);
        }
      }
    // a building that has parts but is also drawn as a whole belongs with them
    let w = 0;
    for (let i = 0; i < list.length; i++) {
      const bd = list[i];
      const g = groups.get(bd.id);
      if (g && g.frame === frame) {
        if (bd.grp !== g) {
          bd.grp = g;
          g.all.push(bd);
        }
        g.parts.push(bd);
      } else list[w++] = bd;
    }
    list.length = w;
    for (const g of live) {
      if (g.n !== g.all.length) prepGroup(g);
      list.push(g);
    }
    return list;
  }

  // Draw buildings (and tree crowns when withTrees) painter-sorted from far to near.
  draw(ctx, v, withTrees) {
    const list = this.collect(v);
    const { z, W, H, vx, vy, cx, cy, Hc } = v;
    const n = list.length;
    let nt = 0;
    if (withTrees) {
      const pad = 26;
      for (const t of this.tiles) {
        if (t.ox > v.x1 + pad || t.ox + t.size < v.x0 - pad || t.oy > v.y1 + pad || t.oy + t.size < v.y0 - pad) continue;
        const tr = t.trees;
        for (let i = 0; i < tr.length; i += 4) {
          const x = tr[i];
          const y = tr[i + 1];
          if (x < v.x0 - pad || x > v.x1 + pad || y < v.y0 - pad || y > v.y1 + pad) continue;
          if (nt * 4 + 4 > this.treeBuf.length) {
            const nb = new Float32Array(this.treeBuf.length * 2);
            nb.set(this.treeBuf);
            this.treeBuf = nb;
          }
          this.treeBuf.set(tr.subarray(i, i + 4), nt * 4);
          nt++;
        }
      }
    }
    this.stats.buildings = n;
    this.stats.trees = nt;
    const total = n + nt;
    if (this.keys.length < total) this.keys = new Float32Array(total * 2);
    const keys = this.keys;
    const order = this.order;
    order.length = total;
    for (let i = 0; i < n; i++) {
      const d = list[i].dyn || list[i]; // a building, or a group of parts
      keys[i] = (d.cx - vx) ** 2 + (d.cy - vy) ** 2;
      order[i] = i;
    }
    const tb = this.treeBuf;
    for (let i = 0; i < nt; i++) {
      keys[n + i] = (tb[i * 4] - vx) ** 2 + (tb[i * 4 + 1] - vy) ** 2;
      order[n + i] = n + i;
    }
    order.sort((a, b) => keys[b] - keys[a]);
    const atlas = this.tex.treeAtlas;
    const CELL = this.tex.treeCell;
    const hw = W / 2;
    const hh = H / 2;
    for (let oi = 0; oi < total; oi++) {
      const ix = order[oi];
      if (ix < n) {
        if (list[ix].parts) this.drawGroup(ctx, list[ix], v);
        else this.drawBuilding(ctx, list[ix], v);
        continue;
      }
      const k = (ix - n) * 4;
      const x = tb[k];
      const y = tb[k + 1];
      const r = tb[k + 2];
      const type = tb[k + 3];
      const variant = Math.abs(Math.floor(x * 7 + y * 13)) % TREE_VARIANTS;
      const hgt = TREE_HEIGHT[type] * r;
      let t = Math.min(0.75, (hgt * (type === 4 ? 0.8 : 0.55)) / Hc);
      let R = r * TREE_SPRITE_SCALE * (1 + t) * z;
      let sx = (x * (1 + t) - vx * t - cx) * z + hw;
      let sy = (y * (1 + t) - vy * t - cy) * z + hh;
      const over = v.fx !== undefined && type !== 4 && (sx - v.fx) ** 2 + (sy - v.fy) ** 2 < R * R * 1.3;
      if (over) ctx.globalAlpha = 0.4;
      // lower, darker layer of the crown (bushes have a single layer)
      ctx.drawImage(atlas, (variant * 2 + (type === 4 ? 0 : 1)) * CELL, type * CELL, CELL, CELL, sx - R, sy - R, R * 2, R * 2);
      if (type !== 4) {
        t = Math.min(0.75, (hgt * 0.96) / Hc);
        R = r * TREE_SPRITE_SCALE * (1 + t) * z * (type === 2 ? 0.6 : type === 3 ? 0.7 : 0.76);
        sx = (x * (1 + t) - vx * t - cx) * z + hw;
        sy = (y * (1 + t) - vy * t - cy) * z + hh;
        ctx.drawImage(atlas, ((variant + 1) % TREE_VARIANTS) * 2 * CELL, type * CELL, CELL, CELL, sx - R, sy - R, R * 2, R * 2);
      }
      if (over) ctx.globalAlpha = 1;
    }
  }

  // The parts of one building, in sections from the ground up (see prepGroup).
  drawGroup(ctx, g, v) {
    const sec = this.sections;
    let n = 0;
    for (const b of g.parts) {
      const d = b.dyn;
      const cut = d.cut;
      const far = (d.cx - v.vx) ** 2 + (d.cy - v.vy) ** 2;
      for (let i = 0; i < cut.length - 1; i++) {
        let s = sec[n];
        if (!s) s = sec[n] = { b: null, lo: 0, hi: 0, top: false, key: 0 };
        n++;
        s.b = b;
        s.lo = cut[i];
        s.hi = cut[i + 1];
        s.top = i === cut.length - 2;
        s.key = Math.round(cut[i]) * 1e8 - far; // from the ground up; at one height, the farthest first
      }
    }
    sec.length = n;
    sec.sort((p, q) => p.key - q.key);
    for (let i = 0; i < n; i++) {
      const s = sec[i];
      this.drawBuilding(ctx, s.b, v, s.lo, s.hi, s.top);
    }
  }

  // Draws one building; anything that would hide the focus point (the player) turns see-through.
  drawBuilding(ctx, b, v, lo, hi, top) {
    const d = b.dyn;
    if (lo === undefined) {
      lo = d.mh;
      hi = d.he;
      top = true;
    }
    let ga = 1;
    if (v.fx !== undefined) {
      const { z, W, H, vx, vy, cx, cy, Hc } = v;
      const lbb = b.lbb;
      for (const f of [1, 0.6, 0.25, 0]) {
        const tt = Math.min(0.75, (d.mh + (d.he - d.mh) * f) / Hc);
        const A = (1 + tt) * z;
        const qx = (v.fx - ((-vx * tt - cx) * z + W / 2)) / A - d.ox;
        const qy = (v.fy - ((-vy * tt - cy) * z + H / 2)) / A - d.oy;
        if (qx < lbb[0] || qx > lbb[2] || qy < lbb[1] || qy > lbb[3]) continue;
        if (pointInRing(qx, qy, b.rings[0])) {
          ga = 0.26;
          break;
        }
      }
    }
    ctx.globalAlpha = ga;
    this.body(ctx, b, v, lo, hi, top);
    ctx.globalAlpha = 1;
  }

  // Walls from height lo to height hi and, if top, the roof above them.
  body(ctx, b, v, lo, hi, top) {
    const d = b.dyn;
    const { z, W, H, vx, vy, cx, cy, Hc } = v;
    const hw = W / 2;
    const hh = H / 2;
    const t0 = Math.min(0.75, lo / Hc);
    const t1 = Math.min(0.75, hi / Hc);
    const A0 = (1 + t0) * z;
    const B0x = (-vx * t0 - cx) * z + hw;
    const B0y = (-vy * t0 - cy) * z + hh;
    const A1 = (1 + t1) * z;
    const B1x = (-vx * t1 - cx) * z + hw;
    const B1y = (-vy * t1 - cy) * z + hh;
    const E = d.E;
    const vis = this.vis;
    vis.length = 0;
    for (let i = 0; i < E.length; i += 6) {
      if ((vx - E[i]) * E[i + 4] + (vy - E[i + 1]) * E[i + 5] > 0) vis.push(i);
    }
    if (!d.convex && vis.length > 1) {
      vis.sort((p, q) => {
        const dp = ((E[p] + E[p + 2]) / 2 - vx) ** 2 + ((E[p + 1] + E[p + 3]) / 2 - vy) ** 2;
        const dq = ((E[q] + E[q + 2]) / 2 - vx) ** 2 + ((E[q + 1] + E[q + 3]) / 2 - vy) ** 2;
        return dq - dp;
      });
    }
    // ---- walls: one quad each, plus a piece of the window sheet drawn onto it
    let win = null;
    const q = this.quality;
    if (this.windows && q > 0 && d.win && z >= 5.5) {
      const set = this.tex.windows[d.winTex];
      win = d.bay * z >= 34 ? set.big : set.small;
    }
    const floors = hi - lo < d.he - d.mh - 0.5 ? Math.max(1, Math.round((d.floors * (hi - lo)) / (d.he - d.mh))) : d.floors;
    const n = vis.length;
    if (this.quads.length < n * 8) this.quads = new Float32Array(n * 16);
    const Q = this.quads; // the wall quads on screen: a0, b0, b1, a1
    for (let k = 0; k < n; k++) {
      const i = vis[k];
      Q[k * 8] = E[i] * A0 + B0x;
      Q[k * 8 + 1] = E[i + 1] * A0 + B0y;
      Q[k * 8 + 2] = E[i + 2] * A0 + B0x;
      Q[k * 8 + 3] = E[i + 3] * A0 + B0y;
      Q[k * 8 + 4] = E[i + 2] * A1 + B1x;
      Q[k * 8 + 5] = E[i + 3] * A1 + B1y;
      Q[k * 8 + 6] = E[i] * A1 + B1x;
      Q[k * 8 + 7] = E[i + 1] * A1 + B1y;
    }
    // Walls are filled in runs and the windows of a run drawn after it: runs of one kind of drawing,
    // which the browser sends to the graphics card in a batch. (Wall, windows, wall, windows cannot be
    // batched, and was the costliest thing in a frame.) A run ends where the next wall would cover one
    // already in it, so that no wall's windows land on a wall in front of it; the walls of a convex
    // building never cover each other and make one run.
    const runs = win && this.batch;
    let start = 0;
    for (let k = 0; k < n; k++) {
      if (runs && !d.convex) {
        for (let j = start; j < k; j++)
          if (quadsOverlap(Q, j, k)) {
            this.wallWindows(ctx, d, win, vis, start, k, floors, z, q);
            start = k;
            break;
          }
      }
      const o = k * 8;
      // grow the quad by about half a pixel so neighbouring faces overlap instead of leaving hairlines
      let ex = Q[o + 2] - Q[o];
      let ey = Q[o + 3] - Q[o + 1];
      const el = Math.hypot(ex, ey) || 1;
      ex *= 0.6 / el;
      ey *= 0.6 / el;
      let ux = Q[o + 6] - Q[o];
      let uy = Q[o + 7] - Q[o + 1];
      const ul = Math.hypot(ux, uy) || 1;
      ux *= 0.7 / ul;
      uy *= 0.7 / ul;
      ctx.beginPath();
      ctx.moveTo(Q[o] - ex, Q[o + 1] - ey);
      ctx.lineTo(Q[o + 2] + ex, Q[o + 3] + ey);
      ctx.lineTo(Q[o + 4] + ex + ux, Q[o + 5] + ey + uy);
      ctx.lineTo(Q[o + 6] - ex + ux, Q[o + 7] - ey + uy);
      ctx.closePath();
      ctx.fillStyle = d.cols[vis[k] / 6];
      ctx.fill();
      if (win && !runs) this.wallWindows(ctx, d, win, vis, k, k + 1, floors, z, q);
    }
    if (runs && n) this.wallWindows(ctx, d, win, vis, start, n, floors, z, q);
    if (!top) return;
    // ---- roof
    const roof = d.roof;
    const E1x = d.ox * A1 + B1x;
    const E1y = d.oy * A1 + B1y;
    if (!roof) {
      ctx.setTransform(A1, 0, 0, A1, E1x, E1y);
      ctx.fillStyle = d.roofCol;
      ctx.fill(d.roofPath);
      if (this.quality >= 2) {
        ctx.lineWidth = 0.38;
        ctx.strokeStyle = d.roofEdge;
        for (const rp of d.ringPaths) ctx.stroke(rp);
      }
      if (d.units && z >= 4.5) {
        const u = d.units;
        for (let i = 0; i < u.length; i += 4) {
          ctx.fillStyle = 'rgba(10,14,26,0.3)';
          ctx.fillRect(u[i] + 0.35, u[i + 1] - 0.3, u[i + 2], u[i + 3]);
          ctx.fillStyle = d.unitCol;
          ctx.fillRect(u[i], u[i + 1], u[i + 2], u[i + 3]);
          ctx.fillStyle = d.unitShade;
          ctx.fillRect(u[i] + u[i + 2] * 0.2, u[i + 1] + u[i + 3] * 0.25, u[i + 2] * 0.6, u[i + 3] * 0.5);
        }
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      return;
    }
    // sloped roofs: a base at eave height, then the facets rising to the ridge
    const t2 = Math.min(0.75, d.h / Hc);
    const A2 = (1 + t2) * z;
    const B2x = (-vx * t2 - cx) * z + hw + d.ox * A2;
    const B2y = (-vy * t2 - cy) * z + hh + d.oy * A2;
    ctx.setTransform(A1, 0, 0, A1, E1x, E1y);
    ctx.fillStyle = d.roofDark;
    ctx.fill(d.roofPath);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (roof.levels) {
      // a dome: the outline itself, smaller and lighter level by level
      for (const l of roof.levels) {
        const tl = t1 + (t2 - t1) * l.f;
        const Al = (1 + tl) * z * l.s;
        const Ol = (1 + tl) * z;
        ctx.setTransform(Al, 0, 0, Al, (-vx * tl - cx) * z + hw + (d.ox + roof.cx * (1 - l.s)) * Ol, (-vy * tl - cy) * z + hh + (d.oy + roof.cy * (1 - l.s)) * Ol);
        ctx.fillStyle = l.col;
        ctx.fill(d.roofPath);
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (d.cross) this.cross(ctx, d, v);
      return;
    }
    const DA = A2 - A1;
    const DBx = B2x - E1x;
    const DBy = B2y - E1y;
    if (roof.skirts && roof.rh * z >= 20) {
      // gable ends and the high walls of a lean-to roof, where they face the viewer
      for (const f of roof.skirts) {
        const p = f.p;
        if ((vx - d.ox - p[0]) * f.nx + (vy - d.oy - p[1]) * f.ny <= 0) continue;
        const on = f.on;
        ctx.beginPath();
        for (let i = 0, k = 0; i < 8; i += 2, k++) {
          const x = p[i] * (A1 + DA * on[k]) + E1x + DBx * on[k];
          const y = p[i + 1] * (A1 + DA * on[k]) + E1y + DBy * on[k];
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fillStyle = f.col;
        ctx.fill();
      }
    }
    const facets = roof.facets;
    if (roof.type !== 'gabled' && facets.length > 2 && (roof.svx !== vx || roof.svy !== vy)) {
      // far facets first so near ones overlap them correctly
      const ox = d.ox;
      const oy = d.oy;
      facets.sort((f, g) => ((g.p[0] + g.p[2]) / 2 + ox - vx) ** 2 + ((g.p[1] + g.p[3]) / 2 + oy - vy) ** 2 - (((f.p[0] + f.p[2]) / 2 + ox - vx) ** 2 + ((f.p[1] + f.p[3]) / 2 + oy - vy) ** 2));
      roof.svx = vx;
      roof.svy = vy;
    }
    for (const f of facets) {
      const p = f.p;
      const on = f.on;
      ctx.beginPath();
      for (let i = 0, k = 0; i < p.length; i += 2, k++) {
        const x = p[i] * (A1 + DA * on[k]) + E1x + DBx * on[k];
        const y = p[i + 1] * (A1 + DA * on[k]) + E1y + DBy * on[k];
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = f.col;
      ctx.fill();
    }
    if (d.cross) this.cross(ctx, d, v);
  }

  // Windows of the walls k0..k1-1 of the quads laid out by body().
  wallWindows(ctx, d, win, vis, k0, k1, floors, z, q) {
    const Q = this.quads;
    const c = win.cell;
    let any = false;
    for (let k = k0; k < k1; k++) {
      const o = k * 8;
      const ux = Q[o + 6] - Q[o];
      const uy = Q[o + 7] - Q[o + 1];
      const hp = Math.hypot(ux, uy); // height of the wall on screen
      if (hp < 5 * Math.min(floors, 3)) continue;
      const lenM = d.elen[vis[k] / 6];
      if (lenM < 2.2 || lenM * z < 18 || (q < 2 && (lenM * z < 70 || hp < 24))) continue;
      const bays = Math.max(1, Math.round(lenM / d.bay));
      // the wall as a grid of bays by storeys, and the piece of the window sheet for it drawn in
      ctx.setTransform((Q[o + 2] - Q[o]) / (bays * c), (Q[o + 3] - Q[o + 1]) / (bays * c), ux / (floors * c), uy / (floors * c), Q[o], Q[o + 1]);
      any = true;
      for (let oy = 0; oy < floors; oy += WIN_NY) {
        const nh = Math.min(WIN_NY, floors - oy);
        for (let ox = 0; ox < bays; ox += WIN_NX) {
          const nw = Math.min(WIN_NX, bays - ox);
          ctx.drawImage(win.sheet, 0, 0, nw * c, nh * c, ox * c, oy * c, nw * c, nh * c);
        }
      }
    }
    if (any) ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  // A gilded cross standing on the top of a spire or dome: two bars, each a dark one with a gold one
  // on it. Filled shapes, not strokes -- strokes are slow here.
  cross(ctx, d, v) {
    const { z, W, H, vx, vy, cx, cy, Hc } = v;
    const x = d.ox + d.roof.cx;
    const y = d.oy + d.roof.cy;
    const size = Math.max(2.2, Math.min(4, d.h * 0.06));
    const at = (px, h) => {
      const t = Math.min(0.75, h / Hc);
      return [(px * (1 + t) - vx * t - cx) * z + W / 2, (y * (1 + t) - vy * t - cy) * z + H / 2];
    };
    const a = at(x, d.h - 0.3);
    const b = at(x, d.h + size);
    const l = at(x - size * 0.3, d.h + size * 0.68);
    const r = at(x + size * 0.3, d.h + size * 0.68);
    const bar = (p, q, hw) => {
      let nx = q[1] - p[1];
      let ny = p[0] - q[0];
      const n = Math.hypot(nx, ny) || 1;
      nx = (nx / n) * hw;
      ny = (ny / n) * hw;
      // a little longer than the line, so the ends are covered too
      const ex = (-ny / hw) * hw * 0.7;
      const ey = (nx / hw) * hw * 0.7;
      ctx.beginPath();
      ctx.moveTo(p[0] + nx - ex, p[1] + ny - ey);
      ctx.lineTo(q[0] + nx + ex, q[1] + ny + ey);
      ctx.lineTo(q[0] - nx + ex, q[1] - ny + ey);
      ctx.lineTo(p[0] - nx - ex, p[1] - ny - ey);
      ctx.closePath();
      ctx.fill();
    };
    const hw = Math.max(0.6, 0.1 * z);
    ctx.fillStyle = 'rgba(40,34,20,0.75)';
    bar(a, b, hw + 0.7);
    bar(l, r, hw + 0.7);
    ctx.fillStyle = '#e6c75a';
    bar(a, b, hw);
    bar(l, r, hw);
  }
}
