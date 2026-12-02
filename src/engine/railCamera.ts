import * as THREE from 'three';
import {
  BREATH_MAX,
  BREATH_RECOVERY_PENALTY,
  DEFAULT_SENSITIVITY,
  FOV_UNSCOPED,
  RIFLES,
} from '../config';
import type { RifleConfig, RifleId } from '../types';
import { HighwaySpline } from './highway';

export interface OverwatchCameraInput {
  scoped: boolean;
  zoomLevel: 1 | 4 | 8;
  holdingBreath: boolean;
  sensitivity?: number;
  lookDeltaX?: number;
  lookDeltaY?: number;
  boltCycleProgress?: number; // 0..1 while bolt-action / semi-auto cycling is active
}

export interface BreathState {
  breathRatio: number; // 0..1
  holdingBreath: boolean;
  breathExhausted: boolean;
}

const MIN_PITCH = THREE.MathUtils.degToRad(-76);
const MAX_PITCH = THREE.MathUtils.degToRad(34);
const BASE_MOUSE_RAD_PER_PX = 0.0022;

interface RifleModelVariant {
  group: THREE.Group;
  boltPivot: THREE.Group;
}

interface SniperViewmodelHandle {
  root: THREE.Group;
  variants: Record<RifleId, RifleModelVariant>;
  basePos: THREE.Vector3;
}

function createSharedRifleMaterials() {
  return {
    matteGunmetal: new THREE.MeshStandardMaterial({
      color: 0x1d2229,
      roughness: 0.34,
      metalness: 0.84,
      envMapIntensity: 1.35,
    }),
    receiver: new THREE.MeshStandardMaterial({
      color: 0x262c34,
      roughness: 0.44,
      metalness: 0.72,
      envMapIntensity: 1.25,
    }),
    chassisTan: new THREE.MeshStandardMaterial({
      color: 0x5c5346,
      roughness: 0.64,
      metalness: 0.28,
    }),
    oliveChassis: new THREE.MeshStandardMaterial({
      color: 0x485445,
      roughness: 0.62,
      metalness: 0.32,
    }),
    heavySteel: new THREE.MeshStandardMaterial({
      color: 0x2f353d,
      roughness: 0.38,
      metalness: 0.86,
      envMapIntensity: 1.45,
    }),
    chromeSteel: new THREE.MeshStandardMaterial({
      color: 0xd0d8e0,
      roughness: 0.14,
      metalness: 0.96,
      envMapIntensity: 1.8,
    }),
    ventDark: new THREE.MeshStandardMaterial({
      color: 0x0d1014,
      roughness: 0.7,
      metalness: 0.5,
    }),
    lens: new THREE.MeshStandardMaterial({
      color: 0x164e63,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.55,
      roughness: 0.06,
      metalness: 0.92,
      envMapIntensity: 1.8,
    }),
  };
}

