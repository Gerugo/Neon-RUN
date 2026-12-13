// ============================================================================
// NEON RUN SURVIVOR — 3RD-PERSON SOLAR AEROSPACE RUNTIME
// ============================================================================

import * as Logic from './logic.ts';
import type {
  GateChoice,
  MissionRank,
  ProjectedPoint3P,
  RunStats,
  SaveState,
  SectorConfig,
  SectorId,
  ShipConfig,
  ShipOverdriveId,
} from './logic.ts';
import {
  BACKGROUND_ASSET_CONFIG,
  computeHorizonAnchoredCoverRect,
  resolveBackgroundHorizonRatio,
  resolveBackgroundImageSrc,
} from './backgroundConfig.ts';
import {
  TRACK_TEXTURE_CONFIG,
  computePerspectiveStripSlice,
  resolveTrackTextureSrc,
  type TrackStripSlice,
} from './trackTextureConfig.ts';
import {
  SHIP_SPRITE_CONFIG,
  computeContactShadowMetrics,
  computeShipMuzzleWorldOffset,
  computeShipSpriteDrawMetrics,
  resolveShipSpriteSrc,
  stepShipElasticBank,
  transformShipLocalPoint,
  type ShipSpriteConfig,
} from './shipSpriteConfig.ts';
import type { GraphicsSettings, QualityPresetId } from './graphicsConfig.ts';
import { NeonRunWebGL2Pipeline } from './webgl2Pipeline.ts';
import { createAudioEngine, type AudioVolumes } from './audio.ts';
import { createInputController } from './input.ts';
import {
  createBossInstance,
  drawBossEntity,
  isBossProjectileBlockedByShield,
  stepBossAI,
  type BossInstance,
} from './bosses.ts';

declare global {
  interface Window {
    ytgame?: {
      IN_PLAYABLES_ENV?: boolean;
      system?: {
        isAudioEnabled?: () => boolean;
        onAudioEnabledChange?: (cb: (enabled: boolean) => void) => void;
        onPause?: (cb: () => void) => void;
        onResume?: (cb: () => void) => void;
        getLanguage?: () => Promise<string>;
      };
      game?: {
        loadData?: () => Promise<string>;
        saveData?: (data: string) => Promise<void>;
        firstFrameReady?: () => void;
        gameReady?: () => void;
      };
      engagement?: {
        sendScore?: (opts: { value: number }) => Promise<void>;
      };
    };
    NeonRunLogic?: typeof Logic.NeonRunLogic;
    __NEON_RUN_INSPECT__?: () => unknown;
  }
}

interface ObstacleEntity {
  kind: 'laser_gate' | 'electric_lane' | 'plasma_mine' | 'rail_turret' | 'boost_pad';
  x: number;
  y: number;
  width: number;
  height: number;
  length: number;
  gapCenter: number;
  gapWidth: number;
  radius: number;
  hp: number;
  maxHp: number;
  pulse: number;
  hitFlash: number;
  shootTimer: number;
  hitCooldown: number;
  side: 'left' | 'right';
  hitTriggered: boolean;
  triggered: boolean;
  grazed: boolean;
  dead: boolean;
  vx?: number;
  vy?: number;
  isBossMortar?: boolean;
}

interface GatePairEntity {
  y: number;
  left: GateChoice;
  right: GateChoice;
  taken: boolean;
  chosenSide: 'left' | 'right' | null;
  fade: number;
}

interface BoulderEntity {
  x: number;
  y: number;
  radius: number;
  hp: number;
  maxHp: number;
  isExplosive: boolean;
  rot: number;
  hitFlash: number;
  grazed: boolean;
}

interface EnemyEntity {
  id: number;
  type: 'interceptor' | 'gunship' | 'rammer' | 'carrier';
  squadId: number | null;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  radius: number;
  color: string;
  seed: number;
  shootTimer: number;
  aiState: 'move' | 'approach' | 'telegraph' | 'charge';
  hitFlash: number;
  dead: boolean;
}

interface PlayerProjectile {
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  angle: number;
  damage: number;
  color: string;
  life: number;
  kind: 'bolt' | 'missile' | 'reflected';
  pierceLeft: number;
  hitIds: Set<number>;
}

interface EnemyBullet {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  color: string;
  bounces: number;
  grazed: boolean;
}

interface PickupEntity {
  id: number;
  x: number;
  y: number;
  kind: 'repair' | 'credit';
}

interface ShockwaveEntity {
  x: number;
  y: number;
  r: number;
  maxR: number;
  color: string;
  life: number;
  maxLife: number;
}

interface ChainArcVisual {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  life: number;
  maxLife: number;
}

interface DashGhost {
  x: number;
  y: number;
  roll: number;
  life: number;
  maxLife: number;
}

interface FloatTextEntity {
  x: number;
  y: number;
  z: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
}

type RenderQueueItem =
  | { kind: 'laser_gate' | 'electric_lane' | 'plasma_mine' | 'rail_turret'; y: number; obj: ObstacleEntity; p: ProjectedPoint3P }
  | { kind: 'gate'; y: number; obj: GatePairEntity; p: ProjectedPoint3P }
  | { kind: 'boulder'; y: number; obj: BoulderEntity; p: ProjectedPoint3P }
  | { kind: 'pickup'; y: number; obj: PickupEntity; p: ProjectedPoint3P }
  | { kind: 'enemy'; y: number; obj: EnemyEntity; p: ProjectedPoint3P }
  | { kind: 'boss'; y: number; obj: BossInstance; p: ProjectedPoint3P }
  | { kind: 'player'; y: number; p: ProjectedPoint3P; titleOffsetY: number; elevZ: number; baseElevZ: number };

interface CachedImageEntry {
  src: string;
  img: HTMLImageElement;
  status: 'loading' | 'ready' | 'error';
  baked: Record<string, HTMLCanvasElement>;
  variants: Record<string, HTMLCanvasElement>;
  sectorMips: Record<string, HTMLCanvasElement[]>;
}

