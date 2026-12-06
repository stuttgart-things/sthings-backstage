/**
 * The order form for developers (#337): hidden fields left out, fixed
 * values and single-value enums in one summary line, the owner as a line,
 * the role's name prefix pre-filled; the review lists the same. A platform
 * engineer, whose schema fixes nothing, still gets every input.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import {
  MockConfigApi,
  renderInTestApp,
  TestApiProvider,
} from '@backstage/test-utils';
import { configApiRef, identityApiRef } from '@backstage/core-plugin-api';
import { SecretsContextProvider } from '@backstage/plugin-scaffolder-react';
import { Stepper } from '@backstage/plugin-scaffolder-react/alpha';
import { oidcAuthApiRef } from '../../apis';
import { machineryOrderApiRef } from './api';
import { CatalogTemplate, TemplateParameter } from './effectiveSchema';
import {
  MachineryOrderParameters,
  machineryOrderParametersValidation,
  offersYourself,
  otherOwners,
  ownerLine,
  ownerText,
  requiredPrefix,
  withRequiredPrefixes,
} from './MachineryOrderParameters';
import { OrderReviewStep } from './OrderReviewStep';
import { forgetReviewSchemas } from './review';

describe('requiredPrefix', () => {
  it.each<[string | undefined, string]>([
    ['^dev-', 'dev-'],
    ['^dev-[a-z0-9-]+$', 'dev-'],
    ['^team\\.a-.*', 'team.a-'],
    ['^abc?', 'ab'],
    ['^ab+c', 'ab'],
    ['^ab{2}', 'a'],
    ['^dev-|^prod-', ''],
    ['^(dev|prod)-', ''],
    ['^[a-z]+', ''],
    ['^\\d+', ''],
    ['dev-', ''],
    ['', ''],
    [undefined, ''],
  ])('%s -> %s', (pattern, want) => {
    expect(requiredPrefix(pattern)).toBe(want);
  });
});

describe('withRequiredPrefixes', () => {
  const name = (more: Partial<TemplateParameter> = {}): TemplateParameter => ({
    name: 'name',
    type: 'string',
    required: true,
    profilePattern: '^dev-',
    ...more,
  });

  it('fills the prefix into an empty required name', () => {
    expect(withRequiredPrefixes([name()], {})).toEqual({ name: 'dev-' });
  });

  it('keeps a value given', () => {
    const v = { name: 'dev-x' };
    expect(withRequiredPrefixes([name()], v)).toBe(v);
  });

  it.each<[string, Partial<TemplateParameter>]>([
    ['optional', { required: false }],
    ['with a default', { default: 'dev-1' }],
    ['with valueFrom', { valueFrom: { function: 'f' } }],
    ['an enum', { enum: ['dev-a'] }],
    ['not text', { type: 'number' }],
    ['hidden', { hidden: true }],
    ['without a literal start', { profilePattern: '^[a-z]' }],
  ])('leaves a parameter %s alone', (_, more) => {
    expect(withRequiredPrefixes([name(more)], {})).toEqual({});
  });
});

describe('owner', () => {
  it('ownerText says who sees the order', () => {
    expect(ownerText(undefined)).toBe('you');
    expect(ownerText('group:default/team-a')).toBe('you + team-a');
    expect(ownerText('user:default/doc')).toBe('doc');
  });

  it('ownerLine only without a choice', () => {
    const owner: TemplateParameter = { name: 'owner', identity: 'owner' };
    expect(ownerLine({ parameter: owner, display: 'input' })).toEqual({
      text: 'Visible to: you',
      note: undefined,
    });
    expect(
      ownerLine({
        parameter: { ...owner, fixed: true, default: 'group:default/team-a' },
        display: 'readonly',
      }),
    ).toEqual({
      text: 'Visible to: you + team-a',
      note: 'team-a can also cancel and tear it down.',
    });
    // claim-machinery-api lists the caller's own ref for everyone: one
    // entry is no choice, the value stays empty (the orderer).
    expect(
      ownerLine({
        parameter: { ...owner, allowedOwners: ['user:default/dev1'] },
        display: 'input',
      }),
    ).toEqual({ text: 'Visible to: you', note: undefined });
    expect(
      ownerLine({
        parameter: {
          ...owner,
          allowedOwners: ['user:default/dev1', 'group:default/a'],
        },
        display: 'input',
      }),
    ).toBeUndefined();
    expect(
      ownerLine({ parameter: { ...owner, anyOwner: true }, display: 'input' }),
    ).toBeUndefined();
    expect(
      ownerLine({ parameter: { name: 'x' }, display: 'input' }),
    ).toBeUndefined();
  });

  it('leaves the own ref out of the choices once it is known (#343)', () => {
    const owner: TemplateParameter = {
      name: 'owner',
      identity: 'owner',
      allowedOwners: ['user:default/Dev1', 'group:default/team-a'],
    };
    expect(otherOwners(owner)).toEqual(owner.allowedOwners);
    expect(otherOwners(owner, 'user:default/dev1')).toEqual([
      'group:default/team-a',
    ]);
    expect(offersYourself(owner, 'user:default/dev1')).toBe(true);
    // A profile that allows only groups: no "Yourself".
    expect(
      offersYourself(
        { ...owner, allowedOwners: ['group:default/team-a'] },
        'user:default/dev1',
      ),
    ).toBe(false);
    expect(
      offersYourself({ ...owner, allowedOwners: [] }, 'user:default/dev1'),
    ).toBe(true);
    // One group besides the orderer is a choice.
    expect(
      ownerLine({ parameter: owner, display: 'input' }, 'user:default/dev1'),
    ).toBeUndefined();
    // Only the orderer: a line.
    expect(
      ownerLine(
        {
          parameter: { ...owner, allowedOwners: ['user:default/dev1'] },
          display: 'input',
        },
        'user:default/dev1',
      ),
    ).toEqual({ text: 'Visible to: you', note: undefined });
  });
});

/**
 * The bucket template as claim-machinery-api v0.45.0 returns it to a
 * developer (effective.go, withAllowedOwners): a profile's fixed comes as
 * hidden + fixed (a string also with enum [value]), a profile's hidden as
 * hidden + fixed with the template's default, and the owner always lists
 * what the caller may order for (here narrowed to the group by the
 * profile's fixed value).
 */
