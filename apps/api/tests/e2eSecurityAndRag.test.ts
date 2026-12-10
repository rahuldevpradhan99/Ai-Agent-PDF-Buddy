import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import PDFDocument from 'pdfkit';
import { createApp } from '../src/app.js';

function createPdf(lines: string[], table?: { headers: string[]; rows: string[][] }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'LETTER' });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    let y = 60;
    for (const line of lines) {
      doc.font('Helvetica').fontSize(11).text(line, 50, y, { width: 500 });
      y += 26;
    }

    if (table) {
      y += 10;
      const colW = 160;
      doc.font('Helvetica-Bold').fontSize(10);
      table.headers.forEach((h, idx) => doc.text(h, 50 + idx * colW, y));
      y += 20;
      doc.font('Helvetica').fontSize(10);
      for (const r of table.rows) {
        r.forEach((cell, idx) => doc.text(cell, 50 + idx * colW, y));
        y += 18;
      }
    }

    doc.end();
  });
}

class CookieClient {
  private cookie = '';

  constructor(private readonly baseUrl: string) {}

  async request<T>(
    urlPath: string,
    init?: RequestInit & { rawBody?: BodyInit },
  ): Promise<{ status: number; data: T }> {
    const headers = new Headers(init?.headers);
    if (this.cookie) headers.set('cookie', this.cookie);
    if (!(init?.body instanceof FormData) && !headers.has('content-type') && init?.body) {
      headers.set('content-type', 'application/json');
    }

    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      ...init,
      headers,
    });

    const getSetCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
    const setCookies = typeof getSetCookie === 'function' ? getSetCookie.call(res.headers) : [];
    for (const raw of setCookies) {
      const kv = raw.split(';')[0];
      if (kv) this.cookie = kv;
    }

    const text = await res.text();
    let data = {} as T;
    if (text) {
      try {
        data = JSON.parse(text) as T;
      } catch {
        data = text as unknown as T;
      }
    }
    return { status: res.status, data };
  }

  async uploadFile(
    urlPath: string,
    filename: string,
    buffer: Buffer,
    fields?: Record<string, string>,
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const form = new FormData();
    form.append('file', new Blob([buffer]), filename);
    if (fields) {
      for (const [k, v] of Object.entries(fields)) {
        form.append(k, v);
      }
    }
    return this.request<Record<string, unknown>>(urlPath, {
      method: 'POST',
      body: form,
    });
  }
}

