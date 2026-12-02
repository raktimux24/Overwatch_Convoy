import './styles.css';
import { BOLT_CYCLE_TIME, MAG_SIZE, THERMAL_COOLDOWN, THERMAL_DURATION } from '../config';
import type {
  ConvoyVehicleStatus,
  DifficultyMode,
  HitMarkerEvent,
  RifleConfig,
  ScenarioConfig,
  TelemetryState,
} from '../types';

const MAX_THREAT_CHEVRONS = 8;
const RETICLE_RING_RADIUS = 18;
const RETICLE_RING_CIRCUMFERENCE = 2 * Math.PI * RETICLE_RING_RADIUS;

const CASING_SVG = `
<svg viewBox="0 0 14 34" width="14" height="34" aria-hidden="true">
  <path d="M7 1 L10 9 L10.5 13 L11.5 15 L11.5 30 L10 31 L10 33 L4 33 L4 31 L2.5 30 L2.5 15 L3.5 13 L4 9 Z"
        fill="#f5a623" stroke="#78350f" stroke-width="0.8" />
  <path d="M7 1 L10 9 L4 9 Z" fill="#d97706" />
  <rect x="2.8" y="29.5" width="8.4" height="1.5" fill="#92400e" />
</svg>
`;

const VEHICLE_SVG_BY_ROLE: Record<ConvoyVehicleStatus['role'], string> = {
  vanguard: `<svg class="ow-convoy-svg" viewBox="0 0 24 14"><path d="M2 10 L4 5 L12 4 L19 6 L22 9 L22 11 L2 11 Z"/><circle cx="6" cy="11.5" r="2"/><circle cx="17.5" cy="11.5" r="2"/></svg>`,
  command: `<svg class="ow-convoy-svg" viewBox="0 0 24 14"><path d="M1 10 L1 3 L15 3 L17 5 L22 6 L23 10 Z"/><circle cx="5.5" cy="11.5" r="2"/><circle cx="12.5" cy="11.5" r="2"/><circle cx="19" cy="11.5" r="2"/></svg>`,
  rearguard: `<svg class="ow-convoy-svg" viewBox="0 0 24 14"><path d="M2 10 L3 5 L10 4 L15 5 L21 7 L22 10 Z"/><circle cx="6.5" cy="11.5" r="2"/><circle cx="17.5" cy="11.5" r="2"/></svg>`,
};

interface ConvoyCardNodes {
  card: HTMLDivElement;
  nameEl: HTMLSpanElement;
  pctEl: HTMLSpanElement;
  hpFill: HTMLDivElement;
  lastStatus: string;
  lastPct: number;
}

export class HUDController {
  private readonly parent: HTMLElement;
  private readonly layer: HTMLDivElement;
  private readonly thermalOverlay: HTMLDivElement;
  private readonly thermalBadge: HTMLDivElement;
  private readonly dilationOverlay: HTMLDivElement;

  // Top center
  private readonly opBadgeEl: HTMLSpanElement;
  private readonly distanceValueEl: HTMLSpanElement;
  private readonly progressFillEl: HTMLDivElement;
  private readonly convoyCards: ConvoyCardNodes[] = [];

  // Top right
  private readonly scoreValueEl: HTMLDivElement;
  private readonly comboPillEl: HTMLSpanElement;
  private readonly veteranBadgeEl: HTMLSpanElement;
  private readonly fpsReadoutEl: HTMLDivElement;
  private readonly threatBannerEl: HTMLDivElement;
  private readonly missileBannerEl: HTMLDivElement;

  // Bottom right
  private readonly ammoTitleEl: HTMLSpanElement;
  private readonly ammoCountEl: HTMLSpanElement;
  private readonly casingsRowEl: HTMLDivElement;
  private readonly casingSlots: HTMLDivElement[] = [];
  private readonly weaponStateEl: HTMLDivElement;
  private readonly reloadTrackEl: HTMLDivElement;
  private readonly reloadFillEl: HTMLDivElement;
  private readonly thermalStatusEl: HTMLSpanElement;
  private readonly thermalFillEl: HTMLDivElement;

  // Center elements
  private readonly unscopedReticle: HTMLDivElement;
  private readonly unscopedRingProgress: SVGCircleElement;
  private readonly hitmarkerEl: HTMLDivElement;
  private readonly killEdgeFlashEl: HTMLDivElement;
  private readonly calloutStack: HTMLDivElement;
  private readonly threatRing: HTMLDivElement;
  private readonly threatChevrons: HTMLDivElement[] = [];

