import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSave } from './logic.ts';
import {
  QUALITY_TIERS,
  chooseInitialAutoTier,
  computeBloomPyramidSizes,
  computeCascadeSpecs,
  createAdaptiveState,
  normalizeGraphicsSettings,
  resolveGraphicsBackendMode,
  stepAdaptiveQuality,
} from './graphicsConfig.ts';

test('Quality tiers enforce 4-6 Dual Kawase levels, DPR caps, and 2-4 Radiance Cascades', () => {
  assert.equal(QUALITY_TIERS.high.bloomLevels, 6);
  assert.equal(QUALITY_TIERS.medium.bloomLevels, 5);
  assert.equal(QUALITY_TIERS.low.bloomLevels, 4);

  assert.ok(QUALITY_TIERS.high.maxDpr <= 2.0);
  assert.ok(QUALITY_TIERS.medium.maxDpr <= 1.5);
  assert.ok(QUALITY_TIERS.low.maxDpr <= 1.25);

  assert.equal(QUALITY_TIERS.high.giCascades, 4);
  assert.equal(QUALITY_TIERS.medium.giCascades, 3);
  assert.equal(QUALITY_TIERS.low.giCascades, 2);
});

test('computeCascadeSpecs preserves constant atlas texel invariant and strictly contiguous growing ray intervals', () => {
  for (const atlasSize of [128, 192, 256]) {
    const specs = computeCascadeSpecs(atlasSize, 4, 0.02);
    assert.equal(specs.length, 4);

    let prevEnd = 0;
    let prevSpan = 0;
    for (const c of specs) {
      assert.equal(c.probesX * c.probesY * c.rayCount, atlasSize * atlasSize);
      assert.equal(c.tStart, prevEnd, 'Cascade intervals must be contiguous with no gaps');
      const span = c.tEnd - c.tStart;
      assert.ok(span > prevSpan, 'Ray interval lengths must grow across cascades');
      prevEnd = c.tEnd;
      prevSpan = span;
    }
    assert.ok(prevEnd >= 0.95, 'Coarsest cascade must cover full screen span');
  }
});

test('resolveGraphicsBackendMode selects HDR16F, LDR8 fallback, or Canvas2D fallback honestly', () => {
  assert.equal(resolveGraphicsBackendMode({ hasWebGL2: true, hasFloatRenderTarget: true }), 'webgl2-hdr16f');
  assert.equal(resolveGraphicsBackendMode({ hasWebGL2: true, hasFloatRenderTarget: false }), 'webgl2-ldr8');
  assert.equal(
    resolveGraphicsBackendMode({ hasWebGL2: true, hasFloatRenderTarget: true, forceNoFloat: true }),
    'webgl2-ldr8'
  );
  assert.equal(resolveGraphicsBackendMode({ hasWebGL2: false, hasFloatRenderTarget: false }), 'canvas2d-fallback');
  assert.equal(
    resolveGraphicsBackendMode({ hasWebGL2: true, hasFloatRenderTarget: true, forceNoWebGL: true }),
    'canvas2d-fallback'
  );
});

test('Adaptive Auto quality steps down dynamic resolution and tier under slow frames and recovers smoothly', () => {
  assert.equal(chooseInitialAutoTier(1280, 720, false), 'high');
  assert.equal(chooseInitialAutoTier(390, 844, true), 'medium');

  let state = createAdaptiveState('high');
  let loweredScale = false;
  let loweredTier = false;
  for (let i = 0; i < 160; i++) {
    const res = stepAdaptiveQuality(state, 34);
    state = res.next;
    if (state.resScale < 1.0) loweredScale = true;
    if (state.tier === 'medium') loweredTier = true;
  }
  assert.ok(loweredScale, 'Auto mode should lower dynamic resolution scale under slow frame times');
  assert.ok(loweredTier, 'Auto mode should step down quality tier if still over frame budget');

  const scaleBeforeRecovery = state.resScale;
  for (let i = 0; i < 140; i++) {
    state = stepAdaptiveQuality(state, 11).next;
  }
  assert.ok(state.resScale >= scaleBeforeRecovery, 'Auto mode should recover resolution when frames are fast');
});

test('Graphics settings normalize safely and persist cleanly through NeonRunLogic save parser', () => {
  const def = normalizeGraphicsSettings(null);
  assert.deepEqual(def, { quality: 'auto', bloom: true, gi: true });

  const custom = normalizeGraphicsSettings({ quality: 'medium', bloom: false, gi: true });
  assert.deepEqual(custom, { quality: 'medium', bloom: false, gi: true });

  const invalid = normalizeGraphicsSettings({ quality: 'ultra_999', bloom: 0 });
  assert.deepEqual(invalid, { quality: 'auto', bloom: false, gi: true });

  const parsed = parseSave(JSON.stringify({ credits: 250, graphics: { quality: 'low', bloom: false, gi: true } }));
  assert.equal(parsed.graphics.quality, 'low');
  assert.equal(parsed.graphics.bloom, false);
  assert.equal(parsed.graphics.gi, true);
});

test('computeBloomPyramidSizes produces 1:1 matched downsample and upsample mip targets back to base resolution', () => {
  for (const tier of Object.values(QUALITY_TIERS)) {
    const pyr = computeBloomPyramidSizes(195, 422, tier.bloomLevels);
    assert.equal(pyr.downSizes.length, tier.bloomLevels);
    assert.equal(pyr.upSizes.length, tier.bloomLevels);
    for (let i = 0; i < tier.bloomLevels; i++) {
      const skipIdx = tier.bloomLevels - 2 - i;
      const expected = skipIdx >= 0 ? pyr.downSizes[skipIdx] : [195, 422];
      assert.deepEqual(pyr.upSizes[i], expected, `${tier.id} upsample level ${i} must match skip target`);
    }
  }
});
