import * as THREE from 'three';
import { RIFLES } from '../config';
import type { HitMarkerEvent, HitZone, RifleConfig } from '../types';
import type { EnemyManager } from '../entities/enemies';
import type { HazardManager } from '../entities/hazards';
import type { HitboxUserData } from '../entities/vehicleMesh';
import type { ParticleSystem } from './particles';

export interface ProjectileHitInfo {
  entityId: string | null;
  hitZone: HitZone | 'terrain';
  point: THREE.Vector3;
  distance: number;
  weakPoint: boolean;
  killed: boolean;
  hitMarker?: HitMarkerEvent;
}

export interface BallisticsCallbacks {
  onHit?: (info: ProjectileHitInfo) => void;
  onHitChassis?: () => void;
  onHitWeakpoint?: () => void;
  onBarrelDetonated?: (hitPoint: THREE.Vector3) => void;
}

const MAX_TRAIL_SEGMENTS = 64;
const MAX_TRAIL_POINTS = MAX_TRAIL_SEGMENTS + 1;
const VERTICES_PER_SEGMENT = 12; // 2 crossed quads = 4 tris = 12 vertices
const POOL_SIZE = 8;

interface PooledProjectile {
  inUse: boolean;
  origin: THREE.Vector3;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  gravity: number;
  damageMult: number;
  age: number;
  maxAge: number;
  alive: boolean;
  trailPoints: THREE.Vector3[];
  trailPointCount: number;
  trailPositions: Float32Array;
  trailPosAttr: THREE.BufferAttribute;
  trailGeo: THREE.BufferGeometry;
  trailMesh: THREE.Mesh;
  trailMaterial: THREE.MeshBasicMaterial;
  tracerHead: THREE.Mesh;
  trailFadeAge: number;
}

const VAPOR_TRAIL_FADE_SECONDS = 0.6;
const SUB_STEPS_PER_FRAME = 4;
const VAPOR_HALF_WIDTH = 0.055;

/**
 * Simulates physical sniper projectiles with sub-stepped segment raycasting,
 * live laser rangefinder, and a zero-allocation pooled vapor-trail ribbon system
 * (8 pre-allocated slots with fixed Float32Array DynamicDrawUsage VBOs).
 */
export class BallisticsSystem {
  private readonly scene: THREE.Scene;
  private readonly enemies: EnemyManager;
  private readonly hazards: HazardManager;
  private readonly particles: ParticleSystem;
  private readonly callbacks: BallisticsCallbacks;
  private rifle: RifleConfig = RIFLES.m24_tactical;

  private readonly pool: PooledProjectile[] = [];
  private activeCount = 0;
  private readonly combinedTargets: THREE.Object3D[] = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly segDir = new THREE.Vector3();
  private readonly nextPos = new THREE.Vector3();
  private readonly sideVec = new THREE.Vector3();
  private readonly upVec = new THREE.Vector3(0, 1, 0);
  private readonly muzzlePos = new THREE.Vector3();
  private readonly lookTarget = new THREE.Vector3();
  private readonly dirNorm = new THREE.Vector3();
  private readonly visualStart = new THREE.Vector3();
  private readonly tracerGeo = new THREE.BoxGeometry(0.11, 0.11, 2.2);
  private readonly tracerMat = new THREE.MeshBasicMaterial({
    color: 0xfff1b5,
    toneMapped: false,
  });

