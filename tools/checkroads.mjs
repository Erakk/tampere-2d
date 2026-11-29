// Goes over every car road of the built map and checks that its roadway makes sense along its length.
//
//   node tools/checkroads.mjs [--list N] [--road "Name"] [--at x,y] [--json file]
//
// What it measures, at every joint where one piece of a road carries on into the next (no side street):
//   edges   walking 40 m up to the joint and 40 m on from it, how far the roadway reaches to the left and
//           to the right of the line -- the two pieces plus the pocket strips and wedges that belong to
//           them. An edge that moves more than 0.8 m sideways within one metre is a step.
//   lanes   whether the through lanes are the same on both sides, so that lane lines carry straight on;
//           the same is counted where a road carries straight on across a junction.
// Bridges and tunnels keep all their lanes in one roadway (their decks and tubes are built from it), so
// a step at one of their ends is counted apart.
//
// --road prints one road piece by piece: lanes, pockets and width in the order they are driven.
// --at prints the measurements of the joint nearest to a map position, metre by metre.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const LIST = +opt('--list', 12);
const ROAD = opt('--road', null);
const JSON_OUT = opt('--json', null);

const CAR = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'raceway', 'busway', 'road']);
const meta = JSON.parse(fs.readFileSync(path.join(root, 'map/meta.json'), 'utf8'));
const { tileSize, nx, ny, dir } = meta.hi;

// ---- every road once, in world metres
const roads = new Map();
const aux = new Map(); // id of a road -> the strips beside it
for (let ty = 0; ty < ny; ty++)
  for (let tx = 0; tx < nx; tx++) {
    const t = JSON.parse(fs.readFileSync(path.join(root, 'map', dir, `${tx}_${ty}.json`), 'utf8'));
    const ox = meta.bounds.minX + tx * tileSize;
    const oy = meta.bounds.minY + ty * tileSize;
    for (const r of t.roads) {
      if (!CAR.has(r.k) || r.fw === 'x' || roads.has(r.id)) continue;
      const g = [];
      for (let i = 0; i < r.p.length; i += 2) {
        const x = ox + r.p[i] / 10;
        const y = oy + r.p[i + 1] / 10;
        const n = g.length;
        if (n && Math.abs(g[n - 2] - x) < 0.01 && Math.abs(g[n - 1] - y) < 0.01) continue;
        g.push(x, y);
      }
      if (g.length < 4) continue;
      r.g = g;
      r.p = null;
      roads.set(r.id, r);
      if (r.ax) {
        const l = aux.get(r.of);
        if (l) l.push(r);
        else aux.set(r.of, [r]);
      }
    }
  }
const ways = [...roads.values()].filter((r) => !r.ax);
const lanesOf = (r) => r.ln || (r.ow ? 1 : 2);
const struct = (r) => !!(r.tn || r.br || r.ly > 0);
const lenOf = (g) => {
  let L = 0;
  for (let i = 2; i < g.length; i += 2) L += Math.hypot(g[i] - g[i - 2], g[i + 1] - g[i - 1]);
  return L;
};
for (const r of ways) r.len = lenOf(r.g);

// ---- joints
const vkey = (x, y) => Math.round(x * 10) + ':' + Math.round(y * 10);
const endKey = (r, e) => (e ? vkey(r.g[r.g.length - 2], r.g[r.g.length - 1]) : vkey(r.g[0], r.g[1]));
const ends = new Map();
const uses = new Map();
for (const r of ways) {
  for (let i = 0; i < r.g.length; i += 2) {
    const k = vkey(r.g[i], r.g[i + 1]);
    uses.set(k, (uses.get(k) || 0) + 1);
  }
  if (endKey(r, 0) === endKey(r, 1)) continue;
  for (const e of [0, 1]) {
    const k = endKey(r, e);
    const l = ends.get(k);
    if (l) l.push({ r, e });
    else ends.set(k, [{ r, e }]);
  }
}
const joints = [];
for (const [k, l] of ends) if (l.length === 2 && uses.get(k) === 2 && l[0].r !== l[1].r) joints.push(l);

