// MechMitra dashboard: mic streaming, gapless playback with barge-in, live captions,
// voice→voice latency meter, and a live view of every backend action Gemini takes.
const $ = (id) => document.getElementById(id);
const inr = (n, d = 0) => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const VOICE_RMS = 0.025;          // clean-mic RMS treated as "user is speaking"
let ws = null;
let live = false;
let micCtx, micNode, micStream, playCtx, playNode;
let lastVoiceAt = 0;
let awaitingLatency = false;
let agentAudioActive = false;
let latencies = [];
let interruptions = 0;
let toolCount = 0;
let currentJobId = null;
let prevLineKeys = new Set();
let cur = { role: null, el: null };
let lastMetrics = {};

// ---------------- WebSocket ----------------
function connect() {
  ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/live');
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => setConn('idle', 'Connected');
  ws.onclose = () => { setConn('off', 'Offline – retrying'); if (live) stopSession(true); setTimeout(connect, 1500); };
  ws.onmessage = (ev) => {
    if (ev.data instanceof ArrayBuffer) return onAgentAudio(ev.data);
    const m = JSON.parse(ev.data);
    handlers[m.type]?.(m);
  };
}

const handlers = {
  status(m) {
    if (m.state === 'warning') return toast(m.message);
    if (m.model) $('modelChip').textContent = m.model;
    const map = { connecting: ['busy', 'Connecting to Gemini…'], open: ['busy', 'Handshaking…'], ready: ['on', 'Live'], resuming: ['busy', 'Resuming session…'], rotating: ['busy', 'Rotating session…'], closed: ['idle', 'Connected'] };
    const [cls, text] = map[m.state] || ['idle', m.state];
    setConn(cls, text);
    if (m.state === 'ready') setState('listening', 'Listening…');
    if (m.state === 'closed' && live) stopSession(true);
  },
  transcript(m) { addText(m.role, m.text); },
  interrupted() {
    playNode?.port.postMessage('clear');
    agentAudioActive = false;
    interruptions += 1;
    $('intCount').textContent = interruptions;
    if (cur.role === 'agent' && cur.el) cur.el.classList.add('cut');
    cur = { role: null, el: null };
    setState('interrupted', 'Interrupted — listening');
  },
  agent_audio_start() {},
  turn_complete(m) {
    agentAudioActive = false;
    if (cur.role === 'agent') cur = { role: null, el: null };
    if (m.usage) setMetric('mCost', inr(m.usage.cost_inr, 2), `${m.usage.audio_in_min} min in / ${m.usage.audio_out_min} min out · ${m.usage.tool_calls} actions`);
  },
  tool_call(m) {
    toolCount += 1;
    $('toolCount').textContent = toolCount;
    const li = document.createElement('li');
    li.id = 'tc-' + m.id;
    li.innerHTML = `<span class="fn">${esc(m.name)}</span><span class="ms">…</span><div class="args">${esc(JSON.stringify(m.args))}</div>`;
    $('actions').prepend(li);
    const j = m.args?.job_id; if (j) currentJobId = String(j).toUpperCase();
  },
  tool_result(m) {
    const li = $('tc-' + m.id);
    if (li) {
      li.classList.add(m.ok ? 'ok' : 'fail');
      li.querySelector('.ms').textContent = m.ms + ' ms';
      const s = document.createElement('div');
      s.textContent = (m.ok ? '✓ ' : '✗ ') + m.summary;
      li.appendChild(s);
    }
    if (m.result?.job_id) currentJobId = m.result.job_id;
    if (m.share) renderShare(m.share);
  },
  tool_cancelled(m) { for (const id of m.ids) $('tc-' + id)?.classList.add('fail'); },
  state(m) { render(m.state); },
  backend_event(m) { addBubble('event', m.text.replace('[EVENT] ', '⚡ ')); cur = { role: null, el: null }; },
  error(m) { toast(m.message); },
};

// ---------------- Audio ----------------
async function startSession() {
  try {
    playCtx = new AudioContext({ sampleRate: 24000 });
    await playCtx.audioWorklet.addModule('worklets/playback.js');
    playNode = new AudioWorkletNode(playCtx, 'playback-processor');
    playNode.connect(playCtx.destination);
    playNode.port.onmessage = (e) => {
      if ('playing' in e.data) {
        if (e.data.playing) setState('speaking', 'MechMitra speaking — interrupt any time');
        else if (live) setState('listening', 'Listening…');
      }
      if (e.data.level) pulse(e.data.level * 6);
    };

    micStream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    micCtx = new AudioContext();
    await micCtx.audioWorklet.addModule('worklets/capture.js');
    const src = micCtx.createMediaStreamSource(micStream);
    micNode = new AudioWorkletNode(micCtx, 'capture-processor');
    const sink = micCtx.createGain(); sink.gain.value = 0;
    src.connect(micNode).connect(sink).connect(micCtx.destination);
    micNode.port.postMessage({ noiseGain: noiseGain() });
    micNode.port.onmessage = (e) => {
      const { pcm, rms } = e.data;
      streamGated(pcm, rms);
      $('micLevel').style.width = Math.min(100, rms * 600) + '%';
      if (rms > VOICE_RMS) { lastVoiceAt = performance.now(); awaitingLatency = true; }
      if (!agentAudioActive) pulse(rms * 8);
    };

    live = true;
    $('micBtn').classList.add('live');
    $('transcript').querySelector('.empty')?.remove();
    ws.send(JSON.stringify({ type: 'start' }));
    setState('listening', 'Connecting…');
  } catch (err) {
    toast('Microphone/audio error: ' + err.message);
    stopSession(true);
  }
}

