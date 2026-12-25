# AI receptionist demo (local)

A small local web app that shows the whole package working: first contact, booked job, follow-up.
It features La Casa Verde Bistro (a bilingual restaurant), Oakline Demo Contracting and Harborview Demo Maintenance. All callers, phone numbers and jobs are synthetic.
SMS is simulated. No carrier, no Twilio, no real numbers.

- Node 24, zero npm dependencies (built-ins only: `node:http`, `node:sqlite`, `node:test`, `fetch`)
- LLM: DeepSeek official API (`https://api.deepseek.com`, model `deepseek-flash`, tool calling), or `LLM_MODE=mock`, a scripted fake with no network
- Voice calls: Gemini Live (`gemini-4-live`, backup `gemini-live-1`), a native speech-to-speech model. It hears the caller and answers in its own voice, in English or Spanish, and can be interrupted. DeepSeek is used for web chat only.
- Without a Gemini key, or with `?speech=1` on the site URL, calls use the browser Web Speech API (Chrome). It sits behind a swappable `stt`/`tts` interface in `public/js/speech.js`. No local AI models.

## Quick start (no keys, no npm install)

You need Node 24 or newer and Chrome.

```bash
git clone https://github.com/rodriguezzfabricio/ai-receptionist-demo.git
cd ai-receptionist-demo
npm run start:mock
```

Open http://localhost:5173. If that port is taken, the terminal prints the one it used.
This mode uses scripted replies and the browser's voice. For the real AI voice and chat, see below.

## Run it

```bash
npm start                 # http://localhost:5173
# or, without a key / no network:
npm run start:mock
npm test                  # node:test, always runs in LLM_MODE=mock
```

For the live voice model, put `GEMINI_API_KEY=` in `.env` too. `start:mock` turns it off. If the port is taken, the server uses the next free one and prints it.

To use the real DeepSeek API, run `cp .env.example .env` and put your key in `DEEPSEEK_API_KEY=`. The key is read **only**
from `.env`, never from the shell, and it is never printed. If no key is found, the server falls back to mock mode
and says so. **Demo controls** on the dashboard shows which voice and chat models are live.

Data lives in `var/demo.sqlite` (gitignored). To reset it, use **Reset demo data** on http://localhost:5173 or delete the file.

## Walk-in restaurant demo (about 3 minutes)

1. Before you go in, open http://localhost:5173. Click **Test my mic** and wait for "It hears you." Then click **Reset the demo** to clear test calls and load a sample day.
2. Fill in **Make one for a restaurant you're visiting** and click **Create and open**. Only the name is required. Leave anything you have not confirmed blank: the assistant says the team will confirm. Real order links are fine, texts are simulated.
3. At the counter, click **Call us**, let the notice play, click **Continue**, and talk. You can interrupt it.
4. Ask it to text the order link. The text appears in **Caller's phone** next to the call.
5. Switch to Spanish and ask for a table. The request appears under **Host stand**, still unconfirmed.
6. Click **Confirm table** right there (it asks your name once). The guest gets the text in their language.
7. Click **Open dashboard** to show the owner's side: Home, Table requests, Calls and chats, What it knows, Activity.

The sample day is made up: fictional names and 301-555-01XX numbers.

## Pages

| Page | URL |
|---|---|
| Launcher | http://localhost:5173/ |
| Demo site (call + chat) | http://localhost:5173/site.html?biz=oakline (or `biz=harborview`) |
| Contractor dashboard | http://localhost:5173/dashboard.html?biz=oakline (or `biz=harborview`) |
| Caller's phone (simulated SMS) | http://localhost:5173/phone.html (pick the number in the dropdown) |

Live voice calls are tested in Chromium (Chrome, Brave). The browser-speech fallback needs **Chrome**. A "Type instead of speaking" box is always there as a fallback.

## Scenes and where to click

Before a take, open the dashboard and click **Demo controls**, then **Go to 10 AM**. That puts the clock inside texting hours (8am–8pm).

- **A. Demo site:** `site.html?biz=oakline`. The banner reads "Demo — not Oakline Demo Contracting's live website. Calls are reenactments with synthetic callers." Every business detail shows as TBD.
- **B. Browser call:** click **Call us**. The consent notice is spoken and shown, and the mic stays off. Click **Continue**, or press **0** to leave a message for a person instead. The mic then turns on. Say your job, name, a **fictional 555-01XX number** (e.g. 301-555-0142), the address and a day ("Tuesday morning"). The assistant checks the calendar, offers times, books one, reads the details back and says "You'll get a text confirmation."
- **C. Caller's phone:** `phone.html`. The confirmation text appears within about 2 seconds.
- **D. Dashboard:** Home shows what needs an answer and the latest calls. Click a call for its summary, transcript and consent. Jobs, Calendar, Follow-ups, What it knows and Activity are in the left menu.
- **E. Follow-up:** on **Jobs**, click **Mark estimate sent**. Then use **Demo controls → Skip 3 days**. The AI drafts a follow-up into **Follow-ups**, and nothing is sent yet. Edit the text if you want, and click **Approve and send** (it asks your name once). Use **Go to 10 AM** first if the clock landed outside 8am–8pm, or the text will show as `held`. The text then arrives on the phone. On the phone, reply **STOP**. Back on the dashboard, click **Draft follow-up now** and approve it: it is **blocked**, and the audit log shows `send_followup · BLOCKED · opted_out`.
- **F. Web chat:** click **Chat with us** on the site, then **Continue**, then do the same intake by typing.
- **G. Multi-business:** use the business list in **Demo controls**, or `?biz=harborview`. Each business has its own facts file, calendar, bookings and dashboard.
- **H. Escalation:** say or type "I smell gas in my basement", or "water is pouring through my ceiling" or "sparks". The assistant tells the caller to leave and call 911 or the utility. It does not book, and it offers an owner callback. After the caller gives a name and number, an **URGENT callback task** appears on the dashboard. "Can I talk to a real person?" creates a normal callback task.

