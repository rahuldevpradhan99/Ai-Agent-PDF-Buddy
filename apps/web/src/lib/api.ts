import type {
  ChatMessage,
  ChunkDetail,
  ChunkType,
  ConversationDetail,
  ConversationSummary,
  DocumentDetail,
  DocumentSummary,
  LLMProviderType,
  PrepareRagResponse,
  ProviderStatus,
  UploadVersionMatchSuggestion,
  UserPublic,
} from '@docbuddy/shared';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

let guestRecoveryPromise: Promise<void> | null = null;

function isNamedSessionStored(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem('docvault_named_user') === '1';
  } catch {
    return false;
  }
}

export function setNamedSessionMarker(isNamed: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (isNamed) {
      window.sessionStorage.setItem('docvault_named_user', '1');
    } else {
      window.sessionStorage.removeItem('docvault_named_user');
    }
  } catch {
    // ignore storage errors
  }
}

async function ensureGuestRecovery(): Promise<void> {
  if (!guestRecoveryPromise) {
    guestRecoveryPromise = fetch('/api/auth/guest', {
      method: 'POST',
      credentials: 'include',
    })
      .then((r) => {
        if (!r.ok) throw new Error('Guest recovery failed');
      })
      .finally(() => {
        guestRecoveryPromise = null;
      });
  }
  return guestRecoveryPromise;
}

async function apiFetch<T>(path: string, init?: RequestInit, allowRetry = true): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  });

  if (
    res.status === 401 &&
    allowRetry &&
    !path.startsWith('/api/auth/') &&
    !isNamedSessionStored() &&
    !(init?.body instanceof ReadableStream)
  ) {
    try {
      await ensureGuestRecovery();
      return apiFetch<T>(path, init, false);
    } catch {
      // fall through to standard 401 error
    }
  }

  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    const msg = typeof data.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new ApiError(msg, res.status);
  }

  return data as T;
}

