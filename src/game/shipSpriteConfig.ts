// ============================================================================
// NEON RUN SURVIVOR — SWAPPABLE PLAYER SHIP SPRITE & POLISH CONFIG
// ============================================================================
// PUNTO ÚNICO DE CONFIGURACIÓN PARA EL SPRITE DE NAVE DEL JUGADOR.
// Usa `./sprites/player-ship-rear.webp` (vista trasera 3/4 de persecución,
// 640x560 con alfa limpio) para un renderizado nítido sin crossfade doble,
// y `./sprites/player-ship.webp` opcional en el visor del Hangar.
// ============================================================================

export type ShipId = 'valkyrie' | 'solaris' | 'apex' | 'aegis';

export interface NormalizedPoint {
  /** Coordenada X normalizada [0..1] en el sprite (0 = izquierda, 0.5 = eje central, 1 = derecha). */
  x: number;
  /** Coordenada Y normalizada [0..1] en el sprite (0 = arriba/morro, 1 = abajo/popa). */
  y: number;
}

export interface ShipSpriteNozzle extends NormalizedPoint {
  /** Escala relativa del núcleo/brillo de esta boquilla (1.0 = motor principal). */
  radiusScale: number;
  /** Marca la boquilla principal para el emisor HDR contenido y estela de escape. */
  primary?: boolean;
}

export interface ShipPolishConfig {
  /** Habilita retorno elástico amortiguado del banking lateral. */
  elasticBanking: boolean;
  /** Rigidez del muelle de banking lateral. */
  bankSpringStiffness: number;
  /** Amortiguación del muelle de banking lateral (críticamente amortiguado, sin vibración). */
  bankSpringDamping: number;
  /** Escala de sombra de contacto dinámica con altura, bobbing y dash. */
  dynamicContactShadow: boolean;
  /** Intensidad del rim light cálido de atardecer [0..1] (solo Canvas2D, sin emisivo HDR extra). */
  sunsetRimStrength: number;
  /** Intensidad del contraluz/rebote cian tenue inferior [0..1] para separar silueta de pista oscura. */
  cyanBounceRimStrength: number;
  /** Estelas de puntas de ala adaptadas a banking, dash y overdrive. */
  enhancedContrails: boolean;
  /** Anillo energético contenido en Canvas2D durante Overdrive. */
  overdriveRing: boolean;
  /** Halo táctico de invulnerabilidad y aro breve de impacto al recibir daño. */
  enhancedDamageFeedback: boolean;
}

export interface ShipSpriteConfig {
  /** Ruta local del sprite WebP/PNG con alfa (null = nave procedural actual, 0 peticiones de red). */
  src: string | null;
  /** Ruta opcional para el visor del Hangar cuando difiere de la vista trasera de vuelo. */
  hangarSrc?: string | null;
  /** Overrides opcionales por nave del hangar; null explícito fuerza fallback procedural para esa nave. */
  shipSrc: Partial<Record<ShipId, string | null>>;
  /** Ancho visual objetivo en píxeles CSS durante gameplay a escala=1 (mantiene proporción y hitboxes). */
  gameplayWidthPx: number;
  /** Multiplicador de escala global del sprite en gameplay. */
  scale: number;
  /** Multiplicador de escala del sprite en el menú principal (presencia heroica). */
  menuScale: number;
  /** Multiplicador de escala del sprite en el visor del Hangar (más grande para exhibición). */
  hangarScale: number;
  /** Pivote/centro de masa normalizado [0..1] que se alinea con (p.sx, p.sy) y centro de rotación. */
  anchor: NormalizedPoint;
  /** Punta del morro normalizada [0..1]. */
  nose: NormalizedPoint;
  /** Centro del núcleo de energía cian normalizado [0..1] (solo pulso muy sutil en Overdrive). */
  core: NormalizedPoint;
  /** Boquillas traseras normalizadas [0..1] donde nacen el glow HDR contenido y la estela del motor. */
  engineNozzles: ShipSpriteNozzle[];
  /** Bocas de arma normalizadas [0..1] (centro + cañones laterales) para sincronizar disparos. */
  weaponMuzzles: NormalizedPoint[];
  /** Puntas de ala / pods flotantes izquierdo y derecho normalizados [0..1] para las estelas (contrails). */
  wingtips: [NormalizedPoint, NormalizedPoint];
  /** Desplazamiento lateral en unidades de mundo de las contrails de los pods flotantes. */
  contrailWorldHalfSpan: number;
  /** Fuerza del tinte por skin/nave [0..0.5] cuando un único sprite representa variantes del hangar. */
  tintStrength: number;
  /** Tintes opcionales por nave del hangar (null conserva los colores originales del sprite). */
  shipTints: Record<ShipId, string | null>;
  /** Escorzo horizontal sutil al inclinar (banking) el sprite 2D [0..0.28] para sensación 3D. */
  bankForeshortenStrength: number;
  /** Cizallamiento 2.5D sutil al inclinar (banking) sin crossfade borroso [0..0.25]. */
  bankSkewStrength: number;
  gameplayPerspective: { scaleY: number; topWidthRatio: number };
  /** Desplazamiento vertical de pitch del sprite al acelerar/hacer dash/retroceso (px). */
  pitchShiftPx: number;
  /** Configuración de pulido procedural seguro (activo tanto con nave procedural como con sprite). */
  polish: ShipPolishConfig;
}

