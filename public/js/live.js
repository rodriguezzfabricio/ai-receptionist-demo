// Browser side of a live voice call: mic audio up, the model's own voice down, over one WebSocket to our server.
// The mic is only opened by openMic(), which site.js calls after consent is recorded.
const VIRTUAL = /blackhole|virtual|loopback|soundflower|teams|zoom|aggregate|vb-?cable/i;
export function createLiveCall({ conversationId, voice, audio, onEvent, onLevel }) {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/live?conversation_id=${encodeURIComponent(conversationId)}&voice=${encodeURIComponent(voice || '')}`);
  ws.binaryType = 'arraybuffer';
  let stopped = false, wantStart = false, playAt = 0, muted = false, stream = null, micCtx = null, raf = 0;
  const playing = new Set();
  const out = audio.createAnalyser(); out.fftSize = 512; out.connect(audio.destination);
  const buf = new Float32Array(out.fftSize);
  audio.resume?.();
  const send = (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };

  function play(ab) {
    const pcm = new Int16Array(ab); if (!pcm.length) return;
    const b = audio.createBuffer(1, pcm.length, 24000); const ch = b.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
    const src = audio.createBufferSource(); src.buffer = b; src.connect(out);
    playAt = Math.max(playAt, audio.currentTime + 0.08); src.start(playAt); playAt += b.duration;
    playing.add(src); src.onended = () => playing.delete(src);
  }
  function flush() { for (const s of playing) { s.onended = null; try { s.stop(); } catch { /* done */ } } playing.clear(); playAt = 0; }
  function meter() {
    if (stopped) return;
    out.getFloatTimeDomainData(buf); let sum = 0; for (const v of buf) sum += v * v;
    onLevel('ai', Math.sqrt(sum / buf.length) * 5); raf = requestAnimationFrame(meter);
  }
  raf = requestAnimationFrame(meter); // not synchronously: the caller does not hold this object yet

  ws.onopen = () => { if (wantStart) send({ type: 'start' }); };
  ws.onmessage = (e) => {
    if (stopped) return;
    if (typeof e.data !== 'string') return play(e.data);
    const m = JSON.parse(e.data);
    if (m.type === 'interrupted') flush();
    onEvent(m);
  };
  ws.onclose = () => { if (!stopped) whenQuiet().then(() => { if (!stopped) onEvent({ type: 'closed' }); }); };
  const whenQuiet = () => new Promise((r) => { setTimeout(r, Math.max(0, (playAt - audio.currentTime) * 1000) + 250); });

  return {
    start() { wantStart = true; send({ type: 'start' }); },
    sendText(text) { flush(); send({ type: 'text', text }); },
    whenQuiet,
    toggleMute() { muted = !muted; return muted; },
    // Opens the mic and returns { label, deviceId, devices }. Call again with a deviceId to switch mics mid-call.
    async openMic(wantId) {
      const get = (id) => navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(id ? { deviceId: { exact: id } } : {}) } });
      const drop = (s) => s.getTracks().forEach((t) => t.stop());
      let s;
      try { s = await get(wantId); } catch (e) { if (!wantId || e.name === 'NotAllowedError') throw e; s = await get(); }
      const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
      // Browsers sometimes pick a virtual cable (BlackHole, Teams, Zoom) that carries no voice. Prefer a real mic.
      if (!wantId && VIRTUAL.test(s.getAudioTracks()[0].label)) {
        const real = devices.find((d) => d.label && /built-in|macbook|internal/i.test(d.label) && !VIRTUAL.test(d.label)) || devices.find((d) => d.label && !VIRTUAL.test(d.label));
        if (real) { const better = await get(real.deviceId).catch(() => null); if (better) { drop(s); s = better; } }
      }
      if (stopped) { drop(s); return null; }
      stream && drop(stream); micCtx?.close().catch(() => {});
      stream = s;
      let src;
      try { micCtx = new AudioContext({ sampleRate: 16000 }); src = micCtx.createMediaStreamSource(s); }
      catch { micCtx?.close(); micCtx = new AudioContext(); src = micCtx.createMediaStreamSource(s); }
      const ctx = micCtx; ctx.resume().catch(() => {});
      await ctx.audioWorklet.addModule('/js/mic-worklet.js'); if (stopped || micCtx !== ctx) return null;
      const node = new AudioWorkletNode(ctx, 'mic-worklet', { numberOfOutputs: 0 });
      let loudAt = Date.now(), warned = false;
      node.port.onmessage = ({ data }) => {
        if (stopped || micCtx !== ctx || ws.readyState !== 1) return;
        const pcm = new Int16Array(data); let sum = 0, peak = 0;
        for (const v of pcm) { sum += v * v; peak = Math.max(peak, Math.abs(v)); }
        if (peak > 40 || muted) { loudAt = Date.now(); if (warned) { warned = false; onEvent({ type: 'mic_ok' }); } }
        else if (!warned && Date.now() - loudAt > 4000) { warned = true; onEvent({ type: 'mic_silent' }); } // a real mic is never this quiet
        if (muted) pcm.fill(0); // silence keeps the line open while muted
        onLevel('me', muted ? 0 : Math.sqrt(sum / pcm.length) / 2500);
        ws.send(data);
      };
      src.connect(node);
      const t = s.getAudioTracks()[0];
      return { label: t.label, deviceId: t.getSettings().deviceId, devices };
    },
    stop() {
      if (stopped) return; stopped = true; cancelAnimationFrame(raf); flush();
      stream?.getTracks().forEach((t) => t.stop()); micCtx?.close().catch(() => {}); ws.close(); audio.close().catch(() => {});
    },
  };
}
