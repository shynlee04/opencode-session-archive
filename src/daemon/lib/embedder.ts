import type { Database } from "bun:sqlite"
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  type LivingArtifactRecord,
  type ModuleNodeRecord,
  type PalaceHall,
  type LearnedPatternRecord,
  type RetrospectiveNoteRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  checkpointAndClose,
  enqueueMemoryChunks,
  fetchPendingMemoryChunks,
  markMemoryChunksEmbedded,
  openVectorPalaceStore,
  quantizeNormalizedVectorInt8,
  queryHandoffBundles,
  queryLivingArtifacts,
  queryModuleHierarchy,
  queryTaskDispatchesIndexed,
  queryTurnAnchorsIndexed,
  queryWorkflowLoopTree,
  queryWorkstreamsByProject,
  resolveHivemindHome,
  resolveVectorDbPath,
  upsertE4FtsEntriesBatch,
  type E4FtsEntityKind,
  type MemoryChunkEnqueueInput,
} from "../../store/index.ts"

export const EMBEDDER_DIM = 384
export const DEFAULT_ONNX_MODEL_ID = "onnx:all-MiniLM-L6-v2-int8"
export const FALLBACK_EMBEDDER_ID = "fallback:trigram-sparse"
export const DEFAULT_ONNX_HF_REPO = "Xenova/all-MiniLM-L6-v2"
export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434"
export const DEFAULT_OLLAMA_MODEL = "all-minilm"

export type EmbedderPreference = "auto" | "onnx" | "ollama" | "none"

export interface LocalEmbedder {
  readonly id: string
  readonly dim: number
  readonly available: boolean
  embedBatch(texts: readonly string[]): Promise<readonly Float32Array[]>
}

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

