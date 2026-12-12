import 'server-only';
import { NextResponse } from 'next/server';
import { hasShoppingLink } from '@/features/shopping/productLink';
import { hasSensitiveShoppingText } from '@/features/shopping/sensitiveShoppingText';
import { resolveBuyerMarket } from '@/lib/buyerMarket';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const GATEWAY = 'https://gateway.pivota.cc';
const LOCAL = /^http:\/\/(?:127\.0\.0\.1|localhost):[1-9]\d{0,4}$/;
const MAX_ROWS = 20;
const MAX_PENDING = 8;
let pending = 0;

function reply(status: number, products: unknown[] = []) {
  return NextResponse.json({ market: 'US', products }, {
    status,
    headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

// Host and Origin are the public pair. Behind the load balancer Next sees
// internal plain HTTP. Never derive the bearer destination from request headers.
function discoveryTarget(req: Request) {
  const origin = req.headers.get('origin');
  const site = req.headers.get('sec-fetch-site');
  if (!origin || (site !== null && site !== 'same-origin')) return null;
  const local = process.env.NODE_ENV !== 'production' && LOCAL.test(origin);
  if (!local && origin !== 'https://agent.pivota.cc') return null;
  if (origin !== (local ? 'http://' : 'https://') + req.headers.get('host')) return null;

  // Match /api/gateway's config precedence, but pin the exact destination.
  // A local test also requires an explicitly configured loopback gateway.
  const base = (process.env.SHOP_UPSTREAM_API_URL || process.env.SHOP_GATEWAY_UPSTREAM_BASE_URL
    || process.env.SHOP_GATEWAY_AGENT_BASE_URL || GATEWAY).trim().replace(/\/$/, '');
  if (local ? !LOCAL.test(base) : base !== GATEWAY) return null;
  return base + '/shopping-agent/discovery/shopify';
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Check actual bytes as well as the optional declared length. Bound the read
// even for a client that sends a partial body and leaves the connection open.
async function readJson(message: Request | Response, max: number, signal: AbortSignal) {
  if (!message.body) return null;
  if (!/^application\/json(?:\s*;|$)/i.test(message.headers.get('content-type') || '')
      || Number(message.headers.get('content-length')) > max || signal.aborted) {
    void message.body.cancel().catch(() => {});
    return null;
  }
  const reader = message.body.getReader();
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    let bytes = 0;
    const parts: Uint8Array[] = [];
    for (;;) {
      const chunk = await reader.read();
      if (signal.aborted) return null;
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > max) {
        stop();
        return null;
      }
      parts.push(chunk.value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts))) as unknown;
  } catch {
    return null;
  } finally {
    signal.removeEventListener('abort', stop);
    reader.releaseLock();
  }
}

// Only copy public discovery fields. Keep the exact provider URL and GIDs
// including attribution. Browser-side offer validation happens before display.
function publicRow(row: unknown) {
  if (!record(row) || row.source !== 'shopify_global_catalog' || row.currency !== 'USD'
      || !Array.isArray(row.options) || row.options.length > 20) return null;
  const result: Record<string, unknown> = { source: row.source, currency: row.currency };
  for (const key of ['product_id', 'variant_id', 'source_variant_id', 'title', 'seller_domain', 'product_url']) {
    if (typeof row[key] !== 'string' || !row[key]) return null;
    result[key] = row[key];
  }
  for (const key of ['brand', 'seller_name', 'variant_title']) {
    if (typeof row[key] === 'string') result[key] = row[key];
  }
  if (typeof row.price === 'number' && Number.isFinite(row.price)) result.price = row.price;
  if (typeof row.in_stock === 'boolean') result.in_stock = row.in_stock;
  const options = [];
  for (const option of row.options) {
    if (!record(option) || typeof option.name !== 'string' || typeof option.label !== 'string') return null;
    options.push({ name: option.name, label: option.label });
  }
  return { ...result, options };
}

export async function POST(req: Request) {
  const secret = process.env.SHOPPING_AGENT_DISCOVERY_SECRET;
  if (process.env.SHOPPING_AGENT_DISCOVERY_ENABLED !== '1' || !secret
      || !/^[A-Za-z0-9_-]{32,128}$/.test(secret)) return reply(404);
  const target = discoveryTarget(req);
  if (!target || resolveBuyerMarket(undefined, req.headers.get('cookie')) !== 'US') return reply(403);
  if (pending >= MAX_PENDING) return reply(429);

  pending++;
  try {
    const body = await readJson(req, 2048, AbortSignal.any([req.signal, AbortSignal.timeout(800)]));
    if (!record(body) || Object.keys(body).length !== 2 || body.market !== 'US'
        || typeof body.query !== 'string' || body.query.length > 160) return reply(400);
    const query = body.query.trim();
    if (query.length < 2 || /[\p{Cc}\p{Cf}]/u.test(body.query)
        || hasShoppingLink(query.normalize('NFKC')) || hasSensitiveShoppingText(query)) return reply(400);

    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(3200)]);
    const upstream = await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret },
      body: JSON.stringify({ query, market: 'US' }),
      signal, cache: 'no-store', redirect: 'error', credentials: 'omit',
    });
    if (upstream.status !== 200) {
      void upstream.body?.cancel().catch(() => {});
      return reply(upstream.status === 429 ? 429 : 502);
    }
    const data = await readJson(upstream, 128 * 1024, signal);
    if (!record(data) || data.market !== 'US' || !Array.isArray(data.products)
        || data.products.length > MAX_ROWS) return reply(502);
    const products = data.products.map(publicRow).filter(Boolean);
    if (JSON.stringify(products).includes(secret)) return reply(502);
    return reply(200, products);
  } catch {
    return reply(502);
  } finally {
    pending--;
  }
}
