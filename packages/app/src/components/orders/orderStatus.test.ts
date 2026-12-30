import { Entity } from '@backstage/catalog-model';
import {
  MachineryOrder,
  parseOrderEvents,
} from '../../scaffolder/machineryOrder/api';
import {
  canCancel,
  cancelAsked,
  canChange,
  canExtend,
  canTeardown,
  changeText,
  currentParameters,
  durationText,
  expiresAtOf,
  EXPIRY_REQUESTER,
  hasOrderId,
  isClosed,
  isSettled,
  orderedFor,
  orderName,
  orderTitle,
  orderIdOf,
  historyTitle,
  phaseTitle,
  showUsage,
  summarize,
  teardownAsked,
  localTimes,
  untilText,
  usageParts,
  liveText,
  pullRequestLinks,
} from './orderStatus';

function order(
  phase: string | undefined,
  extra: { spec?: any; status?: any } = {},
): MachineryOrder {
  return {
    metadata: { name: 'ord-1' },
    spec: { template: 'minio-bucket', ...extra.spec },
    status: {
      ...(phase ? { phase } : {}),
      placement: { managementCluster: 'mc-a' },
      ...extra.status,
    },
  };
}

const pr = { number: 7, url: 'https://github.com/o/r/pull/7', state: 'open' };

