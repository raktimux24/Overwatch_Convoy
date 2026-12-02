import * as THREE from 'three';
import {
  DEFAULT_SENSITIVITY,
  MISSION_DISTANCE,
  RIFLES,
  SCENARIOS,
  SCORE_CONVOY_SURVIVAL_BONUS,
  THERMAL_COOLDOWN,
  THERMAL_DURATION,
  TIME_DILATION_DURATION,
  TIME_DILATION_SCALE,
  VETERAN_SCORE_MULT,
} from './config';
import type {
  GamePhase,
  GameSettings,
  LeadPipScreenPos,
  MissionStats,
  RifleConfig,
  RifleId,
  ScenarioConfig,
  ScenarioId,
  TelemetryState,
} from './types';
import { createGameScene } from './engine/scene';
import { HighwaySpline } from './engine/highway';
import { CanyonPool } from './engine/canyon';
import { OverwatchCamera } from './engine/railCamera';
import { ConvoyManager } from './entities/convoy';
import { ParticleSystem } from './combat/particles';
import { WreckManager } from './combat/wrecks';
import { HazardManager } from './entities/hazards';
import { EnemyManager } from './entities/enemies';
import { BallisticsSystem } from './combat/ballistics';
import { HUDController } from './ui/hud';
import { ScopeOverlay } from './ui/scope';
import { MenuController } from './ui/menus';
import { SoundEngine } from './audio/soundEngine';

const COMBO_DECAY_SECONDS = 5.5;
const WHEEL_DEBOUNCE_MS = 130;
const HIDDEN_LEAD_PIP: LeadPipScreenPos = {
  visible: false,
  x: 0,
  y: 0,
  distance: 0,
};

