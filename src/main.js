import * as THREE from 'three';
import { COURSE, QUALITY, STAGE_NAMES, SUN_DIR } from './config.js';
import { clamp, lerp } from './noise.js';
import { riverCenterX, riverHalfWidth, riverTangent } from './river.js';
import { buildProceduralTextures } from './textures.js';
import {
  createBloomExtractMaterial,
  createBlurMaterial,
  createPostMaterial,
  createSharedUniforms,
  createVolumetricMaterial,
} from './shaders.js';
import { createBoats } from './boats.js';
import { createWorld } from './world.js';
import { createSpraySystem } from './particles.js';

// State
let currentStage = 12; // Full 12-upgrade pipeline active by default ([ / ] steps stages 0..12)
let raceState = 'ready'; // 'ready' | 'racing' | 'finished'
let raceTime = 0;
let simTime = 0;
let dynamicScale = 1.0;

// DOM refs
const canvas = document.getElementById('game-canvas');
const shell = document.querySelector('.game-shell');
const overlay = document.getElementById('overlay');
const overlayTitle = document.getElementById('overlay-title');
const overlaySubtitle = document.getElementById('overlay-subtitle');
const overlayResults = document.getElementById('overlay-results');
const startBtn = document.getElementById('start-btn');
const hudPos = document.getElementById('hud-pos');
const hudTime = document.getElementById('hud-time');
const hudSpeed = document.getElementById('hud-speed');
const hudDist = document.getElementById('hud-dist');
const hudProgressFill = document.getElementById('hud-progress-fill');
const hudProgressMarkers = document.getElementById('hud-progress-markers');
const stageBadge = document.getElementById('stage-badge');
const touchLeft = document.getElementById('touch-left');
const touchRight = document.getElementById('touch-right');

// WebGL 2 Renderer
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
  stencil: false,
  preserveDrawingBuffer: true, // helpful for reliable canvas inspection
});
renderer.setClearColor(0x18202c, 1);
renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // our shaders handle gamma explicitly per stage
renderer.toneMapping = THREE.NoToneMapping;

const supportsHalfFloat =
  renderer.capabilities.isWebGL2 &&
  (renderer.extensions.has('EXT_color_buffer_float') ||
    renderer.extensions.has('EXT_color_buffer_half_float'));
const hdrType = supportsHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;

// Scene & cameras
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.4, 1500);
const reflCamera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.4, 1500);

// Dual shadow cascade orthographic cameras (Upgrade 6)
const sunDirVec = new THREE.Vector3(SUN_DIR.x, SUN_DIR.y, SUN_DIR.z).normalize();
const shadowNearCam = new THREE.OrthographicCamera(-34, 34, 34, -34, 10, 260);
const shadowFarCam = new THREE.OrthographicCamera(-165, 165, 165, -165, 10, 620);

// Build procedural textures & world
const textures = buildProceduralTextures();
const shared = createSharedUniforms(textures);
const world = createWorld(shared, textures);
scene.add(world.root);

const boats = createBoats(shared, textures);
for (const b of boats) scene.add(b.group);

const spray = createSpraySystem(shared, textures);
scene.add(spray.group);

// Progress bar boat markers
const markerEls = boats.map((b) => {
  const el = document.createElement('div');
  el.className = b.isPlayer ? 'hud-marker player' : 'hud-marker';
  if (!b.isPlayer) el.style.background = '#' + b.hullColor.toString(16).padStart(6, '0');
  hudProgressMarkers.appendChild(el);
  return el;
});

// Offscreen render targets
function createDepthRT(w, h) {
  const rt = new THREE.WebGLRenderTarget(w, h, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    depthBuffer: true,
  });
  rt.depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
  rt.depthTexture.minFilter = THREE.NearestFilter;
  rt.depthTexture.magFilter = THREE.NearestFilter;
  return rt;
}

const shadowNearRT = createDepthRT(QUALITY.shadowNearSize, QUALITY.shadowNearSize);
const shadowFarRT = createDepthRT(QUALITY.shadowFarSize, QUALITY.shadowFarSize);
shared.uShadowNearTex.value = shadowNearRT.depthTexture;
shared.uShadowFarTex.value = shadowFarRT.depthTexture;

let reflRT = new THREE.WebGLRenderTarget(256, 256, {
  minFilter: THREE.LinearFilter,
  magFilter: THREE.LinearFilter,
  type: hdrType,
  depthBuffer: true,
});
shared.uReflectionTex.value = reflRT.texture;

