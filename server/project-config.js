/* 项目配置（`<project>/.pi-gui/config.json`）。
 *
 * ---------- 这个模块的定位 ----------
 *
 * 它是**项目偏好的持久层**，不是第二套运行时状态系统。
 * 运行中的真实状态仍以 runtime（cwd）+ pi RPC（模型 / 思考档位）为权威。
 * 所以这里只回答两个问题：
 *
 *   1. 这个项目**希望**用什么模型 / 思考档位 / 指令？（读盘，给 pi 的启动参数用）
 *   2. 用户改了偏好没有？（写盘）
 *
 * 它不缓存、不订阅事件、不参与实时渲染，也不回答「现在生效的是什么」——
 * 那个答案只有 pi 的 get_state 能给（不支持的档位会被 pi 自己夹到别的值上）。
 *
 * ---------- 为什么配置放在项目里，而不是数据目录 ----------
 *
 * 备选方案是 `PI_GUI_DATA/projects/<id>/config.json`，用绝对路径做 key。
 * 放弃它的原因是那条路**不满足「配置跟项目走」**：目录一改名或一移动，
 * 绝对路径就变了，配置等于丢了；而项目内的 `.pi-gui/` 会跟着目录一起走。
 * 代价是往用户仓库里写一个目录，用 `.pi-gui/` 这个点目录把影响收窄
 * （点开头，pi 的目录列举不会显示它，也不会被当成上下文文件加载）。
 *
 * ---------- 绝不写入的东西 ----------
 *
 * API Key、PI_GUI_TOKEN、任何供应商密钥。字段白名单（CONFIG_FIELDS）之外
 * 的键在归一化阶段就被丢掉，写盘时只写归一化后的结果，所以「传进来什么就写什么」
 * 这条路不存在。见 tests/project-config.cjs 的密钥相关用例。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { json, readBody, parseJsonObject, sendRequestError } from './http-utils.js';
import { normalizeFallbackConfig } from '../lib/model-fallback.js';
import * as secureFiles from '../lib/secure-files.js';

/* 配置格式版本。字段增删改语义时 +1，并在 MIGRATIONS 里补一条升级函数。 */
export const CONFIG_VERSION = 2;

/** 项目内的配置目录名。点开头，避免出现在目录列举里。 */
export const DIR_NAME = '.pi-gui';
export const FILE_NAME = 'config.json';

/* pi 注入项目指令的载体文件。
 *
 * 它由 config.json 的 instructions 字段**派生**出来：每次项目激活 / 保存配置时
 * 重新生成。之所以要落一个文件，是因为 pi 的 `--append-system-prompt` 接受
 * 「文本或文件路径」（见 pi docs/usage.md，实现见 core/resource-loader.js 的
 * resolvePromptInput：existsSync 命中就读文件），而指令是多行文本，
 * 塞进命令行会在 Windows 的 cmd 里被换行截断。
 *
 * 文件名带 `.generated` 是刻意的：它是产物，不是输入，手改会在下次同步时被覆盖。
 */
export const INSTRUCTIONS_FILE_NAME = 'instructions.generated.md';

/* 各字段上限。存在的意义不是「防恶意」（本服务只监听回环），
 * 而是防**手滑**：一个 20MB 的指令会被塞进每次请求的系统提示词。
 * instructions 取 32KB —— 远超正常项目约定，又远小于会拖垮上下文的量级。 */
export const LIMITS = Object.freeze({
  instructions: 32 * 1024,
  ignore: 200,
  ignoreItem: 300,
  commands: 50,
  commandName: 60,
  commandText: 500,
  provider: 100,
  modelId: 300,
});
// Covers all supported fields at once, including six-byte JSON escapes per
// UTF-16 code unit and the bounded fallback chain. A larger on-disk file must
// fail as a complete read; parsing a truncated prefix would lose merge inputs.
const MAX_CONFIG_BYTES = 1024 * 1024;

/* pi 支持的思考档位。**不要自己发明枚举** —— 这份列表来自 pi 自己的
 * dist/cli/args.js（VALID_THINKING_LEVELS），实测 `pi --thinking bogus`
 * 报的合法值就是这七个。
 * 注意 xhigh / max 只在模型支持时才可用；本项目只把它当**偏好**保存，
 * 具体落到哪个档位由 pi 按当前模型决定，界面显示 get_state 回读的生效值。 */
export const THINKING_LEVELS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

/* 默认配置 —— **唯一的默认值来源**。
 * 后端别处不许再写一份，前端也不许自己写一份（前端一律用接口返回的 config）。 */
export const DEFAULT_CONFIG = Object.freeze({
  version: CONFIG_VERSION,
  model: null,
  thinking: null,
  instructions: '',
  ignore: [],
  commands: [],
  fallback: Object.freeze({ enabled: false, chain: Object.freeze([]) }),
});

/** 允许出现在配置文件里的键。其余一律丢弃。 */
const CONFIG_FIELDS = Object.freeze(['version', 'model', 'thinking', 'instructions', 'ignore', 'commands', 'fallback']);

/** 默认配置的深拷贝。数组字段必须每次新建，否则调用方一 push 就污染了默认值。 */
export function defaultConfig() {
  return {
    version: CONFIG_VERSION,
    model: null,
    thinking: null,
    instructions: '',
    ignore: [],
    commands: [],
    fallback: { enabled: false, chain: [] },
  };
}

/* 版本迁移表：键 = 源版本，值 = 把该版本的对象升到「键+1」的纯函数。
 *
 * v1 → v2 增加默认关闭的 fallback；只在显式保存时写盘，读取不迁移文件。 */
const MIGRATIONS = Object.create(null);
MIGRATIONS[1] = raw => ({ ...raw, version: 2, fallback: { enabled: false, chain: [] } });

/* ---------- 归一化（纯函数，不碰磁盘） ---------- */

function asString(v, max) {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  if (!t) return undefined;
  return t.length > max ? t.slice(0, max) : t;
}

function normalizeModel(v, warn) {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'object' || Array.isArray(v)) {
    warn('model 必须是 { provider, id } 对象，已忽略');
    return null;
  }
  const provider = asString(v.provider, LIMITS.provider);
  const id = asString(v.id, LIMITS.modelId);
  if (!provider || !id) {
    warn('model 缺少 provider 或 id，已忽略');
    return null;
  }
  // 只取这两个键 —— 模型条目里可能有 apiKey 之类的字段，绝不能顺手带进项目配置
  return { provider, id };
}

function normalizeThinking(v, warn) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string') {
    warn('thinking 必须是字符串，已忽略');
    return null;
  }
  const t = v.trim();
  if (!THINKING_LEVELS.includes(t)) {
    warn(`thinking 取值 "${t.slice(0, 40)}" 不在 pi 支持的档位里，已忽略`);
    return null;
  }
  return t;
}

function normalizeInstructions(v, warn) {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'string') {
    warn('instructions 必须是字符串，已忽略');
    return '';
  }
  if (v.length > LIMITS.instructions) {
    warn(`instructions 超过 ${Math.round(LIMITS.instructions / 1024)} KB，已截断`);
    return v.slice(0, LIMITS.instructions);
  }
  return v;
}

