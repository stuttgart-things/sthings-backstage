/**
 * An offering's link into the order form with a picked template: the link as
 * catalog/offerings-labul.yaml has it, through the card's href into the
 * scaffolder's real form (Stepper of plugin-scaffolder-react) and the
 * template field.
 */
// The test reads the offering file itself; tests run in Node.
/* eslint-disable no-restricted-imports */
import { readFileSync } from 'fs';
import { resolve } from 'path';
/* eslint-enable no-restricted-imports */
import { screen, waitFor } from '@testing-library/react';
import {
  MockConfigApi,
  renderInTestApp,
  TestApiProvider,
} from '@backstage/test-utils';
import { configApiRef } from '@backstage/core-plugin-api';
import { Stepper } from '@backstage/plugin-scaffolder-react/alpha';
import { oidcAuthApiRef } from '../../apis';
import { machineryOrderApiRef } from '../../scaffolder/machineryOrder/api';
import {
  MachineryOrderTemplatePicker,
  machineryOrderTemplateValidation,
} from '../../scaffolder/machineryOrder/MachineryOrderTemplatePicker';
import { offeringHref } from './offerings';

const OFFERINGS = resolve(
  __dirname,
  '../../../../../catalog/offerings-labul.yaml',
);

function orderLink(): string {
  const url = /url: (portal:\S*formData=\S+)/.exec(
    readFileSync(OFFERINGS, 'utf8'),
  )?.[1];
  return offeringHref(url!);
}

const template = (name: string, title: string) => ({
  metadata: { name, title },
  spec: { type: 'claim', source: 'oci://example', parameters: [] },
});

async function openForm(templates: any[]) {
  window.history.pushState({}, '', orderLink());
  await renderInTestApp(
    <TestApiProvider
      apis={[
        [
          configApiRef,
          new MockConfigApi({ machineryOrder: { zitadelProjectId: '123' } }),
        ],
        [oidcAuthApiRef, { getAccessToken: jest.fn(async () => 'token-1') }],
        [
          machineryOrderApiRef,
          { listTemplates: jest.fn(async () => ({ items: templates })) } as any,
        ],
      ]}
    >
      <Stepper
        manifest={{
          title: 'Order',
          steps: [
            {
              title: 'Order',
              schema: {
                type: 'object',
                required: ['template'],
                properties: {
                  template: {
                    type: 'string',
                    title: 'Template',
                    'ui:field': 'MachineryOrderTemplatePicker',
                  },
                },
              },
            },
          ],
        }}
        extensions={[
          {
            name: 'MachineryOrderTemplatePicker',
            component: MachineryOrderTemplatePicker as any,
            validation: machineryOrderTemplateValidation as any,
          },
        ]}
        onCreate={jest.fn(async () => {})}
      />
    </TestApiProvider>,
  );
}

describe('the Micro-VM offering', () => {
  afterEach(() => window.history.pushState({}, '', '/'));

  it('opens the order form with micro-vm picked', async () => {
    expect(orderLink()).toMatch(
      /^\/create\/templates\/default\/order-from-catalog\?/,
    );
    await openForm([
      template('minio-bucket', 'Bucket'),
      template('micro-vm', 'Micro-VM'),
    ]);
    expect(
      await screen.findByRole('button', { name: /Micro-VM/ }),
    ).toBeInTheDocument();
  });

  it('picks nothing for a user who may not order it', async () => {
    await openForm([template('minio-bucket', 'Bucket')]);
    await waitFor(() =>
      expect(screen.getByLabelText(/Template/)).toBeInTheDocument(),
    );
    expect(screen.queryByText('Micro-VM')).not.toBeInTheDocument();
    expect(screen.queryByText('micro-vm')).not.toBeInTheDocument();
  });
});
