import type { Database } from "bun:sqlite"
import {
  charTrigramSimilarity,
  fusePalaceHybridScores,
  mintEcosystemEdgeId,
  sanitizeHumanText,
  type ConflictVerdict,
  type DocFactVerdict,
  type MultiFactorStalenessVerdict,
  type PalaceHall,
  type PalaceRankCandidate,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import { DEFAULT_BLOB_EXTRACTOR_VERSION } from "../../git-intel/index.ts"
import {
  upsertEcosystemEdgesBatch,
  type EcosystemEdgeRecord,
} from "../../store/index.ts"
import {
  lookupFtsDrawersByEntity,
  lookupGraphNodesLiteFromDb,
  queryEcosystemEdges,
  searchFts5,
  searchVectorPalaceWithDrawers,
} from "../../store/readonly.ts"
import type { LocalEmbedder } from "./embedder.ts"
import { GENERIC_TUNNEL_SLUGS, isNoisyTunnelToken } from "./tunnels-noise.ts"

export const DEFAULT_TUNNEL_COSINE_THRESHOLD = 0.78

export interface MineTunnelsOptions {
  readonly projectId?: string
  readonly similarityThreshold?: number
  readonly maxStructuralTunnels?: number
  readonly maxSemanticTunnels?: number
  readonly nowMs?: number
}

export interface MineTunnelsResult {
  readonly structuralEdges: number
  readonly semanticEdges: number
  readonly totalTunnels: number
  readonly edges: readonly EcosystemEdgeRecord[]
}

interface TunnelEndpoint {
  readonly entityId: string
  readonly entityKind: string
  readonly projectId: string
  readonly roomId: string
}

interface CandidateTunnel {
  readonly src: TunnelEndpoint
  readonly dst: TunnelEndpoint
  readonly edgeKind: "tunnel_structural" | "tunnel_similar"
  readonly weight: number
  readonly confidence: number
  readonly evidenceRef: string
}

const GENERIC_SLUGS = GENERIC_TUNNEL_SLUGS

function safeParseStrings(rawJson: string): string[] {
  try {
    const parsed = JSON.parse(rawJson)
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
      : []
  } catch {
    // intentional: malformed JSON array yields zero tokens during tunnel mining
    return []
  }
}

function areDisjointLocations(a: TunnelEndpoint, b: TunnelEndpoint): boolean {
  if (a.entityId === b.entityId) return false
  if (a.projectId !== b.projectId) return true
  return a.roomId !== b.roomId
}

function canonicalizePair(a: TunnelEndpoint, b: TunnelEndpoint): [TunnelEndpoint, TunnelEndpoint] {
  return a.entityId.localeCompare(b.entityId) <= 0 ? [a, b] : [b, a]
}

function computeInt8Cosine(bytesA: Uint8Array, bytesB: Uint8Array): number {
  const len = bytesA.byteLength
  if (len === 0 || bytesB.byteLength !== len) return 0
  let dot = 0
  let sqA = 0
  let sqB = 0
  for (let i = 0; i < len; i += 1) {
    const a = (bytesA[i]! << 24) >> 24
    const b = (bytesB[i]! << 24) >> 24
    dot += a * b
    sqA += a * a
    sqB += b * b
  }
  const denom = Math.sqrt(sqA) * Math.sqrt(sqB)
  return denom > 0 ? dot / denom : 0
}

function addToBucket(map: Map<string, TunnelEndpoint[]>, key: string, ep: TunnelEndpoint): void {
  const cleanKey = key.trim().toLowerCase()
  if (!cleanKey || isNoisyTunnelToken(cleanKey)) return
  const arr = map.get(cleanKey) ?? []
  if (!arr.some((x) => x.entityId === ep.entityId && x.entityKind === ep.entityKind)) {
    arr.push(ep)
    map.set(cleanKey, arr)
  }
}

function collectStructuralCandidates(
  db: Database,
  scopedProjectId: string | undefined,
  maxStructural: number,
): CandidateTunnel[] {
  const projects = db
    .query("SELECT project_id, name FROM project")
    .all() as Array<{ project_id: string; name: string }>
  if (projects.length === 0) return []

  const contractBuckets = new Map<string, TunnelEndpoint[]>()
  const errorSigBuckets = new Map<string, TunnelEndpoint[]>()
  const slugBuckets = new Map<string, TunnelEndpoint[]>()
  const docRefBuckets = new Map<string, TunnelEndpoint[]>()

  // 1. Contract tokens per module across projects (strictly current extractor_version)
  const contractRows = db
    .query(
      `SELECT DISTINCT wfe.project_id, wfe.module_id, b.contract_tokens_json
       FROM worktree_file_entry wfe
       JOIN blob_parse_cache b ON b.blob_sha = wfe.blob_sha AND b.extractor_version = wfe.extractor_version
       WHERE wfe.valid_to IS NULL AND wfe.module_id IS NOT NULL AND b.extractor_version = ? AND b.contract_tokens_json != '[]'`,
    )
    .all(DEFAULT_BLOB_EXTRACTOR_VERSION) as Array<{ project_id: string; module_id: string; contract_tokens_json: string }>

  for (const row of contractRows) {
    const ep: TunnelEndpoint = {
      entityId: row.module_id,
      entityKind: "module_node",
      projectId: row.project_id,
      roomId: row.module_id,
    }
    for (const tok of safeParseStrings(row.contract_tokens_json)) {
      if (tok.length >= 4) addToBucket(contractBuckets, tok, ep)
    }
  }

  // 2. Shared error signatures from learned_pattern & verification_receipt
  const patternRows = db
    .query(
      "SELECT pattern_id, project_id, module_id, normalized_sig FROM learned_pattern WHERE valid_to IS NULL AND normalized_sig != ''",
    )
    .all() as Array<{ pattern_id: string; project_id: string; module_id: string | null; normalized_sig: string }>
  for (const pat of patternRows) {
    if (pat.normalized_sig.trim().length < 6) continue
    addToBucket(errorSigBuckets, pat.normalized_sig, {
      entityId: pat.pattern_id,
      entityKind: "learned_pattern",
      projectId: pat.project_id,
      roomId: pat.module_id ?? pat.project_id,
    })
  }

  const receiptRows = db
    .query(
      "SELECT receipt_id, project_id, module_id, error_sig_normalized FROM verification_receipt WHERE error_sig_normalized IS NOT NULL AND error_sig_normalized != '' ORDER BY completed_at DESC LIMIT 200",
    )
    .all() as Array<{ receipt_id: string; project_id: string; module_id: string | null; error_sig_normalized: string }>
  for (const rcpt of receiptRows) {
    if (rcpt.error_sig_normalized.trim().length < 8) continue
    addToBucket(errorSigBuckets, rcpt.error_sig_normalized, {
      entityId: rcpt.receipt_id,
      entityKind: "verification_receipt",
      projectId: rcpt.project_id,
      roomId: rcpt.module_id ?? rcpt.project_id,
    })
  }

  // 3. Shared non-generic room/workstream/module slugs across wings
  const workstreamRows = db
    .query("SELECT workstream_id, project_id, slug FROM workstream WHERE status != 'superseded'")
    .all() as Array<{ workstream_id: string; project_id: string; slug: string }>
  for (const ws of workstreamRows) {
    const slug = ws.slug.trim().toLowerCase()
    if (slug.length >= 4 && !GENERIC_SLUGS.has(slug)) {
      addToBucket(slugBuckets, slug, {
        entityId: ws.workstream_id,
        entityKind: "workstream",
        projectId: ws.project_id,
        roomId: ws.workstream_id,
      })
    }
  }

  const moduleRows = db
    .query("SELECT module_id, project_id, name, root_path FROM module_node WHERE valid_to IS NULL")
    .all() as Array<{ module_id: string; project_id: string; name: string; root_path: string }>
  for (const mod of moduleRows) {
    const cleanName = mod.name.trim().toLowerCase()
    if (cleanName.length >= 4 && !GENERIC_SLUGS.has(cleanName) && mod.root_path !== ".") {
      addToBucket(slugBuckets, cleanName, {
        entityId: mod.module_id,
        entityKind: "module_node",
        projectId: mod.project_id,
        roomId: mod.module_id,
      })
    }
  }

  // 4. Cross-repo citations & shared ADR/REQ/Ticket anchors
  const projectPrimaryRoom = new Map<string, string>()
  for (const mod of moduleRows) {
    if (!projectPrimaryRoom.has(mod.project_id) || mod.root_path === ".") {
      projectPrimaryRoom.set(mod.project_id, mod.module_id)
    }
  }
  const projectNameMatchers = projects
    .filter((p) => {
      const t = p.name.trim()
      return t.length >= 4 && !t.startsWith(".") && !GENERIC_SLUGS.has(t.toLowerCase()) && !isNoisyTunnelToken(t)
    })
    .map((p) => ({ projectId: p.project_id, nameLower: p.name.trim().toLowerCase(), roomId: projectPrimaryRoom.get(p.project_id) ?? p.project_id }))

  const specRefRe = /\b(?:ADR-\d+|REQ-[A-Z0-9-]+|SPEC-[A-Z0-9-]+|E\d{2,3}-\d{2})\b/gi
  const ftsRows = db
    .query("SELECT entity_id, entity_kind, project_id, title, body, paths FROM hivemind_fts LIMIT 600")
    .all() as Array<{
    entity_id: string
    entity_kind: string
    project_id: string
    title: string
    body: string
    paths: string
  }>

  const candidates: CandidateTunnel[] = []
  const seenKey = new Set<string>()
  const pushCandidate = (c: CandidateTunnel) => {
    if (candidates.length >= maxStructural) return
    if (scopedProjectId && c.src.projectId !== scopedProjectId && c.dst.projectId !== scopedProjectId) return
    if (!areDisjointLocations(c.src, c.dst)) return
    const [src, dst] = canonicalizePair(c.src, c.dst)
    const dedup = `${src.entityId}\0${dst.entityId}\0${c.edgeKind}`
    if (seenKey.has(dedup)) return
    seenKey.add(dedup)
    candidates.push({ ...c, src, dst })
  }

  for (const row of ftsRows) {
    if (isNoisyTunnelToken(row.paths) || isNoisyTunnelToken(row.title)) continue
    const combined = `${row.title} ${row.body} ${row.paths}`
    const lower = combined.toLowerCase()
    const ep: TunnelEndpoint = {
      entityId: row.entity_id,
      entityKind: row.entity_kind,
      projectId: row.project_id,
      roomId: projectPrimaryRoom.get(row.project_id) ?? row.project_id,
    }
    for (const refMatch of combined.match(specRefRe) ?? []) {
      addToBucket(docRefBuckets, refMatch, ep)
    }
    for (const target of projectNameMatchers) {
      if (target.projectId === row.project_id) continue
      if (lower.includes(target.nameLower) || lower.includes(target.projectId.toLowerCase())) {
        pushCandidate({
          src: ep,
          dst: {
            entityId: target.projectId,
            entityKind: "project",
            projectId: target.projectId,
            roomId: target.roomId,
          },
          edgeKind: "tunnel_structural",
          weight: 0.9,
          confidence: 0.95,
          evidenceRef: `cross_repo_ref:${target.nameLower}`,
        })
      }
    }
  }

  const emitBucketPairs = (
    buckets: Map<string, TunnelEndpoint[]>,
    prefix: string,
    weight: number,
    confidence: number,
    crossWingOnly: boolean,
  ) => {
    for (const [token, endpoints] of buckets) {
      if (endpoints.length < 2 || endpoints.length > 16) continue
      for (let i = 0; i < endpoints.length; i += 1) {
        for (let j = i + 1; j < endpoints.length; j += 1) {
          const a = endpoints[i]!
          const b = endpoints[j]!
          if (crossWingOnly && a.projectId === b.projectId) continue
          pushCandidate({
            src: a,
            dst: b,
            edgeKind: "tunnel_structural",
            weight,
            confidence,
            evidenceRef: `${prefix}:${token.slice(0, 80)}`,
          })
          if (candidates.length >= maxStructural) return
        }
      }
    }
  }

  emitBucketPairs(errorSigBuckets, "error_sig", 0.94, 0.92, false)
  emitBucketPairs(contractBuckets, "contract", 0.88, 0.9, false)
  emitBucketPairs(docRefBuckets, "artifact_ref", 0.86, 0.88, true)
  emitBucketPairs(slugBuckets, "slug", 0.75, 0.8, true)

  return candidates
}

function collectSemanticCandidates(
  vecDb: Database | null,
  scopedProjectId: string | undefined,
  threshold: number,
  maxSemantic: number,
): CandidateTunnel[] {
  if (!vecDb) return []
  const rows = vecDb
    .query(
      `SELECT chunk_id, wing_project_id, room_id, hall, entity_kind, entity_id, vec, scale, embed_model
       FROM memory_chunk
       WHERE embed_status = 'ready' AND vec IS NOT NULL AND valid_to IS NULL AND embed_model IS NOT NULL
       ORDER BY updated_at DESC
       LIMIT 400`,
    )
    .all() as Array<{
    chunk_id: string
    wing_project_id: string
    room_id: string
    hall: string
    entity_kind: string
    entity_id: string
    vec: Uint8Array
    scale: number
    embed_model: string
  }>
  if (rows.length < 2) return []

  const candidates: CandidateTunnel[] = []
  const seenKey = new Set<string>()

  for (let i = 0; i < rows.length; i += 1) {
    const a = rows[i]!
    if (!a.vec || a.vec.byteLength === 0 || !(a.scale > 0)) continue
    for (let j = i + 1; j < rows.length; j += 1) {
      const b = rows[j]!
      if (a.embed_model !== b.embed_model) continue
      if (!b.vec || b.vec.byteLength !== a.vec.byteLength || !(b.scale > 0)) continue
      if (scopedProjectId && a.wing_project_id !== scopedProjectId && b.wing_project_id !== scopedProjectId) continue
      const epA: TunnelEndpoint = {
        entityId: a.entity_id,
        entityKind: a.entity_kind,
        projectId: a.wing_project_id,
        roomId: a.room_id,
      }
      const epB: TunnelEndpoint = {
        entityId: b.entity_id,
        entityKind: b.entity_kind,
        projectId: b.wing_project_id,
        roomId: b.room_id,
      }
      if (!areDisjointLocations(epA, epB)) continue
      const cos = computeInt8Cosine(a.vec, b.vec)
      if (cos < threshold) continue

      const [src, dst] = canonicalizePair(epA, epB)
      const dedup = `${src.entityId}\0${dst.entityId}`
      if (seenKey.has(dedup)) continue
      seenKey.add(dedup)
      const rounded = Math.round(cos * 1000) / 1000
      candidates.push({
        src,
        dst,
        edgeKind: "tunnel_similar",
        weight: Math.min(1, rounded),
        confidence: Math.min(1, rounded),
        evidenceRef: `cosine:${rounded.toFixed(3)} (${a.hall}<->${b.hall})`,
      })
    }
  }

  candidates.sort((a, b) => b.weight - a.weight || a.src.entityId.localeCompare(b.src.entityId))
  return candidates.slice(0, maxSemantic)
}

export function mineDualMemoryTunnels(
  db: Database,
  vecDb: Database | null,
  options: MineTunnelsOptions = {},
): MineTunnelsResult {
  const now = options.nowMs ?? Date.now()
  const similarityThreshold = options.similarityThreshold ?? DEFAULT_TUNNEL_COSINE_THRESHOLD
  const maxStructural = Math.max(1, Math.trunc(options.maxStructuralTunnels ?? 120))
  const maxSemantic = Math.max(1, Math.trunc(options.maxSemanticTunnels ?? 120))

  const structural = collectStructuralCandidates(db, options.projectId, maxStructural)
  const semantic = collectSemanticCandidates(vecDb, options.projectId, similarityThreshold, maxSemantic)
  const combined = [...structural, ...semantic]

  const existingActive = options.projectId
    ? (db
        .query(
          "SELECT edge_id, src_id, dst_id, edge_kind, valid_from, created_at FROM ecosystem_edge WHERE is_tunnel = 1 AND valid_to IS NULL AND (src_project_id = ? OR dst_project_id = ?)",
        )
        .all(options.projectId, options.projectId) as Array<{
        edge_id: string
        src_id: string
        dst_id: string
        edge_kind: string
        valid_from: number
        created_at: number
      }>)
    : (db
        .query(
          "SELECT edge_id, src_id, dst_id, edge_kind, valid_from, created_at FROM ecosystem_edge WHERE is_tunnel = 1 AND valid_to IS NULL",
        )
        .all() as Array<{
        edge_id: string
        src_id: string
        dst_id: string
        edge_kind: string
        valid_from: number
        created_at: number
      }>)

  const existingMap = new Map<string, { edge_id: string; valid_from: number; created_at: number }>()
  for (const row of existingActive) {
    existingMap.set(`${row.src_id}\0${row.dst_id}\0${row.edge_kind}`, {
      edge_id: row.edge_id,
      valid_from: row.valid_from,
      created_at: row.created_at,
    })
  }

  const nextKeys = new Set(combined.map((c) => `${c.src.entityId}\0${c.dst.entityId}\0${c.edgeKind}`))
  const staleEdgeIds = existingActive
    .filter((row) => !nextKeys.has(`${row.src_id}\0${row.dst_id}\0${row.edge_kind}`))
    .map((row) => row.edge_id)
  if (staleEdgeIds.length > 0) {
    const expireStmt = db.prepare("UPDATE ecosystem_edge SET valid_to = ?, updated_at = ? WHERE edge_id = ?")
    try {
      for (const edgeId of staleEdgeIds) {
        expireStmt.run(now, now, edgeId)
      }
    } finally {
      expireStmt.finalize()
    }
  }

  if (combined.length === 0) {
    return { structuralEdges: 0, semanticEdges: 0, totalTunnels: 0, edges: [] }
  }

  const records: EcosystemEdgeRecord[] = combined.map((c) => {
    const key = `${c.src.entityId}\0${c.dst.entityId}\0${c.edgeKind}`
    const prev = existingMap.get(key)
    const validFrom = prev?.valid_from ?? now
    const createdAt = prev?.created_at ?? now
    return {
      edge_id: mintEcosystemEdgeId(sha256Hex(`${c.src.entityId}\0${c.dst.entityId}\0${c.edgeKind}\0${validFrom}`).slice(0, 12)),
      src_id: c.src.entityId,
      dst_id: c.dst.entityId,
      src_kind: c.src.entityKind,
      dst_kind: c.dst.entityKind,
      edge_kind: c.edgeKind,
      src_project_id: c.src.projectId,
      dst_project_id: c.dst.projectId,
      is_tunnel: 1,
      weight: c.weight,
      confidence: c.confidence,
      evidence_ref: c.evidenceRef,
      superseded_by_id: null,
      created_at: createdAt,
      updated_at: now,
      valid_from: validFrom,
      valid_to: null,
      duration_ms: Math.max(0, now - createdAt),
    }
  })

  upsertEcosystemEdgesBatch(db, records)

  return {
    structuralEdges: structural.length,
    semanticEdges: semantic.length,
    totalTunnels: records.length,
    edges: records,
  }
}

export interface HybridPalaceSearchInput {
  readonly query: string
  readonly activeWingProjectId?: string
  readonly explicitWingProjectId?: string
  readonly roomId?: string
  readonly hall?: PalaceHall
  readonly includeHistory?: boolean
  readonly limit: number
}

export interface HybridPalaceSearchResult {
  readonly query: string
  readonly mode: "hybrid_vector" | "tier2_offline_fallback"
  readonly embedder_id: string
  readonly embedder_available: boolean
  readonly relevance_gated: boolean
  readonly active_wing_project_id: string | null
  readonly wing_project_id: string | null
  readonly include_history: boolean
  readonly total_hits: number
  readonly hits: Array<Record<string, unknown>>
}

function entityKindToHall(entityKind: string): PalaceHall {
  switch (entityKind) {
    case "module_node":
      return "code_contracts"
    case "workstream":
    case "workflow_loop":
      return "loops_gates"
    case "turn_anchor":
    case "execution_run":
      return "turns_intents"
    case "task_dispatch":
    case "handoff_bundle":
      return "deliverables"
    case "commit_batch":
      return "commits_trailers"
    case "learned_pattern":
    case "retrospective_note":
    case "decision":
      return "decisions_patterns"
    default:
      return "living_artifacts"
  }
}

function hydrateCandidateMetadata(
  db: Database,
  entityKind: string,
  entityId: string,
): {
  readonly factVerdict?: DocFactVerdict | null
  readonly stalenessVerdict?: MultiFactorStalenessVerdict | null
  readonly conflictState?: ConflictVerdict | null
  readonly validTo?: number | null
  readonly roomId?: string
  readonly hall?: PalaceHall
} {
  if (entityKind === "living_artifact" || entityKind === "repo_doc") {
    const row = db
      .query(
        "SELECT fact_verdict, staleness_verdict, conflict_state, lifecycle_status, owning_module_id, workstream_id, artifact_family, updated_at FROM living_artifact WHERE artifact_id = ?",
      )
      .get(entityId) as {
      fact_verdict: DocFactVerdict
      staleness_verdict: MultiFactorStalenessVerdict
      conflict_state: ConflictVerdict
      lifecycle_status: string
      owning_module_id: string | null
      workstream_id: string | null
      artifact_family: string
      updated_at: number
    } | null
    if (row) {
      const isHist = row.lifecycle_status === "superseded" || row.lifecycle_status === "archived"
      return {
        factVerdict: row.fact_verdict,
        stalenessVerdict: row.staleness_verdict,
        conflictState: row.conflict_state,
        validTo: isHist ? row.updated_at : null,
        roomId: row.owning_module_id ?? row.workstream_id ?? undefined,
        hall: row.artifact_family === "domain_vocabulary" ? "glossary_terms" : "living_artifacts",
      }
    }
  } else if (entityKind === "workstream") {
    const row = db
      .query("SELECT staleness_verdict, conflict_state, status, updated_at FROM workstream WHERE workstream_id = ?")
      .get(entityId) as {
      staleness_verdict: MultiFactorStalenessVerdict
      conflict_state: ConflictVerdict
      status: string
      updated_at: number
    } | null
    if (row) {
      return {
        stalenessVerdict: row.staleness_verdict,
        conflictState: row.conflict_state,
        validTo: row.status === "superseded" ? row.updated_at : null,
        roomId: entityId,
        hall: "loops_gates",
      }
    }
  } else if (entityKind === "workflow_loop") {
    const row = db
      .query("SELECT staleness_verdict, conflict_state, workstream_id FROM workflow_loop WHERE workflow_loop_id = ?")
      .get(entityId) as {
      staleness_verdict: MultiFactorStalenessVerdict
      conflict_state: ConflictVerdict
      workstream_id: string | null
    } | null
    if (row) {
      return {
        stalenessVerdict: row.staleness_verdict,
        conflictState: row.conflict_state,
        roomId: row.workstream_id ?? undefined,
        hall: "loops_gates",
      }
    }
  } else if (entityKind === "learned_pattern") {
    const row = db
      .query("SELECT valid_to, module_id FROM learned_pattern WHERE pattern_id = ?")
      .get(entityId) as { valid_to: number | null; module_id: string | null } | null
    if (row) {
      return {
        stalenessVerdict: row.valid_to != null ? "SUPERSEDED" : "VALID",
        validTo: row.valid_to,
        roomId: row.module_id ?? undefined,
        hall: "decisions_patterns",
      }
    }
  } else if (entityKind === "retrospective_note" || entityKind === "decision") {
    const row = db
      .query("SELECT status, valid_to, updated_at FROM retrospective_note WHERE retro_id = ?")
      .get(entityId) as { status: string; valid_to: number | null; updated_at: number } | null
    if (row) {
      const isSup = row.status === "superseded" || row.status === "obsolete" || row.valid_to != null
      return {
        stalenessVerdict: isSup ? "SUPERSEDED" : "VALID",
        validTo: row.valid_to ?? (isSup ? row.updated_at : null),
        hall: "decisions_patterns",
      }
    }
  } else if (entityKind === "commit_batch") {
    const row = db
      .query("SELECT primary_module_id, workstream_id, is_reachable FROM commit_batch WHERE batch_id = ?")
      .get(entityId) as { primary_module_id: string | null; workstream_id: string | null; is_reachable: number } | null
    if (row) {
      return {
        stalenessVerdict: row.is_reachable === 1 ? "VALID" : "SUPERSEDED",
        roomId: row.primary_module_id ?? row.workstream_id ?? undefined,
        hall: "commits_trailers",
      }
    }
  } else if (entityKind === "task_dispatch") {
    const row = db
      .query("SELECT workflow_loop_id, parent_run_id FROM task_dispatch WHERE dispatch_id = ?")
      .get(entityId) as { workflow_loop_id: string | null; parent_run_id: string } | null
    if (row) {
      return {
        roomId: row.workflow_loop_id ?? row.parent_run_id,
        hall: "deliverables",
      }
    }
  } else if (entityKind === "turn_anchor") {
    const row = db
      .query("SELECT workflow_loop_id, run_id FROM turn_anchor WHERE turn_id = ?")
      .get(entityId) as { workflow_loop_id: string | null; run_id: string } | null
    if (row) {
      return {
        roomId: row.workflow_loop_id ?? row.run_id,
        hall: "turns_intents",
      }
    }
  } else if (entityKind === "module_node") {
    return { roomId: entityId, hall: "code_contracts" }
  }
  return { hall: entityKindToHall(entityKind) }
}

export async function runHybridPalaceSearch(
  db: Database,
  vecDb: Database | null,
  embedder: LocalEmbedder,
  input: HybridPalaceSearchInput,
): Promise<HybridPalaceSearchResult> {
  const { query, activeWingProjectId, explicitWingProjectId, roomId, hall, includeHistory = false, limit } = input
  const candidateMap = new Map<string, PalaceRankCandidate>()
  const upsertCandidate = (key: string, patch: Partial<PalaceRankCandidate> & { readonly id: string }) => {
    const prev = candidateMap.get(key)
    if (!prev) {
      candidateMap.set(key, patch)
    } else {
      candidateMap.set(key, {
        ...prev,
        ...patch,
        vectorCosine: patch.vectorCosine ?? prev.vectorCosine,
        bm25Score: patch.bm25Score ?? prev.bm25Score,
        trigramSimilarity: patch.trigramSimilarity ?? prev.trigramSimilarity,
        graphHop: patch.graphHop ?? prev.graphHop,
        graphEdgeWeight: patch.graphEdgeWeight ?? prev.graphEdgeWeight,
        isTunnel: patch.isTunnel ?? prev.isTunnel,
        tunnelKind: patch.tunnelKind ?? prev.tunnelKind,
        tunnelScore: patch.tunnelScore ?? prev.tunnelScore,
      })
    }
  }

  const metaCache = new Map<string, ReturnType<typeof hydrateCandidateMetadata>>()
  const getMeta = (k: string, id: string) => {
    const key = `${k}\0${id}`
    let hit = metaCache.get(key)
    if (!hit) { hit = hydrateCandidateMetadata(db, k, id); metaCache.set(key, hit) }
    return hit
  }

  let usedVectorSearch = false
  if (embedder.available && vecDb) {
    try {
      const vecs = await embedder.embedBatch([query])
      const queryVec = vecs[0]
      if (queryVec && queryVec.length === embedder.dim) {
        const vecHits = searchVectorPalaceWithDrawers(vecDb, db, queryVec, {
          wingProjectId: explicitWingProjectId,
          roomId,
          hall,
          embedModel: embedder.id,
          includeHistory,
          limit: 40,
        })
        usedVectorSearch = vecHits.length > 0
        for (const vh of vecHits) {
          if (explicitWingProjectId && vh.wingProjectId !== explicitWingProjectId) continue
          if (roomId && vh.roomId !== roomId) continue
          const meta = getMeta(vh.entityKind, vh.entityId)
          upsertCandidate(`${vh.entityKind}\0${vh.entityId}`, {
            id: vh.entityId,
            entityKind: vh.entityKind,
            entityId: vh.entityId,
            wingProjectId: vh.wingProjectId,
            roomId: vh.roomId,
            hall: vh.hall,
            title: vh.title,
            snippet: vh.body.slice(0, 180),
            text: `${vh.title} ${vh.body} ${vh.paths}`.trim(),
            vectorCosine: vh.score,
            validTo: vh.validTo ?? meta.validTo ?? null,
            factVerdict: vh.factVerdict ?? meta.factVerdict ?? null,
            stalenessVerdict: vh.stalenessVerdict ?? meta.stalenessVerdict ?? null,
            conflictState: vh.conflictState ?? meta.conflictState ?? null,
          })
        }
      }
    } catch {
      // intentional: runtime embedder failure degrades seamlessly to Tier-2 FTS5 + trigram search
    }
  }

  const ftsOr = searchFts5(db, { query, projectId: explicitWingProjectId, matchMode: "or", limit: 40 })
  const ftsAnd = searchFts5(db, { query, projectId: explicitWingProjectId, matchMode: "and", limit: 15 })
  const andBonusIds = new Set(ftsAnd.map((h) => `${h.entityKind}\0${h.entityId}`))

  for (const hit of ftsOr) {
    const key = `${hit.entityKind}\0${hit.entityId}`
    const meta = getMeta(hit.entityKind, hit.entityId)
    const candHall = meta.hall ?? entityKindToHall(hit.entityKind)
    if (hall && candHall !== hall) continue
    if (roomId && meta.roomId !== roomId) continue
    upsertCandidate(key, {
      id: hit.entityId,
      entityKind: hit.entityKind,
      entityId: hit.entityId,
      wingProjectId: hit.projectId,
      roomId: meta.roomId,
      hall: candHall,
      title: hit.title,
      snippet: hit.snippet.slice(0, 180),
      text: `${hit.title} ${hit.body} ${hit.paths}`.trim(),
      bm25Score: Math.max(0.01, hit.score) * (andBonusIds.has(key) ? 1.5 : 1.0),
      validTo: meta.validTo ?? null,
      factVerdict: meta.factVerdict ?? null,
      stalenessVerdict: meta.stalenessVerdict ?? null,
      conflictState: meta.conflictState ?? null,
    })
  }

  if (!usedVectorSearch) {
    const ftsFallbackRows = (
      explicitWingProjectId
        ? db
            .query("SELECT entity_id, entity_kind, project_id, title, body, paths FROM hivemind_fts WHERE project_id = ? LIMIT 80")
            .all(explicitWingProjectId)
        : db.query("SELECT entity_id, entity_kind, project_id, title, body, paths FROM hivemind_fts LIMIT 120").all()
    ) as Array<{ entity_id: string; entity_kind: string; project_id: string; title: string; body: string; paths: string }>

    for (const row of ftsFallbackRows) {
      const key = `${row.entity_kind}\0${row.entity_id}`
      if (candidateMap.has(key)) continue
      const combined = `${row.title} ${row.body} ${row.paths}`.trim()
      if (charTrigramSimilarity(query, combined) < 0.1) continue
      const meta = getMeta(row.entity_kind, row.entity_id)
      const candHall = meta.hall ?? entityKindToHall(row.entity_kind)
      if (hall && candHall !== hall) continue
      if (roomId && meta.roomId !== roomId) continue
      upsertCandidate(key, {
        id: row.entity_id,
        entityKind: row.entity_kind,
        entityId: row.entity_id,
        wingProjectId: row.project_id,
        roomId: meta.roomId,
        hall: candHall,
        title: row.title,
        snippet: row.body.slice(0, 180),
        text: combined,
        validTo: meta.validTo ?? null,
        factVerdict: meta.factVerdict ?? null,
        stalenessVerdict: meta.stalenessVerdict ?? null,
        conflictState: meta.conflictState ?? null,
      })
    }
  }

  if (activeWingProjectId) {
    const tunnels = queryEcosystemEdges(db, { projectId: activeWingProjectId, isTunnel: true, activeOnly: true, limit: 50 })
    const tunnelMissingIds: Array<{ entityKind: string; entityId: string; tunnelKind: "tunnel_structural" | "tunnel_similar"; weight: number }> = []
    for (const t of tunnels) {
      const isSrcLocal = t.src_project_id === activeWingProjectId
      const targetId = isSrcLocal ? t.dst_id : t.src_id
      const targetKind = isSrcLocal ? t.dst_kind : t.src_kind
      const targetWing = isSrcLocal ? t.dst_project_id : t.src_project_id
      const tunnelKind = t.edge_kind === "tunnel_similar" ? "tunnel_similar" : "tunnel_structural"
      const key = `${targetKind}\0${targetId}`
      if (candidateMap.has(key)) {
        upsertCandidate(key, { id: targetId, isTunnel: true, tunnelKind, tunnelScore: t.weight })
      } else if (!explicitWingProjectId || targetWing === explicitWingProjectId) {
        tunnelMissingIds.push({ entityKind: targetKind, entityId: targetId, tunnelKind, weight: t.weight })
      }
    }

    if (tunnelMissingIds.length > 0) {
      const drawers = lookupFtsDrawersByEntity(
        db,
        tunnelMissingIds.map((m) => ({ entityKind: m.entityKind, entityId: m.entityId })),
      )
      const missingDrawerTargets = tunnelMissingIds
        .filter((m) => !drawers.has(`${m.entityKind}\0${m.entityId}`))
        .map((m) => ({ entityId: m.entityId, entityKind: m.entityKind }))
      const hydratedNodes =
        missingDrawerTargets.length > 0 ? lookupGraphNodesLiteFromDb(db, missingDrawerTargets) : new Map()
      for (const m of tunnelMissingIds) {
        const drawer = drawers.get(`${m.entityKind}\0${m.entityId}`)
        const hydratedNode = drawer ? null : hydratedNodes.get(m.entityId) ?? null
        const meta = getMeta(m.entityKind, m.entityId)
        const candHall = meta.hall ?? entityKindToHall(m.entityKind)
        if (hall && candHall !== hall) continue
        if (roomId && meta.roomId !== roomId) continue
        const wingId = drawer?.projectId ?? hydratedNode?.projectId ?? undefined
        if (explicitWingProjectId && wingId !== explicitWingProjectId) continue
        const title = drawer?.title ?? hydratedNode?.title ?? m.entityId
        const body = drawer?.body ?? hydratedNode?.summary ?? ""
        const paths = drawer?.paths ?? hydratedNode?.paths.join(" ") ?? ""
        upsertCandidate(`${m.entityKind}\0${m.entityId}`, {
          id: m.entityId,
          entityKind: m.entityKind,
          entityId: m.entityId,
          wingProjectId: wingId,
          roomId: meta.roomId,
          hall: candHall,
          title,
          snippet: body.slice(0, 180),
          text: `${title} ${body} ${paths}`.trim(),
          isTunnel: true,
          tunnelKind: m.tunnelKind,
          tunnelScore: m.weight,
          validTo: meta.validTo ?? null,
          factVerdict: meta.factVerdict ?? null,
          stalenessVerdict: meta.stalenessVerdict ?? null,
          conflictState: meta.conflictState ?? null,
        })
      }
    }

    const activeEdges = queryEcosystemEdges(db, { projectId: activeWingProjectId, activeOnly: true, limit: 60 })
    for (const edge of activeEdges) {
      for (const [id, kind] of [
        [edge.src_id, edge.src_kind],
        [edge.dst_id, edge.dst_kind],
      ] as const) {
        const key = `${kind}\0${id}`
        const cur = candidateMap.get(key)
        if (cur && cur.graphHop == null) {
          upsertCandidate(key, { id, graphHop: 1, graphEdgeWeight: edge.weight })
        }
      }
    }
  }

  const filteredCandidates = [...candidateMap.values()].filter((c) => {
    if (explicitWingProjectId && c.wingProjectId !== explicitWingProjectId) return false
    if (roomId && c.roomId !== roomId) return false
    return true
  })

  const ranked = fusePalaceHybridScores({
    candidates: filteredCandidates,
    queryText: query,
    activeWingProjectId,
    embedModel: embedder.id,
    includeHistory,
    limit,
  })

  const hits = ranked.map((h) => ({
    id: h.id,
    kind: h.entityKind ?? "unknown",
    wing_project_id: h.wingProjectId ?? null,
    room_id: h.roomId ?? null,
    hall: h.hall ?? null,
    title: sanitizeHumanText(h.title ?? h.id).slice(0, 90),
    snippet: sanitizeHumanText(h.snippet ?? "").slice(0, 140),
    score: Math.round(h.score * 10000) / 10000,
    relevance_source: h.relevanceSource,
    badges: h.badges,
    ...(h.isHistoricalOrContradicted ? { historical_or_contradicted: true } : {}),
  }))

  return {
    query,
    mode: usedVectorSearch ? "hybrid_vector" : "tier2_offline_fallback",
    embedder_id: embedder.id,
    embedder_available: embedder.available,
    relevance_gated: true,
    active_wing_project_id: activeWingProjectId ?? null,
    wing_project_id: activeWingProjectId ?? null,
    include_history: includeHistory,
    total_hits: hits.length,
    hits,
  }
}
