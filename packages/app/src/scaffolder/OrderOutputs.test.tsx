import { act, screen, waitFor } from '@testing-library/react';
import {
  MockConfigApi,
  renderInTestApp,
  TestApiProvider,
} from '@backstage/test-utils';
import { configApiRef } from '@backstage/core-plugin-api';
import { entityRouteRef } from '@backstage/plugin-catalog-react';
import { oidcAuthApiRef } from '../apis';
import {
  MachineryOrder,
  MachineryOrderApi,
  machineryOrderApiRef,
  WatchOrderOptions,
} from './machineryOrder/api';
import { toMachineryOrderError } from './machineryOrder/errors';
import {
  calloutOf,
  orderIdOfOutput,
  OrderOutputs,
  waitingText,
} from './OrderOutputs';

const BASE = 'https://backstage.example';
const PR = 'https://github.com/o/r/pull/7';

function order(phase: string, extra: Partial<MachineryOrder> = {}) {
  return {
    metadata: { name: 'ord-1' },
    spec: { template: 'micro-vm' },
    status: { phase },
    ...extra,
  } as MachineryOrder;
}

const approved = () =>
  order('PROpen', {
    spec: { template: 'micro-vm', decision: { decision: 'Approved' } as any },
  });

/** What the order-from-catalog template puts out. */
const output = (approvable = true) => ({
  links: [
    {
      title: 'Approve this order',
      url: approvable ? `${BASE}/approvals?order=ord-1` : undefined,
    },
    { title: 'Order status', url: `${BASE}/orders/ord-1` },
    { title: 'Order', url: undefined },
    { title: 'Pull request', url: PR },
  ],
  text: [{ title: 'Order', content: 'Order **ord-1** is **PROpen**.' }],
});

async function render(api: Partial<MachineryOrderApi>, out: any = output()) {
  let watch: WatchOrderOptions | undefined;
  const full = {
    getOrder: jest.fn(async () => order('PROpen')),
    listOrders: jest.fn(async () => ({ items: [] })),
    watchOrder: jest.fn(
      (_id: string, _token: string, o: WatchOrderOptions) =>
        new Promise<void>(resolve => {
          watch = o;
          o.signal.addEventListener('abort', () => resolve());
        }),
    ),
    ...api,
  } as unknown as MachineryOrderApi;
  await renderInTestApp(
    <TestApiProvider
      apis={[
        [
          configApiRef,
          new MockConfigApi({ machineryOrder: { zitadelProjectId: '123' } }),
        ],
        [oidcAuthApiRef, { getAccessToken: async () => 'token' } as any],
        [machineryOrderApiRef, full],
      ]}
    >
      <OrderOutputs output={out} />
    </TestApiProvider>,
    { mountedRoutes: { '/catalog/:namespace/:kind/:name': entityRouteRef } },
  );
  return {
    api: full,
    push: (o: MachineryOrder) => watch!.onEvent({ type: 'MODIFIED', order: o }),
  };
}

const approveButton = () =>
  screen.queryByRole('button', { name: 'Review and approve' });

