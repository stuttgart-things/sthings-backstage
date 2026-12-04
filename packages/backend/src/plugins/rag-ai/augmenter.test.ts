import { LoggerService } from '@backstage/backend-plugin-api';
import { Entity } from '@backstage/catalog-model';
import { ConfigReader } from '@backstage/config';
import { EmbeddingDoc, RoadieVectorStore } from '@roadiehq/rag-ai-node';
import {
  embeddingEntity,
  entityHeader,
  SthingsAugmentationIndexer,
  techDocsHeader,
} from './augmenter';

const vm: Entity = {
  apiVersion: 'backstage.io/v1alpha1',
  kind: 'Resource',
  metadata: {
    name: 'example-proxmox-vm',
    uid: 'u-1',
    etag: 'e-1',
    annotations: {
      'vm.stuttgart-things.com/status': 'running',
      'proxmox.stuttgart-things.com/ipv4': '10.0.0.1',
    },
  },
  spec: { type: 'vm', system: 'labda', owner: 'team-infrastructure' },
  relations: [{ type: 'partOf', targetRef: 'system:default/labda' }],
};

const template: Entity = {
  apiVersion: 'scaffolder.backstage.io/v1beta3',
  kind: 'Template',
  metadata: { name: 'request-vm', description: 'Requests a VM' },
  spec: {
    type: 'vm',
    parameters: [{ title: 'VM', properties: { name: { type: 'string' } } }],
    steps: [{ id: 'pr', action: 'publish:github:pull-request' }],
  },
};

describe('embeddingEntity', () => {
  it('drops ids, computed fields and the VM status', () => {
    expect(embeddingEntity({ ...vm, status: { items: [] } } as Entity)).toEqual(
      {
        apiVersion: 'backstage.io/v1alpha1',
        kind: 'Resource',
        metadata: {
          name: 'example-proxmox-vm',
          annotations: { 'proxmox.stuttgart-things.com/ipv4': '10.0.0.1' },
        },
        spec: { type: 'vm', system: 'labda', owner: 'team-infrastructure' },
      },
    );
  });

  it('drops the steps of templates, keeps their parameters', () => {
    expect(embeddingEntity(template).spec).toEqual({
      type: 'vm',
      parameters: template.spec!.parameters,
    });
  });

  it('keeps spec.steps of other kinds', () => {
    const component = { ...template, kind: 'Component' };
    expect(embeddingEntity(component).spec).toEqual(template.spec);
  });

  it('does not change the entity', () => {
    const copy = JSON.parse(JSON.stringify(vm));
    embeddingEntity(vm);
    expect(vm).toEqual(copy);
  });
});

describe('entityHeader', () => {
  it('names ref, kind, type and title', () => {
    expect(
      entityHeader({
        ...vm,
        metadata: { ...vm.metadata, title: 'Sandbox VM' },
      }),
    ).toBe(
      'Entity: resource:default/example-proxmox-vm (kind Resource, type vm, title Sandbox VM)',
    );
  });

  it('leaves out a missing type and a title equal to the name', () => {
    expect(
      entityHeader({
        apiVersion: 'backstage.io/v1alpha1',
        kind: 'Group',
        metadata: { name: 'team-a', namespace: 'ops', title: 'team-a' },
      }),
    ).toBe('Entity: group:ops/team-a (kind Group)');
  });

  it('ignores a spec.type that is not a string', () => {
    expect(
      entityHeader({ ...vm, spec: { ...vm.spec, type: { nested: 'vm' } } }),
    ).toBe('Entity: resource:default/example-proxmox-vm (kind Resource)');
  });

  it('puts the title on one line and caps it', () => {
    const header = (title: string) =>
      entityHeader({ ...vm, metadata: { ...vm.metadata, title } });
    expect(header('  Sandbox\n  VM\t one ')).toBe(
      'Entity: resource:default/example-proxmox-vm (kind Resource, type vm, title Sandbox VM one)',
    );
    const long = header('t'.repeat(500));
    expect(long).toContain(`title ${'t'.repeat(119)}…)`);
    expect(long).not.toContain('t'.repeat(120));
  });
});

