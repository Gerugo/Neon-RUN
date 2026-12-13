// ============================================================================
// NEON RUN SURVIVOR — SWAPPABLE PERSPECTIVE TRACK SURFACE TEXTURE CONFIG
// ============================================================================
// PUNTO ÚNICO DE CONFIGURACIÓN PARA LA TEXTURA CENITAL DE PISTA EN PERSPECTIVA.
//
// Por defecto usa `./textures/track-surface.webp` (tileable vertical 1024x2048),
// proyectada en franjas con corrección de perspectiva, cadena de mips 3 niveles,
// tinte multiplicativo por sector y fallback automático a pista procedural.
// ============================================================================

export type TrackSectorId = 'helios' | 'valkyrie' | 'foundry' | 'aether' | 'zenith';

export interface TrackTextureConfig {
  /** Ruta local de la textura cenital de pista (null = pista procedural actual). */
  src: string | null;
  /** Overrides opcionales por sector; si es null/undefined, cae a `src` o procedural. */
  sectorSrc: Partial<Record<TrackSectorId, string | null>>;
  /** Recorte UV horizontal [0..1] para alinear las líneas cian junto a los raíles neón y mostrar los arcenes con circuitos. */
  uMin: number;
  uMax: number;
  /** Longitud en unidades de mundo de 1 repetición vertical completa (720 = 8 segs de 90u = proporción ~1:2 para tile 1024x2048). */
  repeatLengthWorld: number;
  /** Opacidad de la capa texturizada sobre el degradado base de cubierta [0..1]. */
  opacity: number;
  /** Oscurecimiento adicional sobre la pista texturizada [0..0.8] para proteger legibilidad de entidades. */
  darkenAmount: number;
  /** Fuerza del tinte multiplicativo por sector [0..1]. */
  sectorTintStrength: number;
  /** Tintes multiplicativos por sector para preservar identidad cromática. */
  sectorTints: Record<TrackSectorId, string>;
  /** Techo de brillo HDR para franjas de borde (0 = no entra al buffer emisivo HDR). */
  edgeStripeHdrMax: number;
  /** Reflejo cálido sutil del atardecer en el centro de la pista texturizada [0..0.25]. */
  centerSunsetSheen: number;
  /** Número de franjas con corrección de perspectiva proyectadas por frame. */
  perspectiveStrips: number;
  /** Mantener líneas de carril pintadas encima de la textura. */
  drawLaneLinesOverTexture: boolean;
}

export interface TrackStripSlice {
  valid: boolean;
  dstX: number;
  dstY: number;
  dstW: number;
  dstH: number;
  vTop: number;
  vSpan: number;
  midScale: number;
  mipLevel: 0 | 1 | 2;
  fogAlpha: number;
}

export const TRACK_WORLD_HALF_WIDTH = 176;
export const TRACK_SEGMENT_LENGTH = 90;
export const TRACK_CAMERA_BEHIND = 225;

export const TRACK_TEXTURE_CONFIG: TrackTextureConfig = {
  src: './textures/track-surface.webp',
  sectorSrc: {},
  uMin: 0,
  uMax: 1,
  repeatLengthWorld: 720,
  opacity: 0.94,
  darkenAmount: 0.12,
  sectorTintStrength: 0.32,
  sectorTints: {
    helios: '#7A5B6B',
    valkyrie: '#48767D',
    foundry: '#7A4F4A',
    aether: '#526A8A',
    zenith: '#684F80',
  },
  edgeStripeHdrMax: 0,
  centerSunsetSheen: 0.04,
  perspectiveStrips: 200,
  drawLaneLinesOverTexture: true,
};

/**
 * Resuelve la ruta de textura de pista para el sector indicado.
 * Devuelve `null` si no hay textura configurada (evita cualquier petición de red).
 */
export function resolveTrackTextureSrc(
  sectorId?: string | null,
  config: TrackTextureConfig = TRACK_TEXTURE_CONFIG
): string | null {
  if (!config) return null;
  if (sectorId && config.sectorSrc && Object.prototype.hasOwnProperty.call(config.sectorSrc, sectorId)) {
    const candidate = config.sectorSrc[sectorId as TrackSectorId];
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
    if (candidate === null) return null;
  }
  if (typeof config.src === 'string' && config.src.trim().length > 0) {
    return config.src.trim();
  }
  return null;
}

/**
 * Envuelve cualquier coordenada V real (positiva o negativa) al intervalo exacto [0, 1).
 * Fundamental porque `player.y` decrece hacia valores negativos al avanzar por la pista.
 */
export function wrapUnitV(v: number): number {
  const m = v % 1;
  return m < 0 ? m + 1 : m === 0 ? 0 : m;
}

/**
 * Convierte una coordenada `worldY` a coordenada V continua (sin wrap).
 * Un punto fijo en la pista (`worldY` constante) mantiene siempre la misma V,
 * garantizando sincronía exacta con la distancia recorrida, velocidad, dash y boost.
 */
export function worldYToTrackV(worldY: number, repeatLengthWorld = TRACK_TEXTURE_CONFIG.repeatLengthWorld): number {
  const len = Math.max(32, repeatLengthWorld);
  return worldY / len;
}

/**
 * Coordenada V envuelta en [0, 1) para una `worldY` dada.
 */
export function worldYToWrappedV(worldY: number, repeatLengthWorld = TRACK_TEXTURE_CONFIG.repeatLengthWorld): number {
  return wrapUnitV(worldYToTrackV(worldY, repeatLengthWorld));
}

