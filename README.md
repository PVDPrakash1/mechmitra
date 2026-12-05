# MechMitra 🔧: the voice that runs the garage

**A real-time, vernacular voice agent for India's two-wheeler repair garages, built on the Gemini Live API (native audio-to-audio).**

A mechanic lying under a Splendor, hands black with grease, compressor running, says:

> *"Bhai TS 09 EK 4521 aayi hai, brake se awaaz aa rahi hai, general service bhi karna hai… brake shoe daal do."*

MechMitra answers out loud in the same Hinglish. While it talks, it looks up the vehicle, opens a job card, checks the parts rack, reserves the brake shoe and adds labour. It then WhatsApps the owner an estimate **in Telugu script**, because Suresh garu reads Telugu. When Suresh taps *Approve*, MechMitra says *"Suresh garu ne approve kar diya"*. Nobody touched a screen.

It can also **see**: point the phone at a number plate and it opens that bike's job. And it **runs the money side** of the shop. It checks credit risk before giving udhaar, collects udhaar over UPI links, sends service-due reminders to every overdue customer in *their own* language, books service slots, and receives supplier stock.

```
Voice (Hinglish / Tenglish / Tanglish / Kannada / Marathi / Bengali, noisy floor) + camera
  → Understanding   Gemini Live native audio (+ video frames)
  → Reasoning       symptom → parts, fitment, stock, credit risk, customer language, dates
  → Action          20 backend tools: job cards, inventory, billing, udhaar ledger, WhatsApp, POs, bookings
  → Outcome         ₹ billed, minutes saved, udhaar collected, ₹ AI cost per action, all live on screen
```

