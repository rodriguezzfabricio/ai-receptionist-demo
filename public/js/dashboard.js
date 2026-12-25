// Owner dashboard. One screen per job: Home (what needs you), Tables/Jobs, Calls, what the assistant knows, Activity.
import { api, qs, esc, fmtTime } from './api.js';
import { icon, demoTabs, askName, toast, store, answerRequest } from './ui.js';

const bizId = qs('biz', 'casa-verde');
const $ = (id) => document.getElementById(id);
let d = null, tz = 'America/New_York', openConv = null, sig = {}, known = null;
const rest = () => d.business.kind === 'restaurant';
const VIEWS = {
  home: ['Home', 'home', () => (rest() ? 'What came in on the phone, and what needs an answer.' : 'New jobs, callbacks and follow-ups in one place.')],
  tables: ['Table requests', 'table', () => 'The assistant never confirms a table. You do, and the guest gets a text.'],
  jobs: ['Jobs', 'job', () => 'Estimate visits the assistant booked for you.'],
  calendar: ['Calendar', 'cal', () => 'The assistant only offers open times.'],
  followups: ['Follow-ups', 'send', () => 'Written for you. Nothing is sent until you approve it.'],
  calls: ['Calls and chats', 'phone', () => 'Every conversation, with a summary and the full transcript.'],
  facts: ['What it knows', 'book', () => 'The assistant only says what is on this list.'],
  activity: ['Activity', 'list', () => 'Every action and every text, in order.'],
};
const tabs = () => (rest() ? ['home', 'tables', 'calls', 'facts', 'activity'] : ['home', 'jobs', 'calendar', 'followups', 'calls', 'facts', 'activity']);
const view = () => { const v = location.hash.slice(1); return tabs().includes(v) ? v : 'home'; };
const put = (id, html) => { if (sig[id] !== html) { sig[id] = html; $(id).innerHTML = html; } };
const day = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(ms);
function when(ms) {
  const min = Math.round((d.now - ms) / 60000), t = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(ms);
  if (min >= 0 && min < 2) return 'just now'; if (min > 0 && min < 60) return `${min} min ago`;
  return day(ms) === day(d.now) ? `today, ${t}` : day(ms) === day(d.now - 86400000) ? `yesterday, ${t}` : fmtTime(ms, tz);
}
const phone = (p) => (p && /^\d{10}$/.test(p) ? `${p.slice(0, 3)}-${p.slice(3, 6)}-${p.slice(6)}` : p || '');
const fresh = (key) => (known && !known.has(key) ? 'fresh' : '');
const pill = (text, cls = '') => `<span class="pill ${cls}">${esc(text)}</span>`;
const siteLink = (t) => `<a href="/site.html?biz=${encodeURIComponent(bizId)}">${t}</a>`;

/* ---- pieces ---- */
function requestItem(t) {
  const open = t.status === 'open', body = t.party_size ? '' : `<div class="muted">${esc(t.body)}</div>`, note = (t.body.match(/\(([^()]+)\)$/) || [])[1];
  return `<div class="item ${open ? fresh(`t${t.id}`) : ''}"><div class="hd"><b>${t.party_size ? `Table for ${t.party_size}` : 'Table request'}${t.requested_time ? `, ${esc(t.requested_time)}` : ''}</b>${open ? `<time>${when(t.at)}</time>` : pill(t.status === 'confirmed' ? 'Confirmed' : 'Declined', t.status === 'confirmed' ? 'ok' : 'bad')}</div>
    <div>${esc(t.name)} · ${esc(t.phone_display)}${t.lang === 'es' ? ` ${pill('Spanish', 'info')}` : ''}</div>${body}${note && t.party_size ? `<div class="muted">Note: ${esc(note)}</div>` : ''}
    ${open ? `<div class="acts"><button class="primary" data-act="confirm" data-id="${t.id}" data-guest="${esc(t.name)}">Confirm and text guest</button><button data-act="decline" data-id="${t.id}" data-guest="${esc(t.name)}">No table</button>${talkBtn(t.conversation_id)}</div>` : `<div class="when">${esc(t.responded_by)}, ${esc(t.response_result)}</div>`}</div>`;
}
const talkBtn = (id) => (id ? `<button class="link" data-act="open" data-id="${esc(id)}" style="margin-left:6px">See the conversation</button>` : '');
const personItem = (t) => `<div class="item ${t.urgent ? 'urgent' : ''} ${fresh(`t${t.id}`)}"><div class="hd"><b>${t.kind === 'callback' ? 'Call back' : 'Message from'} ${esc(t.name || 'a caller')}</b>${t.urgent ? pill('Urgent', 'bad') : `<time>${when(t.at)}</time>`}</div>
  <div>${esc(t.body)}</div><div class="when">${esc(t.phone_display || 'No number left')}${t.ai_processed ? '' : ' · typed by the caller, not read by AI'}</div>${t.conversation_id ? `<div class="acts">${talkBtn(t.conversation_id).replace(' style="margin-left:6px"', '')}</div>` : ''}</div>`;
