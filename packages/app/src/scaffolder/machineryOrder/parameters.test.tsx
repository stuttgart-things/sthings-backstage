import { ReactNode } from 'react';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MockConfigApi, TestApiProvider } from '@backstage/test-utils';
import { ApiHolder, configApiRef } from '@backstage/core-plugin-api';
import {
  SecretsContextProvider,
  useTemplateSecrets,
} from '@backstage/plugin-scaffolder-react';
import { oidcAuthApiRef } from '../../apis';
import { machineryOrderApiRef, MachineryOrderApi } from './api';
import { CatalogTemplate, TemplateParameter, Values } from './effectiveSchema';
import { toMachineryOrderError } from './errors';
import {
  evaluateOrder,
  MachineryOrderParameters,
  narrowValues,
  machineryOrderParametersValidation,
  narrowToAllowed,
  orderContext,
  orderInput,
  ORDER_TOKEN_SECRET,
} from './MachineryOrderParameters';
import { MANAGEMENT_CLUSTER_PLACED_BY_SERVICE } from '@stuttgart-things/backstage-plugin-sthings-common';

function template(
  name: string,
  parameters: TemplateParameter[],
): CatalogTemplate {
  return {
    metadata: { name },
    spec: { type: 'claim', source: 'oci://example', parameters },
    managementClusters: [{ name: 'mc-a', ready: true }],
  };
}

/** A template with use cases, as the VM templates have them. */
const VM_PARAMS: TemplateParameter[] = [
  {
    name: 'use_case',
    title: 'Use case',
    type: 'string',
    enum: ['plain', 'dev', 'runner'],
    default: 'plain',
  },
  {
    name: 'size',
    title: 'Size',
    type: 'string',
    enum: ['small', 'medium', 'large', 'xlarge'],
    default: 'small',
    enumWhen: {
      use_case: { dev: ['large', 'xlarge'], runner: ['large', 'xlarge'] },
    },
  },
  {
    name: 'dev_user',
    title: 'Developer user',
    type: 'string',
    required: true,
    showWhen: { use_case: ['dev'] },
  },
  {
    name: 'name',
    title: 'Name',
    type: 'string',
    required: true,
    pattern: '^[a-z][a-z0-9-]*$',
    profilePattern: '^team-',
    minLength: 8,
    maxLength: 20,
  },
  {
    name: 'lab',
    title: 'Lab',
    type: 'string',
    default: 'lab-a',
    fixed: true,
  },
];
const VM = template('vm', VM_PARAMS);
const DB = template('db', [
  { name: 'engine', title: 'Engine', type: 'string', default: 'pg' },
]);

function api(overrides: Partial<MachineryOrderApi> = {}) {
  return {
    listTemplates: jest.fn(),
    getTemplate: jest.fn(async (name: string) => (name === 'vm' ? VM : DB)),
    listManagementClusters: jest.fn(),
    getOrder: jest.fn(),
    ...overrides,
  };
}

let secrets: Record<string, string> = {};
function SecretsProbe() {
  secrets = useTemplateSecrets().secrets;
  return null;
}

interface Setup {
  projectId?: string;
  token?: jest.Mock;
  orderApi?: ReturnType<typeof api>;
  props?: Record<string, unknown>;
}

let fieldCount = 0;

function renderField(setup: Setup = {}) {
  const getAccessToken = setup.token ?? jest.fn(async () => 'token-1');
  const orderApi = setup.orderApi ?? api();
  const config = new MockConfigApi(
    'projectId' in setup && setup.projectId === undefined
      ? {}
      : { machineryOrder: { zitadelProjectId: setup.projectId ?? '123' } },
  );
  // Like the form: formData follows onChange.
  let value: unknown = (setup.props as any)?.formData;
  const props: Record<string, unknown> = {
    // A new field per test: the field remembers which template its value
    // was made for, by id.
    idSchema: { $id: `root_params_${++fieldCount}` },
    schema: {},
    uiSchema: {},
    rawErrors: [],
    formContext: { formData: { template: 'vm' } },
    ...setup.props,
  };
  // One object across rerenders, as in the app.
  const authApi = { getAccessToken } as any;
  const onChange = jest.fn((v: unknown) => {
    value = v;
  });
  const tree = (p: Record<string, unknown>): ReactNode => (
    <TestApiProvider
      apis={[
        [configApiRef, config],
        [oidcAuthApiRef, authApi],
        [machineryOrderApiRef, orderApi],
      ]}
    >
      <SecretsContextProvider>
        <MachineryOrderParameters
          {...(p as any)}
          formData={value}
          onChange={onChange}
        />
        <SecretsProbe />
      </SecretsContextProvider>
    </TestApiProvider>
  );
  const view = render(<>{tree(props)}</>);
  let current = props;
  const update = (more: Record<string, unknown>) => {
    current = { ...current, ...more };
    view.rerender(<>{tree(current)}</>);
  };
  const lastValue = () => value as Values | undefined;
  return { ...view, update, onChange, orderApi, getAccessToken, lastValue };
}

const settle = () => act(() => new Promise(r => setTimeout(r, 50)));

/** Waits for the inputs of the loaded template. */
const loaded = (label: RegExp | string = /Name/) =>
  screen.findByRole('textbox', { name: label });

