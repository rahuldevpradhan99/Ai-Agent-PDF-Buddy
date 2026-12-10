'use client';

import React, { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, Loader2, ShieldAlert, Trash2, X } from 'lucide-react';
import type { LLMProviderType, ProviderStatus } from '@docbuddy/shared';
import { api, ApiError } from '@/lib/api';
import { testPuterConnection } from '@/lib/puterClient';

interface SettingsModalProps {
  open: boolean;
  isGuest: boolean;
  onClose: () => void;
  providerStatus: ProviderStatus | null;
  onProviderUpdated: (status: ProviderStatus) => void;
  onAccountDeleted: () => void;
}

const DEFAULT_MODELS: Record<Exclude<LLMProviderType, 'extractive'>, string> = {
  puter: 'gpt-4o-mini',
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-haiku-latest',
  ollama: 'llama3.2',
};

const PUTER_MODEL_PRESETS = [
  'gpt-4o-mini',
  'gpt-4o',
  'gpt-5.4-nano',
  'claude-sonnet-4',
  'gemini-2.5-flash',
];

export function SettingsModal({
  open,
  isGuest,
  onClose,
  providerStatus,
  onProviderUpdated,
  onAccountDeleted,
}: SettingsModalProps) {
  const [provider, setProvider] = useState<Exclude<LLMProviderType, 'extractive'>>('puter');
  const [model, setModel] = useState('gpt-4o-mini');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [deletePassword, setDeletePassword] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);

  useEffect(() => {
    if (!open || !providerStatus) return;
    const p =
      providerStatus.personalProvider ??
      (providerStatus.activeProvider !== 'extractive' ? providerStatus.activeProvider : 'puter');
    setProvider(p);
    setModel(providerStatus.personalModel ?? DEFAULT_MODELS[p]);
    setBaseUrl(providerStatus.personalBaseUrl ?? '');
    setApiKey('');
    setFeedback(null);
  }, [open, providerStatus]);

  if (!open) return null;

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await api.settings.updateProvider({
        provider,
        model: model.trim() || null,
        baseUrl: baseUrl.trim() || null,
        apiKey: apiKey.trim() || null,
      });
      onProviderUpdated(updated);
      setApiKey('');
      setFeedback({ kind: 'ok', text: `Saved ${updated.activeProvider} (${updated.activeModel}) for your account.` });
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof ApiError ? err.message : 'Failed to save provider settings' });
    } finally {
      setSaving(false);
    }
  }

  async function handleTest() {
    setTesting(true);
    setFeedback(null);
    try {
      if (provider === 'puter' && providerStatus?.activeProvider === 'puter') {
        const sample = await testPuterConnection(model.trim() || 'gpt-4o-mini');
        setFeedback({
          kind: 'ok',
          text: `Connected via keyless Puter.js (${model.trim() || 'gpt-4o-mini'}): "${sample.slice(0, 60)}"`,
        });
        return;
      }
      const res = await api.settings.testProvider();
      if (res.ok) {
        setFeedback({ kind: 'ok', text: `Connected to ${res.provider} (${res.model}): "${res.sample}"` });
      } else {
        setFeedback({ kind: 'err', text: res.error || 'Connection test failed' });
      }
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Connection test failed',
      });
    } finally {
      setTesting(false);
    }
  }

  async function handleClear() {
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await api.settings.clearProvider();
      onProviderUpdated(updated);
      setFeedback({
        kind: 'ok',
        text: `Cleared personal override. Now using ${updated.activeProvider} (${updated.source}).`,
      });
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof ApiError ? err.message : 'Failed to clear override' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteAccount(e: React.FormEvent) {
    e.preventDefault();
    if (!isGuest && !deletePassword) return;
    setDeletingAccount(true);
    setFeedback(null);
    try {
      await api.auth.deleteAccount(isGuest ? undefined : deletePassword);
      setDeletePassword('');
      onAccountDeleted();
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof ApiError ? err.message : 'Account deletion failed' });
    } finally {
      setDeletingAccount(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-amber-600" />
            <h2 className="text-lg font-semibold text-slate-900">AI Provider & Account Settings</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {providerStatus && (
          <div className="mb-5 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 space-y-1">
            <div>
              <span className="font-semibold">Active answer engine:</span>{' '}
              <span className="font-mono text-slate-900">
                {providerStatus.activeProvider} ({providerStatus.activeModel})
              </span>{' '}
              · source: <span className="font-medium">{providerStatus.source}</span>
            </div>
            <div>
              <span className="font-semibold">Local retrieval embeddings:</span>{' '}
              <span className="font-mono text-slate-900">{providerStatus.embeddingEngine}</span> (runs locally)
            </div>
          </div>
        )}

        <form onSubmit={handleSave} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">LLM Provider</label>
            <div className="grid grid-cols-5 gap-1.5">
              {(['puter', 'gemini', 'openai', 'anthropic', 'ollama'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    setProvider(p);
                    setModel(DEFAULT_MODELS[p]);
                    if (p === 'ollama' && !baseUrl) setBaseUrl('http://127.0.0.1:11434');
                  }}
                  className={`rounded-lg border px-2 py-2 text-xs font-semibold capitalize transition ${
                    provider === p
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {p === 'puter' ? 'Puter.js' : p}
                </button>
              ))}
            </div>
            {provider === 'puter' && (
              <p className="mt-1.5 text-[11px] text-emerald-700">
                Keyless &amp; serverless via Puter.js — access OpenAI, Claude, and Gemini models without an API key.
              </p>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Model</label>
            <input
              type="text"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={DEFAULT_MODELS[provider]}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900"
            />
            {provider === 'puter' && (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {PUTER_MODEL_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setModel(preset)}
                    className={`rounded-md border px-2 py-0.5 font-mono text-[11px] ${
                      model === preset
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            )}
          </div>

          {(provider === 'openai' || provider === 'ollama') && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Base URL {provider === 'openai' && <span className="text-slate-400">(optional for OpenAI-compatible)</span>}
              </label>
              <input
                type="url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={provider === 'ollama' ? 'http://127.0.0.1:11434' : 'https://api.openai.com/v1'}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900"
              />
            </div>
          )}

          {provider !== 'ollama' && provider !== 'puter' && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                API Key{' '}
                {providerStatus?.hasPersonalApiKey && providerStatus.personalProvider === provider && (
                  <span className="text-emerald-700">(saved encrypted — leave blank to keep existing)</span>
                )}
              </label>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="Paste your API key (stored encrypted with AES-256-GCM)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900"
              />
            </div>
          )}

          {feedback && (
            <div
              className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                feedback.kind === 'ok'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              {feedback.kind === 'ok' ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save configuration'}
            </button>
            <button
              type="button"
              onClick={handleTest}
              disabled={testing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Test connection
            </button>
            {providerStatus?.hasPersonalConfig && (
              <button
                type="button"
                onClick={handleClear}
                disabled={saving}
                className="ml-auto text-xs font-medium text-slate-500 hover:text-rose-700"
              >
                Reset to server default
              </button>
            )}
          </div>
        </form>

        <div className="mt-7 border-t border-slate-200 pt-5">
          <h3 className="mb-1 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-rose-700">
            <Trash2 className="h-3.5 w-3.5" />
            {isGuest ? 'Reset & Delete Guest Workspace' : 'Delete Account & All Documents Permanently'}
          </h3>
          <p className="mb-3 text-xs text-slate-600">
            Immediately removes your session, uploaded files on disk, embeddings, full-text index, and conversations.
          </p>
          <form onSubmit={handleDeleteAccount} className="flex gap-2">
            {!isGuest && (
              <input
                type="password"
                required
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                placeholder="Confirm password to delete account"
                className="flex-1 rounded-lg border border-rose-200 px-3 py-1.5 text-xs outline-none focus:border-rose-500"
              />
            )}
            <button
              type="submit"
              disabled={deletingAccount}
              className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {deletingAccount ? 'Deleting...' : isGuest ? 'Wipe guest workspace' : 'Delete account'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
