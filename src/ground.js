// Paints the ground of one data tile (terrain, water, roads, rails, street furniture, shadows)
// into a raster tile. Coordinates are tile-local metres; the caller sets the transform.
import { C, SHADOW, SUN, pitchColour, shade, buildingColours, hash01 } from './style.js';
import { offsetLine } from './mapdata.js';
import { TREE_SPRITE_SCALE, TREE_VARIANTS, TREE_HEIGHT } from './textures.js';
import { obbOf, prepRoof } from './buildings.js';

const RANK = { motorway: 9, trunk: 8, primary: 7, secondary: 6, tertiary: 5, unclassified: 4, residential: 4, living_street: 3, motorway_link: 6, trunk_link: 6, primary_link: 5, secondary_link: 5, tertiary_link: 4, busway: 3, service: 2, raceway: 2, road: 3, construction: 2 };
const GRASSY = { grass: 1, park: 1, garden: 1, recreation: 1, meadow: 1, golf: 1, residential: 1, institution: 1, cemetery: 1, dogpark: 1, sports: 1, allotments: 1, scrub: 1, heath: 1 };
const TAU = Math.PI * 2;

function roadStyle(r) {
  if (r.st) return r.st;
  const k = r.k;
  const rank = RANK[k] || 0;
  let st;
  if (rank) {
    let fill = rank >= 7 ? C.asphaltMajor : rank >= 5 ? C.asphalt : C.asphaltMinor;
    let casing = C.curb;
    let cw = rank >= 8 ? 0.9 : rank >= 5 ? 0.45 : 0.35;
    if (rank >= 8) casing = C.shoulder;
    if (k === 'service') {
      fill = r.sv === 'parking_aisle' ? C.aisle : C.service;
      casing = r.sv === 'parking_aisle' ? null : 'rgba(150,150,145,0.8)';
      cw = 0.2;
    }
    if (k === 'construction') {
      fill = C.gravel;
      casing = 'rgba(140,120,85,0.7)';
      cw = 0.3;
    }
    let tex = null;
    if (r.sf === 'g') {
      fill = C.gravel;
      casing = 'rgba(135,118,88,0.6)';
      cw = 0.25;
      tex = 'gravel';
    } else if (r.sf === 'd') {
      fill = C.dirt;
      casing = null;
      tex = 'gravel';
    } else if (r.sf === 'c') {
      fill = C.cobble;
      tex = 'cobble';
    } else if (r.sf === 'p') {
      fill = C.stone;
      tex = 'paving';
    }
    st = { fill, casing, cw, car: true, rank, tex };
  } else {
    let fill;
    let casing = 'rgba(70,70,64,0.32)';
    let cw = 0.14;
    let tex = null;
    const sf = r.sf;
    if (k === 'pedestrian') {
      fill = sf === 'c' ? C.cobble : sf === 'a' || !sf ? '#bdb9b0' : C.pedestrian;
      casing = 'rgba(120,112,98,0.6)';
      cw = 0.22;
      tex = sf === 'c' ? 'cobble' : 'paving';
    } else if (k === 'steps') {
      fill = C.steps;
      casing = 'rgba(60,58,52,0.5)';
    } else if (sf === 'g') {
      fill = C.gravel;
      casing = 'rgba(130,112,80,0.35)';
      cw = 0.1;
    } else if (sf === 'd') {
      fill = C.dirt;
      casing = null;
    } else if (sf === 'p') {
      fill = C.stone;
      tex = 'paving';
    } else if (sf === 'c') {
      fill = C.cobble;
      tex = 'cobble';
    } else if (sf === 'w') {
      fill = C.wood;
      casing = 'rgba(80,60,35,0.5)';
    } else if (sf === 'r') fill = C.rubber;
    else fill = k === 'cycleway' ? C.cycleway : C.footway;
    st = { fill, casing, cw, car: false, rank: 0, tex };
  }
  r.st = st;
  return st;
}

function offPath(r, d) {
  if (!r.offs) r.offs = new Map();
  let p = r.offs.get(d);
  if (!p) {
    const o = offsetLine(r.pts, d);
    p = new Path2D();
    p.moveTo(o[0], o[1]);
    for (let i = 2; i < o.length; i += 2) p.lineTo(o[i], o[i + 1]);
    r.offs.set(d, p);
  }
  return p;
}

function hit(bb, v, pad) {
  return !(bb[2] + pad < v[0] || bb[0] - pad > v[2] || bb[3] + pad < v[1] || bb[1] - pad > v[3]);
}

// point in polygon: outline plus holes, flat [x, y, ...] rings
function pointInRings(x, y, rings) {
  let inside = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      if (r[i + 1] > y !== r[j + 1] > y && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) inside = !inside;
    }
  }
  return inside;
}

export class GroundBaker {
  constructor(tex) {
    this.tex = tex;
    this.canopyPats = new Map();
  }

  canopyPattern(s) {
    let p = this.canopyPats.get(s);
    if (!p) {
      p = this.tex.makePattern(this.tex.canopyCanvas, s * Math.max(1, Math.min(2, 0.5 / s)));
      this.canopyPats.set(s, p);
    }
    return p;
  }

