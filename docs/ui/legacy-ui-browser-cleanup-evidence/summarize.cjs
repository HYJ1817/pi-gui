'use strict';

/* Combine the two true-Electron runs into one reviewable measurement file. */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const before = JSON.parse(fs.readFileSync(path.join(__dirname, 'before', 'report.json'), 'utf8'));
const after = JSON.parse(fs.readFileSync(path.join(__dirname, 'after', 'report.json'), 'utf8'));

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function basename(file) {
  return path.basename(file);
}

function hashDirectory(root) {
  const digest = crypto.createHash('sha256');
  const visit = relative => {
    const absolute = path.join(root, relative);
    const entries = fs.readdirSync(absolute, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name, 'en'));
    for (const entry of entries) {
      const childRelative = path.join(relative, entry.name);
      const childAbsolute = path.join(root, childRelative);
      digest.update((path.sep === '\\' ? childRelative.replaceAll('\\', '/') : childRelative) + '\0');
      if (entry.isDirectory()) visit(childRelative);
      else if (entry.isFile()) digest.update(fs.readFileSync(childAbsolute));
      else if (entry.isSymbolicLink()) {
        digest.update('symlink\0');
        digest.update(fs.readlinkSync(childAbsolute));
      }
    }
  };
  visit('');
  return digest.digest('hex');
}

function assertRun(run, label) {
  assert.equal(run.source.label, label);
  assert.equal(run.screenshots.length, label === 'before' ? 29 : 32, `${label} screenshot count`);
  assert.equal(run.rendererConsoleErrors.length, 0, `${label} renderer console errors`);
  assert.equal(run.harnessStderr.length, 0, `${label} harness stderr`);
  for (const screenshot of run.screenshots) {
    const file = path.join(ROOT, screenshot.file);
    assert.ok(fs.existsSync(file), `${screenshot.file} exists`);
    const bytes = fs.readFileSync(file);
    assert.equal(bytes.length, screenshot.bytes, `${screenshot.file} byte count`);
    assert.equal(sha256(bytes), screenshot.sha256, `${screenshot.file} digest`);
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `${screenshot.file} PNG signature`);
    const expectedRasterScale = screenshot.dpi.electronZoomFactor === 1.25 ? 1.25 : 1;
    assert.equal(bytes.readUInt32BE(16),
      Math.round(screenshot.requestedViewport.width * expectedRasterScale), `${screenshot.file} PNG width`);
    assert.equal(bytes.readUInt32BE(20),
      Math.round(screenshot.requestedViewport.height * expectedRasterScale), `${screenshot.file} PNG height`);
    assert.deepEqual(screenshot.metrics.viewport.width, screenshot.requestedViewport.width);
    assert.deepEqual(screenshot.metrics.viewport.height, screenshot.requestedViewport.height);
    assert.equal(screenshot.dpi.forcedDeviceScaleFactor, 1, `${screenshot.file} forced scale factor`);
    assert.equal(screenshot.metrics.viewport.dpr, expectedRasterScale, `${screenshot.file} renderer DPR`);
    assert.equal(screenshot.dpi.rendererDevicePixelRatio, expectedRasterScale,
      `${screenshot.file} recorded renderer DPR`);
    assert.equal(screenshot.dpi.captureToCssScale.x, expectedRasterScale, `${screenshot.file} x raster scale`);
    assert.equal(screenshot.dpi.captureToCssScale.y, expectedRasterScale, `${screenshot.file} y raster scale`);
    assert.equal(screenshot.capturedImageSize.width,
      Math.round(screenshot.requestedViewport.width * expectedRasterScale));
    assert.equal(screenshot.capturedImageSize.height,
      Math.round(screenshot.requestedViewport.height * expectedRasterScale));
  }
}

assertRun(before, 'before');
assertRun(after, 'after');

const currentPublicTreeSha256 = hashDirectory(path.join(ROOT, 'public'));
const currentPublicDiffSha256 = sha256(execFileSync('git', ['diff', '--binary', '--', 'public'], {
  cwd: ROOT,
  maxBuffer: 64 * 1024 * 1024,
}));
assert.equal(after.source.publicTreeSha256, currentPublicTreeSha256,
  'candidate report matches the current public tree');
assert.equal(after.source.workingPublicDiffSha256, currentPublicDiffSha256,
  'candidate report matches the current public diff');