// ---- how far the roadway reaches to each side
const REACH = 40;
const distTo = (g, x, y) => {
  let best = Infinity;
  for (let i = 2; i < g.length; i += 2) {
    const ax = g[i - 2];
    const ay = g[i - 1];
    const dx = g[i] - ax;
    const dy = g[i + 1] - ay;
    const l2 = dx * dx + dy * dy;
    let u = l2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const d = Math.hypot(x - ax - dx * u, y - ay - dy * u);
    if (d < best) best = d;
  }
  return best;
};
// the line of a way from its end e inwards, at most `max` metres, starting at the joint
const inward = (r, e, max) => {
  const g = r.g;
  const out = [];
  const n = g.length / 2;
  let acc = 0;
  for (let j = 0; j < n; j++) {
    const i = e ? n - 1 - j : j;
    const x = g[i * 2];
    const y = g[i * 2 + 1];
    if (j) {
      const px = out[out.length - 2];
      const py = out[out.length - 1];
      const seg = Math.hypot(x - px, y - py);
      if (acc + seg > max) {
        const u = (max - acc) / seg;
        out.push(px + (x - px) * u, py + (y - py) * u);
        break;
      }
      acc += seg;
    }
    out.push(x, y);
  }
  return out;
};
function profile(a, ea, b, eb) {
  const strips = [...(aux.get(a.id) || []), ...(aux.get(b.id) || [])];
  // the line through the joint: up a to the joint, then on along b
  const back = inward(a, ea, REACH);
  const fwd = inward(b, eb, REACH);
  const line = [];
  for (let i = back.length - 2; i >= 0; i -= 2) line.push(back[i], back[i + 1]);
  for (let i = 2; i < fwd.length; i += 2) line.push(fwd[i], fwd[i + 1]);
  const at = lenOf(back); // where the joint is along the line
  const nBack = back.length / 2 - 1; // that many legs of the line belong to a
  const cum = [0];
  for (let i = 2; i < line.length; i += 2) cum.push(cum[cum.length - 1] + Math.hypot(line[i] - line[i - 2], line[i + 1] - line[i - 1]));
  // Is a point on the roadway, as seen from `c` metres along the line? Only the stretch of the two
  // pieces near that place counts: a lane that loops back on itself is not its own roadside.
  const covered = (x, y, c) => {
    for (let i = 0; i < cum.length - 1; i++) {
      if (cum[i + 1] < c - 12 || cum[i] > c + 12) continue;
      const ax = line[i * 2];
      const ay = line[i * 2 + 1];
      const dx = line[i * 2 + 2] - ax;
      const dy = line[i * 2 + 3] - ay;
      const l2 = dx * dx + dy * dy;
      let u = l2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      if (Math.hypot(x - ax - dx * u, y - ay - dy * u) <= (i < nBack ? a.w : b.w) / 2 + 0.02) return true;
    }
    for (const s of strips) {
      if (x < s.bb[0] || x > s.bb[2] || y < s.bb[1] || y > s.bb[3]) continue;
      if (distTo(s.g, x, y) <= s.w / 2 + 0.02) return true;
    }
    return false;
  };
  // direction of the line at a distance along it
  const dirAt = (d) => {
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const l = cum[i] - cum[i - 1] || 1;
    return [(line[i * 2] - line[i * 2 - 2]) / l, (line[i * 2 + 1] - line[i * 2 - 1]) / l];
  };
  const out = [];
  let acc = 0;
  for (let i = 2; i < line.length; i += 2) {
    const ax = line[i - 2];
    const ay = line[i - 1];
    const seg = Math.hypot(line[i] - ax, line[i + 1] - ay);
    if (seg < 1e-6) continue;
    const ux = (line[i] - ax) / seg;
    const uy = (line[i + 1] - ay) / seg;
    for (let d = Math.ceil(acc) - acc; d < seg; d += 1) {
      // on a sharp bend a cross-section runs along the road's own next leg: nothing to measure there
      let bend = false;
      for (const o of [-12, -8, -4, -2, 2, 4, 8, 12]) {
        const q = dirAt(acc + d + o);
        if (ux * q[0] + uy * q[1] < 0.87) bend = true;
      }
      if (bend) continue;
      const x = ax + ux * d;
      const y = ay + uy * d;
      const ext = [0, 0];
      for (const side of [0, 1]) {
        const nx_ = side ? -uy : uy;
        const ny_ = side ? ux : -ux;
        let reach = 0;
        for (let o = 0.2; o <= 16; o += 0.2) {
          if (!covered(x + nx_ * o, y + ny_ * o, acc + d)) break;
          reach = o;
        }
        ext[side] = reach;
      }
      out.push({ s: acc + d - at, l: ext[0], r: ext[1], x, y });
    }
    acc += seg;
  }
  return out;
}
const bboxOf = (g, pad) => {
  const bb = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < g.length; i += 2) {
    if (g[i] < bb[0]) bb[0] = g[i];
    if (g[i] > bb[2]) bb[2] = g[i];
    if (g[i + 1] < bb[1]) bb[1] = g[i + 1];
    if (g[i + 1] > bb[3]) bb[3] = g[i + 1];
  }
  return [bb[0] - pad, bb[1] - pad, bb[2] + pad, bb[3] + pad];
};
for (const r of roads.values()) r.bb = bboxOf(r.g, r.w / 2 + 0.5);

