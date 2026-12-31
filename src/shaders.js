import * as THREE from 'three';
import { COURSE, QUALITY, SUN_DIR } from './config.js';

export function createSharedUniforms(textures) {
  const dummyTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  dummyTex.needsUpdate = true;

  const dummyShadow = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  dummyShadow.needsUpdate = true;

  return {
    uStage: { value: 0 },
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(SUN_DIR.x, SUN_DIR.y, SUN_DIR.z).normalize() },
    uSunColor: { value: new THREE.Color(1.0, 0.78, 0.56).multiplyScalar(3.4) },
    uFogColor: { value: new THREE.Color(0.68, 0.54, 0.44) },
    uFogDensity: { value: 0.0022 },

    // Boat transforms for water wake, AO, and underwater contact
    uBoatPos: {
      value: [
        new THREE.Vector3(),
        new THREE.Vector3(),
        new THREE.Vector3(),
        new THREE.Vector3(),
      ],
    },
    uBoatDir: {
      value: [
        new THREE.Vector3(0, 0, -1),
        new THREE.Vector3(0, 0, -1),
        new THREE.Vector3(0, 0, -1),
        new THREE.Vector3(0, 0, -1),
      ],
    },
    uBoatSpeed: { value: [0, 0, 0, 0] },

    // Wake history DataTexture (RGBA float/byte: 128 x 64 scrolling trail or path buffer)
    uWakeTex: { value: dummyTex },
    uWakeBounds: { value: new THREE.Vector4(-90, 90, -640, 80) }, // minX, maxX, minZ, maxZ

    // Dual shadow cascades (Upgrade 6)
    uShadowNearTex: { value: dummyShadow },
    uShadowFarTex: { value: dummyShadow },
    uShadowNearMat: { value: new THREE.Matrix4() },
    uShadowFarMat: { value: new THREE.Matrix4() },
    uShadowNearSize: { value: QUALITY.shadowNearSize },
    uShadowFarSize: { value: QUALITY.shadowFarSize },

    // Planar reflection (Upgrade 7)
    uReflectionTex: { value: dummyTex },
    uReflMatrix: { value: new THREE.Matrix4() },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uClipWaterY: { value: -9999.0 }, // > -100 enables clipping below water during reflection pass

    // Sky / textures
    uFoamTex: { value: textures.foam },
    uRockTex: { value: textures.rock.map },
    uRockNrm: { value: textures.rock.normalMap },
    uRockRgh: { value: textures.rock.roughnessMap },
    uRockAO: { value: textures.rock.aoMap },
    uSoilTex: { value: textures.soil.map },
    uSoilNrm: { value: textures.soil.normalMap },
    uSoilRgh: { value: textures.soil.roughnessMap },
    uSoilAO: { value: textures.soil.aoMap },
    uMossTex: { value: textures.moss.map },
    uMossNrm: { value: textures.moss.normalMap },
    uMossRgh: { value: textures.moss.roughnessMap },
    uMossAO: { value: textures.moss.aoMap },

    // Sky tuning
    uWaterLevel: { value: COURSE.waterLevel },
  };
}

// Common GLSL: Procedural evening HDRI sky evaluation (used for sky dome, IBL reflections, and ambient!)
export const GLSL_SKY = /* glsl */ `
float skyHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float skyNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(skyHash(i), skyHash(i + vec2(1.0, 0.0)), u.x),
    mix(skyHash(i + vec2(0.0, 1.0)), skyHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float skyFbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    v += a * skyNoise(p);
    p = rot * p * 2.04 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

// Evaluates the HDR evening sky color along direction d (with two animated cloud layers!)
vec3 evalEveningSkyEx(vec3 d, vec3 sunDir, float time, float includeSunDisc, float includeClouds) {
  d = normalize(d);
  float elev = max(d.y, 0.0);
  float mu = max(dot(d, sunDir), 0.0);

  // Deep twilight indigo zenith -> warm dusk lavender -> molten amber horizon
  vec3 zenithCol = vec3(0.05, 0.11, 0.27);
  vec3 midCol = vec3(0.24, 0.26, 0.42);
  vec3 horizonCool = vec3(0.62, 0.42, 0.39);
  vec3 horizonWarm = vec3(1.52, 0.68, 0.28);

  float hzBand = pow(1.0 - elev, 4.2);
  vec3 sky = mix(midCol, zenithCol, smoothstep(0.08, 0.78, elev));
  vec3 hz = mix(horizonCool, horizonWarm, pow(mu, 1.8));
  sky = mix(sky, hz, hzBand);

  // Soft Mie sunset glow around the low sun
  float mieWide = pow(mu, 5.0) * 0.58;
  float mieTight = pow(mu, 42.0) * 1.45;
  sky += vec3(1.35, 0.68, 0.30) * mieWide * (0.4 + 0.6 * (1.0 - elev));
  sky += vec3(1.9, 1.05, 0.55) * mieTight;

  // Below horizon bounce (for soft IBL reflections)
  if (d.y < 0.0) {
    float g = smoothstep(0.0, -0.35, d.y);
    sky = mix(sky, vec3(0.11, 0.10, 0.09), g * 0.85);
  }

  // Two animated cloud layers (high wispy cirrus + lower sunlit cumulus)
  if (includeClouds > 0.5 && d.y > 0.015) {
    // High cirrus layer
    vec2 uvHi = d.xz / (d.y + 0.22) * 1.35 + vec2(time * 0.008, time * 0.003);
    float cHi = skyFbm(uvHi * 1.6);
    float cirrus = smoothstep(0.49, 0.82, cHi) * smoothstep(0.015, 0.18, d.y) * 0.52;
    vec3 cirrusCol = mix(vec3(0.55, 0.42, 0.44), vec3(2.2, 1.08, 0.55), 0.3 + 0.7 * pow(mu, 2.2));
    sky = mix(sky, cirrusCol, cirrus);

    // Lower volumetric-looking cumulus decks lit from underneath by the low sun
    vec2 uvLo = d.xz / (d.y + 0.11) * 0.92 + vec2(time * 0.014, -time * 0.004);
    float cLo = skyFbm(uvLo * 1.85);
    float cLoSun = skyFbm((uvLo + sunDir.xz * 0.085) * 1.85);
    float cumulus = smoothstep(0.50, 0.76, cLo) * smoothstep(0.02, 0.16, d.y);
    float underLit = clamp((cLo - cLoSun) * 3.4 + 0.48, 0.0, 1.0);
    vec3 cloudDark = vec3(0.16, 0.15, 0.23);
    vec3 cloudLit = mix(vec3(1.15, 0.62, 0.38), vec3(2.85, 1.52, 0.72), pow(mu, 1.6));
    vec3 cumCol = mix(cloudDark, cloudLit, underLit * (0.45 + 0.55 * (1.0 - smoothstep(0.0, 0.55, elev))));
    // Silver lining near sun
    cumCol += vec3(2.6, 1.4, 0.65) * pow(mu, 8.0) * (1.0 - smoothstep(0.50, 0.82, cLo)) * 0.7;
    sky = mix(sky, cumCol, cumulus * 0.88);
  }

  // Crisp HDR sun disc
  if (includeSunDisc > 0.5) {
    float sunDisc = smoothstep(0.99932, 0.99972, dot(d, sunDir));
    float sunHalo = pow(mu, 240.0) * 6.0;
    sky += vec3(14.0, 8.6, 4.2) * sunDisc + vec3(3.2, 1.65, 0.72) * sunHalo;
  }

  return sky;
}

vec3 evalEveningSky(vec3 d, vec3 sunDir, float time, float includeSunDisc) {
  return evalEveningSkyEx(d, sunDir, time, includeSunDisc, 1.0);
}

// Fast ambient hemisphere + sky gradient for base/intermediate stages
vec3 evalSimpleSky(vec3 d, vec3 sunDir) {
  float t = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  float mu = max(dot(normalize(d), sunDir), 0.0);
  vec3 base = mix(vec3(0.56, 0.64, 0.75), vec3(0.26, 0.46, 0.76), smoothstep(0.45, 0.95, t));
  return base + vec3(0.42, 0.28, 0.14) * pow(mu, 6.0) * (1.0 - smoothstep(0.4, 0.9, t));
}
`;

