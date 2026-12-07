const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

(async () => {
  let checks = 0;
  const ok = (label, value) => { assert.ok(value, label); checks++; console.log('  ok  ' + label); };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', pretendToBeVisual: true,
  });
  const { window } = dom;
  const { document } = window;
  Object.assign(global, { window, document, localStorage: window.localStorage, CustomEvent: window.CustomEvent });
  const media = { matches: false, listeners: new Set(),
    addEventListener(type, listener) { this.listeners.add(listener); },
    removeEventListener(type, listener) { this.listeners.delete(listener); },
    change(value) { this.matches = value; for (const listener of [...this.listeners]) listener(); },
  };
  window.matchMedia = () => media;
  const intersections = new Set();
  window.IntersectionObserver = class {
    constructor(callback) { this.callback = callback; this.targets = new Set(); intersections.add(this); }
    observe(target) { this.targets.add(target); }
    unobserve(target) { this.targets.delete(target); }
    disconnect() { this.targets.clear(); intersections.delete(this); }
  };
  window.HTMLElement.prototype.getClientRects = function () {
    return this.isConnected && !this.closest('[hidden],[inert]') ? [{ width: 16, height: 16 }] : [];
  };
  const intersect = (element, visible) => {
    for (const observer of intersections) if (observer.targets.has(element)) {
      observer.callback([{ target: element, isIntersecting: visible, intersectionRatio: visible ? 1 : 0 }]);
    }
  };
  let hidden = false;
  Object.defineProperty(document, 'hidden', { get: () => hidden });
  const sessions = await import('../public/sessions.js');
  const { S } = await import('../public/state.js');
  const { seedRuntimeSnapshot, observeRuntimeFrame, runtimeStore } = await import('../public/runtime-state.js');
  const project = { path: '/fixture', name: 'Fixture' };
  const ids = ['a', 'b'].map(suffix => '00000000-0000-4000-8000-00000000000' + suffix);
  const owner = id => ({ backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: 'main',
    workspaceEpoch: 'epoch', conversationId: id, runtimeId: 'rt-' + id, runtimeGeneration: 'one', sessionId: 'native-' + id });
  const items = ids.map((id, index) => ({ kind: 'project', conversationId: id, revision: 1,
    nativeSessionId: owner(id).sessionId, title: '会话 ' + index, titleRevision: 0, hasHistory: true,
    createdAt: `2026-01-0${index + 1}T00:00:00.000Z`, workspace: { cwd: project.path },
    owner: owner(id), lifecycle: 'ready', activity: 'idle', attention: false, error: null,
  }));
  global.fetch = async () => ({ json: async () => ({ ok: true, sessions: [] }) });
  sessions.setSessionOpenHandler(() => {});
  seedRuntimeSnapshot({ ok: true, backendInstance: 'backend', items });
  S.hasProject = true;
  const projectRow = document.createElement('div');
  projectRow.append(document.createElement('button'));
  projectRow.firstElementChild.className = 'pj-select';
  document.querySelector('#projects').append(projectRow);
  await sessions.renderSidebarSessions(projectRow, project);
  const initialMediaListeners = new Set(media.listeners);
  const row = id => document.querySelector(`.pj-sess[data-conversation-id="${id}"]`);
  const orbit = id => row(id)?.querySelector('.session-orbit');
  const primary = id => row(id).querySelector('.pj-sess-primary');
  const state = (id, patch) => observeRuntimeFrame({ type: 'runtime_state', owner: owner(id),
    item: { ...runtimeStore.get(id).item, ...patch, revision: runtimeStore.get(id).item.revision + 1 } });

  ok('打开空闲会话列表不创建运行指示', ids.every(id => !orbit(id)));
  sessions.setSelectedSession(ids[0]);
  ok('仅打开会话不启动双星', !orbit(ids[0]));
  state(ids[0], { activity: 'running' });
  ok('真实运行在行尾创建两个星点', orbit(ids[0])?.children.length === 2
    && primary(ids[0]).lastElementChild === orbit(ids[0]));
  ok('运行态没有可见运行中文字和旧点，保留可访问名称', !row(ids[0]).textContent.includes('运行中')
    && !row(ids[0]).querySelector('.pj-sess-dot') && primary(ids[0]).getAttribute('aria-label').includes('运行中'));
  await tick();
  intersect(orbit(ids[0]), true);
  ok('进入可见范围后播放', orbit(ids[0]).dataset.playing === 'true');
  state(ids[1], { activity: 'running' });
  state(ids[1], { attention: true });
  ok('真实运行同时保留可见未读点且不恢复旧运行点', Boolean(primary(ids[1]).querySelector('.pj-sess-dot')) && Boolean(orbit(ids[1]))
    && row(ids[1]).dataset.attention === 'true' && primary(ids[1]).getAttribute('aria-label').includes('未读'));
  state(ids[1], { attention: false });
  ok('未读已清除后运行只保留双星', !primary(ids[1]).querySelector('.pj-sess-dot') && Boolean(orbit(ids[1])));
  await tick();
  intersect(orbit(ids[1]), true);
  ok('两条前后台会话可独立播放', ids.every(id => orbit(id)?.dataset.playing === 'true'));
  const retained = orbit(ids[0]);
  for (const [index, event] of [
    { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'Fixture thinking' } },
    { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Fixture text' } },
    { type: 'tool_execution_start', toolCallId: 'fixture-tool', toolName: 'read' },
  ].entries()) observeRuntimeFrame({ type: 'runtime_event', owner: owner(ids[0]), eventSequence: index + 1, event });
  ok('思考、正文和工具活动沿同一个真实运行指示，不逐事件重建', orbit(ids[0]) === retained
    && retained.dataset.playing === 'true');
  primary(ids[0]).focus();
  state(ids[0], { title: '改过的标题' });
  ok('状态刷新保留同一个双星节点和焦点', orbit(ids[0]) === retained && document.activeElement === primary(ids[0]));
  const menu = row(ids[1]).querySelector('.pj-sess-menu-trigger');
  sessions.setSelectedSession(ids[1]);
  sessions.setSelectedSession(ids[0]);
  menu.click();
  const rename = [...document.querySelectorAll('#actionMenu [role="menuitem"]')]
    .find(element => element.textContent.includes('重命名'));
  rename.click();
  const renameInput = row(ids[1]).querySelector('.pj-sess-input');
  state(ids[1], { activity: 'idle' });
  ok('行内改名期间真实结束仍立即移除运行指示', renameInput?.isConnected && !orbit(ids[1]));
  renameInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  state(ids[1], { activity: 'running' });
  await tick();
  intersect(orbit(ids[1]), true);
  intersect(retained, false);
  ok('离屏会话停止播放，另一会话继续', retained.dataset.playing === 'false' && orbit(ids[1]).dataset.playing === 'true');
  intersect(retained, true);
  hidden = true;
  document.dispatchEvent(new window.Event('visibilitychange'));
  ok('页面隐藏停止所有双星', ids.every(id => orbit(id).dataset.playing === 'false'));
  hidden = false;
  document.dispatchEvent(new window.Event('visibilitychange'));
  window.dispatchEvent(new window.Event('blur'));
  ok('窗口失焦停止双星', ids.every(id => orbit(id).dataset.playing === 'false'));
  window.dispatchEvent(new window.Event('focus'));
  media.change(true);
  ok('减少动态效果保留静态双点', ids.every(id => orbit(id).children.length === 2 && orbit(id).dataset.playing === 'false'));
  media.change(false);
  projectRow.__pjToggle();
  await tick();
  ok('折叠项目停止隐藏双星', ids.every(id => orbit(id).dataset.playing === 'false'));
  projectRow.__pjToggle();
  await tick();
  intersect(retained, true);
  ok('展开后恢复真实运行会话', retained.dataset.playing === 'true');
  observeRuntimeFrame({ type: 'runtime_event', owner: owner(ids[0]), eventSequence: 4,
    event: { type: 'extension_ui_request', id: 'approval', method: 'confirm', title: 'Fixture approval' } });
  ok('审批等待保留文字和可访问状态，不显示双星', !orbit(ids[0]) && row(ids[0]).textContent.includes('待审批')
    && primary(ids[0]).getAttribute('aria-label').includes('待审批'));
  state(ids[1], { activity: 'idle', outcome: { kind: 'failed' }, attention: true });
  ok('失败和未读保留可见状态及可访问名称', !orbit(ids[1]) && row(ids[1]).textContent.includes('失败')
    && row(ids[1]).dataset.attention === 'true' && primary(ids[1]).getAttribute('aria-label').includes('未读'));
  state(ids[1], { outcome: { kind: 'interrupted' } });
  ok('中断终态不播放且保留已中断', !orbit(ids[1]) && row(ids[1]).textContent.includes('已中断'));
  state(ids[1], { outcome: null, attention: false, activity: 'running' });
  await tick();
  const detached = orbit(ids[1]);
  row(ids[1]).remove();
  await tick();
  ok('移除行释放观察目标并停止播放', detached.dataset.playing === 'false'
    && [...intersections].every(observer => !observer.targets.has(detached)));
  document.querySelector('#pjSessionsBox').remove();
  await tick();
  ok('最后运行行销毁后释放双星观察器和偏好监听', intersections.size === 0
    && [...media.listeners].every(listener => initialMediaListeners.has(listener)));
  S.streaming = false;
  const classic = sessions.createSidebarPreviewRow({ id: 'classic', current: true, title: 'Classic', updatedAt: Date.now() }, null, project.path);
  document.querySelector('#projects').append(classic);
  ok('空闲Classic不显示双星', !classic.querySelector('.session-orbit'));
  S.streaming = true;
  document.dispatchEvent(new window.Event('pi-gui:classic-activity'));
  ok('Classic真实活动同步行尾双星和可访问名称', classic.querySelector('.session-orbit')?.children.length === 2
    && !classic.textContent.includes('运行中') && classic.querySelector('.pj-sess-primary').getAttribute('aria-label').includes('运行中'));
  const approval = await import('../public/approval.js');
  const approvalEvents = [];
  document.addEventListener('pi-gui:classic-approval', event => approvalEvents.push(event.detail));
  approval.observeApprovalEvent({ type: 'extension_ui_request', id: 'classic-approval', method: 'confirm', title: 'Fixture' }, S);
  ok('Classic审批沿权威表暂停双星并保留待审批', !classic.querySelector('.session-orbit')
    && classic.textContent.includes('待审批') && approvalEvents.at(-1)?.pending === true
    && Object.keys(approvalEvents.at(-1)).join(',') === 'pending');
  approval.expireAll('fixture');
  ok('Classic审批结算后恢复仍在运行的双星', classic.querySelector('.session-orbit')?.children.length === 2
    && approvalEvents.at(-1)?.pending === false);
  S.streaming = false;
  document.dispatchEvent(new window.Event('pi-gui:classic-activity'));
  ok('Classic结束立即移除双星', !classic.querySelector('.session-orbit'));
  S.streaming = true;
  document.dispatchEvent(new window.Event('pi-gui:classic-activity'));
  await tick();
  const closing = classic.querySelector('.session-orbit');
  window.dispatchEvent(new window.Event('pagehide'));
  ok('页面销毁释放所有双星资源', closing.dataset.playing === 'false' && intersections.size === 0
    && [...media.listeners].every(listener => initialMediaListeners.has(listener)));
  await tick();
  dom.window.close();
  console.log(`Session orbit: ${checks}/${checks}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
