import crypto from 'node:crypto';
import type {
  ChatMessage,
  ChunkDetail,
  ChunkType,
  Citation,
  ConversationDetail,
  ConversationSummary,
  DocumentDetail,
  DocumentDossier,
  DocumentStatus,
  DocumentSummary,
  DocumentVersionSummary,
  GroundingStatus,
  LLMProviderType,
  UserPublic,
  VersionStatus,
} from '@docbuddy/shared';
import { AppDatabase } from './database.js';

export interface StoredUser extends UserPublic {
  passwordHash: string;
}

export interface StoredProviderSettings {
  userId: string;
  provider: Exclude<LLMProviderType, 'extractive'>;
  model: string | null;
  baseUrl: string | null;
  apiKeyEncrypted: string | null;
  updatedAt: string;
}

export interface ChunkInsertInput {
  id: string;
  chunkIndex: number;
  chunkType: ChunkType;
  pageStart: number;
  pageEnd: number;
  sectionPath: string[];
  content: string;
  tableHeaders: string[] | null;
  tableCaption: string | null;
  rowRange: [number, number] | null;
  tokenEstimate: number;
  embedding: Float32Array;
}

export interface ActiveChunkCandidate {
  id: string;
  documentId: string;
  versionId: string;
  documentTitle: string;
  versionNumber: number;
  chunkIndex: number;
  chunkType: ChunkType;
  pageStart: number;
  pageEnd: number;
  sectionPath: string[];
  content: string;
  tableHeaders: string[] | null;
  tableCaption: string | null;
  rowRange: [number, number] | null;
  tokenEstimate: number;
  embedding: Float32Array;
}

export interface FtsMatchRow {
  chunkId: string;
  bm25Score: number;
}

export function normalizeDocumentKey(filename: string): string {
  const withoutExt = filename.replace(/\.[^.]+$/, '');
  const withoutVersion = withoutExt
    .replace(/[\s._-]*(?:\(\d+\)|\[v?\d+\]|(?:v|ver|version|rev)[\s._-]*\d+(?:\.\d+)*|final|draft|updated|latest)+$/gi, '')
    .trim();
  const base = (withoutVersion || withoutExt)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || 'document';
}

