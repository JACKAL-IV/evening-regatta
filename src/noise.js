// Deterministic seeded PRNG (mulberry32)
export function createRng(seed = 1337) {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix, iy, seed = 0) {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smooth(t) {
  return t * t * (3 - 2 * t);
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Tileable 2D value noise when period > 0
export function valueNoise2(x, y, period = 0, seed = 0) {
  let ix0 = Math.floor(x);
  let iy0 = Math.floor(y);
  const fx = x - ix0;
  const fy = y - iy0;
  let ix1 = ix0 + 1;
  let iy1 = iy0 + 1;

  if (period > 0) {
    ix0 = ((ix0 % period) + period) % period;
    iy0 = ((iy0 % period) + period) % period;
    ix1 = (ix0 + 1) % period;
    iy1 = (iy0 + 1) % period;
  }

  const u = smooth(fx);
  const v = smooth(fy);
  const a = hash2(ix0, iy0, seed);
  const b = hash2(ix1, iy0, seed);
  const c = hash2(ix0, iy1, seed);
  const d = hash2(ix1, iy1, seed);

  return lerp(lerp(a, b, u), lerp(c, d, u), v);
}

// Standard 2D fBM in [0, 1]
export function fbm2(x, y, octaves = 4, period = 0, seed = 0) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2(x * freq, y * freq, period > 0 ? period * freq : 0, seed + i * 31);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

// Ridged multifractal noise in [0, 1] — crisp mountain crests
export function ridged2(x, y, octaves = 5, seed = 0) {
  let sum = 0;
  let amp = 0.55;
  let freq = 1;
  let weight = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    let n = valueNoise2(x * freq, y * freq, 0, seed + i * 97);
    n = 1.0 - Math.abs(n * 2.0 - 1.0);
    n = n * n * weight;
    weight = clamp(n * 1.9, 0.15, 1.0);
    sum += n * amp;
    norm += amp;
    amp *= 0.48;
    freq *= 2.08;
  }
  return clamp(sum / norm, 0, 1);
}

// Tileable Worley / cellular noise returning { f1, f2 }
export function worley2(x, y, period = 6, seed = 0) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let f1 = 10;
  let f2 = 10;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      let cx = ix + dx;
      let cy = iy + dy;
      if (period > 0) {
        cx = ((cx % period) + period) % period;
        cy = ((cy % period) + period) % period;
      }
      const px = ix + dx + hash2(cx, cy, seed);
      const py = iy + dy + hash2(cx, cy, seed + 53);
      const dist = Math.hypot(px - x, py - y);
      if (dist < f1) {
        f2 = f1;
        f1 = dist;
      } else if (dist < f2) {
        f2 = dist;
      }
    }
  }
  return { f1, f2 };
}
