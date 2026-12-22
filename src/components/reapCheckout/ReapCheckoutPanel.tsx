'use client';
import { readExpectedMoney, type ExpectedMoney } from '@/lib/reapCheckout/expectedMoney';
import { readSelection } from '@/lib/reapCheckout/selection';

// The payment-partner checkout flow for ONE product: buyer details -> quote -> hand-off to Reap's own page ->
// status. Rendered inside the PDP's ResponsiveSheet by ReapCheckoutEntry.
//
// Guards this component keeps (see lib/reapCheckout/*):
//   - no card field, no iframe, no proxy: the only payment step is a NEW TAB on Reap's hosted page,
//     opened only when vetReapHostedUrl says the link is Reap's (checked on the server AND here)
//   - no price math: the quote is the checkout's own totals rows, formatted, in the order sent
//   - the offer code is sent exactly as typed; what it came to is read from the checkout's messages
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ExternalLink, Loader2, Lock, ShieldCheck } from 'lucide-react';
import { isCheckoutForItem, type ReapCheckoutView, type ReapTotalRow } from '@/lib/reapCheckout/checkoutView';
import { vetReapHostedUrl } from '@/lib/reapCheckout/hostedUrl';
import { formatMinorAmount } from '@/lib/reapCheckout/formatMinor';
import { MAX_OFFER_CODE_CODE_POINTS, validateReapCreateBody } from '@/lib/reapCheckout/createRequest';
import { ATTEMPT_PREFIX, type Attempt, readAttempt, writeAttempt, requestFingerprint, withAttemptLock } from '@/lib/reapCheckout/attempt';
import { fetchReapCheckout, useReapCheckoutPoll, latestCheckoutReadGeneration } from './useReapCheckoutPoll';

// The open checkout for a product survives the sheet closing, a reload, AND a new tab (the buyer may come
// back to the PDP from the Reap tab, whose sessionStorage is empty): its id is kept in localStorage, shared
// by every tab of this origin until an explicit safe reset. Only the id — no buyer data. Without this, a buyer returning in
// the Reap tab would see an empty form and could open a second purchase without knowing.
export { ACTIVE_KEY_PREFIX, readActiveCheckoutId, writeActiveCheckoutId, readActiveFlag, markActive } from '@/lib/reapCheckout/recoveryMarkers';
import { ACTIVE_KEY_PREFIX, MARKER_KEY_PREFIX, readActiveCheckoutId, writeActiveCheckoutId, readActiveFlag, markActive, hasPaymentRisk, isSettledCheckout, preserveActiveEvidence, persistCheckoutEvidence, hasUnsettledEvidence, resolveContinuationEvidence } from '@/lib/reapCheckout/recoveryMarkers';

/** Called only after every checkout/attempt has been authoritatively settled. */
export function clearAllActiveCheckouts() {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(ACTIVE_KEY_PREFIX) || key.startsWith(ATTEMPT_PREFIX) || key.startsWith(MARKER_KEY_PREFIX)) localStorage.removeItem(key);
  }
}

// A module-level function, so a caller that passes no fetchImpl hands the poll hook the SAME function on
// every render (a fresh closure per render used to re-arm the poll timer on each parent re-render).
const defaultFetch: typeof fetch = (...a) => fetch(...a);

export type ReapCheckoutPanelProps = {
  itemSource?: "reap_variant" | "cart_link";
  expectedMoney?: ExpectedMoney | null;
  productId: string;
  variantId?: string;
  variantLabel?: string;
  productTitle: string;
  merchantDomain: string;
  market: string;
  storeUrl?: string | null;
  storeLabel?: string | null;
  /** The quantity chosen on the PDP; sent to create_checkout so the merchant's quote prices it. 1..10. */
  quantity?: number;
  /** The terms the buyer accepts, shown as a link. The server records the consent version; the buyer is not shown it. */
  terms?: { url: string } | null;
  /** Test seams. */
  fetchImpl?: typeof fetch;
  openWindow?: (url: string) => void;
  now?: () => number;
  newIdempotencyKey?: () => string;
};

type FormState = {
  email: string;
  first_name: string;
  last_name: string;
  phone: string;
  address_line1: string;
  address_line2: string;
  city: string;
  region: string;
  postal_code: string;
  offer_code: string;
  consent: boolean;
};

const EMPTY_FORM: FormState = {
  email: '',
  first_name: '',
  last_name: '',
  phone: '',
  address_line1: '',
  address_line2: '',
  city: '',
  region: '',
  postal_code: '',
  offer_code: '',
  consent: false,
};

type Fallback =
  | { kind: 'not_reap'; offerCodeNotApplied: boolean; availableWithConsent: boolean }
  | { kind: 'seller_mismatch'; cause: 'different_seller' | 'seller_unconfirmed' }
  | { kind: 'not_available' }
  | { kind: 'paused' }
  | { kind: 'refused' }
  | { kind: 'retired'; key: string; scope: string; fingerprint: string; receipt: string }
  | { kind: 'error'; message: string };

