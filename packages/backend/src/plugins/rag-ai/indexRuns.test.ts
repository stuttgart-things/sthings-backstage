import { AddressInfo } from 'net';
import express from 'express';
import { ConfigReader } from '@backstage/config';
import { DatabaseManager } from '@backstage/backend-defaults/database';
import {
  createIndexRunHistory,
  INDEX_RUN_ERROR_LENGTH,
  INDEX_RUNS_MAX_ROWS,
  INDEX_RUNS_TABLE,
  IndexRunHistory,
  recordIndexRun,
  redactError,
} from './indexRuns';
import { createIndexRunsRouter } from './indexRunsRouter';
import { IndexingResult } from './indexing';

const logger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
  child: () => logger,
};

/** A fresh in-memory SQLite database per test. */
async function testDb() {
  const manager = DatabaseManager.fromConfig(
    new ConfigReader({
      backend: {
        database: { client: 'better-sqlite3', connection: ':memory:' },
      },
    }),
  );
  return manager
    .forPlugin('rag-ai', {
      logger: logger as any,
      lifecycle: { addShutdownHook: () => {}, addStartupHook: () => {} } as any,
    })
    .getClient();
}

function result(overrides: Partial<IndexingResult> = {}): IndexingResult {
  return {
    catalog: 3,
    techDocs: 2,
    inventory: 1,
    unchanged: 40,
    skipped: ['component:default/a'],
    rejected: [],
    failed: ['catalog:component:default/b'],
    removed: ['catalog:component:default/c', 'inventory:kind:Foo'],
    ...overrides,
  };
}

describe('redactError', () => {
  it('removes credentials, tokens and keys', () => {
    const text = redactError(
      new Error(
        'connect to postgres://rag:s3cret@db:5432/x failed, Authorization: Bearer abc.def, api_key=sk-1234567890abcdef token="xyz"',
      ),
    );
    expect(text).not.toMatch(/s3cret|abc\.def|1234567890abcdef|xyz/);
    expect(text).toContain('postgres://***@db:5432/x');
  });

  it('keeps HTTP errors to name and status', () => {
    const error = Object.assign(new Error('input quoted here'), {
      status: 422,
    });
    expect(redactError(error)).toBe('Error 422');
  });

  it('shortens long messages', () => {
    expect(redactError(new Error('x'.repeat(2000)))).toHaveLength(
      INDEX_RUN_ERROR_LENGTH,
    );
  });
});

describe('createIndexRunHistory', () => {
  it('creates the table idempotently and records a run', async () => {
    const db = await testDb();
    let clock = new Date('2026-12-01T03:00:00Z');
    const history = createIndexRunHistory({
      db,
      embeddingsModel: 'test-embed',
      now: () => clock,
    });
    await history.ensureTable();
    await createIndexRunHistory({ db }).ensureTable();
    expect(await db.schema.hasTable(INDEX_RUNS_TABLE)).toBe(true);

    const id = await history.start('scheduler');
    expect(await history.list(10)).toEqual([
      expect.objectContaining({
        id,
        trigger: 'scheduler',
        status: 'running',
        startedAt: '2026-12-01T03:00:00.000Z',
        finishedAt: null,
        catalog: null,
        embeddingsModel: 'test-embed',
      }),
    ]);

    clock = new Date('2026-12-01T03:05:00Z');
    await history.finish(id, { result: result({ stopped: 'rate-limit' }) });
    expect(await history.list(10)).toEqual([
      {
        id,
        trigger: 'scheduler',
        status: 'succeeded',
        startedAt: '2026-12-01T03:00:00.000Z',
        finishedAt: '2026-12-01T03:05:00.000Z',
        stopped: 'rate-limit',
        catalog: 3,
        techDocs: 2,
        inventory: 1,
        unchanged: 40,
        skipped: 1,
        rejected: 0,
        failed: 1,
        removed: 2,
        error: null,
        embeddingsModel: 'test-embed',
      },
    ]);
    await db.destroy();
  });

  it('records a failed run with a redacted error', async () => {
    const db = await testDb();
    const history = createIndexRunHistory({ db });
    const id = await history.start('scheduler');
    await history.finish(id, {
      error: new Error('getaddrinfo https://user:pw@catalog failed'),
    });
    const [run] = await history.list(1);
    expect(run).toMatchObject({
      status: 'failed',
      error: 'getaddrinfo https://***@catalog failed',
      catalog: null,
      embeddingsModel: null,
    });
    expect(run.finishedAt).not.toBeNull();
    await db.destroy();
  });

  it('lists newest first and prunes by age and count', async () => {
    const db = await testDb();
    let clock = new Date('2026-01-01T03:00:00Z');
    const history = createIndexRunHistory({ db, now: () => clock });
    const old = await history.start('scheduler');
    clock = new Date('2026-06-01T03:00:00Z');
    const recent = await history.start('scheduler');
    expect((await history.list(10)).map(r => r.id)).toEqual([recent, old]);
    expect((await history.list(1)).map(r => r.id)).toEqual([recent]);

    await history.prune();
    expect((await history.list(10)).map(r => r.id)).toEqual([recent]);

    await db.batchInsert(
      INDEX_RUNS_TABLE,
      Array.from({ length: INDEX_RUNS_MAX_ROWS + 5 }, () => ({
        trigger: 'scheduler',
        status: 'succeeded',
        started_at: clock,
      })),
      100,
    );
    await history.prune();
    const [{ n }] = await db(INDEX_RUNS_TABLE).count({ n: '*' });
    expect(Number(n)).toBe(INDEX_RUNS_MAX_ROWS);
    expect((await history.list(1))[0].id).toBeGreaterThan(recent);
    await db.destroy();
  });
});