export interface ShipSpriteDrawMetrics {
  drawW: number;
  drawH: number;
  drawX: number;
  drawY: number;
  pivotX: number;
  pivotY: number;
}

export interface ScreenPoint2D {
  x: number;
  y: number;
}

export interface BankSpringState {
  angle: number;
  velocity: number;
}

export interface ContactShadowMetrics {
  rx: number;
  ry: number;
  alpha: number;
  offsetX: number;
}

export const SHIP_SPRITE_RECOMMENDED_PATH = './sprites/player-ship-rear.webp';

export const SHIP_SPRITE_CONFIG: ShipSpriteConfig = {
  src: './sprites/player-ship-rear.webp',
  hangarSrc: './sprites/player-ship.webp',
  shipSrc: {},
  gameplayWidthPx: 98,
  scale: 1.0,
  menuScale: 1.12,
  hangarScale: 1.14,
  anchor: { x: 0.5, y: 0.52 },
  nose: { x: 0.5, y: 0.08 },
  core: { x: 0.5, y: 0.435 },
  engineNozzles: [
    { x: 0.388, y: 0.895, radiusScale: 0.88, primary: true },
    { x: 0.612, y: 0.895, radiusScale: 0.88, primary: true },
  ],
  weaponMuzzles: [
    { x: 0.5, y: 0.09 },
    { x: 0.33, y: 0.24 },
    { x: 0.67, y: 0.24 },
  ],
  wingtips: [
    { x: 0.095, y: 0.64 },
    { x: 0.905, y: 0.64 },
  ],
  contrailWorldHalfSpan: 42,
  tintStrength: 0.22,
  shipTints: {
    valkyrie: null,
    solaris: '#FFB703',
    apex: '#EF4444',
    aegis: '#10B981',
  },
  bankForeshortenStrength: 0.13,
  bankSkewStrength: 0.14,
  gameplayPerspective: { scaleY: 1, topWidthRatio: 1 },
  pitchShiftPx: 3.5,
  polish: {
    elasticBanking: true,
    bankSpringStiffness: 118,
    bankSpringDamping: 19.5,
    dynamicContactShadow: true,
    sunsetRimStrength: 0.55,
    cyanBounceRimStrength: 0.36,
    enhancedContrails: true,
    overdriveRing: true,
    enhancedDamageFeedback: true,
  },
};

/**
 * Resuelve la ruta de sprite para una nave concreta.
 * Devuelve `null` si no hay sprite configurado (evita peticiones de red y 404).
 */
export function resolveShipSpriteSrc(
  shipId?: string | null,
  config: ShipSpriteConfig = SHIP_SPRITE_CONFIG,
  isHangar = false
): string | null {
  if (!config) return null;
  if (shipId && config.shipSrc && Object.prototype.hasOwnProperty.call(config.shipSrc, shipId)) {
    const candidate = config.shipSrc[shipId as ShipId];
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
    if (candidate === null) return null;
  }
  if (isHangar && typeof config.hangarSrc === 'string' && config.hangarSrc.trim().length > 0) {
    return config.hangarSrc.trim();
  }
  if (typeof config.src === 'string' && config.src.trim().length > 0) {
    return config.src.trim();
  }
  return null;
}

