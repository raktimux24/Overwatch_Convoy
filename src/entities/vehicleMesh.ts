import * as THREE from 'three';
import type { HitZone } from '../types';

export interface HitboxUserData {
  entityId: string;
  hitZone: HitZone;
}

interface WeakMatRecord {
  mat: THREE.MeshStandardMaterial;
  baseEmissive: number;
  baseIntensity: number;
  thermalColor: number;
  thermalIntensity: number;
}

export interface VehicleMeshHandle {
  group: THREE.Group;
  hitboxes: THREE.Mesh[];
  wheels: THREE.Object3D[];
  gunnerGroup?: THREE.Group;
  muzzlePoint?: THREE.Object3D;
  laserBeam?: THREE.Mesh;
  flagPivot?: THREE.Object3D;
  setThermalHighlight(active: boolean): void;
  setGunnerNeutralized(neutralized: boolean): void;
  setTireBlown(wheelIndex: number): void;
  setBurningTint(burning: boolean): void;
  setHoodPopped(popped: boolean): void;
  setHitFlash(intensity: number): void;
  resetForPool(newEntityId: string): void;
  dispose(): void;
}

function finalizeHandle(handle: Omit<VehicleMeshHandle, 'resetForPool'>): VehicleMeshHandle {
  const full = handle as VehicleMeshHandle;
  full.resetForPool = (newEntityId: string) => {
    for (let i = 0; i < full.hitboxes.length; i++) {
      const hb = full.hitboxes[i];
      (hb.userData as HitboxUserData).entityId = newEntityId;
      hb.visible = true;
    }
    for (let i = 0; i < full.wheels.length; i++) {
      full.wheels[i].visible = true;
      full.wheels[i].scale.set(1, 1, 1);
      full.wheels[i].rotation.set(0, 0, 0);
    }
    full.setGunnerNeutralized(false);
    full.setBurningTint(false);
    full.setHoodPopped(false);
    full.setHitFlash(0);
    full.group.rotation.set(0, 0, 0);
    full.group.scale.set(1, 1, 1);
    if (full.laserBeam) {
      full.laserBeam.visible = false;
    }
  };
  return full;
}

// Shared invisible raycastable material for generous weak-point hit-collider shells
const INVISIBLE_HITBOX_MAT = new THREE.MeshBasicMaterial({
  transparent: true,
  opacity: 0,
  depthWrite: false,
  colorWrite: false,
});

// Shared cached procedural hazard stripe canvas texture for roadblocks
let cachedHazardTex: THREE.CanvasTexture | null = null;
function getHazardStripeTexture(): THREE.CanvasTexture | null {
  if (cachedHazardTex) return cachedHazardTex;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#e09b14';
  ctx.fillRect(0, 0, 256, 64);
  ctx.fillStyle = '#191716';
  for (let x = -64; x < 320; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, 64);
    ctx.lineTo(x + 20, 64);
    ctx.lineTo(x + 48, 0);
    ctx.lineTo(x + 28, 0);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2.5, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedHazardTex = tex;
  return tex;
}

// Soft elliptical contact shadow texture under vehicles
let cachedShadowTex: THREE.CanvasTexture | null = null;
function getContactShadowTexture(): THREE.CanvasTexture | null {
  if (cachedShadowTex) return cachedShadowTex;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(64, 128, 16, 64, 128, 62);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.78)');
  grad.addColorStop(0.65, 'rgba(0, 0, 0, 0.42)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.save();
  ctx.scale(1, 2);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  ctx.restore();
  const tex = new THREE.CanvasTexture(canvas);
  cachedShadowTex = tex;
  return tex;
}

// Smooth soft-faded volumetric headlight beam texture (zero hard cone edges)
let cachedBeamTex: THREE.CanvasTexture | null = null;
function getSoftBeamTexture(): THREE.CanvasTexture | null {
  if (cachedBeamTex) return cachedBeamTex;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Vertical axial fade (bright at y=256 near headlight, 0 at y=0 far away)
  const vGrad = ctx.createLinearGradient(0, 256, 0, 0);
  vGrad.addColorStop(0, 'rgba(255, 224, 160, 0.85)');
  vGrad.addColorStop(0.28, 'rgba(255, 200, 125, 0.42)');
  vGrad.addColorStop(0.7, 'rgba(255, 180, 95, 0.12)');
  vGrad.addColorStop(1, 'rgba(255, 170, 80, 0)');
  ctx.fillStyle = vGrad;
  ctx.fillRect(0, 0, 128, 256);

  // Horizontal edge fade using destination-in mask
  ctx.globalCompositeOperation = 'destination-in';
  const hGrad = ctx.createRadialGradient(64, 240, 8, 64, 165, 130);
  hGrad.addColorStop(0, 'rgba(255,255,255,1)');
  hGrad.addColorStop(0.5, 'rgba(255,255,255,0.65)');
  hGrad.addColorStop(0.85, 'rgba(255,255,255,0.12)');
  hGrad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = hGrad;
  ctx.fillRect(0, 0, 128, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedBeamTex = tex;
  return tex;
}

// Procedural hostile crimson-red faction flag texture with black/white chevron emblem
let cachedHostileFlagTex: THREE.CanvasTexture | null = null;
function getHostileFlagTexture(): THREE.CanvasTexture | null {
  if (cachedHostileFlagTex) return cachedHostileFlagTex;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Bright crimson-red base
  ctx.fillStyle = '#e81828';
  ctx.fillRect(0, 0, 256, 128);

  // Dark tactical hoist band & diagonal black stripe
  ctx.fillStyle = '#141214';
  ctx.fillRect(0, 0, 36, 128);
  ctx.fillRect(0, 0, 256, 14);
  ctx.fillRect(0, 114, 256, 14);

  // Bold white hostile double-chevron / emblem readable from 100-400m
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 14;
  ctx.lineCap = 'square';
  ctx.beginPath();
  ctx.moveTo(76, 30);
  ctx.lineTo(132, 64);
  ctx.lineTo(76, 98);
  ctx.moveTo(126, 30);
  ctx.lineTo(182, 64);
  ctx.lineTo(126, 98);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedHostileFlagTex = tex;
  return tex;
}

/**
 * Mounts a tall dark-steel flagpole (~2.5m) with an unmistakable fluttering
 * hostile crimson-red faction pennant & chevron stripe band.
 * Returns the flag pivot so `enemies.ts` can wave it smoothly each frame.
 */
function addHostileFlag(
  group: THREE.Group,
  x: number,
  y: number,
  z: number,
  scale = 1.0
): THREE.Group {
  const poleHeight = 2.55 * scale;
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0x222428,
    roughness: 0.4,
    metalness: 0.85,
  });

  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.05 * scale, 0.068 * scale, poleHeight, 8),
    poleMat
  );
  pole.position.set(x, y + poleHeight * 0.5, z);
  group.add(pole);

  // Bright crimson finial ball atop flagpole
  const finial = new THREE.Mesh(
    new THREE.SphereGeometry(0.11 * scale, 8, 8),
    new THREE.MeshBasicMaterial({ color: 0xff2a3c, toneMapped: false })
  );
  finial.position.set(x, y + poleHeight + 0.06 * scale, z);
  group.add(finial);

  const flagPivot = new THREE.Group();
  flagPivot.position.set(x, y + poleHeight - 0.52 * scale, z);

  const tex = getHostileFlagTexture();
  const flagMat = new THREE.MeshStandardMaterial({
    color: 0xff2233,
    map: tex ?? undefined,
    emissive: 0xcc1122,
    emissiveIntensity: 0.78,
    roughness: 0.55,
    metalness: 0.1,
    side: THREE.DoubleSide,
  });

  // Two-segment fluttering pennant streaming backward (-Z) behind the mast
  const seg1Len = 1.25 * scale;
  const flagHeight = 0.96 * scale;
  const panel1 = new THREE.Mesh(new THREE.PlaneGeometry(seg1Len, flagHeight), flagMat);
  panel1.rotation.y = Math.PI / 2;
  panel1.position.set(0, 0, -seg1Len * 0.5);
  flagPivot.add(panel1);

  const seg2Len = 0.95 * scale;
  const panel2 = new THREE.Mesh(new THREE.PlaneGeometry(seg2Len, flagHeight * 0.88), flagMat);
  panel2.rotation.y = Math.PI / 2 + 0.22;
  panel2.position.set(-0.08 * scale, 0, -seg1Len - seg2Len * 0.45);
  flagPivot.add(panel2);

  group.add(flagPivot);
  return flagPivot;
}

function addContactShadow(group: THREE.Group, width: number, length: number): void {
  const tex = getContactShadowTexture();
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    map: tex ?? undefined,
    transparent: true,
    opacity: tex ? 0.82 : 0.4,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  if (!tex) mat.color.setHex(0x000000);
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(width, length), mat);
  plane.rotation.x = -Math.PI / 2;
  plane.position.y = 0.05;
  group.add(plane);
}

function addSoftHeadlightBeams(
  group: THREE.Group,
  xPositions: number[],
  yPos: number,
  zStart: number,
  beamLength: number,
  beamWidth: number,
  tintHex = 0xffe0a0
): void {
  const tex = getSoftBeamTexture();
  const mat = new THREE.MeshBasicMaterial({
    color: tintHex,
    map: tex ?? undefined,
    transparent: true,
    opacity: 0.22,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });

  for (const sx of xPositions) {
    // Ground-skimming volumetric light pool plane
    const pool = new THREE.Mesh(new THREE.PlaneGeometry(beamWidth, beamLength), mat);
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(sx, 0.14, zStart + beamLength * 0.5);
    group.add(pool);

    // Subtle angled vertical light sheet for 3D beam volume
    const sheet = new THREE.Mesh(new THREE.PlaneGeometry(beamWidth * 0.72, beamLength * 0.85), mat);
    sheet.rotation.x = -Math.PI / 2 + 0.12;
    sheet.position.set(sx, yPos * 0.58, zStart + beamLength * 0.42);
    group.add(sheet);
  }
}

