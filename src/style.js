// Visual style: palette and colour helpers shared by the ground baker and the 3D-ish building layer.

export const SUN = { x: -0.76, y: 0.65 }; // unit vector pointing TOWARDS the sun (south-west)
export const SHADOW = { x: 0.42, y: -0.36 }; // ground shadow offset per metre of height (falls north-east)

export const C = {
  land: '#c5cba6',
  // zones
  residential: '#c4cfa0', institution: '#c9d2a8', commercial: '#cdc9bc', retail: '#cfc9ba', industrial: '#bfbcb1',
  railyard: '#b1aca2', construction: '#c8b896', military: '#bcc3a0', quarry: '#bdb6a6', farmyard: '#cbc7a2',
  themepark: '#d2ccba', sports: '#b4cf8e', paved: '#aeaeaa', substation: '#b9b6ac', allotments: '#b7cf94',
  // green
  grass: '#a7c878', park: '#9cc670', garden: '#a0c877', recreation: '#a3c676', meadow: '#b6ca82', farmland: '#d2ca88',
  golf: '#98cb76', dogpark: '#b2c486', forest: '#6c9856', scrub: '#8fb26b', heath: '#a5b07a', wetland: '#97b497',
  cemetery: '#a0bf87', flowerbed: '#8a6f55',
  // bare
  rock: '#b4b2a8', sand: '#e2d5a4', beach: '#e6d9a8',
  // water
  water: '#4b8dc0', waterDeep: '#3f7fb4', waterShallow: '#86bfdc', shore: '#b9dbe6', shoal: '#74b4d2', pool: '#6ec9e2', fountain: '#7cc4de',
  // built surfaces
  parking: '#96989a', pspaceLine: '#e9e9e4', plaza: '#cdc5b6', platform: '#c2bfb8', pier: '#b7986a', bridge: '#b7b5ae',
  dam: '#aaa8a2', playground: '#dcc898', track: '#c3664d',
  pitch: '#7db864', pitchLine: '#f3f5ee',
  // roads
  curb: '#bcbab3', shoulder: '#9d9c95', asphaltMajor: '#5d6066', asphalt: '#666a70', asphaltMinor: '#6e7177', service: '#7c7e82',
  aisle: '#84868a', footway: '#aeada8', cycleway: '#b3aca2', gravel: '#c9bb9a', dirt: '#b6a077', stone: '#cbc1ae',
  cobble: '#a59d91', wood: '#b7986a', steps: '#a9a59c', rubber: '#c3664d', marking: '#f2f2ea', pedestrian: '#d2c9b8',
  bridgeCasing: '#55565a', tunnel: '#8d8f93',
  // rail
  ballast: '#a29b90', sleeper: '#6c6055', rail: '#3f4045', tramBed: '#8f8f8a',
  // misc
  shadow: 'rgba(16,20,42,0.30)', treeShadow: 'rgba(14,26,30,0.26)', fence: '#6f6b62', hedge: '#5d8e4a', wall: '#8e897f',
  cliff: '#7a7164',
};

// Pitch surface by sport
export function pitchColour(a) {
  const sp = a.sp || '';
  if (a.sf === 'r') return sp === 'tennis' || sp === 'padel' ? '#4f86a8' : '#5c9f58';
  if (sp === 'tennis') return '#bf6a50';
  if (sp === 'basketball' || sp === 'skateboard' || sp === 'multi' || sp === 'streetball') return '#a5a39c';
  if (sp === 'beachvolleyball' || sp === 'volleyball' || sp === 'equestrian' || sp === 'pesäpallo') return '#e0d2a2';
  if (sp === 'ice_hockey' || sp === 'ice_skating') return '#cfd4d8';
  if (sp === 'athletics' || sp === 'running') return '#c3664d';
  if (sp === 'padel') return '#4f86a8';
  if (sp === 'minigolf') return '#6fae6a';
  return C.pitch;
}

// ---------------------------------------------------------------- colour maths
const hexCache = new Map();
export function hexToRgb(hex) {
  let v = hexCache.get(hex);
  if (!v) {
    const n = parseInt(hex.slice(1), 16);
    v = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    hexCache.set(hex, v);
  }
  return v;
}
const shadeCache = new Map();
// multiply a hex colour by f (f > 1 lightens towards white)
export function shade(hex, f) {
  const key = hex + '|' + Math.round(f * 50);
  let s = shadeCache.get(key);
  if (s) return s;
  const [r, g, b] = hexToRgb(hex);
  const m = (c) => {
    const v = f <= 1 ? c * f : c + (255 - c) * Math.min(1, f - 1);
    return Math.max(0, Math.min(255, Math.round(v)));
  };
  s = `rgb(${m(r)},${m(g)},${m(b)})`;
  shadeCache.set(key, s);
  return s;
}
export function mix(hexA, hexB, t) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const h = (i) => Math.round(a[i] + (b[i] - a[i]) * t).toString(16).padStart(2, '0');
  return '#' + h(0) + h(1) + h(2);
}

