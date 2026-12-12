import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sampleLink } from '@/lib/agenpazTrial/display';
import SavedCardTrial from './SavedCardTrial';

const review = {
  state: 'review', entry: 'link', scenario: 'success', review_id: 'a'.repeat(32),
  expires_at: Math.floor(Date.now() / 1000) + 600, merchant: 'store.example',
  product_name: 'New Shade', variant_title: 'Blue', quantity: 2, unit_minor: 2325,
  shipping_minor: 100, tax_minor: 399, total_minor: 5149, currency: 'USD',
  network: 'Visa', last4: '4242', ship_to: '77 Needle Lane, Needleton, TX 78799',
};
const rpc = vi.fn();
const reply = (data: unknown) => rpc.mockResolvedValueOnce({ ok: true, json: async () => data });
const sent = () => rpc.mock.calls.map(([url, options]) => {
  expect(url).toBe('/api/ops/agenpaz/saved-card');
  expect(options).toMatchObject({ method: 'POST', cache: 'no-store', credentials: 'same-origin', redirect: 'error' });
  return JSON.parse(options.body);
});
const button = (name: string) => screen.findByRole('button', { name });
const click = async (name: string) => {
  const element = await button(name);
  await waitFor(() => expect(element).toBeEnabled());
  fireEvent.click(element);
};
const noWrites = () => expect(screen.getAllByRole('button').map(b => b.textContent?.trim())).toEqual(['Refresh status']);
const confirm = 'Confirm $51.49';
const verify = 'Complete test verification';
const id = review.review_id;
beforeEach(() => { vi.stubGlobal('fetch', rpc); });
afterEach(() => {
  cleanup();
  history.replaceState({}, '', '/');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  rpc.mockReset();
});

it('sends only the sample link, shows the full quote and requires a single deliberate click', async () => {
  reply({ state: 'idle' });
  reply(review);
  reply({ ...review, state: 'completed' });
  render(<StrictMode><SavedCardTrial /></StrictMode>);
  expect(await button('Review purchase')).toBeDisabled();
  expect(screen.getByText(/No real orders or charges/)).toBeVisible();
  expect(screen.getByAltText('AgenPaz')).toHaveAttribute('src', '/agenpaz/agenpaz-lockup-light.svg');
  fireEvent.change(screen.getByLabelText('Sample product URL'), { target: { value: sampleLink + '&other=1' } });
  expect(await button('Review purchase')).toBeDisabled();
  await click('Use sample link');
  await click('Review purchase');
  const approve = await button(confirm);
  for (const label of [review.merchant, review.product_name, 'Blue · 2 × $23.25', '$46.50', '$1.00', '$3.99',
    'Total · USD', '$51.49', 'Visa •••• 4242', review.ship_to]) {
    expect(screen.getByText(label)).toBeVisible();
  }
  expect(document.body.innerHTML).not.toContain(id);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(sent()).toEqual([{ op: 'status' }, { op: 'prepare', entry: 'link', scenario: 'success', product_url: sampleLink }]);
  fireEvent.click(approve);
  fireEvent.click(approve);
  expect(await screen.findByText('Test order confirmed')).toBeVisible();
  expect(sent().slice(2)).toEqual([{ op: 'confirm', review_id: id }]);
  noWrites();
});

