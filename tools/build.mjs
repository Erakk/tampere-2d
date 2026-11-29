// Step 2: turn the lon/lat extract into the tiled, metre-based game map in /map.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import * as C from './config.mjs';
import * as G from './lib/geom.mjs';
import { classifyArea, buildingKind, buildingProps, roadInfo, railInfo, landmarkKind, parseLen, surfaceClass, CAR_CLASSES } from './lib/classify.mjs';
import { planLanes } from './lib/lanes.mjs';
import { landmarkParts } from './lib/landmarks.mjs';

const { proj, TILE, TILES_X: NX, TILES_Y: NY, MIN_X, MIN_Y, MAX_X, MAX_Y, LO_FACTOR } = C;
const LNX = NX / LO_FACTOR;
const LNY = NY / LO_FACTOR;
const LOT = TILE * LO_FACTOR;
const HI_MARGIN = 16; // metres of overlap kept around clipped areas in detail tiles
const LO_MARGIN = 64;
const SHADOW_K = 0.6; // shadow reach per metre of height, used for guest assignment

const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const rev = (r) => {
  const o = new Array(r.length);
  for (let i = 0, j = r.length - 2; i < r.length; i += 2, j -= 2) {
    o[i] = r[j];
    o[i + 1] = r[j + 1];
  }
  return o;
};
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const idHash = (id, seed = 0) => G.hash2(Math.abs(id) % 2147483647, Math.floor(Math.abs(id) / 2147483647) + 17, seed);

// ------------------------------------------------------------------ A. load + project
const nodes = [];
const ways = [];
const rels = [];
function project(g) {
  const o = new Array(g.length);
  for (let i = 0; i < g.length; i += 2) {
    const p = proj.forward(g[i], g[i + 1]);
    o[i] = p[0];
    o[i + 1] = p[1];
  }
  return o;
}
{
  const rl = readline.createInterface({ input: fs.createReadStream(C.EXTRACT_FILE) });
  for await (const line of rl) {
    const f = JSON.parse(line);
    if (f.t === 'n') {
      const p = proj.forward(f.p[0], f.p[1]);
      nodes.push({ id: f.id, tags: f.tags, x: p[0], y: p[1] });
    } else if (f.t === 'w') ways.push({ id: f.id, tags: f.tags, g: project(f.g) });
    else rels.push({ id: f.id, tags: f.tags, m: f.m.map((m) => ({ role: m.role, g: project(m.g) })) });
  }
}
log('loaded', nodes.length, 'nodes', ways.length, 'ways', rels.length, 'relations');

// ------------------------------------------------------------------ B. classify
const areas = [];
const lines = [];
const roads = [];
const rails = [];
const blds = [];
const parts = [];
const pts = [];
const pois = [];
const places = [];
const landmarks = [];
const osmTrees = [];
const treeRows = [];
const inMap = (x, y, pad = 0) => x >= MIN_X - pad && x <= MAX_X + pad && y >= MIN_Y - pad && y <= MAX_Y + pad;

function normPoly(rings) {
  const a = G.ringArea(rings[0]);
  if (Math.abs(a) < 0.8) return null;
  const out = [a > 0 ? rings[0] : rev(rings[0])];
  let net = Math.abs(a);
  for (let i = 1; i < rings.length; i++) {
    const ha = G.ringArea(rings[i]);
    if (Math.abs(ha) < 0.5) continue;
    out.push(ha < 0 ? rings[i] : rev(rings[i]));
    net -= Math.abs(ha);
  }
  return { rings: out, area: Math.abs(a), net };
}

const POI_KEYS = ['amenity', 'shop', 'tourism', 'leisure', 'office', 'craft', 'historic', 'healthcare', 'railway', 'public_transport'];
const POI_SKIP = new Set(['parking', 'parking_space', 'bench', 'waste_basket', 'recycling', 'bicycle_parking', 'parking_entrance', 'post_box', 'vending_machine', 'platform', 'stop_position', 'tram_stop', 'pitch', 'park', 'playground', 'garden', 'information', 'switch', 'signal']);
function poiKind(t) {
  for (const k of POI_KEYS) {
    const v = t[k];
    if (v && !POI_SKIP.has(v) && v !== 'yes') return k + '=' + v;
  }
  return null;
}
function addPoi(t, x, y, id) {
  if (!t.name || !inMap(x, y)) return;
  const k = poiKind(t);
  if (k) pois.push({ k, n: t.name, x, y });
  const lk = landmarkKind(t);
  if (lk) landmarks.push({ id, k: lk, n: t.name, x, y, wd: t.wikidata, en: t['name:en'], h: parseLen(t.height) || undefined });
}

function addArea(id, t, rings, cls) {
  const np = normPoly(rings);
  if (!np) return;
  const bb = G.bboxOf(np.rings[0]);
  if (bb[2] < MIN_X - 64 || bb[0] > MAX_X + 64 || bb[3] < MIN_Y - 64 || bb[1] > MAX_Y + 64) return;
  const a = { id, k: cls.k, z: cls.z, rings: np.rings, area: np.area, bb };
  if (cls.sub) a.sub = cls.sub;
  if (cls.sp) a.sp = cls.sp.split(';')[0];
  if (cls.sf) a.sf = surfaceClass(cls.sf, 'pedestrian');
  if (t.name) a.n = t.name;
  areas.push(a);
}

function addBuilding(id, t, rings, isPart) {
  if (t.location === 'underground' || (+t.layer < 0 && !t['building:levels'])) return;
  const np = normPoly(rings);
  if (!np || np.net < 2) return;
  const bb = G.bboxOf(np.rings[0]);
  if (bb[2] < MIN_X - 40 || bb[0] > MAX_X + 40 || bb[3] < MIN_Y - 40 || bb[1] > MAX_Y + 40) return;
  const c = G.centroid(np.rings[0]);
  const b = { id, k: buildingKind(t), rings: np.rings, area: np.net, bb, cx: c[0], cy: c[1], ...buildingProps(t) };
  const ob = isPart ? t['building:part'] : t.building;
  if (ob && ob !== 'yes') b.o = ob;
  (isPart ? parts : blds).push(b);
  if (!isPart) addPoi(t, c[0], c[1], id);
}

const BARRIERS = new Set(['fence', 'hedge', 'wall', 'retaining_wall', 'guard_rail', 'city_wall', 'jersey_barrier', 'chain', 'handrail']);
const pavedAreaKind = (t) => (t.highway === 'pedestrian' || t.highway === 'footway' || t.highway === 'path' || t.highway === 'cycleway' ? 'plaza' : 'paved');

for (const w of ways) {
  const t = w.tags;
  const g = w.g;
  if (g.length < 4) continue;
  const closed = G.isClosed(g);
  const ring = closed ? g.slice(0, -2) : null;
  if (t.building && t.building !== 'no') {
    if (closed) addBuilding(w.id, t, [ring], false);
    continue;
  }
  if (t['building:part'] && t['building:part'] !== 'no') {
    if (closed) addBuilding(w.id, t, [ring], true);
    continue;
  }
  if (closed && t.name) {
    const c = G.centroid(ring);
    addPoi(t, c[0], c[1], w.id);
  }
  if (t.highway) {
    if (closed && t.area === 'yes') {
      if (!(+t.layer < 0) && t.indoor !== 'yes') addArea(w.id, t, [ring], { k: pavedAreaKind(t), z: 3, sf: t.surface });
      continue;
    }
    if (t.highway === 'platform') {
      lines.push({ id: w.id, k: 'platform', w: 2.6, g });
      continue;
    }
    const info = roadInfo(t);
    if (info) roads.push({ id: w.id, g, bb: G.bboxOf(g), ...info });
    continue;
  }
  if (t.railway) {
    if (t.railway === 'platform') {
      if (+t.layer < 0 || t.tunnel) continue;
      if (closed) addArea(w.id, t, [ring], { k: 'platform', z: 3.2 });
      else lines.push({ id: w.id, k: 'platform', w: 3, g });
      continue;
    }
    const ri = railInfo(t);
    if (ri) rails.push({ id: w.id, g, bb: G.bboxOf(g), ...ri });
    continue;
  }
  if (t.waterway) {
    const ww = t.waterway;
    if (ww === 'stream' || ww === 'ditch' || ww === 'drain' || ww === 'canal') {
      if (!t.tunnel) {
        const wd = parseLen(t.width);
        lines.push({ id: w.id, k: ww === 'stream' || ww === 'canal' ? 'stream' : 'ditch', w: wd > 0.3 && wd < 30 ? wd : ww === 'canal' ? 5 : ww === 'stream' ? 2.2 : 1, g });
      }
      continue;
    }
    if (ww === 'dam' || ww === 'weir') {
      if (closed && ww === 'dam') addArea(w.id, t, [ring], { k: 'dam', z: 3.3 });
      else lines.push({ id: w.id, k: ww, w: 3, g });
      continue;
    }
    if (ww !== 'riverbank' && ww !== 'dock') continue;
  }
  if (t.barrier) {
    if (BARRIERS.has(t.barrier)) lines.push({ id: w.id, k: t.barrier === 'city_wall' ? 'wall' : t.barrier, g });
    continue;
  }
  if (t.natural === 'cliff') {
    lines.push({ id: w.id, k: 'cliff', g });
    continue;
  }
  if (t.natural === 'tree_row') {
    treeRows.push(g);
    continue;
  }
  if (t.man_made === 'pier' && !closed) {
    const wd = parseLen(t.width);
    lines.push({ id: w.id, k: 'pier', w: wd > 0.4 && wd < 20 ? wd : 2, g });
    continue;
  }
  if ((t.man_made === 'breakwater' || t.man_made === 'groyne') && !closed) {
    lines.push({ id: w.id, k: 'breakwater', w: 3, g });
    continue;
  }
  if (t.power === 'line' || t.power === 'minor_line') {
    lines.push({ id: w.id, k: 'power', g });
    continue;
  }
  if (t.leisure === 'track' && t.area !== 'yes') {
    const wd = parseLen(t.width);
    lines.push({ id: w.id, k: 'track', w: wd > 0.5 && wd < 30 ? wd : 6, g, sf: t.surface ? surfaceClass(t.surface, 'track') : 'r' });
    continue;
  }
  if (closed) {
    const cls = classifyArea(t);
    if (cls) addArea(w.id, t, [ring], cls);
  }
}

