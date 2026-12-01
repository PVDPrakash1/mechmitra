// MechMitra dashboard — written for shop owners, not developers.
// Audio: mic → 16 kHz PCM (cost-gated) → server → Gemini Live; 24 kHz reply with instant barge-in flush.
const $ = (id) => document.getElementById(id);
const inr = (n, d = 0) => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------------- Screen language ----------------
const I18N = {
  en: {
    tagline: 'Your voice helper for the garage', offline: 'Not connected', connected: 'Ready', connecting: 'Connecting…', live: 'Listening',
    sRevenue: 'Billed today', sSaved: 'Time saved today', sActions: 'Tasks done by voice', sUdhaar: 'Pending credit (udhaar)', sCost: 'AI cost this session',
    talkTitle: 'Talk to MechMitra', tapStart: 'Tap the button and speak', tapHint: 'Speak in any language or mix. MechMitra replies in the language selected at the top.',
    listening: 'Listening… speak now', listeningSub: 'Say the vehicle number, the problem, or what to do.',
    speaking: 'MechMitra is replying', speakingSub: 'You can interrupt any time — just start talking.',
    interrupted: 'Okay, stopped. Go ahead…', interruptedSub: 'MechMitra stopped talking to listen to you.',
    startingUp: 'Starting…', replyIn: 'Replied in', trySaying: 'Try saying', convo: 'Conversation',
    convoEmpty: 'What you say and what MechMitra replies will appear here.', typeHere: 'Or type here…', send: 'Send',
    advanced: 'Advanced (for demos)', noise: 'Add workshop noise to the mic', latAvg: 'Average reply time', interrupts: 'Times you interrupted', model: 'AI model',
    jobTitle: 'Current job', jobEmpty: 'No vehicle yet. Say the vehicle number and the problem to start a job.',
    didTitle: 'What MechMitra did', didEmpty: 'Every task MechMitra does will be listed here.',
    msgTitle: 'Messages sent', msgEmpty: 'WhatsApp messages to customers and suppliers appear here.', stockTitle: 'Parts running low', stockOk: 'All parts are in stock 👍',
    you: 'You', km: 'km', speaks: 'reads', steps: ['Vehicle in', 'Parts added', 'Price sent', 'Customer OK', 'Paid'],
    problems: 'Problems reported', bill: 'Bill', parts: 'Parts', labour: 'Labour', gst: 'GST (18%)', total: 'Total', qty: 'Qty',
    open: 'In progress', ready: 'Ready', closed: 'Done', noItems: 'No parts or labour added yet.',
    waitApproval: 'Waiting for the customer to approve the price on WhatsApp', approved: 'Customer approved the price ✓',
    paid: (inv, bal) => `Bill ${inv} created${bal > 0 ? ` · ${inr(bal)} added to udhaar` : bal === 0 ? ' · fully paid' : ''}`,
    left: 'left', ordered: 'ordered', tapFirst: 'Tap the microphone button first.', review: 'Customer review (ready to share)', details: 'Technical details',
  },
  hi: {
    tagline: 'गैराज के लिए आपका आवाज़ सहायक', offline: 'कनेक्ट नहीं', connected: 'तैयार', connecting: 'कनेक्ट हो रहा है…', live: 'सुन रहा है',
    sRevenue: 'आज का बिल', sSaved: 'आज बचा समय', sActions: 'आवाज़ से हुए काम', sUdhaar: 'बाकी उधार', sCost: 'इस सेशन का AI खर्च',
    talkTitle: 'MechMitra से बात करें', tapStart: 'बटन दबाएँ और बोलें', tapHint: 'किसी भी भाषा में बोलें। MechMitra ऊपर चुनी गई भाषा में जवाब देगा।',
    listening: 'सुन रहा हूँ… बोलिए', listeningSub: 'गाड़ी नंबर, खराबी या काम बताइए।',
    speaking: 'MechMitra जवाब दे रहा है', speakingSub: 'बीच में कभी भी बोल सकते हैं।',
    interrupted: 'ठीक है, रुक गया। बोलिए…', interruptedSub: 'आपकी बात सुनने के लिए MechMitra रुक गया।',
    startingUp: 'शुरू हो रहा है…', replyIn: 'जवाब दिया', trySaying: 'ऐसे बोलकर देखें', convo: 'बातचीत',
    convoEmpty: 'आप जो बोलेंगे और MechMitra का जवाब यहाँ दिखेगा।', typeHere: 'या यहाँ लिखें…', send: 'भेजें',
    advanced: 'एडवांस्ड (डेमो के लिए)', noise: 'माइक में वर्कशॉप का शोर जोड़ें', latAvg: 'औसत जवाब समय', interrupts: 'आपने कितनी बार टोका', model: 'AI मॉडल',
    jobTitle: 'अभी का काम', jobEmpty: 'अभी कोई गाड़ी नहीं। काम शुरू करने के लिए गाड़ी नंबर और खराबी बताइए।',
    didTitle: 'MechMitra ने क्या किया', didEmpty: 'MechMitra का हर काम यहाँ दिखेगा।',
    msgTitle: 'भेजे गए मैसेज', msgEmpty: 'ग्राहक और सप्लायर को भेजे WhatsApp मैसेज यहाँ दिखेंगे।', stockTitle: 'कम बचे पार्ट्स', stockOk: 'सारे पार्ट्स स्टॉक में हैं 👍',
    you: 'आप', km: 'कि.मी.', speaks: 'भाषा', steps: ['गाड़ी आई', 'पार्ट्स जुड़े', 'दाम भेजा', 'ग्राहक ने हाँ कहा', 'पैसे मिले'],
    problems: 'बताई गई खराबी', bill: 'बिल', parts: 'पार्ट्स', labour: 'मज़दूरी', gst: 'GST (18%)', total: 'कुल', qty: 'मात्रा',
    open: 'काम चल रहा है', ready: 'तैयार', closed: 'पूरा', noItems: 'अभी कोई पार्ट या मज़दूरी नहीं जुड़ी।',
    waitApproval: 'ग्राहक के WhatsApp पर हाँ का इंतज़ार', approved: 'ग्राहक ने दाम मंज़ूर किया ✓',
    paid: (inv, bal) => `बिल ${inv} बना${bal > 0 ? ` · ${inr(bal)} उधार में जुड़ा` : bal === 0 ? ' · पूरा भुगतान' : ''}`,
    left: 'बचे', ordered: 'ऑर्डर किया', tapFirst: 'पहले माइक बटन दबाइए।', review: 'ग्राहक की राय (शेयर के लिए तैयार)', details: 'तकनीकी जानकारी',
  },
  te: {
    tagline: 'గ్యారేజీకి మీ వాయిస్ సహాయకుడు', offline: 'కనెక్ట్ కాలేదు', connected: 'సిద్ధం', connecting: 'కనెక్ట్ అవుతోంది…', live: 'వింటోంది',
    sRevenue: 'ఈరోజు బిల్లు', sSaved: 'ఈరోజు ఆదా అయిన సమయం', sActions: 'వాయిస్‌తో చేసిన పనులు', sUdhaar: 'మిగిలిన అప్పు (ఉధార్)', sCost: 'ఈ సెషన్ AI ఖర్చు',
    talkTitle: 'MechMitra తో మాట్లాడండి', tapStart: 'బటన్ నొక్కి మాట్లాడండి', tapHint: 'ఏ భాషలోనైనా మాట్లాడండి. పైన ఎంచుకున్న భాషలో MechMitra సమాధానం ఇస్తుంది.',
    listening: 'వింటున్నాను… చెప్పండి', listeningSub: 'బండి నంబర్, సమస్య లేదా చేయాల్సిన పని చెప్పండి.',
    speaking: 'MechMitra సమాధానం ఇస్తోంది', speakingSub: 'ఎప్పుడైనా మధ్యలో మాట్లాడవచ్చు.',
    interrupted: 'సరే, ఆపాను. చెప్పండి…', interruptedSub: 'మీ మాట వినడానికి MechMitra ఆగింది.',
    startingUp: 'ప్రారంభమవుతోంది…', replyIn: 'సమాధానం', trySaying: 'ఇలా చెప్పి చూడండి', convo: 'సంభాషణ',
    convoEmpty: 'మీరు చెప్పేది, MechMitra సమాధానం ఇక్కడ కనిపిస్తాయి.', typeHere: 'లేదా ఇక్కడ టైప్ చేయండి…', send: 'పంపు',
    advanced: 'అడ్వాన్స్‌డ్ (డెమో కోసం)', noise: 'మైక్‌లో వర్క్‌షాప్ శబ్దం కలపండి', latAvg: 'సగటు సమాధాన సమయం', interrupts: 'మీరు ఆపిన సార్లు', model: 'AI మోడల్',
    jobTitle: 'ప్రస్తుత పని', jobEmpty: 'ఇంకా బండి లేదు. పని మొదలుపెట్టడానికి బండి నంబర్, సమస్య చెప్పండి.',
    didTitle: 'MechMitra ఏం చేసింది', didEmpty: 'MechMitra చేసే ప్రతి పని ఇక్కడ కనిపిస్తుంది.',
    msgTitle: 'పంపిన మెసేజ్‌లు', msgEmpty: 'కస్టమర్లు, సప్లయర్లకు పంపిన WhatsApp మెసేజ్‌లు ఇక్కడ.', stockTitle: 'తక్కువగా ఉన్న పార్ట్స్', stockOk: 'అన్ని పార్ట్స్ స్టాక్‌లో ఉన్నాయి 👍',
    you: 'మీరు', km: 'కి.మీ.', speaks: 'భాష', steps: ['బండి వచ్చింది', 'పార్ట్స్ జోడించారు', 'ధర పంపారు', 'కస్టమర్ ఓకే', 'చెల్లించారు'],
    problems: 'చెప్పిన సమస్యలు', bill: 'బిల్లు', parts: 'పార్ట్స్', labour: 'లేబర్', gst: 'GST (18%)', total: 'మొత్తం', qty: 'సంఖ్య',
    open: 'పని జరుగుతోంది', ready: 'సిద్ధం', closed: 'పూర్తి', noItems: 'ఇంకా పార్ట్స్ లేదా లేబర్ జోడించలేదు.',
    waitApproval: 'కస్టమర్ WhatsApp లో ఓకే చెప్పాలి', approved: 'కస్టమర్ ధరకు ఓకే చెప్పారు ✓',
    paid: (inv, bal) => `బిల్లు ${inv} తయారైంది${bal > 0 ? ` · ${inr(bal)} అప్పులో జోడించారు` : bal === 0 ? ' · పూర్తిగా చెల్లించారు' : ''}`,
    left: 'మిగిలాయి', ordered: 'ఆర్డర్ చేశారు', tapFirst: 'ముందుగా మైక్ బటన్ నొక్కండి.', review: 'కస్టమర్ అభిప్రాయం (షేర్ చేయడానికి సిద్ధం)', details: 'సాంకేతిక వివరాలు',
  },
};
let lang = 'en';
try { lang = localStorage.getItem('mm-lang') || 'en'; } catch { /* storage may be unavailable */ }
const t = (k) => I18N[lang][k] ?? I18N.en[k];