const draftItem = (x) => { const j = d.jobs.find((k) => k.id === x.job_id); return `<div class="item"><div class="hd"><b>Follow up with ${esc(j?.name || x.phone_display)}</b><time>${when(x.created_at)}</time></div><div class="muted">${j ? `${esc(j.job_type)} estimate sent ${when(j.estimate_sent_at || x.created_at)}. ` : ''}Edit it if you like.</div>
  <textarea rows="3" id="draft-${x.id}" aria-label="Text to send">${esc(x.body)}</textarea><div class="acts"><button class="primary" data-act="approve" data-id="${x.id}">Approve and send</button><button data-act="reject" data-id="${x.id}">Don't send</button></div></div>`; };
const jobItem = (j) => `<div class="item ${fresh(`j${j.id}`)}"><div class="hd"><b>${esc(j.job_type)}, ${esc(j.name)}</b>${pill(j.status === 'estimate_sent' ? 'Estimate sent' : 'Visit booked', j.status === 'estimate_sent' ? 'info' : 'ok')}</div>
  <div>${esc(j.slot_label)} · ${esc(j.service_address)}</div><div class="muted">${esc(j.description)}</div><div class="when">${esc(j.phone_display)}</div>
  <div class="acts">${j.status === 'booked' ? `<button data-act="sent" data-id="${j.id}">Mark estimate sent</button>` : `<button data-act="draft" data-id="${j.id}">Write a follow-up now</button>`}${talkBtn(j.conversation_id)}</div></div>`;
function callItem(c) {
  const t = [...d.tasks, ...d.jobs].find((x) => x.conversation_id === c.id && x.name), num = phone(c.caller_phone);
  const missed = !c.consent, sum = c.consent === 'no' ? 'Left a message for a person. AI was not used.' : missed ? 'Hung up before the call started.' : c.summary || 'No request. Open to read the conversation.';
  return `<button class="call" data-act="open" data-id="${esc(c.id)}"><span class="ic">${icon(c.life_safety ? 'alert' : c.channel === 'chat' ? 'chat' : 'phone')}</span><span><b>${esc(t?.name || num || 'Web visitor')}${c.life_safety ? ` ${pill('Emergency', 'bad')}` : ''}${c.lang === 'es' ? ` ${pill('Spanish', 'info')}` : ''}</b><span class="sum">${esc(sum)}</span></span><span class="when">${when(c.started_at)}</span></button>`;
}
const box = (title, items, empty, extra = '') => `<section class="box"><h2>${title}${extra}</h2>${items.length ? items.join('') : `<p class="empty">${empty}</p>`}</section>`;

