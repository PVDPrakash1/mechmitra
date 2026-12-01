// npm run check — diagnoses the Gemini Live connection without the browser.
import 'dotenv/config';
import { Modality } from '@google/genai';
import { geminiSettings, makeClient, describe, explain } from '../server/gemini-config.js';

const s = geminiSettings();
console.log(`\nMode:   ${describe(s)}`);
console.log(`Models: ${s.models.join(' → ')}`);
for (const w of s.warnings) console.log(`WARN:   ${w}`);
for (const k of ['GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GENAI_USE_ENTERPRISE', 'GOOGLE_CLOUD_LOCATION', 'HTTPS_PROXY', 'https_proxy'])
  if (process.env[k]) console.log(`env:    ${k}=${process.env[k]}`);

if (!s.vertex && s.apiKey) {
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&key=${s.apiKey}`);
    const j = await r.json();
    if (!r.ok) console.log(`\nKey check FAILED (${r.status}): ${j.error?.message}`);
    else {
      const live = j.models.filter((m) => m.supportedGenerationMethods?.includes('bidiGenerateContent')).map((m) => m.name.replace('models/', ''));
      console.log(`\nKey OK. Live-capable models for this key:\n  ${live.join('\n  ') || '(none)'}`);
    }
  } catch (e) { console.log(`\nCould not reach Google: ${e.message}`); }
}

console.log('\nTrying Live connections…');

// Connect, wait for setupComplete (it can arrive before connect() even resolves), then close.
async function tryLive(apiVersion, model) {
  const ai = makeClient({ ...s, apiVersion });
  let setupDone, failed;
  const ready = new Promise((res, rej) => { setupDone = res; failed = rej; });
  const timer = setTimeout(() => failed(new Error('timeout waiting for setupComplete')), 15000);
  const session = await ai.live.connect({ model, config: { responseModalities: [Modality.AUDIO] }, callbacks: {
    onmessage: (m) => { if (m.setupComplete) setupDone(); },
    onerror: (e) => failed(e),
    onclose: (e) => failed(new Error(`closed ${e.code}: ${e.reason}`)),
  } });
  try { await ready; } finally { clearTimeout(timer); try { session.close(); } catch {} }
}

let ok = null;
for (const model of s.models) {
  try { await tryLive(s.apiVersion, model); console.log(`  ✓ ${model}`); ok = ok || model; }
  catch (e) { console.log(`  ✗ ${model}: ${explain(e, s)}`); }
}
if (!ok && !s.vertex && s.apiVersion !== 'v1alpha') {
  console.log('Retrying the first model on v1alpha…');
  try { await tryLive('v1alpha', s.models[0]); console.log('  ✓ works on v1alpha → add GEMINI_API_VERSION=v1alpha to .env'); ok = s.models[0]; }
  catch (e) { console.log(`  ✗ v1alpha: ${explain(e, s)}`); }
}
console.log(ok ? `\nAll good. Put GEMINI_MODEL=${ok} in .env (the app also falls back automatically).\n` : '\nNo Live model connected. Fix the first error above and run `npm run check` again.\n');
process.exit(ok ? 0 : 1);