let sceneRT = new THREE.WebGLRenderTarget(256, 256, {
  minFilter: THREE.LinearFilter,
  magFilter: THREE.LinearFilter,
  type: hdrType,
  depthBuffer: true,
});
sceneRT.depthTexture = new THREE.DepthTexture(256, 256, THREE.UnsignedIntType);
sceneRT.depthTexture.minFilter = THREE.NearestFilter;
sceneRT.depthTexture.magFilter = THREE.NearestFilter;

let boatMaskRT = new THREE.WebGLRenderTarget(128, 128, {
  minFilter: THREE.LinearFilter,
  magFilter: THREE.LinearFilter,
  depthBuffer: true,
});

let volRT = new THREE.WebGLRenderTarget(128, 128, {
  minFilter: THREE.LinearFilter,
  magFilter: THREE.LinearFilter,
  type: hdrType,
  depthBuffer: false,
});

let bloomRT1 = new THREE.WebGLRenderTarget(128, 128, {
  minFilter: THREE.LinearFilter,
  magFilter: THREE.LinearFilter,
  type: hdrType,
  depthBuffer: false,
});
let bloomRT2 = bloomRT1.clone();

// Fullscreen post-processing quad scene
const quadScene = new THREE.Scene();
const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const quadGeo = new THREE.PlaneGeometry(2, 2);
const volMat = createVolumetricMaterial(shared);
const postMat = createPostMaterial();
const bloomExtractMat = createBloomExtractMaterial();
const blurMat = createBlurMaterial();
const quadMesh = new THREE.Mesh(quadGeo, postMat);
quadScene.add(quadMesh);

// Boat mask override material (Upgrade 11)
const boatMaskWhite = new THREE.MeshBasicMaterial({ color: 0xffffff });

// Matrices for motion blur & planar reflection
const reflBiasMat = new THREE.Matrix4();
const prevViewProj = new THREE.Matrix4();
const currViewProj = new THREE.Matrix4();
const invViewProj = new THREE.Matrix4();
const invProj = new THREE.Matrix4();
const invView = new THREE.Matrix4();
let hasPrevMatrix = false;

// Sizing with dynamic resolution scaling
function resizeTargets() {
  const w = Math.max(1, window.innerWidth);
  const h = Math.max(1, window.innerHeight);
  const targetPR = clamp(QUALITY.maxPixelRatio * dynamicScale, QUALITY.minPixelRatio, QUALITY.maxPixelRatio);

  renderer.setPixelRatio(targetPR);
  renderer.setSize(w, h, false);

  const rw = Math.max(64, Math.floor(w * targetPR));
  const rh = Math.max(64, Math.floor(h * targetPR));
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  reflCamera.aspect = camera.aspect;
  reflCamera.fov = camera.fov;
  reflCamera.updateProjectionMatrix();

  shared.uResolution.value.set(rw, rh);
  postMat.uniforms.uResolution.value.set(rw, rh);

  sceneRT.setSize(rw, rh);
  boatMaskRT.setSize(Math.max(64, Math.floor(rw * 0.5)), Math.max(64, Math.floor(rh * 0.5)));

  const rfw = Math.max(64, Math.floor(rw * QUALITY.reflectionScale));
  const rfh = Math.max(64, Math.floor(rh * QUALITY.reflectionScale));
  reflRT.setSize(rfw, rfh);

  const vw = Math.max(64, Math.floor(rw * QUALITY.volumetricScale));
  const vh = Math.max(64, Math.floor(rh * QUALITY.volumetricScale));
  volRT.setSize(vw, vh);

  const bw = Math.max(48, Math.floor(rw * 0.35));
  const bh = Math.max(48, Math.floor(rh * 0.35));
  bloomRT1.setSize(bw, bh);
  bloomRT2.setSize(bw, bh);
}

window.addEventListener('resize', resizeTargets);

// Input handling: Arrow keys + WASD + Mobile left/right screen hold!
const keys = { left: false, right: false, up: false, down: false };
const activeTouches = new Map();

function updateTouchVisuals() {
  let l = false,
    r = false;
  for (const side of activeTouches.values()) {
    if (side === 'left') l = true;
    else r = true;
  }
  touchLeft.classList.toggle('active', l);
  touchRight.classList.toggle('active', r);
}

