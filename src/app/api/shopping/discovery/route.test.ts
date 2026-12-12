// @vitest-environment node
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const gateway = 'https://gateway.pivota.cc';
const secret = 'd'.repeat(48);
const canaryKey = 'k'.repeat(48);
const query = 'Supergoop! Unseen Sunscreen SPF 50';
const body = { query, market: 'US' };
const item = {
  source: 'shopify_global_catalog', product_id: 'gid://shopify/p/A8sf-Y4',
  variant_id: 'gid://shopify/ProductVariant/45621388012975',
  source_variant_id: 'gid://shopify/ProductVariant/45621388012975?shcgid=123&shclid=456',
  title: query, variant_title: '1.7 fl oz', options: [{ name: 'Size', label: '1.7 fl oz' }],
  seller_domain: 'shop.example.org', seller_name: 'Example Beauty',
  product_url: 'https://shop.example.org/products/unseen-sunscreen?variant=45621388012975&shcgid=123&shclid=456',
  price: 38, currency: 'USD', in_stock: true,
};
const upstream = vi.fn<typeof fetch>();

function canaryCookie(issued: number, key = canaryKey) {
  const signed = 'v1.' + issued + '.' + 'abcd'.repeat(8);
  const mac = createHmac('sha256', key).update('agent.pivota.cc|shopping-discovery|' + signed).digest('hex');
  return '__Secure-pv_discovery=' + signed + '.' + mac;
}

function request(data: unknown = body, headers: Record<string, string> = {}) {
  return new Request('https://agent.pivota.cc/api/shopping/discovery', {
    method: 'POST', body: typeof data === 'string' ? data : JSON.stringify(data),
    headers: { 'content-type': 'application/json', host: 'agent.pivota.cc', origin: 'https://agent.pivota.cc',
      'sec-fetch-site': 'same-origin', cookie: 'pv_market=US; session=private', authorization: 'Bearer user', ...headers },
  });
}

