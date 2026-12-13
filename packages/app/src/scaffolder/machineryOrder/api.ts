/**
 * Client for the backend plugin `orders` (#291): the read routes the order
 * fields use (packages/backend/src/plugins/machinery-order/router.ts).
 *
 *   GET /api/orders/templates            the catalog the user may order from
 *   GET /api/orders/templates/:name      one template, effective schema
 *   GET /api/orders/management-clusters  clusters and their rules
 *   GET /api/orders/orders/:id           one order
 *   GET /api/orders/orders/:id/usage     its usage text ("How to use")
 *   GET /api/orders/orders/:id/watch     its changes (server-sent events)
 *
 * `fetchApi` sends the Backstage token in Authorization; the user's
 * ZITADEL access token goes in `X-Order-Token` and is passed per call, so
 * the client holds no token itself. Orders are placed by the scaffolder
 * action `machinery-order:create`, not through this client.
 *
 * Every failure is a {@link MachineryOrderError} (errors.ts).
 *
 * @packageDocumentation
 */
import {
  createApiRef,
  DiscoveryApi,
  FetchApi,
} from '@backstage/core-plugin-api';
import { CatalogTemplate, CatalogTemplateList } from './effectiveSchema';
import {
  invalidName,
  networkError,
  toMachineryOrderError,
  unexpectedAnswer,
} from './errors';

/** Backend plugin ID of the `orders` routes. */
export const ORDERS_PLUGIN_ID = 'orders';

/** Header for the user's ZITADEL access token (router.ts). */
export const ORDER_TOKEN_HEADER = 'X-Order-Token';

/** One entry of `GET /api/orders/management-clusters`. */
export interface ManagementClusterInfo {
  name: string;
  lab?: string;
  cordoned: boolean;
  /** True, False or Unknown; False refuses orders like cordoned. */
  ready: 'True' | 'False' | 'Unknown' | string;
  readyMessage?: string;
  /** Who may order with autoMerge, and what (the service's rules). */
  autoMerge?: unknown;
  /** XR kinds the cluster takes orders for; empty = every kind. */
  allowedKinds?: string[];
}

/** `GET /api/orders/management-clusters`. */
export interface ManagementClusterList {
  items: ManagementClusterInfo[];
}

/** A pull request of an order (`status.delivery.pullRequest`). */
export interface OrderPullRequest {
  number?: number;
  url?: string;
  /** open, closed or merged */
  state?: string;
}

/** One entry of `status.history`. */
export interface OrderPhaseTransition {
  phase: string;
  /** RFC 3339 */
  time: string;
  message?: string;
}

/**
 * The parts of an order (`GET /api/orders/orders/:id`) the fields and the
 * order cards read; the service's `api/v1alpha1` Order.
 */
export interface MachineryOrder {
  metadata: { name: string; [key: string]: unknown };
  spec?: {
    template?: string;
    placement?: { managementCluster?: string };
    autoMerge?: { rule?: string };
    teardown?: { autoMerge?: { rule?: string } };
    [key: string]: unknown;
  };
  status?: {
    phase?: string;
    /** Why the order is in its phase, e.g. why it failed. */
    message?: string;
    placement?: { managementCluster?: string };
    delivery?: { pullRequest?: OrderPullRequest };
    flux?: { lastAppliedRevision?: string; appliedAt?: string };
    live?: {
      found?: boolean;
      ready?: boolean;
      statusMessage?: string;
      observedAt?: string;
    };
    usage?: { renderedAt?: string };
    history?: OrderPhaseTransition[];
    teardown?: { delivery?: { pullRequest?: OrderPullRequest } };
    [key: string]: unknown;
  };
}

/** One part of an order's usage text (`status.usage.parts`). */
export interface OrderUsagePart {
  /** template, cluster or runtime */
  kind: string;
  /** user (default) or platform; platform parts reach platform callers only. */
  audience?: string;
  title?: string;
  /** Markdown */
  text: string;
}

/** `GET /api/orders/orders/:id/usage`: the order's usage text (#72, #357). */
export interface OrderUsage {
  /** Markdown, the user-facing parts joined. */
  text: string;
  renderedAt?: string;
  /** Why a part could not be rendered. */
  error?: string;
  parts?: OrderUsagePart[];
}

/** One event of `GET /api/orders/orders/:id/watch`. */
export interface OrderWatchEvent {
  /** ADDED, MODIFIED or DELETED (deleted, or no longer visible). */
  type: string;
  order: MachineryOrder;
}

export interface WatchOrderOptions {
  /** Ends the watch. */
  signal: AbortSignal;
  /** The stream is open: changes from now on arrive as events. */
  onOpen?: () => void;
  onEvent: (event: OrderWatchEvent) => void;
}

