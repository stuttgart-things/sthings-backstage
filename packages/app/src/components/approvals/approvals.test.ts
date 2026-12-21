import {
  byCreation,
  changeRows,
  changeSummary,
  clusterOf,
  currentDecision,
  decisionProblem,
  isChange,
  isTeardown,
  parameterRows,
  shortRef,
  xrText,
} from './approvals';

describe('approvals helpers', () => {
  it('shortens user refs', () => {
    expect(shortRef('user:default/jane')).toBe('jane');
    expect(shortRef('group:default/x')).toBe('group:default/x');
    expect(shortRef(undefined)).toBe('');
  });

  it('prefers the effective parameters, sorted', () => {
    expect(
      parameterRows({
        metadata: { name: 'o' },
        spec: {
          parameters: { b: 1 },
          rendered: { effectiveParameters: { z: 'x', a: { k: 1 }, n: 2 } },
        },
      }),
    ).toEqual([
      { name: 'a', value: '{"k":1}' },
      { name: 'n', value: '2' },
      { name: 'z', value: 'x' },
    ]);
    expect(
      parameterRows({
        metadata: { name: 'o' },
        spec: { parameters: { b: true } },
      }),
    ).toEqual([{ name: 'b', value: 'true' }]);
  });

  it('takes the placed cluster first', () => {
    expect(
      clusterOf({
        metadata: { name: 'o' },
        spec: { placement: { managementCluster: 'a' } },
        status: { placement: { managementCluster: 'b' } },
      }),
    ).toBe('b');
  });

  it('requires a reason for a reject only', () => {
    expect(decisionProblem('approve', '')).toBeUndefined();
    expect(decisionProblem('reject', '  ')).toMatch(/reason is required/);
    expect(decisionProblem('reject', 'wrong size')).toBeUndefined();
    expect(decisionProblem('approve', 'x'.repeat(501))).toMatch(/500/);
  });

  it('sorts newest first', () => {
    const o = (t: string) => ({ metadata: { name: t, creationTimestamp: t } });
    expect(
      [o('2026-12-01'), o('2026-12-03'), o('2026-12-02')]
        .sort(byCreation)
        .map(x => x.metadata.name),
    ).toEqual(['2026-12-03', '2026-12-02', '2026-12-01']);
  });

  it('tells a teardown from an order and picks its decision', () => {
    const d = { decision: 'Approved', by: 'user:default/pe', at: 'x' };
    const t = {
      metadata: { name: 'o' },
      spec: { decision: undefined, teardown: { decision: d } },
      status: {
        phase: 'TeardownPROpen',
        xrRef: { kind: 'VM', name: 'a', namespace: 'ns' },
      },
    };
    expect(isTeardown(t)).toBe(true);
    expect(currentDecision(t)).toBe(d);
    expect(xrText(t)).toBe('VM ns/a');
    const o = {
      metadata: { name: 'o' },
      spec: { decision: d },
      status: { phase: 'PROpen' },
    };
    expect(isTeardown(o)).toBe(false);
    expect(currentDecision(o)).toBe(d);
    expect(xrText(o)).toBe('');
    expect(decisionProblem('reject', '', true)).toMatch(
      /asked for the deletion/,
    );
  });

  it('tells a change apart, picks its decision and says what changes', () => {
    const d = { decision: 'Approved', by: 'user:default/pe', at: 'x' };
    const c = {
      metadata: { name: 'o' },
      spec: {
        parameters: { name: 'a', size: 'small' },
        change: { attempt: 2, parameters: { size: 'large' }, decision: d },
        revisions: [
          { attempt: 1, rendered: { parameters: { size: 'medium' } } },
        ],
      },
      status: { phase: 'ChangePROpen', revision: 1 },
    };
    expect(isChange(c)).toBe(true);
    expect(isTeardown(c)).toBe(false);
    expect(currentDecision(c)).toBe(d);
    expect(changeSummary(c)).toBe('size: medium → large');
    expect(changeRows(c)).toEqual([
      { name: 'size', current: 'medium', next: 'large' },
    ]);
    expect(decisionProblem('reject', '', false, true)).toMatch(
      /asked for the change/,
    );
  });
});
