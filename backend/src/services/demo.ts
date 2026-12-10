import fs from 'fs';
import { answer } from './ai';
import { GitHubImportResult } from './github';
import { extractPdfPages, splitText, TextSection } from './ingest';

interface DemoChunk {
  version: number;
  pageNumber: number;
  chunkIndex: number;
  content: string;
}

interface DemoDoc {
  id: string;
  userId: string;
  name: string;
  size: number;
  status: string;
  activeVersion: number;
  storagePaths: string[];
  createdAt: string;
  updatedAt: string;
  chunks: DemoChunk[];
}

interface DemoCitation {
  number: number;
  documentName: string;
  page: number;
  documentId: string;
  excerpt: string;
}

interface DemoMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: DemoCitation[];
  createdAt: string;
}

interface DemoConversation {
  id: string;
  userId: string;
  title: string;
  createdAt: string;
  messages: DemoMessage[];
}

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'do', 'does', 'for', 'from',
  'how', 'in', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'what',
  'when', 'where', 'which', 'who', 'why', 'with', 'my', 'your', 'about', 'can',
]);

const docs = new Map<string, DemoDoc>();
const conversations = new Map<string, DemoConversation>();

function buildChunks(version: number, sections: TextSection[]): DemoChunk[] {
  const chunks: DemoChunk[] = [];
  let index = 0;
  for (const section of sections) {
    for (const rawPart of splitText(section.text)) {
      const content = section.prefix ? `${section.prefix}\n${rawPart}` : rawPart;
      chunks.push({ version, pageNumber: section.pageNumber, chunkIndex: index++, content });
    }
  }
  if (chunks.length === 0) {
    throw new Error('No readable text chunks were produced from this source.');
  }
  return chunks;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_.-]+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

function scoreChunk(queryTokens: string[], rawQuery: string, content: string): number {
  const lower = content.toLowerCase();
  let score = 0;
  for (const token of queryTokens) {
    if (lower.includes(token)) score += 1;
  }
  const cleanQuery = rawQuery.trim().toLowerCase();
  if (cleanQuery.length >= 4 && lower.includes(cleanQuery)) {
    score += 2;
  }
  return score;
}

