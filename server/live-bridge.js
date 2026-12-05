// One LiveBridge per browser tab: browser <-> (this server) <-> Gemini Live API.
// The server holds the API key, executes tools against the garage backend and
// streams UI events (transcripts, tool calls, state, usage) back to the dashboard.
import { Modality, StartSensitivity, EndSensitivity, MediaResolution } from '@google/genai';
import { geminiSettings, makeClient, describe, explain, pricing, costOfUsage } from './gemini-config.js';
import { functionDeclarations, executeTool, customerReply } from './tools.js';
import { systemInstruction, LANG_NAMES, langLabel } from './prompt.js';
import { load, snapshot } from './store.js';
import { unbackedClaims, correctionEvent } from './claim-guard.js';

const CLAIM_GUARD = (process.env.CLAIM_GUARD ?? 'true') !== 'false';

const VOICE = process.env.GEMINI_VOICE || 'Kore';
const SIMULATE_APPROVAL = (process.env.SIMULATE_CUSTOMER_APPROVAL ?? 'true') === 'true';
const APPROVAL_DELAY_MS = Number(process.env.CUSTOMER_APPROVAL_DELAY_MS || 12000);
const isLang = (l) => l === 'auto' || !!LANG_NAMES[l];

/** Every live bridge, so backend events (customer approvals, payments) reach whoever is talking. */
export const activeBridges = new Set();
export function broadcastEvent(text) {
  for (const b of activeBridges) b.queueEvent(text);
  return activeBridges.size;
}

export class LiveBridge {
  /** @param onState called after any backend change, so the server can refresh every open screen */
  constructor(ws, lang = 'hi', { onState } = {}) {
    this.ws = ws;
    this.lang = isLang(lang) ? lang : 'hi';
    this.onState = onState || (() => this.send({ type: 'state', state: snapshot() }));
    this.session = null;
    this.closedByUs = false;
    this.resumeHandle = null;
    this.modelBusy = false;
    this.lastUserAudioAt = 0;
    this.pendingEvents = [];
    this.audioInBytes = 0;
    this.audioOutBytes = 0;
    this.videoFrames = 0;
    this.toolCalls = 0;
    this.turns = 0;
    this.tokens = { prompt: 0, response: 0, thoughts: 0, total: 0, byModality: {} };
    this.costUsd = 0;
    // What the agent said and which tools succeeded since the mechanic last spoke (for the claim guard).
    this.turn = { text: '', tools: new Set(), prevTools: new Set(), closed: false, checked: false };
    this.toolsInFlight = 0;
    this.guardCooldownUntil = 0;
    this.claimCorrections = 0;
    this.eventTimer = setInterval(() => this.flushEvents(), 400);
    activeBridges.add(this);
  }

  send(obj) {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  config() {
    const db = load();
    return {
      responseModalities: [Modality.AUDIO],
      systemInstruction: systemInstruction(db.garage, this.lang, db),
      tools: [{ functionDeclarations }],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } } },
      // Camera frames: medium resolution is enough to read a number plate or an odometer.
      mediaResolution: process.env.MEDIA_RESOLUTION === 'low' ? MediaResolution.MEDIA_RESOLUTION_LOW : MediaResolution.MEDIA_RESOLUTION_MEDIUM,
      // Garage floors are loud: make the VAD harder to trigger on clanks, quick to end a turn.
      realtimeInputConfig: {
        automaticActivityDetection: {
          startOfSpeechSensitivity: process.env.NOISY_FLOOR === 'false' ? StartSensitivity.START_SENSITIVITY_HIGH : StartSensitivity.START_SENSITIVITY_LOW,
          endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
          prefixPaddingMs: 120,
          silenceDurationMs: 450,
        },
      },
      // Live bills the whole context window on every turn. A garage leaves the app open all day, so cap it:
      // once the context passes CONTEXT_TRIGGER_TOKENS, older turns are dropped down to CONTEXT_TARGET_TOKENS.
      contextWindowCompression: {
        triggerTokens: String(process.env.CONTEXT_TRIGGER_TOKENS || 16000),
        slidingWindow: { targetTokens: String(process.env.CONTEXT_TARGET_TOKENS || 8000) },
      },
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

  /** One JPEG camera frame (base64). The browser sends ~1 frame per second while the camera is on. */
  video(b64) {
    if (!this.session || typeof b64 !== 'string' || b64.length > 2_000_000) return;
    this.videoFrames += 1;
    this.session.sendRealtimeInput({ video: { data: b64, mimeType: 'image/jpeg' } });
  }

  text(t) {
    this.newUserTurn();
    this.session?.sendRealtimeInput({ text: t });
  }

  /** The mechanic said something new: start a fresh claim-guard window (keep the last turn's tools for recaps). */
  newUserTurn() {
    if (!this.turn.closed) return;
    this.turn = { text: '', tools: new Set(), prevTools: this.turn.tools, closed: false, checked: false };
  }

  /** After the agent finishes a reply: did it claim an action no tool performed? Then make it fix that. */
  checkClaims(turn = this.turn) {
    if (!CLAIM_GUARD || turn !== this.turn || turn.checked || this.toolsInFlight || Date.now() < this.guardCooldownUntil) return null;
    turn.checked = true;
    const kinds = unbackedClaims(turn.text, [...turn.tools, ...turn.prevTools]);
    if (!kinds.length) return null;
    this.claimCorrections += 1;
    this.guardCooldownUntil = Date.now() + 8000; // never loop on the correction itself
    this.send({ type: 'claim_guard', kinds, said: turn.text.trim().slice(-200) });
    this.pendingEvents.unshift(correctionEvent(kinds));
    this.flushEvents();
    return kinds;
  }

