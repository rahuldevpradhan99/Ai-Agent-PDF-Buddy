'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  FileText,
  HelpCircle,
  Loader2,
  Menu,
  Send,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type {
  ChatMessage,
  Citation,
  DocumentSummary,
  ProviderStatus,
} from '@docbuddy/shared';
import { MarkdownWithCitations } from './MarkdownWithCitations';

interface ChatWorkspaceProps {
  documents: DocumentSummary[];
  messages: ChatMessage[];
  scopedDocumentIds: string[];
  providerStatus: ProviderStatus | null;
  sending: boolean;
  activeCitationKey: string | null;
  onSendQuestion: (question: string, overrideScopeIds?: string[]) => void;
  onSelectCitation: (citation: Citation) => void;
  onInspectDocument: (documentId: string) => void;
  onClearScope: () => void;
  onOpenSettings: () => void;
  onToggleMobileSidebar: () => void;
}

function GroundingBadge({ msg }: { msg: ChatMessage }) {
  if (msg.groundingStatus === 'grounded') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-900">
        <CheckCircle2 className="h-3 w-3" />
        Verified from {msg.citations.length} source{msg.citations.length === 1 ? '' : 's'}
      </span>
    );
  }
  if (msg.groundingStatus === 'not_found') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2.5 py-0.5 text-[11px] font-semibold text-slate-800">
        <HelpCircle className="h-3 w-3" />
        Not found in your documents (refused to guess)
      </span>
    );
  }
  if (msg.groundingStatus === 'extractive') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
        <ShieldCheck className="h-3 w-3" />
        Extractive Grounded Mode
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
      <AlertCircle className="h-3 w-3" />
      Partial evidence
    </span>
  );
}

