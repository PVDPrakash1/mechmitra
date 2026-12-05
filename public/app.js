// MechMitra dashboard, written for shop owners, not developers.
// Audio: mic → 16 kHz PCM (cost-gated) → server → Gemini Live; 24 kHz reply with instant barge-in flush.
// Camera: ~1 JPEG frame/s into the same Live session, so the agent can read plates, odometers and parts.
import { $, inr, esc, pct, secs } from './util.js';
import { I18N, ACTIONS, EXAMPLES, SCREEN_LANGS } from './i18n.js';

// ---------------- language ----------------
const store = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
let lang = store.get('mm-lang', 'en');
if (!I18N[lang]) lang = 'en';
let matchMe = store.get('mm-match', '0') === '1';
const replyLang = () => (matchMe ? 'auto' : lang);
const t = (k) => I18N[lang][k] ?? I18N.en[k];
const actionText = (name) => ACTIONS[name]?.[1][lang] || ACTIONS[name]?.[1].en || name;

function applyLang() {
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-t]').forEach((el) => { const v = t(el.dataset.t); if (typeof v === 'string') el.textContent = v; });
  document.querySelectorAll('[data-tp]').forEach((el) => { el.placeholder = t(el.dataset.tp); });
  document.querySelectorAll('#langs button').forEach((b) => b.classList.toggle('on', b.dataset.lang === lang));
  document.querySelectorAll('#actions li.item').forEach((li) => { li.querySelector('.ft b').textContent = actionText(li.dataset.name); });
  $('camLabel').textContent = t(camStream ? 'cameraOn' : 'camera');
  if (lastState) render(lastState);
  refreshStateLabel(); renderImpact();
}

// ---------------- state ----------------
const VOICE_RMS = 0.025;
let ws = null, live = false, accessCode = store.get('mm-code', '');
let micCtx, micNode, micStream, playCtx, playNode;
let camStream = null, camTimer = null;
let agentAudioActive = false;
let turnT0 = 0, awaiting = false, actMs = null;           // latency of the current turn
const lat = { spoke: [], acted: [] };
let interruptions = 0, usage = null, sessionStart = 0, claimsCaught = 0;
const scriptsHeard = new Set();
let currentJobId = null, prevLineKeys = new Set(), seenMsgs = null;
let cur = { role: null, el: null };
let lastState = null, uiState = 'idle';