  // ------------------------------------------------------------------ detail tiles
  // o: { s (px per m), L (lod), view [x0,y0,x1,y1] in tile metres, buildings, trees }
  drawHi(ctx, t, o) {
    const { s, L, view } = o;
    const tex = this.tex;
    const px = 1 / s;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'butt';

    // ---- ground cover
    for (const a of t.areas) {
      if (!hit(a.bb, view, 14)) continue;
      if (a.ov && o.decks && a.k === 'bridge') continue;
      this.area(ctx, a, s, L, t);
    }

    // ---- lines under roads
    for (const l of t.lines) {
      if (!hit(l.bb, view, 8)) continue;
      const k = l.k;
      if (k === 'stream' || k === 'ditch') {
        ctx.strokeStyle = k === 'stream' ? C.water : '#6f9fbd';
        ctx.lineWidth = Math.max(l.w, 1.1 * px);
        ctx.lineCap = 'round';
        ctx.stroke(l.path);
        if (L >= 2 && l.w >= 1.5) {
          ctx.strokeStyle = 'rgba(190,225,240,0.4)';
          ctx.lineWidth = l.w * 0.3;
          ctx.stroke(l.path);
        }
        ctx.lineCap = 'butt';
      } else if (k === 'cliff') {
        ctx.strokeStyle = 'rgba(92,84,72,0.55)';
        ctx.lineWidth = Math.max(0.7, 1.2 * px);
        ctx.stroke(l.path);
        if (L >= 1) {
          ctx.strokeStyle = 'rgba(70,64,56,0.3)';
          ctx.lineWidth = 3;
          ctx.setLineDash([0.5, 1.3]);
          ctx.stroke(l.path);
          ctx.setLineDash([]);
        }
      } else if (k === 'pier' || k === 'breakwater') {
        ctx.strokeStyle = k === 'pier' ? C.pier : C.rock;
        ctx.lineWidth = Math.max(l.w, 1.4 * px);
        ctx.stroke(l.path);
        if (k === 'pier' && L >= 3) {
          ctx.strokeStyle = 'rgba(80,58,30,0.3)';
          ctx.lineWidth = l.w;
          ctx.setLineDash([0.06, 0.34]);
          ctx.stroke(l.path);
          ctx.setLineDash([]);
        }
      } else if (k === 'track') {
        ctx.strokeStyle = l.sf === 'r' || !l.sf ? C.track : l.sf === 'g' ? C.gravel : l.sf === 'd' ? C.dirt : C.footway;
        ctx.lineWidth = Math.max(l.w, 1.2 * px);
        ctx.stroke(l.path);
        if (L >= 2 && (l.sf === 'r' || !l.sf) && l.w >= 4) {
          ctx.strokeStyle = 'rgba(255,255,255,0.5)';
          ctx.lineWidth = Math.max(0.06, 0.6 * px);
          const lanes = Math.round(l.w / 1.22);
          for (let i = 1; i < lanes; i++) ctx.stroke(offPath(l, -l.w / 2 + (i * l.w) / lanes));
        }
      } else if (k === 'platform') {
        ctx.strokeStyle = C.platform;
        ctx.lineWidth = Math.max(l.w, 1.2 * px);
        ctx.stroke(l.path);
      } else if (k === 'dam' || k === 'weir') {
        ctx.strokeStyle = C.dam;
        ctx.lineWidth = Math.max(l.w, 1.4 * px);
        ctx.stroke(l.path);
        ctx.strokeStyle = 'rgba(255,255,255,0.65)';
        ctx.lineWidth = Math.max(1.2, 1 * px);
        ctx.stroke(offPath(l, l.w / 2 + 0.8));
      }
    }

    this.roads(ctx, t, o);

    // ---- barriers and small props
    if (L >= 2) {
      for (const l of t.lines) {
        if (!hit(l.bb, view, 3)) continue;
        const k = l.k;
        if (k === 'hedge') {
          ctx.strokeStyle = '#4c7a3d';
          ctx.lineWidth = 1.25;
          ctx.lineCap = 'round';
          ctx.stroke(l.path);
          ctx.strokeStyle = '#659c4e';
          ctx.lineWidth = 0.8;
          ctx.stroke(l.path);
          ctx.lineCap = 'butt';
        } else if (k === 'fence' || k === 'chain' || k === 'handrail' || k === 'guard_rail') {
          ctx.strokeStyle = k === 'guard_rail' ? 'rgba(190,194,198,0.9)' : 'rgba(84,78,68,0.75)';
          ctx.lineWidth = Math.max(0.1, 0.9 * px);
          ctx.stroke(l.path);
          if (L >= 4 && k === 'fence') {
            ctx.lineWidth = 0.26;
            ctx.setLineDash([0.12, 2.4]);
            ctx.stroke(l.path);
            ctx.setLineDash([]);
          }
        } else if (k === 'wall' || k === 'retaining_wall' || k === 'jersey_barrier') {
          ctx.strokeStyle = 'rgba(20,24,40,0.25)';
          ctx.lineWidth = 0.5;
          ctx.save();
          ctx.translate(0.3, -0.26);
          ctx.stroke(l.path);
          ctx.restore();
          ctx.strokeStyle = k === 'retaining_wall' ? '#7f7a70' : C.wall;
          ctx.lineWidth = Math.max(0.42, 1 * px);
          ctx.stroke(l.path);
        } else if (k === 'power' && L >= 3) {
          ctx.strokeStyle = 'rgba(40,40,45,0.28)';
          ctx.lineWidth = Math.max(0.08, 0.7 * px);
          ctx.stroke(l.path);
        }
      }
      this.props(ctx, t, o);
    }

    // ---- shadows
    ctx.fillStyle = C.shadow;
    ctx.fill(this.shadowPath(t), 'nonzero');
    if (L >= 0) this.trees(ctx, t, o);

    // ---- flat buildings at low zoom (the leaning 3D versions take over when zoomed in)
    if (o.buildings) this.flatBuildings(ctx, t, o);
    else {
      // contact shadow line where walls meet the ground
      ctx.strokeStyle = 'rgba(14,18,34,0.32)';
      ctx.lineWidth = Math.max(0.5, 1.4 * px);
      for (const b of t.bld) {
        if (b.hp || b.mh > 1) continue;
        if (!hit(b.lbb, view, 2)) continue;
        ctx.stroke(b.path);
      }
    }
  }

  area(ctx, a, s, L) {
    const k = a.k;
    const tex = this.tex;
    const px = 1 / s;
    switch (k) {
      case 'water': {
        ctx.fillStyle = C.water;
        ctx.fill(a.path);
        ctx.save();
        ctx.clip(a.path);
        if (L >= 1) {
          ctx.fillStyle = tex.waves;
          ctx.fill(a.path);
        }
        ctx.strokeStyle = 'rgba(150,208,232,0.13)';
        for (const w of [26, 18, 11, 5.5]) {
          ctx.lineWidth = Math.max(w, w * 0.12 * px);
          ctx.stroke(a.path);
        }
        ctx.strokeStyle = 'rgba(226,240,232,0.55)';
        ctx.lineWidth = Math.max(1.3, 1.6 * px);
        ctx.stroke(a.path);
        ctx.restore();
        ctx.strokeStyle = 'rgba(44,74,92,0.4)';
        ctx.lineWidth = Math.max(0.3, 0.9 * px);
        ctx.stroke(a.path);
        return;
      }
      case 'shoal':
        ctx.fillStyle = 'rgba(160,214,224,0.4)';
        ctx.fill(a.path);
        return;
      case 'pool':
      case 'fountain':
        ctx.fillStyle = C[k];
        ctx.fill(a.path);
        ctx.strokeStyle = '#e4e6e2';
        ctx.lineWidth = Math.max(0.4, px);
        ctx.stroke(a.path);
        return;
      case 'pitch': {
        ctx.fillStyle = pitchColour(a);
        ctx.fill(a.path);
        if (L >= 1) {
          ctx.strokeStyle = 'rgba(243,245,238,0.85)';
          ctx.lineWidth = Math.max(0.12, 0.8 * px);
          ctx.stroke(a.path);
          if (L >= 2) this.pitchMarks(ctx, a, px);
        }
        return;
      }
      case 'pspace': {
        ctx.fillStyle = C.parking;
        ctx.fill(a.path);
        if (L >= 2) {
          ctx.strokeStyle = 'rgba(236,236,230,0.7)';
          ctx.lineWidth = Math.max(0.1, 0.7 * px);
          ctx.stroke(a.path);
        }
        return;
      }
      case 'playground':
        ctx.fillStyle = C.playground;
        ctx.fill(a.path);
        if (L >= 3) {
          ctx.fillStyle = tex.sand;
          ctx.fill(a.path);
        }
        return;
      case 'flowerbed':
        ctx.fillStyle = '#7fa860';
        ctx.fill(a.path);
        if (L >= 2) {
          ctx.strokeStyle = 'rgba(216,120,150,0.75)';
          ctx.lineWidth = 0.5;
          ctx.setLineDash([0.4, 0.7]);
          ctx.stroke(a.path);
          ctx.setLineDash([]);
        }
        return;
      default:
    }
    ctx.fillStyle = C[k] || C.land;
    ctx.fill(a.path);
    if (k === 'track') {
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.lineWidth = Math.max(0.1, 0.7 * px);
      ctx.stroke(a.path);
      return;
    }
    if (L >= 2) {
      if (GRASSY[k]) {
        ctx.fillStyle = tex.grass;
        ctx.fill(a.path);
      } else if (k === 'forest') {
        ctx.fillStyle = tex.litter;
        ctx.fill(a.path);
      } else if (k === 'plaza' || k === 'platform' || k === 'paved') {
        if (L >= 3) {
          ctx.fillStyle = a.sf === 'c' ? tex.cobble : tex.paving;
          ctx.fill(a.path);
        }
      } else if (k === 'sand' || k === 'beach') {
        ctx.fillStyle = tex.sand;
        ctx.fill(a.path);
      } else if (k === 'parking' || k === 'commercial' || k === 'retail' || k === 'industrial' || k === 'railyard' || k === 'construction' || k === 'quarry') {
        ctx.fillStyle = k === 'parking' ? tex.asphalt : tex.gravel;
        ctx.fill(a.path);
      } else if (k === 'rock') {
        ctx.fillStyle = tex.gravel;
        ctx.fill(a.path);
      }
    }
    if (k === 'wetland') {
      ctx.fillStyle = tex.reeds;
      ctx.fill(a.path);
    } else if (k === 'farmland') {
      ctx.fillStyle = tex.furrows;
      ctx.fill(a.path);
    } else if (k === 'cemetery' && L >= 1) {
      ctx.fillStyle = tex.graves;
      ctx.fill(a.path);
    } else if (k === 'rock') {
      ctx.strokeStyle = 'rgba(110,106,96,0.35)';
      ctx.lineWidth = Math.max(0.4, px);
      ctx.stroke(a.path);
    } else if (k === 'pier' || k === 'bridge' || k === 'dam') {
      ctx.strokeStyle = 'rgba(60,52,40,0.35)';
      ctx.lineWidth = Math.max(0.25, px);
      ctx.stroke(a.path);
    } else if (k === 'plaza' || k === 'parking') {
      ctx.strokeStyle = 'rgba(90,88,80,0.22)';
      ctx.lineWidth = Math.max(0.2, 0.8 * px);
      ctx.stroke(a.path);
    }
  }

