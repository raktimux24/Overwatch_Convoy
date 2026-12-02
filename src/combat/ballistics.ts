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

interface ActiveProjectile {
  origin: THREE.Vector3;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  gravity: number;
  damageMult: number;
  age: number;
  maxAge: number;
  alive: boolean;
  trailPoints: THREE.Vector3[];
  trailMesh: THREE.Mesh;
  trailMaterial: THREE.MeshBasicMaterial;
  tracerHead: THREE.Mesh;
  trailFadeAge: number;
}

const VAPOR_TRAIL_FADE_SECONDS = 0.6;
const SUB_STEPS_PER_FRAME = 4;
const VAPOR_HALF_WIDTH = 0.055;

/**
 * Simulates physical sniper projectiles (450 m/s, 22 m/s^2 gravity drop),
 * sub-stepped segment raycasting against enemies, fuel drums, and terrain,
 * translucent white fading vapor trail ribbons, and live laser rangefinder.
 */
export class BallisticsSystem {
  private readonly scene: THREE.Scene;
  private readonly enemies: EnemyManager;
  private readonly hazards: HazardManager;
  private readonly particles: ParticleSystem;
  private readonly callbacks: BallisticsCallbacks;
  private rifle: RifleConfig = RIFLES.m24_tactical;

  private projectiles: ActiveProjectile[] = [];
  private readonly combinedTargets: THREE.Object3D[] = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly segDir = new THREE.Vector3();
  private readonly nextPos = new THREE.Vector3();
  private readonly sideVec = new THREE.Vector3();
  private readonly upVec = new THREE.Vector3(0, 1, 0);
  private readonly muzzlePos = new THREE.Vector3();
  private readonly lookTarget = new THREE.Vector3();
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
  }

  /**
   * Switches active sniper rifle ballistics (velocity, gravity drop, max range, damage multiplier)
   * and syncs EnemyManager's Standard-mode Lead Pip calculation.
   */
  setRifle(rifle: RifleConfig): void {
    this.rifle = rifle;
    this.enemies.setRifle(rifle);
  }

  /**
   * Fires a zero-spread physical round from `origin` along unit `direction`
   * using the active rifle's muzzle velocity, flat gravity curve, and max range.
   */
  fire(origin: THREE.Vector3, direction: THREE.Vector3, scoped = false): void {
    const dirNorm = direction.clone().normalize();
    const startPos = origin.clone();
    const vel = dirNorm.clone().multiplyScalar(this.rifle.bulletVelocity);
    const maxAge = this.rifle.maxRange / Math.max(100, this.rifle.bulletVelocity) + 0.25;

    // Offset initial vapor trail slightly forward so it doesn't clip the camera near plane
    const visualStart = startPos.clone().addScaledVector(dirNorm, 2.2);

    // Emit crisp bloom-ready rifle muzzle flash at weapon barrel offset when firing unscoped
    if (!scoped) {
      this.sideVec.crossVectors(dirNorm, this.upVec);
      if (this.sideVec.lengthSq() > 1e-4) {
        this.sideVec.normalize();
      } else {
        this.sideVec.set(1, 0, 0);
      }
      this.muzzlePos
        .copy(startPos)
        .addScaledVector(dirNorm, 2.15)
        .addScaledVector(this.sideVec, 0.28)
        .addScaledVector(this.upVec, -0.22);
      this.particles.emitRifleMuzzleFlash(this.muzzlePos, dirNorm);
    }

    const trailGeo = new THREE.BufferGeometry();
    const trailMat = new THREE.MeshBasicMaterial({
      color: 0xf7fbff,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    const trailMesh = new THREE.Mesh(trailGeo, trailMat);
    trailMesh.frustumCulled = false;
    trailMesh.matrixAutoUpdate = false;
    this.scene.add(trailMesh);

    const tracerHead = new THREE.Mesh(this.tracerGeo, this.tracerMat);
    tracerHead.matrixAutoUpdate = false;
    tracerHead.position.copy(visualStart);
    this.lookTarget.copy(visualStart).add(dirNorm);
    tracerHead.lookAt(this.lookTarget);
    tracerHead.updateMatrix();
    this.scene.add(tracerHead);

    this.projectiles.push({
      origin: startPos.clone(),
      position: startPos,
      velocity: vel,
      gravity: this.rifle.gravity,
      damageMult: this.rifle.damageMult,
      age: 0,
      maxAge,
      alive: true,
      trailPoints: [visualStart],
      trailMesh,
      trailMaterial: trailMat,
      tracerHead,
      trailFadeAge: 0,
    });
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
    if (this.projectiles.length === 0) return;

    const enemyTargets = this.enemies.getRaycastTargets();
    const hazardTargets = this.hazards.getRaycastTargets();
    const combinedTargets = this.combinedTargets;
    combinedTargets.length = 0;
    for (let j = 0; j < enemyTargets.length; j++) combinedTargets.push(enemyTargets[j]);
    for (let j = 0; j < hazardTargets.length; j++) combinedTargets.push(hazardTargets[j]);
    for (let j = 0; j < terrainTargets.length; j++) combinedTargets.push(terrainTargets[j]);

    const subDt = clampedDt / SUB_STEPS_PER_FRAME;

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];

      if (p.alive) {
        for (let step = 0; step < SUB_STEPS_PER_FRAME; step++) {
          if (!p.alive) break;
          p.age += subDt;

          // Symplectic Euler ballistic drop using active rifle gravity
          p.velocity.y -= p.gravity * subDt;
          this.nextPos.copy(p.position).addScaledVector(p.velocity, subDt);

          // Segment raycast from p.position -> this.nextPos so 450 m/s rounds never tunnel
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
              p.trailPoints.push(hit.point.clone());
              p.alive = false;
              this.handleImpact(p, hit);
              break;
            }
          }

          p.position.copy(this.nextPos);

          // Ground floor safety fallback
          if (p.position.y < -15 || p.age >= p.maxAge) {
            p.alive = false;
          }
        }

        // Record trail point once per frame for smooth curved arc
        p.trailPoints.push(p.position.clone());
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
          this.removeProjectileAt(i);
        }
      }
    }
  }

  private handleImpact(p: ActiveProjectile, hit: THREE.Intersection): void {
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

    // Terrain / canyon rock / asphalt miss: big high-visibility dust/dirt geyser plume + ricochet sparks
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
   * Builds a crossed-ribbon mesh along the bullet's parabolic trajectory
   * so the translucent white vapor trail is clearly visible from any angle.
   */
  private rebuildTrailRibbon(p: ActiveProjectile): void {
    const pts = p.trailPoints;
    const n = pts.length;
    if (n < 2) return;

    // 2 crossed ribbons (horizontal + vertical) => 2 * (n - 1) quads => 12 vertices per segment
    const positions = new Float32Array((n - 1) * 12 * 3);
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

      // Taper width slightly thicker further downrange so it stays readable through 8x scope
      const wA = VAPOR_HALF_WIDTH * (0.6 + (i / n) * 0.9);
      const wB = VAPOR_HALF_WIDTH * (0.6 + ((i + 1) / n) * 0.9);

      const sxA = this.sideVec.x * wA;
      const syA = this.sideVec.y * wA;
      const szA = this.sideVec.z * wA;
      const sxB = this.sideVec.x * wB;
      const syB = this.sideVec.y * wB;
      const szB = this.sideVec.z * wB;

      // Ribbon 1 (horizontal spread)
      // Tri 1
      positions[offset++] = a.x - sxA; positions[offset++] = a.y - syA; positions[offset++] = a.z - szA;
      positions[offset++] = a.x + sxA; positions[offset++] = a.y + syA; positions[offset++] = a.z + szA;
      positions[offset++] = b.x + sxB; positions[offset++] = b.y + syB; positions[offset++] = b.z + szB;
      // Tri 2
      positions[offset++] = a.x - sxA; positions[offset++] = a.y - syA; positions[offset++] = a.z - szA;
      positions[offset++] = b.x + sxB; positions[offset++] = b.y + syB; positions[offset++] = b.z + szB;
      positions[offset++] = b.x - sxB; positions[offset++] = b.y - syB; positions[offset++] = b.z - szB;

      // Ribbon 2 (vertical spread)
      // Tri 1
      positions[offset++] = a.x; positions[offset++] = a.y - wA; positions[offset++] = a.z;
      positions[offset++] = a.x; positions[offset++] = a.y + wA; positions[offset++] = a.z;
      positions[offset++] = b.x; positions[offset++] = b.y + wB; positions[offset++] = b.z;
      // Tri 2
      positions[offset++] = a.x; positions[offset++] = a.y - wA; positions[offset++] = a.z;
      positions[offset++] = b.x; positions[offset++] = b.y + wB; positions[offset++] = b.z;
      positions[offset++] = b.x; positions[offset++] = b.y - wB; positions[offset++] = b.z;
    }

    p.trailMesh.geometry.dispose();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions.subarray(0, offset), 3));
    p.trailMesh.geometry = geo;
  }

  private removeProjectileAt(index: number): void {
    const p = this.projectiles[index];
    this.scene.remove(p.trailMesh);
    this.scene.remove(p.tracerHead);
    p.trailMesh.geometry.dispose();
    p.trailMaterial.dispose();
    this.projectiles.splice(index, 1);
  }

  reset(): void {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      this.removeProjectileAt(i);
    }
  }

  dispose(): void {
    this.reset();
    this.tracerGeo.dispose();
    this.tracerMat.dispose();
  }
}