// ---------------- server ----------------
async function api(path, body) {
  const r = await fetch(path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-access-code': accessCode }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) askCode();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

function connect() {
  const q = accessCode ? `?code=${encodeURIComponent(accessCode)}` : '';
  ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/live' + q);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => setConn('idle');
  ws.onclose = (e) => {
    setConn('off');
    if (live) stopSession(true);
    if (e.code === 4401) return askCode();
    setTimeout(connect, 1500);
  };
  ws.onmessage = (ev) => {
    if (ev.data instanceof ArrayBuffer) return onAgentAudio(ev.data);
    const m = JSON.parse(ev.data);
    handlers[m.type]?.(m);
  };
}
const wsSend = (obj) => { if (ws?.readyState === 1) ws.send(typeof obj === 'string' || obj instanceof ArrayBuffer ? obj : JSON.stringify(obj)); };

function askCode() {
  const dlg = $('accessDlg');
  if (dlg.open) return;
  dlg.showModal();
  $('accessForm').onsubmit = () => { accessCode = $('accessInput').value.trim(); store.set('mm-code', accessCode); setTimeout(connect, 50); };
}

const handlers = {
  status(m) {
    if (m.state === 'warning') return toast(m.message);
    if (m.model) $('modelChip').textContent = m.model;
    if (['connecting', 'open', 'resuming', 'rotating'].includes(m.state)) setConn('busy');
    if (m.state === 'ready') { setConn('on'); setState('listening'); }
    if (m.state === 'closed') { setConn('idle'); if (live) stopSession(true); }
  },
  transcript(m) {
    if (m.role === 'user') noteScript(m.text);
    addText(m.role, m.text);
  },
  interrupted() {
    playNode?.port.postMessage('clear');
    agentAudioActive = false;
    interruptions += 1; renderImpact();
    if (cur.role === 'agent' && cur.el) cur.el.closest('.msg').classList.add('cut');
    cur = { role: null, el: null };
    setState('interrupted');
  },
  agent_audio_start() {},
  usage(m) { usage = m.usage; showCost(); },
  turn_complete(m) {
    agentAudioActive = false;
    if (cur.role === 'agent') cur = { role: null, el: null };
    if (m.usage) { usage = m.usage; showCost(); }
  },
  tool_call(m) {
    if (awaiting && actMs == null) actMs = Math.round(performance.now() - turnT0);
    $('actions').querySelector('.empty')?.remove();
    const [icon] = ACTIONS[m.name] || ['⚙️'];
    const li = document.createElement('li');
    li.className = 'item wait'; li.id = 'tc-' + m.id; li.dataset.name = m.name;
    li.innerHTML = `<div class="fi">${icon}</div><div class="ft"><b>${esc(actionText(m.name))}</b><span class="res">…</span>
      <details><summary>${esc(t('details'))}</summary><code>${esc(m.name)}(${esc(JSON.stringify(m.args))})</code></details></div>`;
    $('actions').prepend(li);
    if (m.args?.job_id) currentJobId = String(m.args.job_id).toUpperCase();
    badge('did');
  },
  tool_result(m) {
    const li = $('tc-' + m.id);
    if (li) {
      li.classList.remove('wait'); if (!m.ok) li.classList.add('fail');
      li.querySelector('.res').textContent = m.summary;
      li.querySelector('code').textContent += `\n→ ${m.ms} ms`;
    }
    if (m.result?.job_id) currentJobId = m.result.job_id;
    if (m.share) renderShare(m.share);
  },
  tool_cancelled(m) { for (const id of m.ids) $('tc-' + id)?.classList.add('fail'); },
  state(m) { render(m.state); },
  backend_event(m) {
    if (m.text.includes('SELF-CHECK')) return; // shown as a 🛡️ line in the action list instead
    const d = document.createElement('div'); d.className = 'event';
    d.textContent = '🔔 ' + m.text.replace('[EVENT] ', '').replace(/ (Already recorded|Ask the mechanic|Tell the mechanic).*$/, '');
    $('transcript').appendChild(d); scrollChat(); cur = { role: null, el: null };
  },
  claim_guard(m) {
    claimsCaught += 1; renderImpact();
    $('actions').querySelector('.empty')?.remove();
    const li = document.createElement('li'); li.className = 'item guard';
    li.innerHTML = `<div class="fi">🛡️</div><div class="ft"><b>${esc(t('guard'))}</b><span class="res">“${esc(m.said.slice(-90))}”</span></div>`;
    $('actions').prepend(li); badge('did');
  },
  error(m) { toast(m.message); },
};

// ---------------- audio ----------------
async function startSession() {
  try {
    setState('starting');
    playCtx = new AudioContext({ sampleRate: 24000 });
    await playCtx.audioWorklet.addModule('worklets/playback.js');
    playNode = new AudioWorkletNode(playCtx, 'playback-processor');
    playNode.connect(playCtx.destination);
    playNode.port.onmessage = (e) => {
      if ('playing' in e.data) { if (e.data.playing) setState('speaking'); else if (live) setState('listening'); }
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
      if (rms > VOICE_RMS && !agentAudioActive) { turnT0 = performance.now(); awaiting = true; actMs = null; }
      if (!agentAudioActive) pulse(rms * 8);
    };
    live = true; sessionStart = Date.now();
    $('micBtn').classList.add('live');
    $('camBtn').disabled = false;
    $('transcript').querySelector('.empty')?.remove();
    wsSend({ type: 'start', lang: replyLang() });
  } catch (err) {
    toast('Microphone problem: ' + err.message);
    stopSession(true);
  }
}

function stopSession(silent) {
  live = false;
  if (!silent) wsSend({ type: 'stop' });
  stopCamera();
  micStream?.getTracks().forEach((tr) => tr.stop());
  micCtx?.close().catch(() => {}); playCtx?.close().catch(() => {});
  micCtx = playCtx = micNode = playNode = micStream = null;
  $('micBtn').classList.remove('live', 'speaking');
  $('camBtn').disabled = true;
  setState('idle');
  $('micLevel').style.width = '0';
}

// Stream only while someone speaks (+pre-roll/hangover): Live input is billed per streamed second.
const PREROLL = 8, HANGOVER_MS = 1200;
let preroll = [], gateOpenUntil = 0, gateOpen = false;
function streamGated(pcm, rms) {
  if (!live || ws?.readyState !== 1) return;
  const now = performance.now();
  if (rms > VOICE_RMS * 0.8 || noiseGain() > 0) gateOpenUntil = now + HANGOVER_MS;
  if (now < gateOpenUntil) {
    if (!gateOpen) { gateOpen = true; preroll.forEach((p) => ws.send(p)); preroll = []; }
    ws.send(pcm);
  } else {
    if (gateOpen) { gateOpen = false; wsSend({ type: 'audio_end' }); }
    preroll.push(pcm); if (preroll.length > PREROLL) preroll.shift();
  }
}

function onAgentAudio(buf) {
  if (!playNode) return;
  if (!agentAudioActive) {
    agentAudioActive = true;
    if (awaiting && turnT0) {
      const ms = Math.round(performance.now() - turnT0);
      if (ms > 0 && ms < 20000) recordLatency(ms, actMs);
      awaiting = false;
    }
  }
  const i16 = new Int16Array(buf);
  const f32 = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
  playNode.port.postMessage(f32.buffer, [f32.buffer]);
}
const noiseGain = () => (Number($('noise').value) / 100) * 0.22;

// ---------------- camera ----------------
async function startCamera() {
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
  } catch (err) { camStream = null; return toast('Camera problem: ' + err.message); }
  const v = $('camVideo'); v.srcObject = camStream; await v.play().catch(() => {});
  $('camView').hidden = false; $('camBtn').classList.add('on'); $('camLabel').textContent = t('cameraOn');
  const canvas = document.createElement('canvas');
  camTimer = setInterval(() => {
    if (!live || !v.videoWidth) return;
    const scale = Math.min(1, 768 / v.videoWidth);
    canvas.width = Math.round(v.videoWidth * scale); canvas.height = Math.round(v.videoHeight * scale);
    canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
    wsSend({ type: 'video', data: canvas.toDataURL('image/jpeg', 0.72).split(',')[1] });
  }, 1000);
}
function stopCamera() {
  clearInterval(camTimer); camTimer = null;
  camStream?.getTracks().forEach((tr) => tr.stop()); camStream = null;
  $('camView').hidden = true; $('camBtn').classList.remove('on'); $('camLabel').textContent = t('camera');
}

// ---------------- UI helpers ----------------
function setConn(kind) {
  const el = $('conn');
  el.className = 'conn ' + (kind === 'on' ? 'on' : kind === 'busy' ? 'busy' : '');
  const key = kind === 'on' ? 'live' : kind === 'busy' ? 'connecting' : kind === 'off' ? 'offline' : 'connected';
  $('connText').dataset.t = key; $('connText').textContent = t(key);
}
function setState(s) { uiState = s; refreshStateLabel(); }
function refreshStateLabel() {
  const map = { idle: ['', 'tapStart', 'tapHint'], starting: ['', 'startingUp', 'tapHint'], listening: ['listening', 'listening', 'listeningSub'],
    speaking: ['speaking', 'speaking', 'speakingSub'], interrupted: ['interrupted', 'interrupted', 'interruptedSub'] };
  const [cls, a, b] = map[uiState] || map.idle;
  $('stateLabel').className = 'state ' + cls; $('stateLabel').textContent = t(a); $('stateSub').textContent = t(b);
  $('micBtn').classList.toggle('speaking', uiState === 'speaking');
}
function pulse(v) { $('ring').style.transform = `scale(${1 + Math.min(0.35, v)})`; }
function toast(msg) { const el = $('toast'); el.textContent = msg; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 6000); }
const scrollChat = () => { $('transcript').querySelector('.empty')?.remove(); $('transcript').scrollTop = 1e9; };

