import { createHash } from 'crypto';
import { LoggerService } from '@backstage/backend-plugin-api';
import { CatalogApi } from '@backstage/catalog-client';
import { Config } from '@backstage/config';
import { Entity, stringifyEntityRef } from '@backstage/catalog-model';
import {
  AugmentationIndexer,
  EmbeddingsSource,
  EntityFilterShape,
} from '@roadiehq/rag-ai-node';
import { embeddingEntity } from './augmenter';

export const DEFAULT_INDEX_SCHEDULE = '0 3 * * *';
export const DEFAULT_CATALOG_BATCH_SIZE = 20;
/** Rejected refs listed in the summary log line; the rest are counted. */
const SUMMARY_REFS = 10;

const TECHDOCS_REF_ANNOTATION = 'backstage.io/techdocs-ref';

export type RagAiIndexingOptions = {
  enabled: boolean;
  /** Crontab string, evaluated in the pod's time zone (usually UTC). */
  schedule: string;
  /** Catalog entities per createEmbeddings call. */
  catalogBatchSize: number;
};

export function readIndexingOptions(config: Config): RagAiIndexingOptions {
  const indexing = config.getOptionalConfig('ragAi.indexing');
  const batchSize = indexing?.getOptionalNumber('catalogBatchSize');
  return {
    enabled: indexing?.getOptionalBoolean('enabled') ?? true,
    schedule:
      indexing?.getOptionalString('schedule')?.trim() || DEFAULT_INDEX_SCHEDULE,
    catalogBatchSize:
      batchSize !== undefined && Number.isInteger(batchSize) && batchSize > 0
        ? batchSize
        : DEFAULT_CATALOG_BATCH_SIZE,
  };
}

/**
 * The embeddings settings a slice's hash depends on: changing the model or
 * the chunking re-indexes everything on the next run.
 */
export function readIndexFingerprint(config: Config): string {
  const embeddings = config.getOptionalConfig('ai.embeddings');
  return JSON.stringify([
    embeddings?.getOptionalString('openai.modelName'),
    embeddings?.getOptionalNumber('chunkSize'),
    embeddings?.getOptionalNumber('chunkOverlap'),
  ]);
}

/** A TechDocs search index section, as Roadie indexes it. */
export type TechDocsSection = { location: string; text: string };

/** Hash of the content last indexed per slice (`catalog:<kind>`, `tech-docs:<ref>`). */
export type IndexState = {
  load: () => Promise<Map<string, string>>;
  save: (key: string, hash: string) => Promise<void>;
  remove: (key: string) => Promise<void>;
};

/** What the indexing run needs; module.ts wires the real services. */
export type IndexingDeps = {
  logger: LoggerService;
  indexer: AugmentationIndexer;
  catalog: CatalogApi;
  /** Token for calls to the catalog. */
  catalogToken: () => Promise<string>;
  /**
   * Builds the TechDocs of an entity (techdocs `/sync`) and returns the
   * sections of its search index (none when the build failed).
   */
  buildTechDocs: (ref: EntityName) => Promise<TechDocsSection[]>;
  /** source, entityRef and kind of all stored embeddings. */
  listIndexed: () => Promise<
    { source: string; entityRef: string; kind: string }[]
  >;
  state: IndexState;
  /** See readIndexFingerprint. */
  fingerprint: string;
  /** Catalog entities per createEmbeddings call, see readIndexingOptions. */
  catalogBatchSize?: number;
};

export type EntityName = { kind: string; namespace: string; name: string };

export type IndexingResult = {
  catalog: number;
  techDocs: number;
  /** Catalog entities and TechDocs whose content did not change. */
  unchanged: number;
  /** TechDocs that did not build; their old embeddings are kept. */
  skipped: string[];
  /**
   * `catalog:<ref>` and `tech-docs:<ref>` the embeddings provider rejected
   * (e.g. 422 from a content filter); the others were indexed.
   */
  rejected: string[];
  /** `catalog:<ref>` and `tech-docs:<ref>` whose call failed otherwise. */
  failed: string[];
  /** The provider's rate limit stopped the run; the rest is left for the next one. */
  rateLimited: boolean;
  removed: string[];
};

