// Scene A (demo site), B (browser call), F (web chat).
import { api, qs, esc } from './api.js';
import { createSpeech } from './speech.js';
import { createLiveCall } from './live.js';
import { drawPage } from './page.js';
import { demoTabs, store, answerRequest } from './ui.js';

const bizId = qs('biz', 'oakline');
const $ = (id) => document.getElementById(id);
const speech = createSpeech(qs('speech', 'web-speech'));
const VOICE_CONSENT = qs('voiceConsent') === '1'; // opt-in, see README "consent by voice"

let biz;
let activeLang = 'en';
async function init() {
  biz = await api('GET', `/api/businesses/${bizId}`);
  document.title = `${biz.name} (demo)`;
  $('banner').textContent = `Demo — not ${biz.name}'s live website. Calls are reenactments with synthetic callers.`;
  for (const id of ['bizName', 'callName', 'chatTitle']) $(id).textContent = biz.name;
  document.body.classList.add(`kind-${biz.kind}`);
  demoTabs($('demoTabs'), 'site', bizId); renderTryLines();
  $('btnLang').hidden = useLive() || biz.kind !== 'restaurant';
  await draw();
}
let pageLang = 'en';
async function draw() {
  const t = await drawPage(biz, pageLang, $('page'));
  $('navMenu').hidden = $('navVisit').hidden = biz.kind !== 'restaurant';
  $('navMenu').textContent = t.menu; $('navVisit').textContent = t.visit; $('navVisit').hidden ||= !document.getElementById('visit');
  $('navCall').textContent = t.call; $('chatFab').textContent = t.chat;
  $('pageLang').hidden = !biz.site?.es; $('pageLang').textContent = pageLang === 'es' ? 'English' : 'Español';
  for (const b of [$('heroCall'), ...document.querySelectorAll('[data-call]')]) b.onclick = dial;
  $('heroChat').onclick = showChat;
}
$('pageLang').onclick = () => { pageLang = pageLang === 'es' ? 'en' : 'es'; draw(); };
function applyLang(lang) {
  activeLang = lang === 'es' ? 'es' : 'en';
  speech.setLang?.(activeLang === 'es' ? 'es-US' : 'en-US');
  if ($('btnLang')) $('btnLang').textContent = `Lang: ${activeLang.toUpperCase()}`;
}
if ($('btnLang')) {
  $('btnLang').onclick = () => {
    applyLang(activeLang === 'en' ? 'es' : 'en');
    if (call.active && call.consented && !call.busy && !call.ended) { speech.stt.stop(); listen(); }
  };
}

const TRY = {
  restaurant: ['What time do you close tonight?', 'Can you text me the link to order?', 'Table for four, Friday at seven', '¿Tienen platos vegetarianos?', 'Quiero una mesa para dos mañana', 'How much are the empanadas?'],
  contractor: ['My deck boards are rotting', 'Can someone come Tuesday morning?', 'How much does a new roof cost?', 'I smell gas in my basement', 'Can I talk to a real person?'],
};
function renderTryLines() {
  $('tryLines').innerHTML = `<b>Try saying one of these, or tap it</b><div class="chips">${(TRY[biz.kind] || TRY.contractor).map((t) => `<button type="button" class="chip">${esc(t)}</button>`).join('')}</div>`;
  $('tryLines').querySelectorAll('button').forEach((b) => { b.onclick = () => submitTyped(b.textContent); });
}
// Live speech-to-speech voice when the server has a Gemini key; ?speech=web-speech forces the old browser voice.
const useLive = () => Boolean(biz?.live?.enabled) && !qs('speech');

/* ---------------- Browser call (scene B) ---------------- */
const call = { id: null, active: false, ended: false, listening: false, stopListen: null };

function addLine(container, role, text, cls = '') {
  const el = document.createElement('div');
  el.className = `line ${role} ${cls}`; el.textContent = text;
  container.appendChild(el); container.scrollTop = container.scrollHeight;
  return el;
}
const setStatus = (t) => { $('callStatus').textContent = t; };
const setMic = (on, text) => { $('micDot').classList.toggle('on', on); $('micText').textContent = text; };

