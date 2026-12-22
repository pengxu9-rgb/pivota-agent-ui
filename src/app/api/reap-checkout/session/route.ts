// Establish the signed HttpOnly buyer identity BEFORE any purchase attempt.
import { NextRequest } from 'next/server';
import { reapConsentVersion } from '@/lib/reapCheckout/config';
import { buyerScope, disabledResponse, hostProblem, json, readOrMintBuyerId, readServerConfig, sameOriginProblem, setBuyerCookie } from '@/lib/reapCheckout/routeSupport.server';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function POST(req: NextRequest) {
  const off = disabledResponse(); if (off) return off;
  const host = hostProblem(req); if (host) return host;
  const origin = sameOriginProblem(req); if (origin) return origin;
  const cfg = readServerConfig(); if ('response' in cfg) return cfg.response;
  const { buyerId, minted } = readOrMintBuyerId(req, cfg.config.token);
  // The version a create made now records. The browser keeps it with the attempt, to resume with the same one.
  const res = json({ scope: buyerScope(cfg.config.token, buyerId), consent_version: reapConsentVersion() });
  if (minted) setBuyerCookie(res, req, cfg.config.token, buyerId);
  return res;
}