/** How an embeddings call failed, see classifyError. */
export type ErrorClass = 'rate-limit' | 'rejected' | 'other';

/**
 * HTTP status of an error from the OpenAI client (also as wrapped by
 * LangChain), if it has one.
 */
export function errorStatus(e: unknown): number | undefined {
  if (!e || typeof e !== 'object') {
    return undefined;
  }
  const err = e as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
  };
  for (const status of [err.status, err.statusCode, err.response?.status]) {
    if (typeof status === 'number') {
      return status;
    }
  }
  return undefined;
}

/**
 * - `rate-limit` (429): LangChain has already retried with backoff, further
 *   requests of this run would fail as well.
 * - `rejected` (413, 422): the provider refused this input (e.g. content
 *   safety screening, too large); other inputs go through.
 * - `other`: anything else (network, 5xx, database, ...).
 */
export function classifyError(e: unknown): ErrorClass {
  const status = errorStatus(e);
  const code = (e as { lc_error_code?: unknown } | undefined)?.lc_error_code;
  if (status === 429 || code === 'MODEL_RATE_LIMIT') {
    return 'rate-limit';
  }
  if (status === 413 || status === 422) {
    return 'rejected';
  }
  return 'other';
}

/** Error name and status for the log, without the message (may quote input). */
function describeError(e: unknown): string {
  const status = errorStatus(e);
  const name = e instanceof Error ? e.constructor.name || e.name : typeof e;
  return status === undefined ? name : `${name} ${status}`;
}

/** Thrown inside the run when the provider rate-limits; ends it early. */
class RateLimited extends Error {}

/**
 * Re-creates the RAG-AI embeddings of the catalog and of all TechDocs.
 *
 * Every embeddings request counts against the provider's rate limit, so
 * only what changed since the last successful run is re-indexed: each
 * catalog entity (in the reduced form that is embedded, see embeddingEntity)
 * and each TechDocs entity has a content hash, and an entity is re-indexed
 * when the hash differs or it has no embeddings.
 *
 * Roadie's createEmbeddings deletes the embeddings of the matched entities
 * before it creates new ones, so a failed call loses them until the next
 * run: the hashes of its entities are removed. Changed catalog entities go
 * in batches of `catalogBatchSize`; a batch the provider rejects (422) is
 * split in halves until the rejected entities are found, which are skipped.
 * TechDocs go one entity at a time, and an entity whose docs do not build
 * keeps its old embeddings. A rate limit (429) ends the run early. Embeddings
 * of entities gone from the catalog are removed.
 */
