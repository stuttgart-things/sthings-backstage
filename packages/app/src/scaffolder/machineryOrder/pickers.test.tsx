import { ComponentType } from 'react';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { MockConfigApi, TestApiProvider } from '@backstage/test-utils';
import {
  configApiRef,
  identityApiRef,
  SessionState,
} from '@backstage/core-plugin-api';
import { MANAGEMENT_CLUSTER_PLACED_BY_SERVICE } from '@stuttgart-things/backstage-plugin-sthings-common';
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
  clusterMode,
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
  /** Ownership refs of the signed-in user; default: no platform group. */
  ownership?: string[];
  /** More config, e.g. permission.templateAudience. */
  config?: Record<string, unknown>;
}

function renderField(Field: ComponentType<any>, setup: Setup = {}) {
  const getAccessToken = setup.token ?? jest.fn(async () => 'token-1');
  const orderApi = setup.orderApi ?? api();
  const onChange = jest.fn();
  const config = new MockConfigApi({
    ...('projectId' in setup && setup.projectId === undefined
      ? {}
      : { machineryOrder: { zitadelProjectId: setup.projectId ?? '123' } }),
    ...setup.config,
  });
  const identity = {
    getBackstageIdentity: jest.fn(async () => ({
      type: 'user',
      userEntityRef: 'user:default/someone',
      ownershipEntityRefs: setup.ownership ?? [
        'user:default/someone',
        'group:default/developers',
      ],
    })),
  };
  const props = {
    onChange,
    idSchema: { $id: 'root_field' },
    schema: {},
    uiSchema: {},
    rawErrors: [],
    ...setup.props,
  };
  const tree = (p: Record<string, unknown>) => (
    <TestApiProvider
      apis={[
        [configApiRef, config],
        [identityApiRef, identity as any],
        [oidcAuthApiRef, { getAccessToken } as any],
        [machineryOrderApiRef, orderApi],
      ]}
    >
      <Field {...p} />
    </TestApiProvider>
  );
  const view = render(tree(props));
  /** Renders the same field again with other props (state is kept). */
  const update = (more: Record<string, unknown>) =>
    view.rerender(tree({ ...props, ...more }));
  return { ...view, update, getAccessToken, orderApi, onChange, props };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets pending promises and effects run. */
const settle = () => act(() => new Promise(r => setTimeout(r, 50)));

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
    [machineryOrderClusterValidation, 'No management cluster selected.'],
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

describe('MachineryOrderTemplatePicker states', () => {
  it('keeps a valid value while loading and on an error', async () => {
    const d = deferred<any>();
    const listTemplates = jest.fn(() => d.promise);
    const { onChange } = renderField(MachineryOrderTemplatePicker, {
      orderApi: api({ listTemplates }),
      props: { formData: 'vm' },
    });
    expect(await screen.findByText('Loading templates...')).toBeInTheDocument();
    d.reject(toMachineryOrderError(502, undefined));
    expect(
      await screen.findByText(
        'The order service is not reachable. Try again later.',
      ),
    ).toBeInTheDocument();
    await settle();
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([
    [
      503,
      { error: 'issuer unreachable' },
      'The identity service is unavailable. Try again later.',
      true,
    ],
    [
      503,
      { error: 'the order service is not configured (machineryOrder.baseUrl)' },
      'Ordering is not configured in this instance.',
      false,
    ],
  ])('shows a %s answer', async (status, body, message, retry) => {
    renderField(MachineryOrderTemplatePicker, {
      orderApi: api({
        listTemplates: jest.fn(async () => {
          throw toMachineryOrderError(status, body);
        }),
      }),
    });
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(!!screen.queryByRole('button', { name: 'Retry' })).toBe(retry);
  });

  it('offers retry when the auth API fails, and asks again', async () => {
    const token = jest
      .fn()
      .mockRejectedValueOnce(new Error('auth backend down'))
      .mockResolvedValue('token-1');
    const debug = jest.spyOn(console, 'debug').mockImplementation(() => {});
    const { orderApi } = renderField(MachineryOrderTemplatePicker, { token });
    expect(
      await screen.findByText('Sign-in failed. Try again.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/auth backend down/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(orderApi.listTemplates).toHaveBeenCalledWith('token-1'),
    );
    expect(token).toHaveBeenCalledTimes(2);
    debug.mockRestore();
  });
});

describe('MachineryOrderClusterPicker states', () => {
  const vm = { formContext: { formData: { template: 'vm' } } };

  it('says so when ordering is not configured', async () => {
    const { orderApi } = renderField(MachineryOrderClusterPicker, {
      projectId: undefined,
      props: vm,
    });
    expect(
      await screen.findByText('Ordering is not configured in this instance.'),
    ).toBeInTheDocument();
    expect(orderApi.getTemplate).not.toHaveBeenCalled();
  });

  it('offers sign-in when signed out', async () => {
    const { orderApi } = renderField(MachineryOrderClusterPicker, {
      token: jest.fn(async () => ''),
      props: vm,
    });
    expect(
      await screen.findByRole('button', { name: 'Sign in with ZITADEL' }),
    ).toBeEnabled();
    expect(orderApi.getTemplate).not.toHaveBeenCalled();
  });

  it('keeps a valid value while loading and on an error', async () => {
    const d = deferred<CatalogTemplate>();
    const getTemplate = jest.fn(() => d.promise);
    const { onChange } = renderField(MachineryOrderClusterPicker, {
      orderApi: api({ getTemplate }),
      props: { ...vm, formData: 'mc-a' },
    });
    expect(
      await screen.findByText('Loading management clusters...'),
    ).toBeInTheDocument();
    d.reject(toMachineryOrderError(502, undefined));
    expect(
      await screen.findByRole('button', { name: 'Retry' }),
    ).toBeInTheDocument();
    await settle();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('drops the value on a new template and ignores the old answer', async () => {
    const first = deferred<CatalogTemplate>();
    const getTemplate = jest.fn((name: string) =>
      name === 'vm' ? first.promise : Promise.resolve(DB),
    );
    const { onChange, update } = renderField(MachineryOrderClusterPicker, {
      orderApi: api({ getTemplate }),
      props: { ...vm, formData: 'mc-a' },
    });
    await waitFor(() =>
      expect(getTemplate).toHaveBeenCalledWith('vm', 'token-1'),
    );
    update({ formContext: { formData: { template: 'db' } } });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(undefined));
    expect(
      await screen.findByText(
        'No management cluster takes orders of this template.',
      ),
    ).toBeInTheDocument();
    // The answer for the old template arrives late: not shown.
    await act(async () => first.resolve(VM));
    await settle();
    expect(
      screen.getByText('No management cluster takes orders of this template.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('mc-a')).not.toBeInTheDocument();
  });

  it('drops the value when the new template cannot be read', async () => {
    const getTemplate = jest.fn(async (name: string) => {
      if (name === 'vm') return VM;
      throw toMachineryOrderError(403, { error: 'not yours' });
    });
    const { onChange, update } = renderField(MachineryOrderClusterPicker, {
      orderApi: api({ getTemplate }),
      props: { ...vm, formData: 'mc-a' },
    });
    await waitFor(() => expect(screen.getByRole('button')).toBeEnabled());
    expect(onChange).not.toHaveBeenCalled();
    update({ formContext: { formData: { template: 'db' } } });
    expect(await screen.findByText('Not yours.')).toBeInTheDocument();
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it('drops the value when the template field is emptied', async () => {
    const { onChange, update } = renderField(MachineryOrderClusterPicker, {
      props: { ...vm, formData: 'mc-a' },
    });
    await waitFor(() => expect(screen.getByRole('button')).toBeEnabled());
    update({ formContext: { formData: {} } });
    expect(
      await screen.findByText('Select a template first.'),
    ).toBeInTheDocument();
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it('shows the selected cluster like the list', async () => {
    const withLab = template('vm', {}, [
      { name: 'mc-a', lab: 'lab-1', ready: true },
    ]);
    renderField(MachineryOrderClusterPicker, {
      orderApi: api({ getTemplate: jest.fn(async () => withLab) }),
      props: { ...vm, formData: 'mc-a' },
    });
    expect(
      await screen.findByRole('button', { name: /mc-a \(lab-1\)/ }),
    ).toBeInTheDocument();
  });
});

describe('both pickers on one form', () => {
  it('one sign-in is enough for both fields', async () => {
    const listeners = new Set<(s: SessionState) => void>();
    let signedIn = false;
    const getAccessToken = jest.fn(async (_s: string[], opts: any) => {
      if (opts?.instantPopup) {
        signedIn = true;
        listeners.forEach(fn => fn(SessionState.SignedIn));
      }
      return signedIn ? 'token-1' : '';
    });
    const authApi = {
      getAccessToken,
      sessionState$: () => ({
        subscribe: (fn: (s: SessionState) => void) => {
          listeners.add(fn);
          return { unsubscribe: () => listeners.delete(fn), closed: false };
        },
      }),
    };
    const orderApi = api();
    const common = {
      onChange: jest.fn(),
      schema: {},
      uiSchema: {},
      rawErrors: [],
      formContext: { formData: { template: 'vm' } },
    };
    render(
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
          [oidcAuthApiRef, authApi as any],
          [machineryOrderApiRef, orderApi],
        ]}
      >
        <MachineryOrderTemplatePicker
          {...(common as any)}
          idSchema={{ $id: 't' }}
        />
        <MachineryOrderClusterPicker
          {...(common as any)}
          idSchema={{ $id: 'c' }}
        />
      </TestApiProvider>,
    );
    const buttons = await screen.findAllByRole('button', {
      name: 'Sign in with ZITADEL',
    });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]);
    await waitFor(() =>
      expect(orderApi.getTemplate).toHaveBeenCalledWith('vm', 'token-1'),
    );
    expect(orderApi.listTemplates).toHaveBeenCalledWith('token-1');
    expect(
      screen.queryByRole('button', { name: 'Sign in with ZITADEL' }),
    ).not.toBeInTheDocument();
    // One popup only.
    expect(
      getAccessToken.mock.calls.filter(c => c[1]?.instantPopup),
    ).toHaveLength(1);
  });
});

describe('MachineryOrderClusterPicker: placement by the order service', () => {
  const PLACED = {
    ...VM,
    placement: {
      managementCluster: 'mc-a',
      reason: 'placementPriority 10, the highest of 1 ready management cluster',
    },
  };
  const NO_CANDIDATE = {
    ...VM,
    placement: { reason: 'no management cluster accepts VM for your roles' },
  };
  const vm = { formContext: { formData: { template: 'vm' } } };
  const placedApi = (t: CatalogTemplate) =>
    api({ getTemplate: jest.fn(async () => t) });

  it('clusterMode: picker without placement, else only for platform users', () => {
    expect(clusterMode(VM, false)).toBe('pick');
    expect(clusterMode(VM, undefined)).toBe('pick');
    expect(clusterMode(PLACED, true)).toBe('pick');
    expect(clusterMode(PLACED, false)).toBe('placed');
    expect(clusterMode(PLACED, undefined)).toBeUndefined();
  });

  it('a platform user picks the cluster as before', async () => {
    const { onChange } = renderField(MachineryOrderClusterPicker, {
      orderApi: placedApi(PLACED),
      ownership: ['user:default/admin', 'group:default/platform-team'],
      props: vm,
    });
    await waitFor(() => expect(screen.getByRole('button')).toBeEnabled());
    openSelect();
    expect(screen.getByRole('option', { name: /mc-a/ })).toBeInTheDocument();
    await settle();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reads the platform groups from config', async () => {
    renderField(MachineryOrderClusterPicker, {
      orderApi: placedApi(PLACED),
      ownership: ['user:default/admin', 'group:default/admins'],
      config: {
        permission: {
          templateAudience: { platformGroups: ['group:default/admins'] },
        },
      },
      props: vm,
    });
    await waitFor(() => expect(screen.getByRole('button')).toBeEnabled());
  });

  it('shows everyone else where the order goes, without a choice', async () => {
    const { onChange } = renderField(MachineryOrderClusterPicker, {
      orderApi: placedApi(PLACED),
      props: vm,
    });
    expect(await screen.findByText('mc-a')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Chosen by the order service: placementPriority 10, the highest of 1 ready management cluster',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(
        MANAGEMENT_CLUSTER_PLACED_BY_SERVICE,
      ),
    );
  });

  it('replaces a cluster picked before by the placement marker', async () => {
    const { onChange } = renderField(MachineryOrderClusterPicker, {
      orderApi: placedApi(PLACED),
      props: { ...vm, formData: 'mc-a' },
    });
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(
        MANAGEMENT_CLUSTER_PLACED_BY_SERVICE,
      ),
    );
  });

  it('keeps the marker while the placement stays', async () => {
    const { onChange } = renderField(MachineryOrderClusterPicker, {
      orderApi: placedApi(PLACED),
      props: { ...vm, formData: MANAGEMENT_CLUSTER_PLACED_BY_SERVICE },
    });
    expect(await screen.findByText('mc-a')).toBeInTheDocument();
    await settle();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("shows the reason as an error and has the value '' without a candidate", async () => {
    const { onChange } = renderField(MachineryOrderClusterPicker, {
      orderApi: placedApi(NO_CANDIDATE),
      props: { ...vm, formData: MANAGEMENT_CLUSTER_PLACED_BY_SERVICE },
    });
    expect(
      await screen.findByText(
        'no management cluster accepts VM for your roles',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    // '' rather than unset: `required` passes, the validator refuses.
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(''));
    expect(onChange).not.toHaveBeenCalledWith(
      MANAGEMENT_CLUSTER_PLACED_BY_SERVICE,
    );
  });

  it('keeps the picker for everyone with an order service without placement', async () => {
    const { onChange } = renderField(MachineryOrderClusterPicker, {
      orderApi: placedApi(VM),
      props: vm,
    });
    await waitFor(() => expect(screen.getByRole('button')).toBeEnabled());
    await settle();
    expect(onChange).not.toHaveBeenCalled();
  });
  const DB_PLACED = {
    ...DB,
    managementClusters: [{ name: 'mc-b', ready: true }],
    placement: { managementCluster: 'mc-b', reason: 'the only open cluster' },
  };
  const DB_NONE = {
    ...DB,
    placement: { reason: 'no management cluster accepts DB for your roles' },
  };
  const byName = (other: CatalogTemplate) =>
    api({
      getTemplate: jest.fn(async (name: string) =>
        name === 'vm' ? PLACED : other,
      ),
    });

  it('sets the marker again after a switch to another placed template', async () => {
    const { onChange, update } = renderField(MachineryOrderClusterPicker, {
      orderApi: byName(DB_PLACED),
      props: { ...vm, formData: MANAGEMENT_CLUSTER_PLACED_BY_SERVICE },
    });
    expect(await screen.findByText('mc-a')).toBeInTheDocument();
    update({ formContext: { formData: { template: 'db' } } });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(undefined));
    // The form applies the cleared value.
    update({
      formContext: { formData: { template: 'db' } },
      formData: undefined,
    });
    expect(await screen.findByText('mc-b')).toBeInTheDocument();
    expect(
      screen.getByText('Chosen by the order service: the only open cluster'),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        MANAGEMENT_CLUSTER_PLACED_BY_SERVICE,
      ),
    );
  });

  it("has the value '' after a switch to a template without a candidate", async () => {
    const { onChange, update } = renderField(MachineryOrderClusterPicker, {
      orderApi: byName(DB_NONE),
      props: { ...vm, formData: MANAGEMENT_CLUSTER_PLACED_BY_SERVICE },
    });
    expect(await screen.findByText('mc-a')).toBeInTheDocument();
    update({ formContext: { formData: { template: 'db' } } });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(undefined));
    update({
      formContext: { formData: { template: 'db' } },
      formData: undefined,
    });
    expect(
      await screen.findByText(
        'no management cluster accepts DB for your roles',
      ),
    ).toBeInTheDocument();
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(''));
    await settle();
    // Cleared at the switch, then '', never the marker again.
    // (The harness does not apply values, so '' may repeat.)
    expect(new Set(onChange.mock.calls.map(c => c[0]))).toEqual(
      new Set([undefined, '']),
    );
  });

  describe('validation message', () => {
    const validate = async (
      t: CatalogTemplate,
      ownership: string[] = ['user:default/someone'],
      more: {
        getTemplate?: jest.Mock;
        token?: string;
        config?: Record<string, unknown>;
        value?: string;
      } = {},
    ) => {
      const addError = jest.fn();
      const apis = new Map<string, unknown>([
        [
          configApiRef.id,
          new MockConfigApi(
            (more.config as any) ?? {
              machineryOrder: { zitadelProjectId: '123' },
            },
          ),
        ],
        [
          identityApiRef.id,
          {
            getBackstageIdentity: async () => ({
              ownershipEntityRefs: ownership,
            }),
          },
        ],
        [
          oidcAuthApiRef.id,
          { getAccessToken: jest.fn(async () => more.token ?? 'token-1') },
        ],
        [
          machineryOrderApiRef.id,
          api({ getTemplate: more.getTemplate ?? jest.fn(async () => t) }),
        ],
      ]);
      await machineryOrderClusterValidation(
        (more.value ?? undefined) as any,
        { addError } as any,
        {
          apiHolder: { get: (ref: { id: string }) => apis.get(ref.id) },
          formData: { template: 'vm' },
          schema: {},
          uiSchema: {},
        } as any,
      );
      return addError.mock.calls.map(c => c[0]);
    };

    it("gives the service's reason when no cluster takes the order", async () => {
      expect(await validate(NO_CANDIDATE)).toEqual([
        'No management cluster takes this order: no management cluster accepts VM for your roles',
      ]);
    });

    it('asks to select one with the picker', async () => {
      expect(
        await validate(NO_CANDIDATE, ['group:default/platform-team']),
      ).toEqual(['No management cluster selected.']);
      expect(await validate(VM)).toEqual(['No management cluster selected.']);
    });

    it("refuses '' without a candidate", async () => {
      expect(await validate(NO_CANDIDATE, undefined, { value: '' })).toEqual([
        'No management cluster takes this order: no management cluster accepts VM for your roles',
      ]);
    });

    it('falls back to the generic message when the template cannot be read', async () => {
      const generic = ['No management cluster selected.'];
      expect(
        await validate(NO_CANDIDATE, undefined, {
          getTemplate: jest.fn(async () => {
            throw toMachineryOrderError(502, undefined);
          }),
        }),
      ).toEqual(generic);
      expect(await validate(NO_CANDIDATE, undefined, { token: '' })).toEqual(
        generic,
      );
      expect(await validate(NO_CANDIDATE, undefined, { config: {} })).toEqual(
        generic,
      );
    });
  });
});
