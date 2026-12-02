import './styles.css';
import {
  BOLT_CYCLE_TIME,
  BULLET_VELOCITY,
  FOV_ZOOM_4X,
  FOV_ZOOM_8X,
  GRAVITY,
} from '../config';
import type { RifleConfig, ScenarioId, TelemetryState } from '../types';

const SVG_NS = 'http://www.w3.org/2000/svg';
const VIEW_H = 1000;
const OPTIC_RADIUS = 435;
const BREATH_ARC_RADIUS = 132;
const BREATH_ARC_CIRCUMFERENCE = 2 * Math.PI * BREATH_ARC_RADIUS;

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {}
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

/**
 * Compute vertical offset in SVG units (where viewport height = VIEW_H)
 * for a bullet drop at `distanceMeters` under the active vertical FOV and rifle ballistics.
 */
function computeDropOffsetUnits(
  distanceMeters: number,
  fovDeg: number,
  bulletVelocity: number,
  gravity: number
): number {
  const flightTime = distanceMeters / Math.max(100, bulletVelocity);
  const dropMeters = 0.5 * gravity * flightTime * flightTime;
  const dropAngleRad = Math.atan2(dropMeters, distanceMeters);
  const halfFovRad = ((fovDeg * Math.PI) / 180) * 0.5;
  return (Math.tan(dropAngleRad) / (2 * Math.tan(halfFovRad))) * VIEW_H;
}

interface DropTickElements {
  distance: number;
  line: SVGLineElement;
  dot: SVGCircleElement;
  label: SVGTextElement;
}

export class ScopeOverlay {
  private readonly parent: HTMLElement;
  private readonly root: HTMLDivElement;
  private readonly shakeWrap: HTMLDivElement;
  private readonly svg: SVGSVGElement;
  private readonly vignetteRect: SVGRectElement;
  private readonly maskHole: SVGCircleElement;
  private readonly maskBg: SVGRectElement;
  private readonly centerGroup: SVGGElement;
  private readonly breathArc: SVGCircleElement;
  private readonly breathTrack: SVGCircleElement;
  private readonly rangefinderEl: HTMLDivElement;
  private readonly zoomPill1x: HTMLDivElement;
  private readonly zoomPill4x: HTMLDivElement;
  private readonly zoomPill8x: HTMLDivElement;
  private readonly breathLabelEl: HTMLDivElement;
  private readonly chamberStatusEl: HTMLDivElement;
  private readonly chamberLabelEl: HTMLDivElement;
  private readonly chamberFillEl: HTMLDivElement;
  private readonly nvgBadgeEl: HTMLDivElement;
  private readonly breathVignetteEl: HTMLDivElement;
  private readonly leadPipEl: HTMLDivElement;
  private readonly leadPipDistEl: HTMLDivElement;

  private readonly dropTicks: DropTickElements[] = [];
  private readonly windageGroup: SVGGElement;

  private currentZoom: 1 | 4 | 8 = 4;
  private isScoped = false;
  private activeVelocity = BULLET_VELOCITY;
  private activeGravity = GRAVITY;
  private activeFovMid = FOV_ZOOM_4X;
  private activeFovHigh = FOV_ZOOM_8X;
  private activeZoomMid = 4;
  private activeZoomHigh = 8;
  private activeCycleTime = BOLT_CYCLE_TIME;
  private boltStartMs = 0;
  private wasBoltCycling = false;
  private lastRangeText = '';
  private lastZoomLevel: 1 | 4 | 8 = 4;
  private lastBreathState = '';

  private readonly onResizeBound: () => void;

