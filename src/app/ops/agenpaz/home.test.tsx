import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import HomePage from '@/app/page';
import RootLayout from '@/app/layout';
import AgenPazTrialPage from './page';
import { useCartStore } from '@/store/cartStore';
import AuthInitGate from '@/components/auth/AuthInitGate';
import { sampleLink, trialPath } from '@/lib/agenpazTrial/display';
import { useChatStore } from '@/store/chatStore';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock('next/font/local', () => ({ default: () => ({ variable: 'test-font' }) }));
vi.mock('@/components/theme-provider', () => ({ ThemeProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/components/auth/AuthInit', () => ({ default: () => <div>Accounts mounted</div> }));

afterEach(() => {
  cleanup();
  window.history.replaceState({}, '', '/');
  useCartStore.getState().close();
  useCartStore.getState().clearCart();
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
  window.history.replaceState({}, '', trialPath);
  render(<AuthInitGate />);
  expect(screen.getByText('Accounts mounted')).toBeVisible();
});


it.each(['/ops/agenpaz?open=cart', '/?open=cart', '/?embed=1', '/ops/agenpaz?embed=1&open=cart'])(
  'blocks the existing bag, real checkout and embed entry on %s',
  async (url) => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('NEXT_PUBLIC_AGENPAZ_TRIAL', '1');
    HTMLElement.prototype.scrollIntoView = vi.fn();
    window.history.replaceState({}, '', url);
    const cart = useCartStore.getState();
    cart.addItem({ id: 'stored-cart', title: 'Legacy bag item', price: 1, quantity: 1, imageUrl: '/placeholder.svg', currency: 'USD' });
    cart.open();
    const fetchSpy = vi.fn(async () => Response.json({ state: 'idle' }));
    vi.stubGlobal('fetch', fetchSpy);
    const isTrialPage = url.startsWith(trialPath);
    const app = RootLayout({ children: isTrialPage ? <AgenPazTrialPage /> : <HomePage /> });
    // Mount the actual body tree, including its global providers, without a nested HTML document.
    render(app.props.children[1].props.children);
    if (isTrialPage) {
      expect(await screen.findByRole('button', { name: 'Preview item' })).toBeDisabled();
      expect(fetchSpy).toHaveBeenCalledExactlyOnceWith('/api/ops/agenpaz',
        expect.objectContaining({ body: JSON.stringify({ op: 'status' }) }));
    } else {
      expect(screen.getByRole('link', { name: 'Open AgenPaz trial' })).toHaveAttribute('href', trialPath);
      expect(fetchSpy).not.toHaveBeenCalled();
    }
    expect(screen.queryByText('Accounts mounted')).toBeNull();
    expect(screen.queryByRole('button', { name: /checkout|open bag|back to aurora/i })).toBeNull();
    expect(screen.queryByText('Legacy bag item')).toBeNull();
    expect(useCartStore.getState().items[0].id).toBe('stored-cart');
  },
);
