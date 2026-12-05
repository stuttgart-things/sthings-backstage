import { Entity } from '@backstage/catalog-model';
import {
  buildInventory,
  INVENTORY_OVERVIEW,
  inventoryChunks,
  inventoryHashContent,
} from './inventory';

const entity = (
  kind: string,
  name: string,
  type?: unknown,
  namespace = 'default',
): Entity => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind,
  metadata: { name, namespace },
  ...(type === undefined ? {} : { spec: { type } }),
});

const vms = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    entity('Resource', `example-vm-${String(i).padStart(2, '0')}`, 'vm'),
  );

describe('buildInventory', () => {
  const catalog = [
    ...vms(3),
    entity('Resource', 'example-cluster', 'cluster'),
    entity('Resource', 'example-bucket'),
    entity('Component', 'b-service', 'service'),
    entity('Component', 'a-service', 'service', 'team-a'),
    entity('System', 'platform'),
    entity('Group', 'team-a', 'team'),
    entity('User', 'jane'),
    entity('User', 'john'),
    entity('Location', 'generated-1'),
  ];

  it('counts per kind and type in the overview, without Locations', () => {
    const [overview] = buildInventory(catalog, { inlineNames: 0 });
    expect(overview).toEqual({
      id: INVENTORY_OVERVIEW,
      subject: 'number of catalog entities per kind and type',
      total: 11,
      items: [
        'Component: 2 (type service: 2)',
        'Group: 1 (type team: 1)',
        'Resource: 5 (type cluster: 1, type vm: 3, without type: 1)',
        'System: 1',
        'User: 2',
      ],
      separator: '\n',
    });
  });

  it('lists each kind and type, sorted, but not Users and Locations', () => {
    const docs = buildInventory(catalog).slice(1);
    expect(docs.map(d => [d.id, d.subject, d.total, d.items])).toEqual([
      [
        'kind:Component/type:service',
        'Component entities of type service',
        2,
        ['b-service', 'team-a/a-service'],
      ],
      ['kind:Group/type:team', 'Group entities of type team', 1, ['team-a']],
      [
        'kind:Resource',
        'Resource entities without type',
        1,
        ['example-bucket'],
      ],
      [
        'kind:Resource/type:cluster',
        'Resource entities of type cluster',
        1,
        ['example-cluster'],
      ],
      [
        'kind:Resource/type:vm',
        'Resource entities of type vm',
        3,
        ['example-vm-00', 'example-vm-01', 'example-vm-02'],
      ],
      ['kind:System', 'System entities', 1, ['platform']],
    ]);
  });

  it('names the entities of small groups in the overview, never Users', () => {
    const [overview] = buildInventory(catalog, { inlineNames: 2 });
    expect(overview.subject).toBe(
      'number of catalog entities per kind and type, with the names of groups of up to 2 in brackets',
    );
    expect(overview.items).toEqual([
      'Component: 2 (type service: 2 [b-service, team-a/a-service])',
      'Group: 1 (type team: 1 [team-a])',
      // vm has 3 > 2: counted only
      'Resource: 5 (type cluster: 1 [example-cluster], type vm: 3, without type: 1 [example-bucket])',
      'System: 1 [platform]',
      'User: 2',
    ]);
  });

  it('leaves out names that would make an overview line too long', () => {
    const [overview] = buildInventory(
      [
        entity('Resource', 'a-long-name-1', 'a'),
        entity('Resource', 'a-long-name-2', 'a'),
        entity('Resource', 'b', 'b'),
      ],
      { maxLine: 50 },
    );
    // [a-long-name-1, a-long-name-2] does not fit, [b] still does
    expect(overview.items).toEqual(['Resource: 3 (type a: 2, type b: 1 [b])']);
  });

  it('does not depend on the catalog order', () => {
    expect(buildInventory([...catalog].reverse())).toEqual(
      buildInventory(catalog),
    );
  });

  it('treats a non-string type as no type', () => {
    expect(
      buildInventory([entity('Resource', 'x', 42)]).map(d => d.id),
    ).toEqual([INVENTORY_OVERVIEW, 'kind:Resource']);
  });

  it('groups kinds and types case-insensitively, independent of order', () => {
    const mixed = [
      entity('resource', 'b', 'VM'),
      entity('Resource', 'a', 'vm'),
      entity('Overview', 'x'),
    ];
    for (const entities of [mixed, [...mixed].reverse()]) {
      expect(buildInventory(entities).map(d => [d.id, d.items])).toEqual([
        [
          INVENTORY_OVERVIEW,
          ['Overview: 1 [x]', 'Resource: 2 (type vm: 2 [a, b])'],
        ],
        // a kind named "overview" does not collide with the overview
        ['kind:Overview', ['x']],
        ['kind:Resource/type:vm', ['a', 'b']],
      ]);
    }
  });

  it('builds nothing for an empty catalog', () => {
    expect(buildInventory([entity('Location', 'l')])).toEqual([]);
  });
});

