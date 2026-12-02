'use client';

import { useMemo, useState } from 'react';
import type { Offer, Variant } from '@/features/pdp/types';
import { resolvePdpOfferPricing, type PurchaseFlowProduct } from '@/lib/pdpPurchaseFlow';
import { cn } from '@/lib/utils';
import { formatMoney } from '@/features/pdp/utils/formatMoney';

/**
 * Inline multi-seller picker for the Beauty mobile PDP.
 * Faithful to redesign/pivota-pdp.jsx → SellerPicker + SellerCard:
 *   "BUY FROM" eyebrow + dark "N sellers" pill, then the selected seller as a
 *   radio-style card (18px ring, --accent-50 fill when selected), then a
 *   "Compare N more sellers" toggle with a rotating chevron that reveals the
 *   rest in the same card style. Out-of-stock rows render disabled.
 *
 * Commerce logic (carried over from prior codex review): row prices use
 * variant-aware seller totals so they agree with the PDP
 * headline; the primary visible card is the *selected* offer (not just the
 * recommended one) so the visible row always matches what Buy Now will use.
 */

type SellerPricing = ReturnType<typeof resolvePdpOfferPricing>;

function offerInStock(offer: Offer, pricing: SellerPricing): boolean {
  if (pricing.currentMoneyUnavailable) return false;
  if (typeof offer.inventory?.in_stock === 'boolean') return offer.inventory.in_stock;
  const fallback = (offer as any).in_stock;
  if (typeof fallback === 'boolean') return fallback;
  return true;
}

function shipLabel(offer: Offer): string {
  const eta = offer.shipping?.eta_days_range;
  const method = offer.shipping?.method_label;
  if (method) return method;
  if (eta && eta.length === 2) {
    if (eta[0] === eta[1]) return `${eta[0]}-day shipping`;
    return `${eta[0]}–${eta[1]} day shipping`;
  }
  return 'See details at checkout';
}

function offerTag(
  offer: Offer,
  bestPriceOfferId: string | null,
  primaryMerchantId: string | null,
): string | null {
  if (bestPriceOfferId && offer.offer_id === bestPriceOfferId) return 'Best value';
  if (primaryMerchantId && offer.merchant_id === primaryMerchantId) return 'Official';
  return null;
}

/** Test/staging merchant identifiers (audit harnesses, internal seeds) leak
 *  raw onto the PDP today when merchant_name is missing. Don't render those
 *  strings — fall back to a generic "Seller" so users see clean labels. */
const ID_LIKE_MERCHANT_NAME_RE = /(audit|staging|test|internal|seed|fixture)/i;

function isIdLikeMerchantName(value: string): boolean {
  if (!value) return false;
  if (ID_LIKE_MERCHANT_NAME_RE.test(value)) return true;
  // Heuristic: snake_case + digits + length > 16 with no spaces typically
  // indicates a system identifier rather than a brand-facing display name.
  if (!value.includes(' ') && value.length > 16 && /[0-9]/.test(value) && /_/.test(value)) {
    return true;
  }
  return false;
}

export function displayMerchantLabel(offer: Offer): string {
  const name = String(offer.merchant_name || '').trim();
  if (name && !isIdLikeMerchantName(name)) return name;
  const id = String(offer.merchant_id || '').trim();
  if (id && !isIdLikeMerchantName(id)) return id;
  return 'Seller';
}

function rowPrice(pricing: SellerPricing) {
  if (pricing.priceUnverified) return 'Price not verified';
  if (pricing.currentMoneyUnavailable) return 'Price unavailable';
  return formatMoney(pricing.totalAmount, pricing.currency) || 'Price unavailable';
}

function SellerCard({
  offer,
  pricing,
  selected,
  tag,
  inStock,
  onClick,
}: {
  offer: Offer;
  pricing: SellerPricing;
  selected: boolean;
  tag: string | null;
  inStock: boolean;
  onClick: () => void;
}) {
  const merchantLabel = displayMerchantLabel(offer);
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!inStock}
      aria-pressed={selected}
      className={cn(
        // Handoff §3e: hairline border at rest, 1.5px primary inset ring +
        // primary-50 surface when selected — no layout shift, lifts the card.
        'flex w-full items-center gap-3 rounded-[10px] border border-border px-3.5 py-3 text-left transition-shadow duration-150',
        selected
          ? 'bg-[var(--accent-50)] shadow-[inset_0_0_0_1.5px_hsl(var(--primary))]'
          : 'bg-white',
        !inStock && 'cursor-not-allowed opacity-50',
      )}
    >
      {/* radio */}
      <span
        aria-hidden="true"
        className={cn(
          'flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center rounded-full border-2',
          selected ? 'border-primary' : 'border-[hsl(0_0%_85%)]',
        )}
      >
        {selected ? <span className="h-2 w-2 rounded-full bg-primary" /> : null}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-semibold text-foreground">{merchantLabel}</span>
          {tag ? (
            <span className="flex-shrink-0 rounded-[3px] bg-accent px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.06em] text-accent-foreground">
              {tag}
            </span>
          ) : null}
        </div>
        <div className="mt-px text-xs text-muted-foreground">
          {inStock ? shipLabel(offer) : 'Out of stock'}
        </div>
      </div>
      <div className="flex-shrink-0 text-[15px] font-bold text-foreground">
        {rowPrice(pricing)}
      </div>
    </button>
  );
}

