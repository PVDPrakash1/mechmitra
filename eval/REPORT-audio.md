# MechMitra evaluation

Model **gemini-3.8-live** · input **spoken (Gemini TTS voices, streamed in real time)** · 2026-12-05 08:56 UTC · `npm run eval -- --mode audio`

A request passes only if the agent called the right backend action with the right arguments (right vehicle, right part id, right amount, customer message in the customer's script, booking resolved to the right date and time). Cost is computed from Gemini `usageMetadata` at the prices in `server/gemini-config.js`. The claim guard is on (as in the app: if the agent says an action is done but no tool did it, it is told to fix that). Latency counts only turns where the agent waited for the speaker to finish; a few times the VAD closed the turn at a pause right after the plate number and the agent acted before the sentence ended.

## By noise level (synthetic workshop noise: compressor rumble, 100 Hz hum, metal clanks)

| | Actions correct | End of speech → first action (p50) | → first audio (p50) | → first audio (p95) | AI cost / request |
|---|---|---|---|---|---|
| 0 dB SNR | 18/20 (90%) | 0.53 s | 1.38 s | 2.57 s | ₹0.47 |
| 10 dB SNR | 20/20 (100%) | 0.56 s | 1.24 s | 2.79 s | ₹0.54 |
| Clean speech | 19/20 (95%) | 0.73 s | 1.55 s | 4.40 s | ₹0.50 |

## By language

| | Actions correct | End of speech → first action (p50) | → first audio (p50) | → first audio (p95) | AI cost / request |
|---|---|---|---|---|---|
| Hinglish | 15/15 (100%) | 0.62 s | 1.24 s | 2.79 s | ₹0.45 |
| Tenglish | 9/9 (100%) | 0.61 s | 1.47 s | 1.88 s | ₹0.42 |
| Tanglish | 8/9 (89%) | 0.47 s | 1.56 s | 1.77 s | ₹0.61 |
| Kannada-English | 5/6 (83%) | 0.48 s | 1.17 s | 1.66 s | ₹0.33 |
| Marathi | 5/6 (83%) | 0.66 s | 1.66 s | 2.50 s | ₹0.74 |
| Bengali | 3/3 (100%) | 1.04 s | 1.47 s | 4.40 s | ₹0.29 |
| English | 6/6 (100%) | 0.75 s | 2.09 s | 2.45 s | ₹0.71 |
| Hindi | 3/3 (100%) | 0.71 s | 1.81 s | 1.86 s | ₹0.64 |
| Hindi+Telugu switch | 3/3 (100%) | 0.42 s | 0.91 s | 1.35 s | ₹0.30 |
| **All** | 57/60 (95%) | 0.60 s | 1.40 s | 2.57 s | ₹0.50 |

## Misses

| Case | SNR | Heard | Actions called |
|---|---|---|---|
| kn-intake | clean | KA 09 MN 3344 ಬಂದಿದೆ. ಸರ್ವಿಸ್ ಮಾಡಬೇಕು. | lookup_vehicle({"reg_number":"KA09MN3344"}) |
| ta-intake | 0 | N22CX7788start pannum podhu jerk aagudhu. | lookup_vehicle({"reg_number":"TS09CX7788"}) |
| mr-intake | 0 | MX para EQ BadshahBreak neat lagat nahi. | lookup_vehicle({"reg_number":"MH12EQ5781"}) |

## One whole job as a conversation

1. "Bhai TS 09 EK 4521 aayi hai, brake se awaaz aa rahi hai, general service bhi."
2. "Brake shoe aur engine oil daal do, labour bhi general service aur brake job laga do."
3. "Total kitna hua? Suresh garu ko WhatsApp pe estimate bhej do."
4. "Ho gaya kaam. Bill bana do, poora UPI se diya."
5. "Haan, UPI."

| SNR | Steps done | Backend actions | Tokens | AI cost for the job |
|---|---|---|---|---|
| clean | 6/6 | 10 | 74,212 | ₹6.67 ($0.0757) |
| 10 | 6/6 | 10 | 78,475 | ₹6.60 ($0.0750) |
| 0 | 6/6 | 10 | 59,531 | ₹5.31 ($0.0603) |

Where the cost of one job goes:

| Token type | Tokens | Cost |
|---|---|---|
| input audio | 10,467 | ₹2.76 |
| input text | 47,251 | ₹2.08 |
| output audio | 867 | ₹0.92 |
| thoughts | 1,076 | ₹0.19 |