window.addEventListener('keydown', (e) => {
  if (e.code === 'ArrowLeft' || e.code === 'KeyA') keys.left = true;
  if (e.code === 'ArrowRight' || e.code === 'KeyD') keys.right = true;
  if (e.code === 'ArrowUp' || e.code === 'KeyW') keys.up = true;
  if (e.code === 'ArrowDown' || e.code === 'KeyS') keys.down = true;
  if (e.code === 'KeyR') startRace();
  if (e.code === 'BracketLeft') setStage(Math.max(0, currentStage - 1));
  if (e.code === 'BracketRight') setStage(Math.min(12, currentStage + 1));
  if ((e.code === 'Space' || e.code === 'Enter') && raceState !== 'racing') {
    e.preventDefault();
    startRace();
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'ArrowLeft' || e.code === 'KeyA') keys.left = false;
  if (e.code === 'ArrowRight' || e.code === 'KeyD') keys.right = false;
  if (e.code === 'ArrowUp' || e.code === 'KeyW') keys.up = false;
  if (e.code === 'ArrowDown' || e.code === 'KeyS') keys.down = false;
});

function bindTouchSteer(el, side) {
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.setPointerCapture?.(e.pointerId);
    activeTouches.set(e.pointerId, side);
    updateTouchVisuals();
  });
  const end = (e) => {
    activeTouches.delete(e.pointerId);
    updateTouchVisuals();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('pointerleave', end);
}
bindTouchSteer(touchLeft, 'left');
bindTouchSteer(touchRight, 'right');

function getSteerInput() {
  let steer = 0;
  if (keys.left) steer += 1; // +heading turns left (counter-clockwise around +Y looking from above)
  if (keys.right) steer -= 1;
  for (const side of activeTouches.values()) {
    steer += side === 'left' ? 1 : -1;
  }
  return clamp(steer, -1, 1);
}

// Race reset / start
function resetBoats() {
  const startOffsets = [
    { x: 0.0, z: COURSE.startZ }, // player in crisp foreground center!
    { x: -7.2, z: COURSE.startZ - 4.5 }, // rival 1 left-ahead
    { x: 6.8, z: COURSE.startZ - 6.2 }, // rival 2 right-ahead
    { x: -1.8, z: COURSE.startZ - 11.5 }, // rival 3 further ahead on the curve
  ];
  const cx0 = riverCenterX(COURSE.startZ);
  for (let i = 0; i < boats.length; i++) {
    const b = boats[i];
    const off = startOffsets[i];
    b.x = cx0 + off.x;
    b.z = off.z;
    const tan = riverTangent(b.z);
    b.heading = Math.atan2(-tan.x, -tan.z);
    b.speed = raceState === 'ready' ? 0 : 8;
    b.lateralVel = 0;
    b.roll = 0;
    b.pitch = 0;
    b.finished = false;
    b.finishTime = 0;
    syncBoatMesh(b, 0);
  }
  hasPrevMatrix = false;
}

function syncBoatMesh(b, t) {
  const bob = Math.sin(t * 2.6 + b.bobPhase) * 0.055;
  b.group.position.set(b.x, COURSE.waterLevel + bob, b.z);
  b.group.rotation.order = 'YXZ';
  b.group.rotation.y = b.heading;
  b.group.rotation.x = b.pitch;
  b.group.rotation.z = b.roll;

  shared.uBoatPos.value[b.index].set(b.x, COURSE.waterLevel, b.z);
  shared.uBoatDir.value[b.index].set(-Math.sin(b.heading), 0, -Math.cos(b.heading));
  shared.uBoatSpeed.value[b.index] = b.speed;
}

function startRace() {
  raceState = 'racing';
  raceTime = 0;
  resetBoats();
  overlay.classList.add('hidden');
  overlayResults.hidden = true;
  shell.classList.add('racing');
}

startBtn.addEventListener('click', startRace);

function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const d = Math.floor((sec * 10) % 10);
  return `${m}:${String(s).padStart(2, '0')}.${d}`;
}

