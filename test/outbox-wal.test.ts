import { afterEach, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import path from "node:path"
import {
  configureWalPragmas,
  EPIC_E2_TABLES,
  initSyncDatabase,
  openReadOnlyIndexDatabase,
  runImmediateTransaction,
} from "../src/honeycomb/schema-ddl.ts"
import { writeIncrementalIndex } from "../src/honeycomb/watermark-repo.ts"
import {
  acquireWriterLock,
  commitWithOutbox,
  commitWithOutboxLocked,
  completeEffect,
  DEFAULT_OUTBOX_LEASE_MS,
  DEFAULT_OUTBOX_MAX_ATTEMPTS,
  enqueueEffect,
  failEffect,
  leaseNextEffect,
  listDeadLetterEffects,
  OutboxValidationError,
  readWriterLock,
  reclaimExpiredLeases,
  releaseWriterLock,
  runEffectWorkerOnce,
  withWriterLock,
  withWriterLockAsync,
  WriterLockBusyError,
  writerLockPathForCanonicalRoot,
  writerLockPathForDb,
} from "../src/honeycomb/outbox-repo.ts"

const tempDirs: string[] = []

function makeTempDir(prefix = "substrate-ctl0-04-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function countLoc(filePath: string): number {
  const text = readFileSync(filePath, "utf8")
  if (text.length === 0) return 0
  return text.replace(/\r?\n$/, "").split(/\r?\n/).length
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe("CTL0-04 schema-ddl: 15 Epic E2 tables, WAL pragmas, read-only open, and BEGIN IMMEDIATE", () => {
  test("creates all 15 Epic E2 tables and required partial/secondary indexes under WAL + synchronous=NORMAL + busy_timeout=5000", () => {
    const root = makeTempDir()
    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const db = initSyncDatabase(dbPath)
    try {
      const pragmas = configureWalPragmas(db)
      expect(pragmas.journalMode).toBe("wal")
      expect(pragmas.synchronousMode).toBe(1)
      expect(pragmas.busyTimeoutMs).toBe(5000)

      const tables = new Set(
        (
          db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
        ).map((r) => r.name),
      )
      expect(EPIC_E2_TABLES).toHaveLength(15)
      for (const table of EPIC_E2_TABLES) {
        expect(tables.has(table)).toBe(true)
      }

      const indexes = new Map(
        (
          db
            .query("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL")
            .all() as Array<{ name: string; sql: string }>
        ).map((r) => [r.name, r.sql]),
      )

      const dedupSql = indexes.get("idx_outbox_pending_dedup")
      expect(dedupSql).toBeDefined()
      expect(dedupSql).toContain("UNIQUE INDEX")
      expect(dedupSql).toContain("effect_outbox(effect_type, dedup_key)")
      expect(dedupSql).toContain("WHERE status = 'pending'")

      for (const requiredIndex of [
        "idx_outbox_ready",
        "idx_code_call_to",
        "idx_test_impact_source",
        "idx_code_fp_sha",
        "idx_gov_edge_dst",
        "idx_traj_session_root",
        "idx_traj_session_native",
        "idx_traj_item_path",
        "idx_traj_attr_path",
        "idx_prov_dst",
      ]) {
        expect(indexes.has(requiredIndex)).toBe(true)
      }
    } finally {
      db.close()
    }
  })

  test("openReadOnlyIndexDatabase opens strictly { readonly: true } with busy_timeout=5000 and rejects writes", () => {
    const root = makeTempDir()
    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const writer = initSyncDatabase(dbPath)
    writer.close()

    const reader = openReadOnlyIndexDatabase(dbPath)
    try {
      const bt = reader.query("PRAGMA busy_timeout;").get() as { timeout: number }
      expect(bt.timeout).toBe(5000)
      const count = reader.query("SELECT COUNT(*) AS n FROM effect_outbox").get() as { n: number }
      expect(count.n).toBe(0)
      expect(() =>
        reader
          .query(
            "INSERT INTO command_receipt (command_id, command_kind, idempotency_key, status, applied_at) VALUES ('c1', 'test', NULL, 'applied', 1)",
          )
          .run(),
      ).toThrow(/readonly/i)
    } finally {
      reader.close()
    }
  })

  test("runImmediateTransaction acquires BEGIN IMMEDIATE write lock before executing body (never deferred BEGIN)", () => {
    const root = makeTempDir()
    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const dbA = initSyncDatabase(dbPath, { busyTimeoutMs: 0 })
    const dbB = initSyncDatabase(dbPath, { busyTimeoutMs: 0 })
    try {
      dbA.exec("BEGIN IMMEDIATE;")
      dbA
        .query(
          "INSERT INTO command_receipt (command_id, command_kind, idempotency_key, status, applied_at) VALUES ('cmd_a', 'hold', NULL, 'applied', 1)",
        )
        .run()

      let bodyEntered = false
      expect(() =>
        runImmediateTransaction(dbB, () => {
          bodyEntered = true
          return dbB.query("SELECT COUNT(*) AS n FROM command_receipt").get()
        }),
      ).toThrow(/locked|SQLITE_BUSY/i)
      expect(bodyEntered).toBe(false)

      dbA.exec("COMMIT;")

      expect(() =>
        runImmediateTransaction(dbB, () => {
          dbB
            .query(
              "INSERT INTO command_receipt (command_id, command_kind, idempotency_key, status, applied_at) VALUES ('cmd_rollback', 'fail', NULL, 'applied', 2)",
            )
            .run()
          throw new Error("intentional rollback")
        }),
      ).toThrow("intentional rollback")

      const row = dbB.query("SELECT command_id FROM command_receipt WHERE command_id = 'cmd_rollback'").get()
      expect(row).toBeNull()

      // Nested savepoint preserves original error even if the outer transaction aborts mid-callback.
      expect(() =>
        runImmediateTransaction(dbB, () =>
          runImmediateTransaction(dbB, () => {
            dbB.exec("ROLLBACK;")
            throw new Error("original inner failure")
          }),
        ),
      ).toThrow("original inner failure")
    } finally {
      if (dbA.inTransaction) dbA.exec("ROLLBACK;")
      dbA.close()
      dbB.close()
    }
  })
})

describe("CTL0-04 writer.lock: exclusive advisory serialization and stale-lease recovery", () => {
  test("creates <canonicalRoot>/.session-archive/.writer.lock with JSON metadata, rejects live overlap within timeout, and cleans up in finally", () => {
    const root = makeTempDir()
    const lockPath = writerLockPathForCanonicalRoot(root)
    expect(lockPath).toBe(path.join(path.resolve(root), ".session-archive", ".writer.lock"))

    const handle = acquireWriterLock(lockPath, { timeoutMs: 100 })
    try {
      expect(existsSync(lockPath)).toBe(true)
      const parsed = readWriterLock(lockPath)
      expect(parsed).not.toBeNull()
      expect(parsed!.pid).toBe(process.pid)
      expect(parsed!.host).toBe(hostname())
      expect(typeof parsed!.acquiredAt).toBe("number")
      expect(parsed!.token.length).toBeGreaterThan(8)

      expect(() =>
        acquireWriterLock(lockPath, {
          timeoutMs: 60,
          retryDelayMs: 10,
          staleMs: 30_000,
        }),
      ).toThrow(WriterLockBusyError)
    } finally {
      releaseWriterLock(handle)
    }

    expect(existsSync(lockPath)).toBe(false)
    expect(handle.released).toBe(true)
  })

  test("reclaims stale .writer.lock held by a dead PID (even at timeoutMs=0) and preserves new owner token on superseded real handle release", () => {
    const root = makeTempDir()
    const lockPath = writerLockPathForCanonicalRoot(root)

    const staleHandle = acquireWriterLock(lockPath, {
      pid: 999_999_999,
      host: hostname(),
      staleMs: 60_000,
      timeoutMs: 100,
    })

    const activeHandle = acquireWriterLock(lockPath, {
      staleMs: 60_000,
      timeoutMs: 0,
      isPidAlive: (pid) => pid === process.pid,
    })
    try {
      const current = readWriterLock(lockPath)
      expect(current).not.toBeNull()
      expect(current!.pid).toBe(process.pid)
      expect(current!.token).not.toBe(staleHandle.payload.token)
      expect(current!.token).toBe(activeHandle.payload.token)

      // Late release of the real superseded handle must not delete activeHandle's lockfile.
      releaseWriterLock(staleHandle)
      expect(staleHandle.released).toBe(true)
      expect(existsSync(lockPath)).toBe(true)
      expect(readWriterLock(lockPath)?.token).toBe(activeHandle.payload.token)
    } finally {
      activeHandle.release()
    }
    expect(existsSync(lockPath)).toBe(false)
    expect(readdirSync(path.dirname(lockPath))).toEqual([])
  })

  test("releaseWriterLock fails closed when lockfile is empty or unparseable instead of unlinking", () => {
    const root = makeTempDir()
    const lockPath = writerLockPathForCanonicalRoot(root)

    for (const raw of ["", "{partial-json"]) {
      const staleHandle = acquireWriterLock(lockPath, { timeoutMs: 100 })
      writeFileSync(lockPath, raw, "utf8")
      releaseWriterLock(staleHandle)
      expect(staleHandle.released).toBe(true)
      expect(existsSync(lockPath)).toBe(true)
      expect(readFileSync(lockPath, "utf8")).toBe(raw)
      rmSync(lockPath, { force: true })
    }
  })

  test("reclaims expired timestamp lock even when PID is alive and reclaims stale corrupt lockfile", () => {
    const root = makeTempDir()
    const lockPath = writerLockPathForCanonicalRoot(root)
    mkdirSync(path.dirname(lockPath), { recursive: true })

    const now = 1_750_000_000_000
    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        acquiredAt: now - 45_000,
        host: hostname(),
        token: "old-1",
      }),
      "utf8",
    )

    const result = withWriterLock(
      lockPath,
      () => readWriterLock(lockPath)?.token,
      { staleMs: 30_000, timeoutMs: 100, now: () => now },
    )
    expect(typeof result).toBe("string")
    expect(result).not.toBe("old-1")
    expect(existsSync(lockPath)).toBe(false)

    // Corrupt lockfile with old mtime is reclaimed cleanly.
    writeFileSync(lockPath, "{not-valid-json", "utf8")
    const pastSec = (now - 10_000) / 1000
    utimesSync(lockPath, pastSec, pastSec)

    const reclaimed = withWriterLock(
      lockPath,
      () => "ok",
      { staleMs: 30_000, timeoutMs: 100, now: () => now },
    )
    expect(reclaimed).toBe("ok")
    expect(existsSync(lockPath)).toBe(false)
  })

  test("withWriterLockAsync serializes overlapping async writers strictly one at a time", async () => {
    const root = makeTempDir()
    const lockPath = writerLockPathForCanonicalRoot(root)
    let active = 0
    let maxActive = 0
    const order: number[] = []

    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        withWriterLockAsync(
          lockPath,
          async () => {
            active += 1
            maxActive = Math.max(maxActive, active)
            order.push(i)
            await Bun.sleep(8)
            active -= 1
          },
          { timeoutMs: 2_000, retryDelayMs: 5 },
        ),
      ),
    )

    expect(maxActive).toBe(1)
    expect(order).toHaveLength(6)
    expect(existsSync(lockPath)).toBe(false)
  })
})

