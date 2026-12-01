/* A narrow adapter for GUI mutations outside the cooperating tool scheduler.
 * There is still only one revert/writer authority. The scheduler and evidence
 * hooks keep using it directly; Git/revert/candidate actions use this gate. */
export function createSubagentMutationAdmission({ admission, isCoordinating } = {}) {
  const check = () => {
    if (isCoordinating() !== false) throw Object.assign(Error('Native task workspace is in use.'), {code:'tool_coordination_active'});
  };
  return Object.freeze({
    ...admission,
    enterWriter(root) { check(); return admission.enterWriter(root); },
    acquire(root) { check(); return admission.acquire(root); },
  });
}
