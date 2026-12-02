import * as THREE from 'three';
import { MISSION_DISTANCE, SCENARIOS } from '../config';
import type { ScenarioId } from '../types';
import { getMilitaryArmorTextureSet, getSandstoneTextureSet } from './textures';

const WORLD_UP = new THREE.Vector3(0, 1, 0);

/**
 * Deterministic curved canyon highway spline spanning -200m to 3900m
 * (supports all 4 operations up to 3600m + dynamic road curvature).
 */
export class HighwaySpline {
  public readonly minDist = -200;
  public readonly maxDist = 3900;
  public missionDistance: number;
  public readonly roadWidth = 14;

  private curve!: THREE.CatmullRomCurve3;
  private totalLength = 0;
  private currentScenario: ScenarioId = 'canyon_dusk';
  private readonly _tmpPoint = new THREE.Vector3();
  private readonly _tmpTangent = new THREE.Vector3();
  private readonly _tmpRight = new THREE.Vector3();
  private tunnelGroup: THREE.Group | null = null;
  private beaconMeshes: THREE.Mesh[] = [];
  private beaconLights: THREE.PointLight[] = [];

  constructor(missionDistance = MISSION_DISTANCE) {
    this.missionDistance = missionDistance;
    this.buildCurve(1.0, 0);
  }

  private buildCurve(curvature: number, phaseShift: number): void {
    const controlPoints: THREE.Vector3[] = [];
    const step = 100;
    for (let s = this.minDist; s <= this.maxDist; s += step) {
      const x =
        (Math.sin(s * 0.0029 + phaseShift) * 58 +
          Math.sin(s * 0.0067 + 1.1 + phaseShift * 1.4) * 24 +
          Math.cos(s * 0.0014) * 18) *
        curvature;
      const y =
        Math.sin(s * 0.0042 + phaseShift * 0.5) * 4.5 +
        Math.cos(s * 0.0085 + 0.5) * 1.8;
      const z = -s;
      controlPoints.push(new THREE.Vector3(x, y, z));
    }

    this.curve = new THREE.CatmullRomCurve3(controlPoints, false, 'centripetal', 0.5);
    this.curve.arcLengthDivisions = 2100;
    this.totalLength = this.curve.getLength();
  }

  /**
   * Reconfigures mission distance, highway curvature, and repositions the Extraction Tunnel
   * for the selected operation scenario.
   */
  public setScenario(scenario: ScenarioId): void {
    const cfg = SCENARIOS[scenario] ?? SCENARIOS.canyon_dusk;
    this.currentScenario = cfg.id;
    this.missionDistance = cfg.distance;

    const phaseMap: Record<ScenarioId, number> = {
      canyon_dusk: 0,
      arctic_ridge: 1.25,
      night_corridor: 2.4,
      volcanic_caldera: 3.7,
    };
    this.buildCurve(cfg.roadCurvature, phaseMap[cfg.id] ?? 0);

    if (this.tunnelGroup) {
      this.positionTunnelGroup(this.tunnelGroup);
    }
  }

  public getScenario(): ScenarioId {
    return this.currentScenario;
  }

  private distToU(dist: number): number {
    const span = this.maxDist - this.minDist;
    const clamped = Math.max(this.minDist, Math.min(this.maxDist, dist));
    return (clamped - this.minDist) / span;
  }

  public getRoadWidth(): number {
    return this.roadWidth;
  }

  public getTotalLength(): number {
    return this.totalLength;
  }

  public getPointAt(dist: number, target = new THREE.Vector3()): THREE.Vector3 {
    const u = this.distToU(dist);
    return this.curve.getPointAt(u, target);
  }

  public getTangentAt(dist: number, target = new THREE.Vector3()): THREE.Vector3 {
    const u = this.distToU(dist);
    return this.curve.getTangentAt(u, target).normalize();
  }

  public getRightAt(dist: number, target = new THREE.Vector3()): THREE.Vector3 {
    const tangent = this.getTangentAt(dist, this._tmpTangent);
    target.crossVectors(tangent, WORLD_UP);
    if (target.lengthSq() < 1e-6) {
      target.set(1, 0, 0);
    } else {
      target.normalize();
    }
    return target;
  }

