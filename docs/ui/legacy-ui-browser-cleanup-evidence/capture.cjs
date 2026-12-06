'use strict';

/*
 * Opt-in true-Electron evidence capture for the legacy settings UI cleanup.
 *
 * The script loads an untouched `public/` tree through the repository's offline
 * visual harness, drives the production application in Electron, captures
 * rendered frames, and records geometry from the live DOM. It does not use
 * jsdom, start Pi, call a model, or use real user data.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');

function arg(name, fallback = '') {
  const prefix = `--${name}=`;
  return process.argv.findLast(value => value.startsWith(prefix))?.slice(prefix.length) || fallback;
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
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

function gitOutput(args) {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

const publicRoot = path.resolve(arg('public-root', path.join(ROOT, 'public')));
const evidenceRoot = path.resolve(arg('evidence', path.join(ROOT, '.shots', 'legacy-ui-browser-cleanup')));
const label = arg('label', 'working');
const sourceKind = arg('source-kind', label);
const sourceCommit = arg('source-commit', '');
const electronExecutable = process.env.ELECTRON_EXECUTABLE || require('electron');

if (!process.versions.electron) {
  if (!fs.existsSync(path.join(publicRoot, 'index.html'))) {
    throw new Error(`Missing public tree: ${publicRoot}`);
  }
  fs.mkdirSync(evidenceRoot, { recursive: true });
  const currentCommit = gitOutput(['rev-parse', 'HEAD']).trim();
  const publicDiff = gitOutput(['diff', '--binary', '--', 'public']);
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-legacy-ui-evidence-'));
  const temporaryEvidence = path.join(world, 'evidence');
  fs.mkdirSync(temporaryEvidence, { recursive: true });
  if (process.platform === 'win32') {
    try {
      execFileSync('icacls', [world, '/setintegritylevel', '(OI)(CI)L'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch {}
  }
  const env = {
    ...process.env,
    PI_GUI_EVIDENCE_WORLD: world,
    PI_GUI_EVIDENCE_PUBLIC_ROOT: publicRoot,
    PI_GUI_EVIDENCE_OUT: temporaryEvidence,
    PI_GUI_EVIDENCE_LOGICAL_OUT: evidenceRoot,
    PI_GUI_EVIDENCE_LABEL: label,
    PI_GUI_EVIDENCE_SOURCE_KIND: sourceKind,
    PI_GUI_EVIDENCE_SOURCE_COMMIT: sourceCommit || currentCommit,
    PI_GUI_EVIDENCE_HEAD: currentCommit,
    PI_GUI_EVIDENCE_PUBLIC_DIFF_SHA256: sha256(publicDiff),
    PI_GUI_EVIDENCE_PUBLIC_TREE_SHA256: hashDirectory(publicRoot),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronExecutable, [__filename, '--no-sandbox', '--disable-gpu'], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  child.once('error', error => {
    console.error(error);
    process.exitCode = 1;
  });
  child.once('exit', code => {
    if (code === 0) {
      fs.rmSync(evidenceRoot, { recursive: true, force: true });
      fs.cpSync(temporaryEvidence, evidenceRoot, { recursive: true, force: true });
    }
    fs.rm(env.PI_GUI_EVIDENCE_WORLD, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }, () => {});
    process.exitCode = code ?? 1;
  });
} else {
  const { app, BrowserWindow, ipcMain, screen } = require('electron');
  const world = process.env.PI_GUI_EVIDENCE_WORLD;
  const output = process.env.PI_GUI_EVIDENCE_OUT;
  const logicalOutput = process.env.PI_GUI_EVIDENCE_LOGICAL_OUT;
  const source = {
    label: process.env.PI_GUI_EVIDENCE_LABEL,
    kind: process.env.PI_GUI_EVIDENCE_SOURCE_KIND,
    commit: process.env.PI_GUI_EVIDENCE_SOURCE_COMMIT,
    head: process.env.PI_GUI_EVIDENCE_HEAD,
    publicRoot: process.env.PI_GUI_EVIDENCE_PUBLIC_ROOT,
    publicTreeSha256: process.env.PI_GUI_EVIDENCE_PUBLIC_TREE_SHA256,
    workingPublicDiffSha256: process.env.PI_GUI_EVIDENCE_PUBLIC_DIFF_SHA256,
    dirty: process.env.PI_GUI_EVIDENCE_LABEL !== 'before',
  };

  app.on('window-all-closed', () => {});
  const forcedDeviceScaleFactor = 1;
  app.commandLine.appendSwitch('force-device-scale-factor', String(forcedDeviceScaleFactor));
  if (!world || !fs.existsSync(world)) throw new Error('Missing isolated Electron world');
  app.setPath('userData', world);

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function run() {
    fs.mkdirSync(output, { recursive: true });
    await app.whenReady();

    const harness = spawn(process.execPath, [path.join(ROOT, 'tests', 'visual-harness.cjs')], {
      cwd: world,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        HARNESS_PORT: '0',
        VISUAL_PUBLIC_ROOT: source.publicRoot,
        VISUAL_UPLOAD_DIR: path.join(world, 'uploads'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const harnessDiagnostics = [];
    harness.stderr.on('data', chunk => harnessDiagnostics.push(String(chunk)));

    const origin = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('visual harness startup timeout')), 20_000);
      harness.stdout.on('data', chunk => {
        const match = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);
        if (!match) return;
        clearTimeout(timer);
        resolve(match[0]);
      });
      harness.once('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      harness.once('exit', code => {
        clearTimeout(timer);
        reject(new Error(`visual harness exited before startup: ${code}`));
      });
    });

    for (let attempt = 0; attempt < 120; attempt += 1) {
      try {
        const response = await fetch(origin + '/api/status');
        if (response.ok) break;
      } catch {}
      await sleep(100);
    }

    const rendererErrors = [];
    const evidenceThemeSnapshot = Object.freeze({
      preference: 'dark',
      resolved: 'dark',
      revision: 1,
    });
    ipcMain.on('pi-gui:theme-snapshot', event => {
      event.returnValue = evidenceThemeSnapshot;
    });
    ipcMain.handle('pi-gui:theme-set', () => ({ ok: false }));

    const win = new BrowserWindow({
      width: 1320,
      height: 820,
      useContentSize: true,
      show: false,
      autoHideMenuBar: true,
      backgroundColor: '#18181b',
      webPreferences: {
        preload: path.join(ROOT, 'electron', 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        additionalArguments: ['--pi-gui-font-bridge', '--pi-gui-theme-bridge'],
        backgroundThrottling: false,
      },
    });
    win.webContents.on('console-message', (_event, level, message) => {
      if (level >= 3 && !message.includes('Electron Security Warning')) {
        rendererErrors.push(message);
      }
    });
    win.webContents.on('render-process-gone', (_event, details) => {
      rendererErrors.push(`render-process-gone:${details.reason}`);
    });

    const read = expression => win.webContents.executeJavaScript(expression);

    function displayDpi() {
      const display = screen.getPrimaryDisplay();
      return {
        forcedDeviceScaleFactor,
        electronZoomFactor: win.webContents.getZoomFactor(),
        primaryDisplay: {
          id: display.id,
          scaleFactor: display.scaleFactor,
          size: display.size,
          bounds: display.bounds,
          workArea: display.workArea,
        },
      };
    }

    async function waitFor(expression, description, attempts = 160) {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (await read(expression).catch(() => false)) return;
        await sleep(50);
      }
      const state = await read(`(() => ({
        view: document.querySelector('#workspace')?.dataset.workspaceView,
        menuHidden: document.querySelector('#globalMoreMenu')?.hidden,
        title: document.querySelector('.settings-detail-card > h3')?.textContent,
        errors: [...document.querySelectorAll('[role="alert"]')].filter(node => !node.hidden).map(node => node.textContent),
      }))()`).catch(error => ({ error: String(error) }));
      throw new Error(`timeout waiting for ${description}: ${JSON.stringify(state)}`);
    }

    async function click(expression) {
      await read(`(() => { const node = (${expression}); if (!node) return false; node.click(); return true; })()`);
    }

    async function pressEscape() {
      for (const type of ['keyDown', 'keyUp']) {
        await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
          type,
          key: 'Escape',
          code: 'Escape',
          windowsVirtualKeyCode: 27,
        });
      }
    }

    async function waitForPickerRemoval() {
      await waitFor(
        `!document.querySelector('.ds-picker-menu[role="listbox"], .settings-theme-menu-anchored, .pi-anchored-menu')`,
        'picker retirement',
      );
    }

    async function setViewport(width, height) {
      win.setContentSize(width, height, false);
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const actual = await read('({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })');
        if (actual.width === width && actual.height === height) return actual;
        await sleep(50);
      }
      const actual = await read('({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })');
      throw new Error(`viewport mismatch: requested ${width}x${height}, got ${JSON.stringify(actual)}`);
    }

    async function setZoomViewport(width, height, zoomFactor) {
      win.webContents.setZoomFactor(zoomFactor);
      win.setContentSize(Math.round(width * zoomFactor), Math.round(height * zoomFactor), false);
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const actual = await read(`({
          width: innerWidth,
          height: innerHeight,
          dpr: devicePixelRatio,
          zoom: ${zoomFactor},
        })`);
        if (actual.width === width && actual.height === height) {
          if (Math.abs(win.webContents.getZoomFactor() - zoomFactor) > 0.001) {
            throw new Error(`zoom mismatch: requested ${zoomFactor}, got ${win.webContents.getZoomFactor()}`);
          }
          return actual;
        }
        await sleep(50);
      }
      const actual = await read('({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })');
      throw new Error(`zoom viewport mismatch: requested ${width}x${height} @ ${zoomFactor}, got ${JSON.stringify(actual)}`);
    }

    async function resetZoomViewport(width, height) {
      win.webContents.setZoomFactor(1);
      await setViewport(width, height);
    }

    async function setTheme(theme) {
      await read(`(() => {
        document.documentElement.dataset.theme = ${JSON.stringify(theme)};
        document.documentElement.style.colorScheme = ${JSON.stringify(theme)};
      })()`);
      await waitFor(`document.documentElement.dataset.theme === ${JSON.stringify(theme)}`, `${theme} theme`);
      await sleep(100);
    }

    const panes = {
      appearance: {
        nav: '#navAppearance',
        ready: `!!document.querySelector('.appearance-card')`,
        title: '.appearance-card > h3',
        content: '.appearance-body',
      },
      info: {
        nav: '#navInfo',
        ready: `!!document.querySelector('.about-settings-card') &&
          !document.querySelector('.about-hero-version')?.textContent?.includes('读取中')`,
        title: '.about-settings-card > h3',
        content: '.about-hero',
      },
      shortcut: {
        nav: '#navShortcutHelp',
        ready: `!!document.querySelector('.shortcut-settings-page') &&
          document.querySelectorAll('.shortcut-row').length === 8`,
        title: '.shortcut-settings-page > h3',
        content: '.shortcut-map',
      },
      browser: {
        nav: '#navBrowser',
        ready: `!!document.querySelector('.browser-settings-card')`,
        title: ':scope > .settings-page-title',
        content: ':scope > .settings-card-block',
      },
      project: {
        nav: '#navAppearance',
        ready: `!!document.querySelector('#modal:not([hidden]) #modalCard .project-config-picker, #modal:not([hidden]) #modalCard select')`,
        title: ':scope > h3',
        content: '.modal-desc',
      },
      runtimeProfile: {
        nav: '#navAppearance',
        ready: `!!document.querySelector('#evidenceRuntimeProfileFixture')`,
        title: '#evidenceRuntimeProfileFixture > h3',
        content: '#evidenceRuntimeProfileFixture .runtime-browser-workbench',
      },
    };

    async function openPane(kind) {
      const pane = panes[kind];
      if (await read(`document.querySelector('#globalMoreMenu')?.hidden`)) {
        await click(`document.querySelector('#navGlobalMore')`);
      }
      await waitFor(`!document.querySelector('#globalMoreMenu')?.hidden`, 'settings menu');
      await click(`document.querySelector(${JSON.stringify(pane.nav)})`);
      await waitFor(pane.ready, `${kind} pane`);
      await read(`document.querySelector('.settings-detail').scrollTop = 0`);
      await sleep(180);
    }

    async function openProjectSettingsFixture() {
      await read(`(async () => {
        const { S } = await import('/state.js');
        S.hasProject = true;
        S.cwd = S.cwd || 'C:/pi-GUI';
        S.workspaceGeneration ??= 1;
        window.__piGuiEvidenceOriginalModels = S.models;
        S.models = [
          {
            provider: 'fixture-provider',
            providerId: 'fixture-provider',
            id: 'fixture-model',
            modelId: 'fixture-model',
            name: 'Fixture Model',
            input: ['text'],
            capabilities: { toolCalling: true, reasoning: false, streaming: true },
          },
        ];
        window.__piGuiEvidenceOriginalFetch = window.fetch;
        window.fetch = (input, init = {}) => {
          const url = String(input);
          const method = String(init.method || 'GET').toUpperCase();
          if (url.includes('/api/project-config') && method === 'GET') {
            return Promise.resolve(new Response(JSON.stringify({
              ok: true,
              hasProject: true,
              cwd: S.cwd,
              config: {
                version: 2,
                model: null,
                thinking: 'off',
                instructions: '',
                ignore: [],
                commands: [],
                fallback: { enabled: false, chain: [] },
              },
              defaults: {},
              thinkingLevels: ['off', 'high', 'max'],
              env: {},
              limits: { instructions: 32768 },
              warnings: [],
            }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }));
          }
          return window.__piGuiEvidenceOriginalFetch(input, init);
        };
        const { openProjectSettings } = await import('/project-config.js');
        await openProjectSettings();
        return true;
      })()`);
      await waitFor(panes.project.ready, 'project settings fixture');
    }

    async function closeProjectSettingsFixture() {
      const opened = await read(`Boolean(document.querySelector('#modal:not([hidden]) #modalCard'))`);
      if (opened) {
        await click(`[...document.querySelectorAll('#modalCard .modal-actions button')]
          .find(button => button.textContent.trim() === '取消')`);
        await waitFor(`document.querySelector('#modal')?.hidden !== false`, 'project settings close');
      }
      await read(`(() => {
        if (window.__piGuiEvidenceOriginalModels) {
          import('/state.js').then(({ S }) => {
            S.models = window.__piGuiEvidenceOriginalModels;
          });
        }
        delete window.__piGuiEvidenceOriginalModels;
        if (window.__piGuiEvidenceOriginalFetch) window.fetch = window.__piGuiEvidenceOriginalFetch;
        delete window.__piGuiEvidenceOriginalFetch;
        return true;
      })()`);
    }

    async function mountRuntimeProfileFixture() {
      await read(`(async () => {
        const { createBrowserTabsToolbar } = await import('/browser-tabs-toolbar.js');
        const host = document.createElement('section');
        host.id = 'evidenceRuntimeProfileFixture';
        host.className = 'settings-detail-card modal-card';
        host.style.cssText = [
          'position:fixed',
          'left:max(12px, calc(50% - 260px))',
          'top:150px',
          'z-index:1200',
          'width:min(520px, calc(100vw - 24px))',
          'padding:16px',
          'background:var(--ds-bg-elevated)',
          'border:1px solid var(--ds-border-default)',
          'border-radius:var(--ds-radius-12)',
          'box-shadow:var(--ds-shadow-overlay)',
        ].join(';');
        const heading = document.createElement('h3');
        heading.textContent = 'Runtime Browser Profile';
        const workbench = document.createElement('div');
        workbench.className = 'runtime-browser-workbench';
        const viewport = document.createElement('div');
        viewport.className = 'rp-viewport';
        viewport.style.minHeight = '108px';
        const toolbar = createBrowserTabsToolbar({
          createTab: async () => ({ ok: true, tabId: 'fixture-new' }),
          navigate: async () => ({ ok: true }),
          selectTab: async () => ({ ok: true }),
          closeTab: async () => ({ ok: true }),
        }, viewport);
        toolbar.setProfiles({
          available: true,
          defaultProfileId: 'default',
          profiles: [
            { id: 'default', name: 'Default' },
            { id: 'work', name: 'Work' },
          ],
        });
        toolbar.update({
          activeTabId: 'fixture-tab',
          tabs: [{ id: 'fixture-tab', profileId: 'default', url: 'https://example.test/', title: 'Example' }],
        });
        workbench.append(toolbar.row, toolbar.profile, viewport);
        host.append(heading, workbench);
        document.body.append(host);
        window.__piGuiEvidenceRuntimeToolbar = toolbar;
        return true;
      })()`);
      await waitFor(panes.runtimeProfile.ready, 'runtime Browser Profile fixture');
    }

    async function unmountRuntimeProfileFixture() {
      await read(`(() => {
        window.__piGuiEvidenceRuntimeToolbar?.dispose();
        document.querySelector('#evidenceRuntimeProfileFixture')?.remove();
        delete window.__piGuiEvidenceRuntimeToolbar;
        return true;
      })()`);
    }

    function round(value) {
      return Math.round(value * 100) / 100;
    }

    async function measure(kind, extra = {}) {
      const page = panes[kind];
      return read(`(() => {
        const round = value => Math.round(value * 100) / 100;
        const bounds = node => {
          if (!node) return null;
          const rect = node.getBoundingClientRect();
          return {
            left: round(rect.left),
            right: round(rect.right),
            top: round(rect.top),
            bottom: round(rect.bottom),
            width: round(rect.width),
            height: round(rect.height),
          };
        };
        const host = document.querySelector('.settings-detail');
        const modalCard = document.querySelector('#modal:not([hidden]) #modalCard');
        const card = modalCard || host?.querySelector(':scope > .settings-detail-card');
        const title = card?.querySelector(${JSON.stringify(page.title)});
        const content = card?.querySelector(${JSON.stringify(page.content)});
        const rows = modalCard
          ? [...card.children].filter(node => node !== title)
          : [...(card?.querySelectorAll(':scope > .settings-card-block, :scope > .shortcut-map, :scope > .about-update-panel, :scope > .settings-page-desc, :scope > .modal-actions') || [])];
        const rowBounds = rows.map(bounds).filter(Boolean);
        const computed = card ? getComputedStyle(card) : null;
        const hostStyle = host ? getComputedStyle(host) : null;
        const maxWidth = computed?.maxWidth || '';
        const maxWidthPx = maxWidth.endsWith('px') ? Number.parseFloat(maxWidth) : null;
        const openMenu = document.querySelector('.ds-picker-menu[role="listbox"], .settings-theme-menu-anchored.is-open, .pi-anchored-menu.is-open');
        const activePickerTrigger = openMenu
          ? document.querySelector('[aria-controls="' + openMenu.id + '"]')
          : null;
        const appearanceStatus = document.querySelector('.appearance-status');
        return {
          pageTitle: title?.textContent?.trim() || null,
          viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
          theme: document.documentElement.dataset.theme || null,
          hostBounds: bounds(host),
          modalBounds: bounds(modalCard),
          cardBounds: bounds(card),
          titleBounds: bounds(title),
          contentBounds: bounds(content),
          rowBounds,
          contentLeft: rowBounds.length ? Math.min(...rowBounds.map(item => item.left)) : null,
          contentRight: rowBounds.length ? Math.max(...rowBounds.map(item => item.right)) : null,
          computedMaxWidth: maxWidth,
          computedMaxWidthPx: maxWidthPx,
          settingsMaxWidthToken: hostStyle?.getPropertyValue('--settings-detail-content-max').trim() || null,
          shared880Applied: maxWidthPx === 880 && Boolean(card) && card.getBoundingClientRect().width <= 880.5,
          pageHorizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
          cardHorizontalOverflow: Boolean(card && card.scrollWidth > card.clientWidth + 1),
          scroll: {
            top: round(host?.scrollTop || 0),
            height: round(host?.scrollHeight || 0),
            client: round(host?.clientHeight || 0),
          },
          openPicker: Boolean(openMenu),
          openPickerBounds: bounds(openMenu),
          openPickerTriggerText: activePickerTrigger?.textContent?.trim() || null,
          rootFontSize: getComputedStyle(document.documentElement).fontSize,
          fontScale: getComputedStyle(document.documentElement).getPropertyValue('--font-scale').trim() || null,
          appearanceStatus: appearanceStatus ? {
            text: appearanceStatus.textContent.trim(),
            hidden: appearanceStatus.hidden,
            error: appearanceStatus.classList.contains('is-error'),
            warning: appearanceStatus.classList.contains('is-warning'),
          } : null,
          visibleErrors: [...new Set([
            ...document.querySelectorAll('[role="alert"], .shortcut-error, .about-hero-error, .appearance-status.is-error'),
          ])]
            .filter(node => !node.hidden && getComputedStyle(node).display !== 'none')
            .map(node => node.textContent.trim()),
          nativeSelectsInSettings: document.querySelectorAll('.settings-detail-card select, #modalCard select').length,
          customPickersInSettings: document.querySelectorAll('.settings-detail-card .ds-picker-trigger, #modalCard .ds-picker-trigger').length,
          projectModelPicker: Boolean(document.querySelector('#modalCard .project-config-picker .ds-picker-trigger, #modalCard select')),
          fallbackPicker: Boolean(document.querySelector('#modalCard .fallback-model-picker .ds-picker-trigger')),
        };
      })()`);
    }

    const shots = [];
    async function shot(kind, theme, width, height, state) {
      await sleep(180);
      await read(`new Promise(resolve => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve(true);
        };
        requestAnimationFrame(() => requestAnimationFrame(finish));
        setTimeout(finish, 500);
      })`);
      win.webContents.invalidate();
      await sleep(50);
      const image = await win.webContents.capturePage();
      const bytes = image.toPNG();
      const stem = `${kind}-${theme}-${width}x${height}-${state}`;
      const file = path.join(output, stem + '.png');
      fs.writeFileSync(file, bytes);
      const metrics = await measure(kind, { state });
      const dpi = displayDpi();
      const record = {
        file: path.relative(ROOT, path.join(logicalOutput, stem + '.png')).split(path.sep).join('/'),
        bytes: bytes.length,
        sha256: sha256(bytes),
        state,
        requestedViewport: { width, height },
        capturedImageSize: { width: image.getSize().width, height: image.getSize().height },
        dpi: {
          ...dpi,
          rendererDevicePixelRatio: metrics.viewport.dpr,
          captureToCssScale: {
            x: round(image.getSize().width / metrics.viewport.width),
            y: round(image.getSize().height / metrics.viewport.height),
          },
        },
        metrics,
      };
      shots.push(record);
      console.log(`shot ${path.basename(file)} ${JSON.stringify(metrics.viewport)}`);
    }

    try {
      await win.loadURL(origin);
      await waitFor(`document.querySelector('#connText')?.textContent === '已连接'`, 'offline fixture connection');
      win.showInactive();
      win.webContents.debugger.attach('1.3');
      await sleep(250);

      for (const { width, height } of [{ width: 1320, height: 820 }, { width: 700, height: 600 }]) {
        for (const theme of ['dark', 'light']) {
          await setViewport(width, height);
          await setTheme(theme);
          for (const kind of ['appearance', 'info', 'shortcut']) {
            await openPane(kind);
            await shot(kind, theme, width, height, 'top');
          }
        }
      }

      await setViewport(700, 600);
      await setTheme('dark');
      await openPane('appearance');
      await click(`document.querySelector('.settings-theme-trigger')`);
      await waitFor(
        `!!document.querySelector('.settings-theme-menu-anchored.is-open, .pi-anchored-menu.is-open')`,
        'appearance theme picker open',
      );
      await shot('appearance', 'dark', 700, 600, 'theme-picker-open');
      await pressEscape();
      await waitForPickerRemoval();

      // The production desktop theme bridge is enabled above. Its fixture handler
      // rejects writes so the real Appearance error branch is rendered.
      await click(`document.querySelector('.settings-theme-trigger')`);
      await waitFor(
        `!!document.querySelector('.settings-theme-menu-anchored.is-open, .pi-anchored-menu.is-open')`,
        'appearance theme picker reopen for error',
      );
      await click(`document.querySelector('[data-theme-option="light"]')`);
      await waitFor(
        `document.querySelector('.appearance-status')?.classList.contains('is-error') === true`,
        'appearance storage error',
      );
      await read(`document.querySelector('.appearance-status')?.scrollIntoView({ block: 'center' })`);
      await shot('appearance', 'dark', 700, 600, 'theme-storage-error');

      await read(`(() => {
        const slider = document.querySelector('[aria-label="字体缩放滑块"]');
        slider.value = '125';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        slider.dispatchEvent(new Event('change', { bubbles: true }));
        slider.closest('.appearance-size-row')?.scrollIntoView({ block: 'center' });
        return true;
      })()`);
      await waitFor(
        `getComputedStyle(document.documentElement).getPropertyValue('--font-scale').trim() === '1.25'`,
        '125 percent font scale',
      );
      await shot('appearance', 'dark', 700, 600, 'font-scale-125');
      await read(`(() => {
        const slider = document.querySelector('[aria-label="字体缩放滑块"]');
        slider.value = '100';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        slider.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      await waitFor(
        `getComputedStyle(document.documentElement).getPropertyValue('--font-scale').trim() === '1.00'`,
        '100 percent font scale reset',
      );

      for (const theme of ['dark', 'light']) {
        await setTheme(theme);
        for (const kind of ['appearance', 'info', 'shortcut']) {
          await openPane(kind);
          await read(`document.querySelector('.settings-detail').scrollTop =
            document.querySelector('.settings-detail').scrollHeight`);
          await sleep(180);
          await shot(kind, theme, 700, 600, 'scrolled-bottom-long-content');
        }
      }

      await setTheme('dark');
      await openPane('shortcut');
      await read(`document.querySelector('.shortcut-row[data-shortcut-id="view-chat"] .shortcut-recorder').click()`);
      await waitFor(
        `document.querySelector('.shortcut-row[data-shortcut-id="view-chat"] .shortcut-recorder')
          ?.getAttribute('aria-pressed') === 'true'`,
        'shortcut recording state',
      );
      for (const type of ['keyDown', 'keyUp']) {
        await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
          type,
          key: 'G',
          code: 'KeyG',
          windowsVirtualKeyCode: 71,
          modifiers: 10,
        });
      }
      await waitFor(
        `!document.querySelector('.shortcut-row[data-shortcut-id="view-chat"] .shortcut-error')?.hidden`,
        'shortcut conflict error',
      );
      await read(`document.querySelector('.shortcut-row[data-shortcut-id="view-chat"]')
        .scrollIntoView({ block: 'center' })`);
      await sleep(160);
      await shot('shortcut', 'dark', 700, 600, 'conflict-error');

      await setTheme('light');
      await read(`(() => {
        window.__piGuiEvidenceOriginalFetch = window.fetch;
        window.fetch = (input, init) => {
          if (String(input) === '/api/diagnostics') {
            return Promise.resolve(new Response(JSON.stringify({ ok: false, error: 'offline evidence failure' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            }));
          }
          return window.__piGuiEvidenceOriginalFetch(input, init);
        };
      })()`);
      await openPane('info');
      await waitFor(`!document.querySelector('.about-hero-error')?.hidden`, 'about diagnostic error');
      await shot('info', 'light', 700, 600, 'diagnostics-error');
      await read(`(() => {
        window.fetch = window.__piGuiEvidenceOriginalFetch;
        return true;
      })()`);

      await openPane('browser');
      await waitFor(`document.querySelectorAll('.browser-settings-card .ds-picker-trigger').length === 7`,
        'browser settings shared pickers');
      await shot('browser', 'dark', 700, 600, 'top');
      await read(`document.querySelector('.settings-detail').scrollTop =
        document.querySelector('.settings-detail').scrollHeight`);
      await shot('browser', 'dark', 700, 600, 'scrolled-bottom-long-content');

      await openProjectSettingsFixture();
      await shot('project', 'dark', 700, 600, 'controls');
      const hasFallbackPicker = await read(
        `!!document.querySelector('#modalCard .fallback-model-picker .ds-picker-trigger')`,
      );
      if (hasFallbackPicker) {
        await read(`document.querySelector('#modalCard .fallback-model-picker .ds-picker-trigger')
          .scrollIntoView({ block: 'center' })`);
        await click(`document.querySelector('#modalCard .fallback-model-picker .ds-picker-trigger')`);
        await waitFor(`!!document.querySelector('.ds-picker-menu[role="listbox"]')`,
          'project fallback picker open');
        await shot('project', 'dark', 700, 600, 'fallback-picker-open');
        await pressEscape();
        await waitForPickerRemoval();
      } else {
        await waitFor(`!!document.querySelector('#modalCard .fallback-settings select')`,
          'project fallback native select');
        await read(`(() => {
          const select = document.querySelector('#modalCard .fallback-settings select');
          select.scrollIntoView({ block: 'center' });
          select.focus();
          return true;
        })()`);
        await shot('project', 'dark', 700, 600, 'fallback-native-control');
      }

      const hasCustomProjectPickers = await read(
        `document.querySelectorAll('#modalCard .project-config-picker .ds-picker-trigger').length === 2`,
      );
      if (hasCustomProjectPickers) {
        await read(`document.querySelectorAll('#modalCard .project-config-picker .ds-picker-trigger')[0]
          .scrollIntoView({ block: 'center' })`);
        await click(`document.querySelectorAll('#modalCard .project-config-picker .ds-picker-trigger')[0]`);
        await waitFor(`!!document.querySelector('.ds-picker-menu[role="listbox"]')`,
          'project default-model picker open');
        await shot('project', 'dark', 700, 600, 'default-model-picker-open');
        await pressEscape();
        await waitForPickerRemoval();

        await read(`document.querySelectorAll('#modalCard .project-config-picker .ds-picker-trigger')[1]
          .scrollIntoView({ block: 'center' })`);
        await click(`document.querySelectorAll('#modalCard .project-config-picker .ds-picker-trigger')[1]`);
        await waitFor(`!!document.querySelector('.ds-picker-menu[role="listbox"]')`,
          'project thinking picker open');
        await shot('project', 'dark', 700, 600, 'thinking-picker-open');
        await pressEscape();
        await waitForPickerRemoval();
      }
      await closeProjectSettingsFixture();

      await mountRuntimeProfileFixture();
      await shot('runtimeProfile', 'dark', 700, 600, 'controls');
      const runtimeProfilePicker = await read(`({
        custom: document.querySelector('#evidenceRuntimeProfileFixture .ds-picker-trigger')?.tagName === 'BUTTON',
        native: document.querySelector('#evidenceRuntimeProfileFixture select')?.tagName === 'SELECT',
      })`);
      if (runtimeProfilePicker.custom) {
        await click(`document.querySelector('#evidenceRuntimeProfileFixture .ds-picker-trigger')`);
        await waitFor(`!!document.querySelector('.ds-picker-menu[role="listbox"]')`,
          'runtime Browser Profile picker open');
        await shot('runtimeProfile', 'dark', 700, 600, 'profile-picker-open');
        await pressEscape();
        await waitForPickerRemoval();
      }
      await unmountRuntimeProfileFixture();

      await setZoomViewport(700, 600, 1.25);
      await setTheme('dark');
      await openPane('appearance');
      await shot('appearance', 'dark', 700, 600, 'font-and-page-zoom-125');
      await resetZoomViewport(700, 600);

      const report = {
        schemaVersion: 1,
        harness: 'tests/visual-harness.cjs',
        renderer: 'Electron',
        capturedAt: new Date().toISOString(),
        platform: {
          os: process.platform,
          arch: process.arch,
          electron: process.versions.electron,
          chrome: process.versions.chrome,
        },
        source,
        screenshots: shots,
        rendererConsoleErrors: rendererErrors,
        harnessStderr: harnessDiagnostics,
      };
      fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
      if (rendererErrors.length) throw new Error('renderer console errors: ' + rendererErrors.join(' | '));
      console.log(`wrote ${shots.length} screenshots and ${path.join(logicalOutput, 'report.json')}`);
    } finally {
      try { win.webContents.debugger.detach(); } catch {}
      win.destroy();
      ipcMain.removeHandler('pi-gui:theme-set');
      ipcMain.removeAllListeners('pi-gui:theme-snapshot');
      harness.kill();
      await sleep(100);
      app.quit();
    }
  }

  app.whenReady().then(run).catch(error => {
    console.error(error);
    app.exit(1);
  });
}
