import type { ProductResponse } from '@/lib/api';
import { productKey, type ShoppingBrief } from './model';

const measurements = /\b(\d+(?:\.\d+)?)\s*(fl(?:uid)?\.?\s*(?:oz|ounces?)|oz|ml|milliliters?|liters?|l|kg|g|grams?|ounces?)\b/gi;

function measure(value: string) {
  return Array.from(value.matchAll(measurements), ([, count, raw]) => {
    const unit = raw.toLowerCase().replace(/[.\s]/g, '').replace(/milliliters?/, 'ml')
      .replace(/liters?/, 'l').replace(/grams?/, 'g').replace(/ounces?/, 'oz').replace('fluid', 'fl');
    return { unit, count: Number(count) };
  });
}

export function sizeMatch(requested: string | undefined, evidence: string): 'match' | 'conflict' | 'unknown' {
  if (!requested || !evidence) return 'unknown';
  const [wanted] = measure(requested);
  if (wanted) {
    const seen = measure(evidence).filter(m => m.unit === wanted.unit);
    if (seen.some(m => m.count !== wanted.count)) return 'conflict';
    return seen.length ? 'match' : 'unknown';
  }
  const normalized = (s: string) => s.toLowerCase().replace(/\bsize\s+/, '').trim();
  const selected = normalized(evidence);
  if (normalized(requested) === selected) return 'match';
  const simple = /^(?:(?:us|uk|eu)\s+)?(?:\d+(?:\.\d+)?|xx?s|s|m|l|x{1,3}l|small|medium|large)$/;
  return simple.test(selected) && simple.test(normalized(requested)) ? 'conflict' : 'unknown';
}

export function listedSize(product: ProductResponse) {
  const variant = product.discoveryOffer?.variantTitle;
  const label = variant && !/^default title$/i.test(variant) ? variant : undefined;
  const fromTitle = product.title.match(measurements)?.find(m => !/^[45]G$/.test(m));
  return String(product.attributes?.size || label || fromTitle || '');
}

const tokens = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\bspf\s*(\d+)/g, 'spf $1')
  .match(/[\p{L}\p{N}]+/gu) || [];
const extras = new Set(['case', 'cover', 'holder', 'replacement', 'compatible', 'accessory', 'protector', 'refill', 'dupe', 'sample', 'bundle', 'mini', 'max', 'plus', 'pro', 'ultra', 'stick', 'body', 'lip', 'tinted']);

// Require the identifiers in a named request, including the SPF or model.
// Category searches keep the provider's relevance order when scores tie.
function relevance(product: ProductResponse, brief: ShoppingBrief) {
  const name = brief.intent.split(/\s+(?:for|with|without|from|like|in)\s+/i)[0];
  const wanted = new Set(tokens(name.replace(/^the\s+/i, '')));
  const title = tokens(product.title);
  const terms = new Set([...tokens(product.brand || ''), ...title]);
  const matched = [...wanted].filter(t => terms.has(t)).length;
  if (brief.namedProduct && (matched !== wanted.size || !matched ||
    title.some(t => extras.has(t) && !wanted.has(t)))) return -1;
  const spf = name.match(/\bspf\s*(\d+)\b/i)?.[1];
  if (spf && product.title.match(/\bspf\s*(\d+)\b/i)?.[1] !== spf) return -1;
  const exact = wanted.size > 0 && matched === wanted.size && title.every(t => wanted.has(t));
  return matched + (exact ? 1 : 0);
}

export function rankCandidates(products: ProductResponse[], brief: ShoppingBrief): ProductResponse[] {
  const seen = new Set<string>();
  const rank = { catalog: 0, shopify: 0 };
  const ranked = products.flatMap((product) => {
    const provider = product.discoveryOffer ? 'shopify' : 'catalog';
    const key = product.discoveryOffer ? JSON.stringify([provider,product.merchant_id,product.variant_id]) : productKey(product);
    const score = relevance(product, brief);
    if (score < 0 || seen.has(key)) return [];
    seen.add(key);
    const size = sizeMatch(brief.requestedSize, listedSize(product));
    return [{ product, score, position: rank[provider]++, size: size === 'match' ? 1 : size === 'conflict' ? -1 : 0 }];
  });
  return ranked.sort((a, b) => Number(b.product.in_stock) - Number(a.product.in_stock)
    || b.size - a.size || b.score - a.score || a.position - b.position).map(entry => entry.product);
}