/* ---- screens ---- */
const open = () => ({ req: d.tasks.filter((t) => t.kind === 'reservation_request' && t.status === 'open'), ppl: d.tasks.filter((t) => t.kind !== 'reservation_request'), dr: d.drafts.filter((x) => x.status === 'pending') });
const realCalls = () => d.conversations.filter((c) => c.consent);
const SCREENS = {
  home() {
    const o = open(), ans = d.conversations.filter((c) => c.consent === 'yes'), hour = (ms) => Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(ms));
    const figs = rest() ? [[ans.length, 'Calls and chats answered'], [d.tasks.filter((t) => t.kind === 'reservation_request').length, 'Table requests'], [d.audit.filter((a) => a.action === 'order_link_requested' && a.decision === 'delivered').length, 'Order links texted'], [ans.filter((c) => c.lang === 'es').length, 'In Spanish']]
      : [[ans.length, 'Calls and chats answered'], [d.jobs.length, 'Visits booked'], [ans.filter((c) => hour(c.started_at) < 8 || hour(c.started_at) >= 17).length, 'Before 8 AM or after 5 PM'], [o.dr.length, 'Follow-ups to approve']];
    const urgent = o.ppl.filter((t) => t.urgent), other = o.ppl.filter((t) => !t.urgent), need = [...urgent.map(personItem), ...o.req.map(requestItem), ...(rest() ? [] : d.jobs.filter((j) => known && !known.has(`j${j.id}`)).map(jobItem)), ...other.map(personItem), ...o.dr.map(draftItem)];
    return `<div class="box figs">${figs.map(([n, l]) => `<div><b>${n}</b><span>${l}</span></div>`).join('')}</div>
      <div class="two">${box('Needs you', need, `You're all caught up. ${siteLink('Make a test call')} to see something land here.`)}
      ${box('Latest calls', realCalls().slice(0, 6).map(callItem), `No calls yet. ${siteLink('Make a test call')}.`, realCalls().length > 6 ? '<a class="small" href="#calls">See all</a>' : '')}</div>`;
  },
  tables() { const r = d.tasks.filter((t) => t.kind === 'reservation_request'); return `<div class="two">${box('Waiting for you', r.filter((t) => t.status === 'open').map(requestItem), `Nothing waiting. ${siteLink('Call the restaurant')} and ask for a table.`)}${box('Answered', r.filter((t) => t.status !== 'open').map(requestItem), 'Tables you confirm or decline show up here.')}</div>`; },
  jobs: () => box('Booked and estimated', d.jobs.map(jobItem), `No jobs yet. ${siteLink('Call the business')} and describe a problem.`),
  calendar: () => `<section class="box"><h2>Next 7 days ${pill('Demo hours')}</h2><div class="weeks">${d.calendar.map((x) => `<div class="day"><h3>${esc(x.label)}</h3>${x.slots.length ? x.slots.map((s) => `<div class="slot ${s.state}">${esc(s.time)}${s.job ? `<small>${esc(s.job.name)}</small>` : s.state === 'busy' ? ' Busy' : ''}</div>`).join('') : '<div class="slot">Closed</div>'}</div>`).join('')}</div></section>`,
  followups() { const done = d.drafts.filter((x) => x.status !== 'pending'); return `<div class="two">${box('Waiting for your OK', open().dr.map(draftItem), 'Nothing waiting. Mark an estimate as sent on Jobs, then skip 3 days in Demo controls.')}${box('Done', done.map((x) => `<div class="item"><div class="hd"><b>${esc(x.phone_display)}</b>${pill({ sent: 'Sent', held: 'Goes out at 8 AM', blocked: 'Blocked', rejected: 'Not sent' }[x.status] || x.status, { sent: 'ok', blocked: 'bad', held: 'warn' }[x.status])}</div><div>${esc(x.body)}</div><div class="when">${x.approved_by ? `By ${esc(x.approved_by)}` : ''}${x.status === 'blocked' ? ` ${/opted_out/.test(x.result) ? 'They replied STOP, so no more texts.' : esc(x.result || '')}` : ''}</div></div>`), 'Texts you approve show up here.')}</div>`; },
  calls: () => box('All conversations', d.conversations.map(callItem), `No calls yet. ${siteLink('Make a test call')}.`),
  facts() {
    const L = { menu_highlights: 'Menu', good_to_know: 'Good to know', order_url: 'Order link', service_area: 'Service area', services: rest() ? 'Dining options' : 'Services' }, f = d.business.fields.filter((x) => !(rest() && x.field === 'service_area')), name = (x) => L[x.field] || x.field.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
    const row = (x) => `<tr><td>${esc(name(x))}</td><td>${x.tbd ? '<span class="muted">Not confirmed yet. If asked, it says the team will confirm.</span>' : esc(x.value)}${x.note ? `<div class="small muted">${esc(x.note)}</div>` : ''}</td></tr>`;
    const yes = f.filter((x) => !x.tbd), no = f.filter((x) => x.tbd), sec = (t, rows) => (rows ? `<section class="box" style="margin-bottom:20px"><h2>${t}</h2><table>${rows}</table></section>` : '');
    return sec('It can say this', `<tr><td>Name</td><td>${esc(d.business.name)}</td></tr>${yes.map(row).join('')}`) + sec('It will not guess these', no.map(row).join('')) + (rest() ? '' : sec('Demo settings', d.business.placeholders.map((p) => `<tr><td>${esc(p.field.replace(/^./, (c) => c.toUpperCase()))}</td><td>${esc(p.value)}</td></tr>`).join('')));
  },
  activity: () => `<section class="box"><h2>Newest first</h2><table class="act">${d.audit.map((a) => { const [t, q, c] = sentence(a); return `<tr><td>${when(a.at)}</td><td>${esc(t)}${c ? ` ${pill(c[0], c[1])}` : ''}${q ? `<div class="q">${esc(q)}</div>` : ''}</td></tr>`; }).join('') || '<tr><td></td><td>Nothing yet.</td></tr>'}</table></section>`,
};
// Audit rows in plain words: [sentence, detail, [badge, colour]]
function sentence(a) {
  const p = phone(a.phone), by = a.actor.startsWith('human:') ? a.actor.slice(6) : null;
  if (a.action.startsWith('send_')) return [`Text to ${p}${by ? `, approved by ${by}` : ''}`, a.decision === 'allowed' ? a.detail : `${a.reason}. ${a.detail || ''}`, a.decision === 'allowed' ? ['Delivered', 'ok'] : a.decision === 'held' ? ['Waits until 8 AM', 'warn'] : ['Blocked', 'bad']];
  const M = { consent: [a.decision === 'yes' ? 'Caller agreed to talk with the AI assistant' : 'Caller asked for a person instead of AI'], reservation_requested: [`Table request from ${p}`, a.detail?.replace(/^Req #\d+: Table REQUEST \(pending host confirmation\): /, '')], order_link_requested: [`Caller asked for the order link, ${p}`], booking_created: ['Estimate visit booked', a.detail], reservation_answered: [`${by} ${a.decision} a table for ${p}`, a.reason], callback_task_created: [`Callback requested, ${p}`, a.reason, a.decision === 'urgent' ? ['Urgent', 'bad'] : null], message_taken: [`Message taken from ${p}`], message_for_person: ['Message left for a person', 'Not read by AI'], opt_out: [`${p} replied STOP`, 'No more texts to this number'], followup_drafted: [`Follow-up written for ${p}`, a.detail, ['Needs approval', 'warn']], draft_approved: [`${by} approved a follow-up`], draft_edited_and_approved: [`${by} edited and approved a follow-up`, a.detail], draft_rejected: [`${by} chose not to send a follow-up`], estimate_marked_sent: [`${by} marked an estimate as sent`], demo_clock_skip: ['Demo clock moved', a.reason], demo_clock_set_time: ['Demo clock moved', a.reason], demo_clock_reset: ['Demo clock set to real time'], custom_demo_created: ['Demo created'], facts_guard_rewrite: ['Stopped the assistant from saying something unconfirmed', a.detail, ['Guard', 'warn']] };
  return M[a.action] || [a.action.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), a.detail || a.reason];
}

/* ---- conversation drawer ---- */
const EV = { send_order_link: 'Order link texted', request_reservation: 'Table request sent to the host stand', check_availability: 'Checked the calendar', book_estimate: 'Visit booked', request_callback: 'Callback requested', take_message: 'Message saved', end_call: 'Call finished' };
async function drawTalk() {
  if (!openConv) return;
  const id = openConv, c = await api('GET', `/api/conversations/${id}`); if (openConv !== id) return;
  const row = d.conversations.find((x) => x.id === id), t = [...d.tasks, ...d.jobs].find((x) => x.conversation_id === id && x.name), lines = [];
  for (const l of c.transcript) { // a reply split by an action ("Sure, I'll ..." + "send it") reads better joined
    const prev = lines.findLast((x) => x.role !== 'event');
    if (l.role === 'assistant' && prev?.role === 'assistant' && /…$/.test(prev.text)) prev.text = `${prev.text.replace(/\s*…$/, '')} ${l.text}`; else lines.push({ ...l });
  }
  const secs = c.ended_at ? Math.round((c.ended_at - c.started_at) / 1000) : 0, k = c.consent[0];
  put('drawer', `<div class="drawer-back" data-act="close"></div><aside class="drawer" role="dialog" aria-label="Conversation"><header><div><h2>${esc(t?.name || phone(row?.caller_phone) || (c.channel === 'chat' ? 'Web visitor' : 'Caller'))}</h2><p class="muted small">${c.channel === 'chat' ? 'Web chat' : 'Phone call'}, ${when(c.started_at)}${secs ? `, ${secs < 60 ? `${secs} sec` : `${Math.round(secs / 60)} min`}` : ''}${row?.lang === 'es' ? ', Spanish' : ''}</p></div><button data-act="close">Close</button></header>
    <div class="body">${c.summary ? `<div class="sumbox"><b>Summary</b><br>${esc(c.summary)}</div>` : ''}<div class="talk">${lines.map((l) => { if (l.role !== 'event') return `<div class="l ${l.role}">${esc(l.text)}</div>`; const [n, r] = l.text.split(': '); return `<div class="l event">${esc(r === 'ok' || !EV[n] ? EV[n] || l.text : `${EV[n]}: ${r}`)}</div>`; }).join('') || '<p class="muted">No transcript. Nothing is recorded until the caller agrees.</p>'}</div>
    ${k ? `<p class="small muted">${k.decision === 'yes' ? 'Caller heard this first and agreed' : 'Caller heard this and chose a person'}: “${esc(k.notice_text)}”</p>` : ''}</div></aside>`);
  $('drawer').hidden = false;
}
const closeTalk = () => { openConv = null; sig.drawer = ''; $('drawer').hidden = true; $('drawer').innerHTML = ''; };

/* ---- draw + act ---- */
function draw() {
  const v = view(), o = open(), badge = { home: o.req.length + o.ppl.filter((t) => t.urgent).length + o.dr.length, tables: o.req.length, followups: o.dr.length };
  put('navItems', tabs().map((k) => `<a class="nav" href="#${k}"${k === v ? ' aria-current="page"' : ''}>${icon(VIEWS[k][1])}${VIEWS[k][0]}${badge[k] ? `<em>${badge[k]}</em>` : ''}</a>`).join(''));
  $('viewTitle').textContent = VIEWS[v][0]; $('viewSub').textContent = VIEWS[v][2]();
  const on = d.conversations.find((c) => c.status === 'active' && d.now - c.started_at < 9.5 * 60000 && d.now >= c.started_at);
  put('live', on ? `<div class="live"><div><b>${on.channel === 'chat' ? 'Someone is chatting now' : 'On a call right now'}${on.caller_phone ? `, ${phone(on.caller_phone)}` : ''}</b><p>The assistant is handling it. You can follow along.</p></div><button data-act="open" data-id="${on.id}">Follow along</button></div>` : '');
  if (!(document.activeElement?.tagName === 'TEXTAREA' && $('view').contains(document.activeElement))) put('view', SCREENS[v]()); // never redraw under someone who is typing
  const n = store.get('approver'); $('who').textContent = n ? `Signed in as ${n}` : 'Set your name';
  $('clockNow').textContent = d.now_label + (d.clock_offset_ms ? ' (moved)' : '');
}
async function load() {
  d = await api('GET', `/api/dashboard/${encodeURIComponent(bizId)}`); tz = d.business.calendar_tz || tz;
  const keys = [...d.tasks.map((t) => `t${t.id}`), ...d.jobs.map((j) => `j${j.id}`)]; if (!known) known = new Set(keys);
  draw(); await drawTalk();
}
const ACT = {
  open: async (b) => { openConv = b.dataset.id; await drawTalk(); }, close: closeTalk,
  confirm: (b) => answerRequest(api, b.dataset.id, 'confirm', b.dataset.guest), decline: (b) => answerRequest(api, b.dataset.id, 'decline', b.dataset.guest),
  approve: async (b) => { const body = $(`draft-${b.dataset.id}`).value, n = await askName(); if (!n) return; const r = await api('POST', `/api/drafts/${b.dataset.id}/approve`, { approver_name: n, body }); toast({ delivered: 'Sent.', held: 'Approved. It goes out at 8 AM (no texts at night).' }[r.gate.status] || (/opted_out/.test(r.gate.reason) ? 'Blocked. They replied STOP.' : 'Blocked. See Activity.')); },
  reject: async (b) => { const n = await askName(); if (n) await api('POST', `/api/drafts/${b.dataset.id}/reject`, { approver_name: n }); },
  sent: async (b) => { await api('POST', `/api/jobs/${b.dataset.id}/estimate-sent`, { actor_name: store.get('approver') || 'Owner' }); toast('Marked as sent. A follow-up gets written in 3 days.'); },
  draft: async (b) => { await api('POST', `/api/jobs/${b.dataset.id}/draft-followup`); toast('Follow-up written. Check Follow-ups.'); },
};
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]'); if (!b) { if (!e.target.closest('#tools, #toolsBtn')) tools(false); return; }
  b.disabled = true; try { await ACT[b.dataset.act](b); if (b.dataset.act !== 'close') await load(); } catch (err) { toast(err.message); } b.disabled = false;
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeTalk(); tools(false); } });
window.addEventListener('hashchange', () => { draw(); scrollTo(0, 0); });
const tools = (on) => { $('tools').hidden = !on; $('toolsBtn').setAttribute('aria-expanded', on); };
$('toolsBtn').onclick = () => tools($('tools').hidden);
$('who').onclick = async () => { await askName(true); draw(); };
$('tools').onclick = async (e) => {
  const k = e.target.dataset?.clock; if (!k) return; e.target.disabled = true;
  try { await api('POST', { days: '/api/clock/advance', ten: '/api/clock/set-time', reset: '/api/clock/reset' }[k], k === 'days' ? { days: 3 } : k === 'ten' ? { time: '10:00' } : {}); } catch (err) { toast(err.message); }
  e.target.disabled = false; load();
};
async function start() {
  await load(); demoTabs($('demoTabs'), 'dash', bizId);
  $('bizTitle').textContent = d.business.name; document.title = `${d.business.name} dashboard (demo)`; $('answering').textContent = `Answering calls${d.business.languages.includes('es') ? ', EN and ES' : ''}`;
  $('bizSelect').innerHTML = (await api('GET', '/api/businesses')).map((b) => `<option value="${esc(b.id)}" ${b.id === bizId ? 'selected' : ''}>${esc(b.name)}</option>`).join('');
  $('bizSelect').onchange = () => { location.href = `?biz=${encodeURIComponent($('bizSelect').value)}`; };
  $('models').textContent = `Voice: ${d.live?.enabled ? d.live.model : 'browser voice'}. Chat: ${d.llm.mode === 'mock' ? 'scripted' : d.llm.model}.`;
  setInterval(() => load().catch(() => {}), 2500);
}
start().catch((e) => { $('viewTitle').textContent = 'Dashboard did not load'; $('viewSub').textContent = e.message; });
