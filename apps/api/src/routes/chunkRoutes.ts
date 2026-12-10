import { Router } from 'express';
import { AuthenticatedRequest, createRequireAuth } from '../auth/middleware.js';
import { AppConfig } from '../config/env.js';
import { Repository } from '../db/repositories.js';

export function createChunkRouter(params: { repo: Repository; config: AppConfig }): Router {
  const { repo, config } = params;
  const router = Router();
  const requireAuth = createRequireAuth(repo, config);

  router.get('/:chunkId/context', requireAuth, (req: AuthenticatedRequest, res) => {
    const windowRaw = Number(req.query.window ?? 1);
    const windowSize = Number.isFinite(windowRaw) ? Math.min(4, Math.max(0, Math.floor(windowRaw))) : 1;

    const result = repo.getChunkWithContext(req.user!.id, req.params.chunkId, windowSize);
    if (!result) {
      res.status(404).json({ error: 'Chunk not found' });
      return;
    }
    res.json(result);
  });

  return router;
}