beforeEach(() => {
  vi.stubGlobal('fetch', upstream.mockReset());
  vi.stubEnv('SHOPPING_AGENT_DISCOVERY_ENABLED', '1');
  vi.stubEnv('SHOPPING_AGENT_DISCOVERY_SECRET', secret);
  vi.stubEnv('SHOPPING_AGENT_DISCOVERY_AUDIENCE', 'us-public');
  vi.stubEnv('SHOPPING_AGENT_DISCOVERY_CANARY_KEY', '');
  for (const name of ['SHOP_UPSTREAM_API_URL', 'SHOP_GATEWAY_UPSTREAM_BASE_URL', 'SHOP_GATEWAY_AGENT_BASE_URL']) {
    vi.stubEnv(name, '');
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Shopping Agent discovery proxy', () => {
  it.each(['', 'public', 'US-public', 'us-public ', 'true'])('does not enable a public host for audience %j', async audience => {
    vi.stubEnv('SHOPPING_AGENT_DISCOVERY_AUDIENCE', audience);
    vi.stubEnv('SHOPPING_AGENT_DISCOVERY_CANARY_KEY', canaryKey);
    const cookie = canaryCookie(Math.floor(Date.now() / 1000));
    expect((await POST(request(body, { cookie }))).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('accepts a signed cookie only during the 15-minute window and never forwards or renews it', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SHOPPING_AGENT_DISCOVERY_AUDIENCE', 'canary');
    vi.stubEnv('SHOPPING_AGENT_DISCOVERY_CANARY_KEY', canaryKey);
    const now = 1_800_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now * 1000);
    const valid = canaryCookie(now - 899);
    for (const cookie of ['', 'pv_market=US', valid + '; ' + valid, valid + 'x', valid.replace('abcd', 'abce'),
      canaryCookie(now - 900), canaryCookie(now + 1), canaryCookie(now, secret), 'pv_market=SG; ' + valid]) {
      expect((await POST(request(body, { cookie }))).status).toBe(403);
    }
    expect(upstream).not.toHaveBeenCalled();
    upstream.mockResolvedValueOnce(Response.json({ market: 'US', products: [] }));
    const result = await POST(request(body, { cookie: 'pv_market=US; ' + valid + '; session=other' }));
    expect(result.status).toBe(200);
    expect(result.headers.has('set-cookie')).toBe(false);
    expect(upstream.mock.calls[0][1]?.headers).toEqual({
      'Content-Type': 'application/json', Authorization: 'Bearer ' + secret,
    });
    expect(JSON.stringify(upstream.mock.calls)).not.toContain(valid);
    expect(JSON.stringify(upstream.mock.calls)).not.toContain(canaryKey);
  });

  it('requires a separate strong canary key and rejects access via headers or query string', async () => {
    vi.stubEnv('SHOPPING_AGENT_DISCOVERY_AUDIENCE', 'canary');
    const now = Math.floor(Date.now() / 1000);
    for (const key of ['', 'k'.repeat(31), 'k'.repeat(129), secret]) {
      vi.stubEnv('SHOPPING_AGENT_DISCOVERY_CANARY_KEY', key);
      expect((await POST(request(body, { cookie: canaryCookie(now, key) }))).status).toBe(403);
    }
    vi.stubEnv('SHOPPING_AGENT_DISCOVERY_CANARY_KEY', canaryKey);
    const cookie = canaryCookie(now);
    const req = request(body, { 'x-discovery-canary': cookie });
    expect((await POST(req)).status).toBe(403);
    const withQuery = new Request(req.url + '?' + cookie, {
      method: 'POST', headers: request(body, { cookie }).headers, body: JSON.stringify(body),
    });
    expect((await POST(withQuery)).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each(['1.7 fl oz', 'size 10', '50 ml'])('keeps %s separate from the product name', async requested_size => {
    upstream.mockResolvedValueOnce(Response.json({ market: 'US', products: [] }));
    const data = { ...body, requested_size };
    expect((await POST(request(data))).status).toBe(200);
    expect(JSON.parse(String(upstream.mock.calls[0][1]?.body))).toEqual(data);
  });

  it.each([null, '', 5, {}, ['size 10'], 'text', 'size 10 extra', '1.7 fl oz\n', 'size 1234567890',
    'size\t10', '1' + ' '.repeat(62) + 'ml', '1.7 fl oz name@example.com'])(
    'rejects a malformed or private size before fetch', async requested_size => {
      expect((await POST(request({ ...body, requested_size }))).status).toBe(400);
      expect(upstream).not.toHaveBeenCalled();
    });

  it('forwards only the product query, market and dedicated authorization, retaining provider attribution', async () => {
    const row = { ...item, options: [{ ...item.options[0], internal: secret }], debug: secret };
    upstream.mockResolvedValueOnce(Response.json({ market: 'US', products: [row], token: secret },
      { headers: { 'set-cookie': 'private=1' } }));
    const response = await POST(request());
    expect(upstream).toHaveBeenCalledExactlyOnceWith(gateway + '/shopping-agent/discovery/shopify', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret },
      body: JSON.stringify(body), cache: 'no-store', redirect: 'error', credentials: 'omit',
      signal: expect.any(AbortSignal),
    });
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(await response.json()).toEqual({ market: 'US', products: [item] });
  });

  it.each([['0', secret], ['true', secret], ['1', ''], ['1', 'x'.repeat(31)], ['1', 'x'.repeat(129)],
    ['1', secret + ' ']])('fails closed without a valid switch and dedicated secret (%s)', async (flag, key) => {
    vi.stubEnv('SHOPPING_AGENT_DISCOVERY_ENABLED', flag);
    vi.stubEnv('SHOPPING_AGENT_DISCOVERY_SECRET', key);
    vi.stubEnv('AGENT_API_KEY', secret);
    expect((await POST(request())).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each<Record<string, string>>([
    { origin: '' }, { origin: 'null' }, { origin: 'http://agent.pivota.cc' }, { host: 'elsewhere.test' },
    { origin: 'https://elsewhere.test', host: 'elsewhere.test' }, { 'sec-fetch-site': 'same-site' },
    { cookie: 'pv_market=SG' }, { cookie: 'pv_located_market=SG' },
  ])('rejects mismatched origins and non-US markets %j', async headers => {
    expect((await POST(request(body, headers))).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each(['http://gateway.pivota.cc', 'https://example.net', gateway + '/another-route',
    gateway + '@example.net', 'http://localhost:3000'])('never sends credentials to %s', async base => {
    vi.stubEnv('SHOP_UPSTREAM_API_URL', base);
    expect((await POST(request())).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('requires an explicitly local gateway for local development and excludes loopback from production', async () => {
    vi.stubEnv('SHOPPING_AGENT_DISCOVERY_AUDIENCE', '');
    const headers = { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' };
    expect((await POST(request(body, headers))).status).toBe(403);
    vi.stubEnv('SHOP_UPSTREAM_API_URL', 'http://localhost:3100');
    upstream.mockResolvedValueOnce(Response.json({ market: 'US', products: [] }));
    expect((await POST(request(body, headers))).status).toBe(200);
    expect(upstream.mock.calls[0][0]).toBe('http://localhost:3100/shopping-agent/discovery/shopify');
    vi.stubEnv('NODE_ENV', 'production');
    expect((await POST(request(body, headers))).status).toBe(403);
    expect(upstream).toHaveBeenCalledOnce();
  });

  it.each([{ market: 'SG', query }, { ...body, operation: 'checkout' }, 'malformed', { query }, { ...body, query: 55 },
    ...['x', 'x'.repeat(161), 'a'.repeat(2049), 'product\nname', 'email@example.com', 'call (415) 555-0100',
      'https://shop.example.org/products/x', 'Shared a link', '/agenpaz/p/private', 'Bearer private',
      'ｈｔｔｐｓ：／／example.org'].map(query => ({ query, market: 'US' }))])(
    'rejects unscoped, malformed, sensitive and link queries before fetch', async data => {
      expect((await POST(request(data))).status).toBe(400);
      expect(upstream).not.toHaveBeenCalled();
    });

  it('caps the streamed request and rejects the wrong content type', async () => {
    expect((await POST(request(body, { 'content-length': '9000' }))).status).toBe(400);
    expect((await POST(request(body, { 'content-type': 'text/plain' }))).status).toBe(400);
    expect((await POST(request(' '.repeat(2100) + JSON.stringify(body)))).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('redacts gateway errors, malformed responses, invalid market and secret echoes', async () => {
    for (const response of [
      Response.json({ debug: secret }, { status: 401 }), Response.redirect('https://elsewhere.test'),
      new Response(secret), Response.json({ market: 'SG', products: [item] }),
      Response.json({ market: 'US', products: [{ ...item, title: secret }] }),
      Response.json({ market: 'US', products: Array(21).fill(item) }),
      Response.json({ market: 'US', products: [], extra: 'x'.repeat(131072) }),
    ]) {
      upstream.mockResolvedValueOnce(response);
      const result = await POST(request());
      expect(result.status).toBe(502);
      expect(await result.json()).toEqual({ market: 'US', products: [] });
      expect(result.headers.get('cache-control')).toContain('no-store');
    }
    upstream.mockRejectedValueOnce(new Error(secret));
    expect(await (await POST(request())).text()).not.toContain(secret);
  });

  it('bounds concurrent upstream work and releases slots after completion', async () => {
    const work = Array.from({ length: 8 }, () => {
      upstream.mockResolvedValueOnce(Response.json({}, { status: 429 }));
      return POST(request());
    });
    expect((await POST(request())).status).toBe(429);
    const replies = await Promise.all(work);
    expect(replies.every(reply => reply.status === 429)).toBe(true);
    expect(upstream).toHaveBeenCalledTimes(8);
    upstream.mockResolvedValueOnce(Response.json({ market: 'US', products: [] }));
    expect((await POST(request())).status).toBe(200);
  });

  it('drops rows from other providers, malformed options and wrong currencies', async () => {
    upstream.mockResolvedValueOnce(Response.json({ market: 'US', products: [
      { ...item, source: 'other' }, { ...item, options: [{ label: '1.7 fl oz' }] },
      { ...item, currency: 'SGD' }, item,
    ] }));
    expect(await (await POST(request())).json()).toEqual({ market: 'US', products: [item] });
  });

  it('cancels a stalled upstream body at the deadline', async () => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => ms === 3200 ? deadline.signal : new AbortController().signal);
    const cancel = vi.fn();
    upstream.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), {
      headers: { 'content-type': 'application/json' },
    }));
    const pending = POST(request());
    await vi.waitFor(() => expect(upstream).toHaveBeenCalledOnce());
    deadline.abort();
    expect((await pending).status).toBe(502);
    expect(cancel).toHaveBeenCalledOnce();
  });
});
