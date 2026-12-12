import type { ProductResponse } from '@/lib/api';
import { resolveBuyerMarket } from '@/lib/buyerMarket';
import { hasShoppingLink } from './productLink';
import { hasSensitiveShoppingText } from './sensitiveShoppingText';

const text = (value: unknown, limit = 1024): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= limit;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export function liveDiscoveryResult(product: ProductResponse, now = Date.now()) {
  return !product.discoveryOffer ||
    (product.discoveryOffer.expiresAt > now && resolveBuyerMarket() === 'US');
}

// Never synthesize a seller URL or remove attribution. A product link without
// a variant selector is useful evidence, but cannot be called a variant link.
function parseOffer(row: unknown, expiresAt: number): ProductResponse[] {
  if (!record(row) || row.source !== 'shopify_global_catalog' || row.currency !== 'USD'
    || !text(row.title) || !text(row.product_id) || !/^gid:\/\/shopify\/(?:p\/[\w-]{1,100}|Product\/\d{1,20})$/.test(row.product_id)
    || !text(row.variant_id) || !/^gid:\/\/shopify\/ProductVariant\/\d{1,20}$/.test(row.variant_id)
    || !text(row.source_variant_id, 4096) || row.source_variant_id.split('?')[0] !== row.variant_id
    || !text(row.product_url, 4096) || !text(row.seller_domain, 253)
    || !/^(?:[a-z\d-]+\.)+[a-z]{2,63}$/i.test(row.seller_domain)) return [];
  let url: URL;
  try { url = new URL(row.product_url); } catch { return []; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
    || url.hostname.replace(/^www\./, '') !== row.seller_domain
    || !/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?products\/(?:[a-z0-9_.-]|%[0-9a-f]{2})+\/?$/i.test(url.pathname)) return [];
  const variants = url.searchParams.getAll('variant');
  if (variants.length > 1 || (variants.length && variants[0] !== row.variant_id.split('/').pop())) return [];
  const options = Array.isArray(row.options) ? row.options.slice(0, 12).flatMap((o) =>
    record(o) && text(o.name) && text(o.label) ? [{name: o.name, label: o.label}] : []) : [];
  const size = options.find(o => /^(?:size|volume|weight)$/i.test(o.name))?.label;
  return [{
    source: row.source, product_id: row.product_id, variant_id: row.variant_id,
    merchant_id: row.seller_domain, merchant_name: text(row.seller_name) ? row.seller_name : row.seller_domain,
    title: row.title, brand: text(row.brand) ? row.brand : undefined, description: '',
    product_url: row.product_url, attributes: { size },
    price: typeof row.price === 'number' && Number.isFinite(row.price) && row.price > 0 ? row.price : NaN,
    currency: 'USD', in_stock: row.in_stock === true,
    discoveryOffer: {
      provider: row.source, sourceVariantId: row.source_variant_id, options, expiresAt,
      available: typeof row.in_stock === 'boolean' ? row.in_stock : undefined,
      linkSelectsVariant: variants.length === 1, variantTitle: text(row.variant_title) ? row.variant_title : undefined,
    },
  }];
}

export function shopifyResults(payload: unknown, requestedAt: number): ProductResponse[] {
  if (!record(payload) || payload.market !== 'US' || !Array.isArray(payload.products)) return [];
  return payload.products.slice(0, 20).flatMap(row => parseOffer(row, requestedAt + 10 * 60_000));
}

export async function searchShopify(query: string, signal?: AbortSignal, requestedSize?: string): Promise<ProductResponse[]> {
  if (typeof window === 'undefined' || resolveBuyerMarket() !== 'US' || query.length < 2 ||
    query.length > 160 || hasShoppingLink(query) || hasSensitiveShoppingText(query)) return [];
  const requestedAt = Date.now();
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (signal?.aborted) return [];
  signal?.addEventListener('abort', stop, { once: true });
  const timeout = setTimeout(stop, 4500);
  try {
    const response = await fetch('/api/shopping/discovery', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({query, market: 'US', requested_size: requestedSize}), cache: 'no-store', redirect: 'error', signal: controller.signal,
    });
    if (!response.ok) return [];
    return shopifyResults(await response.json(), requestedAt);
  } catch { return []; }
  finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', stop);
  }
}