// Common GLSL: Cook-Torrance GGX PBR + Cotangent Normal Perturbation + Dual Soft Shadows
export const GLSL_PBR_SHADOW = /* glsl */ `
const float PI = 3.14159265359;

float D_GGX(float NdotH, float rough) {
  float a = rough * rough;
  float a2 = a * a;
  float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
  return a2 / max(PI * denom * denom, 0.0001);
}

float G_SchlickGGX(float NdotV, float rough) {
  float r = rough + 1.0;
  float k = (r * r) * 0.125;
  return NdotV / max(NdotV * (1.0 - k) + k, 0.0001);
}

float G_Smith(float NdotV, float NdotL, float rough) {
  return G_SchlickGGX(NdotV, rough) * G_SchlickGGX(NdotL, rough);
}

vec3 F_Schlick(float cosTheta, vec3 F0) {
  return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

vec3 F_SchlickRoughness(float cosTheta, vec3 F0, float rough) {
  return F0 + (max(vec3(1.0 - rough), F0) - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

// Christian Schuler cotangent frame for normal mapping without precomputed tangents
mat3 cotangentFrame(vec3 N, vec3 p, vec2 uv) {
  vec3 dp1 = dFdx(p);
  vec3 dp2 = dFdy(p);
  vec2 duv1 = dFdx(uv);
  vec2 duv2 = dFdy(uv);
  vec3 dp2perp = cross(dp2, N);
  vec3 dp1perp = cross(N, dp1);
  vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
  vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
  float invmax = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-8));
  return mat3(T * invmax, B * invmax, N);
}

vec3 perturbNormalMap(vec3 N, vec3 viewVec, vec2 uv, vec3 mapN, float strength) {
  vec3 n = mapN * 2.0 - 1.0;
  n.xy *= strength;
  n = normalize(n);
  mat3 TBN = cotangentFrame(N, -viewVec, uv);
  return normalize(TBN * n);
}

// 12-tap rotated Poisson PCF soft shadow sampling (strict GLSL ES 1.00 compatible for iOS Safari)
float sampleTap(sampler2D tex, vec2 base, mat2 rot, vec2 p, float texel, float refZ) {
  float d = texture2D(tex, base + (rot * p) * texel).r;
  return (refZ <= d) ? 1.0 : 0.0;
}

float sampleShadowCascade(sampler2D shadowTex, vec4 sc, float bias, float filterRadius, float texSize) {
  vec3 proj = sc.xyz / max(sc.w, 0.0001);
  proj = proj * 0.5 + 0.5;
  if (proj.x < 0.01 || proj.x > 0.99 || proj.y < 0.01 || proj.y > 0.99 || proj.z > 1.0 || proj.z < 0.0) {
    return -1.0;
  }
  float angle = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) * 6.28318;
  float s = sin(angle);
  float c = cos(angle);
  mat2 rot = mat2(c, -s, s, c);
  float texel = filterRadius / max(texSize, 256.0);
  float refZ = proj.z - bias;
  float lit = 0.0;
  lit += sampleTap(shadowTex, proj.xy, rot, vec2(-0.326, -0.406), texel, refZ);
  lit += sampleTap(shadowTex, proj.xy, rot, vec2(-0.840, -0.074), texel, refZ);
  lit += sampleTap(shadowTex, proj.xy, rot, vec2(-0.696,  0.457), texel, refZ);
  lit += sampleTap(shadowTex, proj.xy, rot, vec2(-0.203,  0.621), texel, refZ);
  lit += sampleTap(shadowTex, proj.xy, rot, vec2( 0.962, -0.195), texel, refZ);
  lit += sampleTap(shadowTex, proj.xy, rot, vec2( 0.473, -0.480), texel, refZ);
  lit += sampleTap(shadowTex, proj.xy, rot, vec2( 0.519,  0.767), texel, refZ);
  lit += sampleTap(shadowTex, proj.xy, rot, vec2( 0.185, -0.893), texel, refZ);
  lit += sampleTap(shadowTex, proj.xy, rot, vec2( 0.507,  0.064), texel, refZ);
  lit += sampleTap(shadowTex, proj.xy, rot, vec2( 0.896,  0.412), texel, refZ);
  lit += sampleTap(shadowTex, proj.xy, rot, vec2(-0.322, -0.933), texel, refZ);
  lit += sampleTap(shadowTex, proj.xy, rot, vec2(-0.792, -0.598), texel, refZ);
  return lit / 12.0;
}

float evalDualShadow(vec3 worldPos, vec3 N) {
  if (uStage < 6.0) return 1.0;
  float NdotL = max(dot(N, uSunDir), 0.0);
  float biasNear = max(0.0014 * (1.0 - NdotL), 0.00045);
  float biasFar = max(0.0028 * (1.0 - NdotL), 0.0009);

  vec3 biasedNear = worldPos + N * 0.14;
  vec3 biasedFar = worldPos + N * 0.45;
  float nearS = sampleShadowCascade(uShadowNearTex, uShadowNearMat * vec4(biasedNear, 1.0), biasNear, 2.8, uShadowNearSize);
  float farS = sampleShadowCascade(uShadowFarTex, uShadowFarMat * vec4(biasedFar, 1.0), biasFar, 3.2, uShadowFarSize);

  if (nearS >= 0.0) {
    // Softly blend near cascade edge into wide valley cascade
    vec3 p = (uShadowNearMat * vec4(biasedNear, 1.0)).xyz * 0.5 + 0.5;
    float edge = max(abs(p.x - 0.5), abs(p.y - 0.5));
    float blend = smoothstep(0.38, 0.48, edge);
    if (farS >= 0.0) return mix(nearS, farS, blend);
    return nearS;
  }
  return farS >= 0.0 ? farS : 1.0;
}

// Compute unified surface lighting across all upgrade stages 0..12
vec3 shadeSurface(
  vec3 worldPos,
  vec3 N,
  vec3 V,
  vec3 albedo,
  float rough,
  float metal,
  float ao,
  vec3 emissive
) {
  vec3 L = normalize(uSunDir);
  float NdotL = max(dot(N, L), 0.0);
  float NdotV = max(dot(N, V), 0.001);
  vec3 H = normalize(L + V);
  float NdotH = max(dot(N, H), 0.0);
  float VdotH = max(dot(V, H), 0.0);

  // Stage 0..2: clean Lambert + simple sky hemisphere
  if (uStage < 3.0) {
    vec3 sunCol = uStage >= 5.0 ? uSunColor * 0.55 : vec3(1.05, 0.96, 0.84);
    vec3 hemi = mix(vec3(0.26, 0.24, 0.20), vec3(0.55, 0.66, 0.82), N.y * 0.5 + 0.5);
    float shadow = evalDualShadow(worldPos, N);
    float spec = pow(NdotH, 24.0) * (1.0 - rough) * 0.22 * shadow;
    vec3 col = albedo * (hemi * 0.65 + sunCol * NdotL * shadow * 0.85) + sunCol * spec + emissive;
    // Gentle linear aerial perspective
    float dist = length(cameraPosition - worldPos);
    float fog = 1.0 - exp(-dist * uFogDensity * 0.72);
    return mix(col, vec3(0.60, 0.69, 0.80), clamp(fog, 0.0, 0.82));
  }

  float aoUse = (uStage >= 4.0) ? ao : 1.0;
  float shadow = evalDualShadow(worldPos, N);
  vec3 sunCol = (uStage >= 5.0) ? uSunColor : vec3(1.35, 1.15, 0.92);

  // Cook-Torrance GGX specular + energy-conserving diffuse
  vec3 F0 = mix(vec3(0.04), albedo, metal);
  float D = D_GGX(NdotH, max(rough, 0.045));
  float G = G_Smith(NdotV, NdotL, max(rough, 0.045));
  vec3 F = F_Schlick(VdotH, F0);
  vec3 spec = (D * G * F) / max(4.0 * NdotV * NdotL, 0.001);
  vec3 kD = (vec3(1.0) - F) * (1.0 - metal);

  vec3 direct = (kD * albedo / PI + spec) * sunCol * NdotL * shadow;

  // Sky ambient + glossy environment reflection (simple sky before stage 5, HDRI evening sky at 5+!)
  vec3 R = reflect(-V, N);
  vec3 skyDiff = (uStage >= 5.0)
    ? mix(vec3(0.14, 0.12, 0.15), evalEveningSkyEx(vec3(N.x * 0.6, max(N.y, 0.08), N.z * 0.6), L, uTime, 0.0, 0.0) * 0.62, N.y * 0.5 + 0.5)
    : mix(vec3(0.20, 0.19, 0.18), evalSimpleSky(N, L) * 0.62, N.y * 0.5 + 0.5);

  vec3 envReflRaw = (uStage >= 5.0)
    ? evalEveningSky(R, L, uTime, 0.0)
    : evalSimpleSky(R, L);
  // Roughness-blurred reflection blend toward ambient sky
  vec3 envRefl = mix(envReflRaw, skyDiff * 0.9, clamp(rough * rough * 1.15, 0.0, 1.0));
  vec3 Fenv = F_SchlickRoughness(NdotV, F0, max(rough, 0.14));
  Fenv = mix(min(Fenv, vec3(0.46)), Fenv, metal);
  vec3 kDenv = (1.0 - Fenv) * (1.0 - metal);
  // Specular occlusion softens grazing sky shine inside shadowed crevices
  float specAO = clamp(pow(NdotV + aoUse, exp2(-16.0 * rough - 1.0)) - 1.0 + aoUse, 0.0, 1.0);

  vec3 ambient = kDenv * albedo * skyDiff * aoUse * 0.95 + envRefl * Fenv * specAO * (0.14 + 0.58 * (1.0 - rough * 0.88));
  vec3 color = direct + ambient + emissive;

  // Warm sunset atmospheric haze matching the sky horizon (cloud-free!)
  float dist = length(cameraPosition - worldPos);
  float fogAmt = 1.0 - exp(-pow(dist * uFogDensity * (uStage >= 5.0 ? 0.82 : 0.72), 1.15));
  vec3 viewDir = normalize(worldPos - cameraPosition);
  vec3 fogCol = (uStage >= 5.0)
    ? evalEveningSkyEx(vec3(viewDir.x, max(viewDir.y, 0.03), viewDir.z), L, uTime, 0.0, 0.0) * 0.84
    : vec3(0.60, 0.69, 0.80);

  // Before stage 12 tone-mapping, scale HDR gently so stage 5..11 screenshots aren't blown out
  float exposureScale = (uStage >= 12.0) ? 1.0 : 0.88;
  return mix(color * exposureScale, fogCol * exposureScale, clamp(fogAmt, 0.0, 0.88));
}
`;

