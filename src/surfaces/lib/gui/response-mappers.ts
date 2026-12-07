import {
  formatFreshnessPillHuman,
  sanitizeActionCopy,
  scrubPortableText,
  type MultiFactorStalenessVerdict,
} from "../../../core/index.ts"
import type {
  ActiveStaleness,
  DaemonStatus,
  EmbedderReadiness,
  GetEcosystemDiagnosticsResponse,
  HarnessCheck,
  HubResponse,
  InstallSkillsResponse,
  PrefetchModelsResponse,
  ProjectRefInput,
  ReassignWorkstreamResponse,
  RunImpactedTestsResponse,
  RunStageAInitResponse,
  SetupReadinessResponse,
  SkillPackItem,
  SkillsReadiness,
  StageHandoffAttachment,
  StageHandoffPacketInput,
  StageHandoffPacketResponse,
  WireHarnessesResponse,
} from "./ipc-contract.ts"
import type { ChildProcessLike, FsLike, PathLike } from "./launcher.ts"

export interface ExecFileChildHandle {
  kill?(signal?: string): boolean
}

export interface ExecFileChildProcessLike extends ChildProcessLike {
  execFile?(
    file: string,
    args: readonly string[],
    options: { readonly env?: Readonly<Record<string, string | undefined>>; readonly timeout?: number; readonly maxBuffer?: number },
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ): ExecFileChildHandle | void
}

export const BUNDLED_SKILL_NAMES: readonly string[] = [
  "hivemind-workflow-init",
  "hivemind-project-init",
  "hivemind-breakdown-and-spec",
  "hivemind-loop-and-memory",
]

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)
export const str = (o: Record<string, unknown>, k: string): string | undefined =>
  typeof o[k] === "string" ? o[k] : undefined
export const nstr = (o: Record<string, unknown>, k: string): string | null =>
  typeof o[k] === "string" ? o[k] : null
export const num = (o: Record<string, unknown>, k: string): number | undefined =>
  typeof o[k] === "number" && Number.isFinite(o[k]) ? o[k] : undefined
export const nnum = (o: Record<string, unknown>, k: string): number | null =>
  typeof o[k] === "number" && Number.isFinite(o[k]) ? o[k] : null
export const bool = (o: Record<string, unknown>, k: string): boolean | undefined =>
  typeof o[k] === "boolean" ? o[k] : undefined
export const recs = (o: Record<string, unknown>, k: string): Record<string, unknown>[] =>
  Array.isArray(o[k]) ? o[k].filter(isRecord) : []
export const strs = (o: Record<string, unknown>, k: string): string[] =>
  Array.isArray(o[k]) ? o[k].filter((x): x is string => typeof x === "string") : []

export function extractProjectId(input: ProjectRefInput): string | undefined {
  if (typeof input === "string") return input.trim() || undefined
  if (isRecord(input) && typeof input.projectId === "string") return input.projectId.trim() || undefined
  return undefined
}

export function extractProjectDirectory(input: ProjectRefInput): string | undefined {
  if (isRecord(input) && typeof input.directory === "string") return input.directory.trim() || undefined
  return undefined
}

