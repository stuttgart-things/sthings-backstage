/*
 * The cases of the claims CLI (internal/conditions/conditions_test.go and
 * cmd/order_contract_test.go) and of claim-machinery-api
 * (internal/claimtemplate: fixed, profilePattern), with the same inputs and
 * expected results, so both implementations share them.
 */
import {
  CatalogTemplate,
  FieldErrors,
  TemplateParameter,
  Values,
  activeParameters,
  allowedValues,
  checkParameters,
  checkValue,
  controllers,
  dropInactive,
  evaluateSchema,
  hasConditions,
  showWhenText,
  withFixed,
} from './effectiveSchema';

// claim-machinery-api's conditions test template (xr-native-vm) as the
// order service's catalog sends it.
const vmTemplateJSON = `{
  "metadata": {"name": "native-vm"},
  "spec": {"type": "xr-native-vm", "source": "oci://example/xr-native-vm", "parameters": [
    {"name": "name", "type": "string", "required": true, "pattern": "^[a-z0-9]([-a-z0-9]*[a-z0-9])?$"},
    {"name": "use_case", "type": "string", "default": "baseos", "enum": ["baseos", "kind", "dev", "rke2", "github-runner"]},
    {"name": "size", "type": "string", "default": "medium", "enum": ["small", "medium", "large", "xlarge"],
     "enumWhen": {"use_case": {"dev": ["large", "xlarge"], "github-runner": ["large", "xlarge"], "rke2": ["medium", "large", "xlarge"]}}},
    {"name": "kind_workers", "type": "string", "default": "1", "showWhen": {"use_case": ["kind"]}},
    {"name": "dev_features", "type": "array", "multiselect": true, "enum": ["docker", "go", "kind"], "default": ["docker"],
     "showWhen": {"use_case": ["dev"]}},
    {"name": "dev_kind_workers", "type": "string", "default": "3", "showWhen": {"dev_features": ["kind"]}},
    {"name": "runner_toolchain", "type": "boolean", "default": true, "showWhen": {"use_case": ["github-runner"]}},
    {"name": "runner_extra", "type": "string", "showWhen": {"runner_toolchain": ["true"]}}
  ]},
  "managementClusters": [{"name": "mc-a", "ready": true}]
}`;

const tmpl: CatalogTemplate = JSON.parse(vmTemplateJSON);
const ps = tmpl.spec.parameters;

function param(name: string): TemplateParameter {
  const p = ps.find(x => x.name === name);
  if (!p) throw new Error(`no parameter ${name}`);
  return p;
}

describe('decode', () => {
  it('reads the catalog JSON', () => {
    expect(param('size').enumWhen?.use_case.dev).toEqual(['large', 'xlarge']);
    expect(param('kind_workers').showWhen).toEqual({ use_case: ['kind'] });
    expect(tmpl.managementClusters[0].name).toBe('mc-a');
    expect(hasConditions(ps)).toBe(true);
    expect(hasConditions([{ name: 'a', enum: ['x'] }])).toBe(false);
  });
});

describe('activeParameters', () => {
  it.each<{
    name: string;
    input: Values;
    active: Record<string, boolean>; // only the listed names are checked
    values?: Record<string, unknown>; // listed names only; null = absent
  }>([
    {
      name: 'defaults: everything conditional inactive, chains too',
      input: { name: 'vm1' },
      active: {
        kind_workers: false,
        dev_features: false,
        dev_kind_workers: false,
        runner_toolchain: false,
        runner_extra: false,
        size: true,
      },
      values: { use_case: 'baseos', kind_workers: null },
    },
    {
      name: 'multiselect controller matches one of its values',
      input: { use_case: 'dev', dev_features: ['go', 'kind'] },
      active: { dev_features: true, dev_kind_workers: true },
    },
    {
      name: 'multiselect default [docker] has no kind',
      input: { use_case: 'dev' },
      active: { dev_features: true, dev_kind_workers: false },
    },
    {
      name: 'inactive controller has no value (chain)',
      input: { use_case: 'baseos', dev_features: ['kind'] },
      active: { dev_features: false, dev_kind_workers: false },
    },
    {
      name: 'boolean default true matches "true"',
      input: { use_case: 'github-runner' },
      active: { runner_toolchain: true, runner_extra: true },
    },
    {
      name: 'boolean false',
      input: { use_case: 'github-runner', runner_toolchain: false },
      active: { runner_extra: false },
    },
    {
      name: 'boolean as string (form / -p)',
      input: { use_case: 'github-runner', runner_toolchain: 'false' },
      active: { runner_extra: false },
    },
    {
      name: 'empty string counts as not set: default decides',
      input: { use_case: '' },
      active: { kind_workers: false },
      values: { use_case: 'baseos' },
    },
  ])('$name', ({ input, active, values }) => {
    const got = activeParameters(ps, input);
    for (const [n, want] of Object.entries(active)) {
      expect([n, got.active[n]]).toEqual([n, want]);
    }
    for (const [n, want] of Object.entries(values ?? {})) {
      // null: must be absent
      const have = n in got.values ? got.values[n] : null;
      expect([n, have]).toEqual([n, want]);
    }
  });
});

