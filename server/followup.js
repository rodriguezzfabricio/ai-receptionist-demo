// Follow-up drafts: LLM writes, facts guard checks, a named human must approve before the gate.
import { all, get, run } from './db.js';
import { factsBlock, guardReply } from './facts.js';
import { audit } from './gate.js';
import { formatShort } from './time.js';

export const OPT_OUT_LINE = 'Reply STOP to opt out.';
const ACTIVE_DRAFT = "('pending','approved','held','sent')";

export async function draftFollowup({ db, biz, job, llm, clock, actor = 'ai' }) {
  const tz = biz.calendar.timezone;
  const messages = [
    { role: 'system', content: [
      `You write ONE short SMS follow-up (max 280 characters) from ${biz.name} to a homeowner about an estimate the team already sent.`,
      'Friendly, no pressure. Use only the facts below and the job details. No prices, discounts, deadlines, urgency tricks or',
      'claims about the company. Do not add opt-out text (the system adds it). Plain text only.',
      '', factsBlock(biz),
    ].join('\n') },
    { role: 'user', content: JSON.stringify({ homeowner_first_name: job.name.split(' ')[0], job_type: job.job_type,
      estimate_visit: formatShort(job.slot_start, tz), estimate_sent: job.estimate_sent_at ? formatShort(job.estimate_sent_at, tz) : null }) },
  ];
  const res = await llm.chat({ messages, meta: { purpose: 'followup', business: biz, job } });
  let text = (res?.choices?.[0]?.message?.content || '').trim().slice(0, 400);
  const guarded = guardReply(text, biz, '');
  for (const v of guarded.violations) {
    audit(db, { business_id: biz.id, actor: 'system', action: 'facts_guard_rewrite', decision: 'rewritten', reason: v.rule, ref: `job:${job.id}`, detail: v.sentence }, clock.now());
  }
  text = guarded.text || `Hi, this is ${biz.name} following up on your estimate. Reply here with any questions.`;
  if (!/reply stop/i.test(text)) text = `${text} ${OPT_OUT_LINE}`;
  const id = Number(run(db, "INSERT INTO drafts(business_id,job_id,to_phone,kind,body,original_body,status,created_at) VALUES(?,?,?,'followup',?,?,'pending',?)",
    biz.id, job.id, job.callback_phone, text, text, clock.now()).lastInsertRowid);
  audit(db, { business_id: biz.id, actor, action: 'followup_drafted', decision: 'pending_approval', phone: job.callback_phone, ref: `draft:${id}`, detail: text }, clock.now());
  return get(db, 'SELECT * FROM drafts WHERE id=?', id);
}

// Jobs whose estimate was sent N (demo placeholder) days ago and have no follow-up yet.
export async function scanDueFollowups({ db, businesses, llm, clock }) {
  const made = [];
  for (const biz of Object.values(businesses)) {
    const days = biz.followup?.days_after_estimate ?? 3;
    const due = clock.now() - days * 86400000;
    const jobs = all(db, `SELECT * FROM jobs j WHERE business_id=? AND status='estimate_sent' AND estimate_sent_at<=?
      AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.job_id=j.id AND d.kind='followup')`, biz.id, due);
    for (const job of jobs) made.push(await draftFollowup({ db, biz, job, llm, clock }));
  }
  return made;
}

export function approveDraft({ db, gate, clock, draftId, approverName, body }) {
  const d = get(db, 'SELECT * FROM drafts WHERE id=?', draftId);
  if (!d) return { status: 404, body: { error: 'draft_not_found' } };
  if (d.status !== 'pending') return { status: 409, body: { error: `draft is ${d.status}` } };
  const name = String(approverName || '').trim();
  if (name.length < 2) return { status: 400, body: { error: 'approver_name_required', message: 'A named person must approve.' } };
  let text = typeof body === 'string' && body.trim() ? body.trim().slice(0, 480) : d.body;
  if (!/reply stop/i.test(text)) text = `${text} ${OPT_OUT_LINE}`;
  const edited = text !== d.body ? 1 : 0;
  run(db, "UPDATE drafts SET status='approved', approved_by=?, approved_at=?, body=?, edited=? WHERE id=?", name, clock.now(), text, edited, d.id);
  audit(db, { business_id: d.business_id, actor: `human:${name}`, action: edited ? 'draft_edited_and_approved' : 'draft_approved', decision: 'approved', phone: d.to_phone, ref: `draft:${d.id}`, detail: text }, clock.now());
  const result = gate.send({ business_id: d.business_id, to_phone: d.to_phone, body: text, kind: 'followup', job_id: d.job_id, draft_id: d.id, approved_by: name, actor: `human:${name}` });
  return { status: 200, body: { draft: get(db, 'SELECT * FROM drafts WHERE id=?', d.id), gate: result } };
}

export function rejectDraft({ db, clock, draftId, approverName }) {
  const d = get(db, 'SELECT * FROM drafts WHERE id=?', draftId);
  if (!d) return { status: 404, body: { error: 'draft_not_found' } };
  if (d.status !== 'pending') return { status: 409, body: { error: `draft is ${d.status}` } };
  const name = String(approverName || '').trim();
  if (name.length < 2) return { status: 400, body: { error: 'approver_name_required' } };
  run(db, "UPDATE drafts SET status='rejected', approved_by=?, approved_at=? WHERE id=?", name, clock.now(), d.id);
  audit(db, { business_id: d.business_id, actor: `human:${name}`, action: 'draft_rejected', decision: 'rejected', phone: d.to_phone, ref: `draft:${d.id}` }, clock.now());
  return { status: 200, body: { ok: true } };
}