export function extractOpenDirectories(input: ProjectRefInput, maxDirs = 16): string[] {
  if (!isRecord(input) || !Array.isArray(input.openDirectories)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of input.openDirectories) {
    if (typeof item !== "string") continue
    const trimmed = item.trim()
    if (!trimmed || trimmed === "/" || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
    if (out.length >= maxDirs) break
  }
  return out
}

const VERDICT_MAP: Readonly<Record<string, MultiFactorStalenessVerdict>> = {
  VALID: "VALID",
  BEHIND_CLEAN: "BEHIND_CLEAN",
  PARTIAL_DRIFT: "PARTIAL_DRIFT",
  PRECEDENT_INVALIDATED: "PRECEDENT_INVALIDATED",
  SUPERSEDED: "SUPERSEDED",
}

const DEFAULT_ACTIVE_STALENESS: ActiveStaleness = {
  verdict: "VALID",
  reason: "Current",
  newer_commits: 0,
  freshness_pill: "Up to date",
  affected_run_ids: [],
}

export function isAttentionReceiptBadge(badge: string | undefined): boolean {
  if (!badge) return false
  return (
    badge === "Outdated" ||
    badge === "Failed" ||
    badge.startsWith("Failed (") ||
    badge === "Timed out" ||
    badge.startsWith("Stale") ||
    badge.startsWith("Partial pass")
  )
}

export function makeEmptyHub(daemonStatus: DaemonStatus, error: string | null): HubResponse {
  return {
    ok: false,
    daemonStatus,
    ...(error !== null ? { error } : {}),
    projects: [],
    project: null,
    worktrees: [],
    material_deltas: [],
    patterns: [],
    active_staleness: DEFAULT_ACTIVE_STALENESS,
    receipt_health: null,
    active_count: 0,
    closeout_gate: null,
    setup: null,
  }
}

export function makeOfflineSetup(daemonStatus: DaemonStatus, error: string): SetupReadinessResponse {
  return {
    ok: false,
    daemonStatus,
    error,
    daemon: null,
    projects_count: 0,
    project: null,
    harnesses: [],
    installed_harnesses: [],
    uninstalled_harnesses: [],
    embedder: null,
    acp_registry: { available: false, entry_count: 0, quarantined_count: 0, v1_verified_count: 0, entries: [] },
    skills: null,
    diagnostics: null,
  }
}

export function mergeProjectSummaries(
  summaryProjects: readonly Record<string, unknown>[],
  rawProjects: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  const rawById = new Map<string, Record<string, unknown>>()
  for (const raw of rawProjects) {
    const id = str(raw, "project_id")
    if (id) rawById.set(id, raw)
  }
  const seen = new Set<string>()
  const merged: Record<string, unknown>[] = []
  for (const sp of summaryProjects) {
    const id = str(sp, "project_id")
    const raw = id ? rawById.get(id) : undefined
    if (id) seen.add(id)
    merged.push(raw ? { ...raw, ...sp } : sp)
  }
  for (const raw of rawProjects) {
    const id = str(raw, "project_id")
    if (!id || !seen.has(id)) merged.push(raw)
  }
  return merged
}

function mapActiveStaleness(raw: unknown): ActiveStaleness {
  if (isRecord(raw)) {
    const rawVerdict = str(raw, "verdict") ?? "VALID"
    const parsedVerdict = VERDICT_MAP[rawVerdict]
    const pill = str(raw, "freshness_pill")?.trim() || (parsedVerdict ? formatFreshnessPillHuman(parsedVerdict) : rawVerdict)
    return {
      verdict: rawVerdict,
      reason: str(raw, "reason") ?? "Current",
      newer_commits: num(raw, "newer_commits") ?? 0,
      freshness_pill: pill,
      affected_run_ids: strs(raw, "affected_run_ids"),
    }
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const text = raw.trim()
    return { verdict: text === "Up to date" ? "VALID" : text, reason: text, newer_commits: 0, freshness_pill: text, affected_run_ids: [] }
  }
  return DEFAULT_ACTIVE_STALENESS
}

export function mapHubResponse(
  d: Record<string, unknown>,
  summaryProjects: readonly Record<string, unknown>[],
): HubResponse {
  return {
    ok: true,
    daemonStatus: "running",
    projects: mergeProjectSummaries(summaryProjects, recs(d, "projects")),
    project: isRecord(d.project) ? d.project : null,
    worktrees: recs(d, "worktrees"),
    material_deltas: recs(d, "material_deltas"),
    patterns: recs(d, "patterns"),
    active_staleness: mapActiveStaleness(d.active_staleness),
    receipt_health: isRecord(d.receipt_health) ? d.receipt_health : null,
    active_count: num(d, "active_count") ?? 0,
    closeout_gate: isRecord(d.closeout_gate) ? d.closeout_gate : null,
    setup: isRecord(d.setup) ? d.setup : null,
  }
}

export function mapPrefetchModelsResponse(d: Record<string, unknown>, error: string | null): PrefetchModelsResponse {
  return {
    ok: bool(d, "ok") ?? (error === null),
    ...(error ? { error } : str(d, "error") ? { error: str(d, "error") } : {}),
    prefetch_ok: bool(d, "prefetch_ok") ?? false,
    cached: bool(d, "cached") ?? false,
    active_model: str(d, "active_model") ?? "fallback:local-dense-384",
    onnx_available: bool(d, "onnx_available") ?? false,
    requeued: num(d, "requeued") ?? 0,
    embedded: num(d, "embedded") ?? 0,
    with_vec: num(d, "with_vec") ?? 0,
    total_chunks: num(d, "total_chunks") ?? 0,
  }
}

export function mapStageAResponse(d: Record<string, unknown>): RunStageAInitResponse {
  return {
    ok: true,
    ...(str(d, "project_id") !== undefined ? { project_id: str(d, "project_id") } : {}),
    ...(str(d, "canonical_root") !== undefined ? { canonical_root: str(d, "canonical_root") } : {}),
    ...(str(d, "name") !== undefined ? { name: str(d, "name") } : {}),
    head_sha: nstr(d, "head_sha"),
    ...(str(d, "init_stage") !== undefined ? { init_stage: str(d, "init_stage") } : {}),
    ...(num(d, "worktrees") !== undefined ? { worktrees: num(d, "worktrees") } : {}),
    ...(num(d, "commits_indexed") !== undefined ? { commits_indexed: num(d, "commits_indexed") } : {}),
    ...(num(d, "modules") !== undefined ? { modules: num(d, "modules") } : {}),
    ...(num(d, "cochange_edges") !== undefined ? { cochange_edges: num(d, "cochange_edges") } : {}),
    ...(num(d, "repo_docs") !== undefined ? { repo_docs: num(d, "repo_docs") } : {}),
    ...(num(d, "deltas") !== undefined ? { deltas: num(d, "deltas") } : {}),
  }
}

export function inspectLocalSkillsReadiness(opts: {
  readonly userHome: string
  readonly projectRoot: string | null
  readonly fsMod: FsLike
  readonly pathMod: PathLike
}): SkillsReadiness {
  const checkRoot = (scope: "global" | "project", baseDir: string): SkillsReadiness => {
    const items: SkillPackItem[] = BUNDLED_SKILL_NAMES.map((name) => {
      const targetPath = opts.pathMod.join(baseDir, ".agents", "skills", name, "SKILL.md")
      let installed = false
      if (opts.fsMod.existsSync(targetPath)) {
        if (typeof opts.fsMod.statSync === "function") {
          try {
            installed = opts.fsMod.statSync(targetPath).isFile()
          } catch {
            // intentional: inaccessible or missing skill file counts as not installed
            installed = false
          }
        } else {
          installed = true
        }
      }
      return { name, installed, up_to_date: installed, target_path: targetPath }
    })
    const allInstalled = items.every((item) => item.installed)
    return { scope, installed: allInstalled, up_to_date: allInstalled, skills_count: items.length, skills: items }
  }
  const globalPack = checkRoot("global", opts.userHome)
  if (globalPack.installed) return globalPack
  if (opts.projectRoot) {
    const projectPack = checkRoot("project", opts.projectRoot)
    if (projectPack.installed) return projectPack
  }
  return globalPack
}

function mapSkillsReadinessRecord(raw: unknown): SkillsReadiness | null {
  if (!isRecord(raw)) return null
  const scope: "global" | "project" = str(raw, "scope") === "project" ? "project" : "global"
  const skills = recs(raw, "skills").map((s): SkillPackItem => ({
    name: str(s, "name") ?? "",
    installed: bool(s, "installed") ?? false,
    up_to_date: bool(s, "up_to_date") ?? bool(s, "installed") ?? false,
    target_path: str(s, "target_path") ?? "",
  }))
  return {
    scope,
    installed: bool(raw, "installed") ?? (skills.length > 0 && skills.every((s) => s.installed)),
    up_to_date: bool(raw, "up_to_date") ?? (skills.length > 0 && skills.every((s) => s.up_to_date)),
    skills_count: num(raw, "skills_count") ?? skills.length,
    skills,
  }
}

export function inspectProjectHarnessOverrides(opts: {
  readonly projectRoot: string | null
  readonly fsMod: FsLike
  readonly pathMod: PathLike
}): ReadonlyMap<string, string> {
  const wired = new Map<string, string>()
  const root = opts.projectRoot?.trim() ?? ""
  if (!root) return wired
  const candidates: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["opencode", [opts.pathMod.join(root, "opencode.jsonc"), opts.pathMod.join(root, "opencode.json")]],
    ["antigravity", [opts.pathMod.join(root, ".agents", "mcp_config.json")]],
    ["claude", [opts.pathMod.join(root, ".mcp.json")]],
    ["cursor", [opts.pathMod.join(root, ".cursor", "mcp.json")]],
    ["codex", [opts.pathMod.join(root, ".codex", "config.toml")]],
    ["devin", [opts.pathMod.join(root, ".devin", "mcp_config.json")]],
  ]
  for (const [harness, paths] of candidates) {
    for (const cfgPath of paths) {
      if (!opts.fsMod.existsSync(cfgPath)) continue
      try {
        const raw = opts.fsMod.readFileSync(cfgPath, "utf8")
        if (raw.toLowerCase().includes("hivemind")) {
          wired.set(harness, cfgPath)
          break
        }
      } catch {
        // intentional: unreadable project harness config counts as not wired
      }
    }
  }
  return wired
}

