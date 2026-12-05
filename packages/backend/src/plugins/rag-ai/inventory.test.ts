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
      labels: ['Component', 'Group', 'Resource', 'System', 'User'],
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
      'number of catalog entities per kind and type, with the names of groups of up to 2 in brackets where they fit',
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

  it('names the smallest groups first, while the overview stays one chunk', () => {
    const catalog2 = [
      entity('Resource', 'a-long-name-1', 'a'),
      entity('Resource', 'a-long-name-2', 'a'),
      entity('Resource', 'b', 'b'),
    ];
    const oneChunk = (chunkSize: number) => {
      const [overview] = buildInventory(catalog2, { chunkSize });
      const chunks = inventoryChunks(overview, '2026-12-04', chunkSize);
      expect(chunks).toHaveLength(1);
      expect(chunks[0].length).toBeLessThanOrEqual(chunkSize);
      return overview.items;
    };
    const roomy = buildInventory(catalog2, { chunkSize: 10000 })[0];
    const all = inventoryChunks(roomy, '2026-12-04', 10000)[0].length;
    expect(roomy.items).toEqual([
      'Resource: 3 (type a: 2 [a-long-name-1, a-long-name-2], type b: 1 [b])',
    ]);
    // one character short: the larger group loses its names, b keeps them
    expect(oneChunk(all - 1)).toEqual([
      'Resource: 3 (type a: 2, type b: 1 [b])',
    ]);
  });

  it('never drops counts, splitting by kind when they alone do not fit', () => {
    const kinds = ['API', 'Component', 'Domain', 'Resource', 'System'];
    const [overview] = buildInventory(
      kinds.flatMap(kind => [
        entity(kind, `${kind.toLowerCase()}-one`, 'x'),
        entity(kind, `${kind.toLowerCase()}-two`, 'y'),
      ]),
      { chunkSize: 60 },
    );
    expect(overview.items).toEqual(
      kinds.map(kind => `${kind}: 2 (type x: 1, type y: 1)`),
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
          } of ${chunks.length}: ${body.map(l => l.split(':')[0]).join(', ')}$`,
        ),
      );
      lines.push(...body);
    }
    expect(lines).toEqual(overview.items);
  });

  it('keeps a realistic overview in one chunk, small groups named', () => {
    const realistic = [
      ...vms(37),
      ...['a', 'b', 'c'].map(n =>
        entity('Resource', `cluster-${n}`, 'cluster'),
      ),
      ...['x', 'y'].map(n => entity('Resource', `bucket-${n}`, 'bucket')),
      ...Array.from({ length: 25 }, (_, i) =>
        entity('Component', `service-${i}`, 'service'),
      ),
      ...['web', 'docs', 'portal'].map(n => entity('Component', n, 'website')),
      entity('Component', 'lib-a', 'library'),
      ...['api-a', 'api-b', 'api-c'].map(n => entity('API', n, 'openapi')),
      ...['platform', 'core', 'edge', 'ops'].map(n => entity('System', n)),
      ...['infra', 'apps'].map(n => entity('Domain', n)),
      ...['team-a', 'team-b', 'team-c', 'team-d'].map(n =>
        entity('Group', n, 'team'),
      ),
      ...['order-admins', 'order-users'].map(n =>
        entity('Group', n, 'order-role'),
      ),
      ...Array.from({ length: 30 }, (_, i) =>
        entity('Template', `t-${i}`, 'vm'),
      ),
      ...Array.from({ length: 40 }, (_, i) => entity('User', `user-${i}`)),
      entity('Location', 'generated-1'),
    ];
    const [overview] = buildInventory(realistic, { chunkSize: 1000 });
    const chunks = inventoryChunks(overview, '2026-12-04', 1000);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].length).toBeLessThanOrEqual(1000);
    expect(overview.labels).toEqual([
      'API',
      'Component',
      'Domain',
      'Group',
      'Resource',
      'System',
      'Template',
      'User',
    ]);
    expect(overview.items).toEqual([
      'API: 3 (type openapi: 3 [api-a, api-b, api-c])',
      'Component: 29 (type library: 1 [lib-a], type service: 25, type website: 3 [docs, portal, web])',
      'Domain: 2 [apps, infra]',
      'Group: 6 (type order-role: 2 [order-admins, order-users], type team: 4 [team-a, team-b, team-c, team-d])',
      'Resource: 42 (type bucket: 2 [bucket-x, bucket-y], type cluster: 3 [cluster-a, cluster-b, cluster-c], type vm: 37)',
      'System: 4 [core, edge, ops, platform]',
      'Template: 30 (type vm: 30)',
      'User: 40',
    ]);
  });

  it('strips the characters that structure the overview from types', () => {
    expect(
      buildInventory([entity('Resource', 'x', 'a[b], c:d')]).map(d => d.id),
    ).toEqual([INVENTORY_OVERVIEW, 'kind:Resource/type:a b c d']);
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

describe('buildInventory with tags', () => {
  const tagged = (
    kind: string,
    name: string,
    type: string | undefined,
    tags: string[],
  ): Entity => ({
    ...entity(kind, name, type),
    metadata: { name, namespace: 'default', tags },
  });
  const catalog = [
    ...Array.from({ length: 5 }, (_, i) =>
      tagged('Resource', `vm-a${i}`, 'vm', ['platform-a', 'linux']),
    ),
    tagged('Resource', 'vm-b0', 'vm', ['Platform-B']),
    tagged('Resource', 'vm-x', 'vm', []),
    tagged('Resource', 'cluster-a', 'cluster', ['platform-a']),
    tagged('Resource', 'bucket-a', undefined, ['platform-a']),
    tagged('System', 'core', undefined, ['platform-a']),
    tagged('User', 'jane', undefined, ['platform-a']),
    tagged('Location', 'loc', undefined, ['platform-a']),
  ];
  const build = (tags: string[], chunkSize = 1000) =>
    buildInventory(catalog, { tags, chunkSize, inlineNames: 0 });

  it('adds no tag lists without configured tags', () => {
    expect(build([]).map(d => d.id)).toEqual([
      INVENTORY_OVERVIEW,
      'kind:Resource',
      'kind:Resource/type:cluster',
      'kind:Resource/type:vm',
      'kind:System',
    ]);
  });

  it('lists each kind and type per configured tag, never Users', () => {
    const docs = build(['platform-b', ' PLATFORM-A ', 'unused']).slice(1);
    expect(docs.map(d => [d.id, d.subject, d.total, d.items])).toEqual([
      ['kind:Resource', 'Resource entities without type', 1, ['bucket-a']],
      [
        'kind:Resource/tag:platform-a',
        'Resource entities without type with tag platform-a',
        1,
        ['bucket-a'],
      ],
      [
        'kind:Resource/type:cluster',
        'Resource entities of type cluster',
        1,
        ['cluster-a'],
      ],
      [
        'kind:Resource/type:cluster/tag:platform-a',
        'Resource entities of type cluster with tag platform-a',
        1,
        ['cluster-a'],
      ],
      [
        'kind:Resource/type:vm',
        'Resource entities of type vm',
        7,
        ['vm-a0', 'vm-a1', 'vm-a2', 'vm-a3', 'vm-a4', 'vm-b0', 'vm-x'],
      ],
      [
        'kind:Resource/type:vm/tag:platform-a',
        'Resource entities of type vm with tag platform-a',
        5,
        ['vm-a0', 'vm-a1', 'vm-a2', 'vm-a3', 'vm-a4'],
      ],
      [
        'kind:Resource/type:vm/tag:platform-b',
        'Resource entities of type vm with tag platform-b',
        1,
        ['vm-b0'],
      ],
      ['kind:System', 'System entities', 1, ['core']],
      [
        'kind:System/tag:platform-a',
        'System entities with tag platform-a',
        1,
        ['core'],
      ],
    ]);
  });

  it('heads every chunk of a tag list with the tag and its total', () => {
    const doc = build(['platform-a']).find(
      d => d.id === 'kind:Resource/type:vm/tag:platform-a',
    )!;
    const chunks = inventoryChunks(doc, '2026-12-04', 12);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk).toMatch(
        /^Catalog inventory, count and complete list of Resource entities of type vm with tag platform-a: 5 in total \(inventory last changed 2026-12-04\)\. Part \d of \d, items/,
      );
    }
  });

  it('adds the tag counts to the overview where they fit', () => {
    const [overview] = build(['platform-a', 'platform-b']);
    expect(overview.subject).toBe(
      'number of catalog entities per kind and type (and per tag)',
    );
    expect(overview.items).toEqual([
      'Resource: 9 (type cluster: 1, type vm: 7, without type: 1)',
      'System: 1',
      'User: 1',
      'Tag platform-a: 8 (Resource without type: 1, Resource type cluster: 1, Resource type vm: 5, System: 1)',
      'Tag platform-b: 1 (Resource type vm: 1)',
    ]);
    expect(overview.labels!.slice(-2)).toEqual([
      'tag platform-a',
      'tag platform-b',
    ]);
  });

  it('puts names before tag counts', () => {
    const named = buildInventory(catalog, { chunkSize: 10000 })[0];
    const length = inventoryChunks(named, '2026-12-04', 10000)[0].length;
    const [overview] = buildInventory(catalog, {
      tags: ['platform-a'],
      chunkSize: length,
    });
    // all names fit, the tag line does not; its list exists anyway
    expect(overview.items).toEqual(named.items);
    expect(
      buildInventory(catalog, { tags: ['platform-a'], chunkSize: length }).map(
        d => d.id,
      ),
    ).toContain('kind:Resource/type:vm/tag:platform-a');
  });

  it('skips a tag line that does not fit and tries the next', () => {
    const onlyB = build(['platform-b'], 10000)[0];
    const length = inventoryChunks(onlyB, '2026-12-04', 10000)[0].length;
    const [overview] = build(['platform-a', 'platform-b'], length);
    expect(overview.items.filter(i => i.startsWith('Tag '))).toEqual([
      'Tag platform-b: 1 (Resource type vm: 1)',
    ]);
  });

  it('never drops kind counts for tag counts', () => {
    const counts = build([])[0];
    const length = inventoryChunks(counts, '2026-12-04', 10000)[0].length;
    // room for the kind counts, not for a tag line
    const [overview] = build(['platform-a'], length + 20);
    expect(overview.items).toEqual(counts.items);
    expect(overview.subject).toBe(counts.subject);
    // the tag lists are there anyway
    expect(build(['platform-a'], length + 20).map(d => d.id)).toContain(
      'kind:Resource/type:vm/tag:platform-a',
    );
  });
});

describe('inventoryChunks', () => {
  const vmDoc = () =>
    buildInventory(vms(37)).find(d => d.id === 'kind:Resource/type:vm')!;

  it('fits a short list in one chunk', () => {
    const [overview] = buildInventory(vms(2));
    expect(inventoryChunks(overview, '2026-12-04', 1000)).toEqual([
      'Catalog inventory overview, number of catalog entities per kind and type, with the names of groups of up to 10 in brackets where they fit: 2 entities in total (inventory last changed 2026-12-04).\nResource: 2 (type vm: 2 [example-vm-00, example-vm-01])',
    ]);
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
