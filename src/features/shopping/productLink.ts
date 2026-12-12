// Identify links before intent extraction. This is a local disclosure only. It
// must never resolve an untrusted host, navigate, or infer purchase eligibility.
const linkStart = /https?:\/\/|\bwww\.|\b[a-z0-9-]{1,63}\.[a-z]{2,63}(?=(?::\d+)?[/?#])|\/products\/|[?&#]variant=/i;
// A buyer can copy just the path or fragment from a card. Keep these out of
// draft storage and future conversation context even without an origin.
const privateLink = /(?:^|[\/\s])agenpa[sz]\/p\/|\/checkouts?\b|(?:[?#&]|%23|%3f|%26)(?:t|token|signature|secret|session)(?:=|%3d)|\bv1\.[a-z0-9_-]+\.[a-z0-9_-]{43}(?![a-z0-9_-])/i;

export function hasShoppingLink(input: string): boolean {
  return linkStart.test(input) || privateLink.test(input);
}

export function shoppingHistoryText(input: string, role = 'user'): string {
  // Keep ordinary assistant citations, but redact private echoes in old history.
  if (privateLink.test(input)) return 'Private link hidden';
  return role === 'user' && hasShoppingLink(input) ? 'Shared a link' : input;
}

function publicVariant(input: string): string | undefined {
  const start = input.search(linkStart);
  if (start < 0) return;
  const [raw] = input.slice(start).split(/[\s<>"']/, 1);
  if (!/^https:\/\//i.test(raw) || hasShoppingLink(input.slice(start + raw.length))) return;
  const candidate = raw.replace(/[),.!\]]+$/, '');
  // Only repeat a single public numeric variant from a plain product URL.
  // Refuse private fields, redirects, path normalisation and ambiguous links.
  if (!/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/products\/[a-z0-9_-]+\/?\?[^#\\]+$/i.test(candidate)) return;
  try {
    const params = new URL(candidate).searchParams;
    if (Array.from(params.values()).some(value => !/^[a-z0-9 _.-]*$/i.test(value))) return;
    if (Array.from(params.keys()).some(key => !/^(variant|utm_[a-z_]+|gclid|fbclid)$/.test(key))) return;
    const variants = params.getAll('variant');
    if (variants.length === 1 && /^[1-9]\d{0,19}$/.test(variants[0])) return variants[0];
  } catch {
    // Malformed URLs take the same safe path as unsupported ones.
  }
}

export function shoppingLinkReply(input: string): string {
  if (privateLink.test(input)) {
    return 'This may be a private checkout link. Open it from the original message. No new order was started.';
  }
  const variant = publicVariant(input);
  const prefix = variant ? `Your link specifies variant ${variant}. ` : '';
  return prefix + 'I can’t verify this exact item or start AgenPaz checkout from this link yet. Check the selected option and price on the store page. No order was started.';
}
