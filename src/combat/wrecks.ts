import * as THREE from 'three';
import { createWreckMesh } from '../entities/vehicleMesh';
import type { ParticleSystem } from './particles';

export interface BlockingWreckResult {
  wreckId: string;
  dist: number;
  laneOffset: number;
  distanceAhead: number;
  isCollision: boolean;
  pileupTriggered: boolean;
  swerveDirection: -1 | 1;
}

interface ActiveWreck {
  id: string;
  dist: number;
  laneOffset: number;
  position: THREE.Vector3;
  groundY: number;
  vel: THREE.Vector3;
  angVel: THREE.Vector3;
  settled: boolean;
  bounces: number;
  age: number;
  lifetime: number;
  pileupTriggeredAlready: boolean;
  mesh: THREE.Group;
  scorchMesh: THREE.Mesh;
  scorchMat: THREE.MeshBasicMaterial;
  emitTimer: number;
}

const WRECK_LIFETIME_SECONDS = 15.0;
const FRESH_PILEUP_WINDOW_SECONDS = 6.5;
const WRECK_GRAVITY = 22.0;

let cachedScorchTex: THREE.CanvasTexture | null = null;
function getScorchTexture(): THREE.CanvasTexture | null {
  if (cachedScorchTex) return cachedScorchTex;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const grad = ctx.createRadialGradient(128, 128, 12, 128, 128, 124);
  grad.addColorStop(0, 'rgba(8, 6, 5, 0.92)');
  grad.addColorStop(0.45, 'rgba(18, 12, 9, 0.72)');
  grad.addColorStop(0.78, 'rgba(32, 20, 14, 0.28)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedScorchTex = tex;
  return tex;
}

/**
 * Manages physics-driven launching & tumbling burning vehicle wrecks on the highway for 15 seconds,
 * with asphalt scorch decals, flying 3D debris chunks, and pileup detection for trailing technicals.
 */
export class WreckManager {
  private readonly scene: THREE.Scene;
  private readonly particles: ParticleSystem;
  private wrecks: ActiveWreck[] = [];
  private nextId = 1;
  private readonly scorchGeo = new THREE.PlaneGeometry(7.8, 9.6);
  private readonly sharedScorchMat: THREE.MeshBasicMaterial;

  constructor(scene: THREE.Scene, particles: ParticleSystem) {
    this.scene = scene;
    this.particles = particles;
    this.scorchGeo.rotateX(-Math.PI / 2);
    const scorchTex = getScorchTexture();
    this.sharedScorchMat = new THREE.MeshBasicMaterial({
      color: scorchTex ? 0xffffff : 0x110d0b,
      map: scorchTex ?? undefined,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
  }

  spawnWreck(
    dist: number,
    laneOffset: number,
    position: THREE.Vector3,
    yaw: number,
    kind: 'technical' | 'interceptor' | 'roadblock' = 'technical',
    forwardVel?: THREE.Vector3
  ): string {
    const id = `wreck_${this.nextId++}`;
    const mesh = createWreckMesh(kind);
    const groundY = position.y;
    mesh.position.copy(position);
    mesh.position.y = groundY + 0.35;
    mesh.rotation.y = yaw + (Math.random() - 0.5) * 0.35;
    this.scene.add(mesh);

    // Asphalt scorch decal beneath the detonation site (reuses pre-compiled scorch texture)
    const scorchMat = this.sharedScorchMat.clone();
    const scorchMesh = new THREE.Mesh(this.scorchGeo, scorchMat);
    scorchMesh.position.set(position.x, groundY + 0.06, position.z);
    scorchMesh.rotation.y = yaw;
    if (kind === 'roadblock') {
      scorchMesh.scale.set(1.45, 1, 1.35);
    }
    this.scene.add(scorchMesh);

    // Physics launch velocity & 3D tumble
    const isHeavy = kind === 'roadblock';
    const launchVel = new THREE.Vector3(
      (Math.random() - 0.5) * (isHeavy ? 4.5 : 8.5),
      isHeavy ? 5.2 + Math.random() * 2.2 : 6.8 + Math.random() * 3.4,
      (Math.random() - 0.5) * (isHeavy ? 4.5 : 8.5)
    );
    if (forwardVel && !isHeavy) {
      launchVel.addScaledVector(forwardVel, 0.55);
    }

    const spinScale = isHeavy ? 1.8 : 4.2;
    const angVel = new THREE.Vector3(
      (Math.random() - 0.5) * spinScale,
      (Math.random() - 0.5) * spinScale * 0.9,
      (Math.random() > 0.5 ? 1 : -1) * (1.8 + Math.random() * spinScale * 0.7)
    );

    this.wrecks.push({
      id,
      dist,
      laneOffset,
      position: position.clone(),
      groundY,
      vel: launchVel,
      angVel,
      settled: false,
      bounces: 0,
      age: 0,
      lifetime: WRECK_LIFETIME_SECONDS,
      pileupTriggeredAlready: false,
      mesh,
      scorchMesh,
      scorchMat,
      emitTimer: 0,
    });

    const blastScale = kind === 'roadblock' ? 1.55 : kind === 'interceptor' ? 1.3 : 1.15;
    this.particles.emitExplosion(position, blastScale);
    this.particles.emitDebris(
      position,
      kind === 'roadblock' ? 15 : 12,
      kind === 'roadblock' ? 1.25 : 1.0,
      forwardVel
    );

    return id;
  }

  /**
   * Checks if a burning wreck blocks a trailing enemy at (dist, laneOffset).
   * Returns collision / swerve guidance, and sets `pileupTriggered = true`
   * when a trailing vehicle crashes into a fresh burning wreck.
   */
  getBlockingWreck(
    dist: number,
    laneOffset: number,
    lookaheadMeters = 28
  ): BlockingWreckResult | null {
    let closest: ActiveWreck | null = null;
    let closestAhead = Infinity;

    for (const w of this.wrecks) {
      const ahead = w.dist - dist;
      if (ahead < -2.5 || ahead > lookaheadMeters) continue;
      if (Math.abs(w.laneOffset - laneOffset) > 3.6) continue;

      if (ahead < closestAhead) {
        closestAhead = ahead;
        closest = w;
      }
    }

    if (!closest) return null;

    const lateralGap = Math.abs(closest.laneOffset - laneOffset);
    const isCollision = closestAhead <= 5.8 && closestAhead >= -2.0 && lateralGap <= 2.9;

    let pileupTriggered = false;
    if (isCollision && !closest.pileupTriggeredAlready && closest.age <= FRESH_PILEUP_WINDOW_SECONDS) {
      closest.pileupTriggeredAlready = true;
      pileupTriggered = true;
      this.particles.emitExplosion(closest.position, 1.3);
      this.particles.emitDebris(closest.position, 10, 1.0);
    }

    const swerveDirection: -1 | 1 = laneOffset >= closest.laneOffset ? 1 : -1;

    return {
      wreckId: closest.id,
      dist: closest.dist,
      laneOffset: closest.laneOffset,
      distanceAhead: Math.max(0, closestAhead),
      isCollision,
      pileupTriggered,
      swerveDirection,
    };
  }

  getActiveCount(): number {
    return this.wrecks.length;
  }

  update(dt: number): void {
    const clampedDt = Math.min(dt, 0.1);
    for (let i = this.wrecks.length - 1; i >= 0; i--) {
      const w = this.wrecks[i];
      w.age += clampedDt;

      if (w.age >= w.lifetime) {
        this.removeWreckAt(i);
        continue;
      }

      // Physics launch, 3D tumble, and asphalt bounce before settling
      if (!w.settled) {
        w.vel.y -= WRECK_GRAVITY * clampedDt;
        w.mesh.position.addScaledVector(w.vel, clampedDt);

        w.mesh.rotation.x += w.angVel.x * clampedDt;
        w.mesh.rotation.y += w.angVel.y * clampedDt;
        w.mesh.rotation.z += w.angVel.z * clampedDt;

        const floorY = w.groundY + 0.45;
        if (w.mesh.position.y <= floorY && w.vel.y < 0) {
          w.mesh.position.y = floorY;
          if (w.bounces === 0 && Math.abs(w.vel.y) > 2.8) {
            w.bounces++;
            w.vel.y = -w.vel.y * 0.34;
            w.vel.x *= 0.45;
            w.vel.z *= 0.45;
            w.angVel.multiplyScalar(0.42);
            this.particles.emitImpactSparks(w.mesh.position, undefined, true);
            this.particles.emitDust(w.mesh.position, 6, 1.35);
          } else {
            w.settled = true;
            w.vel.set(0, 0, 0);
            w.angVel.set(0, 0, 0);
            // Snap to a grounded tilted/overturned resting angle
            const flipped = Math.abs(Math.sin(w.mesh.rotation.z)) > 0.72;
            w.mesh.rotation.x = THREE.MathUtils.clamp(w.mesh.rotation.x, -0.22, 0.22);
            w.mesh.rotation.z = flipped
              ? Math.PI * (w.mesh.rotation.z >= 0 ? 0.92 : -0.92)
              : THREE.MathUtils.clamp(w.mesh.rotation.z, -0.35, 0.35);
            w.mesh.position.y = flipped ? w.groundY + 0.95 : w.groundY + 0.35;
          }
        }

        // Keep emission & scorch center synced as the wreck tumbles
        w.position.copy(w.mesh.position);
        w.scorchMesh.position.set(w.mesh.position.x, w.groundY + 0.06, w.mesh.position.z);
      }

      // Sink/fade out smoothly in the final 1.8s
      const remaining = w.lifetime - w.age;
      if (remaining < 1.8) {
        const s = Math.max(0.05, remaining / 1.8);
        w.mesh.scale.setScalar(s);
        w.scorchMat.opacity = 0.88 * s;
      }

      w.emitTimer += clampedDt;
      if (w.emitTimer >= 0.07) {
        w.emitTimer = 0;
        if (remaining > 1.8) {
          this.particles.emitFire(w.position, 2, 1.25);
          this.particles.emitEmbers(w.position, 2, 1.1);
        }
        this.particles.emitSmoke(w.position, 2, true, 1.4);
      }
    }
  }

  reset(): void {
    for (let i = this.wrecks.length - 1; i >= 0; i--) {
      this.removeWreckAt(i);
    }
    this.nextId = 1;
  }

  dispose(): void {
    this.reset();
    this.scorchGeo.dispose();
  }

  private removeWreckAt(index: number): void {
    const w = this.wrecks[index];
    this.scene.remove(w.mesh);
    this.scene.remove(w.scorchMesh);
    w.scorchMat.dispose();
    w.mesh.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    });
    this.wrecks.splice(index, 1);
  }
}
