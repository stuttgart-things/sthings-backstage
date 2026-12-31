import express from 'express';
import Router from 'express-promise-router';
import { LoggerService } from '@backstage/backend-plugin-api';
import { ORDER_TOKEN_HEADER, OrderServiceClient } from './client';
import { filterBlock, splitBlocks } from './sse';

export interface OrdersRouterOptions {
  /** Undefined when machineryOrder.baseUrl is not configured: every route 503s. */
  client?: OrderServiceClient;
  /** claim-machinery-api; undefined: /suggest answers 503 (#264). */
  suggestClient?: OrderServiceClient;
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
 * Query parameters of the service's order list and watch that are passed
 * on (sthings-backstage#329); any other is dropped. Values are phases,
 * cluster names or `true`.
 */
const LIST_QUERY = [
  'approvable',
  'mine',
  'team',
  'phase',
  'cluster',
  'all',
] as const;
const QUERY_VALUE = /^[A-Za-z0-9-]{1,63}$/;

/** Longest free text claim-machinery-api takes (#264). */
export const MAX_INTENT = 2000;

/** The body of a suggestion: only the free text. Or why not (400). */
export function suggestBody(
  body: unknown,
): { body: { intent: string } } | { error: string } {
  const intent = (body as { intent?: unknown } | undefined)?.intent;
  if (typeof intent !== 'string' || !intent.trim())
    return { error: 'intent is required' };
  if (intent.trim().length > MAX_INTENT)
    return { error: `intent: at most ${MAX_INTENT} characters` };
  return { body: { intent: intent.trim() } };
}

/**
 * The body of a dismiss for the service: only `resourceVersion` (the order
 * as the user saw it; the service answers 409 if it moved). A string, or
 * why not (400).
 */
export function dismissBody(
  body: unknown,
): { body: Record<string, string> } | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<
    string,
    unknown
  >;
  const v = b.resourceVersion;
  if (v === undefined || v === null) return { body: {} };
  if (typeof v !== 'string')
    return { error: 'resourceVersion must be a string' };
  return { body: { resourceVersion: v } };
}

/** A lifetime as the service reads it: 7d, 36h, 2w, 1d12h, 90m. */
const LIFETIME = /^[0-9]{1,4}[wdhms]([0-9]{1,4}[dhms]){0,3}$/;

/**
 * The body of an extend for the service (machinery-order-service#30):
 * `lifetime` (from now) or `until` (RFC 3339), both optional, and
 * `resourceVersion`. The service checks the limits.
 */
export function extendBody(
  body: unknown,
): { body: Record<string, string> } | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<
    string,
    unknown
  >;
  const out: Record<string, string> = {};
  for (const key of ['lifetime', 'until', 'resourceVersion']) {
    const v = b[key];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string') return { error: `${key} must be a string` };
    out[key] = v.trim();
  }
  if (out.lifetime && out.until) return { error: 'give lifetime or until' };
  if (out.lifetime && !LIFETIME.test(out.lifetime)) {
    return { error: 'lifetime: e.g. 7d, 36h or 2w' };
  }
  if (out.until && Number.isNaN(Date.parse(out.until))) {
    return { error: 'until must be an RFC 3339 time' };
  }
  return { body: out };
}

/** The service's limit for a comment or reason (internal/api/approval.go). */
export const MAX_DECISION_TEXT = 500;

/** At most this many parameters in one change. */
const MAX_CHANGE_PARAMS = 20;
const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

/**
 * The body of a change for the service (machinery-order-service#67, ADR
 * 0009): `parameters` (name to a string, number or boolean; at least one),
 * `reason` and `resourceVersion`. Never `autoMerge` or `requestedBy`: an
 * auto-merged change is the CLI's (orderer only), and the service takes
 * the requester from the token. Which parameters may change is the
 * service's answer (400).
 */
const REBOOT_MODES = ['now', 'evening', 'at', 'none'];

export function changeBody(
  body: unknown,
): { body: Record<string, unknown> } | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<
    string,
    unknown
  >;
  const p = b.parameters;
  if (!p || typeof p !== 'object' || Array.isArray(p)) {
    return { error: 'parameters: an object of the parameters to change' };
  }
  const params: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(p as Record<string, unknown>)) {
    if (!PARAM_NAME.test(k)) return { error: `parameters: invalid name ${k}` };
    if (
      !(typeof v === 'string' && v.length <= 1024) &&
      typeof v !== 'number' &&
      typeof v !== 'boolean'
    ) {
      return { error: `parameters.${k}: a string, number or boolean` };
    }
    params[k] = v as string | number | boolean;
  }
  const n = Object.keys(params).length;
  if (!n) return { error: 'parameters: name at least one parameter to change' };
  if (n > MAX_CHANGE_PARAMS) {
    return { error: `parameters: at most ${MAX_CHANGE_PARAMS}` };
  }
  const out: Record<string, unknown> = { parameters: params };
  for (const key of ['reason', 'resourceVersion']) {
    const v = b[key];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string') return { error: `${key} must be a string` };
    out[key] = key === 'reason' ? v.trim() : v;
  }
  if (typeof out.reason === 'string' && out.reason.length > MAX_DECISION_TEXT) {
    return { error: `reason: at most ${MAX_DECISION_TEXT} characters` };
  }
  // The VM resize run's window (machinery-order-service ADR 0009); the
  // service checks the time itself.
  if (b.reboot !== undefined && b.reboot !== null && b.reboot !== '') {
    if (typeof b.reboot !== 'string' || !REBOOT_MODES.includes(b.reboot)) {
      return { error: `reboot: one of ${REBOOT_MODES.join(', ')}` };
    }
    out.reboot = b.reboot;
  }
  if (b.rebootAt !== undefined && b.rebootAt !== null && b.rebootAt !== '') {
    if (
      typeof b.rebootAt !== 'string' ||
      b.rebootAt.length > 40 ||
      Number.isNaN(Date.parse(b.rebootAt))
    ) {
      return { error: 'rebootAt: an RFC 3339 time' };
    }
    out.rebootAt = new Date(b.rebootAt).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  return { body: out };
}

