import type { Offer, Price, Variant } from '@/features/pdp/types';
import { isPurchaseUnavailable } from '@/features/pdp/utils/commerceAvailability';

function normalizeText(value: unknown): string {
  return String(value || '').trim().toLowerCase();
}

function normalizeOptionEntries(value: unknown): Variant['options'] | undefined {
  if (Array.isArray(value)) {
    const entries = value
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        const name = String((item as any).name || (item as any).option || (item as any).key || '').trim();
        const optionValue = String((item as any).value || (item as any).text || '').trim();
        if (!name || !optionValue) return null;
        return { name, value: optionValue };
      })
      .filter(Boolean) as NonNullable<Variant['options']>;
    return entries.length ? entries : undefined;
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([name, optionValue]) => {
        const normalizedName = String(name || '').trim();
        const normalizedValue = String(optionValue || '').trim();
        if (!normalizedName || !normalizedValue) return null;
        return { name: normalizedName, value: normalizedValue };
      })
      .filter(Boolean) as NonNullable<Variant['options']>;
    return entries.length ? entries : undefined;
  }

  return undefined;
}

function normalizeVariantPrice(raw: any, fallbackCurrency: string): Variant['price'] | undefined {
  const amountRaw =
    raw?.price?.current?.amount ??
    raw?.price?.amount ??
    raw?.price_amount ??
    raw?.price;
  const amount = normalizeAmount(amountRaw);
  if (amount === null) return undefined;
  const currency =
    String(
      raw?.price?.current?.currency ||
        raw?.price?.currency ||
        raw?.currency ||
        fallbackCurrency ||
        'USD',
    ).trim() || 'USD';
  return {
    current: {
      amount,
      currency,
    },
  };
}

function normalizeVariantAvailability(raw: any): Variant['availability'] | undefined {
  const explicitInStock =
    typeof raw?.availability?.in_stock === 'boolean'
      ? raw.availability.in_stock
      : typeof raw?.in_stock === 'boolean'
        ? raw.in_stock
        : typeof raw?.available === 'boolean'
          ? raw.available
          : undefined;
  const availableQuantityRaw =
    raw?.availability?.available_quantity ??
    raw?.available_quantity ??
    raw?.inventory_quantity;
  const availableQuantity =
    availableQuantityRaw == null || availableQuantityRaw === ''
      ? undefined
      : Number.isFinite(Number(availableQuantityRaw))
        ? Math.max(0, Math.floor(Number(availableQuantityRaw)))
        : undefined;
  const inStock =
    typeof explicitInStock === 'boolean'
      ? explicitInStock
      : availableQuantity != null
        ? availableQuantity > 0
        : undefined;
  if (typeof inStock !== 'boolean') return undefined;
  return {
    in_stock: inStock,
    ...(availableQuantity != null ? { available_quantity: availableQuantity } : {}),
  };
}

function normalizeOfferVariant(raw: unknown, fallbackCurrency: string): Variant | null {
  if (!raw || typeof raw !== 'object') return null;
  const typed = raw as any;
  const variantId = String(
    typed.variant_id || typed.variantId || typed.id || '',
  ).trim();
  if (!variantId) return null;
  const options =
    normalizeOptionEntries(typed.options) ||
    normalizeOptionEntries(typed.selected_options) ||
    normalizeOptionEntries(typed.selectedOptions);
  const title =
    String(typed.title || typed.variant_title || typed.variantTitle || '').trim() ||
    (options?.map((entry) => entry.value).join(' / ') || '') ||
    variantId;
  const moneyUnavailable = typed.current_own_offer_status === 'unavailable';
  const price = moneyUnavailable ? undefined : normalizeVariantPrice(typed, fallbackCurrency);
  const availability = normalizeVariantAvailability(typed);
  return {
    variant_id: variantId,
    ...(moneyUnavailable ? { current_own_offer_status: 'unavailable' as const } : {}),
    ...(String(typed.sku_id || typed.skuId || typed.sku || '').trim()
      ? {
          sku_id: String(typed.sku_id || typed.skuId || typed.sku).trim(),
        }
      : {}),
    title,
    ...(options ? { options } : {}),
    ...(price ? { price } : {}),
    ...(availability ? { availability } : {}),
    ...(String(typed.image_url || typed.imageUrl || '').trim()
      ? { image_url: String(typed.image_url || typed.imageUrl).trim() }
      : {}),
  };
}