// Friendly sentences for each backend action (shown instead of function names).
const ACTIONS = {
  lookup_vehicle: ['🔍', { en: 'Found the vehicle', hi: 'गाड़ी मिल गई', te: 'బండి దొరికింది' }],
  register_vehicle: ['🆕', { en: 'Added a new customer', hi: 'नया ग्राहक जोड़ा', te: 'కొత్త కస్టమర్‌ను జోడించింది' }],
  open_job_card: ['📋', { en: 'Opened a job card', hi: 'जॉब कार्ड खोला', te: 'జాబ్ కార్డ్ తెరిచింది' }],
  search_parts: ['📦', { en: 'Checked the parts rack', hi: 'पार्ट्स का स्टॉक देखा', te: 'పార్ట్స్ స్టాక్ చూసింది' }],
  add_part_to_job: ['➕', { en: 'Added a part to the bill', hi: 'बिल में पार्ट जोड़ा', te: 'బిల్లులో పార్ట్ జోడించింది' }],
  remove_part_from_job: ['↩️', { en: 'Removed a part (your correction)', hi: 'पार्ट हटाया (आपके कहने पर)', te: 'పార్ట్ తీసేసింది (మీ సవరణ)' }],
  add_labour: ['🔧', { en: 'Added labour charge', hi: 'मज़दूरी जोड़ी', te: 'లేబర్ ఛార్జ్ జోడించింది' }],
  get_job_estimate: ['🧮', { en: 'Calculated the price', hi: 'दाम निकाला', te: 'ధర లెక్కించింది' }],
  send_customer_update: ['💬', { en: 'Sent WhatsApp to customer', hi: 'ग्राहक को WhatsApp भेजा', te: 'కస్టమర్‌కు WhatsApp పంపింది' }],
  close_job_and_invoice: ['🧾', { en: 'Made the bill', hi: 'बिल बनाया', te: 'బిల్లు తయారు చేసింది' }],
  reorder_part: ['🚚', { en: 'Ordered parts from supplier', hi: 'सप्लायर से पार्ट मँगाए', te: 'సప్లయర్ నుండి పార్ట్స్ ఆర్డర్ చేసింది' }],
  get_day_summary: ['📊', { en: "Prepared today's summary", hi: 'आज का हिसाब निकाला', te: 'ఈరోజు లెక్క చూపింది' }],
  record_customer_feedback: ['⭐', { en: 'Saved customer feedback', hi: 'ग्राहक की राय सेव की', te: 'కస్టమర్ అభిప్రాయం సేవ్ చేసింది' }],
};
const actionText = (name) => (ACTIONS[name]?.[1][lang] || ACTIONS[name]?.[1].en || name);