export function BeautyMobileSellerPicker({
  offers,
  product,
  selectedVariant,
  selectedOfferId,
  bestPriceOfferId,
  primaryMerchantId,
  onSelect,
}: {
  offers: Offer[];
  product?: PurchaseFlowProduct;
  selectedVariant: Variant | null;
  selectedOfferId: string | null;
  bestPriceOfferId: string | null;
  primaryMerchantId: string | null;
  onSelect: (offerId: string) => void;
}) {
  const rows = useMemo(() => offers.map((offer) => {
    const pricing = resolvePdpOfferPricing(offer, selectedVariant, product);
    return { offer, pricing, inStock: offerInStock(offer, pricing) };
  }), [offers, selectedVariant, product]);
  const [expanded, setExpanded] = useState(false);
  if (!rows.length) return null;

  const pricedRows = rows.filter((row) => row.inStock && row.pricing.totalAmount != null);
  const [best] = pricedRows.sort((a, b) => {
    const difference = a.pricing.totalAmount! - b.pricing.totalAmount!;
    if (difference) return difference;
    return Number(b.offer.offer_id === bestPriceOfferId) - Number(a.offer.offer_id === bestPriceOfferId);
  });
  const primary = rows.find((row) => row.offer.offer_id === selectedOfferId) ?? best ?? rows[0];
  const effectiveSelectedId = selectedOfferId || primary.offer.offer_id;
  const pricedBestOfferId = best?.offer.offer_id === bestPriceOfferId ? bestPriceOfferId : null;
  const others = rows.filter((row) => row !== primary);
  const inStockCount = rows.filter((row) => row.inStock).length;

  return (
    <section className="mx-4 mt-3.5">
      <div className="mb-2.5 flex items-center gap-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
          Buy from
        </span>
        <span className="rounded-[3px] bg-foreground px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.04em] text-white">
          {inStockCount} {inStockCount === 1 ? 'seller' : 'sellers'}
        </span>
      </div>

      <div className="flex flex-col gap-1.5">
        <SellerCard
          offer={primary.offer}
          pricing={primary.pricing}
          selected={effectiveSelectedId === primary.offer.offer_id}
          tag={primary.inStock ? offerTag(primary.offer, pricedBestOfferId, primaryMerchantId) : null}
          inStock={primary.inStock}
          onClick={() => onSelect(primary.offer.offer_id)}
        />
        {/*
          All non-primary rows stay in the DOM regardless of `expanded`
          (collapsed via the `hidden` Tailwind utility, i.e. display:none)
          so the SSR HTML carries the full multi-seller list for crawlers
          / AI shopping agents. The display utility is applied
          conditionally — a static `flex` class would override the `hidden`
          attribute and leak the collapsed rows.
        */}
        {others.length > 0 ? (
          <div className={cn('flex-col gap-1.5', expanded ? 'flex' : 'hidden')}>
            {others.map(({ offer, pricing, inStock }) => (
              <SellerCard
                key={offer.offer_id}
                offer={offer}
                pricing={pricing}
                selected={effectiveSelectedId === offer.offer_id}
                tag={inStock ? offerTag(offer, pricedBestOfferId, primaryMerchantId) : null}
                inStock={inStock}
                onClick={() => onSelect(offer.offer_id)}
              />
            ))}
          </div>
        ) : null}
      </div>

      {others.length > 0 ? (
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          aria-expanded={expanded}
          className="mt-2 flex items-center gap-1 py-1 text-xs font-medium text-primary"
        >
          {expanded
            ? 'Hide other sellers'
            : `Compare ${others.length} more ${others.length === 1 ? 'seller' : 'sellers'}`}
          <span
            aria-hidden="true"
            className="inline-block transition-transform duration-200"
            style={{ transform: expanded ? 'rotate(-90deg)' : 'rotate(90deg)' }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </span>
        </button>
      ) : null}
    </section>
  );
}
