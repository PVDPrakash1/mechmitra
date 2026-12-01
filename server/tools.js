// Function tools exposed to Gemini Live. Each tool is a real action on the
// garage backend (store.js). Gemini decides WHEN to call them from natural,
// code-switched speech; these handlers do the deterministic work.
import { Type } from '@google/genai';
import { load, save, nextId, normalizeReg, logEvent } from './store.js';

const S = (description) => ({ type: Type.STRING, description });
const N = (description) => ({ type: Type.NUMBER, description });

export const functionDeclarations = [
  {
    name: 'lookup_vehicle',
    description: 'Find a vehicle and its owner by registration number. Returns service history, days since last service, pending udhaar (credit) and the owner\'s preferred language. Call this first whenever a bike/scooter number is mentioned.',
    parameters: { type: Type.OBJECT, properties: { reg_number: S('Vehicle registration, e.g. TS09EK4521. Spoken digits in any language must be converted to this format.') }, required: ['reg_number'] },
  },
  {
    name: 'register_vehicle',
    description: 'Register a new customer vehicle when lookup_vehicle did not find it.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        reg_number: S('Vehicle registration number'),
        owner_name: S('Owner name'),
        phone: S('Owner mobile number with country code if known'),
        model: S('Make and model, e.g. Hero Splendor Plus'),
        preferred_language: S('Language for customer messages: Telugu, Hindi, Tamil, Kannada, Marathi, Bengali, English, etc.'),
      },
      required: ['reg_number', 'owner_name', 'model'],
    },
  },
  {
    name: 'open_job_card',
    description: 'Open a new repair job card for a vehicle with the customer complaints.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        reg_number: S('Vehicle registration number'),
        complaints: { type: Type.ARRAY, items: { type: Type.STRING }, description: 'Customer complaints / work requested, normalised to short English phrases, e.g. ["brake noise", "general service"]' },
        odometer_km: N('Odometer reading in km if mentioned'),
        promised_time: S('Promised delivery time if mentioned, e.g. "today 6 pm"'),
      },
      required: ['reg_number', 'complaints'],
    },
  },
  {
    name: 'search_parts',
    description: 'Search the parts inventory. Returns matching parts with price, stock on hand and whether they fit the vehicle model.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: S('Part name in English, e.g. "brake shoe", "clutch plate", "engine oil"'),
        vehicle_model: S('Vehicle model to check fitment, e.g. Hero Splendor Plus'),
      },
      required: ['query'],
    },
  },
  {
    name: 'add_part_to_job',
    description: 'Issue a part from inventory to a job card (reserves stock and adds it to the bill).',
    parameters: { type: Type.OBJECT, properties: { job_id: S('Job card id, e.g. J1041'), part_id: S('Part id from search_parts, e.g. P006'), quantity: N('Quantity, default 1') }, required: ['job_id', 'part_id'] },
  },
  {
    name: 'remove_part_from_job',
    description: 'Remove a part that was added by mistake or cancelled; returns it to stock.',
    parameters: { type: Type.OBJECT, properties: { job_id: S('Job card id'), part_id: S('Part id') }, required: ['job_id', 'part_id'] },
  },
  {
    name: 'add_labour',
    description: 'Add a labour charge to a job. If amount is not stated, use the standard rate key.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        job_id: S('Job card id'),
        description: S('Labour description in English'),
        rate_key: S('Optional standard rate: general_service, oil_change_labour, brake_job, clutch_job, chain_job, electrical_check, puncture'),
        amount: N('Amount in rupees if the mechanic states one'),
      },
      required: ['job_id', 'description'],
    },
  },
  {
    name: 'get_job_estimate',
    description: 'Get the current itemised estimate (parts + labour + total) for a job.',
    parameters: { type: Type.OBJECT, properties: { job_id: S('Job card id') }, required: ['job_id'] },
  },
  {
    name: 'send_customer_update',
    description: 'Send a WhatsApp message to the vehicle owner, written by you in the owner\'s preferred language (native script). Use kind="estimate" to ask approval for the estimate, "ready" when the vehicle is ready (a UPI payment link is attached automatically), "delay" for delays.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        job_id: S('Job card id'),
        kind: { type: Type.STRING, enum: ['estimate', 'ready', 'delay', 'info'], description: 'Message type' },
        language: S('Language the message is written in'),
        message: S('Short, polite WhatsApp message in the customer\'s language and native script, mentioning amounts in rupees.'),
      },
      required: ['job_id', 'kind', 'language', 'message'],
    },
  },
  {
    name: 'close_job_and_invoice',
    description: 'Close the job, generate the GST invoice, record payment (cash / upi / udhaar credit) and schedule the next service reminder.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        job_id: S('Job card id'),
        payment_mode: { type: Type.STRING, enum: ['cash', 'upi', 'udhaar'], description: 'How the customer paid' },
        amount_paid: N('Amount actually paid now; the remainder goes to udhaar. Omit if paid in full.'),
        discount: N('Discount in rupees, if the owner allows one'),
      },
      required: ['job_id', 'payment_mode'],
    },
  },
  {
    name: 'reorder_part',
    description: 'Raise a purchase order to the part\'s supplier (sent on WhatsApp).',
    parameters: { type: Type.OBJECT, properties: { part_id: S('Part id'), quantity: N('Quantity to order') }, required: ['part_id', 'quantity'] },
  },
  {
    name: 'get_day_summary',
    description: 'Today\'s business summary: revenue, jobs, open jobs, udhaar outstanding, low-stock parts.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'record_customer_feedback',
    description: 'Capture spoken customer feedback after delivery and turn it into a short shareable review post (in the customer\'s language) the garage can share on WhatsApp Status / Google.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        reg_number: S('Vehicle registration number'),
        rating: N('Rating 1-5 inferred from what the customer said'),
        feedback_original: S('What the customer said, transcribed in their own language'),
        shareable_post: S('A warm 1-2 line shareable review post you curate from the feedback, in the customer\'s language'),
        language: S('Language of the feedback'),
      },
      required: ['reg_number', 'rating', 'feedback_original', 'shareable_post'],
    },
  },
];

