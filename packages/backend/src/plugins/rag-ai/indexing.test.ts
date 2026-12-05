import { LoggerService } from '@backstage/backend-plugin-api';
import { CatalogApi } from '@backstage/catalog-client';
import { ConfigReader } from '@backstage/config';
import { AugmentationIndexer } from '@roadiehq/rag-ai-node';
import {
  DEFAULT_CATALOG_BATCH_SIZE,
  DEFAULT_INDEX_SCHEDULE,
  IndexingDeps,
  IndexState,
  readIndexFingerprint,
  readIndexingOptions,
  runIndexing,
  catalogFilter,
  TechDocsSection,
} from './indexing';
import { CHUNK_FORMAT_VERSION } from './augmenter';

describe('readIndexingOptions', () => {
  it('is on daily at 03:00 by default', () => {
    expect(readIndexingOptions(new ConfigReader({}))).toEqual({
      enabled: true,
      schedule: DEFAULT_INDEX_SCHEDULE,
      catalogBatchSize: DEFAULT_CATALOG_BATCH_SIZE,
      inventory: true,
      inventoryInlineNames: 10,
      inventoryTags: [],
    });
  });

  it('reads env strings', () => {
    expect(
      readIndexingOptions(
        new ConfigReader({
          ragAi: {
            indexing: {
              enabled: 'false',
              schedule: ' 0 4 * * 0 ',
              catalogBatchSize: '5',
              inventory: 'false',
              inventoryInlineNames: '0',
              inventoryTags: ' Proxmox, vsphere,,proxmox ',
            },
          },
        }),
      ),
    ).toEqual({
      enabled: false,
      schedule: '0 4 * * 0',
      catalogBatchSize: 5,
      inventory: false,
      inventoryInlineNames: 0,
      inventoryTags: ['proxmox', 'vsphere'],
    });
  });

  it.each(['', ' , ', []])('reads inventoryTags %p as none', inventoryTags => {
    expect(
      readIndexingOptions(
        new ConfigReader({ ragAi: { indexing: { inventoryTags } } }),
      ).inventoryTags,
    ).toEqual([]);
  });

  it.each([
    [['proxmox', ''], ['proxmox'], false],
    [['proxmox', null], ['proxmox'], false],
    [['proxmox', 3], ['proxmox'], true],
    [5, [], true],
    [{ a: 'b' }, [], true],
    ['', [], false],
  ])(
    'reads inventoryTags %p as %p (warning: %p)',
    (inventoryTags, expected, warns) => {
      const warn = jest.fn();
      expect(
        readIndexingOptions(
          new ConfigReader({ ragAi: { indexing: { inventoryTags } } } as any),
          { warn } as unknown as LoggerService,
        ).inventoryTags,
      ).toEqual(expected);
      expect(warn).toHaveBeenCalledTimes(warns ? 1 : 0);
    },
  );

  it('reads inventoryTags as a list', () => {
    expect(
      readIndexingOptions(
        new ConfigReader({
          ragAi: { indexing: { inventoryTags: ['Proxmox', ' ', 'vsphere'] } },
        }),
      ).inventoryTags,
    ).toEqual(['proxmox', 'vsphere']);
  });

  it.each([-1, 2.5, 'abc', ''])(
    'falls back from inventoryInlineNames %p with a warning',
    inventoryInlineNames => {
      const warn = jest.fn();
      expect(
        readIndexingOptions(
          new ConfigReader({ ragAi: { indexing: { inventoryInlineNames } } }),
          { warn } as unknown as LoggerService,
        ).inventoryInlineNames,
      ).toBe(10);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('must be an integer >= 0'),
      );
    },
  );

  it.each([0, -3, 2.5, 'abc', ''])(
    'falls back from catalogBatchSize %p with a warning',
    catalogBatchSize => {
      const warn = jest.fn();
      expect(
        readIndexingOptions(
          new ConfigReader({ ragAi: { indexing: { catalogBatchSize } } }),
          { warn } as unknown as LoggerService,
        ).catalogBatchSize,
      ).toBe(DEFAULT_CATALOG_BATCH_SIZE);
      expect(warn).toHaveBeenCalledTimes(1);
    },
  );
});

describe('readIndexFingerprint', () => {
  it('changes with the embeddings model', () => {
    const fingerprint = (modelName: string) =>
      readIndexFingerprint(
        new ConfigReader({ ai: { embeddings: { openai: { modelName } } } }),
      );
    expect(fingerprint('a')).not.toEqual(fingerprint('b'));
  });

  it('includes the chunk format version', () => {
    const config = new ConfigReader({
      ai: {
        embeddings: {
          chunkSize: 1000,
          chunkOverlap: 200,
          openai: { modelName: 'm' },
        },
      },
    });
    expect(readIndexFingerprint(config)).toBe(
      JSON.stringify([`chunks-v${CHUNK_FORMAT_VERSION}`, 'm', 1000, 200]),
    );
  });
});

type TestEntity = {
  apiVersion: string;
  kind: string;
  metadata: {
    name: string;
    namespace: string;
    etag: string;
    annotations?: Record<string, string>;
  };
  spec?: Record<string, unknown>;
  relations?: { type: string; targetRef: string }[];
};

const entity = (
  kind: string,
  name: string,
  { etag = '1', docs = false, spec = {} } = {},
): TestEntity => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind,
  metadata: {
    name,
    namespace: 'default',
    etag,
    ...(docs ? { annotations: { 'backstage.io/techdocs-ref': 'dir:.' } } : {}),
  },
  spec,
});

