import { existsSync, mkdirSync } from "node:fs"
import path from "node:path"
import type { Plugin } from "@opencode/plugin"
import { persist, persistProject, sqliteSource, type PersistReport } from "../archive/index.ts"
import { normalizeRepoPath } from "../archive/primitives.ts"
import { ensureTraceSchema, markSignalConsumed, persistTrace } from "../changes/store.ts"
import { buildTrace } from "../changes/trace.ts"
import { L2_DRIFT_AUDIT_EFFECT_TYPE, processL2DriftOutboxEffect } from "../governance/frontmatter-graph.ts"
import {
  computeCodebasePageRank,
  ensureCochangeSchema,
  ensureCodeGraphSchema,
  indexCodebase,
  indexSingleFileSkeleton,
  mineGitCochange,
} from "../honeycomb/index.ts"
import {
  commitWithOutbox,
  runEffectWorkerOnce,
  withWriterLockAsync,
  writerLockPathForDb,
  type CommitWithOutboxInput,
  type EffectOutboxRow,
} from "../honeycomb/outbox-repo.ts"
import { initSyncDatabase } from "../honeycomb/schema-ddl.ts"
import { L3_REF_CHECK_EFFECT_TYPE, processL3RefCheckOutboxEffect } from "../kb/reference-pins.ts"
import { SUBSTRATE_UPDATED_EVENT } from "../rpc.ts"
import {
  ensureContinuitySchema,
  ensureSemanticDigestSchema,
  materializeSemanticDigests,
  reconcileProvenanceStaleness,
  resolveDefaultSessionId,
  type WorkingSetValve,
} from "../viewports/index.ts"

export interface PendingSignal {
  readonly id: string
  readonly text: string
  consumed: boolean
}

export interface RpcEmitHandle {
  emit?: (event: string, data: Record<string, unknown>) => void
  events?: { emit?: (event: string, data: Record<string, unknown>) => void }
}

export interface BackgroundWorkerConfig {
  readonly canonicalRoot: string
  readonly activeWorktreeRoot: string
  readonly projectID: string
  readonly archiveDir: string
  readonly dir?: string
  readonly dbPath: string
  readonly indexDbPath: string
  readonly valve: WorkingSetValve
  readonly pendingSignals: Map<string, PendingSignal>
  readonly getRpcHandle: () => RpcEmitHandle | null
  readonly publishOnboarding?: (sessionID: string, value: string) => Promise<void>
}

export interface BackgroundSyncOptions {
  readonly sessionID?: string
  readonly scope?: "session" | "project" | "all-projects"
}

export interface SubstrateBackgroundWorker {
  scheduleBlobFlush(): void
  enqueueFileReindex(sessionID: string, rawPaths: readonly string[]): void
  syncSession(options?: BackgroundSyncOptions): Promise<{ readonly report?: PersistReport; readonly sessionID: string }>
  subscribeHostEvents(ctx: Plugin.Context): Promise<() => void>
}

function buildOnboardingSummary(params: {
  readonly sessionID: string
  readonly projectRoot: string
  readonly filesReadCount: number
  readonly filesModifiedCount: number
  readonly signalText?: string | null
}): string {
  const lines = [
    `## Substrate Session Context · \`${params.sessionID}\``,
    `- Workspace: \`${params.projectRoot}\``,
    `- Working-set ledger: ${params.filesReadCount} read, ${params.filesModifiedCount} modified`,
    "- Tools: `substrate.intel` (`overview|impact|similar|drift`), `substrate.trace` (`package|leaf`), `substrate.recall` (`query|timeline|provenance|compaction|status`), `substrate.resolve` (`blob|ref`), `substrate.valve` (`prune|status|reset`), `substrate.gov` (`audit|verify`).",
  ]
  if (params.signalText) lines.push(`- Live change signal: ${params.signalText}`)
  return lines.join("\n")
}

