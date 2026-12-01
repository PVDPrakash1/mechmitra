// One LiveBridge per browser tab: browser <-> (this server) <-> Gemini Live API.
// The server holds the API key, executes tools against the garage backend and
// streams UI events (transcripts, tool calls, state) back to the dashboard.
import { Modality, StartSensitivity, EndSensitivity } from '@google/genai';
import { geminiSettings, makeClient, describe, explain } from './gemini-config.js';
import { functionDeclarations, executeTool, approveEstimate } from './tools.js';
import { systemInstruction, LANG_NAMES } from './prompt.js';
import { load, snapshot } from './store.js';

const VOICE = process.env.GEMINI_VOICE || 'Kore';
const PRICE_IN = Number(process.env.PRICE_AUDIO_IN_PER_MIN_USD || 0.005);
const PRICE_OUT = Number(process.env.PRICE_AUDIO_OUT_PER_MIN_USD || 0.018);
const USD_INR = Number(process.env.USD_INR || 88);
const SIMULATE_APPROVAL = (process.env.SIMULATE_CUSTOMER_APPROVAL ?? 'true') === 'true';

export class LiveBridge {
  constructor(ws, lang = 'hi') {
    this.ws = ws;
    this.lang = LANG_NAMES[lang] ? lang : 'hi';
    this.session = null;
    this.closedByUs = false;
    this.resumeHandle = null;
    this.modelBusy = false;
    this.lastUserAudioAt = 0;
    this.pendingEvents = [];
    this.audioInBytes = 0;
    this.audioOutBytes = 0;
    this.toolCalls = 0;
    this.turns = 0;
    this.eventTimer = setInterval(() => this.flushEvents(), 400);
  }

