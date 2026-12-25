// Draws the business's website from its confirmed facts. Unconfirmed facts are simply not shown here.
import { api, esc } from './api.js';
import { icon } from './ui.js';
const T = {
  en: { menu: 'Menu', visit: 'Visit', call: 'Call us', chat: 'Chat with us', hours: 'Hours', find: 'Find us', parking: 'Parking', good: 'Good to know', options: 'Dining options', specials: 'Specials', table: 'Want a table?', tablesub: 'Call and ask. We answer in English and Spanish.', sub: 'Call or chat with us in English or Spanish.', soon: 'Ask us about today\'s menu.', head: 'Come eat with us.' },
  es: { menu: 'Menú', visit: 'Visítanos', call: 'Llámanos', chat: 'Escríbenos', hours: 'Horario', find: 'Dónde estamos', parking: 'Estacionamiento', good: 'Bueno saber', options: 'Opciones', specials: 'Especiales', table: '¿Quieres una mesa?', tablesub: 'Llama y pide la tuya. Contestamos en español e inglés.', sub: '', soon: '', head: '' },
};
const ES_DAY = { Mon: 'Lun', Tue: 'Mar', Wed: 'Mié', Thu: 'Jue', Fri: 'Vie', Sat: 'Sáb', Sun: 'Dom', Closed: 'Cerrado', Monday: 'lunes' };
const split = (s) => { const out = []; let d = 0, cur = ''; for (const c of s) { if (c === '(') d++; if (c === ')') d--; if (c === ',' && !d) { out.push(cur); cur = ''; } else cur += c; } return [...out, cur].map((x) => x.trim().replace(/^and /i, '')).filter(Boolean); };
const plain = (s) => String(s || '').replace(/\s*\((synthetic )?demo\)/gi, '');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function hoursRows(text, lang = 'en') {
  const rows = split(text).map((p) => p.match(/^((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|Daily)[a-z]*(?:\s*[-–&]\s*[A-Z][a-z]+)?)\s*:?\s+(.+)$/) || p.match(/^(Closed)\s+(.+)$/i)).map((m) => (m ? (/^closed$/i.test(m[1]) ? [m[2], 'Closed'] : [m[1], m[2]]) : null));
  const es = (s) => (lang === 'es' ? s.replace(/[A-Za-z]+/g, (w) => ES_DAY[w === 'Monday' ? 'Mon' : w] || w) : s);
  return rows.every(Boolean) ? `<dl class="hours">${rows.map(([d, t]) => `<dt>${esc(es(d))}</dt><dd>${esc(es(t))}</dd>`).join('')}</dl>` : `<p>${esc(text)}</p>`;
}

