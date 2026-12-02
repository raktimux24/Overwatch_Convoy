export type DifficultyMode = 'standard' | 'veteran';

export type ScopeToggleMode = 'hold' | 'toggle';

export type GamePhase = 'menu' | 'playing' | 'paused' | 'victory' | 'defeat';

export type HitZone = 'chassis' | 'tire' | 'engine' | 'gunner' | 'spotter' | 'barrel';

export type ScenarioId =
  | 'canyon_dusk'
  | 'arctic_ridge'
  | 'night_corridor'
  | 'volcanic_caldera';

export type RifleId = 'm24_tactical' | 'mk14_dmr' | 'm82_antimateriel';

export interface ScenarioConfig {
  id: ScenarioId;
  code: string;
  name: string;
  subtitle: string;
  tier: 1 | 2 | 3 | 4;
  difficultyLabel: string;
  distance: number;
  convoySpeed: number;
  scoreMultiplier: number;
  waveIntensity: number;
  enemySpeedBonus: number;
  roadCurvature: number;
  description: string;
}

export interface RifleConfig {
  id: RifleId;
  name: string;
  caliber: string;
  role: string;
  bulletVelocity: number;
  gravity: number;
  maxRange: number;
  magSize: number;
  cycleTime: number;
  reloadTime: number;
  zoomMid: number;
  zoomHigh: number;
  fovMid: number;
  fovHigh: number;
  damageMult: number;
  swayMult: number;
  recoilMult: number;
  semiAuto: boolean;
  description: string;
}

export interface GameSettings {
  sensitivity: number;
  difficulty: DifficultyMode;
  scopeMode: ScopeToggleMode;
  masterVolume: number;
  muted?: boolean;
  scenario: ScenarioId;
  rifle: RifleId;
}

export interface ConvoyVehicleStatus {
  id: string;
  name: string;
  role: 'vanguard' | 'command' | 'rearguard';
  hp: number;
  maxHp: number;
  alive: boolean;
}

export interface ThreatIndicator {
  id: string;
  angleRad: number;
  urgency: number; // 0..1
  type: 'rpg' | 'missile' | 'rammer' | 'roadblock';
}

export interface LeadPipScreenPos {
  visible: boolean;
  x: number; // pixel coordinates in viewport
  y: number; // pixel coordinates in viewport
  distance: number; // meters to tracked target
}

export interface HitMarkerEvent {
  kind: 'chassis' | 'weakpoint' | 'kill';
  label?: string;
  points?: number;
}

export interface TelemetryState {
  phase: GamePhase;
  distance: number;
  totalDistance: number;
  convoy: ConvoyVehicleStatus[];
  score: number;
  combo: number;
  ammo: number;
  maxAmmo: number;
  reloading: boolean;
  reloadProgress: number; // 0..1
  boltCycling: boolean;
  scoped: boolean;
  zoomLevel: 1 | 4 | 8;
  rangeMeters: number | null;
  breathRatio: number; // 0..1
  holdingBreath: boolean;
  breathExhausted: boolean;
  thermalActive: boolean;
  thermalRemaining: number;
  thermalCooldown: number;
  threats: ThreatIndicator[];
  leadPip: LeadPipScreenPos;
  timeDilationActive: boolean;
  fps: number;
  scenarioName?: string;
  rifleName?: string;
  zoomMid?: number;
  zoomHigh?: number;
}

export interface MissionStats {
  shotsFired: number;
  shotsHit: number;
  weakPointKills: number;
  vehiclesDestroyed: number;
  spottersEliminated: number;
  totalVehicles?: number;
  totalSpotters?: number;
  convoySurvived: number;
  totalConvoy: number;
  score: number;
  survivalBonus: number;
  finalScore: number;
  difficulty: DifficultyMode;
  victory: boolean;
  scenario?: ScenarioId;
  rifle?: RifleId;
}

export type SoundEvent =
  | { type: 'rifleFire' }
  | { type: 'boltCycle' }
  | { type: 'reload' }
  | { type: 'hitChassis' }
  | { type: 'hitWeakpoint' }
  | { type: 'explosion'; intensity?: number }
  | { type: 'tireBlowout' }
  | { type: 'rpgLockWarning'; urgency?: number }
  | { type: 'thermalPulse' }
  | { type: 'breathHeartbeat' }
  | { type: 'breathWheeze' };

export interface ISoundEngine {
  init(): void;
  setMasterVolume(volume: number): void;
  rifleFire(): void;
  boltCycle(): void;
  reload(): void;
  hitChassis(): void;
  hitWeakpoint(): void;
  explosion(intensity?: number): void;
  tireBlowout(): void;
  rpgLockWarning(urgency?: number): void;
  thermalPulse(): void;
  breathHeartbeat(): void;
  breathWheeze(): void;
  windStart(): void;
  windUpdate(intensity: number, scoped: boolean): void;
  stopAll?(): void;
}
