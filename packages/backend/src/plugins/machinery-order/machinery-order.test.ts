import { ConfigReader } from '@backstage/config';
import express from 'express';
import { createServer, IncomingMessage, request, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { MANAGEMENT_CLUSTER_PLACED_BY_SERVICE } from '@stuttgart-things/backstage-plugin-sthings-common';
import { createMachineryOrderAction } from './action';
import { errorMessage, OrderServiceClient } from './client';
import {
  createOrdersRouter,
  decisionBody,
  changeBody,
  extendBody,
  listQuery,
  suggestBody,
  teardownBody,
} from './router';
import { filterBlock, splitBlocks } from './sse';

const TOKEN = 'zitadel-access-token-of-the-user';

/** A recorded request to the fake order service. */
interface Seen {
  method: string;
  path: string;
  authorization?: string;
  body?: any;
}

type Reply = { status: number; body?: any };

/** Fake machinery-order-service: answers by "METHOD path" from replies. */
async function fakeOrderService(
  replies: Record<string, Reply | ((n: number) => Reply)>,
): Promise<{ url: string; seen: Seen[]; close: () => void }> {
  const seen: Seen[] = [];
  const count: Record<string, number> = {};
  const read = (req: IncomingMessage) =>
    new Promise<string>(resolve => {
      let s = '';
      req.on('data', c => (s += c));
      req.on('end', () => resolve(s));
    });
  const server: Server = createServer(async (req, res) => {
    const raw = await read(req);
    const key = `${req.method} ${req.url}`;
    seen.push({
      method: req.method!,
      path: req.url!,
      authorization: req.headers.authorization,
      body: raw ? JSON.parse(raw) : undefined,
    });
    count[key] = (count[key] ?? 0) + 1;
    const r = replies[key] ?? { status: 404, body: { error: 'not found' } };
    const reply: Reply = typeof r === 'function' ? r(count[key]) : r;
    res.writeHead(reply.status, { 'Content-Type': 'application/json' });
    res.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/**
 * GET with the path sent as is. fetch() and URL resolve `..`, `.` and even
 * `%2E%2E` on the client side, so a traversal attempt needs a raw request.
 */
function rawGet(
  base: string,
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = request(`${base}${path}`, { headers }, res => {
      let s = '';
      res.on('data', c => (s += c));
      res.on('end', () =>
        resolve({ status: res.statusCode!, body: s ? JSON.parse(s) : {} }),
      );
    });
    req.path = path;
    req.on('error', reject);
    req.end();
  });
}

const logger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
  child: () => logger,
};

function order(phase: string, pr?: string, extra: any = {}) {
  return {
    apiVersion: 'orders.stuttgart-things.com/v1alpha1',
    kind: 'Order',
    metadata: { name: 'ord-1' },
    spec: { requestedBy: 'user:default/dev' },
    status: {
      phase,
      ...(pr ? { delivery: { pullRequest: { url: pr, number: 7 } } } : {}),
      ...extra,
    },
  };
}

describe('errorMessage', () => {
  it('lists the field errors of a 400', () => {
    expect(
      errorMessage({
        status: 400,
        body: { error: 'invalid parameters', fields: { size: 'not allowed' } },
      }),
    ).toBe('invalid parameters (size: not allowed)');
  });

  it('says what to do on 401 and 503', () => {
    expect(errorMessage({ status: 401, body: { error: 'expired' } })).toMatch(
      /sign in again/,
    );
    expect(errorMessage({ status: 503, body: undefined })).toMatch(
      /unavailable, try again later \(HTTP 503\)/,
    );
  });
});

describe('createOrdersRouter', () => {
  async function serve(
    client?: OrderServiceClient,
    requireUser?: () => Promise<unknown>,
  ) {
    const app = express();
    app.use(
      createOrdersRouter({
        client,
        logger: logger as any,
        requireUser: requireUser ?? (async () => ({})),
      }),
    );
    app.use(
      (
        err: Error,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        res
          .status(err.name === 'NotAllowedError' ? 403 : 500)
          .json({ error: err.message });
      },
    );
    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    return {
      url: `http://127.0.0.1:${port}`,
      close: () => {
        server.closeAllConnections();
        server.close();
      },
    };
  }

  it('forwards the order token as bearer and passes status and body through', async () => {
    const svc = await fakeOrderService({
      'GET /api/v1/templates': {
        status: 200,
        body: { items: [{ name: 'vm' }] },
      },
      'GET /api/v1/templates/vm': {
        status: 401,
        body: { error: 'token expired' },
      },
    });
    const s = await serve(new OrderServiceClient({ baseUrl: `${svc.url}/` }));
    try {
      const list = await fetch(`${s.url}/templates`, {
        headers: { 'X-Order-Token': TOKEN, Authorization: 'Bearer backstage' },
      });
      expect(list.status).toBe(200);
      expect(await list.json()).toEqual({ items: [{ name: 'vm' }] });

      const detail = await fetch(`${s.url}/templates/vm`, {
        headers: { 'X-Order-Token': TOKEN },
      });
      expect(detail.status).toBe(401);
      expect(await detail.json()).toEqual({ error: 'token expired' });

      // Only the order token reaches the service, never Backstage's own.
      expect(svc.seen.map(r => r.authorization)).toEqual([
        `Bearer ${TOKEN}`,
        `Bearer ${TOKEN}`,
      ]);
    } finally {
      s.close();
      svc.close();
    }
  });

  it('is 401 without an order token and does not call the service', async () => {
    const svc = await fakeOrderService({});
    const s = await serve(new OrderServiceClient({ baseUrl: svc.url }));
    try {
      const res = await fetch(`${s.url}/templates`);
      expect(res.status).toBe(401);
      expect(svc.seen).toHaveLength(0);
    } finally {
      s.close();
      svc.close();
    }
  });

  it('refuses callers that are not users before anything else', async () => {
    const svc = await fakeOrderService({});
    const notAllowed = Object.assign(new Error('users only'), {
      name: 'NotAllowedError',
    });
    const s = await serve(
      new OrderServiceClient({ baseUrl: svc.url }),
      async () => {
        throw notAllowed;
      },
    );
    try {
      const res = await fetch(`${s.url}/templates`, {
        headers: { 'X-Order-Token': TOKEN },
      });
      expect(res.status).toBe(403);
      expect(svc.seen).toHaveLength(0);
    } finally {
      s.close();
      svc.close();
    }
  });

  it.each([
    '/templates/..',
    '/templates/.',
    '/templates/%2E%2E',
    '/templates/%2e',
    '/templates/a%2Fb',
    '/orders/..',
    '/orders/.',
    '/orders/%2E%2E',
    '/orders/ord.1',
    '/orders/%2E%2E/usage',
  ])('is 400 for %s and does not call the service', async path => {
    const svc = await fakeOrderService({
      'GET /api/v1/': { status: 200, body: { leaked: true } },
      'GET /api/v1': { status: 200, body: { leaked: true } },
    });
    const s = await serve(new OrderServiceClient({ baseUrl: svc.url }));
    try {
      const res = await rawGet(s.url, path, { 'X-Order-Token': TOKEN });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/^invalid (name|id)$/);
      expect(svc.seen).toHaveLength(0);
    } finally {
      s.close();
      svc.close();
    }
  });

  it('forwards a valid template name and order id', async () => {
    const svc = await fakeOrderService({
      'GET /api/v1/templates/minio-bucket.v2': { status: 200, body: {} },
      'GET /api/v1/orders/ord-0123abcd': { status: 200, body: {} },
      'GET /api/v1/orders/ord-0123abcd/usage': {
        status: 200,
        body: { text: '# Use it' },
      },
    });
    const s = await serve(new OrderServiceClient({ baseUrl: svc.url }));
    try {
      for (const path of [
        '/templates/minio-bucket.v2',
        '/orders/ord-0123abcd',
        '/orders/ord-0123abcd/usage',
      ]) {
        const res = await rawGet(s.url, path, { 'X-Order-Token': TOKEN });
        expect(res.status).toBe(200);
      }
      expect(svc.seen).toHaveLength(3);
    } finally {
      s.close();
      svc.close();
    }
  });

  it('is 503 when the order service is not configured', async () => {
    const s = await serve(undefined);
    try {
      const res = await fetch(`${s.url}/management-clusters`, {
        headers: { 'X-Order-Token': TOKEN },
      });
      expect(res.status).toBe(503);
      expect((await res.json()).error).toMatch(/machineryOrder.baseUrl/);
    } finally {
      s.close();
    }
  });

  it('is 502 when the order service is unreachable', async () => {
    const s = await serve(
      new OrderServiceClient({ baseUrl: 'http://127.0.0.1:1' }),
    );
    try {
      const res = await fetch(`${s.url}/orders/x`, {
        headers: { 'X-Order-Token': TOKEN },
      });
      expect(res.status).toBe(502);
      // The cause stays in the server log; the browser gets no details.
      expect(await res.json()).toEqual({
        error: 'the order service is not reachable',
      });
    } finally {
      s.close();
    }
  });
});

