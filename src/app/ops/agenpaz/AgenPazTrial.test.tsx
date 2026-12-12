import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sampleLink } from '@/lib/agenpazTrial/display';
import AgenPazTrialPage from './page';

vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('404'); } }));

const intent = 'a'.repeat(32);
const item = { product_name: 'New Shade', variant_title: 'Blue', scenario: 'success', unit_minor: 2325, quantity: 2, intent };
const rpc = vi.fn();
const reply = (data: Record<string, unknown>) => rpc.mockResolvedValueOnce({ ok: true, json: async () => data });
const button = (name: string) => screen.findByRole('button', { name });
const click = async (name: string) => {
  const control = await button(name);
  await waitFor(() => expect(control).toBeEnabled());
  fireEvent.click(control);
};
const sent = () => rpc.mock.calls.map(([url, options]) => {
  expect(url).toBe('/api/ops/agenpaz');
  expect(options).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
  return JSON.parse(options.body);
});

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('NEXT_PUBLIC_AGENPAZ_TRIAL', '1');
  vi.stubGlobal('fetch', rpc);
});
afterEach(() => {
  cleanup();
  rpc.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('is missing unless development and the public trial switch are both set', () => {
  vi.stubEnv('NEXT_PUBLIC_AGENPAZ_TRIAL', '0');
  expect(AgenPazTrialPage).toThrow('404');
  vi.stubEnv('NEXT_PUBLIC_AGENPAZ_TRIAL', '1');
  vi.stubEnv('NODE_ENV', 'production');
  expect(AgenPazTrialPage).toThrow('404');
  expect(rpc).not.toHaveBeenCalled();
});

const card = {
  title: 'Review your purchase on AgenPaz',
  description: 'store.example · 2 items',
  image: 'http://127.0.0.1:4781/agenpas/assets/agenpaz-link-preview-1200x630-white.png',
};
const catalogHit = { state: 'catalog', product_url: sampleLink, product_name: 'New Shade', variant_title: 'Blue' };

it.each([
  ['direct', 'success'], ['direct', 'hold'], ['catalog', 'success'], ['catalog', 'hold'],
])('uses the hosted buyer card after %s selection for %s', async (source, scenario) => {
  const final = scenario === 'success' ? { state: 'completed', total_minor: 5149 } : { state: 'held' };
  reply({ state: 'idle' });
  if (source === 'catalog') reply(catalogHit);
  reply({ state: 'prepared', ...item, scenario });
  reply({ state: 'buyer_page', ...item, scenario, card });
  reply({ ...final, ...item, scenario, ceiling_minor: 6348 });
  reply({ ...final, ...item, scenario, ceiling_minor: 6348 });

  render(<StrictMode>{AgenPazTrialPage()}</StrictMode>);
  expect(await button('Preview item')).toBeDisabled();
  expect(sent()).toEqual([{ op: 'status' }]);
  if (source === 'catalog') {
    await click('Pivota catalog');
    expect(await screen.findByText('New Shade · Blue')).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(sent()).toEqual([{ op: 'status' }, { op: 'catalog' }]);
  } else {
    await click('Use sample link');
    expect(screen.getByRole('textbox')).toHaveValue(sampleLink);
  }
  if (scenario === 'hold') fireEvent.click(screen.getByLabelText('Payment without order'));
  await click('Preview item');
  expect(await screen.findByText('$46.50')).toBeVisible();
  expect(screen.queryByText('$51.49')).toBeNull();
  expect(screen.queryByText('$63.48')).toBeNull();
  expect(screen.queryByText(card.title)).toBeNull();
  await click('Start checkout');

  const title = await screen.findByText(card.title);
  expect(screen.getByText(card.description)).toBeVisible();
  const link = title.closest('button')!;
  expect(link).toHaveAttribute('type', 'submit');
  const image = link.querySelector('img')!;
  expect(image).toHaveAttribute('src', card.image);
  expect(image).toHaveAttribute('referrerpolicy', 'no-referrer');
  const form = link.closest('form')!;
  expect(form).toHaveAttribute('action', '/api/ops/agenpaz');
  expect(form).toHaveAttribute('method', 'post');
  expect(form).toHaveAttribute('target', '_blank');
  expect(form.getAttribute('rel')?.split(' ')).toContain('noopener');
  expect(Array.from(new FormData(form).entries())).toEqual([['intent', intent]]);
  expect(screen.queryByRole('button', { name: /approve|pay now|start checkout/i })).toBeNull();
  expect(screen.queryByText('$51.49')).toBeNull();
  expect(screen.queryByText('$63.48')).toBeNull();
  expect(document.body.textContent).not.toContain(intent);
  expect(window.location.href).not.toContain(intent);
  // Intercept the browser submit locally. A card click hands off the existing
  // intent, and never issues another fetch, approval command or checkout.
  const submit = vi.fn((event: Event) => event.preventDefault());
  form.addEventListener('submit', submit);
  fireEvent.click(link);
  expect(submit).toHaveBeenCalledTimes(1);
  const sequence = [
    { op: 'status' }, ...(source === 'catalog' ? [{ op: 'catalog' }] : []),
    { op: 'prepare', scenario, product_url: sampleLink }, { op: 'start', intent },
  ];
  expect(sent()).toEqual(sequence);
  await click('Refresh status');
  if (scenario === 'hold') {
    expect(await screen.findByRole('alert')).toHaveTextContent('Do not pay again');
    expect(screen.queryByText('$51.49')).toBeNull();
  } else {
    expect(await screen.findByText('$51.49')).toBeVisible();
    expect(screen.getByText('$4.99')).toBeVisible();
  }
  expect(screen.getByText('$63.48')).toBeVisible();
  expect(screen.getAllByRole('button')).toHaveLength(1);
  expect(document.querySelector('form')).toBeNull();
  await click('Refresh status');
  await waitFor(() => expect(screen.getByRole('button')).toBeEnabled());
  expect(sent()).toEqual([...sequence, { op: 'status' }, { op: 'status' }]);
  expect(document.body.innerHTML).not.toContain(intent);
});

it('cannot prepare an unexpected catalog hit, or silently start after switching sources', async () => {
  reply({ state: 'idle' });
  reply({ ...catalogHit, product_url: 'https://untrusted.example/products/other' });
  reply({ state: 'idle' });
  reply(catalogHit);
  render(AgenPazTrialPage());
  await click('Pivota catalog');
  expect(await screen.findByRole('alert')).toHaveTextContent('Refresh status');
  expect(await button('Preview item')).toBeDisabled();
  expect(document.body.innerHTML).not.toContain('untrusted.example');
  await click('Refresh status');
  await click('Pivota catalog');
  expect(await screen.findByText('New Shade · Blue')).toBeVisible();
  await click('Paste link');
  expect(screen.getByRole('textbox')).toHaveValue('');
  expect(await button('Preview item')).toBeDisabled();
  expect(sent().map(({ op }) => op)).toEqual(['status', 'catalog', 'status', 'catalog']);
});

it('blocks repeat sends after a lost start, stale reads, missing card and changed owner or scenario', async () => {
  const prepared = { ...item, state: 'prepared' };
  const waiting = { ...item, state: 'buyer_page', card };
  const stale = [prepared, { state: 'idle' }, { ...waiting, card: undefined },
    { ...waiting, intent: 'b'.repeat(32) }, { ...waiting, scenario: 'hold' }];
  reply(prepared);
  rpc.mockRejectedValueOnce(new Error('untrusted upstream detail'));
  stale.forEach(reply);
  reply(waiting);
  reply({ state: 'held', ...item, ceiling_minor: 6348 });
  reply(waiting);

  render(AgenPazTrialPage());
  const start = await button('Start checkout');
  fireEvent.click(start);
  fireEvent.click(start);
  expect(await screen.findByRole('alert')).toHaveTextContent('Refresh status');
  expect(document.body.textContent).not.toContain('untrusted upstream detail');
  for (let i = 0; i < stale.length; i++) {
    await click('Refresh status');
    expect(await screen.findByRole('alert')).toHaveTextContent('Refresh status');
    expect(await button('Start checkout')).toBeDisabled();
    expect(await button('Edit selection')).toBeDisabled();
    expect(screen.queryByText(card.title)).toBeNull();
  }
  await click('Refresh status');
  expect(await screen.findByText(card.title)).toBeVisible();
  await click('Refresh status');
  expect(await screen.findByText('Order confirmation missing')).toBeVisible();
  await click('Refresh status');
  expect(await screen.findByText(/couldn’t verify/)).toBeVisible();
  expect(screen.queryByText(card.title)).toBeNull();
  expect(screen.getAllByRole('button')).toHaveLength(1);
  expect(sent().map(({ op }) => op)).toEqual(['status', 'start', ...Array(stale.length + 3).fill('status')]);
});

it('refuses to open a form before the initial session is established and explains unsupported items', async () => {
  reply({ state: 'unavailable' });
  reply({ state: 'idle' });
  reply({ state: 'unsupported' });
  reply({ state: 'choose_variant' });
  render(AgenPazTrialPage());
  expect(await screen.findByRole('alert')).toHaveTextContent('Refresh status');
  expect(screen.queryByRole('textbox')).toBeNull();
  await click('Refresh status');
  const input = await screen.findByLabelText('Product link');
  fireEvent.change(input, { target: { value: 'https://store.example/products/unknown' } });
  await click('Preview item');
  expect(await screen.findByRole('alert')).toHaveTextContent('unavailable');
  fireEvent.change(input, { target: { value: sampleLink.split('?')[0] } });
  await click('Preview item');
  expect(await screen.findByRole('alert')).toHaveTextContent('Blue variant');
  expect(screen.queryByText('Start checkout')).toBeNull();
});

it('reads status on returning from the hosted buyer page without sending another checkout', async () => {
  reply({ state:'buyer_page', ...item, card });
  reply({ state:'completed', ...item, ceiling_minor:6348, total_minor:5149 });
  render(AgenPazTrialPage());
  expect(await screen.findByText(card.title)).toBeVisible();
  fireEvent(document, new Event('visibilitychange'));
  expect(await screen.findByText('$51.49')).toBeVisible();
  expect(screen.queryByText(card.title)).toBeNull();
  expect(sent()).toEqual([{op:'status'}, {op:'status'}]);
});
