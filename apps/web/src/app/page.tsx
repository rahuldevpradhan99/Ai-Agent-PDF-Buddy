'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, GitBranch, Loader2, Trash2, X } from 'lucide-react';
import type {
  Citation,
  ConversationDetail,
  ConversationSummary,
  DocumentSummary,
  ProviderStatus,
  UploadVersionMatchSuggestion,
  UserPublic,
} from '@docbuddy/shared';
import { AuthModal } from '@/components/AuthModal';
import { AuthView } from '@/components/AuthView';
import { ChatWorkspace } from '@/components/ChatWorkspace';
import { DocumentSidebar } from '@/components/DocumentSidebar';
import { InspectorMode, InspectorPanel } from '@/components/InspectorPanel';
import { SettingsModal } from '@/components/SettingsModal';
import { api, ApiError, setNamedSessionMarker } from '@/lib/api';
import { runPuterChat } from '@/lib/puterClient';

interface PendingVersionPrompt {
  file: File;
  remainingFiles: File[];
  match: UploadVersionMatchSuggestion;
}

export default function HomePage() {
  const [authLoading, setAuthLoading] = useState(true);
  const [user, setUser] = useState<UserPublic | null>(null);

  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConversation, setActiveConversation] = useState<ConversationDetail | null>(null);
  const [scopedDocumentIds, setScopedDocumentIds] = useState<string[]>([]);
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(null);

  const [inspector, setInspector] = useState<InspectorMode>(null);
  const [activeCitationKey, setActiveCitationKey] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const [pendingVersionPrompt, setPendingVersionPrompt] = useState<PendingVersionPrompt | null>(null);
  const [confirmDeleteDoc, setConfirmDeleteDoc] = useState<DocumentSummary | null>(null);

  const refreshWorkspace = useCallback(async () => {
    const [docsRes, convsRes, provRes] = await Promise.all([
      api.documents.list(),
      api.conversations.list(),
      api.settings.getProvider(),
    ]);
    setDocuments(docsRes.documents);
    setConversations(convsRes.conversations);
    setProviderStatus(provRes);
    return { docs: docsRes.documents, convs: convsRes.conversations };
  }, []);

  const startFreshGuestWorkspace = useCallback(async () => {
    setNamedSessionMarker(false);
    const guestRes = await api.auth.guest();
    setUser(guestRes.user);
    setNamedSessionMarker(!guestRes.user.isGuest);
    setDocuments([]);
    setConversations([]);
    setActiveConversation(null);
    setScopedDocumentIds([]);
    setInspector(null);
    const { convs } = await refreshWorkspace();
    if (convs.length > 0) {
      const detail = await api.conversations.get(convs[0].id);
      setActiveConversation(detail.conversation);
      setScopedDocumentIds(detail.conversation.scopedDocumentIds ?? []);
    }
  }, [refreshWorkspace]);

  useEffect(() => {
    (async () => {
      try {
        // POST /api/auth/guest is idempotent: returns existing valid session or creates a fresh guest session with zero 401 errors
        const res = await api.auth.guest();
        setUser(res.user);
        setNamedSessionMarker(!res.user.isGuest);
        const { convs } = await refreshWorkspace();
        if (convs.length > 0) {
          const detail = await api.conversations.get(convs[0].id);
          setActiveConversation(detail.conversation);
          setScopedDocumentIds(detail.conversation.scopedDocumentIds ?? []);
        }
      } catch {
        setUser(null);
      } finally {
        setAuthLoading(false);
      }
    })();
  }, [refreshWorkspace]);

  // Poll gently while any document is indexing
  useEffect(() => {
    if (!user) return;
    const hasIndexing = documents.some((d) => d.status === 'indexing');
    if (!hasIndexing) return;

    const timer = setInterval(async () => {
      try {
        const res = await api.documents.list();
        setDocuments(res.documents);
      } catch {
        // ignore transient poll error
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [user, documents]);

  async function handleAuthenticated(newUser: UserPublic, upgradedFromGuest = false) {
    setUser(newUser);
    setNamedSessionMarker(!newUser.isGuest);
    if (!upgradedFromGuest) {
      setActiveConversation(null);
      setScopedDocumentIds([]);
      setInspector(null);
    }
    const { convs } = await refreshWorkspace();
    if (!upgradedFromGuest && convs.length > 0) {
      const detail = await api.conversations.get(convs[0].id);
      setActiveConversation(detail.conversation);
      setScopedDocumentIds(detail.conversation.scopedDocumentIds ?? []);
    }
  }

  async function handleLogout() {
    await api.auth.logout().catch(() => undefined);
    await startFreshGuestWorkspace().catch(() => setUser(null));
  }

  async function uploadSingleFile(file: File, replaceDocumentId?: string) {
    setUploading(true);
    setBannerError(null);
    try {
      const res = await api.documents.upload(file, { replaceDocumentId });
      await refreshWorkspace();
      if (res.document) {
        setInspector({ kind: 'document', documentId: res.document.id });
      }
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : `Failed to upload ${file.name}`);
    } finally {
      setUploading(false);
    }
  }

  async function processUploadQueue(files: File[]) {
    if (files.length === 0) return;
    const [head, ...rest] = files;
    try {
      const { match } = await api.documents.checkMatch(head.name);
      if (match) {
        setPendingVersionPrompt({ file: head, remainingFiles: rest, match });
        return;
      }
    } catch {
      // proceed with normal upload if checkMatch fails
    }
    await uploadSingleFile(head);
    if (rest.length > 0) {
      await processUploadQueue(rest);
    }
  }

  async function handleResolveVersionPrompt(replaceExisting: boolean) {
    if (!pendingVersionPrompt) return;
    const { file, remainingFiles, match } = pendingVersionPrompt;
    setPendingVersionPrompt(null);
    await uploadSingleFile(file, replaceExisting ? match.matchedDocumentId : undefined);
    if (remainingFiles.length > 0) {
      await processUploadQueue(remainingFiles);
    }
  }

  async function handleUploadNewVersion(documentId: string, file: File) {
    setUploading(true);
    setBannerError(null);
    try {
      await api.documents.uploadVersion(documentId, file);
      await refreshWorkspace();
      if (activeConversation) {
        const refreshed = await api.conversations.get(activeConversation.id);
        setActiveConversation(refreshed.conversation);
      }
      setInspector({ kind: 'document', documentId, initialTab: 'versions' });
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Failed to upload new version');
    } finally {
      setUploading(false);
    }
  }

  async function handleDeleteVersion(documentId: string, versionId: string) {
    setBannerError(null);
    try {
      await api.documents.deleteVersion(documentId, versionId);
      await refreshWorkspace();
      setInspector({ kind: 'document', documentId, initialTab: 'versions' });
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Failed to delete version');
    }
  }

  async function handleConfirmHardDelete() {
    if (!confirmDeleteDoc) return;
    const doc = confirmDeleteDoc;
    setConfirmDeleteDoc(null);
    setBannerError(null);
    try {
      await api.documents.deleteDocument(doc.id);
      setScopedDocumentIds((prev) => prev.filter((id) => id !== doc.id));
      if (inspector?.kind === 'document' && inspector.documentId === doc.id) {
        setInspector(null);
      }
      await refreshWorkspace();
      if (activeConversation) {
        const refreshed = await api.conversations.get(activeConversation.id);
        setActiveConversation(refreshed.conversation);
      }
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Failed to delete document');
    }
  }

  async function handleNewConversation() {
    setBannerError(null);
    const res = await api.conversations.create({
      scopedDocumentIds: scopedDocumentIds.length > 0 ? scopedDocumentIds : null,
    });
    const detail = await api.conversations.get(res.conversation.id);
    setActiveConversation(detail.conversation);
    await refreshWorkspace();
    setMobileSidebarOpen(false);
  }

  async function handleSelectConversation(conversationId: string) {
    setBannerError(null);
    const detail = await api.conversations.get(conversationId);
    setActiveConversation(detail.conversation);
    setScopedDocumentIds(detail.conversation.scopedDocumentIds ?? []);
    setMobileSidebarOpen(false);
  }

  async function handleDeleteConversation(conversationId: string) {
    await api.conversations.delete(conversationId);
    if (activeConversation?.id === conversationId) {
      setActiveConversation(null);
    }
    await refreshWorkspace();
  }

  async function handleSendQuestion(question: string, overrideScopeIds?: string[]) {
    setBannerError(null);
    setSending(true);
    try {
      const targetScope = overrideScopeIds
        ? overrideScopeIds
        : scopedDocumentIds.length > 0
          ? scopedDocumentIds
          : null;

      if (overrideScopeIds) {
        setScopedDocumentIds(overrideScopeIds);
      }

      let convId = activeConversation?.id;
      if (!convId) {
        const created = await api.conversations.create({ scopedDocumentIds: targetScope });
        convId = created.conversation.id;
      }

      const prepared = await api.conversations.prepare(convId, {
        question,
        scopedDocumentIds: targetScope,
      });

      setActiveConversation(prepared.conversation);

      if (prepared.status === 'ready_for_client_llm' && prepared.preparedId && prepared.messages) {
        let rawAnswer: string | null = null;
        let clientError: string | undefined;
        try {
          rawAnswer = await runPuterChat(prepared.messages, prepared.model);
        } catch (puterErr) {
          clientError = puterErr instanceof Error ? puterErr.message : 'Puter.js chat call failed';
        }

        const finalized = await api.conversations.finalize(convId, {
          preparedId: prepared.preparedId,
          rawAnswer,
          model: prepared.model,
          error: clientError,
        });
        setActiveConversation(finalized.conversation);
        await refreshWorkspace();
        if (finalized.llmError) {
          setBannerError(`Puter.js fallback to Extractive Mode: ${finalized.llmError}`);
        }
      } else {
        await refreshWorkspace();
        if (prepared.llmError) {
          setBannerError(`LLM fallback active: ${prepared.llmError}`);
        }
      }
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Failed to answer question');
    } finally {
      setSending(false);
    }
  }

  function handleSelectCitation(citation: Citation) {
    setActiveCitationKey(`${citation.chunkId}:${citation.index}`);
    setInspector({ kind: 'citation', citation });
  }

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-stone-50">
        <div className="flex items-center gap-2 text-sm font-medium text-slate-600">
          <Loader2 className="h-5 w-5 animate-spin text-amber-600" />
          Loading workspace...
        </div>
      </div>
    );
  }

  if (!user) {
    return <AuthView onAuthenticated={handleAuthenticated} />;
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-stone-50">
      {/* Desktop Sidebar */}
      <div className="hidden h-full w-80 shrink-0 lg:block">
        <DocumentSidebar
          user={user}
          documents={documents}
          conversations={conversations}
          activeConversationId={activeConversation?.id ?? null}
          scopedDocumentIds={scopedDocumentIds}
          inspectedDocumentId={inspector?.kind === 'document' ? inspector.documentId : null}
          uploading={uploading}
          onFilesSelected={processUploadQueue}
          onUploadNewVersion={handleUploadNewVersion}
          onToggleScopeDoc={(id) =>
            setScopedDocumentIds((prev) =>
              prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
            )
          }
          onClearScope={() => setScopedDocumentIds([])}
          onInspectDocument={(id) => {
            setActiveCitationKey(null);
            setInspector({ kind: 'document', documentId: id });
          }}
          onRequestDeleteDocument={(doc) => setConfirmDeleteDoc(doc)}
          onNewConversation={handleNewConversation}
          onSelectConversation={handleSelectConversation}
          onDeleteConversation={handleDeleteConversation}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenAuth={() => setAuthModalOpen(true)}
          onLogout={handleLogout}
        />
      </div>

      {/* Mobile Sidebar Drawer */}
      {mobileSidebarOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="h-full w-80 max-w-[85vw] shadow-2xl">
            <DocumentSidebar
              user={user}
              documents={documents}
              conversations={conversations}
              activeConversationId={activeConversation?.id ?? null}
              scopedDocumentIds={scopedDocumentIds}
              inspectedDocumentId={inspector?.kind === 'document' ? inspector.documentId : null}
              uploading={uploading}
              onFilesSelected={processUploadQueue}
              onUploadNewVersion={handleUploadNewVersion}
              onToggleScopeDoc={(id) =>
                setScopedDocumentIds((prev) =>
                  prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
                )
              }
              onClearScope={() => setScopedDocumentIds([])}
              onInspectDocument={(id) => {
                setInspector({ kind: 'document', documentId: id });
                setMobileSidebarOpen(false);
              }}
              onRequestDeleteDocument={(doc) => setConfirmDeleteDoc(doc)}
              onNewConversation={handleNewConversation}
              onSelectConversation={handleSelectConversation}
              onDeleteConversation={handleDeleteConversation}
              onOpenSettings={() => setSettingsOpen(true)}
              onOpenAuth={() => {
                setMobileSidebarOpen(false);
                setAuthModalOpen(true);
              }}
              onLogout={handleLogout}
            />
          </div>
          <div
            className="flex-1 bg-slate-950/40"
            onClick={() => setMobileSidebarOpen(false)}
          />
        </div>
      )}

      {/* Center Chat Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {bannerError && (
          <div className="flex items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{bannerError}</span>
            </div>
            <button
              type="button"
              onClick={() => setBannerError(null)}
              className="rounded p-0.5 hover:bg-rose-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <ChatWorkspace
          documents={documents}
          messages={activeConversation?.messages ?? []}
          scopedDocumentIds={scopedDocumentIds}
          providerStatus={providerStatus}
          sending={sending}
          activeCitationKey={activeCitationKey}
          onSendQuestion={handleSendQuestion}
          onSelectCitation={handleSelectCitation}
          onInspectDocument={(id) => {
            setActiveCitationKey(null);
            setInspector({ kind: 'document', documentId: id });
          }}
          onClearScope={() => setScopedDocumentIds([])}
          onOpenSettings={() => setSettingsOpen(true)}
          onToggleMobileSidebar={() => setMobileSidebarOpen(true)}
        />
      </div>

      {/* Right Inspector Panel */}
      {inspector && (
        <div className="fixed inset-y-0 right-0 z-30 h-full w-full max-w-md shadow-2xl xl:static xl:z-auto xl:w-[420px] xl:shadow-none">
          <InspectorPanel
            mode={inspector}
            onClose={() => {
              setInspector(null);
              setActiveCitationKey(null);
            }}
            onAskQuestion={(q, docId) => handleSendQuestion(q, docId ? [docId] : undefined)}
            onSwitchToDocument={(docId) => {
              setActiveCitationKey(null);
              setInspector({ kind: 'document', documentId: docId });
            }}
            onUploadNewVersion={handleUploadNewVersion}
            onDeleteVersion={handleDeleteVersion}
          />
        </div>
      )}

      {/* Settings Modal */}
      <SettingsModal
        open={settingsOpen}
        isGuest={user.isGuest}
        onClose={() => setSettingsOpen(false)}
        providerStatus={providerStatus}
        onProviderUpdated={(status) => setProviderStatus(status)}
        onAccountDeleted={() => {
          setSettingsOpen(false);
          startFreshGuestWorkspace().catch(() => setUser(null));
        }}
      />

      {/* Optional Sign Up / Sign In Modal */}
      <AuthModal
        open={authModalOpen}
        isGuest={user.isGuest}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticated}
      />

      {/* Smart Version Match Modal */}
      {pendingVersionPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="mb-3 flex items-center gap-2 text-base font-semibold text-slate-900">
              <GitBranch className="h-5 w-5 text-amber-600" />
              Newer version detected?
            </div>
            <p className="text-xs leading-relaxed text-slate-600">
              <strong className="text-slate-900">{pendingVersionPrompt.file.name}</strong> matches your existing document{' '}
              <strong className="text-slate-900">
                {pendingVersionPrompt.match.matchedTitle} (v{pendingVersionPrompt.match.currentVersionNumber})
              </strong>
              . Replacing it as <span className="font-mono font-semibold">v{pendingVersionPrompt.match.currentVersionNumber + 1}</span> immediately retires the old version from all answers.
            </p>
            <div className="mt-5 flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={() => handleResolveVersionPrompt(true)}
                className="flex-1 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                Update to v{pendingVersionPrompt.match.currentVersionNumber + 1} (Recommended)
              </button>
              <button
                type="button"
                onClick={() => handleResolveVersionPrompt(false)}
                className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Upload as separate doc
              </button>
            </div>
            <button
              type="button"
              onClick={() => setPendingVersionPrompt(null)}
              className="mt-2 w-full py-1 text-center text-xs text-slate-400 hover:text-slate-700"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Permanent Hard Delete Confirmation Modal */}
      {confirmDeleteDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="mb-2 flex items-center gap-2 text-base font-semibold text-rose-700">
              <Trash2 className="h-5 w-5" />
              Delete permanently?
            </div>
            <p className="text-xs leading-relaxed text-slate-600">
              This will immediately and permanently delete{' '}
              <strong className="text-slate-900">{confirmDeleteDoc.title}</strong> (all{' '}
              {confirmDeleteDoc.latestVersionNumber} version{confirmDeleteDoc.latestVersionNumber === 1 ? '' : 's'}), its stored files on disk, embeddings, full-text index entries, and any cached quote snippets in chat history.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteDoc(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmHardDelete}
                className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700"
              >
                Delete forever
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
