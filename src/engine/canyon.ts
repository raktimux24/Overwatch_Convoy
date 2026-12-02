import * as THREE from 'three';
import type { ScenarioId } from '../types';
import { HighwaySpline } from './highway';
import {
  getCliffTextureSet,
  getDustMoteTexture,
  getHeadlightBeamTexture,
  getHeadlightPoolTexture,
  getRoadTextureSet,
} from './textures';

const CHUNK_COUNT = 4;
const CHUNK_LENGTH = 180;
const LENGTH_SEGMENTS = 40;

const LEFT_PROFILE: [number, number][] = [
  [0, -0.02],
  [4.5, -0.4],
  [10.5, 6.2],
  [13.5, 13.8],
  [16.0, 15.0],
  [23.5, 15.2],
  [30.0, 28.0],
  [35.0, 31.5],
  [43.0, 44.5],
  [68.0, 52.0],
  [108.0, 48.0],
];

const RIGHT_PROFILE: [number, number][] = [
  [0, -0.02],
  [4.5, -0.4],
  [10.0, 5.4],
  [14.5, 11.4],
  [21.5, 11.7],
  [30.0, 19.5],
  [38.0, 22.8],
  [48.0, 24.8],
  [76.0, 19.0],
  [108.0, 16.0],
];

const BOULDERS_PER_CHUNK = 26;
const SPIRES_PER_CHUNK = 11;
const GUARDRAIL_POSTS_PER_CHUNK = 36;
const BARRIERS_PER_CHUNK = 28;
const MARKERS_PER_CHUNK = 24;
const MILEPOSTS_PER_CHUNK = 12;
const FLARES_PER_CHUNK = 10;
const LAVA_STRIPS_PER_CHUNK = 20;
const DRAGONS_TEETH_PER_CHUNK = 12;
const SCRUB_PER_CHUNK = 34;
const DASHES_PER_CHUNK = 15;
const DUST_MOTE_COUNT = 220;

