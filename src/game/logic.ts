// ============================================================================
// NEON RUN SURVIVOR — PURE DETERMINISTIC RUNNER LOGIC MODULE
// ============================================================================
// Lógica pura del juego, catálogos de sectores/naves/mejoras, generación
// determinista de oleadas/escuadrillas/portales y calificación de misión.
// Compatible con ejecución directa en Node 24 (`node --test`) sin bundlers.
// ============================================================================

export type LanguageId = 'es' | 'en';
export type QualityPresetId = 'auto' | 'high' | 'medium' | 'low';
export type ShipId = 'valkyrie' | 'solaris' | 'apex' | 'aegis';
export type ShipOverdriveId = 'solar_barrage' | 'chrono_dash' | 'missile_storm' | 'aegis_reflect';
export type SectorId = 'helios' | 'valkyrie' | 'foundry' | 'aether' | 'zenith';
export type UpgradeId = 'hull' | 'firepower' | 'overdrive' | 'magnet' | 'dash_cd' | 'graze_bonus' | 'crit_chance';
export type MissionRank = 'S' | 'A' | 'B' | 'C';

export interface SectorConfig {
  index: number;
  id: SectorId;
  nameEs: string;
  nameEn: string;
  bossName: string;
  targetDistance: number;
  skyTop: string;
  skyMid: string;
  skyHor: string;
  sunTop: string;
  sunBot: string;
  deckColor: string;
  kerbA: string;
  kerbB: string;
  laneLine: string;
  monolith: string;
  monolithEdge: string;
  enemyHpScale: number;
  speedBase: number;
}

export interface ShipBonus {
  maxHp: number;
  damageMult: number;
  speedMult: number;
  fireRateMult: number;
  extraCannons: number;
  shieldStart: number;
  dashCdMult: number;
}

export interface ShipConfig {
  id: ShipId;
  name: string;
  descEs: string;
  descEn: string;
  cost: number;
  meshType: 'delta' | 'needle' | 'wings' | 'heavy';
  hullColor: string;
  trimColor: string;
  stripeColor: string;
  engineColor: string;
  overdriveId: ShipOverdriveId;
  odNameEs: string;
  odNameEn: string;
  odDescEs: string;
  odDescEn: string;
  bonus: ShipBonus;
}

export interface RunnerUpgradeDef {
  id: UpgradeId;
  nameEs: string;
  nameEn: string;
  descEs: string;
  descEn: string;
  maxRank: number;
  costs: number[];
}

export type GateRewardId =
  | 'extra_cannon'
  | 'damage_up'
  | 'fire_rate'
  | 'shield_pack'
  | 'wing_drone'
  | 'hull_repair'
  | 'overdrive_pack'
  | 'piercing_laser'
  | 'homing_missiles'
  | 'chain_arc'
  | 'dash_emp'
  | 'glass_cannon';

export interface TacticalGateDef {
  id: GateRewardId;
  labelEs: string;
  labelEn: string;
  subEs: string;
  subEn: string;
  color: string;
}

export interface AudioSaveSettings {
  musicVolume: number;
  sfxVolume: number;
}

export interface GraphicsSaveSettings {
  quality: QualityPresetId;
  bloom: boolean;
  gi: boolean;
}

export type UpgradesState = Record<UpgradeId, number>;

export interface SaveState {
  v: number;
  updatedAt: number;
  credits: number;
  bestScore: number;
  bestDistance: number;
  selectedShip: ShipId;
  unlockedShips: string[];
  unlockedSector: number;
  clearedSectors: number[];
  upgrades: UpgradesState;
  language: LanguageId;
  muted: boolean;
  audio: AudioSaveSettings;
  graphics: GraphicsSaveSettings;
  bestRanks: Record<string, MissionRank>;
}

export interface RunStats {
  maxHp: number;
  shieldStart: number;
  damage: number;
  fireRate: number;
  cannons: number;
  lateralSpeed: number;
  dashCooldown: number;
  overdriveGainMult: number;
  droneCount: number;
  magnetMult: number;
  grazeMult: number;
  critChance: number;
  pierceLevel: number;
  homingLevel: number;
  chainArcLevel: number;
  dashEmpLevel: number;
}

export interface ObstacleMine {
  x: number;
  y: number;
  radius: number;
  hp: number;
}

export interface ObstacleRock {
  x: number;
  y: number;
  radius: number;
  hp: number;
  isExplosive: boolean;
}

export interface ObstacleTurret {
  side: 'left' | 'right';
  x: number;
  y: number;
  hp: number;
}

export interface ObstacleWave {
  kind: 'laser_gate' | 'electric_lane' | 'plasma_mine_cluster' | 'rail_turrets' | 'boulder_wall' | 'boost_pad';
  y: number;
  gapCenter?: number;
  gapWidth?: number;
  mines?: ObstacleMine[];
  rocks?: ObstacleRock[];
  turrets?: ObstacleTurret[];
  x?: number;
  laneX?: number;
  width?: number;
  height?: number;
  length?: number;
}

export interface SquadMemberSpec {
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
  type: 'interceptor' | 'gunship' | 'rammer' | 'carrier';
  hp: number;
  radius: number;
  color: string;
}

export interface SquadFormationSpec {
  squadId: number;
  pattern: 'v_chevron';
  centerX: number;
  spawnY: number;
  members: SquadMemberSpec[];
}

export interface GateChoice {
  side: 'left' | 'right';
  x: number;
  width: number;
  rewardId: GateRewardId;
  label: string;
  sub: string;
  color: string;
}