function mapHarnessCheck(h: Record<string, unknown>, projectOverrides?: ReadonlyMap<string, string> | null): HarnessCheck {
  const harness = str(h, "harness") ?? ""
  const exists = bool(h, "exists") ?? false
  const wired = bool(h, "wired") ?? false
  const rawScope = str(h, "scope")
  const explicitScope: "global" | "project" | undefined =
    rawScope === "project" ? "project" : rawScope === "global" ? "global" : undefined
  const projectCfg = !wired && projectOverrides ? projectOverrides.get(harness) : undefined
  if (projectCfg) {
    return { harness, config_path: projectCfg, exists: true, installed: true, wired: true, scope: "project" }
  }
  const installed = bool(h, "installed") ?? (exists || wired)
  return {
    harness,
    config_path: str(h, "config_path") ?? "",
    exists,
    installed,
    wired,
    ...(explicitScope ? { scope: explicitScope } : {}),
  }
}

function mapEmbedderReadiness(raw: unknown): EmbedderReadiness | null {
  if (!isRecord(raw)) return null
  return {
    active_model: str(raw, "active_model") ?? "fallback:local-dense-384",
    with_vec: num(raw, "with_vec") ?? 0,
    total_chunks: num(raw, "total_chunks") ?? 0,
    onnx_available: bool(raw, "onnx_available") ?? false,
  }
}

