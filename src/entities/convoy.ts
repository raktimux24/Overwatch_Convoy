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
  beaconMeshes: THREE.Mesh[];
  beaconLight?: THREE.PointLight;
  radarMast?: THREE.Object3D;
  turret?: THREE.Object3D;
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
 * Manages the 3 clearly differentiated allied military convoy vehicles:
 * - Vanguard (+22m): Low-slung fast recon buggy with emerald-green NATO stripes (#34d399),
 *   angled roll-cage exo-frame, exposed twin front shock struts, 45° rear spare rack, fast radar dish.
 * - Command Rig (0m VIP): Towering 6x6 heavy carrier (~1.5x taller & longer) with bright cyan-blue
 *   VIP trim (#38bdf8), glowing cyan roof core/satcom dome, side comms-pod blisters, sweeping strobe bar.
 * - Rear Guard (-22m): Wide squat armored APC with gold-amber chevron stripes (#f5a623), sloped glacis
 *   armor skirts, 360° rotating twin-barrel autocannon turret, rear blast doors & twin exhaust stacks.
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

  private createArmorMaterial(
    hex: number,
    roughness = 0.62,
    metalness = 0.44
  ): THREE.MeshStandardMaterial {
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
      color: 0x6c757f,
      roughness: 0.38,
      metalness: 0.8,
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
      color: 0x86929e,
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

  private addHeadlightsWithSoftBeams(
    group: THREE.Group,
    xSpread: number,
    y: number,
    zFront: number
  ): THREE.Object3D[] {
    const bulbGeo = new THREE.BoxGeometry(0.46, 0.22, 0.14);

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
      beamGroup.rotation.x = 0.095;
      beamGroup.add(new THREE.Mesh(horizBeamGeo, beamMat));
      beamGroup.add(new THREE.Mesh(vertBeamGeo, beamMat));
      group.add(beamGroup);
      objs.push(beamGroup);
    }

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
   * 1. Lead Scout (Vanguard): Sleek, low-slung fast recon buggy with bright emerald-green
   * NATO tactical stripes (#34d399), glowing green roof IFF beacon, angled roll-cage exo-frame,
   * exposed twin front suspension shock struts, rear spare wheel on a 45° rack, and fast radar dish.
   */
  private createVanguard(): AlliedVehicle {
    const group = new THREE.Group();
    group.name = 'convoy-vanguard';

    const bodyMat = this.createArmorMaterial(0x435c54, 0.58, 0.44);
    const trimMat = this.createArmorMaterial(0x232d30, 0.48, 0.64);
    const glassMat = this.createTintedGlassMaterial();
    const emeraldStripeMat = new THREE.MeshStandardMaterial({
      color: 0x34d399,
      emissive: 0x059669,
      emissiveIntensity: 0.85,
      roughness: 0.35,
      metalness: 0.25,
    });
    const emeraldBeaconMat = new THREE.MeshStandardMaterial({
      color: 0x6ee7b7,
      emissive: 0x34d399,
      emissiveIntensity: 3.2,
      roughness: 0.18,
    });
    const shockSpringMat = new THREE.MeshStandardMaterial({
      color: 0x34d399,
      roughness: 0.35,
      metalness: 0.72,
    });
    const chromeMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.2,
      metalness: 0.9,
    });

    this.addContactShadow(group, 3.3, 6.2);

    // Low-slung sleek buggy tub & tapered nose hood
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.68, 5.1), bodyMat);
    chassis.position.set(0, 0.92, 0);
    chassis.castShadow = true;
    chassis.receiveShadow = true;
    group.add(chassis);

    const hood = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.3, 1.85), bodyMat);
    hood.position.set(0, 1.36, 1.55);
    hood.rotation.x = 0.16;
    hood.castShadow = true;
    group.add(hood);

    // Bright emerald NATO hood stripe + side livery stripes
    const hoodStripe = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.06, 1.75), emeraldStripeMat);
    hoodStripe.position.set(0, 1.52, 1.55);
    hoodStripe.rotation.x = 0.16;
    group.add(hoodStripe);

    for (const side of [-1, 1]) {
      const flankStripe = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.2, 3.6), emeraldStripeMat);
      flankStripe.position.set(side * 1.07, 1.06, -0.1);
      group.add(flankStripe);

      // Exposed twin front coilover suspension shock struts!
      const shockRod = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.95, 8), chromeMat);
      shockRod.position.set(side * 1.04, 1.02, 1.78);
      shockRod.rotation.z = side * 0.28;
      group.add(shockRod);

      const shockCoil = new THREE.Mesh(
        new THREE.CylinderGeometry(0.11, 0.11, 0.45, 8),
        shockSpringMat
      );
      shockCoil.position.set(side * 1.0, 1.12, 1.78);
      shockCoil.rotation.z = side * 0.28;
      group.add(shockCoil);

      // Compact flared fenders
      for (const fz of [1.72, -1.68]) {
        const fender = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.18, 1.25), trimMat);
        fender.position.set(side * 1.22, 1.24, fz);
        group.add(fender);
      }
    }

    this.addRadiatorGrille(group, 1.05, 0.96, 2.57, 3);

    // Compact low armored cockpit
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.72, 2.15), bodyMat);
    cabin.position.set(0, 1.62, -0.15);
    cabin.castShadow = true;
    group.add(cabin);

    const visor = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.46, 0.16), glassMat);
    visor.position.set(0, 1.64, 0.94);
    visor.rotation.x = -0.45;
    group.add(visor);

    // Angled tubular roll-cage exo-frame arching over cockpit
    const tubeGeoFront = new THREE.CylinderGeometry(0.065, 0.065, 1.35, 8);
    const tubeGeoTop = new THREE.CylinderGeometry(0.065, 0.065, 2.35, 8);
    const tubeGeoRear = new THREE.CylinderGeometry(0.065, 0.065, 1.65, 8);
    for (const side of [-1, 1]) {
      const aPillar = new THREE.Mesh(tubeGeoFront, trimMat);
      aPillar.position.set(side * 0.92, 1.74, 1.0);
      aPillar.rotation.x = -0.48;
      group.add(aPillar);

      const roofRail = new THREE.Mesh(tubeGeoTop, emeraldStripeMat);
      roofRail.rotation.x = Math.PI * 0.5;
      roofRail.position.set(side * 0.92, 2.12, -0.25);
      group.add(roofRail);

      const cPillar = new THREE.Mesh(tubeGeoRear, trimMat);
      cPillar.position.set(side * 0.92, 1.65, -1.78);
      cPillar.rotation.x = 0.65;
      group.add(cPillar);
    }

    // Glowing emerald-green roof IFF beacon
    const beaconMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.28, 0.34, 0.32, 10),
      emeraldBeaconMat
    );
    beaconMesh.position.set(-0.35, 2.24, 0.35);
    group.add(beaconMesh);

    const beaconLight = new THREE.PointLight(0x34d399, 8, 18, 1.8);
    beaconLight.position.set(-0.35, 2.7, 0.35);
    group.add(beaconLight);

    // Front tubular brush bullbar
    const bullbar = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.42, 0.28), trimMat);
    bullbar.position.set(0, 0.92, 2.72);
    group.add(bullbar);

    // Rear spare wheel mounted on a 45° angled tubular rack
    const spareRack = new THREE.Group();
    spareRack.position.set(0, 1.56, -2.02);
    spareRack.rotation.x = Math.PI * 0.25; // 45° angled rack!
    const rackPlate = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.1, 1.1), trimMat);
    spareRack.add(rackPlate);
    const spare = this.makeWheel(0.48, 0.34);
    spare.rotation.z = Math.PI * 0.5;
    spare.position.y = 0.22;
    spareRack.add(spare);
    group.add(spareRack);

    // Rapidly spinning radar dish mast
    const mastGroup = new THREE.Group();
    mastGroup.position.set(0.32, 2.12, -0.55);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 1.25, 8), trimMat);
    pole.position.y = 0.62;
    mastGroup.add(pole);

    const dish = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.32, 0.34), trimMat);
    dish.position.y = 1.28;
    mastGroup.add(dish);

    const dishAccent = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.12, 0.12), emeraldBeaconMat);
    dishAccent.position.set(0, 1.28, 0.2);
    mastGroup.add(dishAccent);
    group.add(mastGroup);

    this.addWhipAntenna(group, -0.82, 2.08, -1.25, 2.0);

    const wheels: THREE.Mesh[] = [];
    const wheelCoords: [number, number][] = [
      [-1.24, 1.72],
      [1.24, 1.72],
      [-1.24, -1.68],
      [1.24, -1.68],
    ];
    for (const [wx, wz] of wheelCoords) {
      const w = this.makeWheel(0.64, 0.46);
      w.position.set(wx, 0.64, wz);
      group.add(w);
      wheels.push(w);
    }

    const headlights = this.addHeadlightsWithSoftBeams(group, 0.74, 1.05, 2.58);
    this.addTaillights(group, 0.74, 1.08, -2.56);
    const sparkMesh = this.addSparkMesh(group, 1.55, 1.55);

    return {
      id: 'vanguard',
      name: 'Vanguard',
      role: 'vanguard',
      formationOffset: 22,
      laneOffset: -0.7,
      hp: 100,
      maxHp: 100,
      alive: true,
      currentDist: 22,
      group,
      wheels,
      chassisMaterials: [bodyMat, trimMat],
      originalColors: [bodyMat.color.clone(), trimMat.color.clone()],
      headlights,
      beaconMeshes: [beaconMesh],
      beaconLight,
      radarMast: mastGroup,
      damageFlashTimer: 0,
      smokeTimer: 0,
      dustTimer: 0,
      sparkMesh,
      smokePuffs: [],
    };
  }

  /**
   * 2. Command Rig (Center VIP): Massive, towering 6x6 armored command carrier (~1.5x taller & longer)
   * with crisp bright cyan-blue VIP trim (#38bdf8), glowing cyan roof core / satcom dish dome,
   * dual side comms-pod blisters, reinforced sloped cab nose, roof AC/generator units & dual-beacon strobe bar.
   */
  private createCommandRig(): AlliedVehicle {
    const group = new THREE.Group();
    group.name = 'convoy-command';

    const bodyMat = this.createArmorMaterial(0x4b6478, 0.56, 0.48);
    const podMat = this.createArmorMaterial(0x637c8f, 0.52, 0.52);
    const darkMat = this.createArmorMaterial(0x252e38, 0.48, 0.64);
    const unitMat = this.createArmorMaterial(0x4e5963, 0.66, 0.36);
    const glassMat = this.createTintedGlassMaterial();

    const cyanTrimMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0284c7,
      emissiveIntensity: 1.2,
      roughness: 0.28,
      metalness: 0.35,
    });
    const cyanBeaconMat = new THREE.MeshStandardMaterial({
      color: 0x7dd3fc,
      emissive: 0x38bdf8,
      emissiveIntensity: 3.6,
      roughness: 0.16,
    });

    this.addContactShadow(group, 4.9, 12.2);

    // Massive 6x6 lower chassis frame
    const frame = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.15, 10.8), darkMat);
    frame.position.set(0, 1.28, 0);
    frame.castShadow = true;
    frame.receiveShadow = true;
    group.add(frame);

    // Towering reinforced armored cab with sloped armored nose
    const cab = new THREE.Mesh(new THREE.BoxGeometry(3.32, 2.35, 3.2), bodyMat);
    cab.position.set(0, 2.75, 3.5);
    cab.castShadow = true;
    cab.receiveShadow = true;
    group.add(cab);

    const slopedNose = new THREE.Mesh(new THREE.BoxGeometry(3.12, 1.25, 1.35), bodyMat);
    slopedNose.position.set(0, 1.98, 5.15);
    slopedNose.rotation.x = 0.24;
    slopedNose.castShadow = true;
    group.add(slopedNose);

    this.addRadiatorGrille(group, 1.95, 1.92, 5.76, 5);
    this.addSideMirrors(group, 1.66, 3.05, 4.4, darkMat);

    // Armored recessed windshield + cyan VIP brow trim
    const visor = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.72, 0.22), glassMat);
    visor.position.set(0, 3.18, 5.12);
    visor.rotation.x = -0.18;
    group.add(visor);

    const brow = new THREE.Mesh(new THREE.BoxGeometry(3.25, 0.24, 0.55), cyanTrimMat);
    brow.position.set(0, 3.82, 5.12);
    group.add(brow);

    // Sweeping dual-beacon cyan roof strobe bar on cab roof
    const strobeHousing = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.22, 0.42), darkMat);
    strobeHousing.position.set(0, 4.02, 4.15);
    group.add(strobeHousing);

    const strobeL = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.24, 0.44), cyanBeaconMat.clone());
    strobeL.position.set(-0.78, 4.04, 4.15);
    group.add(strobeL);

    const strobeR = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.24, 0.44), cyanBeaconMat.clone());
    strobeR.position.set(0.78, 4.04, 4.15);
    group.add(strobeR);

    // Heavy V-bumper ram guard
    const bumper = new THREE.Mesh(new THREE.BoxGeometry(3.55, 0.85, 0.65), darkMat);
    bumper.position.set(0, 1.25, 5.62);
    group.add(bumper);

    // Towering armored VIP Command Pod
    const pod = new THREE.Mesh(new THREE.BoxGeometry(3.56, 3.05, 6.7), podMat);
    pod.position.set(0, 3.15, -1.75);
    pod.castShadow = true;
    pod.receiveShadow = true;
    group.add(pod);

    const roofCap = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.36, 6.1), darkMat);
    roofCap.position.set(0, 4.82, -1.75);
    group.add(roofCap);

    // Crisp bright cyan-blue VIP armor trim rails + dual side comms-pod blisters
    const stripGeo = new THREE.BoxGeometry(0.18, 0.32, 5.9);
    const blisterGeo = new THREE.BoxGeometry(0.42, 1.25, 2.8);
    const blisterSlitGeo = new THREE.BoxGeometry(0.46, 0.18, 2.2);
    for (const side of [-1, 1]) {
      const strip = new THREE.Mesh(stripGeo, cyanTrimMat);
      strip.position.set(side * 1.82, 3.92, -1.75);
      group.add(strip);

      // Side comms-pod blister housing
      const blister = new THREE.Mesh(blisterGeo, darkMat);
      blister.position.set(side * 1.92, 2.85, -1.75);
      blister.castShadow = true;
      group.add(blister);

      const slit = new THREE.Mesh(blisterSlitGeo, cyanBeaconMat);
      slit.position.set(side * 1.95, 2.85, -1.75);
      group.add(slit);

      const sideWindow = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.62, 1.45), glassMat);
      sideWindow.position.set(side * 1.66, 3.12, 3.55);
      group.add(sideWindow);

      for (const fz of [3.55, -0.75, -3.55]) {
        const arch = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.3, 1.82), darkMat);
        arch.position.set(side * 1.84, 1.72, fz);
        group.add(arch);
      }
    }

    // Roof AC / generator units behind the glowing core dome
    const genUnit = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.55, 1.65), unitMat);
    genUnit.position.set(0, 5.2, -3.55);
    group.add(genUnit);

    const acUnit = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.42, 1.15), unitMat);
    acUnit.position.set(0, 5.15, 0.65);
    group.add(acUnit);

    // Towering glowing cyan VIP core & satcom dish dome
    const domeBase = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.12, 0.45, 14), darkMat);
    domeBase.position.set(0, 5.18, -1.45);
    group.add(domeBase);

    const coreBeaconMat = cyanBeaconMat.clone();
    const coreDome = new THREE.Mesh(
      new THREE.SphereGeometry(0.86, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.6),
      coreBeaconMat
    );
    coreDome.position.set(0, 5.34, -1.45);
    group.add(coreDome);

    const beaconLight = new THREE.PointLight(0x38bdf8, 16, 34, 1.7);
    beaconLight.position.set(0, 6.2, -1.45);
    group.add(beaconLight);

    // Dual chrome exhaust stacks behind cab
    const exhaustMat = new THREE.MeshStandardMaterial({
      color: 0x8a95a1,
      roughness: 0.28,
      metalness: 0.88,
    });
    for (const side of [-1, 1]) {
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.14, 3.1, 8), exhaustMat);
      pipe.position.set(side * 1.74, 3.35, 1.78);
      group.add(pipe);
    }

    this.addWhipAntenna(group, -1.42, 4.85, -4.6, 2.8);
    this.addWhipAntenna(group, 1.42, 4.85, -4.6, 2.2);

    const wheels: THREE.Mesh[] = [];
    const zPositions = [3.55, -0.75, -3.55];
    for (const wz of zPositions) {
      for (const side of [-1, 1]) {
        const w = this.makeWheel(0.88, 0.62);
        w.position.set(side * 1.88, 0.88, wz);
        group.add(w);
        wheels.push(w);
      }
    }

    const headlights = this.addHeadlightsWithSoftBeams(group, 1.2, 1.68, 5.65);
    this.addTaillights(group, 1.32, 1.8, -5.12);
    const sparkMesh = this.addSparkMesh(group, 3.1, 4.1);

    return {
      id: 'command',
      name: 'Command Rig',
      role: 'command',
      formationOffset: 0,
      laneOffset: 0.45,
      hp: 220,
      maxHp: 220,
      alive: true,
      currentDist: 0,
      group,
      wheels,
      chassisMaterials: [bodyMat, podMat, darkMat],
      originalColors: [bodyMat.color.clone(), podMat.color.clone(), darkMat.color.clone()],
      headlights,
      beaconMeshes: [coreDome, strobeL, strobeR],
      beaconLight,
      damageFlashTimer: 0,
      smokeTimer: 0,
      dustTimer: 0,
      sparkMesh,
      smokePuffs: [],
    };
  }

  /**
   * 3. Tail Escort (Rear Guard): Wide, squat heavy armored APC with crisp gold-amber
   * chevron stripes (#f5a623), glowing amber roof IFF strobe, sloped glacis armor skirts,
   * prominent 360° rotating twin-barrel autocannon turret, rear blast doors & twin exhaust stacks.
   */
  private createRearGuard(): AlliedVehicle {
    const group = new THREE.Group();
    group.name = 'convoy-rearguard';

    const bodyMat = this.createArmorMaterial(0x4c5457, 0.58, 0.48);
    const darkMat = this.createArmorMaterial(0x282e33, 0.46, 0.66);
    const glassMat = this.createTintedGlassMaterial();

    const amberChevronMat = new THREE.MeshStandardMaterial({
      color: 0xf5a623,
      emissive: 0xb45309,
      emissiveIntensity: 0.95,
      roughness: 0.34,
      metalness: 0.28,
    });
    const amberBeaconMat = new THREE.MeshStandardMaterial({
      color: 0xfcd34d,
      emissive: 0xf5a623,
      emissiveIntensity: 3.4,
      roughness: 0.18,
    });
    const exhaustMat = new THREE.MeshStandardMaterial({
      color: 0x6f7882,
      roughness: 0.35,
      metalness: 0.85,
    });

    this.addContactShadow(group, 4.4, 7.6);

    // Wide, squat armored APC lower hull
    const hull = new THREE.Mesh(new THREE.BoxGeometry(3.15, 1.38, 6.4), bodyMat);
    hull.position.set(0, 1.34, 0);
    hull.castShadow = true;
    hull.receiveShadow = true;
    group.add(hull);

    // Sloped front glacis plate
    const glacis = new THREE.Mesh(new THREE.BoxGeometry(3.05, 0.95, 1.2), bodyMat);
    glacis.position.set(0, 1.56, 3.1);
    glacis.rotation.x = 0.52;
    glacis.castShadow = true;
    group.add(glacis);

    this.addRadiatorGrille(group, 1.55, 1.24, 3.24, 3);
    this.addSideMirrors(group, 1.55, 2.08, 2.15, darkMat);

    // Wide squat armored superstructure
    const upper = new THREE.Mesh(new THREE.BoxGeometry(2.78, 0.68, 4.65), bodyMat);
    upper.position.set(0, 2.26, -0.35);
    upper.castShadow = true;
    group.add(upper);

    const slit = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.32, 0.16), glassMat);
    slit.position.set(0, 2.24, 2.02);
    slit.rotation.x = -0.25;
    group.add(slit);

    // Sloped side glacis armor skirts + bold gold-amber rear-guard chevron stripes
    for (const side of [-1, 1]) {
      const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.78, 5.75), darkMat);
      skirt.position.set(side * 1.66, 1.34, 0);
      skirt.rotation.z = side * -0.18;
      group.add(skirt);

      // Bold gold-amber flank stripe
      const amberBar = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.28, 4.8), amberChevronMat);
      amberBar.position.set(side * 1.68, 1.72, -0.15);
      group.add(amberBar);

      // Twin angled chevron marks near rear flanks
      for (const cz of [-1.8, -2.45]) {
        const chev = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.45, 0.26), amberChevronMat);
        chev.position.set(side * 1.69, 1.38, cz);
        chev.rotation.x = 0.55;
        group.add(chev);
      }

      // Twin rear exhaust stacks
      const stack = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 1.75, 8), exhaustMat);
      stack.position.set(side * 1.24, 2.18, -3.15);
      group.add(stack);
    }

    // Armored split rear blast doors with center latch & gold-amber caution stripe
    for (const side of [-1, 1]) {
      const door = new THREE.Mesh(new THREE.BoxGeometry(0.92, 1.45, 0.16), darkMat);
      door.position.set(side * 0.5, 1.42, -3.24);
      group.add(door);
    }
    const rearStripe = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.24, 0.18), amberChevronMat);
    rearStripe.position.set(0, 1.98, -3.26);
    group.add(rearStripe);

    // Amber roof IFF strobe on forward roof deck
    const strobeMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.3, 0.36, 0.34, 10),
      amberBeaconMat
    );
    strobeMesh.position.set(0, 2.74, 1.45);
    group.add(strobeMesh);

    const beaconLight = new THREE.PointLight(0xf5a623, 8, 18, 1.8);
    beaconLight.position.set(0, 3.2, 1.45);
    group.add(beaconLight);

    // Prominent 360° rotating twin-barrel autocannon turret
    const turretGroup = new THREE.Group();
    turretGroup.position.set(0, 2.62, -0.55);

    const turretRing = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.16, 0.26, 12), darkMat);
    turretRing.position.y = 0.12;
    turretGroup.add(turretRing);

    const turretBody = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.68, 1.85), bodyMat);
    turretBody.position.set(0, 0.54, 0);
    turretBody.castShadow = true;
    turretGroup.add(turretBody);

    // Gold-amber turret trim stripe
    const turretStripe = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.16, 1.25), amberChevronMat);
    turretStripe.position.set(0, 0.54, 0.1);
    turretGroup.add(turretStripe);

    const mantlet = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.44, 0.5), darkMat);
    mantlet.position.set(0, 0.56, -1.05);
    turretGroup.add(mantlet);

    for (const bx of [-0.2, 0.2]) {
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.095, 2.75, 8), darkMat);
      barrel.rotation.x = Math.PI * 0.5;
      barrel.position.set(bx, 0.58, -2.35);
      turretGroup.add(barrel);

      const muzzleBrake = new THREE.Mesh(
        new THREE.CylinderGeometry(0.11, 0.11, 0.28, 8),
        exhaustMat
      );
      muzzleBrake.rotation.x = Math.PI * 0.5;
      muzzleBrake.position.set(bx, 0.58, -3.72);
      turretGroup.add(muzzleBrake);
    }
    group.add(turretGroup);

    this.addWhipAntenna(group, 1.2, 2.6, -2.3, 2.1);

    const wheels: THREE.Mesh[] = [];
    const wheelCoords: [number, number][] = [
      [-1.68, 1.98],
      [1.68, 1.98],
      [-1.68, -1.98],
      [1.68, -1.98],
    ];
    for (const [wx, wz] of wheelCoords) {
      const w = this.makeWheel(0.76, 0.58);
      w.position.set(wx, 0.76, wz);
      group.add(w);
      wheels.push(w);
    }

    const headlights = this.addHeadlightsWithSoftBeams(group, 1.08, 1.38, 3.28);
    this.addTaillights(group, 1.2, 1.48, -3.26);
    const sparkMesh = this.addSparkMesh(group, 2.25, -1.4);

    return {
      id: 'rearguard',
      name: 'Rear Guard',
      role: 'rearguard',
      formationOffset: -22,
      laneOffset: -0.55,
      hp: 140,
      maxHp: 140,
      alive: true,
      currentDist: -22,
      group,
      wheels,
      chassisMaterials: [bodyMat, darkMat],
      originalColors: [bodyMat.color.clone(), darkMat.color.clone()],
      headlights,
      beaconMeshes: [strobeMesh],
      beaconLight,
      turret: turretGroup,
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
      for (const bm of v.beaconMeshes) {
        (bm.material as THREE.MeshStandardMaterial).emissiveIntensity = 3.2;
      }
      if (v.beaconLight) {
        v.beaconLight.intensity = v.role === 'command' ? 16 : 8;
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

        // Rapidly spinning Vanguard radar dish
        if (v.radarMast) {
          v.radarMast.rotation.y += safeDt * 5.4;
        }

        // 360° scanning Rear Guard twin-barrel autocannon turret
        if (v.turret) {
          v.turret.rotation.y = Math.sin(this.elapsedTime * 0.9) * 1.25;
        }

        // Distinctive IFF roof beacons & sweeping Command Rig dual-beacon strobe bar
        if (v.beaconMeshes.length > 0) {
          if (v.role === 'command' && v.beaconMeshes.length >= 3) {
            const corePulse = 0.65 + 0.35 * Math.sin(this.elapsedTime * 4.8);
            (v.beaconMeshes[0].material as THREE.MeshStandardMaterial).emissiveIntensity =
              2.2 + corePulse * 2.2;
            const alt = Math.sin(this.elapsedTime * 9.5) > 0;
            (v.beaconMeshes[1].material as THREE.MeshStandardMaterial).emissiveIntensity = alt
              ? 4.4
              : 0.8;
            (v.beaconMeshes[2].material as THREE.MeshStandardMaterial).emissiveIntensity = alt
              ? 0.8
              : 4.4;
            if (v.beaconLight) {
              v.beaconLight.intensity = 10 + corePulse * 10;
            }
          } else {
            const pulse = 0.55 + 0.45 * Math.sin(this.elapsedTime * 6.0 + v.formationOffset);
            (v.beaconMeshes[0].material as THREE.MeshStandardMaterial).emissiveIntensity =
              1.6 + pulse * 2.4;
            if (v.beaconLight) {
              v.beaconLight.intensity = 5 + pulse * 6;
            }
          }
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
      for (const bm of v.beaconMeshes) {
        (bm.material as THREE.MeshStandardMaterial).emissiveIntensity = 0;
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