  constructor(parent?: HTMLElement) {
    this.parent = parent ?? document.getElementById('hud-root') ?? document.body;

    // Breath-hold peripheral vignette
    this.breathVignetteEl = document.createElement('div');
    this.breathVignetteEl.className = 'ow-breath-vignette';
    this.parent.appendChild(this.breathVignetteEl);

    // Lead pip (screen-space positioned diamond in Standard Mode)
    this.leadPipEl = document.createElement('div');
    this.leadPipEl.className = 'ow-lead-pip';
    this.leadPipEl.innerHTML = `
      <svg viewBox="0 0 26 26" width="26" height="26">
        <polygon points="13,2 24,13 13,24 2,13" fill="rgba(56, 189, 248, 0.14)" stroke="#38bdf8" stroke-width="1.8" />
        <circle cx="13" cy="13" r="2" fill="#38bdf8" />
      </svg>
    `;
    this.leadPipDistEl = document.createElement('div');
    this.leadPipDistEl.className = 'ow-lead-pip-dist';
    this.leadPipEl.appendChild(this.leadPipDistEl);
    this.parent.appendChild(this.leadPipEl);

    // Main scope overlay root
    this.root = document.createElement('div');
    this.root.className = 'ow-scope-root';

    this.shakeWrap = document.createElement('div');
    this.shakeWrap.className = 'ow-scope-shake';
    this.root.appendChild(this.shakeWrap);

    // Full-screen crisp SVG Mil-Dot Reticle
    this.svg = createSvgEl('svg', {
      class: 'ow-scope-svg',
      preserveAspectRatio: 'xMidYMid slice',
    });

    const defs = createSvgEl('defs');

    // Mask for circular optic cutout
    const mask = createSvgEl('mask', { id: 'ow-optic-mask' });
    this.maskBg = createSvgEl('rect', { x: 0, y: 0, width: 1778, height: VIEW_H, fill: '#ffffff' });
    this.maskHole = createSvgEl('circle', { cx: 889, cy: VIEW_H / 2, r: OPTIC_RADIUS, fill: '#000000' });
    mask.appendChild(this.maskBg);
    mask.appendChild(this.maskHole);
    defs.appendChild(mask);

    // Subtle darkened peripheral lens vignette inside the optic circle
    const lensGrad = createSvgEl('radialGradient', {
      id: 'ow-lens-vignette',
      cx: '50%',
      cy: '50%',
      r: '50%',
    });
    lensGrad.appendChild(createSvgEl('stop', { offset: '62%', 'stop-color': '#000000', 'stop-opacity': '0' }));
    lensGrad.appendChild(createSvgEl('stop', { offset: '88%', 'stop-color': '#04080d', 'stop-opacity': '0.32' }));
    lensGrad.appendChild(createSvgEl('stop', { offset: '100%', 'stop-color': '#020406', 'stop-opacity': '0.9' }));
    defs.appendChild(lensGrad);

    // Subtle realistic optic glass reflection sheen
    const glassSheen = createSvgEl('linearGradient', {
      id: 'ow-glass-sheen',
      x1: '14%',
      y1: '10%',
      x2: '86%',
      y2: '90%',
    });
    glassSheen.appendChild(createSvgEl('stop', { offset: '0%', 'stop-color': '#bae6fd', 'stop-opacity': '0.075' }));
    glassSheen.appendChild(createSvgEl('stop', { offset: '26%', 'stop-color': '#ffffff', 'stop-opacity': '0.02' }));
    glassSheen.appendChild(createSvgEl('stop', { offset: '52%', 'stop-color': '#000000', 'stop-opacity': '0' }));
    glassSheen.appendChild(createSvgEl('stop', { offset: '82%', 'stop-color': '#f5a623', 'stop-opacity': '0.025' }));
    glassSheen.appendChild(createSvgEl('stop', { offset: '100%', 'stop-color': '#f5a623', 'stop-opacity': '0.06' }));
    defs.appendChild(glassSheen);

    // Illuminated center red dot glow filter
    const dotGlow = createSvgEl('filter', {
      id: 'ow-dot-glow',
      x: '-120%',
      y: '-120%',
      width: '340%',
      height: '340%',
    });
    dotGlow.appendChild(createSvgEl('feGaussianBlur', { stdDeviation: '2.2', result: 'blur' }));
    const merge = createSvgEl('feMerge');
    merge.appendChild(createSvgEl('feMergeNode', { in: 'blur' }));
    merge.appendChild(createSvgEl('feMergeNode', { in: 'SourceGraphic' }));
    dotGlow.appendChild(merge);
    defs.appendChild(dotGlow);

    this.svg.appendChild(defs);

    // Outer black optic surround (masked out in the center circle)
    this.vignetteRect = createSvgEl('rect', {
      x: 0,
      y: 0,
      width: 1778,
      height: VIEW_H,
      fill: 'rgba(3, 5, 8, 0.94)',
      mask: 'url(#ow-optic-mask)',
    });
    this.svg.appendChild(this.vignetteRect);

    // Centered coordinate group (translated to (cx, 500))
    this.centerGroup = createSvgEl('g');
    this.svg.appendChild(this.centerGroup);

    // Inner lens vignette + glass sheen + subtle chromatic aberration rim
    this.centerGroup.appendChild(
      createSvgEl('circle', {
        cx: 0,
        cy: 0,
        r: OPTIC_RADIUS,
        fill: 'url(#ow-lens-vignette)',
      })
    );
    this.centerGroup.appendChild(
      createSvgEl('circle', {
        cx: 0,
        cy: 0,
        r: OPTIC_RADIUS - 2,
        fill: 'url(#ow-glass-sheen)',
      })
    );
    this.centerGroup.appendChild(
      createSvgEl('circle', {
        cx: -2,
        cy: -1,
        r: OPTIC_RADIUS - 3,
        fill: 'none',
        stroke: 'rgba(56, 189, 248, 0.22)',
        'stroke-width': 2.2,
      })
    );
    this.centerGroup.appendChild(
      createSvgEl('circle', {
        cx: 2,
        cy: 1,
        r: OPTIC_RADIUS - 3,
        fill: 'none',
        stroke: 'rgba(245, 166, 35, 0.22)',
        'stroke-width': 2.2,
      })
    );
    this.centerGroup.appendChild(
      createSvgEl('circle', {
        cx: 0,
        cy: 0,
        r: OPTIC_RADIUS,
        fill: 'none',
        stroke: 'rgba(245, 166, 35, 0.42)',
        'stroke-width': 2,
      })
    );
    this.centerGroup.appendChild(
      createSvgEl('circle', {
        cx: 0,
        cy: 0,
        r: OPTIC_RADIUS - 9,
        fill: 'none',
        stroke: 'rgba(255, 255, 255, 0.08)',
        'stroke-width': 1,
      })
    );

    // Cool phosphor-cyan low-light night-optic clarity ring + subtle tint (OP-03 Nightfall Corridor)
    const nvgLayer = createSvgEl('g', { class: 'ow-scope-nvg-layer' });
    nvgLayer.appendChild(
      createSvgEl('circle', {
        cx: 0,
        cy: 0,
        r: OPTIC_RADIUS - 2,
        fill: 'rgba(14, 165, 233, 0.065)',
      })
    );
    nvgLayer.appendChild(
      createSvgEl('circle', {
        cx: 0,
        cy: 0,
        r: OPTIC_RADIUS - 6,
        fill: 'none',
        stroke: 'rgba(56, 189, 248, 0.55)',
        'stroke-width': 2.4,
      })
    );
    nvgLayer.appendChild(
      createSvgEl('circle', {
        cx: 0,
        cy: 0,
        r: 170,
        fill: 'none',
        stroke: 'rgba(125, 211, 252, 0.22)',
        'stroke-width': 1,
        'stroke-dasharray': '8 6',
      })
    );
    this.centerGroup.appendChild(nvgLayer);

    // Heavy outer duplex crosshair posts
    const postStroke = 'rgba(10, 14, 18, 0.92)';
    const fineStroke = 'rgba(235, 245, 250, 0.86)';
    const postLines: Array<[number, number, number, number]> = [
      [-OPTIC_RADIUS, 0, -185, 0],
      [185, 0, OPTIC_RADIUS, 0],
      [0, -OPTIC_RADIUS, 0, -185],
      [0, 215, 0, OPTIC_RADIUS],
    ];
    for (const [x1, y1, x2, y2] of postLines) {
      this.centerGroup.appendChild(
        createSvgEl('line', {
          x1,
          y1,
          x2,
          y2,
          stroke: postStroke,
          'stroke-width': 4.5,
        })
      );
      this.centerGroup.appendChild(
        createSvgEl('line', {
          x1,
          y1,
          x2,
          y2,
          stroke: 'rgba(245, 166, 35, 0.28)',
          'stroke-width': 1,
        })
      );
    }

    // Precision inner crosshairs
    this.centerGroup.appendChild(
      createSvgEl('line', { x1: -185, y1: 0, x2: -6, y2: 0, stroke: fineStroke, 'stroke-width': 1.25 })
    );
    this.centerGroup.appendChild(
      createSvgEl('line', { x1: 6, y1: 0, x2: 185, y2: 0, stroke: fineStroke, 'stroke-width': 1.25 })
    );
    this.centerGroup.appendChild(
      createSvgEl('line', { x1: 0, y1: -185, x2: 0, y2: -6, stroke: fineStroke, 'stroke-width': 1.25 })
    );
    this.centerGroup.appendChild(
      createSvgEl('line', { x1: 0, y1: 6, x2: 0, y2: 215, stroke: fineStroke, 'stroke-width': 1.25 })
    );

    // Center illuminated aiming dot with subtle glow
    this.centerGroup.appendChild(
      createSvgEl('circle', {
        cx: 0,
        cy: 0,
        r: 2.4,
        fill: '#ff3b30',
        filter: 'url(#ow-dot-glow)',
      })
    );

    // Horizontal windage / lead stadia group
    this.windageGroup = createSvgEl('g');
    this.centerGroup.appendChild(this.windageGroup);

    // Elevation drop ticks (100m, 200m, 300m, 500m) calibrated to active rifle ballistics
    for (const dist of [100, 200, 300, 500]) {
      const line = createSvgEl('line', {
        x1: -14,
        y1: 0,
        x2: 14,
        y2: 0,
        stroke: '#f5a623',
        'stroke-width': 1.5,
      });
      const dot = createSvgEl('circle', {
        cx: 0,
        cy: 0,
        r: 2.2,
        fill: '#f5a623',
      });
      const label = createSvgEl('text', {
        x: 22,
        y: 3.5,
        fill: 'rgba(245, 166, 35, 0.92)',
        'font-size': 11,
        'font-family': 'ui-monospace, Menlo, Consolas, monospace',
        'font-weight': 700,
      });
      label.textContent = `${dist}m`;
      this.centerGroup.appendChild(line);
      this.centerGroup.appendChild(dot);
      this.centerGroup.appendChild(label);
      this.dropTicks.push({ distance: dist, line, dot, label });
    }

    // Circular Breath-Hold Arc Gauge around reticle ring
    this.breathTrack = createSvgEl('circle', {
      cx: 0,
      cy: 0,
      r: BREATH_ARC_RADIUS,
      fill: 'none',
      stroke: 'rgba(255, 255, 255, 0.1)',
      'stroke-width': 3,
      'stroke-dasharray': `${BREATH_ARC_CIRCUMFERENCE}`,
    });
    this.breathArc = createSvgEl('circle', {
      cx: 0,
      cy: 0,
      r: BREATH_ARC_RADIUS,
      fill: 'none',
      stroke: '#38bdf8',
      'stroke-width': 3.5,
      'stroke-linecap': 'butt',
      'stroke-dasharray': `${BREATH_ARC_CIRCUMFERENCE}`,
      'stroke-dashoffset': '0',
      transform: 'rotate(-90)',
    });
    this.centerGroup.appendChild(this.breathTrack);
    this.centerGroup.appendChild(this.breathArc);

    this.shakeWrap.appendChild(this.svg);

    // Floating telemetry readouts inside scope
    this.rangefinderEl = document.createElement('div');
    this.rangefinderEl.className = 'ow-scope-rangefinder';
    this.rangefinderEl.textContent = '---m';
    this.shakeWrap.appendChild(this.rangefinderEl);

    // 1x / 4x / 8x zoom step pills
    const zoomStepsEl = document.createElement('div');
    zoomStepsEl.className = 'ow-scope-zoom-steps';
    this.zoomPill8x = document.createElement('div');
    this.zoomPill8x.className = 'ow-scope-zoom-pill';
    this.zoomPill8x.textContent = '8x';
    this.zoomPill4x = document.createElement('div');
    this.zoomPill4x.className = 'ow-scope-zoom-pill is-active';
    this.zoomPill4x.textContent = '4x';
    this.zoomPill1x = document.createElement('div');
    this.zoomPill1x.className = 'ow-scope-zoom-pill';
    this.zoomPill1x.textContent = '1x';
    zoomStepsEl.append(this.zoomPill8x, this.zoomPill4x, this.zoomPill1x);
    this.shakeWrap.appendChild(zoomStepsEl);

    this.breathLabelEl = document.createElement('div');
    this.breathLabelEl.className = 'ow-scope-breath-label';
    this.breathLabelEl.textContent = 'STEADY [SHIFT]';
    this.shakeWrap.appendChild(this.breathLabelEl);

    // Bolt-cycling / reload status bar near bottom of optic
    this.chamberStatusEl = document.createElement('div');
    this.chamberStatusEl.className = 'ow-scope-chamber-status';
    this.chamberLabelEl = document.createElement('div');
    this.chamberLabelEl.className = 'ow-scope-chamber-label';
    this.chamberLabelEl.textContent = 'CYCLING BOLT';
    const chamberTrack = document.createElement('div');
    chamberTrack.className = 'ow-scope-chamber-track';
    this.chamberFillEl = document.createElement('div');
    this.chamberFillEl.className = 'ow-scope-chamber-fill';
    chamberTrack.appendChild(this.chamberFillEl);
    this.chamberStatusEl.append(this.chamberLabelEl, chamberTrack);
    this.shakeWrap.appendChild(this.chamberStatusEl);

    this.nvgBadgeEl = document.createElement('div');
    this.nvgBadgeEl.className = 'ow-scope-nvg-badge';
    this.nvgBadgeEl.textContent = 'NVG // LOW-LIGHT OPTIC';
    this.shakeWrap.appendChild(this.nvgBadgeEl);

    this.parent.appendChild(this.root);

    this.rebuildWindageStadia(4);
    this.updateDropTicks(4);
    this.updateViewportMetrics();

    this.onResizeBound = () => this.updateViewportMetrics();
    window.addEventListener('resize', this.onResizeBound);
  }

