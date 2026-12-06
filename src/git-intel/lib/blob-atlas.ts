import type { Database } from "bun:sqlite"
import { existsSync, lstatSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  isExcludedNoisePath,
  normalizeRepoPath,
  type ModuleNodeRecord,
  type WorktreeRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  queryBlobParseCacheBatch,
  runImmediate,
  upsertBlobParseCacheBatch,
  upsertEcosystemEdgesBatch,
  upsertWorktreeFileEntriesBatch,
  type BlobParseCacheRecord,
  type EcosystemEdgeRecord,
  type WorktreeFileEntryRecord,
} from "../../store/index.ts"
import {
  DEFAULT_BLOB_EXTRACTOR_VERSION,
  createLexicalBlobExtractor,
  type BlobExtractor,
} from "./blob-extractors.ts"
import { classifyChangeSector } from "./commit-batch.ts"
import { resolveOwningModule } from "./module-scan.ts"

export type EcosystemEdgeInput = Omit<EcosystemEdgeRecord, "edge_id"> & { readonly edge_id?: string }

export interface ScanCodeAtlasOptions {
  readonly repoRoot: string
  readonly projectId: string
  readonly worktrees: readonly WorktreeRecord[]
  readonly modules: readonly ModuleNodeRecord[]
  readonly db?: Database
  readonly extractor?: BlobExtractor
  readonly nowMs?: number
  readonly persist?: boolean
}

export interface ScanCodeAtlasResult {
  readonly extractorVersion: string
  readonly cacheHits: number
  readonly cacheMisses: number
  readonly cacheRecords: readonly BlobParseCacheRecord[]
  readonly fileEntries: readonly WorktreeFileEntryRecord[]
  readonly edges: readonly EcosystemEdgeInput[]
  readonly headSymbols: ReadonlySet<string>
  readonly elapsedMs: number
}

interface RawWorktreeBlob {
  readonly worktreeId: string
  readonly worktreePath: string
  readonly relPath: string
  readonly blobSha: string
  readonly isDirty: 0 | 1
  readonly diskContent: string | null
}

const MAX_BLOB_BYTES = 524_288

function parseDirtyPaths(wtPath: string): Set<string> {
  const dirty = new Set<string>()
  const proc = Bun.spawnSync(["git", "status", "--porcelain=v1", "-z", "-uno"], {
    cwd: wtPath,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (proc.exitCode !== 0) return dirty
  const tokens = proc.stdout.toString("utf8").split("\0")
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i]
    if (!entry || entry.length < 4) continue
    const status = entry.slice(0, 2)
    const rel = normalizeRepoPath(entry.slice(3))
    if (rel) dirty.add(rel)
    if (status[0] === "R" || status[0] === "C") i += 1
  }
  return dirty
}

