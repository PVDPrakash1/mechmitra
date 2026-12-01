# MechMitra 🔧 — the voice that runs the garage

**A real-time, vernacular voice agent for India's two-wheeler repair garages, built on the Gemini Live API (native audio-to-audio).**

A mechanic lying under a Splendor, hands black with grease, compressor running, says:

> *"Bhai TS 09 EK 4521 aayi hai, brake se awaaz aa rahi hai, general service bhi karna hai… brake shoe daal do."*

MechMitra answers out loud in the same Hinglish. While it talks, it looks up the vehicle, opens a job card, checks the parts rack, reserves the brake shoe and adds labour. Then it sends the owner a **WhatsApp estimate in Telugu script**, because Suresh garu reads Telugu. A few seconds later it says *"Suresh garu ne approve kar diya"*. Nobody touched a screen.

```
Voice (Hinglish / Tenglish / Tanglish, noisy floor)
  → Understanding (Gemini Live native audio)
  → Gemini reasoning (symptom → likely parts, stock, fitment, customer language)
  → Action execution (job card, inventory, billing, WhatsApp, purchase order, udhaar ledger)
  → Measurable outcome (minutes saved, parts billed, ₹ AI cost per session — live on screen)
```

---

## 1. Target user and setting

**Users:** Owners and mechanics of India's small independent two-wheeler workshops: 2 to 6 people, one bay, a parts rack, a notebook. They speak Hindi, Telugu, Tamil, Kannada or Marathi, mixed with English part names ("clutch plate", "chain sprocket kit").

**Physical environment:** an open-front shed by the road. There is compressor and drill noise, horns, metal clanks, and customers talking. The mechanic is under or beside a vehicle and their hands are oily. They cannot pick up a phone, unlock it and type, and English-only menus would not help even if they could.

## 2. Operational friction, and why it has to be voice

| Bottleneck today | What it costs the garage | Why only voice fixes it |
|---|---|---|
| Job cards are written in a notebook at the end, or never | Parts used on the bike are never billed (**revenue leakage**). No vehicle history | Logging must happen *at the moment of work*, while hands are busy |
| "Is the brake shoe for Activa in stock?" means walking to the rack or calling the supplier | 2 to 5 min per check, and stock-outs are found only when the customer is waiting | Asking the question costs a sentence |
| Calling the customer to approve extra work | Bikes wait idle, the owner disputes the bill later | Gemini drafts the approval in the **customer's** language and script and sends it |
| Credit (*udhaar*) lives in memory or a diary | Money is never recovered | Every invoice writes the balance to the ledger automatically |
| No service reminders | Lost repeat business | A reminder is scheduled automatically on invoice close |

Typing-based apps (garage DMS, Khatabook-style ledgers) already exist, and they fail here for one reason: **the person doing the work cannot use a keyboard while doing it.** MechMitra turns the workshop's spoken language, the way it is already spoken, into structured transactions.

## 3. Action execution path (spoken intent → database)

```mermaid
sequenceDiagram
  participant M as Mechanic (browser mic)
  participant S as MechMitra server (Node)
  participant G as Gemini Live API
  participant DB as Garage backend
  M->>S: 16 kHz PCM (cost-gated stream)
  S->>G: sendRealtimeInput(audio)
  G-->>S: toolCall lookup_vehicle(TS09EK4521)
  S->>DB: lookup → Splendor, Suresh, Telugu, service overdue
  S-->>G: sendToolResponse
  G-->>S: toolCall open_job_card / search_parts / add_part_to_job
  S->>DB: create job, reserve stock, price lines
  G-->>S: 24 kHz native audio reply ("Ho gaya, J1041 khul gaya…")
  S-->>M: audio + captions + live job card + action log
  Note over M,G: Mechanic interrupts → serverContent.interrupted → playback flushed instantly
```

**12 tools, each a real write or read on the backend** (`server/tools.js`):

| Tool | Effect |
|---|---|
| `lookup_vehicle` / `register_vehicle` | Customer and vehicle history, preferred language, overdue service, pending udhaar. Tolerates a misheard plate (matches on state code + last 4 digits) |
| `open_job_card` | Creates the job with normalised complaints and odometer reading |
| `search_parts` | Fuzzy search over shop-floor aliases ("break shoe", "race wire", "nune") plus **fitment check** against the vehicle model |
| `add_part_to_job` / `remove_part_from_job` | Reserves or returns stock. Removal is what makes a spoken correction ("nahi nahi, clutch plate nahi!") work |
| `add_labour` | Uses standard rate cards or a spoken amount |
| `get_job_estimate` | Itemised parts, labour and 18% GST |
| `send_customer_update` | WhatsApp in the **customer's** language and native script. A "ready" message carries a UPI pay link |
| `close_job_and_invoice` | Invoice, cash/UPI/udhaar split, udhaar ledger update, 90-day reminder |
| `reorder_part` | Purchase order sent to the right supplier |
| `get_day_summary` | Revenue, collections, open jobs, udhaar, low stock |
| `record_customer_feedback` | *(Bonus)* Spoken feedback → curated, shareable review card in the customer's language |

