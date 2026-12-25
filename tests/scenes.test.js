// Full demo storyline A-H over HTTP, in LLM_MODE=mock.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, T0, consentedConversation, say, bookDeckVisit } from './helpers.js';

const H = 3600 * 1000;
let t, now = T0;
before(async () => { t = await startTestApp({ realNow: () => now }); });
after(() => t.close());

let callId, jobId;

test('A: demo site page is served with the demo banner hook, call and chat widgets', async () => {
  const page = await fetch(`${t.base}/site.html?biz=oakline`).then((r) => r.text());
  assert.match(page, /class="demo-banner"/);
  assert.match(page, /Calls are reenactments with synthetic callers/);
  assert.match(page, /id="heroCall"/); assert.match(page, /id="chatFab"/);
  const js = await fetch(`${t.base}/js/site.js`).then((r) => r.text());
  assert.match(js, /Demo — not \$\{biz\.name\}'s live website\. Calls are reenactments with synthetic callers\./);
  const b = await t.j('GET', '/api/businesses/oakline');
  assert.equal(b.body.name, 'Oakline Demo Contracting');
});

test('B: browser call -> consent -> intake -> availability -> booking -> read-back -> text promise', async () => {
  callId = await consentedConversation(t.j, 'oakline', 'voice');
  const replies = await bookDeckVisit(t.j, callId);
  const tools = replies.flatMap((r) => r.events.map((e) => e.tool));
  assert.deepEqual(tools, ['check_availability', 'book_estimate']);
  const last = replies.at(-1);
  assert.match(last.reply, /Dana/); assert.match(last.reply, /deck repair/i); assert.match(last.reply, /1200 Example Lane/);
  assert.match(last.reply, /Tuesday, November 10 at \d{1,2}:00 AM/); assert.match(last.reply, /301-555-0142/);
  assert.match(last.reply, /You'll get a text confirmation\./);
  const bye = await say(t.j, callId, 'Great, thanks, bye');
  assert.equal(bye.ended, true);
  jobId = replies.at(-1).events[0].result.job_id;
});

test('C: the homeowner phone panel received the confirmation text via the gate', async () => {
  const p = await t.j('GET', '/api/phone/3015550142');
  const msgs = p.body.threads.find((x) => x.business_id === 'oakline').messages;
  assert.equal(msgs.length, 1);
  assert.match(msgs[0].body, /estimate visit is booked/);
});

test('D: dashboard shows booking card, summary, transcript, calendar, queue, audit, consent log', async () => {
  const d = (await t.j('GET', '/api/dashboard/oakline')).body;
  const job = d.jobs.find((j) => j.id === jobId);
  assert.equal(job.status, 'booked'); assert.equal(job.name, 'Dana Whitfield'); assert.match(job.summary, /booked an estimate visit/);
  assert.ok(d.calendar.some((day) => day.slots.some((s) => s.state === 'booked' && s.job.id === jobId)));
  assert.ok(d.audit.some((a) => a.action === 'send_transactional' && a.decision === 'allowed'));
  assert.ok(d.consents.some((c) => c.conversation_id === callId && c.decision === 'yes'));
  assert.ok(d.business.placeholders.every((p) => p.demo_placeholder));
  const tr = (await t.j('GET', `/api/conversations/${callId}`)).body.transcript;
  assert.ok(tr.some((l) => l.role === 'caller' && l.source === 'stt'));
  assert.ok(tr.some((l) => l.role === 'event' && /book_estimate: ok/.test(l.text)));
});

test('E: estimate sent -> demo clock skip -> AI draft in queue -> named approval -> delivered -> STOP blocks next', async () => {
  await t.j('POST', `/api/jobs/${jobId}/estimate-sent`, { actor_name: 'Pat Example' });
  // Skip ahead 3 days via the demo clock (server clock is shifted by the presenter control).
  const adv = await t.j('POST', '/api/clock/advance', { days: 3 });
  assert.equal(adv.body.drafted.length, 1);
  const draft = adv.body.drafted[0];
  assert.equal(draft.status, 'pending'); assert.match(draft.body, /Reply STOP to opt out\./);
  assert.doesNotMatch(draft.body, /\$/);
  let phone = (await t.j('GET', '/api/phone/3015550142')).body;
  assert.equal(phone.threads[0].messages.length, 1, 'draft did NOT auto-send');
  // Make sure we are inside 8am-8pm for the delivery step.
  await t.j('POST', '/api/clock/set-time', { time: '10:00' });
  const edited = `${draft.body.replace(' Reply STOP to opt out.', '')} - Pat`;
  const ap = await t.j('POST', `/api/drafts/${draft.id}/approve`, { approver_name: 'Pat Example', body: edited });
  assert.equal(ap.body.gate.status, 'delivered'); assert.equal(ap.body.draft.edited, 1);
  phone = (await t.j('GET', '/api/phone/3015550142')).body;
  assert.equal(phone.threads[0].messages.length, 2);
  assert.match(phone.threads[0].messages[1].body, /- Pat Reply STOP to opt out\./);
  // Homeowner replies STOP.
  await t.j('POST', '/api/sms/inbound', { business_id: 'oakline', phone: '301-555-0142', body: 'STOP' });
  const d2 = (await t.j('POST', `/api/jobs/${jobId}/draft-followup`)).body.draft;
  const ap2 = await t.j('POST', `/api/drafts/${d2.id}/approve`, { approver_name: 'Pat Example' });
  assert.equal(ap2.body.gate.status, 'blocked');
  const dash = (await t.j('GET', '/api/dashboard/oakline')).body;
  assert.ok(dash.audit.some((a) => a.action === 'opt_out'));
  assert.ok(dash.audit.some((a) => a.action === 'send_followup' && a.decision === 'blocked' && /opted_out/.test(a.reason)));
  phone = (await t.j('GET', '/api/phone/3015550142')).body;
  assert.equal(phone.threads[0].opted_out, true);
  assert.equal(phone.threads[0].messages.filter((m) => m.direction === 'out').length, 2);
});

test('F: web chat does the same intake and booking by text', async () => {
  const id = await consentedConversation(t.j, 'oakline', 'chat');
  const replies = await bookDeckVisit(t.j, id, { name: 'Lee Morgan', phone: '240-555-0118', address: '45 Sample Court', window: 'Wednesday afternoon' });
  const booked = replies.at(-1).events.find((e) => e.tool === 'book_estimate');
  assert.ok(booked.result.ok);
  assert.match(booked.result.slot_label, /Wednesday/);
  assert.match(replies.at(-1).reply, /You'll get a text confirmation/);
});

test('G: Harborview has its own facts, calendar and dashboard', async () => {
  const id = await consentedConversation(t.j, 'harborview', 'voice');
  const replies = await bookDeckVisit(t.j, id, { name: 'Ana Ortiz', phone: '301-555-0161', address: '9 Placeholder Road', window: 'Tuesday morning' });
  assert.ok(replies.at(-1).events.find((e) => e.tool === 'book_estimate').result.ok);
  const harborview = (await t.j('GET', '/api/dashboard/harborview')).body;
  const oakline = (await t.j('GET', '/api/dashboard/oakline')).body;
  assert.equal(harborview.business.name, 'Harborview Demo Maintenance');
  assert.ok(harborview.jobs.every((j) => j.business_id === 'harborview'));
  assert.ok(!oakline.jobs.some((j) => j.name === 'Ana Ortiz'));
  const sms = (await t.j('GET', '/api/phone/3015550161')).body.threads;
  assert.equal(sms[0].business_name, 'Harborview Demo Maintenance');
});

test('H: emergency -> 911/utility guidance, no booking, urgent owner callback task', async () => {
  const id = await consentedConversation(t.j, 'harborview', 'voice');
  const r1 = await say(t.j, id, 'I smell gas in my basement, can someone come look today?');
  assert.match(r1.reply, /911/); assert.match(r1.reply, /utility/i);
  assert.equal(r1.life_safety, true);
  const r2 = await say(t.j, id, 'Ana Ortiz, 301-555-0161');
  assert.ok(r2.events.some((e) => e.tool === 'request_callback' && e.result.urgent === true));
  // Even if the caller insists on booking, no booking happens.
  await say(t.j, id, 'Can you just book me for Tuesday morning instead?');
  const harborview = (await t.j('GET', '/api/dashboard/harborview')).body;
  assert.equal(harborview.jobs.filter((j) => j.conversation_id === id).length, 0);
  assert.ok(harborview.tasks.some((x) => x.kind === 'callback' && x.urgent === 1));
  assert.ok(harborview.audit.some((a) => a.action === 'escalation_life_safety'));
});

test('H: caller asks for a person -> callback task, no AI booking pressure', async () => {
  const id = await consentedConversation(t.j, 'oakline', 'voice');
  const r1 = await say(t.j, id, 'Can I talk to a real person please?');
  assert.match(r1.reply, /call you back/i);
  await say(t.j, id, 'Chris Doe');
  const r3 = await say(t.j, id, '301-555-0190');
  assert.ok(r3.events.some((e) => e.tool === 'request_callback' && e.result.urgent === false));
});

test('quiet hours scene: booking at 9pm -> confirmation held, assistant says it arrives after 8 AM', async () => {
  now += 0; await t.j('POST', '/api/clock/set-time', { time: '21:00' });
  const id = await consentedConversation(t.j, 'oakline', 'chat');
  const replies = await bookDeckVisit(t.j, id, { name: 'Kim Lee', phone: '301-555-0170', address: '77 Test Street', window: 'Thursday morning' });
  assert.match(replies.at(-1).reply, /after 8 AM/);
  assert.equal((await t.j('GET', '/api/phone/3015550170')).body.threads.length, 0);
  const adv = await t.j('POST', '/api/clock/set-time', { time: '08:30' });
  assert.equal(adv.body.released.filter((r) => r.status === 'delivered').length, 1);
  assert.equal((await t.j('GET', '/api/phone/3015550170')).body.threads[0].messages.length, 1);
});