/**
 * Inversa analítica exacta de `projectRunner3P(..., elevZ = 0)` para el plano de la pista.
 * Dado un `screenY > horizonY`, devuelve `{ scale, depth, dz, worldY }`.
 */
export function invertRunner3PGroundY(screenY: number, playerY: number, viewH: number) {
  const vh = Math.max(1, viewH);
  const horizonY = vh * 0.285;
  const playerScreenY = vh * 0.755;
  const groundDrop = Math.max(1, playerScreenY - horizonY);
  const scale = Math.max(0.015, (screenY - horizonY) / groundDrop);
  const depth = TRACK_CAMERA_BEHIND / scale;
  const dz = depth - TRACK_CAMERA_BEHIND;
  const worldY = playerY - dz;
  return { scale, depth, dz, worldY };
}

/**
 * Selecciona el nivel de mip prefiltrado (0 = detalle cercano, 1 = medio, 2 = lejano)
 * según la escala proyectada y el paso de V para evitar aliasing/shimmer hacia el horizonte.
 */
export function chooseTrackMipLevel(midScale: number, vSpan: number): 0 | 1 | 2 {
  if (midScale >= 0.52 && vSpan < 0.14) return 0;
  if (midScale >= 0.20 && vSpan < 0.36) return 1;
  return 2;
}

/**
 * Calcula los parámetros de dibujo de una franja horizontal proyectada con corrección de
 * perspectiva real entre `syTop` y `syBot`. Acepta un objeto reutilizable `out` para cero
 * asignaciones en el bucle caliente de render.
 */
export function computePerspectiveStripSlice(
  syTop: number,
  syBot: number,
  playerY: number,
  camX: number,
  halfWidth: number,
  viewW: number,
  viewH: number,
  repeatLengthWorld: number,
  out?: TrackStripSlice
): TrackStripSlice {
  const target: TrackStripSlice = out || {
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

  const vh = Math.max(1, viewH);
  const vw = Math.max(1, viewW);
  const horizonY = vh * 0.285;
  if (syBot <= horizonY + 1 || syBot <= syTop) {
    target.valid = false;
    return target;
  }

  const clampedTop = Math.max(horizonY + 1, syTop);
  const groundDrop = Math.max(1, vh * 0.755 - horizonY);

  const scaleTop = Math.max(0.015, (clampedTop - horizonY) / groundDrop);
  const scaleBot = Math.max(scaleTop, (syBot - horizonY) / groundDrop);
  const midScale = (scaleTop + scaleBot) * 0.5;

  const dzTop = TRACK_CAMERA_BEHIND / scaleTop - TRACK_CAMERA_BEHIND;
  const dzBot = TRACK_CAMERA_BEHIND / scaleBot - TRACK_CAMERA_BEHIND;
  const worldYTop = playerY - dzTop;
  const worldYBot = playerY - dzBot;

  const repeatLen = Math.max(32, repeatLengthWorld);
  const vTop = wrapUnitV(worldYTop / repeatLen);
  const rawSpan = Math.abs(worldYBot - worldYTop) / repeatLen;
  const vSpan = Math.min(0.98, Math.max(0.0005, rawSpan));

  // Ancho proyectado centrado en midScale con margen mínimo exacto para cubrir el trapecio sin dientes de sierra
  const leftMid = vw * 0.5 + (-halfWidth - camX) * midScale * 0.94;
  const rightMid = vw * 0.5 + (halfWidth - camX) * midScale * 0.94;
  const pad = (scaleBot - scaleTop) * halfWidth * 0.5 + 0.6;

  // Fundido suave hacia la niebla del horizonte en escalas pequeñas
  const fogAlpha = Math.max(0, Math.min(1, 1 - (midScale - 0.04) / 0.24));

  target.valid = true;
  target.dstX = leftMid - pad;
  target.dstY = clampedTop;
  target.dstW = Math.max(2, rightMid - leftMid + pad * 2);
  target.dstH = syBot - clampedTop + 0.65; // ligero solape subpíxel para evitar grietas horizontales
  target.vTop = vTop;
  target.vSpan = vSpan;
  target.midScale = midScale;
  target.mipLevel = chooseTrackMipLevel(midScale, vSpan);
  target.fogAlpha = fogAlpha;
  return target;
}

declare global {
  interface Window {
    NeonRunTrackTexture?: {
      config: TrackTextureConfig;
      resolveTrackTextureSrc: typeof resolveTrackTextureSrc;
      wrapUnitV: typeof wrapUnitV;
      worldYToTrackV: typeof worldYToTrackV;
      worldYToWrappedV: typeof worldYToWrappedV;
      invertRunner3PGroundY: typeof invertRunner3PGroundY;
      chooseTrackMipLevel: typeof chooseTrackMipLevel;
      computePerspectiveStripSlice: typeof computePerspectiveStripSlice;
    };
  }
}

if (typeof window !== 'undefined') {
  window.NeonRunTrackTexture = {
    config: TRACK_TEXTURE_CONFIG,
    resolveTrackTextureSrc,
    wrapUnitV,
    worldYToTrackV,
    worldYToWrappedV,
    invertRunner3PGroundY,
    chooseTrackMipLevel,
    computePerspectiveStripSlice,
  };
  window.dispatchEvent(new CustomEvent('neonrun-track-tex-ready'));
}
