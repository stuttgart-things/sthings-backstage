/**
 * Client for the backend plugin `orders` (#291): the read routes the order
 * fields use (packages/backend/src/plugins/machinery-order/router.ts).
 *
 *   GET /api/orders/templates            the catalog the user may order from
 *   GET /api/orders/templates/:name      one template, effective schema
 *   GET /api/orders/management-clusters  clusters and their rules
 *   GET /api/orders/orders/:id           one order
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

/** The parts of an order (`GET /api/orders/orders/:id`) the fields read. */
export interface MachineryOrder {
  metadata: { name: string; [key: string]: unknown };
  spec?: { [key: string]: unknown };
  status?: {
    phase?: string;
    statusMessage?: string;
    delivery?: { pullRequest?: { url?: string } };
    [key: string]: unknown;
  };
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
