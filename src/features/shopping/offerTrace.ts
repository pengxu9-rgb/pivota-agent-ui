import { resolveBuyerMarket } from '@/lib/buyerMarket';
import type { HostedCheckoutItem } from '@/lib/ucpCheckout';
import { useAuthStore } from '@/store/authStore';
import { productKey, shoppingTransition, unsupportedShoppingRequest, type DecisionReport, type ShoppingBrief } from './model';
import { hasShoppingLink, publicProductRequest } from './productLink';
import { referenceFields, validObservation, type OfferTraceEvent } from './offerTraceContract';

type Snapshot = Pick<OfferTraceEvent, 'product_ref'|'merchant_ref'|'offer_ref'|'variant_ref'|'price_minor'|'currency'|'quantity'>;
type Intent = { id: string; current: () => boolean; prior?: { action: string; fingerprint: string; acknowledged: Promise<boolean> } };
type View = { intent: Intent; rows: OfferTraceEvent[]; pending: OfferTraceEvent[]; rendered: boolean };
type Navigation = { intent: Intent; rank: number; path: string };
const tasks = new Map<string, Intent>();
const reports = new WeakMap<DecisionReport, View>();
let pdp: Navigation | undefined;
let order: { intent: Intent; fingerprint: string; action: string; accepted: boolean } | undefined;

// No persistent identifiers. A server-verified tester cookie is required in
// production. The separate readable marker only prevents non-tester traffic.
export function offerTraceEnabled() {
  try {
    return process.env.NEXT_PUBLIC_SHOPPING_AGENT_OFFER_TRACE_ENABLED === '1' &&
      typeof window !== 'undefined' && !!crypto.subtle && !!crypto.randomUUID &&
      resolveBuyerMarket() === 'US' && (process.env.NODE_ENV !== 'production' ||
        document.cookie.split(';').some(c => c.trim() === 'pv_offer_trace_enabled=1'));
  } catch { return false; }
}

async function hashed(event: OfferTraceEvent) {
  const data = { ...event };
  for (const field of referenceFields) {
    const raw = data[field];
    if (raw) {
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
      data[field] = Array.from(new Uint8Array(bytes), v => v.toString(16).padStart(2, '0')).join('');
    } else delete data[field];
  }
  return data;
}

// Analytics cannot pause a search, retailer navigation or checkout. Never put
// the source page (which may include checkout data) in the Referer header.
async function send(intent: Intent, events: OfferTraceEvent[]) {
  try {
    if (!events.length || !intent.current()) return false;
    const batch = (await Promise.all(events.map(hashed))).filter(validObservation);
    if (!batch.length || !intent.current()) return false;
    const response = await fetch('/api/shopping/offer-trace', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batch), signal: AbortSignal.timeout(7000), cache: 'no-store',
      credentials: 'same-origin', referrerPolicy: 'no-referrer', redirect: 'error', keepalive: true,
    });
    return response.status === 202;
  } catch { return false; }
}

export function requestOfferTrace(query: string, conversation: string, previous: ShoppingBrief) {
  if (!offerTraceEnabled()) return;
  const link = hasShoppingLink(query);
  if (link) {
    tasks.delete(conversation);
    if (!publicProductRequest(query)) return;
  } else {
    if (unsupportedShoppingRequest(query)) return;
    const prior = tasks.get(conversation);
    if (prior?.current() && shoppingTransition(query, previous).kind === 'continue') return prior;
  }
  const owner = useAuthStore.getState().user?.id;
  const expires = Date.now() + 900_000;
  const intent: Intent = {
    id: crypto.randomUUID(),
    current: () => offerTraceEnabled() && Date.now() < expires && useAuthStore.getState().user?.id === owner,
  };
  void send(intent, [{
    request_id: intent.id, action_id: crypto.randomUUID(), event: 'requested',
    entry_mode: link ? 'external_link' : 'recommendation', provider: link ? 'external_link' : 'pivota',
  }]);
  if (link) return; // Ordinary chat cannot verify or purchase a pasted link yet.
  if (tasks.size >= 20) tasks.delete(tasks.keys().next().value!);
  tasks.set(conversation, intent);
  return intent;
}

function ref(value: unknown) {
  return typeof value === 'string' && /^[a-zA-Z0-9:_-]{1,180}$/.test(value) ? value : undefined;
}

export function deliveredOffers(intent?: Intent, report?: DecisionReport, previous?: DecisionReport) {
  if (previous) intent = reports.get(previous)?.intent;
  if (!intent?.current() || !report || reports.has(report)) return;
  const old = new Set(previous?.items.map(item => productKey(item.product)));
  const rows = report.items.slice(0, 200).map(({ product, variantId }, index): OfferTraceEvent => ({
    request_id: intent.id, action_id: crypto.randomUUID(), entry_mode: 'recommendation', event: 'delivered',
    rank: index + 1,
    // Never build persistent product identities from transient Shopify results.
    ...product.discoveryOffer ? { provider: 'shopify_global', product_ref: crypto.randomUUID() } : {
      provider: 'pivota', product_ref: ref(product.product_id), merchant_ref: ref(product.merchant_id),
      variant_ref: ref(variantId || product.variant_id), offer_ref: ref(product.default_offer_id),
    },
  }));
  const pending = rows.filter((_,i) => !old.has(productKey(report.items[i].product))).slice(0,12);
  reports.set(report, { intent, rows, pending, rendered: false });
  void send(intent, pending);
}

