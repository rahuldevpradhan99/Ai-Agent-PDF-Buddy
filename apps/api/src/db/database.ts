import { DatabaseSync } from 'node:sqlite';

export class AppDatabase {
  public readonly db: DatabaseSync;
  private txDepth = 0;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        is_guest INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

      CREATE TABLE IF NOT EXISTS user_provider_settings (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        model TEXT,
        base_url TEXT,
        api_key_encrypted TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        normalized_key TEXT NOT NULL,
        active_version_id TEXT,
        latest_version_number INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'indexing',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_documents_user ON documents(user_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_documents_user_key ON documents(user_id, normalized_key);

      CREATE TABLE IF NOT EXISTS document_versions (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        version_number INTEGER NOT NULL,
        filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        file_size_bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        storage_path TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'indexing',
        is_active INTEGER NOT NULL DEFAULT 0,
        embedding_model TEXT,
        dossier_json TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        indexed_at TEXT,
        UNIQUE(document_id, version_number)
      );
      CREATE INDEX IF NOT EXISTS idx_versions_user_active ON document_versions(user_id, is_active);
      CREATE INDEX IF NOT EXISTS idx_versions_doc ON document_versions(document_id, version_number DESC);

      CREATE TABLE IF NOT EXISTS chunks (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        version_id TEXT NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        chunk_type TEXT NOT NULL,
        page_start INTEGER NOT NULL,
        page_end INTEGER NOT NULL,
        section_path_json TEXT NOT NULL,
        content TEXT NOT NULL,
        table_headers_json TEXT,
        table_caption TEXT,
        row_range_json TEXT,
        token_estimate INTEGER NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        embedding BLOB NOT NULL,
        embedding_dim INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chunks_user_active ON chunks(user_id, is_active, document_id);
      CREATE INDEX IF NOT EXISTS idx_chunks_version_order ON chunks(version_id, chunk_index);

      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        chunk_id UNINDEXED,
        user_id UNINDEXED,
        document_id UNINDEXED,
        version_id UNINDEXED,
        title,
        section_path,
        content,
        tokenize='porter unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS trg_chunks_after_delete
      AFTER DELETE ON chunks
      BEGIN
        DELETE FROM chunks_fts WHERE chunk_id = old.id;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_chunks_after_deactivate
      AFTER UPDATE OF is_active ON chunks
      WHEN new.is_active = 0 AND old.is_active = 1
      BEGIN
        DELETE FROM chunks_fts WHERE chunk_id = old.id;
      END;

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        scoped_document_ids_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        grounding_status TEXT,
        citations_json TEXT NOT NULL DEFAULT '[]',
        searched_documents_json TEXT NOT NULL DEFAULT '[]',
        provider_used TEXT,
        model_used TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_convo ON messages(conversation_id, created_at ASC);
    `);

    // Backfill is_guest column on existing databases created before guest sessions
    const userCols = this.db.prepare('PRAGMA table_info(users)').all();
    const hasIsGuest = userCols.some((c) => String(c.name) === 'is_guest');
    if (!hasIsGuest) {
      this.db.exec('ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0;');
    }
  }

  public transaction<T>(fn: () => T): T {
    const isTopLevel = this.txDepth === 0;
    const spName = `sp_${this.txDepth}`;
    this.txDepth++;
    try {
      if (isTopLevel) {
        this.db.exec('BEGIN IMMEDIATE;');
      } else {
        this.db.exec(`SAVEPOINT ${spName};`);
      }
      const result = fn();
      if (isTopLevel) {
        this.db.exec('COMMIT;');
      } else {
        this.db.exec(`RELEASE SAVEPOINT ${spName};`);
      }
      return result;
    } catch (err) {
      if (isTopLevel) {
        this.db.exec('ROLLBACK;');
      } else {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${spName};`);
        this.db.exec(`RELEASE SAVEPOINT ${spName};`);
      }
      throw err;
    } finally {
      this.txDepth--;
    }
  }

  public rebuildFts(): void {
    this.db.exec(`INSERT INTO chunks_fts(chunks_fts) VALUES('rebuild');`);
  }

  public close(): void {
    this.db.close();
  }
}
