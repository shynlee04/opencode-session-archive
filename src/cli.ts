import { existsSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import type { Database } from "bun:sqlite"
import { persistProject, sqliteSource } from "./archive/index.ts"
import { estimateTokens, normalizeRepoPath, resolveTargetWorkspace as resolvePrimitiveWorkspace } from "./archive/primitives.ts"
import { buildTrace, renderTraceLeaf, renderTracePackage } from "./changes/trace.ts"
import {
  ValidationError,
  buildCompactionPacketReadOnly,
  buildSubstrateSnapshotFromDb,
  computeLiveFileReadRows,
  renderBriefReadOnly,
  renderCoupledReadOnly,
  renderProvenanceReadOnly,
  renderRecallSearchReadOnly,
  renderRepoMapReadOnly,
  renderSkeletonReadOnly,
  renderStatusReadOnly,
  renderSymbolSliceReadOnly,
  renderTimelineReadOnly,
  resolveSessionIdReadOnly,
  safeQueryAll,
  withReadOnlyIndexDb,
} from "./cli-renderers.ts"
import { runDaemonCliAction } from "./daemon/daemon-ctl.ts"
import { ensureCodeGraphSchema, indexCodebase } from "./honeycomb/ast-skeleton.ts"
import { ensureCochangeSchema, mineGitCochange } from "./honeycomb/cochange.ts"
import { withWriterLockAsync, writerLockPathForDb } from "./honeycomb/outbox-repo.ts"
import { computeCodebasePageRank } from "./honeycomb/pagerank.ts"
import { initSyncDatabase } from "./honeycomb/schema-ddl.ts"
import {
  queryIntelReadOnly,
  runGovernanceBaselineReadOnly,
  type GovAction,
  type IntelAction,
  type RecallAction,
  type ResolveAction,
  type ValveAction,
} from "./opencode/tool-router.ts"
import type { SubstrateActionInput, SubstrateActionKind, SubstrateActionOutput, SubstrateSnapshotOutput } from "./rpc.ts"
import { ensureContinuitySchema, isFreshOrSliceStatus, isSliceStatus, reconcileProvenanceStaleness } from "./viewports/continuity.ts"
import type { PruningMode } from "./viewports/context-hook.ts"
import { ensureSemanticDigestSchema, materializeSemanticDigests } from "./viewports/semantic-digest.ts"
import { WorkingSetValve, renderCompactValveStatus, renderWorkingMemoryManifest } from "./viewports/valve-state.ts"

export { ValidationError }

export interface SubstrateRuntimeContextOptions {
  readonly projectRoot?: string; readonly archiveDir?: string; readonly indexDbPath?: string; readonly sessionID?: string; readonly db?: Database
}
export interface ResolvedTargetWorkspace {
  readonly isExternal: boolean; readonly projectRoot: string; readonly targetRoot: string; readonly relPath: string; readonly absPath: string; readonly indexDbPath: string
}
export interface SubstrateCliOptions {
  readonly projectRoot?: string; readonly archiveDir?: string; readonly dbPath?: string; readonly db?: Database
}
export interface SubstrateCliResult {
  readonly exitCode: number; readonly stdout: string; readonly stderr: string
  readonly snapshot?: SubstrateSnapshotOutput; readonly actionOutput?: SubstrateActionOutput
}

type CliCommand = SubstrateActionKind | "intel" | "recall" | "resolve" | "valve" | "gov" | "snapshot" | "daemon"

const VALID_ACTIONS = new Set<SubstrateActionKind>([
  "status", "sync", "repomap", "skeleton", "slice", "coupled", "provenance", "timeline", "search", "brief", "compaction", "prune", "trace",
])
const VALID_CLI_COMMANDS = new Set<CliCommand>([...VALID_ACTIONS, "intel", "recall", "resolve", "valve", "gov", "snapshot", "daemon"])
type LegacyPruneMode = "manual" | "auto" | "off"
const CANONICAL_VALVE_MODES = new Set<PruningMode>(["step-window", "recent", "initial", "all"])
const LEGACY_PRUNE_MODES = new Set<LegacyPruneMode>(["manual", "auto", "off"])
const SUB_VERBS: Readonly<Record<string, ReadonlySet<string>>> = {
  intel: new Set<IntelAction>(["overview", "impact", "similar", "drift"]),
  recall: new Set<RecallAction>(["query", "timeline", "provenance", "compaction", "status"]),
  resolve: new Set<ResolveAction>(["blob", "ref"]),
  valve: new Set<ValveAction>(["prune", "status", "reset"]),
  gov: new Set<GovAction>(["audit", "verify"]),
  daemon: new Set(["start", "stop", "status"]),
}

function expandHomeDir(inputPath: string): string {
  if (inputPath === "~") return os.homedir()
  return inputPath.startsWith("~/") || inputPath.startsWith("~\\") ? path.join(os.homedir(), inputPath.slice(2)) : inputPath
}

export function resolveTargetWorkspace(targetPath: string | undefined, defaultProjectRoot: string): ResolvedTargetWorkspace {
  const normDefault = path.resolve(defaultProjectRoot)
  if (!targetPath || targetPath.trim().length === 0) {
    return { isExternal: false, projectRoot: normDefault, targetRoot: normDefault, relPath: "", absPath: normDefault, indexDbPath: path.join(normDefault, ".session-archive", "index.sqlite") }
  }
  const expanded = expandHomeDir(targetPath.trim())
  const res = resolvePrimitiveWorkspace(expanded, normDefault)
  const absPath = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(normDefault, expanded)
  return { isExternal: res.isCrossProject, projectRoot: res.targetRoot, targetRoot: res.targetRoot, relPath: res.relPath, absPath, indexDbPath: res.indexDbPath }
}

const defaultHostDbPath = (): string => path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"), "opencode", "opencode.db")

function resolveOptions(first?: Database | SubstrateRuntimeContextOptions, second?: SubstrateRuntimeContextOptions) {
  const callerDb = first && typeof (first as Database).query === "function" ? (first as Database) : undefined
  const raw = callerDb ? (second ?? {}) : ((first as SubstrateRuntimeContextOptions | undefined) ?? second ?? {})
  const projectRoot = raw.projectRoot ?? process.cwd()
  const archiveDir = raw.archiveDir ?? path.join(projectRoot, ".session-archive")
  const indexDbPath = raw.indexDbPath ?? path.join(archiveDir, "index.sqlite")
  return { db: callerDb ?? raw.db ?? null, projectRoot, archiveDir, indexDbPath, sessionID: raw.sessionID }
}

/** Strictly read-only snapshot projection (zero sync-on-read, zero DB writes). */
export function buildSubstrateSnapshot(first?: Database | SubstrateRuntimeContextOptions, second?: SubstrateRuntimeContextOptions): SubstrateSnapshotOutput {
  const { db, projectRoot, archiveDir, indexDbPath, sessionID } = resolveOptions(first, second)
  const opts = { projectRoot, archiveDir, indexDbPath, sessionID }
  return db ? buildSubstrateSnapshotFromDb(db, opts) : withReadOnlyIndexDb(indexDbPath, (roDb) => buildSubstrateSnapshotFromDb(roDb, opts))
}

async function persistHostSessionsOutsideLock(params: { readonly projectRoot: string; readonly archiveDir: string; readonly sessionID?: string; readonly scope?: "session" | "project" | "all-projects" }): Promise<void> {
  const hostDbPath = process.env.OPENCODE_DB_PATH || defaultHostDbPath()
  if (!hostDbPath || !existsSync(hostDbPath)) return
  try {
    const source = sqliteSource(hostDbPath)
    try {
      await persistProject({ projectRoot: params.projectRoot, dir: params.archiveDir, sessionID: params.sessionID, scope: params.scope ?? "project" }, source)
    } finally {
      source.close()
    }
  } catch {}
}

function finalizeSyncInDb(db: Database, projectRoot: string, archiveDir: string, sessionID?: string): void {
  ensureContinuitySchema(db)
  ensureSemanticDigestSchema(db)
  ensureCodeGraphSchema(db)
  ensureCochangeSchema(db)
  if (existsSync(projectRoot)) {
    try { indexCodebase(db, projectRoot); computeCodebasePageRank(db) } catch {}
    if (existsSync(path.join(projectRoot, ".git"))) { try { mineGitCochange(db, projectRoot) } catch {} }
  }
  try { materializeSemanticDigests(db, { archiveDir, canonicalRoot: projectRoot }) } catch {}
  try { reconcileProvenanceStaleness(db, projectRoot, sessionID) } catch {}
}

function withTargetReadOnly<T>(ws: ResolvedTargetWorkspace, defaultDb: Database | null, fn: (targetDb: Database | null, targetRoot: string, relPath: string) => T): T {
  return ws.isExternal ? withReadOnlyIndexDb(ws.indexDbPath, (extDb) => fn(extDb, ws.targetRoot, ws.relPath)) : fn(defaultDb, ws.targetRoot, ws.relPath)
}

export async function executeSubstrateAction(
  first: Database | SubstrateActionInput,
  second?: SubstrateActionInput | SubstrateRuntimeContextOptions,
  third?: SubstrateRuntimeContextOptions,
): Promise<SubstrateActionOutput> {
  const callerDb = first && typeof (first as Database).query === "function" ? (first as Database) : null
  const input = (callerDb ? second : first) as SubstrateActionInput | undefined
  const opts = (callerDb ? third : second) as SubstrateRuntimeContextOptions | undefined
  if (!input || typeof input.action !== "string" || !VALID_ACTIONS.has(input.action)) {
    throw new ValidationError(`Unknown substrate action "${String(input?.action)}"; expected ${[...VALID_ACTIONS].join(" | ")}`, { field: "action" })
  }

  const projectRoot = opts?.projectRoot ?? process.cwd()
  const archiveDir = opts?.archiveDir ?? path.join(projectRoot, ".session-archive")
  const indexDbPath = opts?.indexDbPath ?? path.join(archiveDir, "index.sqlite")
  const explicitSessionID = input.sessionID ?? opts?.sessionID

  if (input.action === "sync") {
    await persistHostSessionsOutsideLock({ projectRoot, archiveDir, sessionID: explicitSessionID, scope: input.scope })
    const formatSync = (rwDb: Database): SubstrateActionOutput => {
      finalizeSyncInDb(rwDb, projectRoot, archiveDir, explicitSessionID)
      const snap = buildSubstrateSnapshotFromDb(rwDb, { projectRoot, archiveDir, indexDbPath, sessionID: explicitSessionID })
      const markdown = [
        `## Substrate Sync Complete · \`${snap.resolvedSessionID}\` (scope=${input.scope ?? "project"})`,
        `- **Project Root:** \`${snap.projectRoot}\``,
        `- **Gate:** ${snap.gateLabel ?? snap.verificationState}`,
        `- **Sessions:** ${snap.counts.rootSessions} root / ${snap.counts.sessions} total`,
        `- **CodeGraph:** ${snap.counts.codeFiles} files, ${snap.counts.codeSymbols} symbols`,
        `- **Git Co-Change:** ${snap.counts.cochangePairs} pairs (${snap.counts.hiddenCochangePairs} HIDDEN)`,
        `- **Working Memory:** ${snap.counts.freshFiles} FRESH (${snap.counts.sliceFiles} SLICE), ${snap.counts.staleFiles} STALE`,
      ].join("\n")
      return { ok: true, action: input.action, resolvedSessionID: snap.resolvedSessionID, markdown, tokenEstimate: estimateTokens(markdown), snapshot: snap }
    }
    const existingDb = callerDb ?? opts?.db
    if (existingDb) return formatSync(existingDb)
    return withWriterLockAsync(writerLockPathForDb(indexDbPath), () => {
      const rwDb = initSyncDatabase(indexDbPath)
      try { return formatSync(rwDb) } finally { rwDb.close() }
    })
  }

  const runReadOnly = (db: Database | null): SubstrateActionOutput => {
    const resolvedSessionID = resolveSessionIdReadOnly(db, explicitSessionID)
    let markdown = ""
    switch (input.action) {
      case "repomap": {
        const ws = resolveTargetWorkspace(input.path ?? input.targetPaths?.[0], projectRoot)
        markdown = withTargetReadOnly(ws, db, (targetDb, targetRoot, relPath) =>
          renderRepoMapReadOnly(targetDb, targetRoot, { focusPaths: relPath ? [relPath] : !ws.isExternal && input.targetPaths?.length ? input.targetPaths : undefined, budgetTokens: input.maxTokens ?? 1000 }),
        )
        break
      }
      case "skeleton": {
        const targetPath = input.path ?? input.targetPaths?.[0]
        if (!targetPath) return { ok: false, action: input.action, resolvedSessionID, markdown: "Error: `skeleton` requires `--path <rel>`.", tokenEstimate: 8 }
        const ws = resolveTargetWorkspace(targetPath, projectRoot)
        markdown = withTargetReadOnly(ws, db, (targetDb, targetRoot, relPath) =>
          renderSkeletonReadOnly(targetDb, targetRoot, relPath || normalizeRepoPath(targetPath, targetRoot), Boolean(input.includePrivate)),
        )
        break
      }
      case "slice": {
        let targetPath = input.path ?? input.targetPaths?.[0]
        let symbolName = input.symbol ?? input.symbolNames?.[0]
        if (targetPath && !symbolName && targetPath.includes("#")) {
          const idx = targetPath.indexOf("#")
          symbolName = targetPath.slice(idx + 1).trim()
          targetPath = targetPath.slice(0, idx).trim()
        }
        if (!targetPath || !symbolName) return { ok: false, action: input.action, resolvedSessionID, markdown: "Error: `slice` requires `--path <rel>` and `--symbol <name>`.", tokenEstimate: 12 }
        const ws = resolveTargetWorkspace(targetPath, projectRoot)
        markdown = withTargetReadOnly(ws, db, (targetDb, targetRoot, relPath) =>
          renderSymbolSliceReadOnly(targetDb, targetRoot, relPath || normalizeRepoPath(targetPath!, targetRoot), symbolName!),
        )
        break
      }
      case "coupled": {
        const targetPath = input.path ?? input.targetPaths?.[0]
        if (!targetPath) return { ok: false, action: input.action, resolvedSessionID, markdown: "Error: `coupled` requires `--path <rel>`.", tokenEstimate: 8 }
        const ws = resolveTargetWorkspace(targetPath, projectRoot)
        markdown = withTargetReadOnly(ws, db, (targetDb, targetRoot, relPath) =>
          renderCoupledReadOnly(targetDb, targetRoot, relPath || normalizeRepoPath(targetPath, targetRoot)),
        )
        break
      }
      case "provenance": markdown = renderProvenanceReadOnly(db, resolvedSessionID, projectRoot); break
      case "timeline": markdown = renderTimelineReadOnly(db, resolvedSessionID); break
      case "search": {
        const q = input.query?.trim() ?? ""
        if (!q) return { ok: false, action: input.action, resolvedSessionID, markdown: "Error: `search` requires `--query <text>`.", tokenEstimate: 8 }
        markdown = renderRecallSearchReadOnly(db, q, { maxTokens: input.maxTokens ?? 350 }).markdown
        break
      }
      case "brief": {
        const rawTargets = input.targetPaths?.length ? input.targetPaths : input.path ? [input.path] : safeQueryAll<{ path: string }>(db, "SELECT path FROM code_file ORDER BY pagerank DESC LIMIT 2").map((r) => r.path)
        const symbolNames = input.symbolNames?.length ? input.symbolNames : input.symbol ? [input.symbol] : undefined
        const firstWs = resolveTargetWorkspace(rawTargets[0], projectRoot)
        markdown = withTargetReadOnly(firstWs, db, (targetDb, targetRoot, firstRel) => {
          const eff = firstWs.isExternal ? rawTargets.map((p) => resolveTargetWorkspace(p, projectRoot).relPath || p) : firstRel && rawTargets.length === 1 ? [firstRel] : rawTargets
          return renderBriefReadOnly(targetDb, targetRoot, { targetPaths: eff, symbolNames, sessionID: resolvedSessionID, maxTokens: input.maxTokens ?? 1500 })
        })
        break
      }
      case "prune": {
        const files = computeLiveFileReadRows(db, resolvedSessionID, projectRoot)
        const fresh = files.filter((f) => isFreshOrSliceStatus(f.stalenessStatus) && !isSliceStatus(f.stalenessStatus)).length
        const slices = files.filter((f) => isSliceStatus(f.stalenessStatus)).length
        const stale = files.filter((f) => !isFreshOrSliceStatus(f.stalenessStatus)).length
        markdown = [
          `## Working-Set Valve Prune (\`mode=${input.mode ?? "manual"}\`, \`keepRecentSteps=${input.keepRecentSteps ?? 1}\`) · \`${resolvedSessionID}\``,
          `- **Files Checked:** ${files.length} (${fresh} FRESH [${slices} SLICE], ${stale} STALE)`,
        ].join("\n")
        break
      }
      case "trace": {
        const hostDbPath = process.env.OPENCODE_DB_PATH || defaultHostDbPath()
        const rawDetail = typeof input.detail === "string" ? input.detail.toLowerCase() : undefined
        const isLeaf = rawDetail === "leaf" || (rawDetail !== "package" && (input.handle !== undefined || input.branch !== undefined || input.path !== undefined))
        try {
          const result = buildTrace({ root: projectRoot, hostDbPath, sessionID: explicitSessionID, commit: input.commit, archiveDbPath: indexDbPath })
          markdown = isLeaf ? renderTraceLeaf(result, input.handle, input.branch, input.path, input.maxTokens) : renderTracePackage(result, input.change)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return { ok: false, action: input.action, resolvedSessionID, markdown: `trace failed: ${message}`, tokenEstimate: estimateTokens(message) }
        }
        break
      }
      case "compaction":
        markdown = buildCompactionPacketReadOnly(db, { sessionID: resolvedSessionID, canonicalRoot: projectRoot, maxTokens: input.maxTokens ?? 1200 }).markdown
        break
      case "status":
        markdown = renderStatusReadOnly(db, resolvedSessionID, { canonicalRoot: projectRoot, maxTokens: input.maxTokens }).markdown
        break
    }
    const snapshot = buildSubstrateSnapshotFromDb(db, { projectRoot, archiveDir, indexDbPath, sessionID: resolvedSessionID })
    return { ok: true, action: input.action, resolvedSessionID, markdown, tokenEstimate: estimateTokens(markdown), snapshot }
  }

  const providedDb = callerDb ?? opts?.db ?? null
  return providedDb ? runReadOnly(providedDb) : withReadOnlyIndexDb(indexDbPath, runReadOnly)
}

export interface ParsedCliArgs {
  readonly command: CliCommand; readonly subAction?: string; readonly sessionID?: string
  readonly paths: readonly string[]; readonly symbols: readonly string[]; readonly reqAnchors: readonly string[]
  readonly query?: string; readonly blob?: string; readonly limit?: number
  readonly maxTokens?: number; readonly startLine?: number; readonly endLine?: number; readonly keepRecentSteps?: number
  readonly mode?: PruningMode | LegacyPruneMode; readonly scope?: "session" | "project" | "all-projects"
  readonly full: boolean; readonly includePrivate: boolean; readonly jsonOutput: boolean
  readonly change?: string; readonly handle?: string; readonly branch?: string; readonly commit?: string
  readonly detail?: "package" | "leaf"; readonly projectRoot?: string; readonly dbPath?: string
  readonly stateDir?: string; readonly port?: number; readonly socketPath?: string
}

function parseStrictIntFlag(raw: string, flag: string, min: number): number {
  if (!/^-?\d+$/.test(raw.trim())) throw new ValidationError(`Invalid integer for ${flag}: "${raw}"`, { field: flag })
  const n = Number.parseInt(raw.trim(), 10)
  if (!Number.isFinite(n) || n < min) throw new ValidationError(`${flag} must be >= ${min} (received ${raw})`, { field: flag })
  return n
}

export function parseCliArgs(argv: readonly string[], defaults: SubstrateCliOptions = {}): ParsedCliArgs {
  let command: CliCommand | undefined
  let subAction: string | undefined
  let sessionID: string | undefined
  const paths: string[] = []
  const symbols: string[] = []
  const reqAnchors: string[] = []
  let query: string | undefined, blob: string | undefined, limit: number | undefined, maxTokens: number | undefined
  let startLine: number | undefined, endLine: number | undefined, keepRecentSteps: number | undefined
  let rawMode: string | undefined, scope: "session" | "project" | "all-projects" | undefined
  let full = false, includePrivate = false, jsonOutput = false
  let change: string | undefined, handle: string | undefined, branch: string | undefined, commit: string | undefined
  let detail: "package" | "leaf" | undefined
  let projectRoot = defaults.projectRoot, dbPath = defaults.dbPath
  let stateDir: string | undefined, port: number | undefined, socketPath: string | undefined

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (!arg.startsWith("-")) {
      if (command === undefined) {
        if (!VALID_CLI_COMMANDS.has(arg as CliCommand)) {
          throw new ValidationError(`Unknown CLI subcommand "${arg}"; expected ${[...VALID_CLI_COMMANDS].join(" | ")}`, { field: "command" })
        }
        command = arg as CliCommand
        continue
      }
      if (command in SUB_VERBS && !subAction) { subAction = arg.toLowerCase(); continue }
      if (command === "trace" && (arg === "package" || arg === "leaf") && !detail) detail = arg
      else if (command === "trace" && arg.startsWith("chg_") && arg.includes(":")) handle = arg
      else if (command === "trace" && arg.startsWith("chg_")) change = arg
      else if (command === "resolve" && !blob) blob = arg
      else if ((command === "search" || (command === "recall" && subAction === "query")) && !query) query = arg
      else if (!sessionID && ["status", "provenance", "compaction", "prune", "sync", "timeline", "trace", "recall", "valve"].includes(command)) sessionID = arg
      else if (paths.length === 0 && ["repomap", "skeleton", "slice", "coupled", "brief", "intel"].includes(command)) paths.push(arg)
      else if (command === "slice" && paths.length > 0 && symbols.length === 0) symbols.push(arg)
      else throw new ValidationError(`Unexpected positional argument "${arg}" for command "${command}"`, { field: "argv" })
      continue
    }

    const eqIdx = arg.indexOf("=")
    const flag = eqIdx > 0 ? arg.slice(0, eqIdx) : arg
    const consumeVal = (): string => {
      if (eqIdx > 0) return arg.slice(eqIdx + 1)
      if (i + 1 >= argv.length) throw new ValidationError(`Flag "${flag}" requires a value`, { field: flag })
      i += 1
      return argv[i]!
    }

    switch (flag) {
      case "--json": jsonOutput = true; break
      case "--full": full = true; break
      case "--private": case "--include-private": includePrivate = true; break
      case "--session": case "-s": sessionID = consumeVal(); break
      case "--change": change = consumeVal(); break
      case "--handle": handle = consumeVal(); break
      case "--branch": branch = consumeVal(); break
      case "--commit": commit = consumeVal(); break
      case "--blob": case "--ref": blob = consumeVal(); break
      case "--detail": {
        const val = consumeVal().toLowerCase()
        if (val !== "package" && val !== "leaf") throw new ValidationError(`Invalid --detail "${val}"; expected package | leaf`, { field: flag })
        detail = val; break
      }
      case "--path": case "-p":
        for (const item of consumeVal().split(",").map((s) => s.trim()).filter(Boolean)) paths.push(item)
        break
      case "--symbol":
        for (const item of consumeVal().split(",").map((s) => s.trim()).filter(Boolean)) symbols.push(item)
        break
      case "--query": case "--objective": case "-q": query = consumeVal(); break
      case "--max-tokens": maxTokens = parseStrictIntFlag(consumeVal(), flag, 1); break
      case "--limit": limit = parseStrictIntFlag(consumeVal(), flag, 1); break
      case "--req-anchors": case "--req-anchor": {
        const items = consumeVal().split(",").map((s) => s.trim()).filter(Boolean)
        if (items.length === 0) throw new ValidationError(`${flag} requires at least one non-empty requirement anchor`, { field: flag })
        reqAnchors.push(...items)
        break
      }
      case "--start-line": startLine = parseStrictIntFlag(consumeVal(), flag, 1); break
      case "--end-line": endLine = parseStrictIntFlag(consumeVal(), flag, 1); break
      case "--keep": keepRecentSteps = parseStrictIntFlag(consumeVal(), flag, 0); break
      case "--mode": rawMode = consumeVal().trim(); break
      case "--scope": {
        const val = consumeVal()
        if (val !== "session" && val !== "project" && val !== "all-projects") throw new ValidationError(`Invalid --scope "${val}"; expected session | project | all-projects`, { field: flag })
        scope = val; break
      }
      case "--project-root": case "--project": projectRoot = consumeVal(); break
      case "--db": dbPath = consumeVal(); break
      case "--state-dir": stateDir = consumeVal(); break
      case "--port": port = parseStrictIntFlag(consumeVal(), flag, 0); break
      case "--socket": socketPath = consumeVal(); break
      default: throw new ValidationError(`Unknown CLI flag "${flag}"`, { field: flag })
    }
  }

  const finalCmd: CliCommand = command ?? "status"
  const allowedVerbs = SUB_VERBS[finalCmd]
  if (allowedVerbs && subAction && !allowedVerbs.has(subAction)) {
    throw new ValidationError(`Unknown ${finalCmd} action "${subAction}"; expected ${[...allowedVerbs].join(" | ")}`, { field: "action" })
  }
  let mode: PruningMode | LegacyPruneMode | undefined
  if (rawMode !== undefined) {
    if (finalCmd === "prune") {
      if (!CANONICAL_VALVE_MODES.has(rawMode as PruningMode) && !LEGACY_PRUNE_MODES.has(rawMode as LegacyPruneMode)) {
        throw new ValidationError(`Invalid --mode "${rawMode}"; expected step-window | recent | initial | all | manual | auto | off`, { field: "--mode" })
      }
      mode = rawMode as PruningMode | LegacyPruneMode
    } else {
      if (!CANONICAL_VALVE_MODES.has(rawMode as PruningMode)) {
        throw new ValidationError(`Invalid --mode "${rawMode}"; expected step-window | recent | initial | all`, { field: "--mode" })
      }
      mode = rawMode as PruningMode
    }
  }
  return {
    command: finalCmd, subAction, sessionID, paths, symbols, reqAnchors, query, blob, limit, maxTokens, startLine, endLine,
    keepRecentSteps, mode, scope, full, includePrivate, jsonOutput, change, handle, branch, commit, detail, projectRoot, dbPath,
    stateDir, port, socketPath,
  }
}