function stopSession(silent) {
  live = false;
  if (!silent && ws?.readyState === 1) ws.send(JSON.stringify({ type: 'stop' }));
  micStream?.getTracks().forEach((t) => t.stop());
  micCtx?.close().catch(() => {}); playCtx?.close().catch(() => {});
  micCtx = playCtx = micNode = playNode = micStream = null;
  $('micBtn').classList.remove('live', 'speaking');
  setState('', 'Tap to start');
  $('micLevel').style.width = '0';
}

// Cost gate: a garage keeps the app open all day, but Live API input is billed per streamed
// minute. Stream only while someone is speaking (+320 ms pre-roll, +1.2 s hangover so
// Gemini's own VAD still sees the end of the turn). Cuts billed input minutes ~80-90%.
const PREROLL = 8, HANGOVER_MS = 1200;
let preroll = [], gateOpenUntil = 0, gateOpen = false;
function streamGated(pcm, rms) {
  if (!live || ws?.readyState !== 1) return;
  const now = performance.now();
  // With noise injection on, behave like a loud floor that keeps the gate open, so Gemini's
  // VAD has to cope with continuous clatter (the honest robustness test).
  if (rms > VOICE_RMS * 0.8 || noiseGain() > 0) gateOpenUntil = now + HANGOVER_MS;
  if (now < gateOpenUntil) {
    if (!gateOpen) { gateOpen = true; preroll.forEach((p) => ws.send(p)); preroll = []; }
    ws.send(pcm);
  } else {
    if (gateOpen) { gateOpen = false; ws.send(JSON.stringify({ type: 'audio_end' })); }
    preroll.push(pcm); if (preroll.length > PREROLL) preroll.shift();
  }
}

function onAgentAudio(buf) {
  if (!playNode) return;
  if (!agentAudioActive) {
    agentAudioActive = true;
    // End of the user's speech → first byte of the agent's voice (includes VAD end-of-turn wait).
    if (awaitingLatency && lastVoiceAt) {
      const ms = Math.round(performance.now() - lastVoiceAt);
      if (ms > 0 && ms < 15000) recordLatency(ms);
      awaitingLatency = false;
    }
  }
  const i16 = new Int16Array(buf);
  const f32 = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
  playNode.port.postMessage(f32.buffer, [f32.buffer]);
}

function noiseGain() { return (Number($('noise').value) / 100) * 0.22; }

// ---------------- UI helpers ----------------
function setConn(cls, text) { $('connDot').className = 'dot ' + (cls === 'on' ? 'on' : cls === 'busy' ? 'busy' : ''); $('connText').textContent = text; }
function setState(cls, text) {
  const el = $('stateLabel'); el.className = 'state ' + cls; el.textContent = text;
  $('micBtn').classList.toggle('speaking', cls === 'speaking');
}
function pulse(v) { $('ring').style.transform = `scale(${1 + Math.min(0.35, v)})`; }
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 6000); }

function addBubble(role, text) {
  const el = document.createElement('div');
  el.className = 'bubble ' + role;
  el.textContent = text;
  $('transcript').appendChild(el);
  $('transcript').scrollTop = 1e9;
  return el;
}
function addText(role, text) {
  if (cur.role !== role || !cur.el) cur = { role, el: addBubble(role, text.trimStart()) };
  else { cur.el.textContent += text; $('transcript').scrollTop = 1e9; }
}

function recordLatency(ms) {
  latencies.push(ms); if (latencies.length > 20) latencies.shift();
  $('latNow').textContent = ms;
  $('latAvg').textContent = Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length);
  const max = Math.max(1500, ...latencies);
  const pts = latencies.map((v, i) => `${(i / Math.max(1, latencies.length - 1)) * 120},${40 - (v / max) * 36}`).join(' ');
  $('spark').innerHTML = `<line x1="0" x2="120" y1="${40 - (1000 / max) * 36}" y2="${40 - (1000 / max) * 36}" stroke="#3a3f45" stroke-dasharray="3 3"/><polyline points="${pts}" fill="none" stroke="#ffb020" stroke-width="2"/>`;
}

function setMetric(id, text, title) {
  const el = $(id);
  if (el.textContent !== text) { el.textContent = text; el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 600); }
  if (title) el.title = title;
}

