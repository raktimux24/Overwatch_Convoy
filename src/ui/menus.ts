import './styles.css';
import { RIFLE_ORDER, RIFLES, SCENARIO_ORDER, SCENARIOS } from '../config';
import type {
  DifficultyMode,
  GamePhase,
  GameSettings,
  MissionStats,
  RifleId,
  ScenarioId,
  ScopeToggleMode,
} from '../types';

export interface MenuCallbacks {
  onDeploy: (settings: GameSettings) => void;
  onResume: () => void;
  onRestart: () => void;
  onSettingsChange: (settings: GameSettings) => void;
  onNextScenario?: (next: ScenarioId) => void;
}

const SCENARIO_ACCENT: Record<ScenarioId, string> = {
  canyon_dusk: '#f5a623',
  arctic_ridge: '#38bdf8',
  night_corridor: '#818cf8',
  volcanic_caldera: '#ff5722',
};

const RIFLE_ACCENT: Record<RifleId, string> = {
  m24_tactical: '#f5a623',
  mk14_dmr: '#34d399',
  m82_antimateriel: '#ff3b30',
};

const ROMAN_TIER: Record<1 | 2 | 3 | 4, string> = {
  1: 'I',
  2: 'II',
  3: 'III',
  4: 'IV',
};

const SPEAKER_ON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.8 5.5a9 9 0 0 1 0 13"/></svg>`;
const SPEAKER_MUTED_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>`;

export class MenuController {
  private readonly parent: HTMLElement;
  private readonly callbacks: MenuCallbacks;
  private settings: GameSettings;

  // Backdrops
  private readonly startBackdrop: HTMLDivElement;
  private readonly pauseBackdrop: HTMLDivElement;
  private readonly summaryBackdrop: HTMLDivElement;

  // Scenario & Rifle card buttons
  private readonly scenarioButtons = new Map<ScenarioId, HTMLButtonElement>();
  private readonly rifleButtons = new Map<RifleId, HTMLButtonElement>();
  private readonly deployBtn: HTMLButtonElement;

  // Start screen controls
  private readonly startMuteBtn: HTMLButtonElement;
  private readonly startSensSlider: HTMLInputElement;
  private readonly startSensVal: HTMLSpanElement;
  private readonly startVolSlider: HTMLInputElement;
  private readonly startVolVal: HTMLSpanElement;
  private readonly scopeHoldBtn: HTMLButtonElement;
  private readonly scopeToggleBtn: HTMLButtonElement;
  private readonly scopeHintEl: HTMLDivElement;
  private readonly diffStandardBtn: HTMLButtonElement;
  private readonly diffVeteranBtn: HTMLButtonElement;
  private readonly diffHintEl: HTMLDivElement;

  // Pause screen controls
  private readonly pauseMuteBtn: HTMLButtonElement;
  private readonly pauseSensSlider: HTMLInputElement;
  private readonly pauseSensVal: HTMLSpanElement;
  private readonly pauseVolSlider: HTMLInputElement;
  private readonly pauseVolVal: HTMLSpanElement;

  // Summary screen fields
  private readonly summaryEyebrow: HTMLDivElement;
  private readonly summaryTitle: HTMLHeadingElement;
  private readonly summarySubtitle: HTMLParagraphElement;
  private readonly statAccuracyEl: HTMLSpanElement;
  private readonly statWeakpointEl: HTMLSpanElement;
  private readonly statVehiclesEl: HTMLSpanElement;
  private readonly statSpottersEl: HTMLSpanElement;
  private readonly statConvoyEl: HTMLSpanElement;
  private readonly statBonusEl: HTMLSpanElement;
  private readonly finalScoreEl: HTMLSpanElement;
  private readonly nextOpBtn: HTMLButtonElement;
  private nextScenarioId: ScenarioId | null = null;

  constructor(
    initialSettings: GameSettings,
    callbacks: MenuCallbacks,
    parent?: HTMLElement
  ) {
    this.parent = parent ?? document.getElementById('hud-root') ?? document.body;
    this.callbacks = callbacks;
    this.settings = {
      ...initialSettings,
      scopeMode: initialSettings.scopeMode ?? 'toggle',
      scenario: initialSettings.scenario ?? 'canyon_dusk',
      rifle: initialSettings.rifle ?? 'm24_tactical',
      muted: initialSettings.muted ?? false,
    };

    // ==================================================================
    // 1. START SCREEN ("OVERWATCH: CONVOY" Tactical Briefing & Loadout)
    // ==================================================================
    this.startBackdrop = document.createElement('div');
    this.startBackdrop.className = 'ow-menu-backdrop is-open';
    this.startBackdrop.dataset.screen = 'start';

    const startCard = document.createElement('div');
    startCard.className = 'ow-menu-card';
    startCard.innerHTML = `
      <div class="ow-menu-header-row">
        <div>
          <div class="ow-menu-eyebrow">AERIAL SNIPER INTERDICTION // TACTICAL LOADOUT</div>
          <h1 class="ow-menu-title">OVERWATCH: CONVOY</h1>
        </div>
        <button type="button" class="ow-mute-btn" data-ref="start-mute-btn" aria-label="Toggle Audio Mute"></button>
      </div>
      <p class="ow-menu-subtitle">
        Escort the 3-vehicle armored convoy through hostile terrain. Choose your operation environment and sniper rifle platform below.
      </p>

      <div class="ow-selector-block">
        <div class="ow-selector-heading">
          <span>OPERATION // ENVIRONMENT</span>
          <span>4 ESCALATING THEATERS</span>
        </div>
        <div class="ow-scenario-grid" data-ref="scenario-grid"></div>
      </div>

      <div class="ow-selector-block">
        <div class="ow-selector-heading">
          <span>SNIPER RIFLE // ARMORY</span>
          <span>HIGH-VELOCITY LONG-RANGE BALLISTICS</span>
        </div>
        <div class="ow-rifle-grid" data-ref="rifle-grid"></div>
      </div>

      <div class="ow-menu-grid">
        <div class="ow-menu-section" data-col="settings">
          <div class="ow-section-heading">OPTICS &amp; MISSION CONFIG</div>

          <div class="ow-field">
            <div class="ow-field-row">
              <span class="ow-field-label">Mouse Sensitivity</span>
              <span class="ow-field-val" data-ref="start-sens-val"></span>
            </div>
            <input type="range" class="ow-slider" data-ref="start-sens" min="0.2" max="2.0" step="0.05" />
          </div>

          <div class="ow-field">
            <div class="ow-field-row">
              <span class="ow-field-label">Master Volume</span>
              <span class="ow-field-val" data-ref="start-vol-val"></span>
            </div>
            <input type="range" class="ow-slider" data-ref="start-vol" min="0" max="1" step="0.05" />
          </div>

          <div class="ow-field">
            <div class="ow-field-row">
              <span class="ow-field-label">Scope Control (RMB / Z / E)</span>
            </div>
            <div class="ow-toggle-group">
              <button type="button" class="ow-toggle-btn" data-ref="scope-toggle">TOGGLE (REC)</button>
              <button type="button" class="ow-toggle-btn" data-ref="scope-hold">HOLD</button>
            </div>
            <div class="ow-toggle-hint" data-ref="scope-hint"></div>
          </div>

          <div class="ow-field">
            <div class="ow-field-row">
              <span class="ow-field-label">Ballistics Difficulty</span>
            </div>
            <div class="ow-toggle-group">
              <button type="button" class="ow-toggle-btn" data-ref="diff-standard">STANDARD</button>
              <button type="button" class="ow-toggle-btn" data-ref="diff-veteran">VETERAN 1.5x</button>
            </div>
            <div class="ow-toggle-hint" data-ref="diff-hint"></div>
          </div>
        </div>

        <div class="ow-menu-section" data-col="controls">
          <div class="ow-section-heading">WEAPON &amp; OPTIC CONTROLS</div>
          <table class="ow-controls-table">
            <tbody>
              <tr><td>LMB / SPACE</td><td>Fire Rifle (Scoped or Unscoped)</td></tr>
              <tr><td>SCROLL WHEEL</td><td>Zoom 1x ↔ Mid ↔ High</td></tr>
              <tr><td>RMB / Z / E</td><td>Toggle / Hold Scope</td></tr>
              <tr><td>1 / 2 / 3</td><td>Direct 1x / Mid / High Zoom</td></tr>
              <tr><td>LEFT SHIFT</td><td>Hold Breath / Steady Aim</td></tr>
              <tr><td>R</td><td>Reload Magazine</td></tr>
              <tr><td>Q</td><td>FLIR Thermal Scan (3s)</td></tr>
              <tr><td>P / ESC</td><td>Pause &amp; Settings</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="ow-actions-row">
        <button type="button" class="ow-btn-primary" data-ref="deploy-btn">DEPLOY OVERWATCH</button>
      </div>
    `;
    this.startBackdrop.appendChild(startCard);
    this.parent.appendChild(this.startBackdrop);

    // Build 4 Scenario Cards
    const scenarioGrid = startCard.querySelector('[data-ref="scenario-grid"]') as HTMLDivElement;
    for (const id of SCENARIO_ORDER) {
      const sc = SCENARIOS[id];
      const accent = SCENARIO_ACCENT[id];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ow-select-card';
      btn.dataset.scenario = id;
      btn.style.setProperty('--card-accent', accent);
      btn.innerHTML = `
        <div class="ow-card-top">
          <span class="ow-tier-pill">TIER ${ROMAN_TIER[sc.tier]} · ${sc.difficultyLabel.toUpperCase()}</span>
          <span class="ow-card-mult">${sc.scoreMultiplier.toFixed(2).replace(/\.00$/, '.0')}x PTS</span>
        </div>
        <div class="ow-card-name">${sc.name}</div>
        <div class="ow-card-meta">${sc.subtitle} · ${(sc.distance / 1000).toFixed(1)}km</div>
        <div class="ow-card-desc">${sc.description}</div>
      `;
      btn.addEventListener('click', () => this.applySettings({ scenario: id }));
      scenarioGrid.appendChild(btn);
      this.scenarioButtons.set(id, btn);
    }

    // Build 3 Rifle Cards
    const rifleGrid = startCard.querySelector('[data-ref="rifle-grid"]') as HTMLDivElement;
    for (const id of RIFLE_ORDER) {
      const r = RIFLES[id];
      const accent = RIFLE_ACCENT[id];
      const powerPct = Math.min(100, Math.round((r.damageMult / 2.2) * 100));
      const velPct = Math.min(100, Math.round((r.bulletVelocity / 960) * 100));
      const cadencePct = Math.min(100, Math.round(((1.1 - Math.min(1.0, r.cycleTime)) / 0.85) * 100));

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ow-select-card';
      btn.dataset.rifle = id;
      btn.style.setProperty('--card-accent', accent);
      btn.innerHTML = `
        <div class="ow-card-top">
          <span class="ow-tier-pill">${r.caliber.toUpperCase()}</span>
          <span class="ow-card-mult">${r.zoomMid}x / ${r.zoomHigh}x · ${r.magSize} RD ${r.semiAuto ? 'SEMI' : 'BOLT'}</span>
        </div>
        <div class="ow-card-name">${r.name}</div>
        <div class="ow-card-meta">${r.role} · ${r.maxRange}m MAX RANGE</div>
        <div class="ow-stat-bars">
          <div class="ow-stat-bar-row"><span>POWER</span><div class="ow-stat-bar-track"><div class="ow-stat-bar-fill" style="width:${powerPct}%"></div></div></div>
          <div class="ow-stat-bar-row"><span>VELOCITY</span><div class="ow-stat-bar-track"><div class="ow-stat-bar-fill" style="width:${velPct}%"></div></div></div>
          <div class="ow-stat-bar-row"><span>CADENCE</span><div class="ow-stat-bar-track"><div class="ow-stat-bar-fill" style="width:${cadencePct}%"></div></div></div>
        </div>
      `;
      btn.addEventListener('click', () => this.applySettings({ rifle: id }));
      rifleGrid.appendChild(btn);
      this.rifleButtons.set(id, btn);
    }

    this.startMuteBtn = startCard.querySelector('[data-ref="start-mute-btn"]') as HTMLButtonElement;
    this.startMuteBtn.addEventListener('click', () => {
      this.applySettings({ muted: !this.settings.muted });
    });

    this.startSensSlider = startCard.querySelector('[data-ref="start-sens"]') as HTMLInputElement;
    this.startSensVal = startCard.querySelector('[data-ref="start-sens-val"]') as HTMLSpanElement;
    this.startVolSlider = startCard.querySelector('[data-ref="start-vol"]') as HTMLInputElement;
    this.startVolVal = startCard.querySelector('[data-ref="start-vol-val"]') as HTMLSpanElement;
    this.scopeHoldBtn = startCard.querySelector('[data-ref="scope-hold"]') as HTMLButtonElement;
    this.scopeToggleBtn = startCard.querySelector('[data-ref="scope-toggle"]') as HTMLButtonElement;
    this.scopeHintEl = startCard.querySelector('[data-ref="scope-hint"]') as HTMLDivElement;
    this.diffStandardBtn = startCard.querySelector('[data-ref="diff-standard"]') as HTMLButtonElement;
    this.diffVeteranBtn = startCard.querySelector('[data-ref="diff-veteran"]') as HTMLButtonElement;
    this.diffHintEl = startCard.querySelector('[data-ref="diff-hint"]') as HTMLDivElement;

    this.deployBtn = startCard.querySelector('[data-ref="deploy-btn"]') as HTMLButtonElement;
    this.deployBtn.addEventListener('click', () => {
      this.callbacks.onDeploy({ ...this.settings });
    });

    this.startSensSlider.addEventListener('input', () => {
      this.applySettings({ sensitivity: parseFloat(this.startSensSlider.value) });
    });
    this.startVolSlider.addEventListener('input', () => {
      this.applySettings({ masterVolume: parseFloat(this.startVolSlider.value) });
    });
    this.scopeHoldBtn.addEventListener('click', () => this.applySettings({ scopeMode: 'hold' }));
    this.scopeToggleBtn.addEventListener('click', () => this.applySettings({ scopeMode: 'toggle' }));
    this.diffStandardBtn.addEventListener('click', () => this.applySettings({ difficulty: 'standard' }));
    this.diffVeteranBtn.addEventListener('click', () => this.applySettings({ difficulty: 'veteran' }));

    // ==================================================================
    // 2. PAUSE OVERLAY
    // ==================================================================
    this.pauseBackdrop = document.createElement('div');
    this.pauseBackdrop.className = 'ow-menu-backdrop';
    this.pauseBackdrop.dataset.screen = 'pause';

    const pauseCard = document.createElement('div');
    pauseCard.className = 'ow-menu-card is-compact';
    pauseCard.innerHTML = `
      <div class="ow-menu-header-row">
        <div>
          <div class="ow-menu-eyebrow">OVERWATCH SUSPENDED</div>
          <h2 class="ow-menu-title">MISSION PAUSED</h2>
        </div>
        <button type="button" class="ow-mute-btn" data-ref="pause-mute-btn" aria-label="Toggle Audio Mute"></button>
      </div>
      <div class="ow-menu-section" style="margin-top: 16px;">
        <div class="ow-section-heading">LIVE ADJUSTMENTS</div>

        <div class="ow-field">
          <div class="ow-field-row">
            <span class="ow-field-label">Mouse Sensitivity</span>
            <span class="ow-field-val" data-ref="pause-sens-val"></span>
          </div>
          <input type="range" class="ow-slider" data-ref="pause-sens" min="0.2" max="2.0" step="0.05" />
        </div>

        <div class="ow-field">
          <div class="ow-field-row">
            <span class="ow-field-label">Master Volume</span>
            <span class="ow-field-val" data-ref="pause-vol-val"></span>
          </div>
          <input type="range" class="ow-slider" data-ref="pause-vol" min="0" max="1" step="0.05" />
        </div>
      </div>

      <div class="ow-menu-section" style="margin-top: 12px;">
        <div class="ow-section-heading">CONTROLS</div>
        <table class="ow-controls-table">
          <tbody>
            <tr><td>LMB / SPACE</td><td>Fire Rifle</td></tr>
            <tr><td>SCROLL / RMB / Z / E / 1-3</td><td>Zoom 1x ↔ Mid ↔ High</td></tr>
            <tr><td>LEFT SHIFT</td><td>Hold Breath</td></tr>
            <tr><td>R / Q / P</td><td>Reload / Thermal / Pause</td></tr>
          </tbody>
        </table>
      </div>
      <div class="ow-actions-row">
        <button type="button" class="ow-btn-primary" data-ref="resume-btn">RESUME</button>
        <button type="button" class="ow-btn-secondary" data-ref="restart-btn">RESTART</button>
        <button type="button" class="ow-btn-secondary" data-ref="pause-loadout-btn">LOADOUT</button>
      </div>
    `;
    this.pauseBackdrop.appendChild(pauseCard);
    this.parent.appendChild(this.pauseBackdrop);

    this.pauseMuteBtn = pauseCard.querySelector('[data-ref="pause-mute-btn"]') as HTMLButtonElement;
    this.pauseMuteBtn.addEventListener('click', () => {
      this.applySettings({ muted: !this.settings.muted });
    });

    this.pauseSensSlider = pauseCard.querySelector('[data-ref="pause-sens"]') as HTMLInputElement;
    this.pauseSensVal = pauseCard.querySelector('[data-ref="pause-sens-val"]') as HTMLSpanElement;
    this.pauseVolSlider = pauseCard.querySelector('[data-ref="pause-vol"]') as HTMLInputElement;
    this.pauseVolVal = pauseCard.querySelector('[data-ref="pause-vol-val"]') as HTMLSpanElement;

    this.pauseSensSlider.addEventListener('input', () => {
      this.applySettings({ sensitivity: parseFloat(this.pauseSensSlider.value) });
    });
    this.pauseVolSlider.addEventListener('input', () => {
      this.applySettings({ masterVolume: parseFloat(this.pauseVolSlider.value) });
    });

    (pauseCard.querySelector('[data-ref="resume-btn"]') as HTMLButtonElement).addEventListener('click', () => {
      this.callbacks.onResume();
    });
    (pauseCard.querySelector('[data-ref="restart-btn"]') as HTMLButtonElement).addEventListener('click', () => {
      this.callbacks.onRestart();
    });
    (pauseCard.querySelector('[data-ref="pause-loadout-btn"]') as HTMLButtonElement).addEventListener('click', () => {
      this.showStartScreen();
    });

    // ==================================================================
    // 3. VICTORY / DEFEAT SUMMARY SCREEN
    // ==================================================================
    this.summaryBackdrop = document.createElement('div');
    this.summaryBackdrop.className = 'ow-menu-backdrop';
    this.summaryBackdrop.dataset.screen = 'summary';

    const summaryCard = document.createElement('div');
    summaryCard.className = 'ow-menu-card';
    summaryCard.style.maxWidth = '740px';
    summaryCard.innerHTML = `
      <div class="ow-menu-eyebrow" data-ref="summary-eyebrow">AFTER-ACTION TELEMETRY</div>
      <h2 class="ow-menu-title" data-ref="summary-title">CONVOY EXTRACTED</h2>
      <p class="ow-menu-subtitle" data-ref="summary-subtitle"></p>

      <div class="ow-stats-grid">
        <div class="ow-stat-box">
          <span class="ow-stat-label">Accuracy</span>
          <span class="ow-stat-value" data-ref="stat-accuracy">0%</span>
        </div>
        <div class="ow-stat-box">
          <span class="ow-stat-label">Weak-Point Kills</span>
          <span class="ow-stat-value" data-ref="stat-weakpoint">0</span>
        </div>
        <div class="ow-stat-box">
          <span class="ow-stat-label">Vehicles Destroyed</span>
          <span class="ow-stat-value" data-ref="stat-vehicles">0</span>
        </div>
        <div class="ow-stat-box">
          <span class="ow-stat-label">RPG Spotters Eliminated</span>
          <span class="ow-stat-value" data-ref="stat-spotters">0</span>
        </div>
        <div class="ow-stat-box">
          <span class="ow-stat-label">Convoy Survived</span>
          <span class="ow-stat-value" data-ref="stat-convoy">0 / 3</span>
        </div>
        <div class="ow-stat-box">
          <span class="ow-stat-label">Convoy Survival Bonus</span>
          <span class="ow-stat-value" data-ref="stat-bonus">+0</span>
        </div>
      </div>

      <div class="ow-final-score-banner">
        <span class="ow-final-score-label">FINAL MISSION SCORE</span>
        <span class="ow-final-score-val" data-ref="final-score">0</span>
      </div>

      <div class="ow-actions-row">
        <button type="button" class="ow-btn-primary" data-ref="next-op-btn" style="display: none;">NEXT OPERATION →</button>
        <button type="button" class="ow-btn-primary" data-ref="play-again-btn">PLAY AGAIN</button>
        <button type="button" class="ow-btn-secondary" data-ref="briefing-btn">CHANGE LOADOUT</button>
      </div>
    `;
    this.summaryBackdrop.appendChild(summaryCard);
    this.parent.appendChild(this.summaryBackdrop);

    this.summaryEyebrow = summaryCard.querySelector('[data-ref="summary-eyebrow"]') as HTMLDivElement;
    this.summaryTitle = summaryCard.querySelector('[data-ref="summary-title"]') as HTMLHeadingElement;
    this.summarySubtitle = summaryCard.querySelector('[data-ref="summary-subtitle"]') as HTMLParagraphElement;
    this.statAccuracyEl = summaryCard.querySelector('[data-ref="stat-accuracy"]') as HTMLSpanElement;
    this.statWeakpointEl = summaryCard.querySelector('[data-ref="stat-weakpoint"]') as HTMLSpanElement;
    this.statVehiclesEl = summaryCard.querySelector('[data-ref="stat-vehicles"]') as HTMLSpanElement;
    this.statSpottersEl = summaryCard.querySelector('[data-ref="stat-spotters"]') as HTMLSpanElement;
    this.statConvoyEl = summaryCard.querySelector('[data-ref="stat-convoy"]') as HTMLSpanElement;
    this.statBonusEl = summaryCard.querySelector('[data-ref="stat-bonus"]') as HTMLSpanElement;
    this.finalScoreEl = summaryCard.querySelector('[data-ref="final-score"]') as HTMLSpanElement;
    this.nextOpBtn = summaryCard.querySelector('[data-ref="next-op-btn"]') as HTMLButtonElement;

    this.nextOpBtn.addEventListener('click', () => {
      if (!this.nextScenarioId) return;
      const target = this.nextScenarioId;
      this.applySettings({ scenario: target });
      if (this.callbacks.onNextScenario) {
        this.callbacks.onNextScenario(target);
      } else {
        this.callbacks.onDeploy({ ...this.settings });
      }
    });

    (summaryCard.querySelector('[data-ref="play-again-btn"]') as HTMLButtonElement).addEventListener('click', () => {
      this.callbacks.onRestart();
    });
    (summaryCard.querySelector('[data-ref="briefing-btn"]') as HTMLButtonElement).addEventListener('click', () => {
      this.showStartScreen();
    });

    this.syncControlsFromSettings();
  }

  private applySettings(partial: Partial<GameSettings>): void {
    this.settings = {
      ...this.settings,
      ...partial,
      sensitivity: Math.max(0.2, Math.min(2.0, partial.sensitivity ?? this.settings.sensitivity)),
      masterVolume: Math.max(0, Math.min(1, partial.masterVolume ?? this.settings.masterVolume)),
    };
    this.syncControlsFromSettings();
    this.callbacks.onSettingsChange({ ...this.settings });
  }

  private syncControlsFromSettings(): void {
    const sensStr = this.settings.sensitivity.toFixed(2);
    const volPct = `${Math.round(this.settings.masterVolume * 100)}%`;

    this.startSensSlider.value = String(this.settings.sensitivity);
    this.startSensVal.textContent = `${sensStr}x`;
    this.pauseSensSlider.value = String(this.settings.sensitivity);
    this.pauseSensVal.textContent = `${sensStr}x`;

    this.startVolSlider.value = String(this.settings.masterVolume);
    this.startVolVal.textContent = volPct;
    this.pauseVolSlider.value = String(this.settings.masterVolume);
    this.pauseVolVal.textContent = volPct;

    const isMuted = Boolean(this.settings.muted);
    const muteHtml = isMuted
      ? `${SPEAKER_MUTED_SVG}<span>AUDIO: MUTED</span>`
      : `${SPEAKER_ON_SVG}<span>AUDIO: ON</span>`;
    this.startMuteBtn.classList.toggle('is-muted', isMuted);
    this.startMuteBtn.innerHTML = muteHtml;
    this.pauseMuteBtn.classList.toggle('is-muted', isMuted);
    this.pauseMuteBtn.innerHTML = muteHtml;

    for (const [id, btn] of this.scenarioButtons) {
      btn.classList.toggle('is-selected', id === this.settings.scenario);
    }
    for (const [id, btn] of this.rifleButtons) {
      btn.classList.toggle('is-selected', id === this.settings.rifle);
    }

    const activeScenario = SCENARIOS[this.settings.scenario] ?? SCENARIOS.canyon_dusk;
    const activeRifle = RIFLES[this.settings.rifle] ?? RIFLES.m24_tactical;
    this.deployBtn.textContent = `DEPLOY OVERWATCH — ${activeScenario.code} · ${activeRifle.name}`;

    this.updateToggleVisuals(this.settings.scopeMode, this.settings.difficulty);
  }

  private updateToggleVisuals(scopeMode: ScopeToggleMode, difficulty: DifficultyMode): void {
    this.scopeHoldBtn.classList.toggle('is-selected', scopeMode === 'hold');
    this.scopeToggleBtn.classList.toggle('is-selected', scopeMode === 'toggle');
    this.scopeHintEl.textContent =
      scopeMode === 'toggle'
        ? 'TOGGLE — Recommended for Mouse & Trackpad. Scroll wheel also steps 1x ↔ Mid ↔ High.'
        : 'HOLD — Hold RMB or Z/E to stay scoped; scroll wheel steps Mid ↔ High.';

    this.diffStandardBtn.classList.toggle('is-selected', difficulty === 'standard');
    this.diffVeteranBtn.classList.toggle('is-selected', difficulty === 'veteran');

    this.diffHintEl.textContent =
      difficulty === 'veteran'
        ? 'Pure mil-dot ballistics. No lead pip assist. All combat points earn a 1.5x Veteran multiplier.'
        : 'Includes dynamic ghost Lead Pip when holding breath (Shift) on moving vehicles.';
  }

  public getSettings(): GameSettings {
    return { ...this.settings };
  }

  public updateSettings(partial: Partial<GameSettings>): void {
    this.settings = { ...this.settings, ...partial };
    this.syncControlsFromSettings();
  }

  public showStartScreen(): void {
    this.syncControlsFromSettings();
    this.startBackdrop.classList.add('is-open');
    this.pauseBackdrop.classList.remove('is-open');
    this.summaryBackdrop.classList.remove('is-open');
  }

  public showPauseMenu(): void {
    this.syncControlsFromSettings();
    this.startBackdrop.classList.remove('is-open');
    this.pauseBackdrop.classList.add('is-open');
    this.summaryBackdrop.classList.remove('is-open');
  }

  public showSummary(stats: MissionStats): void {
    const accuracy =
      stats.shotsFired > 0 ? Math.round((stats.shotsHit / stats.shotsFired) * 100) : 0;

    const scenarioId = stats.scenario ?? this.settings.scenario;
    const rifleId = stats.rifle ?? this.settings.rifle;
    const sc = SCENARIOS[scenarioId] ?? SCENARIOS.canyon_dusk;
    const rifle = RIFLES[rifleId] ?? RIFLES.m24_tactical;

    this.summaryEyebrow.textContent = `${sc.name} // ${rifle.name} // ${
      stats.difficulty === 'veteran' ? 'VETERAN 1.5x' : 'STANDARD'
    }`;

    this.summaryTitle.textContent = stats.victory ? 'CONVOY EXTRACTED' : 'CONVOY DESTROYED';
    this.summaryTitle.classList.toggle('is-victory', stats.victory);
    this.summaryTitle.classList.toggle('is-defeat', !stats.victory);

    this.summarySubtitle.textContent = stats.victory
      ? `${stats.convoySurvived} of ${stats.totalConvoy} armored vehicles reached the extraction point in ${sc.subtitle}.`
      : `All allied convoy vehicles were lost in ${sc.subtitle}. Adjust loadout and prioritize RPG spotters.`;

    const totalKills = Math.max(stats.weakPointKills, stats.vehiclesDestroyed + stats.spottersEliminated);
    const totalVehicles = Math.max(stats.vehiclesDestroyed, stats.totalVehicles ?? stats.vehiclesDestroyed);
    const totalSpotters = Math.max(stats.spottersEliminated, stats.totalSpotters ?? stats.spottersEliminated);

    this.statAccuracyEl.textContent = `${accuracy}% (${stats.shotsHit}/${stats.shotsFired})`;
    this.statWeakpointEl.textContent = `${stats.weakPointKills} / ${totalKills}`;
    this.statVehiclesEl.textContent = `${stats.vehiclesDestroyed} / ${totalVehicles}`;
    this.statSpottersEl.textContent = `${stats.spottersEliminated} / ${totalSpotters}`;
    this.statConvoyEl.textContent = `${stats.convoySurvived} / ${stats.totalConvoy}`;
    this.statBonusEl.textContent = `+${Math.round(stats.survivalBonus).toLocaleString()}`;
    this.finalScoreEl.textContent = Math.round(stats.finalScore).toLocaleString();

    // Next Operation button on Victory when not on final tier
    const idx = SCENARIO_ORDER.indexOf(scenarioId);
    const nextId = idx >= 0 && idx + 1 < SCENARIO_ORDER.length ? SCENARIO_ORDER[idx + 1] : null;
    this.nextScenarioId = stats.victory ? nextId : null;
    if (this.nextScenarioId) {
      const nextSc = SCENARIOS[this.nextScenarioId];
      this.nextOpBtn.style.display = '';
      this.nextOpBtn.textContent = `NEXT: ${nextSc.code} →`;
    } else {
      this.nextOpBtn.style.display = 'none';
    }

    this.startBackdrop.classList.remove('is-open');
    this.pauseBackdrop.classList.remove('is-open');
    this.summaryBackdrop.classList.add('is-open');
  }

  public hideAll(): void {
    this.startBackdrop.classList.remove('is-open');
    this.pauseBackdrop.classList.remove('is-open');
    this.summaryBackdrop.classList.remove('is-open');
  }

  public setPhase(phase: GamePhase, stats?: MissionStats): void {
    if (phase === 'menu') {
      this.showStartScreen();
    } else if (phase === 'paused') {
      this.showPauseMenu();
    } else if (phase === 'victory' || phase === 'defeat') {
      if (stats) {
        this.showSummary(stats);
      } else {
        this.showSummary({
          shotsFired: 0,
          shotsHit: 0,
          weakPointKills: 0,
          vehiclesDestroyed: 0,
          spottersEliminated: 0,
          convoySurvived: 0,
          totalConvoy: 3,
          score: 0,
          survivalBonus: 0,
          finalScore: 0,
          difficulty: this.settings.difficulty,
          victory: phase === 'victory',
          scenario: this.settings.scenario,
          rifle: this.settings.rifle,
        });
      }
    } else {
      this.hideAll();
    }
  }

  public dispose(): void {
    this.startBackdrop.remove();
    this.pauseBackdrop.remove();
    this.summaryBackdrop.remove();
  }
}
