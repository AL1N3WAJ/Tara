/**
 * sensors.js — "Point at sky" live mode.
 * Reads the phone's orientation and reports the direction the BACK of the
 * phone points to (azimuth, altitude) plus the screen roll, smoothed.
 */
const D2R = Math.PI / 180;
let _handler = null, _types = [], _cb = null;
let _vec = null;              // smoothed {f:[E,N,U], u:[E,N,U]}
let _hasAbsolute = false;

export function sensorsSupported() {
  return typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
}

/** Must be called from a user gesture (iOS requires it). Resolves true if granted. */
export async function requestSensorPermission() {
  const DOE = window.DeviceOrientationEvent;
  if (DOE && typeof DOE.requestPermission === 'function') {
    try { return (await DOE.requestPermission()) === 'granted'; } catch { return false; }
  }
  return true;
}

function norm(v) { const l = Math.hypot(...v) || 1; return v.map(x => x / l); }
function dot(a, b) { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]; }

/** Pure maths (exported for tests): alpha/beta/gamma (deg) → {az, alt, roll}. */
export function orientationToPointing(alpha, beta, gamma) {
  const a = alpha * D2R, b = beta * D2R, g = gamma * D2R;
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b),
        cg = Math.cos(g), sg = Math.sin(g);
  // Device z (out of screen) and y (top of phone) in Earth frame [East, North, Up]
  const z = [ca*sg + sa*sb*cg, sa*sg - ca*sb*cg, cb*cg];
  const y = [-sa*cb, ca*cb, sb];
  return { f: [-z[0], -z[1], -z[2]], u: y };        // f = back-camera direction
}

function toAngles(f, u) {
  const alt = Math.asin(Math.max(-1, Math.min(1, f[2]))) / D2R;
  let az = Math.atan2(f[0], f[1]) / D2R; if (az < 0) az += 360;
  // Sky "up" (zenith) projected on the view plane
  const zen = [0, 0, 1], d = dot(zen, f);
  let u0 = [zen[0]-d*f[0], zen[1]-d*f[1], zen[2]-d*f[2]];
  let roll = 0;
  if (Math.hypot(...u0) > 0.2) {                       // not looking straight up/down
    u0 = norm(u0);
    const sr = norm([f[1]*u[2]-f[2]*u[1], f[2]*u[0]-f[0]*u[2], f[0]*u[1]-f[1]*u[0]]); // f × u
    roll = Math.atan2(dot(u0, sr), dot(u0, u)) / D2R;
  } else {
    // looking at zenith/nadir: use phone's top as "up" reference
    const lastRoll = 0; roll = lastRoll;
  }
  return { az, alt, roll };
}

export function startSensors(cb) {
  stopSensors();
  _cb = cb; _vec = null; _hasAbsolute = false;
  _handler = (e) => {
    if (e.type === 'deviceorientationabsolute') _hasAbsolute = true;
    else if (_hasAbsolute) return;                      // prefer absolute events when present
    let alpha = e.alpha, beta = e.beta, gamma = e.gamma;
    if (beta == null || gamma == null) return;
    if (typeof e.webkitCompassHeading === 'number') alpha = 360 - e.webkitCompassHeading;   // iOS
    if (alpha == null) return;
    // Compensate for screen rotation
    const so = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
    const { f, u } = orientationToPointing(alpha, beta, gamma);
    let ff = f, uu = u;
    if (so) {                                           // rotate phone-up about f
      const r = -so * D2R, c = Math.cos(r), s = Math.sin(r);
      const right = [f[1]*u[2]-f[2]*u[1], f[2]*u[0]-f[0]*u[2], f[0]*u[1]-f[1]*u[0]];
      uu = [0,1,2].map(i => u[i]*c + right[i]*s);
    }
    if (!_vec) _vec = { f: ff, u: uu };
    else {
      const k = 0.25;                                   // low-pass filter
      _vec = { f: norm(_vec.f.map((v, i) => v + k*(ff[i]-v))),
               u: norm(_vec.u.map((v, i) => v + k*(uu[i]-v))) };
    }
    _cb && _cb(toAngles(_vec.f, _vec.u));
  };
  _types = ['deviceorientationabsolute', 'deviceorientation'];
  _types.forEach(t => window.addEventListener(t, _handler, true));
}

export function stopSensors() {
  if (_handler) _types.forEach(t => window.removeEventListener(t, _handler, true));
  _handler = null; _cb = null;
}