**Where Gemini actively reasons (not just transcribes):**
- Normalises code-switched speech into structured arguments: "chain se khat-khat" → `complaints: ["chain noise"]`. A plate spoken digit by digit in Telugu → `TS09EK4521`.
- Diagnoses from symptoms: "pickup kam" on a 30,000 km Splendor → air filter / spark plug / clutch wear. It suggests the likely parts and adds them only after the mechanic confirms.
- Picks the part that fits *this* model and is in stock. On a stock-out it proposes a reorder.
- Writes in **two languages at once**: it speaks Hinglish to the mechanic and writes Telugu script to the customer.
- Reacts to backend events. A customer's WhatsApp approval arrives as an `[EVENT]`, and the agent announces it at the next natural pause. The server never injects an event while someone is talking.

## 4. Commercial viability and unit economics

*All figures below are planning assumptions for a pilot. Check them against a real garage before relying on them.*

**Per-job AI cost** at Gemini 3.8 Live list prices ($0.005/min audio in, ~$0.018/min audio out):

| | Per job |
|---|---|
| Mechanic speech streamed (cost-gated) | ~1.25 min → $0.006 |
| Agent speech (one-sentence replies by design) | ~0.7 min → $0.013 |
| **AI cost per job** | **≈ $0.019 ≈ ₹1.7** |

**Per garage per month** (15 jobs/day, 26 days, average ticket ₹900 → ~₹3.5 lakh billed):

| Line | ₹ / month |
|---|---|
| Subscription price | **1,499** |
| Gemini Live audio (390 jobs × ₹1.7) | ~660 |
| WhatsApp utility messages (~3 per job; check current Meta India rates) | ~150 |
| Cloud Run + storage, amortised | ~60 |
| **Contribution margin** | **~630 (≈42%)** |

**Value to the garage owner:**
- **Revenue leakage recovered:** if voice logging recovers even 3% of parts and labour that used to go unbilled, that is ~₹10,500/month.
- **Repeat business:** automatic reminders that bring back 10 extra services a month add ~₹9,000.
- **Time:** ~45 to 60 minutes a day of writing, rack-walking and phone calls. The dashboard counts minutes saved per action using conservative manual-time estimates in `MANUAL_MINUTES`.
- → **roughly 10× return on a ₹1,499 subscription.**

**Why it holds up at scale:**
1. **Client-side cost gate.** A garage leaves the app open all day, but Live API input is billed per streamed minute. MechMitra streams only while someone speaks, with a 320 ms pre-roll and 1.2 s hangover. This cuts billed input by roughly 80 to 90%, and it is what makes the ₹1.7/job figure possible.
2. **Short replies by prompt design.** Output audio is the expensive side, so the agent is told to speak one sentence.
3. **The live cost meter** in the header shows the real ₹ spent in each session, so the unit economics can be checked during the demo.
4. **Distribution:** spare-parts distributors (who already visit every garage weekly) and OEM service networks. The PO tool sends orders to the distributor, which gives the distributor its own reason to push adoption.
5. **Same engine, other verticals:** the tool layer is the only garage-specific part. Tyre shops, AC/appliance repair, mobile repair and tractor service reuse the bridge, prompt structure and UI unchanged.

---

## Key capabilities: how each is met

| Capability | Implementation |
|---|---|
| **Native real-time voice, sub-second flow** | Gemini Live native audio over WebSocket. AudioWorklet capture (40 ms PCM frames, resampled to 16 kHz) and gapless 24 kHz playback. On-screen **voice→voice latency meter** (end of your speech → first agent audio, including VAD end-of-turn) with sparkline and average |
| **Interruptions / barge-in** | Gemini's automatic VAD sends `interrupted`. The playback queue is flushed within one audio frame, the cut-off caption is marked *⟂ interrupted*, and an interruption counter is shown. A spoken correction triggers `remove_part_from_job` |
| **Vernacular and code-switched** | The model mirrors the speaker's mix (Hinglish, Tenglish, Tanglish, Kanglish…). Customer messages are written in the customer's own language and native script. Part search has shop-floor aliases. Live captions of both sides |
| **Meaningful Gemini usage** | Symptom diagnosis, fitment-aware part selection, multi-tool chaining, two-language output, reasoning over backend events |
| **Actionable execution** | 12 tools writing to a persisted backend: job cards, stock, invoices, udhaar ledger, WhatsApp outbox, purchase orders, reminders |
| **Acoustic / field resilience** | Browser echo cancellation, noise suppression and AGC. Low VAD start-sensitivity for noisy floors. **"Inject workshop noise" slider** mixes synthetic compressor rumble, 100 Hz hum and random metal clanks into the stream sent to Gemini, so robustness can be shown live. Misheard plates are tolerated. Prices and stock always come from tools, never from the model's guess |
| **Measurable impact** | Header metrics: voice actions, minutes saved, billed today, udhaar outstanding, session AI cost in ₹ |
| **Bonus: stories → shareable content** | `record_customer_feedback`: spoken customer feedback → curated, shareable review card in their language |

---

## Run it

Requires Node 20+ and Chrome or Edge. Use headphones for the cleanest barge-in demo.