export function mapSetupReadinessResponse(
  d: Record<string, unknown>,
  selectedProject: Record<string, unknown> | null,
  localSkills: SkillsReadiness | null = null,
  projectHarnessOverrides: ReadonlyMap<string, string> | null = null,
): SetupReadinessResponse {
  const acpRaw = isRecord(d.acp_registry) ? d.acp_registry : {}
  const skills = mapSkillsReadinessRecord(d.skills) ?? localSkills
  const diagnostics = isRecord(d.diagnostics) ? d.diagnostics : null
  const harnesses = recs(d, "harnesses").map((h) => mapHarnessCheck(h, projectHarnessOverrides))
  const installedExplicit = recs(d, "installed_harnesses").map((h) => mapHarnessCheck(h, projectHarnessOverrides))
  const uninstalledExplicit = recs(d, "uninstalled_harnesses").map((h) => mapHarnessCheck(h, projectHarnessOverrides))
  const promoted = uninstalledExplicit.filter((h) => h.wired)
  const remainingUninstalled = uninstalledExplicit.filter((h) => !h.wired)
  const useExplicitSplit = installedExplicit.length > 0 || uninstalledExplicit.length > 0
  const installedHarnesses = useExplicitSplit ? [...installedExplicit, ...promoted] : harnesses.filter((h) => h.installed)
  const uninstalledHarnesses = useExplicitSplit ? remainingUninstalled : harnesses.filter((h) => !h.installed)
  return {
    ok: true,
    daemonStatus: "running",
    daemon: isRecord(d.daemon) ? d.daemon : null,
    projects_count: num(d, "projects_count") ?? 0,
    project: selectedProject,
    harnesses,
    installed_harnesses: installedHarnesses,
    uninstalled_harnesses: uninstalledHarnesses,
    embedder: mapEmbedderReadiness(d.embedder),
    acp_registry: {
      available: bool(acpRaw, "available") ?? false,
      entry_count: num(acpRaw, "entry_count") ?? 0,
      quarantined_count: num(acpRaw, "quarantined_count") ?? 0,
      v1_verified_count: num(acpRaw, "v1_verified_count") ?? 0,
      entries: recs(acpRaw, "entries"),
    },
    skills,
    ...(diagnostics !== null ? { diagnostics } : {}),
  }
}