const refOf = (e: TestEntity) =>
  `${e.kind.toLowerCase()}:default/${e.metadata.name}`;

/** Does an entity match a Roadie entityFilter (one clause or a list)? */
const matches = (e: TestEntity, filter: any): boolean =>
  (Array.isArray(filter) ? filter : [filter]).some(
    (clause: Record<string, string | string[]>) =>
      e.kind === clause.kind &&
      (!clause['metadata.name'] ||
        [clause['metadata.name']].flat().includes(e.metadata.name)),
  );

function memoryState(): IndexState & { hashes: Map<string, string> } {
  const hashes = new Map<string, string>();
  return {
    hashes,
    load: async () => new Map(hashes),
    save: async (key, hash) => {
      hashes.set(key, hash);
    },
    remove: async key => {
      hashes.delete(key);
    },
  };
}

const initialEntities = () => [
  entity('Component', 'flux', { docs: true }),
  entity('Component', 'broken', { docs: true }),
  entity('System', 'platform'),
  entity('System', 'core'),
];

function setup() {
  let all = initialEntities();
  // What Roadie stored: one orphan from an earlier run.
  let indexed = [
    { source: 'tech-docs', entityRef: 'component:default/gone', kind: 'x' },
  ];

  const createEmbeddings = jest.fn(async (source: string, filter: any) => {
    const matched = all.filter(e => matches(e, filter));
    for (const e of matched) {
      indexed.push({ source, entityRef: refOf(e), kind: e.kind });
    }
    return matched.length;
  });
  const deleteDocuments = jest.fn(async () => {});
  const indexer = {
    createEmbeddings,
    deleteEmbeddings: jest.fn(),
    vectorStore: { deleteDocuments },
  } as unknown as AugmentationIndexer;

  const catalog = {
    getEntities: jest.fn(async () => ({ items: all })),
  } as unknown as CatalogApi;

  const docs = new Map<string, TechDocsSection[]>([
    ['flux', [{ location: 'index.html#a', text: 'A' }]],
  ]);
  const state = memoryState();
  const deps: IndexingDeps = {
    logger: {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
      child: jest.fn(),
    } as unknown as LoggerService,
    indexer,
    catalog,
    catalogToken: async () => 'token',
    buildTechDocs: async ({ name }) => docs.get(name) ?? [],
    listIndexed: async () => [...indexed],
    state,
    fingerprint: 'model-a',
  };
  return {
    deps,
    state,
    docs,
    createEmbeddings,
    deleteDocuments,
    setEntities: (entities: TestEntity[]) => {
      all = entities;
    },
    clearEmbeddings: () => {
      indexed = [];
    },
  };
}

const techDocsFilter = (name: string) => ({
  kind: 'Component',
  'metadata.namespace': 'default',
  'metadata.name': name,
});

