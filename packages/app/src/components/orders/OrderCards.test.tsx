import { fireEvent, screen, waitFor } from '@testing-library/react';
import {
  MockConfigApi,
  renderInTestApp,
  TestApiProvider,
} from '@backstage/test-utils';
import { configApiRef } from '@backstage/core-plugin-api';
import { EntityProvider } from '@backstage/plugin-catalog-react';
import { Entity } from '@backstage/catalog-model';
import { oidcAuthApiRef } from '../../apis';
import {
  MachineryOrder,
  MachineryOrderApi,
  machineryOrderApiRef,
  WatchOrderOptions,
} from '../../scaffolder/machineryOrder/api';
import { toMachineryOrderError } from '../../scaffolder/machineryOrder/errors';
import { EntityOrderCards, OrderCards, runText } from './OrderCards';

const TOKEN = 'zitadel-token';

function order(phase: string, status: any = {}): MachineryOrder {
  return {
    metadata: { name: 'ord-1' },
    spec: { template: 'minio-bucket' },
    status: {
      phase,
      placement: { managementCluster: 'mc-a' },
      history: [
        { phase: 'Ordered', time: '2026-12-01T10:00:00Z' },
        {
          phase: 'PROpen',
          time: '2026-12-01T10:01:00Z',
          message: 'pull request #7 opened',
        },
      ],
      ...status,
    },
  };
}

/** A watch that stays open until the card goes away. */
const openWatch = (onOpen?: (o: WatchOrderOptions) => void) =>
  jest.fn(
    (_id: string, _token: string, o: WatchOrderOptions) =>
      new Promise<void>(resolve => {
        o.onOpen?.();
        onOpen?.(o);
        o.signal.addEventListener('abort', () => resolve());
      }),
  );

async function render(
  api: Partial<MachineryOrderApi>,
  ui: JSX.Element = <OrderCards orderId="ord-1" />,
  machineryOrder: Record<string, string> = {},
) {
  const full: MachineryOrderApi = {
    suggest: jest.fn(),
    listTemplates: jest.fn(),
    getTemplate: jest.fn(),
    listManagementClusters: jest.fn(),
    getOrder: jest.fn(),
    getOrderUsage: jest.fn(async () => {
      throw toMachineryOrderError(404, { error: 'no usage text' });
    }),
    watchOrder: openWatch(),
    listOrders: jest.fn(async () => ({ items: [] })),
    watchOrders: jest.fn(),
    approveOrder: jest.fn(),
    rejectOrder: jest.fn(),
    cancelOrder: jest.fn(),
    dismissOrder: jest.fn(),
    extendOrder: jest.fn(),
    teardownOrder: jest.fn(),
    changeOrder: jest.fn(),
    ...api,
  };
  return {
    api: full,
    ...(await renderInTestApp(
      <TestApiProvider
        apis={[
          [
            configApiRef,
            new MockConfigApi({
              machineryOrder: { zitadelProjectId: '123', ...machineryOrder },
            }),
          ],
          [oidcAuthApiRef, { getAccessToken: async () => TOKEN } as any],
          [machineryOrderApiRef, full],
        ]}
      >
        {ui}
      </TestApiProvider>,
    )),
  };
}