function addBubble(role, text) {
  const row = document.createElement('div');
  row.className = 'msg ' + role;
  row.innerHTML = `<div class="av">${role === 'user' ? '🧑‍🔧' : '🤖'}</div><div class="bub"></div>`;
  row.querySelector('.bub').textContent = text;
  $('transcript').appendChild(row); scrollChat();
  return row.querySelector('.bub');
}
function addText(role, text) {
  if (cur.role !== role || !cur.el) cur = { role, el: addBubble(role, text.trimStart()) };
  else { cur.el.textContent += text; scrollChat(); }
}

// Which writing systems the mechanics' speech came back in: an honest, cheap proxy for language reach.
const SCRIPTS = [[/[ऀ-ॿ]/, 'Devanagari'], [/[ఀ-౿]/, 'Telugu'], [/[஀-௿]/, 'Tamil'], [/[ಀ-೿]/, 'Kannada'], [/[ঀ-৿]/, 'Bengali'], [/[a-zA-Z]{3,}/, 'Latin (English / Hinglish)']];
function noteScript(text) {
  for (const [re, name] of SCRIPTS) if (re.test(text) && !scriptsHeard.has(name)) { scriptsHeard.add(name); renderImpact(); }
}

function recordLatency(spokeMs, actedMs) {
  lat.spoke.push(spokeMs); if (actedMs != null) lat.acted.push(actedMs);
  $('speed').hidden = false;
  $('latNow').textContent = secs(spokeMs);
  $('latAct').textContent = actedMs != null ? secs(actedMs) : '—';
  $('latAct').parentElement.classList.toggle('noact', actedMs == null);
  renderImpact();
}
function setMetric(id, text) {
  const el = $(id);
  if (el.textContent !== text) { el.textContent = text; el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 700); }
}
function showCost() {
  if (!usage) return;
  setMetric('mCost', inr(usage.cost_inr, 2));
  renderImpact();
}