for (const r of rels) {
  const t = r.tags;
  const polys = G.buildMultipolygon(r.m);
  if (!polys.length) continue;
  let cls = null;
  const isB = t.building && t.building !== 'no';
  const isP = !isB && t['building:part'] && t['building:part'] !== 'no';
  if (!isB && !isP) {
    if (t.highway) {
      if (+t.layer < 0 || t.indoor === 'yes') continue;
      cls = { k: pavedAreaKind(t), z: 3, sf: t.surface };
    } else cls = classifyArea(t);
    if (!cls) continue;
  }
  polys.forEach((rings, i) => {
    const id = -(r.id * 16 + Math.min(i, 15));
    if (isB || isP) addBuilding(id, t, rings, isP);
    else addArea(id, t, rings, cls);
  });
  if (!isB && !isP && t.name) {
    // label point: centroid of the largest outer ring
    let best = polys[0][0];
    for (const p of polys) if (Math.abs(G.ringArea(p[0])) > Math.abs(G.ringArea(best))) best = p[0];
    const c = G.centroid(best);
    addPoi(t, c[0], c[1], -r.id);
  }
}
log('classified:', areas.length, 'areas', roads.length, 'roads', rails.length, 'rails', lines.length, 'lines', blds.length, 'buildings', parts.length, 'parts');

// ---- zones lookup (for untyped buildings)
const ZCELL = 128;
const zoneGrid = new Map();
const ZONE_KINDS = new Set(['residential', 'commercial', 'retail', 'industrial', 'railyard', 'institution', 'allotments', 'quarry', 'military', 'farmyard', 'themepark']);
for (const a of areas) {
  if (!ZONE_KINDS.has(a.k)) continue;
  const x0 = Math.floor(a.bb[0] / ZCELL);
  const x1 = Math.floor(a.bb[2] / ZCELL);
  const y0 = Math.floor(a.bb[1] / ZCELL);
  const y1 = Math.floor(a.bb[3] / ZCELL);
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const key = x * 100000 + y;
      const l = zoneGrid.get(key);
      if (l) l.push(a);
      else zoneGrid.set(key, [a]);
    }
}
function zoneAt(x, y) {
  const l = zoneGrid.get(Math.floor(x / ZCELL) * 100000 + Math.floor(y / ZCELL));
  if (!l) return null;
  let best = null;
  for (const a of l) {
    if (x < a.bb[0] || x > a.bb[2] || y < a.bb[1] || y > a.bb[3]) continue;
    if (best && a.area >= best.area) continue;
    if (G.pointInPoly(x, y, a.rings)) best = a;
  }
  return best ? best.k : null;
}

// ---- building kinds, heights, parts
function resolveBuilding(b, parent) {
  let k = b.k;
  const j = idHash(b.id, 3);
  if (k === 'yes' && parent) k = parent.k;
  if (k === 'yes') {
    const zone = zoneAt(b.cx, b.cy);
    const a = b.area;
    if (b.lv >= 3 || b.h > 11) k = zone === 'industrial' ? 'industrial' : zone === 'commercial' || zone === 'retail' ? 'commercial' : zone === 'institution' ? 'public' : 'apartments';
    else if (zone === 'industrial' || zone === 'railyard' || zone === 'quarry' || zone === 'military') k = a < 60 ? 'shed' : 'industrial';
    else if (zone === 'commercial' || zone === 'retail' || zone === 'themepark') k = a < 40 ? 'shed' : 'commercial';
    else if (zone === 'institution') k = a < 60 ? 'shed' : 'public';
    else if (zone === 'allotments') k = 'cottage';
    else if (a < 55) k = 'shed';
    else if (a < 330) k = 'house';
    else if (a < 1100 && zone === 'residential') k = 'apartments';
    else k = 'block';
  }
  b.k = k;
  if (!b.h) {
    let h;
    if (b.lv) h = b.lv * (k === 'house' || k === 'terrace' || k === 'cottage' ? 2.9 : 3.15) + 0.8 + (b.rl || 0) * 1.4;
    else if (parent && parent.h) h = parent.h;
    else
      switch (k) {
        case 'house': h = (b.area > 170 ? 6.2 : 4.8) + j * 2; break;
        case 'cottage': h = 3.1 + j * 0.5; break;
        case 'shed': h = 2.5 + j * 0.7; break;
        case 'garage': h = 2.8 + j * 0.5; break;
        case 'canopy': h = 3.8; break;
        case 'terrace': h = 5.6 + j * 1.6; break;
        case 'apartments': h = [10, 13, 13, 16, 16, 19, 22, 25][Math.floor(j * 8)]; break;
        case 'commercial': h = (b.area > 3000 ? 9 : 6.5) + j * 4; break;
        case 'industrial': h = 7.5 + j * 4.5; break;
        case 'public': h = 8.5 + j * 4; break;
        case 'church': h = 15; break;
        case 'utility': h = 3; break;
        case 'kiosk': h = 3.2; break;
        case 'parking': h = 9; break;
        case 'tower': h = 28; break;
        case 'greenhouse': h = 3.5; break;
        case 'bridge': h = 6; break;
        case 'ruins': h = 2; break;
        default: h = 8.5 + j * 5;
      }
    b.h = Math.round(h * 10) / 10;
  }
  if (k === 'canopy' && b.mh === undefined) b.mh = Math.max(0, b.h - 0.5);
  if (k === 'bridge' && b.mh === undefined) b.mh = Math.max(0, b.h - 1.5);
  if (b.mh >= b.h) b.mh = Math.max(0, b.h - 0.5);
  if (!b.rs && !parent) {
    if ((k === 'house' || k === 'cottage' || k === 'terrace' || k === 'garage') && b.area < 700) b.rs = 'gabled';
  }
}
{
  // spatial hash of building outlines for part -> parent lookup
  const cell = 64;
  const grid = new Map();
  for (const b of blds) {
    b.partArea = 0;
    for (let y = Math.floor(b.bb[1] / cell); y <= Math.floor(b.bb[3] / cell); y++)
      for (let x = Math.floor(b.bb[0] / cell); x <= Math.floor(b.bb[2] / cell); x++) {
        const key = x * 100000 + y;
        const l = grid.get(key);
        if (l) l.push(b);
        else grid.set(key, [b]);
      }
  }
  for (const b of blds) resolveBuilding(b, null);
  let orphan = 0;
  for (const p of parts) {
    const l = grid.get(Math.floor(p.cx / cell) * 100000 + Math.floor(p.cy / cell));
    let parent = null;
    if (l)
      for (const b of l) {
        if (p.cx < b.bb[0] || p.cx > b.bb[2] || p.cy < b.bb[1] || p.cy > b.bb[3]) continue;
        if (G.pointInPoly(p.cx, p.cy, b.rings) && (!parent || b.area < parent.area)) parent = b;
      }
    if (parent) {
      parent.partArea += p.area;
      p.of = parent.id;
      if (!p.c && parent.c) p.c = parent.c;
      if (!p.rc && parent.rc) p.rc = parent.rc;
      if (!p.m && parent.m) p.m = parent.m;
      if (!p.n && parent.n) p.pn = parent.n;
    } else orphan++;
    resolveBuilding(p, parent);
    p.part = 1;
  }
  let withParts = 0;
  for (const b of blds) {
    if (b.partArea >= 0.5 * b.area) {
      b.hp = 1;
      withParts++;
    }
    delete b.partArea;
  }
  // towers, drums and domes for a few landmarks that are mapped as a flat outline only
  const made = landmarkParts(blds);
  for (const p of made) parts.push(p);
  log('buildings with 3D parts:', withParts, 'orphan parts:', orphan, '; hand-made landmark parts:', made.length);
}
const allBlds = blds.concat(parts);