describe('approvals (#329)', () => {
  async function serve(client?: OrderServiceClient) {
    const app = express();
    app.use(
      createOrdersRouter({
        client,
        logger: logger as any,
        requireUser: async () => ({}),
      }),
    );
    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    return {
      url: `http://127.0.0.1:${port}`,
      close: () => {
        server.closeAllConnections();
        server.close();
      },
    };
  }

  const post = (url: string, body: unknown, token = TOKEN) =>
    fetch(url, {
      method: 'POST',
      headers: { 'X-Order-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('passes the known list filters on and drops the rest', () => {
    expect(listQuery({ approvable: 'true' })).toBe('?approvable=true');
    expect(listQuery({ mine: 'true', phase: 'PROpen', foo: 'x' })).toBe(
      '?mine=true&phase=PROpen',
    );
    expect(listQuery({ team: 'true' })).toBe('?team=true');
    expect(listQuery({})).toBe('');
    expect(listQuery({ phase: 'a&b' })).toBeUndefined();
    expect(listQuery({ phase: ['a', 'b'] as any })).toBeUndefined();
  });

  it('builds the decision body without `by`', () => {
    expect(
      decisionBody(
        { comment: '  ok  ', resourceVersion: '42', by: 'someone' },
        'comment',
      ),
    ).toEqual({ body: { comment: 'ok', resourceVersion: '42' } });
    expect(decisionBody(undefined, 'comment')).toEqual({ body: {} });
    expect(decisionBody({ reason: ' ' }, 'reason')).toEqual({
      error: 'reason is required',
    });
    expect(decisionBody({ reason: 5 }, 'reason')).toEqual({
      error: 'reason must be a string',
    });
    expect(decisionBody({ comment: 'x'.repeat(501) }, 'comment')).toEqual({
      error: 'comment: at most 500 characters',
    });
  });

  it('lists the approvable orders with the order token', async () => {
    const svc = await fakeOrderService({
      'GET /api/v1/orders?approvable=true': {
        status: 200,
        body: { items: [order('PROpen')] },
      },
    });
    const s = await serve(new OrderServiceClient({ baseUrl: svc.url }));
    try {
      const res = await fetch(`${s.url}/orders?approvable=true&x=1`, {
        headers: { 'X-Order-Token': TOKEN },
      });
      expect(res.status).toBe(200);
      expect((await res.json()).items).toHaveLength(1);
      expect(svc.seen).toEqual([
        expect.objectContaining({
          path: '/api/v1/orders?approvable=true',
          authorization: `Bearer ${TOKEN}`,
        }),
      ]);
      const bad = await fetch(`${s.url}/orders?phase=a%26b`, {
        headers: { 'X-Order-Token': TOKEN },
      });
      expect(bad.status).toBe(400);
      expect(svc.seen).toHaveLength(1);
    } finally {
      s.close();
      svc.close();
    }
  });

  it('approves and rejects with the order token and passes 403/409 through', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders/ord-1/approve': {
        status: 202,
        body: order('PROpen'),
      },
      'POST /api/v1/orders/ord-2/approve': {
        status: 403,
        body: { error: 'you may not approve your own order' },
      },
      'POST /api/v1/orders/ord-1/reject': {
        status: 409,
        body: { error: 'the order has changed, reload it' },
      },
    });
    const s = await serve(new OrderServiceClient({ baseUrl: svc.url }));
    try {
      const ok = await post(`${s.url}/orders/ord-1/approve`, {
        comment: 'looks good',
        resourceVersion: '7',
        by: 'mallory',
      });
      expect(ok.status).toBe(202);

      const own = await post(`${s.url}/orders/ord-2/approve`, {});
      expect(own.status).toBe(403);
      expect(await own.json()).toEqual({
        error: 'you may not approve your own order',
      });

      const moved = await post(`${s.url}/orders/ord-1/reject`, {
        reason: 'wrong cluster',
        resourceVersion: '6',
      });
      expect(moved.status).toBe(409);
      expect((await moved.json()).error).toMatch(/changed/);

      expect(svc.seen).toEqual([
        {
          method: 'POST',
          path: '/api/v1/orders/ord-1/approve',
          authorization: `Bearer ${TOKEN}`,
          body: { comment: 'looks good', resourceVersion: '7' },
        },
        {
          method: 'POST',
          path: '/api/v1/orders/ord-2/approve',
          authorization: `Bearer ${TOKEN}`,
          body: {},
        },
        {
          method: 'POST',
          path: '/api/v1/orders/ord-1/reject',
          authorization: `Bearer ${TOKEN}`,
          body: { reason: 'wrong cluster', resourceVersion: '6' },
        },
      ]);
      // The token never reaches the log.
      for (const fn of [logger.info, logger.warn, logger.error]) {
        for (const call of fn.mock.calls) {
          expect(JSON.stringify(call)).not.toContain(TOKEN);
        }
      }
    } finally {
      s.close();
      svc.close();
    }
  });

  it('dismisses with the order token and passes 403/409 through (#368)', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders/ord-1/dismiss': {
        status: 200,
        body: order('Dismissed'),
      },
      'POST /api/v1/orders/ord-2/dismiss': {
        status: 409,
        body: { error: 'pull request #7 is still open' },
      },
      'POST /api/v1/orders/ord-3/dismiss': {
        status: 403,
        body: { error: 'not your order' },
      },
    });
    const s = await serve(new OrderServiceClient({ baseUrl: svc.url }));
    try {
      const ok = await post(`${s.url}/orders/ord-1/dismiss`, {
        resourceVersion: '9',
        by: 'mallory',
      });
      expect(ok.status).toBe(200);
      const left = await post(`${s.url}/orders/ord-2/dismiss`, {});
      expect(left.status).toBe(409);
      expect(await left.json()).toEqual({
        error: 'pull request #7 is still open',
      });
      expect((await post(`${s.url}/orders/ord-3/dismiss`, {})).status).toBe(
        403,
      );
      expect(
        (await post(`${s.url}/orders/ord-1/dismiss`, { resourceVersion: 9 }))
          .status,
      ).toBe(400);
      expect(svc.seen.map(x => [x.path, x.body])).toEqual([
        ['/api/v1/orders/ord-1/dismiss', { resourceVersion: '9' }],
        ['/api/v1/orders/ord-2/dismiss', {}],
        ['/api/v1/orders/ord-3/dismiss', {}],
      ]);
      expect(svc.seen[0].authorization).toBe(`Bearer ${TOKEN}`);
    } finally {
      s.close();
      svc.close();
    }
  });

  it('extends with the order token and checks the body (machinery-order-service#30)', async () => {
    expect(extendBody({ lifetime: ' 7d ', by: 'x' })).toEqual({
      body: { lifetime: '7d' },
    });
    expect(extendBody({ lifetime: '1d12h', resourceVersion: '3' })).toEqual({
      body: { lifetime: '1d12h', resourceVersion: '3' },
    });
    expect(extendBody({})).toEqual({ body: {} });
    expect(extendBody({ lifetime: '' })).toEqual({ body: {} });
    expect(extendBody({ lifetime: 'soon' })).toEqual({
      error: 'lifetime: e.g. 7d, 36h or 2w',
    });
    expect(
      extendBody({ lifetime: '7d', until: '2027-01-01T00:00:00Z' }),
    ).toEqual({
      error: 'give lifetime or until',
    });
    expect(extendBody({ until: 'tomorrow' })).toEqual({
      error: 'until must be an RFC 3339 time',
    });
    expect(extendBody({ lifetime: 7 })).toEqual({
      error: 'lifetime must be a string',
    });

    const svc = await fakeOrderService({
      'POST /api/v1/orders/ord-1/extend': { status: 200, body: order('Ready') },
      'POST /api/v1/orders/ord-2/extend': {
        status: 400,
        body: {
          error:
            'lifetime: the order may live until 2027-01-18T10:00:00Z at the latest',
        },
      },
    });
    const s = await serve(new OrderServiceClient({ baseUrl: svc.url }));
    try {
      expect(
        (await post(`${s.url}/orders/ord-1/extend`, { lifetime: '7d' })).status,
      ).toBe(200);
      const past = await post(`${s.url}/orders/ord-2/extend`, {});
      expect(past.status).toBe(400);
      expect((await past.json()).error).toContain('at the latest');
      expect(
        (await post(`${s.url}/orders/ord-1/extend`, { lifetime: 'x' })).status,
      ).toBe(400);
      expect(svc.seen.map(x => [x.path, x.body])).toEqual([
        ['/api/v1/orders/ord-1/extend', { lifetime: '7d' }],
        ['/api/v1/orders/ord-2/extend', {}],
      ]);
      expect(svc.seen[0].authorization).toBe(`Bearer ${TOKEN}`);
    } finally {
      s.close();
      svc.close();
    }
  });

  it('passes a cancel on to the service, with resourceVersion only', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders/ord-1/cancel': {
        status: 200,
        body: order('PROpen'),
      },
      'POST /api/v1/orders/ord-2/cancel': {
        status: 409,
        body: { error: 'the order is Merged' },
      },
    });
    const s = await serve(new OrderServiceClient({ baseUrl: svc.url }));
    try {
      expect(
        (
          await post(`${s.url}/orders/ord-1/cancel`, {
            resourceVersion: '5',
            requestedBy: 'x',
          })
        ).status,
      ).toBe(200);
      const merged = await post(`${s.url}/orders/ord-2/cancel`, {});
      expect(merged.status).toBe(409);
      expect((await merged.json()).error).toContain('is Merged');
      expect(svc.seen.map(x => [x.path, x.body])).toEqual([
        ['/api/v1/orders/ord-1/cancel', { resourceVersion: '5' }],
        ['/api/v1/orders/ord-2/cancel', {}],
      ]);
      expect(svc.seen[0].authorization).toBe(`Bearer ${TOKEN}`);
    } finally {
      s.close();
      svc.close();
    }
  });

  it('passes a teardown on to the service (machinery-order-service ADR 0003)', async () => {
    expect(
      teardownBody({ reason: ' done ', autoMerge: true, requestedBy: 'x' }),
    ).toEqual({ body: { reason: 'done' } });
    expect(teardownBody(undefined)).toEqual({ body: {} });
    expect(teardownBody({ reason: 1 })).toEqual({
      error: 'reason must be a string',
    });
    expect(teardownBody({ reason: 'x'.repeat(501) })).toEqual({
      error: 'reason: at most 500 characters',
    });

    const svc = await fakeOrderService({
      'POST /api/v1/orders/ord-1/teardown': {
        status: 202,
        body: order('Ready'),
      },
      'POST /api/v1/orders/ord-2/teardown': {
        status: 409,
        body: { error: 'a change of the order is running' },
      },
    });
    const s = await serve(new OrderServiceClient({ baseUrl: svc.url }));
    try {
      expect(
        (
          await post(`${s.url}/orders/ord-1/teardown`, {
            reason: 'done',
            resourceVersion: '5',
            autoMerge: true,
          })
        ).status,
      ).toBe(202);
      const refused = await post(`${s.url}/orders/ord-2/teardown`, {});
      expect(refused.status).toBe(409);
      expect((await refused.json()).error).toContain('is running');
      expect(svc.seen.map(x => [x.path, x.body])).toEqual([
        [
          '/api/v1/orders/ord-1/teardown',
          { reason: 'done', resourceVersion: '5' },
        ],
        ['/api/v1/orders/ord-2/teardown', {}],
      ]);
      expect(svc.seen[0].authorization).toBe(`Bearer ${TOKEN}`);
    } finally {
      s.close();
      svc.close();
    }
  });

  it('passes a change on to the service (machinery-order-service#67)', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders/ord-1/change': { status: 202, body: order('Ready') },
      'POST /api/v1/orders/ord-2/change': {
        status: 400,
        body: { error: 'name cannot be changed (changeable: size)' },
      },
    });
    const s = await serve(new OrderServiceClient({ baseUrl: svc.url }));
    try {
      expect(
        (
          await post(`${s.url}/orders/ord-1/change`, {
            parameters: { size: 'large' },
            reason: 'more',
            autoMerge: true,
          })
        ).status,
      ).toBe(202);
      const refused = await post(`${s.url}/orders/ord-2/change`, {
        parameters: { name: 'x' },
      });
      expect(refused.status).toBe(400);
      expect((await refused.json()).error).toContain('changeable: size');
      expect(
        (await post(`${s.url}/orders/ord-1/change`, { parameters: {} })).status,
      ).toBe(400);
      expect(svc.seen.map(x => [x.path, x.body])).toEqual([
        [
          '/api/v1/orders/ord-1/change',
          { parameters: { size: 'large' }, reason: 'more' },
        ],
        ['/api/v1/orders/ord-2/change', { parameters: { name: 'x' } }],
      ]);
    } finally {
      s.close();
      svc.close();
    }
  });

  it('refuses a reject without reason, an invalid id and a missing token without calling the service', async () => {
    const svc = await fakeOrderService({});
    const s = await serve(new OrderServiceClient({ baseUrl: svc.url }));
    try {
      const noReason = await post(`${s.url}/orders/ord-1/reject`, {
        reason: '  ',
      });
      expect(noReason.status).toBe(400);
      expect(await noReason.json()).toEqual({ error: 'reason is required' });
      expect((await post(`${s.url}/orders/ord.1/approve`, {})).status).toBe(
        400,
      );
      expect((await post(`${s.url}/orders/ord-1/approve`, {}, '')).status).toBe(
        401,
      );
      expect(svc.seen).toHaveLength(0);
    } finally {
      s.close();
      svc.close();
    }
  });
});