/** The summary line of fixed values, '' without one. */
const summary = () =>
  screen.queryByText(/^Fixed for this order:/)?.textContent ?? '';

/** The options of a select, by its label. */
function optionsOf(label: RegExp): string[] {
  fireEvent.mouseDown(screen.getByRole('button', { name: label }));
  const list = screen.getByRole('listbox');
  const names = within(list)
    .getAllByRole('option')
    .map(o => o.textContent ?? '');
  fireEvent.keyDown(list, { key: 'Escape' });
  return names;
}

function pick(label: RegExp, option: string) {
  fireEvent.mouseDown(screen.getByRole('button', { name: label }));
  fireEvent.click(
    within(screen.getByRole('listbox')).getByRole('option', { name: option }),
  );
}

describe('narrowToAllowed', () => {
  it.each<[string, Values, Values]>([
    [
      'keeps an allowed value',
      { use_case: 'dev', size: 'large' },
      { use_case: 'dev', size: 'large' },
    ],
    [
      'replaces a value no longer allowed',
      { use_case: 'dev', size: 'small' },
      { use_case: 'dev', size: 'large' },
    ],
    [
      'replaces a default no longer allowed',
      { use_case: 'runner' },
      { use_case: 'runner', size: 'large' },
    ],
    [
      'leaves an unset value without default alone',
      { use_case: 'plain' },
      { use_case: 'plain' },
    ],
  ])('%s', (_, input, want) => {
    expect(narrowToAllowed(VM_PARAMS, input)).toEqual(want);
  });

  it('keeps the allowed items of a list', () => {
    const params: TemplateParameter[] = [
      { name: 'tier', enum: ['a', 'b'], default: 'a' },
      {
        name: 'zones',
        type: 'array',
        multiselect: true,
        enum: ['z1', 'z2', 'z3'],
        enumWhen: { tier: { b: ['z2', 'z3'] } },
      },
    ];
    expect(narrowToAllowed(params, { tier: 'b', zones: ['z1', 'z2'] })).toEqual(
      { tier: 'b', zones: ['z2'] },
    );
  });

  it('leaves fixed and hidden parameters alone', () => {
    const params: TemplateParameter[] = [
      { name: 'a', enum: ['x'], default: 'y', fixed: true },
      { name: 'c', enum: ['x'], default: 'y', fixed: true, hidden: true },
      { name: 'b', enum: ['x'], default: 'y', hidden: true },
    ];
    expect(narrowToAllowed(params, {})).toEqual({});
  });
});

describe('evaluateOrder', () => {
  const ID: TemplateParameter[] = [
    { name: 'requester', identity: 'user', required: true },
    { name: 'owner', identity: 'owner', required: true },
    { name: 'disks', type: 'number' },
  ];

  it.each<[string, Values, Record<string, string>]>([
    ['identity parameters are never missing', {}, {}],
    ['a number takes numbers', { disks: 2 }, {}],
    ['a number refuses text', { disks: 'two' }, { disks: 'must be a number' }],
  ])('%s', (_, input, errors) => {
    expect(evaluateOrder(ID, input).errors).toEqual(errors);
  });

  it('leaves out the value of a parameter set from the login', () => {
    expect(orderInput(ID, { requester: 'someone', owner: 'g' })).toEqual({
      owner: 'g',
    });
    expect(evaluateOrder(ID, { requester: 'someone' }).values).toEqual({});
  });

  it('sends only non-empty values of parameters, numbers as numbers', () => {
    expect(
      evaluateOrder(ID, { owner: '', disks: '3', stray: 'x' }).values,
    ).toEqual({ disks: 3 });
    expect(evaluateOrder(ID, { owner: [], disks: ' ' }).values).toEqual({});
  });
});

