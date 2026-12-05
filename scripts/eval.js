// npm run eval: measures MechMitra against the real Gemini Live model.
//
//   node scripts/eval.js                        text input, all cases
//   node scripts/eval.js --mode audio --snr clean,10,0
//                                                spoken input: Gemini TTS voices the cases, synthetic workshop
//                                                noise (compressor rumble, hum, metal clanks) is mixed in at each SNR,
//                                                and the audio is streamed in real time like a microphone
//   node scripts/eval.js --full                 also run one whole job as a conversation (cost per job)
//   node scripts/eval.js --only hi-intake,ta-stock
//
// Every case runs on a fresh copy of the demo database with the same prompt, tools and VAD settings as the app.
// Results: eval/results/*.json and a summary in eval/REPORT.md.
import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.MECHMITRA_DB = path.join(os.tmpdir(), `mechmitra-eval-${process.pid}.json`);

const { Modality, StartSensitivity, EndSensitivity } = await import('@google/genai');
const { geminiSettings, makeClient, costOfUsage, pricing } = await import('../server/gemini-config.js');
const { functionDeclarations, executeTool } = await import('../server/tools.js');
const { systemInstruction } = await import('../server/prompt.js');
const { reset, load, istNow } = await import('../server/store.js');
const { CASES, FULL_JOB } = await import('../eval/cases.js');
const { unbackedClaims, correctionEvent } = await import('../server/claim-guard.js');

// ---------------- args ----------------
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const MODE = arg('--mode', 'text');
const SNRS = MODE === 'audio' ? arg('--snr', 'clean,10,0').split(',') : ['-'];
const ONLY = arg('--only', '') ? arg('--only').split(',') : null;
const FULL = argv.includes('--full');
const NO_CASES = argv.includes('--no-cases');
const GUARD = !argv.includes('--no-guard'); // same claim guard as the app
const FROM = arg('--from', ''); // rebuild the report from a saved results JSON, without calling Gemini
const MODEL = arg('--model', geminiSettings().models[0]);
const TTS_MODELS = (process.env.EVAL_TTS_MODELS || 'gemini-3.8-flash-lite-tts,gemini-3.8-flash-tts,gemini-2.5-flash-preview-tts').split(',');
const AUDIO_CACHE = path.join(ROOT, 'data', 'eval-audio');

const ai = makeClient();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();
const pctl = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
const fmtS = (ms) => (ms == null ? '—' : (ms / 1000).toFixed(2) + ' s');
const tomorrow = istNow(new Date(Date.now() + 86400000)).slice(0, 10);

// ---------------- speech synthesis (cached) ----------------
function parseAudio(b64, mime) {
  let buf = Buffer.from(b64, 'base64');
  let rate = Number(/rate=(\d+)/.exec(mime)?.[1] || 24000);
  if (/wav/.test(mime) || buf.toString('ascii', 0, 4) === 'RIFF') {
    rate = buf.readUInt32LE(24);
    let off = 12;
    while (off < buf.length - 8) {
      const id = buf.toString('ascii', off, off + 4), size = buf.readUInt32LE(off + 4);
      if (id === 'data') { buf = buf.subarray(off + 8, off + 8 + size); break; }
      off += 8 + size;
    }
  }
  const i16 = new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + (buf.length & ~1)));
  const f = Float32Array.from(i16, (v) => v / 32768);
  return resample(f, rate, 16000);
}
function resample(x, from, to) {
  if (from === to) return x;
  const n = Math.floor((x.length * to) / from), y = new Float32Array(n), r = from / to;
  for (let i = 0; i < n; i++) { const p = i * r, j = Math.floor(p), f = p - j; y[i] = (x[j] || 0) * (1 - f) + (x[j + 1] || 0) * f; }
  return y;
}

