import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.js';

let t, llmCalls = 0;
const countingLlm = { mode: 'mock', model: 'counting', async chat() { llmCalls++; return { choices: [{ message: { role: 'assistant', content: 'ok' } }] }; } };
before(async () => { t = await startTestApp({ llm: countingLlm }); });
after(() => t.close());

test('consent notice text is exactly the required wording, with the business name', async () => {
  const c = await t.j('POST', '/api/conversations', { business_id: 'oakline', channel: 'voice' });
  assert.equal(c.status, 201);
  assert.equal(c.body.notice, "This call is answered by an AI assistant for Oakline Demo Contracting and is recorded and transcribed. Press Continue to continue, or press 0 to leave a message for a person instead.");
});

test('no /api/turn before consent: 403, no LLM call, nothing stored in transcript', async () => {
  const c = await t.j('POST', '/api/conversations', { business_id: 'oakline', channel: 'voice' });
  const before = llmCalls;
  const r = await t.j('POST', '/api/turn', { conversation_id: c.body.id, text: 'I need a deck fixed', source: 'stt' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'consent_required');
  assert.equal(llmCalls, before, 'LLM must not be called');
  const conv = await t.j('GET', `/api/conversations/${c.body.id}`);
  assert.equal(conv.body.transcript.length, 0, 'nothing transcribed');
});

test('declined consent -> message-only path, turns still blocked, message stored without AI', async () => {
  const c = await t.j('POST', '/api/conversations', { business_id: 'harborview', channel: 'voice' });
  const d = await t.j('POST', `/api/conversations/${c.body.id}/consent`, { decision: 'no', method: 'keypad' });
  assert.equal(d.body.next, 'message_only');
  const before = llmCalls;
  const r = await t.j('POST', '/api/turn', { conversation_id: c.body.id, text: 'hello' });
  assert.equal(r.status, 403);
  const m = await t.j('POST', `/api/conversations/${c.body.id}/message`, { name: 'Sam Rivera', callback_phone: '240-555-0177', message: 'Please call me about gutters.' });
  assert.equal(m.status, 201);
  assert.equal(llmCalls, before, 'message-only path never calls the LLM');
  const dash = await t.j('GET', '/api/dashboard/harborview');
  const task = dash.body.tasks.find((x) => x.body.includes('gutters'));
  assert.ok(task); assert.equal(task.ai_processed, 0);
  assert.equal(dash.body.consents.find((x) => x.conversation_id === c.body.id).decision, 'no');
});

test('consent yes -> turns allowed; consent logged with method and notice text', async () => {
  const c = await t.j('POST', '/api/conversations', { business_id: 'oakline', channel: 'chat' });
  const y = await t.j('POST', `/api/conversations/${c.body.id}/consent`, { decision: 'yes', method: 'button' });
  assert.match(y.body.greeting, /Oakline Demo Contracting/);
  const r = await t.j('POST', '/api/turn', { conversation_id: c.body.id, text: 'hi' });
  assert.equal(r.status, 200);
  const dash = await t.j('GET', '/api/dashboard/oakline');
  const row = dash.body.consents.find((x) => x.conversation_id === c.body.id);
  assert.equal(row.decision, 'yes'); assert.equal(row.method, 'button'); assert.match(row.notice_text, /recorded and transcribed/);
});

test('consent cannot be answered twice; unknown conversation is 404', async () => {
  const c = await t.j('POST', '/api/conversations', { business_id: 'oakline', channel: 'voice' });
  await t.j('POST', `/api/conversations/${c.body.id}/consent`, { decision: 'no' });
  const again = await t.j('POST', `/api/conversations/${c.body.id}/consent`, { decision: 'yes' });
  assert.equal(again.status, 409);
  assert.equal((await t.j('POST', '/api/turn', { conversation_id: c.body.id, text: 'x' })).status, 403);
  assert.equal((await t.j('POST', '/api/turn', { conversation_id: 'nope', text: 'x' })).status, 404);
});
