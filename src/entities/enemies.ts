import * as THREE from 'three';
import {
  CONVOY_SPEED,
  RIFLES,
  SCENARIOS,
  SCORE_CHASSIS_KILL,
  SCORE_SPOTTER_KILL,
  SCORE_WEAKPOINT_BONUS,
} from '../config';
import type {
  ConvoyVehicleStatus,
  HitMarkerEvent,
  HitZone,
  LeadPipScreenPos,
  RifleConfig,
  ScenarioConfig,
  ThreatIndicator,
} from '../types';
import type { ParticleSystem } from '../combat/particles';
import type { WreckManager } from '../combat/wrecks';
import {
  getRoadblockDistancesForScenario,
  type HighwaySplineLike,
} from './hazards';
import {
  createBarricadeChicaneMesh,
  createDuneTechnicalMesh,
  createInterceptorMesh,
  createMissileLauncherMesh,
  createRoadblockRigMesh,
  createRoadsideSoldierMesh,
  createRpgSpotterMesh,
  type VehicleMeshHandle,
} from './vehicleMesh';

export interface ConvoyTargetLike {
  getDistance(): number;
  getSpeed(): number;
  getCommandRigPosition(): THREE.Vector3;
  getVehiclePosition?(role: 'vanguard' | 'command' | 'rearguard'): THREE.Vector3 | null;
  getStatuses?(): ConvoyVehicleStatus[];
  damageVehicle(role: 'vanguard' | 'command' | 'rearguard', amount: number): unknown;
}

export type EnemyType =
  | 'technical'
  | 'interceptor'
  | 'roadblock'
  | 'spotter'
  | 'soldier'
  | 'atgm';

export interface EnemyHitResult {
  hit: boolean;
  hitMarker?: HitMarkerEvent;
  killed: boolean;
  weakPoint: boolean;
  enemyType?: EnemyType;
  tireBlown?: boolean;
  explosionAt?: THREE.Vector3;
}

export interface EnemyEventCallbacks {
  onHitMarker?: (evt: HitMarkerEvent) => void;
  onScore?: (points: number, isWeakPointKill: boolean, enemyType: EnemyType) => void;
  onExplosion?: (position: THREE.Vector3, distanceFromCamera: number) => void;
  onTireBlowout?: () => void;
  onRpgLockWarning?: (urgency: number) => void;
  onMissileLockWarning?: (urgency: number) => void;
  onPileup?: () => void;
  onEnemyFire?: (position: THREE.Vector3) => void;
}

type MeshPoolKey =
  | 'technical'
  | 'interceptor'
  | 'roadblock'
  | 'chicane'
  | 'spotter'
  | 'soldier'
  | 'atgm';

interface EnemyEntity {
  id: string;
  type: EnemyType;
  poolKey: MeshPoolKey;
  alive: boolean;
  hp: number;
  maxHp: number;
  dist: number;
  laneOffset: number;
  targetLaneOffset: number;
  speed: number;
  baseSpeed: number;
  position: THREE.Vector3;
  prevPosition: THREE.Vector3;
  velocity: THREE.Vector3;
  yaw: number;
  handle: VehicleMeshHandle;

  // Weak-point / status flags
  tireBlown: boolean;
  blownWheelIndex: number;
  swerveTimer: number;
  swerveDir: number;
  gunnerAlive: boolean;
  burning: boolean;
  burnTimer: number;
  burnEmitTimer: number;
  dustEmitTimer: number;
  sparkEmitTimer: number;
  hitJoltTimer: number;
  hitJoltSign: number;
  hitFlashTimer: number;

  // Combat / AI timers
  fireTimer: number;
  burstRemaining: number;
  ramCooldown: number;
  lockTimer: number;
  lockDuration: number;
  rpgCooldown: number;
  rpgWarningCooldown: number;
  side: -1 | 1;
}

interface ActiveRocket {
  id: string;
  isAtgm: boolean;
  damage: number;
  mesh: THREE.Group;
  hitbox?: THREE.Mesh;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  targetRole: 'command' | 'vanguard' | 'rearguard';
  age: number;
  maxAge: number;
  smokeTimer: number;
}

const BURN_TO_DETONATE_SECONDS = 1.2;
const RPG_LOCK_SECONDS = 2.5;
const RPG_ROCKET_SPEED = 75;
const ATGM_MISSILE_SPEED = 46;
const ATGM_LETHAL_DAMAGE = 220;

/**
 * Manages all hostile units (Dune Technicals, Armored Interceptors,
 * Roadblock Rigs, Cliffside RPG Spotters), escalating wave director (0m-3000m),
 * weak-point damage logic, threat indicators, and Standard Mode Lead Pip math.
 */
export class EnemyManager {
  private readonly scene: THREE.Scene;
  private readonly highway: HighwaySplineLike;
  private readonly particles: ParticleSystem;
  private readonly wrecks: WreckManager;
  private readonly callbacks: EnemyEventCallbacks;

  private enemies: EnemyEntity[] = [];
  private rockets: ActiveRocket[] = [];
  private readonly meshPool = new Map<MeshPoolKey, VehicleMeshHandle[]>();
  private nextId = 1;
  private thermalActive = false;
  private scenario: ScenarioConfig = SCENARIOS.canyon_dusk;
  private activeRifle: RifleConfig = RIFLES.m24_tactical;

  // Wave director state
  private waveCooldown = 2.5;
  private spotterCooldown = 8.0;
  private atgmCooldown = 14.0;
  private squadCooldown = 10.0;
  private spawnedRoadblocks = new Set<number>();
  private totalVehiclesSpawned = 0;
  private totalSpottersSpawned = 0;
  private lastCameraPos = new THREE.Vector3();
  private convoyBlockedSpeedFactor = 1.0;
  private elapsedTime = 0;

  // Pre-allocated scratch arrays & vectors to eliminate per-frame GC allocations
  private readonly raycastTargets: THREE.Object3D[] = [];
  private readonly threatList: ThreatIndicator[] = [];
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpVec2 = new THREE.Vector3();
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpProj = new THREE.Vector3();
  private readonly rocketGeo: THREE.CylinderGeometry;
  private readonly rocketMat: THREE.MeshBasicMaterial;
  private readonly atgmCoreGeo: THREE.SphereGeometry;
  private readonly atgmCoreMat: THREE.MeshBasicMaterial;
  private readonly atgmHitboxGeo: THREE.SphereGeometry;
  private readonly atgmHitboxMat: THREE.MeshBasicMaterial;