  pitchMarks(ctx, a, px) {
    const sp = a.sp || '';
    const r = a.rings[0];
    if (r.length > 12 || a.rings.length > 1) return;
    if (a.obb === undefined) a.obb = obbOf(r);
    const ob = a.obb;
    if (!ob || ob.hv < 4) return;
    ctx.save();
    ctx.translate(ob.cx, ob.cy);
    ctx.rotate(Math.atan2(ob.uy, ob.ux));
    ctx.strokeStyle = 'rgba(243,245,238,0.85)';
    ctx.lineWidth = Math.max(0.12, 0.8 * px);
    const { hu, hv } = ob;
    ctx.beginPath();
    if (sp === 'soccer' || sp === '' || sp === 'football' || sp === 'rugby') {
      if (hu > 14) {
        ctx.moveTo(0, -hv);
        ctx.lineTo(0, hv);
        const cr = Math.min(9.15, hv * 0.36);
        ctx.moveTo(cr, 0);
        ctx.arc(0, 0, cr, 0, TAU);
        const bw = Math.min(20.15, hv * 0.62);
        const bd = Math.min(16.5, hu * 0.3);
        ctx.rect(-hu, -bw, bd, bw * 2);
        ctx.rect(hu - bd, -bw, bd, bw * 2);
        const gw = Math.min(9.16, hv * 0.3);
        const gd = Math.min(5.5, hu * 0.1);
        ctx.rect(-hu, -gw, gd, gw * 2);
        ctx.rect(hu - gd, -gw, gd, gw * 2);
      }
    } else if (sp === 'tennis' || sp === 'padel') {
      ctx.moveTo(0, -hv);
      ctx.lineTo(0, hv);
      const ix = hu * 0.54;
      const iy = hv * 0.75;
      ctx.rect(-hu * 0.96, -iy, hu * 1.92, iy * 2);
      ctx.moveTo(-ix, -iy);
      ctx.lineTo(-ix, iy);
      ctx.moveTo(ix, -iy);
      ctx.lineTo(ix, iy);
      ctx.moveTo(-ix, 0);
      ctx.lineTo(ix, 0);
    } else if (sp === 'basketball') {
      ctx.moveTo(0, -hv);
      ctx.lineTo(0, hv);
      ctx.moveTo(1.8, 0);
      ctx.arc(0, 0, 1.8, 0, TAU);
      ctx.moveTo(-hu, -hv * 0.8);
      ctx.arc(-hu + 1.6, 0, hv * 0.8, -Math.PI / 2, Math.PI / 2);
      ctx.moveTo(hu, hv * 0.8);
      ctx.arc(hu - 1.6, 0, hv * 0.8, Math.PI / 2, -Math.PI / 2);
    } else if (sp === 'ice_hockey') {
      ctx.moveTo(0, -hv);
      ctx.lineTo(0, hv);
      ctx.moveTo(4.5, 0);
      ctx.arc(0, 0, 4.5, 0, TAU);
    }
    ctx.stroke();
    ctx.restore();
  }

  roads(ctx, t, o) {
    const { s, L, view } = o;
    const px = 1 / s;
    const tex = this.tex;
    const roads = t.roads;
    let c = t.cache.roadSplit;
    if (!c) {
      c = t.cache.roadSplit = { ground: [], bridges: [], tunnels: [] };
      for (const r of roads) {
        roadStyle(r);
        if (r.tn === 1) c.tunnels.push(r);
        else if (r.br || r.ly > 0) c.bridges.push(r);
        else c.ground.push(r);
      }
    }
    const railG = [];
    const railB = [];
    for (const r of t.rails) {
      if (r.tn) continue;
      if (!hit(r.bb, view, 5)) continue;
      (r.br || r.ly > 0 ? railB : railG).push(r);
    }
    // tunnels: ghosted so drivers can see where the road continues underground
    if (L >= 0) {
      ctx.setLineDash([4, 3]);
      for (const r of c.tunnels) {
        if (!r.st.car || !hit(r.bb, view, r.w)) continue;
        ctx.strokeStyle = 'rgba(52,56,66,0.2)';
        ctx.lineWidth = r.w;
        ctx.stroke(r.path);
      }
      ctx.setLineDash([]);
    }
    // turning circles belong to the ground road surface
    const circles = [];
    for (const p of t.pts) if (p.k === 'turning_circle' && hit([p.x, p.y, p.x, p.y], view, 12)) circles.push(p);
    if (circles.length) {
      ctx.fillStyle = C.curb;
      ctx.beginPath();
      for (const p of circles) {
        ctx.moveTo(p.x + 7.4, p.y);
        ctx.arc(p.x, p.y, 7.4, 0, TAU);
      }
      ctx.fill();
    }
    this.roadSet(ctx, c.ground, o, false);
    if (circles.length) {
      ctx.fillStyle = C.asphaltMinor;
      ctx.beginPath();
      for (const p of circles) {
        ctx.moveTo(p.x + 7, p.y);
        ctx.arc(p.x, p.y, 7, 0, TAU);
      }
      ctx.fill();
    }
    if (L >= 1) this.crossings(ctx, t, o);
    this.rails(ctx, railG, s, L, false);
    if (c.bridges.length || railB.length) {
      // one pass per layer so stacked interchanges overlap correctly
      const layers = new Map();
      for (const r of c.bridges) {
        const k = r.ly || 1;
        if (!layers.has(k)) layers.set(k, { roads: [], rails: [] });
        layers.get(k).roads.push(r);
      }
      for (const r of railB) {
        const k = r.ly || 1;
        if (!layers.has(k)) layers.set(k, { roads: [], rails: [] });
        layers.get(k).rails.push(r);
      }
      for (const k of [...layers.keys()].sort((a, b) => a - b)) {
        const l = layers.get(k);
        if (o.decks) {
          // overpasses are drawn live above the traffic that passes beneath; only their shadow is baked
          this.roadSet(ctx, l.roads.filter((r) => !r.ov), o, true);
          this.roadSet(ctx, l.roads.filter((r) => r.ov), o, true, 1);
          this.rails(ctx, l.rails.filter((r) => !r.ov), s, L, true);
          this.rails(ctx, l.rails.filter((r) => r.ov), s, L, true, 1);
        } else {
          this.roadSet(ctx, l.roads, o, true);
          this.rails(ctx, l.rails, s, L, true);
        }
      }
    }
  }

