// Credit, collections, reminders, bookings, goods inward and the customer-phone webhooks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

process.env.MECHMITRA_DB = path.join(os.tmpdir(), `mechmitra-biz-${process.pid}.json`);
const { reset, snapshot, istNow, load } = await import('../server/store.js');
const { executeTool, customerReply, customerPaid } = await import('../server/tools.js');
const { costOfUsage } = await import('../server/gemini-config.js');
const run = async (n, a) => (await executeTool(n, a)).result;

test('credit risk: a long-overdue late payer is high risk, a regular is low risk', async () => {
  reset();
  const imran = await run('check_credit_risk', { customer: 'Imran', requested_amount: 800 });
  assert.equal(imran.risk, 'high');
  assert.equal(imran.recommended_credit_limit, 0);
  assert.equal(imran.decision, 'ask_full_payment_or_clear_old_dues');

  const suresh = await run('check_credit_risk', { customer: 'TS 09 EK 4521', requested_amount: 500 });
  assert.equal(suresh.risk, 'low');
  assert.ok(suresh.recommended_credit_limit >= 500);
  assert.equal(suresh.decision, 'allow_credit');

  const nobody = await run('check_credit_risk', { customer: 'Rajinikanth' });
  assert.equal(nobody.ok, false);
});

test('collections: reminder carries a UPI link, paying it clears the ledger and raises an event', async () => {
  reset();
  const rem = await run('send_payment_reminder', { customer: 'Imran Khan', language: 'Hindi', message: 'इमरान भाई, ₹2450 बाकी है।' });
  assert.equal(rem.ok, true);
  assert.equal(rem.amount, 2450);
  const msg = load().outbox.find((m) => m.id === rem.message_id);
  assert.match(msg.attachment.url, /^upi:\/\/pay\?pa=.*&am=2450/);

  const ev = await customerPaid(rem.message_id);
  assert.match(ev, /\[EVENT\] UPI: Imran Khan paid ₹2450/);
  assert.equal(await customerPaid(rem.message_id), null, 'cannot pay twice');
  assert.equal(snapshot().metrics.udhaar_collected_today, 2450);
  assert.equal(snapshot().udhaar_book.find((u) => u.name === 'Imran Khan'), undefined);

  const part = await run('record_payment', { customer: 'Manjunath', amount: 200, mode: 'cash' });
  assert.equal(part.udhaar_remaining, 400);
});

test('service reminders: due list respects open jobs, bulk send is multilingual and counted', async () => {
  reset();
  await run('open_job_card', { reg_number: 'TS07GH1234', complaints: ['chain noise'] });
  const due = await run('get_service_due_list', {});
  const regs = due.due.map((d) => d.reg);
  assert.ok(regs.includes('MH12PQ5678') && regs.includes('KA05MN3344'));
  assert.ok(!regs.includes('TS07GH1234'), 'vehicle already in the garage is skipped');

  const sent = await run('send_service_reminders', { messages: [
    { reg_number: 'MH12PQ5678', language: 'Marathi', message: 'स्नेहा ताई, तुमच्या स्प्लेंडरची सर्विस बाकी आहे.' },
    { reg_number: 'KA05MN3344', language: 'Kannada', message: 'ಮಂಜುನಾಥ್ ಅವರೇ, ನಿಮ್ಮ ಆಕ್ಟಿವಾ ಸರ್ವಿಸ್ ಬಾಕಿ ಇದೆ.' },
  ] });
  assert.equal(sent.sent, 2);
  assert.equal(snapshot().metrics.reminders_sent_today, 2);
  const again = await run('get_service_due_list', {});
  assert.ok(!again.due.some((d) => d.reg === 'MH12PQ5678'), 'not reminded twice in a week');
});

test('booking: capacity is enforced and free slots are offered', async () => {
  reset();
  const d = new Date(Date.now() + 86400000);
  const tomorrow = istNow(d).slice(0, 10);
  const slot = `${tomorrow}T10:00`;
  const a = await run('book_appointment', { customer: 'Priya', slot, service: 'general service', confirmation_message: 'ப்ரியா அவர்களே, நாளை 10 மணிக்கு பதிவு.' });
  assert.equal(a.ok, true);
  assert.equal(a.confirmation_sent, true);
  await run('book_appointment', { customer: 'Anjali', slot, service: 'brake check' });
  const full = await run('book_appointment', { customer: 'Sneha', slot, service: 'oil change' });
  assert.equal(full.error, 'slot_full');
  assert.equal(full.free_slots[0], `${tomorrow}T11:00`);
  const past = await run('book_appointment', { customer: 'Sneha', slot: '2020-01-01T10:00', service: 'x' });
  assert.equal(past.ok, false);
  assert.equal(snapshot().metrics.bookings_upcoming, 2);
});

test('goods inward closes the purchase order and restocks', async () => {
  reset();
  const po = await run('reorder_part', { part_id: 'P010', quantity: 2 });
  const rx = await run('receive_stock', { part_id: 'P010' });
  assert.equal(rx.received, 2);
  assert.equal(rx.stock_now, 2);
  assert.equal(rx.po_closed, po.po_id);
});

test('customer phone: reject is reported, and cannot answer twice', async () => {
  reset();
  const job = await run('open_job_card', { reg_number: 'TN22CX7788', complaints: ['jerk at start'] });
  await run('add_labour', { job_id: job.job_id, description: 'clutch job', rate_key: 'clutch_job' });
  await run('send_customer_update', { job_id: job.job_id, kind: 'estimate', language: 'Tamil', message: 'மதிப்பீடு ₹354' });
  assert.match(customerReply(job.job_id, false), /REJECTED/);
  assert.equal(customerReply(job.job_id, true), null);
});

test('credit history updates on invoice: visits, spend and udhaar_since', async () => {
  reset();
  const job = await run('open_job_card', { reg_number: 'TS08JK9090', complaints: ['puncture'] });
  await run('add_labour', { job_id: job.job_id, description: 'puncture', rate_key: 'puncture' });
  await run('close_job_and_invoice', { job_id: job.job_id, payment_mode: 'udhaar', amount_paid: 0 });
  const c = load().customers.find((x) => x.name === 'Anjali Reddy');
  assert.equal(c.visits, 3);
  assert.ok(c.udhaar_since);
  assert.equal(c.udhaar, 94.4);
});

test('cost meter prices each modality from usageMetadata', () => {
  const usd = costOfUsage({
    promptTokenCount: 3000, promptTokensDetails: [{ modality: 'TEXT', tokenCount: 2000 }, { modality: 'AUDIO', tokenCount: 1000 }],
    responseTokenCount: 500, responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 500 }], thoughtsTokenCount: 100,
  });
  // 2000*0.5 + 1000*3 + 500*12 + 100*2 = 10200 per 1M
  assert.equal(+usd.toFixed(6), 0.0102);
});
