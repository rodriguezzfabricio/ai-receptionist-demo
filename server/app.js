// HTTP app: JSON API + static files. createApp() is used by index.js and by the tests.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { openDb, all, get, run } from './db.js';
import { createClock } from './clock.js';
import { loadBusinesses, factsSummary, isTbd, fieldsForBiz } from './facts.js';
import { seedBusyBlocks, weekView, listJobs } from './calendar.js';
import { createGate, audit } from './gate.js';
import { runTurn, greeting, transcriptOf } from './agent.js';
import { draftFollowup, scanDueFollowups, approveDraft, rejectDraft } from './followup.js';
import { checkPhone, formatPhone, normalizePhone } from './phone.js';
import { formatSlot } from './time.js';
import { DEMO_ROOT } from './config.js';
import { createLive } from './live.js';
import { respondToReservation } from './requests.js';
import { loadSampleDay } from './sample.js';

export const CONSENT_NOTICE = {
  // Default wording matches the strict default (no listening before consent). site.js swaps in
  // "Say 'yes' or press Continue" only when the opt-in ?voiceConsent=1 mode is on.
  voice: (b) => `This call is answered by an AI assistant for ${b} and is recorded and transcribed. Press Continue to continue, or press 0 to leave a message for a person instead.`,
  chat: (b) => `This chat is answered by an AI assistant for ${b} and is recorded and transcribed. Press Continue to continue, or press 0 to leave a message for a person instead.`,
};

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' };

