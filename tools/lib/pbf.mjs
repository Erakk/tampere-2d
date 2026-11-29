// Minimal dependency-free reader for OpenStreetMap .osm.pbf files.
// Supports zlib-compressed and raw blobs, DenseNodes, Ways and Relations.
import fs from 'node:fs';
import zlib from 'node:zlib';

class Reader {
  constructor(buf, pos = 0, end = buf.length) {
    this.b = buf;
    this.p = pos;
    this.e = end;
  }
  // Unsigned varint. Exact up to 2^53, which covers every OSM id.
  varint() {
    const b = this.b;
    let p = this.p;
    let c = b[p++];
    if (c < 128) {
      this.p = p;
      return c;
    }
    let x = c & 0x7f;
    let m = 128;
    do {
      c = b[p++];
      x += (c & 0x7f) * m;
      m *= 128;
    } while (c & 0x80);
    this.p = p;
    return x;
  }
  svarint() {
    const n = this.varint();
    return n % 2 ? -(n + 1) / 2 : n / 2;
  }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.p += 8;
    else if (wire === 2) {
      const l = this.varint();
      this.p += l;
    } else if (wire === 5) this.p += 4;
    else throw new Error('Unsupported protobuf wire type ' + wire);
  }
}

function packedVarints(buf, start, end, signed) {
  const r = new Reader(buf, start, end);
  const out = [];
  if (signed) while (r.p < end) out.push(r.svarint());
  else while (r.p < end) out.push(r.varint());
  return out;
}

class StringTable {
  constructor(buf) {
    this.buf = buf;
    this.ranges = [];
    this.cache = [];
  }
  get(i) {
    let s = this.cache[i];
    if (s === undefined) {
      const o = i * 2;
      s = this.buf.toString('utf8', this.ranges[o], this.ranges[o + 1]);
      this.cache[i] = s;
    }
    return s;
  }
}

function parseStringTable(buf, start, end) {
  const st = new StringTable(buf);
  const r = new Reader(buf, start, end);
  while (r.p < end) {
    const tag = r.varint();
    if (tag >>> 3 === 1 && (tag & 7) === 2) {
      const l = r.varint();
      st.ranges.push(r.p, r.p + l);
      r.p += l;
    } else r.skip(tag & 7);
  }
  return st;
}

function parseDense(buf, start, end, st, gran, latOff, lonOff, h) {
  const r = new Reader(buf, start, end);
  let ids = null;
  let lats = null;
  let lons = null;
  let kv = null;
  while (r.p < end) {
    const tag = r.varint();
    const f = tag >>> 3;
    const w = tag & 7;
    if (w === 2) {
      const l = r.varint();
      const s = r.p;
      r.p += l;
      if (f === 1) ids = packedVarints(buf, s, s + l, true);
      else if (f === 8) lats = packedVarints(buf, s, s + l, true);
      else if (f === 9) lons = packedVarints(buf, s, s + l, true);
      else if (f === 10) kv = packedVarints(buf, s, s + l, false);
    } else r.skip(w);
  }
  if (!ids) return;
  let id = 0;
  let lat = 0;
  let lon = 0;
  let k = 0;
  const hasKv = kv && kv.length > 0;
  for (let i = 0; i < ids.length; i++) {
    id += ids[i];
    lat += lats[i];
    lon += lons[i];
    let tags = null;
    if (hasKv) {
      while (kv[k] !== 0 && k < kv.length) {
        if (!tags) tags = {};
        tags[st.get(kv[k])] = st.get(kv[k + 1]);
        k += 2;
      }
      k++;
    }
    h.node(id, 1e-9 * (lonOff + gran * lon), 1e-9 * (latOff + gran * lat), tags);
  }
}

function readTags(st, keys, vals) {
  if (!keys || keys.length === 0) return null;
  const tags = {};
  for (let i = 0; i < keys.length; i++) tags[st.get(keys[i])] = st.get(vals[i]);
  return tags;
}

function parseWay(buf, start, end, st, h) {
  const r = new Reader(buf, start, end);
  let id = 0;
  let keys = null;
  let vals = null;
  let refs = null;
  while (r.p < end) {
    const tag = r.varint();
    const f = tag >>> 3;
    const w = tag & 7;
    if (f === 1 && w === 0) id = r.varint();
    else if (w === 2) {
      const l = r.varint();
      const s = r.p;
      r.p += l;
      if (f === 2) keys = packedVarints(buf, s, s + l, false);
      else if (f === 3) vals = packedVarints(buf, s, s + l, false);
      else if (f === 8) refs = packedVarints(buf, s, s + l, true);
    } else r.skip(w);
  }
  if (refs) {
    let acc = 0;
    for (let i = 0; i < refs.length; i++) {
      acc += refs[i];
      refs[i] = acc;
    }
  } else refs = [];
  h.way(id, readTags(st, keys, vals), refs);
}

