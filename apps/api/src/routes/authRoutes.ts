import { Router } from 'express';
import { z } from 'zod';
import { AppConfig } from '../config/env.js';
import { Repository } from '../db/repositories.js';
import { generateSessionToken, hashPassword, hashSessionToken, verifyPassword } from '../auth/crypto.js';
import {
  AuthenticatedRequest,
  clearSessionCookie,
  computeSessionExpiryIso,
  createRequireAuth,
  isRequestHttps,
  setSessionCookie,
} from '../auth/middleware.js';
import { FileStore } from '../storage/fileStore.js';
import { IngestionManager } from '../ingestion/ingestionManager.js';

const signupSchema = z.object({
  email: z.string().trim().email().max(254),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(200),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(200),
});

const deleteAccountSchema = z.object({
  password: z.string().min(1),
});

export function createAuthRouter(params: {
  repo: Repository;
  config: AppConfig;
  fileStore: FileStore;
  ingestionManager: IngestionManager;
}): Router {
  const { repo, config, fileStore, ingestionManager } = params;
  const router = Router();
  const requireAuth = createRequireAuth(repo, config);

  router.post('/signup', async (req, res) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid signup input' });
      return;
    }

    const existing = repo.findUserByEmail(parsed.data.email);
    if (existing) {
      res.status(409).json({ error: 'An account with that email already exists' });
      return;
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const user = repo.createUser({
      email: parsed.data.email,
      name: parsed.data.name,
      passwordHash,
    });

    const rawToken = generateSessionToken();
    const tokenHash = hashSessionToken(rawToken, config.sessionSecret);
    repo.createSession(tokenHash, user.id, computeSessionExpiryIso());
    setSessionCookie(res, rawToken, config, isRequestHttps(req));

    res.status(201).json({ user });
  });

  router.post('/login', async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid email and password are required' });
      return;
    }

    const userRecord = repo.findUserByEmail(parsed.data.email);
    if (!userRecord) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const valid = await verifyPassword(parsed.data.password, userRecord.passwordHash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const rawToken = generateSessionToken();
    const tokenHash = hashSessionToken(rawToken, config.sessionSecret);
    repo.createSession(tokenHash, userRecord.id, computeSessionExpiryIso());
    setSessionCookie(res, rawToken, config, isRequestHttps(req));

    res.json({
      user: {
        id: userRecord.id,
        email: userRecord.email,
        name: userRecord.name,
        createdAt: userRecord.createdAt,
      },
    });
  });

  router.post('/logout', requireAuth, (req: AuthenticatedRequest, res) => {
    if (req.sessionTokenHash) {
      repo.deleteSession(req.sessionTokenHash);
    }
    clearSessionCookie(res, config, isRequestHttps(req));
    res.json({ ok: true });
  });

  router.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  router.delete('/account', requireAuth, async (req: AuthenticatedRequest, res) => {
    const parsed = deleteAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Password confirmation is required to delete your account' });
      return;
    }

    const userId = req.user!.id;
    const stored = repo.findUserByEmail(req.user!.email);
    if (!stored || !(await verifyPassword(parsed.data.password, stored.passwordHash))) {
      res.status(403).json({ error: 'Incorrect password' });
      return;
    }

    const docs = repo.listDocuments(userId);
    for (const doc of docs) {
      ingestionManager.cancelDocumentJobs(doc.id);
    }

    repo.deleteUserAccount(userId);
    await fileStore.deleteUserDirectory(userId);
    clearSessionCookie(res, config, isRequestHttps(req));
    res.json({ ok: true });
  });

  return router;
}
