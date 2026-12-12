import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import HomePage from '@/app/page';
import AuthInitGate from '@/components/auth/AuthInitGate';
import { sampleLink, trialPath } from '@/lib/agenpazTrial/display';
import { useChatStore } from '@/store/chatStore';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  usePathname: () => trialPath,
}));
vi.mock('@/components/auth/AuthInit', () => ({ default: () => <div>Accounts mounted</div> }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it('keeps the sample and untrusted text out of discovery, chat, buyer accounts and saved drafts', () => {
  const fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('NEXT_PUBLIC_AGENPAZ_TRIAL', '1');
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const initial = useChatStore.getState();
  render(<><AuthInitGate /><HomePage /></>);
  expect(screen.queryByText('Accounts mounted')).toBeNull();
  expect(screen.getByRole('link', { name: 'Open AgenPaz trial' })).toHaveAttribute('href', trialPath);
  const input = screen.getByRole('textbox', { name: 'Shopping request' });
  fireEvent.change(input, { target: { value: 'https://untrusted.example/' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Use sample link' }));
  expect(input).toHaveValue(sampleLink);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(push).toHaveBeenCalledExactlyOnceWith(trialPath + '#sample');
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(useChatStore.getState()).toBe(initial);
});

it('does not suppress normal account initialization in a production image', () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_AGENPAZ_TRIAL', '1');
  render(<AuthInitGate />);
  expect(screen.getByText('Accounts mounted')).toBeVisible();
});
