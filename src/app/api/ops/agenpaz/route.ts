import 'server-only';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// This route speaks ONLY to the local, synthetic Shopping Agent fixture.
// No gateway credentials, customer accounts, raw merchant URLs or checkout URLs.
const TTL = 60 * 60;
const ITEM = 'https://store.example/products/new-shade';
const VARIANT = '89001234567890';
const MAX_BYTES = 4096;
const ID = /^[0-9a-f]{32}$/;

function port(value: string | undefined) {
  return value && /^[1-9][0-9]{3,4}$/.test(value) && +value >= 1024 && +value <= 65535 ? value : null;
}

function config() {
  if (process.env.NODE_ENV !== 'development' || process.env.NEXT_PUBLIC_AGENPAZ_TRIAL !== '1'
      || process.env.PSA_TRIAL_ENABLED !== '1') return null;
  const ui = port(process.env.PSA_TRIAL_UI_PORT);
  const bridge = port(process.env.PSA_TRIAL_PORT);
  const secret = process.env.PSA_TRIAL_SECRET;
  if (!ui || !bridge || ui === bridge || !secret || !/^[0-9a-f]{64}$/.test(secret)) return null;
  return {
    host: '127.0.0.1:' + ui, cookie: 'pv_agenpaz_trial_' + ui,
    target: 'http://127.0.0.1:' + bridge + '/trial', secret,
  };
}

function reply(status: number, result: object = { state: 'unavailable' }) {
  return NextResponse.json(result, {
    status,
    headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff' },
  });
}

function mac(secret: string, purpose: string, text: string) {
  return createHmac('sha256', secret).update(purpose + '|' + text).digest('hex');
}

function session(value: string | undefined, secret: string) {
  if (!value) return null;
  const parts = /^([0-9a-f]{64})\.([0-9]{10})\.([0-9a-f]{64})$/.exec(value);
  if (!parts) return null;
  const [, id, issued, signature] = parts;
  const age = Math.floor(Date.now() / 1000) - Number(issued);
  const expected = mac(secret, 'cookie', id + '.' + issued);
  return age >= 0 && age < TTL && timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ? id : null;
}

function record(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}

async function boundedBody(message: Request | Response): Promise<unknown> {
  if (!message.body || !/^application\/json(?:\s*;|$)/i.test(message.headers.get('content-type') || '')
      || Number(message.headers.get('content-length')) > MAX_BYTES) return null;
  const reader = message.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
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
  if (data.op === 'status' && keys === 'op') return { op: 'status' } as const;
  if (data.op === 'prepare' && keys === 'op,product_url,scenario'
      && (data.scenario === 'success' || data.scenario === 'hold')) {
    const product_url = fixtureUrl(data.product_url);
    return product_url ? { op: data.op, product_url, scenario: data.scenario } as const
      : { op: 'unsupported' } as const;
  }
  if ((data.op === 'start' || data.op === 'approve') && keys === 'intent,op'
      && typeof data.intent === 'string' && ID.test(data.intent)) {
    return { op: data.op, intent: data.intent } as const;
  }
  return null;
}

// Project exactly the fixture's display facts. A token, buyer link, raw error or
// unexpected item can never reach the browser, even from a misconfigured fixture.
function project(data: unknown, request: NonNullable<ReturnType<typeof command>>) {
  if (!record(data)) return null;
  const { state, scenario, intent, product_name, variant_title, quantity, unit_minor, ceiling_minor, total_minor } = data;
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
  if (ceiling_minor !== 6348) return null;
  if (state === 'awaiting_approval' || state === 'held') return { ...item, ceiling_minor };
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
  const request = command(await boundedBody(req).catch(() => null));
  if (!request) return reply(400);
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
    const result = project(await boundedBody(upstream), request);
    if (!result) return reply(502);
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
