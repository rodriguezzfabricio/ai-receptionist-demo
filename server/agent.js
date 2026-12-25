// One caller turn: consent check -> safety & language detection -> LLM with tools -> facts guard.
import { get, run, all } from './db.js';
import { toolDefsForBiz, makeToolRunner } from './tools.js';
import { factsBlock, guardReply } from './facts.js';
import { isLifeSafety, SAFETY_SCRIPT, SAFETY_SCRIPT_ES, detectLanguage } from './safety.js';
import { audit } from './gate.js';
import { zonedParts } from './time.js';

const MAX_TOOL_ROUNDS = 6;

export function hasConsent(db, conversationId) {
  return Boolean(get(db, "SELECT id FROM consents WHERE conversation_id=? AND decision='yes'", conversationId));
}

export function systemPrompt(biz, conv, nowMs, lang = 'en') {
  const tz = biz.calendar.timezone;
  const p = zonedParts(nowMs, tz);
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(new Date(nowMs));
  const time = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(nowMs));
  const voice = conv.channel === 'voice';

  if (biz.kind === 'restaurant') {
    return [
      `You are the bilingual (English and Spanish) AI phone assistant answering ${voice ? 'calls' : 'website chat'} for ${biz.name}. Say you are an AI assistant if asked.`,
      `Today is ${p.date} (${weekday}), current time ${time}, time zone ${tz}.`,
      `LANGUAGE: Reply in ${lang === 'es' ? 'Spanish (natural, warm, concise)' : 'English (natural, warm, concise)'}. Switch automatically if the caller switches language.`,
      '',
      'GOAL: Help restaurant callers quickly:',
      '1. Answer hours, address, parking, and menu highlights ONLY from BUSINESS FACTS below.',
      '2. Online ordering: ask for their demo 555-01XX phone number and call send_order_link so they get the ordering link by text.',
      '3. Table reservations: NEVER promise or auto-confirm a table (paper host books risk double-booking). Collect party size, day/time, name, and 555-01XX phone, then call request_reservation so the host stand confirms by text.',
      '4. If the caller wants a person or manager, call request_callback (urgent=false).',
      '5. When done, call end_call with a 1-2 sentence summary for the restaurant host.',
      '',
      factsBlock(biz),
      '',
      'RULES:',
      '- Never invent menu prices, wait times, or unconfirmed facts. Say the team will confirm.',
      '- Demo numbers must be fictional 555-01XX numbers.',
      '- LIFE SAFETY: gas smell, fire, smoke, flooding, or danger -> tell them to leave and call 911 now, and offer an urgent manager callback.',
      voice ? '- STYLE: phone call read aloud by TTS. Short natural sentences, max two per turn. No lists, markdown, or emoji.'
        : '- STYLE: short friendly chat messages. No markdown or emoji.',
      conv.life_safety ? '\nACTIVE ALERT: possible life-safety situation. Do not queue reservations or order links. Offer an urgent callback.' : '',
    ].join('\n');
  }

  return [
    `You are the AI receptionist answering ${voice ? 'phone calls' : 'website chat'} for ${biz.name}. You are an AI assistant; say so if asked.`,
    `Today is ${p.date} (${weekday}), current time ${time}, time zone ${tz}.`,
    '',
    'GOAL: book an estimate visit. Collect, one question at a time: full name, callback number, service address, job type,',
    'a short description of the problem, and the preferred day/time window. Then call check_availability and offer up to',
    'three of the returned times. When the caller picks one, call book_estimate with that exact slot_id. Then read back',
    'name, job, address, date/time and callback number, and finish with: "You\'ll get a text confirmation." (If the tool',
    'says the text is held for quiet hours, say it will arrive after 8 AM.) When the caller is done, call end_call with a',
    'one or two sentence summary for the contractor, then say a short goodbye.',
    '',
    factsBlock(biz),
    '',
    'RULES:',
    '- Never invent availability. Only offer times returned by check_availability; never book without its slot_id.',
    '- This demo uses synthetic callers: callback numbers must be fictional 555-01XX numbers. If a tool rejects a number, ask again.',
    '- If the caller asks for a person: offer a callback from the owner (request_callback, urgent=false) or take a message (take_message).',
    '- LIFE SAFETY: gas smell, flooding, sparks, fire, smoke, carbon monoxide or any danger -> tell them to leave and call 911 or',
    '  the utility\'s emergency line now. Do NOT book an estimate. Offer an urgent callback from the owner (request_callback, urgent=true).',
    '- No prices, cost ranges, timelines, diagnoses, discounts or promises. Say the team will confirm.',
    voice ? '- STYLE: this is a phone call read aloud by text-to-speech. Short spoken sentences, at most two per turn. No lists, no markdown, no emoji.'
      : '- STYLE: short, friendly chat messages. No markdown, no emoji.',
    conv.life_safety ? '\nACTIVE ALERT: this conversation involves a possible life-safety situation. No booking. Offer an urgent owner callback.' : '',
  ].join('\n');
}

