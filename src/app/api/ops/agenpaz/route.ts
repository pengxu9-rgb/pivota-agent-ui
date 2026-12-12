import 'server-only';
import { randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { TTL, boundedBody, mac, port, record, reply, session } from '@/lib/agenpazTrial/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// This route speaks ONLY to the local, synthetic Shopping Agent fixture.
// No gateway credentials, customer accounts, raw merchant URLs or checkout URLs.
const ITEM = 'https://store.example/products/new-shade';
const VARIANT = '89001234567890';
const ID = /^[0-9a-f]{32}$/;

function config() {
  if (process.env.PSA_SAVED_CARD_TRIAL === '1' || process.env.NODE_ENV !== 'development' || process.env.NEXT_PUBLIC_AGENPAZ_TRIAL !== '1'
      || process.env.PSA_TRIAL_ENABLED !== '1') return null;
  const ui = port(process.env.PSA_TRIAL_UI_PORT);
  const bridge = port(process.env.PSA_TRIAL_PORT);
  const buyer = port(process.env.PSA_BUYER_PORT);
  const secret = process.env.PSA_TRIAL_SECRET;
  if (!ui || !bridge || !buyer || buyer === ui || buyer === bridge || ui === bridge || !secret || !/^[0-9a-f]{64}$/.test(secret)) return null;
  return {
    host: '127.0.0.1:' + ui, cookie: 'pv_agenpaz_trial_' + ui,
    origin: 'http://127.0.0.1:' + buyer,
    target: 'http://127.0.0.1:' + bridge + '/trial', secret,
  };
}

function fixtureUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || /[^!-~]/.test(value)) return null;
  const [path, ...fields] = value.split(/[?#&]/);
  if (path !== ITEM || value.startsWith(ITEM + '&') || (value.match(/#/g) || []).length > 1
      || (value.match(/\?/g) || []).length > 1 || /#.*\?/.test(value)) return null;
  let selected = false;
  for (const field of fields) {
    if (/^(?:utm_[a-z0-9_]+|gclid|fbclid)=[a-z0-9._%+-]*$/i.test(field)) continue;
    if (selected || field !== 'variant=' + VARIANT) return null;
    selected = true;
  }
  return selected ? ITEM + '?variant=' + VARIANT : ITEM;
}

function command(data: unknown) {
  if (!record(data)) return null;
  const keys = Object.keys(data).sort().join(',');
  if (data.op === 'catalog' && keys === 'op') return { op: 'catalog' } as const;
  if (data.op === 'status' && keys === 'op') return { op: 'status' } as const;
  if (data.op === 'prepare' && keys === 'op,product_url,scenario'
      && (data.scenario === 'success' || data.scenario === 'hold')) {
    const product_url = fixtureUrl(data.product_url);
    return product_url ? { op: data.op, product_url, scenario: data.scenario } as const
      : { op: 'unsupported' } as const;
  }
  if ((data.op === 'start' || data.op === 'open') && keys === 'intent,op'
      && typeof data.intent === 'string' && ID.test(data.intent)) {
    return { op: data.op, intent: data.intent } as const;
  }
  return null;
}

// Read the public card the same way a chat unfurler would. The private fragment
// is used only for the browser navigation and never for the metadata request.
function buyerLink(url: unknown, origin: string) {
  if (typeof url !== 'string' || !url.startsWith(origin + '/') || url.length > 3500) return null;
  const shape = /^\/agenpas\/p\/pp_[a-f0-9]{24}\?preview=p2\.[A-Za-z0-9_-]{1,1021}#t=v1\.[A-Za-z0-9_-]{1,2000}\.[A-Za-z0-9_-]{43}$/;
  return shape.test(url.slice(origin.length)) ? url : null;
}

async function card(url: string, origin: string) {
  const page = await fetch(url.split('#')[0], {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5000),
  });
  if (page.status !== 200 || page.redirected || !page.headers.get('content-type')?.startsWith('text/html')) return null;
  const html = await page.text();
  const title = 'Review your purchase on AgenPaz';
  const description = 'store.example · 2 items';
  const image = origin + '/agenpas/assets/agenpaz-link-preview-1200x630-white.png';
  for (const [name, value] of Object.entries({ title, description, image })) {
    if (!html.includes('<meta property="og:' + name + '" content="' + value + '">')) return null;
  }
  return { title, description, image };
}

// Project exactly the fixture's display facts. A token, buyer link, raw error or
// unexpected item can never reach the browser, even from a misconfigured fixture.
function project(data: unknown, request: NonNullable<ReturnType<typeof command>>) {
  if (!record(data)) return null;
  const { state, scenario, intent, product_name, variant_title, quantity, unit_minor, ceiling_minor, total_minor } = data;
  if (request.op === 'catalog' && state === 'catalog' && data.product_url === ITEM + '?variant=' + VARIANT
      && product_name === 'New Shade' && variant_title === 'Blue') return { state, product_name, variant_title, product_url: data.product_url };
  if (state === 'unavailable' || state === 'unsupported' || state === 'choose_variant'
      || (state === 'idle' && request.op === 'status')) return { state };
  if (typeof intent !== 'string' || !ID.test(intent) || ('intent' in request && intent !== request.intent)
      || (scenario !== 'success' && scenario !== 'hold') || product_name !== 'New Shade'
      || variant_title !== 'Blue' || quantity !== 2 || unit_minor !== 2325) return null;
  const item = { state, intent, scenario, product_name, variant_title, quantity, unit_minor };
  if (state === 'prepared') {
    if (request.op === 'status' || (request.op === 'prepare' && request.scenario === scenario)) return item;
    return null;
  }
  if (state === 'buyer_page' && ['start','status','open'].includes(request.op)) return item;
  if (ceiling_minor !== 6348) return null;
  if (state === 'held') return { ...item, ceiling_minor };
  if (state === 'completed' && scenario === 'success' && total_minor === 5149) {
    return { ...item, ceiling_minor, total_minor };
  }
  return null;
}

export async function POST(req: NextRequest) {
  const c = config();
  if (!c) return reply(404);
  const site = req.headers.get('sec-fetch-site');
  if (req.headers.get('host') !== c.host || req.headers.get('origin') !== 'http://' + c.host
      || req.nextUrl.protocol !== 'http:' || req.nextUrl.search
      || (site !== null && site !== 'same-origin')) return reply(403);
  const form = req.headers.get('content-type') === 'application/x-www-form-urlencoded';
  const request = command(await boundedBody(req, form).catch(() => null));
  if (!request || form !== (request.op === 'open')) return reply(400);
  const old = session(req.cookies.get(c.cookie)?.value, c.secret);
  if (!old && request.op !== 'status') return reply(409);
  if (request.op === 'unsupported') return reply(200, { state: 'unsupported' });
  const id = old || randomBytes(32).toString('hex');
  const owner = mac(c.secret, 'synthetic-owner', id);
  try {
    const upstream = await fetch(c.target, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(45000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.secret },
      body: JSON.stringify({ owner, ...request }),
    });
    if (upstream.status !== 200 || upstream.redirected) return reply(502);
    const data = await boundedBody(upstream);
    const result = project(data, request);
    if (!result) return reply(502);
    if (request.op === 'open' || result.state === 'buyer_page') {
      if (!record(data) || result.state !== 'buyer_page') return reply(409);
      const link = buyerLink(data.url, c.origin);
      if (!link) return reply(502);
      if (request.op === 'open') {
        return new NextResponse(null, { status: 303, headers: {
          'Location': link, 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
          'X-Robots-Tag': 'noindex, nofollow',
        } });
      }
      const preview = await card(link, c.origin);
      if (!preview) return reply(502);
      Object.assign(result, { card: preview });
    }
    const response = reply(200, result);
    if (!old) {
      const payload = id + '.' + Math.floor(Date.now() / 1000);
      response.cookies.set(c.cookie, payload + '.' + mac(c.secret, 'cookie', payload), {
        httpOnly: true, sameSite: 'strict', path: '/api/ops/agenpaz', maxAge: TTL,
      });
    }
    return response;
  } catch {
    return reply(503);
  }
}