(function () {
  'use strict';

  window.NeonRunLogic = Logic.NeonRunLogic;

  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const ctxMaybe = canvas.getContext('2d', { alpha: false });
  if (!ctxMaybe) return;
  const ctx: CanvasRenderingContext2D = ctxMaybe;

  const glCanvas = document.getElementById('gl-canvas') as HTMLCanvasElement;
  const hangarCanvas = document.getElementById('hangar-canvas') as HTMLCanvasElement;
  const hangarCtxMaybe = hangarCanvas.getContext('2d');
  if (!hangarCtxMaybe) return;
  const hangarCtx: CanvasRenderingContext2D = hangarCtxMaybe;

  let glPipeline: NeonRunWebGL2Pipeline | null = null;

  // DOM References
  const titleScreen = document.getElementById('title-screen') as HTMLElement;
  const hudLayer = document.getElementById('hud-layer') as HTMLElement;
  const hangarModal = document.getElementById('hangar-modal') as HTMLElement;
  const pauseModal = document.getElementById('pause-modal') as HTMLElement;
  const summaryModal = document.getElementById('summary-modal') as HTMLElement;
  const lowHpVignette = document.getElementById('low-hp-vignette') as HTMLElement;
  const fxFlashOverlay = document.getElementById('fx-flash-overlay') as HTMLElement;
  const loadingScreen = document.getElementById('loading-screen') as HTMLElement | null;
  const loadingVideo = document.getElementById('loading-video') as HTMLVideoElement | null;
  const loadingStatusLabel = document.getElementById('loading-status-label') as HTMLElement | null;
  const loadingProgressTrack = document.getElementById('loading-progress-track') as HTMLElement | null;
  const loadingProgressFill = document.getElementById('loading-progress-fill') as HTMLElement | null;
  const btnLoadingSound = document.getElementById('btn-loading-sound') as HTMLButtonElement | null;
  const btnLoadingSkip = document.getElementById('btn-loading-skip') as HTMLButtonElement | null;
  const lblLoadingSkip = document.getElementById('lbl-loading-skip') as HTMLElement | null;

  const titleCreditsVal = document.getElementById('title-credits-val') as HTMLElement;
  const titleBestLabel = document.getElementById('title-best-label') as HTMLElement;
  const titleBestVal = document.getElementById('title-best-val') as HTMLElement;
  const sectorNameLabel = document.getElementById('sector-name-label') as HTMLElement;
  const sectorBossLabel = document.getElementById('sector-boss-label') as HTMLElement;
  const sectorSelector = document.getElementById('sector-selector') as HTMLElement;
  const btnStart = document.getElementById('btn-start') as HTMLButtonElement;
  const lblStart = document.getElementById('lbl-start') as HTMLElement;
  const btnHangar = document.getElementById('btn-hangar') as HTMLButtonElement;
  const lblHangar = document.getElementById('lbl-hangar') as HTMLElement;
  const btnLang = document.getElementById('btn-lang') as HTMLButtonElement;
  const btnTitleMute = document.getElementById('btn-title-mute') as HTMLButtonElement;
  const titleHint = document.getElementById('title-hint') as HTMLElement;
  const hintKeyMove = document.getElementById('hint-key-move') as HTMLElement;
  const hintTxtMove = document.getElementById('hint-txt-move') as HTMLElement;
  const hintTxtDash = document.getElementById('hint-txt-dash') as HTMLElement;
  const hintTxtOd = document.getElementById('hint-txt-od') as HTMLElement;
  const gamepadChip = document.getElementById('gamepad-chip') as HTMLElement;
  const hintTxtPad = document.getElementById('hint-txt-pad') as HTMLElement;

  const hudVitalityCard = document.getElementById('hud-vitality-card') as HTMLElement;
  const hudHullTrack = document.getElementById('hud-hull-track') as HTMLElement;
  const hudRouteStrip = document.getElementById('hud-route-strip') as HTMLElement;
  const hudScore = document.getElementById('hud-score') as HTMLElement;
  const hudCombo = document.getElementById('hud-combo') as HTMLElement;
  const hudHullGhost = document.getElementById('hud-hull-ghost') as HTMLElement;
  const hudHullFill = document.getElementById('hud-hull-fill') as HTMLElement;
  const hudShieldFill = document.getElementById('hud-shield-fill') as HTMLElement;
  const hudHpText = document.getElementById('hud-hp-text') as HTMLElement;
  const hudKillsText = document.getElementById('hud-kills-text') as HTMLElement;
  const hudSynergyBar = document.getElementById('hud-synergy-bar') as HTMLElement;
  const hudRouteLabel = document.getElementById('hud-route-label') as HTMLElement;
  const hudRouteFill = document.getElementById('hud-route-fill') as HTMLElement;
  const hudRouteEnd = document.getElementById('hud-route-end') as HTMLElement;
  const bossHud = document.getElementById('boss-hud') as HTMLElement;
  const bossNameText = document.getElementById('boss-name-text') as HTMLElement;
  const bossPhaseText = document.getElementById('boss-phase-text') as HTMLElement;
  const bossHpFill = document.getElementById('boss-hp-fill') as HTMLElement;
  const runToast = document.getElementById('run-toast') as HTMLElement;
  const btnHudMute = document.getElementById('btn-hud-mute') as HTMLButtonElement;
  const btnHudPause = document.getElementById('btn-hud-pause') as HTMLButtonElement;
  const btnOverdrive = document.getElementById('btn-overdrive') as HTMLButtonElement;
  const lblOverdrive = document.getElementById('lbl-overdrive') as HTMLElement;
  const hudOdPct = document.getElementById('hud-od-pct') as HTMLElement;
  const hudOdFill = document.getElementById('hud-od-fill') as HTMLElement;
  const btnDash = document.getElementById('btn-dash') as HTMLButtonElement;
  const lblDash = document.getElementById('lbl-dash') as HTMLElement;
  const hudDashStatus = document.getElementById('hud-dash-status') as HTMLElement;
  const hudDashFill = document.getElementById('hud-dash-fill') as HTMLElement;

  const hangarCredits = document.getElementById('hangar-credits') as HTMLElement;
  const hangarShipName = document.getElementById('hangar-ship-name') as HTMLElement;
  const hangarShipDesc = document.getElementById('hangar-ship-desc') as HTMLElement;
  const hangarOdName = document.getElementById('hangar-od-name') as HTMLElement;
  const hangarOdDesc = document.getElementById('hangar-od-desc') as HTMLElement;
  const btnShipPrev = document.getElementById('btn-ship-prev') as HTMLButtonElement;
  const btnShipNext = document.getElementById('btn-ship-next') as HTMLButtonElement;
  const btnShipAction = document.getElementById('btn-ship-action') as HTMLButtonElement;
  const hangarUpgradesEl = document.getElementById('hangar-upgrades') as HTMLElement;
  const btnHangarClose = document.getElementById('btn-hangar-close') as HTMLButtonElement;

  const pauseTitle = document.getElementById('pause-title') as HTMLElement;
  const pauseSectorTag = document.getElementById('pause-sector-tag') as HTMLElement;
  const gfxPanel = document.querySelector('#pause-modal .gfx-panel') as HTMLElement | null;
  const lblGfxQuality = document.getElementById('lbl-gfx-quality') as HTMLElement;
  const gfxQualitySeg = document.getElementById('gfx-quality-seg') as HTMLElement;
  const btnToggleBloom = document.getElementById('btn-toggle-bloom') as HTMLButtonElement;
  const btnToggleGi = document.getElementById('btn-toggle-gi') as HTMLButtonElement;
  const valGfxBloom = document.getElementById('val-gfx-bloom') as HTMLElement;
  const valGfxGi = document.getElementById('val-gfx-gi') as HTMLElement;
  const audioMixerPanel = document.getElementById('audio-mixer-panel') as HTMLElement;
  const lblVolMusic = document.getElementById('lbl-vol-music') as HTMLElement;
  const lblVolSfx = document.getElementById('lbl-vol-sfx') as HTMLElement;
  const sliderMusicVol = document.getElementById('slider-music-vol') as HTMLInputElement;
  const sliderSfxVol = document.getElementById('slider-sfx-vol') as HTMLInputElement;
  const valMusicVol = document.getElementById('val-music-vol') as HTMLElement;
  const valSfxVol = document.getElementById('val-sfx-vol') as HTMLElement;
  const btnResume = document.getElementById('btn-resume') as HTMLButtonElement;
  const btnPauseRestart = document.getElementById('btn-pause-restart') as HTMLButtonElement;
  const btnPauseTitle = document.getElementById('btn-pause-title') as HTMLButtonElement;

  const summaryTitle = document.getElementById('summary-title') as HTMLElement;
  const summaryBadge = document.getElementById('summary-badge') as HTMLElement;
  const summaryRankBadge = document.getElementById('summary-rank-badge') as HTMLElement;
  const lblSummaryRankCap = document.getElementById('lbl-summary-rank-cap') as HTMLElement;
  const summaryRankSub = document.getElementById('summary-rank-sub') as HTMLElement;
  const summaryObjectivesEl = document.getElementById('summary-objectives') as HTMLElement;
  const sumScore = document.getElementById('sum-score') as HTMLElement;
  const sumDist = document.getElementById('sum-dist') as HTMLElement;
  const sumKills = document.getElementById('sum-kills') as HTMLElement;
  const sumCredits = document.getElementById('sum-credits') as HTMLElement;
  const btnSummaryRetry = document.getElementById('btn-summary-retry') as HTMLButtonElement;
  const btnSummaryMenu = document.getElementById('btn-summary-menu') as HTMLButtonElement;

  let fxFlashTimer: ReturnType<typeof setTimeout> | null = null;
  function triggerFxFlash(cls: string) {
    fxFlashOverlay.className = cls;
    if (fxFlashTimer) clearTimeout(fxFlashTimer);
    fxFlashTimer = setTimeout(() => {
      fxFlashOverlay.className = '';
    }, 210);
  }

  const pulseTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
  function pulseEl(el: HTMLElement | null, cls: string, ms?: number) {
    if (!el) return;
    const prevTimer = pulseTimers.get(el);
    if (prevTimer) clearTimeout(prevTimer);
    el.classList.remove(cls);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        el.classList.add(cls);
        pulseTimers.set(
          el,
          setTimeout(() => {
            el.classList.remove(cls);
            pulseTimers.delete(el);
          }, ms || 200)
        );
      });
    });
  }

  function safeReadLocalStorage(): string | null {
    try {
      return window.localStorage.getItem(Logic.STORAGE_KEY);
    } catch {
      return null;
    }
  }

  function persistLocalSave() {
    try {
      window.localStorage.setItem(Logic.STORAGE_KEY, JSON.stringify(saveState));
    } catch {}
  }

  function getYT() {
    return typeof window.ytgame !== 'undefined' ? window.ytgame : null;
  }

  function persistAllSave() {
    saveState.updatedAt = Date.now();
    persistLocalSave();
    const yt = getYT();
    if (yt && yt.game && typeof yt.game.saveData === 'function') {
      try {
        Promise.resolve(yt.game.saveData(JSON.stringify(saveState))).catch(() => {});
      } catch {}
    }
  }

  const initialSavedRaw = safeReadLocalStorage();
  let saveState: SaveState = Logic.parseSave(initialSavedRaw);
  if (!initialSavedRaw) {
    const navLang = typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'es';
    saveState.language = Logic.normalizeLanguage(navLang);
  }

  // Audio Engine
  const audio = createAudioEngine({ muted: saveState.muted, volumes: saveState.audio });

  // YouTube Playables SDK v1 Bridge
  const ytState = {
    inYT: false,
    firstFrameSent: false,
    gameReadySent: false,
    cloudLoaded: false,
    lastScoreSubmitted: 0,
  };

  function initYTBridge() {
    const yt = getYT();
    ytState.inYT = Boolean(yt && yt.IN_PLAYABLES_ENV);
    if (!yt) {
      ytState.cloudLoaded = true;
      return;
    }
    try {
      if (yt.system && typeof yt.system.isAudioEnabled === 'function' && !yt.system.isAudioEnabled()) {
        saveState.muted = true;
        audio.setMuted(true);
      }
      if (yt.system && typeof yt.system.onAudioEnabledChange === 'function') {
        yt.system.onAudioEnabledChange((enabled) => {
          saveState.muted = !enabled;
          audio.setMuted(saveState.muted);
          syncMuteIcons();
        });
      }
      if (yt.system && typeof yt.system.onPause === 'function') {
        yt.system.onPause(() => {
          if (gameState === 'playing') pauseGame();
          else audio.stopMusic();
          audio.suspendAudio();
        });
      }
      if (yt.system && typeof yt.system.onResume === 'function') {
        yt.system.onResume(() => {});
      }
      if (yt.system && typeof yt.system.getLanguage === 'function') {
        yt.system
          .getLanguage()
          .then((lang) => {
            if (lang && !safeReadLocalStorage()) {
              saveState.language = Logic.normalizeLanguage(lang);
              applyLocalization();
            }
          })
          .catch(() => {});
      }
      if (yt.game && typeof yt.game.loadData === 'function') {
        yt.game
          .loadData()
          .then((cloudStr) => {
            if (cloudStr && cloudStr.length > 2) {
              saveState = Logic.mergeCloudSave(saveState, cloudStr);
              audio.setVolumes(saveState.audio);
              persistLocalSave();
              applyLocalization();
              refreshTitleUI();
            }
            ytState.cloudLoaded = true;
          })
          .catch(() => {
            ytState.cloudLoaded = true;
          });
      } else {
        ytState.cloudLoaded = true;
      }
    } catch {
      ytState.cloudLoaded = true;
    }
  }

  function sendYTScore(val: number) {
    const scoreInt = Math.max(0, Math.round(val || 0));
    if (scoreInt <= 0) return;
    ytState.lastScoreSubmitted = scoreInt;
    const yt = getYT();
    if (yt && yt.engagement && typeof yt.engagement.sendScore === 'function') {
      try {
        Promise.resolve(yt.engagement.sendScore({ value: scoreInt })).catch(() => {});
      } catch {}
    }
  }

  // Localization Table
  const I18N = {
    es: {
      start: 'INICIAR RUN',
      hangar: 'HANGAR',
      bestLabel: 'RÉCORD',
      bossPrefix: 'JEFE: ',
      bossTag: 'JEFE',
      activeTag: 'ACTIVO',
      phaseLabel: 'FASE',
      endlessBadge: 'INFINITO',
      endlessName: '∞ · CORREDOR INFINITO',
      endlessBoss: 'JEFES ESCALABLES',
      ready: 'LISTO',
      pause: 'PAUSA',
      resume: 'CONTINUAR',
      restart: 'REINICIAR',
      menu: 'MENÚ',
      mainMenu: 'MENÚ PRINCIPAL',
      victory: 'SECTOR DESPEJADO',
      defeat: 'NAVE DESTRUIDA',
      nextSector: 'SIGUIENTE SECTOR',
      retry: 'REINTENTAR',
      equipped: 'EQUIPADA',
      equip: 'EQUIPAR',
      unlock: 'DESBLOQUEAR',
      back: 'VOLVER',
      maxed: 'MÁX',
      score: 'PUNTUACIÓN',
      dist: 'DISTANCIA',
      kills: 'BAJAS',
      credits: 'CRÉDITOS',
      graze: 'ROCE',
      crit: '¡CRÍTICO!',
      squadWiped: '¡ESCUADRILLA ELIMINADA! +25 CR',
      shieldBlocked: 'ESCUDO',
      bossIncoming: 'ALERTA: JEFE EN RUTA',
      overdriveActive: '¡OVERDRIVE SOLAR!',
      boostActive: '¡IMPULSO MAG-LEV!',
      phase2: 'FASE 2 · FURIA',
      rankCap: 'RANGO DE MISIÓN',
      rankBonusSuffix: 'CR Bono de rango',
      padConnected: 'Mando listo',
      volMusic: 'MÚSICA',
      volSfx: 'EFECTOS',
      loadingSystems: 'CARGANDO SISTEMAS...',
      loadingReady: 'LISTO PARA DESPEGAR',
      skipIntro: 'SALTAR',
    },
    en: {
      start: 'START RUN',
      hangar: 'HANGAR',
      bestLabel: 'BEST',
      bossPrefix: 'BOSS: ',
      bossTag: 'BOSS',
      activeTag: 'ACTIVE',
      phaseLabel: 'PHASE',
      endlessBadge: 'ENDLESS',
      endlessName: '∞ · ENDLESS RUN',
      endlessBoss: 'SCALING BOSSES',
      ready: 'READY',
      pause: 'PAUSED',
      resume: 'RESUME',
      restart: 'RESTART',
      menu: 'MENU',
      mainMenu: 'MAIN MENU',
      victory: 'SECTOR CLEARED',
      defeat: 'HULL DESTROYED',
      nextSector: 'NEXT SECTOR',
      retry: 'TRY AGAIN',
      equipped: 'EQUIPPED',
      equip: 'EQUIP',
      unlock: 'UNLOCK',
      back: 'BACK',
      maxed: 'MAX',
      score: 'SCORE',
      dist: 'DISTANCE',
      kills: 'KILLS',
      credits: 'CREDITS',
      graze: 'GRAZE',
      crit: 'CRIT!',
      squadWiped: 'SQUAD WIPED! +25 CR',
      shieldBlocked: 'SHIELDED',
      bossIncoming: 'WARNING: BOSS INBOUND',
      overdriveActive: 'SOLAR OVERDRIVE!',
      boostActive: 'MAG-LEV BOOST!',
      phase2: 'PHASE 2 · OVERLOAD',
      rankCap: 'MISSION GRADE',
      rankBonusSuffix: 'CR Grade Bonus',
      padConnected: 'Gamepad Ready',
      volMusic: 'MUSIC',
      volSfx: 'SFX',
      loadingSystems: 'LOADING SYSTEMS...',
      loadingReady: 'READY FOR LAUNCH',
      skipIntro: 'SKIP',
    },
  } as const;

  function tr(key: keyof typeof I18N.es): string {
    const pack = I18N[saveState.language] || I18N.es;
    return pack[key] || key;
  }

  // Viewport & Game State
  let viewW = 390;
  let viewH = 844;
  let dpr = 1;
  const reducedMotionQuery =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;

  let gameState: 'title' | 'playing' | 'paused' | 'gameover' = 'title';
  let selectedMode: 'campaign' | 'endless' = 'campaign';
  let selectedSector = 1;
  let endlessSector = 1;
  let endlessLoop = 0;
  let hangarOpen = false;
  let hangarShipIdx = 0;
  let pausedFrameDirty = false;
  let lastModalFocusTrigger: Element | null = null;
  let loadingActive = false;
  let loadingAssetsWarm = false;
  let loadingLastPctInt = -1;
  let loadingFailSafeTimer: number | null = null;
  let loadingStallTimer: number | null = null;
  let loadingExitTimer: number | null = null;

  let hangarPreviewW = 320;
  let hangarPreviewH = 152;
  let hangarPreviewDpr = 1;

  function syncHangarCanvasSize() {
    if (!hangarCanvas || !hangarCanvas.parentElement) return;
    const rect = hangarCanvas.parentElement.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      hangarPreviewW = Math.max(240, Math.round(rect.width));
      hangarPreviewH = Math.max(100, Math.round(rect.height));
      hangarPreviewDpr = Math.min(window.devicePixelRatio || 1, 2);
      hangarCanvas.width = Math.round(hangarPreviewW * hangarPreviewDpr);
      hangarCanvas.height = Math.round(hangarPreviewH * hangarPreviewDpr);
    }
  }

  function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    viewW = Math.max(320, Math.round(rect.width || window.innerWidth));
    viewH = Math.max(320, Math.round(rect.height || window.innerHeight));
    const rawDpr = window.devicePixelRatio || 1;
    dpr = glPipeline && glPipeline.isActive() ? glPipeline.getEffectiveDpr(rawDpr) : Math.min(rawDpr, 1.75);
    canvas.width = Math.round(viewW * dpr);
    canvas.height = Math.round(viewH * dpr);
    if (glPipeline) {
      glPipeline.resize(viewW, viewH, rawDpr);
    }
    pausedFrameDirty = true;
    if (hangarOpen) syncHangarCanvasSize();
  }
  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();

  function syncGraphicsUI() {
    const g = saveState.graphics || { quality: 'auto', bloom: true, gi: true };
    const isEn = saveState.language === 'en';
    lblGfxQuality.textContent = isEn ? 'GRAPHICS QUALITY' : 'CALIDAD GRÁFICA';
    const labels: Record<string, string> = isEn
      ? { auto: 'AUTO', high: 'HIGH', medium: 'MED', low: 'LOW' }
      : { auto: 'AUTO', high: 'ALTA', medium: 'MEDIA', low: 'BAJA' };
    const btns = gfxQualitySeg.querySelectorAll('.gfx-seg-btn');
    for (let i = 0; i < btns.length; i++) {
      const q = btns[i].getAttribute('data-quality') || 'auto';
      const active = g.quality === q;
      btns[i].textContent = labels[q] || q;
      btns[i].classList.toggle('active', active);
      btns[i].setAttribute('aria-checked', active ? 'true' : 'false');
    }
    btnToggleBloom.classList.toggle('on', Boolean(g.bloom));
    btnToggleBloom.setAttribute('aria-pressed', g.bloom ? 'true' : 'false');
    valGfxBloom.textContent = g.bloom ? 'ON' : 'OFF';

    btnToggleGi.classList.toggle('on', Boolean(g.gi));
    btnToggleGi.setAttribute('aria-pressed', g.gi ? 'true' : 'false');
    valGfxGi.textContent = g.gi ? 'ON' : 'OFF';
  }

  function syncAudioMixerUI() {
    const vols = audio.getVolumes();
    const mPct = Math.round(vols.musicVolume * 100);
    const sPct = Math.round(vols.sfxVolume * 100);
    sliderMusicVol.value = String(mPct);
    sliderMusicVol.setAttribute('aria-valuetext', mPct + '%');
    valMusicVol.textContent = mPct + '%';

    sliderSfxVol.value = String(sPct);
    sliderSfxVol.setAttribute('aria-valuetext', sPct + '%');
    valSfxVol.textContent = sPct + '%';
  }

  function applyGraphicsSettings(patch: Partial<GraphicsSettings>) {
    const cur = saveState.graphics || { quality: 'auto', bloom: true, gi: true };
    saveState.graphics = {
      quality: (patch.quality !== undefined ? patch.quality : cur.quality) as QualityPresetId,
      bloom: patch.bloom !== undefined ? Boolean(patch.bloom) : cur.bloom,
      gi: patch.gi !== undefined ? Boolean(patch.gi) : cur.gi,
    };
    if (glPipeline) {
      glPipeline.setSettings(saveState.graphics);
      resizeCanvas();
    }
    syncGraphicsUI();
    persistAllSave();
    if (gameState === 'paused') pausedFrameDirty = true;
  }

  function initWebGL2Pipeline() {
    if (glPipeline || !glCanvas) return;
    try {
      glPipeline = new NeonRunWebGL2Pipeline(glCanvas, saveState.graphics);
      resizeCanvas();
      syncGraphicsUI();
    } catch {
      glPipeline = null;
      glCanvas.classList.add('hidden');
    }
  }
  initWebGL2Pipeline();

  let elapsedTime = 0;
  let hitstopTimer = 0;
  let shakeTrauma = 0;
  let toastTimer = 0;
  let deathDelay = 0;

  let stats: RunStats = Logic.createRunStats(saveState);
  const player = {
    x: 0,
    y: 0,
    vx: 0,
    hp: 100,
    ghostHp: 100,
    shield: 0,
    maxShield: 100,
    bankRoll: 0,
    bankVel: 0,
    pitchOffset: 0,
    fireCooldown: 0,
    invulnTimer: 0,
    hitFlash: 0,
    recoil: 0,
    dashTimer: 0,
    dashCooldown: 0,
    dashDir: 0,
  };

  let camX = 0;
  let cameraRollRad = 0;
  let camSurge = 0;
  let aberrationFx = 0;
  let stageStartDistance = 0;
  let runDistance = 0;
  let targetDistance = 9500;
  let score = 0;
  let kills = 0;
  let gatesTaken = 0;
  let runPickupCredits = 0;
  let runGrazes = 0;
  let runDamageTaken = 0;
  let runSquadsCleared = 0;
  let overdriveCharge = 0;
  let overdriveTimer = 0;
  let activeOverdriveId: ShipOverdriveId = 'solar_barrage';
  let odMissileTimer = 0;
  let shotCounter = 0;
  let boostTimer = 0;
  let overclockTaken = false;
  let combo = { count: 0, timer: 0, multiplier: 1, maxCombo: 0 };
  let victoryFlag = false;

  function getActiveSectorIndex(): number {
    return selectedMode === 'endless' ? endlessSector : selectedSector;
  }

  function getEndlessDiffScale(): number {
    return selectedMode === 'endless' ? 1 + endlessLoop * 0.28 : 1;
  }

  function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
    const vx = bx - ax;
    const vy = by - ay;
    const len2 = vx * vx + vy * vy;
    if (len2 <= 1e-6) return Math.hypot(px - ax, py - ay);
    const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2));
    return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
  }

  let nextObstacleY = -650;
  let nextGateY = -1250;
  let enemySpawnTimer = 1.0;

  let obstacles: ObstacleEntity[] = [];
  let gates: GatePairEntity[] = [];
  let boulders: BoulderEntity[] = [];
  let enemies: EnemyEntity[] = [];
  let boss: BossInstance | null = null;
  let projectiles: PlayerProjectile[] = [];
  let enemyBullets: EnemyBullet[] = [];
  let pickups: PickupEntity[] = [];
  let shockwaves: ShockwaveEntity[] = [];
  let chainArcs: ChainArcVisual[] = [];
  let dashGhosts: DashGhost[] = [];
  let floatTexts: FloatTextEntity[] = [];
  let squadRemaining: Record<number, number> = Object.create(null);
  let nextEntityId = 1;
  let lastSynergyHash = '';

  const TRAIL_LEN = 14;
  const playerTrail: Array<{ x: number; y: number; valid: boolean }> = [];
  for (let i = 0; i < TRAIL_LEN; i++) playerTrail.push({ x: 0, y: 0, valid: false });

  const MAX_PARTICLES = 150;
  const particles: Array<{
    active: boolean;
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    life: number;
    maxLife: number;
    size: number;
    color: string;
  }> = [];
  for (let i = 0; i < MAX_PARTICLES; i++) {
    particles.push({ active: false, x: 0, y: 0, z: 22, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 0.4, size: 3, color: '#FFB703' });
  }
  let particleCursor = 0;

  function spawnParticle(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    size: number,
    color: string,
    life: number
  ) {
    const p = particles[particleCursor];
    particleCursor = (particleCursor + 1) % MAX_PARTICLES;
    p.active = true;
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.size = size;
    p.color = color;
    p.life = life;
    p.maxLife = life;
  }

  function spawnBurst(x: number, y: number, z: number, color: string, count: number, speed: number) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = (0.35 + Math.random() * 0.85) * speed;
      spawnParticle(
        x,
        y,
        z,
        Math.cos(a) * sp,
        Math.sin(a) * sp,
        (Math.random() - 0.3) * speed * 0.6,
        2.2 + Math.random() * 3.4,
        i % 3 === 0 ? '#FFF7ED' : color,
        0.25 + Math.random() * 0.35
      );
    }
  }

  function spawnFloatText(x: number, y: number, text: string, color?: string) {
    if (floatTexts.length > 24) floatTexts.shift();
    floatTexts.push({ x, y, z: 46, text, color: color || '#FFF7ED', life: 0.72, maxLife: 0.72 });
  }

  function spawnShockwave(x: number, y: number, maxR: number, color: string) {
    shockwaves.push({ x, y, r: 10, maxR, color, life: 0.36, maxLife: 0.36 });
  }

  function showToast(msg: string) {
    runToast.textContent = msg;
    runToast.classList.add('visible');
    toastTimer = 2.1;
  }

  const stars: Array<{ rx: number; ry: number; sz: number; phase: number }> = [];
  for (let i = 0; i < 64; i++) {
    const h1 = Math.sin(i * 127.1 + 31.7) * 43758.5453;
    const h2 = Math.sin(i * 269.5 + 91.3) * 43758.5453;
    stars.push({ rx: h1 - Math.floor(h1), ry: h2 - Math.floor(h2), sz: i % 5 === 0 ? 1.9 : 1.15, phase: i * 1.17 });
  }

  const canyonDust: Array<{ x: number; z: number; phase: number }> = [];
  for (let i = 0; i < 36; i++) {
    const s1 = Math.sin(i * 93.1 + 17.3) * 43758.5453;
    const s2 = Math.sin(i * 179.7 + 41.9) * 43758.5453;
    const s3 = Math.sin(i * 311.3 + 73.1) * 43758.5453;
    canyonDust.push({
      x: ((s1 - Math.floor(s1)) * 2 - 1) * 320,
      z: 18 + (s2 - Math.floor(s2)) * 128,
      phase: (s3 - Math.floor(s3)) * 1300,
    });
  }

  // Input Controller (Keyboard + Smooth Pointer + Gamepad)
  const input = createInputController(canvas, {
    isPlaying: () => gameState === 'playing',
    canAcceptRunActions: () => gameState === 'playing' || gameState === 'paused',
    isModalOpen: () => loadingActive || hangarOpen || gameState === 'paused',
    getPlayerX: () => player.x,
    getRunnerHalfWidth: () => Logic.RUNNER_HALF_WIDTH - 16,
    getViewportWidth: () => viewW,
    onTriggerDash: triggerDash,
    onTriggerOverdrive: triggerOverdrive,
    onTogglePause: () => {
      if (gameState === 'playing') pauseGame();
      else if (gameState === 'paused') resumeGame();
    },
    onCloseTopModal: () => {
      if (loadingActive) {
        dismissLoadingScreen();
        return;
      }
      if (hangarOpen) closeHangar();
      else if (gameState === 'paused') resumeGame();
    },
    onUserGesture: () => {
      audio.ensureAudio();
    },
    onGamepadChange: (connected) => {
      gamepadChip.classList.toggle('hidden', !connected);
    },
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      input.clearInputs();
      if (gameState === 'playing') pauseGame();
      else audio.stopMusic();
      audio.suspendAudio();
    } else {
      audio.resumeAudio();
    }
  });

  function hexToRgb(hex: string) {
    const clean = (hex || '#FF5722').replace('#', '');
    const num = parseInt(clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean, 16);
    return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
  }

  // =====================================================================
  // SWAPPABLE PLAYER SHIP SPRITE (Crisp single sprite + Per-Ship Vector Hardware)
  // =====================================================================
  const shipSpriteCache: Record<string, CachedImageEntry> = Object.create(null);
  let shipSpriteLastMode: 'sprite' | 'procedural' = 'procedural';
  let shipSpriteLastSrc: string | null = null;
  let shipSpriteLastStatus = 'none';
  const shipDrawMetricsScratch = { drawW: 0, drawH: 0, drawX: 0, drawY: 0, pivotX: 0, pivotY: 0 };
  const shipLocalPtScratch = { x: 0, y: 0 };
  const shipNozzlesScratch = Array.from({ length: 4 }, () => ({ x: 0, y: 0, radiusScale: 1, primary: false }));
  let shipNozzlesCount = 0;
  const shipCoreScratch = { x: 0, y: 0, valid: false };
  const shipMuzzleScratch = { x: 0, y: 0 };
  const shipBankSpringScratch = { angle: 0, velocity: 0 };
  const shipShadowScratch = { rx: 44, ry: 11.5, alpha: 0.48, offsetX: 0 };
  const shipMeshPtsScratch = Array.from({ length: 12 }, () => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }));
  const shipMeshDrawListScratch = Array.from({ length: 12 }, () => ({ f: null as { idx: number[]; kind: string } | null, z: 0, shade: 1, spec: 0 }));

  function getCachedShipSpriteEntry(src: string | null): CachedImageEntry | null {
    if (!src) return null;
    let entry = shipSpriteCache[src];
    if (!entry) {
      const img = new Image();
      img.decoding = 'async';
      entry = {
        src,
        img,
        status: 'loading',
        baked: Object.create(null),
        variants: Object.create(null),
        sectorMips: Object.create(null),
      };
      shipSpriteCache[src] = entry;
      const markReady = () => {
        entry.status = img.naturalWidth > 0 && img.naturalHeight > 0 ? 'ready' : 'error';
      };
      img.onload = () => {
        if (typeof img.decode === 'function') {
          img.decode().then(markReady, markReady);
        } else {
          markReady();
        }
      };
      img.onerror = () => {
        entry.status = 'error';
      };
      img.src = src;
    }
    return entry;
  }

  function getBakedShipSpriteVariant(
    entry: CachedImageEntry,
    shipDef: ShipConfig,
    cfg: ShipSpriteConfig,
    kind: 'base' | 'hitFlash' | 'ghost'
  ): HTMLCanvasElement | HTMLImageElement {
    const tintHex = (cfg.shipTints && cfg.shipTints[shipDef.id]) || null;
    const tintStr = Math.max(0, Math.min(0.5, typeof cfg.tintStrength === 'number' ? cfg.tintStrength : 0.22));
    const sunRim = cfg.polish && typeof cfg.polish.sunsetRimStrength === 'number' ? cfg.polish.sunsetRimStrength : 0.55;
    const cyanRim = cfg.polish && typeof cfg.polish.cyanBounceRimStrength === 'number' ? cfg.polish.cyanBounceRimStrength : 0.36;
    const key = kind + '|' + shipDef.id + '|' + (tintHex || 'none') + '|' + tintStr + '|' + sunRim + '|' + cyanRim;
    if (entry.variants[key]) return entry.variants[key];

    const natW = Math.max(1, entry.img.naturalWidth || 640);
    const natH = Math.max(1, entry.img.naturalHeight || 560);
    let srcDrawable: HTMLCanvasElement | HTMLImageElement = entry.img;
    if (natW > 480) {
      const midW = Math.round(natW * 0.5);
      const midH = Math.round(natH * 0.5);
      const mid = document.createElement('canvas');
      mid.width = midW;
      mid.height = midH;
      const midCtx = mid.getContext('2d');
      if (midCtx) {
        midCtx.imageSmoothingEnabled = true;
        midCtx.imageSmoothingQuality = 'high';
        midCtx.drawImage(entry.img, 0, 0, midW, midH);
        srcDrawable = mid;
      }
    }
    const w = Math.min(320, natW);
    const h = Math.max(1, Math.round(w * (natH / natW)));
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const octx = off.getContext('2d');
    if (!octx) return entry.img;
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';

    if (kind === 'hitFlash' || kind === 'ghost') {
      octx.drawImage(srcDrawable, 0, 0, w, h);
      octx.globalCompositeOperation = 'source-in';
      octx.fillStyle = kind === 'hitFlash' ? '#FFFFFF' : '#FFB703';
      octx.fillRect(0, 0, w, h);
      entry.variants[key] = off;
      return off;
    }

    const rimShift = Math.max(1.2, Math.round(h * 0.0045));
    if (sunRim > 0.01 || cyanRim > 0.01) {
      const maskCanvas = document.createElement('canvas');
      maskCanvas.width = w;
      maskCanvas.height = h;
      const mctx = maskCanvas.getContext('2d');
      if (mctx) {
        if (sunRim > 0.01) {
          mctx.clearRect(0, 0, w, h);
          mctx.globalCompositeOperation = 'source-over';
          mctx.drawImage(srcDrawable, 0, 0, w, h);
          mctx.globalCompositeOperation = 'source-in';
          mctx.fillStyle = '#FFD29E';
          mctx.fillRect(0, 0, w, h);
          octx.save();
          octx.globalAlpha = Math.min(0.42, sunRim * 0.6);
          octx.drawImage(maskCanvas, 0, -rimShift);
          octx.restore();
        }
        if (cyanRim > 0.01) {
          mctx.clearRect(0, 0, w, h);
          mctx.globalCompositeOperation = 'source-over';
          mctx.drawImage(srcDrawable, 0, 0, w, h);
          mctx.globalCompositeOperation = 'source-in';
          mctx.fillStyle = '#48E8D6';
          mctx.fillRect(0, 0, w, h);
          octx.save();
          octx.globalAlpha = Math.min(0.34, cyanRim * 0.54);
          octx.drawImage(maskCanvas, 0, rimShift);
          octx.restore();
        }
      }
    }

    octx.globalCompositeOperation = 'source-over';
    octx.globalAlpha = 1;
    octx.drawImage(srcDrawable, 0, 0, w, h);

    if (tintHex && tintStr > 0.001) {
      octx.globalCompositeOperation = 'source-atop';
      octx.globalAlpha = tintStr;
      octx.fillStyle = tintHex;
      octx.fillRect(0, 0, w, h);
    }

    entry.variants[key] = off;
    return off;
  }

  /**
   * Renders crisp ship-specific vector hardware directly inside the sprite transform matrix
   * so all 4 ships have distinct silhouettes without blurring or ghosting.
   */
  function drawShipHardwareOverlay(
    tCtx: CanvasRenderingContext2D,
    drawW: number,
    drawH: number,
    drawX: number,
    drawY: number,
    shipDef: ShipConfig,
    isHitFlash: boolean
  ) {
    if (isHitFlash) return;
    const cx = drawX + drawW * 0.5;
    const cy = drawY + drawH * 0.5;
    tCtx.save();
    tCtx.translate(cx, cy);
    tCtx.lineJoin = 'round';
    tCtx.lineCap = 'round';

    if (shipDef.id === 'solaris') {
      // Swept golden speed needle winglets
      tCtx.fillStyle = '#2B2110';
      tCtx.strokeStyle = '#FFB703';
      tCtx.lineWidth = Math.max(1.4, drawW * 0.02);
      for (const s of [-1, 1]) {
        tCtx.beginPath();
        tCtx.moveTo(s * drawW * 0.38, drawH * 0.02);
        tCtx.lineTo(s * drawW * 0.56, drawH * 0.24);
        tCtx.lineTo(s * drawW * 0.44, drawH * 0.34);
        tCtx.lineTo(s * drawW * 0.32, drawH * 0.16);
        tCtx.closePath();
        tCtx.fill();
        tCtx.stroke();
      }
    } else if (shipDef.id === 'apex') {
      // Twin crimson wing-mounted missile rack pods
      for (const s of [-1, 1]) {
        tCtx.fillStyle = '#2A161D';
        tCtx.strokeStyle = '#EF4444';
        tCtx.lineWidth = Math.max(1.4, drawW * 0.02);
        tCtx.beginPath();
        tCtx.roundRect(s * drawW * 0.39 - (s > 0 ? 0 : drawW * 0.11), -drawH * 0.06, drawW * 0.11, drawH * 0.28, 3);
        tCtx.fill();
        tCtx.stroke();
        // Crimson missile warhead tip
        tCtx.fillStyle = '#FCA5A5';
        tCtx.beginPath();
        tCtx.arc(s * drawW * 0.445, -drawH * 0.07, Math.max(2, drawW * 0.024), 0, Math.PI * 2);
        tCtx.fill();
      }
    } else if (shipDef.id === 'aegis') {
      // Armored emerald hexagonal flank bucklers
      tCtx.fillStyle = '#132A24';
      tCtx.strokeStyle = '#10B981';
      tCtx.lineWidth = Math.max(1.6, drawW * 0.022);
      for (const s of [-1, 1]) {
        tCtx.beginPath();
        tCtx.moveTo(s * drawW * 0.42, -drawH * 0.12);
        tCtx.lineTo(s * drawW * 0.55, 0);
        tCtx.lineTo(s * drawW * 0.55, drawH * 0.24);
        tCtx.lineTo(s * drawW * 0.41, drawH * 0.32);
        tCtx.closePath();
        tCtx.fill();
        tCtx.stroke();
      }
    } else {
      // Valkyrie-01 warm orange forward aero stabilizers
      tCtx.strokeStyle = 'rgba(255, 118, 66, 0.85)';
      tCtx.lineWidth = Math.max(1.4, drawW * 0.018);
      for (const s of [-1, 1]) {
        tCtx.beginPath();
        tCtx.moveTo(s * drawW * 0.14, -drawH * 0.22);
        tCtx.lineTo(s * drawW * 0.28, -drawH * 0.08);
        tCtx.stroke();
      }
    }
    tCtx.restore();
  }

  function drawShipSpriteIfReady(
    tCtx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    renderScale: number,
    rollRad: number,
    pitchShift: number,
    shipDef: ShipConfig,
    timeSec: number,
    opts?: { hangar?: boolean; ghostAlpha?: number; hitFlash?: boolean; dashing?: boolean; overdrive?: boolean; boosting?: boolean }
  ): boolean {
    const cfgOpts = opts || {};
    const src = resolveShipSpriteSrc(shipDef.id, SHIP_SPRITE_CONFIG, Boolean(cfgOpts.hangar));
    if (!cfgOpts.ghostAlpha && !cfgOpts.hangar) {
      shipSpriteLastSrc = src;
    }
    if (!src) {
      if (!cfgOpts.ghostAlpha && !cfgOpts.hangar) {
        shipSpriteLastMode = 'procedural';
        shipSpriteLastStatus = 'none';
      }
      shipNozzlesCount = 0;
      shipCoreScratch.valid = false;
      return false;
    }

    const entry = getCachedShipSpriteEntry(src);
    if (!cfgOpts.ghostAlpha && !cfgOpts.hangar) {
      shipSpriteLastStatus = entry ? entry.status : 'error';
    }
    if (!entry || entry.status !== 'ready' || !entry.img.complete || entry.img.naturalWidth <= 0) {
      if (!cfgOpts.ghostAlpha && !cfgOpts.hangar) {
        shipSpriteLastMode = 'procedural';
      }
      shipNozzlesCount = 0;
      shipCoreScratch.valid = false;
      return false;
    }

    if (!cfgOpts.ghostAlpha && !cfgOpts.hangar) {
      shipSpriteLastMode = 'sprite';
    }
    const cfg = SHIP_SPRITE_CONFIG;
    const py = cy + (pitchShift || 0);
    const m = computeShipSpriteDrawMetrics(
      cx,
      py,
      entry.img.naturalWidth,
      entry.img.naturalHeight,
      renderScale,
      cfg,
      shipDrawMetricsScratch
    );
    const bankScaleX = 1 - Math.min(0.22, Math.abs(rollRad) * (cfg.bankForeshortenStrength || 0.13));
    const bankSkewX = -rollRad * (typeof cfg.bankSkewStrength === 'number' ? cfg.bankSkewStrength : 0.14);
    const variantKind = cfgOpts.ghostAlpha ? 'ghost' : cfgOpts.hitFlash ? 'hitFlash' : 'base';
    const imgSource = getBakedShipSpriteVariant(entry, shipDef, cfg, variantKind);

    tCtx.save();
    if (cfgOpts.ghostAlpha) tCtx.globalAlpha = cfgOpts.ghostAlpha;
    tCtx.translate(m.pivotX, m.pivotY);
    tCtx.rotate(rollRad);
    tCtx.transform(bankScaleX, 0, bankSkewX, 1, 0, 0);
    if (!cfgOpts.ghostAlpha) {
      drawShipHardwareOverlay(tCtx, m.drawW, m.drawH, m.drawX, m.drawY, shipDef, Boolean(cfgOpts.hitFlash));
    }
    tCtx.imageSmoothingEnabled = true;
    tCtx.imageSmoothingQuality = 'high';
    tCtx.drawImage(imgSource, m.drawX, m.drawY, m.drawW, m.drawH);
    tCtx.restore();

    if (!cfgOpts.ghostAlpha && cfg.core) {
      const cp = transformShipLocalPoint(
        cfg.core,
        m.pivotX,
        m.pivotY,
        m.drawW,
        m.drawH,
        rollRad,
        bankScaleX,
        cfg,
        shipLocalPtScratch,
        bankSkewX
      );
      shipCoreScratch.x = cp.x;
      shipCoreScratch.y = cp.y;
      shipCoreScratch.valid = true;
    } else {
      shipCoreScratch.valid = false;
    }

    shipNozzlesCount = 0;
    if (!cfgOpts.ghostAlpha && cfg.engineNozzles && cfg.engineNozzles.length > 0) {
      const engColor = cfgOpts.dashing ? '#FFF5D6' : cfgOpts.overdrive ? '#FFB703' : shipDef.engineColor || '#FFB703';
      const engRgb = hexToRgb(engColor);
      const pulse = 0.96 + Math.sin(timeSec * 14) * 0.055;
      const baseScale = m.drawW * 0.31;
      const isTwin = cfg.engineNozzles.length === 2;
      const thrustBoost = cfgOpts.dashing ? 1.55 : cfgOpts.overdrive ? 1.35 : cfgOpts.boosting ? 1.28 : 1.0;
      const gimbalAng = -rollRad * 0.42;
      tCtx.save();
      const nCount = Math.min(shipNozzlesScratch.length, cfg.engineNozzles.length);
      for (let ni = 0; ni < nCount; ni++) {
        const nz = cfg.engineNozzles[ni];
        const np = transformShipLocalPoint(
          nz,
          m.pivotX,
          m.pivotY,
          m.drawW,
          m.drawH,
          rollRad,
          bankScaleX,
          cfg,
          shipLocalPtScratch,
          bankSkewX
        );
        const slot = shipNozzlesScratch[shipNozzlesCount++];
        slot.x = np.x;
        slot.y = np.y;
        slot.radiusScale = nz.radiusScale || 1;
        slot.primary = Boolean(nz.primary);

        const nr = Math.max(2.0, baseScale * (isTwin ? 0.135 : 0.145) * (nz.radiusScale || 1) * (cfgOpts.dashing ? 1.18 : 1.0) * pulse);
        const coneLen = nr * 4.4 * thrustBoost * pulse;
        const coneW = nr * 1.15;

        tCtx.save();
        tCtx.translate(np.x, np.y);
        tCtx.rotate(gimbalAng);
        const plumeGrad = tCtx.createLinearGradient(0, 0, 0, coneLen);
        plumeGrad.addColorStop(0, 'rgba(255, 248, 224, 0.94)');
        plumeGrad.addColorStop(0.28, 'rgba(' + engRgb.r + ',' + engRgb.g + ',' + engRgb.b + ', 0.72)');
        plumeGrad.addColorStop(0.75, 'rgba(255, 93, 50, 0.22)');
        plumeGrad.addColorStop(1, 'rgba(255, 93, 50, 0)');
        tCtx.fillStyle = plumeGrad;
        tCtx.beginPath();
        tCtx.moveTo(-coneW * 0.72, 0);
        tCtx.lineTo(coneW * 0.72, 0);
        tCtx.lineTo(0, coneLen);
        tCtx.closePath();
        tCtx.fill();

        tCtx.fillStyle = '#FFFDF2';
        tCtx.beginPath();
        tCtx.ellipse(0, nr * 0.45, coneW * 0.36, nr * 0.85 * thrustBoost, 0, 0, Math.PI * 2);
        tCtx.fill();
        tCtx.restore();

        const bloomR = nr * (isTwin ? 1.75 : nz.primary ? 1.95 : 1.55);
        const grad = tCtx.createRadialGradient(np.x, np.y + nr * 0.25, nr * 0.12, np.x, np.y + nr * 0.45, bloomR);
        grad.addColorStop(0, 'rgba(255, 244, 214, 0.78)');
        grad.addColorStop(0.36, 'rgba(' + engRgb.r + ',' + engRgb.g + ',' + engRgb.b + ', 0.48)');
        grad.addColorStop(1, 'rgba(232, 118, 42, 0)');
        tCtx.fillStyle = grad;
        tCtx.beginPath();
        tCtx.arc(np.x, np.y + nr * 0.3, bloomR, 0, Math.PI * 2);
        tCtx.fill();
      }
      tCtx.restore();
    }
    return true;
  }

  function getShip3DMesh(meshType: ShipConfig['meshType']) {
    if (meshType === 'needle') {
      return {
        verts: [
          [0, 0.02, 1.65],
          [-0.28, 0.22, 0.35],
          [0.28, 0.22, 0.35],
          [0, 0.36, -0.35],
          [-1.08, -0.02, -0.78],
          [1.08, -0.02, -0.78],
          [-0.36, -0.15, -0.82],
          [0.36, -0.15, -0.82],
          [0, -0.22, 0.25],
        ],
        faces: [
          { idx: [0, 2, 1], kind: 'canopy' },
          { idx: [1, 2, 3], kind: 'canopy' },
          { idx: [0, 1, 4], kind: 'stripe' },
          { idx: [0, 5, 2], kind: 'stripe' },
          { idx: [1, 3, 6], kind: 'hull' },
          { idx: [2, 7, 3], kind: 'hull' },
          { idx: [4, 1, 6], kind: 'trim' },
          { idx: [5, 7, 2], kind: 'trim' },
          { idx: [6, 3, 7], kind: 'trim' },
        ],
      };
    }
    if (meshType === 'heavy') {
      return {
        verts: [
          [0, 0.04, 1.28],
          [-0.52, 0.26, 0.45],
          [0.52, 0.26, 0.45],
          [-0.44, 0.32, -0.72],
          [0.44, 0.32, -0.72],
          [-1.24, 0.04, -0.42],
          [1.24, 0.04, -0.42],
          [-0.5, -0.22, -0.78],
          [0.5, -0.22, -0.78],
          [0, -0.24, 0.55],
        ],
        faces: [
          { idx: [0, 2, 1], kind: 'canopy' },
          { idx: [1, 2, 4, 3], kind: 'hull' },
          { idx: [0, 1, 5], kind: 'stripe' },
          { idx: [0, 6, 2], kind: 'stripe' },
          { idx: [1, 3, 5], kind: 'hull' },
          { idx: [2, 6, 4], kind: 'hull' },
          { idx: [3, 4, 8, 7], kind: 'trim' },
          { idx: [5, 3, 7], kind: 'trim' },
          { idx: [6, 8, 4], kind: 'trim' },
        ],
      };
    }
    if (meshType === 'wings') {
      return {
        verts: [
          [0, 0.02, 1.52],
          [-0.32, 0.24, 0.28],
          [0.32, 0.24, 0.28],
          [0, 0.4, -0.36],
          [-1.46, 0.24, -0.6],
          [1.46, 0.24, -0.6],
          [-0.48, -0.18, -0.82],
          [0.48, -0.18, -0.82],
          [0, -0.22, 0.25],
        ],
        faces: [
          { idx: [0, 2, 1], kind: 'canopy' },
          { idx: [1, 2, 3], kind: 'canopy' },
          { idx: [0, 1, 4], kind: 'hull' },
          { idx: [0, 5, 2], kind: 'hull' },
          { idx: [1, 3, 6], kind: 'stripe' },
          { idx: [2, 7, 3], kind: 'stripe' },
          { idx: [1, 6, 4], kind: 'trim' },
          { idx: [2, 5, 7], kind: 'trim' },
          { idx: [6, 7, 3], kind: 'trim' },
        ],
      };
    }
    return {
      verts: [
        [0, 0.02, 1.48],
        [-0.34, 0.24, 0.3],
        [0.34, 0.24, 0.3],
        [0, 0.38, -0.4],
        [-1.3, -0.04, -0.66],
        [1.3, -0.04, -0.66],
        [-0.44, -0.16, -0.78],
        [0.44, -0.16, -0.78],
        [0, -0.22, 0.2],
      ],
      faces: [
        { idx: [0, 2, 1], kind: 'canopy' },
        { idx: [1, 2, 3], kind: 'canopy' },
        { idx: [0, 1, 4], kind: 'hull' },
        { idx: [0, 5, 2], kind: 'hull' },
        { idx: [1, 3, 6], kind: 'stripe' },
        { idx: [2, 7, 3], kind: 'stripe' },
        { idx: [4, 1, 6], kind: 'hull' },
        { idx: [5, 7, 2], kind: 'hull' },
        { idx: [6, 3, 7], kind: 'trim' },
      ],
    };
  }

  function render3DShip(
    tCtx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    scale: number,
    yaw: number,
    pitch: number,
    roll: number,
    shipDef: ShipConfig,
    timeSec: number,
    opts?: { ghostAlpha?: number; ghostColor?: string; hitFlash?: boolean; dashing?: boolean; overdrive?: boolean }
  ) {
    const cfg = opts || {};
    const mesh = getShip3DMesh(shipDef.meshType);
    const cyaw = Math.cos(yaw);
    const syaw = Math.sin(yaw);
    const cpitch = Math.cos(pitch);
    const spitch = Math.sin(pitch);
    const croll = Math.cos(roll);
    const sroll = Math.sin(roll);

    function projInto(v: number[], out: { x: number; y: number; z: number; vx: number; vy: number; vz: number }) {
      const x1 = v[0] * croll - v[1] * sroll;
      const y1 = v[0] * sroll + v[1] * croll;
      const z1 = v[2];
      const x2 = x1 * cyaw + z1 * syaw;
      const y2 = y1;
      const z2 = -x1 * syaw + z1 * cyaw;
      const x3 = x2;
      const y3 = y2 * cpitch - z2 * spitch;
      const z3 = y2 * spitch + z2 * cpitch;
      const persp = 3.8 / (4.4 - z3);
      out.x = cx + x3 * scale * persp;
      out.y = cy - y3 * scale * persp;
      out.z = z3;
      out.vx = x3;
      out.vy = y3;
      out.vz = z3;
      return out;
    }

    for (let vi = 0; vi < mesh.verts.length; vi++) {
      projInto(mesh.verts[vi], shipMeshPtsScratch[vi]);
    }
    const hullRgb = hexToRgb(shipDef.hullColor || '#F4F1EA');
    const trimRgb = hexToRgb(shipDef.trimColor || '#2B3340');
    const stripeRgb = hexToRgb(cfg.overdrive ? '#FFB703' : shipDef.stripeColor || '#FF5722');
    const engColor = cfg.dashing ? '#FFF5D6' : cfg.overdrive ? '#FFB703' : shipDef.engineColor || '#FFB703';
    const engRgb = hexToRgb(engColor);

    if (cfg.ghostAlpha) {
      tCtx.save();
      tCtx.globalAlpha = cfg.ghostAlpha;
      tCtx.strokeStyle = cfg.ghostColor || shipDef.stripeColor;
      tCtx.lineWidth = 1.6;
      for (let i = 0; i < mesh.faces.length; i++) {
        const f = mesh.faces[i];
        tCtx.beginPath();
        for (let k = 0; k < f.idx.length; k++) {
          const p = shipMeshPtsScratch[f.idx[k]];
          if (k === 0) tCtx.moveTo(p.x, p.y);
          else tCtx.lineTo(p.x, p.y);
        }
        tCtx.closePath();
        tCtx.stroke();
      }
      tCtx.restore();
      return;
    }

    const lx = -0.3;
    const ly = 0.72;
    const lz = -0.62;
    const fCount = mesh.faces.length;
    for (let i = 0; i < fCount; i++) {
      const f = mesh.faces[i];
      const p0 = shipMeshPtsScratch[f.idx[0]];
      const p1 = shipMeshPtsScratch[f.idx[1]];
      const p2 = shipMeshPtsScratch[f.idx[2]];
      let zAvg = 0;
      for (let k = 0; k < f.idx.length; k++) zAvg += shipMeshPtsScratch[f.idx[k]].z;
      zAvg /= f.idx.length;
      const ux = p1.vx - p0.vx;
      const uy = p1.vy - p0.vy;
      const uz = p1.vz - p0.vz;
      const wx = p2.vx - p0.vx;
      const wy = p2.vy - p0.vy;
      const wz = p2.vz - p0.vz;
      let nx = uy * wz - uz * wy;
      let ny = uz * wx - ux * wz;
      let nz = ux * wy - uy * wx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      const ndotl = Math.abs(nx * lx + ny * ly + nz * lz);
      const slot = shipMeshDrawListScratch[i];
      slot.f = f;
      slot.z = zAvg;
      slot.shade = 0.64 + ndotl * 0.36;
      slot.spec = ndotl * ndotl * ndotl;
    }
    for (let i = 1; i < fCount; i++) {
      const cur = shipMeshDrawListScratch[i];
      let j = i - 1;
      while (j >= 0 && shipMeshDrawListScratch[j].z > cur.z) {
        shipMeshDrawListScratch[j + 1] = shipMeshDrawListScratch[j];
        j--;
      }
      shipMeshDrawListScratch[j + 1] = cur;
    }

    const polishCfg = SHIP_SPRITE_CONFIG.polish;
    const sunRim = Math.max(0, Math.min(1, polishCfg.sunsetRimStrength));
    const cyanRim = Math.max(0, Math.min(1, polishCfg.cyanBounceRimStrength));

    tCtx.save();
    tCtx.lineJoin = 'round';
    for (let i = 0; i < fCount; i++) {
      const it = shipMeshDrawListScratch[i];
      const f = it.f;
      if (!f) continue;
      const s = it.shade;
      const sp = it.spec;
      tCtx.beginPath();
      for (let k = 0; k < f.idx.length; k++) {
        const p = shipMeshPtsScratch[f.idx[k]];
        if (k === 0) tCtx.moveTo(p.x, p.y);
        else tCtx.lineTo(p.x, p.y);
      }
      tCtx.closePath();

      if (cfg.hitFlash) {
        tCtx.fillStyle = '#FFFFFF';
      } else if (f.kind === 'canopy') {
        const cR = Math.min(255, Math.round(32 + sp * 175));
        const cG = Math.min(255, Math.round(42 + sp * 155));
        const cB = Math.min(255, Math.round(62 + sp * 115));
        tCtx.fillStyle = 'rgb(' + cR + ',' + cG + ',' + cB + ')';
      } else if (f.kind === 'stripe') {
        tCtx.fillStyle =
          'rgb(' +
          Math.min(255, Math.round(stripeRgb.r * s + sp * 42)) +
          ',' +
          Math.min(255, Math.round(stripeRgb.g * s + sp * 30)) +
          ',' +
          Math.min(255, Math.round(stripeRgb.b * s + sp * 20)) +
          ')';
      } else if (f.kind === 'trim') {
        tCtx.fillStyle =
          'rgb(' +
          Math.min(255, Math.round(trimRgb.r * s + sp * 28)) +
          ',' +
          Math.min(255, Math.round(trimRgb.g * s + sp * 28)) +
          ',' +
          Math.min(255, Math.round(trimRgb.b * s + sp * 32)) +
          ')';
      } else {
        tCtx.fillStyle =
          'rgb(' +
          Math.min(255, Math.round(hullRgb.r * s + sp * 24)) +
          ',' +
          Math.min(255, Math.round(hullRgb.g * s + sp * 22)) +
          ',' +
          Math.min(255, Math.round(hullRgb.b * s + sp * 18)) +
          ')';
      }
      tCtx.fill();
      tCtx.strokeStyle = cfg.hitFlash ? '#FFFFFF' : 'rgba(20, 22, 29, 0.72)';
      tCtx.lineWidth = 1.2;
      tCtx.stroke();
    }

    if (!cfg.hitFlash) {
      const isHeavy = shipDef.meshType === 'heavy';
      const pNose = shipMeshPtsScratch[0];
      const pCanL = shipMeshPtsScratch[1];
      const pCanR = shipMeshPtsScratch[2];
      const pSpine = shipMeshPtsScratch[3];
      const pWingL = shipMeshPtsScratch[isHeavy ? 5 : 4];
      const pWingR = shipMeshPtsScratch[isHeavy ? 6 : 5];
      const pRearL = shipMeshPtsScratch[isHeavy ? 7 : 6];
      const pRearR = shipMeshPtsScratch[isHeavy ? 8 : 7];

      if (sunRim > 0.01) {
        tCtx.lineCap = 'round';
        tCtx.strokeStyle = 'rgba(255, 208, 152, ' + (0.62 * sunRim).toFixed(3) + ')';
        tCtx.lineWidth = Math.max(1.1, scale * 0.036);
        tCtx.beginPath();
        tCtx.moveTo(pWingL.x, pWingL.y);
        tCtx.lineTo(pNose.x, pNose.y);
        tCtx.lineTo(pWingR.x, pWingR.y);
        tCtx.moveTo(pCanL.x, pCanL.y);
        tCtx.lineTo(pCanR.x, pCanR.y);
        if (!isHeavy) {
          tCtx.moveTo(pNose.x, pNose.y);
          tCtx.lineTo(pSpine.x, pSpine.y);
        }
        tCtx.stroke();
      }
      if (cyanRim > 0.01) {
        tCtx.lineCap = 'round';
        tCtx.strokeStyle = 'rgba(72, 232, 214, ' + (0.48 * cyanRim).toFixed(3) + ')';
        tCtx.lineWidth = Math.max(1.0, scale * 0.03);
        tCtx.beginPath();
        tCtx.moveTo(pWingL.x, pWingL.y);
        tCtx.lineTo(pRearL.x, pRearL.y);
        tCtx.lineTo(pRearR.x, pRearR.y);
        tCtx.lineTo(pWingR.x, pWingR.y);
        tCtx.stroke();
      }
    }

    const pulse = 0.96 + Math.sin(timeSec * 11) * 0.045;
    const nozzles =
      shipDef.meshType === 'heavy'
        ? [[-0.28, -0.04, -0.78], [0.28, -0.04, -0.78]]
        : [[0, -0.02, -0.78], [-0.26, -0.05, -0.76], [0.26, -0.05, -0.76]];
    const nzPt = shipMeshPtsScratch[11];
    for (let ni = 0; ni < nozzles.length; ni++) {
      const isMain = ni === 0 && nozzles.length === 3;
      const np = projInto(nozzles[ni], nzPt);
      const nr = Math.max(2.0, scale * (isMain ? 0.145 : 0.095) * (cfg.dashing ? 1.18 : 1.0) * pulse);
      const bloomR = nr * (isMain ? 2.05 : 1.65);
      const grad = tCtx.createRadialGradient(np.x, np.y, nr * 0.12, np.x, np.y, bloomR);
      grad.addColorStop(0, 'rgba(255, 244, 214, 0.86)');
      grad.addColorStop(0.34, 'rgba(' + engRgb.r + ',' + engRgb.g + ',' + engRgb.b + ', 0.56)');
      grad.addColorStop(0.72, 'rgba(232, 118, 42, 0.12)');
      grad.addColorStop(1, 'rgba(232, 118, 42, 0)');
      tCtx.fillStyle = grad;
      tCtx.beginPath();
      tCtx.arc(np.x, np.y, bloomR, 0, Math.PI * 2);
      tCtx.fill();
      tCtx.fillStyle = '#FFEBC2';
      tCtx.beginPath();
      tCtx.arc(np.x, np.y, nr * 0.36, 0, Math.PI * 2);
      tCtx.fill();
    }
    tCtx.restore();
  }

  function getEquippedShip(): ShipConfig {
    return Logic.SHIP_CATALOG.find((s) => s.id === saveState.selectedShip) || Logic.SHIP_CATALOG[0];
  }

  // =====================================================================
  // CORE RUNNER SIMULATION & STATE TRANSITIONS
  // =====================================================================
  function syncModalInertAndFocus(focusTarget: HTMLElement | null) {
    const anyModal = loadingActive || hangarOpen || gameState === 'paused' || gameState === 'gameover';
    titleScreen.inert = anyModal || gameState !== 'title';
    hudLayer.inert = anyModal || (gameState !== 'playing' && gameState !== 'paused');
    if (focusTarget && typeof focusTarget.focus === 'function') {
      requestAnimationFrame(() => {
        try {
          focusTarget.focus({ preventScroll: true });
        } catch {}
      });
    }
  }

  function setGameState(next: 'title' | 'playing' | 'paused' | 'gameover') {
    gameState = next;
    document.body.dataset.state = next;
    titleScreen.classList.toggle('hidden', next !== 'title');
    hudLayer.classList.toggle('hidden', next !== 'playing' && next !== 'paused');
    pauseModal.classList.toggle('hidden', next !== 'paused');
    summaryModal.classList.toggle('hidden', next !== 'gameover');
    if (next === 'paused') {
      pausedFrameDirty = true;
      syncAudioMixerUI();
      syncModalInertAndFocus(btnResume);
    } else if (next === 'gameover') {
      syncModalInertAndFocus(btnSummaryRetry);
    } else {
      syncModalInertAndFocus(null);
    }
  }

  function startRun() {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    input.clearInputs();
    hangarOpen = false;
    hangarModal.classList.add('hidden');

    endlessSector = 1;
    endlessLoop = 0;
    stats = Logic.createRunStats(saveState);
    const secCfg = Logic.getSectorConfig(getActiveSectorIndex());
    targetDistance = Logic.getStageTargetDistance(selectedMode, getActiveSectorIndex());
    stageStartDistance = 0;

    player.x = 0;
    player.y = 0;
    player.vx = 0;
    input.resetPointer(0);
    player.hp = stats.maxHp;
    player.ghostHp = stats.maxHp;
    player.shield = stats.shieldStart;
    player.bankRoll = 0;
    player.bankVel = 0;
    player.pitchOffset = 0;
    player.fireCooldown = 0;
    player.invulnTimer = 0.6;
    player.hitFlash = 0;
    player.recoil = 0;
    player.dashTimer = 0;
    player.dashCooldown = 0;
    player.dashDir = 0;

    camX = 0;
    cameraRollRad = 0;
    camSurge = 0;
    aberrationFx = 0;
    runDistance = 0;
    score = 0;
    kills = 0;
    gatesTaken = 0;
    runPickupCredits = 0;
    runGrazes = 0;
    runDamageTaken = 0;
    runSquadsCleared = 0;
    overdriveCharge = 0;
    overdriveTimer = 0;
    activeOverdriveId = getEquippedShip().overdriveId;
    odMissileTimer = 0;
    shotCounter = 0;
    boostTimer = 0;
    overclockTaken = false;
    combo = { count: 0, timer: 0, multiplier: 1, maxCombo: 0 };
    victoryFlag = false;
    hitstopTimer = 0;
    shakeTrauma = 0;
    deathDelay = 0;

    obstacles = [];
    gates = [];
    boulders = [];
    enemies = [];
    boss = null;
    projectiles = [];
    enemyBullets = [];
    pickups = [];
    shockwaves = [];
    chainArcs = [];
    dashGhosts = [];
    floatTexts = [];
    squadRemaining = Object.create(null);
    lastSynergyHash = '';
    for (let i = 0; i < TRAIL_LEN; i++) playerTrail[i].valid = false;
    for (let i = 0; i < MAX_PARTICLES; i++) particles[i].active = false;

    nextObstacleY = -620;
    nextGateY = -1280;
    enemySpawnTimer = 0.85;

    bossHud.classList.add('hidden');
    lowHpVignette.classList.remove('active');
    fxFlashOverlay.className = '';
    setGameState('playing');
    showToast(selectedMode === 'endless' ? tr('endlessName') : saveState.language === 'en' ? secCfg.nameEn : secCfg.nameEs);
    audio.ensureAudio();
    audio.setMusicState({
      playing: true,
      sectorIndex: getActiveSectorIndex(),
      comboCount: 0,
      bossActive: false,
      bossPhase: 1,
      overdriveActive: false,
    });
    audio.startMusic();
    updateHudDOM(true);
  }

  function pauseGame() {
    if (gameState !== 'playing') return;
    input.clearInputs();
    audio.stopMusic();
    lastModalFocusTrigger = document.activeElement;
    pauseSectorTag.textContent = selectedMode === 'endless' ? '∞ · S' + endlessSector : 'S' + selectedSector;
    setGameState('paused');
  }

  function resumeGame() {
    if (gameState !== 'paused') return;
    setGameState('playing');
    audio.setMusicState({ playing: true, sectorIndex: getActiveSectorIndex() });
    audio.startMusic();
  }

  function returnToTitle() {
    input.clearInputs();
    audio.stopMusic();
    overdriveTimer = 0;
    odMissileTimer = 0;
    boostTimer = 0;
    overclockTaken = false;
    camSurge = 0;
    cameraRollRad = 0;
    aberrationFx = 0;
    shakeTrauma = 0;
    hitstopTimer = 0;
    deathDelay = 0;
    victoryFlag = false;
    toastTimer = 0;
    player.x = 0;
    player.vx = 0;
    player.dashTimer = 0;
    player.dashCooldown = 0;
    player.hitFlash = 0;
    player.invulnTimer = 0;
    player.shield = 0;
    player.recoil = 0;
    stats = Logic.createRunStats(saveState);
    obstacles = [];
    gates = [];
    boulders = [];
    enemies = [];
    boss = null;
    projectiles = [];
    enemyBullets = [];
    pickups = [];
    shockwaves = [];
    chainArcs = [];
    dashGhosts = [];
    floatTexts = [];
    squadRemaining = Object.create(null);
    lastSynergyHash = '';
    hudSynergyBar.innerHTML = '';
    for (let i = 0; i < TRAIL_LEN; i++) playerTrail[i].valid = false;
    for (let i = 0; i < MAX_PARTICLES; i++) particles[i].active = false;
    bossHud.classList.add('hidden');
    runToast.classList.remove('visible');
    lowHpVignette.classList.remove('active');
    fxFlashOverlay.className = '';
    setGameState('title');
    refreshTitleUI();
  }

  function finishRun(isVictory: boolean) {
    victoryFlag = isVictory;
    audio.stopMusic();
    input.clearInputs();
    const activeSec = getActiveSectorIndex();
    const baseEarned = Logic.calculateRunCredits({
      distance: runDistance,
      kills,
      sectorIndex: activeSec,
      victory: isVictory,
    });
    const grade = Logic.evaluateMissionGrade({
      victory: isVictory,
      kills,
      grazes: runGrazes,
      maxCombo: combo.maxCombo,
      damageTaken: runDamageTaken,
      squadsCleared: runSquadsCleared,
      sectorIndex: activeSec,
      distance: runDistance,
    });
    const totalRunBonus = baseEarned + grade.bonusCredits;
    saveState.credits += totalRunBonus;
    if (score > saveState.bestScore) saveState.bestScore = Math.round(score);
    if (runDistance > saveState.bestDistance) saveState.bestDistance = Math.round(runDistance);

    const rankKey = selectedMode === 'endless' ? 'endless' : 's' + selectedSector;
    const rankOrder: Record<MissionRank, number> = { S: 4, A: 3, B: 2, C: 1 };
    const prevRank = saveState.bestRanks[rankKey];
    if (!prevRank || rankOrder[grade.rank] > rankOrder[prevRank]) {
      saveState.bestRanks[rankKey] = grade.rank;
    }

    if (isVictory && selectedMode === 'campaign') {
      if (saveState.clearedSectors.indexOf(selectedSector) < 0) saveState.clearedSectors.push(selectedSector);
      if (selectedSector >= saveState.unlockedSector && selectedSector < Logic.SECTOR_CATALOG.length) {
        saveState.unlockedSector = selectedSector + 1;
      }
    }
    persistAllSave();
    sendYTScore(score);
    if (isVictory) {
      audio.playSfx(grade.rank === 'S' ? 'rank_s' : 'victory');
    }

    summaryTitle.textContent = isVictory ? tr('victory') : tr('defeat');
    summaryTitle.className = 'modal-title ' + (isVictory ? 'victory' : 'defeat');
    summaryBadge.textContent = selectedMode === 'endless' ? tr('endlessBadge') : 'SECTOR ' + selectedSector;

    summaryRankBadge.textContent = grade.rank;
    summaryRankBadge.className = 'rank-badge rank-' + grade.rank;
    lblSummaryRankCap.textContent = tr('rankCap');
    summaryRankSub.textContent = '+' + grade.bonusCredits + ' ' + tr('rankBonusSuffix');

    summaryObjectivesEl.innerHTML = '';
    const isEn = saveState.language === 'en';
    for (let i = 0; i < grade.objectives.length; i++) {
      const obj = grade.objectives[i];
      const chip = document.createElement('div');
      chip.className = 'obj-chip ' + (obj.done ? 'done' : 'miss');
      chip.innerHTML =
        '<span class="obj-mark">' + (obj.done ? '✓' : '·') + '</span><span>' + (isEn ? obj.labelEn : obj.labelEs) + '</span>';
      summaryObjectivesEl.appendChild(chip);
    }

    sumScore.textContent = Math.round(score).toLocaleString();
    sumDist.textContent = Math.round(runDistance / 10) + 'm';
    sumKills.textContent = String(kills);
    sumCredits.textContent = '+' + (totalRunBonus + runPickupCredits) + ' CR';
    btnSummaryRetry.textContent =
      isVictory && selectedMode === 'campaign' && selectedSector < Logic.SECTOR_CATALOG.length
        ? tr('nextSector')
        : tr('retry');
    setGameState('gameover');
  }

  function triggerDash() {
    if (gameState !== 'playing' || player.dashCooldown > 0 || player.dashTimer > 0) return;
    const st = input.getState();
    const isSolarisChrono = overdriveTimer > 0 && activeOverdriveId === 'chrono_dash';
    player.dashTimer = 0.24;
    player.dashCooldown = isSolarisChrono ? Number((stats.dashCooldown * 0.35).toFixed(2)) : stats.dashCooldown;
    player.invulnTimer = Math.max(player.invulnTimer, 0.36);

    const dir =
      Math.abs(st.moveAxis) > 0.1
        ? Math.sign(st.moveAxis)
        : st.pointerActive && Math.abs(st.pointerTargetX - player.x) > 4
          ? Math.sign(st.pointerTargetX - player.x)
          : player.vx >= 0
            ? 1
            : -1;
    player.dashDir = dir;
    shakeTrauma = Math.min(1, shakeTrauma + 0.22);
    aberrationFx = Math.max(aberrationFx, 0.0028);
    spawnShockwave(player.x, player.y, isSolarisChrono ? 135 : 64, '#FFB703');

    // Solaris Chrono-Dash solar blast
    if (isSolarisChrono) {
      spawnBurst(player.x, player.y, 26, '#FFB703', 16, 210);
      for (let i = enemies.length - 1; i >= 0; i--) {
        const e = enemies[i];
        if (!e.dead && Math.hypot(e.x - player.x, e.y - player.y) < 165) {
          damageEnemy(e, stats.damage * 2.8, false);
        }
      }
      if (boss && !boss.dead && Math.hypot(boss.x - player.x, boss.y - player.y) < 210) {
        damageBoss(stats.damage * 2.4);
      }
    }

    // EMP Dash synergy shockwave vaporizing bullets & shocking nearby foes
    if (stats.dashEmpLevel > 0) {
      const empRadius = 135 + stats.dashEmpLevel * 35;
      spawnShockwave(player.x, player.y, empRadius, '#2CE6C1');
      for (let i = enemyBullets.length - 1; i >= 0; i--) {
        const b = enemyBullets[i];
        if (Math.hypot(b.x - player.x, b.y - player.y) <= empRadius) {
          enemyBullets.splice(i, 1);
          score += 10;
          spawnBurst(b.x, b.y, 24, '#2CE6C1', 3, 70);
        }
      }
      for (let i = enemies.length - 1; i >= 0; i--) {
        const e = enemies[i];
        if (!e.dead && Math.hypot(e.x - player.x, e.y - player.y) <= empRadius) {
          damageEnemy(e, stats.damage * (1.2 + stats.dashEmpLevel * 0.45), false);
        }
      }
      audio.playSfx('emp');
    } else {
      audio.playSfx('dash');
    }

    audio.triggerHaptic(18);
    pulseEl(btnDash, 'burst', 210);
    updateHudDOM(true);
  }

  function triggerOverdrive() {
    if (gameState !== 'playing') return;
    const res = Logic.consumeOverdrive(overdriveCharge);
    if (!res.activated) return;

    const eqShip = getEquippedShip();
    activeOverdriveId = eqShip.overdriveId;
    overdriveCharge = res.charge;
    overdriveTimer = 5.5;
    odMissileTimer = 0.05;
    player.invulnTimer = Math.max(player.invulnTimer, 1.0);
    shakeTrauma = Math.min(1, shakeTrauma + 0.55);
    aberrationFx = Math.max(aberrationFx, 0.0052);
    hitstopTimer = 0.05;

    const odCol = activeOverdriveId === 'aegis_reflect' ? '#10B981' : activeOverdriveId === 'missile_storm' ? '#F472B6' : '#FFB703';
    spawnShockwave(player.x, player.y - 60, 280, odCol);
    spawnBurst(player.x, player.y - 40, 26, odCol, 24, 240);

    if (activeOverdriveId === 'aegis_reflect') {
      player.shield = Math.min(player.maxShield, player.shield + 45);
      // Bounce any bullets inside initial shockwave directly back upward
      for (let i = enemyBullets.length - 1; i >= 0; i--) {
        const b = enemyBullets[i];
        spawnReflectedBullet(b.x, b.y);
      }
      enemyBullets = [];
    } else if (activeOverdriveId === 'chrono_dash') {
      player.dashCooldown = 0;
      enemyBullets = [];
      for (let i = enemies.length - 1; i >= 0; i--) {
        const e = enemies[i];
        if (player.y - e.y < 520) damageEnemy(e, stats.damage * 2.8, true);
      }
    } else {
      // Solar Barrage & Missile Storm wave clear
      enemyBullets = [];
      for (let i = enemies.length - 1; i >= 0; i--) {
        const e = enemies[i];
        if (player.y - e.y < 640) damageEnemy(e, stats.damage * 4.5, true);
      }
      if (boss) damageBoss(stats.damage * 5.0);
    }

    pulseEl(btnOverdrive, 'burst', 220);
    triggerFxFlash('flash-overdrive');
    showToast((saveState.language === 'en' ? eqShip.odNameEn : eqShip.odNameEs).toUpperCase() + '!');
    audio.playSfx('overdrive');
    audio.triggerHaptic([30, 20, 40]);
    updateHudDOM(true);
  }

  function spawnReflectedBullet(bx: number, by: number) {
    projectiles.push({
      x: bx,
      y: by,
      prevX: bx,
      prevY: by,
      vx: (Math.random() - 0.5) * 90,
      vy: -780,
      angle: -Math.PI / 2,
      damage: stats.damage * 1.9,
      color: '#2CE6C1',
      life: 1.1,
      kind: 'reflected',
      pierceLeft: 1,
      hitIds: new Set<number>(),
    });
  }

  function triggerGraze(gx: number, gy: number) {
    runGrazes++;
    const pts = Math.round(25 * combo.multiplier * (stats.grazeMult || 1));
    score += pts;
    overdriveCharge = Logic.addOverdriveCharge(overdriveCharge, 4 * (stats.grazeMult || 1), stats.overdriveGainMult).charge;
    spawnBurst(gx, gy, 24, '#2CE6C1', 5, 95);
    spawnFloatText(gx, gy - 26, tr('graze') + ' +' + pts, '#2CE6C1');
    audio.playSfx('graze');
    audio.triggerHaptic(10);
    updateHudDOM(true);
  }

  function damagePlayer(amount: number) {
    if (player.invulnTimer > 0 || deathDelay > 0) return;
    let rem = Math.round(amount);
    runDamageTaken += rem;
    if (player.shield > 0) {
      const absorbed = Math.min(player.shield, rem);
      player.shield -= absorbed;
      rem -= absorbed;
    }
    if (rem > 0) {
      player.hp = Math.max(0, player.hp - rem);
      combo = { count: 0, timer: 0, multiplier: 1, maxCombo: combo.maxCombo };
    }
    player.invulnTimer = 0.65;
    player.hitFlash = 0.16;
    shakeTrauma = Math.min(1, shakeTrauma + 0.5);
    aberrationFx = Math.max(aberrationFx, 0.0055);
    hitstopTimer = 0.04;
    spawnBurst(player.x, player.y, 24, '#EF4444', 14, 170);
    pulseEl(hudVitalityCard, 'hull-damage', 220);
    triggerFxFlash('flash-hurt');
    audio.playSfx('hurt');
    audio.triggerHaptic([35, 25, 35]);
    if (player.hp <= 0) {
      deathDelay = 0.55;
      spawnShockwave(player.x, player.y, 130, '#FF5722');
      spawnBurst(player.x, player.y, 24, '#FFB703', 30, 240);
    }
    updateHudDOM(true);
  }

  function triggerChainLightning(originEnemy: EnemyEntity, baseDmg: number) {
    if (stats.chainArcLevel <= 0) return;
    const jumps = 1 + stats.chainArcLevel;
    const arcDmg = Math.round(baseDmg * 0.55);
    const hitSet = new Set<number>([originEnemy.id]);
    let cx = originEnemy.x;
    let cy = originEnemy.y;
    let played = false;

    for (let jump = 0; jump < jumps; jump++) {
      let best: EnemyEntity | null = null;
      let bestDist = 175;
      for (let i = 0; i < enemies.length; i++) {
        const cand = enemies[i];
        if (cand.dead || hitSet.has(cand.id)) continue;
        const d = Math.hypot(cand.x - cx, cand.y - cy);
        if (d < bestDist) {
          bestDist = d;
          best = cand;
        }
      }
      if (!best) break;
      hitSet.add(best.id);
      chainArcs.push({ x1: cx, y1: cy, x2: best.x, y2: best.y, color: '#A78BFA', life: 0.14, maxLife: 0.14 });
      cx = best.x;
      cy = best.y;
      damageEnemy(best, arcDmg, true);
      if (!played) {
        audio.playSfx('arc');
        played = true;
      }
    }
  }

  function damageEnemy(e: EnemyEntity, dmg: number, fromSecondary: boolean) {
    if (e.dead) return;
    let finalDmg = dmg;
    let isCrit = false;
    if (!fromSecondary && stats.critChance > 0 && Math.random() < stats.critChance) {
      finalDmg = Math.round(dmg * 1.85);
      isCrit = true;
    }
    e.hp -= finalDmg;
    e.hitFlash = 0.08;
    if (!fromSecondary && stats.chainArcLevel > 0) {
      triggerChainLightning(e, finalDmg);
    }
    if (isCrit) {
      spawnFloatText(e.x, e.y - 16, tr('crit'), '#FACC15');
      audio.playSfx('crit');
    }

    if (e.hp <= 0) {
      e.dead = true;
      kills++;
      combo = Logic.registerComboKill(combo);
      const pts = (e.type === 'carrier' ? 160 : e.type === 'rammer' ? 110 : 75) * combo.multiplier;
      score += pts;
      if (!fromSecondary) {
        overdriveCharge = Logic.addOverdriveCharge(overdriveCharge, e.type === 'carrier' ? 14 : 7, stats.overdriveGainMult).charge;
      }
      hitstopTimer = Math.max(hitstopTimer, 0.025);
      shakeTrauma = Math.min(1, shakeTrauma + 0.16);
      spawnBurst(e.x, e.y, 24, e.color, 14, 150);
      spawnShockwave(e.x, e.y, 44, e.color);
      spawnFloatText(e.x, e.y, '+' + pts, '#FFB703');
      pulseEl(hudScore, 'pop', 180);
      audio.playSfx('kill');

      if (e.squadId !== null && squadRemaining[e.squadId] !== undefined) {
        squadRemaining[e.squadId] -= 1;
        if (squadRemaining[e.squadId] <= 0) {
          delete squadRemaining[e.squadId];
          runSquadsCleared++;
          saveState.credits += 25;
          runPickupCredits += 25;
          score += 300 * combo.multiplier;
          overdriveCharge = Logic.addOverdriveCharge(overdriveCharge, 18, stats.overdriveGainMult).charge;
          spawnShockwave(e.x, e.y, 120, '#2CE6C1');
          showToast(tr('squadWiped'));
          audio.playSfx('squad');
        }
      }

      if (e.type === 'carrier' || Math.random() < 0.14) {
        pickups.push({
          id: nextEntityId++,
          x: e.x,
          y: e.y,
          kind: Math.random() < 0.5 ? 'repair' : 'credit',
        });
      }
    } else {
      audio.playSfx('hit');
    }
  }

  function damageBoss(dmg: number) {
    if (!boss || boss.dead) return;
    boss.hp = Math.max(0, boss.hp - dmg);
    boss.hitFlash = 0.07;
    const newPhase = Logic.getBossPhase(boss.hp, boss.maxHp) as 1 | 2;
    if (newPhase === 2 && boss.phase === 1) {
      boss.phase = 2;
      shakeTrauma = Math.min(1, shakeTrauma + 0.65);
      aberrationFx = Math.max(aberrationFx, 0.0048);
      hitstopTimer = 0.07;
      spawnShockwave(boss.x, boss.y, 180, boss.profile.phase2Color);
      showToast(tr('phase2'));
      audio.playSfx('boss');
    }
    if (boss.hp <= 0) {
      boss.dead = true;
      kills += 5;
      score += 1800 * getActiveSectorIndex() * getEndlessDiffScale();
      shakeTrauma = 1;
      aberrationFx = Math.max(aberrationFx, 0.0055);
      hitstopTimer = 0.08;
      spawnShockwave(boss.x, boss.y, 260, boss.profile.primaryColor);
      spawnBurst(boss.x, boss.y, 38, boss.profile.secondaryColor, 42, 290);
      boss = null;
      bossHud.classList.add('hidden');
      if (selectedMode === 'endless') {
        endlessSector = (endlessSector % Logic.SECTOR_CATALOG.length) + 1;
        if (endlessSector === 1) endlessLoop++;
        stageStartDistance = runDistance;
        targetDistance = runDistance + 11500;
        nextObstacleY = player.y - 680;
        nextGateY = player.y - 1250;
        enemySpawnTimer = 1.0;
        showToast(tr('victory'));
        audio.playSfx('victory');
      } else {
        deathDelay = 0.65;
        victoryFlag = true;
      }
      updateHudDOM(true);
    }
  }

  function spawnBoss() {
    const activeSecIdx = getActiveSectorIndex();
    const sec = Logic.getSectorConfig(activeSecIdx);
    const scale = getEndlessDiffScale() * (selectedMode === 'endless' ? 1.2 : 1);
    boss = createBossInstance(sec, scale, player.y);
    bossNameText.textContent = boss.name;
    bossPhaseText.textContent = tr('phaseLabel') + ' 1';
    bossHud.classList.remove('hidden');
    showToast(tr('bossIncoming'));
    audio.playSfx('boss');
    updateHudDOM(true);
  }

  function spawnEnemySquad() {
    const activeSecIdx = getActiveSectorIndex();
    const sec = Logic.getSectorConfig(activeSecIdx);
    const hpScale = sec.enemyHpScale * getEndlessDiffScale();
    const hw = Logic.RUNNER_HALF_WIDTH - 28;
    const roll = Math.random();
    const baseY = player.y - 840;

    if (roll < 0.44) {
      // 5-ship chevron V-formation with clear bonus on full wipe
      const form = Logic.generateSquadFormation(baseY, activeSecIdx);
      squadRemaining[form.squadId] = form.members.length;
      for (let i = 0; i < form.members.length; i++) {
        const m = form.members[i];
        enemies.push({
          id: nextEntityId++,
          type: m.type,
          squadId: form.squadId,
          x: m.x,
          y: m.y,
          hp: Math.round(m.hp * getEndlessDiffScale()),
          maxHp: Math.round(m.hp * getEndlessDiffScale()),
          radius: m.radius,
          color: m.color,
          seed: Math.random() * 6.28,
          shootTimer: 1.7 + i * 0.15,
          aiState: 'move',
          hitFlash: 0,
          dead: false,
        });
      }
    } else if (roll < 0.72) {
      for (let s = -1; s <= 1; s += 2) {
        enemies.push({
          id: nextEntityId++,
          type: 'gunship',
          squadId: null,
          x: s * (55 + Math.random() * 55),
          y: baseY - (s > 0 ? 40 : 0),
          hp: Math.round(62 * hpScale),
          maxHp: Math.round(62 * hpScale),
          radius: 20,
          color: '#FFB703',
          seed: Math.random() * 6.28,
          shootTimer: 1.1 + Math.random() * 0.6,
          aiState: 'move',
          hitFlash: 0,
          dead: false,
        });
      }
    } else if (roll < 0.9) {
      enemies.push({
        id: nextEntityId++,
        type: 'rammer',
        squadId: null,
        x: (Math.random() * 2 - 1) * hw,
        y: baseY,
        hp: Math.round(52 * hpScale),
        maxHp: Math.round(52 * hpScale),
        radius: 19,
        color: '#EF4444',
        seed: Math.random() * 6.28,
        shootTimer: 0.9,
        aiState: 'approach',
        hitFlash: 0,
        dead: false,
      });
    } else {
      enemies.push({
        id: nextEntityId++,
        type: 'carrier',
        squadId: null,
        x: (Math.random() * 2 - 1) * (hw - 20),
        y: baseY,
        hp: Math.round(115 * hpScale),
        maxHp: Math.round(115 * hpScale),
        radius: 24,
        color: '#10B981',
        seed: Math.random() * 6.28,
        shootTimer: 2.0,
        aiState: 'move',
        hitFlash: 0,
        dead: false,
      });
    }
  }

  function spawnHomingMissile(sideOffset: number) {
    projectiles.push({
      x: player.x + sideOffset,
      y: player.y - 12,
      prevX: player.x + sideOffset,
      prevY: player.y - 12,
      vx: sideOffset * 3.2,
      vy: -620,
      angle: -Math.PI / 2,
      damage: stats.damage * 1.45,
      color: '#F472B6',
      life: 1.4,
      kind: 'missile',
      pierceLeft: 0,
      hitIds: new Set<number>(),
    });
  }

  function firePlayerWeapons() {
    shotCounter++;
    const isOdBarrage = overdriveTimer > 0 && activeOverdriveId === 'solar_barrage';
    const isOdStorm = overdriveTimer > 0 && activeOverdriveId === 'missile_storm';
    const count = stats.cannons + (isOdBarrage ? 1 : 0);
    const dmg = stats.damage * (isOdBarrage ? 1.45 : isOdStorm ? 1.35 : 1.0);
    const isPiercing = stats.pierceLevel > 0;
    const col = isPiercing ? '#38BDF8' : overdriveTimer > 0 ? '#FFB703' : '#FF7043';

    let aimAngle = -Math.PI / 2;
    let bestDist = 480;
    let target: { x: number; y: number } | null = boss && !boss.dead ? boss : null;
    if (!target) {
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (e.dead || e.y > player.y - 16) continue;
        const d = Math.hypot(e.x - player.x, e.y - player.y);
        if (d < bestDist && Math.abs(e.x - player.x) < 130) {
          bestDist = d;
          target = e;
        }
      }
    }
    if (target) {
      const desired = Math.atan2(target.y - player.y, target.x - player.x);
      const diff = desired - -Math.PI / 2;
      aimAngle = -Math.PI / 2 + Math.max(-0.24, Math.min(0.24, diff));
    }

    const spread = count > 1 ? 0.085 : 0;
    for (let i = 0; i < count; i++) {
      const offset = i - (count - 1) * 0.5;
      const ang = aimAngle + offset * spread;
      const mOff = computeShipMuzzleWorldOffset(i, count, SHIP_SPRITE_CONFIG, shipMuzzleScratch);
      const sx = player.x + mOff.x;
      const sy = player.y + mOff.y;
      projectiles.push({
        x: sx,
        y: sy,
        prevX: sx,
        prevY: sy,
        vx: Math.cos(ang) * (isPiercing ? 1080 : 920),
        vy: Math.sin(ang) * (isPiercing ? 1080 : 920),
        angle: ang,
        damage: dmg,
        color: col,
        life: 0.95,
        kind: 'bolt',
        pierceLeft: stats.pierceLevel,
        hitIds: new Set<number>(),
      });
    }

    // Homing Missiles synergy trigger every 3 shots
    if (stats.homingLevel > 0 && shotCounter % 3 === 0) {
      for (let m = 0; m < stats.homingLevel; m++) {
        const side = m % 2 === 0 ? -24 - m * 6 : 24 + m * 6;
        spawnHomingMissile(side);
      }
      audio.playSfx('missile');
    }

    // Wing Drones fire supporting darts
    for (let d = 0; d < stats.droneCount; d++) {
      const side = d === 0 ? -42 : 42;
      const sx = player.x + side;
      const sy = player.y - 10;
      projectiles.push({
        x: sx,
        y: sy,
        prevX: sx,
        prevY: sy,
        vx: Math.cos(aimAngle) * 860,
        vy: Math.sin(aimAngle) * 860,
        angle: aimAngle,
        damage: dmg * 0.6,
        color: '#34D399',
        life: 0.85,
        kind: 'bolt',
        pierceLeft: 0,
        hitIds: new Set<number>(),
      });
    }
    player.recoil = 1;
    audio.playSfx(isPiercing && shotCounter % 2 === 0 ? 'laser' : 'shoot');
  }

  function updateTrail() {
    for (let i = TRAIL_LEN - 1; i > 0; i--) {
      playerTrail[i].x = playerTrail[i - 1].x;
      playerTrail[i].y = playerTrail[i - 1].y;
      playerTrail[i].valid = playerTrail[i - 1].valid;
    }
    playerTrail[0].x = player.x;
    playerTrail[0].y = player.y;
    playerTrail[0].valid = true;
  }

  function stepParticles(dt: number) {
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = particles[i];
      if (!p.active) continue;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.life -= dt;
      if (p.life <= 0) p.active = false;
    }
  }

  function stepSimulation(rawDt: number) {
    const dt = Math.min(rawDt, 0.05);
    elapsedTime += dt;
    input.pollGamepad();

    if (gameState === 'title') {
      player.y -= 280 * dt;
      player.x = Math.sin(elapsedTime * 0.65) * 58;
      player.vx = Math.cos(elapsedTime * 0.65) * 58 * 0.65;
      const titleTargetBank = Math.max(-0.36, Math.min(0.36, player.vx / 220));
      if (SHIP_SPRITE_CONFIG.polish.elasticBanking) {
        const sp = stepShipElasticBank(
          player.bankRoll,
          player.bankVel,
          titleTargetBank,
          dt,
          SHIP_SPRITE_CONFIG.polish.bankSpringStiffness,
          SHIP_SPRITE_CONFIG.polish.bankSpringDamping,
          shipBankSpringScratch
        );
        player.bankRoll = sp.angle;
        player.bankVel = sp.velocity;
      } else {
        player.bankRoll += (titleTargetBank - player.bankRoll) * Math.min(1, dt * 8);
      }
      camX += (player.x * 0.24 - camX) * Math.min(1, dt * 6);
      cameraRollRad += (0 - cameraRollRad) * Math.min(1, dt * 8);
      updateTrail();
      if (hangarOpen) renderHangarPreview();
      return;
    }

    if (gameState !== 'playing') return;

    shakeTrauma = Math.max(0, shakeTrauma - dt * 2.1);
    aberrationFx = Math.max(0, aberrationFx - dt * 0.016);
    player.hitFlash = Math.max(0, player.hitFlash - dt);
    player.recoil = Math.max(0, player.recoil - dt * 7);
    player.ghostHp += (player.hp - player.ghostHp) * Math.min(1, dt * 4.5);

    if (toastTimer > 0) {
      toastTimer -= dt;
      if (toastTimer <= 0) runToast.classList.remove('visible');
    }

    if (deathDelay > 0) {
      deathDelay -= dt;
      stepParticles(dt);
      if (deathDelay <= 0) finishRun(victoryFlag);
      return;
    }

    if (hitstopTimer > 0) {
      hitstopTimer -= dt;
      stepParticles(dt);
      return;
    }

    const activeSecIdx = getActiveSectorIndex();
    const sec = Logic.getSectorConfig(activeSecIdx);
    const hw = Logic.RUNNER_HALF_WIDTH - 16;

    if (player.invulnTimer > 0) player.invulnTimer = Math.max(0, player.invulnTimer - dt);
    if (player.dashCooldown > 0) player.dashCooldown = Math.max(0, player.dashCooldown - dt);
    if (overdriveTimer > 0) overdriveTimer = Math.max(0, overdriveTimer - dt);
    if (boostTimer > 0) boostTimer = Math.max(0, boostTimer - dt);
    combo = Logic.stepCombo(combo, dt);

    const worldTimeScale = overdriveTimer > 0 && activeOverdriveId === 'chrono_dash' ? 0.52 : 1.0;

    // Apex Missile Storm auto-salvo during Overdrive
    if (overdriveTimer > 0 && activeOverdriveId === 'missile_storm') {
      odMissileTimer -= dt;
      if (odMissileTimer <= 0) {
        odMissileTimer = 0.34;
        spawnHomingMissile(-28);
        spawnHomingMissile(28);
        audio.playSfx('missile');
      }
    }

    audio.setMusicState({
      playing: true,
      sectorIndex: activeSecIdx,
      comboCount: combo.count,
      bossActive: Boolean(boss && !boss.dead),
      bossPhase: boss ? boss.phase : 1,
      overdriveActive: overdriveTimer > 0,
    });

    const targetSurge =
      (boostTimer > 0 ? 0.55 : 0) + (overdriveTimer > 0 ? 0.35 : 0) + (player.dashTimer > 0 ? 0.45 : 0);
    camSurge += (Math.min(1, targetSurge) - camSurge) * Math.min(1, dt * 8);

    const prevPlayerY = player.y;
    const speedScale = selectedMode === 'endless' ? 1 + endlessLoop * 0.06 : 1;
    const forwardSpeed =
      sec.speedBase * speedScale * (boostTimer > 0 ? 1.48 : 1.0) * (overdriveTimer > 0 ? 1.15 : 1.0) * (boss ? 0.78 : 1.0);
    player.y -= forwardSpeed * dt;
    runDistance += forwardSpeed * dt;
    score += forwardSpeed * dt * 0.045 * combo.multiplier;

    const inState = input.getState();
    if (player.dashTimer > 0) {
      player.dashTimer = Math.max(0, player.dashTimer - dt);
      const dashSpd = stats.lateralSpeed * 2.35;
      player.vx = player.dashDir * dashSpd;
      player.x = Math.max(-hw, Math.min(hw, player.x + player.vx * dt));
      input.setPointerTargetX(player.x);
      if (Math.random() < 0.65) {
        dashGhosts.push({ x: player.x, y: player.y, roll: player.bankRoll, life: 0.2, maxLife: 0.2 });
      }
    } else if (inState.pointerActive) {
      const prevX = player.x;
      const follow = 1 - Math.exp(-26 * dt);
      player.x = Math.max(-hw, Math.min(hw, player.x + (inState.pointerTargetX - player.x) * follow));
      player.vx = Math.max(-460, Math.min(460, (player.x - prevX) / Math.max(0.004, dt)));
    } else {
      const targetVx = inState.moveAxis * stats.lateralSpeed;
      player.vx += (targetVx - player.vx) * Math.min(1, dt * 15);
      player.x = Math.max(-hw, Math.min(hw, player.x + player.vx * dt));
    }

    const targetBank = Math.max(-0.46, Math.min(0.46, player.vx / 480));
    if (SHIP_SPRITE_CONFIG.polish.elasticBanking) {
      const sp = stepShipElasticBank(
        player.bankRoll,
        player.bankVel,
        targetBank,
        dt,
        SHIP_SPRITE_CONFIG.polish.bankSpringStiffness,
        SHIP_SPRITE_CONFIG.polish.bankSpringDamping,
        shipBankSpringScratch
      );
      player.bankRoll = sp.angle;
      player.bankVel = sp.velocity;
    } else {
      player.bankRoll += (targetBank - player.bankRoll) * Math.min(1, dt * 12);
    }

    const targetPitchOff =
      (boostTimer > 0 ? -0.075 : 0) +
      (player.dashTimer > 0 ? -0.055 : 0) +
      (overdriveTimer > 0 ? -0.035 : 0) +
      player.recoil * 0.035;
    player.pitchOffset += (targetPitchOff - player.pitchOffset) * Math.min(1, dt * 12);
    camX += (player.x * 0.24 - camX) * Math.min(1, dt * 7);

    const reduceMotion = Boolean(reducedMotionQuery && reducedMotionQuery.matches);
    const targetCamRoll = reduceMotion ? 0 : Math.max(-0.026, Math.min(0.026, -player.bankRoll * 0.052));
    cameraRollRad += (targetCamRoll - cameraRollRad) * Math.min(1, dt * 8);
    updateTrail();

    // Auto-Fire Plasma Cannons
    player.fireCooldown -= dt;
    const isOdBarrage = overdriveTimer > 0 && activeOverdriveId === 'solar_barrage';
    const rateMult = (boostTimer > 0 ? 1.3 : 1.0) * (isOdBarrage ? 1.45 : overdriveTimer > 0 ? 1.2 : 1.0);
    if (player.fireCooldown <= 0) {
      firePlayerWeapons();
      player.fireCooldown = 1 / (stats.fireRate * rateMult);
    }

    // Boss Spawn Trigger
    const prog = Logic.computeRunProgress(runDistance - stageStartDistance, targetDistance - stageStartDistance);
    if (prog.bossReady && !boss) {
      spawnBoss();
    }

    // Obstacle Waves & Tactical Flight Gates
    if (!boss) {
      while (nextObstacleY > player.y - 1080) {
        const wave = Logic.generateObstacleWave(nextObstacleY, activeSecIdx);
        if (wave.kind === 'laser_gate') {
          obstacles.push({
            kind: 'laser_gate',
            x: 0,
            y: wave.y,
            width: 0,
            height: 0,
            length: 0,
            gapCenter: wave.gapCenter || 0,
            gapWidth: wave.gapWidth || 108,
            radius: 0,
            hp: 0,
            maxHp: 0,
            pulse: 0,
            hitFlash: 0,
            shootTimer: 0,
            hitCooldown: 0,
            side: 'left',
            hitTriggered: false,
            triggered: false,
            grazed: false,
            dead: false,
          });
        } else if (wave.kind === 'electric_lane') {
          obstacles.push({
            kind: 'electric_lane',
            x: wave.laneX || 0,
            y: wave.y,
            width: wave.width || 88,
            height: 0,
            length: wave.length || 240,
            gapCenter: 0,
            gapWidth: 0,
            radius: 0,
            hp: 0,
            maxHp: 0,
            pulse: Math.random() * 6,
            hitFlash: 0,
            shootTimer: 0,
            hitCooldown: 0,
            side: 'left',
            hitTriggered: false,
            triggered: false,
            grazed: false,
            dead: false,
          });
        } else if (wave.kind === 'plasma_mine_cluster' && wave.mines) {
          for (let m = 0; m < wave.mines.length; m++) {
            const mn = wave.mines[m];
            obstacles.push({
              kind: 'plasma_mine',
              x: mn.x,
              y: mn.y,
              width: 0,
              height: 0,
              length: 0,
              gapCenter: 0,
              gapWidth: 0,
              radius: mn.radius,
              hp: mn.hp,
              maxHp: mn.hp,
              pulse: Math.random() * 6,
              hitFlash: 0,
              shootTimer: 0,
              hitCooldown: 0,
              side: 'left',
              hitTriggered: false,
              triggered: false,
              grazed: false,
              dead: false,
            });
          }
        } else if (wave.kind === 'rail_turrets' && wave.turrets) {
          for (let t = 0; t < wave.turrets.length; t++) {
            const tu = wave.turrets[t];
            obstacles.push({
              kind: 'rail_turret',
              x: tu.x,
              y: tu.y,
              width: 0,
              height: 0,
              length: 0,
              gapCenter: 0,
              gapWidth: 0,
              radius: 17,
              hp: tu.hp,
              maxHp: tu.hp,
              pulse: 0,
              hitFlash: 0,
              shootTimer: 0.75 + t * 0.45,
              hitCooldown: 0,
              side: tu.side,
              hitTriggered: false,
              triggered: false,
              grazed: false,
              dead: false,
            });
          }
        } else if (wave.kind === 'boulder_wall' && wave.rocks) {
          for (let r = 0; r < wave.rocks.length; r++) {
            const rk = wave.rocks[r];
            boulders.push({
              x: rk.x,
              y: rk.y,
              radius: rk.radius,
              hp: rk.hp,
              maxHp: rk.hp,
              isExplosive: rk.isExplosive,
              rot: Math.random() * 6,
              hitFlash: 0,
              grazed: false,
            });
          }
        } else if (wave.kind === 'boost_pad') {
          obstacles.push({
            kind: 'boost_pad',
            x: wave.x || 0,
            y: wave.y,
            width: wave.width || 78,
            height: wave.height || 112,
            length: 0,
            gapCenter: 0,
            gapWidth: 0,
            radius: 0,
            hp: 0,
            maxHp: 0,
            pulse: 0,
            hitFlash: 0,
            shootTimer: 0,
            hitCooldown: 0,
            side: 'left',
            hitTriggered: false,
            triggered: false,
            grazed: false,
            dead: false,
          });
        }
        nextObstacleY -= Math.max(320, 440 - activeSecIdx * 22);
      }

      while (nextGateY > player.y - 1150) {
        const pair = Logic.generateGatePair(stats, Math.random, saveState.language);
        gates.push({ y: nextGateY, left: pair[0], right: pair[1], taken: false, chosenSide: null, fade: 0.4 });
        nextGateY -= 1220;
      }

      enemySpawnTimer -= dt * worldTimeScale;
      if (enemySpawnTimer <= 0 && enemies.length < 11) {
        spawnEnemySquad();
        enemySpawnTimer = Math.max(1.25, 2.3 - activeSecIdx * 0.16);
      }
    }

    // Update Player Projectiles (including Homing Missiles, Piercing Beams & Reflected Orbs)
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const pr = projectiles[i];
      pr.prevX = pr.x;
      pr.prevY = pr.y;

      if (pr.kind === 'missile') {
        let seek: { x: number; y: number } | null = boss && !boss.dead ? boss : null;
        if (!seek) {
          let bestD = 720;
          for (let j = 0; j < enemies.length; j++) {
            const e = enemies[j];
            if (e.dead || e.y > pr.y + 40) continue;
            const d = Math.hypot(e.x - pr.x, e.y - pr.y);
            if (d < bestD) {
              bestD = d;
              seek = e;
            }
          }
        }
        if (seek) {
          const desiredAng = Math.atan2(seek.y - pr.y, seek.x - pr.x);
          let diff = desiredAng - pr.angle;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          pr.angle += Math.max(-7.5 * dt, Math.min(7.5 * dt, diff));
          const spd = 680;
          pr.vx = Math.cos(pr.angle) * spd;
          pr.vy = Math.sin(pr.angle) * spd;
        }
      }

      pr.x += pr.vx * dt;
      pr.y += pr.vy * dt;
      pr.life -= dt;
      let consumed = false;

      // Hit Boss (checking Aether Titan orbital shield!)
      if (boss && !boss.dead && distToSegment(boss.x, boss.y, pr.prevX, pr.prevY, pr.x, pr.y) < boss.radius + 8) {
        if (isBossProjectileBlockedByShield(boss, pr.x, pr.y, pr.pierceLeft)) {
          spawnBurst(pr.x, pr.y, 34, '#38BDF8', 4, 120);
          spawnFloatText(pr.x, pr.y - 10, tr('shieldBlocked'), '#38BDF8');
          audio.playSfx('reflect');
          consumed = true;
        } else {
          damageBoss(pr.damage);
          spawnBurst(pr.x, pr.y, 34, pr.color, 4, 90);
          consumed = true;
        }
      }

      // Hit Enemies
      if (!consumed) {
        for (let j = 0; j < enemies.length; j++) {
          const e = enemies[j];
          if (e.dead || pr.hitIds.has(e.id)) continue;
          if (distToSegment(e.x, e.y, pr.prevX, pr.prevY, pr.x, pr.y) < e.radius + 8) {
            pr.hitIds.add(e.id);
            damageEnemy(e, pr.damage, false);
            spawnBurst(pr.x, pr.y, 24, pr.color, 3, 85);
            if (pr.pierceLeft > 0) {
              pr.pierceLeft -= 1;
            } else {
              consumed = true;
              break;
            }
          }
        }
      }

      // Hit Mines & Rail Turrets
      if (!consumed) {
        for (let j = 0; j < obstacles.length; j++) {
          const ob = obstacles[j];
          if (ob.dead || (ob.kind !== 'plasma_mine' && ob.kind !== 'rail_turret')) continue;
          if (distToSegment(ob.x, ob.y, pr.prevX, pr.prevY, pr.x, pr.y) < ob.radius + 8) {
            ob.hp -= pr.damage;
            ob.hitFlash = 0.08;
            if (ob.hp <= 0) {
              ob.dead = true;
              score += (ob.kind === 'rail_turret' ? 95 : 55) * combo.multiplier;
              overdriveCharge = Logic.addOverdriveCharge(overdriveCharge, 6, stats.overdriveGainMult).charge;
              spawnBurst(ob.x, ob.y, 22, '#FF5722', 12, 130);
              audio.playSfx('kill');
            }
            if (pr.pierceLeft > 0) {
              pr.pierceLeft -= 1;
            } else {
              consumed = true;
              break;
            }
          }
        }
      }

      // Hit Boulders
      if (!consumed) {
        for (let j = boulders.length - 1; j >= 0; j--) {
          const rk = boulders[j];
          if (distToSegment(rk.x, rk.y, pr.prevX, pr.prevY, pr.x, pr.y) < rk.radius + 6) {
            rk.hp -= pr.damage;
            rk.hitFlash = 0.07;
            if (rk.hp <= 0) {
              score += 45 * combo.multiplier;
              spawnBurst(rk.x, rk.y, 22, rk.isExplosive ? '#FF5722' : '#94A3B8', 12, 140);
              if (rk.isExplosive) {
                spawnShockwave(rk.x, rk.y, 88, '#FF5722');
                for (let k = 0; k < enemies.length; k++) {
                  if (!enemies[k].dead && Math.hypot(enemies[k].x - rk.x, enemies[k].y - rk.y) < 95) {
                    damageEnemy(enemies[k], stats.damage * 2.4, true);
                  }
                }
              }
              boulders.splice(j, 1);
              audio.playSfx('kill');
            }
            consumed = true;
            break;
          }
        }
      }

      if (consumed || pr.life <= 0 || pr.y < player.y - 1200) {
        projectiles.splice(i, 1);
      }
    }

    // Update Obstacles & Swept Player Collisions
    for (let i = obstacles.length - 1; i >= 0; i--) {
      const ob = obstacles[i];
      if (ob.dead || ob.y > player.y + 150) {
        obstacles.splice(i, 1);
        continue;
      }
      if (ob.kind === 'laser_gate') {
        const crossedGate =
          (prevPlayerY >= ob.y - 16 && player.y <= ob.y + 16) || Math.abs(player.y - ob.y) < 16;
        if (crossedGate && !ob.hitTriggered) {
          const halfGap = ob.gapWidth * 0.5;
          const distFromCenter = Math.abs(player.x - ob.gapCenter);
          if (distFromCenter > halfGap - 8) {
            ob.hitTriggered = true;
            damagePlayer(22);
          } else if (!ob.grazed && distFromCenter > halfGap - 28) {
            ob.grazed = true;
            triggerGraze(player.x, player.y);
          }
        }
      } else if (ob.kind === 'electric_lane') {
        ob.pulse += dt * 9;
        if (ob.hitCooldown > 0) ob.hitCooldown -= dt;
        const halfLen = ob.length * 0.5;
        const halfW = ob.width * 0.5;
        if (player.y >= ob.y - halfLen && player.y <= ob.y + halfLen) {
          const dx = Math.abs(player.x - ob.x);
          if (dx < halfW - 6 && ob.hitCooldown <= 0) {
            ob.hitCooldown = 0.45;
            damagePlayer(16);
          } else if (!ob.grazed && dx >= halfW - 6 && dx < halfW + 18) {
            ob.grazed = true;
            triggerGraze(player.x, player.y);
          }
        }
      } else if (ob.kind === 'plasma_mine') {
        ob.pulse += dt * 5.2;
        ob.hitFlash = Math.max(0, ob.hitFlash - dt);
        if (ob.isBossMortar && ob.vx !== undefined && ob.vy !== undefined) {
          ob.x = Math.max(-Logic.RUNNER_HALF_WIDTH + 22, Math.min(Logic.RUNNER_HALF_WIDTH - 22, ob.x + ob.vx * dt * worldTimeScale));
          ob.y += ob.vy * dt * worldTimeScale;
          if (ob.y > player.y - 24 && !ob.dead) {
            ob.dead = true;
            spawnShockwave(ob.x, ob.y, 76, '#F59E0B');
            for (const ang of [Math.PI * 0.25, Math.PI * 0.75, -Math.PI * 0.75, -Math.PI * 0.25]) {
              enemyBullets.push({
                x: ob.x,
                y: ob.y,
                vx: Math.cos(ang) * 210,
                vy: Math.sin(ang) * 210,
                radius: 6.5,
                color: '#F59E0B',
                bounces: 0,
                grazed: false,
              });
            }
          }
        }
        const md = Math.hypot(player.x - ob.x, player.y - ob.y);
        if (!ob.dead && md < ob.radius + 14) {
          ob.dead = true;
          spawnShockwave(ob.x, ob.y, 68, '#EF4444');
          damagePlayer(24);
        } else if (!ob.dead && !ob.grazed && md < ob.radius + 32) {
          ob.grazed = true;
          triggerGraze((player.x + ob.x) * 0.5, (player.y + ob.y) * 0.5);
        }
      } else if (ob.kind === 'rail_turret') {
        ob.hitFlash = Math.max(0, ob.hitFlash - dt);
        ob.shootTimer -= dt * worldTimeScale;
        if (ob.shootTimer <= 0 && ob.y < player.y - 40) {
          const ang = Math.atan2(player.y - ob.y, player.x - ob.x);
          enemyBullets.push({
            x: ob.x,
            y: ob.y,
            vx: Math.cos(ang) * 245,
            vy: Math.sin(ang) * 245,
            radius: 6.5,
            color: '#F59E0B',
            bounces: 0,
            grazed: false,
          });
          ob.shootTimer = 1.65;
        }
      } else if (ob.kind === 'boost_pad') {
        if (!ob.triggered && Math.abs(player.x - ob.x) < ob.width * 0.52 && Math.abs(player.y - ob.y) < ob.height * 0.5) {
          ob.triggered = true;
          boostTimer = 2.4;
          score += 120;
          overdriveCharge = Logic.addOverdriveCharge(overdriveCharge, 12, stats.overdriveGainMult).charge;
          spawnShockwave(player.x, player.y, 85, '#10B981');
          showToast(tr('boostActive'));
          audio.playSfx('boost');
          updateHudDOM(true);
        }
      }
    }

    // Update Boulders
    for (let i = boulders.length - 1; i >= 0; i--) {
      const rk = boulders[i];
      rk.rot += dt * 0.9;
      rk.hitFlash = Math.max(0, rk.hitFlash - dt);
      if (rk.y > player.y + 120) {
        boulders.splice(i, 1);
        continue;
      }
      const bd = Math.hypot(player.x - rk.x, player.y - rk.y);
      if (bd < rk.radius + 13) {
        spawnBurst(rk.x, rk.y, 22, '#FFB703', 14, 150);
        boulders.splice(i, 1);
        damagePlayer(20);
      } else if (!rk.grazed && bd < rk.radius + 30) {
        rk.grazed = true;
        triggerGraze((player.x + rk.x) * 0.5, (player.y + rk.y) * 0.5);
      }
    }

    // Update Tactical Flight Gates
    for (let i = gates.length - 1; i >= 0; i--) {
      const gp = gates[i];
      if (gp.taken) {
        gp.fade -= dt;
        if (gp.fade <= 0) gates.splice(i, 1);
        continue;
      }
      if (gp.y > player.y + 90) {
        gates.splice(i, 1);
        continue;
      }
      if ((prevPlayerY >= gp.y - 22 && player.y <= gp.y + 22) || Math.abs(player.y - gp.y) < 22) {
        const chosen = player.x < 0 ? gp.left : gp.right;
        gp.taken = true;
        gp.chosenSide = chosen.side;
        gatesTaken++;
        const applied = Logic.applyGateReward(stats, chosen.rewardId);
        stats = applied.stats;
        if (applied.shieldGain) player.shield = Math.min(player.maxShield, player.shield + applied.shieldGain);
        if (applied.shieldPenalty) {
          overclockTaken = true;
          let pen = applied.shieldPenalty;
          if (player.shield > 0) {
            const abs = Math.min(player.shield, pen);
            player.shield -= abs;
            pen -= abs;
          }
          if (pen > 0) {
            player.hp = Math.max(15, player.hp - pen);
          }
        }
        if (applied.healPct) player.hp = Math.min(stats.maxHp, Math.round(player.hp + stats.maxHp * applied.healPct));
        if (applied.overdriveGain) {
          overdriveCharge = Logic.addOverdriveCharge(overdriveCharge, applied.overdriveGain, 1).charge;
        }
        score += 150;
        pulseEl(hudScore, 'pop', 180);
        if (applied.healPct || applied.shieldGain) {
          pulseEl(hudVitalityCard, 'hull-heal', 260);
          triggerFxFlash('flash-heal');
        }
        spawnShockwave(player.x, player.y, 92, chosen.color);
        spawnFloatText(player.x, player.y - 24, chosen.label, chosen.color);
        audio.playSfx('gate');
        updateHudDOM(true);
      }
    }

    // Update Enemies (affected by Solaris Chrono-Dash timeScale)
    for (let i = enemies.length - 1; i >= 0; i--) {
      const e = enemies[i];
      if (e.dead || e.y > player.y + 110) {
        if (!e.dead && e.squadId !== null && squadRemaining[e.squadId] !== undefined) {
          delete squadRemaining[e.squadId];
        }
        enemies.splice(i, 1);
        continue;
      }
      e.hitFlash = Math.max(0, e.hitFlash - dt);
      const edt = dt * worldTimeScale;

      if (e.type === 'interceptor') {
        e.y += 120 * edt;
        e.x += Math.sin(elapsedTime * 3.4 + e.seed) * 130 * edt;
      } else if (e.type === 'gunship') {
        const desiredY = player.y - 310 + Math.sin(elapsedTime * 2 + e.seed) * 18;
        if (e.y < desiredY - 40) {
          e.y += (desiredY - e.y) * Math.min(1, edt * 2.4) + 60 * edt;
        } else {
          e.y += (desiredY - e.y) * Math.min(1, edt * 5.5);
        }
        e.x += Math.sin(elapsedTime * 1.8 + e.seed) * 65 * edt;
        e.shootTimer -= edt;
        if (e.shootTimer <= 0) {
          const ang = Math.atan2(player.y - e.y, player.x - e.x);
          enemyBullets.push({
            x: e.x,
            y: e.y + 14,
            vx: Math.cos(ang) * 240,
            vy: Math.sin(ang) * 240,
            radius: 6.5,
            color: '#FFB703',
            bounces: 0,
            grazed: false,
          });
          e.shootTimer = Math.max(1.25, 2.0 - activeSecIdx * 0.1);
        }
      } else if (e.type === 'rammer') {
        if (e.aiState === 'approach') {
          e.y += 90 * edt;
          e.x += (player.x - e.x) * Math.min(1, edt * 2.2);
          if (player.y - e.y < 380) {
            e.aiState = 'telegraph';
            e.shootTimer = 0.55;
          }
        } else if (e.aiState === 'telegraph') {
          e.y -= forwardSpeed * 0.92 * dt;
          e.shootTimer -= edt;
          if (e.shootTimer <= 0) e.aiState = 'charge';
        } else {
          e.y += 390 * edt;
        }
      } else {
        e.y += 65 * edt;
      }

      e.x = Math.max(-hw, Math.min(hw, e.x));
      if (Math.hypot(player.x - e.x, player.y - e.y) < e.radius + 13) {
        damageEnemy(e, 999, true);
        damagePlayer(20);
      }
    }

    // Update Distinct Sector Boss Pursuit
    if (boss && !boss.dead) {
      stepBossAI(
        boss,
        {
          playerX: player.x,
          playerY: player.y,
          elapsedTime,
          timeScale: worldTimeScale,
          spawnBullet: (b) => {
            enemyBullets.push({
              x: b.x,
              y: b.y,
              vx: b.vx,
              vy: b.vy,
              radius: b.radius,
              color: b.color,
              bounces: b.bounces || 0,
              grazed: false,
            });
          },
          spawnMine: (m) => {
            obstacles.push({
              kind: 'plasma_mine',
              x: m.x,
              y: m.y,
              width: 0,
              height: 0,
              length: 0,
              gapCenter: 0,
              gapWidth: 0,
              radius: m.radius,
              hp: m.hp,
              maxHp: m.hp,
              pulse: Math.random() * 6,
              hitFlash: 0,
              shootTimer: 0,
              hitCooldown: 0,
              side: 'left',
              hitTriggered: false,
              triggered: false,
              grazed: false,
              dead: false,
              vx: m.vx,
              vy: m.vy,
              isBossMortar: true,
            });
          },
          spawnEscort: (ex, ey) => {
            enemies.push({
              id: nextEntityId++,
              type: 'interceptor',
              squadId: null,
              x: ex,
              y: ey,
              hp: Math.round(58 * getEndlessDiffScale()),
              maxHp: Math.round(58 * getEndlessDiffScale()),
              radius: 16,
              color: '#FBBF24',
              seed: Math.random() * 6.28,
              shootTimer: 1.5,
              aiState: 'move',
              hitFlash: 0,
              dead: false,
            });
          },
          damagePlayer,
          addShake: (trAmt) => {
            shakeTrauma = Math.min(1, shakeTrauma + trAmt);
          },
          playSfx: (kind) => audio.playSfx(kind),
        },
        dt
      );
    }

    // Update Enemy Bullets (Ricochets, Aegis Reflector & Graze)
    const aegisReflectActive = overdriveTimer > 0 && activeOverdriveId === 'aegis_reflect';
    for (let i = enemyBullets.length - 1; i >= 0; i--) {
      const b = enemyBullets[i];
      b.x += b.vx * dt * worldTimeScale;
      b.y += b.vy * dt * worldTimeScale;

      if (b.bounces > 0 && Math.abs(b.x) > Logic.RUNNER_HALF_WIDTH - 8) {
        b.x = Math.sign(b.x) * (Logic.RUNNER_HALF_WIDTH - 8);
        b.vx = -b.vx;
        b.bounces -= 1;
        spawnBurst(b.x, b.y, 24, b.color, 3, 75);
      }

      const bDist = Math.hypot(player.x - b.x, player.y - b.y);
      if (aegisReflectActive && bDist < 54) {
        enemyBullets.splice(i, 1);
        spawnReflectedBullet(b.x, b.y);
        spawnBurst(b.x, b.y, 24, '#2CE6C1', 4, 110);
        audio.playSfx('reflect');
        score += 35;
        continue;
      }

      if (bDist < b.radius + 11) {
        enemyBullets.splice(i, 1);
        damagePlayer(16);
        continue;
      } else if (!b.grazed && bDist < b.radius + 27) {
        b.grazed = true;
        triggerGraze((player.x + b.x) * 0.5, (player.y + b.y) * 0.5);
      }
      if (b.y > player.y + 110 || Math.abs(b.x) > Logic.RUNNER_HALF_WIDTH + 60) {
        enemyBullets.splice(i, 1);
      }
    }

    // Pickups (Credit Magnet scaled by permanent upgrade!)
    const magnetR = 110 * (stats.magnetMult || 1);
    for (let i = pickups.length - 1; i >= 0; i--) {
      const pk = pickups[i];
      const d = Math.hypot(player.x - pk.x, player.y - pk.y);
      if (d < magnetR) {
        pk.x += (player.x - pk.x) * Math.min(1, dt * 10 * (stats.magnetMult || 1));
        pk.y += (player.y - pk.y) * Math.min(1, dt * 10 * (stats.magnetMult || 1));
      }
      if (d < 24) {
        if (pk.kind === 'repair') {
          player.hp = Math.min(stats.maxHp, player.hp + 20);
          spawnFloatText(player.x, player.y - 20, '+20 HP', '#10B981');
          pulseEl(hudVitalityCard, 'hull-heal', 240);
        } else {
          score += 180;
          saveState.credits += 15;
          runPickupCredits += 15;
          persistLocalSave();
          spawnFloatText(player.x, player.y - 20, '+15 CR', '#FFB703');
        }
        audio.playSfx('gate');
        pickups.splice(i, 1);
        updateHudDOM(true);
        continue;
      }
      if (pk.y > player.y + 100) pickups.splice(i, 1);
    }

    // Shockwaves, Chain Arcs, Ghosts, Float Texts & Particles
    for (let i = shockwaves.length - 1; i >= 0; i--) {
      const sw = shockwaves[i];
      sw.life -= dt;
      sw.r = sw.maxR * (1 - Math.max(0, sw.life / sw.maxLife));
      if (sw.life <= 0) shockwaves.splice(i, 1);
    }
    for (let i = chainArcs.length - 1; i >= 0; i--) {
      chainArcs[i].life -= dt;
      if (chainArcs[i].life <= 0) chainArcs.splice(i, 1);
    }
    for (let i = dashGhosts.length - 1; i >= 0; i--) {
      dashGhosts[i].life -= dt;
      if (dashGhosts[i].life <= 0) dashGhosts.splice(i, 1);
    }
    for (let i = floatTexts.length - 1; i >= 0; i--) {
      floatTexts[i].life -= dt;
      floatTexts[i].z += 38 * dt;
      if (floatTexts[i].life <= 0) floatTexts.splice(i, 1);
    }
    stepParticles(dt);
    updateHudDOM();
  }

  // =====================================================================
  // 3RD-PERSON SOLAR AEROSPACE SKYWAY RENDERER
  // =====================================================================
  let frameShakeX = 0;
  let frameShakeY = 0;
  let frameGlActive = false;

  const bgImageCache: Record<string, CachedImageEntry> = Object.create(null);
  let bgLastMode: 'image' | 'procedural' = 'procedural';
  let bgLastSrc: string | null = null;
  let bgLastStatus = 'none';

  function getCachedBackgroundEntry(src: string | null): CachedImageEntry | null {
    if (!src) return null;
    let entry = bgImageCache[src];
    if (!entry) {
      const img = new Image();
      img.decoding = 'async';
      entry = {
        src,
        img,
        status: 'loading',
        baked: Object.create(null),
        variants: Object.create(null),
        sectorMips: Object.create(null),
      };
      bgImageCache[src] = entry;
      img.onload = () => {
        entry.status = img.naturalWidth > 0 && img.naturalHeight > 0 ? 'ready' : 'error';
      };
      img.onerror = () => {
        entry.status = 'error';
      };
      img.src = src;
    }
    return entry;
  }

  function getBakedBackgroundImage(entry: CachedImageEntry, desat: number): HTMLCanvasElement | HTMLImageElement {
    if (desat <= 0.001) return entry.img;
    const satPct = Math.round((1 - desat) * 100);
    const key = String(satPct);
    if (entry.baked[key]) return entry.baked[key];
    const w = Math.max(1, entry.img.naturalWidth || 1080);
    const h = Math.max(1, entry.img.naturalHeight || 1920);
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const bctx = off.getContext('2d');
    if (!bctx) return entry.img;
    if (typeof bctx.filter === 'string') {
      bctx.filter = 'saturate(' + satPct + '%)';
      bctx.drawImage(entry.img, 0, 0, w, h);
    } else {
      bctx.drawImage(entry.img, 0, 0, w, h);
    }
    entry.baked[key] = off;
    return off;
  }

  function renderProceduralBackground(sec: SectorConfig, horizonY: number) {
    const skyGrad = ctx.createLinearGradient(0, 0, 0, viewH);
    skyGrad.addColorStop(0, sec.skyTop);
    skyGrad.addColorStop(0.2, sec.skyMid);
    skyGrad.addColorStop(0.3, sec.skyHor);
    skyGrad.addColorStop(0.42, '#1A1622');
    skyGrad.addColorStop(1, '#0F1118');
    ctx.fillStyle = skyGrad;
    ctx.fillRect(-36, -36, viewW + 72, viewH + 72);

    for (let i = 0; i < stars.length; i++) {
      const st = stars[i];
      const sx = (((st.rx * viewW - camX * 0.14) % viewW) + viewW) % viewW;
      const sy = st.ry * (horizonY * 0.78);
      ctx.globalAlpha = 0.28 + 0.36 * Math.sin(elapsedTime * 1.8 + st.phase);
      ctx.fillStyle = '#FFF7ED';
      ctx.fillRect(sx, sy, st.sz, st.sz);
    }
    ctx.globalAlpha = 1;

    const sunX = viewW * 0.5 - camX * 0.18;
    const sunR = Math.min(viewW * 0.24, 88);
    const sunY = horizonY - sunR * 0.34;
    ctx.save();
    ctx.beginPath();
    ctx.rect(-36, -36, viewW + 72, horizonY + 18);
    ctx.clip();

    const sunHalo = ctx.createRadialGradient(sunX, sunY, sunR * 0.45, sunX, sunY, sunR * 2.0);
    sunHalo.addColorStop(0, sec.sunBot + '55');
    sunHalo.addColorStop(0.55, sec.skyHor + '22');
    sunHalo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = sunHalo;
    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR * 2.0, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR, 0, Math.PI * 2);
    ctx.clip();
    const discGrad = ctx.createLinearGradient(0, sunY - sunR, 0, horizonY + 4);
    discGrad.addColorStop(0, sec.sunTop);
    discGrad.addColorStop(0.68, sec.sunBot);
    discGrad.addColorStop(1, sec.skyMid);
    ctx.fillStyle = discGrad;
    ctx.fillRect(sunX - sunR, sunY - sunR, sunR * 2, sunR * 2);
    ctx.fillStyle = sec.skyHor;
    for (let sl = 0; sl < 4; sl++) {
      const sy = sunY + sunR * 0.04 + sl * (sunR * 0.12);
      if (sy < horizonY) ctx.fillRect(sunX - sunR, sy, sunR * 2, 1.8 + sl * 1.1);
    }
    ctx.restore();
    if (frameGlActive && glPipeline) {
      glPipeline.pushEmissiveDisc(sunX + frameShakeX, sunY + frameShakeY, sunR * 1.25, sunR * 1.15, sec.sunTop, 1.38, 0);
    }

    ctx.save();
    ctx.fillStyle = sec.monolith;
    ctx.beginPath();
    ctx.moveTo(-36, horizonY + 14);
    const peaks = [0.0, 0.08, 0.17, 0.27, 0.36, 0.46, 0.54, 0.65, 0.75, 0.84, 0.93, 1.04];
    const heights = [38, 62, 34, 48, 20, 8, 8, 22, 54, 36, 68, 42];
    for (let pk = 0; pk < peaks.length; pk++) {
      ctx.lineTo(peaks[pk] * viewW - camX * 0.12, horizonY + 6 - heights[pk]);
    }
    ctx.lineTo(viewW + 36, horizonY + 14);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function renderDistantBackground(sec: SectorConfig, horizonY: number) {
    const src = resolveBackgroundImageSrc(sec.id, BACKGROUND_ASSET_CONFIG);
    bgLastSrc = src;
    if (!src) {
      bgLastMode = 'procedural';
      bgLastStatus = 'none';
      renderProceduralBackground(sec, horizonY);
      return;
    }

    const entry = getCachedBackgroundEntry(src);
    bgLastStatus = entry ? entry.status : 'error';
    if (!entry || entry.status !== 'ready' || !entry.img.complete || entry.img.naturalWidth <= 0) {
      bgLastMode = 'procedural';
      renderProceduralBackground(sec, horizonY);
      return;
    }

    bgLastMode = 'image';
    const cfg = BACKGROUND_ASSET_CONFIG;
    const bleed = 36;
    const parallaxOffsetX = -camX * cfg.parallaxStrength;
    const rect = computeHorizonAnchoredCoverRect(
      entry.img.naturalWidth,
      entry.img.naturalHeight,
      viewW,
      viewH,
      horizonY,
      resolveBackgroundHorizonRatio(sec.id, cfg),
      bleed,
      parallaxOffsetX
    );

    ctx.fillStyle = '#0F1118';
    ctx.fillRect(-bleed, -bleed, viewW + bleed * 2, viewH + bleed * 2);

    const desat = Math.min(1, Math.max(0, cfg.desaturateAmount));
    const bgDrawable = getBakedBackgroundImage(entry, desat);
    ctx.drawImage(bgDrawable, rect.dx, rect.dy, rect.dw, rect.dh);

    const baseAlpha = Math.min(0.85, Math.max(0, cfg.darkenOverlayAlpha));
    const scrim = ctx.createLinearGradient(0, -bleed, 0, viewH + bleed);
    scrim.addColorStop(0, 'rgba(11, 15, 28, ' + Math.min(0.88, baseAlpha + 0.14).toFixed(3) + ')');
    scrim.addColorStop(0.28, 'rgba(12, 16, 30, ' + Math.max(0.08, baseAlpha - 0.08).toFixed(3) + ')');
    scrim.addColorStop(0.55, 'rgba(11, 14, 24, ' + Math.min(0.88, baseAlpha + 0.16).toFixed(3) + ')');
    scrim.addColorStop(1, 'rgba(9, 12, 20, ' + Math.min(0.92, baseAlpha + 0.28).toFixed(3) + ')');
    ctx.fillStyle = scrim;
    ctx.fillRect(-bleed, -bleed, viewW + bleed * 2, viewH + bleed * 2);
  }

  // Track Surface Texture Cache & Perspective Renderer
  const trackTexCache: Record<string, CachedImageEntry> = Object.create(null);
  let trackTexLastMode: 'texture' | 'procedural' = 'procedural';
  let trackTexLastSrc: string | null = null;
  let trackTexLastStatus = 'none';
  const trackStripScratch: TrackStripSlice = {
    valid: false,
    dstX: 0,
    dstY: 0,
    dstW: 0,
    dstH: 0,
    vTop: 0,
    vSpan: 0,
    midScale: 0,
    mipLevel: 2,
    fogAlpha: 1,
  };

  function getCachedTrackTextureEntry(src: string | null): CachedImageEntry | null {
    if (!src) return null;
    let entry = trackTexCache[src];
    if (!entry) {
      const img = new Image();
      img.decoding = 'async';
      entry = {
        src,
        img,
        status: 'loading',
        baked: Object.create(null),
        variants: Object.create(null),
        sectorMips: Object.create(null),
      };
      trackTexCache[src] = entry;
      const markReady = () => {
        entry.status = img.naturalWidth > 0 && img.naturalHeight > 0 ? 'ready' : 'error';
      };
      img.onload = () => {
        if (typeof img.decode === 'function') {
          img.decode().then(markReady, markReady);
        } else {
          markReady();
        }
      };
      img.onerror = () => {
        entry.status = 'error';
      };
      img.src = src;
    }
    return entry;
  }

  function getBakedTrackMipChain(entry: CachedImageEntry, sec: SectorConfig): HTMLCanvasElement[] | null {
    const cfg = TRACK_TEXTURE_CONFIG;
    const uMin = Math.max(0, Math.min(0.4, cfg.uMin));
    const uMax = Math.max(uMin + 0.2, Math.min(1, cfg.uMax));
    const key = sec.id + '|' + cfg.darkenAmount + '|' + cfg.sectorTintStrength + '|' + uMin + '|' + uMax;
    if (entry.sectorMips[key]) return entry.sectorMips[key];

    const natW = Math.max(1, entry.img.naturalWidth || 1024);
    const natH = Math.max(1, entry.img.naturalHeight || 2048);
    const cropX = Math.round(uMin * natW);
    const cropW = Math.max(1, Math.round((uMax - uMin) * natW));
    const vAspect = Math.max(1, Math.min(4, natH / cropW));

    const widths = [512, 256, 128];
    const tintHex = cfg.sectorTints[sec.id] || sec.deckColor || '#4E5568';
    const tintStrength = Math.max(0, Math.min(1, cfg.sectorTintStrength));
    const darkenAmt = Math.max(0, Math.min(0.8, cfg.darkenAmount));

    const mips: HTMLCanvasElement[] = [];
    let prevTile: HTMLCanvasElement | null = null;
    for (let m = 0; m < widths.length; m++) {
      const w = widths[m];
      const h = Math.max(w, Math.round(w * vAspect));
      const tile = document.createElement('canvas');
      tile.width = w;
      tile.height = h;
      const tctx = tile.getContext('2d');
      if (!tctx) return null;
      tctx.imageSmoothingEnabled = true;
      tctx.imageSmoothingQuality = 'high';
      if (m === 0) {
        tctx.drawImage(entry.img, cropX, 0, cropW, natH, 0, 0, w, h);
        if (tintStrength > 0.001) {
          tctx.save();
          tctx.globalCompositeOperation = 'multiply';
          tctx.globalAlpha = tintStrength;
          tctx.fillStyle = tintHex;
          tctx.fillRect(0, 0, w, h);
          tctx.restore();
        }
        if (darkenAmt > 0.001) {
          tctx.save();
          tctx.globalCompositeOperation = 'source-over';
          tctx.globalAlpha = darkenAmt;
          tctx.fillStyle = '#0D1220';
          tctx.fillRect(0, 0, w, h);
          tctx.restore();
        }
      } else if (prevTile) {
        tctx.drawImage(prevTile, 0, 0, w, h);
      }
      prevTile = tile;

      const doubled = document.createElement('canvas');
      doubled.width = w;
      doubled.height = h * 2;
      const dctx = doubled.getContext('2d');
      if (!dctx) return null;
      dctx.drawImage(tile, 0, 0);
      dctx.drawImage(tile, 0, h);
      mips.push(doubled);
    }

    entry.sectorMips[key] = mips;
    return mips;
  }

  function renderTrackTextureSurface(
    sec: SectorConfig,
    horizonY: number,
    hw: number,
    fl: ProjectedPoint3P,
    fr: ProjectedPoint3P,
    nl: ProjectedPoint3P,
    nr: ProjectedPoint3P
  ): boolean {
    const src = resolveTrackTextureSrc(sec.id, TRACK_TEXTURE_CONFIG);
    trackTexLastSrc = src;

    if (!src) {
      trackTexLastMode = 'procedural';
      trackTexLastStatus = 'none';
      return false;
    }

    const entry = getCachedTrackTextureEntry(src);
    trackTexLastStatus = entry ? entry.status : 'error';
    if (!entry || entry.status !== 'ready' || !entry.img.complete || entry.img.naturalWidth <= 0) {
      trackTexLastMode = 'procedural';
      return false;
    }

    const cfg = TRACK_TEXTURE_CONFIG;
    const mips = getBakedTrackMipChain(entry, sec);
    if (!mips || mips.length < 3) {
      trackTexLastMode = 'procedural';
      return false;
    }

    trackTexLastMode = 'texture';
    const yMin = Math.max(horizonY + 3, fl.groundY);
    const yMax = Math.min(viewH + 30, nr.groundY);
    if (yMax <= yMin + 2) return false;
    const totalY = yMax - yMin;
    const maxCfgStrips = Math.max(48, Math.min(240, Math.round(cfg.perspectiveStrips || 200)));
    const stripCount = Math.max(48, Math.min(maxCfgStrips, Math.ceil(totalY / 2.5)));

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(fl.sx, fl.groundY);
    ctx.lineTo(fr.sx, fr.groundY);
    ctx.lineTo(nr.sx, nr.groundY);
    ctx.lineTo(nl.sx, nl.groundY);
    ctx.closePath();
    ctx.clip();

    ctx.globalAlpha = Math.max(0, Math.min(1, cfg.opacity));
    ctx.imageSmoothingEnabled = true;

    const stepY = totalY / stripCount;
    for (let i = 0; i < stripCount; i++) {
      const sy0 = yMin + i * stepY;
      const sy1 = sy0 + stepY;
      const s = computePerspectiveStripSlice(
        sy0,
        sy1,
        player.y,
        camX,
        hw,
        viewW,
        viewH,
        cfg.repeatLengthWorld,
        trackStripScratch
      );
      if (!s.valid) continue;

      const mip = mips[s.mipLevel];
      const mipW = mip.width;
      const tileH = mip.height * 0.5;
      const srcY = s.vTop * tileH;
      const srcH = Math.max(1, s.vSpan * tileH);
      ctx.drawImage(mip, 0, srcY, mipW, srcH, s.dstX, s.dstY, s.dstW, s.dstH);
    }

    ctx.globalAlpha = 1;
    const fogGrad = ctx.createLinearGradient(0, horizonY, 0, yMax);
    fogGrad.addColorStop(0, sec.skyHor);
    fogGrad.addColorStop(0.11, 'rgba(34, 27, 44, 0.72)');
    fogGrad.addColorStop(0.28, 'rgba(20, 22, 34, 0.22)');
    fogGrad.addColorStop(1, 'rgba(12, 15, 24, 0.08)');
    ctx.fillStyle = fogGrad;
    ctx.fillRect(0, horizonY, viewW, yMax - horizonY + 4);

    const sheen = Math.max(0, Math.min(0.25, cfg.centerSunsetSheen));
    if (sheen > 0.001) {
      const vpCx = (fl.sx + fr.sx) * 0.5;
      const nearCx = (nl.sx + nr.sx) * 0.5;
      const sheenW = Math.max(24, (nr.sx - nl.sx) * 0.26);
      const sheenGrad = ctx.createLinearGradient(0, horizonY, 0, yMax);
      sheenGrad.addColorStop(0, 'rgba(255, 196, 140, ' + (sheen * 1.4).toFixed(3) + ')');
      sheenGrad.addColorStop(0.45, 'rgba(255, 154, 96, ' + (sheen * 0.65).toFixed(3) + ')');
      sheenGrad.addColorStop(1, 'rgba(255, 154, 96, 0)');
      ctx.fillStyle = sheenGrad;
      ctx.beginPath();
      ctx.moveTo(vpCx - 6, fl.groundY);
      ctx.lineTo(vpCx + 6, fl.groundY);
      ctx.lineTo(nearCx + sheenW, nr.groundY);
      ctx.lineTo(nearCx - sheenW, nl.groundY);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();
    return true;
  }

  function renderWorld() {
    const sec = Logic.getSectorConfig(getActiveSectorIndex());
    const cam3P = { x: camX, playerY: player.y };
    const pRef = Logic.projectRunner3P(0, player.y, 0, cam3P, viewW, viewH);
    const horizonY = pRef.horizonY;
    const hw = Logic.RUNNER_HALF_WIDTH;

    frameGlActive = Boolean(glPipeline && glPipeline.isActive());
    if (frameGlActive && glPipeline) glPipeline.beginFrame();

    frameShakeX = 0;
    frameShakeY = 0;
    ctx.save();
    ctx.scale(dpr, dpr);

    // Subtle dynamic camera banking during turns
    if (gameState !== 'title' && Math.abs(cameraRollRad) > 0.0004) {
      ctx.translate(viewW * 0.5, viewH * 0.52);
      ctx.rotate(cameraRollRad);
      ctx.translate(-viewW * 0.5, -viewH * 0.52);
    }

    if (gameState !== 'title' && shakeTrauma > 0) {
      const mag = shakeTrauma * shakeTrauma * 11;
      frameShakeX = (Math.random() * 2 - 1) * mag;
      frameShakeY = (Math.random() * 2 - 1) * mag;
      ctx.translate(frameShakeX, frameShakeY);
    }

    renderDistantBackground(sec, horizonY);

    const farY = player.y - 4600;
    const nearY = player.y + 160;
    const fl = Logic.projectRunner3P(-hw, farY, 0, cam3P, viewW, viewH);
    const fr = Logic.projectRunner3P(hw, farY, 0, cam3P, viewW, viewH);
    const nl = Logic.projectRunner3P(-hw, nearY, 0, cam3P, viewW, viewH);
    const nr = Logic.projectRunner3P(hw, nearY, 0, cam3P, viewW, viewH);

    const apronW = hw + 28;
    const afl = Logic.projectRunner3P(-apronW, farY, 0, cam3P, viewW, viewH);
    const afr = Logic.projectRunner3P(apronW, farY, 0, cam3P, viewW, viewH);
    const anl = Logic.projectRunner3P(-apronW, nearY, 0, cam3P, viewW, viewH);
    const anr = Logic.projectRunner3P(apronW, nearY, 0, cam3P, viewW, viewH);
    ctx.fillStyle = '#141720';
    ctx.beginPath();
    ctx.moveTo(afl.sx, afl.groundY);
    ctx.lineTo(afr.sx, afr.groundY);
    ctx.lineTo(anr.sx, anr.groundY);
    ctx.lineTo(anl.sx, anl.groundY);
    ctx.closePath();
    ctx.fill();

    const deckGrad = ctx.createLinearGradient(0, horizonY, 0, viewH);
    deckGrad.addColorStop(0, sec.skyHor);
    deckGrad.addColorStop(0.14, '#2A2530');
    deckGrad.addColorStop(0.45, sec.deckColor);
    deckGrad.addColorStop(1, '#12151D');
    ctx.fillStyle = deckGrad;
    ctx.beginPath();
    ctx.moveTo(fl.sx, fl.groundY);
    ctx.lineTo(fr.sx, fr.groundY);
    ctx.lineTo(nr.sx, nr.groundY);
    ctx.lineTo(nl.sx, nl.groundY);
    ctx.closePath();
    ctx.fill();

    const hasTrackTexture = renderTrackTextureSurface(sec, horizonY, hw, fl, fr, nl, nr);

    const segStep = 90;
    const firstSegY = Math.floor(player.y / segStep) * segStep + segStep;
    for (let s = 22; s >= 0; s--) {
      const yFar = firstSegY - (s + 1) * segStep;
      const yNear = firstSegY - s * segStep;
      const segIdx = Math.round(yNear / segStep);
      const pFarL = Logic.projectRunner3P(-hw, yFar, 0, cam3P, viewW, viewH);
      const pNearL = Logic.projectRunner3P(-hw, yNear, 0, cam3P, viewW, viewH);
      if (pNearL.depth <= 55) continue;
      const pFarR = Logic.projectRunner3P(hw, yFar, 0, cam3P, viewW, viewH);
      const pNearR = Logic.projectRunner3P(hw, yNear, 0, cam3P, viewW, viewH);

      if (!hasTrackTexture && Math.abs(segIdx) % 2 === 0) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.028)';
        ctx.beginPath();
        ctx.moveTo(pFarL.sx, pFarL.groundY);
        ctx.lineTo(pFarR.sx, pFarR.groundY);
        ctx.lineTo(pNearR.sx, pNearR.groundY);
        ctx.lineTo(pNearL.sx, pNearL.groundY);
        ctx.closePath();
        ctx.fill();
      }

      const kerbW = 16;
      const isBoostKerb = gameState !== 'title' && boostTimer > 0;
      const kerbCol = Math.abs(segIdx) % 2 === 0 ? (isBoostKerb ? '#10B981' : sec.kerbA) : sec.kerbB;
      const kFarLo = Logic.projectRunner3P(-hw - kerbW, yFar, 4, cam3P, viewW, viewH);
      const kNearLo = Logic.projectRunner3P(-hw - kerbW, yNear, 4, cam3P, viewW, viewH);
      const kFarRo = Logic.projectRunner3P(hw + kerbW, yFar, 4, cam3P, viewW, viewH);
      const kNearRo = Logic.projectRunner3P(hw + kerbW, yNear, 4, cam3P, viewW, viewH);
      ctx.fillStyle = kerbCol;
      ctx.beginPath();
      ctx.moveTo(kFarLo.sx, kFarLo.sy);
      ctx.lineTo(pFarL.sx, pFarL.groundY);
      ctx.lineTo(pNearL.sx, pNearL.groundY);
      ctx.lineTo(kNearLo.sx, kNearLo.sy);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(pFarR.sx, pFarR.groundY);
      ctx.lineTo(kFarRo.sx, kFarRo.sy);
      ctx.lineTo(kNearRo.sx, kNearRo.sy);
      ctx.lineTo(pNearR.sx, pNearR.groundY);
      ctx.closePath();
      ctx.fill();

      if (frameGlActive && glPipeline && s <= 12 && Math.abs(segIdx) % 2 === 0 && pNearL.scale > 0.24) {
        const kerbHdr = isBoostKerb ? 2.15 : 1.45;
        const kerbThick = Math.max(3, pNearL.scale * 9.5);
        glPipeline.pushEmissiveSegment(
          kFarLo.sx + frameShakeX,
          kFarLo.sy + frameShakeY,
          kNearLo.sx + frameShakeX,
          kNearLo.sy + frameShakeY,
          kerbThick,
          kerbCol,
          kerbHdr
        );
        glPipeline.pushEmissiveSegment(
          kFarRo.sx + frameShakeX,
          kFarRo.sy + frameShakeY,
          kNearRo.sx + frameShakeX,
          kNearRo.sy + frameShakeY,
          kerbThick,
          kerbCol,
          kerbHdr
        );
      }

      if (Math.abs(segIdx) % 2 === 0 && pNearL.scale > 0.22) {
        const pulseAlpha = (0.28 + 0.16 * Math.sin(elapsedTime * 7 - s * 0.5)) * Math.min(1, pNearL.scale * 1.4);
        ctx.fillStyle = isBoostKerb
          ? 'rgba(52, 211, 153, ' + pulseAlpha.toFixed(3) + ')'
          : 'rgba(255, 209, 102, ' + (pulseAlpha * 0.65).toFixed(3) + ')';
        const mW = Math.max(2, pNearL.scale * 3.5);
        const mH = Math.max(2, (pNearL.groundY - pFarL.groundY) * 0.45);
        ctx.fillRect(kNearLo.sx - mW * 1.6, pNearL.groundY - mH, mW, mH);
        ctx.fillRect(kNearRo.sx + mW * 0.6, pNearR.groundY - mH, mW, mH);
      }

      if (!hasTrackTexture) {
        ctx.strokeStyle = 'rgba(245, 242, 235,' + Math.min(0.18, pNearL.scale * 0.22).toFixed(3) + ')';
        ctx.lineWidth = Math.max(0.6, pNearL.scale * 1.1);
        ctx.beginPath();
        ctx.moveTo(pNearL.sx, pNearL.groundY);
        ctx.lineTo(pNearR.sx, pNearR.groundY);
        ctx.stroke();
      }

      if (Math.abs(segIdx) % 5 === 0 && pNearL.dz > -20 && pNearL.dz < 1350) {
        const pBaseL = Logic.projectRunner3P(-hw - 32, yNear, 0, cam3P, viewW, viewH);
        const pTopL = Logic.projectRunner3P(-hw - 26, yNear, 142, cam3P, viewW, viewH);
        const pBaseR = Logic.projectRunner3P(hw + 32, yNear, 0, cam3P, viewW, viewH);
        const pTopR = Logic.projectRunner3P(hw + 26, yNear, 142, cam3P, viewW, viewH);
        const colW = Math.max(2.5, pBaseL.scale * 16);
        const archAlpha = Math.max(0.12, Math.min(0.88, pBaseL.scale * 1.3));
        ctx.save();
        ctx.globalAlpha = archAlpha;
        ctx.fillStyle = sec.monolith;
        ctx.strokeStyle = sec.monolithEdge;
        ctx.lineWidth = Math.max(1, pBaseL.scale * 1.8);
        ctx.fillRect(pBaseL.sx - colW, pTopL.sy, colW, pBaseL.sy - pTopL.sy);
        ctx.strokeRect(pBaseL.sx - colW, pTopL.sy, colW, pBaseL.sy - pTopL.sy);
        ctx.fillRect(pBaseR.sx, pTopR.sy, colW, pBaseR.sy - pTopR.sy);
        ctx.strokeRect(pBaseR.sx, pTopR.sy, colW, pBaseR.sy - pTopR.sy);
        if (frameGlActive && glPipeline && pBaseL.scale > 0.34) {
          const pylH = Math.max(6, (pBaseL.sy - pTopL.sy) * 0.5);
          glPipeline.pushOccluderBox(pBaseL.sx - colW * 0.5 + frameShakeX, pTopL.sy + pylH + frameShakeY, colW * 0.5, pylH);
          glPipeline.pushOccluderBox(pBaseR.sx + colW * 0.5 + frameShakeX, pTopR.sy + pylH + frameShakeY, colW * 0.5, pylH);
        }
        if (Math.abs(segIdx) % 10 === 0) {
          const beamH = Math.max(2, pBaseL.scale * 11);
          ctx.fillRect(pTopL.sx - colW, pTopL.sy, pTopR.sx + colW - (pTopL.sx - colW), beamH);
          ctx.strokeRect(pTopL.sx - colW, pTopL.sy, pTopR.sx + colW - (pTopL.sx - colW), beamH);
          ctx.fillStyle = sec.kerbA;
          const bR = Math.max(1.2, pBaseL.scale * 2.8);
          ctx.beginPath();
          ctx.arc(pTopL.sx, pTopL.sy + beamH * 0.5, bR, 0, Math.PI * 2);
          ctx.arc(pTopR.sx, pTopR.sy + beamH * 0.5, bR, 0, Math.PI * 2);
          ctx.fill();
          if (frameGlActive && glPipeline) {
            const glR = Math.max(8, bR * 5.2);
            glPipeline.pushEmissiveDisc(pTopL.sx + frameShakeX, pTopL.sy + beamH * 0.5 + frameShakeY, glR, glR, sec.kerbA, 2.2, 0);
            glPipeline.pushEmissiveDisc(pTopR.sx + frameShakeX, pTopR.sy + beamH * 0.5 + frameShakeY, glR, glR, sec.kerbA, 2.2, 0);
          }
        }
        ctx.restore();
      }
    }

    if (!hasTrackTexture || TRACK_TEXTURE_CONFIG.drawLaneLinesOverTexture !== false) {
      const lanes = [-0.34, 0.34];
      for (let l = 0; l < lanes.length; l++) {
        const lx = lanes[l] * hw;
        const pf = Logic.projectRunner3P(lx, farY, 0, cam3P, viewW, viewH);
        const pn = Logic.projectRunner3P(lx, nearY, 0, cam3P, viewW, viewH);
        ctx.strokeStyle = sec.laneLine;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(pf.sx, pf.groundY);
        ctx.lineTo(pn.sx, pn.groundY);
        ctx.stroke();
      }
    }

    if (bgLastMode === 'image') {
      const vpCx = (fl.sx + fr.sx) * 0.5;
      const mistR = Math.max(76, viewW * 0.14);
      const mistGrad = ctx.createRadialGradient(vpCx, horizonY + 4, 4, vpCx, horizonY + 6, mistR);
      mistGrad.addColorStop(0, sec.skyHor + '48');
      mistGrad.addColorStop(0.5, sec.skyHor + '18');
      mistGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = mistGrad;
      ctx.fillRect(vpCx - mistR, horizonY - mistR * 0.4, mistR * 2, mistR * 1.4);
    } else {
      const hazeGrad = ctx.createLinearGradient(0, horizonY - 12, 0, horizonY + 48);
      hazeGrad.addColorStop(0, sec.skyHor + 'CC');
      hazeGrad.addColorStop(0.35, sec.skyHor + '44');
      hazeGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = hazeGrad;
      ctx.fillRect(0, horizonY - 12, viewW, 60);
    }

    // Sector-aware 3D Perspective Atmospheric Motes
    const motePalette: Record<SectorId, [string, string]> = {
      helios: ['#FFD166', '#67E8F9'],
      valkyrie: ['#5EEAD4', '#A7F3D0'],
      foundry: ['#F59E0B', '#EF4444'],
      aether: ['#93C5FD', '#FDBA74'],
      zenith: ['#FDE047', '#FBBF24'],
    };
    const mPair = motePalette[sec.id] || motePalette.helios;
    ctx.save();
    ctx.lineCap = 'round';
    const dustSpeedMult = gameState !== 'title' ? 1 + camSurge * 0.8 : 0.75;
    for (let di = 0; di < canyonDust.length; di++) {
      const cd = canyonDust[di];
      const dzSpan = 1320;
      const wrapDz = ((cd.phase + player.y * -0.85 * dustSpeedMult) % dzSpan + dzSpan) % dzSpan;
      const worldY = player.y - (dzSpan - wrapDz);
      const pHead = Logic.projectRunner3P(cd.x, worldY, cd.z, cam3P, viewW, viewH);
      const pTail = Logic.projectRunner3P(cd.x, worldY - 22 * dustSpeedMult, cd.z, cam3P, viewW, viewH);
      if (!pHead.visible || !pTail.visible) continue;
      ctx.globalAlpha = Math.min(0.45, pHead.scale * 0.48);
      ctx.strokeStyle = di % 3 === 0 ? mPair[0] : mPair[1];
      ctx.lineWidth = Math.max(0.8, pHead.scale * 1.5);
      ctx.beginPath();
      ctx.moveTo(pTail.sx, pTail.sy);
      ctx.lineTo(pHead.sx, pHead.sy);
      ctx.stroke();
    }
    ctx.restore();

    if (gameState !== 'title' && (boostTimer > 0 || player.dashTimer > 0 || overdriveTimer > 0)) {
      const vpX = viewW * 0.5 - camX * 0.14;
      ctx.save();
      ctx.strokeStyle = boostTimer > 0 ? 'rgba(110, 231, 183, 0.42)' : 'rgba(255, 215, 130, 0.36)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let ws = 0; ws < 14; ws++) {
        const ang = (ws / 14) * Math.PI * 2 + 0.15;
        const ph = (elapsedTime * 3.1 + ws * 0.29) % 1;
        const r1 = 44 + ph * ph * 220;
        const r2 = r1 + 26 + ph * 48;
        ctx.moveTo(vpX + Math.cos(ang) * r1, horizonY + Math.sin(ang) * r1 * 0.72);
        ctx.lineTo(vpX + Math.cos(ang) * r2, horizonY + Math.sin(ang) * r2 * 0.72);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Floor-Mounted Hazards (Boost Pads, Electric Lanes, Boss Beams, Shockwaves)
    if (gameState !== 'title') {
      for (let i = 0; i < obstacles.length; i++) {
        const ob = obstacles[i];
        if (ob.dead) continue;
        if (ob.kind === 'boost_pad') {
          const bFL = Logic.projectRunner3P(ob.x - ob.width * 0.5, ob.y - ob.height * 0.5, 1, cam3P, viewW, viewH);
          const bFR = Logic.projectRunner3P(ob.x + ob.width * 0.5, ob.y - ob.height * 0.5, 1, cam3P, viewW, viewH);
          const bNL = Logic.projectRunner3P(ob.x - ob.width * 0.5, ob.y + ob.height * 0.5, 1, cam3P, viewW, viewH);
          const bNR = Logic.projectRunner3P(ob.x + ob.width * 0.5, ob.y + ob.height * 0.5, 1, cam3P, viewW, viewH);
          if ((!bNL.visible && !bFL.visible) || bNL.dz < -46) continue;
          ctx.save();
          ctx.fillStyle = ob.triggered ? 'rgba(16, 185, 129, 0.5)' : 'rgba(16, 185, 129, 0.28)';
          ctx.strokeStyle = '#34D399';
          ctx.lineWidth = Math.max(1.2, bNL.scale * 2);
          ctx.beginPath();
          ctx.moveTo(bFL.sx, bFL.sy);
          ctx.lineTo(bFR.sx, bFR.sy);
          ctx.lineTo(bNR.sx, bNR.sy);
          ctx.lineTo(bNL.sx, bNL.sy);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.strokeStyle = '#ECFDF5';
          ctx.lineWidth = Math.max(1.2, bNL.scale * 2.2);
          for (let c = 0; c < 3; c++) {
            const frac = c / 3 + ((elapsedTime * 1.5) % 0.33);
            const cy = ob.y + ob.height * (0.42 - frac * 0.84);
            const cL = Logic.projectRunner3P(ob.x - ob.width * 0.3, cy + 9, 2, cam3P, viewW, viewH);
            const cM = Logic.projectRunner3P(ob.x, cy - 9, 2, cam3P, viewW, viewH);
            const cR = Logic.projectRunner3P(ob.x + ob.width * 0.3, cy + 9, 2, cam3P, viewW, viewH);
            ctx.beginPath();
            ctx.moveTo(cL.sx, cL.sy);
            ctx.lineTo(cM.sx, cM.sy);
            ctx.lineTo(cR.sx, cR.sy);
            ctx.stroke();
          }
          ctx.restore();
          if (frameGlActive && glPipeline) {
            const padCx = (bFL.sx + bFR.sx + bNL.sx + bNR.sx) * 0.25 + frameShakeX;
            const padCy = (bFL.sy + bFR.sy + bNL.sy + bNR.sy) * 0.25 + frameShakeY;
            glPipeline.pushEmissiveDisc(
              padCx,
              padCy,
              Math.max(16, Math.abs(bNR.sx - bNL.sx) * 0.58),
              Math.max(12, Math.abs(bNL.sy - bFL.sy) * 0.62),
              '#34D399',
              ob.triggered ? 3.2 : 2.3,
              0
            );
          }
        } else if (ob.kind === 'electric_lane') {
          const halfW = ob.width * 0.5;
          const halfL = ob.length * 0.5;
          const eFL = Logic.projectRunner3P(ob.x - halfW, ob.y - halfL, 2, cam3P, viewW, viewH);
          const eFR = Logic.projectRunner3P(ob.x + halfW, ob.y - halfL, 2, cam3P, viewW, viewH);
          const eNL = Logic.projectRunner3P(ob.x - halfW, ob.y + halfL, 2, cam3P, viewW, viewH);
          const eNR = Logic.projectRunner3P(ob.x + halfW, ob.y + halfL, 2, cam3P, viewW, viewH);
          if ((!eNL.visible && !eFL.visible) || eNL.dz < -48) continue;
          const flick = 0.72 + 0.28 * Math.sin(ob.pulse);
          ctx.save();
          ctx.fillStyle = 'rgba(139, 92, 246, ' + (0.28 * flick).toFixed(3) + ')';
          ctx.strokeStyle = '#38BDF8';
          ctx.lineWidth = Math.max(1.2, eNL.scale * 2.2);
          ctx.beginPath();
          ctx.moveTo(eFL.sx, eFL.sy);
          ctx.lineTo(eFR.sx, eFR.sy);
          ctx.lineTo(eNR.sx, eNR.sy);
          ctx.lineTo(eNL.sx, eNL.sy);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();

          // Zipping arc bolt across the electrified floor lane
          const zMid = ob.y + Math.sin(elapsedTime * 11 + ob.pulse) * (halfL * 0.55);
          const arcL = Logic.projectRunner3P(ob.x - halfW * 0.85, zMid, 8, cam3P, viewW, viewH);
          const arcR = Logic.projectRunner3P(ob.x + halfW * 0.85, zMid + 12, 8, cam3P, viewW, viewH);
          ctx.strokeStyle = '#E0F2FE';
          ctx.lineWidth = Math.max(1.4, eNL.scale * 2.6);
          ctx.beginPath();
          ctx.moveTo(arcL.sx, arcL.sy);
          ctx.lineTo((arcL.sx + arcR.sx) * 0.5, (arcL.sy + arcR.sy) * 0.5 - 5 * eNL.scale);
          ctx.lineTo(arcR.sx, arcR.sy);
          ctx.stroke();
          ctx.restore();
          if (frameGlActive && glPipeline) {
            glPipeline.pushEmissiveSegment(
              (eFL.sx + eFR.sx) * 0.5 + frameShakeX,
              (eFL.sy + eFR.sy) * 0.5 + frameShakeY,
              (eNL.sx + eNR.sx) * 0.5 + frameShakeX,
              (eNL.sy + eNR.sy) * 0.5 + frameShakeY,
              Math.max(14, (eNR.sx - eNL.sx) * 0.45),
              '#A78BFA',
              1.9 * flick
            );
          }
        }
      }

      // Boss Telegraphed / Firing Lane Beams (single or dual lane)
      if (boss && boss.beamState !== 'idle') {
        const lanes = boss.beamLaneX2 < 900 ? [boss.beamLaneX, boss.beamLaneX2] : [boss.beamLaneX];
        const isFire = boss.beamState === 'fire';
        for (const laneX of lanes) {
          const bL1 = Logic.projectRunner3P(laneX - 32, boss.y, 4, cam3P, viewW, viewH);
          const bR1 = Logic.projectRunner3P(laneX + 32, boss.y, 4, cam3P, viewW, viewH);
          const bL2 = Logic.projectRunner3P(laneX - 32, player.y + 40, 4, cam3P, viewW, viewH);
          const bR2 = Logic.projectRunner3P(laneX + 32, player.y + 40, 4, cam3P, viewW, viewH);
          ctx.save();
          ctx.fillStyle = isFire ? 'rgba(255, 87, 34, 0.56)' : 'rgba(239, 68, 68, 0.24)';
          ctx.beginPath();
          ctx.moveTo(bL1.sx, bL1.sy);
          ctx.lineTo(bR1.sx, bR1.sy);
          ctx.lineTo(bR2.sx, bR2.sy);
          ctx.lineTo(bL2.sx, bL2.sy);
          ctx.closePath();
          ctx.fill();
          if (isFire) {
            const c1 = Logic.projectRunner3P(laneX, boss.y, 26, cam3P, viewW, viewH);
            const c2 = Logic.projectRunner3P(laneX, player.y + 40, 26, cam3P, viewW, viewH);
            ctx.strokeStyle = '#FFF7ED';
            ctx.lineWidth = 10;
            ctx.beginPath();
            ctx.moveTo(c1.sx, c1.sy);
            ctx.lineTo(c2.sx, c2.sy);
            ctx.stroke();
            if (frameGlActive && glPipeline) {
              glPipeline.pushEmissiveSegment(c1.sx + frameShakeX, c1.sy + frameShakeY, c2.sx + frameShakeX, c2.sy + frameShakeY, 26, boss.profile.primaryColor, 5.2);
            }
          } else if (frameGlActive && glPipeline) {
            glPipeline.pushEmissiveSegment(
              (bL1.sx + bR1.sx) * 0.5 + frameShakeX,
              (bL1.sy + bR1.sy) * 0.5 + frameShakeY,
              (bL2.sx + bR2.sx) * 0.5 + frameShakeX,
              (bL2.sy + bR2.sy) * 0.5 + frameShakeY,
              18,
              '#EF4444',
              1.9
            );
          }
          ctx.restore();
        }
      }

      for (let i = 0; i < shockwaves.length; i++) {
        const sw = shockwaves[i];
        const sp = Logic.projectRunner3P(sw.x, sw.y, 12, cam3P, viewW, viewH);
        if (!sp.visible || sp.dz < -42) continue;
        const a = Math.max(0, sw.life / sw.maxLife);
        ctx.save();
        ctx.globalAlpha = a * 0.8;
        ctx.strokeStyle = sw.color;
        ctx.lineWidth = Math.max(1.5, 4 * a * sp.scale);
        ctx.beginPath();
        ctx.ellipse(sp.sx, sp.sy, sw.r * sp.scale, sw.r * sp.scale * 0.42, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        if (frameGlActive && glPipeline) {
          glPipeline.pushEmissiveDisc(
            sp.sx + frameShakeX,
            sp.sy + frameShakeY,
            Math.max(14, sw.r * sp.scale * 1.15),
            Math.max(8, sw.r * sp.scale * 0.52),
            sw.color,
            3.8 * a,
            2
          );
        }
      }
    }

    // Painter's Depth Queue
    const queue: RenderQueueItem[] = [];
    const isVisible3P = (p: ProjectedPoint3P) => p.visible && p.dz >= -44;

    if (gameState !== 'title') {
      for (let i = 0; i < obstacles.length; i++) {
        const ob = obstacles[i];
        if (ob.dead || ob.kind === 'boost_pad' || ob.kind === 'electric_lane') continue;
        const p = Logic.projectRunner3P(ob.x || 0, ob.y, 20, cam3P, viewW, viewH);
        if (isVisible3P(p)) queue.push({ kind: ob.kind, y: ob.y, obj: ob, p });
      }
      for (let i = 0; i < gates.length; i++) {
        const gp = gates[i];
        const p = Logic.projectRunner3P(0, gp.y, 0, cam3P, viewW, viewH);
        if (isVisible3P(p)) queue.push({ kind: 'gate', y: gp.y, obj: gp, p });
      }
      for (let i = 0; i < boulders.length; i++) {
        const rk = boulders[i];
        const p = Logic.projectRunner3P(rk.x, rk.y, 22, cam3P, viewW, viewH);
        if (isVisible3P(p)) queue.push({ kind: 'boulder', y: rk.y, obj: rk, p });
      }
      for (let i = 0; i < pickups.length; i++) {
        const pk = pickups[i];
        const p = Logic.projectRunner3P(pk.x, pk.y, 20, cam3P, viewW, viewH);
        if (isVisible3P(p)) queue.push({ kind: 'pickup', y: pk.y, obj: pk, p });
      }
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (e.dead) continue;
        const p = Logic.projectRunner3P(e.x, e.y, 24, cam3P, viewW, viewH);
        if (isVisible3P(p)) queue.push({ kind: 'enemy', y: e.y, obj: e, p });
      }
      if (boss && !boss.dead) {
        const bp = Logic.projectRunner3P(boss.x, boss.y, 44, cam3P, viewW, viewH);
        if (isVisible3P(bp)) queue.push({ kind: 'boss', y: boss.y, obj: boss, p: bp });
      }
    }

    const titleShowcaseOffsetY = gameState === 'title' ? (viewW / Math.max(1, viewH) < 1.2 ? 132 : 52) : 0;
    if (deathDelay <= 0 || victoryFlag) {
      const bob = Math.sin(elapsedTime * 3.8) * 2.4 + Math.sin(elapsedTime * 7.6) * 0.55;
      const baseElevZ = gameState === 'title' ? 32 : 26;
      const dashLift = player.dashTimer > 0 ? 5.5 : boostTimer > 0 ? 2.0 : 0;
      const elevZ = baseElevZ + bob + dashLift;
      const pp = Logic.projectRunner3P(player.x, player.y - titleShowcaseOffsetY, elevZ, cam3P, viewW, viewH);
      queue.push({ kind: 'player', y: player.y + 4, p: pp, titleOffsetY: titleShowcaseOffsetY, elevZ, baseElevZ });
    }

    queue.sort((a, b) => a.y - b.y);

    for (let qi = 0; qi < queue.length; qi++) {
      const item = queue[qi];
      if (item.kind === 'laser_gate') {
        drawLaserGate3P(item.obj, cam3P, hw);
      } else if (item.kind === 'gate') {
        drawTacticalGate3P(item.obj, cam3P);
      } else if (item.kind === 'plasma_mine') {
        drawPlasmaMine3P(item.obj, item.p);
      } else if (item.kind === 'rail_turret') {
        drawRailTurret3P(item.obj, item.p);
      } else if (item.kind === 'boulder') {
        drawBoulder3P(item.obj, item.p);
      } else if (item.kind === 'pickup') {
        drawPickup3P(item.obj, item.p);
      } else if (item.kind === 'enemy') {
        drawEnemy3P(item.obj, item.p, cam3P);
      } else if (item.kind === 'boss') {
        drawBossEntity(ctx, item.obj, item.p, elapsedTime, glPipeline, frameGlActive, frameShakeX, frameShakeY);
      } else if (item.kind === 'player') {
        drawPlayer3P(item.p, cam3P, item.titleOffsetY, item.elevZ, item.baseElevZ);
      }
    }

    // 3D Projectiles, Chain Lightning Arcs, Enemy Bullets, Particles & Floating Combat Numbers
    if (gameState !== 'title') {
      for (let i = 0; i < chainArcs.length; i++) {
        const arc = chainArcs[i];
        const a1 = Logic.projectRunner3P(arc.x1, arc.y1, 24, cam3P, viewW, viewH);
        const a2 = Logic.projectRunner3P(arc.x2, arc.y2, 24, cam3P, viewW, viewH);
        if (!a1.visible || !a2.visible) continue;
        const alpha = Math.max(0, arc.life / arc.maxLife);
        const midX = (a1.sx + a2.sx) * 0.5 + (Math.random() - 0.5) * 14;
        const midY = (a1.sy + a2.sy) * 0.5 + (Math.random() - 0.5) * 10;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = arc.color;
        ctx.lineWidth = Math.max(2, 4.2 * a1.scale);
        ctx.beginPath();
        ctx.moveTo(a1.sx, a1.sy);
        ctx.lineTo(midX, midY);
        ctx.lineTo(a2.sx, a2.sy);
        ctx.stroke();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = Math.max(1, 1.6 * a1.scale);
        ctx.stroke();
        ctx.restore();
        if (frameGlActive && glPipeline) {
          glPipeline.pushEmissiveSegment(a1.sx + frameShakeX, a1.sy + frameShakeY, a2.sx + frameShakeX, a2.sy + frameShakeY, 10, arc.color, 3.8 * alpha);
        }
      }

      for (let i = 0; i < projectiles.length; i++) {
        const pr = projectiles[i];
        const pH = Logic.projectRunner3P(pr.x, pr.y, 24, cam3P, viewW, viewH);
        if (!isVisible3P(pH)) continue;
        const tailLen = pr.kind === 'missile' ? 22 : pr.pierceLeft > 0 ? 38 : 28;
        const pT = Logic.projectRunner3P(
          pr.x - Math.cos(pr.angle) * tailLen,
          pr.y - Math.sin(pr.angle) * tailLen,
          24,
          cam3P,
          viewW,
          viewH
        );
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = pr.color;
        ctx.lineWidth = Math.max(2, (pr.kind === 'missile' ? 6.0 : 4.8) * pH.scale);
        ctx.beginPath();
        ctx.moveTo(pT.sx, pT.sy);
        ctx.lineTo(pH.sx, pH.sy);
        ctx.stroke();
        ctx.strokeStyle = '#FFFDF5';
        ctx.lineWidth = Math.max(1, 2.0 * pH.scale);
        ctx.stroke();
        ctx.restore();
        if (frameGlActive && glPipeline) {
          glPipeline.pushEmissiveSegment(
            pT.sx + frameShakeX,
            pT.sy + frameShakeY,
            pH.sx + frameShakeX,
            pH.sy + frameShakeY,
            Math.max(5.5, 11 * pH.scale),
            pr.color,
            overdriveTimer > 0 ? 4.8 : 3.9
          );
        }
      }

      for (let i = 0; i < enemyBullets.length; i++) {
        const b = enemyBullets[i];
        const bp = Logic.projectRunner3P(b.x, b.y, 24, cam3P, viewW, viewH);
        if (!isVisible3P(bp)) continue;
        const br = Math.max(2.6, b.radius * bp.scale * 1.25);
        ctx.fillStyle = b.color;
        ctx.strokeStyle = '#FFF7ED';
        ctx.lineWidth = Math.max(1, bp.scale * 1.8);
        ctx.beginPath();
        ctx.arc(bp.sx, bp.sy, br, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (frameGlActive && glPipeline) {
          const er = Math.max(9, br * 2.8);
          glPipeline.pushEmissiveDisc(bp.sx + frameShakeX, bp.sy + frameShakeY, er, er, b.color, 3.2, 0);
        }
      }

      for (let i = 0; i < MAX_PARTICLES; i++) {
        const pt = particles[i];
        if (!pt.active) continue;
        const pp = Logic.projectRunner3P(pt.x, pt.y, pt.z, cam3P, viewW, viewH);
        if (!isVisible3P(pp)) continue;
        const a = Math.max(0, pt.life / pt.maxLife);
        ctx.globalAlpha = a;
        ctx.fillStyle = pt.color;
        ctx.fillRect(pp.sx - pt.size * pp.scale * 0.5, pp.sy - pt.size * pp.scale * 0.5, pt.size * pp.scale, pt.size * pp.scale);
        if (frameGlActive && glPipeline && a > 0.16 && (i & 1) === 0) {
          const pr = Math.max(7, pt.size * pp.scale * 3.2);
          glPipeline.pushEmissiveDisc(pp.sx + frameShakeX, pp.sy + frameShakeY, pr, pr, pt.color, 3.5 * a, 0);
        }
      }
      ctx.globalAlpha = 1;

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < floatTexts.length; i++) {
        const ft = floatTexts[i];
        const fp = Logic.projectRunner3P(ft.x, ft.y, ft.z, cam3P, viewW, viewH);
        if (!isVisible3P(fp)) continue;
        ctx.globalAlpha = Math.min(1, (ft.life / ft.maxLife) * 1.4);
        const sz = Math.max(11, Math.min(18, Math.round(14 * Math.max(0.8, fp.scale))));
        ctx.font = '800 ' + sz + 'px "Barlow Condensed", system-ui, sans-serif';
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#11131A';
        ctx.strokeText(ft.text, fp.sx, fp.sy);
        ctx.fillStyle = ft.color;
        ctx.fillText(ft.text, fp.sx, fp.sy);
      }
      ctx.globalAlpha = 1;
    }

    const scrim = ctx.createLinearGradient(0, viewH * 0.84, 0, viewH);
    scrim.addColorStop(0, 'rgba(15, 17, 24, 0)');
    scrim.addColorStop(1, 'rgba(15, 17, 24, 0.78)');
    ctx.fillStyle = scrim;
    ctx.fillRect(-36, viewH * 0.84, viewW + 72, viewH * 0.22);

    ctx.restore();

    if (frameGlActive && glPipeline) {
      glPipeline.renderFrame(canvas, horizonY, elapsedTime, resizeCanvas, {
        aberration: gameState !== 'title' ? aberrationFx : 0,
        speedIntensity: gameState !== 'title' ? camSurge : 0,
      });
    }
  }

  function drawLaserGate3P(ob: ObstacleEntity, cam3P: { x: number; playerY: number }, hw: number) {
    const gapL = ob.gapCenter - ob.gapWidth * 0.5;
    const gapR = ob.gapCenter + ob.gapWidth * 0.5;
    const wallH = 44;
    ctx.save();
    function drawWall(xA: number, xB: number) {
      if (xB - xA < 8) return;
      const p0 = Logic.projectRunner3P(xA, ob.y, 0, cam3P, viewW, viewH);
      const p1 = Logic.projectRunner3P(xB, ob.y, 0, cam3P, viewW, viewH);
      const p2 = Logic.projectRunner3P(xB, ob.y, wallH, cam3P, viewW, viewH);
      const p3 = Logic.projectRunner3P(xA, ob.y, wallH, cam3P, viewW, viewH);
      ctx.fillStyle = 'rgba(239, 68, 68, 0.34)';
      ctx.beginPath();
      ctx.moveTo(p0.sx, p0.sy);
      ctx.lineTo(p1.sx, p1.sy);
      ctx.lineTo(p2.sx, p2.sy);
      ctx.lineTo(p3.sx, p3.sy);
      ctx.closePath();
      ctx.fill();
      for (let b = 0; b < 3; b++) {
        const bh = 10 + b * 14;
        const bA = Logic.projectRunner3P(xA, ob.y, bh, cam3P, viewW, viewH);
        const bB = Logic.projectRunner3P(xB, ob.y, bh, cam3P, viewW, viewH);
        ctx.strokeStyle = '#FF5722';
        ctx.lineWidth = Math.max(1.8, bA.scale * 4.4);
        ctx.beginPath();
        ctx.moveTo(bA.sx, bA.sy);
        ctx.lineTo(bB.sx, bB.sy);
        ctx.stroke();
        ctx.strokeStyle = '#FFF5D6';
        ctx.lineWidth = Math.max(0.8, bA.scale * 1.5);
        ctx.stroke();
        if (frameGlActive && glPipeline && b === 1) {
          glPipeline.pushEmissiveSegment(
            bA.sx + frameShakeX,
            bA.sy + frameShakeY,
            bB.sx + frameShakeX,
            bB.sy + frameShakeY,
            Math.max(8, bA.scale * 16),
            '#FF5722',
            3.5
          );
        }
      }
    }
    drawWall(-hw, gapL);
    drawWall(gapR, hw);

    const pylXs = [gapL, gapR];
    for (let i = 0; i < 2; i++) {
      const pb = Logic.projectRunner3P(pylXs[i], ob.y, 0, cam3P, viewW, viewH);
      const pt = Logic.projectRunner3P(pylXs[i], ob.y, wallH + 10, cam3P, viewW, viewH);
      const pw = Math.max(3, pb.scale * 8.5);
      ctx.fillStyle = '#212532';
      ctx.strokeStyle = '#FFB703';
      ctx.lineWidth = Math.max(1, pb.scale * 1.8);
      ctx.fillRect(pb.sx - pw * 0.5, pt.sy, pw, pb.sy - pt.sy);
      ctx.strokeRect(pb.sx - pw * 0.5, pt.sy, pw, pb.sy - pt.sy);
      if (frameGlActive && glPipeline && pb.scale > 0.25) {
        const hh = Math.max(5, (pb.sy - pt.sy) * 0.5);
        glPipeline.pushOccluderBox(pb.sx + frameShakeX, pt.sy + hh + frameShakeY, pw * 0.65, hh);
        glPipeline.pushEmissiveDisc(pt.sx + frameShakeX, pt.sy + frameShakeY, Math.max(7, pw * 1.4), Math.max(7, pw * 1.4), '#FFB703', 2.2, 0);
      }
    }
    ctx.restore();
  }

  function drawRailTurret3P(ob: ObstacleEntity, p: ProjectedPoint3P) {
    const sc = p.scale * 1.25;
    ctx.save();
    ctx.translate(p.sx, p.sy);
    ctx.scale(sc, sc);
    ctx.fillStyle = ob.hitFlash > 0 ? '#FFFFFF' : '#1E2538';
    ctx.strokeStyle = ob.hitFlash > 0 ? '#FFFFFF' : '#F59E0B';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.roundRect(-12, -12, 24, 24, 5);
    ctx.fill();
    ctx.stroke();

    // Gun barrel aimed inward toward track center
    const dir = ob.side === 'left' ? 1 : -1;
    ctx.fillStyle = '#F59E0B';
    ctx.fillRect(dir > 0 ? 4 : -18, -3, 14, 6);
    ctx.fillStyle = '#FEF08A';
    ctx.beginPath();
    ctx.arc(0, 0, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (ob.maxHp > 0 && ob.hp < ob.maxHp && p.scale > 0.28) {
      const bw = Math.max(16, 26 * sc);
      ctx.fillStyle = 'rgba(8, 12, 22, 0.75)';
      ctx.fillRect(p.sx - bw * 0.5, p.sy - 18 * sc, bw, 3);
      ctx.fillStyle = '#F59E0B';
      ctx.fillRect(p.sx - bw * 0.5, p.sy - 18 * sc, bw * Math.max(0, ob.hp / ob.maxHp), 3);
    }
    if (frameGlActive && glPipeline) {
      glPipeline.pushEmissiveDisc(p.sx + frameShakeX, p.sy + frameShakeY, 16 * sc, 16 * sc, '#F59E0B', 2.4, 0);
    }
  }

  function drawTacticalGate3P(gp: GatePairEntity, cam3P: { x: number; playerY: number }) {
    const sides = [gp.left, gp.right];
    const gateH = 74;
    for (let si = 0; si < 2; si++) {
      const g = sides[si];
      const isChosen = gp.taken && gp.chosenSide === g.side;
      const alpha = gp.taken ? (isChosen ? Math.max(0, gp.fade / 0.4) : Math.max(0, (gp.fade / 0.4) * 0.2)) : 1;
      if (alpha <= 0.02) continue;

      const bL = Logic.projectRunner3P(g.x - g.width * 0.46, gp.y, 0, cam3P, viewW, viewH);
      const bR = Logic.projectRunner3P(g.x + g.width * 0.46, gp.y, 0, cam3P, viewW, viewH);
      const tL = Logic.projectRunner3P(g.x - g.width * 0.46, gp.y, gateH, cam3P, viewW, viewH);
      const tR = Logic.projectRunner3P(g.x + g.width * 0.46, gp.y, gateH, cam3P, viewW, viewH);
      const sc = bL.scale;
      const gatePxW = Math.abs(tR.sx - tL.sx);

      ctx.save();
      ctx.globalAlpha = alpha;

      const hg = ctx.createLinearGradient(0, tL.sy, 0, bL.sy);
      hg.addColorStop(0, g.color + '4A');
      hg.addColorStop(0.55, 'rgba(20, 22, 29, 0.72)');
      hg.addColorStop(1, g.color + '18');
      ctx.fillStyle = hg;
      ctx.beginPath();
      ctx.moveTo(bL.sx, bL.sy);
      ctx.lineTo(bR.sx, bR.sy);
      ctx.lineTo(tR.sx, tR.sy);
      ctx.lineTo(tL.sx, tL.sy);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = g.color;
      ctx.lineWidth = Math.max(1.8, sc * (isChosen ? 4.4 : 3.0));
      ctx.beginPath();
      ctx.moveTo(bL.sx, bL.sy);
      ctx.lineTo(tL.sx, tL.sy);
      ctx.lineTo(tR.sx, tR.sy);
      ctx.lineTo(bR.sx, bR.sy);
      ctx.stroke();

      // Anti-overlap label logic: hide wide text far in the distance (< 52px gate width), show diamond emblem until closer
      const midX = (tL.sx + tR.sx) * 0.5;
      const midY = (tL.sy + bL.sy) * 0.5;
      if (gatePxW < 52) {
        const iconR = Math.max(3, Math.min(7, gatePxW * 0.16));
        ctx.fillStyle = g.color;
        ctx.beginPath();
        ctx.moveTo(midX, midY - iconR);
        ctx.lineTo(midX + iconR, midY);
        ctx.lineTo(midX, midY + iconR);
        ctx.lineTo(midX - iconR, midY);
        ctx.closePath();
        ctx.fill();
      } else {
        const maxTextW = Math.max(24, gatePxW - 10);
        let fontSz = Math.max(9, Math.min(18, Math.round(15.5 * sc)));
        ctx.font = '900 ' + fontSz + 'px "Barlow Condensed", system-ui, sans-serif';
        const meas = ctx.measureText(g.label).width;
        if (meas > maxTextW && meas > 0) {
          fontSz = Math.max(8, Math.floor(fontSz * (maxTextW / meas)));
          ctx.font = '900 ' + fontSz + 'px "Barlow Condensed", system-ui, sans-serif';
        }
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = Math.max(2, sc * 3.5);
        ctx.strokeStyle = '#11131A';
        ctx.strokeText(g.label, midX, midY - fontSz * 0.34);
        ctx.fillStyle = '#FFFDF5';
        ctx.fillText(g.label, midX, midY - fontSz * 0.34);

        if (gatePxW >= 68) {
          let subSz = Math.max(7, Math.min(11, Math.round(9.5 * sc)));
          const subTxt = g.sub.toUpperCase();
          ctx.font = '700 ' + subSz + 'px "SF Mono", Consolas, monospace';
          const sMeas = ctx.measureText(subTxt).width;
          if (sMeas > maxTextW && sMeas > 0) {
            subSz = Math.max(6.5, Math.floor(subSz * (maxTextW / sMeas)));
            ctx.font = '700 ' + subSz + 'px "SF Mono", Consolas, monospace';
          }
          ctx.strokeText(subTxt, midX, midY + fontSz * 0.56);
          ctx.fillStyle = g.color;
          ctx.fillText(subTxt, midX, midY + fontSz * 0.56);
        }
      }

      ctx.restore();
      if (frameGlActive && glPipeline && sc > 0.24) {
        const gh = Math.max(6, sc * 12);
        glPipeline.pushEmissiveSegment(tL.sx + frameShakeX, tL.sy + frameShakeY, tR.sx + frameShakeX, tR.sy + frameShakeY, gh, g.color, (isChosen ? 3.4 : 2.15) * alpha);
        glPipeline.pushEmissiveSegment(bL.sx + frameShakeX, bL.sy + frameShakeY, tL.sx + frameShakeX, tL.sy + frameShakeY, gh * 0.75, g.color, 1.55 * alpha);
        glPipeline.pushEmissiveSegment(bR.sx + frameShakeX, bR.sy + frameShakeY, tR.sx + frameShakeX, tR.sy + frameShakeY, gh * 0.75, g.color, 1.55 * alpha);
      }
    }
  }

  function drawPlasmaMine3P(ob: ObstacleEntity, p: ProjectedPoint3P) {
    const sc = p.scale;
    const r = ob.radius * sc * 1.18;
    const pulse = 0.5 + 0.5 * Math.sin(ob.pulse);
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.beginPath();
    ctx.ellipse(p.sx, p.groundY, r * 0.9, r * 0.34, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.translate(p.sx, p.sy);
    ctx.rotate(ob.pulse * 0.25);
    ctx.fillStyle = ob.hitFlash > 0 ? '#FFFFFF' : '#25212B';
    ctx.strokeStyle = ob.hitFlash > 0 ? '#FFFFFF' : ob.isBossMortar ? '#F59E0B' : '#FF5722';
    ctx.lineWidth = Math.max(1.3, sc * 2.2);
    ctx.beginPath();
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const rad = k % 2 === 0 ? r : r * 0.66;
      if (k === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
      else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = pulse > 0.5 ? '#FFB703' : '#EF4444';
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(2.2, (5 + pulse * 2.2) * sc), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    if (frameGlActive && glPipeline) {
      glPipeline.pushOccluderCircle(p.sx + frameShakeX, p.sy + frameShakeY, r * 0.75);
      const mr = Math.max(12, r * 1.6);
      glPipeline.pushEmissiveDisc(p.sx + frameShakeX, p.sy + frameShakeY, mr, mr, pulse > 0.5 ? '#FFB703' : '#FF5722', 2.6 + pulse * 0.9, 0);
    }
  }

  function drawBoulder3P(rk: BoulderEntity, p: ProjectedPoint3P) {
    const sc = p.scale * 1.18;
    const r = rk.radius * sc;
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.48)';
    ctx.beginPath();
    ctx.ellipse(p.sx, p.groundY, r * 0.95, r * 0.36, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.translate(p.sx, p.sy);
    ctx.rotate(rk.rot);
    const sides = 7;
    for (let v = 0; v < sides; v++) {
      const a1 = (v / sides) * Math.PI * 2;
      const a2 = ((v + 1) / sides) * Math.PI * 2;
      const r1 = r * (0.82 + (v % 2) * 0.18);
      const r2 = r * (0.82 + ((v + 1) % 2) * 0.18);
      const sun = 0.5 + 0.5 * Math.cos(a1 + 2.1);
      ctx.fillStyle =
        rk.hitFlash > 0
          ? '#FFFFFF'
          : rk.isExplosive
            ? 'rgb(' + Math.round(62 + sun * 95) + ',' + Math.round(28 + sun * 42) + ',' + Math.round(22 + sun * 22) + ')'
            : 'rgb(' + Math.round(38 + sun * 52) + ',' + Math.round(42 + sun * 52) + ',' + Math.round(52 + sun * 56) + ')';
      ctx.beginPath();
      ctx.moveTo(-r * 0.15, -r * 0.15);
      ctx.lineTo(Math.cos(a1) * r1, Math.sin(a1) * r1);
      ctx.lineTo(Math.cos(a2) * r2, Math.sin(a2) * r2);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = rk.isExplosive ? '#FF7043' : 'rgba(245, 242, 235, 0.35)';
    ctx.lineWidth = Math.max(1, sc * 1.5);
    ctx.stroke();
    ctx.restore();
    if (rk.maxHp && rk.hp < rk.maxHp && rk.hp > 0 && p.scale > 0.32) {
      const bw = Math.max(16, r * 1.4);
      const bx = p.sx - bw * 0.5;
      const by = p.sy - r - 7;
      ctx.fillStyle = 'rgba(8, 12, 22, 0.72)';
      ctx.fillRect(bx, by, bw, 3);
      ctx.fillStyle = rk.isExplosive ? '#FF5722' : '#94A3B8';
      ctx.fillRect(bx, by, bw * Math.max(0, rk.hp / rk.maxHp), 3);
    }
    if (frameGlActive && glPipeline) {
      glPipeline.pushOccluderCircle(p.sx + frameShakeX, p.sy + frameShakeY, r * 0.92);
      if (rk.isExplosive) {
        glPipeline.pushEmissiveDisc(p.sx + frameShakeX, p.sy + frameShakeY, r * 1.25, r * 1.25, '#FF5722', 1.6, 0);
      }
    }
  }

  function drawPickup3P(pk: PickupEntity, p: ProjectedPoint3P) {
    const sc = p.scale * (1.1 + Math.sin(elapsedTime * 6) * 0.12);
    ctx.save();
    ctx.translate(p.sx, p.sy);
    ctx.scale(sc, sc);
    if (pk.kind === 'repair') {
      ctx.fillStyle = '#064E3B';
      ctx.strokeStyle = '#10B981';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ECFDF5';
      ctx.fillRect(-1.8, -5, 3.6, 10);
      ctx.fillRect(-5, -1.8, 10, 3.6);
    } else {
      ctx.fillStyle = '#451A03';
      ctx.strokeStyle = '#FFB703';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, -10);
      ctx.lineTo(9, 0);
      ctx.lineTo(0, 10);
      ctx.lineTo(-9, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
    if (frameGlActive && glPipeline) {
      const pr = Math.max(14, 24 * sc);
      glPipeline.pushEmissiveDisc(p.sx + frameShakeX, p.sy + frameShakeY, pr, pr, pk.kind === 'repair' ? '#2CE6C1' : '#FFB703', 3.0, 0);
    }
  }

  function drawEnemy3P(e: EnemyEntity, p: ProjectedPoint3P, cam3P: { x: number; playerY: number }) {
    const sc = p.scale * 1.45;
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.beginPath();
    ctx.ellipse(p.sx, p.groundY, e.radius * sc * 0.95, e.radius * sc * 0.35, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = e.color;
    ctx.beginPath();
    ctx.ellipse(p.sx, p.groundY, e.radius * sc * 0.72, e.radius * sc * 0.24, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;

    if (e.type === 'rammer' && e.aiState === 'telegraph') {
      const pEnd = Logic.projectRunner3P(e.x, player.y + 30, 8, cam3P, viewW, viewH);
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.65)';
      ctx.lineWidth = Math.max(2, sc * 3.5);
      ctx.beginPath();
      ctx.moveTo(p.sx, p.groundY);
      ctx.lineTo(pEnd.sx, pEnd.sy);
      ctx.stroke();
      if (frameGlActive && glPipeline) {
        glPipeline.pushEmissiveSegment(p.sx + frameShakeX, p.groundY + frameShakeY, pEnd.sx + frameShakeX, pEnd.sy + frameShakeY, Math.max(6, sc * 8), '#EF4444', 2.4);
      }
    }

    ctx.translate(p.sx, p.sy);
    ctx.scale(sc, sc);
    ctx.fillStyle = e.hitFlash > 0 ? '#FFFFFF' : '#1E212B';
    ctx.strokeStyle = e.hitFlash > 0 ? '#FFFFFF' : e.color;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    if (e.type === 'gunship') {
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        const r = e.radius;
        if (k === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r * 0.8);
        else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r * 0.8);
      }
    } else if (e.type === 'carrier') {
      ctx.moveTo(-e.radius, -e.radius * 0.45);
      ctx.lineTo(-e.radius * 0.68, -e.radius * 0.72);
      ctx.lineTo(e.radius * 0.68, -e.radius * 0.72);
      ctx.lineTo(e.radius, -e.radius * 0.45);
      ctx.lineTo(e.radius, e.radius * 0.45);
      ctx.lineTo(e.radius * 0.68, e.radius * 0.72);
      ctx.lineTo(-e.radius * 0.68, e.radius * 0.72);
      ctx.lineTo(-e.radius, e.radius * 0.45);
    } else {
      ctx.moveTo(0, e.radius * 1.15);
      ctx.lineTo(-e.radius * 1.05, -e.radius * 0.72);
      ctx.lineTo(0, -e.radius * 0.32);
      ctx.lineTo(e.radius * 1.05, -e.radius * 0.72);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (e.hitFlash <= 0) {
      ctx.fillStyle = '#2C3346';
      ctx.beginPath();
      ctx.ellipse(0, -e.radius * 0.08, e.radius * 0.48, e.radius * 0.32, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = e.color;
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(3, e.radius * 0.28), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FFFDF5';
    ctx.beginPath();
    ctx.arc(-e.radius * 0.07, -e.radius * 0.07, Math.max(1.2, e.radius * 0.11), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (e.maxHp > 0 && e.hp < e.maxHp && p.scale > 0.28) {
      const bw = Math.max(18, e.radius * sc * 1.6);
      const bx = p.sx - bw * 0.5;
      const by = p.sy - e.radius * sc - 8;
      ctx.fillStyle = 'rgba(8, 12, 22, 0.75)';
      ctx.fillRect(bx, by, bw, 3.2);
      ctx.fillStyle = e.color;
      ctx.fillRect(bx, by, bw * Math.max(0, e.hp / e.maxHp), 3.2);
    }
    if (frameGlActive && glPipeline) {
      const er = Math.max(10, e.radius * sc);
      glPipeline.pushOccluderCircle(p.sx + frameShakeX, p.sy + frameShakeY, er * 0.72);
      glPipeline.pushEmissiveDisc(
        p.sx + frameShakeX,
        p.sy + frameShakeY,
        er * 1.45,
        er * 1.25,
        e.hitFlash > 0 ? '#FFFDF5' : e.color,
        e.hitFlash > 0 ? 4.2 : 2.75,
        0
      );
    }
  }

  function drawPlayer3P(
    p: ProjectedPoint3P,
    cam3P: { x: number; playerY: number },
    titleOffsetY: number,
    elevZArg: number,
    baseElevZArg: number
  ) {
    const yShift = titleOffsetY || 0;
    const eqShip = getEquippedShip();
    const isPlay = gameState !== 'title';
    const isDashing = isPlay && player.dashTimer > 0;
    const isBoosting = isPlay && boostTimer > 0;
    const isOd = isPlay && overdriveTimer > 0;
    const polish = SHIP_SPRITE_CONFIG.polish;
    const elevZ = typeof elevZArg === 'number' ? elevZArg : yShift > 0 ? 32 : 26;
    const baseElevZ = typeof baseElevZArg === 'number' ? baseElevZArg : yShift > 0 ? 32 : 26;
    const invulnActive = player.invulnTimer > 0 && gameState === 'playing';
    const invulnPulseAlpha = invulnActive
      ? isDashing
        ? 0.92
        : 0.6 + 0.28 * (0.5 + 0.5 * Math.sin(elapsedTime * 28))
      : 1.0;

    ctx.save();
    if (polish.dynamicContactShadow) {
      const sh = computeContactShadowMetrics(elevZ, baseElevZ, isDashing, player.bankRoll, shipShadowScratch);
      ctx.translate(p.sx + sh.offsetX, p.groundY);
      ctx.scale(1, sh.ry / Math.max(1, sh.rx));
      const shGrad = ctx.createRadialGradient(0, 0, sh.rx * 0.15, 0, 0, sh.rx);
      shGrad.addColorStop(0, 'rgba(6, 9, 18, ' + sh.alpha.toFixed(3) + ')');
      shGrad.addColorStop(0.58, 'rgba(6, 9, 18, ' + (sh.alpha * 0.58).toFixed(3) + ')');
      shGrad.addColorStop(1, 'rgba(6, 9, 18, 0)');
      ctx.fillStyle = shGrad;
      ctx.beginPath();
      ctx.arc(0, 0, sh.rx, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.50)';
      ctx.beginPath();
      ctx.ellipse(p.sx, p.groundY, 44, 12, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    ctx.save();
    const reflRgb = hexToRgb(isOd ? '#FFB703' : eqShip.engineColor || '#FFB703');
    const reflGrad = ctx.createRadialGradient(p.sx, p.groundY + 5, 2, p.sx, p.groundY + 5, isDashing || isOd ? 40 : 28);
    reflGrad.addColorStop(0, 'rgba(' + reflRgb.r + ',' + reflRgb.g + ',' + reflRgb.b + ', 0.24)');
    reflGrad.addColorStop(1, 'rgba(' + reflRgb.r + ',' + reflRgb.g + ',' + reflRgb.b + ', 0)');
    ctx.fillStyle = reflGrad;
    ctx.beginPath();
    ctx.ellipse(p.sx, p.groundY + 5, isDashing || isOd ? 40 : 28, 10, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const wakeRgb = hexToRgb(isOd ? '#FFB703' : eqShip.engineColor || '#FFB703');
    const spriteReadyHint = shipSpriteLastMode === 'sprite';
    const podHalfSpan = spriteReadyHint ? SHIP_SPRITE_CONFIG.contrailWorldHalfSpan : 31;
    const spriteScaleContrail = gameState === 'title' ? SHIP_SPRITE_CONFIG.menuScale : 1.0;
    const spriteRollContrail = player.bankRoll * 0.9;
    const spritePitchContrail = SHIP_SPRITE_CONFIG.pitchShiftPx * (player.pitchOffset * 8);
    const spriteBankScaleX = spriteReadyHint
      ? 1 - Math.min(0.22, Math.abs(spriteRollContrail) * (SHIP_SPRITE_CONFIG.bankForeshortenStrength || 0.13))
      : 1;
    const spriteBankSkewX = spriteReadyHint ? -spriteRollContrail * SHIP_SPRITE_CONFIG.bankSkewStrength : 0;
    const spriteEntryHint = spriteReadyHint && shipSpriteLastSrc ? shipSpriteCache[shipSpriteLastSrc] : null;
    const hasPodAnchor = Boolean(
      spriteReadyHint && spriteEntryHint && spriteEntryHint.status === 'ready' && SHIP_SPRITE_CONFIG.wingtips
    );
    if (hasPodAnchor && spriteEntryHint) {
      computeShipSpriteDrawMetrics(
        p.sx,
        p.sy + spritePitchContrail,
        spriteEntryHint.img.naturalWidth,
        spriteEntryHint.img.naturalHeight,
        spriteScaleContrail,
        SHIP_SPRITE_CONFIG,
        shipDrawMetricsScratch
      );
    }

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const rollTipLift = polish.enhancedContrails ? player.bankRoll * 7.5 : 0;
    const tipOffsets = [-podHalfSpan, podHalfSpan];
    const contrailColor0 = isDashing
      ? 'rgba(165, 243, 252, 0.62)'
      : isOd
        ? 'rgba(255, 214, 128, 0.56)'
        : 'rgba(218, 242, 255, 0.34)';
    const contrailColor1 = isDashing
      ? 'rgba(165, 243, 252, 0)'
      : isOd
        ? 'rgba(255, 214, 128, 0)'
        : 'rgba(218, 242, 255, 0)';
    const contrailWidth = isDashing ? 2.8 : isOd ? 2.5 : 1.6;
    const contrailLen = isDashing || isOd ? 11 : 9;
    for (let s = 0; s < 2; s++) {
      let started = false;
      let startY = p.sy + 12;
      const tipZ = (yShift > 0 ? 30 : 24) + (s === 0 ? rollTipLift : -rollTipLift);
      ctx.beginPath();
      if (hasPodAnchor) {
        const podPt = transformShipLocalPoint(
          SHIP_SPRITE_CONFIG.wingtips[s],
          shipDrawMetricsScratch.pivotX,
          shipDrawMetricsScratch.pivotY,
          shipDrawMetricsScratch.drawW,
          shipDrawMetricsScratch.drawH,
          spriteRollContrail,
          spriteBankScaleX,
          SHIP_SPRITE_CONFIG,
          shipLocalPtScratch,
          spriteBankSkewX
        );
        ctx.moveTo(podPt.x, podPt.y);
        startY = podPt.y;
        started = true;
      }
      for (let i = hasPodAnchor ? 1 : 0; i < Math.min(TRAIL_LEN, contrailLen); i++) {
        if (!playerTrail[i].valid) break;
        const tp = Logic.projectRunner3P(
          playerTrail[i].x + tipOffsets[s],
          playerTrail[i].y - yShift + 10,
          tipZ,
          cam3P,
          viewW,
          viewH
        );
        if (!tp.visible || tp.dz < -44) break;
        if (!started) {
          ctx.moveTo(tp.sx, tp.sy);
          started = true;
        } else {
          ctx.lineTo(tp.sx, tp.sy);
        }
      }
      if (started) {
        const cG = ctx.createLinearGradient(p.sx, startY, p.sx, Math.min(viewH * 0.9, startY + (isDashing ? 74 : 58)));
        cG.addColorStop(0, contrailColor0);
        cG.addColorStop(1, contrailColor1);
        ctx.strokeStyle = cG;
        ctx.lineWidth = contrailWidth;
        ctx.stroke();
      }
    }

    const wakeCount = spriteReadyHint ? 2 : 1;
    for (let wi = 0; wi < wakeCount; wi++) {
      const wakeDx = spriteReadyHint ? (wi === 0 ? -11 : 11) : 0;
      let wStart = false;
      ctx.beginPath();
      for (let i = 0; i < Math.min(TRAIL_LEN, 8); i++) {
        if (!playerTrail[i].valid) break;
        const wp = Logic.projectRunner3P(
          playerTrail[i].x + wakeDx,
          playerTrail[i].y - yShift + (spriteReadyHint ? 26 : 10),
          yShift > 0 ? 28 : 22,
          cam3P,
          viewW,
          viewH
        );
        if (!wp.visible || wp.dz < -46) break;
        if (!wStart) {
          ctx.moveTo(wp.sx, wp.sy);
          wStart = true;
        } else {
          ctx.lineTo(wp.sx, wp.sy);
        }
      }
      if (wStart) {
        const wTopY = p.sy + (spriteReadyHint ? 36 : 4);
        const wG = ctx.createLinearGradient(p.sx, wTopY, p.sx, Math.min(viewH * 0.94, wTopY + 40));
        wG.addColorStop(0, 'rgba(' + wakeRgb.r + ',' + wakeRgb.g + ',' + wakeRgb.b + ', ' + (spriteReadyHint ? '0.26' : '0.28') + ')');
        wG.addColorStop(1, 'rgba(' + wakeRgb.r + ',' + wakeRgb.g + ',' + wakeRgb.b + ', 0)');
        ctx.strokeStyle = wG;
        ctx.lineWidth = spriteReadyHint ? (isDashing ? 4.4 : 3.0) : isDashing ? 6.2 : 4.2;
        ctx.stroke();
      }
    }
    ctx.restore();

    if (isPlay) {
      for (let gi = 0; gi < dashGhosts.length; gi++) {
        const gh = dashGhosts[gi];
        const gp = Logic.projectRunner3P(gh.x, gh.y, 26, cam3P, viewW, viewH);
        if (!gp.visible || gp.dz < -40) continue;
        const gAlpha = Math.max(0, gh.life / gh.maxLife) * 0.36;
        const drewSpriteGhost = drawShipSpriteIfReady(
          ctx,
          gp.sx,
          gp.sy,
          gp.scale * 0.94,
          gh.roll * 0.9,
          0,
          eqShip,
          elapsedTime,
          { ghostAlpha: gAlpha }
        );
        if (!drewSpriteGhost) {
          render3DShip(ctx, gp.sx, gp.sy, 34 * gp.scale, Math.PI, 0.56, gh.roll * 1.35, eqShip, elapsedTime, {
            ghostAlpha: gAlpha,
            ghostColor: '#FFB703',
          });
        }
      }

      for (let d = 0; d < stats.droneCount; d++) {
        const side = d === 0 ? -46 : 46;
        const dp = Logic.projectRunner3P(player.x + side, player.y - 6, 26 + Math.sin(elapsedTime * 6 + d) * 3, cam3P, viewW, viewH);
        ctx.save();
        ctx.fillStyle = '#1E293B';
        ctx.strokeStyle = '#34D399';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(dp.sx, dp.sy - 8);
        ctx.lineTo(dp.sx + 7, dp.sy + 5);
        ctx.lineTo(dp.sx - 7, dp.sy + 5);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
        if (frameGlActive && glPipeline) {
          glPipeline.pushEmissiveDisc(dp.sx + frameShakeX, dp.sy + frameShakeY, 15, 15, '#2CE6C1', 2.4, 0);
        }
      }
    }

    // Overdrive Ring or Aegis Reflector Dome
    if (isOd && (polish.overdriveRing || activeOverdriveId === 'aegis_reflect')) {
      const odPhase = elapsedTime * 3.4;
      const isReflect = activeOverdriveId === 'aegis_reflect';
      ctx.save();
      ctx.translate(p.sx, p.sy + 2);
      ctx.scale(1, isReflect ? 0.68 : 0.48);
      ctx.lineCap = 'round';
      ctx.strokeStyle = isReflect ? 'rgba(44, 230, 193, 0.36)' : 'rgba(255, 198, 72, 0.24)';
      ctx.lineWidth = isReflect ? 2.2 : 1.3;
      ctx.beginPath();
      ctx.arc(0, 0, isReflect ? 52 : 44, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = isReflect ? '#2CE6C1' : 'rgba(255, 196, 68, 0.76)';
      ctx.lineWidth = 2.6;
      const rRing = isReflect ? 52 : 44;
      ctx.beginPath();
      ctx.arc(0, 0, rRing, odPhase, odPhase + 1.45);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, rRing, odPhase + Math.PI, odPhase + Math.PI + 1.45);
      ctx.stroke();
      ctx.restore();
    }

    if (player.shield > 0 && isPlay) {
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(p.sx, p.sy, 46, 28, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      if (frameGlActive && glPipeline) {
        glPipeline.pushEmissiveDisc(p.sx + frameShakeX, p.sy + frameShakeY, 54, 34, '#38BDF8', 2.5, 2);
      }
    }

    const steerYaw = Math.max(-0.3, Math.min(0.3, player.vx / 540));
    const shipPitch = 0.56 + (isPlay ? player.pitchOffset : 0);
    const shipRoll = player.bankRoll * 1.35;
    const spritePitchShift = isPlay ? SHIP_SPRITE_CONFIG.pitchShiftPx * (player.pitchOffset * 8) : 0;
    const spriteScaleNow = gameState === 'title' ? SHIP_SPRITE_CONFIG.menuScale : 1.0;

    ctx.save();
    if (invulnPulseAlpha < 0.999) ctx.globalAlpha = invulnPulseAlpha;
    const drewSprite = drawShipSpriteIfReady(
      ctx,
      p.sx,
      p.sy,
      spriteScaleNow,
      player.bankRoll * 0.9,
      spritePitchShift,
      eqShip,
      elapsedTime,
      {
        hitFlash: isPlay && player.hitFlash > 0,
        dashing: isDashing,
        boosting: isBoosting,
        overdrive: isOd,
      }
    );
    if (!drewSprite) {
      render3DShip(ctx, p.sx, p.sy, 37.5, Math.PI - steerYaw, shipPitch, shipRoll, eqShip, elapsedTime, {
        hitFlash: isPlay && player.hitFlash > 0,
        dashing: isDashing,
        overdrive: isOd,
      });
    }
    ctx.restore();

    if (isPlay && player.recoil > 0.72 && drewSprite && SHIP_SPRITE_CONFIG.weaponMuzzles.length > 0) {
      const mfAlpha = (player.recoil - 0.72) / 0.28;
      const mCol = isOd ? '#FFE599' : '#FFAD70';
      const mPos = transformShipLocalPoint(
        SHIP_SPRITE_CONFIG.weaponMuzzles[0],
        shipDrawMetricsScratch.pivotX,
        shipDrawMetricsScratch.pivotY,
        shipDrawMetricsScratch.drawW,
        shipDrawMetricsScratch.drawH,
        player.bankRoll * 0.9,
        spriteBankScaleX,
        SHIP_SPRITE_CONFIG,
        shipLocalPtScratch,
        spriteBankSkewX
      );
      ctx.save();
      ctx.globalAlpha = mfAlpha * 0.85;
      ctx.fillStyle = mCol;
      ctx.beginPath();
      ctx.ellipse(mPos.x, mPos.y - 2, 4.5, 7.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (polish.enhancedDamageFeedback && gameState === 'playing') {
      if (player.hitFlash > 0) {
        const hf = Math.min(1, player.hitFlash / 0.16);
        const impactR = 36 + (1 - hf) * 20;
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 96, 72, ' + (hf * 0.78).toFixed(3) + ')';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.ellipse(p.sx, p.sy, impactR, impactR * 0.56, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      } else if (invulnActive && !isDashing && player.shield <= 0) {
        ctx.save();
        ctx.setLineDash([6, 6]);
        ctx.lineDashOffset = -elapsedTime * 36;
        ctx.strokeStyle = 'rgba(103, 232, 249, 0.50)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.ellipse(p.sx, p.sy, 46, 30, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    if (frameGlActive && glPipeline) {
      const engHex = isDashing ? '#F7C77A' : isOd ? '#F2A93B' : '#E8963A';
      const rawEng = isOd ? 2.25 : isDashing ? 2.05 : boostTimer > 0 ? 1.65 : 1.35;
      const engIntensity = Math.min(2.25, rawEng);
      const pulseR = 1 + Math.sin(elapsedTime * 11) * 0.03;

      if (drewSprite && shipNozzlesCount > 0) {
        const isTwin = shipNozzlesCount >= 2;
        const perNozzleIntensity = isTwin ? Math.min(1.75, engIntensity * 0.78) : engIntensity;
        const nozzleRx = (isTwin ? (isDashing || isOd ? 14 : 11.5) : isDashing || isOd ? 23 : 19) * pulseR;
        const nozzleRy = (isTwin ? (isDashing || isOd ? 11.5 : 9.5) : isDashing || isOd ? 17 : 14) * pulseR;
        const wakeIntensity = Math.min(isTwin ? 0.68 : 0.95, perNozzleIntensity * 0.38);
        const wakeWidth = isTwin ? (isDashing ? 5.6 : 4.0) : isDashing ? 9.5 : 6.5;
        const wakeLen = isDashing ? 30 : 20;
        for (let ni = 0; ni < shipNozzlesCount; ni++) {
          const nz = shipNozzlesScratch[ni];
          glPipeline.pushEmissiveDisc(nz.x + frameShakeX, nz.y + 2 + frameShakeY, nozzleRx, nozzleRy, engHex, perNozzleIntensity, 3);
          glPipeline.pushEmissiveSegment(
            nz.x + frameShakeX,
            nz.y + 5 + frameShakeY,
            nz.x - player.vx * 0.018 + frameShakeX,
            nz.y + 5 + wakeLen + frameShakeY,
            wakeWidth,
            engHex,
            wakeIntensity
          );
        }
        if (isOd && shipCoreScratch.valid) {
          const corePulse = 0.55 + Math.sin(elapsedTime * 10) * 0.1;
          glPipeline.pushEmissiveDisc(shipCoreScratch.x + frameShakeX, shipCoreScratch.y + frameShakeY, 13, 13, '#67E8F9', corePulse, 3);
        }
      } else {
        const nozzleRx = (isDashing || isOd ? 23 : 19) * pulseR;
        const nozzleRy = (isDashing || isOd ? 17 : 14) * pulseR;
        glPipeline.pushEmissiveDisc(p.sx + frameShakeX, p.sy + 14 + frameShakeY, nozzleRx, nozzleRy, engHex, engIntensity, 3);
        const wakeIntensity = Math.min(0.95, engIntensity * 0.42);
        glPipeline.pushEmissiveSegment(
          p.sx + frameShakeX,
          p.sy + 17 + frameShakeY,
          p.sx - player.vx * 0.02 + frameShakeX,
          p.sy + (isDashing ? 48 : 36) + frameShakeY,
          isDashing ? 9.5 : 6.5,
          engHex,
          wakeIntensity
        );
      }
      if (isOd) {
        glPipeline.pushEmissiveDisc(p.sx + frameShakeX, p.sy + frameShakeY, 50, 36, activeOverdriveId === 'aegis_reflect' ? '#2CE6C1' : '#F2A93B', 1.55, 2);
      }
    }
  }

  // =====================================================================
  // HUD & UI SYNCHRONIZATION
  // =====================================================================
  let lastHudFrame = 0;
  function updateHudDOM(force?: boolean) {
    const now = performance.now();
    if (!force && now - lastHudFrame < 50 && gameState === 'playing') return;
    lastHudFrame = now;

    hudScore.textContent = Math.round(score).toLocaleString();
    if (combo.count >= 2) {
      hudCombo.textContent = 'x' + combo.multiplier + ' · ' + combo.count;
      hudCombo.classList.add('active');
    } else {
      hudCombo.classList.remove('active');
    }

    const hpRatio = Math.max(0, Math.min(1, player.hp / Math.max(1, stats.maxHp)));
    const ghostRatio = Math.max(0, Math.min(1, player.ghostHp / Math.max(1, stats.maxHp)));
    const shRatio = Math.max(0, Math.min(1, player.shield / player.maxShield));
    hudHullFill.style.transform = 'scaleX(' + hpRatio.toFixed(3) + ')';
    hudHullGhost.style.transform = 'scaleX(' + ghostRatio.toFixed(3) + ')';
    hudShieldFill.style.transform = 'scaleX(' + shRatio.toFixed(3) + ')';
    hudHullFill.classList.toggle('low', hpRatio <= 0.3);
    lowHpVignette.classList.toggle('active', hpRatio <= 0.3 && gameState === 'playing');
    hudHpText.textContent = Math.round(player.hp) + '/' + stats.maxHp + (player.shield > 0 ? ' +' + Math.round(player.shield) : '');
    hudKillsText.textContent = kills + ' ' + tr('kills');
    hudHullTrack.setAttribute('aria-valuenow', String(Math.round(hpRatio * 100)));

    // Render compact weapon synergy badges when active
    const synHash =
      stats.pierceLevel + '|' + stats.homingLevel + '|' + stats.chainArcLevel + '|' + stats.dashEmpLevel + '|' + (overclockTaken ? 1 : 0);
    if (synHash !== lastSynergyHash) {
      lastSynergyHash = synHash;
      const pills: string[] = [];
      const isEn = saveState.language === 'en';
      if (stats.pierceLevel > 0) pills.push('<span class="synergy-pill">' + (isEn ? 'PIERCE ' : 'LÁSER ') + stats.pierceLevel + '</span>');
      if (stats.homingLevel > 0) pills.push('<span class="synergy-pill">' + (isEn ? 'SEEK ' : 'MISIL ') + stats.homingLevel + '</span>');
      if (stats.chainArcLevel > 0) pills.push('<span class="synergy-pill">' + (isEn ? 'ARC ' : 'ARCO ') + stats.chainArcLevel + '</span>');
      if (stats.dashEmpLevel > 0) pills.push('<span class="synergy-pill">EMP ' + stats.dashEmpLevel + '</span>');
      if (overclockTaken) pills.push('<span class="synergy-pill risk">OC+60%</span>');
      hudSynergyBar.innerHTML = pills.join('');
    }

    const prog = Logic.computeRunProgress(runDistance - stageStartDistance, targetDistance - stageStartDistance);
    hudRouteLabel.textContent = (selectedMode === 'endless' ? '∞ · S' + endlessSector : 'S' + selectedSector) + ' · ' + prog.pct + '%';
    hudRouteFill.style.width = prog.pct + '%';
    hudRouteEnd.textContent = boss ? tr('activeTag') : tr('bossTag');
    hudRouteStrip.setAttribute('aria-valuenow', String(prog.pct));

    if (boss && !boss.dead) {
      bossHud.classList.remove('hidden');
      bossHpFill.style.transform = 'scaleX(' + Math.max(0, boss.hp / boss.maxHp).toFixed(3) + ')';
      bossPhaseText.textContent = tr('phaseLabel') + ' ' + boss.phase;
    } else {
      bossHud.classList.add('hidden');
    }

    const odPct = Math.round(overdriveCharge);
    const odActive = overdriveTimer > 0;
    const odReady = odPct >= 100 && !odActive;
    hudOdPct.textContent = odActive ? overdriveTimer.toFixed(1) + 's' : odReady ? tr('ready') : odPct + '%';
    hudOdFill.style.transform = 'scaleX(' + (odActive ? overdriveTimer / 5.5 : odPct / 100).toFixed(3) + ')';
    btnOverdrive.disabled = !odReady && !odActive;
    btnOverdrive.classList.toggle('ready', odReady);
    btnOverdrive.classList.toggle('od-active', odActive);

    const dashReady = player.dashCooldown <= 0;
    hudDashStatus.textContent = dashReady ? tr('ready') : player.dashCooldown.toFixed(1) + 's';
    const dashPct = dashReady ? 1 : Math.max(0, 1 - player.dashCooldown / stats.dashCooldown);
    hudDashFill.style.transform = 'scaleX(' + dashPct.toFixed(3) + ')';
    btnDash.disabled = !dashReady;
    btnDash.classList.toggle('dash-ready', dashReady);
  }

  function syncMuteIcons() {
    const btns = [btnTitleMute, btnHudMute];
    const isEn = saveState.language === 'en';
    for (let i = 0; i < btns.length; i++) {
      const waves = btns[i].querySelector('.audio-wave') as HTMLElement | null;
      if (waves) waves.style.opacity = saveState.muted ? '0.16' : '1';
      btns[i].style.opacity = saveState.muted ? '0.6' : '1';
      btns[i].setAttribute('aria-pressed', saveState.muted ? 'true' : 'false');
      btns[i].setAttribute(
        'aria-label',
        isEn ? (saveState.muted ? 'Unmute audio' : 'Mute audio') : saveState.muted ? 'Activar sonido' : 'Silenciar sonido'
      );
    }
  }

  function toggleMute() {
    saveState.muted = !saveState.muted;
    audio.setMuted(saveState.muted);
    syncMuteIcons();
    persistAllSave();
  }

  function applyLocalization() {
    const isEn = saveState.language === 'en';
    document.documentElement.lang = saveState.language;
    btnLang.textContent = saveState.language.toUpperCase();
    btnLang.setAttribute('aria-label', isEn ? 'Switch language' : 'Cambiar idioma');
    titleBestLabel.textContent = tr('bestLabel');
    lblStart.textContent = tr('start');
    lblHangar.textContent = tr('hangar');
    hintKeyMove.textContent = isEn ? 'DRAG · A/D' : 'ARRASTRA · A/D';
    hintTxtMove.textContent = isEn ? 'Steer' : 'Mover';
    hintTxtDash.textContent = 'Dash';
    hintTxtOd.textContent = 'Overdrive';
    hintTxtPad.textContent = tr('padConnected');
    titleHint.setAttribute('aria-label', isEn ? 'Controls' : 'Controles');
    sectorSelector.setAttribute('aria-label', isEn ? 'Sector selector' : 'Selector de sector');
    hudHullTrack.setAttribute('aria-label', isEn ? 'Hull integrity' : 'Integridad del casco');
    hudRouteStrip.setAttribute('aria-label', isEn ? 'Progress to Boss' : 'Progreso hacia el Jefe');
    bossHud.setAttribute('aria-label', isEn ? 'Boss health bar' : 'Barra de vida del jefe');
    btnHudPause.setAttribute('aria-label', isEn ? 'Pause game' : 'Pausar partida');
    btnOverdrive.setAttribute('aria-label', isEn ? 'Activate Overdrive (Key E)' : 'Activar Overdrive (Tecla E)');
    btnDash.setAttribute('aria-label', isEn ? 'Evasive Dash (Shift key)' : 'Dash evasivo (Tecla Shift)');
    lblOverdrive.textContent = 'OVERDRIVE';
    lblDash.textContent = 'DASH';
    hangarCanvas.setAttribute('aria-label', isEn ? '3D ship preview' : 'Vista previa 3D de la nave');
    btnShipPrev.setAttribute('aria-label', isEn ? 'Previous ship' : 'Nave anterior');
    btnShipNext.setAttribute('aria-label', isEn ? 'Next ship' : 'Nave siguiente');
    if (gfxPanel) gfxPanel.setAttribute('aria-label', isEn ? 'Graphics settings' : 'Ajustes gráficos');
    gfxQualitySeg.setAttribute('aria-label', isEn ? 'Graphics quality tier' : 'Nivel de calidad gráfica');
    audioMixerPanel.setAttribute('aria-label', isEn ? 'Audio mixer' : 'Mezclador de audio');
    lblVolMusic.textContent = tr('volMusic');
    lblVolSfx.textContent = tr('volSfx');
    pauseTitle.textContent = tr('pause');
    btnResume.textContent = tr('resume');
    btnPauseRestart.textContent = tr('restart');
    btnPauseTitle.textContent = tr('mainMenu');
    btnSummaryMenu.textContent = tr('menu');
    btnHangarClose.textContent = tr('back');
    (document.getElementById('lbl-sum-score') as HTMLElement).textContent = tr('score');
    (document.getElementById('lbl-sum-dist') as HTMLElement).textContent = tr('dist');
    (document.getElementById('lbl-sum-kills') as HTMLElement).textContent = tr('kills');
    (document.getElementById('lbl-sum-credits') as HTMLElement).textContent = tr('credits');
    if (loadingScreen) loadingScreen.setAttribute('aria-label', isEn ? 'Loading screen' : 'Pantalla de carga');
    if (loadingProgressTrack) loadingProgressTrack.setAttribute('aria-label', isEn ? 'Loading progress' : 'Progreso de carga');
    if (lblLoadingSkip) lblLoadingSkip.textContent = tr('skipIntro');
    if (loadingStatusLabel) {
      loadingStatusLabel.textContent = loadingAssetsWarm ? tr('loadingReady') : tr('loadingSystems');
    }
    syncLoadingSoundUI();
    lastSynergyHash = '';
    syncGraphicsUI();
    syncAudioMixerUI();
    refreshTitleUI();
    if (gameState !== 'title') updateHudDOM(true);
    if (hangarOpen) renderHangarUI();
  }

  function refreshTitleUI() {
    titleCreditsVal.textContent = saveState.credits.toLocaleString();
    titleBestVal.textContent = saveState.bestScore.toLocaleString();
    const btns = sectorSelector.querySelectorAll('.sector-btn');
    for (let i = 0; i < btns.length; i++) {
      const btn = btns[i] as HTMLButtonElement;
      const secNum = Number(btn.getAttribute('data-sector'));
      const isEndless = secNum === 0;
      const active = isEndless ? selectedMode === 'endless' : selectedMode === 'campaign' && selectedSector === secNum;
      btn.classList.toggle('active', active);
      btn.disabled = !isEndless && secNum > saveState.unlockedSector;
    }
    if (selectedMode === 'endless') {
      sectorNameLabel.textContent = tr('endlessName');
      sectorBossLabel.textContent = tr('endlessBoss');
    } else {
      const sec = Logic.getSectorConfig(selectedSector);
      const bestR = saveState.bestRanks['s' + selectedSector];
      sectorNameLabel.textContent = saveState.language === 'en' ? sec.nameEn : sec.nameEs;
      sectorBossLabel.textContent = tr('bossPrefix') + sec.bossName + (bestR ? ' · ' + bestR : '');
    }
    syncMuteIcons();
  }

  // =====================================================================
  // HANGAR MODAL (SHIPS, UNIQUE OVERDRIVES & 7 UPGRADES)
  // =====================================================================
  function openHangar() {
    lastModalFocusTrigger = document.activeElement;
    hangarOpen = true;
    hangarShipIdx = Math.max(0, Logic.SHIP_CATALOG.findIndex((s) => s.id === saveState.selectedShip));
    hangarModal.classList.remove('hidden');
    syncHangarCanvasSize();
    renderHangarUI();
    renderHangarPreview();
    syncModalInertAndFocus(btnShipAction.disabled ? btnShipNext : btnShipAction);
  }

  function closeHangar() {
    hangarOpen = false;
    hangarModal.classList.add('hidden');
    refreshTitleUI();
    const restoreEl = lastModalFocusTrigger instanceof HTMLElement ? lastModalFocusTrigger : btnHangar;
    syncModalInertAndFocus(restoreEl);
  }

  function renderHangarUI() {
    hangarCredits.textContent = saveState.credits.toLocaleString() + ' CR';
    const ship = Logic.SHIP_CATALOG[hangarShipIdx] || Logic.SHIP_CATALOG[0];
    const isEn = saveState.language === 'en';
    const unlocked = saveState.unlockedShips.indexOf(ship.id) >= 0;
    const equipped = saveState.selectedShip === ship.id;
    hangarShipName.textContent = ship.name;
    hangarShipDesc.textContent = isEn ? ship.descEn : ship.descEs;
    hangarOdName.textContent = 'OVERDRIVE: ' + (isEn ? ship.odNameEn : ship.odNameEs).toUpperCase();
    hangarOdDesc.textContent = isEn ? ship.odDescEn : ship.odDescEs;

    if (equipped) {
      btnShipAction.textContent = tr('equipped');
      btnShipAction.disabled = true;
    } else if (unlocked) {
      btnShipAction.textContent = tr('equip');
      btnShipAction.disabled = false;
    } else {
      btnShipAction.textContent = tr('unlock') + ' · ' + ship.cost + ' CR';
      btnShipAction.disabled = saveState.credits < ship.cost;
    }

    hangarUpgradesEl.innerHTML = '';
    for (let i = 0; i < Logic.RUNNER_UPGRADES.length; i++) {
      const u = Logic.RUNNER_UPGRADES[i];
      const rank = saveState.upgrades[u.id] || 0;
      const maxed = rank >= u.maxRank;
      const cost = maxed ? 0 : u.costs[rank];
      const row = document.createElement('div');
      row.className = 'upgrade-row';
      row.innerHTML =
        '<div class="upgrade-info">' +
        '<span class="upgrade-name">' +
        (isEn ? u.nameEn : u.nameEs) +
        '</span>' +
        '<span class="upgrade-rank">LV ' +
        rank +
        '/' +
        u.maxRank +
        ' · ' +
        (isEn ? u.descEn : u.descEs) +
        '</span>' +
        '</div>';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-compact';
      btn.textContent = maxed ? tr('maxed') : cost + ' CR';
      btn.disabled = maxed || saveState.credits < cost;
      btn.addEventListener('click', () => {
        const res = Logic.buyRunnerUpgrade(saveState, u.id);
        if (res.ok) {
          saveState = res.save;
          persistAllSave();
          audio.playSfx('gate');
          renderHangarUI();
        }
      });
      row.appendChild(btn);
      hangarUpgradesEl.appendChild(row);
    }
  }

  function renderHangarPreview() {
    const w = hangarPreviewW;
    const h = hangarPreviewH;
    const hdpr = hangarPreviewDpr;
    hangarCtx.save();
    hangarCtx.scale(hdpr, hdpr);
    const bg = hangarCtx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#1B284A');
    bg.addColorStop(1, '#0C1326');
    hangarCtx.fillStyle = bg;
    hangarCtx.fillRect(0, 0, w, h);

    const pedY = h * 0.82;
    hangarCtx.strokeStyle = 'rgba(44, 230, 193, 0.34)';
    hangarCtx.lineWidth = 1.6;
    hangarCtx.beginPath();
    hangarCtx.ellipse(w * 0.5, pedY, 78, 15, 0, 0, Math.PI * 2);
    hangarCtx.stroke();

    hangarCtx.strokeStyle = 'rgba(255, 183, 3, 0.24)';
    hangarCtx.lineWidth = 1;
    hangarCtx.beginPath();
    hangarCtx.ellipse(w * 0.5, pedY, 54, 10, 0, 0, Math.PI * 2);
    hangarCtx.stroke();

    const bobY = Math.sin(elapsedTime * 2.2) * 3.5;
    const shScale = 1 - bobY * 0.016;
    hangarCtx.save();
    hangarCtx.translate(w * 0.5, pedY);
    hangarCtx.scale(1, 0.22);
    const hSh = hangarCtx.createRadialGradient(0, 0, 8, 0, 0, 48 * shScale);
    hSh.addColorStop(0, 'rgba(4, 8, 18, 0.56)');
    hSh.addColorStop(1, 'rgba(4, 8, 18, 0)');
    hangarCtx.fillStyle = hSh;
    hangarCtx.beginPath();
    hangarCtx.arc(0, 0, 48 * shScale, 0, Math.PI * 2);
    hangarCtx.fill();
    hangarCtx.restore();

    const ship = Logic.SHIP_CATALOG[hangarShipIdx] || Logic.SHIP_CATALOG[0];
    const drewHangarSprite = drawShipSpriteIfReady(
      hangarCtx,
      w * 0.5,
      h * 0.45 + bobY,
      SHIP_SPRITE_CONFIG.hangarScale,
      Math.sin(elapsedTime * 1.4) * 0.08,
      0,
      ship,
      elapsedTime,
      { hangar: true }
    );
    if (!drewHangarSprite) {
      render3DShip(hangarCtx, w * 0.5, h * 0.46 + bobY, Math.min(w, h) * 0.28, elapsedTime * 0.9, 0.32, Math.sin(elapsedTime * 1.4) * 0.12, ship, elapsedTime);
    }
    hangarCtx.restore();
  }

  // =====================================================================
  // WIRE UI EVENTS
  // =====================================================================
  btnStart.addEventListener('click', startRun);
  btnHangar.addEventListener('click', openHangar);
  btnHangarClose.addEventListener('click', closeHangar);
  btnLang.addEventListener('click', () => {
    saveState.language = saveState.language === 'es' ? 'en' : 'es';
    persistAllSave();
    applyLocalization();
  });
  btnTitleMute.addEventListener('click', toggleMute);
  btnHudMute.addEventListener('click', (e) => {
    (e.currentTarget as HTMLButtonElement).blur();
    toggleMute();
  });
  btnHudPause.addEventListener('click', (e) => {
    (e.currentTarget as HTMLButtonElement).blur();
    pauseGame();
  });
  btnDash.addEventListener('click', (e) => {
    (e.currentTarget as HTMLButtonElement).blur();
    triggerDash();
  });
  btnOverdrive.addEventListener('click', (e) => {
    (e.currentTarget as HTMLButtonElement).blur();
    triggerOverdrive();
  });

  window.addEventListener('keydown', (e) => {
    if (loadingActive) {
      if (e.code === 'Escape' && !e.repeat) {
        e.preventDefault();
        dismissLoadingScreen();
      } else if ((e.code === 'Enter' || e.code === 'Space') && !e.repeat) {
        if (document.activeElement !== btnLoadingSound) {
          e.preventDefault();
          dismissLoadingScreen();
        }
      } else if (e.code === 'KeyM' && !e.repeat) {
        e.preventDefault();
        toggleLoadingVideoSound();
      }
      return;
    }
    if (e.code === 'KeyM' && !e.repeat) {
      toggleMute();
    } else if (gameState === 'title' && !hangarOpen && (e.code === 'Enter' || e.code === 'Space') && !e.repeat) {
      const ae = document.activeElement;
      if (!ae || ae === document.body || ae === canvas) {
        e.preventDefault();
        startRun();
      }
    }
  });

  sectorSelector.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('.sector-btn') as HTMLButtonElement | null;
    if (!btn || btn.disabled) return;
    const secNum = Number(btn.getAttribute('data-sector'));
    if (secNum === 0) {
      selectedMode = 'endless';
    } else {
      selectedMode = 'campaign';
      selectedSector = secNum;
    }
    refreshTitleUI();
  });

  btnShipPrev.addEventListener('click', () => {
    hangarShipIdx = (hangarShipIdx - 1 + Logic.SHIP_CATALOG.length) % Logic.SHIP_CATALOG.length;
    renderHangarUI();
  });
  btnShipNext.addEventListener('click', () => {
    hangarShipIdx = (hangarShipIdx + 1) % Logic.SHIP_CATALOG.length;
    renderHangarUI();
  });
  btnShipAction.addEventListener('click', () => {
    const ship = Logic.SHIP_CATALOG[hangarShipIdx];
    const res = Logic.unlockOrEquipShip(saveState, ship.id);
    if (res.ok) {
      saveState = res.save;
      persistAllSave();
      audio.playSfx('gate');
      renderHangarUI();
    }
  });

  gfxQualitySeg.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('.gfx-seg-btn') as HTMLButtonElement | null;
    if (!btn) return;
    const q = btn.getAttribute('data-quality') as QualityPresetId | null;
    if (q) applyGraphicsSettings({ quality: q });
  });
  btnToggleBloom.addEventListener('click', () => {
    applyGraphicsSettings({ bloom: !(saveState.graphics ? saveState.graphics.bloom : true) });
  });
  btnToggleGi.addEventListener('click', () => {
    applyGraphicsSettings({ gi: !(saveState.graphics ? saveState.graphics.gi : true) });
  });

  function handleVolumeInput(kind: keyof AudioVolumes, sliderEl: HTMLInputElement) {
    const val = Math.max(0, Math.min(1, Number(sliderEl.value) / 100));
    audio.setVolumes({ [kind]: val });
    saveState.audio = audio.getVolumes();
    syncAudioMixerUI();
    persistAllSave();
  }
  sliderMusicVol.addEventListener('input', () => handleVolumeInput('musicVolume', sliderMusicVol));
  sliderSfxVol.addEventListener('input', () => handleVolumeInput('sfxVolume', sliderSfxVol));

  btnResume.addEventListener('click', resumeGame);
  btnPauseRestart.addEventListener('click', startRun);
  btnPauseTitle.addEventListener('click', returnToTitle);
  btnSummaryRetry.addEventListener('click', () => {
    if (victoryFlag && selectedMode === 'campaign' && selectedSector < Logic.SECTOR_CATALOG.length) {
      selectedSector += 1;
    }
    startRun();
  });
  btnSummaryMenu.addEventListener('click', returnToTitle);

  window.__NEON_RUN_INSPECT__ = function () {
    const prog = Logic.computeRunProgress(runDistance - stageStartDistance, targetDistance - stageStartDistance);
    const gfx = glPipeline
      ? glPipeline.getTelemetry()
      : {
          backend: 'canvas2d-fallback',
          floatRenderTarget: false,
          floatFormat: 'none',
          effectiveQuality: saveState.graphics ? saveState.graphics.quality : 'auto',
          requestedQuality: saveState.graphics ? saveState.graphics.quality : 'auto',
          dynamicResScale: 1,
          dpr: Number(dpr.toFixed(2)),
          bloomEnabled: Boolean(saveState.graphics && saveState.graphics.bloom),
          bloomLevels: 0,
          bloomBaseSize: [0, 0],
          giEnabled: Boolean(saveState.graphics && saveState.graphics.gi),
          giCascades: 0,
          giAtlasSize: 0,
          toneMapper: 'none',
          emitterCount: 0,
          occluderCount: 0,
          emaFrameMs: 16.6,
          contextLost: false,
        };
    return {
      state: gameState,
      cameraView: 'third_person',
      mode: selectedMode,
      sectorIndex: getActiveSectorIndex(),
      endlessLoop,
      distance: Math.round(runDistance),
      targetDistance,
      progressPct: prog.pct,
      score: Math.round(score),
      kills,
      gatesTaken,
      grazes: runGrazes,
      squadsCleared: runSquadsCleared,
      hp: Math.round(player.hp),
      maxHp: stats.maxHp,
      shield: Math.round(player.shield),
      cannons: stats.cannons,
      overdriveId: activeOverdriveId,
      overdriveCharge: Math.round(overdriveCharge),
      dashCooldown: Number(player.dashCooldown.toFixed(2)),
      bossActive: Boolean(boss && !boss.dead),
      bossName: boss ? boss.name : null,
      bossPattern: boss ? boss.pattern : null,
      bossHp: boss ? Math.round(boss.hp) : 0,
      bossPhase: boss ? boss.phase : 0,
      selectedShip: saveState.selectedShip,
      credits: saveState.credits,
      hangarOpen,
      language: saveState.language,
      gamepadConnected: input.getState().gamepadConnected,
      ytPlayables: ytState,
      graphics: gfx,
      background: {
        mode: bgLastMode,
        configuredSrc: bgLastSrc,
        status: bgLastStatus,
      },
      trackTexture: {
        mode: trackTexLastMode,
        configuredSrc: trackTexLastSrc,
        status: trackTexLastStatus,
      },
      shipSprite: {
        mode: shipSpriteLastMode,
        configuredSrc: shipSpriteLastSrc,
        status: shipSpriteLastStatus,
        activeShipId: saveState.selectedShip,
      },
    };
  };

  let lastTs = performance.now();
  function frame(ts: number) {
    const rawDt = Math.max(0, (ts - lastTs) / 1000);
    lastTs = ts;
    if (gameState === 'paused') {
      input.pollGamepad();
      if (pausedFrameDirty && !hangarOpen) {
        renderWorld();
        pausedFrameDirty = false;
      }
    } else {
      stepSimulation(rawDt);
      if (!hangarOpen) renderWorld();
    }
    if (loadingActive) updateLoadingProgress();

    if (!ytState.firstFrameSent) {
      ytState.firstFrameSent = true;
      const yt = getYT();
      if (yt && yt.game && typeof yt.game.firstFrameReady === 'function') {
        try {
          yt.game.firstFrameReady();
        } catch {}
      }
      if (yt && yt.game && typeof yt.game.gameReady === 'function') {
        try {
          yt.game.gameReady();
        } catch {}
      }
      ytState.gameReadySent = true;
    }

    requestAnimationFrame(frame);
  }

  function syncLoadingSoundUI() {
    if (!btnLoadingSound) return;
    const soundOn = Boolean(loadingVideo && !loadingVideo.muted);
    const isEn = saveState.language === 'en';
    btnLoadingSound.classList.toggle('sound-on', soundOn);
    btnLoadingSound.setAttribute('aria-pressed', soundOn ? 'true' : 'false');
    btnLoadingSound.setAttribute('aria-label', isEn ? 'Intro audio' : 'Audio de intro');
  }

  function toggleLoadingVideoSound() {
    if (!loadingVideo) return;
    loadingVideo.muted = !loadingVideo.muted;
    if (!loadingVideo.muted) {
      loadingVideo.play().catch(() => {});
    }
    syncLoadingSoundUI();
  }

  function updateLoadingProgress() {
    if (!loadingVideo) return;
    const dur = Number.isFinite(loadingVideo.duration) && loadingVideo.duration > 0 ? loadingVideo.duration : 8;
    const pct = Math.max(0, Math.min(1, loadingVideo.currentTime / dur));
    if (loadingProgressFill) {
      loadingProgressFill.style.transform = `scaleX(${pct.toFixed(3)})`;
    }
    const pctInt = Math.round(pct * 100);
    if (loadingProgressTrack && loadingLastPctInt !== pctInt) {
      loadingLastPctInt = pctInt;
      loadingProgressTrack.setAttribute('aria-valuenow', String(pctInt));
    }
    if (!loadingAssetsWarm && ytState.firstFrameSent && loadingVideo.currentTime >= 1.2) {
      loadingAssetsWarm = true;
      if (loadingStatusLabel) loadingStatusLabel.textContent = tr('loadingReady');
    }
  }

  function clearLoadingTimers() {
    if (loadingFailSafeTimer !== null) {
      window.clearTimeout(loadingFailSafeTimer);
      loadingFailSafeTimer = null;
    }
    if (loadingStallTimer !== null) {
      window.clearTimeout(loadingStallTimer);
      loadingStallTimer = null;
    }
    if (loadingExitTimer !== null) {
      window.clearTimeout(loadingExitTimer);
      loadingExitTimer = null;
    }
  }

  function dismissLoadingScreen(immediate = false) {
    if (!loadingActive && (!loadingScreen || loadingScreen.classList.contains('hidden'))) return;
    loadingActive = false;
    clearLoadingTimers();
    if (loadingVideo) {
      try {
        loadingVideo.pause();
      } catch {}
    }
    if (document.activeElement && loadingScreen && loadingScreen.contains(document.activeElement)) {
      try {
        (document.activeElement as HTMLElement).blur();
      } catch {}
    }
    syncModalInertAndFocus(null);
    if (!loadingScreen) return;
    const skipAnim = immediate || Boolean(reducedMotionQuery && reducedMotionQuery.matches);
    if (skipAnim) {
      loadingScreen.classList.add('hidden');
      loadingScreen.classList.remove('is-exiting');
      return;
    }
    loadingScreen.classList.add('is-exiting');
    loadingExitTimer = window.setTimeout(() => {
      loadingExitTimer = null;
      if (loadingScreen) {
        loadingScreen.classList.add('hidden');
        loadingScreen.classList.remove('is-exiting');
      }
    }, 400);
  }

  function initLoadingScreen(skipImmediately: boolean) {
    if (skipImmediately || !loadingScreen || !loadingVideo) {
      dismissLoadingScreen(true);
      return;
    }
    loadingActive = true;
    loadingAssetsWarm = false;
    loadingLastPctInt = -1;
    clearLoadingTimers();

    if (btnLoadingSkip) {
      btnLoadingSkip.addEventListener('click', () => dismissLoadingScreen());
    }
    if (btnLoadingSound) {
      btnLoadingSound.addEventListener('click', toggleLoadingVideoSound);
    }

    loadingVideo.muted = true;
    try {
      loadingVideo.currentTime = 0;
    } catch {}
    syncLoadingSoundUI();
    updateLoadingProgress();
    syncModalInertAndFocus(btnLoadingSkip);

    loadingVideo.addEventListener('ended', () => dismissLoadingScreen());
    loadingVideo.addEventListener('error', () => dismissLoadingScreen());
    loadingVideo.addEventListener('timeupdate', updateLoadingProgress);
    loadingVideo.addEventListener('playing', () => {
      if (loadingStallTimer !== null) {
        window.clearTimeout(loadingStallTimer);
        loadingStallTimer = null;
      }
    });

    const playPromise = loadingVideo.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        loadingVideo.muted = true;
        syncLoadingSoundUI();
        const retry = loadingVideo.play();
        if (retry && typeof retry.catch === 'function') {
          retry.catch(() => dismissLoadingScreen());
        }
      });
    }

    loadingStallTimer = window.setTimeout(() => {
      loadingStallTimer = null;
      if (!loadingActive || !loadingVideo) return;
      if (loadingVideo.readyState < 2 || (loadingVideo.paused && loadingVideo.currentTime === 0)) {
        dismissLoadingScreen();
      }
    }, 4500);

    loadingFailSafeTimer = window.setTimeout(() => {
      loadingFailSafeTimer = null;
      if (loadingActive) dismissLoadingScreen();
    }, 11500);
  }

  function preloadHexHiveTexture() {
    try {
      const texImg = new Image();
      texImg.decoding = 'async';
      const onReady = () => {
        if (texImg.naturalWidth > 0 && texImg.naturalHeight > 0) {
          const resolvedHexUrl = new URL('./textures/hex-hive-texture.webp', document.baseURI).href;
          document.documentElement.style.setProperty('--hex-tex-bg', `url("${resolvedHexUrl}")`);
          document.documentElement.classList.add('hex-tex-ready');
        }
      };
      texImg.onload = () => {
        if (typeof texImg.decode === 'function') {
          texImg.decode().then(onReady, onReady);
        } else {
          onReady();
        }
      };
      texImg.onerror = () => {};
      texImg.src = './textures/hex-hive-texture.webp';
    } catch {}
  }

  initYTBridge();
  applyLocalization();

  const params = new URLSearchParams(window.location.search);
  const skipIntro = params.get('autostart') === '1' || params.get('skipintro') === '1';
  if (params.get('autostart') === '1') {
    dismissLoadingScreen(true);
    startRun();
  } else {
    setGameState('title');
    initLoadingScreen(skipIntro);
  }
  requestAnimationFrame(frame);
  setTimeout(preloadHexHiveTexture, 0);
})();
