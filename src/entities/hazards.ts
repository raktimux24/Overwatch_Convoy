import * as THREE from 'three';
import { SCENARIOS, SCORE_BARREL_CHAIN } from '../config';
import type { ScenarioConfig } from '../types';
import type { ParticleSystem } from '../combat/particles';
import { createFuelDrumMesh, type VehicleMeshHandle } from './vehicleMesh';

export interface HighwaySplineLike {
  getPointAt(dist: number): THREE.Vector3;
  getTangentAt(dist: number): THREE.Vector3;
  getRightAt(dist: number): THREE.Vector3;
  getCliffLedgePosition(dist: number, side: -1 | 1): THREE.Vector3;
  getRoadWidth(): number;
}

export interface HazardExplosionEvent {
  position: THREE.Vector3;
  radius: number;
  damage: number;
  chained: boolean;
  scoreBonus: number;
}

interface FuelDrumCluster {
  id: string;
  dist: number;
  laneOffset: number;
  position: THREE.Vector3;
  alive: boolean;
  fuseTimer: number;
  handle: VehicleMeshHandle;
}

/** Default Tier 1 roadblock distances (kept exported for backwards compatibility). */
export const ROADBLOCK_DISTANCES: readonly number[] = [620, 1320, 2020, 2620];

/**
 * Computes scenario-specific roadblock & chicane distances dynamically across `scenario.distance`:
 * - Tier 1 (canyon_dusk): 4 roadblocks
 * - Tier 2 (arctic_ridge): 5 roadblocks
 * - Tier 3 (night_corridor): 6 roadblock chokepoints
 * - Tier 4 (volcanic_caldera): 8 fortified roadblock & chicane chokepoints
 */
export function getRoadblockDistancesForScenario(scenario: ScenarioConfig): number[] {
  if (scenario.id === 'canyon_dusk') {
    return [620, 1320, 2020, 2620];
  }
  const count = scenario.tier === 2 ? 5 : scenario.tier === 3 ? 6 : 8;
  const start = scenario.tier >= 4 ? 380 : 440;
  const end = Math.max(start + 400, scenario.distance - 240);
  const step = (end - start) / Math.max(1, count - 1);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    out.push(Math.round(start + step * i));
  }
  return out;
}

const BARREL_BLAST_RADIUS = 18.0;
const BARREL_BLAST_DAMAGE = 350;

/**
 * Manages explosive fuel drum clusters along the highway for the active scenario.
 * Shooting any drum triggers an 18m chain explosion damaging nearby
 * enemies, roadblock rigs, and chaining adjacent drums.
 */
export class HazardManager {
  private readonly scene: THREE.Scene;
  private readonly highway: HighwaySplineLike;
  private readonly particles: ParticleSystem;
  private readonly onExplosion?: (event: HazardExplosionEvent) => void;

  private scenario: ScenarioConfig = SCENARIOS.canyon_dusk;
  private clusters: FuelDrumCluster[] = [];
  private readonly drumPool: VehicleMeshHandle[] = [];
  private readonly raycastTargets: THREE.Object3D[] = [];
  private nextId = 1;
  private thermalActive = false;

  constructor(
    scene: THREE.Scene,
    highway: HighwaySplineLike,
    particles: ParticleSystem,
    onExplosion?: (event: HazardExplosionEvent) => void
  ) {
    this.scene = scene;
    this.highway = highway;
    this.particles = particles;
    this.onExplosion = onExplosion;
    this.populateHighway();
  }

  setScenario(scenario: ScenarioConfig): void {
    this.scenario = scenario;
    this.reset();
  }

  private populateHighway(): void {
    const halfRoad = this.highway.getRoadWidth() * 0.5;
    const shoulder = halfRoad + 1.1;
    const rbDistances = getRoadblockDistancesForScenario(this.scenario);

    // Flank each roadblock rig with fuel drums on left & right shoulders
    for (const rbDist of rbDistances) {
      this.spawnClusterAt(rbDist - 3.0, -halfRoad + 1.2);
      this.spawnClusterAt(rbDist - 2.5, halfRoad - 1.2);
      this.spawnClusterAt(rbDist + 5.5, 0.5);
    }

    // Scenario-scaled roadside depots (denser chain-explosive depots in Tier 3 & Tier 4!)
    const depotInterval =
      this.scenario.tier >= 4 ? 175 : this.scenario.tier === 3 ? 210 : 230;
    let sideToggle: -1 | 1 = -1;
    for (let d = 180; d < this.scenario.distance - 140; d += depotInterval) {
      // Avoid overlapping directly on top of a roadblock
      if (rbDistances.some((rb) => Math.abs(rb - d) < 28)) continue;

      this.spawnClusterAt(d, sideToggle * shoulder);
      // Paired chain-reaction fuel depot on alternating spots or every spot in Nightmare Tier 4
      if (this.scenario.tier >= 4 || Math.round(d / depotInterval) % 2 === 0) {
        this.spawnClusterAt(d + 11, sideToggle * (shoulder - 0.9));
      }
      if (this.scenario.tier >= 4) {
        this.spawnClusterAt(d + 22, -sideToggle * shoulder);
      }
      sideToggle = sideToggle === 1 ? -1 : 1;
    }
  }

