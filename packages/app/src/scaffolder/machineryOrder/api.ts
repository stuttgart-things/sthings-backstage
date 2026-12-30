/**
 * Client for the backend plugin `orders` (#291): the read routes the order
 * fields use (packages/backend/src/plugins/machinery-order/router.ts).
 *
 *   GET /api/orders/templates            the catalog the user may order from
 *   GET /api/orders/templates/:name      one template, effective schema
 *   GET /api/orders/management-clusters  clusters and their rules
 *   GET /api/orders/orders               orders (?approvable=true, #329)
 *   GET /api/orders/orders/watch         their changes (server-sent events)
 *   GET /api/orders/orders/:id           one order
 *   GET /api/orders/orders/:id/usage     its usage text ("How to use")
 *   GET /api/orders/orders/:id/watch     its changes (server-sent events)
 *   POST /api/orders/orders/:id/approve  approve it (#329, #331)
 *   POST /api/orders/orders/:id/reject   reject it
 *   POST /api/orders/orders/:id/extend   extend its lifetime (machinery-order-service#30)
 *   POST /api/orders/suggest             a suggestion for free text (#264)
 *
 * `fetchApi` sends the Backstage token in Authorization; the user's
 * ZITADEL access token goes in `X-Order-Token` and is passed per call, so
 * the client holds no token itself. Orders are placed by the scaffolder
 * action `machinery-order:create`, not through this client. Approve and
 * reject only pass the decision on: the order service decides whether the
 * user may (403) and whether the order still can be (409).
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

/** One rendered file of an order (`spec.rendered.files`). */
export interface OrderRenderedFile {
  path: string;
  content: string;
}

/** `spec.decision`: who approved or rejected the order, and why. */
export interface OrderDecision {
  /** Approved or Rejected */
  decision: string;
  by: string;
  /** RFC 3339 */
  at: string;
  rule?: string;
  comment?: string;
}

/** `GET /api/orders/orders`. */
export interface MachineryOrderList {
  items: MachineryOrder[];
}

/** Filters of {@link MachineryOrderApi.listOrders}. */
export interface OrderListQuery {
  /** Only orders the user may approve now. */
  approvable?: boolean;
  /** Only the orders the user placed. */
  mine?: boolean;
  /**
   * Only the orders owned by one of the user's groups, whoever placed them
   * (order service after v0.43.0; an older one ignores it).
   */
  team?: boolean;
}

/** Body of an approve. */
export interface ApproveInput {
  comment?: string;
  /** The order as the user saw it; the service answers 409 if it moved. */
  resourceVersion?: string;
}

/** Body of a reject. */
export interface RejectInput {
  /** Required: the orderer reads it. */
  reason: string;
  resourceVersion?: string;
}

/** Body of a cancel. */
export interface CancelInput {
  /** The order as the user saw it; the service answers 409 if it moved. */
  resourceVersion?: string;
}

/** Body of a dismiss (#368). */
export interface DismissInput {
  /** The order as the user saw it; the service answers 409 if it moved. */
  resourceVersion?: string;
}

/** Body of a teardown (machinery-order-service ADR 0003). */
export interface TeardownInput {
  /** Shown in the delete-claim pull request. */
  reason?: string;
  /** The order as the user saw it; the service answers 409 if it moved. */
  resourceVersion?: string;
}

/** Body of an extend (machinery-order-service#30); empty = by the lifetime it was ordered with. */
export interface ExtendInput {
  /** New lifetime from now, e.g. 7d. */
  lifetime?: string;
  /** New expiry instead, RFC 3339. */
  until?: string;
  resourceVersion?: string;
}

/**
 * Body of a change (machinery-order-service#67, ADR 0009): only the
 * parameters that change, by name; the service checks that the template
 * marks them changeable.
 */
export interface ChangeInput {
  parameters: Record<string, unknown>;
  /** Shown in the change-claim pull request. */
  reason?: string;
  /** The order as the user saw it; the service answers 409 if it moved. */
  resourceVersion?: string;
  /**
   * When a VM's new size reaches the guest (the resize run restarts it and
   * grows its filesystems): now, evening (the service's default), at
   * (from rebootAt) or none.
   */
  reboot?: RebootMode;
  /** RFC 3339, with reboot at. */
  rebootAt?: string;
}

