import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { parseJsonc } from "../governance/readiness.ts"
import { safeParseObject, type L2DriftAuditReport } from "../governance/frontmatter-graph.ts"
import type { EffectOutboxRow } from "../honeycomb/outbox-repo.ts"
import type { CockpitActionItem } from "../rpc.ts"
import type { KbErrorPatternRecord } from "./error-patterns.ts"

export const L3_REF_CHECK_EFFECT_TYPE = "l3.ref_check" as const

export interface ReferencePinDriftAlert {
  readonly alias: string
  readonly source: "opencode_reference" | "stack_skill"
  readonly pinnedRef: string
  readonly installedVersion: string
  readonly packageName: string
  readonly severity: "high" | "warn"
  readonly plainSummary: string
  readonly suggestedCommand: string
}

export interface ReferencePinDriftReport {
  readonly projectRoot: string
  readonly ok: boolean
  readonly configPath: string | null
  readonly checkedPinCount: number
  readonly alerts: readonly ReferencePinDriftAlert[]
  readonly summary: string
}

export interface L3RefCheckOutboxResult {
  readonly effectId: string
  readonly effectType: typeof L3_REF_CHECK_EFFECT_TYPE
  readonly report: ReferencePinDriftReport
}

interface PinCandidate {
  readonly alias: string
  readonly source: "opencode_reference" | "stack_skill"
  readonly packageName: string
  readonly pinnedRef: string
}

const SEMVER_EXACT_RE = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/
const SCOPED_BRACE_PIN_RE = /(@[a-z0-9._-]+)\/\{([a-z0-9._,-]+)\}@v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/gi
const EXPLICIT_PKG_AT_VER_RE = /(@[a-z0-9._-]+\/[a-z0-9._-]+|\b[a-z][a-z0-9._-]{1,40})@v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/gi
const EXPLICIT_PKG_SPACE_VER_RE = /(?:^|[\s(,])(@[a-z0-9._-]+\/[a-z0-9._-]+|\bsolid-js|\btypescript|\bbun-types)\s+v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?=[\s),.;]|$)/gi
const PACKAGE_PINS_VER_RE = /\bpackage\s+pins?\s*:\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/i
const STACK_PIN_LINE_RE = /\*\*Pin:\*\*\s*`stack:([^`]+)`\s*`version:([^`]+)`([^\n]*)/

function isRegularFile(absPath: string): boolean {
  if (!existsSync(absPath)) return false
  try {
    return statSync(absPath).isFile()
  } catch {
    return false
  }
}

function normalizeSemver(raw: string): string {
  return raw.trim().replace(/^v/i, "")
}

function compareSeverity(pinned: string, installed: string): "high" | "warn" {
  const parseCore = (v: string): readonly [number, number, number] => {
    const parts = normalizeSemver(v).split("-")[0]!.split(".")
    return [Number(parts[0] ?? 0), Number(parts[1] ?? 0), Number(parts[2] ?? 0)]
  }
  const [pMaj, pMin] = parseCore(pinned)
  const [iMaj, iMin] = parseCore(installed)
  return pMaj !== iMaj || pMin !== iMin ? "high" : "warn"
}

function readInstalledPackageVersion(projectRoot: string, packageName: string): string | null {
  const pkgPath = path.join(projectRoot, "node_modules", ...packageName.split("/"), "package.json")
  if (!isRegularFile(pkgPath)) return null
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown }
    return typeof parsed.version === "string" && parsed.version.trim().length > 0 ? parsed.version.trim() : null
  } catch {
    return null
  }
}

function inferPackagesForReference(
  alias: string,
  entry: Record<string, unknown>,
  projectRoot: string,
): string[] {
  const out: string[] = []
  if (typeof entry.package === "string" && entry.package.trim()) out.push(entry.package.trim())
  if (Array.isArray(entry.packages)) {
    for (const p of entry.packages) {
      if (typeof p === "string" && p.trim()) out.push(p.trim())
    }
  }
  if (out.length > 0) return [...new Set(out)]

  const repo = typeof entry.repository === "string" ? entry.repository.toLowerCase() : ""
  const lowerAlias = alias.toLowerCase()
  const candidates: string[] = []
  if (repo === "anomalyco/opencode" || lowerAlias.includes("opencode")) {
    candidates.push("@opencode/plugin", "@opencode/client", "@opencode/theme")
  } else if (repo === "anomalyco/opentui" || lowerAlias.includes("opentui")) {
    candidates.push(lowerAlias.includes("solid") ? "@opentui/solid" : "@opentui/core")
  } else if (repo === "agentclientprotocol/typescript-sdk" || lowerAlias.includes("acp-ts-sdk")) {
    candidates.push("@agentclientprotocol/sdk")
  } else if (repo.includes("/")) {
    const repoName = repo.split("/")[1]
    if (repoName) candidates.push(repoName)
  }

  return candidates.filter((pkg) => readInstalledPackageVersion(projectRoot, pkg) !== null)
}

