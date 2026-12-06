import { claimOwnersFor, durationMs } from './module';
import { CachedClaimSource } from './claimOwner';

const logger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  child: jest.fn(),
};

const owned = (name: string, owner: string, kind = 'NativeProxmoxVM') => ({
  kind,
  name: `${name}-vm`,
  ready: true,
  annotations: { 'stuttgart-things.com/owner': owner },
});

describe('claimOwnersFor', () => {
  const sources = () =>
    new Map([
      [
        'machinery-labda',
        new CachedClaimSource({
          // LabDA's machinery builds LabUL Proxmox VMs, too.
          listClaims: async () => [
            owned('sbx-labul', 'group:default/platform-team'),
          ],
        }),
      ],
      [
        'machinery-labul',
        new CachedClaimSource({
          listClaims: async () => [owned('biff', 'user:default/biff')],
        }),
      ],
    ]);
  const schedule = { frequency: { minutes: 10 }, timeout: { minutes: 2 } };

  it('reads every machinery instance by default', async () => {
    const lookup = claimOwnersFor(
      'proxmox-labul',
      true,
      undefined,
      sources(),
      schedule,
      logger as any,
    )!;
    const index = (await lookup())!;
    expect(index.lookup('proxmox', 'sbx-labul')?.owner).toBe(
      'group:default/platform-team',
    );
    expect(index.lookup('proxmox', 'biff')?.owner).toBe('user:default/biff');
  });

  it('only the instances named in claimProviders', async () => {
    const lookup = claimOwnersFor(
      'proxmox-labul',
      true,
      ['machinery-labul'],
      sources(),
      schedule,
      logger as any,
    )!;
    const index = (await lookup())!;
    expect(index.lookup('proxmox', 'sbx-labul')).toBeUndefined();
    expect(index.lookup('proxmox', 'biff')).toBeDefined();
  });

  it('is off with ownerFromClaims: false or without machinery', () => {
    expect(
      claimOwnersFor('p', false, undefined, sources(), schedule, logger as any),
    ).toBeUndefined();
    expect(
      claimOwnersFor('p', true, undefined, new Map(), schedule, logger as any),
    ).toBeUndefined();
  });

  it('refuses a claimProviders entry that is no machinery provider', () => {
    expect(() =>
      claimOwnersFor('p', true, ['nope'], sources(), schedule, logger as any),
    ).toThrow('claimProviders: nope is not a provider of type machinery');
  });

  it('gives no index when no instance ever answered', async () => {
    const failing = new Map([
      [
        'm',
        new CachedClaimSource({
          listClaims: async () => {
            throw new Error('down');
          },
        }),
      ],
    ]);
    const lookup = claimOwnersFor(
      'p',
      true,
      undefined,
      failing,
      schedule,
      logger as any,
    )!;
    expect(await lookup()).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('down'));
  });
});

describe('durationMs', () => {
  it.each<[any, number | undefined]>([
    [{ minutes: 10 }, 600000],
    [{ hours: 1, seconds: 30 }, 3630000],
    [{ cron: '* * * * *' }, undefined],
    [{ trigger: 'manual' }, undefined],
    [{ toMillis: () => 42 }, 42],
  ])('%j -> %s', (f, ms) => {
    expect(durationMs(f)).toBe(ms);
  });
});
