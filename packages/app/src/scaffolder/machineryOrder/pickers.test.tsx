import { ComponentType } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MockConfigApi, TestApiProvider } from '@backstage/test-utils';
import { configApiRef } from '@backstage/core-plugin-api';
import { oidcAuthApiRef } from '../../apis';
import { machineryOrderApiRef, MachineryOrderApi } from './api';
import { CatalogTemplate } from './effectiveSchema';
import { toMachineryOrderError } from './errors';
import {
  MachineryOrderTemplatePicker,
  machineryOrderTemplateValidation,
  offeredTemplates,
} from './MachineryOrderTemplatePicker';
import {
  clusterUnavailable,
  MachineryOrderClusterPicker,
  machineryOrderClusterValidation,
} from './MachineryOrderClusterPicker';

function template(
  name: string,
  extra: Partial<CatalogTemplate['metadata']> = {},
  managementClusters: CatalogTemplate['managementClusters'] = [],
): CatalogTemplate {
  return {
    metadata: { name, ...extra },
    spec: { type: 'claim', source: 'oci://example', parameters: [] },
    managementClusters,
  };
}

const VM = template(
  'vm',
  { title: 'Virtual machine', description: 'A VM', tags: ['vm'] },
  [
    { name: 'mc-a', ready: true },
    { name: 'mc-b', ready: false, readyMessage: 'health check failed' },
  ],
);
const DB = template('db', { tags: ['database'] });

function api(overrides: Partial<MachineryOrderApi> = {}) {
  return {
    listTemplates: jest.fn(async () => ({
      kind: 'TemplateList',
      items: [VM, DB],
    })),
    getTemplate: jest.fn(async (name: string) => (name === 'vm' ? VM : DB)),
    listManagementClusters: jest.fn(),
    getOrder: jest.fn(),
    ...overrides,
  };
}

interface Setup {
  projectId?: string;
  token?: jest.Mock;
  orderApi?: ReturnType<typeof api>;
  props?: Record<string, unknown>;
}

function renderField(Field: ComponentType<any>, setup: Setup = {}) {
  const getAccessToken = setup.token ?? jest.fn(async () => 'token-1');
  const orderApi = setup.orderApi ?? api();
  const onChange = jest.fn();
  const config = new MockConfigApi(
    'projectId' in setup && setup.projectId === undefined
      ? {}
      : { machineryOrder: { zitadelProjectId: setup.projectId ?? '123' } },
  );
  const props = {
    onChange,
    idSchema: { $id: 'root_field' },
    schema: {},
    uiSchema: {},
    rawErrors: [],
    ...setup.props,
  };
  const view = render(
    <TestApiProvider
      apis={[
        [configApiRef, config],
        [oidcAuthApiRef, { getAccessToken } as any],
        [machineryOrderApiRef, orderApi],
      ]}
    >
      <Field {...props} />
    </TestApiProvider>,
  );
  return { ...view, getAccessToken, orderApi, onChange, props };
}

/** Opens the MUI select of the field. */
function openSelect() {
  fireEvent.mouseDown(screen.getByRole('button'));
}

describe('offeredTemplates', () => {
  it('offers all without tags, else those with one of them', () => {
    expect(offeredTemplates([VM, DB])).toEqual([VM, DB]);
    expect(offeredTemplates([VM, DB], 'database, other')).toEqual([DB]);
    expect(offeredTemplates([VM, DB], ['vm'])).toEqual([VM]);
  });
});

describe('validation', () => {
  it.each([
    [machineryOrderTemplateValidation, 'Select a template.'],
    [machineryOrderClusterValidation, 'Select a management cluster.'],
  ])('requires a value', async (validate, message) => {
    const addError = jest.fn();
    const ctx = {} as any;
    await validate('', { addError } as any, ctx);
    await validate(undefined as any, { addError } as any, ctx);
    expect(addError).toHaveBeenCalledTimes(2);
    expect(addError).toHaveBeenCalledWith(message);
    addError.mockClear();
    await validate('vm', { addError } as any, ctx);
    expect(addError).not.toHaveBeenCalled();
  });
});

