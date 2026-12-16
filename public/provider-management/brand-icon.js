import { icon } from './dom.js';

const NS = 'http://www.w3.org/2000/svg';
const SPRITE = './provider-icons/catalog.svg';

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

export function createProviderCatalogIcon(item) {
  const brand = BRANDS.get(item?.providerId) ?? BRANDS.get(item?.id);
  if (!brand) return icon(item?.id === 'custom' ? 'slidersHorizontal' : 'server', 16);
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', SPRITE + '#' + brand);
  svg.append(use);
  return svg;
}
