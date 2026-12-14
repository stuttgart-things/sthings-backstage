/**
 * Server-sent events of the order service's watch
 * (`GET /api/v1/orders/watch`), filtered down to one order.
 *
 * The service streams `event: order` with `data: {"type": ..., "order":
 * {...}}` for every order the caller may see, plus comments (`: watching
 * orders`, `: keepalive`). Its REST watch has no order filter (only the gRPC
 * WatchOrders has `order_id`), so the backend drops the other orders' events
 * before they reach the browser.
 */

/** Splits a growing SSE text into complete blocks and the unfinished rest. */
export function splitBlocks(buffer: string): {
  blocks: string[];
  rest: string;
} {
  const text = buffer.replace(/\r\n?/g, '\n');
  const parts = text.split('\n\n');
  const rest = parts.pop() ?? '';
  return { blocks: parts.filter(b => b !== ''), rest };
}

/**
 * What to send to the browser for one upstream block, or undefined to drop
 * it: comments pass as a keepalive, `order` events only for order `id`
 * (every order's without `id`, for the approvals list).
 */
export function filterBlock(block: string, id?: string): string | undefined {
  const lines = block.split('\n');
  if (lines.every(l => l.startsWith(':'))) return ': keepalive\n\n';
  let event = 'message';
  const data: string[] = [];
  for (const line of lines) {
    if (line.startsWith(':')) continue;
    const i = line.indexOf(':');
    const field = i < 0 ? line : line.slice(0, i);
    let value = i < 0 ? '' : line.slice(i + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  }
  if (event !== 'order' || !data.length) return undefined;
  let parsed: any;
  try {
    parsed = JSON.parse(data.join('\n'));
  } catch {
    return undefined;
  }
  const name = parsed?.order?.metadata?.name;
  if (typeof name !== 'string' || (id !== undefined && name !== id)) {
    return undefined;
  }
  return `event: order\ndata: ${JSON.stringify(parsed)}\n\n`;
}