  // Casing, surface and markings of a set of roads. bridge = raised deck look.
  // mode: 0 everything, 1 only the shadow a bridge casts, 2 only the deck itself.
  roadSet(ctx, list, o, bridge, mode = 0) {
    const { s, L, view } = o;
    const px = 1 / s;
    const tex = this.tex;
    const vis = [];
    for (const r of list) {
      if (r.fw === 'x') continue;
      if (!view || hit(r.bb, view, r.w + 2)) vis.push(r);
    }
    if (!vis.length) return;
    if (bridge && mode !== 2) {
      ctx.save();
      ctx.translate(SHADOW.x * 5, SHADOW.y * 5);
      ctx.strokeStyle = 'rgba(14,18,36,0.26)';
      ctx.lineCap = 'butt';
      for (const r of vis) {
        ctx.lineWidth = r.w + 1;
        ctx.stroke(r.path);
      }
      ctx.restore();
    }
    if (mode === 1) return;
    ctx.lineCap = bridge ? 'butt' : 'round';
    for (const r of vis) {
      const st = r.st || roadStyle(r);
      const cs = bridge ? (st.car ? C.bridgeCasing : 'rgba(70,66,60,0.85)') : st.casing;
      if (!cs) continue;
      const w = st.car ? Math.max(r.w, 1.3 * px) : Math.max(r.w, 0.9 * px);
      ctx.strokeStyle = cs;
      ctx.lineWidth = w + 2 * Math.max(bridge ? 0.5 : st.cw, 0.55 * px);
      ctx.stroke(r.path);
    }
    for (const r of vis) {
      const st = r.st;
      ctx.strokeStyle = st.fill;
      const w = st.car ? Math.max(r.w, 1.3 * px) : Math.max(r.w, 0.9 * px);
      ctx.lineWidth = w;
      ctx.lineCap = st.car || !bridge ? 'round' : 'butt';
      if (bridge && (r.ow || mode === 2)) ctx.lineCap = 'butt';
      ctx.stroke(r.path);
      if (st.tex && L >= 3) {
        ctx.strokeStyle = tex[st.tex];
        ctx.stroke(r.path);
      }
      if (r.k === 'steps' && L >= 2) {
        ctx.lineCap = 'butt';
        ctx.strokeStyle = 'rgba(50,48,44,0.45)';
        ctx.setLineDash([0.12, 0.3]);
        ctx.stroke(r.path);
        ctx.setLineDash([]);
      }
    }
    ctx.lineCap = 'butt';
    if (L >= 1) this.markings(ctx, vis, s, L);
  }

  // ------------------------------------------------------------------ live structures
  // Overpass decks of a tile (bridge slabs, road and rail bridges that traffic passes beneath).
  deckItems(t) {
    let d = t.cache.decks;
    if (!d) {
      d = t.cache.decks = [];
      const slabs = [];
      for (const a of t.areas) {
        if (a.k !== 'bridge' || !a.ov) continue;
        slabs.push(a);
        d.push({ kind: 0, a, ly: 0.5, key: null, t });
      }
      // A way that lies on a slab is a lane of that deck, drawn flat like any street: the beams and
      // railings belong to the slab. (Judged on the part of the way that is in this tile.)
      const flat = (p) => {
        if (!slabs.length) return false;
        let on = 0;
        let all = 0;
        for (let i = 2; i < p.length; i += 2) {
          const x = (p[i - 2] + p[i]) / 2;
          const y = (p[i - 1] + p[i + 1]) / 2;
          if (x < -16 || y < -16 || x > t.size + 16 || y > t.size + 16) continue;
          const len = Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
          all += len;
          for (const a of slabs) {
            const bb = a.bb;
            if (x < bb[0] || x > bb[2] || y < bb[1] || y > bb[3] || !pointInRings(x, y, a.rings)) continue;
            on += len;
            break;
          }
        }
        return on * 2 > all;
      };
      for (const r of t.roads) {
        if (!r.ov || !(r.br || r.ly > 0) || r.fw === 'x') continue;
        roadStyle(r);
        d.push({ kind: 1, r, ly: r.ly || 1, key: 'r' + r.id, t, flat: flat(r.pts) });
      }
      for (const r of t.rails) if (r.ov && (r.br || r.ly > 0)) d.push({ kind: 2, r, ly: r.ly || 1, key: 'l' + r.id, t, flat: flat(r.pts) });
    }
    return d;
  }
  // One drawing pass of one deck: 0 = side face (drawn slightly south), 1 = edge beams, 2 = surface.
  deckPass(ctx, it, pass, o) {
    const { s, L } = o;
    const px = 1 / s;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    if (it.kind === 0) {
      if (pass === 2) return;
      ctx.fillStyle = pass === 0 ? '#34363b' : C.bridge;
      ctx.fill(it.a.path);
      return;
    }
    const r = it.r;
    if (it.kind === 2) {
      if (pass === 0) {
        if (it.flat) return;
        ctx.strokeStyle = '#34363b';
        ctx.lineWidth = 4.8;
        ctx.stroke(r.path);
      } else if (pass === 2) this.rails(ctx, [r], s, L, true, 2);
      return;
    }
    const st = r.st;
    const w = st.car ? Math.max(r.w, 1.3 * px) : Math.max(r.w, 0.9 * px);
    if (it.flat && pass < 2) {
      // on a slab: just the kerb line an ordinary street has
      if (pass === 1 && st.casing) {
        ctx.strokeStyle = st.casing;
        ctx.lineWidth = w + 2 * Math.max(st.cw, 0.55 * px);
        ctx.stroke(r.path);
      }
      return;
    }
    if (pass === 0) {
      ctx.strokeStyle = '#34363b';
      ctx.lineWidth = w + 1.1;
      ctx.stroke(r.path);
    } else if (pass === 1) {
      ctx.strokeStyle = st.car ? C.bridgeCasing : 'rgba(70,66,60,0.95)';
      ctx.lineWidth = w + 2 * Math.max(0.5, 0.55 * px);
      ctx.stroke(r.path);
      // pale railing line along both edges
      ctx.strokeStyle = 'rgba(214,216,212,0.75)';
      ctx.lineWidth = w + 2 * Math.max(0.18, 0.3 * px);
      ctx.stroke(r.path);
    } else {
      ctx.strokeStyle = st.fill;
      ctx.lineWidth = w;
      ctx.stroke(r.path);
      if (st.tex && L >= 3) {
        ctx.strokeStyle = this.tex[st.tex];
        ctx.stroke(r.path);
      }
      if (L >= 1) this.markings(ctx, [r], s, L);
    }
  }
  // Tunnel roads of a tile, for the underground view.
  tunnelItems(t) {
    let d = t.cache.tunnels;
    if (!d) {
      d = t.cache.tunnels = [];
      for (const r of t.roads) {
        if (r.tn !== 1) continue;
        roadStyle(r);
        d.push({ r, key: r.id, t });
      }
    }
    return d;
  }
  tunnelPass(ctx, it, pass, o) {
    const { s, L } = o;
    const px = 1 / s;
    const r = it.r;
    const st = r.st;
    const w = st.car ? Math.max(r.w, 1.3 * px) : Math.max(r.w, 0.9 * px);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    if (pass === 0) {
      ctx.strokeStyle = '#a9abad'; // concrete walls
      ctx.lineWidth = w + 2.2;
      ctx.stroke(r.path);
      ctx.strokeStyle = '#6a6d72';
      ctx.lineWidth = w + 1;
      ctx.stroke(r.path);
    } else {
      ctx.strokeStyle = st.car ? '#55585e' : '#8d8c88';
      ctx.lineWidth = w;
      ctx.stroke(r.path);
      if (st.car) {
        // strip lights along both walls
        ctx.strokeStyle = 'rgba(255,236,170,0.55)';
        ctx.lineWidth = Math.max(0.16, 0.8 * px);
        ctx.setLineDash([1.2, 9]);
        ctx.stroke(offPath(r, w / 2 - 0.25));
        ctx.stroke(offPath(r, -(w / 2 - 0.25)));
        ctx.setLineDash([]);
        if (L >= 1) this.markings(ctx, [r], s, L);
      }
    }
  }

