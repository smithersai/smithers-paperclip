import { createHash, randomUUID } from "node:crypto";
import {
  MemoryService,
  RagService,
  createMemoryLayer,
  createMemoryStore,
  createRagPipeline,
  createRagTool,
  createSqliteVectorStore,
  namespaceToString,
  type MemoryNamespace,
  type RetrievalResult,
} from "smithers-orchestrator";
import { getSqlite } from "../domain/db/client.js";

type MemoryRuntime = {
  db: any;
  vectorStore: ReturnType<typeof createSqliteVectorStore>;
  defaultRagTool: ReturnType<typeof createRagTool>;
};

export type AgentMemoryFact = {
  namespace: string;
  key: string;
  value: unknown;
  valueJson: string;
  createdAt: string;
  updatedAt: string;
  createdAtMs: number;
  updatedAtMs: number;
  ttlMs: number | null;
};

export type AgentMemorySearchResult = {
  content: string;
  score: number;
  metadata: Record<string, unknown>;
};

type RawFactRow = {
  namespace: string;
  key: string;
  value_json: string;
  created_at_ms: number;
  updated_at_ms: number;
  ttl_ms: number | null;
};

type RawVectorRow = {
  id: string;
  content: string;
  embedding: Buffer | Uint8Array | ArrayBuffer;
  metadata_json: string | null;
};

const EMBEDDING_DIMENSIONS = 128;
const MAX_PROMPT_FACTS = 12;
const MAX_PROMPT_MEMORY_CHARS = 800;

let runtime: MemoryRuntime | null = null;
let runtimeDb: any = null;

export function agentMemoryNamespace(companyId: string, agentId: string): MemoryNamespace {
  return { kind: "agent", id: `${companyId}:${agentId}` };
}

export function agentIssueMemoryThreadId(
  companyId: string,
  agentId: string,
  issueId?: string | null,
): string {
  return `agent:${companyId}:${agentId}:issue:${issueId || "general"}`;
}

export function heartbeatMemoryKey(input: {
  source?: string | null;
  issueId?: string | null;
}): string {
  return `heartbeat:${input.issueId || "general"}:${input.source || "unknown"}:last`;
}

export function heartbeatTaskMemoryConfig(input: {
  companyId: string;
  agentId: string;
  issueId?: string | null;
  source?: string | null;
}) {
  const namespace = agentMemoryNamespace(input.companyId, input.agentId);
  return {
    recall: { namespace, topK: 5 },
    remember: { namespace, key: heartbeatMemoryKey(input) },
    threadId: agentIssueMemoryThreadId(input.companyId, input.agentId, input.issueId),
  };
}

export async function setAgentMemoryFact(
  companyId: string,
  agentId: string,
  key: string,
  value: unknown,
): Promise<AgentMemoryFact> {
  const ns = agentMemoryNamespace(companyId, agentId);
  getMemoryRuntime();
  setFactSync(ns, key, value);
  await indexAgentMemoryDocument(ns, {
    id: stableDocumentId(namespaceToString(ns), "fact", key),
    content: `${key}: ${formatMemoryValue(value)}`,
    metadata: {
      kind: "working_fact",
      namespace: namespaceToString(ns),
      key,
      companyId,
      agentId,
    },
  });

  const fact = getFactSync(ns, key);
  if (!fact) {
    throw new Error(`Memory fact was not stored: ${key}`);
  }
  return fact;
}

export function listAgentMemoryFacts(companyId: string, agentId: string): AgentMemoryFact[] {
  return listFactsSync(agentMemoryNamespace(companyId, agentId));
}

