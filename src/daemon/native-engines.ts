import { existsSync } from "node:fs"
import { Database } from "bun:sqlite"
import type {
  AnalyzeFileContext,
  AnalyzedFileResult,
  AnalyzerTier,
  CodeLanguageAnalyzer,
} from "../honeycomb/analyzer-contract.ts"
import { createTsBunAnalyzer } from "../honeycomb/ts-bun-analyzer.ts"

export const HOMEBREW_SQLITE_DYLIB = "/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib"
export const DEFAULT_OLLAMA_ENDPOINT = "http://127.0.0.1:11434/api/embeddings"
export const DEFAULT_OLLAMA_MODEL = "nomic-embed-text"
export const DEFAULT_OLLAMA_TIMEOUT_MS = 350

export const DEGRADED_SQLITE_VEC = "sqlite_vec_unavailable_using_float32_cosine" as const
export const DEGRADED_EMBEDDINGS_OFFLINE = "embeddings_offline_2way_rrf" as const
export const DEGRADED_TIER1_TREE_SITTER = "tier1_tree_sitter_unavailable" as const
export const DEGRADED_TIER2_AST_GREP = "tier2_ast_grep_unavailable" as const

export interface DaemonSqliteInitOptions {
  readonly customSqlitePath?: string | null
  readonly platform?: NodeJS.Platform
  readonly existsCheck?: (filePath: string) => boolean
  readonly setCustomSqlite?: (dylibPath: string) => void
  readonly probeVersion?: () => string | null
}

export interface DaemonSqliteInitResult {
  readonly platform: NodeJS.Platform
  readonly customSqliteRequested: boolean
  readonly customSqliteLoaded: boolean
  readonly customSqlitePath: string | null
  readonly sqliteVersion: string | null
  readonly degradedCapabilities: readonly string[]
  readonly reason?: string
}

export interface VectorCandidate {
  readonly uri: string
  readonly vector: Float32Array
  readonly modelId?: string
}

export interface VectorScoredMatch {
  readonly uri: string
  readonly score: number
  readonly modelId?: string
}

export interface OllamaEmbedOptions {
  readonly endpoint?: string
  readonly model?: string
  readonly timeoutMs?: number
  readonly fetchImpl?: typeof fetch
}

export interface OllamaEmbedResult {
  readonly ok: boolean
  readonly vector: Float32Array | null
  readonly model: string
  readonly degradedCapabilities: readonly string[]
  readonly error?: string
}

export interface DaemonVectorEngineOptions {
  readonly sqliteInit?: DaemonSqliteInitResult
  readonly sqliteVecExtensionPath?: string | null
  readonly db?: Database
  readonly ollamaEndpoint?: string
  readonly ollamaModel?: string
  readonly ollamaTimeoutMs?: number
  readonly fetchImpl?: typeof fetch
  readonly loadExtension?: (db: Database, extensionPath: string) => void
}

export interface DaemonVectorEngine {
  readonly backend: "sqlite-vec" | "float32-cosine"
  readonly sqliteVecLoaded: boolean
  readonly degradedCapabilities: readonly string[]
  encodeVector(vec: Float32Array): Uint8Array
  decodeVector(blob: Uint8Array, dims?: number): Float32Array
  cosineSimilarity(a: Float32Array, b: Float32Array): number
  scoreCandidates(queryVec: Float32Array, candidates: readonly VectorCandidate[], limit?: number): readonly VectorScoredMatch[]
  scoreEmbeddingTable(
    db: Database,
    queryVec: Float32Array,
    options?: { readonly modelId?: string; readonly limit?: number; readonly tableName?: "embedding_vector" | "chunk_embedding" },
  ): readonly VectorScoredMatch[]
  embedText(text: string, options?: OllamaEmbedOptions): Promise<OllamaEmbedResult>
  probeCapabilities(): Promise<{
    readonly backend: "sqlite-vec" | "float32-cosine"
    readonly ollamaReachable: boolean
    readonly degradedCapabilities: readonly string[]
  }>
}

export interface OptionalTreeSitterEngine {
  readonly name?: string
  readonly init?: () => Promise<void> | void
  readonly parse?: (sourceText: string, relPath?: string) => unknown
  readonly analyze?: CodeLanguageAnalyzer["analyze"]
}

