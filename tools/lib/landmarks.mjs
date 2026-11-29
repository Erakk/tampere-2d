// Hand-made 3D for a few landmarks that OpenStreetMap has only as a flat outline. Each entry may
// change the building itself and add building parts on and beside it (towers, drums, domes), in map
// metres. The shapes are stylised from what the buildings look like, not surveyed.
const PART_ID = 8e12; // ids of the added parts start here

// a regular polygon, clockwise on screen like every outline of the map
function ngon(cx, cy, r, n, turn = 0) {
  const g = [];
  for (let i = 0; i < n; i++) {
    const a = turn + (i / n) * Math.PI * 2;
    g.push(Math.round((cx + Math.cos(a) * r) * 100) / 100, Math.round((cy + Math.sin(a) * r) * 100) / 100);
  }
  return g;
}

const EXTRAS = {
  // Tampere Orthodox church: red brick, a large onion dome over the crossing, smaller ones round it,
  // and the bell tower over the west door.
  100678943(b, add) {
    b.h = 11;
    b.rs = 'flat';
    const dome = '#4f8f86';
    const tilt = -0.12; // the church lies a little off east-west
    add({ ring: ngon(588.7, 317.3, 4.4, 8, tilt + Math.PI / 8), mh: 11, h: 30, rs: 'onion', rh: 9, rc: dome });
    add({ ring: ngon(566.0, 320.6, 3.1, 4, tilt + Math.PI / 4), mh: 0, h: 27, rs: 'onion', rh: 6.5, rc: dome, k: 'tower' });
    add({ ring: ngon(598.2, 316.0, 2.3, 8, tilt), mh: 11, h: 18.5, rs: 'onion', rh: 4.5, rc: dome });
    for (const [x, y] of [[584.6, 312.2], [592.3, 311.2], [585.6, 323.2], [593.4, 322.2]]) add({ ring: ngon(x, y, 1.9, 8, tilt), mh: 11, h: 19.5, rs: 'onion', rh: 4.5, rc: dome });
  },
  // Messukylä church: red brick, a steep roof, and a tower with a spire at the end away from the choir.
  88287039(b, add) {
    b.rs = 'gabled';
    b.rh = 7;
    b.c = b.c || '#a65a45';
    b.rc = b.rc || '#4b4e54';
    add({ ring: [4650.9, 1573.2, 4661.1, 1577.8, 4658.2, 1584.4, 4647.9, 1579.9], mh: 0, h: 40, rs: 'pyramidal', rh: 15, k: 'tower' });
  },
  // Pyynikki look-out tower: a slender round tower of red granite with a gallery near the top. The low
  // café building at its foot is mapped as part of the tower, which would make it as tall.
  87984898(b) {
    b.k = 'public';
    b.h = 4.6;
    b.c = b.c || '#d9cdb4';
    b.rc = b.rc || '#6f7276';
  },
  1218752643(b, add) {
    b.rs = 'cone';
    b.rh = 2.4;
    add({ ring: ngon(-1546.4, 191.5, 4.3, 16), mh: 19.6, h: 20.8, rc: '#8a8f93' });
  },
  // Aleksanteri church: the spire is mapped as eight sloping wedges, which leaves no point to stand a cross on.
  92480927(b, add) {
    add({ ring: ngon(-606.0, 101.5, 0.7, 8), mh: 49, h: 56, rs: 'pyramidal', rh: 6, k: 'tower' });
  },
  // Pispala shot tower: a slender red tower with a cabin on top.
  136098337(b, add) {
    b.c = b.c || '#9a3d2e';
    b.rc = b.rc || '#3c3d41';
    b.h = 50;
    add({ ring: ngon(-2642.0, -796.6, 5.6, 4, 0.41 + Math.PI / 4), mh: 49.5, h: 55, rs: 'pyramidal', rh: 2.2, c: '#e9e4d6' });
  },
};

// Applies the hand-made changes; returns the parts to add (in the form the build keeps parts in).
export function landmarkParts(blds) {
  const out = [];
  for (const b of blds) {
    const fn = EXTRAS[b.id];
    if (!fn) continue;
    fn(b, (p) => {
      const g = p.ring;
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      let area = 0;
      let cx = 0;
      let cy = 0;
      for (let i = 0; i < g.length; i += 2) {
        const j = (i + 2) % g.length;
        area += g[i] * g[j + 1] - g[j] * g[i + 1];
        cx += g[i];
        cy += g[i + 1];
        if (g[i] < x0) x0 = g[i];
        if (g[i] > x1) x1 = g[i];
        if (g[i + 1] < y0) y0 = g[i + 1];
        if (g[i + 1] > y1) y1 = g[i + 1];
      }
      out.push({
        id: PART_ID + out.length, k: p.k || b.k, rings: [g], area: Math.abs(area) / 2, bb: [x0, y0, x1, y1], cx: cx / (g.length / 2), cy: cy / (g.length / 2),
        h: p.h, mh: p.mh || undefined, rs: p.rs, rh: p.rh, c: p.c || b.c, rc: p.rc || b.rc, m: b.m, pn: b.n, of: b.id, part: 1,
      });
    });
  }
  return out;
}
