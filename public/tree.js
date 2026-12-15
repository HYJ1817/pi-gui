/* 分支树。
 *
 * pi 的会话是一棵 append-only 的条目树（get_tree），每个节点都能「从此处
 * 分叉」开一条新支线（fork）。这是 pi 相对普通聊天界面最有价值的差异点，
 * 所以单独成模块。
 *
 * 注意这里**不 import rpc.js**：分叉动作由调用方以 onFork 回调传进来。
 * 否则会形成 rpc → tree（applyTree）与 tree → rpc（forkFrom）的循环依赖。 */

import { panels, S } from './state.js';
import { sendCommand, runtimeSessionAction, gitConversationScope } from './api.js';
import { runtimeStore, onRuntimeChange, seedRuntimeSnapshot } from './runtime-state.js';
import { launchRuntimeSession, runtimeActionNotice } from './runtime-resources.js';
import { closeModal } from './ui/modal.js';
import { openSecondarySurface } from './ui/secondary-surface.js';
import { createPaneHeader } from './right-pane.js';
import { toast } from './ui/toast.js';

const CLIP = 56;
const OWNER_KEYS = ['backendInstance', 'projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'conversationId', 'runtimeId', 'runtimeGeneration', 'sessionId'];
const sameOwner = (a, b) => Boolean(a && b && OWNER_KEYS.every(key => Object.hasOwn(a, key) && Object.hasOwn(b, key) && a[key] === b[key]));
const completeOwner = owner => owner && OWNER_KEYS.every(key => Object.hasOwn(owner, key)
  && (key === 'repoId' && owner[key] === null || typeof owner[key] === 'string' && owner[key].length > 0));
let classicPanel = null;

function clip(s, max = CLIP) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);
}

/* 内容块 → 一行文本。pi 的 content 既可能是字符串，也可能是
 * [{type:'text',text},…]（还可能混着 toolCall / thinking 块）。
 * 非文本块给一个短标记而不是丢掉 —— 一条「只有工具调用」的消息
 * 如果什么都不显示，节点就变成空白行。 */
function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const out = [];
  for (const p of content) {
    if (!p || typeof p !== 'object') continue;
    if (p.type === 'toolCall') out.push('调用 ' + (p.name || p.toolName || '工具'));
    else if (p.type === 'toolResult') out.push('工具结果');
    else if (p.type === 'thinking') out.push('（思考）');
    else if (typeof p.text === 'string' && p.text) out.push(p.text);
  }
  return out.join(' ');
}

const ROLE_LABEL = { user: '你', assistant: 'Pi', toolResult: '工具结果', system: '系统' };

function shortId(id) {
  return typeof id === 'string' && id ? id.slice(0, 8) : '';
}

/* 条目 → 一行可读文本。
 *
 * ⚠️ pi 的条目形状**不是统一的**，每种类型字段都不一样（依据 pi 源码
 * `dist/bundle/chunks/chunk-4DKZACXI.js` 的 append* 系列）：
 *
 *   message                { message: { role, content } }   ← 消息体是嵌套的
 *   model_change           { provider, modelId }
 *   thinking_level_change  { thinkingLevel }
 *   context_edit           { targetId, replacement }
 *   session_info           { name }
 *   label                  { targetId, label }
 *   compaction             { summary, tokensBefore }
 *   usage                  { kind, provider, model }
 *   custom / custom_message{ customType, content }
 *
 * 这里最初只读顶层的 `role` / `content`，而消息体其实在 `entry.message` 里 ——
 * 取不到就落到 `String(对象)`，于是真实会话里**每个消息节点都渲染成
 * 「message: [object Object]」**，整棵树等于没有信息。
 *
 * 现在**两种形状都认**（嵌套优先、顶层兜底）：pi 将来若改回扁平形状，
 * 也只是少一层解包，不会静默退化成 [object Object]。 */