export async function runIndexing(deps: IndexingDeps): Promise<IndexingResult> {
  const { logger, catalog } = deps;
  const batchSize = deps.catalogBatchSize ?? DEFAULT_CATALOG_BATCH_SIZE;
  const result: IndexingResult = {
    catalog: 0,
    techDocs: 0,
    unchanged: 0,
    skipped: [],
    rejected: [],
    failed: [],
    rateLimited: false,
    removed: [],
  };
  const hashes = await deps.state.load();
  const indexed = await deps.listIndexed();
  const isIndexed = (source: string, entityRef: string) =>
    indexed.some(e => e.source === source && e.entityRef === entityRef);
  const hashOf = (content: unknown) =>
    createHash('sha256')
      .update(deps.fingerprint)
      .update(JSON.stringify(content))
      .digest('hex');
  const forget = (key: string) => deps.state.remove(key).catch(() => {});
  const rateLimited = (what: string) => {
    logger.warn(
      `RAG-AI indexing: embeddings rate limit hit at ${what}, stopping this run; ` +
        `the rest is indexed on the next run`,
    );
    result.rateLimited = true;
    return new RateLimited();
  };

  const { items: entities } = await catalog.getEntities(
    {},
    { token: await deps.catalogToken() },
  );
  const withDocs = entities.filter(
    e => e.metadata.annotations?.[TECHDOCS_REF_ANNOTATION],
  );
  // State keys of this run; all others belong to entities gone from the
  // catalog (or to an older key format) and are dropped at the end.
  const seen = new Set<string>([
    ...entities.map(e => `catalog:${stringifyEntityRef(e)}`),
    ...withDocs.map(e => `tech-docs:${stringifyEntityRef(e)}`),
  ]);

  // Catalog: changed entities in batches, grouped by kind and namespace so
  // that the filters stay short.
  const changed: { entity: Entity; ref: string; hash: string }[] = [];
  for (const entity of entities) {
    const ref = stringifyEntityRef(entity);
    const hash = hashOf(embeddingEntity(entity));
    if (isIndexed('catalog', ref) && hashes.get(`catalog:${ref}`) === hash) {
      result.unchanged += 1;
    } else {
      changed.push({ entity, ref, hash });
    }
  }
  const groupOf = ({ entity }: { entity: Entity }) =>
    `${entity.kind}/${entity.metadata.namespace ?? 'default'}`;
  changed.sort((a, b) => groupOf(a).localeCompare(groupOf(b)));

  const indexCatalog = async (batch: typeof changed): Promise<void> => {
    try {
      result.catalog += await deps.indexer.createEmbeddings(
        'catalog',
        catalogFilter(
          batch.map(c => c.entity),
          entities,
        ),
      );
      for (const { ref, hash } of batch) {
        await deps.state.save(`catalog:${ref}`, hash);
      }
      return;
    } catch (e) {
      // Their embeddings may be gone: re-index them next time.
      for (const { ref } of batch) {
        await forget(`catalog:${ref}`);
      }
      const errorClass = classifyError(e);
      if (errorClass === 'rate-limit') {
        throw rateLimited(`catalog (${batch.length} entities)`);
      }
      if (errorClass === 'rejected' && batch.length > 1) {
        const half = Math.ceil(batch.length / 2);
        await indexCatalog(batch.slice(0, half));
        await indexCatalog(batch.slice(half));
        return;
      }
      if (errorClass === 'rejected') {
        logger.warn(
          `RAG-AI indexing: catalog entity ${batch[0].ref} rejected by the embeddings provider (${describeError(e)}), skipping it`,
        );
        result.rejected.push(`catalog:${batch[0].ref}`);
        return;
      }
      logger.warn(
        `RAG-AI indexing: catalog (${batch.length} entities) failed: ${e}`,
      );
      result.failed.push(...batch.map(({ ref }) => `catalog:${ref}`));
    }
  };

  try {
    for (let i = 0; i < changed.length; i += batchSize) {
      await indexCatalog(changed.slice(i, i + batchSize));
    }

    // TechDocs: one entity at a time; each needs its docs built first.
    for (const entity of withDocs) {
      const name: EntityName = {
        kind: entity.kind,
        namespace: entity.metadata.namespace ?? 'default',
        name: entity.metadata.name,
      };
      const ref = stringifyEntityRef(name);
      const key = `tech-docs:${ref}`;
      try {
        const sections = await deps.buildTechDocs(name);
        if (sections.length === 0) {
          logger.warn(
            `RAG-AI indexing: no TechDocs for ${ref}, keeping its old embeddings`,
          );
          result.skipped.push(ref);
          continue;
        }
        const hash = hashOf(sections);
        if (isIndexed('tech-docs', ref) && hashes.get(key) === hash) {
          result.unchanged += 1;
          continue;
        }
        result.techDocs += await deps.indexer.createEmbeddings('tech-docs', {
          kind: name.kind,
          'metadata.namespace': name.namespace,
          'metadata.name': name.name,
        });
        await deps.state.save(key, hash);
      } catch (e) {
        await forget(key);
        const errorClass = classifyError(e);
        if (errorClass === 'rate-limit') {
          throw rateLimited(`TechDocs of ${ref}`);
        }
        if (errorClass === 'rejected') {
          logger.warn(
            `RAG-AI indexing: TechDocs of ${ref} rejected by the embeddings provider (${describeError(e)}), skipping them`,
          );
          result.rejected.push(key);
        } else {
          logger.warn(`RAG-AI indexing: TechDocs of ${ref} failed: ${e}`);
          result.failed.push(key);
        }
      }
    }
  } catch (e) {
    if (!(e instanceof RateLimited)) {
      throw e;
    }
  }

  // An empty answer more likely means a catalog problem than an empty
  // catalog; deleting everything would be the wrong reaction.
  if (entities.length === 0) {
    logger.warn('RAG-AI indexing: catalog is empty, removing nothing');
  } else {
    result.removed = await removeOrphans(deps, indexed, entities);
    for (const key of hashes.keys()) {
      if (!seen.has(key)) {
        await deps.state.remove(key);
      }
    }
  }

  logger.info(
    `RAG-AI indexing done${result.rateLimited ? ' (stopped early by a rate limit)' : ''}: ` +
      `${result.catalog} catalog and ${result.techDocs} TechDocs embeddings, ` +
      `unchanged ${result.unchanged}, skipped ${result.skipped.length}, ` +
      `rejected ${result.rejected.length}${listRefs(result.rejected)}, ` +
      `failed ${result.failed.length}, ` +
      `removed ${result.removed.length} entities no longer in the catalog`,
  );
  return result;
}