  private updateViewportMetrics(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const viewW = Math.round(VIEW_H * (w / h));
    const cx = viewW / 2;
    const cy = VIEW_H / 2;

    this.svg.setAttribute('viewBox', `0 0 ${viewW} ${VIEW_H}`);
    this.maskBg.setAttribute('width', String(viewW));
    this.maskHole.setAttribute('cx', String(cx));
    this.maskHole.setAttribute('cy', String(cy));
    this.vignetteRect.setAttribute('width', String(viewW));
    this.centerGroup.setAttribute('transform', `translate(${cx}, ${cy})`);
  }

  public setScenario(scenario: ScenarioId): void {
    this.root.classList.toggle('is-night-optic', scenario === 'night_corridor');
  }

  public setRifle(rifle: RifleConfig): void {
    this.activeVelocity = rifle.bulletVelocity;
    this.activeGravity = rifle.gravity;
    this.activeFovMid = rifle.fovMid;
    this.activeFovHigh = rifle.fovHigh;
    this.activeZoomMid = rifle.zoomMid;
    this.activeZoomHigh = rifle.zoomHigh;
    this.activeCycleTime = rifle.cycleTime;

    this.zoomPill4x.textContent = `${rifle.zoomMid}x`;
    this.zoomPill8x.textContent = `${rifle.zoomHigh}x`;
    this.updateDropTicks(this.currentZoom);
  }

