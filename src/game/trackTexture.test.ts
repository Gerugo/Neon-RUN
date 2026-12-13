import test from 'node:test';
import assert from 'node:assert/strict';
import { SECTOR_CATALOG } from './logic.ts';
import {
  TRACK_TEXTURE_CONFIG,
  TRACK_WORLD_HALF_WIDTH,
  resolveTrackTextureSrc,
  wrapUnitV,
  worldYToTrackV,
  worldYToWrappedV,
  invertRunner3PGroundY,
  computePerspectiveStripSlice,
  type TrackSectorId,
  type TrackTextureConfig,
  type TrackStripSlice,
} from './trackTextureConfig.ts';

test('Default TRACK_TEXTURE_CONFIG points to relative track-surface.webp and covers all 5 real sector tints', () => {
  assert.equal(TRACK_TEXTURE_CONFIG.src, './textures/track-surface.webp');
  assert.equal(resolveTrackTextureSrc('helios'), './textures/track-surface.webp');
  assert.equal(resolveTrackTextureSrc('aether'), './textures/track-surface.webp');
  assert.equal(TRACK_TEXTURE_CONFIG.edgeStripeHdrMax, 0);
  assert.ok(TRACK_TEXTURE_CONFIG.uMin >= 0 && TRACK_TEXTURE_CONFIG.uMin < 0.1);
  assert.ok(TRACK_TEXTURE_CONFIG.uMax > 0.9 && TRACK_TEXTURE_CONFIG.uMax <= 1);
  assert.equal(TRACK_TEXTURE_CONFIG.repeatLengthWorld, 720);

  for (const sec of SECTOR_CATALOG) {
    assert.ok(
      typeof TRACK_TEXTURE_CONFIG.sectorTints[sec.id as TrackSectorId] === 'string',
      `Expected explicit track tint for sector ${sec.id}`
    );
  }

  const nullCfg: TrackTextureConfig = {
    ...TRACK_TEXTURE_CONFIG,
    src: null,
    sectorSrc: {},
  };
  assert.equal(resolveTrackTextureSrc('helios', nullCfg), null);

  const overrideCfg: TrackTextureConfig = {
    ...TRACK_TEXTURE_CONFIG,
    src: './textures/track-surface.webp',
    sectorSrc: { valkyrie: './textures/track-valkyrie.webp', foundry: null },
  };
  assert.equal(resolveTrackTextureSrc('helios', overrideCfg), './textures/track-surface.webp');
  assert.equal(resolveTrackTextureSrc('valkyrie', overrideCfg), './textures/track-valkyrie.webp');
  assert.equal(resolveTrackTextureSrc('foundry', overrideCfg), null);
});

test('Track UV scroll wraps seamlessly in [0, 1) for negative worldY and stays locked to world distance', () => {
  const repeatLen = TRACK_TEXTURE_CONFIG.repeatLengthWorld;
  assert.equal(wrapUnitV(0), 0);
  assert.equal(wrapUnitV(1), 0);
  assert.equal(wrapUnitV(-1), 0);
  assert.ok(Math.abs(wrapUnitV(-0.25) - 0.75) < 1e-9);
  assert.ok(Math.abs(wrapUnitV(-3.1) - 0.9) < 1e-9);

  const vStart = worldYToWrappedV(-120, repeatLen);
  const vAfter1Repeat = worldYToWrappedV(-120 - repeatLen, repeatLen);
  const vAfter10Repeats = worldYToWrappedV(-120 - repeatLen * 10, repeatLen);
  assert.ok(Math.abs(vStart - vAfter1Repeat) < 1e-9);
  assert.ok(Math.abs(vStart - vAfter10Repeats) < 1e-9);

  const vA = worldYToTrackV(-500, repeatLen);
  const vB = worldYToTrackV(-500 - 360, repeatLen);
  assert.ok(Math.abs(vA - vB - 0.5) < 1e-9);
});

test('invertRunner3PGroundY and computePerspectiveStripSlice preserve perspective compression and zero-alloc reuse', () => {
  const viewW = 1280;
  const viewH = 720;
  const playerY = -1420;
  const horizonY = viewH * 0.285;
  const playerScreenY = viewH * 0.755;

  const atPlayer = invertRunner3PGroundY(playerScreenY, playerY, viewH);
  assert.ok(Math.abs(atPlayer.scale - 1.0) < 1e-6);
  assert.ok(Math.abs(atPlayer.dz) < 1e-6);
  assert.ok(Math.abs(atPlayer.worldY - playerY) < 1e-6);

  const reusable: TrackStripSlice = {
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
  const farSlice = {
    ...computePerspectiveStripSlice(horizonY + 20, horizonY + 30, playerY, 0, TRACK_WORLD_HALF_WIDTH, viewW, viewH, 720, reusable),
  };
  const nearSlice = {
    ...computePerspectiveStripSlice(playerScreenY - 10, playerScreenY, playerY, 0, TRACK_WORLD_HALF_WIDTH, viewW, viewH, 720, reusable),
  };

  assert.equal(farSlice.valid, true);
  assert.equal(nearSlice.valid, true);
  assert.ok(farSlice.vSpan > nearSlice.vSpan * 8, 'far strip compresses much more texture length than near strip');
  assert.ok(nearSlice.dstW > farSlice.dstW * 5, 'near strip is much wider in screen space than far strip');
  assert.equal(nearSlice.mipLevel, 0, 'near strip selects crisp mip0');
  assert.ok(farSlice.mipLevel >= 1, 'far strip selects pre-filtered mip level');
  assert.ok(farSlice.fogAlpha > nearSlice.fogAlpha, 'far strip receives stronger horizon fog fade');
});