export interface GateRewardResult {
  applied: boolean;
  stats: RunStats;
  shieldGain: number;
  shieldPenalty: number;
  healPct: number;
  overdriveGain: number;
}

export interface ComboState {
  count: number;
  timer: number;
  multiplier: number;
  maxCombo: number;
}

export interface ProjectedPoint3P {
  sx: number;
  sy: number;
  groundY: number;
  scale: number;
  dz: number;
  depth: number;
  visible: boolean;
  horizonY: number;
}

export interface MissionGradeInput {
  victory: boolean;
  kills: number;
  grazes: number;
  maxCombo: number;
  damageTaken: number;
  squadsCleared: number;
  sectorIndex: number;
  distance: number;
}

export interface MissionObjectiveResult {
  id: 'ace_pilot' | 'phantom_graze' | 'combo_master' | 'clean_hull';
  done: boolean;
  labelEs: string;
  labelEn: string;
}

export interface MissionGradeResult {
  rank: MissionRank;
  scorePoints: number;
  bonusCredits: number;
  objectives: MissionObjectiveResult[];
}

export const STORAGE_KEY = 'neon_run_survivor_save_v1';
export const RUNNER_HALF_WIDTH = 176;

export const SECTOR_CATALOG: SectorConfig[] = [
  {
    index: 1,
    id: 'helios',
    nameEs: 'S1 · AUTOVÍA HELIOS',
    nameEn: 'S1 · HELIOS SKYWAY',
    bossName: 'HELIOS WARDEN',
    targetDistance: 9500,
    skyTop: '#14111D',
    skyMid: '#3A1E34',
    skyHor: '#E85D2A',
    sunTop: '#FFF4C8',
    sunBot: '#FF5722',
    deckColor: '#1B1E28',
    kerbA: '#FF5722',
    kerbB: '#252A36',
    laneLine: 'rgba(255, 183, 3, 0.34)',
    monolith: '#191421',
    monolithEdge: 'rgba(255, 159, 67, 0.38)',
    enemyHpScale: 1.0,
    speedBase: 325,
  },
  {
    index: 2,
    id: 'valkyrie',
    nameEs: 'S2 · CRESTA VALQUIRIA',
    nameEn: 'S2 · VALKYRIE RIDGE',
    bossName: 'CRYSTAL VALKYRIE',
    targetDistance: 11200,
    skyTop: '#0E1720',
    skyMid: '#1C3542',
    skyHor: '#5EEAD4',
    sunTop: '#FEF9C3',
    sunBot: '#34D399',
    deckColor: '#18212A',
    kerbA: '#10B981',
    kerbB: '#23303E',
    laneLine: 'rgba(110, 231, 183, 0.32)',
    monolith: '#111C24',
    monolithEdge: 'rgba(110, 231, 183, 0.35)',
    enemyHpScale: 1.25,
    speedBase: 350,
  },
  {
    index: 3,
    id: 'foundry',
    nameEs: 'S3 · TRINCHERA FORJA',
    nameEn: 'S3 · FORGE TRENCH',
    bossName: 'FORGE COLOSSUS',
    targetDistance: 12800,
    skyTop: '#160D10',
    skyMid: '#45151C',
    skyHor: '#F59E0B',
    sunTop: '#FEF08A',
    sunBot: '#DC2626',
    deckColor: '#1D181B',
    kerbA: '#F59E0B',
    kerbB: '#2D2124',
    laneLine: 'rgba(245, 158, 11, 0.36)',
    monolith: '#1C1214',
    monolithEdge: 'rgba(249, 115, 22, 0.42)',
    enemyHpScale: 1.52,
    speedBase: 375,
  },
  {
    index: 4,
    id: 'aether',
    nameEs: 'S4 · CUBIERTA ÉTER',
    nameEn: 'S4 · AETHER DECK',
    bossName: 'AETHER TITAN',
    targetDistance: 14500,
    skyTop: '#0F172A',
    skyMid: '#334155',
    skyHor: '#FDBA74',
    sunTop: '#FFFFFF',
    sunBot: '#FB923C',
    deckColor: '#1B2230',
    kerbA: '#F97316',
    kerbB: '#2A3346',
    laneLine: 'rgba(253, 186, 116, 0.36)',
    monolith: '#161E2E',
    monolithEdge: 'rgba(253, 186, 116, 0.38)',
    enemyHpScale: 1.82,
    speedBase: 400,
  },
  {
    index: 5,
    id: 'zenith',
    nameEs: 'S5 · CIUDADELA CENIT',
    nameEn: 'S5 · ZENITH CITADEL',
    bossName: 'APEX SOVEREIGN',
    targetDistance: 16400,
    skyTop: '#0C0C12',
    skyMid: '#26211B',
    skyHor: '#FBBF24',
    sunTop: '#FFFBEB',
    sunBot: '#F59E0B',
    deckColor: '#18181F',
    kerbA: '#FBBF24',
    kerbB: '#272730',
    laneLine: 'rgba(251, 191, 36, 0.40)',
    monolith: '#13131A',
    monolithEdge: 'rgba(251, 191, 36, 0.44)',
    enemyHpScale: 2.15,
    speedBase: 425,
  },
];

