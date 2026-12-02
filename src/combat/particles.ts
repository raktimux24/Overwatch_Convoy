import * as THREE from 'three';

interface ParticleSlot {
  active: boolean;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  startScale: number;
  endScale: number;
  gravity: number;
  drag: number;
  r: number;
  g: number;
  b: number;
  hdrGain: number;
  fadeColor: boolean;
  lengthScale: number;
}

interface DebrisSlot {
  active: boolean;
  px: number;
  py: number;
  pz: number;
  groundY: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  vrz: number;
  sx: number;
  sy: number;
  sz: number;
  age: number;
  life: number;
  bounces: number;
  r: number;
  g: number;
  b: number;
}

interface ExplosionFlashLight {
  light: THREE.PointLight;
  age: number;
  duration: number;
  peakIntensity: number;
  active: boolean;
}

class InstancedParticlePool {
  readonly mesh: THREE.InstancedMesh;
  private readonly slots: ParticleSlot[] = [];
  private readonly maxCount: number;
  private activeCount = 0;
  private wasEmpty = true;
  private readonly mode: 'billboard' | 'streak' | 'flatRing';

  private readonly dummyPos = new THREE.Vector3();
  private readonly dummyScale = new THREE.Vector3();
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyMat = new THREE.Matrix4();
  private readonly dummyColor = new THREE.Color();
  private readonly dirVec = new THREE.Vector3();
  private readonly forwardAxis = new THREE.Vector3(0, 0, 1);

  constructor(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    maxCount: number,
    mode: 'billboard' | 'streak' | 'flatRing'
  ) {
    this.maxCount = maxCount;
    this.mode = mode;
    this.mesh = new THREE.InstancedMesh(geometry, material, maxCount);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;

    const initColor = new THREE.Color(0xffffff);
    for (let i = 0; i < maxCount; i++) {
      this.mesh.setColorAt(i, initColor);
      this.slots.push({
        active: false,
        px: 0,
        py: 0,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        life: 1,
        startScale: 1,
        endScale: 0,
        gravity: 0,
        drag: 0,
        r: 1,
        g: 1,
        b: 1,
        hdrGain: 1,
        fadeColor: true,
        lengthScale: 1,
      });
    }
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
  }

  spawn(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    life: number,
    startScale: number,
    endScale: number,
    colorHex: number,
    gravity = 0,
    drag = 0.5,
    fadeColor = true,
    lengthScale = 1,
    hdrGain = 1.0
  ): void {
    let idx: number;
    if (this.activeCount < this.maxCount) {
      idx = this.activeCount++;
    } else {
      idx = 0;
    }

    const s = this.slots[idx];
    s.active = true;
    s.px = pos.x;
    s.py = pos.y;
    s.pz = pos.z;
    s.vx = vel.x;
    s.vy = vel.y;
    s.vz = vel.z;
    s.age = 0;
    s.life = Math.max(0.02, life);
    s.startScale = startScale;
    s.endScale = endScale;
    s.gravity = gravity;
    s.drag = drag;
    this.dummyColor.setHex(colorHex);
    s.r = this.dummyColor.r;
    s.g = this.dummyColor.g;
    s.b = this.dummyColor.b;
    s.hdrGain = hdrGain;
    s.fadeColor = fadeColor;
    s.lengthScale = lengthScale;
  }

