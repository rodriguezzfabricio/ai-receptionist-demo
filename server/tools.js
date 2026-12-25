// LLM tools. Every input is validated server-side; the model cannot book outside the
// calendar, double-book, book a life-safety call, auto-confirm paper restaurant reservations,
// or use a non-fictional phone number.
import { get, run } from './db.js';
import { findAvailable, validateSlot } from './calendar.js';
import { checkPhone, formatPhone } from './phone.js';
import { formatSlot, formatShort } from './time.js';
import { audit } from './gate.js';

export const TOOL_DEFS = [
  { type: 'function', function: {
    name: 'check_availability',
    description: 'Find open estimate-visit times on the business calendar. Always call this before offering or booking any time.',
    parameters: { type: 'object', properties: {
      preferred_date: { type: 'string', description: 'Earliest date the caller wants, YYYY-MM-DD in the business time zone. Omit for the soonest times.' },
      part_of_day: { type: 'string', enum: ['morning', 'afternoon', 'any'], description: 'Caller preference.' },
    }, required: [] } } },
  { type: 'function', function: {
    name: 'book_estimate',
    description: 'Book an estimate visit in a slot returned by check_availability. Only after collecting every field and the caller agreed to the time.',
    parameters: { type: 'object', properties: {
      name: { type: 'string', description: "Caller's full name" },
      callback_phone: { type: 'string', description: 'Callback number (demo: fictional 555-01XX numbers only)' },
      service_address: { type: 'string', description: 'Address where the work is' },
      job_type: { type: 'string', description: 'Short job type, e.g. "Deck repair"' },
      description: { type: 'string', description: 'One or two sentences describing the problem' },
      preferred_window: { type: 'string', description: "Caller's stated preference, e.g. 'Tuesday morning'" },
      slot_id: { type: 'string', description: 'slot_id exactly as returned by check_availability' },
    }, required: ['name', 'callback_phone', 'service_address', 'job_type', 'description', 'preferred_window', 'slot_id'] } } },
  { type: 'function', function: {
    name: 'take_message',
    description: 'Take a message for the team when the caller does not want to book.',
    parameters: { type: 'object', properties: {
      name: { type: 'string' }, callback_phone: { type: 'string' }, message: { type: 'string' },
    }, required: ['name', 'callback_phone', 'message'] } } },
  { type: 'function', function: {
    name: 'request_callback',
    description: 'Create a callback task for the owner: caller asked for a person, or a life-safety/emergency situation (urgent=true).',
    parameters: { type: 'object', properties: {
      name: { type: 'string' }, callback_phone: { type: 'string' }, reason: { type: 'string' }, urgent: { type: 'boolean' },
    }, required: ['name', 'callback_phone', 'reason', 'urgent'] } } },
  { type: 'function', function: {
    name: 'end_call',
    description: 'End the conversation when the caller is done. Give a 1-2 sentence summary for the business.',
    parameters: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] } } },
];

export const RESTAURANT_TOOL_DEFS = [
  { type: 'function', function: {
    name: 'send_order_link',
    description: 'Text the restaurant online ordering link (e.g. Toast) to the caller via simulated SMS.',
    parameters: { type: 'object', properties: {
      callback_phone: { type: 'string', description: 'Caller phone number (demo: fictional 555-01XX only)' },
      language: { type: 'string', enum: ['en', 'es'] },
    }, required: ['callback_phone'] } } },
  { type: 'function', function: {
    name: 'request_reservation',
    description: 'Send a table reservation REQUEST to the host stand (never auto-confirms paper books).',
    parameters: { type: 'object', properties: {
      name: { type: 'string' },
      callback_phone: { type: 'string', description: 'Caller phone number (demo: fictional 555-01XX only)' },
      party_size: { type: 'integer', description: 'Number of guests (1-20)' },
      requested_time: { type: 'string', description: 'Day and time requested, e.g. Friday 7:00 PM' },
      notes: { type: 'string', description: 'Optional dietary or seating notes' },
      language: { type: 'string', enum: ['en', 'es'] },
    }, required: ['name', 'callback_phone', 'party_size', 'requested_time'] } } },
  TOOL_DEFS[2], // take_message
  TOOL_DEFS[3], // request_callback
  TOOL_DEFS[4], // end_call
];

export const toolDefsForBiz = (biz) => (biz?.kind === 'restaurant' ? RESTAURANT_TOOL_DEFS : TOOL_DEFS);

const ES_TIME = { monday: 'lunes', tuesday: 'martes', wednesday: 'miércoles', thursday: 'jueves', friday: 'viernes', saturday: 'sábado', sunday: 'domingo',
  today: 'hoy', tonight: 'esta noche', tomorrow: 'mañana', at: 'a las', noon: 'mediodía', january: 'enero', february: 'febrero', march: 'marzo', april: 'abril', may: 'mayo', june: 'junio',
  july: 'julio', august: 'agosto', september: 'septiembre', october: 'octubre', november: 'noviembre', december: 'diciembre' };
