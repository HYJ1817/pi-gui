/* Local planning preferences only. No project config, commands, prompts or grants. */
import { hashKey } from './draft.js';
import { uiText as t } from './ui-language.js';

const presets = {
  quick: {
    title: ['快速修复', 'Quick fix'],
    goal: ['复现问题，定位最小改动范围，列出修复前后的预期差异。',
      'Reproduce the issue, isolate the smallest change and state the expected difference.'],
    roles: 'solo', permission: 'scoped', isolation: 'current', parallel: '1',
    verify: 'focused', budget: 'small', stop: 'failure',
  },
  standard: {
    title: ['标准开发', 'Standard'],
    goal: ['拆分需求与验收条件，按可回滚的步骤安排实现和复审。',
      'List requirements and acceptance checks. Plan reversible changes and review.'],
    roles: 'pair', permission: 'scoped', isolation: 'separate', parallel: '2',
    verify: 'regression', budget: 'medium', stop: 'blocked',
  },
  risk: {
    title: ['高风险修改', 'High risk'],
    goal: ['先列出影响面、失败场景和回滚步骤，等待人工确认后再考虑修改。',
      'Map impact, failure cases and rollback steps. Wait for human confirmation before considering changes.'],
    roles: 'audit', permission: 'confirm', isolation: 'separate', parallel: '1',
    verify: 'faults', budget: 'large', stop: 'risk',
  },
  explore: {
    title: ['多方案探索', 'Explore'],
    goal: ['按同一组验收条件比较至少两种方案，记录代价、风险和推荐理由。',
      'Compare at least two approaches against the same criteria. Record costs, risks and a recommendation.'],
    roles: 'research', permission: 'read', isolation: 'each', parallel: '3',
    verify: 'compare', budget: 'medium', stop: 'choice',
  },
};

export function workflowPresets() {
  return Object.entries(presets).map(([value, { title }]) => ({ value, label: t(...title) }));
}

export function workflowDefaults(id) {
  const { title, goal, ...settings } = presets[id];
  return { model: null, thinking: '', ...settings };
}

// All persisted choices are closed codes. Only model identity and thinking level
// come from the captured project's catalog. Display names never go into storage.
const fields = {
  roles: {
    label: ['角色分工', 'Roles'],
    options: {
      solo: ['单人处理与自检', 'One agent, self-review'],
      pair: ['开发、独立审查', 'Developer and reviewer'],
      audit: ['开发、功能审查、安全审查', 'Developer, QA, security'],
      research: ['方案研究、对比评估', 'Researchers and evaluator'],
    },
  },
  permission: {
    label: ['权限意图', 'Requested access'],
    options: {
      read: ['只读分析', 'Read-only analysis'],
      confirm: ['每次修改前确认', 'Confirm each edit'],
      scoped: ['仅修改已确认范围', 'Approved scope only'],
    },
  },
  isolation: {
    label: ['工作树隔离', 'Worktree isolation'],
    options: {
      current: ['当前工作树', 'Current worktree'],
      separate: ['独立工作树', 'Separate worktree'],
      each: ['每个 Agent 独立工作树', 'One worktree per agent'],
    },
  },
  parallel: {
    label: ['并发上限', 'Max parallel agents'],
    options: Object.fromEntries([1, 2, 3, 4].map(n => [n, [n + ' 个 Agent', String(n)]])),
  },
  verify: {
    label: ['验证方式', 'Verification'],
    options: {
      focused: ['复现用例与定向测试', 'Reproduction and focused tests'],
      regression: ['定向测试与相关回归', 'Focused and regression tests'],
      faults: ['回归、故障注入与回滚验证', 'Regression, faults and rollback'],
      compare: ['对照验收条件评估各方案', 'Compare acceptance criteria'],
    },
  },
  budget: {
    label: ['总预算', 'Total budget'],
    options: {
      small: ['15 分钟 / 10k tokens', '15 min / 10k tokens'],
      medium: ['45 分钟 / 40k tokens', '45 min / 40k tokens'],
      large: ['90 分钟 / 100k tokens', '90 min / 100k tokens'],
    },
  },
  stop: {
    label: ['停止条件', 'Stop condition'],
    options: {
      failure: ['首次验证失败', 'First failed check'],
      blocked: ['连续两次未解决同一问题', 'Two failed attempts'],
      risk: ['发现新风险或回滚不可用', 'New risk or no rollback'],
      choice: ['完成对比，等待人工选择', 'Ready for human selection'],
    },
  },
};

export function workflowFields() {
  return Object.entries(fields).map(([field, { label, options }]) => ({
    field, label: t(...label),
    options: Object.entries(options).map(([value, title]) => ({ value, label: t(...title) })),
  }));
}

