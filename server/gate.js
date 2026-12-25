// Outbound gate. Nothing reaches the (simulated) homeowner phone without passing here.
// Order: STOP/opt-out -> approval stamp (transactional exception) -> 3 per 24h cap -> quiet hours
// 8am-8pm recipient time -> AUDIT ROW WRITTEN -> delivery.
import { all, get, run } from './db.js';
import { zonedParts, zonedToUtc, addDays } from './time.js';
import { normalizePhone } from './phone.js';

export const RECIPIENT_TZ_DEFAULT = 'America/New_York'; // synthetic contacts; no per-contact tz in v1
export const QUIET_START = 20; // 8pm
export const QUIET_END = 8; // 8am
export const MAX_PER_24H = 3;
export const TRANSACTIONAL_WINDOW_MS = 15 * 60 * 1000;
export const STOP_WORDS = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT'];

export function createGate({ db, clock, hooks = {} }) {
  const writeAudit = hooks.writeAudit || ((row) => audit(db, row, clock.now()));
  const deliver = hooks.deliver || ((o, auditId, at) => run(db,
    "INSERT INTO sms(business_id,phone,direction,body,audit_id,outbound_id,at) VALUES(?,?,'out',?,?,?,?)",
    o.business_id, o.to_phone, o.body, auditId, o.id, at).lastInsertRowid);

  function evaluate(o, now) {
    if (get(db, 'SELECT 1 AS x FROM opt_outs WHERE business_id=? AND phone=?', o.business_id, o.to_phone)) {
      return { status: 'blocked', reason: 'opted_out: recipient replied STOP' };
    }
    if (o.kind === 'transactional') {
      const job = o.job_id ? get(db, 'SELECT * FROM jobs WHERE id=?', o.job_id) : null;
      const freshJob = job && job.conversation_id && job.callback_phone === o.to_phone
        && o.created_at - job.created_at <= TRANSACTIONAL_WINDOW_MS && o.created_at >= job.created_at;
      const conv = (!freshJob && o.conversation_id)
        ? get(db, "SELECT c.* FROM conversations c JOIN consents cn ON cn.conversation_id=c.id WHERE c.id=? AND c.business_id=? AND cn.decision='yes' AND c.life_safety=0", o.conversation_id, o.business_id)
        : null;
      const wasActiveWhenQueued = Boolean(conv && (conv.ended_at === null || o.created_at <= conv.ended_at));
      const freshConv = Boolean(wasActiveWhenQueued && o.created_at - conv.started_at <= TRANSACTIONAL_WINDOW_MS * 4 && o.created_at >= conv.started_at);
      if (!freshJob && !freshConv) return { status: 'blocked', reason: 'no_approval: transactional exception only covers the confirmation right after a caller-requested booking' };
    } else {
      const draft = o.draft_id ? get(db, 'SELECT * FROM drafts WHERE id=?', o.draft_id) : null;
      const name = (o.approved_by || '').trim();
      if (!draft || !['approved', 'held'].includes(draft.status) || name.length < 2 || draft.approved_by !== name) {
        return { status: 'blocked', reason: 'no_approval: follow-up texts need an approval stamp by a named person' };
      }
    }
    const since = now - 24 * 3600 * 1000;
    const sent = get(db, "SELECT COUNT(*) AS n FROM sms WHERE phone=? AND direction='out' AND at>?", o.to_phone, since).n;
    if (sent >= MAX_PER_24H) return { status: 'blocked', reason: `rate_limit: already ${sent} texts to this number in 24h (max ${MAX_PER_24H})` };
    const p = zonedParts(now, RECIPIENT_TZ_DEFAULT);
    if (p.hour < QUIET_END || p.hour >= QUIET_START) {
      const day = p.hour >= QUIET_START ? addDays(p.date, 1) : p.date;
      const [y, m, d] = day.split('-').map(Number);
      return { status: 'held', reason: 'quiet_hours: recipient local time is outside 8am-8pm', release_at: zonedToUtc(y, m, d, QUIET_END, 0, RECIPIENT_TZ_DEFAULT) };
    }
    return { status: 'allowed' };
  }

  function apply(o, actor) {
    const now = clock.now();
    const r = evaluate(o, now);
    if (r.status === 'allowed') {
      // Audit row FIRST. If it cannot be written, nothing is delivered.
      const auditId = writeAudit({ business_id: o.business_id, actor, action: `send_${o.kind}`, decision: 'allowed', reason: o.kind === 'transactional' ? 'transactional confirmation (caller-requested booking)' : `approved by ${o.approved_by}`, phone: o.to_phone, ref: `outbound:${o.id}`, detail: o.body });
      if (!auditId) throw new Error('audit write failed; delivery aborted');
      const smsId = deliver(o, auditId, now);
      run(db, "UPDATE outbound SET status='delivered', reason=NULL, release_at=NULL WHERE id=?", o.id);
      if (o.draft_id) run(db, "UPDATE drafts SET status='sent', result='delivered' WHERE id=?", o.draft_id);
      return { status: 'delivered', outbound_id: o.id, audit_id: auditId, sms_id: smsId };
    }
    const auditId = writeAudit({ business_id: o.business_id, actor, action: `send_${o.kind}`, decision: r.status, reason: r.reason, phone: o.to_phone, ref: `outbound:${o.id}`, detail: o.body });
    run(db, 'UPDATE outbound SET status=?, reason=?, release_at=? WHERE id=?', r.status, r.reason, r.release_at || null, o.id);
    if (o.draft_id) run(db, 'UPDATE drafts SET status=?, result=? WHERE id=?', r.status === 'held' ? 'held' : 'blocked', r.reason, o.draft_id);
    return { status: r.status, reason: r.reason, release_at: r.release_at, outbound_id: o.id, audit_id: auditId };
  }

  return {
    send({ business_id, to_phone, body, kind, job_id = null, draft_id = null, conversation_id = null, approved_by = null, actor = 'system' }) {
      const phone = normalizePhone(to_phone);
      if (!phone) throw new Error('bad phone');
      if (!['transactional', 'followup'].includes(kind)) throw new Error('bad kind');
      const now = clock.now();
      const id = run(db, "INSERT INTO outbound(business_id,to_phone,kind,body,job_id,draft_id,conversation_id,approved_by,status,created_at) VALUES(?,?,?,?,?,?,?,?,'pending',?)",
        business_id, phone, kind, body, job_id, draft_id, conversation_id, approved_by, now).lastInsertRowid;
      return apply(get(db, 'SELECT * FROM outbound WHERE id=?', id), actor);
    },
    // Re-run the full gate on held messages whose quiet-hours hold has expired.
    processHeld() {
      const now = clock.now();
      return all(db, "SELECT * FROM outbound WHERE status='held' AND release_at<=?", now).map((o) => apply(o, 'system:release'));
    },
    inbound({ business_id, phone, body }) {
      const p = normalizePhone(phone);
      if (!p) throw new Error('bad phone');
      const now = clock.now();
      run(db, "INSERT INTO sms(business_id,phone,direction,body,at) VALUES(?,?,'in',?,?)", business_id, p, body, now);
      const word = String(body || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
      if (STOP_WORDS.includes(word)) {
        run(db, 'INSERT INTO opt_outs(business_id,phone,at,keyword) VALUES(?,?,?,?) ON CONFLICT DO NOTHING', business_id, p, now, word);
        writeAudit({ business_id, actor: 'homeowner', action: 'opt_out', decision: 'recorded', reason: `replied ${word}: all further texts revoked`, phone: p });
        for (const o of all(db, "SELECT * FROM outbound WHERE business_id=? AND to_phone=? AND status='held'", business_id, p)) apply(o, 'system:opt_out');
        for (const d of all(db, "SELECT id FROM drafts WHERE business_id=? AND to_phone=? AND status='pending'", business_id, p)) {
          run(db, "UPDATE drafts SET status='blocked', result='opted_out: recipient replied STOP' WHERE id=?", d.id);
        }
        return { opted_out: true };
      }
      return { opted_out: false };
    },
  };
}

export function audit(db, { business_id = null, actor, action, decision = null, reason = null, phone = null, ref = null, detail = null }, at = null) {
  return Number(run(db, 'INSERT INTO audit(at,business_id,actor,action,decision,reason,phone,ref,detail) VALUES(?,?,?,?,?,?,?,?,?)',
    at ?? Date.now(), business_id, actor, action, decision, reason, phone, ref, detail).lastInsertRowid);
}