describe('order watch', () => {
  const event = (name: string, phase: string, type = 'MODIFIED') =>
    `event: order\ndata: ${JSON.stringify({
      type,
      order: { metadata: { name }, status: { phase } },
    })}\n\n`;

  it('splits blocks and keeps the unfinished rest', () => {
    expect(
      splitBlocks(': a\r\n\r\nevent: order\ndata: 1\n\nevent: or'),
    ).toEqual({
      blocks: [': a', 'event: order\ndata: 1'],
      rest: 'event: or',
    });
  });

  it("passes on only the order's events and comments", () => {
    expect(filterBlock(event('ord-1', 'Ready').trim(), 'ord-1')).toBe(
      event('ord-1', 'Ready'),
    );
    expect(
      filterBlock(event('ord-2', 'Ready').trim(), 'ord-1'),
    ).toBeUndefined();
    expect(filterBlock(': keepalive', 'ord-1')).toBe(': keepalive\n\n');
    expect(
      filterBlock('event: order\ndata: {not json', 'ord-1'),
    ).toBeUndefined();
    expect(filterBlock('event: other\ndata: {}', 'ord-1')).toBeUndefined();
  });

  /** Fake watch: answers status, then writes chunks and ends. */
  async function fakeWatch(
    status: number,
    chunks: string[],
  ): Promise<{ url: string; seen: Seen[]; close: () => void }> {
    const seen: Seen[] = [];
    const server: Server = createServer((req, res) => {
      seen.push({
        method: req.method!,
        path: req.url!,
        authorization: req.headers.authorization,
      });
      if (status !== 200) {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const c of chunks) res.write(c);
      res.end();
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;
    return {
      url: `http://127.0.0.1:${port}`,
      seen,
      close: () => {
        server.closeAllConnections();
        server.close();
      },
    };
  }

  async function serveRouter(client?: OrderServiceClient) {
    const app = express();
    app.use(
      createOrdersRouter({
        client,
        logger: logger as any,
        requireUser: async () => ({}),
      }),
    );
    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    return {
      url: `http://127.0.0.1:${port}`,
      close: () => {
        server.closeAllConnections();
        server.close();
      },
    };
  }

  it("streams only the order's events with the order token", async () => {
    const other = event('ord-2', 'Ready');
    const mine = event('ord-1', 'Merged');
    // One event split across chunks, as TCP may deliver it.
    const svc = await fakeWatch(200, [
      ': watching orders\n\n',
      other,
      mine.slice(0, 20),
      mine.slice(20),
    ]);
    const s = await serveRouter(new OrderServiceClient({ baseUrl: svc.url }));
    try {
      const res = await fetch(`${s.url}/orders/ord-1/watch`, {
        headers: { 'X-Order-Token': TOKEN },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
      const text = await res.text();
      expect(text).toContain(mine);
      expect(text).not.toContain('ord-2');
      expect(svc.seen).toEqual([
        {
          method: 'GET',
          path: '/api/v1/orders/watch',
          authorization: `Bearer ${TOKEN}`,
        },
      ]);
    } finally {
      s.close();
      svc.close();
    }
  });

  it('passes an error of the service through before streaming', async () => {
    const svc = await fakeWatch(403, []);
    const s = await serveRouter(new OrderServiceClient({ baseUrl: svc.url }));
    try {
      const res = await fetch(`${s.url}/orders/ord-1/watch`, {
        headers: { 'X-Order-Token': TOKEN },
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'forbidden' });
    } finally {
      s.close();
      svc.close();
    }
  });

  it('streams every visible order for the list watch', async () => {
    const a = event('ord-1', 'PROpen', 'ADDED');
    const b = event('ord-2', 'Merged');
    const svc = await fakeWatch(200, [': watching orders\n\n', a, b]);
    const s = await serveRouter(new OrderServiceClient({ baseUrl: svc.url }));
    try {
      const res = await fetch(`${s.url}/orders/watch?mine=true&evil=1`, {
        headers: { 'X-Order-Token': TOKEN },
      });
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain(a);
      expect(text).toContain(b);
      expect(svc.seen).toEqual([
        {
          method: 'GET',
          path: '/api/v1/orders/watch?mine=true',
          authorization: `Bearer ${TOKEN}`,
        },
      ]);
    } finally {
      s.close();
      svc.close();
    }
  });

  it('is 401 without an order token and 400 for an invalid id', async () => {
    const svc = await fakeWatch(200, []);
    const s = await serveRouter(new OrderServiceClient({ baseUrl: svc.url }));
    try {
      expect((await fetch(`${s.url}/orders/ord-1/watch`)).status).toBe(401);
      const bad = await rawGet(s.url, '/orders/%2E%2E/watch', {
        'X-Order-Token': TOKEN,
      });
      expect(bad.status).toBe(400);
      expect(svc.seen).toHaveLength(0);
    } finally {
      s.close();
      svc.close();
    }
  });
});

describe('machinery-order:create', () => {
  function context(input: any, secrets: Record<string, string> | undefined) {
    const outputs: Record<string, any> = {};
    const lines: string[] = [];
    const log = (m: string) => lines.push(m);
    return {
      ctx: {
        input,
        secrets,
        logger: {
          info: log,
          warn: log,
          error: log,
          debug: log,
          child: () => ({}),
        },
        output: (k: string, v: any) => (outputs[k] = v),
        workspacePath: '/tmp',
        createTemporaryDirectory: async () => '/tmp',
        checkpoint: async (o: any) => o.fn(),
        getInitiatorCredentials: async () => ({}),
        signal: undefined,
      } as any,
      outputs,
      lines,
    };
  }

  const input = {
    template: 'minio-bucket',
    parameters: { name: 'b1' },
    managementCluster: 'mgmt-a',
    reason: 'test',
  };

  it('orders with the user token and waits for the pull request', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders': { status: 201, body: order('Ordered') },
      'GET /api/v1/orders/ord-1': n =>
        n < 2
          ? { status: 200, body: order('Placed') }
          : {
              status: 200,
              body: order('PROpen', 'https://github.com/x/y/pull/7'),
            },
    });
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({
        baseUrl: svc.url,
        uiUrl: 'https://orders.example',
      }),
      pollIntervalMs: 1,
      appBaseUrl: 'https://backstage.example/',
    });
    const { ctx, outputs, lines } = context(input, { orderToken: TOKEN });
    try {
      await action.handler(ctx);
      expect(svc.seen[0]).toEqual({
        method: 'POST',
        path: '/api/v1/orders',
        authorization: `Bearer ${TOKEN}`,
        body: input,
      });
      expect(outputs).toEqual({
        orderId: 'ord-1',
        orderUrl: 'https://orders.example/ui/orders/ord-1',
        orderPageUrl: 'https://backstage.example/orders/ord-1',
        phase: 'PROpen',
        pullRequestUrl: 'https://github.com/x/y/pull/7',
      });
      const log = lines.join('\n');
      expect(log).not.toContain(TOKEN);
      // The internal service URL stays out of the task log; the UI link is in.
      expect(log).not.toContain(svc.url);
      expect(log).toContain('https://orders.example/ui/orders/ord-1');
    } finally {
      svc.close();
    }
  });

  describe('approvalUrl', () => {
    async function place(approvable: { status: number; body: any }) {
      const svc = await fakeOrderService({
        'POST /api/v1/orders': {
          status: 201,
          body: order('PROpen', 'https://github.com/x/y/pull/7'),
        },
        'GET /api/v1/orders?approvable=true': approvable,
      });
      const action = createMachineryOrderAction({
        client: new OrderServiceClient({ baseUrl: svc.url }),
        pollIntervalMs: 1,
        appBaseUrl: 'https://backstage.example/',
      });
      const { ctx, outputs, lines } = context(input, { orderToken: TOKEN });
      try {
        await action.handler(ctx);
      } finally {
        svc.close();
      }
      return { outputs, log: lines.join('\n'), seen: svc.seen };
    }

    it('links to the approval when the user may approve their own order', async () => {
      const { outputs, log, seen } = await place({
        status: 200,
        body: { items: [{ metadata: { name: 'ord-1' } }] },
      });
      expect(outputs.approvalUrl).toBe(
        'https://backstage.example/approvals?order=ord-1',
      );
      expect(log).toContain('you can approve it yourself');
      expect(seen[1]).toMatchObject({ authorization: `Bearer ${TOKEN}` });
    });

    it('gives no link when the list does not have the order', async () => {
      const { outputs, log } = await place({
        status: 200,
        body: { items: [{ metadata: { name: 'ord-2' } }] },
      });
      expect(outputs).not.toHaveProperty('approvalUrl');
      expect(log).not.toContain('approve it yourself');
    });

    it('still succeeds when the list cannot be read', async () => {
      const { outputs, log } = await place({
        status: 503,
        body: { error: 'down' },
      });
      expect(outputs).not.toHaveProperty('approvalUrl');
      expect(outputs.pullRequestUrl).toBe('https://github.com/x/y/pull/7');
      expect(log).toContain('Could not tell whether you may approve');
    });
  });

  it('sends a lifetime and outputs the expiry (machinery-order-service#30)', async () => {
    const placed: any = order('Ordered');
    placed.spec.lifetime = {
      requested: '168h0m0s',
      expiresAt: '2026-12-27T10:00:00Z',
    };
    const svc = await fakeOrderService({
      'POST /api/v1/orders': { status: 201, body: placed },
    });
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({ baseUrl: svc.url }),
    });
    const { ctx, outputs } = context(
      { ...input, lifetime: ' 7d ', waitSeconds: 0 },
      { orderToken: TOKEN },
    );
    try {
      await action.handler(ctx);
      expect(svc.seen[0].body).toEqual({ ...input, lifetime: '7d' });
      expect(outputs.expiresAt).toBe('2026-12-27T10:00:00Z');
    } finally {
      svc.close();
    }
    // empty: the cluster's default, nothing sent
    const svc2 = await fakeOrderService({
      'POST /api/v1/orders': { status: 201, body: order('Ordered') },
    });
    const action2 = createMachineryOrderAction({
      client: new OrderServiceClient({ baseUrl: svc2.url }),
    });
    const c2 = context(
      { ...input, lifetime: '', waitSeconds: 0 },
      { orderToken: TOKEN },
    );
    try {
      await action2.handler(c2.ctx);
      expect(svc2.seen[0].body).not.toHaveProperty('lifetime');
    } finally {
      svc2.close();
    }
  });

  it('leaves out managementCluster when it is not set', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders': { status: 201, body: order('Ordered') },
    });
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({ baseUrl: svc.url }),
    });
    const { managementCluster: _, ...withoutCluster } = input;
    const { ctx, outputs } = context(
      { ...withoutCluster, waitSeconds: 0 },
      { orderToken: TOKEN },
    );
    try {
      await action.handler(ctx);
      expect(svc.seen[0].body).toEqual(withoutCluster);
      expect(svc.seen[0].body).not.toHaveProperty('managementCluster');
      expect(outputs.orderId).toBe('ord-1');
    } finally {
      svc.close();
    }
  });

  it('leaves out managementCluster when the service places the order', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders': { status: 201, body: order('Ordered') },
    });
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({ baseUrl: svc.url }),
    });
    const { managementCluster: _, ...withoutCluster } = input;
    const { ctx, lines } = context(
      {
        ...input,
        managementCluster: MANAGEMENT_CLUSTER_PLACED_BY_SERVICE,
        waitSeconds: 0,
      },
      { orderToken: TOKEN },
    );
    try {
      await action.handler(ctx);
      expect(svc.seen[0].body).toEqual(withoutCluster);
      expect(svc.seen[0].body).not.toHaveProperty('managementCluster');
      expect(lines).toContainEqual(
        expect.stringContaining('the order service places it'),
      );
    } finally {
      svc.close();
    }
  });

  it('accepts an empty managementCluster and leaves it out', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders': { status: 201, body: order('Ordered') },
    });
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({ baseUrl: svc.url }),
    });
    // The scaffolder validates the input against this JSON schema: an
    // empty string must pass it.
    const cluster = (action.schema?.input as any)?.properties
      ?.managementCluster;
    expect(cluster?.type).toBe('string');
    expect(cluster).not.toHaveProperty('minLength');
    const { managementCluster: _, ...withoutCluster } = input;
    const { ctx } = context(
      { ...input, managementCluster: '', waitSeconds: 0 },
      { orderToken: TOKEN },
    );
    try {
      await action.handler(ctx);
      expect(svc.seen[0].body).toEqual(withoutCluster);
    } finally {
      svc.close();
    }
  });

  it('sends managementCluster when it is set', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders': { status: 201, body: order('Ordered') },
    });
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({ baseUrl: svc.url }),
    });
    const { ctx } = context(
      { ...input, waitSeconds: 0 },
      { orderToken: TOKEN },
    );
    try {
      await action.handler(ctx);
      expect(svc.seen[0].body.managementCluster).toBe('mgmt-a');
    } finally {
      svc.close();
    }
  });

  it('succeeds with the order when waiting for the pull request fails', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders': { status: 201, body: order('Ordered') },
      'GET /api/v1/orders/ord-1': { status: 200, body: order('Placed') },
    });
    // The first status read works, the second one hits a network error.
    let reads = 0;
    const flaky: typeof fetch = async (url, init) => {
      if ((init?.method ?? 'GET') === 'GET' && ++reads > 1) {
        throw new TypeError('fetch failed');
      }
      return fetch(url, init);
    };
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({
        baseUrl: svc.url,
        uiUrl: 'https://orders.example',
        fetch: flaky,
      }),
      pollIntervalMs: 1,
    });
    const { ctx, outputs, lines } = context(input, { orderToken: TOKEN });
    try {
      await action.handler(ctx);
      expect(outputs).toEqual({
        orderId: 'ord-1',
        orderUrl: 'https://orders.example/ui/orders/ord-1',
        phase: 'Placed',
      });
      expect(lines.join('\n')).toMatch(
        /Stopped waiting for the pull request of order ord-1: fetch failed/,
      );
      // Exactly one order: nothing is posted again.
      expect(svc.seen.filter(r => r.method === 'POST')).toHaveLength(1);
    } finally {
      svc.close();
    }
  });

  it('fails with the field errors of a 400', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders': {
        status: 400,
        body: {
          error: 'invalid parameters',
          fields: { size: 'must be one of S, M' },
        },
      },
    });
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({ baseUrl: svc.url }),
    });
    const { ctx } = context(input, { orderToken: TOKEN });
    try {
      const err = await action.handler(ctx).catch(e => e);
      expect(err.name).toBe('InputError');
      expect(err.message).toBe(
        'The order service refused the order (400): invalid parameters (size: must be one of S, M)',
      );
    } finally {
      svc.close();
    }
  });

  it.each([
    [
      403,
      'NotAllowedError',
      { error: 'not allowed', fields: { clusters: 'may not name cluster c1' } },
    ],
    [401, 'AuthenticationError', { error: 'invalid token' }],
    [409, 'ConflictError', { error: 'order exists' }],
    [400, 'InputError', { error: 'invalid parameters' }],
  ])(
    'fails a %i refusal as %s with only the message, no stack (#375)',
    async (status, name, body) => {
      const svc = await fakeOrderService({
        'POST /api/v1/orders': { status, body },
      });
      const action = createMachineryOrderAction({
        client: new OrderServiceClient({ baseUrl: svc.url }),
      });
      const { ctx } = context(input, { orderToken: TOKEN });
      try {
        const err = await action.handler(ctx).catch(e => e);
        expect(err.name).toBe(name);
        expect(err.message).toMatch(
          new RegExp(`^The order service refused the order \\(${status}\\): `),
        );
        // The scaffolder logs String(err.stack) of a failed step.
        expect(String(err.stack)).toBe(`${name}: ${err.message}`);
        expect(String(err.stack)).not.toMatch(/\n\s+at /);
      } finally {
        svc.close();
      }
    },
  );

  it('fails with a plain error, not an input error, on other statuses', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders': { status: 503, body: { error: 'idp down' } },
    });
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({ baseUrl: svc.url }),
    });
    const { ctx } = context(input, { orderToken: TOKEN });
    try {
      const err = await action.handler(ctx).catch(e => e);
      expect(err.name).toBe('Error');
      expect(err.message).toMatch(
        /refused the order \(503\): the identity provider or the order service is unavailable/,
      );
      // A fault of the service keeps its stack.
      expect(String(err.stack)).toMatch(/\n\s+at /);
    } finally {
      svc.close();
    }
  });

  it('fails without the order token secret and calls nothing', async () => {
    const svc = await fakeOrderService({});
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({ baseUrl: svc.url }),
    });
    const { ctx } = context(input, { backstageToken: 'b' });
    try {
      await expect(action.handler(ctx)).rejects.toThrow(/secret "orderToken"/);
      expect(svc.seen).toHaveLength(0);
    } finally {
      svc.close();
    }
  });

  it('fails when the order fails before its pull request', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders': { status: 201, body: order('Ordered') },
      'GET /api/v1/orders/ord-1': {
        status: 200,
        // status.message, as the order service names it
        body: order('Failed', undefined, { message: 'name is taken' }),
      },
    });
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({ baseUrl: svc.url }),
      pollIntervalMs: 1,
    });
    const { ctx, outputs } = context(input, { orderToken: TOKEN });
    try {
      await expect(action.handler(ctx)).rejects.toThrow(
        /Order ord-1 is Failed: name is taken/,
      );
      expect(outputs.orderId).toBe('ord-1');
    } finally {
      svc.close();
    }
  });

  it('ends without a pull request when told not to wait', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders': { status: 201, body: order('Ordered') },
    });
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({ baseUrl: svc.url }),
    });
    const { ctx, outputs } = context(
      { ...input, waitSeconds: 0 },
      { orderToken: TOKEN },
    );
    try {
      await action.handler(ctx);
      expect(outputs.phase).toBe('Ordered');
      expect(outputs.pullRequestUrl).toBeUndefined();
      expect(svc.seen).toHaveLength(1);
    } finally {
      svc.close();
    }
  });

  it('gives no order link without uiUrl and never shows the service URL', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders': { status: 201, body: order('Ordered') },
      'GET /api/v1/orders/ord-1': { status: 200, body: order('Placed') },
    });
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({ baseUrl: svc.url }),
      pollIntervalMs: 1,
    });
    const { ctx, outputs, lines } = context(
      { ...input, waitSeconds: 0.05 },
      { orderToken: TOKEN },
    );
    try {
      await action.handler(ctx);
      expect(outputs.orderId).toBe('ord-1');
      expect(outputs).not.toHaveProperty('orderUrl');
      expect(JSON.stringify(outputs)).not.toContain(svc.url);
      expect(lines.join('\n')).not.toContain(svc.url);
      expect(lines.join('\n')).not.toContain('127.0.0.1');
      expect(lines.join('\n')).toContain('Order ord-1 placed');
    } finally {
      svc.close();
    }
  });

  it('says the order may exist when the order request gets no answer', async () => {
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({
        baseUrl: 'http://order-service.invalid',
        fetch: async () => {
          throw new DOMException('The operation timed out.', 'TimeoutError');
        },
      }),
    });
    const { ctx } = context(input, { orderToken: TOKEN });
    await expect(action.handler(ctx)).rejects.toThrow(
      /the order may have been placed: check your orders before retrying/,
    );
  });

  it('succeeds with a warning when a 201 carries no order id', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders': {
        status: 201,
        body: { kind: 'Order', status: { phase: 'Ordered' } },
      },
    });
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({ baseUrl: svc.url }),
    });
    const { ctx, outputs, lines } = context(input, { orderToken: TOKEN });
    try {
      await action.handler(ctx);
      expect(outputs).toEqual({ phase: 'Ordered' });
      expect(lines.join('\n')).toMatch(/order is placed.*without its ID/);
      expect(svc.seen).toHaveLength(1);
    } finally {
      svc.close();
    }
  });

  it('stops waiting at once on a 401 while polling', async () => {
    const svc = await fakeOrderService({
      'POST /api/v1/orders': { status: 201, body: order('Ordered') },
      'GET /api/v1/orders/ord-1': {
        status: 401,
        body: { error: 'token expired' },
      },
    });
    const action = createMachineryOrderAction({
      client: new OrderServiceClient({ baseUrl: svc.url }),
      pollIntervalMs: 1,
    });
    const { ctx, outputs, lines } = context(input, { orderToken: TOKEN });
    try {
      await action.handler(ctx);
      expect(outputs.phase).toBe('Ordered');
      expect(svc.seen.filter(r => r.method === 'GET')).toHaveLength(1);
      expect(lines.filter(l => l.includes('sign in again'))).toHaveLength(1);
    } finally {
      svc.close();
    }
  });

  it('fails clearly when the order service is not configured', async () => {
    const action = createMachineryOrderAction({ client: undefined });
    const { ctx } = context(input, { orderToken: TOKEN });
    await expect(action.handler(ctx)).rejects.toThrow(/machineryOrder.baseUrl/);
  });
});