describe('summarize: who the order waits on (stuttgart-things#5149)', () => {
  it.each([
    [undefined, 'Order received', 'service'],
    ['Ordered', 'Order received', 'service'],
    ['Placed', 'Order received', 'service'],
    ['WaitingForCapacity', 'Waiting for capacity', 'capacity'],
    ['PROpen', 'Waiting for approval', 'platform'],
    ['Merged', 'Approved, rolling out', 'flux'],
    ['Applied', 'Approved, rolling out', 'flux'],
    ['Recovered', 'Restored from git, being provisioned', 'crossplane'],
    ['Building', 'Being provisioned', 'crossplane'],
    ['Ready', 'Ready', 'nobody'],
    ['TeardownPROpen', 'Removal waiting for approval', 'platform'],
    ['TearingDown', 'Being removed', 'flux'],
    ['Failed', 'Failed', 'platform'],
    ['Cancelled', 'Cancelled', 'nobody'],
    ['Deleted', 'Removed', 'nobody'],
    ['Dismissed', 'Closed', 'nobody'],
  ])('%s: "%s", waiting on %s', (phase, title, who) => {
    const s = summarize(order(phase));
    expect(s.title).toBe(title);
    expect(s.waitingOn.who).toBe(who);
  });

  it('PROpen: the platform team merges, with the pull request', () => {
    const s = summarize(
      order('PROpen', { status: { delivery: { pullRequest: pr } } }),
    );
    expect(s.waitingOn.text).toMatch(/platform team to approve and merge/);
    expect(s.waitingOn.pullRequest).toEqual(pr);
  });

  it('PROpen with auto-merge: the rule merges once the checks pass', () => {
    const s = summarize(
      order('PROpen', {
        spec: { autoMerge: { rule: 'dev-buckets' } },
        status: { delivery: { pullRequest: pr } },
      }),
    );
    expect(s.waitingOn.who).toBe('autoMerge');
    expect(s.waitingOn.pullRequest).toEqual(pr);
  });

  describe('after a decision, while the pull request is still open', () => {
    const dec = (decision: string) => ({
      decision,
      by: 'user:default/jane',
      at: '2026-12-29T15:48:23Z',
    });
    const cond = (type: string, status: string, reason: string, m: string) => ({
      conditions: [{ type, status, reason, message: m }],
    });

    it('waits for the checks, no longer for approval', () => {
      const o = order('PROpen', {
        spec: { decision: dec('Approved') },
        status: {
          delivery: { pullRequest: pr },
          ...cond(
            'Approval',
            'Unknown',
            'Waiting',
            'waiting for checks: validate-templates',
          ),
        },
      });
      expect(orderTitle(o)).toBe('Approved, waiting for checks');
      expect(summarize(o)).toMatchObject({
        phase: 'PROpen',
        title: 'Approved, waiting for checks',
        waitingOn: { who: 'service', pullRequest: pr },
      });
      expect(summarize(o).waitingOn.text).toContain('validate-templates');
    });

    it('says why an approved pull request is not merged', () => {
      const s = summarize(
        order('PROpen', {
          spec: { decision: dec('Approved') },
          status: cond(
            'Approval',
            'False',
            'ChecksFailed',
            'not merging, failed: lint; a human decides',
          ),
        }),
      );
      expect(s.title).toBe('Approved, but not merged');
      expect(s.waitingOn.who).toBe('platform');
      expect(s.waitingOn.text).toContain('failed: lint');
    });

    it('takes the decision of the change or teardown, not the order one', () => {
      const spec = { decision: dec('Approved') };
      expect(orderTitle(order('TeardownPROpen', { spec }))).toBe(
        'Removal waiting for approval',
      );
      expect(
        orderTitle(
          order('TeardownPROpen', {
            spec: { ...spec, teardown: { decision: dec('Approved') } },
          }),
        ),
      ).toBe('Removal approved, waiting for checks');
      expect(
        orderTitle(
          order('ChangePROpen', {
            spec: { ...spec, change: { decision: dec('Rejected') } },
          }),
        ),
      ).toBe('Change rejected, being closed');
    });

    it('changes nothing once the order moved on', () => {
      expect(
        orderTitle(order('Building', { spec: { decision: dec('Approved') } })),
      ).toBe('Being provisioned');
    });
  });

  it('TeardownPROpen: the teardown pull request, not the order one', () => {
    const teardownPr = {
      ...pr,
      number: 9,
      url: 'https://github.com/o/r/pull/9',
    };
    const s = summarize(
      order('TeardownPROpen', {
        spec: { autoMerge: { rule: 'only-for-the-order' } },
        status: {
          delivery: { pullRequest: { ...pr, state: 'merged' } },
          teardown: { delivery: { pullRequest: teardownPr } },
        },
      }),
    );
    expect(s.waitingOn.who).toBe('platform');
    expect(s.waitingOn.pullRequest).toEqual(teardownPr);
  });

  it('names Flux and Crossplane on the management cluster', () => {
    expect(summarize(order('Merged')).waitingOn.text).toBe(
      'Flux on mc-a: it applies the merged order',
    );
    expect(summarize(order('Building')).waitingOn.text).toMatch(
      /Crossplane and its provider on mc-a/,
    );
    const unplaced = order('Merged', { status: { placement: undefined } });
    expect(summarize(unplaced).waitingOn.text).toMatch(
      /Flux on the management cluster/,
    );
  });

  it('Failed: an error with the next step (contact, dismiss)', () => {
    const s = summarize(order('Failed'));
    expect(s.tone).toBe('error');
    expect(s.nextStep).toMatch(/Contact the platform team/);
    expect(s.nextStep).toMatch(/dismissed/);
    expect(summarize(order('Building')).nextStep).toBeUndefined();
  });

  it('titles a timeline entry by its event (#122)', () => {
    expect(
      historyTitle({ phase: 'ChangePROpen', event: 'ChangeApproved' }),
    ).toBe('Change approved');
    expect(
      historyTitle({ phase: 'ChangePROpen', event: 'ChangeAwaitingApproval' }),
    ).toBe('Change waiting for approval');
    expect(historyTitle({ phase: 'Ready', event: 'Unknown' })).toBe('Ready');
    expect(historyTitle({ phase: 'Ready' })).toBe('Ready');
  });

  it('shows a phase it does not know as it is', () => {
    expect(phaseTitle('Paused')).toBe('Paused');
    expect(summarize(order('Paused')).waitingOn.who).toBe('service');
  });

  it('stops following only orders that cannot change any more', () => {
    expect(isSettled('Cancelled')).toBe(true);
    expect(isSettled('Dismissed')).toBe(true);
    // Failed can still be dismissed, Ready torn down.
    expect(isSettled('Failed')).toBe(false);
    expect(isSettled('Ready')).toBe(false);
  });
});

