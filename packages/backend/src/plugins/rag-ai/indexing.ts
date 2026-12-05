import { createHash } from 'crypto';
import { LoggerService } from '@backstage/backend-plugin-api';
import { CatalogApi } from '@backstage/catalog-client';
import { Config } from '@backstage/config';
import { Entity, stringifyEntityRef } from '@backstage/catalog-model';
import {
  AugmentationIndexer,
  EmbeddingDoc,
  EmbeddingsSource,
  EntityFilterShape,
} from '@roadiehq/rag-ai-node';
import { CHUNK_FORMAT_VERSION, embeddingEntity } from './augmenter';
import { classifyError, describeError, errorText } from './errors';
import {
  buildInventory,
  DEFAULT_INVENTORY_CHUNK_SIZE,
  DEFAULT_INVENTORY_INLINE_NAMES,
  INVENTORY_OVERVIEW,
  InventoryDoc,
  inventoryLabel,
  inventoryChunks,
  inventoryHashContent,
} from './inventory';

export const DEFAULT_INDEX_SCHEDULE = '0 3 * * *';
/**
 * Changed catalog entities per createEmbeddings call. A full run costs
 * about one embeddings request per batch (more when a batch has more
 * chunks than ai.embeddings.openai.batchSize).
 */
export const DEFAULT_CATALOG_BATCH_SIZE = 50;
/** Rejected refs listed in the summary log line; the rest are counted. */
const SUMMARY_REFS = 10;
/** State key remembering that the last run was stopped by a rate limit. */
const RATE_LIMITED_KEY = 'run:rate-limited';
/** State key: entities counted by the last embedded inventory overview. */
const INVENTORY_TOTAL_KEY = 'run:inventory-total';
/** State key: the last run kept the inventory because the catalog shrank. */
const INVENTORY_SHRUNK_KEY = 'run:inventory-shrunk';

const TECHDOCS_REF_ANNOTATION = 'backstage.io/techdocs-ref';

export type RagAiIndexingOptions = {
  enabled: boolean;
  /** Crontab string, evaluated in the pod's time zone (usually UTC). */
  schedule: string;
  /** Catalog entities per createEmbeddings call. */
  catalogBatchSize: number;
  /** Embed the catalog inventory documents (inventory.ts). */
  inventory: boolean;
  /** Groups of up to this many entities are named in the overview; 0: off. */
  inventoryInlineNames: number;
  /** Tags with their own inventory lists per kind and type; [] = none. */
  inventoryTags: string[];
};

/**
 * ragAi.indexing.inventoryTags: a list (empty and null elements dropped) or
 * a comma-separated string (as an env variable gives it; '' = none). Lower
 * case, without blanks and duplicates. Anything else is ignored with a
 * warning.
 */
function readTags(
  indexing: Config | undefined,
  logger?: LoggerService,
): string[] {
  const value = indexing?.getOptional('inventoryTags');
  let raw: unknown[];
  if (value === undefined || value === null) {
    raw = [];
  } else if (typeof value === 'string') {
    raw = value.split(',');
  } else if (Array.isArray(value)) {
    raw = value.filter(t => t !== null && t !== '');
  } else {
    raw = [value];
  }
  const unreadable = raw.filter(t => typeof t !== 'string');
  if (unreadable.length > 0) {
    logger?.warn(
      `RAG-AI indexing: ragAi.indexing.inventoryTags must be a list of tags or a comma-separated string, ignoring ${unreadable.length} other value(s)`,
    );
  }
  return [
    ...new Set(
      raw
        .filter((t): t is string => typeof t === 'string')
        .map(inventoryLabel)
        .filter(Boolean),
    ),
  ];
}

/**
 * An integer option of ragAi.indexing (also given as an env string), the
 * default with a warning when it is not an integer >= min.
 */
function readInteger(
  indexing: Config | undefined,
  key: string,
  min: number,
  fallback: number,
  logger?: LoggerService,
): number {
  if (!indexing?.has(key)) {
    return fallback;
  }
  let value: number | undefined;
  try {
    value = indexing.getOptionalNumber(key);
  } catch {
    value = undefined;
  }
  if (value !== undefined && Number.isInteger(value) && value >= min) {
    return value;
  }
  logger?.warn(
    `RAG-AI indexing: ragAi.indexing.${key} must be ${
      min > 0 ? 'a positive integer' : 'an integer >= 0'
    }, using ${fallback}`,
  );
  return fallback;
}