describe('techDocsHeader', () => {
  const ref = 'component:default/svc';

  it('names entity, page and section', () => {
    expect(
      techDocsHeader({
        entityRef: ref,
        location: 'a/#b',
        title: 'Setup\nsteps',
      }),
    ).toBe('TechDocs of component:default/svc, page a/#b (Setup steps)');
  });

  it.each([undefined, '', '  '])('leaves out a title of %j', title => {
    expect(techDocsHeader({ entityRef: ref, location: 'a/#b', title })).toBe(
      'TechDocs of component:default/svc, page a/#b',
    );
  });
});

const newIndexer = (chunkSize: number, chunkOverlap = 0) =>
  new SthingsAugmentationIndexer({
    vectorStore: {
      connectEmbeddings: jest.fn(),
    } as unknown as RoadieVectorStore,
    catalogApi: {} as any,
    logger: { child: () => ({}) } as unknown as LoggerService,
    auth: {} as any,
    discovery: {} as any,
    config: new ConfigReader({
      ai: {
        embeddings: {
          chunkSize,
          chunkOverlap,
          openai: { openAiApiKey: 'k', modelName: 'm', batchSize: 128 },
        },
      },
    }),
  });

describe('SthingsAugmentationIndexer', () => {
  it('embeds the reduced entity in chunks of the configured size', async () => {
    const indexer = newIndexer(1000);

    const docs: EmbeddingDoc[] = await (
      indexer as any
    ).constructCatalogEmbeddingDocuments([vm, template], 'catalog');

    expect(docs.map(d => d.metadata)).toEqual([
      {
        splitId: '0',
        source: 'catalog',
        entityRef: 'resource:default/example-proxmox-vm',
        kind: 'Resource',
      },
      {
        splitId: '0',
        source: 'catalog',
        entityRef: 'template:default/request-vm',
        kind: 'Template',
      },
    ]);
    expect(docs[0].content).toBe(
      `${entityHeader(vm)}\n${JSON.stringify(embeddingEntity(vm))}`,
    );
    expect(docs[1].content).not.toContain('publish:github:pull-request');
  });

  it('starts every chunk of a split entity with its identity', async () => {
    const big: Entity = {
      ...vm,
      metadata: {
        ...vm.metadata,
        title: 'Sandbox VM',
        description: 'x '.repeat(400),
      },
    };
    const docs: EmbeddingDoc[] = await (
      newIndexer(200, 20) as any
    ).constructCatalogEmbeddingDocuments([big, template], 'catalog');

    const vmDocs = docs.filter(
      d => d.metadata.entityRef === 'resource:default/example-proxmox-vm',
    );
    expect(vmDocs.length).toBeGreaterThan(2);
    for (const doc of vmDocs) {
      expect(doc.content.split('\n')[0]).toBe(
        'Entity: resource:default/example-proxmox-vm (kind Resource, type vm, title Sandbox VM)',
      );
    }
    // Later chunks would not name the VM without the header.
    expect(vmDocs[vmDocs.length - 1].content.split('\n')[1]).not.toContain(
      'example-proxmox-vm',
    );
    for (const doc of docs.filter(d => d.metadata.kind === 'Template')) {
      expect(doc.content).toMatch(
        /^Entity: template:default\/request-vm \(kind Template, type vm\)\n/,
      );
    }
  });

  it('starts every TechDocs chunk with entity ref and page', async () => {
    const docs: EmbeddingDoc[] = await (
      newIndexer(100, 0) as any
    ).constructTechDocsEmbeddingDocuments(
      [
        {
          text: 'word '.repeat(100),
          entity: template,
          title: 'Usage',
          location: 'guide/#usage',
        },
      ],
      'tech-docs',
    );

    expect(docs.length).toBeGreaterThan(2);
    for (const doc of docs) {
      expect(doc.content.split('\n')[0]).toBe(
        'TechDocs of template:default/request-vm, page guide/#usage (Usage)',
      );
      expect(doc.metadata).toMatchObject({
        entityRef: 'template:default/request-vm',
        location: 'guide/#usage',
      });
    }
  });
});
