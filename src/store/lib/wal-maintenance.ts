import type { Database } from "bun:sqlite"
import { ValidationError } from "../../core/index.ts"
import { runImmediate } from "./wal.ts"

export type StoreCheckpointMode = "NONE" | "PASSIVE" | "TRUNCATE"

export interface StoreMaintenanceOptions {
  readonly maxIncrementalVacuumPages?: number
  readonly optimizeFts?: boolean
  readonly checkpointMode?: StoreCheckpointMode
}

export interface StoreMaintenanceResult {
  readonly autoVacuumMode: number
  readonly freelistBefore: number
  readonly freelistAfter: number
  readonly reclaimedPages: number
  readonly ftsOptimized: boolean
  readonly durationMs: number
}

function readPragmaInt(db: Database, pragmaName: string): number {
  const row = db.query(`PRAGMA ${pragmaName}`).get() as Record<string, unknown> | null
  if (!row) return 0
  const val = row[pragmaName]
  return typeof val === "number" && Number.isFinite(val) ? val : Number(val ?? 0)
}

export function runStoreMaintenance(
  db: Database,
  options: StoreMaintenanceOptions = {},
): StoreMaintenanceResult {
  const startedAt = Date.now()
  let maxPages: number | undefined
  if (options.maxIncrementalVacuumPages !== undefined) {
    if (
      !Number.isInteger(options.maxIncrementalVacuumPages) ||
      options.maxIncrementalVacuumPages < 1
    ) {
      throw new ValidationError(
        `maxIncrementalVacuumPages must be a positive integer (got ${String(options.maxIncrementalVacuumPages)})`,
        "maxIncrementalVacuumPages",
      )
    }
    maxPages = options.maxIncrementalVacuumPages
  }

  const autoVacuumMode = readPragmaInt(db, "auto_vacuum")
  const freelistBefore = readPragmaInt(db, "freelist_count")
  let ftsOptimized = false

  runImmediate(db, () => {
    if (options.optimizeFts !== false) {
      const hasFts = db
        .query("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'hivemind_fts'")
        .get() as { ok?: number } | null
      if (hasFts?.ok === 1) {
        db.exec("INSERT INTO hivemind_fts(hivemind_fts) VALUES('optimize')")
        ftsOptimized = true
      }
    }

    if (maxPages !== undefined) {
      db.exec(`PRAGMA incremental_vacuum(${maxPages})`)
    } else {
      db.exec("PRAGMA incremental_vacuum")
    }
  })

  if (options.checkpointMode === "PASSIVE" || options.checkpointMode === "TRUNCATE") {
    db.exec(`PRAGMA wal_checkpoint(${options.checkpointMode})`)
  }

  const freelistAfter = readPragmaInt(db, "freelist_count")
  const durationMs = Math.max(0, Date.now() - startedAt)

  return {
    autoVacuumMode,
    freelistBefore,
    freelistAfter,
    reclaimedPages: Math.max(0, freelistBefore - freelistAfter),
    ftsOptimized,
    durationMs,
  }
}
