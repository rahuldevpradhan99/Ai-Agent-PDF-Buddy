'use client';

import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Eye,
  FileSpreadsheet,
  FileText,
  GitBranch,
  Loader2,
  LogIn,
  LogOut,
  MessageSquarePlus,
  MessagesSquare,
  Settings,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  ConversationSummary,
  DocumentSummary,
  UserPublic,
} from '@docbuddy/shared';
import { SUPPORTED_EXTENSIONS } from '@docbuddy/shared';

interface DocumentSidebarProps {
  user: UserPublic;
  documents: DocumentSummary[];
  conversations: ConversationSummary[];
  activeConversationId: string | null;
  scopedDocumentIds: string[];
  inspectedDocumentId: string | null;
  uploading: boolean;
  onFilesSelected: (files: File[]) => void;
  onUploadNewVersion: (documentId: string, file: File) => void;
  onToggleScopeDoc: (documentId: string) => void;
  onClearScope: () => void;
  onInspectDocument: (documentId: string) => void;
  onRequestDeleteDocument: (doc: DocumentSummary) => void;
  onNewConversation: () => void;
  onSelectConversation: (conversationId: string) => void;
  onDeleteConversation: (conversationId: string) => void;
  onOpenSettings: () => void;
  onOpenAuth: () => void;
  onLogout: () => void;
}

