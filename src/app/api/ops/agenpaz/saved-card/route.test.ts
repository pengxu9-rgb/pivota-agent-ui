// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sampleLink } from '@/lib/agenpazTrial/display';
import { POST as hosted } from '../route';
import { POST } from './route';

const secret = 'e'.repeat(64);
const host = '127.0.0.1:40162';
const origin = 'http://' + host;
const rpc = vi.fn<typeof fetch>();
const status = { op: 'status' };
const prepare = { op: 'prepare', entry: 'link', scenario: 'success', product_url: sampleLink };
const confirm = { op: 'confirm', review_id: 'a'.repeat(32) };
const review = {
  state: 'review', entry: 'link', scenario: 'success', review_id: confirm.review_id,
  merchant: 'store.example', product_name: 'New Shade', variant_title: 'Blue', quantity: 2, unit_minor: 2325,
  shipping_minor: 100, tax_minor: 399, total_minor: 5149, currency: 'USD', network: 'Visa', last4: '4242',
  ship_to: '77 Needle Lane, Needleton, TX 78799', expires_at: Math.floor(Date.now() / 1000) + 300,
};

function request(body: unknown, cookie = '', headers: Record<string, string> = {}) {
  return new NextRequest(origin + '/api/ops/agenpaz/saved-card', {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', host, origin, cookie, ...headers },
  });
}
async function begin() {
  const response = await POST(request(status));
  const cookie = response.headers.get('set-cookie')!;
  expect(cookie).toMatch(/HttpOnly/i);
  expect(cookie).toMatch(/SameSite=strict/i);
  expect(cookie).toContain('Path=/api/ops/agenpaz/saved-card');
  expect(response.headers.get('cache-control')).toContain('no-store');
  return cookie.split(';')[0];
}
beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('NEXT_PUBLIC_AGENPAZ_TRIAL', '1');
  vi.stubEnv('PSA_TRIAL_ENABLED', '1');
  vi.stubEnv('PSA_SAVED_CARD_TRIAL', '1');
  vi.stubEnv('PSA_TRIAL_UI_PORT', '40162');
  vi.stubEnv('PSA_TRIAL_PORT', '41766');
  vi.stubEnv('PSA_BUYER_PORT', '41788');
  vi.stubEnv('PSA_TRIAL_SECRET', secret);
  rpc.mockReset().mockImplementation(async () => Response.json({state: 'idle'}));
  vi.stubGlobal('fetch', rpc);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it.each([
  ['NODE_ENV', 'production'], ['NEXT_PUBLIC_AGENPAZ_TRIAL', '0'], ['PSA_SAVED_CARD_TRIAL', ''],
  ['PSA_TRIAL_ENABLED', 'false'], ['PSA_TRIAL_UI_PORT', '80'], ['PSA_TRIAL_PORT', '40162'],
  ['PSA_TRIAL_PORT', '8080@external.example'], ['PSA_TRIAL_SECRET', 'invalid'],
])('stays unavailable with %s set to %s', async (key, value) => {
  vi.stubEnv(key, value);
  expect((await POST(request(status))).status).toBe(404);
  expect(rpc).not.toHaveBeenCalled();
});

it('isolates the hosted trial and refuses cross-origin and malformed calls', async () => {
  expect((await hosted(request(status))).status).toBe(404);
  const foreign: Record<string, string>[] = [{host:'other.example'}, {origin:'null'}, {'sec-fetch-site':'cross-site'}];
  for (const headers of foreign) {
    expect((await POST(request(status, '', headers))).status).toBe(403);
  }
  expect((await POST(request(confirm))).status).toBe(409);
  const cookie = await begin();
  expect((await POST(request(prepare, cookie + '0'))).status).toBe(409);
  for (const body of [
    {...prepare, product_url:'https://other.example'}, {...prepare, entry:'agent'}, {...prepare, scenario:'live'},
    {...prepare, quantity:1}, {...confirm,approved:true}, {...confirm, owner:'someone'}, {...confirm, total_minor:1},
    {op:'confirm',last4:'4242'}, {op:'yes'}, 'yes', 'a'.repeat(5000), {op:'pay'}, {op:'start'}, {op:'open'},
  ]) expect((await POST(request(body, cookie))).status).toBe(400);
  expect(rpc).toHaveBeenCalledTimes(1);
});

it('binds each session to its own synthetic owner and strips all incoming credentials', async () => {
  const cookie = await begin();
  const input = request(prepare, cookie + '; session=private', { authorization: 'Bearer private' });
  rpc.mockResolvedValueOnce(Response.json(review));
  expect(await (await POST(input)).json()).toEqual(review);
  const owner = JSON.parse(String(rpc.mock.calls[0][1]?.body)).owner;
  expect(owner).toMatch(/^[0-9a-f]{64}$/);
  expect(cookie).not.toContain(owner);
  expect(rpc.mock.calls[1]).toMatchObject(['http://127.0.0.1:41766/saved-card', {
    redirect: 'error', cache: 'no-store',
  }]);
  expect(JSON.parse(String(rpc.mock.calls[1][1]?.body))).toEqual({owner, ...prepare});
  expect(rpc.mock.calls[1][1]?.headers).toEqual({ 'Content-Type':'application/json', Authorization:'Bearer '+secret });
  rpc.mockResolvedValueOnce(Response.json({...review,state:'completed'}));
  expect((await POST(request(confirm,cookie))).status).toBe(200);
  expect(JSON.parse(String(rpc.mock.calls[2][1]?.body))).toEqual({owner,...confirm});
  await begin();
  expect(JSON.parse(String(rpc.mock.calls[3][1]?.body)).owner).not.toBe(owner);
});

it('rejects unexpected upstream fields, wrong quote, action, scope and state', async () => {
  const cookie = await begin();
  for (const value of [
    {...review, token:'sensitive'}, {...review, total_minor:1}, {...review, last4:'1111'},
    {...review, scenario:'challenge'}, {...review,entry:'catalog'}, {...review,state:'completed'},
    {...review, expires_at:-1}, {...review, state:'unknown'}, {state:'idle',url:'https://example.test'},
  ]) {
    rpc.mockResolvedValueOnce(Response.json(value));
    const res = await POST(request(prepare,cookie));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({state:'unavailable'});
  }
  for (const value of [
    review, {...review, state:'completed', review_id:'b'.repeat(32)}, {...review, state:'declined'},
    {...review, scenario:'challenge', state:'completed'},
  ]) {
    rpc.mockResolvedValueOnce(Response.json(value));
    expect((await POST(request(confirm,cookie))).status).toBe(502);
  }
  rpc.mockResolvedValueOnce(Response.json({internal:'hidden'}, {status:409}));
  const result = await POST(request(confirm,cookie));
  expect(result.status).toBe(409);
  expect(await result.json()).toEqual({state:'unavailable'});
  rpc.mockRejectedValueOnce(new Error('test error'));
  expect((await POST(request(confirm,cookie))).status).toBe(503);
});
