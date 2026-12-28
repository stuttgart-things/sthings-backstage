import { fireEvent, screen, waitFor } from '@testing-library/react';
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

async function render(api: Partial<MachineryOrderApi>) {
  const full: MachineryOrderApi = {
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
    { routeEntries: ['/orders'] },
  );
  return full;
}

describe('MyOrdersPage (machinery-order-service#117)', () => {
  it("lists the user's orders, linked to their pages, with the expiry", async () => {
    const api = await render({});
    const link = await screen.findByText('ord-1');
    expect(link.closest('a')).toHaveAttribute('href', '/orders/ord-1');
    expect(api.listOrders).toHaveBeenCalledWith(TOKEN, { mine: true });
    expect(screen.getAllByText('machinery-labul')).toHaveLength(2);
    expect(screen.getByText('in 7d')).toBeInTheDocument();
    // a cancelled order no longer expires
    expect(screen.getByText('–')).toBeInTheDocument();
  });

  it('shows every order the user may see on request', async () => {
    const api = await render({});
    await screen.findByText('ord-1');
    fireEvent.click(screen.getByLabelText('All I may see'));
    await waitFor(() =>
      expect(api.listOrders).toHaveBeenLastCalledWith(TOKEN, {}),
    );
    expect(await screen.findAllByText('mcfly')).toHaveLength(2);
  });

  it('says when there are no orders', async () => {
    await render({ listOrders: jest.fn(async () => ({ items: [] })) });
    expect(await screen.findByText(/No orders yet/)).toBeInTheDocument();
  });
});