export const api = {
  auth: {
    me: () => apiFetch<{ user: UserPublic }>('/api/auth/me'),
    guest: () => apiFetch<{ user: UserPublic }>('/api/auth/guest', { method: 'POST' }),
    signup: (body: { email: string; name: string; password: string }) =>
      apiFetch<{ user: UserPublic; upgradedFromGuest?: boolean }>('/api/auth/signup', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    login: (body: { email: string; password: string }) =>
      apiFetch<{ user: UserPublic }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    logout: () => apiFetch<{ ok: true }>('/api/auth/logout', { method: 'POST' }),
    deleteAccount: (password?: string) =>
      apiFetch<{ ok: true }>('/api/auth/account', {
        method: 'DELETE',
        body: JSON.stringify({ password }),
      }),
  },

  documents: {
    list: () => apiFetch<{ documents: DocumentSummary[] }>('/api/documents'),
    checkMatch: (filename: string) =>
      apiFetch<{ match: UploadVersionMatchSuggestion | null }>('/api/documents/check-match', {
        method: 'POST',
        body: JSON.stringify({ filename }),
      }),
    upload: (file: File, options?: { title?: string; replaceDocumentId?: string }) => {
      const fd = new FormData();
      fd.append('file', file);
      if (options?.title) fd.append('title', options.title);
      if (options?.replaceDocumentId) fd.append('replaceDocumentId', options.replaceDocumentId);
      return apiFetch<{ document: DocumentDetail }>('/api/documents', {
        method: 'POST',
        body: fd,
      });
    },
    uploadVersion: (documentId: string, file: File, title?: string) => {
      const fd = new FormData();
      fd.append('file', file);
      if (title) fd.append('title', title);
      return apiFetch<{ document: DocumentDetail }>(`/api/documents/${documentId}/versions`, {
        method: 'POST',
        body: fd,
      });
    },
    get: (documentId: string) => apiFetch<{ document: DocumentDetail }>(`/api/documents/${documentId}`),
    getChunks: (
      documentId: string,
      versionId: string,
      params?: { page?: number; chunkType?: ChunkType; limit?: number; offset?: number },
    ) => {
      const qs = new URLSearchParams();
      if (params?.page !== undefined) qs.set('page', String(params.page));
      if (params?.chunkType) qs.set('chunkType', params.chunkType);
      if (params?.limit !== undefined) qs.set('limit', String(params.limit));
      if (params?.offset !== undefined) qs.set('offset', String(params.offset));
      const q = qs.toString();
      return apiFetch<{ chunks: ChunkDetail[] }>(
        `/api/documents/${documentId}/versions/${versionId}/chunks${q ? `?${q}` : ''}`,
      );
    },
    deleteVersion: (documentId: string, versionId: string) =>
      apiFetch<{ ok: true; document: DocumentDetail }>(`/api/documents/${documentId}/versions/${versionId}`, {
        method: 'DELETE',
      }),
    deleteDocument: (documentId: string) =>
      apiFetch<{ ok: true }>(`/api/documents/${documentId}`, { method: 'DELETE' }),
    downloadUrl: (documentId: string, versionId: string) =>
      `/api/documents/${documentId}/versions/${versionId}/download`,
  },

  chunks: {
    getContext: (chunkId: string, window = 1) =>
      apiFetch<{
        chunk: ChunkDetail;
        documentTitle: string;
        versionNumber: number;
        isVersionActive: boolean;
        surrounding: ChunkDetail[];
      }>(`/api/chunks/${chunkId}/context?window=${window}`),
  },

  conversations: {
    list: () => apiFetch<{ conversations: ConversationSummary[] }>('/api/conversations'),
    create: (body?: { title?: string; scopedDocumentIds?: string[] | null }) =>
      apiFetch<{ conversation: ConversationSummary }>('/api/conversations', {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      }),
    get: (conversationId: string) =>
      apiFetch<{ conversation: ConversationDetail }>(`/api/conversations/${conversationId}`),
    update: (
      conversationId: string,
      body: { title?: string; scopedDocumentIds?: string[] | null },
    ) =>
      apiFetch<{ conversation: ConversationDetail }>(`/api/conversations/${conversationId}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    delete: (conversationId: string) =>
      apiFetch<{ ok: true }>(`/api/conversations/${conversationId}`, { method: 'DELETE' }),
    ask: (
      conversationId: string,
      body: { question: string; scopedDocumentIds?: string[] | null },
    ) =>
      apiFetch<{
        assistantMessage: ChatMessage;
        conversation: ConversationDetail;
        llmError?: string;
      }>(`/api/conversations/${conversationId}/messages`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    prepare: (
      conversationId: string,
      body: { question: string; scopedDocumentIds?: string[] | null },
    ) =>
      apiFetch<PrepareRagResponse>(`/api/conversations/${conversationId}/prepare`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    finalize: (
      conversationId: string,
      body: { preparedId: string; rawAnswer?: string | null; model?: string; error?: string },
    ) =>
      apiFetch<{
        assistantMessage: ChatMessage;
        conversation: ConversationDetail;
        llmError?: string;
      }>(`/api/conversations/${conversationId}/finalize`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
  },

  settings: {
    getProvider: () => apiFetch<ProviderStatus>('/api/settings/provider'),
    updateProvider: (body: {
      provider: Exclude<LLMProviderType, 'extractive'>;
      model?: string | null;
      baseUrl?: string | null;
      apiKey?: string | null;
    }) =>
      apiFetch<ProviderStatus>('/api/settings/provider', {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    clearProvider: () => apiFetch<ProviderStatus>('/api/settings/provider', { method: 'DELETE' }),
    testProvider: () =>
      apiFetch<{ ok: boolean; provider?: string; model?: string; mode?: string; sample?: string; error?: string }>(
        '/api/settings/provider/test',
        { method: 'POST' },
      ),
  },
};
