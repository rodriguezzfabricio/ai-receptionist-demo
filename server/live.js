// Live voice calls: browser mic <-> this server <-> Gemini Live (native speech-to-speech model).
// The model hears audio and speaks audio directly. There is no speech-to-text -> LLM -> text-to-speech chain.
// The server sits in the middle so that the key stays here, no caller audio leaves before consent is recorded,
// and every tool call goes through the same validated tools, gate and audit log as chat.
import { all, get, run } from './db.js';
import { toolDefsForBiz, makeToolRunner } from './tools.js';
import { factsBlock, guardReply } from './facts.js';
import { hasConsent, greeting, systemPrompt } from './agent.js';
import { isLifeSafety, detectLanguage, SAFETY_SCRIPT, SAFETY_SCRIPT_ES } from './safety.js';
import { audit } from './gate.js';
import { formatPhone } from './phone.js';
import { acceptWebSocket, rejectUpgrade } from './ws.js';

export const LIVE_VOICES = [
  { id: 'Sulafat', label: 'Warm' }, { id: 'Aoede', label: 'Breezy' }, { id: 'Kore', label: 'Firm' },
  { id: 'Puck', label: 'Upbeat' }, { id: 'Charon', label: 'Calm' },
];
const CUE = '[CALL SYSTEM]';
const MAX_CALLS = 3;
const SAID_911 = /9[\s.-]?1[\s.-]?1|nine[\s-]+one[\s-]+one|nueve[\s-]+(once|uno[\s-]+uno)/i;

export function livePrompt(biz, conv, nowMs) {
  const es = (biz.languages || ['en']).includes('es');
  return [
    systemPrompt(biz, conv, nowMs, 'en').split('\n').filter((l) => !/^LANGUAGE:|^- STYLE:/.test(l)).join('\n'),
    '',
    'LIVE PHONE CALL:',
    '- You are speaking out loud on a phone call. Sound like a relaxed, friendly person at the front desk. One or two short sentences per turn, then let the caller talk. Ask one question at a time.',
    es ? '- LANGUAGE: always answer in the language of the caller\'s latest sentence, English or Spanish, and switch the moment they switch. Use natural Latin American Spanish.'
      : '- LANGUAGE: English.',
    `- The caller is calling from ${formatPhone(conv.caller_phone)}. Use that number for texts and callbacks: leave callback_phone out of tool calls and do not ask for a number. If they offer another number, explain that this demo can only text the number they are calling from.`,
    '- Before calling a tool that books, requests or texts something, make sure the caller actually asked for it and you have every required detail. Never say it is done until the tool returns ok.',
    biz.kind === 'restaurant' ? '- TABLES: you can only send a REQUEST. Never say a table is booked, reserved or confirmed. Say the host will confirm by text. If the requested time is outside the business hours, say so and offer an open time. Pass requested_time in English, like "Friday 7:00 PM", and set language to the caller\'s language.' : '',
    '- When the caller says goodbye or needs nothing else, call end_call with a summary written in English, then say one short goodbye.',
    `- Messages starting with ${CUE} come from the phone system, not the caller. Follow them exactly and never mention them.`,
  ].filter(Boolean).join('\n');
}

const upper = (s) => (Array.isArray(s) ? s.map(upper) : s && typeof s === 'object'
  ? Object.fromEntries(Object.entries(s).map(([k, v]) => [k, k === 'type' && typeof v === 'string' ? v.toUpperCase() : k === 'required' ? v.filter((x) => x !== 'callback_phone') : upper(v)])) : s);
export function liveTools(biz) {
  return [{ functionDeclarations: toolDefsForBiz(biz).map(({ function: f }) => {
    const parameters = upper(f.parameters);
    if (!parameters.required?.length) delete parameters.required;
    return { name: f.name, description: f.description, parameters };
  }) }];
}