// ---- lines bbox
for (const l of lines) l.bb = G.bboxOf(l.g);

// ---- road vertex index (crossings, signals)
const RANK = { motorway: 9, trunk: 8, primary: 7, secondary: 6, tertiary: 5, unclassified: 4, residential: 4, living_street: 3, motorway_link: 6, trunk_link: 6, primary_link: 5, secondary_link: 5, tertiary_link: 4, busway: 3, service: 2, raceway: 2, road: 3 };
const vkey = (x, y) => Math.round(x * 20) + ':' + Math.round(y * 20);

// ---- lanes and widths that make sense along each road (see lib/lanes.mjs); auxRoads are the
// strips of roadway it adds beside the roads: turn-lane pockets and the wedges where a road widens
const lanePlan = planLanes(roads, vkey);
const auxRoads = lanePlan.aux;
{
  const st = lanePlan.stats;
  log('lane plan:', st.filled, 'one-way pieces took their lanes from the road around them,', st.split, 'from the street they split off;', st.pockets, 'pieces have turn-lane pockets (' + st.pocketLanes + ' lanes,', st.strips, 'strips,', st.ramps, 'running on along a slip road);', st.wedges, 'wedges where a road changes width');
}

const roadVerts = new Map();
for (const r of roads) {
  const rk = RANK[r.k];
  if (!rk || r.tn) continue;
  const g = r.g;
  for (let i = 0; i < g.length; i += 2) {
    const i0 = Math.max(0, i - 2);
    const i1 = Math.min(g.length - 2, i + 2);
    const key = vkey(g[i], g[i + 1]);
    const prev = roadVerts.get(key);
    if (prev && prev.rk >= rk) continue;
    // with turn-lane pockets the roadway is wider than the line's own lanes, and not centred on it
    roadVerts.set(key, { rk, w: r.wf || r.w, cs: r.cs || 0, a: Math.atan2(g[i1 + 1] - g[i0 + 1], g[i1] - g[i0]) });
  }
}

// ---- points
const PLACE_KINDS = new Set(['city', 'town', 'suburb', 'neighbourhood', 'quarter', 'village', 'hamlet', 'locality', 'islet', 'island', 'square']);
for (const n of nodes) {
  const t = n.tags;
  const { x, y } = n;
  if (!inMap(x, y, 20)) continue;
  const p = (k, extra) => pts.push({ k, x, y, ...extra });
  if (t.natural === 'tree') {
    osmTrees.push({ x, y, lt: t.leaf_type, genus: (t.genus || t.species || t['species:fi'] || '').toLowerCase(), cr: parseLen(t.diameter_crown) });
    continue;
  }
  const hw = t.highway;
  if (hw === 'street_lamp') p('lamp');
  else if (hw === 'crossing') {
    if (t.crossing !== 'unmarked' && t.crossing !== 'no' && t['crossing:markings'] !== 'no') {
      const rv = roadVerts.get(vkey(x, y));
      if (rv && rv.rk >= 3) {
        const at = rv.cs ? { x: x - Math.sin(rv.a) * rv.cs, y: y + Math.cos(rv.a) * rv.cs } : null; // the middle of the whole roadway
        p('crossing', { ...at, a: Math.round((rv.a * 180) / Math.PI), w: rv.w, sg: t.crossing === 'traffic_signals' || t['crossing:signals'] === 'yes' ? 1 : undefined });
      }
    }
  } else if (hw === 'traffic_signals') {
    const rv = roadVerts.get(vkey(x, y));
    p('signal', rv ? { a: Math.round((rv.a * 180) / Math.PI), w: rv.w } : {});
  } else if (hw === 'bus_stop') p('bus_stop', { n: t.name });
  else if (hw === 'turning_circle') p('turning_circle');
  else if (hw === 'stop' || hw === 'give_way') {
    const rv = roadVerts.get(vkey(x, y));
    if (rv) p(hw, { a: Math.round((rv.a * 180) / Math.PI), w: rv.w });
  }
  if (t.railway === 'tram_stop') p('tram_stop', { n: t.name });
  if (t.railway === 'level_crossing' || t.railway === 'tram_level_crossing') p('level_crossing');
  const am = t.amenity;
  if (am === 'bench') p('bench', { a: t.direction !== undefined && isFinite(+t.direction) ? Math.round(+t.direction) : undefined });
  else if (am === 'waste_basket') p('bin');
  else if (am === 'fountain') p('fountain', { n: t.name });
  else if (am === 'bicycle_parking') p('bike_rack');
  else if (am === 'post_box') p('post_box');
  const mm = t.man_made;
  if (mm === 'flagpole') p('flagpole');
  else if (mm === 'manhole') p('manhole');
  else if (mm === 'mast' || mm === 'tower' || mm === 'chimney' || mm === 'antenna') p(mm === 'antenna' ? 'mast' : mm, { h: parseLen(t.height) || undefined, n: t.name });
  else if (mm === 'street_cabinet') p('cabinet');
  if (t.power === 'tower') p('pylon');
  else if (t.power === 'pole') p('pole');
  if (t.barrier === 'bollard' || t.barrier === 'block') p('bollard');
  else if (t.barrier === 'gate' || t.barrier === 'lift_gate' || t.barrier === 'swing_gate' || t.barrier === 'sliding_gate') p('gate');
  if (t.natural === 'rock' || t.natural === 'stone') p('boulder');
  else if (t.natural === 'peak' || t.natural === 'hill') {
    if (t.name) places.push({ k: 'peak', n: t.name, x, y, ele: parseLen(t.ele) || undefined });
  } else if (t.natural === 'shrub') osmTrees.push({ x, y, bush: 1 });
  if (t.leisure === 'picnic_table') p('picnic');
  else if (t.leisure === 'firepit') p('firepit');
  if (t.tourism === 'artwork' || t.historic === 'memorial' || t.historic === 'monument') p('statue', { n: t.name });
  if (t.place && PLACE_KINDS.has(t.place) && t.name) places.push({ k: t.place, n: t.name, x, y, pop: +t.population || undefined });
  if (t.natural === 'bay' || t.natural === 'cape') {
    if (t.name) places.push({ k: t.natural, n: t.name, x, y });
  }
  addPoi(t, x, y, n.id);
}
for (const a of areas) {
  if (!a.n) continue;
  const big = a.k === 'water' ? a.area > 4000 : (a.k === 'park' || a.k === 'forest' || a.k === 'cemetery' || a.k === 'golf' || a.k === 'recreation') && a.area > 12000;
  if (!big) continue;
  const clipped = G.clipRing(a.rings[0], MIN_X, MIN_Y, MAX_X, MAX_Y);
  if (!clipped) continue;
  const c = G.centroid(clipped);
  places.push({ k: a.k === 'water' ? 'water' : 'park', n: a.n, x: c[0], y: c[1], area: Math.round(Math.abs(G.ringArea(clipped))) });
}
log('points:', pts.length, 'pois:', pois.length, 'places:', places.length, 'landmarks:', landmarks.length, 'osm trees:', osmTrees.length, 'tree rows:', treeRows.length);