/**
 * Calcula rectángulo de dibujo del sprite conservando su relación de aspecto natural
 * y anclando exactamente `config.anchor` sobre `(centerX, centerY)`.
 * Admite objeto reutilizable `out` para cero asignaciones por frame.
 */
export function computeShipSpriteDrawMetrics(
  centerX: number,
  centerY: number,
  imgWidth: number,
  imgHeight: number,
  renderScale = 1,
  config: ShipSpriteConfig = SHIP_SPRITE_CONFIG,
  out?: ShipSpriteDrawMetrics
): ShipSpriteDrawMetrics {
  const target: ShipSpriteDrawMetrics = out || {
    drawW: 0,
    drawH: 0,
    drawX: 0,
    drawY: 0,
    pivotX: 0,
    pivotY: 0,
  };
  const safeW = Math.max(1, imgWidth || 640);
  const safeH = Math.max(1, imgHeight || 560);
  const aspect = safeH / safeW;
  const drawW = Math.max(8, config.gameplayWidthPx * config.scale * renderScale);
  const drawH = drawW * aspect;
  const ax = Math.max(0, Math.min(1, config.anchor.x));
  const ay = Math.max(0, Math.min(1, config.anchor.y));

  target.drawW = drawW;
  target.drawH = drawH;
  target.drawX = -drawW * ax;
  target.drawY = -drawH * ay;
  target.pivotX = centerX;
  target.pivotY = centerY;
  return target;
}

/**
 * Convierte un punto normalizado del sprite (boquilla, boca de arma, punta de ala, morro)
 * a coordenadas reales de pantalla aplicando pivote, escorzo horizontal, cizalla 2.5D y rotación.
 */
export function transformShipLocalPoint(
  normPt: NormalizedPoint,
  centerX: number,
  centerY: number,
  drawW: number,
  drawH: number,
  rollRad: number,
  bankForeshortenX = 1,
  config: ShipSpriteConfig = SHIP_SPRITE_CONFIG,
  out?: ScreenPoint2D,
  bankSkewX = 0
): ScreenPoint2D {
  const target: ScreenPoint2D = out || { x: 0, y: 0 };
  const persp = config.gameplayPerspective;
  const widthRatio = persp ? persp.topWidthRatio + (1 - persp.topWidthRatio) * normPt.y : 1;
  const baseLocalX = (normPt.x - config.anchor.x) * drawW * widthRatio;
  const localY = (normPt.y - config.anchor.y) * drawH * (persp ? persp.scaleY : 1);
  const localX = baseLocalX * bankForeshortenX + localY * bankSkewX;
  const c = Math.cos(rollRad);
  const s = Math.sin(rollRad);
  target.x = centerX + localX * c - localY * s;
  target.y = centerY + localX * s + localY * c;
  return target;
}

/**
 * Calcula el desplazamiento en espacio de mundo (dx, dy) para el origen de un proyectil
 * respecto a `(player.x, player.y)` manteniendo las bocas de arma alineadas con el sprite
 * o con la nave procedural sin alterar hitboxes ni trayectoria de disparo.
 */
export function computeShipMuzzleWorldOffset(
  cannonIndex: number,
  cannonCount: number,
  config: ShipSpriteConfig = SHIP_SPRITE_CONFIG,
  out?: ScreenPoint2D
): ScreenPoint2D {
  const target: ScreenPoint2D = out || { x: 0, y: 0 };
  const muzzles = config.weaponMuzzles && config.weaponMuzzles.length > 0
    ? config.weaponMuzzles
    : [{ x: 0.5, y: 0.16 }];
  const worldSpanX = 56;
  const worldSpanY = 48;

  if (cannonCount <= 1) {
    const m = muzzles[0];
    target.x = (m.x - config.anchor.x) * worldSpanX;
    target.y = (m.y - config.anchor.y) * worldSpanY;
    return target;
  }

  if (cannonCount === 2 && muzzles.length >= 3) {
    const m = cannonIndex === 0 ? muzzles[1] : muzzles[2];
    target.x = (m.x - config.anchor.x) * worldSpanX;
    target.y = (m.y - config.anchor.y) * worldSpanY;
    return target;
  }

  const spreadNorm = cannonCount > 1 ? (cannonIndex / (cannonCount - 1)) * 2 - 1 : 0;
  const leftM = muzzles[1] || { x: 0.30, y: 0.36 };
  const rightM = muzzles[2] || { x: 0.70, y: 0.36 };
  const centerM = muzzles[0] || { x: 0.5, y: 0.16 };
  const maxWingDx = Math.max(Math.abs(leftM.x - config.anchor.x), Math.abs(rightM.x - config.anchor.x)) * worldSpanX;
  const centerY = (centerM.y - config.anchor.y) * worldSpanY;
  const wingY = (((leftM.y + rightM.y) * 0.5) - config.anchor.y) * worldSpanY;
  const absT = Math.abs(spreadNorm);

  target.x = spreadNorm * Math.max(11, maxWingDx);
  target.y = centerY + (wingY - centerY) * absT;
  return target;
}