async function speak(text, voice) {
  fs.mkdirSync(AUDIO_CACHE, { recursive: true });
  const file = path.join(AUDIO_CACHE, crypto.createHash('sha1').update('v2|' + voice + '|' + text).digest('hex').slice(0, 16) + '.f32');
  if (fs.existsSync(file)) { const b = fs.readFileSync(file); return new Float32Array(b.buffer, b.byteOffset, b.length / 4); }
  // Only the words: lite TTS models read any style instruction aloud.
  const prompt = text;
  for (const model of TTS_MODELS) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await ai.models.generateContent({ model, contents: prompt, config: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } });
        const p = r.candidates?.[0]?.content?.parts?.find((x) => x.inlineData);
        if (!p) throw new Error('no audio in response');
        const pcm = parseAudio(p.inlineData.data, p.inlineData.mimeType || '');
        fs.writeFileSync(file, Buffer.from(pcm.buffer));
        return pcm;
      } catch (e) {
        const msg = String(e.message);
        const wait = Number(/retry in ([\d.]+)s/i.exec(msg)?.[1] || 0) * 1000;
        if (/429|503|UNAVAILABLE|RESOURCE_EXHAUSTED/.test(msg) && attempt < 2 && wait < 40000) { await sleep(wait || 4000 * (attempt + 1)); continue; }
        console.warn(`    tts ${model}: ${msg.slice(0, 120)}`);
        break;
      }
    }
  }
  return null;
}

// ---------------- workshop noise ----------------
function workshopNoise(n, rate = 16000, seed = 7) {
  let s = seed; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const out = new Float32Array(n); let brown = 0, clankAmp = 0, clankF = 0, phase = 0, next = rate * 0.4;
  for (let i = 0; i < n; i++) {
    const white = rnd() * 2 - 1;
    brown = (brown + 0.02 * white) / 1.02;
    const hum = Math.sin((2 * Math.PI * 100 * i) / rate) * 0.25;
    if (--next <= 0) { clankAmp = 0.9; clankF = 1800 + rnd() * 2600; next = rate * (0.6 + rnd() * 2.2); }
    let c = 0;
    if (clankAmp > 0.001) { phase += (2 * Math.PI * clankF) / rate; c = Math.sin(phase) * clankAmp * (0.6 + 0.4 * rnd()); clankAmp *= 0.9993 ** (48000 / rate); }
    out[i] = brown * 3.5 + hum + c + white * 0.08;
  }
  return out;
}
const rms = (x) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / Math.max(1, x.length));
function activeRms(x) {
  const frames = []; for (let i = 0; i + 320 <= x.length; i += 320) frames.push(rms(x.subarray(i, i + 320)));
  const peak = Math.max(...frames); const act = frames.filter((f) => f > peak * 0.1);
  return Math.sqrt(act.reduce((a, v) => a + v * v, 0) / Math.max(1, act.length));
}
/** Lead-in + speech + tail, with workshop noise at the given SNR (dB) under all of it. */
function mixForMic(speech, snr) {
  const lead = 6400, tail = 19200; // 0.4 s before, 1.2 s after (the app's mic hangover)
  const x = new Float32Array(lead + speech.length + tail); x.set(speech, lead);
  if (snr !== 'clean') {
    const noise = workshopNoise(x.length);
    const k = activeRms(speech) / rms(noise) / 10 ** (Number(snr) / 20);
    for (let i = 0; i < x.length; i++) x[i] = Math.max(-1, Math.min(1, x[i] + noise[i] * k));
  }
  return { pcm: x, speechEndSample: lead + speech.length };
}

// ---------------- one Live session ----------------
function liveConfig(db) {
  return {
    responseModalities: [Modality.AUDIO],
    systemInstruction: systemInstruction(db.garage, 'auto', db),
    tools: [{ functionDeclarations }],
    inputAudioTranscription: {}, outputAudioTranscription: {},
    realtimeInputConfig: { automaticActivityDetection: { startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW, endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH, prefixPaddingMs: 120, silenceDurationMs: 450 } },
    contextWindowCompression: { triggerTokens: '16000', slidingWindow: { targetTokens: '8000' } },
  };
}