function tagHitbox(mesh: THREE.Mesh, entityId: string, hitZone: HitZone): THREE.Mesh {
  mesh.userData = { entityId, hitZone } satisfies HitboxUserData;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function addInvisibleCollider(
  parent: THREE.Object3D,
  geo: THREE.BufferGeometry,
  pos: [number, number, number],
  entityId: string,
  hitZone: HitZone,
  hitboxes: THREE.Mesh[]
): THREE.Mesh {
  const shell = new THREE.Mesh(geo, INVISIBLE_HITBOX_MAT);
  shell.position.set(pos[0], pos[1], pos[2]);
  shell.userData = { entityId, hitZone } satisfies HitboxUserData;
  shell.castShadow = false;
  shell.receiveShadow = false;
  parent.add(shell);
  hitboxes.push(shell);
  return shell;
}

function createThermalController(records: WeakMatRecord[]): (active: boolean) => void {
  return (active: boolean) => {
    for (const rec of records) {
      if (active) {
        rec.mat.emissive.setHex(rec.thermalColor);
        rec.mat.emissiveIntensity = rec.thermalIntensity;
      } else {
        rec.mat.emissive.setHex(rec.baseEmissive);
        rec.mat.emissiveIntensity = rec.baseIntensity;
      }
    }
  };
}

function disposeGroup(group: THREE.Group): void {
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      if (obj.material === INVISIBLE_HITBOX_MAT) return;
      if (Array.isArray(obj.material)) {
        obj.material.forEach((m) => {
          if (m !== INVISIBLE_HITBOX_MAT) m.dispose();
        });
      } else {
        obj.material.dispose();
      }
    }
  });
}

function buildDetailedWheel(
  entityId: string,
  radius: number,
  width: number,
  weakRecords: WeakMatRecord[],
  hitboxes: THREE.Mesh[]
): THREE.Mesh {
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x1b1b1e,
    roughness: 0.88,
    metalness: 0.12,
  });
  weakRecords.push({
    mat: tireMat,
    baseEmissive: 0x000000,
    baseIntensity: 0,
    thermalColor: 0xff9d00,
    thermalIntensity: 2.2,
  });

  const geo = new THREE.CylinderGeometry(radius, radius, width, 16);
  geo.rotateZ(Math.PI / 2);
  const wheel = tagHitbox(new THREE.Mesh(geo, tireMat), entityId, 'tire');

  // Generous invisible tire collider shell (+0.26m padding for crisp 200m sniping)
  const padGeo = new THREE.CylinderGeometry(radius + 0.26, radius + 0.26, width + 0.24, 10);
  padGeo.rotateZ(Math.PI / 2);
  addInvisibleCollider(wheel, padGeo, [0, 0, 0], entityId, 'tire', hitboxes);

  // Metallic alloy rim
  const rimMat = new THREE.MeshStandardMaterial({
    color: 0x7b7268,
    roughness: 0.35,
    metalness: 0.82,
  });
  const rimGeo = new THREE.CylinderGeometry(radius * 0.54, radius * 0.54, width + 0.04, 12);
  rimGeo.rotateZ(Math.PI / 2);
  wheel.add(new THREE.Mesh(rimGeo, rimMat));

  // Center lug hub
  const hubGeo = new THREE.CylinderGeometry(radius * 0.22, radius * 0.22, width + 0.09, 8);
  hubGeo.rotateZ(Math.PI / 2);
  wheel.add(
    new THREE.Mesh(
      hubGeo,
      new THREE.MeshStandardMaterial({ color: 0x2f2d2b, roughness: 0.4, metalness: 0.85 })
    )
  );

  // Crossed metallic spokes
  const spokeMat = new THREE.MeshStandardMaterial({
    color: 0x9b9288,
    roughness: 0.3,
    metalness: 0.85,
  });
  for (let i = 0; i < 2; i++) {
    const spoke = new THREE.Mesh(
      new THREE.BoxGeometry(width + 0.06, radius * 0.92, radius * 0.14),
      spokeMat
    );
    spoke.rotation.x = (i * Math.PI) / 2;
    wheel.add(spoke);
  }

  hitboxes.push(wheel);
  return wheel;
}

/**
 * High-detail Dune Technical with grounded contact shadow, soft volumetric headlight beams,
 * recessed wheel wells, side mirrors, grille slats, poppable hood, and generous weak-point colliders.
 */
