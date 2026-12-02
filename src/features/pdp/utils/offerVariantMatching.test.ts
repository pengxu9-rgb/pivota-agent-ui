import { describe, expect, it } from 'vitest';

import type { Offer, Variant } from '@/features/pdp/types';
import {
  findMatchingOfferVariant,
  offerVariantInStock,
  resolveOfferPricing,
  resolveReapPurchaseMoney,
  sameVariantId,
  shopifyVariantNumber,
} from '@/features/pdp/utils/offerVariantMatching';

describe('offer pricing', () => {
  it('never turns shipping fees into the price of an unpriced item', () => {
    const offer: Offer = { offer_id: 'id', merchant_id: 'store', price: { amount: 0, currency: 'SGD' },
      shipping: { cost: { amount: 4, currency: 'SGD' } } };
    expect(resolveOfferPricing(offer, null)).toMatchObject({ itemAmount: null, totalAmount: null });
    expect(resolveOfferPricing({ ...offer, price_verification: 'verified' }, null))
      .toMatchObject({ itemAmount: 0, totalAmount: 4 });
    const exact = { variant_id: 'v', title: '30 mL', price: { current: offer.price } };
    const pagePrice = { amount: 20, currency: 'SGD' };
    expect(resolveOfferPricing({ ...offer, variants: [exact], price_verification: 'verified' },
      exact, { variant: pagePrice })).toMatchObject({ itemAmount: 0, totalAmount: 4 });
  });
});

describe('findMatchingOfferVariant', () => {
  it('matches seller variants by normalized option values', () => {
    const offer: Offer = {
      offer_id: 'offer_internal',
      merchant_id: 'merch_internal',
      price: { amount: 28, currency: 'EUR' },
      variants: [
        {
          variant_id: 'SHOP_STD',
          title: 'Standard - 45 mL',
          options: { size: 'Standard - 45 mL' },
          price: { current: { amount: 28, currency: 'EUR' } },
        } as any,
        {
          variant_id: 'SHOP_JUMBO',
          title: 'Jumbo - 100 mL',
          options: { size: 'Jumbo - 100 mL' },
          price: { current: { amount: 40, currency: 'EUR' } },
        } as any,
      ],
    };
    const selectedVariant: Variant = {
      variant_id: 'EXT_JUMBO',
      title: 'Jumbo - 100 mL',
      options: [{ name: 'size', value: 'Jumbo - 100 mL' }],
      price: { current: { amount: 50, currency: 'EUR' } },
    };

    expect(findMatchingOfferVariant(offer, selectedVariant)).toEqual(
      expect.objectContaining({
        variant_id: 'SHOP_JUMBO',
        title: 'Jumbo - 100 mL',
        price: {
          current: { amount: 40, currency: 'EUR' },
        },
      }),
    );
  });

  it('falls back to exact title matching when seller variants have no options', () => {
    const offer: Offer = {
      offer_id: 'offer_external',
      merchant_id: 'external_seed',
      price: { amount: 28, currency: 'EUR' },
      variants: [
        {
          variant_id: 'EXT_STD',
          title: 'Standard - 45 mL',
          price: { current: { amount: 28, currency: 'EUR' } },
        } as any,
      ],
    };
    const selectedVariant: Variant = {
      variant_id: 'OTHER_STD',
      title: 'Standard - 45 mL',
      price: { current: { amount: 28, currency: 'EUR' } },
    };

    expect(findMatchingOfferVariant(offer, selectedVariant)?.variant_id).toBe('EXT_STD');
  });
});