function extractDescriptionPins(
  alias: string,
  entry: Record<string, unknown>,
  projectRoot: string,
): PinCandidate[] {
  const desc = typeof entry.description === "string" ? entry.description : ""
  if (!desc) return []
  // Strip parenthetical cache-lag commentary such as "(HEAD ..., newest cached tag v2.4.2)" or "cache HEAD ... at v0.9.13"
  const cleaned = desc.replace(/\([^)]*(?:cache|cached|HEAD)[^)]*\)/gi, " ")
  const found: PinCandidate[] = []

  for (const m of cleaned.matchAll(SCOPED_BRACE_PIN_RE)) {
    const scope = m[1]!
    const names = m[2]!.split(",").map((s) => s.trim()).filter(Boolean)
    const ver = m[3]!
    for (const name of names) {
      const pkg = `${scope}/${name}`
      if (readInstalledPackageVersion(projectRoot, pkg) !== null) {
        found.push({ alias, source: "opencode_reference", packageName: pkg, pinnedRef: ver })
      }
    }
  }

  for (const m of cleaned.matchAll(EXPLICIT_PKG_AT_VER_RE)) {
    const pkg = m[1]!
    const ver = m[2]!
    if (readInstalledPackageVersion(projectRoot, pkg) !== null) {
      found.push({ alias, source: "opencode_reference", packageName: pkg, pinnedRef: ver })
    }
  }

  for (const m of cleaned.matchAll(EXPLICIT_PKG_SPACE_VER_RE)) {
    const pkg = m[1]!
    const ver = m[2]!
    if (readInstalledPackageVersion(projectRoot, pkg) !== null) {
      found.push({ alias, source: "opencode_reference", packageName: pkg, pinnedRef: ver })
    }
  }

  const pinsMatch = PACKAGE_PINS_VER_RE.exec(cleaned)
  if (pinsMatch) {
    const ver = pinsMatch[1]!
    for (const pkg of inferPackagesForReference(alias, entry, projectRoot)) {
      found.push({ alias, source: "opencode_reference", packageName: pkg, pinnedRef: ver })
    }
  }

  return found
}

function collectOpencodeReferencePins(
  projectRoot: string,
): { readonly configPath: string | null; readonly candidates: PinCandidate[] } {
  const configPath = isRegularFile(path.join(projectRoot, "opencode.json"))
    ? "opencode.json"
    : isRegularFile(path.join(projectRoot, "opencode.jsonc"))
      ? "opencode.jsonc"
      : null
  if (!configPath) return { configPath: null, candidates: [] }

  let parsed: unknown
  try {
    parsed = parseJsonc(readFileSync(path.join(projectRoot, configPath), "utf8"))
  } catch {
    return { configPath, candidates: [] }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { configPath, candidates: [] }
  }
  const refs = (parsed as Record<string, unknown>).references
  if (!refs || typeof refs !== "object" || Array.isArray(refs)) {
    return { configPath, candidates: [] }
  }

  const candidates: PinCandidate[] = []
  for (const alias of Object.keys(refs as Record<string, unknown>).sort()) {
    const rawEntry = (refs as Record<string, unknown>)[alias]
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) continue
    const entry = rawEntry as Record<string, unknown>
    if (entry.hidden === true) continue

    const explicitFieldPin =
      (typeof entry.tag === "string" && entry.tag.trim()) ||
      (typeof entry.ref === "string" && entry.ref.trim()) ||
      (typeof entry.pin === "string" && entry.pin.trim()) ||
      (typeof entry.version === "string" && entry.version.trim()) ||
      (typeof entry.branch === "string" && SEMVER_EXACT_RE.test(entry.branch.trim()) ? entry.branch.trim() : "")

    if (explicitFieldPin && SEMVER_EXACT_RE.test(explicitFieldPin)) {
      for (const pkg of inferPackagesForReference(alias, entry, projectRoot)) {
        candidates.push({ alias, source: "opencode_reference", packageName: pkg, pinnedRef: explicitFieldPin })
      }
    }

    candidates.push(...extractDescriptionPins(alias, entry, projectRoot))
  }

  return { configPath, candidates }
}

