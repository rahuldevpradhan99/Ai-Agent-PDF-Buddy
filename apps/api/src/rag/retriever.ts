import type { ChunkType } from '@docbuddy/shared';
import { ActiveChunkCandidate, Repository } from '../db/repositories.js';
import { cosineSimilarity, Embedder } from './embedder.js';

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'by', 'can', 'could',
  'did', 'do', 'does', 'for', 'from', 'had', 'has', 'have', 'how', 'i', 'if', 'in',
  'into', 'is', 'it', 'its', 'may', 'me', 'might', 'my', 'of', 'on', 'or', 'our',
  'shall', 'should', 'so', 'some', 'such', 'than', 'that', 'the', 'their', 'them',
  'then', 'there', 'these', 'they', 'this', 'those', 'to', 'us', 'was', 'we', 'were',
  'what', "what's", 'whats', 'when', 'where', 'which', 'who', 'whom', 'why', 'will',
  'with', 'would', 'you', 'your', 'about', 'tell', 'give', 'show', 'explain', 'please',
  'find', 'list', 'according', 'document', 'documents', 'doc', 'docs', 'file', 'files',
  'pdf', 'pdfs', 'mention', 'mentioned', 'mentions', 'say', 'says', 'said', 'here',
  'inside', 'thing', 'things', 'stuff', 'something', 'anything', 'everything', 'info',
  'information', 'details', 'overview', 'summary', 'summarize', 'describe', 'topics',
  'covered', 'cover', 'covers', 'discussed', 'discuss', 'included', 'include', 'includes',
  'contain', 'contains', 'written', 'talk', 'talks', 'talking', 'main', 'key', 'points',
  'highlights', 'takeaways', 'overall', 'general', 'briefly', 'quickly', 'help', 'understand',
]);

export interface RetrievedChunk {
  chunk: ActiveChunkCandidate;
  rrfScore: number;
  vectorSim: number;
  bm25Rank: number | null;
  vectorRank: number | null;
  matchedTerms: string[];
  termCoverage: number;
}

export interface RetrievalOutput {
  candidates: RetrievedChunk[];
  hasSufficientEvidence: boolean;
  isOverviewQuery: boolean;
  queryTerms: string[];
  reasonIfEmpty: string | null;
}

export function extractQueryTerms(query: string): string[] {
  const rawTokens = query
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .split(/[^a-z0-9$%.\-_]+/)
    .map((t) => t.replace(/^[.\-_]+|[.\-_]+$/g, ''))
    .filter(Boolean);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const tok of rawTokens) {
    if (STOPWORDS.has(tok)) continue;
    if (tok.length < 2 && !/\d/.test(tok)) continue;
    if (!seen.has(tok)) {
      seen.add(tok);
      unique.push(tok);
    }
  }
  return unique;
}

export function detectOverviewQuery(query: string): boolean {
  const q = query.toLowerCase().trim();
  if (extractQueryTerms(query).length === 0) {
    return true;
  }
  return (
    /\b(what documents|which documents|what files|which files|what's in|whats in|what is in|what is inside|what's inside|what is (?:this|the) (?:pdf|doc|document|file) about|what (?:are )?(?:the )?(?:things|topics|points|items|sections|details)|mentioned (?:in )?here|in this (?:pdf|doc|document|file)|summarize|summary|overview|key points|main points|takeaways|highlights|table of contents|list all tables|what tables|walk me through|break down|tell me about (?:this|the|my))\b/.test(
      q,
    ) || /^(summarize|overview|describe|explain|tell me about)\b/.test(q)
  );
}

function buildSafeFtsQuery(terms: string[]): string {
  if (terms.length === 0) return '';
  const sanitized = terms
    .map((t) => t.replace(/[^a-z0-9_]/gi, ''))
    .filter((t) => t.length >= 2);
  if (sanitized.length === 0) return '';
  const clauses = sanitized.map((t) => (t.length >= 4 ? `${t}*` : t));
  return Array.from(new Set(clauses)).slice(0, 14).join(' OR ');
}