async function startCall() {
  Object.assign(call, { id: null, active: true, ended: false, consented: false, busy: false });
  for (const id of ['callNotice', 'consentKeys', 'callLines', 'micRow', 'callTypeForm', 'msgForm']) $(id).hidden = true;
  $('callLines').innerHTML = '';
  $('callModal').classList.add('open'); $('btnHang').textContent = 'Hang up'; $('btnMute').hidden = true; $('tryLines').hidden = true;
  setStatus('Connecting…');
  call.live?.stop(); call.live = null; call.ui = {};
  const wantLive = useLive();
  const audio = wantLive ? new AudioContext({ sampleRate: 24000 }) : null; // created inside the click so the browser allows sound
  const c = await api('POST', '/api/conversations', { business_id: bizId, channel: 'voice' });
  call.id = c.id; call.phone = c.caller_phone; startSide(c);
  // Rule 3: the notice plays BEFORE any speech recognition. Recognition is not started here.
  if (VOICE_CONSENT) c.notice = c.notice.replace('Press Continue to continue', "Say 'yes' or press Continue to continue");
  $('callNotice').textContent = c.notice; $('callNotice').hidden = false;
  $('consentKeys').hidden = false;
  setStatus('Playing notice…');
  if (wantLive) { startLive(c, audio); return; }
  await speech.tts.speak(c.notice);
  if (!call.active) return;
  setStatus('Waiting for your answer');
  if (VOICE_CONSENT && speech.stt.supported) listenForConsentWord();
}

// Opt-in only (?voiceConsent=1): one short recognition after the notice, matched locally for "yes".
// The audio/transcript is never sent to our server or stored; only the decision is recorded.
function listenForConsentWord() {
  setMic(true, 'Listening for "yes"…'); $('micRow').hidden = false;
  speech.stt.listen({
    onFinal: (t) => { if (/\b(yes|yeah|yep|sure|okay|ok)\b/i.test(t)) consent('yes', 'voice'); },
    onEnd: () => setMic(false, 'Mic off'),
    onError: () => setMic(false, 'Mic off'),
  });
}

async function consent(decision, method) {
  if (!call.id || call.consented) return;
  call.consented = true;
  const id = call.id; // if they hang up and redial while this is in flight, the answer belongs to the old call
  speech.stt.stop(); speech.tts.cancel();
  const audio = decision === 'yes' && useLive() && !call.live ? new AudioContext({ sampleRate: 24000 }) : null; // line timed out: dial again
  const r = await api('POST', `/api/conversations/${call.id}/consent`, { decision, method });
  if (call.id !== id || call.ended) { audio?.close(); return; }
  $('consentKeys').hidden = true;
  if (decision === 'no') {
    $('callNotice').textContent = 'No problem. Leave a message for a person below. Nothing you type here is processed by AI.';
    call.live?.stop(); call.live = null; // no AI on this path
    $('msgForm').hidden = false; setStatus('Message for a person');
    return;
  }
  $('callNotice').hidden = true;
  if (useLive()) { $('callLines').hidden = false; $('micRow').hidden = false; setMic(false, 'Connecting…'); if (audio) startLive({ id }, audio); call.live.start(); return; } // mic and typing open on 'live'
  $('tryLines').hidden = false;
  $('callLines').hidden = false; $('micRow').hidden = false; $('callTypeForm').hidden = false;
  setStatus('Connected · AI assistant');
  addLine($('callLines'), 'assistant', r.greeting);
  await speech.tts.speak(r.greeting);
  listen();
}

