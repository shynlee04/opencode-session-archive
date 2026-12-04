// hivemind-substrate — Thin OpenCode V2 Control Plane plugin shell (< 250 LOC).
// Host supplies "@opencode/plugin" at runtime; imports here stay strictly `import type`.

import path from "node:path"
import type { Plugin } from "@opencode/plugin"
import { persist, sqliteSource } from "./archive/index.ts"
import { estimateTokens } from "./archive/primitives.ts"
import { ValidationError, buildSubstrateSnapshotFromDb, withReadOnlyIndexDb, type OutputFormat } from "./cli-renderers.ts"
import { buildSubstrateSnapshot, executeSubstrateAction } from "./cli.ts"
import {
  buildJitReadSkeletonFooter, computeCodebasePageRank, indexCodebase, mineGitCochange,
  queryCochangeCouplings, readAstSkeleton, readSymbolSlice, renderCochangeWarnings, renderRepoMap,
} from "./honeycomb/index.ts"
import { createBackgroundWorker, type PendingSignal, type RpcEmitHandle } from "./opencode/background-worker.ts"
import { registerCockpitRpc, type CockpitRpcEmitHandle } from "./opencode/cockpit-rpc.ts"
import { createHostOnboardingPublisher, registerLifecycleHooks } from "./opencode/lifecycle-hooks.ts"
import { registerSubstrateTools } from "./opencode/tool-router.ts"
import {
  COCKPIT_RPC_ID, SUBSTRATE_RPC_ID, cockpitRpcContract, substrateRpcContract,
  type SubstrateActionInput, type SubstrateSnapshotInput,
} from "./rpc.ts"
import {
  WorkingSetValve, applyContextHookInMemory, buildCompactionContinuationPacket, buildImplementorViewportBrief,
  computeStepWatermark, materializeSemanticDigests, querySubstrateContinuity, queryVibeNavigation,
  reconcileProvenanceStaleness, renderIntentTimeline, renderProvenanceReport, resolveDefaultSessionId, resolvePromptBlob,
} from "./viewports/index.ts"
import { formatVerificationGateLabel, renderProvenanceViewport } from "./viewports/continuity.ts"

export type { OutputFormat }
export {
  COCKPIT_RPC_ID, SUBSTRATE_RPC_ID, ValidationError, WorkingSetValve, applyContextHookInMemory, buildCompactionContinuationPacket,
  buildImplementorViewportBrief, buildJitReadSkeletonFooter, buildSubstrateSnapshot, cockpitRpcContract, computeCodebasePageRank,
  computeStepWatermark, executeSubstrateAction, formatVerificationGateLabel, indexCodebase, materializeSemanticDigests,
  mineGitCochange, persist, queryCochangeCouplings, querySubstrateContinuity, queryVibeNavigation, readAstSkeleton,
  readSymbolSlice, reconcileProvenanceStaleness, renderCochangeWarnings, renderIntentTimeline, renderProvenanceReport,
  renderProvenanceViewport, renderRepoMap, resolveDefaultSessionId, resolvePromptBlob, sqliteSource, substrateRpcContract,
}

const defaultDbPath = (): string => `${Bun.env.XDG_DATA_HOME ?? `${Bun.env.HOME}/.local/share`}/opencode/opencode.db`

const resolveArchiveDir = (projectRoot: string, dir?: string): string => {
  const resolved = !dir
    ? path.join(projectRoot, ".session-archive")
    : path.isAbsolute(dir) ? path.resolve(dir) : path.resolve(projectRoot, dir)
  if (resolved.split(path.sep).includes(".opencode")) {
    throw new Error(`session-archive: archive directory must not reside inside .opencode/: ${resolved}`)
  }
  return resolved
}

