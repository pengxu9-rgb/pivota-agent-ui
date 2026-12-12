'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ArrowRight, Check, CircleCheck, Clock3, ExternalLink, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/editorial/Button';
import { sampleLink } from '@/lib/agenpazTrial/display';

type Scenario = 'success' | 'hold';
type Operation = 'status' | 'prepare' | 'start' | 'catalog';
type Command = { op: 'status' } | { op: 'prepare'; scenario: Scenario; product_url: string }
  | { op: 'start'; intent: string } | {op:'catalog'};
type Item = {
  state: 'prepared' | 'buyer_page' | 'completed' | 'held';
  intent: string;
  scenario: Scenario;
  product_name: string;
  variant_title: string;
  quantity: number;
  unit_minor: number;
  card?: { title: string; description: string; image: string };
  ceiling_minor?: number;
  total_minor?: number;
};
type View = Item | { state: 'idle' | 'unsupported' | 'choose_variant' };
const stages = ['Item', 'Review', 'AgenPaz', 'Result'];
const usd = (minor: number) => (minor / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

function Stepper({ index }: { index: number }) {
  return (
    <ol className="flex w-full items-center" aria-label="Checkout progress">
      {stages.map((label, step) => (
        <li key={label} className={step ? 'flex flex-1 items-center' : 'flex items-center'} aria-current={index === step ? 'step' : undefined}>
          {step > 0 && <span className={`mx-1 h-px flex-1 sm:mx-4 ${step <= index ? 'bg-sage' : 'bg-hairline'}`} />}
          <span className={`flex items-center gap-1 text-[11px] font-medium sm:gap-2 sm:text-sm ${step > index ? 'text-ink-muted' : 'text-ink'}`}>
            <span className={`grid size-5 place-items-center rounded-full font-editorial-mono text-[10px] sm:size-6 ${step === index ? 'bg-ink text-paper' : step < index ? 'bg-sage text-white' : 'border border-hairline'}`}>
              {step < index ? <Check size={13} aria-label="Done" /> : step + 1}
            </span>
            {label}
          </span>
        </li>
      ))}
    </ol>
  );
}

function OrderSummary({ item }: { item: Item }) {
  const subtotal = item.quantity * item.unit_minor;
  return (
    <div>
      <div className="flex items-center gap-4 border-b border-hairline pb-5">
        <span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-2xl bg-[#ebedf5]">
          <span className="size-8 rounded-full bg-[radial-gradient(circle_at_32%_28%,#769de3,#2d56a0_60%,#1e345f)] shadow-sm" />
        </span>
        <div>
          <h2 className="font-editorial-serif text-2xl font-normal leading-tight">{item.product_name}</h2>
          <p className="mt-1 text-sm text-ink-muted">{item.variant_title} · {item.quantity} × {usd(item.unit_minor)}</p>
        </div>
        <span className="ml-auto text-xs text-ink-muted">USD</span>
      </div>
      <dl className="mt-4 space-y-3 text-sm tabular-nums">
        <div className="flex justify-between"><dt>Item subtotal</dt><dd>{usd(subtotal)}</dd></div>
        {item.ceiling_minor !== undefined && (
          <div className="flex justify-between"><dt>Approval limit</dt><dd>{usd(item.ceiling_minor)}</dd></div>
        )}
        {item.state === 'completed' && item.total_minor !== undefined && (
          <>
            <div className="flex justify-between"><dt>Shipping and tax</dt><dd>{usd(item.total_minor - subtotal)}</dd></div>
            <div className="flex justify-between border-t border-hairline pt-4 text-lg font-semibold"><dt>Simulated total</dt><dd>{usd(item.total_minor)}</dd></div>
          </>
        )}
      </dl>
    </div>
  );
}

export default function AgenPazTrial() {
  const [link, setLink] = useState('');
  const [scenario, setScenario] = useState<Scenario>('success');
  const [catalog, setCatalog] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const [pending, setPending] = useState<Operation | null>('status');
  const [error, setError] = useState(false);
  const active = useRef<AbortController | null>(null);
  // Once a write leaves the browser, only a matching status at or beyond that step
  // can unlock another action. A timeout, stale read or replaced session cannot.
  const progress = useRef<{ intent: string; scenario: Scenario; step: number } | null>(null);

  const call = useCallback(async (command: Command) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 50_000);
    setPending(command.op);
    setError(false);
    if ('intent' in command && progress.current) {
      progress.current.step = 2;
    }
    try {
      const response = await fetch('/api/ops/agenpaz', {
        method: 'POST', cache: 'no-store', credentials: 'same-origin', redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command), signal: controller.signal,
      });
      if (!response.ok) throw new Error();
      const result = await response.json() as View;
      if (active.current !== controller || controller.signal.aborted) throw new Error();
      const previous = progress.current;
      if (command.op === 'catalog') {
        const hit = result as unknown as Record<string, unknown>;
        if (hit.state !== 'catalog' || hit.product_url !== sampleLink ||
            hit.product_name !== 'New Shade' || hit.variant_title !== 'Blue') throw new Error();
        setCatalog(true);
        setLink(sampleLink);
        setView({state:'idle'});
        return;
      }
      if ('intent' in result) {
        const step = result.state === 'prepared' ? 1 : result.state === 'buyer_page' ? 2 : 3;
        if (!['prepared', 'buyer_page', 'completed', 'held'].includes(result.state)
            || !/^[0-9a-f]{32}$/.test(result.intent)
            || (result.state === 'buyer_page' && !result.card)
            || (previous && previous.step >= 2 && (result.intent !== previous.intent
              || result.scenario !== previous.scenario || step < previous.step))) throw new Error();
        progress.current = { intent: result.intent, scenario: result.scenario, step };
        setScenario(result.scenario);
        setLink(sampleLink);
      } else if ((previous && previous.step >= 2)
          || !['idle', 'unsupported', 'choose_variant'].includes(result.state)) {
        throw new Error();
      }
      setView(result);
    } catch {
      if (active.current === controller) setError(true);
    } finally {
      window.clearTimeout(timeout);
      if (active.current === controller) {
        active.current = null;
        setPending(null);
      }
    }
  }, []);

  useEffect(() => {
    if (window.location.hash === '#sample') setLink(sampleLink);
    // Strict Mode probes effects twice in development. Only the surviving mount
    // may establish the HttpOnly session for the first interaction.
    let mounted = true;
    queueMicrotask(() => { if (mounted) void call({ op: 'status' }); });
    return () => {
      mounted = false;
      active.current?.abort();
      active.current = null;
    };
  }, [call]);

  useEffect(() => {
    if (view?.state !== 'buyer_page') return;
    const refresh = () => { if (document.visibilityState === 'visible') void call({op:'status'}); };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [call, view?.state]);

  const busy = pending !== null;
  const item = view && 'intent' in view ? view : null;
  const stage = item ? (item.state === 'prepared' ? 1 : item.state === 'buyer_page' ? 2 : 3) : 0;
  const held = item?.state === 'held';
  const title = !view ? 'Checking trial status' : !item ? 'Choose a product'
    : item.state === 'prepared' ? 'Review your selection'
    : item.state === 'buyer_page' ? 'Continue on AgenPaz'
    : held ? 'Order confirmation missing' : 'Order confirmed';

  return (
    <div className="min-h-screen bg-paper font-editorial-sans text-ink">
      <header className="border-b border-hairline bg-surface">
        <div className="mx-auto flex min-h-16 max-w-5xl items-center justify-between px-4 sm:px-8">
          <Link href="/" className="flex items-center gap-2 text-sm font-medium" prefetch={false}>
            <ArrowLeft size={16} aria-hidden="true" /> Shopping Agent
          </Link>
          <span className="pv-wordmark pv-wordmark--sm">Pivota</span>
        </div>
      </header>
      <main className="mx-auto max-w-[636px] px-4 py-7 sm:px-8 sm:py-10">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-2">
          <span className="text-lg font-semibold tracking-tight">AgenPaz</span>
          <span className="rounded-full bg-terracotta-bg px-3 py-1 text-xs font-medium text-terracotta-ink">Internal simulation · No real charges</span>
        </div>
        <Stepper index={stage} />
        <section aria-busy={busy} className="mt-6 rounded-3xl border border-hairline bg-surface p-5 shadow-sm sm:p-8">
          <div aria-live="polite">
            {stage === 3 && (held
              ? <Clock3 aria-hidden="true" className="mb-4 text-terracotta" size={32} />
              : <CircleCheck aria-hidden="true" className="mb-4 text-sage" size={32} />)}
            <h1 className="pv-headline">{title}</h1>
          </div>
          {error && (
            <p role="alert" className="mt-4 rounded-xl bg-terracotta-bg p-4 text-sm text-terracotta-ink">
              We couldn’t verify the latest status. Refresh status before continuing. Keep this trial open.
            </p>
          )}
          {view && !item && (
            <form className="mt-5" onSubmit={(event) => {
              event.preventDefault();
              if (!busy && !error && link.trim()) void call({ op: 'prepare', product_url: link.trim(), scenario });
            }}>
              <fieldset disabled={busy || error} className="min-w-0">
                <div className="mb-4 flex gap-2">
                  <button type="button" aria-pressed={!catalog} className={`rounded-full px-4 py-2 text-sm ${!catalog ? 'bg-ink text-paper' : 'border border-hairline'}`}
                    onClick={() => { setCatalog(false); setView({state:'idle'}); setLink(''); }}>Paste link</button>
                  <button type="button" aria-pressed={catalog} className={`rounded-full px-4 py-2 text-sm ${catalog ? 'bg-ink text-paper' : 'border border-hairline'}`}
                    onClick={() => void call({op:'catalog'})}>Pivota catalog</button>
                </div>
                {catalog ? <div className="rounded-xl border border-hairline p-4">
                  <p className="text-sm font-medium">New Shade · Blue</p><p className="mt-1 text-xs text-ink-muted">Sample catalog result · store.example</p>
                </div> : <>
                <div className="flex items-center justify-between gap-3">
                  <label className="text-sm font-medium" htmlFor="trial-link">Product link</label>
                  <button type="button" className="py-2 text-sm font-medium text-cd-primary underline underline-offset-4" onClick={() => {
                    setLink(sampleLink);
                    setView({ state: 'idle' });
                  }}>Use sample link</button>
                </div>
                <input id="trial-link" value={link} type="text" inputMode="url" autoComplete="off" spellCheck={false}
                  maxLength={2048} placeholder="https://store.example/products/…"
                  className="w-full min-w-0 rounded-xl border border-hairline bg-paper px-3 py-3 text-base text-ink outline-offset-2 placeholder:text-ink-muted focus:outline-cd-primary sm:text-sm"
                  onChange={(event) => { setLink(event.target.value); setView({ state: 'idle' }); }} />
                <p className="mt-2 text-xs text-ink-muted">Only the sample link works here. Use a separate browser profile for each scenario.</p>
                {view.state === 'unsupported' && <p role="alert" className="mt-2 text-sm text-terracotta-ink">This link is unavailable in the simulation. Use the sample link.</p>}
                {view.state === 'choose_variant' && <p role="alert" className="mt-2 text-sm text-terracotta-ink">Choose the Blue variant using the sample link.</p>}
                </>}
                <fieldset className="mt-6 space-y-2">
                  <legend className="mb-2 text-sm font-medium">Choose a scenario</legend>
                  {(['success', 'hold'] as const).map((value) => (
                    <label key={value} className={`flex cursor-pointer items-center gap-3 rounded-xl border p-4 ${scenario === value ? 'border-cd-primary bg-cd-primary-50' : 'border-hairline'}`}>
                      <input type="radio" name="scenario" value={value} checked={scenario === value} onChange={() => setScenario(value)} className="size-4 accent-cd-primary" />
                      <span className="text-sm font-medium">{value === 'success' ? 'Order confirmed' : 'Payment without order'}</span>
                    </label>
                  ))}
                </fieldset>
                <Button className="mt-6 w-full" size="lg" type="submit" disabled={!link.trim() || busy || error}>
                  {pending === 'prepare' ? 'Checking item…' : 'Preview item'} <ArrowRight aria-hidden="true" size={16} />
                </Button>
              </fieldset>
            </form>
          )}
          {item && (
            <div className="mt-5">
              {held && <p role="alert" className="mb-5 rounded-xl bg-terracotta-bg p-4 text-sm leading-relaxed text-terracotta-ink">
                The payment partner reported payment, but the store hasn’t confirmed an order. Do not pay again. This attempt is on hold for review.
              </p>}
              {item.state !== 'buyer_page' && <OrderSummary item={item} />}
              {item.state === 'prepared' && <>
                <p className="mt-4 text-sm text-ink-muted">Shipping and tax are calculated during checkout. You’ll review a limit before approval.</p>
                <Button size="lg" className="mt-6 w-full" disabled={busy || error} onClick={() => void call({ op: 'start', intent: item.intent })}>
                  {pending === 'start' ? 'Starting…' : 'Start checkout'} <ArrowRight aria-hidden="true" size={16} />
                </Button>
                <Button variant="ghost" className="mt-2 w-full" disabled={busy || error} onClick={() => setView({ state: 'idle' })}>Edit selection</Button>
              </>}
              {item.state === 'buyer_page' && item.card && <>
                <form action="/api/ops/agenpaz" method="post" target="_blank" rel="noopener">
                  <input type="hidden" name="intent" value={item.intent} />
                  <button disabled={busy || error} type="submit"
                    className="group block w-full overflow-hidden rounded-2xl border border-hairline bg-white text-left transition hover:shadow-md disabled:opacity-60">
                    {/* The original gateway preview image may be served cross-origin. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img className="block aspect-[1200/630] w-full" alt="" src={item.card.image} width="1200" height="630" referrerPolicy="no-referrer" />
                    <span className="flex items-center justify-between gap-2 border-t border-hairline p-4">
                      <span>
                        <span className="block text-base font-semibold">{item.card.title}</span>
                        <span className="mt-1 block text-sm text-ink-muted">{item.card.description}</span>
                      </span>
                      <ExternalLink size={18} aria-hidden="true" />
                    </span>
                  </button>
                </form>
                <p className="mt-4 text-sm leading-relaxed text-ink-muted">
                  The card opens the AgenPaz buyer page in a new tab. Use the sample details below. Return here to refresh the status.
                </p>
                <details className="mt-3 rounded-xl bg-paper px-4 py-3 text-sm">
                  <summary className="cursor-pointer font-medium">Sample shipping details</summary>
                  <p className="mt-2 leading-relaxed">Patneedle Examplenee · pat@example.test · +15125550199<br />77 Needle Lane, Needleton, TX 78799, US</p>
                  <p className="mt-2">Use only the simulated saved card. Never enter personal details or a real payment method.</p>
                </details>
              </>}
              {item.state === 'completed' && <p className="mt-4 rounded-xl bg-sage-bg p-4 text-sm leading-relaxed text-ink-2">The simulated payment and store receipt match. No real order was placed.</p>}
            </div>
          )}
        </section>
        <div className="mt-3 flex items-center justify-between gap-3 px-2 text-xs text-ink-muted">
          <span>store.example · US / USD</span>
          <button type="button" disabled={busy} onClick={() => void call({ op: 'status' })} className="flex items-center gap-2 py-3 text-sm font-medium text-ink disabled:opacity-60">
            <RefreshCw aria-hidden="true" size={14} className={pending === 'status' ? 'motion-safe:animate-spin' : ''} />Refresh status
          </button>
        </div>
      </main>
    </div>
  );
}
