export type QualityPresetId = 'auto' | 'high' | 'medium' | 'low';
export type ConcreteQualityTier = 'high' | 'medium' | 'low';
export type GraphicsBackendMode = 'webgl2-hdr16f' | 'webgl2-ldr8' | 'canvas2d-fallback';

export interface GraphicsSettings {
  quality: QualityPresetId;
  bloom: boolean;
  gi: boolean;
}

export interface QualityTierSpec {
  id: ConcreteQualityTier;
  maxDpr: number;
  bloomScale: number; // 0.5 or 0.25
  bloomLevels: number; // 4..6 Dual Kawase mip levels
  bloomIntensity: number;
  giCascades: number; // 2..4 Radiance Cascades
  giAtlasSize: number; // 128, 192, or 256 (power-of-two/multiple-of-16)
  sdfScale: number; // 0.25 or 0.5
  giStrength: number;
  rayStepsPerCascade: number;
}

export interface CascadeSpec {
  index: number;
  probeSpacing: number; // 2^(c+1)
  angularSide: number; // 2^(c+1)
  rayCount: number; // 4^(c+1)
  probesX: number;
  probesY: number;
  tStart: number; // normalized screen units
  tEnd: number; // normalized screen units
}

export interface BloomPyramidSizes {
  downSizes: Array<[number, number]>;
  upSizes: Array<[number, number]>;
}

export interface AdaptiveQualityState {
  tier: ConcreteQualityTier;
  resScale: number;
  emaFrameMs: number;
  slowFrames: number;
  fastFrames: number;
}

export const DEFAULT_GRAPHICS_SETTINGS: GraphicsSettings = {
  quality: 'auto',
  bloom: true,
  gi: true,
};

export const QUALITY_TIERS: Record<ConcreteQualityTier, QualityTierSpec> = {
  high: {
    id: 'high',
    maxDpr: 2.0,
    bloomScale: 0.5,
    bloomLevels: 6,
    bloomIntensity: 0.62,
    giCascades: 4,
    giAtlasSize: 256,
    sdfScale: 0.5,
    giStrength: 0.88,
    rayStepsPerCascade: 10,
  },
  medium: {
    id: 'medium',
    maxDpr: 1.5,
    bloomScale: 0.5,
    bloomLevels: 5,
    bloomIntensity: 0.58,
    giCascades: 3,
    giAtlasSize: 192,
    sdfScale: 0.25,
    giStrength: 0.82,
    rayStepsPerCascade: 8,
  },
  low: {
    id: 'low',
    maxDpr: 1.25,
    bloomScale: 0.25,
    bloomLevels: 4,
    bloomIntensity: 0.52,
    giCascades: 2,
    giAtlasSize: 128,
    sdfScale: 0.25,
    giStrength: 0.72,
    rayStepsPerCascade: 6,
  },
};

export function normalizeGraphicsSettings(raw: unknown): GraphicsSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_GRAPHICS_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  const q = obj.quality;
  const quality: QualityPresetId =
    q === 'auto' || q === 'high' || q === 'medium' || q === 'low' ? q : 'auto';
  return {
    quality,
    bloom: obj.bloom === undefined ? true : Boolean(obj.bloom),
    gi: obj.gi === undefined ? true : Boolean(obj.gi),
  };
}

export function resolveGraphicsBackendMode(caps: {
  hasWebGL2: boolean;
  hasFloatRenderTarget: boolean;
  forceNoWebGL?: boolean;
  forceNoFloat?: boolean;
}): GraphicsBackendMode {
  if (caps.forceNoWebGL || !caps.hasWebGL2) {
    return 'canvas2d-fallback';
  }
  if (caps.forceNoFloat || !caps.hasFloatRenderTarget) {
    return 'webgl2-ldr8';
  }
  return 'webgl2-hdr16f';
}

export function chooseInitialAutoTier(viewportW: number, viewportH: number, isTouchLike: boolean): ConcreteQualityTier {
  const minDim = Math.min(viewportW, viewportH);
  if (isTouchLike || minDim <= 520) {
    return 'medium';
  }
  return 'high';
}

export function createAdaptiveState(initialTier: ConcreteQualityTier): AdaptiveQualityState {
  return {
    tier: initialTier,
    resScale: 1.0,
    emaFrameMs: 16.6,
    slowFrames: 0,
    fastFrames: 0,
  };
}

