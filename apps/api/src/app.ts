import express, { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import multer from 'multer';
import { AppConfig, loadConfig } from './config/env.js';
import { AppDatabase } from './db/database.js';
import { Repository } from './db/repositories.js';
import { IngestionManager } from './ingestion/ingestionManager.js';
import { Embedder } from './rag/embedder.js';
import { RagService } from './rag/ragService.js';
import { createAuthRouter } from './routes/authRoutes.js';
import { createChatRouter } from './routes/chatRoutes.js';
import { createChunkRouter } from './routes/chunkRoutes.js';
import { createDocumentRouter } from './routes/documentRoutes.js';
import { createSettingsRouter } from './routes/settingsRoutes.js';
import { FileStore } from './storage/fileStore.js';

export interface AppInstance {
  app: express.Express;
  config: AppConfig;
  appDb: AppDatabase;
  repo: Repository;
  fileStore: FileStore;
  embedder: Embedder;
  ingestionManager: IngestionManager;
  ragService: RagService;
  shutdown: () => void;
}

export function createApp(overrides?: Partial<{ dataDir: string; port: number; embeddingMode: 'auto' | 'local-fast' }>): AppInstance {
  const config = loadConfig(overrides);
  if (overrides?.embeddingMode) {
    config.embeddingMode = overrides.embeddingMode;
  }

  const appDb = new AppDatabase(config.dbPath);
  const repo = new Repository(appDb);
  const fileStore = new FileStore(config.storageDir);
  const embedder = new Embedder({
    mode: config.embeddingMode,
    modelCacheDir: config.modelCacheDir,
  });
  const ingestionManager = new IngestionManager(repo, fileStore, embedder);
  const ragService = new RagService(repo, embedder, config);

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' } }));
  app.use(
    cors({
      origin: process.env.CORS_ORIGIN?.split(',').map((s) => s.trim()) || ['http://localhost:3000', 'http://127.0.0.1:3000'],
      credentials: true,
    }),
  );
  app.use(cookieParser());
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      embeddingEngine: embedder.getStatusName(),
    });
  });

  app.use('/api/auth', createAuthRouter({ repo, config, fileStore, ingestionManager }));
  app.use('/api/settings', createSettingsRouter({ repo, config, embedder }));
  app.use('/api/documents', createDocumentRouter({ repo, config, fileStore, ingestionManager }));
  app.use('/api/conversations', createChatRouter({ repo, config, ragService }));
  app.use('/api/chunks', createChunkRouter({ repo, config }));

  // Error handler for Multer & unexpected route errors
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'File exceeds the 50 MB upload limit.' });
        return;
      }
      res.status(400).json({ error: err.message });
      return;
    }
    const msg = err instanceof Error ? err.message : 'Internal server error';
    res.status(500).json({ error: msg });
  });

  return {
    app,
    config,
    appDb,
    repo,
    fileStore,
    embedder,
    ingestionManager,
    ragService,
    shutdown: () => {
      appDb.close();
    },
  };
}
