import express from 'express';
import Router from 'express-promise-router';
import { IndexRunHistory } from './indexRuns';

export const DEFAULT_INDEX_RUNS_LIMIT = 10;
export const MAX_INDEX_RUNS_LIMIT = 100;

/**
 * Read-only routes of the indexing run history, mounted next to Roadie's
 * routes under /api/rag-ai:
 *
 *   GET /index-runs?limit=N   newest first, default 10, at most 100
 *   GET /index-runs/latest    the newest run, 404 when there is none
 *
 * Like Roadie's routes they rely on the backend's default auth policy: a
 * Backstage user token or a service token (also a static external access
 * token allowed for the rag-ai plugin); anonymous requests get 401.
 */
export function createIndexRunsRouter(options: {
  history: IndexRunHistory;
}): express.Router {
  const { history } = options;
  const router = Router();

  router.get('/index-runs', async (req, res) => {
    const raw = req.query.limit;
    let limit = DEFAULT_INDEX_RUNS_LIMIT;
    if (raw !== undefined) {
      limit = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : 0;
      if (limit < 1) {
        res.status(400).json({
          error: `limit must be an integer between 1 and ${MAX_INDEX_RUNS_LIMIT}`,
        });
        return;
      }
    }
    res.json({
      items: await history.list(Math.min(limit, MAX_INDEX_RUNS_LIMIT)),
    });
  });

  router.get('/index-runs/latest', async (_req, res) => {
    const [latest] = await history.list(1);
    if (!latest) {
      res.status(404).json({ error: 'no indexing run recorded yet' });
      return;
    }
    res.json(latest);
  });

  return router;
}