export function sanitizeScrubbedError(
  raw: string | null | undefined,
  fallback = "",
  maxLen?: number,
): string {
  if (!raw) return fallback
  const scrubbed = scrubPortableText(raw, { allowSecretOnly: true })
  const clean = sanitizeActionCopy(scrubbed, fallback)
  if (!clean) return fallback
  if (typeof maxLen === "number" && maxLen > 1 && clean.length > maxLen) {
    return `${clean.slice(0, maxLen - 1).trimEnd()}…`
  }
  return clean
}

export function mapRunTestsResponse(
  d: Record<string, unknown>,
  resOk: boolean,
  resError: string | null,
): RunImpactedTestsResponse {
  const ok = bool(d, "ok") ?? resOk
  const receipt = isRecord(d.receipt) ? d.receipt : null
  let derivedError: string | null = resError ? sanitizeScrubbedError(resError, "Verification check failed.", 240) : null
  if (!ok && !derivedError) {
    const candidates = [
      receipt ? str(receipt, "error_sig_normalized") : undefined,
      receipt ? str(receipt, "output_excerpt") : undefined,
      str(d, "stderr"),
      str(d, "stdout"),
    ]
    for (const raw of candidates) {
      if (raw && raw.trim()) {
        const summary = sanitizeScrubbedError(raw, "", 240)
        if (summary) {
          derivedError = summary
          break
        }
      }
    }
    if (!derivedError) {
      const outcome = receipt ? str(receipt, "outcome") : undefined
      const exitCode = receipt ? num(receipt, "exit_code") : undefined
      if (outcome && outcome !== "pass" && exitCode !== undefined) {
        derivedError = `Verification ${outcome} (exit ${exitCode}).`
      } else if (exitCode !== undefined && exitCode !== 0) {
        derivedError = `Verification failed (exit ${exitCode}).`
      } else if (outcome && outcome !== "pass") {
        derivedError = `Verification ${outcome}.`
      } else {
        derivedError = "Verification check failed."
      }
    }
  }
  return {
    ok,
    actionKind: "test",
    ...(derivedError ? { error: derivedError } : {}),
    receipt,
    ...(num(d, "stale_invalidated") !== undefined ? { stale_invalidated: num(d, "stale_invalidated") } : {}),
    ...(d.synthesized_pattern_id !== undefined ? { synthesized_pattern_id: nstr(d, "synthesized_pattern_id") } : {}),
    ...(isRecord(d.closeout_gate) ? { closeout_gate: d.closeout_gate } : {}),
  }
}

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".zip": "application/zip",
  ".tar": "application/x-tar",
  ".gz": "application/gzip",
}