function buildM24Variant(mats: ReturnType<typeof createSharedRifleMaterials>): RifleModelVariant {
  const g = new THREE.Group();

  const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.068, 0.34), mats.receiver);
  receiver.position.set(0, 0, -0.04);
  g.add(receiver);

  const lowerChassis = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.042, 0.44), mats.chassisTan);
  lowerChassis.position.set(0, -0.042, -0.10);
  g.add(lowerChassis);

  const stock = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.065, 0.24), mats.chassisTan);
  stock.position.set(0, -0.032, 0.22);
  g.add(stock);

  const cheekRest = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.026, 0.14), mats.receiver);
  cheekRest.position.set(0, 0.012, 0.21);
  g.add(cheekRest);

  const mag = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.09, 0.085), mats.matteGunmetal);
  mag.position.set(0, -0.095, -0.07);
  mag.rotation.x = 0.08;
  g.add(mag);

  const handguard = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.034, 0.32, 8), mats.chassisTan);
  handguard.rotation.x = Math.PI * 0.5;
  handguard.position.set(0, -0.005, -0.34);
  g.add(handguard);

  const rail = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.01, 0.48), mats.matteGunmetal);
  rail.position.set(0, 0.038, -0.18);
  g.add(rail);

  const toothGeo = new THREE.BoxGeometry(0.03, 0.007, 0.011);
  for (let z = 0.04; z >= -0.4; z -= 0.028) {
    const tooth = new THREE.Mesh(toothGeo, mats.receiver);
    tooth.position.set(0, 0.045, z);
    g.add(tooth);
  }

  // Fluted heavy barrel + vented suppressor
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.017, 0.48, 12), mats.matteGunmetal);
  barrel.rotation.x = Math.PI * 0.5;
  barrel.position.set(0, 0.004, -0.58);
  g.add(barrel);

  const suppressor = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.25, 14), mats.receiver);
  suppressor.rotation.x = Math.PI * 0.5;
  suppressor.position.set(0, 0.004, -0.885);
  g.add(suppressor);

  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.0265, 0.0265, 0.022, 14), mats.chromeSteel);
  collar.rotation.x = Math.PI * 0.5;
  collar.position.set(0, 0.004, -0.77);
  g.add(collar);

  const ventRingGeo = new THREE.CylinderGeometry(0.0252, 0.0252, 0.01, 14);
  ventRingGeo.rotateX(Math.PI * 0.5);
  for (const vz of [-0.82, -0.87, -0.92, -0.97]) {
    const ring = new THREE.Mesh(ventRingGeo, mats.ventDark);
    ring.position.set(0, 0.004, vz);
    g.add(ring);
  }

  // Standard 4x/8x scope
  const scopeTube = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.28, 14), mats.matteGunmetal);
  scopeTube.rotation.x = Math.PI * 0.5;
  scopeTube.position.set(0, 0.078, -0.09);
  g.add(scopeTube);

  const objective = new THREE.Mesh(new THREE.CylinderGeometry(0.031, 0.021, 0.11, 14), mats.matteGunmetal);
  objective.rotation.x = Math.PI * 0.5;
  objective.position.set(0, 0.078, -0.26);
  g.add(objective);

  const eyepiece = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.021, 0.08, 14), mats.matteGunmetal);
  eyepiece.rotation.x = Math.PI * 0.5;
  eyepiece.position.set(0, 0.078, 0.07);
  g.add(eyepiece);

  const rearLens = new THREE.Mesh(new THREE.CircleGeometry(0.021, 14), mats.lens);
  rearLens.position.set(0, 0.078, 0.111);
  g.add(rearLens);

  const elevTurret = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.013, 0.024, 10), mats.receiver);
  elevTurret.position.set(0, 0.104, -0.09);
  g.add(elevTurret);

  const boltPivot = new THREE.Group();
  boltPivot.position.set(0, 0.012, 0.04);
  const boltBody = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.125, 10), mats.chromeSteel);
  boltBody.rotation.x = Math.PI * 0.5;
  boltPivot.add(boltBody);
  const boltArm = new THREE.Mesh(new THREE.CylinderGeometry(0.0055, 0.0055, 0.058, 8), mats.chromeSteel);
  boltArm.rotation.z = Math.PI * 0.5;
  boltArm.position.set(0.034, -0.006, 0.02);
  boltPivot.add(boltArm);
  const boltKnob = new THREE.Mesh(new THREE.SphereGeometry(0.013, 10, 8), mats.chromeSteel);
  boltKnob.position.set(0.063, -0.012, 0.02);
  boltPivot.add(boltKnob);
  g.add(boltPivot);

  return { group: g, boltPivot };
}

/**
 * MK-14 EBR DMR: tactical olive-tan/black semi-auto designated marksman rifle with
 * quad-rail handguard, angled flash-hider compensator, compact 3x/6x optic, and extended 10-round mag.
 */
