import test from 'node:test';
import assert from 'node:assert/strict';
import { SECTOR_CATALOG } from './logic.ts';
import {
  BOSS_PROFILES,
  createBossInstance,
  isBossProjectileBlockedByShield,
  stepBossAI,
} from './bosses.ts';

test('All 5 sector bosses define distinct combat patterns and instantiate cleanly', () => {
  const seenPatterns = new Set<string>();
  for (const sec of SECTOR_CATALOG) {
    const profile = BOSS_PROFILES[sec.id];
    assert.ok(profile, `Missing boss profile for sector ${sec.id}`);
    seenPatterns.add(profile.pattern);

    const inst = createBossInstance(sec, 1, -9000);
    assert.equal(inst.name, sec.bossName);
    assert.equal(inst.sectorId, sec.id);
    assert.equal(inst.pattern, profile.pattern);
    assert.equal(inst.phase, 1);
    assert.ok(inst.hp > 1000);
    assert.equal(inst.dead, false);
  }
  assert.equal(seenPatterns.size, 5, 'Every sector must have its own distinct boss pattern');
});

test('Aether Titan rotating orbital shields block unpierced bolts at shield angles and allow piercing shots', () => {
  const aetherSec = SECTOR_CATALOG.find((s) => s.id === 'aether')!;
  const boss = createBossInstance(aetherSec, 1, -10000);
  boss.x = 0;
  boss.y = -10300;
  boss.shieldAngle = Math.PI / 2; // straight down toward approaching bolts

  // Bolt approaching straight from below (angle +PI/2 relative to boss) is blocked if pierceLevel === 0
  assert.equal(isBossProjectileBlockedByShield(boss, 0, boss.y + 50, 0), true);

  // Bolt approaching from wide side window (angle ~0, 90 deg from shieldAngle PI/2) bypasses shield cleanly
  assert.equal(isBossProjectileBlockedByShield(boss, boss.x + 50, boss.y, 0), false);

  // Piercing Laser always cuts directly through frontal orbital shield plates
  assert.equal(isBossProjectileBlockedByShield(boss, 0, boss.y + 50, 1), false);
});

test('stepBossAI drives distinct mechanics (Valyrie ricochets, Foundry mortar mines, Zenith phase-2 escorts)', () => {
  // S2 Crystal Valkyrie spawns ricochet prism shards with bounces = 1
  const valk = createBossInstance(SECTOR_CATALOG[1], 1, -5000);
  valk.shootTimer = 0.01;
  const valkBullets: Array<{ bounces?: number }> = [];
  stepBossAI(
    valk,
    {
      playerX: 0,
      playerY: -5000,
      elapsedTime: 1.0,
      timeScale: 1.0,
      spawnBullet: (b) => valkBullets.push(b),
      spawnMine: () => {},
      spawnEscort: () => {},
      damagePlayer: () => {},
      addShake: () => {},
      playSfx: () => {},
    },
    0.03
  );
  assert.ok(valkBullets.length >= 2);
  assert.equal(valkBullets[0].bounces, 1);

  // S3 Forge Colossus drops magma mortar mines
  const forge = createBossInstance(SECTOR_CATALOG[2], 1, -5000);
  forge.mortarTimer = 0.01;
  let spawnedMines = 0;
  stepBossAI(
    forge,
    {
      playerX: 25,
      playerY: -5000,
      elapsedTime: 2.0,
      timeScale: 1.0,
      spawnBullet: () => {},
      spawnMine: () => {
        spawnedMines++;
      },
      spawnEscort: () => {},
      damagePlayer: () => {},
      addShake: () => {},
      playSfx: () => {},
    },
    0.03
  );
  assert.equal(spawnedMines, 1);

  // S5 Apex Sovereign summons twin escorts on Phase 2 and fires dual lane beams
  const zenith = createBossInstance(SECTOR_CATALOG[4], 1, -5000);
  zenith.phase = 2;
  zenith.beamTimer = 0.01;
  let escorts = 0;
  stepBossAI(
    zenith,
    {
      playerX: 40,
      playerY: -5000,
      elapsedTime: 3.0,
      timeScale: 1.0,
      spawnBullet: () => {},
      spawnMine: () => {},
      spawnEscort: () => {
        escorts++;
      },
      damagePlayer: () => {},
      addShake: () => {},
      playSfx: () => {},
    },
    0.03
  );
  assert.equal(escorts, 2);
  assert.equal(zenith.beamState, 'telegraph');
  assert.ok(zenith.beamLaneX2 < 900, 'Apex Sovereign prepares twin parallel beam corridors');
});