**Measured, not claimed** (`npm run eval`, real Gemini Live model, details in [§5](#5-measured-results)):

| | |
|---|---|
| Right backend action with right arguments, 20 requests in 9 language mixes (text) | **20/20** |
| Same requests **spoken** (Gemini TTS voices, real-time stream), clean / 10 dB / 0 dB workshop noise | **19/20 · 20/20 · 18/20** (57/60) |
| End of speech → first backend action (p50) | **0.50 s** |
| End of speech → agent starts talking (p50) | **1.3 s** |
| AI cost of one complete *spoken* job (intake → parts → estimate on WhatsApp → bill), measured from `usageMetadata` | **₹5.3 – ₹6.7** |

---

## 1. Target user and setting

**Users:** owners and mechanics of India's small independent two-wheeler workshops. There are 2 to 6 people, one bay, a parts rack and a notebook. They speak Hindi, Telugu, Tamil, Kannada, Marathi or Bengali, mixed with English part names ("clutch plate", "chain sprocket kit").

**Physical environment:** an open-front shed by the road. Compressor and drill noise, horns, metal clanks, customers talking. The mechanic is under or beside a vehicle with oily hands, so picking up a phone, unlocking it and typing is not realistic. English-only menus would not help even if they could. The phone sits on a stand; the mechanic talks, and occasionally holds it up to a plate or a worn part.

## 2. Operational friction, and why it has to be voice

| Bottleneck today | What it costs the garage | How MechMitra removes it |
|---|---|---|
| Job cards are written in a notebook at the end, or never | Parts used on the bike are never billed (**revenue leakage**). No vehicle history | Logging happens *while* the work happens, by voice |
| "Is the brake shoe for Activa in stock?" means walking to the rack or calling the supplier | 2 to 5 min per check; stock-outs are discovered with the customer waiting | One sentence. Fitment-aware search, reorder PO on stock-out, goods inward by voice |
| Calling the customer to approve extra work | Bikes wait idle; the owner disputes the bill later | Gemini writes the estimate in the **customer's** language and script and WhatsApps it; the approval comes back as an event |
| Credit (*udhaar*) lives in memory or a diary | Money is never recovered; credit goes to people who don't pay | Risk check before credit, ledger updated on every bill, UPI-link reminders in the customer's language |
| No service reminders | Lost repeat business | "Jinki service due hai unko reminder bhej do" sends one personalised message per customer, each in their own language |
| Bookings by phone get forgotten | Idle bay hours, double bookings | Spoken booking with bay-capacity check and alternative slots |

Typing-based apps (garage DMS, Khatabook-style ledgers) already exist. They fail here for one reason: **the person doing the work cannot use a keyboard while doing it.**

## 3. Action execution path (spoken intent → database)

```mermaid
sequenceDiagram
  participant M as Mechanic (browser mic + camera)
  participant S as MechMitra server (Node)
  participant G as Gemini Live API
  participant DB as Garage backend
  M->>S: 16 kHz PCM (cost-gated) + 1 JPEG frame/s when camera is on
  S->>G: sendRealtimeInput(audio / video)
  G-->>S: toolCall lookup_vehicle(TS07GH1234)   (plate read from the camera frame)
  S->>DB: lookup → Pulsar, Imran, Hindi, ₹2,450 udhaar 74 days
  S-->>G: sendToolResponse
  G-->>S: toolCall open_job_card / check_credit_risk / …
  S->>DB: create job, score credit, reserve stock, price lines
  G-->>S: 24 kHz native audio ("J1042 khul gaya. Imran ka 2,450 pending hai, naya udhaar mat dijiye")
  S-->>M: audio + captions + live job card + action log + cost
  Note over M,G: Mechanic interrupts → serverContent.interrupted → playback flushed within one audio frame
  Note over DB,S: Customer taps Approve / pays UPI on WhatsApp → [EVENT] → agent announces it at the next pause
```

**20 tools, each a real read or write on the backend** ([server/tools.js](server/tools.js)):

| Area | Tools | What they do |
|---|---|---|
| Vehicle & job | `lookup_vehicle`, `register_vehicle`, `open_job_card` | Customer and vehicle history, preferred language, overdue service, pending udhaar. Tolerates a misheard plate (state code + last 4 digits) |
| Parts | `search_parts`, `add_part_to_job`, `remove_part_from_job`, `reorder_part`, `receive_stock` | Fuzzy search over shop-floor aliases ("break shoe", "race wire", "nune") with **fitment check**. Stock reserved and returned. A spoken correction ("nahi nahi, clutch plate hatao") undoes the line. PO on stock-out; goods inward closes the PO |
| Billing | `add_labour`, `get_job_estimate`, `close_job_and_invoice` | Rate cards, 18% GST, cash/UPI/udhaar split, 90-day reminder scheduled |
| Customer | `send_customer_update` | WhatsApp in the **customer's** language and native script; "ready" carries a UPI link |
| Credit & collections | `check_credit_risk`, `record_payment`, `send_payment_reminder` | Risk score and recommended limit from the ledger (pending amount, days pending, late payments, visits, lifetime spend). UPI-link reminders. Collections update the ledger |
| Growth | `get_service_due_list`, `send_service_reminders`, `book_appointment` | Overdue-service campaign with one Gemini-written message per customer in their language; bookings with bay-capacity check and nearest free slots |
| Owner | `get_day_summary` | Revenue, collections, open jobs, udhaar, low stock, today's bookings |
| Bonus | `record_customer_feedback` | Spoken feedback → curated review card in the customer's language → PNG download / WhatsApp share |

**Where Gemini reasons (not just transcribes):**
- **Code-switched speech → structured arguments.** "chain se khat-khat" → `complaints: ["chain noise"]`. "naale belige 11 gantege" → `slot: "2026-12-06T11:00"`. A plate spoken in Telugu digits → `TS09EK4521`.
- **Vision.** It reads the number plate or odometer from the camera and names worn parts ("brake shoe ki lining khatam") before searching for them.
- **Diagnosis.** "Pickup kam" on a 30,000 km Splendor → air filter / spark plug / clutch wear. It suggests these and adds them only after the mechanic confirms.
- **Context.** "Splendor mein brake shoe daal do" resolves to the one open Splendor job without asking for the number.
- **Money judgement.** It calls `check_credit_risk` before any udhaar and tells the owner "risk high, ₹2,450 already pending 74 days, take cash". The owner decides; Gemini advises.
- **Two or more languages at once.** It speaks Hinglish to the mechanic while writing Telugu to Suresh, Tamil to Priya, Kannada to Manjunath and Marathi to Sneha, all in a single reminder campaign.
- **Reacting to the world.** Customer approvals, rejections and UPI payments arrive as `[EVENT]`s. The server never injects one while someone is talking.

## 4. Commercial viability and unit economics

### What one job costs (measured)

The Live API bills the whole context window on every model turn, so per-minute estimates understate the cost. MechMitra reads Gemini's `usageMetadata` on every turn and prices each modality. The eval replays a complete job as a 5-utterance conversation (intake → parts + labour → estimate on WhatsApp → close bill → confirm UPI):

| | Measured |
|---|---|
| Backend actions executed | 10 |
| Tokens | 60,000 – 78,000 |
| **AI cost per complete job** | **₹5.3 – ₹6.7 spoken** (clean, 10 dB, 0 dB runs) · ₹4.1 typed |
| Where it goes (spoken, clean) | input audio ₹2.76 (the mechanic's speech **and the agent's own past replies**, kept in context) · input text ₹2.08 (prompt + tool schema, re-read every turn) · output audio ₹0.92 · thinking ₹0.19 |

Prices are Gemini native-audio Live list prices, configurable in `.env` (`PRICE_*_PER_M`). The header meter shows the real session cost live, and *Impact → Download session report* exports it.

### Per garage per month

*Garage volume and value are planning assumptions for a pilot (15 jobs/day, 26 days, average ticket ₹900 → ~₹3.5 lakh billed/month). The AI cost is measured.*

| Line | ₹ / month |
|---|---|
| **Price: ₹999 base + ₹10 per job** (390 jobs; ₹10 ≈ 1.1% of a ₹900 ticket) | **4,899** |
| Gemini Live, 390 jobs × ₹6.5 (measured, spoken, upper end) | ~2,535 |
| Reminders, udhaar collection and owner queries (≈ +15% sessions) | ~380 |
| WhatsApp utility messages (~3 per job; check current Meta India rates) | ~150 |
| Cloud Run + storage, amortised | ~60 |
| **Contribution margin** | **~1,770 (≈36%)** |

**Value to the garage owner** (assumptions, to be validated in a pilot):
- **Revenue leakage recovered.** If voice logging recovers 3% of parts and labour that used to go unbilled, that is ~₹10,500/month.
- **Repeat business.** Reminders that bring back 10 extra services a month add ~₹9,000.
- **Udhaar recovered.** UPI-link reminders plus refusing credit to high-risk customers. Even ₹3,000/month recovered pays for the product.
- **Time.** The dashboard counts minutes saved per action (`MANUAL_MINUTES`) and values them at `HOURLY_VALUE_INR`.
- → **~₹20,000+/month of value for ~₹4,900**, roughly 4× ROI. The price scales with jobs, so a small garage pays little.

### Why it holds up at scale, and how cost falls

1. **Cost gate on the mic.** The garage leaves the app open all day. Audio streams only while someone speaks (320 ms pre-roll, 1.2 s hangover); silence is never billed.
2. **Capped context.** `contextWindowCompression` with a 16k trigger and 8k target keeps an all-day session from billing an ever-growing history on every turn.
3. **Short spoken replies by design.** Output audio is the most expensive token type, so the agent is told to speak one sentence.
4. **Measured levers.** The eval's cost breakdown shows that re-billed context (audio and text) is ~75% of the cost. Starting a fresh Live session per job (the job card already holds the state) and trimming the prompt and tool schema attack exactly that. Trimming them, and moving to cheaper Live tiers as they ship, cuts cost per job directly. The eval re-measures each change.
5. **Distribution.** Spare-parts distributors already visit every garage weekly, and the PO and goods-inward tools give the distributor its own reason to push adoption.
6. **Same engine, other verticals.** Only the tool layer is garage-specific. Tyre shops, AC/appliance repair, mobile repair and tractor service reuse the bridge, prompt structure, eval harness and UI.

## 5. Measured results

`npm run eval` drives the **real Gemini Live model** with the same prompt, tools and VAD settings as the app. Every case runs on a fresh demo database. A case passes only if the right backend action ran with the right arguments: the right vehicle, part id and amount, the customer message in the customer's script, the booking resolved to the right date and time. Full reports: [eval/REPORT-text.md](eval/REPORT-text.md), [eval/REPORT-audio.md](eval/REPORT-audio.md).

**Text input** (isolates understanding + reasoning + action):

| Language mix | Correct | Speech end → first action (p50) | → first audio (p50) |
|---|---|---|---|
| Hinglish | 5/5 | 0.50 s | 1.37 s |
| Telugu-English | 3/3 | 0.52 s | 1.12 s |
| Tamil-English | 3/3 | 0.48 s | 1.10 s |
| Kannada-English | 2/2 | 0.61 s | 1.33 s |
| Marathi | 2/2 | 0.66 s | 2.91 s |
| Bengali | 1/1 | 0.41 s | 1.16 s |
| English (Indian) | 2/2 | 0.86 s | 2.79 s |
| Hindi (Devanagari) | 1/1 | 0.60 s | 1.51 s |
| Hindi → Telugu mid-sentence | 1/1 | 0.40 s | 1.08 s |
| **All** | **20/20** | **0.50 s** | **1.33 s** |

**Spoken input with workshop noise.** Each request is voiced by Gemini TTS (four voices), mixed with synthetic workshop noise (compressor rumble, 100 Hz hum, random metal clanks) at the given signal-to-noise ratio, and streamed in real time in 40 ms frames exactly like the browser mic. Latency is measured from the end of speech, so it includes the VAD's end-of-turn detection.

| Noise | Correct | Speech end → first action (p50) | → first audio (p50) | → first audio (p95) |
|---|---|---|---|---|
| Clean speech | 19/20 (95%) | 0.73 s | 1.55 s | 4.40 s |
| 10 dB SNR (loud workshop) | **20/20 (100%)** | 0.56 s | 1.24 s | 2.79 s |
| 0 dB SNR (noise as loud as the voice) | 18/20 (90%) | 0.53 s | 1.38 s | 2.57 s |
| **All** | **57/60 (95%)** | **0.60 s** | **1.40 s** | 2.57 s |

By language (spoken, all noise levels): Hinglish 15/15, Telugu-English 9/9, Hindi 3/3, Hindi→Telugu switch 3/3, Bengali 3/3, English 6/6, Tamil-English 8/9, Kannada-English 5/6, Marathi 5/6.

The whole job conversation completed **6/6 steps at every noise level** (clean, 10 dB, 0 dB).

The 3 misses: at 0 dB, two number plates were genuinely unintelligible ("MX para EQ…"), and the agent asked for the owner's details instead of guessing. In the third, speech recognition heard "KA 09" for "KA 05". The grader counts it as a miss, but the backend's plate tolerance still opened Manjunath's Activa.

**What the eval caught and fixed.** The first text run scored 15/20. In one case the agent said "WhatsApp lo pampicha" (*sent*) without calling the tool. In others it asked for the vehicle number when there was only one open job, or asked "which vehicle?" for a simple stock question. Three prompt rules fixed all of them: never claim an action without a successful tool call; resolve the job from context; answer stock questions immediately. Under noise the spoken eval still caught the agent saying *"J1041 mein daal diya"* (added) after only *searching* for the part, so a prompt rule was not enough. MechMitra now has a **claim guard** ([server/claim-guard.js](server/claim-guard.js)). If a spoken reply claims an action is done ("daal diya", "bhej diya", "book ho gaya", "పంపాను", "அனுப்பிட்டேன்"…) but no matching tool succeeded, the bridge immediately tells the agent to do it or say it isn't done. The 🛡️ line appears in the action list, and the Impact tab counts it. Spoken accuracy went from 53/59 to **57/60**, with no unbacked claims left. That is the point of the harness: every prompt, model or guard change is re-measured.

**At 0 dB** (noise as loud as the voice), the transcript of "TS 09 EK 4521" came back as "I 09 BK 4521". The agent still called `lookup_vehicle("TS09EK4521")` and opened the right job: native audio understanding plus the backend's plate tolerance.

## Key capabilities: how each is met

| Capability | Implementation |
|---|---|
| **Native real-time voice, sub-second flow** | Gemini Live native audio over WebSocket. AudioWorklet capture (40 ms PCM frames, 16 kHz) and gapless 24 kHz playback. The on-screen meter shows *heard → acted → replied* for every turn, plus p50/p95 in the Impact tab |
| **Interruptions / barge-in** | Gemini's VAD sends `interrupted`. The playback queue is flushed within one audio frame, the cut-off caption is marked ✋, and the interruption is counted. Spoken corrections trigger `remove_part_from_job` (counted as "corrections handled") |
| **Vernacular and code-switched** | Replies in the chosen language (English, Hindi, Telugu, Tamil, Kannada) or **"Match my language"**, which mirrors the speaker's own mix. Customer messages go out in the customer's language and native script. Screen UI in 5 languages. Eval across 9 language mixes |
| **Meaningful Gemini usage** | Vision (plates, odometer, parts), symptom diagnosis, fitment-aware selection, credit-risk advice, date resolution, multi-tool chaining, multilingual generation, reasoning over backend events. Gemini TTS is also used to build the spoken eval set |
| **Actionable execution** | Claim guard: the agent cannot say "done" for something no tool did. 20 tools writing to a persisted backend: jobs, stock, invoices, udhaar ledger, payments, WhatsApp outbox, POs, goods inward, bookings, reminders |
| **Acoustic / field resilience** | Browser echo cancellation, noise suppression and AGC. Low VAD start-sensitivity for noisy floors. A demo slider injects workshop noise into the live mic. Measured accuracy at 10 dB and 0 dB SNR. Misheard plates tolerated. Prices and stock always come from tools |
| **Measurable impact** | Header: billed today, minutes saved, voice actions, udhaar pending, session ₹ cost. Impact tab: latency p50/p95, cost per action, tokens, ₹ value of time saved, udhaar collected, reminders sent, corrections, interruptions, scripts heard, customer languages served. Downloadable session report |
| **Bonus: stories → shareable content** | Spoken customer feedback → curated review in the customer's language → 1080×1080 PNG card + one-tap WhatsApp share |

---

## Run it

Requires Node 20+ and Chrome or Edge. Use headphones for the cleanest barge-in demo.

```bash
npm install
cp .env.example .env        # put your GEMINI_API_KEY in .env (https://aistudio.google.com/apikey)
npm start                   # → http://localhost:8080
```

Tap the mic and talk. Tap **📷 Show camera** to let MechMitra see. `npm test` runs 19 backend and bridge tests (no API key needed). `npm run reset` (or *Demo controls → Reset*) restores the demo data.

```bash
npm run check                                      # diagnose the Gemini connection, list Live models for your key
npm run eval                                       # 20 text cases against the real Live model (~3 min)
npm run eval -- --full                             # + one whole job as a conversation (cost per job)
npm run eval -- --mode audio --snr clean,10,0      # spoken cases with workshop noise (~15 min)
```

**Billing.** A free-tier AI Studio key runs the app and the eval, but with tight rate limits, and some models (image generation) are not available. To use Google Cloud credits, either link a billing account to the AI Studio project, or run on Vertex AI: set `GOOGLE_GENAI_USE_VERTEXAI=true`, `GOOGLE_CLOUD_PROJECT` and `GOOGLE_CLOUD_LOCATION=us-central1`, then `gcloud auth application-default login`.

**Deploy (Cloud Run, WebSockets supported):** see the command at the top of the [Dockerfile](Dockerfile). **Set `ACCESS_CODE`** for any public URL. Without it, anyone with the link can talk to the agent on your credit. With it, the dashboard asks for the code once.

**Model:** defaults to `gemini-3.8-live`. In our tests it chained lookup → job → search → add part in 2.3 s, against ~14 s for `gemini-4-live`. Fallbacks are tried automatically: `gemini-4-live` → `gemini-3.1-flash-live-preview` → `gemini-2.5-flash-native-audio-preview-12-2025`.

**Troubleshooting:** run `npm run check`. A *404 before setup* usually means the wrong mode or API version (MechMitra forces `v1beta`; try `GEMINI_API_VERSION=v1alpha`). *401/403* means the key was rejected. A proxy or VPN that blocks WebSockets also breaks Live.

**Backend without voice:**
```bash
curl -XPOST localhost:8080/api/tool/check_credit_risk -H 'content-type: application/json' \
  -d '{"customer":"Imran","requested_amount":800}'
```

---

## 3-minute demo script

1. **Start.** Tap the mic. The agent greets you. *(native audio; the latency pill starts measuring)*
2. **Code-switched intake.** *"Bhai TS 09 EK 4521 aayi hai, brake se awaaz aa rahi hai, general service bhi."* → vehicle found; it mentions Telugu-speaking owner Suresh and overdue service; job J1041 opens.
3. **Interruption + correction.** While it answers, cut in: *"Ruko ruko, brake shoe daal do… aur clutch plate bhi… nahi nahi, clutch plate cancel."* → audio stops instantly (✋); the part is added and then removed.
4. **Camera.** Tap 📷 and show a number plate (or a photo of one): *"Yeh gaadi bhi aayi hai, chain se awaaz."* → plate read, second job opens.
5. **Credit judgement.** *"Imran ko 800 ka udhaar de sakte hain?"* → "Risk high: ₹2,450 pending for 74 days. Take cash."
6. **Noise + language switch.** Set the noise slider to ~60%. *"Splendor estimate entha ayyindi? Suresh garu ki WhatsApp lo pampu."* → total read back; a Telugu-script WhatsApp appears on **Customer phone**.
7. **The customer acts.** On Customer phone, tap **Approve** (or Reject). The agent announces it at the next pause.
8. **Growth in five languages.** *"Jinki service due hai unko reminder bhej do."* → Marathi, Kannada and Tamil messages go out at once. *"Kal subah 10 baje Priya madam ki Activa book karo."* → booked, with a Tamil confirmation.
9. **Close + collect.** *"Splendor ka bill bana do, poora UPI."* → invoice. On an udhaar reminder, tap **Pay ₹… UPI**. The ledger clears and the agent announces it.
10. **Bonus.** *"Customer bol raha hai 'bandi chala bagundi, thanks anna'."* → a Telugu review card; download it or share it on WhatsApp.

End on the **Impact** tab: latency p50/p95, ₹ per action, minutes saved, udhaar collected, languages served. Then **Download session report**.

---

## Project structure

```
server/
  index.js         Express + WebSocket server, REST tools, customer-phone webhooks, optional access code
  live-bridge.js   Gemini Live session: audio + camera relay, tool loop, interruptions, event injection,
                   session resumption, context cap, token-accurate cost meter
  tools.js         20 function declarations + handlers (the action layer) + customer-side events
  claim-guard.js   Catches "done" claims that no tool backed, makes the agent fix them
  prompt.js        System instruction: language mirroring, brevity, camera, action rules, live shop state
  gemini-config.js AI Studio / Vertex selection, model fallbacks, token pricing
  store.js         Mock garage backend (JSON-persisted): customers, vehicles, parts, jobs, invoices,
                   payments, outbox, POs, bookings, reminders, metrics
public/
  index.html, styles.css, app.js   Dashboard (talk · jobs · done / customer phone / shop / impact)
  i18n.js                          Screen text in English, Hindi, Telugu, Tamil, Kannada
  worklets/capture.js              16 kHz PCM capture + synthetic workshop-noise injector
  worklets/playback.js             Gapless 24 kHz playback, instant flush on interruption
eval/
  cases.js         20 spoken requests in 9 language mixes + one whole-job conversation
  REPORT-*.md      Latest measured results
scripts/
  eval.js          Live-model eval: TTS voicing, noise mixing at SNR, real-time streaming, grading, cost
  check.js         Connection diagnostics
test/              Backend flow, business tools and Live bridge tests (synthetic Gemini messages)
```

**Production path:** swap `store.js` for Postgres/Firestore or an existing garage DMS API. Swap the outbox and customer-phone webhooks for the WhatsApp Business Cloud API and a UPI collect/webhook provider. Package the dashboard (already an installable PWA) on a ₹6,000 Android phone with a Bluetooth neckband mic.