describe('runIndexing', () => {
  it('indexes the catalog in batches, then TechDocs per entity', async () => {
    const { deps, createEmbeddings } = setup();
    const result = await runIndexing(deps);

    expect(createEmbeddings.mock.calls).toEqual([
      [
        'catalog',
        [
          { kind: 'Component', 'metadata.namespace': 'default' },
          { kind: 'System', 'metadata.namespace': 'default' },
        ],
      ],
      ['tech-docs', techDocsFilter('flux')],
    ]);
    expect(result).toMatchObject({ catalog: 4, techDocs: 1, unchanged: 0 });
  });

  it('keeps the embeddings of entities whose docs do not build', async () => {
    const { deps } = setup();
    const result = await runIndexing(deps);
    expect(result.skipped).toEqual(['component:default/broken']);
  });

  it('skips everything unchanged on the next run', async () => {
    const { deps, createEmbeddings } = setup();
    await runIndexing(deps);
    createEmbeddings.mockClear();

    const result = await runIndexing(deps);
    expect(createEmbeddings).not.toHaveBeenCalled();
    // 4 catalog entities + TechDocs of flux
    expect(result.unchanged).toBe(5);
  });

  it('ignores a changed etag', async () => {
    const { deps, createEmbeddings, setEntities } = setup();
    await runIndexing(deps);
    createEmbeddings.mockClear();

    setEntities(
      initialEntities().map(e => ({
        ...e,
        metadata: { ...e.metadata, etag: '2' },
      })),
    );
    await runIndexing(deps);
    expect(createEmbeddings).not.toHaveBeenCalled();
  });

  it('ignores changed relations', async () => {
    const { deps, createEmbeddings, setEntities } = setup();
    await runIndexing(deps);
    createEmbeddings.mockClear();

    setEntities(
      initialEntities().map(e => ({
        ...e,
        relations: [{ type: 'hasPart', targetRef: 'resource:default/vm-2' }],
      })),
    );
    await runIndexing(deps);
    expect(createEmbeddings).not.toHaveBeenCalled();
  });

  it('re-indexes only the changed and new entities', async () => {
    const { deps, createEmbeddings, docs, setEntities } = setup();
    await runIndexing(deps);
    createEmbeddings.mockClear();

    docs.set('flux', [{ location: 'index.html#a', text: 'A, edited' }]);
    setEntities([
      ...initialEntities().filter(e => e.metadata.name !== 'platform'),
      entity('System', 'platform', { spec: { status: 'running' } }),
      entity('Resource', 'vm-1'),
    ]);
    const result = await runIndexing(deps);

    expect(createEmbeddings.mock.calls).toEqual([
      [
        'catalog',
        [
          // the only Resource: matched by kind alone
          { kind: 'Resource', 'metadata.namespace': 'default' },
          {
            kind: 'System',
            'metadata.namespace': 'default',
            'metadata.name': ['platform'],
          },
        ],
      ],
      ['tech-docs', techDocsFilter('flux')],
    ]);
    expect(result).toMatchObject({ catalog: 2, techDocs: 1, unchanged: 3 });
  });

  it('re-indexes everything after a model change', async () => {
    const { deps, createEmbeddings } = setup();
    await runIndexing(deps);
    createEmbeddings.mockClear();

    await runIndexing({ ...deps, fingerprint: 'model-b' });
    expect(createEmbeddings).toHaveBeenCalledTimes(2);
  });

  it('re-indexes everything once after a chunk format change', async () => {
    const config = new ConfigReader({
      ai: {
        embeddings: {
          chunkSize: 1000,
          chunkOverlap: 200,
          openai: { modelName: 'm' },
        },
      },
    });
    const { deps, createEmbeddings } = setup();
    // Hashes stored before chunk format versions existed.
    await runIndexing({
      ...deps,
      fingerprint: JSON.stringify(['m', 1000, 200]),
    });
    createEmbeddings.mockClear();

    const current = { ...deps, fingerprint: readIndexFingerprint(config) };
    const first = await runIndexing(current);
    expect(first).toMatchObject({ catalog: 4, techDocs: 1, unchanged: 0 });

    createEmbeddings.mockClear();
    const second = await runIndexing(current);
    expect(createEmbeddings).not.toHaveBeenCalled();
    expect(second.unchanged).toBe(5);
  });

  it('re-indexes TechDocs whose section title changed', async () => {
    const { deps, docs, createEmbeddings } = setup();
    await runIndexing(deps);
    createEmbeddings.mockClear();

    docs.set('flux', [{ location: 'index.html#a', text: 'A', title: 'New' }]);
    await runIndexing(deps);
    expect(createEmbeddings.mock.calls).toEqual([
      ['tech-docs', techDocsFilter('flux')],
    ]);
  });

  it('re-indexes entities without embeddings despite a stored hash', async () => {
    const { deps, createEmbeddings, clearEmbeddings } = setup();
    await runIndexing(deps);
    createEmbeddings.mockClear();

    clearEmbeddings(); // e.g. TRUNCATE embeddings
    const result = await runIndexing(deps);
    expect(result).toMatchObject({ catalog: 4, techDocs: 1, unchanged: 0 });
  });

  it('retries a failed catalog call on the next run', async () => {
    const { deps, state, createEmbeddings } = setup();
    createEmbeddings.mockRejectedValueOnce(new Error('connection reset'));
    const result = await runIndexing(deps);

    expect(result.failed).toEqual([
      'catalog:component:default/flux',
      'catalog:component:default/broken',
      'catalog:system:default/platform',
      'catalog:system:default/core',
    ]);
    expect(result.techDocs).toBe(1);
    expect([...state.hashes.keys()]).toEqual([
      'tech-docs:component:default/flux',
    ]);

    createEmbeddings.mockClear();
    expect((await runIndexing(deps)).catalog).toBe(4);
  });

  it('removes embeddings and hashes of entities gone from the catalog', async () => {
    const { deps, state, deleteDocuments, setEntities } = setup();
    await runIndexing(deps);
    expect(state.hashes.has('catalog:system:default/core')).toBe(true);

    state.hashes.set('catalog:Component', 'old per-kind key');
    setEntities(initialEntities().filter(e => e.metadata.name !== 'core'));
    const result = await runIndexing(deps);

    expect(deleteDocuments).toHaveBeenCalledWith({
      filter: { source: 'tech-docs', entityRef: 'component:default/gone' },
    });
    expect(deleteDocuments).toHaveBeenCalledWith({
      filter: { source: 'catalog', entityRef: 'system:default/core' },
    });
    expect(result.removed).toEqual([
      'tech-docs:component:default/gone',
      'catalog:system:default/core',
    ]);
    expect(state.hashes.has('catalog:system:default/core')).toBe(false);
    expect(state.hashes.has('catalog:Component')).toBe(false);
  });

  it('removes nothing when the catalog comes back empty', async () => {
    const { deps, deleteDocuments, setEntities } = setup();
    setEntities([]);
    const result = await runIndexing(deps);

    expect(deleteDocuments).not.toHaveBeenCalled();
    expect(result.removed).toEqual([]);
  });
});

/** An error as the OpenAI client throws it. */
const apiError = (status: number, code?: string) =>
  Object.assign(new Error(`${status} provider says no`), { status, code });

