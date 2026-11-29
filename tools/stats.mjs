// Diagnostic: tag statistics of the extract, to guide classification.
import fs from 'node:fs';
import readline from 'node:readline';
import { EXTRACT_FILE } from './config.mjs';

const keys = (process.argv[2] || 'building,highway,landuse,natural,leisure,railway,waterway,man_made,barrier,amenity,roof:shape,sidewalk,surface,lanes,water,place,tourism,bridge,tunnel,building:part,sport,power,historic').split(',');
const stats = {};
for (const k of keys) stats[k] = { n: new Map(), w: new Map(), r: new Map() };
const has = {};
const count = (o, k) => (o[k] = (o[k] || 0) + 1);

const rl = readline.createInterface({ input: fs.createReadStream(EXTRACT_FILE) });
for await (const line of rl) {
  const f = JSON.parse(line);
  for (const k of keys) {
    const v = f.tags[k];
    if (v !== undefined) {
      const m = stats[k][f.t];
      m.set(v, (m.get(v) || 0) + 1);
    }
  }
  if (f.t !== 'n' && f.tags.building) {
    for (const k of ['height', 'building:levels', 'roof:shape', 'roof:colour', 'building:colour', 'building:material', 'name', 'roof:height', 'roof:levels', 'min_height', 'start_date', 'addr:street', 'roof:material', 'building:min_level'])
      if (f.tags[k] !== undefined) count(has, 'building+' + k);
  }
  if (f.t === 'w' && f.tags.highway) {
    for (const k of ['lanes', 'width', 'surface', 'maxspeed', 'oneway', 'name', 'sidewalk', 'lit', 'bridge', 'tunnel', 'layer', 'cycleway', 'smoothness', 'crossing', 'footway', 'service', 'turn:lanes', 'parking:lane:both', 'segregated', 'lane_markings']) if (f.tags[k] !== undefined) count(has, 'highway+' + k);
  }
}
for (const k of keys) {
  for (const t of ['n', 'w', 'r']) {
    const m = stats[k][t];
    if (!m.size) continue;
    const arr = [...m.entries()].sort((a, b) => b[1] - a[1]);
    const total = arr.reduce((s, e) => s + e[1], 0);
    console.log(`\n## ${k} [${t}] total ${total}, distinct ${arr.length}`);
    console.log(arr.slice(0, +(process.argv[3] || 40)).map(([v, c]) => `${v}:${c}`).join('  '));
  }
}
console.log('\n## co-occurrence');
console.log(Object.entries(has).sort((a, b) => b[1] - a[1]).map(([k, c]) => `${k}:${c}`).join('  '));
