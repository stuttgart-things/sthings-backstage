import {
  byCreation,
  clusterOf,
  decisionProblem,
  parameterRows,
  shortRef,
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
});