function computeLexicalOverlap(chunk: ActiveChunkCandidate, queryTerms: string[]): {
  matched: string[];
  coverage: number;
  specificHits: number;
} {
  if (queryTerms.length === 0) return { matched: [], coverage: 0, specificHits: 0 };
  const haystack = `${chunk.documentTitle}\n${chunk.sectionPath.join(' ')}\n${chunk.content}`.toLowerCase();
  const matched: string[] = [];
  let specificHits = 0;

  for (const term of queryTerms) {
    const stem = term.length > 4 ? term.slice(0, term.length - 1) : term;
    if (haystack.includes(term) || (stem.length >= 4 && haystack.includes(stem))) {
      matched.push(term);
      if (/\d|[$%]/.test(term) || term.length >= 6) {
        specificHits++;
      }
    }
  }

  return {
    matched,
    coverage: matched.length / queryTerms.length,
    specificHits,
  };
}

function selectRepresentativeOverviewChunks(
  allCandidates: ActiveChunkCandidate[],
  ranked: RetrievedChunk[],
  maxChunks: number,
): RetrievedChunk[] {
  const byId = new Map(ranked.map((r) => [r.chunk.id, r]));
  const docs = new Map<string, ActiveChunkCandidate[]>();
  for (const ch of allCandidates) {
    const list = docs.get(ch.documentId) ?? [];
    list.push(ch);
    docs.set(ch.documentId, list);
  }
  for (const list of docs.values()) {
    list.sort((a, b) => a.chunkIndex - b.chunkIndex);
  }

  const picked: RetrievedChunk[] = [];
  const seen = new Set<string>();

  const pushChunk = (ch: ActiveChunkCandidate) => {
    if (seen.has(ch.id) || picked.length >= maxChunks) return;
    seen.add(ch.id);
    const existing = byId.get(ch.id);
    picked.push(
      existing ?? {
        chunk: ch,
        rrfScore: 0.01,
        vectorSim: 0,
        bm25Rank: null,
        vectorRank: null,
        matchedTerms: [],
        termCoverage: 0,
      },
    );
  };

  // Pick opening chunks & first table from each document in round-robin so every doc is represented
  const docLists = Array.from(docs.values());
  for (let round = 0; round < 4 && picked.length < maxChunks; round++) {
    for (const list of docLists) {
      if (list[round]) pushChunk(list[round]);
    }
  }
  for (const list of docLists) {
    const firstTable = list.find((c) => c.chunkType === 'table');
    if (firstTable) pushChunk(firstTable);
  }
  for (const item of ranked) {
    if (picked.length >= maxChunks) break;
    pushChunk(item.chunk);
  }

  return picked;
}

