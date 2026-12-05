// MechMitra data store — a small, file-persisted "garage DMS" (mock backend).
// In production this maps 1:1 onto Postgres / Firestore tables or a garage ERP API.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_FILE = process.env.MECHMITRA_DB || path.join(__dirname, '..', 'data', 'db.json');
const DATA_DIR = path.dirname(DB_FILE);

// Minutes a mechanic/owner spends on each task the manual way (paper job card,
// calling the customer, checking the rack, writing the bill). Field-observed
// estimates used for the live "time saved" counter; tune per pilot garage.
export const MANUAL_MINUTES = {
  open_job_card: 4,
  search_parts: 2,
  add_part_to_job: 1,
  add_labour: 0.5,
  send_customer_update: 3,
  close_job_and_invoice: 5,
  reorder_part: 4,
  get_day_summary: 10,
  lookup_vehicle: 2,
  record_customer_feedback: 2,
  check_credit_risk: 3,
  record_payment: 2,
  send_payment_reminder: 3,
  get_service_due_list: 6,
  send_service_reminders: 3, // per customer messaged (scaled in logEvent)
  book_appointment: 3,
  receive_stock: 3,
};

// Value of an hour of the owner's / mechanic's time, used to turn minutes saved into rupees.
export const HOURLY_VALUE_INR = Number(process.env.HOURLY_VALUE_INR || 150);

