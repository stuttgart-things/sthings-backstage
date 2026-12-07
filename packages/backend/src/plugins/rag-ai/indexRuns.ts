import { DatabaseService, LoggerService } from '@backstage/backend-plugin-api';
import { errorText } from './errors';
import { IndexingResult } from './indexing';

type Knex = Awaited<ReturnType<DatabaseService['getClient']>>;

export const INDEX_RUNS_TABLE = 'rag_ai_index_runs';
/** Runs older than this are deleted at the start of each run. */
export const INDEX_RUNS_RETENTION_DAYS = 90;
/** At most this many runs are kept, whatever their age. */
export const INDEX_RUNS_MAX_ROWS = 1000;
/** Characters of an error message stored with a failed run. */
export const INDEX_RUN_ERROR_LENGTH = 500;

/**
 * What started a run. The Backstage scheduler calls the task both on its
 * cron schedule and when it is triggered by hand through the scheduler API,
 * and does not tell the task which one it was.
 */
export type IndexRunTrigger = 'scheduler';

export type IndexRunStatus = 'running' | 'succeeded' | 'failed';

/** One indexing run as the API returns it. */
export type IndexRun = {
  id: number;
  trigger: string;
  status: IndexRunStatus;
  /** ISO 8601, UTC. */
  startedAt: string;
  finishedAt: string | null;
  /** Why the run ended early (rate limit, rejections), see IndexingResult. */
  stopped: string | null;
  catalog: number | null;
  techDocs: number | null;
  inventory: number | null;
  unchanged: number | null;
  skipped: number | null;
  rejected: number | null;
  failed: number | null;
  removed: number | null;
  /** Shortened and redacted message of a failed run. */
  error: string | null;
  embeddingsModel: string | null;
};

export type IndexRunHistory = {
  /** Creates the table if it does not exist yet. */
  ensureTable: () => Promise<void>;
  /** Stores a new run with status `running`; returns its id. */
  start: (trigger: IndexRunTrigger) => Promise<number>;
  /** Sets the outcome of a run. */
  finish: (
    id: number,
    outcome: { result: IndexingResult } | { error: unknown },
  ) => Promise<void>;
  /** Deletes runs beyond the retention (age and row count). */
  prune: () => Promise<void>;
  /** The newest runs first. */
  list: (limit: number) => Promise<IndexRun[]>;
};

/**
 * Error text for the run record: errorText (HTTP errors only by name and
 * status, the provider's message may quote input), with credentials in
 * URLs, bearer tokens and key-like values redacted, shortened.
 */
