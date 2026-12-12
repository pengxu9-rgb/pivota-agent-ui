import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProductResponse } from '@/lib/api';
import { DecisionComparison } from '@/components/chat/DecisionComparison';
import { useChatStore } from '@/store/chatStore';
import { deriveBrief, newShoppingTask } from './model';
import { rankCandidates, sizeMatch } from './productMatch';
import { searchShopify, shopifyResults } from './shopifyDiscovery';
import { runShoppingTurn } from './runShoppingTurn';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useChatStore.getState().resetForGuest();
});

const name = 'Supergoop Unseen Sunscreen SPF 50';
const title = 'Supergoop! Unseen Sunscreen SPF 50';
const prompt = name + ' 1.7 fl oz';
const variant = 'gid://shopify/ProductVariant/452';
const row = {
  source: 'shopify_global_catalog', title, product_id: 'gid://shopify/p/abc',
  variant_id: variant, source_variant_id: variant + '?shcgid=123&shclid=456',
  options: [{name: 'Size', label: '1.7 fl oz'}],
  seller_domain: 'shop.example.org', seller_name: 'Example Beauty',
  product_url: 'https://shop.example.org/products/unseen?variant=452&shcgid=123&shclid=456',
  price: 38, currency: 'USD', in_stock: true,
};
const offer = (changes = {}) => shopifyResults({market: 'US', products: [{...row, ...changes}]}, Date.now())[0];
const internal = (title: string, index = 0): ProductResponse => ({
  product_id: 'sig_' + index, title, description: '', price: 12, currency: 'USD', in_stock: true,
});
const deps = (products: ProductResponse[] = [], external: ProductResponse[] = [offer()]) => ({
  search: vi.fn().mockResolvedValue({products, page_info: { has_more: true }}),
  discover: vi.fn().mockResolvedValue(external), readPdp: vi.fn().mockResolvedValue(undefined),
});
const run = (query: string, dependencies = deps(), market = 'US') =>
  runShoppingTurn(query, newShoppingTask(), deriveBrief(query), {metadata: {market}}, dependencies);

