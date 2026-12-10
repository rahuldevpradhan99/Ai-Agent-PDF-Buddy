import crypto from 'node:crypto';
import type { ChatMessage, Citation, GroundingStatus } from '@docbuddy/shared';
import { AppConfig } from '../config/env.js';
import { Repository } from '../db/repositories.js';
import { Embedder } from './embedder.js';
import { ChatTurnMessage, generateCompletion, ResolvedLLM, resolveUserLLM } from './llm.js';
import { extractQueryTerms, RetrievedChunk, retrieveRelevantChunks } from './retriever.js';

export interface AnswerResult {
  assistantMessage: ChatMessage;
  llmError?: string;
}

export interface PreparedClientRag {
  status: 'abstained' | 'ready_for_client_llm' | 'completed';
  assistantMessage?: ChatMessage;
  preparedId?: string;
  model?: string;
  messages?: ChatTurnMessage[];
  llmError?: string;
}

interface PendingPreparedContext {
  userId: string;
  conversationId: string;
  question: string;
  candidates: RetrievedChunk[];
  searchedDocuments: Array<{ id: string; title: string; versionNumber: number }>;
  activeDocSummaries: Array<{ documentId: string; title: string; versionNumber: number; summary?: string }>;
  originalQuestionTerms: string[];
  isOverviewQuery: boolean;
  model: string;
  expiresAt: number;
}

function buildSearchQueryFromHistory(question: string, history: ChatMessage[]): string {
  if (history.length === 0) return question;
  const qLower = question.toLowerCase();
  const hasPronounOrReference =
    /\b(it|its|they|their|them|that|this|those|these|same|above|former|latter|thereof|therein|such)\b/i.test(
      qLower,
    );
  const isVeryShortFollowup =
    question.trim().split(/\s+/).length <= 5 && !/\b(what|which|how much|how many)\b/i.test(qLower);
  if (!hasPronounOrReference && !isVeryShortFollowup) return question;

  const recentUserMsgs = history
    .filter((m) => m.role === 'user')
    .slice(-1)
    .map((m) => m.content);
  const recentDocTitles = history
    .filter((m) => m.role === 'assistant')
    .slice(-1)
    .flatMap((m) => m.citations.map((c) => c.documentTitle))
    .slice(0, 2);

  const extraTerms = extractQueryTerms([...recentUserMsgs, ...recentDocTitles].join(' ')).slice(0, 4);
  if (extraTerms.length === 0) return question;
  return `${question} ${extraTerms.join(' ')}`;
}

function buildCitationFromCandidate(
  candidate: RetrievedChunk,
  index: number,
  originalQuestionTerms: string[],
): Citation {
  const { chunk } = candidate;
  const contentLower = chunk.content.toLowerCase();
  const matchedInChunk = originalQuestionTerms.filter((t) => contentLower.includes(t));
  const highlights = Array.from(
    new Set([...matchedInChunk, ...candidate.matchedTerms.filter((t) => contentLower.includes(t))]),
  ).slice(0, 10);
  return {
    index,
    chunkId: chunk.id,
    documentId: chunk.documentId,
    versionId: chunk.versionId,
    documentTitle: chunk.documentTitle,
    versionNumber: chunk.versionNumber,
    pageStart: chunk.pageStart,
    pageEnd: chunk.pageEnd,
    sectionPath: chunk.sectionPath,
    chunkType: chunk.chunkType,
    excerpt: chunk.content,
    highlightTerms: highlights,
    score: Number(candidate.rrfScore.toFixed(4)),
    status: 'active',
  };
}

