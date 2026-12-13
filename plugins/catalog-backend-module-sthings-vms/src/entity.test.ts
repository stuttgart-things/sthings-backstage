import {
  formatMiB,
  vmDescription,
  toEntityName,
  toTag,
  vmToEntity,
} from './entity';
import { VmRecord } from './types';

const defaults = {
  providerId: 'proxmox-labul',
  system: 'labul',
  owner: 'team-infrastructure',
  lifecycle: 'production',
};

const homerun2: VmRecord = {
  name: 'homerun2-test1',
  cloud: 'proxmox',
  template: false,
  status: 'running',
  cpus: 4,
  memoryMiB: 8192,
  ipv4: '10.31.102.114',
  tags: ['stuttgart-things', 'se-phermann'],
  annotations: {
    'proxmox.stuttgart-things.com/vmid': '254',
    'proxmox.stuttgart-things.com/node': 'ul-pve11',
    'proxmox.stuttgart-things.com/pool': 'stuttgart-things',
    'proxmox.stuttgart-things.com/ipv4': '10.31.102.114',
  },
  url: 'https://ul-pve01.labul.sva.de:8006/#v1:0:=qemu%2F254',
};

describe('vmToEntity', () => {
  it('produces the same ref and spec as the hand-maintained catalog/vms entities', () => {
    const entity = vmToEntity(homerun2, defaults);

    expect(entity.kind).toBe('Resource');
    expect(entity.metadata.name).toBe('homerun2-test1-proxmox-vm');
    expect(entity.spec).toEqual({
      type: 'vm',
      lifecycle: 'production',
      owner: 'team-infrastructure',
      system: 'labul',
    });
    expect(entity.metadata.annotations).toMatchObject({
      'backstage.io/managed-by-location': 'sthings-vms:proxmox-labul',
      'backstage.io/managed-by-origin-location': 'sthings-vms:proxmox-labul',
      'proxmox.stuttgart-things.com/vmid': '254',
      'proxmox.stuttgart-things.com/node': 'ul-pve11',
      'proxmox.stuttgart-things.com/ipv4': '10.31.102.114',
      'vm.stuttgart-things.com/status': 'running',
      'vm.stuttgart-things.com/cpus': '4',
      'vm.stuttgart-things.com/memory-mib': '8192',
    });
    expect(entity.metadata.tags).toEqual([
      'proxmox',
      'labul',
      'vm',
      'stuttgart-things',
      'se-phermann',
    ]);
    expect(entity.metadata.links).toEqual([
      { url: homerun2.url, title: 'Proxmox', icon: 'dashboard' },
    ]);
  });

  it('names the order ID of the claim that built it (#357)', () => {
    const claim = {
      owner: 'user:default/biff',
      kind: 'NativeProxmoxVM',
      name: 'homerun2-test1-vm',
      namespace: 'default',
      orderEntity: 'homerun2-test1-vm-order',
    };
    expect(
      vmToEntity(homerun2, defaults, { ...claim, orderId: 'ord-0123abcd' })
        .metadata.annotations?.['stuttgart-things.com/order-id'],
    ).toBe('ord-0123abcd');
    expect(
      vmToEntity(homerun2, defaults, claim).metadata.annotations,
    ).not.toHaveProperty('stuttgart-things.com/order-id');
  });

  it('marks templates as vm-template', () => {
    const entity = vmToEntity(
      { ...homerun2, name: 'ubuntu26-base-os', template: true, tags: [] },
      defaults,
    );
    expect(entity.spec?.type).toBe('vm-template');
    expect(entity.metadata.tags).toEqual(['proxmox', 'labul', 'vm-template']);
  });

  it('leaves out live fields the source did not report', () => {
    const entity = vmToEntity(
      {
        name: 'x',
        cloud: 'proxmox',
        template: false,
        tags: [],
        annotations: {},
      },
      defaults,
    );
    expect(Object.keys(entity.metadata.annotations ?? {})).toEqual([
      'backstage.io/managed-by-location',
      'backstage.io/managed-by-origin-location',
    ]);
    expect(entity.metadata.links).toBeUndefined();
  });
});

describe('sanitizers', () => {
  it('makes names valid', () => {
    expect(toEntityName('my vm/01-proxmox-vm')).toBe('my-vm-01-proxmox-vm');
    expect(toEntityName(`${'a'.repeat(62)}--b`)).toBe('a'.repeat(62));
  });

  it('makes tags valid and drops empty ones', () => {
    expect(toTag('Team_Infra')).toBe('team-infra');
    expect(toTag('k8s:prod')).toBe('k8s:prod');
    expect(toTag('___')).toBe('');
  });
});

describe('vmDescription', () => {
  it('puts the source description first, then OS, size, IP and status', () => {
    expect(
      vmDescription({
        ...homerun2,
        os: 'Ubuntu 26.04 LTS',
        description: 'homerun2 test cluster ',
      }),
    ).toBe(
      'homerun2 test cluster -- Ubuntu 26.04 LTS · 4 vCPU · 8 GiB · 10.31.102.114 · running',
    );
  });

  it('leaves out what the source does not know', () => {
    const bare = {
      name: 'x',
      cloud: 'harvester',
      template: false,
      tags: [],
      annotations: {},
    };
    expect(vmDescription(bare)).toBe('');
    expect(vmToEntity(bare, defaults).metadata.description).toBeUndefined();
  });
});

describe('formatMiB', () => {
  it.each([
    [512, '512 MiB'],
    [1536, '1.5 GiB'],
    [16384, '16 GiB'],
  ])('%d -> %s', (mib, out) => expect(formatMiB(mib)).toBe(out));
});