export function readIndexingOptions(
  config: Config,
  logger?: LoggerService,
): RagAiIndexingOptions {
  const indexing = config.getOptionalConfig('ragAi.indexing');
  return {
    enabled: indexing?.getOptionalBoolean('enabled') ?? true,
    schedule:
      indexing?.getOptionalString('schedule')?.trim() || DEFAULT_INDEX_SCHEDULE,
    catalogBatchSize: readInteger(
      indexing,
      'catalogBatchSize',
      1,
      DEFAULT_CATALOG_BATCH_SIZE,
      logger,
    ),
    inventory: indexing?.getOptionalBoolean('inventory') ?? true,
    inventoryInlineNames: readInteger(
      indexing,
      'inventoryInlineNames',
      0,
      DEFAULT_INVENTORY_INLINE_NAMES,
      logger,
    ),
    inventoryTags: readTags(indexing, logger),
  };
}

/** Chunk size of the inventory documents: ai.embeddings.chunkSize. */
export function readInventoryChunkSize(config: Config): number {
  return (
    config.getOptionalNumber('ai.embeddings.chunkSize') ??
    DEFAULT_INVENTORY_CHUNK_SIZE
  );
}

/**
 * The embeddings settings a slice's hash depends on: changing the model,
 * the chunking or the chunk format (CHUNK_FORMAT_VERSION) re-indexes
 * everything on the next run.
 */
export function readIndexFingerprint(config: Config): string {
  const embeddings = config.getOptionalConfig('ai.embeddings');
  return JSON.stringify([
    `chunks-v${CHUNK_FORMAT_VERSION}`,
    embeddings?.getOptionalString('openai.modelName'),
    embeddings?.getOptionalNumber('chunkSize'),
    embeddings?.getOptionalNumber('chunkOverlap'),
  ]);
}

/**
 * A TechDocs search index section, as Roadie indexes it; the title is in
 * the chunk header (augmenter.ts), so it is hashed too.
 */
export type TechDocsSection = {
  location: string;
  text: string;
  title?: string;
};

/**
 * Hash of the content last indexed per slice (`catalog:<ref>`,
 * `tech-docs:<ref>`, `inventory:<id>`).
 */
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
  /**
   * source, entityRef and kind of all stored embeddings; `inventory` is the
   * id of an inventory document (which has no entityRef).
   */
  listIndexed: () => Promise<IndexedEmbedding[]>;
  state: IndexState;
  /** See readIndexFingerprint. */
  fingerprint: string;
  /** Catalog entities per createEmbeddings call, see readIndexingOptions. */
  catalogBatchSize?: number;
  /**
   * Embeds the catalog inventory (inventory.ts); unset: no inventory, stored
   * inventory chunks are removed.
   */
  inventory?: InventoryStore;
  /** Clock for the inventory date, for tests. */
  now?: () => Date;
};

/** Where the inventory goes; module.ts wires the embeddings and database. */
export type InventoryStore = {
  /** Characters of names per chunk, see readInventoryChunkSize. */
  chunkSize: number;
  /**
   * Groups of up to this many entities are named in the overview too,
   * defaults to DEFAULT_INVENTORY_INLINE_NAMES; 0: counts only.
   */
  inlineNames?: number;
  /** Tags with their own lists per kind and type, see readIndexingOptions. */
  tags?: string[];
  /** Embeds the texts (one request per embeddings batch). */
  embed: (texts: string[]) => Promise<number[][]>;
  /**
   * Replaces the stored chunks of an inventory document with these, in one
   * transaction.
   */
  replace: (
    id: string,
    docs: EmbeddingDoc[],
    vectors: number[][],
  ) => Promise<void>;
};

export type IndexedEmbedding = {
  source: string;
  entityRef?: string | null;
  kind?: string | null;
  inventory?: string | null;
};

export type EntityName = { kind: string; namespace: string; name: string };

