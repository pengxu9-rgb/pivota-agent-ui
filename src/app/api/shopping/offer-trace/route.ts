import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { resolveBuyerMarket } from '@/lib/buyerMarket';
import { referenceFields, validObservation, type OfferTraceEvent } from '@/features/shopping/offerTraceContract';
import { readJson } from '../readJson';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const keyPattern = /^[A-Za-z0-9_-]{32,128}$/;
const localHost = /^http:\/\/(?:127\.0\.0\.1|localhost):[1-9]\d{0,4}$/;
let pending = 0;

function reply(status: number) {
  return new Response(null, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

function cookie(req: Request, name: string) {
  const hits = (req.headers.get('cookie') || '').split(';').map(c => c.trim()).filter(c => c.startsWith(name + '='));
  return hits.length === 1 ? hits[0].slice(name.length + 1) : '';
}

function digest(key: string, scope: string, value: string) {
  return createHmac('sha256', key).update('pivota-shopping:v1:' + scope + '|' + value).digest('hex');
}

function tester(req: Request, secret: string, aliasKey: string) {
  const key = process.env.SHOPPING_AGENT_OFFER_TRACE_CANARY_KEY;
  const match = /^(v1\.(\d{10})\.[a-f0-9]{32})\.([a-f0-9]{64})$/.exec(cookie(req, '__Secure-pv_offer_trace'));
  if (!key || !keyPattern.test(key) || key === secret || key === aliasKey || !match) return false;
  const age = Math.floor(Date.now() / 1000) - Number(match[2]);
  if (age < 0 || age >= 900) return false;
  return timingSafeEqual(Buffer.from(digest(key, 'canary', match[1]), 'hex'), Buffer.from(match[3], 'hex'));
}

// The browser cannot submit an identity. Send only the accounts session cookie
// to the pinned accounts service, never to the gateway or any catalog.
async function actor(req: Request, local: boolean, key: string) {
  const token = cookie(req, 'acc_access_token');
  if (!token) return undefined;
  if (!/^[a-zA-Z0-9._~-]{1,4096}$/.test(token)) return null;
  const base = (process.env.ACCOUNTS_UPSTREAM_BASE || process.env.NEXT_PUBLIC_ACCOUNTS_BASE || '').trim().replace(/\/$/, '');
  if (local ? !/^http:\/\/(?:127\.0\.0\.1|localhost):[1-9]\d{0,4}\/accounts$/.test(base)
    : base !== 'https://api.pivota.cc/accounts') return null;
  try {
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(1500)]);
    const res = await fetch(base + '/auth/me', {
      headers: { cookie: 'acc_access_token=' + token }, cache: 'no-store', redirect: 'error', signal,
    });
    if (res.status !== 200) {
      void res.body?.cancel().catch(() => {});
      return res.status === 401 ? undefined : null;
    }
    const { user } = await readJson(res, 32 * 1024, signal) as { user?: { id?: unknown; is_guest?: boolean } };
    if (user?.is_guest === true) return undefined;
    if (user?.is_guest === false && typeof user.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(user.id)) {
      return digest(key, 'actor', user.id);
    }
  } catch { /* Fail the observation only. Never split one account into a second guest request. */ }
  return null;
}

function prepare(event: OfferTraceEvent, key: string, actorAlias: string | undefined) {
  const data = { ...event, market: 'US', actor_alias: actorAlias, is_test: true };
  for (const field of referenceFields) {
    if (event[field]) data[field] = digest(key, field, event[field]);
  }
  return data;
}

export async function POST(req: Request) {
  const secret = process.env.SHOPPING_AGENT_OFFER_TRACE_SECRET;
  const aliasKey = process.env.SHOPPING_AGENT_OFFER_TRACE_ALIAS_KEY;
  if (process.env.SHOPPING_AGENT_OFFER_TRACE_ENABLED !== '1' || !secret || !aliasKey ||
      !keyPattern.test(secret) || !keyPattern.test(aliasKey) || secret === aliasKey) return reply(404);

  const origin = req.headers.get('origin');
  const local = process.env.NODE_ENV !== 'production' && !!origin && localHost.test(origin);
  const base = (process.env.SHOP_UPSTREAM_API_URL || process.env.SHOP_GATEWAY_UPSTREAM_BASE_URL ||
    process.env.SHOP_GATEWAY_AGENT_BASE_URL || 'https://gateway.pivota.cc').trim().replace(/\/$/, '');
  if (!origin || req.url.includes('?') || origin !== (local ? 'http://' : 'https://') + req.headers.get('host') ||
      req.headers.get('sec-fetch-site') !== 'same-origin' ||
      resolveBuyerMarket(undefined, req.headers.get('cookie')) !== 'US') return reply(403);
  if (local ? !localHost.test(base) :
    base !== 'https://gateway.pivota.cc' || origin !== 'https://agent.pivota.cc' || !tester(req, secret, aliasKey)) return reply(403);
  if (pending >= 8) return reply(429);

  pending++;
  try {
    const batch = await readJson(req, 16 * 1024, AbortSignal.any([req.signal, AbortSignal.timeout(800)]));
    if (!Array.isArray(batch) || !batch.length || batch.length > 12 || !batch.every(validObservation) ||
        batch.some(e => e.request_id !== batch[0].request_id || e.event !== batch[0].event) ||
        (batch.length > 1 && batch[0].event !== 'delivered' && batch[0].event !== 'rendered')) return reply(400);
    const alias = await actor(req, local, aliasKey);
    if (alias === null) return reply(503);
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(4500)]);
    for (let i = 0; i < batch.length; i += 4) {
      const statuses = await Promise.all(batch.slice(i, i + 4).map(async event => {
        const res = await fetch(base + '/shopping-agent/offer-trace', {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret },
          body: JSON.stringify(prepare(event, aliasKey, alias)), credentials: 'omit', redirect: 'error', cache: 'no-store', signal,
        });
        void res.body?.cancel().catch(() => {});
        return res.status;
      }));
      if (statuses.some(code => code !== 202)) return reply(statuses.includes(429) ? 429 : 502);
    }
    return reply(202);
  } catch { return reply(502); }
  finally { pending--; }
}