/**
 * The list query for the service: the known parameters with a plain value,
 * or undefined (400) when one has another value.
 */
export function listQuery(query: express.Request['query']): string | undefined {
  const out = new URLSearchParams();
  for (const key of LIST_QUERY) {
    const v = query[key];
    if (v === undefined) continue;
    if (typeof v !== 'string' || !QUERY_VALUE.test(v)) return undefined;
    out.set(key, v);
  }
  const s = out.toString();
  return s ? `?${s}` : '';
}

/**
 * The body of an approve or reject for the service: only the text
 * (`comment` or `reason`) and `resourceVersion`, never `by` (the service
 * takes the decider from the token). A string, or why not (400).
 */
export function decisionBody(
  body: unknown,
  text: 'comment' | 'reason',
): { body: Record<string, string> } | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<
    string,
    unknown
  >;
  const out: Record<string, string> = {};
  for (const key of [text, 'resourceVersion']) {
    const v = b[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') return { error: `${key} must be a string` };
    out[key] = key === text ? v.trim() : v;
  }
  if (text === 'reason' && !out.reason) return { error: 'reason is required' };
  if ((out[text] ?? '').length > MAX_DECISION_TEXT) {
    return { error: `${text}: at most ${MAX_DECISION_TEXT} characters` };
  }
  return { body: out };
}

/**
 * The body of a teardown for the service (ADR 0003): `reason` and
 * `resourceVersion`. Never `autoMerge` or `requestedBy`, as for a change.
 */
export function teardownBody(
  body: unknown,
): { body: Record<string, string> } | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<
    string,
    unknown
  >;
  const out: Record<string, string> = {};
  for (const key of ['reason', 'resourceVersion']) {
    const v = b[key];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string') return { error: `${key} must be a string` };
    out[key] = key === 'reason' ? v.trim() : v;
  }
  if ((out.reason ?? '').length > MAX_DECISION_TEXT) {
    return { error: `reason: at most ${MAX_DECISION_TEXT} characters` };
  }
  return { body: out };
}

/**
 * Read routes of the order service for the scaffolder fields (#291, option i):
 *
 *   GET /templates            the catalog the caller may order from
 *   GET /templates/:name      one template with its effective schema
 *   GET /management-clusters  clusters and their rules
 *   GET /orders               orders the caller may see (?approvable=true:
 *                             the ones they may approve now, #329)
 *   GET /orders/watch         changes of those orders as server-sent events
 *   GET /orders/:id           one order (status, pull request, rendered files)
 *   GET /orders/:id/usage     its usage text ("How to use", only while Ready)
 *   GET /orders/:id/watch     its changes as server-sent events (below)
 *   POST /orders/:id/approve  approve its pull request ({comment?, resourceVersion?})
 *   POST /orders/:id/reject   reject it ({reason, resourceVersion?})
 *   POST /orders/:id/cancel   cancel an order before its merge ({resourceVersion?})
 *   POST /orders/:id/dismiss  close a Failed/Cancelled order ({resourceVersion?});
 *                             the service checks that nothing of it is left (#368)
 *   POST /orders/:id/extend   extend its lifetime ({lifetime?|until?, resourceVersion?},
 *                             machinery-order-service#30)
 *   POST /orders/:id/change   change parameters of a Ready order ({parameters,
 *                             reason?, resourceVersion?}, machinery-order-service#67)
 *   POST /orders/:id/teardown ask for the removal of what it built ({reason?,
 *                             resourceVersion?}, machinery-order-service ADR 0003)
 *   POST /suggest             a suggested template and values for free text
 *                             ({intent}); goes to claim-machinery-api, orders
 *                             nothing (#264)
 *
 * Backstage decides nothing itself: who may approve, and whether the order
 * still can be, is the order service's answer (403, 409), passed through
 * with its message (sthings-backstage#328, machinery-order-service ADR 0007).
 *
 * The caller must be a signed-in Backstage user and send their ZITADEL token
 * in X-Order-Token; it is forwarded as Authorization: Bearer and never
 * logged. Status and body of the order service are passed through, so the
 * fields can show 400 field errors, 401 and 503 themselves.
 */
