// NO TEXT A BUYER CAN READ NAMES THE PAYMENT PARTNER. It says "our payment partner".
//
//   1. every string and JSX text in the shipped source, so a sentence added tomorrow is read too;
//   2. the checkout screens as rendered (text and accessible names), including when the gateway's own
//      sentences still name the partner: the UI reads its codes, never its sentences.
//
// Identifiers keep the name (message codes, item_source, the id prefix, routes, test ids): other code matches
// them. The consent box keeps its sentence and its version tag too: it is what the buyer agrees to, so its
// wording is a decision of its own. It is pinned below, so it can only change on purpose.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PRODUCT_ID,
  awaitingApprovalCheckout,
  canceledCheckout,
  completedCheckout,
  deadlinePassedCheckout,
  needsEnrollmentCheckout,
  processingCheckout,
  resolvingCheckout,
  viewUnavailableCheckout,
} from '@/lib/reapCheckout/__fixtures__/checkouts';
import { readReapCheckout } from '@/lib/reapCheckout/checkoutView';
import { reapConsentVersion } from '@/lib/reapCheckout/config';
import { BeautyDesktopBuyBox } from '@/features/pdp/components/BeautyDesktopBuyBox';
import { BeautyMobileBuyBar } from '@/features/pdp/components/BeautyMobileBuyBar';
import { ReapCheckoutPanel } from './ReapCheckoutPanel';

// The name as written in prose: capitalised as a word of its own, or lowercase standing between spaces or
// punctuation. Not a part of an identifier (`reap.lane`, `reap_variant`, `/api/reap-checkout`, `isReapCheckout`).
const NAME = /\b(?:Reap|Prava|PRAVA|REAP)(?![A-Za-z_])|(?<![\w./-])(?:reap|prava)(?![\w-]|[./]\w)/;
const names = (text: string) => NAME.test(text);
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

const CONSENT_TEXT = 'for purchases completed through Reap. Reap handles payment on its own page; Pivota never sees my card.';

/** Every string literal, template piece and JSX text. A lone lowercase word (`'reap'`) is a value, not a sentence. */
function sourceTexts(file: string, code: string): string[] {
  const out: string[] = [];
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) out.push(squash(node.text));
    else if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      if (/\s/.test(node.text) || /^[A-Z]/.test(node.text)) out.push(squash(node.text));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

const SRC = path.resolve(__dirname, '../..');
const sourceFiles = (readdirSync(SRC, { recursive: true }) as string[])
  .filter((file) => /\.(?:tsx?|jsx?|mjs)$/.test(file) && !/\.test\.|\.d\.ts$/.test(file));

describe('source text', () => {
  it('the check itself: it sees the name in prose and not in an identifier or another word', () => {
    for (const text of [
      'Checkout with Reap', 'on Reap.', "Reap's page", 'Reap, our payment partner', 'a non-Reap one', 'via reap now', 'through Prava', 'with Reap/Pivota',
    ]) expect(names(text), text).toBe(true);
    for (const text of [
      'reap.merchant_domain', 'reap_variant', 'reap_', '/api/reap-checkout/', 'checkout.reap.expected_merchant_domain must be a bare host.',
      'https://pay.prava.space/checkout/x', 'isReapCheckout', 'REAP_CHECKOUT_DEMO_ENABLED', 'reapply later', 'our payment partner',
    ]) expect(names(text), text).toBe(false);
    expect(sourceTexts('x.tsx', 'const a = <p title="with Reap">Pay {n} on Reap&apos;s page</p>; const b = `${n} at Reap`; const c = "Reap"; const d = "reap";').filter(names))
      .toEqual(['with Reap', 'on Reap&apos;s page', 'at Reap', 'Reap']);
  });

  it('nothing in the shipped source names the partner, except the consent sentence', () => {
    // The walk really reached the files that write these screens.
    for (const file of ['components/reapCheckout/ReapCheckoutPanel.tsx', 'app/api/reap-checkout/route.ts', 'app/layout.tsx']) {
      expect(sourceFiles).toContain(path.normalize(file));
    }
    const found = sourceFiles.flatMap((file) =>
      sourceTexts(file, readFileSync(path.join(SRC, file), 'utf8')).filter(names).map((text) => `${file}: ${text}`));
    expect(found).toEqual([`components/reapCheckout/ReapCheckoutPanel.tsx: ${CONSENT_TEXT}`]);
  });

  it('the recorded gateway answer names the partner in no sentence', () => {
    const answer = readFileSync(path.join(SRC, 'lib/reapCheckout/__fixtures__/acceptedCreate.json'), 'utf8');
    const strings: string[] = [];
    JSON.parse(answer, (_key, value) => { if (typeof value === 'string') strings.push(value); return value; });
    expect(strings.length).toBeGreaterThan(10);
    expect(strings.filter(names)).toEqual([]);
  });
});