  // Bottom-left quick-bar & pointer lock pill
  private readonly quickBarEl: HTMLDivElement;
  private readonly qbarFireEl: HTMLSpanElement;
  private readonly qbarZoomEl: HTMLSpanElement;
  private readonly qbarZoomLabelEl: HTMLSpanElement;
  private readonly qbarBreathEl: HTMLSpanElement;
  private readonly qbarReloadEl: HTMLSpanElement;
  private readonly qbarThermalEl: HTMLSpanElement;
  private readonly pointerPillEl: HTMLDivElement;

  // Cached values to avoid redundant DOM writes
  private isVisible = false;
  private pointerLocked = false;
  private activeCycleTime = BOLT_CYCLE_TIME;
  private activeSemiAuto = false;
  private boltStartMs = 0;
  private wasBoltCycling = false;
  private lastScore = -1;
  private lastComboText = '';
  private lastFps = -1;
  private lastDistText = '';
  private lastAmmo = -1;
  private lastMaxAmmo = MAG_SIZE;
  private lastWeaponState = '';
  private lastThermalText = '';
  private lastScenarioName = '';
  private lastRifleLabel = '';
  private lastZoomLabel = '';
  private lastRingOffsetStr = '';
  private lastProgressStr = '';
  private lastThermalStr = '';
  private lastThermalBadgeStr = '';
  private lastReloadStr = '';
  private hitMarkerTimer: number | null = null;
  private killFlashTimer: number | null = null;

