// Claim guard: catches the agent SAYING an action is done when no tool actually did it.
// The eval showed this happens under noise ("J1041 mein daal diya" after only search_parts),
// so the bridge checks every spoken reply against the tools that succeeded in that turn.
// Past-tense / completed forms only: "bhej raha hoon" (sending) is a promise, not a claim.

export const CLAIMS = {
  add: {
    what: 'added a part or labour to the bill',
    tools: ['add_part_to_job', 'add_labour'],
    re: /\b(daal|dal|jod|jodh|add|laga)\s?(diya|di|diye|dia)\b|\b(added|have added)\b|petta(nu|nu)|pettesa|vesa(nu|anu)|jodinch|జోడించా|వేశా|பெட்டேன்|சேர்த்துட்ட|சேர்த்தேன்|போட்டுட்ட|ಸೇರಿಸಿದ್ದೇನೆ|ಹಾಕಿದ್ದೇನೆ|डाल दिया|जोड़ दिया|जोड़ा है/i,
  },
  send: {
    what: 'sent a message or order',
    tools: ['send_customer_update', 'send_payment_reminder', 'send_service_reminders', 'reorder_part', 'book_appointment'],
    re: /\b(bhej|bhejh|bhij)\s?(diya|di|diye|dia)\b|\b(sent|have sent|message gaya|chala gaya)\b|pampicha|pampanu|pampesa|pampinchanu|పంపాను|పంపించా|అనుపి|அனுப்பிட்ட|அனுப்பினேன்|அனுப்பியாச்சு|ಕಳುಹಿಸಿದ್ದೇನೆ|ಕಳಿಸಿದ್ದೇನೆ|भेज दिया|पाठवल/i,
  },
  book: {
    what: 'booked a slot',
    tools: ['book_appointment'],
    re: /\bbook\s?(ho gay|ho gai|kar di|kar diya|kiya|chesa|chesanu|maadide|pannit)|\b(booked)\b|बुक (हो गया|कर दिया)|బుక్ చేశా|புக் பண்ணிட்ட|ಬುಕ್ ಮಾಡಿದ್ದೇನೆ/i,
  },
  remove: {
    what: 'removed a part',
    tools: ['remove_part_from_job'],
    re: /\bhata\s?(diya|di|diye|dia)\b|\b(removed)\b|teesesa|teesanu|తీసేశా|நீக்கிட்ட|எடுத்துட்ட|ತೆಗೆದಿದ್ದೇನೆ|हटा दिया/i,
  },
  bill: {
    what: 'made the bill / closed the job',
    tools: ['close_job_and_invoice'],
    re: /\bbill\s?(ban gaya|bana diya|bana di|ready ho gaya|chesa|chesanu|pottachu)|\binvoice (created|generated|ban gaya)|बिल बन गया|बिल बना दिया|బిల్లు చేశా|பில் போட்டுட்ட|ಬಿಲ್ ಮಾಡಿದ್ದೇನೆ/i,
  },
};

/** Categories the agent claimed as done that no successful tool in `tools` backs up. */
export function unbackedClaims(agentText, tools) {
  const done = new Set(tools);
  return Object.entries(CLAIMS)
    .filter(([, c]) => c.re.test(agentText || '') && !c.tools.some((t) => done.has(t)))
    .map(([k]) => k);
}

export function correctionEvent(kinds) {
  const what = kinds.map((k) => CLAIMS[k].what).join(' and ');
  const tools = [...new Set(kinds.flatMap((k) => CLAIMS[k].tools))].join(' / ');
  return `[EVENT] SELF-CHECK from the garage system: you told the mechanic you ${what}, but no ${tools} call succeeded for it. Nothing was saved. If the mechanic asked for it, do it now with the tool and then confirm. If not, say in one short sentence that it is not done yet.`;
}