export function normalizeL2Vector(raw: Float32Array, targetDim = EMBEDDER_DIM): Float32Array {
  const out = new Float32Array(targetDim)
  const copyLen = Math.min(raw.length, targetDim)
  let normSq = 0
  for (let i = 0; i < copyLen; i += 1) {
    const val = raw[i]!
    const finite = Number.isFinite(val) ? val : 0
    out[i] = finite
    normSq += finite * finite
  }
  const norm = Math.sqrt(normSq)
  if (norm > 0) {
    for (let i = 0; i < targetDim; i += 1) {
      out[i] = out[i]! / norm
    }
  }
  return out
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

export function createOfflineFallbackEmbedder(): LocalEmbedder {
  return {
    id: FALLBACK_EMBEDDER_ID,
    dim: EMBEDDER_DIM,
    available: false,
    async embedBatch(texts: readonly string[]): Promise<readonly Float32Array[]> {
      return texts.map(() => new Float32Array(EMBEDDER_DIM))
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

  return createOfflineFallbackEmbedder()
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
      const tmpPath = `${dstPath}.tmp-${process.pid}-${Date.now()}`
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

function safeJoinArray(rawJson: string): string {
  try {
    const parsed = JSON.parse(rawJson)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string").join(" ") : ""
  } catch {
    // intentional: malformed JSON array falls back to empty drawer text
    return ""
  }
}

export function collectProjectMemoryChunks(db: Database, projectId: string): MemoryChunkEnqueueInput[] {
  const chunks: MemoryChunkEnqueueInput[] = []
  const ftsEntries: Array<{
    readonly entityId: string
    readonly entityKind: E4FtsEntityKind
    readonly projectId: string
    readonly title: string
    readonly body: string
    readonly paths: string
  }> = []

  const modules = queryModuleHierarchy(db, projectId, false) as ModuleNodeRecord[]
  const rootRoomId = modules.find((m) => m.root_path === ".")?.module_id ?? modules[0]?.module_id ?? projectId

  for (const mod of modules) {
    const text = `Module ${mod.name} (${mod.kind}/${mod.language_primary}) ${mod.root_path} ${safeJoinArray(mod.entrypoints_json)} ${safeJoinArray(mod.test_commands_json)}`.trim()
    chunks.push({
      wingProjectId: projectId,
      roomId: mod.module_id,
      hall: "code_contracts",
      entityKind: "module_node",
      entityId: mod.module_id,
      chunkSeq: 0,
      drawerText: text,
      contentFingerprint: sha256Hex(text),
      stalenessVerdict: "VALID",
      conflictState: "NONE",
    })
  }

  const artifacts = queryLivingArtifacts(db, { projectId, limit: 250 }) as LivingArtifactRecord[]
  for (const art of artifacts) {
    const hall: PalaceHall = art.artifact_family === "domain_vocabulary" ? "glossary_terms" : "living_artifacts"
    const text = `${art.title} [${art.artifact_family}/${art.artifact_subtype}] ${art.rel_path} (${art.fact_verdict})`.trim()
    chunks.push({
      wingProjectId: projectId,
      roomId: art.owning_module_id ?? art.workstream_id ?? rootRoomId,
      hall,
      entityKind: "living_artifact",
      entityId: art.artifact_id,
      chunkSeq: 0,
      drawerText: text,
      contentFingerprint: sha256Hex(`${art.content_sha256}\0${art.title}\0${art.fact_verdict}`),
      stalenessVerdict: art.staleness_verdict,
      conflictState: art.conflict_state,
      validFrom: art.created_at,
      validTo: art.lifecycle_status === "superseded" || art.lifecycle_status === "archived" ? art.updated_at : null,
    })
  }

  const workstreams = queryWorkstreamsByProject(db, { projectId, limit: 100 })
  for (const ws of workstreams) {
    const text = `Workstream ${ws.title} (${ws.slug}) stage=${ws.current_stage} status=${ws.status} ${ws.external_ref ?? ""}`.trim()
    chunks.push({
      wingProjectId: projectId,
      roomId: ws.workstream_id,
      hall: "loops_gates",
      entityKind: "workstream",
      entityId: ws.workstream_id,
      chunkSeq: 0,
      drawerText: text,
      contentFingerprint: sha256Hex(text),
      stalenessVerdict: ws.staleness_verdict,
      conflictState: ws.conflict_state,
      validFrom: ws.started_at,
      validTo: ws.status === "superseded" ? ws.updated_at : null,
    })
  }

  const loops = queryWorkflowLoopTree(db, { projectId, limit: 150 })
  for (const loop of loops) {
    const text = `Loop ${loop.loop_kind} (${loop.orchestration_pattern}) ${loop.intent_class} stage=${loop.stage} gate=${loop.exit_gate_status} ${loop.next_continuation_target ?? ""}`.trim()
    chunks.push({
      wingProjectId: projectId,
      roomId: loop.workstream_id ?? rootRoomId,
      hall: "loops_gates",
      entityKind: "workflow_loop",
      entityId: loop.workflow_loop_id,
      chunkSeq: 0,
      drawerText: text,
      contentFingerprint: sha256Hex(text),
      stalenessVerdict: loop.staleness_verdict,
      conflictState: loop.conflict_state,
      validFrom: loop.started_at,
      validTo: null,
    })
  }

  const turns = queryTurnAnchorsIndexed(db, { projectId, limit: 200 })
  for (const turn of turns) {
    const rejected = safeJoinArray(turn.rejected_claims_json)
    const text = `Turn ${turn.turn_seq} (${turn.pivot_kind}/${turn.intent_class}): ${turn.intent_summary} ${rejected} ${turn.assistant_outcome_summary}`.trim()
    chunks.push({
      wingProjectId: projectId,
      roomId: turn.workflow_loop_id ?? turn.run_id,
      hall: "turns_intents",
      entityKind: "turn_anchor",
      entityId: turn.turn_id,
      chunkSeq: 0,
      drawerText: text,
      contentFingerprint: sha256Hex(text),
      validFrom: turn.started_at,
      validTo: null,
    })
  }

  const dispatches = queryTaskDispatchesIndexed(db, { projectId, limit: 200 })
  for (const td of dispatches) {
    const scopes = safeJoinArray(td.scope_paths_json)
    const text = `${td.role}: ${td.task_title} — ${td.task_prompt_anchor} [${td.verified_outcome}] ${scopes}`.trim()
    chunks.push({
      wingProjectId: projectId,
      roomId: td.workflow_loop_id ?? td.parent_run_id,
      hall: "deliverables",
      entityKind: "task_dispatch",
      entityId: td.dispatch_id,
      chunkSeq: 0,
      drawerText: text,
      contentFingerprint: sha256Hex(text),
      validFrom: td.started_at,
      validTo: null,
    })
  }

  const handoffs = queryHandoffBundles(db, { projectId, limit: 100 })
  for (const hb of handoffs) {
    const text = `Handoff ${hb.stage_from}->${hb.stage_to} (${hb.trigger_signal}) ${hb.manifest_path}`.trim()
    chunks.push({
      wingProjectId: projectId,
      roomId: hb.workstream_id,
      hall: "deliverables",
      entityKind: "handoff_bundle",
      entityId: hb.handoff_id,
      chunkSeq: 0,
      drawerText: text,
      contentFingerprint: sha256Hex(text),
      validFrom: hb.created_at,
      validTo: null,
    })
  }

  const commits = db
    .query("SELECT batch_id, commit_sha, summary, trailers_json, paths_json, workstream_id, primary_module_id, committed_at, is_reachable FROM commit_batch WHERE project_id = ? ORDER BY committed_at DESC LIMIT 100")
    .all(projectId) as Array<{
    batch_id: string
    commit_sha: string
    summary: string
    trailers_json: string
    paths_json: string
    workstream_id: string | null
    primary_module_id: string | null
    committed_at: number
    is_reachable: number
  }>
  for (const cb of commits) {
    const text = `${cb.commit_sha.slice(0, 12)} ${cb.summary} ${cb.trailers_json} ${safeJoinArray(cb.paths_json)}`.trim()
    chunks.push({
      wingProjectId: projectId,
      roomId: cb.primary_module_id ?? cb.workstream_id ?? rootRoomId,
      hall: "commits_trailers",
      entityKind: "commit_batch",
      entityId: cb.batch_id,
      chunkSeq: 0,
      drawerText: text,
      contentFingerprint: sha256Hex(text),
      stalenessVerdict: cb.is_reachable === 1 ? "VALID" : "SUPERSEDED",
      validFrom: cb.committed_at,
      validTo: cb.is_reachable === 1 ? null : cb.committed_at,
    })
  }

  const patterns = db
    .query("SELECT * FROM learned_pattern WHERE project_id = ? ORDER BY last_seen_at DESC LIMIT 100")
    .all(projectId) as Array<LearnedPatternRecord & { valid_from?: number; valid_to?: number | null }>
  for (const pat of patterns) {
    const text = `${pat.category}: ${pat.symptom} | ${pat.root_cause} | ${pat.fix_rule}`.trim()
    chunks.push({
      wingProjectId: projectId,
      roomId: pat.module_id ?? rootRoomId,
      hall: "decisions_patterns",
      entityKind: "learned_pattern",
      entityId: pat.pattern_id,
      chunkSeq: 0,
      drawerText: text,
      contentFingerprint: sha256Hex(text),
      stalenessVerdict: pat.valid_to != null ? "SUPERSEDED" : "VALID",
      validFrom: pat.valid_from ?? pat.last_seen_at,
      validTo: pat.valid_to ?? null,
    })
    ftsEntries.push({
      entityId: pat.pattern_id,
      entityKind: "learned_pattern",
      projectId,
      title: `${pat.category}: ${pat.symptom}`,
      body: `${pat.root_cause} ${pat.fix_rule}`,
      paths: pat.trigger_glob,
    })
  }

  const notes = db
    .query("SELECT * FROM retrospective_note WHERE project_id = ? ORDER BY updated_at DESC LIMIT 100")
    .all(projectId) as Array<RetrospectiveNoteRecord & { valid_from?: number; valid_to?: number | null }>
  for (const note of notes) {
    const text = `${note.kind} (${note.category}): ${note.summary} ${note.target_ref} ${note.evidence_ref}`.trim()
    const isSuperseded = note.status === "superseded" || note.status === "obsolete" || note.valid_to != null
    chunks.push({
      wingProjectId: projectId,
      roomId: rootRoomId,
      hall: "decisions_patterns",
      entityKind: "retrospective_note",
      entityId: note.retro_id,
      chunkSeq: 0,
      drawerText: text,
      contentFingerprint: sha256Hex(text),
      stalenessVerdict: isSuperseded ? "SUPERSEDED" : "VALID",
      validFrom: note.valid_from ?? note.updated_at,
      validTo: note.valid_to ?? (isSuperseded ? note.updated_at : null),
    })
    ftsEntries.push({
      entityId: note.retro_id,
      entityKind: "retrospective_note",
      projectId,
      title: `${note.kind} (${note.category})`,
      body: `${note.summary} ${note.evidence_ref}`.trim(),
      paths: note.target_ref,
    })
  }

  if (ftsEntries.length > 0) {
    upsertE4FtsEntriesBatch(db, ftsEntries)
  }

  return chunks
}

export function enqueueProjectMemoryChunks(db: Database, vecDb: Database, projectId: string): number {
  const chunks = collectProjectMemoryChunks(db, projectId)
  if (chunks.length === 0) return 0
  const res = enqueueMemoryChunks(vecDb, chunks)
  return res.enqueued + res.updatedMetadata
}

export async function processPendingEmbeddingsBatch(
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

  const batchSize = Math.max(1, Math.min(8, Math.trunc(options.batchSize ?? 8)))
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
    markMemoryChunksEmbedded(vecDb, updates)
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
