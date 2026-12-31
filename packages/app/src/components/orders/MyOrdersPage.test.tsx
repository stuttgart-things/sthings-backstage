import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import {
  MockConfigApi,
  renderInTestApp,
  TestApiProvider,
} from '@backstage/test-utils';
import { configApiRef } from '@backstage/core-plugin-api';
import { oidcAuthApiRef } from '../../apis';
import {
  MachineryOrder,
  MachineryOrderApi,
  machineryOrderApiRef,
  WatchOrderOptions,
} from '../../scaffolder/machineryOrder/api';
import { MyOrdersPage } from './MyOrdersPage';

const TOKEN = 'zitadel-token';

function order(
  name: string,
  extra: Partial<MachineryOrder> = {},
): MachineryOrder {
  return {
    metadata: { name, creationTimestamp: '2026-12-20T19:10:00Z' },
    spec: {
      template: 'native-vm-labul-proxmox',
      requestedBy: 'user:default/mcfly',
      placement: { managementCluster: 'machinery-labul' },
      lifetime: {
        requested: '168h0m0s',
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      },
    },
    status: { phase: 'Ready' },
    ...extra,
  };
}

const openWatch = () =>
  jest.fn(
    (_token: string, o: WatchOrderOptions) =>
      new Promise<void>(resolve => {
        o.onOpen?.();
        o.signal.addEventListener('abort', () => resolve());
      }),
  );

async function render(api: Partial<MachineryOrderApi>, route = '/orders') {
  const full: MachineryOrderApi = {
    suggest: jest.fn(),
    listTemplates: jest.fn(),
    getTemplate: jest.fn(),
    listManagementClusters: jest.fn(),
    getOrder: jest.fn(),
    getOrderUsage: jest.fn(),
    watchOrder: jest.fn(),
    listOrders: jest.fn(async () => ({
      items: [
        order('ord-1'),
        order('ord-2', { status: { phase: 'Cancelled' } }),
      ],
    })),
    watchOrders: openWatch(),
    approveOrder: jest.fn(),
    rejectOrder: jest.fn(),
    cancelOrder: jest.fn(),
    dismissOrder: jest.fn(),
    extendOrder: jest.fn(),
    teardownOrder: jest.fn(),
    changeOrder: jest.fn(),
    ...api,
  };
  await renderInTestApp(
    <TestApiProvider
      apis={[
        [
          configApiRef,
          new MockConfigApi({ machineryOrder: { zitadelProjectId: '123' } }),
        ],
        [oidcAuthApiRef, { getAccessToken: async () => TOKEN } as any],
        [machineryOrderApiRef, full],
      ]}
    >
      <MyOrdersPage />
    </TestApiProvider>,
    { routeEntries: [route] },
  );
  return full;
}

