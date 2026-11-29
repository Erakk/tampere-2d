// Step 1: cut the Tampere area out of the regional .osm.pbf and resolve all geometry.
// Output: data/raw/tampere-extract.ndjson (one feature per line, lon/lat coordinates).
import fs from 'node:fs';
import { readPbf } from './lib/pbf.mjs';
import { PBF_FILE, EXTRACT_FILE, EXTRACT_MARGIN, lonLatBounds } from './config.mjs';

const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const bb = lonLatBounds(EXTRACT_MARGIN);
log('bbox', bb);

// ---- pass 1: all node coordinates, ways and relations touching the bbox
let cap = 1 << 23;
let nIds = new Float64Array(cap);
let nLon = new Int32Array(cap);
let nLat = new Int32Array(cap);
let nCount = 0;
let sorted = true;
let lastId = -Infinity;

const pois = [];
const SKIP_NODE_KEYS = new Set(['source', 'created_by', 'note', 'fixme', 'FIXME', 'source:date']);

function inBox(lon, lat) {
  return lon >= bb.w && lon <= bb.e && lat >= bb.s && lat <= bb.n;
}

function findNode(id) {
  let lo = 0;
  let hi = nCount - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = nIds[mid];
    if (v < id) lo = mid + 1;
    else if (v > id) hi = mid - 1;
    else return mid;
  }
  return -1;
}

const wayGeom = new Map(); // id -> [lon,lat,...] for every way that touches the bbox
const keptWays = []; // tagged ways
const keptRels = [];
const needWays = new Set();
let wayTotal = 0;
let relTotal = 0;

function resolve(refs) {
  const g = new Array(refs.length * 2);
  let k = 0;
  let any = false;
  for (let i = 0; i < refs.length; i++) {
    const ix = findNode(refs[i]);
    if (ix < 0) continue;
    const lon = nLon[ix] / 1e7;
    const lat = nLat[ix] / 1e7;
    if (!any && inBox(lon, lat)) any = true;
    g[k++] = lon;
    g[k++] = lat;
  }
  g.length = k;
  return { g, any };
}

readPbf(PBF_FILE, {
  node(id, lon, lat, tags) {
    if (nCount === cap) {
      cap *= 2;
      const a = new Float64Array(cap);
      a.set(nIds);
      nIds = a;
      const b = new Int32Array(cap);
      b.set(nLon);
      nLon = b;
      const c = new Int32Array(cap);
      c.set(nLat);
      nLat = c;
    }
    if (id < lastId) sorted = false;
    lastId = id;
    nIds[nCount] = id;
    nLon[nCount] = Math.round(lon * 1e7);
    nLat[nCount] = Math.round(lat * 1e7);
    nCount++;
    if (tags && inBox(lon, lat)) {
      let useful = false;
      for (const k in tags)
        if (!SKIP_NODE_KEYS.has(k)) {
          useful = true;
          break;
        }
      if (useful) pois.push({ t: 'n', id, tags, p: [+lon.toFixed(7), +lat.toFixed(7)] });
    }
  },
  way(id, tags, refs) {
    if (wayTotal === 0) {
      log('nodes read:', nCount, 'sorted:', sorted);
      if (!sorted) throw new Error('Node ids are not sorted; binary search lookup would fail');
    }
    wayTotal++;
    const { g, any } = resolve(refs);
    if (!any) return;
    wayGeom.set(id, g);
    if (tags) keptWays.push({ id, tags });
  },
  relation(id, tags, members) {
    relTotal++;
    if (!tags) return;
    const type = tags.type;
    if (type !== 'multipolygon') return;
    let touches = false;
    for (const m of members)
      if (m.type === 1 && wayGeom.has(m.ref)) {
        touches = true;
        break;
      }
    if (!touches) return;
    for (const m of members) if (m.type === 1 && !wayGeom.has(m.ref)) needWays.add(m.ref);
    keptRels.push({ id, tags, members: members.filter((m) => m.type === 1) });
  },
});
log('pass 1 done. ways total', wayTotal, 'in bbox', wayGeom.size, 'tagged', keptWays.length);
log('relations total', relTotal, 'kept', keptRels.length, 'extra member ways needed', needWays.size);

// ---- pass 2: member ways that lie fully outside the bbox (far lake shores etc.)
const extraGeom = new Map();
if (needWays.size) {
  readPbf(PBF_FILE, {
    way(id, tags, refs) {
      if (!needWays.has(id)) return;
      extraGeom.set(id, resolve(refs).g);
    },
  });
  log('pass 2 done. extra ways found', extraGeom.size, 'of', needWays.size);
}

// ---- write
const out = fs.createWriteStream(EXTRACT_FILE);
let lines = 0;
function write(obj) {
  out.write(JSON.stringify(obj) + '\n');
  lines++;
}
for (const n of pois) write(n);
for (const w of keptWays) write({ t: 'w', id: w.id, tags: w.tags, g: wayGeom.get(w.id) });
let incomplete = 0;
for (const r of keptRels) {
  const m = [];
  let missing = 0;
  for (const mem of r.members) {
    const g = wayGeom.get(mem.ref) || extraGeom.get(mem.ref);
    if (!g || g.length < 4) {
      missing++;
      continue;
    }
    m.push({ role: mem.role, g });
  }
  if (missing) incomplete++;
  write({ t: 'r', id: r.id, tags: r.tags, m, missing });
}
await new Promise((res) => out.end(res));
log('wrote', lines, 'features;', pois.length, 'nodes,', keptWays.length, 'ways,', keptRels.length, 'relations (', incomplete, 'with missing members )');
log('file size MB', (fs.statSync(EXTRACT_FILE).size / 1e6).toFixed(1));