export function clearAgentMemory(companyId: string, agentId: string): number {
  const db = ensureMemorySchema(getSqlite());
  const ns = agentMemoryNamespace(companyId, agentId);
  const nsString = namespaceToString(ns);
  const vectorNamespace = memoryVectorNamespace(ns);

  const deleteMessages = db
    .prepare(
      `DELETE FROM _smithers_memory_messages
       WHERE thread_id IN (
         SELECT thread_id FROM _smithers_memory_threads WHERE namespace = ?
       )`,
    )
    .run(nsString).changes;
  const deleteThreads = db
    .prepare("DELETE FROM _smithers_memory_threads WHERE namespace = ?")
    .run(nsString).changes;
  const deleteFacts = db
    .prepare("DELETE FROM _smithers_memory_facts WHERE namespace = ?")
    .run(nsString).changes;
  const deleteVectors = db
    .prepare("DELETE FROM _smithers_vectors WHERE namespace = ?")
    .run(vectorNamespace).changes;

  return deleteMessages + deleteThreads + deleteFacts + deleteVectors;
}

export async function searchAgentMemory(
  companyId: string,
  agentId: string,
  query: string,
  topK = 5,
): Promise<AgentMemorySearchResult[]> {
  const ns = agentMemoryNamespace(companyId, agentId);
  const runtime = getMemoryRuntime();
  const pipeline = createRagPipeline({
    vectorStore: runtime.vectorStore,
    embeddingModel: localEmbeddingModel,
    namespace: memoryVectorNamespace(ns),
    topK,
    chunkOptions: { strategy: "recursive", size: 1200, overlap: 120 },
  });
  const results = await pipeline.retrieve(query, { topK });
  return normalizeSearchResults(results, query, ns, topK);
}

export function recallHeartbeatMemoryForPrompt(
  input: {
    companyId: string;
    agentId: string;
    issueId?: string | null;
    reason?: string | null;
  },
  preflight: { issueId?: string | null } | null | undefined,
): string {
  const db = ensureMemorySchema(getSqlite());
  const ns = agentMemoryNamespace(input.companyId, input.agentId);
  const facts = listFactsSync(ns).slice(0, MAX_PROMPT_FACTS);
  const query = heartbeatRecallQuery(db, input, preflight);
  const memories = searchAgentMemorySync(ns, query, 5);
  const messages = listRecentMessagesSync(
    agentIssueMemoryThreadId(input.companyId, input.agentId, preflight?.issueId || input.issueId),
    6,
  );

  const sections: string[] = [];
  if (facts.length) {
    sections.push(
      [
        "Working memory facts:",
        ...facts.map((fact) => `- ${fact.key}: ${truncate(formatMemoryValue(fact.value), 240)}`),
      ].join("\n"),
    );
  }
  if (memories.length) {
    sections.push(
      [
        "Relevant prior context:",
        ...memories.map((memory) => `- ${truncate(memory.content, MAX_PROMPT_MEMORY_CHARS)}`),
      ].join("\n"),
    );
  }
  if (messages.length) {
    sections.push(
      [
        "Recent messages on this issue:",
        ...messages.map((message) => `- ${message.role}: ${truncate(message.content, 300)}`),
      ].join("\n"),
    );
  }

  if (!sections.length) return "";
  return `## Recalled Memory\n${sections.join("\n\n")}`;
}