export const SHIP_CATALOG: ShipConfig[] = [
  {
    id: 'valkyrie',
    name: 'VALKYRIE-01',
    descEs: 'Interceptor equilibrado de alta respuesta',
    descEn: 'Balanced high-response interceptor',
    cost: 0,
    meshType: 'delta',
    hullColor: '#F4F1EA',
    trimColor: '#2B3340',
    stripeColor: '#FF5722',
    engineColor: '#FFB703',
    overdriveId: 'solar_barrage',
    odNameEs: 'Descarga Solar',
    odNameEn: 'Solar Barrage',
    odDescEs: '+1 cañón, +45% daño y cadencia, limpia balas cercanas',
    odDescEn: '+1 cannon, +45% damage & rate, clears nearby bullets',
    bonus: { maxHp: 0, damageMult: 1.0, speedMult: 1.0, fireRateMult: 1.0, extraCannons: 0, shieldStart: 0, dashCdMult: 1.0 },
  },
  {
    id: 'solaris',
    name: 'SOLARIS-X',
    descEs: '+18% velocidad lateral · Dash más rápido',
    descEn: '+18% lateral speed · Faster Dash',
    cost: 280,
    meshType: 'needle',
    hullColor: '#FFB703',
    trimColor: '#1D212B',
    stripeColor: '#FFF5D6',
    engineColor: '#FF5722',
    overdriveId: 'chrono_dash',
    odNameEs: 'Crono-Dash',
    odNameEn: 'Chrono-Dash',
    odDescEs: 'Ralentiza amenazas al 52% · Dash cada 35% con onda solar',
    odDescEn: 'Slows threats to 52% · 35% Dash CD with solar blast',
    bonus: { maxHp: -10, damageMult: 1.05, speedMult: 1.18, fireRateMult: 1.12, extraCannons: 0, shieldStart: 0, dashCdMult: 0.78 },
  },
  {
    id: 'apex',
    name: 'APEX-V',
    descEs: '+1 cañón inicial · +20% potencia de fuego',
    descEn: '+1 starting cannon · +20% firepower',
    cost: 620,
    meshType: 'wings',
    hullColor: '#DCE3EC',
    trimColor: '#1E293B',
    stripeColor: '#EF4444',
    engineColor: '#FB923C',
    overdriveId: 'missile_storm',
    odNameEs: 'Tormenta Guiada',
    odNameEn: 'Missile Storm',
    odDescEs: 'Salvas continuas de misiles buscadores +35% daño',
    odDescEn: 'Continuous homing missile salvos +35% damage',
    bonus: { maxHp: 10, damageMult: 1.2, speedMult: 0.98, fireRateMult: 1.0, extraCannons: 1, shieldStart: 0, dashCdMult: 1.0 },
  },
  {
    id: 'aegis',
    name: 'AEGIS-9',
    descEs: '+45 casco máximo · +40 escudo inicial',
    descEn: '+45 max hull · +40 starting shield',
    cost: 980,
    meshType: 'heavy',
    hullColor: '#D9E5D6',
    trimColor: '#23302B',
    stripeColor: '#10B981',
    engineColor: '#FBBF24',
    overdriveId: 'aegis_reflect',
    odNameEs: 'Égida Reflectora',
    odNameEn: 'Aegis Reflector',
    odDescEs: '+45 Escudo y domo de 360° que devuelve balas enemigas',
    odDescEn: '+45 Shield & 360° dome reflecting enemy fire',
    bonus: { maxHp: 45, damageMult: 1.08, speedMult: 0.94, fireRateMult: 1.0, extraCannons: 0, shieldStart: 40, dashCdMult: 1.0 },
  },
];

export const RUNNER_UPGRADES: RunnerUpgradeDef[] = [
  { id: 'hull', nameEs: 'Blindaje de Casco', nameEn: 'Hull Plating', descEs: '+20 HP máx por rango', descEn: '+20 max HP per rank', maxRank: 5, costs: [90, 180, 320, 500, 750] },
  { id: 'firepower', nameEs: 'Núcleo de Armas', nameEn: 'Weapon Core', descEs: '+14% daño por rango', descEn: '+14% damage per rank', maxRank: 5, costs: [100, 210, 360, 560, 820] },
  { id: 'overdrive', nameEs: 'Reactor Overdrive', nameEn: 'Overdrive Core', descEs: '+18% carga Overdrive', descEn: '+18% Overdrive gain', maxRank: 5, costs: [85, 175, 310, 490, 720] },
  { id: 'magnet', nameEs: 'Imán de Créditos', nameEn: 'Credit Magnet', descEs: '+24% atracción de botín', descEn: '+24% pickup pull radius', maxRank: 5, costs: [80, 160, 290, 450, 660] },
  { id: 'dash_cd', nameEs: 'Turbina de Dash', nameEn: 'Dash Thruster', descEs: '-7% recarga de Dash', descEn: '-7% Dash cooldown', maxRank: 5, costs: [95, 190, 340, 520, 760] },
  { id: 'graze_bonus', nameEs: 'Sensores de Roce', nameEn: 'Graze Sensors', descEs: '+22% puntos/carga por Roce', descEn: '+22% Graze score & OD gain', maxRank: 5, costs: [90, 180, 320, 490, 720] },
  { id: 'crit_chance', nameEs: 'Óptica Crítica', nameEn: 'Critical Optics', descEs: '+6% probabilidad crítica (1.85x)', descEn: '+6% crit chance (1.85x)', maxRank: 5, costs: [110, 220, 380, 580, 840] },
];