describe('US Shopping Agent discovery', () => {
  it.each([name, 'Find ' + name, prompt])('retrieves the entire identity for %s and ranks before the limit', async query => {
    const dependencies = deps(Array.from({length: 12}, (_, i) => internal('Supergoop! PLAY Face Lotion SPF 50', i)));
    const { message } = await run(query, dependencies);
    expect(dependencies.search.mock.calls[0][0]).toBe(name);
    expect(dependencies.discover.mock.calls[0][0]).toBe(name);
    expect(dependencies.readPdp).not.toHaveBeenCalled();
    expect(message.products?.map(p => p.title)).toEqual([title]);
    expect(message.recommendation_paging).toBeUndefined();
    expect(message.decision?.items[0]).toMatchObject({ size: '1.7 fl oz', eligibility: 'unverified', variantId: variant });
    expect(message.decision?.items[0].price).toContain('38.00');
  });

  it.each([
    ['Sony WH-1000XM5', 'Sony WH-1000XM4', 'Sony WH-1000XM5 wireless headphones'],
    ['AirPods Pro 2', 'AirPods Pro 2 case', 'Apple AirPods Pro 2'],
    ['Nike Air Max 90 size 10', 'Nike Air Max 95', 'Nike Air Max 90'],
    ['e.l.f. Power Grip Primer', 'e.l.f. Power Grip Setting Spray', 'e.l.f. Power Grip Primer'],
    ['Dr.Jart+ Cicapair Tiger Grass', 'Dr.Jart+ Ceramidin', 'Dr. Jart+ Cicapair Tiger Grass'],
    [name, 'Supergoop! Unseen Sunscreen SPF 40 50 ml', title],
    [name, 'Supergoop! Unseen Sunscreen Body SPF 50', title],
  ])('keeps the named product and excludes conflicting identities for %s', (q, wrong, right) => {
    const correct = internal(right, 2);
    expect(rankCandidates([internal(wrong),correct], deriveBrief(q))).toEqual([correct]);
  });

  it('accepts separate brand metadata but never recommends a near miss as the exact item', async () => {
    const { message } = await run(name, deps([internal('PLAY sunscreen SPF 50')], []));
    expect(message.content).toMatch(/couldn’t match/);
    const match = {...internal('Unseen Sunscreen SPF50'), brand: 'Supergoop!'};
    expect(rankCandidates([match], deriveBrief(name))).toEqual([match]);
  });

  it('keeps the matched size before missing evidence and excludes an explicit conflict', async () => {
    const incorrect = {...internal(title, 1), attributes: {size: '0.5 fl oz'}};
    const result = await run(prompt, deps([incorrect, internal(title)]));
    expect(result.message.products?.map(p => p.product_id)).toEqual([row.product_id, 'sig_0']);
    expect(result.message.decision?.items[1].eligibility).toBe('unverified');
    expect(result.message.decision?.items[1].missing.join(' ')).toContain('1.7 fl oz');
  });

  it('checks explicit variant conflicts, stock and budgets before truncating the list', async () => {
    for (const changes of [{ price: 40 }, { in_stock: false }, { options: [{ name: 'Size', label: '0.5 fl oz' }] }]) {
      const {message} = await run(prompt + ' under $40', deps([], [offer(changes)]));
      expect(message.products).toEqual([]);
    }
    expect(sizeMatch('1.7 fl oz','1.70 Fl. Oz.')).toBe('match');
    expect(sizeMatch('size 10','10.5')).toBe('conflict');
    expect(sizeMatch('US size 9','US 9')).toBe('match');
    expect(sizeMatch('1.7 fl oz','50 ml')).toBe('unknown');
  });

  it('deduplicates repeated rows while preserving distinct store and variant offers', async () => {
    const second = offer({ variant_id: variant+'1', source_variant_id: variant+'1', product_url: row.product_url.replace('452','4521') });
    const {message} = await run(name, deps([], [offer(),offer(),second]));
    expect(message.products?.map(p => p.variant_id)).toEqual([variant,variant+'1']);
  });

  it('interleaves equally relevant offers without losing the second provider', () => {
    const indexed = Array.from({length: 12}, (_, i) => internal('Supergoop PLAY sunscreen', i));
    expect(rankCandidates([...indexed, offer()], deriveBrief('sunscreen'))[1].source).toBe(row.source);
  });

  it.each([
    ['airpods pro', 'Samsung Galaxy S24'],
    ['sony headphones', 'AirPods Pro 2'],
    ['AirPods Pro 2', 'AirPods Pro 2 Charger'],
    ['AirPods Pro 2', 'Battery for AirPods Pro 2'],
    ['Sony WH-1000XM5', 'Sony WH-1000XM5 Ear Pads'],
  ])('does not return an accessory or unrelated product for %s', async (query, wrong) => {
    const result = await run(query, deps([internal(wrong)], []));
    expect(result.message.products?.length || 0).toBe(0);
  });

  it.each([
    {title: title + ' 0.5 fl oz', variant_title: 'Blue', options: []},
    {variant_title: '0.5 fl oz'},
    {options: [{name:'Size',label:'1.7 fl oz'}, {name:'Volume',label:'0.5 fl oz'}]},
  ])('excludes conflicting size evidence across title, option and variant %j', async conflict => {
    expect((await run(prompt, deps([], [offer(conflict)]))).message.products).toEqual([]);
  });

  it('prioritizes the required size before the gateway limit while preserving the search name', async () => {
    const post = vi.fn().mockResolvedValue(Response.json({market:'US',products:[row]}));
    vi.stubGlobal('fetch', post);
    const result = await runShoppingTurn(prompt, newShoppingTask(), deriveBrief(prompt), {}, {...deps(), discover: searchShopify});
    expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({query:name, market:'US', requested_size:'1.7 fl oz'});
    expect(result.message.products?.[0].variant_id).toBe(row.variant_id);
  });

  it('keeps US 10 while rejecting contradictory size and color evidence', async () => {
    const shoe = 'Nike Air Max 90';
    const size = {name: 'Size', label: 'US 10'};
    const turn = async (info: object) => (await run(shoe + ' in red size 10', deps([], [offer({title:shoe, ...info})]))).message.products;
    expect(await turn({options:[size,{name:'Color',label:'Red'}]})).toHaveLength(1);
    for (const wrong of [
      {options:[size,{name:'Color',label:'Blue'}]},
      {options:[size,{name:'Size',label:'8'}]},
      {options:[],title:shoe+' size 9'},
      {options:[],variant_title:'Black / 9'},
    ]) expect((await turn(wrong))?.length || 0).toBe(0);
  });

  it('does not repeat the product title as a variant size', async () => {
    const result = await run(name, deps([], [offer({options:[],variant_title:title})]));
    expect(result.message.decision?.items[0].size).toBe('Size not provided');
  });

  it.each(['Compare the first two','Compare both','Is the first one in stock?', 'Check ingredient evidence'])(
    'never replaces expired numbered references while answering %s', async q => {
      const dependencies = deps();
      const brief = deriveBrief(prompt);
      await runShoppingTurn(q, {...newShoppingTask(),brief},deriveBrief(q,brief),{},dependencies);
      expect(dependencies.search).not.toHaveBeenCalled();
      expect(dependencies.discover).not.toHaveBeenCalled();
    },
  );

  it('blocks catalog-only paging for an SPF-constrained category', async () => {
    const result = await run('Find sunscreen SPF 50', deps([internal(title)], []));
    expect(result.message.recommendation_paging).toBeUndefined();
  });

  it('starts both searches without waiting and tolerates either outage', async () => {
    const first = deps();
    let reject!: (reason: Error) => void;
    first.search.mockReturnValue(new Promise((_, fail) => { reject = fail; }));
    const pending = run(name, first);
    expect(first.discover).toHaveBeenCalledOnce();
    reject(new Error('offline'));
    expect((await pending).message.products?.[0].product_id).toBe(row.product_id);
    const second = deps([internal(title)]);
    second.discover.mockRejectedValue(new Error('disabled'));
    expect((await run(name, second)).message.products?.[0].product_id).toBe('sig_0');
  });

  it('never uses Shopify for non-US requests, link intake, or personal input', async () => {
    const dependencies = deps();
    await run(name, dependencies, 'SG');
    await run(row.product_url, dependencies);
    await run('Find ' + name + ' for buyer@example.org', dependencies);
    expect(dependencies.search).toHaveBeenCalledOnce();
    expect(dependencies.discover).not.toHaveBeenCalled();
  });

  it('keeps only the product query and market in a noncacheable same-origin read', async () => {
    const post = vi.fn().mockResolvedValue(Response.json({market: 'US', products: [row]}));
    vi.stubGlobal('fetch', post);
    expect((await searchShopify(name))[0].product_url).toBe(row.product_url);
    expect(post).toHaveBeenCalledWith('/api/shopping/discovery', expect.objectContaining({
      cache:'no-store', redirect:'error', body: JSON.stringify({query:name,market:'US'}),
    }));
  });

  it.each([
    {product_url:'https://othershop.example.org/products/unseen'},
    {product_url:row.product_url + '&variant=451'}, {product_url:row.product_url.replace('452','453')},
    {product_url:'http://shop.example.org/products/unseen'}, {product_url:'https://shop.example.org/checkouts/test'},
    {currency:'SGD'}, {variant_id: 'invalid'}, {source_variant_id:variant+'1'},
  ])('drops malformed and ambiguous listings %j', changes => {
    expect(offer(changes)).toBeUndefined();
  });

  it('presents the original seller link, no internal PDP or save action, and expires the listing', async () => {
    vi.useFakeTimers();
    const {message} = await run(prompt);
    render(<DecisionComparison report={message.decision!} onSave={vi.fn()} />);
    expect(screen.getByRole('link')).toHaveAttribute('href', row.product_url);
    expect(screen.queryByText('View product details')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    act(() => { vi.advanceTimersByTime(600001); });
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText(/refresh these store listings/)).toBeInTheDocument();
  });

  it('keeps transient seller rows and contact details out of chat persistence', async () => {
    const {message,taskPatch} = await run(prompt);
    const store = useChatStore.getState();
    const identity = store.beginRequest(prompt,deriveBrief(prompt));
    store.completeRequest(identity,message,taskPatch);
    store.toggleSaved(message.products![0]);
    store.updateTask({draft:'buyer@example.org'});
    const persisted = localStorage.getItem('pivota-chat-storage')!;
    expect(persisted).toContain('1.7 fl oz');
    expect(persisted).not.toMatch(/shop\.example|shopify|shclid|buyer@/);
    expect(useChatStore.getState().tasks[identity.conversationId].displayedProducts).toHaveLength(1);
  });
});
