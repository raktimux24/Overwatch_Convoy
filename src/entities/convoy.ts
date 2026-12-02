import * as THREE from 'three';
import { CONVOY_SPEED, SCENARIOS } from '../config';
import type { ConvoyVehicleStatus, ScenarioId } from '../types';
import { HighwaySpline } from '../engine/highway';
import {
  getContactShadowTexture,
  getHeadlightBeamTexture,
  getHeadlightPoolTexture,
  getMilitaryArmorTextureSet,
} from '../engine/textures';

interface SmokePuff {
  mesh: THREE.Mesh;
  age: number;
  maxAge: number;
  vy: number;
  vx: number;
  vz: number;
  isDust: boolean;
}

interface AlliedVehicle {
  id: string;
  name: string;
  role: 'vanguard' | 'command' | 'rearguard';
  formationOffset: number;
  laneOffset: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  currentDist: number;
  group: THREE.Group;
  wheels: THREE.Mesh[];
  chassisMaterials: THREE.MeshStandardMaterial[];
  originalColors: THREE.Color[];
  headlights: THREE.Object3D[];
  beaconMesh?: THREE.Mesh;
  beaconLight?: THREE.PointLight;
  radarMast?: THREE.Object3D;
  damageFlashTimer: number;
  smokeTimer: number;
  dustTimer: number;
  sparkMesh?: THREE.Mesh;
  smokePuffs: SmokePuff[];
}

export interface AliveConvoyVehicle {
  id: string;
  role: ConvoyVehicleStatus['role'];
  position: THREE.Vector3;
  dist: number;
}

const PUFF_POOL_PER_VEHICLE = 10;

/**
 * Manages the 3 high-detail allied military convoy vehicles along the highway:
 * - Vanguard (+22m): armored recon buggy with armor PBR, grille slats, mirrors, stowage, rotating radar pod
 * - Command Rig (0m VIP): heavy 6x6 armored carrier with glowing cyan VIP core, roof crates & pulsing beacon
 * - Rear Guard (-22m): medium armored APC with reactive skirts, twin autocannon turret & spare wheel
 * All vehicles feature grounded contact shadows, soft-gradient additive volumetric headlight beams,
 * asphalt headlight pools, glowing taillights, and rear-wheel desert dust wakes.
 */
export class ConvoyManager {
  private readonly scene: THREE.Scene;
  private readonly highway: HighwaySpline;
  private readonly vehicles: AlliedVehicle[] = [];
  private readonly puffGeo = new THREE.DodecahedronGeometry(0.62, 0);
  private readonly armorTex = getMilitaryArmorTextureSet();
  private readonly beamTex = getHeadlightBeamTexture();
  private readonly poolTex = getHeadlightPoolTexture();
  private readonly shadowTex = getContactShadowTexture();

  private centerDist = 0;
  private baseSpeed = CONVOY_SPEED;
  private currentSpeed = CONVOY_SPEED;
  private elapsedTime = 0;

  private readonly _pos = new THREE.Vector3();
  private readonly _tan = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();
  private readonly _look = new THREE.Vector3();

  constructor(scene: THREE.Scene, highway: HighwaySpline) {
    this.scene = scene;
    this.highway = highway;

    this.vehicles.push(this.createVanguard());
    this.vehicles.push(this.createCommandRig());
    this.vehicles.push(this.createRearGuard());

    for (const v of this.vehicles) {
      this.initPuffPool(v);
      this.scene.add(v.group);
    }

    this.reset();
  }