describe('MyOrdersPage (machinery-order-service#117)', () => {
  it("lists the user's orders, linked to their pages, with the expiry", async () => {
    const api = await render({});
    const link = await screen.findByText('ord-1');
    fireEvent.click(screen.getByLabelText('Show closed'));
    expect(link.closest('a')).toHaveAttribute('href', '/orders/ord-1');
    expect(api.listOrders).toHaveBeenCalledWith(TOKEN, { mine: true });
    expect(screen.getAllByText('machinery-labul')).toHaveLength(2);
    expect(screen.getByText('in 7d')).toBeInTheDocument();
    // a cancelled order no longer expires
    const row = screen.getByText('ord-2').closest('tr')!;
    expect(within(row).getAllByText('–')).toHaveLength(2); // and has no name
  });

  it('shows every order the user may see on request', async () => {
    const api = await render({});
    await screen.findByText('ord-1');
    fireEvent.click(screen.getByRole('tab', { name: 'All I may see' }));
    await waitFor(() =>
      expect(api.listOrders).toHaveBeenLastCalledWith(TOKEN, {}),
    );
    fireEvent.click(screen.getByLabelText('Show closed'));
    // For and By of both orders
    expect(await screen.findAllByText('mcfly')).toHaveLength(4);
  });

  it('names the orders, and hides closed ones until asked', async () => {
    const named = (id: string, name: string, phase: string) => {
      const o = order(id, { status: { phase } });
      return { ...o, spec: { ...o.spec, parameters: { name } } };
    };
    await render({
      listOrders: jest.fn(async () => ({
        items: [
          named('ord-a', 'pool-1', 'WaitingForCapacity'),
          named('ord-b', 'pool-2', 'Failed'),
          named('ord-c', 'pool-3', 'Cancelled'),
          named('ord-d', 'pool-4', 'Deleted'),
        ],
      })),
    });
    expect((await screen.findByText('pool-1')).closest('a')).toHaveAttribute(
      'href',
      '/orders/ord-a',
    );
    expect(screen.getByText('pool-2')).toBeInTheDocument();
    expect(screen.queryByText('pool-3')).not.toBeInTheDocument();
    expect(screen.queryByText('pool-4')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Show closed'));
    expect(await screen.findByText('pool-3')).toBeInTheDocument();
    expect(screen.getByText('pool-4')).toBeInTheDocument();
  });

  it('says when only closed orders are left', async () => {
    await render({
      listOrders: jest.fn(async () => ({
        items: [order('ord-2', { status: { phase: 'Cancelled' } })],
      })),
    });
    expect(
      await screen.findByText(/No active orders\. Closed: 1/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/No orders yet/)).not.toBeInTheDocument();
  });

  it('says when there are no orders', async () => {
    await render({ listOrders: jest.fn(async () => ({ items: [] })) });
    expect(await screen.findByText(/No orders yet/)).toBeInTheDocument();
  });

  const mixed = () =>
    jest.fn(async () => ({
      items: [
        order('ord-vm'),
        order('ord-micro', { spec: { template: 'micro-vm' } }),
      ],
    }));

  it('shows only the orders of ?template=, until the filter is removed', async () => {
    await render({ listOrders: mixed() }, '/orders?template=micro-vm');
    expect(await screen.findByText('ord-micro')).toBeInTheDocument();
    expect(screen.queryByText('ord-vm')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Show orders of every template'));
    expect(await screen.findByText('ord-vm')).toBeInTheDocument();
    expect(screen.getByText('ord-micro')).toBeInTheDocument();
    expect(screen.queryByText('Template: micro-vm')).not.toBeInTheDocument();
  });

  it('keeps the template filter for every order the user may see', async () => {
    const api = await render(
      { listOrders: mixed() },
      '/orders?template=micro-vm',
    );
    await screen.findByText('ord-micro');
    fireEvent.click(screen.getByRole('tab', { name: 'All I may see' }));
    await waitFor(() =>
      expect(api.listOrders).toHaveBeenLastCalledWith(TOKEN, {}),
    );
    expect(await screen.findByText('ord-micro')).toBeInTheDocument();
    expect(screen.queryByText('ord-vm')).not.toBeInTheDocument();
  });

  it("shows the teams' orders, with whom each is for and by", async () => {
    const team = order('ord-t', {
      spec: {
        template: 'postgres-db',
        requestedBy: 'user:default/doc',
        parameters: { name: 'db', owner: 'group:default/time-travel' },
      },
    });
    const api = await render({
      listOrders: jest.fn(async (_t, q) => ({ items: q?.team ? [team] : [] })),
    });
    await screen.findByText(/No orders yet/);
    fireEvent.click(screen.getByRole('tab', { name: 'My teams' }));
    const row = (await screen.findByText('db')).closest('tr')!;
    expect(api.listOrders).toHaveBeenLastCalledWith(TOKEN, { team: true });
    expect(within(row).getByText('Team time-travel')).toBeInTheDocument();
    expect(within(row).getByText('doc')).toBeInTheDocument();
  });

  it('opens a view from the link and keeps it with the template', async () => {
    const api = await render(
      { listOrders: mixed() },
      '/orders?view=team&template=micro-vm',
    );
    await screen.findByText('ord-micro');
    fireEvent.click(screen.getByLabelText('Show orders of every template'));
    await screen.findByText('ord-vm');
    expect(api.listOrders).toHaveBeenLastCalledWith(TOKEN, { team: true });
    expect(screen.getByRole('tab', { name: 'My teams' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('says how to order for a team when there is nothing', async () => {
    await render(
      { listOrders: jest.fn(async () => ({ items: [] })) },
      '/orders?view=team',
    );
    expect(await screen.findByText(/Ordered For/)).toBeInTheDocument();
  });

  it('names the template when it has no orders', async () => {
    await render({}, '/orders?template=micro-vm');
    expect(
      await screen.findByText('No orders of micro-vm yet.'),
    ).toBeInTheDocument();
  });
});
