import { createApp } from '../server/app.js';
import { createMockLlm } from '../server/llm/mock.js';

// Monday 2026-11-09 10:00 America/New_York (15:00 UTC). Tests never depend on the real clock.
export const T0 = Date.UTC(2026, 10, 9, 15, 0);

export async function startTestApp({ llm = createMockLlm(), realNow = () => T0, liveConfig = null } = {}) {
  const app = createApp({ dbFile: ':memory:', llm, realNow, liveConfig, logger: { error() {}, warn() {} } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const j = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, body: data };
  };
  return { app, base, j, close: () => app.close() };
}

export async function consentedConversation(j, business_id = 'oakline', channel = 'voice') {
  const c = await j('POST', '/api/conversations', { business_id, channel });
  await j('POST', `/api/conversations/${c.body.id}/consent`, { decision: 'yes', method: 'button' });
  return c.body.id;
}

export async function say(j, id, text, source = 'typed') {
  const r = await j('POST', '/api/turn', { conversation_id: id, text, source });
  return r.body;
}

// A full booking conversation using the scripted mock. Returns the transcript of replies.
export async function bookDeckVisit(j, id, { name = 'Dana Whitfield', phone = '301-555-0142', address = '1200 Example Lane', window = 'Tuesday morning' } = {}) {
  const out = [];
  for (const t of ['Hi, some boards on my deck are rotting and I need someone to look at it.', name, phone, address, window, 'The first one works']) {
    out.push(await say(j, id, t, 'stt'));
  }
  return out;
}