/** Reboot modes of a VM resize run (machinery-order-service ADR 0009). */
export type RebootMode = 'now' | 'evening' | 'at' | 'none';

/** `spec.change.run`: the window of a VM resize run. */
export interface ChangeRun {
  reboot?: RebootMode;
  /** RFC 3339; absent with reboot none. */
  notBefore?: string;
  expires?: string;
}

/** `spec.change`: the latest change of an order (ADR 0009). */
export interface OrderChange {
  attempt?: number;
  requestedBy?: string;
  /** RFC 3339 */
  requestedAt?: string;
  reason?: string;
  /** Only the parameters asked to change. */
  parameters?: Record<string, unknown>;
  autoMerge?: { rule?: string };
  decision?: OrderDecision;
  run?: ChangeRun;
}

/** An order's lifetime (`spec.lifetime`, machinery-order-service ADR 0008). */
export interface OrderLifetime {
  /** Go duration as the service writes it, e.g. 168h0m0s. */
  requested?: string;
  /** orderer or default */
  source?: string;
  rule?: string;
  /** RFC 3339 */
  expiresAt?: string;
  /** RFC 3339: the latest expiry an extension may reach; unset = none. */
  limit?: string;
  /**
   * RFC 3339: when it started to count, if not at the intake (after a wait
   * for capacity, and once more at the first Ready).
   */
  startedAt?: string;
  extensions?: { by?: string; at?: string; from?: string; to?: string }[];
}

/**
 * `status.capacity`: where the order stands in its capacity pool
 * (machinery-order-service ADR 0010); absent without a pool.
 */
export interface OrderCapacity {
  pool?: string;
  /** RFC 3339; absent when the order never waited. */
  waitingSince?: string;
  /** RFC 3339: a waiting order is cancelled then. */
  deadline?: string;
  /** Place in the queue while it waits, from 1. */
  position?: number;
  /** What it waits for, e.g. "needs memory 8Gi (2Gi free)". */
  reason?: string;
  /** RFC 3339: when it got its place. */
  admittedAt?: string;
}

/** One entry of `status.history`. */
export interface OrderPhaseTransition {
  phase: string;
  /** RFC 3339 */
  time: string;
  message?: string;
  /** What happened beyond the phase, e.g. Approved, ExpiryWarning, Extended. */
  event?: string;
}

/**
 * The parts of an order (`GET /api/orders/orders/:id`) the fields and the
 * order cards read; the service's `api/v1alpha1` Order.
 */