```bash
npm install
cp .env.example .env        # put your GEMINI_API_KEY in .env (from https://aistudio.google.com)
npm start                   # → http://localhost:8080
```

Click the mic and start talking. `npm run reset` restores the demo data. `npm test` runs the backend and bridge tests (no API key needed).

**On Google Cloud (Vertex AI):** set `GOOGLE_GENAI_USE_VERTEXAI=true`, `GOOGLE_CLOUD_PROJECT` and `GOOGLE_CLOUD_LOCATION`, and use a Vertex model id (see `.env.example`). Deploy with the command at the top of the `Dockerfile` (Cloud Run supports WebSockets).

**Model:** defaults to `gemini-3.8-live`. If your key or region does not have it yet, set `GEMINI_MODEL=gemini-2.5-flash-native-audio-preview-12-2025` (AI Studio). Vertex's `gemini-live-2.5-flash-native-audio` is scheduled for discontinuation on 13 Dec 2026, so prefer the 3.x Live models there.

**Troubleshooting the Gemini connection:** run `npm run check`. It prints which mode is in use (AI Studio key or Vertex AI), lists the Live models your key can use, and tries each one. The app also falls back automatically: `gemini-3.8-live` → `gemini-3.1-flash-live-preview` → `gemini-2.5-flash-native-audio-preview-12-2025`.
- *404 before setup completed*: @google/genai 3.x defaults to the `v1` API, which has no Live endpoint. MechMitra now forces `v1beta` (override with `GEMINI_API_VERSION=v1alpha`). Otherwise it is usually the wrong mode. Use either an AI Studio key with no `GOOGLE_GENAI_USE_VERTEXAI` set anywhere, or Vertex AI with a real project and a regional location such as `us-central1`. The Live API does not work with `global`. A corporate proxy or VPN that blocks WebSockets can also cause it; try another network.
- *401/403*: the key is invalid or restricted. Create a new one at https://aistudio.google.com/apikey and paste it into `.env` without quotes.

**Try the backend without voice:**
```bash
curl -XPOST localhost:8080/api/tool/search_parts -H 'content-type: application/json' \
  -d '{"query":"break shoe","vehicle_model":"Hero Splendor Plus"}'
```

---

## 3-minute demo script

Each step covers one or more judging checkpoints.

1. **Start + greeting.** Tap the mic. The agent greets you in Hinglish. *(native audio, latency meter starts)*
2. **Code-switched job intake.** *"Bhai TS 09 EK 4521 aayi hai, brake se awaaz aa rahi hai, general service bhi."* → vehicle found, it notes Telugu-speaking owner Suresh, service overdue, and opens job J1041. *(Hinglish, 2 backend actions)*
3. **Interruption.** While it is answering, cut in: *"Ruko ruko, brake shoe daal do aur oil change bhi."* The audio stops instantly, the caption is marked interrupted, and parts are added. *(barge-in)*
4. **Correction.** *"Aur clutch plate bhi… nahi nahi, clutch plate cancel."* → part removed, stock returned.
5. **Switch language + noise.** Move the noise slider to ~60%. Switch to Telugu-English: *"Estimate entha ayyindi? Customer ki WhatsApp pampu."* → total read back. A Telugu-script WhatsApp appears in the outbox. *(Tenglish, noise, customer-language output)*
6. **Async event.** About 9 seconds later the agent says the customer approved. *(backend event → voice)*
7. **Stock-out reasoning.** *"Pulsar TS 07 GH 1234 ka chain sprocket kit hai kya?"* → out of stock, it offers to reorder; *"haan, 2 mangwa lo"* → PO sent to Rolon Distributors.
8. **Close + udhaar.** *"Splendor ka bill bana do, 1000 UPI mein diya, baaki udhaar."* → it confirms once, invoices, writes udhaar, schedules a reminder. The header metrics update.
9. **Bonus.** *"Customer bol raha hai 'bandi chala bagundi, thanks anna'"* → a shareable Telugu review card appears.

Point to the **latency meter**, **action log (ms per tool)**, **minutes saved** and **₹ session cost** at the end.

---

## Project structure

```
server/
  index.js        Express + WebSocket server, REST tool endpoint
  live-bridge.js  Gemini Live session: audio relay, tool loop, interruptions, event injection, session resumption, cost meter
  tools.js        12 function declarations + handlers (the action layer)
  prompt.js       System instruction: language mirroring, brevity, agent behaviour
  store.js        Mock garage backend (JSON-persisted): customers, vehicles, parts, jobs, invoices, outbox, POs
public/
  index.html, styles.css, app.js   Dashboard
  worklets/capture.js              16 kHz PCM capture + synthetic workshop-noise injector
  worklets/playback.js             Gapless 24 kHz playback with instant flush on interruption
test/             Backend flow tests + Live bridge tests with synthetic Gemini messages
```

**Production path:** swap `store.js` for Postgres/Firestore or an existing garage DMS API. Swap the outbox for the WhatsApp Business Cloud API and a real webhook for approvals. Package the dashboard as a PWA on a ₹6,000 Android phone with a Bluetooth neckband mic.