it('prefills only the sample shortcut, supports catalog and requires a separate test verification', async () => {
  history.replaceState({}, '', '/ops/agenpaz#sample');
  const item = { ...review, entry: 'catalog', scenario: 'challenge' };
  reply({ state: 'idle' });
  reply(item);
  reply({ ...item, state: 'challenge' });
  reply({ ...item, state: 'completed' });
  render(<SavedCardTrial />);
  expect(await screen.findByLabelText('Sample product URL')).toHaveValue(sampleLink);
  await click('Pivota catalog');
  expect(screen.getByText('New Shade · Blue')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Test scenario'), { target: { value: 'challenge' } });
  await click('Review purchase');
  await click(confirm);
  expect(await button(verify)).toBeEnabled();
  expect(screen.queryByRole('button', { name: confirm })).toBeNull();
  expect(sent()).toEqual([
    { op: 'status' }, { op: 'prepare', entry: 'catalog', scenario: 'challenge', product_url: sampleLink },
    { op: 'confirm', review_id: id },
  ]);
  await click(verify);
  expect(await screen.findByText('Test order confirmed')).toBeVisible();
  expect(sent().slice(3)).toEqual([{ op: 'verify', review_id: id }]);
  noWrites();
});

it.each(['review', 'challenge'])('cancels from %s with no further action', async state => {
  const item = { ...review, state, scenario: 'challenge' };
  reply(item);
  reply({ ...item, state: 'cancelled' });
  render(<SavedCardTrial />);
  await click('Cancel');
  expect(await screen.findByText('Checkout cancelled')).toBeVisible();
  expect(sent()).toEqual([{op: 'status'}, {op: 'cancel', review_id: id}]);
  noWrites();
});

it.each([
  ['hold', 'held', 'Order under review'],
  ['changed', 'changed', 'The price changed'],
  ['declined', 'declined', 'Test payment declined'],
])('keeps %s closed after refresh and reload', async (scenario, state, title) => {
  const item = { ...review, scenario };
  reply(item);
  reply({ ...item, state });
  reply(item); // A stale read cannot reopen a terminal attempt.
  reply({ ...item, state });
  const first = render(<SavedCardTrial />);
  await click(confirm);
  expect(await screen.findByText(title)).toBeVisible();
  if (state === 'held') expect(screen.getByRole('alert')).toHaveTextContent('Do not pay again');
  noWrites();
  await click('Refresh status');
  expect(await screen.findByText(/couldn’t verify/)).toBeVisible();
  expect(screen.getByText(title)).toBeVisible();
  noWrites();
  first.unmount();
  render(<SavedCardTrial />);
  expect(await screen.findByText(title)).toBeVisible();
  noWrites();
  expect(sent().map(c => c.op)).toEqual(['status', 'confirm', 'status', 'status']);
});

it('keeps uncertain confirmation locked until a matching status advances, then never repeats verification', async () => {
  const item = { ...review, scenario: 'challenge' };
  const next = { ...item, state: 'challenge' };
  const stale = [item, { state: 'idle' }, { ...next, entry: 'catalog' }, { ...next, total_minor: 5000 },
    { ...next, expires_at: item.expires_at + 1 }, { ...next, review_id: 'b'.repeat(32) }];
  reply(item);
  rpc.mockRejectedValueOnce(new Error('private detail'));
  stale.forEach(reply);
  reply(next);
  rpc.mockRejectedValueOnce(new Error('lost verification'));
  reply(next);
  reply({ ...item, state: 'completed' });
  render(<SavedCardTrial />);
  await click(confirm);
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(document.body.textContent).not.toContain('private detail');
  for (const _ of stale) {
    await click('Refresh status');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh status' })).toBeEnabled());
    noWrites();
  }
  await click('Refresh status');
  await click(verify);
  expect(await screen.findByRole('alert')).toBeVisible();
  await click('Refresh status');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh status' })).toBeEnabled());
  noWrites();
  await click('Refresh status');
  expect(await screen.findByText('Test order confirmed')).toBeVisible();
  expect(sent().filter(c => c.op !== 'status')).toEqual([{ op: 'confirm', review_id: id }, { op: 'verify', review_id: id }]);
});

it('will not approve after the quote deadline, even if the timer has not fired', async () => {
  reply(review);
  render(<SavedCardTrial />);
  const approve = await button(confirm);
  vi.spyOn(Date, 'now').mockReturnValue(review.expires_at * 1000);
  fireEvent.click(approve);
  expect(screen.getByText('Review expired')).toBeVisible();
  noWrites();
  expect(sent()).toEqual([{ op: 'status' }]);
});

it('recovers the actual terminal outcome if another tab won a cancellation race', async () => {
  reply(review);
  rpc.mockResolvedValueOnce({ ok: false, status: 409 });
  reply({ ...review, state: 'completed' });
  render(<SavedCardTrial />);
  await click('Cancel');
  expect(await screen.findByRole('alert')).toBeVisible();
  noWrites();
  await click('Refresh status');
  expect(await screen.findByText('Test order confirmed')).toBeVisible();
  noWrites();
  expect(sent().map(c => c.op)).toEqual(['status', 'cancel', 'status']);
});
