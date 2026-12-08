/* 渲染进程 ↔ 主进程之间的最小桥。
 *
 * ---------- 为什么这里要破一次「不加 preload」的例 ----------
 *
 * main.cjs 一直刻意不挂 preload（令牌经主进程的 onBeforeSendHeaders 注入，
 * 页面根本不需要和主进程说话）。但有两件事只能由主进程做 —— 渲染进程既没有
 * shell 也没有 Node：
 *
 *   1. 用系统默认程序打开一个文件（openPath）
 *   2. 用系统浏览器打开一个 Release / 下载链接（openExternal）
 *   3. 用户点开 Web Activity 的 http/https 来源（openWebUrl，独立校验）
 *
 * 替代方案是打开 nodeIntegration，那等于把整个 Node 交给页面：
 * 为了两个转发函数把 XSS 的后果从「读接口」放大到「执行任意命令」，
 * 明显不划算。所以挂 preload，只暴露这些转发函数。
 *
 *   4. 右栏内置浏览器的一组具名动作（browser.*）—— 同样只转发，
 *      放行规则在 electron/browser-policy.cjs，由主进程执行
 *   5. 读取系统已安装字体族（fonts.list）—— 固定通道、零参数，
 *      枚举、超时与缓存全部由主进程持有
 *   6. 文件链接的打开/定位/复制、外部编辑器与工作区外授权
 *      （openWorkspaceFile / editors.* / externalFiles.*）—— 只转发固定字段；
 *      文件是否可读、绝对路径是什么由后端判定，主进程只执行授权结果
 *   7. 设置、升级、环境安装等具名动作 —— 各自有独立的白名单与主进程状态
 *
 * ---------- 这个文件里没有任何校验，这是故意的 ----------
 *
 * openPath 的路径校验发生在后端（POST /api/git/open → lib/git.js 的
 * resolveProjectPath）：那里已经有 realpath 解链接、盘符大小写归一、
 * junction / symlink 判定，并且被测过。在主进程里再实现一份必然漂移，
 * 反而会变成「两套规则里更松的那套说了算」。
 *
 * openExternal 的校验在**主进程**（net-probe.cjs 的 isSafeReleaseUrl）——
 * 那里是「页面说想打开某个 URL」与「系统真的去打开它」之间唯一的一道门，
 * 所以它必须在主进程，不能放页面里。这里只做转发。
 *
 * 安全上的收益：即使页面被注入脚本，它能做到的也只是「请求打开一个后端认可的
 * 项目内文件」和「请求打开一个通过相应 URL 校验的地址」，
 * 拿不到任意的 shell 能力。
 */

'use strict';

/* 整个桥包在 try 里：它是**渐进增强**，不是应用的组成部分。
 * 万一某个环境下 contextBridge 用不了，失败的后果应当只是「打开文件退化成
 * 提示绝对路径」（前端 public/git.js 的 openFile 本来就有这条回退分支），
 * 而不是让渲染进程在加载阶段就报错、整个界面白屏。 */