export function inferMimeFromFilename(filenameOrPath: string): string {
  const lower = filenameOrPath.trim().toLowerCase()
  const dot = lower.lastIndexOf(".")
  return dot >= 0 ? (MIME_BY_EXT[lower.slice(dot)] ?? "application/octet-stream") : "application/octet-stream"
}

export function isSupportedAttachmentMime(rawMime: string): boolean {
  const base = rawMime.split(";")[0]?.trim().toLowerCase() ?? ""
  if (!base) return false
  if (base.startsWith("image/") && base.length > "image/".length) return true
  return base === "application/pdf" || base === "text/plain"
}

export function pathToFileUri(absPath: string): string {
  const posix = absPath.replace(/\\/g, "/")
  const withSlash = posix.startsWith("/") ? posix : `/${posix}`
  return `file://${withSlash
    .split("/")
    .map((seg, idx) => (idx === 1 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join("/")}`
}

function baseNameOfPath(targetPath: string, pathMod?: PathLike): string {
  if (typeof pathMod?.basename === "function") return pathMod.basename(targetPath)
  const trimmed = targetPath.replace(/[\\/]+$/, "")
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"))
  return idx === -1 ? trimmed : trimmed.slice(idx + 1)
}

export function mapHandoffAttachments(
  rawList: readonly Record<string, unknown>[],
  fsMod: FsLike,
  pathMod: PathLike,
): StageHandoffAttachment[] {
  return rawList.map((att) => {
    const rawPath = (str(att, "durablePath") || str(att, "path") || str(att, "sourcePath") || "").trim()
    const absPath = rawPath ? pathMod.resolve(rawPath) : ""
    const filename =
      (str(att, "filename") || str(att, "originalName") || str(att, "name") || (absPath ? baseNameOfPath(absPath, pathMod) : "attachment")).trim() ||
      "attachment"
    const mime =
      (str(att, "mime") || str(att, "mimeType") || inferMimeFromFilename(filename || absPath)).trim().toLowerCase() ||
      "application/octet-stream"
    let exists = false
    if (absPath && fsMod.existsSync(absPath)) {
      if (typeof fsMod.statSync === "function") {
        try {
          exists = fsMod.statSync(absPath).isFile()
        } catch {
          // intentional: unreadable or removed attachment file is excluded from FileAttachment[]
          exists = false
        }
      } else {
        exists = true
      }
    }
    return {
      sha256: str(att, "sha256") ?? "",
      fileUri: str(att, "fileUri") || (absPath ? pathToFileUri(absPath) : ""),
      filename,
      mime,
      exists,
      supported: isSupportedAttachmentMime(mime),
    }
  })
}

export function buildStageHandoffBody(input: StageHandoffPacketInput): Record<string, unknown> {
  const wsId = input.workstreamId ?? input.workUnitId
  return {
    ...(wsId ? { workstream_id: wsId, work_unit_id: wsId } : {}),
    ...(input.targetHarness ? { target_harness_id: input.targetHarness } : {}),
    ...(input.createSuccessorRun !== undefined ? { create_successor_run: input.createSuccessorRun } : {}),
    ...(input.sourceRunId ? { source_run_id: input.sourceRunId } : {}),
    ...(input.goal ? { goal: input.goal } : {}),
    ...(input.modelRef ? { model_ref: input.modelRef } : {}),
    ...(input.attachments ? { attachments: input.attachments } : {}),
    ...(input.draftText ? { draft_text: input.draftText } : {}),
    ...(input.stageFrom ? { stage_from: input.stageFrom } : {}),
    ...(input.stageTo ? { stage_to: input.stageTo } : {}),
    ...(input.triggerSignal ? { trigger_signal: input.triggerSignal } : {}),
  }
}

