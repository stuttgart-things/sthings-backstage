import { MachineryOrderClient, ORDER_TOKEN_HEADER } from './api';
import { MESSAGES, MachineryOrderError } from './errors';

const discoveryApi = {
  getBaseUrl: jest.fn(async (id: string) => `http://backstage/api/${id}`),
};

function answer(status: number, body: unknown) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : text),
  } as unknown as Response;
}

/** A client whose fetch answers res, or throws `{ throws }`. */
function client(res: Response | { throws: unknown }) {
  const fetch = jest.fn(
    async (_url: RequestInfo | URL, _init?: RequestInit) => {
      if ('throws' in res) throw res.throws;
      return res;
    },
  );
  return {
    fetch,
    client: new MachineryOrderClient({ discoveryApi, fetchApi: { fetch } }),
  };
}

const template = {
  metadata: { name: 'vm' },
  spec: { type: 'vm', source: 'oci://x', parameters: [] },
  managementClusters: [{ name: 'cluster-a', ready: true }],
};

describe('MachineryOrderClient', () => {
  beforeEach(() => discoveryApi.getBaseUrl.mockClear());

  it('lists the templates with the token in X-Order-Token', async () => {
    const list = { kind: 'TemplateList', items: [template] };
    const { fetch, client: c } = client(answer(200, list));
    await expect(c.listTemplates('tok')).resolves.toEqual(list);
    expect(discoveryApi.getBaseUrl).toHaveBeenCalledWith('orders');
    expect(fetch).toHaveBeenCalledWith(
      'http://backstage/api/orders/templates',
      {
        headers: { Accept: 'application/json', [ORDER_TOKEN_HEADER]: 'tok' },
      },
    );
  });

  it('lists the approvable orders', async () => {
    const list = { items: [{ metadata: { name: 'ord-1' } }] };
    const { fetch, client: c } = client(answer(200, list));
    await expect(c.listOrders('tok', { approvable: true })).resolves.toEqual(
      list,
    );
    expect(fetch.mock.calls[0][0]).toBe(
      'http://backstage/api/orders/orders?approvable=true',
    );
  });

  it('approves and rejects with a JSON body and the token', async () => {
    const o = { metadata: { name: 'ord-1' } };
    const { fetch, client: c } = client(answer(202, o));
    await expect(
      c.approveOrder('ord-1', 'tok', { comment: 'ok', resourceVersion: '3' }),
    ).resolves.toEqual(o);
    await c.rejectOrder('ord-1', 'tok', { reason: 'no' });
    await c.dismissOrder('ord-1', 'tok', { resourceVersion: '4' });
    await c.cancelOrder('ord-1', 'tok', { resourceVersion: '5' });
    expect(fetch.mock.calls[0]).toEqual([
      'http://backstage/api/orders/orders/ord-1/approve',
      {
        method: 'POST',
        body: JSON.stringify({ comment: 'ok', resourceVersion: '3' }),
        headers: {
          Accept: 'application/json',
          [ORDER_TOKEN_HEADER]: 'tok',
          'Content-Type': 'application/json',
        },
      },
    ]);
    expect(fetch.mock.calls[1][0]).toBe(
      'http://backstage/api/orders/orders/ord-1/reject',
    );
    expect(fetch.mock.calls[2][0]).toBe(
      'http://backstage/api/orders/orders/ord-1/dismiss',
    );
    expect(fetch.mock.calls[2][1]?.body).toBe(
      JSON.stringify({ resourceVersion: '4' }),
    );
    expect(fetch.mock.calls[1][1]?.body).toBe(JSON.stringify({ reason: 'no' }));
    expect(fetch.mock.calls[3][0]).toBe(
      'http://backstage/api/orders/orders/ord-1/cancel',
    );
    expect(fetch.mock.calls[3][1]?.body).toBe(
      JSON.stringify({ resourceVersion: '5' }),
    );
  });

  it("shows the service's 403 and 409 on a decision", async () => {
    const own = client(
      answer(403, { error: 'you may not approve your own order' }),
    );
    await expect(own.client.approveOrder('ord-1', 'tok', {})).rejects.toThrow(
      'You may not approve your own order.',
    );
    const moved = client(
      answer(409, {
        error: 'the order was approved by user:default/b already',
      }),
    );
    await expect(
      moved.client.approveOrder('ord-1', 'tok', {}),
    ).rejects.toMatchObject({
      kind: 'conflict',
      message: 'The order was approved by user:default/b already.',
    });
  });

  it('reads one template, the name encoded', async () => {
    const { fetch, client: c } = client(answer(200, template));
    await expect(c.getTemplate('a/b', 'tok')).resolves.toEqual(template);
    expect(fetch.mock.calls[0][0]).toBe(
      'http://backstage/api/orders/templates/a%2Fb',
    );
  });

  it('lists the management clusters', async () => {
    const list = {
      items: [{ name: 'cluster-a', cordoned: false, ready: 'True' }],
    };
    const { fetch, client: c } = client(answer(200, list));
    await expect(c.listManagementClusters('tok')).resolves.toEqual(list);
    expect(fetch.mock.calls[0][0]).toBe(
      'http://backstage/api/orders/management-clusters',
    );
  });

  it('reads one order', async () => {
    const order = {
      metadata: { name: 'ord-1' },
      status: { phase: 'PROpen' },
    };
    const { fetch, client: c } = client(answer(200, order));
    await expect(c.getOrder('ord-1', 'tok')).resolves.toEqual(order);
    expect(fetch.mock.calls[0][0]).toBe(
      'http://backstage/api/orders/orders/ord-1',
    );
  });

  it('does not call without a token', async () => {
    const { fetch, client: c } = client(answer(200, {}));
    await expect(c.listTemplates('')).rejects.toMatchObject({
      kind: 'signInExpired',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('maps an error answer', async () => {
    const { client: c } = client(
      answer(400, {
        error: 'invalid parameters',
        fields: { size: 'must be one of S, M' },
      }),
    );
    const err: MachineryOrderError = await c
      .getTemplate('vm', 'tok')
      .catch(e => e);
    expect(err).toBeInstanceOf(MachineryOrderError);
    expect(err.kind).toBe('invalid');
    expect(err.fields).toEqual({ size: 'must be one of S, M' });
  });

  it('tells the two 503s apart', async () => {
    const off = client(
      answer(503, {
        error: 'the order service is not configured (machineryOrder.baseUrl)',
      }),
    );
    await expect(off.client.listTemplates('tok')).rejects.toMatchObject({
      kind: 'notConfigured',
      message: MESSAGES.notConfigured,
    });
    const idp = client(answer(503, { error: 'issuer unavailable' }));
    await expect(idp.client.listTemplates('tok')).rejects.toMatchObject({
      kind: 'identityUnavailable',
      message: MESSAGES.identityUnavailable,
    });
  });

  it('maps an error answer that is not JSON', async () => {
    const { client: c } = client(answer(502, '<html>Bad Gateway</html>'));
    await expect(c.listTemplates('tok')).rejects.toMatchObject({
      kind: 'unreachable',
      status: 502,
    });
  });

  it('maps no answer to unreachable', async () => {
    const { client: c } = client({ throws: new TypeError('Failed to fetch') });
    await expect(c.listTemplates('tok')).rejects.toMatchObject({
      kind: 'unreachable',
      message: MESSAGES.unreachable,
    });
  });

  it('refuses a 2xx that is not JSON', async () => {
    const { client: c } = client(answer(200, '<html>login</html>'));
    await expect(c.listTemplates('tok')).rejects.toMatchObject({
      kind: 'unknown',
      message: MESSAGES.unexpectedAnswer,
    });
  });

  it('refuses a 204', async () => {
    const { client: c } = client(answer(204, undefined));
    await expect(c.getOrder('ord-1', 'tok')).rejects.toMatchObject({
      kind: 'unknown',
      status: 204,
      message: MESSAGES.unexpectedAnswer,
    });
  });

  it('maps a 503 that is not JSON (a proxy) to unreachable', async () => {
    const { client: c } = client(
      answer(503, '<html>Service Unavailable</html>'),
    );
    await expect(c.listTemplates('tok')).rejects.toMatchObject({
      kind: 'unreachable',
      status: 503,
    });
  });

  it('maps a 504 to unreachable', async () => {
    const { client: c } = client(answer(504, undefined));
    await expect(c.listTemplates('tok')).rejects.toMatchObject({
      kind: 'unreachable',
    });
  });

  it('encodes an order ID', async () => {
    const { fetch, client: c } = client(
      answer(200, { metadata: { name: 'x' } }),
    );
    await c.getOrder('a b/c', 'tok');
    expect(fetch.mock.calls[0][0]).toBe(
      'http://backstage/api/orders/orders/a%20b%2Fc',
    );
  });

  it.each(['', '.', '..'])(
    'refuses %j as a name without calling',
    async name => {
      const { fetch, client: c } = client(answer(200, template));
      await expect(c.getTemplate(name, 'tok')).rejects.toMatchObject({
        kind: 'invalid',
        message: 'Invalid template name.',
      });
      await expect(c.getOrder(name, 'tok')).rejects.toMatchObject({
        kind: 'invalid',
        message: 'Invalid order ID.',
      });
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});
