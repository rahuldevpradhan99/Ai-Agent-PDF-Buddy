import { createRequire } from 'node:module';
import type { LLMProviderType } from '@docbuddy/shared';
import { decryptSecret } from '../auth/crypto.js';
import { AppConfig } from '../config/env.js';
import { Repository } from '../db/repositories.js';

const require = createRequire(import.meta.url);

export interface ResolvedLLM {
  provider: LLMProviderType;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  source: 'user_config' | 'server_env' | 'ollama_auto' | 'puter_default' | 'none';
}

export interface ChatTurnMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

async function isOllamaReachable(baseUrl: string): Promise<{ ok: boolean; firstModel?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 900);
  try {
    const res = await fetch(`${baseUrl}/api/tags`, { signal: controller.signal });
    if (!res.ok) return { ok: false };
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    const firstModel = data.models?.[0]?.name;
    return { ok: true, firstModel };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

export function getServerConfiguredProviders(config: AppConfig): Array<Exclude<LLMProviderType, 'extractive'>> {
  const list: Array<Exclude<LLMProviderType, 'extractive'>> = ['puter'];
  if (config.geminiApiKey) list.push('gemini');
  if (config.openaiApiKey) list.push('openai');
  if (config.anthropicApiKey) list.push('anthropic');
  return list;
}

export async function resolveUserLLM(
  userId: string,
  repo: Repository,
  config: AppConfig,
): Promise<ResolvedLLM> {
  const personal = repo.getProviderSettings(userId);
  if (personal) {
    let apiKey: string | undefined;
    if (personal.apiKeyEncrypted) {
      try {
        apiKey = decryptSecret(personal.apiKeyEncrypted, config.encryptionKey);
      } catch {
        apiKey = undefined;
      }
    }

    if (personal.provider === 'puter') {
      return {
        provider: 'puter',
        model: personal.model || config.puterModel,
        apiKey: config.puterAuthToken,
        source: 'user_config',
      };
    }
    if (personal.provider === 'gemini' && apiKey) {
      return {
        provider: 'gemini',
        model: personal.model || config.geminiModel,
        apiKey,
        source: 'user_config',
      };
    }
    if (personal.provider === 'openai' && apiKey) {
      return {
        provider: 'openai',
        model: personal.model || config.openaiModel,
        apiKey,
        baseUrl: (personal.baseUrl || config.openaiBaseUrl).replace(/\/+$/, ''),
        source: 'user_config',
      };
    }
    if (personal.provider === 'anthropic' && apiKey) {
      return {
        provider: 'anthropic',
        model: personal.model || config.anthropicModel,
        apiKey,
        source: 'user_config',
      };
    }
    if (personal.provider === 'ollama') {
      return {
        provider: 'ollama',
        model: personal.model || config.ollamaModel,
        baseUrl: (personal.baseUrl || config.ollamaBaseUrl).replace(/\/+$/, ''),
        source: 'user_config',
      };
    }
  }

  if (config.puterAuthToken) {
    return {
      provider: 'puter',
      model: config.puterModel,
      apiKey: config.puterAuthToken,
      source: 'server_env',
    };
  }
  if (config.geminiApiKey) {
    return {
      provider: 'gemini',
      model: config.geminiModel,
      apiKey: config.geminiApiKey,
      source: 'server_env',
    };
  }
  if (config.openaiApiKey) {
    return {
      provider: 'openai',
      model: config.openaiModel,
      apiKey: config.openaiApiKey,
      baseUrl: config.openaiBaseUrl,
      source: 'server_env',
    };
  }
  if (config.anthropicApiKey) {
    return {
      provider: 'anthropic',
      model: config.anthropicModel,
      apiKey: config.anthropicApiKey,
      source: 'server_env',
    };
  }

  const ollamaCheck = await isOllamaReachable(config.ollamaBaseUrl);
  if (ollamaCheck.ok) {
    return {
      provider: 'ollama',
      model: ollamaCheck.firstModel || config.ollamaModel,
      baseUrl: config.ollamaBaseUrl,
      source: 'ollama_auto',
    };
  }

  // Default to keyless client-side Puter.js so the app works out-of-the-box without API keys
  return {
    provider: 'puter',
    model: config.puterModel,
    source: 'puter_default',
  };
}

function extractTextFromPuterResponse(response: unknown): string {
  if (typeof response === 'string') return response.trim();
  if (!response || typeof response !== 'object') return '';
  const r = response as {
    message?: { content?: unknown };
    text?: unknown;
  };
  const content = r.message?.content ?? r.text;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text?: unknown }).text ?? '');
        }
        return '';
      })
      .join('')
      .trim();
  }
  return '';
}

