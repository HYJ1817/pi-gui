// Validate both transports before reserving a run. Classic's bridge
// generation is host metadata, removed by rpc-bridge.send.
export const COMPACTION_INSTRUCTION_LIMIT = 4096;

export function compactCommand(input, { classic = false } = {}) {
  if (input?.type !== 'compact' || Object.keys(input).some(key =>
    !['type', 'id', 'branchEpoch', 'customInstructions'].includes(key) && !(classic && key === '__bridgeRun'))) return null;
  // GUI admission proof, never part of Pi's compact RPC.
  if (!Number.isSafeInteger(input.branchEpoch) || input.branchEpoch < 0) return null;
  const { id, customInstructions, __bridgeRun } = input;
  if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9_.:/#-]{1,160}$/.test(id))) return null;
  if (__bridgeRun !== undefined && !Number.isSafeInteger(__bridgeRun)) return null;
  if (customInstructions !== undefined && (typeof customInstructions !== 'string'
    || customInstructions.length > COMPACTION_INSTRUCTION_LIMIT)) return null;
  return { type: 'compact', ...(id ? { id } : {}),
    ...(customInstructions?.trim() ? { customInstructions } : {}),
    ...(__bridgeRun !== undefined ? { __bridgeRun } : {}) };
}