const NOW = Date.parse('2026-09-29T10:00:00Z');
const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** What a sighted or a screen-reader buyer gets from the page. */
function buyerText(): string {
  const attributes = ['aria-label', 'title', 'alt', 'placeholder', 'aria-description'];
  return [
    document.title,
    document.body.textContent || '',
    ...attributes.flatMap((name) => Array.from(document.querySelectorAll(`[${name}]`)).map((el) => el.getAttribute(name) || '')),
  ].join(' | ');
}

function renderPanel(create: () => Response) {
  render(
    <ReapCheckoutPanel
      expectedMoney={{ expected_unit_price_minor: 1399, expected_currency: 'USD' }}
      productId={PRODUCT_ID}
      productTitle="Silky Matte Lip Ink"
      merchantDomain="shop.example"
      market="US"
      terms={{ url: 'https://pivota.cc/terms', version: reapConsentVersion({} as NodeJS.ProcessEnv) }}
      storeLabel="Shop"
      fetchImpl={(async (url: string) => (url === '/api/reap-checkout/session' ? answer({ scope: 'test-buyer-scope' }) : create())) as unknown as typeof fetch}
      openWindow={vi.fn()}
      now={() => NOW}
      newIdempotencyKey={() => 'idem-key-0001'}
    />,
  );
}

async function submitForm() {
  const values = {
    first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.test', phone: '+15550100',
    address_line1: '900 Brannan St', city: 'San Francisco', region: 'CA', postal_code: '94103',
  };
  for (const [name, value] of Object.entries(values)) {
    fireEvent.change(document.querySelector(`input[name="${name}"]`)!, { target: { value } });
  }
  fireEvent.click(document.querySelector('input[name="consent"]')!);
  await act(async () => { fireEvent.click(screen.getByTestId('reap-submit')); });
}

/** A gateway from before the neutral wording: every sentence it sends names the partner. */
function namingGateway(checkout: unknown) {
  const copy = JSON.parse(JSON.stringify(checkout));
  for (const message of copy.messages) if (/\s/.test(message.content)) message.content = `Reap says: ${message.content}`;
  return copy;
}

describe('rendered checkout screens', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => { cleanup(); localStorage.clear(); });

  it('the form: only the consent box names the partner, in its sentence and its version tag', () => {
    renderPanel(() => answer({}));
    const consent = screen.getByTestId('reap-consent-text');
    // What the buyer agrees to today. Changing it is a consent decision, not a wording fix.
    expect(squash(consent.textContent || '')).toBe(`I agree to Pivota's terms (version reap-agentic-v1) ${CONSENT_TEXT}`);
    consent.remove();
    expect(buyerText()).toMatch(/Checkout with our payment partner/);
    expect(buyerText()).not.toMatch(/reap|prava/i);
  });

  const live = (checkout: unknown) => ({ checkout: { ...readReapCheckout(namingGateway(checkout))!, seller: { domain: 'shop.example' }, environment: 'live' } });
  it.each([
    ['preparing', live(resolvingCheckout())],
    ['view unavailable', live(viewUnavailableCheckout())],
    ['needs a card', live(needsEnrollmentCheckout())],
    ['awaiting approval', live(awaitingApprovalCheckout())],
    ['refused link', { checkout: { ...live(awaitingApprovalCheckout()).checkout, continueUrl: 'https://evil.example/pay' } }],
    ['deadline passed', live(deadlinePassedCheckout())],
    ['processing', live(processingCheckout())],
    ['completed', live(completedCheckout())],
    ['failed', live(canceledCheckout('failed'))],
    ['expired', live(canceledCheckout('expired'))],
    ['refused', live(canceledCheckout('refused'))],
    ['not on this route', { checkout: null, attempt_outcome: 'not_created', blocked: 'not_reap' }],
    ['not available', { checkout: null, attempt_outcome: 'not_created', blocked: 'not_available' }],
    ['paused', { checkout: null, attempt_outcome: 'not_created', blocked: 'paused' }],
    ['another seller', { checkout: null, attempt_outcome: 'not_created', blocked: 'seller_mismatch' }],
  ])('%s', async (_state, body) => {
    renderPanel(() => answer(body));
    await submitForm();
    // The screen under test, not the form again.
    await waitFor(() => expect(screen.queryByTestId('reap-form')).toBeNull());
    expect(buyerText()).not.toMatch(/reap|prava/i);
  });

  it.each([['desktop', BeautyDesktopBuyBox], ['mobile', BeautyMobileBuyBar]] as const)('the %s purchase bar', (_name, Bar) => {
    const props = {
      quantity: 1, onQuantityChange: () => {}, unitPrice: 13.99, currency: 'USD', isExternalPurchase: true,
      externalButtonLabel: 'View at Shop', onBuyNow: () => {}, onAddToCart: () => {}, reapCheckout: { onOpen: () => {} },
    } as unknown as Parameters<typeof BeautyDesktopBuyBox>[0] & Parameters<typeof BeautyMobileBuyBar>[0];
    render(<Bar {...props} />);
    expect(screen.getByTestId('buybar-reap-primary').textContent).toBe('Checkout');
    expect(buyerText()).not.toMatch(/reap|prava/i);
  });
});
