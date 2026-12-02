import type { RifleConfig, RifleId, ScenarioConfig, ScenarioId } from './types';

export const MISSION_DISTANCE = 3000; // meters (default Tier 1)
export const CONVOY_SPEED = 14; // m/s (~3.5 min for 3000m)

// Upgraded baseline ballistics (M24 Tactical .338 Lapua) for high accuracy & long range
export const BULLET_VELOCITY = 720; // m/s
export const GRAVITY = 12; // m/s^2, crisp flat trajectory out to 1500m

export const MAG_SIZE = 5;
export const BOLT_CYCLE_TIME = 0.6; // seconds (snappy bolt-action cadence)
export const RELOAD_TIME = 1.7; // seconds

export const BREATH_MAX = 4.0; // seconds
export const BREATH_RECOVERY_PENALTY = 2.5; // seconds before stamina recovers after full exhaustion

export const THERMAL_DURATION = 3.0; // seconds
export const THERMAL_COOLDOWN = 12.0; // seconds

export const FOV_UNSCOPED = 60;
export const FOV_ZOOM_4X = 16;
export const FOV_ZOOM_8X = 8;

export const VETERAN_SCORE_MULT = 1.5;

// Camera & aiming defaults
export const DEFAULT_SENSITIVITY = 1.0;
export const TIME_DILATION_DURATION = 0.25; // seconds (real time)
export const TIME_DILATION_SCALE = 0.35;

// Scoring constants
export const SCORE_CHASSIS_KILL = 150;
export const SCORE_WEAKPOINT_BONUS = 200;
export const SCORE_SPOTTER_KILL = 300;
export const SCORE_BARREL_CHAIN = 250;
export const SCORE_CONVOY_SURVIVAL_BONUS = 500; // per surviving vehicle

// ---------------------------------------------------------------------------
// Environments / Operations (Escalating Complexity & Difficulty)
// ---------------------------------------------------------------------------
export const SCENARIO_ORDER: ScenarioId[] = [
  'canyon_dusk',
  'arctic_ridge',
  'night_corridor',
  'volcanic_caldera',
];

export const SCENARIOS: Record<ScenarioId, ScenarioConfig> = {
  canyon_dusk: {
    id: 'canyon_dusk',
    code: 'OP-01',
    name: 'OP-01 RED ROCK PASS',
    subtitle: 'Golden-Hour Desert Canyon',
    tier: 1,
    difficultyLabel: 'Standard',
    distance: 3000,
    convoySpeed: 14,
    scoreMultiplier: 1.0,
    waveIntensity: 1.0,
    enemySpeedBonus: 0,
    roadCurvature: 1.0,
    description:
      'Terracotta sandstone canyon at dusk. Balanced hostile escalation across 3,000m.',
  },
  arctic_ridge: {
    id: 'arctic_ridge',
    code: 'OP-02',
    name: 'OP-02 FROSTLINE RIDGE',
    subtitle: 'Glacial Alpine Pass',
    tier: 2,
    difficultyLabel: 'Hard',
    distance: 3200,
    convoySpeed: 14.5,
    scoreMultiplier: 1.15,
    waveIntensity: 1.35,
    enemySpeedBonus: 3.0,
    roadCurvature: 1.35,
    description:
      'Snow-swept icy granite pass with sharper switchbacks, faster interceptors, and paired RPG spotters.',
  },
  night_corridor: {
    id: 'night_corridor',
    code: 'OP-03',
    name: 'OP-03 NIGHTFALL CORRIDOR',
    subtitle: 'Moonlit Black-Ops Gorge',
    tier: 3,
    difficultyLabel: 'Expert',
    distance: 3300,
    convoySpeed: 15,
    scoreMultiplier: 1.3,
    waveIntensity: 1.65,
    enemySpeedBonus: 5.0,
    roadCurvature: 1.2,
    description:
      'Moonlit basalt ambush with floodlight gantries, 6 fortified roadblocks, roadside trooper squads, and car-eliminating ATGM missiles.',
  },
  volcanic_caldera: {
    id: 'volcanic_caldera',
    code: 'OP-04',
    name: 'OP-04 ASHEN CALDERA',
    subtitle: 'Obsidian Magma Gauntlet',
    tier: 4,
    difficultyLabel: 'Nightmare',
    distance: 3600,
    convoySpeed: 15.5,
    scoreMultiplier: 1.5,
    waveIntensity: 2.0,
    enemySpeedBonus: 7.5,
    roadCurvature: 1.45,
    description:
      'Volcanic caldera gauntlet with 8 fortified chicanes, dense roadside ambush squads, relentless ATGM missiles, and chain-explosive fuel depots.',
  },
};

// ---------------------------------------------------------------------------
// Selectable Sniper Rifles (High Accuracy, Flat Trajectory, Extended Range)
// ---------------------------------------------------------------------------
export const RIFLE_ORDER: RifleId[] = [
  'm24_tactical',
  'mk14_dmr',
  'm82_antimateriel',
];

export const RIFLES: Record<RifleId, RifleConfig> = {
  m24_tactical: {
    id: 'm24_tactical',
    name: 'M24 TACTICAL',
    caliber: '.338 Lapua',
    role: 'Precision Bolt-Action',
    bulletVelocity: 720,
    gravity: 12,
    maxRange: 1500,
    magSize: 5,
    cycleTime: 0.6,
    reloadTime: 1.7,
    zoomMid: 4,
    zoomHigh: 8,
    fovMid: 16,
    fovHigh: 8,
    damageMult: 1.0,
    swayMult: 0.85,
    recoilMult: 0.9,
    semiAuto: false,
    description:
      'Balanced .338 Lapua precision platform with flat trajectory, crisp 4x/8x optics, and steady handling.',
  },
  mk14_dmr: {
    id: 'mk14_dmr',
    name: 'MK-14 EBR DMR',
    caliber: '7.62 NATO',
    role: 'Rapid Semi-Auto Marksman',
    bulletVelocity: 680,
    gravity: 13,
    maxRange: 1400,
    magSize: 10,
    cycleTime: 0.28,
    reloadTime: 1.6,
    zoomMid: 3,
    zoomHigh: 6,
    fovMid: 20,
    fovHigh: 10.5,
    damageMult: 0.85,
    swayMult: 0.7,
    recoilMult: 0.65,
    semiAuto: true,
    description:
      '10-round semi-auto designated marksman rifle. Low recoil and rapid follow-up shots for multi-target packs.',
  },
  m82_antimateriel: {
    id: 'm82_antimateriel',
    name: 'M82A1 .50 BMG',
    caliber: '.50 BMG',
    role: 'Heavy Anti-Materiel',
    bulletVelocity: 920,
    gravity: 8,
    maxRange: 1800,
    magSize: 4,
    cycleTime: 0.9,
    reloadTime: 2.1,
    zoomMid: 6,
    zoomHigh: 12,
    fovMid: 11,
    fovHigh: 5.5,
    damageMult: 2.1,
    swayMult: 0.95,
    recoilMult: 1.25,
    semiAuto: false,
    description:
      'Extreme-range .50 BMG cannon with laser-flat 920 m/s velocity, 6x/12x optics, and 2.1x armor-shredding power.',
  },
};
