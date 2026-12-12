// A discovery request can reach another catalog. Decline private contact,
// payment or authentication details before turning bare text into a product.
export function hasSensitiveShoppingText(input: string): boolean {
  const text = input.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '');
  return /^private input hidden$/i.test(text.trim())
    || /@|(?:\d[ .()-]*){10}|\b\d{3}-\d{2}-\d{4}\b/.test(text)
    || /\b(?:password|passcode|cvv2?|cvc2?|ssn|otp|one[ -]time code|bearer|api[ _-]?key|access[ _-]?token|client[ _-]?secret|card number|account number)\b/i.test(text)
    || /\b(?:token|secret|signature|session|authorization|pin)\s*[:=]|\b(?:sk|pk)_(?:test|live)_/i.test(text)
    || /\b(?:my (?:full name|name|address|email|phone)|billing address|shipping address|phone number)\b/i.test(text)
    || /\b(?:ship|deliver|mail|send)\s+(?:it\s+)?to\s+\d|\b\d{1,6}\s+(?:[\p{L}\d.-]+\s+){1,5}(?:st|street|road|rd|avenue|ave|lane|ln|blvd|boulevard|dr|drive|way)\b/iu.test(text);
}
