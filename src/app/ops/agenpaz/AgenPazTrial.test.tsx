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

it.each(['success', 'hold'])('requires explicit selection, start and buyer approval for %s', async (scenario) => {
  const final = scenario === 'success' ? { state: 'completed', total_minor: 5149 } : { state: 'held' };
  reply({ state: 'idle' });
  reply({ state: 'prepared', ...item, scenario });
  reply({ state: 'awaiting_approval', ...item, scenario, ceiling_minor: 6348 });
  reply({ ...final, ...item, scenario, ceiling_minor: 6348 });
  reply({ ...final, ...item, scenario, ceiling_minor: 6348 });

  render(<StrictMode>{AgenPazTrialPage()}</StrictMode>);
  expect(await button('Preview item')).toBeDisabled();
  await click('Use sample link');
  if (scenario === 'hold') fireEvent.click(screen.getByLabelText('Payment without order'));
  expect(sent()).toEqual([{ op: 'status' }]);
  await click('Preview item');
  expect(await screen.findByText('$46.50')).toBeVisible();
  expect(screen.queryByText('$51.49')).toBeNull();
  expect(screen.queryByText('$63.48')).toBeNull();
  await click('Start checkout');
  expect(await screen.findByText('$63.48')).toBeVisible();
  expect(screen.queryByText('$51.49')).toBeNull();
  await click('Approve simulation');
  if (scenario === 'hold') {
    expect(await screen.findByRole('alert')).toHaveTextContent('Do not pay again');
    expect(screen.queryByText('$51.49')).toBeNull();
  } else {
    expect(await screen.findByText('$51.49')).toBeVisible();
    expect(screen.getByText('$4.99')).toBeVisible();
  }
  expect(screen.getAllByRole('button')).toHaveLength(1);
  await click('Refresh status');
  await waitFor(() => expect(screen.getByRole('button')).toBeEnabled());
  expect(sent()).toEqual([
    { op: 'status' }, { op: 'prepare', scenario, product_url: sampleLink },
    { op: 'start', intent }, { op: 'approve', intent }, { op: 'status' },
  ]);
  expect(document.body.innerHTML).not.toContain(intent);
});

it('remains read only after a lost approval, an old response or a different browser session', async () => {
  const waiting = { state: 'awaiting_approval', ...item, ceiling_minor: 6348 };
  reply(waiting);
  rpc.mockRejectedValueOnce(new Error('untrusted upstream detail'));
  reply(waiting);
  reply({ ...waiting, state: 'completed', total_minor: 5149, intent: 'b'.repeat(32) });
  reply({ ...waiting, state: 'completed', total_minor: 5149 });

  render(AgenPazTrialPage());
  const approve = await button('Approve simulation');
  fireEvent.click(approve);
  fireEvent.click(approve);
  expect(await screen.findByRole('alert')).toHaveTextContent('Refresh status');
  expect(document.body.textContent).not.toContain('untrusted upstream detail');
  for (let i = 0; i < 2; i++) {
    await click('Refresh status');
    expect(await screen.findByRole('alert')).toHaveTextContent('Refresh status');
    expect(await button('Approve simulation')).toBeDisabled();
  }
  await click('Refresh status');
  expect(await screen.findByText('$51.49')).toBeVisible();
  expect(sent().map(({ op }) => op)).toEqual(['status', 'approve', 'status', 'status', 'status']);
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