export const timeInSpanish = (s) => String(s).replace(/[a-z]+/gi, (w) => ES_TIME[w.toLowerCase()] || w);

const str = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function makeToolRunner({ db, biz, conv, clock, gate }) {
  const now = () => clock.now();
  const tz = biz.calendar.timezone;
  const log = (row) => audit(db, { business_id: biz.id, actor: 'ai', ref: `conversation:${conv.id}`, ...row }, now());

  const tools = {
    check_availability(a) {
      const part = ['morning', 'afternoon', 'any'].includes(a.part_of_day) ? a.part_of_day : 'any';
      const slots = findAvailable(db, biz, now(), { preferred_date: str(a.preferred_date, 10), part_of_day: part, limit: 3 });
      return { ok: true, calendar_note: 'Demo placeholder calendar', slots };
    },
    book_estimate(a) {
      const c = get(db, 'SELECT life_safety FROM conversations WHERE id=?', conv.id);
      if (c?.life_safety) return { ok: false, error: 'Life-safety situation: do not book. Tell the caller to get safe and call 911 or the utility, and offer an urgent owner callback (request_callback).' };
      const fields = ['name', 'callback_phone', 'service_address', 'job_type', 'description', 'preferred_window', 'slot_id'];
      const missing = fields.filter((f) => !str(a[f]));
      if (missing.length) return { ok: false, error: `Missing: ${missing.join(', ')}. Ask the caller.` };
      const ph = checkPhone(a.callback_phone);
      if (!ph.ok) return { ok: false, error: ph.error };
      const slot = validateSlot(db, biz, now(), str(a.slot_id, 40));
      if (!slot.ok) return { ok: false, error: slot.error };
      const jobId = Number(run(db, `INSERT INTO jobs(business_id,conversation_id,name,callback_phone,service_address,job_type,description,preferred_window,slot_start,slot_end,status,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,'booked',?)`, biz.id, conv.id, str(a.name, 80), ph.phone, str(a.service_address, 160), str(a.job_type, 80),
        str(a.description, 500), str(a.preferred_window, 80), slot.start, slot.end, now()).lastInsertRowid);
      log({ action: 'booking_created', decision: 'ok', phone: ph.phone, detail: `Job ${jobId}: ${str(a.job_type)} on ${formatSlot(slot.start, tz)}` });
      const body = `${biz.name}: your estimate visit is booked for ${formatShort(slot.start, tz)} at ${str(a.service_address, 160)}. Reply STOP to opt out.`;
      const sent = gate.send({ business_id: biz.id, to_phone: ph.phone, body, kind: 'transactional', job_id: jobId, actor: 'system:booking' });
      const text_confirmation = sent.status === 'delivered' ? 'sent'
        : sent.status === 'held' ? 'held for quiet hours; it will arrive after 8 AM' : `not sent (${sent.reason})`;
      return { ok: true, job_id: jobId, slot_label: formatSlot(slot.start, tz), name: str(a.name, 80), callback_phone: formatPhone(ph.phone),
        service_address: str(a.service_address, 160), job_type: str(a.job_type, 80), text_confirmation };
    },
    send_order_link(a) {
      const c = get(db, 'SELECT life_safety FROM conversations WHERE id=?', conv.id);
      if (c?.life_safety) return { ok: false, error: 'Life-safety situation: do not send order links.' };
      if (!biz.order_url || String(biz.order_url).toUpperCase() === 'TBD') {
        return { ok: false, error: 'Online ordering link is TBD for this business.' };
      }
      const ph = checkPhone(a.callback_phone);
      if (!ph.ok) return { ok: false, error: ph.error };
      const es = a.language === 'es';
      const body = es
        ? `${biz.name}: ordena en línea aquí: ${biz.order_url} — Responde STOP para cancelar.`
        : `${biz.name}: order online here: ${biz.order_url} — Reply STOP to opt out.`;
      const sent = gate.send({ business_id: biz.id, to_phone: ph.phone, body, kind: 'transactional', conversation_id: conv.id, actor: 'system:order_link' });
      log({ action: 'order_link_requested', decision: sent.status, phone: ph.phone, detail: biz.order_url });
      const text_status = sent.status === 'delivered' ? 'sent'
        : sent.status === 'held' ? 'held for quiet hours; arrives after 8 AM' : `blocked (${sent.reason})`;
      return { ok: sent.status !== 'blocked', status: sent.status, text_status, order_url: biz.order_url, callback_phone: formatPhone(ph.phone), language: es ? 'es' : 'en' };
    },
    request_reservation(a) {
      const c = get(db, 'SELECT life_safety FROM conversations WHERE id=?', conv.id);
      if (c?.life_safety) return { ok: false, error: 'Life-safety situation: do not queue reservations.' };
      const name = str(a.name, 80);
      const requestedTime = str(a.requested_time, 120);
      const rawParty = Number(a.party_size);
      const partySize = Number.isInteger(rawParty) && rawParty >= 1 && rawParty <= 20 ? rawParty : 0;
      if (!name || !requestedTime || !partySize) {
        return { ok: false, error: 'Missing or invalid name, party_size (must be an integer 1-20), or requested_time.' };
      }
      const ph = checkPhone(a.callback_phone);
      if (!ph.ok) return { ok: false, error: ph.error };
      const es = a.language === 'es';
      const notes = str(a.notes, 200);
      const detail = `Table REQUEST (pending host confirmation): party of ${partySize} for ${requestedTime}${notes ? ` (${notes})` : ''}`;
      const reqId = Number(run(
        db,
        "INSERT INTO messages_for_person(business_id,conversation_id,kind,name,callback_phone,body,urgent,ai_processed,at,party_size,requested_time,lang) VALUES(?,?,'reservation_request',?,?,?,0,1,?,?,?,?)",
        biz.id, conv.id, name, ph.phone, detail, now(), partySize, requestedTime, es ? 'es' : 'en',
      ).lastInsertRowid);
      log({ action: 'reservation_requested', decision: 'queued_host_stand', phone: ph.phone, detail: `Req #${reqId}: ${detail}` });
      const smsBody = es
        ? `${biz.name}: recibimos tu SOLICITUD de mesa para ${partySize} (${timeInSpanish(requestedTime)}). El anfitrión te confirmará por mensaje. Responde STOP para cancelar.`
        : `${biz.name}: we sent your table REQUEST for ${partySize} (${requestedTime}) to the host stand. Not confirmed until the host replies. Reply STOP to opt out.`;
      const sent = gate.send({ business_id: biz.id, to_phone: ph.phone, body: smsBody, kind: 'transactional', conversation_id: conv.id, actor: 'system:reservation_request' });
      const text_confirmation = sent.status === 'delivered' ? 'sent'
        : sent.status === 'held' ? 'held for quiet hours; arrives after 8 AM' : `not sent (${sent.reason})`;
      return {
        ok: true, request_id: reqId, status: 'pending_host_confirmation', confirmed: false,
        name, party_size: partySize, requested_time: requestedTime,
        callback_phone: formatPhone(ph.phone), text_confirmation, language: es ? 'es' : 'en',
      };
    },
    take_message(a) {
      const ph = checkPhone(a.callback_phone);
      if (!ph.ok) return { ok: false, error: ph.error };
      if (!str(a.message)) return { ok: false, error: 'Missing message' };
      run(db, "INSERT INTO messages_for_person(business_id,conversation_id,kind,name,callback_phone,body,ai_processed,at) VALUES(?,?,'message',?,?,?,1,?)",
        biz.id, conv.id, str(a.name, 80), ph.phone, str(a.message, 1000), now());
      log({ action: 'message_taken', decision: 'ok', phone: ph.phone });
      return { ok: true };
    },
    request_callback(a) {
      const ph = checkPhone(a.callback_phone);
      if (!ph.ok) return { ok: false, error: ph.error };
      const c = get(db, 'SELECT life_safety FROM conversations WHERE id=?', conv.id);
      const urgent = Boolean(a.urgent) || Boolean(c?.life_safety);
      run(db, "INSERT INTO messages_for_person(business_id,conversation_id,kind,name,callback_phone,body,urgent,ai_processed,at) VALUES(?,?,'callback',?,?,?,?,1,?)",
        biz.id, conv.id, str(a.name, 80) || 'Unknown caller', ph.phone, str(a.reason, 500) || 'Caller asked for a callback', urgent ? 1 : 0, now());
      log({ action: 'callback_task_created', decision: urgent ? 'urgent' : 'normal', phone: ph.phone, reason: str(a.reason, 200) });
      return { ok: true, urgent, callback_phone: formatPhone(ph.phone) };
    },
    end_call(a) {
      run(db, "UPDATE conversations SET status='ended', ended_at=?, summary=? WHERE id=?", now(), str(a.summary, 600) || null, conv.id);
      return { ok: true };
    },
  };

  return async function runTool(name, rawArgs) {
    let args = {};
    try { args = rawArgs ? JSON.parse(rawArgs) : {}; } catch { return { ok: false, error: 'Arguments were not valid JSON' }; }
    if (!tools[name]) return { ok: false, error: `Unknown tool ${name}` };
    // Voice calls carry a (fictional) caller ID, like a real phone line, so the caller never has to say a number.
    if (args && !str(args.callback_phone) && conv.caller_phone) args.callback_phone = conv.caller_phone;
    try { return tools[name](args || {}); } catch (e) { return { ok: false, error: `Tool failed: ${e.message}` }; }
  };
}