  public getCliffLedgePosition(
    dist: number,
    side: -1 | 1,
    target = new THREE.Vector3()
  ): THREE.Vector3 {
    const center = this.getPointAt(dist, this._tmpPoint);
    const right = this.getRightAt(dist, this._tmpRight);

    const wave = Math.sin(dist * 0.037) * 1.5;
    const lateralOffset = side === -1 ? -(25.5 + wave) : 23.0 + wave * 0.6;
    const heightOffset = side === -1 ? 15.0 + Math.cos(dist * 0.023) * 1.5 : 11.5;

    target.copy(center).addScaledVector(right, lateralOffset);
    target.y += heightOffset;
    return target;
  }

  public getOverwatchRailPosition(
    convoyDist: number,
    target = new THREE.Vector3()
  ): THREE.Vector3 {
    const railDist = Math.max(this.minDist + 10, convoyDist - 52);
    const base = this.getPointAt(railDist, this._tmpPoint);
    const right = this.getRightAt(railDist, this._tmpRight);

    target.copy(base).addScaledVector(right, 62);
    target.y += 54;
    return target;
  }

  private positionTunnelGroup(group: THREE.Group): void {
    const pos = this.getPointAt(this.missionDistance);
    const tangent = this.getTangentAt(this.missionDistance);
    group.position.copy(pos);
    const lookTarget = pos.clone().add(tangent);
    group.lookAt(lookTarget);
  }