/**
 * Integrador de muelle amortiguado para un banking lateral suave y nítido.
 */
export function stepShipElasticBank(
  currentAngle: number,
  currentVelocity: number,
  targetAngle: number,
  dt: number,
  stiffness = SHIP_SPRITE_CONFIG.polish.bankSpringStiffness,
  damping = SHIP_SPRITE_CONFIG.polish.bankSpringDamping,
  out?: BankSpringState
): BankSpringState {
  const target: BankSpringState = out || { angle: 0, velocity: 0 };
  const clampedDt = Math.max(0, Math.min(0.05, dt));
  const accel = (targetAngle - currentAngle) * stiffness - currentVelocity * damping;
  const nextVel = currentVelocity + accel * clampedDt;
  const nextAngle = Math.max(-0.56, Math.min(0.56, currentAngle + nextVel * clampedDt));
  target.angle = nextAngle;
  target.velocity = nextVel;
  return target;
}

/**
 * Calcula tamaño, opacidad y desplazamiento de la sombra elíptica de contacto sobre la pista
 * en función de la altura de vuelo (bobbing/dash) y el banking lateral.
 */
export function computeContactShadowMetrics(
  elevZ: number,
  baseElevZ: number,
  isDashing: boolean,
  bankRoll: number,
  out?: ContactShadowMetrics
): ContactShadowMetrics {
  const target: ContactShadowMetrics = out || { rx: 44, ry: 12, alpha: 0.48, offsetX: 0 };
  const heightDelta = elevZ - baseElevZ;
  const heightScale = Math.max(0.76, Math.min(1.12, 1 - heightDelta * 0.018));
  const dashScale = isDashing ? 0.86 : 1.0;
  const rollCompress = 1 - Math.min(0.16, Math.abs(bankRoll) * 0.24);

  target.rx = 44 * heightScale * dashScale * rollCompress;
  target.ry = 11.5 * heightScale * dashScale;
  target.alpha = Math.max(0.22, Math.min(0.54, (0.48 - heightDelta * 0.012) * (isDashing ? 0.78 : 1.0)));
  target.offsetX = bankRoll * 7.5;
  return target;
}

declare global {
  interface Window {
    NeonRunShipSprite?: {
      config: ShipSpriteConfig;
      recommendedPath: string;
      resolveShipSpriteSrc: typeof resolveShipSpriteSrc;
      computeShipSpriteDrawMetrics: typeof computeShipSpriteDrawMetrics;
      transformShipLocalPoint: typeof transformShipLocalPoint;
      computeShipMuzzleWorldOffset: typeof computeShipMuzzleWorldOffset;
      stepShipElasticBank: typeof stepShipElasticBank;
      computeContactShadowMetrics: typeof computeContactShadowMetrics;
    };
  }
}

if (typeof window !== 'undefined') {
  window.NeonRunShipSprite = {
    config: SHIP_SPRITE_CONFIG,
    recommendedPath: SHIP_SPRITE_RECOMMENDED_PATH,
    resolveShipSpriteSrc,
    computeShipSpriteDrawMetrics,
    transformShipLocalPoint,
    computeShipMuzzleWorldOffset,
    stepShipElasticBank,
    computeContactShadowMetrics,
  };
  window.dispatchEvent(new CustomEvent('neonrun-ship-sprite-ready'));
}
