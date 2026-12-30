import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  MockConfigApi,
  renderInTestApp,
  TestApiProvider,
} from '@backstage/test-utils';
import { configApiRef, identityApiRef } from '@backstage/core-plugin-api';
import { oidcAuthApiRef } from '../../apis';
import {
  MachineryOrder,
  MachineryOrderApi,
  machineryOrderApiRef,
  WatchOrderOptions,
} from '../../scaffolder/machineryOrder/api';
import { toMachineryOrderError } from '../../scaffolder/machineryOrder/errors';
import { ApprovalsPage } from './ApprovalsPage';

const TOKEN = 'zitadel-token';

function order(name = 'ord-1', extra: any = {}): MachineryOrder {
  return {
    metadata: {
      name,
      resourceVersion: '41',
      creationTimestamp: '2026-12-14T08:00:00Z',
    },
    spec: {
      template: 'harvester-vm',
      requestedBy: 'user:default/dev',
      reason: 'test cluster for team a',
      parameters: { cpu: 4, name: 'vm-a' },
      placement: { managementCluster: 'machinery-hv' },
      rendered: {
        files: [{ path: 'clusters/hv/vm-a.yaml', content: 'kind: VM\n' }],
      },
      ...extra.spec,
    },
    status: {
      phase: 'PROpen',
      delivery: {
        pullRequest: { number: 12, url: 'https://github.com/o/r/pull/12' },
      },
    },
  };
}

/** An order whose teardown waits for approval (MOS#101). */
function teardownOrder(name = 'ord-2', decision?: any): MachineryOrder {
  const o = order(name);
  return {
    ...o,
    spec: {
      ...o.spec,
      teardown: {
        attempt: 1,
        requestedBy: 'user:default/ops',
        requestedAt: '2026-12-15T10:00:00Z',
        reason: 'project finished',
        decision,
      },
    },
    status: {
      phase: 'TeardownPROpen',
      delivery: {
        pullRequest: { number: 12, url: 'https://github.com/o/r/pull/12' },
      },
      xrRef: { kind: 'HarvesterVM', name: 'vm-a' },
      teardown: {
        attempt: 1,
        delivery: {
          pullRequest: { number: 34, url: 'https://github.com/o/r/pull/34' },
        },
      },
    },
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

const PLATFORM = ['user:default/pe', 'group:default/platform-team'];

async function render(
  api: Partial<MachineryOrderApi>,
  path = '/approvals',
  ownershipEntityRefs: string[] = PLATFORM,
) {
  const full: MachineryOrderApi = {
    suggest: jest.fn(),
    listTemplates: jest.fn(),
    getTemplate: jest.fn(),
    listManagementClusters: jest.fn(),
    getOrder: jest.fn(async () => order()),
    getOrderUsage: jest.fn(),
    watchOrder: jest.fn(),
    listOrders: jest.fn(async () => ({ items: [order()] })),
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
        [
          identityApiRef,
          {
            getBackstageIdentity: async () => ({
              type: 'user',
              userEntityRef: ownershipEntityRefs[0],
              ownershipEntityRefs,
            }),
          } as any,
        ],
        [machineryOrderApiRef, full],
      ]}
    >
      <ApprovalsPage />
    </TestApiProvider>,
    { routeEntries: [path] },
  );
  return full;
}

/** An order whose change waits for approval (MOS#67, #122). */
function changeOrder(name = 'ord-3'): MachineryOrder {
  const o = order(name);
  return {
    ...o,
    spec: {
      ...o.spec,
      parameters: { name: 'vm-a', size: 'small' },
      rendered: {
        effectiveParameters: {
          name: 'vm-a',
          size: 'small',
          disk: '40',
          hidden_param: 'x',
        },
        files: [{ path: 'clusters/hv/vm-a.yaml', content: 'kind: VM\n' }],
      },
      change: {
        attempt: 1,
        parameters: { size: 'medium' },
        requestedBy: 'user:default/dev',
      },
    },
    status: {
      phase: 'ChangePROpen',
      xrRef: { kind: 'NativeProxmoxVM', name: 'vm-a' },
      change: { attempt: 1 },
    },
  };
}