// ---- overpasses and tunnels
// ov: a bridge that some other road, path or track passes beneath (needs to be drawn above them).
// fe: which ends of a bridge / tunnel way are open to the ordinary road (bit 1 = start, bit 2 = end);
//     an end that continues into another bridge / tunnel way is not open.
{
  const CELL = 64;
  const segGrid = new Map();
  const layerOf = (w) => w.ly || (w.br ? 1 : 0);
  const every = roads.concat(rails);
  for (const w of every) {
    if (w.tn === 1) continue;
    const g = w.g;
    for (let i = 2; i < g.length; i += 2) {
      const x0 = Math.floor(Math.min(g[i - 2], g[i]) / CELL);
      const x1 = Math.floor(Math.max(g[i - 2], g[i]) / CELL);
      const y0 = Math.floor(Math.min(g[i - 1], g[i + 1]) / CELL);
      const y1 = Math.floor(Math.max(g[i - 1], g[i + 1]) / CELL);
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const key = x * 100000 + y;
          const l = segGrid.get(key);
          if (l) l.push(w, i);
          else segGrid.set(key, [w, i]);
        }
    }
  }
  let nOv = 0;
  const ovPoints = [];
  for (const b of every) {
    if (!(b.br || b.ly > 0) || b.tn) continue;
    const lb = b.ly || 1;
    const g = b.g;
    const n = g.length;
    search: for (let i = 2; i < n; i += 2) {
      const ax = g[i - 2];
      const ay = g[i - 1];
      const bx = g[i];
      const by = g[i + 1];
      const x0 = Math.floor(Math.min(ax, bx) / CELL);
      const x1 = Math.floor(Math.max(ax, bx) / CELL);
      const y0 = Math.floor(Math.min(ay, by) / CELL);
      const y1 = Math.floor(Math.max(ay, by) / CELL);
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const l = segGrid.get(x * 100000 + y);
          if (!l) continue;
          for (let k = 0; k < l.length; k += 2) {
            const w = l[k];
            if (w === b || layerOf(w) >= lb) continue;
            const wg = w.g;
            const j = l[k + 1];
            const cx = wg[j - 2];
            const cy = wg[j - 1];
            const dx = wg[j] - cx;
            const dy = wg[j + 1] - cy;
            const ex = bx - ax;
            const ey = by - ay;
            const den = ex * dy - ey * dx;
            if (Math.abs(den) < 1e-9) continue;
            const t = ((cx - ax) * dy - (cy - ay) * dx) / den;
            const u = ((cx - ax) * ey - (cy - ay) * ex) / den;
            if (t < 0 || t > 1 || u < 0 || u > 1) continue;
            const px = ax + ex * t;
            const py = ay + ey * t;
            // meeting at a shared end point is a junction, not a crossing
            if (Math.hypot(px - g[0], py - g[1]) < 0.6 || Math.hypot(px - g[n - 2], py - g[n - 1]) < 0.6) continue;
            if (Math.hypot(px - wg[0], py - wg[1]) < 0.3 || Math.hypot(px - wg[wg.length - 2], py - wg[wg.length - 1]) < 0.3) continue;
            b.ov = 1;
            nOv++;
            break search;
          }
        }
    }
    if (b.ov) for (let i = 2; i < n; i += 2) ovPoints.push((g[i - 2] + g[i]) / 2, (g[i - 1] + g[i + 1]) / 2);
  }
  // bridge slabs (man_made=bridge outlines) that belong to an overpass
  let nSlab = 0;
  for (const a of areas) {
    if (a.k !== 'bridge') continue;
    for (let i = 0; i < ovPoints.length; i += 2) {
      const x = ovPoints[i];
      const y = ovPoints[i + 1];
      if (x < a.bb[0] || x > a.bb[2] || y < a.bb[1] || y > a.bb[3]) continue;
      if (G.pointInPoly(x, y, a.rings)) {
        a.ov = 1;
        nSlab++;
        break;
      }
    }
  }
  // every bridge way on a slab that is an overpass belongs to that deck, whatever lies below its own span
  let nSame = 0;
  const ovSlabs = areas.filter((a) => a.k === 'bridge' && a.ov);
  for (const b of every) {
    if (b.ov || !(b.br || b.ly > 0) || b.tn) continue;
    const g = b.g;
    let inside = 0;
    let total = 0;
    for (let i = 2; i < g.length; i += 2) {
      const x = (g[i - 2] + g[i]) / 2;
      const y = (g[i - 1] + g[i + 1]) / 2;
      const len = Math.hypot(g[i] - g[i - 2], g[i + 1] - g[i - 1]);
      total += len;
      for (const a of ovSlabs) {
        if (x < a.bb[0] || x > a.bb[2] || y < a.bb[1] || y > a.bb[3]) continue;
        if (G.pointInPoly(x, y, a.rings)) {
          inside += len;
          break;
        }
      }
    }
    if (inside * 2 > total) {
      b.ov = 1;
      nSame++;
    }
  }
  // open ends. A bridge that is not an overpass is drawn and driven as ordinary road, so an overpass
  // that continues into one is open there; so is any end where an ordinary road joins, even if another
  // piece of the structure meets it there too. A way that closes on itself has no end at all.
  const count = (map, key, w) => {
    const s = map.get(key);
    if (s) s.add(w);
    else map.set(key, new Set([w]));
  };
  const brVerts = new Map();
  const tnVerts = new Map();
  const endMap = (r) => (r.tn === 1 ? tnVerts : (r.br || r.ly > 0) && r.ov ? brVerts : null);
  for (const r of roads) {
    const m = endMap(r);
    if (!m) continue;
    for (let i = 0; i < r.g.length; i += 2) count(m, vkey(r.g[i], r.g[i + 1]), r);
  }
  const streetVerts = new Set();
  for (const r of roads) {
    if (endMap(r) || r.fw === 'x') continue;
    for (let i = 0; i < r.g.length; i += 2) streetVerts.add(vkey(r.g[i], r.g[i + 1]));
  }
  for (const r of roads) {
    const m = endMap(r);
    if (!m) continue;
    const g = r.g;
    const a = vkey(g[0], g[1]);
    const b = vkey(g[g.length - 2], g[g.length - 1]);
    const open = (key) => m.get(key).size < 2 || streetVerts.has(key);
    r.fe = a === b ? 0 : (open(a) ? 1 : 0) | (open(b) ? 2 : 0);
  }
  log('overpasses:', nOv, 'of', every.filter((w) => (w.br || w.ly > 0) && !w.tn).length, 'bridges, plus', nSame, 'sharing a slab with one; bridge slabs over traffic:', nSlab, '; tunnel ways:', roads.filter((r) => r.tn === 1).length);
}

// ------------------------------------------------------------------ C. distribute into tiles
const hi = Array.from({ length: NX * NY }, () => ({ areas: [], lines: [], roads: [], rails: [], bld: [], pts: [], pois: [], trees: [], treesG: [] }));
const lo = Array.from({ length: LNX * LNY }, () => ({ areas: [], lines: [], roads: [], rails: [], bld: [] }));
const txOf = (x) => Math.floor((x - MIN_X) / TILE);
const tyOf = (y) => Math.floor((y - MIN_Y) / TILE);

function forHiTiles(bb, pad, fn) {
  const x0 = clamp(txOf(bb[0] - pad), 0, NX - 1);
  const x1 = clamp(txOf(bb[2] + pad), 0, NX - 1);
  const y0 = clamp(tyOf(bb[1] - pad), 0, NY - 1);
  const y1 = clamp(tyOf(bb[3] + pad), 0, NY - 1);
  if (bb[2] + pad < MIN_X || bb[0] - pad > MAX_X || bb[3] + pad < MIN_Y || bb[1] - pad > MAX_Y) return;
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) fn(tx, ty);
}
function lineTouchesRect(g, x0, y0, x1, y1) {
  for (let i = 2; i < g.length; i += 2) if (G.segIntersectsRect(g[i - 2], g[i - 1], g[i], g[i + 1], x0, y0, x1, y1)) return true;
  return false;
}
function distributeLine(f, pad, target, size, nx, ny) {
  const bb = f.bb;
  if (bb[2] + pad < MIN_X || bb[0] - pad > MAX_X || bb[3] + pad < MIN_Y || bb[1] - pad > MAX_Y) return;
  const x0 = clamp(Math.floor((bb[0] - pad - MIN_X) / size), 0, nx - 1);
  const x1 = clamp(Math.floor((bb[2] + pad - MIN_X) / size), 0, nx - 1);
  const y0 = clamp(Math.floor((bb[1] - pad - MIN_Y) / size), 0, ny - 1);
  const y1 = clamp(Math.floor((bb[3] + pad - MIN_Y) / size), 0, ny - 1);
  for (let ty = y0; ty <= y1; ty++)
    for (let tx = x0; tx <= x1; tx++) {
      const rx = MIN_X + tx * size;
      const ry = MIN_Y + ty * size;
      if ((x0 === x1 && y0 === y1) || lineTouchesRect(f.g, rx - pad, ry - pad, rx + size + pad, ry + size + pad)) target[ty * nx + tx].push(f);
    }
}