const beforeByFile = new Map(before.screenshots.map(screenshot => [basename(screenshot.file), screenshot]));
const comparisons = after.screenshots.filter(afterShot => beforeByFile.has(basename(afterShot.file))).map(afterShot => {
  const key = basename(afterShot.file);
  const beforeShot = beforeByFile.get(key);
  const beforeMetrics = beforeShot.metrics;
  const afterMetrics = afterShot.metrics;
  return {
    state: afterShot.state,
    page: key.split('-')[0],
    theme: afterMetrics.theme,
    viewport: afterMetrics.viewport,
    before: {
      file: beforeShot.file,
      dpi: beforeShot.dpi,
      cardBounds: beforeMetrics.cardBounds,
      titleBounds: beforeMetrics.titleBounds,
      contentBounds: beforeMetrics.contentBounds,
      computedMaxWidth: beforeMetrics.computedMaxWidth,
      pageHorizontalOverflow: beforeMetrics.pageHorizontalOverflow,
      visibleErrors: beforeMetrics.visibleErrors,
      openPicker: beforeMetrics.openPicker,
      openPickerBounds: beforeMetrics.openPickerBounds,
      nativeSelectsInSettings: beforeMetrics.nativeSelectsInSettings,
      customPickersInSettings: beforeMetrics.customPickersInSettings,
      fontScale: beforeMetrics.fontScale,
      appearanceStatus: beforeMetrics.appearanceStatus,
    },
    after: {
      file: afterShot.file,
      dpi: afterShot.dpi,
      cardBounds: afterMetrics.cardBounds,
      titleBounds: afterMetrics.titleBounds,
      contentBounds: afterMetrics.contentBounds,
      computedMaxWidth: afterMetrics.computedMaxWidth,
      settingsMaxWidthToken: afterMetrics.settingsMaxWidthToken,
      shared880Applied: afterMetrics.shared880Applied,
      pageHorizontalOverflow: afterMetrics.pageHorizontalOverflow,
      visibleErrors: afterMetrics.visibleErrors,
      openPicker: afterMetrics.openPicker,
      openPickerBounds: afterMetrics.openPickerBounds,
      nativeSelectsInSettings: afterMetrics.nativeSelectsInSettings,
      customPickersInSettings: afterMetrics.customPickersInSettings,
      fontScale: afterMetrics.fontScale,
      appearanceStatus: afterMetrics.appearanceStatus,
    },
    deltas: {
      cardWidth: beforeMetrics.cardBounds && afterMetrics.cardBounds
        ? Math.round((afterMetrics.cardBounds.width - beforeMetrics.cardBounds.width) * 100) / 100
        : null,
      contentLeft: Number.isFinite(beforeMetrics.contentLeft) && Number.isFinite(afterMetrics.contentLeft)
        ? Math.round((afterMetrics.contentLeft - beforeMetrics.contentLeft) * 100) / 100
        : null,
      contentRight: Number.isFinite(beforeMetrics.contentRight) && Number.isFinite(afterMetrics.contentRight)
        ? Math.round((afterMetrics.contentRight - beforeMetrics.contentRight) * 100) / 100
        : null,
      contentHeight: beforeMetrics.contentBounds && afterMetrics.contentBounds
        ? Math.round((afterMetrics.contentBounds.height - beforeMetrics.contentBounds.height) * 100) / 100
        : null,
    },
  };
});
const afterOnly = after.screenshots
  .filter(screenshot => !beforeByFile.has(basename(screenshot.file)))
  .map(screenshot => ({
    file: screenshot.file,
    state: screenshot.state,
    page: basename(screenshot.file).split('-')[0],
    openPicker: screenshot.metrics.openPicker,
    nativeSelectsInSettings: screenshot.metrics.nativeSelectsInSettings,
    customPickersInSettings: screenshot.metrics.customPickersInSettings,
  }));
const beforeOnly = before.screenshots
  .filter(screenshot => !after.screenshots.some(afterShot => basename(afterShot.file) === basename(screenshot.file)))
  .map(screenshot => ({
    file: screenshot.file,
    state: screenshot.state,
    page: basename(screenshot.file).split('-')[0],
    openPicker: screenshot.metrics.openPicker,
    nativeSelectsInSettings: screenshot.metrics.nativeSelectsInSettings,
    customPickersInSettings: screenshot.metrics.customPickersInSettings,
  }));
assert.equal(comparisons.length, 28, 'paired scenario count');
assert.deepEqual(beforeOnly.map(item => basename(item.file)), [
  'project-dark-700x600-fallback-native-control.png',
], 'before-only native fallback scenario');
assert.deepEqual(afterOnly.map(item => basename(item.file)), [
  'project-dark-700x600-fallback-picker-open.png',
  'project-dark-700x600-default-model-picker-open.png',
  'project-dark-700x600-thinking-picker-open.png',
  'runtimeProfile-dark-700x600-profile-picker-open.png',
], 'after-only picker scenarios');