export interface OptionalAstGrepEngine {
  readonly name?: string
  readonly parse?: (lang: string, sourceText: string) => unknown
  readonly analyze?: CodeLanguageAnalyzer["analyze"]
}

export interface DaemonCodeAnalyzerOptions {
  readonly preferNative?: boolean
  readonly loadTreeSitter?: () => Promise<OptionalTreeSitterEngine | null>
  readonly loadAstGrep?: () => Promise<OptionalAstGrepEngine | null>
  readonly fallbackAnalyzer?: CodeLanguageAnalyzer
}

export interface DaemonAnalyzerResolution {
  readonly analyzer: CodeLanguageAnalyzer
  readonly activeTier: AnalyzerTier
  readonly loadedEngines: readonly string[]
  readonly degradedCapabilities: readonly string[]
}

let cachedDefaultSqliteInit: DaemonSqliteInitResult | null = null

function defaultProbeSqliteVersion(): string | null {
  try {
    const db = new Database(":memory:")
    try {
      const row = db.query("SELECT sqlite_version() AS v").get() as { v?: string } | null
      return typeof row?.v === "string" ? row.v : null
    } finally {
      db.close()
    }
  } catch {
    return null
  }
}

export function initDaemonSqlite(options?: DaemonSqliteInitOptions): DaemonSqliteInitResult {
  const isDefaultCall = options === undefined
  if (isDefaultCall && cachedDefaultSqliteInit !== null) return cachedDefaultSqliteInit

  const platform = options?.platform ?? process.platform
  const existsCheck = options?.existsCheck ?? existsSync
  const setCustomSqlite = options?.setCustomSqlite ?? ((dylibPath: string) => Database.setCustomSQLite(dylibPath))
  const probeVersion = options?.probeVersion ?? defaultProbeSqliteVersion

  const explicitPath = options?.customSqlitePath
  const wantsCustom = explicitPath !== null && (explicitPath !== undefined || platform === "darwin")
  const targetPath = explicitPath !== undefined ? explicitPath : platform === "darwin" ? HOMEBREW_SQLITE_DYLIB : null

  let result: DaemonSqliteInitResult
  if (!wantsCustom || !targetPath) {
    result = {
      platform,
      customSqliteRequested: false,
      customSqliteLoaded: false,
      customSqlitePath: null,
      sqliteVersion: options?.probeVersion ? options.probeVersion() : null,
      degradedCapabilities: platform === "darwin" ? [DEGRADED_SQLITE_VEC] : [],
      reason: platform === "darwin" ? "custom sqlite disabled" : "system sqlite platform default",
    }
  } else if (!existsCheck(targetPath)) {
    result = {
      platform,
      customSqliteRequested: true,
      customSqliteLoaded: false,
      customSqlitePath: targetPath,
      sqliteVersion: null,
      degradedCapabilities: ["custom_sqlite_unavailable", DEGRADED_SQLITE_VEC],
      reason: `custom sqlite library not found at ${targetPath}`,
    }
  } else {
    try {
      setCustomSqlite(targetPath)
      result = {
        platform,
        customSqliteRequested: true,
        customSqliteLoaded: true,
        customSqlitePath: targetPath,
        sqliteVersion: probeVersion(),
        degradedCapabilities: [],
      }
    } catch (err) {
      result = {
        platform,
        customSqliteRequested: true,
        customSqliteLoaded: false,
        customSqlitePath: targetPath,
        sqliteVersion: null,
        degradedCapabilities: ["custom_sqlite_init_failed", DEGRADED_SQLITE_VEC],
        reason: err instanceof Error ? err.message : String(err),
      }
    }
  }

  if (isDefaultCall) cachedDefaultSqliteInit = result
  return result
}

export function deterministicLocalEmbedding(text: string, dims = 32): Float32Array {
  const safeDims = Math.max(4, Math.floor(dims))
  const vec = new Float32Array(safeDims)
  const tokens = text.toLowerCase().match(/[a-z0-9_]+/g) ?? []
  for (const tok of tokens) {
    let h = 2166136261
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    vec[Math.abs(h) % safeDims] += 1
  }
  let normSq = 0
  for (let i = 0; i < safeDims; i++) normSq += vec[i]! * vec[i]!
  const norm = Math.sqrt(normSq)
  if (norm > 0) {
    for (let i = 0; i < safeDims; i++) vec[i] = vec[i]! / norm
  }
  return vec
}

