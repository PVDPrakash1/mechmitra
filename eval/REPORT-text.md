# MechMitra evaluation

Model **gemini-3.8-live** · input **text** · 2026-12-05 08:41 UTC · `npm run eval`

A request passes only if the agent called the right backend action with the right arguments (right vehicle, right part id, right amount, customer message in the customer's script, booking resolved to the right date and time). Cost is computed from Gemini `usageMetadata` at the prices in `server/gemini-config.js`. Latency counts only turns where the agent waited for the speaker to finish; a few times the VAD closed the turn at a pause right after the plate number and the agent acted before the sentence ended.

## By language

| | Actions correct | End of speech → first action (p50) | → first audio (p50) | → first audio (p95) | AI cost / request |
|---|---|---|---|---|---|
| Hinglish | 5/5 (100%) | 0.50 s | 1.37 s | 2.90 s | ₹0.48 |
| Tenglish | 3/3 (100%) | 0.52 s | 1.12 s | 2.03 s | ₹0.39 |
| Tanglish | 3/3 (100%) | 0.48 s | 1.10 s | 1.47 s | ₹0.39 |
| Kannada-English | 2/2 (100%) | 0.61 s | 1.33 s | 1.33 s | ₹0.30 |
| Marathi | 2/2 (100%) | 0.66 s | 2.91 s | 2.91 s | ₹0.50 |
| Bengali | 1/1 (100%) | 0.41 s | 1.16 s | 1.16 s | ₹0.28 |
| English | 2/2 (100%) | 0.86 s | 2.79 s | 2.79 s | ₹0.77 |
| Hindi | 1/1 (100%) | 0.60 s | 1.51 s | 1.51 s | ₹0.30 |
| Hindi+Telugu switch | 1/1 (100%) | 0.40 s | 1.08 s | 1.08 s | ₹0.28 |
| **All** | 20/20 (100%) | 0.50 s | 1.33 s | 2.91 s | ₹0.44 |

## One whole job as a conversation

1. "Bhai TS 09 EK 4521 aayi hai, brake se awaaz aa rahi hai, general service bhi."
2. "Brake shoe aur engine oil daal do, labour bhi general service aur brake job laga do."
3. "Total kitna hua? Suresh garu ko WhatsApp pe estimate bhej do."
4. "Ho gaya kaam. Bill bana do, poora UPI se diya."
5. "Haan, UPI."

| SNR | Steps done | Backend actions | Tokens | AI cost for the job |
|---|---|---|---|---|
| - | 6/6 | 10 | 55,563 | ₹4.13 ($0.0469) |

Where the cost of one job goes:

| Token type | Tokens | Cost |
|---|---|---|
| input text | 38,216 | ₹1.68 |
| input audio | 4,227 | ₹1.12 |
| output audio | 602 | ₹0.64 |
| thoughts | 658 | ₹0.12 |