// ---------------- handlers ----------------

const rupees = (n) => Math.round(n * 100) / 100;

function findVehicle(db, reg) {
  const r = normalizeReg(reg);
  let v = db.vehicles.find((x) => x.reg === r);
  // Tolerate a mis-heard character or two: match on last 4 digits + state code.
  if (!v && r.length >= 6) {
    const cands = db.vehicles.filter((x) => x.reg.slice(-4) === r.slice(-4) && x.reg.slice(0, 2) === r.slice(0, 2));
    if (cands.length === 1) v = cands[0];
  }
  return v;
}

function findJob(db, id) {
  const j = db.jobs.find((x) => x.id.toUpperCase() === String(id).toUpperCase().replace(/\s/g, ''));
  if (!j) throw new Error(`Job ${id} not found. Open jobs: ${db.jobs.filter((x) => x.status !== 'closed').map((x) => `${x.id} (${x.reg})`).join(', ') || 'none'}`);
  return j;
}

function totals(job) {
  const parts_total = job.parts.reduce((s, p) => s + p.price * p.qty, 0);
  const labour_total = job.labour.reduce((s, l) => s + l.amount, 0);
  const subtotal = parts_total + labour_total;
  // Simplified GST: 18% on parts & labour (2W spares are mostly 18-28%; labour 18%).
  const gst = rupees(subtotal * 0.18);
  return { parts_total, labour_total, subtotal, gst, total: rupees(subtotal + gst) };
}

function scoreMatch(part, q) {
  const query = q.toLowerCase().trim();
  const words = query.split(/\s+/).filter(Boolean);
  const hay = [part.name.toLowerCase(), ...part.aliases];
  let score = 0;
  for (const h of hay) {
    if (h === query) score = Math.max(score, 10);
    else if (h.includes(query) || query.includes(h)) score = Math.max(score, 6);
  }
  const hits = words.filter((w) => w.length > 2 && hay.some((h) => h.includes(w))).length;
  return score + hits * 2;
}