export function hash01(id, seed = 0) {
  let h = (Math.imul((Math.abs(id) % 2147483647) | 0, 374761393) + Math.imul(seed | 0, 668265263) + (Math.floor(Math.abs(id) / 2147483647) | 0) * 97) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// ---------------------------------------------------------------- building palettes
const WALLS = {
  house: ['#e9e4d8', '#e4d08e', '#a23d2f', '#aebcc4', '#b9c7a6', '#b3aea5', '#8d6c50', '#d9c7a8', '#ded9cd', '#c98f6a', '#6f8296', '#e8dcb0'],
  cottage: ['#a23d2f', '#e4d08e', '#b9c7a6', '#8d6c50', '#e9e4d8', '#6b8f73'],
  terrace: ['#e3ddd0', '#d9c9a3', '#b8644a', '#c9c4ba', '#a9b4b8', '#e0cf9a'],
  apartments: ['#dcd5c6', '#cdb67e', '#ad5e47', '#d9d9d4', '#bdb8ae', '#e2d2a8', '#b9a48a', '#c4ccd0', '#9a5a48', '#e6e0d2'],
  commercial: ['#d5d7d8', '#c1c5c8', '#b8b2a6', '#9fa9b0', '#e0ddd4', '#8e98a2', '#cfc3ae'],
  industrial: ['#b9bdc0', '#a9aeb0', '#c8c2b4', '#9ea6ad', '#a65a45', '#d2d0c8', '#8c9399'],
  public: ['#dcd3bf', '#c9b48a', '#b0624b', '#d6d6d0', '#c2bcae', '#e3dccb'],
  church: ['#a8573f', '#cfc8b8', '#e6e0d0', '#8f9090'],
  shed: ['#8d6c50', '#a23d2f', '#b3aea5', '#6f6a62', '#c9c2b2', '#e4d08e'],
  garage: ['#c9c4ba', '#b3aea5', '#a23d2f', '#e3ddd0', '#8d6c50', '#9a9a96'],
  block: ['#d2cfc6', '#bdb8ae', '#c9b48a', '#aab0b4', '#b0624b', '#dcd5c6'],
  utility: ['#b0aea8', '#9a9a96', '#c2bcae'],
  kiosk: ['#d9d2c0', '#c2c6c8'],
  parking: ['#b4b4b0', '#a2a4a6'],
  tower: ['#b9bbbd', '#a8573f', '#d5d2c8'],
  greenhouse: ['#d6e4e2'],
  canopy: ['#8f9498', '#a7abae'],
  bridge: ['#a9a9a5'],
  construction: ['#c2b8a0'],
  ruins: ['#9b968c'],
};
const ROOFS = {
  house: ['#4b4e54', '#8b4a39', '#39393d', '#5b6a59', '#6a4939', '#7a2f28', '#565a61', '#9a5a44', '#2f3236'],
  cottage: ['#4b4e54', '#6a4939', '#39393d', '#8b4a39'],
  terrace: ['#4b4e54', '#8b4a39', '#39393d', '#6a4939', '#565a61'],
  apartments: ['#8f8f8a', '#7c7e80', '#5a5d62', '#9a958a', '#6f7276', '#8a4a3b', '#a39f96'],
  commercial: ['#9a9c9c', '#85888a', '#a8a59c', '#74787c', '#b0b2b2'],
  industrial: ['#a7acaf', '#93989b', '#b6b4ac', '#80868b', '#9aa3aa', '#c0c2c2'],
  public: ['#7e8284', '#8f8f8a', '#6f9b8a', '#8b4a39', '#5a5d62'],
  church: ['#6fa18c', '#8b4a39', '#4b4e54', '#6fa18c'],
  shed: ['#4b4e54', '#6a4939', '#39393d', '#7a7d80', '#8b4a39'],
  garage: ['#4b4e54', '#7a7d80', '#39393d', '#8b4a39', '#93989b'],
  block: ['#8f8f8a', '#7c7e80', '#9a958a', '#6f7276', '#a39f96'],
  utility: ['#7a7d80', '#5a5d62'],
  kiosk: ['#6f7276', '#8b4a39'],
  parking: ['#8e9092'],
  tower: ['#7e8284', '#6fa18c'],
  greenhouse: ['#cfe3e4'],
  canopy: ['#b9bdc0', '#a3a8ab', '#c9c6ba'],
  bridge: ['#b7b5ae'],
  construction: ['#b0a58c'],
  ruins: ['#8b867c'],
};
const MATERIAL_WALL = { brick: '#a65a45', wood: null, concrete: '#c9c8c2', glass: '#9fb7c6', stone: '#a8a59c', plaster: null, metal: '#aeb4b8', masonry: '#b9b2a4', steel: '#a4abb1', sandstone: '#d4bd90', timber_framing: '#d9cdb4', granite: '#9c9896', limestone: '#d3ccb8' };
const ROOF_MATERIAL = { copper: '#6fa18c', roof_tiles: '#9a4a38', tile: '#9a4a38', metal: '#7d8388', glass: '#a9c6d2', grass: '#7fae62', tar_paper: '#3e4044', concrete: '#a3a39e', gravel: '#9b978d', slate: '#50545b', eternit: '#6f7276', zinc: '#8d959b' };

// Hand-picked looks for well-known Tampere buildings (matched by name substring, lower case).
const NAMED = [
  ['tuomiokirkko', { c: '#8b8c8a', rc: '#a9503a' }],
  ['aleksanterin kirkko', { c: '#a85840', rc: '#6fa18c' }],
  ['kalevan kirkko', { c: '#e5dfcf', rc: '#cfcabb' }],
  ['ortodoksinen kirkko', { c: '#a85840', rc: '#5f9a8a' }],
  ['finlaysonin kirkko', { c: '#a85840', rc: '#4b4e54' }],
  ['vanha kirkko', { c: '#e2c36a', rc: '#3c3d41' }],
  ['messukylän vanha kirkko', { c: '#a9a59b', rc: '#3c3d41' }],
  ['näsinneula', { c: '#d9dbdc', rc: '#c8ccd0' }],
  ['tampere-talo', { c: '#eeede8', rc: '#d9d9d4' }],
  ['nokia arena', { c: '#3d4046', rc: '#55585e' }],
  ['raatihuone', { c: '#e7dcc0', rc: '#6fa18c' }],
  ['rautatieasema', { c: '#a2573f', rc: '#6f7276' }],
  ['metso', { c: '#cfc8b4', rc: '#6fa18c' }],
  ['pyynikin näkötorni', { c: '#a05a48', rc: '#6f7276' }],
  ['haulitorni', { c: '#a65a45', rc: '#55585e' }],
  ['vapriikki', { c: '#a65a45', rc: '#6f7276' }],
  ['plevna', { c: '#a65a45', rc: '#5a5d62' }],
  ['finlayson', { c: '#a65a45', rc: '#62656a' }],
  ['tampella', { c: '#a65a45', rc: '#62656a' }],
  ['frenckell', { c: '#a65a45', rc: '#62656a' }],
  ['kehräsaari', { c: '#a65a45', rc: '#5a5d62' }],
  ['torni', { c: '#4a4f58', rc: '#3a3d44' }],
  ['koskikeskus', { c: '#c9c2b0', rc: '#8f8f8a' }],
  ['ratina', { c: '#c2c6c9', rc: '#9a9ea2' }],
  ['tullikamari', { c: '#c9a04a', rc: '#5a5d62' }],
  ['tampereen teatteri', { c: '#e3d9c0', rc: '#6fa18c' }],
  ['työväen teatteri', { c: '#d9d5cb', rc: '#7c7e80' }],
  ['näsilinna', { c: '#e6dccb', rc: '#55585e' }],
  ['vesitorni', { c: '#dcdad2', rc: '#b9b7ae' }],
  ['stockmann', { c: '#d9d2c2', rc: '#7c7e80' }],
  ['sokos', { c: '#c9c9c4', rc: '#7c7e80' }],
];

const pick = (arr, id, seed) => arr[Math.floor(hash01(id, seed) * arr.length) % arr.length];

// Resolve wall + roof colour for a building record from the tile data.
// Looks that colour does not cover, by name: win = what the walls show ('church' tall windows, 'slit'
// narrow ones from floor to roof, 'none'), bay = metres between them, rs = roof shape to use instead.
const LOOKS = [
  ['kalevan kirkko', { win: 'slit', bay: 3.4 }],
  ['näsinneula', { win: 'none' }],
  ['hotel torni', { rs: 'flat' }],
];
const NO_LOOK = {};
export function buildingLook(b) {
  if (b.look) return b.look;
  let look = NO_LOOK;
  const name = b.n || b.pn;
  if (name) {
    const n = name.toLowerCase();
    for (const [key, v] of LOOKS)
      if (n.includes(key)) {
        look = v;
        break;
      }
  }
  b.look = look;
  return look;
}

export function buildingColours(b) {
  let wall = b.c || null;
  let roof = b.rc || null;
  const name = b.n || b.pn;
  if (name) {
    const n = name.toLowerCase();
    for (const [key, v] of NAMED)
      if (n.includes(key)) {
        if (!b.c) wall = v.c;
        if (!b.rc) roof = v.rc;
        break;
      }
  }
  const k = WALLS[b.k] ? b.k : 'block';
  // semi-detached parts and building parts share the look of the whole building
  const seedId = b.of || b.id;
  if (!wall) {
    wall = (b.m && MATERIAL_WALL[b.m]) || null;
    if (!wall) {
      if (b.yr && b.yr < 1935 && (k === 'industrial' || k === 'block' || k === 'commercial')) wall = '#a65a45';
      else wall = pick(WALLS[k], seedId, 1);
    }
  }
  if (!roof) {
    roof = (b.rm && ROOF_MATERIAL[b.rm]) || pick(ROOFS[k] || ROOFS.block, seedId, 2);
  }
  return { wall, roof };
}

export const WINDOW = '#3d4a5c';
export const WINDOW_LIT = '#5b6f86';
