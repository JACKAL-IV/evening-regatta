import * as THREE from 'three';
import { QUALITY } from './config.js';
import { clamp, createRng, fbm2, lerp, smoothstep, valueNoise2, worley2 } from './noise.js';

function makeDataTexture(data, size, srgb = false, repeat = true) {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = QUALITY.isMobile ? 2 : 4;
  tex.needsUpdate = true;
  return tex;
}

// Derive a tangent-space normal map + local crevice AO from a tileable heightfield
function deriveNormalAndAO(height, size, strength = 2.6, aoStrength = 0.65) {
  const normalData = new Uint8Array(size * size * 4);
  const aoData = new Uint8Array(size * size * 4);

  const sample = (x, y) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return height[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Sobel filter for crisp, artifact-free gradients
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dz = 1.0;
      const invLen = 1.0 / Math.hypot(dx, dy, dz);

      const idx = (y * size + x) * 4;
      normalData[idx] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
      normalData[idx + 1] = Math.round((-dy * invLen * 0.5 + 0.5) * 255);
      normalData[idx + 2] = Math.round((dz * invLen * 0.5 + 0.5) * 255);
      normalData[idx + 3] = 255;

      // Local concavity AO by comparing height to neighborhood mean
      const c = sample(x, y);
      const ring =
        (sample(x - 2, y) +
          sample(x + 2, y) +
          sample(x, y - 2) +
          sample(x, y + 2) +
          sample(x - 3, y - 3) +
          sample(x + 3, y - 3) +
          sample(x - 3, y + 3) +
          sample(x + 3, y + 3)) /
        8;
      const crevice = clamp((ring - c) * 3.8, 0, 1);
      const ao = clamp(1.0 - crevice * aoStrength, 0.25, 1.0);
      const aoByte = Math.round(ao * 255);
      aoData[idx] = aoByte;
      aoData[idx + 1] = aoByte;
      aoData[idx + 2] = aoByte;
      aoData[idx + 3] = 255;
    }
  }

  return {
    normalMap: makeDataTexture(normalData, size, false, true),
    aoMap: makeDataTexture(aoData, size, false, true),
  };
}

function packMaterial(size, generator, normalStrength = 2.6, aoStrength = 0.65) {
  const albedo = new Uint8Array(size * size * 4);
  const rough = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const out = generator(u, v);
      const i = y * size + x;
      const idx = i * 4;
      albedo[idx] = Math.round(clamp(out.r, 0, 1) * 255);
      albedo[idx + 1] = Math.round(clamp(out.g, 0, 1) * 255);
      albedo[idx + 2] = Math.round(clamp(out.b, 0, 1) * 255);
      albedo[idx + 3] = 255;

      const rv = Math.round(clamp(out.rough, 0.02, 1) * 255);
      rough[idx] = rv;
      rough[idx + 1] = rv;
      rough[idx + 2] = rv;
      rough[idx + 3] = 255;

      height[i] = out.h;
    }
  }

  const { normalMap, aoMap } = deriveNormalAndAO(height, size, normalStrength, aoStrength);
  return {
    map: makeDataTexture(albedo, size, true, true),
    normalMap,
    roughnessMap: makeDataTexture(rough, size, false, true),
    aoMap,
  };
}