const DEVELOPER: TemplateParameter[] = [
  {
    name: 'name',
    title: 'Name',
    type: 'string',
    required: true,
    pattern: '^[a-z][a-z0-9-]*[a-z0-9]$',
    profilePattern: '^dev-',
  },
  { name: 'size', title: 'Size', type: 'string', enum: ['1Gi', '5Gi'] },
  {
    // profile: fixed: s3-a
    name: 'storage_target',
    title: 'Storage target',
    type: 'string',
    default: 's3-a',
    enum: ['s3-a'],
    fixed: true,
    hidden: true,
  },
  {
    // profile: hidden (keeps the template's default)
    name: 'teardown',
    title: 'Teardown policy',
    default: 'Delete',
    fixed: true,
    hidden: true,
  },
  // hidden by the template itself
  { name: 'secret_ns', title: 'Secret namespace', default: 'v', hidden: true },
  { name: 'region', title: 'Region', enum: ['eu'], default: 'eu' },
  {
    // profile: fixed: group:default/team-a
    name: 'owner',
    title: 'Ordered for',
    type: 'string',
    identity: 'owner',
    default: 'group:default/team-a',
    enum: ['group:default/team-a'],
    allowedOwners: ['group:default/team-a'],
    fixed: true,
    hidden: true,
  },
];

/**
 * The same template for a platform engineer (an admin, no profile):
 * nothing fixed or narrowed; the owner lists the own ref and the groups.
 */