function finishRace() {
  raceState = 'finished';
  shell.classList.remove('racing');
  const player = boats[0];
  if (!player.finished) {
    player.finished = true;
    player.finishTime = raceTime;
  }

  // Estimate finish times for rivals still behind
  const standings = [...boats].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return a.z - b.z;
  });

  const myPlace = standings.findIndex((b) => b.isPlayer) + 1;
  const ordinal = ['1st', '2nd', '3rd', '4th'][myPlace - 1] || `${myPlace}th`;
  overlayTitle.textContent = myPlace === 1 ? 'Victory at the Bridge!' : `Finished ${ordinal}`;
  overlaySubtitle.textContent = `Crossed the village line in ${formatTime(player.finishTime)}.`;
  overlayResults.innerHTML = standings
    .map((b, idx) => {
      const timeText = b.finished
        ? formatTime(b.finishTime)
        : `+${((b.z - COURSE.finishZ) / 22).toFixed(1)}s`;
      return `<div class="result-row ${b.isPlayer ? 'me' : ''}"><span>${idx + 1}. ${b.name}</span><span>${timeText}</span></div>`;
    })
    .join('');
  overlayResults.hidden = false;
  startBtn.textContent = 'Race Again';
  overlay.classList.remove('hidden');
}

// Boat physics + river bank sliding + rival AI + boat-to-boat separation
function stepSimulation(dt) {
  simTime += dt;
  shared.uTime.value = simTime;

  if (raceState === 'racing') {
    raceTime += dt;
  }

  const player = boats[0];
  const steerIn = getSteerInput();

  for (let i = 0; i < boats.length; i++) {
    const b = boats[i];
    if (raceState === 'ready') {
      syncBoatMesh(b, simTime);
      continue;
    }

    if (b.isPlayer) {
      // Smooth auto-cruise throttle: effortless with just ←/→ or touch left/right, ↑ boosts, ↓ slows
      let targetSpeed = b.finished ? 10.5 : 23.8;
      if (!b.finished) {
        if (keys.up) targetSpeed = 28.5;
        if (keys.down) targetSpeed = 12.5;
        if (Math.abs(steerIn) > 0.1) targetSpeed *= 0.94;
      }
      b.speed = lerp(b.speed, targetSpeed, clamp(dt * (keys.up ? 2.4 : 1.9), 0, 1));

      const turnRate = 1.65 * (0.55 + 0.45 * clamp(b.speed / 22, 0, 1.2));
      const steerVal = b.finished ? 0 : steerIn;
      b.heading += steerVal * turnRate * dt;
      // Gently align with river direction slightly only when finished
      if (b.finished) {
        const tan = riverTangent(b.z);
        const targetH = Math.atan2(-tan.x, -tan.z);
        b.heading = lerp(b.heading, targetH, clamp(dt * 1.5, 0, 1));
      }
      b.roll = lerp(b.roll, steerVal * 0.24 * clamp(b.speed / 20, 0, 1), clamp(dt * 6.5, 0, 1));
      b.pitch = lerp(b.pitch, clamp((targetSpeed - b.speed) * 0.008, -0.04, 0.085) + 0.035 * clamp(b.speed / 24, 0, 1), clamp(dt * 4.5, 0, 1));
    } else {
      // Smart rival AI following the winding river spline with gentle rubber-banding
      const lookZ = b.z - 22;
      const weave = Math.sin(simTime * 0.55 + b.aiWeavePhase) * 3.0;
      const targetX = riverCenterX(lookZ) + clamp(b.aiLaneOffset + weave, -riverHalfWidth(lookZ) + 4.2, riverHalfWidth(lookZ) - 4.2);
      const dx = targetX - b.x;
      const dz = lookZ - b.z;
      const targetH = Math.atan2(-dx, -dz);
      let diff = targetH - b.heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      b.heading += clamp(diff * 2.4, -1.6, 1.6) * dt;

      // Subtle rubber banding keeps races thrilling right up to the stone bridge!
      const gap = b.z - player.z; // >0 means rival is behind
      const catchup = clamp(gap * 0.06, -2.4, 3.8);
      const targetSpd = b.finished ? 9.5 : b.aiBaseSpeed + catchup;
      b.speed = lerp(b.speed, targetSpd, clamp(dt * 1.8, 0, 1));
      b.roll = lerp(b.roll, clamp(diff * 0.25, -0.22, 0.22), clamp(dt * 5.0, 0, 1));
      b.pitch = lerp(b.pitch, 0.04 * clamp(b.speed / 22, 0, 1), clamp(dt * 4, 0, 1));
    }

    // Move along heading
    b.x += -Math.sin(b.heading) * b.speed * dt;
    b.z += -Math.cos(b.heading) * b.speed * dt;

    // Riverbank collision slide (keeps boats smoothly inside the winding river)
    const cx = riverCenterX(b.z);
    const hw = riverHalfWidth(b.z) - 2.15;
    if (b.x < cx - hw) {
      b.x = cx - hw;
      const tan = riverTangent(b.z);
      const tH = Math.atan2(-tan.x, -tan.z);
      b.heading = lerp(b.heading, tH, clamp(dt * 5.5, 0, 1));
      b.speed *= 1 - dt * 0.9;
    } else if (b.x > cx + hw) {
      b.x = cx + hw;
      const tan = riverTangent(b.z);
      const tH = Math.atan2(-tan.x, -tan.z);
      b.heading = lerp(b.heading, tH, clamp(dt * 5.5, 0, 1));
      b.speed *= 1 - dt * 0.9;
    }

    // Check finish line crossing
    if (!b.finished && b.z <= COURSE.finishZ) {
      b.finished = true;
      b.finishTime = raceTime;
      if (b.isPlayer) finishRace();
    }

    // Keep boats before back edge of world after finish
    if (b.z < COURSE.bridgeZ - 38) {
      b.speed = lerp(b.speed, 0, dt * 2.5);
      b.z = Math.max(b.z, COURSE.bridgeZ - 48);
    }

    syncBoatMesh(b, simTime);
  }

  // Soft boat-to-boat separation so rivals bounce gently instead of overlapping
  for (let i = 0; i < boats.length; i++) {
    for (let j = i + 1; j < boats.length; j++) {
      const a = boats[i];
      const b = boats[j];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const d = Math.hypot(dx, dz);
      const minD = 3.1;
      if (d > 0.01 && d < minD) {
        const push = (minD - d) * 0.5;
        const nx = dx / d;
        const nz = dz / d;
        a.x -= nx * push;
        a.z -= nz * push;
        b.x += nx * push;
        b.z += nz * push;
      }
    }
  }

  // Update live wake trail texture & spray particles!
  world.updateWake(dt, boats);
  spray.update(dt, boats, currentStage);
}