describe('POST /suggest (#264)', () => {
  const PATH = 'POST /api/v1/claim-templates/suggest';

  async function serve(suggestClient?: OrderServiceClient, user = true) {
    const app = express();
    app.use(
      createOrdersRouter({
        suggestClient,
        logger: logger as any,
        requireUser: async () => {
          if (!user) throw new Error('not signed in');
        },
      }),
    );
    app.use(
      (
        err: Error,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        res.status(401).json({ error: err.message });
      },
    );
    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    const post = async (body: unknown, token: string | undefined = TOKEN) => {
      const res = await fetch(`http://127.0.0.1:${port}/suggest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'X-Order-Token': token } : {}),
        },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    return {
      post,
      close: () => {
        server.closeAllConnections();
        server.close();
      },
    };
  }

  it('sends only the text, with the token of the user', async () => {
    const answer = { template: 'vm', parameters: { name: 'web-1' } };
    const api = await fakeOrderService({
      [PATH]: { status: 200, body: answer },
    });
    // No order service configured: suggestions do not need it.
    const s = await serve(new OrderServiceClient({ baseUrl: api.url }));
    try {
      const r = await s.post({ intent: ' a VM ', requested_by: 'x' });
      expect(r).toEqual({ status: 200, body: answer });
      expect(api.seen).toEqual([
        {
          method: 'POST',
          path: '/api/v1/claim-templates/suggest',
          authorization: `Bearer ${TOKEN}`,
          body: { intent: 'a VM' },
        },
      ]);
    } finally {
      s.close();
      api.close();
    }
  });

  it('passes the errors of the API through', async () => {
    const api = await fakeOrderService({
      [PATH]: { status: 403, body: { error: 'nothing to order' } },
    });
    const s = await serve(new OrderServiceClient({ baseUrl: api.url }));
    try {
      expect(await s.post({ intent: 'a VM' })).toEqual({
        status: 403,
        body: { error: 'nothing to order' },
      });
    } finally {
      s.close();
      api.close();
    }
  });

  it('calls nothing without user, token, text or configuration', async () => {
    const api = await fakeOrderService({});
    const client = new OrderServiceClient({ baseUrl: api.url });
    const on = await serve(client);
    const off = await serve();
    const anonymous = await serve(client, false);
    try {
      expect((await on.post({ intent: 'a VM' }, '')).status).toBe(401);
      expect((await on.post({ intent: ' ' })).status).toBe(400);
      expect((await off.post({ intent: 'a VM' })).status).toBe(503);
      expect((await anonymous.post({ intent: 'a VM' })).status).toBe(401);
      expect(api.seen).toEqual([]);
    } finally {
      on.close();
      off.close();
      anonymous.close();
      api.close();
    }
  });

  it('answers 502 without naming the host when the API is down', async () => {
    const api = await fakeOrderService({});
    api.close();
    const s = await serve(new OrderServiceClient({ baseUrl: api.url }));
    try {
      expect(await s.post({ intent: 'a VM' })).toEqual({
        status: 502,
        body: { error: 'suggestions are not reachable' },
      });
    } finally {
      s.close();
    }
  });

  it('limits the text', () => {
    expect(suggestBody({ intent: 'x'.repeat(2000) })).toHaveProperty('body');
    expect(suggestBody({ intent: 'x'.repeat(2001) })).toHaveProperty('error');
    expect(suggestBody({ intent: 1 })).toHaveProperty('error');
    expect(suggestBody(undefined)).toHaveProperty('error');
  });

  it('is off unless configured', () => {
    const from = (machineryOrder: any) =>
      OrderServiceClient.suggestFromConfig(
        new ConfigReader({ machineryOrder }),
      );
    expect(from({ baseUrl: 'https://orders' })).toBeUndefined();
    expect(from({ suggest: { baseUrl: '' } })).toBeUndefined();
    expect(from({ suggest: { baseUrl: 'https://api/' } })?.baseUrl).toBe(
      'https://api',
    );
  });
});

describe('changeBody (machinery-order-service#67)', () => {
  it('passes parameters, reason and resourceVersion, nothing else', () => {
    expect(
      changeBody({
        parameters: { size: 'large', cpu: 4, hot: true },
        reason: ' more ',
        resourceVersion: '3',
        autoMerge: true,
        requestedBy: 'user:default/x',
      }),
    ).toEqual({
      body: {
        parameters: { size: 'large', cpu: 4, hot: true },
        reason: 'more',
        resourceVersion: '3',
      },
    });
  });

  it('refuses what the service would not take', () => {
    expect(changeBody({})).toEqual({
      error: 'parameters: an object of the parameters to change',
    });
    expect(changeBody({ parameters: {} })).toEqual({
      error: 'parameters: name at least one parameter to change',
    });
    expect(changeBody({ parameters: { size: { a: 1 } } })).toEqual({
      error: 'parameters.size: a string, number or boolean',
    });
    expect(changeBody({ parameters: { '../x': 'a' } })).toEqual({
      error: 'parameters: invalid name ../x',
    });
    expect(
      changeBody({ parameters: { size: 'l' }, reason: 'x'.repeat(501) }),
    ).toEqual({ error: 'reason: at most 500 characters' });
    expect(changeBody({ parameters: { size: 'l' }, reboot: 'later' })).toEqual({
      error: 'reboot: one of now, evening, at, none',
    });
    expect(
      changeBody({ parameters: { size: 'l' }, reboot: 'at', rebootAt: 'x' }),
    ).toEqual({ error: 'rebootAt: an RFC 3339 time' });
  });

  it('passes the resize run window (ADR 0009)', () => {
    expect(
      changeBody({
        parameters: { size: 'large' },
        reboot: 'at',
        rebootAt: '2026-12-22T07:30:00+01:00',
      }),
    ).toEqual({
      body: {
        parameters: { size: 'large' },
        reboot: 'at',
        rebootAt: '2026-12-22T06:30:00Z',
      },
    });
  });
});
