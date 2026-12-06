import type { Database } from "bun:sqlite"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  checkpointAndClose,
  fetchPendingMemoryChunks,
  markMemoryChunksEmbedded,
  openVectorPalaceStore,
  quantizeNormalizedVectorInt8,
  requeueMismatchedEmbedModel,
  resolveHivemindHome,
  resolveVectorDbPath,
} from "../../store/index.ts"
import { collectProjectMemoryChunks, enqueueProjectMemoryChunks } from "./memory-chunks.ts"

import {
  EMBEDDER_DIM,
  FALLBACK_EMBEDDER_ID,
  LOCAL_DENSE_EMBEDDER_ID,
  createLocalDenseFallbackEmbedder,
  createOfflineFallbackEmbedder,
  normalizeL2Vector,
  vectorizeLocalDense384,
  type LocalEmbedder,
} from "./local-dense-embedder.ts"

export {
  EMBEDDER_DIM,
  FALLBACK_EMBEDDER_ID,
  LOCAL_DENSE_EMBEDDER_ID,
  collectProjectMemoryChunks,
  createLocalDenseFallbackEmbedder,
  createOfflineFallbackEmbedder,
  enqueueProjectMemoryChunks,
  normalizeL2Vector,
  vectorizeLocalDense384,
  type LocalEmbedder,
}

export const DEFAULT_ONNX_MODEL_ID = "onnx:all-MiniLM-L6-v2-int8"
export const DEFAULT_ONNX_HF_REPO = "Xenova/all-MiniLM-L6-v2"
export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434"
export const DEFAULT_OLLAMA_MODEL = "all-minilm"

export type EmbedderPreference = "auto" | "onnx" | "ollama" | "none"

export interface CreateLocalEmbedderOptions {
  readonly mode?: EmbedderPreference
  readonly homeDir?: string
  readonly modelsDir?: string
  readonly runtimeDir?: string
  readonly ollamaUrl?: string
  readonly ollamaModel?: string
  readonly wasmPaths?: string
  readonly allowWasmFallback?: boolean
  readonly fetchImpl?: typeof fetch
  readonly customEmbedder?: LocalEmbedder
}

