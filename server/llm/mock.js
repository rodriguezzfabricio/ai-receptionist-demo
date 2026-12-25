// LLM_MODE=mock: scripted fake speaking the exact OpenAI/DeepSeek wire format.
// Supports both contractor estimate-booking AND bilingual (EN/ES) restaurant receptionist flows.
import { isLifeSafety, wantsPerson, detectLanguage } from '../safety.js';
import { isTbd } from '../facts.js';

const JOBS = [
  [/\bleak/i, 'Leak repair'], [/\bwindow/i, 'Window repair'], [/\bdoor/i, 'Door repair'], [/\bdeck\b/i, 'Deck repair'],
  [/\broof|shingle/i, 'Roof repair'], [/\bgutter/i, 'Gutter repair'], [/\bdrywall|ceiling crack|hole in (the|my) wall/i, 'Drywall repair'],
  [/\bsiding/i, 'Siding repair'], [/\bfence/i, 'Fence repair'], [/\bfloor/i, 'Flooring'], [/\bporch/i, 'Porch repair'],
  [/\bstairs?\b|\bsteps\b/i, 'Stair repair'], [/\bpaint/i, 'Painting'], [/\bkitchen/i, 'Kitchen remodel'],
  [/\bbath(room)?\b/i, 'Bathroom remodel'], [/\bbasement/i, 'Basement work'], [/\baddition\b/i, 'Home addition'],
  [/\bmaintenance|handyman|repairs?\b|fix\b/i, 'General repair'],
];
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WINDOW_RE = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|next week|this week|morning|afternoon|asap|as soon as possible|any ?time|whenever|soonest|earliest)\b/i;
const PHONE_RE = /(\(?\d{3}\)?[\s.-]?)?\d{3}[\s.-]?\d{4}/;
const ADDRESS_RE = /\b\d{1,6}\s+[A-Za-z0-9.' -]+?\b(street|st|avenue|ave|road|rd|lane|ln|drive|dr|court|ct|way|place|pl|boulevard|blvd|circle|cir|terrace|ter|pike|parkway|pkwy|trail|row)\b\.?(,\s*[A-Za-z .]+)?/i;
const NAME_RE = /(?:[Mm]y name is|[Mm]y name's|[Tt]his is|[Ii]t's|[Ii]t is|[Ii]'m|[Ii] am|[Nn]ame is)\s+([A-Z][a-z'-]+(?:\s+[A-Z][a-z'-]+)?)/;
const ES_NAME_RE = /(?:[Mm]i nombre es|[Mm]e llamo|[Ss]oy)\s+([A-Za-zÁÉÍÓÚÑáéíóúñ'-]+(?:\s+[A-Za-zÁÉÍÓÚÑáéíóúñ'-]+)?)/;
const NAME_STOPWORDS = new Set(['looking', 'calling', 'trying', 'hoping', 'having', 'good', 'great', 'fine', 'sorry', 'ready', 'asking', 'hungry', 'interested', 'sauce']);
const NUM_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6,
  siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12,
};
const BYE_RE = /\b(bye|goodbye|that's all|that is all|that's it|nothing else|no,? thanks?|no thank you|all set|i'm good|im good|have a good|adi[oó]s|chao|hasta luego|eso es todo|nada m[aá]s|muchas gracias|no gracias)\b/i;
const YES_RE = /\b(yes|yeah|yep|sure|ok|okay|that works|sounds good|perfect|great|please do|go ahead|book it|s[ií]|claro|perfecto|por favor)\b/i;
const FACT_Q_RE = /\b(how much|price|pricing|cost|charge|quote|where are you|located|location|your address|licen[cs]ed|insured|reviews?|how long have you|service area|do you (serve|cover|come to)|what are your hours|are you open)\b/i;

// Restaurant intents (EN + ES)
const ORDER_RE = /\b(order|takeout|take out|to[- ]?go|pickup|pick up|delivery|toast|ordenar|pedir|pedido|para llevar|domicilio)\b/i;
const RESERVE_RE = /\b(reserv\w*|table|book a table|party of|seating|mesa)\b/i;
const HOURS_RE = /\b(hours|open|close|closing|schedule|horario|horarios|abierto|abiertos|cierran|a qu[eé] hora)\b/i;
const MENU_RE = /\b(menu|food|eat|special|dish|gluten|vegan|vegetarian|empanada|men[uú]|comida|platos?|vegetariano|sin gluten)\b/i;
const PARKING_RE = /\b(park|parking|address|located|where are you|estacionamiento|parqueo|direcci[oó]n|ubicaci[oó]n|d[oó]nde est[aá]n)\b/i;
const PRICE_Q_RE = /\b(how much|price|pricing|cost|cu[aá]nto cuesta|precio|precios)\b/i;
const REST_TIME_RE = /\b(tonight|tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|hoy|ma[nñ]ana|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)|a las \d{1,2})\b/i;

let counter = 0;
const toolCall = (name, args) => ({ id: `call_mock_${++counter}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const reply = (content) => ({ id: `mock-${++counter}`, model: 'mock', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] });
const callReply = (calls) => ({ id: `mock-${++counter}`, model: 'mock', choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: calls } }] });

const titleCase = (s) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
const firstName = (n) => (n || '').split(/\s+/)[0];

// ---------------- Bilingual Restaurant Mock Engine ----------------
function readRestaurantState(messages) {
  const s = {
    lang: 'en', intent: null, name: null, phone: null, partySize: null, requestedTime: null,
    orderSent: false, reserved: false, callbackDone: false, wantsCallback: false,
    lifeSafety: false, phoneRejected: false,
  };
  let lastAssistant = '';
  const toolNames = {};
  for (const m of messages) {
    if (m.role === 'system') { if (/ACTIVE ALERT: .*life-safety/.test(m.content)) s.lifeSafety = true; continue; }
    if (m.role === 'assistant') {
      if (m.content) lastAssistant = m.content;
      for (const c of m.tool_calls || []) toolNames[c.id] = c.function.name;
      continue;
    }
    if (m.role === 'tool') {
      const name = toolNames[m.tool_call_id];
      let r = {}; try { r = JSON.parse(m.content); } catch { /* ignore */ }
      if (name === 'send_order_link') {
        if (r.ok) { s.orderSent = true; s.intent = null; }
        else if (/number/i.test(r.error || '')) { s.phone = null; s.phoneRejected = true; }
        else { s.intent = null; }
      }
      if (name === 'request_reservation') {
        if (r.ok) { s.reserved = true; s.intent = null; }
        else if (/number/i.test(r.error || '')) { s.phone = null; s.phoneRejected = true; }
        else { s.intent = null; }
      }
      if (name === 'request_callback') {
        if (r.ok) s.callbackDone = true;
        else if (/number/i.test(r.error || '')) { s.phone = null; s.phoneRejected = true; }
      }
      continue;
    }
    if (m.role !== 'user') continue;
    const t = String(m.content || '');
    s.lang = detectLanguage(t, s.lang);
    if (isLifeSafety(t)) s.lifeSafety = true;
    if (wantsPerson(t)) s.wantsCallback = true;
    if (ORDER_RE.test(t) && !s.orderSent) s.intent = 'order';
    if (RESERVE_RE.test(t) && !s.reserved) s.intent = 'reserve';

    const ph = t.match(PHONE_RE);
    if (ph) { s.phone = ph[0]; s.phoneRejected = false; }

    // Party size (digits or EN/ES number words, e.g. "table for 4", "four", "cuatro personas")
    const wordKeys = Object.keys(NUM_WORDS).join('|');
    const pm = t.match(new RegExp(`(?:party of|table for|for|para)\\s+(\\d{1,2}|${wordKeys})\\b`, 'i'))
      || t.match(new RegExp(`\\b(\\d{1,2}|${wordKeys})\\s+(?:people|guests|persons|personas)\\b`, 'i'));
    if (pm) {
      const val = Number.isNaN(Number(pm[1])) ? NUM_WORDS[pm[1].toLowerCase()] : Number(pm[1]);
      if (val >= 1 && val <= 20) s.partySize = val;
    } else if (/how many|cu[aá]ntas personas/i.test(lastAssistant)) {
      const solo = t.match(new RegExp(`\\b(\\d{1,2}|${wordKeys})\\b`, 'i'));
      if (solo && !PHONE_RE.test(t)) {
        const val = Number.isNaN(Number(solo[1])) ? NUM_WORDS[solo[1].toLowerCase()] : Number(solo[1]);
        if (val >= 1 && val <= 20) s.partySize = val;
      }
    }

    // Requested time
    if (REST_TIME_RE.test(t) && (s.intent === 'reserve' || /day and time|qu[eé] d[ií]a y hora/i.test(lastAssistant))) {
      s.requestedTime = t.replace(PHONE_RE, '').trim().slice(0, 80);
    }

    // Name (strict against stopwords like "I'm looking" or "soy sauce")
    const nm = t.match(NAME_RE) || t.match(ES_NAME_RE);
    if (nm) {
      const firstWord = nm[1].trim().split(/\s+/)[0].toLowerCase();
      if (!NAME_STOPWORDS.has(firstWord) && !DAYS.includes(firstWord)) {
        s.name = titleCase(nm[1].trim());
      }
    } else if (/your (full )?name|tu nombre|su nombre|qu[eé] nombre/i.test(lastAssistant)) {
      const bare = t.replace(PHONE_RE, ' ').replace(/[,.!]/g, ' ').trim();
      const firstWord = bare.split(/\s+/)[0]?.toLowerCase() || '';
      if (bare && bare.split(/\s+/).length <= 4 && !/\d/.test(bare) && !NAME_STOPWORDS.has(firstWord)) {
        s.name = titleCase(bare);
      }
    }
  }
  return s;
}

function restaurantTurn(messages, meta) {
  const biz = meta?.business || { name: 'the restaurant' };
  const last = messages[messages.length - 1];
  const s = readRestaurantState(messages);
  const es = (meta?.lang || s.lang) === 'es';

  if (last.role === 'tool') {
    const prevAssistant = [...messages].reverse().find((m) => m.role === 'assistant' && m.tool_calls);
    const name = prevAssistant?.tool_calls?.find((c) => c.id === last.tool_call_id)?.function?.name;
    let r = {}; try { r = JSON.parse(last.content); } catch { /* ignore */ }
    if (name === 'send_order_link') {
      if (!r.ok) {
        if (/number/i.test(r.error || '')) {
          return reply(es
            ? 'Ese numero no funciono. En este demo solo aceptamos numeros ficticios 555-01XX. Cual es tu numero?'
            : "That number didn't work. This demo only accepts fictional 555-01XX numbers. What's the best number to text?");
        }
        return reply(es
          ? 'No pudimos enviar el enlace de orden ahora mismo. Puedo pasar un mensaje al equipo si gustas.'
          : "We couldn't text the ordering link right now. Would you like me to pass a message to the team?");
      }
      return reply(es
        ? `Listo, te envie el enlace para ordenar en linea al ${r.callback_phone} (${r.text_status}). Te puedo ayudar con algo mas?`
        : `Done! I texted the online ordering link to ${r.callback_phone} (${r.text_status}). Anything else I can help with?`);
    }
    if (name === 'request_reservation') {
      if (!r.ok) {
        return reply(es
          ? 'Ese numero no funciono. Usa un numero ficticio 555-01XX para el demo, por favor.'
          : "That number didn't work. Please use a fictional 555-01XX number for the demo.");
      }
      return reply(es
        ? `Perfecto, ${firstName(r.name)}. Envie tu solicitud de mesa para ${r.party_size} personas (${r.requested_time}) al anfitrion. No esta confirmada todavia hasta que el anfitrion te responda por mensaje al ${r.callback_phone}. Algo mas?`
        : `Got it, ${firstName(r.name)}. I sent your table request for ${r.party_size} (${r.requested_time}) to our host stand. It's not confirmed until the host texts you back at ${r.callback_phone}. Anything else I can help with?`);
    }
    if (name === 'request_callback') {
      if (!r.ok) {
        return reply(es
          ? 'Ese numero no funciono. Por favor dame un numero 555-01XX para el demo.'
          : "That number didn't work. Please give a fictional 555-01XX callback number.");
      }
      if (r.urgent) {
        return reply(es
          ? `Marque esto como urgente y avise al gerente para que te llame al ${r.callback_phone}. Por favor mantente a salvo y llama al 911.`
          : `I flagged this as urgent for the manager to call you at ${r.callback_phone}. Please stay safe and call 911.`);
      }
      return reply(es
        ? `Listo, pedi al gerente que te devuelva la llamada al ${r.callback_phone}. Algo mas?`
        : `Done. I asked the manager to call you back at ${r.callback_phone}. Anything else?`);
    }
    if (name === 'end_call') {
      return reply(es ? `Gracias por llamar a ${biz.name}. Hasta pronto!` : `Thanks for calling ${biz.name}. Have a great day!`);
    }
    return reply(es ? 'Perfecto.' : 'Okay.');
  }

  const t = String(last.content || '');

  // Life safety first
  if (isLifeSafety(t) && !s.callbackDone) {
    if (s.name && s.phone) return callReply([toolCall('request_callback', { name: s.name, callback_phone: s.phone, reason: `Emergency: ${t.slice(0, 160)}`, urgent: true })]);
    return reply(es
      ? 'Eso suena como una emergencia. Por favor sal del lugar ahora y llama al 911. Puedo avisar al gerente de inmediato. Cual es tu nombre y numero?'
      : "That sounds like an emergency. Please leave the building now and call 911. I can alert the manager right away. What's your name and callback number?");
  }
  if (s.lifeSafety && !s.callbackDone) {
    if (s.name && s.phone) return callReply([toolCall('request_callback', { name: s.name, callback_phone: s.phone, reason: 'Emergency reported by caller', urgent: true })]);
    if (!s.name) return reply(es ? 'Asegurate de estar a salvo. Cual es tu nombre?' : "Please make sure you're safe. What's your name?");
    return reply(es ? 'Cual es el mejor numero 555-01XX para que te llame el gerente?' : "What's the best 555-01XX number for the manager to call you back?");
  }

  // Wants a real person / manager
  if (s.wantsCallback && !s.callbackDone) {
    if (s.name && s.phone) return callReply([toolCall('request_callback', { name: s.name, callback_phone: s.phone, reason: 'Caller asked to speak with staff/manager', urgent: false })]);
    if (!s.name) return reply(es ? 'Claro, puedo pedir que alguien del equipo te llame. Cual es tu nombre?' : 'Sure, I can have a manager call you back. What is your full name?');
    return reply(es ? `Gracias, ${firstName(s.name)}. Cual es tu numero de telefono?` : `Thanks, ${firstName(s.name)}. What is the best callback number?`);
  }

  // Goodbye wrap-up
  if (BYE_RE.test(t) && (s.orderSent || s.reserved || s.callbackDone || messages.length > 3)) {
    const summary = s.reserved
      ? `Table request queued for ${s.name || 'caller'} (party of ${s.partySize}, ${s.requestedTime}).`
      : s.orderSent
        ? `Sent online ordering link by text to ${s.phone}.`
        : `Answered restaurant caller inquiry in ${es ? 'Spanish' : 'English'}.`;
    return callReply([toolCall('end_call', { summary })]);
  }

  // Language switch greeting only
  if (/^(hola|buenas|hablas espa[nñ]ol|en espa[nñ]ol|espa[nñ]ol por favor)[!.?]*$/i.test(t.trim())) {
    return reply(`Hola! Con mucho gusto te ayudo en espanol para ${biz.name}. Quieres horarios, menu, pedir en linea, o solicitar una mesa?`);
  }

  // Price question when TBD -> never invent price
  if (PRICE_Q_RE.test(t) && isTbd(biz.prices ?? 'TBD')) {
    return reply(es
      ? 'Los precios los confirma el equipo directamente. Quieres que te envie el enlace del menu en linea o solicitar una mesa?'
      : 'Pricing is something the team will confirm directly. Would you like me to text you our online ordering link or put in a table request?');
  }

  // Ordering flow
  if (s.intent === 'order' && !s.orderSent) {
    if (s.phone) return callReply([toolCall('send_order_link', { callback_phone: s.phone, language: es ? 'es' : 'en' })]);
    return reply(es
      ? 'Con gusto te envio el enlace para ordenar en linea por mensaje de texto. Cual es tu numero de telefono?'
      : "I'd be happy to text you our online ordering link right now. What's the best phone number to text?");
  }

  // Table reservation REQUEST flow (never auto-confirms)
  if (s.intent === 'reserve' && !s.reserved) {
    if (!s.partySize) return reply(es ? 'Con gusto envio tu solicitud de mesa al anfitrion. Para cuantas personas es?' : "I'd be glad to send a table request to our host stand. How many people is it for?");
    if (!s.requestedTime) return reply(es ? 'Que dia y hora prefieres para la mesa?' : 'What day and time would you like to request?');
    if (!s.name) return reply(es ? 'A que nombre pongo la solicitud?' : 'And what is your full name for the request?');
    if (!s.phone) return reply(es ? `Gracias, ${firstName(s.name)}. Cual es tu numero para que el anfitrion te confirme?` : `Thanks, ${firstName(s.name)}. What is the best phone number for the host to confirm?`);
    return callReply([toolCall('request_reservation', {
      name: s.name, callback_phone: s.phone, party_size: s.partySize, requested_time: s.requestedTime, language: es ? 'es' : 'en',
    })]);
  }

  // Direct FAQ answers from confirmed business facts
  const answers = [];
  if (HOURS_RE.test(t)) {
    answers.push(isTbd(biz.hours)
      ? (es ? 'El equipo confirmara el horario.' : 'The team will confirm our hours.')
      : (es ? `Nuestro horario es ${biz.hours}.` : `Our hours are ${biz.hours}.`));
  }
  if (MENU_RE.test(t)) {
    answers.push(isTbd(biz.menu_highlights)
      ? (es ? 'El equipo puede confirmar el menu.' : 'The team can confirm our menu.')
      : (es ? `Nuestros platos destacados incluyen ${biz.menu_highlights}.` : `Our highlights include ${biz.menu_highlights}.`));
  }
  if (PARKING_RE.test(t)) {
    const bits = [];
    if (!isTbd(biz.address)) bits.push(es ? `Estamos en ${biz.address}.` : `We are at ${biz.address}.`);
    if (biz.parking && !isTbd(biz.parking)) bits.push(es ? `Estacionamiento: ${biz.parking}.` : `Parking: ${biz.parking}.`);
    answers.push(bits.length ? bits.join(' ') : (es ? 'El equipo confirmara la direccion y estacionamiento.' : 'The team will confirm our address and parking.'));
  }
  if (answers.length) {
    const tail = es ? ' Quieres el enlace para pedir en linea o solicitar una mesa?' : ' Would you like our online ordering link texted to you, or a table request?';
    return reply(answers.join(' ') + tail);
  }

  return reply(es
    ? `Puedo ayudarte con horarios, menu, estacionamiento, enviarte el enlace para ordenar en linea, o enviar una solicitud de mesa al anfitrion de ${biz.name}. Que necesitas?`
    : `I can help with hours, menu highlights, parking, texting you the online ordering link, or sending a table request to ${biz.name}'s host stand. What can I help you with?`);
}