describe('allowedValues', () => {
  const two: TemplateParameter = {
    name: 'two',
    enumWhen: { a: { x: ['1', '2', '3'] }, b: { y: ['2', '3', '4'] } },
  };
  it.each<
    [string, TemplateParameter, Values | undefined, string[] | undefined]
  >([
    ['narrowed', param('size'), { use_case: 'dev' }, ['large', 'xlarge']],
    [
      'unlisted controller value: enum',
      param('size'),
      { use_case: 'kind' },
      ['small', 'medium', 'large', 'xlarge'],
    ],
    [
      'no controller value: enum',
      param('size'),
      {},
      ['small', 'medium', 'large', 'xlarge'],
    ],
    [
      'no enum, no enumWhen: unrestricted',
      { name: 'free' },
      undefined,
      undefined,
    ],
    ['two controllers intersect', two, { a: 'x', b: 'y' }, ['2', '3']],
    ['no enum takes the list as is', two, { b: 'y' }, ['2', '3', '4']],
    ['no enum, unlisted: unrestricted', two, { a: 'z' }, undefined],
    [
      'empty enumWhen list allows nothing',
      { name: 'e', enumWhen: { a: { x: [] } } },
      { a: 'x' },
      [],
    ],
    [
      'values compare as strings',
      { name: 'v', enum: ['a', 'b'], enumWhen: { flag: { true: ['b'] } } },
      { flag: true },
      ['b'],
    ],
  ])('%s', (_name, p, values, want) => {
    expect(allowedValues(p, values)).toEqual(want);
  });
});

describe('checkParameters', () => {
  it('drops values of inactive parameters, keeps others as given', () => {
    const got = checkParameters(ps, {
      name: 'vm1',
      use_case: 'baseos',
      size: 'small',
      kind_workers: '5',
      dev_features: ['go'],
      runner_toolchain: false,
      extra: 'x',
    });
    expect(got.errors).toEqual({});
    expect(got.values).toEqual({
      name: 'vm1',
      use_case: 'baseos',
      size: 'small',
      extra: 'x',
    });
  });

  it('keeps the value of an active conditional parameter', () => {
    const got = checkParameters(ps, {
      name: 'vm1',
      use_case: 'kind',
      kind_workers: '2',
    });
    expect(got.errors).toEqual({});
    expect(got.values.kind_workers).toBe('2');
  });

  it.each<[string, Values, FieldErrors]>([
    [
      'enumWhen narrows',
      { name: 'vm1', use_case: 'dev', size: 'small' },
      { size: 'use_case dev allows large or xlarge, got small' },
    ],
    [
      'default of an enumWhen parameter is checked',
      { name: 'vm1', use_case: 'github-runner' },
      {
        size: 'use_case github-runner allows large or xlarge, got medium (default)',
      },
    ],
    [
      'three allowed',
      { name: 'vm1', use_case: 'rke2', size: 'small' },
      { size: 'use_case rke2 allows medium, large or xlarge, got small' },
    ],
    ['allowed', { name: 'vm1', use_case: 'rke2', size: 'medium' }, {}],
    [
      'required, enum; inactive not checked',
      { use_case: 'nope', dev_features: ['evil'] },
      {
        name: 'is required',
        use_case:
          'must be one of baseos, kind, dev, rke2, github-runner, got nope',
      },
    ],
    [
      'pattern, multiselect items',
      {
        name: 'Bad Name',
        use_case: 'dev',
        size: 'large',
        dev_features: ['go', 'evil'],
      },
      {
        name: 'does not match ^[a-z0-9]([-a-z0-9]*[a-z0-9])?$',
        dev_features: 'must be one of docker, go, kind, got evil',
      },
    ],
    [
      'boolean',
      {
        name: 'vm1',
        use_case: 'github-runner',
        size: 'large',
        runner_toolchain: 'yes',
      },
      { runner_toolchain: 'must be true or false' },
    ],
    ['empty strings left to the default', { name: 'vm1', size: '' }, {}],
  ])('%s', (_name, input, want) => {
    expect(checkParameters(ps, input).errors).toEqual(want);
  });

  it('does not modify its input', () => {
    const input = { name: 'x', use_case: 'baseos', kind_workers: '2' };
    checkParameters(ps, input);
    expect(input).toEqual({ name: 'x', use_case: 'baseos', kind_workers: '2' });
  });

  // A template without conditions keeps today's behaviour for valid input.
  it('without conditions', () => {
    const plain: TemplateParameter[] = [
      { name: 'a', type: 'string', default: 'x' },
      {
        name: 'b',
        type: 'string',
        required: true,
        valueFrom: { function: 'f' },
      },
    ];
    const input = { a: 'y', other: 1 };
    expect(checkParameters(plain, input)).toEqual({
      values: input,
      errors: {},
    });
    expect(dropInactive(plain, input)).toEqual({ values: input, dropped: [] });
  });
});

