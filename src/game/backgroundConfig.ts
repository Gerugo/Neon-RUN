// ============================================================================
// NEON RUN SURVIVOR — SWAPPABLE DISTANT BACKGROUND LAYER CONFIGURATION
// ============================================================================
// PUNTO ÚNICO DE CONFIGURACIÓN PARA EL FONDO LEJANO DEL CORREDOR.
//
// Por defecto usa `./backgrounds/helios-skyway.webp` con recorte cover
// responsive anclado al horizonte para 9:16, 1:1 y 16:9, oscurecimiento y
// desaturación sutil, y fallback automático al fondo procedural si la carga falla
// o si `defaultImageSrc` se establece en `null`.
// ============================================================================

export type SectorBackgroundId = 'helios' | 'valkyrie' | 'foundry' | 'aether' | 'zenith';

export interface BackgroundAssetConfig {
  /** Ruta local opcional del WebP de fondo global (null = fondo procedural por defecto). */
  defaultImageSrc: string | null;
  /** Overrides opcionales por sector; si es null/undefined, cae a defaultImageSrc o procedural. */
  sectorImageSrc: Partial<Record<SectorBackgroundId, string | null>>;
  /** Posición vertical relativa del horizonte en la imagen fuente (0 = techo, 1 = suelo). */
  imageHorizonRatio: number;
  /** Calibración opcional de horizonte por sector para encajar soles/crestas con exactitud en el punto de fuga. */
  sectorHorizonRatio?: Partial<Record<SectorBackgroundId, number>>;
  /** Nivel de oscurecimiento atmosférico [0..0.85] para proteger legibilidad de entidades y HUD. */
  darkenOverlayAlpha: number;
  /** Nivel de desaturación sutil [0..1] aplicado a la imagen de fondo (0 = intacta, 1 = gris). */
  desaturateAmount: number;
  /** Factor suave de paralaje horizontal respecto a camX (0 = fijo). */
  parallaxStrength: number;
}

export interface CoverDrawRect {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

export const BACKGROUND_ASSET_CONFIG: BackgroundAssetConfig = {
  defaultImageSrc: './backgrounds/helios-skyway.webp',
  sectorImageSrc: {
    helios: './backgrounds/helios-skyway.webp',
    valkyrie: './backgrounds/valkyrie-ridge.webp',
    foundry: './backgrounds/foundry-trench.webp',
    aether: './backgrounds/aether-deck.webp',
    zenith: './backgrounds/zenith-citadel.webp',
  },
  imageHorizonRatio: 0.355,
  sectorHorizonRatio: {
    helios: 0.355,
    valkyrie: 0.388,
    foundry: 0.395,
    aether: 0.39,
    zenith: 0.405,
  },
  darkenOverlayAlpha: 0.24,
  desaturateAmount: 0.08,
  parallaxStrength: 0.06,
};

/**
 * Resuelve la ruta de imagen configurada para un sector concreto.
 * Devuelve `null` cuando no hay asset configurado (evitando cualquier carga de red).
 */
export function resolveBackgroundImageSrc(
  sectorId?: string | null,
  config: BackgroundAssetConfig = BACKGROUND_ASSET_CONFIG
): string | null {
  if (!config) return null;
  if (sectorId && config.sectorImageSrc && Object.prototype.hasOwnProperty.call(config.sectorImageSrc, sectorId)) {
    const sectorCandidate = config.sectorImageSrc[sectorId as SectorBackgroundId];
    if (typeof sectorCandidate === 'string' && sectorCandidate.trim().length > 0) {
      return sectorCandidate.trim();
    }
    if (sectorCandidate === null) {
      return null;
    }
  }
  if (typeof config.defaultImageSrc === 'string' && config.defaultImageSrc.trim().length > 0) {
    return config.defaultImageSrc.trim();
  }
  return null;
}

/**
 * Devuelve la proporción vertical calibrada del horizonte para un sector dado.
 */
export function resolveBackgroundHorizonRatio(
  sectorId?: string | null,
  config: BackgroundAssetConfig = BACKGROUND_ASSET_CONFIG
): number {
  if (sectorId && config?.sectorHorizonRatio && Object.prototype.hasOwnProperty.call(config.sectorHorizonRatio, sectorId)) {
    const custom = config.sectorHorizonRatio[sectorId as SectorBackgroundId];
    if (typeof custom === 'number' && Number.isFinite(custom)) {
      return Math.min(0.85, Math.max(0.15, custom));
    }
  }
  const fallback = config?.imageHorizonRatio ?? 0.355;
  return Math.min(0.85, Math.max(0.15, fallback));
}

/**
 * Calcula un rectángulo de dibujo tipo CSS `object-fit: cover` anclado a `horizonY`
 * para 9:16, 1:1 y 16:9 sin distorsionar aspecto ni dejar bordes descubiertos.
 */
export function computeHorizonAnchoredCoverRect(
  imgW: number,
  imgH: number,
  viewW: number,
  viewH: number,
  horizonY: number,
  imageHorizonRatio = 0.38,
  bleedPx = 18,
  parallaxOffsetX = 0
): CoverDrawRect {
  const safeImgW = Math.max(1, imgW);
  const safeImgH = Math.max(1, imgH);
  const safeViewW = Math.max(1, viewW);
  const safeViewH = Math.max(1, viewH);
  const safeBleed = Math.max(0, bleedPx);
  const ratio = Math.min(0.85, Math.max(0.15, imageHorizonRatio));

  const targetW = safeViewW + safeBleed * 2;
  const targetH = safeViewH + safeBleed * 2;

  // Escala mínima que cubre el viewport completo Y garantiza que alinear `ratio * dh` con `horizonY`
  // cubra tanto el cielo superior como el cañón inferior sin dejar bordes vacíos en 9:16, 1:1 o 16:9.
  const scaleTop = (horizonY + safeBleed) / (safeImgH * ratio);
  const scaleBottom = (safeViewH + safeBleed - horizonY) / (safeImgH * (1 - ratio));
  const scale = Math.max(targetW / safeImgW, targetH / safeImgH, scaleTop, scaleBottom);
  const dw = safeImgW * scale;
  const dh = safeImgH * scale;

  // Centrado horizontal con desplazamiento de paralaje estrictamente acotado para no descubrir bordes
  const minDx = safeViewW + safeBleed - dw;
  const maxDx = -safeBleed;
  const centeredDx = (safeViewW - dw) * 0.5 + parallaxOffsetX;
  const dx = Math.min(maxDx, Math.max(minDx, centeredDx));

  // Anclaje vertical exacto al horizonte: sitúa `ratio * dh` sobre `horizonY`
  const minDy = safeViewH + safeBleed - dh;
  const maxDy = -safeBleed;
  const anchoredDy = horizonY - dh * ratio;
  const dy = Math.min(maxDy, Math.max(minDy, anchoredDy));

  return { dx, dy, dw, dh };
}

declare global {
  interface Window {
    NeonRunBackground?: {
      config: BackgroundAssetConfig;
      resolveBackgroundImageSrc: typeof resolveBackgroundImageSrc;
      resolveBackgroundHorizonRatio: typeof resolveBackgroundHorizonRatio;
      computeHorizonAnchoredCoverRect: typeof computeHorizonAnchoredCoverRect;
    };
  }
}

if (typeof window !== 'undefined') {
  window.NeonRunBackground = {
    config: BACKGROUND_ASSET_CONFIG,
    resolveBackgroundImageSrc,
    resolveBackgroundHorizonRatio,
    computeHorizonAnchoredCoverRect,
  };
  window.dispatchEvent(new CustomEvent('neonrun-bg-ready'));
}
