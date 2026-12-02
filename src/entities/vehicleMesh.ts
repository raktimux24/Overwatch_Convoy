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
  setThermalHighlight(active: boolean): void;
  setGunnerNeutralized(neutralized: boolean): void;
  setTireBlown(wheelIndex: number): void;
  setBurningTint(burning: boolean): void;
  setHoodPopped(popped: boolean): void;
  setHitFlash(intensity: number): void;
  dispose(): void;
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

  // Armored side doors, recessed wheel wells, fenders & side mirrors
  for (const sx of [-1.2, 1.2]) {
    const doorArmor = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.76, 1.75), armorPlateMat);
    doorArmor.position.set(sx, 1.4, 0.45);
    group.add(doorArmor);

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

  // Tubular Roll Cage behind cab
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

  // Poppable hood panel pivot at windshield base
  const hoodPivot = new THREE.Group();
  hoodPivot.position.set(0, 1.82, 1.15);
  const hoodLid = new THREE.Mesh(new THREE.BoxGeometry(2.06, 0.1, 1.68), armorPlateMat);
  hoodLid.position.set(0, 0.04, 0.84);
  hoodPivot.add(hoodLid);
  for (let l = 0; l < 3; l++) {
    const louver = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.06, 0.16), darkMetalMat);
    louver.position.set(0, 0.1, 0.45 + l * 0.34);
    hoodPivot.add(louver);
  }
  group.add(hoodPivot);

  // Front radiator grille slats + warm glow vent
  const ventGlowMat = new THREE.MeshBasicMaterial({ color: 0xff6e24, toneMapped: false });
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

  // Bloom-ready warm headlights, crimson taillights & sleek soft volumetric headlight beams
  const headlightMat = new THREE.MeshBasicMaterial({ color: 0xffe4a0, toneMapped: false });
  const taillightMat = new THREE.MeshBasicMaterial({ color: 0xff2228, toneMapped: false });
  for (const sx of [-0.78, 0.78]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.24, 0.12), headlightMat);
    hl.position.set(sx, 1.32, 2.88);
    group.add(hl);

    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.22, 0.1), taillightMat);
    tl.position.set(sx, 1.25, -2.64);
    group.add(tl);
  }
  addSoftHeadlightBeams(group, [-0.78, 0.78], 1.25, 2.95, 11.5, 2.8, 0xffe2a4);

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

  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0, 1.4, 1.95);
  gunnerGroup.add(muzzlePoint);

  const gunnerMat = new THREE.MeshStandardMaterial({
    color: 0xc24429,
    roughness: 0.72,
    metalness: 0.18,
    emissive: 0x330a04,
    emissiveIntensity: 0.3,
  });
  weakRecords.push({
    mat: gunnerMat,
    baseEmissive: 0x330a04,
    baseIntensity: 0.3,
    thermalColor: 0xffaa00,
    thermalIntensity: 3.2,
  });

  const gunnerTorso = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(0.76, 1.05, 0.62), gunnerMat),
    entityId,
    'gunner'
  );
  gunnerTorso.position.set(0, 1.04, -0.25);
  gunnerGroup.add(gunnerTorso);
  hitboxes.push(gunnerTorso);

  const gunnerPad = addInvisibleCollider(
    gunnerGroup,
    new THREE.BoxGeometry(1.45, 1.75, 1.35),
    [0, 1.28, -0.2],
    entityId,
    'gunner',
    hitboxes
  );

  for (const sx of [-0.36, 0.36]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.22, 0.65), gunnerMat);
    arm.position.set(sx, 1.32, 0.08);
    gunnerGroup.add(arm);
  }

  const gunnerHead = tagHitbox(
    new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 10), gunnerMat),
    entityId,
    'gunner'
  );
  gunnerHead.position.set(0, 1.74, -0.22);
  gunnerGroup.add(gunnerHead);
  hitboxes.push(gunnerHead);

  const visor = new THREE.Mesh(
    new THREE.BoxGeometry(0.34, 0.14, 0.12),
    new THREE.MeshBasicMaterial({ color: 0xffb84d, toneMapped: false })
  );
  visor.position.set(0, 1.76, 0.05);
  gunnerGroup.add(visor);

  group.add(gunnerGroup);

  const setThermalHighlight = createThermalController(weakRecords);

  return {
    group,
    hitboxes,
    wheels,
    gunnerGroup,
    muzzlePoint,
    setThermalHighlight,
    setGunnerNeutralized(neutralized: boolean) {
      gunnerTorso.visible = !neutralized;
      gunnerHead.visible = !neutralized;
      visor.visible = !neutralized;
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
  };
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

  const chassis = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(2.85, 1.48, 6.4), armorMat),
    entityId,
    'chassis'
  );
  chassis.position.set(0, 1.45, -0.1);
  group.add(chassis);
  hitboxes.push(chassis);

  for (const sx of [-1.52, 1.52]) {
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.95, 5.8), eraPlateMat);
    skirt.position.set(sx, 1.45, -0.1);
    skirt.rotation.z = sx < 0 ? 0.18 : -0.18;
    group.add(skirt);

    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.22, 5.4), trimMat);
    stripe.position.set(sx * 1.07, 1.52, -0.1);
    group.add(stripe);

    const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.2, 0.16), armorMat);
    mirror.position.set(sx * 1.02, 2.38, 0.95);
    group.add(mirror);
  }

  const cab = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(2.46, 1.02, 2.9), armorMat),
    entityId,
    'chassis'
  );
  cab.position.set(0, 2.52, -0.4);
  group.add(cab);
  hitboxes.push(cab);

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

  const ramPlow = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(3.25, 1.2, 0.8), eraPlateMat),
    entityId,
    'chassis'
  );
  ramPlow.position.set(0, 1.08, 3.4);
  ramPlow.rotation.x = 0.32;
  group.add(ramPlow);
  hitboxes.push(ramPlow);

  const spikeGeo = new THREE.ConeGeometry(0.16, 0.65, 6);
  spikeGeo.rotateX(Math.PI / 2);
  for (const sx of [-1.15, -0.58, 0, 0.58, 1.15]) {
    const spike = new THREE.Mesh(spikeGeo, chromeMat);
    spike.position.set(sx, 0.98, 3.92);
    group.add(spike);
  }

  const hlMat = new THREE.MeshBasicMaterial({ color: 0xff6a2a, toneMapped: false });
  for (const sx of [-0.98, 0.98]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.24, 0.12), hlMat);
    hl.position.set(sx, 1.65, 3.12);
    group.add(hl);
  }
  addSoftHeadlightBeams(group, [-0.98, 0.98], 1.55, 3.2, 12.5, 3.2, 0xff8a4a);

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

  const setThermalHighlight = createThermalController(weakRecords);

  return {
    group,
    hitboxes,
    wheels,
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
  };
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
    new THREE.Mesh(new THREE.BoxGeometry(9.2, 1.5, 2.8), bodyMat),
    entityId,
    'chassis'
  );
  trailer.position.set(-0.6, 1.55, 0);
  group.add(trailer);
  hitboxes.push(trailer);

  const cargo = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(5.8, 1.55, 2.4), hazardMat),
    entityId,
    'chassis'
  );
  cargo.position.set(-1.7, 3.05, 0);
  group.add(cargo);
  hitboxes.push(cargo);

  for (const bx of [-4.2, -2.5, -0.8, 0.9]) {
    const rib = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.65, 2.52), darkMetalMat);
    rib.position.set(bx, 3.05, 0);
    group.add(rib);
  }

  const cab = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(2.7, 2.4, 2.7), bodyMat),
    entityId,
    'chassis'
  );
  cab.position.set(2.85, 2.2, 0);
  group.add(cab);
  hitboxes.push(cab);

  const slatGlass = new THREE.Mesh(
    new THREE.BoxGeometry(0.15, 0.85, 2.2),
    new THREE.MeshStandardMaterial({ color: 0x182530, roughness: 0.2, metalness: 0.88 })
  );
  slatGlass.position.set(4.22, 2.75, 0);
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

  const beaconMat = new THREE.MeshBasicMaterial({ color: 0xffb822, toneMapped: false });
  for (const bz of [-0.85, 0.85]) {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.36, 0.18, 10), darkMetalMat);
    base.position.set(2.85, 3.48, bz);
    group.add(base);

    const light = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.28, 0.42, 10), beaconMat);
    light.position.set(2.85, 3.75, bz);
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

  const setThermalHighlight = createThermalController(weakRecords);

  return {
    group,
    hitboxes,
    wheels,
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
  };
}