export function encodeFloat32Vector(vec: Float32Array): Uint8Array {
  const out = new Uint8Array(vec.length * 4)
  const view = new DataView(out.buffer)
  for (let i = 0; i < vec.length; i++) {
    view.setFloat32(i * 4, vec[i]!, true)
  }
  return out
}

export function decodeFloat32Vector(blob: Uint8Array, expectedDims?: number): Float32Array {
  if (expectedDims && blob.byteLength === expectedDims) {
    // Support int8-quantized blobs (1 byte per dim) alongside raw Float32Array blobs.
    const out = new Float32Array(expectedDims)
    const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)
    for (let i = 0; i < expectedDims; i++) out[i] = view.getInt8(i) / 127
    return out
  }
  const dims = Math.floor(blob.byteLength / 4)
  const out = new Float32Array(dims)
  const view = new DataView(blob.buffer, blob.byteOffset, dims * 4)
  for (let i = 0; i < dims; i++) {
    out[i] = view.getFloat32(i * 4, true)
  }
  return out
}

export function cosineSimilarityFloat32(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    const va = a[i]!
    const vb = b[i]!
    if (!Number.isFinite(va) || !Number.isFinite(vb)) return 0
    dot += va * vb
    normA += va * va
    normB += vb * vb
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  if (!(denom > 0) || !Number.isFinite(denom)) return 0
  const sim = dot / denom
  return Number.isFinite(sim) ? sim : 0
}