export type IndexingResult = {
  catalog: number;
  techDocs: number;
  /** Inventory chunks embedded. */
  inventory: number;
  /** Catalog entities, TechDocs and inventory documents whose content did not change. */
  unchanged: number;
  /** TechDocs that did not build; their old embeddings are kept. */
  skipped: string[];
  /**
   * `catalog:<ref>`, `tech-docs:<ref>` and `inventory:<id>` the embeddings
   * provider rejected (e.g. 422 from a content filter); the others were
   * indexed.
   */
  rejected: string[];
  /** Same keys, whose call failed otherwise. */
  failed: string[];
  /**
   * Why the run ended early, the rest is left for the next run: the
   * provider's rate limit, or so many rejections that the provider seems
   * to reject everything (e.g. a wrong model or endpoint).
   */
  stopped?: 'rate-limit' | 'rejections';
  removed: string[];
};

/** Thrown inside the run to end it early, see IndexingResult.stopped. */
class StopRun extends Error {}

type Changed = { entity: Entity; ref: string; hash: string };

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
 * keeps its old embeddings. Embeddings of entities gone from the catalog
 * are removed.
 *
 * The catalog inventory (inventory.ts, when `inventory` is set) goes first,
 * one document at a time: a few cheap requests that answer counting and
 * listing questions. A document is embedded before its old chunks are
 * replaced, so a failed request keeps the old ones. Its chunks have no
 * entityRef but `metadata.inventory`, so Roadie's delete-by-entity and the
 * orphan cleanup do not touch them; documents no longer built (a type gone,
 * or the inventory switched off) are removed at the end. The stored
 * inventory is kept when the catalog has nothing to count (e.g. only
 * Locations right after a catalog reset), and for one run when the count
 * drops below half of the last one: a real shrink is accepted by the run
 * after.
 *
 * The run ends early at a rate limit (429), and when rejections look
 * systematic: more than max(3, min(10, catalogBatchSize)) rejected entities
 * (catalog, TechDocs and inventory). After a rate limit, the next run starts
 * with the TechDocs, so that they are not starved by a large catalog.
 */