function nowIso(): string {
  return new Date().toISOString();
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function float32ToBuffer(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

function uint8ToFloat32(bytes: Uint8Array): Float32Array {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Float32Array(copy.buffer);
}

function mapVersionRow(row: Record<string, unknown>): DocumentVersionSummary {
  return {
    id: String(row.id),
    documentId: String(row.document_id),
    versionNumber: Number(row.version_number),
    filename: String(row.filename),
    mimeType: String(row.mime_type),
    fileSizeBytes: Number(row.file_size_bytes),
    sha256: String(row.sha256),
    status: String(row.status) as VersionStatus,
    isActive: Number(row.is_active) === 1,
    embeddingModel: row.embedding_model ? String(row.embedding_model) : null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    dossier: parseJson<DocumentDossier | null>(row.dossier_json, null),
    createdAt: String(row.created_at),
    indexedAt: row.indexed_at ? String(row.indexed_at) : null,
  };
}

function mapChunkRow(row: Record<string, unknown>): ChunkDetail {
  return {
    id: String(row.id),
    documentId: String(row.document_id),
    versionId: String(row.version_id),
    chunkIndex: Number(row.chunk_index),
    chunkType: String(row.chunk_type) as ChunkType,
    pageStart: Number(row.page_start),
    pageEnd: Number(row.page_end),
    sectionPath: parseJson<string[]>(row.section_path_json, []),
    content: String(row.content),
    tableHeaders: parseJson<string[] | null>(row.table_headers_json, null),
    tableCaption: row.table_caption ? String(row.table_caption) : null,
    rowRange: parseJson<[number, number] | null>(row.row_range_json, null),
    tokenEstimate: Number(row.token_estimate),
  };
}

export class Repository {
  constructor(private readonly appDb: AppDatabase) {}

  private get db() {
    return this.appDb.db;
  }

  // ---------------- Users & Sessions ----------------

  public createUser(params: {
    email: string;
    name: string;
    passwordHash: string;
    isGuest?: boolean;
  }): UserPublic {
    const id = crypto.randomUUID();
    const createdAt = nowIso();
    const normalizedEmail = params.email.trim().toLowerCase();
    const isGuest = Boolean(params.isGuest);
    this.db
      .prepare('INSERT INTO users (id, email, name, password_hash, is_guest, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, normalizedEmail, params.name.trim(), params.passwordHash, isGuest ? 1 : 0, createdAt);
    return { id, email: normalizedEmail, name: params.name.trim(), isGuest, createdAt };
  }

  public upgradeGuestUser(params: {
    userId: string;
    email: string;
    name: string;
    passwordHash: string;
  }): UserPublic | null {
    const normalizedEmail = params.email.trim().toLowerCase();
    const res = this.db
      .prepare(
        `UPDATE users
         SET email = ?, name = ?, password_hash = ?, is_guest = 0
         WHERE id = ? AND is_guest = 1`,
      )
      .run(normalizedEmail, params.name.trim(), params.passwordHash, params.userId);
    if (Number(res.changes) === 0) return null;
    return this.findUserById(params.userId);
  }

  public findUserByEmail(email: string): StoredUser | null {
    const row = this.db
      .prepare('SELECT id, email, name, password_hash, is_guest, created_at FROM users WHERE email = ?')
      .get(email.trim().toLowerCase());
    if (!row) return null;
    return {
      id: String(row.id),
      email: String(row.email),
      name: String(row.name),
      passwordHash: String(row.password_hash),
      isGuest: Number(row.is_guest) === 1,
      createdAt: String(row.created_at),
    };
  }

  public findUserById(userId: string): UserPublic | null {
    const row = this.db
      .prepare('SELECT id, email, name, is_guest, created_at FROM users WHERE id = ?')
      .get(userId);
    if (!row) return null;
    return {
      id: String(row.id),
      email: String(row.email),
      name: String(row.name),
      isGuest: Number(row.is_guest) === 1,
      createdAt: String(row.created_at),
    };
  }

  public createSession(tokenHash: string, userId: string, expiresAt: string): void {
    this.db
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(tokenHash, userId, expiresAt, nowIso());
  }

  public findUserBySessionTokenHash(tokenHash: string): UserPublic | null {
    const row = this.db
      .prepare(
        `SELECT u.id, u.email, u.name, u.is_guest, u.created_at, s.expires_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`,
      )
      .get(tokenHash);
    if (!row) return null;
    if (String(row.expires_at) <= nowIso()) {
      this.deleteSession(tokenHash);
      return null;
    }
    return {
      id: String(row.id),
      email: String(row.email),
      name: String(row.name),
      isGuest: Number(row.is_guest) === 1,
      createdAt: String(row.created_at),
    };
  }

  public deleteSession(tokenHash: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  public deleteUserAccount(userId: string): void {
    this.appDb.transaction(() => {
      this.db.prepare('DELETE FROM chunks_fts WHERE user_id = ?').run(userId);
      this.db.prepare('DELETE FROM users WHERE id = ?').run(userId);
      this.appDb.rebuildFts();
    });
  }

  // ---------------- Provider Settings ----------------

  public getProviderSettings(userId: string): StoredProviderSettings | null {
    const row = this.db
      .prepare(
        'SELECT user_id, provider, model, base_url, api_key_encrypted, updated_at FROM user_provider_settings WHERE user_id = ?',
      )
      .get(userId);
    if (!row) return null;
    return {
      userId: String(row.user_id),
      provider: String(row.provider) as Exclude<LLMProviderType, 'extractive'>,
      model: row.model ? String(row.model) : null,
      baseUrl: row.base_url ? String(row.base_url) : null,
      apiKeyEncrypted: row.api_key_encrypted ? String(row.api_key_encrypted) : null,
      updatedAt: String(row.updated_at),
    };
  }

  public upsertProviderSettings(
    userId: string,
    settings: {
      provider: Exclude<LLMProviderType, 'extractive'>;
      model: string | null;
      baseUrl: string | null;
      apiKeyEncrypted: string | null;
    },
  ): void {
    this.db
      .prepare(
        `INSERT INTO user_provider_settings (user_id, provider, model, base_url, api_key_encrypted, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           provider = excluded.provider,
           model = excluded.model,
           base_url = excluded.base_url,
           api_key_encrypted = COALESCE(excluded.api_key_encrypted, user_provider_settings.api_key_encrypted),
           updated_at = excluded.updated_at`,
      )
      .run(userId, settings.provider, settings.model, settings.baseUrl, settings.apiKeyEncrypted, nowIso());
  }

  public clearProviderSettings(userId: string): void {
    this.db.prepare('DELETE FROM user_provider_settings WHERE user_id = ?').run(userId);
  }

  // ---------------- Documents & Versions ----------------

  public findMatchingDocumentByFilename(
    userId: string,
    filename: string,
  ): { id: string; title: string; latestVersionNumber: number } | null {
    const key = normalizeDocumentKey(filename);
    const row = this.db
      .prepare(
        `SELECT id, title, latest_version_number
         FROM documents
         WHERE user_id = ? AND (normalized_key = ? OR lower(title) = lower(?))
         ORDER BY updated_at DESC
         LIMIT 1`,
      )
      .get(userId, key, filename);
    if (!row) return null;
    return {
      id: String(row.id),
      title: String(row.title),
      latestVersionNumber: Number(row.latest_version_number),
    };
  }

  public createDocumentWithInitialVersion(params: {
    userId: string;
    documentId: string;
    versionId: string;
    title: string;
    filename: string;
    mimeType: string;
    fileSizeBytes: number;
    sha256: string;
    storagePath: string;
  }): void {
    const createdAt = nowIso();
    const key = normalizeDocumentKey(params.filename);
    this.appDb.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO documents (id, user_id, title, normalized_key, active_version_id, latest_version_number, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, 1, 'indexing', ?, ?)`,
        )
        .run(params.documentId, params.userId, params.title, key, createdAt, createdAt);

      this.db
        .prepare(
          `INSERT INTO document_versions
             (id, document_id, user_id, version_number, filename, mime_type, file_size_bytes, sha256, storage_path, status, is_active, created_at)
           VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, 'indexing', 0, ?)`,
        )
        .run(
          params.versionId,
          params.documentId,
          params.userId,
          params.filename,
          params.mimeType,
          params.fileSizeBytes,
          params.sha256,
          params.storagePath,
          createdAt,
        );
    });
  }

  public createNewDocumentVersion(params: {
    userId: string;
    documentId: string;
    versionId: string;
    filename: string;
    mimeType: string;
    fileSizeBytes: number;
    sha256: string;
    storagePath: string;
    newTitle?: string;
  }): { versionNumber: number } {
    const updatedAt = nowIso();
    return this.appDb.transaction(() => {
      const docRow = this.db
        .prepare('SELECT id, latest_version_number FROM documents WHERE id = ? AND user_id = ?')
        .get(params.documentId, params.userId);
      if (!docRow) {
        throw new Error('Document not found');
      }

      const nextVersion = Number(docRow.latest_version_number) + 1;

      // Immediately supersede any active version and remove old chunks from active search indexes
      this.db
        .prepare(
          `UPDATE document_versions
           SET is_active = 0,
               status = CASE WHEN status = 'active' THEN 'superseded' ELSE status END
           WHERE document_id = ? AND user_id = ?`,
        )
        .run(params.documentId, params.userId);

      this.db
        .prepare('UPDATE chunks SET is_active = 0 WHERE document_id = ? AND user_id = ? AND is_active = 1')
        .run(params.documentId, params.userId);

      this.db
        .prepare('DELETE FROM chunks_fts WHERE document_id = ? AND user_id = ?')
        .run(params.documentId, params.userId);

      this.db
        .prepare(
          `INSERT INTO document_versions
             (id, document_id, user_id, version_number, filename, mime_type, file_size_bytes, sha256, storage_path, status, is_active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'indexing', 0, ?)`,
        )
        .run(
          params.versionId,
          params.documentId,
          params.userId,
          nextVersion,
          params.filename,
          params.mimeType,
          params.fileSizeBytes,
          params.sha256,
          params.storagePath,
          updatedAt,
        );

      this.db
        .prepare(
          `UPDATE documents
           SET title = COALESCE(?, title),
               active_version_id = NULL,
               latest_version_number = ?,
               status = 'indexing',
               updated_at = ?
           WHERE id = ? AND user_id = ?`,
        )
        .run(params.newTitle ?? null, nextVersion, updatedAt, params.documentId, params.userId);

      return { versionNumber: nextVersion };
    });
  }

  public activateIndexedVersion(params: {
    userId: string;
    documentId: string;
    versionId: string;
    embeddingModel: string;
    dossier: DocumentDossier;
    chunks: ChunkInsertInput[];
  }): boolean {
    const indexedAt = nowIso();
    return this.appDb.transaction(() => {
      const docRow = this.db
        .prepare('SELECT id, title, latest_version_number FROM documents WHERE id = ? AND user_id = ?')
        .get(params.documentId, params.userId);
      if (!docRow) return false;

      const verRow = this.db
        .prepare('SELECT id, version_number FROM document_versions WHERE id = ? AND document_id = ? AND user_id = ?')
        .get(params.versionId, params.documentId, params.userId);
      if (!verRow) return false;

      // Guard against an older indexing task finishing after a newer version was uploaded
      if (Number(verRow.version_number) !== Number(docRow.latest_version_number)) {
        this.db
          .prepare(`UPDATE document_versions SET status = 'superseded', is_active = 0 WHERE id = ? AND user_id = ?`)
          .run(params.versionId, params.userId);
        return false;
      }

      this.db
        .prepare('DELETE FROM chunks_fts WHERE document_id = ? AND user_id = ?')
        .run(params.documentId, params.userId);

      this.db
        .prepare('UPDATE chunks SET is_active = 0 WHERE document_id = ? AND user_id = ?')
        .run(params.documentId, params.userId);

      this.db
        .prepare(
          `UPDATE document_versions
           SET is_active = 0,
               status = CASE WHEN id != ? AND status = 'active' THEN 'superseded' ELSE status END
           WHERE document_id = ? AND user_id = ?`,
        )
        .run(params.versionId, params.documentId, params.userId);

      const insertChunk = this.db.prepare(
        `INSERT INTO chunks
           (id, document_id, version_id, user_id, chunk_index, chunk_type, page_start, page_end, section_path_json, content, table_headers_json, table_caption, row_range_json, token_estimate, is_active, embedding, embedding_dim, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      );

      const insertFts = this.db.prepare(
        `INSERT INTO chunks_fts (chunk_id, user_id, document_id, version_id, title, section_path, content)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );

      const docTitle = String(docRow.title);
      for (const ch of params.chunks) {
        insertChunk.run(
          ch.id,
          params.documentId,
          params.versionId,
          params.userId,
          ch.chunkIndex,
          ch.chunkType,
          ch.pageStart,
          ch.pageEnd,
          JSON.stringify(ch.sectionPath),
          ch.content,
          ch.tableHeaders ? JSON.stringify(ch.tableHeaders) : null,
          ch.tableCaption,
          ch.rowRange ? JSON.stringify(ch.rowRange) : null,
          ch.tokenEstimate,
          float32ToBuffer(ch.embedding),
          ch.embedding.length,
          indexedAt,
        );

        insertFts.run(
          ch.id,
          params.userId,
          params.documentId,
          params.versionId,
          docTitle,
          ch.sectionPath.join(' > '),
          ch.content,
        );
      }

      this.db
        .prepare(
          `UPDATE document_versions
           SET status = 'active',
               is_active = 1,
               embedding_model = ?,
               dossier_json = ?,
               error_message = NULL,
               indexed_at = ?
           WHERE id = ? AND user_id = ?`,
        )
        .run(params.embeddingModel, JSON.stringify(params.dossier), indexedAt, params.versionId, params.userId);

      this.db
        .prepare(
          `UPDATE documents
           SET active_version_id = ?,
               status = 'ready',
               updated_at = ?
           WHERE id = ? AND user_id = ?`,
        )
        .run(params.versionId, indexedAt, params.documentId, params.userId);

      return true;
    });
  }

  public markVersionFailed(userId: string, documentId: string, versionId: string, errorMessage: string): void {
    const ts = nowIso();
    this.appDb.transaction(() => {
      const docRow = this.db
        .prepare('SELECT latest_version_number FROM documents WHERE id = ? AND user_id = ?')
        .get(documentId, userId);
      if (!docRow) return;

      this.db
        .prepare(
          `UPDATE document_versions SET status = 'error', is_active = 0, error_message = ? WHERE id = ? AND user_id = ?`,
        )
        .run(errorMessage, versionId, userId);

      const verRow = this.db
        .prepare('SELECT version_number FROM document_versions WHERE id = ? AND user_id = ?')
        .get(versionId, userId);

      if (verRow && Number(verRow.version_number) === Number(docRow.latest_version_number)) {
        this.db
          .prepare(`UPDATE documents SET status = 'error', active_version_id = NULL, updated_at = ? WHERE id = ? AND user_id = ?`)
          .run(ts, documentId, userId);
      }
    });
  }

  public listDocuments(userId: string): DocumentSummary[] {
    const docRows = this.db
      .prepare(
        `SELECT id, title, normalized_key, active_version_id, latest_version_number, status, created_at, updated_at
         FROM documents
         WHERE user_id = ?
         ORDER BY updated_at DESC`,
      )
      .all(userId);

    const verRows = this.db
      .prepare(
        `SELECT dv.*
         FROM document_versions dv
         JOIN documents d ON d.id = dv.document_id
         WHERE dv.user_id = ?
           AND (dv.id = d.active_version_id OR dv.version_number = d.latest_version_number)`,
      )
      .all(userId);

    const verById = new Map<string, DocumentVersionSummary>();
    const latestByDocId = new Map<string, DocumentVersionSummary>();
    for (const vr of verRows) {
      const mapped = mapVersionRow(vr);
      verById.set(mapped.id, mapped);
      const prev = latestByDocId.get(mapped.documentId);
      if (!prev || mapped.versionNumber > prev.versionNumber) {
        latestByDocId.set(mapped.documentId, mapped);
      }
    }

    return docRows.map((d) => {
      const id = String(d.id);
      const activeVersionId = d.active_version_id ? String(d.active_version_id) : null;
      return {
        id,
        title: String(d.title),
        normalizedKey: String(d.normalized_key),
        activeVersionId,
        latestVersionNumber: Number(d.latest_version_number),
        status: String(d.status) as DocumentStatus,
        createdAt: String(d.created_at),
        updatedAt: String(d.updated_at),
        activeVersion: (activeVersionId ? verById.get(activeVersionId) : undefined) ?? latestByDocId.get(id) ?? null,
      };
    });
  }

  public getDocumentDetail(userId: string, documentId: string): DocumentDetail | null {
    const docRow = this.db
      .prepare(
        `SELECT id, title, normalized_key, active_version_id, latest_version_number, status, created_at, updated_at
         FROM documents
         WHERE id = ? AND user_id = ?`,
      )
      .get(documentId, userId);
    if (!docRow) return null;

    const verRows = this.db
      .prepare(
        `SELECT * FROM document_versions
         WHERE document_id = ? AND user_id = ?
         ORDER BY version_number DESC`,
      )
      .all(documentId, userId);

    const versions = verRows.map(mapVersionRow);
    const activeVersionId = docRow.active_version_id ? String(docRow.active_version_id) : null;
    const activeVersion = versions.find((v) => v.id === activeVersionId) ?? versions[0] ?? null;

    return {
      id: String(docRow.id),
      title: String(docRow.title),
      normalizedKey: String(docRow.normalized_key),
      activeVersionId,
      latestVersionNumber: Number(docRow.latest_version_number),
      status: String(docRow.status) as DocumentStatus,
      createdAt: String(docRow.created_at),
      updatedAt: String(docRow.updated_at),
      activeVersion,
      versions,
    };
  }

  public getVersionRecord(
    userId: string,
    documentId: string,
    versionId: string,
  ): { version: DocumentVersionSummary; storagePath: string } | null {
    const row = this.db
      .prepare('SELECT * FROM document_versions WHERE id = ? AND document_id = ? AND user_id = ?')
      .get(versionId, documentId, userId);
    if (!row) return null;
    return {
      version: mapVersionRow(row),
      storagePath: String(row.storage_path),
    };
  }

  public getActiveVersionRecords(
    userId: string,
    scopedDocumentIds?: string[] | null,
  ): Array<{
    documentId: string;
    title: string;
    versionId: string;
    versionNumber: number;
    dossier: DocumentDossier | null;
  }> {
    const baseSql = `
      SELECT d.id AS document_id, d.title, dv.id AS version_id, dv.version_number, dv.dossier_json
      FROM documents d
      JOIN document_versions dv ON dv.id = d.active_version_id
      WHERE d.user_id = ? AND dv.user_id = ? AND dv.is_active = 1 AND d.status = 'ready'
    `;
    const rows =
      scopedDocumentIds && scopedDocumentIds.length > 0
        ? this.db
            .prepare(
              `${baseSql} AND d.id IN (${scopedDocumentIds.map(() => '?').join(',')}) ORDER BY d.updated_at DESC`,
            )
            .all(userId, userId, ...scopedDocumentIds)
        : this.db.prepare(`${baseSql} ORDER BY d.updated_at DESC`).all(userId, userId);

    return rows.map((r) => ({
      documentId: String(r.document_id),
      title: String(r.title),
      versionId: String(r.version_id),
      versionNumber: Number(r.version_number),
      dossier: parseJson<DocumentDossier | null>(r.dossier_json, null),
    }));
  }

  public deleteSupersededVersion(userId: string, documentId: string, versionId: string): boolean {
    return this.appDb.transaction(() => {
      const row = this.db
        .prepare('SELECT id, is_active FROM document_versions WHERE id = ? AND document_id = ? AND user_id = ?')
        .get(versionId, documentId, userId);
      if (!row) return false;
      if (Number(row.is_active) === 1) {
        throw new Error('Cannot delete active version individually; delete the document or upload a newer version.');
      }
      this.db.prepare('DELETE FROM chunks WHERE version_id = ? AND user_id = ?').run(versionId, userId);
      this.db.prepare('DELETE FROM document_versions WHERE id = ? AND user_id = ?').run(versionId, userId);
      this.scrubDocumentOrVersionCitations(userId, { versionId });
      return true;
    });
  }

  public deleteDocumentHard(userId: string, documentId: string): boolean {
    return this.appDb.transaction(() => {
      const existing = this.db
        .prepare('SELECT id FROM documents WHERE id = ? AND user_id = ?')
        .get(documentId, userId);
      if (!existing) return false;

      this.db.prepare('DELETE FROM chunks_fts WHERE document_id = ? AND user_id = ?').run(documentId, userId);
      this.db.prepare('DELETE FROM chunks WHERE document_id = ? AND user_id = ?').run(documentId, userId);
      this.db.prepare('DELETE FROM document_versions WHERE document_id = ? AND user_id = ?').run(documentId, userId);
      this.db.prepare('DELETE FROM documents WHERE id = ? AND user_id = ?').run(documentId, userId);

      // Scrub any stored citation snippets & searched document names referencing this deleted doc
      this.scrubDocumentOrVersionCitations(userId, { documentId });

      // Remove deleted document ID from conversation scopes
      const convRows = this.db
        .prepare('SELECT id, scoped_document_ids_json FROM conversations WHERE user_id = ? AND scoped_document_ids_json IS NOT NULL')
        .all(userId);
      for (const cr of convRows) {
        const ids = parseJson<string[] | null>(cr.scoped_document_ids_json, null);
        if (ids && ids.includes(documentId)) {
          const next = ids.filter((id) => id !== documentId);
          this.db
            .prepare('UPDATE conversations SET scoped_document_ids_json = ? WHERE id = ? AND user_id = ?')
            .run(next.length > 0 ? JSON.stringify(next) : null, String(cr.id), userId);
        }
      }

      // Rebuild FTS5 index to purge any residual deleted tokens from FTS B-tree segments
      this.appDb.rebuildFts();
      return true;
    });
  }

  private scrubDocumentOrVersionCitations(
    userId: string,
    target: { documentId?: string; versionId?: string },
  ): void {
    const msgRows = this.db
      .prepare('SELECT id, citations_json, searched_documents_json FROM messages WHERE user_id = ?')
      .all(userId);

    const updateStmt = this.db.prepare(
      'UPDATE messages SET citations_json = ?, searched_documents_json = ? WHERE id = ? AND user_id = ?',
    );

    for (const row of msgRows) {
      const citations = parseJson<Citation[]>(row.citations_json, []);
      const searched = parseJson<Array<{ id: string; title: string; versionNumber: number }>>(
        row.searched_documents_json,
        [],
      );

      let modified = false;
      const nextCitations = citations.map((c) => {
        const matches =
          (target.documentId && c.documentId === target.documentId) ||
          (target.versionId && c.versionId === target.versionId);
        if (!matches) return c;
        modified = true;
        return {
          ...c,
          documentTitle: 'Deleted document',
          sectionPath: [],
          excerpt: '[Removed: source document deleted]',
          highlightTerms: [],
          status: 'deleted' as const,
        };
      });

      const nextSearched = target.documentId
        ? searched.filter((s) => {
            if (s.id === target.documentId) {
              modified = true;
              return false;
            }
            return true;
          })
        : searched;

      if (modified) {
        updateStmt.run(JSON.stringify(nextCitations), JSON.stringify(nextSearched), String(row.id), userId);
      }
    }
  }

  // ---------------- Retrieval & Chunks ----------------

  public getActiveChunksWithVectors(
    userId: string,
    scopedDocumentIds?: string[] | null,
  ): ActiveChunkCandidate[] {
    const baseSql = `
      SELECT c.id, c.document_id, c.version_id, d.title AS document_title, dv.version_number,
             c.chunk_index, c.chunk_type, c.page_start, c.page_end, c.section_path_json,
             c.content, c.table_headers_json, c.table_caption, c.row_range_json,
             c.token_estimate, c.embedding
      FROM chunks c
      JOIN document_versions dv ON dv.id = c.version_id
      JOIN documents d ON d.id = c.document_id
      WHERE c.user_id = ? AND c.is_active = 1 AND dv.user_id = ? AND dv.is_active = 1 AND d.user_id = ?
    `;

    const rows =
      scopedDocumentIds && scopedDocumentIds.length > 0
        ? this.db
            .prepare(`${baseSql} AND c.document_id IN (${scopedDocumentIds.map(() => '?').join(',')})`)
            .all(userId, userId, userId, ...scopedDocumentIds)
        : this.db.prepare(baseSql).all(userId, userId, userId);

    return rows.map((r) => ({
      id: String(r.id),
      documentId: String(r.document_id),
      versionId: String(r.version_id),
      documentTitle: String(r.document_title),
      versionNumber: Number(r.version_number),
      chunkIndex: Number(r.chunk_index),
      chunkType: String(r.chunk_type) as ChunkType,
      pageStart: Number(r.page_start),
      pageEnd: Number(r.page_end),
      sectionPath: parseJson<string[]>(r.section_path_json, []),
      content: String(r.content),
      tableHeaders: parseJson<string[] | null>(r.table_headers_json, null),
      tableCaption: r.table_caption ? String(r.table_caption) : null,
      rowRange: parseJson<[number, number] | null>(r.row_range_json, null),
      tokenEstimate: Number(r.token_estimate),
      embedding: uint8ToFloat32(r.embedding as Uint8Array),
    }));
  }

  public searchFts(
    userId: string,
    ftsQuery: string,
    limit: number,
    scopedDocumentIds?: string[] | null,
  ): FtsMatchRow[] {
    if (!ftsQuery.trim()) return [];
    const baseSql = `
      SELECT f.chunk_id, bm25(chunks_fts, 2.0, 1.5, 1.0) AS score
      FROM chunks_fts f
      JOIN chunks c ON c.id = f.chunk_id
      JOIN document_versions dv ON dv.id = c.version_id
      WHERE chunks_fts MATCH ?
        AND f.user_id = ?
        AND c.user_id = ?
        AND c.is_active = 1
        AND dv.is_active = 1
    `;
    const rows =
      scopedDocumentIds && scopedDocumentIds.length > 0
        ? this.db
            .prepare(
              `${baseSql} AND c.document_id IN (${scopedDocumentIds.map(() => '?').join(',')}) ORDER BY score ASC LIMIT ?`,
            )
            .all(ftsQuery, userId, userId, ...scopedDocumentIds, limit)
        : this.db.prepare(`${baseSql} ORDER BY score ASC LIMIT ?`).all(ftsQuery, userId, userId, limit);

    return rows.map((r) => ({
      chunkId: String(r.chunk_id),
      bm25Score: Number(r.score),
    }));
  }

  public getChunkWithContext(
    userId: string,
    chunkId: string,
    window = 1,
  ): {
    chunk: ChunkDetail;
    documentTitle: string;
    versionNumber: number;
    isVersionActive: boolean;
    surrounding: ChunkDetail[];
  } | null {
    const row = this.db
      .prepare(
        `SELECT c.*, d.title AS document_title, dv.version_number, dv.is_active AS version_active
         FROM chunks c
         JOIN documents d ON d.id = c.document_id
         JOIN document_versions dv ON dv.id = c.version_id
         WHERE c.id = ? AND c.user_id = ?`,
      )
      .get(chunkId, userId);

    if (!row) return null;
    const chunk = mapChunkRow(row);

    const surroundingRows = this.db
      .prepare(
        `SELECT * FROM chunks
         WHERE version_id = ? AND user_id = ? AND chunk_index BETWEEN ? AND ?
         ORDER BY chunk_index ASC`,
      )
      .all(chunk.versionId, userId, Math.max(0, chunk.chunkIndex - window), chunk.chunkIndex + window);

    return {
      chunk,
      documentTitle: String(row.document_title),
      versionNumber: Number(row.version_number),
      isVersionActive: Number(row.version_active) === 1,
      surrounding: surroundingRows.map(mapChunkRow),
    };
  }

  public getVersionChunks(
    userId: string,
    documentId: string,
    versionId: string,
    options?: { page?: number; chunkType?: ChunkType; limit?: number; offset?: number },
  ): ChunkDetail[] {
    const conditions = ['version_id = ?', 'document_id = ?', 'user_id = ?'];
    const params: Array<string | number> = [versionId, documentId, userId];

    if (options?.page !== undefined) {
      conditions.push('page_start <= ? AND page_end >= ?');
      params.push(options.page, options.page);
    }
    if (options?.chunkType) {
      conditions.push('chunk_type = ?');
      params.push(options.chunkType);
    }

    const limit = Math.min(options?.limit ?? 100, 250);
    const offset = Math.max(options?.offset ?? 0, 0);
    params.push(limit, offset);

    const rows = this.db
      .prepare(
        `SELECT * FROM chunks
         WHERE ${conditions.join(' AND ')}
         ORDER BY chunk_index ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params);

    return rows.map(mapChunkRow);
  }

  // ---------------- Conversations & Messages ----------------

  public createConversation(userId: string, title: string, scopedDocumentIds: string[] | null): ConversationSummary {
    const id = crypto.randomUUID();
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO conversations (id, user_id, title, scoped_document_ids_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, userId, title, scopedDocumentIds ? JSON.stringify(scopedDocumentIds) : null, ts, ts);

    return {
      id,
      title,
      scopedDocumentIds,
      createdAt: ts,
      updatedAt: ts,
      messageCount: 0,
    };
  }

  public listConversations(userId: string): ConversationSummary[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.title, c.scoped_document_ids_json, c.created_at, c.updated_at,
                (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
         FROM conversations c
         WHERE c.user_id = ?
         ORDER BY c.updated_at DESC`,
      )
      .all(userId);

    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      scopedDocumentIds: parseJson<string[] | null>(r.scoped_document_ids_json, null),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      messageCount: Number(r.message_count),
    }));
  }

  public getConversationDetail(userId: string, conversationId: string): ConversationDetail | null {
    const conv = this.db
      .prepare(
        'SELECT id, title, scoped_document_ids_json, created_at, updated_at FROM conversations WHERE id = ? AND user_id = ?',
      )
      .get(conversationId, userId);
    if (!conv) return null;

    const activeVersionIds = new Set(
      this.db
        .prepare('SELECT id FROM document_versions WHERE user_id = ? AND is_active = 1')
        .all(userId)
        .map((r) => String(r.id)),
    );
    const activeDocIds = new Set(
      this.db
        .prepare('SELECT id FROM documents WHERE user_id = ?')
        .all(userId)
        .map((r) => String(r.id)),
    );

    const msgRows = this.db
      .prepare('SELECT * FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC')
      .all(conversationId, userId);

    const messages: ChatMessage[] = msgRows.map((m) => {
      const rawCitations = parseJson<Citation[]>(m.citations_json, []);
      const annotatedCitations = rawCitations.map((c) => {
        if (c.status === 'deleted' || !activeDocIds.has(c.documentId)) {
          return { ...c, status: 'deleted' as const };
        }
        return {
          ...c,
          status: activeVersionIds.has(c.versionId) ? ('active' as const) : ('superseded' as const),
        };
      });

      return {
        id: String(m.id),
        conversationId: String(m.conversation_id),
        role: String(m.role) as 'user' | 'assistant',
        content: String(m.content),
        groundingStatus: m.grounding_status ? (String(m.grounding_status) as GroundingStatus) : null,
        citations: annotatedCitations,
        searchedDocuments: parseJson<Array<{ id: string; title: string; versionNumber: number }>>(
          m.searched_documents_json,
          [],
        ),
        providerUsed: m.provider_used ? (String(m.provider_used) as LLMProviderType) : null,
        modelUsed: m.model_used ? String(m.model_used) : null,
        createdAt: String(m.created_at),
      };
    });

    return {
      id: String(conv.id),
      title: String(conv.title),
      scopedDocumentIds: parseJson<string[] | null>(conv.scoped_document_ids_json, null),
      createdAt: String(conv.created_at),
      updatedAt: String(conv.updated_at),
      messageCount: messages.length,
      messages,
    };
  }

  public updateConversationScope(userId: string, conversationId: string, scopedDocumentIds: string[] | null): boolean {
    const res = this.db
      .prepare('UPDATE conversations SET scoped_document_ids_json = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(scopedDocumentIds ? JSON.stringify(scopedDocumentIds) : null, nowIso(), conversationId, userId);
    return Number(res.changes) > 0;
  }

  public updateConversationTitle(userId: string, conversationId: string, title: string): void {
    this.db
      .prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(title, nowIso(), conversationId, userId);
  }

  public deleteConversation(userId: string, conversationId: string): boolean {
    const res = this.db
      .prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?')
      .run(conversationId, userId);
    return Number(res.changes) > 0;
  }

  public addMessage(params: {
    userId: string;
    conversationId: string;
    role: 'user' | 'assistant';
    content: string;
    groundingStatus?: GroundingStatus | null;
    citations?: Citation[];
    searchedDocuments?: Array<{ id: string; title: string; versionNumber: number }>;
    providerUsed?: LLMProviderType | null;
    modelUsed?: string | null;
  }): ChatMessage {
    const id = crypto.randomUUID();
    const createdAt = nowIso();
    this.appDb.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO messages
             (id, conversation_id, user_id, role, content, grounding_status, citations_json, searched_documents_json, provider_used, model_used, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          params.conversationId,
          params.userId,
          params.role,
          params.content,
          params.groundingStatus ?? null,
          JSON.stringify(params.citations ?? []),
          JSON.stringify(params.searchedDocuments ?? []),
          params.providerUsed ?? null,
          params.modelUsed ?? null,
          createdAt,
        );

      this.db
        .prepare('UPDATE conversations SET updated_at = ? WHERE id = ? AND user_id = ?')
        .run(createdAt, params.conversationId, params.userId);
    });

    return {
      id,
      conversationId: params.conversationId,
      role: params.role,
      content: params.content,
      groundingStatus: params.groundingStatus ?? null,
      citations: params.citations ?? [],
      searchedDocuments: params.searchedDocuments ?? [],
      providerUsed: params.providerUsed ?? null,
      modelUsed: params.modelUsed ?? null,
      createdAt,
    };
  }
}
