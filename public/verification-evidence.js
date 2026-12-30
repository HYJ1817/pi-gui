// Same conditions as planner-review.js verificationWarning for a passed command.
// The list computes the version from the stored attempt, delivery gets the
// version from Planner detail. Neither can infer it from the command itself.
export function confirmedVerification(attempt, resultVersion) {
  const v = attempt.verificationResult;
  return !attempt.verificationUnconfirmed && v?.status === 'passed' && !v.needsConfirmation && v.source === 'local-shell'
    && typeof resultVersion === 'string' && !!resultVersion && v.resultVersion === resultVersion
    && typeof attempt.resultTree === 'string' && !!attempt.resultTree
    && v.beforeTree === attempt.resultTree && v.afterTree === v.beforeTree;
}
