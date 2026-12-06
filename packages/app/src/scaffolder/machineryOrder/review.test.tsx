import { fireEvent, screen, waitFor } from '@testing-library/react';
import {
  MockConfigApi,
  renderInTestApp,
  TestApiProvider,
} from '@backstage/test-utils';
import { configApiRef } from '@backstage/core-plugin-api';
import { SecretsContextProvider } from '@backstage/plugin-scaffolder-react';
import { Stepper } from '@backstage/plugin-scaffolder-react/alpha';
import { MANAGEMENT_CLUSTER_PLACED_BY_SERVICE } from '@stuttgart-things/backstage-plugin-sthings-common';
import { oidcAuthApiRef } from '../../apis';
import { machineryOrderApiRef } from './api';
import { CatalogTemplate, TemplateParameter } from './effectiveSchema';
import {
  MachineryOrderParameters,
  machineryOrderParametersValidation,
} from './MachineryOrderParameters';
import { OrderReviewStep } from './OrderReviewStep';
import {
  forgetReviewSchemas,
  orderReviewState,
  rememberForReview,
  reviewRows,
} from './review';

const PARAMS: TemplateParameter[] = [
  { name: 'name', title: 'Name', type: 'string', required: true },
  {
    name: 'size',
    title: 'Size',
    type: 'string',
    enum: ['S', 'M', 'L'],
    default: 'M',
  },
  { name: 'replicas', title: 'Replicas', type: 'number', default: 2 },
  { name: 'backup', title: 'Backup', type: 'boolean', default: false },
  { name: 'note', title: 'Note', type: 'string' },
  { name: 'lab', title: 'Lab', type: 'string', default: 'lab-a', fixed: true },
  { name: 'secret_ns', type: 'string', default: 'vault', hidden: true },
  {
    name: 'dev_user',
    title: 'Developer user',
    type: 'string',
    default: 'dev',
    showWhen: { size: ['L'] },
  },
  { name: 'requested_by', title: 'Requested by', identity: 'user' },
  { name: 'owner', title: 'Ordered for', identity: 'owner' },
  { name: 'order_id', title: 'Order ID' },
  {
    name: 'management_cluster',
    title: 'Management cluster',
    default: 'mc-default',
  },
];

function template(parameters = PARAMS): CatalogTemplate {
  return {
    metadata: { name: 'bucket' },
    spec: { type: 'claim', source: 'oci://example', parameters },
    managementClusters: [{ name: 'mc-a', ready: true }],
    placement: { managementCluster: 'mc-placed' },
  };
}

const text = (rows: ReturnType<typeof reviewRows>) =>
  Object.fromEntries(rows.map(r => [r.label, r.text]));

afterEach(() => forgetReviewSchemas());

describe('reviewRows', () => {
  it('lists every parameter that takes effect, defaults marked', () => {
    const rows = reviewRows(PARAMS, { name: 'my-bucket' }, {});
    expect(text(rows)).toEqual({
      Name: 'my-bucket',
      Size: 'M (default)',
      Replicas: '2 (default)',
      Backup: 'false (default)',
      Note: 'Not set',
      Lab: 'lab-a (set by your role)',
      'Requested by': 'Set from your sign-in',
      'Ordered for': 'Yourself',
      'Order ID': 'Set when the order is placed',
      'Management cluster': 'mc-default (default)',
    });
    expect(rows.find(r => r.name === 'size')?.source).toBe('default');
    expect(rows.find(r => r.name === 'name')?.source).toBe('given');
  });

  it('shows given values unmarked, and what showWhen switches on', () => {
    const rows = reviewRows(
      PARAMS,
      {
        name: 'b',
        size: 'L',
        replicas: 3,
        backup: true,
        owner: 'group:default/a',
      },
      { managementCluster: 'mc-a' },
    );
    expect(text(rows)).toMatchObject({
      Size: 'L',
      Replicas: '3',
      Backup: 'true',
      'Developer user': 'dev (default)',
      'Ordered for': 'group:default/a',
      'Management cluster': 'mc-a',
    });
  });

  it('leaves out hidden and inactive parameters', () => {
    const names = reviewRows(PARAMS, {}, {}).map(r => r.name);
    expect(names).not.toContain('secret_ns');
    expect(names).not.toContain('dev_user');
  });

  it('copes with no value', () => {
    expect(reviewRows(PARAMS, undefined).length).toBeGreaterThan(0);
  });
});

