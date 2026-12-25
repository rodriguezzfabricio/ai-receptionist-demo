import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, T0 } from './helpers.js';
import { createGate } from '../server/gate.js';
import { all, get, run } from '../server/db.js';

const H = 3600 * 1000;
let t, now = T0; // 10:00 ET Monday
before(async () => { t = await startTestApp({ realNow: () => now }); });
after(() => t.close());
beforeEach(async () => { now = T0; await t.j('POST', '/api/admin/reset'); });

const PHONE = '3015550142';
function insertJob({ phone = PHONE, createdAt = now, conversation = 'conv-x' } = {}) {
  return Number(run(t.app.db, `INSERT INTO jobs(business_id,conversation_id,name,callback_phone,service_address,job_type,description,preferred_window,slot_start,slot_end,status,created_at)
    VALUES('oakline',?,?,?,?,?,?,?,?,?,'estimate_sent',?)`, conversation, 'Dana Whitfield', phone, '1200 Example Lane', 'Deck repair', 'rotting boards', 'Tue am', now + 24 * H, now + 25 * H, createdAt).lastInsertRowid);
}
async function draftFor(jobId) { return (await t.j('POST', `/api/jobs/${jobId}/draft-followup`)).body.draft; }
const smsTo = (p = PHONE) => all(t.app.db, "SELECT * FROM sms WHERE phone=? AND direction='out'", p);

test('follow-up without an approval stamp is blocked and audited; nothing delivered', () => {
  const r = t.app.gate.send({ business_id: 'oakline', to_phone: PHONE, body: 'Hi, checking in.', kind: 'followup' });
  assert.equal(r.status, 'blocked'); assert.match(r.reason, /no_approval/);
  assert.equal(smsTo().length, 0);
  assert.equal(get(t.app.db, 'SELECT decision FROM audit WHERE id=?', r.audit_id).decision, 'blocked');
});

test('follow-up claiming an approver that does not match the draft stamp is blocked', async () => {
  const d = await draftFor(insertJob());
  const r = t.app.gate.send({ business_id: 'oakline', to_phone: PHONE, body: d.body, kind: 'followup', draft_id: d.id, approved_by: 'Someone' });
  assert.equal(r.status, 'blocked'); // draft is still pending, not approved
  assert.equal(smsTo().length, 0);
});

test('approval requires a named human; then it is delivered with the audit row written first', async () => {
  const d = await draftFor(insertJob());
  assert.equal((await t.j('POST', `/api/drafts/${d.id}/approve`, { approver_name: ' ' })).status, 400);
  const ok = await t.j('POST', `/api/drafts/${d.id}/approve`, { approver_name: 'Pat Example' });
  assert.equal(ok.body.gate.status, 'delivered');
  const sms = smsTo();
  assert.equal(sms.length, 1);
  const a = get(t.app.db, 'SELECT * FROM audit WHERE id=?', sms[0].audit_id);
  assert.equal(a.decision, 'allowed'); assert.match(a.reason, /approved by Pat Example/);
  assert.ok(a.id > 0 && a.at <= sms[0].at);
});

test('if the audit row cannot be written, nothing is delivered', () => {
  let delivered = 0;
  const g = createGate({ db: t.app.db, clock: t.app.clock, hooks: { writeAudit: () => { throw new Error('disk full'); }, deliver: () => { delivered++; return 1; } } });
  const job = insertJob();
  assert.throws(() => g.send({ business_id: 'oakline', to_phone: PHONE, body: 'confirm', kind: 'transactional', job_id: job }));
  assert.equal(delivered, 0);
});

test('STOP revokes everything: approved follow-ups and transactional confirmations are blocked', async () => {
  const job = insertJob();
  const d1 = await draftFor(job);
  await t.j('POST', `/api/drafts/${d1.id}/approve`, { approver_name: 'Pat Example' });
  assert.equal(smsTo().length, 1);
  const stop = await t.j('POST', '/api/sms/inbound', { business_id: 'oakline', phone: '301-555-0142', body: 'STOP' });
  assert.equal(stop.body.opted_out, true);
  const d2 = await draftFor(job);
  const r = await t.j('POST', `/api/drafts/${d2.id}/approve`, { approver_name: 'Pat Example' });
  assert.equal(r.body.gate.status, 'blocked'); assert.match(r.body.gate.reason, /opted_out/);
  const tr = t.app.gate.send({ business_id: 'oakline', to_phone: PHONE, body: 'confirm', kind: 'transactional', job_id: insertJob() });
  assert.equal(tr.status, 'blocked');
  assert.equal(smsTo().length, 1, 'no new texts after STOP');
  const audit = all(t.app.db, "SELECT * FROM audit WHERE action='opt_out'");
  assert.equal(audit.length, 1);
});

