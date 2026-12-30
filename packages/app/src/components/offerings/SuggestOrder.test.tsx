import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  MockConfigApi,
  renderInTestApp,
  TestApiProvider,
} from '@backstage/test-utils';
import { configApiRef } from '@backstage/core-plugin-api';
import { SecretsContextProvider } from '@backstage/plugin-scaffolder-react';
import { Stepper } from '@backstage/plugin-scaffolder-react/alpha';
import { oidcAuthApiRef } from '../../apis';
import {
  machineryOrderApiRef,
  OrderSuggestion,
} from '../../scaffolder/machineryOrder/api';
import { toMachineryOrderError } from '../../scaffolder/machineryOrder/errors';
import { MachineryOrderParameters } from '../../scaffolder/machineryOrder/MachineryOrderParameters';
import { SuggestOrder } from './SuggestOrder';

const SUGGESTION: OrderSuggestion = {
  template: 'vm',
  parameters: { name: 'web-1', size: 'large' },
  provenance: {
    name: { source: 'said', why: 'named web-1' },
    size: { source: 'assumed', why: 'dev needs large' },
  },
  missing: ['owner_team'],
  questions: ['A full VM or a micro VM?'],
  alternatives: ['micro-vm'],
  notCovered: ['for two weeks'],
};

const CONFIG = {
  machineryOrder: {
    zitadelProjectId: '123',
    suggest: { orderTemplate: 'default/order-from-catalog' },
  },
};

async function setup(
  options: { suggest?: jest.Mock; token?: string; config?: any } = {},
) {
  const suggest = options.suggest ?? jest.fn(async () => SUGGESTION);
  const getAccessToken = jest.fn(async () => options.token ?? 'token-1');
  await renderInTestApp(
    <TestApiProvider
      apis={[
        [configApiRef, new MockConfigApi(options.config ?? CONFIG)],
        [oidcAuthApiRef, { getAccessToken } as any],
        [machineryOrderApiRef, { suggest } as any],
      ]}
    >
      <SuggestOrder />
    </TestApiProvider>,
  );
  return { suggest };
}

async function ask(text: string) {
  await userEvent.type(await screen.findByLabelText('What do you need?'), text);
  await userEvent.click(screen.getByRole('button', { name: 'Suggest' }));
}

const formDataOf = (link: HTMLElement) => {
  const url = new URL(link.getAttribute('href')!, 'http://x');
  return {
    path: url.pathname,
    data: JSON.parse(url.searchParams.get('formData')!),
  };
};