describe('orderReviewState', () => {
  const steps = [
    {
      title: 'What',
      mergedSchema: {
        type: 'object',
        properties: {
          template: { type: 'string', title: 'Template' },
          name: { type: 'string', title: 'Name' },
          params: {
            type: 'object',
            title: 'Parameters',
            'ui:field': 'MachineryOrderParameters',
          },
        },
      },
    },
  ];
  const formData = {
    template: 'bucket',
    name: 'x',
    params: { name: 'my-bucket' },
  };

  it('leaves the form as it is while the schema is not known', () => {
    const out = orderReviewState(formData, steps);
    expect(out.formData).toBe(formData);
    expect(out.steps[0]).toBe(steps[0]);
  });

  it('replaces the field by one row per parameter, titled, without changing the input', () => {
    rememberForReview('bucket', template());
    const before = JSON.stringify({ formData, steps });
    const out = orderReviewState(formData, steps);
    expect(JSON.stringify({ formData, steps })).toBe(before);
    const params = out.formData.params as Record<string, string>;
    expect(params.size).toBe('M (default)');
    // The picked cluster is unknown; the placement cluster is not used
    // without the "placed by the service" marker.
    expect(params.management_cluster).toBe('mc-default (default)');
    const props = (out.steps[0].mergedSchema.properties as any).params
      .properties;
    expect(props.size.title).toBe('Size');
    // "Name" is a row of its own already: prefixed with the field title.
    expect(props.name.title).toBe('Parameters: Name');
  });

  it('uses the placement cluster when the service places the order', () => {
    rememberForReview('bucket', template());
    const out = orderReviewState(
      { ...formData, managementCluster: MANAGEMENT_CLUSTER_PLACED_BY_SERVICE },
      steps,
    );
    expect((out.formData.params as any).management_cluster).toBe('mc-placed');
  });
});

describe('OrderReviewStep in the scaffolder form', () => {
  const manifest = {
    title: 'Order',
    steps: [
      {
        title: 'Parameters',
        schema: {
          type: 'object',
          required: ['params'],
          properties: {
            template: { type: 'string', title: 'Template' },
            params: {
              type: 'object',
              title: 'Parameters',
              'ui:field': 'MachineryOrderParameters',
            },
          },
        },
      },
    ],
  };

  it('shows the defaults on the review and sends only what was filled in', async () => {
    const onCreate = jest.fn(async () => {});
    await renderInTestApp(
      <TestApiProvider
        apis={[
          [
            configApiRef,
            new MockConfigApi({ machineryOrder: { zitadelProjectId: '123' } }),
          ],
          [oidcAuthApiRef, { getAccessToken: jest.fn(async () => 't') }],
          [
            machineryOrderApiRef,
            {
              listTemplates: jest.fn(),
              getTemplate: jest.fn(async () =>
                template([PARAMS[0], PARAMS[1], PARAMS[2]]),
              ),
              listManagementClusters: jest.fn(),
              getOrder: jest.fn(),
            },
          ],
        ]}
      >
        <SecretsContextProvider>
          <Stepper
            manifest={manifest as any}
            extensions={[
              {
                name: 'MachineryOrderParameters',
                component: MachineryOrderParameters,
                validation: machineryOrderParametersValidation,
              },
            ]}
            initialState={{ template: 'bucket' }}
            onCreate={onCreate}
            components={{ ReviewStepComponent: OrderReviewStep }}
          />
        </SecretsContextProvider>
      </TestApiProvider>,
    );
    fireEvent.change(await screen.findByLabelText(/^Name/), {
      target: { value: 'my-bucket' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));

    expect(await screen.findByText('M (default)')).toBeInTheDocument();
    expect(screen.getByText('Size')).toBeInTheDocument();
    expect(screen.getByText('2 (default)')).toBeInTheDocument();
    expect(screen.getByText('my-bucket')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    // The order is what the field sent: no defaults written into it.
    expect(onCreate).toHaveBeenCalledWith({
      template: 'bucket',
      params: { name: 'my-bucket' },
    });
  });
});
