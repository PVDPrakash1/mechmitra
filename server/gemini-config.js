// Single place that decides HOW we talk to Gemini (AI Studio key vs Vertex AI) and which
// Live models to try. Explicit settings avoid the SDK silently picking up stray env vars.
import { GoogleGenAI } from '@google/genai';

const clean = (v) => (v ?? '').toString().trim().replace(/^['"]|['"]$/g, '');
const truthy = (v) => ['true', '1', 'yes'].includes(clean(v).toLowerCase());

export function geminiSettings() {
  const vertex = truthy(process.env.GOOGLE_GENAI_USE_VERTEXAI) || truthy(process.env.GOOGLE_GENAI_USE_ENTERPRISE);
  let location = clean(process.env.GOOGLE_CLOUD_LOCATION) || 'us-central1';
  const warnings = [];
  if (vertex && location === 'global') {
    warnings.push('GOOGLE_CLOUD_LOCATION=global is not supported by the Live API; using us-central1 instead.');
    location = 'us-central1';
  }
  const primary = clean(process.env.GEMINI_MODEL).replace(/^models\//, '') || 'gemini-3.8-live';
  // Tried in order if the previous one is not available to this key/project/region.
  const fallbacks = vertex
    ? ['gemini-3.8-live', 'gemini-live-2.5-flash-native-audio']
    : ['gemini-3.8-live', 'gemini-4-live', 'gemini-3.1-flash-live-preview', 'gemini-2.5-flash-native-audio-preview-12-2025'];
  const models = [primary, ...fallbacks.filter((m) => m !== primary)];
  // SDK 3.x defaults AI Studio to v1, where the Live (BidiGenerateContent) endpoint does not exist → 404.
  const apiVersion = clean(process.env.GEMINI_API_VERSION) || (vertex ? 'v1beta1' : 'v1beta');
  return { vertex, apiVersion, location, project: clean(process.env.GOOGLE_CLOUD_PROJECT), apiKey: clean(process.env.GEMINI_API_KEY), models, warnings };
}

export function makeClient(s = geminiSettings()) {
  if (s.vertex) {
    if (!s.project) throw new Error('Vertex AI mode needs GOOGLE_CLOUD_PROJECT in .env (and `gcloud auth application-default login`).');
    return new GoogleGenAI({ vertexai: true, project: s.project, location: s.location, httpOptions: { apiVersion: s.apiVersion } });
  }
  if (!s.apiKey) throw new Error('GEMINI_API_KEY is not set in .env. Get one at https://aistudio.google.com/apikey');
  return new GoogleGenAI({ vertexai: false, apiKey: s.apiKey, httpOptions: { apiVersion: s.apiVersion } });
}

export function describe(s = geminiSettings()) {
  return s.vertex
    ? `Vertex AI · project ${s.project || '(missing)'} · ${s.location} · ${s.apiVersion}`
    : `AI Studio key ${s.apiKey ? s.apiKey.slice(0, 6) + '…' + s.apiKey.slice(-4) : '(missing)'} · ${s.apiVersion}`;
}

/** Turn SDK/WebSocket errors into something a person can act on. */
export function explain(err, s = geminiSettings()) {
  const m = String(err?.message || err);
  if (/404/.test(m)) return s.vertex
    ? `404 from Vertex AI: the Live endpoint was not found for project "${s.project}" in ${s.location}. Check the project ID, that the Vertex AI API is enabled, and try GOOGLE_CLOUD_LOCATION=us-central1.`
    : `404 from the Gemini API (${s.apiVersion}): the Live endpoint or model was not found. Run \`npm run check\`; if it still fails, set GEMINI_API_VERSION=v1alpha in .env.`;
  if (/401|403|API key not valid|PERMISSION_DENIED/i.test(m)) return 'The key or credentials were rejected (401/403). Create a new key at https://aistudio.google.com/apikey and paste it into .env without quotes.';
  if (/1008|not found|not supported/i.test(m)) return `Model not available: ${m}`;
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|proxy/i.test(m)) return `Network problem reaching Google (${m}). Check internet, VPN or a corporate proxy/firewall blocking WebSockets.`;
  return m;
}

/**
 * Token prices (USD per 1M tokens) for the cost meter. Defaults are Gemini native-audio Live list prices;
 * override in .env if your model or contract differs. Live bills the whole context window on every turn,
 * which is exactly what usageMetadata.promptTokenCount reports, so summing it per turn is the real bill.
 */
export function pricing() {
  const n = (k, d) => { const v = Number(clean(process.env[k])); return Number.isFinite(v) && clean(process.env[k]) !== '' ? v : d; };
  return {
    in: { TEXT: n('PRICE_IN_TEXT_PER_M', 0.5), AUDIO: n('PRICE_IN_AUDIO_PER_M', 3), IMAGE: n('PRICE_IN_VIDEO_PER_M', 3), VIDEO: n('PRICE_IN_VIDEO_PER_M', 3) },
    out: { TEXT: n('PRICE_OUT_TEXT_PER_M', 2), AUDIO: n('PRICE_OUT_AUDIO_PER_M', 12) },
    usdInr: n('USD_INR', 88),
  };
}

/** USD cost of one usageMetadata report. Unlabelled tokens are charged at the text rate. */
export function costOfUsage(u, p = pricing()) {
  if (!u) return 0;
  const side = (details, total, table) => {
    let usd = 0, counted = 0;
    for (const d of details || []) { const t = d.tokenCount || 0; counted += t; usd += t * (table[d.modality] ?? table.TEXT); }
    return usd + Math.max(0, (total || 0) - counted) * table.TEXT;
  };
  const inUsd = side(u.promptTokensDetails, u.promptTokenCount, p.in) + side(u.toolUsePromptTokensDetails, u.toolUsePromptTokenCount, p.in);
  const outUsd = side(u.responseTokensDetails, u.responseTokenCount, p.out) + (u.thoughtsTokenCount || 0) * p.out.TEXT;
  return (inUsd + outUsd) / 1e6;
}