describe('resolveReapPurchaseMoney', () => {
  const size50: Variant = {
    variant_id: 'V50',
    title: '50 mL',
    options: [{ name: 'Size', value: '50 mL' }],
    price: { current: { amount: 49, currency: 'USD' } },
  };
  const size100: Variant = {
    variant_id: 'V100',
    title: '100 mL',
    options: [{ name: 'Size', value: '100 mL' }],
    price: { current: { amount: 79, currency: 'USD' } },
  };
  const offerWith = (variants?: unknown[], amount = 49): Offer => ({
    offer_id: 'of_1',
    merchant_id: 'merch_1',
    price: { amount, currency: 'USD' },
    ...(variants ? { variants: variants as any } : {}),
  });

  it('ACCEPT multi-variant: offer variant matched by variant_id with its own 59.00', () => {
    const offer = offerWith([
      { variant_id: 'V50', price: { current: { amount: 49, currency: 'USD' } } },
      { variant_id: 'V100', price: { current: { amount: 59, currency: 'USD' } } },
    ]);
    expect(resolveReapPurchaseMoney(offer, size100, 2)).toEqual({ available: true, unitPriceAmount: 59, currency: 'USD' });
  });

  it('ACCEPT multi-variant: offer variant matched by option map (size=100 mL) with its own price', () => {
    const offer = offerWith([
      { variant_id: 'SHOP_50', options: { size: '50 ml' }, price: { current: { amount: 49, currency: 'USD' } } },
      { variant_id: 'SHOP_100', options: { size: '100 ml' }, price: { current: { amount: 61, currency: 'USD' } } },
    ]);
    expect(resolveReapPurchaseMoney(offer, size100, 2)).toEqual({ available: true, unitPriceAmount: 61, currency: 'USD' });
  });

  it('ACCEPT sole-variant: offer with no variants list uses the offer-level 28.00', () => {
    const sole: Variant = { variant_id: 'V1', title: 'Default', price: { current: { amount: 30, currency: 'USD' } } };
    expect(resolveReapPurchaseMoney(offerWith(undefined, 28), sole, 1)).toEqual({ available: true, unitPriceAmount: 28, currency: 'USD' });
  });

  it('ACCEPT sole-variant: offer listing exactly one unpriced variant uses the offer-level price', () => {
    const sole: Variant = { variant_id: 'V1', title: 'Default' };
    expect(resolveReapPurchaseMoney(offerWith([{ variant_id: 'V1' }], 28), sole, 1)).toEqual({ available: true, unitPriceAmount: 28, currency: 'USD' });
  });

  it('REFUSE multi-variant: matched variant has no price, never the offer-level 49.00', () => {
    const offer = offerWith([
      { variant_id: 'V50', price: { current: { amount: 49, currency: 'USD' } } },
      { variant_id: 'V100' },
    ]);
    expect(resolveReapPurchaseMoney(offer, size100, 2)).toEqual({ available: false, reason: 'matched_variant_unpriced' });
  });

  it('REFUSE multi-variant: no offer variant matches the selection', () => {
    expect(resolveReapPurchaseMoney(offerWith(undefined), size100, 2)).toEqual({ available: false, reason: 'no_matched_offer_variant' });
  });

  it('REFUSE: an offer variant matched only by title equality', () => {
    const offer = offerWith([{ variant_id: 'SHOP_X', title: '100 mL', price: { current: { amount: 79, currency: 'USD' } } }]);
    expect(resolveReapPurchaseMoney(offer, size100, 2)).toEqual({ available: false, reason: 'matched_by_title_only' });
    expect(resolveReapPurchaseMoney(offer, { ...size100, options: undefined }, 1)).toEqual({ available: false, reason: 'matched_by_title_only' });
  });

  it('REFUSE sole-variant: an offer-level price when the offer lists several variants', () => {
    const sole: Variant = { variant_id: 'V1', title: 'Default' };
    const offer = offerWith([{ variant_id: 'A', price: { current: { amount: 10, currency: 'USD' } } }, { variant_id: 'B' }]);
    expect(resolveReapPurchaseMoney(offer, sole, 1)).toEqual({ available: false, reason: 'offer_price_ambiguous' });
  });

  it('REFUSE: no selected offer, even with a seed price on the selected variant', () => {
    expect(resolveReapPurchaseMoney(null, size50, 1)).toEqual({ available: false, reason: 'no_selected_offer' });
  });

  it('REFUSE: current_own_offer_status unavailable on the selected or the matched variant', () => {
    const offer = offerWith([
      { variant_id: 'V50', price: { current: { amount: 49, currency: 'USD' } } },
      { variant_id: 'V100', current_own_offer_status: 'unavailable', price: { current: { amount: 79, currency: 'USD' } } },
    ]);
    expect(resolveReapPurchaseMoney(offer, size100, 2)).toEqual({ available: false, reason: 'current_money_unavailable' });
    expect(resolveReapPurchaseMoney(offer, { ...size50, current_own_offer_status: 'unavailable' }, 2))
      .toEqual({ available: false, reason: 'current_money_unavailable' });
  });

  it('REFUSE: a zero or missing price is not purchase money', () => {
    const sole: Variant = { variant_id: 'V1', title: 'Default' };
    expect(resolveReapPurchaseMoney(offerWith(undefined, 0), sole, 1)).toEqual({ available: false, reason: 'no_positive_offer_price' });
  });
});

