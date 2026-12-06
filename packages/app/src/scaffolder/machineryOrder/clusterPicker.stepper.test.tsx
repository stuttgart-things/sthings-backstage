/**
 * The cluster field in the scaffolder's real form (Stepper of
 * plugin-scaffolder-react), with `required: [template, managementCluster]`
 * as the order-from-catalog template has it: a user without a picker and
 * no candidate cluster is refused with the service's reason, not stopped
 * by `required` first.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import {
  MockConfigApi,
  renderInTestApp,
  TestApiProvider,
} from '@backstage/test-utils';
import { configApiRef, identityApiRef } from '@backstage/core-plugin-api';
import { Stepper } from '@backstage/plugin-scaffolder-react/alpha';
import { MANAGEMENT_CLUSTER_PLACED_BY_SERVICE } from '@stuttgart-things/backstage-plugin-sthings-common';
import { oidcAuthApiRef } from '../../apis';
import { machineryOrderApiRef } from './api';
import { CatalogTemplate } from './effectiveSchema';
import {
  MachineryOrderClusterPicker,
  machineryOrderClusterValidation,
} from './MachineryOrderClusterPicker';

const REASON = 'no management cluster accepts VM for your roles';

function template(placement: CatalogTemplate['placement']): CatalogTemplate {
  return {
    metadata: { name: 'vm' },
    spec: { type: 'claim', source: 'oci://example', parameters: [] },
    managementClusters: [{ name: 'mc-a', ready: true }],
    placement,
  };
}

const manifest = {
  title: 'Order',
  steps: [
    {
      title: 'Template',
      schema: {
        type: 'object',
        required: ['template', 'managementCluster'],
        properties: {
          template: { type: 'string', title: 'Template' },
          managementCluster: {
            type: 'string',
            title: 'Management cluster',
            'ui:field': 'MachineryOrderClusterPicker',
          },
        },
      },
    },
  ],
};

async function renderStepper(t: CatalogTemplate) {
  const onCreate = jest.fn(async () => {});
  await renderInTestApp(
    <TestApiProvider
      apis={[
        [
          configApiRef,
          new MockConfigApi({ machineryOrder: { zitadelProjectId: '123' } }),
        ],
        [
          identityApiRef,
          {
            getBackstageIdentity: async () => ({
              type: 'user',
              userEntityRef: 'user:default/someone',
              ownershipEntityRefs: ['user:default/someone'],
            }),
          } as any,
        ],
        [oidcAuthApiRef, { getAccessToken: jest.fn(async () => 'token-1') }],
        [
          machineryOrderApiRef,
          {
            listTemplates: jest.fn(),
            getTemplate: jest.fn(async () => t),
            listManagementClusters: jest.fn(),
            getOrder: jest.fn(),
          },
        ],
      ]}
    >
      <Stepper
        manifest={manifest as any}
        extensions={[
          {
            name: 'MachineryOrderClusterPicker',
            component: MachineryOrderClusterPicker,
            validation: machineryOrderClusterValidation,
          },
        ]}
        initialState={{ template: 'vm' }}
        onCreate={onCreate}
      />
    </TestApiProvider>,
  );
  return { onCreate };
}

describe('MachineryOrderClusterPicker in the scaffolder form', () => {
  it("refuses the step with the service's reason when no cluster takes the order", async () => {
    await renderStepper(template({ reason: REASON }));
    expect(await screen.findByText(REASON)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(
      await screen.findByText(
        `No management cluster takes this order: ${REASON}`,
      ),
    ).toBeInTheDocument();
    // Still on the step: not stopped by `required`, refused by the field.
    expect(screen.queryByText(/is a required property/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Review' })).toBeInTheDocument();
  });

  it('goes on to the review with the placement', async () => {
    await renderStepper(
      template({ managementCluster: 'mc-a', reason: 'the only open cluster' }),
    );
    expect(await screen.findByText('mc-a')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    await waitFor(() =>
      expect(
        screen.getByText(MANAGEMENT_CLUSTER_PLACED_BY_SERVICE),
      ).toBeInTheDocument(),
    );
  });
});