export const TACTICAL_GATES: TacticalGateDef[] = [
  { id: 'extra_cannon', labelEs: '+1 CAÑÓN', labelEn: '+1 CANNON', subEs: 'Fuego múltiple', subEn: 'Multi-barrel', color: '#FFB703' },
  { id: 'damage_up', labelEs: '+32% DAÑO', labelEn: '+32% DMG', subEs: 'Munición solar', subEn: 'Solar rounds', color: '#FF5722' },
  { id: 'fire_rate', labelEs: '+25% CADENCIA', labelEn: '+25% RATE', subEs: 'Disparo rápido', subEn: 'Rapid fire', color: '#FB923C' },
  { id: 'shield_pack', labelEs: '+45 ESCUDO', labelEn: '+45 SHIELD', subEs: 'Barrera activa', subEn: 'Active barrier', color: '#38BDF8' },
  { id: 'wing_drone', labelEs: 'DRON ESCOLTA', labelEn: 'WING DRONE', subEs: 'Apoyo automático', subEn: 'Auto turret', color: '#34D399' },
  { id: 'hull_repair', labelEs: '+40% CASCO', labelEn: '+40% HULL', subEs: 'Nanorreparación', subEn: 'Nano repair', color: '#10B981' },
  { id: 'overdrive_pack', labelEs: '+65% OVERDRIVE', labelEn: '+65% OVERDRIVE', subEs: 'Carga táctica', subEn: 'Instant charge', color: '#FACC15' },
  { id: 'piercing_laser', labelEs: 'LÁSER PERFORANTE', labelEn: 'PIERCING LASER', subEs: 'Atraviesa objetivos', subEn: 'Pierces targets', color: '#38BDF8' },
  { id: 'homing_missiles', labelEs: 'MISILES GUIADOS', labelEn: 'HOMING MISSILES', subEs: 'Salvas buscadoras', subEn: 'Seeker salvos', color: '#F472B6' },
  { id: 'chain_arc', labelEs: 'ARCO ELÉCTRICO', labelEn: 'CHAIN ARC', subEs: 'Salta entre naves', subEn: 'Chain lightning', color: '#A78BFA' },
  { id: 'dash_emp', labelEs: 'DASH EMP', labelEn: 'EMP DASH', subEs: 'Pulso limpia-balas', subEn: 'Bullet-clear pulse', color: '#2CE6C1' },
  { id: 'glass_cannon', labelEs: 'SOBRECARGA +60%', labelEn: 'OVERCLOCK +60%', subEs: 'Riesgo: -20 Escudo', subEn: 'Risk: -20 Shield', color: '#EF4444' },
];

const RANK_ORDER: Record<MissionRank, number> = { S: 4, A: 3, B: 2, C: 1 };

export function createSeededRng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return function () {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function normalizeLanguage(raw?: string | null): LanguageId {
  if (!raw || typeof raw !== 'string') return 'es';
  return raw.toLowerCase().indexOf('en') === 0 ? 'en' : 'es';
}

export function getSectorConfig(sectorIndex: number): SectorConfig {
  const idx = Math.max(1, Math.min(SECTOR_CATALOG.length, Math.round(sectorIndex || 1)));
  return SECTOR_CATALOG[idx - 1];
}

export function getStageTargetDistance(mode: string, sectorIndex: number): number {
  if (mode === 'endless') return 14000;
  return getSectorConfig(sectorIndex).targetDistance;
}

export function computeRunProgress(distance: number, targetDistance: number): {
  ratio: number;
  pct: number;
  remaining: number;
  bossReady: boolean;
} {
  const tgt = Math.max(1000, targetDistance || 9500);
  const d = Math.max(0, distance || 0);
  const ratio = Math.min(1, d / tgt);
  return {
    ratio,
    pct: Math.round(ratio * 100),
    remaining: Math.max(0, Math.round(tgt - d)),
    bossReady: d >= tgt,
  };
}

export function normalizeGraphics(raw: unknown): GraphicsSaveSettings {
  const g = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const q = g.quality;
  return {
    quality: q === 'auto' || q === 'high' || q === 'medium' || q === 'low' ? q : 'auto',
    bloom: g.bloom === undefined ? true : Boolean(g.bloom),
    gi: g.gi === undefined ? true : Boolean(g.gi),
  };
}

export function normalizeAudio(raw: unknown): AudioSaveSettings {
  const a = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const m = typeof a.musicVolume === 'number' && Number.isFinite(a.musicVolume) ? a.musicVolume : 0.75;
  const s = typeof a.sfxVolume === 'number' && Number.isFinite(a.sfxVolume) ? a.sfxVolume : 0.85;
  return {
    musicVolume: Number(Math.max(0, Math.min(1, m)).toFixed(2)),
    sfxVolume: Number(Math.max(0, Math.min(1, s)).toFixed(2)),
  };
}

function normalizeBestRanks(raw: unknown): Record<string, MissionRank> {
  const out: Record<string, MissionRank> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === 'S' || v === 'A' || v === 'B' || v === 'C') {
      out[k] = v;
    }
  }
  return out;
}

function clampUpgradeRank(val: unknown): number {
  return Math.max(0, Math.min(5, Math.floor(Number(val) || 0)));
}

export function createDefaultSave(): SaveState {
  return {
    v: 1,
    updatedAt: 0,
    credits: 0,
    bestScore: 0,
    bestDistance: 0,
    selectedShip: 'valkyrie',
    unlockedShips: ['valkyrie'],
    unlockedSector: 1,
    clearedSectors: [],
    upgrades: {
      hull: 0,
      firepower: 0,
      overdrive: 0,
      magnet: 0,
      dash_cd: 0,
      graze_bonus: 0,
      crit_chance: 0,
    },
    language: 'es',
    muted: false,
    audio: { musicVolume: 0.75, sfxVolume: 0.85 },
    graphics: { quality: 'auto', bloom: true, gi: true },
    bestRanks: {},
  };
}