export function entryText(entry, max = CLIP) {
  if (!entry || typeof entry !== 'object') return '（空条目）';
  const type = String(entry.type || '');

  if (type === 'message' || entry.role) {
    const m = entry.message && typeof entry.message === 'object' ? entry.message : entry;
    const role = String(m.role || entry.role || '');
    const who = ROLE_LABEL[role] || role || '消息';
    const body = clip(contentText(m.content) || m.text || '', max);
    return body ? `${who}：${body}` : who;
  }

  switch (type) {
    case 'model_change': {
      const id = [entry.provider, entry.modelId].filter(Boolean).join('/');
      return id ? `模型 → ${clip(id, max)}` : '模型切换';
    }
    case 'thinking_level_change':
      return entry.thinkingLevel ? `思考档位 → ${clip(entry.thinkingLevel, max)}` : '思考档位切换';
    case 'context_edit': {
      const t = shortId(entry.targetId);
      const what = entry.replacement == null ? '还原上下文' : '编辑上下文';
      return t ? `${what} → ${t}` : what;
    }
    case 'session_info':
      return entry.name ? `会话名 → ${clip(entry.name, max)}` : '会话名';
    case 'label':
      return entry.label ? `标签 → ${clip(entry.label, max)}` : '清除标签';
    case 'compaction':
      return typeof entry.tokensBefore === 'number' ? `压缩摘要（${entry.tokensBefore} tokens）` : '压缩摘要';
    case 'usage':
      return entry.kind ? `用量（${clip(entry.kind, max)}）` : '用量';
    case 'custom':
    case 'custom_message': {
      const body = clip(contentText(entry.content) || entry.customType || '', max);
      return body ? `自定义：${body}` : '自定义条目';
    }
    default: {
      const body = clip(entry.text || entry.name || '', max);
      return body || type || '条目';
    }
  }
}

/* 哪些条目算「对话」。
 *
 * pi 的树里混着大量**操作类**条目：model_change / thinking_level_change /
 * usage / context_edit / label / session_info / compaction。它们不是对话内容，
 * 列出来只会把真正的提问淹没掉（用户原话：「像切换模型这些操作就不用记录了」）。
 * 所以只留参与对话的 message / custom_message。
 *
 * ⚠️ 隐藏一个节点时，它的子节点必须**接到最近的可见祖先上** ——
 * 直接跳过整棵子树是不行的：pi 的条目是一条 parentId 链，
 * 一次 model_change 夹在两条消息中间，跳过它就会把后面整段对话切掉。 */
const CONVERSATION_TYPES = new Set(['message', 'custom_message']);

function isConversation(n) {
  const e = n && n.entry;
  if (!e || typeof e !== 'object') return false;
  // 扁平的顶层形状（role/content 在条目上）也认，见 entryText 的说明
  if (e.role) return true;
  return CONVERSATION_TYPES.has(String(e.type || ''));
}

function toVisibleForest(list) {
  const out = [];
  for (const n of list || []) {
    const kids = toVisibleForest(n.children || []);
    if (isConversation(n)) out.push({ ...n, children: kids });
    else out.push(...kids);
  }
  return out;
}

export function applyTree(data) {
  const raw = Array.isArray(data) ? data : data?.tree || [];
  const nodes = toVisibleForest(raw);
  S.treeData = nodes;

  // Classic SSE is not evidence for a Runtime owner, even while its tree tab is open.
  if (classicPanel?.isCurrent() && panels.tree === classicPanel.box) classicPanel.render(nodes);
}

/* 分叉回调。由 app.js 在装配阶段注入 —— 见文件头的说明。
 * 用注册而不是 import：applyTree 会在弹层开着时被 rpc.js 重新触发，
 * 需要拿到同一个回调，传参反而绕。 */
let onFork = () => {};
let onClone;
let onRuntimeFork = () => null;
export function setForkHandler(fn, clone) {
  onFork = fn;
  onClone = clone;
}
export function setRuntimeForkHandler(fn) {
  onRuntimeFork = fn;
}