describe('OrderOutputs', () => {
  it('asks for the approval with a button, and stops once it is given', async () => {
    const { api, push } = await render({
      listOrders: jest.fn(async () => ({ items: [order('PROpen')] })),
    });
    expect(
      await screen.findByText('Your approval is needed'),
    ).toBeInTheDocument();
    expect(approveButton()).toHaveAttribute('href', '/approvals?order=ord-1');
    expect(screen.getByText('Approval required')).toBeInTheDocument();
    expect(screen.getByText('Pull request').closest('a')).toHaveAttribute(
      'href',
      PR,
    );
    expect(screen.getByText('Order status').closest('a')).toHaveAttribute(
      'href',
      '/orders/ord-1',
    );
    // the template's own text would say the same again
    expect(screen.queryByTestId('text-output-box')).not.toBeInTheDocument();

    await waitFor(() => expect(api.watchOrder).toHaveBeenCalled());
    act(() => push(approved()));
    expect(
      await screen.findByText('Approved, waiting for checks'),
    ).toBeInTheDocument();
    expect(approveButton()).not.toBeInTheDocument();
    expect(screen.queryByText('Approval required')).not.toBeInTheDocument();

    act(() => push(order('Ready')));
    expect(await screen.findByText('Ready')).toBeInTheDocument();
  });

  it('shows no button to a user who may not approve', async () => {
    await render({}, output(false));
    expect(await screen.findByText('Waiting for approval')).toBeInTheDocument();
    expect(approveButton()).not.toBeInTheDocument();
  });

  it("keeps Backstage's result when the order cannot be read", async () => {
    await render({
      getOrder: jest.fn(async () => {
        throw toMachineryOrderError(404, { error: 'not found' });
      }),
    });
    expect(await screen.findByTestId('text-output-box')).toBeInTheDocument();
    expect(screen.getByText('Approve this order')).toBeInTheDocument();
    expect(screen.queryByTestId('order-callout')).not.toBeInTheDocument();
  });

  it("keeps Backstage's result for every other task", async () => {
    const { api } = await render(
      {},
      {
        links: [{ title: 'Repository', url: 'https://github.com/o/r' }],
        text: [{ title: 'Next', content: 'Clone it.' }],
      },
    );
    expect(screen.getByText('Repository')).toBeInTheDocument();
    expect(screen.getByText('Clone it.')).toBeInTheDocument();
    expect(api.getOrder).not.toHaveBeenCalled();
  });

  it('keeps other texts of an order template', async () => {
    const out = output();
    out.text.push({ title: 'Next', content: 'Read the docs.' });
    await render({}, out);
    expect(await screen.findByTestId('order-callout')).toBeInTheDocument();
    expect(screen.getByText('Read the docs.')).toBeInTheDocument();
  });
});

describe('orderIdOfOutput', () => {
  const of = (url?: string) => orderIdOfOutput({ links: [{ url }] } as any);
  it('takes the ID from the order page only', () => {
    expect(of(`${BASE}/orders/ord-1`)).toBe('ord-1');
    expect(of('/orders/ord-1')).toBe('ord-1');
    expect(of('https://orders.example/ui/orders/ord-1')).toBeUndefined();
    expect(of(`${BASE}/orders`)).toBeUndefined();
    expect(of(undefined)).toBeUndefined();
    expect(orderIdOfOutput(undefined)).toBeUndefined();
  });
});

describe('waitingText', () => {
  it.each([
    [
      'Pull request checks (waiting for: lint): the service merges it',
      'Waiting on pull request checks (waiting for: lint) — the service merges it.',
    ],
    [
      'Flux on mc-a: it applies the order',
      'Waiting on Flux on mc-a — it applies the order.',
    ],
    [
      'The platform team to approve it',
      'Waiting on the platform team to approve it.',
    ],
  ])('%s', (text, want) => expect(waitingText(text)).toBe(want));

  it('reads well for an approved order', () => {
    expect(calloutOf(approved(), false).text).toBe(
      'Waiting on pull request checks — the order service merges it once they pass.',
    );
  });
});

describe('calloutOf', () => {
  it.each([
    ['PROpen', true, 'action'],
    ['PROpen', false, 'neutral'],
    ['TeardownPROpen', true, 'action'],
    ['Building', false, 'progress'],
    ['Ready', false, 'ok'],
    ['Failed', false, 'error'],
    ['Deleted', false, 'neutral'],
  ])('%s, may approve %s: %s', (phase, may, tone) => {
    expect(calloutOf(order(phase), may).tone).toBe(tone);
  });

  it('is red when an approved order cannot be merged', () => {
    const o = approved();
    o.status!.conditions = [
      { type: 'Approval', status: 'False', message: 'a check failed' },
    ] as any;
    expect(calloutOf(o, false)).toMatchObject({
      tone: 'error',
      title: 'Approved, but not merged',
      badges: ['PR open', 'Approved'],
    });
  });
});