function startMockOpenAiServer(): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const ch of req) chunks.push(ch as Buffer);
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const body = JSON.parse(bodyStr) as {
        messages: Array<{ role: string; content: string }>;
      };
      const userPrompt = body.messages[body.messages.length - 1]?.content ?? '';
      const qMatch = userPrompt.match(/Question:\s*(.+)$/s);
      const question = (qMatch?.[1] ?? '').toLowerCase();

      // Inspect retrieved chunks [1], [2], ... in prompt
      const sourceMatches = Array.from(userPrompt.matchAll(/\[(\d+)\] Document:[^\n]+\n"""\n([\s\S]*?)\n"""/g));

      let content = 'NOT_FOUND: No matching facts were found in the provided sources.';
      if (question.includes('reply with exactly the word ok')) {
        content = 'OK';
      } else if (question.includes('falcon') && sourceMatches.some((m) => m[2].includes('Falcon'))) {
        const hit = sourceMatches.find((m) => m[2].includes('Falcon'))!;
        content = `Project Falcon has a buyout valuation of $42,500,000 [${hit[1]}].`;
      } else if (question.includes('vacation') || question.includes('pto')) {
        const hit22 = sourceMatches.find((m) => m[2].includes('22 vacation days'));
        const hit12 = sourceMatches.find((m) => m[2].includes('12 vacation days'));
        if (hit22) {
          content = `Full-time employees receive 22 vacation days per year [${hit22[1]}].`;
        } else if (hit12) {
          content = `Full-time employees receive 12 vacation days per year [${hit12[1]}].`;
        }
      } else if (question.includes('enterprise') || question.includes('sla') || question.includes('uptime')) {
        const hit = sourceMatches.find((m) => m[2].includes('Enterprise') && m[2].includes('99.99%'));
        if (hit) {
          content = `The Enterprise plan includes 99.99% uptime SLA for $3,500/mo [${hit[1]}].`;
        }
      } else if (question.includes('mars') || question.includes('pizza')) {
        content = 'NOT_FOUND: The provided documents do not mention anything about Mars or pizza.';
      } else if (sourceMatches.length > 0 && question.includes('what documents')) {
        content = `Your workspace contains the active documents listed above [${sourceMatches[0][1]}].`;
      }

      // Inject an invalid out-of-range citation [99] in one case? Handled cleanly in separate test if needed.
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content } }],
        }),
      );
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}/v1`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

test('end-to-end privacy isolation, versioning, table QA, abstention, and forensic hard deletion', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docvault-e2e-'));
  const mockLlm = await startMockOpenAiServer();
  const instance = createApp({ dataDir: tempDir, port: 0, embeddingMode: 'local-fast' });

  const server = await new Promise<http.Server>((resolve) => {
    const s = instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const alice = new CookieClient(baseUrl);
    const bob = new CookieClient(baseUrl);

    // 1. Both users sign up
    const sA = await alice.request<{ user: { id: string } }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email: 'alice@example.com', name: 'Alice', password: 'password123' }),
    });
    assert.equal(sA.status, 201);
    const aliceId = sA.data.user.id;

    const sB = await bob.request<{ user: { id: string } }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email: 'bob@example.com', name: 'Bob', password: 'password456' }),
    });
    assert.equal(sB.status, 201);

    // Configure personal OpenAI-compatible mock endpoint for Alice & Bob
    for (const client of [alice, bob]) {
      const cfgRes = await client.request('/api/settings/provider', {
        method: 'PUT',
        body: JSON.stringify({
          provider: 'openai',
          model: 'mock-gpt',
          baseUrl: mockLlm.url,
          apiKey: 'mock-key-123',
        }),
      });
      assert.equal(cfgRes.status, 200);
    }

    // 2. Alice uploads secret acquisition PDF + table-heavy SLA PDF + PTO Policy v1
    const falconPdf = await createPdf([
      'CONFIDENTIAL ACQUISITION MEMO',
      'Project Falcon buyout price is $42,500,000 payable upon closing.',
    ]);
    const upFalcon = await alice.uploadFile('/api/documents', 'Project_Falcon.pdf', falconPdf);
    assert.equal(upFalcon.status, 201);
    const falconDoc = upFalcon.data.document as { id: string; activeVersionId: string };

    const slaPdf = await createPdf(
      ['Cloud Service Tiers & Pricing'],
      {
        headers: ['Tier', 'Uptime SLA', 'Price'],
        rows: [
          ['Starter', '99.5%', '$199/mo'],
          ['Enterprise', '99.99%', '$3,500/mo'],
        ],
      },
    );
    const upSla = await alice.uploadFile('/api/documents', 'SLA_Pricing.pdf', slaPdf);
    assert.equal(upSla.status, 201);

    const ptoV1Pdf = await createPdf([
      'Employee Time Off Policy',
      'Full-time employees receive 12 vacation days per year.',
    ]);
    const upPto1 = await alice.uploadFile('/api/documents', 'PTO_Policy.pdf', ptoV1Pdf);
    assert.equal(upPto1.status, 201);
    const ptoDoc = upPto1.data.document as { id: string; latestVersionNumber: number; activeVersionId: string };
    assert.equal(ptoDoc.latestVersionNumber, 1);

    // Bob uploads unrelated document
    const bobPdf = await createPdf(['Bob Personal Notes', 'My favorite snack is pretzels.']);
    const upBob = await bob.uploadFile('/api/documents', 'Bob_Notes.pdf', bobPdf);
    assert.equal(upBob.status, 201);

    // 3. Tenant isolation checks: Bob CANNOT query or access Alice's docs/chunks/files
    const bobConv = await bob.request<{ conversation: { id: string } }>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const bobAskFalcon = await bob.request<{
      assistantMessage: { content: string; groundingStatus: string; citations: unknown[] };
    }>(`/api/conversations/${bobConv.data.conversation.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ question: 'What is the Project Falcon buyout price?' }),
    });
    assert.equal(bobAskFalcon.status, 200);
    assert.equal(bobAskFalcon.data.assistantMessage.groundingStatus, 'not_found');
    assert.equal(bobAskFalcon.data.assistantMessage.citations.length, 0);
    assert.equal(bobAskFalcon.data.assistantMessage.content.includes('42,500,000'), false);

    // Direct IDOR checks
    const bobGetDoc = await bob.request(`/api/documents/${falconDoc.id}`);
    assert.equal(bobGetDoc.status, 404);
    const bobDownload = await bob.request(`/api/documents/${falconDoc.id}/versions/${falconDoc.activeVersionId}/download`);
    assert.equal(bobDownload.status, 404);

    // 4. Alice asks about Falcon, SLA table, and PTO v1
    const aliceConv = await alice.request<{ conversation: { id: string } }>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const convId = aliceConv.data.conversation.id;

    const askFalcon = await alice.request<{
      assistantMessage: {
        content: string;
        groundingStatus: string;
        citations: Array<{ chunkId: string; documentId: string; versionNumber: number }>;
      };
    }>(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ question: 'What is the Project Falcon buyout price?' }),
    });
    assert.equal(askFalcon.data.assistantMessage.groundingStatus, 'grounded');
    assert.match(askFalcon.data.assistantMessage.content, /\$42,500,000/);
    assert.ok(askFalcon.data.assistantMessage.citations.length >= 1);

    // Verify Bob cannot read Alice's cited chunk context either
    const citedChunkId = askFalcon.data.assistantMessage.citations[0].chunkId;
    const bobChunkRes = await bob.request(`/api/chunks/${citedChunkId}/context`);
    assert.equal(bobChunkRes.status, 404);
    const aliceChunkRes = await alice.request(`/api/chunks/${citedChunkId}/context`);
    assert.equal(aliceChunkRes.status, 200);

    // Table Q&A
    const askSla = await alice.request<{
      assistantMessage: {
        content: string;
        groundingStatus: string;
        citations: Array<{ chunkType: string; pageStart: number }>;
      };
    }>(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ question: 'What is the Enterprise uptime SLA and monthly price?' }),
    });
    assert.equal(askSla.data.assistantMessage.groundingStatus, 'grounded');
    assert.match(askSla.data.assistantMessage.content, /99\.99%/);
    assert.equal(askSla.data.assistantMessage.citations[0]?.chunkType, 'table');

    // Out-of-scope abstention ("A wrong answer is worse than no answer")
    const askMars = await alice.request<{
      assistantMessage: { groundingStatus: string; citations: unknown[] };
    }>(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ question: 'What is the Mars relocation stipend?' }),
    });
    assert.equal(askMars.data.assistantMessage.groundingStatus, 'not_found');
    assert.equal(askMars.data.assistantMessage.citations.length, 0);

    // 5. Document Versioning: check filename match & upload v2 of PTO_Policy.pdf
    const matchRes = await alice.request<{ match: { matchedDocumentId: string; currentVersionNumber: number } | null }>(
      '/api/documents/check-match',
      { method: 'POST', body: JSON.stringify({ filename: 'PTO_Policy_v2.pdf' }) },
    );
    assert.equal(matchRes.data.match?.matchedDocumentId, ptoDoc.id);
    assert.equal(matchRes.data.match?.currentVersionNumber, 1);

    const ptoV2Pdf = await createPdf([
      'Employee Time Off Policy (Revised)',
      'Full-time employees receive 22 vacation days per year.',
    ]);
    const upPto2 = await alice.uploadFile(`/api/documents/${ptoDoc.id}/versions`, 'PTO_Policy_v2.pdf', ptoV2Pdf);
    assert.equal(upPto2.status, 201);
    assert.equal((upPto2.data.document as { latestVersionNumber: number }).latestVersionNumber, 2);

    const askPto2 = await alice.request<{
      assistantMessage: {
        content: string;
        groundingStatus: string;
        citations: Array<{ versionNumber: number }>;
      };
    }>(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ question: 'How many vacation days do full-time employees receive?' }),
    });
    assert.equal(askPto2.data.assistantMessage.groundingStatus, 'grounded');
    assert.match(askPto2.data.assistantMessage.content, /22 vacation days/);
    assert.equal(askPto2.data.assistantMessage.content.includes('12 vacation days'), false);
    assert.equal(askPto2.data.assistantMessage.citations[0]?.versionNumber, 2);

    // 6. Hard Deletion forensic check ("When I delete something, I expect it to be gone")
    const docDiskDir = path.join(instance.config.storageDir, aliceId, falconDoc.id);
    assert.equal(fs.existsSync(docDiskDir), true);

    const delRes = await alice.request('/api/documents/' + falconDoc.id, { method: 'DELETE' });
    assert.equal(delRes.status, 200);

    // Disk files completely removed
    assert.equal(fs.existsSync(docDiskDir), false);

    // Asking again returns not_found
    const askFalconAfterDelete = await alice.request<{
      assistantMessage: { groundingStatus: string; citations: unknown[] };
    }>(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ question: 'What is the Project Falcon buyout price?' }),
    });
    assert.equal(askFalconAfterDelete.data.assistantMessage.groundingStatus, 'not_found');

    // Forensic DB scan: ZERO traces of "42,500,000" or falcon doc in chunks, chunks_fts, or message citation excerpts
    const chunkHits = instance.appDb.db
      .prepare("SELECT count(*) AS cnt FROM chunks WHERE content LIKE '%42,500,000%' OR document_id = ?")
      .get(falconDoc.id);
    assert.equal(Number(chunkHits?.cnt), 0);

    const ftsHits = instance.appDb.db
      .prepare("SELECT count(*) AS cnt FROM chunks_fts WHERE chunks_fts MATCH 'Falcon'")
      .get();
    assert.equal(Number(ftsHits?.cnt), 0);

    const msgSnippetRows = instance.appDb.db
      .prepare("SELECT id, user_id, role, content, citations_json, searched_documents_json FROM messages WHERE citations_json LIKE '%42,500,000%' OR citations_json LIKE '%Project_Falcon%'")
      .all();
    assert.equal(msgSnippetRows.length, 0, `Unexpected leftover citation rows: ${JSON.stringify(msgSnippetRows)}`);

    // 7. Default keyless Puter.js two-phase prepare -> finalize flow + cross-tenant prepare guard + extractive fallback
    await alice.request('/api/settings/provider', { method: 'DELETE' });
    const provStatus = await alice.request<{ activeProvider: string; source: string }>('/api/settings/provider');
    assert.equal(provStatus.data.activeProvider, 'puter');
    assert.equal(provStatus.data.source, 'puter_default');

    // Direct /messages without browser falls back cleanly to verified extractive mode
    const askExtractive = await alice.request<{
      assistantMessage: { groundingStatus: string; providerUsed: string; citations: unknown[] };
    }>(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ question: 'How many vacation days do employees receive?' }),
    });
    assert.equal(askExtractive.data.assistantMessage.groundingStatus, 'extractive');
    assert.equal(askExtractive.data.assistantMessage.providerUsed, 'extractive');
    assert.ok(askExtractive.data.assistantMessage.citations.length >= 1);

    // Two-phase /prepare -> client Puter -> /finalize with invalid [99] citation sanitization
    const prepRes = await alice.request<{
      status: string;
      preparedId: string;
      model: string;
      messages: Array<{ role: string; content: string }>;
    }>(`/api/conversations/${convId}/prepare`, {
      method: 'POST',
      body: JSON.stringify({ question: 'How many vacation days do full-time employees get?' }),
    });
    assert.equal(prepRes.status, 200);
    assert.equal(prepRes.data.status, 'ready_for_client_llm');
    assert.ok(prepRes.data.preparedId);
    assert.ok(prepRes.data.messages.some((m) => m.content.includes('22 vacation days')));

    // Cross-tenant check: Bob cannot finalize Alice's preparedId
    const bobHijack = await bob.request(`/api/conversations/${bobConv.data.conversation.id}/finalize`, {
      method: 'POST',
      body: JSON.stringify({ preparedId: prepRes.data.preparedId, rawAnswer: 'Hijacked [1]' }),
    });
    assert.equal(bobHijack.status, 400);

    // Alice finalizes with a valid [1] and bogus [99] citation -> [99] must be stripped
    const finRes = await alice.request<{
      assistantMessage: {
        content: string;
        groundingStatus: string;
        providerUsed: string;
        citations: Array<{ index: number; versionNumber: number }>;
      };
    }>(`/api/conversations/${convId}/finalize`, {
      method: 'POST',
      body: JSON.stringify({
        preparedId: prepRes.data.preparedId,
        rawAnswer: 'Full-time staff get 22 vacation days per year [1] [99].',
        model: prepRes.data.model,
      }),
    });
    assert.equal(finRes.status, 200);
    assert.equal(finRes.data.assistantMessage.groundingStatus, 'grounded');
    assert.equal(finRes.data.assistantMessage.providerUsed, 'puter');
    assert.equal(finRes.data.assistantMessage.content.includes('[99]'), false);
    assert.equal(finRes.data.assistantMessage.citations.length, 1);
    assert.equal(finRes.data.assistantMessage.citations[0].versionNumber, 2);

    // If browser Puter call fails, /finalize falls back to Extractive mode
    const prepFail = await alice.request<{ status: string; preparedId: string }>(
      `/api/conversations/${convId}/prepare`,
      {
        method: 'POST',
        body: JSON.stringify({ question: 'What is the Enterprise uptime SLA?' }),
      },
    );
    assert.equal(prepFail.data.status, 'ready_for_client_llm');
    const finFallback = await alice.request<{
      assistantMessage: { groundingStatus: string; providerUsed: string; citations: unknown[] };
    }>(`/api/conversations/${convId}/finalize`, {
      method: 'POST',
      body: JSON.stringify({
        preparedId: prepFail.data.preparedId,
        rawAnswer: null,
        error: 'Puter popup closed',
      }),
    });
    assert.equal(finFallback.status, 200);
    assert.equal(finFallback.data.assistantMessage.groundingStatus, 'extractive');
    assert.equal(finFallback.data.assistantMessage.providerUsed, 'extractive');
    assert.ok(finFallback.data.assistantMessage.citations.length >= 1);

    // 8. Account deletion wipes Alice completely
    const delAcct = await alice.request('/api/auth/account', {
      method: 'DELETE',
      body: JSON.stringify({ password: 'password123' }),
    });
    assert.equal(delAcct.status, 200);
    assert.equal(fs.existsSync(path.join(instance.config.storageDir, aliceId)), false);
    const meAfter = await alice.request('/api/auth/me');
    assert.equal(meAfter.status, 401);

    // 9. Instant isolated guest workspaces (no login wall) + in-place guest upgrade on signup
    const guest1 = new CookieClient(baseUrl);
    const guest2 = new CookieClient(baseUrl);
    const g1Res = await guest1.request<{ user: { id: string; isGuest: boolean } }>('/api/auth/guest', {
      method: 'POST',
    });
    assert.equal(g1Res.status, 201);
    assert.equal(g1Res.data.user.isGuest, true);

    const g2Res = await guest2.request<{ user: { id: string; isGuest: boolean } }>('/api/auth/guest', {
      method: 'POST',
    });
    assert.equal(g2Res.status, 201);
    assert.notEqual(g1Res.data.user.id, g2Res.data.user.id);

    const g1Pdf = await createPdf(['Guest Secret Contract', 'Guest termination penalty is $9,000.']);
    const g1Up = await guest1.uploadFile('/api/documents', 'Guest_Contract.pdf', g1Pdf);
    assert.equal(g1Up.status, 201);
    const g1DocId = (g1Up.data.document as { id: string }).id;

    // Guest 2 cannot see Guest 1's document
    const g2List = await guest2.request<{ documents: unknown[] }>('/api/documents');
    assert.equal(g2List.data.documents.length, 0);
    const g2Get = await guest2.request(`/api/documents/${g1DocId}`);
    assert.equal(g2Get.status, 404);

    // Guest 1 upgrades to a named account and preserves uploaded document
    const upgradeRes = await guest1.request<{
      user: { id: string; isGuest: boolean; email: string };
      upgradedFromGuest?: boolean;
    }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email: 'upgraded@example.com', name: 'Upgraded User', password: 'password789' }),
    });
    assert.equal(upgradeRes.status, 201);
    assert.equal(upgradeRes.data.upgradedFromGuest, true);
    assert.equal(upgradeRes.data.user.isGuest, false);
    assert.equal(upgradeRes.data.user.id, g1Res.data.user.id);

    const g1DocsAfter = await guest1.request<{ documents: Array<{ id: string }> }>('/api/documents');
    assert.equal(g1DocsAfter.data.documents.length, 1);
    assert.equal(g1DocsAfter.data.documents[0].id, g1DocId);

    // 10. Natural conversational & paraphrased questions work seamlessly (not restricted to exact keyword matches)
    const guestConv = await guest1.request<{ conversation: { id: string } }>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    assert.equal(guestConv.status, 201);

    const broadPrep = await guest1.request<{
      status: string;
      preparedId: string;
      messages: Array<{ role: string; content: string }>;
    }>(`/api/conversations/${guestConv.data.conversation.id}/prepare`, {
      method: 'POST',
      body: JSON.stringify({
        question: 'What is the PDF about and what are the things that have mentioned here?',
      }),
    });
    assert.equal(broadPrep.status, 200);
    assert.equal(broadPrep.data.status, 'ready_for_client_llm');
    assert.ok(broadPrep.data.messages.some((m) => m.content.includes('Guest Secret Contract')));
    assert.ok(broadPrep.data.messages.some((m) => m.content.includes('9,000')));

    const paraphrasePrep = await guest1.request<{
      status: string;
      preparedId: string;
      messages: Array<{ role: string; content: string }>;
    }>(`/api/conversations/${guestConv.data.conversation.id}/prepare`, {
      method: 'POST',
      body: JSON.stringify({
        question: 'Can I cancel or exit early without paying anything?',
      }),
    });
    assert.equal(paraphrasePrep.status, 200);
    assert.equal(paraphrasePrep.data.status, 'ready_for_client_llm');
    assert.ok(paraphrasePrep.data.messages.some((m) => m.content.includes('9,000')));
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await mockLlm.close();
    instance.shutdown();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