  update(dt: number): void {
    if (this.activeCount === 0) {
      if (!this.wasEmpty) {
        this.mesh.count = 0;
        this.wasEmpty = true;
      }
      return;
    }
    this.wasEmpty = false;
    let i = 0;
    while (i < this.activeCount) {
      const s = this.slots[i];
      s.age += dt;
      if (s.age >= s.life) {
        const last = this.activeCount - 1;
        if (i !== last) {
          const tmp = this.slots[i];
          this.slots[i] = this.slots[last];
          this.slots[last] = tmp;
        }
        this.slots[last].active = false;
        this.activeCount--;
        continue;
      }

      const damping = Math.max(0, 1 - s.drag * dt);
      s.vx *= damping;
      s.vy = s.vy * damping + s.gravity * dt;
      s.vz *= damping;

      s.px += s.vx * dt;
      s.py += s.vy * dt;
      s.pz += s.vz * dt;

      const t = s.age / s.life;
      const easedT = this.mode === 'flatRing' ? 1 - (1 - t) * (1 - t) : t;
      const scale = s.startScale + (s.endScale - s.startScale) * easedT;
      const fade = s.fadeColor ? Math.pow(1 - t, 1.7) : 1 - t * 0.6;
      const intensity = fade * s.hdrGain;

      this.dummyPos.set(s.px, s.py, s.pz);

      if (this.mode === 'streak') {
        const speedSq = s.vx * s.vx + s.vy * s.vy + s.vz * s.vz;
        if (speedSq > 0.001) {
          this.dirVec.set(s.vx, s.vy, s.vz).normalize();
          this.dummyQuat.setFromUnitVectors(this.forwardAxis, this.dirVec);
        } else {
          this.dummyQuat.identity();
        }
        this.dummyScale.set(scale, scale, Math.max(0.25, scale * s.lengthScale));
      } else if (this.mode === 'flatRing') {
        this.dummyQuat.identity();
        this.dummyScale.set(scale, 1, scale);
      } else {
        this.dummyQuat.identity();
        this.dummyScale.set(scale, scale, scale);
      }

      this.dummyMat.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
      this.mesh.setMatrixAt(i, this.dummyMat);

      this.dummyColor.setRGB(s.r * intensity, s.g * intensity, s.b * intensity);
      this.mesh.setColorAt(i, this.dummyColor);

      i++;
    }

    this.mesh.count = this.activeCount;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  reset(): void {
    for (let i = 0; i < this.activeCount; i++) {
      this.slots[i].active = false;
    }
    this.activeCount = 0;
    this.mesh.count = 0;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    if (Array.isArray(this.mesh.material)) {
      this.mesh.material.forEach((m) => m.dispose());
    } else {
      this.mesh.material.dispose();
    }
  }
}

class InstancedDebrisPool {
  readonly mesh: THREE.InstancedMesh;
  private readonly slots: DebrisSlot[] = [];
  private readonly maxCount: number;
  private activeCount = 0;

  private readonly dummyPos = new THREE.Vector3();
  private readonly dummyScale = new THREE.Vector3();
  private readonly dummyEuler = new THREE.Euler();
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyMat = new THREE.Matrix4();
  private readonly dummyColor = new THREE.Color();

  constructor(maxCount = 240) {
    this.maxCount = maxCount;
    const geo = new THREE.BoxGeometry(0.65, 0.24, 0.85);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.6,
      metalness: 0.55,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, maxCount);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;

    const initColor = new THREE.Color(0x2a2420);
    for (let i = 0; i < maxCount; i++) {
      this.mesh.setColorAt(i, initColor);
      this.slots.push({
        active: false,
        px: 0,
        py: 0,
        pz: 0,
        groundY: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        vrx: 0,
        vry: 0,
        vrz: 0,
        sx: 1,
        sy: 1,
        sz: 1,
        age: 0,
        life: 3,
        bounces: 0,
        r: 0.2,
        g: 0.2,
        b: 0.2,
      });
    }
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
  }

