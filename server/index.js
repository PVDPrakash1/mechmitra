import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { LiveBridge } from './live-bridge.js';
import { load, reset, snapshot } from './store.js';
import { executeTool } from './tools.js';
import { geminiSettings, describe } from './gemini-config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);

load();
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/api/health', (_req, res) => { const s = geminiSettings(); res.json({ ok: true, models: s.models, mode: describe(s), warnings: s.warnings }); });
app.get('/api/state', (_req, res) => res.json(snapshot()));
app.post('/api/reset', (_req, res) => { reset(); res.json(snapshot()); });
app.get('/api/db', (_req, res) => res.json(load()));

// Direct tool endpoint: lets you exercise the backend without voice (tests, judges, curl).
app.post('/api/tool/:name', async (req, res) => {
  const out = await executeTool(req.params.name, req.body || {});
  res.json(out);
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/live' });

wss.on('connection', (ws) => {
  let bridge = null;
  ws.send(JSON.stringify({ type: 'state', state: snapshot() }));

  ws.on('message', async (data, isBinary) => {
    if (isBinary) { bridge?.audio(Buffer.from(data)); return; }
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    try {
      if (msg.type === 'start') {
        bridge?.stop();
        bridge = new LiveBridge(ws, msg.lang);
        await bridge.start();
      } else if (msg.type === 'stop') {
        bridge?.stop(); bridge = null;
        ws.send(JSON.stringify({ type: 'status', state: 'closed' }));
      } else if (msg.type === 'lang') {
        bridge?.setLang(msg.lang);
      } else if (msg.type === 'text') {
        bridge?.text(msg.text);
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

  ws.on('close', () => bridge?.stop());
});

server.listen(PORT, () => {
  const s = geminiSettings();
  console.log(`MechMitra running on http://localhost:${PORT}`);
  console.log(`Gemini: ${describe(s)} · models ${s.models.join(' → ')}`);
  s.warnings.forEach((w) => console.warn('WARN', w));
});
