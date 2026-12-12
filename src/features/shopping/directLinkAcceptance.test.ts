// Release acceptance test for the ordinary Shopping Agent, outside the development trial.
import { describe, expect, it, vi } from 'vitest';
import { deriveBrief, newShoppingTask } from './model';
import { runShoppingTurn } from './runShoppingTurn';

const url = 'https://supergoop.com/products/unseen-sunscreen-spf-50?variant=41610270802018';
const dependencies = () => ({
  search: vi.fn().mockResolvedValue({ products: [], reply: 'No candidates' }),
  readPdp: vi.fn(),
});

describe('US Shopping Agent entry routing', () => {
  it('continues to use discovery for an ordinary category search', async () => {
    const sentence = 'Find sunscreen for my face';
    const deps = dependencies();
    await runShoppingTurn(sentence, newShoppingTask(), deriveBrief(sentence), {}, deps);
    expect(deps.search).toHaveBeenCalledOnce();
  });
  it.each([url, 'Is this exact variant eligible for AgenPaz? Show eligibility only. No order or payment. ' + url])(
    'must never turn an exact merchant selection into a substitute discovery query (%s)', async input => {
      const deps = dependencies();
      const response = await runShoppingTurn(input, newShoppingTask(), deriveBrief(input), {}, deps);
      expect(deps.search).not.toHaveBeenCalled();
      expect(deps.readPdp).not.toHaveBeenCalled();
      expect(response.message.content).toMatch(/variant|link|checkout|AgenPaz|selection|unavailable/i);
    },
  );
});

describe('private and ambiguous input', () => {
  it.each([
    new URL(url).pathname + new URL(url).search, url.replace('https://supergoop.com', 'supergoop.com:443'),
    url + '&gclid=https://example.com/products/red?variant=1123', url + '&utm_source=campaign,' + url,
    url + '&utm_campaign=https%3A%2F%2Fstore.example', url + '&variant=1122', url + '#t=private', url + '&redirect=https://other.example',
    url + ' and ' + url, url.replace('https:', 'http:'), url.replace('https://', ''),
    url.replace('https://', 'https://user:private@'), url.replace('/products/', '/checkouts/'),
    'https://pay.pivota.cc/agenpas/p/pp_secret#t=private', 'www.shop.example/p/123',
    'https://bad host/sunscreen', 'https://store.example/products/a?variant=private',
  ])('never looks up, echoes, or chooses among unsafe references (%s)', async input => {
    const deps = dependencies();
    const brief = deriveBrief(input, { intent: 'find sunscreen', category: 'sunscreen' });
    expect(brief).toEqual({ intent: '' });
    const { message, taskPatch } = await runShoppingTurn(input, newShoppingTask(), brief, {}, deps);
    expect(deps.search).not.toHaveBeenCalled();
    expect(deps.readPdp).not.toHaveBeenCalled();
    expect(message.content).not.toMatch(/41610270802018|pp_secret|private@|https?:\/\//);
    expect(message.content).toMatch(/No (new )?order was started/);
    expect(taskPatch.displayedProducts).toEqual([]);
    expect(taskPatch.savedProducts).toBeUndefined();
  });
  it('recognizes a variant even inside prose and drops tracking parameters', async () => {
    const deps = dependencies();
    const input = 'Can I use AgenPaz for (' + url + '&utm_source=campaign).';
    const { message } = await runShoppingTurn(input, newShoppingTask(), deriveBrief(input), {}, deps);
    expect(message.content).toContain('41610270802018');
    expect(message.content).not.toContain('campaign');
    expect(deps.search).not.toHaveBeenCalled();
  });
  it.each(['Find e.l.f. sunscreen for $9.99', 'SPF 50+ PA+++ for sensitive skin'])('keeps regular discovery (%s)', async input => {
    const deps = dependencies();
    await runShoppingTurn(input, newShoppingTask(), deriveBrief(input), {}, deps);
    expect(deps.search).toHaveBeenCalledOnce();
  });
});
