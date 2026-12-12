import 'server-only';

// Check actual bytes as well as the optional declared length. Bound the read
// even for a client that sends a partial body and leaves the connection open.
export async function readJson(message: Request | Response, max: number, signal: AbortSignal) {
  if (!message.body) return null;
  if (!/^application\/json(?:\s*;|$)/i.test(message.headers.get('content-type') || '')
      || Number(message.headers.get('content-length')) > max || signal.aborted) {
    void message.body.cancel().catch(() => {});
    return null;
  }
  const reader = message.body.getReader();
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    let bytes = 0;
    const parts: Uint8Array[] = [];
    for (;;) {
      const chunk = await reader.read();
      if (signal.aborted) return null;
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > max) {
        stop();
        return null;
      }
      parts.push(chunk.value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts))) as unknown;
  } catch {
    return null;
  } finally {
    signal.removeEventListener('abort', stop);
    reader.releaseLock();
  }
}