// Helper to create our standard PBR material that cleanly upgrades across stages 0..12!
export function createSurfaceMaterial(shared, {
  baseColor = 0x888888,
  flatRough = 0.78,
  metal = 0.0,
  map = null,
  normalMap = null,
  roughnessMap = null,
  aoMap = null,
  uvScale = [1, 1],
  normalStrength = 1.0,
  emissive = 0x000000,
  emissiveIntensity = 0.0,
  useVertexAO = false,
  side = THREE.FrontSide,
  wetNearWater = false,
  baseWallAO = false,
  sssLeaf = false,
  alphaTest = 0.0,
  transparent = false,
  windSway = 0.0,
  isBoat = false,
  tintByLum = false,
}) {
  const dummy = shared.uRockTex;
  const mat = new THREE.ShaderMaterial({
    side,
    transparent,
    uniforms: {
      ...shared,
      uBaseColor: { value: new THREE.Color(baseColor) },
      uFlatRough: { value: flatRough },
      uMetal: { value: metal },
      uMap: { value: map || dummy },
      uHasMap: { value: map ? 1.0 : 0.0 },
      uNormalMap: { value: normalMap || dummy },
      uHasNormal: { value: normalMap ? 1.0 : 0.0 },
      uRoughMap: { value: roughnessMap || dummy },
      uHasRough: { value: roughnessMap ? 1.0 : 0.0 },
      uAOMap: { value: aoMap || dummy },
      uHasAO: { value: aoMap ? 1.0 : 0.0 },
      uUvScale: { value: new THREE.Vector2(uvScale[0], uvScale[1]) },
      uNormalStrength: { value: normalStrength },
      uEmissive: { value: new THREE.Color(emissive).multiplyScalar(emissiveIntensity) },
      uUseVertexAO: { value: useVertexAO ? 1.0 : 0.0 },
      uWetNearWater: { value: wetNearWater ? 1.0 : 0.0 },
      uBaseWallAO: { value: baseWallAO ? 1.0 : 0.0 },
      uSssLeaf: { value: sssLeaf ? 1.0 : 0.0 },
      uAlphaTest: { value: alphaTest },
      uWindSway: { value: windSway },
      uIsBoat: { value: isBoat ? 1.0 : 0.0 },
      uTintByLum: { value: tintByLum ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWindSway;
      uniform float uUseVertexAO;
      uniform float uStage;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec2 vUv;
      varying float vAO;
      varying float vLocalY;
      #ifdef USE_INSTANCING_COLOR
        varying vec3 vInstColor;
      #endif
      attribute float aAO;

      void main() {
        vUv = uv;
        vLocalY = position.y;
        vAO = (uUseVertexAO > 0.5) ? aAO : 1.0;

        vec3 pos = position;
        if (uWindSway > 0.0 && uStage >= 1.0) {
          float phase = 0.0;
          #ifdef USE_INSTANCING
            phase = instanceMatrix[3].x * 0.13 + instanceMatrix[3].z * 0.17;
          #endif
          float sway = sin(uTime * 1.45 + phase + pos.y * 0.7) * uWindSway * clamp(uv.y, 0.0, 1.0);
          pos.x += sway;
          pos.z += sway * 0.45;
        }

        vec4 worldPos = vec4(pos, 1.0);
        vec3 n = normal;
        #ifdef USE_INSTANCING
          worldPos = instanceMatrix * worldPos;
          n = mat3(instanceMatrix) * n;
        #endif
        worldPos = modelMatrix * worldPos;
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * n);

        #ifdef USE_INSTANCING_COLOR
          vInstColor = instanceColor;
        #endif

        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uStage;
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uBaseColor;
      uniform float uFlatRough;
      uniform float uMetal;
      uniform sampler2D uMap;
      uniform float uHasMap;
      uniform sampler2D uNormalMap;
      uniform float uHasNormal;
      uniform sampler2D uRoughMap;
      uniform float uHasRough;
      uniform sampler2D uAOMap;
      uniform float uHasAO;
      uniform vec2 uUvScale;
      uniform float uNormalStrength;
      uniform vec3 uEmissive;
      uniform float uWetNearWater;
      uniform float uBaseWallAO;
      uniform float uSssLeaf;
      uniform float uAlphaTest;
      uniform float uClipWaterY;
      uniform float uFogDensity;
      uniform float uTintByLum;
      uniform sampler2D uShadowNearTex;
      uniform sampler2D uShadowFarTex;
      uniform mat4 uShadowNearMat;
      uniform mat4 uShadowFarMat;
      uniform float uShadowNearSize;
      uniform float uShadowFarSize;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec2 vUv;
      varying float vAO;
      varying float vLocalY;
      #ifdef USE_INSTANCING_COLOR
        varying vec3 vInstColor;
      #endif

      ${GLSL_SKY}
      ${GLSL_PBR_SHADOW}

      void main() {
        if (vWorldPos.y < uClipWaterY) discard;

        vec2 tiledUv = vUv * uUvScale;
        vec4 texSample = (uStage >= 1.0 && uHasMap > 0.5) ? texture2D(uMap, tiledUv) : vec4(1.0);

        if (uAlphaTest > 0.0 && uStage >= 1.0) {
          if (texSample.a < uAlphaTest) discard;
        }

        vec3 albedo = uBaseColor;
        #ifdef USE_INSTANCING_COLOR
          albedo *= vInstColor;
        #endif
        if (uStage >= 1.0 && uHasMap > 0.5) {
          if (uTintByLum > 0.5) {
            float lum = dot(texSample.rgb, vec3(0.3, 0.59, 0.11));
            albedo = uBaseColor * mix(0.68, 1.38, lum);
          } else {
            // Leaves use full sprite color multiplied subtly by base tint
            albedo = (uSssLeaf > 0.5) ? texSample.rgb * mix(vec3(1.0), uBaseColor * 1.45, 0.35) : texSample.rgb * mix(vec3(1.0), uBaseColor * 1.35, 0.42);
          }
          #ifdef USE_INSTANCING_COLOR
            albedo *= vInstColor;
          #endif
        }

        vec3 N = normalize(vWorldNormal);
        if (!gl_FrontFacing) N = -N;
        vec3 V = normalize(cameraPosition - vWorldPos);

        // Upgrade 2: Height-derived normal maps
        if (uStage >= 2.0 && uHasNormal > 0.5) {
          vec3 mapN = texture2D(uNormalMap, tiledUv).xyz;
          N = perturbNormalMap(N, V, tiledUv, mapN, uNormalStrength);
        }

        // Upgrade 3: Roughness map
        float rough = uFlatRough;
        if (uStage >= 3.0 && uHasRough > 0.5) {
          rough = texture2D(uRoughMap, tiledUv).r;
        }

        // Wet darkened band near river surface (makes stone piers & rocky shoreline shine!)
        if (uWetNearWater > 0.5 && uStage >= 1.0) {
          float wet = 1.0 - smoothstep(0.05, 1.35, vWorldPos.y);
          albedo *= mix(1.0, 0.58, wet);
          if (uStage >= 3.0) {
            rough = mix(rough, 0.22, wet * 0.72);
          }
        }

        // Upgrade 4: Ambient occlusion (vertex AO + texture crevice AO + wall base crease)
        float ao = vAO;
        if (uStage >= 4.0) {
          if (uHasAO > 0.5) ao *= texture2D(uAOMap, tiledUv).r;
          if (uBaseWallAO > 0.5) {
            ao *= mix(0.55, 1.0, smoothstep(-3.2, -1.4, vLocalY));
          }
        }

        vec3 color = shadeSurface(vWorldPos, N, V, albedo, rough, uMetal, ao, uEmissive);

        // Upgrade 8: Subsurface scattering through backlit leaves!
        if (uSssLeaf > 0.5 && uStage >= 8.0) {
          float backLight = pow(clamp(dot(-V, uSunDir), 0.0, 1.0), 2.8);
          float wrap = max(0.0, dot(normalize(vWorldNormal), -uSunDir) * 0.5 + 0.5);
          float shadow = evalDualShadow(vWorldPos, vec3(0.0, 1.0, 0.0));
          float thin = smoothstep(0.25, 0.95, vAO);
          vec3 sssCol = vec3(1.15, 0.96, 0.28) * albedo * 2.1;
          color += sssCol * (backLight * 0.85 + wrap * 0.18) * (0.35 + 0.65 * shadow) * thin * 0.68;
        }

        if (uStage < 12.0) {
          // Mild gamma-safe output when tone-mapping pass is off
          color = color / (color + vec3(1.0));
          color = pow(clamp(color, 0.0, 1.0), vec3(1.0 / 2.2));
        }
        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });
  return mat;
}

// Multi-biome terrain shader (soil + wet rock + cliff rock + moss/grass) with procedural noise, normal maps, roughness, and AO!
export function createTerrainMaterial(shared) {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...shared,
    },
    vertexShader: /* glsl */ `
      attribute float aAO;
      attribute float aRiverDist;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vAO;
      varying float vRiverDist;

      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vAO = aAO;
        vRiverDist = aRiverDist;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uStage;
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform float uFogDensity;
      uniform float uClipWaterY;
      uniform sampler2D uRockTex, uRockNrm, uRockRgh, uRockAO;
      uniform sampler2D uSoilTex, uSoilNrm, uSoilRgh, uSoilAO;
      uniform sampler2D uMossTex, uMossNrm, uMossRgh, uMossAO;
      uniform sampler2D uShadowNearTex, uShadowFarTex;
      uniform mat4 uShadowNearMat, uShadowFarMat;
      uniform float uShadowNearSize, uShadowFarSize;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vAO;
      varying float vRiverDist;

      ${GLSL_SKY}
      ${GLSL_PBR_SHADOW}

      void main() {
        if (vWorldPos.y < uClipWaterY) discard;

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float slope = 1.0 - clamp(N.y, 0.0, 1.0);
        float h = vWorldPos.y;

        // Flat base colors for Stage 0
        if (uStage < 1.0) {
          vec3 flatGrass = vec3(0.24, 0.44, 0.21);
          vec3 flatBank = vec3(0.42, 0.35, 0.25);
          vec3 flatRock = vec3(0.44, 0.42, 0.39);
          vec3 col = mix(flatBank, flatGrass, smoothstep(0.5, 4.0, h));
          col = mix(col, flatRock, smoothstep(0.32, 0.56, slope));
          vec3 outCol = shadeSurface(vWorldPos, N, V, col, 0.9, 0.0, 1.0, vec3(0.0));
          outCol = pow(clamp(outCol / (outCol + vec3(1.0)), 0.0, 1.0), vec3(1.0 / 2.2));
          gl_FragColor = vec4(outCol, 1.0);
          return;
        }

        // World-space macro & detail UVs (breaks visible tiling)
        vec2 uvRock = (abs(N.y) > 0.65) ? vWorldPos.xz * 0.085 : vec2(vWorldPos.x + vWorldPos.z, vWorldPos.y) * 0.075;
        vec2 uvSoil = vWorldPos.xz * 0.14;
        vec2 uvMoss = vWorldPos.xz * 0.11;
        vec2 uvMacro = vWorldPos.xz * 0.018;
        float macroVar = skyNoise(uvMacro * 2.2) * 0.6 + skyNoise(uvMacro * 5.7) * 0.4;

        vec3 rockCol = texture2D(uRockTex, uvRock).rgb * (0.85 + 0.3 * macroVar);
        vec3 soilCol = texture2D(uSoilTex, uvSoil).rgb * (0.88 + 0.24 * macroVar);
        vec3 mossCol = texture2D(uMossTex, uvMoss).rgb * (0.8 + 0.42 * macroVar);

        // Biome blending weights
        float rockW = clamp(smoothstep(0.22, 0.46, slope) + smoothstep(32.0, 58.0, h) * 0.85, 0.0, 1.0);
        float soilW = (1.0 - rockW) * (1.0 - smoothstep(0.6, 3.6, vRiverDist) * smoothstep(0.3, 2.2, h));
        float mossW = clamp(1.0 - rockW - soilW * 0.85, 0.0, 1.0);

        float sumW = rockW + soilW + mossW + 0.0001;
        rockW /= sumW;
        soilW /= sumW;
        mossW /= sumW;

        vec3 albedo = rockCol * rockW + soilCol * soilW + mossCol * mossW;

        // Upgrade 2: Height-derived normal maps blended by biome weights
        if (uStage >= 2.0) {
          vec3 nRock = texture2D(uRockNrm, uvRock).xyz;
          vec3 nSoil = texture2D(uSoilNrm, uvSoil).xyz;
          vec3 nMoss = texture2D(uMossNrm, uvMoss).xyz;
          vec3 mixN = normalize(nRock * rockW + nSoil * soilW + nMoss * mossW);
          vec2 mixUv = uvRock * rockW + uvSoil * soilW + uvMoss * mossW;
          N = perturbNormalMap(N, V, mixUv, mixN, 1.15);
        }

        // Upgrade 3: Roughness per biome (moss/soil stay matte, wet shoreline rocks shine!)
        float rough = 0.88;
        if (uStage >= 3.0) {
          float rRock = texture2D(uRockRgh, uvRock).r;
          float rSoil = texture2D(uSoilRgh, uvSoil).r;
          float rMoss = texture2D(uMossRgh, uvMoss).r;
          rough = rRock * rockW + rSoil * soilW + rMoss * mossW;
        }

        // Wet shoreline band right above the river
        float wet = 1.0 - smoothstep(0.05, 1.45, h);
        albedo *= mix(1.0, 0.48, wet);
        if (uStage >= 3.0) {
          rough = mix(rough, 0.22, wet * 0.86);
        }

        // Underwater bed tint
        if (h < 0.0) {
          albedo = mix(albedo, vec3(0.08, 0.11, 0.09), clamp(-h * 0.35, 0.0, 0.72));
        }

        // Upgrade 4: Crevice + terrain valley AO
        float ao = vAO;
        if (uStage >= 4.0) {
          float texAO = texture2D(uRockAO, uvRock).r * rockW + texture2D(uSoilAO, uvSoil).r * soilW + texture2D(uMossAO, uvMoss).r * mossW;
          ao *= texAO;
        }

        vec3 color = shadeSurface(vWorldPos, N, V, albedo, rough, 0.0, ao, vec3(0.0));
        if (uStage < 12.0) {
          color = pow(clamp(color / (color + vec3(1.0)), 0.0, 1.0), vec3(1.0 / 2.2));
        }
        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });
}

// HDRI evening sky dome shader (Upgrade 5)
export function createSkyMaterial(shared) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      ...shared,
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uStage;
      uniform float uTime;
      uniform vec3 uSunDir;
      varying vec3 vDir;

      ${GLSL_SKY}

      void main() {
        vec3 d = normalize(vDir);
        vec3 col;
        if (uStage < 5.0) {
          col = evalSimpleSky(d, uSunDir);
          float sun = smoothstep(0.9985, 0.9994, dot(d, uSunDir));
          col += vec3(2.2, 1.8, 1.2) * sun;
        } else {
          col = evalEveningSky(d, uSunDir, uTime, 1.0);
        }
        if (uStage < 12.0) {
          col = col / (col + vec3(1.0));
          col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));
        }
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

// Winding river water shader:
// - 3 scales of moving ripples (Upgrade 2)
// - Live boat wake height & normal bending + churning foam (Upgrade 2 & 4)
// - Cook-Torrance sun specular + HDRI sky reflection (Upgrade 3 & 5)
// - Hull contact ambient occlusion (Upgrade 4)
// - Planar reflection broken & stretched by ripples with Schlick Fresnel (Upgrade 7)
// - Subsurface scattering through backlit wave crests (Upgrade 8)
export function createWaterMaterial(shared) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    uniforms: {
      ...shared,
    },
    vertexShader: /* glsl */ `
      attribute float aShoreDist;
      uniform float uStage;
      uniform float uTime;
      uniform vec3 uBoatPos[4];
      uniform vec3 uBoatDir[4];
      uniform float uBoatSpeed[4];
      uniform sampler2D uWakeTex;
      uniform vec4 uWakeBounds;
      varying vec3 vWorldPos;
      varying float vShoreDist;
      varying float vWaveH;
      varying float vWakeFoam;
      varying vec4 vReflCoord;
      uniform mat4 uReflMatrix;

      float waveHeightAt(vec2 xz, float t) {
        if (uStage < 2.0) return 0.0;
        float h = 0.0;
        h += sin(xz.x * 0.24 + xz.y * 0.31 + t * 1.45) * 0.095;
        h += sin(xz.x * -0.19 + xz.y * 0.42 + t * 1.92) * 0.065;
        h += sin(xz.x * 0.58 - xz.y * 0.52 + t * 2.55) * 0.028;
        return h;
      }

      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        float wH = waveHeightAt(wp.xz, uTime);
        float wake = 0.0;

        if (uStage >= 2.0) {
          vec2 wuv = vec2(
            (wp.x - uWakeBounds.x) / (uWakeBounds.y - uWakeBounds.x),
            (wp.z - uWakeBounds.z) / (uWakeBounds.w - uWakeBounds.z)
          );
          if (wuv.x > 0.0 && wuv.x < 1.0 && wuv.y > 0.0 && wuv.y < 1.0) {
            vec2 wakeSample = texture2D(uWakeTex, wuv).rg;
            wake = wakeSample.r;
            wH += (wakeSample.g - 0.5) * 0.52;
          }
          // Immediate bow wave swell right around each boat
          for (int i = 0; i < 4; i++) {
            vec2 rel = wp.xz - uBoatPos[i].xz;
            float d = length(rel);
            if (d < 9.0) {
              float spd = clamp(uBoatSpeed[i] / 18.0, 0.0, 1.3);
              float fwd = dot(rel, uBoatDir[i].xz);
              float side = abs(dot(rel, vec2(-uBoatDir[i].z, uBoatDir[i].x)));
              float kelvin = exp(-pow(abs(side - max(0.0, -fwd) * 0.42 - 1.1) / 1.05, 2.0)) * smoothstep(2.2, -1.5, fwd) * smoothstep(-9.0, -1.5, fwd);
              wH += kelvin * 0.24 * spd;
              wake = max(wake, kelvin * 0.9 * spd);
            }
          }
        }

        wp.y += wH;
        vWorldPos = wp.xyz;
        vShoreDist = aShoreDist;
        vWaveH = wH;
        vWakeFoam = wake;
        vReflCoord = uReflMatrix * vec4(wp.x, 0.0, wp.z, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uStage;
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uBoatPos[4];
      uniform vec3 uBoatDir[4];
      uniform float uBoatSpeed[4];
      uniform sampler2D uFoamTex;
      uniform sampler2D uWakeTex;
      uniform vec4 uWakeBounds;
      uniform sampler2D uReflectionTex;
      uniform float uFogDensity;
      uniform sampler2D uShadowNearTex;
      uniform sampler2D uShadowFarTex;
      uniform mat4 uShadowNearMat;
      uniform mat4 uShadowFarMat;
      uniform float uShadowNearSize;
      uniform float uShadowFarSize;

      varying vec3 vWorldPos;
      varying float vShoreDist;
      varying float vWaveH;
      varying float vWakeFoam;
      varying vec4 vReflCoord;

      ${GLSL_SKY}
      ${GLSL_PBR_SHADOW}

      // Three-scale animated ripple heightfield + wake texture normal bend!
      float rippleField(vec2 p, float t) {
        float h = 0.0;
        // Scale 1: broad river current swells moving downstream (+Z opposite boat travel)
        h += (skyNoise(p * 0.14 + vec2(t * 0.12, -t * 0.34)) - 0.5) * 0.72;
        h += (skyNoise(p * 0.23 + vec2(-t * 0.16, -t * 0.26)) - 0.5) * 0.48;
        // Scale 2: medium wind chop
        h += (skyNoise(p * 0.78 + vec2(t * 0.38, -t * 0.55)) - 0.5) * 0.24;
        h += (skyNoise(p * 1.15 + vec2(-t * 0.44, t * 0.28)) - 0.5) * 0.16;
        // Scale 3: fine capillary shimmer
        h += (skyNoise(p * 3.15 + vec2(t * 0.85, -t * 0.72)) - 0.5) * 0.095;
        return h;
      }

      float wakeHeight(vec2 xz) {
        vec2 wuv = vec2(
          (xz.x - uWakeBounds.x) / (uWakeBounds.y - uWakeBounds.x),
          (xz.y - uWakeBounds.z) / (uWakeBounds.w - uWakeBounds.z)
        );
        if (wuv.x <= 0.0 || wuv.x >= 1.0 || wuv.y <= 0.0 || wuv.y >= 1.0) return 0.5;
        return texture2D(uWakeTex, wuv).g;
      }

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);

        // Stage 0: flat simple blue river
        if (uStage < 1.0) {
          vec3 flatCol = vec3(0.11, 0.33, 0.46);
          float lit = 0.65 + 0.35 * max(dot(vec3(0.0, 1.0, 0.0), L), 0.0);
          vec3 c = flatCol * lit;
          c = pow(clamp(c / (c + vec3(1.0)), 0.0, 1.0), vec3(1.0 / 2.2));
          gl_FragColor = vec4(c, 0.94);
          return;
        }

        // Compute ripple normal + wake gradient bending (Upgrade 2)
        vec3 N = vec3(0.0, 1.0, 0.0);
        float wakeFoamTex = 0.0;
        float crestMask = 0.0;
        if (uStage >= 2.0) {
          float eps = 0.16;
          float hc = rippleField(vWorldPos.xz, uTime);
          float hx = rippleField(vWorldPos.xz + vec2(eps, 0.0), uTime);
          float hz = rippleField(vWorldPos.xz + vec2(0.0, eps), uTime);

          // Sample wake gradient so boats visibly bend the water surface
          float wx = (wakeHeight(vWorldPos.xz + vec2(0.45, 0.0)) - wakeHeight(vWorldPos.xz - vec2(0.45, 0.0))) * 2.2;
          float wz = (wakeHeight(vWorldPos.xz + vec2(0.0, 0.45)) - wakeHeight(vWorldPos.xz - vec2(0.0, 0.45))) * 2.2;

          N = normalize(vec3((hc - hx) * 1.15 - wx, 1.0, (hc - hz) * 1.15 - wz));
          crestMask = smoothstep(0.06, 0.32, hc + vWaveH * 2.2);

          // Wake V-trail foam from history buffer
          vec2 wuv = vec2(
            (vWorldPos.x - uWakeBounds.x) / (uWakeBounds.y - uWakeBounds.x),
            (vWorldPos.z - uWakeBounds.z) / (uWakeBounds.w - uWakeBounds.z)
          );
          if (wuv.x > 0.0 && wuv.x < 1.0 && wuv.y > 0.0 && wuv.y < 1.0) {
            wakeFoamTex = texture2D(uWakeTex, wuv).r;
          }
        }

        float NdotV = max(dot(N, V), 0.001);
        float NdotL = max(dot(N, L), 0.0);
        vec3 H = normalize(L + V);
        float NdotH = max(dot(N, H), 0.0);

        // Deep river water absorption color vs shallow shoreline tint
        vec3 deepCol = vec3(0.018, 0.088, 0.115);
        vec3 shallowCol = vec3(0.085, 0.19, 0.15);
        float shallow = 1.0 - smoothstep(0.0, 5.2, vShoreDist);
        vec3 waterBase = mix(deepCol, shallowCol, shallow);

        // Upgrade 4: Water contact ambient occlusion beside each boat hull & riverbanks
        float hullAO = 1.0;
        float immediateFoam = 0.0;
        for (int i = 0; i < 4; i++) {
          vec2 rel = vWorldPos.xz - uBoatPos[i].xz;
          vec2 fwd = normalize(uBoatDir[i].xz + vec2(0.0, -0.0001));
          vec2 right = vec2(-fwd.y, fwd.x);
          float lf = dot(rel, fwd);
          float lr = dot(rel, right);
          // Elliptical hull footprint
          float hullDist = length(vec2(lf / 3.2, lr / 1.05));
          if (uStage >= 4.0) {
            hullAO *= mix(0.26, 1.0, smoothstep(0.76, 1.85, hullDist));
          }
          // Crisp bow spray whiskers & narrow churning stern rooster-tail wash
          float spd = clamp(uBoatSpeed[i] / 16.0, 0.0, 1.2);
          float bowSide = abs(abs(lr) - max(0.0, 2.2 - lf) * 0.42);
          float bowV = exp(-pow(bowSide / 0.42, 2.0)) * smoothstep(2.9, 1.4, lf) * smoothstep(-8.5, -1.0, lf) * spd;
          float sternWash = exp(-pow(lr / (0.62 + max(0.0, -lf) * 0.13), 2.0)) * smoothstep(-1.4, -2.5, lf) * smoothstep(-14.5, -3.2, lf) * spd;
          immediateFoam = max(immediateFoam, clamp(bowV * 0.85 + sternWash * 0.78, 0.0, 1.0));
        }

        // Shore bank AO darkening
        if (uStage >= 4.0) {
          hullAO *= mix(0.45, 1.0, smoothstep(0.0, 3.8, vShoreDist));
        }

        float shadow = evalDualShadow(vWorldPos, vec3(0.0, 1.0, 0.0));

        // Sky / planar reflection!
        vec3 R = reflect(-V, N);
        R.y = max(R.y, 0.02);
        vec3 reflCol = (uStage >= 5.0) ? evalEveningSky(R, L, uTime, 0.0) : evalSimpleSky(R, L) * 0.82;

        // Upgrade 7: Real planar reflection from mirrored camera, broken & stretched by ripples!
        if (uStage >= 7.0) {
          vec2 puv = vReflCoord.xy / max(vReflCoord.w, 0.0001) * 0.5 + 0.5;
          // Stretch reflection vertically & break along ripple normal slope
          vec2 distort = vec2(N.x * 0.028, N.z * 0.068) * (0.35 + 0.65 * (1.0 - NdotV));
          vec2 suv = clamp(puv + distort, vec2(0.004), vec2(0.996));
          vec3 planar = texture2D(uReflectionTex, suv).rgb;
          // Vertical multi-tap stretch mimicking specular elongation on rippled water
          planar += texture2D(uReflectionTex, clamp(suv + vec2(0.0, 0.0055), 0.004, 0.996)).rgb * 0.45;
          planar += texture2D(uReflectionTex, clamp(suv - vec2(0.0, 0.0055), 0.004, 0.996)).rgb * 0.45;
          planar /= 1.9;
          // Avoid double-gamma washout when scene renders directly before stage 12 tone-mapping
          if (uStage < 12.0) {
            planar = pow(max(planar, vec3(0.0)), vec3(2.2));
          }
          reflCol = mix(reflCol, planar, 0.95);
        }

        // Fresnel reflectance (water F0 = 0.02 -> strong mirror reflection at shallow angles!)
        float fresnel = (uStage >= 3.0) ? (0.04 + 0.96 * pow(1.0 - NdotV, 3.8)) : 0.22;
        float specMask = (uStage >= 3.0) ? 1.0 : 0.25;

        // Cook-Torrance glittering sun path on ripples
        float rough = mix(0.045, 0.16, shallow * 0.35 + vWakeFoam * 0.45);
        float D = D_GGX(NdotH, rough);
        float G = G_Smith(NdotV, NdotL, rough);
        float F = 0.02 + 0.98 * pow(1.0 - max(dot(V, H), 0.0), 5.0);
        vec3 sunCol = (uStage >= 5.0) ? uSunColor * 1.15 : vec3(1.5, 1.35, 1.05);
        vec3 sunGlint = vec3(D * G * F) / max(4.0 * NdotV * NdotL, 0.001) * sunCol * NdotL * shadow * specMask;
        // Clamp extreme single-pixel sparkle so bloom stays velvety
        sunGlint = min(sunGlint, vec3(12.0));

        vec3 bodyCol = waterBase * (0.55 + 0.45 * shadow) * hullAO;
        vec3 color = mix(bodyCol, reflCol * mix(0.75, 1.0, shadow), clamp(fresnel * 1.08, 0.06, 0.96)) + sunGlint;

        // Upgrade 8: Subsurface scattering through thin lifted wave crests backlit by the low sun!
        if (uStage >= 8.0) {
          float backLight = pow(clamp(dot(-V, L), 0.0, 1.0), 3.6);
          float crestSSS = crestMask * (0.45 + 0.55 * clamp(dot(N, -V + L * 0.5), 0.0, 1.0));
          vec3 sssTint = mix(vec3(0.06, 0.44, 0.38), vec3(0.95, 0.62, 0.22), backLight * 0.8);
          color += sssTint * crestSSS * (0.35 + backLight * 1.45) * shadow * 0.92;
        }

        // Fine lacy procedural cellular foam along shoreline + boat wake + bow whiskers!
        vec2 fuv1 = vWorldPos.xz * 0.55 + vec2(uTime * 0.05, -uTime * 0.18);
        vec2 fuv2 = vWorldPos.xz * 1.05 - vec2(uTime * 0.08, uTime * 0.22);
        float foamPat = texture2D(uFoamTex, fuv1).a * 0.58 + texture2D(uFoamTex, fuv2).a * 0.52;
        float shoreFoam = (1.0 - smoothstep(0.0, 0.95, vShoreDist)) * 0.72;
        float wakeFoam = max(vWakeFoam * 0.7, max(wakeFoamTex * 0.78, immediateFoam));
        float totalFoam = clamp((shoreFoam + wakeFoam * 0.95) * smoothstep(0.32, 0.82, foamPat) + immediateFoam * 0.28, 0.0, 0.88);

        vec3 foamLit = ((uStage >= 5.0) ? mix(vec3(0.32, 0.31, 0.36), vec3(1.15, 0.86, 0.64), shadow * 0.78 + 0.22) : vec3(0.86, 0.90, 0.94));
        color = mix(color, foamLit * hullAO, totalFoam);

        // Evening valley fog
        float dist = length(cameraPosition - vWorldPos);
        float fogAmt = 1.0 - exp(-pow(dist * uFogDensity * (uStage >= 5.0 ? 0.9 : 0.72), 1.15));
        vec3 viewDir = normalize(vWorldPos - cameraPosition);
        vec3 fogCol = (uStage >= 5.0)
          ? evalEveningSkyEx(vec3(viewDir.x, max(viewDir.y, 0.03), viewDir.z), L, uTime, 0.0, 0.0) * 0.84
          : vec3(0.60, 0.69, 0.80);
        color = mix(color, fogCol, clamp(fogAmt, 0.0, 0.88));

        if (uStage < 12.0) {
          color = pow(clamp(color / (color + vec3(1.0)), 0.0, 1.0), vec3(1.0 / 2.2));
        }

        // Shallow edge gently blends into wet riverbank pebbles
        float alpha = mix(0.62, 0.985, smoothstep(0.0, 1.15, vShoreDist));
        alpha = max(alpha, totalFoam * 0.85);
        gl_FragColor = vec4(color, alpha);
      }
    `,
  });
}

// Upgrade 10: Volumetric river mist light beams raymarched against dual shadow maps!
export function createVolumetricMaterial(shared) {
  return new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    transparent: false,
    uniforms: {
      ...shared,
      uDepthTex: { value: null },
      uInvProj: { value: new THREE.Matrix4() },
      uInvView: { value: new THREE.Matrix4() },
      uCameraPos: { value: new THREE.Vector3() },
      uSteps: { value: QUALITY.volumetricSteps },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uDepthTex;
      uniform mat4 uInvProj;
      uniform mat4 uInvView;
      uniform vec3 uCameraPos;
      uniform vec3 uSunDir;
      uniform float uTime;
      uniform float uSteps;
      uniform sampler2D uShadowNearTex;
      uniform sampler2D uShadowFarTex;
      uniform mat4 uShadowNearMat;
      uniform mat4 uShadowFarMat;
      varying vec2 vUv;

      float hash12(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float sampleShadowPoint(vec3 wp) {
        vec4 spF = uShadowFarMat * vec4(wp, 1.0);
        vec3 pf = spF.xyz / max(spF.w, 0.0001) * 0.5 + 0.5;
        if (pf.x > 0.01 && pf.x < 0.99 && pf.y > 0.01 && pf.y < 0.99 && pf.z > 0.0 && pf.z < 1.0) {
          float df = texture2D(uShadowFarTex, pf.xy).r;
          return (pf.z - 0.003 <= df) ? 1.0 : 0.0;
        }
        vec4 spN = uShadowNearMat * vec4(wp, 1.0);
        vec3 pn = spN.xyz / max(spN.w, 0.0001) * 0.5 + 0.5;
        if (pn.x > 0.01 && pn.x < 0.99 && pn.y > 0.01 && pn.y < 0.99 && pn.z > 0.0 && pn.z < 1.0) {
          float dn = texture2D(uShadowNearTex, pn.xy).r;
          return (pn.z - 0.002 <= dn) ? 1.0 : 0.0;
        }
        return 1.0;
      }

      float mistNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
          mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      void main() {
        float depth = texture2D(uDepthTex, vUv).r;
        vec4 ndc = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
        vec4 viewPos = uInvProj * ndc;
        viewPos /= max(viewPos.w, 0.0001);
        vec3 worldEnd = (uInvView * viewPos).xyz;
        vec3 ray = worldEnd - uCameraPos;
        float maxDist = min(length(ray), 260.0);
        vec3 dir = ray / max(length(ray), 0.0001);

        // Henyey-Greenstein forward scattering around the low sunset
        float cosTheta = dot(dir, normalize(uSunDir));
        float g = 0.68;
        float phase = (1.0 - g * g) / (4.0 * 3.14159 * pow(max(1.0 + g * g - 2.0 * g * cosTheta, 0.01), 1.5));
        phase = min(phase, 2.2);

        float jitter = hash12(gl_FragCoord.xy + fract(uTime));
        float stepLen = maxDist / max(uSteps, 8.0);
        float accum = 0.0;

        for (int i = 0; i < 30; i++) {
          if (float(i) >= uSteps) break;
          float t = (float(i) + jitter) * stepLen;
          vec3 p = uCameraPos + dir * t;
          // Mist hugs the river surface and dissolves above treetops
          float heightFalloff = exp(-max(p.y - 0.5, 0.0) * 0.14) * smoothstep(-2.0, 0.2, p.y);
          float drift = 0.65 + 0.5 * mistNoise(p.xz * 0.032 + vec2(uTime * 0.04, -uTime * 0.03));
          float density = heightFalloff * drift;
          if (density > 0.015) {
            float lit = sampleShadowPoint(p);
            accum += lit * density * stepLen;
          }
        }

        vec3 beamCol = vec3(1.18, 0.72, 0.36) * accum * (0.0115 + 0.012 * phase);
        // Subtle distance haze scatter inside shadow
        gl_FragColor = vec4(beamCol, 1.0);
      }
    `,
  });
}