describe('MachineryOrderTemplatePicker', () => {
  it('says so when ordering is not configured', async () => {
    const { getAccessToken, orderApi } = renderField(
      MachineryOrderTemplatePicker,
      { projectId: undefined },
    );
    expect(
      await screen.findByText('Ordering is not configured in this instance.'),
    ).toBeInTheDocument();
    expect(getAccessToken).not.toHaveBeenCalled();
    expect(orderApi.listTemplates).not.toHaveBeenCalled();
  });

  it('offers sign-in when signed out, and signs in on click', async () => {
    const token = jest.fn(async (_scopes: string[], opts: any) =>
      opts?.instantPopup ? 'token-1' : '',
    );
    const { orderApi } = renderField(MachineryOrderTemplatePicker, { token });
    const button = await screen.findByRole('button', {
      name: 'Sign in with ZITADEL',
    });
    expect(orderApi.listTemplates).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() =>
      expect(orderApi.listTemplates).toHaveBeenCalledWith('token-1'),
    );
  });

  it('lists the templates with title and description', async () => {
    const { onChange } = renderField(MachineryOrderTemplatePicker);
    await waitFor(() => expect(screen.getByRole('button')).toBeEnabled());
    expect(screen.queryByText('Sign in with ZITADEL')).not.toBeInTheDocument();
    openSelect();
    expect(await screen.findByText('Virtual machine')).toBeInTheDocument();
    expect(screen.getByText('A VM')).toBeInTheDocument();
    fireEvent.click(screen.getByText('db'));
    expect(onChange).toHaveBeenCalledWith('db');
  });

  it('offers sign-in after a 401, without asking again', async () => {
    const orderApi = api({
      listTemplates: jest.fn(async () => {
        throw toMachineryOrderError(401, undefined);
      }),
    });
    const { getAccessToken } = renderField(MachineryOrderTemplatePicker, {
      orderApi,
    });
    expect(
      await screen.findByText(
        'Your sign-in has expired. Sign in again to continue.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Sign in with ZITADEL' }),
    ).toBeEnabled();
    // Give a loop the chance to show itself.
    await new Promise(r => setTimeout(r, 50));
    expect(orderApi.listTemplates).toHaveBeenCalledTimes(1);
    expect(getAccessToken).toHaveBeenCalledTimes(1);
  });

  it('offers retry when the service is unreachable', async () => {
    const listTemplates = jest
      .fn()
      .mockRejectedValueOnce(toMachineryOrderError(502, undefined))
      .mockResolvedValue({ kind: 'TemplateList', items: [VM] });
    renderField(MachineryOrderTemplatePicker, {
      orderApi: api({ listTemplates }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(listTemplates).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Retry' }),
      ).not.toBeInTheDocument(),
    );
  });

  it('drops a value the catalog does not offer', async () => {
    const { onChange } = renderField(MachineryOrderTemplatePicker, {
      props: { formData: 'gone' },
    });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(undefined));
  });
});

describe('MachineryOrderClusterPicker', () => {
  it('explains why a cluster is not available', () => {
    expect(clusterUnavailable({ name: 'a', ready: true })).toBeUndefined();
    expect(clusterUnavailable({ name: 'a', ready: false })).toBe('Not ready');
    expect(
      clusterUnavailable({ name: 'a', ready: false, readyMessage: 'x' }),
    ).toBe('Not ready: x');
  });

  it('waits for a template', async () => {
    const { orderApi } = renderField(MachineryOrderClusterPicker, {
      props: { formContext: { formData: {} } },
    });
    expect(
      await screen.findByText('Select a template first.'),
    ).toBeInTheDocument();
    expect(orderApi.getTemplate).not.toHaveBeenCalled();
  });

  it("lists the template's clusters, a non-ready one disabled", async () => {
    const { orderApi, onChange } = renderField(MachineryOrderClusterPicker, {
      props: { formContext: { formData: { template: 'vm' } } },
    });
    await waitFor(() => expect(screen.getByRole('button')).toBeEnabled());
    expect(orderApi.getTemplate).toHaveBeenCalledWith('vm', 'token-1');
    openSelect();
    const ready = await screen.findByRole('option', { name: 'mc-a' });
    const notReady = screen.getByRole('option', {
      name: 'mc-b Not ready: health check failed',
    });
    expect(ready).not.toHaveAttribute('aria-disabled', 'true');
    expect(notReady).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(ready);
    expect(onChange).toHaveBeenCalledWith('mc-a');
  });

  it('reads the template from the field named in ui:options', async () => {
    const { orderApi } = renderField(MachineryOrderClusterPicker, {
      props: {
        formContext: { formData: { catalogTemplate: 'db' } },
        uiSchema: { 'ui:options': { templateField: 'catalogTemplate' } },
      },
    });
    expect(
      await screen.findByText(
        'No management cluster takes orders of this template.',
      ),
    ).toBeInTheDocument();
    expect(orderApi.getTemplate).toHaveBeenCalledWith('db', 'token-1');
  });

  it('drops a cluster that is not ready', async () => {
    const { onChange } = renderField(MachineryOrderClusterPicker, {
      props: {
        formData: 'mc-b',
        formContext: { formData: { template: 'vm' } },
      },
    });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(undefined));
  });

  it('offers sign-in after a 401, without asking again', async () => {
    const orderApi = api({
      getTemplate: jest.fn(async () => {
        throw toMachineryOrderError(401, undefined);
      }),
    });
    renderField(MachineryOrderClusterPicker, {
      orderApi,
      props: { formContext: { formData: { template: 'vm' } } },
    });
    expect(
      await screen.findByRole('button', { name: 'Sign in with ZITADEL' }),
    ).toBeEnabled();
    await new Promise(r => setTimeout(r, 50));
    expect(orderApi.getTemplate).toHaveBeenCalledTimes(1);
  });
});
