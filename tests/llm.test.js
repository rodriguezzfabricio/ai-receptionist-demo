import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDeepSeekLlm } from '../server/llm/deepseek.js';
import { loadConfig } from '../server/config.js';
import { TOOL_DEFS } from '../server/tools.js';

const FAKE_KEY = 'sk-test-not-a-real-key-123';

test('DeepSeek client sends an OpenAI-compatible tool-calling request (no network: fake fetch)', async () => {
  let seen;
  const fakeFetch = async (url, init) => { seen = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'check_availability', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }), { status: 200 }); };
  const llm = createDeepSeekLlm({ apiKey: FAKE_KEY, fetchImpl: fakeFetch });
  const res = await llm.chat({ messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'hi' }], tools: TOOL_DEFS });
  assert.equal(seen.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(seen.init.headers.Authorization, `Bearer ${FAKE_KEY}`);
  assert.equal(seen.body.model, 'deepseek-flash');
  assert.deepEqual(seen.body.thinking, { type: 'disabled' });
  assert.equal(seen.body.tool_choice, 'auto');
  assert.deepEqual(seen.body.tools.map((x) => x.function.name), ['check_availability', 'book_estimate', 'take_message', 'request_callback', 'end_call']);
  assert.ok(seen.body.tools.every((x) => x.type === 'function' && x.function.parameters.type === 'object'));
  assert.equal(res.choices[0].message.tool_calls[0].function.name, 'check_availability');
});

test('DeepSeek errors never contain the key', async () => {
  const llm = createDeepSeekLlm({ apiKey: FAKE_KEY, fetchImpl: async () => new Response(`bad key ${FAKE_KEY}`, { status: 401 }) });
  await assert.rejects(llm.chat({ messages: [{ role: 'user', content: 'x' }] }), (e) => { assert.doesNotMatch(e.message, new RegExp(FAKE_KEY)); assert.match(e.message, /401/); return true; });
});

test('config: key read only from demo/.env file, never from the shell environment, never enumerable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-env-'));
  const envFile = path.join(dir, '.env');
  const fromShell = loadConfig({ envFile, env: { DEEPSEEK_API_KEY: FAKE_KEY } });
  assert.equal(fromShell.hasKey, false); assert.equal(fromShell.llmMode, 'mock');
  fs.writeFileSync(envFile, `DEEPSEEK_API_KEY=${FAKE_KEY}\n`);
  const c = loadConfig({ envFile, env: {} });
  assert.equal(c.llmMode, 'deepseek'); assert.equal(c.apiKey, FAKE_KEY);
  assert.doesNotMatch(JSON.stringify(c), new RegExp(FAKE_KEY));
  assert.equal(loadConfig({ envFile, env: { LLM_MODE: 'mock' } }).llmMode, 'mock');
  fs.rmSync(dir, { recursive: true });
});

test('no local AI model dependencies anywhere in the demo', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url)));
  assert.equal(Object.keys(pkg.dependencies || {}).length, 0);
  const src = ['server/llm/index.js', 'server/llm/deepseek.js', 'server/llm/mock.js', 'public/js/speech.js'].map((f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')).join('\n');
  assert.doesNotMatch(src, /ollama|mlx|transformers|onnx|whisper|llama\.cpp|gguf/i);
});
