import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

const openWatch = () =>
  jest.fn(
    (_token: string, o: WatchOrderOptions) =>
      new Promise<void>(resolve => {
        o.onOpen?.();
        o.signal.addEventListener('abort', () => resolve());
      }),
  );

async function render(api: Partial<MachineryOrderApi>, path = '/approvals') {
  const full: MachineryOrderApi = {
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
    dismissOrder: jest.fn(),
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
      <ApprovalsPage />
    </TestApiProvider>,
    { routeEntries: [path] },
  );
  return full;
}

describe('ApprovalsPage', () => {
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
});