const PLATFORM: TemplateParameter[] = [
  { ...DEVELOPER[0], profilePattern: undefined },
  DEVELOPER[1],
  { name: 'storage_target', title: 'Storage target', enum: ['s3-a', 's3-b'] },
  {
    name: 'teardown',
    title: 'Teardown policy',
    enum: ['Delete', 'Orphan'],
    default: 'Delete',
  },
  DEVELOPER[4],
  { name: 'region', title: 'Region', enum: ['eu', 'us'], default: 'eu' },
  {
    name: 'owner',
    title: 'Ordered for',
    type: 'string',
    identity: 'owner',
    default: '',
    allowedOwners: [
      'user:default/pe',
      'group:default/team-a',
      'group:default/platform',
    ],
    anyOwner: true,
  },
];

/** A developer's owner parameter, not fixed, as v0.45.0 returns it. */
const withOwner = (allowedOwners: string[]): TemplateParameter[] => [
  DEVELOPER[0],
  {
    name: 'owner',
    title: 'Ordered for',
    type: 'string',
    identity: 'owner',
    default: '',
    allowedOwners,
  },
];

function template(parameters: TemplateParameter[]): CatalogTemplate {
  return {
    metadata: { name: 'bucket' },
    spec: { type: 'claim', source: 'oci://example', parameters },
    managementClusters: [{ name: 'mc-a', ready: true }],
  };
}