// areas: clip into lo tiles (simplified) and hi tiles (full detail)
const LO_AREA_SKIP = new Set(['pspace', 'flowerbed', 'fountain', 'playground', 'pool', 'platform', 'bridge', 'dam', 'substation']);
areas.sort((a, b) => a.z - b.z || b.area - a.area || a.id - b.id);
let areaPieces = 0;
for (let ai = 0; ai < areas.length; ai++) {
  const a = areas[ai];
  const rings0 = G.clipPoly(a.rings, MIN_X - 80, MIN_Y - 80, MAX_X + 80, MAX_Y + 80);
  if (!rings0) continue;
  const bb = G.bboxOf(rings0[0]);
  const loOk = !LO_AREA_SKIP.has(a.k) && a.area >= (a.k === 'water' ? 60 : a.k === 'pitch' ? 400 : 250);
  let simp = null;
  if (loOk) {
    simp = [];
    for (let i = 0; i < rings0.length; i++) {
      const s = G.simplify(rings0[i], 1.6, true);
      if (i === 0 || Math.abs(G.ringArea(s)) > 40) simp.push(s);
    }
  }
  const lx0 = clamp(Math.floor((bb[0] - MIN_X) / LOT), 0, LNX - 1);
  const lx1 = clamp(Math.floor((bb[2] - MIN_X) / LOT), 0, LNX - 1);
  const ly0 = clamp(Math.floor((bb[1] - MIN_Y) / LOT), 0, LNY - 1);
  const ly1 = clamp(Math.floor((bb[3] - MIN_Y) / LOT), 0, LNY - 1);
  for (let ly = ly0; ly <= ly1; ly++)
    for (let lx = lx0; lx <= lx1; lx++) {
      const rx = MIN_X + lx * LOT;
      const ry = MIN_Y + ly * LOT;
      if (simp) {
        const p = G.clipPoly(simp, rx - LO_MARGIN, ry - LO_MARGIN, rx + LOT + LO_MARGIN, ry + LOT + LO_MARGIN);
        if (p) lo[ly * LNX + lx].areas.push({ a, p });
      }
      const piece = G.clipPoly(rings0, rx - HI_MARGIN, ry - HI_MARGIN, rx + LOT + HI_MARGIN, ry + LOT + HI_MARGIN);
      if (!piece) continue;
      const pbb = G.bboxOf(piece[0]);
      for (let j = 0; j < LO_FACTOR; j++)
        for (let i = 0; i < LO_FACTOR; i++) {
          const hx = rx + i * TILE;
          const hy = ry + j * TILE;
          if (pbb[2] < hx - HI_MARGIN || pbb[0] > hx + TILE + HI_MARGIN || pbb[3] < hy - HI_MARGIN || pbb[1] > hy + TILE + HI_MARGIN) continue;
          const p = G.clipPoly(piece, hx - HI_MARGIN, hy - HI_MARGIN, hx + TILE + HI_MARGIN, hy + TILE + HI_MARGIN);
          if (p) {
            hi[(ly * LO_FACTOR + j) * NX + lx * LO_FACTOR + i].areas.push({ a, p });
            areaPieces++;
          }
        }
    }
}
log('area pieces in detail tiles:', areaPieces);

const LO_ROADS = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'pedestrian', 'busway']);
const roadsHi = hi.map((t) => t.roads);
const roadsLo = lo.map((t) => t.roads);
for (const r of roads.concat(auxRoads)) {
  distributeLine(r, r.w / 2 + 8, roadsHi, TILE, NX, NY);
  if (LO_ROADS.has(r.k) && !r.tn && !r.ax) {
    const s = { ...r, g: G.simplify(r.g, 1.2, false) };
    distributeLine(s, 24, roadsLo, LOT, LNX, LNY);
  }
}
const railsHi = hi.map((t) => t.rails);
const railsLo = lo.map((t) => t.rails);
for (const r of rails) {
  distributeLine(r, 8, railsHi, TILE, NX, NY);
  if (!r.tn && r.k !== 'miniature') distributeLine({ ...r, g: G.simplify(r.g, 1.2, false) }, 24, railsLo, LOT, LNX, LNY);
}
const linesHi = hi.map((t) => t.lines);
const linesLo = lo.map((t) => t.lines);
for (const l of lines) {
  distributeLine(l, (l.w || 1) / 2 + 6, linesHi, TILE, NX, NY);
  if ((l.k === 'stream' && G.lineLength(l.g) > 150) || l.k === 'pier' || l.k === 'breakwater') distributeLine({ ...l, g: G.simplify(l.g, 1.5, false) }, 24, linesLo, LOT, LNX, LNY);
}
for (const b of allBlds) {
  const cx = (b.bb[0] + b.bb[2]) / 2;
  const cy = (b.bb[1] + b.bb[3]) / 2;
  const htx = clamp(txOf(cx), 0, NX - 1);
  const hty = clamp(tyOf(cy), 0, NY - 1);
  b.home = hty * NX + htx;
  forHiTiles(b.bb, b.h * SHADOW_K + 4, (tx, ty) => hi[ty * NX + tx].bld.push(b));
  if (!b.part && b.area >= 35 && !(b.k === 'canopy' && b.area < 150)) {
    const pad = b.h * SHADOW_K + 12;
    const x0 = clamp(Math.floor((b.bb[0] - pad - MIN_X) / LOT), 0, LNX - 1);
    const x1 = clamp(Math.floor((b.bb[2] + pad - MIN_X) / LOT), 0, LNX - 1);
    const y0 = clamp(Math.floor((b.bb[1] - pad - MIN_Y) / LOT), 0, LNY - 1);
    const y1 = clamp(Math.floor((b.bb[3] + pad - MIN_Y) / LOT), 0, LNY - 1);
    if (!(b.bb[2] + pad < MIN_X || b.bb[0] - pad > MAX_X || b.bb[3] + pad < MIN_Y || b.bb[1] - pad > MAX_Y))
      for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) lo[ty * LNX + tx].bld.push(b);
  }
}
const PT_PAD = { crossing: 12, signal: 4, turning_circle: 14, stop: 8, give_way: 8 };
for (const p of pts) {
  if (!inMap(p.x, p.y)) continue;
  const home = clamp(tyOf(p.y), 0, NY - 1) * NX + clamp(txOf(p.x), 0, NX - 1);
  const pad = PT_PAD[p.k] || 3;
  forHiTiles([p.x, p.y, p.x, p.y], pad, (tx, ty) => {
    const ix = ty * NX + tx;
    hi[ix].pts.push(ix === home ? p : { ...p, g: 1 });
  });
}
for (const p of pois) hi[clamp(tyOf(p.y), 0, NY - 1) * NX + clamp(txOf(p.x), 0, NX - 1)].pois.push(p);
log('distributed');

// ------------------------------------------------------------------ D. per-tile surface raster + trees
const S = { NONE: 0, GRASS: 1, FOREST: 2, SCRUB: 3, PARK: 4, FIELD: 5, WETLAND: 6, ROCK: 7, SAND: 8, WATER: 9, YARD: 10, PAVED: 11, ROAD: 12, PATH_PAVED: 13, PATH_SOFT: 14, RAIL: 15, BUILDING: 16, SPORT: 17, CEMETERY: 18, INDUSTRIAL: 19, DECK: 20, COMMERCIAL: 21 };
const AREA_CODE = {
  residential: S.YARD, institution: S.YARD, allotments: S.YARD, farmyard: S.YARD, sports: S.GRASS, themepark: S.COMMERCIAL,
  commercial: S.COMMERCIAL, retail: S.COMMERCIAL, industrial: S.INDUSTRIAL, railyard: S.INDUSTRIAL, military: S.INDUSTRIAL,
  quarry: S.INDUSTRIAL, construction: S.INDUSTRIAL, substation: S.INDUSTRIAL, paved: S.PAVED,
  forest: S.FOREST, scrub: S.SCRUB, heath: S.SCRUB, grass: S.GRASS, recreation: S.GRASS, golf: S.GRASS, dogpark: S.GRASS,
  garden: S.PARK, meadow: S.FIELD, farmland: S.FIELD, park: S.PARK, wetland: S.WETLAND, rock: S.ROCK, sand: S.SAND, beach: S.SAND,
  cemetery: S.CEMETERY, water: S.WATER, pool: S.WATER, fountain: S.WATER, shoal: S.WATER,
  parking: S.PAVED, pspace: S.PAVED, plaza: S.PAVED, platform: S.PAVED, dam: S.PAVED, pier: S.DECK, bridge: S.DECK,
  pitch: S.SPORT, track: S.SPORT, playground: S.SPORT, flowerbed: S.GRASS,
};
const GM = 6; // raster margin in cells (1 m cells)
const GW = TILE + 2 * GM;

