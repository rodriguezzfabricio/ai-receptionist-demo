// Shared by every page: icons, presenter tabs, "who is this?" prompt, toast.
import { esc } from './api.js';
const P = {
  phone: '<path d="M6 3h3l1.6 4.4-2 1.5a12 12 0 0 0 6.5 6.5l1.5-2L21 15v3a3 3 0 0 1-3.2 3A16 16 0 0 1 3 6.200 3 3 0 0 1 6 3z"/>', chat: '<path d="M4 5h16v11H9l-5 4z"/>', home: '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>',
  table: '<path d="M3 9h18M5 9l-1 11M19 9l1 11M12 9v11M7 5h10"/>', job: '<path d="M4 8h16v11H4zM9 8V5h6v3M4 13h16"/>', cal: '<path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4"/>', send: '<path d="M4 12l16-8-6 16-3-6z"/>', book: '<path d="M5 4h14v16H5zM9 9h6M9 13h6"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>', gear: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>', check: '<path d="M5 13l4 4L19 7"/>', mic: '<path d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3"/>', alert: '<path d="M12 4l9 16H3zM12 10v4M12 17h.01"/>',
};
export const icon = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${P[n] || ''}</svg>`;
export function demoTabs(el, page, biz) {
  const q = biz ? `?biz=${encodeURIComponent(biz)}` : '';
  el.innerHTML = [['home', '/', 'All demos'], ['site', `/site.html${q}`, 'Website'], ['dash', `/dashboard.html${q}`, 'Dashboard'], ['phone', `/phone.html${q}`, "Caller's phone"]]
    .map(([k, h, l]) => `<a href="${h}"${k === page ? ' aria-current="page"' : ''}>${l}</a>`).join('');
}
export const store = { get(k) { try { return localStorage.getItem(k) || ''; } catch { return ''; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
// Every text a person approves carries a name. Asked once, then remembered. Resolves to '' if they cancel.
export function askName(force = false) {
  const saved = store.get('approver').trim();
  if (saved.length >= 2 && !force) return Promise.resolve(saved);
  return new Promise((done) => {
    const d = document.createElement('dialog');
    d.innerHTML = `<form method="dialog"><h2>Who's answering?</h2><p class="muted">Your name goes on the record next to every text you approve.</p><label class="f">Your name<input name="n" required minlength="2" maxlength="60" autocomplete="off" value="${esc(saved)}"></label><div class="row"><button type="button" value="x">Cancel</button><button class="primary" value="ok">Continue</button></div></form>`;
    document.body.append(d); let name = '';
    d.querySelector('[value=x]').onclick = () => d.close();
    d.querySelector('form').onsubmit = () => { name = d.querySelector('input').value.trim(); if (name.length >= 2) store.set('approver', name); else name = ''; };
    d.onclose = () => { d.remove(); done(name); }; d.showModal(); d.querySelector('input').focus();
  });
}
let tt;
export function toast(text) { document.querySelector('.toast')?.remove(); const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = text; (document.querySelector('dialog[open]') || document.body).append(t); clearTimeout(tt); tt = setTimeout(() => t.remove(), 4500); }
// The host answers a table request: used by the dashboard and by the ticket next to a live call.
export async function answerRequest(api, id, decision, guest) {
  const name = await askName(); if (!name) return false;
  const r = await api('POST', `/api/requests/${id}/respond`, { decision, approver_name: name });
  toast(r.text === 'delivered' ? `${decision === 'confirm' ? 'Confirmed' : 'Declined'}. ${guest || 'The guest'} got a text.` : r.text === 'held' ? 'Saved. The text goes out at 8 AM (no texts at night).' : 'Saved, but the text was blocked. See Activity.');
  return true;
}