/** One page, as #337 proposes: template and parameters together. */
const manifest = {
  title: 'Order',
  steps: [
    {
      title: 'Order',
      schema: {
        type: 'object',
        required: ['template', 'params'],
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

async function renderForm(params: TemplateParameter[]) {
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
          identityApiRef,
          {
            getBackstageIdentity: jest.fn(async () => ({
              type: 'user' as const,
              userEntityRef: 'user:default/dev1',
              ownershipEntityRefs: ['user:default/dev1'],
            })),
          },
        ],
        [
          machineryOrderApiRef,
          {
            listTemplates: jest.fn(),
            getTemplate: jest.fn(async () => template(params)),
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
  return { onCreate };
}

afterEach(() => forgetReviewSchemas());

describe('the order form of a developer', () => {
  it('asks only for what is open, with the prefix filled in', async () => {
    await renderForm(DEVELOPER);
    const name = await screen.findByRole('textbox', { name: /Name/ });
    expect(name).toHaveValue('dev-');
    // Name is the only input of the parameters (the other one is the template).
    expect(
      screen
        .getAllByRole('textbox')
        .map(e => e.getAttribute('id'))
        .sort(),
    ).toEqual(['root_params_name', 'root_template']);
    expect(screen.getByRole('button', { name: /Size/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Region/ })).toBeNull();
    // fixed before hidden until claim-machinery-api#179: the profile's
    // hidden teardown cannot be told from a fixed one, so it is listed too.
    expect(screen.getByText(/^Fixed for this order:/).textContent).toBe(
      'Fixed for this order: Storage target: s3-a · Teardown policy: Delete · Region: eu',
    );
    expect(screen.getByText('Visible to: you + team-a')).toBeInTheDocument();
    expect(
      screen.getByText('team-a can also cancel and tear it down.'),
    ).toBeInTheDocument();
    for (const hidden of ['Secret namespace', 'Ordered for']) {
      expect(screen.queryByText(new RegExp(hidden))).toBeNull();
    }
  });

  it('refuses the bare prefix, then reviews exactly what is visible', async () => {
    const { onCreate } = await renderForm(DEVELOPER);
    await screen.findByRole('textbox', { name: /Name/ });
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    // "dev-" alone does not match the template's pattern.
    expect(
      (await screen.findAllByText(/Name: does not match/)).length,
    ).toBeGreaterThan(0);

    fireEvent.change(screen.getByRole('textbox', { name: /Name/ }), {
      target: { value: 'dev-logs' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(await screen.findByText('dev-logs')).toBeInTheDocument();
    expect(screen.getByText('Not set')).toBeInTheDocument(); // size
    expect(screen.getByText('s3-a (set by your role)')).toBeInTheDocument();
    expect(screen.getByText('eu (default)')).toBeInTheDocument();
    expect(
      screen.getByText('you + team-a (set by your role)'),
    ).toBeInTheDocument();
    expect(screen.getByText('Delete (set by your role)')).toBeInTheDocument();
    expect(screen.queryByText(/Secret namespace/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    // Fixed values are sent as before, hidden ones too; defaults are not.
    expect(onCreate).toHaveBeenCalledWith({
      template: 'bucket',
      params: {
        name: 'dev-logs',
        storage_target: 's3-a',
        teardown: 'Delete',
        owner: 'group:default/team-a',
      },
    });
  });
});

describe('the order form of a platform engineer', () => {
  it('still offers every value the schema leaves open', async () => {
    await renderForm(PLATFORM);
    const name = await screen.findByRole('textbox', { name: /Name/ });
    expect(name).toHaveValue('');
    for (const select of [
      /Size/,
      /Storage target/,
      /Teardown policy/,
      /Region/,
    ]) {
      expect(screen.getByRole('button', { name: select })).toBeInTheDocument();
    }
    // An admin may order for anyone (anyOwner): free text, no line.
    expect(
      screen.getByRole('textbox', { name: /Ordered for/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Fixed for this order:/)).toBeNull();
    expect(screen.queryByText(/^Visible to:/)).toBeNull();
    expect(screen.queryByText(/Secret namespace/)).toBeNull();
  });
});

describe('the owner as claim-machinery-api v0.45.0 lists it', () => {
  it('shows one allowed owner (the orderer) as a line, not sent', async () => {
    const { onCreate } = await renderForm(withOwner(['user:default/dev1']));
    await screen.findByRole('textbox', { name: /Name/ });
    expect(screen.getByText('Visible to: you')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ordered for/ })).toBeNull();

    fireEvent.change(screen.getByRole('textbox', { name: /Name/ }), {
      target: { value: 'dev-logs' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(await screen.findByText('dev-logs')).toBeInTheDocument();
    expect(screen.getByText('you')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    expect(onCreate).toHaveBeenCalledWith({
      template: 'bucket',
      params: { name: 'dev-logs' },
    });
  });

  it('keeps the picker for several allowed owners', async () => {
    await renderForm(withOwner(['user:default/dev1', 'group:default/team-a']));
    await screen.findByRole('textbox', { name: /Name/ });
    const picker = screen.getByRole('button', { name: /Ordered for/ });
    expect(screen.queryByText(/^Visible to:/)).toBeNull();
    // The own ref is "Yourself", not a second entry (#343).
    fireEvent.mouseDown(picker);
    const options = await screen.findAllByRole('option');
    expect(options.map(o => o.textContent)).toEqual(['Yourself', 'team-a']);
  });

  it('shows "Yourself" in the picker when it is chosen (empty value)', async () => {
    const { onCreate } = await renderForm(
      withOwner(['user:default/dev1', 'group:default/team-a']),
    );
    await screen.findByRole('textbox', { name: /Name/ });
    const picker = () => screen.getByRole('button', { name: /Ordered for/ });
    // Empty means the orderer, so the picker says so from the start.
    expect(picker()).toHaveTextContent('Yourself');

    fireEvent.mouseDown(picker());
    fireEvent.click(await screen.findByRole('option', { name: 'team-a' }));
    expect(picker()).toHaveTextContent('team-a');

    fireEvent.mouseDown(picker());
    fireEvent.click(await screen.findByRole('option', { name: 'Yourself' }));
    expect(picker()).toHaveTextContent('Yourself');

    fireEvent.change(screen.getByRole('textbox', { name: /Name/ }), {
      target: { value: 'dev-logs' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(await screen.findByText('dev-logs')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    // "Yourself" sends no owner: the service sets the orderer.
    expect(onCreate).toHaveBeenCalledWith({
      template: 'bucket',
      params: { name: 'dev-logs' },
    });
  });
});
