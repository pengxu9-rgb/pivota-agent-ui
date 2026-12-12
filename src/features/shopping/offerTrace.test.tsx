import React, { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DecisionComparison } from '@/components/chat/DecisionComparison';
import { useAuthStore } from '@/store/authStore';
import { deriveBrief, type DecisionReport } from './model';
import { advisoryOrderTrace, deliveredOffers, openedOffer, requestOfferTrace, selectedOffer } from './offerTrace';
import type { OfferTraceEvent } from './offerTraceContract';
import { shopifyResults } from './shopifyDiscovery';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
const post = vi.fn<typeof fetch>();
const item = { product_id:'item_1', merchant_id:'seller_A', variant_id:'blue', offer_id:'offer_1', quantity:1, unit_price:38, currency:'USD' };
const query = 'Find sunscreen';
const providerUrl = 'https://merchant.example/products/model?variant=123&shcgid=private';
function report(shopify = false): DecisionReport {
  const product = shopify ? shopifyResults({market:'US',products:[{
    source:'shopify_global_catalog', product_url:providerUrl, product_id:'gid://shopify/p/card',
    variant_id:'gid://shopify/ProductVariant/123', source_variant_id:'gid://shopify/ProductVariant/123?shcgid=private',
    title:'Product', seller_domain:'merchant.example', currency:'USD', price:38, options:[],
  }]}, Date.now())[0] : { ...item, title:'Product', description:'', price:38, in_stock:true };
  return {summary:'Demo', compared:false, items:[{
    product, eligibility:'unverified', fragrance:'unverified', size:'', price:'$38', retailer:'Seller',
    ingredientEvidence:'', sources:[], alternatives:[], missing:[], tradeoffs:[],
  }]};
}
function events() {
  return post.mock.calls.flatMap(([,init]) => JSON.parse(String(init?.body)) as OfferTraceEvent[]);
}
function request() {
  return requestOfferTrace(query, crypto.randomUUID(), {intent:''});
}
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SHOPPING_AGENT_OFFER_TRACE_ENABLED', '1');
  vi.stubGlobal('fetch', post.mockReset().mockResolvedValue(new Response(null,{status:202})));
  window.history.replaceState({}, '', '/');
  push.mockReset();
  useAuthStore.getState().clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  useAuthStore.getState().clear();
  document.cookie = 'pv_market=; Max-Age=0';
  window.history.replaceState({}, '', '/');
});

it('is silent by default and outside US, skips signed links and never sends public URL, UID, prompt or referrer', async () => {
  vi.stubEnv('NEXT_PUBLIC_SHOPPING_AGENT_OFFER_TRACE_ENABLED','');
  expect(request()).toBeUndefined();
  vi.stubEnv('NEXT_PUBLIC_SHOPPING_AGENT_OFFER_TRACE_ENABLED','1');
  document.cookie = 'pv_market=JP';
  expect(request()).toBeUndefined();
  document.cookie = 'pv_market=US';
  const user = {id:'buyer_uid', email:'buyer@example.com', phone:null, is_guest:false, primary_role:'shopper'};
  useAuthStore.getState().setSession({user,memberships:[],active_merchant_id:null});
  for (const input of ['https://pay.pivota.cc/agenpas/p/pp_abc#t=private','Private link hidden',
    'https://merchant.example/products/model?variant=123&redirect=private','buyer@example.com']) {
    requestOfferTrace(input, 'sensitive', {intent:''});
  }
  requestOfferTrace('Please check https://merchant.example/products/model?variant=123', 'shared', {intent:''});
  await waitFor(() => expect(post).toHaveBeenCalledOnce());
  expect(events()[0]).toMatchObject({event:'requested',entry_mode:'external_link'});
  expect(post.mock.calls[0][0]).toBe('/api/shopping/offer-trace');
  expect(post.mock.calls[0][1]).toMatchObject({referrerPolicy:'no-referrer',redirect:'error',credentials:'same-origin'});
  expect(JSON.stringify(post.mock.calls)).not.toMatch(/buyer|variant|merchant|model|Please|private|sensitive|https?:/);
});

it('keeps refinements in the same intent, resets for a new product goal and isolates browser users', async () => {
  const id = crypto.randomUUID();
  const initial = requestOfferTrace(query, id, {intent:''});
  expect(requestOfferTrace('Under $30', id, deriveBrief(query))).toBe(initial);
  expect(requestOfferTrace('Find sneakers', id, deriveBrief(query))).not.toBe(initial);
  await waitFor(() => expect(events()).toHaveLength(2));
  expect(events()[0].request_id).not.toBe(events()[1].request_id);
  useAuthStore.getState().setSession({user:{id:'different',email:null,phone:null,is_guest:false,primary_role:'shopper'},memberships:[],active_merchant_id:null});
  expect(initial?.current()).toBe(false);
});