function listWorktreeBlobs(wt: WorktreeRecord): RawWorktreeBlob[] {
  if (!existsSync(wt.path)) return []
  const dirtyPaths = parseDirtyPaths(wt.path)
  const proc = Bun.spawnSync(["git", "ls-files", "-z", "--stage"], {
    cwd: wt.path,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (proc.exitCode !== 0) return []
  const out: RawWorktreeBlob[] = []
  const seen = new Set<string>()
  for (const rawLine of proc.stdout.toString("utf8").split("\0")) {
    if (!rawLine) continue
    const tabIdx = rawLine.indexOf("\t")
    if (tabIdx < 0) continue
    const metaParts = rawLine.slice(0, tabIdx).trim().split(/\s+/)
    const relPath = normalizeRepoPath(rawLine.slice(tabIdx + 1))
    if (!relPath || seen.has(relPath) || isExcludedNoisePath(relPath)) continue
    seen.add(relPath)
    let blobSha = (metaParts[1] ?? "").toLowerCase()
    let isDirty: 0 | 1 = 0
    let diskContent: string | null = null
    if (dirtyPaths.has(relPath)) {
      try {
        const abs = path.join(wt.path, relPath)
        const st = lstatSync(abs)
        if (st.isFile() && st.size <= MAX_BLOB_BYTES) {
          const buf = readFileSync(abs)
          if (!buf.includes(0)) {
            diskContent = buf.toString("utf8")
            blobSha = `dirty_${sha256Hex(diskContent).slice(0, 34)}`
            isDirty = 1
          }
        }
      } catch {
        // intentional: deleted dirty file keeps stage blob SHA
      }
    }
    if (!blobSha) continue
    out.push({ worktreeId: wt.worktree_id, worktreePath: wt.path, relPath, blobSha, isDirty, diskContent })
  }
  return out
}

function readBlobText(raw: RawWorktreeBlob): string {
  if (raw.diskContent !== null) return raw.diskContent
  const abs = path.join(raw.worktreePath, raw.relPath)
  try {
    const st = lstatSync(abs)
    if (!st.isFile() || st.size > MAX_BLOB_BYTES) return ""
    const buf = readFileSync(abs)
    return buf.includes(0) ? "" : buf.toString("utf8")
  } catch {
    // intentional: fall back to git cat-file blob only when working tree file is absent
  }
  if (/^[0-9a-f]{40}$/.test(raw.blobSha)) {
    const cat = Bun.spawnSync(["git", "cat-file", "blob", raw.blobSha], {
      cwd: raw.worktreePath,
      stdout: "pipe",
      stderr: "pipe",
    })
    if (cat.exitCode === 0 && cat.stdout.byteLength <= MAX_BLOB_BYTES && !cat.stdout.includes(0)) {
      return cat.stdout.toString("utf8")
    }
  }
  return ""
}

function resolveImportTargetModule(
  specifier: string,
  fromRelPath: string,
  modules: readonly ModuleNodeRecord[],
): ModuleNodeRecord | null {
  const clean = specifier.trim()
  if (!clean) return null
  if (clean.startsWith("./") || clean.startsWith("../")) {
    const joined = normalizeRepoPath(path.posix.join(path.posix.dirname(fromRelPath), clean))
    return resolveOwningModule(joined, modules)
  }
  const direct = modules.find(
    (m) => m.root_path !== "." && (clean === m.name || clean.startsWith(`${m.name}/`) || clean === m.root_path || clean.startsWith(`${m.root_path}/`)),
  )
  if (direct) return direct
  const slashNorm = clean.replace(/::/g, "/").replace(/\./g, "/")
  return modules.find((m) => m.root_path !== "." && (slashNorm === m.root_path || slashNorm.startsWith(`${m.root_path}/`))) ?? null
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    // intentional: malformed cached JSON falls back to empty array
    return []
  }
}

export function scanCodeAtlas(options: ScanCodeAtlasOptions): ScanCodeAtlasResult {
  const t0 = performance.now()
  const now = options.nowMs ?? Date.now()
  const extractor = options.extractor ?? createLexicalBlobExtractor(DEFAULT_BLOB_EXTRACTOR_VERSION)
  const extractorVersion = extractor.version
  const { projectId, worktrees, modules, db } = options

  const rawBlobs: RawWorktreeBlob[] = []
  for (const wt of worktrees) rawBlobs.push(...listWorktreeBlobs(wt))

  const uniqueKeys = new Map<string, { blob_sha: string; extractor_version: string }>()
  for (const b of rawBlobs) {
    uniqueKeys.set(`${b.blobSha}:${extractorVersion}`, { blob_sha: b.blobSha, extractor_version: extractorVersion })
  }

  const cacheMap = db ? queryBlobParseCacheBatch(db, [...uniqueKeys.values()]) : new Map<string, BlobParseCacheRecord>()
  const existingFirstSeen = new Map<string, number>()
  const existingEdgeValidFrom = new Map<string, number>()
  if (db) {
    for (const wt of worktrees) {
      const rows = db
        .query("SELECT rel_path, first_observed_at FROM worktree_file_entry WHERE worktree_id = ?")
        .all(wt.worktree_id) as Array<{ rel_path: string; first_observed_at: number }>
      for (const r of rows) existingFirstSeen.set(`${wt.worktree_id}\0${r.rel_path}`, r.first_observed_at)
    }
    const edgeRows = db
      .query(
        "SELECT src_id, dst_id, edge_kind, valid_from FROM ecosystem_edge WHERE src_project_id = ? AND dst_project_id = ? AND valid_to IS NULL AND edge_kind IN ('imports', 'contract_ref', 'test_covers')",
      )
      .all(projectId, projectId) as Array<{ src_id: string; dst_id: string; edge_kind: string; valid_from: number }>
    for (const e of edgeRows) existingEdgeValidFrom.set(`${e.src_id}\0${e.dst_id}\0${e.edge_kind}`, e.valid_from)
  }

  let cacheHits = 0
  let cacheMisses = 0
  const missRecords: BlobParseCacheRecord[] = []
  const parsedByKey = new Map<string, BlobParseCacheRecord>(cacheMap)
  const parsedThisRun = new Set<string>()

  for (const raw of rawBlobs) {
    const key = `${raw.blobSha}:${extractorVersion}`
    if (cacheMap.has(key)) {
      cacheHits += 1
      continue
    }
    if (parsedThisRun.has(key)) {
      continue
    }
    parsedThisRun.add(key)
    cacheMisses += 1
    const parseStart = performance.now()
    const content = readBlobText(raw)
    const extracted = extractor.extract({ relPath: raw.relPath, content })
    const rec: BlobParseCacheRecord = {
      blob_sha: raw.blobSha,
      extractor_version: extractorVersion,
      language: extracted.language,
      exports_json: JSON.stringify(extracted.exports),
      imports_json: JSON.stringify(extracted.imports),
      contract_tokens_json: JSON.stringify(extracted.contractTokens),
      test_targets_json: JSON.stringify(extracted.testTargets),
      loc_approx: extracted.locApprox,
      indexed_at: now,
      parse_duration_ms: Math.max(0, Math.round(performance.now() - parseStart)),
    }
    parsedByKey.set(key, rec)
    missRecords.push(rec)
  }

  const fileEntries: WorktreeFileEntryRecord[] = []
  const headSymbols = new Set<string>()
  const contractOwners = new Map<string, Set<string>>()
  const edgeAcc = new Map<string, { srcId: string; dstId: string; kind: "imports" | "contract_ref" | "test_covers"; weight: number; evidence: string }>()

  const addEdge = (srcId: string, dstId: string, kind: "imports" | "contract_ref" | "test_covers", evidence: string) => {
    const k = `${srcId}\0${dstId}\0${kind}`
    const existing = edgeAcc.get(k)
    if (existing) existing.weight += 1
    else edgeAcc.set(k, { srcId, dstId, kind, weight: 1, evidence })
  }

  const primaryWtId = worktrees[0]?.worktree_id
  for (const raw of rawBlobs) {
    const mod = resolveOwningModule(raw.relPath, modules)
    const firstObserved = existingFirstSeen.get(`${raw.worktreeId}\0${raw.relPath}`) ?? now
    const sector = classifyChangeSector(raw.relPath)
    fileEntries.push({
      worktree_id: raw.worktreeId,
      rel_path: raw.relPath,
      project_id: projectId,
      blob_sha: raw.blobSha,
      extractor_version: extractorVersion,
      module_id: mod?.module_id ?? null,
      sector,
      is_dirty: raw.isDirty,
      first_observed_at: firstObserved,
      observed_at: now,
      valid_to: null,
      duration_ms: Math.max(0, now - firstObserved),
    })

    const cached = parsedByKey.get(`${raw.blobSha}:${extractorVersion}`)
    if (!cached) continue
    for (const sym of parseJsonStringArray(cached.exports_json)) headSymbols.add(sym)

    if (raw.worktreeId !== primaryWtId || !mod) continue
    for (const imp of parseJsonStringArray(cached.imports_json)) {
      const targetMod = resolveImportTargetModule(imp, raw.relPath, modules)
      if (!targetMod) continue
      if (sector === "test") addEdge(mod.module_id, targetMod.module_id, "test_covers", raw.relPath)
      else if (targetMod.module_id !== mod.module_id) addEdge(mod.module_id, targetMod.module_id, "imports", raw.relPath)
    }
    for (const token of parseJsonStringArray(cached.contract_tokens_json)) {
      const set = contractOwners.get(token) ?? new Set<string>()
      set.add(mod.module_id)
      contractOwners.set(token, set)
    }
  }

  for (const [token, modSet] of contractOwners) {
    if (modSet.size < 2) continue
    const sorted = [...modSet].sort()
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        addEdge(sorted[i]!, sorted[j]!, "contract_ref", token)
      }
    }
  }

  const edges: EcosystemEdgeInput[] = [...edgeAcc.values()].map((item) => {
    const validFrom = existingEdgeValidFrom.get(`${item.srcId}\0${item.dstId}\0${item.kind}`) ?? now
    return {
      src_id: item.srcId,
      dst_id: item.dstId,
      src_kind: "module_node",
      dst_kind: "module_node",
      edge_kind: item.kind,
      src_project_id: projectId,
      dst_project_id: projectId,
      is_tunnel: 0,
      weight: item.weight,
      confidence: item.kind === "contract_ref" ? 0.85 : 0.95,
      evidence_ref: item.evidence,
      superseded_by_id: null,
      created_at: validFrom,
      updated_at: now,
      valid_from: validFrom,
      valid_to: null,
      duration_ms: Math.max(0, now - validFrom),
    }
  })

  if (db && options.persist !== false) {
    runImmediate(db, () => {
      upsertBlobParseCacheBatch(db, missRecords)
      upsertWorktreeFileEntriesBatch(db, fileEntries)
      for (const wt of worktrees) {
        const activePaths = new Set(fileEntries.filter((e) => e.worktree_id === wt.worktree_id).map((e) => e.rel_path))
        const dbPaths = db
          .query("SELECT rel_path FROM worktree_file_entry WHERE worktree_id = ? AND valid_to IS NULL")
          .all(wt.worktree_id) as Array<{ rel_path: string }>
        const retireStmt = db.prepare("UPDATE worktree_file_entry SET valid_to = ? WHERE worktree_id = ? AND rel_path = ?")
        try {
          for (const row of dbPaths) {
            if (!activePaths.has(row.rel_path)) retireStmt.run(now, wt.worktree_id, row.rel_path)
          }
        } finally {
          retireStmt.finalize()
        }
      }
      upsertEcosystemEdgesBatch(db, edges)
    })
  }

  return {
    extractorVersion,
    cacheHits,
    cacheMisses,
    cacheRecords: missRecords,
    fileEntries,
    edges,
    headSymbols,
    elapsedMs: performance.now() - t0,
  }
}
