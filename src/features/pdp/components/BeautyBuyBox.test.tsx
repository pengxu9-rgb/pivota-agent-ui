import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BeautyDesktopBuyBox } from './BeautyDesktopBuyBox';
import { BeautyMobileBuyBar } from './BeautyMobileBuyBar';

const baseProps = {
  unitPrice: 42,
  currency: 'USD',
  quantity: 1,
  onQtyChange: vi.fn(),
  onAddToCart: vi.fn(),
  onBuyNow: vi.fn(),
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Beauty buy-box CTAs', () => {
  for (const Component of [BeautyDesktopBuyBox, BeautyMobileBuyBar]) {
    it('preserves cents on external offer CTAs', () => {
      render(<Component {...baseProps} unitPrice={4.62} isExternalPurchase />);
      expect(screen.getByRole('button', { name: 'View at retailer · $4.62' })).toBeInTheDocument();
    });
    it('keeps only the retailer handoff when the item has no price', () => {
      render(<Component {...baseProps} unitPrice={Number.NaN} isExternalPurchase reapCheckout={{ onOpen: vi.fn() }} />);
      const handoff = screen.getByRole('button', { name: 'View at retailer' });
      expect(handoff).toBeEnabled();
      expect(handoff).not.toHaveTextContent(/[·$]/);
      expect(screen.queryByRole('button', { name: /Checkout with Reap/ })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Add to bag' })).toBeNull();
    });
    it('includes quantity and shipping without rounding to dollars', () => {
      render(<Component {...baseProps} unitPrice={4.62} quantity={2} shippingCost={1.25} />);
      expect(screen.getByRole('button', { name: 'Buy now · $10.49' })).toBeInTheDocument();
    });
  }
  it('keeps the internal desktop buy box unchanged', () => {
    render(<BeautyDesktopBuyBox {...baseProps} />);

    expect(screen.getByRole('button', { name: 'Add to bag' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Buy now · $42' })).toBeInTheDocument();
  });

  it('renders an honest outbound desktop CTA for external retailers', () => {
    render(
      <BeautyDesktopBuyBox
        {...baseProps}
        isExternalPurchase
        externalRetailerLabel="Sephora"
      />,
    );

    const cta = screen.getByRole('button', { name: 'View at Sephora · $42' });
    expect(cta.querySelector('svg')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add to bag' })).toBeNull();
  });

  it('uses a generic retailer fallback on the mobile outbound CTA', () => {
    render(<BeautyMobileBuyBar {...baseProps} isExternalPurchase />);

    expect(screen.getByRole('button', { name: 'View at retailer · $42' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to bag' })).toBeNull();
  });
});
