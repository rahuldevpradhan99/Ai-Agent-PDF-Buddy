'use client';

export interface ClientChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

function extractResponseText(response: unknown): string {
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

export async function runPuterChat(
  messages: ClientChatMessage[],
  model?: string,
): Promise<string> {
  if (typeof window === 'undefined') {
    throw new Error('Puter.js client AI must run in the browser.');
  }
  const { puter } = await import('@heyputer/puter.js');
  const response = await puter.ai.chat(
    messages.map((m) => ({ role: m.role, content: m.content })),
    {
      model: model || 'gpt-4o-mini',
      temperature: 0.1,
      max_tokens: 1400,
      normalize: true,
    },
  );
  const text = extractResponseText(response);
  if (!text) {
    throw new Error('Puter.js returned an empty response.');
  }
  return text;
}

export async function testPuterConnection(model?: string): Promise<string> {
  return runPuterChat([{ role: 'user', content: 'Reply with exactly the word OK.' }], model);
}
