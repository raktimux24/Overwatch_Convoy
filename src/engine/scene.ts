import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { ScenarioId } from '../types';

export interface GameSceneHandle {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  sunLight: THREE.DirectionalLight;
  setScenario: (scenario: ScenarioId) => void;
  render: (camera: THREE.Camera) => void;
  updateSunTarget: (targetPos: THREE.Vector3) => void;
  resize: (width?: number, height?: number) => void;
  dispose: () => void;
}

interface BiomeLightingSpec {
  background: number;
  fogColor: number;
  fogDensity: number;
  topColor: number;
  midColor: number;
  horizonColor: number;
  sunGlowColor: number;
  mesaColor: number;
  cloudDark: number;
  cloudLit: number;
  starIntensity: number;
  sunColor: number;
  sunIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  ambientColor: number;
  ambientIntensity: number;
  rimColor: number;
  rimIntensity: number;
  exposure: number;
  bloomStrength: number;
  bloomThreshold: number;
  envZenith: number;
  envHorizon: number;
  envGround: number;
  envSunColor: [number, number, number];
}

const BIOME_SPECS: Record<ScenarioId, BiomeLightingSpec> = {
  canyon_dusk: {
    background: 0x1f3140,
    fogColor: 0x3a424d,
    fogDensity: 0.00112,
    topColor: 0x0f1e2e,
    midColor: 0x233b4e,
    horizonColor: 0xba6943,
    sunGlowColor: 0xffb468,
    mesaColor: 0x282127,
    cloudDark: 0x333d52,
    cloudLit: 0xf59962,
    starIntensity: 0.75,
    sunColor: 0xffb26b,
    sunIntensity: 3.2,
    hemiSky: 0x698da8,
    hemiGround: 0xa85e3a,
    hemiIntensity: 1.45,
    ambientColor: 0x3a4b5c,
    ambientIntensity: 0.42,
    rimColor: 0x7ca6c7,
    rimIntensity: 0.65,
    exposure: 1.18,
    bloomStrength: 0.42,
    bloomThreshold: 0.80,
    envZenith: 0x16293b,
    envHorizon: 0xd97b48,
    envGround: 0x6b3a24,
    envSunColor: [4.5, 2.8, 1.5],
  },
  arctic_ridge: {
    background: 0x8ea9bf,
    fogColor: 0xa9c0d1,
    fogDensity: 0.00132,
    topColor: 0x456785,
    midColor: 0x85a4bd,
    horizonColor: 0xdbeaf5,
    sunGlowColor: 0xe6f7ff,
    mesaColor: 0x5c768c,
    cloudDark: 0x8ba3b8,
    cloudLit: 0xf2f8fc,
    starIntensity: 0.0,
    sunColor: 0xe3f4ff,
    sunIntensity: 2.75,
    hemiSky: 0xd2ebff,
    hemiGround: 0x6c879e,
    hemiIntensity: 1.65,
    ambientColor: 0x7c97ad,
    ambientIntensity: 0.48,
    rimColor: 0xb8e0ff,
    rimIntensity: 0.7,
    exposure: 1.12,
    bloomStrength: 0.34,
    bloomThreshold: 0.86,
    envZenith: 0x6991b3,
    envHorizon: 0xdcf0fc,
    envGround: 0x6a8296,
    envSunColor: [3.2, 3.8, 4.2],
  },
  night_corridor: {
    background: 0x122238,
    fogColor: 0x1a2c47,
    fogDensity: 0.00072,
    topColor: 0x091429,
    midColor: 0x182d4f,
    horizonColor: 0x355585,
    sunGlowColor: 0xd0e8ff,
    mesaColor: 0x172740,
    cloudDark: 0x1f3457,
    cloudLit: 0x6f98cf,
    starIntensity: 2.3,
    sunColor: 0xb8d8ff,
    sunIntensity: 2.60,
    hemiSky: 0x5f88bf,
    hemiGround: 0x344863,
    hemiIntensity: 1.78,
    ambientColor: 0x385275,
    ambientIntensity: 0.76,
    rimColor: 0x9cc4f5,
    rimIntensity: 1.0,
    exposure: 1.26,
    bloomStrength: 0.50,
    bloomThreshold: 0.78,
    envZenith: 0x1a3052,
    envHorizon: 0x527db5,
    envGround: 0x263852,
    envSunColor: [3.6, 4.4, 5.5],
  },
  volcanic_caldera: {
    background: 0x3b1d14,
    fogColor: 0x4a2419,
    fogDensity: 0.00076,
    topColor: 0x26100c,
    midColor: 0x542216,
    horizonColor: 0xe66524,
    sunGlowColor: 0xffa64d,
    mesaColor: 0x29130e,
    cloudDark: 0x451f17,
    cloudLit: 0xff8238,
    starIntensity: 0.0,
    sunColor: 0xffad66,
    sunIntensity: 3.4,
    hemiSky: 0xe07840,
    hemiGround: 0xff6a1f,
    hemiIntensity: 1.80,
    ambientColor: 0x663829,
    ambientIntensity: 0.72,
    rimColor: 0xffa052,
    rimIntensity: 1.0,
    exposure: 1.26,
    bloomStrength: 0.50,
    bloomThreshold: 0.78,
    envZenith: 0x3d1911,
    envHorizon: 0xe86b2a,
    envGround: 0x993814,
    envSunColor: [5.0, 2.8, 1.3],
  },
};