export async function drawPage(biz, lang, el) {
  const site = biz.site || {}, es = lang === 'es' && site.es, t = T[es ? 'es' : 'en'], k = biz.known;
  document.documentElement.lang = es ? 'es' : 'en';
  document.body.classList.add(`t-${site.theme || (biz.kind === 'restaurant' ? 'brick' : 'navy')}`);
  const btns = `<div class="row"><button class="light big" id="heroCall">${icon('phone')}${t.call}</button><button class="ghost big" id="heroChat">${icon('chat')}${t.chat}</button></div>`;
  if (biz.kind !== 'restaurant') return contractor(biz, el, btns);
  const v = (f) => plain((es && es[f]) || k[f]);
  const dishes = site.dishes?.map((d, i) => ({ ...d, name: es ? es.dishes[i][0] : d.name, desc: es ? es.dishes[i][1] : d.desc }));
  const menu = dishes ? `<div class="dishes">${dishes.map((d) => `<article class="dish"><img src="${esc(d.img)}" alt="${esc(d.name)}" loading="lazy"><h3 class="display">${esc(d.name)}</h3><p>${esc(d.desc)}</p></article>`).join('')}</div>`
    : k.menu_highlights ? `<ul class="menu-list display">${split(k.menu_highlights).map((d) => `<li>${esc(cap(d))}</li>`).join('')}</ul>` : `<p>${t.soon}</p>`;
  const card = k.hours ? `<aside class="hero-card"><h2 class="display">${t.hours}</h2>${hoursRows(k.hours, es ? 'es' : 'en')}</aside>` : '';
  const visit = [['address', t.find], ['parking', t.parking], ['services', t.options], ['good_to_know', t.good]].filter(([f]) => k[f]);
  el.innerHTML = `<header class="hero">${site.hero ? `<div class="hero-img" style="background-image:url(${esc(site.hero)})"></div>` : ''}<div class="wrap"><div><h1 class="display">${esc((es ? es.tagline : site.tagline) || t.head)}</h1><p class="sub">${esc((es ? es.intro : site.intro) || t.sub)}</p>${btns}</div>${card}</div></header>
    <section class="sec" id="menu"><div class="wrap"><h2 class="display">${t.menu}</h2>${menu}</div></section>
    ${k.specials ? `<section class="special"><div class="wrap">${site.special_img ? `<img src="${esc(site.special_img)}" alt="Ceviche">` : ''}<div class="tx"><h2>${t.specials}</h2><p class="display">${esc(cap(v('specials')))}</p></div></div></section>` : ''}
    ${visit.length ? `<section class="sec" id="visit"><div class="wrap"><h2 class="display">${t.visit}</h2><div class="visit">${visit.map(([f, l]) => `<div><h3>${l}</h3><p>${esc(v(f))}</p></div>`).join('')}</div></div></section>` : ''}
    <section class="cta"><div class="wrap"><div><h2 class="display">${t.table}</h2><p>${t.tablesub}</p></div><button class="primary big" data-call>${icon('phone')}${t.call}</button></div></section>
    <footer class="foot"><div class="wrap">${esc(biz.name)}${k.address ? ` · ${esc(plain(k.address))}` : ''}</div></footer>`;
  return t;
}

async function contractor(biz, el, btns) {
  const d = await api('GET', `/api/dashboard/${biz.id}`).catch(() => null);
  const days = (d?.calendar || []).map((x) => ({ label: x.label, open: x.slots.filter((s) => s.state === 'open' && s.start > d.now + 3600000).slice(0, 3) })).filter((x) => x.open.length).slice(0, 3);
  const k = biz.known, info = [['services', 'What we do'], ['service_area', 'Where we work'], ['hours', 'Hours'], ['address', 'Find us']].filter(([f]) => k[f]);
  el.innerHTML = `<header class="hero"><div class="wrap"><div><h1 class="display">Something need fixing? Let's take a look.</h1><p class="sub">Tell us what is going on. We'll find a time to come see it and text you the details.</p>${btns}</div>
      ${days.length ? `<aside class="hero-card"><h2 class="display">Next open estimate visits</h2><div class="slots">${days.map((x) => `<div class="day"><b>${esc(x.label)}</b><div class="row">${x.open.map((s) => `<button type="button" data-call>${esc(s.time)}</button>`).join('')}</div></div>`).join('')}</div><p class="small muted" style="margin-top:14px">Demo calendar. Call and ask for the time you want.</p></aside>` : ''}</div></header>
    <section class="sec"><div class="wrap"><h2 class="display">How it works</h2><ol class="steps"><li><h3>Call or chat, any hour</h3><p>Describe the problem in your own words. No forms.</p></li><li><h3>Pick a time</h3><p>We check the calendar while you're on the line and book the visit.</p></li><li><h3>Get a text</h3><p>Your day, time and address, confirmed in writing.</p></li></ol></div></section>
    ${info.length ? `<section class="sec" id="visit"><div class="wrap"><div class="visit">${info.map(([f, l]) => `<div><h3>${l}</h3><p>${esc(k[f])}</p></div>`).join('')}</div></div></section>` : ''}
    <section class="cta"><div class="wrap"><div><h2 class="display">Ready when you are</h2><p>Smell gas or see sparks? Get out and call 911 first.</p></div><button class="primary big" data-call>${icon('phone')}Call us</button></div></section>
    <footer class="foot"><div class="wrap">${esc(biz.name)}</div></footer>`;
  return T.en;
}