export function parseSave(raw: unknown): SaveState {
  const def = createDefaultSave();
  if (!raw) return def;
  try {
    const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return def;
    const up = (parsed.upgrades && typeof parsed.upgrades === 'object' ? parsed.upgrades : {}) as Record<string, unknown>;
    const rawUnlocked = Array.isArray(parsed.unlockedShips) ? parsed.unlockedShips : [];
    const unlocked = rawUnlocked.length
      ? Array.from(new Set(['valkyrie'].concat(rawUnlocked.filter((id): id is string =>
          typeof id === 'string' && SHIP_CATALOG.some((s) => s.id === id)
        ))))
      : ['valkyrie'];
    const selShip = (typeof parsed.selectedShip === 'string' && unlocked.indexOf(parsed.selectedShip) >= 0
      ? parsed.selectedShip
      : 'valkyrie') as ShipId;
    return {
      v: 1,
      updatedAt: Number(parsed.updatedAt) || 0,
      credits: Math.max(0, Math.floor(Number(parsed.credits) || 0)),
      bestScore: Math.max(0, Math.floor(Number(parsed.bestScore) || 0)),
      bestDistance: Math.max(0, Math.floor(Number(parsed.bestDistance) || 0)),
      selectedShip: selShip,
      unlockedShips: unlocked,
      unlockedSector: Math.max(1, Math.min(SECTOR_CATALOG.length, Math.floor(Number(parsed.unlockedSector) || 1))),
      clearedSectors: Array.isArray(parsed.clearedSectors)
        ? parsed.clearedSectors.slice(0, 10).map((n) => Number(n)).filter((n) => Number.isFinite(n))
        : [],
      upgrades: {
        hull: clampUpgradeRank(up.hull),
        firepower: clampUpgradeRank(up.firepower),
        overdrive: clampUpgradeRank(up.overdrive),
        magnet: clampUpgradeRank(up.magnet),
        dash_cd: clampUpgradeRank(up.dash_cd),
        graze_bonus: clampUpgradeRank(up.graze_bonus),
        crit_chance: clampUpgradeRank(up.crit_chance),
      },
      language: normalizeLanguage(typeof parsed.language === 'string' ? parsed.language : null),
      muted: Boolean(parsed.muted),
      audio: normalizeAudio(parsed.audio),
      graphics: normalizeGraphics(parsed.graphics),
      bestRanks: normalizeBestRanks(parsed.bestRanks),
    };
  } catch {
    return def;
  }
}

export function mergeCloudSave(localRaw: unknown, cloudRaw: unknown): SaveState {
  const a = parseSave(localRaw);
  const b = parseSave(cloudRaw);
  const newer = b.updatedAt > a.updatedAt ? b : a;
  const unlockedShips = Array.from(new Set(a.unlockedShips.concat(b.unlockedShips)));
  const clearedSectors = Array.from(new Set(a.clearedSectors.concat(b.clearedSectors)));
  const bestRanks: Record<string, MissionRank> = { ...a.bestRanks };
  for (const [secKey, rank] of Object.entries(b.bestRanks)) {
    const prev = bestRanks[secKey];
    if (!prev || RANK_ORDER[rank] > RANK_ORDER[prev]) {
      bestRanks[secKey] = rank;
    }
  }
  return {
    v: 1,
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
    credits: Math.max(a.credits, b.credits),
    bestScore: Math.max(a.bestScore, b.bestScore),
    bestDistance: Math.max(a.bestDistance, b.bestDistance),
    selectedShip: (unlockedShips.indexOf(newer.selectedShip) >= 0 ? newer.selectedShip : 'valkyrie') as ShipId,
    unlockedShips,
    unlockedSector: Math.max(a.unlockedSector, b.unlockedSector),
    clearedSectors,
    upgrades: {
      hull: Math.max(a.upgrades.hull, b.upgrades.hull),
      firepower: Math.max(a.upgrades.firepower, b.upgrades.firepower),
      overdrive: Math.max(a.upgrades.overdrive, b.upgrades.overdrive),
      magnet: Math.max(a.upgrades.magnet, b.upgrades.magnet),
      dash_cd: Math.max(a.upgrades.dash_cd, b.upgrades.dash_cd),
      graze_bonus: Math.max(a.upgrades.graze_bonus, b.upgrades.graze_bonus),
      crit_chance: Math.max(a.upgrades.crit_chance, b.upgrades.crit_chance),
    },
    language: newer.language,
    muted: a.muted,
    audio: normalizeAudio(a.audio),
    graphics: normalizeGraphics(a.graphics),
    bestRanks,
  };
}

export function createRunStats(save: unknown): RunStats {
  const st = parseSave(save);
  const ship = SHIP_CATALOG.find((s) => s.id === st.selectedShip) || SHIP_CATALOG[0];
  const b = ship.bonus;
  return {
    maxHp: Math.round(100 + b.maxHp + st.upgrades.hull * 20),
    shieldStart: b.shieldStart || 0,
    damage: Math.round(20 * b.damageMult * (1 + st.upgrades.firepower * 0.14)),
    fireRate: Number((5.2 * b.fireRateMult).toFixed(2)),
    cannons: 1 + (b.extraCannons || 0),
    lateralSpeed: Math.round(350 * b.speedMult),
    dashCooldown: Number((2.1 * b.dashCdMult * Math.max(0.55, 1 - st.upgrades.dash_cd * 0.07)).toFixed(2)),
    overdriveGainMult: Number((1 + st.upgrades.overdrive * 0.18).toFixed(2)),
    droneCount: 0,
    magnetMult: Number((1 + st.upgrades.magnet * 0.24).toFixed(2)),
    grazeMult: Number((1 + st.upgrades.graze_bonus * 0.22).toFixed(2)),
    critChance: Number((st.upgrades.crit_chance * 0.06).toFixed(2)),
    pierceLevel: 0,
    homingLevel: 0,
    chainArcLevel: 0,
    dashEmpLevel: 0,
  };
}