export function createDuneTechnicalMesh(entityId: string): VehicleMeshHandle {
  const group = new THREE.Group();
  const hitboxes: THREE.Mesh[] = [];
  const wheels: THREE.Object3D[] = [];
  const weakRecords: WeakMatRecord[] = [];

  addContactShadow(group, 3.4, 6.4);

  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x8a6443,
    roughness: 0.62,
    metalness: 0.32,
  });
  const armorPlateMat = new THREE.MeshStandardMaterial({
    color: 0x5c4738,
    roughness: 0.5,
    metalness: 0.55,
  });
  const darkMetalMat = new THREE.MeshStandardMaterial({
    color: 0x262524,
    roughness: 0.42,
    metalness: 0.78,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x162430,
    roughness: 0.12,
    metalness: 0.92,
  });
  const engineMat = new THREE.MeshStandardMaterial({
    color: 0x694731,
    roughness: 0.52,
    metalness: 0.52,
    emissive: 0x330c00,
    emissiveIntensity: 0.3,
  });
  weakRecords.push({
    mat: engineMat,
    baseEmissive: 0x330c00,
    baseIntensity: 0.3,
    thermalColor: 0xff6a00,
    thermalIntensity: 3.0,
  });

  // Lower chassis frame & pickup body
  const chassis = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(2.32, 0.85, 5.25), bodyMat),
    entityId,
    'chassis'
  );
  chassis.position.set(0, 1.06, 0);
  group.add(chassis);
  hitboxes.push(chassis);

  // Unmistakable hostile crimson-red war-stripes along doors & flanks
  const hostileStripeMat = new THREE.MeshStandardMaterial({
    color: 0xc92228,
    roughness: 0.42,
    metalness: 0.3,
    emissive: 0x4a0608,
    emissiveIntensity: 0.45,
  });

  // Armored side doors, crimson war-stripes, recessed wheel wells, fenders & side mirrors
  for (const sx of [-1.2, 1.2]) {
    const doorArmor = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.76, 1.75), armorPlateMat);
    doorArmor.position.set(sx, 1.4, 0.45);
    group.add(doorArmor);

    const sideWarStripe = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.24, 4.9), hostileStripeMat);
    sideWarStripe.position.set(sx * 1.04, 1.24, 0.05);
    group.add(sideWarStripe);

    const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.16, 0.14), darkMetalMat);
    mirror.position.set(sx * 1.12, 1.92, 1.25);
    group.add(mirror);

    for (const fz of [1.75, -1.55]) {
      const fender = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.22, 1.3), darkMetalMat);
      fender.position.set(sx * 1.04, 1.28, fz);
      group.add(fender);

      const well = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.62, 1.15), darkMetalMat);
      well.position.set(sx * 0.94, 0.92, fz);
      group.add(well);
    }
  }

  // Cab
  const cab = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(2.15, 1.05, 1.85), bodyMat),
    entityId,
    'chassis'
  );
  cab.position.set(0, 1.98, 0.45);
  group.add(cab);
  hitboxes.push(cab);

  // Reflective tinted windshield + side windows
  const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.68, 0.12), glassMat);
  windshield.position.set(0, 2.04, 1.38);
  windshield.rotation.x = -0.22;
  group.add(windshield);

  for (const sx of [-1.08, 1.08]) {
    const sideGlass = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.56, 1.35), glassMat);
    sideGlass.position.set(sx, 2.05, 0.48);
    group.add(sideGlass);
  }

  // Tubular Roll Cage behind cab + glowing hostile crimson roof IFF strobe
  for (const sx of [-0.95, 0.95]) {
    const upright = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1.25, 8), darkMetalMat);
    upright.position.set(sx, 2.15, -0.58);
    group.add(upright);

    const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 1.55, 8), darkMetalMat);
    strut.position.set(sx, 1.95, -1.25);
    strut.rotation.x = 0.68;
    group.add(strut);
  }
  const topBar = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.0, 8), darkMetalMat);
  topBar.rotation.z = Math.PI / 2;
  topBar.position.set(0, 2.72, -0.58);
  group.add(topBar);

  const roofStrobe = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18, 0.22, 0.26, 10),
    new THREE.MeshBasicMaterial({ color: 0xff2233, toneMapped: false })
  );
  roofStrobe.position.set(0, 2.88, -0.58);
  group.add(roofStrobe);

  // Louvered Engine Hood Block (distinct weak-point + generous invisible collider)
  const engine = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(2.14, 0.96, 1.78), engineMat),
    entityId,
    'engine'
  );
  engine.position.set(0, 1.34, 1.96);
  group.add(engine);
  hitboxes.push(engine);

  addInvisibleCollider(
    group,
    new THREE.BoxGeometry(2.7, 1.45, 2.35),
    [0, 1.4, 2.0],
    entityId,
    'engine',
    hitboxes
  );

  // Poppable hood panel pivot at windshield base with crimson war-stripes
  const hoodPivot = new THREE.Group();
  hoodPivot.position.set(0, 1.82, 1.15);
  const hoodLid = new THREE.Mesh(new THREE.BoxGeometry(2.06, 0.1, 1.68), armorPlateMat);
  hoodLid.position.set(0, 0.04, 0.84);
  hoodPivot.add(hoodLid);
  for (const hx of [-0.62, 0.62]) {
    const hoodStripe = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.12, 1.64), hostileStripeMat);
    hoodStripe.position.set(hx, 0.05, 0.84);
    hoodPivot.add(hoodStripe);
  }
  for (let l = 0; l < 3; l++) {
    const louver = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.06, 0.16), darkMetalMat);
    louver.position.set(0, 0.1, 0.45 + l * 0.34);
    hoodPivot.add(louver);
  }
  group.add(hoodPivot);

  // Front radiator grille slats + crimson-orange engine vent glow
  const ventGlowMat = new THREE.MeshBasicMaterial({ color: 0xff3b1f, toneMapped: false });
  const grilleGlow = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.36, 0.08), ventGlowMat);
  grilleGlow.position.set(0, 1.25, 2.86);
  group.add(grilleGlow);
  for (let g = 0; g < 4; g++) {
    const slat = new THREE.Mesh(new THREE.BoxGeometry(1.44, 0.045, 0.11), darkMetalMat);
    slat.position.set(0, 1.12 + g * 0.09, 2.88);
    group.add(slat);
  }

  // Reinforced bull-bar front bumper
  const bumper = new THREE.Mesh(new THREE.BoxGeometry(2.48, 0.38, 0.42), darkMetalMat);
  bumper.position.set(0, 0.96, 2.88);
  group.add(bumper);
  const bullBar = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.55, 0.12), darkMetalMat);
  bullBar.position.set(0, 1.32, 3.04);
  group.add(bullBar);

  // Hostile crimson-red headlights, taillights & soft red-tinted volumetric headlight beams
  const headlightMat = new THREE.MeshBasicMaterial({ color: 0xff3838, toneMapped: false });
  const taillightMat = new THREE.MeshBasicMaterial({ color: 0xff1a24, toneMapped: false });
  for (const sx of [-0.78, 0.78]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.24, 0.12), headlightMat);
    hl.position.set(sx, 1.32, 2.88);
    group.add(hl);

    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.22, 0.1), taillightMat);
    tl.position.set(sx, 1.25, -2.64);
    group.add(tl);
  }
  addSoftHeadlightBeams(group, [-0.78, 0.78], 1.25, 2.95, 11.0, 2.7, 0xff5242);

  // Rear bed sidewalls + sandbags & olive ammo crates
  for (const sx of [-1.06, 1.06]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.6, 2.25), bodyMat);
    wall.position.set(sx, 1.74, -1.46);
    group.add(wall);
  }
  const sandbagMat = new THREE.MeshStandardMaterial({ color: 0x9b8765, roughness: 0.92, metalness: 0.05 });
  const crateMat = new THREE.MeshStandardMaterial({ color: 0x454f34, roughness: 0.75, metalness: 0.2 });
  for (let s = 0; s < 3; s++) {
    const bag = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.26, 0.32), sandbagMat);
    bag.position.set(-0.55 + s * 0.55, 1.62, -2.35);
    group.add(bag);
  }
  const ammoCrate = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.45, 0.55), crateMat);
  ammoCrate.position.set(0.55, 1.72, -1.55);
  group.add(ammoCrate);

  // 4 Detailed Alloy-Rim Wheels
  const wheelCoords: [number, number, number][] = [
    [-1.24, 0.6, 1.75],
    [1.24, 0.6, 1.75],
    [-1.24, 0.6, -1.55],
    [1.24, 0.6, -1.55],
  ];
  for (const [wx, wy, wz] of wheelCoords) {
    const w = buildDetailedWheel(entityId, 0.6, 0.44, weakRecords, hitboxes);
    w.position.set(wx, wy, wz);
    group.add(w);
    wheels.push(w);
  }

  // Heavy MG Tripod + Articulated Gunner
  const gunnerGroup = new THREE.Group();
  gunnerGroup.position.set(0, 1.56, -1.25);

  const tripodPost = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.14, 1.38, 8), darkMetalMat);
  tripodPost.position.set(0, 0.68, 0.3);
  gunnerGroup.add(tripodPost);

  const mgReceiver = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.3, 1.0), darkMetalMat);
  mgReceiver.position.set(0, 1.38, 0.45);
  gunnerGroup.add(mgReceiver);

  const mgBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 1.15, 8), darkMetalMat);
  mgBarrel.rotation.x = Math.PI / 2;
  mgBarrel.position.set(0, 1.4, 1.35);
  gunnerGroup.add(mgBarrel);

  const mgAmmoBox = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.3, 0.36), crateMat);
  mgAmmoBox.position.set(-0.26, 1.32, 0.48);
  gunnerGroup.add(mgAmmoBox);

  // Brass ammunition belt feeding from box into MG receiver
  const brassMat = new THREE.MeshStandardMaterial({
    color: 0xd9a838,
    roughness: 0.28,
    metalness: 0.88,
  });
  const ammoBelt = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.08, 0.12), brassMat);
  ammoBelt.position.set(-0.14, 1.38, 0.48);
  ammoBelt.rotation.z = 0.25;
  gunnerGroup.add(ammoBelt);

  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0, 1.4, 1.95);
  gunnerGroup.add(muzzlePoint);

  const gunnerMat = new THREE.MeshStandardMaterial({
    color: 0xb83622,
    roughness: 0.68,
    metalness: 0.22,
    emissive: 0x3a0a06,
    emissiveIntensity: 0.35,
  });
  weakRecords.push({
    mat: gunnerMat,
    baseEmissive: 0x3a0a06,
    baseIntensity: 0.35,
    thermalColor: 0xffaa00,
    thermalIntensity: 3.2,
  });

  const gunnerBodyGroup = new THREE.Group();
  gunnerGroup.add(gunnerBodyGroup);

  // Articulated legs braced in pickup bed
  for (const sx of [-0.18, 0.18]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.1, 0.72, 8), darkMetalMat);
    leg.position.set(sx, 0.38, -0.26);
    gunnerBodyGroup.add(leg);
  }

  const gunnerTorso = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.82, 0.48), gunnerMat),
    entityId,
    'gunner'
  );
  gunnerTorso.position.set(0, 1.08, -0.25);
  gunnerBodyGroup.add(gunnerTorso);
  hitboxes.push(gunnerTorso);

  const gunnerPad = addInvisibleCollider(
    gunnerGroup,
    new THREE.BoxGeometry(1.45, 1.75, 1.35),
    [0, 1.28, -0.2],
    entityId,
    'gunner',
    hitboxes
  );

  // Articulated shoulders + upper/lower arms gripping MG spade handles
  for (const sx of [-0.36, 0.36]) {
    const shoulder = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 8), gunnerMat);
    shoulder.position.set(sx, 1.4, -0.2);
    gunnerBodyGroup.add(shoulder);

    const upperArm = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.08, 0.45, 8), gunnerMat);
    upperArm.rotation.x = Math.PI / 2 - 0.15;
    upperArm.position.set(sx * 0.92, 1.36, 0.04);
    gunnerBodyGroup.add(upperArm);

    const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.07, 0.36, 8), darkMetalMat);
    forearm.rotation.x = Math.PI / 2;
    forearm.position.set(sx * 0.65, 1.36, 0.32);
    gunnerBodyGroup.add(forearm);
  }

  // Sculpted helmet + glowing hostile crimson-amber visor goggles
  const gunnerHead = tagHitbox(
    new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 10), gunnerMat),
    entityId,
    'gunner'
  );
  gunnerHead.position.set(0, 1.72, -0.22);
  gunnerBodyGroup.add(gunnerHead);
  hitboxes.push(gunnerHead);

  const helmetBrim = new THREE.Mesh(
    new THREE.CylinderGeometry(0.3, 0.31, 0.16, 10),
    darkMetalMat
  );
  helmetBrim.position.set(0, 1.8, -0.22);
  gunnerBodyGroup.add(helmetBrim);

  const visor = new THREE.Mesh(
    new THREE.BoxGeometry(0.32, 0.12, 0.14),
    new THREE.MeshBasicMaterial({ color: 0xff3b24, toneMapped: false })
  );
  visor.position.set(0, 1.72, 0.04);
  gunnerBodyGroup.add(visor);

  group.add(gunnerGroup);

  // Tall fluttering hostile crimson flag on rear roll-cage corner
  const flagPivot = addHostileFlag(group, 0.92, 2.68, -0.62, 1.0);

  const setThermalHighlight = createThermalController(weakRecords);

  return finalizeHandle({
    group,
    hitboxes,
    wheels,
    gunnerGroup,
    muzzlePoint,
    flagPivot,
    setThermalHighlight,
    setGunnerNeutralized(neutralized: boolean) {
      gunnerBodyGroup.visible = !neutralized;
      gunnerPad.visible = !neutralized;
    },
    setTireBlown(wheelIndex: number) {
      const w = wheels[wheelIndex];
      if (w) {
        // Visibly detach/hide the blown tire!
        w.visible = false;
      }
    },
    setBurningTint(burning: boolean) {
      bodyMat.color.setHex(burning ? 0x3b2419 : 0x8a6443);
      engineMat.emissive.setHex(burning ? 0xff4500 : 0x330c00);
      engineMat.emissiveIntensity = burning ? 3.2 : 0.3;
    },
    setHoodPopped(popped: boolean) {
      hoodPivot.rotation.x = popped ? -0.68 : 0;
    },
    setHitFlash(intensity: number) {
      bodyMat.emissive.setHex(intensity > 0.01 ? 0xffb866 : 0x000000);
      bodyMat.emissiveIntensity = intensity * 1.4;
    },
    dispose() {
      disposeGroup(group);
    },
  });
}

/**
 * High-detail Armored Interceptor (Rammer) with contact shadow, soft volumetric beams,
 * sloped ERA plates, spiked ram plow, glowing driver visor, dual chrome exhaust stacks, and 6 alloy wheels.
 */