export function workflowPlan(id, draft, model, thinking) {
  const choice = field => t(...fields[field].options[draft[field]]);
  const readOnly = draft.permission === 'read';
  return [
    t('执行计划（待审阅）', 'Execution plan (for review)') + ' · ' + t(...presets[id].title),
    t('仅供审阅，不构成授权。执行前须确认任务范围、模型能力和所需权限。',
      'For review only. No permission is granted. Confirm scope, model capabilities and permissions first.'),
    '',
    t('模型', 'Model') + ' · ' + model,
    t('思考强度', 'Thinking') + ' · ' + thinking,
    ...['roles', 'permission', 'isolation', 'parallel', 'budget'].map(key => t(...fields[key].label) + ' · ' + choice(key)),
    '',
    '1. ' + t(...presets[id].goal),
    '2. ' + (readOnly
      ? t('只读分析，不写文件、不创建工作树、不运行命令。', 'Inspect only. Do not edit files, create worktrees or run commands.')
      : t('确认分工和工作树后，按权限范围逐步修改。同一工作树内串行写入。',
        'Confirm assignments and worktrees, then edit within approved limits. Serialize writes in each worktree.')),
    '3. ' + (readOnly ? t('列出后续验证建议', 'Propose checks') : t('按授权验证', 'Verify within scope'))
      + ' · ' + choice('verify') + t('。分别记录证据和未验证项。', '. Record evidence and unverified items separately.'),
    '4. ' + t('停止并报告', 'Stop and report') + ' · ' + choice('stop'),
    t('任一预算用尽、权限不足或范围变化时，暂停并请用户确认。不得自行提交或发布。',
      'Pause for confirmation at either budget limit, missing permission or scope change. Do not commit or publish independently.'),
  ].join('\n');
}

export function validWorkflowModel(model) {
  return exactKeys(model, ['providerId', 'modelId']) && [model.providerId, model.modelId].every(value =>
    typeof value === 'string' && /^[\p{L}\p{N}_][\p{L}\p{N}._+@:/-]{0,299}$/u.test(value)
    && !value.includes('://') && !value.includes('..'));
}

export const validWorkflowLevel = value => typeof value === 'string' && /^[\w-]{1,32}$/.test(value);

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function validDraft(draft) {
  return exactKeys(draft, ['model', 'thinking', ...Object.keys(fields)])
    && (draft.model === null || validWorkflowModel(draft.model))
    && (draft.thinking === '' || validWorkflowLevel(draft.thinking))
    && Object.entries(fields).every(([key, field]) =>
      typeof draft[key] === 'string' && Object.hasOwn(field.options, draft[key]));
}

function validSnapshot(snapshot) {
  return exactKeys(snapshot, ['v', 'active', 'templates']) && snapshot.v === 1
    && typeof snapshot.active === 'string' && Object.hasOwn(presets, snapshot.active)
    && snapshot.templates && typeof snapshot.templates === 'object' && !Array.isArray(snapshot.templates)
    && Object.hasOwn(snapshot.templates, snapshot.active)
    && Object.entries(snapshot.templates).every(([key, draft]) => Object.hasOwn(presets, key) && validDraft(draft));
}

function storageKey(target) {
  const prefix = 'pi-gui.workflow-templates.v1:';
  if (target.kind === 'runtime') {
    const { workspaceId, workspaceEpoch } = target.scope;
    if (![workspaceId, workspaceEpoch].every(value => typeof value === 'string' && /^[\w.-]{1,256}$/.test(value))) return null;
    return prefix + 'runtime:' + workspaceId + ':' + workspaceEpoch;
  }
  // Classic's epoch changes on navigation. Prefer the stable workspace digest
  // from primaryOwner, falling back to the draft convention on older bridges.
  if (target.kind !== 'classic' || !target.cwd) return null;
  const id = target.owner?.workspaceId;
  if (typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)) return prefix + 'classic:' + id;
  const cwd = /^[a-z]:[\\/]/i.test(target.cwd) ? target.cwd.replace(/\\/g, '/').toLowerCase() : target.cwd;
  return prefix + 'classic:' + hashKey(cwd) + hashKey('workflow:' + cwd);
}

// One versioned record per project, at most four templates. Never repair a
// corrupt record on open or overwrite a newer snapshot observed at save time.
export function workflowStore(target) {
  const key = storageKey(target);
  let raw, saved = { v: 1, active: 'standard', templates: {} };
  const limit = 8192;
  try {
    if (!key) return { error: 'identity' };
    raw = localStorage.getItem(key);
    if (raw !== null) {
      if (raw.length > limit) return { error: 'invalid' };
      let parsed;
      try { parsed = JSON.parse(raw); } catch { return { error: 'invalid' }; }
      if (!validSnapshot(parsed)) return { error: 'invalid' };
      saved = parsed;
    }
  } catch { return { error: 'read' }; }

  return {
    get saved() { return saved; },
    save(id, draft) {
      const next = { v: 1, active: id, templates: { ...saved.templates, [id]: draft } };
      const data = JSON.stringify(next);
      if (!validSnapshot(next) || data.length > limit) return 'invalid';
      try {
        if (localStorage.getItem(key) !== raw) return 'conflict';
        localStorage.setItem(key, data);
        if (localStorage.getItem(key) !== data) return 'unconfirmed';
      } catch { return 'write'; }
      raw = data;
      saved = next;
      return null;
    },
  };
}