/* 单项不合法就丢掉那一项，但**要说出来** —— 静默吞掉用户写的规则，
 * 表现是「我明明加了，怎么没生效」，而这条规则本身又不报错，最难查。
 * 整字段类型错（不是数组）走上面那条分支。 */
function normalizeIgnore(v, warn) {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) {
    warn('ignore 必须是字符串数组，已忽略');
    return [];
  }
  const valid = [];
  let dropped = 0;
  for (const item of v) {
    const s = asString(item, LIMITS.ignoreItem);
    if (!s) {
      dropped++;
      continue;
    }
    if (!valid.includes(s)) valid.push(s);
  }
  if (dropped) warn(`ignore 里有 ${dropped} 项不是有效字符串，已忽略`);
  if (valid.length > LIMITS.ignore) warn(`ignore 超过 ${LIMITS.ignore} 条，已截断`);
  return valid.slice(0, LIMITS.ignore);
}

function normalizeCommands(v, warn) {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) {
    warn('commands 必须是数组，已忽略');
    return [];
  }
  const valid = [];
  let dropped = 0;
  for (const item of v) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      dropped++;
      continue;
    }
    const name = asString(item.name, LIMITS.commandName);
    const command = asString(item.command, LIMITS.commandText);
    if (!name || !command) {
      dropped++;
      continue;
    }
    valid.push({ name, command });
  }
  if (dropped) warn(`commands 里有 ${dropped} 条缺少 name 或 command，已忽略`);
  if (valid.length > LIMITS.commands) warn(`commands 超过 ${LIMITS.commands} 条，已截断`);
  return valid.slice(0, LIMITS.commands);
}

/**
 * 把任意输入归一化成合法配置。**纯函数**，不读盘不抛错。
 *
 * 处理原则（规格第 3、21 节）：
 *   - 未知字段 → 丢弃
 *   - 缺少字段 → 用默认值
 *   - 类型错误   → 用默认值 + 一条警告（不崩、不静默）
 *   - version 高于本程序支持的 → 内容**不猜**，整体退回默认值 + 兼容性警告。
 *     猜的代价是把未来格式的字段误读成今天的语义，比读不出来危险得多。
 *
 * @returns {{ config: object, warnings: string[], unsupportedVersion: number|null }}
 */
export function normalizeConfig(raw) {
  const warnings = [];
  const warn = (m) => {
    if (m && !warnings.includes(m)) warnings.push(m);
  };

  if (raw === null || raw === undefined) {
    return { config: defaultConfig(), warnings, unsupportedVersion: null };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    warn('配置文件顶层不是对象，已按默认值处理');
    return { config: defaultConfig(), warnings, unsupportedVersion: null };
  }

  // ---- version ----
  let version = CONFIG_VERSION;
  if (raw.version !== undefined && raw.version !== null) {
    const n = Number(raw.version);
    if (!Number.isInteger(n) || n < 1) {
      warn(`version 不是正整数（${JSON.stringify(raw.version).slice(0, 40)}），已按 v${CONFIG_VERSION} 处理`);
    } else if (n > CONFIG_VERSION) {
      return {
        config: defaultConfig(),
        warnings: [
          `配置文件的 version=${n} 高于本程序支持的 v${CONFIG_VERSION}，` +
            `已按默认值显示；直接保存会覆盖它，建议先备份 ${DIR_NAME}/${FILE_NAME}`,
        ],
        unsupportedVersion: n,
      };
    } else {
      version = n;
    }
  }

  // ---- 迁移 ----
  let migrated = raw;
  for (let v = version; v < CONFIG_VERSION; v++) {
    const step = MIGRATIONS[v];
    if (typeof step !== 'function') {
      warn(`缺少 v${v} → v${v + 1} 的迁移函数，未知部分按默认值处理`);
      break;
    }
    migrated = step(migrated);
  }

  const config = defaultConfig();
  config.model = normalizeModel(migrated.model, warn);
  config.thinking = normalizeThinking(migrated.thinking, warn);
  config.instructions = normalizeInstructions(migrated.instructions, warn);
  config.ignore = normalizeIgnore(migrated.ignore, warn);
  config.commands = normalizeCommands(migrated.commands, warn);
  config.fallback = normalizeFallbackConfig(migrated.fallback, config.model);
  if (migrated.fallback?.enabled === true && !config.fallback.enabled) warn('自动备用至少需要一个不同于默认模型的备用模型，已关闭');
  if (Array.isArray(migrated.fallback?.chain) && config.fallback.chain.length !== migrated.fallback.chain.length) warn('自动备用中的重复、无效或默认模型条目已忽略');

  return { config, warnings, unsupportedVersion: null };
}

/* ---------- 路径 ---------- */

export function projectDir(cwd) {
  return path.join(cwd, DIR_NAME);
}
export function configPath(cwd) {
  return path.join(projectDir(cwd), FILE_NAME);
}
export function instructionsPath(cwd) {
  return path.join(projectDir(cwd), INSTRUCTIONS_FILE_NAME);
}

/* ---------- 原子写 ---------- */

/* 路径始终相对于已授权根目录，读写都交给安全文件原语固定对象身份。
 * 原子发布由原语负责；这里不再通过重新解析绝对路径进行临时文件替换。 */