// ---------------- Contractor Mock Engine (existing, unchanged behavior) ----------------
function whatWasAsked(assistantText) {
  const t = (assistantText || '').toLowerCase();
  if (/your (full )?name/.test(t)) return 'name';
  if (/callback number|best number|phone number/.test(t)) return 'phone';
  if (/address/.test(t)) return 'address';
  if (/what day|day and time|mornings or afternoons/.test(t)) return 'window';
  if (/what can we help|what's going on|describe|tell me (a bit )?about/.test(t)) return 'description';
  return null;
}

function readState(messages) {
  const s = { name: null, phone: null, address: null, job_type: null, description: null, window: null,
    offered: null, booked: null, callbackDone: false, wantsCallback: false, lifeSafety: false, lastBookError: null, phoneRejected: false };
  let lastAssistant = '';
  const toolNames = {};
  for (const m of messages) {
    if (m.role === 'system') { if (/ACTIVE ALERT: .*life-safety/.test(m.content)) s.lifeSafety = true; continue; }
    if (m.role === 'assistant') {
      if (m.content) lastAssistant = m.content;
      if (/your full name/i.test(m.content || '')) s.askedName = true;
      for (const c of m.tool_calls || []) toolNames[c.id] = c.function.name;
      continue;
    }
    if (m.role === 'tool') {
      const name = toolNames[m.tool_call_id];
      let r = {}; try { r = JSON.parse(m.content); } catch { /* ignore */ }
      if (name === 'check_availability') s.offered = r.slots || [];
      if (name === 'book_estimate') {
        if (r.ok) { s.booked = r; s.offered = null; s.lastBookError = null; } else {
          s.lastBookError = r.error || 'error';
          if (/number/i.test(r.error || '')) { s.phone = null; s.phoneRejected = true; }
        }
      }
      if (name === 'request_callback' && r.ok) s.callbackDone = true;
      if (name === 'request_callback' && !r.ok && /number/i.test(r.error || '')) { s.phone = null; s.phoneRejected = true; }
      continue;
    }
    if (m.role !== 'user') continue;
    const t = String(m.content || '');
    const asked = whatWasAsked(lastAssistant);
    if (isLifeSafety(t)) s.lifeSafety = true;
    if (wantsPerson(t)) s.wantsCallback = true;
    const ph = t.match(PHONE_RE); if (ph) s.phone = ph[0];
    const nm = t.match(NAME_RE);
    const bare = t.replace(PHONE_RE, ' ').replace(/^\s*(it's|it is|this is|my name is|name's|i'm)\s+/i, '').replace(/[,.!]|\band\b|\bmy number is\b|\bnumber\b/gi, ' ').trim();
    if (nm && !DAYS.includes(nm[1].split(' ')[0].toLowerCase())) s.name = nm[1];
    else if (asked === 'name' && bare && bare.split(/\s+/).length <= 4 && !/\d/.test(bare)) s.name = titleCase(bare.replace(/\s+/g, ' '));
    const ad = t.match(ADDRESS_RE); if (ad) s.address = ad[0].trim();
    else if (asked === 'address' && /\d/.test(t)) s.address = t.replace(/^(it's|it is|the address is|address is)\s+/i, '').replace(/\.$/, '').trim();
    if (!s.job_type) {
      const j = JOBS.find(([re]) => re.test(t));
      if (j && !isLifeSafety(t)) { s.job_type = j[1]; s.description = t.slice(0, 240); }
    } else if (asked === 'description' && !s.description) s.description = t.slice(0, 240);
    const w = t.match(WINDOW_RE);
    if (w && (asked === 'window' || s.offered || s.address)) s.window = t.replace(/\.$/, '').slice(0, 80);
  }
  return s;
}

function todayFromSystem(messages) {
  const sys = messages.find((m) => m.role === 'system')?.content || '';
  const m = sys.match(/Today is (\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : new Date().toISOString().slice(0, 10);
}

function dateForWindow(win, today) {
  if (!win) return undefined;
  const lower = win.toLowerCase();
  const [y, mo, d] = today.split('-').map(Number);
  const base = new Date(Date.UTC(y, mo - 1, d));
  const plus = (n) => new Date(base.getTime() + n * 86400000).toISOString().slice(0, 10);
  if (/tomorrow/.test(lower)) return plus(1);
  if (/next week/.test(lower)) return plus(7 - base.getUTCDay() + 1);
  const di = DAYS.findIndex((dn) => lower.includes(dn));
  if (di >= 0) { let n = (di - base.getUTCDay() + 7) % 7; if (n === 0) n = 7; return plus(n); }
  return undefined;
}
const partOfDay = (win) => (/morning/i.test(win || '') ? 'morning' : /afternoon/i.test(win || '') ? 'afternoon' : 'any');

function pickSlot(text, slots) {
  const t = text.toLowerCase();
  const ord = [/\b(first|1st|earliest|earlier)\b/, /\b(second|2nd|middle)\b/, /\b(third|3rd|last|later one)\b/];
  for (let i = 0; i < ord.length; i++) if (ord[i].test(t) && slots[i]) return slots[i];
  const words = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, noon: 12 };
  const tm = t.match(/\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?\b/) || t.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon)\b/);
  if (tm) {
    const h = Number.isNaN(Number(tm[1])) ? words[tm[1]] : Number(tm[1]);
    const hit = slots.find((s) => new RegExp(`\\b${h}:${tm[2] || '00'}\\s`).test(s.label + ' '));
    if (hit) return hit;
  }
  const day = DAYS.find((dn) => t.includes(dn));
  if (day) { const hit = slots.find((s) => s.label.toLowerCase().startsWith(day)); if (hit) return hit; }
  if (YES_RE.test(t)) return slots[0];
  return null;
}

function nextQuestion(s) {
  if (!s.job_type) return 'What can we help you with? Just describe the project or problem.';
  if (!s.name) return s.askedName ? 'Can I get your full name?' : `Got it, ${s.job_type.toLowerCase()}. I can set up an estimate visit. Can I get your full name?`;
  if (!s.phone) return s.phoneRejected
    ? "Sorry, that number didn't work. This demo only takes fictional 555-01 numbers. What's the best callback number?"
    : `Thanks, ${firstName(s.name)}. What's the best callback number?`;
  if (!s.address) return "And what's the address where the work is?";
  if (!s.window) return 'What day and time works best for the estimate visit? Mornings or afternoons?';
  return null;
}

function conversationTurn(messages, meta) {
  const biz = meta?.business || { name: 'the business' };
  if (biz.kind === 'restaurant') return restaurantTurn(messages, meta);

  const voice = meta?.channel !== 'chat';
  const last = messages[messages.length - 1];
  const s = readState(messages);

  if (last.role === 'tool') {
    const prevAssistant = [...messages].reverse().find((m) => m.role === 'assistant' && m.tool_calls);
    const name = prevAssistant?.tool_calls?.find((c) => c.id === last.tool_call_id)?.function?.name;
    let r = {}; try { r = JSON.parse(last.content); } catch { /* ignore */ }
    if (name === 'check_availability') {
      if (!r.slots?.length) return reply("I don't see any open times then. Would a different day work?");
      const [a, b] = r.slots.slice(0, 2).map((x) => x.label);
      if (!b) return reply(`I have ${a}. Does that work?`);
      const [dayA, timeA] = a.split(' at '); const [dayB, timeB] = b.split(' at ');
      return reply(dayA === dayB ? `I have ${dayA} at ${timeA} or ${timeB}. Which works better?` : `I have ${a}, or ${b}. Which works better?`);
    }
    if (name === 'book_estimate') {
      if (!r.ok) {
        if (/number/i.test(r.error || '')) return reply("Sorry, that number didn't work. This demo only takes fictional 555-01 numbers. What's the best callback number?");
        if (/life-safety/i.test(r.error || '')) return reply("I can't book a visit for an emergency. Please get to safety and call 911. I can have the owner call you back.");
        return reply('Sorry, that time was just taken. Want me to check for other times?');
      }
      const tail = /held/.test(r.text_confirmation || '') ? "You'll get a text confirmation after 8 AM." : "You'll get a text confirmation.";
      return reply(`You're all set, ${firstName(r.name)}. Estimate visit for ${r.job_type.toLowerCase()} at ${r.service_address}, ${r.slot_label}. We'll reach you at ${r.callback_phone} if anything changes. ${tail}`);
    }
    if (name === 'request_callback') {
      if (!r.ok) return reply("Sorry, that number didn't work. This demo only takes fictional 555-01 numbers. What's the best callback number?");
      return reply(r.urgent
        ? `I've flagged this as urgent and asked the owner to call you back at ${r.callback_phone}. Please stay safe, and call 911 if anything gets worse.`
        : `Done. I've asked the owner to call you back at ${r.callback_phone}. Anything else I can help with?`);
    }
    if (name === 'take_message') return reply("Got it. I've passed your message to the team. Anything else?");
    if (name === 'end_call') return reply(voice ? `Thanks for calling ${biz.name}. Goodbye!` : `Thanks for reaching out to ${biz.name}. Have a good day!`);
    return reply('Okay.');
  }

  const t = String(last.content || '');
  if (isLifeSafety(t) && !s.callbackDone) {
    if (s.name && s.phone) return callReply([toolCall('request_callback', { name: s.name, callback_phone: s.phone, reason: `Possible emergency reported: ${t.slice(0, 160)}`, urgent: true })]);
    return reply("That sounds like an emergency. Please leave the house now and call 911, or your utility's emergency line from outside. I can't book a visit for this, but I can have the owner call you back. What's your name and the best number to reach you?");
  }
  if (s.lifeSafety && !s.callbackDone) {
    if (s.name && s.phone) return callReply([toolCall('request_callback', { name: s.name, callback_phone: s.phone, reason: 'Possible emergency reported by caller (see transcript)', urgent: true })]);
    if (!s.name) return reply("Please make sure you're somewhere safe. What's your name?");
    return reply(`Thanks, ${firstName(s.name)}. What's the best number for the owner to call you back?`);
  }
  if (s.lifeSafety && s.callbackDone) {
    if (BYE_RE.test(t) || YES_RE.test(t) || /thank/i.test(t)) return callReply([toolCall('end_call', { summary: `Possible life-safety emergency. Caller told to leave and call 911/utility. Urgent owner callback requested for ${s.name}.` })]);
    return reply('The owner will call you back as soon as possible. Please stay safe and call 911 if anything gets worse.');
  }
  if (s.wantsCallback && !s.callbackDone && !s.booked) {
    if (s.name && s.phone) return callReply([toolCall('request_callback', { name: s.name, callback_phone: s.phone, reason: 'Caller asked to speak with a person', urgent: false })]);
    if (!s.name) return reply('Sure. I can have someone from the team call you back. Can I get your full name?');
    return reply(`Thanks, ${firstName(s.name)}. What's the best callback number?`);
  }
  if (s.booked || s.callbackDone) {
    if (BYE_RE.test(t) || /thank/i.test(t)) {
      const summary = s.booked
        ? `${s.booked.name} booked an estimate visit for ${s.booked.job_type.toLowerCase()} at ${s.booked.service_address}, ${s.booked.slot_label}. Confirmation text: ${s.booked.text_confirmation}.`
        : `${s.name} asked for a callback from a person.`;
      return callReply([toolCall('end_call', { summary })]);
    }
    if (FACT_Q_RE.test(t)) return reply("That's something the team will confirm with you directly. Anything else I can help with?");
    return reply('Anything else I can help with today?');
  }

  const prefix = FACT_Q_RE.test(t) ? "That's something the team will confirm with you directly. " : '';
  if (s.offered?.length) {
    const changeDay = DAYS.some((dn) => t.toLowerCase().includes(dn)) && !s.offered.some((x) => x.label.toLowerCase().startsWith(DAYS.find((dn) => t.toLowerCase().includes(dn))));
    const slot = changeDay ? null : pickSlot(t, s.offered);
    if (slot) {
      return callReply([toolCall('book_estimate', {
        name: s.name, callback_phone: s.phone, service_address: s.address, job_type: s.job_type,
        description: s.description || s.job_type, preferred_window: s.window || 'Any time', slot_id: slot.slot_id,
      })]);
    }
    if (changeDay || WINDOW_RE.test(t)) {
      return callReply([toolCall('check_availability', { preferred_date: dateForWindow(t, todayFromSystem(messages)), part_of_day: partOfDay(t) })]);
    }
    return reply(`${prefix}Which of those times works for you?`.trim());
  }
  if (s.lastBookError && /taken|not available|outside/i.test(s.lastBookError) && YES_RE.test(t)) {
    return callReply([toolCall('check_availability', { preferred_date: dateForWindow(s.window, todayFromSystem(messages)), part_of_day: partOfDay(s.window) })]);
  }
  const q = nextQuestion(s);
  if (q) return reply(`${prefix}${q}`);
  return callReply([toolCall('check_availability', { preferred_date: dateForWindow(s.window, todayFromSystem(messages)), part_of_day: partOfDay(s.window) })]);
}

function followupDraft(meta) {
  const { business, job } = meta;
  return reply(`Hi ${firstName(job.name)}, this is ${business.name} checking in on the estimate we sent for your ${job.job_type.toLowerCase()}. Any questions, or would you like to go ahead? Just reply here and the team will get back to you.`);
}

export function createMockLlm() {
  return {
    mode: 'mock',
    model: 'mock-scripted',
    async chat({ messages, meta = {} }) {
      if (meta.purpose === 'followup') return followupDraft(meta);
      return conversationTurn(messages, meta);
    },
  };
}