/* ---- Live voice: the model hears the caller and speaks back directly ---- */
function startLive(c, audio) {
  const me = createLiveCall({ conversationId: c.id, voice: store.get('voice') || biz.live.voice, audio, onEvent: (ev) => { if (call.live === me) onLive(ev); }, onLevel: (who, v) => { if (call.live === me) setLevel(who, v); } });
  call.live = me;
}
const openInputs = () => { $('tryLines').hidden = false; $('callTypeForm').hidden = false; };
const MIC_ON = 'Mic on. Just talk, you can interrupt.';
async function openMic(deviceId) {
  const me = call.live;
  let saved = null; try { saved = localStorage.getItem('mic'); } catch { /* ignore */ }
  try {
    const m = await me.openMic(deviceId || saved || undefined); if (!m || call.live !== me) return;
    $('micSelect').hidden = m.devices.length < 2;
    $('micSelect').innerHTML = m.devices.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || `Mic ${i + 1}`)}</option>`).join('');
    const now = m.devices.find((d) => d.deviceId === m.deviceId) || m.devices.find((d) => m.label.includes(d.label)); if (now) $('micSelect').value = now.deviceId;
    $('micSelect').onchange = () => { const id = $('micSelect').value; try { localStorage.setItem('mic', id); } catch { /* ignore */ } openMic(id); };
    setMic(true, MIC_ON); $('btnMute').hidden = false; $('btnMute').textContent = 'Mute'; }
  catch (e) { if (call.live === me) setMic(false, e.name === 'NotAllowedError' ? 'Mic blocked. Allow it in the address bar, or type below.' : 'No mic found. Type below or tap a question.'); }
}
function bubble(role, text, final) {
  const ui = call.ui;
  if (!ui[role]) ui[role] = addLine($('callLines'), role, '');
  ui[role].textContent = text; $('callLines').scrollTop = $('callLines').scrollHeight;
  if (final) ui[role] = null;
}
function onLive(ev) {
  switch (ev.type) {
    case 'notice_done': if (!call.consented) setStatus('Waiting for your answer'); break;
    case 'live': openInputs(); setStatus('Connected · AI assistant'); openMic(); break;
    case 'caller': call.ui.assistant = null; bubble('caller', ev.text, true); setStatus(`Connected · ${ev.lang === 'es' ? 'Español' : 'English'}`); break;
    case 'assistant': bubble('assistant', ev.text, ev.final); break;
    case 'tool': if (ev.tool !== 'end_call') addLine($('callLines'), 'event', eventLabel(ev)); refreshSide(); break;
    case 'life_safety': setStatus('Emergency guidance given'); break;
    case 'resumed': setStatus('Reconnected'); break;
    case 'mic_silent': setMic(true, 'This mic is silent. Pick another one below.'); break;
    case 'mic_ok': setMic(true, MIC_ON); break;
    case 'ended': call.live.whenQuiet().then(() => { if (!call.ended) { addLine($('callLines'), 'event', eventLabel({ tool: 'end_call', result: { ok: true } })); endCall(ev.reason === 'time_limit' ? 'Call ended (time limit)' : 'Call ended'); } }); break;
    case 'error': case 'closed':
      if (call.ended || !call.active) break;
      call.live.stop(); call.live = null; $('btnMute').hidden = true; setLevel('ai', 0); setMic(false, 'Voice line dropped. Type below to carry on.');
      if (!call.consented) setStatus('Waiting for your answer');
      else { openInputs(); setStatus('Voice line dropped · typing still works'); }
      break;
    default:
  }
}
const setLevel = (who, v) => $('orb').style.setProperty(who === 'ai' ? '--ai' : '--me', Math.min(1, v).toFixed(2));
function submitTyped(v) {
  if (!v.trim() || !call.active || call.ended) return;
  if (call.live) call.live.sendText(v.trim()); else { speech.tts.cancel(); sendTurn(v, 'typed'); }
}

/* ---- Next to the call: the caller's phone and the host stand, updating as things happen ---- */
let sideTimer = null;
function startSide(c) { $('sideNumber').textContent = c.caller_display || 'no caller ID'; $('sideDash').href = `/dashboard.html?biz=${encodeURIComponent(bizId)}`; $('sideStandTitle').textContent = biz.kind === 'restaurant' ? 'Host stand' : 'Office'; clearInterval(sideTimer); sideTimer = setInterval(refreshSide, 2000); refreshSide(); }
async function refreshSide() {
  if (!call.phone) return;
  const id = call.id;
  const [p, d] = await Promise.all([api('GET', `/api/phone/${call.phone}`), api('GET', `/api/dashboard/${bizId}`)]).catch(() => []);
  if (!p || id !== call.id) return;
  const msgs = p.threads.flatMap((t) => (t.business_id === bizId ? t.messages : []));
  $('sideTexts').innerHTML = msgs.map((m) => `<div class="bubble ${m.direction}">${esc(m.body)}</div>`).join('') || '<p class="side-empty">Ask for the order link or a table and the text lands here.</p>';
  $('sideTexts').scrollTop = $('sideTexts').scrollHeight;
  const tickets = [...d.tasks.filter((t) => t.conversation_id === id).map((t) => ({ id: t.id, guest: t.name, ask: t.kind === 'reservation_request' && t.status === 'open', title: t.kind === 'reservation_request' ? `Table for ${t.party_size}` : t.kind === 'callback' ? 'Call back' : 'Message', sub: [t.name, t.requested_time || t.body].filter(Boolean).join(', '), status: t.kind !== 'reservation_request' ? (t.urgent ? 'urgent' : 'new') : t.status === 'open' ? 'needs an answer' : t.status })),
    ...d.jobs.filter((j) => j.conversation_id === id).map((j) => ({ title: j.job_type, sub: `${j.name}, ${j.slot_label}`, status: 'booked' }))];
  const html = tickets.map((t) => `<div class="ticket ${t.ask ? 'fresh' : ''}"><div class="top"><span>${esc(t.title)}</span><span class="pill ${['confirmed', 'booked'].includes(t.status) ? 'ok' : ['urgent', 'declined'].includes(t.status) ? 'bad' : 'warn'}">${esc(t.status)}</span></div><div>${esc(t.sub)}</div>${t.ask ? `<div class="row"><button class="primary" data-ans="confirm" data-id="${t.id}" data-guest="${esc(t.guest)}">Confirm table</button><button data-ans="decline" data-id="${t.id}" data-guest="${esc(t.guest)}">No table</button></div>` : ''}</div>`).join('') || '<p class="side-empty">Requests from this call show up here for your team.</p>';
  if ($('sideTickets').dataset.sig !== html) { $('sideTickets').innerHTML = html; $('sideTickets').dataset.sig = html; }
}
$('sideTickets').onclick = async (e) => {
  const b = e.target.closest('[data-ans]'); if (!b) return;
  b.disabled = true;
  try { await answerRequest(api, b.dataset.id, b.dataset.ans, b.dataset.guest); } catch (err) { addLine($('callLines'), 'event', err.message); }
  b.disabled = false; refreshSide();
};

function listen() {
  if (!call.active || call.ended) return;
  if (!speech.stt.supported) { setMic(false, 'Speech recognition not available in this browser. Type below.'); return; }
  let interimEl = null;
  setMic(true, 'Listening…');
  call.stopListen = speech.stt.listen({
    onInterim: (t) => { if (!interimEl) interimEl = addLine($('callLines'), 'caller', t, 'interim'); else interimEl.textContent = t; },
    onFinal: (t) => { interimEl?.remove(); interimEl = null; sendTurn(t, 'stt'); },
    onEnd: (gotText) => { setMic(false, 'Mic off'); interimEl?.remove(); if (!gotText && call.active && !call.ended && !call.busy) setTimeout(listen, 250); },
    onError: (e) => { setMic(false, `Mic: ${e.message}`); },
  });
}

async function sendTurn(text, source) {
  if (!text.trim() || call.busy) return;
  call.busy = true; speech.stt.stop();
  addLine($('callLines'), 'caller', text);
  setStatus('Assistant is thinking…');
  try {
    const r = await api('POST', '/api/turn', { conversation_id: call.id, text, source, lang: activeLang });
    if (r.lang) applyLang(r.lang);
    for (const ev of r.events || []) addLine($('callLines'), 'event', eventLabel(ev));
    addLine($('callLines'), 'assistant', r.reply);
    setStatus(r.life_safety ? 'Emergency guidance given' : `Connected · AI assistant (${(r.lang || activeLang).toUpperCase()})`);
    if (!useLive()) await speech.tts.speak(r.reply); // after a dropped live line: text only, never a robot voice
    if (r.ended) return endCall('Call ended');
  } catch (e) {
    addLine($('callLines'), 'event', `Error: ${e.message}`);
  } finally { call.busy = false; }
  if (!useLive()) listen();
}

function eventLabel(ev) {
  const r = ev.result || {};
  switch (ev.tool) {
    case 'check_availability': return `Checked the calendar: ${r.slots?.length ?? 0} open times`;
    case 'book_estimate': return r.ok ? `Visit booked: ${r.slot_label}` : `Not booked: ${r.error}`;
    case 'send_order_link': return r.ok ? (r.text_status === 'sent' ? 'Order link texted to the caller' : `Order link: ${r.text_status}`) : `Order link not sent: ${r.error}`;
    case 'request_reservation': return r.ok ? 'Table request sent to the host stand' : `Request not sent: ${r.error}`;
    case 'request_callback': return r.ok ? `${r.urgent ? 'Urgent callback' : 'Callback'} requested` : `Not saved: ${r.error}`;
    case 'take_message': return r.ok ? 'Message saved for the team' : `Not saved: ${r.error}`;
    case 'end_call': return 'Call finished';
    default: return ev.tool;
  }
}

async function endCall(label = 'Call ended') {
  call.ended = true; call.active = false;
  speech.stt.stop(); speech.tts.cancel();
  call.live?.stop(); call.live = null; setLevel('ai', 0); setLevel('me', 0); $('btnMute').hidden = true; $('micSelect').hidden = true; $('btnHang').textContent = 'Close';
  for (const id of ['consentKeys', 'tryLines', 'callTypeForm']) $(id).hidden = true;
  setMic(false, 'Mic off'); setStatus(label);
  if (call.id) api('POST', `/api/conversations/${call.id}/hangup`).catch(() => {});
}

const dial = () => startCall().catch((e) => setStatus(e.message));
$('navCall').onclick = dial;
$('btnContinue').onclick = () => consent('yes', 'button');
$('btnZero').onclick = () => consent('no', 'keypad');
document.addEventListener('keydown', (e) => { if (e.key === '0' && !$('consentKeys').hidden && document.activeElement.tagName !== 'INPUT') consent('no', 'keypad'); });
// First press hangs up and leaves the texts and tickets on screen. Second press closes.
$('btnHang').onclick = async () => {
  if (!call.ended && call.consented) { await endCall('Call ended'); refreshSide(); return; }
  if (!call.ended) await endCall('Call ended');
  clearInterval(sideTimer); $('callModal').classList.remove('open'); call.consented = false;
};
$('btnMute').onclick = () => { if (!call.live) return; const off = call.live.toggleMute(); $('btnMute').textContent = off ? 'Unmute' : 'Mute'; setMic(!off, off ? 'Muted' : 'Mic on. Just talk, you can interrupt.'); };
$('callTypeForm').onsubmit = (e) => { e.preventDefault(); const v = $('callTypeInput').value; $('callTypeInput').value = ''; submitTyped(v); };
$('msgForm').onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api('POST', `/api/conversations/${call.id}/message`, { name: $('msgName').value, callback_phone: $('msgPhone').value, message: $('msgBody').value });
    $('msgForm').hidden = true; $('callNotice').textContent = 'Thanks. Your message was passed to a person on the team.'; await endCall('Message sent'); refreshSide();
  } catch (err) { $('callNotice').textContent = err.message; }
};

/* ---------------- Web chat (scene F) ---------------- */
const chat = { id: null, consented: false, busy: false, ended: false };
async function openChat() {
  $('chatPanel').classList.add('open');
  if (chat.id) return;
  const c = await api('POST', '/api/conversations', { business_id: bizId, channel: 'chat' });
  chat.id = c.id;
  const box = document.createElement('div'); box.className = 'notice';
  box.innerHTML = `<div>${esc(c.notice)}</div><div class="row" style="margin-top:8px"><button class="primary" id="chatYes">Continue</button><button id="chatNo">0 · Message a person</button></div>`;
  $('chatBody').appendChild(box);
  $('chatYes').onclick = () => chatConsent('yes', box);
  $('chatNo').onclick = () => chatConsent('no', box);
}
async function chatConsent(decision, box) {
  const r = await api('POST', `/api/conversations/${chat.id}/consent`, { decision, method: 'button' });
  box.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  chat.consented = true;
  if (decision === 'no') {
    chat.messageOnly = true;
    addLine($('chatBody'), 'event', 'Message for a person: type your name, a 555-01XX callback number and your message. Not processed by AI.');
    $('chatInput').placeholder = 'Name, number and message…';
  } else addLine($('chatBody'), 'assistant', r.greeting);
  $('chatInput').disabled = false; $('chatSend').disabled = false; $('chatInput').focus();
}
$('chatForm').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('chatInput').value.trim(); if (!text || chat.busy || chat.ended) return;
  $('chatInput').value = ''; addLine($('chatBody'), 'caller', text);
  chat.busy = true;
  try {
    if (chat.messageOnly) {
      const phone = (text.match(/(\(?\d{3}\)?[\s.-]?)?\d{3}[\s.-]?\d{4}/) || [''])[0];
      await api('POST', `/api/conversations/${chat.id}/message`, { message: text, callback_phone: phone || undefined });
      addLine($('chatBody'), 'event', 'Sent to a person on the team.'); chat.ended = true;
    } else {
      const r = await api('POST', '/api/turn', { conversation_id: chat.id, text, source: 'typed' });
      for (const ev of r.events || []) addLine($('chatBody'), 'event', eventLabel(ev));
      addLine($('chatBody'), 'assistant', r.reply);
      if (r.ended) { chat.ended = true; $('chatInput').disabled = true; $('chatSend').disabled = true; }
    }
  } catch (err) { addLine($('chatBody'), 'event', `Error: ${err.message}`); }
  chat.busy = false;
};
const showChat = () => openChat().catch((e) => addLine($('chatBody'), 'event', e.message));
$('chatFab').onclick = () => ($('chatPanel').classList.contains('open') ? $('chatPanel').classList.remove('open') : showChat());
$('chatClose').onclick = () => $('chatPanel').classList.remove('open');

init().catch((e) => { document.body.insertAdjacentHTML('afterbegin', `<p style="color:red">${esc(e.message)}</p>`); });