function buildNormalizedOptionMap(options: Variant['options'] | undefined): Record<string, string> {
  return (options || []).reduce<Record<string, string>>((acc, entry) => {
    const name = normalizeText(entry.name);
    const value = normalizeText(entry.value);
    if (!name || !value) return acc;
    acc[name] = value;
    return acc;
  }, {});
}

function optionMapsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => b[key] === a[key]);
}

function normalizeAmount(value: unknown): number | null {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

type OfferVariantMatchBasis = 'variant_id' | 'options' | 'title';

function normalizedOfferVariants(
  offer: Offer | null | undefined,
  fallbackCurrency: string,
): Variant[] {
  const rawVariants = Array.isArray((offer as any)?.variants) ? ((offer as any).variants as unknown[]) : [];
  return rawVariants
    .map((variant) => normalizeOfferVariant(variant, fallbackCurrency))
    .filter(Boolean) as Variant[];
}

function matchOfferVariant(
  offer: Offer | null | undefined,
  targetVariant: Variant | null | undefined,
): { variant: Variant; basis: OfferVariantMatchBasis } | null {
  if (!targetVariant) return null;

  const fallbackCurrency =
    String(
      offer?.price?.currency ||
        targetVariant.price?.current.currency ||
        'USD',
    ).trim() || 'USD';
  const variants = normalizedOfferVariants(offer, fallbackCurrency);
  if (!variants.length) return null;

  const targetVariantId = String(targetVariant.variant_id || '').trim();
  if (targetVariantId) {
    const direct = variants.find((variant) => variant.variant_id === targetVariantId);
    if (direct) return { variant: direct, basis: 'variant_id' };
  }

  const targetOptions = buildNormalizedOptionMap(targetVariant.options);
  if (Object.keys(targetOptions).length > 0) {
    const optionMatch = variants.find((variant) =>
      optionMapsEqual(buildNormalizedOptionMap(variant.options), targetOptions),
    );
    if (optionMatch) return { variant: optionMatch, basis: 'options' };
  }

  const targetTitle = normalizeText(targetVariant.title);
  if (targetTitle) {
    const titleMatch = variants.find((variant) => normalizeText(variant.title) === targetTitle);
    if (titleMatch) return { variant: titleMatch, basis: 'title' };
  }

  return null;
}

export function findMatchingOfferVariant(
  offer: Offer | null | undefined,
  targetVariant: Variant | null | undefined,
): Variant | null {
  return matchOfferVariant(offer, targetVariant)?.variant ?? null;
}

export function resolveOfferPricing(
  offer: Offer | null | undefined,
  targetVariant: Variant | null | undefined,
  ownListingPrices?: { variant?: Price; product?: Price },
): {
  matchedVariant: Variant | null;
  itemAmount: number | null;
  shippingAmount: number;
  totalAmount: number | null;
  currency: string;
  currentMoneyUnavailable: boolean;
  /** The gateway could not verify this seller's current price on a verified page. */
  priceUnverified: boolean;
} {
  const matchedVariant = findMatchingOfferVariant(offer, targetVariant);
  const legacy = offer as (Offer & { currency?: string; price_amount?: unknown; shipping_cost?: unknown; shippingFee?: unknown }) | null;
  const priceUnverified = offer?.price_verification === 'unverified';
  const currentMoneyUnavailable = priceUnverified || offer?.current_own_offer_status === 'unavailable' ||
    targetVariant?.current_own_offer_status === 'unavailable' ||
    matchedVariant?.current_own_offer_status === 'unavailable';
  const offerCurrency = String(offer?.price?.currency || legacy?.currency || targetVariant?.price?.current.currency || 'USD');
  const offerAmount = positiveAmount(offer?.price?.amount ?? legacy?.price_amount ?? offer?.price);
  const verifiedFree = offer?.price_verification === 'verified' && offer.price?.amount === 0 &&
    /^[A-Z]{3}$/.test(offer.price.currency);
  const matched = matchedVariant?.price?.current;
  const matchedAmount = verifiedFree && matched?.amount === 0 && matched.currency === offerCurrency
    ? 0
    : positiveAmount(matched?.amount);
  // A seller can publish its own variant set even on the canonical listing. When none
  // matches the page selection, only that seller's offer can price the handoff.
  const usePagePrice = !offer?.variants?.length || matchedVariant != null;
  const selectedAmount = usePagePrice ? positiveAmount(ownListingPrices?.variant?.amount) : null;
  const productAmount = usePagePrice ? positiveAmount(ownListingPrices?.product?.amount) : null;
  // A seller row may carry the starting price of the listing even when the selected size costs more.
  const offerUnit = verifiedFree ? 0 : offerAmount;
  const itemAmount = currentMoneyUnavailable ? null : matchedAmount ?? selectedAmount ?? offerUnit ?? productAmount;
  const currency = (matchedAmount != null && matched?.currency) ||
    (selectedAmount != null && ownListingPrices?.variant?.currency) ||
    (offerUnit != null && offerCurrency) || ownListingPrices?.product?.currency || offerCurrency;
  const shippingAmount = normalizeAmount(offer?.shipping?.cost?.amount ?? legacy?.shipping_cost ?? legacy?.shippingFee) ?? 0;
  const shippingCurrency = offer?.shipping?.cost?.currency;
  const incompatibleShipping = shippingAmount !== 0 && Boolean(shippingCurrency && shippingCurrency !== currency);
  return {
    matchedVariant,
    currentMoneyUnavailable,
    priceUnverified,
    itemAmount,
    shippingAmount,
    totalAmount: itemAmount == null || incompatibleShipping ? null : itemAmount + shippingAmount,
    currency,
  };
}

/**
 * The Shopify variant a URL-shaped id names through `variant=N`, or null. The rules are pivota-backend's
 * `url_named_variant_id` (services/handover_variant_identity.py) and the gateway's `urlNamedVariantId`
 * (src/services/ucpLiveOfferRead.js), so all three name the same variant: every `variant=` value is ASCII
 * digits (6-20 of them), exactly one distinct value, no control character, and no `selling_plan` (that is a
 * subscription offer of the variant, priced at the plan).
 */
function urlNamedVariantId(raw: string): string | null {
  if (!raw.includes('variant=')) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  let params: URLSearchParams;
  try {
    params = new URL(raw, 'https://variant.invalid').searchParams;
  } catch {
    return null;
  }
  if (params.has('selling_plan')) return null;
  const values = params.getAll('variant');
  if (!values.length || values.some((value) => !/^[0-9]+$/.test(value))) return null;
  const distinct = Array.from(new Set(values));
  return distinct.length === 1 && /^\d{6,20}$/.test(distinct[0]) ? distinct[0] : null;
}

/** The Shopify variant number an id names: a ProductVariant gid, bare digits or a `?variant=N` URL. */
export function shopifyVariantNumber(raw: unknown): string | null {
  const value = String(raw ?? '').trim();
  const match = /^(?:gid:\/\/shopify\/ProductVariant\/)?(\d{6,20})$/.exec(value);
  if (match) return match[1];
  return urlNamedVariantId(value);
}

/** Two variant ids name the same variant: equal as written, or the same Shopify variant number. */
export function sameVariantId(a: unknown, b: unknown): boolean {
  const left = String(a ?? '').trim();
  const right = String(b ?? '').trim();
  if (!left || !right) return false;
  if (left === right) return true;
  const number = shopifyVariantNumber(left);
  return number != null && number === shopifyVariantNumber(right);
}

/** A string `availability` (schema.org style) is the entry's stock; a top-level `in_stock` beside it may be stale. */
function stringAvailabilityInStock(value: string): boolean | undefined {
  const word = value.trim().toLowerCase().replace(/^https?:\/\/schema\.org\//, '').replace(/[\s_-]+/g, '');
  if (['outofstock', 'soldout', 'unavailable', 'discontinued'].includes(word)) return false;
  if (['instock', 'available', 'limitedavailability'].includes(word)) return true;
  return undefined;
}

/**
 * The stock the offer row's own `variants[]` entry states for the selected variant id, or undefined when the
 * row lists no entry for it with a stated stock. A row the gateway built with no selected variant carries
 * PRODUCT-level `inventory.in_stock` (any size in stock); this is the size's own. Matched by id only (an
 * options or title match is not the same listing variant), so an entry this reads may be one the pricing
 * match never saw: its own unavailable verdict therefore reads as sold out here. Conflicting entries read
 * as out of stock.
 */
export function offerVariantInStock(
  offer: Offer | null | undefined,
  variantId: string | null | undefined,
): boolean | undefined {
  if (!variantId) return undefined;
  const rawVariants = Array.isArray((offer as any)?.variants) ? ((offer as any).variants as unknown[]) : [];
  let stated: boolean | undefined;
  for (const raw of rawVariants) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as any;
    if (!sameVariantId(entry.variant_id || entry.variantId || entry.id, variantId)) continue;
    if (isPurchaseUnavailable(entry)) return false;
    const inStock =
      typeof entry.availability === 'string'
        ? stringAvailabilityInStock(entry.availability)
        : typeof entry.availability?.in_stock === 'boolean'
          ? entry.availability.in_stock
          : typeof entry.in_stock === 'boolean'
            ? entry.in_stock
            : undefined;
    if (inStock === false) return false;
    if (inStock === true) stated = true;
  }
  return stated;
}

export type ReapPurchaseMoney =
  | { available: true; unitPriceAmount: number; currency: string }
  | {
      available: false;
      reason:
        | 'no_selected_offer'
        | 'current_money_unavailable'
        | 'matched_by_title_only'
        | 'no_matched_offer_variant'
        | 'matched_variant_unpriced'
        | 'offer_price_ambiguous'
        | 'no_positive_offer_price';
    };

function positiveAmount(value: unknown): number | null {
  const amount = normalizeAmount(value);
  return amount != null && amount > 0 ? amount : null;
}

/**
 * The money a Reap purchase may freeze as the buyer's expected original price: the selected
 * offer's own current price for the selected variant, never a fallback. A multi-variant product
 * needs the offer variant matched by id or options with a positive price of its own; a sole-variant
 * product may use the offer-level price only when that offer lists at most one variant. A title-only
 * match, an offer-level price borrowed across sizes, or a catalog/seed price with no selected offer
 * is not purchase money, whether or not the gateway stamped `current_own_offer_status`.
 */
export function resolveReapPurchaseMoney(
  offer: Offer | null | undefined,
  targetVariant: Variant | null | undefined,
  productVariantCount: number,
): ReapPurchaseMoney {
  if (!offer) return { available: false, reason: 'no_selected_offer' };
  if (resolveOfferPricing(offer, targetVariant).currentMoneyUnavailable) {
    return { available: false, reason: 'current_money_unavailable' };
  }
  const offerCurrency = String(offer.price?.currency || '').trim();
  const match = matchOfferVariant(offer, targetVariant);
  if (match?.basis === 'title') return { available: false, reason: 'matched_by_title_only' };
  if (match) {
    const amount = positiveAmount(match.variant.price?.current.amount);
    if (amount != null) {
      return {
        available: true,
        unitPriceAmount: amount,
        currency: match.variant.price?.current.currency || offerCurrency || 'USD',
      };
    }
    if (productVariantCount > 1) return { available: false, reason: 'matched_variant_unpriced' };
  } else if (productVariantCount > 1) {
    return { available: false, reason: 'no_matched_offer_variant' };
  }
  // Counted raw: an entry this reader cannot normalize is still a variant the offer price may not be.
  const offerVariantCount = Array.isArray((offer as any).variants) ? ((offer as any).variants as unknown[]).length : 0;
  if (offerVariantCount > 1) return { available: false, reason: 'offer_price_ambiguous' };
  const offerAmount = positiveAmount(offer.price?.amount);
  if (offerAmount == null) return { available: false, reason: 'no_positive_offer_price' };
  return { available: true, unitPriceAmount: offerAmount, currency: offerCurrency || 'USD' };
}