export function createPlugin(): Plugin.Plugin {
  return {
    id: "hivemind-substrate",
    async setup(ctx: Plugin.Context) {
      const dir = typeof ctx.options?.dir === "string" ? ctx.options.dir : undefined
      const dbPath = typeof ctx.options?.dbPath === "string" ? ctx.options.dbPath : defaultDbPath()
      const codemode = ctx.options?.direct !== true
      const loc = (ctx.location ?? {}) as unknown as { project?: { id?: string; canonical?: string }; worktree?: string; directory?: string }
      const canonicalRoot = loc.project?.canonical || loc.worktree || loc.directory || process.cwd()
      const activeWorktreeRoot = loc.worktree || loc.directory || canonicalRoot
      const projectID = loc.project?.id ?? "default"
      const archiveDir = resolveArchiveDir(canonicalRoot, dir)
      const indexDbPath = path.join(archiveDir, "index.sqlite")

      const pendingSignals = new Map<string, PendingSignal>()
      const valve = new WorkingSetValve({
        blobDir: path.join(archiveDir, "blobs"),
        readOnlyArchiveDir: archiveDir,
        persistBlobsToDisk: true,
        canonicalRoot: activeWorktreeRoot,
      })

      let rpcHandle: RpcEmitHandle | null = null
      const publishOnboarding = createHostOnboardingPublisher(ctx)
      const backgroundWorker = createBackgroundWorker({
        canonicalRoot, activeWorktreeRoot, projectID, archiveDir, dir, dbPath, indexDbPath,
        valve, pendingSignals, getRpcHandle: () => rpcHandle, publishOnboarding,
      })

      const { executeValvePrune } = await registerSubstrateTools(ctx, {
        activeWorktreeRoot, dbPath, indexDbPath, codemode, valve, backgroundWorker,
      })

      await registerLifecycleHooks(ctx, {
        activeWorktreeRoot, indexDbPath, valve, pendingSignals, backgroundWorker,
      })

      const readSnapshot = (sessionID?: string) =>
        withReadOnlyIndexDb(indexDbPath, (roDb) =>
          buildSubstrateSnapshotFromDb(roDb, { projectRoot: activeWorktreeRoot, archiveDir, indexDbPath, sessionID }),
        )

      if (typeof ctx.rpc?.register === "function") {
        let cockpitRpc: CockpitRpcEmitHandle | null = null
        let substrateRpc: RpcEmitHandle | null = null
        try {
          cockpitRpc = await registerCockpitRpc(ctx, { activeWorktreeRoot, archiveDir, indexDbPath })
        } catch {
          // Ignore if cockpit RPC is already registered or unsupported in test harness
        }
        try {
          substrateRpc = (await ctx.rpc.register(substrateRpcContract, {
            snapshot: async (input: SubstrateSnapshotInput) => readSnapshot(input?.sessionID),
            action: async (input: SubstrateActionInput) => {
              if (input.action === "sync") {
                await backgroundWorker.syncSession({ sessionID: input.sessionID, scope: input.scope })
                const snap = readSnapshot(input.sessionID)
                const markdown = `## Substrate Sync Complete · \`${snap.resolvedSessionID}\``
                return { ok: true, action: "sync", resolvedSessionID: snap.resolvedSessionID, markdown, tokenEstimate: estimateTokens(markdown), snapshot: snap }
              }
              if (input.action === "prune") {
                const valveRes = await executeValvePrune(
                  { sessionID: input.sessionID, mode: "step-window", keepRecentSteps: input.keepRecentSteps },
                  input.sessionID,
                )
                const snap = readSnapshot(input.sessionID)
                return { ok: true, action: "prune", resolvedSessionID: snap.resolvedSessionID, markdown: valveRes.content, tokenEstimate: estimateTokens(valveRes.content), snapshot: snap }
              }
              return executeSubstrateAction(input, { projectRoot: activeWorktreeRoot, archiveDir, indexDbPath, sessionID: input.sessionID })
            },
          })) as unknown as RpcEmitHandle
        } catch {
          // Ignore if host RPC is already registered or unsupported in test harness
        }
        if (substrateRpc || cockpitRpc) {
          rpcHandle = {
            emit(event, data) {
              const fn = substrateRpc?.events?.emit ?? substrateRpc?.emit
              if (typeof fn === "function") void Promise.resolve(fn(event, data)).catch(() => {})
              const sessionID = typeof data.sessionID === "string" ? data.sessionID : undefined
              const reason = typeof data.action === "string" && data.action.trim().length > 0 ? data.action : "updated"
              cockpitRpc?.emitUpdated(sessionID, reason)
            },
          }
        }
      }

      const stopEvents = await backgroundWorker.subscribeHostEvents(ctx)
      return () => {
        stopEvents()
      }
    },
  }
}

export default createPlugin()
