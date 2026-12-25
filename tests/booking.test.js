import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, T0, consentedConversation } from './helpers.js';
import { makeToolRunner } from '../server/tools.js';
import { findAvailable } from '../server/calendar.js';
import { get, run } from '../server/db.js';
import { zonedToUtc } from '../server/time.js';

let t;
before(async () => { t = await startTestApp(); });
after(() => t.close());
beforeEach(async () => { await t.j('POST', '/api/admin/reset'); });

const TZ = 'America/New_York';
const at = (d, h, m = 0) => new Date(zonedToUtc(2026, 11, d, h, m, TZ)).toISOString();
const fields = { name: 'Dana Whitfield', callback_phone: '301-555-0142', service_address: '1200 Example Lane', job_type: 'Deck repair', description: 'Rotting boards', preferred_window: 'Tuesday morning' };

async function runner(business = 'oakline') {
  const id = await consentedConversation(t.j, business);
  const conv = get(t.app.db, 'SELECT * FROM conversations WHERE id=?', id);
  return { id, call: makeToolRunner({ db: t.app.db, biz: t.app.businesses[business], conv, clock: t.app.clock, gate: t.app.gate }) };
}

test('check_availability returns only open slots inside placeholder hours, after now', async () => {
  const slots = findAvailable(t.app.db, t.app.businesses.oakline, T0, { limit: 30 });
  assert.ok(slots.length > 5);
  for (const s of slots) {
    const ms = Date.parse(s.slot_id);
    assert.ok(ms > T0);
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(new Date(ms)));
    const dow = new Date(ms).getUTCDay();
    assert.ok(hour >= 8 && hour < 17, `hour ${hour}`); assert.ok(dow >= 1 && dow <= 5);
  }
  const busy = get(t.app.db, 'SELECT start FROM busy_blocks WHERE business_id=? ORDER BY start LIMIT 1', 'oakline');
  assert.ok(!slots.some((s) => Date.parse(s.slot_id) === busy.start), 'busy blocks excluded');
});

test('book_estimate rejects outside business hours, weekends, off-grid and past times', async () => {
  const { call } = await runner();
  for (const slot of [at(10, 18), at(10, 7), at(14, 10), at(10, 9, 30), at(9, 8), 'not-a-date']) {
    const r = await call('book_estimate', JSON.stringify({ ...fields, slot_id: slot }));
    assert.equal(r.ok, false, `should reject ${slot}`);
  }
});

test('book_estimate rejects double booking and busy blocks', async () => {
  const { call } = await runner();
  const ok = await call('book_estimate', JSON.stringify({ ...fields, slot_id: at(10, 9) }));
  assert.equal(ok.ok, true);
  const dup = await call('book_estimate', JSON.stringify({ ...fields, name: 'Other Person', callback_phone: '301-555-0150', slot_id: at(10, 9) }));
  assert.equal(dup.ok, false); assert.match(dup.error, /not available/);
  const busy = get(t.app.db, "SELECT start FROM busy_blocks WHERE business_id='oakline' AND start>? ORDER BY start LIMIT 1", T0 + 3600000);
  const b = await call('book_estimate', JSON.stringify({ ...fields, slot_id: new Date(busy.start).toISOString() }));
  assert.equal(b.ok, false);
});

test('bookings are per business: the same slot can be booked at Oakline and Harborview', async () => {
  const a = await (await runner('oakline')).call('book_estimate', JSON.stringify({ ...fields, slot_id: at(10, 9) }));
  const b = await (await runner('harborview')).call('book_estimate', JSON.stringify({ ...fields, callback_phone: '301-555-0143', slot_id: at(10, 9) }));
  assert.equal(a.ok, true); assert.equal(b.ok, true);
});

test('book_estimate requires every field and a fictional 555-01XX number', async () => {
  const { call } = await runner();
  const miss = await call('book_estimate', JSON.stringify({ ...fields, service_address: '', slot_id: at(10, 9) }));
  assert.equal(miss.ok, false); assert.match(miss.error, /service_address/);
  const real = await call('book_estimate', JSON.stringify({ ...fields, callback_phone: '301-123-0142', slot_id: at(10, 9) }));
  assert.equal(real.ok, false); assert.match(real.error, /fictional/);
  const badJson = await call('book_estimate', '{not json');
  assert.equal(badJson.ok, false);
});

test('no booking in a life-safety conversation', async () => {
  const { id, call } = await runner();
  run(t.app.db, 'UPDATE conversations SET life_safety=1 WHERE id=?', id);
  const r = await call('book_estimate', JSON.stringify({ ...fields, slot_id: at(10, 9) }));
  assert.equal(r.ok, false); assert.match(r.error, /Life-safety/);
});

test('successful booking sends the transactional confirmation through the gate (audited)', async () => {
  const { call } = await runner();
  const r = await call('book_estimate', JSON.stringify({ ...fields, slot_id: at(10, 9) }));
  assert.equal(r.text_confirmation, 'sent');
  const sms = get(t.app.db, "SELECT * FROM sms WHERE direction='out' AND phone='3015550142'");
  assert.match(sms.body, /Oakline Demo Contracting: your estimate visit is booked for Tue, Nov 10, 9:00 AM/);
  assert.match(sms.body, /Reply STOP to opt out/);
  assert.equal(get(t.app.db, 'SELECT action FROM audit WHERE id=?', sms.audit_id).action, 'send_transactional');
});
