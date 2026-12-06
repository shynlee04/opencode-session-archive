import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, rmSync } from "node:fs"
import path from "node:path"
import {
  defaultOpenCodeDbPath,
  defaultT3StateDbPath,
  discoverAntigravityRoots,
  observeAntigravitySources,
  observeOpenCodeDb,
  observeT3CodeDb,
} from "../src/observers/index.ts"
import {
  checkpointAndClose,
  openControlPlaneStore,
  runImmediate,
  upsertCompactionEpoch,
  upsertExecutionRun,
  upsertForeignRunLink,
  upsertProject,
} from "../src/store/index.ts"
import { queryHubSnapshot } from "../src/store/readonly.ts"
import { makeTmpDir } from "./helpers.ts"

// Opt-in drive against real host DBs: ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts
const REAL = Bun.env.ARCHIVE_REAL_DB === "1"
const realTest = REAL ? test : test.skip

function collectCleanlyClosedDbFiles(roots: readonly { readonly rootDir: string }[], t3Path: string): string[] {
  const clean: string[] = []
  const checkFile = (dbPath: string) => {
    if (!existsSync(dbPath)) return
    if (!existsSync(`${dbPath}-shm`) && !existsSync(`${dbPath}-wal`)) {
      clean.push(dbPath)
    }
  }
  checkFile(t3Path)
  for (const r of roots) {
    checkFile(path.join(r.rootDir, "conversation_summaries.db"))
    const convDir = path.join(r.rootDir, "conversations")
    if (existsSync(convDir)) {
      for (const entry of readdirSync(convDir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith(".db")) {
          checkFile(path.join(convDir, entry.name))
        }
      }
    }
  }
  return clean
}

describe("real host databases (ARCHIVE_REAL_DB=1)", () => {
  realTest(
    "observes live OpenCode, Antigravity (+ >=95% Steward FK join), and T3 Code DBs strictly read-only with 0 -shm/-wal sidecars created",
    () => {
      const ocPath = defaultOpenCodeDbPath()
      const t3Path = defaultT3StateDbPath()
      const roots = discoverAntigravityRoots()
      const cleanlyClosedBefore = collectCleanlyClosedDbFiles(roots, t3Path)

      const tmpHome = makeTmpDir()
      const cpDbPath = path.join(tmpHome, "control-plane.sqlite")
      try {
        const ocObs = observeOpenCodeDb(ocPath, { limit: 200 })
        if (existsSync(ocPath)) {
          expect(ocObs.exists).toBe(true)
          expect(ocObs.runs.length).toBeGreaterThan(0)
        }

        const agyBindings = ocObs.stewardBindings.filter(
          (b) => b.harness === "antigravity" || b.harness === "antigravity-acp",
        )
        const agyObs = observeAntigravitySources({
          stewardBindings: agyBindings,
          limit: 2000,
        })

        if (agyBindings.length > 0 && agyObs.runs.length > 0) {
          const joinRatio = agyObs.joinedBindingCount / agyObs.totalBindingCount
          expect(joinRatio).toBeGreaterThanOrEqual(0.95)
          expect(agyObs.foreignRunLinks.length).toBeGreaterThan(0)
        }

        const t3Obs = observeT3CodeDb(t3Path)
        if (existsSync(t3Path)) {
          expect(t3Obs.exists).toBe(true)
        }

        // Verify 0 -shm/-wal sidecars created on any cleanly-closed host DB!
        for (const dbFile of cleanlyClosedBefore) {
          expect(existsSync(`${dbFile}-shm`)).toBe(false)
          expect(existsSync(`${dbFile}-wal`)).toBe(false)
        }

        // Persist observed runs + foreign links into temp control-plane.sqlite under foreign_keys = ON
        const cpDb = openControlPlaneStore({ homeDir: tmpHome, dbPath: cpDbPath })
        try {
          const seenProjectIds = new Set<string>()
          const allRuns = [...ocObs.runs, ...agyObs.runs, ...t3Obs.runs]
          const knownRunIds = new Set(allRuns.map((r) => r.run_id))
          const now = Date.now()

          runImmediate(cpDb, () => {
            for (const run of allRuns) {
              if (!seenProjectIds.has(run.project_id)) {
                seenProjectIds.add(run.project_id)
                upsertProject(cpDb, {
                  project_id: run.project_id,
                  canonical_root: `/tmp/realdb-proj/${run.project_id}`,
                  name: run.project_id,
                  git_remote_fp: null,
                  default_branch: "main",
                  init_stage: "A_deterministic",
                  last_head_sha: null,
                  updated_at: now,
                })
              }
            }
            for (const run of allRuns) {
              upsertExecutionRun(cpDb, {
                ...run,
                parent_run_id: run.parent_run_id && knownRunIds.has(run.parent_run_id) ? run.parent_run_id : null,
                supersedes_run_id:
                  run.supersedes_run_id && knownRunIds.has(run.supersedes_run_id) ? run.supersedes_run_id : null,
                worktree_id: null,
              })
            }
            for (const link of agyObs.foreignRunLinks) {
              if (knownRunIds.has(link.host_run_id) && knownRunIds.has(link.foreign_run_id)) {
                upsertForeignRunLink(cpDb, link)
              }
            }
            for (const ep of [...ocObs.compactionEpochs, ...agyObs.compactionEpochs, ...t3Obs.compactionEpochs]) {
              if (knownRunIds.has(ep.run_id)) {
                upsertCompactionEpoch(cpDb, ep)
              }
            }
          })
        } finally {
          checkpointAndClose(cpDb)
        }

        const firstProjectId = ocObs.runs[0]?.project_id ?? agyObs.runs[0]?.project_id
        if (firstProjectId) {
          const snap = queryHubSnapshot(cpDbPath, { projectId: firstProjectId })
          expect(snap.runs.length).toBeGreaterThan(0)
        }
      } finally {
        rmSync(tmpHome, { recursive: true, force: true })
      }
    },
    30_000,
  )
})
