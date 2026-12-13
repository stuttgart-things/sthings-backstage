import {
  CachedClaimSource,
  claimCloud,
  ClaimOwnerIndex,
  claimVmName,
} from './claimOwner';
import { MachineryResource } from './machinery';

const logger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  child: jest.fn(),
};

/** A claim as create-vm writes it (claim `<vm>-vm`). */
function claim(
  name: string,
  annotations: Record<string, string>,
  more: Partial<MachineryResource> = {},
): MachineryResource {
  return {
    kind: 'NativeProxmoxVM',
    name,
    namespace: 'default',
    ready: true,
    annotations: {
      'stuttgart-things.com/source-path': `orders/${name}.yaml`,
      ...annotations,
    },
    ...more,
  };
}

beforeEach(() => jest.clearAllMocks());

describe('claimCloud', () => {
  it.each([
    ['NativeProxmoxVM', 'proxmox'],
    ['NativeVsphereVM', 'vsphere'],
    ['HarvesterVM', 'harvester'],
    ['MinioBucket', undefined],
  ])('%s -> %s', (kind, cloud) => {
    expect(claimCloud(kind)).toBe(cloud);
  });
});

describe('claimVmName', () => {
  it('takes spec.vm.name when machinery returns it', () => {
    expect(
      claimVmName(claim('sbx-vm', {}, { spec: { vm: { name: 'sbx-labul' } } })),
    ).toBe('sbx-labul');
  });

  it('then the vm-name annotation', () => {
    expect(
      claimVmName(claim('x-vm', { 'stuttgart-things.com/vm-name': 'other' })),
    ).toBe('other');
  });

  it('then the claim name without -vm, as create-vm names it', () => {
    expect(claimVmName(claim('biff-vm', {}))).toBe('biff');
    expect(claimVmName(claim('runner', {}))).toBe('runner');
    expect(claimVmName(claim('-vm', {}))).toBe('-vm');
  });
});

describe('ClaimOwnerIndex', () => {
  it('owns a VM by the claim owner, else the requester', () => {
    const index = new ClaimOwnerIndex([
      claim('biff-vm', {
        'stuttgart-things.com/owner': 'group:default/hill-valley',
        'stuttgart-things.com/requested-by': 'user:default/biff',
      }),
      claim('doc-vm', { 'stuttgart-things.com/requested-by': 'Doc' }),
    ]);
    expect(index.lookup('proxmox', 'biff')).toEqual({
      owner: 'group:default/hill-valley',
      kind: 'NativeProxmoxVM',
      name: 'biff-vm',
      namespace: 'default',
      orderEntity: 'biff-vm-order',
    });
    expect(index.lookup('proxmox', 'doc')?.owner).toBe('user:default/doc');
  });

  it('keeps the order ID of an order placed through the order service', () => {
    const index = new ClaimOwnerIndex([
      claim('biff-vm', {
        'stuttgart-things.com/owner': 'user:default/biff',
        'stuttgart-things.com/order-id': 'ord-0123abcd',
      }),
    ]);
    expect(index.lookup('proxmox', 'biff')?.orderId).toBe('ord-0123abcd');
  });

  it('joins by hypervisor kind, not by name alone', () => {
    const index = new ClaimOwnerIndex([
      claim('a-vm', { 'stuttgart-things.com/owner': 'user:default/a' }),
    ]);
    expect(index.lookup('vsphere', 'a')).toBeUndefined();
    expect(index.lookup('proxmox', 'A')?.owner).toBe('user:default/a');
  });

  it('ignores claims without owner and kinds that are no VM', () => {
    const index = new ClaimOwnerIndex([
      claim('plain-vm', {}),
      claim(
        'bucket',
        { 'stuttgart-things.com/owner': 'user:default/x' },
        {
          kind: 'MinioBucket',
        },
      ),
    ]);
    expect(index.lookup('proxmox', 'plain')).toBeUndefined();
    expect(index.lookup('proxmox', 'bucket')).toBeUndefined();
  });

  it('gives no owner when two claims match the same VM', () => {
    const index = new ClaimOwnerIndex(
      [
        claim('x-vm', { 'stuttgart-things.com/owner': 'user:default/a' }),
        claim('other', {
          'stuttgart-things.com/owner': 'user:default/b',
          'stuttgart-things.com/vm-name': 'x',
        }),
      ],
      logger as any,
    );
    expect(index.lookup('proxmox', 'x')).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('matches the claims'),
    );
  });

  it('a claim listed twice (two instances report it) is no conflict', () => {
    const c = claim('x-vm', { 'stuttgart-things.com/owner': 'user:default/a' });
    const index = new ClaimOwnerIndex([c, { ...c }], logger as any);
    expect(index.lookup('proxmox', 'x')?.owner).toBe('user:default/a');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('names the order entity with a namespace other than default', () => {
    const index = new ClaimOwnerIndex([
      claim(
        'x-vm',
        { 'stuttgart-things.com/owner': 'user:default/a' },
        { namespace: 'team' },
      ),
    ]);
    expect(index.lookup('proxmox', 'x')?.orderEntity).toBe('x-vm-team-order');
  });
});

describe('CachedClaimSource', () => {
  it('serves a fresh list, lists again when stale, and falls back on failure', async () => {
    let now = 0;
    const listClaims = jest.fn(async () => [claim('a-vm', {})]);
    const cache = new CachedClaimSource({ listClaims }, () => now);
    const onError = jest.fn();

    // Never listed: lists.
    expect(await cache.recentClaims(1000, onError)).toHaveLength(1);
    expect(listClaims).toHaveBeenCalledTimes(1);
    // Fresh: no call.
    now = 500;
    await cache.recentClaims(1000, onError);
    expect(listClaims).toHaveBeenCalledTimes(1);
    // Stale and failing: the last list.
    now = 5000;
    listClaims.mockRejectedValueOnce(new Error('down'));
    expect(await cache.recentClaims(1000, onError)).toHaveLength(1);
    expect(onError).toHaveBeenCalledWith(new Error('down'));
  });

  it('has nothing when machinery never answered', async () => {
    const cache = new CachedClaimSource({
      listClaims: async () => {
        throw new Error('down');
      },
    });
    expect(await cache.recentClaims(1000)).toBeUndefined();
    await expect(cache.listClaims()).rejects.toThrow('down');
  });
});