function collectStackSkillPins(projectRoot: string): PinCandidate[] {
  const skillsDir = path.join(projectRoot, ".agents", "skills")
  if (!existsSync(skillsDir)) return []
  let entries
  try {
    entries = readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    return []
  }

  const candidates: PinCandidate[] = []
  for (const entry of entries) {
    if (!entry.name.startsWith("stack-")) continue
    const skillPath = path.join(skillsDir, entry.name, "SKILL.md")
    if (!isRegularFile(skillPath)) continue
    let raw = ""
    try {
      raw = readFileSync(skillPath, "utf8")
    } catch {
      continue
    }
    const match = STACK_PIN_LINE_RE.exec(raw)
    if (!match) continue
    const primaryPkg = match[1]!.trim()
    const primaryVer = match[2]!.trim()
    if (SEMVER_EXACT_RE.test(primaryVer) && readInstalledPackageVersion(projectRoot, primaryPkg) !== null) {
      candidates.push({ alias: entry.name, source: "stack_skill", packageName: primaryPkg, pinnedRef: primaryVer })
    }
    const trailing = match[3] ?? ""
    const extraMappings: ReadonlyArray<readonly [RegExp, string]> = [
      [/`core:([^`]+)`/, "@opentui/core"],
      [/`solid:([^`]+)`/, "solid-js"],
    ]
    for (const [re, pkg] of extraMappings) {
      const em = re.exec(trailing)
      if (em && SEMVER_EXACT_RE.test(em[1]!.trim()) && readInstalledPackageVersion(projectRoot, pkg) !== null) {
        candidates.push({ alias: entry.name, source: "stack_skill", packageName: pkg, pinnedRef: em[1]!.trim() })
      }
    }
  }
  return candidates
}

// Strictly non-destructive read-only pin-drift check comparing opencode.json(c) references
// and local stack skill pins against installed node_modules package.json versions.
export function detectReferencePinDrift(projectRoot: string): ReferencePinDriftReport {
  const resolvedRoot = path.resolve(projectRoot)
  const { configPath, candidates: refPins } = collectOpencodeReferencePins(resolvedRoot)
  const skillPins = collectStackSkillPins(resolvedRoot)

  const seen = new Set<string>()
  const deduped: PinCandidate[] = []
  for (const item of [...refPins, ...skillPins]) {
    const key = `${item.source}\0${item.alias}\0${item.packageName}`
    if (seen.has(key)) continue
    seen.add(key)
    deduped.push(item)
  }

  const alerts: ReferencePinDriftAlert[] = []
  for (const pin of deduped) {
    const installedVersion = readInstalledPackageVersion(resolvedRoot, pin.packageName)
    if (!installedVersion) continue
    if (normalizeSemver(pin.pinnedRef) === normalizeSemver(installedVersion)) continue
    const severity = compareSeverity(pin.pinnedRef, installedVersion)
    const plainSummary =
      pin.source === "stack_skill"
        ? `Skill ${pin.alias} pins ${pin.pinnedRef} vs installed ${pin.packageName} ${installedVersion}`
        : `Pinned ${pin.pinnedRef} vs installed ${pin.packageName} ${installedVersion}`
    const suggestedCommand = "bun run substrate gov audit"
    alerts.push({
      alias: pin.alias,
      source: pin.source,
      pinnedRef: pin.pinnedRef,
      installedVersion,
      packageName: pin.packageName,
      severity,
      plainSummary,
      suggestedCommand,
    })
  }

  const summary =
    alerts.length === 0
      ? `0 reference pin-drift alert(s) (${deduped.length} pin(s) checked)`
      : `${alerts.length} reference pin-drift alert(s) across ${deduped.length} checked pin(s)`

  return {
    projectRoot: resolvedRoot,
    ok: alerts.length === 0,
    configPath,
    checkedPinCount: deduped.length,
    alerts,
    summary,
  }
}

/** Outbox worker handler for `effect_type: "l3.ref_check"` (strictly read-only on repo files). */
export function processL3RefCheckOutboxEffect(
  effect: EffectOutboxRow,
  projectRoot: string,
): L3RefCheckOutboxResult {
  if (effect.effect_type !== L3_REF_CHECK_EFFECT_TYPE) {
    throw new Error(
      `processL3RefCheckOutboxEffect: expected "${L3_REF_CHECK_EFFECT_TYPE}", received "${effect.effect_type}"`,
    )
  }
  const payload = safeParseObject(effect.payload_json)
  const targetRoot =
    typeof payload.projectRoot === "string" && payload.projectRoot.trim().length > 0
      ? payload.projectRoot
      : projectRoot
  return {
    effectId: effect.effect_id,
    effectType: L3_REF_CHECK_EFFECT_TYPE,
    report: detectReferencePinDrift(targetRoot),
  }
}