// Upgrade 11 & 12: Final composite pass
// - Additive volumetric river mist beams (Upgrade 10)
// - Depth + previous-camera motion blur with boat mask keeping boats sharp! (Upgrade 11)
// - Soft HDR bloom, ACES filmic tone curve, warm-high / cool-shadow split grade, vignette, fine grain (Upgrade 12)
export function createPostMaterial() {
  return new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uStage: { value: 12 },
      uTime: { value: 0 },
      uSceneTex: { value: null },
      uDepthTex: { value: null },
      uVolTex: { value: null },
      uBloomTex: { value: null },
      uBoatMaskTex: { value: null },
      uPrevViewProj: { value: new THREE.Matrix4() },
      uInvViewProj: { value: new THREE.Matrix4() },
      uResolution: { value: new THREE.Vector2(1280, 720) },
      uMotionScale: { value: 0.44 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uStage;
      uniform float uTime;
      uniform sampler2D uSceneTex;
      uniform sampler2D uDepthTex;
      uniform sampler2D uVolTex;
      uniform sampler2D uBloomTex;
      uniform sampler2D uBoatMaskTex;
      uniform mat4 uPrevViewProj;
      uniform mat4 uInvViewProj;
      uniform vec2 uResolution;
      uniform float uMotionScale;
      varying vec2 vUv;

      // ACES filmic tone mapping (Narkowicz fit)
      vec3 acesFilm(vec3 x) {
        const float a = 2.51;
        const float b = 0.03;
        const float c = 2.43;
        const float d = 0.59;
        const float e = 0.14;
        return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
      }

      float grainHash(vec2 p) {
        return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
      }

      void main() {
        vec3 col = texture2D(uSceneTex, vUv).rgb;

        // Upgrade 11: True screen-space motion blur from depth + previous camera, keeping boats razor sharp!
        if (uStage >= 11.0) {
          float isBoat = texture2D(uBoatMaskTex, vUv).r;
          if (isBoat < 0.45) {
            float depth = texture2D(uDepthTex, vUv).r;
            vec4 clipNow = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
            vec4 worldPos = uInvViewProj * clipNow;
            worldPos /= max(worldPos.w, 0.0001);
            vec4 clipPrev = uPrevViewProj * worldPos;
            vec2 uvPrev = (clipPrev.xy / max(clipPrev.w, 0.0001)) * 0.5 + 0.5;
            vec2 vel = (vUv - uvPrev) * uMotionScale;
            float speed = length(vel);
            // Clamp extreme camera jumps / teleports
            if (speed > 0.018) vel = vel / speed * 0.018;
            // Suppress blur on very distant sky
            float skyFade = (depth > 0.999) ? 0.14 : 1.0;
            vel *= skyFade;

            if (length(vel) > 0.0008) {
              vec3 accum = col;
              float wsum = 1.0;
              const int TAPS = 7;
              for (int i = 1; i <= TAPS; i++) {
                float t = (float(i) / float(TAPS) - 0.5) * 2.0;
                vec2 suv = clamp(vUv + vel * t, vec2(0.002), vec2(0.998));
                // Don't smear boat pixels into the surrounding scenery
                float m = texture2D(uBoatMaskTex, suv).r;
                if (m < 0.45) {
                  accum += texture2D(uSceneTex, suv).rgb;
                  wsum += 1.0;
                }
              }
              col = accum / wsum;
            }
          }
        }

        // Upgrade 10: Add volumetric river mist sunbeams
        if (uStage >= 10.0) {
          col += texture2D(uVolTex, vUv).rgb * 0.62;
        }

        // Upgrade 12: Soft bloom + ACES filmic tone curve + split-tone grade + vignette + fine grain
        if (uStage >= 12.0) {
          vec3 bloom = texture2D(uBloomTex, vUv).rgb;
          col += bloom * 0.24;

          // Exposure & filmic tone curve
          col = acesFilm(col * 0.88);

          // Split-toning: warm amber highlights, cool indigo-slate shadows
          float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
          vec3 coolShadow = vec3(0.91, 0.95, 1.09);
          vec3 warmHigh = vec3(1.07, 1.01, 0.92);
          col *= mix(coolShadow, warmHigh, smoothstep(0.14, 0.78, lum));

          // Gentle contrast S-curve + saturation polish
          col = mix(col, col * col * (3.0 - 2.0 * col), 0.16);
          float gLum = dot(col, vec3(0.299, 0.587, 0.114));
          col = mix(vec3(gLum), col, 1.12);

          // Subtle cinematic vignette
          vec2 d = (vUv - 0.5) * vec2(uResolution.x / max(uResolution.y, 1.0) * 0.78, 1.0);
          float vig = 1.0 - smoothstep(0.58, 1.28, length(d));
          col *= mix(0.76, 1.0, vig);

          // Fine animated film grain
          float g = (grainHash(vUv * uResolution + fract(uTime * 17.3) * 100.0) - 0.5) * 0.028;
          col = clamp(col + g, 0.0, 1.0);

          // Linear -> sRGB encode
          col = pow(col, vec3(1.0 / 2.2));
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

// Soft bloom bright-pass + separable Gaussian blur shaders
export function createBloomExtractMaterial() {
  return new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uTex: { value: null },
      uThreshold: { value: 1.08 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uTex;
      uniform float uThreshold;
      varying vec2 vUv;
      void main() {
        vec3 c = texture2D(uTex, vUv).rgb;
        float lum = max(c.r, max(c.g, c.b));
        float soft = clamp((lum - uThreshold) / max(lum, 0.001), 0.0, 1.0);
        gl_FragColor = vec4(min(c * soft, vec3(6.0)), 1.0);
      }
    `,
  });
}

export function createBlurMaterial() {
  return new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uTex: { value: null },
      uDir: { value: new THREE.Vector2(1.0 / 640, 0.0) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uTex;
      uniform vec2 uDir;
      varying vec2 vUv;
      void main() {
        vec3 sum = texture2D(uTex, vUv).rgb * 0.227027;
        sum += texture2D(uTex, vUv + uDir * 1.3846).rgb * 0.316216;
        sum += texture2D(uTex, vUv - uDir * 1.3846).rgb * 0.316216;
        sum += texture2D(uTex, vUv + uDir * 3.2308).rgb * 0.070270;
        sum += texture2D(uTex, vUv - uDir * 3.2308).rgb * 0.070270;
        gl_FragColor = vec4(sum, 1.0);
      }
    `,
  });
}
