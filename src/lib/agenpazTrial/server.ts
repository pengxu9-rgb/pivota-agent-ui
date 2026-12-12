import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';

export const TTL = 60 * 60;
const MAX_BYTES = 4096;

export function port(value: string | undefined) {
  return value && /^[1-9][0-9]{3,4}$/.test(value) && +value >= 1024 && +value <= 65535 ? value : null;
}

export function reply(status: number, result: object = { state: 'unavailable' }) {
  return NextResponse.json(result, {
    status,
    headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff' },
  });
}

export function mac(secret: string, purpose: string, text: string) {
  return createHmac('sha256', secret).update(purpose + '|' + text).digest('hex');
}

export function session(value: string | undefined, secret: string, purpose = 'cookie') {
  if (!value) return null;
  const parts = /^([0-9a-f]{64})\.([0-9]{10})\.([0-9a-f]{64})$/.exec(value);
  if (!parts) return null;
  const [, id, issued, signature] = parts;
  const age = Math.floor(Date.now() / 1000) - Number(issued);
  const expected = mac(secret, purpose, id + '.' + issued);
  return age >= 0 && age < TTL && timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ? id : null;
}

export function record(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}

export async function boundedBody(message: Request | Response, form = false): Promise<unknown> {
  if (!message.body || (!form && !/^application\/json(?:\s*;|$)/i.test(message.headers.get('content-type') || ''))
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
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  if (form) return /^intent=[a-f0-9]{32}$/.test(text) ? { op: 'open', intent: text.slice(7) } : null;
  return JSON.parse(text);
}