  spawnClusterAt(dist: number, laneOffset: number): string {
    const id = `hazard_drum_${this.nextId++}`;
    let handle = this.drumPool.pop();
    if (handle) {
      handle.resetForPool(id);
      handle.group.visible = true;
    } else {
      handle = createFuelDrumMesh(id);
      this.scene.add(handle.group);
    }

    const basePos = this.highway.getPointAt(dist).clone();
    const right = this.highway.getRightAt(dist);
    basePos.addScaledVector(right, laneOffset);

    handle.group.position.copy(basePos);
    handle.group.rotation.y = Math.random() * Math.PI * 2;
    handle.setThermalHighlight(this.thermalActive);

    this.clusters.push({
      id,
      dist,
      laneOffset,
      position: basePos,
      alive: true,
      fuseTimer: -1,
      handle,
    });

    return id;
  }

  getRaycastTargets(): THREE.Object3D[] {
    const targets = this.raycastTargets;
    targets.length = 0;
    for (let i = 0; i < this.clusters.length; i++) {
      const c = this.clusters[i];
      if (!c.alive) continue;
      const hitboxes = c.handle.hitboxes;
      for (let j = 0; j < hitboxes.length; j++) {
        targets.push(hitboxes[j]);
      }
    }
    return targets;
  }

  hasEntity(entityId: string): boolean {
    return this.clusters.some((c) => c.id === entityId && c.alive);
  }

  applyHit(entityId: string): boolean {
    const cluster = this.clusters.find((c) => c.id === entityId && c.alive);
    if (!cluster) return false;
    this.detonateCluster(cluster, false);
    return true;
  }

  triggerChainNear(origin: THREE.Vector3, radius: number): void {
    const radiusSq = radius * radius;
    for (const c of this.clusters) {
      if (!c.alive || c.fuseTimer >= 0) continue;
      if (c.position.distanceToSquared(origin) <= radiusSq) {
        c.fuseTimer = 0.12 + Math.random() * 0.1;
      }
    }
  }

  private detonateCluster(cluster: FuelDrumCluster, chained: boolean): void {
    if (!cluster.alive) return;
    cluster.alive = false;
    cluster.fuseTimer = -1;
    cluster.handle.group.visible = false;

    this.particles.emitExplosion(cluster.position, 1.55);
    this.triggerChainNear(cluster.position, BARREL_BLAST_RADIUS);

    if (this.onExplosion) {
      this.onExplosion({
        position: cluster.position.clone(),
        radius: BARREL_BLAST_RADIUS,
        damage: BARREL_BLAST_DAMAGE,
        chained,
        scoreBonus: chained ? SCORE_BARREL_CHAIN : Math.round(SCORE_BARREL_CHAIN * 0.6),
      });
    }
  }

  setThermalActive(active: boolean): void {
    this.thermalActive = active;
    for (const c of this.clusters) {
      if (c.alive) {
        c.handle.setThermalHighlight(active);
      }
    }
  }

  update(dt: number): void {
    const clampedDt = Math.min(dt, 0.1);
    for (const c of this.clusters) {
      if (c.alive && c.fuseTimer >= 0) {
        c.fuseTimer -= clampedDt;
        if (c.fuseTimer <= 0) {
          this.detonateCluster(c, true);
        }
      }
    }
  }

  reset(): void {
    // Return fuel drum meshes to pool without disposing WebGL buffers
    for (let i = 0; i < this.clusters.length; i++) {
      const c = this.clusters[i];
      c.handle.group.visible = false;
      this.drumPool.push(c.handle);
    }
    this.clusters.length = 0;
    this.nextId = 1;
    this.thermalActive = false;
    this.populateHighway();
  }

  dispose(): void {
    for (const c of this.clusters) {
      this.scene.remove(c.handle.group);
      c.handle.dispose();
    }
    this.clusters.length = 0;
    for (const h of this.drumPool) {
      this.scene.remove(h.group);
      h.dispose();
    }
    this.drumPool.length = 0;
  }
}
