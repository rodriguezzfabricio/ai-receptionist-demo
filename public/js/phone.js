// Scene C / E: simulated caller's phone. Shows only what passed the outbound gate.
import { api, qs, esc, fmtTime } from './api.js';

import { demoTabs, toast } from './ui.js';

const $ = (id) => document.getElementById(id);
let phone = qs('phone');
const only = qs('biz'); // opened from one business: show only its texts
let sig = '';

async function loadPhones() {
  const list = await api('GET', `/api/phone${qs('biz') ? `?biz=${encodeURIComponent(qs('biz'))}` : ''}`);
  if (!phone && list.length) phone = list[0].phone;
  const opts = list.map((p) => `<option value="${p.phone}" ${p.phone === phone ? 'selected' : ''}>${esc(p.display)}${p.name ? `, ${esc(p.name)}` : ''}</option>`).join('');
  if ($('phoneSelect').dataset.sig !== opts) { $('phoneSelect').innerHTML = opts || '<option>No numbers yet</option>'; $('phoneSelect').dataset.sig = opts; }
}
$('phoneSelect').onchange = () => { phone = $('phoneSelect').value; history.replaceState(null, '', `?phone=${phone}${only ? `&biz=${encodeURIComponent(only)}` : ''}`); sig = ''; load(); };

async function load() {
  await loadPhones();
  if (!phone) return;
  const d = await api('GET', `/api/phone/${phone}`);
  if (only) d.threads = d.threads.filter((t) => t.business_id === only);
  $('myNumber').textContent = d.display;
  const businesses = (await api('GET', '/api/businesses')).filter((b) => !only || b.id === only);
  const replyOpts = businesses.map((b) => `<option value="${b.id}">Reply to ${esc(b.name)}</option>`).join('');
  if ($('replyTo').dataset.sig !== replyOpts) {
    $('replyTo').innerHTML = replyOpts; $('replyTo').dataset.sig = replyOpts;
    if (d.threads[0]) $('replyTo').value = d.threads[0].business_id;
  }
  const s = JSON.stringify(d);
  if (s === sig) return; sig = s;
  $('msgs').innerHTML = d.threads.length ? d.threads.map((t) => `<div class="thread-title">${esc(t.business_name)}</div>`
    + t.messages.map((m) => `<div class="bubble ${m.direction}">${esc(m.body)}<span class="t">${esc(fmtTime(m.at))}</span></div>`).join('')
    + (t.opted_out ? '<div class="optout">You opted out. This business can no longer text you.</div>' : '')).join('')
    : '<p class="muted small" style="text-align:center">No messages yet.</p>';
  $('msgs').scrollTop = $('msgs').scrollHeight;
}

$('replyForm').onsubmit = async (e) => {
  e.preventDefault();
  const body = $('replyText').value.trim(); if (!body || !phone) return;
  $('replyText').value = '';
  try { await api('POST', '/api/sms/inbound', { business_id: $('replyTo').value, phone, body }); } catch (err) { toast(err.message); }
  load();
};

demoTabs($('demoTabs'), 'phone', qs('biz'));
load().catch(() => {});
setInterval(() => load().catch(() => {}), 2000);