export function createInterceptorMesh(entityId: string): VehicleMeshHandle {
  const group = new THREE.Group();
  const hitboxes: THREE.Mesh[] = [];
  const wheels: THREE.Object3D[] = [];
  const weakRecords: WeakMatRecord[] = [];

  addContactShadow(group, 4.0, 7.6);

  const armorMat = new THREE.MeshStandardMaterial({
    color: 0x32353b,
    roughness: 0.42,
    metalness: 0.78,
  });
  const eraPlateMat = new THREE.MeshStandardMaterial({
    color: 0x454952,
    roughness: 0.38,
    metalness: 0.72,
  });
  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0x9fa6b0,
    roughness: 0.22,
    metalness: 0.92,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0xa62619,
    roughness: 0.5,
    metalness: 0.4,
  });
  const engineMat = new THREE.MeshStandardMaterial({
    color: 0x5c3c2e,
    roughness: 0.42,
    metalness: 0.68,
    emissive: 0xff3b14,
    emissiveIntensity: 0.9,
  });
  weakRecords.push({
    mat: engineMat,
    baseEmissive: 0xff3b14,
    baseIntensity: 0.9,
    thermalColor: 0xff6a00,
    thermalIntensity: 3.4,
  });

  // Heavily widened gunmetal-crimson juggernaut hull
  const chassis = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(3.15, 1.54, 6.5), armorMat),
    entityId,
    'chassis'
  );
  chassis.position.set(0, 1.48, -0.1);
  group.add(chassis);
  hitboxes.push(chassis);

  // Sloped reactive-armor ERA blocks + bold crimson hostile faction stripes along flanks
  for (const sx of [-1.68, 1.68]) {
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.28, 1.0, 5.9), eraPlateMat);
    skirt.position.set(sx, 1.46, -0.1);
    skirt.rotation.z = sx < 0 ? 0.2 : -0.2;
    group.add(skirt);

    // Individual angled reactive ERA armor tiles
    for (let z = -2.2; z <= 2.2; z += 1.1) {
      const eraBlock = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.56, 0.88), eraPlateMat);
      eraBlock.position.set(sx * 1.08, 1.56, z);
      eraBlock.rotation.z = sx < 0 ? 0.24 : -0.24;
      group.add(eraBlock);
    }

    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.28, 5.5), trimMat);
    stripe.position.set(sx * 1.12, 1.16, -0.1);
    group.add(stripe);

    const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.2, 0.16), armorMat);
    mirror.position.set(sx * 0.98, 2.38, 0.95);
    group.add(mirror);
  }

  const cab = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(2.62, 1.06, 2.95), armorMat),
    entityId,
    'chassis'
  );
  cab.position.set(0, 2.56, -0.4);
  group.add(cab);
  hitboxes.push(cab);

  // Hostile glowing red roof IFF strobe bar on juggernaut cab
  const roofStrobe = new THREE.Mesh(
    new THREE.BoxGeometry(1.4, 0.22, 0.26),
    new THREE.MeshBasicMaterial({ color: 0xff1e2c, toneMapped: false })
  );
  roofStrobe.position.set(0, 3.18, -0.25);
  group.add(roofStrobe);

  const engineBlock = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(2.26, 1.08, 1.95), engineMat),
    entityId,
    'engine'
  );
  engineBlock.position.set(0, 1.92, 1.95);
  group.add(engineBlock);
  hitboxes.push(engineBlock);

  const visor = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(2.02, 0.44, 0.36), engineMat),
    entityId,
    'engine'
  );
  visor.position.set(0, 2.58, 1.08);
  group.add(visor);
  hitboxes.push(visor);

  // Generous invisible engine/visor weak-point collider
  addInvisibleCollider(
    group,
    new THREE.BoxGeometry(2.85, 1.75, 2.65),
    [0, 2.15, 1.85],
    entityId,
    'engine',
    hitboxes
  );

  // Poppable armored engine hatch
  const hoodPivot = new THREE.Group();
  hoodPivot.position.set(0, 2.45, 1.15);
  const hoodPlate = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.14, 1.65), eraPlateMat);
  hoodPlate.position.set(0, 0.05, 0.82);
  hoodPivot.add(hoodPlate);
  group.add(hoodPivot);

  const visorSlit = new THREE.Mesh(
    new THREE.BoxGeometry(1.75, 0.18, 0.1),
    new THREE.MeshBasicMaterial({ color: 0xff4224, toneMapped: false })
  );
  visorSlit.position.set(0, 2.58, 1.28);
  group.add(visorSlit);

  for (const sx of [-1.22, 1.22]) {
    const stack = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 2.35, 10), chromeMat);
    stack.position.set(sx, 2.55, -1.75);
    group.add(stack);

    const tipGlow = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.12, 0.16, 10),
      new THREE.MeshBasicMaterial({ color: 0xff6a1a, toneMapped: false })
    );
    tipGlow.position.set(sx, 3.74, -1.75);
    group.add(tipGlow);
  }

  // Massive V-shaped spiked steel dozer/ram plow in front
  for (const sx of [-1, 1]) {
    const wing = tagHitbox(
      new THREE.Mesh(new THREE.BoxGeometry(2.05, 1.32, 0.55), eraPlateMat),
      entityId,
      'chassis'
    );
    wing.position.set(sx * 0.95, 1.08, 3.55);
    wing.rotation.y = sx * -0.42;
    wing.rotation.x = 0.24;
    group.add(wing);
    hitboxes.push(wing);
  }
  const prowSpine = new THREE.Mesh(new THREE.BoxGeometry(0.45, 1.38, 0.9), trimMat);
  prowSpine.position.set(0, 1.08, 3.92);
  prowSpine.rotation.x = 0.24;
  group.add(prowSpine);

  const spikeGeo = new THREE.ConeGeometry(0.18, 0.78, 6);
  spikeGeo.rotateX(Math.PI / 2);
  for (const sx of [-1.45, -0.95, -0.45, 0, 0.45, 0.95, 1.45]) {
    const zProw = 4.35 - Math.abs(sx) * 0.36;
    const spike = new THREE.Mesh(spikeGeo, chromeMat);
    spike.position.set(sx, 0.98, zProw);
    group.add(spike);
  }

  // Aggressive hostile crimson-red headlights & soft red beams
  const hlMat = new THREE.MeshBasicMaterial({ color: 0xff2626, toneMapped: false });
  for (const sx of [-1.05, 1.05]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.26, 0.12), hlMat);
    hl.position.set(sx, 1.68, 3.16);
    group.add(hl);
  }
  addSoftHeadlightBeams(group, [-1.05, 1.05], 1.55, 3.25, 12.5, 3.3, 0xff4030);

  const brakeBar = new THREE.Mesh(
    new THREE.BoxGeometry(2.2, 0.2, 0.1),
    new THREE.MeshBasicMaterial({ color: 0xff1e28, toneMapped: false })
  );
  brakeBar.position.set(0, 1.5, -3.32);
  group.add(brakeBar);

  const wheelCoords: [number, number, number][] = [
    [-1.52, 0.72, 2.05],
    [1.52, 0.72, 2.05],
    [-1.52, 0.72, -0.25],
    [1.52, 0.72, -0.25],
    [-1.52, 0.72, -2.15],
    [1.52, 0.72, -2.15],
  ];
  for (const [wx, wy, wz] of wheelCoords) {
    const w = buildDetailedWheel(entityId, 0.72, 0.54, weakRecords, hitboxes);
    w.position.set(wx, wy, wz);
    group.add(w);
    wheels.push(w);
  }

  // Tall fluttering hostile crimson flag on rear armor deck
  const flagPivot = addHostileFlag(group, 1.15, 2.22, -2.55, 1.15);

  const setThermalHighlight = createThermalController(weakRecords);

  return finalizeHandle({
    group,
    hitboxes,
    wheels,
    flagPivot,
    setThermalHighlight,
    setGunnerNeutralized() {},
    setTireBlown(wheelIndex: number) {
      const w = wheels[wheelIndex];
      if (w) {
        w.visible = false;
      }
    },
    setBurningTint(burning: boolean) {
      armorMat.color.setHex(burning ? 0x241814 : 0x32353b);
      engineMat.emissive.setHex(burning ? 0xff4500 : 0xff3b14);
      engineMat.emissiveIntensity = burning ? 3.5 : 0.9;
    },
    setHoodPopped(popped: boolean) {
      hoodPivot.rotation.x = popped ? -0.62 : 0;
    },
    setHitFlash(intensity: number) {
      armorMat.emissive.setHex(intensity > 0.01 ? 0xffb866 : 0x000000);
      armorMat.emissiveIntensity = intensity * 1.4;
    },
    dispose() {
      disposeGroup(group);
    },
  });
}

/**
 * High-detail Roadblock Rig with contact shadow, hazard stripes, twin bloom beacons,
 * and generous engine weak-point collider.
 */