function fillPoly(grid, rings, ox, oy, val) {
  let y0 = Infinity;
  let y1 = -Infinity;
  const o = rings[0];
  for (let i = 1; i < o.length; i += 2) {
    if (o[i] < y0) y0 = o[i];
    if (o[i] > y1) y1 = o[i];
  }
  const j0 = Math.max(0, Math.floor(y0 - oy));
  const j1 = Math.min(GW - 1, Math.ceil(y1 - oy));
  const xs = [];
  for (let j = j0; j <= j1; j++) {
    const y = oy + j + 0.5;
    xs.length = 0;
    for (const r of rings) {
      const n = r.length;
      let px = r[n - 2];
      let py = r[n - 1];
      for (let i = 0; i < n; i += 2) {
        const cx = r[i];
        const cy = r[i + 1];
        if (cy > y !== py > y) xs.push(px + ((y - py) / (cy - py)) * (cx - px));
        px = cx;
        py = cy;
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil(xs[k] - ox - 0.5));
      const i1 = Math.min(GW - 1, Math.floor(xs[k + 1] - ox - 0.5));
      for (let i = i0; i <= i1; i++) grid[j * GW + i] = val;
    }
  }
}
function strokeLine(grid, g, hw, ox, oy, val) {
  const hw2 = hw * hw;
  for (let s = 2; s < g.length; s += 2) {
    const ax = g[s - 2] - ox;
    const ay = g[s - 1] - oy;
    const bx = g[s] - ox;
    const by = g[s + 1] - oy;
    const i0 = Math.max(0, Math.floor(Math.min(ax, bx) - hw));
    const i1 = Math.min(GW - 1, Math.ceil(Math.max(ax, bx) + hw));
    const j0 = Math.max(0, Math.floor(Math.min(ay, by) - hw));
    const j1 = Math.min(GW - 1, Math.ceil(Math.max(ay, by) + hw));
    if (i0 > i1 || j0 > j1) continue;
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const px = i + 0.5 - ax;
        const py = j + 0.5 - ay;
        let t = l2 > 0 ? (px * dx + py * dy) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = px - t * dx;
        const qy = py - t * dy;
        if (qx * qx + qy * qy <= hw2) grid[j * GW + i] = val;
      }
  }
}

const TREE_RULES = [
  { code: S.FOREST, sp: 6.2, p: 0.93, r0: 2.3, r1: 4.6, mix: 'forest', clear: 1.2 },
  { code: S.PARK, sp: 12, p: 0.5, r0: 3, r1: 5.6, mix: 'park', clear: 2 },
  { code: S.CEMETERY, sp: 9.5, p: 0.6, r0: 2.6, r1: 4.6, mix: 'pine', clear: 1.5 },
  { code: S.YARD, sp: 9, p: 0.4, r0: 1.8, r1: 4.2, mix: 'yard', clear: 2.2 },
  { code: S.SCRUB, sp: 4.2, p: 0.8, r0: 1.1, r1: 2.3, mix: 'bush', clear: 1 },
  { code: S.WETLAND, sp: 9, p: 0.35, r0: 1.4, r1: 2.6, mix: 'pine', clear: 1 },
  { code: S.GRASS, sp: 15, p: 0.13, r0: 2.4, r1: 4.6, mix: 'park', clear: 2.5 },
  { code: S.NONE, sp: 11, p: 0.22, r0: 2, r1: 4.4, mix: 'yard', clear: 2.5 },
  { code: S.ROCK, sp: 11, p: 0.2, r0: 1.6, r1: 3, mix: 'pine', clear: 1 },
  { code: S.FIELD, sp: 30, p: 0.06, r0: 2.5, r1: 4.5, mix: 'park', clear: 2 },
  { code: S.COMMERCIAL, sp: 18, p: 0.12, r0: 2.2, r1: 4, mix: 'park', clear: 3 },
  { code: S.INDUSTRIAL, sp: 20, p: 0.1, r0: 2.2, r1: 4, mix: 'yard', clear: 3 },
];
// tree types: 0 broadleaf, 1 birch, 2 spruce, 3 pine, 4 bush
function pickType(mix, x, y, h) {
  if (mix === 'forest') {
    const n = G.valueNoise(x / 95, y / 95, 7) * 0.7 + G.valueNoise(x / 31, y / 31, 8) * 0.3;
    if (n < 0.42) return h < 0.7 ? 2 : h < 0.85 ? 3 : 1;
    if (n < 0.6) return h < 0.68 ? 3 : h < 0.84 ? 2 : 1;
    return h < 0.5 ? 1 : h < 0.72 ? 2 : h < 0.88 ? 3 : 0;
  }
  if (mix === 'park') return h < 0.55 ? 0 : h < 0.85 ? 1 : h < 0.95 ? 3 : 2;
  if (mix === 'yard') return h < 0.3 ? 1 : h < 0.55 ? 0 : h < 0.75 ? 3 : h < 0.9 ? 2 : 4;
  if (mix === 'pine') return h < 0.7 ? 3 : h < 0.85 ? 1 : 2;
  return h < 0.85 ? 4 : 1;
}
const BLOCK = new Uint8Array(32);
for (const c of [S.BUILDING, S.ROAD, S.RAIL, S.WATER, S.PATH_PAVED, S.PATH_SOFT, S.PAVED, S.SPORT, S.DECK]) BLOCK[c] = 1;
const RING8 = [];
for (let i = 0; i < 8; i++) RING8.push(Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4));

const PATH_RANK = (r) => (CAR_CLASSES.has(r.k) || r.k === 'construction' ? 2 : 1);
const surfRLE = new Array(NX * NY);
let treeTotal = 0;
const grid = new Uint8Array(GW * GW);
for (let ty = 0; ty < NY; ty++) {
  for (let tx = 0; tx < NX; tx++) {
    const ix = ty * NX + tx;
    const T = hi[ix];
    const wx = MIN_X + tx * TILE;
    const wy = MIN_Y + ty * TILE;
    const ox = wx - GM;
    const oy = wy - GM;
    grid.fill(0);
    for (const { a, p } of T.areas) {
      const code = AREA_CODE[a.k];
      if (code !== undefined) fillPoly(grid, p, ox, oy, code);
    }
    for (const l of T.lines) {
      if (l.k === 'stream' || l.k === 'ditch') {
        if (l.w >= 1.5) strokeLine(grid, l.g, l.w / 2, ox, oy, S.WATER);
      } else if (l.k === 'pier') strokeLine(grid, l.g, l.w / 2, ox, oy, S.DECK);
      else if (l.k === 'track') strokeLine(grid, l.g, l.w / 2, ox, oy, S.SPORT);
      else if (l.k === 'platform') strokeLine(grid, l.g, l.w / 2, ox, oy, S.PAVED);
    }
    for (const r of T.rails) if (!r.tn) strokeLine(grid, r.g, r.k === 'rail' ? 1.6 : 1.3, ox, oy, S.RAIL);
    for (let pass = 1; pass <= 2; pass++)
      for (const r of T.roads) {
        if (r.tn || PATH_RANK(r) !== pass) continue;
        const code = pass === 2 ? S.ROAD : r.sf === 'd' || r.sf === 'g' ? S.PATH_SOFT : r.sf === 'w' ? S.DECK : S.PATH_PAVED;
        strokeLine(grid, r.g, Math.max(0.75, r.w / 2), ox, oy, code);
      }
    for (const b of T.bld) {
      if (b.part || b.k === 'canopy' || b.k === 'bridge' || b.mh > 2.5) continue;
      fillPoly(grid, b.rings, ox, oy, S.BUILDING);
    }
    // --- trees
    const trees = T.trees;
    const at = (x, y) => {
      const i = Math.floor(x - ox);
      const j = Math.floor(y - oy);
      if (i < 0 || j < 0 || i >= GW || j >= GW) return 255;
      return grid[j * GW + i];
    };
    for (let ri = 0; ri < TREE_RULES.length; ri++) {
      const R = TREE_RULES[ri];
      const sp = R.sp;
      const c0x = Math.floor(wx / sp) - 1;
      const c1x = Math.floor((wx + TILE) / sp) + 1;
      const c0y = Math.floor(wy / sp) - 1;
      const c1y = Math.floor((wy + TILE) / sp) + 1;
      for (let cj = c0y; cj <= c1y; cj++)
        for (let ci = c0x; ci <= c1x; ci++) {
          const x = (ci + 0.5 + (G.hash2(ci, cj, 11 + ri) - 0.5) * 0.86) * sp;
          const y = (cj + 0.5 + (G.hash2(ci, cj, 31 + ri) - 0.5) * 0.86) * sp;
          if (x < wx || x >= wx + TILE || y < wy || y >= wy + TILE) continue;
          if (at(x, y) !== R.code) continue;
          if (G.hash2(ci, cj, 51 + ri) > R.p) continue;
          let ok = true;
          for (let q = 0; q < 16; q += 2) {
            const c = at(x + RING8[q] * R.clear, y + RING8[q + 1] * R.clear);
            if (c !== 255 && BLOCK[c]) {
              ok = false;
              break;
            }
          }
          if (!ok) continue;
          const h = G.hash2(ci, cj, 71 + ri);
          const type = pickType(R.mix, x, y, G.hash2(ci, cj, 91 + ri));
          let r = R.r0 + h * (R.r1 - R.r0);
          if (type === 2) r *= 0.78;
          else if (type === 3) r *= 0.9;
          else if (type === 4) r = Math.min(r, 2.2);
          trees.push(x, y, Math.round(r * 10) / 10, type);
        }
    }
    treeTotal += trees.length / 4;
    // --- surface export at 2 m, run-length encoded
    const rle = [];
    let cur = -1;
    let run = 0;
    for (let j = 0; j < TILE; j += 2)
      for (let i = 0; i < TILE; i += 2) {
        // prefer the "harder" of the 4 cells so thin roads and walls survive downsampling
        const b = (j + GM) * GW + i + GM;
        let v = grid[b];
        const v2 = grid[b + 1];
        const v3 = grid[b + GW];
        const v4 = grid[b + GW + 1];
        if (v2 > v && v2 >= S.WATER) v = v2;
        if (v3 > v && v3 >= S.WATER) v = v3;
        if (v4 > v && v4 >= S.WATER) v = v4;
        if (v === cur) run++;
        else {
          if (run) rle.push(cur, run);
          cur = v;
          run = 1;
        }
      }
    rle.push(cur, run);
    surfRLE[ix] = rle;
  }
}
log('generated trees:', treeTotal);

