/* Closed CDP controller for the existing WebContentsView. No protocol passthrough.
 * Promise queue deliberately waits for pending CDP work even after cancellation:
 * an in-flight protocol command cannot be undone; releasing early would race it. */
'use strict';
const {allowedAgentUrl,safeUrl,validateRequest,KEYS} = require('./browser-agent-policy.cjs');
const { isRuntimeBrowserUrl } = require('./browser-policy.cjs');
const { createRuntimeBrowserActions } = require('./browser-agent-actions.cjs');
const { validRuntimeAction } = require('./browser-tool-contract.cjs');
const { createBrowserLiveStream } = require('./browser-live-stream.cjs');
let nextRuntimeRef = 0;
const MAX_IMAGE = 4 * 1024 * 1024;
const ACTIVE_ELEMENT = `(() => {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
})()`;
const FILL = `function(text) {
  const writable = () => this.isConnected && !this.disabled && !this.readOnly
    && !['password','file','hidden'].includes(this.type)
    && !(this.autocomplete || '').toLowerCase().split(/ +/).some(h => h.includes('password') || h === 'one-time-code' || h.startsWith('cc-'));
  const tag = this.tagName;
  if (!writable()) return false;
  if (tag !== 'INPUT' && tag !== 'TEXTAREA' && !this.isContentEditable) return false;
  this.focus();
  if (!writable() || (tag !== 'INPUT' && tag !== 'TEXTAREA' && !this.isContentEditable)) return false;
  if (this.isContentEditable) this.textContent = text;
  else {
    const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(this, text);
  }
  this.dispatchEvent(new Event('input', {bubbles:true}));
  this.dispatchEvent(new Event('change', {bubbles:true}));
  return true;
}`;
const fault = code => Object.assign(new Error(code), {code});
const cut = (v,n=1000) => String(v ?? '').slice(0,n);
function createBrowserAgent({browser,origin,onState=()=>{},runtime=false,boundary,authorize,commandTimeoutMs=5000,cdpTimeoutMs=5000}) {
  const allowed = url => runtime ? isRuntimeBrowserUrl(url, origin, boundary) : allowedAgentUrl(url, origin);
  const frameTargets = new Map();

  let clip = null;
  let liveStream = null, configuredWc = null, connectionGeneration = 0;
  let lastClip = null;
  let pageDialog = null;
  let dialogSource = null;
  const dialogWaiters = new Set();
  let enabled=false, disposed=false, unavailable=false, attachedWc=null, queue=Promise.resolve(), pending=0, epoch=0, document=0, nextRef=0;
  let busy=false, refs=new Map(), consoleRecords=[], networkRecords=new Map();
  let mainFrameId=null; const executionContexts=new Map(); const remoteFrames=new Set();
  function status() {
    const s=browser.getState();
    const visible = !runtime || (enabled && !disposed && allowed(s.url));
    return {available:!disposed && !unavailable,enabled,open:s.open===true,attached:Boolean(attachedWc && attachedWc.debugger.isAttached()),
      generation:browser.getGeneration(),busy,runtimeObserved:null,
      ...(visible && {urlOrigin:safeUrl(s.url).split('/').slice(0,3).join('/'),loading:s.loading===true,
        ...(runtime && {dialog:pageDialog})})};
  }
  const emit=()=>{try{onState(status());}catch{}};
  async function bounded(work){
    const connection = connectionGeneration, owner = attachedWc;
    let timer;
    try{return await Promise.race([work,new Promise((_resolve,reject)=>{timer=setTimeout(()=>{
      if (connection === connectionGeneration && owner === attachedWc) {
        unavailable=true;epoch++;clearDocument();detach();emit();
      }
      reject(fault('timeout'));
    },cdpTimeoutMs);})]);}finally{clearTimeout(timer);}
  }
  function clearDocument(){document++;refs.clear();}
  function detach(){
    connectionGeneration++;
    frameTargets.clear();
    liveStream?.dispose();
    liveStream = null;
    configuredWc = null;
    clip = null;
    pageDialog = null;
    dialogSource = null;
    const wc=attachedWc; attachedWc=null;
    if(wc){wc.debugger.removeListener('message',message);wc.debugger.removeListener('detach',lost);try{if(wc.debugger.isAttached())wc.debugger.detach();}catch{}}
  }
  function lost(){
    const old=attachedWc;attachedWc=null;
    if(old){old.debugger.removeListener('message',message);old.debugger.removeListener('detach',lost);}
    unavailable=true;epoch++;clearDocument();detach();executionContexts.clear();remoteFrames.clear();emit();
  }
  function message(_event,method,p,sessionId) {
    // Electron uses an empty session string for root events. CDP omits it.
    sessionId ||= undefined;
    if (runtime && method === 'Target.attachedToTarget') {
      const id = p.sessionId;
      const wc = attachedWc;
      if (p.targetInfo?.type !== 'iframe' || !wc) return;
      frameTargets.set(id, { frameId: p.targetInfo.targetId, parent: sessionId });
      for (const [command, options] of [
        ['Page.enable', {}], ['Runtime.enable', {}], ['Accessibility.enable', {}],
        ['Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }],
      ]) void wc.debugger.sendCommand(command, options, id).catch(() => {});
      return;
    }
    if (runtime && method === 'Target.detachedFromTarget') {
      frameTargets.delete(p.sessionId);
      clearDocument();
      return;
    }
    if (runtime && method === 'Page.javascriptDialogOpening') {
      dialogSource = { sessionId, url: p.url };
      pageDialog = { type: cut(p.type, 20), message: cut(p.message, 500) };
      for (const waiting of dialogWaiters) waiting({});
      emit();
      return;
    }
    if (runtime && method === 'Page.javascriptDialogClosed') {
      if (dialogSource?.sessionId === sessionId) {
        pageDialog = null;
        dialogSource = null;
        emit();
      }
      return;
    }
    if (runtime && method === 'Page.screencastFrame') {
      if (!sessionId) liveStream?.frame(p);
      return;
    }
    if(method==='Runtime.executionContextCreated'){
      const c=p.context||{};executionContexts.set(runtime ? (sessionId || '') + ':' + c.id : c.id,{frameId:c.auxData?.frameId,default:c.auxData?.isDefault===true,local:allowed(c.origin)});return;
    }
    if(method==='Runtime.executionContextDestroyed'){executionContexts.delete(runtime ? (sessionId || '') + ':' + p.executionContextId : p.executionContextId);return;}
    if(method==='Runtime.executionContextsCleared'){executionContexts.clear();return;}
    if(method==='Page.frameDetached'){remoteFrames.delete(p.frameId);if(runtime)clearDocument();return;}
    if(method==='Page.frameNavigated'){
      const f=p.frame||{};
      if (runtime) {
        if (!f.parentId && !sessionId) {
          mainFrameId = f.id;
          liveStream?.clearPreview('stale_browser_generation');
        }

        clearDocument();
      } else if(!f.parentId){mainFrameId=f.id;remoteFrames.clear();clearDocument();}
      else if(!allowed(f.url)&&!['about:blank','about:srcdoc'].includes(f.url))remoteFrames.add(f.id);
      else remoteFrames.delete(f.id);
      return;
    }
    // Chromium events can arrive after manual remote navigation. Do not collect there.
    const currentLocal=allowed(browser.getWebContents()?.getURL?.());
    const pendingLocalRequest=method==='Network.requestWillBeSent' && browser.getState().loading && allowed(browser.getState().url) && allowed(p.request?.url);
    if(!enabled || (!currentLocal && !pendingLocalRequest)) return;
    if(remoteFrames.size)return;
    if(method==='Runtime.consoleAPICalled') {
      const c=executionContexts.get(runtime ? (sessionId || '') + ':' + p.executionContextId : p.executionContextId);
      if(!c || !c.default || !c.local || (!runtime && c.frameId!==mainFrameId))return;
      const text=(p.args||[]).map(a=>typeof a.value==='string'||typeof a.value==='number'||typeof a.value==='boolean'?String(a.value):cut(a.description,200)).join(' ');
      consoleRecords.push({level:cut(p.type,30),text:cut(text),source:'console'});
    } else if(method==='Log.entryAdded') {
      // Log domain lacks execution-context provenance. Only local source URLs
      // are usable; unknown/remote sources are omitted conservatively.
      if(!allowed(p.entry?.url))return;
      consoleRecords.push({level:cut(p.entry?.level,30),text:cut(p.entry?.text),source:cut(p.entry?.source,30),...(Number.isInteger(p.entry?.lineNumber)?{line:p.entry.lineNumber}: {})});
    } else if(method==='Network.requestWillBeSent') {
      if(!runtime && p.frameId && p.frameId!==mainFrameId)return;
      const r=p.request||{};
      networkRecords.set(p.requestId,{method:/^[A-Z]{1,16}$/.test(r.method)?r.method:'OTHER',url:cut(safeUrl(r.url),2048),status:null,resourceType:cut(p.type,30),failed:false});
      if(networkRecords.size>100)networkRecords.delete(networkRecords.keys().next().value);
    } else if(method==='Network.responseReceived') {
      const r=networkRecords.get(p.requestId);if(r)r.status=Number.isFinite(p.response?.status)?p.response.status:null;
    } else if(method==='Network.loadingFailed') { const r=networkRecords.get(p.requestId);if(r)r.failed=true;
    }
    while(consoleRecords.length>100 || Buffer.byteLength(JSON.stringify(consoleRecords))>65536)consoleRecords.shift();
    while(networkRecords.size && Buffer.byteLength(JSON.stringify(Array.from(networkRecords.values())))>65536)networkRecords.delete(networkRecords.keys().next().value);
  }
  const unsubscribe=browser.subscribeLifecycle(({type})=>{
    if(type==='document'){clearDocument();liveStream?.clearPreview('stale_browser_generation');}
    if(type==='manual'){if (runtime) setEnabled(false); else invalidate();}
    if(type==='created'){clearDocument();lastClip=null;consoleRecords=[];networkRecords.clear();executionContexts.clear();remoteFrames.clear();mainFrameId=null;unavailable=false;}
    if(type==='closed'||type==='unavailable'||type==='destroyed'){lastClip=null;enabled=false;epoch++;clearDocument();consoleRecords=[];networkRecords.clear();detach();unavailable=type==='unavailable';}
    emit();
  });
  function invalidate(){
    epoch++;clearDocument();consoleRecords=[];networkRecords.clear();
    if (runtime && attachedWc && clip) {
      clip = null;
      void liveStream?.stopRecording().catch(() => {});
    }
    emit();
  }
  function setEnabled(value){
    const next=value===true && !disposed;
    if(enabled===next && !unavailable)return status();
    enabled=next;epoch++;clearDocument();consoleRecords=[];networkRecords.clear();
    if (!liveStream?.hasPreview()) { executionContexts.clear();remoteFrames.clear(); }
    unavailable=false;
    if(!enabled){
      clip = null;
      void liveStream?.stopRecording().catch(() => {});
      if (!liveStream?.hasPreview()) detach();
      else {
        configuredWc = null;
        void attachedWc?.debugger.sendCommand('Page.setInterceptFileChooserDialog', {enabled:false}).catch(() => {});
      }
      browser.setAgentControlled?.(false);
    }emit();return status();
  }
  function attachConnection(wc) {
    if (attachedWc === wc && wc.debugger.isAttached()) return;
    if (attachedWc) detach();
    wc.debugger.attach('1.3');
    attachedWc = wc;
    const connection = ++connectionGeneration;
    wc.debugger.on('message', message);
    wc.debugger.on('detach', lost);
    liveStream = createBrowserLiveStream({
      commandTimeoutMs,
      onCommandTimeout() {
        if (connection !== connectionGeneration || wc !== attachedWc) return;
        epoch++;
        clearDocument();
        detach();
        emit();
      },
      command: async (method, params) => {
        if (connection !== connectionGeneration || wc !== attachedWc || wc.isDestroyed?.()) throw fault('browser_unavailable');
        // An idle Tab has not run the Agent's domain setup yet. Chromium needs
        // Page events enabled to deliver its initial screencast frame; this
        // passive setup neither intercepts input nor grants Agent control.
        if (method === 'Page.startScreencast') {
          await wc.debugger.sendCommand('Page.enable');
          if (connection !== connectionGeneration || wc !== attachedWc || wc.isDestroyed?.()) throw fault('browser_unavailable');
        }
        return wc.debugger.sendCommand(method, params);
      },
      recordingFrame(data, timestamp) {
        if (!clip || timestamp - clip.last < 250 || data.length >= 262144) return;
        clip.frames.push({ offsetMs:timestamp - clip.started, data });
        if (clip.frames.length > 120) { clip.frames.shift(); clip.truncated = true; }
        clip.last = timestamp;
      },
    });
  }
  async function subscribePreview(options) {
    const wc = browser.getWebContents();
    const generation = browser.getGeneration(), documentGeneration = browser.getDocumentGeneration?.();
    const current = () => !disposed && !unavailable && !options.signal?.aborted
      && generation === browser.getGeneration() && documentGeneration === browser.getDocumentGeneration?.()
      && wc === browser.getWebContents() && !wc?.isDestroyed?.() && options.current?.() !== false;
    if (!runtime || !wc || !current()) return { ok:false, code:'browser_unavailable' };
    try {
      attachConnection(wc);
      return await liveStream.subscribe({ ...options, current });
    } catch { return { ok:false, code:'preview_unavailable' }; }
  }
  function getUrl(){try{return browser.getWebContents()?.getURL()||browser.getState().url;}catch{return '';}}
  async function perform(request,signal,captured) {
    let wc=null;
    const args=request.args||{};
    function check(local=true){
      if(disposed)throw fault('browser_unavailable');
      if(signal?.aborted)throw fault('cancelled');
      if(epoch!==captured.epoch || browser.getGeneration()!==captured.generation)throw fault('stale_browser_generation');
      if(!enabled)throw fault('agent_control_disabled');
      if(local && !browser.getState().open)throw fault('browser_closed');
      if(local && !allowed(getUrl()))throw fault('remote_origin_not_allowed');
      if(local && browser.getState().loading && !allowed(browser.getState().url))throw fault('remote_origin_not_allowed');
      if(wc && (wc!==browser.getWebContents() || wc.isDestroyed?.()))throw fault('stale_browser_generation');
    }
    async function frameCdp(sessionId, method, params = {}) {
      check();
      if (runtime && pageDialog && method.startsWith('Input.')) throw fault('dialog_pending');
      const syntheticInput = runtime && method.startsWith('Input.');
      if (syntheticInput) browser.setAgentInput?.(true);
      let waiter;
      try {
        const work = sessionId ? wc.debugger.sendCommand(method, params, sessionId) : wc.debugger.sendCommand(method, params);
        const result = runtime && method.startsWith('Input.')
          ? Promise.race([work, new Promise(resolve => { waiter = resolve; dialogWaiters.add(waiter); })])
          : work;
        const out = await bounded(result);
        check();
        return out;
      } finally {
        if (waiter) dialogWaiters.delete(waiter);
        if (syntheticInput) browser.setAgentInput?.(false);
      }
    }
    const cdp = (method, params) => frameCdp(undefined, method, params);
    async function ensureAttached({beforeNavigation=false}={}){
      wc=browser.getWebContents();if(!wc||wc.isDestroyed?.())throw fault('browser_unavailable');
      if(unavailable)throw fault('browser_unavailable');
      if(configuredWc===wc && attachedWc===wc && wc.debugger.isAttached())return;
      let setupConnection = connectionGeneration;
      try {if(browser.ready)await bounded(browser.ready());check(!beforeNavigation);attachConnection(wc);setupConnection=connectionGeneration;
        // Only fixed domain setup may run on the old/blank document when open is
        // about to navigate. Attach first so initial console/network isn't lost.
        for(const domain of ['Runtime','Log','Network','Page','Accessibility']){
          check(!beforeNavigation);await bounded(wc.debugger.sendCommand(domain+'.enable'));check(!beforeNavigation);
        }
        check(!beforeNavigation);await bounded(wc.debugger.sendCommand('Page.setInterceptFileChooserDialog',{enabled:true}));check(!beforeNavigation);
        if (runtime) {
          await bounded(wc.debugger.sendCommand('Target.setAutoAttach', {autoAttach:true, flatten:true, waitForDebuggerOnStart:false}));
          check(!beforeNavigation);
        }
        configuredWc = wc;
      }catch(e){if(setupConnection===connectionGeneration&&wc===attachedWc)detach();if(e.code)throw e;throw fault('cdp_attach_failed');}
      emit();
    }
    async function waitLoading({navigation=false}={}){
      // Input/history dispatch can resolve before Chromium's loading event is
      // delivered. Let that event settle before deciding the page is idle.
      check(!navigation);await new Promise(r=>setTimeout(r,40));check(!navigation);
      const start=Date.now();
      while(browser.getState().loading){check(!navigation);if(Date.now()-start>10000)throw fault('timeout');await new Promise(r=>setTimeout(r,30));}
      check();
      if(browser.getState().error)throw fault('navigation_failed');
    }
    function page(){const s=browser.getState();return {url:safeUrl(getUrl()),title:cut(s.title,300),loading:s.loading===true,generation:browser.getGeneration()};}
    if(request.action==='status')return {ok:true,...status()};
    if (runtime && captured.documentGeneration !== browser.getDocumentGeneration?.()) throw fault('stale_browser_generation');
    check(request.action!=='open');
    busy=true;emit();
    try {
      if(request.action==='open'){
        if(!allowed(args.url))throw fault('remote_origin_not_allowed');
        check(false);const before=browser.getGeneration();const opened=browser.open();if(!opened.ok)throw fault('browser_unavailable');
        // Opening is the sole permitted creation transition for this request.
        if(browser.getGeneration()!==before)captured.generation=browser.getGeneration();
        check(false);browser.setAgentControlled?.(true);clearDocument();
        await ensureAttached({beforeNavigation:true});
        if(!browser.navigate(args.url,{agent:true}).ok)throw fault('navigation_failed');
        await waitLoading({navigation:true});return {ok:true,...page()};
      }
      await ensureAttached();
      browser.setAgentControlled?.(true);
      const actionDocument = document;
      const actionGeneration = browser.getDocumentGeneration?.();
      function checkAction() {
        check();
        if (document !== actionDocument || browser.getDocumentGeneration?.() !== actionGeneration) throw fault('stale_browser_generation');
      }
      async function authorizeAction(...params) {
        checkAction();
        const grant = await authorize?.(...params);
        checkAction();
        return grant;
      }
      if (runtime && pageDialog && request.action === 'act' && args.operation.name === 'dialog') {
        const dialog = pageDialog;
        const source = dialogSource;
        if (args.operation.accept && dialog.type !== 'alert') {
          const url = allowed(source?.url) ? source.url : getUrl();
          const permission = await authorizeAction('submit', {origin:new URL(url).origin}, signal);
          if (!permission || permission.current?.() === false) throw fault('user_confirmation_required');
        }
        if (dialog !== pageDialog) throw fault('stale_browser_generation');
        await frameCdp(source?.sessionId, 'Page.handleJavaScriptDialog', {accept:args.operation.accept,
          ...(args.operation.text && args.operation.accept ? {promptText:args.operation.text} : {})});
        return {ok:true,...page()};
      }
      if (runtime && pageDialog && !['console','network'].includes(request.action)) throw fault('dialog_pending');
      const frameTree=await cdp('Page.getFrameTree');
      mainFrameId=frameTree.frameTree?.frame?.id||mainFrameId;
      const visitFrame=(tree)=>{
        if(!tree)return;
        const url=tree.frame?.url;
        // about:blank/srcdoc inherit the checked parent origin. Remote frames
        // are rejected before snapshot, screenshot, keyboard or pointer work.
        if(url && !['about:blank','about:srcdoc'].includes(url) && !allowed(url))throw fault('remote_origin_not_allowed');
        for(const child of tree.childFrames||[])visitFrame(child);
      };
      if (!runtime) visitFrame(frameTree.frameTree);
      function getNode(ref) {
        const node = refs.get(ref);
        if (!node || node.document !== document || node.generation !== captured.generation) throw fault('stale_element_ref');
        return node;
      }
      function checkNode(node) {
        if (runtime) checkAction();
        else check();
        if (node.document !== undefined && node.document !== document) throw fault('stale_element_ref');
      }
      const worlds = new Map();
      async function isolatedWorld(sessionId, frameId) {
        if (!frameId) throw fault('element_not_interactable');
        const key = `${sessionId ?? ''}:${frameId}`;
        if (!worlds.has(key)) {
          const { executionContextId } = await frameCdp(sessionId, 'Page.createIsolatedWorld',
            {frameId, worldName:'Pi GUI browser targets'});
          worlds.set(key, executionContextId);
        }
        return worlds.get(key);
      }
      function releaseObject(sessionId, objectId) {
        if (attachedWc === wc && !wc.isDestroyed?.()) {
          void wc.debugger.sendCommand('Runtime.releaseObject', { objectId }, sessionId).catch(() => {});
        }
      }
      async function withObject(node, run) {
        checkNode(node);
        const executionContextId = await isolatedWorld(node.sessionId, node.frameId);
        const {object} = await frameCdp(node.sessionId, 'DOM.resolveNode', {backendNodeId:node.backendNodeId, executionContextId});
        checkNode(node);
        if (!object?.objectId) throw fault('element_not_interactable');
        try { return await run(object.objectId); }
        finally { releaseObject(node.sessionId, object.objectId); }
      }
      const pointFrom = quad => {
        if (!Array.isArray(quad) || quad.length !== 8 || !quad.every(Number.isFinite)) throw fault('element_not_interactable');
        return {x:(quad[0]+quad[2]+quad[4]+quad[6])/4, y:(quad[1]+quad[3]+quad[5]+quad[7])/4};
      };
      async function frameTransform(sessionId, frame, scroll = false) {
        const {backendNodeId} = await frameCdp(frame.parent, 'DOM.getFrameOwner', {frameId:frame.frameId});
        if (scroll) await frameCdp(frame.parent, 'DOM.scrollIntoViewIfNeeded', {backendNodeId});
        const {model} = await frameCdp(frame.parent, 'DOM.getBoxModel', {backendNodeId});
        const {cssLayoutViewport: viewport} = await frameCdp(sessionId, 'Page.getLayoutMetrics');
        const quad = model?.content;
        pointFrom(quad);
        const [x, y, rightX, rightY, , , bottomX, bottomY] = quad;
        const width = viewport?.clientWidth || model.width;
        const height = viewport?.clientHeight || model.height;
        const a = (rightX - x) / width, b = (bottomX - x) / height;
        const c = (rightY - y) / width, d = (bottomY - y) / height;
        const det = a*d - b*c;
        if (!Number.isFinite(det) || det === 0) throw fault('element_not_interactable');
        return {
          outward: p => ({x:x + a*p.x + b*p.y, y:y + c*p.x + d*p.y}),
          inward: p => ({x:(d*(p.x-x) - b*(p.y-y))/det, y:(a*(p.y-y) - c*(p.x-x))/det}),
        };
      }
      async function getPoint(node) {
        checkNode(node);
        const { backendNodeId } = node;
        await frameCdp(node.sessionId, 'DOM.scrollIntoViewIfNeeded', { backendNodeId });
        const {model} = await frameCdp(node.sessionId, 'DOM.getBoxModel', { backendNodeId });
        let point = pointFrom(model?.content);
        let sessionId = node.sessionId;
        while (sessionId) {
          const frame = frameTargets.get(sessionId);
          if (!frame) throw fault('stale_element_ref');
          point = (await frameTransform(sessionId, frame, true)).outward(point);
          sessionId = frame.parent;
        }
        checkNode(node);
        return point;
      }
      const findFrame = (tree, id) => {
        if (tree?.frame?.id === id) return tree.frame;
        for (const child of tree?.childFrames || []) {
          const found = findFrame(child, id);
          if (found) return found;
        }
      };
      async function checkFrameUrl(sessionId, frameId) {
        const tree = sessionId ? (await frameCdp(sessionId, 'Page.getFrameTree')).frameTree : frameTree.frameTree;
        const url = findFrame(tree, frameId)?.url;
        if (url && !['about:blank','about:srcdoc'].includes(url) && !allowed(url)) throw fault('remote_origin_not_allowed');
        return url && allowed(url) ? url : getUrl();
      }
      async function hitTarget(point, sessionId, frameId = mainFrameId) {
        checkAction();
        if (pageDialog) throw fault('dialog_pending');
        const {cssVisualViewport: viewport} = await frameCdp(sessionId, 'Page.getLayoutMetrics');
        const hit = await frameCdp(sessionId, 'DOM.getNodeForLocation', {
          x: Math.round(point.x + (viewport?.pageX ?? 0)), y: Math.round(point.y + (viewport?.pageY ?? 0)),
        });
        if (!hit.backendNodeId) throw fault('element_not_interactable');
        for (const [childId, frame] of frameTargets) {
          if (frame.parent !== sessionId) continue;
          const owner = await frameCdp(sessionId, 'DOM.getFrameOwner', {frameId:frame.frameId});
          if (owner.backendNodeId === hit.backendNodeId) {
            const transform = await frameTransform(childId, frame);
            return hitTarget(transform.inward(point), childId, frame.frameId);
          }
        }
        frameId = hit.frameId || frameId;
        const url = await checkFrameUrl(sessionId, frameId);
        return {backendNodeId:hit.backendNodeId, sessionId, frameId, url};
      }
      async function focusedTarget(sessionId, frameId = mainFrameId) {
        checkAction();
        if (pageDialog) throw fault('dialog_pending');
        const url = await checkFrameUrl(sessionId, frameId);
        const contextId = await isolatedWorld(sessionId, frameId);
        const {result} = await frameCdp(sessionId, 'Runtime.evaluate', { contextId, expression:ACTIVE_ELEMENT });
        if (!result?.objectId) throw fault('element_not_interactable');
        let node;
        try { ({node} = await frameCdp(sessionId, 'DOM.describeNode', {objectId:result.objectId})); }
        finally { releaseObject(sessionId, result.objectId); }
        if (['IFRAME','FRAME'].includes(node.nodeName) && node.frameId) {
          const child = [...frameTargets].find(([, target]) => target.frameId === node.frameId && target.parent === sessionId);
          return focusedTarget(child?.[0] ?? sessionId, node.frameId);
        }
        return {backendNodeId:node.backendNodeId, sessionId, frameId, url};
      }
      async function record(state) {
        if (state === 'start') {
          if (clip) throw fault('recording_active');
          clip = { id: 'capture-' + Date.now(), frames: [], last: 0, started: Date.now(), truncated: false };
          try { await bounded(liveStream.startRecording()); check(); }
          catch (err) { clip = null; throw err; }
          return {ok:true, recording:true, id:clip.id};
        }
        if (!clip) throw fault('recording_not_active');
        await bounded(liveStream.stopRecording()); check();
        const saved = clip;
        clip = null;
        lastClip = saved;
        return {ok:true, recording:false, id:saved.id, frames:saved.frames.length, truncated:saved.truncated};
      }
      const runAction = runtime ? createRuntimeBrowserActions({ cdp, frameCdp, getNode, getPoint, hitTarget, focusedTarget,
        withObject, authorize: authorizeAction, check: checkAction, checkLifetime: check, fault, signal, browser,
        frameId: mainFrameId, allowedUrl: allowed, recording: record }) : null;
      if (runtime && request.action === 'act') return {...await runAction(args.operation), ...page()};
      if (runtime && request.action === 'press') {
        const key = args.key === 'Ctrl+Enter' ? {key:'Enter',modifiers:['Control']} : {key:args.key};
        return {...await runAction({name:'key',...key}), ...page()};
      }
      if(['back','forward','reload'].includes(request.action)){
        check();clearDocument();
        if(request.action==='reload') {
          const r=browser.command(request.action,{agent:true});if(!r.ok)throw fault('navigation_failed');
        } else {
          const h=await cdp('Page.getNavigationHistory');
          const entry=h.entries?.[h.currentIndex+(request.action==='back'?-1:1)];
          if(entry){if(!allowed(entry.url))throw fault('remote_origin_not_allowed');await cdp('Page.navigateToHistoryEntry',{entryId:entry.id});}
        }
        await waitLoading();return {ok:true,...page()};
      }
      if(request.action==='snapshot'){
        const doc=document;
        const root = await cdp('Accessibility.getFullAXTree');
        const sources = [{ nodes: root.nodes || [], frameId: mainFrameId, sessionId: undefined, url:getUrl() }];
        if (runtime) {
          const addInlineFrames = async (tree, sessionId) => {
            for (const child of tree?.childFrames || []) {
              if (!allowed(child.frame?.url) && !['about:blank','about:srcdoc'].includes(child.frame?.url)) continue;
              const result = await frameCdp(sessionId, 'Accessibility.getFullAXTree', {frameId:child.frame.id});
              sources.push({ nodes: result.nodes || [], frameId: child.frame.id, sessionId,
                url: allowed(child.frame.url) ? child.frame.url : getUrl() });
              await addInlineFrames(child, sessionId);
            }
          };
          await addInlineFrames(frameTree.frameTree, undefined);
          for (const [sessionId, {frameId}] of frameTargets) {
            const remote = await frameCdp(sessionId, 'Page.getFrameTree');
            if (!allowed(remote.frameTree?.frame?.url)) continue;
            const result = await frameCdp(sessionId, 'Accessibility.getFullAXTree');
            sources.push({ nodes: result.nodes || [], frameId, sessionId, url:remote.frameTree.frame.url });
            await addInlineFrames(remote.frameTree, sessionId);
          }
        }
        const metrics=await cdp('Page.getLayoutMetrics');if(doc!==document)throw fault('stale_element_ref');
        refs.clear();const elements=[];const texts=[];const accessibility=[];
        for (const source of sources) for (const node of source.nodes.slice(0,5000)){
          if(node.ignored)continue;
          const role=cut(node.role?.value,50),name=cut(node.name?.value,300);
          // AX values are intentionally omitted, including password/input values.
          if(role==='StaticText' && name && texts.join('\n').length<16000)texts.push(name);
          if (runtime && accessibility.length < 300 && name) accessibility.push({role,name,id:node.nodeId,children:node.childIds?.slice(0,50),frame:source.frameId});
          if(node.backendDOMNodeId && !['StaticText','InlineTextBox','generic','none'].includes(role) && elements.length<300){
            const ref='e'+(runtime ? ++nextRuntimeRef : ++nextRef);refs.set(ref,{backendNodeId:node.backendDOMNodeId,document,generation:captured.generation,
              sessionId:source.sessionId,frameId:source.frameId,url:source.url});
            elements.push({ref,role,name,...(runtime ? {frame:source.frameId} : {})});
          }
        }
        const v=metrics.cssLayoutViewport||metrics.layoutViewport||{};
        return {ok:true,...page(),viewport:{width:v.clientWidth||0,height:v.clientHeight||0},text:texts.join('\n').slice(0,16000),elements,count:elements.length,...(runtime ? {accessibility,dialog:pageDialog} : {})};
      }
      if (runtime && request.action === 'click') {
        const result = await runAction({name:'mouse',ref:args.ref});
        await waitLoading();
        return {...result,ref:args.ref,generation:captured.generation};
      }
      if (runtime && request.action === 'fill') {
        const node = getNode(args.ref);
        const response = await withObject(node, objectId => frameCdp(node.sessionId, 'Runtime.callFunctionOn', {
          objectId, functionDeclaration:FILL, arguments:[{value:args.text}], returnByValue:true,
        }));
        if (!response.result?.value) throw fault('element_not_interactable');
        return {ok:true,ref:args.ref,generation:captured.generation};
      }
      if(['click','fill'].includes(request.action)){
        const ref=refs.get(args.ref);if(!ref || ref.document!==document || ref.generation!==captured.generation)throw fault('stale_element_ref');
        const refCheck=()=>{check();if(ref.document!==document)throw fault('stale_element_ref');};
        refCheck();const {node}=await cdp('DOM.describeNode',{backendNodeId:ref.backendNodeId});refCheck();
        const attrs=Object.fromEntries((node.attributes||[]).reduce((a,v,i,all)=>{if(i%2===0)a.push([v,all[i+1]]);return a;},[]));
        if(node.nodeName==='INPUT' && ['file','password','hidden'].includes(String(attrs.type||'').toLowerCase()))throw fault('element_not_allowed');
        if(request.action==='click'){
          await cdp('DOM.scrollIntoViewIfNeeded',{backendNodeId:ref.backendNodeId});refCheck();
          const {model}=await cdp('DOM.getBoxModel',{backendNodeId:ref.backendNodeId});refCheck();
          const q=model?.content;if(!Array.isArray(q)||q.length!==8)throw fault('element_not_interactable');
          const x=(q[0]+q[2]+q[4]+q[6])/4,y=(q[1]+q[3]+q[5]+q[7])/4;
          if(!Number.isFinite(x)||!Number.isFinite(y))throw fault('element_not_interactable');
          for(const type of ['mouseMoved','mousePressed','mouseReleased']){refCheck();await cdp('Input.dispatchMouseEvent',{type,x,y,...(type==='mouseMoved'?{}:{button:'left',clickCount:1})});}
        }else{
          const {object}=await cdp('DOM.resolveNode',{backendNodeId:ref.backendNodeId});refCheck();
          try {
            const r=await cdp('Runtime.callFunctionOn',{objectId:object.objectId,functionDeclaration:FILL,arguments:[{value:args.text}],returnByValue:true});
            if(r.result?.value!==true)throw fault('element_not_interactable');
          }finally{try{if(attachedWc===wc)await bounded(wc.debugger.sendCommand('Runtime.releaseObject',{objectId:object.objectId}));}catch{}}
        }
        await waitLoading();return {ok:true,ref:args.ref,generation:captured.generation};
      }
      if(request.action==='press'){
        for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,...KEYS[args.key],...(args.key==='Enter'&&type==='keyDown'?{text:'\r'}:{})});
        await waitLoading();return {ok:true,key:args.key,generation:captured.generation};
      }
      if(request.action==='screenshot'){
        const m=await cdp('Page.getLayoutMetrics');const v=m.cssLayoutViewport||m.layoutViewport||{};
        if(!(v.clientWidth>0&&v.clientHeight>0&&v.clientWidth<=4096&&v.clientHeight<=4096&&v.clientWidth*v.clientHeight<=8388608))throw fault('screenshot_too_large');
        const r=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false,fromSurface:true});
        if(typeof r.data!=='string'||r.data.length>Math.ceil(MAX_IMAGE/3)*4||!/^[A-Za-z0-9+/]*={0,2}$/.test(r.data))throw fault('screenshot_too_large');
        return {ok:true,image:{data:r.data,mimeType:'image/png'},width:v.clientWidth,height:v.clientHeight,generation:captured.generation};
      }
      if(request.action==='console'||request.action==='network'){
        const records=(request.action==='console'?consoleRecords:Array.from(networkRecords.values())).slice(-(args.limit||50));
        return {ok:true,records:records.map(r=>({...r})),count:records.length,generation:captured.generation};
      }
      throw fault('unknown_action');
    }finally{busy=false;emit();}
  }
  function execute(request,{signal,documentGeneration = browser.getDocumentGeneration?.()}={}) {
    const code=runtime ? (!validRuntimeAction(request.action,request.args) ? 'invalid_arguments' : null) : validateRequest(request);if(code)return Promise.resolve({ok:false,code});
    if(pending>=64)return Promise.resolve({ok:false,code:'busy'});
    const captured={epoch,generation:browser.getGeneration(),documentGeneration};pending++;
    const work=queue.then(()=>perform(request,signal,captured)).catch(e=>({ok:false,code:e.code||'cdp_error'})).finally(()=>{pending--;});
    queue=work.then(()=>{});return work;
  }
  function dispose(){disposed=true;enabled=false;invalidate();detach();unsubscribe();}
  emit();return {execute,setEnabled,status,invalidate,dispose,subscribePreview,
    unsubscribePreview: (id, code) => liveStream?.unsubscribe(id, code) ?? {ok:false, code:'stale_preview'},
    ackPreview: (id, sequence) => liveStream?.ack(id, sequence) ?? {ok:false, code:'stale_preview'},
    recordingFrame(index) {
      const frame = lastClip?.frames[index];
      return frame ? { id:lastClip.id, count:lastClip.frames.length, ...frame } : null;
    },
  };
}
module.exports={createBrowserAgent};
