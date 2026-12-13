import express from 'express';
import Router from 'express-promise-router';
import { LoggerService } from '@backstage/backend-plugin-api';
import { ORDER_TOKEN_HEADER, OrderServiceClient } from './client';
import { filterBlock, splitBlocks } from './sse';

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
 *   GET /orders/:id/usage     its usage text ("How to use", only while Ready)
 *   GET /orders/:id/watch     its changes as server-sent events (below)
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

  /**
   * The checks every route makes, in this order: a signed-in user, a plain
   * path segment, a configured service, an order token. Answers the error
   * itself and returns undefined, else the client and the token.
   */
  const prepare = async (
    req: express.Request,
    res: express.Response,
    param?: { name: string; pattern: RegExp },
  ): Promise<{ client: OrderServiceClient; token: string } | undefined> => {
    await requireUser(req);
    if (param && !param.pattern.test(req.params[param.name] ?? '')) {
      error(res, 400, `invalid ${param.name}`);
      return undefined;
    }
    if (!client) {
      error(
        res,
        503,
        'the order service is not configured (machineryOrder.baseUrl)',
      );
      return undefined;
    }
    const token = req.header(ORDER_TOKEN_HEADER);
    if (!token) {
      error(
        res,
        401,
        `no order token: send the ZITADEL access token in ${ORDER_TOKEN_HEADER}`,
      );
      return undefined;
    }
    return { client, token };
  };

  const forward =
    (
      path: (req: express.Request) => string,
      param?: { name: string; pattern: RegExp },
    ) =>
    async (req: express.Request, res: express.Response) => {
      const ok = await prepare(req, res, param);
      if (!ok) return;
      try {
        const r = await ok.client.call(path(req), ok.token);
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

  router.get(
    '/orders/:id/usage',
    forward(
      req => `/api/v1/orders/${encodeURIComponent(req.params.id)}/usage`,
      { name: 'id', pattern: ORDER_ID },
    ),
  );

  /**
   * The order's changes as server-sent events: `event: order` with the
   * service's `{"type": ADDED|MODIFIED|DELETED, "order": {...}}` (the order
   * without its rendered files), and `: keepalive` comments. The service's
   * REST watch streams every order the user may see; only this order's
   * events are passed on. An error of the service (401, 403, 503) is passed
   * through as JSON before the stream starts. The stream ends when the
   * browser goes away or the service ends it; the card then polls.
   */
  router.get('/orders/:id/watch', async (req, res) => {
    const ok = await prepare(req, res, { name: 'id', pattern: ORDER_ID });
    if (!ok) return;
    const id = req.params.id;
    const abort = new AbortController();
    // 'close' of the response: the browser went away (or we ended it).
    res.on('close', () => abort.abort());
    let upstream: Response;
    try {
      upstream = await ok.client.stream(
        '/api/v1/orders/watch',
        ok.token,
        abort.signal,
      );
    } catch (e) {
      if (abort.signal.aborted) return;
      logger.warn(`order service ${req.path}: ${(e as Error).message}`);
      error(res, 502, 'the order service is not reachable');
      return;
    }
    if (upstream.status !== 200 || !upstream.body) {
      const text = await upstream.text().catch(() => '');
      let body: unknown;
      try {
        body = text ? JSON.parse(text) : {};
      } catch {
        body = { error: text.slice(0, 500) };
      }
      res.status(upstream.status === 200 ? 502 : upstream.status).json(body);
      return;
    }
    res.status(200);
    // no-transform keeps the compression middleware from buffering events.
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    const send = (chunk: string) => {
      res.write(chunk);
      (res as unknown as { flush?: () => void }).flush?.();
    };
    send(': watching order\n\n');
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        const { blocks, rest } = splitBlocks(buffer);
        buffer = rest;
        for (const block of blocks) {
          const out = filterBlock(block, id);
          if (out) send(out);
        }
      }
    } catch (e) {
      if (!abort.signal.aborted) {
        logger.warn(`order service ${req.path}: ${(e as Error).message}`);
      }
    }
    res.end();
  });

  return router;
}