  private updateDropTicks(zoomLevel: 1 | 4 | 8): void {
    const fov = zoomLevel === 8 ? this.activeFovHigh : this.activeFovMid;
    for (const tick of this.dropTicks) {
      const y = computeDropOffsetUnits(
        tick.distance,
        fov,
        this.activeVelocity,
        this.activeGravity
      );
      const halfWidth =
        tick.distance === 100
          ? 10
          : tick.distance === 200
            ? 14
            : tick.distance === 300
              ? 18
              : 22;
      tick.line.setAttribute('x1', String(-halfWidth));
      tick.line.setAttribute('x2', String(halfWidth));
      tick.line.setAttribute('y1', y.toFixed(1));
      tick.line.setAttribute('y2', y.toFixed(1));
      tick.dot.setAttribute('cy', y.toFixed(1));
      tick.label.setAttribute('x', String(halfWidth + 8));
      tick.label.setAttribute('y', (y + 3.5).toFixed(1));
    }
  }

  private rebuildWindageStadia(zoomLevel: 1 | 4 | 8): void {
    this.windageGroup.replaceChildren();
    // First-focal-plane style spacing: wider spacing at 8x, tighter at 4x
    const step = zoomLevel === 8 ? 38 : 22;
    const count = zoomLevel === 8 ? 4 : 7;

    for (let i = 1; i <= count; i++) {
      const x = i * step;
      const isMajor = i % 2 === 0;
      const tickH = isMajor ? 8 : 4.5;

      for (const sign of [-1, 1]) {
        const px = sign * x;
        this.windageGroup.appendChild(
          createSvgEl('line', {
            x1: px,
            y1: -tickH,
            x2: px,
            y2: tickH,
            stroke: isMajor ? 'rgba(245, 166, 35, 0.82)' : 'rgba(235, 245, 250, 0.72)',
            'stroke-width': isMajor ? 1.5 : 1.1,
          })
        );
        if (isMajor) {
          this.windageGroup.appendChild(
            createSvgEl('circle', {
              cx: px,
              cy: 0,
              r: 2,
              fill: '#f5a623',
            })
          );
        }
      }
    }
  }