describe('showUsage: "How to use" only for a Ready order with text', () => {
  const usage = { text: '# Use it' };

  it('shows for Ready with text', () => {
    expect(showUsage('Ready', usage)).toBe(true);
  });

  it.each(['Building', 'PROpen', 'TeardownPROpen', 'Deleted', undefined])(
    'hides while %s',
    phase => {
      expect(showUsage(phase, usage)).toBe(false);
    },
  );

  it('hides without text', () => {
    expect(showUsage('Ready', undefined)).toBe(false);
    expect(showUsage('Ready', { text: '  \n' })).toBe(false);
    expect(
      showUsage('Ready', {
        text: '',
        parts: [{ kind: 'template', text: ' ' }],
      }),
    ).toBe(false);
  });

  it('uses the parts when the service gives them, else the text', () => {
    const parts = [
      { kind: 'template', text: 'bucket' },
      { kind: 'cluster', text: '' },
      { kind: 'runtime', text: 'endpoint' },
    ];
    expect(usageParts({ text: 'joined', parts })).toEqual([parts[0], parts[2]]);
    expect(usageParts({ text: 'joined' })).toEqual([
      { kind: 'text', text: 'joined' },
    ]);
  });
});

describe('orderIdOf', () => {
  const entity = (annotations: Record<string, string>): Entity => ({
    apiVersion: 'backstage.io/v1alpha1',
    kind: 'Resource',
    metadata: { name: 'biff-vm-order', annotations },
  });

  it('reads stuttgart-things.com/order-id', () => {
    const e = entity({ 'stuttgart-things.com/order-id': 'ord-0123abcd' });
    expect(orderIdOf(e)).toBe('ord-0123abcd');
    expect(hasOrderId(e)).toBe(true);
  });

  it('ignores a missing or malformed ID', () => {
    expect(hasOrderId(entity({}))).toBe(false);
    expect(
      orderIdOf(entity({ 'stuttgart-things.com/order-id': '../x' })),
    ).toBeUndefined();
  });
});

describe('parseOrderEvents', () => {
  it('reads complete order events and keeps the rest', () => {
    const e = { type: 'MODIFIED', order: { metadata: { name: 'ord-1' } } };
    const text = `: keepalive\n\nevent: order\ndata: ${JSON.stringify(e)}\n\nevent: order\ndata: {"ty`;
    const { events, rest } = parseOrderEvents(text);
    expect(events).toEqual([e]);
    expect(rest).toBe('event: order\ndata: {"ty');
  });

  it('skips broken and foreign events', () => {
    expect(
      parseOrderEvents('event: order\ndata: {oops\n\nevent: x\ndata: {}\n\n')
        .events,
    ).toEqual([]);
  });
});

