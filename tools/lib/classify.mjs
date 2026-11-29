// Tag -> map feature classification rules (OpenStreetMap tagging to game map kinds).

export function parseLen(v) {
  if (v == null) return NaN;
  const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*(m|ft|')?\s*$/.exec(String(v));
  if (!m) return NaN;
  let x = parseFloat(m[1].replace(',', '.'));
  if (m[2] === 'ft' || m[2] === "'") x *= 0.3048;
  return x;
}

const NAMED_COLOURS = {
  white: '#f2f0ea', black: '#2b2b2e', grey: '#8f9092', gray: '#8f9092', red: '#a8402f', brown: '#7a5238',
  yellow: '#e0c56e', green: '#5f8a5a', blue: '#5b7fa6', beige: '#d9caa5', orange: '#d08a45', pink: '#d9a3a8',
  silver: '#b9bcc0', darkgray: '#55575b', darkgrey: '#55575b', lightgrey: '#c5c6c8', lightgray: '#c5c6c8',
  maroon: '#6e2b26', tan: '#c8a97e', ivory: '#ece7d6', cream: '#ebe2c4', darkred: '#7a2a22', lightblue: '#a9c3d6',
  darkgreen: '#3f6142', darkbrown: '#54382a', lightbrown: '#a98562', lightyellow: '#ecdfa6', turquoise: '#5fa7a3',
  gold: '#c9a548', purple: '#7b5a8c', copper: '#6fa58f', darkblue: '#34506e', lightgreen: '#a5c79b', olive: '#7b7a47',
  salmon: '#d99a84', khaki: '#c4b98a', sienna: '#96573c', firebrick: '#a13a2c', gainsboro: '#d5d5d5', peru: '#b98250',
};

export function normColour(v) {
  if (!v) return null;
  v = String(v).trim().toLowerCase().replace(/\s|_|-/g, '');
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  if (/^#[0-9a-f]{3}$/.test(v)) return '#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3];
  return NAMED_COLOURS[v] || null;
}

// ---------------------------------------------------------------- areas
// z: 0 = land-use zone, 1 = natural/green cover, 2 = water, 3+ = built surfaces on top
export function classifyArea(t) {
  const nat = t.natural;
  const lu = t.landuse;
  const le = t.leisure;
  const am = t.amenity;
  const mm = t.man_made;
  const ww = t.waterway;
  if (nat === 'water' || ww === 'riverbank' || ww === 'dock' || lu === 'basin' || lu === 'reservoir') {
    if (t.covered === 'yes' || t.location === 'underground' || t.tunnel) return null;
    return { k: 'water', z: 2, sub: t.water || (lu ? 'basin' : undefined) };
  }
  if (le === 'swimming_pool') {
    if (t.indoor === 'yes' || t.location === 'indoor' || t.covered === 'yes') return null;
    return { k: 'pool', z: 3.4 };
  }
  if (am === 'fountain') return { k: 'fountain', z: 3.4 };
  if (nat === 'wood' || lu === 'forest' || nat === 'wood;scrub') return { k: 'forest', z: 1, lt: t.leaf_type };
  if (nat === 'scrub' || nat === 'shrubbery') return { k: 'scrub', z: 1 };
  if (nat === 'heath') return { k: 'heath', z: 1 };
  if (nat === 'grassland' || lu === 'grass' || lu === 'village_green' || lu === 'greenfield') return { k: 'grass', z: 1 };
  if (lu === 'meadow') return { k: 'meadow', z: 1 };
  if (lu === 'flowerbed') return { k: 'flowerbed', z: 3 };
  if (lu === 'farmland' || lu === 'orchard' || lu === 'plant_nursery' || lu === 'animal_keeping') return { k: 'farmland', z: 1 };
  if (lu === 'farmyard') return { k: 'farmyard', z: 0 };
  if (nat === 'wetland') return { k: 'wetland', z: 1, sub: t.wetland };
  if (nat === 'bare_rock' || nat === 'scree' || nat === 'shingle' || nat === 'blockfield' || nat === 'rock') return { k: 'rock', z: 1 };
  if (nat === 'sand') return { k: 'sand', z: 1 };
  if (nat === 'beach') return { k: 'beach', z: 1 };
  if (nat === 'reef' || nat === 'shoal') return { k: 'shoal', z: 2.5 };
  if (le === 'park') return { k: 'park', z: 1 };
  if (le === 'garden') return { k: 'garden', z: 1 };
  if (le === 'dog_park') return { k: 'dogpark', z: 1 };
  if (le === 'playground') return { k: 'playground', z: 3 };
  if (le === 'pitch') return { k: 'pitch', z: 3.1, sp: t.sport, sf: t.surface };
  if (le === 'track') return { k: 'track', z: 3, sp: t.sport, sf: t.surface };
  if (le === 'ice_rink' && !t.building) return { k: 'pitch', z: 3.1, sp: 'ice_hockey' };
  if (le === 'miniature_golf') return { k: 'pitch', z: 3.1, sp: 'minigolf' };
  if (le === 'golf_course') return { k: 'golf', z: 1 };
  if (le === 'sports_centre' || le === 'stadium') return { k: 'sports', z: 0 };
  if (le === 'recreation_ground' || lu === 'recreation_ground') return { k: 'recreation', z: 1 };
  if (lu === 'cemetery' || am === 'grave_yard') return { k: 'cemetery', z: 1 };
  if (lu === 'allotments') return { k: 'allotments', z: 1 };
  if (lu === 'residential') return { k: 'residential', z: 0 };
  if (lu === 'commercial') return { k: 'commercial', z: 0 };
  if (lu === 'retail') return { k: 'retail', z: 0 };
  if (lu === 'industrial') return { k: 'industrial', z: 0 };
  if (lu === 'railway') return { k: 'railyard', z: 0 };
  if (lu === 'construction' || lu === 'brownfield') return { k: 'construction', z: 0 };
  if (lu === 'military') return { k: 'military', z: 0 };
  if (lu === 'quarry' || lu === 'landfill') return { k: 'quarry', z: 0 };
  if (lu === 'garages') return { k: 'paved', z: 0 };
  if (lu === 'religious' || lu === 'education' || lu === 'civil') return { k: 'institution', z: 0 };
  if (am === 'school' || am === 'kindergarten' || am === 'university' || am === 'college' || am === 'hospital') return { k: 'institution', z: 0 };
  if (am === 'parking') {
    const p = t.parking;
    if (p === 'underground' || p === 'multi-storey' || p === 'rooftop' || t.location === 'underground' || +t.layer < 0 || +t.level < 0) return null;
    return { k: 'parking', z: 3, sf: t.surface };
  }
  if (am === 'parking_space') {
    if (t.parking === 'underground' || t.parking === 'multi-storey' || t.location === 'underground' || +t.layer < 0 || +t.level < 0 || +t.level > 0) return null;
    return { k: 'pspace', z: 3.05 };
  }
  if (am === 'marketplace' || am === 'bus_station') return { k: 'plaza', z: 3, sf: t.surface };
  if (t.place === 'square') return { k: 'plaza', z: 3, sf: t.surface };
  if (t.railway === 'platform' || t.public_transport === 'platform') {
    if (+t.layer < 0 || t.tunnel || t.location === 'underground') return null;
    return { k: 'platform', z: 3.2 };
  }
  if (mm === 'pier') return { k: 'pier', z: 3.3 };
  if (mm === 'bridge') return { k: 'bridge', z: 3.3 };
  if (mm === 'breakwater' || mm === 'groyne') return { k: 'rock', z: 3.3 };
  if (t.tourism === 'theme_park' || t.tourism === 'zoo') return { k: 'themepark', z: 0 };
  if (t.power === 'substation') return { k: 'substation', z: 0.5 };
  return null;
}

// ---------------------------------------------------------------- buildings
const BK = {
  detached: 'house', house: 'house', semidetached_house: 'house', bungalow: 'house', cabin: 'house', farm: 'house',
  allotment_house: 'cottage', hut: 'shed', shed: 'shed', minor: 'shed', farm_auxiliary: 'shed', barn: 'shed',
  garage: 'garage', garages: 'garage', carport: 'canopy', roof: 'canopy',
  terrace: 'terrace', apartments: 'apartments', dormitory: 'apartments', residential: 'apartments',
  hotel: 'commercial', commercial: 'commercial', retail: 'commercial', office: 'commercial', supermarket: 'commercial',
  kiosk: 'kiosk', industrial: 'industrial', warehouse: 'industrial', hangar: 'industrial', manufacture: 'industrial',
  school: 'public', kindergarten: 'public', university: 'public', college: 'public', hospital: 'public', civic: 'public',
  public: 'public', government: 'public', fire_station: 'public', train_station: 'public', sports_hall: 'public',
  sports_centre: 'public', stadium: 'public', grandstand: 'public', museum: 'public', library: 'public', theatre: 'public',
  church: 'church', chapel: 'church', cathedral: 'church', religious: 'church',
  service: 'utility', transformer_tower: 'utility', toilets: 'utility', stairwell: 'utility', bunker: 'utility',
  construction: 'construction', parking: 'parking', bridge: 'bridge', greenhouse: 'greenhouse', ruins: 'ruins',
  tower: 'tower', water_tower: 'tower', chimney: 'tower', silo: 'industrial', storage_tank: 'industrial',
};

export function buildingKind(t) {
  const b = t.building && t.building !== 'yes' ? t.building : t['building:part'];
  if (t.amenity === 'place_of_worship') return 'church';
  if (t.man_made === 'tower' || t.man_made === 'water_tower' || t.man_made === 'chimney') return 'tower';
  return BK[b] || 'yes';
}

export function buildingProps(t) {
  const o = {};
  const h = parseLen(t.height);
  if (h > 0 && h < 400) o.h = h;
  const lv = parseFloat(t['building:levels']);
  if (lv > 0 && lv < 80) o.lv = lv;
  const rl = parseFloat(t['roof:levels']);
  if (rl > 0 && rl < 10) o.rl = rl;
  const mh = parseLen(t.min_height);
  if (mh > 0) o.mh = mh;
  else {
    const ml = parseFloat(t['building:min_level']);
    if (ml > 0) o.mh = ml * 3.1;
  }
  if (t['roof:shape']) o.rs = t['roof:shape'];
  const rh = parseLen(t['roof:height']);
  if (rh > 0 && rh < 120) o.rh = rh;
  if (t['roof:orientation'] === 'across') o.ro = 1;
  // which way a one-plane roof falls, as a compass bearing
  const rd = parseFloat(t['roof:direction']);
  if (isFinite(rd)) o.rd = Math.round(((rd % 360) + 360) % 360);
  const c = normColour(t['building:colour'] || t['building:color']);
  if (c) o.c = c;
  const rc = normColour(t['roof:colour'] || t['roof:color']);
  if (rc) o.rc = rc;
  if (t['building:material']) o.m = t['building:material'];
  if (t['roof:material']) o.rm = t['roof:material'];
  if (t.name) o.n = t.name;
  const yr = /^(\d{4})/.exec(t.start_date || '');
  if (yr) o.yr = +yr[1];
  return o;
}

// ---------------------------------------------------------------- roads
export const CAR_CLASSES = new Set([
  'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service',
  'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'raceway', 'busway', 'road',
]);
const LANE_W = {
  motorway: 3.6, trunk: 3.5, primary: 3.4, secondary: 3.3, tertiary: 3.2, motorway_link: 3.6, trunk_link: 3.5,
  primary_link: 3.2, secondary_link: 3.2, tertiary_link: 3.2,
};
// what a big road has beside its lanes (both sides together)
const SHOULDER = { motorway: 2.2, trunk: 2.2, motorway_link: 1.6, trunk_link: 1.6, primary_link: 1.2, secondary_link: 1.2, tertiary_link: 1.2, primary: 0.6, secondary: 0.6, tertiary: 0.6 };
const DEF_W = {
  motorway: 9.2, motorway_link: 5.5, trunk: 8, trunk_link: 5.2, primary: 7.5, primary_link: 4.8, secondary: 7,
  secondary_link: 4.6, tertiary: 6.5, tertiary_link: 4.4, unclassified: 5.6, residential: 5.6, living_street: 4.6,
  service: 3.8, pedestrian: 5, track: 2.8, cycleway: 3, footway: 2, path: 1.1, steps: 2.2, bridleway: 2, raceway: 8,
  construction: 6, busway: 3.6, road: 5,
};

export const laneWidth = (k) => LANE_W[k] || 3.1;
// lanes a road has when nothing says otherwise
export const defaultLanes = (k, ow) => (ow ? (k === 'motorway' ? 2 : 1) : 2);

// Width of the roadway of a car road with `ln` lanes. Big roads are as wide as their lanes; a street is
// as wide as streets are, however its one or two lanes happen to be tagged, and grows only beyond that.
export function roadWidth(k, ln, ow, sv) {
  if (k in SHOULDER) return ln * LANE_W[k] + SHOULDER[k];
  let base = DEF_W[k] || 5;
  if (k === 'raceway') return base;
  if (k === 'service') base = sv === 'parking_aisle' ? 5.2 : sv === 'driveway' ? 3 : sv === 'alley' ? 3.4 : base;
  else if (ow && (k === 'residential' || k === 'unclassified')) base *= 0.82;
  const fits = ow ? 1 : 2;
  if (ln < fits) return Math.min(base, 4.2); // a single-track road used both ways
  return base + (ln - fits) * laneWidth(k);
}
// A width tag is believed when it is in the range such a road could have.
export function widthTagOk(wd, model, ln) {
  return wd > 0 && wd >= model * 0.55 && wd <= model * 1.6 && (!ln || wd >= ln * 2.4);
}

export function surfaceClass(s, k) {
  if (!s) {
    if (k === 'path' || k === 'bridleway') return 'd';
    if (k === 'track') return 'g';
    if (k === 'pedestrian') return 'p';
    if (k === 'construction') return 'g';
    return 'a';
  }
  s = s.split(';')[0];
  switch (s) {
    case 'asphalt': case 'concrete': case 'paved': case 'concrete:plates': case 'concrete:lanes': case 'chipseal':
      return 'a';
    case 'paving_stones': case 'bricks': case 'tiiliskivet': case 'grass_paver':
      return 'p';
    case 'sett': case 'cobblestone': case 'unhewn_cobblestone':
      return 'c';
    case 'compacted': case 'fine_gravel': case 'gravel': case 'pebblestone': case 'unpaved':
      return 'g';
    case 'wood': case 'metal': case 'metal_grid': case 'plywood':
      return 'w';
    case 'tartan': case 'rubber': case 'artificial_turf': case 'synthetic':
      return 'r';
    default:
      return 'd';
  }
}

export function roadInfo(t) {
  let k = t.highway;
  if (!k) return null;
  if (k === 'proposed' || k === 'corridor' || k === 'elevator' || k === 'rest_area' || k === 'services' || k === 'bus_stop' || k === 'platform' || k === 'crossing') return null;
  if (t.indoor === 'yes' || t.location === 'indoor') return null;
  if (k === 'construction') {
    const c = t.construction;
    if (c && c !== 'yes' && !CAR_CLASSES.has(c)) return null; // paths under construction: skip
  }
  const car = CAR_CLASSES.has(k);
  const o = { k };
  const ow = t.oneway;
  if (ow === 'yes' || ow === '1' || ow === 'true' || (k === 'motorway' && ow !== 'no') || t.junction === 'roundabout') o.ow = 1;
  else if (ow === '-1') o.ow = -1;
  if (t.junction === 'roundabout') o.rb = 1;
  const lanes = parseInt(t.lanes, 10);
  if (lanes > 0 && lanes < 12 && car) o.ln = lanes;
  let w = parseLen(t.width);
  if (!(w > 0.4 && w < 45)) w = NaN;
  if (car) {
    // first guess; the lane plan (lanes.mjs) settles lanes and width from the road as a whole
    const model = roadWidth(k, o.ln || defaultLanes(k, o.ow), o.ow, t.service);
    const num = (v) => (parseInt(v, 10) > 0 ? parseInt(v, 10) : undefined);
    o.tg = { wd: w || undefined, f: num(t['lanes:forward']), b: num(t['lanes:backward']), tl: t['turn:lanes'], tf: t['turn:lanes:forward'], tb: t['turn:lanes:backward'] };
    if (!widthTagOk(w, model, o.ln)) w = model;
  } else if (!w) {
    w = DEF_W[k] || 2;
    if (k === 'footway' && t.footway === 'sidewalk') w = 2.2;
    if (k === 'path' && /asphalt|paved|paving_stones|compacted|fine_gravel/.test(t.surface || '')) w = 1.8;
  }
  o.w = Math.round(w * 10) / 10;
  if (t.name) o.n = t.name;
  if (t.ref && (k === 'motorway' || k === 'trunk' || k === 'primary')) o.ref = t.ref;
  if (t.bridge && t.bridge !== 'no') o.br = 1;
  if (t.tunnel && t.tunnel !== 'no') o.tn = t.tunnel === 'building_passage' ? 2 : 1;
  if (t.covered === 'yes' && !o.tn) o.tn = 2;
  const ly = parseInt(t.layer, 10);
  if (ly) o.ly = ly;
  const sf = surfaceClass(t.surface, k);
  if (sf !== 'a') o.sf = sf;
  const ms = parseInt(t.maxspeed, 10);
  if (ms > 0) o.ms = ms;
  if (t.service) o.sv = t.service;
  if (t.lit === 'yes') o.lit = 1;
  if (t.footway === 'sidewalk' || t.footway === 'crossing') o.fw = t.footway === 'crossing' ? 'x' : 's';
  if (t.cycleway === 'crossing') o.fw = 'x';
  if (t.access === 'private' || t.access === 'no') o.ac = 0;
  if (k === 'construction') o.cn = t.construction || 'yes';
  if (t.sidewalk === 'both' || t.sidewalk === 'left' || t.sidewalk === 'right' || t.sidewalk === 'yes') o.sw = t.sidewalk[0];
  if (t.segregated === 'yes') o.sg = 1;
  return o;
}

export function railInfo(t) {
  const k = t.railway;
  if (k !== 'rail' && k !== 'tram' && k !== 'light_rail' && k !== 'miniature' && k !== 'narrow_gauge') return null;
  const o = { k: k === 'light_rail' ? 'tram' : k };
  if (t.bridge && t.bridge !== 'no') o.br = 1;
  if (t.tunnel && t.tunnel !== 'no') o.tn = 1;
  const ly = parseInt(t.layer, 10);
  if (ly) o.ly = ly;
  if (t.service) o.sv = t.service;
  if (t.oneway === 'yes') o.ow = 1;
  if (t.embedded === 'yes' || t['railway:track_surface'] || t.surface) o.em = 1;
  return o;
}

// Notable-place heuristics for landmarks.json
export function landmarkKind(t) {
  if (!t.name) return null;
  if (t.tourism === 'attraction' || t.tourism === 'museum' || t.tourism === 'theme_park' || t.tourism === 'viewpoint' || t.tourism === 'zoo' || t.tourism === 'aquarium') return t.tourism;
  if (t.amenity === 'place_of_worship') return 'church';
  if (t.amenity === 'theatre' || t.amenity === 'library' || t.amenity === 'university' || t.amenity === 'hospital' || t.amenity === 'townhall' || t.amenity === 'cinema' || t.amenity === 'arts_centre' || t.amenity === 'events_venue' || t.amenity === 'bus_station' || t.amenity === 'marketplace') return t.amenity;
  if (t.leisure === 'stadium' || t.leisure === 'sports_centre' || t.leisure === 'ice_rink' || t.leisure === 'water_park') return t.leisure;
  if (t.railway === 'station') return 'station';
  if (t.shop === 'mall' || t.shop === 'department_store') return 'mall';
  if (t.historic && t.historic !== 'memorial' && t.historic !== 'boundary_stone') return 'historic';
  if (t.man_made === 'tower' || t.man_made === 'water_tower') return 'tower';
  if (t.wikidata || t.wikipedia) return 'notable';
  return null;
}