function formatExtractiveAnswer(
  question: string,
  candidates: RetrievedChunk[],
  activeDocs: Array<{ documentId: string; title: string; versionNumber: number; summary?: string }>,
  isOverview: boolean,
  llmNotice?: string,
): { content: string; citations: Citation[]; groundingStatus: GroundingStatus } {
  const headerNotice = llmNotice
    ? `> **Extractive Grounded Mode** (${llmNotice})\n\n`
    : `> **Extractive Grounded Mode** — Showing exact verified passages from your active documents.\n\n`;

  if (isOverview && activeDocs.length > 0 && candidates.length <= 2) {
    const lines = activeDocs.map(
      (d) => `- **${d.title} (v${d.versionNumber})**: ${d.summary || 'Indexed and ready.'}`,
    );
    return {
      content: `${headerNotice}Here are your active indexed documents:\n\n${lines.join('\n')}`,
      citations: [],
      groundingStatus: 'extractive',
    };
  }

  const top = candidates.slice(0, 4);
  const queryTerms = extractQueryTerms(question);
  const citations = top.map((c, idx) => buildCitationFromCandidate(c, idx + 1, queryTerms));

  const sections = top.map((item, idx) => {
    const n = idx + 1;
    const ch = item.chunk;
    const sec = ch.sectionPath.length > 0 ? ` — ${ch.sectionPath.join(' › ')}` : '';
    const pageLabel = ch.pageStart === ch.pageEnd ? `Page ${ch.pageStart}` : `Pages ${ch.pageStart}–${ch.pageEnd}`;
    const preview = ch.content.length > 750 ? `${ch.content.slice(0, 750)}…` : ch.content;
    return `**[${n}] ${ch.documentTitle} (v${ch.versionNumber}, ${pageLabel}${sec})**\n\n${preview}`;
  });

  return {
    content: `${headerNotice}Top verified passages matching *"${question}"*:\n\n${sections.join('\n\n---\n\n')}`,
    citations,
    groundingStatus: 'extractive',
  };
}

function parseCitedIndices(answerText: string, maxIndex: number): number[] {
  const found: number[] = [];
  const seen = new Set<number>();
  const regex = /\[(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(answerText)) !== null) {
    const idx = Number(match[1]);
    if (idx >= 1 && idx <= maxIndex && !seen.has(idx)) {
      seen.add(idx);
      found.push(idx);
    }
  }
  return found;
}

function sanitizeInvalidCitations(answerText: string, maxIndex: number): string {
  return answerText.replace(/\[(\d+)\]/g, (full, numStr: string) => {
    const n = Number(numStr);
    return n >= 1 && n <= maxIndex ? full : '';
  });
}

function buildGroundedMessages(params: {
  question: string;
  priorMessages: ChatMessage[];
  activeDocs: Array<{
    documentId: string;
    title: string;
    versionNumber: number;
    dossier: {
      docType?: string;
      summary?: string;
      outline?: Array<{ title: string; page: number }>;
      stats?: { pageCount?: number };
      tables?: Array<{ caption: string; pageStart: number; headers?: string[] }>;
    } | null;
  }>;
  candidates: RetrievedChunk[];
  isOverviewQuery: boolean;
}): ChatTurnMessage[] {
  const { question, priorMessages, activeDocs, candidates, isOverviewQuery } = params;

  const overviewBlock = activeDocs
    .slice(0, 12)
    .map((d) => {
      const outline = d.dossier?.outline?.slice(0, 8).map((o) => `${o.title} (p.${o.page})`).join(', ');
      const tables = d.dossier?.tables
        ?.slice(0, 6)
        .map((t) => `${t.caption} (p.${t.pageStart}${t.headers?.length ? `: ${t.headers.slice(0, 4).join(', ')}` : ''})`)
        .join('; ');
      return (
        `- ${d.title} (v${d.versionNumber}, ${d.dossier?.docType || 'Document'}, ${d.dossier?.stats?.pageCount ?? '?'} pages): ${d.dossier?.summary || ''}` +
        `${outline ? ` Sections: ${outline}.` : ''}` +
        `${tables ? ` Tables: ${tables}.` : ''}`
      );
    })
    .join('\n');

  const sourceBlocks = candidates
    .map((cand, idx) => {
      const ch = cand.chunk;
      const sec = ch.sectionPath.length > 0 ? ch.sectionPath.join(' > ') : 'General';
      const pageStr = ch.pageStart === ch.pageEnd ? `Page ${ch.pageStart}` : `Pages ${ch.pageStart}-${ch.pageEnd}`;
      return `[${idx + 1}] Document: ${ch.documentTitle} (v${ch.versionNumber}) | ${pageStr} | Section: ${sec} | Type: ${ch.chunkType}\n"""\n${ch.content}\n"""`;
    })
    .join('\n\n');

  const systemPrompt = [
    'You are DocVault, a helpful, conversational, strictly evidence-grounded document assistant.',
    'Users ask natural, plain-language questions—from broad exploratory questions ("what is this PDF about?", "what things are mentioned here?") to paraphrased or specific questions.',
    'Your top priority is accuracy: never fabricate facts, numbers, or claims outside the uploaded documents.',
    '',
    'RULES:',
    '1. Answer ONLY using facts from the Document Overviews and Retrieved Sources [1]..[' + candidates.length + '] below. Never bring in outside facts or guesses.',
    '2. Handle natural & paraphrased phrasing thoughtfully: connect synonyms and conversational questions to what the document actually says (e.g., if the user asks "what is mentioned here?" or "can I cancel early?", explain clearly using the document overview, sections, tables, and relevant clauses).',
    '3. Cite supporting excerpts inline like [1] or [1][2] using ONLY valid indices [1]..[' + candidates.length + '].',
    '4. When the user asks a broad/overview question (what the document is about, main topics, what is mentioned), give a clear, well-structured summary covering the purpose, key topics/sections, and notable tables/figures with [1]..[N] citations.',
    '5. ONLY reply with "NOT_FOUND: ..." if the documents genuinely do not contain information answering the question (or if the user asks about something completely unrelated to the uploaded files). Briefly explain what is missing.',
    '6. If two active documents contradict each other, point out the discrepancy explicitly and cite both.',
    '7. Preserve exact numbers, currency values, units, dates, and table column relationships.',
    ...(isOverviewQuery ? ['', 'Note: The user is asking a broad/exploratory question about what is in their document(s). Synthesize a clear overview from the Document Overviews and Retrieved Sources.'] : []),
  ].join('\n');

  const recentTurns: ChatTurnMessage[] = priorMessages.slice(-4).map((m) => ({
    role: m.role,
    content: m.content.slice(0, 900),
  }));

  const userPrompt = [
    `Active Document Overviews (${activeDocs.length} latest version(s)):`,
    overviewBlock,
    '',
    `Retrieved Sources (${candidates.length} excerpts):`,
    sourceBlocks || '(No matching text chunks)',
    '',
    `Question: ${question}`,
  ].join('\n');

  return [
    { role: 'system', content: systemPrompt },
    ...recentTurns,
    { role: 'user', content: userPrompt },
  ];
}

