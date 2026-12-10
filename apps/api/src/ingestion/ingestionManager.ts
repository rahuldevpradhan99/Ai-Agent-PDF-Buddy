import { ChunkInsertInput, Repository } from '../db/repositories.js';
import { Embedder } from '../rag/embedder.js';
import { FileStore } from '../storage/fileStore.js';
import { buildChunks } from './chunker.js';
import { buildDocumentDossier } from './dossier.js';
import { parseDocumentFile } from './index.js';

export interface IngestionJobParams {
  userId: string;
  documentId: string;
  versionId: string;
  title: string;
  filename: string;
  storagePath: string;
}

export class IngestionManager {
  private readonly activeAbortByDocId = new Map<string, AbortController>();
  private readonly inFlightPromises = new Map<string, Promise<void>>();

  constructor(
    private readonly repo: Repository,
    private readonly fileStore: FileStore,
    private readonly embedder: Embedder,
  ) {}

  public enqueueVersionIndexing(job: IngestionJobParams): Promise<void> {
    this.cancelDocumentJobs(job.documentId);
    const controller = new AbortController();
    this.activeAbortByDocId.set(job.documentId, controller);

    const promise = this.runJob(job, controller.signal).finally(() => {
      if (this.activeAbortByDocId.get(job.documentId) === controller) {
        this.activeAbortByDocId.delete(job.documentId);
      }
      if (this.inFlightPromises.get(job.versionId) === promise) {
        this.inFlightPromises.delete(job.versionId);
      }
    });

    this.inFlightPromises.set(job.versionId, promise);
    return promise;
  }

  public cancelDocumentJobs(documentId: string): void {
    const existing = this.activeAbortByDocId.get(documentId);
    if (existing) {
      existing.abort();
      this.activeAbortByDocId.delete(documentId);
    }
  }

  public async waitForVersion(versionId: string, timeoutMs = 1500): Promise<void> {
    const p = this.inFlightPromises.get(versionId);
    if (!p) return;
    await Promise.race([
      p,
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  private async runJob(job: IngestionJobParams, signal: AbortSignal): Promise<void> {
    try {
      if (signal.aborted) return;

      const fileBuffer = await this.fileStore.readVersionFile(job.storagePath);
      if (signal.aborted) return;

      const { parsed, ext } = await parseDocumentFile(fileBuffer, job.filename);
      if (signal.aborted) return;

      const builtChunks = buildChunks(parsed, job.title);
      const dossier = buildDocumentDossier({
        title: job.title,
        ext,
        parsed,
        chunks: builtChunks,
      });

      if (builtChunks.length === 0) {
        const msg =
          dossier.warnings[0] ||
          'No indexable text or tables could be extracted from this file.';
        if (!signal.aborted) {
          this.repo.markVersionFailed(job.userId, job.documentId, job.versionId, msg);
        }
        return;
      }

      const embedRes = await this.embedder.embedTexts(builtChunks.map((c) => c.embeddingText));
      if (signal.aborted) return;

      const chunkInserts: ChunkInsertInput[] = builtChunks.map((c, idx) => ({
        id: c.id,
        chunkIndex: c.chunkIndex,
        chunkType: c.chunkType,
        pageStart: c.pageStart,
        pageEnd: c.pageEnd,
        sectionPath: c.sectionPath,
        content: c.content,
        tableHeaders: c.tableHeaders,
        tableCaption: c.tableCaption,
        rowRange: c.rowRange,
        tokenEstimate: c.tokenEstimate,
        embedding: embedRes.vectors[idx],
      }));

      if (signal.aborted) return;

      this.repo.activateIndexedVersion({
        userId: job.userId,
        documentId: job.documentId,
        versionId: job.versionId,
        embeddingModel: embedRes.modelName,
        dossier,
        chunks: chunkInserts,
      });
    } catch (err) {
      if (signal.aborted) return;
      const msg = err instanceof Error ? err.message : 'Unexpected parsing error';
      this.repo.markVersionFailed(job.userId, job.documentId, job.versionId, msg);
    }
  }
}
