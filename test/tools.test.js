// End-to-end test of the action layer (no Gemini needed): the same calls Gemini makes during a demo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

process.env.MECHMITRA_DB = path.join(os.tmpdir(), `mechmitra-test-${process.pid}.json`);
const { reset, snapshot } = await import('../server/store.js');
const { executeTool, functionDeclarations, approveEstimate } = await import('../server/tools.js');
const run = async (n, a) => (await executeTool(n, a)).result;

test('declarations are well formed and every tool has a handler', async () => {
  reset();
  for (const d of functionDeclarations) {
    assert.ok(d.name && d.description && d.parameters);
    const r = await executeTool(d.name, {});
    assert.ok(!/Unknown tool/.test(r.result.error || ''), d.name);
  }
});

test('full garage job: lookup → job → parts → labour → estimate → WhatsApp → invoice', async () => {
  reset();
  const v = await run('lookup_vehicle', { reg_number: 'ts 09 ek 4521' });
  assert.equal(v.found, true);
  assert.equal(v.owner.preferred_language, 'Telugu');

  const job = await run('open_job_card', { reg_number: 'TS09EK4521', complaints: ['brake noise', 'general service'], odometer_km: 33400 });
  assert.equal(job.ok, true);
  assert.equal(job.km_since_last_service, 2200);

  const s = await run('search_parts', { query: 'break shoe', vehicle_model: 'Hero Splendor Plus' });
  assert.equal(s.results[0].part_id, 'P006');
  assert.equal(s.results[0].fits_vehicle, true);

  const add = await run('add_part_to_job', { job_id: job.job_id, part_id: 'P006', quantity: 1 });
  assert.equal(add.ok, true);
  assert.equal(add.stock_left, 4);

  // Mechanic interrupts: "nahi nahi, clutch plate galat hai" → remove
  await run('add_part_to_job', { job_id: job.job_id, part_id: 'P011' });
  const rm = await run('remove_part_from_job', { job_id: job.job_id, part_id: 'P011' });
  assert.equal(rm.ok, true);

  await run('add_part_to_job', { job_id: job.job_id, part_id: 'P001' });
  await run('add_labour', { job_id: job.job_id, description: 'general service', rate_key: 'general_service' });
  await run('add_labour', { job_id: job.job_id, description: 'brake job', rate_key: 'brake_job' });

  const est = await run('get_job_estimate', { job_id: job.job_id });
  assert.equal(est.parts_total, 640);
  assert.equal(est.labour_total, 500);
  assert.equal(est.total, 1345.2);

  const msg = await run('send_customer_update', { job_id: job.job_id, kind: 'estimate', language: 'Telugu', message: 'సురేష్ గారు, మీ బండి అంచనా ₹1345. ఆమోదించాలా?' });
  assert.equal(msg.ok, true);
  assert.equal(approveEstimate(job.job_id).approval, 'approved');

  const inv = await run('close_job_and_invoice', { job_id: job.job_id, payment_mode: 'upi', amount_paid: 1000 });
  assert.equal(inv.ok, true);
  assert.equal(inv.balance_to_udhaar, 345.2);

  const snap = snapshot();
  assert.equal(snap.metrics.invoices_today, 1);
  assert.ok(snap.metrics.minutes_saved_today > 20);
});

test('out of stock is reported, reorder raises a PO', async () => {
  reset();
  const job = await run('open_job_card', { reg_number: 'TS07GH1234', complaints: ['chain noise'] });
  const add = await run('add_part_to_job', { job_id: job.job_id, part_id: 'P010' });
  assert.equal(add.ok, false);
  assert.equal(add.error, 'insufficient_stock');
  const po = await run('reorder_part', { part_id: 'P010', quantity: 2 });
  assert.equal(po.ok, true);
  assert.equal(po.supplier, 'Rolon Distributors');
});

test('mis-heard registration still resolves by state code + last 4 digits', async () => {
  reset();
  const v = await run('lookup_vehicle', { reg_number: 'TS09EG4521' });
  assert.equal(v.found, true);
  assert.equal(v.reg, 'TS09EK4521');
});