export async function runIndexing(deps: IndexingDeps): Promise<IndexingResult> {
  const { logger, catalog } = deps;
  const batchSize = deps.catalogBatchSize ?? DEFAULT_CATALOG_BATCH_SIZE;
  const maxRejections = Math.max(3, Math.min(10, batchSize));
  const result: IndexingResult = {
    catalog: 0,
    techDocs: 0,
    inventory: 0,
    unchanged: 0,
    skipped: [],
    rejected: [],
    failed: [],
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
  const stop = (reason: 'rate-limit' | 'rejections', what: string) => {
    logger.warn(
      `RAG-AI indexing: ${what}, stopping this run; the rest is indexed on the next run`,
    );
    result.stopped = reason;
    return new StopRun();
  };
  const reject = (key: string, error: unknown) => {
    logger.warn(
      `RAG-AI indexing: ${key} rejected by the embeddings provider (${describeError(
        error,
      )}), skipping it`,
    );
    result.rejected.push(key);
    if (result.rejected.length > maxRejections) {
      throw stop(
        'rejections',
        `more than ${maxRejections} inputs rejected, the provider seems to reject everything`,
      );
    }
  };

  const { items: entities } = await catalog.getEntities(
    {},
    { token: await deps.catalogToken() },
  );
  const withDocs = entities.filter(
    e => e.metadata.annotations?.[TECHDOCS_REF_ANNOTATION],
  );
  let inventory = deps.inventory
    ? buildInventory(entities, {
        inlineNames: deps.inventory.inlineNames,
        tags: deps.inventory.tags,
        chunkSize: deps.inventory.chunkSize || DEFAULT_INVENTORY_CHUNK_SIZE,
      })
    : [];
  const keepInventory = await keepStoredInventory(deps, hashes, inventory);
  if (keepInventory) {
    inventory = [];
  }
  // State keys of this run; all others belong to entities gone from the
  // catalog (or to an older key format) and are dropped at the end.
  const seen = new Set<string>([
    RATE_LIMITED_KEY,
    ...entities.map(e => `catalog:${stringifyEntityRef(e)}`),
    ...withDocs.map(e => `tech-docs:${stringifyEntityRef(e)}`),
    ...inventory.map(doc => `inventory:${doc.id}`),
    ...(deps.inventory ? [INVENTORY_TOTAL_KEY, INVENTORY_SHRUNK_KEY] : []),
    ...(keepInventory
      ? [...hashes.keys()].filter(k => k.startsWith('inventory:'))
      : []),
  ]);

  /**
   * A failed TechDocs or inventory call: stops the run at a rate limit,
   * counts a rejection or a failure otherwise.
   */
  const failure = async (key: string, what: string, error: unknown) => {
    await forget(key);
    const errorClass = classifyError(error);
    if (errorClass === 'rate-limit') {
      throw stop(
        'rate-limit',
        `embeddings rate limit (${describeError(error)}) at ${what}`,
      );
    }
    if (errorClass === 'rejected') {
      reject(key, error);
    } else {
      logger.warn(`RAG-AI indexing: ${what} failed: ${errorText(error)}`);
      result.failed.push(key);
    }
  };

  // Inventory: one document at a time; embedded first, so that a failed
  // request keeps the old chunks.
  const indexInventory = async () => {
    const store = deps.inventory;
    if (!store) {
      return;
    }
    const changedOn = (deps.now?.() ?? new Date()).toISOString().slice(0, 10);
    for (const doc of inventory) {
      const key = `inventory:${doc.id}`;
      const hash = hashOf(inventoryHashContent(doc));
      const stored = indexed.some(
        e => e.source === 'catalog' && e.inventory === doc.id,
      );
      if (stored && hashes.get(key) === hash) {
        result.unchanged += 1;
        continue;
      }
      try {
        const chunks = inventoryChunks(
          doc,
          changedOn,
          store.chunkSize || DEFAULT_INVENTORY_CHUNK_SIZE,
        );
        const vectors = await store.embed(chunks);
        await store.replace(
          doc.id,
          chunks.map((content, i) => ({
            content,
            metadata: {
              source: 'catalog',
              inventory: doc.id,
              splitId: i.toString(),
            },
          })),
          vectors,
        );
        result.inventory += chunks.length;
        await deps.state.save(key, hash);
        if (doc.id === INVENTORY_OVERVIEW) {
          await deps.state.save(INVENTORY_TOTAL_KEY, String(doc.total));
        }
      } catch (error) {
        await failure(key, `inventory ${doc.id}`, error);
      }
    }
  };

  // Catalog: changed entities in batches, grouped by kind and namespace so
  // that the filters stay short.
  const changed: Changed[] = [];
  for (const entity of entities) {
    const ref = stringifyEntityRef(entity);
    const hash = hashOf(embeddingEntity(entity));
    if (isIndexed('catalog', ref) && hashes.get(`catalog:${ref}`) === hash) {
      result.unchanged += 1;
    } else {
      changed.push({ entity, ref, hash });
    }
  }
  const groupOf = ({ entity }: Changed) =>
    `${entity.kind}/${entity.metadata.namespace ?? 'default'}`;
  changed.sort((a, b) => groupOf(a).localeCompare(groupOf(b)));

  /** One createEmbeddings call; returns the error if it was rejected. */
  const attempt = async (
    batch: Changed[],
  ): Promise<{ error: unknown } | undefined> => {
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
      return undefined;
    } catch (error) {
      // Their embeddings may be gone: re-index them next time.
      for (const { ref } of batch) {
        await forget(`catalog:${ref}`);
      }
      const errorClass = classifyError(error);
      if (errorClass === 'rate-limit') {
        throw stop(
          'rate-limit',
          `embeddings rate limit (${describeError(error)}) at catalog (${
            batch.length
          } entities)`,
        );
      }
      if (errorClass === 'rejected') {
        return { error };
      }
      logger.warn(
        `RAG-AI indexing: catalog (${batch.length} entities) failed: ${errorText(
          error,
        )}`,
      );
      result.failed.push(...batch.map(({ ref }) => `catalog:${ref}`));
      return undefined;
    }
  };

  /** Finds the rejected entities of a rejected batch by halving it. */
  const bisect = async (batch: Changed[], error: unknown): Promise<void> => {
    if (batch.length === 1) {
      reject(`catalog:${batch[0].ref}`, error);
      return;
    }
    const half = Math.ceil(batch.length / 2);
    for (const part of [batch.slice(0, half), batch.slice(half)]) {
      const rejected = await attempt(part);
      if (rejected) {
        await bisect(part, rejected.error);
      }
    }
  };

  const indexCatalog = async () => {
    for (let i = 0; i < changed.length; i += batchSize) {
      const batch = changed.slice(i, i + batchSize);
      const rejected = await attempt(batch);
      if (rejected) {
        await bisect(batch, rejected.error);
      }
    }
  };

  // TechDocs: one entity at a time; each needs its docs built first.
  const indexTechDocs = async () => {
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
      } catch (error) {
        await failure(key, `TechDocs of ${ref}`, error);
      }
    }
  };

  const techDocsFirst = hashes.has(RATE_LIMITED_KEY);
  try {
    for (const step of techDocsFirst
      ? [indexInventory, indexTechDocs, indexCatalog]
      : [indexInventory, indexCatalog, indexTechDocs]) {
      await step();
    }
  } catch (e) {
    if (!(e instanceof StopRun)) {
      throw e;
    }
  }
  if (result.stopped === 'rate-limit') {
    await deps.state.save(RATE_LIMITED_KEY, 'true');
  } else if (techDocsFirst) {
    await deps.state.remove(RATE_LIMITED_KEY);
  }

  // An empty answer more likely means a catalog problem than an empty
  // catalog; deleting everything would be the wrong reaction.
  if (entities.length === 0) {
    logger.warn('RAG-AI indexing: catalog is empty, removing nothing');
  } else {
    result.removed = [
      ...(await removeOrphans(deps, indexed, entities)),
      ...(keepInventory
        ? []
        : await removeOldInventory(
            deps,
            indexed,
            new Set(inventory.map(doc => doc.id)),
          )),
    ];
    for (const key of hashes.keys()) {
      if (!seen.has(key)) {
        await deps.state.remove(key);
      }
    }
  }

  const stoppedBy = {
    'rate-limit': ' (stopped early by a rate limit)',
    rejections: ' (stopped early: too many rejections)',
  };
  logger.info(
    `RAG-AI indexing done${result.stopped ? stoppedBy[result.stopped] : ''}: ` +
      `${result.catalog} catalog, ${result.techDocs} TechDocs and ` +
      `${result.inventory} inventory embeddings, ` +
      `unchanged ${result.unchanged}, skipped ${result.skipped.length}, ` +
      `rejected ${result.rejected.length}${listRefs(result.rejected)}, ` +
      `failed ${result.failed.length}, ` +
      `removed ${result.removed.length} (entities gone from the catalog, outdated inventory documents)`,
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

/**
 * Deletes embeddings whose entity is no longer in the catalog. Inventory
 * chunks have no entityRef and are left to removeOldInventory.
 */
async function removeOrphans(
  deps: IndexingDeps,
  indexed: IndexedEmbedding[],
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

/**
 * Whether to keep the stored inventory instead of the one just built: when
 * the catalog has nothing to count, or (once) when the count dropped below
 * half of the last embedded overview, which more likely means a catalog
 * problem than a catalog that shrank that much.
 */
async function keepStoredInventory(
  deps: IndexingDeps,
  hashes: Map<string, string>,
  built: InventoryDoc[],
): Promise<boolean> {
  if (!deps.inventory) {
    return false;
  }
  if (built.length === 0) {
    deps.logger.warn(
      'RAG-AI indexing: no catalog entities to count, keeping the stored inventory',
    );
    return true;
  }
  const total = built.find(doc => doc.id === INVENTORY_OVERVIEW)?.total ?? 0;
  const previous = Number(hashes.get(INVENTORY_TOTAL_KEY));
  if (previous > 0 && total < previous / 2) {
    if (!hashes.has(INVENTORY_SHRUNK_KEY)) {
      deps.logger.warn(
        `RAG-AI indexing: catalog count dropped from ${previous} to ${total}, keeping the stored inventory this run; the next run accepts it if it stays`,
      );
      await deps.state.save(INVENTORY_SHRUNK_KEY, String(total));
      return true;
    }
  }
  if (hashes.has(INVENTORY_SHRUNK_KEY)) {
    await deps.state.remove(INVENTORY_SHRUNK_KEY);
  }
  return false;
}

/**
 * Deletes inventory documents that were not built in this run: a kind or
 * type without entities now, or the inventory switched off.
 */
async function removeOldInventory(
  deps: IndexingDeps,
  indexed: IndexedEmbedding[],
  current: Set<string>,
): Promise<string[]> {
  const removed: string[] = [];
  for (const { inventory } of indexed) {
    const key = `inventory:${inventory}`;
    if (!inventory || current.has(inventory) || removed.includes(key)) {
      continue;
    }
    await deps.indexer.vectorStore.deleteDocuments({
      filter: { source: 'catalog', inventory },
    });
    removed.push(key);
  }
  return removed;
}