  markings(ctx, vis, s, L) {
    const px = 1 / s;
    const mw = Math.max(0.14, 0.85 * px);
    ctx.strokeStyle = L >= 2 ? 'rgba(242,242,234,0.92)' : 'rgba(242,242,234,0.6)';
    ctx.lineWidth = mw;
    for (const r of vis) {
      const st = r.st;
      if (!st.car || r.k === 'service' || r.k === 'construction' || r.rb || r.sf) continue;
      if (r.ax) continue; // a strip of roadway beside a road: the road draws the lines
      const lanes = r.ln || (r.ow ? 1 : 2);
      const major = st.rank >= 5;
      if (!major && lanes < 3) continue;
      if (L < 2 && st.rank < 6) continue;
      const edge = st.rank >= 8 ? 0.55 : 0.2;
      const lw = (r.w - 2 * edge) / lanes;
      const pk = r.pk; // turn lanes beside the road: [left, right, lane width]
      if (st.rank >= 8 && L >= 2) {
        ctx.setLineDash([]);
        if (!(pk && pk[1])) ctx.stroke(offPath(r, r.w / 2 - edge));
        if (!(pk && pk[0])) ctx.stroke(offPath(r, -(r.w / 2 - edge)));
      }
      if (pk) {
        // the line between the through lanes and each turn lane
        ctx.setLineDash([1.5, 3]);
        for (let i = 0; i < pk[0]; i++) ctx.stroke(offPath(r, -(r.w / 2 + i * pk[2])));
        for (let i = 0; i < pk[1]; i++) ctx.stroke(offPath(r, r.w / 2 + i * pk[2]));
      }
      if (lanes < 2) continue;
      if (r.ow) {
        ctx.setLineDash([3, 9]);
        for (let i = 1; i < lanes; i++) ctx.stroke(offPath(r, -r.w / 2 + edge + i * lw));
      } else if (lanes === 2) {
        ctx.setLineDash(st.rank >= 6 ? [3, 9] : [3, 9]);
        ctx.stroke(r.path);
      } else if (lanes === 3) {
        ctx.setLineDash([]);
        ctx.stroke(offPath(r, -lw / 2));
        ctx.setLineDash([3, 9]);
        ctx.stroke(offPath(r, lw / 2));
      } else {
        const per = lanes / 2;
        ctx.setLineDash([]);
        ctx.stroke(offPath(r, 0.12));
        ctx.stroke(offPath(r, -0.12));
        ctx.setLineDash([3, 9]);
        for (let i = 1; i < per; i++) {
          ctx.stroke(offPath(r, i * lw));
          ctx.stroke(offPath(r, -i * lw));
        }
      }
    }
    ctx.setLineDash([]);
  }

  crossings(ctx, t, o) {
    const { L, view } = o;
    ctx.fillStyle = L >= 2 ? 'rgba(242,242,234,0.93)' : 'rgba(242,242,234,0.55)';
    for (const p of t.pts) {
      if (p.k !== 'crossing') continue;
      if (!hit([p.x, p.y, p.x, p.y], view, 12)) continue;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate((p.a * Math.PI) / 180);
      const hw = p.w / 2 - 0.15;
      if (L >= 2) for (let v = -hw; v < hw - 0.3; v += 1) ctx.fillRect(-1.6, v, 3.2, 0.5);
      else ctx.fillRect(-1.5, -hw, 3, hw * 2);
      ctx.restore();
    }
  }

  rails(ctx, list, s, L, bridge, mode = 0) {
    if (!list.length) return;
    const px = 1 / s;
    for (const r of list) {
      const tram = r.k === 'tram';
      const g = r.k === 'miniature' ? 0.3 : 0.72;
      if (bridge) {
        if (mode !== 2) {
          ctx.save();
          ctx.translate(SHADOW.x * 5, SHADOW.y * 5);
          ctx.strokeStyle = 'rgba(14,18,36,0.24)';
          ctx.lineWidth = 4.4;
          ctx.stroke(r.path);
          ctx.restore();
        }
        if (mode === 1) continue;
        ctx.strokeStyle = '#77777a';
        ctx.lineWidth = 4.4;
        ctx.stroke(r.path);
      }
      if (tram) {
        ctx.strokeStyle = 'rgba(128,128,122,0.42)';
        ctx.lineWidth = 2.5;
        ctx.stroke(r.path);
        if (L >= 1) {
          ctx.strokeStyle = '#45464b';
          ctx.lineWidth = Math.max(0.11, 0.75 * px);
          ctx.stroke(offPath(r, g));
          ctx.stroke(offPath(r, -g));
        } else {
          ctx.strokeStyle = 'rgba(58,58,64,0.55)';
          ctx.lineWidth = px;
          ctx.stroke(r.path);
        }
        continue;
      }
      ctx.strokeStyle = bridge ? '#8c8983' : C.ballast;
      ctx.lineWidth = r.k === 'miniature' ? 1.2 : 3.3;
      ctx.stroke(r.path);
      if (L >= 3) {
        ctx.strokeStyle = C.sleeper;
        ctx.lineWidth = g * 2 + 0.95;
        ctx.setLineDash([0.24, 0.42]);
        ctx.stroke(r.path);
        ctx.setLineDash([]);
      } else {
        ctx.strokeStyle = 'rgba(96,84,72,0.6)';
        ctx.lineWidth = g * 2 + 0.6;
        ctx.stroke(r.path);
      }
      if (L >= 1) {
        ctx.strokeStyle = C.rail;
        ctx.lineWidth = Math.max(0.13, 0.8 * px);
        ctx.stroke(offPath(r, g));
        ctx.stroke(offPath(r, -g));
        if (L >= 4) {
          ctx.strokeStyle = 'rgba(205,210,216,0.7)';
          ctx.lineWidth = 0.04;
          ctx.stroke(offPath(r, g));
          ctx.stroke(offPath(r, -g));
        }
      } else {
        ctx.strokeStyle = '#4a4b50';
        ctx.lineWidth = 1.1 * px;
        ctx.stroke(r.path);
      }
    }
  }

