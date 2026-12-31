import * as THREE from 'three';
import { COURSE, QUALITY } from './config.js';
import { clamp, createRng, lerp, smoothstep } from './noise.js';
import {
  isInVillageZone,
  riverCenterX,
  riverHalfWidth,
  riverTangent,
  signedDistToBank,
  terrainHeightBase,
  terrainHeightDetailed,
} from './river.js';
import { setUniformAO } from './boats.js';
import { createSkyMaterial, createSurfaceMaterial, createTerrainMaterial, createWaterMaterial } from './shaders.js';

// Merge multiple simple BufferGeometries sharing position, normal, uv, aAO
function mergeSimpleGeoms(geoms) {
  let totalVerts = 0;
  let totalIdx = 0;
  for (const g of geoms) {
    totalVerts += g.attributes.position.count;
    totalIdx += g.index ? g.index.count : g.attributes.position.count;
  }
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const aos = new Float32Array(totalVerts);
  const indices = new Uint32Array(totalIdx);

  let vOff = 0;
  let iOff = 0;
  for (const g of geoms) {
    const pos = g.attributes.position;
    const nrm = g.attributes.normal;
    const uv = g.attributes.uv;
    const ao = g.attributes.aAO;
    const cnt = pos.count;

    positions.set(pos.array, vOff * 3);
    if (nrm) normals.set(nrm.array, vOff * 3);
    if (uv) uvs.set(uv.array, vOff * 2);
    if (ao) aos.set(ao.array, vOff);
    else aos.fill(1.0, vOff, vOff + cnt);

    if (g.index) {
      const idx = g.index.array;
      for (let k = 0; k < idx.length; k++) indices[iOff + k] = idx[k] + vOff;
      iOff += idx.length;
    } else {
      for (let k = 0; k < cnt; k++) indices[iOff + k] = k + vOff;
      iOff += cnt;
    }
    vOff += cnt;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  out.setAttribute('aAO', new THREE.BufferAttribute(aos, 1));
  out.setIndex(new THREE.BufferAttribute(indices, 1));
  return out;
}

function buildTerrainGeometry(detailed, treeCoords) {
  const segZ = QUALITY.terrainSegZ;
  const segX = QUALITY.terrainSegX;
  const zMin = COURSE.terrainMinZ;
  const zMax = COURSE.terrainMaxZ;
  const hw = COURSE.terrainHalfWidth;
  const heightFn = detailed ? terrainHeightDetailed : terrainHeightBase;

  const verts = (segZ + 1) * (segX + 1);
  const positions = new Float32Array(verts * 3);
  const riverDists = new Float32Array(verts);
  const aos = new Float32Array(verts);
  const indices = new Uint32Array(segZ * segX * 6);

  let vi = 0;
  for (let iz = 0; iz <= segZ; iz++) {
    const tz = iz / segZ;
    const z = lerp(zMin, zMax, tz);
    const cx = riverCenterX(z);
    for (let ix = 0; ix <= segX; ix++) {
      // Non-linear X distribution: pack extra vertices near the winding riverbanks!
      const s = (ix / segX) * 2 - 1;
      const offset = Math.sign(s) * Math.pow(Math.abs(s), 1.48) * hw;
      const x = cx + offset;
      const y = heightFn(x, z);
      const rDist = Math.max(0, signedDistToBank(x, z));

      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;
      riverDists[vi] = rDist;
      aos[vi] = 1.0;
      vi++;
    }
  }

  let ii = 0;
  const row = segX + 1;
  for (let iz = 0; iz < segZ; iz++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iz * row + ix;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices[ii++] = a;
      indices[ii++] = b;
      indices[ii++] = c;
      indices[ii++] = b;
      indices[ii++] = d;
      indices[ii++] = c;
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setAttribute('aRiverDist', new THREE.BufferAttribute(riverDists, 1));
  g.setIndex(new THREE.BufferAttribute(indices, 1));
  g.computeVertexNormals();

  // Compute terrain concavity + riverbank + under-tree ambient occlusion!
  const nrm = g.attributes.normal;
  for (let i = 0; i < verts; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const hAvg =
      (heightFn(x + 6, z) + heightFn(x - 6, z) + heightFn(x, z + 6) + heightFn(x, z - 6)) * 0.25;
    const valley = clamp((hAvg - y) * 0.085, 0, 0.42);
    const upBias = 0.65 + 0.35 * clamp(nrm.getY(i), 0, 1);
    let ao = (1.0 - valley) * upBias;

    // Slight bank crease darkening
    if (riverDists[i] < 2.2) ao *= lerp(0.68, 1.0, riverDists[i] / 2.2);

    // Darken ground underneath trees (Upgrade 4)
    if (detailed && treeCoords && rDistInsideRange(riverDists[i])) {
      for (let t = 0; t < treeCoords.length; t++) {
        const tc = treeCoords[t];
        const dx = x - tc.x;
        const dz = z - tc.z;
        const d2 = dx * dx + dz * dz;
        const rad = tc.r * 1.15;
        if (d2 < rad * rad) {
          const factor = 1.0 - Math.sqrt(d2) / rad;
          ao *= lerp(1.0, 0.44, factor * factor);
        }
      }
    }

    aos[i] = clamp(ao, 0.28, 1.0);
  }
  g.setAttribute('aAO', new THREE.BufferAttribute(aos, 1));
  return g;
}

function rDistInsideRange(d) {
  return d >= 0 && d < 58;
}

// Winding river ribbon mesh aligned to the valley centerline
function buildWaterGeometry() {
  const segZ = QUALITY.waterSegZ;
  const segX = QUALITY.waterSegX;
  const zMin = COURSE.terrainMinZ;
  const zMax = COURSE.terrainMaxZ;

  const verts = (segZ + 1) * (segX + 1);
  const positions = new Float32Array(verts * 3);
  const shoreDists = new Float32Array(verts);
  const indices = new Uint32Array(segZ * segX * 6);

  let vi = 0;
  for (let iz = 0; iz <= segZ; iz++) {
    const z = lerp(zMin, zMax, iz / segZ);
    const cx = riverCenterX(z);
    // Slightly overshoot bank so shoreline softly tucks under terrain
    const hw = riverHalfWidth(z) + 3.2;
    for (let ix = 0; ix <= segX; ix++) {
      const s = (ix / segX) * 2 - 1;
      const x = cx + s * hw;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = COURSE.waterLevel;
      positions[vi * 3 + 2] = z;
      shoreDists[vi] = Math.max(0, riverHalfWidth(z) - Math.abs(s * hw));
      vi++;
    }
  }

  let ii = 0;
  const row = segX + 1;
  for (let iz = 0; iz < segZ; iz++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iz * row + ix;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices[ii++] = a;
      indices[ii++] = b;
      indices[ii++] = c;
      indices[ii++] = b;
      indices[ii++] = d;
      indices[ii++] = c;
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setAttribute('aShoreDist', new THREE.BufferAttribute(shoreDists, 1));
  g.setIndex(new THREE.BufferAttribute(indices, 1));
  g.computeVertexNormals();
  return g;
}

// Build a single deciduous branching trunk + limbs geometry (Upgrade 1)
function buildBranchingTrunkGeometry() {
  const parts = [];
  const trunk = new THREE.CylinderGeometry(0.18, 0.42, 4.4, 7, 3);
  trunk.translate(0, 2.1, 0);
  // Subtle organic curve
  const tp = trunk.attributes.position;
  for (let i = 0; i < tp.count; i++) {
    const y = tp.getY(i);
    tp.setX(i, tp.getX(i) + Math.sin(y * 0.55) * 0.16);
  }
  trunk.computeVertexNormals();
  setUniformAO(trunk, (x, y) => lerp(0.38, 0.86, clamp(y / 4.2, 0, 1)));
  parts.push(trunk);

  // 5 spreading primary limbs reaching into the crown
  const limbDefs = [
    { ang: 0.2, tilt: 0.62, y: 2.8, len: 2.9, r0: 0.14, r1: 0.05 },
    { ang: 1.55, tilt: 0.56, y: 3.1, len: 2.7, r0: 0.13, r1: 0.05 },
    { ang: 2.75, tilt: 0.68, y: 2.7, len: 3.0, r0: 0.15, r1: 0.05 },
    { ang: 4.1, tilt: 0.54, y: 3.3, len: 2.5, r0: 0.12, r1: 0.045 },
    { ang: 5.25, tilt: 0.6, y: 3.0, len: 2.75, r0: 0.13, r1: 0.05 },
  ];
  for (const l of limbDefs) {
    const cyl = new THREE.CylinderGeometry(l.r1, l.r0, l.len, 5, 1);
    cyl.translate(0, l.len * 0.5, 0);
    cyl.rotateZ(l.tilt);
    cyl.rotateY(l.ang);
    cyl.translate(0, l.y, 0);
    setUniformAO(cyl, () => 0.55);
    parts.push(cyl);
  }

  return mergeSimpleGeoms(parts);
}

// Build a crown of crossed organic leaf-sprite cards with interior ambient occlusion!
function buildLeafCrownGeometry(cards = 14, radius = 2.65, centerY = 5.0) {
  const parts = [];
  const rng = createRng(512);
  for (let i = 0; i < cards; i++) {
    const theta = rng() * Math.PI * 2;
    const phi = Math.acos(lerp(-0.45, 0.96, rng()));
    const r = radius * lerp(0.28, 0.92, Math.pow(rng(), 0.7));
    const lx = Math.sin(phi) * Math.cos(theta) * r;
    const ly = centerY + Math.cos(phi) * r * 0.78;
    const lz = Math.sin(phi) * Math.sin(theta) * r;

    const cardSize = lerp(2.05, 3.05, rng());
    const card = new THREE.PlaneGeometry(cardSize, cardSize);
    card.rotateX((rng() - 0.5) * 1.15);
    card.rotateY(rng() * Math.PI * 2);
    card.rotateZ((rng() - 0.5) * 0.75);
    card.translate(lx, ly, lz);

    // Interior crown AO: outer upper leaves bright (0.98), deep center leaves darkened (0.28)!
    const distCenter = Math.hypot(lx, (ly - centerY) * 1.1, lz) / radius;
    const heightNorm = clamp((ly - (centerY - radius * 0.65)) / (radius * 1.5), 0, 1);
    const cardAO = clamp(0.26 + distCenter * 0.45 + heightNorm * 0.42, 0.25, 1.0);
    setUniformAO(card, () => cardAO);
    parts.push(card);
  }
  return mergeSimpleGeoms(parts);
}

// Pine tree branching trunk + stacked drooping needle-fan layers
function buildPineTrunkGeometry() {
  const t = new THREE.CylinderGeometry(0.11, 0.34, 8.6, 6, 2);
  t.translate(0, 4.3, 0);
  setUniformAO(t, (x, y) => lerp(0.32, 0.75, clamp(y / 8.5, 0, 1)));
  return t;
}

function buildPineCrownGeometry() {
  const parts = [];
  const tiers = 6;
  for (let i = 0; i < tiers; i++) {
    const f = i / (tiers - 1);
    const y = 2.6 + f * 6.4;
    const rad = lerp(2.85, 0.85, f);
    const fans = i === tiers - 1 ? 3 : 4;
    for (let k = 0; k < fans; k++) {
      const ang = (k / fans) * Math.PI * 2 + i * 0.65;
      const p = new THREE.PlaneGeometry(rad * 1.8, rad * 1.35);
      p.rotateX(-0.92 + f * 0.16);
      p.rotateY(ang);
      p.translate(Math.sin(ang) * rad * 0.28, y, Math.cos(ang) * rad * 0.28);
      // Darker AO under inner lower pine boughs
      const ao = clamp(0.28 + f * 0.48 + (1 - Math.abs(Math.sin(ang)) * 0.15) * 0.22, 0.26, 0.98);
      setUniformAO(p, () => ao);
      parts.push(p);
    }
  }
  return mergeSimpleGeoms(parts);
}

// Multi-arch stone masonry bridge spanning the river at COURSE.bridgeZ
function buildStoneBridge(shared, textures) {
  const group = new THREE.Group();
  const bz = COURSE.bridgeZ;
  const cx = riverCenterX(bz);
  const hw = riverHalfWidth(bz);
  const spanHalf = hw + 13.5; // anchors firmly into village stone quays

  const stoneMat = createSurfaceMaterial(shared, {
    baseColor: 0x9b9283,
    flatRough: 0.82,
    map: textures.stone.map,
    normalMap: textures.stone.normalMap,
    roughnessMap: textures.stone.roughnessMap,
    aoMap: textures.stone.aoMap,
    uvScale: [0.14, 0.14],
    normalStrength: 1.3,
    useVertexAO: true,
    wetNearWater: true,
  });

  // Upper spandrel & arch deck built as one continuous solid contour with NO fragile boundary-crossing holes!
  // Bottom edge traces up and around all 3 open archways so the river & evening sky shine straight through!
  const deckTop = 10.8;
  const baseBottom = -3.4;
  const piers = [
    { x: -19.2, halfW: 2.1 },
    { x: -8.6, halfW: 1.55 },
    { x: 8.6, halfW: 1.55 },
    { x: 19.2, halfW: 2.1 },
  ];
  const spans = [
    { x0: -17.1, x1: -10.15, springY: 2.1, crownY: 6.4 },
    { x0: -7.05, x1: 7.05, springY: 2.2, crownY: 8.2 },
    { x0: 10.15, x1: 17.1, springY: 2.1, crownY: 6.4 },
  ];

  const shape = new THREE.Shape();
  // Start left abutment bottom
  shape.moveTo(-spanHalf, baseBottom);
  shape.lineTo(piers[0].x + piers[0].halfW, baseBottom);
  shape.lineTo(piers[0].x + piers[0].halfW, spans[0].springY);
  // Trace under all 3 arches & down intermediate piers
  for (let i = 0; i < spans.length; i++) {
    const sp = spans[i];
    const cxA = (sp.x0 + sp.x1) * 0.5;
    const rx = (sp.x1 - sp.x0) * 0.5;
    const ry = sp.crownY - sp.springY;
    // Semi-ellipse arch vault from left (PI) to right (0), clockwise!
    const segs = 16;
    for (let s = 1; s <= segs; s++) {
      const ang = Math.PI * (1 - s / segs);
      shape.lineTo(cxA + Math.cos(ang) * rx, sp.springY + Math.sin(ang) * ry);
    }
    const nextPier = piers[i + 1];
    shape.lineTo(nextPier.x - nextPier.halfW, baseBottom);
    shape.lineTo(nextPier.x + nextPier.halfW, baseBottom);
    if (i < spans.length - 1) {
      shape.lineTo(nextPier.x + nextPier.halfW, spans[i + 1].springY);
    }
  }
  shape.lineTo(spanHalf, baseBottom);
  shape.lineTo(spanHalf, deckTop - 0.8);
  shape.quadraticCurveTo(0, deckTop + 1.85, -spanHalf, deckTop - 0.8);
  shape.closePath();

  const bodyGeo = new THREE.ExtrudeGeometry(shape, {
    depth: 7.4,
    bevelEnabled: true,
    bevelThickness: 0.2,
    bevelSize: 0.14,
    bevelSegments: 2,
    curveSegments: 18,
  });
  bodyGeo.translate(0, 0, -3.7);
  setUniformAO(bodyGeo, (x, y) => {
    let ao = lerp(0.42, 1.0, smoothstep(-0.5, 4.2, y));
    if (y < 6.8 && Math.abs(x) < 18.0) ao *= 0.82;
    return clamp(ao, 0.3, 1.0);
  });
  const body = new THREE.Mesh(bodyGeo, stoneMat);
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  // Subtle carved voussoir arch rings on both bridge faces for authentic stone masonry craft!
  const ringMat = createSurfaceMaterial(shared, {
    baseColor: 0xb0a594,
    flatRough: 0.78,
    map: textures.stone.map,
    normalMap: textures.stone.normalMap,
    roughnessMap: textures.stone.roughnessMap,
    aoMap: textures.stone.aoMap,
    uvScale: [0.35, 0.35],
    normalStrength: 1.4,
    useVertexAO: true,
    wetNearWater: true,
  });
  for (const sp of spans) {
    const cxA = (sp.x0 + sp.x1) * 0.5;
    const rx = (sp.x1 - sp.x0) * 0.5;
    const ry = sp.crownY - sp.springY;
    const rShape = new THREE.Shape();
    const thick = 0.72;
    for (let s = 0; s <= 18; s++) {
      const a = Math.PI * (1 - s / 18);
      const px = cxA + Math.cos(a) * (rx + thick);
      const py = sp.springY + Math.sin(a) * (ry + thick);
      if (s === 0) rShape.moveTo(px, py);
      else rShape.lineTo(px, py);
    }
    for (let s = 18; s >= 0; s--) {
      const a = Math.PI * (1 - s / 18);
      rShape.lineTo(cxA + Math.cos(a) * (rx - 0.04), sp.springY + Math.sin(a) * (ry - 0.04));
    }
    rShape.closePath();
    const ringGeo = setUniformAO(new THREE.ExtrudeGeometry(rShape, { depth: 8.05, bevelEnabled: false }), () => 0.86);
    ringGeo.translate(0, 0, -4.025);
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.castShadow = true;
    ring.receiveShadow = true;
    group.add(ring);
  }

  // Triangular cutwater piers sitting inside the water between arches
  const pierGeo = setUniformAO(new THREE.CylinderGeometry(1.75, 2.25, 7.6, 6), (x, y) =>
    lerp(0.36, 0.92, smoothstep(-3.8, 2.8, y))
  );
  for (const px of [-8.6, 8.6]) {
    const pier = new THREE.Mesh(pierGeo, stoneMat);
    pier.position.set(px, 1.5, 0);
    pier.scale.set(0.95, 1, 2.75);
    pier.castShadow = true;
    pier.receiveShadow = true;
    group.add(pier);
  }

  // Stone parapet walls on both sides + warm iron lanterns perched over the piers
  const parapetShape = new THREE.Shape();
  parapetShape.moveTo(-spanHalf, deckTop - 0.8);
  parapetShape.quadraticCurveTo(0, deckTop + 1.8, spanHalf, deckTop - 0.8);
  parapetShape.lineTo(spanHalf, deckTop + 0.65);
  parapetShape.quadraticCurveTo(0, deckTop + 3.25, -spanHalf, deckTop + 0.65);
  parapetShape.closePath();
  const parapetGeo = setUniformAO(
    new THREE.ExtrudeGeometry(parapetShape, { depth: 0.72, bevelEnabled: false, curveSegments: 16 }),
    () => 0.88
  );
  for (const s of [-1, 1]) {
    const parapet = new THREE.Mesh(parapetGeo, stoneMat);
    parapet.position.set(0, 0, s * 3.45 - 0.36);
    parapet.castShadow = true;
    parapet.receiveShadow = true;
    group.add(parapet);
  }

  // Glowing evening bridge lanterns
  const lanternPostMat = createSurfaceMaterial(shared, {
    baseColor: 0x262425,
    flatRough: 0.45,
    metal: 0.8,
  });
  const lanternGlowMat = new THREE.MeshBasicMaterial({ color: 0xffc66d });
  const postGeo = new THREE.CylinderGeometry(0.08, 0.12, 2.1, 6);
  const bulbGeo = new THREE.OctahedronGeometry(0.32, 0);

  for (const px of [-8.4, 8.4]) {
    const archY = deckTop + 0.55 + (1 - Math.pow(px / spanHalf, 2)) * 1.4;
    const post = new THREE.Mesh(postGeo, lanternPostMat);
    post.position.set(px, archY + 1.05, 3.65);
    group.add(post);
    const bulb = new THREE.Mesh(bulbGeo, lanternGlowMat);
    bulb.position.set(px, archY + 2.25, 3.65);
    group.add(bulb);
  }

  group.position.set(cx, 0, bz);
  return group;
}

// Cozy riverside village on both banks at the finish (plastered cottages, terracotta barrel-tile roofs, stone quays, docks, finish banner!)
function buildVillage(shared, textures) {
  const group = new THREE.Group();
  const rng = createRng(2026);

  const plasterTints = [0xe8dac2, 0xdfc8ab, 0xd8d0be, 0xe5c9b3, 0xcfd1c7];
  const plasterMats = plasterTints.map((c) =>
    createSurfaceMaterial(shared, {
      baseColor: c,
      flatRough: 0.88,
      map: textures.plaster.map,
      normalMap: textures.plaster.normalMap,
      roughnessMap: textures.plaster.roughnessMap,
      aoMap: textures.plaster.aoMap,
      uvScale: [1.6, 1.2],
      normalStrength: 0.9,
      baseWallAO: true,
      useVertexAO: true,
    })
  );

  const roofMat = createSurfaceMaterial(shared, {
    baseColor: 0xb65734,
    flatRough: 0.72,
    map: textures.roofTile.map,
    normalMap: textures.roofTile.normalMap,
    roughnessMap: textures.roofTile.roughnessMap,
    aoMap: textures.roofTile.aoMap,
    uvScale: [1.5, 1.1],
    normalStrength: 1.5,
    useVertexAO: true,
  });

  const timberMat = createSurfaceMaterial(shared, {
    baseColor: 0x523925,
    flatRough: 0.84,
    map: textures.bark.map,
    normalMap: textures.bark.normalMap,
    roughnessMap: textures.bark.roughnessMap,
    uvScale: [1, 1],
    useVertexAO: true,
  });

  const quayMat = createSurfaceMaterial(shared, {
    baseColor: 0x8f887b,
    flatRough: 0.78,
    map: textures.stone.map,
    normalMap: textures.stone.normalMap,
    roughnessMap: textures.stone.roughnessMap,
    aoMap: textures.stone.aoMap,
    uvScale: [0.3, 0.3],
    wetNearWater: true,
    useVertexAO: true,
  });

  const windowGlowMat = new THREE.MeshBasicMaterial({ color: 0xffc873 });
  const darkWindowMat = createSurfaceMaterial(shared, {
    baseColor: 0x222938,
    flatRough: 0.12,
    metal: 0.25,
  });

  const addHouse = (x, z, rotY, w, h, d, tintIdx, isTower = false) => {
    const hg = new THREE.Group();
    // Sample ground at all 4 corners so sloped hillside houses never float!
    const hwC = w * 0.52;
    const hdC = d * 0.52;
    const gMin = Math.min(
      terrainHeightDetailed(x - hwC, z - hdC),
      terrainHeightDetailed(x + hwC, z - hdC),
      terrainHeightDetailed(x - hwC, z + hdC),
      terrainHeightDetailed(x + hwC, z + hdC)
    );
    const gMax = Math.max(
      terrainHeightDetailed(x - hwC, z - hdC),
      terrainHeightDetailed(x + hwC, z - hdC),
      terrainHeightDetailed(x - hwC, z + hdC),
      terrainHeightDetailed(x + hwC, z + hdC)
    );
    const floorY = (gMin + gMax) * 0.5 + 0.15;
    hg.position.set(x, floorY, z);
    hg.rotation.y = rotY;

    // Deep stone plinth foundation reaching firmly into the hillside slope
    const plinthDepth = Math.max(3.4, floorY - gMin + 2.8);
    const plinth = new THREE.Mesh(
      setUniformAO(new THREE.BoxGeometry(w + 0.45, plinthDepth, d + 0.45), (vx, vy) =>
        lerp(0.36, 0.86, clamp((vy + plinthDepth * 0.5) / plinthDepth, 0, 1))
      ),
      quayMat
    );
    plinth.position.y = -plinthDepth * 0.5 + 0.85;
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    hg.add(plinth);

    // Main plastered wall box
    const wallGeo = setUniformAO(new THREE.BoxGeometry(w, h, d), (vx, vy) =>
      lerp(0.5, 0.98, smoothstep(-h * 0.5, -h * 0.1, vy))
    );
    const walls = new THREE.Mesh(wallGeo, plasterMats[tintIdx % plasterMats.length]);
    walls.position.y = 0.8 + h * 0.5;
    walls.castShadow = true;
    walls.receiveShadow = true;
    hg.add(walls);

    // Pitched overhanging terracotta roof (or pyramid spire for church/bell tower!)
    if (isTower) {
      const spire = new THREE.Mesh(
        setUniformAO(new THREE.ConeGeometry(w * 0.78, 5.2, 4), (vx, vy) => lerp(0.58, 0.96, (vy + 2.6) / 5.2)),
        roofMat
      );
      spire.rotation.y = Math.PI * 0.25;
      spire.position.y = 0.8 + h + 2.55;
      spire.castShadow = true;
      spire.receiveShadow = true;
      hg.add(spire);
    } else {
      const roofH = Math.min(w, d) * 0.52 + 0.85;
      const rShape = new THREE.Shape();
      const overhang = 0.72;
      rShape.moveTo(-w * 0.5 - overhang, 0);
      rShape.lineTo(w * 0.5 + overhang, 0);
      rShape.lineTo(0, roofH);
      rShape.closePath();
      const roofGeo = new THREE.ExtrudeGeometry(rShape, {
        depth: d + overhang * 2,
        bevelEnabled: false,
      });
      roofGeo.translate(0, 0, -(d * 0.5 + overhang));
      setUniformAO(roofGeo, (vx, vy) => lerp(0.58, 0.98, clamp(vy / roofH, 0, 1)));
      const roof = new THREE.Mesh(roofGeo, roofMat);
      roof.position.y = 0.7 + h;
      roof.castShadow = true;
      roof.receiveShadow = true;
      hg.add(roof);

      // Chimney
      const chim = new THREE.Mesh(
        setUniformAO(new THREE.BoxGeometry(0.9, 2.3, 0.9), () => 0.85),
        quayMat
      );
      chim.position.set(w * 0.24, 0.8 + h + roofH * 0.6, d * 0.16);
      chim.castShadow = true;
      hg.add(chim);
    }

    // Glowing evening lantern windows facing the river & course
    const winGeo = new THREE.BoxGeometry(0.95, 1.25, 0.14);
    const floors = h > 6.5 ? 2 : 1;
    for (let f = 0; f < floors; f++) {
      const wy = 2.4 + f * 3.1;
      for (const s of [-1, 1]) {
        const wMat = rng() < 0.78 ? windowGlowMat : darkWindowMat;
        const winFront = new THREE.Mesh(winGeo, wMat);
        winFront.position.set(s * w * 0.25, wy, d * 0.5 + 0.04);
        hg.add(winFront);

        const winSide = new THREE.Mesh(winGeo, rng() < 0.65 ? windowGlowMat : darkWindowMat);
        winSide.rotation.y = Math.PI * 0.5;
        winSide.position.set(s * (w * 0.5 + 0.04), wy, 0);
        hg.add(winSide);
      }
    }

    group.add(hg);
  };

  // Place charming clusters on both left (-1) and right (+1) village terraces
  const houseSpecs = [
    // Right bank (eastern sunny/golden side)
    { side: 1, z: -506, off: 13.5, w: 6.4, h: 5.2, d: 8.6, t: 0 },
    { side: 1, z: -522, off: 11.2, w: 5.6, h: 7.4, d: 7.2, t: 1 },
    { side: 1, z: -537, off: 14.8, w: 6.8, h: 5.4, d: 9.0, t: 2 },
    { side: 1, z: -553, off: 12.2, w: 5.4, h: 6.2, d: 6.8, t: 3 },
    { side: 1, z: -582, off: 14.5, w: 6.2, h: 5.8, d: 8.4, t: 4 },
    { side: 1, z: -528, off: 25.5, w: 5.8, h: 12.8, d: 5.8, t: 0, tower: true }, // village bell tower!
    { side: 1, z: -548, off: 26.8, w: 7.0, h: 5.6, d: 8.5, t: 1 },
    { side: 1, z: -514, off: 27.5, w: 6.2, h: 5.0, d: 7.4, t: 3 },
    // Left bank (western riverside hamlet)
    { side: -1, z: -508, off: 12.5, w: 6.2, h: 5.6, d: 8.4, t: 4 },
    { side: -1, z: -526, off: 11.4, w: 5.8, h: 6.8, d: 7.5, t: 0 },
    { side: -1, z: -544, off: 13.6, w: 6.6, h: 5.2, d: 8.8, t: 2 },
    { side: -1, z: -558, off: 12.8, w: 5.4, h: 7.2, d: 6.8, t: 1 },
    { side: -1, z: -584, off: 13.8, w: 6.4, h: 5.4, d: 8.2, t: 3 },
    { side: -1, z: -533, off: 26.2, w: 6.8, h: 6.0, d: 8.6, t: 4 },
    { side: -1, z: -552, off: 27.4, w: 5.8, h: 5.0, d: 7.2, t: 2 },
  ];

  for (const hs of houseSpecs) {
    const cx = riverCenterX(hs.z);
    const hw = riverHalfWidth(hs.z);
    const x = cx + hs.side * (hw + hs.off);
    const faceRiver = hs.side > 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
    addHouse(x, hs.z, faceRiver + (rng() - 0.5) * 0.24, hs.w, hs.h, hs.d, hs.t, !!hs.tower);
  }

  // Stone quay embankments + timber boat docks jutting into the finish basin
  for (const side of [-1, 1]) {
    for (let z = -512; z >= -590; z -= 18) {
      const cx = riverCenterX(z);
      const hw = riverHalfWidth(z);
      const qBlock = new THREE.Mesh(
        setUniformAO(new THREE.BoxGeometry(5.6, 4.2, 18.4), (vx, vy) => lerp(0.35, 0.92, (vy + 2.1) / 4.2)),
        quayMat
      );
      qBlock.position.set(cx + side * (hw + 2.4), 0.35, z);
      qBlock.receiveShadow = true;
      qBlock.castShadow = true;
      group.add(qBlock);
    }

    // Timber pier docks
    for (const dz of [-518, -550]) {
      const cx = riverCenterX(dz);
      const hw = riverHalfWidth(dz);
      const dock = new THREE.Mesh(
        setUniformAO(new THREE.BoxGeometry(5.2, 0.26, 2.4), () => 0.8),
        timberMat
      );
      dock.position.set(cx + side * (hw - 1.6), 0.95, dz);
      dock.castShadow = true;
      dock.receiveShadow = true;
      group.add(dock);

      for (const px of [-2.0, 2.0]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 2.4, 6), timberMat);
        post.position.set(cx + side * (hw - 1.6 + px), 0.3, dz + 1.0);
        group.add(post);
      }
    }
  }

  // Finish banner stretched cleanly across the river at COURSE.finishZ!
  const fz = COURSE.finishZ;
  const fcx = riverCenterX(fz);
  const fhw = riverHalfWidth(fz);

  const poleGeo = new THREE.CylinderGeometry(0.16, 0.24, 10.6, 8);
  for (const side of [-1, 1]) {
    const pole = new THREE.Mesh(poleGeo, timberMat);
    pole.position.set(fcx + side * (fhw + 1.6), 5.3, fz);
    pole.castShadow = true;
    group.add(pole);
  }

  // Procedural checkered finish banner texture
  const bc = document.createElement('canvas');
  bc.width = 256;
  bc.height = 48;
  const bctx = bc.getContext('2d');
  const sq = 16;
  for (let y = 0; y < 3; y++) {
    for (let x = 0; x < 16; x++) {
      bctx.fillStyle = (x + y) % 2 === 0 ? '#f6efe0' : '#1b1d24';
      bctx.fillRect(x * sq, y * sq, sq, sq);
    }
  }
  const bannerTex = new THREE.CanvasTexture(bc);
  bannerTex.colorSpace = THREE.SRGBColorSpace;
  const banner = new THREE.Mesh(
    new THREE.PlaneGeometry(fhw * 2 + 3.0, 2.1),
    new THREE.MeshBasicMaterial({ map: bannerTex, side: THREE.DoubleSide })
  );
  banner.position.set(fcx, 9.4, fz);
  group.add(banner);

  // Floating finish gate buoys
  const buoyRedMat = createSurfaceMaterial(shared, { baseColor: 0xd94336, flatRough: 0.28 });
  const buoyWhiteMat = createSurfaceMaterial(shared, { baseColor: 0xf4eee2, flatRough: 0.3 });
  const buoyGeo = new THREE.CylinderGeometry(0.55, 0.72, 1.35, 10);
  for (const side of [-1, 1]) {
    const b = new THREE.Mesh(buoyGeo, side < 0 ? buoyRedMat : buoyWhiteMat);
    b.position.set(fcx + side * (fhw - 2.6), 0.35, fz);
    b.castShadow = true;
    group.add(b);
  }

  return group;
}

// Create instanced marker buoys along river bends so the player can read the course ahead
function buildCourseBuoys(shared) {
  const group = new THREE.Group();
  const redMat = createSurfaceMaterial(shared, { baseColor: 0xd84638, flatRough: 0.25 });
  const whiteMat = createSurfaceMaterial(shared, { baseColor: 0xf0e9dc, flatRough: 0.28 });
  const bodyGeo = new THREE.CylinderGeometry(0.32, 0.48, 1.15, 8);
  const topGeo = new THREE.SphereGeometry(0.22, 8, 6);

  const count = 20;
  for (let i = 0; i < count; i++) {
    const z = lerp(-40, -490, i / (count - 1));
    const cx = riverCenterX(z);
    const hw = riverHalfWidth(z);
    const side = i % 2 === 0 ? -1 : 1;
    const bx = cx + side * (hw - 3.8);
    const mat = side < 0 ? redMat : whiteMat;

    const buoy = new THREE.Group();
    const base = new THREE.Mesh(bodyGeo, mat);
    base.castShadow = true;
    buoy.add(base);
    const top = new THREE.Mesh(topGeo, mat);
    top.position.y = 0.72;
    buoy.add(top);
    buoy.position.set(bx, 0.28, z);
    group.add(buoy);
  }
  return group;
}

export function createWorld(shared, textures) {
  const rng = createRng(1008);
  const root = new THREE.Group();

  // Compute deterministic tree placements along both winding riverbanks!
  const treeCoords = [];
  const decTrees = [];
  const pineTrees = [];

  const placeTrees = (countPerBank, isPine) => {
    for (const side of [-1, 1]) {
      for (let i = 0; i < countPerBank; i++) {
        const z = lerp(COURSE.terrainMinZ - 20, COURSE.terrainMaxZ + 95, rng());
        const cx = riverCenterX(z);
        const hw = riverHalfWidth(z);
        // Keep clear view around the village houses & bridge deck
        const inVillage = isInVillageZone(z);
        const bankMin = isPine ? 18.0 : 4.2;
        const bankMax = isPine ? 105.0 : 58.0;
        let off = bankMin + Math.pow(rng(), 0.78) * (bankMax - bankMin);
        if (inVillage && off < 34) off += 28;
        if (Math.abs(z - COURSE.bridgeZ) < 16 && off < 26) continue;

        const x = cx + side * (hw + off);
        const y = terrainHeightDetailed(x, z);
        if (y < 0.7) continue;

        const scale = isPine ? lerp(0.88, 1.85, rng()) : lerp(0.8, 1.65, rng());
        const entry = {
          x,
          y,
          z,
          scale,
          rotY: rng() * Math.PI * 2,
          r: (isPine ? 2.6 : 3.2) * scale,
          tint: rng(),
        };
        if (isPine) pineTrees.push(entry);
        else decTrees.push(entry);
        if (off < 50) treeCoords.push(entry);
      }
    }
  };

  placeTrees(QUALITY.treeCountPerBank, false);
  placeTrees(QUALITY.pineCountPerBank, true);

  // Sky dome (switches from simple gradient at Stage 0..4 to HDRI evening sky with 2 cloud layers at Stage 5+)
  const skyDome = new THREE.Mesh(
    new THREE.SphereGeometry(980, 32, 20),
    createSkyMaterial(shared)
  );
  skyDome.frustumCulled = false;
  root.add(skyDome);

  // Terrains: Stage 0 base rolling hills vs Stage 1+ ridged multifractal mountains!
  const terrainMat = createTerrainMaterial(shared);
  const terrainBase = new THREE.Mesh(buildTerrainGeometry(false, null), terrainMat);
  terrainBase.receiveShadow = true;
  terrainBase.castShadow = true;
  root.add(terrainBase);

  const terrainDetailed = new THREE.Mesh(buildTerrainGeometry(true, treeCoords), terrainMat);
  terrainDetailed.receiveShadow = true;
  terrainDetailed.castShadow = true;
  root.add(terrainDetailed);

  // Winding river water surface
  const waterMat = createWaterMaterial(shared);
  const waterMesh = new THREE.Mesh(buildWaterGeometry(), waterMat);
  waterMesh.receiveShadow = true;
  root.add(waterMesh);

  // Base simple flat-colored trees (Stage 0 only)
  const baseTrunkGeo = new THREE.CylinderGeometry(0.28, 0.36, 3.6, 6);
  baseTrunkGeo.translate(0, 1.8, 0);
  const baseCrownGeo = new THREE.ConeGeometry(2.3, 5.2, 7);
  baseCrownGeo.translate(0, 5.2, 0);
  const baseTrunkMat = createSurfaceMaterial(shared, { baseColor: 0x5c3f26, flatRough: 0.9 });
  const baseCrownMat = createSurfaceMaterial(shared, { baseColor: 0x2c5c28, flatRough: 0.92 });

  const allTrees = [...decTrees, ...pineTrees];
  const baseTrunks = new THREE.InstancedMesh(baseTrunkGeo, baseTrunkMat, allTrees.length);
  const baseCrowns = new THREE.InstancedMesh(baseCrownGeo, baseCrownMat, allTrees.length);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < allTrees.length; i++) {
    const tr = allTrees[i];
    const baseY = terrainHeightBase(tr.x, tr.z);
    dummy.position.set(tr.x, baseY - 0.3, tr.z);
    dummy.rotation.set(0, tr.rotY, 0);
    dummy.scale.setScalar(tr.scale * 0.95);
    dummy.updateMatrix();
    baseTrunks.setMatrixAt(i, dummy.matrix);
    baseCrowns.setMatrixAt(i, dummy.matrix);
  }
  const baseTreesGroup = new THREE.Group();
  baseTreesGroup.add(baseTrunks, baseCrowns);
  root.add(baseTreesGroup);

  // Upgraded trees (Stage 1+): branching trunks + alpha-cutout leaf sprites & pine needle fans!
  const barkMat = createSurfaceMaterial(shared, {
    baseColor: 0x80634c,
    flatRough: 0.92,
    map: textures.bark.map,
    normalMap: textures.bark.normalMap,
    roughnessMap: textures.bark.roughnessMap,
    aoMap: textures.bark.aoMap,
    uvScale: [1.5, 2.0],
    normalStrength: 1.4,
    useVertexAO: true,
  });

  const leafMat = createSurfaceMaterial(shared, {
    baseColor: 0x99b368,
    flatRough: 0.72,
    map: textures.leafSprite,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    useVertexAO: true,
    sssLeaf: true,
    windSway: 0.24,
  });

  const pineMat = createSurfaceMaterial(shared, {
    baseColor: 0x719468,
    flatRough: 0.76,
    map: textures.pineSprite,
    alphaTest: 0.38,
    side: THREE.DoubleSide,
    useVertexAO: true,
    sssLeaf: true,
    windSway: 0.14,
  });

  const decTrunks = new THREE.InstancedMesh(buildBranchingTrunkGeometry(), barkMat, decTrees.length);
  const decLeaves = new THREE.InstancedMesh(buildLeafCrownGeometry(19, 3.05, 5.15), leafMat, decTrees.length);
  decTrunks.castShadow = true;
  decLeaves.castShadow = true;
  decTrunks.receiveShadow = true;
  decLeaves.receiveShadow = true;

  const col = new THREE.Color();
  for (let i = 0; i < decTrees.length; i++) {
    const tr = decTrees[i];
    dummy.position.set(tr.x, tr.y - 0.38, tr.z);
    dummy.rotation.set(0, tr.rotY, 0);
    dummy.scale.setScalar(tr.scale);
    dummy.updateMatrix();
    decTrunks.setMatrixAt(i, dummy.matrix);
    decLeaves.setMatrixAt(i, dummy.matrix);
    // Natural autumn/evening variation across bank canopy
    col.setHSL(lerp(0.18, 0.29, tr.tint), lerp(0.32, 0.52, tr.tint), lerp(0.46, 0.72, tr.tint));
    decLeaves.setColorAt(i, col);
  }
  if (decLeaves.instanceColor) decLeaves.instanceColor.needsUpdate = true;

  const pTrunks = new THREE.InstancedMesh(buildPineTrunkGeometry(), barkMat, pineTrees.length);
  const pCrowns = new THREE.InstancedMesh(buildPineCrownGeometry(), pineMat, pineTrees.length);
  pTrunks.castShadow = true;
  pCrowns.castShadow = true;
  pCrowns.receiveShadow = true;
  for (let i = 0; i < pineTrees.length; i++) {
    const tr = pineTrees[i];
    dummy.position.set(tr.x, tr.y - 0.45, tr.z);
    dummy.rotation.set(0, tr.rotY, 0);
    dummy.scale.setScalar(tr.scale);
    dummy.updateMatrix();
    pTrunks.setMatrixAt(i, dummy.matrix);
    pCrowns.setMatrixAt(i, dummy.matrix);
    col.setHSL(lerp(0.28, 0.38, tr.tint), 0.36, lerp(0.44, 0.68, tr.tint));
    pCrowns.setColorAt(i, col);
  }
  if (pCrowns.instanceColor) pCrowns.instanceColor.needsUpdate = true;

  const richTreesGroup = new THREE.Group();
  richTreesGroup.add(decTrunks, decLeaves, pTrunks, pCrowns);
  root.add(richTreesGroup);

  // Finish bridge, riverside village, and course guide buoys
  const bridge = buildStoneBridge(shared, textures);
  root.add(bridge);

  const village = buildVillage(shared, textures);
  root.add(village);

  const buoys = buildCourseBuoys(shared);
  root.add(buoys);

  // Real-time boat wake history DataTexture (128 x 256: R = foam density, G = wave height offset around 0.5)
  const wW = 96;
  const wH = 256;
  const wakeData = new Uint8Array(wW * wH * 4);
  for (let i = 0; i < wW * wH; i++) {
    wakeData[i * 4] = 0;
    wakeData[i * 4 + 1] = 128;
    wakeData[i * 4 + 2] = 0;
    wakeData[i * 4 + 3] = 255;
  }
  const wakeTex = new THREE.DataTexture(wakeData, wW, wH, THREE.RGBAFormat);
  wakeTex.magFilter = THREE.LinearFilter;
  wakeTex.minFilter = THREE.LinearFilter;
  wakeTex.wrapS = THREE.ClampToEdgeWrapping;
  wakeTex.wrapT = THREE.ClampToEdgeWrapping;
  wakeTex.needsUpdate = true;
  shared.uWakeTex.value = wakeTex;
  shared.uWakeBounds.value.set(-95, 95, -620, 40);

  function updateWake(dt, boats) {
    // Fade existing foam & relax wave height toward neutral 128
    const fadeFoam = Math.max(0.85, 1.0 - dt * 1.15);
    const relaxWave = Math.max(0.82, 1.0 - dt * 1.6);
    for (let i = 0; i < wW * wH; i++) {
      const idx = i * 4;
      wakeData[idx] = Math.floor(wakeData[idx] * fadeFoam);
      const wave = (wakeData[idx + 1] - 128) * relaxWave;
      wakeData[idx + 1] = Math.max(0, Math.min(255, Math.round(128 + wave)));
    }

    const minX = -95,
      maxX = 95,
      minZ = -620,
      maxZ = 40;

    // Stamp Kelvin V-wake ridges and churning stern wash for all 4 boats!
    for (let b = 0; b < boats.length; b++) {
      const boat = boats[b];
      const spd = clamp(boat.speed / 18.0, 0, 1.3);
      if (spd < 0.15) continue;

      const fx = -Math.sin(boat.heading);
      const fz = -Math.cos(boat.heading);
      const rx = Math.cos(boat.heading);
      const rz = -Math.sin(boat.heading);

      // Stamp bow wave + two widening V arms + center prop wash
      const samples = [
        { f: 0.4, r: 0.0, foam: 165, h: 48, rad: 1 },
        { f: -1.4, r: -1.0, foam: 155, h: 44, rad: 1 },
        { f: -1.4, r: 1.0, foam: 155, h: 44, rad: 1 },
        { f: -2.8, r: 0.0, foam: 205, h: -28, rad: 1 },
        { f: -3.2, r: -2.1, foam: 135, h: 52, rad: 1 },
        { f: -3.2, r: 2.1, foam: 135, h: 52, rad: 1 },
        { f: -5.4, r: -3.4, foam: 98, h: 38, rad: 1 },
        { f: -5.4, r: 3.4, foam: 98, h: 38, rad: 1 },
      ];
      for (const s of samples) {
        const wx = boat.x + fx * s.f + rx * s.r;
        const wz = boat.z + fz * s.f + rz * s.r;
        const u = (wx - minX) / (maxX - minX);
        const v = (wz - minZ) / (maxZ - minZ);
        if (u < 0.02 || u > 0.98 || v < 0.02 || v > 0.98) continue;
        const gx = Math.round(u * (wW - 1));
        const gz = Math.round(v * (wH - 1));
        for (let dy = -s.rad; dy <= s.rad; dy++) {
          for (let dx = -s.rad; dx <= s.rad; dx++) {
            const px = gx + dx;
            const py = gz + dy;
            if (px < 0 || px >= wW || py < 0 || py >= wH) continue;
            const fall = 1.0 - Math.hypot(dx, dy) / (s.rad + 0.6);
            const idx = (py * wW + px) * 4;
            const fAdd = s.foam * spd * fall;
            if (fAdd > wakeData[idx]) wakeData[idx] = Math.min(255, Math.round(fAdd));
            const hVal = 128 + s.h * spd * fall;
            wakeData[idx + 1] = Math.max(0, Math.min(255, Math.round(lerp(wakeData[idx + 1], hVal, 0.55))));
          }
        }
      }
    }

    wakeTex.needsUpdate = true;
  }

  function setStage(stage) {
    terrainBase.visible = stage === 0;
    terrainDetailed.visible = stage >= 1;
    baseTreesGroup.visible = stage === 0;
    richTreesGroup.visible = stage >= 1;
  }

  return {
    root,
    skyDome,
    waterMesh,
    bridge,
    village,
    buoys,
    setStage,
    updateWake,
  };
}
