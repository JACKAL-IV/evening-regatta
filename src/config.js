export const isMobile = (() => {
  if (typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const touch = navigator.maxTouchPoints > 1 && Math.min(window.innerWidth, window.innerHeight) < 900;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || touch;
})();

export const QUALITY = {
  isMobile,
  texSize: isMobile ? 256 : 512,
  smallTexSize: isMobile ? 128 : 256,
  leafTexSize: isMobile ? 128 : 256,
  terrainSegZ: isMobile ? 150 : 240,
  terrainSegX: isMobile ? 64 : 104,
  waterSegZ: isMobile ? 140 : 220,
  waterSegX: isMobile ? 24 : 38,
  treeCountPerBank: isMobile ? 85 : 175,
  pineCountPerBank: isMobile ? 40 : 85,
  bushCountPerBank: isMobile ? 45 : 95,
  shadowNearSize: isMobile ? 1024 : 2048,
  shadowFarSize: isMobile ? 1024 : 2048,
  reflectionScale: isMobile ? 0.42 : 0.65,
  volumetricScale: isMobile ? 0.35 : 0.5,
  volumetricSteps: isMobile ? 16 : 26,
  sprayDroplets: isMobile ? 1400 : 3200,
  mistParticles: isMobile ? 140 : 280,
  minPixelRatio: isMobile ? 0.65 : 0.65,
  maxPixelRatio: isMobile ? 1.5 : Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2),
};

export const STAGE_NAMES = [
  'Base Flat Shapes',
  '1 · Procedural Noise',
  '2 · Normal Maps & Ripples',
  '3 · Roughness & Cook-Torrance',
  '4 · Ambient Occlusion',
  '5 · HDRI Evening Sky',
  '6 · Dual Soft Shadows',
  '7 · Planar Reflection',
  '8 · Subsurface Scattering',
  '9 · Hull Spray Particles',
  '10 · Volumetric Light',
  '11 · Motion Blur',
  '12 · Color Grade & Bloom',
];

export const COURSE = {
  startZ: 0,
  finishZ: -540,
  bridgeZ: -568,
  terrainMinZ: 90,
  terrainMaxZ: -740,
  terrainHalfWidth: 260,
  waterLevel: 0.0,
  riverHalfWidth: 16.5,
};

// Low evening sun positioned slightly right-ahead behind the finish hills & bridge
// so we get dramatic rim light, golden planar reflections, leaf/wave SSS, and crepuscular rays!
export const SUN_DIR = (() => {
  const x = 0.34;
  const y = 0.145;
  const z = -0.929;
  const len = Math.hypot(x, y, z);
  return { x: x / len, y: y / len, z: z / len };
})();