  send(obj) {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  config() {
    const garage = load().garage;
    return {
      responseModalities: [Modality.AUDIO],
      systemInstruction: systemInstruction(garage, this.lang),
      tools: [{ functionDeclarations }],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } } },
      // Garage floors are loud: make the VAD harder to trigger on clanks, quick to end a turn.
      realtimeInputConfig: {
        automaticActivityDetection: {
          startOfSpeechSensitivity: process.env.NOISY_FLOOR === 'false' ? StartSensitivity.START_SENSITIVITY_HIGH : StartSensitivity.START_SENSITIVITY_LOW,
          endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
          prefixPaddingMs: 120,
          silenceDurationMs: 450,
        },
      },
      contextWindowCompression: { slidingWindow: {} },
      sessionResumption: this.resumeHandle ? { handle: this.resumeHandle } : {},
    };
  }

  async start() {
    const settings = geminiSettings();
    for (const w of settings.warnings) this.send({ type: 'status', state: 'warning', message: w });
    const ai = makeClient(settings);
    // Once a model worked, stick to it (also used for session resumption).
    const candidates = this.model ? [this.model] : settings.models;
    this.setupDone = false;
    let lastErr = null;
    for (const model of candidates) {
      this.send({ type: 'status', state: 'connecting', model });
      this.model = model;
      try {
        this.session = await ai.live.connect({
          model,
          config: this.config(),
          callbacks: {
            onopen: () => this.send({ type: 'status', state: 'open', model }),
            onmessage: (m) => this.onMessage(m).catch((e) => this.send({ type: 'error', message: e.message })),
            onerror: (e) => this.send({ type: 'error', message: explain(e, settings) }),
            onclose: (e) => this.onClose(e),
          },
        });
        this.model = model;
        this.maybeGreet(); // setupComplete may have arrived before connect() resolved
        console.log(`[live] connected: ${model} via ${describe(settings)}`);
        return;
      } catch (err) {
        lastErr = err; this.model = null; this.setupDone = false;
        console.warn(`[live] ${model} failed via ${describe(settings)}: ${err.message}`);
        // Only a "not found / not available" error is worth trying the next model for.
        if (!/404|not found|not supported|1008/i.test(err.message)) break;
      }
    }
    throw new Error(`${explain(lastErr, settings)} (tried: ${candidates.join(', ')}; ${describe(settings)})`);
  }

  onClose(e) {
    this.session = null;
    if (!this.closedByUs && this.resumeHandle && this.ws.readyState === 1) {
      // Server-side session rotation (GoAway / connection limit): resume transparently.
      this.send({ type: 'status', state: 'resuming' });
      this.start().catch((err) => this.send({ type: 'error', message: err.message }));
      return;
    }
    this.send({ type: 'status', state: 'closed', reason: e?.reason || '' });
  }

  // ---- browser -> Gemini ----
  audio(buf) {
    if (!this.session) return;
    this.audioInBytes += buf.length;
    this.session.sendRealtimeInput({ audio: { data: buf.toString('base64'), mimeType: 'audio/pcm;rate=16000' } });
  }

  audioEnd() {
    this.session?.sendRealtimeInput({ audioStreamEnd: true });
  }

  text(t) {
    this.session?.sendRealtimeInput({ text: t });
  }

  maybeGreet() {
    if (this.greeted || !this.setupDone || !this.session) return;
    this.greeted = true;
    this.greet();
  }

  // Called when the mechanic changes the language switch during a live session.
  setLang(lang) {
    if (!LANG_NAMES[lang] || lang === this.lang) return;
    this.lang = lang;
    const name = LANG_NAMES[lang];
    // Jump the queue: this should take effect on the very next reply.
    this.pendingEvents.unshift(`[EVENT] The mechanic changed the app language to ${name}. From now on speak ONLY in ${name}. Confirm in one short sentence in ${name}.`);
    this.flushEvents();
  }

  greet() {
    this.session?.sendClientContent({ turns: [{ role: 'user', parts: [{ text: `[EVENT] Mechanic just switched on MechMitra. Greet them in one short line in ${LANG_NAMES[this.lang]}.` }] }], turnComplete: true });
  }

  // Backend events are injected only when nobody is talking, so the agent never talks over the mechanic.
  queueEvent(text) { this.pendingEvents.push(text); }
  flushEvents() {
    if (!this.session || !this.pendingEvents.length || this.modelBusy) return;
    if (Date.now() - this.lastUserSpeechAt() < 1500) return;
    const text = this.pendingEvents.shift();
    this.session.sendClientContent({ turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true });
    this.send({ type: 'backend_event', text });
  }
  lastUserSpeechAt() { return this.lastUserAudioAt; }

  // ---- Gemini -> browser ----
  async onMessage(m) {
    if (m.setupComplete) {
      this.setupDone = true;
      this.send({ type: 'status', state: 'ready', model: this.model });
      this.maybeGreet();
    }
    if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) {
      this.resumeHandle = m.sessionResumptionUpdate.newHandle;
    }
    if (m.goAway) this.send({ type: 'status', state: 'rotating', timeLeft: m.goAway.timeLeft });

    const sc = m.serverContent;
    if (sc) {
      if (sc.interrupted) {
        this.modelBusy = false;
        this.send({ type: 'interrupted' });
      }
      if (sc.inputTranscription?.text) {
        this.lastUserAudioAt = Date.now();
        this.send({ type: 'transcript', role: 'user', text: sc.inputTranscription.text });
      }
      if (sc.outputTranscription?.text) this.send({ type: 'transcript', role: 'agent', text: sc.outputTranscription.text });
      for (const part of sc.modelTurn?.parts || []) {
        if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio')) {
          if (!this.modelBusy) { this.modelBusy = true; this.turns += 1; this.send({ type: 'agent_audio_start' }); }
          const buf = Buffer.from(part.inlineData.data, 'base64');
          this.audioOutBytes += buf.length;
          if (this.ws.readyState === 1) this.ws.send(buf, { binary: true });
        }
      }
      if (sc.turnComplete) {
        this.modelBusy = false;
        this.send({ type: 'turn_complete', usage: this.usage() });
      }
    }

    if (m.toolCall?.functionCalls?.length) {
      const responses = [];
      for (const fc of m.toolCall.functionCalls) {
        this.send({ type: 'tool_call', id: fc.id, name: fc.name, args: fc.args });
        const { result, ms, summary } = await executeTool(fc.name, fc.args);
        this.toolCalls += 1;
        const { _share, _async, _summary, ...forModel } = result;
        this.send({ type: 'tool_result', id: fc.id, name: fc.name, ok: result.ok !== false, ms, summary, result: forModel, share: _share || null });
        responses.push({ id: fc.id, name: fc.name, response: { output: forModel } });
        if (_async === 'customer_approval' && SIMULATE_APPROVAL) this.simulateApproval(fc.args.job_id);
      }
      this.session?.sendToolResponse({ functionResponses: responses });
      this.send({ type: 'state', state: snapshot() });
    }
    if (m.toolCallCancellation?.ids?.length) this.send({ type: 'tool_cancelled', ids: m.toolCallCancellation.ids });
  }

  // Mock WhatsApp webhook: the customer taps "Approve" a few seconds after receiving the estimate.
  simulateApproval(jobId) {
    setTimeout(() => {
      const job = approveEstimate(String(jobId).toUpperCase());
      if (!job) return;
      this.send({ type: 'state', state: snapshot() });
      this.queueEvent(`[EVENT] WhatsApp: ${job.customer_name} replied "OK, go ahead" and APPROVED the estimate for job ${job.id} (${job.reg}).`);
    }, 9000);
  }

  usage() {
    const inMin = this.audioInBytes / 32000 / 60;   // 16 kHz * 2 bytes
    const outMin = this.audioOutBytes / 48000 / 60; // 24 kHz * 2 bytes
    const usd = inMin * PRICE_IN + outMin * PRICE_OUT;
    return {
      audio_in_min: +inMin.toFixed(2), audio_out_min: +outMin.toFixed(2),
      cost_usd: +usd.toFixed(4), cost_inr: +(usd * USD_INR).toFixed(2),
      tool_calls: this.toolCalls, turns: this.turns,
    };
  }

  stop() {
    this.closedByUs = true;
    clearInterval(this.eventTimer);
    try { this.session?.close(); } catch { /* ignore */ }
    this.session = null;
  }
}