  constructor(
    scene: THREE.Scene,
    enemies: EnemyManager,
    hazards: HazardManager,
    particles: ParticleSystem,
    callbacks: BallisticsCallbacks = {}
  ) {
    this.scene = scene;
    this.enemies = enemies;
    this.hazards = hazards;
    this.particles = particles;
    this.callbacks = callbacks;

    // Pre-allocate 8 pooled projectile slots with fixed DynamicDrawUsage VBOs
    for (let i = 0; i < POOL_SIZE; i++) {
      const trailPositions = new Float32Array(MAX_TRAIL_SEGMENTS * VERTICES_PER_SEGMENT * 3);
      const trailPosAttr = new THREE.BufferAttribute(trailPositions, 3);
      trailPosAttr.setUsage(THREE.DynamicDrawUsage);

      const trailGeo = new THREE.BufferGeometry();
      trailGeo.setAttribute('position', trailPosAttr);
      trailGeo.setDrawRange(0, 0);

      const trailMaterial = new THREE.MeshBasicMaterial({
        color: 0xf7fbff,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      });

      const trailMesh = new THREE.Mesh(trailGeo, trailMaterial);
      trailMesh.frustumCulled = false;
      trailMesh.matrixAutoUpdate = false;
      trailMesh.visible = false;
      this.scene.add(trailMesh);

      const tracerHead = new THREE.Mesh(this.tracerGeo, this.tracerMat);
      tracerHead.matrixAutoUpdate = false;
      tracerHead.visible = false;
      this.scene.add(tracerHead);

      const trailPoints: THREE.Vector3[] = [];
      for (let k = 0; k < MAX_TRAIL_POINTS; k++) {
        trailPoints.push(new THREE.Vector3());
      }

      this.pool.push({
        inUse: false,
        origin: new THREE.Vector3(),
        position: new THREE.Vector3(),
        velocity: new THREE.Vector3(),
        gravity: RIFLES.m24_tactical.gravity,
        damageMult: RIFLES.m24_tactical.damageMult,
        age: 0,
        maxAge: 2.0,
        alive: false,
        trailPoints,
        trailPointCount: 0,
        trailPositions,
        trailPosAttr,
        trailGeo,
        trailMesh,
        trailMaterial,
        tracerHead,
        trailFadeAge: 0,
      });
    }
  }

  /**
   * Switches active sniper rifle ballistics (velocity, gravity drop, max range, damage multiplier)
   * and syncs EnemyManager's Standard-mode Lead Pip calculation.
   */
  setRifle(rifle: RifleConfig): void {
    this.rifle = rifle;
    this.enemies.setRifle(rifle);
  }

  private acquireSlot(): PooledProjectile {
    let oldestFading: PooledProjectile | null = null;
    let oldestAny = this.pool[0];

    for (let i = 0; i < this.pool.length; i++) {
      const slot = this.pool[i];
      if (!slot.inUse) {
        this.activeCount++;
        return slot;
      }
      if (!slot.alive && (!oldestFading || slot.trailFadeAge > oldestFading.trailFadeAge)) {
        oldestFading = slot;
      }
      if (slot.age > oldestAny.age) {
        oldestAny = slot;
      }
    }
    return oldestFading ?? oldestAny;
  }

  /**
   * Fires a zero-spread physical round from `origin` along unit `direction`
   * using the active rifle's muzzle velocity, flat gravity curve, and max range.
   */
  fire(origin: THREE.Vector3, direction: THREE.Vector3, scoped = false): void {
    this.dirNorm.copy(direction).normalize();
    this.visualStart.copy(origin).addScaledVector(this.dirNorm, 2.2);

    if (!scoped) {
      this.sideVec.crossVectors(this.dirNorm, this.upVec);
      if (this.sideVec.lengthSq() > 1e-4) {
        this.sideVec.normalize();
      } else {
        this.sideVec.set(1, 0, 0);
      }
      this.muzzlePos
        .copy(origin)
        .addScaledVector(this.dirNorm, 2.15)
        .addScaledVector(this.sideVec, 0.28)
        .addScaledVector(this.upVec, -0.22);
      this.particles.emitRifleMuzzleFlash(this.muzzlePos, this.dirNorm);
    }

    const slot = this.acquireSlot();
    slot.inUse = true;
    slot.alive = true;
    slot.origin.copy(origin);
    slot.position.copy(origin);
    slot.velocity.copy(this.dirNorm).multiplyScalar(this.rifle.bulletVelocity);
    slot.gravity = this.rifle.gravity;
    slot.damageMult = this.rifle.damageMult;
    slot.age = 0;
    slot.maxAge = this.rifle.maxRange / Math.max(100, this.rifle.bulletVelocity) + 0.25;
    slot.trailFadeAge = 0;

    slot.trailPoints[0].copy(this.visualStart);
    slot.trailPointCount = 1;
    slot.trailGeo.setDrawRange(0, 0);
    slot.trailMaterial.opacity = 0.72;
    slot.trailMesh.visible = true;

    slot.tracerHead.position.copy(this.visualStart);
    this.lookTarget.copy(this.visualStart).add(this.dirNorm);
    slot.tracerHead.lookAt(this.lookTarget);
    slot.tracerHead.updateMatrix();
    slot.tracerHead.visible = true;
  }

  /**
   * Live laser rangefinder at crosshair center. Returns distance in meters (up to 1800m) or null.
   */
  getRangefinderDistance(ray: THREE.Ray, targets: THREE.Object3D[]): number | null {
    if (targets.length === 0) return null;
    this.raycaster.ray.copy(ray);
    this.raycaster.near = 1;
    this.raycaster.far = Math.max(1800, this.rifle.maxRange);
    const hits = this.raycaster.intersectObjects(targets, false);
    if (hits.length === 0) return null;
    return Math.round(hits[0].distance);
  }