export class RagService {
  private readonly pendingContexts = new Map<string, PendingPreparedContext>();

  constructor(
    private readonly repo: Repository,
    private readonly embedder: Embedder,
    private readonly config: AppConfig,
  ) {}

  private pruneExpired(): void {
    const now = Date.now();
    for (const [id, ctx] of this.pendingContexts.entries()) {
      if (ctx.expiresAt <= now) {
        this.pendingContexts.delete(id);
      }
    }
  }

  private persistVerifiedResponse(params: {
    userId: string;
    conversationId: string;
    rawAnswer: string;
    candidates: RetrievedChunk[];
    searchedDocuments: Array<{ id: string; title: string; versionNumber: number }>;
    originalQuestionTerms: string[];
    isOverviewQuery: boolean;
    providerUsed: ResolvedLLM['provider'];
    modelUsed: string;
  }): ChatMessage {
    const trimmed = params.rawAnswer.trim();
    if (/^NOT_FOUND\s*:/i.test(trimmed)) {
      const cleaned = trimmed.replace(/^NOT_FOUND\s*:\s*/i, '').trim();
      return this.repo.addMessage({
        userId: params.userId,
        conversationId: params.conversationId,
        role: 'assistant',
        content:
          cleaned ||
          'The active documents do not contain sufficient information to answer this question reliably.',
        groundingStatus: 'not_found',
        citations: [],
        searchedDocuments: params.searchedDocuments,
        providerUsed: params.providerUsed,
        modelUsed: params.modelUsed,
      });
    }

    const sanitizedText = sanitizeInvalidCitations(trimmed, params.candidates.length);
    const citedIndices = parseCitedIndices(sanitizedText, params.candidates.length);

    const verifiedCitations: Citation[] = [];
    for (const idx of citedIndices) {
      const cand = params.candidates[idx - 1];
      if (cand) {
        verifiedCitations.push(buildCitationFromCandidate(cand, idx, params.originalQuestionTerms));
      }
    }

    let groundingStatus: GroundingStatus = verifiedCitations.length > 0 ? 'grounded' : 'partial';
    if (verifiedCitations.length === 0 && params.candidates.length > 0) {
      for (let i = 0; i < Math.min(3, params.candidates.length); i++) {
        verifiedCitations.push(
          buildCitationFromCandidate(params.candidates[i], i + 1, params.originalQuestionTerms),
        );
      }
      groundingStatus = params.isOverviewQuery ? 'grounded' : 'partial';
    }

    return this.repo.addMessage({
      userId: params.userId,
      conversationId: params.conversationId,
      role: 'assistant',
      content: sanitizedText,
      groundingStatus,
      citations: verifiedCitations,
      searchedDocuments: params.searchedDocuments,
      providerUsed: params.providerUsed,
      modelUsed: params.modelUsed,
    });
  }