function createBiomeEnvironmentMap(
  renderer: THREE.WebGLRenderer,
  spec: BiomeLightingSpec
): THREE.WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();

  const envDome = new THREE.Mesh(
    new THREE.SphereGeometry(50, 24, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        zenith: { value: new THREE.Color(spec.envZenith) },
        horizon: { value: new THREE.Color(spec.envHorizon) },
        ground: { value: new THREE.Color(spec.envGround) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vPos;
        void main() {
          vPos = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 zenith;
        uniform vec3 horizon;
        uniform vec3 ground;
        varying vec3 vPos;
        void main() {
          float y = vPos.y;
          vec3 col = y >= 0.0
            ? mix(horizon, zenith, pow(clamp(y, 0.0, 1.0), 0.55))
            : mix(horizon * 0.7, ground, clamp(-y * 2.2, 0.0, 1.0));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    })
  );
  envScene.add(envDome);

  const [sr, sg, sb] = spec.envSunColor;
  const sunDisc = new THREE.Mesh(
    new THREE.SphereGeometry(5.5, 16, 12),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(sr, sg, sb) })
  );
  sunDisc.position.set(-28, 9, -32);
  envScene.add(sunDisc);

  const coolRim = new THREE.Mesh(
    new THREE.SphereGeometry(9, 12, 10),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(spec.rimColor) })
  );
  coolRim.position.set(24, 18, 22);
  envScene.add(coolRim);

  const envRT = pmrem.fromScene(envScene, 0.035);
  pmrem.dispose();
  envDome.geometry.dispose();
  (envDome.material as THREE.Material).dispose();
  sunDisc.geometry.dispose();
  (sunDisc.material as THREE.Material).dispose();
  coolRim.geometry.dispose();
  (coolRim.material as THREE.Material).dispose();

  return envRT;
}

