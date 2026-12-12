// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const host = '127.0.0.1:40112';
const origin = 'http://' + host;
const key = 'c'.repeat(64);
const link = 'https://store.example/products/new-shade?variant=89001234567890';
const prepared = {
  state: 'prepared', product_name: 'New Shade', variant_title: 'Blue',
  quantity: 2, unit_minor: 2325, scenario: 'success', intent: '1'.repeat(32),
};
const prepare = { op: 'prepare', scenario: 'success', product_url: link };
const buyerOrigin = 'http://127.0.0.1:41788';
const url = buyerOrigin + '/agenpas/p/pp_' + 'b'.repeat(24) + '?preview=p2.public#t=v1.private.' + 'x'.repeat(43);
const buyer = { ...prepared, state: 'buyer_page', url };
const card = {
  title: 'Review your purchase on AgenPaz',
  description: 'store.example · 2 items',
  image: buyerOrigin + '/agenpas/assets/agenpaz-link-preview-1200x630-white.png',
};
const unfurl = () => new Response(Object.entries(card)
  .map(([name,value]) => '<meta property="og:' + name + '" content="' + value + '">').join('\n'),
  {headers:{'content-type':'text/html'}});
const form = { 'content-type':'application/x-www-form-urlencoded' };
const started = { ...prepared, state: 'buyer_page', ceiling_minor: 6348 };
const completed = { ...started, state: 'completed', total_minor: 5149 };
const mock = vi.fn<typeof fetch>();