function secureRelative(root, file) {
  const rel = path.relative(path.resolve(root), path.resolve(file)).replace(/\\/g, '/');
  if (!rel || rel.startsWith('../') || path.isAbsolute(rel)) throw Object.assign(new Error('secure_files_path_invalid'), { code: 'secure_files_path_invalid' });
  return rel;
}
function captureRootWitness(root) {
  if (process.platform !== 'win32') throw Object.assign(new Error('secure_files_unsupported'), { code: 'secure_files_unsupported' });
  return secureFiles.captureSync(root, '.');
}
function readTextBounded(root, file, maxBytes, { rootWitness = null, witness = null } = {}) {
  const rw = rootWitness || captureRootWitness(root), rel = secureRelative(root, file);
  const w = witness || secureFiles.captureSync(root, rel, { rootWitness: rw });
  if (w?.target?.size > maxBytes) throw Object.assign(new Error('secure_files_budget'), { code: 'secure_files_budget' });
  const result = secureFiles.readSync(root, rel, { witness: w, rootWitness: rw, maxBytes });
  if (result.bytes.length !== w?.target?.size) throw Object.assign(new Error('secure_files_read_incomplete'), { code: 'secure_files_read_incomplete' });
  return { text: result.bytes.toString('utf8'), rootWitness: rw, witness: w };
}
async function captureRootWitnessAsync(root, options = {}) {
  if (process.platform !== 'win32') throw Object.assign(new Error('secure_files_unsupported'), { code: 'secure_files_unsupported' });
  return secureFiles.capture(root, '.', options);
}
async function readTextBoundedAsync(root, file, maxBytes, { rootWitness = null, witness = null, signal = null } = {}) {
  const rw = rootWitness || await captureRootWitnessAsync(root, { signal });
  const rel = secureRelative(root, file);
  const result = await secureFiles.read(root, rel, { witness, rootWitness: rw, maxBytes, signal });
  const verified = result.witness;
  if (!verified || verified.target?.size > maxBytes) throw Object.assign(new Error('secure_files_budget'), { code: 'secure_files_budget' });
  if (result.bytes.length !== verified.target.size) throw Object.assign(new Error('secure_files_read_incomplete'), { code: 'secure_files_read_incomplete' });
  return { text: result.bytes.toString('utf8'), rootWitness: rw, witness: verified };
}
async function writeFileAtomicAsync(root, file, text, { rootWitness = null, expected, signal = null, beforeDispatch = null } = {}) {
  if (process.platform !== 'win32') throw Object.assign(new Error('secure_files_unsupported'), { code: 'secure_files_unsupported' });
  const rw = rootWitness || await captureRootWitnessAsync(root, { signal }), rel = secureRelative(root, file), parent = path.posix.dirname(rel);
  let target = expected;
  if (target === undefined) {
    target = await secureFiles.capture(root, rel, { rootWitness: rw, allowMissingParents: true, signal });
  }
  if (!target) target = { ...rw, path: rel, parents: [], target: { name: path.posix.basename(rel), type: 'missing', identity: null, size: 0, lastWrite: null, links: 0 } };
  if (target.target?.type === 'missing' && parent !== '.') {
    const existing = target.parents || [], prefix = existing.map(item => item.name).join('/') || '.';
    const prior = existing.length ? { ...target, path: prefix, parents: existing.slice(0, -1), target: existing.at(-1) } : rw;
    const parentAuthorization = { path: prefix, witness: prior, missingParents: parent.split('/').slice(existing.length) };
    const prepared = (await secureFiles.ensureDir(root, parent, { rootWitness: rw, parentAuthorization, signal, beforeDispatch })).witness;
    target = { ...prepared, path: rel, parents: [...prepared.parents, prepared.target], target: target.target };
  }
  const result = await secureFiles.write(root, rel, Buffer.from(text, 'utf8'), { expected: target, rootWitness: rw, signal, beforeDispatch });
  return { rootWitness: rw, witness: result.witness };
}
async function removeFileBoundedAsync(root, file, { rootWitness = null, signal = null, beforeDispatch = null } = {}) {
  if (process.platform !== 'win32') throw Object.assign(new Error('secure_files_unsupported'), { code: 'secure_files_unsupported' });
  const rw = rootWitness || await captureRootWitnessAsync(root, { signal }), rel = secureRelative(root, file);
  let witness;
  try { witness = await secureFiles.capture(root, rel, { rootWitness: rw, signal }); }
  catch (error) { if (error?.code === 'secure_files_not_found') return false; throw error; }
  if (witness?.target?.type === 'missing') return false;
  if (witness?.target?.type !== 'file') throw Object.assign(new Error('secure_files_native_refused'), { code: 'secure_files_native_refused' });
  await secureFiles.remove(root, rel, { witness, rootWitness: rw, signal, beforeDispatch });
  return true;
}
function writeFileAtomic(root, file, text, { rootWitness = null, expected } = {}) {
  if (process.platform !== 'win32') throw Object.assign(new Error('secure_files_unsupported'), { code: 'secure_files_unsupported' });
  const rw = rootWitness || captureRootWitness(root), rel = secureRelative(root, file), parent = path.posix.dirname(rel);
  if (parent && parent !== '.') secureFiles.ensureDirSync(root, parent, { rootWitness: rw });
  let target = expected;
  // undefined is an uncaptured direct write. Explicit null means the caller
  // authorized absence while the parent did not yet exist: keep create-only
  // semantics instead of granting authority to an object that appeared later.
  if (target === undefined) {
    try { target = secureFiles.captureSync(root, rel, { rootWitness: rw }); }
    catch (error) { if (error?.code !== 'secure_files_not_found') throw error; }
  }
  secureFiles.writeSync(root, rel, Buffer.from(text, 'utf8'), { expected: target, rootWitness: rw });
  return { rootWitness: rw, witness: secureFiles.captureSync(root, rel, { rootWitness: rw }) };
}
function removeFileBounded(root, file, { rootWitness = null } = {}) {
  if (process.platform !== 'win32') throw Object.assign(new Error('secure_files_unsupported'), { code: 'secure_files_unsupported' });
  const rw = rootWitness || captureRootWitness(root), rel = secureRelative(root, file);
  let witness; try { witness = secureFiles.captureSync(root, rel, { rootWitness: rw }); }
  catch (error) { if (error?.code === 'secure_files_not_found') return false; throw error; }
  if (witness?.target?.type === 'missing') return false;
  if (witness?.target?.type !== 'file') throw Object.assign(new Error('secure_files_native_refused'), { code: 'secure_files_native_refused' });
  secureFiles.removeSync(root, rel, { witness, rootWitness: rw }); return true;
}

const sameOwner = (a, b) => a === b || Boolean(a && b && typeof a === 'object' && !Array.isArray(a)
  && Object.keys(a).length === Object.keys(b).length && Object.keys(b).every(key => a[key] === b[key]));
const scopeFailure = code => { throw Object.assign(Error(code), { code }); };

// A form revision is a comparison value, never write authority. Only the fresh
// read used for merging can supply the native writer's expected witness. Ignore
// directory timestamps (unrelated edits), but include directory replacements.
function formRevision(detail, target) {
  const w = detail.auth?.witness, leaf = w?.target;
  if (detail.securityFailure || !w?.root?.identity || !leaf) return null;
  if (detail.public.exists ? leaf.type !== 'file' || !leaf.identity || !leaf.contentHash : leaf.type !== 'missing') return null;
  return createHash('sha256').update(JSON.stringify([
    target, detail.public.cwd, w.root.identity, w.rootChain.map(entry => entry.identity),
    w.parents.map(entry => entry.identity), w.path, leaf.type, leaf.identity, leaf.size, leaf.lastWrite, leaf.contentHash,
  ])).digest('hex');
}

function changedConfig() {
  return { status: 409, body: { ok: false, code: 'project_config_changed',
    error: '项目设置已更新或缺少打开时的版本。这次没有保存，请核对最新设置。' } };
}

function saveError(error) {
  if (error.code === 'secure_files_commit_unknown') return { status: 409, body: { ok: false, code: error.code,
    commitState: 'unknown', error: '保存结果尚未确认，请重新读取项目设置后核对。本次未自动重试。' } };
  if (['secure_files_stale', 'secure_files_not_found', 'secure_files_exists'].includes(error.code)) return changedConfig();
  if (['stale_workspace', 'stale_runtime'].includes(error.code)) throw error;
  return { status: 500, body: { ok: false, code: 'save_failed', error: '保存失败，请检查项目目录是否可写后重试。' } };
}

/** The renderer supplies an identity, never a project path. Both live and
 * dormant conversations retain their captured workspace and owner (or null).
 * Focus is deliberately not authority: navigating to C must not retarget B's
 * already-open project settings. withWorkspace re-proves registration/epoch. */
