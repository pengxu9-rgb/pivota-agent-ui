import { describe, expect, it, vi } from 'vitest';
import { deriveBrief, newShoppingTask } from './model';
import { hasShoppingLink, shoppingHistoryText, shoppingLinkReply } from './productLink';
import { runShoppingTurn } from './runShoppingTurn';

const dependencies = () => ({
  search: vi.fn().mockResolvedValue({ products: [], reply: 'No candidates' }),
  readPdp: vi.fn(),
});
const token = 'v1.private.' + 'x'.repeat(43);

describe('sentences with a dot are not links', () => {
  it.each([
    'Do you carry Dr.Jart?', 'best serum 2026.Thoughts?', 'Ok.Next?', 'Find sunscreen sold at shop.example?',
    'Vitamin C 10%.Any picks?', 'Find e.l.f. sunscreen for $9.99',
  ])('goes to product search (%s)', async input => {
    expect(hasShoppingLink(input)).toBe(false);
    const deps = dependencies();
    await runShoppingTurn(input, newShoppingTask(), deriveBrief(input), {}, deps);
    expect(deps.search).toHaveBeenCalledOnce();
  });
});

describe('real links still get the link reply', () => {
  it.each([
    'HTTPS://STORE.EXAMPLE/PRODUCTS/A?VARIANT=1', 'STORE.EXAMPLE/PRODUCTS/A', 'store.example/p/1',
    'shop.example.co.uk/p/1', 'store.example?variant=1', 'store.example:8443', 'www.store.example',
    'Is this in stock? store.example/p/1', 'pay.pivota.cc/agenpas/p/pp_x', '%23t%3Dprivate', token,
  ])('never searches (%s)', async input => {
    expect(hasShoppingLink(input)).toBe(true);
    const deps = dependencies();
    const { message } = await runShoppingTurn(input, newShoppingTask(), deriveBrief(input), {}, deps);
    expect(deps.search).not.toHaveBeenCalled();
    expect(message.content).toMatch(/No (new )?order was started/);
  });
});

describe('a request saved after link cleanup', () => {
  it.each([['Shared a link', /can’t verify this exact item/], ['Private link hidden', /private checkout link/]])(
    'replays the link reply instead of searching for the words (%s)', async (query, reply) => {
      expect(shoppingHistoryText(query)).toBe(query);
      const deps = dependencies();
      const { message } = await runShoppingTurn(query, newShoppingTask(), deriveBrief(query), {}, deps);
      expect(deps.search).not.toHaveBeenCalled();
      expect(message.content).toMatch(reply);
      expect(shoppingLinkReply(query)).toMatch(/No (new )?order was started/);
    },
  );
});

describe('saved assistant text', () => {
  it('redacts only the private link and keeps the rest of the message', () => {
    const text = 'No match for https://pay.pivota.cc/agenpas/p/pp_aaaa#t=' + token + '. Try /checkout?t=abc, or search by name.';
    const cleaned = shoppingHistoryText(text, 'assistant');
    expect(cleaned).toBe('No match for [private link hidden]. Try [private link hidden], or search by name.');
  });
  it('keeps ordinary citations and checkout words untouched', () => {
    for (const text of ['See https://store.example/info', 'Go to checkout when ready?']) {
      expect(shoppingHistoryText(text, 'assistant')).toBe(text);
    }
  });
  it('still replaces a user turn that held a link as a whole', () => {
    expect(shoppingHistoryText('Is this ok? https://store.example/p/1', 'user')).toBe('Shared a link');
    expect(shoppingHistoryText('Is this ok? /checkout?t=abc', 'user')).toBe('Private link hidden');
  });
});