describe('MachineryOrderParameters: rendering per schema', () => {
  it.each<[string, TemplateParameter, (el: HTMLElement | null) => void]>([
    [
      'a string as a text input',
      { name: 'host', title: 'Host', type: 'string' },
      () => expect(screen.getByRole('textbox', { name: 'Host' })).toBeEnabled(),
    ],
    [
      'an enum as a select',
      { name: 'os', title: 'OS', enum: ['u', 'r'], default: 'u' },
      () => expect(optionsOf(/OS/)).toEqual(['Not set', 'u', 'r']),
    ],
    [
      'a required enum without "Not set", with Random',
      {
        name: 'os',
        title: 'OS',
        enum: ['u', 'r'],
        required: true,
        allowRandom: true,
      },
      () => expect(optionsOf(/OS/)).toEqual(['u', 'r', 'Random']),
    ],
    [
      'a boolean as a checkbox',
      { name: 'ssh', title: 'SSH', type: 'boolean', default: 'true' },
      () => expect(screen.getByRole('checkbox', { name: 'SSH' })).toBeChecked(),
    ],
    [
      'a fixed parameter in the summary line with its value',
      { name: 'lab', title: 'Lab', default: 'lab-a', fixed: true },
      () => {
        expect(screen.queryByRole('textbox', { name: 'Lab' })).toBeNull();
        expect(summary()).toBe('Fixed for this order: Lab: lab-a');
      },
    ],
    [
      'a parameter set from the login read-only',
      { name: 'requester', title: 'Requester', identity: 'user' },
      () => {
        expect(
          screen.getByRole('textbox', { name: 'Requester' }),
        ).toBeDisabled();
        expect(screen.getByText('Set from your sign-in.')).toBeInTheDocument();
      },
    ],
    [
      'an owner as a select of the allowed owners',
      {
        name: 'owner',
        title: 'Owner',
        identity: 'owner',
        allowedOwners: ['user:default/me', 'group:default/team'],
      },
      () =>
        // Without the identity API the own ref is not known: unfiltered;
        // groups by their name (#343).
        expect(optionsOf(/Owner/)).toEqual([
          'Yourself',
          'user:default/me',
          'team',
        ]),
    ],
    [
      'a number as a number input',
      { name: 'disks', title: 'Disks', type: 'number', default: 2 },
      () =>
        expect(screen.getByRole('spinbutton', { name: 'Disks' })).toHaveValue(
          2,
        ),
    ],
  ])('renders %s', async (_, param, check) => {
    const one = template('one', [param]);
    renderField({ orderApi: api({ getTemplate: jest.fn(async () => one) }) });
    await waitFor(() =>
      expect(
        screen.queryByText('Loading parameters...'),
      ).not.toBeInTheDocument(),
    );
    check(null);
  });

  it('shows a hidden parameter not at all, and says when nothing is left', async () => {
    const one = template('one', [{ name: 'x', default: 'y', hidden: true }]);
    const { lastValue } = renderField({
      orderApi: api({ getTemplate: jest.fn(async () => one) }),
    });
    expect(
      await screen.findByText('This template has no parameters to fill in.'),
    ).toBeInTheDocument();
    expect(lastValue()).toEqual({});
  });

  it('sends the fixed value, whatever the form held', async () => {
    const { lastValue } = renderField({
      props: { formData: { lab: 'lab-b', name: 'team-abcdef' } },
    });
    await loaded();
    await waitFor(() =>
      expect(lastValue()).toEqual({ lab: 'lab-a', name: 'team-abcdef' }),
    );
  });
});

describe('MachineryOrderParameters: conditions', () => {
  it('hides a parameter until its showWhen matches, and drops it again', async () => {
    const { lastValue } = renderField();
    await loaded();
    expect(
      screen.queryByRole('textbox', { name: /Developer user/ }),
    ).not.toBeInTheDocument();
    pick(/Use case/, 'dev');
    const dev = await screen.findByRole('textbox', { name: /Developer user/ });
    fireEvent.change(dev, { target: { value: 'me' } });
    expect(lastValue()).toMatchObject({ use_case: 'dev', dev_user: 'me' });
    pick(/Use case/, 'plain');
    await waitFor(() =>
      expect(
        screen.queryByRole('textbox', { name: /Developer user/ }),
      ).not.toBeInTheDocument(),
    );
    expect(lastValue()).not.toHaveProperty('dev_user');
    // The value entered is remembered while the field is shown.
    pick(/Use case/, 'dev');
    expect(
      await screen.findByRole('textbox', { name: /Developer user/ }),
    ).toHaveValue('me');
  });

  it('narrows an enum by enumWhen and picks the first allowed value', async () => {
    const { lastValue } = renderField();
    await loaded();
    expect(optionsOf(/Size/)).toEqual([
      'Not set',
      'small',
      'medium',
      'large',
      'xlarge',
    ]);
    pick(/Use case/, 'runner');
    await waitFor(() => expect(lastValue()).toMatchObject({ size: 'large' }));
    expect(optionsOf(/Size/)).toEqual(['Not set', 'large', 'xlarge']);
  });

  it('narrows a value given with the form on load', async () => {
    const { lastValue } = renderField({
      props: { formData: { use_case: 'dev', size: 'small' } },
    });
    await loaded();
    await waitFor(() =>
      expect(lastValue()).toMatchObject({ use_case: 'dev', size: 'large' }),
    );
  });
});