// High-detail deciduous leaf cluster sprite (alpha cutout, zero image files)
function createLeafSprite(size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  const rng = createRng(404);
  const cx = size * 0.5;
  const cy = size * 0.5;

  // Fine twig stems inside the cluster
  ctx.strokeStyle = 'rgb(72, 50, 34)';
  ctx.lineWidth = Math.max(1.5, size * 0.016);
  ctx.lineCap = 'round';
  const branchCount = 7;
  for (let i = 0; i < branchCount; i++) {
    const a = -Math.PI * 0.5 + (rng() - 0.5) * 2.5;
    const len = size * (0.24 + rng() * 0.22);
    ctx.beginPath();
    ctx.moveTo(cx, cy + size * 0.14);
    ctx.quadraticCurveTo(
      cx + Math.cos(a + 0.2) * len * 0.5,
      cy + Math.sin(a) * len * 0.45,
      cx + Math.cos(a) * len,
      cy + Math.sin(a) * len
    );
    ctx.stroke();
  }

  // Draw 42 overlapping organic leaves with central midrib and warm/cool variation
  const leafCount = 46;
  for (let i = 0; i < leafCount; i++) {
    const rad = Math.pow(rng(), 0.55) * size * 0.36;
    const ang = rng() * Math.PI * 2;
    const lx = cx + Math.cos(ang) * rad;
    const ly = cy + Math.sin(ang) * rad * 0.92 - size * 0.02;
    const rot = ang + (rng() - 0.5) * 1.1;
    const lw = size * (0.055 + rng() * 0.048);
    const lh = lw * (1.7 + rng() * 0.55);

    const tone = rng();
    const bright = 0.72 + (1 - rad / (size * 0.42)) * 0.28 + (rng() - 0.5) * 0.18;
    // Slight autumnal/golden evening green diversity
    const r = Math.round(clamp((70 + tone * 58) * bright, 28, 170));
    const g = Math.round(clamp((102 + tone * 46) * bright, 46, 185));
    const b = Math.round(clamp((36 + tone * 18) * bright, 16, 86));

    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(rot);

    // Leaf body
    ctx.beginPath();
    ctx.moveTo(0, lh * 0.5);
    ctx.bezierCurveTo(lw * 0.95, lh * 0.22, lw * 0.82, -lh * 0.26, 0, -lh * 0.55);
    ctx.bezierCurveTo(-lw * 0.82, -lh * 0.26, -lw * 0.95, lh * 0.22, 0, lh * 0.5);
    ctx.closePath();

    const grad = ctx.createLinearGradient(0, lh * 0.4, 0, -lh * 0.5);
    grad.addColorStop(0, `rgb(${Math.round(r * 0.72)}, ${Math.round(g * 0.76)}, ${Math.round(b * 0.7)})`);
    grad.addColorStop(1, `rgb(${Math.min(255, Math.round(r * 1.18))}, ${Math.min(255, Math.round(g * 1.14))}, ${Math.min(255, Math.round(b * 0.95))})`);
    ctx.fillStyle = grad;
    ctx.fill();

    // Central vein
    ctx.strokeStyle = `rgba(${Math.min(255, r + 35)}, ${Math.min(255, g + 36)}, ${b + 12}, 0.55)`;
    ctx.lineWidth = Math.max(0.8, size * 0.0045);
    ctx.beginPath();
    ctx.moveTo(0, lh * 0.45);
    ctx.lineTo(0, -lh * 0.44);
    ctx.stroke();

    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// Conifer / pine needle fan sprite
function createPineSprite(size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  const rng = createRng(909);
  const cx = size * 0.5;
  const cy = size * 0.5;

  const sprigs = 11;
  for (let s = 0; s < sprigs; s++) {
    const a = -Math.PI * 0.5 + (s / (sprigs - 1) - 0.5) * 2.25;
    const len = size * (0.28 + (1 - Math.abs(s / (sprigs - 1) - 0.5) * 1.1) * 0.19);
    const ex = cx + Math.cos(a) * len;
    const ey = cy + size * 0.18 + Math.sin(a) * len;

    // Needles radiating from the sprig spine
    const needles = 34;
    for (let n = 0; n < needles; n++) {
      const t = n / (needles - 1);
      const bx = lerp(cx, ex, t);
      const by = lerp(cy + size * 0.18, ey, t);
      for (const side of [-1, 1]) {
        const na = a + side * (0.55 + rng() * 0.35);
        const nLen = size * (0.045 + (1 - t * 0.55) * 0.055) * (0.8 + rng() * 0.35);
        const shade = 0.72 + t * 0.42 + (rng() - 0.5) * 0.18;
        ctx.strokeStyle = `rgb(${Math.round(34 * shade)}, ${Math.round(74 * shade)}, ${Math.round(42 * shade)})`;
        ctx.lineWidth = Math.max(1.1, size * 0.01);
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + Math.cos(na) * nLen, by + Math.sin(na) * nLen);
        ctx.stroke();
      }
    }

    // Twig core
    ctx.strokeStyle = 'rgb(64, 46, 32)';
    ctx.lineWidth = Math.max(1.4, size * 0.012);
    ctx.beginPath();
    ctx.moveTo(cx, cy + size * 0.18);
    ctx.lineTo(ex, ey);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

// Soft radial puff sprite for mist & wake foam particles
function createSoftPuffSprite(size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const cx = size * 0.5;
  const grad = ctx.createRadialGradient(cx, cx, 0, cx, cx, cx);
  grad.addColorStop(0, 'rgba(255,255,255,0.92)');
  grad.addColorStop(0.35, 'rgba(245,248,252,0.48)');
  grad.addColorStop(0.75, 'rgba(235,242,248,0.12)');
  grad.addColorStop(1, 'rgba(235,242,248,0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export function buildProceduralTextures() {
  const S = QUALITY.texSize;
  const Sm = QUALITY.smallTexSize;

  // 1. Stratified cliff rock
  const rock = packMaterial(
    S,
    (u, v) => {
      const warp = fbm2(u * 4, v * 4, 4, 4, 3) * 0.16;
      const strata = fbm2(u * 3 + warp, v * 12 + warp * 0.6, 5, 12, 17);
      const cracks = worley2(u * 6 + warp * 2, v * 6, 6, 23);
      const crackMask = smoothstep(0.0, 0.14, cracks.f2 - cracks.f1);
      const micro = fbm2(u * 16, v * 16, 3, 16, 41);
      const h = clamp((strata * 0.55 + micro * 0.25 + 0.2) * (0.45 + 0.55 * crackMask), 0, 1);

      const tone = 0.26 + h * 0.34;
      const warm = fbm2(u * 6, v * 6, 3, 6, 77) * 0.08;
      // Lichen specks on some faces
      const lichen = smoothstep(0.68, 0.85, fbm2(u * 10, v * 10, 3, 10, 99)) * 0.22;
      return {
        r: lerp(tone + warm, 0.36, lichen),
        g: lerp(tone * 0.96 + warm * 0.5, 0.42, lichen),
        b: lerp(tone * 0.92, 0.27, lichen),
        rough: clamp(0.68 + micro * 0.25 - (1 - crackMask) * 0.15, 0.45, 0.96),
        h,
      };
    },
    3.4,
    0.75
  );

  // 2. Riverbank soil & pebbles
  const soil = packMaterial(
    S,
    (u, v) => {
      const base = fbm2(u * 6, v * 6, 4, 6, 13);
      const grain = fbm2(u * 24, v * 24, 3, 24, 59);
      const peb = worley2(u * 10, v * 10, 10, 71);
      const pebble = smoothstep(0.42, 0.14, peb.f1);
      const h = clamp(base * 0.5 + grain * 0.22 + pebble * 0.38, 0, 1);

      const r = lerp(0.24 + base * 0.14, 0.48 + grain * 0.12, pebble * 0.72);
      const g = lerp(0.18 + base * 0.11, 0.43 + grain * 0.1, pebble * 0.72);
      const b = lerp(0.12 + base * 0.07, 0.36 + grain * 0.09, pebble * 0.72);
      return {
        r,
        g,
        b,
        rough: clamp(0.9 - pebble * 0.26 + (grain - 0.5) * 0.12, 0.55, 0.98),
        h,
      };
    },
    2.6,
    0.7
  );

  // 3. Velvety moss & riverbank grass
  const moss = packMaterial(
    S,
    (u, v) => {
      const macro = fbm2(u * 5, v * 5, 4, 5, 83);
      const tufts = fbm2(u * 18, v * 18, 4, 18, 127);
      const fine = valueNoise2(u * 40, v * 40, 40, 151);
      const h = clamp(macro * 0.38 + tufts * 0.42 + fine * 0.2, 0, 1);
      const dry = smoothstep(0.55, 0.85, macro);
      return {
        r: lerp(0.13 + tufts * 0.12, 0.29 + tufts * 0.14, dry),
        g: lerp(0.24 + tufts * 0.21, 0.33 + tufts * 0.16, dry),
        b: lerp(0.08 + tufts * 0.06, 0.11 + tufts * 0.05, dry),
        rough: clamp(0.86 + fine * 0.12, 0.78, 0.99),
        h,
      };
    },
    2.1,
    0.58
  );

  // 4. Deep furrowed tree bark
  const bark = packMaterial(
    Sm,
    (u, v) => {
      const furrow = fbm2(u * 14, v * 3.5, 4, 14, 173);
      const ridge = 1.0 - Math.abs(furrow * 2.0 - 1.0);
      const fibers = fbm2(u * 30, v * 6, 3, 30, 191);
      const knots = worley2(u * 4, v * 2, 4, 211);
      const h = clamp(ridge * 0.65 + fibers * 0.25 + smoothstep(0.15, 0.4, knots.f1) * 0.15, 0, 1);
      const mossPatch = smoothstep(0.66, 0.84, fbm2(u * 5, v * 5, 3, 5, 223)) * 0.38;
      return {
        r: lerp(0.14 + h * 0.18, 0.17, mossPatch),
        g: lerp(0.1 + h * 0.13, 0.26, mossPatch),
        b: lerp(0.07 + h * 0.09, 0.1, mossPatch),
        rough: clamp(0.88 + (1 - h) * 0.1, 0.8, 0.99),
        h,
      };
    },
    4.2,
    0.85
  );

  // 5. Varnished mahogany/teak boat planks
  const planks = packMaterial(
    S,
    (u, v) => {
      const numPlanks = 8;
      const pv = v * numPlanks;
      const plankIdx = Math.floor(pv);
      const frac = pv - plankIdx;
      const seam = 1.0 - smoothstep(0.0, 0.045, Math.min(frac, 1.0 - frac));
      const grainShift = (plankIdx * 0.37) % 1;
      const grain = fbm2((u + grainShift) * 2.5, (v + grainShift * 0.2) * 32, 4, 32, 241);
      const ring = Math.sin((u * 3 + grain * 1.4) * Math.PI * 2) * 0.5 + 0.5;
      const plankTone = 0.86 + ((plankIdx * 73) % 17) / 60;
      const h = clamp((0.75 + ring * 0.14 + grain * 0.11) * (1.0 - seam * 0.78), 0, 1);

      return {
        r: lerp((0.46 + ring * 0.14) * plankTone, 0.12, seam),
        g: lerp((0.23 + ring * 0.09) * plankTone, 0.09, seam),
        b: lerp((0.11 + ring * 0.05) * plankTone, 0.06, seam),
        // Glossy spar varnish on wood, matte inside caulked seams
        rough: lerp(0.11 + grain * 0.09, 0.82, seam),
        h,
      };
    },
    2.4,
    0.6
  );

  // 6. Aged village plaster wall stucco
  const plaster = packMaterial(
    Sm,
    (u, v) => {
      const trowel = fbm2(u * 5, v * 5, 4, 5, 277);
      const grit = valueNoise2(u * 36, v * 36, 36, 293);
      const stain = fbm2(u * 3, v * 3, 3, 3, 311);
      const h = clamp(trowel * 0.65 + grit * 0.35, 0, 1);
      const warm = 0.76 + (trowel - 0.5) * 0.16 - stain * 0.12;
      return {
        r: warm * 1.02,
        g: warm * 0.94,
        b: warm * 0.81,
        rough: clamp(0.84 + grit * 0.13, 0.75, 0.98),
        h,
      };
    },
    1.8,
    0.45
  );

  // 7. Terracotta barrel roof tiles
  const roofTile = packMaterial(
    S,
    (u, v) => {
      const cols = 12;
      const rows = 8;
      const cu = u * cols;
      const rv = v * rows;
      const ci = Math.floor(cu);
      const ri = Math.floor(rv);
      const fu = cu - ci;
      const fv = rv - ri;
      // Scalloped barrel curve across width + overlapping lip down row
      const barrel = Math.sin(fu * Math.PI);
      const lip = smoothstep(0.0, 0.12, fv);
      const variation = (((ci * 37 + ri * 17) & 31) / 31 - 0.5) * 0.16;
      const grime = fbm2(u * 7, v * 7, 3, 7, 349);
      const h = clamp((0.2 + barrel * 0.65) * (0.55 + 0.45 * lip) + grime * 0.1, 0, 1);
      const mossBit = smoothstep(0.72, 0.92, grime) * 0.25;
      return {
        r: lerp(0.58 + variation - (1 - lip) * 0.16, 0.22, mossBit),
        g: lerp(0.25 + variation * 0.5 - (1 - lip) * 0.08, 0.3, mossBit),
        b: lerp(0.14 + variation * 0.3 - (1 - lip) * 0.05, 0.12, mossBit),
        rough: clamp(0.68 + grime * 0.25, 0.55, 0.95),
        h,
      };
    },
    3.8,
    0.78
  );

  // 8. Cut ashlar stone blocks (bridge & quay)
  const stone = packMaterial(
    S,
    (u, v) => {
      const rows = 6;
      const cols = 4;
      const ri = Math.floor(v * rows);
      const fv = v * rows - ri;
      const offset = (ri % 2) * 0.5;
      const cu = u * cols + offset;
      const ci = Math.floor(cu);
      const fu = cu - ci;
      const mortarU = 1.0 - smoothstep(0.0, 0.04, Math.min(fu, 1.0 - fu));
      const mortarV = 1.0 - smoothstep(0.0, 0.06, Math.min(fv, 1.0 - fv));
      const mortar = Math.max(mortarU, mortarV);
      const blockVar = (((ci * 53 + ri * 29) & 31) / 31 - 0.5) * 0.16;
      const chip = fbm2(u * 14, v * 14, 4, 14, 389);
      const h = clamp((0.68 + chip * 0.32) * (1.0 - mortar * 0.65), 0, 1);
      const base = 0.44 + blockVar + (chip - 0.5) * 0.18;
      return {
        r: lerp(base * 1.02, 0.33, mortar),
        g: lerp(base * 0.99, 0.32, mortar),
        b: lerp(base * 0.91, 0.28, mortar),
        rough: clamp(lerp(0.72 + chip * 0.2, 0.93, mortar), 0.52, 0.98),
        h,
      };
    },
    3.5,
    0.8
  );

  // 9. Lacy cellular water foam
  const foamData = new Uint8Array(Sm * Sm * 4);
  for (let y = 0; y < Sm; y++) {
    const v = y / Sm;
    for (let x = 0; x < Sm; x++) {
      const u = x / Sm;
      const w1 = worley2(u * 6, v * 6, 6, 409);
      const w2 = worley2(u * 12, v * 12, 12, 431);
      const web1 = smoothstep(0.26, 0.58, w1.f1);
      const web2 = smoothstep(0.22, 0.54, w2.f1);
      const n = fbm2(u * 8, v * 8, 3, 8, 457);
      const density = clamp(web1 * 0.65 + web2 * 0.55 + n * 0.28 - 0.22, 0, 1);
      const idx = (y * Sm + x) * 4;
      foamData[idx] = 246;
      foamData[idx + 1] = 249;
      foamData[idx + 2] = 252;
      foamData[idx + 3] = Math.round(density * 255);
    }
  }
  const foam = makeDataTexture(foamData, Sm, false, true);

  return {
    rock,
    soil,
    moss,
    bark,
    planks,
    plaster,
    roofTile,
    stone,
    foam,
    leafSprite: createLeafSprite(QUALITY.leafTexSize),
    pineSprite: createPineSprite(QUALITY.leafTexSize),
    softPuff: createSoftPuffSprite(64),
  };
}