describe("CTL0-04 outbox-repo: BEGIN IMMEDIATE command_receipt, partial-index burst coalescing, and leased worker", () => {
  test("commitWithOutbox enforces idempotent command_receipt and executes inside BEGIN IMMEDIATE", () => {
    const root = makeTempDir()
    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const dbA = initSyncDatabase(dbPath, { busyTimeoutMs: 0 })
    const dbB = initSyncDatabase(dbPath, { busyTimeoutMs: 0 })
    try {
      dbA.exec("BEGIN IMMEDIATE;")
      dbA
        .query(
          "INSERT INTO command_receipt (command_id, command_kind, idempotency_key, status, applied_at) VALUES ('blocker', 'hold', NULL, 'applied', 1)",
        )
        .run()

      let projected = false
      expect(() =>
        commitWithOutbox(dbB, {
          commandKind: "file.updated",
          idempotencyKey: "idem-blocked",
          project: () => {
            projected = true
          },
        }),
      ).toThrow(/locked|SQLITE_BUSY/i)
      expect(projected).toBe(false)
      dbA.exec("COMMIT;")

      let projectionRuns = 0
      const first = commitWithOutbox(dbB, {
        commandKind: "file.updated",
        idempotencyKey: "idem-1",
        nowMs: 1000,
        project: (txDb) => {
          projectionRuns += 1
          txDb
            .query("INSERT OR REPLACE INTO sync_root_meta (root_id, file_count) VALUES (?, ?)")
            .run("root_1", 42)
          return 42
        },
        effects: [{ effectType: "l1.reindex_files", dedupKey: "src/a.ts", payload: { rev: 1 } }],
      })
      expect(first.deduplicated).toBe(false)
      expect(first.projection).toBe(42)
      expect(first.receipt.status).toBe("applied")
      expect(first.effects).toHaveLength(1)
      expect(projectionRuns).toBe(1)

      const duplicate = commitWithOutbox(dbB, {
        commandKind: "file.updated",
        idempotencyKey: "idem-1",
        nowMs: 2000,
        project: () => {
          projectionRuns += 1
          return 99
        },
        effects: [{ effectType: "l1.reindex_files", dedupKey: "src/a.ts", payload: { rev: 2 } }],
      })
      expect(duplicate.deduplicated).toBe(true)
      expect(duplicate.commandId).toBe(first.commandId)
      expect(projectionRuns).toBe(1)
    } finally {
      if (dbA.inTransaction) dbA.exec("ROLLBACK;")
      dbA.close()
      dbB.close()
    }
  })

  test("coalesces burst pending (effect_type, dedup_key) writes to 1 row AND allows re-enqueue after completed or dead_letter without collision", () => {
    const root = makeTempDir()
    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const db = initSyncDatabase(dbPath)
    try {
      // Burst of 5 duplicate pending writes coalesces into 1 pending row with latest payload.
      const first = enqueueEffect(db, {
        effectType: "l1.reindex_files",
        dedupKey: "src/foo.ts",
        payload: { rev: 1 },
        nowMs: 100,
      })
      expect(first.coalesced).toBe(false)

      for (let rev = 2; rev <= 5; rev++) {
        const next = enqueueEffect(db, {
          effectType: "l1.reindex_files",
          dedupKey: "src/foo.ts",
          payload: { rev },
          nowMs: 100 + rev * 10,
        })
        expect(next.coalesced).toBe(true)
        expect(next.effectId).toBe(first.effectId)
      }

      const pendingRows = db
        .query("SELECT * FROM effect_outbox WHERE effect_type = 'l1.reindex_files' AND dedup_key = 'src/foo.ts'")
        .all() as Array<{ effect_id: string; payload_json: string; status: string; updated_at: number }>
      expect(pendingRows).toHaveLength(1)
      expect(JSON.parse(pendingRows[0]!.payload_json)).toEqual({ rev: 5 })
      expect(pendingRows[0]!.updated_at).toBe(150)

      // Complete the leased row, then re-enqueue the exact same (effect_type, dedup_key).
      const leased = leaseNextEffect(db, { leaseOwner: "worker-1", nowMs: 200 })
      expect(leased?.effect_id).toBe(first.effectId)
      const completed = completeEffect(db, leased!.effect_id, { leaseOwner: "worker-1", nowMs: 250 })
      expect(completed?.status).toBe("completed")

      const afterComplete = enqueueEffect(db, {
        effectType: "l1.reindex_files",
        dedupKey: "src/foo.ts",
        payload: { rev: 6 },
        nowMs: 300,
      })
      expect(afterComplete.coalesced).toBe(false)
      expect(afterComplete.effectId).not.toBe(first.effectId)

      // Fail that second row 3 times -> dead_letter, then re-enqueue the exact same (effect_type, dedup_key) cleanly.
      for (let attempt = 1; attempt <= DEFAULT_OUTBOX_MAX_ATTEMPTS; attempt++) {
        const l = leaseNextEffect(db, { leaseOwner: "worker-1", nowMs: 300 + attempt * 10 })
        expect(l?.effect_id).toBe(afterComplete.effectId)
        const f = failEffect(db, l!.effect_id, {
          leaseOwner: "worker-1",
          nowMs: 305 + attempt * 10,
          error: `boom-${attempt}`,
        })
        expect(f.attemptCount).toBe(attempt)
        expect(f.deadLettered).toBe(attempt === DEFAULT_OUTBOX_MAX_ATTEMPTS)
      }

      const afterDeadLetter = enqueueEffect(db, {
        effectType: "l1.reindex_files",
        dedupKey: "src/foo.ts",
        payload: { rev: 7 },
        nowMs: 500,
      })
      expect(afterDeadLetter.coalesced).toBe(false)
      expect(afterDeadLetter.effectId).not.toBe(afterComplete.effectId)

      const allStatuses = (
        db
          .query(
            "SELECT status FROM effect_outbox WHERE effect_type = 'l1.reindex_files' AND dedup_key = 'src/foo.ts' ORDER BY created_at ASC",
          )
          .all() as Array<{ status: string }>
      ).map((r) => r.status)
      expect(allStatuses).toEqual(["completed", "dead_letter", "pending"])

      expect(() =>
        enqueueEffect(db, { effectType: "   ", dedupKey: "k", payload: {} }),
      ).toThrow(OutboxValidationError)
    } finally {
      db.close()
    }
  })

  test("enforces max_attempts = 3 -> dead_letter surfaced read-only, 30 s lease expiration recovery, and outside-lock execution", async () => {
    const root = makeTempDir()
    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const missingPath = path.join(root, ".session-archive", "missing.sqlite")
    expect(listDeadLetterEffects(missingPath)).toEqual([])

    const db = initSyncDatabase(dbPath)
    try {
      const enq = enqueueEffect(db, {
        effectType: "l2.drift_audit",
        dedupKey: "workspace",
        payload: { scope: "all" },
        nowMs: 10_000,
      })

      // Default lease duration is 30 s.
      const leased = leaseNextEffect(db, { leaseOwner: "worker-dead", nowMs: 10_000 })
      expect(leased).not.toBeNull()
      expect(leased!.lease_expires_at).toBe(10_000 + DEFAULT_OUTBOX_LEASE_MS)
      expect(leased!.status).toBe("leased")

      // Before 30 s expiry, another worker gets nothing.
      expect(leaseNextEffect(db, { leaseOwner: "worker-2", nowMs: 39_999 })).toBeNull()
      expect(reclaimExpiredLeases(db, { nowMs: 39_999 })).toBe(0)

      // At 30 s expiry (40_000), expired lease reclaims to runnable with attempt_count incremented to 1.
      expect(reclaimExpiredLeases(db, { nowMs: 40_000 })).toBe(1)
      const reclaimed = leaseNextEffect(db, { leaseOwner: "worker-2", nowMs: 40_001 })
      expect(reclaimed?.effect_id).toBe(enq.effectId)
      expect(reclaimed?.lease_owner).toBe("worker-2")
      expect(reclaimed?.attempt_count).toBe(1)

      // Also verify reclaiming/failing does not collide if a newer pending row arrived while leased!
      const newerPending = enqueueEffect(db, {
        effectType: "l2.drift_audit",
        dedupKey: "workspace",
        payload: { scope: "newer" },
        nowMs: 40_500,
      })
      expect(newerPending.coalesced).toBe(false)
      const failWithNewer = failEffect(db, reclaimed!.effect_id, {
        leaseOwner: "worker-2",
        nowMs: 40_600,
        error: "transient failure while newer pending existed",
      })
      expect(failWithNewer.deadLettered).toBe(false)
      expect(failWithNewer.attemptCount).toBe(2)

      // Re-lease the surviving newer pending row (carrying attempt_count = 2), fail once more -> dead_letter!
      const secondTry = leaseNextEffect(db, { leaseOwner: "worker-2", nowMs: 41_000 })
      expect(secondTry?.effect_id).toBe(newerPending.effectId)
      expect(secondTry?.attempt_count).toBe(2)
      const f3 = failEffect(db, secondTry!.effect_id, { leaseOwner: "worker-2", nowMs: 41_100 })
      expect(f3.deadLettered).toBe(true)
      expect(f3.attemptCount).toBe(3)
      expect(f3.row?.status).toBe("dead_letter")
    } finally {
      db.close()
    }

    // listDeadLetterEffects works on a path strictly read-only.
    const deadLetters = listDeadLetterEffects(dbPath)
    expect(deadLetters).toHaveLength(1)
    expect(deadLetters[0]!.status).toBe("dead_letter")
    expect(deadLetters[0]!.attempt_count).toBe(3)

    // runEffectWorkerOnce executes side-effect handler OUTSIDE DB locks and OUTSIDE .writer.lock!
    commitWithOutboxLocked(dbPath, {
      commandKind: "test.side_effect",
      effects: [{ effectType: "l4.embed_items", dedupKey: "doc-1", payload: { id: "doc-1" } }],
    })
    const lockPath = writerLockPathForDb(dbPath)
    let lockExistedDuringHandler = true
    const runRes = await runEffectWorkerOnce(
      dbPath,
      async (effect) => {
        lockExistedDuringHandler = existsSync(lockPath)
        // A concurrent writer can commit while this side-effect handler runs!
        commitWithOutboxLocked(dbPath, {
          commandKind: "concurrent.during.effect",
          effects: [{ effectType: "l3.ref_check", dedupKey: "pins", payload: { from: effect.effect_id } }],
        })
      },
      { leaseOwner: "worker-async", effectTypes: ["l4.embed_items"] },
    )
    expect(runRes.processed).toBe(true)
    expect(runRes.outcome).toBe("completed")
    expect(lockExistedDuringHandler).toBe(false)
    expect(existsSync(lockPath)).toBe(false)
  })

  test("reclaiming 3 expired leases without failEffect transitions a poison-pill effect to dead_letter", () => {
    const root = makeTempDir()
    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const db = initSyncDatabase(dbPath)
    try {
      const enq = enqueueEffect(db, {
        effectType: "l1.reindex_files",
        dedupKey: "poison-pill.ts",
        payload: { file: "poison-pill.ts" },
        nowMs: 1_000,
      })

      let now = 1_000
      for (let attempt = 1; attempt <= DEFAULT_OUTBOX_MAX_ATTEMPTS; attempt++) {
        const leased = leaseNextEffect(db, { leaseOwner: `crash-worker-${attempt}`, nowMs: now })
        expect(leased?.effect_id).toBe(enq.effectId)
        expect(leased?.attempt_count).toBe(attempt - 1)
        now += DEFAULT_OUTBOX_LEASE_MS
        expect(reclaimExpiredLeases(db, { nowMs: now })).toBe(1)
        now += 1
      }

      // After 3 expired leases, effect is dead_letter and no longer leasable.
      expect(leaseNextEffect(db, { leaseOwner: "worker-4", nowMs: now })).toBeNull()
      const deadLetters = listDeadLetterEffects(db)
      expect(deadLetters).toHaveLength(1)
      expect(deadLetters[0]!.effect_id).toBe(enq.effectId)
      expect(deadLetters[0]!.status).toBe("dead_letter")
      expect(deadLetters[0]!.attempt_count).toBe(DEFAULT_OUTBOX_MAX_ATTEMPTS)
      expect(deadLetters[0]!.lease_owner).toBeNull()
      expect(deadLetters[0]!.lease_expires_at).toBeNull()
    } finally {
      db.close()
    }
  })

  test("runEffectWorkerOnce reports outcome 'lease_lost' when another worker reclaims an expired lease mid-handler", async () => {
    const root = makeTempDir()
    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    commitWithOutboxLocked(dbPath, {
      commandKind: "test.lease_lost_complete",
      effects: [{ effectType: "l4.embed_items", dedupKey: "slow-complete", payload: { id: 1 } }],
    })

    let now = 10_000
    let worker2Outcome: string | undefined
    const worker1Complete = await runEffectWorkerOnce(
      dbPath,
      async () => {
        now += DEFAULT_OUTBOX_LEASE_MS + 1
        const worker2 = await runEffectWorkerOnce(
          dbPath,
          async () => {},
          { leaseOwner: "worker-2", nowMs: () => now, effectTypes: ["l4.embed_items"] },
        )
        worker2Outcome = worker2.outcome
      },
      { leaseOwner: "worker-1", nowMs: () => now, effectTypes: ["l4.embed_items"] },
    )
    expect(worker2Outcome).toBe("completed")
    expect(worker1Complete.processed).toBe(true)
    expect(worker1Complete.outcome).toBe("lease_lost")

    // Also prove throwing after lease loss reports 'lease_lost' instead of 'retried' and preserves worker-2's lease.
    commitWithOutboxLocked(dbPath, {
      commandKind: "test.lease_lost_fail",
      effects: [{ effectType: "l4.embed_items", dedupKey: "slow-fail", payload: { id: 2 } }],
    })
    let reclaimedByWorker2 = false
    const worker1Fail = await runEffectWorkerOnce(
      dbPath,
      async () => {
        now += DEFAULT_OUTBOX_LEASE_MS + 1
        const db = initSyncDatabase(dbPath)
        try {
          const w2Lease = leaseNextEffect(db, {
            leaseOwner: "worker-2",
            nowMs: now,
            effectTypes: ["l4.embed_items"],
          })
          reclaimedByWorker2 = w2Lease?.lease_owner === "worker-2"
        } finally {
          db.close()
        }
        throw new Error("handler failed after losing lease")
      },
      { leaseOwner: "worker-1", nowMs: () => now, effectTypes: ["l4.embed_items"] },
    )
    expect(reclaimedByWorker2).toBe(true)
    expect(worker1Fail.processed).toBe(true)
    expect(worker1Fail.outcome).toBe("lease_lost")
  })

  test("listDeadLetterEffects returns [] when effect_outbox table is absent but propagates real SQLite errors", () => {
    const emptyDb = new Database(":memory:")
    try {
      expect(listDeadLetterEffects(emptyDb)).toEqual([])
    } finally {
      emptyDb.close()
    }
    expect(() => listDeadLetterEffects(emptyDb)).toThrow()
  })
})