export function createRoadblockRigMesh(entityId: string): VehicleMeshHandle {
  const group = new THREE.Group();
  const hitboxes: THREE.Mesh[] = [];
  const wheels: THREE.Object3D[] = [];
  const weakRecords: WeakMatRecord[] = [];

  addContactShadow(group, 11.2, 4.2);

  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x4e4238,
    roughness: 0.65,
    metalness: 0.48,
  });
  const darkMetalMat = new THREE.MeshStandardMaterial({
    color: 0x262423,
    roughness: 0.45,
    metalness: 0.75,
  });
  const hazardTex = getHazardStripeTexture();
  const hazardMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: hazardTex ?? undefined,
    roughness: 0.55,
    metalness: 0.25,
  });
  if (!hazardTex) {
    hazardMat.color.setHex(0xe09b14);
  }

  const engineMat = new THREE.MeshStandardMaterial({
    color: 0x733220,
    roughness: 0.5,
    metalness: 0.55,
    emissive: 0x441200,
    emissiveIntensity: 0.45,
  });
  weakRecords.push({
    mat: engineMat,
    baseEmissive: 0x441200,
    baseIntensity: 0.45,
    thermalColor: 0xff6a00,
    thermalIntensity: 3.4,
  });

  const trailer = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(9.6, 1.55, 2.85), bodyMat),
    entityId,
    'chassis'
  );
  trailer.position.set(-0.6, 1.55, 0);
  group.add(trailer);
  hitboxes.push(trailer);

  // Tall fold-out crimson & hazard-yellow steel blast shields spanning highway
  const cargo = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(6.2, 1.95, 2.45), hazardMat),
    entityId,
    'chassis'
  );
  cargo.position.set(-1.7, 3.25, 0);
  group.add(cargo);
  hitboxes.push(cargo);

  const crimsonShieldMat = new THREE.MeshStandardMaterial({
    color: 0xb82420,
    roughness: 0.48,
    metalness: 0.42,
    emissive: 0x3b0806,
    emissiveIntensity: 0.35,
  });
  for (const bz of [-1.32, 1.32]) {
    const shieldWing = new THREE.Mesh(new THREE.BoxGeometry(6.4, 1.65, 0.18), crimsonShieldMat);
    shieldWing.position.set(-1.7, 3.15, bz);
    shieldWing.rotation.x = bz < 0 ? 0.14 : -0.14;
    group.add(shieldWing);
  }

  for (const bx of [-4.4, -2.6, -0.8, 1.0]) {
    const rib = new THREE.Mesh(new THREE.BoxGeometry(0.24, 2.05, 2.6), darkMetalMat);
    rib.position.set(bx, 3.25, 0);
    group.add(rib);
  }

  // Flanking concrete Jersey barriers at ends of blockade rig
  const concreteMat = new THREE.MeshStandardMaterial({ color: 0x6c6e72, roughness: 0.88, metalness: 0.12 });
  for (const fx of [-6.0, 6.2]) {
    const barrier = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.25, 2.2), concreteMat);
    barrier.position.set(fx, 0.62, 0);
    group.add(barrier);
  }

  const cab = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(2.75, 2.45, 2.75), crimsonShieldMat),
    entityId,
    'chassis'
  );
  cab.position.set(2.85, 2.22, 0);
  group.add(cab);
  hitboxes.push(cab);

  const slatGlass = new THREE.Mesh(
    new THREE.BoxGeometry(0.15, 0.85, 2.2),
    new THREE.MeshStandardMaterial({ color: 0x182530, roughness: 0.2, metalness: 0.88 })
  );
  slatGlass.position.set(4.25, 2.75, 0);
  group.add(slatGlass);

  const engine = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(2.15, 1.72, 2.5), engineMat),
    entityId,
    'engine'
  );
  engine.position.set(4.65, 1.78, 0);
  group.add(engine);
  hitboxes.push(engine);

  addInvisibleCollider(
    group,
    new THREE.BoxGeometry(2.8, 2.2, 3.1),
    [4.65, 1.85, 0],
    entityId,
    'engine',
    hitboxes
  );

  // Twin bright amber & crimson hazard roof beacons
  const amberBeaconMat = new THREE.MeshBasicMaterial({ color: 0xffb822, toneMapped: false });
  const redBeaconMat = new THREE.MeshBasicMaterial({ color: 0xff2233, toneMapped: false });
  for (const bz of [-0.9, 0.9]) {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.36, 0.18, 10), darkMetalMat);
    base.position.set(2.85, 3.52, bz);
    group.add(base);

    const light = new THREE.Mesh(
      new THREE.CylinderGeometry(0.28, 0.3, 0.48, 10),
      bz < 0 ? amberBeaconMat : redBeaconMat
    );
    light.position.set(2.85, 3.82, bz);
    group.add(light);
  }

  const tireMat = new THREE.MeshStandardMaterial({ color: 0x19191b, roughness: 0.9, metalness: 0.1 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0x777068, roughness: 0.35, metalness: 0.8 });
  for (const wx of [-4.2, -2.6, 2.1, 4.5]) {
    for (const wz of [-1.28, 1.28]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 0.48, 12), tireMat);
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(wx, 0.7, wz);
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.52, 10), rimMat);
      wheel.add(rim);
      group.add(wheel);
      wheels.push(wheel);
    }
  }

  // Extra-tall hostile crimson flag on cab roof so roadblocks stand out from 400m
  const flagPivot = addHostileFlag(group, 2.85, 3.48, 0, 1.35);

  const setThermalHighlight = createThermalController(weakRecords);

  return finalizeHandle({
    group,
    hitboxes,
    wheels,
    flagPivot,
    setThermalHighlight,
    setGunnerNeutralized() {},
    setTireBlown() {},
    setBurningTint(burning: boolean) {
      bodyMat.color.setHex(burning ? 0x261914 : 0x4e4238);
      engineMat.emissive.setHex(burning ? 0xff4500 : 0x441200);
      engineMat.emissiveIntensity = burning ? 3.5 : 0.45;
    },
    setHoodPopped() {},
    setHitFlash(intensity: number) {
      bodyMat.emissive.setHex(intensity > 0.01 ? 0xffb866 : 0x000000);
      bodyMat.emissiveIntensity = intensity * 1.4;
    },
    dispose() {
      disposeGroup(group);
    },
  });
}

/**
 * Helper: builds a curved tactical sandbag + steel-plate emplacement wall.
 */
function buildSandbagNest(
  parent: THREE.Group,
  sandbagMat: THREE.Material,
  steelMat: THREE.Material,
  includeSteelShield: boolean
): void {
  const bagGeo = new THREE.CapsuleGeometry(0.18, 0.34, 4, 8);
  bagGeo.rotateZ(Math.PI / 2);

  // Two-row curved sandbag breastwork facing +Z
  for (let row = 0; row < 2; row++) {
    const y = 0.18 + row * 0.3;
    const count = 5;
    for (let i = 0; i < count; i++) {
      const t = (i / (count - 1)) * 2 - 1; // -1..1
      const angle = t * 0.72;
      const bag = new THREE.Mesh(bagGeo, sandbagMat);
      bag.position.set(Math.sin(angle) * 1.45, y, 0.25 + Math.cos(angle) * 0.95);
      bag.rotation.y = -angle + (row === 1 ? 0.12 : 0);
      parent.add(bag);
    }
  }

  if (includeSteelShield) {
    // Angled armored steel blast shield with firing notch on the right
    const shieldLeft = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.95, 0.12), steelMat);
    shieldLeft.position.set(-0.68, 0.72, 1.05);
    shieldLeft.rotation.set(-0.18, 0.22, 0);
    parent.add(shieldLeft);

    const shieldRight = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.72, 0.12), steelMat);
    shieldRight.position.set(0.85, 0.58, 1.05);
    shieldRight.rotation.set(-0.18, -0.25, 0);
    parent.add(shieldRight);
  }
}

/**
 * Helper: builds an articulated 3D kneeling/crouching military trooper
 * (boots, kneepads, angled legs, tapered plate-carrier torso + pouches,
 * desert scarf, helmet + brim + glowing NVG/visor goggles, shoulder pauldrons & bent arms).
 */
function buildArticulatedKneelingSoldier(
  entityId: string,
  uniformMat: THREE.Material,
  vestMat: THREE.Material,
  gearMat: THREE.Material,
  scarfMat: THREE.Material,
  visorColorHex: number,
  hitboxes: THREE.Mesh[],
  pose: 'rpg' | 'rifle' | 'spotter'
): THREE.Group {
  const soldier = new THREE.Group();

  // Left leg: planted boot + vertical shin + forward thigh + kneepad
  const leftBoot = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.16, 0.34), gearMat);
  leftBoot.position.set(-0.24, 0.08, 0.24);
  soldier.add(leftBoot);

  const leftShin = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.085, 0.56, 8), uniformMat);
  leftShin.position.set(-0.24, 0.36, 0.2);
  soldier.add(leftShin);

  const leftKnee = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 8), gearMat);
  leftKnee.position.set(-0.24, 0.64, 0.22);
  soldier.add(leftKnee);

  const leftThigh = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.1, 0.5, 8), uniformMat);
  leftThigh.rotation.x = Math.PI / 2 - 0.12;
  leftThigh.position.set(-0.22, 0.66, -0.02);
  soldier.add(leftThigh);

  // Right leg: kneeling braced knee + trailing shin & boot
  const rightKnee = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 8), gearMat);
  rightKnee.position.set(0.22, 0.12, 0.05);
  soldier.add(rightKnee);

  const rightShin = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.08, 0.54, 8), uniformMat);
  rightShin.rotation.x = Math.PI / 2;
  rightShin.position.set(0.24, 0.12, -0.22);
  soldier.add(rightShin);

  const rightBoot = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.22, 0.24), gearMat);
  rightBoot.position.set(0.24, 0.14, -0.5);
  soldier.add(rightBoot);

  const rightThigh = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.1, 0.56, 8), uniformMat);
  rightThigh.rotation.x = -0.35;
  rightThigh.position.set(0.22, 0.4, -0.05);
  soldier.add(rightThigh);

  // Pelvis / belt
  const pelvis = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.22, 0.36), gearMat);
  pelvis.position.set(0, 0.72, -0.14);
  soldier.add(pelvis);

  // Tapered torso + armored plate carrier + chest mag pouches
  const torso = tagHitbox(
    new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.26, 0.72, 10), uniformMat),
    entityId,
    'spotter'
  );
  torso.scale.set(1.15, 1, 0.75);
  torso.position.set(0, 1.14, -0.08);
  torso.rotation.x = 0.12;
  soldier.add(torso);
  hitboxes.push(torso);

  const plateCarrier = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.58, 0.44), vestMat);
  plateCarrier.position.set(0, 1.16, -0.05);
  plateCarrier.rotation.x = 0.12;
  soldier.add(plateCarrier);

  for (const px of [-0.17, 0, 0.17]) {
    const pouch = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.2, 0.1), gearMat);
    pouch.position.set(px, 1.05, 0.2);
    soldier.add(pouch);
  }

  // Desert shemagh scarf / tactical collar & cape tail
  const scarfCollar = new THREE.Mesh(new THREE.TorusGeometry(0.21, 0.08, 6, 10), scarfMat);
  scarfCollar.rotation.x = Math.PI / 2 + 0.12;
  scarfCollar.position.set(0, 1.5, -0.02);
  soldier.add(scarfCollar);

  const scarfTail = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.46, 0.08), scarfMat);
  scarfTail.position.set(0, 1.24, -0.32);
  scarfTail.rotation.x = 0.28;
  soldier.add(scarfTail);

  // Sculpted tactical helmet + brim + NVG/visor goggles
  const head = tagHitbox(
    new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), uniformMat),
    entityId,
    'spotter'
  );
  head.position.set(0, 1.72, 0.02);
  soldier.add(head);
  hitboxes.push(head);

  const helmetDome = new THREE.Mesh(
    new THREE.SphereGeometry(0.27, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.62),
    gearMat
  );
  helmetDome.position.set(0, 1.76, 0.01);
  soldier.add(helmetDome);

  const goggles = new THREE.Mesh(
    new THREE.BoxGeometry(0.32, 0.12, 0.14),
    new THREE.MeshBasicMaterial({ color: visorColorHex, toneMapped: false })
  );
  goggles.position.set(0, 1.72, 0.24);
  soldier.add(goggles);

  // Articulated shoulders, upper arms & forearms matched to weapon pose
  for (const sx of [-1, 1]) {
    const pauldron = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 8), vestMat);
    pauldron.position.set(sx * 0.36, 1.4, -0.05);
    soldier.add(pauldron);

    const upperArm = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.075, 0.42, 8), uniformMat);
    const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.065, 0.4, 8), uniformMat);

    if (pose === 'rpg') {
      if (sx > 0) {
        // Right arm raised holding RPG trigger grip on right shoulder
        upperArm.position.set(0.4, 1.48, 0.12);
        upperArm.rotation.set(Math.PI / 2 - 0.35, 0, -0.15);
        forearm.position.set(0.42, 1.62, 0.38);
        forearm.rotation.set(Math.PI / 2 - 0.4, 0, 0);
      } else {
        // Left arm braced across chest supporting RPG tube
        upperArm.position.set(-0.34, 1.32, 0.14);
        upperArm.rotation.set(Math.PI / 2 - 0.1, -0.45, 0);
        forearm.position.set(0.02, 1.46, 0.42);
        forearm.rotation.set(Math.PI / 2 - 0.25, -0.95, 0);
      }
    } else if (pose === 'rifle') {
      upperArm.position.set(sx * 0.34, 1.28, 0.12);
      upperArm.rotation.set(Math.PI / 2 - 0.25, sx * -0.25, 0);
      forearm.position.set(sx > 0 ? 0.22 : 0.05, 1.24, 0.44);
      forearm.rotation.set(Math.PI / 2, sx > 0 ? 0.1 : -0.48, 0);
    } else {
      // Spotter holding binoculars
      upperArm.position.set(sx * 0.34, 1.38, 0.14);
      upperArm.rotation.set(Math.PI / 2 - 0.3, sx * -0.2, 0);
      forearm.position.set(sx * 0.22, 1.54, 0.36);
      forearm.rotation.set(Math.PI / 2 - 0.45, sx * -0.35, 0);
    }

    soldier.add(upperArm);
    soldier.add(forearm);
  }

  return soldier;
}