test('STOP also blocks pending drafts', async () => {
  const d = await draftFor(insertJob());
  await t.j('POST', '/api/sms/inbound', { business_id: 'oakline', phone: PHONE, body: 'stop' });
  assert.equal(get(t.app.db, 'SELECT status FROM drafts WHERE id=?', d.id).status, 'blocked');
});

test('quiet hours: approved at 9:30pm recipient time -> held, released at 8am through the full gate', async () => {
  const job = insertJob();
  now = T0 + 11.5 * H; // 21:30 ET
  const d = await draftFor(job);
  const r = await t.j('POST', `/api/drafts/${d.id}/approve`, { approver_name: 'Pat Example' });
  assert.equal(r.body.gate.status, 'held'); assert.match(r.body.gate.reason, /quiet_hours/);
  assert.equal(smsTo().length, 0);
  now = T0 + 21 * H; // 07:00 ET next day: still quiet
  assert.equal(t.app.gate.processHeld().length, 0);
  now = T0 + 22 * H + 60000; // 08:01 ET
  const rel = t.app.gate.processHeld();
  assert.equal(rel.length, 1); assert.equal(rel[0].status, 'delivered');
  assert.equal(smsTo().length, 1);
});

test('quiet hours: a held message is blocked on release if the recipient replied STOP meanwhile', async () => {
  const job = insertJob();
  now = T0 + 12 * H; // 22:00
  const d = await draftFor(job);
  await t.j('POST', `/api/drafts/${d.id}/approve`, { approver_name: 'Pat Example' });
  await t.j('POST', '/api/sms/inbound', { business_id: 'oakline', phone: PHONE, body: 'STOP' });
  now = T0 + 23 * H;
  t.app.gate.processHeld();
  assert.equal(smsTo().length, 0);
});

test('max 3 texts per 24h per recipient', async () => {
  const job = insertJob();
  const results = [];
  for (let i = 0; i < 4; i++) {
    const d = await draftFor(job);
    results.push((await t.j('POST', `/api/drafts/${d.id}/approve`, { approver_name: 'Pat Example' })).body.gate.status);
  }
  assert.deepEqual(results, ['delivered', 'delivered', 'delivered', 'blocked']);
  now = T0 + 25 * H;
  const d = await draftFor(job);
  assert.equal((await t.j('POST', `/api/drafts/${d.id}/approve`, { approver_name: 'Pat Example' })).body.gate.status, 'delivered');
});

test('transactional exception only covers the confirmation right after a caller-requested booking', () => {
  const stale = insertJob({ createdAt: now - 2 * H });
  assert.equal(t.app.gate.send({ business_id: 'oakline', to_phone: PHONE, body: 'confirm', kind: 'transactional', job_id: stale }).status, 'blocked');
  const noCaller = insertJob({ conversation: null });
  assert.equal(t.app.gate.send({ business_id: 'oakline', to_phone: PHONE, body: 'confirm', kind: 'transactional', job_id: noCaller }).status, 'blocked');
  const wrongPhone = insertJob();
  assert.equal(t.app.gate.send({ business_id: 'oakline', to_phone: '3015550199', body: 'confirm', kind: 'transactional', job_id: wrongPhone }).status, 'blocked');
  const fresh = insertJob();
  assert.equal(t.app.gate.send({ business_id: 'oakline', to_phone: PHONE, body: 'confirm', kind: 'transactional', job_id: fresh }).status, 'delivered');
});

test('every delivered text has an earlier audit row', () => {
  for (const s of all(t.app.db, "SELECT * FROM sms WHERE direction='out'")) {
    const a = get(t.app.db, 'SELECT * FROM audit WHERE id=?', s.audit_id);
    assert.ok(a && a.decision === 'allowed');
  }
});