function render(s) {
  if (!s) return;
  $('garageName').textContent = `${s.garage.name} · ${s.garage.city}`;
  setMetric('mActions', String(s.metrics.voice_actions_today));
  setMetric('mSaved', String(s.metrics.minutes_saved_today));
  setMetric('mRevenue', inr(s.metrics.revenue_today));
  setMetric('mUdhaar', inr(s.metrics.udhaar_outstanding));
  lastMetrics = s.metrics;
  renderJob(s.jobs.find((j) => j.id === currentJobId) || s.jobs.find((j) => j.status !== 'closed'));
  renderOutbox(s.outbox);
  $('stock').innerHTML = s.low_stock.length
    ? s.low_stock.map((p) => `<li><span>${esc(p.name)}</span><b>${p.stock} left</b></li>`).join('') + s.purchase_orders.map((po) => `<li><span>📦 ${esc(po.id)} · ${po.qty}× ${esc(po.part)}</span><span>${esc(po.supplier)}</span></li>`).join('')
    : '<li><span>All parts above reorder level</span></li>';
}

function renderJob(j) {
  if (!j) return;
  const st = $('jobStatus'); st.textContent = j.status.toUpperCase(); st.className = 'tag ' + j.status;
  const parts_total = j.parts.reduce((s, p) => s + p.price * p.qty, 0);
  const labour_total = j.labour.reduce((s, l) => s + l.amount, 0);
  const gst = Math.round((parts_total + labour_total) * 18) / 100;
  const total = parts_total + labour_total + gst;
  const keys = new Set();
  const row = (key, cells) => { keys.add(key); return `<tr class="${prevLineKeys.has(key) ? '' : 'new'}">${cells}</tr>`; };
  const lines = [
    ...j.parts.map((p) => row('p' + p.part_id + p.qty, `<td>${esc(p.name)}</td><td class="n">${p.qty}</td><td class="n">${inr(p.price * p.qty)}</td>`)),
    ...j.labour.map((l, i) => row('l' + i + l.description, `<td>🔧 ${esc(l.description)}</td><td class="n">—</td><td class="n">${inr(l.amount)}</td>`)),
  ].join('');
  prevLineKeys = keys;
  $('jobBody').className = '';
  $('jobBody').innerHTML = `
    <div class="jobhead">
      <div><span class="plate">${esc(j.reg)}</span></div>
      <div class="jobid">${esc(j.id)}${j.invoice_id ? `<br>${esc(j.invoice_id)}` : ''}</div>
      <div class="jobmeta">${esc(j.model)} · ${esc(j.customer_name)} · speaks <b>${esc(j.customer_language)}</b>${j.odometer_km ? ` · ${Number(j.odometer_km).toLocaleString('en-IN')} km` : ''}${j.promised_time ? ` · promised ${esc(j.promised_time)}` : ''}</div>
    </div>
    <div class="chips">${j.complaints.map((c) => `<span class="chip">${esc(c)}</span>`).join('')}</div>
    <table class="lines"><thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Amount</th></tr></thead>
      <tbody>${lines || '<tr><td colspan="3" class="empty">No parts or labour yet</td></tr>'}</tbody></table>
    <div class="totals">
      <span>Parts</span><span>${inr(parts_total)}</span>
      <span>Labour</span><span>${inr(labour_total)}</span>
      <span>GST 18%</span><span>${inr(gst, 2)}</span>
      <span>Total</span><span class="grand">${inr(total, 2)}</span>
      <span>Customer approval</span><span><span class="approval ${j.approval}">${j.approval.replace('_', ' ')}</span></span>
    </div>`;
}

function renderOutbox(msgs) {
  if (!msgs.length) return;
  $('outbox').innerHTML = msgs.map((m) => `
    <div class="wa">
      <div class="to">→ ${esc(m.to_name)} · ${esc(m.kind)} · ${esc(m.language)}</div>
      <div>${esc(m.text)}</div>
      ${m.attachment?.type === 'upi_link' ? `<span class="upi">₹ Pay via UPI · ${esc(m.job_id)}</span>` : ''}
      <div class="meta">${new Date(m.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} ✓✓</div>
    </div>`).join('');
}

function renderShare(fb) {
  $('shareCard').innerHTML = `
    <div class="panel-h"><h2>Shareable review (auto-curated)</h2></div>
    <div class="share">
      <div class="stars">${'★'.repeat(Math.round(fb.rating))}${'☆'.repeat(5 - Math.round(fb.rating))}</div>
      <p>${esc(fb.shareable_post)}</p>
      <div class="by">— ${esc(fb.customer)}, via voice · ${esc(fb.language || '')}</div>
    </div>`;
}

// ---------------- wiring ----------------
$('micBtn').addEventListener('click', () => (live ? stopSession(false) : startSession()));
$('noise').addEventListener('input', () => {
  const v = Number($('noise').value);
  $('noiseVal').textContent = v ? v + '%' : 'off';
  micNode?.port.postMessage({ noiseGain: noiseGain() });
});
$('typeForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = $('typeInput').value.trim();
  if (!t) return;
  if (!live) return toast('Start the voice session first (tap the mic).');
  cur = { role: null, el: null };
  addText('user', t);
  cur = { role: null, el: null };
  ws.send(JSON.stringify({ type: 'text', text: t }));
  $('typeInput').value = '';
});

connect();