function buildMk14Variant(mats: ReturnType<typeof createSharedRifleMaterials>): RifleModelVariant {
  const g = new THREE.Group();

  const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.07, 0.36), mats.oliveChassis);
  receiver.position.set(0, -0.004, -0.05);
  g.add(receiver);

  const upperRail = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.016, 0.54), mats.matteGunmetal);
  upperRail.position.set(0, 0.038, -0.18);
  g.add(upperRail);

  // Collapsible tactical DMR stock
  const stockTube = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.24, 10), mats.matteGunmetal);
  stockTube.rotation.x = Math.PI * 0.5;
  stockTube.position.set(0, -0.018, 0.22);
  g.add(stockTube);

  const cheek = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.032, 0.14), mats.oliveChassis);
  cheek.position.set(0, 0.01, 0.22);
  g.add(cheek);

  // Extended 10-round curved box magazine
  const mag = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.155, 0.088), mats.matteGunmetal);
  mag.position.set(0, -0.115, -0.09);
  mag.rotation.x = 0.16;
  g.add(mag);

  // Quad-rail tactical handguard with cooling vents
  const handguard = new THREE.Mesh(new THREE.BoxGeometry(0.064, 0.062, 0.34), mats.matteGunmetal);
  handguard.position.set(0, -0.004, -0.35);
  g.add(handguard);

  const sidePanel = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.03, 0.26), mats.oliveChassis);
  sidePanel.position.set(0, -0.004, -0.35);
  g.add(sidePanel);

  // Shorter marksman barrel + slotted flash-hider compensator
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.016, 0.32, 12), mats.matteGunmetal);
  barrel.rotation.x = Math.PI * 0.5;
  barrel.position.set(0, 0.004, -0.62);
  g.add(barrel);

  const flashHider = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.016, 0.09, 8), mats.heavySteel);
  flashHider.rotation.x = Math.PI * 0.5;
  flashHider.position.set(0, 0.004, -0.80);
  g.add(flashHider);

  // Compact low-profile 3x/6x DMR optic
  const scopeTube = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.24, 14), mats.matteGunmetal);
  scopeTube.rotation.x = Math.PI * 0.5;
  scopeTube.position.set(0, 0.076, -0.08);
  g.add(scopeTube);

  const frontBell = new THREE.Mesh(new THREE.CylinderGeometry(0.027, 0.022, 0.07, 14), mats.oliveChassis);
  frontBell.rotation.x = Math.PI * 0.5;
  frontBell.position.set(0, 0.076, -0.22);
  g.add(frontBell);

  const rearLens = new THREE.Mesh(new THREE.CircleGeometry(0.02, 14), mats.lens);
  rearLens.position.set(0, 0.076, 0.042);
  g.add(rearLens);

  // Side-mounted reciprocating semi-auto charging handle
  const boltPivot = new THREE.Group();
  boltPivot.position.set(0.034, 0.01, -0.04);
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.014, 0.024), mats.chromeSteel);
  boltPivot.add(handle);
  g.add(boltPivot);

  return { group: g, boltPivot };
}

/**
 * M82A1 .50 BMG Anti-Materiel Rifle: heavy boxy steel chassis, massive long fluted barrel,
 * iconic rectangular twin-baffle arrowhead muzzle brake, oversized 6x/12x optic & .50 cal mag.
 */
