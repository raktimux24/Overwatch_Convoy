import * as THREE from 'three';
import type { ScenarioId } from '../types';

export interface PBRTextureSet {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  dispose: () => void;
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for procedural PBR texture');
  }
  return [canvas, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  repeatX = 1,
  repeatY = 1,
  clamp = false
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapT = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

const cliffCache = new Map<ScenarioId, PBRTextureSet>();
const roadCache = new Map<ScenarioId, PBRTextureSet>();
let cachedArmor: PBRTextureSet | null = null;
let cachedHeadlightBeam: THREE.CanvasTexture | null = null;
let cachedHeadlightPool: THREE.CanvasTexture | null = null;
let cachedContactShadow: THREE.CanvasTexture | null = null;
let cachedDustMote: THREE.CanvasTexture | null = null;

interface CliffBiomePalette {
  seed: number;
  base: string;
  bands: string[];
  seamColor: string;
  speckLight: string;
  speckDark: string;
  crackColor: string;
  moltenVeins?: boolean;
}

const CLIFF_PALETTES: Record<ScenarioId, CliffBiomePalette> = {
  canyon_dusk: {
    seed: 4019,
    base: '#a85f3b',
    bands: ['#c9824f', '#b5663c', '#8f472a', '#d49862', '#733722', '#a65a36'],
    seamColor: 'rgba(74, 35, 22, 0.38)',
    speckLight: 'rgba(235, 185, 130, 0.14)',
    speckDark: 'rgba(55, 24, 14, 0.16)',
    crackColor: 'rgba(42, 18, 12, 0.35)',
  },
  arctic_ridge: {
    seed: 5113,
    base: '#9db4c7',
    bands: ['#dcebf7', '#b6cede', '#7c95aa', '#e8f3fc', '#5d7488', '#a3bed3'],
    seamColor: 'rgba(52, 74, 96, 0.35)',
    speckLight: 'rgba(255, 255, 255, 0.25)',
    speckDark: 'rgba(48, 68, 88, 0.16)',
    crackColor: 'rgba(42, 66, 92, 0.38)',
  },
  night_corridor: {
    seed: 6229,
    base: '#5d6f8c',
    bands: ['#849bbf', '#485873', '#9bb2d6', '#3a4861', '#7085a8', '#526380'],
    seamColor: 'rgba(18, 26, 42, 0.52)',
    speckLight: 'rgba(205, 226, 255, 0.28)',
    speckDark: 'rgba(16, 24, 40, 0.26)',
    crackColor: 'rgba(18, 26, 42, 0.52)',
  },
  volcanic_caldera: {
    seed: 7331,
    base: '#4a4547',
    bands: ['#615a5c', '#3b3638', '#736866', '#312c2e', '#594b47', '#474143'],
    seamColor: 'rgba(22, 16, 15, 0.58)',
    speckLight: 'rgba(190, 148, 125, 0.22)',
    speckDark: 'rgba(14, 11, 11, 0.30)',
    crackColor: 'rgba(255, 142, 42, 0.88)',
    moltenVeins: true,
  },
};

/**
 * Generates a high-resolution striated cliff/rock PBR texture set for the given biome.
 */
export function getCliffTextureSet(scenario: ScenarioId): PBRTextureSet {
  const existing = cliffCache.get(scenario);
  if (existing) return existing;

  const cfg = CLIFF_PALETTES[scenario];
  const size = 512;
  const rand = seededRand(cfg.seed);

  const [diffCanvas, dCtx] = makeCanvas(size);
  const [bumpCanvas, bCtx] = makeCanvas(size);
  const [roughCanvas, rCtx] = makeCanvas(size);

  dCtx.fillStyle = cfg.base;
  dCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = scenario === 'arctic_ridge' ? '#a8a8a8' : '#d8d8d8';
  rCtx.fillRect(0, 0, size, size);

  let y = 0;
  while (y < size) {
    const bandH = 6 + Math.floor(rand() * 24);
    const color = cfg.bands[Math.floor(rand() * cfg.bands.length)];
    dCtx.fillStyle = color;
    dCtx.globalAlpha = 0.75 + rand() * 0.22;

    dCtx.beginPath();
    dCtx.moveTo(0, y);
    const amp = 2 + rand() * 5;
    const freq = (Math.floor(rand() * 2) + 1) * Math.PI * 2;
    const phase = rand() * Math.PI * 2;
    for (let x = 0; x <= size; x += 16) {
      dCtx.lineTo(x, y + Math.sin((x / size) * freq + phase) * amp);
    }
    for (let x = size; x >= 0; x -= 16) {
      dCtx.lineTo(x, y + bandH + Math.sin((x / size) * freq + phase) * amp);
    }
    dCtx.closePath();
    dCtx.fill();

    const bVal = 70 + Math.floor(rand() * 135);
    bCtx.fillStyle = `rgb(${bVal},${bVal},${bVal})`;
    bCtx.fillRect(0, y, size, bandH);

    bCtx.fillStyle = '#2a2a2a';
    bCtx.fillRect(0, y, size, 2);
    dCtx.fillStyle = cfg.seamColor;
    dCtx.globalAlpha = 1.0;
    dCtx.fillRect(0, y, size, 2);

    const rBase = scenario === 'arctic_ridge' ? 145 : 195;
    const rVal = rBase + Math.floor(rand() * 50);
    rCtx.fillStyle = `rgb(${rVal},${rVal},${rVal})`;
    rCtx.fillRect(0, y, size, bandH);

    y += bandH;
  }

  dCtx.globalAlpha = 1.0;
  for (let i = 0; i < 1800; i++) {
    const px = rand() * size;
    const py = rand() * size;
    const w = 4 + rand() * 28;
    const h = 1 + rand() * 2.5;
    const bright = rand() > 0.5;
    dCtx.fillStyle = bright ? cfg.speckLight : cfg.speckDark;
    dCtx.fillRect(px, py, w, h);

    bCtx.fillStyle = bright ? 'rgba(220,220,220,0.22)' : 'rgba(40,40,40,0.25)';
    bCtx.fillRect(px, py, w, h);
  }

  // Fracture cracks (glowing magma fissures in volcanic caldera)
  const crackCount = cfg.moltenVeins ? 54 : 42;
  for (let i = 0; i < crackCount; i++) {
    let cx = rand() * size;
    let cy = rand() * size;
    const steps = 6 + Math.floor(rand() * 10);
    dCtx.strokeStyle = cfg.crackColor;
    dCtx.lineWidth = cfg.moltenVeins ? 2.2 : 1.2;
    bCtx.strokeStyle = 'rgba(20, 20, 20, 0.55)';
    bCtx.lineWidth = 1.6;
    dCtx.beginPath();
    bCtx.beginPath();
    dCtx.moveTo(cx, cy);
    bCtx.moveTo(cx, cy);
    for (let s = 0; s < steps; s++) {
      cx += (rand() - 0.5) * 9;
      cy += 4 + rand() * 9;
      dCtx.lineTo(cx, cy);
      bCtx.lineTo(cx, cy);
    }
    dCtx.stroke();
    bCtx.stroke();
  }

  const map = finalizeTexture(diffCanvas, true, 1, 1);
  const bumpMap = finalizeTexture(bumpCanvas, false, 1, 1);
  const roughnessMap = finalizeTexture(roughCanvas, false, 1, 1);

  const set: PBRTextureSet = {
    map,
    bumpMap,
    roughnessMap,
    dispose: () => {
      map.dispose();
      bumpMap.dispose();
      roughnessMap.dispose();
      cliffCache.delete(scenario);
    },
  };
  cliffCache.set(scenario, set);
  return set;
}

export function getSandstoneTextureSet(): PBRTextureSet {
  return getCliffTextureSet('canyon_dusk');
}

/**
 * Generates a biome-matched weathered highway asphalt PBR texture set.
 */
export function getRoadTextureSet(scenario: ScenarioId): PBRTextureSet {
  const existing = roadCache.get(scenario);
  if (existing) return existing;

  const size = 512;
  const rand = seededRand(8821 + scenario.length * 97);

  const [diffCanvas, dCtx] = makeCanvas(size);
  const [bumpCanvas, bCtx] = makeCanvas(size);
  const [roughCanvas, rCtx] = makeCanvas(size);

  const baseHex =
    scenario === 'arctic_ridge'
      ? '#38404a'
      : scenario === 'night_corridor'
        ? '#4c586e'
        : scenario === 'volcanic_caldera'
          ? '#585c63'
          : '#434850';

  dCtx.fillStyle = baseHex;
  dCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle =
    scenario === 'arctic_ridge'
      ? '#9e9e9e'
      : scenario === 'night_corridor'
        ? '#a4a4a4'
        : '#c8c8c8';
  rCtx.fillRect(0, 0, size, size);

  // Weathered darker asphalt repair patches
  for (let i = 0; i < 6; i++) {
    const px = size * 0.14 + rand() * size * 0.58;
    const py = rand() * size;
    const pw = 34 + rand() * 72;
    const ph = 42 + rand() * 95;
    dCtx.fillStyle = 'rgba(20, 24, 30, 0.34)';
    dCtx.fillRect(px, py, pw, ph);
    dCtx.strokeStyle = 'rgba(14, 16, 20, 0.55)';
    dCtx.lineWidth = 2;
    dCtx.strokeRect(px, py, pw, ph);
  }

  // Biome-specific shoulder drift (ochre dust, alpine snow, silver-slate, or warm volcanic ash)
  const shoulderRGBA =
    scenario === 'arctic_ridge'
      ? ['rgba(225, 240, 252, 0.78)', 'rgba(225, 240, 252, 0.0)']
      : scenario === 'night_corridor'
        ? ['rgba(120, 145, 185, 0.55)', 'rgba(120, 145, 185, 0.0)']
        : scenario === 'volcanic_caldera'
          ? ['rgba(155, 132, 118, 0.62)', 'rgba(155, 132, 118, 0.0)']
          : ['rgba(176, 120, 80, 0.62)', 'rgba(176, 120, 80, 0.0)'];

  const leftDust = dCtx.createLinearGradient(0, 0, size * 0.2, 0);
  leftDust.addColorStop(0, shoulderRGBA[0]);
  leftDust.addColorStop(1, shoulderRGBA[1]);
  dCtx.fillStyle = leftDust;
  dCtx.fillRect(0, 0, size * 0.22, size);

  const rightDust = dCtx.createLinearGradient(size, 0, size * 0.8, 0);
  rightDust.addColorStop(0, shoulderRGBA[0]);
  rightDust.addColorStop(1, shoulderRGBA[1]);
  dCtx.fillStyle = rightDust;
  dCtx.fillRect(size * 0.78, 0, size * 0.22, size);

  // Dual longitudinal tire wear tracks
  const trackXs = [size * 0.23, size * 0.37, size * 0.63, size * 0.77];
  for (const tx of trackXs) {
    const grad = dCtx.createLinearGradient(tx - 26, 0, tx + 26, 0);
    grad.addColorStop(0, 'rgba(16, 18, 24, 0)');
    grad.addColorStop(0.5, 'rgba(16, 18, 24, 0.42)');
    grad.addColorStop(1, 'rgba(16, 18, 24, 0)');
    dCtx.fillStyle = grad;
    dCtx.fillRect(tx - 26, 0, 52, size);
  }

  // Crisp solid white shoulder lines (extra bright & reflective in night_corridor and volcanic_caldera)
  const highContrastLines = scenario === 'night_corridor' || scenario === 'volcanic_caldera';
  dCtx.fillStyle = highContrastLines
    ? 'rgba(250, 252, 255, 0.98)'
    : 'rgba(238, 236, 228, 0.88)';
  const lineW = highContrastLines ? 11 : 8;
  dCtx.fillRect(size * 0.072, 0, lineW, size);
  dCtx.fillRect(size * 0.928 - lineW, 0, lineW, size);

  // Aggregate stone speckle
  for (let i = 0; i < 6500; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const s = 1 + rand() * 2.1;
    const v = 50 + Math.floor(rand() * 78);
    dCtx.fillStyle = `rgba(${v},${v + 2},${v + 5},0.32)`;
    dCtx.fillRect(x, y, s, s);

    const bv = 88 + Math.floor(rand() * 112);
    bCtx.fillStyle = `rgba(${bv},${bv},${bv},0.42)`;
    bCtx.fillRect(x, y, s, s);
  }

  // Tar-sealed cracks
  for (let i = 0; i < 16; i++) {
    let cx = size * 0.12 + rand() * size * 0.76;
    let cy = rand() * size;
    const segs = 5 + Math.floor(rand() * 9);
    dCtx.strokeStyle = 'rgba(16, 18, 22, 0.72)';
    dCtx.lineWidth = 1.6;
    bCtx.strokeStyle = 'rgba(28, 28, 28, 0.75)';
    bCtx.lineWidth = 2.0;

    dCtx.beginPath();
    bCtx.beginPath();
    dCtx.moveTo(cx, cy);
    bCtx.moveTo(cx, cy);
    for (let s = 0; s < segs; s++) {
      cx += (rand() - 0.5) * 28;
      cy += (rand() - 0.35) * 32;
      dCtx.lineTo(cx, cy);
      bCtx.lineTo(cx, cy);
    }
    dCtx.stroke();
    bCtx.stroke();
  }

  const map = finalizeTexture(diffCanvas, true, 1, 1);
  const bumpMap = finalizeTexture(bumpCanvas, false, 1, 1);
  const roughnessMap = finalizeTexture(roughCanvas, false, 1, 1);

  const set: PBRTextureSet = {
    map,
    bumpMap,
    roughnessMap,
    dispose: () => {
      map.dispose();
      bumpMap.dispose();
      roughnessMap.dispose();
      roadCache.delete(scenario);
    },
  };
  roadCache.set(scenario, set);
  return set;
}

export function getAsphaltTextureSet(): PBRTextureSet {
  return getRoadTextureSet('canyon_dusk');
}

export function getMilitaryArmorTextureSet(): PBRTextureSet {
  if (cachedArmor) return cachedArmor;

  const size = 512;
  const rand = seededRand(1337);

  const [diffCanvas, dCtx] = makeCanvas(size);
  const [bumpCanvas, bCtx] = makeCanvas(size);
  const [roughCanvas, rCtx] = makeCanvas(size);

  dCtx.fillStyle = '#c8cdd2';
  dCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#848484';
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#9e9e9e';
  rCtx.fillRect(0, 0, size, size);

  for (let i = 0; i < 1600; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 18 + rand() * 55;
    const bright = rand() > 0.5;
    dCtx.fillStyle = bright ? 'rgba(255,255,255,0.06)' : 'rgba(20,25,30,0.07)';
    dCtx.fillRect(x, y, w, 1.5);
    rCtx.fillStyle = bright ? 'rgba(130,130,130,0.12)' : 'rgba(190,190,190,0.12)';
    rCtx.fillRect(x, y, w, 2);
  }

  const panelSize = size / 4;
  for (let gx = 0; gx < 4; gx++) {
    for (let gy = 0; gy < 4; gy++) {
      const px = gx * panelSize;
      const py = gy * panelSize;

      const shade = Math.floor((rand() - 0.5) * 18);
      dCtx.fillStyle = shade > 0 ? `rgba(255,255,255,${shade / 255})` : `rgba(0,0,0,${-shade / 255})`;
      dCtx.fillRect(px + 2, py + 2, panelSize - 4, panelSize - 4);

      dCtx.strokeStyle = 'rgba(28, 34, 40, 0.58)';
      dCtx.lineWidth = 2.5;
      dCtx.strokeRect(px + 1, py + 1, panelSize - 2, panelSize - 2);

      bCtx.strokeStyle = '#202020';
      bCtx.lineWidth = 3;
      bCtx.strokeRect(px + 1, py + 1, panelSize - 2, panelSize - 2);

      dCtx.strokeStyle = 'rgba(240, 246, 252, 0.28)';
      dCtx.lineWidth = 1.2;
      dCtx.strokeRect(px + 4, py + 4, panelSize - 8, panelSize - 8);

      rCtx.strokeStyle = '#505050';
      rCtx.lineWidth = 2;
      rCtx.strokeRect(px + 4, py + 4, panelSize - 8, panelSize - 8);

      const rivetOffsets = [
        [10, 10],
        [panelSize - 10, 10],
        [10, panelSize - 10],
        [panelSize - 10, panelSize - 10],
        [panelSize * 0.5, 10],
        [panelSize * 0.5, panelSize - 10],
      ];
      for (const [rx, ry] of rivetOffsets) {
        dCtx.fillStyle = 'rgba(40, 46, 52, 0.55)';
        dCtx.beginPath();
        dCtx.arc(px + rx, py + ry, 2.6, 0, Math.PI * 2);
        dCtx.fill();

        dCtx.fillStyle = 'rgba(235, 240, 245, 0.45)';
        dCtx.beginPath();
        dCtx.arc(px + rx - 0.6, py + ry - 0.6, 1.4, 0, Math.PI * 2);
        dCtx.fill();

        bCtx.fillStyle = '#e5e5e5';
        bCtx.beginPath();
        bCtx.arc(px + rx, py + ry, 2.4, 0, Math.PI * 2);
        bCtx.fill();
      }
    }
  }

  for (let i = 0; i < 120; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 8 + rand() * 24;
    const g = dCtx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(165, 118, 78, 0.12)');
    g.addColorStop(1, 'rgba(165, 118, 78, 0)');
    dCtx.fillStyle = g;
    dCtx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  const map = finalizeTexture(diffCanvas, true, 1, 1);
  const bumpMap = finalizeTexture(bumpCanvas, false, 1, 1);
  const roughnessMap = finalizeTexture(roughCanvas, false, 1, 1);

  cachedArmor = {
    map,
    bumpMap,
    roughnessMap,
    dispose: () => {
      map.dispose();
      bumpMap.dispose();
      roughnessMap.dispose();
      cachedArmor = null;
    },
  };
  return cachedArmor;
}

export function getHeadlightBeamTexture(): THREE.CanvasTexture {
  if (cachedHeadlightBeam) return cachedHeadlightBeam;

  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    const tAxial = y / (size - 1);
    const axialFalloff = Math.pow(1 - tAxial, 1.85) * Math.min(1, tAxial * 12);
    const halfWidth = 0.14 + tAxial * 0.34;

    for (let x = 0; x < size; x++) {
      const u = x / (size - 1) - 0.5;
      const radial = Math.max(0, 1 - Math.abs(u) / halfWidth);
      const radialSmooth = radial * radial * (3 - 2 * radial);
      const alpha = Math.max(0, Math.min(1, axialFalloff * radialSmooth));

      const idx = (y * size + x) * 4;
      data[idx] = 255;
      data[idx + 1] = 236;
      data[idx + 2] = 192;
      data[idx + 3] = Math.round(alpha * 255);
    }
  }

  ctx.putImageData(img, 0, 0);
  cachedHeadlightBeam = finalizeTexture(canvas, true, 1, 1, true);
  return cachedHeadlightBeam;
}

export function getHeadlightPoolTexture(): THREE.CanvasTexture {
  if (cachedHeadlightPool) return cachedHeadlightPool;

  const size = 256;
  const [canvas, ctx] = makeCanvas(size);

  const grad = ctx.createRadialGradient(
    size * 0.5,
    size * 0.35,
    size * 0.04,
    size * 0.5,
    size * 0.5,
    size * 0.48
  );
  grad.addColorStop(0, 'rgba(255, 238, 194, 0.85)');
  grad.addColorStop(0.45, 'rgba(255, 224, 162, 0.36)');
  grad.addColorStop(1, 'rgba(255, 210, 130, 0.0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  cachedHeadlightPool = finalizeTexture(canvas, true, 1, 1, true);
  return cachedHeadlightPool;
}

export function getContactShadowTexture(): THREE.CanvasTexture {
  if (cachedContactShadow) return cachedContactShadow;

  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    const ny = (y / (size - 1)) * 2 - 1;
    for (let x = 0; x < size; x++) {
      const nx = (x / (size - 1)) * 2 - 1;
      const d = Math.pow(Math.abs(nx), 2.8) + Math.pow(Math.abs(ny), 2.8);
      const a = Math.max(0, 1 - Math.pow(d, 0.55));
      const smooth = a * a * (3 - 2 * a);

      const idx = (y * size + x) * 4;
      data[idx] = 8;
      data[idx + 1] = 10;
      data[idx + 2] = 14;
      data[idx + 3] = Math.round(smooth * 195);
    }
  }

  ctx.putImageData(img, 0, 0);
  cachedContactShadow = finalizeTexture(canvas, false, 1, 1, true);
  return cachedContactShadow;
}

export function getDustMoteTexture(): THREE.CanvasTexture {
  if (cachedDustMote) return cachedDustMote;

  const size = 64;
  const [canvas, ctx] = makeCanvas(size);
  const grad = ctx.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
  grad.addColorStop(0.45, 'rgba(255, 255, 255, 0.42)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  cachedDustMote = finalizeTexture(canvas, true, 1, 1, true);
  return cachedDustMote;
}
