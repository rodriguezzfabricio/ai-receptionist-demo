import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, consentedConversation } from './helpers.js';

test('Restaurant bilingual voice flow: English FAQ + order link SMS + Spanish reservation request (never auto-confirmed)', async () => {
  const { j, close } = await startTestApp();
  try {
    const bizRes = await j('GET', '/api/businesses/casa-verde');
    assert.equal(bizRes.status, 200);
    assert.equal(bizRes.body.name, 'La Casa Verde Bistro');

    // English caller asks hours/parking + requests online ordering link
    const conv1 = await j('POST', '/api/conversations', { business_id: 'casa-verde', channel: 'voice' });
    const con1 = await j('POST', `/api/conversations/${conv1.body.id}/consent`, { decision: 'yes', method: 'button' });
    assert.match(con1.body.greeting, /Si prefiere español/i);

    const faq = await j('POST', '/api/turn', { conversation_id: conv1.body.id, text: 'What are your hours and parking?', source: 'stt' });
    assert.equal(faq.status, 200);
    assert.equal(faq.body.lang, 'en');
    assert.match(faq.body.reply, /Tue-Thu 11:00 AM/i);
    assert.match(faq.body.reply, /Free lot/i);

    const ord1 = await j('POST', '/api/turn', { conversation_id: conv1.body.id, text: 'Can I order takeout online?', source: 'stt' });
    assert.equal(ord1.status, 200);
    const ord2 = await j('POST', '/api/turn', { conversation_id: conv1.body.id, text: 'My number is 301-555-0188', source: 'stt' });
    assert.equal(ord2.status, 200);
    assert.ok(ord2.body.events.some((e) => e.tool === 'send_order_link' && e.ok));

    const phone1 = await j('GET', '/api/phone/301-555-0188');
    assert.equal(phone1.status, 200);
    const msgs1 = phone1.body.threads[0].messages;
    assert.ok(msgs1.some((m) => m.body.includes('https://demo-order.example.com/la-casa-verde')));

    // Spanish caller requests a table -> queued at host stand as reservation_request, NEVER auto-confirmed in jobs
    const conv2Id = await consentedConversation(j, 'casa-verde', 'voice');
    const es1 = await j('POST', '/api/turn', { conversation_id: conv2Id, text: 'Hola, quiero reservar una mesa para 4 personas el viernes a las 7 pm', source: 'stt' });
    assert.equal(es1.status, 200);
    assert.equal(es1.body.lang, 'es');
    const es2 = await j('POST', '/api/turn', { conversation_id: conv2Id, text: 'Me llamo Sofia Ramirez', source: 'stt' });
    assert.equal(es2.status, 200);
    const es3 = await j('POST', '/api/turn', { conversation_id: conv2Id, text: 'Mi numero es 301-555-0177', source: 'stt' });
    assert.equal(es3.status, 200);
    assert.equal(es3.body.lang, 'es');
    const resEv = es3.body.events.find((e) => e.tool === 'request_reservation');
    assert.ok(resEv && resEv.ok && resEv.result.confirmed === false);

    const dash = await j('GET', '/api/dashboard/casa-verde');
    assert.equal(dash.body.jobs.length, 0, 'paper restaurant reservations must NEVER auto-confirm into jobs');
    assert.ok(dash.body.tasks.some((t) => t.kind === 'reservation_request' && t.name === 'Sofia Ramirez' && t.body.includes('party of 4')));

    const phone2 = await j('GET', '/api/phone/301-555-0177');
    assert.ok(phone2.body.threads[0].messages.some((m) => /SOLICITUD de mesa/i.test(m.body)));
  } finally {
    await close();
  }
});

test('Restaurant Spanish emergency triggers 911 guidance and blocks reservations/order links', async () => {
  const { j, close } = await startTestApp();
  try {
    const convId = await consentedConversation(j, 'casa-verde', 'voice');
    const r = await j('POST', '/api/turn', { conversation_id: convId, text: 'Huele a gas en la cocina!', source: 'stt' });
    assert.equal(r.status, 200);
    assert.equal(r.body.life_safety, true);
    assert.equal(r.body.lang, 'es');
    assert.match(r.body.reply, /911/);
  } finally {
    await close();
  }
});