describe('inventoryChunks', () => {
  const vmDoc = () =>
    buildInventory(vms(37)).find(d => d.id === 'kind:Resource/type:vm')!;

  it('fits a short list in one chunk', () => {
    const [overview] = buildInventory(vms(2));
    expect(inventoryChunks(overview, '2026-12-04', 1000)).toEqual([
      'Catalog inventory overview, number of catalog entities per kind and type, with the names of groups of up to 10 in brackets: 2 entities in total (inventory last changed 2026-12-04).\nResource: 2 (type vm: 2 [example-vm-00, example-vm-01])',
    ]);
  });

  it('splits a long overview with the same header on every part', () => {
    const kinds = ['API', 'Component', 'Domain', 'Resource', 'System'];
    const [overview] = buildInventory(
      kinds.flatMap(kind => [
        entity(kind, `${kind.toLowerCase()}-one`),
        entity(kind, `${kind.toLowerCase()}-two`),
      ]),
      { maxLine: 60 },
    );
    const chunks = inventoryChunks(overview, '2026-12-04', 60);
    expect(chunks.length).toBeGreaterThan(1);
    const lines: string[] = [];
    for (const [i, chunk] of chunks.entries()) {
      const [header, ...body] = chunk.split('\n');
      expect(header).toMatch(
        new RegExp(
          `^Catalog inventory overview, .*: 10 entities in total \\(inventory last changed 2026-12-04\\)\\. Part ${
            i + 1
          } of ${chunks.length}, items \\d+-\\d+:$`,
        ),
      );
      lines.push(...body);
    }
    expect(lines).toEqual(overview.items);
    expect(lines[0]).toBe('API: 2 [api-one, api-two]');
  });

  it('names the group and the total on every chunk', () => {
    const chunks = inventoryChunks(vmDoc(), '2026-12-04', 200);
    expect(chunks.length).toBeGreaterThan(1);
    const names: string[] = [];
    let first = 1;
    for (const [i, chunk] of chunks.entries()) {
      const [header, body] = chunk.split('\n');
      const items = body.split(', ');
      expect(header).toBe(
        `Catalog inventory, count and complete list of Resource entities of type vm: 37 in total (inventory last changed 2026-12-04). Part ${
          i + 1
        } of ${chunks.length}, items ${first}-${first + items.length - 1}:`,
      );
      expect(body.length).toBeLessThanOrEqual(200);
      first += items.length;
      names.push(...items);
    }
    // every name exactly once, in order
    expect(names).toEqual(vmDoc().items);
  });

  it('puts an item longer than the chunk size in its own chunk', () => {
    const doc = buildInventory([
      entity('System', 'a'.repeat(50)),
      entity('System', 'b'),
    ]).find(d => d.id === 'kind:System')!;
    expect(
      inventoryChunks(doc, '2026-12-04', 10).map(c => c.split('\n')[1]),
    ).toEqual(['a'.repeat(50), 'b']);
  });

  it('hashes without the date', () => {
    const doc = vmDoc();
    expect(JSON.stringify(inventoryHashContent(doc))).not.toContain('2026');
    expect(inventoryHashContent(doc)).toEqual(inventoryHashContent(vmDoc()));
  });
});