export function createProjectConfigScope({ getRegistry, withWorkspace }) {
  return async (req, action) => {
    const header = req.headers?.['x-pi-gui-project-scope'];
    let scope;
    try { scope = typeof header === 'string' && header.length <= 8192 ? JSON.parse(header) : null; }
    catch { scope = null; }
    if (!scope || typeof scope !== 'object' || Array.isArray(scope)
      || Object.keys(scope).length !== 4 || !['conversationId', 'workspaceId', 'workspaceEpoch', 'owner'].every(key => Object.hasOwn(scope, key))
      || typeof scope.conversationId !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(scope.conversationId)
      || !['workspaceId', 'workspaceEpoch'].every(key => typeof scope[key] === 'string' && scope[key].length > 0 && scope[key].length <= 256)) {
      scopeFailure('stale_workspace');
    }
    const registry = getRegistry();
    const current = () => {
      const identity = registry?.workspaceIdentityOf(scope.conversationId);
      if (!identity || identity.id !== scope.workspaceId || identity.epoch !== scope.workspaceEpoch) scopeFailure('stale_workspace');
      if (!sameOwner(scope.owner, registry.getOwner(scope.conversationId))) scopeFailure('stale_runtime');
      return identity;
    };
    return withWorkspace(current(), workspace => {
      current(); // The owner may have changed while workspace validation awaited.
      const stored = registry.historyTarget(scope.conversationId);
      if (!workspace?.cwd || workspace.workspaceId !== scope.workspaceId || workspace.workspaceEpoch !== scope.workspaceEpoch
        || !stored?.cwd || path.resolve(stored.cwd) !== path.resolve(workspace.cwd)) scopeFailure('stale_workspace');
      return action({ cwd: workspace.cwd, scope, isCurrent: current });
    });
  };
}

/* ---------- 模块 ---------- */

/**
 * @param runtime   共享运行态。**唯一**的项目来源，不接受调用方传路径
 *                  （规格第 8 节：配置只能作用于当前项目）。
 * @param env       环境变量来源，默认 process.env。用来判断哪些开关被环境变量钉住了。
 * @param restartPi 需要重启 pi 时的回调（注入而不是 import，避免与 rpc-bridge 成环）
 */