function buildM82Variant(mats: ReturnType<typeof createSharedRifleMaterials>): RifleModelVariant {
  const g = new THREE.Group();

  // Heavy boxy upper & lower anti-materiel receiver
  const upperRec = new THREE.Mesh(new THREE.BoxGeometry(0.074, 0.076, 0.54), mats.heavySteel);
  upperRec.position.set(0, 0.002, -0.14);
  g.add(upperRec);

  const lowerRec = new THREE.Mesh(new THREE.BoxGeometry(0.066, 0.048, 0.42), mats.matteGunmetal);
  lowerRec.position.set(0, -0.05, -0.06);
  g.add(lowerRec);

  // Heavy recoil-pad buttstock
  const stock = new THREE.Mesh(new THREE.BoxGeometry(0.064, 0.085, 0.24), mats.heavySteel);
  stock.position.set(0, -0.018, 0.22);
  g.add(stock);

  // Oversized .50 BMG box magazine
  const mag = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.13, 0.145), mats.matteGunmetal);
  mag.position.set(0, -0.115, -0.14);
  g.add(mag);

  // Full-length heavy Picatinny rail
  const rail = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.014, 0.58), mats.matteGunmetal);
  rail.position.set(0, 0.046, -0.16);
  g.add(rail);

  // Massive long heavy barrel
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.025, 0.66, 14), mats.heavySteel);
  barrel.rotation.x = Math.PI * 0.5;
  barrel.position.set(0, 0.008, -0.72);
  g.add(barrel);

  // Iconic M82 rectangular twin-baffle arrowhead muzzle brake
  const brakeCore = new THREE.Mesh(new THREE.BoxGeometry(0.092, 0.046, 0.13), mats.matteGunmetal);
  brakeCore.position.set(0, 0.008, -1.08);
  g.add(brakeCore);

  for (const bz of [-1.045, -1.105]) {
    const bafflePort = new THREE.Mesh(new THREE.BoxGeometry(0.098, 0.026, 0.028), mats.ventDark);
    bafflePort.position.set(0, 0.008, bz);
    g.add(bafflePort);
  }

  // Oversized long-range 6x/12x telescopic optic
  const scopeTube = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.36, 16), mats.matteGunmetal);
  scopeTube.rotation.x = Math.PI * 0.5;
  scopeTube.position.set(0, 0.094, -0.12);
  g.add(scopeTube);

  const hugeObjective = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.025, 0.15, 16), mats.matteGunmetal);
  hugeObjective.rotation.x = Math.PI * 0.5;
  hugeObjective.position.set(0, 0.094, -0.35);
  g.add(hugeObjective);

  const rearLens = new THREE.Mesh(new THREE.CircleGeometry(0.024, 16), mats.lens);
  rearLens.position.set(0, 0.094, 0.062);
  g.add(rearLens);

  const elevTurret = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.016, 0.032, 12), mats.chromeSteel);
  elevTurret.position.set(0, 0.124, -0.12);
  g.add(elevTurret);

  // Heavy side bolt handle
  const boltPivot = new THREE.Group();
  boltPivot.position.set(0.038, 0.01, 0.02);
  const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.06, 10), mats.chromeSteel);
  handle.rotation.z = Math.PI * 0.5;
  handle.position.set(0.025, 0, 0);
  boltPivot.add(handle);
  g.add(boltPivot);

  return { group: g, boltPivot };
}

function createSniperRifleViewmodel(): SniperViewmodelHandle {
  const root = new THREE.Group();
  root.name = 'sniper-viewmodel';

  const mats = createSharedRifleMaterials();
  const variants: Record<RifleId, RifleModelVariant> = {
    m24_tactical: buildM24Variant(mats),
    mk14_dmr: buildMk14Variant(mats),
    m82_antimateriel: buildM82Variant(mats),
  };

  variants.m24_tactical.group.visible = true;
  variants.mk14_dmr.group.visible = false;
  variants.m82_antimateriel.group.visible = false;

  root.add(variants.m24_tactical.group);
  root.add(variants.mk14_dmr.group);
  root.add(variants.m82_antimateriel.group);

  const basePos = new THREE.Vector3(0.24, -0.22, -0.44);
  root.position.copy(basePos);
  root.rotation.set(0.02, -0.06, 0.01);

  return { root, variants, basePos };
}

/**
 * Elevated overwatch rail sniper camera with 3 selectable 3D sniper rifle viewmodels,
 * rifle-specific zoom FOVs / accuracy / recoil, 100% gyro-stabilized scoped turret
 * compensation, 2800m far plane, and explosion shockwave micro-shake.
 */
export class OverwatchCamera {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly highway: HighwaySpline;
  private readonly viewmodel: SniperViewmodelHandle;
  private activeRifle: RifleConfig = RIFLES.m24_tactical;

  private yaw = 0;
  private pitch = -0.45;
  private currentFov = FOV_UNSCOPED;
  private zoomStep: 1 | 4 | 8 = 1;

  private swayTime = 0;
  private breathRemaining = BREATH_MAX;
  private isHoldingBreath = false;
  private breathExhausted = false;
  private exhaustionTimer = 0;
  private swayBlend = 1.0;

