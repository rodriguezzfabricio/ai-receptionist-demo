import { createDeepSeekLlm } from './deepseek.js';
import { createMockLlm } from './mock.js';

export function createLlm(config) {
  if (config.llmMode === 'deepseek') return createDeepSeekLlm({ apiKey: config.apiKey, baseUrl: config.baseUrl, model: config.model });
  return createMockLlm();
}
