'use client';

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Download,
  FileSpreadsheet,
  GitBranch,
  History,
  ListTree,
  Loader2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ChunkDetail,
  ChunkType,
  Citation,
  DocumentDetail,
} from '@docbuddy/shared';
import { api, ApiError } from '@/lib/api';
import { HighlightedProse, MarkdownWithCitations } from './MarkdownWithCitations';

export type InspectorMode =
  | { kind: 'citation'; citation: Citation }
  | { kind: 'document'; documentId: string; initialTab?: 'overview' | 'outline' | 'chunks' | 'versions'; targetPage?: number; targetChunkId?: string }
  | null;

interface InspectorPanelProps {
  mode: InspectorMode;
  onClose: () => void;
  onAskQuestion: (question: string, documentId?: string) => void;
  onSwitchToDocument: (documentId: string) => void;
  onUploadNewVersion: (documentId: string, file: File) => void;
  onDeleteVersion: (documentId: string, versionId: string) => void;
}

export function InspectorPanel({
  mode,
  onClose,
  onAskQuestion,
  onSwitchToDocument,
  onUploadNewVersion,
  onDeleteVersion,
}: InspectorPanelProps) {
  // Citation context state
  const [contextLoading, setContextLoading] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);
  const [surrounding, setSurrounding] = useState<ChunkDetail[]>([]);
  const [showContext, setShowContext] = useState(true);
  const [isVersionActive, setIsVersionActive] = useState<boolean>(true);

  // Document dossier state
  const [docDetail, setDocDetail] = useState<DocumentDetail | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const [docTab, setDocTab] = useState<'overview' | 'outline' | 'chunks' | 'versions'>('overview');
  const [chunks, setChunks] = useState<ChunkDetail[]>([]);
  const [chunksLoading, setChunksLoading] = useState(false);
  const [chunkTypeFilter, setChunkTypeFilter] = useState<'all' | ChunkType>('all');
  const [pageFilter, setPageFilter] = useState<number | undefined>(undefined);
  const [highlightChunkId, setHighlightChunkId] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!mode || mode.kind !== 'citation') return;
    const cit = mode.citation;
    if (cit.status === 'deleted') {
      setSurrounding([]);
      setContextError('This source document was permanently deleted.');
      return;
    }

    let cancelled = false;
    setContextLoading(true);
    setContextError(null);
    api.chunks
      .getContext(cit.chunkId, 1)
      .then((res) => {
        if (cancelled) return;
        setSurrounding(res.surrounding);
        setIsVersionActive(res.isVersionActive);
      })
      .catch((err) => {
        if (cancelled) return;
        setContextError(err instanceof ApiError ? err.message : 'Unable to load surrounding context');
        setSurrounding([]);
      })
      .finally(() => {
        if (!cancelled) setContextLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [mode]);

  useEffect(() => {
    if (!mode || mode.kind !== 'document') return;
    const targetTab = mode.initialTab ?? 'overview';
    setDocTab(targetTab);
    setPageFilter(mode.targetPage);
    setHighlightChunkId(mode.targetChunkId);
    setChunkTypeFilter('all');

    let cancelled = false;
    setDocLoading(true);
    api.documents
      .get(mode.documentId)
      .then((res) => {
        if (cancelled) return;
        setDocDetail(res.document);
      })
      .catch(() => {
        if (!cancelled) setDocDetail(null);
      })
      .finally(() => {
        if (!cancelled) setDocLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [mode]);

  useEffect(() => {
    if (!mode || mode.kind !== 'document' || docTab !== 'chunks' || !docDetail?.activeVersion) return;
    let cancelled = false;
    setChunksLoading(true);
    api.documents
      .getChunks(docDetail.id, docDetail.activeVersion.id, {
        page: pageFilter,
        chunkType: chunkTypeFilter === 'all' ? undefined : chunkTypeFilter,
        limit: 80,
      })
      .then((res) => {
        if (!cancelled) setChunks(res.chunks);
      })
      .catch(() => {
        if (!cancelled) setChunks([]);
      })
      .finally(() => {
        if (!cancelled) setChunksLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, docTab, docDetail, pageFilter, chunkTypeFilter]);

  if (!mode) return null;

  if (mode.kind === 'citation') {
    const cit = mode.citation;
    const pageLabel = cit.pageStart === cit.pageEnd ? `Page ${cit.pageStart}` : `Pages ${cit.pageStart}–${cit.pageEnd}`;

    return (
      <aside className="flex h-full w-full flex-col border-l border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-bold text-amber-900">
                [{cit.index}]
              </span>
              <h3 className="truncate text-sm font-semibold text-slate-900">Source Evidence</h3>
            </div>
            <p className="truncate text-xs text-slate-500">{cit.documentTitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono font-semibold text-slate-700">
              v{cit.versionNumber}
            </span>
            <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
              {pageLabel}
            </span>
            <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium capitalize text-slate-700">
              {cit.chunkType}
            </span>
            {cit.status === 'deleted' ? (
              <span className="rounded-md bg-rose-100 px-2 py-0.5 font-semibold text-rose-800">
                Deleted
              </span>
            ) : !isVersionActive || cit.status === 'superseded' ? (
              <span className="rounded-md bg-amber-100 px-2 py-0.5 font-semibold text-amber-900">
                Superseded by newer version
              </span>
            ) : (
              <span className="rounded-md bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800">
                Active version
              </span>
            )}
          </div>

          {cit.sectionPath.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
              <span className="font-semibold text-slate-700">Section:</span> {cit.sectionPath.join(' › ')}
            </div>
          )}

          {/* Cited excerpt */}
          <div className="rounded-xl border border-amber-200 bg-amber-50/30 p-3.5">
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-amber-900">
              Cited Excerpt
            </div>
            {cit.chunkType === 'table' ? (
              <div className="overflow-x-auto">
                <MarkdownWithCitations content={cit.excerpt} citations={[]} />
              </div>
            ) : (
              <HighlightedProse text={cit.excerpt} terms={cit.highlightTerms} />
            )}
          </div>

          {/* Surrounding context */}
          {cit.status !== 'deleted' && (
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">Surrounding Document Context</span>
                <button
                  type="button"
                  onClick={() => setShowContext((s) => !s)}
                  className="text-xs font-medium text-slate-500 hover:text-slate-900"
                >
                  {showContext ? 'Hide' : 'Show'}
                </button>
              </div>

              {showContext && (
                <div className="space-y-2.5">
                  {contextLoading && (
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading adjacent passages...
                    </div>
                  )}
                  {contextError && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                      {contextError}
                    </div>
                  )}
                  {!contextLoading &&
                    surrounding.map((ch) => {
                      const isTarget = ch.id === cit.chunkId;
                      return (
                        <div
                          key={ch.id}
                          className={`rounded-lg border p-3 text-xs ${
                            isTarget
                              ? 'border-amber-300 bg-amber-50/50'
                              : 'border-slate-200 bg-slate-50/60 text-slate-700'
                          }`}
                        >
                          <div className="mb-1 flex items-center justify-between text-[11px] text-slate-500">
                            <span>
                              Chunk #{ch.chunkIndex + 1} · p.{ch.pageStart} ({ch.chunkType})
                            </span>
                            {isTarget && <span className="font-semibold text-amber-800">Cited</span>}
                          </div>
                          {ch.chunkType === 'table' ? (
                            <div className="overflow-x-auto">
                              <MarkdownWithCitations content={ch.content} citations={[]} />
                            </div>
                          ) : (
                            <p className="whitespace-pre-wrap leading-relaxed">{ch.content}</p>
                          )}
                        </div>
                      );
                    })}
                </div>
              )}
            </div>
          )}
        </div>

        {cit.status !== 'deleted' && (
          <div className="flex items-center gap-2 border-t border-slate-200 bg-stone-50/60 p-3">
            <button
              type="button"
              onClick={() => onSwitchToDocument(cit.documentId)}
              className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Open Document Dossier
            </button>
            <a
              href={api.documents.downloadUrl(cit.documentId, cit.versionId)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" />
              File
            </a>
          </div>
        )}
      </aside>
    );
  }

  // Document Dossier View
  const activeVer = docDetail?.activeVersion ?? null;
  const dossier = activeVer?.dossier ?? null;

  return (
    <aside className="flex h-full w-full flex-col border-l border-slate-200 bg-white">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-slate-900">
            {docDetail?.title || 'Document Dossier'}
          </h3>
          {activeVer && (
            <p className="truncate text-xs text-slate-500">
              v{activeVer.versionNumber} · {dossier?.docType || 'Document'}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Tabs */}
      <div className="flex border-b border-slate-200 px-2 pt-1.5 text-xs">
        {(
          [
            { id: 'overview', label: 'Overview', icon: Sparkles },
            { id: 'outline', label: 'Outline', icon: ListTree },
            { id: 'chunks', label: 'Explore', icon: BookOpen },
            { id: 'versions', label: 'Versions', icon: History },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = docTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setDocTab(t.id)}
              className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 font-medium transition ${
                active
                  ? 'border-slate-900 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {docLoading && (
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading document dossier...
          </div>
        )}

        {!docLoading && docDetail && docTab === 'overview' && (
          <>
            {activeVer?.errorMessage && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                <strong>Indexing failed:</strong> {activeVer.errorMessage}
              </div>
            )}

            {dossier && (
              <>
                {dossier.warnings.length > 0 && (
                  <div className="space-y-1.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                    {dossier.warnings.map((w, i) => (
                      <div key={i} className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-4 gap-2 text-center">
                  {[
                    { label: 'Pages', val: dossier.stats.pageCount },
                    { label: 'Tables', val: dossier.stats.tableCount },
                    { label: 'Chunks', val: dossier.stats.chunkCount },
                    { label: 'Words', val: dossier.stats.wordCount.toLocaleString() },
                  ].map((s) => (
                    <div key={s.label} className="rounded-lg border border-slate-200 bg-slate-50/70 p-2">
                      <div className="text-sm font-bold text-slate-900">{s.val}</div>
                      <div className="text-[11px] text-slate-500">{s.label}</div>
                    </div>
                  ))}
                </div>

                <div>
                  <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    What&apos;s Inside
                  </h4>
                  <p className="text-xs leading-relaxed text-slate-700">{dossier.summary}</p>
                </div>

                {dossier.keyHighlights.length > 0 && (
                  <div>
                    <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Detected Facts
                    </h4>
                    <ul className="space-y-1 text-xs text-slate-700">
                      {dossier.keyHighlights.map((h, idx) => (
                        <li key={idx} className="rounded-md bg-slate-50 px-2.5 py-1.5 border border-slate-200/70">
                          {h}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {dossier.suggestedQuestions.length > 0 && (
                  <div>
                    <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Suggested Questions
                    </h4>
                    <div className="space-y-1.5">
                      {dossier.suggestedQuestions.map((q, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => onAskQuestion(q, docDetail.id)}
                          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-xs text-slate-800 transition hover:border-amber-400 hover:bg-amber-50/40"
                        >
                          {q}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {dossier.tables.length > 0 && (
                  <div>
                    <h4 className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
                      Extracted Tables ({dossier.tables.length})
                    </h4>
                    <div className="space-y-2">
                      {dossier.tables.map((t, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-slate-200 bg-slate-50/60 p-2.5 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900">{t.caption}</span>
                            <button
                              type="button"
                              onClick={() => {
                                setPageFilter(t.pageStart);
                                setChunkTypeFilter('table');
                                setHighlightChunkId(t.chunkId);
                                setDocTab('chunks');
                              }}
                              className="shrink-0 rounded bg-white px-2 py-0.5 text-[11px] font-semibold text-amber-800 border border-amber-300 hover:bg-amber-50"
                            >
                              Preview
                            </button>
                          </div>
                          <div className="mt-1 text-[11px] text-slate-500">
                            Page {t.pageStart} · {t.rowCount} rows · Columns: {t.headers.join(', ')}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </>
        )}

        {!docLoading && docDetail && docTab === 'outline' && (
          <div>
            {dossier && dossier.outline.length > 0 ? (
              <div className="space-y-1">
                {dossier.outline.map((item, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setPageFilter(item.page);
                      setChunkTypeFilter('all');
                      setDocTab('chunks');
                    }}
                    style={{ paddingLeft: `${Math.min(item.level - 1, 3) * 14 + 10}px` }}
                    className="flex w-full items-center justify-between rounded-lg py-1.5 pr-2.5 text-left text-xs text-slate-700 hover:bg-slate-100"
                  >
                    <span className="truncate font-medium">{item.title}</span>
                    <span className="ml-2 shrink-0 font-mono text-[11px] text-slate-400">
                      p.{item.page}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-500">No explicit section headings were detected in this file.</p>
            )}
          </div>
        )}

        {!docLoading && docDetail && docTab === 'chunks' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-[11px]">
                {(['all', 'table', 'prose'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setChunkTypeFilter(f)}
                    className={`rounded-md px-2.5 py-1 font-medium capitalize ${
                      chunkTypeFilter === f ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    {f === 'all' ? 'All' : `${f}s`}
                  </button>
                ))}
              </div>

              {pageFilter !== undefined && (
                <button
                  type="button"
                  onClick={() => setPageFilter(undefined)}
                  className="rounded-md bg-amber-100 px-2 py-1 text-[11px] font-medium text-amber-900"
                >
                  Page {pageFilter} ×
                </button>
              )}
            </div>

            {chunksLoading ? (
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading extracted content...
              </div>
            ) : chunks.length === 0 ? (
              <p className="text-xs text-slate-500">No chunks match the current filter.</p>
            ) : (
              <div className="space-y-2.5">
                {chunks.map((ch) => (
                  <div
                    key={ch.id}
                    className={`rounded-xl border p-3 text-xs ${
                      highlightChunkId === ch.id
                        ? 'border-amber-400 bg-amber-50/40'
                        : 'border-slate-200 bg-slate-50/40'
                    }`}
                  >
                    <div className="mb-1.5 flex items-center justify-between text-[11px] text-slate-500">
                      <span>
                        #{ch.chunkIndex + 1} · p.{ch.pageStart} · <span className="capitalize">{ch.chunkType}</span>
                      </span>
                      {ch.sectionPath.length > 0 && (
                        <span className="max-w-[160px] truncate">{ch.sectionPath.slice(-1)[0]}</span>
                      )}
                    </div>
                    <div className="overflow-x-auto">
                      <MarkdownWithCitations content={ch.content} citations={[]} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {!docLoading && docDetail && docTab === 'versions' && (
          <div className="space-y-3">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800">
              <GitBranch className="h-3.5 w-3.5" />
              Upload new version (replaces active)
              <input
                type="file"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onUploadNewVersion(docDetail.id, file);
                  e.target.value = '';
                }}
              />
            </label>

            <div className="space-y-2">
              {docDetail.versions.map((v) => (
                <div
                  key={v.id}
                  className={`rounded-xl border p-3 text-xs ${
                    v.isActive ? 'border-emerald-300 bg-emerald-50/40' : 'border-slate-200 bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-slate-900">v{v.versionNumber}</span>
                      {v.isActive ? (
                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                          Active in Search
                        </span>
                      ) : (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 capitalize">
                          {v.status} (Excluded)
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <a
                        href={api.documents.downloadUrl(docDetail.id, v.id)}
                        title="Download this version"
                        className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </a>
                      {!v.isActive && (
                        <button
                          type="button"
                          onClick={() => onDeleteVersion(docDetail.id, v.id)}
                          title="Delete superseded version permanently"
                          className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="mt-1 truncate text-slate-700">{v.filename}</div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    {(v.fileSizeBytes / 1024).toFixed(1)} KB · sha256:{v.sha256.slice(0, 10)}… ·{' '}
                    {new Date(v.createdAt).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
