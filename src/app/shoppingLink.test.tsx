import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import HomePage from './page';
import { getPdpV2, getShoppingDiscoveryFeed, sendMessage } from '@/lib/api';
import { useChatStore } from '@/store/chatStore';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock('@/lib/api', async (original) => ({
  ...await original<typeof import('@/lib/api')>(),
  sendMessage: vi.fn(), getPdpV2: vi.fn(), getShoppingDiscoveryFeed: vi.fn(),
}));

const variant = '12345678901234';
const product = 'https://store.example/products/daily-sunscreen-spf-50?variant=' + variant + '&utm_source=ignore';
const signed = 'https://pay.pivota.cc/agenpas/p/pp_aaaaaaaaaaaaaaaaaaaaaaaa#t=do-not-send';
const input = () => screen.getByRole('textbox', { name: 'Shopping request' });
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Send' }));
const enter = (value: string) => fireEvent.change(input(), { target: { value } });
const paste = (text: string) => {
  // jsdom dispatches paste events without applying their default input edit.
  if (fireEvent.paste(input(), { clipboardData: { getData: () => text } })) enter(text);
};

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  useChatStore.getState().resetForGuest();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected outbound request')));
  const empty = { products: [], metadata: {}, page_info: { page: 1, page_size: 10, has_more: false } };
  vi.mocked(getShoppingDiscoveryFeed).mockResolvedValue(empty);
  vi.mocked(sendMessage).mockResolvedValue({ ...empty, reply: 'Ordinary search result', strict_empty: false });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

// Check intermediate persistence writes as well as the final state. Removing a URL
// after saving the draft would still expose it to history and other browser tabs.
async function openHome() {
  const writes = vi.spyOn(Storage.prototype, 'setItem');
  render(<HomePage />);
  await waitFor(() => expect(getShoppingDiscoveryFeed).toHaveBeenCalled());
  vi.mocked(getShoppingDiscoveryFeed).mockClear();
  return (editing?: string) => {
    const current = useChatStore.getState();
    const id = current.currentConversationId;
    const active = id ? current.tasks[id] : current.draftTask;
    // Only the currently edited input may contain its original text.
    const snapshot = JSON.stringify(current, function (key, value) {
      return editing && this === active && key === 'draft' && value === editing ? '' : value;
    });
    for (const text of [snapshot, JSON.stringify(localStorage), JSON.stringify(sessionStorage), JSON.stringify(writes.mock.calls)]) {
      expect(text).not.toMatch(/https?:\/\/(?:store\.example|pay\.pivota\.cc)|utm_source|do-not-send|v1\.private|pp_aaaaaaaaaaaaaaaaaaaaaaaa/i);
    }
    expect(sendMessage).not.toHaveBeenCalled();
    expect(getShoppingDiscoveryFeed).not.toHaveBeenCalled();
    expect(getPdpV2).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  };
}

it('keeps a pasted product link ephemeral and answers for the selected variant without alternatives', async () => {
  const isolated = await openHome();
  paste(product);
  isolated(product);
  send();
  await waitFor(() => expect(screen.getByRole('main')).toHaveTextContent(variant));
  expect(input()).toHaveValue('');
  const answer = useChatStore.getState().messages.at(-1);
  expect(answer?.role).toBe('assistant');
  expect(answer?.content).toContain(variant);
  expect(answer?.content).toMatch(/no order was started/i);
  expect(answer?.products ?? []).toEqual([]);
  expect(answer?.decision).toBeUndefined();
  expect(answer?.recommendation_paging).toBeUndefined();
  isolated();
});

it.each([
  signed, new URL(signed).hash, signed.slice(signed.indexOf('/agenpas/')),
  signed.replace('https://pay.pivota.cc', 'pay.pivota.cc:443'), '%23t%3Ddo-not-send',
  'v1.private.' + 'x'.repeat(43), 't=v1.private.' + 'x'.repeat(43),
])('keeps buyer links and fragments out of history, navigation and discovery (%#)', async link => {
  const isolated = await openHome();
  paste(link);
  isolated(link);
  fireEvent.keyDown(input(), { key: 'Enter' });
  await waitFor(() => expect(screen.getByRole('main')).toHaveTextContent(/private checkout link/i));
  expect(input()).toHaveValue('');
  expect(document.body.textContent).not.toContain('do-not-send');
  isolated();
  enter('Find a carry-on bag');
  send();
  await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
  expect(JSON.stringify(vi.mocked(sendMessage).mock.calls)).not.toMatch(/do-not-send|pay\.pivota\.cc|v1\.private|pp_aaaaaaaaaaaaaaaaaaaaaaaa/);
});

