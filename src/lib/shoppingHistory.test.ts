import { afterEach, expect, it, vi } from 'vitest';
import { sendMessage } from './api';
import { migrateChatState } from '@/store/chatStore';

const token = 'v1.private.' + 'x'.repeat(43);
const signed = 'https://pay.pivota.cc/agenpas/p/pp_aaaaaaaaaaaaaaaaaaaaaaaa?preview=p2.public#t=' + token;
const key = 'pivota_recent_queries_v1:user:guest_test';

afterEach(() => {
  localStorage.removeItem(key);
  vi.restoreAllMocks();
});

it('redacts private buyer links from legacy history and the next gateway payload', async () => {
  localStorage.setItem(key, JSON.stringify(['Find sneakers', signed, token]));
  const restored = migrateChatState({
    currentConversationId: 'test',
    conversations: [{ id: 'test', title: signed, messages: [
      { id: '1', role: 'user', content: signed },
      { id: '2', role: 'assistant', content: 'No match for ' + signed },
      { id: '3', role: 'assistant', content: 'See https://store.example/info' },
    ] }],
  });
  expect(JSON.stringify(restored)).not.toMatch(/pp_aaaa|v1\.private/);
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
    JSON.stringify({ products: [], metadata: {} }), { headers: { 'Content-Type': 'application/json' } },
  ));
  await sendMessage('sunscreen', undefined, {
    userId: 'guest_test', conversationId: 'test',
    conversationMessages: [...restored.messages, { role: 'assistant', content: signed }],
  });
  const body = String(request.mock.calls[0][1]?.body);
  expect(body).not.toMatch(/pp_aaaa|v1\.private|pay\.pivota/);
  expect(body).toContain('Find sneakers');
  expect(body).toContain('https://store.example/info');
});