  props(ctx, t, o) {
    const { L, view, s } = o;
    const px = 1 / s;
    for (const p of t.pts) {
      const x = p.x;
      const y = p.y;
      if (x < view[0] - 4 || x > view[2] + 4 || y < view[1] - 4 || y > view[3] + 4) continue;
      switch (p.k) {
        case 'lamp':
          if (L < 3) break;
          ctx.strokeStyle = 'rgba(14,18,34,0.3)';
          ctx.lineWidth = 0.14;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + SHADOW.x * 7, y + SHADOW.y * 7);
          ctx.stroke();
          ctx.fillStyle = '#3a3c41';
          ctx.beginPath();
          ctx.arc(x, y, 0.2, 0, TAU);
          ctx.fill();
          ctx.fillStyle = '#e9ead8';
          ctx.beginPath();
          ctx.arc(x, y, 0.09, 0, TAU);
          ctx.fill();
          break;
        case 'bench':
          if (L < 3) break;
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate((((p.a || 0) + 90) * Math.PI) / 180);
          ctx.fillStyle = 'rgba(14,18,34,0.25)';
          ctx.fillRect(-0.72, -0.4, 1.7, 0.6);
          ctx.fillStyle = '#7b5a3c';
          ctx.fillRect(-0.85, -0.28, 1.7, 0.56);
          ctx.fillStyle = '#946e49';
          ctx.fillRect(-0.85, -0.28, 1.7, 0.16);
          ctx.restore();
          break;
        case 'bin':
          if (L < 4) break;
          ctx.fillStyle = '#3d4b44';
          ctx.beginPath();
          ctx.arc(x, y, 0.24, 0, TAU);
          ctx.fill();
          break;
        case 'bollard':
          if (L < 3) break;
          ctx.fillStyle = '#56575a';
          ctx.beginPath();
          ctx.arc(x, y, 0.17, 0, TAU);
          ctx.fill();
          break;
        case 'manhole':
          if (L < 4) break;
          ctx.fillStyle = 'rgba(50,52,58,0.75)';
          ctx.beginPath();
          ctx.arc(x, y, 0.33, 0, TAU);
          ctx.fill();
          ctx.strokeStyle = 'rgba(140,142,146,0.6)';
          ctx.lineWidth = 0.05;
          ctx.stroke();
          break;
        case 'boulder':
          ctx.fillStyle = 'rgba(14,18,34,0.25)';
          ctx.beginPath();
          ctx.ellipse(x + 0.3, y - 0.25, 0.9, 0.7, 0.4, 0, TAU);
          ctx.fill();
          ctx.fillStyle = '#8f8d86';
          ctx.beginPath();
          ctx.ellipse(x, y, 0.9, 0.7, 0.4, 0, TAU);
          ctx.fill();
          ctx.fillStyle = '#a9a7a0';
          ctx.beginPath();
          ctx.ellipse(x - 0.2, y + 0.15, 0.45, 0.32, 0.4, 0, TAU);
          ctx.fill();
          break;
        case 'statue':
          ctx.fillStyle = 'rgba(14,18,34,0.3)';
          ctx.fillRect(x - 0.5, y - 1.6, 1.1, 1.6);
          ctx.fillStyle = '#9a968c';
          ctx.fillRect(x - 0.7, y - 0.7, 1.4, 1.4);
          ctx.fillStyle = '#5f8f80';
          ctx.beginPath();
          ctx.arc(x, y, 0.38, 0, TAU);
          ctx.fill();
          break;
        case 'fountain':
          ctx.fillStyle = '#a9a69c';
          ctx.beginPath();
          ctx.arc(x, y, 2.2, 0, TAU);
          ctx.fill();
          ctx.fillStyle = C.fountain;
          ctx.beginPath();
          ctx.arc(x, y, 1.8, 0, TAU);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.8)';
          ctx.beginPath();
          ctx.arc(x, y, 0.4, 0, TAU);
          ctx.fill();
          break;
        case 'picnic':
          if (L < 3) break;
          ctx.fillStyle = '#7b5a3c';
          ctx.fillRect(x - 0.9, y - 0.75, 1.8, 0.3);
          ctx.fillRect(x - 0.9, y + 0.45, 1.8, 0.3);
          ctx.fillStyle = '#946e49';
          ctx.fillRect(x - 0.9, y - 0.35, 1.8, 0.7);
          break;
        case 'flagpole':
        case 'pole':
        case 'mast':
        case 'tower':
        case 'chimney':
        case 'pylon': {
          if (L < 3 && p.k !== 'pylon' && p.k !== 'chimney' && p.k !== 'mast' && p.k !== 'tower') break;
          const h = p.h || (p.k === 'flagpole' ? 10 : p.k === 'pole' ? 8 : p.k === 'pylon' ? 26 : p.k === 'chimney' ? 40 : 30);
          const rad = p.k === 'chimney' ? 1.6 : p.k === 'pylon' ? 1.2 : p.k === 'flagpole' || p.k === 'pole' ? 0.12 : 0.5;
          ctx.strokeStyle = 'rgba(14,18,34,0.26)';
          ctx.lineWidth = Math.max(rad * 1.6, 0.14);
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + SHADOW.x * h, y + SHADOW.y * h);
          ctx.stroke();
          ctx.fillStyle = p.k === 'chimney' ? '#9a5a48' : p.k === 'flagpole' ? '#e6e6e0' : '#5c5e63';
          ctx.beginPath();
          ctx.arc(x, y, Math.max(rad, 0.14), 0, TAU);
          ctx.fill();
          if (p.k === 'pylon') {
            ctx.strokeStyle = '#4a4c52';
            ctx.lineWidth = Math.max(0.15, px);
            ctx.strokeRect(x - 1.6, y - 1.6, 3.2, 3.2);
          }
          break;
        }
        case 'bus_stop':
          if (L < 3) break;
          ctx.fillStyle = '#2d5fa3';
          ctx.fillRect(x - 0.3, y - 0.3, 0.6, 0.6);
          ctx.fillStyle = '#f2d04a';
          ctx.fillRect(x - 0.16, y - 0.16, 0.32, 0.32);
          break;
        case 'bike_rack':
          if (L < 4) break;
          ctx.strokeStyle = '#7d8086';
          ctx.lineWidth = 0.07;
          ctx.beginPath();
          for (let i = -2; i <= 2; i++) {
            ctx.moveTo(x + i * 0.4, y - 0.4);
            ctx.lineTo(x + i * 0.4, y + 0.4);
          }
          ctx.stroke();
          break;
        case 'cabinet':
        case 'post_box':
          if (L < 4) break;
          ctx.fillStyle = p.k === 'post_box' ? '#d9792b' : '#6f757a';
          ctx.fillRect(x - 0.3, y - 0.2, 0.6, 0.4);
          break;
        case 'firepit':
          if (L < 3) break;
          ctx.fillStyle = '#6a665e';
          ctx.beginPath();
          ctx.arc(x, y, 0.7, 0, TAU);
          ctx.fill();
          ctx.fillStyle = '#2e2a26';
          ctx.beginPath();
          ctx.arc(x, y, 0.42, 0, TAU);
          ctx.fill();
          break;
        case 'gate':
          if (L < 3) break;
          ctx.fillStyle = '#4c4e54';
          ctx.fillRect(x - 0.22, y - 0.22, 0.44, 0.44);
          break;
        default:
      }
    }
  }

  shadowPath(t) {
    if (t.cache.shadow) return t.cache.shadow;
    const path = new Path2D();
    for (const b of t.bld) {
      if (b.hp) continue;
      const r = b.rings[0];
      const n = r.length;
      const d0 = b.mh || 0;
      const d1 = b.h;
      const ax0 = SHADOW.x * d0;
      const ay0 = SHADOW.y * d0;
      const ax1 = SHADOW.x * d1;
      const ay1 = SHADOW.y * d1;
      const sx = ax1 - ax0;
      const sy = ay1 - ay0;
      for (const [ox, oy] of d0 > 0 ? [[ax0, ay0], [ax1, ay1]] : [[0, 0], [ax1, ay1]]) {
        path.moveTo(r[0] + ox, r[1] + oy);
        for (let i = 2; i < n; i += 2) path.lineTo(r[i] + ox, r[i + 1] + oy);
        path.closePath();
      }
      let px = r[n - 2];
      let py = r[n - 1];
      for (let i = 0; i < n; i += 2) {
        const cx = r[i];
        const cy = r[i + 1];
        // quad swept by this edge; keep winding positive so the union fills solid
        if ((cx - px) * sy - (cy - py) * sx > 0) {
          path.moveTo(px + ax0, py + ay0);
          path.lineTo(cx + ax0, cy + ay0);
          path.lineTo(cx + ax1, cy + ay1);
          path.lineTo(px + ax1, py + ay1);
        } else {
          path.moveTo(px + ax1, py + ay1);
          path.lineTo(cx + ax1, cy + ay1);
          path.lineTo(cx + ax0, cy + ay0);
          path.lineTo(px + ax0, py + ay0);
        }
        path.closePath();
        px = cx;
        py = cy;
      }
    }
    t.cache.shadow = path;
    return path;
  }

  trees(ctx, t, o) {
    const { view, L } = o;
    const tex = this.tex;
    const sh = tex.treeShadow;
    const lists = [t.trees, t.treesG];
    const ox = t.ox;
    const oy = t.oy;
    const x0 = view[0] - 12;
    const y0 = view[1] - 12;
    const x1 = view[2] + 12;
    const y1 = view[3] + 22;
    const ob = o.oblique || 0;
    for (const tr of lists)
      for (let i = 0; i < tr.length; i += 4) {
        const x = tr[i] - ox;
        const y = tr[i + 1] - oy;
        if (x < x0 || x > x1 || y < y0 || y > y1) continue;
        const r = tr[i + 2];
        const h = TREE_HEIGHT[tr[i + 3]] * r * 0.5;
        const rr = r * 1.12;
        ctx.drawImage(sh, x + SHADOW.x * h - rr, y + SHADOW.y * h - rr, rr * 2, rr * 2);
      }
    if (o.trees) {
      for (const tr of lists)
        for (let i = 0; i < tr.length; i += 4) {
          const x = tr[i] - ox;
          const y = tr[i + 1] - oy;
          if (x < x0 || x > x1 || y < y0 || y > y1) continue;
          const R = tr[i + 2] * TREE_SPRITE_SCALE;
          const type = tr[i + 3];
          const up = ob * TREE_HEIGHT[type] * tr[i + 2] * 0.7;
          const variant = Math.abs(Math.floor(tr[i] * 7 + tr[i + 1] * 13)) % TREE_VARIANTS;
          ctx.drawImage(tex.treeAtlas, variant * 2 * tex.treeCell, type * tex.treeCell, tex.treeCell, tex.treeCell, x - R, y - up - R, R * 2, R * 2);
        }
    } else if (L >= 3) {
      // trunks only; the crowns are drawn by the dynamic layer
      ctx.fillStyle = '#5a4a3a';
      ctx.beginPath();
      for (const tr of lists)
        for (let i = 0; i < tr.length; i += 4) {
          if (tr[i + 3] === 4) continue;
          const x = tr[i] - ox;
          const y = tr[i + 1] - oy;
          if (x < x0 || x > x1 || y < y0 || y > y1) continue;
          const r = 0.12 + tr[i + 2] * 0.055;
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      ctx.fill();
    }
  }

  // One building baked with the fixed oblique lean: south walls, then the roof shifted north.
  flatBuilding(ctx, b, k) {
    if (!b.col) b.col = buildingColours(b);
    const roof = prepRoof(b);
    const he = roof ? Math.max((b.mh || 0) + 0.3, b.h - roof.rh * 0.5) : b.h;
    if (k > 0) {
      if (b.obK !== k) {
        // wall quads of all south-facing edges, split into sunlit and shaded
        const lit = new Path2D();
        const dark = new Path2D();
        const y0 = -k * (b.mh || 0);
        const y1 = -k * he;
        for (const r of b.rings) {
          const n = r.length;
          for (let i = 0; i < n; i += 2) {
            const j = (i + 2) % n;
            const dx = r[j] - r[i];
            const dy = r[j + 1] - r[i + 1];
            if (dx >= 0) continue; // outward normal (dy, -dx) must point south
            const p = dy * SUN.x - dx * SUN.y > 0 ? lit : dark;
            p.moveTo(r[i], r[i + 1] + y0);
            p.lineTo(r[j], r[j + 1] + y0);
            p.lineTo(r[j], r[j + 1] + y1);
            p.lineTo(r[i], r[i + 1] + y1);
            p.closePath();
          }
        }
        b.obLit = lit;
        b.obDark = dark;
        b.obK = k;
      }
      ctx.fillStyle = shade(b.col.wall, 0.95);
      ctx.fill(b.obLit);
      ctx.fillStyle = shade(b.col.wall, 0.7);
      ctx.fill(b.obDark);
      ctx.translate(0, -k * he);
    }
    ctx.fillStyle = roof ? shade(b.col.roof, 0.88) : b.col.roof;
    ctx.fill(b.path);
    if (roof && roof.facets) {
      ctx.fillStyle = shade(b.col.roof, 1.13);
      for (const f of roof.facets) {
        if (f.lit <= 0.05) continue;
        const p = f.p;
        ctx.beginPath();
        ctx.moveTo(p[0], p[1]);
        for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.stroke(b.path);
    if (roof && roof.levels) {
      // a dome: lighter towards the top, which leans a little further north
      for (const [sc, up, tone] of [[0.74, 0.3, 1.05], [0.42, 0.62, 1.24]]) {
        ctx.save();
        ctx.translate(roof.cx * (1 - sc), roof.cy * (1 - sc) - k * roof.rh * up);
        ctx.scale(sc, sc);
        ctx.fillStyle = shade(b.col.roof, tone);
        ctx.fill(b.path);
        ctx.restore();
      }
    }
    if (k > 0) ctx.translate(0, k * he);
  }

  // The buildings of a tile from north to south, so that nearer ones overlap farther ones. The parts
  // of one building stay together, from the ground up: a spire is drawn after the roof it rises from.
  sorted(t) {
    let list = t.cache.bldSorted;
    if (list) return list;
    const south = new Map();
    list = t.bld.filter((b) => !b.hp);
    for (const b of list) {
      const id = b.of || b.id;
      if (!(south.get(id) >= b.lbb[3])) south.set(id, b.lbb[3]);
    }
    for (const b of list) b.sortY = south.get(b.of || b.id);
    list.sort((a, b) => a.sortY - b.sortY || (a.of || a.id) - (b.of || b.id) || (a.mh || 0) - (b.mh || 0) || a.h - b.h);
    return (t.cache.bldSorted = list);
  }

  // Buildings baked into the ground raster for zoomed-out levels. They get the same
  // oblique lean (walls visible on the south side) as the dynamic layer, drawn north to south.
  flatBuildings(ctx, t, o) {
    const { s, view } = o;
    const k = o.oblique || 0;
    const list = this.sorted(t);
    ctx.lineWidth = Math.max(0.3, 0.7 / s);
    ctx.strokeStyle = 'rgba(20,24,34,0.4)';
    for (const b of list) {
      const bb = b.lbb;
      if (bb[2] + 2 < view[0] || bb[0] - 2 > view[2] || bb[3] + 2 < view[1] || bb[1] - k * b.h - 2 > view[3]) continue;
      this.flatBuilding(ctx, b, k);
    }
  }

  // Transparent layer that goes ABOVE vehicles and people at medium zoom: leaning buildings and
  // tree crowns, merged from north to south so nearer things overlap farther ones.
  // Returns the number of things drawn (0 = the tile can be skipped).
  drawOverlay(ctx, t, o) {
    const { s, view } = o;
    const k = o.oblique || 0;
    const list = this.sorted(t);
    let ts = t.cache.treeOrder;
    if (!ts) {
      const n = (t.trees.length + t.treesG.length) / 4;
      const all = new Float32Array(n * 4);
      all.set(t.trees);
      all.set(t.treesG, t.trees.length);
      const idx = new Uint32Array(n);
      for (let i = 0; i < n; i++) idx[i] = i;
      idx.sort((a, b) => all[a * 4 + 1] - all[b * 4 + 1]);
      ts = t.cache.treeOrder = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        const q = idx[i] * 4;
        ts[i * 4] = all[q] - t.ox;
        ts[i * 4 + 1] = all[q + 1] - t.oy;
        ts[i * 4 + 2] = all[q + 2];
        ts[i * 4 + 3] = all[q + 3];
      }
    }
    const atlas = this.tex.treeAtlas;
    const CELL = this.tex.treeCell;
    ctx.lineWidth = Math.max(0.3, 0.7 / s);
    ctx.strokeStyle = 'rgba(20,24,34,0.4)';
    ctx.lineJoin = 'round';
    const x0 = view[0] - 12;
    const x1 = view[2] + 12;
    const y0 = view[1] - 12;
    const y1 = view[3] + 22;
    let bi = 0;
    let ti = 0;
    let count = 0;
    const nb = list.length;
    const nt = ts.length;
    while (bi < nb || ti < nt) {
      if (ti >= nt || (bi < nb && list[bi].sortY <= ts[ti + 1])) {
        const b = list[bi++];
        const bb = b.lbb;
        if (bb[2] + 2 < view[0] || bb[0] - 2 > view[2] || bb[3] + 2 < view[1] || bb[1] - k * b.h - 2 > view[3]) continue;
        this.flatBuilding(ctx, b, k);
        count++;
      } else {
        const x = ts[ti];
        const y = ts[ti + 1];
        const r = ts[ti + 2];
        const type = ts[ti + 3];
        ti += 4;
        if (x < x0 || x > x1 || y < y0 || y > y1) continue;
        const R = r * TREE_SPRITE_SCALE;
        const up = k * TREE_HEIGHT[type] * r * 0.7;
        const variant = Math.abs(Math.floor((x + t.ox) * 7 + (y + t.oy) * 13)) % TREE_VARIANTS;
        ctx.drawImage(atlas, variant * 2 * CELL, type * CELL, CELL, CELL, x - R, y - up - R, R * 2, R * 2);
        count++;
      }
    }
    return count;
  }

  // ------------------------------------------------------------------ low-detail tiles (zoomed out)
  drawLo(ctx, t, o) {
    const { s, L } = o;
    const px = 1 / s;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'butt';
    const canopy = this.canopyPattern(s);
    for (const a of t.areas) {
      const k = a.k;
      if (k === 'water') {
        ctx.fillStyle = C.water;
        ctx.fill(a.path);
        ctx.save();
        ctx.clip(a.path);
        ctx.strokeStyle = 'rgba(150,208,232,0.2)';
        for (const w of [9, 5]) {
          ctx.lineWidth = Math.min(100, Math.max(w * 3, w * px));
          ctx.stroke(a.path);
        }
        ctx.strokeStyle = 'rgba(226,240,232,0.5)';
        ctx.lineWidth = 1.6 * px;
        ctx.stroke(a.path);
        ctx.restore();
        continue;
      }
      if (k === 'shoal') continue;
      ctx.fillStyle = k === 'pitch' ? pitchColour(a) : C[k] || C.land;
      ctx.fill(a.path);
      if (k === 'forest') {
        ctx.fillStyle = canopy;
        ctx.fill(a.path);
      } else if (k === 'farmland' && L >= -2) {
        ctx.fillStyle = this.tex.furrows;
        ctx.fill(a.path);
      }
    }
    for (const l of t.lines) {
      if (l.k === 'stream') {
        ctx.strokeStyle = C.water;
        ctx.lineWidth = Math.max(l.w, 1 * px);
      } else {
        ctx.strokeStyle = l.k === 'pier' ? C.pier : C.rock;
        ctx.lineWidth = Math.max(l.w, 1 * px);
      }
      ctx.stroke(l.path);
    }
    // roads
    const MINPX = { 9: 2.4, 8: 2.1, 7: 1.8, 6: 1.5, 5: 1.25, 4: 0.9, 3: 0.8 };
    ctx.lineCap = 'round';
    if (L >= -2)
      for (const r of t.roads) {
        const rank = RANK[r.k] || 1.5;
        if (rank < 5 || r.br) continue;
        ctx.strokeStyle = rank >= 8 ? C.shoulder : C.curb;
        ctx.lineWidth = Math.max(r.w, (MINPX[rank] || 0.8) * px) + 1.1 * px;
        ctx.stroke(r.path);
      }
    for (const r of t.roads) {
      const rank = RANK[r.k] || 1.5;
      if (r.br) continue;
      if (rank < 5 && L <= -4) ctx.globalAlpha = 0.75;
      ctx.strokeStyle = r.k === 'pedestrian' ? C.pedestrian : rank >= 7 ? C.asphaltMajor : rank >= 5 ? C.asphalt : C.asphaltMinor;
      ctx.lineWidth = Math.max(r.w, (MINPX[rank] || 0.8) * px);
      ctx.stroke(r.path);
      ctx.globalAlpha = 1;
    }
    ctx.lineCap = 'butt';
    const drawRails = (bridge) => {
      for (const r of t.rails) {
        if (!!r.br !== bridge) continue;
        if (r.k === 'tram') {
          ctx.strokeStyle = 'rgba(54,56,62,0.7)';
          ctx.lineWidth = Math.max(0.8, 0.7 * px);
        } else {
          ctx.strokeStyle = C.ballast;
          ctx.lineWidth = Math.max(3.2, 1.6 * px);
          ctx.stroke(r.path);
          ctx.strokeStyle = '#4a4b50';
          ctx.lineWidth = Math.max(1, 0.8 * px);
        }
        ctx.stroke(r.path);
      }
    };
    drawRails(false);
    for (const r of t.roads) {
      if (!r.br) continue;
      const rank = RANK[r.k] || 1.5;
      const w = Math.max(r.w, (MINPX[rank] || 0.8) * px);
      ctx.strokeStyle = C.bridgeCasing;
      ctx.lineWidth = w + 1.2 * px;
      ctx.stroke(r.path);
      ctx.strokeStyle = rank >= 7 ? C.asphaltMajor : C.asphalt;
      ctx.lineWidth = w;
      ctx.stroke(r.path);
    }
    drawRails(true);
    // buildings
    let c = t.cache.lo;
    if (!c) {
      c = t.cache.lo = { buckets: new Map(), all: new Path2D() };
      for (const b of t.bld) {
        const col = buildingColours(b).roof;
        let p = c.buckets.get(col);
        if (!p) {
          p = new Path2D();
          c.buckets.set(col, p);
        }
        p.addPath(b.path);
        c.all.addPath(b.path);
      }
    }
    if (L >= -3) {
      ctx.fillStyle = C.shadow;
      ctx.fill(this.shadowPath(t), 'nonzero');
    }
    if (L >= -1 && o.oblique) {
      this.flatBuildings(ctx, t, o);
      return;
    }
    for (const [col, p] of c.buckets) {
      ctx.fillStyle = col;
      ctx.fill(p);
    }
    if (L >= -2) {
      ctx.strokeStyle = 'rgba(20,24,34,0.4)';
      ctx.lineWidth = 0.6 * px;
      ctx.stroke(c.all);
    }
  }
}
