// Function tools exposed to Gemini Live. Each tool is a real action on the
// garage backend (store.js). Gemini decides WHEN to call them from natural,
// code-switched speech; these handlers do the deterministic work.
import { Type } from '@google/genai';
import { load, save, nextId, normalizeReg, logEvent, istNow } from './store.js';

const S = (description) => ({ type: Type.STRING, description });
const N = (description) => ({ type: Type.NUMBER, description });
const CUSTOMER = S('Vehicle registration number OR customer name (e.g. "TS07GH1234" or "Imran")');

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
  {
    name: 'check_credit_risk',
    description: 'Before giving a customer work on udhaar (credit), check their credit risk from the garage ledger: pending udhaar, how long it is pending, late payments, visits and lifetime spend. Returns a risk level, a recommended credit limit and reasons.',
    parameters: { type: Type.OBJECT, properties: { customer: CUSTOMER, requested_amount: N('Amount the customer wants on credit now, if known') }, required: ['customer'] },
  },
  {
    name: 'record_payment',
    description: 'Record money received from a customer against their pending udhaar (credit) balance.',
    parameters: {
      type: Type.OBJECT,
      properties: { customer: CUSTOMER, amount: N('Amount received in rupees'), mode: { type: Type.STRING, enum: ['cash', 'upi'], description: 'How they paid' } },
      required: ['customer', 'amount', 'mode'],
    },
  },
  {
    name: 'send_payment_reminder',
    description: 'Send a polite WhatsApp reminder about pending udhaar, written by you in the customer\'s preferred language and native script. A UPI payment link for the pending amount is attached automatically.',
    parameters: {
      type: Type.OBJECT,
      properties: { customer: CUSTOMER, language: S('Language the message is written in'), message: S('Short, respectful reminder in the customer\'s language and native script, mentioning the amount') },
      required: ['customer', 'language', 'message'],
    },
  },
  {
    name: 'get_service_due_list',
    description: 'List customers whose vehicle is overdue for periodic service (more than 90 days) and who have not been reminded recently, with their preferred language. Use before send_service_reminders.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'send_service_reminders',
    description: 'Send personalised service-due WhatsApp reminders to several customers at once. Write EACH message yourself in that customer\'s preferred language and native script, mentioning their vehicle and inviting them to book.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        messages: {
          type: Type.ARRAY,
          description: 'One entry per customer from get_service_due_list',
          items: { type: Type.OBJECT, properties: { reg_number: S('Vehicle registration'), language: S('Language of this message'), message: S('The reminder text in that language and script') }, required: ['reg_number', 'language', 'message'] },
        },
      },
      required: ['messages'],
    },
  },
  {
    name: 'book_appointment',
    description: 'Book a service slot for a customer (walk-in call, WhatsApp, or a reminder reply). Checks bay capacity; if the slot is full, returns the nearest free slots to offer instead. Optionally sends a WhatsApp confirmation in the customer\'s language.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        customer: CUSTOMER,
        slot: S('Slot start in garage local time as YYYY-MM-DDTHH:MM (24h), resolved from what was said, e.g. "kal subah 10 baje" → tomorrow 10:00'),
        service: S('Work requested in short English, e.g. "general service", "brake check"'),
        phone: S('Mobile number if this is a new customer'),
        confirmation_message: S('Optional short WhatsApp confirmation in the customer\'s language and script'),
      },
      required: ['customer', 'slot', 'service'],
    },
  },
  {
    name: 'receive_stock',
    description: 'Record parts received from a supplier (goods inward). Increases stock and closes the matching purchase order.',
    parameters: { type: Type.OBJECT, properties: { part_id: S('Part id, e.g. P010'), po_id: S('Purchase order id if mentioned, e.g. PO311'), quantity: N('Quantity received; defaults to the PO quantity') } },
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

/** Find a customer by registration number or (part of) their name. */
function findCustomer(db, q) {
  const v = findVehicle(db, q);
  if (v) return { c: db.customers.find((x) => x.id === v.customer_id), v };
  const name = String(q || '').toLowerCase().replace(/\b(garu|ji|bhai|anna|sir|madam)\b/g, '').trim();
  if (!name) return {};
  const hits = db.customers.filter((c) => c.name.toLowerCase().includes(name) || c.name.toLowerCase().split(' ').some((w) => w.length > 2 && name.split(/\s+/).includes(w)));
  if (hits.length !== 1) return { ambiguous: hits.map((c) => c.name) };
  const c = hits[0];
  return { c, v: db.vehicles.find((x) => x.customer_id === c.id) };
}

const daysSince = (iso) => (iso ? Math.round((Date.now() - new Date(iso).getTime()) / 86400000) : 0);
const upiLink = (garage, amount, note) => `upi://pay?pa=${garage.upi_id}&pn=${encodeURIComponent(garage.name)}&am=${amount}&tn=${encodeURIComponent(note)}`;

function notFound(db, q, found) {
  return { ok: false, error: found.ambiguous?.length ? `Several customers match "${q}": ${found.ambiguous.join(', ')}. Ask which one.` : `No customer or vehicle matches "${q}".` };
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
    if (kind === 'ready') attachment = { type: 'upi_link', amount: t.total, url: upiLink(db.garage, t.total, job.id) };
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
    if (balance > 0 && !c.udhaar_since) c.udhaar_since = new Date().toISOString();
    c.visits = (c.visits || 0) + 1;
    c.lifetime_spend = rupees((c.lifetime_spend || 0) + total);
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
    db.outbox.push({ id: `M${db.outbox.length + 1}`, at: po.at, to: part.supplier, to_name: part.supplier, channel: 'whatsapp', kind: 'purchase_order', language: 'English', text: `PO ${po.id}: Please send ${qty} x ${part.name} to ${db.garage.name} today.`, status: 'sent' });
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
      udhaar_collected: db.payments.filter((p) => p.at.slice(0, 10) === today).reduce((s, p) => s + p.amount, 0),
      appointments_today: db.appointments.filter((a) => a.slot.slice(0, 10) === istNow().slice(0, 10)).map((a) => ({ time: a.slot.slice(11), customer: a.customer_name, service: a.service })),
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
  check_credit_risk({ customer, requested_amount }) {
    const db = load();
    const found = findCustomer(db, customer);
    if (!found.c) return notFound(db, customer, found);
    const c = found.c;
    const outstanding = c.udhaar || 0;
    const daysOut = c.udhaar ? daysSince(c.udhaar_since) : 0;
    const req = Math.max(0, requested_amount || 0);
    const reasons = [];
    let score = 70;
    score += Math.min(15, (c.visits || 0) * 1.5); reasons.push(`${c.visits || 0} past visits, lifetime spend ₹${c.lifetime_spend || 0}`);
    score += Math.min(10, (c.lifetime_spend || 0) / 2000);
    if (c.late_payments) { score -= c.late_payments * 12; reasons.push(`${c.late_payments} late payment(s) before`); }
    if (outstanding) {
      score -= Math.min(25, outstanding / 150);
      score -= daysOut > 60 ? 25 : daysOut > 30 ? 12 : 0;
      reasons.push(`₹${outstanding} udhaar pending for ${daysOut} days`);
    } else reasons.push('no pending udhaar');
    score = Math.max(0, Math.min(100, Math.round(score)));
    const risk = score >= 65 ? 'low' : score >= 40 ? 'medium' : 'high';
    const ceiling = Math.min(3000, (c.lifetime_spend || 0) * 0.15 + (c.visits || 0) * 100);
    const limit = risk === 'high' ? 0 : Math.max(0, Math.floor((ceiling * (risk === 'medium' ? 0.5 : 1) - outstanding) / 50) * 50);
    const decision = !req ? null : req <= limit ? 'allow_credit' : limit > 0 ? 'allow_partial_credit_rest_cash' : 'ask_full_payment_or_clear_old_dues';
    return {
      ok: true, customer: c.name, preferred_language: c.language, risk, score, outstanding_udhaar: outstanding, days_pending: daysOut,
      recommended_credit_limit: limit, requested_amount: req || null, decision, reasons,
      _summary: `${c.name}: ${risk} risk (${score}/100) · limit ₹${limit}`,
    };
  },

  record_payment({ customer, amount, mode }) {
    const db = load();
    const found = findCustomer(db, customer);
    if (!found.c) return notFound(db, customer, found);
    const c = found.c;
    const amt = rupees(Math.max(0, Number(amount) || 0));
    if (!amt) return { ok: false, error: 'Amount must be more than zero' };
    const before = c.udhaar || 0;
    c.udhaar = rupees(Math.max(0, before - amt));
    if (!c.udhaar) c.udhaar_since = null;
    const pay = { id: nextId('pay', 'RC'), at: new Date().toISOString(), customer_id: c.id, name: c.name, amount: amt, mode: mode || 'cash' };
    db.payments.push(pay);
    return { ok: true, receipt_id: pay.id, customer: c.name, received: amt, udhaar_before: before, udhaar_remaining: c.udhaar, advance: rupees(Math.max(0, amt - before)), _summary: `${pay.id}: ₹${amt} from ${c.name} (${mode}) · udhaar left ₹${c.udhaar}` };
  },

  send_payment_reminder({ customer, language, message }) {
    const db = load();
    const found = findCustomer(db, customer);
    if (!found.c) return notFound(db, customer, found);
    const c = found.c;
    if (!c.udhaar) return { ok: false, error: `${c.name} has no pending udhaar` };
    const msg = { id: `M${db.outbox.length + 1}`, at: new Date().toISOString(), to: c.phone, to_name: c.name, customer_id: c.id, channel: 'whatsapp', kind: 'udhaar_reminder', language: language || c.language, text: message, attachment: { type: 'upi_link', amount: c.udhaar, url: upiLink(db.garage, c.udhaar, 'udhaar') }, status: 'sent' };
    db.outbox.push(msg);
    return { ok: true, message_id: msg.id, delivered_to: `${c.name} (${c.phone})`, amount: c.udhaar, _summary: `Udhaar reminder → ${c.name} ₹${c.udhaar} [${msg.language}]` };
  },

  get_service_due_list() {
    const db = load();
    const recent = (reg) => db.outbox.some((m) => m.kind === 'service_reminder' && m.reg === reg && daysSince(m.at) < 7);
    const due = db.vehicles
      .filter((v) => daysSince(v.last_service) > 90 && !db.jobs.some((j) => j.reg === v.reg && j.status !== 'closed') && !recent(v.reg))
      .map((v) => { const c = db.customers.find((x) => x.id === v.customer_id); return { reg: v.reg, model: v.model, owner: c.name, preferred_language: c.language, days_since_service: daysSince(v.last_service) }; })
      .sort((a, b) => b.days_since_service - a.days_since_service);
    return { ok: true, count: due.length, due, _summary: `${due.length} vehicle(s) due for service` };
  },

  send_service_reminders({ messages }) {
    const db = load();
    const sent = [], failed = [];
    for (const m of messages || []) {
      const v = findVehicle(db, m.reg_number);
      if (!v || !m.message) { failed.push(m.reg_number); continue; }
      const c = db.customers.find((x) => x.id === v.customer_id);
      db.outbox.push({ id: `M${db.outbox.length + 1}`, at: new Date().toISOString(), to: c.phone, to_name: c.name, customer_id: c.id, reg: v.reg, channel: 'whatsapp', kind: 'service_reminder', language: m.language || c.language, text: m.message, status: 'sent' });
      db.reminders.push({ reg: v.reg, customer_id: c.id, due: istNow().slice(0, 10), language: m.language || c.language, reason: 'service overdue', sent_at: new Date().toISOString() });
      sent.push(`${c.name} (${m.language || c.language})`);
    }
    return { ok: sent.length > 0, sent: sent.length, to: sent, failed, _units: sent.length, _summary: `Service reminders → ${sent.join(', ') || 'none'}` };
  },

  book_appointment({ customer, slot, service, phone, confirmation_message }) {
    const db = load();
    const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}):(\d{2})/.exec(String(slot || ''));
    if (!m) return { ok: false, error: 'slot must be YYYY-MM-DDTHH:MM in garage local time', now: istNow() };
    const hour = Number(m[2]);
    const at = `${m[1]}T${String(hour).padStart(2, '0')}:${m[3]}`;
    if (at < istNow()) return { ok: false, error: 'That time has already passed', now: istNow() };
    if (hour < 9 || hour >= 20) return { ok: false, error: 'Garage is open 09:00 to 20:00', now: istNow() };
    const found = findCustomer(db, customer);
    const c = found.c;
    const cap = db.bay_capacity_per_hour || 2;
    const inHour = (s) => db.appointments.filter((a) => a.status === 'booked' && a.slot.slice(0, 13) === s.slice(0, 13)).length;
    if (inHour(at) >= cap) {
      const free = [];
      for (let d = 0; d < 3 && free.length < 3; d++) {
        const day = new Date(`${m[1]}T00:00:00+05:30`); day.setDate(day.getDate() + d);
        const ds = istNow(day).slice(0, 10);
        for (let h = d === 0 ? hour + 1 : 9; h < 20 && free.length < 3; h++) {
          const s = `${ds}T${String(h).padStart(2, '0')}:00`;
          if (s > istNow() && inHour(s) < cap) free.push(s);
        }
      }
      return { ok: false, error: 'slot_full', requested: at, free_slots: free, hint: 'Offer one of the free slots.' };
    }
    const appt = {
      id: nextId('appt', 'B'), slot: at, service, status: 'booked', created_at: new Date().toISOString(),
      customer_id: c?.id || null, customer_name: c?.name || String(customer), phone: c?.phone || phone || '', reg: found.v?.reg || null, model: found.v?.model || null, language: c?.language || null,
    };
    db.appointments.push(appt);
    if (confirmation_message && appt.phone) {
      db.outbox.push({ id: `M${db.outbox.length + 1}`, at: new Date().toISOString(), to: appt.phone, to_name: appt.customer_name, customer_id: appt.customer_id, channel: 'whatsapp', kind: 'booking', language: appt.language || 'English', text: confirmation_message, status: 'sent' });
    }
    const sameDay = db.appointments.filter((a) => a.status === 'booked' && a.slot.slice(0, 10) === m[1]).length;
    return { ok: true, booking_id: appt.id, slot: at, customer: appt.customer_name, known_customer: !!c, customer_language: appt.language, bookings_that_day: sameDay, confirmation_sent: !!(confirmation_message && appt.phone), _summary: `${appt.id}: ${appt.customer_name} · ${service} · ${at.replace('T', ' ')}` };
  },

  receive_stock({ part_id, po_id, quantity }) {
    const db = load();
    let po = po_id ? db.purchase_orders.find((p) => p.id === String(po_id).toUpperCase().replace(/\s/g, '')) : null;
    if (!po && part_id) po = [...db.purchase_orders].reverse().find((p) => p.part_id === String(part_id).toUpperCase() && p.status === 'sent');
    const pid = po?.part_id || String(part_id || '').toUpperCase();
    const part = db.parts.find((p) => p.id === pid);
    if (!part) return { ok: false, error: 'Tell me which part (part_id) or purchase order (po_id) arrived', open_pos: db.purchase_orders.filter((p) => p.status === 'sent').map((p) => `${p.id}: ${p.qty} x ${p.part}`) };
    const qty = Math.max(1, Math.round(quantity || po?.qty || 1));
    part.stock += qty;
    if (po) { po.status = 'received'; po.received_at = new Date().toISOString(); po.received_qty = qty; }
    return { ok: true, part: part.name, received: qty, stock_now: part.stock, po_closed: po?.id || null, _summary: `Received ${qty} x ${part.name}${po ? ` (${po.id})` : ''} · stock ${part.stock}` };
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
  if (result.ok !== false) logEvent(name, summary, ms, result._units ?? 1);
  save();
  return { result, ms, summary };
}