try {
  // Electron always supplies isMainFrame. The DOM check is an independent
  // guard; unlike origin/name, neither can be asserted by an opaque child.
  // Non-renderer VM contract fixtures have no window/process.isMainFrame.
  if (process.isMainFrame === false || (typeof window !== 'undefined'
    && (process.isMainFrame !== true || window.top !== window))) {
    throw new Error('main_frame_only');
  }
  const { contextBridge, ipcRenderer } = require('electron');

  const runtimePresentationKey = 'pi-gui:runtime-browser-presentation-revision';
  let runtimePresentationRevision = 0;
  try {
    runtimePresentationRevision = Number(globalThis.sessionStorage?.getItem(runtimePresentationKey)) || 0;
  } catch {}
  function nextRuntimePresentationRevision() {
    runtimePresentationRevision = Math.max(runtimePresentationRevision + 1, Date.now());
    try { globalThis.sessionStorage?.setItem(runtimePresentationKey, String(runtimePresentationRevision)); } catch {}
    return runtimePresentationRevision;
  }
  function subscribe(channel, callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, value) => callback(value);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  }

  // The fixed display snapshot is read before the first document paint. Nothing
  // from it is an authority for files, Pi, Browser or approvals.
  const themeEnabled = process.argv.includes('--pi-gui-theme-bridge');
  const fontsEnabled = process.argv.includes('--pi-gui-font-bridge');
  let themeLatest = themeEnabled ? ipcRenderer.sendSync('pi-gui:theme-snapshot') : null;
  const themeListeners = new Set();
  ipcRenderer.on('pi-gui:theme-changed', (_event, snapshot) => {
    if (!snapshot || !Number.isInteger(snapshot.revision) || snapshot.revision < (themeLatest?.revision ?? -1)) return;
    themeLatest = snapshot;
    for (const listener of themeListeners) listener(snapshot);
  });

  /* 只放固定字段过去：页面可以传对象，但不能借它夹带任意 IPC 负载。 */
  function fileRequest(request) {
    const source = request && typeof request === 'object' ? request : {};
    return {
      path: typeof source.path === 'string' ? source.path : '',
      cwd: typeof source.cwd === 'string' ? source.cwd : '',
      conversationId: typeof source.conversationId === 'string' ? source.conversationId : null,
      fileId: typeof source.fileId === 'string' ? source.fileId : '',
      workspace: source.workspace && typeof source.workspace === 'object'
        ? { id: typeof source.workspace.id === 'string' ? source.workspace.id : '' }
        : null,
      generation: source.generation === undefined || source.generation === null ? '' : String(source.generation),
      line: Number.isSafeInteger(source.line) && source.line > 0 ? source.line : 0,
      column: Number.isSafeInteger(source.column) && source.column > 0 ? source.column : 0,
      action: typeof source.action === 'string' ? source.action : '',
      external: source.external === true,
      grantId: typeof source.grantId === 'string' ? source.grantId : '',
    };
  }

  contextBridge.exposeInMainWorld('piGuiDesktop', {
    /** 供前端判断「我在桌面版里」（网页版没有这个对象）。 */
    isDesktop: true,
    // HTML-artifact frames use the same single bridge, never a second world.
    // Append a named EMPTY frame, await registration, only then assign srcdoc.
    // Removal precedes release; neither method accepts HTML, IDs or IPC names.
    htmlArtifacts: {
      registerFrame: request => ipcRenderer.invoke('pi-gui:visual-replies-register-frame', {
        name: typeof request?.name === 'string' ? request.name : '',
      }),
      releaseFrame: request => ipcRenderer.invoke('pi-gui:visual-replies-release-frame', {
        name: typeof request?.name === 'string' ? request.name : '',
      }),
    },
    // 固定操作。安装授权和本机文件选择都由主进程持有。
    environmentSetup: {
      install: (planId, components) => ipcRenderer.invoke('pi-gui:environment-install', { planId, components }),
      choosePi: () => ipcRenderer.invoke('pi-gui:environment-choose-pi'),
      clearPi: () => ipcRenderer.invoke('pi-gui:environment-clear-pi'),
    },
    appUpdate: {
      state: () => ipcRenderer.invoke('pi-gui:app-update-state'),
      check: () => ipcRenderer.invoke('pi-gui:app-update-check'),
      setPreference: preference => ipcRenderer.invoke('pi-gui:app-update-preference', {
        preference: typeof preference === 'string' ? preference : '',
      }),
      ignore: () => ipcRenderer.invoke('pi-gui:app-update-ignore'),
      unignore: () => ipcRenderer.invoke('pi-gui:app-update-unignore'),
      download: () => ipcRenderer.invoke('pi-gui:app-update-download', {confirm:true}),
      cancel: () => ipcRenderer.invoke('pi-gui:app-update-cancel'),
      openFolder: () => ipcRenderer.invoke('pi-gui:app-update-folder'),
      install: () => ipcRenderer.invoke('pi-gui:app-update-install', {confirm:true}),
      onState: callback => {
        if(typeof callback !== 'function') return () => {};
        const listener=(_event,state)=>callback(state);
        ipcRenderer.on('pi-gui:app-update-state',listener);
        return ()=>ipcRenderer.removeListener('pi-gui:app-update-state',listener);
      },
      onNotice: callback => {
        if(typeof callback !== 'function') return () => {};
        const listener=(_event,notice)=>callback(notice);
        ipcRenderer.on('pi-gui:app-update-notice',listener);
        return ()=>ipcRenderer.removeListener('pi-gui:app-update-notice',listener);
      },
    },
    ...(themeEnabled ? { theme: {
      snapshot: () => themeLatest,
      set: mode => ipcRenderer.invoke('pi-gui:theme-set', mode),
      onChange: callback => {
        if (typeof callback !== 'function') return () => {};
        themeListeners.add(callback);
        if (themeLatest) callback(themeLatest);
        return () => themeListeners.delete(callback);
      },
    } } : {}),
    /* Fixed channels only: no command, path or PowerShell argument crosses
     * this bridge. The main process owns enumeration, timeout and cache. */
    ...(fontsEnabled ? { fonts: {
      list: () => ipcRenderer.invoke('pi-gui:fonts-list'),
    } } : {}),
    // No caller-supplied path, Session, window ID or generic IPC channel.
    ...(process.argv.includes('--pi-gui-system-bridge') ? { systemSettings: {
      state: () => ipcRenderer.invoke('pi-gui:system-state'),
      set: (key, value) => ipcRenderer.invoke('pi-gui:system-set', { key, value }),
      saveNetwork: value => ipcRenderer.invoke('pi-gui:system-network-save', value),
      testNetwork: value => ipcRenderer.invoke('pi-gui:system-network-test', value),
      pickDataDirectory: () => ipcRenderer.invoke('pi-gui:system-storage-pick'),
      migrateData: ticket => ipcRenderer.invoke('pi-gui:system-storage-migrate', { confirm: true, ticket }),
      measureCache: () => ipcRenderer.invoke('pi-gui:system-cache-measure'),
      clearCache: ticket => ipcRenderer.invoke('pi-gui:system-cache-clear', { confirm: true, ticket }),
      quit: () => ipcRenderer.invoke('pi-gui:system-quit'),
    } } : {}),
    runtimeBrowser: {
      onOpen: callback => {
        const listener = (_event, frame) => callback(frame);
        ipcRenderer.on('pi-gui:runtime-browser-open', listener);
        return () => ipcRenderer.removeListener('pi-gui:runtime-browser-open', listener);
      },
      onState: cb => {
        if (typeof cb !== 'function') return () => {};
        const listener = (_event, value) => cb(value);
        ipcRenderer.on('pi-gui:runtime-browser-state', listener);
        return () => ipcRenderer.removeListener('pi-gui:runtime-browser-state', listener);
      },
      onAgentState: cb => {
        if (typeof cb !== 'function') return () => {};
        const listener = (_event, value) => cb(value);
        ipcRenderer.on('pi-gui:runtime-browser-agent-state', listener);
        return () => ipcRenderer.removeListener('pi-gui:runtime-browser-agent-state', listener);
      },
      onTabs: cb => {
        if (typeof cb !== 'function') return () => {};
        const listener = (_event, value) => cb(value);
        ipcRenderer.on('pi-gui:runtime-browser-tabs', listener);
        return () => ipcRenderer.removeListener('pi-gui:runtime-browser-tabs', listener);
      },
      access: (scope, projectId) => ipcRenderer.invoke('pi-gui:runtime-browser-access', { scope, projectId }),
      setAccess: (scope, level, enabled, projectId) => ipcRenderer.invoke('pi-gui:runtime-browser-set-access', { scope, level, enabled, projectId }),
      preferences: patch => ipcRenderer.invoke('pi-gui:runtime-browser-preferences', patch),
      onPreferences: cb => subscribe('pi-gui:runtime-browser-preferences', cb),
      profile: request => ipcRenderer.invoke('pi-gui:runtime-browser-profile', request),
      onProfiles: cb => subscribe('pi-gui:runtime-browser-profiles', cb),
      onNotice: cb => subscribe('pi-gui:runtime-browser-notice', cb),
      onFocus: cb => subscribe('pi-gui:runtime-browser-focus', cb),
      createTab: (scope, options) => ipcRenderer.invoke('pi-gui:runtime-browser-create-tab', { scope, profileId: options?.profileId, activate: options?.activate }),
      selectTab: (scope, tabId) => ipcRenderer.invoke('pi-gui:runtime-browser-select-tab', { scope, tabId }),
      closeTab: (scope, tabId) => ipcRenderer.invoke('pi-gui:runtime-browser-close-tab', { scope, tabId }),
      control: (scope, tabId, control) => ipcRenderer.invoke('pi-gui:runtime-browser-control', { scope, tabId, control }),
      recordingFrame: (scope, tabId, index) => ipcRenderer.invoke('pi-gui:runtime-browser-recording-frame', { scope, tabId, index }),
      capture: (scope, tabId) => ipcRenderer.invoke('pi-gui:runtime-browser-capture', { scope, tabId }),
      subscribePreview: (scope, tabId) => ipcRenderer.invoke('pi-gui:runtime-browser-subscribe-preview', { scope, tabId }),
      unsubscribePreview: (scope, subscriptionId) => ipcRenderer.invoke('pi-gui:runtime-browser-unsubscribe-preview', { scope, subscriptionId }),
      ackPreview: (scope, subscriptionId, sequence) => ipcRenderer.invoke('pi-gui:runtime-browser-ack-preview', { scope, subscriptionId, sequence }),
      onPreviewFrame: (cb) => {
        if (typeof cb !== 'function') return () => {};
        const listener = (_event, frame) => cb(frame);
        ipcRenderer.on('pi-gui:runtime-browser-preview-frame', listener);
        return () => ipcRenderer.removeListener('pi-gui:runtime-browser-preview-frame', listener);
      },
      status: scope => ipcRenderer.invoke('pi-gui:runtime-browser-status', { scope }),
      enable: (scope, enabled) => ipcRenderer.invoke('pi-gui:runtime-browser-enable', { scope, enabled }),
      open: scope => ipcRenderer.invoke('pi-gui:runtime-browser-open', { scope }),
      navigate: (scope, url, tabId) => ipcRenderer.invoke('pi-gui:runtime-browser-navigate', { scope, url, tabId }),
      command: (scope, command, tabId) => ipcRenderer.invoke('pi-gui:runtime-browser-command', { scope, command, tabId }),
      openExternal: (scope, tabId) => ipcRenderer.invoke('pi-gui:runtime-browser-external', { scope, tabId }),
      bounds: (scope, rect) => ipcRenderer.invoke('pi-gui:runtime-browser-bounds',
        { scope, rect, presentationRevision: nextRuntimePresentationRevision() }),
      occluded: (scope, occluded) => ipcRenderer.invoke('pi-gui:runtime-browser-occluded',
        { scope, occluded, presentationRevision: nextRuntimePresentationRevision() }),
    },

    /**
     * 用系统默认程序打开当前项目内的一个文件。
     *
     * @param {string} relPath 项目相对路径（形如 a/b.txt）。绝对路径会被后端拒绝。
     * @returns {Promise<{ok:boolean, abs?:string, error?:string}>}
     */
    openPath: (relPath, conversationId = null) => ipcRenderer.invoke('pi-gui:open-path', String(relPath ?? ''), conversationId),

    /* 消息内文件链接：与 openPath 同一套“后端认可后才执行”的模式，
     * 但目标由 /api/files/open-target 按消息所属的**项目目录**解析，
     * 因此仓库在子目录、或并行会话各自 worktree 时也不会开错文件。
     * 这里只摊平固定字段；工作区令牌 / 文件身份 / 行号都由主进程复核。 */
    openWorkspaceFile: request => ipcRenderer.invoke('pi-gui:open-workspace-file', fileRequest(request)),
    revealWorkspaceFile: request => ipcRenderer.invoke('pi-gui:reveal-workspace-file', fileRequest(request)),
    authorizeWorkspaceFile: request => ipcRenderer.invoke('pi-gui:authorize-workspace-file', fileRequest(request)),

    /* 工作区外文件授权：只有主进程能弹原生确认框并创建授权令牌。
     * 页面只能“请求”，不能把模型输出或 Markdown 变成授权。 */
    externalFiles: {
      authorize: request => ipcRenderer.invoke('pi-gui:external-file-authorize', {
        path: typeof request?.path === 'string' ? request.path : '',
        conversationId: typeof request?.conversationId === 'string' ? request.conversationId : null,
        kind: request?.kind === 'directory' ? 'directory' : 'file',
      }),
      list: request => ipcRenderer.invoke('pi-gui:external-file-list', {
        conversationId: typeof request?.conversationId === 'string' ? request.conversationId : null,
      }),
      revoke: request => ipcRenderer.invoke('pi-gui:external-file-revoke', {
        conversationId: typeof request?.conversationId === 'string' ? request.conversationId : null,
        grantId: typeof request?.grantId === 'string' ? request.grantId : '',
      }),
      chooseDirectory: request => ipcRenderer.invoke('pi-gui:external-file-choose-directory', {
        conversationId: typeof request?.conversationId === 'string' ? request.conversationId : null,
      }),
    },

    /* 外部编辑器：设置读取 / 保存 / 选择可执行文件 / 打开。
     * 打开动作先经后端授权，再由主进程用参数数组启动；页面碰不到 shell。 */
    editors: {
      list: () => ipcRenderer.invoke('pi-gui:editors-list'),
      save: request => ipcRenderer.invoke('pi-gui:editors-save', {
        editor: typeof request?.editor === 'string' ? request.editor : '',
        customPath: typeof request?.customPath === 'string' ? request.customPath : '',
      }),
      chooseCustom: () => ipcRenderer.invoke('pi-gui:editors-choose-custom'),
      open: request => ipcRenderer.invoke('pi-gui:editors-open', fileRequest(request)),
    },

    /* ---------- 供应商凭据受限输入面（P2/P5） ----------
     *
     * 这里只有「打开 / 取消 / 查状态 / 关闭草稿」四个具名入口和状态订阅——
     * **没有** submit，没有任何能携带密钥的字段。真实输入发生在主进程拉起的
     * 独立受限窗口里（见 provider-credentials.cjs / provider-credential-preload.cjs），
     * 主页面永远只能收到状态与原因码。closeDraft 只携带草稿标识，用于关闭
     * 管理弹窗/换目标时撤销该草稿的暂存凭据与发现授权。 */
    providerCredentials: {
      open: (request) => ipcRenderer.invoke('pi-gui:provider-credential-open', {
        draftId: typeof request?.draftId === 'string' ? request.draftId : '',
        draftRevision: typeof request?.draftRevision === 'number' ? request.draftRevision : 0,
        action: typeof request?.action === 'string' ? request.action : '',
      }),
      cancel: () => ipcRenderer.invoke('pi-gui:provider-credential-cancel'),
      status: () => ipcRenderer.invoke('pi-gui:provider-credential-status'),
      repairStorage: () => ipcRenderer.invoke('pi-gui:provider-credential-repair-storage'),
      closeDraft: (request) => ipcRenderer.invoke('pi-gui:provider-credential-close-draft', {
        draftId: typeof request?.draftId === 'string' ? request.draftId : '',
      }),
      onState: (cb) => {
        if (typeof cb !== 'function') return () => {};
        const listener = (_event, state) => cb(state);
        ipcRenderer.on('pi-gui:provider-credential-state', listener);
        return () => ipcRenderer.removeListener('pi-gui:provider-credential-state', listener);
      },
    },

    /**
     * 用系统浏览器打开一个链接（版本检查的「查看 Release」/「下载」）。
     *
     * **主进程会校验**：必须 https 且 host 是 GitHub 官方域名，否则拒绝。
     * 页面拿不到 shell，也没法绕过这道判定 —— 它只能「请求」。
     *
     * @param {string} url
     * @returns {Promise<{ok:boolean, error?:string}>}
     */
    openExternal: (url) => ipcRenderer.invoke('pi-gui:open-external', String(url ?? '')),
    /** Web Activity sources: independent http/https gate in the main process. */
    openWebUrl: (url) => ipcRenderer.invoke('pi-gui:open-web-url', String(url ?? '')),

    /* ---------- 右栏内置浏览器 ----------
     *
     * 这里暴露的是**一组具名动作**，不是通用的 invoke(channel, ...) ——
     * 页面能做的仅限于「打开右栏 / 导航到某个地址 / 前进后退刷新停止关闭 /
     * 报告 viewport 矩形 / 用系统浏览器打开」。没有 executeJavaScript、
     * 没有 webContents、没有任意通道，页面对主进程的杠杆只有这么大。
     *
     * 地址**不在这里校验**：放行规则在 browser-policy.cjs（纯函数，可单测），
     * 由主进程的 browser-view.cjs 执行。preload 里再判一遍必然漂移，
     * 最后变成「两套规则里更松的那套说了算」—— 与 openPath / openExternal
     * 同一个理由（见文件头）。 */
    browser: {
      setAgentControl: (flag) => ipcRenderer.invoke('pi-gui:browser-agent-enable', flag === true),
      agentStatus: () => ipcRenderer.invoke('pi-gui:browser-agent-status'),
      onAgentState: (cb) => {
        if (typeof cb !== 'function') return () => {};
        const listener = (_event, state) => cb(state);
        ipcRenderer.on('pi-gui:browser-agent-state', listener);
        return () => ipcRenderer.removeListener('pi-gui:browser-agent-state', listener);
      },
      onAgentOpen: (cb) => {
        if (typeof cb !== 'function') return () => {};
        const listener = () => cb();
        ipcRenderer.on('pi-gui:browser-agent-open', listener);
        return () => ipcRenderer.removeListener('pi-gui:browser-agent-open', listener);
      },
      open: () => ipcRenderer.invoke('pi-gui:browser-open'),
      navigate: (url) => ipcRenderer.invoke('pi-gui:browser-navigate', String(url ?? '')),
      back: () => ipcRenderer.invoke('pi-gui:browser-command', 'back'),
      forward: () => ipcRenderer.invoke('pi-gui:browser-command', 'forward'),
      reload: () => ipcRenderer.invoke('pi-gui:browser-command', 'reload'),
      stop: () => ipcRenderer.invoke('pi-gui:browser-command', 'stop'),
      close: () => ipcRenderer.invoke('pi-gui:browser-command', 'close'),
      /** 把 browser viewport 的 getBoundingClientRect() 交给主进程。
       *  主进程会重新夹一次（负数 / NaN / 超出窗口都挡掉），见 clampBounds。 */
      setBounds: (rect) => ipcRenderer.invoke('pi-gui:browser-set-bounds', rect),
      /** 有 modal / palette 盖上来时把原生 view 摘下去 —— WebContentsView 是
       * 原生子视图，z-index 管不到它，不摘就会盖住弹层。 */
      setOccluded: (flag) => ipcRenderer.invoke('pi-gui:browser-set-occluded', flag === true),
      /** 用系统浏览器打开（比内置松一档：http/https 都行）。 */
      openExternal: (url) => ipcRenderer.invoke('pi-gui:browser-open-external', String(url ?? '')),
      /** 订阅导航状态。返回取消订阅函数 —— 组件拆掉时必须调用，
       *  否则反复开关右栏会让监听器越积越多。 */
      onState: (cb) => {
        if (typeof cb !== 'function') return () => {};
        const listener = (_event, state) => cb(state);
        ipcRenderer.on('pi-gui:browser-state', listener);
        return () => ipcRenderer.removeListener('pi-gui:browser-state', listener);
      },
      /** 一次性提示（例如「暂不支持下载」）。 */
      onNotice: (cb) => {
        if (typeof cb !== 'function') return () => {};
        const listener = (_event, notice) => cb(notice);
        ipcRenderer.on('pi-gui:browser-notice', listener);
        return () => ipcRenderer.removeListener('pi-gui:browser-notice', listener);
      },
    },
  });
} catch {
  /* 桥没装上 —— 界面照常可用，只是「打开文件」会提示手动打开。 */
}