describe('lifetime (machinery-order-service#30)', () => {
  it('writes Go durations in days', () => {
    expect(durationText('168h0m0s')).toBe('7d');
    expect(durationText('36h0m0s')).toBe('1d12h');
    expect(durationText('1h30m0s')).toBe('1h30m');
    expect(durationText('odd')).toBe('odd');
  });

  it('says how long until the expiry', () => {
    const now = Date.parse('2026-12-20T10:00:00Z');
    expect(untilText('2026-12-27T10:00:00Z', now)).toBe('in 7d');
    expect(untilText('2026-12-20T15:00:00Z', now)).toBe('in 5h');
    expect(untilText('2026-12-20T10:12:00Z', now)).toBe('in 12m');
    expect(untilText('2026-12-20T09:00:00Z', now)).toBe('ran out');
    // rounded, not cut: a 7d order right after the order (#117)
    expect(untilText('2026-12-27T09:59:00Z', now)).toBe('in 7d');
  });

  it('reads the expiry from the spec before the status (#117)', () => {
    const o: MachineryOrder = {
      metadata: { name: 'ord-1' },
      spec: {
        lifetime: { requested: '20m0s', expiresAt: '2026-12-20T20:06:37Z' },
      },
      // not yet updated by the controller after the extension
      status: { phase: 'Ready', expiresAt: '2026-12-20T19:31:38Z' },
    };
    expect(expiresAtOf(o)).toBe('2026-12-20T20:06:37Z');
    o.spec!.autoMerge = { rule: 'ttl', expiresAt: '2026-12-20T20:00:00Z' };
    expect(expiresAtOf(o)).toBe('2026-12-20T20:00:00Z');
    expect(
      expiresAtOf({
        metadata: { name: 'x' },
        status: { phase: 'Ready', expiresAt: '2026-12-20T19:31:38Z' },
      }),
    ).toBe('2026-12-20T19:31:38Z');
  });

  it('shows the times in messages like the other times (#117)', () => {
    const fmt = (d: Date) => `L(${d.toISOString()})`;
    expect(
      localTimes(
        'lifetime extended by user:default/mcfly to 2026-12-20T20:06:37Z (was 2026-12-20T19:38:18Z)',
        fmt,
      ),
    ).toBe(
      'lifetime extended by user:default/mcfly to L(2026-12-20T20:06:37.000Z) (was L(2026-12-20T19:38:18.000Z))',
    );
    expect(localTimes('no time here', fmt)).toBe('no time here');
  });

  it('extends only orders with a lifetime that are not over', () => {
    const o = (phase: string, extra: any = {}): MachineryOrder => ({
      metadata: { name: 'ord-1' },
      spec: {
        lifetime: { requested: '24h0m0s', expiresAt: '2030-01-01T00:00:00Z' },
        ...extra,
      },
      status: { phase },
    });
    expect(canExtend(o('Ready'))).toBe(true);
    expect(canExtend(o('PROpen'))).toBe(true);
    expect(canExtend(o('Cancelled'))).toBe(false);
    expect(canExtend(o('TearingDown'))).toBe(false);
    expect(
      canExtend(
        o('TeardownPROpen', { teardown: { requestedBy: EXPIRY_REQUESTER } }),
      ),
    ).toBe(true);
    expect(
      canExtend(
        o('TeardownPROpen', { teardown: { requestedBy: 'user:default/dev' } }),
      ),
    ).toBe(false);
    expect(
      canExtend({ metadata: { name: 'x' }, status: { phase: 'Ready' } }),
    ).toBe(false);
    expect(expiresAtOf(o('Ready'))).toBe('2030-01-01T00:00:00Z');
    expect(expiresAtOf(o('Failed'))).toBeUndefined();
  });
});

describe('teardown of an order (machinery-order-service ADR 0003)', () => {
  it('is offered once the files are merged and while nothing else runs', () => {
    for (const p of ['Merged', 'Applied', 'Recovered', 'Building', 'Ready']) {
      expect(canTeardown(order(p))).toBe(true);
    }
    for (const p of [
      'PROpen',
      'ChangePROpen',
      'TeardownPROpen',
      'TearingDown',
      'Deleted',
      'Failed',
      undefined,
    ]) {
      expect(canTeardown(order(p))).toBe(false);
    }
    const change = { spec: { change: { attempt: 2 } } };
    expect(canTeardown(order('Ready', change))).toBe(false);
    expect(
      canTeardown(
        order('Ready', {
          ...change,
          status: { change: { attempt: 2, outcome: 'Changed' } },
        }),
      ),
    ).toBe(true);
  });

  it('is asked for until the phase or its outcome says so', () => {
    const spec = { teardown: { attempt: 2 } };
    const before = { attempt: 1, outcome: 'Withdrawn' };
    const asked = order('Ready', { spec, status: { teardown: before } });
    expect(teardownAsked(asked)).toBe(true);
    expect(canTeardown(asked)).toBe(false);
    expect(teardownAsked(order('TeardownPROpen', { spec }))).toBe(false);
    const withdrawn = order('Ready', {
      spec,
      status: { teardown: { attempt: 2, outcome: 'Withdrawn' } },
    });
    expect(teardownAsked(withdrawn)).toBe(false);
    expect(canTeardown(withdrawn)).toBe(true);
    expect(teardownAsked(order('Ready'))).toBe(false);
  });
});