// Camera override for automated screenshot verification
let cameraOverride = null;

function updateChaseCamera(dt, instant = false) {
  if (cameraOverride) {
    camera.position.copy(cameraOverride.pos);
    camera.lookAt(cameraOverride.look);
    camera.updateMatrixWorld();
    return;
  }

  const p = boats[0];
  const fx = -Math.sin(p.heading);
  const fz = -Math.cos(p.heading);

  const followDist = raceState === 'ready' ? 12.2 : 10.6;
  const followHeight = raceState === 'ready' ? 4.35 : 3.95;
  const targetPos = new THREE.Vector3(p.x - fx * followDist, COURSE.waterLevel + followHeight, p.z - fz * followDist);
  const targetLook = new THREE.Vector3(p.x + fx * 18.0, COURSE.waterLevel + 1.65, p.z + fz * 18.0);

  if (instant) {
    camera.position.copy(targetPos);
    camera.lookAt(targetLook);
  } else {
    const k = clamp(dt * 5.2, 0, 1);
    camera.position.lerp(targetPos, k);
    // Look smoothly ahead down the river
    const currLook = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).multiplyScalar(20).add(camera.position);
    currLook.lerp(targetLook, clamp(dt * 6.5, 0, 1));
    camera.lookAt(currLook);
  }

  // Subtle speed-based FOV kick
  const targetFov = 55 + clamp(p.speed / 28, 0, 1) * 9;
  if (Math.abs(camera.fov - targetFov) > 0.05) {
    camera.fov = lerp(camera.fov, targetFov, instant ? 1 : clamp(dt * 3, 0, 1));
    camera.updateProjectionMatrix();
  }
  camera.updateMatrixWorld();
}

function updateHUD() {
  const player = boats[0];
  let ahead = 0;
  for (let i = 1; i < boats.length; i++) {
    if (boats[i].z < player.z) ahead++;
  }
  hudPos.innerHTML = `${ahead + 1}<small>/4</small>`;
  hudTime.textContent = formatTime(raceTime);
  hudSpeed.textContent = String(Math.round(player.speed * 1.4));

  const remaining = Math.max(0, Math.round(player.z - COURSE.finishZ));
  hudDist.textContent = player.finished ? 'Finish!' : `${remaining} m to bridge`;

  const prog = clamp((COURSE.startZ - player.z) / (COURSE.startZ - COURSE.finishZ), 0, 1);
  hudProgressFill.style.width = `${(prog * 100).toFixed(1)}%`;

  for (let i = 0; i < boats.length; i++) {
    const bp = clamp((COURSE.startZ - boats[i].z) / (COURSE.startZ - COURSE.finishZ), 0, 1);
    markerEls[i].style.left = `${(bp * 100).toFixed(1)}%`;
  }
}