export function createApp({ dbFile = path.join(DEMO_ROOT, 'var', 'demo.sqlite'), llm, realNow, businessesDir = path.join(DEMO_ROOT, 'data', 'businesses'),
  customBusinessesDir = (dbFile === ':memory:' ? null : path.join(DEMO_ROOT, 'var', 'custom-businesses')),
  publicDir = path.join(DEMO_ROOT, 'public'), llmInfo = { mode: llm?.mode || 'mock', model: llm?.model || '' }, liveConfig = null, logger = console } = {}) {
  const db = openDb(dbFile);
  const businesses = loadBusinesses(businessesDir, customBusinessesDir);
  const clock = createClock(db, { realNow });
  const gate = createGate({ db, clock });
  for (const b of Object.values(businesses)) seedBusyBlocks(db, b, clock.now());
  const live = createLive({ db, businesses, clock, gate, config: liveConfig && Object.defineProperty({ ...liveConfig, notice: CONSENT_NOTICE.voice }, 'apiKey', { value: liveConfig.apiKey, enumerable: false }), logger });
  const log = (row) => audit(db, row, clock.now());

  const sampleDay = (ids = Object.keys(businesses)) => ids.filter((id) => loadSampleDay({ db, biz: businesses[id], clock, notice: CONSENT_NOTICE }));

  const routes = [];
  const route = (method, pattern, handler) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    routes.push({ method, re, keys, handler });
  };
  const bizOr404 = (id) => businesses[id] || null;
  const conversationBiz = (conv) => businesses[conv.business_id];

  // ---------- businesses / facts ----------
  route('GET', '/api/health', () => ({ body: { ok: true, llm: llmInfo, live: live.info(), now: clock.now(), clock_offset_ms: clock.offset() } }));
  route('GET', '/api/businesses', () => ({
    body: Object.values(businesses).map((b) => ({
      id: b.id, name: b.name, kind: b.kind || 'contractor', custom: Boolean(b._custom),
      languages: b.languages || ['en'], theme: b.site?.theme || null,
    })),
  }));
  route('GET', '/api/businesses/:id', ({ params }) => {
    const b = bizOr404(params.id); if (!b) return { status: 404, body: { error: 'unknown business' } };
    return { body: { ...publicFacts(b), live: live.info() } };
  });
  route('POST', '/api/businesses/custom', ({ body }) => {
    const name = String(body.name || '').trim().slice(0, 80);
    if (name.length < 2) return { status: 400, body: { error: 'Business name is required (at least 2 characters).' } };
    const kind = body.kind === 'contractor' ? 'contractor' : 'restaurant';
    const rawSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'demo';
    const id = `custom-${rawSlug}`;
    const clean = (v, max = 300) => { const s = String(v || '').trim().slice(0, max); return s || 'TBD'; };
    const orderUrl = String(body.order_url || '').trim().slice(0, 240);
    if (orderUrl && !/^https?:\/\//i.test(orderUrl)) {
      return { status: 400, body: { error: 'order_url must start with http:// or https://' } };
    }
    const profile = {
      id,
      kind,
      name,
      _custom: true,
      languages: kind === 'restaurant' ? ['en', 'es'] : ['en'],
      _source: 'Local-only walk-in demo profile (stored in gitignored demo/var/). Never committed to git.',
      city: clean(body.city, 120),
      address: clean(body.address, 200),
      service_area: 'TBD',
      services: clean(body.services, 240),
      menu_highlights: clean(body.menu_highlights, 400),
      specials: clean(body.specials, 300),
      good_to_know: clean(body.good_to_know, 800),
      parking: clean(body.parking, 200),
      order_url: orderUrl || 'TBD',
      prices: 'TBD',
      hours: clean(body.hours, 200),
      site: { theme: ['green', 'brick', 'navy', 'plum', 'charcoal', 'teal'].includes(body.theme) ? body.theme : 'brick' },
      calendar: {
        demo_placeholder: true,
        _note: 'Local walk-in demo profile calendar.',
        timezone: 'America/New_York',
        open_days: kind === 'restaurant' ? [2, 3, 4, 5, 6, 0] : [1, 2, 3, 4, 5],
        open_time: kind === 'restaurant' ? '11:00' : '08:00',
        close_time: kind === 'restaurant' ? '21:00' : '17:00',
        estimate_visit_minutes: 60,
      },
      followup: { demo_placeholder: true, days_after_estimate: 3 },
    };
    if (customBusinessesDir) {
      fs.mkdirSync(customBusinessesDir, { recursive: true });
      const file = path.join(customBusinessesDir, `${id}.json`);
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(profile, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, file);
    }
    businesses[id] = profile;
    seedBusyBlocks(db, profile, clock.now());
    log({ business_id: id, actor: 'presenter', action: 'custom_demo_created', decision: 'ok', detail: `${kind}: ${name}` });
    return {
      status: 201,
      body: { id, name, kind, site_url: `/site.html?biz=${id}`, dashboard_url: `/dashboard.html?biz=${id}` },
    };
  });

  // ---------- conversations + consent gate ----------
  // Simulated caller ID: the fictional 301-555-01XX number that has gone longest without a call or an opt-out.
  const nextCallerPhone = () => {
    const used = new Map(all(db, 'SELECT caller_phone AS p, MAX(started_at) AS t FROM conversations WHERE caller_phone IS NOT NULL GROUP BY caller_phone').map((r) => [r.p, r.t]));
    for (const { phone } of all(db, 'SELECT phone FROM sms UNION SELECT phone FROM opt_outs')) if (!used.has(phone)) used.set(phone, 1);
    for (const { phone } of all(db, 'SELECT phone FROM opt_outs')) used.set(phone, Infinity);
    const pool = Array.from({ length: 100 }, (_, i) => `30155501${String((i + 20) % 100).padStart(2, '0')}`);
    return pool.reduce((best, p) => ((used.get(p) || 0) < (used.get(best) || 0) ? p : best));
  };
  route('POST', '/api/conversations', ({ body }) => {
    const b = bizOr404(body.business_id); if (!b) return { status: 404, body: { error: 'unknown business' } };
    const channel = body.channel === 'chat' ? 'chat' : 'voice';
    const id = crypto.randomUUID();
    const caller_phone = channel === 'voice' ? nextCallerPhone() : null;
    run(db, 'INSERT INTO conversations(id,business_id,channel,started_at,caller_phone) VALUES(?,?,?,?,?)', id, b.id, channel, clock.now(), caller_phone);
    return { status: 201, body: { id, channel, business_id: b.id, caller_phone, caller_display: formatPhone(caller_phone), notice: CONSENT_NOTICE[channel](b.name) } };
  });
  route('POST', '/api/conversations/:id/consent', ({ params, body }) => {
    const conv = get(db, 'SELECT * FROM conversations WHERE id=?', params.id);
    if (!conv) return { status: 404, body: { error: 'conversation_not_found' } };
    if (conv.status !== 'awaiting_consent') return { status: 409, body: { error: `consent already answered (${conv.status})` } };
    const decision = body.decision === 'yes' ? 'yes' : body.decision === 'no' ? 'no' : null;
    if (!decision) return { status: 400, body: { error: 'decision must be yes or no' } };
    const method = ['button', 'voice', 'keypad', 'hangup'].includes(body.method) ? body.method : 'button';
    const b = conversationBiz(conv);
    const notice = CONSENT_NOTICE[conv.channel](b.name);
    run(db, 'INSERT INTO consents(conversation_id,business_id,channel,decision,method,notice_text,at) VALUES(?,?,?,?,?,?,?)', conv.id, b.id, conv.channel, decision, method, notice, clock.now());
    log({ business_id: b.id, actor: 'caller', action: 'consent', decision, reason: `via ${method}`, ref: `conversation:${conv.id}` });
    if (decision === 'no') {
      run(db, "UPDATE conversations SET status='message_only' WHERE id=?", conv.id);
      return { body: { decision, next: 'message_only', message: 'No AI processing. You can leave a typed message for a person.' } };
    }
    run(db, "UPDATE conversations SET status='active' WHERE id=?", conv.id);
    const g = greeting(b, conv.channel);
    run(db, "INSERT INTO transcript(conversation_id,role,text,source,at) VALUES(?,'assistant',?,NULL,?)", conv.id, g, clock.now());
    run(db, 'UPDATE conversations SET llm_messages=? WHERE id=?', JSON.stringify([{ role: 'assistant', content: g }]), conv.id);
    return { body: { decision, next: 'conversation', greeting: g } };
  });
  // Message-only path: a typed message to a person. Never touches the LLM.
  route('POST', '/api/conversations/:id/message', ({ params, body }) => {
    const conv = get(db, 'SELECT * FROM conversations WHERE id=?', params.id);
    if (!conv) return { status: 404, body: { error: 'conversation_not_found' } };
    const msg = String(body.message || '').trim().slice(0, 1000);
    if (!msg) return { status: 400, body: { error: 'message required' } };
    let phone = null;
    if (body.callback_phone) { const ph = checkPhone(body.callback_phone); if (!ph.ok) return { status: 400, body: { error: ph.error } }; phone = ph.phone; }
    run(db, "INSERT INTO messages_for_person(business_id,conversation_id,kind,name,callback_phone,body,ai_processed,at) VALUES(?,?,'message',?,?,?,0,?)",
      conv.business_id, conv.id, String(body.name || '').trim().slice(0, 80) || null, phone, msg, clock.now());
    run(db, "UPDATE conversations SET status='ended', ended_at=?, summary=COALESCE(summary,'Left a message for a person (no AI processing).') WHERE id=?", clock.now(), conv.id);
    log({ business_id: conv.business_id, actor: 'caller', action: 'message_for_person', decision: 'stored', reason: 'no AI processing', phone, ref: `conversation:${conv.id}` });
    return { status: 201, body: { ok: true } };
  });
  route('POST', '/api/turn', async ({ body }) => {
    const conv = get(db, 'SELECT * FROM conversations WHERE id=?', String(body.conversation_id || ''));
    if (!conv) return { status: 404, body: { error: 'conversation_not_found' } };
    const preferredLang = body.lang === 'es' ? 'es' : body.lang === 'en' ? 'en' : null;
    return runTurn({ db, biz: conversationBiz(conv), convId: conv.id, text: body.text, source: body.source === 'stt' ? 'stt' : 'typed', preferredLang, llm, clock, gate, logger });
  });
  route('POST', '/api/conversations/:id/hangup', ({ params }) => {
    const conv = get(db, 'SELECT * FROM conversations WHERE id=?', params.id);
    if (!conv) return { status: 404, body: { error: 'conversation_not_found' } };
    if (conv.status !== 'ended') run(db, "UPDATE conversations SET status='ended', ended_at=? WHERE id=?", clock.now(), conv.id);
    return { body: { ok: true } };
  });
  route('GET', '/api/conversations/:id', ({ params }) => {
    const conv = get(db, 'SELECT id,business_id,channel,started_at,ended_at,status,life_safety,summary FROM conversations WHERE id=?', params.id);
    if (!conv) return { status: 404, body: { error: 'conversation_not_found' } };
    return { body: { ...conv, transcript: transcriptOf(db, conv.id), consent: all(db, 'SELECT decision,method,notice_text,at FROM consents WHERE conversation_id=?', conv.id) } };
  });

  // ---------- dashboard ----------
  route('GET', '/api/dashboard/:biz', ({ params }) => {
    const b = bizOr404(params.biz); if (!b) return { status: 404, body: { error: 'unknown business' } };
    const now = clock.now();
    const tz = b.calendar.timezone;
    const jobs = listJobs(db, b.id).map((j) => ({ ...j, slot_label: formatSlot(j.slot_start, tz), phone_display: formatPhone(j.callback_phone),
      summary: get(db, 'SELECT summary FROM conversations WHERE id=?', j.conversation_id)?.summary || null,
      channel: get(db, 'SELECT channel FROM conversations WHERE id=?', j.conversation_id)?.channel || null }));
    const conversations = all(db, `SELECT c.id,c.channel,c.started_at,c.ended_at,c.status,c.life_safety,c.summary,c.lang,c.caller_phone,
      (SELECT decision FROM consents WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1) AS consent
      FROM conversations c WHERE business_id=? ORDER BY started_at DESC LIMIT 50`, b.id);
    return { body: {
      business: publicFacts(b), llm: llmInfo, live: live.info(), now, now_label: formatSlot(now, tz), clock_offset_ms: clock.offset(),
      jobs, conversations,
      drafts: all(db, 'SELECT * FROM drafts WHERE business_id=? ORDER BY id DESC', b.id).map((d) => ({ ...d, phone_display: formatPhone(d.to_phone) })),
      tasks: all(db, 'SELECT * FROM messages_for_person WHERE business_id=? ORDER BY id DESC', b.id).map((m) => ({ ...m, phone_display: formatPhone(m.callback_phone) })),
      audit: all(db, 'SELECT * FROM audit WHERE business_id=? OR business_id IS NULL ORDER BY id DESC LIMIT 300', b.id),
      consents: all(db, 'SELECT * FROM consents WHERE business_id=? ORDER BY id DESC', b.id),
      outbound: all(db, 'SELECT * FROM outbound WHERE business_id=? ORDER BY id DESC', b.id),
      inbound: all(db, "SELECT * FROM sms WHERE business_id=? AND direction='in' ORDER BY id DESC", b.id),
      opt_outs: all(db, 'SELECT * FROM opt_outs WHERE business_id=?', b.id),
      calendar: weekView(db, b, now, 7),
    } };
  });
  route('POST', '/api/jobs/:id/estimate-sent', ({ params, body }) => {
    const job = get(db, 'SELECT * FROM jobs WHERE id=?', Number(params.id));
    if (!job) return { status: 404, body: { error: 'job_not_found' } };
    const name = String(body.actor_name || '').trim() || 'contractor';
    run(db, "UPDATE jobs SET status='estimate_sent', estimate_sent_at=? WHERE id=?", clock.now(), job.id);
    log({ business_id: job.business_id, actor: `human:${name}`, action: 'estimate_marked_sent', decision: 'ok', phone: job.callback_phone, ref: `job:${job.id}` });
    return { body: { ok: true } };
  });
  route('POST', '/api/jobs/:id/draft-followup', async ({ params }) => {
    const job = get(db, 'SELECT * FROM jobs WHERE id=?', Number(params.id));
    if (!job) return { status: 404, body: { error: 'job_not_found' } };
    const draft = await draftFollowup({ db, biz: businesses[job.business_id], job, llm, clock });
    return { status: 201, body: { draft } };
  });
  route('POST', '/api/drafts/:id/approve', ({ params, body }) => approveDraft({ db, gate, clock, draftId: Number(params.id), approverName: body.approver_name, body: body.body }));
  route('POST', '/api/requests/:id/respond', ({ params, body }) => respondToReservation({ db, gate, clock, businesses, id: Number(params.id), decision: body.decision, approverName: body.approver_name }));
  route('POST', '/api/drafts/:id/reject', ({ params, body }) => rejectDraft({ db, clock, draftId: Number(params.id), approverName: body.approver_name }));

  // ---------- demo clock ----------
  const afterClockChange = async () => ({ released: gate.processHeld(), drafted: await scanDueFollowups({ db, businesses, llm, clock }) });
  route('GET', '/api/clock', () => ({ body: { now: clock.now(), offset_ms: clock.offset() } }));
  route('POST', '/api/clock/advance', async ({ body }) => {
    const days = Math.max(0, Math.min(60, Number(body.days) || 0));
    const hours = Math.max(0, Math.min(48, Number(body.hours) || 0));
    if (!days && !hours) return { status: 400, body: { error: 'days or hours required' } };
    clock.advance((days * 24 + hours) * 3600 * 1000);
    log({ actor: 'presenter', action: 'demo_clock_skip', decision: 'ok', reason: `skipped ahead ${days} day(s) ${hours} hour(s)` });
    return { body: { now: clock.now(), ...(await afterClockChange()) } };
  });
  route('POST', '/api/clock/set-time', async ({ body }) => {
    if (!/^\d{1,2}:\d{2}$/.test(String(body.time || ''))) return { status: 400, body: { error: 'time must be HH:MM' } };
    clock.setTimeOfDay(body.time);
    log({ actor: 'presenter', action: 'demo_clock_set_time', decision: 'ok', reason: `jumped to next ${body.time}` });
    return { body: { now: clock.now(), ...(await afterClockChange()) } };
  });
  route('POST', '/api/clock/reset', () => { clock.reset(); log({ actor: 'presenter', action: 'demo_clock_reset', decision: 'ok' }); return { body: { now: clock.now() } }; });

  // ---------- simulated homeowner phone ----------
  route('GET', '/api/phone', ({ query }) => { // most recent first; ?biz= narrows it to one business
    const biz = query.get('biz') || null;
    const phones = all(db, `SELECT phone, MAX(at) AS last FROM (SELECT phone, business_id, at FROM sms UNION ALL SELECT callback_phone, business_id, created_at FROM jobs)
      WHERE ? IS NULL OR business_id=? GROUP BY phone ORDER BY last DESC`, biz, biz);
    const nameOf = (p) => get(db, 'SELECT name FROM (SELECT name, created_at AS at FROM jobs WHERE callback_phone=? UNION ALL SELECT name, at FROM messages_for_person WHERE callback_phone=?) WHERE name IS NOT NULL ORDER BY at DESC LIMIT 1', p, p)?.name || null;
    return { body: phones.map(({ phone }) => ({ phone, display: formatPhone(phone), name: nameOf(phone) })) };
  });
  route('GET', '/api/phone/:phone', ({ params }) => {
    const p = normalizePhone(decodeURIComponent(params.phone)); if (!p) return { status: 400, body: { error: 'bad phone' } };
    const threads = Object.values(businesses).map((b) => ({
      business_id: b.id, business_name: b.name,
      opted_out: Boolean(get(db, 'SELECT 1 AS x FROM opt_outs WHERE business_id=? AND phone=?', b.id, p)),
      messages: all(db, 'SELECT id,direction,body,at FROM sms WHERE business_id=? AND phone=? ORDER BY id', b.id, p),
    })).filter((t) => t.messages.length || t.opted_out);
    return { body: { phone: p, display: formatPhone(p), threads } };
  });
  route('POST', '/api/sms/inbound', ({ body }) => {
    const b = bizOr404(body.business_id); if (!b) return { status: 404, body: { error: 'unknown business' } };
    const ph = checkPhone(body.phone); if (!ph.ok) return { status: 400, body: { error: ph.error } };
    const text = String(body.body || '').trim().slice(0, 500); if (!text) return { status: 400, body: { error: 'empty' } };
    return { body: gate.inbound({ business_id: b.id, phone: ph.phone, body: text }) };
  });

  // ---------- sample day + reset (for re-takes) ----------
  route('POST', '/api/admin/sample', ({ body }) => ({ body: { ok: true, loaded: sampleDay(businesses[body.business_id] ? [body.business_id] : undefined) } }));
  route('POST', '/api/admin/reset', ({ body }) => {
    live.closeAll();
    for (const t of ['conversations', 'consents', 'transcript', 'jobs', 'busy_blocks', 'messages_for_person', 'drafts', 'outbound', 'sms', 'opt_outs', 'audit', 'settings']) run(db, `DELETE FROM ${t}`);
    for (const b of Object.values(businesses)) seedBusyBlocks(db, b, clock.now());
    if (body.sample) sampleDay();
    return { body: { ok: true } };
  });

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) {
        const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
        if (!r) return send(res, 404, { error: 'not found' });
        const m = url.pathname.match(r.re);
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        const body = req.method === 'POST' ? await readJson(req) : {};
        const out = await r.handler({ params, body, query: url.searchParams });
        return send(res, out.status || 200, out.body);
      }
      return serveStatic(publicDir, url.pathname, res);
    } catch (e) {
      if (e.statusCode) return send(res, e.statusCode, { error: e.message });
      logger.error?.(`[http] ${req.method} ${url.pathname}: ${e.message}`);
      return send(res, 500, { error: 'internal error' });
    }
  }

  const server = http.createServer(handle);
  server.on('upgrade', live.upgrade);
  let timer = null;
  return {
    server, db, clock, gate, businesses, live, sampleDay,
    startBackground(ms = 10000) {
      timer = setInterval(() => { afterClockChange().catch((e) => logger.error?.(`[bg] ${e.message}`)); }, ms);
      timer.unref();
    },
    close() { if (timer) clearInterval(timer); live.closeAll(); return new Promise((r) => server.close(() => { db.close(); r(); })); },
  };
}