describe('changes of an order (machinery-order-service#67)', () => {
  it('ChangePROpen waits on the change pull request, Changing on Flux', () => {
    const cpr = { number: 12, url: 'https://github.com/o/r/pull/12' };
    const s = summarize(
      order('ChangePROpen', {
        spec: { change: { attempt: 1, autoMerge: { rule: 'resize' } } },
        status: { change: { attempt: 1, delivery: { pullRequest: cpr } } },
      }),
    );
    expect(s.title).toBe('Change waiting for approval');
    expect(s.waitingOn.who).toBe('autoMerge');
    expect(s.waitingOn.pullRequest).toBe(cpr);
    expect(summarize(order('Changing')).waitingOn.text).toMatch(
      /apply the change/,
    );
  });

  it('takes the parameters of the change in effect', () => {
    const o = order('Ready', {
      spec: {
        parameters: { name: 'a', size: 'small' },
        rendered: { parameters: { name: 'a', size: 'small', cpu: 2 } },
        revisions: [
          { attempt: 1, rendered: { parameters: { size: 'medium' } } },
          { attempt: 2, rendered: { parameters: { size: 'large' } } },
        ],
      },
      status: { revision: 1 },
    });
    expect(currentParameters(o)).toEqual({ name: 'a', size: 'medium' });
    o.status!.revision = undefined;
    expect(currentParameters(o)).toEqual({ name: 'a', size: 'small', cpu: 2 });
  });

  it('offers a change only for a Ready order without a running change', () => {
    expect(canChange(order('Ready'))).toBe(true);
    expect(canChange(order('PROpen'))).toBe(false);
    const running = order('Ready', {
      spec: { change: { attempt: 2 } },
      status: { change: { attempt: 1, outcome: 'Changed' } },
    });
    expect(canChange(running)).toBe(false);
    running.status!.change = { attempt: 2, outcome: 'Withdrawn' };
    expect(canChange(running)).toBe(true);
  });

  it('writes a change as old → new', () => {
    expect(
      changeText(
        { size: 'small', cpu: 2 },
        { size: 'large', cpu: 4, disk: 50 },
      ),
    ).toBe('cpu: 2 → 4, disk: (default) → 50, size: small → large');
  });
});

describe('waiting for capacity (machinery-order-service ADR 0010)', () => {
  const lifetime = {
    requested: '48h0m0s',
    expiresAt: '2027-01-01T20:14:44Z',
    limit: '2027-01-06T20:14:44Z',
  };
  const waiting = order('WaitingForCapacity', {
    spec: { lifetime },
    status: {
      expiresAt: '2027-01-01T20:14:44Z',
      capacity: {
        pool: 'kata-labul',
        position: 1,
        reason: 'needs memory 8Gi (2Gi free)',
        waitingSince: '2026-12-30T20:14:44Z',
      },
    },
  });

  it('says what it waits for and its position', () => {
    expect(summarize(waiting).waitingOn.text).toBe(
      'Free capacity in kata-labul: needs memory 8Gi (2Gi free). Position 1 in the queue. It goes on by itself once it fits',
    );
  });

  it('has no expiry and no extend while it waits', () => {
    expect(expiresAtOf(waiting)).toBeUndefined();
    expect(canExtend(waiting)).toBe(false);
    const rule = order('WaitingForCapacity', {
      spec: { lifetime, autoMerge: { expiresAt: '2026-12-31T00:00:00Z' } },
    });
    expect(expiresAtOf(rule)).toBe('2026-12-31T00:00:00Z');
    expect(canExtend(rule)).toBe(false);
  });

  it('expires again once the lifetime started anew', () => {
    const capacity = {
      waitingSince: '2026-12-30T20:14:44Z',
      admittedAt: '2026-12-30T20:19:45Z',
    };
    const admitted = order('Placed', {
      spec: { lifetime },
      status: { capacity },
    });
    expect(expiresAtOf(admitted)).toBeUndefined();
    const started = order('PROpen', {
      spec: { lifetime: { ...lifetime, startedAt: '2026-12-30T20:19:45Z' } },
      status: { capacity },
    });
    expect(expiresAtOf(started)).toBe(lifetime.expiresAt);
    expect(canExtend(started)).toBe(true);
  });

  it('names both events in the timeline', () => {
    expect(historyTitle({ phase: 'Placed', event: 'CapacityAvailable' })).toBe(
      'Capacity available',
    );
    expect(historyTitle({ phase: 'WaitingForCapacity' })).toBe(
      'Waiting for capacity',
    );
  });
});