function hash2D(a: number, b: number): number {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

/**
 * Builds an angular, flat-topped stratified desert rock slab / craggy mesa outcrop
 * with asymmetric chiseled ledges and rock-tone vertex color variation (never spherical).
 */
function createCraggyMesaRockGeometry(): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(0.68, 1.15, 1.0, 7, 3);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    const angle = Math.atan2(z, x);
    // Angular asymmetric ledge displacement
    const ledge =
      1.0 +
      0.28 * Math.sin(angle * 3.0 + 0.8) +
      0.16 * Math.cos(angle * 5.0 - 0.4);
    const strataStep = y > 0.1 ? 0.84 : y > -0.2 ? 1.06 : 1.12;

    x *= ledge * strataStep;
    z *= ledge * strataStep * 0.82; // Elongated slab proportions

    // Keep top slightly terraced/flat like real desert mesa rock
    if (y > 0.42) {
      y = 0.42 + Math.sin(angle * 2.0) * 0.06;
    } else {
      y += Math.sin(angle * 4.0 + y * 5.0) * 0.05;
    }

    pos.setXYZ(i, x, y, z);

    // Subtle warm ochre top -> deeper terracotta/shadowed iron-oxide base
    if (y > 0.25) {
      c.setRGB(0.84, 0.56, 0.38);
    } else if (y > -0.15) {
      c.setRGB(0.70, 0.40, 0.25);
    } else {
      c.setRGB(0.48, 0.26, 0.18);
    }
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a flat-topped stepped mesa pinnacle / jagged rock hoodoo for canyon rims.
 */
function createMesaPinnacleGeometry(): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(0.28, 1.05, 1.0, 6, 4);
  geo.translate(0, 0.5, 0);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    const angle = Math.atan2(z, x);
    // Stepped sandstone shelves up the pinnacle
    const shelf = 1.0 + 0.22 * Math.sin(y * Math.PI * 4.0) + 0.18 * Math.cos(angle * 3.0 + y * 2.0);
    x *= shelf;
    z *= shelf * 0.85;
    pos.setXYZ(i, x, y, z);

    const t = Math.max(0, Math.min(1, y));
    c.setRGB(0.55 + t * 0.34, 0.30 + t * 0.24, 0.20 + t * 0.16);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

interface CanyonChunk {
  chunkIndex: number;
  group: THREE.Group;
  roadMesh: THREE.Mesh;
  leftWallMesh: THREE.Mesh;
  rightWallMesh: THREE.Mesh;
  boulders: THREE.InstancedMesh;
  spires: THREE.InstancedMesh;
  barriers: THREE.InstancedMesh;
  guardPosts: THREE.InstancedMesh;
  solarMarkers: THREE.InstancedMesh;
  mileposts: THREE.InstancedMesh;
  flares: THREE.InstancedMesh;
  lavaStrips: THREE.InstancedMesh;
  dragonsTeeth: THREE.InstancedMesh;
  scrub: THREE.InstancedMesh;
  dashes: THREE.InstancedMesh;
  gantry: THREE.Group;
  gantryFloodlights: THREE.Group;
  rimTower: THREE.Group;
}

/**
 * Chunk-based high-fidelity procedural desert canyon terrain pool.
 * Features PBR sandstone & weathered asphalt, angular flat-topped craggy mesa rocks,
 * roadside reflective mileposts, canyon rim utility/comm towers, overhead gantries,
 * bloom-ready solar road markers, and drifting golden-hour atmospheric dust motes.
 */
export class CanyonPool {
  private readonly scene: THREE.Scene;
  private readonly highway: HighwaySpline;
  private readonly chunks: CanyonChunk[] = [];
  private readonly cachedTerrainMeshes: THREE.Object3D[] = [];
  private readonly tunnelGroup: THREE.Group;
  private readonly gantryLight: THREE.PointLight;
  private readonly staleChunksScratch: CanyonChunk[] = [];
  private readonly dustPoints: THREE.Points;
  private readonly dustMat: THREE.PointsMaterial;
  private readonly dustOffsets: Float32Array;
  private currentScenario: ScenarioId = 'canyon_dusk';
  private lastConvoyDist = 0;
  private frameCounter = 0;
  private elapsedTime = 0;

  // Shared PBR materials & instanced geometries
  private readonly roadMat: THREE.MeshStandardMaterial;
  private readonly cliffMat: THREE.MeshStandardMaterial;
  private readonly boulderMat: THREE.MeshStandardMaterial;
  private readonly spireMat: THREE.MeshStandardMaterial;
  private readonly barrierMat: THREE.MeshStandardMaterial;
  private readonly steelMat: THREE.MeshStandardMaterial;
  private readonly markerMat: THREE.MeshStandardMaterial;
  private readonly milepostMat: THREE.MeshStandardMaterial;
  private readonly flareMat: THREE.MeshStandardMaterial;
  private readonly lavaMat: THREE.MeshStandardMaterial;
  private readonly obsidianMat: THREE.MeshStandardMaterial;
  private readonly gantryBeaconMat: THREE.MeshStandardMaterial;
  private readonly scrubMat: THREE.MeshStandardMaterial;
  private readonly dashMat: THREE.MeshStandardMaterial;

  private readonly boulderGeo: THREE.BufferGeometry;
  private readonly spireGeo: THREE.BufferGeometry;
  private readonly barrierGeo: THREE.BufferGeometry;
  private readonly postGeo: THREE.BufferGeometry;
  private readonly markerGeo: THREE.BufferGeometry;
  private readonly milepostGeo: THREE.BufferGeometry;
  private readonly flareGeo: THREE.BufferGeometry;
  private readonly lavaGeo: THREE.BufferGeometry;
  private readonly toothGeo: THREE.BufferGeometry;
  private readonly scrubGeo: THREE.BufferGeometry;
  private readonly dashGeo: THREE.BufferGeometry;

  private readonly _p = new THREE.Vector3();
  private readonly _t = new THREE.Vector3();
  private readonly _r = new THREE.Vector3();
  private readonly _dummy = new THREE.Object3D();
  private readonly _color = new THREE.Color();

  constructor(scene: THREE.Scene, highway: HighwaySpline) {
    this.scene = scene;
    this.highway = highway;

    const asphaltTex = getRoadTextureSet('canyon_dusk');
    const sandstoneTex = getCliffTextureSet('canyon_dusk');

    this.roadMat = new THREE.MeshStandardMaterial({
      map: asphaltTex.map,
      bumpMap: asphaltTex.bumpMap,
      bumpScale: 0.14,
      roughnessMap: asphaltTex.roughnessMap,
      roughness: 0.9,
      metalness: 0.08,
      vertexColors: true,
    });

    this.cliffMat = new THREE.MeshStandardMaterial({
      map: sandstoneTex.map,
      bumpMap: sandstoneTex.bumpMap,
      bumpScale: 0.45,
      roughnessMap: sandstoneTex.roughnessMap,
      roughness: 0.94,
      metalness: 0.03,
      vertexColors: true,
    });

    // Craggy angular mesa rocks use vertex color strata + bump (no wrapped stripes)
    this.boulderMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      bumpMap: sandstoneTex.bumpMap,
      bumpScale: 0.25,
      roughness: 0.94,
      metalness: 0.03,
      flatShading: true,
    });

    this.spireMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      bumpMap: sandstoneTex.bumpMap,
      bumpScale: 0.3,
      roughness: 0.93,
      metalness: 0.03,
      flatShading: true,
    });

    this.barrierMat = new THREE.MeshStandardMaterial({
      color: 0xa29d95,
      roughness: 0.86,
      metalness: 0.12,
    });

    this.steelMat = new THREE.MeshStandardMaterial({
      color: 0x5c6670,
      roughness: 0.48,
      metalness: 0.68,
    });

    this.markerMat = new THREE.MeshStandardMaterial({
      color: 0xffd27a,
      emissive: 0xff9e2c,
      emissiveIntensity: 3.1,
      roughness: 0.25,
    });

    this.milepostMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      emissive: 0xffb84d,
      emissiveIntensity: 1.3,
      roughness: 0.35,
      metalness: 0.4,
    });

    this.flareMat = new THREE.MeshStandardMaterial({
      color: 0xff785a,
      emissive: 0xff4526,
      emissiveIntensity: 4.0,
      roughness: 0.2,
    });

    // Glowing molten magma channels running outside guardrails in OP-04 (balanced below bloom glare)
    this.lavaMat = new THREE.MeshStandardMaterial({
      color: 0xa82e0c,
      emissive: 0xd93c00,
      emissiveIntensity: 0.9,
      roughness: 0.35,
      metalness: 0.05,
    });

    // Jagged obsidian dragon's-teeth roadside formations in OP-04
    this.obsidianMat = new THREE.MeshStandardMaterial({
      color: 0x3b3538,
      emissive: 0x290e04,
      emissiveIntensity: 0.35,
      roughness: 0.42,
      metalness: 0.55,
      flatShading: true,
    });

    this.gantryBeaconMat = new THREE.MeshStandardMaterial({
      color: 0xffb84d,
      emissive: 0xff7b1a,
      emissiveIntensity: 3.6,
      roughness: 0.2,
    });

    this.scrubMat = new THREE.MeshStandardMaterial({
      color: 0x5d643d,
      roughness: 0.95,
      metalness: 0.0,
      flatShading: true,
    });

    this.dashMat = new THREE.MeshStandardMaterial({
      color: 0xf0be3a,
      emissive: 0x523908,
      emissiveIntensity: 0.45,
      roughness: 0.6,
      metalness: 0.06,
    });

    this.boulderGeo = createCraggyMesaRockGeometry();
    this.spireGeo = createMesaPinnacleGeometry();
    this.barrierGeo = new THREE.BoxGeometry(0.62, 1.0, 5.2);
    this.postGeo = new THREE.BoxGeometry(0.18, 1.15, 0.18);
    this.markerGeo = new THREE.BoxGeometry(0.28, 0.12, 0.45);
    this.milepostGeo = new THREE.BoxGeometry(0.16, 1.45, 0.12);
    this.flareGeo = new THREE.CylinderGeometry(0.16, 0.22, 0.85, 6);
    this.lavaGeo = new THREE.BoxGeometry(2.1, 0.14, 15.5);
    this.toothGeo = new THREE.ConeGeometry(0.85, 2.7, 5);
    this.toothGeo.translate(0, 1.35, 0);
    this.scrubGeo = new THREE.IcosahedronGeometry(0.85, 0);
    this.dashGeo = new THREE.BoxGeometry(0.3, 0.05, 5.6);

    for (let i = 0; i < CHUNK_COUNT; i++) {
      const chunk = this.createChunk();
      this.chunks.push(chunk);
      this.cachedTerrainMeshes.push(chunk.roadMesh, chunk.leftWallMesh, chunk.rightWallMesh);
      this.scene.add(chunk.group);
    }

    // Single pooled non-shadow-casting PointLight repositioned to the closest active gantry (60+ FPS)
    const gl = new THREE.PointLight(0xffd296, 0, 56, 1.45);
    gl.castShadow = false;
    gl.visible = true;
    this.gantryLight = gl;
    this.scene.add(gl);

    // Subtle golden-hour atmospheric dust motes drifting across the canyon
    const dustPositions = new Float32Array(DUST_MOTE_COUNT * 3);
    this.dustOffsets = new Float32Array(DUST_MOTE_COUNT * 3);
    for (let i = 0; i < DUST_MOTE_COUNT; i++) {
      this.dustOffsets[i * 3] = (Math.random() - 0.5) * 180;
      this.dustOffsets[i * 3 + 1] = 2 + Math.random() * 58;
      this.dustOffsets[i * 3 + 2] = (Math.random() - 0.5) * 240;
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
    this.dustMat = new THREE.PointsMaterial({
      map: getDustMoteTexture(),
      color: 0xffd296,
      size: 1.45,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.dustPoints = new THREE.Points(dustGeo, this.dustMat);
    this.dustPoints.frustumCulled = false;
    this.scene.add(this.dustPoints);

    this.tunnelGroup = this.highway.createExtractionTunnel();
    this.scene.add(this.tunnelGroup);

    this.rebuildAround(0);
    this.updateDustMotes(0);
  }

  private createOverheadGantry(): { group: THREE.Group; floodlights: THREE.Group } {
    const g = new THREE.Group();
    const span = this.highway.getRoadWidth() + 5.6;
    const height = 10.2;

    const legGeo = new THREE.BoxGeometry(0.85, height, 0.85);
    const leftLeg = new THREE.Mesh(legGeo, this.steelMat);
    leftLeg.position.set(-span * 0.5, height * 0.5, 0);
    leftLeg.castShadow = true;
    g.add(leftLeg);

    const rightLeg = new THREE.Mesh(legGeo, this.steelMat);
    rightLeg.position.set(span * 0.5, height * 0.5, 0);
    rightLeg.castShadow = true;
    g.add(rightLeg);

    const chordGeo = new THREE.BoxGeometry(span + 1.8, 0.45, 0.65);
    const topChord = new THREE.Mesh(chordGeo, this.steelMat);
    topChord.position.set(0, height + 0.5, 0);
    topChord.castShadow = true;
    g.add(topChord);

    const botChord = new THREE.Mesh(chordGeo, this.steelMat);
    botChord.position.set(0, height - 1.1, 0);
    botChord.castShadow = true;
    g.add(botChord);

    const signMat = new THREE.MeshStandardMaterial({
      color: 0x264236,
      roughness: 0.65,
      metalness: 0.25,
    });
    const sign = new THREE.Mesh(new THREE.BoxGeometry(5.6, 1.5, 0.18), signMat);
    sign.position.set(0, height - 0.3, -0.38);
    g.add(sign);

    const strutGeo = new THREE.BoxGeometry(0.18, 2.0, 0.18);
    for (let x = -span * 0.42; x <= span * 0.42; x += 2.6) {
      const strut = new THREE.Mesh(strutGeo, this.steelMat);
      strut.position.set(x, height - 0.3, 0);
      strut.rotation.z = x > 0 ? 0.48 : -0.48;
      g.add(strut);
    }

    const beaconGeo = new THREE.CylinderGeometry(0.28, 0.32, 0.5, 8);
    for (const bx of [-span * 0.42, 0, span * 0.42]) {
      const b = new THREE.Mesh(beaconGeo, this.gantryBeaconMat);
      b.position.set(bx, height + 0.95, 0);
      g.add(b);
    }

    // Night-Ops Highway Floodlight Lamps + Soft Downward Volumetric Cones + Asphalt Light Pool
    const floodlights = new THREE.Group();
    floodlights.visible = false;

    const beamTex = getHeadlightBeamTexture();
    const poolTex = getHeadlightPoolTexture();
    const lampGeo = new THREE.BoxGeometry(1.1, 0.22, 0.45);
    const coneH = height - 1.2;
    const coneW = 6.2;
    const conePlaneGeoA = new THREE.PlaneGeometry(coneW, coneH);
    conePlaneGeoA.translate(0, -coneH * 0.5, 0);
    const conePlaneGeoB = new THREE.PlaneGeometry(coneW, coneH);
    conePlaneGeoB.rotateY(Math.PI * 0.5);
    conePlaneGeoB.translate(0, -coneH * 0.5, 0);

    const sodiumLampMat = new THREE.MeshStandardMaterial({
      color: 0xfff3d4,
      emissive: 0xffc66e,
      emissiveIntensity: 4.2,
      roughness: 0.15,
    });
    const ledLampMat = new THREE.MeshStandardMaterial({
      color: 0xe6f6ff,
      emissive: 0x7dd3fc,
      emissiveIntensity: 4.0,
      roughness: 0.15,
    });
    const sodiumBeamMat = new THREE.MeshBasicMaterial({
      map: beamTex,
      color: 0xffd28a,
      transparent: true,
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const ledBeamMat = new THREE.MeshBasicMaterial({
      map: beamTex,
      color: 0x99d9ff,
      transparent: true,
      opacity: 0.20,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const lampXs = [-4.6, 0, 4.6];
    for (let i = 0; i < lampXs.length; i++) {
      const lx = lampXs[i];
      const isCenterLed = i === 1;
      const lamp = new THREE.Mesh(lampGeo, isCenterLed ? ledLampMat : sodiumLampMat);
      lamp.position.set(lx, height - 1.42, 0);
      floodlights.add(lamp);

      const coneGroup = new THREE.Group();
      coneGroup.position.set(lx, height - 1.5, 0);
      const bMat = isCenterLed ? ledBeamMat : sodiumBeamMat;
      coneGroup.add(new THREE.Mesh(conePlaneGeoA, bMat));
      coneGroup.add(new THREE.Mesh(conePlaneGeoB, bMat));
      floodlights.add(coneGroup);
    }

    // Glowing illuminated pool on the night asphalt underneath the gantry
    const poolMat = new THREE.MeshBasicMaterial({
      map: poolTex,
      color: 0xffd9a0,
      transparent: true,
      opacity: 0.44,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const roadPool = new THREE.Mesh(new THREE.PlaneGeometry(16.5, 22), poolMat);
    roadPool.rotation.x = -Math.PI * 0.5;
    roadPool.position.set(0, 0.07, 0);
    floodlights.add(roadPool);

    g.add(floodlights);
    return { group: g, floodlights };
  }

  /**
   * Tall canyon-rim steel utility/comm mast for silhouette scale along the dusk skyline.
   */
  private createRimCommTower(): THREE.Group {
    const t = new THREE.Group();
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.48, 22, 6), this.steelMat);
    mast.position.y = 11;
    mast.castShadow = true;
    t.add(mast);

    const cross1 = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.32, 0.32), this.steelMat);
    cross1.position.y = 19.2;
    t.add(cross1);

    const cross2 = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.26, 0.26), this.steelMat);
    cross2.position.y = 15.8;
    t.add(cross2);

    const redBeacon = new THREE.Mesh(
      new THREE.SphereGeometry(0.42, 8, 6),
      new THREE.MeshStandardMaterial({
        color: 0xff5a4f,
        emissive: 0xff2d20,
        emissiveIntensity: 3.4,
      })
    );
    redBeacon.position.y = 22.3;
    t.add(redBeacon);
    return t;
  }

  private createChunk(): CanyonChunk {
    const group = new THREE.Group();
    group.matrixAutoUpdate = false;
    group.updateMatrix();

    const freezeStatic = (obj: THREE.Object3D): void => {
      obj.matrixAutoUpdate = false;
      obj.updateMatrix();
    };

    const roadGeo = this.allocateRibbonGeometry(4);
    const roadMesh = new THREE.Mesh(roadGeo, this.roadMat);
    roadMesh.receiveShadow = true;
    roadMesh.frustumCulled = false;
    freezeStatic(roadMesh);
    group.add(roadMesh);

    const leftWallGeo = this.allocateRibbonGeometry(LEFT_PROFILE.length);
    const leftWallMesh = new THREE.Mesh(leftWallGeo, this.cliffMat);
    leftWallMesh.castShadow = true;
    leftWallMesh.receiveShadow = true;
    leftWallMesh.frustumCulled = false;
    freezeStatic(leftWallMesh);
    group.add(leftWallMesh);

    const rightWallGeo = this.allocateRibbonGeometry(RIGHT_PROFILE.length);
    const rightWallMesh = new THREE.Mesh(rightWallGeo, this.cliffMat);
    rightWallMesh.castShadow = true;
    rightWallMesh.receiveShadow = true;
    rightWallMesh.frustumCulled = false;
    freezeStatic(rightWallMesh);
    group.add(rightWallMesh);

    const boulders = new THREE.InstancedMesh(this.boulderGeo, this.boulderMat, BOULDERS_PER_CHUNK);
    boulders.castShadow = false;
    boulders.receiveShadow = true;
    boulders.frustumCulled = false;
    freezeStatic(boulders);
    group.add(boulders);

    const spires = new THREE.InstancedMesh(this.spireGeo, this.spireMat, SPIRES_PER_CHUNK);
    spires.castShadow = false;
    spires.receiveShadow = true;
    spires.frustumCulled = false;
    freezeStatic(spires);
    group.add(spires);

    const barriers = new THREE.InstancedMesh(this.barrierGeo, this.barrierMat, BARRIERS_PER_CHUNK);
    barriers.castShadow = false;
    barriers.receiveShadow = true;
    barriers.frustumCulled = false;
    freezeStatic(barriers);
    group.add(barriers);

    const guardPosts = new THREE.InstancedMesh(this.postGeo, this.steelMat, GUARDRAIL_POSTS_PER_CHUNK);
    guardPosts.castShadow = false;
    guardPosts.frustumCulled = false;
    freezeStatic(guardPosts);
    group.add(guardPosts);

    const solarMarkers = new THREE.InstancedMesh(this.markerGeo, this.markerMat, MARKERS_PER_CHUNK);
    solarMarkers.frustumCulled = false;
    freezeStatic(solarMarkers);
    group.add(solarMarkers);

    const mileposts = new THREE.InstancedMesh(this.milepostGeo, this.milepostMat, MILEPOSTS_PER_CHUNK);
    mileposts.castShadow = false;
    mileposts.frustumCulled = false;
    freezeStatic(mileposts);
    group.add(mileposts);

    const flares = new THREE.InstancedMesh(this.flareGeo, this.flareMat, FLARES_PER_CHUNK);
    flares.frustumCulled = false;
    flares.visible = false;
    freezeStatic(flares);
    group.add(flares);

    const lavaStrips = new THREE.InstancedMesh(this.lavaGeo, this.lavaMat, LAVA_STRIPS_PER_CHUNK);
    lavaStrips.frustumCulled = false;
    lavaStrips.visible = false;
    freezeStatic(lavaStrips);
    group.add(lavaStrips);

    const dragonsTeeth = new THREE.InstancedMesh(
      this.toothGeo,
      this.obsidianMat,
      DRAGONS_TEETH_PER_CHUNK
    );
    dragonsTeeth.castShadow = false;
    dragonsTeeth.receiveShadow = true;
    dragonsTeeth.frustumCulled = false;
    dragonsTeeth.visible = false;
    freezeStatic(dragonsTeeth);
    group.add(dragonsTeeth);

    const scrub = new THREE.InstancedMesh(this.scrubGeo, this.scrubMat, SCRUB_PER_CHUNK);
    scrub.castShadow = false;
    scrub.receiveShadow = true;
    scrub.frustumCulled = false;
    freezeStatic(scrub);
    group.add(scrub);

    const dashes = new THREE.InstancedMesh(this.dashGeo, this.dashMat, DASHES_PER_CHUNK);
    dashes.receiveShadow = true;
    dashes.frustumCulled = false;
    freezeStatic(dashes);
    group.add(dashes);

    const { group: gantry, floodlights: gantryFloodlights } = this.createOverheadGantry();
    gantry.visible = false;
    freezeStatic(gantry);
    group.add(gantry);

    const rimTower = this.createRimCommTower();
    freezeStatic(rimTower);
    group.add(rimTower);

    return {
      chunkIndex: Number.MIN_SAFE_INTEGER,
      group,
      roadMesh,
      leftWallMesh,
      rightWallMesh,
      boulders,
      spires,
      barriers,
      guardPosts,
      solarMarkers,
      mileposts,
      flares,
      lavaStrips,
      dragonsTeeth,
      scrub,
      dashes,
      gantry,
      gantryFloodlights,
      rimTower,
    };
  }

  private allocateRibbonGeometry(crossCount: number): THREE.BufferGeometry {
    const rows = LENGTH_SEGMENTS + 1;
    const vertCount = rows * crossCount;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const indices: number[] = [];

    for (let r = 0; r < LENGTH_SEGMENTS; r++) {
      for (let c = 0; c < crossCount - 1; c++) {
        const a = r * crossCount + c;
        const b = a + 1;
        const d = (r + 1) * crossCount + c;
        const e = d + 1;
        indices.push(a, b, d, b, e, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  /**
   * Switches canyon PBR textures, rock/scrub/cliff palettes, and atmospheric particle style
   * (dust motes, falling snow flurries, night mist, or rising volcanic embers) and rebuilds chunks.
   */
  public setScenario(scenario: ScenarioId): void {
    this.currentScenario = scenario;

    const roadTex = getRoadTextureSet(scenario);
    this.roadMat.map = roadTex.map;
    this.roadMat.bumpMap = roadTex.bumpMap;
    this.roadMat.roughnessMap = roadTex.roughnessMap;
    this.roadMat.needsUpdate = true;

    const cliffTex = getCliffTextureSet(scenario);
    this.cliffMat.map = cliffTex.map;
    this.cliffMat.bumpMap = cliffTex.bumpMap;
    this.cliffMat.roughnessMap = cliffTex.roughnessMap;

    this.boulderMat.bumpMap = cliffTex.bumpMap;
    this.spireMat.bumpMap = cliffTex.bumpMap;

    if (scenario === 'arctic_ridge') {
      this.cliffMat.emissive.setHex(0x000000);
      this.cliffMat.emissiveIntensity = 0;
      this.boulderMat.color.setHex(0xcbe2f5);
      this.spireMat.color.setHex(0xd4e8f7);
      this.scrubMat.color.setHex(0x3a594c);
      this.barrierMat.color.setHex(0xb8c4cf);
      this.dashMat.emissive.setHex(0x523908);
      this.dashMat.emissiveIntensity = 0.45;
      this.markerMat.color.setHex(0xffd27a);
      this.markerMat.emissive.setHex(0xff9e2c);
      this.markerMat.emissiveIntensity = 3.1;
      this.milepostMat.emissiveIntensity = 1.3;
      this.dustMat.color.setHex(0xf2faff);
      this.dustMat.size = 1.8;
      this.dustMat.opacity = 0.72;
    } else if (scenario === 'night_corridor') {
      this.cliffMat.emissive.setHex(0x0c1729);
      this.cliffMat.emissiveIntensity = 0.25;
      this.boulderMat.color.setHex(0x889ec2);
      this.spireMat.color.setHex(0x7c92b8);
      this.scrubMat.color.setHex(0x2f4154);
      this.barrierMat.color.setHex(0x8d9db3);
      this.dashMat.emissive.setHex(0xd49c1e);
      this.dashMat.emissiveIntensity = 1.15;
      this.markerMat.color.setHex(0xffffff);
      this.markerMat.emissive.setHex(0x7dd3fc);
      this.markerMat.emissiveIntensity = 4.2;
      this.milepostMat.emissiveIntensity = 2.6;
      this.dustMat.color.setHex(0xa8ccff);
      this.dustMat.size = 1.5;
      this.dustMat.opacity = 0.34;
    } else if (scenario === 'volcanic_caldera') {
      this.cliffMat.emissive.setHex(0x662008);
      this.cliffMat.emissiveIntensity = 0.42;
      this.boulderMat.color.setHex(0x7c6a64);
      this.spireMat.color.setHex(0x6e5c56);
      this.scrubMat.color.setHex(0x47332c);
      this.barrierMat.color.setHex(0x8c817b);
      this.dashMat.emissive.setHex(0xffa826);
      this.dashMat.emissiveIntensity = 1.25;
      this.markerMat.color.setHex(0xffd27a);
      this.markerMat.emissive.setHex(0xff8c1a);
      this.markerMat.emissiveIntensity = 3.8;
      this.milepostMat.emissiveIntensity = 2.2;
      this.dustMat.color.setHex(0xff8c33);
      this.dustMat.size = 1.95;
      this.dustMat.opacity = 0.85;
    } else {
      // canyon_dusk / arctic_ridge default road markers
      this.cliffMat.emissive.setHex(0x000000);
      this.cliffMat.emissiveIntensity = 0;
      this.boulderMat.color.setHex(0xffffff);
      this.spireMat.color.setHex(0xffffff);
      this.scrubMat.color.setHex(0x5d643d);
      this.barrierMat.color.setHex(0xa29d95);
      this.dashMat.emissive.setHex(0x523908);
      this.dashMat.emissiveIntensity = 0.45;
      this.markerMat.color.setHex(0xffd27a);
      this.markerMat.emissive.setHex(0xff9e2c);
      this.markerMat.emissiveIntensity = 3.1;
      this.milepostMat.emissiveIntensity = 1.3;
      this.dustMat.color.setHex(0xffd296);
      this.dustMat.size = 1.45;
      this.dustMat.opacity = 0.42;
    }

    this.cliffMat.needsUpdate = true;
    this.boulderMat.needsUpdate = true;
    this.spireMat.needsUpdate = true;
    this.dustMat.needsUpdate = true;

    this.rebuildAround(this.lastConvoyDist);
    this.updateDustMotes(this.lastConvoyDist);
    this.updatePooledGantryLights(this.lastConvoyDist);
  }

  private rebuildAround(convoyDist: number): void {
    const baseChunk = Math.floor(convoyDist / CHUNK_LENGTH) - 1;
    for (let i = 0; i < CHUNK_COUNT; i++) {
      this.populateChunk(this.chunks[i], baseChunk + i);
    }
  }

  private updateDustMotes(convoyDist: number): void {
    this.highway.getPointAt(convoyDist + 30, this._p);
    const posAttr = this.dustPoints.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const t = this.elapsedTime;
    const isSnow = this.currentScenario === 'arctic_ridge';
    const isEmber = this.currentScenario === 'volcanic_caldera';

    for (let i = 0; i < DUST_MOTE_COUNT; i++) {
      const ox = this.dustOffsets[i * 3];
      const oy = this.dustOffsets[i * 3 + 1];
      const oz = this.dustOffsets[i * 3 + 2];

      let yVal = oy + Math.cos(t * 0.35 + i * 0.7) * 1.6;
      if (isSnow) {
        // Gentle downward snow flurry wrap across 0..60m
        yVal = ((oy - t * 6.5) % 60 + 60) % 60;
      } else if (isEmber) {
        // Glowing volcanic embers rising across 0..60m
        yVal = ((oy + t * 5.2) % 60 + 60) % 60;
      }

      arr[i * 3] = this._p.x + ox + Math.sin(t * (isSnow ? 0.9 : 0.45) + i) * 3.8;
      arr[i * 3 + 1] = this._p.y + yVal;
      arr[i * 3 + 2] = this._p.z + oz + Math.sin(t * 0.25 + i * 1.3) * 2.5;
    }
    posAttr.needsUpdate = true;
  }

  private updatePooledGantryLights(convoyDist: number): void {
    const active =
      this.currentScenario === 'night_corridor' || this.currentScenario === 'volcanic_caldera';
    if (!active) {
      this.gantryLight.intensity = 0;
      return;
    }

    const colorHex = this.currentScenario === 'volcanic_caldera' ? 0xffae5c : 0xd8ecff;
    const baseIntensity = this.currentScenario === 'volcanic_caldera' ? 54 : 50;

    // Zero-allocation scan for the single closest visible illuminated gantry
    this.highway.getPointAt(convoyDist, this._p);
    let bestDistSq = Infinity;
    let bestChunk: CanyonChunk | null = null;
    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i];
      if (!chunk.gantry.visible || !chunk.gantryFloodlights.visible) continue;
      const dSq = chunk.gantry.position.distanceToSquared(this._p);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestChunk = chunk;
      }
    }

    if (bestChunk) {
      this.gantryLight.color.setHex(colorHex);
      this.gantryLight.intensity = baseIntensity;
      this.gantryLight.position.set(
        bestChunk.gantry.position.x,
        bestChunk.gantry.position.y + 8.2,
        bestChunk.gantry.position.z
      );
    } else {
      this.gantryLight.intensity = 0;
    }
  }

  public update(convoyDist: number, dt = 0.016): void {
    this.lastConvoyDist = convoyDist;
    this.elapsedTime += dt;
    this.frameCounter++;
    this.highway.updateBeacons(this.elapsedTime);
    this.gantryBeaconMat.emissiveIntensity = 2.4 + 1.4 * Math.sin(this.elapsedTime * 3.8);
    if (this.currentScenario === 'volcanic_caldera') {
      this.lavaMat.emissiveIntensity = 0.9 + 0.15 * Math.sin(this.elapsedTime * 2.6);
    }
    if ((this.frameCounter & 1) === 0) {
      this.updateDustMotes(convoyDist);
    }
    this.updatePooledGantryLights(convoyDist);

    const desiredFirst = Math.floor(convoyDist / CHUNK_LENGTH) - 1;
    const desiredLast = desiredFirst + CHUNK_COUNT - 1;

    // Zero-allocation chunk recycle check using scratch array & bitmask
    this.staleChunksScratch.length = 0;
    let presentMask = 0;
    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i];
      if (chunk.chunkIndex >= desiredFirst && chunk.chunkIndex <= desiredLast) {
        presentMask |= 1 << (chunk.chunkIndex - desiredFirst);
      } else {
        this.staleChunksScratch.push(chunk);
      }
    }

    if (this.staleChunksScratch.length === 0) return;

    let staleCursor = 0;
    for (let offset = 0; offset < CHUNK_COUNT; offset++) {
      if ((presentMask & (1 << offset)) === 0 && staleCursor < this.staleChunksScratch.length) {
        this.populateChunk(this.staleChunksScratch[staleCursor++], desiredFirst + offset);
      }
    }
  }

  private populateChunk(chunk: CanyonChunk, chunkIndex: number): void {
    chunk.chunkIndex = chunkIndex;
    const startDist = chunkIndex * CHUNK_LENGTH;
    const halfRoad = this.highway.getRoadWidth() * 0.5;

    this.buildRoadRibbon(chunk.roadMesh.geometry, startDist, halfRoad);
    this.buildCliffWall(chunk.leftWallMesh.geometry, startDist, halfRoad, -1, LEFT_PROFILE);
    this.buildCliffWall(chunk.rightWallMesh.geometry, startDist, halfRoad, 1, RIGHT_PROFILE);
    this.populateProps(chunk, startDist, halfRoad, chunkIndex);
  }

  private buildRoadRibbon(geo: THREE.BufferGeometry, startDist: number, halfRoad: number): void {
    const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = geo.getAttribute('color') as THREE.BufferAttribute;
    const uvAttr = geo.getAttribute('uv') as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const col = colAttr.array as Float32Array;
    const uvs = uvAttr.array as Float32Array;

    const lateralFractions = [-1.0, -0.78, 0.78, 1.0];
    const uCoords = [0.0, 0.11, 0.89, 1.0];

    let vIdx = 0;
    for (let r = 0; r <= LENGTH_SEGMENTS; r++) {
      const dist = startDist + (r / LENGTH_SEGMENTS) * CHUNK_LENGTH;
      this.highway.getPointAt(dist, this._p);
      this.highway.getRightAt(dist, this._r);

      const vCoord = dist / 20.0;

      for (let c = 0; c < lateralFractions.length; c++) {
        const lat = lateralFractions[c] * halfRoad;
        const pOff = vIdx * 3;
        pos[pOff] = this._p.x + this._r.x * lat;
        pos[pOff + 1] = this._p.y + 0.02;
        pos[pOff + 2] = this._p.z + this._r.z * lat;

        const isEdge = c === 0 || c === lateralFractions.length - 1;
        const wear = Math.sin(dist * 0.17) * 0.03;
        if (isEdge) {
          this._color.setRGB(0.95 + wear, 0.88 + wear, 0.82 + wear);
        } else {
          this._color.setRGB(0.88 + wear, 0.90 + wear, 0.94 + wear);
        }
        col[pOff] = this._color.r;
        col[pOff + 1] = this._color.g;
        col[pOff + 2] = this._color.b;

        const uvOff = vIdx * 2;
        uvs[uvOff] = uCoords[c];
        uvs[uvOff + 1] = vCoord;

        vIdx++;
      }
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
  }

  private buildCliffWall(
    geo: THREE.BufferGeometry,
    startDist: number,
    halfRoad: number,
    side: -1 | 1,
    profile: [number, number][]
  ): void {
    const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = geo.getAttribute('color') as THREE.BufferAttribute;
    const uvAttr = geo.getAttribute('uv') as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const col = colAttr.array as Float32Array;
    const uvs = uvAttr.array as Float32Array;

    const crossCount = profile.length;
    let vIdx = 0;

    for (let r = 0; r <= LENGTH_SEGMENTS; r++) {
      const dist = startDist + (r / LENGTH_SEGMENTS) * CHUNK_LENGTH;
      this.highway.getPointAt(dist, this._p);
      this.highway.getRightAt(dist, this._r);

      for (let c = 0; c < crossCount; c++) {
        const pIndex = side === 1 ? c : crossCount - 1 - c;
        const [outDist, baseHeight] = profile[pIndex];

        let noiseLat = 0;
        let noiseY = 0;
        if (pIndex >= 2) {
          const n1 = Math.sin(dist * 0.043 + pIndex * 1.9 + side * 2.1);
          const n2 = Math.cos(dist * 0.11 + pIndex * 3.1);
          const isTerrace =
            (side === -1 && (pIndex === 4 || pIndex === 5)) ||
            (side === 1 && (pIndex === 3 || pIndex === 4));
          const cragScale = isTerrace ? 0.3 : 1.0;
          noiseLat = (n1 * 2.1 + n2 * 1.0) * cragScale;
          noiseY = (n1 * 2.2 + n2 * 1.2) * cragScale * (pIndex >= 6 ? 1.65 : 0.65);
        }

        const lateral = side * (halfRoad + outDist + noiseLat);
        const height = baseHeight + noiseY;

        const pOff = vIdx * 3;
        pos[pOff] = this._p.x + this._r.x * lateral;
        pos[pOff + 1] = this._p.y + height;
        pos[pOff + 2] = this._p.z + this._r.z * lateral;

        const uvOff = vIdx * 2;
        uvs[uvOff] = dist / 34.0;
        uvs[uvOff + 1] = (height + outDist * 0.25) / 18.0;

        const strata = Math.sin(height * 0.38 + dist * 0.012) * 0.5 + 0.5;
        if (this.currentScenario === 'arctic_ridge') {
          if (pIndex <= 1) {
            this._color.setRGB(0.84, 0.90, 0.96);
          } else if (strata > 0.55) {
            this._color.setRGB(0.96, 0.98, 1.0);
          } else {
            this._color.setRGB(0.72, 0.84, 0.94);
          }
        } else if (this.currentScenario === 'night_corridor') {
          if (pIndex <= 1) {
            this._color.setRGB(0.76, 0.86, 1.0);
          } else if (strata > 0.52) {
            this._color.setRGB(0.95, 1.0, 1.0);
          } else {
            this._color.setRGB(0.68, 0.78, 0.94);
          }
        } else if (this.currentScenario === 'volcanic_caldera') {
          if (pIndex <= 1) {
            // Glowing magma-amber rim along canyon floor ditches
            this._color.setRGB(1.0, 0.68, 0.38);
          } else if (strata > 0.58) {
            this._color.setRGB(0.92, 0.78, 0.72);
          } else {
            this._color.setRGB(0.72, 0.62, 0.58);
          }
        } else {
          if (pIndex <= 1) {
            this._color.setRGB(0.86, 0.72, 0.58);
          } else if (strata > 0.62) {
            this._color.setRGB(1.0, 0.88, 0.76);
          } else if (strata > 0.28) {
            this._color.setRGB(0.92, 0.76, 0.64);
          } else {
            this._color.setRGB(0.74, 0.58, 0.50);
          }
        }

        const ao = Math.min(1.0, 0.78 + Math.max(0, height) * 0.014);
        col[pOff] = this._color.r * ao;
        col[pOff + 1] = this._color.g * ao;
        col[pOff + 2] = this._color.b * ao;

        vIdx++;
      }
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
  }

  private populateProps(
    chunk: CanyonChunk,
    startDist: number,
    halfRoad: number,
    chunkIndex: number
  ): void {
    // 1. Dashed yellow center lane markings
    for (let i = 0; i < DASHES_PER_CHUNK; i++) {
      const dist = startDist + ((i + 0.5) / DASHES_PER_CHUNK) * CHUNK_LENGTH;
      this.highway.getPointAt(dist, this._p);
      this.highway.getTangentAt(dist, this._t);

      this._dummy.position.set(this._p.x, this._p.y + 0.04, this._p.z);
      this._dummy.lookAt(
        this._p.x + this._t.x,
        this._p.y + 0.04 + this._t.y,
        this._p.z + this._t.z
      );
      this._dummy.scale.set(1, 1, 1);
      this._dummy.updateMatrix();
      chunk.dashes.setMatrixAt(i, this._dummy.matrix);
    }
    chunk.dashes.instanceMatrix.needsUpdate = true;

    // 2. Concrete highway barriers
    const perSide = BARRIERS_PER_CHUNK / 2;
    let bIdx = 0;
    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const side = sideIdx === 0 ? -1 : 1;
      for (let i = 0; i < perSide; i++) {
        const dist = startDist + ((i + 0.5) / perSide) * CHUNK_LENGTH;
        const skip = hash2D(chunkIndex * 31 + sideIdx * 13, i) < 0.18;
        if (skip) {
          this._dummy.scale.set(0, 0, 0);
          this._dummy.updateMatrix();
          chunk.barriers.setMatrixAt(bIdx++, this._dummy.matrix);
          continue;
        }

        this.highway.getPointAt(dist, this._p);
        this.highway.getTangentAt(dist, this._t);
        this.highway.getRightAt(dist, this._r);

        const lat = side * (halfRoad + 0.95);
        this._dummy.position.set(
          this._p.x + this._r.x * lat,
          this._p.y + 0.45,
          this._p.z + this._r.z * lat
        );
        this._dummy.lookAt(
          this._dummy.position.x + this._t.x,
          this._dummy.position.y + this._t.y,
          this._dummy.position.z + this._t.z
        );
        this._dummy.scale.set(1, 1, 1);
        this._dummy.updateMatrix();
        chunk.barriers.setMatrixAt(bIdx++, this._dummy.matrix);
      }
    }
    chunk.barriers.instanceMatrix.needsUpdate = true;

    // Steel guardrail posts
    const postsPerSide = GUARDRAIL_POSTS_PER_CHUNK / 2;
    let pIdx = 0;
    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const side = sideIdx === 0 ? -1 : 1;
      for (let i = 0; i < postsPerSide; i++) {
        const dist = startDist + ((i + 0.5) / postsPerSide) * CHUNK_LENGTH;
        this.highway.getPointAt(dist, this._p);
        this.highway.getTangentAt(dist, this._t);
        this.highway.getRightAt(dist, this._r);

        const lat = side * (halfRoad + 1.55);
        this._dummy.position.set(
          this._p.x + this._r.x * lat,
          this._p.y + 0.45,
          this._p.z + this._r.z * lat
        );
        this._dummy.lookAt(
          this._dummy.position.x + this._t.x,
          this._dummy.position.y + this._t.y,
          this._dummy.position.z + this._t.z
        );
        this._dummy.scale.set(1, 1, 1);
        this._dummy.updateMatrix();
        chunk.guardPosts.setMatrixAt(pIdx++, this._dummy.matrix);
      }
    }
    chunk.guardPosts.instanceMatrix.needsUpdate = true;

    // 3. Emissive solar highway marker studs
    const markersPerSide = MARKERS_PER_CHUNK / 2;
    let mIdx = 0;
    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const side = sideIdx === 0 ? -1 : 1;
      for (let i = 0; i < markersPerSide; i++) {
        const dist = startDist + ((i + 0.5) / markersPerSide) * CHUNK_LENGTH;
        this.highway.getPointAt(dist, this._p);
        this.highway.getTangentAt(dist, this._t);
        this.highway.getRightAt(dist, this._r);

        const lat = side * (halfRoad - 0.55);
        this._dummy.position.set(
          this._p.x + this._r.x * lat,
          this._p.y + 0.08,
          this._p.z + this._r.z * lat
        );
        this._dummy.lookAt(
          this._dummy.position.x + this._t.x,
          this._dummy.position.y + this._t.y,
          this._dummy.position.z + this._t.z
        );
        this._dummy.scale.set(1, 1, 1);
        this._dummy.updateMatrix();
        chunk.solarMarkers.setMatrixAt(mIdx, this._dummy.matrix);
        if (this.currentScenario === 'night_corridor') {
          this._color.setHex(i % 2 === 0 ? 0x99e6ff : 0xffbe55);
        } else {
          this._color.setHex(0xffffff);
        }
        chunk.solarMarkers.setColorAt(mIdx, this._color);
        mIdx++;
      }
    }
    chunk.solarMarkers.instanceMatrix.needsUpdate = true;
    if (chunk.solarMarkers.instanceColor) {
      chunk.solarMarkers.instanceColor.needsUpdate = true;
    }

    // 4. Roadside reflective mileposts
    const mpPerSide = MILEPOSTS_PER_CHUNK / 2;
    let mpIdx = 0;
    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const side = sideIdx === 0 ? -1 : 1;
      for (let i = 0; i < mpPerSide; i++) {
        const dist = startDist + ((i + 0.25) / mpPerSide) * CHUNK_LENGTH;
        this.highway.getPointAt(dist, this._p);
        this.highway.getTangentAt(dist, this._t);
        this.highway.getRightAt(dist, this._r);

        const lat = side * (halfRoad + 2.25);
        this._dummy.position.set(
          this._p.x + this._r.x * lat,
          this._p.y + 0.65,
          this._p.z + this._r.z * lat
        );
        this._dummy.lookAt(
          this._dummy.position.x + this._t.x,
          this._dummy.position.y + this._t.y,
          this._dummy.position.z + this._t.z
        );
        this._dummy.scale.set(1, 1, 1);
        this._dummy.updateMatrix();
        chunk.mileposts.setMatrixAt(mpIdx++, this._dummy.matrix);
      }
    }
    chunk.mileposts.instanceMatrix.needsUpdate = true;

    // 5. Overhead steel highway gantry (every chunk in OP-03 & OP-04 with floodlights!)
    const isNight = this.currentScenario === 'night_corridor';
    const isVolcanic = this.currentScenario === 'volcanic_caldera';
    const useFloodlights = isNight || isVolcanic;
    const gantryDist = startDist + CHUNK_LENGTH * 0.5;
    const showGantry =
      chunkIndex >= 0 &&
      (useFloodlights || chunkIndex % 2 === 0) &&
      gantryDist < this.highway.missionDistance - 100;
    if (showGantry) {
      this.highway.getPointAt(gantryDist, this._p);
      this.highway.getTangentAt(gantryDist, this._t);
      chunk.gantry.visible = true;
      chunk.gantryFloodlights.visible = useFloodlights;
      chunk.gantry.position.copy(this._p);
      chunk.gantry.lookAt(this._p.x + this._t.x, this._p.y + this._t.y, this._p.z + this._t.z);
      chunk.gantry.updateMatrix();
      chunk.gantry.updateMatrixWorld(true);
    } else {
      chunk.gantry.visible = false;
      chunk.gantryFloodlights.visible = false;
    }

    // Roadside security floodlight pylons / flares (OP-03 Nightfall Corridor)
    chunk.flares.visible = isNight;
    if (isNight) {
      for (let i = 0; i < FLARES_PER_CHUNK; i++) {
        const dist = startDist + ((i + 0.35) / FLARES_PER_CHUNK) * CHUNK_LENGTH;
        const side = i % 2 === 0 ? -1 : 1;
        this.highway.getPointAt(dist, this._p);
        this.highway.getRightAt(dist, this._r);
        const lat = side * (halfRoad + 1.9);
        this._dummy.position.set(
          this._p.x + this._r.x * lat,
          this._p.y + 0.4,
          this._p.z + this._r.z * lat
        );
        this._dummy.rotation.set(0, 0, side * 0.08);
        this._dummy.scale.set(1, 1, 1);
        this._dummy.updateMatrix();
        chunk.flares.setMatrixAt(i, this._dummy.matrix);
      }
      chunk.flares.instanceMatrix.needsUpdate = true;
    }

    // Glowing molten lava channels running outside the guardrails (OP-04 Ashen Caldera)
    chunk.lavaStrips.visible = isVolcanic;
    if (isVolcanic) {
      const perSideLava = LAVA_STRIPS_PER_CHUNK / 2;
      let lIdx = 0;
      for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
        const side = sideIdx === 0 ? -1 : 1;
        for (let i = 0; i < perSideLava; i++) {
          const dist = startDist + ((i + 0.5) / perSideLava) * CHUNK_LENGTH;
          this.highway.getPointAt(dist, this._p);
          this.highway.getTangentAt(dist, this._t);
          this.highway.getRightAt(dist, this._r);

          const lat = side * (halfRoad + 3.4 + Math.sin(dist * 0.08) * 0.5);
          this._dummy.position.set(
            this._p.x + this._r.x * lat,
            this._p.y - 0.14,
            this._p.z + this._r.z * lat
          );
          this._dummy.lookAt(
            this._dummy.position.x + this._t.x,
            this._dummy.position.y + this._t.y,
            this._dummy.position.z + this._t.z
          );
          this._dummy.scale.set(0.85 + hash2D(chunkIndex * 11 + sideIdx, i) * 0.7, 1, 1.05);
          this._dummy.updateMatrix();
          chunk.lavaStrips.setMatrixAt(lIdx++, this._dummy.matrix);
        }
      }
      chunk.lavaStrips.instanceMatrix.needsUpdate = true;
    }

    // Jagged obsidian dragon's-teeth roadside formations (OP-04 Ashen Caldera)
    chunk.dragonsTeeth.visible = isVolcanic;
    if (isVolcanic) {
      for (let i = 0; i < DRAGONS_TEETH_PER_CHUNK; i++) {
        const dist = startDist + ((i + 0.5) / DRAGONS_TEETH_PER_CHUNK) * CHUNK_LENGTH;
        const side = i % 2 === 0 ? -1 : 1;
        this.highway.getPointAt(dist, this._p);
        this.highway.getRightAt(dist, this._r);
        const h = hash2D(chunkIndex * 29 + i, 5.1);
        const lat = side * (halfRoad + 2.3 + h * 1.4);
        this._dummy.position.set(
          this._p.x + this._r.x * lat,
          this._p.y - 0.15,
          this._p.z + this._r.z * lat
        );
        this._dummy.rotation.set((h - 0.5) * 0.25, h * Math.PI * 2, side * -0.18);
        this._dummy.scale.set(0.9 + h * 0.7, 0.8 + h * 1.1, 0.9 + h * 0.6);
        this._dummy.updateMatrix();
        chunk.dragonsTeeth.setMatrixAt(i, this._dummy.matrix);
      }
      chunk.dragonsTeeth.instanceMatrix.needsUpdate = true;
    }

    const towerDist = startDist + CHUNK_LENGTH * 0.72;
    this.highway.getPointAt(towerDist, this._p);
    this.highway.getRightAt(towerDist, this._r);
    chunk.rimTower.position.set(
      this._p.x - this._r.x * (halfRoad + 44),
      this._p.y + 42,
      this._p.z - this._r.z * (halfRoad + 44)
    );
    chunk.rimTower.rotation.y = hash2D(chunkIndex, 7.3) * Math.PI * 2;
    chunk.rimTower.updateMatrix();
    chunk.rimTower.updateMatrixWorld(true);

    // 6. Angular craggy mesa rock slabs along shoulders & ledges (flat-topped, never spherical)
    for (let i = 0; i < BOULDERS_PER_CHUNK; i++) {
      const h1 = hash2D(chunkIndex * 19 + i, 1.7);
      const h2 = hash2D(chunkIndex * 19 + i, 3.3);
      const h3 = hash2D(chunkIndex * 19 + i, 7.1);

      const dist = startDist + h1 * CHUNK_LENGTH;
      const side = h2 > 0.42 ? -1 : 1;
      const extraOut = 2.8 + h3 * 16.5;
      const lat = side * (halfRoad + extraOut);

      this.highway.getPointAt(dist, this._p);
      this.highway.getRightAt(dist, this._r);

      const approxY = extraOut < 5.5 ? -0.1 : Math.min(side === -1 ? 14.2 : 10.2, (extraOut - 4.5) * 1.12);
      const sx = 1.4 + h2 * 2.8;
      const sy = 0.8 + h3 * 2.1;
      const sz = 1.2 + h1 * 2.4;

      this._dummy.position.set(
        this._p.x + this._r.x * lat,
        this._p.y + approxY + sy * 0.35,
        this._p.z + this._r.z * lat
      );
      // Keep rock slabs mostly upright so their flat stratified mesa tops stay horizontal
      this._dummy.rotation.set((h1 - 0.5) * 0.22, h2 * Math.PI * 2, (h3 - 0.5) * 0.22);
      this._dummy.scale.set(sx, sy, sz);
      this._dummy.updateMatrix();
      chunk.boulders.setMatrixAt(i, this._dummy.matrix);
    }
    chunk.boulders.instanceMatrix.needsUpdate = true;

    // 7. Desert scrub / sagebrush clusters
    for (let i = 0; i < SCRUB_PER_CHUNK; i++) {
      const h1 = hash2D(chunkIndex * 53 + i, 4.1);
      const h2 = hash2D(chunkIndex * 53 + i, 8.2);
      const h3 = hash2D(chunkIndex * 53 + i, 2.9);

      const dist = startDist + h1 * CHUNK_LENGTH;
      const side = h2 > 0.5 ? -1 : 1;
      const extraOut = 2.0 + h3 * 5.2;
      const lat = side * (halfRoad + extraOut);

      this.highway.getPointAt(dist, this._p);
      this.highway.getRightAt(dist, this._r);

      const s = 0.55 + h2 * 0.9;
      this._dummy.position.set(
        this._p.x + this._r.x * lat,
        this._p.y + (extraOut > 4.5 ? 0.6 : -0.1),
        this._p.z + this._r.z * lat
      );
      this._dummy.rotation.set(0, h1 * 6.28, 0);
      this._dummy.scale.set(s * 1.3, s * 0.72, s * 1.1);
      this._dummy.updateMatrix();
      chunk.scrub.setMatrixAt(i, this._dummy.matrix);
    }
    chunk.scrub.instanceMatrix.needsUpdate = true;

    // 8. Jagged stepped mesa pinnacles along the tall opposite (-1) canyon rim
    for (let i = 0; i < SPIRES_PER_CHUNK; i++) {
      const h1 = hash2D(chunkIndex * 43 + i, 2.5);
      const h2 = hash2D(chunkIndex * 43 + i, 9.4);
      const h3 = hash2D(chunkIndex * 43 + i, 5.8);

      const dist = startDist + h1 * CHUNK_LENGTH;
      this.highway.getPointAt(dist, this._p);
      this.highway.getRightAt(dist, this._r);

      const lat = -(halfRoad + 38 + h2 * 36);
      const radius = 4.2 + h3 * 6.2;
      const height = 18 + h2 * 28;

      this._dummy.position.set(
        this._p.x + this._r.x * lat,
        this._p.y + 34 + h3 * 10,
        this._p.z + this._r.z * lat
      );
      this._dummy.rotation.set(0, h1 * Math.PI * 2, (h2 - 0.5) * 0.1);
      this._dummy.scale.set(radius, height, radius * (0.75 + h3 * 0.45));
      this._dummy.updateMatrix();
      chunk.spires.setMatrixAt(i, this._dummy.matrix);
    }
    chunk.spires.instanceMatrix.needsUpdate = true;
  }

  public getTerrainMeshes(): THREE.Object3D[] {
    return this.cachedTerrainMeshes;
  }

  public dispose(): void {
    for (const chunk of this.chunks) {
      chunk.roadMesh.geometry.dispose();
      chunk.leftWallMesh.geometry.dispose();
      chunk.rightWallMesh.geometry.dispose();
      this.scene.remove(chunk.group);
    }
    this.scene.remove(this.gantryLight);
    this.scene.remove(this.dustPoints);
    this.dustPoints.geometry.dispose();
    (this.dustPoints.material as THREE.Material).dispose();
    this.scene.remove(this.tunnelGroup);
    this.boulderGeo.dispose();
    this.spireGeo.dispose();
    this.barrierGeo.dispose();
    this.postGeo.dispose();
    this.markerGeo.dispose();
    this.milepostGeo.dispose();
    this.flareGeo.dispose();
    this.lavaGeo.dispose();
    this.toothGeo.dispose();
    this.scrubGeo.dispose();
    this.dashGeo.dispose();
    this.roadMat.dispose();
    this.cliffMat.dispose();
    this.boulderMat.dispose();
    this.spireMat.dispose();
    this.barrierMat.dispose();
    this.steelMat.dispose();
    this.markerMat.dispose();
    this.milepostMat.dispose();
    this.flareMat.dispose();
    this.lavaMat.dispose();
    this.obsidianMat.dispose();
    this.gantryBeaconMat.dispose();
    this.scrubMat.dispose();
    this.dashMat.dispose();
  }
}