// ---------------- tabs ----------------
let activeTab = 'did';
function showTab(name) {
  activeTab = name;
  document.querySelectorAll('.tabs button').forEach((b) => { const on = b.dataset.tab === name; b.classList.toggle('on', on); if (on) { const i = b.querySelector('.badge-n'); if (i) { i.hidden = true; i.textContent = ''; } } });
  document.querySelectorAll('.pane').forEach((p) => { p.hidden = p.dataset.pane !== name; });
}
function badge(name, n = 1) {
  if (activeTab === name) return;
  const i = document.querySelector(`.tabs button[data-tab="${name}"] .badge-n`);
  if (!i) return;
  i.textContent = String((Number(i.textContent) || 0) + n); i.hidden = false;
}

// ---------------- rendering ----------------
function render(s) {
  if (!s) return;
  lastState = s;
  $('garageName').textContent = `${s.garage.name} · ${s.garage.city}`;
  setMetric('mActions', String(s.metrics.voice_actions_today));
  setMetric('mSaved', `${Math.round(s.metrics.minutes_saved_today)} min`);
  setMetric('mRevenue', inr(s.metrics.revenue_today));
  setMetric('mUdhaar', inr(s.metrics.udhaar_outstanding));
  const job = s.jobs.find((j) => j.id === currentJobId) || s.jobs.find((j) => j.status !== 'closed');
  renderJobTabs(s.jobs, job);
  renderJob(job);
  renderOutbox(s.outbox, s.jobs);
  renderShop(s);
  if (s.feedback?.[0] && !$('shareCard').innerHTML) renderShare(s.feedback[0]);
  renderImpact();
}

function renderJobTabs(jobs, current) {
  const shown = jobs.filter((j) => j.status !== 'closed' || j.id === current?.id);
  $('jobTabs').innerHTML = shown.length > 1 || (shown.length === 1 && jobs.length > 1)
    ? shown.map((j) => `<button data-job="${esc(j.id)}" class="${j.id === current?.id ? 'on' : ''} st-${esc(j.status)}"><b>${esc(j.reg)}</b><small>${esc(j.model.split(' ').slice(1).join(' ') || j.model)}</small></button>`).join('')
    : '';
}