export async function generateCompletion(
  llm: ResolvedLLM,
  messages: ChatTurnMessage[],
  options?: { temperature?: number; maxTokens?: number },
): Promise<string> {
  const temperature = options?.temperature ?? 0.1;
  const maxTokens = options?.maxTokens ?? 1200;

  if (llm.provider === 'puter') {
    if (!llm.apiKey) {
      throw new Error('Puter.js runs in the browser when PUTER_AUTH_TOKEN is not set on the server.');
    }
    const { init } = require('@heyputer/puter.js/src/init.cjs') as {
      init: (token: string) => {
        ai: {
          chat: (
            msgs: ChatTurnMessage[],
            opts: { model?: string; temperature?: number; max_tokens?: number; normalize?: boolean },
          ) => Promise<unknown>;
        };
      };
    };
    const puter = init(llm.apiKey);
    const response = await puter.ai.chat(messages, {
      model: llm.model,
      temperature,
      max_tokens: maxTokens,
      normalize: true,
    });
    const text = extractTextFromPuterResponse(response);
    if (!text) throw new Error('Puter AI returned an empty response.');
    return text;
  }

  if (llm.provider === 'gemini') {
    const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const contents = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(llm.model)}:generateContent?key=${encodeURIComponent(llm.apiKey || '')}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: sys ? { parts: [{ text: sys }] } : undefined,
        contents,
        generationConfig: { temperature, maxOutputTokens: maxTokens },
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 300)}`);
    }
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim();
    if (!text) throw new Error('Gemini API returned an empty response.');
    return text;
  }

  if (llm.provider === 'openai') {
    const url = `${llm.baseUrl || 'https://api.openai.com/v1'}/chat/completions`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${llm.apiKey || ''}`,
      },
      body: JSON.stringify({
        model: llm.model,
        messages,
        temperature,
        max_tokens: maxTokens,
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`OpenAI-compatible API error (${res.status}): ${errText.slice(0, 300)}`);
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = json.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('OpenAI API returned an empty response.');
    return text;
  }

  if (llm.provider === 'anthropic') {
    const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const anthropicMsgs = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role, content: m.content }));

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': llm.apiKey || '',
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: llm.model,
        system: sys || undefined,
        messages: anthropicMsgs,
        temperature,
        max_tokens: maxTokens,
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Anthropic API error (${res.status}): ${errText.slice(0, 300)}`);
    }
    const json = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const text = json.content
      ?.filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('')
      .trim();
    if (!text) throw new Error('Anthropic API returned an empty response.');
    return text;
  }

  if (llm.provider === 'ollama') {
    const url = `${llm.baseUrl || 'http://127.0.0.1:11434'}/api/chat`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: llm.model,
        messages,
        stream: false,
        options: { temperature },
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Ollama error (${res.status}): ${errText.slice(0, 300)}`);
    }
    const json = (await res.json()) as { message?: { content?: string } };
    const text = json.message?.content?.trim();
    if (!text) throw new Error('Ollama returned an empty response.');
    return text;
  }

  throw new Error('Extractive provider does not support generative completion.');
}