it('records delivery and one committed render per card, then Shopify outbound only without catalog identifiers', async () => {
  const saved = report(true);
  deliveredOffers(request(), saved);
  await waitFor(() => expect(events()).toHaveLength(2));
  expect(events().map(e => e.event)).not.toContain('rendered');
  render(<StrictMode><DecisionComparison report={saved}/></StrictMode>);
  const anchor = screen.getByRole('link', {name:/selected option/i});
  expect(anchor).toHaveAttribute('href',providerUrl);
  fireEvent.click(anchor);
  await waitFor(() => expect(events()).toHaveLength(4));
  expect(events().map(e => e.event).sort()).toEqual(['delivered','outbound','rendered','requested']);
  expect(new Set(events().slice(1).map(e => e.product_ref)).size).toBe(1);
  expect(JSON.stringify(events())).not.toMatch(/merchant|shcgid|private|gid:|price_minor|selected/);
});

it('does not count a default or PDP visit, links seller change, reuses the choice on Buy and correlates only one exact order', async () => {
  const saved = report();
  deliveredOffers(request(), saved);
  render(<DecisionComparison report={saved}/>);
  fireEvent.click(screen.getByRole('link',{name:'View product details'}));
  window.history.replaceState({}, '', push.mock.calls[0][0]);
  await waitFor(() => expect(events()).toHaveLength(3));
  expect(events().some(e => e.event === 'selected')).toBe(false);
  selectedOffer(item,'selected');
  const switched = {...item, merchant_id:'seller_B', offer_id:'offer_2'};
  selectedOffer(switched,'selected');
  selectedOffer(switched,'checkout_started');
  window.history.replaceState({}, '', '/order');
  await waitFor(() => expect(events()).toHaveLength(6));
  const choices = events().filter(e => e.event === 'selected');
  const first = choices.find(e => !e.prior_action_id)!;
  const second = choices.find(e => e.prior_action_id)!;
  expect(second.prior_action_id).toBe(first.action_id);
  expect(second.merchant_ref).not.toBe(first.merchant_ref);
  expect(second.price_minor).toBe(3800);
  expect(events().find(e => e.event === 'checkout_started')?.choice_action_id).toBe(second.action_id);
  const trace = { offer_trace: {request_id:first.request_id, action_id:second.action_id, entry_mode:'recommendation'} };
  const line = { variant_id: 'blue', unit_price_effective: 38, quantity: 1 };
  const resolved = { merchant_id: 'seller_B', offer_id: 'offer_2', currency: 'USD', lines: [line] };
  await waitFor(() => expect(advisoryOrderTrace([switched], resolved)).toEqual(trace));
  expect(advisoryOrderTrace([switched], resolved)).toEqual(trace);
  for (const wrong of [item, {...switched,variant_id:'red'}, {...switched,unit_price:39}, {...switched,quantity:2}]) {
    expect(advisoryOrderTrace([wrong], resolved)).toEqual({});
  }
  for (const patch of [
    {merchant_id:'seller_A'}, {offer_id:'offer_1'}, {currency:'CAD'}, {lines:[]}, {lines:[line,line]},
    {lines:[{...line,variant_id:'red'}]}, {lines:[{...line,quantity:2}]}, {lines:[{...line,product_id:'other'}]},
  ]) expect(advisoryOrderTrace([switched], {...resolved,...patch})).toEqual({});
  expect(advisoryOrderTrace([{...switched, unit_price:35}], {
    ...resolved, lines:[{...line,unit_price_effective:35}],
  })).toEqual({});
  expect(advisoryOrderTrace([switched,switched], resolved)).toEqual({});
  expect(JSON.stringify(post.mock.calls)).not.toMatch(/seller_A|seller_B|offer_1|offer_2|item_1|blue|\?return/);
});

it('keeps missing acknowledgement and unmatched navigation out of order metadata', async () => {
  post.mockRejectedValue(new Error('offline'));
  const saved = report();
  deliveredOffers(request(), saved);
  openedOffer(saved,0,'/products/item_1?merchant_id=seller_A');
  window.history.replaceState({}, '', '/products/item_1?merchant_id=seller_B');
  selectedOffer(item,'checkout_started');
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  window.history.replaceState({}, '', '/products/item_1?merchant_id=seller_A');
  selectedOffer(item,'checkout_started');
  await waitFor(() => expect(post).toHaveBeenCalledTimes(4));
  window.history.replaceState({}, '', '/order');
  expect(advisoryOrderTrace([item], {...item,lines:[{variant_id:'blue',unit_price_effective:38}]})).toEqual({});
});
