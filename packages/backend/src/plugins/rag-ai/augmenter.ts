import {
  AuthService,
  DiscoveryService,
  LoggerService,
} from '@backstage/backend-plugin-api';
import { CatalogApi } from '@backstage/catalog-client';
import { Entity, stringifyEntityRef } from '@backstage/catalog-model';
import { Config } from '@backstage/config';
import { OpenAIEmbeddings } from '@langchain/openai';
import {
  AugmentationOptions,
  DefaultVectorAugmentationIndexer,
  TechDocsDocument,
} from '@roadiehq/rag-ai-backend-retrieval-augmenter';
import {
  EmbeddingDoc,
  EmbeddingsSource,
  RoadieVectorStore,
} from '@roadiehq/rag-ai-node';
import { embeddingsFailedAttempt } from './errors';

/** Flips with the VM's power state (catalog-backend-module-sthings-vms). */
const VM_STATUS_ANNOTATION = 'vm.stuttgart-things.com/status';

/**
 * Version of the chunk text built here; part of the index fingerprint
 * (indexing.ts), so changing the format re-embeds everything once.
 * 2: identity header on every chunk.
 */
export const CHUNK_FORMAT_VERSION = 2;

/**
 * The LLM only sees the text of the retrieved chunks, not their metadata,
 * and only the first chunk of a split entity contains its name. So every
 * chunk starts with this line, e.g.
 * `Entity: resource:default/vm1 (kind Resource, type vm, title VM 1)`.
 */
export function entityHeader(entity: Entity): string {
  const details = [`kind ${entity.kind}`];
  const type = headerText(entity.spec?.type);
  if (type) {
    details.push(`type ${type}`);
  }
  const title = headerText(entity.metadata.title);
  if (title && title !== entity.metadata.name) {
    details.push(`title ${title}`);
  }
  return `Entity: ${stringifyEntityRef(entity)} (${details.join(', ')})`;
}

/** Same for a TechDocs chunk: entity ref, page location and section title. */
export function techDocsHeader(metadata: EmbeddingDoc['metadata']): string {
  const title = headerText(metadata.title);
  return `TechDocs of ${metadata.entityRef}, page ${headerText(
    metadata.location,
  )}${title ? ` (${title})` : ''}`;
}

/** Longest title or type in a header, in characters. */
const HEADER_TEXT_MAX = 120;

/** A string value on one line and capped, '' for anything else. */
function headerText(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > HEADER_TEXT_MAX
    ? `${text.slice(0, HEADER_TEXT_MAX - 1)}…`
    : text;
}

/**
 * The part of a catalog entity that is embedded and hashed.
 *
 * Left out is what costs embeddings without helping to answer questions:
 * - `etag`, `uid`: change on refresh or re-creation, carry no meaning.
 * - `relations`, `status`: computed by the catalog; adding a VM would
 *   re-embed its System and owner Group. Membership is still in each
 *   entity's own spec (`spec.system`, `spec.owner`).
 * - the VM status annotation: stale by the next question anyway.
 * - `spec.steps` of Templates: action wiring, the larger half of the big
 *   templates; title, description and parameters stay.
 */
export function embeddingEntity(entity: Entity): Entity {
  const { relations, status, ...rest } = entity as Entity & {
    status?: unknown;
  };
  const { etag, uid, annotations, ...metadata } = entity.metadata;
  const reduced: Entity = { ...rest, metadata };
  if (annotations) {
    const { [VM_STATUS_ANNOTATION]: vmStatus, ...kept } = annotations;
    reduced.metadata.annotations = kept;
  }
  if (entity.kind === 'Template' && entity.spec) {
    const { steps, ...spec } = entity.spec;
    reduced.spec = spec;
  }
  return reduced;
}

/**
 * Roadie's default indexer, embedding `embeddingEntity` instead of the full
 * catalog entity. The embeddings are set up as in Roadie's
 * RoadieOpenAiAugmenter (@roadiehq/rag-ai-backend-embeddings-openai), from
 * the same `ai.embeddings` config.
 */
export class SthingsAugmentationIndexer extends DefaultVectorAugmentationIndexer {
  /** The embeddings client, also used for the catalog inventory (indexing.ts). */
  readonly embeddings: OpenAIEmbeddings;

  constructor(options: {
    vectorStore: RoadieVectorStore;
    catalogApi: CatalogApi;
    logger: LoggerService;
    auth: AuthService;
    discovery: DiscoveryService;
    config: Config;
  }) {
    const { config, ...deps } = options;
    const embeddingsConfig = config.getOptionalConfig('ai.embeddings');
    const augmentationOptions: AugmentationOptions = {
      chunkSize: embeddingsConfig?.getOptionalNumber('chunkSize'),
      chunkOverlap: embeddingsConfig?.getOptionalNumber('chunkOverlap'),
      concurrencyLimit: embeddingsConfig?.getOptionalNumber('concurrencyLimit'),
    };
    // Read raw like Roadie does: batchSize must stay a number.
    const openAi = config.get('ai.embeddings.openai') as {
      openAiBaseUrl?: string;
      openAiApiKey?: string;
      batchSize?: number;
      modelName?: string;
      embeddingsDimensions?: number;
    };
    const embeddings = new OpenAIEmbeddings({
      configuration: { baseURL: openAi.openAiBaseUrl },
      openAIApiKey: openAi.openAiApiKey,
      batchSize: openAi.batchSize,
      modelName: openAi.modelName || 'text-embedding-3-small',
      dimensions: openAi.embeddingsDimensions,
      // No retries for inputs the provider rejects (errors.ts).
      onFailedAttempt: error => embeddingsFailedAttempt(error),
    });
    super({
      ...deps,
      logger: deps.logger.child({ label: 'roadie-openai-embeddings' }),
      augmentationOptions,
      embeddings,
    });
    this.embeddings = embeddings;
  }

  protected async constructCatalogEmbeddingDocuments(
    entities: Entity[],
    source: EmbeddingsSource,
  ): Promise<EmbeddingDoc[]> {
    const headers = new Map(
      entities.map(e => [stringifyEntityRef(e), entityHeader(e)]),
    );
    const docs = await super.constructCatalogEmbeddingDocuments(
      entities.map(embeddingEntity),
      source,
    );
    return docs.map(doc => ({
      ...doc,
      content: `${headers.get(doc.metadata.entityRef!)}\n${doc.content}`,
    }));
  }

  protected async constructTechDocsEmbeddingDocuments(
    documents: TechDocsDocument[],
    source: EmbeddingsSource,
  ): Promise<EmbeddingDoc[]> {
    const docs = await super.constructTechDocsEmbeddingDocuments(
      documents,
      source,
    );
    return docs.map(doc => ({
      ...doc,
      content: `${techDocsHeader(doc.metadata)}\n${doc.content}`,
    }));
  }
}