describe('OrderCards', () => {
  it('says who the order waits on, with the pull request and the timeline', async () => {
    const pr = {
      number: 7,
      url: 'https://github.com/o/r/pull/7',
      state: 'open',
    };
    const { api } = await render({
      getOrder: jest.fn(async () =>
        order('PROpen', { delivery: { pullRequest: pr } }),
      ),
    });
    expect(await screen.findByText('Waiting for approval')).toBeInTheDocument();
    expect(
      screen.getByText(/platform team to approve and merge/),
    ).toBeInTheDocument();
    expect(screen.getByText('pull request').closest('a')).toHaveAttribute(
      'href',
      pr.url,
    );
    expect(screen.getByText('#7 (open)').closest('a')).toHaveAttribute(
      'href',
      pr.url,
    );
    expect(screen.getByText('pull request #7 opened')).toBeInTheDocument();
    expect(await screen.findByText('Updates live')).toBeInTheDocument();
    expect(screen.queryByText('How to use')).not.toBeInTheDocument();
    expect(api.getOrder).toHaveBeenCalledWith('ord-1', TOKEN);
    expect(api.getOrderUsage).not.toHaveBeenCalled();
  });

  describe('approve hint', () => {
    const hint = /You can approve .* yourself/;
    const approvable = (...names: string[]) =>
      jest.fn(async () => ({
        items: names.map(name => ({ metadata: { name } })),
      }));

    it('tells a user who may approve the order, with the link', async () => {
      const { api } = await render({
        getOrder: jest.fn(async () => order('PROpen')),
        listOrders: approvable('ord-2', 'ord-1'),
      });
      expect(
        await screen.findByText('You can approve this order yourself.'),
      ).toBeInTheDocument();
      expect(
        screen.getByText('Review and approve').closest('a'),
      ).toHaveAttribute('href', '/approvals?order=ord-1');
      expect(api.listOrders).toHaveBeenCalledWith(TOKEN, { approvable: true });
    });

    it.each([
      ['TeardownPROpen', 'the removal of this order'],
      ['ChangePROpen', 'the change of this order'],
    ])('names what waits in %s', async (phase, what) => {
      await render({
        getOrder: jest.fn(async () => order(phase)),
        listOrders: approvable('ord-1'),
      });
      expect(
        await screen.findByText(`You can approve ${what} yourself.`),
      ).toBeInTheDocument();
    });

    it('is not there for a user who may not approve, or after an error', async () => {
      for (const listOrders of [
        approvable('ord-2'),
        jest.fn(async () => {
          throw toMachineryOrderError(503, undefined);
        }),
      ]) {
        const { unmount } = await render({
          getOrder: jest.fn(async () => order('PROpen')),
          listOrders,
        });
        await screen.findByText('Waiting for approval');
        await waitFor(() => expect(listOrders).toHaveBeenCalled());
        expect(screen.queryByText(hint)).not.toBeInTheDocument();
        unmount();
      }
    });

    it('is not asked for once the order is decided or needs no approval', async () => {
      const decided: MachineryOrder = {
        ...order('PROpen'),
        spec: {
          template: 'minio-bucket',
          decision: { decision: 'Approved', by: 'user:default/jane' } as any,
        },
      };
      for (const o of [decided, order('Building')]) {
        const { api, unmount } = await render({
          getOrder: jest.fn(async () => o),
          listOrders: approvable('ord-1'),
        });
        await screen.findByText('Updates live');
        expect(api.listOrders).not.toHaveBeenCalled();
        expect(screen.queryByText(hint)).not.toBeInTheDocument();
        unmount();
      }
    });

    it('goes away when the order is approved', async () => {
      await render({
        getOrder: jest.fn(async () => order('PROpen')),
        listOrders: approvable('ord-1'),
        watchOrder: openWatch(o =>
          setTimeout(
            () => o.onEvent({ type: 'MODIFIED', order: order('Merged') }),
            300,
          ),
        ),
      });
      expect(await screen.findByText(hint)).toBeInTheDocument();
      expect(
        await screen.findByText('Approved, rolling out'),
      ).toBeInTheDocument();
      expect(screen.queryByText(hint)).not.toBeInTheDocument();
    });
  });

  it('follows the order through the watch', async () => {
    await render({
      getOrder: jest.fn(async () => order('Merged')),
      watchOrder: openWatch(o =>
        setTimeout(
          () =>
            o.onEvent({
              type: 'MODIFIED',
              order: order('Building', {
                live: { found: true, ready: false, statusMessage: 'Creating' },
              }),
            }),
          10,
        ),
      ),
    });
    expect(await screen.findByText('Being provisioned')).toBeInTheDocument();
    expect(screen.getByText('Not ready: Creating')).toBeInTheDocument();
  });

  it('says "Ready" without repeating it, and names nobody to wait on (#396)', async () => {
    await render({
      getOrder: jest.fn(async () =>
        order('Ready', { live: { ready: true, statusMessage: 'Ready' } }),
      ),
    });
    await screen.findByText('Order status');
    expect(
      await screen.findByText('Ready', { selector: '.MuiChip-label' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Live').closest('tr')).toHaveTextContent(
      /^LiveReady$/,
    );
    expect(screen.queryByText(/Waiting on/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Nobody/)).not.toBeInTheDocument();
  });

  it('puts the actions in one row (#396)', async () => {
    const ready = order('Ready');
    ready.spec = {
      ...ready.spec,
      lifetime: { requested: '24h0m0s', expiresAt: '2099-01-01T00:00:00Z' },
    };
    await render({ getOrder: jest.fn(async () => ready) });
    const change = await screen.findByRole('button', { name: 'Change' });
    expect(
      Array.from(change.parentElement!.children).map(c => c.textContent),
    ).toEqual(['Change', 'Extend', 'Tear down']);
  });

  it('links pull requests in the timeline by number (#396)', async () => {
    const url = 'https://github.com/o/r/pull/5982';
    await render({
      getOrder: jest.fn(async () =>
        order('Ready', {
          history: [
            {
              phase: 'PROpen',
              time: '2026-12-01T10:01:00Z',
              message: `open pull request ${url}; a human merges`,
            },
          ],
        }),
      ),
    });
    const link = (await screen.findByText('#5982')).closest('a');
    expect(link).toHaveAttribute('href', url);
    expect(link!.closest('li')).toHaveTextContent(
      /open pull request #5982.*; a human merges$/,
    );
  });

  it('polls when the watch cannot be opened', async () => {
    await render({
      getOrder: jest.fn(async () => order('Applied')),
      watchOrder: jest.fn(async () => {
        throw toMachineryOrderError(502, undefined);
      }),
    });
    expect(
      await screen.findByText(/refreshing every 15 seconds/),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Flux on mc-a: it applies the merged order'),
    ).toBeInTheDocument();
  });

  it('shows the failure and the next step', async () => {
    await render({
      getOrder: jest.fn(async () =>
        order('Failed', { message: 'the name is taken' }),
      ),
    });
    expect(await screen.findByText('the name is taken')).toBeInTheDocument();
    expect(screen.getByText(/Contact the platform team/)).toBeInTheDocument();
  });

  it('links the order in the order service UI only with uiUrl (#368)', async () => {
    await render(
      { getOrder: jest.fn(async () => order('PROpen')) },
      undefined,
      { uiUrl: 'https://orders.example/' },
    );
    expect(
      (await screen.findByText('Open in the order service')).closest('a'),
    ).toHaveAttribute('href', 'https://orders.example/ui/orders/ord-1');
    // PROpen: nothing to dismiss.
    expect(screen.queryByText('Dismiss')).not.toBeInTheDocument();
  });

  it('has no order service link without uiUrl', async () => {
    await render({ getOrder: jest.fn(async () => order('PROpen')) });
    expect(await screen.findByText('Waiting for approval')).toBeInTheDocument();
    expect(
      screen.queryByText('Open in the order service'),
    ).not.toBeInTheDocument();
  });

  it('dismisses a failed order after a confirmation (#368)', async () => {
    const failed = order('Failed', { message: 'the name is taken' });
    failed.metadata.resourceVersion = '41';
    const dismissed = order('Dismissed');
    const { api } = await render({
      getOrder: jest.fn(async () => failed),
      dismissOrder: jest.fn(async () => dismissed),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
    expect(api.dismissOrder).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Dismiss order' }),
    );
    await waitFor(() =>
      expect(api.dismissOrder).toHaveBeenCalledWith('ord-1', TOKEN, {
        resourceVersion: '41',
      }),
    );
    expect(await screen.findByText('Closed')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Dismiss' }),
    ).not.toBeInTheDocument();
  });

  it('cancels a waiting order after a confirmation', async () => {
    const waiting = order('WaitingForCapacity', {
      capacity: {
        pool: 'kata-labul',
        position: 1,
        reason: 'needs memory 8Gi (2Gi free)',
        deadline: '2026-12-31T20:14:44Z',
      },
    });
    waiting.metadata.resourceVersion = '41';
    waiting.spec = {
      ...waiting.spec,
      lifetime: { requested: '48h0m0s', expiresAt: '2027-01-01T20:14:44Z' },
    };
    const asked = {
      ...waiting,
      spec: { ...waiting.spec, cancel: true },
    };
    const { api } = await render({
      getOrder: jest.fn(async () => waiting),
      cancelOrder: jest.fn(async () => asked),
    });
    expect(await screen.findByText('Waiting for capacity')).toBeInTheDocument();
    expect(screen.getByText(/needs memory 8Gi/)).toBeInTheDocument();
    expect(screen.getByText(/then it is cancelled/)).toBeInTheDocument();
    expect(screen.getByText(/starts after the wait/)).toBeInTheDocument();
    expect(screen.queryByText('Expires')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }));
    expect(await screen.findByText(/^Nothing is built/)).toBeInTheDocument();
    expect(api.cancelOrder).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }));
    await waitFor(() =>
      expect(api.cancelOrder).toHaveBeenCalledWith('ord-1', TOKEN, {
        resourceVersion: '41',
      }),
    );
    expect(await screen.findByText(/Cancel requested/)).toBeInTheDocument();
  });

  it("shows the service's refusal of a cancel", async () => {
    await render({
      getOrder: jest.fn(async () => order('PROpen')),
      cancelOrder: jest.fn(async () => {
        throw toMachineryOrderError(409, { error: 'the order is merged' });
      }),
    });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Cancel order' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Cancel order' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The order is merged.',
    );
  });

  it('has no cancel for a Ready order', async () => {
    await render({ getOrder: jest.fn(async () => order('Ready')) });
    expect((await screen.findAllByText('Ready')).length).toBeGreaterThan(0);
    expect(
      screen.queryByRole('button', { name: 'Cancel order' }),
    ).not.toBeInTheDocument();
  });

  it('shows the lifetime and extends it (machinery-order-service#30)', async () => {
    const ready = order('Ready');
    ready.metadata.resourceVersion = '7';
    const expiresAt = new Date(
      Date.now() + 3 * 24 * 3600 * 1000 + 60000,
    ).toISOString();
    ready.spec = {
      ...ready.spec,
      lifetime: {
        requested: '168h0m0s',
        source: 'default',
        expiresAt,
        limit: '2027-01-18T10:00:00Z',
      },
    };
    ready.status = { ...ready.status, expiresAt };
    const extended = order('Ready');
    const { api } = await render({
      getOrder: jest.fn(async () => ready),
      extendOrder: jest.fn(async () => extended),
    });
    expect(
      await screen.findByText(/7d \(the cluster's default\), extendable until/),
    ).toBeInTheDocument();
    expect(screen.getByText(/\(in 3d\)/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Extend' }));
    fireEvent.change(screen.getByLabelText('Lifetime (e.g. 7d, 36h)'), {
      target: { value: ' 10d ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Extend order' }));
    await waitFor(() =>
      expect(api.extendOrder).toHaveBeenCalledWith('ord-1', TOKEN, {
        lifetime: '10d',
        resourceVersion: '7',
      }),
    );
  });

  it('changes a Ready order: only the changed values are sent (MOS#67)', async () => {
    const ready = order('Ready');
    ready.metadata.resourceVersion = '9';
    ready.spec = {
      template: 'vm',
      parameters: { name: 'web', size: 'small' },
      rendered: { parameters: { name: 'web', size: 'small', cpu: 2 } },
      revisions: [
        {
          attempt: 1,
          rendered: { parameters: { name: 'web', size: 'medium', cpu: 2 } },
        },
      ],
      change: { attempt: 1, parameters: { size: 'medium' } },
    };
    ready.status = {
      ...ready.status,
      revision: 1,
      change: { attempt: 1, outcome: 'Changed' },
    };
    const { api } = await render({
      getOrder: jest.fn(async () => ready),
      getTemplate: jest.fn(async () => ({
        metadata: { name: 'vm' },
        spec: {
          type: 'vm',
          source: 'x',
          parameters: [
            { name: 'name', type: 'string' },
            {
              name: 'size',
              type: 'string',
              enum: ['small', 'medium', 'large'],
              changeable: true,
            },
            { name: 'cpu', type: 'number', changeable: true },
            { name: 'lab', type: 'string', changeable: true, fixed: true },
          ],
        },
        managementClusters: [],
      })),
      changeOrder: jest.fn(async () => {
        const o = order('Ready');
        o.spec = {
          template: 'vm',
          change: { attempt: 2, parameters: { cpu: 4 } },
        };
        return o;
      }),
    });
    expect(
      await screen.findByText('size = medium (changed)'),
    ).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
    expect(await screen.findByText('Now: medium')).toBeInTheDocument();
    expect(screen.queryByLabelText('lab')).not.toBeInTheDocument();
    const submit = screen.getByRole('button', { name: 'Change order' });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('cpu'), { target: { value: '4' } });
    fireEvent.change(
      screen.getByLabelText('Reason (shown in the pull request)'),
      { target: { value: ' build jobs ' } },
    );
    fireEvent.click(submit);
    await waitFor(() =>
      expect(api.changeOrder).toHaveBeenCalledWith('ord-1', TOKEN, {
        parameters: { cpu: 4 },
        reason: 'build jobs',
        resourceVersion: '9',
      }),
    );
    expect(
      await screen.findByText(/Change requested \(cpu: 2 → 4\)/),
    ).toBeInTheDocument();
  });

  it('asks when a VM resize reaches the guest (resize run, ADR 0009)', async () => {
    const ready = order('Ready', {
      xrRef: { kind: 'NativeProxmoxVM', name: 'web-vm' },
      revision: 1,
      change: { attempt: 1, outcome: 'Changed', run: 'x/resize-web-vm.yaml' },
    });
    ready.metadata.resourceVersion = '9';
    ready.spec = {
      template: 'vm',
      rendered: { parameters: { name: 'web', cpu: 2 } },
      change: {
        attempt: 1,
        parameters: { cpu: 2 },
        run: {
          reboot: 'evening',
          notBefore: '2026-12-21T18:00:00Z',
          expires: '2026-12-21T21:00:00Z',
        },
      },
    };
    const { api } = await render({
      getOrder: jest.fn(async () => ready),
      getTemplate: jest.fn(async () => ({
        metadata: { name: 'vm' },
        spec: {
          type: 'vm',
          source: 'x',
          parameters: [{ name: 'cpu', type: 'number', changeable: true }],
        },
        managementClusters: [],
      })),
      changeOrder: jest.fn(async () => order('ChangePROpen')),
    });
    expect(
      await screen.findByText(/^evening, .* \(x\/resize-web-vm\.yaml\)$/),
    ).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
    fireEvent.change(await screen.findByLabelText('cpu'), {
      target: { value: '4' },
    });
    expect(
      screen.getByLabelText('When should a new size reach the VM?'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Change order' }));
    await waitFor(() =>
      expect(api.changeOrder).toHaveBeenCalledWith('ord-1', TOKEN, {
        parameters: { cpu: 4 },
        resourceVersion: '9',
        reboot: 'evening',
      }),
    );
  });

  it('describes a change without a resize run', () => {
    expect(runText({ reboot: 'none' })).toBe(
      'none: restart the VM and grow its filesystems yourself',
    );
    expect(
      runText(
        { reboot: 'now', notBefore: 'a', expires: 'b' },
        { runNote: 'reboot none was asked for' },
      ),
    ).toBe('none: reboot none was asked for');
    expect(runText(undefined)).toBeUndefined();
    const window = { reboot: 'evening', notBefore: 'a', expires: 'b' } as const;
    expect(runText(window, { outcome: 'Withdrawn' })).toBe(
      'none: change withdrawn',
    );
    expect(runText(window, { outcome: 'Failed' })).toBe('none: change failed');
  });

  it('offers no change while a change runs or outside Ready', async () => {
    const running = order('ChangePROpen', {
      change: {
        attempt: 2,
        delivery: { pullRequest: { number: 12, url: 'https://x/pr/12' } },
      },
    });
    running.spec = {
      template: 'vm',
      change: { attempt: 2, parameters: { size: 'large' } },
    };
    await render({ getOrder: jest.fn(async () => running) });
    expect(
      await screen.findByText('Change waiting for approval'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Change' }),
    ).not.toBeInTheDocument();
  });

  it('offers no extension without a lifetime or during a human teardown', async () => {
    const td = order('TeardownPROpen');
    td.spec = {
      ...td.spec,
      lifetime: { requested: '24h0m0s', expiresAt: '2030-01-01T00:00:00Z' },
      teardown: { attempt: 1, requestedBy: 'user:default/dev' },
    };
    await render({ getOrder: jest.fn(async () => td) });
    await screen.findByText('Timeline');
    expect(
      screen.queryByRole('button', { name: 'Extend' }),
    ).not.toBeInTheDocument();
  });

  it('asks for a teardown after a confirmation', async () => {
    const ready = order('Ready', {
      xrRef: { kind: 'MicroVM', name: 'probe' },
    });
    ready.metadata.resourceVersion = '5';
    const { api } = await render({
      getOrder: jest.fn(async () => ready),
      // As the service answers: asked for, the phase has not moved yet.
      teardownOrder: jest.fn(async () => {
        const o = order('Ready');
        o.spec = { ...o.spec, teardown: { attempt: 1 } };
        return o;
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Tear down' }));
    expect(
      await screen.findByText(/the removal of MicroVM probe/),
    ).toBeInTheDocument();
    expect(api.teardownOrder).not.toHaveBeenCalled();
    fireEvent.change(
      screen.getByLabelText('Reason (shown in the pull request)'),
      { target: { value: ' test done ' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Tear down order' }));
    await waitFor(() =>
      expect(api.teardownOrder).toHaveBeenCalledWith('ord-1', TOKEN, {
        reason: 'test done',
        resourceVersion: '5',
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Removal requested',
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Tear down' }),
      ).not.toBeInTheDocument(),
    );
  });

  it("shows the service's refusal of a teardown", async () => {
    await render({
      getOrder: jest.fn(async () => order('Ready')),
      teardownOrder: jest.fn(async () => {
        throw toMachineryOrderError(409, {
          error: 'a change of the order is running',
        });
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Tear down' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Tear down order' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /a change of the order is running/i,
    );
  });

  it("shows the service's refusal of a dismiss (#368)", async () => {
    await render({
      getOrder: jest.fn(async () => order('Cancelled')),
      dismissOrder: jest.fn(async () => {
        throw toMachineryOrderError(409, {
          error: 'pull request #7 is still open',
        });
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Dismiss order' }),
    );
    // The service's words, as errors.ts formats them.
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /pull request #7 is still open/i,
    );
  });

  it('shows "How to use" for a Ready order, with raw HTML as text', async () => {
    const { api } = await render({
      getOrder: jest.fn(async () =>
        order('Ready', { usage: { renderedAt: '2026-12-01T11:00:00Z' } }),
      ),
      getOrderUsage: jest.fn(async () => ({
        text: 'joined',
        parts: [
          {
            kind: 'template',
            audience: 'user',
            title: 'Bucket',
            text: 'Run **mc ls** <img src=x onerror="alert(1)">',
          },
        ],
      })),
    });
    expect(await screen.findByText('How to use')).toBeInTheDocument();
    expect(await screen.findByText('mc ls')).toBeInTheDocument();
    expect(screen.getByText('Bucket')).toBeInTheDocument();
    // The HTML is text, not an element.
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect(screen.getByText(/<img src=x/)).toBeInTheDocument();
    expect(api.getOrderUsage).toHaveBeenCalledWith('ord-1', TOKEN);
  });

  it('shows no "How to use" for a Ready order without usage text', async () => {
    await render({ getOrder: jest.fn(async () => order('Ready')) });
    expect(await screen.findByText('Order status')).toBeInTheDocument();
    expect(
      await screen.findByText('Ready', { selector: 'h6' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('How to use')).not.toBeInTheDocument();
  });

  it.each([403, 404])(
    'renders nothing on an entity page for a %s',
    async status => {
      const entity: Entity = {
        apiVersion: 'backstage.io/v1alpha1',
        kind: 'Resource',
        metadata: {
          name: 'biff-vm-order',
          annotations: { 'stuttgart-things.com/order-id': 'ord-1' },
        },
        spec: { type: 'machinery-order' },
      };
      const getOrder = jest.fn(async () => {
        throw toMachineryOrderError(status, { error: 'order not found' });
      });
      await render(
        { getOrder },
        <EntityProvider entity={entity}>
          <div data-testid="cards">
            <EntityOrderCards />
          </div>
        </EntityProvider>,
      );
      await waitFor(() => expect(getOrder).toHaveBeenCalled());
      await waitFor(() =>
        expect(screen.getByTestId('cards')).toBeEmptyDOMElement(),
      );
    },
  );

  it('says so on the order page for an order the user may not see', async () => {
    await render({
      getOrder: jest.fn(async () => {
        throw toMachineryOrderError(404, { error: 'order not found' });
      }),
    });
    expect(
      await screen.findByText('No order ord-1 that you may see.'),
    ).toBeInTheDocument();
  });
});