  private async runRetrievalStage(params: {
    userId: string;
    conversationId: string;
    question: string;
    scopedDocumentIds?: string[] | null;
    llm: ResolvedLLM;
    hasGenerativeLlm: boolean;
  }) {
    const { userId, conversationId, question, scopedDocumentIds, llm, hasGenerativeLlm } = params;

    const conversation = this.repo.getConversationDetail(userId, conversationId);
    if (!conversation) {
      throw new Error('Conversation not found');
    }

    const priorMessages = conversation.messages;
    this.repo.addMessage({
      userId,
      conversationId,
      role: 'user',
      content: question,
    });

    if (priorMessages.length === 0 && conversation.title === 'New chat') {
      const compactTitle = question.trim().slice(0, 64) + (question.trim().length > 64 ? '…' : '');
      this.repo.updateConversationTitle(userId, conversationId, compactTitle || 'New chat');
    }

    const activeDocs = this.repo.getActiveVersionRecords(userId, scopedDocumentIds);
    const searchedDocuments = activeDocs.map((d) => ({
      id: d.documentId,
      title: d.title,
      versionNumber: d.versionNumber,
    }));

    if (activeDocs.length === 0) {
      const allDocs = this.repo.listDocuments(userId);
      const hasIndexing = allDocs.some((d) => d.status === 'indexing');
      const noDocsMsg = hasIndexing
        ? 'Your document(s) are still indexing. Wait a few seconds for indexing to complete, then ask your question again.'
        : scopedDocumentIds && scopedDocumentIds.length > 0
          ? 'None of the selected documents are currently active or ready to search. Check your document filter or upload a document first.'
          : 'You do not have any indexed documents yet. Upload a PDF, DOCX, CSV, XLSX, or text document in the sidebar to begin.';

      const assistantMessage = this.repo.addMessage({
        userId,
        conversationId,
        role: 'assistant',
        content: noDocsMsg,
        groundingStatus: 'not_found',
        citations: [],
        searchedDocuments,
        providerUsed: llm.provider,
        modelUsed: llm.model,
      });
      return { abstained: true as const, assistantMessage };
    }

    const originalQuestionTerms = extractQueryTerms(question);
    const searchQuery = buildSearchQueryFromHistory(question, priorMessages);
    const retrieval = await retrieveRelevantChunks({
      repo: this.repo,
      embedder: this.embedder,
      userId,
      query: question,
      searchQuery,
      scopedDocumentIds,
      topK: 8,
    });

    // Only abstain pre-LLM when there is no generative LLM available (extractive mode);
    // when an LLM is present, let it evaluate paraphrases and conversational queries against retrieved chunks + overviews
    // (and reply NOT_FOUND: when truly absent).
    if (!retrieval.hasSufficientEvidence && !hasGenerativeLlm) {
      const docList = searchedDocuments
        .slice(0, 6)
        .map((d) => `**${d.title} (v${d.versionNumber})**`)
        .join(', ');
      const suffix = searchedDocuments.length > 6 ? ` and ${searchedDocuments.length - 6} more` : '';
      const msg =
        `I could not find reliable evidence answering this question in your active documents (${docList}${suffix}). ` +
        `I will not guess or extrapolate beyond what is explicitly stated in your files.\n\n` +
        `If you expected this information to be present, check whether it lives in a different document, a scanned image page without embedded text, or try using specific terms from the source text.`;

      const assistantMessage = this.repo.addMessage({
        userId,
        conversationId,
        role: 'assistant',
        content: msg,
        groundingStatus: 'not_found',
        citations: [],
        searchedDocuments,
        providerUsed: llm.provider,
        modelUsed: llm.model,
      });
      return { abstained: true as const, assistantMessage };
    }

    const activeDocSummaries = activeDocs.map((d) => ({
      documentId: d.documentId,
      title: d.title,
      versionNumber: d.versionNumber,
      summary: d.dossier?.summary,
    }));

    return {
      abstained: false as const,
      priorMessages,
      activeDocs,
      activeDocSummaries,
      searchedDocuments,
      retrieval,
      originalQuestionTerms,
    };
  }

