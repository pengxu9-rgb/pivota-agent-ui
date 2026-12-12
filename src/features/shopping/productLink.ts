// Identify links before intent extraction. This is a local disclosure only. It
// must never resolve an untrusted host, navigate, or infer purchase eligibility.
const linkStart = /https?:\/\/|\bwww\.|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?=[/?#])/i;

export function hasShoppingLink(input: string): boolean {
  return linkStart.test(input);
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
    if (Array.from(params.keys()).some(key => !/^(variant|utm_[a-z_]+|gclid|fbclid)$/.test(key))) return;
    const variants = params.getAll('variant');
    if (variants.length === 1 && /^[1-9]\d{0,19}$/.test(variants[0])) return variants[0];
  } catch {
    // Malformed URLs take the same safe path as unsupported ones.
  }
}

export function shoppingLinkReply(input: string): string {
  if (/\/agenpas\/p\/|\/checkouts?\b|[?#&](?:t|token|signature|secret|session)=/i.test(input)) {
    return 'This may be a private checkout link. Open it from the original message. No new order was started.';
  }
  const variant = publicVariant(input);
  const prefix = variant ? `Your link specifies variant ${variant}. ` : '';
  return prefix + 'I can’t verify this exact item or start AgenPaz checkout from this link yet. Check the selected option and price on the store page. No order was started.';
}
