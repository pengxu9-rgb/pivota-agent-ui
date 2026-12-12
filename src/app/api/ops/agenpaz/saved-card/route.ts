import 'server-only';
import { randomBytes } from 'node:crypto';
import { NextRequest } from 'next/server';
import { sampleLink, showAgenPazTrial } from '@/lib/agenpazTrial/display';
import { isScenario, parseSavedCardView, type SavedCardView } from '@/lib/agenpazTrial/savedCard';
import { TTL, boundedBody, mac, port, record, reply, session } from '@/lib/agenpazTrial/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const purpose = 'saved-card-fixture';
const path = '/api/ops/agenpaz/saved-card';

function config() {
  if (!showAgenPazTrial() || process.env.PSA_TRIAL_ENABLED !== '1'
      || process.env.PSA_SAVED_CARD_TRIAL !== '1') return null;
  const ui = port(process.env.PSA_TRIAL_UI_PORT);
  const bridge = port(process.env.PSA_TRIAL_PORT);
  const secret = process.env.PSA_TRIAL_SECRET;
  if (!ui || !bridge || bridge === ui || !secret || !/^[0-9a-f]{64}$/.test(secret)) return null;
  return {
    host: '127.0.0.1:' + ui, cookie: 'pv_saved_card_trial_' + ui,
    target: 'http://127.0.0.1:' + bridge + '/saved-card', secret,
  };
}

// A synthetic per-browser session, never an account, agent identity or provider credential.
function command(input: unknown) {
  if (!record(input)) return null;
  const keys = Object.keys(input).sort().join(',');
  const { op, entry, product_url, scenario, review_id } = input;
  if (op === 'status' && keys === 'op') return { op } as const;
  if (op === 'prepare' && keys === 'entry,op,product_url,scenario'
      && product_url === sampleLink && (entry === 'link' || entry === 'catalog') && isScenario(scenario)) {
    return { op, entry, product_url, scenario } as const;
  }
  if ((op === 'confirm' || op === 'verify' || op === 'cancel') && keys === 'op,review_id'
      && typeof review_id === 'string' && /^[a-f0-9]{32}$/.test(review_id)) return { op, review_id } as const;
  return null;
}

function matches(request: NonNullable<ReturnType<typeof command>>, view: SavedCardView) {
  if (request.op === 'status') return true;
  if (view.state === 'idle') return false;
  if (request.op === 'prepare') {
    return view.state === 'review' && request.entry === view.entry && request.scenario === view.scenario;
  }
  if (request.review_id !== view.review_id || view.state === 'review') return false;
  if (view.state === 'expired') return true;
  if (request.op === 'cancel') return view.state === 'cancelled';
  if (view.state === 'cancelled') return false;
  return request.op === 'verify' ? view.scenario === 'challenge' && view.state !== 'challenge'
    : view.scenario !== 'challenge' || view.state === 'challenge';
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
  const old = session(req.cookies.get(c.cookie)?.value, c.secret, purpose);
  if (!old && request.op !== 'status') return reply(409);
  const id = old || randomBytes(32).toString('hex');
  const owner = mac(c.secret, purpose + '-owner', id);
  try {
    const upstream = await fetch(c.target, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.secret },
      body: JSON.stringify({ owner, ...request }),
    });
    if (upstream.redirected || upstream.status !== 200) return reply(upstream.status === 409 ? 409 : 502);
    const view = parseSavedCardView(await boundedBody(upstream));
    if (!view || !matches(request, view) || (!old && view.state !== 'idle')) return reply(502);
    const response = reply(200, view);
    if (!old) {
      const payload = id + '.' + Math.floor(Date.now() / 1000);
      response.cookies.set(c.cookie, payload + '.' + mac(c.secret, purpose, payload), {
        httpOnly: true, sameSite: 'strict', path, maxAge: TTL,
      });
    }
    return response;
  } catch {
    return reply(503);
  }
}