async function openSession() {
  const st = { calls: [], userText: '', agentText: '', usd: 0, tokens: 0, mod: {}, guards: 0, turnText: '', turnTools: [], turnCompletes: 0, lastActivity: now(), firstTool: null, firstAudio: null, errors: [] };
  let ready; const setup = new Promise((r) => (ready = r));
  const session = await ai.live.connect({
    model: MODEL, config: liveConfig(load()),
    callbacks: {
      onmessage: async (m) => {
        if (m.setupComplete) ready();
        if (m.usageMetadata) {
          const u = m.usageMetadata;
          st.usd += costOfUsage(u); st.tokens += u.totalTokenCount || 0;
          const add = (k, v) => { st.mod[k] = (st.mod[k] || 0) + (v || 0); };
          for (const d of u.promptTokensDetails || []) add('in_' + d.modality, d.tokenCount);
          for (const d of u.responseTokensDetails || []) add('out_' + d.modality, d.tokenCount);
          add('thoughts', u.thoughtsTokenCount);
        }
        const sc = m.serverContent;
        if (sc?.inputTranscription?.text) st.userText += sc.inputTranscription.text;
        if (sc?.outputTranscription?.text) { st.agentText += sc.outputTranscription.text; st.turnText += sc.outputTranscription.text; st.lastActivity = now(); }
        if (sc?.modelTurn?.parts?.some((p) => p.inlineData)) { st.firstAudio ??= now(); st.lastActivity = now(); }
        if (sc?.turnComplete) {
          st.turnCompletes += 1; st.lastActivity = now();
          if (GUARD && !st.guardUsed) setTimeout(() => {
            const kinds = unbackedClaims(st.turnText, st.turnTools);
            if (!kinds.length || st.guardUsed) return;
            st.guardUsed = true; st.guards += 1; st.lastActivity = now();
            session.sendClientContent({ turns: [{ role: 'user', parts: [{ text: correctionEvent(kinds) }] }], turnComplete: true });
          }, 1200);
        }
        if (m.toolCall?.functionCalls?.length) {
          st.firstTool ??= now(); st.lastActivity = now();
          const rs = [];
          for (const fc of m.toolCall.functionCalls) {
            const { result } = await executeTool(fc.name, fc.args);
            const { _summary, _share, _async, _units, ...out } = result;
            st.calls.push({ name: fc.name, args: fc.args, ok: result.ok !== false });
            if (result.ok !== false) st.turnTools.push(fc.name);
            rs.push({ id: fc.id, name: fc.name, response: { output: out } });
          }
          session.sendToolResponse({ functionResponses: rs });
        }
      },
      onerror: (e) => st.errors.push(String(e.message || e)),
      onclose: (e) => { if (e.code !== 1000) st.errors.push(`closed ${e.code} ${e.reason}`); },
    },
  });
  await Promise.race([setup, sleep(15000)]);
  return { session, st };
}

async function sendUtterance(session, st, input) {
  st.firstTool = null; st.firstAudio = null; st.turnText = ''; st.guardUsed = false;
  if (input.text) { session.sendRealtimeInput({ text: input.text }); return now(); }
  // Real-time paced 40 ms frames, like the browser mic.
  const { pcm, speechEndSample } = input.audio;
  const i16 = Int16Array.from(pcm, (v) => (v < 0 ? v * 0x8000 : v * 0x7fff));
  const t0 = now(); let speechEnd = null;
  for (let off = 0, k = 0; off < i16.length; off += 640, k++) {
    const chunk = Buffer.from(i16.buffer, off * 2, Math.min(640, i16.length - off) * 2);
    session.sendRealtimeInput({ audio: { data: chunk.toString('base64'), mimeType: 'audio/pcm;rate=16000' } });
    if (speechEnd == null && off + 640 >= speechEndSample) speechEnd = now();
    const due = t0 + (k + 1) * 40; const wait = due - now(); if (wait > 0) await sleep(wait);
  }
  session.sendRealtimeInput({ audioStreamEnd: true });
  return speechEnd ?? now();
}

/** Wait until the agent has gone quiet (or the expected actions happened and the turn closed). */
async function settle(st, done, { cap = 30000, quiet = 5000 } = {}) {
  const t0 = now();
  while (now() - t0 < cap) {
    await sleep(200);
    if (done() && st.turnCompletes > 0 && now() - st.lastActivity > 1500) return;
    if (now() - st.lastActivity > quiet && now() - t0 > quiet) return;
  }
}

function check(expect, calls) {
  return expect.map(([name, pred]) => ({ name, ok: calls.some((c) => c.name === name && c.ok !== undefined && safe(() => pred(c.args || {}, { tomorrow }))) }));
}
const safe = (f) => { try { return !!f(); } catch { return false; } };

async function runCase(c, snr) {
  reset();
  for (const [tool, args] of c.setup || []) await executeTool(tool, args);
  let input = { text: c.text };
  if (MODE === 'audio') {
    const speech = await speak(c.say || c.text, c.voice || 'Puck');
    if (!speech) return { id: c.id, lang: c.lang, snr, skipped: 'tts_unavailable' };
    input = { audio: mixForMic(speech, snr) };
  }
  const { session, st } = await openSession();
  st.turnCompletes = 0;
  const tEnd = await sendUtterance(session, st, input);
  st.lastActivity = now();
  const expectations = () => check(c.expect, st.calls);
  await settle(st, () => expectations().every((e) => e.ok));
  try { session.close(); } catch { /* ignore */ }
  const res = expectations();
  return {
    id: c.id, lang: c.lang, snr, pass: res.every((e) => e.ok), checks: res,
    act_ms: st.firstTool ? Math.round(st.firstTool - tEnd) : null, speak_ms: st.firstAudio ? Math.round(st.firstAudio - tEnd) : null,
    calls: st.calls.map((x) => `${x.name}(${JSON.stringify(x.args)})`), heard: st.userText.trim(), reply: st.agentText.trim(),
    tokens: st.tokens, usd: +st.usd.toFixed(5), errors: st.errors, self_corrections: st.guards,
  };
}