// ---- Customer side (mock WhatsApp webhooks). Each returns an [EVENT] line for the voice agent, or null. ----

export function approveEstimate(jobId, approved = true) {
  const db = load();
  const job = db.jobs.find((j) => j.id === String(jobId).toUpperCase());
  if (!job || job.approval !== 'pending') return null;
  job.approval = approved ? 'approved' : 'rejected';
  save();
  return job;
}

export function customerReply(jobId, approved) {
  const job = approveEstimate(jobId, approved);
  if (!job) return null;
  return approved
    ? `[EVENT] WhatsApp: ${job.customer_name} replied "OK, go ahead" and APPROVED the estimate for job ${job.id} (${job.reg}).`
    : `[EVENT] WhatsApp: ${job.customer_name} REJECTED the estimate for job ${job.id} (${job.reg}) and wants a call before any extra work. Tell the mechanic and suggest calling them.`;
}

/** Customer tapped a UPI link: either a "vehicle ready" bill or an udhaar reminder. */
export async function customerPaid(messageId) {
  const db = load();
  const msg = db.outbox.find((m) => m.id === messageId);
  if (!msg || msg.attachment?.type !== 'upi_link' || msg.paid) return null;
  msg.paid = true;
  const amount = msg.attachment.amount;
  if (msg.kind === 'udhaar_reminder') {
    const c = db.customers.find((x) => x.id === msg.customer_id);
    const { result } = await executeTool('record_payment', { customer: c.name, amount, mode: 'upi' });
    return `[EVENT] UPI: ${c.name} paid ₹${amount} against udhaar (receipt ${result.receipt_id}). Remaining udhaar ₹${result.udhaar_remaining}. Already recorded; just announce it.`;
  }
  const job = db.jobs.find((j) => j.id === msg.job_id);
  if (job) job.upi_paid = amount;
  save();
  return `[EVENT] UPI: ${msg.to_name} paid ₹${amount} for job ${msg.job_id} via the UPI link. Ask the mechanic if you should close the job and make the bill as paid by UPI.`;
}
