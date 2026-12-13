// ============================================================================
// NEON RUN SURVIVOR — DISTINCT SECTOR BOSS PROFILES, AI PATTERNS & RENDERING
// ============================================================================

import { RUNNER_HALF_WIDTH, type ProjectedPoint3P, type SectorConfig, type SectorId } from './logic.ts';
import type { SfxKind } from './audio.ts';

export type BossPatternId =
  | 'helios_warden'
  | 'crystal_valkyrie'
  | 'forge_colossus'
  | 'aether_titan'
  | 'apex_sovereign';

export interface BossProfile {
  sectorId: SectorId;
  pattern: BossPatternId;
  hpMult: number;
  primaryColor: string;
  secondaryColor: string;
  phase2Color: string;
  hullDark: string;
  hullMid: string;
  coreColor: string;
  swayFreqP1: number;
  swayFreqP2: number;
}

export interface BossInstance {
  name: string;
  sectorId: SectorId;
  pattern: BossPatternId;
  profile: BossProfile;
  x: number;
  y: number;
  targetDz: number;
  hp: number;
  maxHp: number;
  radius: number;
  phase: 1 | 2;
  hitFlash: number;
  shootTimer: number;
  beamState: 'idle' | 'telegraph' | 'fire';
  beamTimer: number;
  beamLaneX: number;
  beamLaneX2: number;
  mortarTimer: number;
  shieldAngle: number;
  shieldSpeed: number;
  escortSpawnedP2: boolean;
  spiralSeed: number;
  dead: boolean;
}

export interface BossBulletSpawn {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  color: string;
  bounces?: number;
}

export interface BossMineSpawn {
  x: number;
  y: number;
  radius: number;
  hp: number;
  vx: number;
  vy: number;
}

export interface BossStepCallbacks {
  playerX: number;
  playerY: number;
  elapsedTime: number;
  timeScale: number;
  spawnBullet(b: BossBulletSpawn): void;
  spawnMine(m: BossMineSpawn): void;
  spawnEscort(x: number, y: number): void;
  damagePlayer(amount: number): void;
  addShake(trauma: number): void;
  playSfx(kind: SfxKind): void;
}

export interface BossGlCollector {
  pushOccluderCircle(x: number, y: number, r: number): void;
  pushEmissiveDisc(x: number, y: number, rx: number, ry: number, color: string, intensity: number, soft?: number): void;
  pushEmissiveSegment(x1: number, y1: number, x2: number, y2: number, width: number, color: string, intensity: number): void;
}

export const BOSS_PROFILES: Record<SectorId, BossProfile> = {
  helios: {
    sectorId: 'helios',
    pattern: 'helios_warden',
    hpMult: 1.0,
    primaryColor: '#FFB703',
    secondaryColor: '#FF5722',
    phase2Color: '#EF4444',
    hullDark: '#1E1A24',
    hullMid: '#2D2434',
    coreColor: '#FFB703',
    swayFreqP1: 0.95,
    swayFreqP2: 1.55,
  },
  valkyrie: {
    sectorId: 'valkyrie',
    pattern: 'crystal_valkyrie',
    hpMult: 1.08,
    primaryColor: '#5EEAD4',
    secondaryColor: '#10B981',
    phase2Color: '#2CE6C1',
    hullDark: '#12222A',
    hullMid: '#1C3542',
    coreColor: '#5EEAD4',
    swayFreqP1: 1.25,
    swayFreqP2: 1.95,
  },
  foundry: {
    sectorId: 'foundry',
    pattern: 'forge_colossus',
    hpMult: 1.18,
    primaryColor: '#F59E0B',
    secondaryColor: '#DC2626',
    phase2Color: '#FF4D5A',
    hullDark: '#231618',
    hullMid: '#3A2123',
    coreColor: '#F59E0B',
    swayFreqP1: 0.72,
    swayFreqP2: 1.18,
  },
  aether: {
    sectorId: 'aether',
    pattern: 'aether_titan',
    hpMult: 1.28,
    primaryColor: '#38BDF8',
    secondaryColor: '#FDBA74',
    phase2Color: '#A78BFA',
    hullDark: '#151E30',
    hullMid: '#24324D',
    coreColor: '#38BDF8',
    swayFreqP1: 0.85,
    swayFreqP2: 1.38,
  },
  zenith: {
    sectorId: 'zenith',
    pattern: 'apex_sovereign',
    hpMult: 1.42,
    primaryColor: '#FBBF24',
    secondaryColor: '#F59E0B',
    phase2Color: '#EF4444',
    hullDark: '#15141C',
    hullMid: '#29242E',
    coreColor: '#FEF08A',
    swayFreqP1: 1.05,
    swayFreqP2: 1.72,
  },
};