function parseRelation(buf, start, end, st, h) {
  const r = new Reader(buf, start, end);
  let id = 0;
  let keys = null;
  let vals = null;
  let roles = null;
  let memids = null;
  let types = null;
  while (r.p < end) {
    const tag = r.varint();
    const f = tag >>> 3;
    const w = tag & 7;
    if (f === 1 && w === 0) id = r.varint();
    else if (w === 2) {
      const l = r.varint();
      const s = r.p;
      r.p += l;
      if (f === 2) keys = packedVarints(buf, s, s + l, false);
      else if (f === 3) vals = packedVarints(buf, s, s + l, false);
      else if (f === 8) roles = packedVarints(buf, s, s + l, false);
      else if (f === 9) memids = packedVarints(buf, s, s + l, true);
      else if (f === 10) types = packedVarints(buf, s, s + l, false);
    } else r.skip(w);
  }
  const members = [];
  if (memids) {
    let acc = 0;
    for (let i = 0; i < memids.length; i++) {
      acc += memids[i];
      members.push({ type: types[i], ref: acc, role: st.get(roles[i]) });
    }
  }
  h.relation(id, readTags(st, keys, vals), members);
}

function parseGroup(buf, start, end, st, gran, latOff, lonOff, h) {
  const r = new Reader(buf, start, end);
  while (r.p < end) {
    const tag = r.varint();
    const f = tag >>> 3;
    const w = tag & 7;
    if (w !== 2) {
      r.skip(w);
      continue;
    }
    const l = r.varint();
    const s = r.p;
    r.p += l;
    if (f === 2) {
      if (h.node) parseDense(buf, s, s + l, st, gran, latOff, lonOff, h);
    } else if (f === 3) {
      if (h.way) parseWay(buf, s, s + l, st, h);
    } else if (f === 4) {
      if (h.relation) parseRelation(buf, s, s + l, st, h);
    } else if (f === 1) {
      throw new Error('Non-dense nodes are not supported by this reader');
    }
  }
}

function parsePrimitiveBlock(d, h) {
  const r = new Reader(d);
  let st = null;
  const groups = [];
  let gran = 100;
  let latOff = 0;
  let lonOff = 0;
  while (r.p < r.e) {
    const tag = r.varint();
    const f = tag >>> 3;
    const w = tag & 7;
    if (w === 2) {
      const l = r.varint();
      const s = r.p;
      r.p += l;
      if (f === 1) st = parseStringTable(d, s, s + l);
      else if (f === 2) groups.push(s, s + l);
    } else if (w === 0) {
      const v = r.varint();
      if (f === 17) gran = v;
      else if (f === 19) latOff = v;
      else if (f === 20) lonOff = v;
    } else r.skip(w);
  }
  for (let i = 0; i < groups.length; i += 2) {
    parseGroup(d, groups[i], groups[i + 1], st, gran, latOff, lonOff, h);
  }
}

// handlers: { node(id, lon, lat, tags|null), way(id, tags|null, refs[]), relation(id, tags|null, members[]) }
// Any handler may be omitted to skip that element type.
export function readPbf(path, handlers) {
  const buf = fs.readFileSync(path);
  let pos = 0;
  let blocks = 0;
  while (pos < buf.length) {
    const hlen = buf.readUInt32BE(pos);
    pos += 4;
    let r = new Reader(buf, pos, pos + hlen);
    let type = '';
    let datasize = 0;
    while (r.p < r.e) {
      const tag = r.varint();
      const f = tag >>> 3;
      const w = tag & 7;
      if (f === 1 && w === 2) {
        const l = r.varint();
        type = buf.toString('utf8', r.p, r.p + l);
        r.p += l;
      } else if (f === 3 && w === 0) datasize = r.varint();
      else r.skip(w);
    }
    pos += hlen;
    const blobStart = pos;
    const blobEnd = pos + datasize;
    pos = blobEnd;
    if (type !== 'OSMData') continue;
    r = new Reader(buf, blobStart, blobEnd);
    let raw = null;
    let zdata = null;
    while (r.p < r.e) {
      const tag = r.varint();
      const f = tag >>> 3;
      const w = tag & 7;
      if (w === 2) {
        const l = r.varint();
        const s = r.p;
        r.p += l;
        if (f === 1) raw = buf.subarray(s, s + l);
        else if (f === 3) zdata = buf.subarray(s, s + l);
        else if (f >= 4) throw new Error('Unsupported blob compression (field ' + f + ')');
      } else r.skip(w);
    }
    const data = raw || zlib.inflateSync(zdata);
    parsePrimitiveBlock(data, handlers);
    blocks++;
  }
  return blocks;
}