export function createProjectConfig({ runtime, env = process.env, restartPi = null, instructionsFile = null, instructionsRoot = null, withScopedProject = null, readModelOptions = null, getClassicScope = null }) {
  /** 环境变量钉住了哪些开关。只回布尔，绝不回值 —— 免得把模型名甚至密钥漏到前端。 */
  function envPins() {
    const has = (k) => Boolean(String(env[k] || '').trim());
    return { provider: has('PI_PROVIDER'), model: has('PI_MODEL'), thinking: has('PI_THINKING') };
  }

  /**
   * 读当前项目的配置。**任何情况下都不抛**（规格第 21 节）：
   * 文件不存在 / 空文件 / 非法 JSON / 权限不足 / 目录只读，一律退回默认值 + 警告。
   * 调用方拿到的 config 永远是一个可以直接渲染的合法对象。
   */
  function instructionTarget(cwd) {
    const file = instructionsFile || instructionsPath(cwd);
    const root = instructionsFile ? instructionsRoot : cwd;
    if (!root) throw Object.assign(new Error('secure_files_path_invalid'), { code: 'secure_files_path_invalid' });
    secureRelative(root, file);
    return { root: path.resolve(root), file: path.resolve(file) };
  }
  function readDetailed() {
    const cwd = runtime.getCurrentCwd();
    if (!cwd) return { public: { hasProject: false, cwd: null, path: null, exists: false, config: null, warnings: [] }, auth: null, securityFailure: false };
    const file = configPath(cwd), warnings = []; let text = null, exists = false, auth = null, securityFailure = false;
    try {
      const rw = captureRootWitness(cwd);
      try {
        const result = readTextBounded(cwd, file, MAX_CONFIG_BYTES, { rootWitness: rw });
        text = result.text; auth = { rootWitness: rw, witness: result.witness }; exists = true;
      } catch (err) {
        if (err?.code !== 'secure_files_not_found') throw err;
        let missing = null;
        try { missing = secureFiles.captureSync(cwd, secureRelative(cwd, file), { rootWitness: rw }); } catch (captureError) { if (captureError?.code !== 'secure_files_not_found') throw captureError; }
        auth = { rootWitness: rw, witness: missing };
      }
    }
    catch (err) { securityFailure = err?.code !== 'secure_files_not_found'; if (securityFailure) warnings.push(`\u8bfb\u53d6 ${DIR_NAME}/${FILE_NAME} \u5931\u8d25\uff08${err.code || err.message}\uff09\uff0c\u5df2\u6309\u9ed8\u8ba4\u503c\u5904\u7406`); }
    if (!exists) return { public: { hasProject: true, cwd, path: file, exists: false, config: defaultConfig(), warnings }, auth, securityFailure };
    if (!text || !text.trim()) { warnings.push(`${DIR_NAME}/${FILE_NAME} \u662f\u7a7a\u6587\u4ef6\uff0c\u5df2\u6309\u9ed8\u8ba4\u503c\u5904\u7406`); return { public: { hasProject: true, cwd, path: file, exists: true, config: defaultConfig(), warnings }, auth, securityFailure }; }
    let raw; try { raw = JSON.parse(text); } catch (err) { warnings.push(`${DIR_NAME}/${FILE_NAME} \u4e0d\u662f\u5408\u6cd5 JSON\uff08${err.message.slice(0, 80)}\uff09\uff0c\u5df2\u6309\u9ed8\u8ba4\u503c\u5904\u7406\uff1b\u6587\u4ef6\u6ca1\u6709\u88ab\u6539\u52a8\uff0c\u4fdd\u5b58\u540e\u624d\u4f1a\u8986\u76d6\u5b83`); return { public: { hasProject: true, cwd, path: file, exists: true, config: defaultConfig(), warnings }, auth, securityFailure }; }
    const normalized = normalizeConfig(raw); warnings.push(...normalized.warnings); return { public: { hasProject: true, cwd, path: file, exists: true, config: normalized.config, warnings }, auth, securityFailure };
  }
  function read() { return readDetailed().public; }

  async function readDetailedAsync({ signal = null, cwd = runtime.getCurrentCwd() } = {}) {
    if (!cwd) return { public: { hasProject: false, cwd: null, path: null, exists: false, config: null, warnings: [] }, auth: null, securityFailure: false };
    const file = configPath(cwd), warnings = []; let text = null, exists = false, auth = null, securityFailure = false;
    try {
      const rw = await captureRootWitnessAsync(cwd, { signal });
      try {
        const result = await readTextBoundedAsync(cwd, file, MAX_CONFIG_BYTES, { rootWitness: rw, signal });
        text = result.text; auth = { rootWitness: rw, witness: result.witness }; exists = true;
      } catch (err) {
        if (err?.code !== 'secure_files_not_found') throw err;
        let missing = null;
        try { missing = await secureFiles.capture(cwd, secureRelative(cwd, file), { rootWitness: rw, allowMissingParents: true, signal }); }
        catch (captureError) { if (captureError?.code !== 'secure_files_not_found') throw captureError; }
        if (missing?.target?.type !== 'missing') throw Object.assign(Error('secure_files_stale'), { code: 'secure_files_stale' });
        auth = { rootWitness: rw, witness: missing };
      }
    } catch (err) {
      securityFailure = err?.code !== 'secure_files_not_found';
      if (err?.code === 'secure_files_unsupported') {
        warnings.push('当前平台不支持安全读取项目配置，已使用默认值。请在 Windows 端管理项目设置。');
        return { public: { hasProject: true, cwd, path: file, exists: false, config: defaultConfig(), warnings, configReadIssue: 'secure_files_unsupported' },
          auth: null, securityFailure: true, securityCode: 'secure_files_unsupported' };
      }
      if (securityFailure) warnings.push(`读取 ${DIR_NAME}/${FILE_NAME} 失败（${err.code || err.message}），已按默认值处理`);
    }
    if (!exists) return { public: { hasProject: true, cwd, path: file, exists: false, config: defaultConfig(), warnings }, auth, securityFailure };
    if (!text || !text.trim()) { warnings.push(`${DIR_NAME}/${FILE_NAME} 是空文件，已按默认值处理`); return { public: { hasProject: true, cwd, path: file, exists: true, config: defaultConfig(), warnings }, auth, securityFailure }; }
    let raw;
    try { raw = JSON.parse(text); }
    catch (err) { warnings.push(`${DIR_NAME}/${FILE_NAME} 不是合法 JSON（${err.message.slice(0, 80)}），已按默认值处理；文件没有被改动，保存后才会覆盖它`); return { public: { hasProject: true, cwd, path: file, exists: true, config: defaultConfig(), warnings }, auth, securityFailure }; }
    const normalized = normalizeConfig(raw); warnings.push(...normalized.warnings);
    return { public: { hasProject: true, cwd, path: file, exists: true, config: normalized.config, warnings,
      ...(normalized.unsupportedVersion ? { unsupportedVersion: normalized.unsupportedVersion } : {}) }, auth, securityFailure };
  }
  async function readAsync(options = {}) { return (await readDetailedAsync(options)).public; }

  function write(config, authorization = null) {
    const cwd = runtime.getCurrentCwd(); if (!cwd) throw new Error('\u8fd8\u6ca1\u6709\u9009\u62e9\u9879\u76ee\uff0c\u65e0\u6cd5\u4fdd\u5b58\u9879\u76ee\u914d\u7f6e');
    const { config: clean } = normalizeConfig(config); clean.version = CONFIG_VERSION; const file = configPath(cwd);
    const rw = authorization?.rootWitness || captureRootWitness(cwd);
    writeFileAtomic(cwd, file, JSON.stringify(clean, null, 2) + '\n', { rootWitness: rw, expected: authorization ? authorization.witness : undefined });
    return { path: file, config: clean };
  }
  async function writeAsync(config, authorization = null, { signal = null, cwd = runtime.getCurrentCwd(), beforeDispatch = null } = {}) {
    if (!cwd) throw new Error('还没有选择项目，无法保存项目配置');
    const { config: clean } = normalizeConfig(config); clean.version = CONFIG_VERSION; const file = configPath(cwd);
    const rw = authorization?.rootWitness || await captureRootWitnessAsync(cwd, { signal });
    await writeFileAtomicAsync(cwd, file, JSON.stringify(clean, null, 2) + '\n', { rootWitness: rw, expected: authorization ? authorization.witness : undefined, signal, beforeDispatch });
    return { path: file, config: clean };
  }

  /**
   * 把 config.instructions 同步成 pi 能读的文件。
   *
   * 三个分支都要处理，缺一个就会留下错误行为：
   *   - 有指令 → 写（内容没变就不写，免得每次激活都动 mtime 打扰文件监视器）
   *   - 指令被清空 → **删掉**产物。不删的话 pi 会继续注入用户已经删掉的指令。
   *   - 没有项目 → 什么都不做
   *
   * @returns {{ ok: boolean, path: string|null, changed: boolean, error?: string }}
   */
  function syncInstructionsFile() {
    const cwd = runtime.getCurrentCwd(); if (!cwd) return { ok: true, path: null, changed: false };
    const detail = readDetailed();
    if (detail.securityFailure || !detail.public.config) return { ok: false, path: null, changed: false, error: '\u9879\u76ee\u914d\u7f6e\u5b89\u5168\u6821\u9a8c\u5931\u8d25\uff0c\u672c\u6b21\u672a\u540c\u6b65\u6307\u4ee4' };
    const text = detail.public.config.instructions || '';
    let target;
    try { target = instructionTarget(cwd); } catch (err) { return { ok: false, path: null, changed: false, error: `\u6307\u4ee4\u6587\u4ef6\u8def\u5f84\u4e0d\u5b89\u5168\uff08${err.code || err.message}\uff09` }; }
    const { root, file } = target;
    if (!text.trim()) {
      try {
        const rw = captureRootWitness(root);
        const changed = removeFileBounded(root, file, { rootWitness: rw });
        return { ok: true, path: null, changed };
      }
      catch (err) { return { ok: false, path: null, changed: false, error: `\u6e05\u7406 ${INSTRUCTIONS_FILE_NAME} \u5931\u8d25\uff08${err.code || err.message}\uff09` }; }
    }
    try {
      const rw = captureRootWitness(root);
      let witness = null;
      try {
        const current = readTextBounded(root, file, LIMITS.instructions + 256 * 1024, { rootWitness: rw });
        witness = current.witness;
        if (current.text === text) return { ok: true, path: file, changed: false };
      } catch (err) { if (err?.code !== 'secure_files_not_found') throw err; }
      writeFileAtomic(root, file, text, { rootWitness: rw, expected: witness });
      return { ok: true, path: file, changed: true };
    } catch (err) {
      return { ok: false, path: null, changed: false, error: `\u5199\u5165 ${INSTRUCTIONS_FILE_NAME} \u5931\u8d25\uff08${err.code || err.message}\uff09\uff0c\u9879\u76ee\u6307\u4ee4\u672c\u6b21\u672a\u751f\u6548` };
    }
  }

  async function syncInstructionsFromDetailAsync(cwd, detail, { signal = null, beforeDispatch = null, repairOnly = false } = {}) {
    if (detail.securityFailure || !detail.public.config) return { ok: false, path: null, changed: false, error: '项目配置安全校验失败，本次未同步指令' };
    const text = detail.public.config.instructions || '';
    let target;
    try { target = instructionTarget(cwd); }
    catch (err) { return { ok: false, path: null, changed: false, error: `指令文件路径不安全（${err.code || err.message}）` }; }
    const { root, file } = target;
    if (!text.trim()) {
      try {
        const rw = root === path.resolve(cwd) ? detail.auth?.rootWitness : await captureRootWitnessAsync(root, { signal });
        const changed = await removeFileBoundedAsync(root, file, { rootWitness: rw, signal, beforeDispatch });
        return { ok: true, path: null, changed };
      } catch (err) {
        return { ok: false, path: null, changed: false, error: `清理 ${INSTRUCTIONS_FILE_NAME} 失败（${err.code || err.message}）` };
      }
    }
    try {
      const rw = root === path.resolve(cwd) ? detail.auth?.rootWitness : await captureRootWitnessAsync(root, { signal });
      let witness = null;
      try {
        const current = await readTextBoundedAsync(root, file, LIMITS.instructions + 256 * 1024, { rootWitness: rw, signal });
        // A missing-file repair is create-only, even if another writer has
        // just published identical text. A normal launch may still sync it.
        if (repairOnly) throw Object.assign(Error('secure_files_stale'), { code: 'secure_files_stale' });
        witness = current.witness;
        if (current.text === text) return { ok: true, path: file, changed: false };
      } catch (err) {
        if (err?.code !== 'secure_files_not_found') throw err;
        witness = await secureFiles.capture(root, secureRelative(root, file), { rootWitness: rw, allowMissingParents: true, signal });
        if (witness.target?.type !== 'missing') throw Object.assign(Error('secure_files_stale'), { code: 'secure_files_stale' });
      }
      if (!witness || witness.target?.type !== 'missing' && witness.target?.type !== 'file') throw Object.assign(Error('secure_files_native_refused'), { code: 'secure_files_native_refused' });
      if (repairOnly) {
        const sourceWitness = detail.auth;
        if (root !== path.resolve(cwd) || !sourceWitness?.witness) throw Object.assign(Error('secure_files_stale'), { code: 'secure_files_stale' });
        // A repair publishes only the derived launch file. Check the exact
        // config bytes in the same native transaction so a concurrent edit
        // cannot make this repair publish an obsolete prompt.
        await secureFiles.mutate([{
          op: 'write', root, path: secureRelative(root, file), expected: witness, bytes: Buffer.from(text, 'utf8'),
          rootWitness: rw,
        }], {
          authorizations: [{ root, witness: rw }],
          checks: [{ root, path: secureRelative(cwd, configPath(cwd)), witness: sourceWitness.witness,
            rootWitness: sourceWitness.rootWitness }],
          signal, beforeDispatch,
        });
      } else {
        await writeFileAtomicAsync(root, file, text, { rootWitness: rw, expected: witness, signal, beforeDispatch });
      }
      return { ok: true, path: file, changed: true };
    } catch (err) {
      return { ok: false, path: null, changed: false, code: err.code || 'save_failed',
        ...(err.code === 'secure_files_commit_unknown' ? { commitState: 'unknown' } : {}),
        error: `写入 ${INSTRUCTIONS_FILE_NAME} 失败（${err.code || err.message}），项目指令本次未生效` };
    }
  }

  async function syncInstructionsFileAsync({ cwd = runtime.getCurrentCwd(), detail = null, signal = null, beforeDispatch = null } = {}) {
    if (!cwd) return { ok: true, path: null, changed: false };
    const authorizedDetail = detail || await readDetailedAsync({ signal, cwd });
    return syncInstructionsFromDetailAsync(cwd, authorizedDetail, { signal, beforeDispatch });
  }

  /**
   * pi 的启动参数里由项目配置贡献的那部分。**纯读**，可以被反复调用
   * （/api/status 每次都会走到），所以不许在这里写文件 —— 写文件在 syncInstructionsFile。
   *
   * ---------- 为什么没有 --provider / --model ----------
   *
   * pi 在非交互模式（含 --mode rpc）下，任何 type:"error" 的启动诊断都会
   * `process.exit(1)`（源码 dist/main.js 的 hasRuntimeErrors 分支）。而
   * 「provider 不存在」正是 error 级诊断，「--model provider/id 整体不存在」也是。
   * 真按项目配置传启动参数，一旦模型引用过期，pi 就会退出 → 本项目的桥接每
   * 1.2 秒重启一次 → 项目彻底打不开。这正是规格第 9 节要避免的。
   *
   * 这条前提有可复现的运行时证据：`npm run test:inject` 里会拉起真的 pi，
   * 断言 `--provider no-such-provider-xyz --model no-such-model-xyz` 确实
   * 以 exit code 1 结束、stderr 里是 `Unknown provider`。
   * （注意这条诊断是在模型解析阶段才产生的，本机实测约 22 秒才退 —— 判定窗口
   * 开小了会得到「pi 没有退出」这种假绿，那个测试里的超时值是特意放宽的。）
   *
   * 所以模型改走 RPC 的 set_model：它失败只回 { success:false, error:"Model not found" }，
   * 不退出、不改动当前模型，是天然的可失败路径。落点在前端（见 public/project-config.js），
   * 因为「当前模型」这件事只有 pi 的 get_state 说了算，后端不复刻这份状态。
   *
   * 思考档位可以走启动参数：实测 `--thinking bogus` 只打一条 warning，不退出；
   * 不支持该档位的模型由 pi 自己夹到邻近档位，界面显示回读值。这样切项目时
   * 模型与档位在 pi 启动前就定了，不会有「先起来再改」的二次状态。
   */
  function launchArgs() {
    const out = { args: [], warnings: [] };
    const cwd = runtime.getCurrentCwd();
    if (!cwd) return out;

    const { config, warnings } = read();
    out.warnings.push(...warnings);
    if (!config) return out;

    const pins = envPins();

    // 优先级：环境变量 > 项目配置 > 会话里保存的 > pi 默认。
    // 环境变量已经钉住的开关，这里一个字都不加 —— 不改变既有环境变量语义。
    if (config.thinking && !pins.thinking) out.args.push('--thinking', config.thinking);

    if (config.instructions && config.instructions.trim()) {
      try {
        const { root, file } = instructionTarget(cwd);
        const rw = captureRootWitness(root);
        const witness = secureFiles.captureSync(root, secureRelative(root, file), { rootWitness: rw });
        if (witness?.target?.type === 'file') out.args.push('--append-system-prompt', file);
        else out.warnings.push('项目指令文件缺失，本次未注入（请在项目设置中重建指令）');
      } catch (error) {
        out.warnings.push(error?.code === 'secure_files_not_found' ? '项目指令文件缺失，本次未注入（请在项目设置中重建指令）' : `项目指令文件安全校验失败（${error.code || error.message}），本次未注入`);
      }
    }

    return out;
  }

  /* 启动参数 + 指令内容的合成指纹。
   * 用来判断「保存这次配置之后 pi 需不需要重启」。
   * 必须带上 instructions 的内容：路径没变但内容变了，pi 也不会知道
   * （它在启动时读一次），只比参数会把「改了指令但不重启」判成不需要重启。 */
  function launchSignature() {
    const { args } = launchArgs();
    const { config } = read();
    return JSON.stringify([args, (config && config.instructions) || '']);
  }

  /**
   * spawn pi 之前该做的那一次：把指令文件同步出来，再取参数。
   * 和 launchArgs 的区别只有一个 —— **这个允许写磁盘**，所以只在一处调用（spawn 前）。
   * 顺序不能反：launchArgs 里会检查指令文件在不在，先取参数就会漏掉刚写的文件。
   *
   * @returns {{ args: string[], warnings: string[] }}
   */
  function prepareLaunch() {
    const sync = syncInstructionsFile();
    const out = launchArgs();
    if (!sync.ok && sync.error) out.warnings.push(sync.error);
    return out;
  }

  // Each launch/request owns its detail and witnesses. Nothing here caches
  // write authority or reuses a file witness in another operation.
  async function launchArgsAsync({ detail = null, cwd = runtime.getCurrentCwd(), signal = null, prepared = null } = {}) {
    const out = { args: [], warnings: [] };
    if (!cwd) return out;
    const authorized = detail || await readDetailedAsync({ cwd, signal });
    const { config, warnings } = authorized.public;
    out.warnings.push(...warnings);
    if (!config || authorized.securityFailure) return out;
    if (config.thinking && !envPins().thinking) out.args.push('--thinking', config.thinking);
    if (config.instructions?.trim()) {
      try {
        const { root, file } = instructionTarget(cwd);
        if (prepared) {
          if (!prepared.ok || prepared.path !== file) throw Object.assign(Error('secure_files_native_refused'), { code: 'secure_files_native_refused' });
        } else {
          const rw = root === path.resolve(cwd) ? authorized.auth?.rootWitness : await captureRootWitnessAsync(root, { signal });
          const witness = await secureFiles.capture(root, secureRelative(root, file), { rootWitness: rw, signal });
          if (witness.target?.type !== 'file') throw Object.assign(Error('secure_files_not_found'), { code: 'secure_files_not_found' });
        }
        out.args.push('--append-system-prompt', file);
      } catch (error) {
        if (error?.code === 'secure_files_not_found') out.instructionsMissing = true;
        out.warnings.push(out.instructionsMissing ? '项目指令文件缺失，本次未注入（请在项目设置中重建指令）' : `项目指令文件安全校验失败（${error.code || error.message}），本次未注入`);
      }
    }
    return out;
  }
  function signature(detail, launch) {
    return JSON.stringify([launch.args, detail.public.config?.instructions || '']);
  }
  async function launchSignatureAsync(options = {}) {
    const detail = options.detail || await readDetailedAsync(options);
    return signature(detail, await launchArgsAsync({ ...options, detail }));
  }
  async function prepareLaunchAsync(options = {}) {
    const cwd = options.cwd ?? runtime.getCurrentCwd();
    if (!cwd) return { args: [], warnings: [] };
    const detail = options.detail || await readDetailedAsync({ ...options, cwd });
    const sync = await syncInstructionsFileAsync({ ...options, cwd, detail });
    const out = await launchArgsAsync({ ...options, cwd, detail, prepared: sync });
    if (!sync.ok && sync.error) out.warnings.push(sync.error);
    return out;
  }

  /** 只覆盖 payload 里**明确出现**的字段，其余保留磁盘上的值。
   * 整体替换的话，一个只发 { thinking } 的客户端会把模型和指令一起清空。 */
  function mergePayload(base, payload) {
    const out = { ...base };
    for (const key of CONFIG_FIELDS) {
      if (key === 'version') continue;
      if (Object.prototype.hasOwnProperty.call(payload, key)) out[key] = payload[key];
    }
    return out;
  }

  function prepareSave(detail, revision, payload) {
    if (!revision) return { response: { status: 500, body: { ok: false, code: 'save_failed',
      error: '保存失败：无法核对项目配置，本次未保存。' } } };
    if (payload.expectedRevision !== revision) return { response: changedConfig() };
    const current = detail.public;
    const normalized = normalizeConfig(mergePayload(current.config, payload));
    const explicit = payload.saveIntent === 'reset' || (payload.saveIntent === 'repair' && current.warnings.length);
    if (!explicit && JSON.stringify(normalized.config) === JSON.stringify(current.config)) {
      return { response: { status: 200, body: { ok: true, unchanged: true, path: current.path,
        ...normalized, restartRequired: false, restarted: false, applyOnNextStart: false } } };
    }
    return normalized;
  }

  /**
   * HTTP 处理。GET 只读；PUT 合并 + 归一化 + 原子写，必要时重启 pi。
   *
   * 注意：**不接受任何来自客户端的路径参数**。读写目标永远是
   * runtime.getCurrentCwd()，所以 /api/project-config?projectPath=... 或
   * body 里带 absolutePath 都不会改变作用对象（规格第 8 节）。
   */
  async function handle(req, res) {
    const cwd = runtime.getCurrentCwd(), generation = runtime.getWorkspaceGeneration?.();
    const scope = JSON.stringify(getClassicScope?.());
    const target = ['classic', generation, scope];
    const stillCurrent = () => {
      if (runtime.getCurrentCwd() !== cwd || runtime.getWorkspaceGeneration?.() !== generation) scopeFailure('stale_workspace');
      if (JSON.stringify(getClassicScope?.()) !== scope) scopeFailure('stale_runtime');
    };
    if (req.method === 'GET') {
      const detail = await readDetailedAsync({ cwd });
      const { instructionsMissing } = await launchArgsAsync({ cwd, detail });
      try { stillCurrent(); }
      catch (error) { return json(res, 409, { ok: false, code: error.code, error: '项目会话已变化，请重新打开项目设置。' }); }
      return json(res, 200, {
        ok: true,
        ...detail.public,
        instructionsMissing,
        revision: formRevision(detail, target),
        env: envPins(),
        thinkingLevels: [...THINKING_LEVELS],
        limits: { instructions: LIMITS.instructions },
        defaults: defaultConfig(),
      });
    }

    if (req.method === 'PUT') {
      if (!runtime.getCurrentCwd()) {
        // 没有项目不是错误，但也没有东西可写 —— 明说，不要假装成功
        return json(res, 200, { ok: false, hasProject: false, error: '还没有选择项目，无法保存项目配置' });
      }
      let saved;
      return readBody(req)
        .then(async (raw) => {
          stillCurrent();
          let payload;
          try {
            payload = parseJsonObject(raw);
          } catch {
            return json(res, 400, { ok: false, error: '请求体不是合法 JSON' });
          }
          if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return json(res, 400, { ok: false, error: '请求体必须是 JSON 对象' });
          }
          if (payload.__expectedCwd != null && payload.__expectedCwd !== runtime.getCurrentCwd()) {
            return json(res, 409, { ok: false, error: '项目已切换，当前设置未保存。请重新打开项目设置。' });
          }

          const currentDetail = await readDetailedAsync({ cwd });
          stillCurrent();
          const { response, config, warnings = [] } = prepareSave(currentDetail, formRevision(currentDetail, target), payload);
          // Repair a missing Classic launch file without republishing config.json.
          const repairOnly = response?.body.unchanged && payload.saveIntent === 'repair';
          if (response && !repairOnly) return json(res, response.status, response.body);
          const launch = await launchArgsAsync({ cwd, detail: currentDetail });
          const before = signature(currentDetail, launch);
          stillCurrent();
          const current = currentDetail.public;
          if (repairOnly) {
            if (!launch.instructionsMissing) return json(res, 409, changedConfig().body);
          } else {
            try {
              saved = await writeAsync(config, currentDetail.auth, { cwd, beforeDispatch: stillCurrent });
            } catch (err) {
              const failure = saveError(err);
              return json(res, failure.status, failure.body);
            }
          }

          stillCurrent();
          const savedConfig = repairOnly ? current.config : saved.config;
          const savedDetail = { ...currentDetail, public: { ...current, config: savedConfig } };
          const sync = await syncInstructionsFromDetailAsync(cwd, savedDetail, { beforeDispatch: stillCurrent, repairOnly });
          if (repairOnly && sync.ok) saved = { path: current.path, config: current.config };
          if (repairOnly && !sync.ok) {
            if (['secure_files_stale', 'secure_files_exists'].includes(sync.code)) return json(res, 409, changedConfig().body);
            if (sync.commitState === 'unknown') return json(res, 409, { ok: false, code: sync.code, commitState: 'unknown', error: '项目指令写入回执尚未确认。请重新读取设置核对，旧页面不会重试。' });
            return json(res, 500, { ok: false, code: sync.code || 'save_failed', error: sync.error || '项目指令文件重建失败，本次没有保存。' });
          }
          stillCurrent();
          const after = await launchSignatureAsync({ cwd, detail: savedDetail, prepared: sync });
          stillCurrent();
          const restartRequired = before !== after;

          if (!sync.ok && sync.error) warnings.push(sync.error);

          let restarted = false;
          if (sync.ok && restartRequired && restartPi) {
            try {
              await restartPi();
              restarted = true;
            } catch (err) {
              /* 编辑事务等守卫会拒绝重启；配置已经保存，但绝不能回报“已重启”。 */
              warnings.push('本次未能重启 pi，请在当前操作结束后手动重启。');
            }
          }

          return json(res, 200, {
            ok: true,
            path: saved.path,
            config: saved.config,
            warnings,
            applicationPending: !sync.ok || (restartRequired && !restarted),
            restartRequired,
            restarted,
          });
        })
        .catch(err => {
          if (saved) return json(res, 200, { ok: true, ...saved, applicationPending: true, restarted: false,
            warnings: ['项目设置已保存，本次运行的应用状态尚未确认。'] });
          if (sendRequestError(res, err)) return;
          const stale = ['stale_workspace', 'stale_runtime'].includes(err.code);
          json(res, stale ? 409 : 500, { ok: false, code: stale ? err.code : 'save_failed', error: '保存未完成，请刷新后重试。' });
        });
    }

    return json(res, 405, { ok: false, error: 'Method not allowed' });
  }

  /** Separate exact route: missing/invalid Runtime identity never falls back to
   * Classic, even if a legacy owner or __expectedCwd was sent alongside it.
   * Dispatch rechecks the owner after asynchronous preparation and queuing. The
   * normal Runtime launch owns its private prompt carrier; saving preferences
   * neither touches that carrier nor restarts an unrelated Classic process. */
  async function handleScoped(req, res) {
    if (!['GET', 'PUT'].includes(req.method)) return json(res, 405, { ok: false, error: 'Method not allowed' });
    let payload = null;
    if (req.method === 'PUT') {
      let raw;
      try { raw = await readBody(req); }
      catch (error) { if (sendRequestError(res, error)) return; throw error; }
      try { payload = JSON.parse(raw || '{}'); }
      catch { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return json(res, 400, { ok: false, error: '请求体必须是 JSON 对象' });
      }
    }
    try {
      if (!withScopedProject) scopeFailure('stale_workspace');
      const result = await withScopedProject(req, async ({ cwd, scope, isCurrent = () => {} }) => {
        const store = createProjectConfig({ runtime: { getCurrentCwd: () => cwd }, env });
        const detail = await store.readAuthorizedAsync();
        isCurrent();
        const data = detail.public;
        const revision = formRevision(detail, ['runtime', scope.conversationId, scope.workspaceId, scope.workspaceEpoch,
          scope.owner && Object.keys(scope.owner).sort().map(key => [key, scope.owner[key]])]);
        if (req.method === 'GET') return { status: 200, body: {
          ok: true, ...data, scope, revision, env: envPins(), thinkingLevels: [...THINKING_LEVELS],
          limits: { instructions: LIMITS.instructions }, defaults: defaultConfig(),
        } };
        const { response, config, warnings } = prepareSave(detail, revision, payload);
        if (response) return { status: response.status, body: { ...response.body, scope } };
        const base = data.config;
        let saved;
        try { saved = await store.writeAsync(config, detail.auth, { beforeDispatch: isCurrent }); }
        catch (error) { return saveError(error); }
        const pins = envPins();
        const applyOnNextStart = base.instructions !== saved.config.instructions || !pins.thinking && base.thinking !== saved.config.thinking;
        return { status: 200, body: { ok: true, path: saved.path, config: saved.config, scope, env: pins,
          warnings, restartRequired: false, restarted: false, applyOnNextStart } };
      });
      return json(res, result.status, result.body);
    } catch (error) {
      const code = error?.code === 'stale_runtime' ? 'stale_runtime' : 'stale_workspace';
      return json(res, 409, { ok: false, code, error: '项目设置已失效或项目不可访问，请重新打开项目设置。' });
    }
  }

  async function handleModelOptions(req, res) {
    if (req.method !== 'GET') return json(res, 405, { ok: false, code: 'invalid_request' });
    try {
      if (!withScopedProject || !readModelOptions) scopeFailure('stale_workspace');
      const captured = await withScopedProject(req, ({ cwd, scope }) => ({ cwd, scope }));
      const store = createProjectConfig({ runtime: { getCurrentCwd: () => captured.cwd }, env });
      const detail = await store.readAuthorizedAsync();
      if (detail.securityCode === 'secure_files_unsupported') {
        await withScopedProject(req, ({ cwd }) => { if (cwd !== captured.cwd) scopeFailure('stale_workspace'); });
        return json(res, 409, { ok: false, code: 'secure_files_unsupported' });
      }
      if (detail.securityFailure) scopeFailure('stale_workspace');
      const result = await readModelOptions({ config: detail.public.config || defaultConfig(), cwd: captured.cwd });
      await withScopedProject(req, ({ cwd }) => { if (cwd !== captured.cwd) scopeFailure('stale_workspace'); });
      if (!result?.ok) return json(res, 409, { ok: false, code: 'model_options_unavailable' });
      return json(res, 200, { ...result, scope: captured.scope });
    } catch (error) {
      const code = error?.code === 'stale_runtime' ? 'stale_runtime' : 'stale_workspace';
      return json(res, 409, { ok: false, code });
    }
  }

  return {
    handle,
    handleScoped,
    handleModelOptions,
    read,
    readAsync,
    readAuthorized: readDetailed,
    readAuthorizedAsync: readDetailedAsync,
    write,
    writeAsync,
    launchArgs,
    launchArgsAsync,
    prepareLaunch,
    prepareLaunchAsync,
    launchSignature,
    launchSignatureAsync,
    envPins,
    syncInstructionsFile,
    syncInstructionsFileAsync,
    // 供装配层与测试使用
    configPath: () => {
      const cwd = runtime.getCurrentCwd();
      return cwd ? configPath(cwd) : null;
    },
  };
}