/**
 * High-detail Cliffside RPG Spotter with generous invisible counter-snipe collider,
 * volumetric bloom-ready crimson laser beam, and bright target dot.
 */
export function createRpgSpotterMesh(entityId: string): VehicleMeshHandle {
  const group = new THREE.Group();
  const hitboxes: THREE.Mesh[] = [];
  const weakRecords: WeakMatRecord[] = [];

  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x332c28,
    roughness: 0.75,
    metalness: 0.22,
    emissive: 0x420e0a,
    emissiveIntensity: 0.4,
  });
  weakRecords.push({
    mat: bodyMat,
    baseEmissive: 0x420e0a,
    baseIntensity: 0.4,
    thermalColor: 0xffb300,
    thermalIntensity: 3.5,
  });

  const vestMat = new THREE.MeshStandardMaterial({
    color: 0x5c3626,
    roughness: 0.65,
    metalness: 0.3,
  });

  for (const sx of [-0.28, 0.28]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.34, 1.05, 0.38), bodyMat);
    leg.position.set(sx, 0.52, 0);
    group.add(leg);
  }

  const torso = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(1.12, 1.15, 0.78), bodyMat),
    entityId,
    'spotter'
  );
  torso.position.set(0, 1.58, 0);
  group.add(torso);
  hitboxes.push(torso);

  // Generous invisible collider shell for fair 180m+ cliffside counter-sniping
  addInvisibleCollider(
    group,
    new THREE.BoxGeometry(2.1, 3.0, 1.8),
    [0.15, 1.55, 0.15],
    entityId,
    'spotter',
    hitboxes
  );

  const vest = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.82, 0.84), vestMat);
  vest.position.set(0, 1.62, 0.02);
  group.add(vest);

  const rightArm = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, 0.85), bodyMat);
  rightArm.position.set(0.55, 1.9, 0.35);
  group.add(rightArm);

  const head = tagHitbox(
    new THREE.Mesh(new THREE.SphereGeometry(0.42, 10, 10), bodyMat),
    entityId,
    'spotter'
  );
  head.position.set(0, 2.52, 0);
  group.add(head);
  hitboxes.push(head);

  const launcherMat = new THREE.MeshStandardMaterial({
    color: 0x3b4736,
    roughness: 0.45,
    metalness: 0.65,
  });
  const launcher = tagHitbox(
    new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 2.25, 10), launcherMat),
    entityId,
    'spotter'
  );
  launcher.rotation.x = Math.PI / 2;
  launcher.position.set(0.54, 2.02, 0.28);
  group.add(launcher);
  hitboxes.push(launcher);

  const warhead = new THREE.Mesh(
    new THREE.ConeGeometry(0.24, 0.65, 8),
    new THREE.MeshStandardMaterial({ color: 0x4d5a3b, roughness: 0.5, metalness: 0.4 })
  );
  warhead.rotation.x = Math.PI / 2;
  warhead.position.set(0.54, 2.02, 1.62);
  group.add(warhead);

  const glint = new THREE.Mesh(
    new THREE.SphereGeometry(0.28, 10, 10),
    new THREE.MeshBasicMaterial({ color: 0xff2238, toneMapped: false })
  );
  glint.position.set(0.54, 2.12, 1.45);
  group.add(glint);

  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0.54, 2.02, 1.65);
  group.add(muzzlePoint);

  const laserGeo = new THREE.CylinderGeometry(0.055, 0.055, 1, 8);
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
    new THREE.SphereGeometry(0.24, 8, 8),
    new THREE.MeshBasicMaterial({ color: 0xff3b4e, toneMapped: false })
  );
  targetDot.position.set(0, 0, 1.0);
  targetDot.scale.set(1.0, 1.0, 0.02);
  laserBeam.add(targetDot);

  group.add(laserBeam);

  const setThermalHighlight = createThermalController(weakRecords);

  return {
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
  };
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

  return {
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
  };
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
 * Roadside Ambush Soldier behind a sandbag/concrete barricade with a bright
 * glowing ground warning flare, armored vest, tactical rifle, and visor glint.
 */
