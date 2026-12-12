import { hasSensitiveShoppingText } from './sensitiveShoppingText';

// Identify links before intent extraction. This is a local disclosure only. It
// must never resolve an untrusted host, navigate, or infer purchase eligibility.

// A bare host (no scheme, no www.) only counts as a link when its last label is
// one of these TLDs and a path, port or real query follows it. Prose such as
// "Do you carry Dr.Jart?" or "Ok.Next?" must still reach product search.
const tlds = [
  'com', 'net', 'org', 'edu', 'gov', 'info', 'biz', 'shop', 'store', 'online', 'site', 'app', 'dev', 'ai', 'io', 'co', 'me',
  'tv', 'cc', 'xyz', 'beauty', 'eu', 'asia', 'us', 'ca', 'uk', 'au', 'nz', 'ie', 'de', 'fr', 'it', 'es', 'nl', 'be', 'ch',
  'at', 'se', 'no', 'dk', 'fi', 'pl', 'pt', 'br', 'mx', 'jp', 'kr', 'cn', 'hk', 'tw', 'sg', 'my', 'th', 'vn', 'ph', 'in',
  'example', 'test', 'localhost',
].join('|');
const bareHost = `\\b(?:[a-z0-9-]{1,63}\\.)+(?:${tlds})(?=:\\d+|\\/|[?#][^\\s?#])`;
const linkStart = new RegExp(`https?:\\/\\/|\\bwww\\.|${bareHost}|\\/products\\/|[?&#]variant=`, 'i');
// A buyer can copy just the path or fragment from a card. Keep these out of
// draft storage and future conversation context even without an origin.
const privateLink = /(?:^|[\/\s])agenpa[sz]\/p\/|\/checkouts?\b|(?:[?#&]|%23|%3f|%26)(?:t|token|signature|secret|session)(?:=|%3d)|\bv1\.[a-z0-9_-]+\.[a-z0-9_-]{43}(?![a-z0-9_-])/i;

// What history stores in place of a user's link. Retrying a request saved this
// way must reach the link reply again, never a product search for the words.
export const SHARED_LINK_TEXT = 'Shared a link';
export const PRIVATE_LINK_TEXT = 'Private link hidden';
const PRIVATE_LINK_INLINE = '[private link hidden]';
const cleanedLinkText = new Set([SHARED_LINK_TEXT, PRIVATE_LINK_TEXT].map(text => text.toLowerCase()));

export function hasShoppingLink(input: string): boolean {
  return linkStart.test(input) || privateLink.test(input) || cleanedLinkText.has(input.trim().toLowerCase());
}

// Replace only the whitespace-delimited pieces that carry a private link, and
// keep trailing sentence punctuation so the rest of the message reads normally.
function redactPrivateLinks(input: string): string {
  return input.replace(/\S+/g, piece => {
    if (!privateLink.test(piece)) return piece;
    const [, trailing] = /([).,!?;:\]]*)$/.exec(piece)!;
    return PRIVATE_LINK_INLINE + trailing;
  });
}

export function shoppingHistoryText(input: string, role = 'user'): string {
  // A user turn that held a link is replaced whole; it is never searched again.
  if (role === 'user') {
    if (cleanedLinkText.has(input.trim().toLowerCase())) return input.trim();
    if (privateLink.test(input)) return PRIVATE_LINK_TEXT;
    if (hasShoppingLink(input)) return SHARED_LINK_TEXT;
    return hasSensitiveShoppingText(input) ? 'Private input hidden' : input;
  }
  // Keep ordinary assistant citations, and redact only private echoes in old history.
  return privateLink.test(input) ? redactPrivateLinks(input) : input;
}

function publicProduct(input: string): { variant?: string } | undefined {
  const start = input.search(linkStart);
  if (start < 0) return;
  const [raw] = input.slice(start).split(/[\s<>"']/, 1);
  if (!/^https:\/\//i.test(raw) || hasShoppingLink(input.slice(start + raw.length))) return;
  const candidate = raw.replace(/[),.!\]]+$/, '');
  // Only repeat a single public numeric variant from a plain product URL.
  // Refuse private fields, redirects, path normalisation and ambiguous links.
  if (!/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/products\/[a-z0-9_-]+\/?(?:\?[^#\\]+)?$/i.test(candidate)) return;
  try {
    const params = new URL(candidate).searchParams;
    if (Array.from(params.values()).some(value => !/^[a-z0-9 _.-]*$/i.test(value))) return;
    if (Array.from(params.keys()).some(key => !/^(variant|utm_[a-z_]+|gclid|fbclid)$/.test(key))) return;
    const variants = params.getAll('variant');
    if (!variants.length) return {};
    if (variants.length === 1 && /^[1-9]\d{0,19}$/.test(variants[0])) return { variant: variants[0] };
  } catch {
    // Malformed URLs take the same safe path as unsupported ones.
  }
}

// Only an unambiguous public product request can produce a request count.
// Private/checkout links, stored placeholders and malformed input stay local.
export function publicProductRequest(input: string): boolean {
  return !privateLink.test(input) && Boolean(publicProduct(input));
}

export function shoppingLinkReply(input: string): string {
  if (privateLink.test(input) || input.trim().toLowerCase() === PRIVATE_LINK_TEXT.toLowerCase()) {
    return 'This may be a private checkout link. Open it from the original message. No new order was started.';
  }
  const variant = publicProduct(input)?.variant;
  const prefix = variant ? `Your link specifies variant ${variant}. ` : '';
  return prefix + 'I can’t verify this exact item or start AgenPaz checkout from this link yet. Check the selected option and price on the store page. No order was started.';
}