  private createArmorMaterial(hex: number, roughness = 0.62, metalness = 0.44): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({
      color: hex,
      map: this.armorTex.map,
      bumpMap: this.armorTex.bumpMap,
      bumpScale: 0.08,
      roughnessMap: this.armorTex.roughnessMap,
      roughness,
      metalness,
      envMapIntensity: 1.25,
    });
  }

  private createTintedGlassMaterial(): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({
      color: 0x0f2536,
      emissive: 0x091926,
      emissiveIntensity: 0.35,
      roughness: 0.1,
      metalness: 0.88,
      envMapIntensity: 1.7,
    });
  }

  private addContactShadow(group: THREE.Group, width: number, length: number): void {
    const mat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(width, length), mat);
    plane.rotation.x = -Math.PI * 0.5;
    plane.position.set(0, 0.05, 0);
    group.add(plane);
  }

  private addRadiatorGrille(
    group: THREE.Group,
    width: number,
    yCenter: number,
    zFront: number,
    slatCount = 4
  ): void {
    const mat = new THREE.MeshStandardMaterial({
      color: 0x161a1f,
      roughness: 0.72,
      metalness: 0.65,
    });
    const back = new THREE.Mesh(new THREE.BoxGeometry(width, slatCount * 0.13 + 0.06, 0.08), mat);
    back.position.set(0, yCenter, zFront);
    group.add(back);

    const slatMat = new THREE.MeshStandardMaterial({
      color: 0x5c646d,
      roughness: 0.42,
      metalness: 0.78,
    });
    const slatGeo = new THREE.BoxGeometry(width - 0.08, 0.045, 0.12);
    for (let i = 0; i < slatCount; i++) {
      const sy = yCenter - ((slatCount - 1) * 0.11) / 2 + i * 0.11;
      const slat = new THREE.Mesh(slatGeo, slatMat);
      slat.position.set(0, sy, zFront + 0.02);
      group.add(slat);
    }
  }

  private addSideMirrors(
    group: THREE.Group,
    xHalfWidth: number,
    y: number,
    z: number,
    mat: THREE.Material
  ): void {
    const armGeo = new THREE.BoxGeometry(0.28, 0.06, 0.06);
    const headGeo = new THREE.BoxGeometry(0.14, 0.28, 0.12);
    for (const side of [-1, 1]) {
      const arm = new THREE.Mesh(armGeo, mat);
      arm.position.set(side * (xHalfWidth + 0.12), y, z);
      group.add(arm);

      const head = new THREE.Mesh(headGeo, mat);
      head.position.set(side * (xHalfWidth + 0.26), y + 0.04, z);
      group.add(head);
    }
  }

  private initPuffPool(vehicle: AlliedVehicle): void {
    for (let i = 0; i < PUFF_POOL_PER_VEHICLE; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xa67c5a,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.puffGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      vehicle.smokePuffs.push({
        mesh,
        age: 0,
        maxAge: 1.2,
        vy: 1.5,
        vx: 0,
        vz: 0,
        isDust: true,
      });
    }
  }

  private makeWheel(radius: number, width: number): THREE.Mesh {
    const tireGeo = new THREE.CylinderGeometry(radius, radius, width, 16);
    tireGeo.rotateZ(Math.PI * 0.5);
    const tireMat = new THREE.MeshStandardMaterial({
      color: 0x191b1f,
      roughness: 0.92,
      metalness: 0.12,
    });
    const wheel = new THREE.Mesh(tireGeo, tireMat);
    wheel.castShadow = true;

    const rimGeo = new THREE.CylinderGeometry(radius * 0.58, radius * 0.58, width + 0.04, 12);
    rimGeo.rotateZ(Math.PI * 0.5);
    const rimMat = new THREE.MeshStandardMaterial({
      color: 0x7b8691,
      roughness: 0.34,
      metalness: 0.78,
      envMapIntensity: 1.3,
    });
    wheel.add(new THREE.Mesh(rimGeo, rimMat));

    const hubGeo = new THREE.CylinderGeometry(radius * 0.24, radius * 0.24, width + 0.09, 8);
    hubGeo.rotateZ(Math.PI * 0.5);
    const hubMat = new THREE.MeshStandardMaterial({
      color: 0x2a3038,
      roughness: 0.45,
      metalness: 0.7,
    });
    wheel.add(new THREE.Mesh(hubGeo, hubMat));

    return wheel;
  }

  /**
   * Builds bright emissive headlights paired with silky alpha-faded additive volumetric
   * light beams (crossed planes, zero blocky wedge edges) + a soft illuminated light pool
   * projected onto the asphalt ahead of the vehicle.
   */
  private addHeadlightsWithSoftBeams(
    group: THREE.Group,
    xSpread: number,
    y: number,
    zFront: number
  ): THREE.Object3D[] {
    const bulbGeo = new THREE.BoxGeometry(0.46, 0.22, 0.14);

    // Crossed alpha-faded beam planes starting at z=0 and extending +9.5m forward
    const beamLen = 9.5;
    const beamWidth = 2.6;
    const horizBeamGeo = new THREE.PlaneGeometry(beamWidth, beamLen);
    horizBeamGeo.rotateX(-Math.PI * 0.5);
    horizBeamGeo.translate(0, 0, beamLen * 0.5);

    const vertBeamGeo = new THREE.PlaneGeometry(beamWidth * 0.72, beamLen);
    vertBeamGeo.rotateX(-Math.PI * 0.5);
    vertBeamGeo.rotateZ(Math.PI * 0.5);
    vertBeamGeo.translate(0, 0, beamLen * 0.5);

    const beamMat = new THREE.MeshBasicMaterial({
      map: this.beamTex,
      color: 0xffe4a8,
      transparent: true,
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const objs: THREE.Object3D[] = [];
    for (const side of [-1, 1]) {
      const bulbMat = new THREE.MeshStandardMaterial({
        color: 0xfff8e1,
        emissive: 0xffdf91,
        emissiveIntensity: 3.4,
        roughness: 0.15,
      });
      const bulb = new THREE.Mesh(bulbGeo, bulbMat);
      bulb.position.set(side * xSpread, y, zFront);
      group.add(bulb);
      objs.push(bulb);

      const beamGroup = new THREE.Group();
      beamGroup.position.set(side * xSpread, y - 0.05, zFront + 0.08);
      beamGroup.rotation.x = 0.095; // Pitch gently down toward asphalt
      beamGroup.add(new THREE.Mesh(horizBeamGeo, beamMat));
      beamGroup.add(new THREE.Mesh(vertBeamGeo, beamMat));
      group.add(beamGroup);
      objs.push(beamGroup);
    }

    // Soft warm headlight illumination pool projected flat on the asphalt ahead
    const poolMat = new THREE.MeshBasicMaterial({
      map: this.poolTex,
      color: 0xffe2a0,
      transparent: true,
      opacity: 0.28,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const pool = new THREE.Mesh(new THREE.PlaneGeometry(xSpread * 3.6 + 2.4, 13.5), poolMat);
    pool.rotation.x = -Math.PI * 0.5;
    pool.position.set(0, 0.06, zFront + 6.8);
    group.add(pool);
    objs.push(pool);

    return objs;
  }

  private addTaillights(group: THREE.Group, xSpread: number, y: number, zRear: number): void {
    const tailMat = new THREE.MeshStandardMaterial({
      color: 0xff453a,
      emissive: 0xff2218,
      emissiveIntensity: 3.0,
      roughness: 0.2,
    });
    const geo = new THREE.BoxGeometry(0.45, 0.2, 0.12);
    for (const side of [-1, 1]) {
      const tail = new THREE.Mesh(geo, tailMat);
      tail.position.set(side * xSpread, y, zRear);
      group.add(tail);
    }
  }

  private addWhipAntenna(group: THREE.Group, x: number, y: number, z: number, height = 2.1): void {
    const mat = new THREE.MeshStandardMaterial({
      color: 0x1e2228,
      roughness: 0.5,
      metalness: 0.7,
    });
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.032, height, 6), mat);
    rod.position.set(x, y + height * 0.5, z);
    rod.rotation.x = -0.1;
    group.add(rod);
  }

  private addSparkMesh(group: THREE.Group, y: number, z: number): THREE.Mesh {
    const sparkMat = new THREE.MeshBasicMaterial({
      color: 0xffb84d,
      transparent: true,
      opacity: 0.92,
    });
    const spark = new THREE.Mesh(new THREE.OctahedronGeometry(0.46, 0), sparkMat);
    spark.position.set(0, y, z);
    spark.visible = false;
    group.add(spark);
    return spark;
  }

  /**
   * Lead Scout (Vanguard): sleek armored recon buggy with radiator grille, bullbar,
   * side mirrors, mudguards, roof stowage crate, rotating radar pod, and soft headlights.
   */
  private createVanguard(): AlliedVehicle {
    const group = new THREE.Group();
    group.name = 'convoy-vanguard';

    const bodyMat = this.createArmorMaterial(0x5a6e63, 0.62, 0.42);
    const trimMat = this.createArmorMaterial(0x2e383d, 0.52, 0.58);
    const crateMat = this.createArmorMaterial(0x6e6049, 0.76, 0.18);
    const glassMat = this.createTintedGlassMaterial();

    this.addContactShadow(group, 3.4, 6.4);

    const chassis = new THREE.Mesh(new THREE.BoxGeometry(2.35, 0.88, 5.3), bodyMat);
    chassis.position.set(0, 1.05, 0);
    chassis.castShadow = true;
    chassis.receiveShadow = true;
    group.add(chassis);

    const hood = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.35, 1.65), bodyMat);
    hood.position.set(0, 1.56, 1.6);
    hood.rotation.x = 0.14;
    hood.castShadow = true;
    group.add(hood);

    this.addRadiatorGrille(group, 1.15, 1.14, 2.66, 4);

    const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.08, 0.88, 2.55), bodyMat);
    cabin.position.set(0, 1.88, -0.22);
    cabin.castShadow = true;
    group.add(cabin);

    const roofRack = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.14, 1.85), trimMat);
    roofRack.position.set(0, 2.38, -0.3);
    group.add(roofRack);

    // Roof equipment stowage crate
    const crate = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.28, 0.86), crateMat);
    crate.position.set(-0.48, 2.58, 0.05);
    group.add(crate);

    // Compact amber roof strobe bar
    const strobeBar = new THREE.Mesh(
      new THREE.BoxGeometry(0.82, 0.12, 0.18),
      new THREE.MeshStandardMaterial({
        color: 0xffd27a,
        emissive: 0xff9e2c,
        emissiveIntensity: 2.2,
      })
    );
    strobeBar.position.set(0, 2.48, 0.65);
    group.add(strobeBar);

    const visor = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.52, 0.18), glassMat);
    visor.position.set(0, 1.9, 1.09);
    visor.rotation.x = -0.35;
    group.add(visor);

    this.addSideMirrors(group, 1.04, 1.82, 0.88, trimMat);

    for (const side of [-1, 1]) {
      const sideGlass = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.42, 1.45), glassMat);
      sideGlass.position.set(side * 1.04, 1.92, -0.15);
      group.add(sideGlass);

      for (const fz of [1.65, -1.65]) {
        const fender = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.24, 1.42), trimMat);
        fender.position.set(side * 1.25, 1.25, fz);
        group.add(fender);

        // Mudguard flap behind each wheel
        const flap = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.45, 0.08), trimMat);
        flap.position.set(side * 1.26, 0.65, fz - 0.72);
        group.add(flap);
      }
    }

    // Front heavy push bullbar with twin vertical uprights
    const bullbar = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.52, 0.32), trimMat);
    bullbar.position.set(0, 1.0, 2.78);
    group.add(bullbar);
    for (const bx of [-0.62, 0.62]) {
      const upright = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.74, 0.24), trimMat);
      upright.position.set(bx, 1.18, 2.86);
      group.add(upright);
    }

    // Rear spare wheel mounted on deck
    const spare = this.makeWheel(0.46, 0.34);
    spare.rotation.z = Math.PI * 0.5;
    spare.position.set(0, 1.65, -2.05);
    group.add(spare);

    // Rotating roof sensor & radar pod
    const mastGroup = new THREE.Group();
    mastGroup.position.set(0.32, 2.42, -0.62);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 1.15, 8), trimMat);
    pole.position.y = 0.58;
    mastGroup.add(pole);

    const dish = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.28, 0.36), trimMat);
    dish.position.y = 1.2;
    mastGroup.add(dish);

    const sensorGlow = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.16, 0.16),
      new THREE.MeshStandardMaterial({
        color: 0x67e8f9,
        emissive: 0x22d3ee,
        emissiveIntensity: 3.2,
      })
    );
    sensorGlow.position.set(0, 1.2, 0.2);
    mastGroup.add(sensorGlow);
    group.add(mastGroup);

    this.addWhipAntenna(group, -0.85, 2.3, -1.3, 1.9);

    const wheels: THREE.Mesh[] = [];
    const wheelCoords: [number, number][] = [
      [-1.28, 1.65],
      [1.28, 1.65],
      [-1.28, -1.65],
      [1.28, -1.65],
    ];
    for (const [wx, wz] of wheelCoords) {
      const w = this.makeWheel(0.64, 0.46);
      w.position.set(wx, 0.64, wz);
      group.add(w);
      wheels.push(w);
    }

    const headlights = this.addHeadlightsWithSoftBeams(group, 0.82, 1.18, 2.68);
    this.addTaillights(group, 0.82, 1.2, -2.68);
    const sparkMesh = this.addSparkMesh(group, 1.65, 1.6);

    return {
      id: 'vanguard',
      name: 'Vanguard',
      role: 'vanguard',
      formationOffset: 22,
      laneOffset: -0.6,
      hp: 100,
      maxHp: 100,
      alive: true,
      currentDist: 22,
      group,
      wheels,
      chassisMaterials: [bodyMat, trimMat],
      originalColors: [bodyMat.color.clone(), trimMat.color.clone()],
      headlights,
      radarMast: mastGroup,
      damageFlashTimer: 0,
      smokeTimer: 0,
      dustTimer: 0,
      sparkMesh,
      smokePuffs: [],
    };
  }

  /**
   * Command Rig (Center VIP): heavy armored 6x6 carrier with radiator grille, mirrors,
   * mudguards, roof equipment crates, glowing cyan VIP payload strips & pulsing roof beacon.
   */
  private createCommandRig(): AlliedVehicle {
    const group = new THREE.Group();
    group.name = 'convoy-command';

    const bodyMat = this.createArmorMaterial(0x526878, 0.58, 0.48);
    const podMat = this.createArmorMaterial(0x6b7f8c, 0.54, 0.52);
    const darkMat = this.createArmorMaterial(0x283038, 0.5, 0.62);
    const crateMat = this.createArmorMaterial(0x585c4f, 0.72, 0.25);
    const glassMat = this.createTintedGlassMaterial();

    const cyanAccentMat = new THREE.MeshStandardMaterial({
      color: 0x67e8f9,
      emissive: 0x06b6d4,
      emissiveIntensity: 3.4,
      roughness: 0.18,
    });

    this.addContactShadow(group, 4.4, 10.6);

    const frame = new THREE.Mesh(new THREE.BoxGeometry(3.05, 1.0, 9.4), darkMat);
    frame.position.set(0, 1.18, 0);
    frame.castShadow = true;
    frame.receiveShadow = true;
    group.add(frame);

    const cab = new THREE.Mesh(new THREE.BoxGeometry(2.96, 1.95, 3.0), bodyMat);
    cab.position.set(0, 2.34, 2.95);
    cab.castShadow = true;
    cab.receiveShadow = true;
    group.add(cab);

    this.addRadiatorGrille(group, 1.72, 1.88, 4.47, 5);
    this.addSideMirrors(group, 1.48, 2.55, 3.95, darkMat);

    const visor = new THREE.Mesh(new THREE.BoxGeometry(2.58, 0.6, 0.2), glassMat);
    visor.position.set(0, 2.66, 4.48);
    visor.rotation.x = -0.14;
    group.add(visor);

    const brow = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.18, 0.45), darkMat);
    brow.position.set(0, 3.15, 4.48);
    group.add(brow);

    // Heavy front bullbar + winch bumper
    const bumper = new THREE.Mesh(new THREE.BoxGeometry(3.26, 0.78, 0.6), darkMat);
    bumper.position.set(0, 1.18, 4.78);
    group.add(bumper);
    for (const bx of [-0.92, 0.92]) {
      const guard = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1.05, 0.28), darkMat);
      guard.position.set(bx, 1.65, 4.92);
      group.add(guard);
    }

    const pod = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.38, 5.65), podMat);
    pod.position.set(0, 2.58, -1.55);
    pod.castShadow = true;
    pod.receiveShadow = true;
    group.add(pod);

    const roofCap = new THREE.Mesh(new THREE.BoxGeometry(2.55, 0.32, 4.9), darkMat);
    roofCap.position.set(0, 3.88, -1.55);
    group.add(roofCap);

    // Roof tactical equipment crates & HVAC pod
    const hvac = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.38, 1.5), crateMat);
    hvac.position.set(0, 4.18, -2.65);
    group.add(hvac);

    const stripGeo = new THREE.BoxGeometry(0.14, 0.24, 4.5);
    for (const side of [-1, 1]) {
      const strip = new THREE.Mesh(stripGeo, cyanAccentMat);
      strip.position.set(side * 1.63, 2.98, -1.55);
      group.add(strip);

      const sideWindow = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.52, 1.25), glassMat);
      sideWindow.position.set(side * 1.48, 2.68, 3.05);
      group.add(sideWindow);

      for (const fz of [3.1, -0.8, -3.1]) {
        const arch = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.28, 1.68), darkMat);
        arch.position.set(side * 1.64, 1.56, fz);
        group.add(arch);
      }
      // Rear axle mudguards
      const mudflap = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.52, 0.08), darkMat);
      mudflap.position.set(side * 1.64, 0.72, -3.96);
      group.add(mudflap);
    }

    const exhaustMat = new THREE.MeshStandardMaterial({
      color: 0x7d8792,
      roughness: 0.32,
      metalness: 0.85,
    });
    for (const side of [-1, 1]) {
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.12, 2.4, 8), exhaustMat);
      pipe.position.set(side * 1.56, 2.7, 1.32);
      group.add(pipe);
    }

    const beaconMat = cyanAccentMat.clone();
    const beaconMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.56, 0.68, 12), beaconMat);
    beaconMesh.position.set(0, 4.32, -0.45);
    group.add(beaconMesh);

    const beaconLight = new THREE.PointLight(0x22d3ee, 14, 28, 1.8);
    beaconLight.position.set(0, 4.95, -0.45);
    group.add(beaconLight);

    this.addWhipAntenna(group, -1.25, 3.9, -3.6, 2.4);
    this.addWhipAntenna(group, 1.25, 3.9, -3.6, 1.8);

    const wheels: THREE.Mesh[] = [];
    const zPositions = [3.1, -0.8, -3.1];
    for (const wz of zPositions) {
      for (const side of [-1, 1]) {
        const w = this.makeWheel(0.8, 0.56);
        w.position.set(side * 1.66, 0.8, wz);
        group.add(w);
        wheels.push(w);
      }
    }

    const headlights = this.addHeadlightsWithSoftBeams(group, 1.08, 1.58, 4.72);
    this.addTaillights(group, 1.15, 1.65, -4.42);
    const sparkMesh = this.addSparkMesh(group, 2.65, 3.6);

    return {
      id: 'command',
      name: 'Command Rig',
      role: 'command',
      formationOffset: 0,
      laneOffset: 0.4,
      hp: 220,
      maxHp: 220,
      alive: true,
      currentDist: 0,
      group,
      wheels,
      chassisMaterials: [bodyMat, podMat, darkMat],
      originalColors: [bodyMat.color.clone(), podMat.color.clone(), darkMat.color.clone()],
      headlights,
      beaconMesh,
      beaconLight,
      damageFlashTimer: 0,
      smokeTimer: 0,
      dustTimer: 0,
      sparkMesh,
      smokePuffs: [],
    };
  }

  /**
   * Tail Escort (Rear Guard): medium armored APC with sloped glacis, radiator slats,
   * side mirrors, reactive skirts, spare wheel, twin autocannon turret & soft headlights.
   */
  private createRearGuard(): AlliedVehicle {
    const group = new THREE.Group();
    group.name = 'convoy-rearguard';

    const bodyMat = this.createArmorMaterial(0x586664, 0.6, 0.45);
    const darkMat = this.createArmorMaterial(0x2d353a, 0.48, 0.64);
    const crateMat = this.createArmorMaterial(0x635743, 0.74, 0.22);
    const glassMat = this.createTintedGlassMaterial();

    this.addContactShadow(group, 3.9, 7.4);

    const hull = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.48, 6.3), bodyMat);
    hull.position.set(0, 1.42, 0);
    hull.castShadow = true;
    hull.receiveShadow = true;
    group.add(hull);

    this.addRadiatorGrille(group, 1.4, 1.46, 3.16, 4);
    this.addSideMirrors(group, 1.38, 2.22, 2.1, darkMat);

    const upper = new THREE.Mesh(new THREE.BoxGeometry(2.38, 0.78, 4.5), bodyMat);
    upper.position.set(0, 2.42, -0.25);
    upper.castShadow = true;
    group.add(upper);

    const slit = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.34, 0.16), glassMat);
    slit.position.set(0, 2.38, 2.02);
    slit.rotation.x = -0.25;
    group.add(slit);

    // Side reactive armor skirts + stowage boxes
    for (const side of [-1, 1]) {
      const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.68, 5.5), darkMat);
      skirt.position.set(side * 1.48, 1.45, 0);
      group.add(skirt);

      const stowBox = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.42, 1.25), crateMat);
      stowBox.position.set(side * 1.32, 2.32, -1.1);
      group.add(stowBox);
    }

    // Rear spare wheel mounted on back bulkhead
    const spare = this.makeWheel(0.5, 0.34);
    spare.rotation.y = Math.PI * 0.5;
    spare.position.set(0, 1.55, -3.32);
    group.add(spare);

    // Roof turret with twin rear-facing autocannon barrels
    const turret = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.96, 0.68, 10), darkMat);
    turret.position.set(0, 3.0, -0.2);
    turret.castShadow = true;
    group.add(turret);

    for (const bx of [-0.14, 0.14]) {
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.085, 2.35, 8), darkMat);
      barrel.rotation.x = Math.PI * 0.5;
      barrel.position.set(bx, 3.04, -1.55);
      group.add(barrel);
    }

    this.addWhipAntenna(group, 0.95, 2.8, -2.0, 2.0);

    const wheels: THREE.Mesh[] = [];
    const wheelCoords: [number, number][] = [
      [-1.52, 1.98],
      [1.52, 1.98],
      [-1.52, -1.98],
      [1.52, -1.98],
    ];
    for (const [wx, wz] of wheelCoords) {
      const w = this.makeWheel(0.74, 0.54);
      w.position.set(wx, 0.74, wz);
      group.add(w);
      wheels.push(w);
    }

    const headlights = this.addHeadlightsWithSoftBeams(group, 0.96, 1.48, 3.18);
    this.addTaillights(group, 0.98, 1.48, -3.18);
    const sparkMesh = this.addSparkMesh(group, 2.25, -1.4);

    return {
      id: 'rearguard',
      name: 'Rear Guard',
      role: 'rearguard',
      formationOffset: -22,
      laneOffset: -0.5,
      hp: 140,
      maxHp: 140,
      alive: true,
      currentDist: -22,
      group,
      wheels,
      chassisMaterials: [bodyMat, darkMat],
      originalColors: [bodyMat.color.clone(), darkMat.color.clone()],
      headlights,
      damageFlashTimer: 0,
      smokeTimer: 0,
      dustTimer: 0,
      sparkMesh,
      smokePuffs: [],
    };
  }

  public setScenario(scenario: ScenarioId): void {
    const cfg = SCENARIOS[scenario] ?? SCENARIOS.canyon_dusk;
    this.baseSpeed = cfg.convoySpeed;
    this.currentSpeed = cfg.convoySpeed;
  }

  public reset(): void {
    this.centerDist = 0;
    this.currentSpeed = this.baseSpeed;
    this.elapsedTime = 0;

    for (const v of this.vehicles) {
      v.hp = v.maxHp;
      v.alive = true;
      v.currentDist = this.centerDist + v.formationOffset;
      v.damageFlashTimer = 0;
      v.smokeTimer = 0;
      v.dustTimer = 0;

      for (let i = 0; i < v.chassisMaterials.length; i++) {
        v.chassisMaterials[i].color.copy(v.originalColors[i]);
        v.chassisMaterials[i].emissive.setHex(0x000000);
        v.chassisMaterials[i].emissiveIntensity = 0;
      }

      for (const h of v.headlights) {
        h.visible = true;
      }
      if (v.beaconMesh) {
        (v.beaconMesh.material as THREE.MeshStandardMaterial).emissiveIntensity = 3.4;
      }
      if (v.beaconLight) {
        v.beaconLight.intensity = 14;
      }
      if (v.sparkMesh) {
        v.sparkMesh.visible = false;
      }
      for (const puff of v.smokePuffs) {
        puff.mesh.visible = false;
        puff.age = 0;
      }

      this.placeVehicleOnSpline(v, false);
    }
  }

  private placeVehicleOnSpline(v: AlliedVehicle, destroyedTilt: boolean): void {
    this.highway.getPointAt(v.currentDist, this._pos);
    this.highway.getTangentAt(v.currentDist, this._tan);
    this.highway.getRightAt(v.currentDist, this._right);

    v.group.position.copy(this._pos).addScaledVector(this._right, v.laneOffset);
    this._look.copy(v.group.position).add(this._tan);
    v.group.lookAt(this._look);

    if (destroyedTilt) {
      v.group.rotateZ(0.16);
      v.group.rotateY(0.22);
    }
  }

  public update(dt: number, blockedSpeedFactor = 1.0): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);
    this.elapsedTime += safeDt;

    const clampedFactor = THREE.MathUtils.clamp(blockedSpeedFactor, 0.15, 1.0);
    const targetSpeed = this.baseSpeed * clampedFactor;
    this.currentSpeed = THREE.MathUtils.lerp(
      this.currentSpeed,
      targetSpeed,
      1 - Math.exp(-4.0 * safeDt)
    );

    const anyAlive = this.vehicles.some((v) => v.alive);
    if (anyAlive) {
      this.centerDist = Math.min(
        this.highway.missionDistance + 30,
        this.centerDist + this.currentSpeed * safeDt
      );
    }

    for (const v of this.vehicles) {
      if (v.alive) {
        v.currentDist = this.centerDist + v.formationOffset;
        this.placeVehicleOnSpline(v, false);

        const wheelSpin = (this.currentSpeed * safeDt) / 0.72;
        for (const w of v.wheels) {
          w.rotation.x += wheelSpin;
        }

        if (v.radarMast) {
          v.radarMast.rotation.y += safeDt * 2.6;
        }

        if (v.beaconMesh && v.beaconLight) {
          const pulse = 0.6 + 0.4 * Math.sin(this.elapsedTime * 5.2);
          (v.beaconMesh.material as THREE.MeshStandardMaterial).emissiveIntensity = 2.0 + pulse * 2.6;
          v.beaconLight.intensity = 8 + pulse * 10;
        }
      }

      if (v.damageFlashTimer > 0) {
        v.damageFlashTimer = Math.max(0, v.damageFlashTimer - safeDt);
        const flashIntensity = v.damageFlashTimer * 4.5;
        for (const mat of v.chassisMaterials) {
          mat.emissive.setHex(0xff3b20);
          mat.emissiveIntensity = flashIntensity;
        }
      } else if (v.alive) {
        for (const mat of v.chassisMaterials) {
          mat.emissiveIntensity = 0;
        }
      }

      this.updatePuffsAndSparks(v, safeDt);
    }
  }

  private updatePuffsAndSparks(v: AlliedVehicle, dt: number): void {
    const hpRatio = v.hp / v.maxHp;
    const isDamaged = hpRatio < 0.65 || !v.alive;

    if (v.sparkMesh) {
      if (hpRatio < 0.45 && v.alive) {
        v.sparkMesh.visible = Math.sin(this.elapsedTime * 28 + v.formationOffset) > 0.65;
        v.sparkMesh.rotation.y += dt * 12;
      } else {
        v.sparkMesh.visible = false;
      }
    }

    if (v.alive && this.currentSpeed > 3.5) {
      v.dustTimer += dt;
      if (v.dustTimer >= 0.24) {
        v.dustTimer = 0;
        const puff = v.smokePuffs.find((p) => !p.mesh.visible);
        if (puff) {
          this.highway.getTangentAt(v.currentDist, this._tan);
          puff.mesh.visible = true;
          puff.isDust = true;
          puff.age = 0;
          puff.maxAge = 0.95;
          puff.vy = 0.9 + Math.random() * 0.6;
          puff.vx = (Math.random() - 0.5) * 1.1;
          puff.vz = (Math.random() - 0.5) * 1.1;
          puff.mesh.position
            .copy(v.group.position)
            .addScaledVector(this._tan, -3.2)
            .add(new THREE.Vector3((Math.random() - 0.5) * 2.2, 0.55, (Math.random() - 0.5) * 0.8));
          puff.mesh.scale.setScalar(0.5);
          const mat = puff.mesh.material as THREE.MeshBasicMaterial;
          mat.color.setHex(0xb5845d);
          mat.opacity = 0.26;
        }
      }
    }

    if (isDamaged) {
      const interval = !v.alive ? 0.16 : hpRatio < 0.35 ? 0.22 : 0.42;
      v.smokeTimer += dt;
      if (v.smokeTimer >= interval) {
        v.smokeTimer = 0;
        const puff = v.smokePuffs.find((p) => !p.mesh.visible);
        if (puff) {
          puff.mesh.visible = true;
          puff.isDust = false;
          puff.age = 0;
          puff.maxAge = !v.alive ? 1.8 : 1.25;
          puff.vy = 2.6 + Math.random() * 1.4;
          puff.vx = (Math.random() - 0.5) * 1.4;
          puff.vz = (Math.random() - 0.5) * 1.4;
          puff.mesh.position.set(
            v.group.position.x + (Math.random() - 0.5) * 0.8,
            v.group.position.y + 2.35,
            v.group.position.z + (Math.random() - 0.5) * 0.8
          );
          puff.mesh.scale.setScalar(0.55);
          const mat = puff.mesh.material as THREE.MeshBasicMaterial;
          mat.color.setHex(!v.alive ? 0x18181b : hpRatio < 0.35 ? 0x292524 : 0x4b5563);
          mat.opacity = 0.72;
        }
      }
    }

    for (const puff of v.smokePuffs) {
      if (!puff.mesh.visible) continue;
      puff.age += dt;
      if (puff.age >= puff.maxAge) {
        puff.mesh.visible = false;
        continue;
      }
      const t = puff.age / puff.maxAge;
      puff.mesh.position.x += puff.vx * dt;
      puff.mesh.position.y += puff.vy * dt;
      puff.mesh.position.z += puff.vz * dt;
      puff.mesh.scale.setScalar(0.5 + t * (puff.isDust ? 1.85 : 2.15));
      const baseOpacity = puff.isDust ? 0.24 : 0.65;
      (puff.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * baseOpacity;
    }
  }

  public damageVehicle(id: string, amount: number): boolean {
    const v = this.vehicles.find((item) => item.id === id);
    if (!v || !v.alive || amount <= 0) return false;

    v.hp = Math.max(0, v.hp - amount);
    v.damageFlashTimer = 0.22;

    if (v.hp <= 0) {
      v.alive = false;
      for (const mat of v.chassisMaterials) {
        mat.color.setHex(0x1e1d1c);
        mat.emissive.setHex(0x3a1405);
        mat.emissiveIntensity = 0.6;
      }
      for (const h of v.headlights) {
        h.visible = false;
      }
      if (v.beaconMesh) {
        (v.beaconMesh.material as THREE.MeshStandardMaterial).emissiveIntensity = 0;
      }
      if (v.beaconLight) {
        v.beaconLight.intensity = 0;
      }
      this.placeVehicleOnSpline(v, true);
      return true;
    }

    return false;
  }

  public getDistance(): number {
    return this.centerDist;
  }

  public getSpeed(): number {
    return this.currentSpeed;
  }

  public getStatuses(): ConvoyVehicleStatus[] {
    return this.vehicles.map((v) => ({
      id: v.id,
      name: v.name,
      role: v.role,
      hp: Math.ceil(v.hp),
      maxHp: v.maxHp,
      alive: v.alive,
    }));
  }

  public getVehiclePosition(id: string, target = new THREE.Vector3()): THREE.Vector3 | null {
    const v = this.vehicles.find((item) => item.id === id);
    if (!v) return null;
    return target.copy(v.group.position);
  }

  public getVehicleDistance(id: string): number {
    const v = this.vehicles.find((item) => item.id === id);
    return v ? v.currentDist : this.centerDist;
  }

  public getCommandRigPosition(target = new THREE.Vector3()): THREE.Vector3 {
    const cmd = this.vehicles.find((item) => item.role === 'command');
    if (cmd) {
      return target.copy(cmd.group.position);
    }
    return this.highway.getPointAt(this.centerDist, target);
  }

  public getAliveVehicles(): AliveConvoyVehicle[] {
    return this.vehicles
      .filter((v) => v.alive)
      .map((v) => ({
        id: v.id,
        role: v.role,
        position: v.group.position.clone(),
        dist: v.currentDist,
      }));
  }

  public dispose(): void {
    for (const v of this.vehicles) {
      this.scene.remove(v.group);
      for (const puff of v.smokePuffs) {
        (puff.mesh.material as THREE.Material).dispose();
        this.scene.remove(puff.mesh);
      }
    }
    this.puffGeo.dispose();
  }
}