describe('runIndexing with the catalog inventory', () => {
  type Row = { content: string; metadata: Record<string, string> };

  /** setup() plus an inventory store that keeps the inventory chunks. */
  function inventorySetup() {
    const base = setup();
    let rows: Row[] = [];
    const embed = jest.fn(async (texts: string[]) => texts.map(() => [0]));
    const replace = jest.fn(async (id: string, docs: Row[]) => {
      rows = [...rows.filter(r => r.metadata.inventory !== id), ...docs];
    });
    // removeOldInventory deletes through the vector store
    const deleteDocuments = jest.fn(
      async ({ filter }: { filter: Record<string, string> }) => {
        rows = rows.filter(
          r => !Object.entries(filter).every(([k, v]) => r.metadata[k] === v),
        );
      },
    );
    Object.assign(base.deps.indexer.vectorStore, { deleteDocuments });
    const listIndexed = base.deps.listIndexed;
    let day = 4;
    const deps: IndexingDeps = {
      ...base.deps,
      listIndexed: async () => [
        ...(await listIndexed()),
        ...rows.map(r => ({
          source: r.metadata.source,
          inventory: r.metadata.inventory,
        })),
      ],
      inventory: { chunkSize: 1000, embed, replace: replace as any },
      now: () => new Date(Date.UTC(2026, 11, day)),
    };
    return {
      ...base,
      deps,
      embed,
      replace,
      deleteDocuments,
      rows: () => rows,
      ids: () => rows.map(r => r.metadata.inventory),
      nextDay: () => {
        day += 1;
      },
      clearInventory: () => {
        rows = [];
      },
    };
  }

  const replacedIds = (replace: jest.Mock) =>
    replace.mock.calls.map(([id]) => id);
  const allIds = ['overview', 'kind:Component', 'kind:System'];

  it('embeds an overview and one document per kind, first', async () => {
    const { deps, embed, createEmbeddings, rows } = inventorySetup();
    const order: string[] = [];
    embed.mockImplementation(async (texts: string[]) => {
      order.push('inventory');
      return texts.map(() => [0]);
    });
    createEmbeddings.mockImplementation(async (source: string) => {
      order.push(source);
      return 1;
    });
    const result = await runIndexing(deps);

    expect(order).toEqual([
      'inventory',
      'inventory',
      'inventory',
      'catalog',
      'tech-docs',
    ]);
    expect(result.inventory).toBe(3);
    expect(rows().map(r => r.content)).toEqual([
      'Catalog inventory overview, number of catalog entities per kind and type, with the names of groups of up to 10 in brackets where they fit: 4 entities in total (inventory last changed 2026-12-04).\nComponent: 2 [broken, flux]\nSystem: 2 [core, platform]',
      'Catalog inventory, count and complete list of Component entities: 2 in total (inventory last changed 2026-12-04).\nbroken, flux',
      'Catalog inventory, count and complete list of System entities: 2 in total (inventory last changed 2026-12-04).\ncore, platform',
    ]);
    // no entityRef: no "Related Entities" link, no delete by entity
    expect(rows()[0].metadata).toEqual({
      source: 'catalog',
      inventory: 'overview',
      splitId: '0',
    });
  });

  it('keeps the inventory, and embeds nothing, while it does not change', async () => {
    const { deps, embed, replace, deleteDocuments, state, ids, nextDay } =
      inventorySetup();
    await runIndexing(deps);
    embed.mockClear();
    replace.mockClear();

    nextDay(); // the date alone does not re-embed
    const result = await runIndexing(deps);
    expect(embed).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    // not removed as orphans either
    expect(deleteDocuments).not.toHaveBeenCalledWith({
      filter: expect.objectContaining({ inventory: expect.anything() }),
    });
    expect(result.removed).toEqual(['tech-docs:component:default/gone']);
    expect(ids()).toEqual(allIds);
    expect(result.unchanged).toBe(5 + 3);
    expect([...state.hashes.keys()]).toEqual(
      expect.arrayContaining([
        ...allIds.map(id => `inventory:${id}`),
        'run:inventory-total',
      ]),
    );
  });

  it('re-embeds only the changed documents, dated on the change', async () => {
    const { deps, replace, setEntities, rows, nextDay } = inventorySetup();
    await runIndexing(deps);
    replace.mockClear();

    nextDay();
    setEntities([...initialEntities(), entity('System', 'edge')]);
    await runIndexing(deps);
    expect(replacedIds(replace)).toEqual(['overview', 'kind:System']);
    expect(rows().map(r => r.content.split('\n')[0])).toEqual([
      'Catalog inventory, count and complete list of Component entities: 2 in total (inventory last changed 2026-12-04).',
      'Catalog inventory overview, number of catalog entities per kind and type, with the names of groups of up to 10 in brackets where they fit: 5 entities in total (inventory last changed 2026-12-05).',
      'Catalog inventory, count and complete list of System entities: 3 in total (inventory last changed 2026-12-05).',
    ]);
  });

  describe('names of small groups in the overview', () => {
    const vmNames = (n: number) =>
      Array.from({ length: n }, (_, i) => `vm-${String(i).padStart(2, '0')}`);
    const withVms = (names: string[]) => [
      ...initialEntities(),
      ...names.map(n => entity('Resource', n, { spec: { type: 'vm' } })),
    ];

    it('re-embeds overview and list on a rename in a small group', async () => {
      const { deps, replace, setEntities, rows } = inventorySetup();
      await runIndexing(deps);
      replace.mockClear();

      setEntities([
        ...initialEntities().filter(e => e.metadata.name !== 'core'),
        entity('System', 'base'),
      ]);
      await runIndexing(deps);
      expect(replacedIds(replace)).toEqual(['overview', 'kind:System']);
      expect(
        rows().find(r => r.metadata.inventory === 'overview')!.content,
      ).toContain('\nSystem: 2 [base, platform]');
    });

    it('re-embeds only the list on a rename in a group over the limit', async () => {
      const { deps, replace, setEntities, rows } = inventorySetup();
      setEntities(withVms(vmNames(11)));
      await runIndexing(deps);
      expect(
        rows().find(r => r.metadata.inventory === 'overview')!.content,
      ).toContain('\nResource: 11 (type vm: 11)\n');
      replace.mockClear();

      setEntities(withVms([...vmNames(10), 'vm-renamed']));
      await runIndexing(deps);
      expect(replacedIds(replace)).toEqual(['kind:Resource/type:vm']);
    });

    it('re-embeds only the overview when the limit changes', async () => {
      const { deps, replace, rows } = inventorySetup();
      await runIndexing(deps);
      replace.mockClear();

      await runIndexing({
        ...deps,
        inventory: { ...deps.inventory!, inlineNames: 0 },
      });
      expect(replacedIds(replace)).toEqual(['overview']);
      expect(
        rows().find(r => r.metadata.inventory === 'overview')!.content,
      ).toContain('\nComponent: 2\nSystem: 2');
    });
  });

  it('adds tag lists for configured tags and removes them when unset', async () => {
    const { deps, replace, setEntities, ids, deleteDocuments } =
      inventorySetup();
    const vm = (name: string, tags: string[]) => {
      const e = entity('Resource', name, { spec: { type: 'vm' } });
      return { ...e, metadata: { ...e.metadata, tags } } as TestEntity;
    };
    setEntities([
      ...initialEntities(),
      vm('vm-1', ['platform-a']),
      vm('vm-2', ['platform-a']),
      vm('vm-3', ['platform-b']),
    ]);
    const tagged = {
      ...deps,
      inventory: { ...deps.inventory!, tags: ['platform-a'] },
    };
    await runIndexing(tagged);
    expect(ids()).toContain('kind:Resource/type:vm/tag:platform-a');
    expect(ids()).not.toContain('kind:Resource/type:vm/tag:platform-b');
    replace.mockClear();

    // unchanged: nothing embedded
    await runIndexing(tagged);
    expect(replace).not.toHaveBeenCalled();

    // tag no longer configured: list removed, overview without tag counts
    const result = await runIndexing(deps);
    expect(deleteDocuments).toHaveBeenCalledWith({
      filter: {
        source: 'catalog',
        inventory: 'kind:Resource/type:vm/tag:platform-a',
      },
    });
    expect(result.removed).toContain(
      'inventory:kind:Resource/type:vm/tag:platform-a',
    );
    expect(replacedIds(replace)).toEqual(['overview']);
    expect(ids().some(id => id.includes('/tag:'))).toBe(false);
  });

  it('removes the lists of a configured tag no entity carries any more', async () => {
    const { deps, setEntities, ids, rows } = inventorySetup();
    const vm = (name: string, tags: string[]) => {
      const e = entity('Resource', name, { spec: { type: 'vm' } });
      return { ...e, metadata: { ...e.metadata, tags } } as TestEntity;
    };
    const tagged = {
      ...deps,
      inventory: { ...deps.inventory!, tags: ['platform-a'] },
    };
    setEntities([...initialEntities(), vm('vm-1', ['platform-a'])]);
    await runIndexing(tagged);
    expect(ids()).toContain('kind:Resource/type:vm/tag:platform-a');

    setEntities([...initialEntities(), vm('vm-1', [])]);
    const result = await runIndexing(tagged);
    expect(result.removed).toContain(
      'inventory:kind:Resource/type:vm/tag:platform-a',
    );
    expect(ids().some(id => id.includes('/tag:'))).toBe(false);
    expect(
      rows().find(r => r.metadata.inventory === 'overview')!.content,
    ).not.toContain('Tag platform-a');
  });

  it('removes the document of a kind that is gone', async () => {
    const { deps, deleteDocuments, setEntities, state, ids } = inventorySetup();
    await runIndexing(deps);

    setEntities([
      ...initialEntities().filter(e => e.kind !== 'System'),
      entity('API', 'x'),
    ]);
    const result = await runIndexing(deps);
    expect(deleteDocuments).toHaveBeenCalledWith({
      filter: { source: 'catalog', inventory: 'kind:System' },
    });
    expect(result.removed).toContain('inventory:kind:System');
    expect(ids().sort()).toEqual(['kind:API', 'kind:Component', 'overview']);
    expect(state.hashes.has('inventory:kind:System')).toBe(false);
  });

  it.each([
    ['empty', []],
    ['Locations only', [entity('Location', 'generated-1')]],
  ])(
    'keeps the stored inventory when the catalog is %s',
    async (_, entities) => {
      const { deps, embed, deleteDocuments, setEntities, state, ids } =
        inventorySetup();
      await runIndexing(deps);
      embed.mockClear();

      setEntities(entities);
      const result = await runIndexing(deps);
      expect(embed).not.toHaveBeenCalled();
      expect(deleteDocuments).not.toHaveBeenCalledWith({
        filter: expect.objectContaining({ inventory: expect.anything() }),
      });
      expect(result.removed).not.toContain('inventory:overview');
      expect(ids()).toEqual(allIds);
      expect(state.hashes.has('inventory:kind:System')).toBe(true);
      expect(deps.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('keeping the stored inventory'),
      );
    },
  );

  it('keeps the inventory for one run when the count halves', async () => {
    const { deps, replace, setEntities, state, ids, rows } = inventorySetup();
    await runIndexing(deps); // 4 entities
    replace.mockClear();

    setEntities([entity('Component', 'flux')]); // 1 entity
    const first = await runIndexing(deps);
    expect(replace).not.toHaveBeenCalled();
    expect(first.removed).not.toContain('inventory:kind:System');
    expect(ids()).toEqual(allIds);
    expect(deps.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('dropped from 4 to 1'),
    );

    // the next run accepts the smaller catalog
    const second = await runIndexing(deps);
    expect(replacedIds(replace)).toEqual(['overview', 'kind:Component']);
    expect(second.removed).toContain('inventory:kind:System');
    expect(rows()[0].content).toContain(': 1 entities in total');
    expect(state.hashes.get('run:inventory-total')).toBe('1');
    expect(state.hashes.has('run:inventory-shrunk')).toBe(false);
  });

  it('accepts a count that drops by half or less', async () => {
    const { deps, replace, setEntities } = inventorySetup();
    await runIndexing(deps); // 4 entities
    replace.mockClear();

    setEntities(initialEntities().filter(e => e.kind !== 'System')); // 2
    await runIndexing(deps);
    expect(replacedIds(replace)).toEqual(['overview']);
  });

  it('re-embeds an inventory without embeddings despite a stored hash', async () => {
    const { deps, replace, clearInventory } = inventorySetup();
    await runIndexing(deps);
    replace.mockClear();

    clearInventory(); // e.g. TRUNCATE embeddings
    await runIndexing(deps);
    expect(replacedIds(replace)).toEqual(allIds);
  });

  it('re-embeds the inventory after a model change', async () => {
    const { deps, replace } = inventorySetup();
    await runIndexing(deps);
    replace.mockClear();

    await runIndexing({ ...deps, fingerprint: 'model-b' });
    expect(replace).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['failed', new Error('connection reset')],
    ['rejected', apiError(422)],
  ])(
    'keeps the old chunks of a %s document and retries it',
    async (outcome, error) => {
      const { deps, embed, replace, setEntities, state, rows } =
        inventorySetup();
      await runIndexing(deps);
      const before = rows().find(r => r.metadata.inventory === 'kind:System');
      replace.mockClear();

      setEntities([...initialEntities(), entity('System', 'edge')]);
      embed.mockImplementation(async (texts: string[]) => {
        if (texts[0].includes('System entities')) {
          throw error;
        }
        return texts.map(() => [0]);
      });
      const result = await runIndexing(deps);
      expect(result[outcome as 'failed' | 'rejected']).toEqual([
        'inventory:kind:System',
      ]);
      expect(result).toMatchObject({ inventory: 1, catalog: 1, techDocs: 0 });
      expect(rows().find(r => r.metadata.inventory === 'kind:System')).toBe(
        before,
      );
      expect(state.hashes.has('inventory:kind:System')).toBe(false);

      embed.mockImplementation(async (texts: string[]) => texts.map(() => [0]));
      replace.mockClear();
      await runIndexing(deps);
      expect(replacedIds(replace)).toEqual(['kind:System']);
    },
  );

  it('stops the run at a rate limit, keeping the old chunks', async () => {
    const { deps, embed, createEmbeddings, ids } = inventorySetup();
    await runIndexing(deps);
    createEmbeddings.mockClear();

    embed.mockRejectedValueOnce(apiError(429));
    const result = await runIndexing({ ...deps, fingerprint: 'model-b' });
    expect(result.stopped).toBe('rate-limit');
    expect(createEmbeddings).not.toHaveBeenCalled();
    expect(ids()).toEqual(allIds);
  });

  it('embeds nothing and removes the stored inventory when switched off', async () => {
    const { deps, embed, state, rows } = inventorySetup();
    await runIndexing(deps);
    embed.mockClear();

    const result = await runIndexing({ ...deps, inventory: undefined });
    expect(embed).not.toHaveBeenCalled();
    expect(result.inventory).toBe(0);
    expect(rows()).toEqual([]);
    expect(result.removed).toEqual([
      'tech-docs:component:default/gone',
      ...allIds.map(id => `inventory:${id}`),
    ]);
    expect(
      [...state.hashes.keys()].filter(
        k => k.startsWith('inventory:') || k.startsWith('run:inventory'),
      ),
    ).toEqual([]);
  });
});