export function renderTree(nodes, box, { fork = id => { closeModal(); onFork(id); }, canFork = () => true, disabledReason = '' } = {}) {
  box.innerHTML = '';

  if (!nodes.length) {
    box.innerHTML = '<div class="hint-empty">还没有可回溯的对话。这里只列你的提问与 Pi 的回答，切换模型之类的操作不会出现在这里。</div>';
    return;
  }

  /* 左对齐、不按深度递进缩进。
   *
   * 原来每深一层 paddingLeft +12px，长会话会一路斜到右边去 —— 而 pi 的条目
   * 是一条 parentId 链，绝大多数会话本来就是直的，阶梯没有带来任何信息。
   * 真正需要「结构」的只有分叉点，所以改成：**全部左对齐 + 在分叉处标一下**。 */
  const walk = (list) => {
    for (const n of list) {
      const id = n.entry?.id;
      const forkable = Boolean(id && fork && canFork(n.entry));
      const div = document.createElement(forkable ? 'button' : 'div');
      div.className = 'tree-node';
      if (forkable) {
        div.type = 'button';
        div.setAttribute('aria-label', '从此消息分叉');
        const action = document.createElement('span');
        action.className = 'tree-fork-action';
        action.textContent = '从消息分叉';
        div.appendChild(action);
      }

      const short = entryText(n.entry);
      const full = entryText(n.entry, 240);

      const txt = document.createElement('span');
      txt.className = 'tree-text';
      txt.textContent = short;
      if (n.label) {
        const lb = document.createElement('span');
        lb.className = 'tree-label';
        lb.textContent = n.label;
        txt.appendChild(lb);
      }
      div.appendChild(txt);

      const branches = (n.children || []).length;
      if (branches > 1) {
        const fk = document.createElement('span');
        fk.className = 'tree-fork';
        fk.textContent = `${branches} 条支线`;
        div.appendChild(fk);
      }

      if (forkable) {
        /* 节点文本截到 56 字，两条开头相似的消息会看不出区别 ——
         * 悬停给出完整那行，再补上可点击的说明。 */
        div.title = full === short ? '点击从此节点分叉' : `${full}\n点击从此节点分叉`;
        div.onclick = () => fork(id);
      } else {
        div.classList.add('static');
        if (id && disabledReason) {
          div.setAttribute('aria-disabled', 'true');
          div.title = `${full}\n${disabledReason}`;
        } else if (full !== short) div.title = full;
      }
      box.appendChild(div);
      if (branches) walk(n.children);
    }
  };
  walk(nodes);
}

function branchFailure(result) {
  if (result?.code === 'not_dispatched') return '复制请求未发送，可重新点击复制。';
  if (result?.code === 'session_unavailable') return '当前会话历史未保存或无法读取，请确认历史后再试。';
  if (result?.code === 'branch_unavailable') return '此会话不支持分叉或复制。';
  if (result?.code === 'pi_request_failed') return '分叉或复制失败，请刷新分支树后再试。';
  return runtimeActionNotice(result) || '分叉或复制结果未获确认，请先刷新会话列表核对。';
}

// The branch response carries the verified dormant item. The following list
// refresh is best effort and may fail; never repeat the mutation to recover it.
function confirmedBranch(result, source) {
  const id = result?.conversationId;
  if (!result?.ok || typeof id !== 'string' || !id || id === source.conversationId
      || runtimeStore.backendInstance() !== source.backendInstance) return null;
  const existing = runtimeStore.get(id)?.item;
  const item = existing || result.item;
  if (item?.kind !== 'project' || item.conversationId !== id || !item.nativeSessionId || item.nativeSessionId === source.sessionId
      || result.item && result.item.nativeSessionId !== item.nativeSessionId
      || !['projectId', 'repoId', 'workspaceId', 'workspaceEpoch'].every(key => item.workspace?.[key] === source[key])) return null;
  if (!existing) seedRuntimeSnapshot({ backendInstance: source.backendInstance, items: [item] });
  return runtimeStore.get(id) ? id : null;
}