export function getBossProfile(sectorId: SectorId): BossProfile {
  return BOSS_PROFILES[sectorId] || BOSS_PROFILES.helios;
}

export function createBossInstance(sector: SectorConfig, loopScale: number, playerY: number): BossInstance {
  const profile = getBossProfile(sector.id);
  const maxHp = Math.round(1450 * sector.enemyHpScale * profile.hpMult * Math.max(1, loopScale));
  return {
    name: sector.bossName,
    sectorId: sector.id,
    pattern: profile.pattern,
    profile,
    x: 0,
    y: playerY - 560,
    targetDz: 310,
    hp: maxHp,
    maxHp,
    radius: profile.pattern === 'forge_colossus' || profile.pattern === 'apex_sovereign' ? 54 : 50,
    phase: 1,
    hitFlash: 0,
    shootTimer: 1.35,
    beamState: 'idle',
    beamTimer: 3.1,
    beamLaneX: 0,
    beamLaneX2: 0,
    mortarTimer: 2.3,
    shieldAngle: 0,
    shieldSpeed: 1.55,
    escortSpawnedP2: false,
    spiralSeed: 0,
    dead: false,
  };
}

function angularDiff(a: number, b: number): number {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

/**
 * Checks whether a player projectile hits Aether Titan's rotating orbital hard-light shields.
 * Piercing lasers (`pierceLevel > 0`) bypass the shield cleanly.
 */
export function isBossProjectileBlockedByShield(
  boss: Pick<BossInstance, 'pattern' | 'x' | 'y' | 'shieldAngle' | 'dead'>,
  projX: number,
  projY: number,
  pierceLevel: number
): boolean {
  if (boss.dead || boss.pattern !== 'aether_titan' || pierceLevel > 0) return false;
  // Projectiles approach from below; only guard frontal/flank arcs when shield is active
  const incomingAngle = Math.atan2(projY - boss.y, projX - boss.x);
  const halfArc = 0.56; // ~64 deg shield plate each side, leaving wide 116 deg flanking windows
  return (
    angularDiff(incomingAngle, boss.shieldAngle) < halfArc ||
    angularDiff(incomingAngle, boss.shieldAngle + Math.PI) < halfArc
  );
}

export function stepBossAI(boss: BossInstance, cb: BossStepCallbacks, dt: number): void {
  if (boss.dead) return;
  const effDt = dt * Math.max(0.25, cb.timeScale);
  boss.hitFlash = Math.max(0, boss.hitFlash - dt);

  const targetY = cb.playerY - boss.targetDz;
  boss.y += (targetY - boss.y) * Math.min(1, effDt * 4.5);

  const swaySpeed = boss.phase === 2 ? boss.profile.swayFreqP2 : boss.profile.swayFreqP1;
  const span = boss.pattern === 'crystal_valkyrie' ? RUNNER_HALF_WIDTH - 48 : RUNNER_HALF_WIDTH - 56;
  boss.x = Math.sin(cb.elapsedTime * swaySpeed) * span;

  if (boss.pattern === 'aether_titan') {
    boss.shieldAngle += (boss.phase === 2 ? 2.2 : boss.shieldSpeed) * effDt;
  }

  // Zenith Sovereign summons 2 escort interceptors upon entering Phase 2
  if (boss.pattern === 'apex_sovereign' && boss.phase === 2 && !boss.escortSpawnedP2) {
    boss.escortSpawnedP2 = true;
    cb.spawnEscort(Math.max(-RUNNER_HALF_WIDTH + 32, boss.x - 90), boss.y + 42);
    cb.spawnEscort(Math.min(RUNNER_HALF_WIDTH - 32, boss.x + 90), boss.y + 42);
    cb.playSfx('boss');
  }

  // Primary Attack Cadence per Sector Boss
  boss.shootTimer -= effDt;
  if (boss.shootTimer <= 0) {
    const bulletCol = boss.phase === 2 ? boss.profile.phase2Color : boss.profile.primaryColor;
    if (boss.pattern === 'crystal_valkyrie') {
      // Ricochet Crystal Prism Shards bouncing off skyway guardrails
      const shards = boss.phase === 2 ? 4 : 2;
      for (let s = 0; s < shards; s++) {
        const side = s % 2 === 0 ? -1 : 1;
        const spreadAngle = Math.PI / 2 + side * (0.42 + Math.floor(s / 2) * 0.22);
        cb.spawnBullet({
          x: boss.x + side * 26,
          y: boss.y + 22,
          vx: Math.cos(spreadAngle) * 285,
          vy: Math.sin(spreadAngle) * 265,
          radius: 7.5,
          color: bulletCol,
          bounces: 1,
        });
      }
      boss.shootTimer = boss.phase === 2 ? 1.25 : 1.7;
    } else if (boss.pattern === 'forge_colossus') {
      // Heavy Twin Furnace Ember Burst
      const count = boss.phase === 2 ? 6 : 4;
      for (let i = 0; i < count; i++) {
        const frac = (i - (count - 1) * 0.5) * 0.2;
        const ang = Math.PI / 2 + frac;
        cb.spawnBullet({
          x: boss.x + (i % 2 === 0 ? -24 : 24),
          y: boss.y + 28,
          vx: Math.cos(ang) * 235,
          vy: Math.sin(ang) * 245,
          radius: 8,
          color: bulletCol,
        });
      }
      boss.shootTimer = boss.phase === 2 ? 1.45 : 1.95;
    } else if (boss.pattern === 'aether_titan') {
      // Targeted Aimed Lightning Salvo
      const aimed = Math.atan2(cb.playerY - boss.y, cb.playerX - boss.x);
      const count = boss.phase === 2 ? 5 : 3;
      for (let i = 0; i < count; i++) {
        const ang = aimed + (i - (count - 1) * 0.5) * 0.19;
        cb.spawnBullet({
          x: boss.x,
          y: boss.y + 24,
          vx: Math.cos(ang) * 280,
          vy: Math.sin(ang) * 280,
          radius: 7,
          color: bulletCol,
        });
      }
      boss.shootTimer = boss.phase === 2 ? 1.18 : 1.62;
    } else if (boss.pattern === 'apex_sovereign') {
      // Sovereign Spiral Sovereign Orb Volley
      boss.spiralSeed += 0.45;
      const orbs = boss.phase === 2 ? 7 : 5;
      const swayAng = Math.sin(boss.spiralSeed) * 0.22;
      for (let i = 0; i < orbs; i++) {
        const ang = Math.PI / 2 + swayAng + (i - (orbs - 1) * 0.5) * 0.2;
        cb.spawnBullet({
          x: boss.x + (i - (orbs - 1) * 0.5) * 16,
          y: boss.y + 26,
          vx: Math.cos(ang) * 270,
          vy: Math.sin(ang) * 270,
          radius: 7.5,
          color: bulletCol,
        });
      }
      boss.shootTimer = boss.phase === 2 ? 1.05 : 1.5;
    } else {
      // Helios Warden (classic fan plasma volley)
      const volley = boss.phase === 2 ? 5 : 3;
      for (let v = 0; v < volley; v++) {
        const frac = (v - (volley - 1) * 0.5) * 0.24;
        const ang = Math.PI / 2 + frac;
        cb.spawnBullet({
          x: boss.x + frac * 70,
          y: boss.y + 26,
          vx: Math.cos(ang) * 260,
          vy: Math.sin(ang) * 260,
          radius: 7.5,
          color: bulletCol,
        });
      }
      boss.shootTimer = boss.phase === 2 ? 1.25 : 1.75;
    }
  }

  // Forge Colossus Mortar Mines drop
  if (boss.pattern === 'forge_colossus') {
    boss.mortarTimer -= effDt;
    if (boss.mortarTimer <= 0) {
      const dropX = Math.max(-RUNNER_HALF_WIDTH + 34, Math.min(RUNNER_HALF_WIDTH - 34, cb.playerX + (Math.random() - 0.5) * 90));
      cb.spawnMine({
        x: dropX,
        y: boss.y + 42,
        radius: 17,
        hp: boss.phase === 2 ? 52 : 38,
        vx: (dropX - boss.x) * 0.18,
        vy: 150,
      });
      boss.mortarTimer = boss.phase === 2 ? 1.55 : 2.25;
    }
  }

  // Lane Beam / Strike Mechanics
  boss.beamTimer -= effDt;
  if (boss.beamState === 'idle' && boss.beamTimer <= 0) {
    boss.beamState = 'telegraph';
    boss.beamLaneX = cb.playerX;
    if (boss.pattern === 'forge_colossus' || boss.pattern === 'apex_sovereign') {
      const sep = boss.pattern === 'apex_sovereign' ? 128 : 112;
      boss.beamLaneX2 = cb.playerX > 0 ? cb.playerX - sep : cb.playerX + sep;
    } else {
      boss.beamLaneX2 = 9999;
    }
    boss.beamTimer = boss.pattern === 'aether_titan' ? 0.72 : 0.85;
  } else if (boss.beamState === 'telegraph' && boss.beamTimer <= 0) {
    boss.beamState = 'fire';
    boss.beamTimer = boss.pattern === 'apex_sovereign' ? 1.05 : 0.92;
    cb.addShake(0.35);
    cb.playSfx('boss');
  } else if (boss.beamState === 'fire') {
    if (boss.pattern === 'apex_sovereign' && boss.phase === 2) {
      boss.beamLaneX += Math.sin(cb.elapsedTime * 3.1) * 58 * effDt;
      boss.beamLaneX2 -= Math.sin(cb.elapsedTime * 3.1) * 58 * effDt;
    }
    const hitPrimary = Math.abs(cb.playerX - boss.beamLaneX) < 34;
    const hitSecondary = boss.beamLaneX2 < 900 && Math.abs(cb.playerX - boss.beamLaneX2) < 34;
    if (hitPrimary || hitSecondary) {
      cb.damagePlayer(18);
    }
    if (boss.beamTimer <= 0) {
      boss.beamState = 'idle';
      boss.beamTimer = boss.phase === 2 ? 2.3 : 3.4;
    }
  }
}

export function drawBossEntity(
  ctx: CanvasRenderingContext2D,
  boss: BossInstance,
  p: ProjectedPoint3P,
  elapsedTime: number,
  glPipeline: BossGlCollector | null,
  frameGlActive: boolean,
  shakeX: number,
  shakeY: number
): void {
  const sc = p.scale * 1.65;
  const prof = boss.profile;
  const coreCol = boss.phase === 2 ? prof.phase2Color : prof.primaryColor;

  ctx.save();
  ctx.fillStyle = boss.phase === 2 ? 'rgba(239, 68, 68, 0.32)' : 'rgba(255, 183, 3, 0.22)';
  ctx.beginPath();
  ctx.ellipse(p.sx, p.groundY, boss.radius * sc * 1.25, boss.radius * sc * 0.42, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.translate(p.sx, p.sy);
  ctx.scale(sc, sc);
  ctx.fillStyle = boss.hitFlash > 0 ? '#FFFFFF' : prof.hullDark;
  ctx.strokeStyle = coreCol;
  ctx.lineWidth = 2.8;

  if (boss.pattern === 'crystal_valkyrie') {
    // Sleek faceted emerald prism interceptor
    ctx.beginPath();
    ctx.moveTo(0, 38);
    ctx.lineTo(-22, 12);
    ctx.lineTo(-60, -14);
    ctx.lineTo(-34, -34);
    ctx.lineTo(0, -40);
    ctx.lineTo(34, -34);
    ctx.lineTo(60, -14);
    ctx.lineTo(22, 12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (boss.hitFlash <= 0) {
      ctx.fillStyle = prof.hullMid;
      ctx.beginPath();
      ctx.moveTo(0, 26);
      ctx.lineTo(-16, 4);
      ctx.lineTo(0, -24);
      ctx.lineTo(16, 4);
      ctx.closePath();
      ctx.fill();

      // Floating wing prism crystals
      ctx.strokeStyle = prof.secondaryColor;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(-42, -16); ctx.lineTo(-50, 6);
      ctx.moveTo(42, -16); ctx.lineTo(50, 6);
      ctx.stroke();
    }
  } else if (boss.pattern === 'forge_colossus') {
    // Wide armored dual-furnace industrial siege dreadnought
    ctx.beginPath();
    ctx.moveTo(-18, 34);
    ctx.lineTo(-54, 18);
    ctx.lineTo(-62, -18);
    ctx.lineTo(-36, -34);
    ctx.lineTo(36, -34);
    ctx.lineTo(62, -18);
    ctx.lineTo(54, 18);
    ctx.lineTo(18, 34);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (boss.hitFlash <= 0) {
      ctx.fillStyle = prof.hullMid;
      ctx.fillRect(-44, -22, 88, 34);
      // Twin glowing furnace vents
      ctx.fillStyle = prof.secondaryColor;
      ctx.beginPath();
      ctx.arc(-30, -2, 8, 0, Math.PI * 2);
      ctx.arc(30, -2, 8, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (boss.pattern === 'aether_titan') {
    // Octagonal orbital carrier with rotating hard-light shield arcs
    ctx.beginPath();
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
      const rx = Math.cos(a) * 48;
      const ry = Math.sin(a) * 34;
      if (k === 0) ctx.moveTo(rx, ry);
      else ctx.lineTo(rx, ry);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (boss.hitFlash <= 0) {
      ctx.fillStyle = prof.hullMid;
      ctx.beginPath();
      ctx.ellipse(0, 0, 26, 18, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Rotating Hard-Light Orbital Shield Arcs
    const shieldR = 62;
    ctx.strokeStyle = boss.phase === 2 ? '#A78BFA' : '#38BDF8';
    ctx.lineWidth = 4.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, 0, shieldR, boss.shieldAngle - 0.56, boss.shieldAngle + 0.56);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, shieldR, boss.shieldAngle + Math.PI - 0.56, boss.shieldAngle + Math.PI + 0.56);
    ctx.stroke();
  } else if (boss.pattern === 'apex_sovereign') {
    // Imperial obsidian-gold swept flagship
    ctx.beginPath();
    ctx.moveTo(0, 42);
    ctx.lineTo(-22, 16);
    ctx.lineTo(-66, 2);
    ctx.lineTo(-48, -32);
    ctx.lineTo(-16, -24);
    ctx.lineTo(0, -40);
    ctx.lineTo(16, -24);
    ctx.lineTo(48, -32);
    ctx.lineTo(66, 2);
    ctx.lineTo(22, 16);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (boss.hitFlash <= 0) {
      ctx.fillStyle = prof.hullMid;
      ctx.beginPath();
      ctx.moveTo(0, 28);
      ctx.lineTo(-24, -8);
      ctx.lineTo(0, -26);
      ctx.lineTo(24, -8);
      ctx.closePath();
      ctx.fill();

      // Golden imperial wing chevrons
      ctx.strokeStyle = '#FBBF24';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(-48, -10); ctx.lineTo(-28, 6);
      ctx.moveTo(48, -10); ctx.lineTo(28, 6);
      ctx.stroke();
    }
  } else {
    // S1 Helios Warden armored dreadnought
    ctx.beginPath();
    ctx.moveTo(0, 34);
    ctx.lineTo(-26, 18);
    ctx.lineTo(-56, -6);
    ctx.lineTo(-42, -30);
    ctx.lineTo(-14, -22);
    ctx.lineTo(0, -34);
    ctx.lineTo(14, -22);
    ctx.lineTo(42, -30);
    ctx.lineTo(56, -6);
    ctx.lineTo(26, 18);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (boss.hitFlash <= 0) {
      ctx.fillStyle = prof.hullMid;
      ctx.beginPath();
      ctx.moveTo(0, 22);
      ctx.lineTo(-18, 10);
      ctx.lineTo(-22, -14);
      ctx.lineTo(0, -22);
      ctx.lineTo(22, -14);
      ctx.lineTo(18, 10);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = coreCol;
      ctx.beginPath();
      ctx.arc(-36, -12, 4.2, 0, Math.PI * 2);
      ctx.arc(36, -12, 4.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Pulsing Reactor Core
  ctx.fillStyle = coreCol;
  ctx.beginPath();
  ctx.arc(0, 2, 11 + Math.sin(elapsedTime * 10) * 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#FFFDF5';
  ctx.beginPath();
  ctx.arc(0, 2, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  if (frameGlActive && glPipeline) {
    glPipeline.pushOccluderCircle(p.sx + shakeX, p.sy + shakeY, 34 * sc);
    glPipeline.pushEmissiveDisc(
      p.sx + shakeX,
      p.sy + 2 * sc + shakeY,
      44 * sc,
      38 * sc,
      coreCol,
      boss.phase === 2 ? 5.2 : 4.2,
      0
    );
  }
}