export function greeting(biz, channel) {
  if (biz.kind === 'restaurant') {
    return channel === 'voice'
      ? `Thanks for calling ${biz.name}. I'm the AI assistant. How can I help you today? Si prefiere español, solo dígame.`
      : `Hi! I'm the bilingual AI assistant for ${biz.name}. Ask about hours, menu, ordering, or a table request. También hablo español.`;
  }
  return channel === 'voice'
    ? `Thanks for calling ${biz.name}. I'm the AI assistant. How can I help you today?`
    : `Hi! I'm the AI assistant for ${biz.name}. How can I help?`;
}

export async function runTurn({ db, biz, convId, text, source = 'typed', preferredLang = null, llm, clock, gate, logger = console }) {
  const conv = get(db, 'SELECT * FROM conversations WHERE id=?', convId);
  if (!conv) return { status: 404, body: { error: 'conversation_not_found' } };
  if (!hasConsent(db, convId)) return { status: 403, body: { error: 'consent_required', message: 'No consent recorded for this conversation. Only the message-for-a-person path is available.' } };
  if (conv.status === 'ended') return { status: 409, body: { error: 'conversation_ended' } };
  const userText = String(text || '').trim().slice(0, 1000);
  if (!userText) return { status: 400, body: { error: 'empty_text' } };

  const now = clock.now();
  const addLine = (role, t, src = null) => run(db, 'INSERT INTO transcript(conversation_id,role,text,source,at) VALUES(?,?,?,?,?)', convId, role, t, src, clock.now());
  addLine('caller', userText, source);

  const history = JSON.parse(conv.llm_messages || '[]').filter((m) => m.role !== 'system');
  const prevLang = preferredLang || history.reduce((acc, m) => (m.role === 'user' ? detectLanguage(m.content, acc) : acc), 'en');
  const lang = biz.kind === 'restaurant' ? detectLanguage(userText, prevLang) : 'en';

  let lifeSafetyNow = false;
  if (isLifeSafety(userText)) {
    lifeSafetyNow = !conv.life_safety;
    if (lifeSafetyNow) {
      run(db, 'UPDATE conversations SET life_safety=1 WHERE id=?', convId);
      conv.life_safety = 1;
      audit(db, { business_id: biz.id, actor: 'system', action: 'escalation_life_safety', decision: 'no_booking', reason: 'life-safety keywords detected', ref: `conversation:${convId}`, detail: userText }, now);
    }
  }

  const messages = [...history];
  messages.unshift({ role: 'system', content: systemPrompt(biz, conv, now, lang) });
  messages.push({ role: 'user', content: userText });

  const runTool = makeToolRunner({ db, biz, conv, clock, gate });
  const tools = toolDefsForBiz(biz);
  const events = [];
  let ended = false;
  let reply = '';
  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const res = await llm.chat({ messages, tools, meta: { purpose: 'turn', business: biz, channel: conv.channel, lang } });
      const msg = res?.choices?.[0]?.message || {};
      const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      messages.push({ role: 'assistant', content: msg.content ?? null, ...(calls.length ? { tool_calls: calls } : {}) });
      if (!calls.length || ended) { reply = msg.content || ''; break; }
      for (const call of calls) {
        const name = call.function?.name;
        const result = await runTool(name, call.function?.arguments);
        if (name === 'end_call' && result.ok) ended = true;
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
        const ev = { tool: name, ok: Boolean(result.ok), result };
        events.push(ev);
        addLine('event', `${name}: ${result.ok ? 'ok' : 'error'}${result.error ? ` (${result.error})` : ''}${result.slots ? ` - ${result.slots.length} open slot(s)` : ''}${result.job_id ? ` - job #${result.job_id}` : ''}${result.request_id ? ` - host req #${result.request_id}` : ''}`);
      }
    }
  } catch (e) {
    logger.error?.(`[llm] turn failed: ${e.message}`);
    reply = lang === 'es'
      ? 'Lo siento, tengo un problema en este momento. Puedo tomar un mensaje para el equipo.'
      : "Sorry, I'm having trouble right now. I can take a message for the team, or you can call back shortly.";
    events.push({ tool: 'llm_error', ok: false });
  }

  const allUserText = messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
  const guarded = guardReply(reply, biz, allUserText);
  for (const v of guarded.violations) {
    audit(db, { business_id: biz.id, actor: 'system', action: 'facts_guard_rewrite', decision: 'rewritten', reason: v.rule, ref: `conversation:${convId}`, detail: v.sentence }, now);
  }
  reply = guarded.text;
  if (conv.life_safety && lifeSafetyNow && !/911/.test(reply)) {
    reply = `${lang === 'es' ? SAFETY_SCRIPT_ES : SAFETY_SCRIPT} ${reply}`.trim();
  }
  if (!reply) reply = ended ? (lang === 'es' ? `Gracias por llamar a ${biz.name}. Hasta luego.` : `Thanks for contacting ${biz.name}. Goodbye.`) : 'Sorry, could you say that again?';
  addLine('assistant', reply);

  run(db, 'UPDATE conversations SET llm_messages=? WHERE id=?', JSON.stringify(messages.filter((m) => m.role !== 'system')), convId);
  const after = get(db, 'SELECT status FROM conversations WHERE id=?', convId);
  return { status: 200, body: { reply, lang, ended: after.status === 'ended', life_safety: Boolean(conv.life_safety), events } };
}

export function transcriptOf(db, convId) {
  return all(db, 'SELECT role,text,source,at FROM transcript WHERE conversation_id=? ORDER BY id', convId);
}
