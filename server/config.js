// Loads demo/.env. DEEPSEEK_API_KEY is read ONLY from that file, never from the
// shell environment, and is never printed or logged.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEMO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function parseEnvFile(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    out[key] = val;
  }
  return out;
}

export function loadConfig({ envFile = path.join(DEMO_ROOT, '.env'), env = process.env } = {}) {
  let fileVars = {};
  try { fileVars = parseEnvFile(fs.readFileSync(envFile, 'utf8')); } catch { /* no .env: fine */ }
  const apiKey = fileVars.DEEPSEEK_API_KEY || '';
  const requested = (env.LLM_MODE || fileVars.LLM_MODE || '').toLowerCase();
  let llmMode = requested || (apiKey ? 'deepseek' : 'mock');
  let warning = null;
  if (llmMode === 'deepseek' && !apiKey) {
    warning = 'LLM_MODE=deepseek but demo/.env has no DEEPSEEK_API_KEY. Falling back to mock mode.';
    llmMode = 'mock';
  }
  if (!['deepseek', 'mock'].includes(llmMode)) throw new Error(`Unknown LLM_MODE "${llmMode}" (use deepseek or mock)`);
  const config = {
    llmMode,
    warning,
    baseUrl: fileVars.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
    model: fileVars.DEEPSEEK_MODEL || 'deepseek-flash',
    port: Number(env.PORT || fileVars.PORT || 5173),
    hasKey: Boolean(apiKey),
  };
  // Live voice (Gemini native audio). Same rule as above: the key comes only from demo/.env.
  const voiceMode = (env.VOICE_MODE || fileVars.VOICE_MODE || 'live').toLowerCase();
  config.live = {
    models: [...new Set([fileVars.GEMINI_LIVE_MODEL || 'gemini-4-live', 'gemini-live-1'])],
    voice: fileVars.GEMINI_VOICE || 'Sulafat',
    url: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
    maxCallMs: 9 * 60 * 1000,
  };
  Object.defineProperty(config.live, 'apiKey', { value: voiceMode === 'off' ? '' : fileVars.GEMINI_API_KEY || '', enumerable: false });
  // Keep the key off the enumerable object so JSON.stringify / console.log never show it.
  Object.defineProperty(config, 'apiKey', { value: apiKey, enumerable: false });
  return config;
}