describe('MachineryOrderParameters: errors on the inputs', () => {
  it.each([
    ['Team-abcdef', 'Does not match ^[a-z][a-z0-9-]*$'],
    ['abcdefgh', 'Does not match ^team-'],
    ['team-ab', 'Needs at least 8 characters'],
    ['team-abcdefghijklmnopq', 'Allows at most 20 characters'],
  ])('shows the error of %j', async (text, message) => {
    renderField();
    fireEvent.change(await loaded(), { target: { value: text } });
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it('shows no error for a valid value', async () => {
    renderField();
    fireEvent.change(await loaded(), { target: { value: 'team-abcdef' } });
    await settle();
    expect(
      screen.queryByText(/Does not match|characters/),
    ).not.toBeInTheDocument();
  });

  it('shows required only once touched or after the step was refused', async () => {
    const { update } = renderField();
    await loaded();
    expect(screen.queryByText('Is required')).not.toBeInTheDocument();
    // The name holds the pre-filled prefix of the role (#337).
    update({ rawErrors: ['Name: needs at least 8 characters'] });
    expect(
      await screen.findByText('Needs at least 8 characters'),
    ).toBeInTheDocument();
  });
});

describe('MachineryOrderParameters: states', () => {
  it('waits for a template', async () => {
    const { orderApi } = renderField({
      props: { formContext: { formData: {} } },
    });
    expect(
      await screen.findByText('Select a template first.'),
    ).toBeInTheDocument();
    expect(orderApi.getTemplate).not.toHaveBeenCalled();
  });

  it('reads the template from the field named in ui:options', async () => {
    const { orderApi } = renderField({
      props: {
        formContext: { formData: { catalogTemplate: 'db' } },
        uiSchema: { 'ui:options': { templateField: 'catalogTemplate' } },
      },
    });
    expect(
      await screen.findByRole('textbox', { name: 'Engine' }),
    ).toBeInTheDocument();
    expect(orderApi.getTemplate).toHaveBeenCalledWith('db', 'token-1');
  });

  it.each<[string, Setup, string, boolean]>([
    [
      'ordering not configured',
      { projectId: undefined },
      'Ordering is not configured in this instance.',
      false,
    ],
    [
      'a 503 of the identity service',
      {
        orderApi: api({
          getTemplate: jest.fn(async () => {
            throw toMachineryOrderError(503, { error: 'issuer unreachable' });
          }),
        }),
      },
      'The identity service is unavailable. Try again later.',
      true,
    ],
    [
      'a 503 of Backstage (order service not configured)',
      {
        orderApi: api({
          getTemplate: jest.fn(async () => {
            throw toMachineryOrderError(503, {
              error:
                'the order service is not configured (machineryOrder.baseUrl)',
            });
          }),
        }),
      },
      'Ordering is not configured in this instance.',
      false,
    ],
    [
      'a 501 (no catalog)',
      {
        orderApi: api({
          getTemplate: jest.fn(async () => {
            throw toMachineryOrderError(501, { error: 'no catalog' });
          }),
        }),
      },
      'Ordering from the catalog is not configured in the order service.',
      false,
    ],
    [
      'a 502',
      {
        orderApi: api({
          getTemplate: jest.fn(async () => {
            throw toMachineryOrderError(502, undefined);
          }),
        }),
      },
      'The order service is not reachable. Try again later.',
      true,
    ],
  ])('shows %s, not an empty field', async (_, setup, message, retry) => {
    renderField(setup);
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(!!screen.queryByRole('button', { name: 'Retry' })).toBe(retry);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('offers sign-in after a 401, without asking again', async () => {
    const orderApi = api({
      getTemplate: jest.fn(async () => {
        throw toMachineryOrderError(401, undefined);
      }),
    });
    renderField({ orderApi });
    expect(
      await screen.findByText(
        'Your sign-in has expired. Sign in again to continue.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Sign in with ZITADEL' }),
    ).toBeEnabled();
    await settle();
    expect(orderApi.getTemplate).toHaveBeenCalledTimes(1);
    expect(secrets[ORDER_TOKEN_SECRET]).toBe('');
  });

  it('drops the values on another template', async () => {
    const { onChange, update, lastValue } = renderField();
    fireEvent.change(await loaded(), { target: { value: 'team-abcdef' } });
    update({ formContext: { formData: { template: 'db' } } });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(undefined));
    await screen.findByRole('textbox', { name: 'Engine' });
    expect(lastValue()).toEqual({});
  });

  it('puts the token into the secret orderToken, never into the form data', async () => {
    const { onChange } = renderField();
    await loaded();
    expect(secrets[ORDER_TOKEN_SECRET]).toBe('token-1');
    for (const [v] of onChange.mock.calls) {
      expect(JSON.stringify(v ?? {})).not.toContain('token-1');
    }
  });
});

describe('machineryOrderParametersValidation', () => {
  function holder(setup: {
    token?: string;
    getTemplate?: jest.Mock;
    projectId?: string | null;
  }): ApiHolder {
    const apis = new Map<string, unknown>([
      [
        configApiRef.id,
        new MockConfigApi(
          setup.projectId === null
            ? {}
            : {
                machineryOrder: {
                  zitadelProjectId: setup.projectId ?? '123',
                },
              },
        ),
      ],
      [
        oidcAuthApiRef.id,
        { getAccessToken: jest.fn(async () => setup.token ?? 'token-1') },
      ],
      [
        machineryOrderApiRef.id,
        api(setup.getTemplate ? { getTemplate: setup.getTemplate } : {}),
      ],
    ]);
    return { get: (ref: { id: string }) => apis.get(ref.id) } as ApiHolder;
  }

  async function validate(
    value: unknown,
    setup: Parameters<typeof holder>[0] = {},
    formData: Record<string, unknown> = { template: 'vm' },
  ) {
    const addError = jest.fn();
    await machineryOrderParametersValidation(
      value as Values,
      { addError } as any,
      { apiHolder: holder(setup), formData, schema: {}, uiSchema: {} } as any,
    );
    return addError.mock.calls.map(c => c[0]);
  }

  it.each<[string, unknown, string[]]>([
    ['a valid order', { name: 'team-abcdef' }, []],
    ['a missing required value', {}, ['Name: is required']],
    [
      'a pattern',
      { name: 'Team-abcdef' },
      ['Name: does not match ^[a-z][a-z0-9-]*$'],
    ],
    [
      'a profile pattern',
      { name: 'abcdefgh' },
      ['Name: does not match ^team-'],
    ],
    [
      'a value enumWhen does not allow',
      { use_case: 'dev', size: 'small', dev_user: 'me', name: 'team-abcdef' },
      ['Size: use_case dev allows large or xlarge, got small'],
    ],
    [
      'a required parameter that showWhen activates',
      { use_case: 'dev', size: 'large', name: 'team-abcdef' },
      ['Developer user: is required'],
    ],
    [
      'another value for a fixed parameter',
      { name: 'team-abcdef', lab: 'lab-b' },
      [],
    ],
    ['no value at all', undefined, ['The parameters are not loaded yet.']],
  ])('%s', async (_, value, errors) => {
    expect(await validate(value)).toEqual(errors);
  });

  it('refuses without a template', async () => {
    expect(await validate({}, {}, { template: '' })).toEqual([
      'Select a template first.',
    ]);
  });

  it.each<[string, Parameters<typeof holder>[0], string]>([
    [
      'without a session',
      { token: '' },
      'Your sign-in has expired. Sign in again to continue.',
    ],
    [
      'when ordering is not configured',
      { projectId: null },
      'Ordering is not configured in this instance.',
    ],
    [
      'when the identity service is unavailable',
      {
        getTemplate: jest.fn(async () => {
          throw toMachineryOrderError(503, { error: 'issuer unreachable' });
        }),
      },
      'The identity service is unavailable. Try again later.',
    ],
  ])('refuses %s with the message', async (_, setup, message) => {
    expect(await validate({ name: 'team-abcdef' }, setup)).toEqual([message]);
  });
});

describe('MachineryOrderParameters: what is sent', () => {
  it('carries no values over to another template picked on an earlier step', async () => {
    const idSchema = { $id: 'root_params_carry' };
    const first = renderField({ props: { idSchema } });
    fireEvent.change(await loaded(), { target: { value: 'team-abcdef' } });
    const carried = first.lastValue();
    expect(carried).toMatchObject({ name: 'team-abcdef' });
    first.unmount();
    // Back on the first step, db picked, forward again: the field mounts
    // with the value made for vm.
    const second = renderField({
      props: {
        idSchema,
        formData: { ...carried, engine: 'mysql' },
        formContext: { formData: { template: 'db' } },
      },
    });
    await screen.findByRole('textbox', { name: 'Engine' });
    await waitFor(() =>
      expect(second.onChange).toHaveBeenCalledWith(undefined),
    );
    expect(second.lastValue()).toEqual({});
    expect(screen.getByRole('textbox', { name: 'Engine' })).toHaveValue('pg');
  });

  it('keeps a value of the same template when the field comes back', async () => {
    const idSchema = { $id: 'root_params_back' };
    const first = renderField({ props: { idSchema } });
    fireEvent.change(await loaded(), { target: { value: 'team-abcdef' } });
    const kept = first.lastValue();
    first.unmount();
    const second = renderField({ props: { idSchema, formData: kept } });
    expect(await loaded()).toHaveValue('team-abcdef');
    await settle();
    expect(second.onChange).not.toHaveBeenCalledWith(undefined);
    expect(second.lastValue()).toMatchObject({ name: 'team-abcdef' });
  });

  it('sends only parameters of the template', async () => {
    const { lastValue } = renderField({
      props: {
        formData: { engine: 'mysql', stray: 'x' },
        formContext: { formData: { template: 'db' } },
      },
    });
    await screen.findByRole('textbox', { name: 'Engine' });
    await waitFor(() => expect(lastValue()).toEqual({ engine: 'mysql' }));
  });

  const EMPTY = template('empty', [
    { name: 'host', title: 'Host', type: 'string' },
    { name: 'disks', title: 'Disks', type: 'number' },
    { name: 'tags', title: 'Tags', type: 'array' },
    { name: 'os', title: 'OS', enum: ['u', 'r'] },
  ]);

  it.each<[string, () => HTMLElement, string]>([
    ['text', () => screen.getByRole('textbox', { name: 'Host' }), 'host'],
    [
      'number',
      () => screen.getByRole('spinbutton', { name: 'Disks' }),
      'disks',
    ],
    ['list', () => screen.getByRole('textbox', { name: 'Tags' }), 'tags'],
  ])('does not send a %s input typed and cleared', async (_, get, key) => {
    const { lastValue } = renderField({
      orderApi: api({ getTemplate: jest.fn(async () => EMPTY) }),
    });
    await screen.findByRole('textbox', { name: 'Host' });
    const input = get();
    fireEvent.change(input, { target: { value: '2' } });
    expect(lastValue()).toHaveProperty(key);
    fireEvent.change(input, { target: { value: '' } });
    expect(lastValue()).not.toHaveProperty(key);
  });

  it('does not send "Not set"', async () => {
    const { lastValue } = renderField({
      orderApi: api({ getTemplate: jest.fn(async () => EMPTY) }),
    });
    await screen.findByRole('textbox', { name: 'Host' });
    pick(/OS/, 'r');
    expect(lastValue()).toEqual({ os: 'r' });
    pick(/OS/, 'Not set');
    expect(lastValue()).toEqual({});
  });

  it('sends numbers for a number parameter with an enum, also when narrowed', async () => {
    const nums = template('nums', [
      { name: 'tier', title: 'Tier', enum: ['a', 'b'], default: 'a' },
      {
        name: 'cpus',
        title: 'CPUs',
        type: 'number',
        enum: ['2', '4', '8'],
        enumWhen: { tier: { b: ['4', '8'] } },
      },
    ]);
    const { lastValue } = renderField({
      orderApi: api({ getTemplate: jest.fn(async () => nums) }),
    });
    await screen.findByRole('button', { name: /CPUs/ });
    pick(/CPUs/, '2');
    expect(lastValue()).toEqual({ cpus: 2 });
    pick(/Tier/, 'b');
    expect(lastValue()).toEqual({ tier: 'b', cpus: 4 });
  });
});

describe('MachineryOrderParameters: token', () => {
  it('puts a silently refreshed token into the secret on the next change', async () => {
    let current = 'token-1';
    const token = jest.fn(async () => current);
    renderField({ token });
    const input = await loaded();
    await waitFor(() => expect(secrets[ORDER_TOKEN_SECRET]).toBe('token-1'));
    current = 'token-2';
    fireEvent.change(input, { target: { value: 'team-abcdef' } });
    await waitFor(() => expect(secrets[ORDER_TOKEN_SECRET]).toBe('token-2'));
  });

  it('offers sign-in when the validator refused the step as expired', async () => {
    let current = 'token-1';
    const token = jest.fn(async () => current);
    const { update } = renderField({ token });
    await loaded();
    current = '';
    update({
      rawErrors: ['Your sign-in has expired. Sign in again to continue.'],
    });
    expect(
      await screen.findByRole('button', { name: 'Sign in with ZITADEL' }),
    ).toBeEnabled();
  });
});

describe('MachineryOrderParameters: the picked management cluster', () => {
  const BUCKET = template('bucket', [
    { name: 'name', title: 'Name', type: 'string', default: 'b1' },
    {
      name: 'provider_config',
      title: 'Provider config',
      type: 'string',
      default: 'store-a',
      enum: ['store-a', 'store-b'],
      enumWhen: {
        management_cluster: { 'mc-b': ['store-b'], 'mc-c': ['store-b'] },
      },
    },
    {
      name: 'versioning',
      title: 'Versioning',
      type: 'boolean',
      showWhen: { management_cluster: ['mc-b'] },
    },
    { name: 'management_cluster', default: 'mc-x', hidden: true },
  ]);
  const bucketApi = () => api({ getTemplate: jest.fn(async () => BUCKET) });
  const onCluster = (managementCluster?: string) => ({
    formContext: {
      formData: { template: 'bucket', managementCluster },
    },
  });

  it('narrows by the picked cluster and replaces the default', async () => {
    const { lastValue } = renderField({
      orderApi: bucketApi(),
      props: onCluster('mc-b'),
    });
    // Only one value is left: shown in the summary line, not as a select.
    await waitFor(() =>
      expect(summary()).toBe('Fixed for this order: Provider config: store-b'),
    );
    expect(
      screen.queryByRole('button', { name: /Provider config/ }),
    ).toBeNull();
    await waitFor(() =>
      expect(lastValue()).toEqual({ provider_config: 'store-b' }),
    );
    // showWhen on the cluster applies, too.
    expect(
      screen.getByRole('checkbox', { name: 'Versioning' }),
    ).toBeInTheDocument();
  });

  it('is unchanged without a picked cluster', async () => {
    const { lastValue } = renderField({
      orderApi: bucketApi(),
      props: onCluster(undefined),
    });
    await screen.findByRole('button', { name: /Provider config/ });
    expect(optionsOf(/Provider config/)).toEqual([
      'Not set',
      'store-a',
      'store-b',
    ]);
    await waitFor(() => expect(lastValue()).toEqual({}));
    expect(
      screen.queryByRole('checkbox', { name: 'Versioning' }),
    ).not.toBeInTheDocument();
  });

  it('narrows again when the cluster changes', async () => {
    const { lastValue, update } = renderField({
      orderApi: bucketApi(),
      props: { ...onCluster('mc-a'), formData: { provider_config: 'store-a' } },
    });
    await screen.findByRole('button', { name: /Provider config/ });
    await waitFor(() =>
      expect(lastValue()).toEqual({ provider_config: 'store-a' }),
    );
    update(onCluster('mc-c'));
    await waitFor(() =>
      expect(lastValue()).toEqual({ provider_config: 'store-b' }),
    );
  });

  it('uses the placement cluster when the service places the order', async () => {
    const placed = {
      ...BUCKET,
      placement: { managementCluster: 'mc-b', reason: 'highest priority' },
    };
    const { lastValue } = renderField({
      orderApi: api({ getTemplate: jest.fn(async () => placed) }),
      props: onCluster(MANAGEMENT_CLUSTER_PLACED_BY_SERVICE),
    });
    // Only one value is left: shown in the summary line, not as a select.
    await waitFor(() =>
      expect(summary()).toBe('Fixed for this order: Provider config: store-b'),
    );
    expect(
      screen.queryByRole('button', { name: /Provider config/ }),
    ).toBeNull();
    await waitFor(() =>
      expect(lastValue()).toEqual({ provider_config: 'store-b' }),
    );
    expect(
      screen.getByRole('checkbox', { name: 'Versioning' }),
    ).toBeInTheDocument();
  });

  it('follows the placement of a newly chosen template', async () => {
    const placedOn = (managementCluster: string) => ({
      ...BUCKET,
      placement: { managementCluster, reason: 'r' },
    });
    const getTemplate = jest.fn(async (name: string) =>
      name === 'bucket' ? placedOn('mc-a') : placedOn('mc-b'),
    );
    const formData = (name: string) => ({
      formContext: {
        formData: {
          template: name,
          managementCluster: MANAGEMENT_CLUSTER_PLACED_BY_SERVICE,
        },
      },
    });
    const { lastValue, update } = renderField({
      orderApi: api({ getTemplate }),
      props: formData('bucket'),
    });
    await screen.findByRole('button', { name: /Provider config/ });
    expect(optionsOf(/Provider config/)).toEqual([
      'Not set',
      'store-a',
      'store-b',
    ]);
    update(formData('bucket2'));
    await waitFor(() =>
      expect(getTemplate).toHaveBeenCalledWith('bucket2', 'token-1'),
    );
    await waitFor(() =>
      expect(lastValue()).toEqual({ provider_config: 'store-b' }),
    );
    expect(summary()).toBe('Fixed for this order: Provider config: store-b');
  });

  it('orderContext: the marker means the placement cluster, if any', () => {
    const form = { managementCluster: MANAGEMENT_CLUSTER_PLACED_BY_SERVICE };
    expect(
      orderContext(form, {}, { placement: { managementCluster: 'mc-b' } }),
    ).toEqual({ managementCluster: 'mc-b' });
    expect(
      orderContext(form, {}, { placement: { reason: 'none open' } }),
    ).toEqual({ managementCluster: undefined });
    expect(orderContext(form, {})).toEqual({ managementCluster: undefined });
    // A picked cluster wins over the placement.
    expect(
      orderContext(
        { managementCluster: 'mc-a' },
        {},
        { placement: { managementCluster: 'mc-b' } },
      ),
    ).toEqual({ managementCluster: 'mc-a' });
  });

  it('never sends a parameter the service sets', () => {
    expect(
      evaluateOrder(
        BUCKET.spec.parameters,
        { management_cluster: 'mc-b', order_id: 'x' },
        { managementCluster: 'mc-b' },
      ).values,
    ).toEqual({});
  });

  it('the validator refuses a value the picked cluster does not allow', async () => {
    const addError = jest.fn();
    const apis = new Map<string, unknown>([
      [
        configApiRef.id,
        new MockConfigApi({ machineryOrder: { zitadelProjectId: '123' } }),
      ],
      [oidcAuthApiRef.id, { getAccessToken: jest.fn(async () => 'token-1') }],
      [machineryOrderApiRef.id, bucketApi()],
    ]);
    const run = (formData: Record<string, unknown>) =>
      machineryOrderParametersValidation(
        { provider_config: 'store-a' },
        { addError } as any,
        {
          apiHolder: { get: (ref: { id: string }) => apis.get(ref.id) },
          formData,
          schema: {},
          uiSchema: {},
        } as any,
      );
    await run({ template: 'bucket', managementCluster: 'mc-b' });
    expect(addError.mock.calls.map(c => c[0])).toEqual([
      'Provider config: management_cluster mc-b allows only store-b, got store-a',
    ]);
    addError.mockClear();
    await run({ template: 'bucket' });
    expect(addError).not.toHaveBeenCalled();
    // Another key is not the cluster without ui:options.clusterField.
    await run({ template: 'bucket', target: 'mc-b' });
    expect(addError).not.toHaveBeenCalled();
  });

  it('reads the cluster from the field named in ui:options', async () => {
    const { lastValue } = renderField({
      orderApi: bucketApi(),
      props: {
        formContext: { formData: { template: 'bucket', target: 'mc-b' } },
        uiSchema: { 'ui:options': { clusterField: 'target' } },
      },
    });
    await screen.findByRole('button', { name: /Provider config/ });
    await waitFor(() =>
      expect(lastValue()).toEqual({ provider_config: 'store-b' }),
    );
  });

  it('gives a filled-in value back to the default on another cluster', async () => {
    const { lastValue, update } = renderField({
      orderApi: bucketApi(),
      props: onCluster('mc-b'),
    });
    await waitFor(() =>
      expect(lastValue()).toEqual({ provider_config: 'store-b' }),
    );
    update(onCluster('mc-a'));
    await waitFor(() => expect(lastValue()).toEqual({}));
  });

  it('gives a filled-in value back across a remount on a later step', async () => {
    const idSchema = { $id: 'root_params_filled' };
    const first = renderField({
      orderApi: bucketApi(),
      props: { ...onCluster('mc-b'), idSchema },
    });
    await waitFor(() =>
      expect(first.lastValue()).toEqual({ provider_config: 'store-b' }),
    );
    const sent = first.lastValue();
    first.unmount();
    const second = renderField({
      orderApi: bucketApi(),
      props: { ...onCluster('mc-a'), idSchema, formData: sent },
    });
    await screen.findByRole('button', { name: /Provider config/ });
    await waitFor(() => expect(second.lastValue()).toEqual({}));
  });

  it('narrows a picked value again after a remount with another cluster, with a note', async () => {
    const idSchema = { $id: 'root_params_picked' };
    const first = renderField({
      orderApi: bucketApi(),
      props: { ...onCluster('mc-a'), idSchema },
    });
    await screen.findByRole('button', { name: /Provider config/ });
    pick(/Provider config/, 'store-b');
    pick(/Provider config/, 'store-a');
    const sent = first.lastValue();
    expect(sent).toEqual({ provider_config: 'store-a' });
    first.unmount();
    const second = renderField({
      orderApi: bucketApi(),
      props: { ...onCluster('mc-b'), idSchema, formData: sent },
    });
    await waitFor(() =>
      expect(second.lastValue()).toEqual({ provider_config: 'store-b' }),
    );
    expect(
      screen.getByText(
        'store-a is not allowed here any more; changed to store-b.',
      ),
    ).toBeInTheDocument();
  });

  it('does not ask for a token again when the cluster changes', async () => {
    const token = jest.fn(async () => 'token-1');
    const { update, lastValue } = renderField({
      token,
      orderApi: bucketApi(),
      props: onCluster('mc-a'),
    });
    await screen.findByRole('button', { name: /Provider config/ });
    await settle();
    const calls = token.mock.calls.length;
    update(onCluster('mc-b'));
    await waitFor(() =>
      expect(lastValue()).toEqual({ provider_config: 'store-b' }),
    );
    await settle();
    expect(token.mock.calls.length).toBe(calls);
    expect(secrets[ORDER_TOKEN_SECRET]).toBe('token-1');
  });

  it('warns while the cluster the template depends on is not picked', async () => {
    const { update } = renderField({
      orderApi: bucketApi(),
      props: onCluster(undefined),
    });
    expect(
      await screen.findByText(/Some choices depend on the management cluster/),
    ).toHaveTextContent('"managementCluster"');
    update(onCluster('mc-a'));
    await waitFor(() =>
      expect(
        screen.queryByText(/Some choices depend on the management cluster/),
      ).not.toBeInTheDocument(),
    );
  });

  it('does not warn for a template that does not depend on the cluster', async () => {
    renderField({ props: { formContext: { formData: { template: 'vm' } } } });
    await loaded();
    expect(
      screen.queryByText(/Some choices depend on the management cluster/),
    ).not.toBeInTheDocument();
  });

  it.each<[string, TemplateParameter, string | undefined, string, string]>([
    [
      'the picked cluster',
      { name: 'management_cluster', title: 'Cluster', default: 'mc-x' },
      'mc-b',
      'mc-b',
      'The picked management cluster.',
    ],
    [
      'the default without a cluster',
      { name: 'management_cluster', title: 'Cluster', default: 'mc-x' },
      undefined,
      'mc-x',
      'Set when the order is placed.',
    ],
    [
      'no value for another service parameter',
      { name: 'order_id', title: 'Order', required: true },
      'mc-b',
      '',
      'Set when the order is placed.',
    ],
  ])(
    'shows %s read-only and sends nothing',
    async (_, param, cluster, text, note) => {
      const one = template('one', [param]);
      const { lastValue } = renderField({
        orderApi: api({ getTemplate: jest.fn(async () => one) }),
        props: {
          formContext: {
            formData: { template: 'one', managementCluster: cluster },
          },
        },
      });
      const input = await screen.findByRole('textbox', { name: param.title });
      expect(input).toBeDisabled();
      expect(input).toHaveValue(text);
      expect(screen.getByText(note)).toBeInTheDocument();
      await waitFor(() => expect(lastValue()).toEqual({}));
    },
  );

  it('shows a fixed service parameter in the summary line and sends nothing', async () => {
    const one = template('one', [
      {
        name: 'environment_config',
        title: 'Environment',
        default: 'env-a',
        fixed: true,
      },
    ]);
    const { lastValue } = renderField({
      orderApi: api({ getTemplate: jest.fn(async () => one) }),
      props: onCluster('mc-b'),
    });
    await waitFor(() =>
      expect(summary()).toBe('Fixed for this order: Environment: env-a'),
    );
    await waitFor(() => expect(lastValue()).toEqual({}));
  });

  it('a required service parameter without default does not block', () => {
    expect(
      evaluateOrder([{ name: 'order_id', required: true }], {}).errors,
    ).toEqual({});
  });

  it('sends the values the user entered next to dropped service parameters', () => {
    expect(
      evaluateOrder(
        BUCKET.spec.parameters,
        { name: 'b2', management_cluster: 'x', order_id: 'y' },
        { managementCluster: 'mc-a' },
      ).values,
    ).toEqual({ name: 'b2' });
  });

  it('narrowValues names what it changed', () => {
    expect(
      narrowValues(BUCKET.spec.parameters, {}, { managementCluster: 'mc-b' }),
    ).toEqual({
      values: { provider_config: 'store-b' },
      changed: ['provider_config'],
    });
  });
});