export function DocumentSidebar({
  user,
  documents,
  conversations,
  activeConversationId,
  scopedDocumentIds,
  inspectedDocumentId,
  uploading,
  onFilesSelected,
  onUploadNewVersion,
  onToggleScopeDoc,
  onClearScope,
  onInspectDocument,
  onRequestDeleteDocument,
  onNewConversation,
  onSelectConversation,
  onDeleteConversation,
  onOpenSettings,
  onOpenAuth,
  onLogout,
}: DocumentSidebarProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const versionInputRef = useRef<HTMLInputElement | null>(null);
  const [targetVersionDocId, setTargetVersionDocId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) onFilesSelected(files);
  }

  return (
    <aside className="flex h-full w-full flex-col border-r border-slate-200 bg-white">
      {/* Brand header */}
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-xs font-bold text-amber-300">
            DV
          </div>
          <span className="font-semibold tracking-tight text-slate-900">DocVault</span>
        </div>
        <button
          type="button"
          onClick={onNewConversation}
          title="New chat"
          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
        >
          <MessageSquarePlus className="h-3.5 w-3.5" />
          New chat
        </button>
      </div>

      {/* Upload Dropzone */}
      <div className="border-b border-slate-200 p-3">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          className={`cursor-pointer rounded-xl border-2 border-dashed px-3 py-3 text-center transition ${
            dragging
              ? 'border-amber-500 bg-amber-50/70'
              : 'border-slate-200 bg-stone-50/60 hover:border-slate-300 hover:bg-stone-100/60'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={SUPPORTED_EXTENSIONS.join(',')}
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              if (files.length > 0) onFilesSelected(files);
              e.target.value = '';
            }}
          />
          <input
            ref={versionInputRef}
            type="file"
            accept={SUPPORTED_EXTENSIONS.join(',')}
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file && targetVersionDocId) {
                onUploadNewVersion(targetVersionDocId, file);
              }
              setTargetVersionDocId(null);
              e.target.value = '';
            }}
          />
          <div className="flex items-center justify-center gap-2 text-xs font-semibold text-slate-700">
            {uploading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
                Uploading & indexing...
              </>
            ) : (
              <>
                <Upload className="h-4 w-4 text-amber-600" />
                Upload or drop documents
              </>
            )}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            PDF, DOCX, XLSX, CSV, MD, TXT (max 50 MB)
          </p>
        </div>
      </div>

      {/* Scrollable Documents + Conversations */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-5">
        {/* Documents section */}
        <div>
          <div className="mb-2 flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Private Library ({documents.length})
            </span>
            {scopedDocumentIds.length > 0 && (
              <button
                type="button"
                onClick={onClearScope}
                className="text-[11px] font-medium text-amber-700 hover:text-amber-900"
              >
                Clear scope ({scopedDocumentIds.length})
              </button>
            )}
          </div>

          {documents.length === 0 ? (
            <div className="rounded-lg border border-slate-200/70 bg-slate-50 p-3 text-xs text-slate-500">
              No documents yet. Upload a file above to create your private knowledge base.
            </div>
          ) : (
            <div className="space-y-1.5">
              {documents.map((doc) => {
                const isScoped = scopedDocumentIds.includes(doc.id);
                const isInspected = inspectedDocumentId === doc.id;
                const dossier = doc.activeVersion?.dossier;
                const hasScanWarning = (dossier?.stats.scannedPages ?? 0) > 0;
                const isTabular = (dossier?.stats.tableCount ?? 0) > 0;

                return (
                  <div
                    key={doc.id}
                    className={`group rounded-xl border p-2.5 transition ${
                      isInspected
                        ? 'border-slate-900 bg-slate-50 shadow-xs'
                        : isScoped
                          ? 'border-amber-300 bg-amber-50/40'
                          : 'border-slate-200/80 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <button
                        type="button"
                        disabled={doc.status !== 'ready'}
                        onClick={() => onToggleScopeDoc(doc.id)}
                        title={
                          doc.status === 'ready'
                            ? 'Include/exclude in chat search scope'
                            : 'Wait for indexing to complete'
                        }
                        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                          isScoped
                            ? 'border-amber-600 bg-amber-600 text-white'
                            : 'border-slate-300 bg-white text-transparent hover:border-slate-400'
                        } disabled:opacity-40`}
                      >
                        <Check className="h-3 w-3" />
                      </button>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          {isTabular ? (
                            <FileSpreadsheet className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          ) : (
                            <FileText className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                          )}
                          <button
                            type="button"
                            onClick={() => onInspectDocument(doc.id)}
                            className="truncate text-left text-xs font-semibold text-slate-900 hover:underline"
                            title={doc.title}
                          >
                            {doc.title}
                          </button>
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-medium text-slate-700">
                            v{doc.latestVersionNumber}
                          </span>

                          {doc.status === 'ready' && dossier && (
                            <span className="text-slate-500">
                              {dossier.stats.pageCount}p · {dossier.stats.tableCount} tbl
                            </span>
                          )}

                          {doc.status === 'indexing' && (
                            <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              Indexing
                            </span>
                          )}

                          {doc.status === 'error' && (
                            <span
                              className="text-rose-600 font-medium truncate"
                              title={doc.activeVersion?.errorMessage ?? 'Indexing failed'}
                            >
                              Failed
                            </span>
                          )}

                          {hasScanWarning && (
                            <span
                              title={`${dossier?.stats.scannedPages} page(s) have no extractable text`}
                              className="inline-flex items-center gap-0.5 text-amber-700"
                            >
                              <AlertTriangle className="h-3 w-3" />
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Quick actions */}
                    <div className="mt-2 flex items-center justify-end gap-1 border-t border-slate-100 pt-1.5">
                      <button
                        type="button"
                        onClick={() => onInspectDocument(doc.id)}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                        title="Inspect dossier, tables, outline, and versions"
                      >
                        <Eye className="h-3 w-3" />
                        Inspect
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setTargetVersionDocId(doc.id);
                          versionInputRef.current?.click();
                        }}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                        title="Upload newer version (retires old version immediately)"
                      >
                        <GitBranch className="h-3 w-3" />
                        New ver
                      </button>
                      <button
                        type="button"
                        onClick={() => onRequestDeleteDocument(doc)}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-rose-50 hover:text-rose-700"
                        title="Permanently delete document and all versions"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Conversations section */}
        <div>
          <div className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Conversations ({conversations.length})
          </div>
          {conversations.length === 0 ? (
            <p className="px-1 text-xs text-slate-400">No conversations yet.</p>
          ) : (
            <div className="space-y-1">
              {conversations.map((conv) => {
                const active = conv.id === activeConversationId;
                return (
                  <div
                    key={conv.id}
                    className={`group flex items-center justify-between rounded-lg px-2.5 py-2 text-xs transition ${
                      active
                        ? 'bg-slate-900 text-white font-medium'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectConversation(conv.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <MessagesSquare className="h-3.5 w-3.5 shrink-0 opacity-75" />
                      <span className="truncate">{conv.title}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteConversation(conv.id)}
                      title="Delete chat"
                      className={`ml-1 rounded p-1 opacity-0 transition group-hover:opacity-100 ${
                        active ? 'hover:bg-slate-700 text-slate-200' : 'hover:bg-rose-50 hover:text-rose-700 text-slate-400'
                      }`}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Footer User & Settings */}
      <div className="border-t border-slate-200 bg-stone-50/70 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-slate-900">
              {user.isGuest ? 'Private Guest Workspace' : user.name}
            </div>
            <div className="truncate text-[11px] text-slate-500">
              {user.isGuest ? 'Isolated to this browser session' : user.email}
            </div>
          </div>
          <div className="flex items-center gap-1">
            {user.isGuest && (
              <button
                type="button"
                onClick={onOpenAuth}
                title="Sign up or sign in"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
              >
                <LogIn className="h-3 w-3" />
                Sign in
              </button>
            )}
            <button
              type="button"
              onClick={onOpenSettings}
              title="AI Provider & Account Settings"
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900"
            >
              <Settings className="h-4 w-4" />
            </button>
            {!user.isGuest && (
              <button
                type="button"
                onClick={onLogout}
                title="Sign out"
                className="rounded-lg p-1.5 text-slate-600 hover:bg-rose-100 hover:text-rose-700"
              >
                <LogOut className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
