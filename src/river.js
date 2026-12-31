import { COURSE } from './config.js';
import { clamp, fbm2, ridged2, smoothstep } from './noise.js';

// Smooth winding river centerline x(z)
// Straightens softly at the start (z ~ 0) and at the village / stone bridge (z ~ -540..-590)
export function riverCenterX(z) {
  const t = clamp(-z / 540, -0.2, 1.4);
  // Envelope tapers the bends near the start and finish bridge
  const startEnv = smoothstep(-0.08, 0.12, t);
  const finishEnv = 1.0 - smoothstep(0.76, 0.99, t);
  const env = startEnv * finishEnv;

  const bend1 = Math.sin(z * 0.0112) * 34.0;
  const bend2 = Math.sin(z * 0.0235 + 1.1) * 14.5;
  const bend3 = Math.cos(z * 0.0061 - 0.5) * 18.0 * env;
  return (bend1 + bend2) * env + bend3 * 0.45;
}

export function riverSlopeDXDZ(z) {
  const eps = 0.5;
  return (riverCenterX(z + eps) - riverCenterX(z - eps)) / (2 * eps);
}

export function riverTangent(z) {
  // Direction of race travel (-Z forward)
  const dxdz = riverSlopeDXDZ(z);
  const vx = -dxdz;
  const vz = -1;
  const len = Math.hypot(vx, vz);
  return { x: vx / len, z: vz / len };
}

export function riverHalfWidth(z) {
  // Slightly wider lagoon around start & gentle narrowing under the bridge
  const base = COURSE.riverHalfWidth;
  const widen = Math.sin(z * 0.019 + 0.4) * 2.2;
  const startPool = (1.0 - smoothstep(0, 75, Math.abs(z))) * 3.0;
  const bridgePinch = smoothstep(-515, -562, z) * -1.4;
  return base + widen + startPool + bridgePinch;
}

// Signed distance from water edge: negative = inside river, positive = on bank
export function signedDistToBank(x, z) {
  return Math.abs(x - riverCenterX(z)) - riverHalfWidth(z);
}

// Flat simple rolling hills for Stage 0 (base playable version)
export function terrainHeightBase(x, z) {
  const cx = riverCenterX(z);
  const hw = riverHalfWidth(z);
  const dist = Math.abs(x - cx) - hw;
  const side = x >= cx ? 1 : -1;

  if (dist < 0) {
    // Riverbed depth
    const depth = smoothstep(0, 5.5, -dist);
    return -0.6 - depth * 2.6;
  }

  // Gentle banks rising into simple sine hills
  const bankRise = smoothstep(0, 14, dist) * 4.5 + smoothstep(14, 95, dist) * 34.0;
  const hills =
    Math.sin(z * 0.02 + side * 1.1) * 7.5 +
    Math.cos(x * 0.032 + z * 0.014) * 5.0 +
    Math.sin(z * 0.048) * 2.5;
  const farHills = smoothstep(45, 190, dist) * 38.0;

  // Flatten a village terrace near the finish on both banks
  const villageMask =
    smoothstep(-475, -515, z) * (1.0 - smoothstep(-605, -645, z)) * (1.0 - smoothstep(10, 42, dist));

  const h = bankRise + smoothstep(4, 34, dist) * hills + farHills;
  const terraceH = 2.6 + smoothstep(0, 10, dist) * 0.8;
  return h * (1.0 - villageMask) + terraceH * villageMask;
}

// Upgraded Upgrade 1+ terrain height with ridged multifractal mountains!
export function terrainHeightDetailed(x, z) {
  const cx = riverCenterX(z);
  const hw = riverHalfWidth(z);
  const dist = Math.abs(x - cx) - hw;
  const side = x >= cx ? 1 : -1;

  if (dist < 0) {
    const depth = smoothstep(0, 6.2, -dist);
    const bedNoise = (fbm2(x * 0.06, z * 0.06, 3, 0, 11) - 0.5) * 0.55;
    return -0.55 - depth * 2.85 + bedNoise;
  }

  // Crisp rocky shoreline shelf + grassy sloping bank
  const bankEdge = smoothstep(0, 5.5, dist) * 2.3 + smoothstep(5.5, 22, dist) * 5.8;
  const lowDetail = (fbm2(x * 0.018, z * 0.018, 4, 0, 29) - 0.35) * 7.5 * smoothstep(2, 26, dist);

  // Ridged multifractal valley walls and dramatic distant peaks
  const ridgeA = ridged2(x * 0.0085 + 2.3, z * 0.0072 - 1.1, 5, 101);
  const ridgeB = ridged2(x * 0.016 - 4.7, z * 0.015 + 3.2, 4, 211);
  const valleyWall = smoothstep(18, 125, dist) * (24.0 + ridgeA * 56.0 + ridgeB * 18.0);

  // Distant mountain amphitheater behind the bridge so the low sunset silhouettes ridges
  const backWall = smoothstep(-590, -735, z) * (12.0 + ridged2(x * 0.007, z * 0.0075, 5, 307) * 74.0);
  // Wide graceful valley notch near the sun azimuth so golden light pours through!
  const notchCenter = 48;
  const sunNotch = Math.exp(-Math.pow((x - notchCenter) / 96, 2)) * smoothstep(-580, -735, z) * 58.0;

  // Village terrace near the finish on both banks (slightly asymmetric for charm)
  const zMask = smoothstep(-470, -512, z) * (1.0 - smoothstep(-602, -640, z));
  const dMask = 1.0 - smoothstep(12, 46, dist);
  const villageMask = zMask * dMask;
  const terraceH = 2.55 + smoothstep(0, 8, dist) * 0.9 + (side < 0 ? 0.35 : 0);

  // Soft cliff outcrops on steeper outer bends
  const outerBias = side * Math.sin(z * 0.0112) > 0.3 ? 1.18 : 1.0;

  const h = (bankEdge + lowDetail) * outerBias + valleyWall + Math.max(0, backWall - sunNotch);
  // Slight road/quay drop right near the village shoreline
  const quayDrop = smoothstep(-518, -536, z) * (1.0 - smoothstep(-588, -604, z)) * (1.0 - smoothstep(0, 6.5, dist));
  const raw = h * (1.0 - villageMask) + terraceH * villageMask;
  return raw * (1.0 - quayDrop * 0.85) + 1.55 * (quayDrop * 0.85);
}

// Compute terrain surface normal via central differences
export function terrainNormal(x, z, detailed = true) {
  const fn = detailed ? terrainHeightDetailed : terrainHeightBase;
  const e = 0.8;
  const hl = fn(x - e, z);
  const hr = fn(x + e, z);
  const hd = fn(x, z - e);
  const hu = fn(x, z + e);
  const nx = hl - hr;
  const ny = 2 * e;
  const nz = hd - hu;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / len, y: ny / len, z: nz / len };
}

// Small helper to know if a point lies in the finish village flat zone
export function isInVillageZone(z) {
  return z < -485 && z > -615;
}