  public async prepareQuestion(params: {
    userId: string;
    conversationId: string;
    question: string;
    scopedDocumentIds?: string[] | null;
  }): Promise<PreparedClientRag> {
    const llm = await resolveUserLLM(params.userId, this.repo, this.config);
    const hasGenerativeLlm = llm.provider !== 'extractive';
    const stage = await this.runRetrievalStage({ ...params, llm, hasGenerativeLlm });
    if (stage.abstained) {
      return { status: 'abstained', assistantMessage: stage.assistantMessage };
    }

    if (llm.provider === 'puter' && !llm.apiKey) {
      this.pruneExpired();
      const preparedId = crypto.randomUUID();
      const messages = buildGroundedMessages({
        question: params.question,
        priorMessages: stage.priorMessages,
        activeDocs: stage.activeDocs,
        candidates: stage.retrieval.candidates,
        isOverviewQuery: stage.retrieval.isOverviewQuery,
      });

      this.pendingContexts.set(preparedId, {
        userId: params.userId,
        conversationId: params.conversationId,
        question: params.question,
        candidates: stage.retrieval.candidates,
        searchedDocuments: stage.searchedDocuments,
        activeDocSummaries: stage.activeDocSummaries,
        originalQuestionTerms: stage.originalQuestionTerms,
        isOverviewQuery: stage.retrieval.isOverviewQuery,
        model: llm.model,
        expiresAt: Date.now() + 5 * 60 * 1000,
      });

      return {
        status: 'ready_for_client_llm',
        preparedId,
        model: llm.model,
        messages,
      };
    }

    // Server-side LLM or Extractive fallback
    if (llm.provider === 'extractive') {
      const extractive = formatExtractiveAnswer(
        params.question,
        stage.retrieval.candidates,
        stage.activeDocSummaries,
        stage.retrieval.isOverviewQuery,
      );
      const assistantMessage = this.repo.addMessage({
        userId: params.userId,
        conversationId: params.conversationId,
        role: 'assistant',
        content: extractive.content,
        groundingStatus: extractive.groundingStatus,
        citations: extractive.citations,
        searchedDocuments: stage.searchedDocuments,
        providerUsed: 'extractive',
        modelUsed: llm.model,
      });
      return { status: 'completed', assistantMessage };
    }

    const messages = buildGroundedMessages({
      question: params.question,
      priorMessages: stage.priorMessages,
      activeDocs: stage.activeDocs,
      candidates: stage.retrieval.candidates,
      isOverviewQuery: stage.retrieval.isOverviewQuery,
    });

    try {
      const rawAnswer = await generateCompletion(llm, messages);
      const assistantMessage = this.persistVerifiedResponse({
        userId: params.userId,
        conversationId: params.conversationId,
        rawAnswer,
        candidates: stage.retrieval.candidates,
        searchedDocuments: stage.searchedDocuments,
        originalQuestionTerms: stage.originalQuestionTerms,
        isOverviewQuery: stage.retrieval.isOverviewQuery,
        providerUsed: llm.provider,
        modelUsed: llm.model,
      });
      return { status: 'completed', assistantMessage };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : 'LLM call failed';
      const fallback = formatExtractiveAnswer(
        params.question,
        stage.retrieval.candidates,
        stage.activeDocSummaries,
        stage.retrieval.isOverviewQuery,
        `LLM provider call failed (${errorMsg}); showing verified matching excerpts instead`,
      );
      const assistantMessage = this.repo.addMessage({
        userId: params.userId,
        conversationId: params.conversationId,
        role: 'assistant',
        content: fallback.content,
        groundingStatus: fallback.groundingStatus,
        citations: fallback.citations,
        searchedDocuments: stage.searchedDocuments,
        providerUsed: 'extractive',
        modelUsed: llm.model,
      });
      return { status: 'completed', assistantMessage, llmError: errorMsg };
    }
  }