function applyLang() {
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-t]').forEach((el) => { const v = t(el.dataset.t); if (typeof v === 'string') el.textContent = v; });
  document.querySelectorAll('[data-tp]').forEach((el) => { el.placeholder = t(el.dataset.tp); });
  document.querySelectorAll('.lang button').forEach((b) => b.classList.toggle('on', b.dataset.lang === lang));
  document.querySelectorAll('#actions li.item').forEach((li) => { li.querySelector('.ft b').textContent = actionText(li.dataset.name); });
  if (lastState) render(lastState);
  refreshStateLabel();
}

// ---------------- state ----------------
const VOICE_RMS = 0.025;
let ws = null, live = false;
let micCtx, micNode, micStream, playCtx, playNode;
let lastVoiceAt = 0, awaitingLatency = false, agentAudioActive = false;
let latencies = [], interruptions = 0;
let currentJobId = null, prevLineKeys = new Set();
let cur = { role: null, el: null };
let lastState = null, uiState = 'idle';

// ---------------- WebSocket ----------------
function connect() {
  ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/live');
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => setConn('idle');
  ws.onclose = () => { setConn('off'); if (live) stopSession(true); setTimeout(connect, 1500); };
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
    if (['connecting', 'open', 'resuming', 'rotating'].includes(m.state)) setConn('busy');
    if (m.state === 'ready') { setConn('on'); setState('listening'); }
    if (m.state === 'closed') { setConn('idle'); if (live) stopSession(true); }
  },
  transcript(m) { addText(m.role, m.text); },
  interrupted() {
    playNode?.port.postMessage('clear');
    agentAudioActive = false;
    interruptions += 1; $('intCount').textContent = interruptions;
    if (cur.role === 'agent' && cur.el) cur.el.closest('.msg').classList.add('cut');
    cur = { role: null, el: null };
    setState('interrupted');
  },
  agent_audio_start() {},
  turn_complete(m) {
    agentAudioActive = false;
    if (cur.role === 'agent') cur = { role: null, el: null };
    if (m.usage) setMetric('mCost', inr(m.usage.cost_inr, 2));
  },
  tool_call(m) {
    $('actions').querySelector('.empty')?.remove();
    const [icon] = ACTIONS[m.name] || ['⚙️'];
    const li = document.createElement('li');
    li.className = 'item wait'; li.id = 'tc-' + m.id; li.dataset.name = m.name;
    li.innerHTML = `<div class="fi">${icon}</div><div class="ft"><b>${esc(actionText(m.name))}</b><span class="res">…</span>
      <details><summary>${esc(t('details'))}</summary><code>${esc(m.name)}(${esc(JSON.stringify(m.args))})</code></details></div>`;
    $('actions').prepend(li);
    if (m.args?.job_id) currentJobId = String(m.args.job_id).toUpperCase();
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
  backend_event(m) { const d = document.createElement('div'); d.className = 'event'; d.textContent = '🔔 ' + m.text.replace('[EVENT] ', ''); $('transcript').appendChild(d); scrollChat(); cur = { role: null, el: null }; },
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
      if (rms > VOICE_RMS) { lastVoiceAt = performance.now(); awaitingLatency = true; }
      if (!agentAudioActive) pulse(rms * 8);
    };
    live = true;
    $('micBtn').classList.add('live');
    $('transcript').querySelector('.empty')?.remove();
    ws.send(JSON.stringify({ type: 'start', lang }));
  } catch (err) {
    toast('Microphone problem: ' + err.message);
    stopSession(true);
  }
}