function renderJob(j) {
  if (!j) return;
  const parts_total = j.parts.reduce((a, p) => a + p.price * p.qty, 0);
  const labour_total = j.labour.reduce((a, l) => a + l.amount, 0);
  const gst = Math.round((parts_total + labour_total) * 18) / 100;
  const total = parts_total + labour_total + gst;
  const done = [true, j.parts.length + j.labour.length > 0, j.approval !== 'not_requested', j.approval === 'approved', j.status === 'closed'];
  const nowIdx = done.indexOf(false);
  const steps = t('steps').map((name, i) => `<div class="p ${done[i] ? 'done' : ''} ${i === nowIdx ? 'now' : ''} ${i === 3 && j.approval === 'rejected' ? 'bad' : ''}"><div class="dotp">${done[i] ? '✓' : i === 3 && j.approval === 'rejected' ? '✗' : i + 1}</div>${esc(name)}</div>`).join('');
  const keys = new Set();
  const row = (key, icon, name, sub, amt) => { keys.add(key); return `<div class="bill-row ${prevLineKeys.has(key) ? '' : 'new'}"><div class="it"><i>${icon}</i><div>${esc(name)}${sub ? `<br><small>${esc(sub)}</small>` : ''}</div></div><b>${inr(amt)}</b></div>`; };
  const rows = [
    ...j.parts.map((p) => row(j.id + 'p' + p.part_id + p.qty, '🔩', p.name, `${t('qty')}: ${p.qty} × ${inr(p.price)}`, p.price * p.qty)),
    ...j.labour.map((l, i) => row(j.id + 'l' + i + l.description, '🔧', l.description, t('labour'), l.amount)),
  ].join('');
  prevLineKeys = keys;
  let note = '';
  if (j.status === 'closed') note = `<div class="note paid">🧾 ${esc(t('paid')(j.invoice_id || ''))}</div>`;
  else if (j.upi_paid) note = `<div class="note approved">💸 ${esc(t('upiPaid')(j.upi_paid))}</div>`;
  else if (j.approval === 'approved') note = `<div class="note approved">✅ ${esc(t('approved'))}</div>`;
  else if (j.approval === 'rejected') note = `<div class="note rejected">⚠️ ${esc(t('rejected'))}</div>`;
  else if (j.approval === 'pending') note = `<div class="note pending">⏳ ${esc(t('waitApproval'))}</div>`;
  $('jobBody').className = '';
  $('jobBody').innerHTML = `
    <div class="vehicle"><span class="plate">${esc(j.reg)}</span>
      <div class="who"><b>${esc(j.customer_name)}</b><small>${esc(j.model)}${j.odometer_km ? ` · ${Number(j.odometer_km).toLocaleString('en-IN')} ${esc(t('km'))}` : ''} · ${esc(t('speaks'))}: ${esc(j.customer_language)}</small></div>
      <span class="badge ${esc(j.status)}">${esc(t(j.status) || j.status)}</span></div>
    <div class="progress">${steps}</div>
    ${j.complaints.length ? `<div><div class="sub-h">${esc(t('problems'))}</div><div class="complaints">${j.complaints.map((c) => `<span>${esc(c)}</span>`).join('')}</div></div>` : ''}
    <div class="bill"><div class="bill-h"><span>${esc(t('bill'))}</span><span>${esc(j.id)}</span></div>
      ${rows || `<div class="bill-row"><small>${esc(t('noItems'))}</small></div>`}
      <div class="bill-sum"><span>${esc(t('parts'))}</span><span>${inr(parts_total)}</span><span>${esc(t('labour'))}</span><span>${inr(labour_total)}</span>
        <span>${esc(t('gst'))}</span><span>${inr(gst, 2)}</span><span class="tl">${esc(t('total'))}</span><span class="total">${inr(total)}</span></div></div>
    ${note}`;
}

const KIND_ICON = { estimate: '🧮', ready: '✅', delay: '⏳', info: 'ℹ️', purchase_order: '🚚', udhaar_reminder: '🔔', service_reminder: '📅', booking: '🗓️' };
function renderOutbox(msgs, jobs) {
  const ids = new Set(msgs.map((m) => m.id));
  if (seenMsgs) { const n = [...ids].filter((id) => !seenMsgs.has(id)).length; if (n) badge('phone', n); }
  seenMsgs = ids;
  if (!msgs.length) return;
  $('outbox').innerHTML = msgs.map((m) => {
    let actions = '';
    if (m.kind === 'estimate') {
      const job = jobs.find((j) => j.id === m.job_id);
      if (job?.approval === 'pending') actions = `<div class="wa-act"><button class="ok" data-reply="${esc(m.job_id)}" data-ok="1">✅ ${esc(t('approve'))}</button><button class="no" data-reply="${esc(m.job_id)}" data-ok="0">❌ ${esc(t('reject'))}</button></div>`;
      else if (job?.approval === 'approved') actions = `<span class="tag ok">${esc(t('approvedTag'))}</span>`;
      else if (job?.approval === 'rejected') actions = `<span class="tag no">${esc(t('rejectedTag'))}</span>`;
    }
    if (m.attachment?.type === 'upi_link') {
      actions += m.paid ? `<span class="tag ok">${esc(t('paidDone'))}</span>` : `<button class="upi" data-pay="${esc(m.id)}">₹ ${esc(t('payUpi'))} ${inr(m.attachment.amount)} · UPI</button>`;
    }
    return `<div class="wa ${m.kind === 'purchase_order' ? 'supplier' : ''}">
      <div class="to">${KIND_ICON[m.kind] || '💬'} ${esc(m.to_name)} · ${esc(m.language)}</div>
      <div class="txt">${esc(m.text)}</div>${actions}
      <div class="meta">${new Date(m.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} ✓✓</div>
    </div>`;
  }).join('');
}