  constructor(parent?: HTMLElement) {
    this.parent = parent ?? document.getElementById('hud-root') ?? document.body;

    // Thermal FLIR tint overlay
    this.thermalOverlay = document.createElement('div');
    this.thermalOverlay.className = 'ow-thermal-overlay';
    this.thermalBadge = document.createElement('div');
    this.thermalBadge.className = 'ow-thermal-badge';
    this.thermalBadge.textContent = 'FLIR THERMAL ACTIVE';
    this.thermalOverlay.appendChild(this.thermalBadge);
    this.parent.appendChild(this.thermalOverlay);

    // Time dilation subtle edge pulse
    this.dilationOverlay = document.createElement('div');
    this.dilationOverlay.className = 'ow-dilation-overlay';
    this.parent.appendChild(this.dilationOverlay);

    // Main HUD layer
    this.layer = document.createElement('div');
    this.layer.className = 'ow-hud-layer';

    // ------------------------------------------------------------------
    // TOP CENTER: Convoy Distance + 3 Allied Vehicle Integrity Cards
    // ------------------------------------------------------------------
    const topCenter = document.createElement('div');
    topCenter.className = 'ow-panel ow-hud-top-center';

    const distHeader = document.createElement('div');
    distHeader.className = 'ow-distance-header';
    this.opBadgeEl = document.createElement('span');
    this.opBadgeEl.className = 'ow-op-badge';
    this.opBadgeEl.textContent = 'OP-01 RED ROCK PASS';
    this.distanceValueEl = document.createElement('span');
    this.distanceValueEl.className = 'ow-distance-value';
    this.distanceValueEl.textContent = '0m / 3,000m';
    distHeader.append(this.opBadgeEl, this.distanceValueEl);

    const progressTrack = document.createElement('div');
    progressTrack.className = 'ow-progress-track';
    this.progressFillEl = document.createElement('div');
    this.progressFillEl.className = 'ow-progress-fill';
    progressTrack.appendChild(this.progressFillEl);

    const convoyRow = document.createElement('div');
    convoyRow.className = 'ow-convoy-row';

    const defaultRoles: Array<{ role: ConvoyVehicleStatus['role']; label: string }> = [
      { role: 'vanguard', label: 'VANGUARD' },
      { role: 'command', label: 'COMMAND RIG' },
      { role: 'rearguard', label: 'REAR GUARD' },
    ];

    for (const def of defaultRoles) {
      const card = document.createElement('div');
      card.className = 'ow-convoy-card status-ok';

      const cardTop = document.createElement('div');
      cardTop.className = 'ow-convoy-card-top';

      const iconWrap = document.createElement('div');
      iconWrap.className = 'ow-convoy-icon-wrap';
      iconWrap.innerHTML = VEHICLE_SVG_BY_ROLE[def.role];

      const nameEl = document.createElement('span');
      nameEl.className = 'ow-convoy-name';
      nameEl.textContent = def.label;
      iconWrap.appendChild(nameEl);

      const pctEl = document.createElement('span');
      pctEl.className = 'ow-convoy-pct';
      pctEl.textContent = '100%';

      cardTop.append(iconWrap, pctEl);

      const hpTrack = document.createElement('div');
      hpTrack.className = 'ow-hp-track';
      const hpFill = document.createElement('div');
      hpFill.className = 'ow-hp-fill';
      hpTrack.appendChild(hpFill);

      card.append(cardTop, hpTrack);
      convoyRow.appendChild(card);

      this.convoyCards.push({
        card,
        nameEl,
        pctEl,
        hpFill,
        lastStatus: 'status-ok',
        lastPct: 100,
      });
    }

    topCenter.append(distHeader, progressTrack, convoyRow);
    this.layer.appendChild(topCenter);

    // ------------------------------------------------------------------
    // TOP RIGHT: Score, Combo, Veteran Badge, FPS
    // ------------------------------------------------------------------
    const topRight = document.createElement('div');
    topRight.className = 'ow-panel ow-hud-top-right';

    const scoreLabel = document.createElement('div');
    scoreLabel.className = 'ow-score-label';
    scoreLabel.textContent = 'TACTICAL SCORE';

    this.scoreValueEl = document.createElement('div');
    this.scoreValueEl.className = 'ow-score-value';
    this.scoreValueEl.textContent = '0';

    const comboRow = document.createElement('div');
    comboRow.className = 'ow-combo-row';

    this.veteranBadgeEl = document.createElement('span');
    this.veteranBadgeEl.className = 'ow-veteran-badge';
    this.veteranBadgeEl.textContent = 'VETERAN 1.5x';

    this.comboPillEl = document.createElement('span');
    this.comboPillEl.className = 'ow-combo-pill is-base';
    this.comboPillEl.textContent = 'x1.0';

    comboRow.append(this.veteranBadgeEl, this.comboPillEl);

    this.fpsReadoutEl = document.createElement('div');
    this.fpsReadoutEl.className = 'ow-fps-readout';
    this.fpsReadoutEl.textContent = '60 FPS';

    topRight.append(scoreLabel, this.scoreValueEl, comboRow, this.fpsReadoutEl);
    this.layer.appendChild(topRight);

    // Threat lock banners (RPG + high-priority ATGM missile)
    this.threatBannerEl = document.createElement('div');
    this.threatBannerEl.className = 'ow-threat-banner';
    this.threatBannerEl.textContent = '▲ RPG LASER LOCK DETECTED';
    this.layer.appendChild(this.threatBannerEl);

    this.missileBannerEl = document.createElement('div');
    this.missileBannerEl.className = 'ow-missile-alert-banner';
    this.missileBannerEl.textContent = '⚠ INCOMING ATGM MISSILE — COUNTER-SNIPE OR SHOOT MISSILE!';
    this.layer.appendChild(this.missileBannerEl);

    // ------------------------------------------------------------------
    // BOTTOM RIGHT: Magazine Ammo Counter & Thermal Pulse Cooldown
    // ------------------------------------------------------------------
    const bottomRight = document.createElement('div');
    bottomRight.className = 'ow-panel ow-hud-bottom-right';

    const ammoHeader = document.createElement('div');
    ammoHeader.className = 'ow-ammo-header';
    this.ammoTitleEl = document.createElement('span');
    this.ammoTitleEl.className = 'ow-ammo-title';
    this.ammoTitleEl.textContent = 'M24 TACTICAL · .338';
    this.ammoCountEl = document.createElement('span');
    this.ammoCountEl.className = 'ow-ammo-count';
    this.ammoCountEl.textContent = `${MAG_SIZE}/${MAG_SIZE}`;
    ammoHeader.append(this.ammoTitleEl, this.ammoCountEl);

    this.casingsRowEl = document.createElement('div');
    this.casingsRowEl.className = 'ow-casings-row';
    this.rebuildCasings(MAG_SIZE);

    const weaponStatus = document.createElement('div');
    weaponStatus.className = 'ow-weapon-status';
    this.weaponStateEl = document.createElement('div');
    this.weaponStateEl.className = 'ow-weapon-state-label';
    this.weaponStateEl.textContent = 'CHAMBER READY';
    this.reloadTrackEl = document.createElement('div');
    this.reloadTrackEl.className = 'ow-reload-track';
    this.reloadFillEl = document.createElement('div');
    this.reloadFillEl.className = 'ow-reload-fill';
    this.reloadTrackEl.appendChild(this.reloadFillEl);
    weaponStatus.append(this.weaponStateEl, this.reloadTrackEl);

    const thermalSection = document.createElement('div');
    thermalSection.className = 'ow-thermal-section';
    const thermalHeader = document.createElement('div');
    thermalHeader.className = 'ow-thermal-header';
    const thermalLeft = document.createElement('span');
    thermalLeft.innerHTML = '<span class="ow-key-cap">Q</span>THERMAL PULSE';
    this.thermalStatusEl = document.createElement('span');
    this.thermalStatusEl.className = 'ow-thermal-status';
    this.thermalStatusEl.textContent = 'READY';
    thermalHeader.append(thermalLeft, this.thermalStatusEl);

    const thermalTrack = document.createElement('div');
    thermalTrack.className = 'ow-thermal-track';
    this.thermalFillEl = document.createElement('div');
    this.thermalFillEl.className = 'ow-thermal-fill';
    thermalTrack.appendChild(this.thermalFillEl);
    thermalSection.append(thermalHeader, thermalTrack);

    bottomRight.append(ammoHeader, this.casingsRowEl, weaponStatus, thermalSection);
    this.layer.appendChild(bottomRight);

    // ------------------------------------------------------------------
    // BOTTOM LEFT: Controls Quick-Bar & Non-Intrusive Pointer Lock Pill
    // ------------------------------------------------------------------
    this.quickBarEl = document.createElement('div');
    this.quickBarEl.className = 'ow-panel ow-controls-quickbar';

    const makeQBarItem = (keyText: string, labelText: string): HTMLSpanElement => {
      const item = document.createElement('span');
      item.className = 'ow-qbar-item';
      item.innerHTML = `<span class="ow-qbar-key">${keyText}</span><span>${labelText}</span>`;
      return item;
    };

    this.qbarFireEl = makeQBarItem('LMB / SPACE', 'FIRE');
    this.qbarZoomEl = makeQBarItem('RMB / Z / SCROLL', 'ZOOM 1x·4x·8x');
    this.qbarZoomLabelEl = this.qbarZoomEl.querySelector('span:last-child') as HTMLSpanElement;
    this.qbarBreathEl = makeQBarItem('SHIFT', 'BREATH');
    this.qbarReloadEl = makeQBarItem('R', 'RELOAD');
    this.qbarThermalEl = makeQBarItem('Q', 'THERMAL');

    this.quickBarEl.append(
      this.qbarFireEl,
      this.qbarZoomEl,
      this.qbarBreathEl,
      this.qbarReloadEl,
      this.qbarThermalEl
    );
    this.layer.appendChild(this.quickBarEl);

    this.pointerPillEl = document.createElement('div');
    this.pointerPillEl.className = 'ow-pointer-pill';
    this.pointerPillEl.textContent = 'CLICK TO LOCK AIM (OR USE MOUSE + SPACE)';
    this.layer.appendChild(this.pointerPillEl);

    // ------------------------------------------------------------------
    // CENTER: Unscoped Reticle (+ Chamber/Reload Ring), Hit-Marker, Callouts
    // ------------------------------------------------------------------
    this.unscopedReticle = document.createElement('div');
    this.unscopedReticle.className = 'ow-unscoped-reticle';
    this.unscopedReticle.innerHTML = `
      <svg viewBox="0 0 52 52" width="52" height="52">
        <circle class="ow-unscoped-ring-bg" cx="26" cy="26" r="${RETICLE_RING_RADIUS}" />
        <circle
          class="ow-unscoped-ring-progress"
          data-ref="ring-progress"
          cx="26"
          cy="26"
          r="${RETICLE_RING_RADIUS}"
          stroke-dasharray="${RETICLE_RING_CIRCUMFERENCE.toFixed(2)}"
          stroke-dashoffset="0"
          transform="rotate(-90 26 26)"
        />
        <line x1="26" y1="4" x2="26" y2="14" stroke="rgba(238,243,247,0.85)" stroke-width="1.5" />
        <line x1="26" y1="38" x2="26" y2="48" stroke="rgba(238,243,247,0.85)" stroke-width="1.5" />
        <line x1="4" y1="26" x2="14" y2="26" stroke="rgba(238,243,247,0.85)" stroke-width="1.5" />
        <line x1="38" y1="26" x2="48" y2="26" stroke="rgba(238,243,247,0.85)" stroke-width="1.5" />
        <circle cx="26" cy="26" r="2.2" fill="#f5a623" />
      </svg>
    `;
    this.unscopedRingProgress = this.unscopedReticle.querySelector(
      '[data-ref="ring-progress"]'
    ) as SVGCircleElement;
    this.layer.appendChild(this.unscopedReticle);

    this.hitmarkerEl = document.createElement('div');
    this.hitmarkerEl.className = 'ow-hitmarker';
    this.hitmarkerEl.innerHTML = `
      <svg viewBox="0 0 56 56" width="56" height="56">
        <polygon class="hm-burst" points="28,4 52,28 28,52 4,28" />
        <line class="hm-outer" x1="5" y1="5" x2="14" y2="14" />
        <line class="hm-outer" x1="51" y1="5" x2="42" y2="14" />
        <line class="hm-outer" x1="5" y1="51" x2="14" y2="42" />
        <line class="hm-outer" x1="51" y1="51" x2="42" y2="42" />
        <line class="hm-inner" x1="14" y1="14" x2="23" y2="23" />
        <line class="hm-inner" x1="42" y1="14" x2="33" y2="23" />
        <line class="hm-inner" x1="14" y1="42" x2="23" y2="33" />
        <line class="hm-inner" x1="42" y1="42" x2="33" y2="33" />
      </svg>
    `;
    this.layer.appendChild(this.hitmarkerEl);

    this.killEdgeFlashEl = document.createElement('div');
    this.killEdgeFlashEl.className = 'ow-kill-edge-flash';
    this.layer.appendChild(this.killEdgeFlashEl);

    this.calloutStack = document.createElement('div');
    this.calloutStack.className = 'ow-callout-stack';
    this.layer.appendChild(this.calloutStack);

    this.threatRing = document.createElement('div');
    this.threatRing.className = 'ow-threat-ring';
    for (let i = 0; i < MAX_THREAT_CHEVRONS; i++) {
      const chev = document.createElement('div');
      chev.className = 'ow-threat-chevron';
      chev.style.display = 'none';
      chev.innerHTML = `
        <svg viewBox="0 0 24 24" width="24" height="24">
          <polyline points="5,15 12,6 19,15" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="square" />
        </svg>
      `;
      this.threatRing.appendChild(chev);
      this.threatChevrons.push(chev);
    }
    this.layer.appendChild(this.threatRing);

    this.parent.appendChild(this.layer);
  }