  maybeGreet() {
    if (this.greeted || !this.setupDone || !this.session) return;
    this.greeted = true;
    this.greet();
  }

  // Called when the mechanic changes the reply language during a live session.
  setLang(lang) {
    if (!isLang(lang) || lang === this.lang) return;
    this.lang = lang;
    const ev = lang === 'auto'
      ? "[EVENT] The mechanic set the app to 'match my language'. From now on reply in the same language mix they speak. Confirm in one short sentence in that language."
      : `[EVENT] The mechanic changed the app language to ${LANG_NAMES[lang]}. From now on speak ONLY in ${LANG_NAMES[lang]}. Confirm in one short sentence in ${LANG_NAMES[lang]}.`;
    // Jump the queue: this should take effect on the very next reply.
    this.pendingEvents.unshift(ev);
    this.flushEvents();
  }

  greet() {
    this.session?.sendClientContent({ turns: [{ role: 'user', parts: [{ text: `[EVENT] Mechanic just switched on MechMitra. Greet them in one short line in ${langLabel(this.lang)}.` }] }], turnComplete: true });
  }

  // Backend events are injected only when nobody is talking, so the agent never talks over the mechanic.
  queueEvent(text) { this.pendingEvents.push(text); }
  flushEvents() {
    if (!this.session || !this.pendingEvents.length || this.modelBusy) return;
    if (Date.now() - this.lastUserAudioAt < 1500) return;
    const text = this.pendingEvents.shift();
    this.newUserTurn();
    this.session.sendClientContent({ turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true });
    this.send({ type: 'backend_event', text });
  }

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
    if (m.usageMetadata) this.addUsage(m.usageMetadata);

    const sc = m.serverContent;
    if (sc) {
      if (sc.interrupted) {
        this.modelBusy = false;
        this.send({ type: 'interrupted' });
      }
      if (sc.inputTranscription?.text) {
        this.lastUserAudioAt = Date.now();
        this.newUserTurn();
        this.send({ type: 'transcript', role: 'user', text: sc.inputTranscription.text });
      }
      if (sc.outputTranscription?.text) {
        this.turn.text += sc.outputTranscription.text;
        this.send({ type: 'transcript', role: 'agent', text: sc.outputTranscription.text });
      }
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
        this.turn.closed = true;
        // Wait a moment: a tool call for this turn may still be on its way.
        const turn = this.turn;
        setTimeout(() => this.checkClaims(turn), 1200);
      }
    }

    if (m.toolCall?.functionCalls?.length) {
      const responses = [];
      for (const fc of m.toolCall.functionCalls) {
        this.send({ type: 'tool_call', id: fc.id, name: fc.name, args: fc.args });
        this.toolsInFlight += 1;
        const { result, ms, summary } = await executeTool(fc.name, fc.args).finally(() => { this.toolsInFlight -= 1; });
        this.toolCalls += 1;
        if (result.ok !== false) this.turn.tools.add(fc.name);
        const { _share, _async, _summary, _units, ...forModel } = result;
        this.send({ type: 'tool_result', id: fc.id, name: fc.name, ok: result.ok !== false, ms, summary, result: forModel, share: _share || null });
        responses.push({ id: fc.id, name: fc.name, response: { output: forModel } });
        if (_async === 'customer_approval' && SIMULATE_APPROVAL) this.simulateApproval(fc.args.job_id);
      }
      this.session?.sendToolResponse({ functionResponses: responses });
      this.onState();
    }
    if (m.toolCallCancellation?.ids?.length) this.send({ type: 'tool_cancelled', ids: m.toolCallCancellation.ids });
  }

  addUsage(u) {
    this.costUsd += costOfUsage(u);
    this.tokens.prompt += u.promptTokenCount || 0;
    this.tokens.response += u.responseTokenCount || 0;
    this.tokens.thoughts += u.thoughtsTokenCount || 0;
    this.tokens.total += u.totalTokenCount || 0;
    for (const d of [...(u.promptTokensDetails || []), ...(u.responseTokensDetails || [])]) {
      this.tokens.byModality[d.modality] = (this.tokens.byModality[d.modality] || 0) + (d.tokenCount || 0);
    }
    this.send({ type: 'usage', usage: this.usage() });
  }

  // Mock WhatsApp webhook: if nobody taps Approve/Reject on the customer's phone in the UI, the customer approves.
  simulateApproval(jobId) {
    setTimeout(() => {
      const ev = customerReply(String(jobId).toUpperCase(), true);
      if (!ev) return; // already answered from the customer-phone buttons
      this.onState();
      broadcastEvent(ev);
    }, APPROVAL_DELAY_MS);
  }

  usage() {
    const inMin = this.audioInBytes / 32000 / 60;   // 16 kHz * 2 bytes
    const outMin = this.audioOutBytes / 48000 / 60; // 24 kHz * 2 bytes
    const p = pricing();
    // Before the first usageMetadata arrives, fall back to an audio-minutes estimate (25 tokens/s).
    const usd = this.tokens.total ? this.costUsd : (inMin * 60 * 25 * p.in.AUDIO + outMin * 60 * 25 * p.out.AUDIO) / 1e6;
    return {
      audio_in_min: +inMin.toFixed(2), audio_out_min: +outMin.toFixed(2), video_frames: this.videoFrames,
      tokens: this.tokens, measured: this.tokens.total > 0,
      cost_usd: +usd.toFixed(4), cost_inr: +(usd * p.usdInr).toFixed(2),
      tool_calls: this.toolCalls, turns: this.turns, model: this.model, claim_corrections: this.claimCorrections,
    };
  }

  stop() {
    this.closedByUs = true;
    clearInterval(this.eventTimer);
    activeBridges.delete(this);
    try { this.session?.close(); } catch { /* ignore */ }
    this.session = null;
  }
}