/**
 * High-detail 3D Articulated Cliffside RPG Spotter Nest:
 * Curved sandbag & angled steel-plate AT nest, kneeling 3D RPG gunner holding
 * a detailed RPG-7 launcher with finned PG-7 warhead & flared exhaust bell,
 * adjacent crouched Spotter teammate on a tripod rangefinder, volumetric crimson laser beam,
 * and generous invisible counter-snipe collider.
 */
export function createRpgSpotterMesh(entityId: string): VehicleMeshHandle {
  const group = new THREE.Group();
  const hitboxes: THREE.Mesh[] = [];
  const weakRecords: WeakMatRecord[] = [];

  const sandbagMat = new THREE.MeshStandardMaterial({
    color: 0x8e7c62,
    roughness: 0.92,
    metalness: 0.05,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x3b3e45,
    roughness: 0.5,
    metalness: 0.72,
  });
  const uniformMat = new THREE.MeshStandardMaterial({
    color: 0x3c342e,
    roughness: 0.76,
    metalness: 0.18,
    emissive: 0x420e0a,
    emissiveIntensity: 0.35,
  });
  weakRecords.push({
    mat: uniformMat,
    baseEmissive: 0x420e0a,
    baseIntensity: 0.35,
    thermalColor: 0xffb300,
    thermalIntensity: 3.5,
  });

  const vestMat = new THREE.MeshStandardMaterial({
    color: 0x7a2a20, // hostile crimson-rust plate carrier
    roughness: 0.6,
    metalness: 0.28,
    emissive: 0x360804,
    emissiveIntensity: 0.3,
  });
  weakRecords.push({
    mat: vestMat,
    baseEmissive: 0x360804,
    baseIntensity: 0.3,
    thermalColor: 0xff8800,
    thermalIntensity: 3.5,
  });

  const gearMat = new THREE.MeshStandardMaterial({
    color: 0x242322,
    roughness: 0.52,
    metalness: 0.58,
  });
  const scarfMat = new THREE.MeshStandardMaterial({
    color: 0xa63c28,
    roughness: 0.88,
    metalness: 0.05,
  });

  // 1. Sandbag & steel-plate cliffside sniper/AT nest
  buildSandbagNest(group, sandbagMat, steelMat, true);

  // Spare PG-7 warhead wooden ammo crate beside nest
  const crateMat = new THREE.MeshStandardMaterial({ color: 0x524632, roughness: 0.82, metalness: 0.12 });
  const ammoCrate = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.42, 0.5), crateMat);
  ammoCrate.position.set(1.15, 0.21, -0.2);
  ammoCrate.rotation.y = 0.28;
  group.add(ammoCrate);

  // 2. Primary Kneeling 3D RPG Gunner (scaled 1.25x for crisp sniper readability at 180m+)
  const rpgGunner = buildArticulatedKneelingSoldier(
    entityId,
    uniformMat,
    vestMat,
    gearMat,
    scarfMat,
    0xff2238,
    hitboxes,
    'rpg'
  );
  rpgGunner.scale.setScalar(1.22);
  rpgGunner.position.set(0.32, 0, -0.08);
  group.add(rpgGunner);

  // 3. Detailed RPG-7 Launcher on Gunner's right shoulder
  const rpgGroup = new THREE.Group();
  rpgGroup.position.set(0.85, 2.08, 0.18);

  const tubeMat = new THREE.MeshStandardMaterial({ color: 0x2c302c, roughness: 0.45, metalness: 0.72 });
  const heatShieldMat = new THREE.MeshStandardMaterial({ color: 0x6e472b, roughness: 0.72, metalness: 0.15 });
  const warheadMat = new THREE.MeshStandardMaterial({ color: 0x4b5c38, roughness: 0.45, metalness: 0.45 });
  const warheadBandMat = new THREE.MeshBasicMaterial({ color: 0xff3b24, toneMapped: false });

  const mainTube = tagHitbox(
    new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 2.15, 10), tubeMat),
    entityId,
    'spotter'
  );
  mainTube.rotation.x = Math.PI / 2;
  rpgGroup.add(mainTube);
  hitboxes.push(mainTube);

  // Wooden/polymer center heat-shield sleeve
  const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.125, 0.125, 0.78, 10), heatShieldMat);
  sleeve.rotation.x = Math.PI / 2;
  sleeve.position.z = 0.05;
  rpgGroup.add(sleeve);

  // Flared rear exhaust venturi bell
  const exhaustBell = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.19, 0.42, 10), tubeMat);
  exhaustBell.rotation.x = Math.PI / 2;
  exhaustBell.position.z = -1.2;
  rpgGroup.add(exhaustBell);

  // Conical PG-7 finned warhead protruding from front muzzle
  const warheadNose = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.56, 10), warheadMat);
  warheadNose.rotation.x = Math.PI / 2;
  warheadNose.position.z = 1.48;
  rpgGroup.add(warheadNose);

  const warheadRear = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.11, 0.28, 10), warheadMat);
  warheadRear.rotation.x = Math.PI / 2;
  warheadRear.position.z = 1.12;
  rpgGroup.add(warheadRear);

  const warheadStripe = new THREE.Mesh(new THREE.CylinderGeometry(0.205, 0.205, 0.09, 10), warheadBandMat);
  warheadStripe.rotation.x = Math.PI / 2;
  warheadStripe.position.z = 1.24;
  rpgGroup.add(warheadStripe);

  // Side PGO-7 optical sight + bright crimson lens glint
  const opticMount = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.2, 0.34), gearMat);
  opticMount.position.set(-0.16, 0.14, 0.32);
  rpgGroup.add(opticMount);

  const glint = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 10, 10),
    new THREE.MeshBasicMaterial({ color: 0xff1e36, toneMapped: false })
  );
  glint.position.set(-0.16, 0.16, 0.54);
  rpgGroup.add(glint);

  group.add(rpgGroup);

  // 4. Adjacent Crouched Spotter Teammate with Tripod Rangefinder Binoculars
  const spotterMate = buildArticulatedKneelingSoldier(
    entityId,
    uniformMat,
    vestMat,
    gearMat,
    scarfMat,
    0xff6a24,
    hitboxes,
    'spotter'
  );
  spotterMate.scale.setScalar(1.12);
  spotterMate.position.set(-0.78, 0, -0.15);
  spotterMate.rotation.y = 0.12;
  group.add(spotterMate);

  // Tripod rangefinder binoculars in front of spotter teammate
  const tripodGroup = new THREE.Group();
  tripodGroup.position.set(-0.72, 0, 0.55);
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI * 2) / 3 + 0.3;
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.025, 1.55, 6), gearMat);
    leg.position.set(Math.cos(a) * 0.26, 0.72, Math.sin(a) * 0.26);
    leg.rotation.z = Math.cos(a) * 0.32;
    leg.rotation.x = -Math.sin(a) * 0.32;
    tripodGroup.add(leg);
  }
  const binoBody = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.2, 0.42), gearMat);
  binoBody.position.set(0, 1.48, 0);
  tripodGroup.add(binoBody);
  const binoLens = new THREE.Mesh(
    new THREE.SphereGeometry(0.12, 8, 8),
    new THREE.MeshBasicMaterial({ color: 0xff2842, toneMapped: false })
  );
  binoLens.position.set(0, 1.48, 0.24);
  tripodGroup.add(binoLens);
  group.add(tripodGroup);

  // Generous invisible collider shell covering both gunner & spotter for fair 180m+ counter-sniping
  addInvisibleCollider(
    group,
    new THREE.BoxGeometry(2.8, 3.0, 2.2),
    [-0.1, 1.45, 0.15],
    entityId,
    'spotter',
    hitboxes
  );

  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0.85, 2.08, 1.85);
  group.add(muzzlePoint);

  const laserGeo = new THREE.CylinderGeometry(0.06, 0.06, 1, 8);
  laserGeo.rotateX(Math.PI / 2);
  laserGeo.translate(0, 0, 0.5);
  const laserMat = new THREE.MeshBasicMaterial({
    color: 0xff1e36,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const laserBeam = new THREE.Mesh(laserGeo, laserMat);
  laserBeam.position.copy(muzzlePoint.position);
  laserBeam.visible = false;

  const targetDot = new THREE.Mesh(
    new THREE.SphereGeometry(0.28, 8, 8),
    new THREE.MeshBasicMaterial({ color: 0xff3b4e, toneMapped: false })
  );
  targetDot.position.set(0, 0, 1.0);
  targetDot.scale.set(1.0, 1.0, 0.02);
  laserBeam.add(targetDot);

  group.add(laserBeam);

  const setThermalHighlight = createThermalController(weakRecords);

  return finalizeHandle({
    group,
    hitboxes,
    wheels: [],
    muzzlePoint,
    laserBeam,
    setThermalHighlight,
    setGunnerNeutralized() {},
    setTireBlown() {},
    setBurningTint() {},
    setHoodPopped() {},
    setHitFlash() {},
    dispose() {
      disposeGroup(group);
    },
  });
}

/**
 * High-detail Explosive Fuel Drum cluster with generous invisible collider shell (`barrel`).
 */
export function createFuelDrumMesh(entityId: string): VehicleMeshHandle {
  const group = new THREE.Group();
  const hitboxes: THREE.Mesh[] = [];
  const weakRecords: WeakMatRecord[] = [];

  addContactShadow(group, 2.6, 2.6);

  const drumMat = new THREE.MeshStandardMaterial({
    color: 0xd92626,
    roughness: 0.38,
    metalness: 0.48,
    emissive: 0x4a0b00,
    emissiveIntensity: 0.4,
  });
  weakRecords.push({
    mat: drumMat,
    baseEmissive: 0x4a0b00,
    baseIntensity: 0.4,
    thermalColor: 0xff8800,
    thermalIntensity: 3.4,
  });

  const stripeMat = new THREE.MeshStandardMaterial({
    color: 0xffbe0b,
    roughness: 0.35,
    metalness: 0.3,
    emissive: 0x663800,
    emissiveIntensity: 0.45,
  });
  weakRecords.push({
    mat: stripeMat,
    baseEmissive: 0x663800,
    baseIntensity: 0.45,
    thermalColor: 0xffcc00,
    thermalIntensity: 3.2,
  });

  const rimMat = new THREE.MeshStandardMaterial({
    color: 0x8d949c,
    roughness: 0.3,
    metalness: 0.85,
  });

  const offsets: [number, number, number][] = [
    [-0.58, 0.86, -0.36],
    [0.58, 0.86, -0.36],
    [0, 0.86, 0.58],
  ];

  for (const [bx, by, bz] of offsets) {
    const barrel = tagHitbox(
      new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.52, 1.72, 16), drumMat),
      entityId,
      'barrel'
    );
    barrel.position.set(bx, by, bz);
    group.add(barrel);
    hitboxes.push(barrel);

    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.545, 0.545, 0.32, 16), stripeMat);
    barrel.add(band);

    for (const ry of [-0.82, -0.34, 0.34, 0.82]) {
      const hoop = new THREE.Mesh(new THREE.CylinderGeometry(0.555, 0.555, 0.07, 16), rimMat);
      hoop.position.y = ry;
      barrel.add(hoop);
    }

    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.08, 8), rimMat);
    cap.position.set(0.2, 0.88, 0.15);
    barrel.add(cap);
  }

  // Generous cluster collider for satisfying long-range chain detonations
  addInvisibleCollider(
    group,
    new THREE.CylinderGeometry(1.55, 1.55, 2.2, 10),
    [0, 1.0, 0.05],
    entityId,
    'barrel',
    hitboxes
  );

  const setThermalHighlight = createThermalController(weakRecords);

  return finalizeHandle({
    group,
    hitboxes,
    wheels: [],
    setThermalHighlight,
    setGunnerNeutralized() {},
    setTireBlown() {},
    setBurningTint() {},
    setHoodPopped() {},
    setHitFlash() {},
    dispose() {
      disposeGroup(group);
    },
  });
}