// Render dual sun shadow cascades (Upgrade 6)
function renderShadows() {
  if (currentStage < 6) return;

  const p = boats[0];
  const fx = -Math.sin(p.heading);
  const fz = -Math.cos(p.heading);

  // Near crisp shadow cascade centered slightly ahead of player boat
  const nearCenter = new THREE.Vector3(p.x + fx * 12, 1.5, p.z + fz * 12);
  shadowNearCam.position.copy(nearCenter).addScaledVector(sunDirVec, 110);
  shadowNearCam.lookAt(nearCenter);
  shadowNearCam.updateMatrixWorld();
  shadowNearCam.updateProjectionMatrix();
  shared.uShadowNearMat.value.multiplyMatrices(shadowNearCam.projectionMatrix, shadowNearCam.matrixWorldInverse);

  // Far wide valley shadow cascade covering hills, trees, village & bridge
  const farCenter = new THREE.Vector3(riverCenterX(p.z - 85), 4.0, p.z - 85);
  shadowFarCam.position.copy(farCenter).addScaledVector(sunDirVec, 240);
  shadowFarCam.lookAt(farCenter);
  shadowFarCam.updateMatrixWorld();
  shadowFarCam.updateProjectionMatrix();
  shared.uShadowFarMat.value.multiplyMatrices(shadowFarCam.projectionMatrix, shadowFarCam.matrixWorldInverse);

  // Hide water, sky dome, and particles so they don't shadow the river!
  const prevWaterVis = world.waterMesh.visible;
  const prevSkyVis = world.skyDome.visible;
  const prevSprayVis = spray.group.visible;
  world.waterMesh.visible = false;
  world.skyDome.visible = false;
  spray.group.visible = false;

  // Avoid sampling the active shadow RT while rendering to it
  const prevNearTex = shared.uShadowNearTex.value;
  const prevFarTex = shared.uShadowFarTex.value;
  shared.uStage.value = 0; // fast depth-only pass with alphaTest leaf cutouts intact!
  shared.uShadowNearTex.value = textures.foam;
  shared.uShadowFarTex.value = textures.foam;

  renderer.setRenderTarget(shadowNearRT);
  renderer.clear();
  renderer.render(scene, shadowNearCam);

  renderer.setRenderTarget(shadowFarRT);
  renderer.clear();
  renderer.render(scene, shadowFarCam);

  shared.uStage.value = currentStage;
  shared.uShadowNearTex.value = prevNearTex;
  shared.uShadowFarTex.value = prevFarTex;
  world.waterMesh.visible = prevWaterVis;
  world.skyDome.visible = prevSkyVis;
  spray.group.visible = prevSprayVis;
}

// Render mirrored planar reflection (Upgrade 7)
function renderPlanarReflection() {
  if (currentStage < 7) return;

  reflCamera.position.set(camera.position.x, -camera.position.y, camera.position.z);
  const lookDir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  const target = new THREE.Vector3(
    camera.position.x + lookDir.x * 50,
    -(camera.position.y + lookDir.y * 50),
    camera.position.z + lookDir.z * 50
  );
  reflCamera.up.set(0, 1, 0);
  reflCamera.lookAt(target);
  reflCamera.updateMatrixWorld();
  reflCamera.updateProjectionMatrix();

  reflBiasMat.multiplyMatrices(reflCamera.projectionMatrix, reflCamera.matrixWorldInverse);
  shared.uReflMatrix.value.copy(reflBiasMat);

  const prevWaterVis = world.waterMesh.visible;
  const prevSprayVis = spray.group.visible;
  world.waterMesh.visible = false;
  spray.group.visible = false;
  shared.uClipWaterY.value = -0.05;

  renderer.setRenderTarget(reflRT);
  renderer.clear();
  renderer.render(scene, reflCamera);

  shared.uClipWaterY.value = -9999.0;
  world.waterMesh.visible = prevWaterVis;
  spray.group.visible = prevSprayVis;
}