describe('checkValue', () => {
  it.each<[string, string]>([
    ['a', 'needs at least 2 characters'],
    ['abcdef', 'allows at most 5 characters'],
    ['abc', ''],
  ])('length %s', (v, want) => {
    const p: TemplateParameter = {
      name: 's',
      type: 'string',
      minLength: 2,
      maxLength: 5,
    };
    expect(checkValue(p, v)).toBe(want);
  });

  it('counts characters, not UTF-16 units', () => {
    expect(checkValue({ name: 's', maxLength: 2 }, '😀😀')).toBe('');
  });

  // claim-machinery-api effective_test: the effective parameters check
  // values the profile's way.
  const name: TemplateParameter = {
    name: 'name',
    type: 'string',
    pattern: '^[a-z][a-z0-9-]*$',
    profilePattern: '^dev-',
    maxLength: 20,
  };
  const lab: TemplateParameter = {
    name: 'lab',
    type: 'string',
    hidden: true,
    fixed: true,
    default: 'lab-a',
    enum: ['lab-a'],
  };
  const ssh: TemplateParameter = {
    name: 'ssh',
    type: 'boolean',
    hidden: true,
    fixed: true,
    default: true,
  };
  const size: TemplateParameter = {
    name: 'size',
    type: 'string',
    enum: ['small', 'medium'],
  };
  it.each<[TemplateParameter, unknown, string]>([
    [name, 'dev-a', ''],
    [name, 'web', 'does not match ^dev-'],
    [name, `dev-${'a'.repeat(17)}`, 'allows at most 20 characters'],
    [name, 'Dev-a', 'does not match ^[a-z][a-z0-9-]*$'],
    [lab, 'lab-b', 'is fixed to lab-a'],
    [ssh, false, 'is fixed to true'],
    [ssh, 'true', ''],
    [size, 'large', 'must be one of small, medium, got large'],
  ])('%#: %j', (p, v, want) => {
    expect(checkValue(p, v)).toBe(want);
  });

  it('skips a pattern JavaScript cannot compile (the server checks it)', () => {
    expect(checkValue({ name: 'x', pattern: '(?i)^abc$' }, 'ABC')).toBe('');
  });

  it.each(['^[a-z]+\\z', '\\A[a-z]+$', '^\\Q[a-z]\\E+$'])(
    'skips RE2-only escapes instead of reading them as letters: %s',
    pattern => {
      expect(checkValue({ name: 'x', pattern }, 'abc')).toBe('');
    },
  );
});

