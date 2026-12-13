import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHIP_SPRITE_CONFIG,
  SHIP_SPRITE_RECOMMENDED_PATH,
  resolveShipSpriteSrc,
  computeShipSpriteDrawMetrics,
  transformShipLocalPoint,
  computeShipMuzzleWorldOffset,
  stepShipElasticBank,
  computeContactShadowMetrics,
  type ShipSpriteConfig,
  type ShipSpriteDrawMetrics,
  type ScreenPoint2D,
} from './shipSpriteConfig.ts';

test('Default SHIP_SPRITE_CONFIG points to crisp player-ship-rear.webp and supports hangar/override/null fallbacks', () => {
  assert.equal(SHIP_SPRITE_CONFIG.src, './sprites/player-ship-rear.webp');
  assert.equal(SHIP_SPRITE_RECOMMENDED_PATH, './sprites/player-ship-rear.webp');
  assert.equal(resolveShipSpriteSrc('valkyrie'), './sprites/player-ship-rear.webp');
  assert.equal(resolveShipSpriteSrc('solaris'), './sprites/player-ship-rear.webp');
  assert.equal(resolveShipSpriteSrc('apex'), './sprites/player-ship-rear.webp');
  assert.equal(resolveShipSpriteSrc('aegis'), './sprites/player-ship-rear.webp');
  assert.equal(resolveShipSpriteSrc('valkyrie', SHIP_SPRITE_CONFIG, true), './sprites/player-ship.webp');
  assert.equal(SHIP_SPRITE_CONFIG.engineNozzles.length, 2);
  assert.ok(Math.abs((SHIP_SPRITE_CONFIG.engineNozzles[0].x + SHIP_SPRITE_CONFIG.engineNozzles[1].x) - 1.0) < 1e-6);

  const nullCfg: ShipSpriteConfig = {
    ...SHIP_SPRITE_CONFIG,
    src: null,
    hangarSrc: null,
    shipSrc: {},
  };
  assert.equal(resolveShipSpriteSrc('valkyrie', nullCfg), null);

  const customCfg: ShipSpriteConfig = {
    ...SHIP_SPRITE_CONFIG,
    src: './sprites/player-ship-rear.webp',
    shipSrc: { apex: './sprites/apex-ship.webp', aegis: null },
  };
  assert.equal(resolveShipSpriteSrc('valkyrie', customCfg), './sprites/player-ship-rear.webp');
  assert.equal(resolveShipSpriteSrc('apex', customCfg), './sprites/apex-ship.webp');
  assert.equal(resolveShipSpriteSrc('aegis', customCfg), null);
});

