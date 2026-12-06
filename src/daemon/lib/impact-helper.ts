import type { Database } from "bun:sqlite"
import path from "node:path"
import { sanitizeHumanText } from "../../core/index.ts"
import {
  closeReadOnlyControlPlane,
  openReadOnlyControlPlane,
  queryBlobParseCacheBatch,
  queryEcosystemEdges,
  queryLivingArtifacts,
  queryModuleHierarchy,
  queryWorktreeFileEntries,
} from "../../store/readonly.ts"

export interface EngineAModuleContractDetail {
  readonly contracts: string[]
  readonly entrypoints: string[]
  readonly testTargets: string[]
}

export interface EngineAConstraintDetail {
  readonly rel_path: string
  readonly family: string
  readonly verdict: string
  readonly summary: string
}

export interface EngineACrossModuleCallerDetail {
  readonly from_module: string
  readonly to_module: string
  readonly edge_kind: string
}

export interface EngineAContradictionWarning {
  readonly rel_path: string
  readonly verdict: string
  readonly summary: string
}

export interface EngineAImpactDetails {
  readonly contractsByModuleId: Map<string, EngineAModuleContractDetail>
  readonly constraints: EngineAConstraintDetail[]
  readonly crossModuleCallers: EngineACrossModuleCallerDetail[]
  readonly contradictionWarnings: EngineAContradictionWarning[]
}

function safeParseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    // intentional: malformed JSON array falls back to empty array on impact detail extraction
    return []
  }
}

export function collectEngineAImpactDetailsFromDb(
  db: Database,
  projectId: string,
  targetPaths: readonly string[],
  affectedModuleIds: ReadonlySet<string>,
  affectedRootPaths: readonly string[],
): EngineAImpactDetails {
  const modules = queryModuleHierarchy(db, projectId)
  const moduleById = new Map(modules.map((m) => [m.module_id, m]))
  const fileEntries = queryWorktreeFileEntries(db, { projectId, limit: 400 })
  const relevantEntries = fileEntries.filter(
    (e) =>
      (e.module_id && affectedModuleIds.has(e.module_id)) ||
      targetPaths.includes(e.rel_path),
  )
  const blobCache =
    relevantEntries.length > 0
      ? queryBlobParseCacheBatch(
          db,
          relevantEntries.map((e) => ({ blob_sha: e.blob_sha, extractor_version: e.extractor_version })),
        )
      : new Map()

  const tokensByMod = new Map<string, Set<string>>()
  const testTargetsByMod = new Map<string, Set<string>>()
  for (const entry of relevantEntries) {
    if (!entry.module_id) continue
    const parsed = blobCache.get(`${entry.blob_sha}:${entry.extractor_version}`)
    if (!parsed) continue
    const cSet = tokensByMod.get(entry.module_id) ?? new Set<string>()
    for (const tok of safeParseStringArray(parsed.contract_tokens_json).slice(0, 6)) cSet.add(tok)
    for (const exp of safeParseStringArray(parsed.exports_json).slice(0, 4)) cSet.add(exp)
    tokensByMod.set(entry.module_id, cSet)

    const tSet = testTargetsByMod.get(entry.module_id) ?? new Set<string>()
    for (const tt of safeParseStringArray(parsed.test_targets_json).slice(0, 4)) tSet.add(tt)
    testTargetsByMod.set(entry.module_id, tSet)
  }

  const contractsByModuleId = new Map<string, EngineAModuleContractDetail>()
  for (const m of modules) {
    const entrypoints = safeParseStringArray(m.entrypoints_json).slice(0, 4)
    const contracts = [...(tokensByMod.get(m.module_id) ?? new Set<string>())].slice(0, 6)
    const testTargets = [...(testTargetsByMod.get(m.module_id) ?? new Set<string>())].slice(0, 4)
    contractsByModuleId.set(m.module_id, { contracts, entrypoints, testTargets })
  }

  const artifacts = queryLivingArtifacts(db, { projectId })
  const isScopedOrRootDoc = (relPath: string, owningModuleId: string | null): boolean => {
    if (owningModuleId && affectedModuleIds.has(owningModuleId)) return true
    const dir = path.posix.dirname(relPath.replaceAll("\\", "/"))
    if (dir === "." || dir === "docs/agents") return true
    return (
      targetPaths.some((tp) => tp.startsWith(`${dir}/`)) ||
      affectedRootPaths.some((rp) => rp !== "." && (rp.startsWith(dir) || dir.startsWith(rp)))
    )
  }

  const constraints: EngineAConstraintDetail[] = artifacts
    .filter(
      (a) =>
        (a.artifact_family === "constitution" || a.artifact_family === "domain_vocabulary") &&
        a.lifecycle_status !== "archived" &&
        isScopedOrRootDoc(a.rel_path, a.owning_module_id),
    )
    .slice(0, 6)
    .map((a) => ({
      rel_path: a.rel_path,
      family: a.artifact_family,
      verdict: a.fact_verdict,
      summary: sanitizeHumanText(a.title || a.rel_path).slice(0, 90),
    }))

  const contradictionWarnings: EngineAContradictionWarning[] = artifacts
    .filter((a) => a.fact_verdict === "CONTRADICTS_CODE")
    .sort((a, b) => {
      const aOwned = a.owning_module_id && affectedModuleIds.has(a.owning_module_id) ? 1 : 0
      const bOwned = b.owning_module_id && affectedModuleIds.has(b.owning_module_id) ? 1 : 0
      return bOwned - aOwned
    })
    .slice(0, 5)
    .map((a) => ({
      rel_path: a.rel_path,
      verdict: a.fact_verdict,
      summary: sanitizeHumanText(a.title || a.artifact_subtype).slice(0, 80),
    }))

  const edges = queryEcosystemEdges(db, { projectId })
  const seenEdges = new Set<string>()
  const crossModuleCallers: EngineACrossModuleCallerDetail[] = []
  for (const e of edges) {
    if (e.edge_kind !== "imports" && e.edge_kind !== "contract_ref") continue
    if (!affectedModuleIds.has(e.src_id) && !affectedModuleIds.has(e.dst_id)) continue
    const fromMod = moduleById.get(e.src_id)?.root_path ?? e.src_id
    const toMod = moduleById.get(e.dst_id)?.root_path ?? e.dst_id
    const key = `${fromMod}->${toMod}:${e.edge_kind}`
    if (seenEdges.has(key)) continue
    seenEdges.add(key)
    crossModuleCallers.push({ from_module: fromMod, to_module: toMod, edge_kind: e.edge_kind })
    if (crossModuleCallers.length >= 8) break
  }

  return { contractsByModuleId, constraints, crossModuleCallers, contradictionWarnings }
}

export function collectEngineAImpactDetails(
  dbPath: string,
  projectId: string,
  targetPaths: readonly string[],
  affectedModuleIds: ReadonlySet<string>,
  affectedRootPaths: readonly string[],
): EngineAImpactDetails {
  const roDb = openReadOnlyControlPlane(dbPath)
  if (!roDb) {
    return {
      contractsByModuleId: new Map(),
      constraints: [],
      crossModuleCallers: [],
      contradictionWarnings: [],
    }
  }
  try {
    return collectEngineAImpactDetailsFromDb(roDb, projectId, targetPaths, affectedModuleIds, affectedRootPaths)
  } finally {
    closeReadOnlyControlPlane(roDb)
  }
}
