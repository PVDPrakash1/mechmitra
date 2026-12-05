// Drives LiveBridge with synthetic Gemini Live server messages (no network) to verify
// audio forwarding, interruption relay, tool execution and tool responses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

process.env.MECHMITRA_DB = path.join(os.tmpdir(), `mechmitra-bridge-${process.pid}.json`);
process.env.SIMULATE_CUSTOMER_APPROVAL = 'false';
const { reset } = await import('../server/store.js');
const { LiveBridge } = await import('../server/live-bridge.js');

function fakeWs() {
  const sent = [];
  return { readyState: 1, sent, send: (d, o) => sent.push(o?.binary ? { binary: d } : JSON.parse(d)) };
}

test('bridge relays audio, interruptions and executes tool calls', async () => {
  reset();
  const ws = fakeWs();
  const b = new LiveBridge(ws);
  const toGemini = { audio: [], toolResponses: [] };
  b.session = {
    sendRealtimeInput: (p) => toGemini.audio.push(p),
    sendToolResponse: (p) => toGemini.toolResponses.push(p),
    sendClientContent: () => {},
    close: () => {},
  };

  b.audio(Buffer.alloc(1280));
  assert.equal(toGemini.audio[0].audio.mimeType, 'audio/pcm;rate=16000');

  await b.onMessage({ serverContent: { inputTranscription: { text: 'bhai TS 09 EK 4521 aayi hai' } } });
  await b.onMessage({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(4800).toString('base64') } }] } } });
  await b.onMessage({ serverContent: { interrupted: true } });

  await b.onMessage({ toolCall: { functionCalls: [
    { id: 'c1', name: 'lookup_vehicle', args: { reg_number: 'TS09EK4521' } },
    { id: 'c2', name: 'open_job_card', args: { reg_number: 'TS09EK4521', complaints: ['brake noise'] } },
  ] } });
  await b.onMessage({ serverContent: { turnComplete: true } });

  const types = ws.sent.map((m) => m.type || 'binary');
  assert.ok(types.includes('transcript'));
  assert.ok(types.includes('binary'));
  assert.ok(types.includes('interrupted'));
  assert.equal(ws.sent.filter((m) => m.type === 'tool_result' && m.ok).length, 2);
  assert.ok(types.includes('state'));

  const fr = toGemini.toolResponses[0].functionResponses;
  assert.equal(fr.length, 2);
  assert.equal(fr[1].response.output.job_id, 'J1041');
  assert.equal(fr[0].response.output._summary, undefined, 'internal fields stripped');

  const usage = ws.sent.find((m) => m.type === 'turn_complete').usage;
  assert.equal(usage.tool_calls, 2);
  assert.ok(usage.cost_inr >= 0);
  b.stop();
});

test('greets once even when setupComplete arrives before connect() resolves', async () => {
  const ws = fakeWs();
  const b = new LiveBridge(ws);
  const sent = [];
  await b.onMessage({ setupComplete: {} });          // session not assigned yet
  assert.equal(sent.length, 0);
  b.session = { sendClientContent: (p) => sent.push(p), close: () => {} };
  b.maybeGreet();                                     // what start() does after connect resolves
  b.maybeGreet();
  assert.equal(sent.length, 1);
  b.stop();
});

test('language switch: start language goes into the prompt, live switch tells the agent', async () => {
  const b = new LiveBridge(fakeWs(), 'te');
  assert.match(b.config().systemInstruction, /ALWAYS speak to them in Telugu/);
  const sent = [];
  b.session = { sendClientContent: (p) => sent.push(p.turns[0].parts[0].text), close: () => {} };
  b.setLang('en');
  assert.equal(sent.length, 1);
  assert.match(sent[0], /speak ONLY in English/);
  b.stop();
});