function renderShop(s) {
  const when = (slot) => new Date(slot + ':00+05:30').toLocaleString(lang === 'en' ? 'en-IN' : lang + '-IN', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  $('bookings').innerHTML = s.appointments.map((a) => `<li><span>🗓️ <b>${esc(when(a.slot))}</b> · ${esc(a.customer_name)}<br><small>${esc(a.service)}${a.model ? ' · ' + esc(a.model) : ''}</small></span></li>`).join('')
    || `<li class="muted">${esc(t('noBookings'))}</li>`;
  $('udhaar').innerHTML = s.udhaar_book.map((u) => `<li><span>${esc(u.name)}${u.since ? `<br><small>${Math.round((Date.now() - new Date(u.since)) / 864e5)} d</small>` : ''}</span><b class="due">${inr(u.amount)}</b></li>`).join('')
    || `<li class="muted">${esc(t('noUdhaar'))}</li>`;
  const pos = s.purchase_orders.map((po) => `<li class="po"><span>🚚 ${po.qty} × ${esc(po.part)}</span><b>${esc(t(po.status === 'received' ? 'received' : 'ordered'))}</b></li>`).join('');
  const low = s.low_stock.map((p) => `<li><span>${esc(p.name)}</span><b class="${p.stock ? '' : 'due'}">${p.stock} ${esc(t('left'))}</b></li>`).join('');
  $('stock').innerHTML = (pos + low) || `<li>${esc(t('stockOk'))}</li>`;
}

function renderImpact() {
  const p50 = pct(lat.spoke, 50), p95 = pct(lat.spoke, 95), a50 = pct(lat.acted, 50);
  $('iP50').textContent = secs(p50); $('iP95').textContent = secs(p95); $('iAct').textContent = secs(a50);
  $('iTurns').textContent = lat.spoke.length;
  const max = Math.max(1500, ...lat.spoke.slice(-20));
  const pts = lat.spoke.slice(-20).map((v, i, a) => `${(i / Math.max(1, a.length - 1)) * 120},${40 - (v / max) * 36}`).join(' ');
  $('spark').innerHTML = pts ? `<polyline points="${pts}" fill="none" stroke="#f59e0b" stroke-width="2"/>` : '';
  $('intCount').textContent = interruptions;
  $('iGuard').textContent = claimsCaught;
  if (usage) {
    $('iCost').textContent = inr(usage.cost_inr, 2);
    $('iCostAct').textContent = usage.tool_calls ? inr(usage.cost_inr / usage.tool_calls, 2) : '—';
    $('iTokens').textContent = (usage.tokens?.total || 0).toLocaleString('en-IN');
    $('iCostNote').textContent = t(usage.measured ? 'iMeasured' : 'iEstimated');
  }
  const m = lastState?.metrics;
  if (m) {
    $('iSaved').textContent = `${Math.round(m.minutes_saved_today)} min · ${t('iWorth')} ${inr(m.value_saved_today)}`;
    $('iCollected').textContent = inr(m.udhaar_collected_today);
    $('iReminders').textContent = m.reminders_sent_today;
    $('iCorr').textContent = m.corrections_today;
    $('iLangs').innerHTML = m.customer_languages_today.map((l) => `<span>${esc(l)}</span>`).join('') || `<em>${esc(t('iNone'))}</em>`;
  }
  $('iScripts').innerHTML = [...scriptsHeard].map((s) => `<span>${esc(s)}</span>`).join('') || `<em>${esc(t('iNone'))}</em>`;
}

// ---------------- bonus: shareable review card ----------------
let shareFb = null;
function renderShare(fb) {
  shareFb = fb;
  const r = Math.max(0, Math.min(5, Math.round(fb.rating || 0)));
  const wa = `https://wa.me/?text=${encodeURIComponent(`${'★'.repeat(r)}\n${fb.shareable_post}\n— ${fb.customer}, ${lastState?.garage.name || ''}`)}`;
  $('shareCard').innerHTML = `<div class="sub-h">${esc(t('review'))}</div>
    <div class="share"><div class="stars">${'★'.repeat(r)}${'☆'.repeat(5 - r)}</div>
    <p>${esc(fb.shareable_post)}</p><div class="by">— ${esc(fb.customer)}</div>
    <div class="share-act"><button class="ghost" id="dlCard">⬇ ${esc(t('download'))}</button><a class="ghost" href="${esc(wa)}" target="_blank" rel="noopener">🟢 ${esc(t('shareWa'))}</a></div></div>`;
  $('dlCard').onclick = downloadCard;
}

async function downloadCard() {
  if (!shareFb) return;
  await document.fonts.ready;
  const c = document.createElement('canvas'); c.width = c.height = 1080;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 1080, 1080); grad.addColorStop(0, '#fbbf24'); grad.addColorStop(1, '#b45309');
  g.fillStyle = grad; g.fillRect(0, 0, 1080, 1080);
  g.fillStyle = '#fff'; g.beginPath(); g.roundRect(70, 200, 940, 680, 48); g.fill();
  g.fillStyle = '#fff'; g.font = '800 64px "Baloo 2", sans-serif'; g.fillText(lastState?.garage.name || 'MechMitra', 80, 130);
  g.fillStyle = '#f59e0b'; g.font = '72px sans-serif';
  const r = Math.round(shareFb.rating || 0); g.fillText('★'.repeat(r) + '☆'.repeat(5 - r), 130, 320);
  g.fillStyle = '#1d2433'; g.font = '600 52px "Noto Sans", "Noto Sans Telugu", "Noto Sans Tamil", "Noto Sans Kannada", "Noto Sans Devanagari", sans-serif';
  let y = 430; let line = '';
  for (const w of String(shareFb.shareable_post).split(/\s+/)) {
    const test = line ? line + ' ' + w : w;
    if (g.measureText(test).width > 820 && line) { g.fillText(line, 130, y); y += 72; line = w; if (y > 760) break; } else line = test;
  }
  if (y <= 760) g.fillText(line, 130, y);
  g.fillStyle = '#667085'; g.font = '500 40px "Noto Sans", sans-serif'; g.fillText('— ' + shareFb.customer, 130, 830);
  g.fillStyle = '#fff'; g.font = '500 34px "Noto Sans", sans-serif'; g.fillText(`${lastState?.garage.city || ''} · via MechMitra`, 80, 980);
  const a = document.createElement('a'); a.download = 'mechmitra-review.png'; a.href = c.toDataURL('image/png'); a.click();
}

