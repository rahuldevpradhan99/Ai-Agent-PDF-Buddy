import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { ChunkType, MAX_UPLOAD_BYTES, SUPPORTED_EXTENSIONS } from '@docbuddy/shared';
import { AuthenticatedRequest, createRequireAuth } from '../auth/middleware.js';
import { AppConfig } from '../config/env.js';
import { Repository } from '../db/repositories.js';
import { IngestionManager } from '../ingestion/ingestionManager.js';
import { FileStore } from '../storage/fileStore.js';

const checkMatchSchema = z.object({
  filename: z.string().trim().min(1).max(300),
});

function isSupportedExt(filename: string): boolean {
  const ext = path.extname(filename).toLowerCase();
  return (SUPPORTED_EXTENSIONS as readonly string[]).includes(ext);
}

function defaultTitleFromFilename(filename: string): string {
  return path.basename(filename);
}

export function createDocumentRouter(params: {
  repo: Repository;
  config: AppConfig;
  fileStore: FileStore;
  ingestionManager: IngestionManager;
}): Router {
  const { repo, config, fileStore, ingestionManager } = params;
  const router = Router();
  const requireAuth = createRequireAuth(repo, config);

  const upload = multer({
    dest: config.tempUploadDir,
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  });

  const cleanupTemp = async (filePath?: string): Promise<void> => {
    if (filePath) {
      await fs.promises.unlink(filePath).catch(() => undefined);
    }
  };

  router.get('/', requireAuth, (req: AuthenticatedRequest, res) => {
    const documents = repo.listDocuments(req.user!.id);
    res.json({ documents });
  });

  router.post('/check-match', requireAuth, (req: AuthenticatedRequest, res) => {
    const parsed = checkMatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Filename is required' });
      return;
    }
    const match = repo.findMatchingDocumentByFilename(req.user!.id, parsed.data.filename);
    res.json({
      match: match
        ? {
            matchedDocumentId: match.id,
            matchedTitle: match.title,
            currentVersionNumber: match.latestVersionNumber,
          }
        : null,
    });
  });

  router.post('/', requireAuth, upload.single('file'), async (req: AuthenticatedRequest, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'A document file is required (field name: "file")' });
      return;
    }

    const userId = req.user!.id;
    try {
      if (!isSupportedExt(file.originalname)) {
        res.status(400).json({
          error: `Unsupported file format. Supported extensions: ${SUPPORTED_EXTENSIONS.join(', ')}`,
        });
        return;
      }

      const rawTitle = typeof req.body?.title === 'string' && req.body.title.trim()
        ? req.body.title.trim().slice(0, 200)
        : defaultTitleFromFilename(file.originalname);

      const replaceDocumentId =
        typeof req.body?.replaceDocumentId === 'string' && req.body.replaceDocumentId.trim()
          ? req.body.replaceDocumentId.trim()
          : null;

      if (replaceDocumentId) {
        const existingDoc = repo.getDocumentDetail(userId, replaceDocumentId);
        if (!existingDoc) {
          res.status(404).json({ error: 'Target document to update was not found' });
          return;
        }
        const versionId = crypto.randomUUID();
        const stored = await fileStore.storeUploadedFile({
          userId,
          documentId: existingDoc.id,
          versionId,
          originalName: file.originalname,
          tempFilePath: file.path,
        });

        repo.createNewDocumentVersion({
          userId,
          documentId: existingDoc.id,
          versionId,
          filename: file.originalname,
          mimeType: file.mimetype || 'application/octet-stream',
          fileSizeBytes: stored.sizeBytes,
          sha256: stored.sha256,
          storagePath: stored.relativePath,
          newTitle: typeof req.body?.title === 'string' && req.body.title.trim() ? rawTitle : undefined,
        });

        ingestionManager.enqueueVersionIndexing({
          userId,
          documentId: existingDoc.id,
          versionId,
          title: existingDoc.title,
          filename: file.originalname,
          storagePath: stored.relativePath,
        });
        await ingestionManager.waitForVersion(versionId, 2000);

        const detail = repo.getDocumentDetail(userId, existingDoc.id);
        res.status(201).json({ document: detail });
        return;
      }

      const documentId = crypto.randomUUID();
      const versionId = crypto.randomUUID();
      const stored = await fileStore.storeUploadedFile({
        userId,
        documentId,
        versionId,
        originalName: file.originalname,
        tempFilePath: file.path,
      });

      repo.createDocumentWithInitialVersion({
        userId,
        documentId,
        versionId,
        title: rawTitle,
        filename: file.originalname,
        mimeType: file.mimetype || 'application/octet-stream',
        fileSizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
        storagePath: stored.relativePath,
      });

      ingestionManager.enqueueVersionIndexing({
        userId,
        documentId,
        versionId,
        title: rawTitle,
        filename: file.originalname,
        storagePath: stored.relativePath,
      });
      await ingestionManager.waitForVersion(versionId, 2000);

      const detail = repo.getDocumentDetail(userId, documentId);
      res.status(201).json({ document: detail });
    } finally {
      await cleanupTemp(file.path);
    }
  });

  router.post('/:id/versions', requireAuth, upload.single('file'), async (req: AuthenticatedRequest, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'A new version file is required (field name: "file")' });
      return;
    }

    const userId = req.user!.id;
    try {
      if (!isSupportedExt(file.originalname)) {
        res.status(400).json({
          error: `Unsupported file format. Supported extensions: ${SUPPORTED_EXTENSIONS.join(', ')}`,
        });
        return;
      }

      const existingDoc = repo.getDocumentDetail(userId, req.params.id);
      if (!existingDoc) {
        res.status(404).json({ error: 'Document not found' });
        return;
      }

      const versionId = crypto.randomUUID();
      const stored = await fileStore.storeUploadedFile({
        userId,
        documentId: existingDoc.id,
        versionId,
        originalName: file.originalname,
        tempFilePath: file.path,
      });

      const customTitle =
        typeof req.body?.title === 'string' && req.body.title.trim()
          ? req.body.title.trim().slice(0, 200)
          : undefined;

      repo.createNewDocumentVersion({
        userId,
        documentId: existingDoc.id,
        versionId,
        filename: file.originalname,
        mimeType: file.mimetype || 'application/octet-stream',
        fileSizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
        storagePath: stored.relativePath,
        newTitle: customTitle,
      });

      const effectiveTitle = customTitle ?? existingDoc.title;
      ingestionManager.enqueueVersionIndexing({
        userId,
        documentId: existingDoc.id,
        versionId,
        title: effectiveTitle,
        filename: file.originalname,
        storagePath: stored.relativePath,
      });
      await ingestionManager.waitForVersion(versionId, 2000);

      const updated = repo.getDocumentDetail(userId, existingDoc.id);
      res.status(201).json({ document: updated });
    } finally {
      await cleanupTemp(file.path);
    }
  });

  router.get('/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const detail = repo.getDocumentDetail(req.user!.id, req.params.id);
    if (!detail) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    res.json({ document: detail });
  });

  router.get('/:id/versions/:versionId/chunks', requireAuth, (req: AuthenticatedRequest, res) => {
    const doc = repo.getDocumentDetail(req.user!.id, req.params.id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }

    const pageParam = req.query.page !== undefined ? Number(req.query.page) : undefined;
    const chunkTypeParam =
      typeof req.query.chunkType === 'string' && ['prose', 'table', 'heading_list'].includes(req.query.chunkType)
        ? (req.query.chunkType as ChunkType)
        : undefined;
    const limitParam = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
    const offsetParam = req.query.offset !== undefined ? Number(req.query.offset) : undefined;

    const chunks = repo.getVersionChunks(req.user!.id, req.params.id, req.params.versionId, {
      page: pageParam !== undefined && Number.isFinite(pageParam) ? pageParam : undefined,
      chunkType: chunkTypeParam,
      limit: limitParam !== undefined && Number.isFinite(limitParam) ? limitParam : undefined,
      offset: offsetParam !== undefined && Number.isFinite(offsetParam) ? offsetParam : undefined,
    });

    res.json({ chunks });
  });

  router.get('/:id/versions/:versionId/download', requireAuth, async (req: AuthenticatedRequest, res) => {
    const record = repo.getVersionRecord(req.user!.id, req.params.id, req.params.versionId);
    if (!record) {
      res.status(404).json({ error: 'Document version not found' });
      return;
    }

    const absPath = fileStore.resolveVersionFile(record.storagePath);
    if (!fs.existsSync(absPath)) {
      res.status(404).json({ error: 'Stored file missing on disk' });
      return;
    }
    res.download(absPath, record.version.filename);
  });

  router.delete('/:id/versions/:versionId', requireAuth, async (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    try {
      const deleted = repo.deleteSupersededVersion(userId, req.params.id, req.params.versionId);
      if (!deleted) {
        res.status(404).json({ error: 'Version not found' });
        return;
      }
      await fileStore.deleteVersionDirectory(userId, req.params.id, req.params.versionId);
      const updated = repo.getDocumentDetail(userId, req.params.id);
      res.json({ ok: true, document: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Cannot delete version' });
    }
  });

  router.delete('/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const documentId = req.params.id;
    ingestionManager.cancelDocumentJobs(documentId);

    const deleted = repo.deleteDocumentHard(userId, documentId);
    if (!deleted) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }

    await fileStore.deleteDocumentDirectory(userId, documentId);
    res.json({ ok: true });
  });

  return router;
}