describe("CTL0-04 WAL stress & LOC gates: concurrent writers + 50 { readonly: true } readers with 0 SQLITE_BUSY", () => {
  test("concurrent writers + 50 { readonly: true } readers suffer 0 SQLITE_BUSY errors", async () => {
    const root = makeTempDir()
    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const initDb = initSyncDatabase(dbPath)
    initDb.close()

    let sqliteBusyErrors = 0
    let writesCommitted = 0
    let readsSucceeded = 0

    const writerTasks = Array.from({ length: 12 }, (_, idx) =>
      Promise.resolve().then(async () => {
        await Bun.sleep(idx % 4)
        try {
          await withWriterLockAsync(
            writerLockPathForDb(dbPath),
            () => {
              const db = initSyncDatabase(dbPath)
              try {
                commitWithOutbox(db, {
                  commandKind: "stress.write",
                  idempotencyKey: `stress-${idx}`,
                  effects: [
                    {
                      effectType: "l1.reindex_files",
                      dedupKey: `src/file_${idx % 3}.ts`,
                      payload: { idx },
                    },
                  ],
                })
                writesCommitted += 1
              } finally {
                db.close()
              }
            },
            { timeoutMs: 5_000, retryDelayMs: 5 },
          )
        } catch (err) {
          if (String(err).includes("SQLITE_BUSY") || String(err).includes("database is locked")) {
            sqliteBusyErrors += 1
          } else {
            throw err
          }
        }
      }),
    )

    const readerTasks = Array.from({ length: 50 }, (_, idx) =>
      Promise.resolve().then(async () => {
        if (idx % 5 === 0) await Bun.sleep(1)
        const ro = openReadOnlyIndexDatabase(dbPath)
        try {
          const receipts = ro.query("SELECT COUNT(*) AS n FROM command_receipt").get() as { n: number }
          const outbox = ro.query("SELECT COUNT(*) AS n FROM effect_outbox").get() as { n: number }
          expect(receipts.n).toBeGreaterThanOrEqual(0)
          expect(outbox.n).toBeGreaterThanOrEqual(0)
          readsSucceeded += 1
        } catch (err) {
          if (String(err).includes("SQLITE_BUSY") || String(err).includes("database is locked")) {
            sqliteBusyErrors += 1
          } else {
            throw err
          }
        } finally {
          ro.close()
        }
      }),
    )

    await Promise.all([...writerTasks, ...readerTasks])

    expect(sqliteBusyErrors).toBe(0)
    expect(writesCommitted).toBe(12)
    expect(readsSucceeded).toBe(50)
    expect(existsSync(writerLockPathForDb(dbPath))).toBe(false)

    const verifyRo = openReadOnlyIndexDatabase(dbPath)
    try {
      const receiptCount = (verifyRo.query("SELECT COUNT(*) AS n FROM command_receipt").get() as { n: number }).n
      const pendingCount = (
        verifyRo.query("SELECT COUNT(*) AS n FROM effect_outbox WHERE status = 'pending'").get() as { n: number }
      ).n
      expect(receiptCount).toBe(12)
      expect(pendingCount).toBe(3) // 12 writes across 3 dedup keys coalesced to 3 pending rows!
    } finally {
      verifyRo.close()
    }
  })

  test("cross-process .writer.lock serializes concurrent Bun writer processes and writeIncrementalIndex honors live lock", async () => {
    const root = makeTempDir()
    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const initDb = initSyncDatabase(dbPath)
    initDb.close()

    // Live lock causes writeIncrementalIndex to throw WriterLockBusyError within bounded timeout.
    const lockHandle = acquireWriterLock(writerLockPathForDb(dbPath), { timeoutMs: 100 })
    try {
      expect(() =>
        writeIncrementalIndex(
          dbPath,
          {
            isCold: true,
            rootID: "ses_locked",
            sessions: [],
            delegations: [],
            messages: [],
            toolCalls: [],
            compactions: [],
            instructions: [],
            kvBindings: [],
            kvForeignIndex: [],
            kvContextPrunes: [],
            delegationTurns: [],
            fileReads: [],
            skillLoads: [],
            fileTouches: [],
            snapshotArtifacts: [],
            spillArtifacts: [],
            watermarks: [],
            fileCount: 0,
          },
          { timeoutMs: 40, retryDelayMs: 10 },
        ),
      ).toThrow(WriterLockBusyError)
    } finally {
      lockHandle.release()
    }

    // Two concurrent OS processes racing on the same index.sqlite serialize cleanly via .writer.lock.
    const outboxModule = path.resolve(import.meta.dir, "..", "src/honeycomb/outbox-repo.ts")
    const workerScript = (workerId: string) => `
      import { commitWithOutboxLocked } from ${JSON.stringify(outboxModule)};
      for (let i = 0; i < 6; i++) {
        commitWithOutboxLocked(${JSON.stringify(dbPath)}, {
          commandKind: "proc.write",
          idempotencyKey: "${workerId}-" + i,
          effects: [{ effectType: "l1.reindex_files", dedupKey: "shared.ts", payload: { worker: "${workerId}", i } }],
        });
      }
    `
    const procA = Bun.spawn(["bun", "-e", workerScript("pA")], { stdout: "pipe", stderr: "pipe" })
    const procB = Bun.spawn(["bun", "-e", workerScript("pB")], { stdout: "pipe", stderr: "pipe" })
    const [codeA, codeB] = await Promise.all([procA.exited, procB.exited])
    const errA = await new Response(procA.stderr).text()
    const errB = await new Response(procB.stderr).text()
    expect(errA).toBe("")
    expect(errB).toBe("")
    expect(codeA).toBe(0)
    expect(codeB).toBe(0)
    expect(existsSync(writerLockPathForDb(dbPath))).toBe(false)

    const ro = openReadOnlyIndexDatabase(dbPath)
    try {
      const receipts = (ro.query("SELECT COUNT(*) AS n FROM command_receipt").get() as { n: number }).n
      const pending = (ro.query("SELECT COUNT(*) AS n FROM effect_outbox WHERE status = 'pending'").get() as { n: number }).n
      expect(receipts).toBe(12)
      expect(pending).toBe(1) // All 12 cross-process writes on shared.ts coalesced cleanly to 1 pending row.
    } finally {
      ro.close()
    }
  })

  test("REQ-CTL-04 LOC ceiling: split honeycomb modules are < 600 LOC and src/archive/index-db.ts barrel is < 150 LOC", () => {
    const repoRoot = path.resolve(import.meta.dir, "..")
    expect(countLoc(path.join(repoRoot, "src/honeycomb/schema-ddl.ts"))).toBeLessThan(600)
    expect(countLoc(path.join(repoRoot, "src/honeycomb/watermark-repo.ts"))).toBeLessThan(600)
    expect(countLoc(path.join(repoRoot, "src/honeycomb/outbox-repo.ts"))).toBeLessThan(600)
    expect(countLoc(path.join(repoRoot, "src/archive/index-db.ts"))).toBeLessThan(150)
  })
})
