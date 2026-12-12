// A discovery request can reach another catalog. Reject the entire message
// before parsing or saving it when it carries contact, payment or health data.
const contact = [
  /@|(?:\d[ .()-]*){10}|\b\d{3}[-. ]\d{4}\b|\b\d{3}-\d{2}-\d{4}\b/,
  /(?:\bat\b|\[at\]|\(at\))\s*[\p{L}\d-]+\s*(?:\[dot\]|\(dot\)|\bdot\b)\s*[a-z]{2,}\b/iu,
  /\b(?:at|\[at\]|\(at\))\s+[\p{L}\d-]+\.(?:com|net|org|edu|gov|co|us|io|me)\b/iu,
  /\b(?:my (?:full name|name|address|e-?mail|phone|number)|(?:billing|shipping) (?:address|info(?:rmation)?|details)|phone number|(?:call|contact|e-?mail) me at|(?:live|living) at)\b/i,
  /\b(?:ship|deliver|mail|send)\s+(?:it\s+)?to\b|\bp\.?\s*o\.?\s*box\s+\d/i,
  /\b\d{1,6}[a-z]?\s+(?:[\p{L}\d.'-]+\s+){1,6}(?:st|street|road|rd|avenue|ave|lane|ln|blvd|boulevard|dr|drive|way|court|ct|place|pl|terrace|ter|parkway|pkwy|circle|cir|square|sq|trail|trl|highway|hwy|plaza|plz|loop|apt|apartment)\b/iu,
];

const privateFields = [
  /\b(?:password|passcode|cvv2?|cvc2?|ssn|otp|one[ -]time code|bearer|api[ _-]?key|access[ _-]?token|client[ _-]?secret|card number|account number|(?:credit|debit|stored|saved) card)\b/i,
  /\b(?:my pin|pin (?:is|code|number|\d+)|(?:verification|confirmation|security|login|authentication|auth|2fa) code|(?:use |enter )?(?:the )?code\s+\d{4,})\b/i,
  /\b(?:token|secret|signature|session|authorization|pin)\s*[:=]|\b(?:sk|pk)_(?:test|live)_/i,
  /\b(?:date of birth|birth ?date|dob|born on|(?:order|tracking|customer|member|patient)[ _-]?(?:id|number|no|ref(?:erence)?)|private input hidden)\b/i,
  /\b(?:patient|diagnosed with|my diagnosis|my condition|my prescription|i (?:have(?! (?:a )?budget (?:of )?(?:(?:USD|EUR|GBP|CAD|AUD) |[$€£])?\d+(?:\.\d{1,2})?(?:[.;!?]|$))|suffer from)|who has|my (?:eczema|psoriasis|diabetes|lupus|allergies|asthma))\b/i,
];

export function hasSensitiveShoppingText(input: string): boolean {
  const text = input.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ');
  // Decline URL escapes including nested encodings without decoding them into
  // a new search. A percentage such as "Niacinamide 10% + Zinc 1%" is fine.
  return /%[0-9a-f]{2}|https?:\/\/|\bwww\./i.test(text)
    || contact.some(pattern => pattern.test(text))
    || privateFields.some(pattern => pattern.test(text));
}