async function runFullJob(snr) {
  reset();
  const { session, st } = await openSession();
  const per = [];
  for (const text of FULL_JOB.turns) {
    let input = { text };
    if (MODE === 'audio') {
      const speech = await speak(text, 'Puck');
      if (!speech) return { skipped: 'tts_unavailable' };
      input = { audio: mixForMic(speech, snr) };
    }
    st.turnCompletes = 0;
    const tEnd = await sendUtterance(session, st, input);
    st.lastActivity = now();
    await settle(st, () => false, { cap: 25000, quiet: 4500 });
    per.push({ text, speak_ms: st.firstAudio ? Math.round(st.firstAudio - tEnd) : null });
  }
  try { session.close(); } catch { /* ignore */ }
  const names = new Set(st.calls.map((c) => c.name));
  const inv = load().invoices.at(-1);
  return {
    snr, completed: FULL_JOB.expect.filter((n) => names.has(n)).length, of: FULL_JOB.expect.length, missing: FULL_JOB.expect.filter((n) => !names.has(n)),
    invoice_total: inv?.total ?? null, tool_calls: st.calls.length, turns: per, tokens: st.tokens, usd: +st.usd.toFixed(5), errors: st.errors,
    cost_split: Object.fromEntries(Object.entries(st.mod).map(([k, v]) => {
      const [side, m] = k === 'thoughts' ? ['out', 'TEXT'] : k.split('_');
      return [k, { tokens: v, usd: +((v * (p[side][m] ?? p[side].TEXT)) / 1e6).toFixed(5) }];
    })),
  };
}

// ---------------- main ----------------
const cases = CASES.filter((c) => !ONLY || ONLY.includes(c.id));
const p = pricing();
console.log(`\nMechMitra eval · model ${MODEL} · mode ${MODE}${MODE === 'audio' ? ` · SNR ${SNRS.join(', ')} dB` : ''} · ${cases.length} cases\n`);
const saved = FROM ? JSON.parse(fs.readFileSync(FROM, 'utf8')) : null;
const results = saved?.results || [], full = saved?.full || [];
for (const snr of saved ? [] : SNRS) {
  if (!NO_CASES) for (const c of cases) {
    process.stdout.write(`  ${String(snr).padEnd(5)} ${c.id.padEnd(16)} `);
    let r;
    try { r = await runCase(c, snr); } catch (e) { r = { id: c.id, lang: c.lang, snr, pass: false, error: e.message, checks: [] }; }
    results.push(r);
    console.log(r.skipped ? `skipped (${r.skipped})` : `${r.pass ? 'PASS' : 'FAIL'}  act ${fmtS(r.act_ms)}  speak ${fmtS(r.speak_ms)}  ${r.pass ? '' : (r.calls || []).join(' ').slice(0, 160) || r.error || r.errors?.join(' ')}`);
  }
  if (FULL) {
    process.stdout.write(`  ${String(snr).padEnd(5)} full-job         `);
    const f = await runFullJob(snr).catch((e) => ({ snr, error: e.message }));
    full.push(f);
    console.log(f.skipped ? 'skipped' : `${f.completed}/${f.of} steps · ${f.tool_calls} actions · ₹${(f.usd * p.usdInr).toFixed(2)} · ${f.tokens} tokens ${f.missing?.length ? '· missing ' + f.missing.join(',') : ''}`);
  }
}

