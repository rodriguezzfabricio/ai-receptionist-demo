// The host answers a table request. The text goes out only with a named person's stamp, through the same gate.
import { get, run } from './db.js';
import { audit } from './gate.js';
import { timeInSpanish } from './tools.js';

export function respondToReservation({ db, gate, clock, businesses, id, decision, approverName }) {
  const t = get(db, "SELECT * FROM messages_for_person WHERE id=? AND kind='reservation_request'", id);
  if (!t) return { status: 404, body: { error: 'request_not_found' } };
  if (t.status !== 'open') return { status: 409, body: { error: `request is already ${t.status}` } };
  if (!['confirm', 'decline'].includes(decision)) return { status: 400, body: { error: 'decision must be confirm or decline' } };
  const name = String(approverName || '').trim().slice(0, 60);
  if (name.length < 2) return { status: 400, body: { error: 'approver_name_required', message: 'A named person must answer the request.' } };
  const biz = businesses[t.business_id];
  const yes = decision === 'confirm'; const es = t.lang === 'es';
  const party = t.party_size; const when = es ? timeInSpanish(t.requested_time || '') : t.requested_time;
  const body = es
    ? (yes ? `${biz.name}: ¡mesa confirmada! ${party} personas, ${when}, a nombre de ${t.name}. Responde STOP para cancelar.`
      : `${biz.name}: lo sentimos, no tenemos mesa para ${party} (${when}). Llámanos y buscamos otra hora. Responde STOP para cancelar.`)
    : (yes ? `${biz.name}: your table is confirmed! Party of ${party}, ${when}, under ${t.name}. Reply STOP to opt out.`
      : `${biz.name}: sorry, we can't seat ${party} at that time (${when}). Call us and we'll find another. Reply STOP to opt out.`);
  const now = clock.now();
  const draftId = Number(run(db, "INSERT INTO drafts(business_id,job_id,to_phone,kind,body,original_body,status,created_at,approved_by,approved_at) VALUES(?,NULL,?,'reservation_reply',?,?,'approved',?,?,?)",
    t.business_id, t.callback_phone, body, body, now, name, now).lastInsertRowid);
  const sent = gate.send({ business_id: t.business_id, to_phone: t.callback_phone, body, kind: 'followup', draft_id: draftId, approved_by: name, actor: `human:${name}` });
  const result = sent.status === 'delivered' ? 'text sent' : sent.status === 'held' ? 'text held until 8 AM' : `text blocked (${sent.reason})`;
  run(db, 'UPDATE messages_for_person SET status=?, responded_by=?, response_result=? WHERE id=?', yes ? 'confirmed' : 'declined', name, result, id);
  audit(db, { business_id: t.business_id, actor: `human:${name}`, action: 'reservation_answered', decision: yes ? 'confirmed' : 'declined', reason: result, phone: t.callback_phone, ref: `request:${id}` }, now);
  return { status: 200, body: { ok: true, status: yes ? 'confirmed' : 'declined', text: sent.status } };
}
