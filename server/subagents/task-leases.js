// Backend-only facade over the existing scheduler's ONE resource queue. A task
// binding is an opaque object issued by that scheduler, never taskId/channelId
// supplied over HTTP. This module owns neither runtimes nor another lock pool.
//
// Integration sequence:
// 1. Register commonDir (or proven non-Git null) for every ordinary/parent/child
//    channel. Drain active IO and independently reconcile managed/background IO.
// 2. Open this scope with a synchronous backend participantsReady witness.
// 3. Acquire shared-write BEFORE child startup; await lease.ready, then pass only
//    lease.binding to the owning tool bridge's prepare({taskLease, commonDir}).
// 4. Stop/invalidate cancel waiting tools, NOT the task's active resources.
//    Confirm child process/background cleanup through the existing owner, call
//    toolBridge.confirmCleanup(), then lease.release(true). A turn settled or a
//    tool end is not task cleanup. Unknown cleanup deliberately retains the lease.
// 5. Close the scope after all task/tool-period common-dir leases have drained.
//
// workspace.js composes this seam. A complete synchronous witness for writers
// outside the scheduler is still required from the real composition root.
export function createTaskLeaseScope(scheduler, commonDir, {participantsReady, onClose} = {}) {
  const scope = scheduler.coordinateCommonDir(commonDir,{participantsReady,onClose});
  return Object.freeze({
    acquire: (workspaceRoot, options) => scheduler.requestTaskLease(scope,workspaceRoot,options),
    close: () => scope.close(),
    keepOpen: () => scope.keepOpen(),
    closeWhenIdle: () => scope.closeWhenIdle(),
  });
}