export async function probeOllamaEmbedding(
  text: string,
  options: OllamaEmbedOptions = {},
): Promise<OllamaEmbedResult> {
  const endpoint = options.endpoint ?? DEFAULT_OLLAMA_ENDPOINT
  const model = options.model ?? DEFAULT_OLLAMA_MODEL
  const timeoutMs = Math.max(25, options.timeoutMs ?? DEFAULT_OLLAMA_TIMEOUT_MS)
  const fetchImpl = options.fetchImpl ?? fetch

  try {
    const resp = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, prompt: text, input: text }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!resp.ok) {
      return {
        ok: false,
        vector: null,
        model,
        degradedCapabilities: [DEGRADED_EMBEDDINGS_OFFLINE],
        error: `ollama HTTP ${resp.status}`,
      }
    }
    const payload = (await resp.json()) as { embedding?: unknown; embeddings?: unknown }
    const rawVec = Array.isArray(payload.embedding)
      ? payload.embedding
      : Array.isArray(payload.embeddings) && Array.isArray(payload.embeddings[0])
        ? payload.embeddings[0]
        : null
    if (!rawVec || rawVec.length === 0 || rawVec.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
      return {
        ok: false,
        vector: null,
        model,
        degradedCapabilities: [DEGRADED_EMBEDDINGS_OFFLINE],
        error: "ollama response missing numeric embedding vector",
      }
    }
    return { ok: true, vector: Float32Array.from(rawVec as number[]), model, degradedCapabilities: [] }
  } catch (err) {
    return {
      ok: false,
      vector: null,
      model,
      degradedCapabilities: [DEGRADED_EMBEDDINGS_OFFLINE],
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export function createDaemonVectorEngine(options: DaemonVectorEngineOptions = {}): DaemonVectorEngine {
  const degraded = new Set<string>(options.sqliteInit?.degradedCapabilities ?? [])
  let sqliteVecLoaded = false

  const extPath = options.sqliteVecExtensionPath ?? null
  const extensionAllowed = options.sqliteInit ? options.sqliteInit.customSqliteLoaded || options.sqliteInit.platform !== "darwin" : false
  if (extPath && options.db && extensionAllowed && existsSync(extPath)) {
    try {
      const loader = options.loadExtension ?? ((db: Database, p: string) => db.loadExtension(p))
      loader(options.db, extPath)
      sqliteVecLoaded = true
      degraded.delete(DEGRADED_SQLITE_VEC)
    } catch {
      degraded.add(DEGRADED_SQLITE_VEC)
    }
  } else {
    degraded.add(DEGRADED_SQLITE_VEC)
  }

  const backend: "sqlite-vec" | "float32-cosine" = sqliteVecLoaded ? "sqlite-vec" : "float32-cosine"
  const baseDegraded = [...degraded]

  const scoreCandidates = (
    queryVec: Float32Array,
    candidates: readonly VectorCandidate[],
    limit = 12,
  ): readonly VectorScoredMatch[] => {
    const cap = Math.max(1, Math.floor(limit))
    return candidates
      .map((c) => ({
        uri: c.uri,
        score: Number(cosineSimilarityFloat32(queryVec, c.vector).toFixed(6)),
        ...(c.modelId ? { modelId: c.modelId } : {}),
      }))
      .sort((a, b) => b.score - a.score || a.uri.localeCompare(b.uri))
      .slice(0, cap)
  }

  const scoreEmbeddingTable: DaemonVectorEngine["scoreEmbeddingTable"] = (db, queryVec, opts = {}) => {
    const limit = Math.max(1, Math.floor(opts.limit ?? 12))
    const tableOrder: readonly ("embedding_vector" | "chunk_embedding")[] = opts.tableName
      ? [opts.tableName]
      : ["embedding_vector", "chunk_embedding"]
    const activeTable = tableOrder.find((t) =>
      Boolean(db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1").get(t)),
    )
    if (!activeTable) return []

    const rows = opts.modelId
      ? (db
          .query(`SELECT uri, model_id, dims, vec_blob FROM ${activeTable} WHERE model_id = ?`)
          .all(opts.modelId) as Array<{ uri: string; model_id: string; dims: number; vec_blob: Uint8Array }>)
      : (db
          .query(`SELECT uri, model_id, dims, vec_blob FROM ${activeTable}`)
          .all() as Array<{ uri: string; model_id: string; dims: number; vec_blob: Uint8Array }>)

    const candidates: VectorCandidate[] = rows
      .filter((r) => r.vec_blob && r.vec_blob.byteLength > 0)
      .map((r) => ({
        uri: r.uri,
        modelId: r.model_id,
        vector: decodeFloat32Vector(r.vec_blob, r.dims),
      }))
    return scoreCandidates(queryVec, candidates, limit)
  }

  const embedText: DaemonVectorEngine["embedText"] = (text, embedOpts = {}) =>
    probeOllamaEmbedding(text, {
      endpoint: embedOpts.endpoint ?? options.ollamaEndpoint ?? DEFAULT_OLLAMA_ENDPOINT,
      model: embedOpts.model ?? options.ollamaModel ?? DEFAULT_OLLAMA_MODEL,
      timeoutMs: embedOpts.timeoutMs ?? options.ollamaTimeoutMs ?? DEFAULT_OLLAMA_TIMEOUT_MS,
      fetchImpl: embedOpts.fetchImpl ?? options.fetchImpl,
    })

  const probeCapabilities: DaemonVectorEngine["probeCapabilities"] = async () => {
    const probe = await embedText("healthcheck")
    const combined = new Set<string>([...baseDegraded, ...probe.degradedCapabilities])
    return {
      backend,
      ollamaReachable: probe.ok,
      degradedCapabilities: [...combined],
    }
  }

  return {
    backend,
    sqliteVecLoaded,
    degradedCapabilities: baseDegraded,
    encodeVector: encodeFloat32Vector,
    decodeVector: decodeFloat32Vector,
    cosineSimilarity: cosineSimilarityFloat32,
    scoreCandidates,
    scoreEmbeddingTable,
    embedText,
    probeCapabilities,
  }
}

async function tryDynamicImport(specifier: string): Promise<Record<string, unknown> | null> {
  try {
    const loaded = (await import(specifier)) as Record<string, unknown> | null
    return loaded && typeof loaded === "object" ? loaded : null
  } catch {
    return null
  }
}

async function defaultLoadTreeSitter(): Promise<OptionalTreeSitterEngine | null> {
  const pkg = ["web", "tree", "sitter"].join("-")
  const mod = await tryDynamicImport(pkg)
  if (!mod) return null
  const parserClass = (mod.Parser ?? mod.default) as { init?: () => Promise<void> } | undefined
  if (!parserClass || typeof parserClass.init !== "function") return null
  try {
    await parserClass.init()
    return { name: pkg, init: () => parserClass.init!() }
  } catch {
    return null
  }
}

async function defaultLoadAstGrep(): Promise<OptionalAstGrepEngine | null> {
  const pkg = ["@ast-grep", "napi"].join("/")
  const mod = await tryDynamicImport(pkg)
  if (!mod || typeof mod.parse !== "function") return null
  const langEnum =
    mod.Lang && typeof mod.Lang === "object" && !Array.isArray(mod.Lang)
      ? (mod.Lang as Record<string, unknown>)
      : null
  const resolveLang = (lang: string): unknown => {
    if (!langEnum) return lang
    const key = lang === "tsx" ? "Tsx" : lang === "javascript" ? "JavaScript" : lang === "typescript" ? "TypeScript" : lang
    return key in langEnum ? langEnum[key] : lang
  }
  return {
    name: pkg,
    parse: (lang: string, sourceText: string) =>
      (mod.parse as (l: unknown, s: string) => unknown)(resolveLang(lang), sourceText),
  }
}

export async function createDaemonCodeAnalyzer(
  options: DaemonCodeAnalyzerOptions = {},
): Promise<DaemonAnalyzerResolution> {
  const fallback = options.fallbackAnalyzer ?? createTsBunAnalyzer()
  if (options.preferNative === false) {
    return {
      analyzer: fallback,
      activeTier: "tier0_bun",
      loadedEngines: ["tier0-bun-transpiler"],
      degradedCapabilities: [DEGRADED_TIER1_TREE_SITTER, DEGRADED_TIER2_AST_GREP],
    }
  }

  const loadTs = options.loadTreeSitter ?? defaultLoadTreeSitter
  const loadSg = options.loadAstGrep ?? defaultLoadAstGrep
  const [treeSitter, astGrep] = await Promise.all([
    loadTs().catch(() => null),
    loadSg().catch(() => null),
  ])

  const degraded: string[] = []
  const loadedEngines: string[] = ["tier0-bun-transpiler"]
  if (treeSitter) loadedEngines.push(treeSitter.name ?? "web-tree-sitter")
  else degraded.push(DEGRADED_TIER1_TREE_SITTER)

  if (astGrep) loadedEngines.push(astGrep.name ?? "@ast-grep/napi")
  else degraded.push(DEGRADED_TIER2_AST_GREP)

  if (!treeSitter && !astGrep) {
    return {
      analyzer: fallback,
      activeTier: "tier0_bun",
      loadedEngines,
      degradedCapabilities: degraded,
    }
  }

  const activeTier: AnalyzerTier = astGrep ? "tier2_semantic" : "tier1_cst"
  const analyzerId = astGrep ? "tier2-ast-grep-daemon" : "tier1-tree-sitter-daemon"

  const analyzer: CodeLanguageAnalyzer = {
    id: analyzerId,
    tier: activeTier,
    supportedExtensions: fallback.supportedExtensions,
    supports(relPath: string): boolean {
      return fallback.supports(relPath)
    },
    analyze(relPath: string, sourceText: string, context?: AnalyzeFileContext): AnalyzedFileResult {
      if (astGrep?.analyze) {
        try {
          return astGrep.analyze(relPath, sourceText, context)
        } catch {
          // Fall back cleanly to lower tier when native analyze fails.
        }
      }
      if (treeSitter?.analyze) {
        try {
          return treeSitter.analyze(relPath, sourceText, context)
        } catch {
          // Fall back cleanly to Tier-0 extraction when WASM grammar fails.
        }
      }
      let nativeSucceeded = false
      let resolvedTier: AnalyzerTier = activeTier
      let resolvedId = analyzerId
      if (astGrep?.parse) {
        try {
          const lang = relPath.endsWith(".tsx") ? "tsx" : relPath.endsWith(".js") ? "javascript" : "typescript"
          astGrep.parse(lang, sourceText)
          nativeSucceeded = true
          resolvedTier = "tier2_semantic"
          resolvedId = "tier2-ast-grep-daemon"
        } catch {
          // Non-fatal parse probe error; try Tier-1 or preserve Tier-0 baseline identity.
        }
      }
      if (!nativeSucceeded && treeSitter?.parse) {
        try {
          treeSitter.parse(sourceText, relPath)
          nativeSucceeded = true
          resolvedTier = "tier1_cst"
          resolvedId = "tier1-tree-sitter-daemon"
        } catch {
          // Non-fatal parse probe error; preserve Tier-0 baseline identity.
        }
      }
      const base = fallback.analyze(relPath, sourceText, context)
      return nativeSucceeded ? { ...base, analyzerId: resolvedId, tier: resolvedTier } : base
    },
  }

  return { analyzer, activeTier, loadedEngines, degradedCapabilities: degraded }
}
