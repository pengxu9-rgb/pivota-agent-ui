// @vitest-environment node
import { createHmac, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST } from './route';

const aliasKey = 'a'.repeat(32);
const secret = 's'.repeat(32);
const canary = 't'.repeat(32);
const gateway = 'https://gateway.pivota.cc/shopping-agent/offer-trace';
const accounts = 'https://api.pivota.cc/accounts';
const event = {
  event: 'selected', entry_mode: 'recommendation', provider: 'pivota',
  request_id: randomUUID(), action_id: randomUUID(), rank: 1, quantity: 2,
  product_ref: 'f'.repeat(64), merchant_ref: 'd'.repeat(64),
  price_minor: 4500, currency: 'USD',
};
const upstream = vi.fn<typeof fetch>();
const hmac = (key: string, domain: string, text: string) =>
  createHmac('sha256', key).update('pivota-shopping:v1:' + domain + '|' + text).digest('hex');
function tester(age = 0) {
  const msg = 'v1.' + (Math.floor(Date.now() / 1000) - age) + '.' + 'd'.repeat(32);
  return '__Secure-pv_offer_trace=' + msg + '.' + hmac(canary, 'canary', msg);
}
function request(body: unknown = [event], headers: Record<string, string> = {}) {
  return new Request('https://agent.pivota.cc/api/shopping/offer-trace', {
    method: 'POST', headers: {
      origin: 'https://agent.pivota.cc', host: 'agent.pivota.cc', 'sec-fetch-site': 'same-origin',
      cookie: tester(), 'content-type': 'application/json', authorization: 'Bearer user', ...headers,
    }, body: JSON.stringify(body),
  });
}
beforeEach(() => {
  vi.stubGlobal('fetch', upstream.mockReset());
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('SHOPPING_AGENT_OFFER_TRACE_SECRET', secret);
  vi.stubEnv('SHOPPING_AGENT_OFFER_TRACE_ALIAS_KEY', aliasKey);
  vi.stubEnv('SHOPPING_AGENT_OFFER_TRACE_CANARY_KEY', canary);
  vi.stubEnv('SHOPPING_AGENT_OFFER_TRACE_ENABLED', '1');
  vi.stubEnv('SHOP_UPSTREAM_API_URL', 'https://gateway.pivota.cc');
  vi.stubEnv('ACCOUNTS_UPSTREAM_BASE', accounts);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('stays dark and requires independent secrets, signed tester access, origin, market and a pinned destination', async () => {
  vi.stubEnv('SHOPPING_AGENT_OFFER_TRACE_ENABLED', '');
  expect((await POST(request())).status).toBe(404);
  vi.stubEnv('SHOPPING_AGENT_OFFER_TRACE_ENABLED', '1');
  for (const cookie of ['', tester() + 'x', tester(900), tester(-30), tester() + '; ' + tester(), tester() + '; pv_market=JP']) {
    expect((await POST(request(undefined, {cookie}))).status).toBe(403);
  }
  expect((await POST(request(undefined, {origin: 'https://evil.example'}))).status).toBe(403);
  expect((await POST(request(undefined, {'sec-fetch-site': 'cross-site'}))).status).toBe(403);
  vi.stubEnv('SHOP_UPSTREAM_API_URL', 'https://gateway.pivota.cc.evil.example');
  expect((await POST(request())).status).toBe(403);
  vi.stubEnv('SHOPPING_AGENT_OFFER_TRACE_ALIAS_KEY', secret);
  expect((await POST(request())).status).toBe(404);
  expect(upstream).not.toHaveBeenCalled();
});

it('only authenticates the accounts cookie and emits independent HMACs, with no session details in the response', async () => {
  upstream.mockResolvedValueOnce(Response.json({user:{ id:'uid_007', is_guest:false, email:'secret@example.org' }}))
    .mockResolvedValueOnce(new Response('never relay', {status:202}));
  const res = await POST(request(undefined, {cookie: tester() + '; sid=other; acc_access_token=private.jwt'}));
  expect(res.status).toBe(202);
  expect(await res.text()).toBe('');
  expect(res.headers.get('cache-control')).toContain('no-store');
  expect(upstream.mock.calls[0][0]).toBe(accounts + '/auth/me');
  expect(upstream.mock.calls[0][1]?.headers).toEqual({cookie:'acc_access_token=private.jwt'});
  const [url, init] = upstream.mock.calls[1];
  expect(url).toBe(gateway);
  expect(init?.headers).toEqual({'Content-Type':'application/json', Authorization:'Bearer ' + secret});
  expect(JSON.parse(String(init?.body))).toEqual({
    ...event, market:'US', is_test:true, actor_alias:hmac(aliasKey,'actor','uid_007'),
    product_ref:hmac(aliasKey,'product_ref',event.product_ref),
    merchant_ref:hmac(aliasKey,'merchant_ref',event.merchant_ref),
  });
  expect(JSON.stringify(init)).not.toMatch(/uid_007|private.jwt|@example|pv_offer_trace|sid=/);
  expect(init).toMatchObject({redirect:'error', cache:'no-store'});
});

it('never invents guest traffic during an account service outage or follows a misconfigured upstream', async () => {
  upstream.mockResolvedValueOnce(new Response('', {status:503}));
  const headers = {cookie: tester() + '; acc_access_token=private.jwt'};
  expect((await POST(request(undefined, headers))).status).toBe(503);
  vi.stubEnv('ACCOUNTS_UPSTREAM_BASE','https://evil.example/accounts');
  expect((await POST(request(undefined, headers))).status).toBe(503);
  expect(upstream).toHaveBeenCalledOnce();
});

it('refuses browser identity, origin URLs, raw or unbounded identifiers, fake results and unrelated batches before any authentication call', async () => {
  for (const patch of [
    {actor_alias:'a'.repeat(64)}, {is_test:false}, {market:'US'}, {uid:'abc'}, {url:'https://store.example/'},
    {merchant_ref:'raw'}, {provider:'shopify_global'}, {request_id:'not-id'}, {event:'payment_succeeded'},
    {price_minor:-5}, {currency:'EUR'}, {rank:1.5}, {quantity:0}, {event:'checkout_started'},
  ]) expect((await POST(request([{...event,...patch}]))).status).toBe(400);
  for (const invalid of [null, [], 'x'.repeat(18000), [event,event], Array(13).fill({...event,event:'rendered'})]) {
    expect((await POST(request(invalid))).status).toBe(400);
  }
  expect(upstream).not.toHaveBeenCalled();
});

it('keeps batch events flat for the gateway, guest-scoped and bounded to four concurrent forwards', async () => {
  const batch = Array.from({length:12}, (_,i) => ({...event,event:'rendered',action_id:randomUUID(),rank:i+1}));
  let active = 0, peak = 0;
  upstream.mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return new Response(null, {status:202});
  });
  expect((await POST(request(batch))).status).toBe(202);
  expect(peak).toBe(4);
  expect(upstream).toHaveBeenCalledTimes(12);
  for (const [i,[url,init]] of upstream.mock.calls.entries()) {
    expect(url).toBe(gateway);
    const data = JSON.parse(String(init?.body));
    expect(data.action_id).toBe(batch[i].action_id);
    expect(data).not.toHaveProperty('actor_alias');
  }
});
