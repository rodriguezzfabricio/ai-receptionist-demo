// "Sample day": believable synthetic history so the dashboard does not start empty. Fictional 555-01XX numbers only.
// Rows are written directly with past times, so nothing here goes through (or weakens) the live outbound gate.
import { get, run } from './db.js';
import { audit } from './gate.js';
import { isTbd } from './facts.js';
import { zonedParts, zonedToUtc, addDays, formatShort } from './time.js';
import { findAvailable } from './calendar.js';

const MIN = 60000;
const known = (b, f) => (b[f] && !isTbd(b[f]) ? b[f] : null);

export function loadSampleDay({ db, biz, clock, notice }) {
  if (get(db, 'SELECT id FROM conversations WHERE id=?', `sample-${biz.id}-1`)) return false;
  const now = clock.now(), tz = biz.calendar.timezone;
  const at = (daysAgo, h, m) => { const [y, mo, d] = addDays(zonedParts(now, tz).date, -daysAgo).split('-').map(Number); return zonedToUtc(y, mo, d, h, m, tz); };
  let n = 0;
  const talk = ({ t, channel = 'voice', lang = 'en', summary, phone, lines, safety = 0 }) => {
    const id = `sample-${biz.id}-${++n}`, end = t + (lines.length * 9 + 14) * 1000;
    run(db, "INSERT INTO conversations(id,business_id,channel,started_at,ended_at,status,life_safety,summary,caller_phone,lang) VALUES(?,?,?,?,?,'ended',?,?,?,?)", id, biz.id, channel, t, end, safety, summary, phone, lang);
    run(db, "INSERT INTO consents(conversation_id,business_id,channel,decision,method,notice_text,at) VALUES(?,?,?,'yes','button',?,?)", id, biz.id, channel, notice[channel](biz.name), t);
    audit(db, { business_id: biz.id, actor: 'caller', action: 'consent', decision: 'yes', reason: 'via button', ref: `conversation:${id}` }, t);
    lines.forEach(([role, text], i) => run(db, 'INSERT INTO transcript(conversation_id,role,text,source,at) VALUES(?,?,?,?,?)', id, { c: 'caller', a: 'assistant', e: 'event' }[role], text, role === 'c' ? 'stt' : null, t + (i + 1) * 9000));
    return { id, end };
  };
  const text = ({ t, phone, body, conv, by = null }) => {
    const kind = by ? 'followup' : 'transactional';
    const o = Number(run(db, "INSERT INTO outbound(business_id,to_phone,kind,body,conversation_id,approved_by,status,created_at) VALUES(?,?,?,?,?,?,'delivered',?)", biz.id, phone, kind, body, conv, by, t).lastInsertRowid);
    const a = audit(db, { business_id: biz.id, actor: by ? `human:${by}` : 'system:sample', action: `send_${kind}`, decision: 'allowed', reason: by ? `approved by ${by}` : 'caller asked for this text', phone, ref: `outbound:${o}`, detail: body }, t);
    run(db, "INSERT INTO sms(business_id,phone,direction,body,audit_id,outbound_id,at) VALUES(?,?,'out',?,?,?,?)", biz.id, phone, body, a, o, t);
  };
  const person = (row) => run(db, `INSERT INTO messages_for_person(business_id,conversation_id,kind,name,callback_phone,body,urgent,ai_processed,status,at,party_size,requested_time,lang,responded_by,response_result) VALUES(?,?,?,?,?,?,?,1,?,?,?,?,?,?,?)`,
    biz.id, row.conv, row.kind, row.name, row.phone, row.body, row.urgent ? 1 : 0, row.status || 'open', row.t, row.party ?? null, row.when ?? null, row.lang || 'en', row.by ?? null, row.result ?? null);

  if (biz.kind === 'restaurant') restaurant(); else contractor();
  return true;

  function restaurant() {
    const hours = known(biz, 'hours'), menu = known(biz, 'menu_highlights'), link = known(biz, 'order_url'), hi = ['a', `Thanks for calling ${biz.name}. I'm the AI assistant. How can I help you today? Si prefiere español, solo dígame.`];
    let c = talk({ t: at(1, 12, 41), phone: '3015550103', summary: hours ? 'Asked about opening hours.' : 'Asked about opening hours. The team will confirm.', lines: [hi, ['c', 'Hi, what are your hours this week?'], ['a', hours ? `We're open ${hours}.` : 'I do not have confirmed hours yet, but the team will confirm.'], ['c', 'Perfect, thank you.'], ['a', 'You are welcome. Have a great day!']] });
    const t2 = at(1, 18, 16);
    c = talk({ t: t2, phone: '3015550104', summary: 'Asked for a table for 2 under Marcus Bell, Friday at 8:00 PM.', lines: [hi, ['c', 'Can I get a table for two on Friday at eight?'], ['a', 'I can send that request to the host stand. What name should I put it under?'], ['c', 'Marcus Bell.'], ['e', 'request_reservation: ok'], ['a', 'Done. The host will confirm by text.']] });
    person({ t: c.end, conv: c.id, kind: 'reservation_request', name: 'Marcus Bell', phone: '3015550104', body: 'Table request', party: 2, when: 'Friday 8:00 PM', status: 'confirmed', by: 'Rosa', result: 'text sent' });
    text({ t: c.end + MIN, phone: '3015550104', conv: c.id, body: `${biz.name}: we sent your table REQUEST for 2 (Friday 8:00 PM) to the host stand. Not confirmed until the host replies. Reply STOP to opt out.` });
    text({ t: c.end + 9 * MIN, phone: '3015550104', conv: c.id, by: 'Rosa', body: `${biz.name}: your table is confirmed! Party of 2, Friday 8:00 PM, under Marcus Bell. Reply STOP to opt out.` });
    if (link) {
      c = talk({ t: at(1, 19, 52), phone: '3015550105', lang: 'es', summary: 'Asked in Spanish for the online ordering link. It was texted.', lines: [hi, ['c', 'Hola, ¿puedo ordenar para llevar?'], ['a', 'Claro. Le mando el enlace para ordenar en línea a este número.'], ['e', 'send_order_link: ok'], ['c', 'Gracias, muy amable.'], ['a', '¡Con gusto! Que tenga buena noche.']] });
      text({ t: c.end, phone: '3015550105', conv: c.id, body: `${biz.name}: ordena en línea aquí: ${link} Responde STOP para cancelar.` });
      audit(db, { business_id: biz.id, actor: 'ai', action: 'order_link_requested', decision: 'delivered', phone: '3015550105', ref: `conversation:${c.id}`, detail: link }, c.end);
    }
    if (menu) talk({ t: now - 95 * MIN, channel: 'chat', phone: null, summary: 'Asked what is on the menu.', lines: [['a', `Hi, this is ${biz.name}'s AI assistant. How can I help?`], ['c', 'What do you recommend?'], ['a', `Our highlights include ${menu}.`]] });
    c = talk({ t: now - 42 * MIN, phone: '3015550106', lang: 'es', summary: 'Asked in Spanish for a table for 6 under María Torres, Saturday at 8:00 PM.', lines: [hi, ['c', 'Buenas, quiero una mesa para seis el sábado a las ocho.'], ['a', 'Con gusto. ¿A nombre de quién?'], ['c', 'María Torres.'], ['e', 'request_reservation: ok'], ['a', 'Listo, María. El anfitrión le confirmará por mensaje de texto.']] });
    person({ t: c.end, conv: c.id, kind: 'reservation_request', name: 'María Torres', phone: '3015550106', body: 'Table request', party: 6, when: 'Saturday 8:00 PM', lang: 'es' });
    text({ t: c.end, phone: '3015550106', conv: c.id, body: `${biz.name}: recibimos tu SOLICITUD de mesa para 6 (sábado 8:00 PM). El anfitrión te confirmará por mensaje. Responde STOP para cancelar.` });
  }

  function contractor() {
    const hi = ['a', `Thanks for calling ${biz.name}. I'm the AI assistant. How can I help you today?`];
    const book = ({ t, name, phone, address, type, problem, days, part, status = 'booked', sentAt = null }) => {
      const slot = sentAt ? null : findAvailable(db, biz, now + days * 86400000, { part_of_day: part, limit: 1 })[0];
      const past = [7, 6, 5, 4].map((d) => at(d, 14, 0)).find((x) => biz.calendar.open_days.includes(new Date(x).getUTCDay())); // 2 PM US time is the same UTC weekday
      const start = sentAt ? past : slot ? Date.parse(slot.slot_id) : null; if (!start) return;
      const when = formatShort(start, tz);
      const c = talk({ t, phone, summary: `${name} booked an estimate visit for ${type.toLowerCase()}, ${when}.`, lines: [hi, ['c', problem], ['a', 'I can set up an estimate visit. What name and address should I use?'], ['c', `${name}, ${address}.`], ['e', 'check_availability: ok'], ['a', `The next opening is ${when}. Does that work?`], ['c', 'Yes, that works.'], ['e', 'book_estimate: ok'], ['a', 'You are booked. You will get a text confirmation.']] });
      const job = Number(run(db, 'INSERT INTO jobs(business_id,conversation_id,name,callback_phone,service_address,job_type,description,preferred_window,slot_start,slot_end,status,created_at,estimate_sent_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
        biz.id, c.id, name, phone, address, type, problem, part ?? null, start, start + biz.calendar.estimate_visit_minutes * MIN, status, t, sentAt).lastInsertRowid);
      text({ t: c.end, phone, conv: c.id, body: `${biz.name}: your estimate visit is booked for ${when} at ${address}. Reply STOP to opt out.` });
      return { job, phone, name };
    };
    const old = book({ t: at(8, 10, 12), name: 'Priya Nair', phone: '3015550107', address: '88 Example Court', type: 'Kitchen repair', problem: 'A cabinet door came off and the frame is cracked.', status: 'estimate_sent', sentAt: at(3, 15, 30) });
    const body = `Hi Priya, this is ${biz.name} checking in on your kitchen repair estimate. Any questions? Reply STOP to opt out.`;
    run(db, "INSERT INTO drafts(business_id,job_id,to_phone,kind,body,original_body,status,created_at) VALUES(?,?,?,'followup',?,?,'pending',?)", biz.id, old.job, old.phone, body, body, now - 50 * MIN);
    audit(db, { business_id: biz.id, actor: 'ai', action: 'followup_drafted', decision: 'pending_approval', phone: old.phone, detail: body }, now - 50 * MIN);
    book({ t: at(1, 16, 20), name: 'Tom Alvarez', phone: '3015550108', address: '14 Sample Street', type: 'Fence repair', problem: 'Two fence posts are leaning after the storm.', days: 1, part: 'morning' });
    book({ t: at(1, 20, 47), name: 'Grace Kim', phone: '3015550109', address: '305 Example Drive', type: 'Drywall patch', problem: 'There is a hole in the hallway wall I need patched.', days: 2, part: 'afternoon' });
    const c = talk({ t: now - 38 * MIN, phone: '3015550110', summary: 'Wants to speak with a person about a change to an existing project.', lines: [hi, ['c', 'Can I talk to a real person about my project?'], ['a', 'Of course. I will ask someone to call you back. What name should I leave?'], ['c', 'Leo Grant.'], ['e', 'request_callback: ok'], ['a', 'Thanks, Leo. Someone will call you back at this number.']] });
    person({ t: c.end, conv: c.id, kind: 'callback', name: 'Leo Grant', phone: '3015550110', body: 'Wants to talk with a person about a change to an existing project.' });
  }
}