export function redactError(error: unknown): string {
  const text = errorText(error)
    // scheme://user:password@host
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, '$1***@')
    .replace(/(bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 ***')
    .replace(
      /((?:api[_-]?key|token|secret|password|passwd|pwd|authorization)["']?\s*[:=]\s*["']?)[^\s"'&,;]+/gi,
      '$1***',
    )
    // OpenAI-style keys
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-***');
  return text.length > INDEX_RUN_ERROR_LENGTH
    ? `${text.slice(0, INDEX_RUN_ERROR_LENGTH - 3)}...`
    : text;
}

/** Timestamps as Postgres (Date) or SQLite (string or epoch ms) return them. */
function iso(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  let date: Date;
  if (value instanceof Date) {
    date = value;
  } else if (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\d[ T][\d:.]+$/.test(value)
  ) {
    // SQLite: UTC without a zone.
    date = new Date(`${value.replace(' ', 'T')}Z`);
  } else {
    date = new Date(value as string | number);
  }
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function count(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

/**
 * Runs of the scheduled indexing in the table `rag_ai_index_runs`, in the
 * rag-ai database next to `embeddings` and `rag_ai_index_state`. Each run
 * is inserted as `running` and updated when it ends; a run whose pod died
 * stays `running`.
 */
export function createIndexRunHistory(options: {
  db: Knex;
  /** ai.embeddings.openai.modelName, stored with each run. */
  embeddingsModel?: string;
  /** Clock, for tests. */
  now?: () => Date;
}): IndexRunHistory {
  const { db, embeddingsModel } = options;
  const now = options.now ?? (() => new Date());
  let ready: Promise<void> | undefined;

  const ensureTable = () => {
    ready ??= (async () => {
      if (await db.schema.hasTable(INDEX_RUNS_TABLE)) {
        return;
      }
      await db.schema.createTable(INDEX_RUNS_TABLE, table => {
        table.increments('id').primary();
        table.string('trigger', 32).notNullable();
        table.timestamp('started_at').notNullable().index();
        table.timestamp('finished_at').nullable();
        table.string('status', 16).notNullable();
        table.string('stopped', 32).nullable();
        for (const column of [
          'catalog',
          'tech_docs',
          'inventory',
          'unchanged',
          'skipped',
          'rejected',
          'failed',
          'removed',
        ]) {
          table.integer(column).nullable();
        }
        table.text('error').nullable();
        table.string('embeddings_model').nullable();
      });
    })().catch(e => {
      // Try again next time (e.g. database not reachable yet).
      ready = undefined;
      throw e;
    });
    return ready;
  };

  return {
    ensureTable,
    start: async trigger => {
      await ensureTable();
      const [row] = await db(INDEX_RUNS_TABLE)
        .insert({
          trigger,
          started_at: now(),
          status: 'running',
          embeddings_model: embeddingsModel ?? null,
        })
        .returning('id');
      return Number(typeof row === 'object' ? row.id : row);
    },
    finish: async (id, outcome) => {
      await ensureTable();
      const update =
        'result' in outcome
          ? {
              status: 'succeeded',
              stopped: outcome.result.stopped ?? null,
              catalog: outcome.result.catalog,
              tech_docs: outcome.result.techDocs,
              inventory: outcome.result.inventory,
              unchanged: outcome.result.unchanged,
              skipped: outcome.result.skipped.length,
              rejected: outcome.result.rejected.length,
              failed: outcome.result.failed.length,
              removed: outcome.result.removed.length,
            }
          : { status: 'failed', error: redactError(outcome.error) };
      await db(INDEX_RUNS_TABLE)
        .where({ id })
        .update({ ...update, finished_at: now() });
    },
    prune: async () => {
      await ensureTable();
      const cutoff = new Date(
        now().getTime() - INDEX_RUNS_RETENTION_DAYS * 24 * 60 * 60 * 1000,
      );
      await db(INDEX_RUNS_TABLE).where('started_at', '<', cutoff).delete();
      const [newest] = await db(INDEX_RUNS_TABLE)
        .select('id')
        .orderBy('id', 'desc')
        .offset(INDEX_RUNS_MAX_ROWS - 1)
        .limit(1);
      if (newest) {
        await db(INDEX_RUNS_TABLE).where('id', '<', newest.id).delete();
      }
    },
    list: async limit => {
      await ensureTable();
      const rows = await db(INDEX_RUNS_TABLE)
        .select('*')
        .orderBy('id', 'desc')
        .limit(limit);
      return rows.map(row => ({
        id: Number(row.id),
        trigger: row.trigger,
        status: row.status,
        startedAt: iso(row.started_at)!,
        finishedAt: iso(row.finished_at),
        stopped: row.stopped ?? null,
        catalog: count(row.catalog),
        techDocs: count(row.tech_docs),
        inventory: count(row.inventory),
        unchanged: count(row.unchanged),
        skipped: count(row.skipped),
        rejected: count(row.rejected),
        failed: count(row.failed),
        removed: count(row.removed),
        error: row.error ?? null,
        embeddingsModel: row.embeddings_model ?? null,
      }));
    },
  };
}

/**
 * Runs `run` and records it in `history`. Recording never breaks the
 * indexing: a failed insert or update is logged as a warning and the run
 * goes on (or its error is passed on unchanged).
 */
export async function recordIndexRun(
  history: IndexRunHistory,
  logger: LoggerService,
  trigger: IndexRunTrigger,
  run: () => Promise<IndexingResult>,
): Promise<IndexingResult> {
  const warn = (what: string, e: unknown) =>
    logger.warn(
      `RAG-AI indexing: could not ${what} the run record in ${INDEX_RUNS_TABLE}: ${redactError(
        e,
      )}`,
    );
  let id: number | undefined;
  try {
    await history.prune();
  } catch (e) {
    warn('prune', e);
  }
  try {
    id = await history.start(trigger);
  } catch (e) {
    warn('insert', e);
  }
  const finish = async (
    outcome: { result: IndexingResult } | { error: unknown },
  ) => {
    if (id === undefined) {
      return;
    }
    try {
      await history.finish(id, outcome);
    } catch (e) {
      warn('update', e);
    }
  };
  let result: IndexingResult;
  try {
    result = await run();
  } catch (error) {
    await finish({ error });
    throw error;
  }
  await finish({ result });
  return result;
}