describe('canCancel', () => {
  it.each([undefined, 'Ordered', 'Placed', 'WaitingForCapacity', 'PROpen'])(
    '%s: before the merge',
    phase => {
      expect(canCancel(order(phase))).toBe(true);
      const asked = order(phase, { spec: { cancel: true } });
      expect(canCancel(asked)).toBe(false);
      expect(cancelAsked(asked)).toBe(true);
    },
  );
  it.each(['Merged', 'Ready', 'TeardownPROpen', 'Failed', 'Cancelled'])(
    '%s: not any more',
    phase => {
      expect(canCancel(order(phase))).toBe(false);
      expect(cancelAsked(order(phase, { spec: { cancel: true } }))).toBe(false);
    },
  );
});

describe('liveText', () => {
  it.each([
    [true, 'Ready', 'Ready'],
    [true, 'ready.', 'Ready'],
    [true, 'Ready: 3 of 3 up', 'Ready: 3 of 3 up'],
    [true, 'key issued', 'Ready: key issued'],
    [false, 'Not ready', 'Not ready'],
    [false, 'Ready', 'Not ready: Ready'],
    [undefined, 'Creating', 'Not ready: Creating'],
  ])('%s, %s', (ready, message, want) =>
    expect(liveText(ready, message)).toBe(want),
  );
});

describe('pullRequestLinks', () => {
  const url = 'https://github.com/o/r/pull/5982';

  it('shortens pull request URLs and keeps the text around them', () => {
    expect(
      pullRequestLinks(`open pull request ${url}; a human merges ${url}.`),
    ).toEqual([
      { text: 'open pull request ' },
      { text: '#5982', url },
      { text: '; a human merges ' },
      { text: '#5982', url },
      { text: '.' },
    ]);
  });

  it.each([
    'no URL, pull request #7 opened',
    'see https://vault.example.com/ui and https://github.com/o/r/issues/1',
    `${url}/files`,
    `${url}#issuecomment-1`,
    `${url}.patch`,
  ])('leaves %s as it is', text =>
    expect(pullRequestLinks(text)).toEqual([{ text }]),
  );
});

describe('orderName', () => {
  it('is the name parameter, else what was built', () => {
    const xrRef = { name: 'demo-vm' };
    expect(
      orderName(
        order('Ready', {
          spec: { parameters: { name: 'demo' } },
          status: { xrRef },
        }),
      ),
    ).toBe('demo');
    expect(orderName(order('Ready', { status: { xrRef } }))).toBe('demo-vm');
    expect(orderName(order('Ordered'))).toBeUndefined();
  });
});

describe('isClosed', () => {
  it.each([
    ['Cancelled', true],
    ['Deleted', true],
    ['Dismissed', true],
    ['Failed', false],
    ['WaitingForCapacity', false],
    ['TeardownPROpen', false],
    [undefined, false],
  ])('%s: %s', (phase, want) => expect(isClosed(order(phase))).toBe(want));
});

describe('orderedFor', () => {
  it.each([
    ['group:default/team-a', undefined, 'Team team-a'],
    ['user:default/doc', undefined, 'doc'],
    ['', 'group:default/team-b', 'Team team-b'],
    [undefined, undefined, 'marty'],
  ])('%s, %s: %s', (param, built, want) =>
    expect(
      orderedFor(
        order('Ready', {
          spec: {
            requestedBy: 'user:default/marty',
            parameters: { owner: param },
          },
          status: { owner: built },
        }),
      ),
    ).toBe(want),
  );
});