export function mapHandoffFromDaemon(
  d: Record<string, unknown>,
  input: StageHandoffPacketInput,
  fsMod: FsLike,
  pathMod: PathLike,
): StageHandoffPacketResponse {
  const bundleObj = isRecord(d.handoff_bundle) ? d.handoff_bundle : null
  const manifestPath = str(d, "manifest_path") ?? (bundleObj ? str(bundleObj, "manifest_path") : undefined)
  let rawManifestMarkdown: string | null = null
  if (manifestPath && fsMod.existsSync(manifestPath)) {
    try {
      rawManifestMarkdown = fsMod.readFileSync(manifestPath, "utf8")
    } catch {
      // intentional: unreadable MANIFEST.md falls back to inline response markdown
    }
  }
  const fallbackAtts: Record<string, unknown>[] = (input.attachments ?? []).map((a) => ({
    ...(a.name !== undefined ? { name: a.name } : {}),
    ...(a.mime !== undefined ? { mime: a.mime } : {}),
    path: a.path,
  }))
  const packet = isRecord(d.packet) ? d.packet : null
  const bundlePath =
    nstr(d, "manifest_path") ?? (bundleObj ? nstr(bundleObj, "manifest_path") : null) ?? nstr(d, "bundle_path")
  const manifestMarkdown =
    rawManifestMarkdown !== null
      ? rawManifestMarkdown
      : typeof d.manifest_markdown === "string"
        ? d.manifest_markdown
        : packet && typeof packet.markdown === "string"
          ? packet.markdown
          : null
  const rawAtts = Array.isArray(d.attachments) ? recs(d, "attachments") : fallbackAtts
  return {
    ok: true,
    ...(str(d, "project_id") !== undefined ? { project_id: str(d, "project_id") } : {}),
    handoff_id: nstr(d, "handoff_id") ?? (bundleObj ? nstr(bundleObj, "handoff_id") : null),
    packet,
    manifest_markdown: manifestMarkdown,
    bundle_path: bundlePath,
    attachments: mapHandoffAttachments(rawAtts, fsMod, pathMod),
    successor_run_id: nstr(d, "successor_run_id"),
    supersedes_run_id: nstr(d, "supersedes_run_id"),
  }
}

export function mapReassignWorkstreamResponse(d: Record<string, unknown>): ReassignWorkstreamResponse {
  return {
    ok: bool(d, "ok") ?? true,
    ...(str(d, "project_id") !== undefined ? { project_id: str(d, "project_id") } : {}),
    ...(str(d, "run_id") !== undefined ? { run_id: str(d, "run_id") } : {}),
    ...(str(d, "workstream_id") !== undefined ? { workstream_id: str(d, "workstream_id") } : {}),
    ...(str(d, "canonical_namespace") !== undefined ? { canonical_namespace: str(d, "canonical_namespace") } : {}),
    ...(str(d, "assignment_state") !== undefined ? { assignment_state: str(d, "assignment_state") } : {}),
    ...(num(d, "updated_loops") !== undefined ? { updated_loops: num(d, "updated_loops") } : {}),
    ...(num(d, "updated_commits") !== undefined ? { updated_commits: num(d, "updated_commits") } : {}),
    ...(num(d, "updated_receipts") !== undefined ? { updated_receipts: num(d, "updated_receipts") } : {}),
  }
}

export function mapInstallSkillsResponse(
  d: Record<string, unknown>,
  fallbackScope: "global" | "project",
): InstallSkillsResponse {
  const scopeRaw = str(d, "scope")
  const scope: "global" | "project" = scopeRaw === "project" ? "project" : scopeRaw === "global" ? "global" : fallbackScope
  const skills = recs(d, "skills")
  const installedCount = num(d, "installed_count") ?? skills.filter((s) => bool(s, "installed") === true).length
  return { ok: bool(d, "ok") ?? true, scope, installed_count: installedCount, skills }
}

export function mapWireHarnessesResponse(d: Record<string, unknown>): WireHarnessesResponse {
  const targets = recs(d, "targets")
  const updatedCount =
    num(d, "updated_count") ??
    targets.filter((t) => {
      const action = str(t, "action")
      return action === "installed" || action === "updated"
    }).length
  return { ok: bool(d, "ok") ?? true, updated_count: updatedCount, targets }
}

