import express from 'express';
import Router from 'express-promise-router';
import { LoggerService } from '@backstage/backend-plugin-api';
import { ORDER_TOKEN_HEADER, OrderServiceClient } from './client';

export interface OrdersRouterOptions {
  /** Undefined when machineryOrder.baseUrl is not configured: every route 503s. */
  client?: OrderServiceClient;
  logger: LoggerService;
  /** Rejects callers that are not signed-in users (throws). */
  requireUser: (req: express.Request) => Promise<unknown>;
}

function error(res: express.Response, status: number, message: string) {
  res.status(status).json({ error: message });
}

/**
 * Allowed path segments. Express decodes params, so without a check
 * `templates/%2E%2E` would become `/api/v1/templates/..` and be normalised to
 * another endpoint of the service. Both patterns rule out `.`, `..` and `/`.
 */
const TEMPLATE_NAME = /^[a-z0-9][a-z0-9.-]{0,252}$/;
/** Order IDs are Kubernetes names without dots, e.g. ord-0123abcd. */
const ORDER_ID = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Read routes of the order service for the scaffolder fields (#291, option i):
 *
 *   GET /templates            the catalog the caller may order from
 *   GET /templates/:name      one template with its effective schema
 *   GET /management-clusters  clusters and their rules
 *   GET /orders/:id           one order (status, pull request)
 *
 * The caller must be a signed-in Backstage user and send their ZITADEL token
 * in X-Order-Token; it is forwarded as Authorization: Bearer and never
 * logged. Status and body of the order service are passed through, so the
 * fields can show 400 field errors, 401 and 503 themselves.
 */
export function createOrdersRouter(
  options: OrdersRouterOptions,
): express.Router {
  const { client, logger, requireUser } = options;
  const router = Router();

  const forward =
    (
      path: (req: express.Request) => string,
      param?: { name: string; pattern: RegExp },
    ) =>
    async (req: express.Request, res: express.Response) => {
      await requireUser(req);
      if (param && !param.pattern.test(req.params[param.name] ?? '')) {
        error(res, 400, `invalid ${param.name}`);
        return;
      }
      if (!client) {
        error(
          res,
          503,
          'the order service is not configured (machineryOrder.baseUrl)',
        );
        return;
      }
      const token = req.header(ORDER_TOKEN_HEADER);
      if (!token) {
        error(
          res,
          401,
          `no order token: send the ZITADEL access token in ${ORDER_TOKEN_HEADER}`,
        );
        return;
      }
      try {
        const r = await client.call(path(req), token);
        res.status(r.status).json(r.body ?? {});
      } catch (e) {
        // The cause may name internal hosts: log it, answer generically.
        logger.warn(`order service ${req.path}: ${(e as Error).message}`);
        error(res, 502, 'the order service is not reachable');
      }
    };

  router.get(
    '/templates',
    forward(() => '/api/v1/templates'),
  );
  router.get(
    '/templates/:name',
    forward(req => `/api/v1/templates/${encodeURIComponent(req.params.name)}`, {
      name: 'name',
      pattern: TEMPLATE_NAME,
    }),
  );
  router.get(
    '/management-clusters',
    forward(() => '/api/v1/management-clusters'),
  );
  router.get(
    '/orders/:id',
    forward(req => `/api/v1/orders/${encodeURIComponent(req.params.id)}`, {
      name: 'id',
      pattern: ORDER_ID,
    }),
  );

  return router;
}