export interface PrefetchOnnxModelOptions {
  readonly repo?: string
  readonly homeDir?: string
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

export interface PrefetchOnnxModelResult {
  readonly ok: boolean
  readonly modelsDir: string
  readonly cached: boolean
  readonly files: readonly string[]
  readonly error?: string
}

export interface ProcessPendingEmbeddingsOptions {
  readonly wingProjectId?: string
  readonly batchSize?: number
  readonly yieldMs?: number
  readonly skipRequeue?: boolean
  readonly runSerialWrite?: <T>(fn: () => T | Promise<T>) => Promise<T>
}

export interface ProcessPendingEmbeddingsResult {
  readonly embedderId: string
  readonly available: boolean
  readonly processed: number
  readonly embedded: number
  readonly failed: number
  readonly durationMs: number
}

interface OrtTensorLike {
  readonly data: Float32Array | BigInt64Array | Int32Array | number[]
  readonly dims: readonly number[]
}

interface OrtSessionLike {
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensorLike>>
}

interface OrtModuleLike {
  readonly env?: {
    wasm?: {
      numThreads?: number
      wasmPaths?: string
    }
  }
  readonly Tensor: new (type: string, data: BigInt64Array | Float32Array, dims: readonly number[]) => unknown
  readonly InferenceSession: {
    create(pathOrBuffer: string | Uint8Array, options?: Record<string, unknown>): Promise<OrtSessionLike>
  }
}

interface TokenizerEncodingLike {
  readonly ids: readonly number[]
  readonly attention_mask?: readonly number[]
  readonly type_ids?: readonly number[]
}

interface TokenizerLike {
  encode(text: string): Promise<TokenizerEncodingLike> | TokenizerEncodingLike
}

interface TokenizersModuleLike {
  readonly Tokenizer: new (tokenizerJson: unknown, tokenizerConfig?: unknown) => TokenizerLike
}

const daemonVectorDbs = new WeakMap<Database, Database>()
const embedderCacheResetListeners = new Set<() => void>()

export function registerEmbedderCacheReset(listener: () => void): () => void {
  embedderCacheResetListeners.add(listener)
  return () => {
    embedderCacheResetListeners.delete(listener)
  }
}

export function invalidateCachedEmbedders(): void {
  for (const listener of embedderCacheResetListeners) {
    try {
      listener()
    } catch {
      // intentional: cache reset listeners must never throw during embedder invalidation
    }
  }
}

export interface VectorChunkCounts {
  readonly total_chunks: number
  readonly with_vec: number
  readonly dominant_model: string | null
}

export function readVectorChunkCounts(vecDb: Database | null): VectorChunkCounts {
  if (!vecDb) return { total_chunks: 0, with_vec: 0, dominant_model: null }
  try {
    const agg = vecDb
      .query(
        "SELECT COUNT(*) AS total_chunks, SUM(CASE WHEN vec IS NOT NULL THEN 1 ELSE 0 END) AS with_vec FROM memory_chunk",
      )
      .get() as { total_chunks?: number; with_vec?: number } | null
    const modelRow = vecDb
      .query(
        "SELECT embed_model FROM memory_chunk WHERE vec IS NOT NULL AND embed_model IS NOT NULL GROUP BY embed_model ORDER BY COUNT(*) DESC LIMIT 1",
      )
      .get() as { embed_model?: string | null } | null
    return {
      total_chunks: Number(agg?.total_chunks ?? 0),
      with_vec: Number(agg?.with_vec ?? 0),
      dominant_model: modelRow?.embed_model ?? null,
    }
  } catch {
    // intentional: missing/uninitialized vector table reports zero chunks cleanly
    return { total_chunks: 0, with_vec: 0, dominant_model: null }
  }
}

export function hasCachedOnnxModelArtifacts(homeDir?: string, modelsDirOverride?: string): boolean {
  const modelsDir = resolveModelsCacheDir(homeDir, modelsDirOverride)
  return findCachedOnnxArtifacts(modelsDir) !== null
}

export function getOrOpenDaemonVectorDb(cpDb: Database, homeDir?: string): Database {
  const existing = daemonVectorDbs.get(cpDb)
  if (existing) return existing
  const filename = cpDb.filename
  const dbPath =
    filename === ":memory:"
      ? ":memory:"
      : filename && filename.trim().length > 0
        ? resolveVectorDbPath(filename)
        : path.join(resolveHivemindHome(homeDir), "vectors.sqlite")
  const vecDb = openVectorPalaceStore({ dbPath, homeDir })
  daemonVectorDbs.set(cpDb, vecDb)
  return vecDb
}

export function closeDaemonVectorDb(cpDb: Database): void {
  const vecDb = daemonVectorDbs.get(cpDb)
  if (!vecDb) return
  daemonVectorDbs.delete(cpDb)
  try {
    checkpointAndClose(vecDb)
  } catch {
    // intentional: ensure vector DB handle closes cleanly on daemon shutdown
    try {
      vecDb.close(false)
    } catch {
      // intentional: handle may already be closed
    }
  }
}

export function resolveModelsCacheDir(homeDir?: string, modelsDirOverride?: string): string {
  if (modelsDirOverride?.trim()) return path.resolve(modelsDirOverride.trim())
  return path.join(resolveHivemindHome(homeDir), "models", "Xenova--all-MiniLM-L6-v2")
}

function parseEmbedderPreference(override?: EmbedderPreference): EmbedderPreference {
  const raw = (override ?? process.env.HIVEMIND_EMBEDDER ?? "auto").trim().toLowerCase()
  if (raw === "onnx" || raw === "ollama" || raw === "none" || raw === "auto") return raw
  return "auto"
}

function resolveOptionalPackageEntry(pkgName: string, runtimeDir?: string): string | null {
  const req = createRequire(import.meta.url)
  try {
    return req.resolve(pkgName)
  } catch {
    // intentional: check optional ~/.hivemind/runtime fallback if not in local node_modules
  }
  if (runtimeDir && existsSync(runtimeDir)) {
    const runtimePkgJson = path.join(runtimeDir, "package.json")
    try {
      const rtReq = createRequire(existsSync(runtimePkgJson) ? runtimePkgJson : path.join(runtimeDir, "index.js"))
      return rtReq.resolve(pkgName)
    } catch {
      // intentional: optional runtime package not installed under ~/.hivemind/runtime
    }
  }
  return null
}

async function loadOptionalModule<T>(pkgName: string, runtimeDir?: string): Promise<T | null> {
  const resolved = resolveOptionalPackageEntry(pkgName, runtimeDir)
  if (!resolved) return null
  try {
    const mod = (await import(pathToFileURL(resolved).href)) as T
    return mod
  } catch {
    // intentional: optional native/WASM package unavailable in this runtime
    return null
  }
}

function findCachedOnnxArtifacts(modelsDir: string): { readonly modelPath: string; readonly tokenizerPath: string; readonly tokenizerConfigPath: string | null } | null {
  const modelCandidates = [
    path.join(modelsDir, "model_quantized.onnx"),
    path.join(modelsDir, "onnx", "model_quantized.onnx"),
  ]
  const modelPath = modelCandidates.find((p) => existsSync(p))
  const tokenizerPath = path.join(modelsDir, "tokenizer.json")
  if (!modelPath || !existsSync(tokenizerPath)) return null
  const cfgPath = path.join(modelsDir, "tokenizer_config.json")
  return {
    modelPath,
    tokenizerPath,
    tokenizerConfigPath: existsSync(cfgPath) ? cfgPath : null,
  }
}

function meanPoolAndNormalize(
  hiddenState: OrtTensorLike,
  attentionMask: readonly number[],
  seqLen: number,
): Float32Array {
  const dims = hiddenState.dims
  const hiddenDim = dims.length >= 3 ? dims[2]! : EMBEDDER_DIM
  const out = new Float32Array(Math.min(hiddenDim, EMBEDDER_DIM))
  const data = hiddenState.data
  let maskSum = 0

  for (let t = 0; t < seqLen; t += 1) {
    const mask = attentionMask[t] ?? 0
    if (mask <= 0) continue
    maskSum += mask
    const base = t * hiddenDim
    for (let d = 0; d < out.length; d += 1) {
      out[d] = out[d]! + Number(data[base + d] ?? 0) * mask
    }
  }

  const denom = maskSum > 0 ? maskSum : 1
  for (let d = 0; d < out.length; d += 1) {
    out[d] = out[d]! / denom
  }
  return normalizeL2Vector(out, EMBEDDER_DIM)
}

async function tryCreateOnnxEmbedder(options: CreateLocalEmbedderOptions): Promise<LocalEmbedder | null> {
  const modelsDir = resolveModelsCacheDir(options.homeDir, options.modelsDir)
  const cached = findCachedOnnxArtifacts(modelsDir)
  if (!cached) return null

  const runtimeDir = options.runtimeDir ?? path.join(resolveHivemindHome(options.homeDir), "runtime")
  const tokenizersMod = await loadOptionalModule<TokenizersModuleLike>("@huggingface/tokenizers", runtimeDir)
  if (!tokenizersMod?.Tokenizer) return null

  let ortMod = await loadOptionalModule<OrtModuleLike>("onnxruntime-node", runtimeDir)
  let executionProvider: "cpu" | "wasm" = "cpu"

  if (!ortMod && options.allowWasmFallback && options.wasmPaths && existsSync(options.wasmPaths)) {
    ortMod = await loadOptionalModule<OrtModuleLike>("onnxruntime-web", runtimeDir)
    if (ortMod) {
      executionProvider = "wasm"
      if (ortMod.env?.wasm) {
        ortMod.env.wasm.numThreads = 1
        ortMod.env.wasm.wasmPaths = options.wasmPaths.endsWith("/") ? options.wasmPaths : `${options.wasmPaths}/`
      }
    }
  }
  if (!ortMod?.InferenceSession || !ortMod?.Tensor) return null

  try {
    const tokenizerJson = JSON.parse(readFileSync(cached.tokenizerPath, "utf8")) as unknown
    const tokenizerConfig = cached.tokenizerConfigPath
      ? (JSON.parse(readFileSync(cached.tokenizerConfigPath, "utf8")) as unknown)
      : undefined
    const tokenizer = new tokenizersMod.Tokenizer(tokenizerJson, tokenizerConfig)
    // Mandatory CPU execution provider (never coreml)
    const session = await ortMod.InferenceSession.create(cached.modelPath, {
      executionProviders: [executionProvider],
    })
    const TensorCtor = ortMod.Tensor

    return {
      id: DEFAULT_ONNX_MODEL_ID,
      dim: EMBEDDER_DIM,
      available: true,
      async embedBatch(texts: readonly string[]): Promise<readonly Float32Array[]> {
        const results: Float32Array[] = []
        // Sequential 1x encoding avoids attention-tensor RSS spikes (RF-SUB-12)
        for (const rawText of texts) {
          const text = rawText.trim() || " "
          const encoded = await tokenizer.encode(text)
          const seqLen = Math.min(256, Math.max(1, encoded.ids.length))
          const inputIds = new BigInt64Array(seqLen)
          const attentionMask = new BigInt64Array(seqLen)
          const tokenTypeIds = new BigInt64Array(seqLen)
          const maskArr: number[] = []
          for (let i = 0; i < seqLen; i += 1) {
            inputIds[i] = BigInt(encoded.ids[i] ?? 0)
            const m = encoded.attention_mask?.[i] ?? 1
            attentionMask[i] = BigInt(m)
            maskArr.push(m)
            tokenTypeIds[i] = BigInt(encoded.type_ids?.[i] ?? 0)
          }
          const outputs = await session.run({
            input_ids: new TensorCtor("int64", inputIds, [1, seqLen]),
            attention_mask: new TensorCtor("int64", attentionMask, [1, seqLen]),
            token_type_ids: new TensorCtor("int64", tokenTypeIds, [1, seqLen]),
          })
          const firstOut = outputs.last_hidden_state ?? Object.values(outputs)[0]
          if (!firstOut) {
            results.push(new Float32Array(EMBEDDER_DIM))
          } else {
            results.push(meanPoolAndNormalize(firstOut, maskArr, seqLen))
          }
        }
        return results
      },
    }
  } catch {
    // intentional: degrade cleanly to Tier 1B/Tier 2 if ONNX runtime or model load fails
    return null
  }
}

async function tryCreateOllamaEmbedder(options: CreateLocalEmbedderOptions, explicit: boolean): Promise<LocalEmbedder | null> {
  const baseUrl = (options.ollamaUrl ?? process.env.HIVEMIND_OLLAMA_URL ?? DEFAULT_OLLAMA_URL).replace(/\/+$/, "")
  const model = (options.ollamaModel ?? process.env.HIVEMIND_OLLAMA_MODEL ?? DEFAULT_OLLAMA_MODEL).trim() || DEFAULT_OLLAMA_MODEL
  const fetchFn = options.fetchImpl ?? fetch

  if (!explicit && !process.env.HIVEMIND_OLLAMA_URL && !options.ollamaUrl) {
    return null
  }

  try {
    const probe = await fetchFn(`${baseUrl}/api/tags`, {
      method: "GET",
      signal: AbortSignal.timeout(300),
    })
    if (!probe.ok) return null
  } catch {
    // intentional: offline or unstarted Ollama degrades cleanly to Tier-2 fallback
    return null
  }

  return {
    id: `ollama:${model}`,
    dim: EMBEDDER_DIM,
    available: true,
    async embedBatch(texts: readonly string[]): Promise<readonly Float32Array[]> {
      if (texts.length === 0) return []
      const res = await fetchFn(`${baseUrl}/api/embed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, input: [...texts] }),
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) {
        throw new Error(`Ollama /api/embed failed with HTTP ${res.status}`)
      }
      const data = (await res.json()) as { embeddings?: number[][] }
      const rawList = Array.isArray(data.embeddings) ? data.embeddings : []
      return texts.map((_, idx) => {
        const arr = rawList[idx]
        if (!Array.isArray(arr) || arr.length === 0) return new Float32Array(EMBEDDER_DIM)
        return normalizeL2Vector(Float32Array.from(arr), EMBEDDER_DIM)
      })
    },
  }
}

export async function createLocalEmbedder(options: CreateLocalEmbedderOptions = {}): Promise<LocalEmbedder> {
  if (options.customEmbedder) return options.customEmbedder

  const mode = parseEmbedderPreference(options.mode)
  if (mode === "none") {
    return createOfflineFallbackEmbedder()
  }

  if (mode === "auto" || mode === "onnx") {
    const onnx = await tryCreateOnnxEmbedder(options)
    if (onnx) return onnx
    if (mode === "onnx") {
      return createOfflineFallbackEmbedder()
    }
  }

  if (mode === "auto" || mode === "ollama") {
    const ollama = await tryCreateOllamaEmbedder(options, mode === "ollama")
    if (ollama) return ollama
  }

  return createLocalDenseFallbackEmbedder()
}

const HF_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const inflightPrefetches = new Map<string, Promise<PrefetchOnnxModelResult>>()
const inflightEmbedBatches = new WeakMap<Database, Promise<ProcessPendingEmbeddingsResult>>()

export function isValidOnnxHfRepo(repo: string): boolean {
  const trimmed = repo.trim()
  if (!HF_REPO_RE.test(trimmed)) return false
  return !trimmed.includes("..")
}

export async function prefetchOnnxModel(
  modelsDirOverride?: string,
  options: PrefetchOnnxModelOptions = {},
): Promise<PrefetchOnnxModelResult> {
  const modelsDir = resolveModelsCacheDir(options.homeDir, modelsDirOverride)
  const existing = findCachedOnnxArtifacts(modelsDir)
  if (existing) {
    return {
      ok: true,
      modelsDir,
      cached: true,
      files: [existing.modelPath, existing.tokenizerPath],
    }
  }

  const repo = options.repo?.trim() || DEFAULT_ONNX_HF_REPO
  if (!isValidOnnxHfRepo(repo)) {
    return {
      ok: false,
      modelsDir,
      cached: false,
      files: [],
      error: `Invalid HuggingFace repo identifier "${repo}"`,
    }
  }

  const dedupKey = `${modelsDir}\0${repo}`
  const existingInflight = !options.fetchImpl ? inflightPrefetches.get(dedupKey) : undefined
  if (existingInflight) return existingInflight

  const runPrefetch = async (): Promise<PrefetchOnnxModelResult> => {
    const fetchFn = options.fetchImpl ?? fetch
    const timeoutMs = Math.max(500, options.timeoutMs ?? 30_000)
    const artifacts: ReadonlyArray<{ readonly remote: string; readonly local: string }> = [
      { remote: "onnx/model_quantized.onnx", local: "model_quantized.onnx" },
      { remote: "tokenizer.json", local: "tokenizer.json" },
      { remote: "tokenizer_config.json", local: "tokenizer_config.json" },
      { remote: "config.json", local: "config.json" },
    ]

    mkdirSync(modelsDir, { recursive: true, mode: 0o700 })
    const writtenFiles: string[] = []

    try {
      for (const item of artifacts) {
        const dstPath = path.join(modelsDir, item.local)
        if (existsSync(dstPath)) {
          writtenFiles.push(dstPath)
          continue
        }
        const url = `https://huggingface.co/${repo}/resolve/main/${item.remote}`
        const res = await fetchFn(url, {
          method: "GET",
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (!res.ok) {
          return {
            ok: false,
            modelsDir,
            cached: false,
            files: writtenFiles,
            error: `HTTP ${res.status} fetching ${item.remote}`,
          }
        }
        const bytes = new Uint8Array(await res.arrayBuffer())
        const tmpPath = `${dstPath}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}`
        try {
          writeFileSync(tmpPath, bytes, { mode: 0o600 })
          renameSync(tmpPath, dstPath)
        } catch (err) {
          try {
            unlinkSync(tmpPath)
          } catch {
            // intentional: clean up failed atomic model write temp file
          }
          throw err
        }
        writtenFiles.push(dstPath)
      }
      return { ok: true, modelsDir, cached: false, files: writtenFiles }
    } catch (err) {
      return {
        ok: false,
        modelsDir,
        cached: false,
        files: writtenFiles,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  const promise = runPrefetch()
  if (!options.fetchImpl) {
    inflightPrefetches.set(dedupKey, promise)
    void promise.finally(() => {
      if (inflightPrefetches.get(dedupKey) === promise) inflightPrefetches.delete(dedupKey)
    })
  }
  return promise
}

async function runProcessPendingEmbeddingsBatchImpl(
  db: Database,
  vecDb: Database,
  embedder: LocalEmbedder,
  options: ProcessPendingEmbeddingsOptions = {},
): Promise<ProcessPendingEmbeddingsResult> {
  if (!embedder.available) {
    return {
      embedderId: embedder.id,
      available: false,
      processed: 0,
      embedded: 0,
      failed: 0,
      durationMs: 0,
    }
  }

  const runWrite = options.runSerialWrite ?? (<T>(fn: () => T | Promise<T>) => Promise.resolve(fn()))
  if (!options.skipRequeue) {
    await runWrite(() => {
      requeueMismatchedEmbedModel(vecDb, embedder.id)
    })
  }
  const batchSize = Math.max(1, Math.min(16, Math.trunc(options.batchSize ?? 8)))
  const yieldMs = Math.max(0, Math.trunc(options.yieldMs ?? 0))
  const pending = fetchPendingMemoryChunks(vecDb, {
    cpDb: db,
    wingProjectId: options.wingProjectId,
    limit: batchSize,
  })
  if (pending.length === 0) {
    return {
      embedderId: embedder.id,
      available: true,
      processed: 0,
      embedded: 0,
      failed: 0,
      durationMs: 0,
    }
  }

  const startedAt = performance.now()
  const updates: Array<Parameters<typeof markMemoryChunksEmbedded>[1][number]> = []
  let embedded = 0
  let failed = 0

  for (let i = 0; i < pending.length; i += 1) {
    const chunk = pending[i]!
    const itemStart = performance.now()
    try {
      const text = chunk.drawerText.trim() || `${chunk.entityKind} ${chunk.entityId}`
      const vecs = await embedder.embedBatch([text])
      const rawVec = vecs[0]
      if (!rawVec || rawVec.length !== embedder.dim) {
        failed += 1
        updates.push({
          chunkId: chunk.chunkId,
          contentFingerprint: chunk.contentFingerprint,
          embedStatus: "failed",
          embedModel: embedder.id,
          embedDurationMs: Math.max(0, Math.round(performance.now() - itemStart)),
        })
      } else {
        const normalized = normalizeL2Vector(rawVec, EMBEDDER_DIM)
        const q = quantizeNormalizedVectorInt8(normalized)
        embedded += 1
        updates.push({
          chunkId: chunk.chunkId,
          contentFingerprint: chunk.contentFingerprint,
          vec: q.bytes,
          scale: q.scale,
          embedStatus: "ready",
          embedModel: embedder.id,
          embeddedAt: Date.now(),
          embedDurationMs: Math.max(0, Math.round(performance.now() - itemStart)),
        })
      }
    } catch {
      // intentional: individual chunk embedding failure must not crash daemon cron worker
      failed += 1
      updates.push({
        chunkId: chunk.chunkId,
        contentFingerprint: chunk.contentFingerprint,
        embedStatus: "failed",
        embedModel: embedder.id,
        embedDurationMs: Math.max(0, Math.round(performance.now() - itemStart)),
      })
    }

    if (i + 1 < pending.length) {
      await new Promise<void>((resolve) => setTimeout(resolve, yieldMs))
    }
  }

  if (updates.length > 0) {
    await runWrite(() => {
      markMemoryChunksEmbedded(vecDb, updates)
    })
  }

  return {
    embedderId: embedder.id,
    available: true,
    processed: pending.length,
    embedded,
    failed,
    durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
  }
}

export function processPendingEmbeddingsBatch(
  db: Database,
  vecDb: Database,
  embedder: LocalEmbedder,
  options: ProcessPendingEmbeddingsOptions = {},
): Promise<ProcessPendingEmbeddingsResult> {
  const existing = inflightEmbedBatches.get(vecDb)
  if (existing) return existing
  const next = runProcessPendingEmbeddingsBatchImpl(db, vecDb, embedder, options)
  inflightEmbedBatches.set(vecDb, next)
  void next.finally(() => {
    if (inflightEmbedBatches.get(vecDb) === next) inflightEmbedBatches.delete(vecDb)
  })
  return next
}
