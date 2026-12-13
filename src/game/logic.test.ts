import test from 'node:test';
import assert from 'node:assert/strict';
import { NeonRunLogic as Logic } from './logic.ts';

test('Sectors define 5 distinct aerospace palettes and scale stage target distance to Boss', () => {
  assert.equal(Logic.SECTOR_CATALOG.length, 5);
  const horizons = new Set(Logic.SECTOR_CATALOG.map((s) => s.skyHor));
  assert.equal(horizons.size, 5, 'Each sector must have a distinct atmospheric horizon palette');

  const d1 = Logic.getStageTargetDistance('campaign', 1);
  const d5 = Logic.getStageTargetDistance('campaign', 5);
  assert.ok(d5 > d1);

  const p0 = Logic.computeRunProgress(0, d1);
  assert.equal(p0.pct, 0);
  assert.equal(p0.bossReady, false);

  const pMid = Logic.computeRunProgress(d1 * 0.5, d1);
  assert.equal(pMid.pct, 50);
  assert.equal(pMid.bossReady, false);

  const pBoss = Logic.computeRunProgress(d1 + 100, d1);
  assert.equal(pBoss.pct, 100);
  assert.equal(pBoss.remaining, 0);
  assert.equal(pBoss.bossReady, true);
});

test('projectRunner3P computes 3rd-person perspective convergence, elevation, and clip bounds', () => {
  const cam = { x: 0, playerY: -500 };
  const vw = 390;
  const vh = 844;

  const atPlayer = Logic.projectRunner3P(0, -500, 0, cam, vw, vh);
  assert.equal(atPlayer.visible, true);
  assert.equal(atPlayer.scale, 1);
  assert.equal(atPlayer.sx, vw * 0.5);
  assert.equal(atPlayer.sy, atPlayer.groundY);

  const elevated = Logic.projectRunner3P(0, -500, 26, cam, vw, vh);
  assert.ok(elevated.sy < elevated.groundY);
  assert.ok(Math.abs(elevated.groundY - elevated.sy - 26) < 0.001);

  const nearRight = Logic.projectRunner3P(176, -500, 0, cam, vw, vh);
  const farRight = Logic.projectRunner3P(176, -1000, 0, cam, vw, vh);
  assert.equal(farRight.visible, true);
  assert.ok(farRight.scale < nearRight.scale && farRight.scale > 0);
  assert.ok(farRight.sx > vw * 0.5 && farRight.sx < nearRight.sx);
  assert.ok(farRight.groundY > farRight.horizonY && farRight.groundY < nearRight.groundY);

  assert.equal(Logic.projectRunner3P(0, -290, 0, cam, vw, vh).visible, false);
  assert.equal(Logic.projectRunner3P(0, -2200, 0, cam, vw, vh).visible, false);
});

test('generateObstacleWave keeps all 6 hazard types inside skyway bounds and leaves passable lanes', () => {
  const hw = Logic.RUNNER_HALF_WIDTH;

  const laser = Logic.generateObstacleWave(-800, 3, () => 0.12);
  assert.equal(laser.kind, 'laser_gate');
  assert.ok((laser.gapWidth || 0) >= 98, 'Laser barrier gap must remain comfortably passable');
  assert.ok(Math.abs(laser.gapCenter || 0) + (laser.gapWidth || 0) * 0.5 <= hw);

  const eLane = Logic.generateObstacleWave(-950, 2, () => 0.3);
  assert.equal(eLane.kind, 'electric_lane');
  assert.ok(Math.abs(eLane.laneX || 0) + (eLane.width || 0) * 0.5 <= hw);

  const mines = Logic.generateObstacleWave(-1100, 2, () => 0.45);
  assert.equal(mines.kind, 'plasma_mine_cluster');
  assert.ok((mines.mines?.length || 0) >= 2);
  for (const m of mines.mines || []) {
    assert.ok(Math.abs(m.x) <= hw - 24);
  }

  const turrets = Logic.generateObstacleWave(-1250, 3, () => 0.62);
  assert.equal(turrets.kind, 'rail_turrets');
  assert.equal(turrets.turrets?.length, 2);
  for (const t of turrets.turrets || []) {
    assert.ok(Math.abs(t.x) <= hw);
  }

  const wall = Logic.generateObstacleWave(-1400, 1, () => 0.72);
  assert.equal(wall.kind, 'boulder_wall');
  assert.equal(wall.rocks?.length, 2, 'Boulder wall always leaves 1 open lane out of 3');

  const pad = Logic.generateObstacleWave(-1700, 1, () => 0.92);
  assert.equal(pad.kind, 'boost_pad');
  assert.ok((pad.width || 0) >= 70);
});