describe('ApprovalsPage', () => {
  it('is for platform users only and asks the service nothing otherwise (#332)', async () => {
    const api = await render({}, '/approvals', [
      'user:default/dev',
      'group:default/team-a',
    ]);
    expect(await screen.findByText('Platform team only')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'My orders' })).toBeInTheDocument();
    expect(api.listOrders).not.toHaveBeenCalled();
    expect(api.watchOrders).not.toHaveBeenCalled();
  });

  it('lists the approvable orders with the user token', async () => {
    const api = await render({});
    expect(await screen.findByText('harvester-vm · ord-1')).toBeInTheDocument();
    expect(screen.getByText(/dev · machinery-hv/)).toBeInTheDocument();
    expect(api.listOrders).toHaveBeenCalledWith(TOKEN, { approvable: true });
    expect(await screen.findByText('Updates live')).toBeInTheDocument();
  });

  it('says when there is nothing to approve', async () => {
    await render({ listOrders: jest.fn(async () => ({ items: [] })) });
    expect(await screen.findByText(/Nothing to approve/)).toBeInTheDocument();
  });

  it('shows parameters, rendered files and the pull request of the selected order', async () => {
    await render({}, '/approvals?order=ord-1');
    expect(
      await screen.findByText('test cluster for team a'),
    ).toBeInTheDocument();
    expect(screen.getByText('cpu')).toBeInTheDocument();
    expect(screen.getByText('vm-a')).toBeInTheDocument();
    expect(screen.getByText('clusters/hv/vm-a.yaml')).toBeInTheDocument();
    expect(screen.getByText('#12').closest('a')).toHaveAttribute(
      'href',
      'https://github.com/o/r/pull/12',
    );
  });

  it('approves with comment and resourceVersion', async () => {
    const approved = order('ord-1', {
      spec: {
        decision: {
          decision: 'Approved',
          by: 'user:default/pe',
          at: '2026-12-14T09:00:00Z',
          comment: 'ok',
        },
      },
    });
    const api = await render(
      { approveOrder: jest.fn(async () => approved) },
      '/approvals?order=ord-1',
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Approve' }),
    );
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox'), 'ok');
    await userEvent.click(
      Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent === 'Approve',
      )!,
    );
    await waitFor(() =>
      expect(api.approveOrder).toHaveBeenCalledWith('ord-1', TOKEN, {
        comment: 'ok',
        resourceVersion: '41',
      }),
    );
    expect(await screen.findByText(/^Approved\. /)).toBeInTheDocument();
    expect(
      screen.getByText(/Approved by user:default\/pe/),
    ).toBeInTheDocument();
  });

  it('needs a reason to reject and shows the refusal of the service', async () => {
    const api = await render(
      {
        rejectOrder: jest.fn(async () => {
          throw toMachineryOrderError(409, {
            error: 'the order was approved by user:default/b already',
          });
        }),
      },
      '/approvals?order=ord-1',
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Reject' }),
    );
    const dialog = screen.getByRole('dialog');
    const send = () =>
      Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent === 'Reject',
      )!;
    expect(send()).toBeDisabled();
    fireEvent.change(within(dialog).getByRole('textbox'), {
      target: { value: 'wrong cluster' },
    });
    expect(send()).not.toBeDisabled();
    await userEvent.click(send());
    await waitFor(() =>
      expect(api.rejectOrder).toHaveBeenCalledWith('ord-1', TOKEN, {
        reason: 'wrong cluster',
        resourceVersion: '41',
      }),
    );
    expect(
      await screen.findByText(
        'The order was approved by user:default/b already.',
      ),
    ).toBeInTheDocument();
  });

  it('marks a teardown and shows what it deletes', async () => {
    await render(
      {
        listOrders: jest.fn(async () => ({
          items: [order(), teardownOrder()],
        })),
        getOrder: jest.fn(async () => teardownOrder()),
      },
      '/approvals?order=ord-2',
    );
    expect(await screen.findByText('Delete')).toBeInTheDocument();
    expect(screen.getByText('HarvesterVM vm-a · ord-2')).toBeInTheDocument();
    expect(screen.getByText(/ops · machinery-hv/)).toBeInTheDocument();
    expect(
      await screen.findByText('Deletion of order ord-2'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Delete HarvesterVM vm-a on machinery-hv'),
    ).toBeInTheDocument();
    expect(screen.getByText('project finished')).toBeInTheDocument();
    expect(screen.getByText('#34').closest('a')).toHaveAttribute(
      'href',
      'https://github.com/o/r/pull/34',
    );
    // The order's files are not shown; its parameters are folded away.
    expect(screen.queryByText('clusters/hv/vm-a.yaml')).toBeNull();
    expect(
      screen.getByText('Parameters the order was placed with'),
    ).toBeInTheDocument();
  });

  it('shows only what a change changes, the rest folded away (#122)', async () => {
    await render(
      {
        listOrders: jest.fn(async () => ({ items: [changeOrder()] })),
        getOrder: jest.fn(async () => changeOrder()),
      },
      '/approvals?order=ord-3',
    );
    expect(
      screen.getByText(
        'Orders, changes and deletions waiting for a platform engineer',
      ),
    ).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'What changes' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(2);
    expect(within(rows[1]).getByText('size')).toBeInTheDocument();
    expect(within(rows[1]).getByText('small')).toBeInTheDocument();
    expect(within(rows[1]).getByText('medium')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Parameters' })).toBeNull();
    expect(
      screen.getByText('Parameters the order was placed with'),
    ).toBeInTheDocument();
  });

  it('approves a teardown with a warning that it deletes', async () => {
    const approved = teardownOrder('ord-2', {
      decision: 'Approved',
      by: 'user:default/pe',
      at: '2026-12-15T11:00:00Z',
    });
    const api = await render(
      {
        listOrders: jest.fn(async () => ({ items: [teardownOrder()] })),
        getOrder: jest.fn(async () => teardownOrder()),
        approveOrder: jest.fn(async () => approved),
      },
      '/approvals?order=ord-2',
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Approve deletion' }),
    );
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByText(/DELETES HarvesterVM vm-a on machinery-hv/),
    ).toBeInTheDocument();
    await userEvent.click(
      Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent === 'Approve deletion',
      )!,
    );
    await waitFor(() =>
      expect(api.approveOrder).toHaveBeenCalledWith('ord-2', TOKEN, {
        comment: undefined,
        resourceVersion: '41',
      }),
    );
    expect(
      await screen.findByText(/^Deletion approved\. /),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Approved by user:default\/pe/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Approve deletion' }),
    ).toBeNull();
  });

  it('rejects a teardown with a reason', async () => {
    const api = await render(
      {
        listOrders: jest.fn(async () => ({ items: [teardownOrder()] })),
        getOrder: jest.fn(async () => teardownOrder()),
        rejectOrder: jest.fn(async () => teardownOrder()),
      },
      '/approvals?order=ord-2',
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Reject' }),
    );
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/the resource stays/)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole('textbox'), {
      target: { value: 'still in use' },
    });
    await userEvent.click(
      Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent === 'Reject',
      )!,
    );
    await waitFor(() =>
      expect(api.rejectOrder).toHaveBeenCalledWith('ord-2', TOKEN, {
        reason: 'still in use',
        resourceVersion: '41',
      }),
    );
    expect(
      await screen.findByText(/^Deletion rejected\. /),
    ).toBeInTheDocument();
  });
});