export interface MachineryOrder {
  metadata: {
    name: string;
    /** Sent with approve/reject: a 409 when the order changed since. */
    resourceVersion?: string;
    /** RFC 3339 */
    creationTimestamp?: string;
    [key: string]: unknown;
  };
  spec?: {
    template?: string;
    /** The parameters as the orderer sent them. */
    parameters?: Record<string, unknown>;
    /** Backstage user ref of the orderer, e.g. user:default/dev. */
    requestedBy?: string;
    /** Why the orderer needs it. */
    reason?: string;
    /** The order was asked to be cancelled. */
    cancel?: boolean;
    placement?: { managementCluster?: string };
    /** What the intake rendered; files only in a single read, not in a watch. */
    rendered?: {
      files?: OrderRenderedFile[];
      effectiveParameters?: Record<string, unknown>;
      parameters?: Record<string, unknown>;
    };
    /** The approval decision (ADR 0007). */
    decision?: OrderDecision;
    autoMerge?: { rule?: string; expiresAt?: string };
    /** How long the order lives (machinery-order-service#30). */
    lifetime?: OrderLifetime;
    /** The teardown request; `decision` is its approval (MOS#101). */
    teardown?: {
      attempt?: number;
      requestedBy?: string;
      /** RFC 3339 */
      requestedAt?: string;
      reason?: string;
      autoMerge?: { rule?: string };
      decision?: OrderDecision;
    };
    /** The latest change; `decision` is its approval (MOS#67). */
    change?: OrderChange;
    /** What each change rendered (parameters only are read here). */
    revisions?: Array<{
      attempt: number;
      rendered?: {
        files?: OrderRenderedFile[];
        parameters?: Record<string, unknown>;
        effectiveParameters?: Record<string, unknown>;
      };
    }>;
    [key: string]: unknown;
  };
  status?: {
    /** Kubernetes conditions, e.g. `Approval` while an approved PR merges. */
    conditions?: Array<{
      type: string;
      /** True, False or Unknown */
      status: string;
      reason?: string;
      message?: string;
    }>;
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
    capacity?: OrderCapacity;
    /** RFC 3339: when the order runs out (lifetime or auto-merge rule). */
    expiresAt?: string;
    teardown?: {
      attempt?: number;
      outcome?: string;
      delivery?: { pullRequest?: OrderPullRequest };
    };
    /** The latest change: its pull request and, once over, its outcome. */
    change?: {
      attempt?: number;
      fromPhase?: string;
      /** Changed, Withdrawn or Failed; absent while it runs. */
      outcome?: string;
      delivery?: { pullRequest?: OrderPullRequest };
      /** The resize run file the change writes. */
      run?: string;
      /** Why there is no resize run although the size changes. */
      runNote?: string;
    };
    /** The change attempt in effect (absent = as ordered). */
    revision?: number;
    /** Owner of what was built, a Backstage ref. */
    owner?: string;
    /** The XR the order built. */
    xrRef?: {
      apiVersion?: string;
      kind?: string;
      name?: string;
      namespace?: string;
    };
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

/**
 * `POST /api/orders/suggest` (#264): what claim-machinery-api makes of a
 * description. Its values passed the rules of an order; nothing is ordered.
 */
export interface OrderSuggestion {
  /** '' when no template fits; then see `questions`. */
  template: string;
  parameters: Record<string, unknown>;
  /** Where each value comes from, by parameter. */
  provenance?: Record<
    string,
    { source: 'said' | 'default' | 'assumed' | string; why?: string }
  >;
  /** Required parameters the text says nothing (allowed) about. */
  missing?: string[];
  questions?: string[];
  /** Other templates that may fit. */
  alternatives?: string[];
  /** Quotes of the text the template has no parameter for. */
  notCovered?: string[];
}

export interface MachineryOrderApi {
  /** A suggested template and values for a description (#264). */
  suggest(intent: string, token: string): Promise<OrderSuggestion>;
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
  /** The orders the user may see, filtered. */
  listOrders(
    token: string,
    query?: OrderListQuery,
  ): Promise<MachineryOrderList>;
  /**
   * Follows the changes of every order the user may see, like
   * {@link MachineryOrderApi.watchOrder}.
   */
  watchOrders(token: string, options: WatchOrderOptions): Promise<void>;
  /** Approves the order: the service merges its pull request once green. */
  approveOrder(
    id: string,
    token: string,
    input: ApproveInput,
  ): Promise<MachineryOrder>;
  /** Rejects the order: the service closes its pull request. */
  rejectOrder(
    id: string,
    token: string,
    input: RejectInput,
  ): Promise<MachineryOrder>;
  /**
   * Cancels an order before its merge: the service closes its pull request,
   * if there is one. 409 once it is merged.
   */
  cancelOrder(
    id: string,
    token: string,
    input: CancelInput,
  ): Promise<MachineryOrder>;
  /**
   * Closes a Failed or Cancelled order as Dismissed. The service checks that
   * nothing of it is left and answers 409 with the reason otherwise (#368).
   */
  dismissOrder(
    id: string,
    token: string,
    input: DismissInput,
  ): Promise<MachineryOrder>;
  /**
   * Asks for the removal of what the order built: the service opens a
   * delete-claim pull request that an approver or a person merges. 409 while
   * a change or a teardown runs.
   */
  teardownOrder(
    id: string,
    token: string,
    input: TeardownInput,
  ): Promise<MachineryOrder>;
  /**
   * Moves the expiry of an order with a lifetime later, up to its limit.
   * The service answers 400 past the limit, 409 without a lifetime.
   */
  extendOrder(
    id: string,
    token: string,
    input: ExtendInput,
  ): Promise<MachineryOrder>;
  /**
   * Changes parameters of a Ready order: the service opens a change-claim
   * pull request (ADR 0009). 400 for a parameter that may not change, 409
   * while the order is not Ready or its files moved on.
   */
  changeOrder(
    id: string,
    token: string,
    input: ChangeInput,
  ): Promise<MachineryOrder>;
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

  suggest(intent: string, token: string): Promise<OrderSuggestion> {
    return this.send('/suggest', token, { intent });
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
    return this.stream(
      `/orders/${segment(id, 'order ID')}/watch`,
      token,
      options,
    );
  }

  async listOrders(
    token: string,
    query: OrderListQuery = {},
  ): Promise<MachineryOrderList> {
    const q = new URLSearchParams();
    if (query.approvable) q.set('approvable', 'true');
    if (query.mine) q.set('mine', 'true');
    if (query.team) q.set('team', 'true');
    const s = q.toString();
    return this.get(`/orders${s ? `?${s}` : ''}`, token);
  }

  watchOrders(token: string, options: WatchOrderOptions): Promise<void> {
    return this.stream('/orders/watch', token, options);
  }

  async approveOrder(
    id: string,
    token: string,
    input: ApproveInput,
  ): Promise<MachineryOrder> {
    return this.send(
      `/orders/${segment(id, 'order ID')}/approve`,
      token,
      input,
    );
  }

  async rejectOrder(
    id: string,
    token: string,
    input: RejectInput,
  ): Promise<MachineryOrder> {
    return this.send(`/orders/${segment(id, 'order ID')}/reject`, token, input);
  }

  async cancelOrder(
    id: string,
    token: string,
    input: CancelInput,
  ): Promise<MachineryOrder> {
    return this.send(`/orders/${segment(id, 'order ID')}/cancel`, token, input);
  }

  async dismissOrder(
    id: string,
    token: string,
    input: DismissInput,
  ): Promise<MachineryOrder> {
    return this.send(
      `/orders/${segment(id, 'order ID')}/dismiss`,
      token,
      input,
    );
  }

  async teardownOrder(
    id: string,
    token: string,
    input: TeardownInput,
  ): Promise<MachineryOrder> {
    return this.send(
      `/orders/${segment(id, 'order ID')}/teardown`,
      token,
      input,
    );
  }

  async extendOrder(
    id: string,
    token: string,
    input: ExtendInput,
  ): Promise<MachineryOrder> {
    return this.send(`/orders/${segment(id, 'order ID')}/extend`, token, input);
  }

  async changeOrder(
    id: string,
    token: string,
    input: ChangeInput,
  ): Promise<MachineryOrder> {
    return this.send(`/orders/${segment(id, 'order ID')}/change`, token, input);
  }

  private async stream(
    path: string,
    token: string,
    options: WatchOrderOptions,
  ): Promise<void> {
    if (!token) throw toMachineryOrderError(401, undefined);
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

  private get<T>(path: string, token: string): Promise<T> {
    return this.request(path, token);
  }

  private send<T>(path: string, token: string, body: unknown): Promise<T> {
    return this.request(path, token, body);
  }

  /** GET path, or POST body to it; the JSON answer or a MachineryOrderError. */
  private async request<T>(
    path: string,
    token: string,
    body?: unknown,
  ): Promise<T> {
    if (!token) {
      // The router would answer 401 without calling the service.
      throw toMachineryOrderError(401, undefined);
    }
    const base = await this.discoveryApi.getBaseUrl(ORDERS_PLUGIN_ID);
    let res: Response;
    try {
      res = await this.fetchApi.fetch(`${base}${path}`, {
        ...(body !== undefined
          ? { method: 'POST', body: JSON.stringify(body) }
          : {}),
        headers: {
          Accept: 'application/json',
          [ORDER_TOKEN_HEADER]: token,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
      });
    } catch (e) {
      throw networkError(e);
    }
    const text = await res.text().catch(() => '');
    let answer: unknown = undefined;
    if (text) {
      try {
        answer = JSON.parse(text);
      } catch {
        answer = undefined;
      }
    }
    if (!res.ok) throw toMachineryOrderError(res.status, answer);
    if (answer === undefined || answer === null || typeof answer !== 'object') {
      // A 2xx that is not JSON (204, an HTML page of a proxy in between).
      throw unexpectedAnswer(res.status);
    }
    return answer as T;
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