  private recoilPitch = 0;
  private recoilYaw = 0;
  private recoilVelPitch = 0;
  private recoilVelYaw = 0;
  private viewmodelRecoilKick = 0;
  private shakeX = 0;
  private shakeY = 0;
  private shakeDecay = 0;
  private explosionShake = 0;
  private explosionShakePhase = 0;

  private lastCurveHeading = 0;
  private hasInitialized = false;

  private readonly _targetPos = new THREE.Vector3();
  private readonly _prevPos = new THREE.Vector3();
  private readonly _convoyCenter = new THREE.Vector3();
  private readonly _baseForward = new THREE.Vector3();
  private readonly _aimPoint = new THREE.Vector3();
  private readonly _stabDir = new THREE.Vector3();
  private readonly _lookTarget = new THREE.Vector3();
  private readonly _tangent = new THREE.Vector3();
  private readonly _euler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(highway: HighwaySpline, aspect = window.innerWidth / Math.max(1, window.innerHeight)) {
    this.highway = highway;
    // Far plane 2800m so 1500m-1800m long-range targets & horizon silhouettes render cleanly
    this.camera = new THREE.PerspectiveCamera(FOV_UNSCOPED, aspect, 0.1, 2800);
    this.viewmodel = createSniperRifleViewmodel();
    this.camera.add(this.viewmodel.root);
    this.reset(0);
  }

  /**
   * Switches active sniper rifle profile: updates zoom FOVs (fovMid / fovHigh),
   * sway & recoil multipliers, and swaps the visible 3D rifle viewmodel silhouette.
   */
  public setRifle(rifle: RifleConfig): void {
    this.activeRifle = rifle;
    for (const id of Object.keys(this.viewmodel.variants) as RifleId[]) {
      this.viewmodel.variants[id].group.visible = id === rifle.id;
    }
  }

  public getRifle(): RifleConfig {
    return this.activeRifle;
  }

  public getCamera(): THREE.PerspectiveCamera {
    return this.camera;
  }

  public getFov(): number {
    return this.currentFov;
  }

  public setZoomStep(level: 1 | 4 | 8): void {
    this.zoomStep = level;
  }

  public getZoomStep(): 1 | 4 | 8 {
    return this.zoomStep;
  }

  public setAspect(aspect: number): void {
    if (!Number.isFinite(aspect) || aspect <= 0) return;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  public getBreathState(): BreathState {
    return {
      breathRatio: Math.max(0, Math.min(1, this.breathRemaining / BREATH_MAX)),
      holdingBreath: this.isHoldingBreath,
      breathExhausted: this.breathExhausted,
    };
  }

  public getShakeOffset(): { x: number; y: number } {
    return { x: this.shakeX, y: this.shakeY };
  }

  public applyLookDelta(dx: number, dy: number, sensitivity = DEFAULT_SENSITIVITY): void {
    const fovScale =
      Math.tan(THREE.MathUtils.degToRad(this.currentFov * 0.5)) /
      Math.tan(THREE.MathUtils.degToRad(FOV_UNSCOPED * 0.5));
    const scale = BASE_MOUSE_RAD_PER_PX * sensitivity * fovScale;

    this.yaw -= dx * scale;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * scale, MIN_PITCH, MAX_PITCH);
  }

  public applyRecoil(strength = 1.0): void {
    const rMult = this.activeRifle.recoilMult;
    const zoomFactor = this.currentFov < 25 ? 0.42 : 1.0;
    this.recoilVelPitch += 0.038 * strength * rMult * zoomFactor;
    this.recoilVelYaw += (Math.random() - 0.5) * 0.013 * strength * rMult * zoomFactor;
    this.viewmodelRecoilKick = Math.min(1.2, this.viewmodelRecoilKick + 0.8 * strength * rMult);
    this.shakeDecay = Math.max(this.shakeDecay, 0.9 * rMult);
  }

  public applyExplosionShake(intensity: number): void {
    const clamped = THREE.MathUtils.clamp(intensity, 0, 1.5);
    if (clamped <= 0.01) return;
    this.explosionShake = Math.min(1.5, Math.max(this.explosionShake, clamped));
    this.shakeDecay = Math.min(1.4, Math.max(this.shakeDecay, clamped * 0.9));
  }