export async function runSubstrateCli(argv: readonly string[], options: SubstrateCliOptions = {}): Promise<SubstrateCliResult> {
  const parsed = parseCliArgs(argv, options)
  const effectiveProjectRoot = parsed.projectRoot ?? process.cwd()
  const effectiveArchiveDir = options.archiveDir ?? path.join(effectiveProjectRoot, ".session-archive")
  const effectiveDbPath = parsed.dbPath ?? path.join(effectiveArchiveDir, "index.sqlite")
  const withReadDb = <T>(fn: (db: Database | null) => T): T => (options.db ? fn(options.db) : withReadOnlyIndexDb(effectiveDbPath, fn))

  if (parsed.command === "daemon") {
    const res = await runDaemonCliAction(parsed.subAction, {
      projectRoot: effectiveProjectRoot,
      sqlitePath: parsed.dbPath,
      stateDir: parsed.stateDir,
      port: parsed.port,
      socketPath: parsed.socketPath,
      jsonOutput: parsed.jsonOutput,
    })
    return { exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr }
  }
  if (parsed.command === "snapshot") {
    const snap = withReadDb((db) => buildSubstrateSnapshotFromDb(db, { projectRoot: effectiveProjectRoot, archiveDir: effectiveArchiveDir, indexDbPath: effectiveDbPath, sessionID: parsed.sessionID }))
    return { exitCode: 0, stdout: JSON.stringify(snap, null, 2), stderr: "", snapshot: snap }
  }
  if (parsed.command === "intel") {
    const verb = (parsed.subAction ?? "overview") as IntelAction
    const res = withReadDb((db) =>
      queryIntelReadOnly(
        db,
        verb,
        {
          path: parsed.paths[0],
          paths: parsed.paths.length > 0 ? parsed.paths : undefined,
          focusPaths: verb === "overview" && parsed.paths.length > 0 ? parsed.paths : undefined,
          symbol: parsed.symbols[0],
          symbolName: parsed.symbols[0],
          query: parsed.query,
          maxTokens: parsed.maxTokens,
        },
        effectiveProjectRoot,
      ),
    )
    return { exitCode: 0, stdout: parsed.jsonOutput ? JSON.stringify(res, null, 2) : res.markdown, stderr: "" }
  }
  if (parsed.command === "gov") {
    const res = withReadDb((db) => runGovernanceBaselineReadOnly(db, effectiveProjectRoot, (parsed.subAction ?? "audit") as GovAction, { scope: parsed.scope, reqAnchors: parsed.reqAnchors }))
    return { exitCode: 0, stdout: parsed.jsonOutput ? JSON.stringify(res, null, 2) : res.markdown, stderr: "" }
  }
  if (parsed.command === "resolve") {
    const targetHandle = parsed.blob?.trim()
    if (!targetHandle) throw new ValidationError("resolve requires a blob or ref handle", { field: "blob" })
    const resolved = new WorkingSetValve({ readOnlyArchiveDir: effectiveArchiveDir, canonicalRoot: effectiveProjectRoot }).resolveBlob(targetHandle, { startLine: parsed.startLine, endLine: parsed.endLine, query: parsed.query, maxTokens: parsed.maxTokens })
    if (!resolved) return { exitCode: 1, stdout: "", stderr: `Blob not found: ${targetHandle}` }
    return { exitCode: 0, stdout: parsed.jsonOutput ? JSON.stringify(resolved, null, 2) : resolved.slice, stderr: "" }
  }
  if (parsed.command === "recall") {
    const verb = (parsed.subAction ?? "status") as RecallAction
    if (verb === "query") {
      if (!parsed.query?.trim()) throw new ValidationError("recall query requires --query <text>", { field: "query" })
      const res = withReadDb((db) => renderRecallSearchReadOnly(db, parsed.query!.trim(), { limit: parsed.limit, maxTokens: parsed.maxTokens ?? 600, sessionID: parsed.sessionID, scope: parsed.scope }))
      return { exitCode: 0, stdout: parsed.jsonOutput ? JSON.stringify(res, null, 2) : res.markdown, stderr: "" }
    }
    const res = withReadDb((db) => {
      const sid = resolveSessionIdReadOnly(db, parsed.sessionID)
      if (verb === "timeline") return { markdown: renderTimelineReadOnly(db, sid), sessionID: sid }
      if (verb === "provenance") return { markdown: renderProvenanceReadOnly(db, sid, effectiveProjectRoot), sessionID: sid }
      if (verb === "compaction") return buildCompactionPacketReadOnly(db, { sessionID: sid, canonicalRoot: effectiveProjectRoot, maxTokens: parsed.maxTokens ?? 1200 })
      return { ...renderStatusReadOnly(db, sid, { canonicalRoot: effectiveProjectRoot, maxTokens: parsed.maxTokens }), sessionID: sid }
    })
    return { exitCode: 0, stdout: parsed.jsonOutput ? JSON.stringify(res, null, 2) : res.markdown, stderr: "" }
  }
  if (parsed.command === "valve") {
    const verb = (parsed.subAction ?? "status") as ValveAction
    const valve = new WorkingSetValve({ readOnlyArchiveDir: effectiveArchiveDir, canonicalRoot: effectiveProjectRoot })
    const res = withReadDb((db) => {
      const sid = resolveSessionIdReadOnly(db, parsed.sessionID)
      if (verb === "reset") {
        const resetRes = valve.reset(sid)
        const markdown = `## Working-Set Valve Reset · \`${sid}\`\n${resetRes.summaryMarkdown} Full unpruned context applies for subsequent model calls.`
        return { ok: true, action: verb, sessionID: sid, reset: resetRes.reset, markdown }
      }
      const sqlFiles = computeLiveFileReadRows(db, sid, effectiveProjectRoot)
      const filesRead = sqlFiles.map((r) => ({
        path: r.path, normalizedPath: r.normalizedPath, lineRange: r.lineRange, chars: 0,
        blobSha256: "", blobRef: r.blobRef, summary: r.normalizedPath, status: r.stalenessStatus,
        messageId: "sqlite", sourceSessionId: sid,
      }))
      if (verb === "status") {
        const compact = renderCompactValveStatus({ armed: false, sessionID: sid, filesRead, filesModified: [], activeSkills: [], delegationOutcomes: [] })
        const fullMd = `${valve.status(sid).summaryMarkdown}\n\n${renderWorkingMemoryManifest({ sessionID: sid, filesRead, filesModified: [], activeSkills: [], delegationOutcomes: [] })}`
        const markdown = parsed.full ? fullMd : compact.slice(0, 880)
        return { ok: true, action: verb, sessionID: sid, filesReadCount: filesRead.length, markdown }
      }
      const mode: PruningMode = (parsed.mode as PruningMode | undefined) ?? "step-window"
      const keepRecentSteps = parsed.keepRecentSteps ?? 1
      const fresh = sqlFiles.filter((f) => isFreshOrSliceStatus(f.stalenessStatus) && !isSliceStatus(f.stalenessStatus)).length
      const slices = sqlFiles.filter((f) => isSliceStatus(f.stalenessStatus)).length
      const stale = sqlFiles.filter((f) => !isFreshOrSliceStatus(f.stalenessStatus)).length
      const summary = [
        `## Working-Set Valve Prune (\`mode=${mode}\`, \`keepRecentSteps=${keepRecentSteps}\`) · \`${sid}\``,
        `- **Files Checked:** ${sqlFiles.length} (${fresh} FRESH [${slices} SLICE], ${stale} STALE)`,
      ].join("\n")
      const markdown = parsed.full
        ? `${summary}\n\n${renderWorkingMemoryManifest({ sessionID: sid, filesRead, filesModified: [], activeSkills: [], delegationOutcomes: [] })}`
        : summary.slice(0, 880)
      return { ok: true, action: verb, sessionID: sid, mode, keepRecentSteps, filesChecked: sqlFiles.length, markdown }
    })
    return { exitCode: 0, stdout: parsed.jsonOutput ? JSON.stringify(res, null, 2) : res.markdown, stderr: "" }
  }

  const mappedAction: SubstrateActionKind = parsed.command as SubstrateActionKind
  const legacyMode = parsed.mode === "manual" || parsed.mode === "auto" || parsed.mode === "off" ? parsed.mode : undefined
  const actionInput: SubstrateActionInput = {
    action: mappedAction, sessionID: parsed.sessionID, path: parsed.paths[0], targetPaths: parsed.paths.length > 0 ? parsed.paths : undefined,
    symbol: parsed.symbols[0], symbolNames: parsed.symbols.length > 0 ? parsed.symbols : undefined, query: parsed.query, maxTokens: parsed.maxTokens,
    keepRecentSteps: parsed.keepRecentSteps, mode: legacyMode, scope: parsed.scope, full: parsed.full || undefined,
    includePrivate: parsed.includePrivate || undefined, change: parsed.change, handle: parsed.handle, branch: parsed.branch, commit: parsed.commit, detail: parsed.detail,
  }
  try {
    const actionOutput = await executeSubstrateAction(actionInput, {
      projectRoot: effectiveProjectRoot, archiveDir: effectiveArchiveDir, indexDbPath: effectiveDbPath, sessionID: parsed.sessionID,
      ...(options.db ? { db: options.db } : {}),
    })
    if (!actionOutput.ok) {
      return { exitCode: 1, stdout: parsed.jsonOutput ? JSON.stringify(actionOutput, null, 2) : "", stderr: actionOutput.markdown, snapshot: actionOutput.snapshot, actionOutput }
    }
    const stdout = parsed.jsonOutput
      ? JSON.stringify(mappedAction === "status" && actionOutput.snapshot ? { ...actionOutput, snapshot: actionOutput.snapshot } : actionOutput, null, 2)
      : actionOutput.markdown
    return { exitCode: 0, stdout, stderr: "", snapshot: actionOutput.snapshot, actionOutput }
  } catch (err) {
    if (err instanceof ValidationError) throw err
    return { exitCode: 1, stdout: "", stderr: `hivemind-substrate: ${err instanceof Error ? err.message : String(err)}` }
  }
}

export const runCli = runSubstrateCli

if (import.meta.main) {
  try {
    const res = await runSubstrateCli(process.argv.slice(2))
    if (res.stdout) process.stdout.write(`${res.stdout}\n`)
    if (res.stderr) process.stderr.write(`${res.stderr}\n`)
    process.exit(res.exitCode)
  } catch (err) {
    process.stderr.write(`hivemind-substrate: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}\n`)
    process.exit(1)
  }
}