export function createBackgroundWorker(config: BackgroundWorkerConfig): SubstrateBackgroundWorker {
  const lastHeadBySession = new Map<string, string>()
  const dirtyFilesQueue = new Set<string>()
  let blobFlushScheduled = false
  let serialChain: Promise<unknown> = Promise.resolve()

  const emitRpc = (payload: Record<string, unknown>): void => {
    const handle = config.getRpcHandle()
    handle?.events?.emit?.(SUBSTRATE_UPDATED_EVENT, payload)
    handle?.emit?.(SUBSTRATE_UPDATED_EVENT, payload)
  }

  const flushBlobsSafe = (): void => {
    if (config.valve.getPendingBlobs().length === 0) return
    try {
      mkdirSync(config.archiveDir, { recursive: true })
      config.valve.flushPendingBlobs(config.archiveDir)
    } catch {
      // Non-fatal background flush error
    }
  }

  const scheduleBlobFlush = (): void => {
    if (blobFlushScheduled) return
    blobFlushScheduled = true
    queueMicrotask(() => {
      blobFlushScheduled = false
      flushBlobsSafe()
    })
  }

  const commitOutboxAsync = (input: CommitWithOutboxInput) =>
    withWriterLockAsync(writerLockPathForDb(config.indexDbPath), () => {
      const db = initSyncDatabase(config.indexDbPath)
      try {
        return commitWithOutbox(db, input)
      } finally {
        db.close()
      }
    })

  const enqueueFileReindex = (sessionID: string, rawPaths: readonly string[]): void => {
    const normalized = rawPaths
      .map((p) => normalizeRepoPath(p, config.activeWorktreeRoot))
      .filter((p) => p.length > 0)
    if (normalized.length === 0) return
    if (!existsSync(config.indexDbPath)) {
      for (const p of normalized) dirtyFilesQueue.add(p)
      return
    }
    serialChain = serialChain
      .then(() =>
        commitOutboxAsync({
          commandKind: "l1.enqueue_reindex",
          effects: normalized.map((relPath) => ({
            effectType: "l1.reindex_files",
            dedupKey: relPath,
            payload: { sessionID, path: relPath },
          })),
        }),
      )
      .catch(() => {})
  }

  const drainOutboxSafe = async (): Promise<void> => {
    if (!existsSync(config.indexDbPath)) return
    const leaseOwner = `worker:${process.pid}`
    for (let i = 0; i < 8; i++) {
      const step = await runEffectWorkerOnce(
        config.indexDbPath,
        async (effect: EffectOutboxRow) => {
          const payload = JSON.parse(effect.payload_json || "{}") as { path?: string }
          if (effect.effect_type === "l1.reindex_files" && payload.path) {
            await withWriterLockAsync(writerLockPathForDb(config.indexDbPath), () => {
              const db = initSyncDatabase(config.indexDbPath)
              try {
                ensureCodeGraphSchema(db)
                indexSingleFileSkeleton(db, config.activeWorktreeRoot, payload.path!)
                computeCodebasePageRank(db)
              } finally {
                db.close()
              }
            })
          } else if (effect.effect_type === "l1.git_cochange" && existsSync(path.join(config.activeWorktreeRoot, ".git"))) {
            await withWriterLockAsync(writerLockPathForDb(config.indexDbPath), () => {
              const db = initSyncDatabase(config.indexDbPath)
              try {
                ensureCochangeSchema(db)
                mineGitCochange(db, config.activeWorktreeRoot)
              } finally {
                db.close()
              }
            })
          } else if (effect.effect_type === L2_DRIFT_AUDIT_EFFECT_TYPE) {
            await withWriterLockAsync(writerLockPathForDb(config.indexDbPath), () => {
              const db = initSyncDatabase(config.indexDbPath)
              try {
                processL2DriftOutboxEffect(db, effect, config.activeWorktreeRoot)
              } finally {
                db.close()
              }
            })
          } else if (effect.effect_type === L3_REF_CHECK_EFFECT_TYPE) {
            processL3RefCheckOutboxEffect(effect, config.activeWorktreeRoot)
          }
        },
        { leaseOwner },
      )
      if (!step.processed) break
    }
  }

  const runSyncCore = async (
    options: BackgroundSyncOptions = {},
  ): Promise<{ readonly report?: PersistReport; readonly sessionID: string }> => {
    flushBlobsSafe()
    mkdirSync(config.archiveDir, { recursive: true })
    let report: PersistReport | undefined
    let resolvedSessionID = options.sessionID ?? ""
    let signalText: string | null = null

    // persist() / persistProject() acquire .writer.lock internally via writeIncrementalIndex;
    // keep them outside our post-persist lock to avoid self-deadlock on the same process.
    if (existsSync(config.dbPath)) {
      try {
        const source = sqliteSource(config.dbPath)
        try {
          if (options.scope === "project" || options.scope === "all-projects") {
            await persistProject(
              {
                sessionID: options.sessionID,
                projectID: config.projectID,
                projectRoot: config.canonicalRoot,
                dir: config.dir,
                scope: options.scope,
              },
              source,
            )
          } else if (options.sessionID) {
            report = persist(
              {
                sessionID: options.sessionID,
                projectID: config.projectID,
                projectRoot: config.canonicalRoot,
                dir: config.dir,
              },
              source,
            )
            resolvedSessionID = report.rootID
          }
        } finally {
          source.close()
        }
      } catch {
        // Best-effort host DB ingestion when session is not yet populated
      }
    }

    await withWriterLockAsync(writerLockPathForDb(config.indexDbPath), async () => {
      const db = initSyncDatabase(config.indexDbPath)
      try {
        ensureSemanticDigestSchema(db)
        ensureContinuitySchema(db)
        ensureCodeGraphSchema(db)
        ensureCochangeSchema(db)
        if (!resolvedSessionID) {
          resolvedSessionID = resolveDefaultSessionId(db, options.sessionID).sessionId
        }
        if (existsSync(config.activeWorktreeRoot)) {
          try {
            indexCodebase(db, config.activeWorktreeRoot)
            computeCodebasePageRank(db)
            dirtyFilesQueue.clear()
          } catch {}
          if (existsSync(path.join(config.activeWorktreeRoot, ".git"))) {
            try {
              mineGitCochange(db, config.activeWorktreeRoot)
            } catch {}
          }
        }
        try {
          materializeSemanticDigests(db, { archiveDir: config.archiveDir, canonicalRoot: config.activeWorktreeRoot })
        } catch {}
        try {
          reconcileProvenanceStaleness(db, config.activeWorktreeRoot, resolvedSessionID || undefined)
        } catch {}

        if (resolvedSessionID && resolvedSessionID !== "unknown") {
          try {
            const trace = buildTrace({
              root: config.activeWorktreeRoot,
              hostDbPath: config.dbPath,
              sessionID: resolvedSessionID,
              archiveDbPath: config.indexDbPath,
            })
            const head = trace.change.base || ""
            const prevHead = lastHeadBySession.get(resolvedSessionID)
            lastHeadBySession.set(resolvedSessionID, head)
            const finalTrace =
              trace.change.counts.material === 0 && prevHead && head && prevHead !== head
                ? buildTrace({
                    root: config.activeWorktreeRoot,
                    hostDbPath: config.dbPath,
                    sessionID: resolvedSessionID,
                    commit: head,
                    archiveDbPath: config.indexDbPath,
                  })
                : trace
            if (finalTrace.signal) {
              signalText = finalTrace.signal
              ensureTraceSchema(db)
              const prev = config.pendingSignals.get(resolvedSessionID)
              if (prev?.consumed) markSignalConsumed(db, resolvedSessionID, prev.id)
              const stored = persistTrace(db, finalTrace.change, finalTrace.signal)
              const alreadyConsumed = (prev?.id === finalTrace.change.id && prev.consumed) || stored.alreadyConsumed
              config.pendingSignals.set(resolvedSessionID, {
                id: finalTrace.change.id,
                text: finalTrace.signal,
                consumed: alreadyConsumed,
              })
              emitRpc({
                sessionID: resolvedSessionID,
                action: "trace",
                changeId: finalTrace.change.id,
                updatedAt: new Date().toISOString(),
              })
            }
          } catch {}
        }
      } finally {
        db.close()
      }
    })

    if (dirtyFilesQueue.size > 0) {
      const pending = [...dirtyFilesQueue]
      dirtyFilesQueue.clear()
      try {
        await commitOutboxAsync({
          commandKind: "l1.flush_dirty",
          effects: pending.map((relPath) => ({
            effectType: "l1.reindex_files",
            dedupKey: relPath,
            payload: { sessionID: resolvedSessionID, path: relPath },
          })),
        })
      } catch {}
    }

    await drainOutboxSafe()

    emitRpc({
      sessionID: resolvedSessionID || undefined,
      action: "idle",
      updatedAt: new Date().toISOString(),
    })

    if (config.publishOnboarding && resolvedSessionID && resolvedSessionID !== "unknown") {
      try {
        const status = config.valve.status(resolvedSessionID)
        await config.publishOnboarding(
          resolvedSessionID,
          buildOnboardingSummary({
            sessionID: resolvedSessionID,
            projectRoot: config.activeWorktreeRoot,
            filesReadCount: status.filesRead.length,
            filesModifiedCount: status.filesModified.length,
            signalText,
          }),
        )
      } catch {}
    }

    return { report, sessionID: resolvedSessionID || "unknown" }
  }

  const syncSession = (options?: BackgroundSyncOptions) => {
    const next = serialChain.then(() => runSyncCore(options))
    serialChain = next.catch(() => {})
    return next
  }

  const handleSubscribedEvent = async (event: unknown): Promise<void> => {
    const evtAny = event as {
      type?: string
      sessionID?: string
      status?: { type?: string }
      properties?: { sessionID?: string; status?: { type?: string } }
      data?: { sessionID?: string; status?: { type?: string } }
    }
    const eventType = String(evtAny?.type ?? "")
    const statusType = evtAny?.properties?.status?.type ?? evtAny?.data?.status?.type ?? evtAny?.status?.type
    const isIdle = eventType === "session.idle" || (eventType === "session.status" && statusType === "idle")
    if (!isIdle) return
    const sessionID = evtAny?.properties?.sessionID ?? evtAny?.data?.sessionID ?? evtAny?.sessionID
    await syncSession({ sessionID })
  }

  const subscribeHostEvents = async (ctx: Plugin.Context): Promise<() => void> => {
    const controller = new AbortController()
    if (typeof ctx.event?.subscribe !== "function") return () => controller.abort()
    const subResult = await ctx.event.subscribe({ types: ["session.status", "session.idle"], signal: controller.signal })
    let iterator: AsyncIterator<unknown> | null = null
    if (subResult && typeof (subResult as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function") {
      iterator = (subResult as AsyncIterable<unknown>)[Symbol.asyncIterator]()
      void (async () => {
        try {
          while (!controller.signal.aborted) {
            const step = await iterator!.next()
            if (step.done || controller.signal.aborted) break
            await handleSubscribedEvent(step.value)
          }
        } catch {
          // Event stream closed or aborted
        }
      })()
    }
    return () => {
      controller.abort()
      void iterator?.return?.()
    }
  }

  return { scheduleBlobFlush, enqueueFileReindex, syncSession, subscribeHostEvents }
}