// ---------------- session report ----------------
function downloadReport() {
  const m = lastState?.metrics || {};
  const mins = sessionStart ? ((Date.now() - sessionStart) / 60000).toFixed(1) : '0';
  const md = `# MechMitra session report
${new Date().toLocaleString('en-IN')} · ${lastState?.garage.name || ''} · model ${usage?.model || $('modelChip').textContent}

## Conversation
| | |
|---|---|
| Session length | ${mins} min |
| Agent replies | ${usage?.turns ?? 0} |
| Backend actions executed | ${usage?.tool_calls ?? 0} |
| Interruptions handled | ${interruptions} |
| Spoken corrections handled | ${m.corrections_today ?? 0} |
| Unbacked "done" claims caught and corrected | ${claimsCaught} |
| Camera frames sent | ${usage?.video_frames ?? 0} |

## Latency (end of speech → first agent audio)
| | |
|---|---|
| p50 | ${secs(pct(lat.spoke, 50))} |
| p95 | ${secs(pct(lat.spoke, 95))} |
| End of speech → first backend action (p50) | ${secs(pct(lat.acted, 50))} |
| Replies measured | ${lat.spoke.length} |

## Cost (${usage?.measured ? 'measured from Gemini usageMetadata' : 'estimated from audio minutes'})
| | |
|---|---|
| Session AI cost | ${inr(usage?.cost_inr || 0, 2)} ($${usage?.cost_usd ?? 0}) |
| Cost per backend action | ${usage?.tool_calls ? inr(usage.cost_inr / usage.tool_calls, 2) : '—'} |
| Tokens | ${(usage?.tokens?.total || 0).toLocaleString('en-IN')} |
| Audio streamed in / out | ${usage?.audio_in_min ?? 0} / ${usage?.audio_out_min ?? 0} min |

## Business outcome today
| | |
|---|---|
| Billed | ${inr(m.revenue_today)} across ${m.invoices_today ?? 0} invoice(s) |
| Jobs opened | ${m.jobs_today ?? 0} |
| Tasks done by voice | ${m.voice_actions_today ?? 0} |
| Time saved | ${Math.round(m.minutes_saved_today || 0)} min (worth ${inr(m.value_saved_today)}) |
| Udhaar collected | ${inr(m.udhaar_collected_today)} |
| Reminders sent | ${m.reminders_sent_today ?? 0} |
| Customer languages served | ${(m.customer_languages_today || []).join(', ') || '—'} |
| Scripts heard from mechanics | ${[...scriptsHeard].join(', ') || '—'} |
`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
  a.download = `mechmitra-session-${new Date().toISOString().slice(0, 16).replace(':', '')}.md`; a.click();
}