  private rebuildCasings(count: number): void {
    const safeCount = Math.max(1, Math.min(12, Math.round(count)));
    this.casingsRowEl.replaceChildren();
    this.casingSlots.length = 0;
    this.casingsRowEl.classList.toggle('is-compact', safeCount > 6);
    for (let i = 0; i < safeCount; i++) {
      const slot = document.createElement('div');
      slot.className = 'ow-casing-slot';
      slot.innerHTML = CASING_SVG;
      this.casingsRowEl.appendChild(slot);
      this.casingSlots.push(slot);
    }
  }

  public setRifle(rifle: RifleConfig): void {
    this.activeCycleTime = rifle.cycleTime;
    this.activeSemiAuto = rifle.semiAuto;
    const label = `${rifle.name} · ${rifle.caliber.toUpperCase()}`;
    if (label !== this.lastRifleLabel) {
      this.lastRifleLabel = label;
      this.ammoTitleEl.textContent = label;
    }
    if (rifle.magSize !== this.casingSlots.length) {
      this.rebuildCasings(rifle.magSize);
      this.lastMaxAmmo = rifle.magSize;
      this.lastAmmo = -1;
    }
    const zoomLabel = `ZOOM 1x·${rifle.zoomMid}x·${rifle.zoomHigh}x`;
    if (zoomLabel !== this.lastZoomLabel) {
      this.lastZoomLabel = zoomLabel;
      this.qbarZoomLabelEl.textContent = zoomLabel;
    }
  }