function createBiomeSkyDome(spec: BiomeLightingSpec): {
  mesh: THREE.Mesh;
  uniforms: Record<string, THREE.IUniform>;
} {
  const skyGeo = new THREE.SphereGeometry(2200, 40, 24);
  const uniforms: Record<string, THREE.IUniform> = {
    topColor: { value: new THREE.Color(spec.topColor) },
    midColor: { value: new THREE.Color(spec.midColor) },
    horizonColor: { value: new THREE.Color(spec.horizonColor) },
    sunGlowColor: { value: new THREE.Color(spec.sunGlowColor) },
    mesaColor: { value: new THREE.Color(spec.mesaColor) },
    cloudDark: { value: new THREE.Color(spec.cloudDark) },
    cloudLit: { value: new THREE.Color(spec.cloudLit) },
    starIntensity: { value: spec.starIntensity },
    moonMode: { value: 0.0 },
    volcanicMode: { value: 0.0 },
    sunDir: { value: new THREE.Vector3(-0.62, 0.17, -0.77).normalize() },
    uTime: { value: 0 },
  };

  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms,
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 topColor;
      uniform vec3 midColor;
      uniform vec3 horizonColor;
      uniform vec3 sunGlowColor;
      uniform vec3 mesaColor;
      uniform vec3 cloudDark;
      uniform vec3 cloudLit;
      uniform float starIntensity;
      uniform float moonMode;
      uniform float volcanicMode;
      uniform vec3 sunDir;
      uniform float uTime;
      varying vec3 vWorldDir;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * noise(p);
          p *= 2.04;
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        float h = clamp(dir.y, 0.0, 1.0);

        vec3 col = mix(horizonColor, midColor, smoothstep(0.0, 0.25, h));
        col = mix(col, topColor, smoothstep(0.22, 0.72, h));

        float sunDot = max(dot(dir, sunDir), 0.0);
        if (moonMode > 0.5) {
          // Luminous silver full moon disc + soft atmospheric lunar halo
          vec3 moonDir = normalize(vec3(-0.56, 0.28, -0.78));
          float moonDot = max(dot(dir, moonDir), 0.0);
          float moonDisc = smoothstep(0.9972, 0.9985, moonDot);
          col += sunGlowColor * pow(moonDot, 8.0) * 0.45;
          col += vec3(0.76, 0.89, 1.0) * pow(moonDot, 48.0) * 0.65;
          col += vec3(1.15, 1.25, 1.38) * moonDisc;
        } else if (volcanicMode > 0.5) {
          // Glowing volcanic caldera magma corona & rising incandescent ash plume on horizon
          col += vec3(1.0, 0.46, 0.14) * pow(sunDot, 4.0) * 0.55;
          col += vec3(1.0, 0.74, 0.34) * pow(sunDot, 22.0) * 0.65;
          float calderaBand = exp(-abs(dir.y - 0.04) * 16.0);
          col += vec3(1.0, 0.42, 0.10) * calderaBand * (0.45 + 0.55 * pow(sunDot, 2.0));
        } else {
          col += sunGlowColor * pow(sunDot, 6.0) * 0.42;
          col += sunGlowColor * pow(sunDot, 42.0) * 0.50;
          col += vec3(1.0, 0.96, 0.88) * pow(sunDot, 220.0) * 0.95;
        }

        // Starfield (strong in night_corridor, subtle in canyon_dusk, off in arctic/volcanic)
        if (starIntensity > 0.01 && dir.y > 0.14) {
          vec2 starGrid = floor(dir.xz / max(dir.y, 0.12) * 105.0);
          float starVal = hash(starGrid);
          float threshold = mix(0.994, 0.985, clamp(starIntensity * 0.4, 0.0, 1.0));
          if (starVal > threshold) {
            float twinkle = 0.65 + 0.35 * sin(uTime * 2.5 + starVal * 120.0);
            float starAlpha = smoothstep(0.14, 0.45, dir.y) * twinkle * starIntensity;
            col += vec3(0.85, 0.92, 1.0) * starAlpha;
          }
        }

        // Layered biome clouds
        if (dir.y > 0.03) {
          vec2 cloudUV = dir.xz / (dir.y + 0.18) * 1.35 + vec2(uTime * 0.004, -uTime * 0.002);
          float c1 = fbm(cloudUV);
          float c2 = fbm(cloudUV * 2.1 + vec2(4.2, -1.7));
          float cloudMask = smoothstep(0.47, 0.78, c1 * 0.7 + c2 * 0.3);
          float horizonFade = smoothstep(0.03, 0.18, dir.y) * smoothstep(0.85, 0.28, dir.y);
          vec3 cDark = mix(cloudDark, cloudLit * 0.6, pow(sunDot, 2.0));
          vec3 cloudCol = mix(cDark, cloudLit, smoothstep(0.35, 0.75, c2) * (0.45 + 0.55 * pow(sunDot, 2.0)));
          col = mix(col, cloudCol, cloudMask * horizonFade * 0.68);
        }

        // Distant mesa/mountain horizon silhouettes
        float az = atan(dir.z, dir.x);
        float mesaNoise = noise(vec2(az * 5.0, 1.3)) * 0.5 + noise(vec2(az * 13.0, 4.7)) * 0.28;
        float mesaHeight = floor(mesaNoise * 4.5) / 4.5 * 0.042 + 0.008;
        if (dir.y < mesaHeight && dir.y > -0.15) {
          float edge = smoothstep(mesaHeight, mesaHeight - 0.004, dir.y);
          vec3 silhouetteCol = mix(mesaColor, horizonColor * 0.45, pow(sunDot, 3.0) * 0.55);
          col = mix(col, silhouetteCol, edge * 0.88);
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(skyGeo, skyMat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -100;
  return { mesh, uniforms };
}

export function createGameScene(container: HTMLElement): GameSceneHandle {
  const width = container.clientWidth || window.innerWidth;
  const height = container.clientHeight || window.innerHeight;
  const getMaxDpr = (w: number): number => (w >= 1280 ? 1.0 : 1.25);
  let maxDpr = getMaxDpr(width);
  const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(dpr);
  renderer.setSize(width, height);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = BIOME_SPECS.canyon_dusk.exposure;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  container.innerHTML = '';
  container.appendChild(renderer.domElement);

  const initialSpec = BIOME_SPECS.canyon_dusk;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(initialSpec.background);
  const fog = new THREE.FogExp2(initialSpec.fogColor, initialSpec.fogDensity);
  scene.fog = fog;

  const envCache = new Map<ScenarioId, THREE.WebGLRenderTarget>();
  const initialEnv = createBiomeEnvironmentMap(renderer, initialSpec);
  envCache.set('canyon_dusk', initialEnv);
  scene.environment = initialEnv.texture;

  const { mesh: skyDome, uniforms: skyUniforms } = createBiomeSkyDome(initialSpec);
  scene.add(skyDome);

  const hemiLight = new THREE.HemisphereLight(
    initialSpec.hemiSky,
    initialSpec.hemiGround,
    initialSpec.hemiIntensity
  );
  hemiLight.position.set(0, 120, 0);
  scene.add(hemiLight);

  const ambientLight = new THREE.AmbientLight(
    initialSpec.ambientColor,
    initialSpec.ambientIntensity
  );
  scene.add(ambientLight);

  const rimLight = new THREE.DirectionalLight(initialSpec.rimColor, initialSpec.rimIntensity);
  rimLight.position.set(110, 80, 95);
  scene.add(rimLight);

  const sunOffset = new THREE.Vector3(-135, 96, -145);
  const sunLight = new THREE.DirectionalLight(initialSpec.sunColor, initialSpec.sunIntensity);
  sunLight.position.copy(sunOffset);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.width = 1024;
  sunLight.shadow.mapSize.height = 1024;
  sunLight.shadow.camera.near = 20;
  sunLight.shadow.camera.far = 460;
  const shadowExtent = 120;
  sunLight.shadow.camera.left = -shadowExtent;
  sunLight.shadow.camera.right = shadowExtent;
  sunLight.shadow.camera.top = shadowExtent;
  sunLight.shadow.camera.bottom = -shadowExtent;
  sunLight.shadow.bias = -0.00045;
  sunLight.shadow.normalBias = 0.04;

  scene.add(sunLight);
  scene.add(sunLight.target);

  const composerRT = new THREE.WebGLRenderTarget(
    Math.max(1, Math.floor(width * dpr)),
    Math.max(1, Math.floor(height * dpr)),
    {
      type: THREE.HalfFloatType,
      samples: 2,
    }
  );
  const composer = new EffectComposer(renderer, composerRT);
  composer.setPixelRatio(dpr);
  composer.setSize(width, height);

  const placeholderCam = new THREE.PerspectiveCamera(60, width / Math.max(1, height), 0.1, 2800);
  const renderPass = new RenderPass(scene, placeholderCam);
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(Math.max(1, Math.floor(width * 0.35)), Math.max(1, Math.floor(height * 0.35))),
    initialSpec.bloomStrength,
    0.35,
    initialSpec.bloomThreshold
  );
  const outputPass = new OutputPass();

  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(outputPass);

  let skyClock = 0;
  let frameCounter = 0;
  let needsCompile = true;

  const setScenario = (scenario: ScenarioId): void => {
    const spec = BIOME_SPECS[scenario] ?? BIOME_SPECS.canyon_dusk;

    (scene.background as THREE.Color).setHex(spec.background);
    fog.color.setHex(spec.fogColor);
    fog.density = spec.fogDensity;

    (skyUniforms.topColor.value as THREE.Color).setHex(spec.topColor);
    (skyUniforms.midColor.value as THREE.Color).setHex(spec.midColor);
    (skyUniforms.horizonColor.value as THREE.Color).setHex(spec.horizonColor);
    (skyUniforms.sunGlowColor.value as THREE.Color).setHex(spec.sunGlowColor);
    (skyUniforms.mesaColor.value as THREE.Color).setHex(spec.mesaColor);
    (skyUniforms.cloudDark.value as THREE.Color).setHex(spec.cloudDark);
    (skyUniforms.cloudLit.value as THREE.Color).setHex(spec.cloudLit);
    skyUniforms.starIntensity.value = spec.starIntensity;
    skyUniforms.moonMode.value = scenario === 'night_corridor' ? 1.0 : 0.0;
    skyUniforms.volcanicMode.value = scenario === 'volcanic_caldera' ? 1.0 : 0.0;

    sunLight.color.setHex(spec.sunColor);
    sunLight.intensity = spec.sunIntensity;
    hemiLight.color.setHex(spec.hemiSky);
    hemiLight.groundColor.setHex(spec.hemiGround);
    hemiLight.intensity = spec.hemiIntensity;
    ambientLight.color.setHex(spec.ambientColor);
    ambientLight.intensity = spec.ambientIntensity;
    rimLight.color.setHex(spec.rimColor);
    rimLight.intensity = spec.rimIntensity;

    renderer.toneMappingExposure = spec.exposure;
    bloomPass.strength = spec.bloomStrength;
    bloomPass.threshold = spec.bloomThreshold;

    let envRT = envCache.get(scenario);
    if (!envRT) {
      envRT = createBiomeEnvironmentMap(renderer, spec);
      envCache.set(scenario, envRT);
    }
    scene.environment = envRT.texture;
    renderer.shadowMap.needsUpdate = true;
    needsCompile = true;
  };

  const render = (camera: THREE.Camera): void => {
    if (!camera.parent) {
      scene.add(camera);
    }
    if (needsCompile) {
      needsCompile = false;
      renderer.compile(scene, camera);
      renderer.shadowMap.needsUpdate = true;
    } else if ((frameCounter & 1) === 0) {
      renderer.shadowMap.needsUpdate = true;
    }
    frameCounter++;
    skyClock += 0.016;
    skyUniforms.uTime.value = skyClock;
    renderPass.camera = camera;
    composer.render();
  };

  const updateSunTarget = (targetPos: THREE.Vector3): void => {
    sunLight.target.position.copy(targetPos);
    sunLight.position.copy(targetPos).add(sunOffset);
    sunLight.target.updateMatrixWorld();
    skyDome.position.set(targetPos.x, targetPos.y * 0.5, targetPos.z);
  };

  const resize = (w?: number, h?: number): void => {
    const nextW = w ?? (container.clientWidth || window.innerWidth);
    const nextH = h ?? (container.clientHeight || window.innerHeight);
    maxDpr = getMaxDpr(nextW);
    const nextDpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    renderer.setPixelRatio(nextDpr);
    renderer.setSize(nextW, nextH);
    composer.setPixelRatio(nextDpr);
    composer.setSize(nextW, nextH);
    bloomPass.resolution.set(
      Math.max(1, Math.floor(nextW * 0.35)),
      Math.max(1, Math.floor(nextH * 0.35))
    );
  };

  const dispose = (): void => {
    composer.dispose();
    composerRT.dispose();
    for (const rt of envCache.values()) {
      rt.dispose();
    }
    envCache.clear();
    skyDome.geometry.dispose();
    (skyDome.material as THREE.Material).dispose();
    renderer.dispose();
    if (renderer.domElement.parentElement === container) {
      container.removeChild(renderer.domElement);
    }
  };

  return {
    renderer,
    scene,
    sunLight,
    setScenario,
    render,
    updateSunTarget,
    resize,
    dispose,
  };
}