export function renderedOffers(report: DecisionReport) {
  const view = reports.get(report);
  if (!view || view.rendered || !view.intent.current()) return;
  view.rendered = true;
  void send(view.intent, view.pending.map(row => ({ ...row, event: 'rendered', action_id: crypto.randomUUID() })));
}

function pdpKey(path: string) {
  const url = new URL(path, window.location.origin);
  return JSON.stringify([url.pathname, url.searchParams.get('merchant_id')]);
}

export function openedOffer(report: DecisionReport, index: number, internalPath?: string) {
  pdp = undefined;
  order = undefined;
  const view = reports.get(report);
  const row = view?.rows[index];
  if (!view?.intent.current() || !row?.product_ref || !row.rank) return;
  if (internalPath && row.provider === 'pivota') {
    // Retain only the local product path and seller key. Never carry a return URL.
    pdp = { intent: view.intent, rank: row.rank, path: pdpKey(internalPath) };
  } else if (!internalPath && row.provider === 'shopify_global') {
    void send(view.intent, [{ ...row, action_id: crypto.randomUUID(), event: 'outbound' }]);
  }
}

export type Listing = Pick<HostedCheckoutItem, 'merchant_id'|'product_id'|'offer_id'|'variant_id'|'quantity'|'currency'> & { unit_price?: number };
function snapshot(item: Listing): Snapshot {
  return {
    merchant_ref: ref(item.merchant_id), product_ref: ref(item.product_id),
    variant_ref: ref(item.variant_id), offer_ref: ref(item.offer_id), quantity: item.quantity,
    ...(item.currency === 'USD' && item.unit_price && item.unit_price > 0
      ? { price_minor: Math.round(item.unit_price * 100), currency: 'USD' } : {}),
  };
}

function fingerprint(item: Listing) {
  return JSON.stringify([item.merchant_id,item.product_id,item.offer_id,item.variant_id,item.quantity,item.unit_price,item.currency]);
}

// Call only from a deliberate seller action or the already-validated Buy now
// handler. Renders, default seller updates and automatic variant changes never call it.
export function selectedOffer(item: Listing, event: 'selected'|'checkout_started'|'outbound', nextPath?: string) {
  order = undefined;
  if (!pdp?.intent.current() || pdpKey(window.location.href) !== pdp.path) return;
  const { intent, rank } = pdp;
  const fields = snapshot(item);
  if (!fields.merchant_ref || !fields.product_ref || (item.offer_id && !fields.offer_ref) ||
      (item.variant_id && !fields.variant_ref) || (item.currency && item.currency !== 'USD')) return;
  const common = { ...fields, request_id: intent.id, rank, provider: 'pivota', entry_mode: 'recommendation' } as const;
  if (event === 'outbound') {
    void send(intent, [{ ...common, event, action_id: crypto.randomUUID() }]);
    return;
  }
  const key = fingerprint(item);
  if (intent.prior?.fingerprint !== key) {
    const action = crypto.randomUUID();
    const acknowledged = send(intent, [{
      ...common, event: 'selected', action_id: action,
      ...(intent.prior ? { prior_action_id: intent.prior.action } : {}),
    }]);
    intent.prior = { action, fingerprint: key, acknowledged };
  }
  if (nextPath) pdp.path = pdpKey(nextPath);
  if (event === 'checkout_started' && fields.price_minor && fields.variant_ref) {
    const current = { intent, action: intent.prior.action, fingerprint: key, accepted: false };
    order = current;
    const started = send(intent, [{ ...common, event, action_id: crypto.randomUUID(), choice_action_id: current.action }]);
    void Promise.all([intent.prior.acknowledged, started])
      .then(([selected, checkout]) => { current.accepted = selected && checkout; });
  }
}

// Advisory metadata for this tab's one exact single-item direct checkout only.
// Never recover identity from a URL, approximate item match or persisted history.
export function advisoryOrderTrace(items: Listing[], resolved: {
  merchant_id: string; offer_id?: string; currency: string;
  lines?: Array<Partial<Listing> & { unit_price_effective: number }>;
}) {
  if (!order?.accepted || !order.intent.current() || window.location.pathname !== '/order' ||
      items.length !== 1 || !Array.isArray(resolved.lines) || resolved.lines.length !== 1) return {};
  const item = items[0];
  const line = resolved.lines[0];
  // Compare the actual create_order payload and its quote. A fallback price
  // from the original PDP alone cannot substantiate a match.
  if (!line || item.merchant_id !== resolved.merchant_id || line.variant_id !== item.variant_id ||
      Number(line.unit_price_effective) !== item.unit_price ||
      (line.quantity !== undefined && line.quantity !== item.quantity) ||
      (line.product_id !== undefined && line.product_id !== item.product_id) ||
      (line.merchant_id !== undefined && line.merchant_id !== resolved.merchant_id) ||
      (line.offer_id !== undefined && line.offer_id !== resolved.offer_id) ||
      (line.currency !== undefined && line.currency !== resolved.currency) ||
      fingerprint({ ...item, offer_id: resolved.offer_id, currency: resolved.currency }) !== order.fingerprint) return {};
  return { offer_trace: { request_id: order.intent.id, action_id: order.action, entry_mode: 'recommendation' } };
}