  constructor(
    scene: THREE.Scene,
    highway: HighwaySplineLike,
    particles: ParticleSystem,
    wrecks: WreckManager,
    callbacks: EnemyEventCallbacks = {}
  ) {
    this.scene = scene;
    this.highway = highway;
    this.particles = particles;
    this.wrecks = wrecks;
    this.callbacks = callbacks;

    this.rocketGeo = new THREE.CylinderGeometry(0.14, 0.2, 1.4, 6);
    this.rocketGeo.rotateX(Math.PI / 2);
    this.rocketMat = new THREE.MeshBasicMaterial({ color: 0xff6b22, toneMapped: false });

    this.atgmCoreGeo = new THREE.SphereGeometry(0.58, 10, 10);
    this.atgmCoreMat = new THREE.MeshBasicMaterial({ color: 0xff2850, toneMapped: false });
    this.atgmHitboxGeo = new THREE.SphereGeometry(2.6, 8, 8);
    this.atgmHitboxMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
    });

    this.prewarmMeshPool();
    this.spawnAllRoadblocks();
  }

  private createMeshForKey(key: MeshPoolKey, id: string): VehicleMeshHandle {
    switch (key) {
      case 'technical':
        return createDuneTechnicalMesh(id);
      case 'interceptor':
        return createInterceptorMesh(id);
      case 'roadblock':
        return createRoadblockRigMesh(id);
      case 'chicane':
        return createBarricadeChicaneMesh(id);
      case 'spotter':
        return createRpgSpotterMesh(id);
      case 'soldier':
        return createRoadsideSoldierMesh(id);
      case 'atgm':
        return createMissileLauncherMesh(id);
    }
  }

  private prewarmMeshPool(): void {
    const counts: Array<[MeshPoolKey, number]> = [
      ['technical', 4],
      ['interceptor', 3],
      ['spotter', 4],
      ['soldier', 8],
      ['atgm', 2],
    ];
    for (const [key, count] of counts) {
      const bucket: VehicleMeshHandle[] = [];
      for (let i = 0; i < count; i++) {
        const handle = this.createMeshForKey(key, `pool_${key}_${i}`);
        handle.group.visible = false;
        this.scene.add(handle.group);
        bucket.push(handle);
      }
      this.meshPool.set(key, bucket);
    }
  }

  private acquireMeshHandle(key: MeshPoolKey, entityId: string): VehicleMeshHandle {
    const bucket = this.meshPool.get(key);
    let handle = bucket?.pop();
    if (handle) {
      handle.resetForPool(entityId);
      handle.group.visible = true;
    } else {
      handle = this.createMeshForKey(key, entityId);
      this.scene.add(handle.group);
    }
    handle.setThermalHighlight(this.thermalActive);
    return handle;
  }

  private releaseMeshHandle(key: MeshPoolKey, handle: VehicleMeshHandle): void {
    handle.group.visible = false;
    if (handle.laserBeam) {
      handle.laserBeam.visible = false;
    }
    let bucket = this.meshPool.get(key);
    if (!bucket) {
      bucket = [];
      this.meshPool.set(key, bucket);
    }
    bucket.push(handle);
  }

  setScenario(scenario: ScenarioConfig): void {
    this.scenario = scenario;
    this.reset();
  }

  setRifle(rifle: RifleConfig): void {
    this.activeRifle = rifle;
  }

  getSpawnStats(): { totalVehicles: number; totalSpotters: number } {
    return {
      totalVehicles: this.totalVehiclesSpawned,
      totalSpotters: this.totalSpottersSpawned,
    };
  }

  private spawnAllRoadblocks(): void {
    const rbDistances = getRoadblockDistancesForScenario(this.scenario);
    for (let i = 0; i < rbDistances.length; i++) {
      const rbDist = rbDistances[i];
      if (this.spawnedRoadblocks.has(rbDist)) continue;
      this.spawnedRoadblocks.add(rbDist);

      // Alternate fortified barricade chicanes & roadblock rigs in OP-03 / OP-04
      const useChicane = this.scenario.tier >= 3 && i % 2 === 1;
      this.spawnRoadblockRig(rbDist, useChicane);

      // Defending roadside ambush fireteam flanking chokepoints in OP-03 & OP-04
      if (this.scenario.tier >= 3) {
        const squadCount = this.scenario.tier >= 4 ? 3 : 2;
        this.spawnRoadsideSquad(rbDist - 14, squadCount);
      }
    }
  }

  private spawnRoadblockRig(dist: number, chicane = false): void {
    this.totalVehiclesSpawned++;
    const id = `enemy_roadblock_${this.nextId++}`;
    const poolKey: MeshPoolKey = chicane ? 'chicane' : 'roadblock';
    const handle = this.acquireMeshHandle(poolKey, id);
    const pos = this.highway.getPointAt(dist).clone();
    const tangent = this.highway.getTangentAt(dist);
    const yaw = Math.atan2(tangent.x, tangent.z);

    handle.group.position.copy(pos);
    handle.group.rotation.y = yaw;

    this.enemies.push({
      id,
      type: 'roadblock',
      poolKey,
      alive: true,
      hp: chicane ? 220 : 200,
      maxHp: chicane ? 220 : 200,
      dist,
      laneOffset: 0,
      targetLaneOffset: 0,
      speed: 0,
      baseSpeed: 0,
      position: pos,
      prevPosition: pos.clone(),
      velocity: new THREE.Vector3(),
      yaw,
      handle,
      tireBlown: false,
      blownWheelIndex: -1,
      swerveTimer: 0,
      swerveDir: 1,
      gunnerAlive: false,
      burning: false,
      burnTimer: 0,
      burnEmitTimer: 0,
      dustEmitTimer: 0,
      sparkEmitTimer: 0,
      hitJoltTimer: 0,
      hitJoltSign: 1,
      hitFlashTimer: 0,
      fireTimer: 0,
      burstRemaining: 0,
      ramCooldown: 0,
      lockTimer: 0,
      lockDuration: 0,
      rpgCooldown: 0,
      rpgWarningCooldown: 0,
      side: 1,
    });
  }

  /**
   * Spawns a tactical fireteam of Roadside Ambush Soldiers along highway shoulders
   * behind sandbag/concrete barricades with glowing warning flares.
   */
  spawnRoadsideSquad(centerDist: number, count = 3): void {
    const halfRoad = this.highway.getRoadWidth() * 0.5;
    const maxDist = Math.max(180, this.scenario.distance - 100);
    for (let i = 0; i < count; i++) {
      const side: -1 | 1 = i % 2 === 0 ? -1 : 1;
      const dist = THREE.MathUtils.clamp(centerDist + i * 9 - (count - 1) * 4.5, 120, maxDist);
      const laneOffset = side * (halfRoad + 1.85);
      const id = `enemy_soldier_${this.nextId++}`;
      this.totalSpottersSpawned++;
      const handle = this.acquireMeshHandle('soldier', id);
      const pos = this.computeHighwayPosition(dist, laneOffset);

      handle.group.position.copy(pos);

      this.enemies.push({
        id,
        type: 'soldier',
        poolKey: 'soldier',
        alive: true,
        hp: 40,
        maxHp: 40,
        dist,
        laneOffset,
        targetLaneOffset: laneOffset,
        speed: 0,
        baseSpeed: 0,
        position: pos,
        prevPosition: pos.clone(),
        velocity: new THREE.Vector3(),
        yaw: 0,
        handle,
        tireBlown: false,
        blownWheelIndex: -1,
        swerveTimer: 0,
        swerveDir: 1,
        gunnerAlive: true,
        burning: false,
        burnTimer: 0,
        burnEmitTimer: 0,
        dustEmitTimer: 0,
        sparkEmitTimer: 0,
        hitJoltTimer: 0,
        hitJoltSign: 1,
        hitFlashTimer: 0,
        fireTimer: 1.0 + Math.random() * 1.4,
        burstRemaining: 0,
        ramCooldown: 0,
        lockTimer: 0,
        lockDuration: 0,
        rpgCooldown: 0,
        rpgWarningCooldown: 0,
        side,
      });
    }
  }

  /**
   * Spawns a Heavy ATGM Missile Launcher crew on an elevated cliff/shoulder ledge
   * (OP-03 & OP-04). Locks on with a thick magenta-crimson dual laser before firing
   * a car-eliminating (yet mid-air shootable!) ATGM missile.
   */
  spawnAtgmLauncher(convoyDist: number): void {
    this.totalSpottersSpawned++;
    const id = `enemy_atgm_${this.nextId++}`;
    const handle = this.acquireMeshHandle('atgm', id);
    const side: -1 | 1 = Math.random() > 0.5 ? 1 : -1;
    const maxDist = Math.max(220, this.scenario.distance - 100);
    const spawnDist = Math.min(maxDist, convoyDist + 130 + Math.random() * 55);
    const pos = this.highway.getCliffLedgePosition(spawnDist, side).clone();

    handle.group.position.copy(pos);

    const lockDuration = this.scenario.tier >= 4 ? 3.4 : 4.2;

    this.enemies.push({
      id,
      type: 'atgm',
      poolKey: 'atgm',
      alive: true,
      hp: 45,
      maxHp: 45,
      dist: spawnDist,
      laneOffset: side * 22,
      targetLaneOffset: side * 22,
      speed: 0,
      baseSpeed: 0,
      position: pos,
      prevPosition: pos.clone(),
      velocity: new THREE.Vector3(),
      yaw: 0,
      handle,
      tireBlown: false,
      blownWheelIndex: -1,
      swerveTimer: 0,
      swerveDir: 1,
      gunnerAlive: true,
      burning: false,
      burnTimer: 0,
      burnEmitTimer: 0,
      dustEmitTimer: 0,
      sparkEmitTimer: 0,
      hitJoltTimer: 0,
      hitJoltSign: 1,
      hitFlashTimer: 0,
      fireTimer: 0,
      burstRemaining: 0,
      ramCooldown: 0,
      lockTimer: 0,
      lockDuration,
      rpgCooldown: 0.8,
      rpgWarningCooldown: 0,
      side,
    });
  }

  spawnTechnical(convoyDist: number, laneOffset?: number): void {
    this.totalVehiclesSpawned++;
    const id = `enemy_tech_${this.nextId++}`;
    const handle = this.acquireMeshHandle('technical', id);
    const halfRoad = this.highway.getRoadWidth() * 0.5;
    const lane = laneOffset ?? (Math.random() > 0.5 ? 1 : -1) * (1.5 + Math.random() * (halfRoad - 2.6));
    const startDist = Math.max(5, convoyDist - 95 - Math.random() * 25);

    const pos = this.computeHighwayPosition(startDist, lane);
    const tangent = this.highway.getTangentAt(startDist);
    const yaw = Math.atan2(tangent.x, tangent.z);

    handle.group.position.copy(pos);
    handle.group.rotation.y = yaw;

    this.enemies.push({
      id,
      type: 'technical',
      poolKey: 'technical',
      alive: true,
      hp: 100,
      maxHp: 100,
      dist: startDist,
      laneOffset: lane,
      targetLaneOffset: lane,
      speed: CONVOY_SPEED + 11 + this.scenario.enemySpeedBonus,
      baseSpeed: CONVOY_SPEED + 11 + this.scenario.enemySpeedBonus,
      position: pos,
      prevPosition: pos.clone(),
      velocity: new THREE.Vector3(),
      yaw,
      handle,
      tireBlown: false,
      blownWheelIndex: -1,
      swerveTimer: 0,
      swerveDir: 1,
      gunnerAlive: true,
      burning: false,
      burnTimer: 0,
      burnEmitTimer: 0,
      dustEmitTimer: 0,
      sparkEmitTimer: 0,
      hitJoltTimer: 0,
      hitJoltSign: 1,
      hitFlashTimer: 0,
      fireTimer: 1.8 + Math.random() * 1.4,
      burstRemaining: 0,
      ramCooldown: 0,
      lockTimer: 0,
      lockDuration: 0,
      rpgCooldown: 0,
      rpgWarningCooldown: 0,
      side: lane >= 0 ? 1 : -1,
    });
  }

  spawnInterceptor(convoyDist: number): void {
    this.totalVehiclesSpawned++;
    const id = `enemy_rammer_${this.nextId++}`;
    const handle = this.acquireMeshHandle('interceptor', id);
    const side: -1 | 1 = Math.random() > 0.5 ? 1 : -1;
    const halfRoad = this.highway.getRoadWidth() * 0.5;
    const lane = side * Math.max(2.8, halfRoad - 1.5);
    const startDist = Math.max(5, convoyDist - 105 - Math.random() * 20);

    const pos = this.computeHighwayPosition(startDist, lane);
    const tangent = this.highway.getTangentAt(startDist);
    const yaw = Math.atan2(tangent.x, tangent.z);

    handle.group.position.copy(pos);
    handle.group.rotation.y = yaw;

    this.enemies.push({
      id,
      type: 'interceptor',
      poolKey: 'interceptor',
      alive: true,
      hp: 180,
      maxHp: 180,
      dist: startDist,
      laneOffset: lane,
      targetLaneOffset: lane,
      speed: CONVOY_SPEED + 13.5 + this.scenario.enemySpeedBonus,
      baseSpeed: CONVOY_SPEED + 13.5 + this.scenario.enemySpeedBonus,
      position: pos,
      prevPosition: pos.clone(),
      velocity: new THREE.Vector3(),
      yaw,
      handle,
      tireBlown: false,
      blownWheelIndex: -1,
      swerveTimer: 0,
      swerveDir: -side,
      gunnerAlive: false,
      burning: false,
      burnTimer: 0,
      burnEmitTimer: 0,
      dustEmitTimer: 0,
      sparkEmitTimer: 0,
      hitJoltTimer: 0,
      hitJoltSign: 1,
      hitFlashTimer: 0,
      fireTimer: 0,
      burstRemaining: 0,
      ramCooldown: 0,
      lockTimer: 0,
      lockDuration: 0,
      rpgCooldown: 0,
      rpgWarningCooldown: 0,
      side,
    });
  }

  spawnRpgSpotter(convoyDist: number, forcedSide?: -1 | 1): void {
    this.totalSpottersSpawned++;
    const id = `enemy_spotter_${this.nextId++}`;
    const handle = this.acquireMeshHandle('spotter', id);
    const side: -1 | 1 = forcedSide ?? (Math.random() > 0.5 ? 1 : -1);
    const maxDist = Math.max(200, this.scenario.distance - 80);
    const spawnDist = Math.min(maxDist, convoyDist + 105 + Math.random() * 65);
    const pos = this.highway.getCliffLedgePosition(spawnDist, side).clone();

    handle.group.position.copy(pos);

    this.enemies.push({
      id,
      type: 'spotter',
      poolKey: 'spotter',
      alive: true,
      hp: 40,
      maxHp: 40,
      dist: spawnDist,
      laneOffset: side * 22,
      targetLaneOffset: side * 22,
      speed: 0,
      baseSpeed: 0,
      position: pos,
      prevPosition: pos.clone(),
      velocity: new THREE.Vector3(),
      yaw: 0,
      handle,
      tireBlown: false,
      blownWheelIndex: -1,
      swerveTimer: 0,
      swerveDir: 1,
      gunnerAlive: true,
      burning: false,
      burnTimer: 0,
      burnEmitTimer: 0,
      dustEmitTimer: 0,
      sparkEmitTimer: 0,
      hitJoltTimer: 0,
      hitJoltSign: 1,
      hitFlashTimer: 0,
      fireTimer: 0,
      burstRemaining: 0,
      ramCooldown: 0,
      lockTimer: 0,
      lockDuration: RPG_LOCK_SECONDS,
      rpgCooldown: 0.9,
      rpgWarningCooldown: 0,
      side,
    });
  }

  getRaycastTargets(): THREE.Object3D[] {
    const targets = this.raycastTargets;
    targets.length = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      const hitboxes = e.handle.hitboxes;
      for (let j = 0; j < hitboxes.length; j++) {
        const hb = hitboxes[j];
        if (hb.visible) {
          targets.push(hb);
        }
      }
    }
    // Expose airborne ATGM missiles so players can intercept & shoot them down mid-flight!
    for (let i = 0; i < this.rockets.length; i++) {
      const r = this.rockets[i];
      if (r.isAtgm && r.hitbox) {
        targets.push(r.hitbox);
      }
    }
    return targets;
  }

  hasEntity(entityId: string): boolean {
    if (this.enemies.some((e) => e.id === entityId && e.alive)) return true;
    return this.rockets.some((r) => r.id === entityId && r.isAtgm);
  }

  /**
   * Apply a ballistic hit to a tagged enemy sub-mesh hitbox (or an airborne ATGM missile!).
   * `damageMult` scales impact damage per active sniper rifle (e.g. 2.1x for .50 BMG).
   */
  applyHit(
    entityId: string,
    hitZone: HitZone,
    hitPoint: THREE.Vector3,
    damageMult = 1.0
  ): EnemyHitResult {
    // Check shootable mid-air ATGM missile interception first!
    const rocketIdx = this.rockets.findIndex((r) => r.id === entityId && r.isAtgm);
    if (rocketIdx !== -1) {
      const r = this.rockets[rocketIdx];
      const pos = r.position.clone();
      this.particles.emitExplosion(pos, 1.35);
      this.particles.emitImpactSparks(pos, undefined, true);
      const camDist = pos.distanceTo(this.lastCameraPos);
      this.callbacks.onExplosion?.(pos, camDist);

      this.scene.remove(r.mesh);
      this.rockets.splice(rocketIdx, 1);

      const pts = 400;
      const evt: HitMarkerEvent = {
        kind: 'kill',
        label: 'MISSILE INTERCEPTED',
        points: pts,
      };
      this.callbacks.onHitMarker?.(evt);
      this.callbacks.onScore?.(pts, true, 'atgm');
      return {
        hit: true,
        hitMarker: evt,
        killed: true,
        weakPoint: true,
        enemyType: 'atgm',
        explosionAt: pos,
      };
    }

    const enemy = this.enemies.find((e) => e.id === entityId && e.alive);
    if (!enemy) {
      return { hit: false, killed: false, weakPoint: false };
    }

    // Immediate physical hit jolt + bright emissive impact flash on every hit
    enemy.hitJoltTimer = 0.28;
    enemy.hitJoltSign = Math.random() > 0.5 ? 1 : -1;
    enemy.hitFlashTimer = 0.14;
    enemy.handle.setHitFlash(1.0);

    // Infantry / ATGM Crew / Cliffside RPG Spotter: 1-shot counter-snipe elimination
    if (
      enemy.type === 'spotter' ||
      enemy.type === 'soldier' ||
      enemy.type === 'atgm' ||
      hitZone === 'spotter'
    ) {
      this.particles.emitImpactSparks(hitPoint, undefined, true);
      if (enemy.type === 'atgm') {
        this.particles.emitExplosion(enemy.position, 0.9);
      }
      this.eliminateSpotter(enemy);

      const label =
        enemy.type === 'atgm'
          ? 'ATGM CREW NEUTRALIZED'
          : enemy.type === 'soldier'
            ? 'ROADSIDE TROOPER'
            : 'RPG COUNTER-SNIPE';
      const pts =
        enemy.type === 'atgm'
          ? 350
          : enemy.type === 'soldier'
            ? 175
            : SCORE_SPOTTER_KILL;

      const evt: HitMarkerEvent = {
        kind: 'kill',
        label,
        points: pts,
      };
      this.callbacks.onHitMarker?.(evt);
      this.callbacks.onScore?.(pts, true, enemy.type);
      return {
        hit: true,
        hitMarker: evt,
        killed: true,
        weakPoint: true,
        enemyType: enemy.type,
      };
    }

    // Roof Gunner hit on Dune Technical
    if (hitZone === 'gunner' && enemy.gunnerAlive) {
      enemy.gunnerAlive = false;
      enemy.handle.setGunnerNeutralized(true);
      this.particles.emitImpactSparks(hitPoint, undefined, true);
      const pts = SCORE_WEAKPOINT_BONUS;
      const evt: HitMarkerEvent = {
        kind: 'weakpoint',
        label: 'GUNNER DOWN',
        points: pts,
      };
      this.callbacks.onHitMarker?.(evt);
      this.callbacks.onScore?.(pts, true, enemy.type);
      return {
        hit: true,
        hitMarker: evt,
        killed: false,
        weakPoint: true,
        enemyType: enemy.type,
      };
    }

    // Tire hit: visibly detaches wheel, launches bouncing tire chunk, drops speed 60%, violent fishtail + sparks
    if (hitZone === 'tire' && !enemy.tireBlown) {
      enemy.tireBlown = true;
      enemy.blownWheelIndex = Math.floor(Math.random() * Math.max(1, enemy.handle.wheels.length));
      enemy.handle.setTireBlown(enemy.blownWheelIndex);
      enemy.swerveTimer = 2.0;
      enemy.swerveDir = enemy.laneOffset >= 0 ? -1 : 1;
      enemy.hp -= Math.round(35 * damageMult);

      this.particles.emitImpactSparks(hitPoint, undefined, true);
      this.particles.emitDetachedWheel(hitPoint, enemy.velocity);
      this.particles.emitSmoke(hitPoint, 8, false, 1.25);
      this.callbacks.onTireBlowout?.();

      const pts = 150;
      const evt: HitMarkerEvent = {
        kind: 'weakpoint',
        label: 'TIRE BLOWN',
        points: pts,
      };
      this.callbacks.onHitMarker?.(evt);
      this.callbacks.onScore?.(pts, true, enemy.type);

      return {
        hit: true,
        hitMarker: evt,
        killed: false,
        weakPoint: true,
        tireBlown: true,
        enemyType: enemy.type,
      };
    }

    // Engine / driver visor hit: pops hood open, erupts flame jet, loses control for 1.2s -> tumbling wreck!
    if (hitZone === 'engine') {
      this.particles.emitImpactSparks(hitPoint, undefined, true);
      this.particles.emitFire(hitPoint, 7, 1.35);
      this.particles.emitEmbers(hitPoint, 5, 1.2);

      // Heavy .50 BMG anti-materiel round (damageMult >= 1.8) 1-shot detonates Technical engines!
      if (!enemy.burning && !(damageMult >= 1.8 && enemy.type === 'technical')) {
        enemy.burning = true;
        enemy.burnTimer = damageMult >= 1.8 ? 0.75 : BURN_TO_DETONATE_SECONDS;
        enemy.swerveTimer = Math.max(enemy.swerveTimer, 1.2);
        enemy.swerveDir = enemy.laneOffset >= 0 ? -1 : 1;
        enemy.handle.setBurningTint(true);
        enemy.handle.setHoodPopped(true);
        const pts = SCORE_WEAKPOINT_BONUS + 50;
        const evt: HitMarkerEvent = {
          kind: 'weakpoint',
          label: 'ENGINE IGNITED',
          points: pts,
        };
        this.callbacks.onHitMarker?.(evt);
        this.callbacks.onScore?.(pts, true, enemy.type);
        return {
          hit: true,
          hitMarker: evt,
          killed: false,
          weakPoint: true,
          enemyType: enemy.type,
        };
      } else {
        // Instant detonation (second engine shot or .50 BMG anti-materiel crit)
        const pos = enemy.position.clone();
        this.detonateVehicle(enemy, true);
        const pts = damageMult >= 1.8 ? SCORE_WEAKPOINT_BONUS + 100 : SCORE_CHASSIS_KILL;
        const evt: HitMarkerEvent = {
          kind: 'kill',
          label: damageMult >= 1.8 ? 'ANTI-MATERIEL CRIT' : 'ENGINE DETONATED',
          points: pts,
        };
        this.callbacks.onHitMarker?.(evt);
        this.callbacks.onScore?.(pts, true, enemy.type);
        return {
          hit: true,
          hitMarker: evt,
          killed: true,
          weakPoint: true,
          enemyType: enemy.type,
          explosionAt: pos,
        };
      }
    }

    // Standard chassis hit (scaled by active rifle damageMult)
    const baseDmg = enemy.type === 'roadblock' ? 50 : 40;
    enemy.hp -= Math.round(baseDmg * damageMult);
    this.particles.emitImpactSparks(hitPoint, undefined, false);

    if (enemy.hp <= 0) {
      const pos = enemy.position.clone();
      this.detonateVehicle(enemy, false);
      const pts = SCORE_CHASSIS_KILL;
      const evt: HitMarkerEvent = {
        kind: 'kill',
        label: enemy.type === 'roadblock' ? 'ROADBLOCK CLEARED' : 'VEHICLE DESTROYED',
        points: pts,
      };
      this.callbacks.onHitMarker?.(evt);
      this.callbacks.onScore?.(pts, false, enemy.type);
      return {
        hit: true,
        hitMarker: evt,
        killed: true,
        weakPoint: false,
        enemyType: enemy.type,
        explosionAt: pos,
      };
    }

    const evt: HitMarkerEvent = { kind: 'chassis' };
    this.callbacks.onHitMarker?.(evt);
    return {
      hit: true,
      hitMarker: evt,
      killed: false,
      weakPoint: false,
      enemyType: enemy.type,
    };
  }

  /**
   * Damages/destroys enemies caught inside an explosive fuel drum or vehicle blast.
   */
  applyBlastDamage(origin: THREE.Vector3, radius: number, damage: number): number {
    const radiusSq = radius * radius;
    let kills = 0;

    for (const enemy of this.enemies) {
      if (!enemy.alive) continue;
      const distSq = enemy.position.distanceToSquared(origin);
      if (distSq > radiusSq) continue;

      const falloff = 1 - Math.sqrt(distSq) / radius;
      enemy.hp -= damage * Math.max(0.45, falloff);

      if (enemy.hp <= 0) {
        kills++;
        if (enemy.type === 'spotter' || enemy.type === 'soldier' || enemy.type === 'atgm') {
          this.eliminateSpotter(enemy);
          this.callbacks.onScore?.(
            enemy.type === 'soldier' ? 175 : SCORE_SPOTTER_KILL,
            true,
            enemy.type
          );
        } else {
          this.detonateVehicle(enemy, true);
          const pts = SCORE_CHASSIS_KILL + 100;
          this.callbacks.onHitMarker?.({
            kind: 'kill',
            label: enemy.type === 'roadblock' ? 'ROADBLOCK BLAST' : 'BLAST KILL',
            points: pts,
          });
          this.callbacks.onScore?.(pts, true, enemy.type);
        }
      }
    }

    return kills;
  }

  private eliminateSpotter(enemy: EnemyEntity): void {
    enemy.alive = false;
    if (enemy.handle.laserBeam) {
      enemy.handle.laserBeam.visible = false;
    }
    this.particles.emitSmoke(enemy.position, 4, false, 0.7);
    this.removeEnemyVisual(enemy);
  }

  private detonateVehicle(enemy: EnemyEntity, spawnBurningWreck: boolean): void {
    if (!enemy.alive) return;
    enemy.alive = false;

    const pos = enemy.position.clone();
    if (spawnBurningWreck || enemy.type === 'technical' || enemy.type === 'interceptor') {
      const wreckKind =
        enemy.type === 'interceptor'
          ? 'interceptor'
          : enemy.type === 'roadblock'
            ? 'roadblock'
            : 'technical';
      this.wrecks.spawnWreck(
        enemy.dist,
        enemy.laneOffset,
        pos,
        enemy.yaw,
        wreckKind,
        enemy.velocity
      );
    } else {
      this.particles.emitExplosion(pos, 1.4);
      this.particles.emitDebris(pos, 12, 1.0, enemy.velocity);
    }

    const camDist = pos.distanceTo(this.lastCameraPos);
    this.callbacks.onExplosion?.(pos, camDist);
    this.removeEnemyVisual(enemy);
  }

  private removeEnemyVisual(enemy: EnemyEntity): void {
    // Return mesh to pool instead of calling dispose() / scene.remove() mid-game
    this.releaseMeshHandle(enemy.poolKey, enemy.handle);
  }

  /**
   * Computes active threat indicators (RPG lasers, closing rammers, upcoming roadblocks)
   * with screen-edge bearing angles relative to the player camera.
   */
  getThreats(camera: THREE.Camera): ThreatIndicator[] {
    const threats = this.threatList;
    threats.length = 0;
    camera.getWorldPosition(this.lastCameraPos);

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;

      let type: ThreatIndicator['type'] | null = null;
      let urgency = 0;

      if (e.type === 'atgm' && e.lockTimer > 0) {
        type = 'missile';
        urgency = Math.min(1, e.lockTimer / Math.max(0.1, e.lockDuration));
      } else if (e.type === 'spotter' && e.lockTimer > 0) {
        type = 'rpg';
        urgency = Math.min(1, e.lockTimer / Math.max(0.1, e.lockDuration));
      } else if (e.type === 'interceptor') {
        type = 'rammer';
        urgency = e.tireBlown ? 0.25 : 0.75;
      } else if (e.type === 'roadblock') {
        const distFromCam = e.position.distanceTo(this.lastCameraPos);
        if (distFromCam < 240) {
          type = 'roadblock';
          urgency = Math.max(0.2, Math.min(1, 1 - distFromCam / 240));
        }
      }

      if (!type) continue;

      this.tmpProj.copy(e.position);
      this.tmpProj.y += 1.8;
      this.tmpProj.project(camera);
      let nx = this.tmpProj.x;
      let ny = this.tmpProj.y;

      // If target is behind camera, invert projection so indicator points to correct edge
      if (this.tmpProj.z > 1) {
        nx = -nx;
        ny = -ny;
      }

      const angleRad = Math.atan2(-ny, nx); // screen-space angle (0=right, +PI/2=down, -PI/2=up)
      threats.push({
        id: e.id,
        angleRad,
        urgency,
        type,
      });
    }

    // Also emit high-urgency 'missile' threat indicator for airborne shootable ATGM missiles!
    for (let i = 0; i < this.rockets.length; i++) {
      const r = this.rockets[i];
      if (!r.isAtgm) continue;
      this.tmpProj.copy(r.position).project(camera);
      let nx = this.tmpProj.x;
      let ny = this.tmpProj.y;
      if (this.tmpProj.z > 1) {
        nx = -nx;
        ny = -ny;
      }
      threats.push({
        id: r.id,
        angleRad: Math.atan2(-ny, nx),
        urgency: 1.0,
        type: 'missile',
      });
    }

    return threats;
  }

  /**
   * Standard Mode ghost Lead Pip calculation:
   * Finds the enemy closest to the player's aim ray, predicts its future position
   * using target velocity + bullet flight time, compensates for gravity drop,
   * and returns viewport pixel coordinates.
   */
  getLeadTarget(ray: THREE.Ray, camera: THREE.Camera): LeadPipScreenPos {
    let bestEnemy: EnemyEntity | null = null;
    let bestAngle = 0.15; // ~8.6 degrees max lock cone around crosshair

    for (const e of this.enemies) {
      if (!e.alive) continue;
      this.tmpVec.copy(e.position);
      this.tmpVec.y += e.type === 'spotter' ? 1.5 : 1.3;

      this.tmpVec2.subVectors(this.tmpVec, ray.origin);
      const dist = this.tmpVec2.length();
      if (dist < 10 || dist > this.activeRifle.maxRange) continue;

      this.tmpVec2.divideScalar(dist);
      const dot = THREE.MathUtils.clamp(ray.direction.dot(this.tmpVec2), -1, 1);
      const angle = Math.acos(dot);
      if (angle < bestAngle) {
        bestAngle = angle;
        bestEnemy = e;
      }
    }

    if (!bestEnemy) {
      return { visible: false, x: 0, y: 0, distance: 0 };
    }

    this.tmpVec.copy(bestEnemy.position);
    this.tmpVec.y += bestEnemy.type === 'spotter' ? 1.5 : 1.35;

    const dist = this.tmpVec.distanceTo(ray.origin);
    const flightTime = dist / this.activeRifle.bulletVelocity;

    // Lead for target velocity + compensate for active rifle ballistic gravity drop
    this.tmpProj
      .copy(this.tmpVec)
      .addScaledVector(bestEnemy.velocity, flightTime);
    this.tmpProj.y += 0.5 * this.activeRifle.gravity * flightTime * flightTime;

    this.tmpProj.project(camera);
    if (this.tmpProj.z > 1) {
      return { visible: false, x: 0, y: 0, distance: 0 };
    }

    const width = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const height = typeof window !== 'undefined' ? window.innerHeight : 720;

    return {
      visible: true,
      x: (this.tmpProj.x * 0.5 + 0.5) * width,
      y: (-this.tmpProj.y * 0.5 + 0.5) * height,
      distance: Math.round(dist),
    };
  }

  setThermalActive(active: boolean): void {
    this.thermalActive = active;
    for (const e of this.enemies) {
      if (e.alive) {
        e.handle.setThermalHighlight(active);
      }
    }
  }

  getConvoyBlockedSpeedFactor(): number {
    return this.convoyBlockedSpeedFactor;
  }

  update(dt: number, convoy: ConvoyTargetLike): void {
    const clampedDt = Math.min(dt, 0.1);
    this.elapsedTime += clampedDt;
    const convoyDist = convoy.getDistance();
    const convoySpeed = convoy.getSpeed();
    const commandPos = convoy.getCommandRigPosition();

    // 1. Escalating Wave Director across 4 sectors (0m -> 3000m)
    this.updateWaveDirector(clampedDt, convoyDist);

    // 2. Update active enemies
    let convoySlowFactor = 1.0;

    for (const e of this.enemies) {
      if (!e.alive) continue;

      e.prevPosition.copy(e.position);

      // Decay physical hit jolt & emissive impact flash
      if (e.hitJoltTimer > 0) {
        e.hitJoltTimer = Math.max(0, e.hitJoltTimer - clampedDt);
      }
      if (e.hitFlashTimer > 0) {
        e.hitFlashTimer = Math.max(0, e.hitFlashTimer - clampedDt);
        e.handle.setHitFlash(e.hitFlashTimer / 0.14);
      }

      // Handle burning countdown (engine crit -> fierce hood flame jet -> 1.2s -> tumbling detonation)
      if (e.burning) {
        e.burnTimer -= clampedDt;
        e.burnEmitTimer += clampedDt;
        if (e.burnEmitTimer >= 0.045) {
          e.burnEmitTimer = 0;
          this.tmpVec.copy(e.position);
          this.tmpVec.y += 1.65;
          this.particles.emitFire(this.tmpVec, 3, 1.25);
          this.particles.emitEmbers(this.tmpVec, 2, 1.15);
          this.particles.emitSmoke(this.tmpVec, 2, true, 1.15);
        }
        if (e.burnTimer <= 0) {
          this.detonateVehicle(e, true);
          this.callbacks.onHitMarker?.({
            kind: 'kill',
            label: 'ENGINE DETONATED',
            points: SCORE_CHASSIS_KILL,
          });
          this.callbacks.onScore?.(SCORE_CHASSIS_KILL, true, e.type);
          continue;
        }
      }

      if (e.type === 'technical') {
        this.updateTechnical(e, clampedDt, convoy, convoyDist, convoySpeed);
      } else if (e.type === 'interceptor') {
        this.updateInterceptor(e, clampedDt, convoy, convoyDist, convoySpeed);
      } else if (e.type === 'roadblock') {
        const blocked = this.updateRoadblock(e, clampedDt, convoy, convoyDist);
        if (blocked) {
          convoySlowFactor = Math.min(
            convoySlowFactor,
            this.scenario.tier >= 4 ? 0.28 : 0.35
          );
        }
      } else if (e.type === 'spotter') {
        this.updateSpotter(e, clampedDt, convoyDist, commandPos);
      } else if (e.type === 'soldier') {
        this.updateSoldier(e, clampedDt, convoy, convoyDist);
      } else if (e.type === 'atgm') {
        this.updateAtgmLauncher(e, clampedDt, convoy, convoyDist);
      }

      if (e.alive && clampedDt > 0.0001) {
        e.velocity.subVectors(e.position, e.prevPosition).divideScalar(clampedDt);
      }

      // Flutter hostile crimson faction flag in the canyon wind
      if (e.alive && e.handle.flagPivot) {
        const phase = this.elapsedTime * 9.5 + e.dist * 0.17;
        e.handle.flagPivot.rotation.y = Math.sin(phase) * 0.24;
        e.handle.flagPivot.rotation.z = Math.cos(phase * 0.78) * 0.08;
      }
    }

    this.convoyBlockedSpeedFactor = convoySlowFactor;

    // 3. Update airborne RPG rockets
    this.updateRockets(clampedDt, convoy, commandPos);

    // 4. Prune dead enemies in-place periodically (zero array allocation)
    if (this.enemies.length > 48) {
      let write = 0;
      for (let i = 0; i < this.enemies.length; i++) {
        if (this.enemies[i].alive) {
          this.enemies[write++] = this.enemies[i];
        }
      }
      this.enemies.length = write;
    }
  }

  private updateWaveDirector(dt: number, convoyDist: number): void {
    // 4 escalating sectors dynamically scaled to scenario.distance & scenario.waveIntensity
    const sectorLen = this.scenario.distance / 4;
    const sector = Math.min(4, Math.floor(convoyDist / sectorLen) + 1);
    const intensity = this.scenario.waveIntensity;
    const tier = this.scenario.tier;

    // Single zero-allocation pass to count active enemy roles
    let activeVehicles = 0;
    let activeSpotters = 0;
    let activeSoldiers = 0;
    let activeAtgm = false;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      if (e.type === 'technical' || e.type === 'interceptor') activeVehicles++;
      else if (e.type === 'spotter') activeSpotters++;
      else if (e.type === 'soldier') activeSoldiers++;
      else if (e.type === 'atgm') activeAtgm = true;
    }

    const baseMaxVeh = sector === 1 ? 2 : sector === 2 ? 3 : sector === 3 ? 4 : 5;
    const maxVehicles = Math.min(8, Math.round(baseMaxVeh * Math.min(1.5, 0.85 + intensity * 0.35)));
    const maxSpotters =
      tier >= 4
        ? sector >= 2 ? 3 : 2
        : tier >= 2
          ? sector >= 2 ? 2 : 1
          : sector >= 3 ? 2 : 1;

    const spawnCutoff = this.scenario.distance - 110;

    this.waveCooldown -= dt;
    if (this.waveCooldown <= 0 && activeVehicles < maxVehicles && convoyDist < spawnCutoff) {
      const rammerChance =
        tier >= 4
          ? 0.52
          : tier === 3
            ? 0.45
            : tier === 2
              ? 0.38
              : sector >= 2
                ? 0.35
                : 0;

      if (Math.random() < rammerChance) {
        this.spawnInterceptor(convoyDist);
        // Tier 3+ coordinated ambush pack: Interceptor + Technical flanker
        if (tier >= 3 && activeVehicles + 1 < maxVehicles) {
          this.spawnTechnical(convoyDist - 22, (Math.random() > 0.5 ? 1 : -1) * 3.2);
        }
        // Tier 4 Nightmare multi-rammer wave
        if (tier >= 4 && sector >= 2 && activeVehicles + 2 < maxVehicles && Math.random() < 0.55) {
          this.spawnInterceptor(convoyDist - 26);
        }
      } else {
        this.spawnTechnical(convoyDist);
        if ((sector >= 2 || tier >= 2) && activeVehicles + 1 < maxVehicles && Math.random() < 0.6) {
          this.spawnTechnical(convoyDist - 18, (Math.random() - 0.5) * 3.0);
        }
      }

      const rawCooldown = Math.max(3.2, (11.2 - sector * 1.5) / intensity);
      this.waveCooldown = rawCooldown;
    }

    this.spotterCooldown -= dt;
    const spotterStart = tier >= 2 ? 95 : 160;
    if (
      this.spotterCooldown <= 0 &&
      activeSpotters < maxSpotters &&
      convoyDist > spotterStart &&
      convoyDist < this.scenario.distance - 180
    ) {
      this.spawnRpgSpotter(convoyDist, -1);
      // Paired crossfire RPG spotters on opposite canyon cliffs in Tier 2+
      if (tier >= 2 && activeSpotters + 1 < maxSpotters && (sector >= 2 || tier >= 3)) {
        this.spawnRpgSpotter(convoyDist + 28, 1);
      }
      // Triple RPG ambush in Tier 4 Nightmare
      if (tier >= 4 && activeSpotters + 2 < maxSpotters && sector >= 2) {
        this.spawnRpgSpotter(convoyDist + 58, -1);
      }
      this.spotterCooldown = Math.max(6.2, (15.5 - sector * 1.6) / Math.sqrt(intensity));
    }

    // OP-03 & OP-04: Roadside Ambush Soldier Fireteams
    if (tier >= 3 && convoyDist > 120 && convoyDist < this.scenario.distance - 180) {
      const maxSoldiers = tier >= 4 ? 7 : 4;
      this.squadCooldown -= dt;
      if (this.squadCooldown <= 0 && activeSoldiers < maxSoldiers) {
        const count = tier >= 4 ? 3 + Math.floor(Math.random() * 2) : 2 + Math.floor(Math.random() * 2);
        this.spawnRoadsideSquad(convoyDist + 140 + Math.random() * 45, count);
        this.squadCooldown = tier >= 4 ? 14.0 : 19.0;
      }
    }

    // OP-03 & OP-04: Car-Eliminating Heavy ATGM Missile Launcher (max 1 active, fair cooldown)
    if (tier >= 3 && convoyDist > 220 && convoyDist < this.scenario.distance - 220) {
      let activeAtgmMissile = false;
      for (let i = 0; i < this.rockets.length; i++) {
        if (this.rockets[i].isAtgm) {
          activeAtgmMissile = true;
          break;
        }
      }
      this.atgmCooldown -= dt;
      if (this.atgmCooldown <= 0 && !activeAtgm && !activeAtgmMissile) {
        this.spawnAtgmLauncher(convoyDist);
        this.atgmCooldown = tier >= 4 ? 17.0 : 26.0;
      }
    }
  }

  private updateTechnical(
    e: EnemyEntity,
    dt: number,
    convoy: ConvoyTargetLike,
    convoyDist: number,
    convoySpeed: number
  ): void {
    const halfRoad = this.highway.getRoadWidth() * 0.5 - 1.5;
    const desiredDistBehind = 32;
    const gapToConvoy = convoyDist - e.dist;

    // Target speed: race up from behind, then match pace in firing range
    let desiredSpeed = gapToConvoy > desiredDistBehind ? convoySpeed + 11 : convoySpeed + 0.5;
    if (gapToConvoy < 16) desiredSpeed = Math.max(6, convoySpeed - 3);
    if (e.tireBlown) desiredSpeed *= 0.4; // loses 60% speed!

    // Check burning wrecks ahead for slowdown / swerve / pileup!
    const blocking = this.wrecks.getBlockingWreck(e.dist, e.laneOffset, 26);
    if (blocking) {
      if (blocking.isCollision) {
        if (blocking.pileupTriggered) {
          this.callbacks.onPileup?.();
          this.callbacks.onHitMarker?.({
            kind: 'kill',
            label: 'PILEUP CRASH',
            points: SCORE_WEAKPOINT_BONUS,
          });
          this.callbacks.onScore?.(SCORE_WEAKPOINT_BONUS, true, 'technical');
        }
        this.detonateVehicle(e, true);
        return;
      }
      // Slow down and swerve around burning wreck
      desiredSpeed = Math.min(desiredSpeed, 8);
      e.targetLaneOffset = THREE.MathUtils.clamp(
        blocking.laneOffset + blocking.swerveDirection * 4.5,
        -halfRoad,
        halfRoad
      );
    }

    e.speed = THREE.MathUtils.lerp(e.speed, desiredSpeed, Math.min(1, dt * 3.0));
    e.dist += e.speed * dt;

    // Swerve violently if tire was just blown
    if (e.swerveTimer > 0) {
      e.swerveTimer -= dt;
      e.laneOffset += e.swerveDir * 5.5 * dt;
      e.laneOffset = THREE.MathUtils.clamp(e.laneOffset, -halfRoad - 1.2, halfRoad + 1.2);
      e.targetLaneOffset = e.laneOffset;
    } else {
      e.laneOffset = THREE.MathUtils.lerp(e.laneOffset, e.targetLaneOffset, Math.min(1, dt * 2.5));
    }

    this.placeVehicleOnHighway(e, dt);

    // Emit tire smoke + continuous bright axle-scraping sparks on asphalt if tire blown
    e.dustEmitTimer += dt;
    if (e.dustEmitTimer >= 0.12) {
      e.dustEmitTimer = 0;
      this.particles.emitDust(e.position, 1, 0.9);
      if (e.tireBlown) {
        this.particles.emitSmoke(e.position, 2, false, 1.05);
      }
    }
    if (e.tireBlown) {
      e.sparkEmitTimer += dt;
      if (e.sparkEmitTimer >= 0.09) {
        e.sparkEmitTimer = 0;
        this.tmpVec.copy(e.position);
        this.tmpVec.y += 0.25;
        this.particles.emitImpactSparks(this.tmpVec, undefined, false);
      }
    }

    // Gunner bursts at Tail Escort / Command Rig when in range
    if (e.gunnerAlive && gapToConvoy < 75 && gapToConvoy > 8) {
      e.fireTimer -= dt;
      if (e.fireTimer <= 0) {
        if (e.burstRemaining <= 0) {
          e.burstRemaining = 3;
        }
        const targetRole: 'rearguard' | 'command' = Math.random() < 0.7 ? 'rearguard' : 'command';
        const targetPos =
          convoy.getVehiclePosition?.(targetRole) ?? convoy.getCommandRigPosition();
        const muzzlePos = this.tmpVec;
        if (e.handle.muzzlePoint) {
          e.handle.muzzlePoint.getWorldPosition(muzzlePos);
        } else {
          muzzlePos.copy(e.position).add(new THREE.Vector3(0, 2.5, 0));
        }
        const aimDir = this.tmpForward.subVectors(targetPos, muzzlePos).normalize();
        this.particles.emitMuzzleFlash(muzzlePos, aimDir, false);
        this.particles.emitTracer(muzzlePos, targetPos, 145, false);
        this.callbacks.onEnemyFire?.(muzzlePos);

        // Apply light sustained damage on hit
        convoy.damageVehicle(targetRole, 2.2);

        e.burstRemaining--;
        e.fireTimer = e.burstRemaining > 0 ? 0.18 : 2.4 + Math.random() * 1.2;
      }
    }

    // Despawn if left far behind (> 165m behind convoy)
    if (convoyDist - e.dist > 165) {
      e.alive = false;
      this.removeEnemyVisual(e);
    }
  }

  private updateInterceptor(
    e: EnemyEntity,
    dt: number,
    convoy: ConvoyTargetLike,
    convoyDist: number,
    convoySpeed: number
  ): void {
    const halfRoad = this.highway.getRoadWidth() * 0.5 - 1.4;
    const distDiff = convoyDist - e.dist; // positive = behind command rig

    let desiredSpeed = distDiff > 2 ? convoySpeed + 13 : convoySpeed + 0.5;
    if (distDiff < -6) desiredSpeed = convoySpeed - 2;
    if (e.tireBlown) desiredSpeed *= 0.35;

    // Check burning wrecks ahead
    const blocking = this.wrecks.getBlockingWreck(e.dist, e.laneOffset, 24);
    if (blocking) {
      if (blocking.isCollision) {
        if (blocking.pileupTriggered) {
          this.callbacks.onPileup?.();
        }
        this.detonateVehicle(e, true);
        return;
      }
      desiredSpeed = Math.min(desiredSpeed, 10);
      e.targetLaneOffset = THREE.MathUtils.clamp(
        blocking.laneOffset + blocking.swerveDirection * 4.5,
        -halfRoad,
        halfRoad
      );
    } else if (!e.tireBlown) {
      // Pull alongside Command Rig and ram inward!
      if (Math.abs(distDiff) < 12) {
        e.targetLaneOffset = 0; // Steer directly into Command Rig lane
      } else {
        e.targetLaneOffset = e.side * Math.max(2.8, halfRoad - 0.8);
      }
    }

    e.speed = THREE.MathUtils.lerp(e.speed, desiredSpeed, Math.min(1, dt * 3.0));
    e.dist += e.speed * dt;

    if (e.swerveTimer > 0) {
      e.swerveTimer -= dt;
      e.laneOffset += e.swerveDir * 6.5 * dt;
      e.laneOffset = THREE.MathUtils.clamp(e.laneOffset, -halfRoad - 1.5, halfRoad + 1.5);
    } else {
      e.laneOffset = THREE.MathUtils.lerp(e.laneOffset, e.targetLaneOffset, Math.min(1, dt * 3.2));
    }

    this.placeVehicleOnHighway(e, dt);

    // Ramming impact when alongside Command Rig
    e.ramCooldown = Math.max(0, e.ramCooldown - dt);
    if (!e.tireBlown && Math.abs(distDiff) < 7.5 && Math.abs(e.laneOffset) < 2.6 && e.ramCooldown <= 0) {
      e.ramCooldown = 1.8;
      convoy.damageVehicle('command', 14);
      this.particles.emitImpactSparks(e.position, undefined, true);
      // Bounce back laterally slightly before next ram
      e.laneOffset = e.side * 3.8;
    }

    e.dustEmitTimer += dt;
    if (e.dustEmitTimer >= 0.12) {
      e.dustEmitTimer = 0;
      this.particles.emitDust(e.position, 1, 1.0);
      if (e.tireBlown) {
        this.particles.emitSmoke(e.position, 2, true, 1.1);
      }
    }
    if (e.tireBlown) {
      e.sparkEmitTimer += dt;
      if (e.sparkEmitTimer >= 0.09) {
        e.sparkEmitTimer = 0;
        this.tmpVec.copy(e.position);
        this.tmpVec.y += 0.25;
        this.particles.emitImpactSparks(this.tmpVec, undefined, false);
      }
    }

    if (convoyDist - e.dist > 165) {
      e.alive = false;
      this.removeEnemyVisual(e);
    }
  }

  private updateRoadblock(
    e: EnemyEntity,
    dt: number,
    convoy: ConvoyTargetLike,
    convoyDist: number
  ): boolean {
    const gap = e.dist - convoyDist;
    // Convoy hits roadblock
    if (gap <= 14 && gap >= -8) {
      e.ramCooldown -= dt;
      if (e.ramCooldown <= 0) {
        e.ramCooldown = 1.2;
        convoy.damageVehicle('vanguard', 10);
        convoy.damageVehicle('command', 6);
        this.particles.emitImpactSparks(e.position, undefined, false);
      }
      return true;
    }
    return false;
  }

  private updateSpotter(
    e: EnemyEntity,
    dt: number,
    convoyDist: number,
    commandPos: THREE.Vector3
  ): void {
    // Orient spotter toward Command Rig
    const dx = commandPos.x - e.position.x;
    const dz = commandPos.z - e.position.z;
    e.yaw = Math.atan2(dx, dz);
    e.handle.group.rotation.y = e.yaw;

    const distToConvoy = Math.abs(e.dist - convoyDist);
    const inEngagementRange = distToConvoy < 165;

    if (!inEngagementRange) {
      if (e.handle.laserBeam) e.handle.laserBeam.visible = false;
      // Despawn once convoy is well past the spotter
      if (convoyDist - e.dist > 140) {
        e.alive = false;
        this.removeEnemyVisual(e);
      }
      return;
    }

    if (e.rpgCooldown > 0) {
      e.rpgCooldown -= dt;
      if (e.handle.laserBeam) e.handle.laserBeam.visible = false;
      return;
    }

    // Active 2.5s crimson laser lock onto Command Rig!
    e.lockTimer += dt;
    const urgency = Math.min(1, e.lockTimer / e.lockDuration);

    if (e.handle.laserBeam && e.handle.muzzlePoint) {
      e.handle.laserBeam.visible = true;
      const muzzleWorld = this.tmpVec;
      e.handle.muzzlePoint.getWorldPosition(muzzleWorld);
      const targetWorld = this.tmpVec2.copy(commandPos);
      targetWorld.y += 1.4;

      const beamLen = muzzleWorld.distanceTo(targetWorld);
      e.handle.laserBeam.scale.set(1, 1, beamLen);
      e.handle.laserBeam.lookAt(targetWorld);
    }

    e.rpgWarningCooldown -= dt;
    if (e.rpgWarningCooldown <= 0) {
      e.rpgWarningCooldown = urgency > 0.65 ? 0.35 : 0.75;
      this.callbacks.onRpgLockWarning?.(urgency);
    }

    if (e.lockTimer >= e.lockDuration) {
      // Fire visible RPG rocket toward Command Rig!
      this.fireRpgRocket(e, commandPos);
      e.lockTimer = 0;
      e.rpgCooldown = 5.2;
      if (e.handle.laserBeam) e.handle.laserBeam.visible = false;
    }
  }

  private updateSoldier(
    e: EnemyEntity,
    dt: number,
    convoy: ConvoyTargetLike,
    convoyDist: number
  ): void {
    const commandPos = convoy.getCommandRigPosition();
    const dx = commandPos.x - e.position.x;
    const dz = commandPos.z - e.position.z;
    e.yaw = Math.atan2(dx, dz);
    e.handle.group.rotation.y = e.yaw;

    // Despawn once convoy has passed well beyond
    if (convoyDist - e.dist > 85) {
      e.alive = false;
      this.removeEnemyVisual(e);
      return;
    }

    const gap = Math.abs(e.dist - convoyDist);
    if (gap > 195) return;

    e.fireTimer -= dt;
    if (e.fireTimer <= 0) {
      if (e.burstRemaining <= 0) {
        e.burstRemaining = 3;
      }
      const muzzleWorld = this.tmpVec;
      if (e.handle.muzzlePoint) {
        e.handle.muzzlePoint.getWorldPosition(muzzleWorld);
      } else {
        muzzleWorld.copy(e.position).add(new THREE.Vector3(0, 1.5, 0));
      }

      // 25% of bursts fire dramatic suppressive tracers near the overwatch camera for battlefield immersion!
      const suppressCamera = Math.random() < 0.25 && this.lastCameraPos.lengthSq() > 1;
      if (suppressCamera) {
        const flybyTarget = this.tmpVec2.copy(this.lastCameraPos);
        flybyTarget.x += (Math.random() - 0.5) * 9;
        flybyTarget.y += (Math.random() - 0.5) * 4;
        flybyTarget.z += (Math.random() - 0.5) * 9;
        const aimDir = this.tmpForward.subVectors(flybyTarget, muzzleWorld).normalize();
        this.particles.emitMuzzleFlash(muzzleWorld, aimDir, true);
        this.particles.emitTracer(muzzleWorld, flybyTarget, 155, true);
      } else {
        const roles: Array<'vanguard' | 'command' | 'rearguard'> = ['vanguard', 'command', 'rearguard'];
        const targetRole = roles[Math.floor(Math.random() * roles.length)];
        const targetPos = convoy.getVehiclePosition?.(targetRole) ?? commandPos;
        const aimDir = this.tmpForward.subVectors(targetPos, muzzleWorld).normalize();
        this.particles.emitMuzzleFlash(muzzleWorld, aimDir, false);
        this.particles.emitTracer(muzzleWorld, targetPos, 150, false);
        convoy.damageVehicle(targetRole, 1.6);
      }

      this.callbacks.onEnemyFire?.(muzzleWorld);
      e.burstRemaining--;
      e.fireTimer = e.burstRemaining > 0 ? 0.16 : 2.1 + Math.random() * 1.4;
    }
  }

  private pickAtgmTargetRole(convoy: ConvoyTargetLike): 'vanguard' | 'rearguard' | 'command' {
    // Smartly target surviving escort cars BEFORE Command Rig so losing 1 car is dramatic, not instant game over!
    const statuses = convoy.getStatuses?.();
    if (statuses) {
      const escorts = statuses.filter(
        (s) => s.alive && (s.role === 'vanguard' || s.role === 'rearguard')
      );
      if (escorts.length > 0) {
        return escorts[0].role as 'vanguard' | 'rearguard';
      }
    }
    return 'command';
  }

  private updateAtgmLauncher(
    e: EnemyEntity,
    dt: number,
    convoy: ConvoyTargetLike,
    convoyDist: number
  ): void {
    const targetRole = this.pickAtgmTargetRole(convoy);
    const targetPos = convoy.getVehiclePosition?.(targetRole) ?? convoy.getCommandRigPosition();

    const dx = targetPos.x - e.position.x;
    const dz = targetPos.z - e.position.z;
    e.yaw = Math.atan2(dx, dz);
    e.handle.group.rotation.y = e.yaw;

    const distToConvoy = Math.abs(e.dist - convoyDist);
    if (distToConvoy > 210) {
      if (e.handle.laserBeam) e.handle.laserBeam.visible = false;
      if (convoyDist - e.dist > 140) {
        e.alive = false;
        this.removeEnemyVisual(e);
      }
      return;
    }

    if (e.rpgCooldown > 0) {
      e.rpgCooldown -= dt;
      if (e.handle.laserBeam) e.handle.laserBeam.visible = false;
      return;
    }

    // Thick pulsing magenta-crimson dual laser lock-on telegraph (4.2s OP-03 / 3.4s OP-04)
    e.lockTimer += dt;
    const urgency = Math.min(1, e.lockTimer / e.lockDuration);

    if (e.handle.laserBeam && e.handle.muzzlePoint) {
      e.handle.laserBeam.visible = true;
      const muzzleWorld = this.tmpVec;
      e.handle.muzzlePoint.getWorldPosition(muzzleWorld);
      const aimWorld = this.tmpVec2.copy(targetPos);
      aimWorld.y += 1.5;

      const beamLen = muzzleWorld.distanceTo(aimWorld);
      const pulseWidth = 1.0 + Math.sin(e.lockTimer * (12 + urgency * 18)) * 0.35;
      e.handle.laserBeam.scale.set(pulseWidth, pulseWidth, beamLen);
      e.handle.laserBeam.lookAt(aimWorld);
    }

    e.rpgWarningCooldown -= dt;
    if (e.rpgWarningCooldown <= 0) {
      e.rpgWarningCooldown = urgency > 0.65 ? 0.28 : 0.6;
      const alertLevel = Math.min(1, 0.55 + urgency * 0.45);
      if (this.callbacks.onMissileLockWarning) {
        this.callbacks.onMissileLockWarning(alertLevel);
      } else {
        this.callbacks.onRpgLockWarning?.(alertLevel);
      }
    }

    if (e.lockTimer >= e.lockDuration) {
      this.fireAtgmMissile(e, targetRole, targetPos);
      e.lockTimer = 0;
      e.rpgCooldown = 9.5;
      if (e.handle.laserBeam) e.handle.laserBeam.visible = false;
    }
  }

  private fireRpgRocket(spotter: EnemyEntity, commandPos: THREE.Vector3): void {
    const startPos = new THREE.Vector3();
    if (spotter.handle.muzzlePoint) {
      spotter.handle.muzzlePoint.getWorldPosition(startPos);
    } else {
      startPos.copy(spotter.position).add(new THREE.Vector3(0, 2.0, 0));
    }

    const targetPos = commandPos.clone();
    targetPos.y += 1.2;

    const dir = new THREE.Vector3().subVectors(targetPos, startPos).normalize();
    const vel = dir.multiplyScalar(RPG_ROCKET_SPEED);

    const group = new THREE.Group();
    const body = new THREE.Mesh(this.rocketGeo, this.rocketMat);
    group.add(body);
    group.position.copy(startPos);
    group.lookAt(targetPos);
    this.scene.add(group);

    this.particles.emitMuzzleFlash(startPos, dir, true);
    this.particles.emitSmoke(startPos, 4, false, 0.9);

    this.rockets.push({
      id: `rocket_rpg_${this.nextId++}`,
      isAtgm: false,
      damage: 22,
      mesh: group,
      position: startPos,
      velocity: vel,
      targetRole: 'command',
      age: 0,
      maxAge: 5.0,
      smokeTimer: 0,
    });
  }

  private fireAtgmMissile(
    launcher: EnemyEntity,
    targetRole: 'vanguard' | 'rearguard' | 'command',
    targetPos: THREE.Vector3
  ): void {
    const startPos = new THREE.Vector3();
    if (launcher.handle.muzzlePoint) {
      launcher.handle.muzzlePoint.getWorldPosition(startPos);
    } else {
      startPos.copy(launcher.position).add(new THREE.Vector3(0, 2.1, 0));
    }

    const aimPos = targetPos.clone();
    aimPos.y += 1.35;

    const dir = new THREE.Vector3().subVectors(aimPos, startPos).normalize();
    const vel = dir.multiplyScalar(ATGM_MISSILE_SPEED);

    const id = `rocket_atgm_${this.nextId++}`;
    const group = new THREE.Group();

    const body = new THREE.Mesh(this.rocketGeo, this.rocketMat);
    body.scale.set(1.6, 1.6, 1.9);
    group.add(body);

    // Large glowing orange-red flare core so players can track & shoot the missile mid-air!
    const flare = new THREE.Mesh(this.atgmCoreGeo, this.atgmCoreMat);
    flare.position.set(0, 0, -0.7);
    group.add(flare);

    // Generous invisible raycastable hitbox tagged with 'barrel' for mid-air interception
    const hitbox = new THREE.Mesh(this.atgmHitboxGeo, this.atgmHitboxMat);
    hitbox.userData = { entityId: id, hitZone: 'barrel' as HitZone };
    group.add(hitbox);

    group.position.copy(startPos);
    group.lookAt(aimPos);
    this.scene.add(group);

    this.particles.emitMuzzleFlash(startPos, dir, true);
    this.particles.emitSmoke(startPos, 7, false, 1.25);

    this.rockets.push({
      id,
      isAtgm: true,
      damage: ATGM_LETHAL_DAMAGE,
      mesh: group,
      hitbox,
      position: startPos,
      velocity: vel,
      targetRole,
      age: 0,
      maxAge: 8.0,
      smokeTimer: 0,
    });
  }

  private updateRockets(dt: number, convoy: ConvoyTargetLike, commandPos: THREE.Vector3): void {
    for (let i = this.rockets.length - 1; i >= 0; i--) {
      const r = this.rockets[i];
      r.age += dt;

      const targetPos = convoy.getVehiclePosition?.(r.targetRole) ?? commandPos;

      // Mild wire-guided homing for ATGM missiles so they visibly track the moving escort car
      if (r.isAtgm) {
        this.tmpVec.copy(targetPos);
        this.tmpVec.y += 1.25;
        this.tmpForward.subVectors(this.tmpVec, r.position).normalize();
        r.velocity.lerp(this.tmpForward.multiplyScalar(ATGM_MISSILE_SPEED), Math.min(1, dt * 3.5));
      }

      r.position.addScaledVector(r.velocity, dt);
      r.mesh.position.copy(r.position);
      if (r.isAtgm) {
        r.mesh.lookAt(this.tmpVec2.copy(r.position).add(r.velocity));
      }

      r.smokeTimer += dt;
      if (r.smokeTimer >= (r.isAtgm ? 0.02 : 0.025)) {
        r.smokeTimer = 0;
        this.particles.emitSmoke(r.position, 1, false, r.isAtgm ? 0.85 : 0.55);
        this.particles.emitFire(r.position, 1, r.isAtgm ? 0.72 : 0.4);
      }

      const distToTarget = r.position.distanceTo(targetPos);
      if (distToTarget < 4.8 || r.position.y <= 0.3 || r.age >= r.maxAge) {
        this.particles.emitExplosion(r.position, r.isAtgm ? 1.85 : 1.35);
        if (r.isAtgm) {
          this.particles.emitDebris(r.position, 10, 1.1);
        }
        const camDist = r.position.distanceTo(this.lastCameraPos);
        this.callbacks.onExplosion?.(r.position, camDist);

        if (distToTarget < 10.5) {
          convoy.damageVehicle(r.targetRole, r.damage);
        }

        this.scene.remove(r.mesh);
        this.rockets.splice(i, 1);
      }
    }
  }

  private computeHighwayPosition(dist: number, laneOffset: number): THREE.Vector3 {
    const pt = this.highway.getPointAt(dist).clone();
    const right = this.highway.getRightAt(dist);
    pt.addScaledVector(right, laneOffset);
    return pt;
  }

  private placeVehicleOnHighway(e: EnemyEntity, dt: number): void {
    const pos = this.computeHighwayPosition(e.dist, e.laneOffset);
    const tangent = this.highway.getTangentAt(e.dist);
    const yaw = Math.atan2(tangent.x, tangent.z) + (e.swerveTimer > 0 ? e.swerveDir * 0.28 : 0);

    e.position.copy(pos);
    e.yaw = yaw;
    e.handle.group.position.copy(pos);
    e.handle.group.rotation.y = yaw;

    // Suspension rock on bullet hits + blown-tire sag/fishtail tilt
    const joltPhase = e.hitJoltTimer > 0 ? Math.sin((e.hitJoltTimer / 0.28) * Math.PI * 2.5) * (e.hitJoltTimer / 0.28) : 0;
    const blownTilt = e.tireBlown ? (e.blownWheelIndex % 2 === 0 ? 0.16 : -0.16) : 0;
    e.handle.group.rotation.z = blownTilt + joltPhase * 0.22 * e.hitJoltSign;
    e.handle.group.rotation.x = joltPhase * 0.1;

    // Spin wheels proportionally to speed
    const wheelSpin = e.speed * dt * 1.4;
    for (let i = 0; i < e.handle.wheels.length; i++) {
      if (e.tireBlown && i === e.blownWheelIndex) continue;
      e.handle.wheels[i].rotation.x += wheelSpin;
    }
  }

  reset(): void {
    for (const e of this.enemies) {
      if (e.alive) {
        this.removeEnemyVisual(e);
      }
    }
    this.enemies = [];

    for (const r of this.rockets) {
      this.scene.remove(r.mesh);
    }
    this.rockets = [];

    this.nextId = 1;
    this.waveCooldown = 2.5;
    this.spotterCooldown = 8.0;
    this.atgmCooldown = this.scenario.tier >= 4 ? 12.0 : 18.0;
    this.squadCooldown = 8.5;
    this.thermalActive = false;
    this.convoyBlockedSpeedFactor = 1.0;
    this.totalVehiclesSpawned = 0;
    this.totalSpottersSpawned = 0;
    this.spawnedRoadblocks.clear();
    this.spawnAllRoadblocks();
  }

  dispose(): void {
    for (const e of this.enemies) {
      if (e.alive) {
        this.scene.remove(e.handle.group);
        e.handle.dispose();
      }
    }
    this.enemies = [];
    for (const bucket of this.meshPool.values()) {
      for (const h of bucket) {
        this.scene.remove(h.group);
        h.dispose();
      }
    }
    this.meshPool.clear();
    for (const r of this.rockets) {
      this.scene.remove(r.mesh);
    }
    this.rockets = [];
    this.rocketGeo.dispose();
    this.rocketMat.dispose();
    this.atgmCoreGeo.dispose();
    this.atgmCoreMat.dispose();
    this.atgmHitboxGeo.dispose();
    this.atgmHitboxMat.dispose();
  }
}