// ---- one road, piece by piece
if (ROAD) {
  const mine = ways.filter((r) => r.n === ROAD);
  if (!mine.length) {
    console.log(`no car road called "${ROAD}"`);
    process.exit(1);
  }
  // chains: follow each piece on through its joints, starting from pieces nothing leads into
  const next = (r, e) => {
    const l = ends.get(endKey(r, e));
    if (!l) return null;
    const c = l.filter((x) => x.r !== r && x.r.n === ROAD && !!x.r.ow === !!r.ow);
    return c.length === 1 ? c[0] : null;
  };
  const seen = new Set();
  const describe = (r) => {
    const pk = r.pk ? ` + turn lanes ${r.pk[0] ? r.pk[0] + ' left' : ''}${r.pk[0] && r.pk[1] ? ', ' : ''}${r.pk[1] ? r.pk[1] + ' right' : ''}` : '';
    return `${lanesOf(r)} lane${lanesOf(r) > 1 ? 's' : ''}${pk}`.padEnd(34) + ` ${r.w.toFixed(1).padStart(5)} m wide  ${r.len.toFixed(0).padStart(5)} m long  ${r.k}${r.ow ? ' one-way' : ''}${struct(r) ? (r.tn ? ' tunnel' : ' bridge') : ''}`;
  };
  const starts = mine.filter((r) => !next(r, r.ow === -1 ? 1 : 0));
  let chain = 0;
  for (const s of starts.concat(mine)) {
    if (seen.has(s)) continue;
    console.log(`\n${ROAD}, stretch ${++chain} from (${s.g[0].toFixed(0)}, ${s.g[1].toFixed(0)})`);
    let cur = s;
    let e = s.ow === -1 ? 0 : 1;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      console.log('  ' + describe(cur));
      const nb = next(cur, e);
      if (!nb) break;
      cur = nb.r;
      e = 1 - nb.e;
    }
  }
  process.exit(0);
}

// ---- one joint, metre by metre
const AT = opt('--at', null);
if (AT) {
  const [qx, qy] = AT.split(',').map(Number);
  let best = null;
  let bd = Infinity;
  for (const j of joints) {
    const g = j[0].r.g;
    const i = j[0].e ? g.length - 2 : 0;
    const d = Math.hypot(g[i] - qx, g[i + 1] - qy);
    if (d < bd) {
      bd = d;
      best = j;
    }
  }
  const [A, B] = best;
  for (const x of [A, B]) console.log(`${x.r.k} ${x.r.n || ''} ${lanesOf(x.r)} lanes ${x.r.w} m wide, ${x.r.len.toFixed(0)} m long, id ${x.r.id}, end ${x.e}; strips beside it: ${(aux.get(x.r.id) || []).map((s) => s.w + ' m').join(', ') || 'none'}`);
  console.log('metres from the joint: roadway to the left / to the right');
  for (const s of profile(A.r, A.e, B.r, B.e)) console.log(`${s.s.toFixed(0).padStart(5)}  ${s.l.toFixed(1).padStart(5)} ${s.r.toFixed(1).padStart(5)}   (${s.x.toFixed(1)}, ${s.y.toFixed(1)})`);
  process.exit(0);
}