function bootstrap(): void {
  const gameContainer = document.getElementById('game-container');
  const hudRoot = document.getElementById('hud-root');
  if (!gameContainer || !hudRoot) {
    throw new Error('Missing #game-container or #hud-root in index.html');
  }

  // -------------------------------------------------------------------------
  // 1. Core 3D Scene, Highway, Terrain Pool, Overwatch Camera, Convoy
  // -------------------------------------------------------------------------
  const gameScene = createGameScene(gameContainer);
  const highway = new HighwaySpline(MISSION_DISTANCE);
  const canyon = new CanyonPool(gameScene.scene, highway);
  const overwatchCam = new OverwatchCamera(
    highway,
    window.innerWidth / Math.max(1, window.innerHeight)
  );
  const convoy = new ConvoyManager(gameScene.scene, highway);

  // -------------------------------------------------------------------------
  // 2. Combat, Effects, Audio & UI Systems
  // -------------------------------------------------------------------------
  const particles = new ParticleSystem(gameScene.scene);
  const wrecks = new WreckManager(gameScene.scene, particles);
  const sound = new SoundEngine();
  const hud = new HUDController(hudRoot);
  const scope = new ScopeOverlay(hudRoot);

  // -------------------------------------------------------------------------
  // 3. Mutable Gameplay State
  // -------------------------------------------------------------------------
  let settings: GameSettings = {
    sensitivity: DEFAULT_SENSITIVITY,
    difficulty: 'standard',
    scopeMode: 'toggle',
    masterVolume: 0.85,
    muted: false,
    scenario: 'canyon_dusk',
    rifle: 'm24_tactical',
  };

  function getActiveScenario(): ScenarioConfig {
    return SCENARIOS[settings.scenario];
  }

  function getActiveRifle(): RifleConfig {
    return RIFLES[settings.rifle];
  }

  let phase: GamePhase = 'menu';
  let score = 0;
  let combo = 0;
  let comboTimer = 0;

  let ammo = getActiveRifle().magSize;
  let reloading = false;
  let reloadTimer = 0;
  let boltCycling = false;
  let boltCycleTimer = 0;

  let scoped = false;
  let preferredZoom: 4 | 8 = 4;
  let holdingBreathKey = false;
  let lastWheelTime = 0;

  // Unlocked-cursor fallback aiming state
  let lastMouseX: number | null = null;
  let lastMouseY: number | null = null;

  let thermalActive = false;
  let thermalRemaining = 0;
  let thermalCooldown = 0;

  let timeDilationTimer = 0;

  // Mission stats tracking
  let shotsFired = 0;
  let shotsHit = 0;
  let weakPointKills = 0;
  let vehiclesDestroyed = 0;
  let spottersEliminated = 0;

  // Performance / FPS smoothing & adaptive guard
  let fpsSmoothed = 60;
  let lowFpsDuration = 0;
  let pixelRatioSteppedDown = false;
  let elapsedSeconds = 0;
  let rangefinderFrameCounter = 0;
  let cachedRangeMeters: number | null = null;

  const tempAimRay = new THREE.Ray();
  const rangeTargets: THREE.Object3D[] = [];

  function getScoreMultiplier(): number {
    const diffMult = settings.difficulty === 'veteran' ? VETERAN_SCORE_MULT : 1.0;
    return diffMult * getActiveScenario().scoreMultiplier;
  }

  function addScore(basePoints: number, bumpCombo = true): number {
    if (bumpCombo) {
      combo = Math.min(10, combo + 1);
      comboTimer = COMBO_DECAY_SECONDS;
    }
    const comboMult = combo > 1 ? 1 + (combo - 1) * 0.15 : 1.0;
    const awarded = Math.round(basePoints * comboMult * getScoreMultiplier());
    score += awarded;
    return awarded;
  }

  // -------------------------------------------------------------------------
  // 4. Hazards, Enemies & Ballistics Wiring
  // -------------------------------------------------------------------------
  let enemies: EnemyManager;

  function triggerExplosionCameraShake(distanceFromCamera: number, scale = 1.0): void {
    // Inverse-distance scaling: close blasts (~60m) hit ~1.15, distant (~300m+) give ~0.2 rumble
    const falloff = THREE.MathUtils.clamp(120 / Math.max(45, distanceFromCamera), 0.18, 1.25);
    overwatchCam.applyExplosionShake(falloff * scale);
  }

  const hazards = new HazardManager(
    gameScene.scene,
    highway,
    particles,
    (evt) => {
      enemies.applyBlastDamage(evt.position, evt.radius, evt.damage);
      const distToCam = evt.position.distanceTo(overwatchCam.getCamera().position);
      sound.playExplosion(distToCam);
      triggerExplosionCameraShake(distToCam, evt.chained ? 1.15 : 1.0);

      if (evt.scoreBonus > 0) {
        const awarded = addScore(evt.scoreBonus, true);
        hud.triggerHitMarker({
          kind: 'kill',
          label: evt.chained ? 'CHAIN BLAST' : 'FUEL DETONATION',
          points: awarded,
        });
      }
    }
  );

  enemies = new EnemyManager(gameScene.scene, highway, particles, wrecks, {
    onHitMarker: (evt) => {
      hud.triggerHitMarker(evt);
    },
    onScore: (points, isWeakPointKill, enemyType) => {
      addScore(points, true);
      if (isWeakPointKill) {
        weakPointKills++;
      }
      if (enemyType === 'spotter' || enemyType === 'soldier' || enemyType === 'atgm') {
        spottersEliminated++;
      } else {
        vehiclesDestroyed++;
      }
    },
    onExplosion: (position, distanceFromCamera) => {
      sound.playExplosion(distanceFromCamera);
      triggerExplosionCameraShake(distanceFromCamera, 1.0);
      hazards.triggerChainNear(position, 14);
    },
    onTireBlowout: () => {
      sound.playTireBlowout();
    },
    onRpgLockWarning: (urgency) => {
      sound.playRpgLockWarning(urgency);
    },
    onMissileLockWarning: (urgency) => {
      sound.playMissileLockWarning(urgency);
    },
    onPileup: () => {
      timeDilationTimer = TIME_DILATION_DURATION;
      sound.playTimeDilation();
      const awarded = addScore(250, true);
      hud.triggerHitMarker({
        kind: 'kill',
        label: 'PILEUP INTERDICTION',
        points: awarded,
      });
    },
    onEnemyFire: (position) => {
      const distToCam = position.distanceTo(overwatchCam.getCamera().position);
      sound.playEnemyFire(distToCam);
    },
  });

  const ballistics = new BallisticsSystem(
    gameScene.scene,
    enemies,
    hazards,
    particles,
    {
      onHit: (info) => {
        if (info.hitZone !== 'terrain') {
          shotsHit++;
        } else {
          sound.playBulletRicochet(info.distance);
        }
      },
      onHitChassis: () => {
        sound.playHitChassis();
      },
      onHitWeakpoint: () => {
        sound.playHitWeakpoint();
      },
      onBarrelDetonated: () => {
        sound.playHitWeakpoint();
      },
    }
  );

  // -------------------------------------------------------------------------
  // 5. Scenario & Rifle Loadout Application
  // -------------------------------------------------------------------------
  function applyScenario(scenarioId: ScenarioId): void {
    const scenario = SCENARIOS[scenarioId];
    // Order: update spline before terrain, convoy, hazards, and enemies
    highway.setScenario(scenarioId);
    gameScene.setScenario(scenarioId);
    canyon.setScenario(scenarioId);
    convoy.setScenario(scenarioId);
    hazards.setScenario(scenario);
    enemies.setScenario(scenario);
    hud.setScenario(scenario);
    scope.setScenario(scenarioId);
    sound.setScenario(scenarioId);

    canyon.update(convoy.getDistance(), 0);
    overwatchCam.reset(convoy.getDistance());
    gameScene.updateSunTarget(convoy.getCommandRigPosition());
  }

  function applyRifle(rifleId: RifleId): void {
    const rifle = RIFLES[rifleId];
    overwatchCam.setRifle(rifle);
    ballistics.setRifle(rifle);
    hud.setRifle(rifle);
    scope.setRifle(rifle);
    ammo = rifle.magSize;
  }

  // -------------------------------------------------------------------------
  // 6. Pointer Lock & Phase Management
  // -------------------------------------------------------------------------
  const canvas = gameScene.renderer.domElement;

  function syncPointerLockHud(): void {
    hud.setPointerLocked(document.pointerLockElement === canvas);
  }

  function tryRequestPointerLock(): void {
    try {
      if (
        document.pointerLockElement !== canvas &&
        typeof canvas.requestPointerLock === 'function'
      ) {
        const result = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
        if (result && typeof result.catch === 'function') {
          result.catch(() => {
            // Pointer lock may be unavailable in headless or non-gesture contexts
          });
        }
      }
    } catch {
      // Safely ignore environments where Pointer Lock is disallowed
    }
  }

  function tryExitPointerLock(): void {
    try {
      if (document.pointerLockElement && typeof document.exitPointerLock === 'function') {
        document.exitPointerLock();
      }
    } catch {
      // Ignore
    }
  }

  function blurActiveElement(): void {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  }

  function resetMissionState(): void {
    const rifle = getActiveRifle();

    score = 0;
    combo = 0;
    comboTimer = 0;

    ammo = rifle.magSize;
    reloading = false;
    reloadTimer = 0;
    boltCycling = false;
    boltCycleTimer = 0;

    scoped = false;
    preferredZoom = 4;
    holdingBreathKey = false;
    lastMouseX = null;
    lastMouseY = null;

    thermalActive = false;
    thermalRemaining = 0;
    thermalCooldown = 0;

    timeDilationTimer = 0;
    cachedRangeMeters = null;
    rangefinderFrameCounter = 0;

    shotsFired = 0;
    shotsHit = 0;
    weakPointKills = 0;
    vehiclesDestroyed = 0;
    spottersEliminated = 0;

    convoy.reset();
    wrecks.reset();
    ballistics.reset();
    particles.reset();

    applyScenario(settings.scenario);
    applyRifle(settings.rifle);

    enemies.setThermalActive(false);
    hazards.setThermalActive(false);
    hud.reset();
    hud.setDifficulty(settings.difficulty);
    hud.setScenario(getActiveScenario());
    hud.setRifle(rifle);
  }

  function startMission(nextSettings?: GameSettings): void {
    if (nextSettings) {
      settings = { ...nextSettings };
    }
    blurActiveElement();
    sound.init();
    sound.setMasterVolume(settings.masterVolume);
    sound.setMuted(Boolean(settings.muted));
    sound.setScenario(settings.scenario);
    sound.startAmbience();
    sound.setCombatIntensity(0.4);

    resetMissionState();
    phase = 'playing';

    menus.hideAll();
    hud.setVisible(true);
    scope.setVisible(true);
    syncPointerLockHud();
    tryRequestPointerLock();
  }

  function enterPause(): void {
    if (phase !== 'playing') return;
    phase = 'paused';
    scoped = false;
    holdingBreathKey = false;
    lastMouseX = null;
    lastMouseY = null;
    sound.setCombatIntensity(0.15);
    tryExitPointerLock();
    syncPointerLockHud();
    menus.setPhase('paused');
  }

  function resumeMission(): void {
    if (phase !== 'paused') return;
    blurActiveElement();
    sound.init();
    phase = 'playing';
    lastMouseX = null;
    lastMouseY = null;
    menus.hideAll();
    hud.setVisible(true);
    scope.setVisible(true);
    syncPointerLockHud();
    tryRequestPointerLock();
  }

  function finishMission(victory: boolean): void {
    phase = victory ? 'victory' : 'defeat';
    scoped = false;
    holdingBreathKey = false;
    lastMouseX = null;
    lastMouseY = null;
    thermalActive = false;
    enemies.setThermalActive(false);
    hazards.setThermalActive(false);
    sound.setCombatIntensity(0.15);
    sound.playMissionEnd(victory);
    tryExitPointerLock();
    syncPointerLockHud();

    const statuses = convoy.getStatuses();
    const convoySurvived = statuses.filter((v) => v.alive).length;
    const survivalBonus = victory
      ? Math.round(convoySurvived * SCORE_CONVOY_SURVIVAL_BONUS * getScoreMultiplier())
      : 0;
    const finalScore = score + survivalBonus;

    const spawnStats = enemies.getSpawnStats();

    const stats: MissionStats = {
      shotsFired,
      shotsHit,
      weakPointKills,
      vehiclesDestroyed,
      spottersEliminated,
      totalVehicles: spawnStats.totalVehicles,
      totalSpotters: spawnStats.totalSpotters,
      convoySurvived,
      totalConvoy: statuses.length,
      score,
      survivalBonus,
      finalScore,
      difficulty: settings.difficulty,
      victory,
      scenario: settings.scenario,
      rifle: settings.rifle,
    };

    hud.setVisible(false);
    scope.setVisible(false);
    menus.setPhase(phase, stats);
  }

  const menus = new MenuController(
    settings,
    {
      onDeploy: (nextSettings) => {
        startMission(nextSettings);
      },
      onResume: () => {
        resumeMission();
      },
      onRestart: () => {
        startMission(menus.getSettings());
      },
      onNextScenario: (nextScenario) => {
        const updated: GameSettings = {
          ...menus.getSettings(),
          scenario: nextScenario,
        };
        menus.updateSettings({ scenario: nextScenario });
        startMission(updated);
      },
      onSettingsChange: (nextSettings) => {
        const scenarioChanged = nextSettings.scenario !== settings.scenario;
        const rifleChanged = nextSettings.rifle !== settings.rifle;
        settings = { ...nextSettings };

        sound.setMasterVolume(settings.masterVolume);
        sound.setMuted(Boolean(settings.muted));
        hud.setDifficulty(settings.difficulty);

        if (scenarioChanged && phase !== 'playing') {
          applyScenario(settings.scenario);
        }
        if (rifleChanged && phase !== 'playing') {
          applyRifle(settings.rifle);
        }
        if (settings.scopeMode === 'hold' && phase !== 'playing') {
          scoped = false;
        }
      },
    },
    hudRoot
  );

  // Initialize menu backdrop view with default scenario & rifle
  hud.setVisible(false);
  scope.setVisible(false);
  hud.setDifficulty(settings.difficulty);
  syncPointerLockHud();
  applyScenario(settings.scenario);
  applyRifle(settings.rifle);
  sound.setMasterVolume(settings.masterVolume);
  sound.setMuted(Boolean(settings.muted));
  sound.setCombatIntensity(0.15);
  menus.showStartScreen();

  // -------------------------------------------------------------------------
  // 7. Weapon, Zoom & Ability Actions
  // -------------------------------------------------------------------------
  function startReload(): void {
    const rifle = getActiveRifle();
    if (reloading || ammo >= rifle.magSize) return;
    reloading = true;
    reloadTimer = rifle.reloadTime;
    boltCycling = false;
    boltCycleTimer = 0;
    sound.playReload();
  }

  function fireRifle(): void {
    if (phase !== 'playing') return;
    if (reloading || boltCycling) return;
    if (ammo <= 0) {
      startReload();
      return;
    }

    const rifle = getActiveRifle();
    ammo--;
    shotsFired++;

    const ray = overwatchCam.getAimRay(tempAimRay);
    ballistics.fire(ray.origin, ray.direction, scoped);
    overwatchCam.applyRecoil(scoped ? 1.0 : 0.72);
    sound.playRifleFire(rifle.id);

    if (ammo <= 0) {
      startReload();
    } else {
      boltCycling = true;
      boltCycleTimer = rifle.cycleTime;
      if (!rifle.semiAuto) {
        sound.playBoltCycle(rifle.id);
      }
    }
  }

  function triggerThermalPulse(): void {
    if (phase !== 'playing') return;
    if (thermalActive || thermalCooldown > 0) return;

    thermalActive = true;
    thermalRemaining = THERMAL_DURATION;
    thermalCooldown = THERMAL_COOLDOWN;
    enemies.setThermalActive(true);
    hazards.setThermalActive(true);
    sound.playThermalPulse();
  }

  function setScopedState(nextScoped: boolean): void {
    if (nextScoped === scoped) return;
    scoped = nextScoped;
    sound.playScopeToggle(scoped);
  }

  function setZoomStep(level: 1 | 4 | 8): void {
    if (level === 1) {
      setScopedState(false);
    } else {
      const wasScoped = scoped;
      const changedMag = preferredZoom !== level;
      preferredZoom = level;
      if (!wasScoped) {
        setScopedState(true);
      } else if (changedMag) {
        sound.playZoomClick();
      }
    }
  }

  function stepZoom(direction: 'in' | 'out'): void {
    const current: 1 | 4 | 8 = scoped ? preferredZoom : 1;
    if (direction === 'in') {
      if (current === 1) {
        setZoomStep(4);
      } else if (current === 4) {
        setZoomStep(8);
      }
    } else {
      if (current === 8) {
        setZoomStep(4);
      } else if (current === 4) {
        setZoomStep(1);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 8. Input Event Listeners
  // -------------------------------------------------------------------------
  document.addEventListener('pointerlockchange', () => {
    lastMouseX = null;
    lastMouseY = null;
    syncPointerLockHud();
  });

  window.addEventListener('contextmenu', (e) => {
    if (phase === 'playing') {
      e.preventDefault();
    }
  });

  window.addEventListener('mousemove', (e) => {
    if (phase !== 'playing') return;
    if (document.pointerLockElement === canvas) {
      overwatchCam.applyLookDelta(e.movementX, e.movementY, settings.sensitivity);
    } else {
      // Smooth unlocked fallback aiming so the camera never feels stuck
      if (lastMouseX !== null && lastMouseY !== null) {
        const dx = THREE.MathUtils.clamp(e.clientX - lastMouseX, -60, 60);
        const dy = THREE.MathUtils.clamp(e.clientY - lastMouseY, -60, 60);
        overwatchCam.applyLookDelta(dx, dy, settings.sensitivity);
      }
      lastMouseX = e.clientX;
      lastMouseY = e.clientY;
    }
  });

  window.addEventListener('mousedown', (e) => {
    if (phase === 'menu') {
      // Initialize preview/ambient menu audio on first click ONLY if not muted and not clicking mute btn
      const targetEl = e.target as HTMLElement | null;
      if (
        !settings.muted &&
        !targetEl?.closest('[data-ref="start-mute-btn"]') &&
        !targetEl?.closest('[data-ref="pause-mute-btn"]')
      ) {
        sound.init();
        sound.setMasterVolume(settings.masterVolume);
        sound.setMuted(false);
        sound.startAmbience();
      }
      return;
    }

    if (phase !== 'playing') return;
    if ((e.target as HTMLElement | null)?.closest('.ow-menu-card')) return;

    sound.init();
    sound.setMuted(Boolean(settings.muted));

    if (e.button === 0) {
      // NEVER swallow Left-Click: always fire immediately, even while zoomed or unlocked
      fireRifle();
      if (document.pointerLockElement !== canvas) {
        tryRequestPointerLock();
      }
    } else if (e.button === 2) {
      e.preventDefault();
      if (settings.scopeMode === 'hold') {
        setScopedState(true);
      } else {
        setScopedState(!scoped);
      }
    }
  });

  window.addEventListener('mouseup', (e) => {
    if (phase !== 'playing') return;
    if (e.button === 2 && settings.scopeMode === 'hold') {
      setScopedState(false);
    }
  });

  window.addEventListener(
    'wheel',
    (e) => {
      if (phase !== 'playing') return;
      if (Math.abs(e.deltaY) < 4) return;
      const now = performance.now();
      if (now - lastWheelTime < WHEEL_DEBOUNCE_MS) return;
      lastWheelTime = now;
      stepZoom(e.deltaY < 0 ? 'in' : 'out');
    },
    { passive: true }
  );

  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyM' && !e.repeat) {
      sound.init();
      const nextMuted = sound.toggleMute();
      settings = { ...settings, muted: nextMuted };
      menus.updateSettings({ muted: nextMuted });
      return;
    }

    if (e.code === 'KeyP' || e.code === 'Escape') {
      if (phase === 'playing') {
        e.preventDefault();
        enterPause();
      } else if (phase === 'paused') {
        e.preventDefault();
        resumeMission();
      }
      return;
    }

    if (phase !== 'playing') return;

    if (e.code === 'Space' || e.code === 'KeyF') {
      e.preventDefault();
      sound.init();
      fireRifle();
    } else if (e.code === 'KeyZ' || e.code === 'KeyE') {
      if (settings.scopeMode === 'hold') {
        setScopedState(true);
      } else if (!e.repeat) {
        setScopedState(!scoped);
      }
    } else if (e.code === 'Digit1') {
      setZoomStep(1);
    } else if (e.code === 'Digit2') {
      setZoomStep(4);
    } else if (e.code === 'Digit3') {
      setZoomStep(8);
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      holdingBreathKey = true;
    } else if (e.code === 'KeyR') {
      startReload();
    } else if (e.code === 'KeyQ') {
      triggerThermalPulse();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      holdingBreathKey = false;
    } else if (
      (e.code === 'KeyZ' || e.code === 'KeyE') &&
      settings.scopeMode === 'hold'
    ) {
      setScopedState(false);
    }
  });

  window.addEventListener('blur', () => {
    holdingBreathKey = false;
    lastMouseX = null;
    lastMouseY = null;
    if (settings.scopeMode === 'hold') {
      scoped = false;
    }
  });

  window.addEventListener('resize', () => {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    gameScene.resize(w, h);
    if (pixelRatioSteppedDown) {
      gameScene.renderer.setPixelRatio(1.0);
    }
    overwatchCam.setAspect(w / h);
  });

  // -------------------------------------------------------------------------
  // 9. Main Animation Loop
  // -------------------------------------------------------------------------
  let lastTime = performance.now();

  function buildTelemetry(
    rangeMeters: number | null,
    leadPip: LeadPipScreenPos,
    threats: TelemetryState['threats']
  ): TelemetryState {
    const breath = overwatchCam.getBreathState();
    const activeZoom: 1 | 4 | 8 = scoped ? preferredZoom : 1;
    const scenario = getActiveScenario();
    const rifle = getActiveRifle();

    return {
      phase,
      distance: convoy.getDistance(),
      totalDistance: scenario.distance,
      convoy: convoy.getStatuses(),
      score,
      combo,
      ammo,
      maxAmmo: rifle.magSize,
      reloading,
      reloadProgress: reloading
        ? Math.min(1, 1 - reloadTimer / Math.max(0.01, rifle.reloadTime))
        : 0,
      boltCycling,
      scoped,
      zoomLevel: activeZoom,
      rangeMeters,
      breathRatio: breath.breathRatio,
      holdingBreath: breath.holdingBreath,
      breathExhausted: breath.breathExhausted,
      thermalActive,
      thermalRemaining,
      thermalCooldown,
      threats,
      leadPip,
      timeDilationActive: timeDilationTimer > 0,
      fps: Math.round(fpsSmoothed),
      scenarioName: scenario.name,
      rifleName: rifle.name,
      zoomMid: rifle.zoomMid,
      zoomHigh: rifle.zoomHigh,
    };
  }

  function frame(now: number): void {
    requestAnimationFrame(frame);

    const rawDt = Math.min(0.05, Math.max(0.0001, (now - lastTime) / 1000));
    lastTime = now;
    elapsedSeconds += rawDt;

    const instantFps = 1 / rawDt;
    fpsSmoothed = fpsSmoothed * 0.9 + instantFps * 0.1;

    if (phase === 'playing') {
      // Automatic adaptive performance guard: step down DPR to 1.0 if FPS < 45 for 2s
      if (!pixelRatioSteppedDown) {
        if (fpsSmoothed < 45) {
          lowFpsDuration += rawDt;
          if (lowFpsDuration >= 2.0) {
            pixelRatioSteppedDown = true;
            if (gameScene.renderer.getPixelRatio() > 1.0) {
              gameScene.renderer.setPixelRatio(1.0);
            }
          }
        } else {
          lowFpsDuration = 0;
        }
      }

      const scenario = getActiveScenario();
      const rifle = getActiveRifle();

      // Time-dilation pulse for dramatic engine detonation pileups
      let simDt = rawDt;
      if (timeDilationTimer > 0) {
        timeDilationTimer = Math.max(0, timeDilationTimer - rawDt);
        simDt = rawDt * TIME_DILATION_SCALE;
      }

      // Weapon cycle & reload timers (run in real time for snappy feel)
      if (boltCycling) {
        boltCycleTimer -= rawDt;
        if (boltCycleTimer <= 0) {
          boltCycling = false;
          boltCycleTimer = 0;
        }
      }

      if (reloading) {
        reloadTimer -= rawDt;
        if (reloadTimer <= 0) {
          reloading = false;
          reloadTimer = 0;
          ammo = rifle.magSize;
        }
      }

      // Thermal pulse timers
      if (thermalActive) {
        thermalRemaining -= rawDt;
        if (thermalRemaining <= 0) {
          thermalActive = false;
          thermalRemaining = 0;
          enemies.setThermalActive(false);
          hazards.setThermalActive(false);
        }
      }
      if (thermalCooldown > 0) {
        thermalCooldown = Math.max(0, thermalCooldown - rawDt);
      }

      // Combo decay
      if (combo > 0) {
        comboTimer -= rawDt;
        if (comboTimer <= 0) {
          combo = 0;
          comboTimer = 0;
        }
      }

      // Advance convoy, terrain, camera, combat, effects
      const blockedFactor = enemies.getConvoyBlockedSpeedFactor();
      convoy.update(simDt, blockedFactor);

      const convoyDist = convoy.getDistance();
      canyon.update(convoyDist, simDt);
      highway.updateBeacons(elapsedSeconds);

      const activeZoom: 1 | 4 | 8 = scoped ? preferredZoom : 1;
      const boltCycleProgress = boltCycling
        ? Math.min(1, Math.max(0, 1 - boltCycleTimer / Math.max(0.01, rifle.cycleTime)))
        : 0;
      overwatchCam.update(rawDt, convoyDist, {
        scoped,
        zoomLevel: activeZoom,
        holdingBreath: holdingBreathKey && scoped,
        sensitivity: settings.sensitivity,
        boltCycleProgress,
      });

      gameScene.updateSunTarget(convoy.getCommandRigPosition());

      enemies.update(simDt, convoy);
      hazards.update(simDt);
      wrecks.update(simDt);
      ballistics.update(simDt, canyon.getTerrainMeshes());
      particles.update(simDt);

      // Compute threats & dynamic combat music intensity
      const threats = enemies.getThreats(overwatchCam.getCamera());
      const statuses = convoy.getStatuses();
      let totalHp = 0;
      let totalMaxHp = 0;
      for (const v of statuses) {
        totalHp += Math.max(0, v.hp);
        totalMaxHp += Math.max(1, v.maxHp);
      }
      const convoyDamageRatio = 1 - totalHp / Math.max(1, totalMaxHp);
      let maxRpgUrgency = 0;
      for (const t of threats) {
        if ((t.type === 'rpg' || t.type === 'missile') && t.urgency > maxRpgUrgency) {
          maxRpgUrgency = t.urgency;
        }
      }
      const combatIntensity = THREE.MathUtils.clamp(
        0.35 +
          Math.min(0.32, threats.length * 0.11) +
          maxRpgUrgency * 0.28 +
          convoyDamageRatio * 0.25,
        0.35,
        1.0
      );
      sound.setCombatIntensity(combatIntensity);

      // Dynamic audio (breath + biome wind)
      const breath = overwatchCam.getBreathState();
      sound.updateBreathAudio(breath.holdingBreath, breath.breathExhausted, rawDt);
      const speedNorm = Math.min(1, convoy.getSpeed() / Math.max(1, scenario.convoySpeed));
      sound.windUpdate(0.45 + speedNorm * 0.4, scoped);

      // Rangefinder & Lead Pip (zero-allocation target reuse; 2-frame cadence scoped, 3-frame unscoped)
      const aimRay = overwatchCam.getAimRay(tempAimRay);
      const rangeInterval = scoped ? 2 : 3;
      rangefinderFrameCounter = (rangefinderFrameCounter + 1) % rangeInterval;
      if (rangefinderFrameCounter === 0) {
        rangeTargets.length = 0;
        const enemyTargets = enemies.getRaycastTargets();
        for (let i = 0; i < enemyTargets.length; i++) {
          rangeTargets.push(enemyTargets[i]);
        }
        const hazardTargets = hazards.getRaycastTargets();
        for (let i = 0; i < hazardTargets.length; i++) {
          rangeTargets.push(hazardTargets[i]);
        }
        const terrainTargets = canyon.getTerrainMeshes();
        for (let i = 0; i < terrainTargets.length; i++) {
          rangeTargets.push(terrainTargets[i]);
        }
        cachedRangeMeters = ballistics.getRangefinderDistance(aimRay, rangeTargets);
      }

      const leadPip =
        settings.difficulty === 'standard'
          ? enemies.getLeadTarget(aimRay, overwatchCam.getCamera())
          : HIDDEN_LEAD_PIP;

      // Update HUD & Scope
      const shake = overwatchCam.getShakeOffset();
      scope.setShake(shake.x, shake.y);

      const telemetry = buildTelemetry(cachedRangeMeters, leadPip, threats);
      hud.update(telemetry);
      scope.update(telemetry);

      // Check win / loss conditions
      if (convoy.getAliveVehicles().length === 0) {
        finishMission(false);
      } else if (convoyDist >= scenario.distance) {
        finishMission(true);
      }
    } else if (phase === 'menu') {
      // Subtle atmospheric backdrop animation on Start Screen
      highway.updateBeacons(elapsedSeconds);
      canyon.update(convoy.getDistance(), rawDt);
      overwatchCam.update(rawDt, convoy.getDistance(), {
        scoped: false,
        zoomLevel: 1,
        holdingBreath: false,
        sensitivity: settings.sensitivity,
      });
    }

    gameScene.render(overwatchCam.getCamera());
  }

  requestAnimationFrame(frame);
}

bootstrap();