export function rememberHeartbeatExecution(args: {
  runId: string;
  input: {
    companyId: string;
    agentId: string;
    issueId?: string | null;
    source?: string | null;
    reason?: string | null;
  };
  preflight: {
    issueId?: string | null;
    projectId?: string | null;
  } | null | undefined;
  execution: {
    output?: string | null;
    error?: string | null;
  };
}): void {
  const output = args.execution.output?.trim();
  if (!output) return;

  const db = ensureMemorySchema(getSqlite());
  const ns = agentMemoryNamespace(args.input.companyId, args.input.agentId);
  const nsString = namespaceToString(ns);
  const issue = args.preflight?.issueId
    ? db
        .prepare("SELECT title, description, status, priority FROM issues WHERE id = ?")
        .get(args.preflight.issueId) as any
    : null;
  const nowIso = new Date().toISOString();
  const status = args.execution.error ? "failed" : "succeeded";

  setFactSync(ns, "last_task", {
    issueId: args.preflight?.issueId || null,
    projectId: args.preflight?.projectId || null,
    title: issue?.title ?? null,
    status,
    runId: args.runId,
    source: args.input.source ?? null,
    finishedAt: nowIso,
  });
  setFactSync(ns, "last_output", truncate(output, 1000));
  if (args.preflight?.issueId) {
    setFactSync(ns, "last_issue_id", args.preflight.issueId);
  }

  for (const fact of extractFactsFromOutput(output)) {
    setFactSync(ns, fact.key, fact.value);
  }

  const semanticContent = [
    issue?.title ? `Task: ${issue.title}` : null,
    issue?.description ? `Description: ${issue.description}` : null,
    `Run ${args.runId} ${status}.`,
    output,
  ].filter(Boolean).join("\n");

  upsertSemanticDocumentSync(db, ns, {
    id: stableDocumentId(nsString, "heartbeat", args.runId),
    content: semanticContent,
    metadata: {
      kind: "heartbeat_output",
      namespace: nsString,
      companyId: args.input.companyId,
      agentId: args.input.agentId,
      issueId: args.preflight?.issueId || null,
      projectId: args.preflight?.projectId || null,
      runId: args.runId,
      status,
      rememberedAt: nowIso,
    },
  });

  const threadId = agentIssueMemoryThreadId(
    args.input.companyId,
    args.input.agentId,
    args.preflight?.issueId || args.input.issueId,
  );
  ensureThreadSync(db, ns, threadId, issue?.title ? `Issue: ${issue.title}` : "Heartbeat");
  saveMessageSync(db, {
    threadId,
    role: "user",
    content: issue?.title
      ? `Task: ${issue.title}`
      : args.input.reason || "Heartbeat check-in",
    runId: args.runId,
    nodeId: "hb.execute",
  });
  saveMessageSync(db, {
    threadId,
    role: "assistant",
    content: output,
    runId: args.runId,
    nodeId: "hb.execute",
  });
}

function getMemoryRuntime(): MemoryRuntime {
  const db = ensureMemorySchema(getSqlite());
  if (runtime && runtimeDb === db) return runtime;

  const vectorStore = createSqliteVectorStore(db);
  const defaultPipeline = createRagPipeline({
    vectorStore,
    embeddingModel: localEmbeddingModel,
    namespace: "memory:global:default",
    topK: 5,
  });

  runtime = {
    db,
    vectorStore,
    defaultRagTool: createRagTool(defaultPipeline, {
      name: "agent_memory_search",
      description: "Search remembered agent context",
      defaultTopK: 5,
    }),
  };
  runtimeDb = db;

  void MemoryService;
  void RagService;
  void createMemoryLayer;
  void createMemoryStore;

  return runtime;
}

