import { check, digest, fields, presetContent, ref } from './contract.js';
import { uuid } from './workflow.js';

// Binding is a scoped UI preference, never a dispatch permit. It retains no
// account, credential, transcript, or active command. The immutable copy is
// safe to display even when a preset is subsequently removed or replaced.
export function validateBindings(state) {
  if (state.bindings === undefined) return;
  const seen = new Set();
  check(Array.isArray(state.bindings) && state.bindings.length <= 128, 'storage');
  for (const row of state.bindings) {
    fields(row, ['taskId', 'preset']);
    const { taskId, preset } = row;
    check(ref(taskId) && !seen.has(taskId), 'storage');
    seen.add(taskId);
    fields(preset, ['id', 'version', 'name', 'roles', 'workflow']);
    check(uuid(preset.id) && Number.isSafeInteger(preset.version) && preset.version > 0 &&
      presetContent(preset).workflow, 'storage');
  }
}

export function bindingView(state, scope, enabled, eligible) {
  const prior = state.bindings?.find(row => row.taskId === scope.taskId);
  if (!enabled && !prior) return {};
  const ready = preset => !!preset.workflow && preset.roles.every(eligible);
  const candidates = enabled ? state.presets.filter(ready) : [];
  const active = prior && candidates.some(p => p.id === prior.preset.id && p.version === prior.preset.version &&
    digest(presetContent(p)) === digest(presetContent(prior.preset)));
  return { teamSelection: {
    enabled, choices: candidates.map(({ id, version, name }) => ({ id, version, name })),
    bound: prior ? { preset: prior.preset, available: !!active } : null,
  } };
}

export const bindingActions = ['bindTeam', 'unbindTeam', 'removePreset'];

export function updateBinding({ store, scope, command, grant, eligible }) {
  fields(command, ['type', 'scopeKey', 'revision', 'presetId', 'presetVersion']);
  check(command.scopeKey === digest(scope), 'stale_parent');
  check(grant.canEdit === true && (command.type !== 'bindTeam' || grant.canBindTeams === true), 'denied');
  const matches = p => p.id === command.presetId && p.version === command.presetVersion;
  store.change(scope.projectId, state => {
    check(state.revision === command.revision, 'conflict');
    const prior = state.bindings?.find(row => row.taskId === scope.taskId);
    if (command.type === 'unbindTeam') {
      check(prior && matches(prior.preset), 'conflict');
      state.bindings.splice(state.bindings.indexOf(prior), 1);
      return;
    }
    const preset = state.presets.find(matches);
    check(preset, 'conflict');
    if (command.type === 'removePreset') {
      check(!state.runs.some(run => run.preset?.id === preset.id &&
        (!run.sealed || run.coordination?.batchOpen || run.followup?.pending)), 'conflict');
      state.presets.splice(state.presets.indexOf(preset), 1);
      return;
    }
    check(!prior, 'conflict');
    check(preset.workflow && preset.roles.every(eligible), 'unavailable');
    state.bindings ??= [];
    check(state.bindings.length < 128, 'capacity');
    state.bindings.push({ taskId: scope.taskId, preset: structuredClone(preset) });
  });
}
