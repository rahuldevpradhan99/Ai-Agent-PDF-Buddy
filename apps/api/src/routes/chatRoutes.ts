import { Router } from 'express';
import { z } from 'zod';
import { AuthenticatedRequest, createRequireAuth } from '../auth/middleware.js';
import { AppConfig } from '../config/env.js';
import { Repository } from '../db/repositories.js';
import { RagService } from '../rag/ragService.js';

const createConvSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  scopedDocumentIds: z.array(z.string().uuid()).max(100).nullable().optional(),
});

const patchConvSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  scopedDocumentIds: z.array(z.string().uuid()).max(100).nullable().optional(),
});

const askSchema = z.object({
  question: z.string().trim().min(1).max(4000),
  scopedDocumentIds: z.array(z.string().uuid()).max(100).nullable().optional(),
});

const finalizeSchema = z.object({
  preparedId: z.string().uuid(),
  rawAnswer: z.string().max(40000).optional().nullable(),
  model: z.string().trim().max(120).optional(),
  error: z.string().max(500).optional(),
});

export function createChatRouter(params: {
  repo: Repository;
  config: AppConfig;
  ragService: RagService;
}): Router {
  const { repo, config, ragService } = params;
  const router = Router();
  const requireAuth = createRequireAuth(repo, config);

  router.get('/', requireAuth, (req: AuthenticatedRequest, res) => {
    const conversations = repo.listConversations(req.user!.id);
    res.json({ conversations });
  });

  router.post('/', requireAuth, (req: AuthenticatedRequest, res) => {
    const parsed = createConvSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid conversation payload' });
      return;
    }

    const userId = req.user!.id;
    let scopedIds = parsed.data.scopedDocumentIds ?? null;
    if (scopedIds && scopedIds.length > 0) {
      const ownedIds = new Set(repo.listDocuments(userId).map((d) => d.id));
      scopedIds = scopedIds.filter((id) => ownedIds.has(id));
      if (scopedIds.length === 0) scopedIds = null;
    }

    const conversation = repo.createConversation(userId, parsed.data.title || 'New chat', scopedIds);
    res.status(201).json({ conversation });
  });

  router.get('/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const conv = repo.getConversationDetail(req.user!.id, req.params.id);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    res.json({ conversation: conv });
  });

  router.patch('/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const parsed = patchConvSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid conversation update' });
      return;
    }

    const userId = req.user!.id;
    const conv = repo.getConversationDetail(userId, req.params.id);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }

    if (parsed.data.title) {
      repo.updateConversationTitle(userId, conv.id, parsed.data.title);
    }
    if (parsed.data.scopedDocumentIds !== undefined) {
      let nextScope = parsed.data.scopedDocumentIds;
      if (nextScope && nextScope.length > 0) {
        const ownedIds = new Set(repo.listDocuments(userId).map((d) => d.id));
        nextScope = nextScope.filter((id) => ownedIds.has(id));
        if (nextScope.length === 0) nextScope = null;
      }
      repo.updateConversationScope(userId, conv.id, nextScope);
    }

    const updated = repo.getConversationDetail(userId, conv.id);
    res.json({ conversation: updated });
  });

  router.delete('/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const deleted = repo.deleteConversation(req.user!.id, req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    res.json({ ok: true });
  });

  router.post('/:id/messages', requireAuth, async (req: AuthenticatedRequest, res) => {
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Question is required' });
      return;
    }

    const userId = req.user!.id;
    const conv = repo.getConversationDetail(userId, req.params.id);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }

    let scopedIds = parsed.data.scopedDocumentIds !== undefined ? parsed.data.scopedDocumentIds : conv.scopedDocumentIds;
    if (scopedIds && scopedIds.length > 0) {
      const ownedIds = new Set(repo.listDocuments(userId).map((d) => d.id));
      scopedIds = scopedIds.filter((id) => ownedIds.has(id));
    }

    if (parsed.data.scopedDocumentIds !== undefined) {
      repo.updateConversationScope(userId, conv.id, scopedIds && scopedIds.length > 0 ? scopedIds : null);
    }

    const result = await ragService.answerQuestion({
      userId,
      conversationId: conv.id,
      question: parsed.data.question,
      scopedDocumentIds: scopedIds && scopedIds.length > 0 ? scopedIds : null,
    });

    const refreshed = repo.getConversationDetail(userId, conv.id);
    res.json({
      assistantMessage: result.assistantMessage,
      conversation: refreshed,
      llmError: result.llmError,
    });
  });

  router.post('/:id/prepare', requireAuth, async (req: AuthenticatedRequest, res) => {
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Question is required' });
      return;
    }

    const userId = req.user!.id;
    const conv = repo.getConversationDetail(userId, req.params.id);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }

    let scopedIds = parsed.data.scopedDocumentIds !== undefined ? parsed.data.scopedDocumentIds : conv.scopedDocumentIds;
    if (scopedIds && scopedIds.length > 0) {
      const ownedIds = new Set(repo.listDocuments(userId).map((d) => d.id));
      scopedIds = scopedIds.filter((id) => ownedIds.has(id));
    }
    if (parsed.data.scopedDocumentIds !== undefined) {
      repo.updateConversationScope(userId, conv.id, scopedIds && scopedIds.length > 0 ? scopedIds : null);
    }

    const prepared = await ragService.prepareQuestion({
      userId,
      conversationId: conv.id,
      question: parsed.data.question,
      scopedDocumentIds: scopedIds && scopedIds.length > 0 ? scopedIds : null,
    });

    const refreshed = repo.getConversationDetail(userId, conv.id);
    res.json({
      ...prepared,
      conversation: refreshed,
    });
  });

  router.post('/:id/finalize', requireAuth, (req: AuthenticatedRequest, res) => {
    const parsed = finalizeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid finalize payload' });
      return;
    }

    const userId = req.user!.id;
    const conv = repo.getConversationDetail(userId, req.params.id);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }

    try {
      const result = ragService.finalizePreparedQuestion({
        userId,
        conversationId: conv.id,
        preparedId: parsed.data.preparedId,
        rawAnswer: parsed.data.rawAnswer,
        modelUsed: parsed.data.model,
        clientError: parsed.data.error,
      });

      const refreshed = repo.getConversationDetail(userId, conv.id);
      res.json({
        assistantMessage: result.assistantMessage,
        conversation: refreshed,
        llmError: result.llmError,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to finalize answer' });
    }
  });

  return router;
}