  public setVisible(visible: boolean): void {
    if (this.isScoped !== visible) {
      this.isScoped = visible;
      this.root.classList.toggle('is-active', visible);
    }
  }

  public setShake(x: number, y: number): void {
    this.shakeWrap.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`;
  }

  public update(state: TelemetryState): void {
    const showScope = state.phase === 'playing' && state.scoped;
    this.setVisible(showScope);

    // Breath vignette active only while playing & scoped
    const showHolding = showScope && state.holdingBreath && !state.breathExhausted;
    const showExhausted = showScope && state.breathExhausted;
    this.breathVignetteEl.classList.toggle('is-holding', showHolding);
    this.breathVignetteEl.classList.toggle('is-exhausted', showExhausted);

    // Lead Pip (Standard Mode)
    const showPip = showScope && state.leadPip.visible;
    this.leadPipEl.classList.toggle('is-visible', showPip);
    if (showPip) {
      this.leadPipEl.style.transform = `translate3d(${state.leadPip.x.toFixed(1)}px, ${state.leadPip.y.toFixed(1)}px, 0)`;
      const pipDist = `${Math.round(state.leadPip.distance)}m`;
      if (this.leadPipDistEl.textContent !== pipDist) {
        this.leadPipDistEl.textContent = pipDist;
      }
    }

    if (!showScope) {
      return;
    }

    // Re-calibrate FFP ticks when zoom level changes (4x vs 8x)
    if (state.zoomLevel !== this.currentZoom && (state.zoomLevel === 4 || state.zoomLevel === 8)) {
      this.currentZoom = state.zoomLevel;
      this.updateDropTicks(state.zoomLevel);
      this.rebuildWindageStadia(state.zoomLevel);
    }

    if (state.zoomMid && state.zoomMid !== this.activeZoomMid) {
      this.activeZoomMid = state.zoomMid;
      this.zoomPill4x.textContent = `${state.zoomMid}x`;
    }
    if (state.zoomHigh && state.zoomHigh !== this.activeZoomHigh) {
      this.activeZoomHigh = state.zoomHigh;
      this.zoomPill8x.textContent = `${state.zoomHigh}x`;
    }

    if (state.zoomLevel !== this.lastZoomLevel) {
      this.lastZoomLevel = state.zoomLevel;
      this.zoomPill1x.classList.toggle('is-active', state.zoomLevel === 1);
      this.zoomPill4x.classList.toggle('is-active', state.zoomLevel === 4);
      this.zoomPill8x.classList.toggle('is-active', state.zoomLevel === 8);
    }

    // Bolt-cycling / reload progress bar inside optic
    if (state.boltCycling && !this.wasBoltCycling) {
      this.boltStartMs = performance.now();
    }
    this.wasBoltCycling = state.boltCycling;

    const showChamber = state.reloading || state.boltCycling;
    this.chamberStatusEl.classList.toggle('is-visible', showChamber);
    this.chamberStatusEl.classList.toggle('is-reload', state.reloading);
    if (showChamber) {
      if (state.reloading) {
        this.chamberLabelEl.textContent = 'RELOADING';
        this.chamberFillEl.style.transform = `scaleX(${Math.max(0, Math.min(1, state.reloadProgress)).toFixed(3)})`;
      } else {
        this.chamberLabelEl.textContent = 'CHAMBERING';
        const elapsed = (performance.now() - this.boltStartMs) / 1000;
        const p = Math.max(0, Math.min(1, elapsed / Math.max(0.1, this.activeCycleTime)));
        this.chamberFillEl.style.transform = `scaleX(${p.toFixed(3)})`;
      }
    }

    const rangeText =
      state.rangeMeters !== null && Number.isFinite(state.rangeMeters)
        ? `${Math.round(state.rangeMeters)}m`
        : '---m';
    if (rangeText !== this.lastRangeText) {
      this.lastRangeText = rangeText;
      this.rangefinderEl.textContent = rangeText;
    }

    // Breath-hold circular arc gauge
    const ratio = Math.max(0, Math.min(1, state.breathRatio));
    const dashOffset = BREATH_ARC_CIRCUMFERENCE * (1 - ratio);
    this.breathArc.setAttribute('stroke-dashoffset', dashOffset.toFixed(2));

    let breathStateKey = 'ready';
    if (state.breathExhausted) {
      breathStateKey = 'exhausted';
    } else if (state.holdingBreath) {
      breathStateKey = 'holding';
    } else if (ratio < 0.99) {
      breathStateKey = 'recovering';
    }

    if (breathStateKey !== this.lastBreathState) {
      this.lastBreathState = breathStateKey;
      this.breathLabelEl.classList.toggle('is-holding', breathStateKey === 'holding');
      this.breathLabelEl.classList.toggle('is-exhausted', breathStateKey === 'exhausted');

      if (breathStateKey === 'exhausted') {
        this.breathArc.setAttribute('stroke', '#ff3b30');
        this.breathLabelEl.textContent = 'EXHAUSTED';
      } else if (breathStateKey === 'holding') {
        this.breathArc.setAttribute('stroke', '#38bdf8');
        this.breathLabelEl.textContent = 'BREATH HELD';
      } else if (breathStateKey === 'recovering') {
        this.breathArc.setAttribute('stroke', '#f5a623');
        this.breathLabelEl.textContent = 'RECOVERING';
      } else {
        this.breathArc.setAttribute('stroke', 'rgba(56, 189, 248, 0.55)');
        this.breathLabelEl.textContent = 'STEADY [SHIFT]';
      }
    }
  }

  public dispose(): void {
    window.removeEventListener('resize', this.onResizeBound);
    this.root.remove();
    this.breathVignetteEl.remove();
    this.leadPipEl.remove();
  }
}