/** ` (a, b, +3 more)` for the summary line. */
function listRefs(refs: string[]): string {
  if (refs.length === 0) {
    return '';
  }
  const more = refs.length - SUMMARY_REFS;
  return ` (${refs.slice(0, SUMMARY_REFS).join(', ')}${
    more > 0 ? `, +${more} more` : ''
  })`;
}

/**
 * Entity filter matching exactly the changed entities, one clause per kind
 * and namespace. A group whose entities all changed (e.g. on the first run)
 * is matched by kind and namespace alone, which keeps the catalog query
 * short.
 */
export function catalogFilter(
  changed: Entity[],
  all: Entity[],
): EntityFilterShape {
  const group = (e: Entity) =>
    JSON.stringify([e.kind, e.metadata.namespace ?? 'default']);
  const sizes = new Map<string, number>();
  for (const e of all) {
    sizes.set(group(e), (sizes.get(group(e)) ?? 0) + 1);
  }
  const names = new Map<string, string[]>();
  for (const e of changed) {
    names.set(group(e), [...(names.get(group(e)) ?? []), e.metadata.name]);
  }
  return [...names].map(([key, groupNames]) => {
    const [kind, namespace] = JSON.parse(key) as [string, string];
    const clause: Record<string, string | string[]> = {
      kind,
      'metadata.namespace': namespace,
    };
    if (groupNames.length !== sizes.get(key)) {
      clause['metadata.name'] = groupNames;
    }
    return clause;
  });
}

/** Deletes embeddings whose entity is no longer in the catalog. */
async function removeOrphans(
  deps: IndexingDeps,
  indexed: { source: string; entityRef: string }[],
  entities: Entity[],
): Promise<string[]> {
  const existing = new Set(entities.map(e => stringifyEntityRef(e)));
  const removed: string[] = [];
  const done = new Set<string>();
  for (const { source, entityRef } of indexed) {
    const key = `${source}:${entityRef}`;
    if (!entityRef || existing.has(entityRef) || done.has(key)) {
      continue;
    }
    done.add(key);
    await deps.indexer.vectorStore.deleteDocuments({
      filter: { source: source as EmbeddingsSource, entityRef },
    });
    removed.push(key);
  }
  return removed;
}