export function unlockOrEquipShip(save: unknown, shipId: string): {
  ok: boolean;
  save: SaveState;
  cost?: number;
  equippedOnly?: boolean;
} {
  const cur = parseSave(save);
  const ship = SHIP_CATALOG.find((s) => s.id === shipId);
  if (!ship) return { ok: false, save: cur };
  if (cur.unlockedShips.indexOf(ship.id) >= 0) {
    cur.selectedShip = ship.id;
    cur.updatedAt = Date.now();
    return { ok: true, save: cur, equippedOnly: true };
  }
  if (cur.credits < ship.cost) return { ok: false, save: cur };
  cur.credits -= ship.cost;
  cur.unlockedShips.push(ship.id);
  cur.selectedShip = ship.id;
  cur.updatedAt = Date.now();
  return { ok: true, save: cur, cost: ship.cost };
}

export function buyRunnerUpgrade(save: unknown, upgradeId: string): {
  ok: boolean;
  save: SaveState;
  cost?: number;
  newRank?: number;
} {
  const cur = parseSave(save);
  const def = RUNNER_UPGRADES.find((u) => u.id === upgradeId);
  if (!def) return { ok: false, save: cur };
  const rank = cur.upgrades[def.id] || 0;
  if (rank >= def.maxRank) return { ok: false, save: cur };
  const cost = def.costs[rank];
  if (cur.credits < cost) return { ok: false, save: cur };
  cur.credits -= cost;
  cur.upgrades[def.id] = rank + 1;
  cur.updatedAt = Date.now();
  return { ok: true, save: cur, cost, newRank: rank + 1 };
}

export function generateObstacleWave(spawnY: number, sectorIndex: number, rng?: () => number): ObstacleWave {
  const rand = rng || Math.random;
  const roll = rand();
  const hw = RUNNER_HALF_WIDTH;
  const sec = Math.max(1, sectorIndex || 1);

  if (roll < 0.27) {
    // Energy Laser Barrier with guaranteed passable lane (>= 98px wide)
    const gapWidth = Math.max(98, 128 - sec * 5);
    const margin = hw - gapWidth * 0.5 - 14;
    const gapCenter = (rand() * 2 - 1) * margin;
    return {
      kind: 'laser_gate',
      y: spawnY,
      gapCenter: Math.round(gapCenter),
      gapWidth: Math.round(gapWidth),
    };
  }
  if (roll < 0.35) {
    // Electrified hazardous corridor strip leaving 2 safe lanes
    const laneXs = [-112, 0, 112];
    const lane = Math.min(2, Math.floor(rand() * 3));
    return {
      kind: 'electric_lane',
      y: spawnY,
      laneX: laneXs[lane],
      width: 88,
      length: 240,
    };
  }
  if (roll < 0.59) {
    // Cluster of destructible proximity mines
    const count = Math.min(4, 2 + Math.floor(rand() * 2) + (sec >= 3 ? 1 : 0));
    const mines: ObstacleMine[] = [];
    for (let i = 0; i < count; i++) {
      const laneFrac = count === 1 ? 0 : ((i / (count - 1)) * 2 - 1) * 0.72;
      const jitter = (rand() * 2 - 1) * 24;
      const mx = Math.max(-hw + 32, Math.min(hw - 32, laneFrac * hw + jitter));
      mines.push({
        x: Math.round(mx),
        y: Math.round(spawnY - i * 32),
        radius: 17,
        hp: Math.round(28 + sec * 10),
      });
    }
    return { kind: 'plasma_mine_cluster', y: spawnY, mines };
  }
  if (roll < 0.67) {
    // Twin rail-mounted perimeter turrets
    const hp = Math.round(48 + sec * 15);
    return {
      kind: 'rail_turrets',
      y: spawnY,
      turrets: [
        { side: 'left', x: -hw + 14, y: Math.round(spawnY), hp },
        { side: 'right', x: hw - 14, y: Math.round(spawnY - 72), hp },
      ],
    };
  }
  if (roll < 0.85) {
    // 3-lane boulder barricade always leaving 1 clear lane
    const openLane = Math.floor(rand() * 3);
    const laneXs = [-112, 0, 112];
    const rocks: ObstacleRock[] = [];
    for (let l = 0; l < 3; l++) {
      if (l === openLane) continue;
      rocks.push({
        x: laneXs[l] + Math.round((rand() * 2 - 1) * 14),
        y: spawnY + Math.round((rand() * 2 - 1) * 16),
        radius: 25,
        hp: Math.round(44 + sec * 14),
        isExplosive: rand() < 0.38,
      });
    }
    return { kind: 'boulder_wall', y: spawnY, rocks };
  }
  // Turbo Boost Strip
  const padX = Math.round((rand() * 2 - 1) * (hw - 58));
  return {
    kind: 'boost_pad',
    x: padX,
    y: spawnY,
    width: 78,
    height: 112,
  };
}

