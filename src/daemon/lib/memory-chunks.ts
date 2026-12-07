import type { Database } from "bun:sqlite"
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs"
import path from "node:path"
import {
  scrubPortableText,
  type LearnedPatternRecord,
  type LivingArtifactRecord,
  type ModuleNodeRecord,
  type PalaceHall,
  type RetrospectiveNoteRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  enqueueMemoryChunks,
  queryHandoffBundles,
  queryLivingArtifacts,
  queryModuleHierarchy,
  queryTaskDispatchesIndexed,
  queryWorkflowLoopTree,
  queryWorkstreamsByProject,
  upsertE4FtsEntriesBatch,
  type E4FtsEntityKind,
  type MemoryChunkEnqueueInput,
  type TurnAnchorRecord,
} from "../../store/index.ts"

function safeJoinArray(rawJson: string): string {
  try {
    const parsed = JSON.parse(rawJson)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string").join(" ") : ""
  } catch {
    // intentional: malformed JSON array falls back to empty drawer text
    return ""
  }
}

function readBoundedArtifactExcerpt(canonicalRoot: string | null, relPath: string): string {
  if (!canonicalRoot || !relPath) return ""
  let realRoot: string
  try {
    realRoot = realpathSync(canonicalRoot)
  } catch {
    // intentional: unreadable or missing repo root degrades cleanly to title-only indexing
    return ""
  }
  const target = path.resolve(realRoot, relPath)
  if (target !== realRoot && !target.startsWith(`${realRoot}${path.sep}`)) return ""
  try {
    const lst = lstatSync(target)
    const realTarget = realpathSync(target)
    if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}${path.sep}`)) {
      return ""
    }
    if (!lst.isFile() && !statSync(realTarget).isFile()) return ""
    const raw = readFileSync(realTarget, "utf8").slice(0, 2_048)
    const scrubbed = scrubPortableText(raw, { allowSecretOnly: true }).replace(/\s+/g, " ").trim()
    return scrubbed.slice(0, 900)
  } catch {
    // intentional: unreadable or broken-symlink artifact body degrades cleanly to title-only indexing
    return ""
  }
}

export function collectProjectMemoryChunks(
  db: Database,
  projectId: string,
  vecDb?: Database | null,
): MemoryChunkEnqueueInput[] {
  const chunks: MemoryChunkEnqueueInput[] = []
  const ftsEntries: Array<{
    readonly entityId: string
    readonly entityKind: E4FtsEntityKind
    readonly projectId: string
    readonly title: string
    readonly body: string
    readonly paths: string
  }> = []

  const projectRow = db
    .query("SELECT canonical_root FROM project WHERE project_id = ?")
    .get(projectId) as { canonical_root?: string } | null
  const canonicalRoot = projectRow?.canonical_root ?? null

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

  const existingArtifactMeta = new Map<
    string,
    {
      readonly content_fingerprint: string
      readonly staleness_verdict: string
      readonly conflict_state: string
      readonly valid_to: number | null
    }
  >()
  if (vecDb) {
    try {
      const fpRows = vecDb
        .query(
          "SELECT entity_id, content_fingerprint, staleness_verdict, conflict_state, valid_to FROM memory_chunk WHERE wing_project_id = ? AND entity_kind = 'living_artifact' AND chunk_seq = 0",
        )
        .all(projectId) as Array<{
          entity_id: string
          content_fingerprint: string
          staleness_verdict: string
          conflict_state: string
          valid_to: number | null
        }>
      for (const r of fpRows) {
        existingArtifactMeta.set(r.entity_id, {
          content_fingerprint: r.content_fingerprint,
          staleness_verdict: r.staleness_verdict,
          conflict_state: r.conflict_state,
          valid_to: r.valid_to,
        })
      }
    } catch {
      // intentional: missing or uninitialized vector table falls back to full read
    }
  }

  const artifacts = queryLivingArtifacts(db, { projectId, limit: 250 }) as LivingArtifactRecord[]
  for (const art of artifacts) {
    const hall: PalaceHall = art.artifact_family === "domain_vocabulary" ? "glossary_terms" : "living_artifacts"
    const contentFingerprint = sha256Hex(`${art.content_sha256}\0${art.title}\0${art.fact_verdict}`)
    const expectedValidTo = art.lifecycle_status === "superseded" || art.lifecycle_status === "archived" ? art.updated_at : null
    const existing = existingArtifactMeta.get(art.artifact_id)
    if (
      existing &&
      existing.content_fingerprint === contentFingerprint &&
      existing.staleness_verdict === art.staleness_verdict &&
      existing.conflict_state === art.conflict_state &&
      (existing.valid_to !== null) === (expectedValidTo !== null)
    ) {
      continue
    }
    const excerpt = readBoundedArtifactExcerpt(canonicalRoot, art.rel_path)
    const text = `${art.title} [${art.artifact_family}/${art.artifact_subtype}] ${art.rel_path} (${art.fact_verdict})${excerpt ? ` ${excerpt}` : ""}`.trim()
    chunks.push({
      wingProjectId: projectId,
      roomId: art.owning_module_id ?? art.workstream_id ?? rootRoomId,
      hall,
      entityKind: "living_artifact",
      entityId: art.artifact_id,
      chunkSeq: 0,
      drawerText: text,
      contentFingerprint,
      stalenessVerdict: art.staleness_verdict,
      conflictState: art.conflict_state,
      validFrom: art.created_at,
      validTo: expectedValidTo,
    })
    if (excerpt) {
      ftsEntries.push({
        entityId: art.artifact_id,
        entityKind: "living_artifact",
        projectId,
        title: art.title || art.rel_path,
        body: excerpt,
        paths: art.rel_path,
      })
    }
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

  const turns = db
    .query(
      `SELECT ta.*
       FROM turn_anchor ta
       JOIN execution_run er ON er.run_id = ta.run_id
       WHERE ta.project_id = ? AND er.depth = 0
       ORDER BY ta.started_at DESC, ta.turn_seq DESC
       LIMIT 200`,
    )
    .all(projectId) as TurnAnchorRecord[]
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
    ftsEntries.push({
      entityId: turn.turn_id,
      entityKind: "turn_anchor",
      projectId,
      title: `Turn ${turn.turn_seq}: ${turn.intent_summary.slice(0, 120)}`,
      body: `${turn.intent_summary} ${turn.assistant_outcome_summary} ${rejected}`.trim().slice(0, 900),
      paths: "",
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
  const chunks = collectProjectMemoryChunks(db, projectId, vecDb)
  if (chunks.length === 0) return 0
  const res = enqueueMemoryChunks(vecDb, chunks)
  return res.enqueued + res.updatedMetadata
}