function defaultIdempotencyKey(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

export function defaultOpenWindow(url: string) {
  window.open(url, '_blank', 'noopener,noreferrer');
}

const ROW_LABELS: Record<string, string> = {
  subtotal: 'Items',
  fulfillment: 'Shipping',
  tax: 'Tax',
  discount: 'Discount',
  fee: 'Fee',
  total: 'Total',
};

function rowLabel(row: ReapTotalRow): string {
  if (row.displayText === 'Rounding') return 'Rounding';
  return ROW_LABELS[row.type] || row.type;
}

export function QuoteSummary({ view }: { view: ReapCheckoutView }) {
  const rows = view.totals;
  if (!rows.length) return null;
  const hasTaxRow = rows.some((r) => r.type === 'tax');
  return (
    <div className="rounded-xl border border-border bg-background/60 p-3" data-testid="reap-quote">
      {view.lineItems.map((li, i) => (
        <div key={i} className="mb-2 text-sm font-medium text-foreground">
          {li.title}
          {li.quantity > 1 ? <span className="text-muted-foreground"> × {li.quantity}</span> : null}
        </div>
      ))}
      <dl className="space-y-1 text-sm">
        {rows.map((row, i) => {
          const isTotal = row.type === 'total';
          return (
            <div
              key={`${row.type}-${i}`}
              className={
                isTotal
                  ? 'mt-1 flex justify-between border-t border-border pt-2 font-semibold text-foreground'
                  : 'flex justify-between text-muted-foreground'
              }
              data-testid={`reap-row-${row.type}`}
            >
              <dt>{rowLabel(row)}</dt>
              <dd className={row.type === 'discount' && row.amountMinor < 0 ? 'text-emerald-700' : undefined}>
                {formatMinorAmount(row.amountMinor, view.currency)}
              </dd>
            </div>
          );
        })}
        {!hasTaxRow && view.taxIncluded ? (
          <div className="text-xs text-muted-foreground" data-testid="reap-tax-included">
            Tax included in prices
          </div>
        ) : null}
      </dl>
    </div>
  );
}

function OfferCodeNote({ view }: { view: ReapCheckoutView }) {
  const { outcome, code } = view.offerCode;
  if (!outcome) return null;
  const text: Record<string, string> = {
    pending: `Offer code ${code ? `“${code}” ` : ''}sent to the merchant — waiting for the price.`,
    applied: 'Offer code applied by the merchant.',
    no_discount: 'Offer code accepted, but it took nothing off this order.',
    not_applied_invalid: 'Code not applied: the merchant did not accept it. The total has no discount.',
    not_applied_expired: 'Code not applied: it has expired. The total has no discount.',
  };
  const warn = outcome === 'not_applied_invalid' || outcome === 'not_applied_expired';
  return (
    <p
      className={warn ? 'text-sm font-medium text-amber-700' : 'text-sm text-emerald-700'}
      data-testid="reap-offer-code"
      data-outcome={outcome}
    >
      {text[outcome]}
    </p>
  );
}

function Deadline({ iso, now, verb = 'Approve by' }: { iso: string | null; now: () => number; verb?: string }) {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const mins = Math.max(0, Math.round((at - now()) / 60000));
  const clock = new Date(at).toLocaleString(undefined, mins < 12 * 60
    ? { hour: 'numeric', minute: '2-digit' }
    : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  // Minutes only while they are meaningful; a far deadline is shown as a time, not a count.
  const left = mins < 1 ? ' (less than a minute left)' : mins <= 60 ? ` (about ${mins} min left)` : '';
  return (
    <p className="text-xs text-muted-foreground" data-testid="reap-deadline">
      {verb} {clock}{left}. After that this link expires. We will confirm the checkout status.
    </p>
  );
}

/**
 * The approval deadline, made prominent. It is the merchant quote's TTL (about five minutes from pricing);
 * Reap's own page may show a longer timer (its page expiry, ~15 min), but after THIS time the purchase fails.
 */
export function DeadlineBanner({ iso, now }: { iso: string | null; now: () => number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, []);
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const mins = Math.max(0, Math.ceil((at - now()) / 60000));
  const clock = new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return (
    <div role="alert" className="rounded-xl border-2 border-amber-500 bg-amber-50 p-3" data-testid="reap-deadline-banner">
      <p className="text-sm font-semibold text-amber-900">
        {at <= now() ? 'The approval window closed' : <>Approve within {mins <= 1 ? '1 minute' : `${mins} minutes`} — by {clock}</>}
      </p>
      <p className="mt-1 text-xs text-amber-900">
        Our payment partner&apos;s page may show a longer timer. This deadline — the merchant&apos;s quote — is the one that counts:
        after it, do not approve through an old link. We will confirm the final status before you try again.
      </p>
    </div>
  );
}

const PAY_NOTE =
  'Our payment partner handles your card on its own secure page. Pivota never sees or stores your card details, and nothing is charged until you approve the total there.';

function HandOff({
  view,
  openWindow,
  label,
  now,
}: {
  view: ReapCheckoutView;
  openWindow: (url: string) => void;
  label: string;
  now: () => number;
}) {
  const [, tick] = useState(0);
  useEffect(() => { const timer = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(timer); }, []);
  const deadlines = [view.expiresAt, ...(view.phase === 'awaiting_approval' ? [view.approvalDeadline] : [])]
    .filter((v): v is string => Boolean(v)).map(Date.parse);
  const expired = () => !deadlines.length || deadlines.some((deadline) => !Number.isFinite(deadline) || deadline <= now());
  const url = view.continueUrl ? vetReapHostedUrl(view.continueUrl) : null;
  if (url && expired()) return <p data-testid="reap-link-expired" className="text-sm text-amber-700">{!deadlines.length || deadlines.some((deadline) => !Number.isFinite(deadline)) ? 'We could not confirm this payment link’s deadline.' : 'This payment link expired.'} Checking the final status; do not start another checkout yet.</p>;
  if (!url) {
    return (
      <p className="text-sm font-medium text-red-700" data-testid="reap-link-refused">
        We couldn&apos;t verify this link as our payment partner&apos;s, so we won&apos;t open it. Please try again in a
        moment; if you already approved a payment on our payment partner&apos;s page, check your email before trying again.
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={() => { if (!expired()) openWindow(url); else tick((n) => n + 1); }}
        className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-foreground text-sm font-semibold text-background"
        data-testid="reap-continue"
      >
        <Lock className="h-4 w-4" aria-hidden />
        {label}
        <ExternalLink className="h-4 w-4" aria-hidden />
      </button>
      <p className="flex gap-2 text-xs text-muted-foreground" data-testid="reap-pay-note">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        {PAY_NOTE}
      </p>
    </div>
  );
}

const TERMINAL_COPY: Record<string, { title: string; body: string }> = {
  failed: {
    title: 'This purchase did not go through',
    body: 'Nothing was charged. You can start a new checkout.',
  },
  expired: {
    title: 'This checkout expired',
    body: 'Nothing was charged. Start a new checkout to try again.',
  },
  refused: {
    title: 'The merchant could not price this order exactly',
    body: 'Nothing was charged. You can start a new checkout or try again later.',
  },
};

/** Phases past the approval step: the buyer approved on Reap, so money may have moved. */
const PAST_APPROVAL_PHASES: ReadonlySet<string> = new Set(['processing', 'completed']);

/**
 * Approval handoff, observed approval, and unknown/positive dispatch can all imply payment risk.
 * Enrollment alone does not. Only authoritative no-dispatch permits a terminal retry.
 */
export function outcomeUncertain(view: ReapCheckoutView, mayHavePaid: boolean): boolean {
  // No-dispatch is an explicit backend fact, never inferred from missing provider ids or an unclicked link.
  return (mayHavePaid || view.checkoutDispatchState !== 'not_dispatched') && ['failed', 'expired', 'refused'].includes(view.phase);
}

function retryHint(reason: string | null): string | null {
  if (reason === 'approval_window_lapsed') return 'The total was not approved within the quote window (about five minutes).';
  if (reason === 'offer_code_rejected') return 'The merchant refused the offer code. Try again without it.';
  return null;
}

function StatusView({
  view,
  openWindow,
  now,
  onRestart,
  storeLink,
  paused,
  gaveUp,
  consecutiveErrors,
  onRefresh,
  mayHavePaid,
}: {
  mayHavePaid: boolean;
  view: ReapCheckoutView;
  openWindow: (url: string) => void;
  now: () => number;
  onRestart: (withoutCode: boolean) => void;
  storeLink: ReactNode;
  paused: boolean;
  gaveUp: boolean;
  consecutiveErrors: number;
  onRefresh: () => void;
}) {
  if (view.reviewRequired) {
    return (
      <div className="space-y-3" data-testid="reap-status" data-phase={view.phase}>
        <div className="space-y-2" data-testid="reap-review-required" role="status">
          <p className="text-base font-semibold">This checkout needs review</p>
          <p className="text-sm text-muted-foreground">We are checking its status. Contact support if it stays here. Do not start another checkout or approve an old link.</p>
        </div>
        <QuoteSummary view={view} />
        <button type="button" onClick={onRefresh} className="text-sm font-medium underline" data-testid="reap-refresh">Check status now</button>
      </div>
    );
  }
  // Saving a card is not approval: the second step names what the buyer is doing in this phase.
  const steps = ['Pricing', view.phase === 'needs_card' ? 'Add card' : 'Approve order', 'Placing order', 'Done'];
  const stepIndex =
    view.phase === 'preparing' ? 0
      : view.phase === 'needs_card' || view.phase === 'awaiting_approval' ? 1
        : view.phase === 'processing' ? 2
          : view.phase === 'completed' ? 3
            : -1;
  return (
    <div className="space-y-4" data-testid="reap-status" data-phase={view.phase}>
      {stepIndex >= 0 ? (
        <ol className="flex gap-1" aria-label="Checkout progress">
          {steps.map((s, i) => (
            <li
              key={s}
              className={`flex-1 border-t-2 pt-1 text-[11px] ${i <= stepIndex ? 'border-foreground text-foreground' : 'border-border text-muted-foreground'}`}
              aria-current={i === stepIndex ? 'step' : undefined}
            >
              {s}
            </li>
          ))}
        </ol>
      ) : null}

      {view.phase === 'preparing' ? (
        <div className="space-y-2">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />{' '}
            {mayHavePaid
              ? 'Checking the status of your purchase…'
              : 'Confirming the item and getting your total from the merchant…'}
          </p>
          {/* After a hand-off (e.g. a degraded read once Reap's page was opened) "nothing is charged" is a guess. */}
          <p className="text-xs text-muted-foreground" data-testid="reap-preparing-copy">
            {mayHavePaid ? 'This usually takes under a minute.' : 'This usually takes under a minute. Nothing is charged.'}
          </p>
          <OfferCodeNote view={view} />
          {view.viewUnavailable ? (
            <p className="text-xs text-amber-700" data-testid="reap-view-unavailable">
              Status is temporarily unavailable — still checking. Do not start another checkout.
            </p>
          ) : null}
        </div>
      ) : null}

      {view.phase === 'unknown' ? <p data-testid="reap-unknown" className="text-sm text-amber-700">Checkout status is unavailable. {mayHavePaid ? 'Payment may have been taken. ' : ''}Do not start another checkout while we confirm this attempt.</p> : null}
      {view.phase === 'needs_card' ? (
        <div className="space-y-3">
          <p className="text-sm font-medium">Add a card on our payment partner&apos;s secure page to continue.</p>
          <p className="text-sm text-muted-foreground">Saving a card does not approve this order. After saving it, return to this Pivota tab. We will check the card status and show a separate step to approve your order total.</p>
          <QuoteSummary view={view} />
          <HandOff view={view} openWindow={openWindow} label="Add card securely" now={now} />
          <Deadline iso={view.expiresAt} now={now} verb="Link valid until" />
        </div>
      ) : null}

      {view.phase === 'awaiting_approval' ? (
        <div className="space-y-3">
          <DeadlineBanner iso={view.approvalDeadline || view.expiresAt} now={now} />
          <p className="text-sm font-medium">Your total is ready. Review and approve it on our payment partner&apos;s page.</p>
          <QuoteSummary view={view} />
          <OfferCodeNote view={view} />
          <HandOff view={view} openWindow={openWindow} label="Review and approve order" now={now} />
          <p className="text-xs text-muted-foreground">
            After approving, come back to this tab — it updates on its own.
          </p>
        </div>
      ) : null}

      {view.phase === 'deadline_passed' ? (
        <div className="space-y-2">
          <p className="text-sm font-semibold">The approval window closed</p>
          <p className="text-sm text-muted-foreground" data-testid="reap-deadline-passed-copy">
            {mayHavePaid
              ? 'Confirming the final status… If you approved on our payment partner’s page, check your email or card statement before trying again.'
              : 'Nothing was charged. Confirming the final status…'}
          </p>
        </div>
      ) : null}

      {view.phase === 'processing' ? (
        <div className="space-y-2">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Approved. Our payment partner is placing your
            order with the merchant…
          </p>
          <QuoteSummary view={view} />
        </div>
      ) : null}

      {view.phase === 'completed' ? (
        <div className="space-y-3" data-testid="reap-completed">
          <p className="text-base font-semibold">{view.environment === 'live' ? 'Order placed' : view.environment === 'sandbox' ? 'Sandbox checkout completed' : 'Checkout completed — environment unconfirmed'}</p>
          {view.orderReference ? (
            <p className="text-sm">
              {view.environment === 'live' ? 'Merchant order reference:' : 'Checkout reference:'} <span className="font-mono font-semibold" data-testid="reap-order-ref">{view.orderReference}</span>
            </p>
          ) : null}
          <QuoteSummary view={view} />
          <p className="text-xs text-muted-foreground">
            {view.environment === 'live' ? 'The merchant will email your confirmation and shipping updates. Payment was handled by our payment partner.' : view.environment === 'sandbox' ? 'This sandbox result alone does not establish a real merchant order or shipment. Confirm whether this run was simulated.' : 'Environment unconfirmed. This result alone does not establish a real merchant order or shipment.'}
          </p>
        </div>
      ) : null}

      {['failed', 'expired', 'refused'].includes(view.phase) && outcomeUncertain(view, mayHavePaid) ? (
        <div className="space-y-3" data-testid="reap-terminal-uncertain">
          <p className="text-base font-semibold">We couldn&apos;t confirm your order</p>
          <p className="text-sm text-muted-foreground">
            Check your email or card statement before trying again. If you were charged, the merchant&apos;s
            confirmation email has the details.
          </p>
          <button type="button" onClick={onRefresh} className="text-sm font-medium underline" data-testid="reap-refresh">Check status now</button>
        </div>
      ) : null}

      {['failed', 'expired', 'refused'].includes(view.phase) && !outcomeUncertain(view, mayHavePaid) ? (
        <div className="space-y-3" data-testid="reap-terminal">
          <p className="text-base font-semibold">{TERMINAL_COPY[view.phase].title}</p>
          <p className="text-sm text-muted-foreground">{TERMINAL_COPY[view.phase].body}</p>
          {retryHint(view.terminalReason) ? (
            <p className="text-sm text-muted-foreground" data-testid="reap-retry-hint">{retryHint(view.terminalReason)}</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onRestart(view.terminalReason === 'offer_code_rejected')}
              className="h-10 rounded-full bg-foreground px-4 text-sm font-semibold text-background"
              data-testid="reap-restart"
            >
              Start a new checkout
            </button>

          </div>
        </div>
      ) : null}

      {!view.terminal && (paused || gaveUp || consecutiveErrors >= 3) ? (
        <button
          type="button"
          onClick={onRefresh}
          className="text-sm font-medium underline underline-offset-2"
          data-testid="reap-refresh"
        >
          {paused ? 'Paused while you were away — check status now' : 'Check status now'}
        </button>
      ) : null}
    </div>
  );
}

function Field({
  label,
  name,
  value,
  onChange,
  type = 'text',
  required = true,
  autoComplete,
  error,
}: {
  label: string;
  name: keyof FormState;
  value: string;
  onChange: (name: keyof FormState, value: string) => void;
  type?: string;
  required?: boolean;
  autoComplete?: string;
  error?: string | null;
}) {
  return (
    <label className="block text-xs font-medium text-muted-foreground">
      {label}
      {required ? null : <span className="font-normal"> (optional)</span>}
      <input
        name={name}
        type={type}
        value={value}
        required={required}
        autoComplete={autoComplete}
        onChange={(e) => onChange(name, e.target.value)}
        aria-invalid={error ? true : undefined}
        className="mt-1 block h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none focus:border-foreground"
      />
      {error ? <span className="mt-1 block text-xs text-red-700">{error}</span> : null}
    </label>
  );
}

export function ReapCheckoutPanel(props: ReapCheckoutPanelProps) {
  const fetchImpl = props.fetchImpl || defaultFetch;
  const openWindow = props.openWindow || defaultOpenWindow;
  const now = props.now || Date.now;
  const newKey = props.newIdempotencyKey || defaultIdempotencyKey;

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [handoffProblem, setHandoffProblem] = useState<string | null>(null);
  const [resetProblem, setResetProblem] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<{ field: string; message: string } | null>(null);
  const [fallback, setFallback] = useState<Fallback | null>(null);
  // An unresolved body keeps its key across tabs/reloads. Changed details are refused until its
  // outcome is known; only an authoritative no-checkout refusal permits a new attempt.
  const [pendingAttempt, setPendingAttempt] = useState(() => { try { return Boolean(readAttempt(props.productId)?.resolved === false); } catch { return true; } });
  const quantity = Math.min(10, Math.max(1, Math.floor(Number(props.quantity) || 1)));
  const poll = useReapCheckoutPoll(null, { fetchImpl });
  // Sticky evidence is checkout-bound; an enrollment flag can never erase an approval in another tab.
  const seenRisk = useRef(new Set<string>());
  const continuationReadFloor = useRef(latestCheckoutReadGeneration());
  const continuationDispatchFloor = useRef(latestCheckoutReadGeneration());
  const latestView = useRef(poll.view);
  latestView.current = poll.view;
  const [, evidenceChanged] = useState(0);
  const currentId = poll.view?.id || readActiveCheckoutId(props.productId);
  const dispatchRisk = Boolean(poll.view && poll.view.checkoutDispatchState !== 'not_dispatched');
  if (currentId && (hasPaymentRisk(props.productId, currentId) || dispatchRisk ||
      Boolean(poll.view && PAST_APPROVAL_PHASES.has(poll.view.phase)))) seenRisk.current.add(currentId);
  const mayHavePaid = Boolean(currentId && seenRisk.current.has(currentId)) || hasUnsettledEvidence(props.productId);
  useEffect(() => {
    const key = ACTIVE_KEY_PREFIX + props.productId;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== key && !event.key.startsWith(MARKER_KEY_PREFIX)) return;
      if (event.key?.startsWith(MARKER_KEY_PREFIX) && event.key.endsWith('/continuationPending') && event.newValue) {
        continuationReadFloor.current = latestCheckoutReadGeneration();
        continuationDispatchFloor.current = continuationReadFloor.current;
      }
      if (event.key === key) {
        try {
          preserveActiveEvidence(props.productId, event.oldValue);
          preserveActiveEvidence(props.productId, event.newValue);
        } catch { if (currentId) seenRisk.current.add(currentId); }
      }
      evidenceChanged((n) => n + 1);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [props.productId, currentId]);
  // Serialize with restart/reset, and bind the marker and URL to the exact displayed checkout/stage.
  const handOff = (url: string) => {
    const view = poll.view;
    void withAttemptLock(async () => {
      if (!view || latestView.current?.id !== view.id || latestView.current.phase !== view.phase ||
          latestView.current.continueUrl !== view.continueUrl || latestView.current.terminal || latestView.current.reviewRequired || readActiveCheckoutId(props.productId) !== view.id ||
          !['needs_card', 'awaiting_approval'].includes(view.phase) || view.viewUnavailable ||
          vetReapHostedUrl(view.continueUrl) !== url) throw new Error('Checkout changed in another tab. Check its status before continuing.');
      const deadlines = [view.expiresAt, ...(view.phase === 'awaiting_approval' ? [view.approvalDeadline] : [])].filter(Boolean) as string[];
      if (!deadlines.length || deadlines.some((value) => !Number.isFinite(Date.parse(value)) || Date.parse(value) <= now())) {
        throw new Error('This link expired. Check the checkout status before continuing.');
      }
      const flag = view.phase === 'needs_card' ? 'enrollmentOpened' : 'approvalOpened';
      if (!markActive(props.productId, flag, view.id)) throw new Error('We could not save payment recovery in this browser. Do not approve payment until recovery can be saved.');
      if (flag === 'approvalOpened') seenRisk.current.add(view.id);
      evidenceChanged((n) => n + 1);
      setHandoffProblem(null);
      openWindow(url);
    }).catch((error) => setHandoffProblem(error instanceof Error ? error.message : 'Checkout recovery could not be saved.'));
  };
  const [restoring, setRestoring] = useState(true);
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [restoredGone, setRestoredGone] = useState(false);
  // The last seller the server verified FOR ONE CHECKOUT ID; a degraded read of that checkout publishes
  // none, and must not blank it. Keyed by id, so a previous checkout's seller never vouches for a new one.
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== null && !event.key.startsWith(ACTIVE_KEY_PREFIX) && !event.key.startsWith(ATTEMPT_PREFIX)) return;
      try {
        const current = readAttempt(props.productId);
        setPendingAttempt(current?.resolved === false);
        if (current?.retirementReceipt && !readActiveCheckoutId(props.productId)) {
          setFallback({kind:'retired',key:current.key,scope:current.scope,fingerprint:current.fingerprint,receipt:current.retirementReceipt});
        }
      } catch { setPendingAttempt(true); }
      if (event.key === ACTIVE_KEY_PREFIX + props.productId) setRestoreAttempt((n) => n + 1);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [props.productId]);
  const [lastSeller, setLastSeller] = useState<{ id: string; domain: string } | null>(null);

  // Restore an open checkout for this product (sheet re-opened, or the buyer came back from Reap).
  // A failed read is NOT "no checkout": offering the form then would invite a second purchase.
  useEffect(() => {
    const id = readActiveCheckoutId(props.productId);
    if (!id) {
      try {
        const attempt = readAttempt(props.productId);
        if (attempt?.retirementReceipt) setFallback({kind:'retired',key:attempt.key,scope:attempt.scope,fingerprint:attempt.fingerprint,receipt:attempt.retirementReceipt});
      } catch { setPendingAttempt(true); }
      setRestoring(false);
      return undefined;
    }
    let alive = true;
    setRestoring(true);
    setRestoreFailed(false);
    void fetchReapCheckout(id, fetchImpl).then((out) => {
      if (!alive) return;
      if ('view' in out) { setRestoredGone(false); poll.reset(out.view, out.readGeneration); }
      else if ('notFound' in out) setRestoredGone(true);
      else setRestoreFailed(true);
      setRestoring(false);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.productId, restoreAttempt]);

  const onChange = useCallback((name: keyof FormState, value: string) => {
    setForm((f) => ({ ...f, [name]: value }));
  }, []);

  const codePoints = useMemo(() => [...form.offer_code].length, [form.offer_code]);

  const storeLink = null;

  const continuingCheckout = Boolean(poll.view?.contactReentryRequired && !poll.view.terminal &&
    poll.view.checkoutDispatchState === 'not_dispatched' && !poll.view.reviewRequired && !mayHavePaid);

  useEffect(() => {
    if (poll.view?.contactReentryRequired) setForm(EMPTY_FORM);
  }, [poll.view?.id, poll.view?.contactReentryRequired]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFieldError(null);
    setFallback(null);
    if (!form.consent) {
      setFieldError({ field: 'consent', message: 'Please accept the terms to continue.' });
      return;
    }
    if (codePoints > MAX_OFFER_CODE_CODE_POINTS) {
      setFieldError({ field: 'offer_code', message: 'Offer codes are at most 128 characters.' });
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    let continuationDispatchedId: string | null = null;
    try {
      await withAttemptLock(async () => {
        const existing = readAttempt(props.productId);
        if (!readActiveCheckoutId(props.productId) && hasUnsettledEvidence(props.productId)) throw new Error('An earlier checkout is unresolved. Contact support before starting again.');
        if (existing?.retirementReceipt) {
          if (readActiveCheckoutId(props.productId)) { setRestoreAttempt((n) => n + 1); return; }
          setPendingAttempt(false);
          setFallback({kind:'retired',key:existing.key,scope:existing.scope,fingerprint:existing.fingerprint,receipt:existing.retirementReceipt});
          return;
        }
        // An unresolved legacy attempt keeps price fields absent. Never infer them
        // from its old selection or from a new catalog/displayed amount.
        const originalMoney = existing?.resolved === false || continuingCheckout ? existing?.expectedMoney : props.expectedMoney;
        if (existing?.resolved !== false && !readExpectedMoney(originalMoney)) throw new Error("The displayed price could not be confirmed. Checkout was not created.");
        const requestBody = {
            ...originalMoney,
            product_id: props.productId,
            ...(props.variantId ? { variant_id: props.variantId } : {}),
            merchant_domain: props.merchantDomain,
            quantity,
            consent: form.consent,
            // EXACTLY as typed; an empty field is "no code".
            ...(form.offer_code !== '' ? { offer_code: form.offer_code } : {}),
            buyer: {
              email: form.email,
              first_name: form.first_name,
              last_name: form.last_name,
              phone: form.phone,
              address_line1: form.address_line1,
              address_line2: form.address_line2,
              city: form.city,
              region: form.region,
              postal_code: form.postal_code,
              country: props.market,
            },
        };
        const validated = validateReapCreateBody({ ...requestBody, idempotency_key: 'validation-only' });
        if (!validated.ok) { setFieldError({ field: validated.field, message: validated.message }); return; }
        // Historical attempts without a stored source preserve their original fingerprint.
        const itemSource = existing ? existing.itemSource : props.itemSource;
        const normalized = { ...validated.input, merchant_domain: props.merchantDomain, ...(itemSource ? { item_source: itemSource } : {}) };
        const { idempotency_key: _validationKey, ...initialPayload } = normalized;
        let payload: Omit<import('@/lib/reapCheckout/createRequest').ReapCreateInput,'idempotency_key'> = initialPayload;
        const active = readActiveCheckoutId(props.productId);
        const session = await fetchImpl('/api/reap-checkout/session', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' });
        const sessionBody = await session.json();
        if (!session.ok || typeof sessionBody?.scope !== 'string') throw new Error('Buyer session could not be established. Try again without changing the checkout details.');
        if (existing && existing.scope !== sessionBody.scope) throw new Error('Buyer session changed. Contact support to confirm the previous attempt before starting again.');
        if (continuingCheckout && (!existing || existing.retirementReceipt || active !== poll.view?.id ||
            latestView.current?.id !== active || latestView.current.terminal || !latestView.current.contactReentryRequired ||
            latestView.current.checkoutDispatchState !== 'not_dispatched' || latestView.current.reviewRequired ||
            hasUnsettledEvidence(props.productId) || hasPaymentRisk(props.productId, active))) {
          throw new Error('The original checkout recovery details could not be confirmed. Check its status or contact support before continuing.');
        }
        if (active && !continuingCheckout) { setRestoreAttempt((n) => n + 1); return; }
        if ((existing?.resolved === false || continuingCheckout) && existing?.selection) {
          // Recover the recorded canonical selector even if the current PDP/default/source changed.
          // No preparation or present catalog/proof/price lookup is permitted for an unresolved attempt.
          payload = {...payload, item_source:existing.selection.item_source, variant_id:existing.selection.variant_id, selection:existing.selection};
        } else if (!continuingCheckout && existing?.resolved !== false && payload.variant_id && itemSource !== 'reap_variant') {
          const prepared=await fetchImpl('/api/reap-checkout/prepare',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},
            body:JSON.stringify({...payload,item_source:'cart_link',idempotency_key:'selection-read-only',buyer_scope:sessionBody.scope})});
          const selection=readSelection((await prepared.json().catch(()=>null))?.selection);
          if (!prepared.ok || !selection || selection.variant_id!==payload.variant_id || selection.quantity!==payload.quantity
            || selection.market!==props.market || selection.merchant_domain!==props.merchantDomain
            || selection.unit_price_minor!==originalMoney?.expected_unit_price_minor || selection.currency!==originalMoney?.expected_currency) {
            throw new Error('The selected variant could not be confirmed. Checkout was not created.');
          }
          payload={...payload,item_source:selection.item_source,selection};
        }
        let fingerprint = await requestFingerprint(payload);
        // A pending pre-variant attempt must recover its ORIGINAL request, never
        // silently add a selector to a body the provider may already have seen.
        if ((existing?.resolved === false || continuingCheckout) && existing && existing.fingerprint !== fingerprint && payload.variant_id) {
          const { variant_id: _selectedVariant, ...legacyPayload } = payload;
          const legacyFingerprint = await requestFingerprint(legacyPayload);
          if (existing.fingerprint === legacyFingerprint) {
            payload = legacyPayload;
            fingerprint = legacyFingerprint;
          }
        }
        if (existing && (!existing.resolved || continuingCheckout) && (existing.scope !== sessionBody.scope || existing.fingerprint !== fingerprint)) {
          throw new Error('An earlier checkout attempt is unresolved. Re-enter exactly the same details to recover it. If your buyer session changed, contact support before starting again.');
        }
        if (continuingCheckout) {
          // The fingerprint above yields to the event loop, so a poll may have changed this checkout since the
          // guard. Re-check here, with nothing awaited between this and the request: never resume a checkout
          // this tab already shows as ended, under review, or dispatched.
          const latest = latestView.current;
          if (latest?.id === active && latest.terminal && readActiveCheckoutId(props.productId) === active) return; // its status view now speaks for it
          if (readActiveCheckoutId(props.productId) !== active || latest?.id !== active || latest.terminal || !latest.contactReentryRequired ||
              latest.checkoutDispatchState !== 'not_dispatched' || latest.reviewRequired ||
              hasUnsettledEvidence(props.productId) || hasPaymentRisk(props.productId, active!)) {
            throw new Error('This checkout changed while we were confirming your details. Check its status before continuing.');
          }
          // Dedicated same-purchase continuation. No new key, preparation, create, or retry fallback.
          continuationReadFloor.current = latestCheckoutReadGeneration();
          continuationDispatchFloor.current = continuationReadFloor.current;
          if (!markActive(props.productId, 'continuationPending', active!)) throw new Error('Checkout continuation recovery could not be saved.');
          // Render the in-flight continuation now (status, no restart), not only on the next read.
          evidenceChanged((n) => n + 1);
          continuationDispatchedId = active;
          const res = await fetchImpl(`/api/reap-checkout/${encodeURIComponent(active!)}/resume`, {
            method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...payload, idempotency_key: existing!.key, buyer_scope: existing!.scope, ...(existing!.consentVersion ? { consent_version: existing!.consentVersion } : {}) }),
          });
          const body = await res.json().catch(() => null);
          if (!res.ok || !body?.checkout || body.checkout.id !== active || !isCheckoutForItem(body.checkout, props.productId)) {
            throw new Error('We could not confirm continuation of this checkout. Check its status; do not start another purchase.');
          }
          if (readActiveCheckoutId(props.productId) !== active) throw new Error('Checkout changed in another tab. Check its status before continuing.');
          if (body.checkout.checkoutDispatchState !== 'not_dispatched') persistCheckoutEvidence(props.productId, active!, 'dispatchRisk');
          resolveContinuationEvidence(props.productId, active!);
          continuationDispatchedId = null;
          setHandoffProblem(null);
          setForm(EMPTY_FORM);
          poll.reset(body.checkout as ReapCheckoutView);
          return;
        }
        const recovering = existing?.resolved === false;
        const base: Attempt = existing && existing.scope === sessionBody.scope && existing.fingerprint === fingerprint
          ? existing : { fingerprint, key: newKey(), scope: sessionBody.scope, resolved: false, ...(payload.item_source ? { itemSource:payload.item_source } : {}), ...(payload.selection ? {selection:payload.selection} : {}), ...(originalMoney ? {expectedMoney:originalMoney} : {}) };
        // A new create records today's consent version; one being recovered keeps the version it was sent with.
        const attempt: Attempt = recovering ? base : { ...base, consentVersion: sessionBody.consent_version };
        writeAttempt(props.productId, { ...attempt, resolved: false });
        setPendingAttempt(true);
        const res = await fetchImpl('/api/reap-checkout', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ ...payload, idempotency_key: attempt.key, buyer_scope: attempt.scope, recover_only: existing?.resolved === false }),
        });
        const body = await res.json().catch(() => null);
        if (existing?.resolved === false && res.ok && body?.recovery_status === 'retired' && body?.attempt_outcome === 'not_created'
          && body?.checkout === null && typeof body?.reconciliation_id === 'string' && /^[a-f0-9]{32}$/.test(body.reconciliation_id)) {
          const current = readAttempt(props.productId);
          if (!current || current.key !== attempt.key || current.scope !== attempt.scope || current.fingerprint !== attempt.fingerprint
            || current.resolved !== false || readActiveCheckoutId(props.productId)) throw new Error('Checkout recovery changed in another tab. Check its status before starting again.');
          writeAttempt(props.productId, {...current,resolved:true,retirementReceipt:body.reconciliation_id});
          setPendingAttempt(false);
          setFallback({kind:'retired',key:current.key,scope:current.scope,fingerprint:current.fingerprint,receipt:body.reconciliation_id});
          return;
        }
        if (existing?.resolved !== false && ((res.ok && body?.attempt_outcome === 'not_created') || [400, 403, 413, 415, 429].includes(res.status))) {
          writeAttempt(props.productId, { ...attempt, resolved: true });
          setPendingAttempt(false);
        }
        if (existing?.resolved === false && (body?.blocked || body?.fallback)) {
          setFallback({ kind: 'error', message: 'This retry was refused, but the earlier checkout outcome is still unknown. Recover the same attempt or contact support before starting again.' });
        } else if (res.status === 400 && body?.field) {
          setFieldError({ field: String(body.field), message: String(body.message || 'Please check this field.') });
        } else if (!res.ok) {
          setFallback({
            kind: 'error',
            message:
              body?.message ||
              'We could not confirm the checkout attempt. Re-enter the same details to recover it; do not start another checkout.',
          });
        } else if ((body?.blocked || body?.fallback) && body.attempt_outcome !== 'not_created') {
          setFallback({ kind: 'error', message: 'We could not confirm whether this checkout was opened. Recover the same attempt with the same details before starting again.' });
        } else if (body?.checkout && !isCheckoutForItem(body.checkout as ReapCheckoutView, props.productId)) {
          // Opened, but not for THIS product: never payable, never remembered (it is never handed off, so the
          // backend sweeps it uncharged). The buyer gets the honest mismatch copy.
          setFallback({ kind: 'seller_mismatch', cause: 'seller_unconfirmed' });
        } else if (body?.checkout) {
          writeActiveCheckoutId(props.productId, (body.checkout as ReapCheckoutView).id);
          if (readActiveCheckoutId(props.productId) === body.checkout.id) {
            writeAttempt(props.productId, { ...attempt, resolved: true });
            setPendingAttempt(false);
          }
          if (readActiveCheckoutId(props.productId) !== body.checkout.id) throw new Error('Checkout recovery changed or could not be saved. Check status before continuing.');
          poll.reset(body.checkout as ReapCheckoutView);
        } else if ((body?.blocked || body?.fallback) === 'seller_mismatch') {
          setFallback({ kind: 'seller_mismatch', cause: body.cause === 'different_seller' ? 'different_seller' : 'seller_unconfirmed' });
        } else if ((body?.blocked || body?.fallback) === 'paused') {
          setFallback({ kind: 'paused' });
        } else if ((body?.blocked || body?.fallback) === 'not_available') {
          setFallback({ kind: 'not_available' });
        } else if ((body?.blocked || body?.fallback) === 'not_reap') {
          setFallback({
            kind: 'not_reap',
            offerCodeNotApplied: Boolean(body.offer_code_outcome && String(body.offer_code_outcome).startsWith('not_applied')),
            availableWithConsent: Boolean(body.available_with_consent),
          });
        } else {
          setFallback({ kind: 'error', message: 'Checkout returned an unreadable result. Recover the same attempt before starting again.' });
        }
      });
    } catch (error) {
      if (continuationDispatchedId) {
        // Exclude reads already in flight at the lost reply, including polls during resume.
        continuationReadFloor.current = latestCheckoutReadGeneration();
        try { persistCheckoutEvidence(props.productId, continuationDispatchedId, 'continuationPending'); }
        catch { seenRisk.current.add(continuationDispatchedId); }
        // A timeout is not itself immutable evidence of approval or provider dispatch.
        evidenceChanged((n) => n + 1);
        setHandoffProblem('We could not confirm continuation of this checkout. Check its status; do not start another purchase.');
      }
      setFallback({ kind: 'error', message: error instanceof Error ? error.message : 'We could not confirm the checkout attempt. Re-enter the same details to recover it; do not start another checkout.' });
    } finally {
      setSubmitting(false);
    }
  }

  const startAfterRetirement = () => {
    if (fallback?.kind !== 'retired') return;
    const closed = fallback;
    void withAttemptLock(async () => {
      const current = readAttempt(props.productId);
      if (!current || !current.resolved || current.key !== closed.key || current.scope !== closed.scope
        || current.fingerprint !== closed.fingerprint || current.retirementReceipt !== closed.receipt || readActiveCheckoutId(props.productId)) {
        throw new Error('Checkout recovery changed in another tab. Check its status before starting again.');
      }
      localStorage.removeItem(ATTEMPT_PREFIX + props.productId);
      if (localStorage.getItem(ATTEMPT_PREFIX + props.productId) !== null) throw new Error('Checkout recovery could not be saved.');
      setPendingAttempt(false);
      setFallback(null);
    }).catch((error) => setFallback({kind:'error',message:error instanceof Error ? error.message : 'Checkout recovery could not be saved.'}));
  };

  const restart = (withoutCode: boolean) => {
    void withAttemptLock(async () => {
      // Another tab may have restarted since the terminal view on this tab was rendered.
      // Never remove its newer attempt or id using this tab's stale terminal result.
      if (!poll.view?.terminal || poll.view.reviewRequired || poll.view.checkoutDispatchState !== 'not_dispatched' || mayHavePaid ||
          hasUnsettledEvidence(props.productId) || hasPaymentRisk(props.productId, poll.view.id) || readAttempt(props.productId)?.resolved === false || readActiveCheckoutId(props.productId) !== poll.view.id) {
        setResetProblem('Another checkout attempt is active. Confirm its final status before starting again.');
        setRestoreAttempt((n) => n + 1);
        return;
      }
      localStorage.removeItem(ATTEMPT_PREFIX + props.productId);
      setPendingAttempt(false);
      if (withoutCode) setForm((f) => ({ ...f, offer_code: '' }));
      writeActiveCheckoutId(props.productId, null);
      seenRisk.current.clear();
      setRestoredGone(false);
      poll.reset(null);
    }).catch(() => setResetProblem('Checkout recovery could not be cleared safely. Check status before trying again.'));
  };

  // "Start as a new buyer": the server clears the buyer cookie, the browser forgets its open checkouts,
  // and the form is emptied — for handing the laptop to the next partner.
  const newBuyer = async () => {
    if (pendingAttempt || submitting) return;
    setResetProblem(null);
    await withAttemptLock(async () => {
      if (hasUnsettledEvidence()) {
        setResetProblem('A checkout on this browser is unresolved. Confirm its final status before changing buyer or clearing recovery.');
        return;
      }
      for (const key of Object.keys(localStorage)) {
        const unresolvedAttempt = key.startsWith(ATTEMPT_PREFIX) && !readAttempt(key.slice(ATTEMPT_PREFIX.length))?.resolved;
        const unresolvedCheckout = key.startsWith(ACTIVE_KEY_PREFIX) && !isSettledCheckout(key.slice(ACTIVE_KEY_PREFIX.length), readActiveCheckoutId(key.slice(ACTIVE_KEY_PREFIX.length)) || '');
        if (unresolvedAttempt || unresolvedCheckout) {
          setResetProblem('A checkout on this browser is unresolved. Confirm its final status before changing buyer or clearing recovery.');
          return;
        }
      }
      const resetResult = await fetchImpl('/api/reap-checkout/reset', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: '{}',
      }).catch(() => null);
      if (!resetResult?.ok) { setResetProblem('Buyer reset could not be confirmed. Your checkout recovery was preserved.'); return; }
      clearAllActiveCheckouts();
      localStorage.removeItem(ATTEMPT_PREFIX + props.productId);
      setPendingAttempt(false);
      setForm(EMPTY_FORM);
      setFallback(null);
      setFieldError(null);
      seenRisk.current.clear();
      setRestoredGone(false);
      setRestoreFailed(false);
      poll.reset(null);
    }).catch(() => setResetProblem('Buyer reset could not be confirmed. Your checkout recovery was preserved.'));
  };

  // Persist unknown/positive evidence as a one-way latch, including across reloads.
  useEffect(() => {
    const view = poll.view;
    if (!view) return;
    try {
      if (view.checkoutDispatchState !== 'not_dispatched') persistCheckoutEvidence(props.productId, view.id, 'dispatchRisk');
      if (PAST_APPROVAL_PHASES.has(view.phase)) persistCheckoutEvidence(props.productId, view.id, 'approved');
      if (view.phase === 'completed') persistCheckoutEvidence(props.productId, view.id, 'completed');
      else if (view.terminal && !mayHavePaid && view.checkoutDispatchState === 'not_dispatched') persistCheckoutEvidence(props.productId, view.id, 'noDispatchTerminal');
    } catch { seenRisk.current.add(view.id); evidenceChanged((n) => n + 1); }
  }, [poll.view, props.productId, mayHavePaid]);

  // Mutable reentry needs an owner GET started after the lost reply. Immutable terminal
  // no-dispatch evidence may have arrived during the request, but must start after dispatch.
  // A pre-dispatch GET can never qualify merely because its response arrived later.
  useEffect(() => {
    const view = poll.view;
    const freshnessFloor = view?.terminal ? continuationDispatchFloor.current : continuationReadFloor.current;
    if (submitting || !view || poll.viewReadGeneration <= freshnessFloor ||
        !readActiveFlag(props.productId, 'continuationPending', view.id)) return;
    // A terminal no-dispatch response resolves only transient request uncertainty.
    // Approval/legacy/dispatch evidence remains untouched, and the terminal view stays terminal.
    if (view.checkoutDispatchState === 'not_dispatched' && (view.terminal || view.contactReentryRequired)) {
      try {
        resolveContinuationEvidence(props.productId, view.id);
        setHandoffProblem(null);
        setFallback(null);
        evidenceChanged((n) => n + 1);
      }
      catch { /* Keep status-only recovery if the pending marker cannot be cleared. */ }
    }
  }, [poll.view, poll.viewReadGeneration, props.productId, submitting]);

  // A 404 can mean cookie rotation, issuer/rail disabled, or seller scope changed. It does not
  // establish an unpaid purchase, so keep the recovery record and never offer a fresh attempt.

  const shownSeller =
    poll.view?.seller?.domain ?? (poll.view && lastSeller?.id === poll.view.id ? lastSeller.domain : null);
  useEffect(() => {
    if (poll.view?.seller?.domain) setLastSeller({ id: poll.view.id, domain: poll.view.seller.domain });
  }, [poll.view?.id, poll.view?.seller?.domain]);

  // A restored or polled checkout whose echoed item is not this product is never payable. Before a
  // hand-off it becomes the (honest) mismatch fallback and is forgotten; after one, we cannot say what
  // happened, so it stays and says so.
  const itemMismatch = Boolean(poll.view && !isCheckoutForItem(poll.view, props.productId));
  useEffect(() => {
    if (!itemMismatch || mayHavePaid) return;
    writeActiveCheckoutId(props.productId, null);
    poll.reset(null);
    setFallback({ kind: 'seller_mismatch', cause: 'seller_unconfirmed' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemMismatch, mayHavePaid, props.productId]);
  // A degraded read is never payable here either, whatever the server sent: no link reaches the hand-off.
  const statusView = poll.view && poll.view.viewUnavailable ? { ...poll.view, continueUrl: null } : poll.view;

  const uncertainNow = Boolean(
    (poll.notFound || restoredGone || (itemMismatch && mayHavePaid)) ||
      (poll.view && outcomeUncertain(poll.view, mayHavePaid)),
  );

  const errFor = (field: string) => (fieldError && fieldError.field.endsWith(field) ? fieldError.message : null);

  return (
    <div className="space-y-4 p-4" data-testid="reap-panel">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-wide text-muted-foreground">Checkout with our payment partner</p>
          <p className="text-sm font-semibold text-foreground">{(!itemMismatch && poll.view?.lineItems[0]?.title) || props.productTitle}</p>
          {!pendingAttempt && !poll.view && props.variantLabel ? (
            <p className="text-xs text-muted-foreground">Selected size: {props.variantLabel}</p>
          ) : null}
          {/* The open checkout's own quantity once there is one (a restored checkout may differ from the page). */}
          {/* Another product's checkout: none of ITS details (quantity, seller) are shown as this item's. */}
          {itemMismatch ? null : (
            <p className="text-xs text-muted-foreground" data-testid="reap-quantity">
              Quantity: {poll.view?.lineItems[0]?.quantity ?? quantity}
            </p>
          )}
          {shownSeller && !itemMismatch ? (
            // Published by the gateway and checked by the server — never from the page. Kept from the last
            // good answer when a later (degraded) read publishes none.
            <p className="text-xs text-muted-foreground" data-testid="reap-seller">
              Sold and shipped by {shownSeller}
            </p>
          ) : null}
        </div>
      </div>

      {handoffProblem ? <p role="alert" data-testid="reap-handoff-problem" className="text-sm text-amber-700">{handoffProblem}</p> : null}
      <p data-testid="reap-environment" className="text-xs text-amber-700">{poll.view?.environment === 'sandbox' ? 'Sandbox test • confirm simulation before assuming any payment or order' : poll.view?.environment === 'live' ? 'Live checkout • real payment when you approve' : 'Demo checkout • payment environment unconfirmed'}</p>
      {pendingAttempt && !poll.view ? <p data-testid="reap-attempt-pending" className="text-sm text-amber-700">An earlier attempt is unresolved. Re-enter the same buyer and shipping details to recover it. Do not start another purchase.</p> : null}
      {restoring ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading…
        </p>
      ) : restoreFailed && !poll.view ? (
        <div className="space-y-2" data-testid="reap-restore-failed">
          <p className="text-sm font-semibold">We couldn&apos;t load your open checkout just now.</p>
          <p className="text-sm text-muted-foreground" data-testid="reap-restore-failed-copy">
            {mayHavePaid
              ? 'Nothing has been lost. If you approved a payment on our payment partner’s page, check your email or card statement before trying again.'
              : 'Status is unavailable. Do not start another checkout until this attempt is confirmed.'}
          </p>
          <button
            type="button"
            onClick={() => setRestoreAttempt((n) => n + 1)}
            className="h-10 rounded-full bg-foreground px-4 text-sm font-semibold text-background"
          >
            Try again
          </button>
        </div>
      ) : poll.notFound || restoredGone || (itemMismatch && mayHavePaid) ? (
        // Gone (or no longer this product's) after the buyer was handed Reap's page: we cannot say what
        // happened. No retry, no pay link.
        <div className="space-y-3" data-testid="reap-gone-uncertain">
          <p className="text-base font-semibold">We couldn&apos;t confirm your order</p>
          <p className="text-sm text-muted-foreground">
            Check your email or card statement before trying again. If you were charged, the merchant&apos;s
            confirmation email may have the details. Contact support if this buyer session can no longer access the checkout.
          </p>
          <button type="button" onClick={() => setRestoreAttempt((n) => n + 1)} className="text-sm underline">Check status now</button>
        </div>
      ) : itemMismatch ? (
        // Never a StatusView (and so never a pay link) for another product's checkout, not even for the
        // render before the effect above swaps in the mismatch fallback.
        <p className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="reap-item-mismatch">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Checking…
        </p>
      ) : statusView && !continuingCheckout ? (
        <StatusView
          mayHavePaid={mayHavePaid}
          view={statusView}
          openWindow={handOff}
          now={now}
          onRestart={restart}
          storeLink={storeLink}
          paused={poll.paused}
          gaveUp={poll.gaveUp}
          consecutiveErrors={poll.consecutiveErrors}
          onRefresh={poll.view?.terminal ? () => setRestoreAttempt((n) => n + 1) : poll.refreshNow}
        />
      ) : fallback ? (
        <div className="space-y-3" data-testid="reap-fallback" data-kind={fallback.kind}>
          {fallback.kind === 'not_reap' ? (
            <>
              <p className="text-sm font-semibold">Checkout through our payment partner isn&apos;t available for this item right now.</p>
              {fallback.offerCodeNotApplied ? (
                <p className="text-sm text-amber-700" data-testid="reap-offer-code" data-outcome="not_applied_invalid">
                  Code not applied.
                </p>
              ) : null}
              <p className="text-sm text-muted-foreground">This checkout cannot continue. No other checkout route will be opened.</p>
            </>
          ) : fallback.kind === 'seller_mismatch' ? (
            <>
              <p className="text-sm font-semibold">
                This item isn&apos;t available here from {props.merchantDomain}.
              </p>
              <p className="text-sm text-muted-foreground">Nothing was charged.</p>
            </>
          ) : fallback.kind === 'paused' ? (
            <p className="text-sm font-semibold">Sandbox checkout is paused. This checkout was not created.</p>
          ) : fallback.kind === 'not_available' ? (
            <>
              <p className="text-sm font-semibold">Checkout through our payment partner isn&apos;t available for this item right now.</p>
              <p className="text-sm text-muted-foreground">This checkout cannot continue. No other checkout route will be opened.</p>
            </>
          ) : fallback.kind === 'retired' ? (
            <p className="text-sm font-semibold" data-testid="reap-attempt-retired">The earlier attempt was closed without creating a purchase. You can start a new checkout.</p>
          ) : fallback.kind === 'refused' ? (
            <p className="text-sm font-semibold">This checkout could not be opened. Nothing was charged.</p>
          ) : (
            <p className="text-sm font-semibold">{fallback.message}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={fallback.kind === 'retired' ? startAfterRetirement : () => setFallback(null)}
              className="h-10 rounded-full border border-border px-4 text-sm font-semibold"
            >
              {fallback.kind === 'retired' ? 'Start a new checkout' : pendingAttempt ? 'Recover same attempt' : 'Back'}
            </button>

          </div>
        </div>
      ) : (
        <form className="space-y-3" onSubmit={submit} noValidate data-testid="reap-form">
          {continuingCheckout ? <p data-testid="reap-contact-reentry" className="text-sm text-muted-foreground">Re-enter your original contact and delivery details to continue this checkout. Saving a card does not approve this order. We will show a separate step to approve your order total.</p> : null}
          <div className="grid grid-cols-2 gap-2">
            <Field label="First name" name="first_name" value={form.first_name} onChange={onChange} autoComplete="given-name" error={errFor('first_name')} />
            <Field label="Last name" name="last_name" value={form.last_name} onChange={onChange} autoComplete="family-name" error={errFor('last_name')} />
          </div>
          <Field label="Email" name="email" type="email" value={form.email} onChange={onChange} autoComplete="email" error={errFor('email')} />
          <Field label="Phone" name="phone" type="tel" value={form.phone} onChange={onChange} autoComplete="tel" error={errFor('phone')} />
          <Field label="Address" name="address_line1" value={form.address_line1} onChange={onChange} autoComplete="address-line1" error={errFor('address_line1')} />
          <Field label="Apt, suite" name="address_line2" value={form.address_line2} onChange={onChange} required={false} autoComplete="address-line2" />
          <div className="grid grid-cols-3 gap-2">
            <Field label="City" name="city" value={form.city} onChange={onChange} autoComplete="address-level2" error={errFor('city')} />
            <Field label="State" name="region" value={form.region} onChange={onChange} required={['US', 'CA', 'AU'].includes(props.market)} autoComplete="address-level1" error={errFor('region')} />
            <Field label="Postcode" name="postal_code" value={form.postal_code} onChange={onChange} autoComplete="postal-code" error={errFor('postal_code')} />
          </div>
          <p className="text-xs text-muted-foreground" data-testid="reap-market">
            Ships to: <span className="font-semibold text-foreground">{props.market}</span>
            {errFor('country') ? <span className="block text-red-700">{errFor('country')}</span> : null}
          </p>
          <Field
            label="Offer code"
            name="offer_code"
            value={form.offer_code}
            onChange={onChange}
            required={false}
            autoComplete="off"
            error={errFor('offer_code')}
          />
          <label className="flex gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              name="consent"
              checked={form.consent}
              onChange={(e) => setForm((f) => ({ ...f, consent: e.target.checked }))}
              className="mt-0.5"
            />
            <span data-testid="reap-consent-text">
              I agree to Pivota&apos;s{' '}
              <a
                href={props.terms?.url || 'https://pivota.cc/terms'}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
                data-testid="reap-terms-link"
              >
                terms
              </a>
              {' '}for purchases completed through our payment partner. Our payment partner handles payment on its
              own page; Pivota never sees my card.
              {errFor('consent') ? <span className="block text-red-700">{errFor('consent')}</span> : null}
            </span>
          </label>
          {fieldError && !['first_name', 'last_name', 'email', 'phone', 'address_line1', 'city', 'postal_code', 'region', 'country', 'offer_code', 'consent'].some((f) => fieldError.field.endsWith(f)) ? (
            <p className="text-sm text-red-700">{fieldError.message}</p>
          ) : null}
          <button
            type="submit"
            disabled={submitting}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-foreground text-sm font-semibold text-background disabled:opacity-60"
            data-testid="reap-submit"
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {continuingCheckout ? 'Continue this checkout' : 'Get my total'}
          </button>
          <p className="text-center text-xs text-muted-foreground">{continuingCheckout ? 'Continuing the same checkout. No new purchase is created.' : pendingAttempt ? 'Recovering the previous attempt; do not start another checkout.' : 'No card needed here. Nothing is charged yet.'}</p>
        </form>
      )}
      <div className="border-t border-border pt-3 text-center">
        {resetProblem ? <p role="alert" data-testid="reap-reset-problem" className="mb-2 text-xs text-amber-700">{resetProblem}</p> : null}
        {uncertainNow ? (
          // After an uncertain ending the reset is NOT a way to "try again": the statement check comes first.
          <p className="mb-1 text-xs text-muted-foreground" data-testid="reap-new-buyer-caution">
            Handing this device to someone else? Check the statement first — this does not retry the purchase.
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => void newBuyer()}
          className="text-xs text-muted-foreground underline underline-offset-2"
          disabled={pendingAttempt || submitting}
          data-testid="reap-new-buyer"
        >
          Not you? Start as a new buyer
        </button>
      </div>
    </div>
  );
}
