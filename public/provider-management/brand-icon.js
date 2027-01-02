import { icon } from './dom.js';

const NS = 'http://www.w3.org/2000/svg';
const SPRITE = './provider-icons/catalog.svg';

// Agent provider IDs are a separate closed mapping from the configurable
// provider catalog. Keep the mapping explicit so display never infers a brand
// from a model name, endpoint or user-provided value.
const AGENT_BRANDS = new Map([
  ['gemini', 'gemini'],
]);

// Presentation-only: recognize known IDs, never infer branding from arbitrary names,
// hostnames or endpoint metadata. SVG references can only use these local fragments.
const BRANDS = new Map([
  ['openai', 'openai'], ['openai-api', 'openai'], ['openai-codex', 'codex'],
  ['anthropic', 'anthropic'], ['anthropic-api', 'anthropic'],
  ['github-copilot', 'githubcopilot'],
  ['kimi', 'kimi'], ['kimi-code', 'kimi'], ['kimi-coding', 'kimi'], ['kimi-for-coding', 'kimi'],
  ['meta', 'meta'], ['meta-ai', 'meta'],
  ['xai', 'xai'], ['xai-oauth', 'xai'],
  ['google', 'gemini'], ['google-gemini-cli', 'gemini'], ['google-antigravity', 'gemini'],
  ['google-ai-ultra', 'gemini'], ['google-ai-ultra-plan', 'gemini'],
  ['openrouter', 'openrouter'], ['openrouter-api', 'openrouter'],
  ['deepseek', 'deepseek'], ['ollama', 'ollama'],
  ['moonshotai', 'moonshot'], ['moonshotai-cn', 'moonshot'],
  ['siliconflow', 'siliconcloud'], ['zhipu', 'zhipu'], ['zai', 'zhipu'],
  ['dashscope', 'alibabacloud'],
]);

function catalogIcon(brand, { ownerDocument = document, size = 18 } = {}) {
  if (!brand) return null;
  const svg = ownerDocument.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.dataset.brand = brand;
  const use = ownerDocument.createElementNS(NS, 'use');
  use.setAttribute('href', SPRITE + '#' + brand);
  svg.append(use);
  return svg;
}

export function createAgentCatalogIcon(agent, options = {}) {
  return catalogIcon(AGENT_BRANDS.get(agent), options);
}

export function createProviderCatalogIcon(item) {
  const brand = BRANDS.get(item?.providerId) ?? BRANDS.get(item?.id);
  if (!brand) return icon(item?.id === 'custom' ? 'slidersHorizontal' : 'server', 16);
  return catalogIcon(brand) ?? icon('server', 16);
}