export function createRoadsideSoldierMesh(entityId: string): VehicleMeshHandle {
  const group = new THREE.Group();
  const hitboxes: THREE.Mesh[] = [];
  const weakRecords: WeakMatRecord[] = [];

  const sandbagMat = new THREE.MeshStandardMaterial({
    color: 0x7c6f5b,
    roughness: 0.92,
    metalness: 0.06,
  });
  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0x55585e,
    roughness: 0.85,
    metalness: 0.15,
  });
  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x2b2928,
    roughness: 0.65,
    metalness: 0.35,
    emissive: 0x3b1008,
    emissiveIntensity: 0.35,
  });
  weakRecords.push({
    mat: bodyMat,
    baseEmissive: 0x3b1008,
    baseIntensity: 0.35,
    thermalColor: 0xffaa00,
    thermalIntensity: 3.4,
  });

  const vestMat = new THREE.MeshStandardMaterial({
    color: 0x8f3020,
    roughness: 0.55,
    metalness: 0.35,
    emissive: 0x3a0c06,
    emissiveIntensity: 0.3,
  });
  weakRecords.push({
    mat: vestMat,
    baseEmissive: 0x3a0c06,
    baseIntensity: 0.3,
    thermalColor: 0xffc000,
    thermalIntensity: 3.4,
  });

  // Low concrete + sandbag cover barricade in front
  const barrier = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.72, 0.45), concreteMat);
  barrier.position.set(0, 0.36, 0.65);
  group.add(barrier);

  for (let i = -1; i <= 1; i++) {
    const bag = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.28, 0.36), sandbagMat);
    bag.position.set(i * 0.58, 0.86, 0.65);
    group.add(bag);
  }

  // Bright roadside warning flare next to barricade for high visibility
  const flareGlow = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 8, 8),
    new THREE.MeshBasicMaterial({ color: 0xff5a1f, toneMapped: false })
  );
  flareGlow.position.set(-0.92, 0.2, 0.95);
  group.add(flareGlow);

  // Armored trooper torso & helmet rising above cover
  const torso = tagHitbox(
    new THREE.Mesh(new THREE.BoxGeometry(0.88, 1.08, 0.62), bodyMat),
    entityId,
    'spotter'
  );
  torso.position.set(0, 1.32, 0);
  group.add(torso);
  hitboxes.push(torso);

  const vest = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.78, 0.68), vestMat);
  vest.position.set(0, 1.36, 0.02);
  group.add(vest);

  const head = tagHitbox(
    new THREE.Mesh(new THREE.SphereGeometry(0.36, 10, 10), bodyMat),
    entityId,
    'spotter'
  );
  head.position.set(0, 2.12, 0);
  group.add(head);
  hitboxes.push(head);

  // High-contrast glowing tactical visor glint
  const visor = new THREE.Mesh(
    new THREE.BoxGeometry(0.42, 0.16, 0.16),
    new THREE.MeshBasicMaterial({ color: 0xffb326, toneMapped: false })
  );
  visor.position.set(0, 2.14, 0.3);
  group.add(visor);

  // Assault rifle resting over sandbags
  const rifleMat = new THREE.MeshStandardMaterial({
    color: 0x222326,
    roughness: 0.4,
    metalness: 0.8,
  });
  const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, 1.35), rifleMat);
  rifle.position.set(0.36, 1.48, 0.58);
  group.add(rifle);

  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0.36, 1.48, 1.32);
  group.add(muzzlePoint);

  // Generous invisible collider shell for crisp counter-sniping
  addInvisibleCollider(
    group,
    new THREE.BoxGeometry(2.05, 2.55, 1.8),
    [0, 1.4, 0.1],
    entityId,
    'spotter',
    hitboxes
  );

  const setThermalHighlight = createThermalController(weakRecords);

  return {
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
  };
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

  return {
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
  };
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

  const setThermalHighlight = createThermalController(weakRecords);

  return {
    group,
    hitboxes,
    wheels: [],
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
  };
}