  public setScenario(scenario: ScenarioConfig): void {
    if (scenario.name !== this.lastScenarioName) {
      this.lastScenarioName = scenario.name;
      this.opBadgeEl.textContent = scenario.name;
    }
  }

  public setDifficulty(mode: DifficultyMode): void {
    this.veteranBadgeEl.classList.toggle('is-visible', mode === 'veteran');
  }

  public setPointerLocked(locked: boolean): void {
    this.pointerLocked = locked;
    this.pointerPillEl.classList.toggle('is-visible', this.isVisible && !locked);
  }

  public setVisible(visible: boolean): void {
    if (this.isVisible !== visible) {
      this.isVisible = visible;
      this.layer.classList.toggle('is-visible', visible);
      this.pointerPillEl.classList.toggle('is-visible', visible && !this.pointerLocked);
    }
  }

  public update(state: TelemetryState): void {
    const playing = state.phase === 'playing';
    this.setVisible(playing);

    // Thermal & Time-dilation screen overlays
    this.thermalOverlay.classList.toggle('is-active', playing && state.thermalActive);
    if (playing && state.thermalActive) {
      const badgeStr = `FLIR THERMAL  ${state.thermalRemaining.toFixed(1)}s`;
      if (badgeStr !== this.lastThermalBadgeStr) {
        this.lastThermalBadgeStr = badgeStr;
        this.thermalBadge.textContent = badgeStr;
      }
    }
    this.dilationOverlay.classList.toggle('is-active', playing && state.timeDilationActive);

    if (!playing) {
      return;
    }

    // Unscoped reticle hidden while scoped + integrated chamber/reload progress ring
    this.unscopedReticle.classList.toggle('is-hidden', state.scoped);

    if (state.boltCycling && !this.wasBoltCycling) {
      this.boltStartMs = performance.now();
    }
    this.wasBoltCycling = state.boltCycling;

    let ringRatio = 1;
    if (state.reloading) {
      ringRatio = Math.max(0, Math.min(1, state.reloadProgress));
    } else if (state.boltCycling) {
      const elapsedSec = (performance.now() - this.boltStartMs) / 1000;
      ringRatio = Math.max(0, Math.min(1, elapsedSec / Math.max(0.1, this.activeCycleTime)));
    } else if (state.ammo === 0) {
      ringRatio = 0;
    }

    this.unscopedReticle.classList.toggle('is-bolt', state.boltCycling && !state.reloading);
    this.unscopedReticle.classList.toggle('is-reload', state.reloading || state.ammo === 0);
    const ringOffsetStr = (RETICLE_RING_CIRCUMFERENCE * (1 - ringRatio)).toFixed(2);
    if (ringOffsetStr !== this.lastRingOffsetStr) {
      this.lastRingOffsetStr = ringOffsetStr;
      this.unscopedRingProgress.setAttribute('stroke-dashoffset', ringOffsetStr);
    }

    // Sync optional scenario/rifle/zoom telemetry fields
    if (state.scenarioName && state.scenarioName !== this.lastScenarioName) {
      this.lastScenarioName = state.scenarioName;
      this.opBadgeEl.textContent = state.scenarioName;
    }
    if (state.rifleName && !this.lastRifleLabel.startsWith(state.rifleName)) {
      this.lastRifleLabel = state.rifleName;
      this.ammoTitleEl.textContent = state.rifleName;
    }
    if (state.zoomMid && state.zoomHigh) {
      const zLabel = `ZOOM 1x·${state.zoomMid}x·${state.zoomHigh}x`;
      if (zLabel !== this.lastZoomLabel) {
        this.lastZoomLabel = zLabel;
        this.qbarZoomLabelEl.textContent = zLabel;
      }
    }

    // Controls Quick-Bar active highlights
    this.qbarZoomEl.classList.toggle('is-active', state.scoped);
    this.qbarBreathEl.classList.toggle('is-active', state.holdingBreath && !state.breathExhausted);
    this.qbarBreathEl.classList.toggle('is-warn', state.breathExhausted);
    this.qbarReloadEl.classList.toggle('is-warn', state.reloading || state.ammo === 0);
    this.qbarThermalEl.classList.toggle('is-active', state.thermalActive);
    this.qbarFireEl.classList.toggle('is-active', !state.reloading && !state.boltCycling && state.ammo > 0);

    // Convoy distance progress
    const dist = Math.max(0, Math.min(state.totalDistance, state.distance));
    const distRatio = state.totalDistance > 0 ? dist / state.totalDistance : 0;
    const progressStr = `scaleX(${distRatio.toFixed(4)})`;
    if (progressStr !== this.lastProgressStr) {
      this.lastProgressStr = progressStr;
      this.progressFillEl.style.transform = progressStr;
    }

    const distText = `${Math.round(dist).toLocaleString()}m / ${Math.round(state.totalDistance).toLocaleString()}m`;
    if (distText !== this.lastDistText) {
      this.lastDistText = distText;
      this.distanceValueEl.textContent = distText;
    }

    // Convoy vehicles (3 slots)
    for (let i = 0; i < this.convoyCards.length; i++) {
      const node = this.convoyCards[i];
      const v = state.convoy[i];
      if (!v) continue;

      const hpRatio = v.maxHp > 0 ? Math.max(0, Math.min(1, v.hp / v.maxHp)) : 0;
      const pct = Math.round(hpRatio * 100);

      let statusClass = 'status-ok';
      if (!v.alive || hpRatio <= 0) {
        statusClass = 'status-dead';
      } else if (hpRatio <= 0.35) {
        statusClass = 'status-crit';
      } else if (hpRatio <= 0.65) {
        statusClass = 'status-warn';
      }

      if (statusClass !== node.lastStatus) {
        node.card.classList.remove('status-ok', 'status-warn', 'status-crit', 'status-dead');
        node.card.classList.add(statusClass);
        node.lastStatus = statusClass;
      }

      if (pct !== node.lastPct) {
        node.lastPct = pct;
        node.pctEl.textContent = v.alive ? `${pct}%` : 'LOST';
        node.hpFill.style.transform = `scaleX(${hpRatio.toFixed(3)})`;
      }

      if (v.name && node.nameEl.textContent !== v.name.toUpperCase()) {
        node.nameEl.textContent = v.name.toUpperCase();
      }
    }

    // Score & Combo
    const roundedScore = Math.round(state.score);
    if (roundedScore !== this.lastScore) {
      this.lastScore = roundedScore;
      this.scoreValueEl.textContent = roundedScore.toLocaleString();
    }

    const clampedCombo = Math.max(1.0, Math.min(5.0, state.combo));
    const comboText = `x${clampedCombo.toFixed(1)}`;
    if (comboText !== this.lastComboText) {
      this.lastComboText = comboText;
      this.comboPillEl.textContent = comboText;
      this.comboPillEl.classList.toggle('is-base', clampedCombo <= 1.01);
    }

    // FPS
    const fpsInt = Math.round(state.fps);
    if (fpsInt !== this.lastFps) {
      this.lastFps = fpsInt;
      this.fpsReadoutEl.textContent = `${fpsInt} FPS`;
    }

    // Magazine Ammo & Dynamic Casings (4, 5, or 10 rounds)
    if (state.maxAmmo !== this.casingSlots.length) {
      this.rebuildCasings(state.maxAmmo);
      this.lastMaxAmmo = state.maxAmmo;
      this.lastAmmo = -1;
    }

    if (state.ammo !== this.lastAmmo || state.maxAmmo !== this.lastMaxAmmo) {
      this.lastAmmo = state.ammo;
      this.lastMaxAmmo = state.maxAmmo;
      this.ammoCountEl.textContent = `${state.ammo}/${state.maxAmmo}`;
      this.ammoCountEl.classList.toggle('is-low', state.ammo <= 1);

      for (let i = 0; i < this.casingSlots.length; i++) {
        this.casingSlots[i].classList.toggle('is-spent', i >= state.ammo);
      }
    }

    // Reload / Bolt-cycle status
    let weaponStateKey = 'ready';
    if (state.reloading) {
      weaponStateKey = 'reloading';
    } else if (state.boltCycling) {
      weaponStateKey = 'bolt';
    } else if (state.ammo === 0) {
      weaponStateKey = 'empty';
    }

    if (weaponStateKey !== this.lastWeaponState) {
      this.lastWeaponState = weaponStateKey;
      this.weaponStateEl.classList.toggle('is-bolt', weaponStateKey === 'bolt');
      this.weaponStateEl.classList.toggle('is-reload', weaponStateKey === 'reloading' || weaponStateKey === 'empty');
      this.reloadTrackEl.classList.toggle('is-visible', weaponStateKey === 'reloading');

      if (weaponStateKey === 'reloading') {
        this.weaponStateEl.textContent = 'RELOADING MAGAZINE...';
      } else if (weaponStateKey === 'bolt') {
        this.weaponStateEl.textContent = this.activeSemiAuto ? 'CHAMBERING...' : 'CYCLING BOLT...';
      } else if (weaponStateKey === 'empty') {
        this.weaponStateEl.textContent = 'MAGAZINE EMPTY [R]';
      } else {
        this.weaponStateEl.textContent = 'CHAMBER READY';
      }
    }

    if (state.reloading) {
      const p = Math.max(0, Math.min(1, state.reloadProgress));
      const reloadStr = `scaleX(${p.toFixed(3)})`;
      if (reloadStr !== this.lastReloadStr) {
        this.lastReloadStr = reloadStr;
        this.reloadFillEl.style.transform = reloadStr;
      }
    }

    // Thermal Pulse Bar
    let thermalText = 'READY';
    let thermalRatio = 1;
    this.thermalStatusEl.classList.toggle('is-active', state.thermalActive);
    this.thermalStatusEl.classList.toggle('is-cooldown', !state.thermalActive && state.thermalCooldown > 0.05);
    this.thermalFillEl.classList.toggle('is-active', state.thermalActive);
    this.thermalFillEl.classList.toggle('is-cooldown', !state.thermalActive && state.thermalCooldown > 0.05);

    if (state.thermalActive) {
      thermalRatio = Math.max(0, Math.min(1, state.thermalRemaining / THERMAL_DURATION));
      thermalText = `ACTIVE ${state.thermalRemaining.toFixed(1)}s`;
    } else if (state.thermalCooldown > 0.05) {
      thermalRatio = Math.max(0, Math.min(1, 1 - state.thermalCooldown / THERMAL_COOLDOWN));
      thermalText = `RECHARGE ${Math.ceil(state.thermalCooldown)}s`;
    }

    if (thermalText !== this.lastThermalText) {
      this.lastThermalText = thermalText;
      this.thermalStatusEl.textContent = thermalText;
    }
    const thermalStr = `scaleX(${thermalRatio.toFixed(3)})`;
    if (thermalStr !== this.lastThermalStr) {
      this.lastThermalStr = thermalStr;
      this.thermalFillEl.style.transform = thermalStr;
    }

    // Threat Directional Chevrons
    let hasRpgLock = false;
    let hasMissileLock = false;
    const radiusPx = Math.min(window.innerWidth, window.innerHeight) * 0.28;
    const threatCount = Math.min(state.threats.length, MAX_THREAT_CHEVRONS);

    for (let i = 0; i < MAX_THREAT_CHEVRONS; i++) {
      const chev = this.threatChevrons[i];
      if (i < threatCount) {
        const t = state.threats[i];
        if (t.type === 'rpg') {
          hasRpgLock = true;
        } else if (t.type === 'missile') {
          hasMissileLock = true;
        }
        const x = Math.sin(t.angleRad) * radiusPx;
        const y = -Math.cos(t.angleRad) * radiusPx;
        const deg = (t.angleRad * 180) / Math.PI;
        chev.style.display = 'flex';
        chev.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) rotate(${deg.toFixed(1)}deg)`;
        chev.style.opacity = String(Math.max(0.45, Math.min(1, 0.45 + t.urgency * 0.55)));
        chev.classList.toggle('is-missile', t.type === 'missile');
        chev.classList.toggle('is-rammer', t.type !== 'rpg' && t.type !== 'missile');
      } else {
        if (chev.style.display !== 'none') {
          chev.style.display = 'none';
        }
      }
    }

    this.threatBannerEl.classList.toggle('is-active', hasRpgLock && !hasMissileLock);
    this.missileBannerEl.classList.toggle('is-active', hasMissileLock);
  }

  public triggerHitMarker(evt: HitMarkerEvent): void {
    const isKill = evt.kind === 'kill';
    const isWeakpoint = evt.kind === 'weakpoint';
    const flashClass = isKill
      ? 'is-flash-kill'
      : isWeakpoint
        ? 'is-flash-weakpoint'
        : 'is-flash-chassis';

    // Restart CSS hit-marker animation cleanly
    this.hitmarkerEl.classList.remove('is-flash-chassis', 'is-flash-weakpoint', 'is-flash-kill');
    void this.hitmarkerEl.offsetWidth;
    this.hitmarkerEl.classList.add(flashClass);

    if (this.hitMarkerTimer !== null) {
      window.clearTimeout(this.hitMarkerTimer);
    }
    this.hitMarkerTimer = window.setTimeout(() => {
      this.hitmarkerEl.classList.remove('is-flash-chassis', 'is-flash-weakpoint', 'is-flash-kill');
      this.hitMarkerTimer = null;
    }, isKill ? 500 : 380);

    // Brief screen-edge confirmation flash on vehicle kill
    if (isKill) {
      this.killEdgeFlashEl.classList.remove('is-flashing');
      void this.killEdgeFlashEl.offsetWidth;
      this.killEdgeFlashEl.classList.add('is-flashing');

      if (this.killFlashTimer !== null) {
        window.clearTimeout(this.killFlashTimer);
      }
      this.killFlashTimer = window.setTimeout(() => {
        this.killEdgeFlashEl.classList.remove('is-flashing');
        this.killFlashTimer = null;
      }, 440);
    }

    // Floating callout / kill banner
    if (evt.label || (evt.points && evt.points > 0) || isKill || isWeakpoint) {
      const item = document.createElement('div');
      const tierClass = isKill ? ' is-kill' : isWeakpoint ? ' is-weakpoint' : '';
      item.className = `ow-callout-item${tierClass}`;

      const labelSpan = document.createElement('span');
      labelSpan.textContent =
        evt.label ?? (isKill ? 'TARGET DESTROYED' : isWeakpoint ? 'WEAK-POINT CRIT' : 'ARMOR HIT');
      item.appendChild(labelSpan);

      if (evt.points && evt.points > 0) {
        const ptsSpan = document.createElement('span');
        ptsSpan.className = 'ow-callout-points';
        ptsSpan.textContent = `+${Math.round(evt.points)}`;
        item.appendChild(ptsSpan);
      }

      // Limit stack size to prevent clutter
      while (this.calloutStack.childElementCount >= 4) {
        this.calloutStack.firstElementChild?.remove();
      }
      this.calloutStack.appendChild(item);

      window.setTimeout(() => {
        item.remove();
      }, isKill ? 1480 : 1220);
    }
  }

  public reset(): void {
    this.calloutStack.replaceChildren();
    this.hitmarkerEl.classList.remove('is-flash-chassis', 'is-flash-weakpoint', 'is-flash-kill');
    this.killEdgeFlashEl.classList.remove('is-flashing');
    this.threatBannerEl.classList.remove('is-active');
    this.missileBannerEl.classList.remove('is-active');
    this.thermalOverlay.classList.remove('is-active');
    this.dilationOverlay.classList.remove('is-active');
    for (const chev of this.threatChevrons) {
      chev.style.display = 'none';
    }
  }

  public dispose(): void {
    if (this.hitMarkerTimer !== null) {
      window.clearTimeout(this.hitMarkerTimer);
    }
    if (this.killFlashTimer !== null) {
      window.clearTimeout(this.killFlashTimer);
    }
    this.layer.remove();
    this.thermalOverlay.remove();
    this.dilationOverlay.remove();
  }
}