test('generateSquadFormation creates a balanced 5-ship chevron V inside skyway bounds', () => {
  const hw = Logic.RUNNER_HALF_WIDTH;
  const squad = Logic.generateSquadFormation(-900, 3, Logic.createSeededRng(42));
  assert.equal(squad.pattern, 'v_chevron');
  assert.equal(squad.members.length, 5);
  for (const m of squad.members) {
    assert.ok(Math.abs(m.x) <= hw - 28, 'Every squad member must fit within skyway bounds');
  }
});

test('Tactical Flight Gates include 12 gates, filter capped synergies, and apply rewards + risks cleanly', () => {
  assert.equal(Logic.TACTICAL_GATES.length, 12);
  const stats = Logic.createRunStats(Logic.createDefaultSave());
  const pairEs = Logic.generateGatePair(stats, Logic.createSeededRng(202612), 'es');
  assert.equal(pairEs.length, 2);
  assert.equal(pairEs[0].side, 'left');
  assert.equal(pairEs[1].side, 'right');
  assert.ok(pairEs[0].x < 0 && pairEs[1].x > 0);
  assert.notEqual(pairEs[0].rewardId, pairEs[1].rewardId);

  const pairEn = Logic.generateGatePair(stats, Logic.createSeededRng(202612), 'en');
  assert.equal(pairEn[0].rewardId, pairEs[0].rewardId);

  const cannon = Logic.applyGateReward(stats, 'extra_cannon');
  assert.equal(cannon.applied, true);
  assert.equal(cannon.stats.cannons, stats.cannons + 1);

  const dmg = Logic.applyGateReward(stats, 'damage_up');
  assert.ok(dmg.stats.damage > stats.damage);

  const shield = Logic.applyGateReward(stats, 'shield_pack');
  assert.equal(shield.shieldGain, 45);

  const drone = Logic.applyGateReward(stats, 'wing_drone');
  assert.equal(drone.stats.droneCount, 1);

  const repair = Logic.applyGateReward(stats, 'hull_repair');
  assert.equal(repair.healPct, 0.4);

  const od = Logic.applyGateReward(stats, 'overdrive_pack');
  assert.equal(od.overdriveGain, 65);

  // New weapons & Overclock risk/reward
  const pierce = Logic.applyGateReward(stats, 'piercing_laser');
  assert.equal(pierce.stats.pierceLevel, 1);

  const homing = Logic.applyGateReward(stats, 'homing_missiles');
  assert.equal(homing.stats.homingLevel, 1);

  const arc = Logic.applyGateReward(stats, 'chain_arc');
  assert.equal(arc.stats.chainArcLevel, 1);

  const emp = Logic.applyGateReward(stats, 'dash_emp');
  assert.equal(emp.stats.dashEmpLevel, 1);

  const glass = Logic.applyGateReward(stats, 'glass_cannon');
  assert.equal(glass.stats.damage, Math.round(stats.damage * 1.6));
  assert.equal(glass.shieldPenalty, 20);

  // Maxed gates are filtered out cleanly
  const capped = { ...stats, cannons: 5, droneCount: 2, pierceLevel: 3, homingLevel: 3, chainArcLevel: 3, dashEmpLevel: 2 };
  for (let s = 1; s <= 15; s++) {
    const pair = Logic.generateGatePair(capped, Logic.createSeededRng(s * 99), 'en');
    for (const c of pair) {
      assert.notEqual(c.rewardId, 'piercing_laser');
      assert.notEqual(c.rewardId, 'homing_missiles');
      assert.notEqual(c.rewardId, 'chain_arc');
      assert.notEqual(c.rewardId, 'dash_emp');
      assert.notEqual(c.rewardId, 'extra_cannon');
      assert.notEqual(c.rewardId, 'wing_drone');
    }
  }
});

test('Boss phases, Overdrive charge, Combo scaling, Credits, and Mission Grade work deterministically', () => {
  assert.equal(Logic.getBossPhase(800, 1000), 1);
  assert.equal(Logic.getBossPhase(500, 1000), 2);
  assert.equal(Logic.getBossPhase(120, 1000), 2);

  let od = Logic.addOverdriveCharge(0, 60, 1.0);
  assert.equal(od.ready, false);
  assert.equal(Logic.consumeOverdrive(od.charge).activated, false);

  od = Logic.addOverdriveCharge(od.charge, 50, 1.2);
  assert.equal(od.charge, 100);
  assert.equal(od.ready, true);
  const act = Logic.consumeOverdrive(od.charge);
  assert.equal(act.activated, true);
  assert.equal(act.charge, 0);

  let combo = { count: 0, timer: 0, multiplier: 1, maxCombo: 0 };
  for (let i = 0; i < 8; i++) combo = Logic.registerComboKill(combo);
  assert.equal(combo.count, 8);
  assert.equal(combo.multiplier, 3);
  assert.equal(Logic.stepCombo(combo, 4.0).count, 0);

  const defeatCr = Logic.calculateRunCredits({ distance: 3600, kills: 20, sectorIndex: 1, victory: false });
  const victoryCr = Logic.calculateRunCredits({ distance: 9500, kills: 55, sectorIndex: 1, victory: true });
  assert.ok(victoryCr > defeatCr + 150);

  const gradeS = Logic.evaluateMissionGrade({
    victory: true,
    kills: 50,
    grazes: 8,
    maxCombo: 16,
    damageTaken: 20,
    squadsCleared: 2,
    sectorIndex: 2,
    distance: 11200,
  });
  assert.equal(gradeS.rank, 'S');
  assert.ok(gradeS.bonusCredits >= 170);
  assert.equal(gradeS.objectives.filter((o) => o.done).length, 4);

  const gradeC = Logic.evaluateMissionGrade({
    victory: false,
    kills: 5,
    grazes: 1,
    maxCombo: 2,
    damageTaken: 100,
    squadsCleared: 0,
    sectorIndex: 1,
    distance: 900,
  });
  assert.equal(gradeC.rank, 'C');
});