export function listDemoDocs(userId: string) {
  return [...docs.values()]
    .filter((d) => d.userId === userId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(({ id, name, size, status, activeVersion, createdAt, updatedAt }) => ({
      id, name, size, status, activeVersion, createdAt, updatedAt,
    }));
}

export async function createDemoPdfDoc(
  userId: string,
  name: string,
  size: number,
  filePath: string
) {
  const pages = await extractPdfPages(filePath);
  const chunks = buildChunks(
    1,
    pages.map((text, idx) => ({ pageNumber: idx + 1, text }))
  );
  const now = new Date().toISOString();
  const doc: DemoDoc = {
    id: crypto.randomUUID(),
    userId,
    name,
    size,
    status: 'ready',
    activeVersion: 1,
    storagePaths: [filePath],
    createdAt: now,
    updatedAt: now,
    chunks,
  };
  docs.set(doc.id, doc);
  return { id: doc.id, name: doc.name, status: doc.status, activeVersion: 1 };
}

export function createDemoGitHubDoc(
  userId: string,
  source: GitHubImportResult,
  size: number,
  storagePath: string
) {
  const chunks = buildChunks(
    1,
    source.files.map((f, idx) => ({
      pageNumber: idx + 1,
      text: f.content,
      prefix: `[File: ${f.path}]`,
    }))
  );
  const now = new Date().toISOString();
  const doc: DemoDoc = {
    id: crypto.randomUUID(),
    userId,
    name: source.displayName,
    size,
    status: 'ready',
    activeVersion: 1,
    storagePaths: [storagePath],
    createdAt: now,
    updatedAt: now,
    chunks,
  };
  docs.set(doc.id, doc);
  return {
    id: doc.id,
    name: doc.name,
    status: doc.status,
    activeVersion: 1,
    fileCount: source.files.length,
    skippedCount: source.skippedCount,
  };
}

export async function replaceDemoPdfDoc(
  userId: string,
  docId: string,
  name: string,
  size: number,
  filePath: string
) {
  const doc = docs.get(docId);
  if (!doc || doc.userId !== userId) {
    try { fs.unlinkSync(filePath); } catch {}
    return null;
  }
  const nextVersion = doc.activeVersion + 1;
  doc.storagePaths.push(filePath);
  doc.activeVersion = nextVersion;
  doc.name = name;
  doc.size = size;
  doc.updatedAt = new Date().toISOString();
  try {
    const pages = await extractPdfPages(filePath);
    const nextChunks = buildChunks(
      nextVersion,
      pages.map((text, idx) => ({ pageNumber: idx + 1, text }))
    );
    doc.chunks = [...doc.chunks, ...nextChunks];
    doc.status = 'ready';
    return { id: doc.id, status: 'ready', activeVersion: nextVersion };
  } catch (e) {
    doc.status = 'failed';
    throw e;
  }
}

export function deleteDemoDoc(userId: string, docId: string): boolean {
  const doc = docs.get(docId);
  if (!doc || doc.userId !== userId) return false;
  docs.delete(docId);
  for (const p of doc.storagePaths) {
    try { fs.unlinkSync(p); } catch {}
  }
  return true;
}

export function listDemoConversations(userId: string) {
  return [...conversations.values()]
    .filter((c) => c.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function chatDemo(userId: string, question: string, conversationId?: string) {
  let conversation = conversationId ? conversations.get(conversationId) : undefined;
  if (conversationId && (!conversation || conversation.userId !== userId)) {
    return null;
  }
  if (!conversation) {
    conversation = {
      id: crypto.randomUUID(),
      userId,
      title: question.slice(0, 70),
      createdAt: new Date().toISOString(),
      messages: [],
    };
    conversations.set(conversation.id, conversation);
  }

  const userDocs = [...docs.values()].filter((d) => d.userId === userId && d.status === 'ready');
  const queryTokens = tokenize(question);
  const scored: { score: number; content: string; name: string; page: number; documentId: string }[] = [];

  for (const doc of userDocs) {
    for (const chunk of doc.chunks) {
      if (chunk.version !== doc.activeVersion) continue;
      const score = queryTokens.length
        ? scoreChunk(queryTokens, question, chunk.content)
        : 1;
      if (score > 0) {
        scored.push({
          score,
          content: chunk.content,
          name: doc.name,
          page: chunk.pageNumber,
          documentId: doc.id,
        });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const sources = scored.slice(0, 6);

  let response: string;
  if (userDocs.length === 0) {
    response = 'No documents are indexed yet. Upload a PDF or import a GitHub repository in the sidebar to start asking questions.';
  } else if (sources.length === 0) {
    response = 'I could not find sufficient matching information in your indexed documents for that question.';
  } else if (process.env.OPENAI_API_KEY?.trim()) {
    response = await answer(question, sources);
  } else {
    const bullets = sources
      .slice(0, 4)
      .map((s, i) => `[${i + 1}] (${s.name}, page ${s.page}): ${s.content.slice(0, 260).replace(/\s+/g, ' ').trim()}…`)
      .join('\n\n');
    response = `Demo mode (keyword retrieval — add OPENAI_API_KEY in backend/.env for AI synthesis). Matching excerpts from your documents:\n\n${bullets}`;
  }

  const citations: DemoCitation[] = sources.map((s, i) => ({
    number: i + 1,
    documentName: s.name,
    page: s.page,
    documentId: s.documentId,
    excerpt: s.content.slice(0, 260),
  }));

  const now = new Date().toISOString();
  conversation.messages.push({ id: crypto.randomUUID(), role: 'user', content: question, createdAt: now });
  const saved: DemoMessage = {
    id: crypto.randomUUID(),
    role: 'assistant',
    content: response,
    citations,
    createdAt: new Date().toISOString(),
  };
  conversation.messages.push(saved);

  return {
    conversationId: conversation.id,
    message: { id: saved.id, content: saved.content, citations: saved.citations },
  };
}
