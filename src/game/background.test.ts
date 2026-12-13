import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SECTOR_CATALOG } from './logic.ts';
import {
  BACKGROUND_ASSET_CONFIG,
  resolveBackgroundHorizonRatio,
  resolveBackgroundImageSrc,
  computeHorizonAnchoredCoverRect,
  type BackgroundAssetConfig,
  type SectorBackgroundId,
} from './backgroundConfig.ts';

test('Default BACKGROUND_ASSET_CONFIG resolves all 5 dedicated sector WebP vistas and null config disables network loads', () => {
  assert.equal(BACKGROUND_ASSET_CONFIG.defaultImageSrc, './backgrounds/helios-skyway.webp');
  assert.equal(resolveBackgroundImageSrc('helios'), './backgrounds/helios-skyway.webp');
  assert.equal(resolveBackgroundImageSrc('valkyrie'), './backgrounds/valkyrie-ridge.webp');
  assert.equal(resolveBackgroundImageSrc('foundry'), './backgrounds/foundry-trench.webp');
  assert.equal(resolveBackgroundImageSrc('aether'), './backgrounds/aether-deck.webp');
  assert.equal(resolveBackgroundImageSrc('zenith'), './backgrounds/zenith-citadel.webp');

  for (const sec of SECTOR_CATALOG) {
    const src = resolveBackgroundImageSrc(sec.id);
    assert.ok(src, `Expected configured background for sector ${sec.id}`);
    const filePath = path.resolve(process.cwd(), 'public', src.replace(/^\.\//, ''));
    assert.ok(fs.existsSync(filePath), `Expected sector background asset on disk at ${filePath}`);
  }

  const proceduralCfg: BackgroundAssetConfig = {
    ...BACKGROUND_ASSET_CONFIG,
    defaultImageSrc: null,
    sectorImageSrc: {},
  };
  assert.equal(resolveBackgroundImageSrc('helios', proceduralCfg), null);
});

test('All 5 SECTOR_CATALOG ids map cleanly through SectorBackgroundId overrides', () => {
  const ids = SECTOR_CATALOG.map((s) => s.id as SectorBackgroundId);
  assert.deepEqual(ids, ['helios', 'valkyrie', 'foundry', 'aether', 'zenith']);

  const overrides: Partial<Record<SectorBackgroundId, string | null>> = {};
  for (const id of ids) {
    overrides[id] = `./backgrounds/${id}.webp`;
  }
  const cfg: BackgroundAssetConfig = { ...BACKGROUND_ASSET_CONFIG, sectorImageSrc: overrides };
  for (const id of ids) {
    assert.equal(resolveBackgroundImageSrc(id, cfg), `./backgrounds/${id}.webp`);
  }
});

test('resolveBackgroundImageSrc supports default asset, per-sector override, and explicit null fallback', () => {
  const cfg: BackgroundAssetConfig = {
    ...BACKGROUND_ASSET_CONFIG,
    defaultImageSrc: './backgrounds/helios-skyway.webp',
    sectorImageSrc: {
      valkyrie: './backgrounds/valkyrie-ridge.webp',
      foundry: null,
    },
  };

  assert.equal(resolveBackgroundImageSrc('helios', cfg), './backgrounds/helios-skyway.webp');
  assert.equal(resolveBackgroundImageSrc('valkyrie', cfg), './backgrounds/valkyrie-ridge.webp');
  assert.equal(resolveBackgroundImageSrc('foundry', cfg), null);

  const blankCfg: BackgroundAssetConfig = {
    ...BACKGROUND_ASSET_CONFIG,
    defaultImageSrc: '   ',
    sectorImageSrc: {},
  };
  assert.equal(resolveBackgroundImageSrc('helios', blankCfg), null);
});

test('computeHorizonAnchoredCoverRect covers 9:16, 1:1, and 16:9 and aligns horizonY exactly for 1080x1920 background', () => {
  const viewports = [
    { name: '9:16 portrait', w: 390, h: 844 },
    { name: '1:1 square', w: 600, h: 600 },
    { name: '16:9 landscape', w: 1280, h: 720 },
  ];
  const imgW = 1080;
  const imgH = 1920;
  const imgAspect = imgW / imgH;
  const bleed = 18;
  const ratio = BACKGROUND_ASSET_CONFIG.imageHorizonRatio;

  for (const vp of viewports) {
    const horizonY = vp.h * 0.285;
    const rect = computeHorizonAnchoredCoverRect(imgW, imgH, vp.w, vp.h, horizonY, ratio, bleed, -12);

    assert.ok(rect.dx <= -bleed + 1e-6, `${vp.name}: left edge covered`);
    assert.ok(rect.dy <= -bleed + 1e-6, `${vp.name}: top edge covered`);
    assert.ok(rect.dx + rect.dw >= vp.w + bleed - 1e-6, `${vp.name}: right edge covered`);
    assert.ok(rect.dy + rect.dh >= vp.h + bleed - 1e-6, `${vp.name}: bottom edge covered`);

    const drawAspect = rect.dw / rect.dh;
    assert.ok(Math.abs(drawAspect - imgAspect) < 1e-6, `${vp.name}: aspect preserved`);

    const actualHorizonY = rect.dy + rect.dh * ratio;
    assert.ok(Math.abs(actualHorizonY - horizonY) < 1e-3, `${vp.name}: horizon anchored exactly`);
  }
});

test('resolveBackgroundHorizonRatio returns calibrated per-sector ratios and aligns horizon rects cleanly', () => {
  assert.equal(resolveBackgroundHorizonRatio('helios'), 0.355);
  assert.equal(resolveBackgroundHorizonRatio('valkyrie'), 0.388);
  assert.equal(resolveBackgroundHorizonRatio('foundry'), 0.395);
  assert.equal(resolveBackgroundHorizonRatio('aether'), 0.39);
  assert.equal(resolveBackgroundHorizonRatio('zenith'), 0.405);
  assert.equal(resolveBackgroundHorizonRatio('unknown'), BACKGROUND_ASSET_CONFIG.imageHorizonRatio);

  const customCfg: BackgroundAssetConfig = {
    ...BACKGROUND_ASSET_CONFIG,
    imageHorizonRatio: 0.36,
    sectorHorizonRatio: { valkyrie: 0.41 },
  };
  assert.equal(resolveBackgroundHorizonRatio('valkyrie', customCfg), 0.41);
  assert.equal(resolveBackgroundHorizonRatio('helios', customCfg), 0.36);

  for (const sec of SECTOR_CATALOG) {
    const ratio = resolveBackgroundHorizonRatio(sec.id);
    for (const vp of [
      { w: 390, h: 844 },
      { w: 600, h: 600 },
      { w: 1280, h: 720 },
    ]) {
      const horizonY = vp.h * 0.285;
      const rect = computeHorizonAnchoredCoverRect(1080, 1920, vp.w, vp.h, horizonY, ratio, 18, 0);
      const actualY = rect.dy + rect.dh * ratio;
      assert.ok(Math.abs(actualY - horizonY) < 1e-3, `${sec.id} aligns horizon cleanly at ${vp.w}x${vp.h}`);
    }
  }
});
