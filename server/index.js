// Entry point: `npm start` (or `node server/index.js`). Serves http://localhost:5173
import path from 'node:path';
import { loadConfig, DEMO_ROOT } from './config.js';
import { createLlm } from './llm/index.js';
import { createApp } from './app.js';

const config = loadConfig();
if (config.warning) console.warn(`[warn] ${config.warning}`);
const llm = createLlm(config);
const app = createApp({ dbFile: process.env.DEMO_DB || path.join(DEMO_ROOT, 'var', 'demo.sqlite'), llm, llmInfo: { mode: llm.mode, model: llm.model }, liveConfig: config.live });
if (!app.db.prepare('SELECT 1 FROM conversations LIMIT 1').get()) app.sampleDay(); // first run: do not open on an empty dashboard
app.startBackground();
let port = config.port;
app.server.on('error', (e) => {
  if (e.code !== 'EADDRINUSE' || port >= config.port + 10) { console.error(e.message); process.exit(1); }
  console.log(`Port ${port} is already in use. Trying ${++port}.`);
  app.server.listen(port, '127.0.0.1');
});
app.server.on('listening', () => {
  // Never print the key. Only whether one was found.
  console.log(`AI receptionist demo on http://localhost:${port}`);
  console.log(`LLM mode: ${llm.mode}${llm.mode === 'deepseek' ? ` (model ${llm.model}, key loaded from demo/.env)` : ' (scripted fake, no network)'}`);
  console.log(app.live.info().enabled ? `Voice: ${app.live.info().model} (live speech-to-speech, key loaded from demo/.env)` : 'Voice: browser speech (add GEMINI_API_KEY to demo/.env for the live voice model)');
  console.log('Synthetic data only. SMS is simulated. Ctrl+C to stop.');
});
app.server.listen(port, '127.0.0.1');
const stop = () => app.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
