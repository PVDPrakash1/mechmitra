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