describe('recordIndexRun', () => {
  beforeEach(() => logger.warn.mockClear());

  it('records success and failure around the run', async () => {
    const db = await testDb();
    const history = createIndexRunHistory({ db });
    await expect(
      recordIndexRun(history, logger as any, 'scheduler', async () => result()),
    ).resolves.toEqual(result());
    await expect(
      recordIndexRun(history, logger as any, 'scheduler', async () => {
        throw new Error('catalog unavailable');
      }),
    ).rejects.toThrow('catalog unavailable');
    expect(
      (await history.list(10)).map(r => [r.status, r.error, r.catalog]),
    ).toEqual([
      ['failed', 'catalog unavailable', null],
      ['succeeded', null, 3],
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
    await db.destroy();
  });

  it('never breaks the indexing when the record cannot be written', async () => {
    const broken: IndexRunHistory = {
      ensureTable: jest.fn().mockRejectedValue(new Error('db down')),
      start: jest.fn().mockRejectedValue(new Error('db down')),
      finish: jest.fn().mockRejectedValue(new Error('db down')),
      prune: jest.fn().mockRejectedValue(new Error('db down')),
      list: jest.fn(),
    };
    const run = jest.fn().mockResolvedValue(result());
    await expect(
      recordIndexRun(broken, logger as any, 'scheduler', run),
    ).resolves.toEqual(result());
    expect(run).toHaveBeenCalledTimes(1);
    expect(broken.finish).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/could not insert the run record.*db down/),
    );

    // Insert worked, update fails: still the run's own result.
    (broken.start as jest.Mock).mockResolvedValue(7);
    await expect(
      recordIndexRun(broken, logger as any, 'scheduler', run),
    ).resolves.toEqual(result());
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/could not update the run record/),
    );
  });
});

describe('createIndexRunsRouter', () => {
  async function serve(history: IndexRunHistory) {
    const app = express();
    app.use(createIndexRunsRouter({ history }));
    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    return {
      get: async (path: string) => {
        const res = await fetch(`http://127.0.0.1:${port}${path}`);
        return { status: res.status, body: await res.json() };
      },
      close: () => {
        server.closeAllConnections();
        server.close();
      },
    };
  }

  it('lists runs with a bounded limit', async () => {
    const list = jest.fn().mockResolvedValue([{ id: 2 }, { id: 1 }]);
    const api = await serve({ list } as unknown as IndexRunHistory);
    try {
      expect(await api.get('/index-runs')).toEqual({
        status: 200,
        body: { items: [{ id: 2 }, { id: 1 }] },
      });
      expect(list).toHaveBeenLastCalledWith(10);
      await api.get('/index-runs?limit=3');
      expect(list).toHaveBeenLastCalledWith(3);
      await api.get('/index-runs?limit=5000');
      expect(list).toHaveBeenLastCalledWith(100);
      for (const bad of ['0', '-1', 'abc', '1.5']) {
        expect((await api.get(`/index-runs?limit=${bad}`)).status).toBe(400);
      }
      expect(list).toHaveBeenCalledTimes(3);
    } finally {
      api.close();
    }
  });

  it('returns the latest run or 404', async () => {
    const list = jest.fn().mockResolvedValueOnce([{ id: 9 }]);
    list.mockResolvedValueOnce([]);
    const api = await serve({ list } as unknown as IndexRunHistory);
    try {
      expect(await api.get('/index-runs/latest')).toEqual({
        status: 200,
        body: { id: 9 },
      });
      expect(list).toHaveBeenCalledWith(1);
      expect((await api.get('/index-runs/latest')).status).toBe(404);
    } finally {
      api.close();
    }
  });
});