/**
 * Pure frame-time controller for Auto quality mode.
 * Smoothly adjusts dynamic resolution scale first, then steps tier if still over budget.
 */
export function stepAdaptiveQuality(
  state: AdaptiveQualityState,
  frameMs: number
): { next: AdaptiveQualityState; changed: boolean } {
  const clampedMs = Math.max(4, Math.min(100, frameMs));
  const ema = state.emaFrameMs * 0.9 + clampedMs * 0.1;
  let tier = state.tier;
  let resScale = state.resScale;
  let slowFrames = ema > 24.5 ? state.slowFrames + 1 : 0;
  let fastFrames = ema < 15.2 ? state.fastFrames + 1 : 0;
  let changed = false;

  if (slowFrames >= 35) {
    slowFrames = 0;
    if (resScale > 0.76) {
      resScale = Number(Math.max(0.72, resScale - 0.14).toFixed(2));
      changed = true;
    } else if (tier === 'high') {
      tier = 'medium';
      resScale = 0.92;
      changed = true;
    } else if (tier === 'medium') {
      tier = 'low';
      resScale = 0.85;
      changed = true;
    }
  } else if (fastFrames >= 90) {
    fastFrames = 0;
    if (resScale < 0.99) {
      resScale = Number(Math.min(1.0, resScale + 0.08).toFixed(2));
      changed = true;
    } else if (tier === 'low') {
      tier = 'medium';
      changed = true;
    }
  }

  return {
    next: { tier, resScale, emaFrameMs: ema, slowFrames, fastFrames },
    changed,
  };
}

/**
 * Computes matched Dual Kawase downsample and upsample pyramid dimensions
 * so every upsample target matches its skip-connection mip 1:1 back up to `baseW x baseH`.
 */
export function computeBloomPyramidSizes(baseW: number, baseH: number, levels: number): BloomPyramidSizes {
  const count = Math.max(2, Math.min(8, Math.round(levels)));
  const safeW = Math.max(32, Math.round(baseW));
  const safeH = Math.max(32, Math.round(baseH));
  const downSizes: Array<[number, number]> = [];

  let cw = safeW;
  let ch = safeH;
  for (let i = 0; i < count; i++) {
    cw = Math.max(4, cw >> 1);
    ch = Math.max(4, ch >> 1);
    downSizes.push([cw, ch]);
  }

  const upSizes: Array<[number, number]> = [];
  for (let i = 0; i < count; i++) {
    const skipIdx = count - 2 - i;
    if (skipIdx >= 0) {
      upSizes.push([downSizes[skipIdx][0], downSizes[skipIdx][1]]);
    } else {
      upSizes.push([safeW, safeH]);
    }
  }

  return { downSizes, upSizes };
}

/**
 * Computes exact Radiance Cascade probe counts, angular ray counts, and
 * non-overlapping exponentially growing ray intervals [tStart, tEnd].
 *
 * Invariant: probesX * probesY * rayCount === atlasSize * atlasSize for every cascade!
 */
export function computeCascadeSpecs(atlasSize: number, cascadeCount: number, baseInterval = 0.018): CascadeSpec[] {
  const count = Math.max(2, Math.min(4, Math.round(cascadeCount)));
  const alignedSize = Math.max(64, Math.floor(atlasSize / 16) * 16);
  const specs: CascadeSpec[] = [];

  let prevEnd = 0;
  for (let c = 0; c < count; c++) {
    const angularSide = 1 << (c + 1); // 2, 4, 8, 16
    const rayCount = angularSide * angularSide; // 4, 16, 64, 256
    const probesX = Math.max(1, Math.floor(alignedSize / angularSide));
    const probesY = Math.max(1, Math.floor(alignedSize / angularSide));
    // Geometric growth matching angular resolution factor (4^c) so far rays stay penumbra-smooth
    const span = baseInterval * Math.pow(3.6, c);
    const tStart = prevEnd;
    const tEnd = c === count - 1 ? Math.max(prevEnd + span, 0.95) : prevEnd + span;
    prevEnd = tEnd;
    specs.push({
      index: c,
      probeSpacing: angularSide,
      angularSide,
      rayCount,
      probesX,
      probesY,
      tStart: Number(tStart.toFixed(5)),
      tEnd: Number(tEnd.toFixed(5)),
    });
  }
  return specs;
}