  spawn(
    pos: THREE.Vector3,
    groundY: number,
    vel: THREE.Vector3,
    scale: THREE.Vector3,
    colorHex: number,
    life = 3.6
  ): void {
    const idx = this.activeCount < this.maxCount ? this.activeCount++ : 0;
    const s = this.slots[idx];
    s.active = true;
    s.px = pos.x;
    s.py = pos.y;
    s.pz = pos.z;
    s.groundY = groundY;
    s.vx = vel.x;
    s.vy = vel.y;
    s.vz = vel.z;
    s.rx = Math.random() * Math.PI * 2;
    s.ry = Math.random() * Math.PI * 2;
    s.rz = Math.random() * Math.PI * 2;
    s.vrx = (Math.random() - 0.5) * 16;
    s.vry = (Math.random() - 0.5) * 14;
    s.vrz = (Math.random() - 0.5) * 16;
    s.sx = scale.x;
    s.sy = scale.y;
    s.sz = scale.z;
    s.age = 0;
    s.life = life;
    s.bounces = 0;
    this.dummyColor.setHex(colorHex);
    s.r = this.dummyColor.r;
    s.g = this.dummyColor.g;
    s.b = this.dummyColor.b;
  }

  update(dt: number, onFirstBounce?: (pos: THREE.Vector3) => void): void {
    let i = 0;
    while (i < this.activeCount) {
      const s = this.slots[i];
      s.age += dt;
      if (s.age >= s.life) {
        const last = this.activeCount - 1;
        if (i !== last) {
          const tmp = this.slots[i];
          this.slots[i] = this.slots[last];
          this.slots[last] = tmp;
        }
        this.slots[last].active = false;
        this.activeCount--;
        continue;
      }

      s.vy -= 24.0 * dt;
      s.px += s.vx * dt;
      s.py += s.vy * dt;
      s.pz += s.vz * dt;

      s.rx += s.vrx * dt;
      s.ry += s.vry * dt;
      s.rz += s.vrz * dt;

      const floorY = s.groundY + 0.18;
      if (s.py < floorY) {
        s.py = floorY;
        if (Math.abs(s.vy) > 1.8) {
          s.vy = -s.vy * 0.44;
          s.vx *= 0.64;
          s.vz *= 0.64;
          s.vrx *= 0.62;
          s.vry *= 0.62;
          s.vrz *= 0.62;
          if (s.bounces === 0 && onFirstBounce) {
            this.dummyPos.set(s.px, s.py, s.pz);
            onFirstBounce(this.dummyPos);
          }
          s.bounces++;
        } else {
          s.vy = 0;
          s.vx *= Math.max(0, 1 - 6 * dt);
          s.vz *= Math.max(0, 1 - 6 * dt);
          s.vrx *= Math.max(0, 1 - 8 * dt);
          s.vry *= Math.max(0, 1 - 8 * dt);
          s.vrz *= Math.max(0, 1 - 8 * dt);
        }
      }

      const remaining = s.life - s.age;
      const shrink = remaining < 0.7 ? Math.max(0.02, remaining / 0.7) : 1.0;

      this.dummyPos.set(s.px, s.py, s.pz);
      this.dummyEuler.set(s.rx, s.ry, s.rz);
      this.dummyQuat.setFromEuler(this.dummyEuler);
      this.dummyScale.set(s.sx * shrink, s.sy * shrink, s.sz * shrink);
      this.dummyMat.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
      this.mesh.setMatrixAt(i, this.dummyMat);

      this.dummyColor.setRGB(s.r, s.g, s.b);
      this.mesh.setColorAt(i, this.dummyColor);
      i++;
    }

    this.mesh.count = this.activeCount;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  reset(): void {
    for (let i = 0; i < this.activeCount; i++) {
      this.slots[i].active = false;
    }
    this.activeCount = 0;
    this.mesh.count = 0;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    if (Array.isArray(this.mesh.material)) {
      this.mesh.material.forEach((m) => m.dispose());
    } else {
      this.mesh.material.dispose();
    }
  }
}

/**
 * Pooled GPU-instanced particle + 3D tumbling debris + explosion PointLight flash system.
 */
export class ParticleSystem {
  private readonly scene: THREE.Scene;
  private readonly smokePool: InstancedParticlePool;
  private readonly glowPool: InstancedParticlePool;
  private readonly streakPool: InstancedParticlePool;
  private readonly ringPool: InstancedParticlePool;
  private readonly debrisPool: InstancedDebrisPool;
  private readonly flashLights: ExplosionFlashLight[] = [];

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpVel = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    const smokeGeo = new THREE.IcosahedronGeometry(0.55, 1);
    const smokeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
    });
    this.smokePool = new InstancedParticlePool(smokeGeo, smokeMat, 850, 'billboard');

    const glowGeo = new THREE.IcosahedronGeometry(0.45, 1);
    const glowMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.glowPool = new InstancedParticlePool(glowGeo, glowMat, 650, 'billboard');

    const streakGeo = new THREE.BoxGeometry(0.13, 0.13, 1.0);
    const streakMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.streakPool = new InstancedParticlePool(streakGeo, streakMat, 400, 'streak');

    const ringGeo = new THREE.RingGeometry(0.72, 1.0, 28);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.ringPool = new InstancedParticlePool(ringGeo, ringMat, 32, 'flatRing');

    this.debrisPool = new InstancedDebrisPool(240);

    // Pool of 2 dynamic explosion PointLights (always visible=true with intensity=0
    // so toggling explosions NEVER changes NUM_POINT_LIGHTS and never triggers shader recompilation!)
    for (let i = 0; i < 2; i++) {
      const light = new THREE.PointLight(0xff8e36, 0, 80, 1.45);
      light.visible = true;
      this.scene.add(light);
      this.flashLights.push({
        light,
        age: 0,
        duration: 0.42,
        peakIntensity: 55,
        active: false,
      });
    }

    this.scene.add(this.smokePool.mesh);
    this.scene.add(this.glowPool.mesh);
    this.scene.add(this.streakPool.mesh);
    this.scene.add(this.ringPool.mesh);
    this.scene.add(this.debrisPool.mesh);
  }

  emitDust(position: THREE.Vector3, count = 2, scale = 1.0): void {
    for (let i = 0; i < count; i++) {
      this.tmpPos.set(
        position.x + (Math.random() - 0.5) * 1.2 * scale,
        position.y + Math.random() * 0.4,
        position.z + (Math.random() - 0.5) * 1.2 * scale
      );
      this.tmpVel.set(
        (Math.random() - 0.5) * 3.5,
        1.2 + Math.random() * 2.4,
        (Math.random() - 0.5) * 3.5
      );
      const color = Math.random() > 0.5 ? 0xb88055 : 0x9e6a46;
      this.smokePool.spawn(
        this.tmpPos,
        this.tmpVel,
        0.75 + Math.random() * 0.6,
        0.55 * scale,
        2.3 * scale,
        color,
        0.2,
        1.2,
        false,
        1,
        1.0
      );
    }
  }

  /**
   * High-visibility vertical dirt/dust geyser plume + ricochet sparks when a bullet hits terrain/asphalt,
   * so the player immediately sees where a missed shot landed to adjust lead & elevation.
   */
  emitTerrainImpact(position: THREE.Vector3, normal?: THREE.Vector3): void {
    // Tall rising dust/dirt geyser plume (readable at 200m+ through scope!)
    for (let i = 0; i < 9; i++) {
      const frac = i / 9;
      this.tmpPos.set(
        position.x + (Math.random() - 0.5) * 0.7,
        position.y + 0.15 + frac * 0.5,
        position.z + (Math.random() - 0.5) * 0.7
      );
      this.tmpVel.set(
        (Math.random() - 0.5) * 3.2,
        5.5 + frac * 9.5 + Math.random() * 2.5,
        (Math.random() - 0.5) * 3.2
      );
      const color = i % 2 === 0 ? 0xd4a474 : 0xa8764c;
      this.smokePool.spawn(
        this.tmpPos,
        this.tmpVel,
        0.95 + Math.random() * 0.55,
        0.55 + frac * 0.35,
        2.8 + frac * 1.2,
        color,
        -6.5,
        1.15,
        false,
        1,
        1.0
      );
    }

    // Bright ricochet flash + upward spark streaks
    this.tmpVel.set(0, 2, 0);
    this.glowPool.spawn(position, this.tmpVel, 0.12, 1.15, 0.1, 0xffe4a8, 0, 2, true, 1, 2.2);

    for (let i = 0; i < 8; i++) {
      this.tmpVel.set(
        (Math.random() - 0.5) * 16,
        7 + Math.random() * 14,
        (Math.random() - 0.5) * 16
      );
      if (normal) {
        this.tmpVel.addScaledVector(normal, 6);
      }
      this.streakPool.spawn(
        position,
        this.tmpVel,
        0.25 + Math.random() * 0.25,
        0.42,
        0.05,
        0xffd27a,
        -26,
        0.9,
        true,
        8,
        2.1
      );
    }
  }

  /**
   * Launches physical tumbling 3D debris chunks (twisted panels, tires, glowing shrapnel)
   * that arc through the air and bounce off the asphalt.
   */
  emitDebris(position: THREE.Vector3, count = 12, scale = 1.0, forwardVel?: THREE.Vector3): void {
    const palette = [0x262220, 0x4e3729, 0x1a1a1c, 0x383a3e, 0xff5a14];
    const groundY = Math.max(0, position.y - 0.4);

    for (let i = 0; i < count; i++) {
      const theta = Math.random() * Math.PI * 2;
      const horiz = (6 + Math.random() * 14) * scale;
      this.tmpPos.set(
        position.x + (Math.random() - 0.5) * 2.2,
        position.y + 0.6 + Math.random() * 1.4,
        position.z + (Math.random() - 0.5) * 2.2
      );
      this.tmpVel.set(
        Math.cos(theta) * horiz,
        (9 + Math.random() * 12) * Math.min(1.4, scale),
        Math.sin(theta) * horiz
      );
      if (forwardVel) {
        this.tmpVel.addScaledVector(forwardVel, 0.45);
      }

      const isTireLike = i < 2;
      if (isTireLike) {
        this.tmpScale.set(0.85 * scale, 1.45 * scale, 0.85 * scale);
      } else {
        this.tmpScale.set(
          (0.6 + Math.random() * 1.2) * scale,
          (0.35 + Math.random() * 0.7) * scale,
          (0.6 + Math.random() * 1.3) * scale
        );
      }

      const color = isTireLike
        ? 0x18181a
        : palette[Math.floor(Math.random() * palette.length)];

      this.debrisPool.spawn(
        this.tmpPos,
        groundY,
        this.tmpVel,
        this.tmpScale,
        color,
        3.2 + Math.random() * 1.6
      );
    }
  }

  /**
   * Launches a single spinning detached tire chunk when a wheel is shot off.
   */
  emitDetachedWheel(position: THREE.Vector3, forwardVel?: THREE.Vector3): void {
    const sideSign = Math.random() > 0.5 ? 1 : -1;
    this.tmpVel.set(sideSign * (6 + Math.random() * 5), 7.5 + Math.random() * 3.5, (Math.random() - 0.5) * 6);
    if (forwardVel) {
      this.tmpVel.addScaledVector(forwardVel, 0.65);
    }
    this.tmpScale.set(0.95, 1.55, 0.95);
    this.debrisPool.spawn(
      position,
      Math.max(0, position.y - 0.55),
      this.tmpVel,
      this.tmpScale,
      0x18181a,
      3.5
    );
  }

  emitSmoke(position: THREE.Vector3, count = 2, dark = true, scale = 1.0): void {
    for (let i = 0; i < count; i++) {
      this.tmpPos.set(
        position.x + (Math.random() - 0.5) * 0.85 * scale,
        position.y + Math.random() * 0.5,
        position.z + (Math.random() - 0.5) * 0.85 * scale
      );
      this.tmpVel.set(
        (Math.random() - 0.5) * 2.4,
        4.2 + Math.random() * 4.2,
        (Math.random() - 0.5) * 2.4
      );
      const color = dark
        ? Math.random() > 0.4
          ? 0x1e1b1a
          : 0x38322e
        : 0x8f8780;
      this.smokePool.spawn(
        this.tmpPos,
        this.tmpVel,
        1.2 + Math.random() * 1.1,
        0.65 * scale,
        3.1 * scale,
        color,
        0.8,
        0.65,
        false,
        1,
        1.0
      );
    }
  }

  emitFire(position: THREE.Vector3, count = 2, scale = 1.0): void {
    for (let i = 0; i < count; i++) {
      this.tmpPos.set(
        position.x + (Math.random() - 0.5) * 1.0 * scale,
        position.y + Math.random() * 0.6,
        position.z + (Math.random() - 0.5) * 1.0 * scale
      );
      this.tmpVel.set(
        (Math.random() - 0.5) * 2.0,
        4.0 + Math.random() * 5.2,
        (Math.random() - 0.5) * 2.0
      );
      const isHotCore = Math.random() > 0.65;
      const color = isHotCore ? 0xffe066 : Math.random() > 0.35 ? 0xff5a14 : 0xff9b24;
      this.glowPool.spawn(
        this.tmpPos,
        this.tmpVel,
        0.4 + Math.random() * 0.4,
        0.75 * scale,
        0.15 * scale,
        color,
        1.8,
        0.75,
        true,
        1,
        isHotCore ? 2.1 : 1.65
      );
    }
  }

  emitEmbers(position: THREE.Vector3, count = 2, scale = 1.0): void {
    for (let i = 0; i < count; i++) {
      this.tmpPos.set(
        position.x + (Math.random() - 0.5) * 1.4 * scale,
        position.y + 0.4 + Math.random() * 0.8,
        position.z + (Math.random() - 0.5) * 1.4 * scale
      );
      this.tmpVel.set(
        (Math.random() - 0.5) * 4.5,
        5.5 + Math.random() * 7.0,
        (Math.random() - 0.5) * 4.5
      );
      this.streakPool.spawn(
        this.tmpPos,
        this.tmpVel,
        0.65 + Math.random() * 0.75,
        0.22 * scale,
        0.04,
        Math.random() > 0.4 ? 0xff9d2e : 0xff4d14,
        -2.5,
        0.4,
        true,
        5.5,
        2.2
      );
    }
  }

  emitMuzzleFlash(position: THREE.Vector3, direction: THREE.Vector3, crimson = false): void {
    const coreColor = crimson ? 0xff3b4e : 0xffe299;
    const outerColor = crimson ? 0xff5522 : 0xff8c1a;

    this.tmpVel.copy(direction).multiplyScalar(6);
    this.glowPool.spawn(position, this.tmpVel, 0.08, 1.15, 0.15, coreColor, 0, 2, true, 1, 2.5);

    for (let i = 0; i < 5; i++) {
      this.tmpVel
        .copy(direction)
        .multiplyScalar(15 + Math.random() * 16)
        .addScaledVector(
          this.tmpPos.set(
            Math.random() - 0.5,
            Math.random() - 0.5,
            Math.random() - 0.5
          ),
          6.5
        );
      this.streakPool.spawn(
        position,
        this.tmpVel,
        0.07 + Math.random() * 0.05,
        0.38,
        0.08,
        outerColor,
        0,
        3,
        true,
        5.0,
        2.2
      );
    }
  }

  emitRifleMuzzleFlash(position: THREE.Vector3, direction: THREE.Vector3): void {
    this.tmpVel.copy(direction).multiplyScalar(4);
    this.glowPool.spawn(position, this.tmpVel, 0.065, 0.42, 0.06, 0xfff0b8, 0, 2, true, 1, 2.8);

    for (let i = 0; i < 4; i++) {
      this.tmpVel
        .copy(direction)
        .multiplyScalar(18 + Math.random() * 14)
        .addScaledVector(
          this.tmpPos.set(
            Math.random() - 0.5,
            Math.random() - 0.5,
            Math.random() - 0.5
          ),
          4.0
        );
      this.streakPool.spawn(
        position,
        this.tmpVel,
        0.055 + Math.random() * 0.035,
        0.16,
        0.03,
        0xffaa33,
        0,
        3,
        true,
        6.0,
        2.4
      );
    }
  }

  emitTracer(origin: THREE.Vector3, target: THREE.Vector3, speed = 135, crimson = false): void {
    this.tmpVel.subVectors(target, origin);
    const dist = this.tmpVel.length();
    if (dist < 0.5) return;
    this.tmpVel.multiplyScalar(speed / dist);
    const life = Math.min(1.4, dist / speed);
    const color = crimson ? 0xff2e3d : 0xffbe3b;
    this.streakPool.spawn(origin, this.tmpVel, life, 0.95, 0.65, color, 0, 0, false, 26, 2.2);
  }

  emitImpactSparks(position: THREE.Vector3, normal?: THREE.Vector3, weakpoint = false): void {
    const count = weakpoint ? 24 : 14;
    const baseColor = weakpoint ? 0xff5522 : 0xffdf88;
    const flashColor = weakpoint ? 0xff9933 : 0xfff6cc;

    this.tmpVel.set(0, 1, 0);
    this.glowPool.spawn(
      position,
      this.tmpVel,
      0.16,
      weakpoint ? 1.85 : 1.05,
      0.1,
      flashColor,
      0,
      2,
      true,
      1,
      weakpoint ? 2.8 : 2.1
    );

    for (let i = 0; i < count; i++) {
      this.tmpVel.set(
        (Math.random() - 0.5) * 22,
        4 + Math.random() * 15,
        (Math.random() - 0.5) * 22
      );
      if (normal) {
        this.tmpVel.addScaledVector(normal, 6 + Math.random() * 9);
      }
      this.streakPool.spawn(
        position,
        this.tmpVel,
        0.24 + Math.random() * 0.34,
        weakpoint ? 0.62 : 0.44,
        0.05,
        baseColor,
        -26,
        1.05,
        true,
        8.5,
        weakpoint ? 2.6 : 2.0
      );
    }
  }

  private triggerFlashLight(position: THREE.Vector3, scale: number): void {
    // Pick an inactive light, or reuse the oldest active one
    let slot = this.flashLights.find((f) => !f.active);
    if (!slot) {
      slot = this.flashLights.reduce((oldest, cur) => (cur.age > oldest.age ? cur : oldest));
    }
    slot.active = true;
    slot.age = 0;
    slot.duration = 0.42;
    slot.peakIntensity = 58 * Math.min(1.5, scale);
    slot.light.position.set(position.x, position.y + 2.6, position.z);
    slot.light.intensity = slot.peakIntensity;
  }

  emitExplosion(position: THREE.Vector3, scale = 1.0): void {
    // 0. Dynamic PointLight flash illuminating canyon walls, asphalt & nearby vehicles
    this.triggerFlashLight(position, scale);

    // 1. Blinding bloom-ready white-gold fireball core
    this.tmpVel.set(0, 2.2, 0);
    this.glowPool.spawn(
      position,
      this.tmpVel,
      0.34,
      2.6 * scale,
      7.8 * scale,
      0xfff3b8,
      0,
      1.6,
      true,
      1,
      3.2
    );

    // 2. Expanding shockwave ring near ground
    this.tmpPos.set(position.x, Math.max(0.45, position.y + 0.35), position.z);
    this.tmpVel.set(0, 0.2, 0);
    this.ringPool.spawn(
      this.tmpPos,
      this.tmpVel,
      0.48,
      1.2 * scale,
      16.5 * scale,
      0xffb347,
      0,
      0,
      true,
      1,
      2.5
    );

    // 3. Layered expanding orange/crimson fireballs
    const fireCount = Math.round(14 * Math.min(1.6, scale));
    for (let i = 0; i < fireCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const elev = Math.random() * Math.PI * 0.48;
      const spd = (5.5 + Math.random() * 15.5) * scale;
      this.tmpVel.set(
        Math.cos(theta) * Math.cos(elev) * spd,
        Math.sin(elev) * spd + 3.5 * scale,
        Math.sin(theta) * Math.cos(elev) * spd
      );
      const color = Math.random() > 0.38 ? 0xff4e14 : 0xffb326;
      this.glowPool.spawn(
        position,
        this.tmpVel,
        0.52 + Math.random() * 0.5,
        1.55 * scale,
        3.8 * scale,
        color,
        -3.5,
        2.1,
        true,
        1,
        2.2
      );
    }

    // 4. Layered dark billowing smoke plumes
    const smokeCount = Math.round(12 * Math.min(1.6, scale));
    for (let i = 0; i < smokeCount; i++) {
      this.tmpVel.set(
        (Math.random() - 0.5) * 13.5 * scale,
        5.5 + Math.random() * 13.5 * scale,
        (Math.random() - 0.5) * 13.5 * scale
      );
      const color = Math.random() > 0.4 ? 0x1c1817 : 0x3f3530;
      this.smokePool.spawn(
        position,
        this.tmpVel,
        1.65 + Math.random() * 1.35,
        1.55 * scale,
        5.8 * scale,
        color,
        0.8,
        1.0,
        false,
        1,
        1.0
      );
    }

    // 5. High-velocity glowing flying sparks & burning shrapnel
    const sparkCount = Math.round(18 * Math.min(1.6, scale));
    for (let i = 0; i < sparkCount; i++) {
      this.tmpVel.set(
        (Math.random() - 0.5) * 38 * scale,
        9.5 + Math.random() * 29 * scale,
        (Math.random() - 0.5) * 38 * scale
      );
      this.streakPool.spawn(
        position,
        this.tmpVel,
        0.52 + Math.random() * 0.65,
        0.74 * Math.min(1.5, scale),
        0.08,
        Math.random() > 0.3 ? 0xff8224 : 0xffe878,
        -28,
        0.55,
        true,
        10.5,
        2.6
      );
    }
  }

  update(dt: number): void {
    const clampedDt = Math.min(dt, 0.1);
    this.smokePool.update(clampedDt);
    this.glowPool.update(clampedDt);
    this.streakPool.update(clampedDt);
    this.ringPool.update(clampedDt);
    this.debrisPool.update(clampedDt, (bouncePos) => {
      // Subtle spark puff on first debris bounce
      this.tmpVel.set((Math.random() - 0.5) * 6, 4 + Math.random() * 4, (Math.random() - 0.5) * 6);
      this.streakPool.spawn(bouncePos, this.tmpVel, 0.18, 0.25, 0.04, 0xffaa33, -22, 1.0, true, 5, 1.9);
    });

    // Decay pooled explosion PointLights
    for (const fl of this.flashLights) {
      if (!fl.active) continue;
      fl.age += clampedDt;
      if (fl.age >= fl.duration) {
        fl.active = false;
        fl.light.intensity = 0;
      } else {
        const t = fl.age / fl.duration;
        fl.light.intensity = fl.peakIntensity * Math.pow(1 - t, 2.2);
      }
    }
  }

  reset(): void {
    this.smokePool.reset();
    this.glowPool.reset();
    this.streakPool.reset();
    this.ringPool.reset();
    this.debrisPool.reset();
    for (const fl of this.flashLights) {
      fl.active = false;
      fl.light.intensity = 0;
    }
  }

  dispose(): void {
    this.scene.remove(this.smokePool.mesh);
    this.scene.remove(this.glowPool.mesh);
    this.scene.remove(this.streakPool.mesh);
    this.scene.remove(this.ringPool.mesh);
    this.scene.remove(this.debrisPool.mesh);
    for (const fl of this.flashLights) {
      this.scene.remove(fl.light);
    }
    this.smokePool.dispose();
    this.glowPool.dispose();
    this.streakPool.dispose();
    this.ringPool.dispose();
    this.debrisPool.dispose();
  }
}