  /**
   * Builds the fortified concrete & armored steel Extraction Tunnel portal at
   * `missionDistance` with PBR textures and bloom-ready amber/emerald beacons.
   */
  public createExtractionTunnel(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'extraction-tunnel';
    this.tunnelGroup = group;
    this.positionTunnelGroup(group);

    const armorTex = getMilitaryArmorTextureSet();
    const sandstoneTex = getSandstoneTextureSet();

    const concreteMat = new THREE.MeshStandardMaterial({
      map: armorTex.map,
      bumpMap: armorTex.bumpMap,
      bumpScale: 0.25,
      color: 0x7a7670,
      roughness: 0.85,
      metalness: 0.16,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      map: armorTex.map,
      roughnessMap: armorTex.roughnessMap,
      color: 0x3b4248,
      roughness: 0.52,
      metalness: 0.65,
    });
    const hazardMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0x92400e,
      emissiveIntensity: 0.65,
      roughness: 0.45,
      metalness: 0.2,
    });
    const interiorMat = new THREE.MeshBasicMaterial({
      color: 0x05070a,
    });

    const portalWidth = this.roadWidth + 4;
    const portalHeight = 11.5;
    const wallThickness = 4.4;
    const tunnelDepth = 44;

    const pillarGeo = new THREE.BoxGeometry(wallThickness, portalHeight + 3.2, tunnelDepth);
    const leftPillar = new THREE.Mesh(pillarGeo, concreteMat);
    leftPillar.position.set(
      -(portalWidth * 0.5 + wallThickness * 0.5),
      (portalHeight + 3.2) * 0.5,
      tunnelDepth * 0.5
    );
    leftPillar.castShadow = true;
    leftPillar.receiveShadow = true;
    group.add(leftPillar);

    const rightPillar = new THREE.Mesh(pillarGeo, concreteMat);
    rightPillar.position.set(
      portalWidth * 0.5 + wallThickness * 0.5,
      (portalHeight + 3.2) * 0.5,
      tunnelDepth * 0.5
    );
    rightPillar.castShadow = true;
    rightPillar.receiveShadow = true;
    group.add(rightPillar);

    const lintelGeo = new THREE.BoxGeometry(portalWidth + wallThickness * 2 + 14, 6.8, tunnelDepth);
    const lintel = new THREE.Mesh(lintelGeo, concreteMat);
    lintel.position.set(0, portalHeight + 3.4, tunnelDepth * 0.5);
    lintel.castShadow = true;
    lintel.receiveShadow = true;
    group.add(lintel);

    const brow = new THREE.Mesh(new THREE.BoxGeometry(portalWidth + 2.4, 1.5, 2.6), steelMat);
    brow.position.set(0, portalHeight - 0.25, 0.7);
    group.add(brow);

    const rockMat = new THREE.MeshStandardMaterial({
      map: sandstoneTex.map,
      bumpMap: sandstoneTex.bumpMap,
      bumpScale: 0.4,
      color: 0xb86e48,
      roughness: 0.94,
      metalness: 0.03,
      flatShading: true,
    });
    const mountainCap = new THREE.Mesh(new THREE.DodecahedronGeometry(28, 1), rockMat);
    mountainCap.scale.set(1.65, 0.72, 1.25);
    mountainCap.position.set(0, portalHeight + 17.5, tunnelDepth * 0.55);
    mountainCap.castShadow = true;
    mountainCap.receiveShadow = true;
    group.add(mountainCap);

    const stripe = new THREE.Mesh(new THREE.BoxGeometry(portalWidth, 0.7, 0.5), hazardMat);
    stripe.position.set(0, portalHeight + 1.3, -0.2);
    group.add(stripe);

    const safeStripMat = new THREE.MeshStandardMaterial({
      color: 0x34d399,
      emissive: 0x10b981,
      emissiveIntensity: 3.4,
      roughness: 0.2,
    });
    const safeStrip = new THREE.Mesh(new THREE.BoxGeometry(portalWidth * 0.6, 0.35, 0.35), safeStripMat);
    safeStrip.position.set(0, portalHeight + 2.4, -0.22);
    group.add(safeStrip);

    const voidBack = new THREE.Mesh(new THREE.PlaneGeometry(portalWidth, portalHeight), interiorMat);
    voidBack.position.set(0, portalHeight * 0.5, tunnelDepth - 1);
    voidBack.rotation.y = Math.PI;
    group.add(voidBack);

    const voidRoof = new THREE.Mesh(new THREE.PlaneGeometry(portalWidth, tunnelDepth), interiorMat);
    voidRoof.position.set(0, portalHeight - 0.1, tunnelDepth * 0.5);
    voidRoof.rotation.x = Math.PI * 0.5;
    group.add(voidRoof);

    this.beaconMeshes = [];
    this.beaconLights = [];

    const beaconGeo = new THREE.CylinderGeometry(0.55, 0.65, 1.25, 10);
    const beaconPositions: [number, number, number][] = [
      [-(portalWidth * 0.5 + 1.4), portalHeight + 1.9, -0.45],
      [portalWidth * 0.5 + 1.4, portalHeight + 1.9, -0.45],
      [-(portalWidth * 0.5 + 1.4), 4.4, -0.55],
      [portalWidth * 0.5 + 1.4, 4.4, -0.55],
    ];

    for (let i = 0; i < beaconPositions.length; i++) {
      const [bx, by, bz] = beaconPositions[i];
      const beaconMat = new THREE.MeshStandardMaterial({
        color: 0xffc864,
        emissive: 0xff8c1a,
        emissiveIntensity: 3.5,
        roughness: 0.2,
      });
      const mesh = new THREE.Mesh(beaconGeo, beaconMat);
      mesh.position.set(bx, by, bz);
      group.add(mesh);
      this.beaconMeshes.push(mesh);

      if (i < 2) {
        const light = new THREE.PointLight(0xff9b2e, 22, 52, 1.6);
        light.position.set(bx, by - 0.5, bz - 1.5);
        group.add(light);
        this.beaconLights.push(light);
      }
    }

    return group;
  }

  public updateBeacons(elapsedSeconds: number): void {
    const pulse = 0.55 + 0.45 * Math.sin(elapsedSeconds * 4.5);
    for (const mesh of this.beaconMeshes) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.emissiveIntensity = 1.8 + pulse * 2.8;
    }
    for (const light of this.beaconLights) {
      light.intensity = 12 + pulse * 16;
    }
  }
}