### Scripted lines that work well in mock mode

The mock is a slot-filling script. It handles natural phrasing, but these lines are known to work:
"Hi, some boards on my deck are rotting and I need someone to look at it." → "Dana Whitfield" → "301-555-0142" →
"1200 Example Lane" → "Tuesday morning" → "The first one" → "Thanks, bye".

### Recording a take

1. `npm start` (DeepSeek if `.env` has a key, otherwise mock), then click **Reset demo data** on the launcher.
2. Window layout: site on the left, the phone page in a narrow window on the right, the dashboard in a second tab or screen.
3. Dashboard: **Demo controls → Go to 10 AM**, and click **Set your name**.
4. Record B → C → D → E → F/G/H in order. Allow the mic when Chrome asks.

## How the hard rules are enforced (code pointers)

| Rule | Where |
|---|---|
| DeepSeek only, key only from `.env`, never logged | `server/config.js`, `server/llm/deepseek.js` (errors scrub the key) |
| No local models; speech behind an interface | `public/js/speech.js` (`createSpeech`, `registerSpeechProvider`) |
| Consent gate (server-side) | `server/agent.js` `hasConsent()`: `/api/turn` returns 403 with no `consents` row of `yes`. Nothing is stored and the LLM is not called. Notice text: `server/app.js` `CONSENT_NOTICE`. The client starts recognition only after consent is recorded (`public/js/site.js`). |
| Message-only path, no AI | `POST /api/conversations/:id/message` (never touches the LLM, stored with `ai_processed=0`) |
| Facts only, TBD never stated | `server/facts.js`: the prompt facts block plus a deterministic `guardReply()` that rewrites sentences with prices, locations, licences, reviews, years and warranties, and audits each rewrite (`facts_guard_rewrite`) |
| Demo banner | `public/site.html` / `site.js` |
| Outbound gate | `server/gate.js`. Order: STOP check, approval stamp by a named human (transactional exception only for the confirmation within 15 min of a caller-requested booking), max 3 per 24h, quiet hours 8am–8pm recipient time (the message is held and re-gated at 8am). The audit row is written **before** delivery; if the audit write fails, nothing is delivered. |
| Simulated SMS | `public/phone.html`: "Simulated SMS — no carrier connected" |
| Synthetic data only | `server/phone.js`: only fictional 555-01XX numbers are accepted |
| Tool validation | `server/tools.js` + `server/calendar.js`: no booking outside calendar hours, off-grid, in the past, double-booked, over a busy block, or in a life-safety conversation |
| Life safety | `server/safety.js`: deterministic keyword detection, independent of the LLM. Sets the conversation flag, prepends 911/utility guidance if the model left it out, blocks booking, and is audited. |

## Assumptions and limits (v1)

- **Business facts:** every business here is fictional. City, address, service area, services, prices and hours are `"TBD"`. The calendar (Mon–Fri 8–5, 60-minute visits, America/New_York) and the 3-day follow-up timing are generic and marked `"demo_placeholder": true`. The dashboard shows them that way.
- **Recipient time zone** for quiet hours is assumed to be America/New_York (synthetic contacts have no stored time zone).
- **STOP** revokes all texts (transactional and follow-up) from **that business** to that number. It also blocks pending drafts and held messages. There is no START or re-subscribe in v1.
- **Max 3 texts per 24h** is counted per recipient across all businesses.
- **Consent by voice:** the required notice says "Say 'yes' or press Continue". The spec also says no speech recognition before consent is recorded. By default the demo resolves this conservatively: **Continue** or **0** only. With `site.html?biz=oakline&voiceConsent=1`, one short recognition runs *after* the notice finishes and listens only for "yes". The words are matched in the browser and never sent to the server or stored. This is opt-in because Chrome's recognizer sends audio to Google.
- **Web chat** uses the same consent gate, with a chat-worded notice.
- **Browser speech** (Chrome `SpeechRecognition` and `speechSynthesis`) cannot be tested headlessly. Tests cover the interface with a fake browser and the server contract.
- **DeepSeek mode** was built against the official docs (checked 2026-11-08) but has **not** been run against the live API. No key was available. Thinking mode is disabled for voice latency.