function publicFacts(b) {
  const { known, tbd } = factsSummary(b);
  return {
    id: b.id, name: b.name, kind: b.kind || 'contractor', languages: b.languages || ['en'],
    custom: Boolean(b._custom), site: b.site || null, known, tbd, calendar_tz: b.calendar.timezone,
    fields: fieldsForBiz(b).map((f) => ({ field: f, value: b[f] ?? 'TBD', tbd: b[f] === undefined || isTbd(b[f]), note: f === 'address' ? b._address_note || null : null })),
    placeholders: [
      { field: 'calendar', demo_placeholder: Boolean(b.calendar?.demo_placeholder), value: `${dayNames(b.calendar.open_days)} ${b.calendar.open_time}-${b.calendar.close_time}, ${b.calendar.estimate_visit_minutes}-min estimate visits (${b.calendar.timezone})`, note: b.calendar?._note },
      { field: 'follow-up timing', demo_placeholder: Boolean(b.followup?.demo_placeholder), value: `${b.followup?.days_after_estimate ?? 3} days after estimate sent`, note: b.followup?._note },
    ],
  };
}
const dayNames = (ds) => ds.map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join('/');

function send(res, status, body) {
  const data = JSON.stringify(body ?? {});
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(data);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 64 * 1024) { reject(Object.assign(new Error('body too large'), { statusCode: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(Object.assign(new Error('invalid JSON'), { statusCode: 400 })); }
    });
    req.on('error', reject);
  });
}

function serveStatic(root, pathname, res) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(root, rel);
  if (!file.startsWith(path.resolve(root) + path.sep)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}
