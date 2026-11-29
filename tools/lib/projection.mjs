// Local transverse Mercator projection (GRS80 ellipsoid, Krueger series as in JHS 154).
// Central meridian runs through the map origin, scale factor 1, so map units are true metres
// and north is straight up. Output: x east, y SOUTH (screen style), origin at (lat0, lon0).

const A = 6378137;
const F = 1 / 298.257222101;
const N_ = F / (2 - F);
const A1 = (A / (1 + N_)) * (1 + (N_ * N_) / 4 + (N_ ** 4) / 64);
const E = Math.sqrt(2 * F - F * F);

const H1P = N_ / 2 - (2 / 3) * N_ ** 2 + (5 / 16) * N_ ** 3 + (41 / 180) * N_ ** 4;
const H2P = (13 / 48) * N_ ** 2 - (3 / 5) * N_ ** 3 + (557 / 1440) * N_ ** 4;
const H3P = (61 / 240) * N_ ** 3 - (103 / 140) * N_ ** 4;
const H4P = (49561 / 161280) * N_ ** 4;

const H1 = N_ / 2 - (2 / 3) * N_ ** 2 + (37 / 96) * N_ ** 3 - (1 / 360) * N_ ** 4;
const H2 = (1 / 48) * N_ ** 2 + (1 / 15) * N_ ** 3 - (437 / 1440) * N_ ** 4;
const H3 = (17 / 480) * N_ ** 3 - (37 / 840) * N_ ** 4;
const H4 = (4397 / 161280) * N_ ** 4;

const RAD = Math.PI / 180;

function rawForward(lat, lon, lon0) {
  const phi = lat * RAD;
  const l = (lon - lon0) * RAD;
  const Q = Math.asinh(Math.tan(phi)) - E * Math.atanh(E * Math.sin(phi));
  const beta = Math.atan(Math.sinh(Q));
  const etaP = Math.atanh(Math.cos(beta) * Math.sin(l));
  const xiP = Math.asin(Math.sin(beta) * Math.cosh(etaP));
  const xi =
    xiP +
    H1P * Math.sin(2 * xiP) * Math.cosh(2 * etaP) +
    H2P * Math.sin(4 * xiP) * Math.cosh(4 * etaP) +
    H3P * Math.sin(6 * xiP) * Math.cosh(6 * etaP) +
    H4P * Math.sin(8 * xiP) * Math.cosh(8 * etaP);
  const eta =
    etaP +
    H1P * Math.cos(2 * xiP) * Math.sinh(2 * etaP) +
    H2P * Math.cos(4 * xiP) * Math.sinh(4 * etaP) +
    H3P * Math.cos(6 * xiP) * Math.sinh(6 * etaP) +
    H4P * Math.cos(8 * xiP) * Math.sinh(8 * etaP);
  return [A1 * eta, A1 * xi];
}

export function makeProjection(lat0, lon0) {
  const n0 = rawForward(lat0, lon0, lon0)[1];
  return {
    lat0,
    lon0,
    // lon/lat degrees -> [x, y] metres (y grows south)
    forward(lon, lat) {
      const [e, n] = rawForward(lat, lon, lon0);
      return [e, -(n - n0)];
    },
    // [x, y] metres -> [lon, lat] degrees
    inverse(x, y) {
      const xi = (n0 - y) / A1;
      const eta = x / A1;
      const xiP =
        xi -
        H1 * Math.sin(2 * xi) * Math.cosh(2 * eta) -
        H2 * Math.sin(4 * xi) * Math.cosh(4 * eta) -
        H3 * Math.sin(6 * xi) * Math.cosh(6 * eta) -
        H4 * Math.sin(8 * xi) * Math.cosh(8 * eta);
      const etaP =
        eta -
        H1 * Math.cos(2 * xi) * Math.sinh(2 * eta) -
        H2 * Math.cos(4 * xi) * Math.sinh(4 * eta) -
        H3 * Math.cos(6 * xi) * Math.sinh(6 * eta) -
        H4 * Math.cos(8 * xi) * Math.sinh(8 * eta);
      const beta = Math.asin(Math.sin(xiP) / Math.cosh(etaP));
      const l = Math.asin(Math.tanh(etaP) / Math.cos(beta));
      const Q = Math.asinh(Math.tan(beta));
      let Qp = Q + E * Math.atanh(E * Math.tanh(Q));
      for (let i = 0; i < 6; i++) Qp = Q + E * Math.atanh(E * Math.tanh(Qp));
      return [lon0 + l / RAD, Math.atan(Math.sinh(Qp)) / RAD];
    },
  };
}
