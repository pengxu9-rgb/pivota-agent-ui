// Deliberately narrow public projection for the local, synthetic US exercise.
// No dynamic payment methods, real addresses, markup or provider URLs.
export const scenarios = ['success', 'challenge', 'hold', 'changed', 'declined'] as const;
export type Scenario = typeof scenarios[number];
export type Entry = 'link' | 'catalog';
const quote = {
  merchant: 'store.example', product_name: 'New Shade', variant_title: 'Blue', quantity: 2, unit_minor: 2325,
  shipping_minor: 100, tax_minor: 399, total_minor: 5149, currency: 'USD',
  network: 'Visa', last4: '4242', ship_to: '77 Needle Lane, Needleton, TX 78799',
} as const;
type ReviewState = 'review' | 'challenge' | 'completed' | 'held' | 'changed' | 'declined' | 'cancelled' | 'expired';
export type SavedCardView = { state: 'idle' } | typeof quote & {
  state: ReviewState; review_id: string; scenario: Scenario; entry: Entry; expires_at: number;
};

export function isScenario(value: unknown): value is Scenario {
  return scenarios.some(choice => value === choice);
}

function validState(state: unknown, scenario: Scenario): state is ReviewState {
  switch (state) {
    case 'review': case 'cancelled': case 'expired': return true;
    case 'challenge': return scenario === 'challenge';
    case 'completed': return scenario === 'success' || scenario === 'challenge';
    case 'held': return scenario === 'hold';
    case 'changed': return scenario === 'changed';
    case 'declined': return scenario === 'declined';
    default: return false;
  }
}

export function parseSavedCardView(value: unknown): SavedCardView | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  const { state, review_id, expires_at, scenario, entry } = data;
  if (state === 'idle') return Object.keys(data).length === 1 ? { state } : null;
  if (!isScenario(scenario) || !validState(state, scenario) || (entry !== 'link' && entry !== 'catalog')
      || typeof review_id !== 'string' || !/^[0-9a-f]{32}$/.test(review_id)
      || typeof expires_at !== 'number' || !Number.isSafeInteger(expires_at) || expires_at <= 0
      || Object.keys(data).length !== Object.keys(quote).length + 5
      || Object.entries(quote).some(([key, expected]) => data[key] !== expected)) return null;
  return { state, review_id, expires_at, scenario, entry, ...quote };
}