let nextSquadIdCounter = 1;
export function generateSquadFormation(spawnY: number, sectorIndex: number, rng?: () => number): SquadFormationSpec {
  const rand = rng || Math.random;
  const hw = RUNNER_HALF_WIDTH;
  const sec = Math.max(1, sectorIndex || 1);
  const hpScale = getSectorConfig(sec).enemyHpScale;
  const squadId = nextSquadIdCounter++;
  const maxOffset = 94;
  const safeSpan = Math.max(18, hw - maxOffset - 28);
  const centerX = Math.round((rand() * 2 - 1) * safeSpan);
  const offsetXs = [0, -48, 48, -94, 94];
  const offsetYs = [0, -34, -34, -68, -68];
  const members: SquadMemberSpec[] = offsetXs.map((ox, idx) => {
    const isLeader = idx === 0;
    const isCarrier = isLeader && sec >= 2;
    const type: SquadMemberSpec['type'] = isCarrier ? 'carrier' : (isLeader ? 'gunship' : 'interceptor');
    const baseHp = isCarrier ? 105 : (isLeader ? 58 : 28);
    return {
      x: Math.max(-hw + 28, Math.min(hw - 28, centerX + ox)),
      y: Math.round(spawnY + offsetYs[idx]),
      offsetX: ox,
      offsetY: offsetYs[idx],
      type,
      hp: Math.round(baseHp * hpScale),
      radius: isCarrier ? 23 : (isLeader ? 18 : 15),
      color: isCarrier ? '#10B981' : (isLeader ? '#FB923C' : '#38BDF8'),
    };
  });
  return {
    squadId,
    pattern: 'v_chevron',
    centerX,
    spawnY,
    members,
  };
}

export function generateGatePair(stats?: Partial<RunStats> | null, rng?: () => number, lang?: string): GateChoice[] {
  const rand = rng || Math.random;
  const isEn = normalizeLanguage(lang) === 'en';
  const pool = TACTICAL_GATES.filter((g) => {
    if (g.id === 'extra_cannon' && stats && (stats.cannons || 1) >= 5) return false;
    if (g.id === 'wing_drone' && stats && (stats.droneCount || 0) >= 2) return false;
    if (g.id === 'piercing_laser' && stats && (stats.pierceLevel || 0) >= 3) return false;
    if (g.id === 'homing_missiles' && stats && (stats.homingLevel || 0) >= 3) return false;
    if (g.id === 'chain_arc' && stats && (stats.chainArcLevel || 0) >= 3) return false;
    if (g.id === 'dash_emp' && stats && (stats.dashEmpLevel || 0) >= 2) return false;
    return true;
  });
  const src = pool.length >= 2 ? pool : TACTICAL_GATES;
  const idxA = Math.floor(rand() * src.length);
  let idxB = Math.floor(rand() * (src.length - 1));
  if (idxB >= idxA) idxB += 1;
  const a = src[idxA];
  const b = src[idxB];
  return [
    {
      side: 'left',
      x: -RUNNER_HALF_WIDTH * 0.5,
      width: RUNNER_HALF_WIDTH - 12,
      rewardId: a.id,
      label: isEn ? a.labelEn : a.labelEs,
      sub: isEn ? a.subEn : a.subEs,
      color: a.color,
    },
    {
      side: 'right',
      x: RUNNER_HALF_WIDTH * 0.5,
      width: RUNNER_HALF_WIDTH - 12,
      rewardId: b.id,
      label: isEn ? b.labelEn : b.labelEs,
      sub: isEn ? b.subEn : b.subEs,
      color: b.color,
    },
  ];
}

export function applyGateReward(stats: RunStats, rewardId: string): GateRewardResult {
  const next: RunStats = { ...stats };
  const res: GateRewardResult = {
    applied: true,
    stats: next,
    shieldGain: 0,
    shieldPenalty: 0,
    healPct: 0,
    overdriveGain: 0,
  };
  if (rewardId === 'extra_cannon') {
    next.cannons = Math.min(5, (next.cannons || 1) + 1);
  } else if (rewardId === 'damage_up') {
    next.damage = Math.round((next.damage || 20) * 1.32);
  } else if (rewardId === 'fire_rate') {
    next.fireRate = Number(((next.fireRate || 5.2) * 1.25).toFixed(2));
  } else if (rewardId === 'shield_pack') {
    res.shieldGain = 45;
  } else if (rewardId === 'wing_drone') {
    next.droneCount = Math.min(2, (next.droneCount || 0) + 1);
  } else if (rewardId === 'hull_repair') {
    res.healPct = 0.4;
  } else if (rewardId === 'overdrive_pack') {
    res.overdriveGain = 65;
  } else if (rewardId === 'piercing_laser') {
    next.pierceLevel = Math.min(3, (next.pierceLevel || 0) + 1);
  } else if (rewardId === 'homing_missiles') {
    next.homingLevel = Math.min(3, (next.homingLevel || 0) + 1);
  } else if (rewardId === 'chain_arc') {
    next.chainArcLevel = Math.min(3, (next.chainArcLevel || 0) + 1);
  } else if (rewardId === 'dash_emp') {
    next.dashEmpLevel = Math.min(2, (next.dashEmpLevel || 0) + 1);
  } else if (rewardId === 'glass_cannon') {
    next.damage = Math.round((next.damage || 20) * 1.6);
    res.shieldPenalty = 20;
  } else {
    res.applied = false;
  }
  return res;
}

export function getBossPhase(hp: number, maxHp: number): number {
  if (!maxHp || maxHp <= 0) return 1;
  return hp / maxHp <= 0.5 ? 2 : 1;
}

export function addOverdriveCharge(currentCharge: number, rawGain: number, mult?: number): {
  charge: number;
  ready: boolean;
} {
  const gain = Math.max(0, rawGain || 0) * Math.max(0.5, mult || 1);
  const next = Math.min(100, Math.max(0, (currentCharge || 0) + gain));
  return {
    charge: Number(next.toFixed(2)),
    ready: next >= 100,
  };
}

export function consumeOverdrive(currentCharge: number): { activated: boolean; charge: number } {
  if ((currentCharge || 0) < 100) {
    return { activated: false, charge: currentCharge || 0 };
  }
  return { activated: true, charge: 0 };
}