function stopSession(silent) {
  live = false;
  if (!silent && ws?.readyState === 1) ws.send(JSON.stringify({ type: 'stop' }));
  micStream?.getTracks().forEach((tr) => tr.stop());
  micCtx?.close().catch(() => {}); playCtx?.close().catch(() => {});
  micCtx = playCtx = micNode = playNode = micStream = null;
  $('micBtn').classList.remove('live', 'speaking');
  setState('idle');
  $('micLevel').style.width = '0';
}

// Stream only while someone speaks (+pre-roll/hangover) — Live input is billed per streamed minute.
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
    if (gateOpen) { gateOpen = false; ws.send(JSON.stringify({ type: 'audio_end' })); }
    preroll.push(pcm); if (preroll.length > PREROLL) preroll.shift();
  }
}

function onAgentAudio(buf) {
  if (!playNode) return;
  if (!agentAudioActive) {
    agentAudioActive = true;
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
const noiseGain = () => (Number($('noise').value) / 100) * 0.22;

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

function recordLatency(ms) {
  latencies.push(ms); if (latencies.length > 20) latencies.shift();
  $('speed').hidden = false;
  $('latNow').textContent = (ms / 1000).toFixed(1) + ' s';
  $('latAvg').textContent = (latencies.reduce((a, b) => a + b, 0) / latencies.length / 1000).toFixed(1) + ' s';
  const max = Math.max(1500, ...latencies);
  const pts = latencies.map((v, i) => `${(i / Math.max(1, latencies.length - 1)) * 120},${40 - (v / max) * 36}`).join(' ');
  $('spark').innerHTML = `<polyline points="${pts}" fill="none" stroke="#f59e0b" stroke-width="2"/>`;
}
function setMetric(id, text) {
  const el = $(id);
  if (el.textContent !== text) { el.textContent = text; el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 700); }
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
  renderJob(s.jobs.find((j) => j.id === currentJobId) || s.jobs.find((j) => j.status !== 'closed'));
  renderOutbox(s.outbox);
  const low = s.low_stock.map((p) => `<li><span>${esc(p.name)}</span><b>${p.stock} ${esc(t('left'))}</b></li>`).join('');
  const pos = s.purchase_orders.map((po) => `<li class="po"><span>🚚 ${po.qty} × ${esc(po.part)}</span><b>${esc(t('ordered'))}</b></li>`).join('');
  $('stock').innerHTML = (pos + low) || `<li><span>${esc(t('stockOk'))}</span></li>`;
}

function renderJob(j) {
  if (!j) return;
  const parts_total = j.parts.reduce((a, p) => a + p.price * p.qty, 0);
  const labour_total = j.labour.reduce((a, l) => a + l.amount, 0);
  const gst = Math.round((parts_total + labour_total) * 18) / 100;
  const total = parts_total + labour_total + gst;
  const done = [true, j.parts.length + j.labour.length > 0, j.approval !== 'not_requested', j.approval === 'approved', j.status === 'closed'];
  const nowIdx = done.indexOf(false);
  const steps = t('steps').map((name, i) => `<div class="p ${done[i] ? 'done' : ''} ${i === nowIdx ? 'now' : ''}"><div class="dotp">${done[i] ? '✓' : i + 1}</div>${esc(name)}</div>`).join('');
  const keys = new Set();
  const row = (key, icon, name, sub, amt) => { keys.add(key); return `<div class="bill-row ${prevLineKeys.has(key) ? '' : 'new'}"><div class="it"><i>${icon}</i><div>${esc(name)}${sub ? `<br><small>${esc(sub)}</small>` : ''}</div></div><b>${inr(amt)}</b></div>`; };
  const rows = [
    ...j.parts.map((p) => row('p' + p.part_id + p.qty, '🔩', p.name, `${t('qty')}: ${p.qty} × ${inr(p.price)}`, p.price * p.qty)),
    ...j.labour.map((l, i) => row('l' + i + l.description, '🔧', l.description, t('labour'), l.amount)),
  ].join('');
  prevLineKeys = keys;
  let note = '';
  if (j.status === 'closed') note = `<div class="note paid">🧾 ${esc(t('paid')(j.invoice_id || '', -1))}</div>`;
  else if (j.approval === 'approved') note = `<div class="note approved">✅ ${esc(t('approved'))}</div>`;
  else if (j.approval === 'pending') note = `<div class="note pending">⏳ ${esc(t('waitApproval'))}</div>`;
  $('jobBody').className = '';
  $('jobBody').innerHTML = `
    <div class="vehicle"><span class="plate">${esc(j.reg)}</span>
      <div class="who"><b>${esc(j.customer_name)}</b><small>${esc(j.model)}${j.odometer_km ? ` · ${Number(j.odometer_km).toLocaleString('en-IN')} ${esc(t('km'))}` : ''} · ${esc(t('speaks'))}: ${esc(j.customer_language)}</small></div>
      <span class="badge ${j.status}">${esc(t(j.status) || j.status)}</span></div>
    <div class="progress">${steps}</div>
    ${j.complaints.length ? `<div><div class="sub-h">${esc(t('problems'))}</div><div class="complaints">${j.complaints.map((c) => `<span>${esc(c)}</span>`).join('')}</div></div>` : ''}
    <div class="bill"><div class="bill-h"><span>${esc(t('bill'))}</span><span>${esc(j.id)}</span></div>
      ${rows || `<div class="bill-row"><small>${esc(t('noItems'))}</small></div>`}
      <div class="bill-sum"><span>${esc(t('parts'))}</span><span>${inr(parts_total)}</span><span>${esc(t('labour'))}</span><span>${inr(labour_total)}</span>
        <span>${esc(t('gst'))}</span><span>${inr(gst, 2)}</span><span class="tl">${esc(t('total'))}</span><span class="total">${inr(total)}</span></div></div>
    ${note}`;
}

function renderOutbox(msgs) {
  if (!msgs.length) return;
  $('outbox').innerHTML = msgs.map((m) => `
    <div class="wa ${m.kind === 'purchase_order' ? 'supplier' : ''}">
      <div class="to">${m.kind === 'purchase_order' ? '🚚' : '👤'} ${esc(m.to_name)} · ${esc(m.language)}</div>
      <div>${esc(m.text)}</div>
      ${m.attachment?.type === 'upi_link' ? '<span class="upi">₹ Pay by UPI</span>' : ''}
      <div class="meta">${new Date(m.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} ✓✓</div>
    </div>`).join('');
}

function renderShare(fb) {
  $('shareCard').innerHTML = `<div class="sub-h">${esc(t('review'))}</div>
    <div class="share"><div class="stars">${'★'.repeat(Math.round(fb.rating))}${'☆'.repeat(5 - Math.round(fb.rating))}</div>
    <p>${esc(fb.shareable_post)}</p><div class="by">— ${esc(fb.customer)}</div></div>`;
}

// ---------------- wiring ----------------
$('micBtn').addEventListener('click', () => (live ? stopSession(false) : startSession()));
$('noise').addEventListener('input', () => {
  const v = Number($('noise').value);
  $('noiseVal').textContent = v ? v + '%' : 'off';
  micNode?.port.postMessage({ noiseGain: noiseGain() });
});
function sendText(text) {
  if (!live) return toast(t('tapFirst'));
  cur = { role: null, el: null }; addText('user', text); cur = { role: null, el: null };
  ws.send(JSON.stringify({ type: 'text', text }));
}
$('typeForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('typeInput').value.trim();
  if (v) { sendText(v); $('typeInput').value = ''; }
});
$('examples').addEventListener('click', (e) => {
  const b = e.target.closest('.ex'); if (b) sendText(b.textContent.replace(/[“”]/g, ''));
});
document.querySelectorAll('.lang button').forEach((b) => b.addEventListener('click', () => {
  lang = b.dataset.lang;
  try { localStorage.setItem('mm-lang', lang); } catch { /* ignore */ }
  applyLang();
  // Also tell the voice agent to switch the language it speaks.
  if (live && ws?.readyState === 1) ws.send(JSON.stringify({ type: 'lang', lang }));
}));

applyLang();
connect();