it('clears the old catalog selection and permits a fresh ordinary query after a direct link', async () => {
  const store = useChatStore.getState();
  store.addMessage({ id: 'search', role: 'user', content: 'Find an inexpensive moisturizer' });
  store.addMessage({ id: 'answer', role: 'assistant', content: 'Previous result', products: [{
    merchant_id: 'prior', product_id: 'prior', title: 'Prior moisturizer', description: '',
    price: 11, currency: 'USD', in_stock: true,
  }] });
  const currentTask = () => {
    const state = useChatStore.getState();
    return state.tasks[state.currentConversationId!];
  };
  expect(currentTask().displayedProducts).toHaveLength(1);
  const isolated = await openHome();
  paste(product);
  isolated(product);
  send();
  await waitFor(() => expect(currentTask().displayedProducts).toEqual([]));
  isolated();
  enter('Find headphones');
  send();
  await waitFor(() => expect(useChatStore.getState().messages.at(-1)?.content).toBe('Ordinary search result'));
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(vi.mocked(sendMessage).mock.calls[0][0]).toMatch(/headphones/i);
  expect(JSON.stringify(vi.mocked(sendMessage).mock.calls)).not.toMatch(/utm_source|https:\/\/store\.example/);
});

it('never carries the previous conversation’s private link into another shopping request', async () => {
  const store = useChatStore.getState();
  store.createConversation('First task');
  const first = useChatStore.getState().currentConversationId!;
  store.updateTask({ draft: 'Find a carry-on bag' });
  store.createConversation('Second task');
  const isolated = await openHome();
  paste(signed);
  isolated(signed);
  act(() => store.switchConversation(first));
  expect(input()).toHaveValue('Find a carry-on bag');
  isolated();
  send();
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(JSON.stringify(vi.mocked(sendMessage).mock.calls)).not.toMatch(/do-not-send|pay\.pivota\.cc|#t=/);
});

it('drops an unsent private link on guest reset, including existing conversations', async () => {
  const store = useChatStore.getState();
  store.createConversation('Original task');
  const isolated = await openHome();
  paste(signed);
  isolated(signed);
  act(() => store.resetForGuest());
  expect(input()).toHaveValue('');
  expect(useChatStore.getState().conversations).toEqual([]);
  isolated();
});

it('keeps ordinary drafts persistent before and after a conversation starts', async () => {
  const isolated = await openHome();
  const persisted = () => JSON.parse(localStorage.getItem('pivota-chat-storage')!).state;
  enter('Find sunglasses');
  expect(persisted().draftTask.draft).toBe('Find sunglasses');
  act(() => useChatStore.getState().createConversation('Sunglasses'));
  const id = useChatStore.getState().currentConversationId!;
  enter('Find blue sunglasses');
  expect(persisted().tasks[id].draft).toBe('Find blue sunglasses');
  isolated();
});

it.each([
  ['error', product, /can’t verify this exact item/i],
  ['interrupted', product, /can’t verify this exact item/i],
  ['error', signed, /private checkout link/i],
])('retries a saved %s link request with the link reply, never a search for its placeholder', async (status, link, reply) => {
  // Older saved state kept the raw link as the request query. On reload it is
  // cleaned to a placeholder, which must not become a product search on retry.
  window.localStorage.setItem('pivota-chat-storage', JSON.stringify({ version: 2, state: {
    currentConversationId: 'legacy', conversations: [{ id: 'legacy', title: link, messages: [
      { id: 'u', role: 'user', content: link },
    ] }],
    tasks: { legacy: { brief: { intent: link }, draft: '', request: { id: 'r', status, query: link } } },
  } }));
  await act(async () => useChatStore.persist.rehydrate());
  const isolated = await openHome();
  isolated();
  fireEvent.click(screen.getByRole('button', { name: 'Retry last request' }));
  await waitFor(() => expect(useChatStore.getState().messages.at(-1)?.content).toMatch(reply));
  expect(useChatStore.getState().messages.at(-1)?.products ?? []).toEqual([]);
  isolated();
});

it('US tester sends a count for a public product link, then distinct delivery and render events for a recommended offer', async () => {
  vi.stubEnv('NEXT_PUBLIC_SHOPPING_AGENT_OFFER_TRACE_ENABLED', '1');
  const batches: Array<{request_id: string; event:string; entry_mode:string}> = [];
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (url !== '/api/shopping/offer-trace') return new Response(null, {status:404});
    batches.push(...JSON.parse(String(init?.body)));
    return new Response(null,{status:202});
  });
  await openHome();
  paste(product);
  send();
  await waitFor(() => expect(batches).toHaveLength(1));
  expect(batches[0]).toMatchObject({event:'requested',entry_mode:'external_link'});
  expect(sendMessage).not.toHaveBeenCalled();
  vi.mocked(sendMessage).mockResolvedValueOnce({
    products:[{product_id:'item_private',merchant_id:'store_private',title:'Sunscreen',
      description:'',price:22,currency:'USD',in_stock:true}],
    reply:'Result',strict_empty:false,metadata:{},page_info:{page:1,page_size:12,has_more:false},
  });
  enter('Find sunscreen');
  send();
  await waitFor(() => expect(batches).toHaveLength(4));
  const results = batches.slice(1);
  expect(results.map(row => row.event).sort()).toEqual(['delivered','rendered','requested']);
  expect(results.every(row => row.entry_mode === 'recommendation' && row.request_id === results[0].request_id)).toBe(true);
  expect(results[0].request_id).not.toBe(batches[0].request_id);
  expect(JSON.stringify(batches)).not.toMatch(/store\.example|item_private|store_private|sunscreen|utm_source|variant=|https?:/i);
  expect(JSON.stringify(localStorage)).not.toContain(results[0].request_id);
});
