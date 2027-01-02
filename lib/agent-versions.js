// Protocol and admission must agree on the exact adapter revision.
export const CODEX_APP_SERVER_VERSION = '0.180.0';
// Closed account/read labels only. Never project an account object or a raw
// plan value. An unfamiliar plan still has a usable ChatGPT account.
export const CODEX_PLANS = Object.freeze({
  free: 'Free', go: 'Go', plus: 'Plus', pro: 'Pro', prolite: 'Pro', promax: 'Pro',
  team: 'Business', business: 'Business', self_serve_business_usage_based: 'Business',
  self_serve_business_prolite: 'Business Premium', enterprise: 'Enterprise', ent26: 'Enterprise',
  enterprise_cbp_automation: 'Enterprise', enterprise_cbp_usage_based: 'Enterprise',
  edu: 'Edu', edu_plus: 'Edu', edu_pro: 'Edu',
});
export const CODEX_ACCOUNT_TYPES = Object.freeze(['chatgpt', 'apiKey', 'amazonBedrock', 'gcp']);
export const CLAUDE_EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
export const CLAUDE_ALIASES = Object.freeze(['opus', 'sonnet', 'haiku']);
export const nativeCliModel = (id, agent) => typeof id === 'string' && id.length <= 256 &&
  !id.includes('..') && /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]*$/.test(agent === 'claude' ? id.replace(/\[1m\]$/, '') : id);
export const CLAUDE_ACCOUNT_TYPES = Object.freeze([
  'customEndpoint', 'claudeAi', 'apiKey', 'bedrock', 'vertex', 'foundry', 'gateway',
]);
// Explicit overrides still require support in this model's live model/list.
export const CODEX_EFFORTS = Object.freeze(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
export const EXTERNAL_CHAT_AGENTS = Object.freeze(['claude', 'gemini', 'opencode']);
export const REVIEW_AGENTS = Object.freeze(['pi', 'codex', ...EXTERNAL_CHAT_AGENTS]);

export const MAGPIE_MODELS = Object.freeze([
  'workbuddy/deepseek-v4.1-flash', 'raccoon/sn-deepseek-v4-1-flash-1214',
  'grok/grok-4.7',
]);
