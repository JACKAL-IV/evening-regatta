import * as THREE from 'three';
import { COURSE, QUALITY } from './config.js';

// Upgrade 9: Hull edge & stern spray particle system
// - Thousands of fine droplets stretched along their velocity vector, each obeying gravity!
// - Soft billowing mist puffs trailing stern & bow splash!
export function createSpraySystem(shared, textures) {
  const count = QUALITY.sprayDroplets;
  const mistCount = QUALITY.mistParticles;

  // Elongated droplet geometry stretched along +Y in local space (rotated to velocity in vertex shader!)
  const dropGeo = new THREE.PlaneGeometry(0.055, 0.34);

  const pos = new Float32Array(count * 3);
  const vel = new Float32Array(count * 3);
  const life = new Float32Array(count); // remaining life
  const maxLife = new Float32Array(count);
  const scale = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    life[i] = 0;
    maxLife[i] = 0.5;
    scale[i] = 1;
    pos[i * 3 + 1] = -999;
  }

  const instDropGeo = new THREE.InstancedBufferGeometry();
  instDropGeo.index = dropGeo.index;
  instDropGeo.attributes.position = dropGeo.attributes.position;
  instDropGeo.attributes.uv = dropGeo.attributes.uv;
  instDropGeo.setAttribute('aPos', new THREE.InstancedBufferAttribute(pos, 3));
  instDropGeo.setAttribute('aVel', new THREE.InstancedBufferAttribute(vel, 3));
  instDropGeo.setAttribute('aLife', new THREE.InstancedBufferAttribute(life, 1));
  instDropGeo.setAttribute('aMaxLife', new THREE.InstancedBufferAttribute(maxLife, 1));
  instDropGeo.setAttribute('aScale', new THREE.InstancedBufferAttribute(scale, 1));
  instDropGeo.instanceCount = count;

  const dropMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uSunDir: shared.uSunDir,
      uStage: shared.uStage,
    },
    vertexShader: /* glsl */ `
      attribute vec3 aPos;
      attribute vec3 aVel;
      attribute float aLife;
      attribute float aMaxLife;
      attribute float aScale;
      varying vec2 vUv;
      varying float vAlpha;
      varying float vBacklit;
      uniform vec3 uSunDir;

      void main() {
        vUv = uv;
        float t = clamp(aLife / max(aMaxLife, 0.001), 0.0, 1.0);
        if (t <= 0.001) {
          vAlpha = 0.0;
          gl_Position = vec4(0.0, 0.0, -2.0, 1.0);
          return;
        }

        vec3 toCam = normalize(cameraPosition - aPos);
        float speed = length(aVel);
        vec3 dir = (speed > 0.01) ? aVel / speed : vec3(0.0, 1.0, 0.0);
        vec3 side = normalize(cross(dir, toCam));
        if (length(side) < 0.01) side = vec3(1.0, 0.0, 0.0);

        // Stretch droplet length cleanly along velocity magnitude!
        float stretch = clamp(0.6 + speed * 0.14, 0.65, 2.8) * aScale;
        float width = (0.75 + (1.0 - t) * 0.55) * aScale;
        vec3 worldPos = aPos + side * position.x * width + dir * position.y * stretch;

        vAlpha = smoothstep(0.0, 0.2, t) * smoothstep(1.0, 0.78, t) * 0.78;
        vBacklit = pow(clamp(dot(-toCam, normalize(uSunDir)), 0.0, 1.0), 2.5);
        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying float vAlpha;
      varying float vBacklit;
      uniform float uStage;

      void main() {
        if (vAlpha <= 0.01) discard;
        vec2 c = vUv * 2.0 - 1.0;
        float r2 = c.x * c.x * 1.4 + c.y * c.y;
        float mask = smoothstep(1.0, 0.18, r2);
        if (mask <= 0.02) discard;

        vec3 col = mix(vec3(0.84, 0.89, 0.94), vec3(1.55, 1.08, 0.68), vBacklit * 0.82);
        if (uStage < 12.0) col = pow(clamp(col / (col + vec3(1.0)), 0.0, 1.0), vec3(1.0 / 2.2));
        gl_FragColor = vec4(col, vAlpha * mask);
      }
    `,
  });

  const dropMesh = new THREE.Mesh(instDropGeo, dropMat);
  dropMesh.frustumCulled = false;

  // Soft billowing spray mist puffs
  const mistPos = new Float32Array(mistCount * 3);
  const mistVel = new Float32Array(mistCount * 3);
  const mistLife = new Float32Array(mistCount);
  const mistMax = new Float32Array(mistCount);
  const mistSize = new Float32Array(mistCount);
  for (let i = 0; i < mistCount; i++) {
    mistLife[i] = 0;
    mistMax[i] = 1;
    mistSize[i] = 1;
    mistPos[i * 3 + 1] = -999;
  }

  const mistGeo = new THREE.InstancedBufferGeometry();
  const q = new THREE.PlaneGeometry(1, 1);
  mistGeo.index = q.index;
  mistGeo.attributes.position = q.attributes.position;
  mistGeo.attributes.uv = q.attributes.uv;
  mistGeo.setAttribute('aPos', new THREE.InstancedBufferAttribute(mistPos, 3));
  mistGeo.setAttribute('aVel', new THREE.InstancedBufferAttribute(mistVel, 3));
  mistGeo.setAttribute('aLife', new THREE.InstancedBufferAttribute(mistLife, 1));
  mistGeo.setAttribute('aMaxLife', new THREE.InstancedBufferAttribute(mistMax, 1));
  mistGeo.setAttribute('aSize', new THREE.InstancedBufferAttribute(mistSize, 1));
  mistGeo.instanceCount = mistCount;

  const mistMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uPuffTex: { value: textures.softPuff },
      uSunDir: shared.uSunDir,
      uStage: shared.uStage,
    },
    vertexShader: /* glsl */ `
      attribute vec3 aPos;
      attribute float aLife;
      attribute float aMaxLife;
      attribute float aSize;
      varying vec2 vUv;
      varying float vAlpha;
      varying float vBacklit;
      uniform vec3 uSunDir;

      void main() {
        vUv = uv;
        float t = clamp(aLife / max(aMaxLife, 0.001), 0.0, 1.0);
        if (t <= 0.001) {
          vAlpha = 0.0;
          gl_Position = vec4(0.0, 0.0, -2.0, 1.0);
          return;
        }
        float s = aSize * (0.7 + (1.0 - t) * 1.65);
        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 wp = aPos + right * position.x * s + up * position.y * s;
        vec3 toCam = normalize(cameraPosition - aPos);
        vBacklit = pow(clamp(dot(-toCam, normalize(uSunDir)), 0.0, 1.0), 2.2);
        vAlpha = smoothstep(0.0, 0.25, t) * smoothstep(1.0, 0.72, t) * 0.14;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uPuffTex;
      uniform float uStage;
      varying vec2 vUv;
      varying float vAlpha;
      varying float vBacklit;
      void main() {
        if (vAlpha <= 0.005) discard;
        float a = texture2D(uPuffTex, vUv).a * vAlpha;
        vec3 col = mix(vec3(0.76, 0.80, 0.86), vec3(1.32, 0.90, 0.56), vBacklit * 0.85);
        if (uStage < 12.0) col = pow(clamp(col / (col + vec3(1.0)), 0.0, 1.0), vec3(1.0 / 2.2));
        gl_FragColor = vec4(col, a);
      }
    `,
  });

  const mistMesh = new THREE.Mesh(mistGeo, mistMat);
  mistMesh.frustumCulled = false;

  const group = new THREE.Group();
  group.add(dropMesh);
  group.add(mistMesh);

  let dropCursor = 0;
  let mistCursor = 0;
  let seed = 777;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  function spawnDrop(px, py, pz, vx, vy, vz, lifetime, sc) {
    const i = dropCursor;
    dropCursor = (dropCursor + 1) % count;
    pos[i * 3] = px;
    pos[i * 3 + 1] = py;
    pos[i * 3 + 2] = pz;
    vel[i * 3] = vx;
    vel[i * 3 + 1] = vy;
    vel[i * 3 + 2] = vz;
    life[i] = lifetime;
    maxLife[i] = lifetime;
    scale[i] = sc;
  }

  function spawnMist(px, py, pz, vx, vy, vz, lifetime, sz) {
    const i = mistCursor;
    mistCursor = (mistCursor + 1) % mistCount;
    mistPos[i * 3] = px;
    mistPos[i * 3 + 1] = py;
    mistPos[i * 3 + 2] = pz;
    mistVel[i * 3] = vx;
    mistVel[i * 3 + 1] = vy;
    mistVel[i * 3 + 2] = vz;
    mistLife[i] = lifetime;
    mistMax[i] = lifetime;
    mistSize[i] = sz;
  }

  function update(dt, boats, stage) {
    group.visible = stage >= 9;
    if (stage < 9) return;

    const gravity = 18.5;

    // Emit fine spray droplets from hull chines (both sides) and stern rooster tail!
    for (let b = 0; b < boats.length; b++) {
      const boat = boats[b];
      const spd = boat.speed;
      if (spd < 3.5) continue;

      const fx = -Math.sin(boat.heading);
      const fz = -Math.cos(boat.heading);
      const rx = Math.cos(boat.heading);
      const rz = -Math.sin(boat.heading);

      const rate = Math.min(1.4, spd / 18.0);
      const chineBurst = Math.ceil((QUALITY.isMobile ? 5 : 11) * rate);
      for (let k = 0; k < chineBurst; k++) {
        const side = rand() < 0.5 ? -1 : 1;
        const along = -1.6 + rand() * 2.2; // from bow shoulder back to midships
        const width = 0.88 + rand() * 0.2;
        const px = boat.x + fx * -along + rx * side * width;
        const pz = boat.z + fz * -along + rz * side * width;
        const py = COURSE.waterLevel + 0.04 + rand() * 0.09;

        const outSpd = (2.1 + rand() * 2.6) * rate;
        const upSpd = (1.1 + rand() * 1.9) * rate;
        const fwdCarry = spd * (0.22 + rand() * 0.2);
        spawnDrop(
          px,
          py,
          pz,
          rx * side * outSpd + fx * fwdCarry + (rand() - 0.5) * 0.8,
          upSpd,
          rz * side * outSpd + fz * fwdCarry + (rand() - 0.5) * 0.8,
          0.28 + rand() * 0.34,
          0.65 + rand() * 0.88
        );
      }

      // Low wide stern rooster-tail spray (never obscures the boat stern!)
      const sternBurst = Math.ceil((QUALITY.isMobile ? 3 : 8) * rate);
      for (let k = 0; k < sternBurst; k++) {
        const side = rand() < 0.5 ? -1 : 1;
        const offR = (0.18 + rand() * 0.42) * side;
        const px = boat.x - fx * 2.85 + rx * offR;
        const pz = boat.z - fz * 2.85 + rz * offR;
        const py = COURSE.waterLevel + 0.06;
        const backSpd = spd * (0.24 + rand() * 0.28);
        spawnDrop(
          px,
          py,
          pz,
          -fx * backSpd + rx * side * (1.2 + rand() * 1.9),
          (1.25 + rand() * 2.15) * rate,
          -fz * backSpd + rz * side * (1.2 + rand() * 1.9),
          0.32 + rand() * 0.38,
          0.72 + rand() * 0.92
        );
      }

      // Soft low mist puffs behind stern & chines
      if (rand() < 0.62 * rate) {
        const side = (rand() - 0.5) * 2.4;
        spawnMist(
          boat.x - fx * (3.1 + rand() * 1.4) + rx * side * 0.65,
          COURSE.waterLevel + 0.16 + rand() * 0.16,
          boat.z - fz * (3.1 + rand() * 1.4) + rz * side * 0.65,
          rx * side * 0.9 - fx * 1.8,
          0.42 + rand() * 0.35,
          rz * side * 0.9 - fz * 1.8,
          0.55 + rand() * 0.45,
          1.15 + rand() * 0.85
        );
      }
    }

    // Integrate droplets under gravity & aerodynamic drag
    for (let i = 0; i < count; i++) {
      if (life[i] <= 0) continue;
      life[i] -= dt;
      const i3 = i * 3;
      vel[i3] *= 1 - dt * 0.85;
      vel[i3 + 2] *= 1 - dt * 0.85;
      vel[i3 + 1] -= gravity * dt;
      pos[i3] += vel[i3] * dt;
      pos[i3 + 1] += vel[i3 + 1] * dt;
      pos[i3 + 2] += vel[i3 + 2] * dt;
      if (pos[i3 + 1] < COURSE.waterLevel - 0.05) {
        life[i] = 0;
      }
    }

    // Integrate mist
    for (let i = 0; i < mistCount; i++) {
      if (mistLife[i] <= 0) continue;
      mistLife[i] -= dt;
      const i3 = i * 3;
      mistVel[i3] *= 1 - dt * 1.1;
      mistVel[i3 + 1] *= 1 - dt * 0.7;
      mistVel[i3 + 2] *= 1 - dt * 1.1;
      mistPos[i3] += mistVel[i3] * dt;
      mistPos[i3 + 1] += mistVel[i3 + 1] * dt;
      mistPos[i3 + 2] += mistVel[i3 + 2] * dt;
    }

    instDropGeo.attributes.aPos.needsUpdate = true;
    instDropGeo.attributes.aVel.needsUpdate = true;
    instDropGeo.attributes.aLife.needsUpdate = true;
    instDropGeo.attributes.aMaxLife.needsUpdate = true;
    instDropGeo.attributes.aScale.needsUpdate = true;

    mistGeo.attributes.aPos.needsUpdate = true;
    mistGeo.attributes.aLife.needsUpdate = true;
    mistGeo.attributes.aMaxLife.needsUpdate = true;
    mistGeo.attributes.aSize.needsUpdate = true;
  }

  return { group, update };
}