export interface MachineryOrderApi {
  /** The catalog the user may order from. */
  listTemplates(token: string): Promise<CatalogTemplateList>;
  /** One template with the user's effective schema. */
  getTemplate(name: string, token: string): Promise<CatalogTemplate>;
  /** The management clusters and their rules. */
  listManagementClusters(token: string): Promise<ManagementClusterList>;
  /** One order of the user. */
  getOrder(id: string, token: string): Promise<MachineryOrder>;
  /** The usage text of an order; 404 while it is not Ready. */
  getOrderUsage(id: string, token: string): Promise<OrderUsage>;
  /**
   * Follows an order's changes until the stream ends (resolves) or fails
   * (rejects with a MachineryOrderError, e.g. 403/404 before it starts).
   */
  watchOrder(
    id: string,
    token: string,
    options: WatchOrderOptions,
  ): Promise<void>;
}

export const machineryOrderApiRef = createApiRef<MachineryOrderApi>({
  id: 'app.machinery-order',
});

/**
 * name as one path segment. `.` and `..` are refused: the URL parser
 * collapses dot segments, which encodeURIComponent leaves as they are, so
 * they would reach another route.
 */
function segment(name: string, what: string): string {
  if (name === '' || name === '.' || name === '..') throw invalidName(what);
  return encodeURIComponent(name);
}

export class MachineryOrderClient implements MachineryOrderApi {
  private readonly discoveryApi: DiscoveryApi;
  private readonly fetchApi: FetchApi;

  constructor(options: { discoveryApi: DiscoveryApi; fetchApi: FetchApi }) {
    this.discoveryApi = options.discoveryApi;
    this.fetchApi = options.fetchApi;
  }

  listTemplates(token: string): Promise<CatalogTemplateList> {
    return this.get('/templates', token);
  }

  async getTemplate(name: string, token: string): Promise<CatalogTemplate> {
    return this.get(`/templates/${segment(name, 'template name')}`, token);
  }

  listManagementClusters(token: string): Promise<ManagementClusterList> {
    return this.get('/management-clusters', token);
  }

  async getOrder(id: string, token: string): Promise<MachineryOrder> {
    return this.get(`/orders/${segment(id, 'order ID')}`, token);
  }

  async getOrderUsage(id: string, token: string): Promise<OrderUsage> {
    return this.get(`/orders/${segment(id, 'order ID')}/usage`, token);
  }

  async watchOrder(
    id: string,
    token: string,
    options: WatchOrderOptions,
  ): Promise<void> {
    if (!token) throw toMachineryOrderError(401, undefined);
    const path = `/orders/${segment(id, 'order ID')}/watch`;
    const base = await this.discoveryApi.getBaseUrl(ORDERS_PLUGIN_ID);
    let res: Response;
    try {
      res = await this.fetchApi.fetch(`${base}${path}`, {
        headers: { Accept: 'text/event-stream', [ORDER_TOKEN_HEADER]: token },
        signal: options.signal,
      });
    } catch (e) {
      throw networkError(e);
    }
    if (!res.ok) {
      const body = await res.json().catch(() => undefined);
      throw toMachineryOrderError(res.status, body);
    }
    if (!res.body) throw unexpectedAnswer(res.status);
    options.onOpen?.();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        const { events, rest } = parseOrderEvents(buffer);
        buffer = rest;
        events.forEach(options.onEvent);
      }
    } catch (e) {
      if (options.signal.aborted) return;
      throw networkError(e);
    } finally {
      reader.releaseLock();
    }
  }

  private async get<T>(path: string, token: string): Promise<T> {
    if (!token) {
      // The router would answer 401 without calling the service.
      throw toMachineryOrderError(401, undefined);
    }
    const base = await this.discoveryApi.getBaseUrl(ORDERS_PLUGIN_ID);
    let res: Response;
    try {
      res = await this.fetchApi.fetch(`${base}${path}`, {
        headers: { Accept: 'application/json', [ORDER_TOKEN_HEADER]: token },
      });
    } catch (e) {
      throw networkError(e);
    }
    const text = await res.text().catch(() => '');
    let body: unknown = undefined;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    if (!res.ok) throw toMachineryOrderError(res.status, body);
    if (body === undefined || body === null || typeof body !== 'object') {
      // A 2xx that is not JSON (204, an HTML page of a proxy in between).
      throw unexpectedAnswer(res.status);
    }
    return body as T;
  }
}

/**
 * The complete `order` events in a growing server-sent events text, and the
 * unfinished rest. Comments (keepalives) and other events are skipped.
 */
export function parseOrderEvents(buffer: string): {
  events: OrderWatchEvent[];
  rest: string;
} {
  const blocks = buffer.replace(/\r\n?/g, '\n').split('\n\n');
  const rest = blocks.pop() ?? '';
  const events: OrderWatchEvent[] = [];
  for (const block of blocks) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue;
      const i = line.indexOf(':');
      const field = i < 0 ? line : line.slice(0, i);
      const value = i < 0 ? '' : line.slice(i + 1).replace(/^ /, '');
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
    }
    if (event !== 'order' || !data.length) continue;
    try {
      const parsed = JSON.parse(data.join('\n'));
      if (parsed?.order?.metadata?.name) events.push(parsed);
    } catch {
      // a broken event: skip it, the next one carries the whole order again
    }
  }
  return { events, rest };
}
