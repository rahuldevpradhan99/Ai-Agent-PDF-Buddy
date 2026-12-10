import { Router } from 'express';
import { z } from 'zod';
import type { ProviderStatus } from '@docbuddy/shared';
import { encryptSecret } from '../auth/crypto.js';
import { AuthenticatedRequest, createRequireAuth } from '../auth/middleware.js';
import { AppConfig } from '../config/env.js';
import { Repository } from '../db/repositories.js';
import { Embedder } from '../rag/embedder.js';
import { generateCompletion, getServerConfiguredProviders, resolveUserLLM } from '../rag/llm.js';

const updateProviderSchema = z.object({
  provider: z.enum(['puter', 'gemini', 'openai', 'anthropic', 'ollama']),
  model: z.string().trim().max(120).optional().nullable(),
  baseUrl: z.string().trim().max(300).optional().nullable(),
  apiKey: z.string().trim().max(500).optional().nullable(),
});

export function createSettingsRouter(params: {
  repo: Repository;
  config: AppConfig;
  embedder: Embedder;
}): Router {
  const { repo, config, embedder } = params;
  const router = Router();
  const requireAuth = createRequireAuth(repo, config);

  async function buildProviderStatus(userId: string): Promise<ProviderStatus> {
    const resolved = await resolveUserLLM(userId, repo, config);
    const personal = repo.getProviderSettings(userId);
    return {
      activeProvider: resolved.provider,
      activeModel: resolved.model,
      source: resolved.source,
      hasPersonalConfig: Boolean(personal),
      personalProvider: personal?.provider ?? null,
      personalModel: personal?.model ?? null,
      personalBaseUrl: personal?.baseUrl ?? null,
      hasPersonalApiKey: Boolean(personal?.apiKeyEncrypted),
      serverConfiguredProviders: getServerConfiguredProviders(config),
      embeddingEngine: embedder.getStatusName(),
    };
  }

  router.get('/provider', requireAuth, async (req: AuthenticatedRequest, res) => {
    const status = await buildProviderStatus(req.user!.id);
    res.json(status);
  });

  router.put('/provider', requireAuth, async (req: AuthenticatedRequest, res) => {
    const parsed = updateProviderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid provider configuration' });
      return;
    }

    const userId = req.user!.id;
    const { provider, model, baseUrl, apiKey } = parsed.data;
    const existing = repo.getProviderSettings(userId);

    if (
      provider !== 'ollama' &&
      provider !== 'puter' &&
      !apiKey &&
      !(existing && existing.provider === provider && existing.apiKeyEncrypted)
    ) {
      res.status(400).json({ error: `API key is required for ${provider}` });
      return;
    }

    if (baseUrl) {
      try {
        const u = new URL(baseUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
          res.status(400).json({ error: 'Base URL must use http or https' });
          return;
        }
      } catch {
        res.status(400).json({ error: 'Invalid base URL format' });
        return;
      }
    }

    const encrypted = apiKey ? encryptSecret(apiKey, config.encryptionKey) : null;
    repo.upsertProviderSettings(userId, {
      provider,
      model: model || null,
      baseUrl: baseUrl || null,
      apiKeyEncrypted: encrypted,
    });

    const status = await buildProviderStatus(userId);
    res.json(status);
  });

  router.delete('/provider', requireAuth, async (req: AuthenticatedRequest, res) => {
    repo.clearProviderSettings(req.user!.id);
    const status = await buildProviderStatus(req.user!.id);
    res.json(status);
  });

  router.post('/provider/test', requireAuth, async (req: AuthenticatedRequest, res) => {
    const resolved = await resolveUserLLM(req.user!.id, repo, config);
    if (resolved.provider === 'extractive') {
      res.status(400).json({ ok: false, error: 'No LLM provider is configured yet.' });
      return;
    }
    if (resolved.provider === 'puter' && !resolved.apiKey) {
      res.json({
        ok: true,
        provider: 'puter',
        model: resolved.model,
        mode: 'browser',
        sample: 'Keyless Puter.js browser AI active (no server API key required).',
      });
      return;
    }
    try {
      const reply = await generateCompletion(
        resolved,
        [{ role: 'user', content: 'Reply with exactly the word OK.' }],
        { temperature: 0, maxTokens: 16 },
      );
      res.json({ ok: true, provider: resolved.provider, model: resolved.model, sample: reply.slice(0, 60) });
    } catch (err) {
      res.status(400).json({
        ok: false,
        provider: resolved.provider,
        model: resolved.model,
        error: err instanceof Error ? err.message : 'Provider test failed',
      });
    }
  });

  return router;
}