export async function retrieveRelevantChunks(params: {
  repo: Repository;
  embedder: Embedder;
  userId: string;
  query: string;
  searchQuery?: string;
  scopedDocumentIds?: string[] | null;
  topK?: number;
}): Promise<RetrievalOutput> {
  const { repo, embedder, userId, query, scopedDocumentIds } = params;
  const effectiveQuery = (params.searchQuery || query).trim();
  const topK = params.topK ?? 8;

  const isOverviewQuery = detectOverviewQuery(query);
  const queryTerms = extractQueryTerms(effectiveQuery);
  const allCandidates = repo.getActiveChunksWithVectors(userId, scopedDocumentIds);

  if (allCandidates.length === 0) {
    return {
      candidates: [],
      hasSufficientEvidence: false,
      isOverviewQuery,
      queryTerms,
      reasonIfEmpty: 'No indexed active documents found in this workspace scope.',
    };
  }

  // 1. Vector similarity ranking
  const queryVec = await embedder.embedQuery(effectiveQuery);
  const vecScored = allCandidates
    .map((chunk) => {
      const sim =
        chunk.embedding.length === queryVec.length ? cosineSimilarity(queryVec, chunk.embedding) : 0;
      return { chunk, sim };
    })
    .sort((a, b) => b.sim - a.sim);

  const vecRankMap = new Map<string, { rank: number; sim: number }>();
  for (let i = 0; i < vecScored.length; i++) {
    vecRankMap.set(vecScored[i].chunk.id, { rank: i, sim: vecScored[i].sim });
  }

  // 2. FTS5 BM25 ranking
  const ftsQuery = buildSafeFtsQuery(queryTerms);
  const ftsRows = ftsQuery ? repo.searchFts(userId, ftsQuery, 40, scopedDocumentIds) : [];
  const ftsRankMap = new Map<string, number>();
  for (let i = 0; i < ftsRows.length; i++) {
    ftsRankMap.set(ftsRows[i].chunkId, i);
  }

  // 3. Fuse via RRF + lexical & metadata boosts
  const scored: RetrievedChunk[] = [];
  const lowerQuery = effectiveQuery.toLowerCase();

  for (const chunk of allCandidates) {
    const vecEntry = vecRankMap.get(chunk.id);
    const vecRank = vecEntry ? vecEntry.rank : null;
    const vectorSim = vecEntry ? vecEntry.sim : 0;
    const bm25Rank = ftsRankMap.get(chunk.id) ?? null;

    const lex = computeLexicalOverlap(chunk, queryTerms);
    if ((vecRank === null || vecRank >= 45) && bm25Rank === null && lex.matched.length === 0) {
      continue;
    }

    let rrfScore = 0;
    if (vecRank !== null && vecRank < 45) {
      rrfScore += 1.0 / (50 + vecRank);
    }
    if (bm25Rank !== null && bm25Rank < 40) {
      rrfScore += 1.25 / (45 + bm25Rank);
    }

    rrfScore += lex.coverage * 0.018 + lex.specificHits * 0.006;

    const titleLower = chunk.documentTitle.toLowerCase().replace(/\.[^.]+$/, '');
    if (titleLower.length >= 4 && lowerQuery.includes(titleLower)) {
      rrfScore += 0.015;
    }
    if (
      chunk.chunkType === 'table' &&
      /\b(table|price|cost|rate|tier|fee|schedule|row|column|total|q[1-4]|amount)\b/i.test(lowerQuery)
    ) {
      rrfScore += 0.006;
    }

    scored.push({
      chunk,
      rrfScore,
      vectorSim,
      bm25Rank,
      vectorRank: vecRank,
      matchedTerms: lex.matched,
      termCoverage: lex.coverage,
    });
  }

  scored.sort((a, b) => b.rrfScore - a.rrfScore);

  if (isOverviewQuery) {
    const overviewCandidates = selectRepresentativeOverviewChunks(allCandidates, scored, Math.max(topK, 10));
    return {
      candidates: overviewCandidates,
      hasSufficientEvidence: true,
      isOverviewQuery: true,
      queryTerms,
      reasonIfEmpty: null,
    };
  }

  // Diversify across documents so one long PDF doesn't crowd out other docs completely
  const selected: RetrievedChunk[] = [];
  const perDocCount = new Map<string, number>();
  const deferred: RetrievedChunk[] = [];

  for (const item of scored) {
    const count = perDocCount.get(item.chunk.documentId) ?? 0;
    if (count < 5) {
      selected.push(item);
      perDocCount.set(item.chunk.documentId, count + 1);
      if (selected.length >= topK) break;
    } else {
      deferred.push(item);
    }
  }
  for (const item of deferred) {
    if (selected.length >= topK) break;
    selected.push(item);
  }

  // If retrieval returned few chunks on a small corpus, include opening context so LLM can handle paraphrases
  if (selected.length < topK) {
    const seen = new Set(selected.map((s) => s.chunk.id));
    for (const item of vecScored) {
      if (selected.length >= topK) break;
      if (seen.has(item.chunk.id)) continue;
      seen.add(item.chunk.id);
      selected.push({
        chunk: item.chunk,
        rrfScore: 0.005,
        vectorSim: item.sim,
        bm25Rank: null,
        vectorRank: null,
        matchedTerms: [],
        termCoverage: 0,
      });
    }
  }

  const maxVecSim = selected.reduce((m, c) => Math.max(m, c.vectorSim), 0);
  const maxCoverage = selected.reduce((m, c) => Math.max(m, c.termCoverage), 0);
  const maxMatchedCount = selected.reduce((m, c) => Math.max(m, c.matchedTerms.length), 0);
  const anyFts = selected.some((c) => c.bm25Rank !== null);

  const isOnnxModel = embedder.getStatusName() === 'Xenova/all-MiniLM-L6-v2';
  const strongSemantic = isOnnxModel ? maxVecSim >= 0.36 : maxVecSim >= 0.32;
  const decentSemanticWithLexical = isOnnxModel
    ? maxMatchedCount >= 1 && maxVecSim >= 0.16
    : maxMatchedCount >= 1 && maxVecSim >= 0.12;
  const strongLexical = maxMatchedCount >= 2 || (queryTerms.length <= 2 && maxCoverage >= 0.5 && anyFts);

  const hasSufficientEvidence =
    selected.length > 0 && (strongSemantic || decentSemanticWithLexical || strongLexical);

  return {
    candidates: selected,
    hasSufficientEvidence,
    isOverviewQuery,
    queryTerms,
    reasonIfEmpty: hasSufficientEvidence
      ? null
      : 'Retrieved chunks had insufficient lexical or semantic overlap with the question.',
  };
}