function seed() {
  const today = new Date();
  const daysAgo = (d) => new Date(today.getTime() - d * 86400000).toISOString();
  return {
    garage: {
      name: 'Sri Sai Two Wheeler Works',
      city: 'Hyderabad',
      owner: 'Ramesh',
      upi_id: 'srisaiworks@okaxis',
      labour_rates: { general_service: 350, oil_change_labour: 100, brake_job: 150, clutch_job: 300, chain_job: 150, electrical_check: 200, puncture: 80 },
    },
    customers: [
      // visits / lifetime_spend / late_payments / udhaar_since feed the credit-risk check.
      { id: 'C001', name: 'Suresh Kumar', phone: '+919849000111', language: 'Telugu', udhaar: 0, visits: 9, lifetime_spend: 11400, late_payments: 0, udhaar_since: null },
      { id: 'C002', name: 'Priya Venkatesan', phone: '+919840000222', language: 'Tamil', udhaar: 0, visits: 4, lifetime_spend: 5200, late_payments: 0, udhaar_since: null },
      { id: 'C003', name: 'Imran Khan', phone: '+919866000333', language: 'Hindi', udhaar: 2450, visits: 6, lifetime_spend: 8900, late_payments: 3, udhaar_since: daysAgo(74) },
      { id: 'C004', name: 'Anjali Reddy', phone: '+919912000444', language: 'English', udhaar: 0, visits: 2, lifetime_spend: 1900, late_payments: 0, udhaar_since: null },
      { id: 'C005', name: 'Manjunath Gowda', phone: '+919880000555', language: 'Kannada', udhaar: 600, visits: 11, lifetime_spend: 15800, late_payments: 1, udhaar_since: daysAgo(12) },
      { id: 'C006', name: 'Sneha Patil', phone: '+919822000666', language: 'Marathi', udhaar: 0, visits: 3, lifetime_spend: 3600, late_payments: 0, udhaar_since: null },
    ],
    vehicles: [
      { reg: 'TS09EK4521', customer_id: 'C001', model: 'Hero Splendor Plus', year: 2019, last_odometer_km: 31200, last_service: daysAgo(118) },
      { reg: 'TN22CX7788', customer_id: 'C002', model: 'Honda Activa 6G', year: 2021, last_odometer_km: 14850, last_service: daysAgo(95) },
      { reg: 'TS07GH1234', customer_id: 'C003', model: 'Bajaj Pulsar 150', year: 2018, last_odometer_km: 42010, last_service: daysAgo(160) },
      { reg: 'TS08JK9090', customer_id: 'C004', model: 'TVS Jupiter', year: 2022, last_odometer_km: 9100, last_service: daysAgo(70) },
      { reg: 'KA05MN3344', customer_id: 'C005', model: 'Honda Activa 6G', year: 2020, last_odometer_km: 22300, last_service: daysAgo(104) },
      { reg: 'MH12PQ5678', customer_id: 'C006', model: 'Hero Splendor Plus', year: 2023, last_odometer_km: 7400, last_service: daysAgo(131) },
    ],
    parts: [
      // id, name, aliases (incl. common shop-floor / Hinglish / Telugu-English terms), fits, price, stock, reorder level, supplier
      { id: 'P001', name: 'Engine Oil 10W30 1L', aliases: ['engine oil', 'oil', 'tel', 'mobil', 'oil packet', 'nune'], fits: ['all'], price: 380, stock: 18, reorder_level: 8, supplier: 'Balaji Auto Spares' },
      { id: 'P002', name: 'Engine Oil 10W30 800ml (scooter)', aliases: ['scooter oil', 'activa oil', 'jupiter oil'], fits: ['Honda Activa 6G', 'TVS Jupiter'], price: 320, stock: 10, reorder_level: 6, supplier: 'Balaji Auto Spares' },
      { id: 'P003', name: 'Oil Filter - Pulsar', aliases: ['oil filter', 'filter'], fits: ['Bajaj Pulsar 150'], price: 120, stock: 4, reorder_level: 3, supplier: 'Bajaj Genuine Parts' },
      { id: 'P004', name: 'Air Filter - Splendor', aliases: ['air filter', 'hawa filter', 'filter'], fits: ['Hero Splendor Plus'], price: 180, stock: 6, reorder_level: 3, supplier: 'Hero Genuine Parts' },
      { id: 'P005', name: 'Air Filter - Activa', aliases: ['air filter', 'filter'], fits: ['Honda Activa 6G'], price: 240, stock: 2, reorder_level: 3, supplier: 'Balaji Auto Spares' },
      { id: 'P006', name: 'Brake Shoe Set - Splendor', aliases: ['brake shoe', 'break shoe', 'brake', 'shoe', 'brek'], fits: ['Hero Splendor Plus'], price: 260, stock: 5, reorder_level: 3, supplier: 'Hero Genuine Parts' },
      { id: 'P007', name: 'Brake Shoe Set - Activa/Jupiter', aliases: ['brake shoe', 'break shoe', 'brake', 'shoe'], fits: ['Honda Activa 6G', 'TVS Jupiter'], price: 290, stock: 1, reorder_level: 3, supplier: 'Balaji Auto Spares' },
      { id: 'P008', name: 'Disc Brake Pad - Pulsar', aliases: ['brake pad', 'disc pad', 'pad', 'brake'], fits: ['Bajaj Pulsar 150'], price: 420, stock: 3, reorder_level: 2, supplier: 'Bajaj Genuine Parts' },
      { id: 'P009', name: 'Chain Sprocket Kit - Splendor', aliases: ['chain set', 'chain sprocket', 'chain kit', 'chain', 'sprocket'], fits: ['Hero Splendor Plus'], price: 950, stock: 2, reorder_level: 2, supplier: 'Rolon Distributors' },
      { id: 'P010', name: 'Chain Sprocket Kit - Pulsar', aliases: ['chain set', 'chain sprocket', 'chain kit', 'chain', 'sprocket'], fits: ['Bajaj Pulsar 150'], price: 1450, stock: 0, reorder_level: 1, supplier: 'Rolon Distributors' },
      { id: 'P011', name: 'Clutch Plate Set - Splendor', aliases: ['clutch plate', 'clutch', 'plate'], fits: ['Hero Splendor Plus'], price: 650, stock: 3, reorder_level: 2, supplier: 'Hero Genuine Parts' },
      { id: 'P012', name: 'Clutch Plate Set - Pulsar', aliases: ['clutch plate', 'clutch', 'plate'], fits: ['Bajaj Pulsar 150'], price: 890, stock: 2, reorder_level: 2, supplier: 'Bajaj Genuine Parts' },
      { id: 'P013', name: 'Spark Plug', aliases: ['spark plug', 'plug', 'sparking plug'], fits: ['all'], price: 110, stock: 25, reorder_level: 10, supplier: 'Balaji Auto Spares' },
      { id: 'P014', name: 'Clutch Cable - Splendor', aliases: ['clutch cable', 'clutch wire', 'cable', 'wire'], fits: ['Hero Splendor Plus'], price: 140, stock: 7, reorder_level: 3, supplier: 'Hero Genuine Parts' },
      { id: 'P015', name: 'Accelerator Cable - Activa', aliases: ['accelerator cable', 'accelerator wire', 'race wire', 'throttle cable', 'cable', 'wire'], fits: ['Honda Activa 6G'], price: 160, stock: 4, reorder_level: 2, supplier: 'Balaji Auto Spares' },
      { id: 'P016', name: 'Battery 12V 5Ah', aliases: ['battery', 'batt'], fits: ['all'], price: 1350, stock: 3, reorder_level: 2, supplier: 'Amaron Dealer Kukatpally' },
      { id: 'P017', name: 'Headlight Bulb 12V 35W', aliases: ['headlight bulb', 'bulb', 'head light', 'light'], fits: ['all'], price: 90, stock: 12, reorder_level: 5, supplier: 'Balaji Auto Spares' },
      { id: 'P018', name: 'Tube 2.75-18 (rear)', aliases: ['tube', 'rear tube', 'tyre tube', 'puncture'], fits: ['Hero Splendor Plus', 'Bajaj Pulsar 150'], price: 260, stock: 6, reorder_level: 3, supplier: 'MRF Dealer' },
      { id: 'P019', name: 'Drive Belt - Activa', aliases: ['belt', 'v belt', 'drive belt'], fits: ['Honda Activa 6G'], price: 720, stock: 1, reorder_level: 1, supplier: 'Balaji Auto Spares' },
      { id: 'P020', name: 'Coolant / Chain Lube Spray', aliases: ['chain lube', 'lube', 'spray', 'chain spray'], fits: ['all'], price: 210, stock: 8, reorder_level: 4, supplier: 'Balaji Auto Spares' },
    ],
    jobs: [],
    invoices: [],
    outbox: [],         // WhatsApp/SMS messages (mock gateway)
    purchase_orders: [],
    reminders: [],
    feedback: [],
    payments: [],       // udhaar collections (ledger credits)
    appointments: [],
    events: [],         // audit log of every voice-triggered action
    counters: { job: 1040, invoice: 5210, po: 310, appt: 70, pay: 900 },
    bay_capacity_per_hour: 2,
  };
}