function call(input: unknown, cookie = '', headers: Record<string, string> = {}) {
  return POST(new NextRequest(origin + '/api/ops/agenpaz', {
    method: 'POST', body: typeof input === 'string' ? input : JSON.stringify(input),
    headers: { host, origin, cookie, 'content-type': 'application/json', ...headers },
  }));
}
async function begin() {
  const response = await call({ op: 'status' });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const value = response.headers.get('set-cookie')!;
  expect(value).toMatch(/HttpOnly/);
  expect(value).toMatch(/SameSite=strict/i);
  expect(value).toContain('Path=/api/ops/agenpaz');
  return value.split(';')[0];
}
beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('NEXT_PUBLIC_AGENPAZ_TRIAL', '1');
  vi.stubEnv('PSA_TRIAL_ENABLED', '1');
  vi.stubEnv('PSA_TRIAL_UI_PORT', '40112');
  vi.stubEnv('PSA_TRIAL_PORT', '40113');
  vi.stubEnv('PSA_TRIAL_SECRET', key);
  vi.stubEnv('PSA_BUYER_PORT', '41788');
  mock.mockReset().mockImplementation(async () => Response.json({ state: 'idle' }));
  vi.stubGlobal('fetch', mock);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('local fixture boundary', () => {
  it.each([
    ['NODE_ENV', 'production'], ['PSA_TRIAL_ENABLED', 'true'], ['NEXT_PUBLIC_AGENPAZ_TRIAL', ''],
    ['PSA_TRIAL_UI_PORT', '443'], ['PSA_TRIAL_PORT', '40112'], ['PSA_TRIAL_PORT', '65536'],
    ['PSA_BUYER_PORT','40112'], ['PSA_BUYER_PORT','40113'], ['PSA_BUYER_PORT',''], ['PSA_TRIAL_PORT', '80/redirect'], ['PSA_TRIAL_SECRET', 'missing'],
  ])('stays dark with %s = %s', async (name, value) => {
    vi.stubEnv(name, value);
    expect((await call({ op: 'status' })).status).toBe(404);
    expect(mock).not.toHaveBeenCalled();
  });

  it.each<Record<string, string>>([{ host: 'foreign.example' }, { origin: 'null' }, { origin: 'http://localhost:40112' },
    { 'sec-fetch-site': 'cross-site' }])('denies another origin or host', async (headers) => {
    expect((await call({ op:'status' }, '', headers)).status).toBe(403);
    expect(mock).not.toHaveBeenCalled();
  });

  it('requires a signed test identity, refuses arbitrary operations, fields and oversized requests', async () => {
    const cookie = await begin();
    expect((await call(prepare)).status).toBe(409);
    expect((await call(prepare, cookie + 'x')).status).toBe(409);
    for (const input of [{ op:'pay' }, { ...prepare, owner:'victim' }, { ...prepare, quantity: 3 },
      { ...prepare, price:1 }, { op:'approve', intent:'wrong' }, { op:'start', intent:prepared.intent, rail:'default' },
      { ...prepare, product_url:'x'.repeat(5000) }, 'null', '{broken']) {
      expect((await call(input, cookie)).status).toBe(400);
    }
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('drops tracking before transport and never forwards browser headers or credentials', async () => {
    const cookie = await begin();
    mock.mockResolvedValueOnce(Response.json({ ...prepared, token:'leaked', customer_email:'secret@example.test' }));
    const response = await call({ ...prepare, product_url:link + '&utm_campaign=private' },
      cookie + '; acc_access_token=do-not-forward', { authorization:'Bearer browser' });
    expect(await response.json()).toEqual(prepared);
    const [url, options] = mock.mock.calls[1];
    expect(url).toBe('http://127.0.0.1:40113/trial');
    expect(options?.headers).toEqual({ 'Content-Type':'application/json', Authorization:'Bearer ' + key });
    expect(options?.redirect).toBe('error');
    const owner = JSON.parse(String(mock.mock.calls[0][1]?.body)).owner;
    expect(owner).toMatch(/^[a-f0-9]{64}$/);
    expect(cookie).not.toContain(owner);
    expect(JSON.parse(String(options?.body))).toEqual({ ...prepare, owner });
    expect(response.headers.get('set-cookie')).toBeNull();
    await begin();
    expect(JSON.parse(String(mock.mock.calls[2][1]?.body)).owner).not.toBe(owner);
  });

  it.each(['https://other.example/products/new-shade', link + '&variant=89001234567890',
    link + '#variant=2', link + '&email=someone', link + '\n', link.replace('variant', '%76ariant'),
    'https://store.example/cart/123:1'])('does not send a non-fixture URL', async (product_url) => {
    const cookie = await begin();
    expect(await (await call({ ...prepare, product_url }, cookie)).json()).toEqual({ state:'unsupported' });
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('uses the optional catalog only on demand and returns one fixed sample link', async () => {
    const cookie = await begin();
    const hit = { state:'catalog', product_url:link, product_name:'New Shade', variant_title:'Blue' };
    mock.mockResolvedValueOnce(Response.json({...hit, token:'hidden'}));
    expect(await (await call({op:'catalog'}, cookie)).json()).toEqual(hit);
    mock.mockResolvedValueOnce(Response.json({...hit, product_url:link+'0'}));
    expect((await call({op:'catalog'}, cookie)).status).toBe(502);
  });

  it('reads the public preview without the buyer token and only hands off via deliberate form navigation', async () => {
    const cookie = await begin();
    mock.mockResolvedValueOnce(Response.json(buyer)).mockResolvedValueOnce(unfurl());
    const response = await call({ op:'start', intent:prepared.intent }, cookie);
    expect(await response.json()).toEqual({ ...prepared, state:'buyer_page', card });
    expect(mock.mock.calls[2][0]).toBe(url.split('#')[0]);
    expect(mock.mock.calls[2][1]).not.toHaveProperty('headers');
    expect(mock.mock.calls[2][1]?.redirect).toBe('error');
    for (const op of ['approve','open']) {
      expect((await call({op, intent:prepared.intent},cookie)).status).toBe(400);
    }
    const data = 'intent=' + prepared.intent;
    expect((await call(data, '', form)).status).toBe(409);
    expect((await call(data + '&approve=1', cookie, form)).status).toBe(400);
    expect((await call(data, cookie, {...form,origin:'null'})).status).toBe(403);
    mock.mockResolvedValueOnce(Response.json(buyer));
    const redirect = await call(data, cookie, form);
    expect(redirect.status).toBe(303);
    expect(redirect.headers.get('location')).toBe(url);
    expect(redirect.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await redirect.text()).toBe('');
    mock.mockResolvedValueOnce(Response.json(completed));
    expect((await call(data, cookie, form)).status).toBe(409);
  });

  it('rejects another buyer origin, changed path, invalid preview, missing fragment or wrong intent', async () => {
    const cookie = await begin();
    const open = () => call('intent=' + prepared.intent, cookie, form);
    for (const invalid of [url.replace(buyerOrigin, 'https://host.example'), url.replace('41788', '40112'),
      url.replace('/agenpas/', '/other/'), url.split('#')[0], url + '&leak', url.replace('?preview=', '?redirect=')]) {
      mock.mockResolvedValueOnce(Response.json({...buyer, url:invalid}));
      expect((await open()).status).toBe(502);
    }
    mock.mockResolvedValueOnce(Response.json({...buyer, intent:'2'.repeat(32)}));
    expect((await open()).status).toBe(502);
    mock.mockResolvedValueOnce(Response.json(buyer)).mockResolvedValueOnce(
      new Response('<meta property="og:image" content="https://external.example">',{headers:{'content-type':'text/html'}}));
    expect((await call({op:'status'},cookie)).status).toBe(502);
  });

  it('validates the receipt projection and never supplies a buyer URL on completion', async () => {
    const cookie = await begin();
    mock.mockResolvedValueOnce(Response.json({...completed,url}));
    expect(await (await call({op:'status'},cookie)).json()).toEqual(completed);
    for (const change of [{ total_minor:5000 }, { scenario:'hold' },
      { quantity:3 }, { ceiling_minor:6400 }, { unit_minor:true }, { state:'payment_received' }]) {
      mock.mockResolvedValueOnce(Response.json({ ...completed, ...change }));
      const resp = await call({op:'status'}, cookie);
      expect(resp.status).toBe(502);
      expect(await resp.json()).toEqual({ state:'unavailable' });
    }
  });

  it('keeps missing-order state and removes stale buyer actions', async () => {
    const cookie = await begin();
    const held = { ...started, state:'held', scenario:'hold' };
    mock.mockResolvedValueOnce(Response.json({ ...held, agenpas_url:'https://invalid.example#secret', retry_allowed:true }));
    expect(await (await call({ op:'status' }, cookie)).json()).toEqual(held);
  });

  it('does not retry ambiguous writes or disclose upstream errors', async () => {
    const cookie = await begin();
    mock.mockRejectedValueOnce(Error('pii'));
    const response = await call({ op:'start', intent:prepared.intent }, cookie);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ state:'unavailable' });
    expect(mock).toHaveBeenCalledTimes(2);
  });
});