export function createLive({ db, businesses, clock, gate, config, logger = console }) {
  const enabled = Boolean(config?.apiKey);
  const calls = new Map();
  const info = () => (enabled ? { enabled: true, model: config.models[0], voice: config.voice, voices: LIVE_VOICES } : { enabled: false });

  function upgrade(req, socket, head) {
    socket.on('error', () => {});
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/api/live') return rejectUpgrade(socket, 404, 'Not Found');
    // Only this app's own pages may open a call. Stops any other website from using the key through localhost.
    let originHost = null; try { originHost = new URL(req.headers.origin).host; } catch { /* none */ }
    if (originHost !== req.headers.host || !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) return rejectUpgrade(socket, 403, 'Forbidden');
    if (!enabled) return rejectUpgrade(socket, 503, 'Live voice is off');
    const conv = get(db, 'SELECT * FROM conversations WHERE id=?', url.searchParams.get('conversation_id') || '');
    if (!conv || conv.channel !== 'voice') return rejectUpgrade(socket, 404, 'Not Found');
    if (['ended', 'message_only'].includes(conv.status) || calls.has(conv.id)) return rejectUpgrade(socket, 409, 'Conflict');
    if (calls.size >= MAX_CALLS) return rejectUpgrade(socket, 429, 'Too Many Calls');
    const client = acceptWebSocket(req, socket, head);
    if (!client) return;
    const want = url.searchParams.get('voice');
    const voice = LIVE_VOICES.some((v) => v.id === want) ? want : config.voice;
    calls.set(conv.id, startCall({ conv, client, voice }));
  }

  function startCall({ conv, client, voice }) {
    const biz = businesses[conv.business_id];
    conv.notice = config.notice(biz.name);
    const scrub = (s) => String(s).split(config.apiKey).join('[redacted]');
    const toClient = (o) => client.send(JSON.stringify(o));
    const runTool = makeToolRunner({ db, biz, conv, clock, gate });
    const history = [];
    const done = [];
    const timers = new Set();
    const later = (ms, fn) => { const t = setTimeout(() => { timers.delete(t); if (phase !== 'over') fn(); }, ms); timers.add(t); return t; };
    let phase = 'connecting'; // connecting -> notice -> live -> over
    let up = null, upReady = false, modelIx = 0, resumeHandle = null, resumes = 0;
    let started = false, ending = false, noticeDone = false, skipCut = false, justCut = false, muted = false, scripted = false, corrections = 0;
    let inBuf = '', outBuf = '', inTimer = null, lang = 'en', needs911 = false, tries911 = 0, byeCued = false, lastSaid = '', chain = Promise.resolve();

    const sendUp = (o) => { if (up && upReady && up.readyState === 1) up.send(JSON.stringify(o)); };
    const cue = (text) => sendUp({ realtimeInput: { text: `${CUE} ${text}` } });
    const line = (role, text, source = null) => run(db, 'INSERT INTO transcript(conversation_id,role,text,source,at) VALUES(?,?,?,?,?)', conv.id, role, text, source, clock.now());
    // Kept in the chat model's format too, so a dropped voice line can carry on by typing with full context.
    const remember = (role, content) => { history.push({ role, content }); run(db, 'UPDATE conversations SET llm_messages=? WHERE id=?', JSON.stringify(history), conv.id); };

    function connect() {
      upReady = false;
      const ws = new WebSocket(config.url, { headers: { 'x-goog-api-key': config.apiKey } });
      ws.binaryType = 'arraybuffer'; up = ws;
      const guard = later(10000, () => { if (up === ws && !upReady) ws.close(); });
      ws.onopen = () => ws.send(JSON.stringify({ setup: {
        model: `models/${config.models[modelIx]}`,
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
        systemInstruction: { parts: [{ text: livePrompt(biz, get(db, 'SELECT * FROM conversations WHERE id=?', conv.id), clock.now()) }] },
        tools: liveTools(biz),
        realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: 600 } },
        sessionResumption: resumeHandle ? { handle: resumeHandle } : {},
        contextWindowCompression: { slidingWindow: {} },
        inputAudioTranscription: {}, outputAudioTranscription: {},
      } }));
      ws.onmessage = (e) => {
        if (up !== ws || phase === 'over') return;
        let m; try { m = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString('utf8')); } catch { return; }
        if (m.setupComplete) { clearTimeout(guard); upReady = true; onReady(); }
        // Strictly in order: a tool call must finish before the turn end that follows it is looked at.
        chain = chain.then(() => (up === ws && phase !== 'over' ? onUpstream(m) : null)).catch((err) => { logger.error?.(`[live] ${scrub(err.message)}`); });
      };
      ws.onerror = () => {};
      ws.onclose = (e) => { clearTimeout(guard); if (up === ws && phase !== 'over') onDrop(e); };
    }

    function onReady() {
      if (phase === 'connecting') {
        phase = 'notice'; noticeDone = started; toClient({ type: 'ready', model: config.models[modelIx], voice });
        if (started) return begin();
        scripted = true; cue(`Read this notice to the caller word for word, then stop: "${conv.notice}"`);
      } else { toClient({ type: 'resumed' }); if (needs911) say911(); }
    }
    function onDrop(e) {
      const wasReady = upReady; upReady = false; muted = false; dropHeld(); outBuf && flushOut(true);
      logger.warn?.(`[live] voice line closed (${e.code} ${scrub(e.reason || '')})`);
      if (!wasReady && phase === 'connecting' && modelIx < config.models.length - 1) { modelIx++; return connect(); }
      // Google closes a line nobody has used for two minutes. Before consent that is fine: redial on Continue.
      if (phase === 'notice') { phase = 'connecting'; modelIx = Math.min(modelIx, config.models.length - 1); up = null; if (!noticeDone) toClient({ type: 'notice_done' }); return started ? connect() : undefined; }
      if (phase === 'live' && ending) return finish('ended');
      if (phase === 'live' && resumeHandle && resumes < 3) { resumes++; toClient({ type: 'interrupted' }); return later(300 * resumes, connect); }
      if (needs911) toClient({ type: 'assistant', text: lang === 'es' ? SAFETY_SCRIPT_ES : SAFETY_SCRIPT, final: true });
      toClient({ type: 'error', message: 'The voice line dropped.' });
      finish('dropped');
    }

    // Called once consent is on record. Until then caller audio is thrown away right here.
    function begin() {
      phase = 'live';
      const g = greeting(biz, 'voice');
      remember('assistant', g);
      dropHeld(); skipCut = muted = !noticeDone;
      toClient({ type: 'interrupted' });
      outBuf = ''; scripted = true;
      cue(`The caller agreed to continue. Say this whole greeting out loud, word for word, every sentence, including any Spanish sentence at the end: "${g}"`);
      toClient({ type: 'live', greeting: g });
      later(config.maxCallMs - 60000, () => cue('This call has to end within a minute. Politely wrap up now.'));
      later(config.maxCallMs, () => { toClient({ type: 'ended', reason: 'time_limit' }); finish('ended'); });
    }

    function heard(text, source) {
      const t = text.trim(); if (!t) return;
      line('caller', t, source); remember('user', t);
      if ((biz.languages || []).includes('es')) lang = detectLanguage(t, lang);
      run(db, 'UPDATE conversations SET lang=? WHERE id=?', lang, conv.id);
      toClient({ type: 'caller', text: t, lang });
      if (isLifeSafety(t) && !conv.life_safety) {
        conv.life_safety = 1; needs911 = true;
        run(db, 'UPDATE conversations SET life_safety=1 WHERE id=?', conv.id);
        audit(db, { business_id: biz.id, actor: 'system', action: 'escalation_life_safety', decision: 'no_booking', reason: 'life-safety keywords detected', ref: `conversation:${conv.id}`, detail: t }, clock.now());
        toClient({ type: 'life_safety' });
        // Usually the model is already answering and turnComplete checks what it said. If it has gone quiet, step in.
        later(1500, () => { if (needs911 && !outBuf) say911(); });
      }
    }
    function flushIn() { clearTimeout(inTimer); const t = inBuf; inBuf = ''; heard(t, 'stt'); }
    function flushOut(cut = false) {
      const t = outBuf.trim(); outBuf = '';
      if (!t || phase !== 'live') return;
      if (needs911 && !cut && SAID_911.test(t)) needs911 = false; // only a finished sentence counts as delivered
      lastSaid = t;
      if (!scripted) { line('assistant', cut ? `${t} …` : t); remember('assistant', t); } // the greeting is already on record
      toClient({ type: 'assistant', text: t, final: true });
    }
    const say911 = () => { if (!upReady) return; tries911++; cue(`This is an emergency. Say this to the caller now, word for word: "${lang === 'es' ? SAFETY_SCRIPT_ES : SAFETY_SCRIPT}" Then offer an urgent callback from the manager.`); };

    // Same facts guard as chat. Words arrive slightly ahead of the sound, so a bad claim is cut off and corrected.
    function guardSpeech() {
      if (scripted || muted) return;
      const said = all(db, "SELECT text FROM transcript WHERE conversation_id=? AND role='caller'", conv.id).map((r) => r.text).join('\n');
      const g = guardReply(outBuf, biz, said);
      if (!g.violations.length) return;
      const v = g.violations[0];
      audit(db, { business_id: biz.id, actor: 'system', action: 'facts_guard_rewrite', decision: 'cut_off', reason: v.rule, ref: `conversation:${conv.id}`, detail: v.sentence }, clock.now());
      dropHeld(); outBuf = outBuf.replace(v.sentence, '').trim(); // the bad claim goes to the audit log, never to the transcript
      if (outBuf) flushOut(true); else toClient({ type: 'assistant', text: '…', final: true });
      muted = true;
      toClient({ type: 'interrupted', reason: 'guard' });
      if (++corrections <= 4) cue(`You just stated something that is not confirmed. Correct yourself now in one short sentence, in the caller's language, meaning: "${v.replace}"`);
    }

    // Hold sound until the words for it have been checked. Words normally lead by about a second, so this rarely waits;
    // if Google sends no words for 400 ms the sound goes out anyway rather than leaving dead air.
    const held = []; let sentMs = 0;
    function pump() {
      while (held.length) {
        const h = held[0];
        if (!scripted && sentMs + h.ms > outBuf.length * 85 && Date.now() - h.at < 400) { later(60, () => pump()); return; }
        held.shift(); sentMs += h.ms; client.send(h.pcm);
      }
    }
    const dropHeld = () => { held.length = 0; sentMs = 0; };

    async function onUpstream(m) {
      if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) resumeHandle = m.sessionResumptionUpdate.newHandle;
      if (m.toolCall) {
        flushIn();
        const functionResponses = [];
        for (const f of m.toolCall.functionCalls || []) {
          const result = phase === 'live' && hasConsent(db, conv.id) ? await runTool(f.name, JSON.stringify(f.args || {})) : { ok: false, error: 'The call has not started yet.' };
          functionResponses.push({ id: f.id, name: f.name, response: result });
          line('event', `${f.name}: ${result.ok ? 'ok' : `error (${result.error})`}`);
          if (result.ok) { done.push(summarize(f.name, result)); if (f.name === 'end_call') { ending = true; later(12000, hangUpAfterGoodbye); } }
          toClient({ type: 'tool', tool: f.name, ok: Boolean(result.ok), result });
        }
        sendUp({ toolResponse: { functionResponses } });
      }
      const s = m.serverContent; if (!s) return;
      if (s.inputTranscription?.text && phase === 'live') {
        inBuf += s.inputTranscription.text; clearTimeout(inTimer); inTimer = later(1200, flushIn);
      }
      if (s.interrupted) {
        dropHeld(); flushOut(true); muted = false; justCut = true;
        if (skipCut) skipCut = false; else scripted = false;
        toClient({ type: 'interrupted' });
      }
      if (s.outputTranscription?.text && !muted) {
        justCut = false;
        if (!outBuf) flushIn();
        outBuf += s.outputTranscription.text;
        guardSpeech();
        if (!muted && phase === 'live') toClient({ type: 'assistant', text: outBuf.trim(), final: false });
      }
      for (const p of s.modelTurn?.parts || []) if (p.inlineData?.data && !muted) { const pcm = Buffer.from(p.inlineData.data, 'base64'); held.push({ pcm, ms: pcm.length / 48, at: Date.now() }); }
      pump(); if (s.turnComplete) sentMs = 0;
      if (s.turnComplete && (justCut || skipCut)) { justCut = false; if (skipCut) { skipCut = false; muted = false; outBuf = ''; } }
      else if (s.turnComplete) {
        const spoke = Boolean(outBuf.trim());
        flushIn(); flushOut(); muted = false; scripted = false; if (phase === 'notice') noticeDone = true;
        toClient({ type: phase === 'notice' ? 'notice_done' : 'turn_done' });
        if (needs911 && tries911 < 3) say911();
        else if (ending && !spoke && !byeCued && !/\b(bye|goodbye|adi[oó]s|hasta (luego|pronto)|good (night|evening)|buenas noches)/i.test(lastSaid)) {
          byeCued = true; const before = lastSaid; // the model usually says goodbye itself right after the tool result
          later(2000, () => { if (!outBuf && lastSaid === before) cue('Say one short, warm goodbye in the caller\'s language now. Do not call any tool.'); }); // never hang up on silence
        } else if (ending) hangUpAfterGoodbye();
      }
    }
    function hangUpAfterGoodbye() { if (held.length) { later(120, hangUpAfterGoodbye); return; } toClient({ type: 'ended', reason: 'goodbye' }); finish('ended'); }

    function finish(why) {
      if (phase === 'over') return;
      const wasLive = phase === 'live';
      if (inBuf) flushIn(); if (outBuf) flushOut(true);
      phase = 'over'; for (const t of timers) clearTimeout(t);
      calls.delete(conv.id);
      try { up?.close(); } catch { /* already closed */ }
      // A dropped line stays open in the database so the caller can carry on by typing.
      if (wasLive && why !== 'dropped') {
        const row = get(db, 'SELECT summary FROM conversations WHERE id=?', conv.id);
        const first = history.find((h) => h.role === 'user')?.content;
        const summary = row?.summary || done.filter(Boolean).join('. ') || (first ? `Caller asked: "${first.slice(0, 140)}"` : 'Caller hung up without asking anything.');
        run(db, "UPDATE conversations SET status='ended', ended_at=COALESCE(ended_at,?), summary=? WHERE id=?", clock.now(), summary, conv.id);
      }
      client.close(1000, why);
    }

    client.on('message', (d) => {
      if (phase === 'over') return;
      if (Buffer.isBuffer(d)) {
        if (phase === 'live' && !ending && d.length % 2 === 0) sendUp({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: d.toString('base64') } } });
        return;
      }
      let m; try { m = JSON.parse(d); } catch { return; }
      if (m.type === 'start' && !started) {
        if (!hasConsent(db, conv.id)) return toClient({ type: 'error', message: 'consent_required' });
        started = true; if (phase === 'notice') begin(); else if (!up) connect();
      } else if (m.type === 'text' && phase === 'live' && !ending) {
        const t = String(m.text || '').replaceAll(CUE, '').trim().slice(0, 500); if (!t) return;
        dropHeld(); if (outBuf) flushOut(true);
        scripted = false; toClient({ type: 'interrupted' });
        heard(t, 'typed'); sendUp({ realtimeInput: { text: t } });
      }
    });
    client.on('close', () => finish('hangup'));
    // Nobody answered the notice: free the line. Continue opens a fresh one.
    later(config.answerMs || 180000, () => { if (!started) { toClient({ type: 'error', message: 'No answer to the notice.' }); finish('dropped'); } });
    connect();
    return { close: () => finish('shutdown') };
  }

  return { info, upgrade, active: () => calls.size, closeAll() { for (const c of [...calls.values()]) c.close(); } };
}

function summarize(tool, r) {
  if (tool === 'request_reservation') return `Table request: ${r.name}, party of ${r.party_size}, ${r.requested_time} (waiting on host)`;
  if (tool === 'send_order_link') return `Order link text: ${r.text_status}`;
  if (tool === 'request_callback') return `${r.urgent ? 'URGENT callback' : 'Callback'} requested`;
  if (tool === 'take_message') return 'Message taken for the team';
  if (tool === 'book_estimate') return `Booked ${r.job_type}, ${r.slot_label}`;
  return '';
}