export function mapEcosystemDiagnosticsResponse(d: Record<string, unknown>): GetEcosystemDiagnosticsResponse {
  const healthy = bool(d, "ok") ?? bool(d, "healthy") ?? false
  const totalObjects = num(d, "checked_objects") ?? num(d, "registry_objects") ?? num(d, "total_objects") ?? 0
  const checks = Array.isArray(d.checks)
    ? recs(d, "checks")
    : [...recs(d, "registry_violations"), ...recs(d, "runtime_violations"), ...recs(d, "warnings")]
  const summary = str(d, "summary") ?? (healthy ? "Ecosystem healthy" : "Ecosystem diagnostics reported issues")
  return { ok: true, healthy, total_objects: totalObjects, checks, summary, report: d }
}

export function parseSseEventBlock(block: string): { readonly projectId: string | null; readonly kind: string } | null {
  let eventName = "message"
  const dataLines: string[] = []
  let sawCommentOnly = true
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith(":")) continue
    sawCommentOnly = false
    if (line.startsWith("event:")) eventName = line.slice("event:".length).trim() || "message"
    else if (line.startsWith("data:")) dataLines.push(line.slice("data:".length).trimStart())
  }
  if (sawCommentOnly || dataLines.length === 0) return null
  let projectId: string | null = null
  let kind = eventName
  try {
    const parsed: unknown = JSON.parse(dataLines.join("\n"))
    if (isRecord(parsed)) {
      projectId = nstr(parsed, "projectId")
      kind = str(parsed, "kind") ?? kind
    }
  } catch {
    // intentional: non-JSON SSE payload still triggers hubUpdated notification
  }
  return { projectId, kind }
}

export async function execCliSubprocessJson(params: {
  readonly childProcMod: ExecFileChildProcessLike
  readonly cmd: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string | undefined>>
  readonly signal?: AbortSignal
  readonly allowNonZeroJson?: boolean
}): Promise<{ readonly ok: boolean; readonly data: Record<string, unknown> | null; readonly error: string | null }> {
  if (params.signal?.aborted) return { ok: false, data: null, error: "Operation aborted" }
  if (typeof params.childProcMod.execFile !== "function") {
    return { ok: false, data: null, error: "CLI runner execFile is unavailable" }
  }
  return await new Promise((resolve) => {
    let settled = false
    let childHandle: ExecFileChildHandle | void = undefined
    const finish = (res: { readonly ok: boolean; readonly data: Record<string, unknown> | null; readonly error: string | null }) => {
      if (settled) return
      settled = true
      params.signal?.removeEventListener("abort", onAbort)
      resolve(res)
    }
    const onAbort = () => {
      try {
        childHandle?.kill?.("SIGTERM")
      } catch {
        // intentional: best-effort child process termination on IPC abort
      }
      finish({ ok: false, data: null, error: "Operation aborted" })
    }
    params.signal?.addEventListener("abort", onAbort, { once: true })

    childHandle = params.childProcMod.execFile!(
      params.cmd,
      params.args,
      { env: params.env, timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        let parsed: Record<string, unknown> | null = null
        if (stdout.trim().length > 0) {
          try {
            const raw: unknown = JSON.parse(stdout)
            if (isRecord(raw)) parsed = raw
          } catch {
            // intentional: non-JSON CLI stdout falls back to error message
          }
        }
        if (parsed && (!error || params.allowNonZeroJson)) {
          finish({ ok: true, data: parsed, error: null })
          return
        }
        const errMsg =
          (parsed && isRecord(parsed.error) ? str(parsed.error, "message") : undefined) ??
          (parsed ? str(parsed, "error") : undefined) ??
          (stderr.trim() || error?.message || "CLI command failed")
        finish({ ok: false, data: parsed, error: sanitizeScrubbedError(errMsg, "CLI command failed", 400) })
      },
    )
  })
}