test('camera frames are forwarded as JPEG video, usageMetadata drives the cost meter', async () => {
  const ws = fakeWs();
  const b = new LiveBridge(ws, 'auto');
  assert.match(b.config().systemInstruction, /MIRROR the mechanic/);
  const sent = [];
  b.session = { sendRealtimeInput: (p) => sent.push(p), close: () => {} };
  b.video('AAAA');
  assert.deepEqual(sent[0], { video: { data: 'AAAA', mimeType: 'image/jpeg' } });
  await b.onMessage({ usageMetadata: { promptTokenCount: 1000, responseTokenCount: 100, totalTokenCount: 1100,
    promptTokensDetails: [{ modality: 'TEXT', tokenCount: 1000 }], responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 100 }] } });
  const u = ws.sent.find((m) => m.type === 'usage').usage;
  assert.equal(u.measured, true);
  assert.equal(u.video_frames, 1);
  assert.equal(u.cost_usd, 0.0017); // 1000*0.5 + 100*12 per 1M
  b.stop();
});

test('backend events reach every live bridge, but wait while the mechanic is talking', async () => {
  const { broadcastEvent } = await import('../server/live-bridge.js');
  const a = new LiveBridge(fakeWs());
  const sent = [];
  a.session = { sendClientContent: (p) => sent.push(p.turns[0].parts[0].text), close: () => {} };
  a.lastUserAudioAt = Date.now();
  assert.equal(broadcastEvent('[EVENT] test'), 1);
  a.flushEvents();
  assert.equal(sent.length, 0, 'held while user speaks');
  a.lastUserAudioAt = 0;
  a.flushEvents();
  assert.deepEqual(sent, ['[EVENT] test']);
  a.stop();
  assert.equal(broadcastEvent('[EVENT] nobody'), 0);
});

test('claim guard: the eval-observed false "added" claims are caught, promises and backed claims are not', async () => {
  const { unbackedClaims } = await import('../server/claim-guard.js');
  // Both misses seen in the spoken eval at 10 dB / 0 dB:
  assert.deepEqual(unbackedClaims('Engine Oil 10W30 1L stock mein 18 hai, daam 380 rupaye. J1041 mein daal diya.', ['search_parts']), ['add']);
  assert.deepEqual(unbackedClaims('Brake shoe stock mein hai, 260 rupaye. Job J1041 mein daal diya hai.', ['search_parts']), ['add']);
  assert.deepEqual(unbackedClaims('Suresh garu ki WhatsApp lo pampicha.', ['get_job_estimate']), ['send']);
  assert.deepEqual(unbackedClaims('சுரேஷ் அவர்களுக்கு அனுப்பிட்டேன்.', []), ['send']);
  assert.deepEqual(unbackedClaims('Brake shoe daal diya, 260 rupaye.', ['search_parts', 'add_part_to_job']), []);
  assert.deepEqual(unbackedClaims('Telugu lo WhatsApp pamputunnanu.', []), [], 'a promise is not a claim');
  assert.deepEqual(unbackedClaims('Stock mein 5 hai, daal doon?', ['search_parts']), [], 'a question is not a claim');
});

test('claim guard in the bridge: unbacked claim → correction event once, with cooldown', async () => {
  const ws = fakeWs();
  const b = new LiveBridge(ws);
  const sent = [];
  b.session = { sendClientContent: (p) => sent.push(p.turns[0].parts[0].text), sendToolResponse: () => {}, close: () => {} };
  await b.onMessage({ serverContent: { inputTranscription: { text: 'Splendor mein brake shoe daal do' } } });
  b.lastUserAudioAt = 0;
  await b.onMessage({ serverContent: { outputTranscription: { text: 'Job J1041 mein daal diya hai.' } } });
  await b.onMessage({ serverContent: { turnComplete: true } });
  assert.deepEqual(b.checkClaims(), ['add']);
  assert.match(sent[0], /SELF-CHECK/);
  assert.ok(ws.sent.some((m) => m.type === 'claim_guard'));
  assert.equal(b.checkClaims(), null, 'checked once per turn');
  b.stop();
});