// ---- the scan
const STEP = 0.8;
const found = { step: [], atStructure: [], laneChange: 0, lanesSame: 0, shift: 0 };
const byName = new Map();
let samples = 0;
for (const [A, B] of joints) {
  const a = A.r;
  const b = B.r;
  const prof = profile(a, A.e, b, B.e);
  samples += prof.length;
  let worst = 0;
  let where = null;
  for (let i = 1; i < prof.length; i++) {
    if (prof[i].s - prof[i - 1].s > 1.5) continue;
    for (const side of ['l', 'r']) {
      const jump = Math.abs(prof[i][side] - prof[i - 1][side]);
      if (jump > worst) {
        worst = jump;
        where = prof[i];
      }
    }
  }
  const comparable = !!a.ow === !!b.ow;
  if (comparable && lanesOf(a) !== lanesOf(b)) found.laneChange++;
  else if (comparable && Math.abs(a.w - b.w) >= 0.05) found.shift++;
  else found.lanesSame++;
  if (comparable && lanesOf(a) !== lanesOf(b)) {
    const n = a.n || b.n;
    if (n) byName.set(n, (byName.get(n) || 0) + 1);
  }
  if (worst > STEP) {
    const rec = { jump: +worst.toFixed(1), x: +where.x.toFixed(0), y: +where.y.toFixed(0), n: a.n || b.n || a.k, a: `${a.k} ${lanesOf(a)} lanes ${a.w} m ${a.len.toFixed(0)} m long (${a.id})`, b: `${b.k} ${lanesOf(b)} lanes ${b.w} m ${b.len.toFixed(0)} m long (${b.id})` };
    (struct(a) || struct(b) ? found.atStructure : found.step).push(rec);
  }
}
// ---- the same road carrying straight on across a junction: do its through lanes stay?
const outDir = (r, e) => {
  const g = r.g;
  const n = g.length;
  const x = e ? g[n - 2] - g[n - 4] : g[0] - g[2];
  const y = e ? g[n - 1] - g[n - 3] : g[1] - g[3];
  const l = Math.hypot(x, y) || 1;
  return [x / l, y / l];
};
const carriesOn = (r, e) => {
  const l = ends.get(endKey(r, e));
  if (!l || !r.n) return null;
  const d = outDir(r, e);
  let best = 0.7;
  let pick = null;
  for (const c of l) {
    if (c.r === r || c.r.n !== r.n || !!c.r.ow !== !!r.ow) continue;
    const q = outDir(c.r, c.e);
    const cos = -(d[0] * q[0] + d[1] * q[1]);
    if (cos > best) {
      best = cos;
      pick = c;
    }
  }
  return pick;
};
let across = 0;
let acrossChange = 0;
for (const r of ways)
  for (const e of [0, 1]) {
    const k = endKey(r, e);
    if (endKey(r, 0) === endKey(r, 1) || (ends.get(k).length === 2 && uses.get(k) === 2)) continue;
    const c = carriesOn(r, e);
    if (!c || r.id > c.r.id) continue;
    const back = carriesOn(c.r, c.e);
    if (!back || back.r !== r) continue;
    across++;
    if (lanesOf(r) === lanesOf(c.r)) continue;
    acrossChange++;
    byName.set(r.n, (byName.get(r.n) || 0) + 1);
  }
const pockets = ways.filter((r) => r.pk);
let strips = 0;
for (const l of aux.values()) strips += l.length;
console.log(`checked ${ways.length} car roads: ${joints.length} joints where a road carries on into its next piece, ${samples} cross-sections measured`);
console.log(`  ${found.lanesSame} joints: same lanes and width on both sides`);
console.log(`  ${found.shift} joints: same lanes, width changes (another road class or a width tag)`);
console.log(`  ${found.laneChange} joints: the number of through lanes changes`);
console.log(`  ${across} junctions that a road carries straight on across: its through lanes change at ${acrossChange} of them`);
console.log(`  ${pockets.length} pieces have turn lanes beside them; ${strips} strips of roadway (pockets and wedges) in all`);
const show = (title, list) => {
  console.log(`\n${list.length} ${title}`);
  list.sort((p, q) => q.jump - p.jump);
  for (const f of list.slice(0, LIST)) console.log(`  ${String(f.jump).padStart(4)} m at (${f.x}, ${f.y}) ${f.n}: ${f.a} | ${f.b}`);
  if (list.length > LIST) console.log(`  ... and ${list.length - LIST} more (--list N shows more)`);
};
show('joints where an edge of the roadway still jumps sideways', found.step);
show('more at the ends of bridges and tunnels, which keep all their lanes in one roadway', found.atStructure);
// roads whose through lanes change most often
const km = new Map();
for (const r of ways) if (r.n) km.set(r.n, (km.get(r.n) || 0) + r.len / 1000);
const busy = [...byName].map(([n, c]) => ({ n, c, km: km.get(n), per: c / km.get(n) })).filter((x) => x.km >= 0.4).sort((p, q) => q.per - p.per);
console.log('\nroads whose number of through lanes changes most often (changes per km of roadway):');
for (const x of busy.slice(0, LIST)) console.log(`  ${x.per.toFixed(1).padStart(5)}  ${x.n} (${x.c} changes in ${x.km.toFixed(1)} km)`);
if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify(found, null, 1));
process.exitCode = found.step.length ? 1 : 0;
