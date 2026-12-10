'use client';

import React, { useState } from 'react';
import {
  FileSpreadsheet,
  GitBranch,
  Lock,
  SearchCheck,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { UserPublic } from '@docbuddy/shared';
import { api, ApiError } from '@/lib/api';

interface AuthViewProps {
  onAuthenticated: (user: UserPublic) => void;
}

const GUARANTEES = [
  {
    icon: SearchCheck,
    title: 'Citations & Honest Abstention',
    desc: 'Every claim cites its exact document, version, page, and excerpt. If the documents do not say, DocVault refuses to guess.',
  },
  {
    icon: Lock,
    title: 'Strict Tenant Privacy',
    desc: 'Every document, vector, full-text index, and file on disk is strictly isolated to your account.',
  },
  {
    icon: GitBranch,
    title: 'Version-Safe Answers',
    desc: 'Uploading a newer version immediately retires the prior version from search so stale clauses never leak into answers.',
  },
  {
    icon: FileSpreadsheet,
    title: 'Built for Table-Heavy PDFs',
    desc: 'Coordinate-aware layout and border extraction preserves multi-column tables, headers, and cells cleanly.',
  },
  {
    icon: Sparkles,
    title: 'Unfamiliar Document Dossiers',
    desc: 'Auto-extracts document type, summary, table inventory, outline, and starter questions on upload.',
  },
  {
    icon: Trash2,
    title: 'True Hard Deletion',
    desc: 'Deleting a file scrubs its stored upload, chunks, embeddings, full-text index, and cached quote snippets.',
  },
];

export function AuthView({ onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('signup');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res =
        mode === 'signup'
          ? await api.auth.signup({ name, email, password })
          : await api.auth.login({ email, password });
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-stone-50 flex flex-col">
      <header className="border-b border-slate-200 bg-white/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-amber-300 font-bold text-sm">
              DV
            </div>
            <div>
              <span className="font-semibold tracking-tight text-slate-900">DocVault</span>
              <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                Private RAG Workspace
              </span>
            </div>
          </div>
          <div className="text-xs text-slate-500">
            PDF · DOCX · XLSX · CSV · Markdown · Text
          </div>
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-6xl flex-1 items-center gap-10 px-6 py-10 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          <div className="space-y-3">
            <p className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-900">
              <ShieldAlert className="h-3.5 w-3.5" />
              Zero-hallucination policy · No cross-user sharing
            </p>
            <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
              Ask real questions across your documents. Verify every answer at the source.
            </h1>
            <p className="max-w-xl text-base text-slate-600">
              Built for messy contracts, policies, manuals, and long table-heavy PDFs you rely on for real decisions.
            </p>
          </div>

          <div className="grid gap-3.5 sm:grid-cols-2">
            {GUARANTEES.map((g) => {
              const Icon = g.icon;
              return (
                <div
                  key={g.title}
                  className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-sm"
                >
                  <div className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <Icon className="h-4 w-4 text-amber-600" />
                    {g.title}
                  </div>
                  <p className="text-xs leading-relaxed text-slate-600">{g.desc}</p>
                </div>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-5">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-md">
            <div className="mb-5 grid grid-cols-2 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => {
                  setMode('signup');
                  setError(null);
                }}
                className={`rounded-md py-2 text-sm font-medium transition ${
                  mode === 'signup'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Create account
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`rounded-md py-2 text-sm font-medium transition ${
                  mode === 'login'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Sign in
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === 'signup' && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Name</label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Alex Rivera"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10"
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Password {mode === 'signup' && <span className="text-slate-400">(min 8 chars)</span>}
                </label>
                <input
                  type="password"
                  required
                  minLength={mode === 'signup' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10"
                />
              </div>

              {error && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-lg bg-slate-900 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50"
              >
                {loading
                  ? mode === 'signup'
                    ? 'Creating private workspace...'
                    : 'Signing in...'
                  : mode === 'signup'
                    ? 'Sign up & open workspace'
                    : 'Sign in to workspace'}
              </button>
            </form>
          </div>
        </div>
      </main>
    </div>
  );
}
