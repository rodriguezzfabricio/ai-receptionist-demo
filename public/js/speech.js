// Speech layer behind a small swappable interface:
//   stt: { supported, listen({ onInterim, onFinal, onError, onEnd }) -> stop(), stop() }
//   tts: { supported, speak(text) -> Promise<void>, cancel() }
//   setLang(code): switches between 'en-US' and 'es-US' dynamically for bilingual demos.
// v1 provider = browser Web Speech API (Chrome SpeechRecognition + speechSynthesis).
// No local AI models are used.

const providers = {
  'web-speech': createWebSpeech,
  none: () => ({ name: 'none', setLang() {}, stt: { supported: false, listen() { return () => {}; }, stop() {} }, tts: { supported: false, speak: async () => {}, cancel() {} } }),
};
export function registerSpeechProvider(name, factory) { providers[name] = factory; }
export function createSpeech(name = 'web-speech', opts = {}) { return (providers[name] || providers.none)(opts); }

function createWebSpeech({ lang = 'en-US' } = {}) {
  let currentLang = lang;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;
  const stt = {
    supported: Boolean(SR),
    listen({ onInterim, onFinal, onError, onEnd } = {}) {
      if (!SR) { onError?.(new Error('SpeechRecognition not supported in this browser')); return () => {}; }
      stt.stop();
      rec = new SR();
      rec.lang = currentLang; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
      let finalText = '';
      rec.onresult = (ev) => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const r = ev.results[i];
          if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
        }
        if (interim) onInterim?.(interim);
      };
      rec.onerror = (e) => onError?.(e.error ? new Error(e.error) : e);
      rec.onend = () => { const t = finalText.trim(); rec = null; if (t) onFinal?.(t); onEnd?.(Boolean(t)); };
      rec.start();
      return () => stt.stop();
    },
    stop() { if (rec) { try { rec.abort(); } catch { /* ignore */ } rec = null; } },
  };
  const synth = window.speechSynthesis;
  let voice = null;
  const pickVoice = () => {
    const vs = synth?.getVoices?.() || [];
    const prefix = currentLang.toLowerCase().startsWith('es') ? /^es/i : /^en-US/i;
    voice = vs.find((v) => prefix.test(v.lang) && /Google|Samantha|Paulina|Monica|Natural/i.test(v.name))
      || vs.find((v) => prefix.test(v.lang))
      || null;
  };
  if (synth) { pickVoice(); synth.onvoiceschanged = pickVoice; }
  const setLang = (nextLang) => {
    if (!nextLang || nextLang === currentLang) return;
    currentLang = nextLang;
    if (synth) pickVoice();
  };
  const tts = {
    supported: Boolean(synth),
    speak(text) {
      return new Promise((resolve) => {
        if (!synth || !text) return resolve();
        synth.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = currentLang; if (voice) u.voice = voice; u.rate = 1.03;
        u.onend = () => resolve(); u.onerror = () => resolve();
        synth.speak(u);
      });
    },
    cancel() { synth?.cancel(); },
  };
  return { name: 'web-speech', setLang, stt, tts };
}