const handlers = {
  lookup_vehicle({ reg_number }) {
    const db = load();
    const v = findVehicle(db, reg_number);
    if (!v) return { found: false, reg_number: normalizeReg(reg_number), hint: 'New vehicle. Ask owner name, mobile, model and preferred language, then call register_vehicle.' };
    const c = db.customers.find((x) => x.id === v.customer_id);
    const days = Math.round((Date.now() - new Date(v.last_service).getTime()) / 86400000);
    const history = db.jobs.filter((j) => j.reg === v.reg).slice(-3).map((j) => ({ id: j.id, date: j.opened_at.slice(0, 10), complaints: j.complaints, status: j.status }));
    return {
      found: true, reg: v.reg, model: v.model, year: v.year, last_odometer_km: v.last_odometer_km, days_since_last_service: days,
      service_due: days > 90, owner: { name: c.name, phone: c.phone, preferred_language: c.language, udhaar_pending: c.udhaar },
      recent_jobs: history,
      _summary: `${v.reg} · ${v.model} · ${c.name}`,
    };
  },

  register_vehicle({ reg_number, owner_name, phone, model, preferred_language }) {
    const db = load();
    const reg = normalizeReg(reg_number);
    if (db.vehicles.find((x) => x.reg === reg)) return { ok: false, error: 'Vehicle already registered', reg };
    const cid = `C${String(db.customers.length + 1).padStart(3, '0')}`;
    db.customers.push({ id: cid, name: owner_name, phone: phone || '', language: preferred_language || 'English', udhaar: 0 });
    db.vehicles.push({ reg, customer_id: cid, model, year: null, last_odometer_km: null, last_service: new Date().toISOString() });
    return { ok: true, reg, customer_id: cid, _summary: `New customer ${owner_name} · ${model}` };
  },

  open_job_card({ reg_number, complaints, odometer_km, promised_time }) {
    const db = load();
    const v = findVehicle(db, reg_number);
    if (!v) return { ok: false, error: 'Vehicle not registered. Call register_vehicle first.' };
    const existing = db.jobs.find((j) => j.reg === v.reg && j.status !== 'closed');
    if (existing) return { ok: true, already_open: true, job_id: existing.id, complaints: existing.complaints, _summary: `Job ${existing.id} already open` };
    const c = db.customers.find((x) => x.id === v.customer_id);
    const job = {
      id: nextId('job', 'J'), reg: v.reg, model: v.model, customer_id: c.id, customer_name: c.name, customer_language: c.language,
      complaints: complaints || [], odometer_km: odometer_km ?? null, promised_time: promised_time || null,
      parts: [], labour: [], status: 'open', approval: 'not_requested', opened_at: new Date().toISOString(),
    };
    db.jobs.push(job);
    const kmSince = odometer_km && v.last_odometer_km ? odometer_km - v.last_odometer_km : null;
    if (odometer_km) v.last_odometer_km = odometer_km;
    return { ok: true, job_id: job.id, vehicle: v.model, owner: c.name, owner_language: c.language, km_since_last_service: kmSince, _summary: `Opened ${job.id} for ${v.reg}: ${job.complaints.join(', ')}` };
  },

  search_parts({ query, vehicle_model }) {
    const db = load();
    const results = db.parts
      .map((p) => ({ p, s: scoreMatch(p, query) }))
      .filter((x) => x.s > 0)
      .map((x) => {
        const fits = !vehicle_model || x.p.fits.includes('all') || x.p.fits.some((f) => f.toLowerCase() === vehicle_model.toLowerCase());
        return { ...x, fits, rank: x.s + (fits ? 5 : 0) + (x.p.stock > 0 ? 1 : 0) };
      })
      .sort((a, b) => b.rank - a.rank)
      .slice(0, 4)
      .map(({ p, fits }) => ({ part_id: p.id, name: p.name, price: p.price, in_stock: p.stock, fits_vehicle: fits, supplier: p.supplier }));
    return { query, results, _summary: results.length ? `${results.length} match(es) for "${query}"` : `No match for "${query}"` };
  },

  add_part_to_job({ job_id, part_id, quantity }) {
    const db = load();
    const job = findJob(db, job_id);
    const part = db.parts.find((p) => p.id === String(part_id).toUpperCase());
    if (!part) return { ok: false, error: `Unknown part ${part_id}` };
    const qty = Math.max(1, Math.round(quantity || 1));
    if (part.stock < qty) {
      return { ok: false, error: 'insufficient_stock', part: part.name, in_stock: part.stock, supplier: part.supplier, hint: 'Tell the mechanic and offer to reorder_part.' };
    }
    part.stock -= qty;
    const line = job.parts.find((l) => l.part_id === part.id);
    if (line) line.qty += qty; else job.parts.push({ part_id: part.id, name: part.name, price: part.price, qty });
    const low = part.stock <= part.reorder_level;
    return { ok: true, job_id: job.id, added: `${qty} x ${part.name}`, stock_left: part.stock, low_stock_warning: low, estimate: totals(job), _summary: `${job.id}: +${qty} ${part.name} (₹${part.price * qty})` };
  },

  remove_part_from_job({ job_id, part_id }) {
    const db = load();
    const job = findJob(db, job_id);
    const idx = job.parts.findIndex((l) => l.part_id === String(part_id).toUpperCase());
    if (idx < 0) return { ok: false, error: 'Part not on this job', parts_on_job: job.parts.map((l) => `${l.part_id} ${l.name}`) };
    const [line] = job.parts.splice(idx, 1);
    const part = db.parts.find((p) => p.id === line.part_id);
    if (part) part.stock += line.qty;
    return { ok: true, removed: line.name, estimate: totals(job), _summary: `${job.id}: removed ${line.name}` };
  },

  add_labour({ job_id, description, rate_key, amount }) {
    const db = load();
    const job = findJob(db, job_id);
    const rate = amount ?? db.garage.labour_rates[rate_key] ?? null;
    if (rate == null) return { ok: false, error: 'No amount given and no standard rate matched', standard_rates: db.garage.labour_rates };
    job.labour.push({ description, amount: rate });
    return { ok: true, job_id: job.id, added: `${description} ₹${rate}`, estimate: totals(job), _summary: `${job.id}: labour ${description} ₹${rate}` };
  },

  get_job_estimate({ job_id }) {
    const db = load();
    const job = findJob(db, job_id);
    return { job_id: job.id, reg: job.reg, customer: job.customer_name, customer_language: job.customer_language, parts: job.parts, labour: job.labour, ...totals(job), approval: job.approval, _summary: `${job.id} estimate ₹${totals(job).total}` };
  },

  send_customer_update({ job_id, kind, language, message }) {
    const db = load();
    const job = findJob(db, job_id);
    const c = db.customers.find((x) => x.id === job.customer_id);
    const t = totals(job);
    let attachment = null;
    if (kind === 'ready') attachment = { type: 'upi_link', url: `upi://pay?pa=srisaiworks@okaxis&pn=Sri%20Sai%20Two%20Wheeler%20Works&am=${t.total}&tn=${job.id}` };
    const msg = { id: `M${db.outbox.length + 1}`, at: new Date().toISOString(), to: c.phone, to_name: c.name, channel: 'whatsapp', kind, language, text: message, job_id: job.id, attachment, status: 'sent' };
    db.outbox.push(msg);
    if (kind === 'estimate') job.approval = 'pending';
    if (kind === 'ready') job.status = 'ready';
    return { ok: true, message_id: msg.id, delivered_to: `${c.name} (${c.phone})`, _summary: `WhatsApp → ${c.name} [${kind}, ${language}]`, _async: kind === 'estimate' ? 'customer_approval' : null };
  },

  close_job_and_invoice({ job_id, payment_mode, amount_paid, discount }) {
    const db = load();
    const job = findJob(db, job_id);
    if (job.status === 'closed') return { ok: false, error: 'Job already closed', invoice_id: job.invoice_id };
    if (!job.parts.length && !job.labour.length) return { ok: false, error: 'Job has no parts or labour yet' };
    const t = totals(job);
    const disc = Math.max(0, discount || 0);
    const total = rupees(t.total - disc);
    const paid = payment_mode === 'udhaar' ? (amount_paid ?? 0) : (amount_paid ?? total);
    const balance = rupees(Math.max(0, total - paid));
    const c = db.customers.find((x) => x.id === job.customer_id);
    c.udhaar = rupees((c.udhaar || 0) + balance);
    const inv = { id: nextId('invoice', 'INV'), at: new Date().toISOString(), job_id: job.id, reg: job.reg, customer: c.name, parts_total: t.parts_total, labour_total: t.labour_total, gst: t.gst, discount: disc, total, paid, balance, payment_mode };
    db.invoices.push(inv);
    job.status = 'closed'; job.invoice_id = inv.id; job.closed_at = inv.at;
    const v = db.vehicles.find((x) => x.reg === job.reg);
    if (v) v.last_service = inv.at;
    const due = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
    db.reminders.push({ reg: job.reg, customer_id: c.id, due, language: c.language, reason: 'periodic service (90 days / 3000 km)' });
    return { ok: true, invoice_id: inv.id, total, paid, balance_to_udhaar: balance, customer_total_udhaar: c.udhaar, next_service_reminder: due, _summary: `${inv.id} ₹${total} (${payment_mode})${balance ? ` · udhaar ₹${balance}` : ''}` };
  },

  reorder_part({ part_id, quantity }) {
    const db = load();
    const part = db.parts.find((p) => p.id === String(part_id).toUpperCase());
    if (!part) return { ok: false, error: `Unknown part ${part_id}` };
    const qty = Math.max(1, Math.round(quantity || part.reorder_level * 2));
    const po = { id: nextId('po', 'PO'), at: new Date().toISOString(), part_id: part.id, part: part.name, qty, supplier: part.supplier, status: 'sent' };
    db.purchase_orders.push(po);
    db.outbox.push({ id: `M${db.outbox.length + 1}`, at: po.at, to: part.supplier, to_name: part.supplier, channel: 'whatsapp', kind: 'purchase_order', language: 'English', text: `PO ${po.id}: Please send ${qty} x ${part.name} to Sri Sai Two Wheeler Works today.`, status: 'sent' });
    return { ok: true, po_id: po.id, supplier: part.supplier, qty, _summary: `${po.id}: ${qty} x ${part.name} → ${part.supplier}` };
  },

  get_day_summary() {
    const db = load();
    const today = new Date().toISOString().slice(0, 10);
    const inv = db.invoices.filter((i) => i.at.slice(0, 10) === today);
    return {
      date: today,
      revenue: inv.reduce((s, i) => s + i.total, 0),
      collected: inv.reduce((s, i) => s + i.paid, 0),
      invoices: inv.length,
      open_jobs: db.jobs.filter((j) => j.status !== 'closed').map((j) => ({ id: j.id, reg: j.reg, status: j.status, approval: j.approval })),
      udhaar_outstanding: db.customers.filter((c) => c.udhaar > 0).map((c) => ({ name: c.name, amount: c.udhaar })),
      low_stock: db.parts.filter((p) => p.stock <= p.reorder_level).map((p) => ({ part_id: p.id, name: p.name, stock: p.stock })),
      _summary: `Day summary: ₹${inv.reduce((s, i) => s + i.total, 0)} from ${inv.length} invoice(s)`,
    };
  },

  record_customer_feedback({ reg_number, rating, feedback_original, shareable_post, language }) {
    const db = load();
    const v = findVehicle(db, reg_number);
    const c = v ? db.customers.find((x) => x.id === v.customer_id) : null;
    const fb = { at: new Date().toISOString(), reg: normalizeReg(reg_number), customer: c?.name || 'Customer', rating, language, feedback_original, shareable_post };
    db.feedback.push(fb);
    return { ok: true, saved: true, share_card_ready: true, _summary: `Feedback ${'★'.repeat(Math.round(rating || 0))} from ${fb.customer}`, _share: fb };
  },
};

/** Execute a tool call. Never throws — errors go back to Gemini so it can recover in conversation. */
export async function executeTool(name, args = {}) {
  const t0 = performance.now();
  let result;
  try {
    const fn = handlers[name];
    if (!fn) throw new Error(`Unknown tool ${name}`);
    result = await fn(args || {});
  } catch (err) {
    result = { ok: false, error: err.message };
  }
  const ms = Math.round((performance.now() - t0) * 10) / 10;
  const summary = result._summary || (result.error ? `${name} failed: ${result.error}` : name);
  if (result.ok !== false) logEvent(name, summary, ms);
  save();
  return { result, ms, summary };
}

export function approveEstimate(jobId) {
  const db = load();
  const job = db.jobs.find((j) => j.id === jobId);
  if (!job || job.approval !== 'pending') return null;
  job.approval = 'approved';
  save();
  return job;
}