describe('sameVariantId (pivota-backend url_named_variant_id rules)', () => {
  const N = '45253610242298';
  it.each([
    [`gid://shopify/ProductVariant/${N}`, N],
    [N, `https://shop.example/products/x?variant=${N}#offer`],
    [`/products/x?variant=${N}`, `gid://shopify/ProductVariant/${N}`],
    [`https://shop.example/products/x?variant=${N}&variant=${N}`, N],
    ['SHOP_STD', 'SHOP_STD'],
  ])('%s names the same variant as %s', (a, b) => {
    expect(sameVariantId(a, b)).toBe(true);
  });

  it.each([
    [`https://shop.example/products/x?variant=${N}&selling_plan=7`, N],
    [`https://shop.example/products/x?variant=${N}&variant=45253610242299`, N],
    [`https://shop.example/products/x?variant=${N}abc`, N],
    [`https://shop.example/products/x?variant=4525\n3610242298`, N],
    ['https://shop.example/products/x?variant=12345', '12345x'],
    [`${N}1`, N],
    ['', ''],
  ])('%s does not name %s', (a, b) => {
    expect(sameVariantId(a, b)).toBe(false);
  });

  it('reads no Shopify number from a short or non-numeric id', () => {
    expect(shopifyVariantNumber('222')).toBeNull();
    expect(shopifyVariantNumber('ext:abc::v:1')).toBeNull();
    expect(shopifyVariantNumber(`gid://shopify/ProductVariant/${N}`)).toBe(N);
  });
});

describe('offerVariantInStock', () => {
  const offer = (variants: unknown[]): Offer =>
    ({ offer_id: 'o', merchant_id: 'm', price: { amount: 1, currency: 'USD' }, inventory: { in_stock: true }, variants } as any);

  it('reads the matched entry availability.in_stock, then in_stock', () => {
    expect(offerVariantInStock(offer([{ variant_id: 'gid://shopify/ProductVariant/1234567', availability: { in_stock: false } }]), '1234567')).toBe(false);
    expect(offerVariantInStock(offer([{ id: '1234567', in_stock: true }]), '1234567')).toBe(true);
  });

  it('is undefined with no matching entry, no boolean stock or no variant id', () => {
    expect(offerVariantInStock(offer([{ variant_id: '7654321', in_stock: false }]), '1234567')).toBeUndefined();
    expect(offerVariantInStock(offer([{ variant_id: '1234567', availability: { available_quantity: 0 } }]), '1234567')).toBeUndefined();
    expect(offerVariantInStock(offer([]), '1234567')).toBeUndefined();
    expect(offerVariantInStock(offer([{ variant_id: '1234567', in_stock: true }]), '')).toBeUndefined();
  });

  it('never matches by options or title', () => {
    const entry = { variant_id: 'OTHER', title: '100 mL', options: [{ name: 'size', value: '100 ml' }], in_stock: false };
    expect(offerVariantInStock(offer([entry]), '1234567')).toBeUndefined();
  });

  it('reads a matched entry with its own unavailable verdict as sold out, whatever its stock says', () => {
    const gid = 'gid://shopify/ProductVariant/1234567';
    expect(offerVariantInStock(offer([{ variant_id: gid, current_own_offer_status: 'unavailable', in_stock: true }]), '1234567')).toBe(false);
    expect(offerVariantInStock(offer([{ variant_id: gid, purchase_eligible: false, availability: { in_stock: true } }]), '1234567')).toBe(false);
  });

  it('reads a string availability ahead of a top-level in_stock beside it', () => {
    expect(offerVariantInStock(offer([{ variant_id: '1234567', availability: 'https://schema.org/OutOfStock', in_stock: true }]), '1234567')).toBe(false);
    expect(offerVariantInStock(offer([{ variant_id: '1234567', availability: 'in_stock', in_stock: false }]), '1234567')).toBe(true);
    expect(offerVariantInStock(offer([{ variant_id: '1234567', availability: 'PreOrder', in_stock: true }]), '1234567')).toBeUndefined();
  });

  it('reads conflicting entries for one variant as out of stock', () => {
    const entries = [{ variant_id: '1234567', in_stock: true }, { variant_id: 'gid://shopify/ProductVariant/1234567', in_stock: false }];
    expect(offerVariantInStock(offer(entries), '1234567')).toBe(false);
  });
});