export function registerComboKill(combo?: ComboState | null): ComboState {
  const count = (combo ? combo.count : 0) + 1;
  const multiplier = Math.min(5, 1 + Math.floor(count / 4));
  return {
    count,
    timer: 3.4,
    multiplier,
    maxCombo: Math.max(combo ? combo.maxCombo : 0, count),
  };
}

export function stepCombo(combo: ComboState | null | undefined, dt: number): ComboState {
  if (!combo || combo.count <= 0) {
    return { count: 0, timer: 0, multiplier: 1, maxCombo: combo ? combo.maxCombo : 0 };
  }
  const nextTimer = combo.timer - dt;
  if (nextTimer <= 0) {
    return { count: 0, timer: 0, multiplier: 1, maxCombo: combo.maxCombo || 0 };
  }
  return { count: combo.count, timer: nextTimer, multiplier: combo.multiplier, maxCombo: combo.maxCombo || 0 };
}

export function calculateRunCredits(info: {
  distance: number;
  kills: number;
  sectorIndex: number;
  victory: boolean;
}): number {
  const dist = Math.max(0, info.distance || 0);
  const kills = Math.max(0, info.kills || 0);
  const sector = Math.max(1, info.sectorIndex || 1);
  const base = Math.floor(dist / 90) + kills * 2 + (info.victory ? 120 + sector * 45 : 0);
  return Math.max(10, Math.round(base));
}

export function evaluateMissionGrade(info: MissionGradeInput): MissionGradeResult {
  const sec = Math.max(1, info.sectorIndex || 1);
  const aceDone = Boolean(info.victory || info.kills >= 40);
  const grazeDone = info.grazes >= 6;
  const comboDone = info.maxCombo >= 12;
  const cleanDone = info.damageTaken <= 35 && info.distance >= 1800;

  const objectives: MissionObjectiveResult[] = [
    { id: 'ace_pilot', done: aceDone, labelEs: 'Victoria o 40+ bajas', labelEn: 'Victory or 40+ kills' },
    { id: 'phantom_graze', done: grazeDone, labelEs: '6+ Roces tácticos', labelEn: '6+ Tactical Grazes' },
    { id: 'combo_master', done: comboDone, labelEs: 'Combo máximo 12+', labelEn: '12+ Max Combo' },
    { id: 'clean_hull', done: cleanDone, labelEs: 'Daño recibido <= 35', labelEn: 'Damage taken <= 35' },
  ];

  const objScore = objectives.reduce((acc, o) => acc + (o.done ? 15 : 0), 0);
  const squadScore = Math.min(15, Math.max(0, info.squadsCleared) * 5);
  const scorePoints = (info.victory ? 45 : Math.min(25, Math.floor(info.distance / 500))) + objScore + squadScore;

  let rank: MissionRank = 'C';
  let bonusCredits = 10 + sec * 5;
  if (scorePoints >= 90) {
    rank = 'S';
    bonusCredits = 120 + sec * 25;
  } else if (scorePoints >= 65) {
    rank = 'A';
    bonusCredits = 65 + sec * 15;
  } else if (scorePoints >= 35) {
    rank = 'B';
    bonusCredits = 30 + sec * 10;
  }

  return {
    rank,
    scorePoints,
    bonusCredits,
    objectives,
  };
}

export function projectRunner3P(
  worldX: number,
  worldY: number,
  elevZ: number,
  cam: { x?: number; playerY?: number } | null | undefined,
  viewW?: number,
  viewH?: number
): ProjectedPoint3P {
  const vw = viewW || 390;
  const vh = viewH || 844;
  const horizonY = vh * 0.285;
  const playerScreenY = vh * 0.755;
  const groundDrop = playerScreenY - horizonY;
  const camBehind = 225;
  const camPlayerY = cam && typeof cam.playerY === 'number' ? cam.playerY : 0;
  const camX = cam && typeof cam.x === 'number' ? cam.x : 0;
  const dz = camPlayerY - worldY; // > 0 ahead, 0 at player plane, < 0 behind
  const depth = dz + camBehind;
  const visible = depth > 52 && dz < 1450;
  const scale = camBehind / Math.max(52, depth);
  const relX = worldX - camX;
  const sx = vw * 0.5 + relX * scale * 0.94;
  const groundY = horizonY + groundDrop * scale;
  const sy = groundY - (elevZ || 0) * scale;
  return {
    sx,
    sy,
    groundY,
    scale,
    dz,
    depth,
    visible,
    horizonY,
  };
}

export const NeonRunLogic = {
  STORAGE_KEY,
  RUNNER_HALF_WIDTH,
  SECTOR_CATALOG,
  SHIP_CATALOG,
  RUNNER_UPGRADES,
  TACTICAL_GATES,
  createSeededRng,
  normalizeLanguage,
  getSectorConfig,
  getStageTargetDistance,
  computeRunProgress,
  normalizeGraphics,
  normalizeAudio,
  createDefaultSave,
  parseSave,
  mergeCloudSave,
  createRunStats,
  unlockOrEquipShip,
  buyRunnerUpgrade,
  generateObstacleWave,
  generateSquadFormation,
  generateGatePair,
  applyGateReward,
  getBossPhase,
  addOverdriveCharge,
  consumeOverdrive,
  registerComboKill,
  stepCombo,
  calculateRunCredits,
  evaluateMissionGrade,
  projectRunner3P,
};

if (typeof globalThis !== 'undefined') {
  (globalThis as Record<string, unknown>).NeonRunLogic = NeonRunLogic;
}
