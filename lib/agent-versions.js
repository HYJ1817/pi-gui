// Protocol and admission must agree on the exact adapter revision.
export const CODEX_APP_SERVER_VERSION = '0.180.0';
export const CLAUDE_EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
export const CODEX_EFFORTS = Object.freeze(['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);
export const EXTERNAL_CHAT_AGENTS = Object.freeze(['claude', 'gemini', 'opencode']);
export const REVIEW_AGENTS = Object.freeze(['pi', 'codex', ...EXTERNAL_CHAT_AGENTS]);

export const MAGPIE_MODELS = Object.freeze([
  'workbuddy/deepseek-v4.1-flash', 'raccoon/sn-deepseek-v4-1-flash-1214',
  'grok/grok-4.7',
]);