// ---------------- report ----------------
const ran = results.filter((r) => !r.skipped);
const groupBy = (k) => { const g = {}; for (const r of ran) (g[r[k]] ||= []).push(r); return g; };
const row = (name, rs) => {
  const pass = rs.filter((r) => r.pass).length;
  return `| ${name} | ${pass}/${rs.length} (${Math.round((100 * pass) / rs.length)}%) | ${fmtS(pctl(rs.map((r) => r.act_ms).filter((v) => v != null && v >= 0), 50))} | ${fmtS(pctl(rs.map((r) => r.speak_ms).filter((v) => v != null && v >= 0), 50))} | ${fmtS(pctl(rs.map((r) => r.speak_ms).filter((v) => v != null && v >= 0), 95))} | ₹${((rs.reduce((a, r) => a + (r.usd || 0), 0) / rs.length) * p.usdInr).toFixed(2)} |`;
};
const head = '| | Actions correct | End of speech → first action (p50) | → first audio (p50) | → first audio (p95) | AI cost / request |\n|---|---|---|---|---|---|';
let md = `# MechMitra evaluation

Model **${MODEL}** · input **${MODE === 'audio' ? 'spoken (Gemini TTS voices, streamed in real time)' : 'text'}** · ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · \`npm run eval${MODE === 'audio' ? ' -- --mode audio' : ''}\`

A request passes only if the agent called the right backend action with the right arguments (right vehicle, right part id, right amount, customer message in the customer's script, booking resolved to the right date and time). Cost is computed from Gemini \`usageMetadata\` at the prices in \`server/gemini-config.js\`. The claim guard is ${GUARD ? 'on' : 'off'} (as in the app: if the agent says an action is done but no tool did it, it is told to fix that). Latency counts only turns where the agent waited for the speaker to finish; a few times the VAD closed the turn at a pause right after the plate number and the agent acted before the sentence ended.
`;
if (ran.length) {
  if (MODE === 'audio') { md += `\n## By noise level (synthetic workshop noise: compressor rumble, 100 Hz hum, metal clanks)\n\n${head}\n`; for (const [k, rs] of Object.entries(groupBy('snr'))) md += row(k === 'clean' ? 'Clean speech' : `${k} dB SNR`, rs) + '\n'; }
  md += `\n## By language\n\n${head}\n`;
  for (const [k, rs] of Object.entries(groupBy('lang'))) md += row(k, rs) + '\n';
  md += row('**All**', ran) + '\n';
  const fails = ran.filter((r) => !r.pass);
  if (fails.length) {
    md += `\n## Misses\n\n| Case | SNR | Heard | Actions called |\n|---|---|---|---|\n`;
    for (const f of fails) md += `| ${f.id} | ${f.snr} | ${(f.heard || '').replace(/\|/g, '/').slice(0, 90) || '—'} | ${(f.calls || []).join('<br>').replace(/\|/g, '/').slice(0, 300) || f.error || '—'} |\n`;
  }
}
if (full.length) {
  md += `\n## One whole job as a conversation\n\n${FULL_JOB.turns.map((t, i) => `${i + 1}. "${t}"`).join('\n')}\n\n| SNR | Steps done | Backend actions | Tokens | AI cost for the job |\n|---|---|---|---|---|\n`;
  for (const f of full) md += f.skipped || f.error ? `| ${f.snr} | ${f.skipped || f.error} | | | |\n` : `| ${f.snr} | ${f.completed}/${f.of}${f.missing.length ? ` (missing ${f.missing.join(', ')})` : ''} | ${f.tool_calls} | ${f.tokens.toLocaleString('en-IN')} | ₹${(f.usd * p.usdInr).toFixed(2)} ($${f.usd.toFixed(4)}) |\n`;
}
const split = full.find((f) => f.cost_split)?.cost_split;
if (split) {
  md += '\nWhere the cost of one job goes:\n\n| Token type | Tokens | Cost |\n|---|---|---|\n';
  for (const [k, v] of Object.entries(split).sort((a, b) => b[1].usd - a[1].usd)) md += `| ${k.replace('in_', 'input ').replace('out_', 'output ').toLowerCase()} | ${v.tokens.toLocaleString('en-IN')} | ₹${(v.usd * p.usdInr).toFixed(2)} |\n`;
}
if (results.some((r) => r.skipped)) md += `\n${results.filter((r) => r.skipped).length} case(s) skipped because speech synthesis was unavailable (rate limit).\n`;

fs.mkdirSync(path.join(ROOT, 'eval', 'results'), { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '');
if (!saved) fs.writeFileSync(path.join(ROOT, 'eval', 'results', `${MODE}-${stamp}.json`), JSON.stringify({ model: MODEL, mode: MODE, results, full }, null, 2));
fs.writeFileSync(path.join(ROOT, 'eval', `REPORT-${MODE}.md`), md);
console.log('\n' + md);
fs.rmSync(process.env.MECHMITRA_DB, { force: true });
process.exit(0);
