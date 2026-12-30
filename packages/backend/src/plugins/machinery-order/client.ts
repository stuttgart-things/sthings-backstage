import { Config } from '@backstage/config';

/** Config key of the order service (#291). */
export const CONFIG_KEY = 'machineryOrder';

/**
 * Header the frontend sends the user's ZITADEL access token in. Backstage
 * uses Authorization for its own token, so the order token needs a header of
 * its own; it is forwarded to the order service as Authorization: Bearer.
 */
export const ORDER_TOKEN_HEADER = 'x-order-token';

/** Scaffolder secret that holds the user's ZITADEL access token. */
export const ORDER_TOKEN_SECRET = 'orderToken';

/** An answer of the order service: its status and parsed JSON body. */
export interface OrderServiceResponse {
  status: number;
  body: any;
}

export interface OrderServiceOptions {
  /** Base URL of machinery-order-service, e.g. https://orders.example.com. */
  baseUrl: string;
  /**
   * Base URL of its web UI for order links. Unset: no order links, because
   * baseUrl is internal and must not reach the task log or outputs.
   */
  uiUrl?: string;
  /** Timeout per request in milliseconds. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/**
 * Thin client for machinery-order-service. Every call carries the caller's
 * own token: Backstage never orders or reads in its own name, so the order
 * service sees who the user is and filters what they may see and order.
 */
export class OrderServiceClient {
  readonly baseUrl: string;
  readonly uiUrl?: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: OrderServiceOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.uiUrl = options.uiUrl?.replace(/\/+$/, '') || undefined;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.fetchFn = options.fetch ?? fetch;
  }

  /** The client from config, or undefined when machineryOrder.baseUrl is unset. */
  static fromConfig(config: Config): OrderServiceClient | undefined {
    const c = config.getOptionalConfig(CONFIG_KEY);
    const baseUrl = c?.getOptionalString('baseUrl');
    if (!baseUrl) return undefined;
    return new OrderServiceClient({
      baseUrl,
      uiUrl: c?.getOptionalString('uiUrl') || undefined,
    });
  }

  /**
   * The client for suggestions from free text (#264): claim-machinery-api,
   * which takes the same user token. Undefined when
   * machineryOrder.suggest.baseUrl is unset. The timeout is above the API's
   * own 30 seconds for the language model, so its answer arrives.
   */
  static suggestFromConfig(config: Config): OrderServiceClient | undefined {
    // getOptional: an unset env var in app-config is '', which
    // getOptionalString refuses; it means off.
    const baseUrl = config.getOptional(`${CONFIG_KEY}.suggest.baseUrl`);
    return typeof baseUrl === 'string' && baseUrl.trim()
      ? new OrderServiceClient({ baseUrl: baseUrl.trim(), timeoutMs: 40_000 })
      : undefined;
  }

  /** Link to the order's page in the order service UI; undefined without uiUrl. */
  orderUrl(id: string): string | undefined {
    if (!this.uiUrl) return undefined;
    return `${this.uiUrl}/ui/orders/${encodeURIComponent(id)}`;
  }

  /**
   * Opens a stream of server-sent events at path with the user's token. No
   * timeout: the stream lives until signal aborts or the service ends it.
   */
  stream(path: string, token: string, signal: AbortSignal): Promise<Response> {
    return this.fetchFn(`${this.baseUrl}${path}`, {
      headers: {
        Accept: 'text/event-stream',
        Authorization: `Bearer ${token}`,
      },
      signal,
    });
  }

  /** Calls path (starting with /api/v1/) with the user's token. */
  async call(
    path: string,
    token: string,
    init?: { method?: string; body?: unknown },
  ): Promise<OrderServiceResponse> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method: init?.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...(init?.body !== undefined
          ? { 'Content-Type': 'application/json' }
          : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    let body: any = undefined;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = { error: text.slice(0, 500) };
      }
    }
    return { status: res.status, body };
  }
}

/**
 * A readable message for an error answer of the order service. 400s carry
 * per-parameter errors in `fields`; 401 and 503 get a hint what to do.
 */
export function errorMessage(r: OrderServiceResponse): string {
  const msg =
    typeof r.body?.error === 'string' && r.body.error
      ? r.body.error
      : `HTTP ${r.status}`;
  const fields = r.body?.fields;
  const details =
    fields && typeof fields === 'object'
      ? Object.entries(fields)
          .map(([k, v]) => `${k}: ${v}`)
          .join('; ')
      : '';
  switch (r.status) {
    case 400:
      return details ? `${msg} (${details})` : msg;
    case 401:
      return `the login has expired or is not accepted, please sign in again (${msg})`;
    case 403:
      return `not allowed (${msg})`;
    case 503:
      return `the identity provider or the order service is unavailable, try again later (${msg})`;
    default:
      return details ? `${msg} (${details})` : msg;
  }
}