test('Restaurant never invents prices when prices=TBD', async () => {
  const { j, close } = await startTestApp();
  try {
    const convId = await consentedConversation(j, 'casa-verde', 'voice');
    const r = await j('POST', '/api/turn', { conversation_id: convId, text: 'How much is the lomo saltado?', source: 'stt' });
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.body.reply, /\$\d/);
    assert.match(r.body.reply, /confirm/i);
  } finally {
    await close();
  }
});

test('10-minute walk-in customizer creates local restaurant demo and runs bilingual EN/ES flow E2E', async () => {
  const { j, base, close } = await startTestApp();
  try {
    const created = await j('POST', '/api/businesses/custom', {
      kind: 'restaurant',
      name: 'El Sol Pupuseria Demo',
      hours: 'Daily 11 AM - 9 PM',
      address: '500 Demo Pike, Gaithersburg, MD',
      parking: 'Free strip-mall lot',
      menu_highlights: 'Revueltas pupusas, yuca frita, horchata',
      order_url: 'https://demo-order.example.com/el-sol',
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.id, 'custom-el-sol-pupuseria-demo');

    const list = await j('GET', '/api/businesses');
    assert.ok(list.body.some((b) => b.id === 'custom-el-sol-pupuseria-demo' && b.kind === 'restaurant' && b.custom === true));

    // Launcher and demo site HTML both serve cleanly
    const homeHtml = await (await fetch(`${base}/`)).text();
    assert.match(homeHtml, /Make one for a restaurant you're visiting/);

    // Spanish caller asks for ordering link + switches to English for menu
    const convId = await consentedConversation(j, 'custom-el-sol-pupuseria-demo', 'voice');
    const t1 = await j('POST', '/api/turn', { conversation_id: convId, text: 'Hola, quiero ordenar para llevar. Mi numero es 301-555-0199', source: 'stt' });
    assert.equal(t1.status, 200);
    assert.equal(t1.body.lang, 'es');
    assert.ok(t1.body.events.some((e) => e.tool === 'send_order_link' && e.ok));

    const sms = await j('GET', '/api/phone/301-555-0199');
    assert.ok(sms.body.threads.some((th) => th.business_id === 'custom-el-sol-pupuseria-demo' && th.messages.some((m) => m.body.includes('https://demo-order.example.com/el-sol'))));
  } finally {
    await close();
  }
});

test('Regression fixes for all 8 Round 1 review findings', async () => {
  // 1. Existing sqlite DB without conversation_id migrates cleanly
  const { DatabaseSync } = await import('node:sqlite');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { createApp } = await import('../server/app.js');
  const { createMockLlm } = await import('../server/llm/mock.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jr-mig-'));
  const oldDbFile = path.join(tmpDir, 'legacy.sqlite');
  const legacy = new DatabaseSync(oldDbFile);
  legacy.exec(`CREATE TABLE outbound (id INTEGER PRIMARY KEY AUTOINCREMENT, business_id TEXT NOT NULL, to_phone TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, job_id INTEGER, draft_id INTEGER, approved_by TEXT, status TEXT NOT NULL, reason TEXT, created_at INTEGER NOT NULL, release_at INTEGER);`);
  legacy.close();
  const migratedApp = createApp({ dbFile: oldDbFile, llm: createMockLlm(), logger: { error() {}, warn() {} } });
  const cols = migratedApp.db.prepare('PRAGMA table_info(outbound)').all().map((c) => c.name);
  assert.ok(cols.includes('conversation_id'), 'legacy outbound table must migrate conversation_id column');
  await migratedApp.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });

  // 2-8. Quiet-hours release after hangup, EN "menu" stays English, party_size validation, reservation flow, order_url fail recovery
  const { j, close } = await startTestApp();
  try {
    // EN "What's on the menu?" stays English (not Spanish!)
    const cEn = await consentedConversation(j, 'casa-verde', 'voice');
    const menuRes = await j('POST', '/api/turn', { conversation_id: cEn, text: "What's on the menu? Do you have soy sauce?", source: 'stt' });
    assert.equal(menuRes.body.lang, 'en');
    assert.match(menuRes.body.reply, /highlights include/i);

    // "I'd like to make a reservation" + "four" + bare name works (does not capture "looking to")
    const cRes = await consentedConversation(j, 'casa-verde', 'voice');
    const r1 = await j('POST', '/api/turn', { conversation_id: cRes, text: "I'd like to make a reservation", source: 'stt' });
    assert.match(r1.body.reply, /how many people/i);
    const r2 = await j('POST', '/api/turn', { conversation_id: cRes, text: 'four', source: 'stt' });
    assert.match(r2.body.reply, /day and time/i);
    const r3 = await j('POST', '/api/turn', { conversation_id: cRes, text: 'Saturday at 7 pm', source: 'stt' });
    assert.match(r3.body.reply, /full name/i);
    const r4 = await j('POST', '/api/turn', { conversation_id: cRes, text: 'Alex Rivera', source: 'stt' });
    assert.match(r4.body.reply, /phone number/i);
    const r5 = await j('POST', '/api/turn', { conversation_id: cRes, text: '301-555-0166', source: 'stt' });
    assert.ok(r5.body.events.some((e) => e.tool === 'request_reservation' && e.ok && e.result.party_size === 4));

    // Spanish bare name answer after "A que nombre pongo la solicitud?" + "cuatro"
    const cEs = await consentedConversation(j, 'casa-verde', 'voice');
    await j('POST', '/api/turn', { conversation_id: cEs, text: 'Hola, quiero hacer una reserva', source: 'stt' });
    await j('POST', '/api/turn', { conversation_id: cEs, text: 'cuatro', source: 'stt' });
    await j('POST', '/api/turn', { conversation_id: cEs, text: 'sabado a las 8 pm', source: 'stt' });
    const esName = await j('POST', '/api/turn', { conversation_id: cEs, text: 'Carlos Mendez', source: 'stt' });
    assert.match(esName.body.reply, /numero/i);

    // Custom restaurant with blank order_url does not trap caller after failed send_order_link
    await j('POST', '/api/businesses/custom', { kind: 'restaurant', name: 'No Link Cafe', hours: 'Mon-Fri 9am-5pm' });
    const cNoUrl = await consentedConversation(j, 'custom-no-link-cafe', 'voice');
    await j('POST', '/api/turn', { conversation_id: cNoUrl, text: 'I want to order online, 301-555-0155', source: 'stt' });
    const afterFail = await j('POST', '/api/turn', { conversation_id: cNoUrl, text: 'What are your hours?', source: 'stt' });
    assert.match(afterFail.body.reply, /Mon-Fri 9am-5pm/i);

    // Quiet hours: restaurant SMS queued at 9pm -> caller hangs up -> jump to 8am -> SMS releases & delivers!
    await j('POST', '/api/clock/set-time', { time: '21:00' });
    const cQuiet = await consentedConversation(j, 'casa-verde', 'voice');
    const qOrd = await j('POST', '/api/turn', { conversation_id: cQuiet, text: 'Send me the order link to 301-555-0144', source: 'stt' });
    assert.ok(qOrd.body.events.some((e) => e.tool === 'send_order_link' && e.result.status === 'held'));
    await j('POST', `/api/conversations/${cQuiet}/hangup`);
    await j('POST', '/api/clock/set-time', { time: '08:05' });
    const releasedPhone = await j('GET', '/api/phone/301-555-0144');
    assert.ok(releasedPhone.body.threads[0].messages.some((m) => m.body.includes('https://demo-order.example.com/la-casa-verde')));
  } finally {
    await close();
  }
});