/**
 * Dramatic charred burning wreck hulk with molten HDR engine core & glowing embers
 * that pop with UnrealBloomPass against the dusk canyon lighting.
 */
export function createWreckMesh(kind: 'technical' | 'interceptor' | 'roadblock'): THREE.Group {
  const group = new THREE.Group();
  const charredMat = new THREE.MeshStandardMaterial({
    color: 0x171312,
    roughness: 0.92,
    metalness: 0.35,
    emissive: 0x6b1a00,
    emissiveIntensity: 0.85,
  });
  const emberCoreMat = new THREE.MeshBasicMaterial({
    color: 0xff6e1a,
    toneMapped: false,
  });
  const hotCoalMat = new THREE.MeshBasicMaterial({
    color: 0xffbe3b,
    toneMapped: false,
  });

  if (kind === 'roadblock') {
    const hull = new THREE.Mesh(new THREE.BoxGeometry(7.6, 1.25, 2.55), charredMat);
    hull.position.set(0, 0.72, 0);
    hull.rotation.z = 0.09;
    group.add(hull);

    const bentBeam = new THREE.Mesh(new THREE.BoxGeometry(3.5, 0.45, 0.5), charredMat);
    bentBeam.position.set(-1.5, 1.45, 0.3);
    bentBeam.rotation.set(0.2, 0.35, -0.25);
    group.add(bentBeam);
  } else {
    const length = kind === 'interceptor' ? 5.9 : 5.0;
    const width = kind === 'interceptor' ? 2.7 : 2.25;
    const tilt = (Math.random() > 0.5 ? 1 : -1) * 0.16;

    const hull = new THREE.Mesh(new THREE.BoxGeometry(width, 1.05, length), charredMat);
    hull.position.set(0, 0.62, 0);
    hull.rotation.z = tilt;
    group.add(hull);

    const cab = new THREE.Mesh(new THREE.BoxGeometry(width * 0.84, 0.88, 1.75), charredMat);
    cab.position.set(0, 1.44, 0.2);
    cab.rotation.z = tilt * 1.15;
    group.add(cab);

    const hood = new THREE.Mesh(new THREE.BoxGeometry(width * 0.78, 0.16, 1.35), charredMat);
    hood.position.set(0.55, 1.22, 1.65);
    hood.rotation.set(-0.35, 0.25, 0.42);
    group.add(hood);
  }

  const emberCore = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.55, 1.2), emberCoreMat);
  emberCore.position.set(0, 1.05, 1.15);
  group.add(emberCore);

  const hotCore = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.35, 0.65), hotCoalMat);
  hotCore.position.set(0, 1.2, 1.15);
  group.add(hotCore);

  for (let i = 0; i < 4; i++) {
    const coal = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.14, 0.28), emberCoreMat);
    coal.position.set(
      (Math.random() - 0.5) * 2.2,
      0.35 + Math.random() * 0.8,
      (Math.random() - 0.5) * 2.8
    );
    group.add(coal);
  }

  return group;
}

/**
 * High-detail 3D Kneeling Roadside Ambush Rifleman behind curved sandbag/Jersey cover
 * with glowing crimson roadside warning flare, articulated plate-carrier body, helmet/visor,
 * and detailed assault rifle with muzzle point.
 */
export function createRoadsideSoldierMesh(entityId: string): VehicleMeshHandle {
  const group = new THREE.Group();
  const hitboxes: THREE.Mesh[] = [];
  const weakRecords: WeakMatRecord[] = [];

  const sandbagMat = new THREE.MeshStandardMaterial({
    color: 0x82745e,
    roughness: 0.92,
    metalness: 0.06,
  });
  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0x585c62,
    roughness: 0.85,
    metalness: 0.15,
  });
  const uniformMat = new THREE.MeshStandardMaterial({
    color: 0x2f2b29,
    roughness: 0.68,
    metalness: 0.3,
    emissive: 0x3b1008,
    emissiveIntensity: 0.35,
  });
  weakRecords.push({
    mat: uniformMat,
    baseEmissive: 0x3b1008,
    baseIntensity: 0.35,
    thermalColor: 0xffaa00,
    thermalIntensity: 3.4,
  });

  const vestMat = new THREE.MeshStandardMaterial({
    color: 0x992b1e,
    roughness: 0.52,
    metalness: 0.35,
    emissive: 0x3a0c06,
    emissiveIntensity: 0.32,
  });
  weakRecords.push({
    mat: vestMat,
    baseEmissive: 0x3a0c06,
    baseIntensity: 0.32,
    thermalColor: 0xffc000,
    thermalIntensity: 3.4,
  });

  const gearMat = new THREE.MeshStandardMaterial({
    color: 0x222326,
    roughness: 0.45,
    metalness: 0.68,
  });
  const scarfMat = new THREE.MeshStandardMaterial({
    color: 0xb03a24,
    roughness: 0.88,
    metalness: 0.05,
  });

  // Low Jersey concrete barrier + curved sandbag cover
  const barrier = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.72, 0.48), concreteMat);
  barrier.position.set(0, 0.36, 0.85);
  group.add(barrier);

  buildSandbagNest(group, sandbagMat, concreteMat, false);

  // Bright crimson-orange roadside warning flare next to barricade
  const flareGlow = new THREE.Mesh(
    new THREE.SphereGeometry(0.24, 8, 8),
    new THREE.MeshBasicMaterial({ color: 0xff3b24, toneMapped: false })
  );
  flareGlow.position.set(-1.12, 0.22, 1.05);
  group.add(flareGlow);

  // Articulated kneeling 3D rifleman
  const rifleman = buildArticulatedKneelingSoldier(
    entityId,
    uniformMat,
    vestMat,
    gearMat,
    scarfMat,
    0xff4228,
    hitboxes,
    'rifle'
  );
  rifleman.scale.setScalar(1.2);
  rifleman.position.set(0, 0, -0.05);
  group.add(rifleman);

  // Detailed Assault Rifle (stock, receiver, curved mag, handguard, barrel, red-dot optic)
  const rifleGroup = new THREE.Group();
  rifleGroup.position.set(0.22, 1.48, 0.55);

  const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.16, 0.72), gearMat);
  rifleGroup.add(receiver);

  const stock = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.18, 0.38), gearMat);
  stock.position.set(0, -0.02, -0.46);
  rifleGroup.add(stock);

  const mag = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.28, 0.14), gearMat);
  mag.position.set(0, -0.18, 0.12);
  mag.rotation.x = 0.22;
  rifleGroup.add(mag);

  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.038, 0.78, 8), gearMat);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.02, 0.68);
  rifleGroup.add(barrel);

  const optic = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.22, 8), gearMat);
  optic.rotation.x = Math.PI / 2;
  optic.position.set(0, 0.14, 0.05);
  rifleGroup.add(optic);

  group.add(rifleGroup);

  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0.22, 1.5, 1.62);
  group.add(muzzlePoint);

  // Generous invisible collider shell for crisp counter-sniping
  addInvisibleCollider(
    group,
    new THREE.BoxGeometry(2.15, 2.6, 1.9),
    [0, 1.38, 0.15],
    entityId,
    'spotter',
    hitboxes
  );

  const setThermalHighlight = createThermalController(weakRecords);

  return finalizeHandle({
    group,
    hitboxes,
    wheels: [],
    muzzlePoint,
    setThermalHighlight,
    setGunnerNeutralized() {},
    setTireBlown() {},
    setBurningTint() {},
    setHoodPopped() {},
    setHitFlash() {},
    dispose() {
      disposeGroup(group);
    },
  });
}