test('Hangar 4 ships (with unique Overdrives), 7 upgrades, audio volumes, and cloud save merge cleanly', () => {
  assert.equal(Logic.SHIP_CATALOG.length, 4);
  const odIds = new Set(Logic.SHIP_CATALOG.map((s) => s.overdriveId));
  assert.equal(odIds.size, 4, 'Each ship must define a distinct Overdrive ultimate');
  assert.equal(Logic.RUNNER_UPGRADES.length, 7);

  let save = Logic.createDefaultSave();
  assert.equal(save.selectedShip, 'valkyrie');
  assert.equal(Logic.unlockOrEquipShip(save, 'solaris').ok, false);

  save.credits = 2000;
  const shipRes = Logic.unlockOrEquipShip(save, 'solaris');
  assert.equal(shipRes.ok, true);
  assert.equal(shipRes.save.selectedShip, 'solaris');
  assert.ok(shipRes.save.unlockedShips.includes('solaris'));

  let curSave = shipRes.save;
  const fireRes = Logic.buyRunnerUpgrade(curSave, 'firepower');
  assert.equal(fireRes.ok, true);
  curSave = fireRes.save;
  assert.equal(curSave.upgrades.firepower, 1);

  const magRes = Logic.buyRunnerUpgrade(curSave, 'magnet');
  const dashRes = Logic.buyRunnerUpgrade(magRes.save, 'dash_cd');
  const grazeRes = Logic.buyRunnerUpgrade(dashRes.save, 'graze_bonus');
  const critRes = Logic.buyRunnerUpgrade(grazeRes.save, 'crit_chance');
  assert.equal(critRes.ok, true);

  const baseStats = Logic.createRunStats(Logic.createDefaultSave());
  const upgradedStats = Logic.createRunStats(critRes.save);
  assert.ok(upgradedStats.damage > baseStats.damage);
  assert.ok(upgradedStats.lateralSpeed > baseStats.lateralSpeed);
  assert.ok(upgradedStats.dashCooldown < baseStats.dashCooldown);
  assert.ok(upgradedStats.magnetMult > baseStats.magnetMult);
  assert.ok(upgradedStats.grazeMult > baseStats.grazeMult);
  assert.ok(upgradedStats.critChance > baseStats.critChance);

  // Audio volume clamping & cloud merge keeping higher mission ranks
  const legacyParsed = Logic.parseSave(JSON.stringify({ credits: 400, upgrades: { hull: 2 }, audio: { musicVolume: 2.5, sfxVolume: -1 } }));
  assert.equal(legacyParsed.audio.musicVolume, 1);
  assert.equal(legacyParsed.audio.sfxVolume, 0);
  assert.equal(legacyParsed.upgrades.magnet, 0);

  const merged = Logic.mergeCloudSave(
    { ...critRes.save, updatedAt: 1000, bestScore: 4200, unlockedSector: 2, bestRanks: { s1: 'B', s2: 'A' } },
    {
      ...Logic.createDefaultSave(),
      updatedAt: 2000,
      credits: 1400,
      bestScore: 3100,
      unlockedSector: 4,
      unlockedShips: ['valkyrie', 'aegis'],
      language: 'en',
      bestRanks: { s1: 'S', s2: 'C' },
    }
  );
  assert.equal(merged.credits, 1400);
  assert.equal(merged.bestScore, 4200);
  assert.equal(merged.unlockedSector, 4);
  assert.ok(merged.unlockedShips.includes('solaris'));
  assert.ok(merged.unlockedShips.includes('aegis'));
  assert.equal(merged.language, 'en');
  assert.equal(merged.bestRanks.s1, 'S');
  assert.equal(merged.bestRanks.s2, 'A');
});