  /**
   * Advances all active projectiles with sub-stepped raycasting and fades vapor ribbons.
   */
  update(dt: number, terrainTargets: THREE.Object3D[] = []): void {
    const clampedDt = Math.min(dt, 0.1);
    if (this.activeCount === 0) return;

    const enemyTargets = this.enemies.getRaycastTargets();
    const hazardTargets = this.hazards.getRaycastTargets();
    const combinedTargets = this.combinedTargets;
    combinedTargets.length = 0;
    for (let j = 0; j < enemyTargets.length; j++) combinedTargets.push(enemyTargets[j]);
    for (let j = 0; j < hazardTargets.length; j++) combinedTargets.push(hazardTargets[j]);
    for (let j = 0; j < terrainTargets.length; j++) combinedTargets.push(terrainTargets[j]);

    const subDt = clampedDt / SUB_STEPS_PER_FRAME;

    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i];
      if (!p.inUse) continue;

      if (p.alive) {
        for (let step = 0; step < SUB_STEPS_PER_FRAME; step++) {
          if (!p.alive) break;
          p.age += subDt;

          p.velocity.y -= p.gravity * subDt;
          this.nextPos.copy(p.position).addScaledVector(p.velocity, subDt);

          this.segDir.subVectors(this.nextPos, p.position);
          const segLen = this.segDir.length();
          if (segLen > 0.0001) {
            this.segDir.divideScalar(segLen);
            this.raycaster.set(p.position, this.segDir);
            this.raycaster.near = 0;
            this.raycaster.far = segLen;

            const hits = this.raycaster.intersectObjects(combinedTargets, false);
            if (hits.length > 0) {
              const hit = hits[0];
              p.position.copy(hit.point);
              this.appendTrailPoint(p, hit.point);
              p.alive = false;
              this.handleImpact(p, hit);
              break;
            }
          }

          p.position.copy(this.nextPos);

          if (p.position.y < -15 || p.age >= p.maxAge) {
            p.alive = false;
          }
        }

        this.appendTrailPoint(p, p.position);
        this.rebuildTrailRibbon(p);

        if (p.alive) {
          p.tracerHead.position.copy(p.position);
          this.nextPos.copy(p.position).add(p.velocity);
          p.tracerHead.lookAt(this.nextPos);
          p.tracerHead.updateMatrix();
        } else {
          p.tracerHead.visible = false;
        }
      } else {
        p.tracerHead.visible = false;
        p.trailFadeAge += clampedDt;
        const fade = Math.max(0, 1 - p.trailFadeAge / VAPOR_TRAIL_FADE_SECONDS);
        p.trailMaterial.opacity = 0.72 * fade * fade;

        if (p.trailFadeAge >= VAPOR_TRAIL_FADE_SECONDS) {
          p.inUse = false;
          p.trailMesh.visible = false;
          p.tracerHead.visible = false;
          p.trailGeo.setDrawRange(0, 0);
          this.activeCount = Math.max(0, this.activeCount - 1);
        }
      }
    }
  }

  private appendTrailPoint(p: PooledProjectile, pt: THREE.Vector3): void {
    if (p.trailPointCount < MAX_TRAIL_POINTS) {
      p.trailPoints[p.trailPointCount++].copy(pt);
    } else {
      // Update final tip point if projectile exceeds 64 frames
      p.trailPoints[MAX_TRAIL_POINTS - 1].copy(pt);
    }
  }

  private handleImpact(p: PooledProjectile, hit: THREE.Intersection): void {
    const userData = hit.object.userData as Partial<HitboxUserData> | undefined;
    const distance = Math.round(p.origin.distanceTo(hit.point));

    if (userData && userData.entityId && userData.hitZone) {
      if (userData.hitZone === 'barrel' && this.hazards.hasEntity(userData.entityId)) {
        const detonated = this.hazards.applyHit(userData.entityId);
        if (detonated) {
          this.callbacks.onHitWeakpoint?.();
          this.callbacks.onBarrelDetonated?.(hit.point.clone());
          this.callbacks.onHit?.({
            entityId: userData.entityId,
            hitZone: 'barrel',
            point: hit.point.clone(),
            distance,
            weakPoint: true,
            killed: true,
            hitMarker: {
              kind: 'kill',
              label: 'FUEL DETONATION',
              points: 250,
            },
          });
          return;
        }
      }

      if (this.enemies.hasEntity(userData.entityId)) {
        const res = this.enemies.applyHit(
          userData.entityId,
          userData.hitZone,
          hit.point,
          p.damageMult
        );
        if (res.hit) {
          if (res.weakPoint) {
            this.callbacks.onHitWeakpoint?.();
          } else {
            this.callbacks.onHitChassis?.();
          }
          this.callbacks.onHit?.({
            entityId: userData.entityId,
            hitZone: userData.hitZone,
            point: hit.point.clone(),
            distance,
            weakPoint: res.weakPoint,
            killed: res.killed,
            hitMarker: res.hitMarker,
          });
          return;
        }
      }
    }

    const normal = hit.face?.normal;
    this.particles.emitTerrainImpact(hit.point, normal);
    this.callbacks.onHit?.({
      entityId: null,
      hitZone: 'terrain',
      point: hit.point.clone(),
      distance,
      weakPoint: false,
      killed: false,
    });
  }

  /**
   * Updates the pre-allocated DynamicDrawUsage ribbon VBO in-place with zero allocations.
   */
  private rebuildTrailRibbon(p: PooledProjectile): void {
    const pts = p.trailPoints;
    const n = p.trailPointCount;
    if (n < 2) {
      p.trailGeo.setDrawRange(0, 0);
      return;
    }

    const positions = p.trailPositions;
    let offset = 0;

    for (let i = 0; i < n - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];

      this.segDir.subVectors(b, a);
      if (this.segDir.lengthSq() < 1e-6) continue;
      this.segDir.normalize();

      this.sideVec.crossVectors(this.segDir, this.upVec);
      if (this.sideVec.lengthSq() < 1e-4) {
        this.sideVec.set(1, 0, 0);
      } else {
        this.sideVec.normalize();
      }

      const wA = VAPOR_HALF_WIDTH * (0.6 + (i / n) * 0.9);
      const wB = VAPOR_HALF_WIDTH * (0.6 + ((i + 1) / n) * 0.9);

      const sxA = this.sideVec.x * wA;
      const syA = this.sideVec.y * wA;
      const szA = this.sideVec.z * wA;
      const sxB = this.sideVec.x * wB;
      const syB = this.sideVec.y * wB;
      const szB = this.sideVec.z * wB;

      // Ribbon 1 (horizontal spread)
      positions[offset++] = a.x - sxA; positions[offset++] = a.y - syA; positions[offset++] = a.z - szA;
      positions[offset++] = a.x + sxA; positions[offset++] = a.y + syA; positions[offset++] = a.z + szA;
      positions[offset++] = b.x + sxB; positions[offset++] = b.y + syB; positions[offset++] = b.z + szB;

      positions[offset++] = a.x - sxA; positions[offset++] = a.y - syA; positions[offset++] = a.z - szA;
      positions[offset++] = b.x + sxB; positions[offset++] = b.y + syB; positions[offset++] = b.z + szB;
      positions[offset++] = b.x - sxB; positions[offset++] = b.y - syB; positions[offset++] = b.z - szB;

      // Ribbon 2 (vertical spread)
      positions[offset++] = a.x; positions[offset++] = a.y - wA; positions[offset++] = a.z;
      positions[offset++] = a.x; positions[offset++] = a.y + wA; positions[offset++] = a.z;
      positions[offset++] = b.x; positions[offset++] = b.y + wB; positions[offset++] = b.z;

      positions[offset++] = a.x; positions[offset++] = a.y - wA; positions[offset++] = a.z;
      positions[offset++] = b.x; positions[offset++] = b.y + wB; positions[offset++] = b.z;
      positions[offset++] = b.x; positions[offset++] = b.y - wB; positions[offset++] = b.z;
    }

    p.trailPosAttr.needsUpdate = true;
    p.trailGeo.setDrawRange(0, offset / 3);
  }

  reset(): void {
    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i];
      p.inUse = false;
      p.alive = false;
      p.trailPointCount = 0;
      p.trailMesh.visible = false;
      p.tracerHead.visible = false;
      p.trailGeo.setDrawRange(0, 0);
    }
    this.activeCount = 0;
  }

  dispose(): void {
    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i];
      this.scene.remove(p.trailMesh);
      this.scene.remove(p.tracerHead);
      p.trailGeo.dispose();
      p.trailMaterial.dispose();
    }
    this.pool.length = 0;
    this.activeCount = 0;
    this.tracerGeo.dispose();
    this.tracerMat.dispose();
  }
}