  public getAimRay(target = new THREE.Ray()): THREE.Ray {
    target.origin.copy(this.camera.position);
    this.camera.getWorldDirection(target.direction);
    return target;
  }

  public reset(convoyDist = 0): void {
    this.highway.getOverwatchRailPosition(convoyDist, this._targetPos);
    this.camera.position.copy(this._targetPos);

    this.highway.getPointAt(convoyDist + 16, this._lookTarget);
    this._lookTarget.y += 1.5;

    const dir = this._lookTarget.clone().sub(this.camera.position).normalize();
    this.yaw = Math.atan2(-dir.x, -dir.z);
    this.pitch = THREE.MathUtils.clamp(
      Math.asin(THREE.MathUtils.clamp(dir.y, -0.99, 0.99)),
      MIN_PITCH,
      MAX_PITCH
    );

    this.highway.getTangentAt(convoyDist, this._tangent);
    this.lastCurveHeading = Math.atan2(-this._tangent.x, -this._tangent.z);
    this.hasInitialized = true;

    this.zoomStep = 1;
    this.currentFov = FOV_UNSCOPED;
    this.camera.fov = this.currentFov;
    this.camera.updateProjectionMatrix();

    this.swayTime = 0;
    this.breathRemaining = BREATH_MAX;
    this.isHoldingBreath = false;
    this.breathExhausted = false;
    this.exhaustionTimer = 0;
    this.swayBlend = 1.0;

    this.recoilPitch = 0;
    this.recoilYaw = 0;
    this.recoilVelPitch = 0;
    this.recoilVelYaw = 0;
    this.viewmodelRecoilKick = 0;
    this.shakeX = 0;
    this.shakeY = 0;
    this.shakeDecay = 0;
    this.explosionShake = 0;
    this.explosionShakePhase = 0;

    this.viewmodel.root.visible = true;
    this.viewmodel.root.position.copy(this.viewmodel.basePos);
    this.viewmodel.variants.m24_tactical.boltPivot.position.set(0, 0.012, 0.04);
    this.viewmodel.variants.m24_tactical.boltPivot.rotation.set(0, 0, 0);

    this._euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(this._euler);
  }

