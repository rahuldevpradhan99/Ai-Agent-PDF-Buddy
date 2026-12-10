import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';

function detectLowMemoryEnvironment(): boolean {
  if (process.env.RENDER === 'true') return true;
  try {
    const cgroupV2 = '/sys/fs/cgroup/memory.max';
    if (fs.existsSync(cgroupV2)) {
      const raw = fs.readFileSync(cgroupV2, 'utf8').trim();
      const limitBytes = Number(raw);
      if (Number.isFinite(limitBytes) && limitBytes > 0 && limitBytes <= 900 * 1024 * 1024) {
        return true;
      }
    }
  } catch {
    // ignore cgroup probe errors
  }
  return os.totalmem() <= 900 * 1024 * 1024;
}

function findWorkspaceRoot(startDir: string): string {
  let current = path.resolve(startDir);
  for (let i = 0; i < 6; i++) {
    const pkgPath = path.join(current, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { workspaces?: unknown };
        if (pkg.workspaces) {
          return current;
        }
      } catch {
        // ignore parse error and continue climbing
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(startDir);
}

export const WORKSPACE_ROOT = findWorkspaceRoot(process.cwd());

dotenv.config({ path: path.join(WORKSPACE_ROOT, '.env') });

function resolveDataDir(): string {
  const configured = process.env.DATA_DIR?.trim();
  if (!configured) {
    return path.join(WORKSPACE_ROOT, 'data');
  }
  return path.isAbsolute(configured) ? configured : path.resolve(WORKSPACE_ROOT, configured);
}

function loadOrCreateInstanceSecret(dataDir: string, filename: string): string {
  fs.mkdirSync(dataDir, { recursive: true });
  const secretFile = path.join(dataDir, filename);
  if (fs.existsSync(secretFile)) {
    const existing = fs.readFileSync(secretFile, 'utf8').trim();
    if (existing.length >= 32) return existing;
  }
  const generated = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(secretFile, generated, { mode: 0o600 });
  return generated;
}

export interface AppConfig {
  port: number;
  dataDir: string;
  dbPath: string;
  storageDir: string;
  tempUploadDir: string;
  modelCacheDir: string;
  sessionSecret: string;
  encryptionKey: Buffer;
  cookieSecure: boolean;
  embeddingMode: 'auto' | 'local-fast';
  puterAuthToken?: string;
  puterModel: string;
  geminiApiKey?: string;
  geminiModel: string;
  openaiApiKey?: string;
  openaiBaseUrl: string;
  openaiModel: string;
  anthropicApiKey?: string;
  anthropicModel: string;
  ollamaBaseUrl: string;
  ollamaModel: string;
}

export function loadConfig(overrides?: Partial<{ dataDir: string; port: number }>): AppConfig {
  const dataDir = overrides?.dataDir ?? resolveDataDir();
  const storageDir = path.join(dataDir, 'storage');
  const tempUploadDir = path.join(dataDir, 'tmp-uploads');
  const modelCacheDir = path.join(dataDir, 'models');
  const dbPath = path.join(dataDir, 'docvault.db');

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(storageDir, { recursive: true });
  fs.mkdirSync(tempUploadDir, { recursive: true });
  fs.mkdirSync(modelCacheDir, { recursive: true });

  const sessionSecret =
    process.env.SESSION_SECRET && process.env.SESSION_SECRET !== 'change-this-to-a-long-random-secret-in-production'
      ? process.env.SESSION_SECRET
      : loadOrCreateInstanceSecret(dataDir, '.session-secret');

  const rawEncSecret =
    process.env.ENCRYPTION_SECRET && process.env.ENCRYPTION_SECRET !== 'change-this-to-a-32-byte-secret-in-production'
      ? process.env.ENCRYPTION_SECRET
      : loadOrCreateInstanceSecret(dataDir, '.encryption-secret');

  const encryptionKey = crypto.createHash('sha256').update(rawEncSecret).digest();

  const puterAuthToken = process.env.PUTER_AUTH_TOKEN?.trim() || process.env.puterAuthToken?.trim() || undefined;
  const geminiKey = process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim() || undefined;
  const openaiKey = process.env.OPENAI_API_KEY?.trim() || undefined;
  const anthropicKey = process.env.ANTHROPIC_API_KEY?.trim() || undefined;

  return {
    port: overrides?.port ?? Number(process.env.API_PORT || 4000),
    dataDir,
    dbPath,
    storageDir,
    tempUploadDir,
    modelCacheDir,
    sessionSecret,
    encryptionKey,
    cookieSecure: process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE === 'true',
    embeddingMode:
      process.env.EMBEDDING_MODE === 'local-fast'
        ? 'local-fast'
        : process.env.EMBEDDING_MODE === 'auto'
          ? 'auto'
          : detectLowMemoryEnvironment()
            ? 'local-fast'
            : 'auto',
    puterAuthToken,
    puterModel: process.env.PUTER_MODEL?.trim() || 'gpt-4o-mini',
    geminiApiKey: geminiKey,
    geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash',
    openaiApiKey: openaiKey,
    openaiBaseUrl: (process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    openaiModel: process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
    anthropicApiKey: anthropicKey,
    anthropicModel: process.env.ANTHROPIC_MODEL?.trim() || 'claude-3-5-haiku-latest',
    ollamaBaseUrl: (process.env.OLLAMA_BASE_URL?.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, ''),
    ollamaModel: process.env.OLLAMA_MODEL?.trim() || 'llama3.2',
  };
}