export function openBranchPanel(target = null) {
  // A missing/dormant Runtime owner is not permission to fall back to Classic.
  const id = target?.id || gitConversationScope();
  const runtime = Boolean(id);
  const captured = runtime ? { id, owner: target ? target.owner && { ...target.owner }
    : runtimeStore.get(id)?.owner && { ...runtimeStore.get(id).owner } } : null;
  const legacy = { ...S.legacyOwner }, cwd = S.cwd;
  return openSecondarySurface('tree', (host, view) => {
    host.classList.add('tree-surface');
    let pending = false, branching = false, unconfirmed = false, token = 0;
    const current = () => view.isCurrent() && (runtime ? gitConversationScope() === captured.id
      : !gitConversationScope() && S.cwd === cwd && Object.keys(legacy).length === Object.keys(S.legacyOwner || {}).length
        && Object.entries(legacy).every(([key, value]) => S.legacyOwner?.[key] === value));
    const readable = () => current() && completeOwner(captured?.owner) && captured.owner.conversationId === captured.id
      && sameOwner(captured.owner, runtimeStore.get(captured.id)?.owner)
      && runtimeStore.get(captured.id)?.item.lifecycle === 'ready';
    const refresh = document.createElement('button');
    refresh.type = 'button'; refresh.className = 'btn tiny ghost'; refresh.textContent = '刷新';
    const clone = document.createElement('button');
    clone.type = 'button'; clone.className = 'btn tiny ghost'; clone.textContent = '复制当前分支';
    if (runtime) clone.disabled = !readable();
    const header = createPaneHeader({ title: '分支树', actions: [refresh, clone] });
    const box = document.createElement('div'); box.className = 'tree rp-scroll';
    host.append(header.el);
    host.append(box);
    const status = text => {
      const hint = document.createElement('div'); hint.className = 'hint-empty'; hint.setAttribute('role', 'status');
      hint.textContent = text; box.replaceChildren(hint);
    };
    const render = nodes => renderTree(nodes, box, runtime ? {
      fork: entryId => void branch({ type: 'fork', entryId }),
      canFork: entry => (entry.message?.role || entry.role) === 'user',
    }
      : { fork: entryId => { if (current() && !branching) { closeModal(); onFork(entryId); } },
        canFork: entry => (entry.message?.role || entry.role) === 'user' });
    const busy = value => {
      pending = value; refresh.disabled = value || runtime && !readable();
      clone.disabled = value || unconfirmed || runtime && !readable();
      clone.setAttribute('aria-busy', String(value && branching));
      refresh.setAttribute('aria-busy', String(value && !branching)); box.setAttribute('aria-busy', String(value));
    };
    async function read() {
      if (!current() || pending) return;
      if (runtime && !readable()) {
        busy(false); status('请先恢复这条会话，再重新打开分支树。'); return;
      }
      const request = ++token;
      busy(true);
      if (!box.children.length) status('正在读取分支树…');
      const result = runtime ? await runtimeSessionAction({ action: 'read', owner: captured.owner, command: { type: 'get_tree' } })
        : await sendCommand({ type: 'get_tree' }, { notify: false });
      if (request !== token || !current() || runtime && !readable()) return;
      busy(false);
      if (!result?.ok || runtime && !Array.isArray(result.data?.tree)) {
        status('分支树读取失败，请点击刷新重试。'); return;
      }
      if (runtime) render(toVisibleForest(result.data.tree));
    }
    async function branch(command) {
      if (!current() || pending || branching || clone.disabled || runtime && !readable()) return;
      const intent = runtime && onRuntimeFork(captured.id);
      branching = true;
      busy(true);
      try {
        const result = runtime ? await launchRuntimeSession({ action: 'branch', owner: captured.owner, command })
          : await onClone?.(() => {
            if (current()) status('复制结果尚未确认，请核对会话列表，不要重复复制。');
          });
        if (runtime) {
          const id = confirmedBranch(result, captured.owner);
          if (!intent?.current() || runtimeStore.backendInstance() !== captured.owner.backendInstance) return;
          if (id && intent.select(id)) { view.close(); return; }
          // Registry may retire the source before reporting failure, which
          // disposes its tree. Warn only while that same intent is selected.
          if (!current() && result?.code !== 'cancelled') toast(branchFailure(result), 'warn');
        } else if (result?.ok) {
          view.close();
          return;
        }
        if (current() && result?.code !== 'cancelled') {
          unconfirmed = result?.code === 'branch_unconfirmed' || result?.ok === true || result?.network === true;
          status(!runtime && unconfirmed ? '复制结果未获确认，请刷新页面核对会话，不要重复复制。' : branchFailure(result));
        }
      } finally {
        branching = false;
        if (current()) busy(false);
      }
    }
    refresh.onclick = read;
    clone.onclick = () => branch({ type: 'clone' });
    panels.tree = box;
    const panel = { box, isCurrent: current, render };
    classicPanel = runtime ? null : panel;
    if (!runtime) render(S.treeData);
    const unsubscribe = runtime ? onRuntimeChange(() => {
      if (branching || readable()) return;
      token++; busy(false); refresh.disabled = true;
      if (current()) status('会话已变化，请恢复会话后重新打开分支树。');
    }) : null;
    view.onDispose(() => {
      token++; unsubscribe?.();
      if (panels.tree === box) panels.tree = null;
      if (classicPanel === panel) classicPanel = null;
    });
    void read();
  }, { label: '分支树' });
}