let db = null;

export function load() {
  if (db) return db;
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (!db.appointments || !db.payments) throw new Error('old schema'); // re-seed demo data from older versions
  } catch {
    db = seed();
    save();
  }
  return db;
}

export function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

export function reset() {
  db = seed();
  save();
  return db;
}

export function nextId(kind, prefix) {
  db.counters[kind] += 1;
  return `${prefix}${db.counters[kind]}`;
}

/** Current date-time in India as 'YYYY-MM-DDTHH:MM' (appointments are stored in garage-local time). */
export function istNow(date = new Date()) {
  return date.toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }).replace(' ', 'T').slice(0, 16);
}

export function normalizeReg(reg) {
  return String(reg || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function logEvent(tool, summary, ms, units = 1) {
  const e = { at: new Date().toISOString(), tool, summary, ms, manual_minutes: (MANUAL_MINUTES[tool] ?? 1) * units };
  db.events.push(e);
  if (db.events.length > 500) db.events.shift();
  return e;
}

export function snapshot() {
  const d = load();
  const todayStr = new Date().toISOString().slice(0, 10);
  const todayInv = d.invoices.filter((i) => i.at.slice(0, 10) === todayStr);
  const todayEvents = d.events.filter((e) => e.at.slice(0, 10) === todayStr);
  const minutesSaved = Math.round(todayEvents.reduce((s, e) => s + (e.manual_minutes || 0), 0) * 10) / 10;
  const todayPay = d.payments.filter((p) => p.at.slice(0, 10) === todayStr);
  return {
    garage: d.garage,
    jobs: [...d.jobs.filter((j) => j.status !== 'closed'), ...d.jobs.filter((j) => j.status === 'closed').slice(-4)].reverse(),
    open_jobs: d.jobs.filter((j) => j.status !== 'closed').length,
    outbox: d.outbox.slice(-12).reverse(),
    purchase_orders: d.purchase_orders.slice(-5).reverse(),
    low_stock: d.parts.filter((p) => p.stock <= p.reorder_level).map((p) => ({ id: p.id, name: p.name, stock: p.stock, reorder_level: p.reorder_level })),
    appointments: d.appointments.filter((a) => a.slot >= istNow().slice(0, 10)).sort((a, b) => a.slot.localeCompare(b.slot)).slice(0, 8),
    udhaar_book: d.customers.filter((c) => c.udhaar > 0).map((c) => ({ name: c.name, amount: c.udhaar, since: c.udhaar_since })).sort((a, b) => b.amount - a.amount),
    feedback: d.feedback.slice(-3).reverse(),
    metrics: {
      voice_actions_today: todayEvents.length,
      minutes_saved_today: minutesSaved,
      value_saved_today: Math.round((minutesSaved / 60) * HOURLY_VALUE_INR),
      corrections_today: todayEvents.filter((e) => e.tool === 'remove_part_from_job').length,
      udhaar_collected_today: todayPay.reduce((s, p) => s + p.amount, 0),
      reminders_sent_today: d.outbox.filter((m) => m.at.slice(0, 10) === todayStr && /reminder/.test(m.kind)).length,
      bookings_upcoming: d.appointments.filter((a) => a.slot >= istNow() && a.status === 'booked').length,
      revenue_today: todayInv.reduce((s, i) => s + i.total, 0),
      parts_billed_today: todayInv.reduce((s, i) => s + i.parts_total, 0),
      invoices_today: todayInv.length,
      udhaar_outstanding: d.customers.reduce((s, c) => s + (c.udhaar || 0), 0),
      customer_msgs_today: d.outbox.filter((m) => m.at.slice(0, 10) === todayStr).length,
      customer_languages_today: [...new Set(d.outbox.filter((m) => m.at.slice(0, 10) === todayStr && m.kind !== 'purchase_order').map((m) => m.language).filter(Boolean))],
      jobs_today: d.jobs.filter((j) => j.opened_at.slice(0, 10) === todayStr).length,
    },
  };
}
