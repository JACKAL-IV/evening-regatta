import * as THREE from 'three';
import { createSurfaceMaterial } from './shaders.js';

// Ensure BufferGeometry has an aAO float attribute
export function setUniformAO(geom, fn) {
  const pos = geom.attributes.position;
  const ao = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    ao[i] = fn ? fn(pos.getX(i), pos.getY(i), pos.getZ(i), i) : 1.0;
  }
  geom.setAttribute('aAO', new THREE.BufferAttribute(ao, 1));
  return geom;
}

// Tapered speed-boat hull geometry along -Z (bow at z = -2.8, stern transom at z = +2.35)
function buildHullGeometry() {
  const segZ = 22;
  const segRing = 12; // cross-section from port deck -> chine -> keel -> stbd chine -> stbd deck
  const positions = [];
  const uvs = [];
  const aos = [];
  const indices = [];

  for (let iz = 0; iz <= segZ; iz++) {
    const t = iz / segZ; // 0 = bow (-2.85), 1 = stern (+2.35)
    const z = -2.85 + t * 5.2;

    // Classic mahogany runabout beam profile: sharp bow, wide midships, gently tapered stern
    const bowCurve = Math.pow(Math.sin(Math.min(1, t / 0.56) * Math.PI * 0.5), 0.72);
    const sternTaper = t > 0.65 ? 1.0 - Math.pow((t - 0.65) / 0.35, 1.8) * 0.14 : 1.0;
    const halfBeam = Math.max(0.03, 0.96 * bowCurve * sternTaper);

    // Subtle sheer line: higher proud bow
    const deckY = 0.68 - t * 0.20 + Math.pow(1 - t, 3.0) * 0.22;
    // Deep V keel curving up cleanly into bow stem
    const keelY = -0.34 + Math.pow(Math.max(0, 1 - t * 2.1), 2.1) * 0.72;
    const chineY = -0.02 + Math.pow(1 - t, 2.2) * 0.24;

    for (let ir = 0; ir <= segRing; ir++) {
      const s = ir / segRing; // 0 = port deck edge, 0.5 = keel, 1 = stbd deck edge
      const side = (s - 0.5) * 2.0; // -1..1
      const absS = Math.abs(side);

      let x, y;
      if (absS >= 0.62) {
        // Upper flared hull side
        const u = (absS - 0.62) / 0.38;
        x = Math.sign(side) * halfBeam * (0.94 + u * 0.08);
        y = chineY + (deckY - chineY) * u;
      } else {
        // V-shaped planing bottom
        const u = absS / 0.62;
        x = Math.sign(side) * halfBeam * 0.94 * u;
        y = keelY + (chineY - keelY) * Math.pow(u, 0.85);
      }

      positions.push(x, y, z);
      uvs.push(t * 2.6, s * 1.4);
      // Darker AO under waterline/chine and around stem crease
      const ao = 0.42 + Math.min(1, Math.max(0, (y + 0.12) / 0.85)) * 0.58;
      aos.push(ao);
    }
  }

  const row = segRing + 1;
  for (let iz = 0; iz < segZ; iz++) {
    for (let ir = 0; ir < segRing; ir++) {
      const a = iz * row + ir;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices.push(a, b, c);
      indices.push(b, d, c);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute('aAO', new THREE.Float32BufferAttribute(aos, 1));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

// Flat deck shape matching the hull outline with a cutout cockpit recess
function buildDeckGeometry() {
  const shape = new THREE.Shape();
  const seg = 20;
  for (let i = 0; i <= seg; i++) {
    const t = i / seg;
    const z = -2.85 + t * 5.2;
    const bowCurve = Math.pow(Math.sin(Math.min(1, t / 0.56) * Math.PI * 0.5), 0.72);
    const sternTaper = t > 0.65 ? 1.0 - Math.pow((t - 0.65) / 0.35, 1.8) * 0.14 : 1.0;
    const x = Math.max(0.03, 0.96 * bowCurve * sternTaper) * 1.01;
    if (i === 0) shape.moveTo(x, -z);
    else shape.lineTo(x, -z);
  }
  for (let i = seg; i >= 0; i--) {
    const t = i / seg;
    const z = -2.85 + t * 5.2;
    const bowCurve = Math.pow(Math.sin(Math.min(1, t / 0.56) * Math.PI * 0.5), 0.72);
    const sternTaper = t > 0.65 ? 1.0 - Math.pow((t - 0.65) / 0.35, 1.8) * 0.14 : 1.0;
    const x = -Math.max(0.03, 0.96 * bowCurve * sternTaper) * 1.01;
    shape.lineTo(x, -z);
  }
  shape.closePath();

  // Cockpit hole
  const hole = new THREE.Path();
  hole.moveTo(-0.56, 0.15);
  hole.lineTo(0.56, 0.15);
  hole.lineTo(0.56, -1.55);
  hole.lineTo(-0.56, -1.55);
  hole.closePath();
  shape.holes.push(hole);

  const g = new THREE.ShapeGeometry(shape, 12);
  g.rotateX(-Math.PI / 2);

  // Bend deck slightly along the sheer line so it matches the hull gunwale!
  const pos = g.attributes.position;
  const ao = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i);
    const t = THREE.MathUtils.clamp((z + 2.85) / 5.2, 0, 1);
    const deckY = 0.68 - t * 0.20 + Math.pow(1 - t, 3.0) * 0.22;
    const x = Math.abs(pos.getX(i));
    const camber = Math.max(0, 1 - x * x * 1.05) * 0.085;
    pos.setY(i, deckY + camber);
    // Slight AO around cockpit rim coaming
    ao[i] = z > -0.2 && z < 1.65 && x < 0.66 ? 0.62 : 0.96;
  }
  g.setAttribute('aAO', new THREE.BufferAttribute(ao, 1));
  g.computeVertexNormals();
  return g;
}

export const BOAT_CONFIGS = [
  { id: 'player', name: 'You', hullColor: 0x6b351b, stripeColor: 0xf6c56e, jacketColor: 0xdc5a37, isPlayer: true },
  { id: 'rival1', name: 'Alder', hullColor: 0x8f2424, stripeColor: 0xf2eadb, jacketColor: 0x355c7d, isPlayer: false },
  { id: 'rival2', name: 'Kingfisher', hullColor: 0x1e5c5b, stripeColor: 0xeed9b0, jacketColor: 0xc29338, isPlayer: false },
  { id: 'rival3', name: 'Swallow', hullColor: 0x263f78, stripeColor: 0xf4e8d2, jacketColor: 0x456b41, isPlayer: false },
];

export function createBoats(shared, textures) {
  const hullGeom = buildHullGeometry();
  const deckGeom = buildDeckGeometry();
  const transomGeom = setUniformAO(new THREE.BoxGeometry(1.66, 0.72, 0.14), (x, y) => 0.45 + Math.max(0, (y + 0.36) / 0.72) * 0.5);
  const cockpitWellGeom = setUniformAO(new THREE.BoxGeometry(1.16, 0.42, 1.72), (x, y) => 0.22 + Math.max(0, (y + 0.21) / 0.42) * 0.3);
  const seatGeom = setUniformAO(new THREE.BoxGeometry(1.06, 0.18, 0.44), (x, y) => (y > 0 ? 0.65 : 0.3));
  const backrestGeom = setUniformAO(new THREE.BoxGeometry(1.06, 0.42, 0.12), (x, y) => 0.45 + (y + 0.2) * 0.4);
  const stripeGeom = setUniformAO(new THREE.BoxGeometry(0.14, 0.04, 2.55));
  const railGeom = setUniformAO(new THREE.BoxGeometry(0.06, 0.07, 4.4));
  const windshieldGeom = setUniformAO(new THREE.BoxGeometry(1.08, 0.28, 0.045));
  const motorGeom = setUniformAO(new THREE.BoxGeometry(0.32, 0.52, 0.38));
  const lowerUnitGeom = setUniformAO(new THREE.BoxGeometry(0.11, 0.48, 0.2));
  const torsoGeom = setUniformAO(new THREE.CylinderGeometry(0.18, 0.22, 0.5, 8));
  const headGeom = setUniformAO(new THREE.SphereGeometry(0.145, 10, 8));
  const hatGeom = setUniformAO(new THREE.CylinderGeometry(0.16, 0.16, 0.05, 10));
  const cleatGeom = setUniformAO(new THREE.BoxGeometry(0.06, 0.06, 0.22));
  const navLightGeom = setUniformAO(new THREE.SphereGeometry(0.05, 8, 6));

  const cockpitMat = createSurfaceMaterial(shared, {
    baseColor: 0x2a1b13,
    flatRough: 0.72,
    map: textures.planks.map,
    normalMap: textures.planks.normalMap,
    roughnessMap: textures.planks.roughnessMap,
    aoMap: textures.planks.aoMap,
    uvScale: [1.5, 1.5],
    useVertexAO: true,
    isBoat: true,
  });

  const chromeMat = createSurfaceMaterial(shared, {
    baseColor: 0xe2d2b5,
    flatRough: 0.14,
    metal: 0.92,
    useVertexAO: true,
    isBoat: true,
  });

  const glassMat = new THREE.MeshBasicMaterial({
    color: 0xaad0e6,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });

  const motorMat = createSurfaceMaterial(shared, {
    baseColor: 0x20242c,
    flatRough: 0.24,
    metal: 0.55,
    useVertexAO: true,
    isBoat: true,
  });

  const skinMat = createSurfaceMaterial(shared, {
    baseColor: 0xdca984,
    flatRough: 0.62,
    useVertexAO: true,
    isBoat: true,
  });

  const boats = [];
  for (let i = 0; i < BOAT_CONFIGS.length; i++) {
    const cfg = BOAT_CONFIGS[i];
    const group = new THREE.Group();
    group.userData.isBoat = true;

    // Glossy varnished mahogany hull (double-sided so cockpit rim looks thick)
    const hullMat = createSurfaceMaterial(shared, {
      baseColor: cfg.hullColor,
      flatRough: 0.12,
      metal: 0.08,
      map: textures.planks.map,
      normalMap: textures.planks.normalMap,
      roughnessMap: textures.planks.roughnessMap,
      aoMap: textures.planks.aoMap,
      uvScale: [1.2, 1.0],
      normalStrength: 0.65,
      useVertexAO: true,
      side: THREE.DoubleSide,
      wetNearWater: true,
      isBoat: true,
      tintByLum: !cfg.isPlayer,
    });

    const deckMat = createSurfaceMaterial(shared, {
      baseColor: cfg.isPlayer ? 0xb56c36 : cfg.hullColor,
      flatRough: 0.11,
      metal: 0.05,
      map: textures.planks.map,
      normalMap: textures.planks.normalMap,
      roughnessMap: textures.planks.roughnessMap,
      aoMap: textures.planks.aoMap,
      uvScale: [0.55, 0.55],
      normalStrength: 0.85,
      useVertexAO: true,
      isBoat: true,
      tintByLum: !cfg.isPlayer,
    });

    const stripeMat = createSurfaceMaterial(shared, {
      baseColor: cfg.stripeColor,
      flatRough: 0.16,
      metal: 0.12,
      useVertexAO: true,
      isBoat: true,
    });

    const hull = new THREE.Mesh(hullGeom, hullMat);
    hull.castShadow = true;
    hull.receiveShadow = true;
    group.add(hull);

    const deck = new THREE.Mesh(deckGeom, deckMat);
    deck.castShadow = true;
    deck.receiveShadow = true;
    group.add(deck);

    const transom = new THREE.Mesh(transomGeom, hullMat);
    transom.position.set(0, 0.14, 2.30);
    group.add(transom);

    // Dark recessed cockpit well (heavily ambient-occluded inside!)
    const well = new THREE.Mesh(cockpitWellGeom, cockpitMat);
    well.position.set(0, 0.30, 0.72);
    group.add(well);

    const seat = new THREE.Mesh(seatGeom, stripeMat);
    seat.position.set(0, 0.36, 1.12);
    group.add(seat);

    const backrest = new THREE.Mesh(backrestGeom, stripeMat);
    backrest.position.set(0, 0.54, 1.32);
    backrest.rotation.x = -0.18;
    group.add(backrest);

    // Racing center stripe along the bow deck
    const stripe = new THREE.Mesh(stripeGeom, stripeMat);
    stripe.position.set(0, 0.79, -1.42);
    stripe.rotation.x = 0.085;
    group.add(stripe);

    // Brass rub-rails & cleats
    for (const s of [-1, 1]) {
      const cleatBow = new THREE.Mesh(cleatGeom, chromeMat);
      cleatBow.position.set(s * 0.42, 0.74, -1.45);
      group.add(cleatBow);

      const cleatStern = new THREE.Mesh(cleatGeom, chromeMat);
      cleatStern.position.set(s * 0.62, 0.56, 2.02);
      group.add(cleatStern);
    }

    // Raked windshield + brass frame
    const ws = new THREE.Mesh(windshieldGeom, glassMat);
    ws.position.set(0, 0.76, -0.22);
    ws.rotation.x = -0.58;
    group.add(ws);

    const wsBar = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.04, 0.055), chromeMat);
    wsBar.position.set(0, 0.87, -0.14);
    group.add(wsBar);

    // Outboard racing motor at stern
    const motor = new THREE.Mesh(motorGeom, motorMat);
    motor.position.set(0, 0.62, 2.54);
    group.add(motor);
    const lowerUnit = new THREE.Mesh(lowerUnitGeom, motorMat);
    lowerUnit.position.set(0, 0.14, 2.56);
    group.add(lowerUnit);

    // Driver seated in the cockpit
    const jacketMat = createSurfaceMaterial(shared, {
      baseColor: cfg.jacketColor,
      flatRough: 0.76,
      useVertexAO: true,
      isBoat: true,
    });
    const driver = new THREE.Group();
    driver.position.set(0, 0.62, 0.96);
    const torso = new THREE.Mesh(torsoGeom, jacketMat);
    driver.add(torso);
    const head = new THREE.Mesh(headGeom, skinMat);
    head.position.set(0, 0.36, 0.0);
    driver.add(head);
    const cap = new THREE.Mesh(hatGeom, stripeMat);
    cap.position.set(0, 0.45, -0.02);
    driver.add(cap);
    group.add(driver);

    // Warm stern lantern mounted on a slim brass mast (grounded onto the stern deck!)
    if (cfg.isPlayer) {
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.024, 0.46, 6), chromeMat);
      mast.position.set(0.56, 0.72, 2.12);
      group.add(mast);
      const sternLantern = new THREE.Mesh(
        navLightGeom,
        new THREE.MeshBasicMaterial({ color: 0xffd584 })
      );
      sternLantern.position.set(0.56, 0.96, 2.12);
      group.add(sternLantern);
    }

    // Bow spray emblem rail
    const gunwale = new THREE.Mesh(railGeom, chromeMat);
    gunwale.visible = false;
    group.add(gunwale);

    boats.push({
      ...cfg,
      index: i,
      group,
      x: 0,
      z: 0,
      heading: 0, // 0 points straight along -Z
      speed: 0,
      lateralVel: 0,
      roll: 0,
      pitch: 0,
      bobPhase: i * 1.7,
      finished: false,
      finishTime: 0,
      // AI personality parameters
      aiBaseSpeed: 21.8 + (i - 1) * 1.35,
      aiLaneOffset: [-6.4, 2.8, 7.2][Math.max(0, i - 1)] || 0,
      aiWeavePhase: i * 2.1,
    });
  }

  return boats;
}
