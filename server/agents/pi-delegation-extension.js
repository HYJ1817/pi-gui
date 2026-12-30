// Load explicitly on an opted-in parent only. This extension has no backend
// token, transport, filesystem access, dispatch authority or result channel.
export const tool = 'gui_request_readonly_review';
export const marker = 'pi-gui-review-request-v1';
export const requestId = id => typeof id === 'string'
  && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);

export default function install(pi) {
  if (typeof pi?.on !== 'function' || typeof pi.getAllTools !== 'function' || typeof pi.registerTool !== 'function') return;
  // getAllTools is not available during extension import on Pi 1.12.
  pi.on('session_start', () => {
    if (pi.getAllTools().some(entry => entry.name === tool)) return;
    register(pi);
  });
}

function register(pi) {
  pi.registerTool({
    name: tool, label: '请求只读审查', exposure: 'model-only',
    description: 'Request an explicitly approved GUI review by its request ID. This records intent only. '
      + 'Do not invent IDs, include material, or report execution or completion.',
    parameters: { type: 'object', additionalProperties: false, required: ['requestId'],
      properties: { requestId: { type: 'string', minLength: 36, maxLength: 36 } } },
    async execute(toolCallId, input, signal, _update, ctx) {
      const sessionId = ctx?.sessionManager?.getSessionId?.();
      if (!sessionId || !toolCallId || signal?.aborted || !requestId(input?.requestId)
        || Object.keys(input).length !== 1) throw Error('invalid_review_request');
      return { content: [{ type: 'text', text: '已记录审查意向。服务端尚未核实授权或执行结果。' }],
        details: { marker, requestId: input.requestId, sessionId, toolCallId } };
    },
  });
}