// ---------------- wiring ----------------
$('langs').innerHTML = SCREEN_LANGS.map(([k, name]) => `<button data-lang="${k}">${name}</button>`).join('');
$('examples').innerHTML = EXAMPLES.map((e) => `<button class="ex">“${esc(e)}”</button>`).join('');
$('matchMe').checked = matchMe;

$('micBtn').addEventListener('click', () => (live ? stopSession(false) : startSession()));
$('camBtn').addEventListener('click', () => (camStream ? stopCamera() : startCamera()));
$('noise').addEventListener('input', () => {
  const v = Number($('noise').value);
  $('noiseVal').textContent = v ? v + '%' : 'off';
  micNode?.port.postMessage({ noiseGain: noiseGain() });
});
function sendText(text) {
  if (!live) return toast(t('tapFirst'));
  cur = { role: null, el: null }; addText('user', text); cur = { role: null, el: null };
  turnT0 = performance.now(); awaiting = true; actMs = null;
  wsSend({ type: 'text', text });
}
$('typeForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('typeInput').value.trim();
  if (v) { sendText(v); $('typeInput').value = ''; }
});
$('examples').addEventListener('click', (e) => {
  const b = e.target.closest('.ex'); if (b) sendText(b.textContent.replace(/[“”]/g, ''));
});
$('langs').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  lang = b.dataset.lang; store.set('mm-lang', lang);
  applyLang();
  if (live) wsSend({ type: 'lang', lang: replyLang() }); // the voice agent switches too
});
$('matchMe').addEventListener('change', () => {
  matchMe = $('matchMe').checked; store.set('mm-match', matchMe ? '1' : '0');
  if (live) wsSend({ type: 'lang', lang: replyLang() });
});
$('jobTabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-job]'); if (!b) return;
  currentJobId = b.dataset.job; prevLineKeys = new Set(); render(lastState);
});
document.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b) showTab(b.dataset.tab); });
$('outbox').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  b.disabled = true;
  try {
    if (b.dataset.reply) await api('/api/customer/reply', { job_id: b.dataset.reply, approved: b.dataset.ok === '1' });
    if (b.dataset.pay) await api('/api/customer/pay', { message_id: b.dataset.pay });
  } catch (err) { toast(err.message); b.disabled = false; }
});
$('resetBtn').addEventListener('click', async () => {
  if (!confirm('Reset all demo data (jobs, bills, messages)?')) return;
  await api('/api/reset', {}).catch((err) => toast(err.message));
  $('actions').innerHTML = `<li class="empty">${esc(t('didEmpty'))}</li>`; $('shareCard').innerHTML = ''; $('outbox').innerHTML = `<div class="empty">${esc(t('msgEmpty'))}</div>`;
  currentJobId = null; seenMsgs = null;
  $('jobBody').className = 'job-empty'; $('jobBody').innerHTML = `<div class="bike-art">🛵</div><p>${esc(t('jobEmpty'))}</p>`;
});
$('reportBtn').addEventListener('click', downloadReport);

applyLang();
if (['did', 'phone', 'shop', 'impact'].includes(location.hash.slice(1))) showTab(location.hash.slice(1));
connect();