describe('catalogFilter', () => {
  it('lists names only for partly changed groups', () => {
    const all = [
      entity('Component', 'a'),
      entity('Component', 'b'),
      entity('API', 'x'),
    ];
    expect(catalogFilter([all[1], all[2]] as any, all as any)).toEqual([
      {
        kind: 'Component',
        'metadata.namespace': 'default',
        'metadata.name': ['b'],
      },
      { kind: 'API', 'metadata.namespace': 'default' },
    ]);
  });
});

describe('runIndexing with a provider that refuses some requests', () => {
  /**
   * Fake indexer: like Roadie, deletes the embeddings of all matched
   * entities first, then fails the whole call if one of them is refused.
   */
  function refusingSetup({
    names,
    rejected = [],
    rateLimitAtCall,
    batchSize,
    docs = [],
    docsRejected = [],
  }: {
    names: string[];
    rejected?: string[];
    rateLimitAtCall?: number;
    batchSize: number;
    docs?: string[];
    docsRejected?: string[];
  }) {
    const all = names.map(n =>
      entity('Component', n, { docs: docs.includes(n) }),
    );
    let stored: { source: string; entityRef: string; kind: string }[] = [];
    let calls = 0;
    const createEmbeddings = jest.fn(async (source: string, filter: any) => {
      calls += 1;
      const matched = all.filter(e => matches(e, filter));
      const refs = matched.map(refOf);
      stored = stored.filter(
        s => !(s.source === source && refs.includes(s.entityRef)),
      );
      if (calls === rateLimitAtCall) {
        throw apiError(429);
      }
      const refused = source === 'catalog' ? rejected : docsRejected;
      if (matched.some(e => refused.includes(e.metadata.name))) {
        throw apiError(422);
      }
      for (const ref of refs) {
        stored.push({ source, entityRef: ref, kind: 'Component' });
      }
      return matched.length;
    });
    const state = memoryState();
    const warn = jest.fn();
    const info = jest.fn();
    const deps: IndexingDeps = {
      logger: { info, warn, error: jest.fn(), debug: jest.fn() } as any,
      indexer: {
        createEmbeddings,
        vectorStore: { deleteDocuments: jest.fn() },
      } as unknown as AugmentationIndexer,
      catalog: {
        getEntities: async () => ({ items: all }),
      } as unknown as CatalogApi,
      catalogToken: async () => 'token',
      buildTechDocs: async () => [{ location: 'index.html#a', text: 'A' }],
      listIndexed: async () => [...stored],
      state,
      fingerprint: 'model-a',
      catalogBatchSize: batchSize,
    };
    const catalogCalls = () =>
      createEmbeddings.mock.calls.filter(([source]) => source === 'catalog');
    return { deps, state, warn, info, createEmbeddings, catalogCalls };
  }

  const names = (n: number) =>
    Array.from({ length: n }, (_, i) => `c${String(i).padStart(2, '0')}`);
  const catalogKey = (name: string) => `catalog:component:default/${name}`;

  it.each([
    { case: 'one bad entity', n: 6, batchSize: 3, rejected: ['c01'] },
    {
      case: 'bad entities in two batches',
      n: 6,
      batchSize: 3,
      rejected: ['c00', 'c05'],
    },
    {
      case: 'the only entity of a batch',
      n: 5,
      batchSize: 2,
      rejected: ['c04'],
    },
    { case: 'a whole batch', n: 4, batchSize: 2, rejected: ['c02', 'c03'] },
    {
      case: 'one bad entity, batch of 1',
      n: 3,
      batchSize: 1,
      rejected: ['c01'],
    },
  ])(
    'skips only the rejected entities: $case',
    async ({ n, batchSize, rejected }) => {
      const { deps, state, warn, info } = refusingSetup({
        names: names(n),
        rejected,
        batchSize,
      });
      const result = await runIndexing(deps);

      const good = names(n).filter(name => !rejected.includes(name));
      expect(result.catalog).toBe(good.length);
      expect(result.rejected.sort()).toEqual(rejected.map(catalogKey).sort());
      expect(result.failed).toEqual([]);
      expect(result.stopped).toBeUndefined();
      // hashes only for what was indexed
      expect([...state.hashes.keys()].sort()).toEqual(good.map(catalogKey));
      for (const name of rejected) {
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining(
            `catalog:component:default/${name} rejected by the embeddings provider (Error 422)`,
          ),
        );
      }
      // no provider message in the logs
      expect(warn.mock.calls.flat().join()).not.toContain('provider says no');
      expect(info.mock.calls.at(-1)?.[0]).toContain(
        `rejected ${rejected.length} (`,
      );

      // the next run only retries the rejected entities
      const next = await runIndexing(deps);
      expect(next.catalog).toBe(0);
      expect(next.unchanged).toBe(good.length);
      expect(next.rejected.sort()).toEqual(rejected.map(catalogKey).sort());
    },
  );

  it.each([1, 2, 3, 7, 20])('respects batch size %p', async batchSize => {
    const { deps, catalogCalls } = refusingSetup({
      names: names(7),
      batchSize,
    });
    await runIndexing(deps);

    expect(catalogCalls()).toHaveLength(Math.ceil(7 / batchSize));
    const batches = catalogCalls().map(([, filter]) => filter);
    // one clause per kind and namespace, names listed unless the batch is
    // the whole group
    for (const [i, filter] of batches.entries()) {
      const expected = names(7).slice(i * batchSize, (i + 1) * batchSize);
      expect(filter).toEqual([
        {
          kind: 'Component',
          'metadata.namespace': 'default',
          ...(expected.length === 7 ? {} : { 'metadata.name': expected }),
        },
      ]);
    }
  });

  it('groups a batch by kind and namespace', async () => {
    const all = [
      entity('System', 's1'),
      entity('Component', 'a'),
      entity('System', 's2'),
      entity('Component', 'b'),
      entity('API', 'x'),
    ];
    const createEmbeddings = jest.fn(async () => 1);
    await runIndexing({
      logger: { info: jest.fn(), warn: jest.fn() } as any,
      indexer: { createEmbeddings } as unknown as AugmentationIndexer,
      catalog: {
        getEntities: async () => ({ items: all }),
      } as unknown as CatalogApi,
      catalogToken: async () => 'token',
      buildTechDocs: async () => [],
      listIndexed: async () => [],
      state: memoryState(),
      fingerprint: 'model-a',
      catalogBatchSize: 3,
    });
    expect(createEmbeddings.mock.calls).toEqual([
      [
        'catalog',
        [
          { kind: 'API', 'metadata.namespace': 'default' },
          { kind: 'Component', 'metadata.namespace': 'default' },
        ],
      ],
      ['catalog', [{ kind: 'System', 'metadata.namespace': 'default' }]],
    ]);
  });

  it('stops the run at a rate limit', async () => {
    const { deps, state, warn, createEmbeddings, catalogCalls } = refusingSetup(
      {
        names: names(6),
        docs: ['c00'],
        batchSize: 2,
        rateLimitAtCall: 2,
      },
    );
    const result = await runIndexing(deps);

    expect(result.stopped).toBe('rate-limit');
    // batch 3 and the TechDocs are not tried
    expect(createEmbeddings).toHaveBeenCalledTimes(2);
    expect(catalogCalls()).toHaveLength(2);
    expect(result.catalog).toBe(2);
    expect(result.failed).toEqual([]);
    expect([...state.hashes.keys()]).toEqual([
      catalogKey('c00'),
      catalogKey('c01'),
      'run:rate-limited',
    ]);
    expect(
      warn.mock.calls.filter(([m]) => String(m).includes('rate limit')),
    ).toHaveLength(1);

    // the next run picks up the rest, TechDocs first
    createEmbeddings.mockClear();
    const next = await runIndexing(deps);
    expect(next).toMatchObject({ catalog: 4, techDocs: 1, unchanged: 2 });
    expect(createEmbeddings.mock.calls.map(([source]) => source)).toEqual([
      'tech-docs',
      'catalog',
      'catalog',
    ]);
    expect(state.hashes.has('run:rate-limited')).toBe(false);

    // and the one after that is back to catalog first
    createEmbeddings.mockClear();
    await runIndexing(deps);
    expect(createEmbeddings).not.toHaveBeenCalled();
  });

  it('keeps the hashes of TechDocs not tried after a rate limit', async () => {
    const { deps, state } = refusingSetup({
      names: names(3),
      docs: ['c00', 'c01', 'c02'],
      batchSize: 5,
    });
    await runIndexing(deps);
    expect(state.hashes.size).toBe(6);

    // c01's TechDocs changed; the rate limit hits them
    const rateLimited = {
      ...deps,
      buildTechDocs: async ({ name }: { name: string }) => [
        { location: 'index.html#a', text: name === 'c01' ? 'B' : 'A' },
      ],
      indexer: {
        createEmbeddings: jest.fn(async () => {
          throw apiError(429);
        }),
      } as unknown as AugmentationIndexer,
    };
    const result = await runIndexing(rateLimited);
    expect(result.stopped).toBe('rate-limit');
    expect([...state.hashes.keys()].sort()).toEqual([
      catalogKey('c00'),
      catalogKey('c01'),
      catalogKey('c02'),
      'run:rate-limited',
      'tech-docs:component:default/c00',
      'tech-docs:component:default/c02',
    ]);
  });

  it('skips rejected TechDocs and goes on', async () => {
    const { deps, state } = refusingSetup({
      names: names(3),
      docs: ['c00', 'c01', 'c02'],
      docsRejected: ['c01'],
      batchSize: 5,
    });
    const result = await runIndexing(deps);

    expect(result).toMatchObject({
      catalog: 3,
      techDocs: 2,
      rejected: ['tech-docs:component:default/c01'],
      failed: [],
    });
    expect(result.stopped).toBeUndefined();
    expect(state.hashes.has('tech-docs:component:default/c01')).toBe(false);
    expect(state.hashes.has('tech-docs:component:default/c02')).toBe(true);
  });

  it('lists at most 10 rejected refs in the summary', async () => {
    const { deps, info } = refusingSetup({
      names: names(12),
      docs: names(12),
      docsRejected: names(12),
      batchSize: 20,
    });
    const result = await runIndexing(deps);
    // threshold 10: the 11th rejection stops the run
    expect(result.rejected).toHaveLength(11);
    expect(result.stopped).toBe('rejections');
    const summary = info.mock.calls.at(-1)?.[0] as string;
    expect(summary).toContain('rejected 11 (tech-docs:component:default/c00, ');
    expect(summary).toContain(', +1 more)');
  });

  it('skips two bad entities in different halves of a batch', async () => {
    const { deps } = refusingSetup({
      names: names(20),
      rejected: ['c02', 'c15'],
      batchSize: 20,
    });
    const result = await runIndexing(deps);

    expect(result.stopped).toBeUndefined();
    expect(result.catalog).toBe(18);
    expect(result.rejected).toEqual([catalogKey('c02'), catalogKey('c15')]);
  });

  it.each([
    // batch size, threshold max(3, min(10, batch size))
    [1, 3],
    [5, 5],
    [10, 10],
    [50, 10],
  ])(
    'stops after more than max(3, min(10, %p)) = %p rejected entities',
    async (batchSize, threshold) => {
      const { deps, warn } = refusingSetup({
        names: names(30),
        docs: ['c00'],
        rejected: names(30),
        batchSize,
      });
      const result = await runIndexing(deps);

      expect(result.stopped).toBe('rejections');
      expect(result.rejected).toEqual(names(threshold + 1).map(catalogKey));
      expect(result.techDocs).toBe(0);
      expect(
        warn.mock.calls.filter(([m]) => String(m).includes('stopping')),
      ).toHaveLength(1);
    },
  );

  it.each([
    [apiError(500), false],
    [new Error('connection reset'), true],
  ])(
    'logs the message of a failed call only without HTTP status: %p',
    async (error, withMessage) => {
      const { deps, warn, createEmbeddings } = refusingSetup({
        names: names(2),
        batchSize: 5,
      });
      createEmbeddings.mockRejectedValueOnce(error);
      const result = await runIndexing(deps);

      expect(result.failed).toEqual(names(2).map(catalogKey));
      const logged = warn.mock.calls.flat().join();
      expect(logged).toContain('catalog (2 entities) failed');
      expect(logged.includes((error as Error).message)).toBe(withMessage);
    },
  );
});
