// Observations only. These fields can never authorize a payment or establish a sale.
export type OfferTraceEvent = {
  request_id: string;
  action_id: string;
  entry_mode: 'external_link' | 'recommendation';
  event: 'requested' | 'delivered' | 'rendered' | 'outbound' | 'selected' | 'checkout_started';
  provider?: 'shopify_global' | 'pivota' | 'external_link';
  product_ref?: string;
  merchant_ref?: string;
  offer_ref?: string;
  variant_ref?: string;
  rank?: number;
  price_minor?: number;
  currency?: 'USD';
  quantity?: number;
  prior_action_id?: string;
  choice_action_id?: string;
};

export const referenceFields = ['product_ref', 'merchant_ref', 'offer_ref', 'variant_ref'] as const;
const uuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const bounded = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const fields = new Set(['request_id','action_id','event','entry_mode','provider',...referenceFields,
  'rank','quantity','currency','price_minor','prior_action_id','choice_action_id']);

export function validObservation(input: unknown): input is OfferTraceEvent {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const e = input as Record<string, unknown>;
  if (Object.keys(e).some(k => !fields.has(k)) || !uuid(e.request_id) || !uuid(e.action_id)) return false;
  if (e.event === 'requested') return Object.keys(e).length === 5 &&
    ((e.entry_mode === 'external_link' && e.provider === 'external_link') ||
     (e.entry_mode === 'recommendation' && e.provider === 'pivota'));
  if (e.entry_mode !== 'recommendation' || !e.product_ref ||
      (e.provider !== 'pivota' && e.provider !== 'shopify_global')) return false;
  for (const key of referenceFields) {
    const value = e[key];
    if (key in e && (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value))) return false;
  }
  if ('rank' in e && !bounded(e.rank, 1, 200)) return false;
  if ('quantity' in e && !bounded(e.quantity, 1, 100)) return false;
  if (('price_minor' in e || 'currency' in e) && (e.currency !== 'USD' || !bounded(e.price_minor, 1, 1_000_000_000))) return false;
  // A transient listing can only be counted within its presentation. Never
  // collect the underlying catalog data, derive a seller choice or claim sales.
  if (e.provider === 'shopify_global' && ('offer_ref' in e || 'merchant_ref' in e ||
      'variant_ref' in e || 'price_minor' in e || 'quantity' in e)) return false;
  if ('prior_action_id' in e && (e.event !== 'selected' || !uuid(e.prior_action_id) || e.prior_action_id === e.action_id)) return false;
  if ('choice_action_id' in e && e.event !== 'checkout_started') return false;
  switch (e.event) {
    case 'delivered': case 'rendered': case 'outbound': return 'rank' in e;
    case 'selected': return e.provider === 'pivota' && !!e.merchant_ref && !!e.quantity;
    case 'checkout_started': return e.provider === 'pivota' && !!e.merchant_ref && !!e.quantity &&
      !!e.price_minor && uuid(e.choice_action_id) && e.choice_action_id !== e.action_id;
    default: return false;
  }
}