// Render crisp white mask of all 4 boats so motion blur keeps boats sharp! (Upgrade 11)
function renderBoatMask() {
  if (currentStage < 11) return;

  const prevBg = renderer.getClearColor(new THREE.Color());
  const prevAlpha = renderer.getClearAlpha();
  const prevWorldVis = world.root.visible;
  const prevSprayVis = spray.group.visible;
  world.root.visible = false;
  spray.group.visible = false;
  scene.overrideMaterial = boatMaskWhite;

  renderer.setClearColor(0x000000, 1);
  renderer.setRenderTarget(boatMaskRT);
  renderer.clear();
  renderer.render(scene, camera);

  scene.overrideMaterial = null;
  world.root.visible = prevWorldVis;
  spray.group.visible = prevSprayVis;
  renderer.setClearColor(prevBg, prevAlpha);
}

function renderFrame() {
  shared.uStage.value = currentStage;
  world.setStage(currentStage);

  // Dual soft shadows & planar reflection run before main pass
  renderShadows();
  renderPlanarReflection();

  // Keep sky dome centered on camera
  world.skyDome.position.copy(camera.position);

  // Stages 0..9 render straight to the screen for razor-sharp speed and clean stage comparison
  if (currentStage < 10) {
    renderer.setRenderTarget(null);
    renderer.clear();
    renderer.render(scene, camera);
    hasPrevMatrix = false;
    return;
  }

  // Stages 10..12: Render HDR main scene with DepthTexture -> Volumetric mist -> Boat Mask -> Motion Blur -> Bloom -> Color Grade!
  renderer.setRenderTarget(sceneRT);
  renderer.clear();
  renderer.render(scene, camera);

  currViewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  invViewProj.copy(currViewProj).invert();
  invProj.copy(camera.projectionMatrix).invert();
  invView.copy(camera.matrixWorld);
  if (!hasPrevMatrix) {
    prevViewProj.copy(currViewProj);
    hasPrevMatrix = true;
  }

  // Upgrade 10: Volumetric light raymarch through low river mist
  if (currentStage >= 10) {
    volMat.uniforms.uDepthTex.value = sceneRT.depthTexture;
    volMat.uniforms.uInvProj.value.copy(invProj);
    volMat.uniforms.uInvView.value.copy(invView);
    volMat.uniforms.uCameraPos.value.copy(camera.position);
    volMat.uniforms.uTime.value = simTime;
    quadMesh.material = volMat;
    renderer.setRenderTarget(volRT);
    renderer.render(quadScene, quadCam);
  }

  // Upgrade 11: Boat mask pass so boats stay razor sharp during motion blur
  renderBoatMask();

  // Upgrade 12: Soft separable HDR bloom
  if (currentStage >= 12) {
    bloomExtractMat.uniforms.uTex.value = sceneRT.texture;
    quadMesh.material = bloomExtractMat;
    renderer.setRenderTarget(bloomRT1);
    renderer.render(quadScene, quadCam);

    // Two Gaussian blur passes (wide velvety bloom)
    const bx = 1.6 / bloomRT1.width;
    const by = 1.6 / bloomRT1.height;
    for (let i = 0; i < 2; i++) {
      blurMat.uniforms.uTex.value = bloomRT1.texture;
      blurMat.uniforms.uDir.value.set(bx * (i + 1), 0);
      quadMesh.material = blurMat;
      renderer.setRenderTarget(bloomRT2);
      renderer.render(quadScene, quadCam);

      blurMat.uniforms.uTex.value = bloomRT2.texture;
      blurMat.uniforms.uDir.value.set(0, by * (i + 1));
      quadMesh.material = blurMat;
      renderer.setRenderTarget(bloomRT1);
      renderer.render(quadScene, quadCam);
    }
  }

  // Final composite pass
  postMat.uniforms.uStage.value = currentStage;
  postMat.uniforms.uTime.value = simTime;
  postMat.uniforms.uSceneTex.value = sceneRT.texture;
  postMat.uniforms.uDepthTex.value = sceneRT.depthTexture;
  postMat.uniforms.uVolTex.value = volRT.texture;
  postMat.uniforms.uBloomTex.value = bloomRT1.texture;
  postMat.uniforms.uBoatMaskTex.value = boatMaskRT.texture;
  postMat.uniforms.uPrevViewProj.value.copy(prevViewProj);
  postMat.uniforms.uInvViewProj.value.copy(invViewProj);

  quadMesh.material = postMat;
  renderer.setRenderTarget(null);
  renderer.render(quadScene, quadCam);

  prevViewProj.copy(currViewProj);
}

