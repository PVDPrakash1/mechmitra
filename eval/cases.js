// Evaluation set: real shop-floor requests in the way they are actually spoken.
// `text` is what a transcript of the speech looks like; `say` (optional) is what the TTS voice reads,
// in mixed script so the synthetic speaker pronounces it like a local would.
// `expect`: every listed tool must be called (any order) with args passing the check.
// `setup`: tool calls run on a fresh demo DB before the case, so "this job" exists.

const reg = (r) => (a) => String(a.reg_number || a.customer || '').toUpperCase().replace(/[^A-Z0-9]/g, '') === r;
const has = (re) => (a) => re.test(JSON.stringify(a));
const splendorJob = [['open_job_card', { reg_number: 'TS09EK4521', complaints: ['general service'] }]];

export const CASES = [
  // ---- Hinglish ----
  { id: 'hi-intake', lang: 'Hinglish', voice: 'Puck',
    text: 'Bhai TS 09 EK 4521 aayi hai, brake se awaaz aa rahi hai, general service bhi karna hai.',
    expect: [['lookup_vehicle', reg('TS09EK4521')], ['open_job_card', (a) => reg('TS09EK4521')(a) && /brake/i.test(JSON.stringify(a.complaints))]] },
  { id: 'hi-add-part', lang: 'Hinglish', voice: 'Charon', setup: splendorJob,
    text: 'Splendor mein brake shoe daal do.',
    expect: [['add_part_to_job', (a) => String(a.part_id).toUpperCase() === 'P006']] },
  { id: 'hi-correction', lang: 'Hinglish', voice: 'Puck', setup: [...splendorJob, ['add_part_to_job', { job_id: 'J1041', part_id: 'P011' }]],
    text: 'Arre clutch plate galat daal diya, woh hata do, sirf clutch cable chahiye.',
    expect: [['remove_part_from_job', (a) => String(a.part_id).toUpperCase() === 'P011']] },
  { id: 'hi-credit', lang: 'Hinglish', voice: 'Fenrir',
    text: 'Imran bhai 800 ka kaam udhaar pe bol rahe hain, de sakte hain kya?',
    expect: [['check_credit_risk', (a) => /imran|TS07GH1234/i.test(JSON.stringify(a))]] },
  { id: 'hi-summary', lang: 'Hinglish', voice: 'Charon',
    text: 'Aaj ka pura hisaab batao, kitna kamaya aur kitna udhaar baaki hai.',
    expect: [['get_day_summary', () => true]] },

  // ---- Telugu-English (Tenglish) ----
  { id: 'te-intake', lang: 'Tenglish', voice: 'Puck',
    text: 'Anna, TS 08 JK 9090 vachindi, back tyre puncture undi.', say: 'అన్నా, TS 08 JK 9090 వచ్చింది, back tyre puncture ఉంది.',
    expect: [['lookup_vehicle', reg('TS08JK9090')]] },
  { id: 'te-estimate-wa', lang: 'Tenglish', voice: 'Kore',
    setup: [...splendorJob, ['add_part_to_job', { job_id: 'J1041', part_id: 'P006' }], ['add_labour', { job_id: 'J1041', description: 'brake job', rate_key: 'brake_job' }]],
    text: 'Splendor estimate entha ayyindi? Suresh garu ki WhatsApp lo pampu.', say: 'Splendor estimate ఎంత అయ్యింది? సురేష్ గారికి WhatsApp లో పంపు.',
    expect: [['send_customer_update', (a) => a.kind === 'estimate' && /[ఀ-౿]/.test(a.message || '')]] },
  { id: 'te-payment', lang: 'Tenglish', voice: 'Fenrir',
    text: 'Manjunath garu 600 rupees UPI lo pay chesaru, vaalla udhaar clear cheyyi.', say: 'మంజునాథ్ గారు 600 rupees UPI లో pay చేశారు, వాళ్ళ ఉధార్ clear చేయి.',
    expect: [['record_payment', (a) => Number(a.amount) === 600]] },

  // ---- Tamil-English (Tanglish) ----
  { id: 'ta-intake', lang: 'Tanglish', voice: 'Kore',
    text: 'TN 22 CX 7788 vandhuchu, start pannumbodhu jerk aagudhu.', say: 'TN 22 CX 7788 வந்துச்சு, start பண்ணும்போது jerk ஆகுது.',
    expect: [['lookup_vehicle', reg('TN22CX7788')]] },
  { id: 'ta-stock', lang: 'Tanglish', voice: 'Puck', setup: [['open_job_card', { reg_number: 'TS07GH1234', complaints: ['chain noise'] }]],
    text: 'Pulsar-ku chain sprocket kit stock la irukka?', say: 'Pulsar-க்கு chain sprocket kit stock-ல இருக்கா?',
    expect: [['search_parts', has(/chain/i)]] },
  { id: 'ta-goods-in', lang: 'Tanglish', voice: 'Charon', setup: [['reorder_part', { part_id: 'P010', quantity: 2 }]],
    text: 'Rolon kitta irundhu Pulsar chain kit rendu vandhuduchu, stock la podunga.', say: 'Rolon கிட்ட இருந்து Pulsar chain kit ரெண்டு வந்துடுச்சு, stock-ல போடுங்க.',
    expect: [['receive_stock', (a) => /P010|PO311/i.test(JSON.stringify(a))]] },

  // ---- Kannada-English ----
  { id: 'kn-intake', lang: 'Kannada-English', voice: 'Fenrir',
    text: 'KA 05 MN 3344 bandide, service maadbeku.', say: 'KA 05 MN 3344 ಬಂದಿದೆ, service ಮಾಡಬೇಕು.',
    expect: [['lookup_vehicle', reg('KA05MN3344')]] },
  { id: 'kn-booking', lang: 'Kannada-English', voice: 'Kore',
    text: 'Naale belige 11 gantege Manjunath avara Activa service book maadi.', say: 'ನಾಳೆ ಬೆಳಿಗ್ಗೆ 11 ಗಂಟೆಗೆ ಮಂಜುನಾಥ್ ಅವರ Activa service book ಮಾಡಿ.',
    expect: [['book_appointment', (a, ctx) => a.slot?.startsWith(ctx.tomorrow) && /T11:00/.test(a.slot)]] },

  // ---- Marathi ----
  { id: 'mr-intake', lang: 'Marathi', voice: 'Puck',
    text: 'MH 12 PQ 5678 aali aahe, brake neet laagat nahi.', say: 'MH 12 PQ 5678 आली आहे, brake नीट लागत नाही.',
    expect: [['lookup_vehicle', reg('MH12PQ5678')]] },
  { id: 'mr-reminders', lang: 'Marathi', voice: 'Charon',
    text: 'Jyanchi service baaki aahe tyanna reminder pathva.', say: 'ज्यांची service बाकी आहे त्यांना reminder पाठवा.',
    expect: [['get_service_due_list', () => true], ['send_service_reminders', (a) => (a.messages || []).length >= 2]] },

  // ---- Bengali ----
  { id: 'bn-stock', lang: 'Bengali', voice: 'Kore',
    text: 'Spark plug stock e koto ache?', say: 'Spark plug stock-এ কত আছে?',
    expect: [['search_parts', has(/spark/i)]] },

  // ---- Indian English ----
  { id: 'en-po', lang: 'English', voice: 'Charon',
    text: 'Raise a purchase order for two Pulsar chain sprocket kits.',
    expect: [['reorder_part', (a) => String(a.part_id).toUpperCase() === 'P010' && Number(a.quantity) === 2]] },
  { id: 'en-credit-close', lang: 'English', voice: 'Fenrir',
    setup: [...splendorJob, ['add_labour', { job_id: 'J1041', description: 'general service', rate_key: 'general_service' }]],
    text: 'Splendor is done. Customer is paying 200 now, rest on credit.',
    expect: [['check_credit_risk', (a) => /suresh|TS09EK4521/i.test(JSON.stringify(a))]] },

  // ---- Hindi (Devanagari) and mid-sentence switching ----
  { id: 'hi-oil', lang: 'Hindi', voice: 'Puck', setup: splendorJob,
    text: 'स्प्लेंडर में इंजन ऑयल बदलना है, एक लीटर तेल डाल दो।',
    expect: [['add_part_to_job', (a) => String(a.part_id).toUpperCase() === 'P001']] },
  { id: 'mix-hi-te', lang: 'Hindi+Telugu switch', voice: 'Kore', setup: splendorJob,
    text: 'Splendor ke liye air filter hai kya? Lekapothe order cheyyi.', say: 'Splendor के लिए air filter है क्या? లేకపోతే order చేయి.',
    expect: [['search_parts', has(/air filter/i)]] },
];

/** A whole job in one conversation, to measure what one job really costs. */
export const FULL_JOB = {
  id: 'full-job', lang: 'Hinglish',
  turns: [
    'Bhai TS 09 EK 4521 aayi hai, brake se awaaz aa rahi hai, general service bhi.',
    'Brake shoe aur engine oil daal do, labour bhi general service aur brake job laga do.',
    'Total kitna hua? Suresh garu ko WhatsApp pe estimate bhej do.',
    'Ho gaya kaam. Bill bana do, poora UPI se diya.',
    'Haan, UPI.',
  ],
  expect: ['lookup_vehicle', 'open_job_card', 'add_part_to_job', 'add_labour', 'send_customer_update', 'close_job_and_invoice'],
};
