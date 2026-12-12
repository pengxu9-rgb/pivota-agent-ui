'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CreditCard, MapPin, RefreshCw, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/editorial/Button';
import { sampleLink } from '@/lib/agenpazTrial/display';
import { parseSavedCardView, type Entry, type SavedCardView, type Scenario } from '@/lib/agenpazTrial/savedCard';

type Review = Exclude<SavedCardView, { state: 'idle' }>;
type Write = { op: 'prepare'; entry: Entry; scenario: Scenario; product_url: string }
  | { op: 'confirm' | 'cancel' | 'verify'; review_id: string };
type Command = { op: 'status' } | Write;
const api = '/api/ops/agenpaz/saved-card';
const usd = (minor: number) => (minor / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const editable = (item: Review) => item.state === 'review' || item.state === 'challenge';
const scenarios: Record<Scenario, string> = {
  success: 'One confirmation', challenge: 'Extra verification', changed: 'Price changes',
  declined: 'Card declined', hold: 'Missing receipt',
};
const results = {
  completed: ['Test order confirmed', 'The simulated payment and store receipt match.'],
  held: ['Order under review', 'Payment was reported, but the store receipt is missing. Do not pay again.'],
  declined: ['Test payment declined', 'The card was declined. No order was placed.'],
  changed: ['The price changed', 'Checkout stopped before payment. The original quote is shown below.'],
  expired: ['Review expired', 'This quote can no longer be approved.'],
  cancelled: ['Checkout cancelled', 'Your test purchase has been cancelled.'],
};

// An unanswered write stays locked until a matching status proves progress.
// Timeouts, old reads and a different browser session must never restore a payment button.
function accepts(previous: SavedCardView | null, sent: Write | null, next: SavedCardView): boolean {
  if (next.state === 'idle') return !sent && (!previous || previous.state === 'idle');
  if (previous && previous.state !== 'idle') {
    if (next.review_id !== previous.review_id || next.scenario !== previous.scenario ||
        next.entry !== previous.entry || next.expires_at !== previous.expires_at) return false;
    if (!editable(previous)) return previous.state === next.state;
    if (previous.state === 'challenge' && next.state === 'review') return false;
  }
  if (sent?.op === 'prepare') return sent.entry === next.entry && sent.scenario === next.scenario;
  if (!sent || next.state === 'expired') return true;
  // A different tab may have finished while our cancellation was in flight.
  // Accept its matching terminal status without bringing back either action.
  if (sent.op === 'cancel') return !editable(next);
  return next.state !== 'review' && (sent.op !== 'verify' || next.state !== 'challenge');
}

function ChooseSample({ disabled, prepare }: { disabled: boolean; prepare: (action: Write) => void }) {
  const [entry, setEntry] = useState<Entry>('link');
  const [scenario, setScenario] = useState<Scenario>('success');
  // This picker mounts after the browser receives the first idle status.
  const [link, setLink] = useState(() => window.location.hash === '#sample' ? sampleLink : '');
  const valid = entry === 'catalog' || link === sampleLink;
  return (
    <fieldset disabled={disabled} className="mt-5 min-w-0">
      <legend className="sr-only">Sample purchase</legend>
      <div className="flex flex-wrap gap-2">
        {(['link', 'catalog'] as const).map(value => (
          <button type="button" key={value} aria-pressed={entry === value} onClick={() => setEntry(value)}
            className={`rounded-full px-4 py-3 text-sm font-medium ${entry === value ? 'bg-ink text-paper' : 'border border-hairline'}`}>
            {value === 'link' ? 'Product link' : 'Pivota catalog'}
          </button>
        ))}
      </div>
      {entry === 'link' ? <>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 text-sm">
          <label htmlFor="sample-link" className="font-medium">Sample product URL</label>
          <button type="button" className="py-3 text-[#095b69] underline underline-offset-4" onClick={() => setLink(sampleLink)}>Use sample link</button>
        </div>
        <input id="sample-link" autoComplete="off" spellCheck={false} inputMode="url" maxLength={256}
          className="w-full min-w-0 rounded-xl border border-hairline bg-paper p-3 text-base sm:text-sm"
          value={link} placeholder="https://store.example/products/…" onChange={e => setLink(e.target.value)} />
        <p className="mt-2 text-sm text-ink-muted" role={link && !valid ? 'alert' : undefined}>Only the sample link works here.</p>
      </> : <div className="mt-4 rounded-xl border border-hairline p-4">
        <p className="font-medium">New Shade · Blue</p>
        <p className="mt-1 text-sm text-ink-muted">Sample selection · store.example · 2 × $23.25</p>
      </div>}
      <label htmlFor="scenario" className="mb-2 mt-6 block text-sm font-medium">Test scenario</label>
      <select id="scenario" className="w-full rounded-xl border border-hairline bg-surface p-3 text-base sm:text-sm"
        value={scenario} onChange={e => setScenario(e.target.value as Scenario)}>
        {Object.entries(scenarios).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
      <Button size="lg" className="mt-6 w-full" disabled={!valid || disabled} onClick={() =>
        prepare({ op: 'prepare', scenario, entry, product_url: sampleLink })}>
        Review purchase <ArrowRight size={16} aria-hidden="true" />
      </Button>
    </fieldset>
  );
}

function Quote({ item }: { item: Review }) {
  const subtotal = item.unit_minor * item.quantity;
  return (
    <div className="mt-5">
      <div className="flex items-center gap-3 border-b border-hairline pb-4">
        <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-[#ebedf5]" aria-hidden="true">
          <span className="size-7 rounded-full bg-[radial-gradient(circle_at_32%_28%,#769de3,#2d56a0_60%,#1e345f)] shadow-sm" />
        </span>
        <div>
          <h2 className="font-editorial-serif text-xl leading-tight">{item.product_name}</h2>
          <p className="text-sm text-ink-muted">{item.variant_title} · {item.quantity} × {usd(item.unit_minor)}</p>
        </div>
        <span className="ml-auto text-sm font-medium tabular-nums">{usd(subtotal)}</span>
      </div>
      <dl className="space-y-2 py-4 text-sm tabular-nums">
        <div className="flex justify-between"><dt>Shipping</dt><dd>{usd(item.shipping_minor)}</dd></div>
        <div className="flex justify-between"><dt>Tax</dt><dd>{usd(item.tax_minor)}</dd></div>
        <div className="flex justify-between pt-1 text-lg font-semibold"><dt>Total · {item.currency}</dt><dd>{usd(item.total_minor)}</dd></div>
      </dl>
      <dl className="space-y-2 rounded-2xl bg-paper p-4 text-sm">
        <div className="flex gap-3">
          <dt><CreditCard size={18} aria-hidden="true" /><span className="sr-only">Saved card</span></dt>
          <dd className="font-medium">{item.network} •••• {item.last4}</dd>
        </div>
        <div className="flex gap-3 text-ink-2">
          <dt><MapPin size={18} aria-hidden="true" /><span className="sr-only">Ship to</span></dt>
          <dd>{item.ship_to}</dd>
        </div>
      </dl>
    </div>
  );
}

export default function SavedCardTrial() {
  const [view, setView] = useState<SavedCardView | null>(null);
  const [pending, setPending] = useState<Command['op'] | null>('status');
  const [error, setError] = useState(false);
  const [expired, setExpired] = useState(false);
  const active = useRef<AbortController | null>(null);
  const latest = useRef<SavedCardView | null>(null);
  const unanswered = useRef<Write | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const call = useCallback(async (command: Command) => {
    if (active.current) return;
    const last = latest.current;
    if (command.op !== 'status') {
      if (!last || unanswered.current) return;
      if (command.op === 'prepare') {
        if (last.state !== 'idle') return;
      } else {
        if (last.state === 'idle' || last.review_id !== command.review_id || !editable(last) ||
            (command.op === 'confirm' && last.state !== 'review') || (command.op === 'verify' && last.state !== 'challenge')) return;
        if (last.expires_at * 1000 <= Date.now()) { setExpired(true); return; }
      }
      unanswered.current = command;
    }
    const controller = new AbortController();
    active.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 10_000);
    setPending(command.op);
    try {
      const response = await fetch(api, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command), signal: controller.signal,
      });
      const next = response.ok ? parseSavedCardView(await response.json()) : null;
      if (controller.signal.aborted || !next || !accepts(last, unanswered.current, next)) throw new Error();
      latest.current = next;
      unanswered.current = null;
      setView(next);
      setError(false);
    } catch {
      if (active.current === controller) setError(true);
    } finally {
      window.clearTimeout(timeout);
      if (active.current === controller) { active.current = null; setPending(null); }
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    const refresh = () => { if (mounted) void call({ op: 'status' }); };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) refresh(); };
    queueMicrotask(refresh);
    window.addEventListener('pageshow', restore);
    return () => {
      mounted = false;
      window.removeEventListener('pageshow', restore);
      active.current?.abort();
      active.current = null;
    };
  }, [call]);

  const item = view && view.state !== 'idle' ? view : null;
  useEffect(() => {
    if (!item || !editable(item)) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, item.expires_at * 1000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [item]);
  useEffect(() => { if (view?.state && view.state !== 'idle') heading.current?.focus(); }, [view?.state]);

  const busy = pending !== null;
  const challenge = item?.state === 'challenge';
  const closed = item && item.state !== 'review' && item.state !== 'challenge' ? results[item.state] : null;
  const timedOut = item && !closed && (expired || item.expires_at * 1000 <= Date.now());
  const title = !view ? 'Checking test status' : !item ? 'Try a saved card' : closed ? closed[0]
    : timedOut ? 'Review expired' : challenge ? 'Verify your purchase' : 'Review your purchase';

  return (
    <div className="min-h-screen bg-paper font-editorial-sans text-ink">
      <header className="border-b border-hairline bg-surface">
        <div className="mx-auto flex min-h-14 max-w-5xl items-center justify-between gap-3 px-4 sm:px-8">
          <Link href="/" className="flex items-center gap-2 text-sm font-medium" prefetch={false}>
            <ArrowLeft size={16} aria-hidden="true" /> Shopping Agent
          </Link>
          <span className="pv-wordmark pv-wordmark--sm">Pivota</span>
        </div>
      </header>
      <main className="mx-auto max-w-[560px] px-4 py-5 sm:py-8">
        <p className="mb-4 rounded-xl bg-terracotta-bg px-4 py-2 text-center text-sm font-medium text-terracotta-ink">
          Local test only · No real orders or charges
        </p>
        <section aria-busy={busy} className="overflow-hidden rounded-3xl border border-hairline bg-surface shadow-sm">
          <div className="bg-white">
            {/* The light lockup from the hosted AgenPaz page. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/agenpaz/agenpaz-lockup-light.svg" alt="AgenPaz" width="160" height="40" referrerPolicy="no-referrer"
              className="mx-auto h-auto w-40 max-w-full py-5" />
          </div>
          <div className="border-t border-hairline p-5 sm:px-8 sm:py-6">
            {item && <p className="mb-1 text-sm font-medium text-[#095b69]">{item.merchant}</p>}
            <h1 aria-live="polite" tabIndex={-1} ref={heading} className="font-editorial-serif text-3xl leading-tight tracking-tight outline-none">{title}</h1>
            {error && <p role="alert" className="mt-3 rounded-xl bg-terracotta-bg p-3 text-sm text-terracotta-ink">
              We couldn’t verify this test. Refresh status to check the result. Don’t submit it again.
            </p>}
            {view?.state === 'idle' && <ChooseSample disabled={busy || error} prepare={command => void call(command)} />}
            {item && <>
              {closed ? <p role={item.state === 'held' ? 'alert' : 'status'} className="mt-2 text-sm leading-relaxed">{closed[1]}</p>
                : timedOut ? <p role="status" className="mt-2 text-sm">Refresh status to check the outcome.</p>
                : challenge && <p className="mt-2 text-sm">Your test bank asks for one more check. This simulation uses no passkey or personal data.</p>}
              <Quote item={item} />
              {closed ? <p className="mt-5 text-sm text-ink-muted">For another test, use a fresh private browser session.</p>
                : !timedOut && !error && <div className="mt-5 space-y-2">
                  <Button size="lg" className="w-full bg-[#095b69] hover:bg-[#07434d]" disabled={busy}
                    onClick={() => void call({ op: challenge ? 'verify' : 'confirm', review_id: item.review_id })}>
                    <ShieldCheck size={18} aria-hidden="true" />
                    {pending === 'confirm' || pending === 'verify' ? 'Checking…' : challenge ? 'Complete test verification' : 'Confirm ' + usd(item.total_minor)}
                  </Button>
                  <Button variant="ghost" className="w-full" disabled={busy}
                    onClick={() => void call({ op: 'cancel', review_id: item.review_id })}>
                    {pending === 'cancel' ? 'Cancelling…' : 'Cancel'}
                  </Button>
                </div>}
            </>}
          </div>
        </section>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-x-4 px-1 text-xs text-ink-muted">
          <span>{item ? scenarios[item.scenario] : 'US · USD'}</span>
          <button type="button" disabled={busy} onClick={() => void call({ op: 'status' })}
            className="flex items-center gap-2 py-3 text-sm font-medium text-ink disabled:opacity-60">
            <RefreshCw size={14} aria-hidden="true" className={pending === 'status' ? 'motion-safe:animate-spin' : ''} /> Refresh status
          </button>
        </div>
      </main>
    </div>
  );
}
