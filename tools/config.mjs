// Shared configuration for the Tampere map build.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeProjection } from './lib/projection.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');
export const RAW_DIR = path.join(ROOT, 'data', 'raw');
export const PBF_FILE = path.join(RAW_DIR, 'pirkanmaa.osm.pbf');
export const EXTRACT_FILE = path.join(RAW_DIR, 'tampere-extract.ndjson');
export const MAP_DIR = path.join(ROOT, 'map');

// Map origin (0, 0) = Keskustori, the central square of Tampere.
export const ORIGIN_LAT = 61.4981;
export const ORIGIN_LON = 23.761;
export const proj = makeProjection(ORIGIN_LAT, ORIGIN_LON);

// World units are metres. x grows east, y grows south.
export const TILE = 512; // metres per detail tile
export const LO_FACTOR = 4; // one low-detail tile = 4 x 4 detail tiles (2048 m)
// Tile grid: 32 x 28 detail tiles = 16.384 km x 14.336 km.
export const TILES_X = 32;
export const TILES_Y = 28;
export const MIN_X = -15 * TILE; // -7680 m (west edge)
export const MIN_Y = -11 * TILE; // -5632 m (north edge)
export const MAX_X = MIN_X + TILES_X * TILE;
export const MAX_Y = MIN_Y + TILES_Y * TILE;

// Extra margin (metres) of raw data kept around the map so edge features are complete.
export const EXTRACT_MARGIN = 400;

export function lonLatBounds(margin = 0) {
  const xs = [MIN_X - margin, MAX_X + margin];
  const ys = [MIN_Y - margin, MAX_Y + margin];
  let w = Infinity;
  let e = -Infinity;
  let s = Infinity;
  let n = -Infinity;
  for (const x of xs)
    for (const y of ys) {
      const [lon, lat] = proj.inverse(x, y);
      w = Math.min(w, lon);
      e = Math.max(e, lon);
      s = Math.min(s, lat);
      n = Math.max(n, lat);
    }
  return { w, e, s, n };
}