describe('SuggestOrder', () => {
  it('shows the suggestion and opens the form with it', async () => {
    const { suggest } = await setup();
    await ask('  a VM named web-1 for two weeks ');
    const link = await screen.findByRole('button', { name: 'Open the form' });
    expect(suggest).toHaveBeenCalledWith(
      'a VM named web-1 for two weeks',
      'token-1',
    );
    expect(formDataOf(link)).toEqual({
      path: '/create/templates/default/order-from-catalog',
      data: {
        template: 'vm',
        params: { name: 'web-1', size: 'large' },
        reason: 'a VM named web-1 for two weeks',
      },
    });
    const region = screen.getByRole('region', { name: 'Suggestion' });
    expect(region).toHaveTextContent('name: web-1 (from your text)');
    expect(region).toHaveTextContent('size: large (assumed: dev needs large)');
    expect(region).toHaveTextContent('Still to fill in: owner_team');
    expect(region).toHaveTextContent('No field for: for two weeks');
    expect(region).toHaveTextContent('A full VM or a micro VM?');
    // The values belong to the suggested template only.
    expect(
      formDataOf(screen.getByRole('button', { name: 'Use micro-vm instead' }))
        .data,
    ).toEqual({
      template: 'micro-vm',
      reason: 'a VM named web-1 for two weeks',
    });
  });

  it('says so when no template fits, and links no form', async () => {
    await setup({
      suggest: jest.fn(async () => ({
        template: '',
        parameters: {},
        questions: ['Which resource do you need?'],
      })),
    });
    await ask('coffee');
    expect(
      await screen.findByText('No template fits this description.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Which resource do you need?')).toBeInTheDocument();
    expect(screen.queryByText('Open the form')).not.toBeInTheDocument();
  });

  it('keeps the reason within the limit of the form', async () => {
    await setup();
    const box = await screen.findByLabelText('What do you need?');
    await userEvent.click(box);
    await userEvent.paste('x'.repeat(900));
    await userEvent.click(screen.getByRole('button', { name: 'Suggest' }));
    const link = await screen.findByRole('button', { name: 'Open the form' });
    expect(formDataOf(link).data.reason).toHaveLength(500);
  });

  it.each([502, 503, 404, 500])(
    'offers the plain form on a %s',
    async status => {
      await setup({
        suggest: jest.fn(async () => {
          throw toMachineryOrderError(status, { error: 'dial tcp internal' });
        }),
      });
      await ask('a VM');
      expect(
        await screen.findByText(
          'No suggestion right now. Use the form directly.',
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Open the form' }),
      ).toHaveAttribute('href', '/create/templates/default/order-from-catalog');
      expect(screen.queryByText(/dial tcp/)).not.toBeInTheDocument();
    },
  );

  it('shows why the user may not order', async () => {
    await setup({
      suggest: jest.fn(async () => {
        throw toMachineryOrderError(403, { error: 'no template to order' });
      }),
    });
    await ask('a VM');
    expect(
      await screen.findByText('No template to order.'),
    ).toBeInTheDocument();
  });

  it('asks to sign in again after a 401, keeping the text', async () => {
    await setup({
      suggest: jest.fn(async () => {
        throw toMachineryOrderError(401, undefined);
      }),
    });
    await ask('a VM');
    expect(await screen.findByText('Sign in with ZITADEL')).toBeInTheDocument();
  });

  it('is not shown unless configured', async () => {
    await setup({ config: { machineryOrder: { zitadelProjectId: '123' } } });
    expect(screen.queryByText('Describe what you need')).toBeNull();
  });

  it('is not shown with an empty value (unset env var)', async () => {
    await setup({
      config: {
        machineryOrder: {
          zitadelProjectId: '123',
          suggest: { orderTemplate: '' },
        },
      },
    });
    expect(screen.queryByText('Describe what you need')).toBeNull();
  });
});

describe('the order form opened from a suggestion', () => {
  const template = (name: string) => ({
    metadata: { name, title: name },
    spec: {
      parameters: [
        {
          name: 'name',
          title: `Name of ${name}`,
          type: 'string',
          required: true,
        },
      ],
    },
  });

  const Form = () => (
    <Stepper
      manifest={{
        title: 'Order',
        steps: [
          {
            title: 'Order',
            schema: {
              type: 'object',
              properties: {
                template: { type: 'string', title: 'Template' },
                params: { type: 'object', 'ui:field': 'Params' },
              },
            },
          },
        ],
      }}
      extensions={[
        { name: 'Params', component: MachineryOrderParameters as any },
      ]}
      onCreate={jest.fn()}
    />
  );

  async function openForm(formData: unknown) {
    window.history.pushState(
      {},
      '',
      `/?formData=${encodeURIComponent(JSON.stringify(formData))}`,
    );
    return renderInTestApp(
      <TestApiProvider
        apis={[
          [configApiRef, new MockConfigApi(CONFIG)],
          [oidcAuthApiRef, { getAccessToken: async () => 'token-1' } as any],
          [
            machineryOrderApiRef,
            { getTemplate: async (n: string) => template(n) } as any,
          ],
        ]}
      >
        <SecretsContextProvider>
          <Form />
        </SecretsContextProvider>
      </TestApiProvider>,
    );
  }

  it('keeps the values after another template was open before', async () => {
    const first = await openForm({ template: 'db', params: { name: 'shop' } });
    await waitFor(() =>
      expect(screen.getByLabelText(/Name of db/)).toHaveValue('shop'),
    );
    first.unmount();

    // The click on "Open the form".
    const box = await setup();
    await ask('a VM named web-1');
    const link = await screen.findByRole('button', { name: 'Open the form' });
    const { data } = formDataOf(link);
    await userEvent.click(link);
    expect(box.suggest).toHaveBeenCalledTimes(1);
    document.body.innerHTML = '';

    await openForm(data);
    await waitFor(() =>
      expect(screen.getByLabelText(/Name of vm/)).toHaveValue('web-1'),
    );
  });
});
