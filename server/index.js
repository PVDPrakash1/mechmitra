import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { LiveBridge, broadcastEvent } from './live-bridge.js';
import { load, reset, snapshot } from './store.js';
import { executeTool, functionDeclarations, customerReply, customerPaid } from './tools.js';
import { geminiSettings, describe } from './gemini-config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
// Optional shared code for a public deployment, so strangers cannot spend your Gemini credit.
const ACCESS_CODE = (process.env.ACCESS_CODE || '').trim();

load();
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const codeOk = (code) => !ACCESS_CODE || code === ACCESS_CODE;
app.use('/api', (req, res, next) => {
  if (req.path === '/health' || codeOk(req.get('x-access-code') || req.query.code)) return next();
  res.status(401).json({ ok: false, error: 'access_code_required' });
});

// ---- every open dashboard sees every change (voice, REST, customer phone) ----
const clients = new Set();
function broadcastState() {
  const msg = JSON.stringify({ type: 'state', state: snapshot() });
  for (const ws of clients) if (ws.readyState === 1) ws.send(msg);
}

app.get('/api/health', (_req, res) => { const s = geminiSettings(); res.json({ ok: true, models: s.models, mode: describe(s), warnings: s.warnings, access_code: !!ACCESS_CODE }); });
app.get('/api/state', (_req, res) => res.json(snapshot()));
app.post('/api/reset', (_req, res) => { reset(); broadcastState(); res.json(snapshot()); });
app.get('/api/db', (_req, res) => res.json(load()));
app.get('/api/tools', (_req, res) => res.json(functionDeclarations.map((d) => ({ name: d.name, description: d.description }))));

// Direct tool endpoint: lets you exercise the backend without voice (tests, judges, curl).
app.post('/api/tool/:name', async (req, res) => {
  const out = await executeTool(req.params.name, req.body || {});
  broadcastState();
  res.json(out);
});

// ---- simulated customer phone (stands in for the WhatsApp Business webhook) ----
app.post('/api/customer/reply', (req, res) => {
  const ev = customerReply(req.body?.job_id, req.body?.approved !== false);
  if (!ev) return res.status(409).json({ ok: false, error: 'No estimate is waiting for this job' });
  broadcastState();
  const heardBy = broadcastEvent(ev);
  res.json({ ok: true, event: ev, announced_to: heardBy });
});
app.post('/api/customer/pay', async (req, res) => {
  const ev = await customerPaid(req.body?.message_id);
  if (!ev) return res.status(409).json({ ok: false, error: 'Nothing to pay on this message' });
  broadcastState();
  res.json({ ok: true, event: ev, announced_to: broadcastEvent(ev) });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/live', maxPayload: 4 * 1024 * 1024 });

wss.on('connection', (ws, req) => {
  if (!codeOk(new URL(req.url, 'http://x').searchParams.get('code'))) { ws.close(4401, 'access_code_required'); return; }
  clients.add(ws);
  let bridge = null;
  ws.send(JSON.stringify({ type: 'state', state: snapshot() }));

  ws.on('message', async (data, isBinary) => {
    if (isBinary) { bridge?.audio(Buffer.from(data)); return; }
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    try {
      if (msg.type === 'start') {
        bridge?.stop();
        bridge = new LiveBridge(ws, msg.lang, { onState: broadcastState });
        await bridge.start();
      } else if (msg.type === 'stop') {
        bridge?.stop(); bridge = null;
        ws.send(JSON.stringify({ type: 'status', state: 'closed' }));
      } else if (msg.type === 'lang') {
        bridge?.setLang(msg.lang);
      } else if (msg.type === 'text') {
        bridge?.text(String(msg.text || '').slice(0, 2000));
      } else if (msg.type === 'video') {
        bridge?.video(msg.data);
      } else if (msg.type === 'audio_end') {
        bridge?.audioEnd();
      }
    } catch (err) {
      ws.send(JSON.stringify({ type: 'error', message: err.message }));
      if (msg.type === 'start') {
        bridge?.stop(); bridge = null;
        ws.send(JSON.stringify({ type: 'status', state: 'closed' }));
      }
    }
  });

  ws.on('close', () => { clients.delete(ws); bridge?.stop(); });
});

server.listen(PORT, () => {
  const s = geminiSettings();
  console.log(`MechMitra running on http://localhost:${PORT}`);
  console.log(`Gemini: ${describe(s)} · models ${s.models.join(' → ')}`);
  if (ACCESS_CODE) console.log('Access code required for /api and /live.');
  s.warnings.forEach((w) => console.warn('WARN', w));
});
