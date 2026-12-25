// Browser speech cannot run headless. These tests cover (1) the swappable stt/tts interface
// with a fake browser, and (2) the server-side contract the speech layer relies on.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestApp, consentedConversation } from './helpers.js';

test('speech interface: web-speech provider exposes stt/tts with the documented shape (fake window)', async () => {
  const spoken = [];
  class FakeSR { start() { setTimeout(() => { this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: 'my deck is rotting' }], { isFinal: true })] }); this.onend?.(); }, 1); } abort() {} }
  globalThis.window = { SpeechRecognition: FakeSR, speechSynthesis: { getVoices: () => [], cancel() {}, speak(u) { spoken.push(u.text); setTimeout(() => u.onend?.(), 1); } } };
  globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  const { createSpeech, registerSpeechProvider } = await import('../public/js/speech.js');
  const s = createSpeech('web-speech');
  assert.equal(s.stt.supported, true); assert.equal(s.tts.supported, true);
  const heard = await new Promise((resolve) => s.stt.listen({ onFinal: resolve }));
  assert.equal(heard, 'my deck is rotting');
  await s.tts.speak('hello'); assert.deepEqual(spoken, ['hello']);
  registerSpeechProvider('hosted-test', () => ({ name: 'hosted-test', stt: { supported: true, listen() { return () => {}; }, stop() {} }, tts: { supported: true, async speak() {}, cancel() {} } }));
  assert.equal(createSpeech('hosted-test').name, 'hosted-test');
  delete globalThis.window; delete globalThis.SpeechSynthesisUtterance;
});

test('client code: recognition is only started after consent (static check of site.js)', () => {
  const src = fs.readFileSync(new URL('../public/js/site.js', import.meta.url), 'utf8');
  const startCall = src.slice(src.indexOf('async function startCall'), src.indexOf('function listenForConsentWord'));
  assert.match(startCall, /speech\.tts\.speak\(c\.notice\)/);
  assert.doesNotMatch(startCall.replace(/if \(VOICE_CONSENT[^\n]*\n/, ''), /stt\.listen|listen\(\)/, 'no recognition while the notice plays');
  const consent = src.slice(src.indexOf('async function consent'), src.indexOf('function listen()'));
  assert.ok(consent.indexOf("api('POST', `/api/conversations/${call.id}/consent`") < consent.indexOf('listen()'), 'consent is recorded before listening starts');
});

let t;
before(async () => { t = await startTestApp(); });
after(() => t.close());

test('server contract: STT text is accepted only after consent, tagged as stt, reply is plain speakable text', async () => {
  const c = await t.j('POST', '/api/conversations', { business_id: 'oakline', channel: 'voice' });
  assert.equal((await t.j('POST', '/api/turn', { conversation_id: c.body.id, text: 'hello', source: 'stt' })).status, 403);
  const id = await consentedConversation(t.j, 'oakline', 'voice');
  const r = await t.j('POST', '/api/turn', { conversation_id: id, text: 'My deck boards are rotting', source: 'stt' });
  assert.equal(r.status, 200);
  assert.equal(typeof r.body.reply, 'string');
  assert.doesNotMatch(r.body.reply, /[*#`]|\n-/, 'no markdown for TTS');
  const tr = (await t.j('GET', `/api/conversations/${id}`)).body.transcript;
  assert.equal(tr.find((l) => l.role === 'caller').source, 'stt');
  assert.equal((await t.j('POST', '/api/turn', { conversation_id: id, text: '   ', source: 'stt' })).status, 400);
});