// OSM mapped trees + tree rows
function placeTree(x, y, r, type) {
  if (x < MIN_X || x >= MAX_X || y < MIN_Y || y >= MAX_Y) return;
  hi[tyOf(y) * NX + txOf(x)].trees.push(x, y, Math.round(r * 10) / 10, type);
}
osmTrees.forEach((t, i) => {
  const h = G.hash2(i, 5, 3);
  if (t.bush) return placeTree(t.x, t.y, 1 + h, 4);
  let type = h < 0.6 ? 0 : 1;
  if (t.lt === 'needleleaved' || /pinus|picea|abies|larix|mänty|kuusi/.test(t.genus)) type = /picea|abies|kuusi/.test(t.genus) ? 2 : 3;
  else if (/betula|koivu/.test(t.genus)) type = 1;
  const r = t.cr > 1 && t.cr < 25 ? t.cr / 2 : 2.8 + G.hash2(i, 9, 4) * 1.8;
  placeTree(t.x, t.y, r, type);
});
treeRows.forEach((g, ri) => {
  let carry = 3;
  for (let i = 2; i < g.length; i += 2) {
    const dx = g[i] - g[i - 2];
    const dy = g[i + 1] - g[i - 1];
    const len = Math.hypot(dx, dy);
    let d = carry;
    while (d < len) {
      placeTree(g[i - 2] + (dx * d) / len, g[i - 1] + (dy * d) / len, 3 + G.hash2(ri, i + Math.floor(d), 6) * 1.2, G.hash2(ri, 1, 2) < 0.75 ? 0 : 1);
      d += 7.5;
    }
    carry = d - len;
  }
});
// guests: trees whose crown or shadow reaches into a neighbouring tile
for (let ty = 0; ty < NY; ty++)
  for (let tx = 0; tx < NX; tx++) {
    const tr = hi[ty * NX + tx].trees;
    const wx = MIN_X + tx * TILE;
    const wy = MIN_Y + ty * TILE;
    for (let i = 0; i < tr.length; i += 4) {
      const x = tr[i];
      const y = tr[i + 1];
      const pad = tr[i + 2] * 2.2 + 2;
      const l = x - wx < pad;
      const r = wx + TILE - x < pad;
      const u = y - wy < pad;
      const d = wy + TILE - y < pad;
      if (!(l || r || u || d)) continue;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          if ((dx < 0 && !l) || (dx > 0 && !r) || (dy < 0 && !u) || (dy > 0 && !d)) continue;
          const nx = tx + dx;
          const ny = ty + dy;
          if (nx < 0 || ny < 0 || nx >= NX || ny >= NY) continue;
          hi[ny * NX + nx].treesG.push(x, y, tr[i + 2], tr[i + 3]);
        }
    }
  }

// ------------------------------------------------------------------ E. write
fs.rmSync(C.MAP_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(C.MAP_DIR, 'hi'), { recursive: true });
fs.mkdirSync(path.join(C.MAP_DIR, 'lo'), { recursive: true });

const enc = (g, ox, oy) => {
  const o = new Array(g.length);
  for (let i = 0; i < g.length; i += 2) {
    o[i] = Math.round((g[i] - ox) * 10);
    o[i + 1] = Math.round((g[i + 1] - oy) * 10);
  }
  return o;
};
const strip = (o) => {
  for (const k in o) if (o[k] === undefined) delete o[k];
  return o;
};
const outArea = ({ a, p }, ox, oy, full) => strip({ k: a.k, p: p.map((r) => enc(r, ox, oy)), id: full ? a.id : undefined, n: full ? a.n : undefined, sub: a.sub, sp: a.sp, sf: a.sf, ov: full ? a.ov : undefined });
const outRoad = (r, ox, oy, full) =>
  strip({ id: full ? r.id : undefined, k: r.k, w: r.w, p: enc(r.g, ox, oy), n: r.n, ref: r.ref, ln: r.ln, ow: r.ow, rb: r.rb, br: r.br, tn: r.tn, ly: r.ly, sf: r.sf, ms: full ? r.ms : undefined, sv: full ? r.sv : undefined, lit: full ? r.lit : undefined, fw: r.fw, ac: full ? r.ac : undefined, cn: r.cn, sw: full ? r.sw : undefined, ov: full ? r.ov : undefined, fe: full ? r.fe : undefined, ax: r.ax, of: r.ax ? r.of : undefined, pk: full ? r.pk : undefined });
const outRail = (r, ox, oy) => strip({ id: r.id, k: r.k, p: enc(r.g, ox, oy), br: r.br, tn: r.tn, ly: r.ly, sv: r.sv, ow: r.ow, ov: r.ov });
const outLine = (l, ox, oy) => strip({ k: l.k, w: l.w, p: enc(l.g, ox, oy), sf: l.sf });
const outBld = (b, ox, oy, ix, full) =>
  strip({
    id: b.id, k: b.k, h: b.h, mh: b.mh || undefined, lv: full ? b.lv : undefined,
    p: full ? b.rings.map((r) => enc(r, ox, oy)) : b.rings.map((r, i) => (i === 0 || Math.abs(G.ringArea(r)) > 60 ? enc(G.simplify(r, 0.7, true), ox, oy) : null)).filter(Boolean),
    rs: b.rs, rh: full ? b.rh : undefined, ro: full ? b.ro : undefined, rd: full ? b.rd : undefined, c: b.c, rc: b.rc, m: full ? b.m : undefined, rm: full ? b.rm : undefined,
    n: b.n, pn: full ? b.pn : undefined, o: full ? b.o : undefined, yr: full ? b.yr : undefined, part: full ? b.part : undefined, of: full ? b.of : undefined, hp: full ? b.hp : undefined,
    g: b.home !== ix && ix >= 0 ? 1 : undefined,
  });
const encTrees = (tr, ox, oy) => {
  const o = new Array(tr.length);
  for (let i = 0; i < tr.length; i += 4) {
    o[i] = Math.round((tr[i] - ox) * 10);
    o[i + 1] = Math.round((tr[i + 1] - oy) * 10);
    o[i + 2] = Math.round(tr[i + 2] * 10);
    o[i + 3] = tr[i + 3];
  }
  return o;
};
const ROAD_ORDER = (r) => (r.ly || 0) * 100 + (RANK[r.k] || (r.k === 'pedestrian' ? 1.5 : r.k === 'cycleway' ? 1 : 0.5));

let hiBytes = 0;
const tileStats = [];
for (let ty = 0; ty < NY; ty++)
  for (let tx = 0; tx < NX; tx++) {
    const ix = ty * NX + tx;
    const T = hi[ix];
    const ox = MIN_X + tx * TILE;
    const oy = MIN_Y + ty * TILE;
    T.roads.sort((a, b) => ROAD_ORDER(a) - ROAD_ORDER(b) || a.id - b.id);
    T.bld.sort((a, b) => a.id - b.id);
    const json = JSON.stringify({
      v: 1, tx, ty,
      areas: T.areas.map((x) => outArea(x, ox, oy, true)),
      lines: T.lines.map((l) => outLine(l, ox, oy)),
      roads: T.roads.map((r) => outRoad(r, ox, oy, true)),
      rails: T.rails.map((r) => outRail(r, ox, oy)),
      bld: T.bld.map((b) => outBld(b, ox, oy, ix, true)),
      trees: encTrees(T.trees, ox, oy),
      treesG: encTrees(T.treesG, ox, oy),
      pts: T.pts.map((p) => strip({ ...p, x: Math.round((p.x - ox) * 10), y: Math.round((p.y - oy) * 10) })),
      pois: T.pois.map((p) => ({ k: p.k, n: p.n, x: Math.round((p.x - ox) * 10), y: Math.round((p.y - oy) * 10) })),
      surf: surfRLE[ix],
    });
    fs.writeFileSync(path.join(C.MAP_DIR, 'hi', `${tx}_${ty}.json`), json);
    hiBytes += json.length;
    tileStats.push(json.length);
  }