function ensureMemorySchema(db: any): any {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _smithers_memory_facts (
      namespace TEXT NOT NULL,
      key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      schema_sig TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      ttl_ms INTEGER,
      PRIMARY KEY (namespace, key)
    );
    CREATE TABLE IF NOT EXISTS _smithers_memory_threads (
      thread_id TEXT PRIMARY KEY,
      namespace TEXT NOT NULL,
      title TEXT,
      metadata_json TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS _smithers_memory_messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content_json TEXT NOT NULL,
      run_id TEXT,
      node_id TEXT,
      created_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS _smithers_vectors (
      id TEXT PRIMARY KEY,
      namespace TEXT NOT NULL,
      content TEXT NOT NULL,
      embedding BLOB NOT NULL,
      dimensions INTEGER NOT NULL,
      metadata_json TEXT,
      document_id TEXT,
      chunk_index INTEGER,
      created_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_smithers_memory_threads_namespace
      ON _smithers_memory_threads(namespace);
    CREATE INDEX IF NOT EXISTS idx_smithers_memory_messages_thread_created
      ON _smithers_memory_messages(thread_id, created_at_ms);
    CREATE INDEX IF NOT EXISTS idx_smithers_vectors_namespace
      ON _smithers_vectors(namespace);
  `);
  return db;
}

async function indexAgentMemoryDocument(
  ns: MemoryNamespace,
  document: {
    id: string;
    content: string;
    metadata: Record<string, unknown>;
  },
): Promise<void> {
  const runtime = getMemoryRuntime();
  const pipeline = createRagPipeline({
    vectorStore: runtime.vectorStore,
    embeddingModel: localEmbeddingModel,
    namespace: memoryVectorNamespace(ns),
    topK: 5,
    chunkOptions: { strategy: "recursive", size: 1200, overlap: 120 },
  });
  await pipeline.ingest([
    {
      id: document.id,
      content: document.content,
      metadata: document.metadata,
      format: "text",
    },
  ]);
}

function normalizeSearchResults(
  results: RetrievalResult[],
  query: string,
  ns: MemoryNamespace,
  topK: number,
): AgentMemorySearchResult[] {
  const normalized = results.map((result) => ({
    content: result.chunk.content,
    score: Number.isFinite(result.score) ? result.score : 0,
    metadata: (result.metadata ?? {}) as Record<string, unknown>,
  }));

  if (normalized.length > 0) {
    return normalized.slice(0, topK);
  }

  return listFactsSync(ns)
    .map((fact) => ({
      content: `${fact.key}: ${formatMemoryValue(fact.value)}`,
      score: lexicalScore(query, `${fact.key} ${formatMemoryValue(fact.value)}`),
      metadata: {
        kind: "working_fact",
        key: fact.key,
        namespace: fact.namespace,
      },
    }))
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

function searchAgentMemorySync(
  ns: MemoryNamespace,
  query: string,
  topK: number,
): AgentMemorySearchResult[] {
  const db = ensureMemorySchema(getSqlite());
  const vector = embedText(query);
  const rows = db
    .prepare(
      `SELECT id, content, embedding, metadata_json
       FROM _smithers_vectors
       WHERE namespace = ?`,
    )
    .all(memoryVectorNamespace(ns)) as RawVectorRow[];

  const results = rows
    .map((row) => ({
      content: row.content,
      score: cosineSimilarity(vector, blobToFloatArray(row.embedding)),
      metadata: parseJsonRecord(row.metadata_json),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);

  return normalizeSearchResults(results.map((result) => ({
    chunk: {
      id: "",
      documentId: "",
      content: result.content,
      index: 0,
      metadata: result.metadata,
    },
    score: result.score,
    metadata: result.metadata,
  })), query, ns, topK);
}

function listFactsSync(ns: MemoryNamespace): AgentMemoryFact[] {
  const db = ensureMemorySchema(getSqlite());
  const rows = db
    .prepare(
      `SELECT namespace, key, value_json, created_at_ms, updated_at_ms, ttl_ms
       FROM _smithers_memory_facts
       WHERE namespace = ?
       ORDER BY key ASC`,
    )
    .all(namespaceToString(ns)) as RawFactRow[];
  return rows.map(serializeFact);
}

function getFactSync(ns: MemoryNamespace, key: string): AgentMemoryFact | null {
  const db = ensureMemorySchema(getSqlite());
  const row = db
    .prepare(
      `SELECT namespace, key, value_json, created_at_ms, updated_at_ms, ttl_ms
       FROM _smithers_memory_facts
       WHERE namespace = ? AND key = ?`,
    )
    .get(namespaceToString(ns), key) as RawFactRow | undefined;
  return row ? serializeFact(row) : null;
}

function setFactSync(ns: MemoryNamespace, key: string, value: unknown): void {
  const db = ensureMemorySchema(getSqlite());
  const now = Date.now();
  db.prepare(
    `INSERT INTO _smithers_memory_facts
      (namespace, key, value_json, created_at_ms, updated_at_ms, ttl_ms)
     VALUES (?, ?, ?, ?, ?, NULL)
     ON CONFLICT(namespace, key) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at_ms = excluded.updated_at_ms,
      ttl_ms = excluded.ttl_ms`,
  ).run(namespaceToString(ns), key, JSON.stringify(value), now, now);

  upsertSemanticDocumentSync(db, ns, {
    id: stableDocumentId(namespaceToString(ns), "fact", key),
    content: `${key}: ${formatMemoryValue(value)}`,
    metadata: {
      kind: "working_fact",
      namespace: namespaceToString(ns),
      key,
    },
  });
}

function upsertSemanticDocumentSync(
  db: any,
  ns: MemoryNamespace,
  document: {
    id: string;
    content: string;
    metadata: Record<string, unknown>;
  },
): void {
  const chunkId = createHash("sha256").update(`${document.id}:0`).digest("hex").slice(0, 16);
  db.prepare(
    `INSERT OR REPLACE INTO _smithers_vectors
      (id, namespace, content, embedding, dimensions, metadata_json, document_id, chunk_index, created_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    chunkId,
    memoryVectorNamespace(ns),
    document.content,
    floatArrayToBlob(embedText(document.content)),
    EMBEDDING_DIMENSIONS,
    JSON.stringify(document.metadata),
    document.id,
    0,
    Date.now(),
  );
}

function ensureThreadSync(
  db: any,
  ns: MemoryNamespace,
  threadId: string,
  title: string,
): void {
  const now = Date.now();
  db.prepare(
    `INSERT INTO _smithers_memory_threads
      (thread_id, namespace, title, metadata_json, created_at_ms, updated_at_ms)
     VALUES (?, ?, ?, '{}', ?, ?)
     ON CONFLICT(thread_id) DO UPDATE SET
      title = excluded.title,
      updated_at_ms = excluded.updated_at_ms`,
  ).run(threadId, namespaceToString(ns), title, now, now);
}

function saveMessageSync(
  db: any,
  message: {
    threadId: string;
    role: string;
    content: string;
    runId: string;
    nodeId: string;
  },
): void {
  db.prepare(
    `INSERT INTO _smithers_memory_messages
      (id, thread_id, role, content_json, run_id, node_id, created_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    message.threadId,
    message.role,
    JSON.stringify(message.content),
    message.runId,
    message.nodeId,
    Date.now(),
  );
}

function listRecentMessagesSync(
  threadId: string,
  limit: number,
): Array<{ role: string; content: string }> {
  const db = ensureMemorySchema(getSqlite());
  const rows = db
    .prepare(
      `SELECT role, content_json
       FROM _smithers_memory_messages
       WHERE thread_id = ?
       ORDER BY created_at_ms DESC
       LIMIT ?`,
    )
    .all(threadId, limit) as Array<{ role: string; content_json: string }>;
  return rows.reverse().map((row) => ({
    role: row.role,
    content: parseJsonValue(row.content_json),
  }));
}

function heartbeatRecallQuery(
  db: any,
  input: {
    companyId: string;
    issueId?: string | null;
    reason?: string | null;
  },
  preflight: { issueId?: string | null } | null | undefined,
): string {
  const issueId = preflight?.issueId || input.issueId;
  if (!issueId) return input.reason || "heartbeat agent memory";

  const issue = db
    .prepare("SELECT title, description, priority FROM issues WHERE id = ? AND company_id = ?")
    .get(issueId, input.companyId) as any;
  return [
    input.reason,
    issue?.title,
    issue?.description,
    issue?.priority,
  ].filter(Boolean).join("\n") || "heartbeat agent memory";
}

function extractFactsFromOutput(output: string): Array<{ key: string; value: string }> {
  const facts: Array<{ key: string; value: string }> = [];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim().replace(/^[-*]\s*/, "");
    const explicit = /^(remember|memory|preference|learned|pattern)\s*[:=-]\s*(.+)$/i.exec(trimmed);
    if (explicit?.[2]) {
      const kind = explicit[1]!.toLowerCase();
      const value = explicit[2].trim();
      facts.push({ key: `${kind}.${shortHash(value)}`, value });
      continue;
    }

    if (/\bprefer(?:s|red)?\b/i.test(trimmed)) {
      facts.push({ key: `preference.${shortHash(trimmed)}`, value: trimmed });
    } else if (/\blearned\b/i.test(trimmed)) {
      facts.push({ key: `learned.${shortHash(trimmed)}`, value: trimmed });
    }
  }
  return facts.slice(0, 10);
}

const localEmbeddingModel = {
  specificationVersion: "v3" as const,
  provider: "paperclip-local",
  modelId: "hashing-bow-v1",
  maxEmbeddingsPerCall: 64,
  supportsParallelCalls: true,
  async doEmbed(options: { values: string[] }) {
    return {
      embeddings: options.values.map(embedText),
      usage: {
        tokens: options.values.reduce((sum, value) => sum + Math.max(1, Math.ceil(value.length / 4)), 0),
      },
      warnings: [],
    };
  },
};

function embedText(value: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const tokens = value.toLowerCase().match(/[a-z0-9_./:-]+/g) ?? [];
  for (const token of tokens) {
    const index = hashInt(token) % EMBEDDING_DIMENSIONS;
    vector[index] += 1;
    for (const gram of tokenNgrams(token)) {
      vector[hashInt(gram) % EMBEDDING_DIMENSIONS] += 0.35;
    }
  }

  const length = Math.sqrt(vector.reduce((sum, item) => sum + item * item, 0));
  if (length === 0) return vector;
  return vector.map((item) => item / length);
}

function tokenNgrams(token: string): string[] {
  if (token.length <= 3) return [token];
  const grams: string[] = [];
  for (let index = 0; index <= token.length - 3; index += 1) {
    grams.push(token.slice(index, index + 3));
  }
  return grams;
}

function hashInt(value: string): number {
  const digest = createHash("sha256").update(value).digest();
  return Math.abs(digest.readInt32LE(0));
}

function cosineSimilarity(left: number[], right: number[]): number {
  const length = Math.min(left.length, right.length);
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < length; index += 1) {
    const l = left[index] ?? 0;
    const r = right[index] ?? 0;
    dot += l * r;
    leftNorm += l * l;
    rightNorm += r * r;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

function lexicalScore(query: string, content: string): number {
  const queryTokens = new Set(query.toLowerCase().match(/[a-z0-9_./:-]+/g) ?? []);
  if (queryTokens.size === 0) return 0;
  const contentTokens = new Set(content.toLowerCase().match(/[a-z0-9_./:-]+/g) ?? []);
  let matches = 0;
  for (const token of queryTokens) {
    if (contentTokens.has(token)) matches += 1;
  }
  return matches / queryTokens.size;
}

function floatArrayToBlob(arr: number[]): Buffer {
  const buf = Buffer.alloc(arr.length * 4);
  for (let index = 0; index < arr.length; index += 1) {
    buf.writeFloatLE(arr[index] ?? 0, index * 4);
  }
  return buf;
}

function blobToFloatArray(value: Buffer | Uint8Array | ArrayBuffer): number[] {
  const buf = Buffer.isBuffer(value)
    ? value
    : Buffer.from(value as any);
  const arr: number[] = [];
  for (let index = 0; index < buf.length; index += 4) {
    arr.push(buf.readFloatLE(index));
  }
  return arr;
}

function memoryVectorNamespace(ns: MemoryNamespace): string {
  return `memory:${namespaceToString(ns)}`;
}

function stableDocumentId(...parts: string[]): string {
  return createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 24);
}

function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 10);
}

function serializeFact(row: RawFactRow): AgentMemoryFact {
  return {
    namespace: row.namespace,
    key: row.key,
    value: parseJsonValue(row.value_json),
    valueJson: row.value_json,
    createdAt: new Date(row.created_at_ms).toISOString(),
    updatedAt: new Date(row.updated_at_ms).toISOString(),
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
    ttlMs: row.ttl_ms ?? null,
  };
}

function parseJsonValue(value: string): any {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function parseJsonRecord(value: string | null): Record<string, unknown> {
  if (!value) return {};
  const parsed = parseJsonValue(value);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}

function formatMemoryValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}...` : value;
}