describe('fixed', () => {
  // claim-machinery-api TestCheckParamsFillsFixed
  const fixedLab: TemplateParameter[] = [
    { name: 'lab', type: 'string', default: 'a', fixed: true },
  ];
  it.each<Values>([{}, { lab: '' }])('fills the fixed value into %j', input => {
    expect(checkParameters(fixedLab, input)).toEqual({
      values: { lab: 'a' },
      errors: {},
    });
  });
  it('refuses another value', () => {
    expect(checkParameters(fixedLab, { lab: 'b' }).errors).toEqual({
      lab: 'is fixed to a',
    });
  });

  // claims TestFixedControlsShowWhen: which fields apply and which are
  // required follows the fixed values, not a value given for a fixed field.
  const fixedUseCase: TemplateParameter[] = [
    {
      name: 'use_case',
      hidden: true,
      fixed: true,
      default: 'dev',
      enum: ['dev'],
    },
    { name: 'dev_size', required: true, showWhen: { use_case: ['dev'] } },
    { name: 'prod_tier', showWhen: { use_case: ['prod'] } },
  ];
  it('fixed value controls showWhen and required', () => {
    const input = { use_case: 'prod', prod_tier: 'gold' };
    const ev = evaluateSchema(fixedUseCase, input);
    expect(ev.errors).toEqual({ dev_size: 'is required' });
    expect(ev.valid).toBe(false);
    expect(withFixed(fixedUseCase, input)).toEqual({
      use_case: 'dev',
      prod_tier: 'gold',
    });
    expect(input.use_case).toBe('prod');
  });
  it('fixed value forced into the result, inactive values dropped', () => {
    const ev = evaluateSchema(fixedUseCase, {
      use_case: 'prod',
      prod_tier: 'gold',
      dev_size: 's',
    });
    expect(ev.errors).toEqual({});
    expect(ev.values).toEqual({ use_case: 'dev', dev_size: 's' });
  });
});

describe('dropInactive', () => {
  it('drops inactive values in template order', () => {
    const input = {
      name: 'x',
      use_case: 'dev',
      size: 'small',
      kind_workers: '2',
      dev_kind_workers: '4',
      extra: 'y',
    };
    expect(dropInactive(ps, input)).toEqual({
      values: { name: 'x', use_case: 'dev', size: 'small', extra: 'y' },
      dropped: ['kind_workers', 'dev_kind_workers'],
    });
    expect(input.kind_workers).toBe('2');
  });
});

describe('texts', () => {
  it('showWhenText and controllers', () => {
    expect(
      showWhenText({
        name: 'p',
        showWhen: { use_case: ['dev', 'rke2'], size: ['large'] },
      }),
    ).toBe('size is large and use_case is dev or rke2');
    expect(
      controllers({
        name: 'p',
        showWhen: { b: ['x'] },
        enumWhen: { a: { x: ['y'] }, b: {} },
      }),
    ).toEqual(['a', 'b']);
  });
});

describe('evaluateSchema', () => {
  it('shows, narrows and validates per field', () => {
    const ev = evaluateSchema(ps, {
      name: 'vm1',
      use_case: 'dev',
      size: 'small',
      kind_workers: '9',
    });
    const field = (n: string) => ev.fields.find(f => f.parameter.name === n)!;
    expect(ev.fields.map(f => f.parameter.name)).toEqual(ps.map(p => p.name));
    expect(field('kind_workers')).toMatchObject({
      active: false,
      display: 'none',
      value: undefined,
    });
    expect(field('dev_features')).toMatchObject({
      active: true,
      display: 'input',
      value: ['docker'],
      allowed: ['docker', 'go', 'kind'],
    });
    expect(field('size')).toMatchObject({
      allowed: ['large', 'xlarge'],
      error: 'use_case dev allows large or xlarge, got small',
    });
    expect(field('name').error).toBeUndefined();
    expect(ev.valid).toBe(false);
    expect(ev.values).toEqual({ name: 'vm1', use_case: 'dev', size: 'small' });
  });

  // Until claim-machinery-api#179, fixed wins over hidden: v0.45.0 marks
  // every profile-fixed parameter hidden as well.
  it('shows a fixed field read-only, also when hidden, and a hidden one not at all', () => {
    const ev = evaluateSchema(
      [
        { name: 'lab', fixed: true, default: 'lab-a' },
        { name: 'region', hidden: true, fixed: true, default: 'eu' },
        { name: 'platform', hidden: true, default: 'p1' },
        { name: 'comment', type: 'string' },
      ],
      { lab: 'lab-b' },
    );
    expect(ev.fields.map(f => [f.parameter.name, f.display, f.value])).toEqual([
      ['lab', 'readonly', 'lab-a'],
      ['region', 'readonly', 'eu'],
      ['platform', 'none', 'p1'],
      ['comment', 'input', undefined],
    ]);
    // A hidden fixed value is still sent.
    expect(ev.values).toEqual({ lab: 'lab-a', region: 'eu' });
    expect(ev.valid).toBe(true);
  });
});