test('computeShipSpriteDrawMetrics and transformShipLocalPoint align anchor, twin nozzles, skew, and banking accurately', () => {
  const metricsScratch: ShipSpriteDrawMetrics = { drawW: 0, drawH: 0, drawX: 0, drawY: 0, pivotX: 0, pivotY: 0 };
  const m = computeShipSpriteDrawMetrics(640, 540, 640, 560, 1, SHIP_SPRITE_CONFIG, metricsScratch);

  assert.equal(m, metricsScratch);
  assert.equal(m.drawW, SHIP_SPRITE_CONFIG.gameplayWidthPx);
  assert.ok(Math.abs(m.drawH - SHIP_SPRITE_CONFIG.gameplayWidthPx * (560 / 640)) < 1e-6);
  assert.ok(Math.abs(m.drawX + m.drawW * SHIP_SPRITE_CONFIG.anchor.x) < 1e-9);
  assert.ok(Math.abs(m.drawY + m.drawH * SHIP_SPRITE_CONFIG.anchor.y) < 1e-9);

  // Anchor point maps identically to (centerX, centerY) under any roll, foreshortening, and skew
  const ptScratch: ScreenPoint2D = { x: 0, y: 0 };
  const anchorScreen = transformShipLocalPoint(
    SHIP_SPRITE_CONFIG.anchor, 640, 540, m.drawW, m.drawH, 0.35, 0.92, SHIP_SPRITE_CONFIG, ptScratch, -0.05
  );
  assert.equal(anchorScreen, ptScratch);
  assert.ok(Math.abs(anchorScreen.x - 640) < 1e-6);
  assert.ok(Math.abs(anchorScreen.y - 540) < 1e-6);

  // At roll=0: nose is strictly above center, twin bronze nozzles are symmetric & below center, wingtips are symmetric
  const nose = { ...transformShipLocalPoint(SHIP_SPRITE_CONFIG.nose, 640, 540, m.drawW, m.drawH, 0, 1, SHIP_SPRITE_CONFIG) };
  const leftNozzle = { ...transformShipLocalPoint(SHIP_SPRITE_CONFIG.engineNozzles[0], 640, 540, m.drawW, m.drawH, 0, 1, SHIP_SPRITE_CONFIG) };
  const rightNozzle = { ...transformShipLocalPoint(SHIP_SPRITE_CONFIG.engineNozzles[1], 640, 540, m.drawW, m.drawH, 0, 1, SHIP_SPRITE_CONFIG) };
  const leftTip = { ...transformShipLocalPoint(SHIP_SPRITE_CONFIG.wingtips[0], 640, 540, m.drawW, m.drawH, 0, 1, SHIP_SPRITE_CONFIG) };
  const rightTip = { ...transformShipLocalPoint(SHIP_SPRITE_CONFIG.wingtips[1], 640, 540, m.drawW, m.drawH, 0, 1, SHIP_SPRITE_CONFIG) };

  assert.ok(nose.y < 540, 'nose sits above anchor');
  assert.ok(leftNozzle.y > 540 && rightNozzle.y > 540, 'twin engine nozzles sit aft (below) anchor');
  assert.ok(Math.abs((leftNozzle.x - 640) + (rightNozzle.x - 640)) < 1e-6, 'twin nozzles are symmetric around center X');
  assert.ok(Math.abs((leftTip.x - 640) + (rightTip.x - 640)) < 1e-6, 'wingtips are symmetric around center X');
  assert.ok(leftTip.x < 640 && rightTip.x > 640);

  // Positive banking roll rotates right wingtip lower (greater screen Y) and left wingtip higher
  const leftBank = { ...transformShipLocalPoint(SHIP_SPRITE_CONFIG.wingtips[0], 640, 540, m.drawW, m.drawH, 0.3, 0.95, SHIP_SPRITE_CONFIG, undefined, -0.042) };
  const rightBank = { ...transformShipLocalPoint(SHIP_SPRITE_CONFIG.wingtips[1], 640, 540, m.drawW, m.drawH, 0.3, 0.95, SHIP_SPRITE_CONFIG, undefined, -0.042) };
  assert.ok(rightBank.y > leftBank.y, 'banking right drops right wingtip below left wingtip');

  // Skew parameter shifts aft nozzle X consistently with 2.5D perspective banking
  const noSkewNozzle = { ...transformShipLocalPoint(SHIP_SPRITE_CONFIG.engineNozzles[0], 640, 540, m.drawW, m.drawH, 0.3, 0.95, SHIP_SPRITE_CONFIG, undefined, 0) };
  const skewedNozzle = { ...transformShipLocalPoint(SHIP_SPRITE_CONFIG.engineNozzles[0], 640, 540, m.drawW, m.drawH, 0.3, 0.95, SHIP_SPRITE_CONFIG, undefined, -0.042) };
  assert.notEqual(noSkewNozzle.x, skewedNozzle.x);
});

test('computeShipMuzzleWorldOffset, stepShipElasticBank, and computeContactShadowMetrics behave deterministically', () => {
  const single = computeShipMuzzleWorldOffset(0, 1, SHIP_SPRITE_CONFIG);
  assert.ok(Math.abs(single.x) < 1e-6, 'single cannon fires along centerline');
  assert.ok(single.y < -12, 'single cannon originates ahead of ship center');

  const dualL = computeShipMuzzleWorldOffset(0, 2, SHIP_SPRITE_CONFIG);
  const dualR = computeShipMuzzleWorldOffset(1, 2, SHIP_SPRITE_CONFIG);
  assert.ok(dualL.x < 0 && dualR.x > 0 && Math.abs(dualL.x + dualR.x) < 1e-6, 'dual cannons are symmetric');

  // Elastic banking converges smoothly toward target and returns smoothly to 0
  let angle = 0;
  let vel = 0;
  const springOut = { angle: 0, velocity: 0 };
  for (let i = 0; i < 60; i++) {
    stepShipElasticBank(angle, vel, 0.42, 1 / 60, undefined, undefined, springOut);
    angle = springOut.angle;
    vel = springOut.velocity;
  }
  assert.ok(Math.abs(angle - 0.42) < 0.02, 'spring converges cleanly to banked target');
  for (let i = 0; i < 90; i++) {
    stepShipElasticBank(angle, vel, 0, 1 / 60, undefined, undefined, springOut);
    angle = springOut.angle;
    vel = springOut.velocity;
  }
  assert.ok(Math.abs(angle) < 0.01, 'spring returns cleanly to neutral level flight');

  // Contact shadow contracts and softens with higher altitude and dash
  const baseShadow = { ...computeContactShadowMetrics(26, 26, false, 0) };
  const highDashShadow = { ...computeContactShadowMetrics(33, 26, true, 0.35) };
  assert.ok(highDashShadow.rx < baseShadow.rx, 'shadow shrinks horizontally when lifted/dashing/banked');
  assert.ok(highDashShadow.alpha < baseShadow.alpha, 'shadow softens when elevated/dashing');
  assert.ok(highDashShadow.offsetX > 0, 'shadow shifts slightly with positive bank roll');
});