  public finalizePreparedQuestion(params: {
    userId: string;
    conversationId: string;
    preparedId: string;
    rawAnswer?: string | null;
    modelUsed?: string;
    clientError?: string;
  }): AnswerResult {
    this.pruneExpired();
    const ctx = this.pendingContexts.get(params.preparedId);
    if (!ctx || ctx.userId !== params.userId || ctx.conversationId !== params.conversationId) {
      throw new Error('Prepared RAG context expired or not found');
    }
    this.pendingContexts.delete(params.preparedId);

    const trimmed = params.rawAnswer?.trim() ?? '';
    if (!trimmed || params.clientError) {
      const notice = params.clientError
        ? `Puter.js unavailable (${params.clientError}); showing verified matching excerpts instead`
        : 'Puter.js returned an empty response; showing verified matching excerpts instead';
      const fallback = formatExtractiveAnswer(
        ctx.question,
        ctx.candidates,
        ctx.activeDocSummaries,
        ctx.isOverviewQuery,
        notice,
      );
      const assistantMessage = this.repo.addMessage({
        userId: params.userId,
        conversationId: params.conversationId,
        role: 'assistant',
        content: fallback.content,
        groundingStatus: fallback.groundingStatus,
        citations: fallback.citations,
        searchedDocuments: ctx.searchedDocuments,
        providerUsed: 'extractive',
        modelUsed: params.modelUsed || ctx.model,
      });
      return { assistantMessage, llmError: params.clientError };
    }

    const assistantMessage = this.persistVerifiedResponse({
      userId: params.userId,
      conversationId: params.conversationId,
      rawAnswer: trimmed,
      candidates: ctx.candidates,
      searchedDocuments: ctx.searchedDocuments,
      originalQuestionTerms: ctx.originalQuestionTerms,
      isOverviewQuery: ctx.isOverviewQuery,
      providerUsed: 'puter',
      modelUsed: params.modelUsed || ctx.model,
    });

    return { assistantMessage };
  }

  public async answerQuestion(params: {
    userId: string;
    conversationId: string;
    question: string;
    scopedDocumentIds?: string[] | null;
    overrideLlm?: ResolvedLLM;
  }): Promise<AnswerResult> {
    const llm = params.overrideLlm ?? (await resolveUserLLM(params.userId, this.repo, this.config));
    const hasGenerativeLlm = llm.provider !== 'extractive' && !(llm.provider === 'puter' && !llm.apiKey);
    const stage = await this.runRetrievalStage({ ...params, llm, hasGenerativeLlm });
    if (stage.abstained) {
      return { assistantMessage: stage.assistantMessage };
    }

    // In direct server-only /messages endpoint: if provider is browser-only Puter without PUTER_AUTH_TOKEN, degrade cleanly to verified Extractive mode
    if (llm.provider === 'extractive' || (llm.provider === 'puter' && !llm.apiKey)) {
      const notice =
        llm.provider === 'puter'
          ? 'Puter.js keyless synthesis runs in the web UI (or set PUTER_AUTH_TOKEN for headless server calls); showing verified matching excerpts'
          : undefined;
      const extractive = formatExtractiveAnswer(
        params.question,
        stage.retrieval.candidates,
        stage.activeDocSummaries,
        stage.retrieval.isOverviewQuery,
        notice,
      );
      const assistantMessage = this.repo.addMessage({
        userId: params.userId,
        conversationId: params.conversationId,
        role: 'assistant',
        content: extractive.content,
        groundingStatus: extractive.groundingStatus,
        citations: extractive.citations,
        searchedDocuments: stage.searchedDocuments,
        providerUsed: 'extractive',
        modelUsed: llm.model,
      });
      return { assistantMessage };
    }

    const messages = buildGroundedMessages({
      question: params.question,
      priorMessages: stage.priorMessages,
      activeDocs: stage.activeDocs,
      candidates: stage.retrieval.candidates,
      isOverviewQuery: stage.retrieval.isOverviewQuery,
    });

    try {
      const rawAnswer = await generateCompletion(llm, messages);
      const assistantMessage = this.persistVerifiedResponse({
        userId: params.userId,
        conversationId: params.conversationId,
        rawAnswer,
        candidates: stage.retrieval.candidates,
        searchedDocuments: stage.searchedDocuments,
        originalQuestionTerms: stage.originalQuestionTerms,
        isOverviewQuery: stage.retrieval.isOverviewQuery,
        providerUsed: llm.provider,
        modelUsed: llm.model,
      });
      return { assistantMessage };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : 'LLM call failed';
      const fallback = formatExtractiveAnswer(
        params.question,
        stage.retrieval.candidates,
        stage.activeDocSummaries,
        stage.retrieval.isOverviewQuery,
        `LLM provider call failed (${errorMsg}); showing verified matching excerpts instead`,
      );
      const assistantMessage = this.repo.addMessage({
        userId: params.userId,
        conversationId: params.conversationId,
        role: 'assistant',
        content: fallback.content,
        groundingStatus: fallback.groundingStatus,
        citations: fallback.citations,
        searchedDocuments: stage.searchedDocuments,
        providerUsed: 'extractive',
        modelUsed: llm.model,
      });
      return { assistantMessage, llmError: errorMsg };
    }
  }
}