const measured = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  renderer: {
    engine: 'Electron',
    electron: after.platform.electron,
    chrome: after.platform.chrome,
    platform: after.platform.os + '-' + after.platform.arch,
    harness: after.harness,
  },
  baselineArchive: {
    commit: before.source.commit,
    path: before.source.publicRoot,
    command: 'git archive --format=tar --output=$archive 6518da650cf7375fa422b41d53cc07b58aa0166a -- public; tar -xf $archive -C $baselineWorld',
    archiveSha256: '81828eb992f589f7d9b3ae2e09dec8658a062c7d23a0ca12ec936f14258b9bc6',
    publicTreeSha256: before.source.publicTreeSha256,
  },
  candidate: {
    head: after.source.head,
    sourceCommit: after.source.commit,
    dirty: after.source.dirty,
    publicTreeSha256: after.source.publicTreeSha256,
    workingPublicDiffSha256: after.source.workingPublicDiffSha256,
    verifiedAgainstLiveTreeAtSummary: true,
  },
  coverage: {
    pages: ['appearance', 'info', 'shortcut', 'browser', 'project', 'runtimeProfile'],
    viewports: [
      { width: 1320, height: 820 },
      { width: 700, height: 600 },
    ],
    themes: ['dark', 'light'],
    specialStates: [
      'appearance-dark-700x600-theme-picker-open',
      'appearance-dark-700x600-theme-storage-error',
      'appearance-dark-700x600-font-scale-125',
      'all pages at both themes: 700x600-scrolled-bottom-long-content',
      'browser-dark-700x600-top-and-bottom',
      'project-dark-700x600-controls-and-fallback-picker-open',
      'project-dark-700x600-default-model-picker-open (after only)',
      'project-dark-700x600-thinking-picker-open (after only)',
      'runtimeProfile-dark-700x600-controls',
      'runtimeProfile-dark-700x600-profile-picker-open (after only)',
      'appearance-dark-700x600-font-and-page-zoom-125',
      'shortcut-dark-700x600-conflict-error',
      'info-light-700x600-diagnostics-error',
    ],
    screenshotsPerRun: after.screenshots.length,
    totalScreenshots: before.screenshots.length + after.screenshots.length,
  },
  checks: {
    rendererConsoleErrors: {
      before: before.rendererConsoleErrors.length,
      after: after.rendererConsoleErrors.length,
    },
    horizontalOverflow: {
      before: comparisons.filter(item => item.before.pageHorizontalOverflow).length,
      after: comparisons.filter(item => item.after.pageHorizontalOverflow).length,
    },
    shared880AppliedAfter: comparisons
      .filter(item => item.state === 'top')
      .every(item => item.after.shared880Applied === true),
    pickerOpenBefore: comparisons.find(item => item.state === 'theme-picker-open')?.before.openPicker === true,
    pickerOpenAfter: comparisons.find(item => item.state === 'theme-picker-open')?.after.openPicker === true,
    appearanceErrorBefore: comparisons.find(item => item.state === 'theme-storage-error')?.before.visibleErrors.length > 0,
    appearanceErrorAfter: comparisons.find(item => item.state === 'theme-storage-error')?.after.visibleErrors.length > 0,
    fontScale125Before: comparisons.find(item => item.state === 'font-scale-125')?.before.fontScale === '1.25',
    fontScale125After: comparisons.find(item => item.state === 'font-scale-125')?.after.fontScale === '1.25',
    projectNativeSelectsBefore: comparisons
      .find(item => item.state === 'controls' && item.page === 'project')?.before.nativeSelectsInSettings,
    projectCustomPickersAfter: comparisons
      .find(item => item.state === 'controls' && item.page === 'project')?.after.customPickersInSettings,
    fallbackNativeControlBefore: beforeOnly
      .find(item => item.state === 'fallback-native-control' && item.page === 'project')
      ?.nativeSelectsInSettings > 0,
    fallbackPickerAfter: afterOnly
      .find(item => item.state === 'fallback-picker-open' && item.page === 'project')?.openPicker === true,
    runtimeNativeSelectsBefore: comparisons
      .find(item => item.state === 'controls' && item.page === 'runtimeProfile')?.before.nativeSelectsInSettings,
    runtimeCustomPickersAfter: comparisons
      .find(item => item.state === 'controls' && item.page === 'runtimeProfile')?.after.customPickersInSettings,
    afterOnlyPickers: afterOnly.every(item => item.openPicker === true),
    zoom125Captured: comparisons.some(item =>
      item.state === 'font-and-page-zoom-125'
      && item.after.dpi.electronZoomFactor === 1.25
      && item.after.dpi.rendererDevicePixelRatio === 1.25
      && item.after.dpi.captureToCssScale.x === 1.25
      && item.after.dpi.captureToCssScale.y === 1.25),
    shortcutConflictBefore: comparisons.find(item => item.state === 'conflict-error')?.before.visibleErrors.length > 0,
    shortcutConflictAfter: comparisons.find(item => item.state === 'conflict-error')?.after.visibleErrors.length > 0,
    infoErrorBefore: comparisons.find(item => item.state === 'diagnostics-error')?.before.visibleErrors.length > 0,
    infoErrorAfter: comparisons.find(item => item.state === 'diagnostics-error')?.after.visibleErrors.length > 0,
  },
  screenshots: {
    before: before.screenshots,
    after: after.screenshots,
  },
  beforeOnly,
  afterOnly,
  comparisons,
};

fs.writeFileSync(path.join(__dirname, 'measurements.json'), JSON.stringify(measured, null, 2) + '\n');
console.log(`wrote measurements.json with ${comparisons.length} before/after scenarios`);