export function ChatWorkspace({
  documents,
  messages,
  scopedDocumentIds,
  providerStatus,
  sending,
  activeCitationKey,
  onSendQuestion,
  onSelectCitation,
  onInspectDocument,
  onClearScope,
  onOpenSettings,
  onToggleMobileSidebar,
}: ChatWorkspaceProps) {
  const [input, setInput] = useState('');
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  const readyDocs = documents.filter((d) => d.status === 'ready');
  const scopedDocs =
    scopedDocumentIds.length > 0
      ? readyDocs.filter((d) => scopedDocumentIds.includes(d.id))
      : readyDocs;

  function submitForm(e?: React.FormEvent) {
    e?.preventDefault();
    const q = input.trim();
    if (!q || sending) return;
    setInput('');
    onSendQuestion(q);
  }

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col bg-stone-50/50">
      {/* Top Bar */}
      <header className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onToggleMobileSidebar}
            className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>

          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
            {scopedDocumentIds.length > 0 ? (
              <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-3 py-1 font-medium text-amber-950">
                <span>
                  Scoped to {scopedDocs.length} doc{scopedDocs.length === 1 ? '' : 's'}:{' '}
                  <strong className="font-semibold">
                    {scopedDocs.slice(0, 2).map((d) => `${d.title} (v${d.latestVersionNumber})`).join(', ')}
                    {scopedDocs.length > 2 ? ` +${scopedDocs.length - 2}` : ''}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={onClearScope}
                  className="ml-1 rounded px-1 font-bold hover:bg-amber-200/70"
                >
                  ×
                </button>
              </div>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 font-medium text-slate-700">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                Searching {readyDocs.length} active doc{readyDocs.length === 1 ? '' : 's'} (latest versions only)
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenSettings}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-50"
        >
          <Cpu className="h-3.5 w-3.5 text-amber-600" />
          {providerStatus ? (
            providerStatus.activeProvider === 'extractive' ? (
              <span>Extractive Mode · Connect AI</span>
            ) : providerStatus.activeProvider === 'puter' ? (
              <span>
                Puter.js (Keyless): <span className="font-mono text-[11px]">{providerStatus.activeModel}</span>
              </span>
            ) : (
              <span className="capitalize">
                {providerStatus.activeProvider}: <span className="font-mono text-[11px]">{providerStatus.activeModel}</span>
              </span>
            )
          ) : (
            <span>AI Settings</span>
          )}
        </button>
      </header>

      {/* Message Feed / Discovery Empty State */}
      <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        <div className="mx-auto max-w-3xl space-y-6">
          {messages.length === 0 ? (
            <div className="space-y-6 py-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
                <h2 className="text-lg font-semibold text-slate-900">
                  {readyDocs.length === 0
                    ? 'Upload your first private document'
                    : 'Ask anything about your documents'}
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  {readyDocs.length === 0
                    ? 'Drop PDFs (including table-heavy reports), Word docs, Excel workbooks, CSVs, or text files in the left panel. Every file stays private to your account.'
                    : 'Answers are strictly grounded in your active latest document versions with clickable source citations. If the documents do not contain the answer, DocVault tells you instead of guessing.'}
                </p>

                {readyDocs.length > 0 && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    {[
                      'What is this PDF about and what things are mentioned here?',
                      'Summarize the main points and key takeaways',
                      'What tables, numbers, or rules are included?',
                    ].map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => onSendQuestion(prompt)}
                        className="rounded-full border border-slate-200 bg-stone-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-amber-400 hover:bg-amber-50/50"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                )}

                {providerStatus?.activeProvider === 'extractive' && (
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-950">
                    <span>
                      <strong>No LLM connected yet:</strong> Questions run in verified Extractive Quote Mode. Connect Gemini, OpenAI, Anthropic, or local Ollama anytime.
                    </span>
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      className="rounded-lg bg-amber-900 px-3 py-1.5 font-semibold text-white hover:bg-amber-800"
                    >
                      Configure AI Provider
                    </button>
                  </div>
                )}
              </div>

              {readyDocs.length > 0 && (
                <div className="space-y-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <Sparkles className="h-3.5 w-3.5 text-amber-600" />
                    Document Dossiers & Starter Questions
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {scopedDocs.slice(0, 6).map((doc) => {
                      const dossier = doc.activeVersion?.dossier;
                      return (
                        <div
                          key={doc.id}
                          className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
                        >
                          <div>
                            <div className="flex items-start justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => onInspectDocument(doc.id)}
                                className="flex items-center gap-1.5 text-left text-sm font-semibold text-slate-900 hover:underline"
                              >
                                <FileText className="h-4 w-4 shrink-0 text-amber-600" />
                                <span className="line-clamp-1">{doc.title}</span>
                              </button>
                              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-700">
                                v{doc.latestVersionNumber}
                              </span>
                            </div>

                            {dossier && (
                              <>
                                <div className="mt-1 text-[11px] font-medium text-slate-500">
                                  {dossier.docType} · {dossier.stats.pageCount}p · {dossier.stats.tableCount} tables
                                </div>
                                <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-slate-600">
                                  {dossier.summary}
                                </p>
                              </>
                            )}
                          </div>

                          {dossier && dossier.suggestedQuestions.length > 0 && (
                            <div className="mt-3 space-y-1.5 border-t border-slate-100 pt-2.5">
                              {dossier.suggestedQuestions.slice(0, 2).map((q, qi) => (
                                <button
                                  key={qi}
                                  type="button"
                                  onClick={() => onSendQuestion(q)}
                                  className="w-full rounded-lg border border-slate-200 bg-stone-50 px-2.5 py-1.5 text-left text-[11px] font-medium text-slate-700 transition hover:border-amber-400 hover:bg-amber-50/50"
                                >
                                  {q}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : (
            messages.map((msg) => {
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-slate-900 px-4 py-3 text-sm text-white shadow-xs">
                      <p className="whitespace-pre-wrap">{msg.content}</p>
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={msg.id}
                  className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <GroundingBadge msg={msg} />
                    {msg.providerUsed && (
                      <span className="font-mono text-[11px] text-slate-400">
                        {msg.providerUsed}
                        {msg.modelUsed ? ` · ${msg.modelUsed}` : ''}
                      </span>
                    )}
                  </div>

                  <MarkdownWithCitations
                    content={msg.content}
                    citations={msg.citations}
                    onSelectCitation={onSelectCitation}
                    activeCitationKey={activeCitationKey}
                  />

                  {msg.citations.length > 0 && (
                    <div className="border-t border-slate-100 pt-3">
                      <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        Sources (click to inspect excerpt & context)
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {msg.citations.map((cit) => {
                          const key = `${cit.chunkId}:${cit.index}`;
                          const active = activeCitationKey === key;
                          return (
                            <button
                              key={key}
                              type="button"
                              onClick={() => onSelectCitation(cit)}
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition ${
                                active
                                  ? 'border-slate-900 bg-slate-900 text-white'
                                  : cit.status === 'deleted'
                                    ? 'border-rose-200 bg-rose-50 text-rose-700'
                                    : cit.status === 'superseded'
                                      ? 'border-amber-200 bg-amber-50/70 text-amber-900'
                                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-amber-400 hover:bg-amber-50/50'
                              }`}
                            >
                              <span className="font-bold">[{cit.index}]</span>
                              <span className="max-w-[180px] truncate font-medium">
                                {cit.documentTitle}
                              </span>
                              <span className="font-mono text-[11px] opacity-75">
                                v{cit.versionNumber} · p.{cit.pageStart}
                              </span>
                              {cit.chunkType === 'table' && (
                                <span className="rounded bg-emerald-100 px-1 text-[10px] font-semibold text-emerald-800">
                                  Table
                                </span>
                              )}
                              {cit.status === 'superseded' && (
                                <span className="text-[10px] font-semibold text-amber-800">
                                  (old ver)
                                </span>
                              )}
                              {cit.status === 'deleted' && (
                                <span className="text-[10px] font-semibold text-rose-700">
                                  (deleted)
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {msg.searchedDocuments.length > 0 && (
                    <div className="text-[11px] text-slate-400">
                      Searched:{' '}
                      {msg.searchedDocuments
                        .slice(0, 5)
                        .map((d) => `${d.title} (v${d.versionNumber})`)
                        .join(', ')}
                      {msg.searchedDocuments.length > 5
                        ? ` +${msg.searchedDocuments.length - 5} more`
                        : ''}
                    </div>
                  )}
                </div>
              );
            })
          )}

          {sending && (
            <div className="flex items-center gap-2.5 rounded-2xl border border-slate-200 bg-white px-5 py-4 text-xs font-medium text-slate-600 shadow-xs">
              <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
              Searching active document versions & verifying citations...
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* Composer */}
      <div className="border-t border-slate-200 bg-white px-4 py-3 sm:px-6">
        <form onSubmit={submitForm} className="mx-auto flex max-w-3xl items-end gap-2">
          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submitForm();
              }
            }}
            placeholder={
              readyDocs.length > 0
                ? 'Ask a question across your documents... (Enter to send, Shift+Enter for newline)'
                : 'Upload a document first, then ask questions...'
            }
            className="max-h-40 min-h-[44px] flex-1 resize-y rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="inline-flex h-[44px] items-center gap-1.5 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-40"
          >
            <Send className="h-4 w-4" />
            <span className="hidden sm:inline">Ask</span>
          </button>
        </form>
      </div>
    </main>
  );
}