export function createOrdersRouter(
  options: OrdersRouterOptions,
): express.Router {
  const { client, suggestClient, logger, requireUser } = options;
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
    target: { client?: OrderServiceClient; unset: string } = {
      client,
      unset: 'the order service is not configured (machineryOrder.baseUrl)',
    },
  ): Promise<{ client: OrderServiceClient; token: string } | undefined> => {
    await requireUser(req);
    if (param && !param.pattern.test(req.params[param.name] ?? '')) {
      error(res, 400, `invalid ${param.name}`);
      return undefined;
    }
    if (!target.client) {
      error(res, 503, target.unset);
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
    return { client: target.client, token };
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
  router.get('/orders', async (req, res) => {
    await requireUser(req);
    const query = listQuery(req.query);
    if (query === undefined) {
      error(res, 400, 'invalid query');
      return;
    }
    await forward(() => `/api/v1/orders${query}`)(req, res);
  });

  // Before /orders/:id, which would take `watch` as an order ID.
  router.get('/orders/watch', async (req, res) => {
    await requireUser(req);
    const query = listQuery(req.query);
    if (query === undefined) {
      error(res, 400, 'invalid query');
      return;
    }
    const ok = await prepare(req, res);
    if (!ok) return;
    await watch(req, res, ok, `/api/v1/orders/watch${query}`);
  });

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

  const decide =
    (
      verb:
        | 'approve'
        | 'reject'
        | 'cancel'
        | 'dismiss'
        | 'extend'
        | 'change'
        | 'teardown',
      shape: (
        body: unknown,
      ) => { body: Record<string, unknown> } | { error: string },
    ) =>
    async (req: express.Request, res: express.Response) => {
      const ok = await prepare(req, res, { name: 'id', pattern: ORDER_ID });
      if (!ok) return;
      const body = shape(req.body);
      if ('error' in body) {
        error(res, 400, body.error);
        return;
      }
      const path = `/api/v1/orders/${encodeURIComponent(req.params.id)}/${verb}`;
      try {
        const r = await ok.client.call(path, ok.token, {
          method: 'POST',
          body: body.body,
        });
        res.status(r.status).json(r.body ?? {});
      } catch (e) {
        logger.warn(`order service ${req.path}: ${(e as Error).message}`);
        error(res, 502, 'the order service is not reachable');
      }
    };

  // A decision is a few hundred characters; 16 KB leaves room for JSON.
  const json = express.json({ limit: '16kb' });
  router.post(
    '/orders/:id/approve',
    json,
    decide('approve', b => decisionBody(b, 'comment')),
  );
  router.post(
    '/orders/:id/reject',
    json,
    decide('reject', b => decisionBody(b, 'reason')),
  );
  // Only before the merge (409 after it); an order the user may not see is
  // a 404. The body is that of a dismiss: resourceVersion only.
  router.post('/orders/:id/cancel', json, decide('cancel', dismissBody));
  // Whether anything of the order is left is the service's check (409 with
  // the reason); whose order it is, too (403).
  router.post('/orders/:id/dismiss', json, decide('dismiss', dismissBody));
  // How far is the service's answer (400 past the limit, 409 without a
  // lifetime); who may, too (404 for an order the user may not see).
  router.post('/orders/:id/extend', json, decide('extend', extendBody));
  // Which parameters may change, and who may, is the service's answer
  // (400 with fields, 403/404, 409 while not Ready or its files moved on).
  router.post('/orders/:id/change', json, decide('change', changeBody));
  // Opens a delete-claim pull request; whether it may start is the service's
  // answer (404 for an order the user may not see, 409 while a change runs).
  router.post('/orders/:id/teardown', json, decide('teardown', teardownBody));

  // The text may hold names: neither it nor the answer is logged.
  router.post('/suggest', json, async (req, res) => {
    const ok = await prepare(req, res, undefined, {
      client: suggestClient,
      unset: 'suggestions are not configured (machineryOrder.suggest.baseUrl)',
    });
    if (!ok) return;
    const body = suggestBody(req.body);
    if ('error' in body) {
      error(res, 400, body.error);
      return;
    }
    try {
      const r = await ok.client.call(
        '/api/v1/claim-templates/suggest',
        ok.token,
        { method: 'POST', body: body.body },
      );
      res.status(r.status).json(r.body ?? {});
    } catch (e) {
      logger.warn(`suggest: ${(e as Error).message}`);
      error(res, 502, 'suggestions are not reachable');
    }
  });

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
    await watch(req, res, ok, '/api/v1/orders/watch', req.params.id);
  });

  return router;

  /**
   * Streams the service's watch at path to the browser, only order `id`'s
   * events when given. Hoisted: the routes above call it.
   */
  async function watch(
    req: express.Request,
    res: express.Response,
    ok: { client: OrderServiceClient; token: string },
    path: string,
    id?: string,
  ) {
    const abort = new AbortController();
    // 'close' of the response: the browser went away (or we ended it).
    res.on('close', () => abort.abort());
    let upstream: Response;
    try {
      upstream = await ok.client.stream(path, ok.token, abort.signal);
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
    send(id ? ': watching order\n\n' : ': watching orders\n\n');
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
  }
}