function setStage(s) {
  currentStage = clamp(Math.round(s), 0, 12);
  stageBadge.textContent = `FX ${currentStage}/12 · ${STAGE_NAMES[currentStage]}`;
  shared.uStage.value = currentStage;
  world.setStage(currentStage);
}

// Dynamic resolution governor: keeps framerate smooth on laptops & phones!
let fpsAccum = 0;
let fpsFrames = 0;
let lastFps = 60;

function adaptResolution(rawDt) {
  fpsAccum += rawDt;
  fpsFrames++;
  if (fpsAccum >= 1.25) {
    lastFps = fpsFrames / fpsAccum;
    fpsAccum = 0;
    fpsFrames = 0;
    if (lastFps < 36 && dynamicScale > 0.62) {
      dynamicScale = Math.max(0.62, dynamicScale - 0.12);
      resizeTargets();
    } else if (lastFps > 54 && dynamicScale < 1.0) {
      dynamicScale = Math.min(1.0, dynamicScale + 0.08);
      resizeTargets();
    }
  }
}

// Main loop
let lastNow = performance.now();
let loopPaused = false;
function loop(now) {
  requestAnimationFrame(loop);
  if (loopPaused) {
    lastNow = now;
    return;
  }
  const rawDt = Math.min(0.05, (now - lastNow) / 1000);
  lastNow = now;

  adaptResolution(rawDt);
  stepSimulation(rawDt);
  updateChaseCamera(rawDt, false);
  updateHUD();
  renderFrame();
}

// Init
setStage(currentStage);
resetBoats();
resizeTargets();
updateChaseCamera(0.016, true);
updateHUD();
requestAnimationFrame(loop);

// Clean inspection hook for automated screenshot checks & live stepping
window.__RACE__ = {
  setPaused(p) {
    loopPaused = !!p;
  },
  setStage(s) {
    setStage(s);
    renderFrame();
  },
  getStage() {
    return currentStage;
  },
  start() {
    startRace();
  },
  stepFrames(n = 20, dt = 0.04) {
    for (let i = 0; i < n; i++) {
      stepSimulation(dt);
      updateChaseCamera(dt, i === 0);
    }
    updateHUD();
    renderFrame();
  },
  setView(pos, look) {
    cameraOverride = {
      pos: new THREE.Vector3(pos[0], pos[1], pos[2]),
      look: new THREE.Vector3(look[0], look[1], look[2]),
    };
    updateChaseCamera(0.016, true);
    renderFrame();
  },
  clearView() {
    cameraOverride = null;
    updateChaseCamera(0.016, true);
    renderFrame();
  },
  placeAtProgress(frac) {
    const z = lerp(COURSE.startZ, COURSE.finishZ + 22, frac);
    const cx = riverCenterX(z);
    const tan = riverTangent(z);
    const h = Math.atan2(-tan.x, -tan.z);
    boats[0].x = cx;
    boats[0].z = z;
    boats[0].heading = h;
    boats[0].speed = 24;
    boats[1].x = cx - 5.6;
    boats[1].z = z - 6.5;
    boats[1].heading = h;
    boats[1].speed = 23;
    boats[2].x = cx + 6.2;
    boats[2].z = z - 11.0;
    boats[2].heading = h;
    boats[2].speed = 23.5;
    boats[3].x = cx - 1.5;
    boats[3].z = z - 16.5;
    boats[3].heading = h;
    boats[3].speed = 22.8;
    for (const b of boats) syncBoatMesh(b, simTime);
    updateChaseCamera(0.016, true);
    for (let i = 0; i < 18; i++) {
      world.updateWake(0.05, boats);
      spray.update(0.04, boats, currentStage);
    }
    hasPrevMatrix = false;
    renderFrame();
  },
  getInfo() {
    return {
      stage: currentStage,
      stageName: STAGE_NAMES[currentStage],
      raceState,
      fps: Math.round(lastFps),
      dynamicScale,
      player: { x: boats[0].x, z: boats[0].z, speed: boats[0].speed },
      isMobile: QUALITY.isMobile,
      errors: [],
    };
  },
};