/**
 * Heavy ATGM Missile Launcher crew on an armored tripod with twin launch tubes,
 * pulsing magenta-crimson hazard beacon, and thick volumetric dual laser lock beam.
 */
export function createMissileLauncherMesh(entityId: string): VehicleMeshHandle {
  const group = new THREE.Group();
  const hitboxes: THREE.Mesh[] = [];
  const weakRecords: WeakMatRecord[] = [];

  const metalMat = new THREE.MeshStandardMaterial({
    color: 0x353942,
    roughness: 0.42,
    metalness: 0.78,
  });
  const tubeMat = new THREE.MeshStandardMaterial({
    color: 0x4c543c,
    roughness: 0.5,
    metalness: 0.55,
    emissive: 0x4a0828,
    emissiveIntensity: 0.55,
  });
  weakRecords.push({
    mat: tubeMat,
    baseEmissive: 0x4a0828,
    baseIntensity: 0.55,
    thermalColor: 0xff7700,
    thermalIntensity: 3.6,
  });

  const crewMat = new THREE.MeshStandardMaterial({
    color: 0x362a28,
    roughness: 0.7,
    metalness: 0.25,
    emissive: 0x52082a,
    emissiveIntensity: 0.45,
  });
  weakRecords.push({
    mat: crewMat,
    baseEmissive: 0x52082a,
    baseIntensity: 0.45,
    thermalColor: 0xffb300,
    thermalIntensity: 3.6,
  });

  // Armored base pedestal + tripod legs
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.95, 0.55, 8), metalMat);
  base.position.set(0, 0.28, 0);
  group.add(base);

  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.24, 1.5, 8), metalMat);
  post.position.set(0, 1.15, 0);
  group.add(post);

  // Twin heavy ATGM launch tubes
  for (const sx of [-0.34, 0.34]) {
    const tube = tagHitbox(
      new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.26, 2.4, 10), tubeMat),
      entityId,
      'spotter'
    );
    tube.rotation.x = Math.PI / 2;
    tube.position.set(sx, 2.05, 0.2);
    group.add(tube);
    hitboxes.push(tube);
  }

  // Sighting optics box + bright magenta-crimson hazard beacon
  const opticBox = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.48, 0.8), metalMat);
  opticBox.position.set(0, 2.48, 0.15);
  group.add(opticBox);

  const beacon = new THREE.Mesh(
    new THREE.SphereGeometry(0.32, 10, 10),
    new THREE.MeshBasicMaterial({ color: 0xff1478, toneMapped: false })
  );
  beacon.position.set(0, 2.95, 0.15);
  group.add(beacon);

  // Kneeling ATGM operator beside launcher
  const operator = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.45, 0.72), crewMat),
    entityId,
    'spotter'
  );
  operator.position.set(-0.92, 1.15, -0.35);
  group.add(operator);
  hitboxes.push(operator);

  const opHead = tagHitbox(
    new THREE.Mesh(new THREE.SphereGeometry(0.36, 10, 10), crewMat),
    entityId,
    'spotter'
  );
  opHead.position.set(-0.92, 2.1, -0.35);
  group.add(opHead);
  hitboxes.push(opHead);

  // Generous invisible collider shell for reliable counter-sniping
  addInvisibleCollider(
    group,
    new THREE.BoxGeometry(2.8, 3.1, 2.6),
    [-0.15, 1.65, 0.1],
    entityId,
    'spotter',
    hitboxes
  );

  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0, 2.08, 1.5);
  group.add(muzzlePoint);

  // Thick pulsing bright magenta-crimson dual laser lock beam (unit length 1 along +Z)
  const laserGeo = new THREE.CylinderGeometry(0.11, 0.11, 1, 8);
  laserGeo.rotateX(Math.PI / 2);
  laserGeo.translate(0, 0, 0.5);
  const laserMat = new THREE.MeshBasicMaterial({
    color: 0xff1478,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const laserBeam = new THREE.Mesh(laserGeo, laserMat);
  laserBeam.position.copy(muzzlePoint.position);
  laserBeam.visible = false;

  // Secondary inner core beam for dual-laser look
  const innerGeo = new THREE.CylinderGeometry(0.045, 0.045, 1, 6);
  innerGeo.rotateX(Math.PI / 2);
  innerGeo.translate(0, 0, 0.5);
  const innerBeam = new THREE.Mesh(
    innerGeo,
    new THREE.MeshBasicMaterial({
      color: 0xffb3e6,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    })
  );
  laserBeam.add(innerBeam);

  // Bright target lock flare at beam tip (z = 1)
  const targetDot = new THREE.Mesh(
    new THREE.SphereGeometry(0.42, 10, 10),
    new THREE.MeshBasicMaterial({ color: 0xff1e82, toneMapped: false })
  );
  targetDot.position.set(0, 0, 1.0);
  targetDot.scale.set(1.0, 1.0, 0.015);
  laserBeam.add(targetDot);

  group.add(laserBeam);

  const setThermalHighlight = createThermalController(weakRecords);

  return finalizeHandle({
    group,
    hitboxes,
    wheels: [],
    muzzlePoint,
    laserBeam,
    setThermalHighlight,
    setGunnerNeutralized() {},
    setTireBlown() {},
    setBurningTint() {},
    setHoodPopped() {},
    setHitFlash() {},
    dispose() {
      disposeGroup(group);
    },
  });
}

/**
 * Fortified Concrete & Steel Barricade Chicane with chevron hazard stripes,
 * spiked steel dragon's-teeth, glowing amber warning beacons, and central generator weak-point (`engine`).
 */
export function createBarricadeChicaneMesh(entityId: string): VehicleMeshHandle {
  const group = new THREE.Group();
  const hitboxes: THREE.Mesh[] = [];
  const weakRecords: WeakMatRecord[] = [];

  addContactShadow(group, 11.4, 4.4);

  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0x62656b,
    roughness: 0.85,
    metalness: 0.18,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x2a2d33,
    roughness: 0.45,
    metalness: 0.8,
  });
  const hazardTex = getHazardStripeTexture();
  const hazardMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: hazardTex ?? undefined,
    roughness: 0.52,
    metalness: 0.25,
  });
  if (!hazardTex) hazardMat.color.setHex(0xe09b14);

  const genMat = new THREE.MeshStandardMaterial({
    color: 0xb83a1d,
    roughness: 0.45,
    metalness: 0.55,
    emissive: 0x5c1800,
    emissiveIntensity: 0.65,
  });
  weakRecords.push({
    mat: genMat,
    baseEmissive: 0x5c1800,
    baseIntensity: 0.65,
    thermalColor: 0xff7700,
    thermalIntensity: 3.5,
  });

  // Left & right staggered heavy Jersey-barrier blocks
  for (const [bx, bz] of [
    [-3.1, -0.55],
    [3.1, 0.55],
  ]) {
    const block = tagHitbox(
      new THREE.Mesh(new THREE.BoxGeometry(4.4, 1.55, 1.45), concreteMat),
      entityId,
      'chassis'
    );
    block.position.set(bx, 0.78, bz);
    group.add(block);
    hitboxes.push(block);

    const stripePlate = new THREE.Mesh(new THREE.BoxGeometry(4.1, 0.82, 1.52), hazardMat);
    stripePlate.position.set(bx, 1.65, bz);
    group.add(stripePlate);

    // Steel hedgehog spikes
    for (const sx of [-1.4, 0, 1.4]) {
      const spike = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.45, 0.18), steelMat);
      spike.position.set(bx + sx, 1.45, bz - 0.85);
      spike.rotation.x = 0.48;
      group.add(spike);
    }
  }

  // Central explosive power-pack / mine detonator weak-point (`engine`)
  const generator = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.45, 1.75), genMat),
    entityId,
    'engine'
  );
  generator.position.set(0, 0.85, 0);
  group.add(generator);
  hitboxes.push(generator);

  addInvisibleCollider(
    group,
    new THREE.BoxGeometry(2.8, 2.05, 2.4),
    [0, 1.0, 0],
    entityId,
    'engine',
    hitboxes
  );

  // Twin bright bloom-ready amber beacons
  const beaconMat = new THREE.MeshBasicMaterial({ color: 0xffb822, toneMapped: false });
  for (const bx of [-3.1, 3.1]) {
    const light = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.45, 10), beaconMat);
    light.position.set(bx, 2.3, bx < 0 ? -0.55 : 0.55);
    group.add(light);
  }

  // Tall hostile crimson flag on center barricade mast
  const flagPivot = addHostileFlag(group, 0, 1.55, 0, 1.3);

  const setThermalHighlight = createThermalController(weakRecords);

  return finalizeHandle({
    group,
    hitboxes,
    wheels: [],
    flagPivot,
    setThermalHighlight,
    setGunnerNeutralized() {},
    setTireBlown() {},
    setBurningTint(burning: boolean) {
      genMat.emissive.setHex(burning ? 0xff4500 : 0x5c1800);
      genMat.emissiveIntensity = burning ? 3.5 : 0.65;
    },
    setHoodPopped() {},
    setHitFlash(intensity: number) {
      concreteMat.emissive.setHex(intensity > 0.01 ? 0xffb866 : 0x000000);
      concreteMat.emissiveIntensity = intensity * 1.2;
    },
    dispose() {
      disposeGroup(group);
    },
  });
}
