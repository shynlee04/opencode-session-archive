import { existsSync } from "node:fs"
import path from "node:path"
import {
  ECOSYSTEM_QUALIFICATION_REGISTRY,
  isExcludedLivingArtifactPath,
} from "../../core/index.ts"
import {
  DEFAULT_ATTACHMENT_MAX_AGE_MS,
  autoCloseInactiveWorkstreams,
  checkpointAndClose,
  deleteFtsEntry,
  openControlPlaneStore,
  openVectorPalaceStore,
  pruneStaleAttachments,
  resolveHivemindHome,
  runEcosystemConnectivityCheck,
  runImmediate,
  runStoreMaintenance,
} from "../../store/index.ts"
import {
  closeReadOnlyControlPlane,
  openReadOnlyControlPlane,
  openReadOnlyVectorPalace,
} from "../../store/readonly.ts"
import type { ParsedCliArgs } from "./parse.ts"
import type { CliCommandOutcome } from "./render.ts"

export interface DoctorFixSummary {
  readonly closed_workstreams: number
  readonly closed_workstream_ids: readonly string[]
  readonly purged_non_living_artifacts: number
  readonly purged_artifact_paths: readonly string[]
}

function runIdempotentHygieneFix(
  db: ReturnType<typeof openControlPlaneStore>,
  vecDb: ReturnType<typeof openVectorPalaceStore> | null,
): DoctorFixSummary {
  const closed = autoCloseInactiveWorkstreams(db)

  const purgedPaths: string[] = []
  const purgedIds: string[] = []
  runImmediate(db, () => {
    const rows = db
      .query("SELECT artifact_id, rel_path FROM living_artifact")
      .all() as Array<{ artifact_id: string; rel_path: string }>
    for (const row of rows) {
      if (!isExcludedLivingArtifactPath(row.rel_path)) continue
      db.query("DELETE FROM classification_tag WHERE entity_kind = 'living_artifact' AND entity_id = ?").run(
        row.artifact_id,
      )
      db.query(
        "DELETE FROM ecosystem_edge WHERE (src_kind = 'living_artifact' AND src_id = ?) OR (dst_kind = 'living_artifact' AND dst_id = ?)",
      ).run(row.artifact_id, row.artifact_id)
      db.query("DELETE FROM living_artifact WHERE artifact_id = ?").run(row.artifact_id)
      deleteFtsEntry(db, row.artifact_id, "living_artifact")
      purgedIds.push(row.artifact_id)
      purgedPaths.push(row.rel_path)
    }
  })

  if (vecDb && purgedIds.length > 0) {
    runImmediate(vecDb, () => {
      for (const artId of purgedIds) {
        vecDb.query("DELETE FROM memory_chunk WHERE entity_kind = 'living_artifact' AND entity_id = ?").run(artId)
      }
    })
  }

  return {
    closed_workstreams: closed.closedCount,
    closed_workstream_ids: closed.closedWorkstreamIds,
    purged_non_living_artifacts: purgedIds.length,
    purged_artifact_paths: purgedPaths,
  }
}

export function runDoctorCommand(args: ParsedCliArgs, homeDirInput?: string): CliCommandOutcome {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const stage = args.stage ?? "full"
  const dbPath = path.join(homeDir, "control-plane.sqlite")
  const vecPath = path.join(homeDir, "vectors.sqlite")
  const dbWasExisting = existsSync(dbPath)
  const vecWasExisting = existsSync(vecPath)

  const needsWrite = args.gc || args.fix
  const dbReadOnly = dbWasExisting && !needsWrite
  const vecReadOnly = vecWasExisting && !args.fix

  const db = dbReadOnly
    ? openReadOnlyControlPlane(dbPath) ?? openControlPlaneStore({ homeDir })
    : openControlPlaneStore({ homeDir })
  const vecDb = vecReadOnly
    ? openReadOnlyVectorPalace(vecPath) ?? openVectorPalaceStore({ homeDir })
    : openVectorPalaceStore({ homeDir })
  try {
    const fix = args.fix ? runIdempotentHygieneFix(db, vecDb) : null
    const maintenance = args.gc ? runStoreMaintenance(db) : null
    const attachmentsGc = args.gc ? pruneStaleAttachments(homeDir, DEFAULT_ATTACHMENT_MAX_AGE_MS, { db }) : null
    const audit = runEcosystemConnectivityCheck(db, vecDb, stage)
    let tunnelCount = 0
    try {
      const row = db
        .query("SELECT COUNT(*) AS cnt FROM ecosystem_edge WHERE is_tunnel = 1 AND valid_to IS NULL")
        .get() as { cnt?: number } | null
      tunnelCount = Number(row?.cnt ?? 0)
    } catch {
      // intentional: schema-drift or partial DB without ecosystem_edge falls back to 0 tunnels
    }
    const payload = {
      ok: audit.ok,
      strict: args.strict,
      ecosystem: args.ecosystem || true,
      stage: audit.stage,
      checked_objects: audit.checkedObjects,
      registry_objects: Object.keys(ECOSYSTEM_QUALIFICATION_REGISTRY).length,
      active_stage_objects: audit.activeStageObjects,
      missing_objects: audit.missingObjects,
      unexpected_objects: audit.unexpectedObjects,
      tunnel_count: tunnelCount,
      registry_violations: audit.registryViolations,
      runtime_violations: audit.runtimeViolations,
      warnings: audit.warnings,
      maintenance,
      attachments_gc: attachmentsGc,
      ...(fix ? { fix } : {}),
      summary: audit.summary,
    }
    const exitCode = args.strict && !audit.ok ? 1 : 0
    if (args.json) {
      return { exitCode, stdout: `${JSON.stringify(payload)}\n`, stderr: "" }
    }
    const statusLabel = audit.ok ? "Hivemind Doctor: HEALTHY" : "Hivemind Doctor: ISSUES FOUND"
    const lines = [
      `${statusLabel} (${audit.checkedObjects}/${payload.registry_objects} tables/views checked, ${tunnelCount} cross-project links)`,
      ...(fix
        ? [
            `  [Fix] closed ${fix.closed_workstreams} stale inactive workstream(s), purged ${fix.purged_non_living_artifacts} non-living artifact row(s) (notes/retros preserved)`,
          ]
        : []),
      ...(attachmentsGc
        ? [`  [GC] attachments scanned=${attachmentsGc.scanned}, removed=${attachmentsGc.removed}, freed=${attachmentsGc.freedBytes}B`]
        : []),
      ...audit.registryViolations.map((v) => `  [${v.law}/${v.code}] ${v.message}`),
      ...audit.runtimeViolations.map((v) => `  [${v.law}/${v.code}] ${v.message}`),
      ...audit.warnings.map((w) => `  [WARN:${w.code}] ${w.message}`),
    ]
    return {
      exitCode,
      stdout: `${lines.join("\n")}\n`,
      stderr: exitCode === 0 ? "" : `${audit.summary}\n`,
    }
  } finally {
    if (vecReadOnly) closeReadOnlyControlPlane(vecDb)
    else checkpointAndClose(vecDb)
    if (dbReadOnly) closeReadOnlyControlPlane(db)
    else checkpointAndClose(db)
  }
}