  public update(dt: number, convoyDist: number, inputState: OverwatchCameraInput): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);

    if (inputState.lookDeltaX || inputState.lookDeltaY) {
      this.applyLookDelta(
        inputState.lookDeltaX ?? 0,
        inputState.lookDeltaY ?? 0,
        inputState.sensitivity ?? DEFAULT_SENSITIVITY
      );
    }

    // 1. Track elevated overwatch rail with gyro-stabilized turret compensation
    this._prevPos.copy(this.camera.position);

    this._euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this._baseForward.set(0, 0, -1).applyEuler(this._euler).normalize();
    this.highway.getPointAt(convoyDist, this._convoyCenter);

    let focusDist = 140;
    if (this._baseForward.y < -0.05) {
      const targetPlaneY = this._convoyCenter.y + 2.0;
      const tPlane = (targetPlaneY - this._prevPos.y) / this._baseForward.y;
      if (Number.isFinite(tPlane) && tPlane > 0) {
        focusDist = THREE.MathUtils.clamp(tPlane, 45, 320);
      }
    }
    this._aimPoint.copy(this._prevPos).addScaledVector(this._baseForward, focusDist);

    this.highway.getOverwatchRailPosition(convoyDist, this._targetPos);
    const posLerp = 1 - Math.exp(-5.5 * safeDt);
    this.camera.position.lerp(this._targetPos, posLerp);

    this.highway.getTangentAt(convoyDist, this._tangent);
    const heading = Math.atan2(-this._tangent.x, -this._tangent.z);

    if (inputState.scoped) {
      this._stabDir.copy(this._aimPoint).sub(this.camera.position);
      if (this._stabDir.lengthSq() > 1e-4) {
        this._stabDir.normalize();
        this.yaw = Math.atan2(-this._stabDir.x, -this._stabDir.z);
        this.pitch = THREE.MathUtils.clamp(
          Math.asin(THREE.MathUtils.clamp(this._stabDir.y, -0.99, 0.99)),
          MIN_PITCH,
          MAX_PITCH
        );
      }
    } else if (this.hasInitialized) {
      let deltaHeading = heading - this.lastCurveHeading;
      while (deltaHeading > Math.PI) deltaHeading -= Math.PI * 2;
      while (deltaHeading < -Math.PI) deltaHeading += Math.PI * 2;
      this.yaw += deltaHeading * 0.55;
    }
    this.lastCurveHeading = heading;
    this.hasInitialized = true;

    // 2. Smooth rifle-specific FOV interpolation (unscoped / fovMid / fovHigh)
    this.zoomStep = inputState.scoped ? (inputState.zoomLevel === 8 ? 8 : 4) : 1;
    let targetFov = FOV_UNSCOPED;
    if (inputState.scoped) {
      targetFov = inputState.zoomLevel === 8 ? this.activeRifle.fovHigh : this.activeRifle.fovMid;
    }
    const fovLerp = 1 - Math.exp(-14.0 * safeDt);
    if (Math.abs(this.currentFov - targetFov) > 0.01) {
      this.currentFov = THREE.MathUtils.lerp(this.currentFov, targetFov, fovLerp);
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    // 3. Breath-hold stamina & exhaustion penalty
    const wantsHold = inputState.holdingBreath && inputState.scoped;
    if (this.breathExhausted) {
      this.isHoldingBreath = false;
      this.exhaustionTimer -= safeDt;
      if (this.exhaustionTimer <= 0) {
        this.breathExhausted = false;
        this.exhaustionTimer = 0;
        this.breathRemaining = BREATH_MAX * 0.35;
      }
    } else if (wantsHold && this.breathRemaining > 0) {
      this.isHoldingBreath = true;
      this.breathRemaining = Math.max(0, this.breathRemaining - safeDt);
      if (this.breathRemaining <= 0.001) {
        this.breathRemaining = 0;
        this.isHoldingBreath = false;
        this.breathExhausted = true;
        this.exhaustionTimer = BREATH_RECOVERY_PENALTY;
      }
    } else {
      this.isHoldingBreath = false;
      this.breathRemaining = Math.min(BREATH_MAX, this.breathRemaining + safeDt * 1.15);
    }

    // 4. Rifle-scaled breathing sway (Shift locks to 0.0 rock-steady)
    this.swayTime += safeDt;
    const targetSwayScale = this.breathExhausted ? 1.6 : this.isHoldingBreath ? 0.0 : 1.0;
    this.swayBlend = THREE.MathUtils.lerp(
      this.swayBlend,
      targetSwayScale,
      1 - Math.exp(-10.0 * safeDt)
    );

    const rifleSway = this.activeRifle.swayMult;
    const scopedSwayAmp =
      (inputState.scoped ? (inputState.zoomLevel === 8 ? 0.00052 : 0.00082) : 0.0002) * rifleSway;
    const swayYaw = Math.sin(this.swayTime * 1.18) * scopedSwayAmp * this.swayBlend;
    const swayPitch = Math.sin(this.swayTime * 2.36) * scopedSwayAmp * 0.6 * this.swayBlend;

    // 5. Critically damped recoil recovery + explosion shockwave micro-shake
    const springK = 88;
    const damping = 16.5;
    const accPitch = -springK * this.recoilPitch - damping * this.recoilVelPitch;
    const accYaw = -springK * this.recoilYaw - damping * this.recoilVelYaw;
    this.recoilVelPitch += accPitch * safeDt;
    this.recoilVelYaw += accYaw * safeDt;
    this.recoilPitch += this.recoilVelPitch * safeDt;
    this.recoilYaw += this.recoilVelYaw * safeDt;
    this.viewmodelRecoilKick = Math.max(0, this.viewmodelRecoilKick - safeDt * 4.8);

    let blastPitch = 0;
    let blastYaw = 0;
    let blastRoll = 0;
    if (this.explosionShake > 0.002) {
      this.explosionShakePhase += safeDt * 42;
      this.explosionShake = Math.max(0, this.explosionShake - safeDt * 2.8);
      const env = this.explosionShake * this.explosionShake;
      const fovAtten = inputState.scoped ? 0.25 : 1.0;
      blastPitch = Math.sin(this.explosionShakePhase * 1.1) * 0.012 * env * fovAtten;
      blastYaw = Math.cos(this.explosionShakePhase * 1.45) * 0.010 * env * fovAtten;
      blastRoll = Math.sin(this.explosionShakePhase * 0.85) * 0.016 * env * fovAtten;
    }

    if (this.shakeDecay > 0.001) {
      this.shakeDecay = Math.max(0, this.shakeDecay - safeDt * 4.8);
      const amp = this.shakeDecay * this.shakeDecay * 14;
      this.shakeX = (Math.random() - 0.5) * 2 * amp;
      this.shakeY = -Math.abs(Math.random()) * amp * 1.25;
    } else {
      this.shakeX = 0;
      this.shakeY = 0;
    }

    // 6. Animate active 3D Sniper Rifle Viewmodel (visible when unscoped)
    const showRifle = !inputState.scoped && this.currentFov > 36;
    this.viewmodel.root.visible = showRifle;
    if (showRifle) {
      const vmSwayX = Math.sin(this.swayTime * 1.18) * 0.0045 * this.swayBlend;
      const vmSwayY = Math.sin(this.swayTime * 2.36) * 0.003 * this.swayBlend;
      const kickZ = this.viewmodelRecoilKick * 0.072;
      const kickPitch = this.viewmodelRecoilKick * 0.13;

      const boltP = THREE.MathUtils.clamp(inputState.boltCycleProgress ?? 0, 0, 1);
      const cycling = boltP > 0.001 && boltP < 0.999;
      const isSemi = this.activeRifle.semiAuto;
      const cycleRoll = cycling && !isSemi ? Math.sin(boltP * Math.PI) * 0.13 : 0;

      this.viewmodel.root.position.set(
        this.viewmodel.basePos.x + vmSwayX,
        this.viewmodel.basePos.y + vmSwayY - (cycling && !isSemi ? Math.sin(boltP * Math.PI) * 0.012 : 0),
        this.viewmodel.basePos.z + kickZ
      );
      this.viewmodel.root.rotation.set(0.02 + kickPitch, -0.06, 0.01 + cycleRoll);

      const activeVariant = this.viewmodel.variants[this.activeRifle.id];
      if (activeVariant) {
        if (isSemi) {
          const slideBack = cycling ? Math.sin(boltP * Math.PI) * 0.055 : 0;
          activeVariant.boltPivot.position.z = -0.04 + slideBack;
        } else {
          let boltLift = 0;
          let boltBack = 0;
          if (cycling) {
            if (boltP < 0.22) {
              boltLift = boltP / 0.22;
            } else if (boltP < 0.52) {
              boltLift = 1;
              boltBack = (boltP - 0.22) / 0.3;
            } else if (boltP < 0.80) {
              boltLift = 1;
              boltBack = 1 - (boltP - 0.52) / 0.28;
            } else {
              boltLift = 1 - (boltP - 0.80) / 0.2;
            }
          }
          const baseZ = this.activeRifle.id === 'm82_antimateriel' ? 0.02 : 0.04;
          activeVariant.boltPivot.rotation.z = boltLift * 1.15;
          activeVariant.boltPivot.position.z = baseZ + boltBack * 0.085;
        }
      }
    }

    const finalPitch = THREE.MathUtils.clamp(
      this.pitch + swayPitch + this.recoilPitch + blastPitch,
      MIN_PITCH,
      MAX_PITCH
    );
    const finalYaw = this.yaw + swayYaw + this.recoilYaw + blastYaw;
    this._euler.set(finalPitch, finalYaw, blastRoll, 'YXZ');
    this.camera.quaternion.setFromEuler(this._euler);
  }
}