export interface CloseoutNudgeSignal {
  readonly ok: boolean
  readonly reason: string
  readonly exitCode: number | null
  readonly tamperedTestFiles: readonly string[]
}

export interface BuildWorkflowNudgesInput {
  readonly worktreeRoot: string
  readonly sessionId?: string
  readonly testCommand?: string
  readonly closeout?: CloseoutNudgeSignal | null
  readonly driftAudit?: L2DriftAuditReport | null
  readonly pinDrift?: ReferencePinDriftReport | null
  readonly errorPatterns?: readonly KbErrorPatternRecord[]
}

function compactPlainLine(raw: string, maxLen = 62): string {
  const cleaned = raw
    .replace(/\bat\s+[^\s(]+\s+\([^)]+\)/g, "")
    .replace(/\berror\s+TS\d+:\s*/gi, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 1)}…`
}

/** Synthesizes plain-English 3:Actions workflow nudges actionable via [y] without raw compiler/graph telemetry. */
export function buildWorkflowNudges(input: BuildWorkflowNudgesInput): readonly CockpitActionItem[] {
  const nudges: CockpitActionItem[] = []
  const worktreeRoot = path.resolve(input.worktreeRoot)

  if (input.closeout && !input.closeout.ok) {
    const r = input.closeout.reason
    const title =
      r === "tampered_test_files"
        ? "Re-run tests after test file edits"
        : r === "nonzero_exit" || r === "non_pass_outcome"
          ? "Re-run failing verification checks"
          : "Run impacted tests after code edits"
    const detail =
      r === "tampered_test_files"
        ? `Test files changed (${input.closeout.tamperedTestFiles.slice(0, 2).join(", ")}) — fresh run required`
        : r === "stale_worktree_tree_sha"
          ? "Code or config files changed since the last passing check"
          : r === "nonzero_exit"
            ? `Last verification check failed (exit ${input.closeout.exitCode ?? 1})`
            : "Record a fresh passing check before closing this slice"
    nudges.push({
      id: "nudge:stale-tests",
      kind: "nudge",
      title,
      detail: compactPlainLine(detail, 62),
      sessionId: input.sessionId,
      command: input.testCommand ?? "bun test",
      worktreeRoot,
      resolved: false,
      primaryKey: "y",
      hint: "[y] Run impacted tests",
    })
  }

  if (input.driftAudit && !input.driftAudit.ok && input.driftAudit.totalDriftCount > 0) {
    const count = input.driftAudit.totalDriftCount
    nudges.push({
      id: "nudge:gov-drift",
      kind: "nudge",
      title: "Refresh drifted governance anchors",
      detail: `${count} governance anchor check${count === 1 ? " needs" : "s need"} attention`,
      sessionId: input.sessionId,
      command: "bun run substrate gov audit",
      worktreeRoot,
      resolved: false,
      primaryKey: "y",
      hint: "[y] Check governance anchors",
    })
  }

  if (input.pinDrift && input.pinDrift.alerts.length > 0) {
    const first = input.pinDrift.alerts[0]!
    const extra = input.pinDrift.alerts.length - 1
    nudges.push({
      id: `nudge:pin-drift:${first.alias}`,
      kind: "nudge",
      title: `Align pinned reference ${first.alias} with installed ${first.packageName} ${first.installedVersion}`,
      detail: compactPlainLine(
        extra > 0 ? `${first.plainSummary} (+${extra} more pin update${extra === 1 ? "" : "s"})` : first.plainSummary,
        62,
      ),
      sessionId: input.sessionId,
      command: first.suggestedCommand,
      worktreeRoot,
      resolved: false,
      primaryKey: "y",
      hint: "[y] Verify reference pins",
    })
  }

  for (const pattern of (input.errorPatterns ?? []).slice(0, 3)) {
    const detail = compactPlainLine(
      `${pattern.repairDiffSummary || pattern.symptomSummary} (seen ${pattern.occurrences}x)`,
    )
    nudges.push({
      id: `nudge:error-pattern:${pattern.patternId}`,
      kind: "nudge",
      title: `Review recurring fix pattern for ${pattern.codeAnchor}`,
      detail,
      sessionId: input.sessionId,
      command: pattern.toolOrCommand,
      worktreeRoot,
      resolved: false,
      primaryKey: "y",
      hint: "[y] Re-run verified check",
    })
  }

  return nudges
}
