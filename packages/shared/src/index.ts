export type DocumentStatus = 'indexing' | 'ready' | 'error';
export type VersionStatus = 'indexing' | 'active' | 'superseded' | 'error';
export type ChunkType = 'prose' | 'table' | 'heading_list';

export type LLMProviderType = 'puter' | 'gemini' | 'openai' | 'anthropic' | 'ollama' | 'extractive';

export interface UserPublic {
  id: string;
  email: string;
  name: string;
  isGuest: boolean;
  createdAt: string;
}

export interface OutlineItem {
  title: string;
  level: number;
  page: number;
}

export interface TableSummary {
  caption: string;
  headers: string[];
  rowCount: number;
  pageStart: number;
  pageEnd: number;
  chunkId?: string;
}

export interface DocumentStats {
  pageCount: number;
  wordCount: number;
  chunkCount: number;
  tableCount: number;
  scannedPages: number;
  characterCount: number;
}

export interface DocumentDossier {
  docType: string;
  summary: string;
  outline: OutlineItem[];
  tables: TableSummary[];
  keyHighlights: string[];
  suggestedQuestions: string[];
  warnings: string[];
  stats: DocumentStats;
}

export interface DocumentVersionSummary {
  id: string;
  documentId: string;
  versionNumber: number;
  filename: string;
  mimeType: string;
  fileSizeBytes: number;
  sha256: string;
  status: VersionStatus;
  isActive: boolean;
  embeddingModel: string | null;
  errorMessage: string | null;
  dossier: DocumentDossier | null;
  createdAt: string;
  indexedAt: string | null;
}

export interface DocumentSummary {
  id: string;
  title: string;
  normalizedKey: string;
  activeVersionId: string | null;
  latestVersionNumber: number;
  status: DocumentStatus;
  createdAt: string;
  updatedAt: string;
  activeVersion: DocumentVersionSummary | null;
}

export interface DocumentDetail extends DocumentSummary {
  versions: DocumentVersionSummary[];
}

export interface ChunkDetail {
  id: string;
  documentId: string;
  versionId: string;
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
}

export interface Citation {
  index: number;
  chunkId: string;
  documentId: string;
  versionId: string;
  documentTitle: string;
  versionNumber: number;
  pageStart: number;
  pageEnd: number;
  sectionPath: string[];
  chunkType: ChunkType;
  excerpt: string;
  highlightTerms: string[];
  score: number;
  status?: 'active' | 'superseded' | 'deleted';
}

export type GroundingStatus = 'grounded' | 'partial' | 'not_found' | 'extractive';

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  groundingStatus: GroundingStatus | null;
  citations: Citation[];
  searchedDocuments: Array<{ id: string; title: string; versionNumber: number }>;
  providerUsed: LLMProviderType | null;
  modelUsed: string | null;
  createdAt: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  scopedDocumentIds: string[] | null;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

export interface ConversationDetail extends ConversationSummary {
  messages: ChatMessage[];
}

export interface ProviderStatus {
  activeProvider: LLMProviderType;
  activeModel: string;
  source: 'user_config' | 'server_env' | 'ollama_auto' | 'puter_default' | 'none';
  hasPersonalConfig: boolean;
  personalProvider: Exclude<LLMProviderType, 'extractive'> | null;
  personalModel: string | null;
  personalBaseUrl: string | null;
  hasPersonalApiKey: boolean;
  serverConfiguredProviders: Array<Exclude<LLMProviderType, 'extractive'>>;
  embeddingEngine: string;
}

export interface PrepareRagResponse {
  status: 'abstained' | 'ready_for_client_llm' | 'completed';
  conversation: ConversationDetail;
  assistantMessage?: ChatMessage;
  preparedId?: string;
  model?: string;
  messages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  llmError?: string;
}

export interface UploadVersionMatchSuggestion {
  matchedDocumentId: string;
  matchedTitle: string;
  currentVersionNumber: number;
}

export const SUPPORTED_EXTENSIONS = [
  '.pdf',
  '.docx',
  '.xlsx',
  '.csv',
  '.tsv',
  '.md',
  '.txt',
  '.html',
  '.json',
] as const;

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