let loBytes = 0;
for (let ly = 0; ly < LNY; ly++)
  for (let lx = 0; lx < LNX; lx++) {
    const T = lo[ly * LNX + lx];
    const ox = MIN_X + lx * LOT;
    const oy = MIN_Y + ly * LOT;
    const cx = ox + LOT / 2;
    const cy = oy + LOT / 2;
    T.roads.sort((a, b) => ROAD_ORDER(a) - ROAD_ORDER(b) || a.id - b.id);
    const json = JSON.stringify({
      v: 1, tx: lx, ty: ly,
      areas: T.areas.map((x) => outArea(x, ox, oy, false)),
      lines: T.lines.map((l) => outLine(l, ox, oy)),
      roads: T.roads.map((r) => outRoad(r, ox, oy, false)),
      rails: T.rails.map((r) => outRail(r, ox, oy)),
      bld: T.bld.map((b) => {
        const o = outBld(b, ox, oy, -1, false);
        const bx = (b.bb[0] + b.bb[2]) / 2;
        const by = (b.bb[1] + b.bb[3]) / 2;
        if (bx < ox || bx >= ox + LOT || by < oy || by >= oy + LOT) o.g = 1;
        delete o.n;
        return o;
      }),
    });
    fs.writeFileSync(path.join(C.MAP_DIR, 'lo', `${lx}_${ly}.json`), json);
    loBytes += json.length;
  }

// landmarks: dedupe by name, keep the most specific
const lmSeen = new Map();
for (const l of landmarks) {
  if (!inMap(l.x, l.y)) continue;
  const prev = lmSeen.get(l.n);
  if (!prev || (prev.k === 'notable' && l.k !== 'notable')) lmSeen.set(l.n, l);
}
const r1 = (v) => Math.round(v * 10) / 10;
const lmOut = [...lmSeen.values()].map((l) => strip({ k: l.k, n: l.n, en: l.en, x: r1(l.x), y: r1(l.y), h: l.h, wd: l.wd })).sort((a, b) => a.n.localeCompare(b.n, 'fi'));
fs.writeFileSync(path.join(C.MAP_DIR, 'landmarks.json'), JSON.stringify(lmOut));
const plOut = places.filter((p) => inMap(p.x, p.y)).map((p) => strip({ ...p, x: r1(p.x), y: r1(p.y) }));
fs.writeFileSync(path.join(C.MAP_DIR, 'places.json'), JSON.stringify(plOut));

// road network graph for navigation and traffic AI: nodes at junctions and dead ends, edges between them
let graphStats = '';
{
  const car = roads.filter((r) => CAR_CLASSES.has(r.k) && r.bb[2] >= MIN_X && r.bb[0] <= MAX_X && r.bb[3] >= MIN_Y && r.bb[1] <= MAX_Y);
  const use = new Map();
  for (const r of car) {
    const g = r.g;
    const n = g.length / 2;
    for (let i = 0; i < n; i++) {
      const key = vkey(g[i * 2], g[i * 2 + 1]);
      use.set(key, (use.get(key) || 0) + (i === 0 || i === n - 1 ? 2 : 1));
    }
  }
  const nodeIx = new Map();
  const gnodes = [];
  const nodeOf = (x, y) => {
    const key = vkey(x, y);
    let i = nodeIx.get(key);
    if (i === undefined) {
      i = gnodes.length / 2;
      nodeIx.set(key, i);
      gnodes.push(r1(x), r1(y));
    }
    return i;
  };
  const gedges = [];
  for (const r of car) {
    const g = r.g;
    const n = g.length / 2;
    let start = 0;
    let len = 0;
    for (let i = 1; i < n; i++) {
      len += Math.hypot(g[i * 2] - g[i * 2 - 2], g[i * 2 + 1] - g[i * 2 - 1]);
      if (i !== n - 1 && use.get(vkey(g[i * 2], g[i * 2 + 1])) < 2) continue;
      const mid = [];
      for (let j = start + 1; j < i; j++) mid.push(r1(g[j * 2]), r1(g[j * 2 + 1]));
      gedges.push(strip({ a: nodeOf(g[start * 2], g[start * 2 + 1]), b: nodeOf(g[i * 2], g[i * 2 + 1]), k: r.k, len: r1(len), w: r.w, n: r.n, ow: r.ow, ms: r.ms, ln: r.ln, br: r.br, ov: r.ov, tn: r.tn, rb: r.rb, sv: r.sv, ac: r.ac, p: mid.length ? mid : undefined }));
      start = i;
      len = 0;
    }
  }
  // junctions controlled by traffic lights: the nearest real junction to every mapped signal
  const deg = new Uint8Array(gnodes.length / 2);
  for (const e of gedges) {
    if (deg[e.a] < 250) deg[e.a]++;
    if (deg[e.b] < 250) deg[e.b]++;
  }
  const jgrid = new Map();
  for (let i = 0; i < deg.length; i++) {
    if (deg[i] < 3) continue;
    const key = Math.floor(gnodes[i * 2] / 64) * 100000 + Math.floor(gnodes[i * 2 + 1] / 64);
    const l = jgrid.get(key);
    if (l) l.push(i);
    else jgrid.set(key, [i]);
  }
  const signalSet = new Set();
  for (const p of pts) {
    if (p.k !== 'signal') continue;
    let best = -1;
    let bd = 32 * 32;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const l = jgrid.get((Math.floor(p.x / 64) + dx) * 100000 + Math.floor(p.y / 64) + dy);
        if (!l) continue;
        for (const i of l) {
          const d = (gnodes[i * 2] - p.x) ** 2 + (gnodes[i * 2 + 1] - p.y) ** 2;
          if (d < bd) {
            bd = d;
            best = i;
          }
        }
      }
    if (best >= 0) signalSet.add(best);
  }
  fs.writeFileSync(path.join(C.MAP_DIR, 'roadgraph.json'), JSON.stringify({ v: 2, units: 'metres', nodes: gnodes, edges: gedges, signals: [...signalSet] }));
  graphStats = `${gnodes.length / 2} nodes, ${gedges.length} edges, ${signalSet.size} signal junctions`;
}

const state = fs.existsSync(path.join(C.RAW_DIR, 'pirkanmaa.state.txt')) ? fs.readFileSync(path.join(C.RAW_DIR, 'pirkanmaa.state.txt'), 'utf8') : '';
const ts = /timestamp=([^\r\n]+)/.exec(state);
const b = C.lonLatBounds(0);
const meta = {
  name: 'Tampere 2D map',
  version: 1,
  attribution: 'Map data © OpenStreetMap contributors (ODbL 1.0) — https://www.openstreetmap.org/copyright',
  dataTimestamp: ts ? ts[1].replace(/\\/g, '') : null,
  built: new Date().toISOString(),
  units: 'metres; x grows east, y grows south; origin (0,0) = Keskustori',
  projection: { type: 'transverse-mercator', ellipsoid: 'GRS80', lat0: C.ORIGIN_LAT, lon0: C.ORIGIN_LON, k0: 1 },
  bounds: { minX: MIN_X, minY: MIN_Y, maxX: MAX_X, maxY: MAX_Y },
  lonLatBounds: b,
  hi: { tileSize: TILE, nx: NX, ny: NY, dir: 'hi', coordScale: 0.1 },
  lo: { tileSize: LOT, nx: LNX, ny: LNY, dir: 'lo', coordScale: 0.1 },
  surface: { cell: 2, size: TILE / 2, codes: Object.fromEntries(Object.entries(S).map(([k, v]) => [v, k.toLowerCase()])) },
  treeTypes: ['broadleaf', 'birch', 'spruce', 'pine', 'bush'],
  counts: { buildings: blds.length, buildingParts: parts.length, roads: roads.length, rails: rails.length, areas: areas.length, trees: treeTotal + osmTrees.length, points: pts.length, pois: pois.length },
};
fs.writeFileSync(path.join(C.MAP_DIR, 'meta.json'), JSON.stringify(meta, null, 1));
tileStats.sort((a, b) => a - b);
log('hi tiles MB', (hiBytes / 1e6).toFixed(1), 'median KB', (tileStats[tileStats.length >> 1] / 1e3).toFixed(0), 'max KB', (tileStats[tileStats.length - 1] / 1e3).toFixed(0));
log('lo tiles MB', (loBytes / 1e6).toFixed(1));
log('landmarks', lmOut.length, 'places', plOut.length, '| road graph:', graphStats);
log('done');
