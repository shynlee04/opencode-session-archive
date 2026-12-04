import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import type { Database } from "bun:sqlite"
import { normalizeRepoPath, sha256Hex } from "../archive/primitives.ts"
import type { EffectOutboxRow } from "../honeycomb/outbox-repo.ts"
import { runImmediateTransaction } from "../honeycomb/schema-ddl.ts"
import { assessGovernanceReadiness, type GovernanceReadinessReport, type TildePathViolation } from "./readiness.ts"

export const L2_DRIFT_AUDIT_EFFECT_TYPE = "l2.drift_audit" as const

const EXCLUDED_PLANNING_SEGMENTS = new Set(["notes-for-human-used-only", ".git", "node_modules"])
const ROOT_GOVERNANCE_FILES = [
  "AGENTS.md", "GLOSSARY.md", "GLOSSARY-MAP.md", "STRUCTURE.md", "PROJECT.md", "ROADMAP.md", "STATE.md",
] as const
const STEM_ID_PREFIX_RE = /^([A-Z]{2,6}(?:-[A-Z0-9]+)*-\d+)\b/

export type GovernanceEdgeRelation =
  | "requires" | "governed_by_adr" | "depends_on" | "leases_path"
  | "binds_symbol" | "verified_by_test" | "verified_by_receipt"

export interface ParsedYamlFrontmatter {
  readonly hasFrontmatter: boolean
  readonly id?: string; readonly kind?: string; readonly uri?: string
  readonly title?: string; readonly status?: string; readonly phase?: string | null
  readonly githubIssue: number | null
  readonly requirements: readonly string[]; readonly adrAnchors: readonly string[]
  readonly dependencies: readonly string[]; readonly writeLease: readonly string[]
  readonly codeAnchors: readonly string[]; readonly testAnchors: readonly string[]
  readonly receiptAnchors: readonly string[]; readonly slices: readonly string[]
  readonly updatedAt?: string
  readonly raw: Readonly<Record<string, unknown>>
}

export interface ScannedGovernanceDoc {
  readonly uri: string; readonly id: string; readonly kind: string; readonly relPath: string
  readonly title: string; readonly status: string; readonly phase: string | null
  readonly githubIssue: number | null; readonly contentSha256: string; readonly updatedAt: string
  readonly frontmatter: ParsedYamlFrontmatter
}

export interface GovernanceGraphSyncReport {
  readonly projectRoot: string; readonly totalDocs: number; readonly upsertedCount: number
  readonly unchangedCount: number; readonly deletedCount: number; readonly edgeCount: number
}

export interface GovernanceAnchorDrift {
  readonly docUri: string; readonly docId: string; readonly relPath: string
  readonly kind: "code_anchor" | "test_anchor"; readonly anchor: string; readonly expectedPath: string
}

export interface GovernanceBrokenEdge {
  readonly srcUri: string; readonly srcId: string; readonly relPath: string
  readonly relation: string; readonly dstUri: string; readonly rawRef: string
}

export interface UnverifiedReqAnchor {
  readonly docUri: string; readonly docId: string; readonly relPath: string
  readonly status: string; readonly reqId: string; readonly reason: string
}

export interface L2DriftAuditReport {
  readonly projectRoot: string; readonly ok: boolean; readonly totalDriftCount: number
  readonly scannedDocCount: number; readonly ignoredSupersededCount: number
  readonly readiness: GovernanceReadinessReport
  readonly staleCodeAnchors: readonly GovernanceAnchorDrift[]
  readonly staleTestAnchors: readonly GovernanceAnchorDrift[]
  readonly brokenEdges: readonly GovernanceBrokenEdge[]
  readonly unverifiedReqAnchors: readonly UnverifiedReqAnchor[]
  readonly tildePathViolations: readonly TildePathViolation[]
  readonly summary: string
}

export interface L2DriftOutboxResult {
  readonly effectId: string
  readonly effectType: typeof L2_DRIFT_AUDIT_EFFECT_TYPE
  readonly syncReport: GovernanceGraphSyncReport | null
  readonly audit: L2DriftAuditReport
}

interface StoredGovernanceDocRow {
  readonly uri: string; readonly id: string; readonly kind: string; readonly rel_path: string
  readonly title: string; readonly status: string; readonly phase: string | null
  readonly github_issue: number | null; readonly content_sha256: string
  readonly frontmatter_json: string; readonly updated_at: string
}
interface StoredGovernanceEdgeRow {
  readonly src_uri: string; readonly dst_uri: string; readonly relation: string; readonly metadata_json: string
}
interface VerificationReceiptRow {
  readonly receipt_uri: string; readonly command: string; readonly exit_code: number
  readonly outcome: string; readonly test_files_sha256_json: string
  readonly executed_at: number; readonly rowid: number
}
interface IndexedReceipt extends VerificationReceiptRow {
  readonly orderIdx: number; readonly passed: boolean
  readonly testedPaths: readonly string[]; readonly isFullSuite: boolean
}

export function hasTable(db: Database | null | undefined, tableName: string): boolean {
  if (!db) return false
  try { return Boolean(db.query("SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ? LIMIT 1").get(tableName)) }
  catch { return false }
}

export function safeParseObject(json: string | null | undefined): Record<string, unknown> {
  if (!json) return {}
  try {
    const parsed = JSON.parse(json) as unknown
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function stripInlineComment(raw: string): string {
  let quote: '"' | "'" | null = null
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (quote === '"') { if (ch === "\\") i += 1; else if (ch === '"') quote = null }
    else if (quote === "'") { if (ch === "'" && raw[i + 1] === "'") i += 1; else if (ch === "'") quote = null }
    else if (ch === '"' || ch === "'") quote = ch
    else if (ch === "#" && (i === 0 || /\s/.test(raw[i - 1]!))) return raw.slice(0, i).trim()
  }
  return raw.trim()
}

function parseYamlScalar(rawInput: string): unknown {
  const s = stripInlineComment(rawInput)
  if (s === "" || s === "null" || s === "~") return null
  if (s === "true") return true
  if (s === "false") return false
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return s.slice(1, -1).replace(/\\(["\\ntr])/g, (_, e: string) => (e === "n" ? "\n" : e === "t" ? "\t" : e === "r" ? "\r" : e))
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1).replace(/''/g, "'")
  if (/^-?\d+$/.test(s)) return Number.parseInt(s, 10)
  return s
}

function parseInlineYamlArray(rawInput: string): string[] {
  const inner = rawInput.slice(1, -1).trim()
  if (!inner) return []
  const items: string[] = []
  let cur = ""
  let quote: '"' | "'" | null = null
  const flush = () => {
    const val = parseYamlScalar(cur)
    if (val !== null && String(val).trim().length > 0) items.push(String(val).trim())
    cur = ""
  }
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!
    if (quote === '"') { cur += ch; if (ch === "\\" && i + 1 < inner.length) cur += inner[++i]!; else if (ch === '"') quote = null }
    else if (quote === "'") { cur += ch; if (ch === "'" && inner[i + 1] === "'") cur += inner[++i]!; else if (ch === "'") quote = null }
    else if (ch === '"' || ch === "'") { quote = ch; cur += ch }
    else if (ch === ",") flush()
    else cur += ch
  }
  flush()
  return items
}

function asStringList(...values: unknown[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const push = (val: unknown) => {
    const s = typeof val === "string" ? val.trim() : val == null ? "" : String(val).trim()
    if (s && !seen.has(s)) { seen.add(s); out.push(s) }
  }
  for (const v of values) Array.isArray(v) ? v.forEach(push) : push(v)
  return out
}

function asOptionalString(...values: unknown[]): string | undefined {
  for (const val of values) {
    if (typeof val === "string" && val.trim().length > 0) return val.trim()
    if (typeof val === "number" && Number.isFinite(val)) return String(val)
  }
  return undefined
}

const asNullableInt = (val: unknown): number | null =>
  typeof val === "number" && Number.isInteger(val) ? val
    : typeof val === "string" && /^-?\d+$/.test(val.trim()) ? Number.parseInt(val.trim(), 10) : null

/** Zero-dependency YAML frontmatter parser for L2 governance documents. */
export function parseYamlFrontmatter(markdown: string): ParsedYamlFrontmatter {
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(markdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"))
  if (!match) {
    return {
      hasFrontmatter: false, githubIssue: null, requirements: [], adrAnchors: [],
      dependencies: [], writeLease: [], codeAnchors: [], testAnchors: [], receiptAnchors: [], slices: [], raw: {},
    }
  }
  const raw: Record<string, unknown> = {}
  let activeListKey: string | null = null
  for (const line of match[1]!.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    if (activeListKey !== null && /^\s*-\s+/.test(line)) {
      const parsed = parseYamlScalar(line.replace(/^\s*-\s+/, ""))
      const list = Array.isArray(raw[activeListKey]) ? (raw[activeListKey] as unknown[]) : []
      if (parsed !== null && String(parsed).trim().length > 0) list.push(String(parsed).trim())
      raw[activeListKey] = list
      continue
    }
    const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line)
    if (!kv) { activeListKey = null; continue }
    const key = kv[1]!.trim()
    const rest = stripInlineComment(kv[2]!)
    if (rest === "") { raw[key] = []; activeListKey = key; continue }
    activeListKey = null
    raw[key] = rest.startsWith("[") && rest.endsWith("]") ? parseInlineYamlArray(rest) : parseYamlScalar(rest)
  }
  return {
    hasFrontmatter: true, id: asOptionalString(raw.id), kind: asOptionalString(raw.kind),
    uri: asOptionalString(raw.uri), title: asOptionalString(raw.title), status: asOptionalString(raw.status),
    phase: asOptionalString(raw.phase) ?? null, githubIssue: asNullableInt(raw.github_issue),
    requirements: asStringList(raw.requirements, raw.spec_requirements),
    adrAnchors: asStringList(raw.adr_anchors, raw.adrs),
    dependencies: asStringList(raw.dependencies, raw.depends_on),
    writeLease: asStringList(raw.write_lease), codeAnchors: asStringList(raw.code_anchors),
    testAnchors: asStringList(raw.test_anchors),
    receiptAnchors: asStringList(raw.receipt_anchors, raw.verification_receipts),
    slices: asStringList(raw.slices),
    updatedAt: asOptionalString(raw.updated, raw.updated_at, raw.date), raw,
  }
}

export function isSupersededGovernanceStatus(status: string): boolean {
  const norm = status.trim().toLowerCase()
  return norm.includes("superseded") || norm === "historical_e1" || norm === "archived" || norm === "folded"
}

function inferDocKind(relPath: string): string {
  const l = relPath.toLowerCase()
  if (l === "agents.md") return "steering"
  if (l === "glossary.md" || l === "glossary-map.md") return "glossary"
  if (l === "structure.md") return "structure"
  if (/(?:^|\/)(?:project|roadmap|state)\.md$/.test(l)) return "skeleton"
  if (l.endsWith("spec.md")) return "spec"
  if (l.includes("/tickets/")) return "ticket"
  if (l.includes("/architecture/") && path.basename(l).startsWith("adr-")) return "adr"
  if (l.endsWith("plan.md")) return "plan"
  if (l.includes("/research/")) return "research"
  if (l.includes("/reviews/")) return "review"
  return l.endsWith("uat.md") ? "uat" : "doc"
}

function extractFirstHeading(markdown: string): string | null {
  const body = markdown.replace(/^\uFEFF/, "").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
  return /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ?? null
}

function collectGovernanceMarkdownPaths(projectRoot: string): string[] {
  const relPaths: string[] = []
  for (const rootFile of ROOT_GOVERNANCE_FILES) {
    const abs = path.join(projectRoot, rootFile)
    if (existsSync(abs) && statSync(abs).isFile()) relPaths.push(rootFile)
  }
  const planningDir = path.join(projectRoot, ".planning")
  if (existsSync(planningDir) && statSync(planningDir).isDirectory()) {
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (EXCLUDED_PLANNING_SEGMENTS.has(entry.name)) continue
        const abs = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(abs)
        else if (entry.isFile() && entry.name.endsWith(".md")) {
          const rel = normalizeRepoPath(path.relative(projectRoot, abs))
          if (!rel.split("/").includes("notes-for-human-used-only")) relPaths.push(rel)
        }
      }
    }
    walk(planningDir)
  }
  return [...new Set(relPaths)].sort()
}

export function scanGovernanceDocs(projectRoot: string): readonly ScannedGovernanceDoc[] {
  const resolvedRoot = path.resolve(projectRoot)
  const repoSlug = path.basename(resolvedRoot) || "repo"
  const usedUris = new Set<string>()
  const docs: ScannedGovernanceDoc[] = []

  for (const relPath of collectGovernanceMarkdownPaths(resolvedRoot)) {
    const absPath = path.join(resolvedRoot, relPath)
    let rawContent = ""
    let mtimeIso = new Date().toISOString().slice(0, 10)
    try {
      rawContent = readFileSync(absPath, "utf8")
      mtimeIso = statSync(absPath).mtime.toISOString().slice(0, 10)
    } catch { continue }
    const frontmatter = parseYamlFrontmatter(rawContent)
    const stem = path.basename(relPath, ".md")
    const relNoExt = relPath.replace(/\.md$/i, "").replace(/^\.planning\//, "")
    const baseUri = frontmatter.uri ?? `hm://${repoSlug}/${relNoExt}`
    const uri = usedUris.has(baseUri) ? `${baseUri}#${relPath}` : baseUri
    usedUris.add(uri)
    docs.push({
      uri, id: frontmatter.id ?? stem, kind: frontmatter.kind ?? inferDocKind(relPath), relPath,
      title: frontmatter.title ?? extractFirstHeading(rawContent) ?? stem, status: frontmatter.status ?? "active",
      phase: frontmatter.phase ?? null, githubIssue: frontmatter.githubIssue,
      contentSha256: sha256Hex(rawContent), updatedAt: frontmatter.updatedAt ?? mtimeIso, frontmatter,
    })
  }
  return docs
}

function extractAnchorFilePath(rawAnchor: string): string {
  return rawAnchor.trim().replace(/^(?:path|test):/, "").replace(/#.*$/, "").replace(/:L?\d+(?:-L?\d+)?$/i, "").trim()
}

function existsWithinRoot(resolvedRoot: string, candidate: string, allowRootItself = false): boolean {
  const resolved = path.resolve(resolvedRoot, candidate)
  const rel = path.relative(resolvedRoot, resolved)
  return (rel === "" ? allowRootItself : !rel.startsWith("..") && !path.isAbsolute(rel)) && existsSync(resolved)
}

function anchorExistsOnDisk(projectRoot: string, rawAnchor: string): { readonly exists: boolean; readonly expectedPath: string } {
  const filePart = extractAnchorFilePath(rawAnchor)
  if (!filePart) return { exists: false, expectedPath: rawAnchor }
  const resolvedRoot = path.resolve(projectRoot)
  if (filePart.includes("*")) {
    return { exists: existsWithinRoot(resolvedRoot, filePart.split("*")[0]!.replace(/\/+$/, "") || ".", true), expectedPath: filePart }
  }
  return { exists: existsWithinRoot(resolvedRoot, filePart), expectedPath: filePart }
}

function buildDocEdges(
  doc: ScannedGovernanceDoc,
  projectRoot: string,
  docByUri: ReadonlyMap<string, ScannedGovernanceDoc>,
  docById: ReadonlyMap<string, ScannedGovernanceDoc>,
  docByRelPath: ReadonlyMap<string, ScannedGovernanceDoc>,
) {
  const edges: Array<{ srcUri: string; dstUri: string; relation: GovernanceEdgeRelation; metadata: Record<string, unknown> }> = []
  const seen = new Set<string>()
  const push = (relation: GovernanceEdgeRelation, dstUri: string, metadata: Record<string, unknown>) => {
    const key = `${relation}\0${dstUri}`
    if (seen.has(key)) return
    seen.add(key)
    edges.push({ srcUri: doc.uri, dstUri, relation, metadata })
  }
  const resolveTarget = (rawRef: string) => {
    const t = rawRef.trim()
    return docByUri.get(t) ?? docById.get(t) ?? docById.get(t.toUpperCase()) ?? docByRelPath.get(normalizeRepoPath(t))
  }

  for (const req of doc.frontmatter.requirements) {
    push("requires", req.startsWith("hm://") ? req : `hm://req/${req}`, { rawRef: req })
  }
  for (const adr of doc.frontmatter.adrAnchors) {
    const target = resolveTarget(adr)
    push("governed_by_adr", target ? target.uri : adr.startsWith("hm://") ? adr : `hm://adr/${adr}`, { rawRef: adr, resolved: Boolean(target) })
  }
  for (const dep of doc.frontmatter.dependencies) {
    const target = resolveTarget(dep)
    if (target) push("depends_on", target.uri, { rawRef: dep, resolved: true })
    else if (!dep.startsWith("hm://") && dep.includes("/") && existsWithinRoot(projectRoot, dep)) {
      push("depends_on", `path:${normalizeRepoPath(dep)}`, { rawRef: dep, resolved: true, kind: "disk_path" })
    } else {
      push("depends_on", dep.startsWith("hm://") ? dep : `hm://ref/${dep}`, { rawRef: dep, resolved: false })
    }
  }
  for (const lease of doc.frontmatter.writeLease) push("leases_path", `path:${normalizeRepoPath(lease)}`, { rawRef: lease })
  for (const code of doc.frontmatter.codeAnchors) {
    const filePath = normalizeRepoPath(extractAnchorFilePath(code))
    push("binds_symbol", code.includes("#") ? `symbol:${code.trim()}` : `path:${filePath}`, { rawRef: code, filePath })
  }
  for (const testPath of doc.frontmatter.testAnchors) {
    const filePath = normalizeRepoPath(extractAnchorFilePath(testPath))
    push("verified_by_test", `test:${filePath}`, { rawRef: testPath, filePath })
  }
  for (const receipt of doc.frontmatter.receiptAnchors) push("verified_by_receipt", receipt.trim(), { rawRef: receipt })
  return edges
}

/** Syncs L2 YAML frontmatter + hm:// docs into governance_doc and governance_edge inside BEGIN IMMEDIATE, gated by content_sha256. */
export function syncGovernanceGraph(db: Database, projectRoot: string): GovernanceGraphSyncReport {
  const resolvedRoot = path.resolve(projectRoot)
  const scanned = scanGovernanceDocs(resolvedRoot)
  const docByUri = new Map<string, ScannedGovernanceDoc>()
  const docById = new Map<string, ScannedGovernanceDoc>()
  const docByRelPath = new Map<string, ScannedGovernanceDoc>()
  for (const doc of scanned) {
    docByUri.set(doc.uri, doc)
    docByRelPath.set(doc.relPath, doc)
    if (!docById.has(doc.id)) docById.set(doc.id, doc)
    if (!docById.has(doc.id.toUpperCase())) docById.set(doc.id.toUpperCase(), doc)
    const stemPrefix = STEM_ID_PREFIX_RE.exec(path.basename(doc.relPath, ".md"))?.[1]
    if (stemPrefix && !docById.has(stemPrefix.toUpperCase())) docById.set(stemPrefix.toUpperCase(), doc)
  }

  return runImmediateTransaction(db, () => {
    const existingRows = db.query("SELECT uri, rel_path, content_sha256 FROM governance_doc").all() as Array<{
      uri: string; rel_path: string; content_sha256: string
    }>
    const existingByRel = new Map(existingRows.map((r) => [r.rel_path, r]))
    const deletedRels = new Set<string>()

    let deletedCount = 0
    for (const row of existingRows) {
      const nextForRel = docByRelPath.get(row.rel_path)
      const nextForUri = docByUri.get(row.uri)
      if (!nextForRel || nextForRel.uri !== row.uri || (nextForUri && nextForUri.relPath !== row.rel_path)) {
        db.query("DELETE FROM governance_edge WHERE src_uri = ?").run(row.uri)
        db.query("DELETE FROM governance_doc WHERE uri = ?").run(row.uri)
        deletedRels.add(row.rel_path)
        if (!nextForRel) deletedCount += 1
      }
    }

    let upsertedCount = 0
    let unchangedCount = 0
    const upsertDoc = db.query(
      `INSERT INTO governance_doc (
         uri, id, kind, rel_path, title, status, phase, github_issue, content_sha256, frontmatter_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(uri) DO UPDATE SET
         id = excluded.id, kind = excluded.kind, rel_path = excluded.rel_path, title = excluded.title,
         status = excluded.status, phase = excluded.phase, github_issue = excluded.github_issue,
         content_sha256 = excluded.content_sha256, frontmatter_json = excluded.frontmatter_json, updated_at = excluded.updated_at`,
    )

    for (const doc of scanned) {
      const prev = existingByRel.get(doc.relPath)
      if (prev && !deletedRels.has(doc.relPath) && prev.uri === doc.uri && prev.content_sha256 === doc.contentSha256) {
        unchangedCount += 1
        continue
      }
      upsertDoc.run(
        doc.uri, doc.id, doc.kind, doc.relPath, doc.title, doc.status, doc.phase,
        doc.githubIssue, doc.contentSha256, JSON.stringify(doc.frontmatter), doc.updatedAt,
      )
      upsertedCount += 1
    }

    let edgeCount = 0
    if (upsertedCount > 0 || deletedCount > 0) {
      // Rebuild edges across indexed docs when any doc changed so newly added targets resolve deterministically.
      db.query("DELETE FROM governance_edge").run()
      const insertEdge = db.query(
        "INSERT OR REPLACE INTO governance_edge (src_uri, dst_uri, relation, metadata_json) VALUES (?, ?, ?, ?)",
      )
      for (const doc of scanned) {
        for (const edge of buildDocEdges(doc, resolvedRoot, docByUri, docById, docByRelPath)) {
          insertEdge.run(edge.srcUri, edge.dstUri, edge.relation, JSON.stringify(edge.metadata))
          edgeCount += 1
        }
      }
    } else {
      edgeCount = (db.query("SELECT COUNT(*) AS c FROM governance_edge").get() as { c?: number } | null)?.c ?? 0
    }

    return { projectRoot: resolvedRoot, totalDocs: scanned.length, upsertedCount, unchangedCount, deletedCount, edgeCount }
  })
}

const receiptMatchesAnchor = (r: IndexedReceipt, anchorPath: string): boolean =>
  r.testedPaths.includes(anchorPath) || r.command.includes(anchorPath) || (r.isFullSuite && r.testedPaths.length === 0)

function findUnverifiedReason(
  doc: StoredGovernanceDocRow, testAnchors: readonly string[], docEdges: readonly StoredGovernanceEdgeRow[],
  receipts: readonly IndexedReceipt[], receiptByUri: ReadonlyMap<string, IndexedReceipt>,
): string | null {
  const linkedUris = new Set(docEdges.filter((e) => e.relation === "verified_by_receipt").map((e) => e.dst_uri))
  const latestLinkedPass = [...linkedUris]
    .map((uri) => receiptByUri.get(uri))
    .filter((r): r is IndexedReceipt => r !== undefined && r.passed)
    .sort((a, b) => a.orderIdx - b.orderIdx)[0]
  const hasNewerDocFail = (orderIdx: number): boolean =>
    receipts.some((r) => r.orderIdx < orderIdx && !r.passed &&
      (linkedUris.has(r.receipt_uri) || (doc.id.length > 0 && r.command.includes(doc.id)) || (r.isFullSuite && r.testedPaths.length === 0)))

  const anchors = testAnchors.map((a) => normalizeRepoPath(extractAnchorFilePath(a))).filter(Boolean)
  if (anchors.length === 0) {
    return latestLinkedPass && !hasNewerDocFail(latestLinkedPass.orderIdx)
      ? null : `ticket ${doc.id} is ${doc.status} without a non-superseded passing verified_by_receipt`
  }
  const missingOrFailed = anchors.filter((anchor) => {
    const latest = receipts.find((r) => receiptMatchesAnchor(r, anchor))
    const anchorOk = Boolean(latest?.passed && !hasNewerDocFail(latest.orderIdx))
    const linkedOk = Boolean(latestLinkedPass && !hasNewerDocFail(latestLinkedPass.orderIdx) &&
      !receipts.some((r) => r.orderIdx < latestLinkedPass.orderIdx && !r.passed && receiptMatchesAnchor(r, anchor)))
    return !anchorOk && !linkedOk
  })
  return missingOrFailed.length === 0 ? null : `ticket ${doc.id} is ${doc.status} with unverified test_anchor(s): ${missingOrFailed.join(", ")}`
}

/** Read-only L2 drift audit (safe on `{ readonly: true }` or null DB via `sqlite_master` guards). */
export function runL2DriftAudit(db: Database | null, projectRoot: string): L2DriftAuditReport {
  const resolvedRoot = path.resolve(projectRoot)
  const readiness = assessGovernanceReadiness(resolvedRoot)

  const docs = hasTable(db, "governance_doc")
    ? (db!.query("SELECT * FROM governance_doc ORDER BY rel_path ASC").all() as StoredGovernanceDocRow[]) : []
  const edges = hasTable(db, "governance_edge")
    ? (db!.query("SELECT src_uri, dst_uri, relation, metadata_json FROM governance_edge").all() as StoredGovernanceEdgeRow[]) : []
  const rawReceipts = hasTable(db, "verification_receipt")
    ? (db!.query("SELECT receipt_uri, command, exit_code, outcome, test_files_sha256_json, executed_at, rowid FROM verification_receipt ORDER BY executed_at DESC, rowid DESC").all() as VerificationReceiptRow[])
    : []
  const receipts: IndexedReceipt[] = rawReceipts.map((r, orderIdx) => ({
    ...r, orderIdx, passed: r.exit_code === 0 && r.outcome.trim().toLowerCase() === "pass",
    testedPaths: Object.keys(safeParseObject(r.test_files_sha256_json)).map((p) => normalizeRepoPath(p)),
    isFullSuite: /\bbun\s+(?:run\s+)?test(?:\s|$)/.test(r.command) && !/test\/[^\s]+\.test\.tsx?/.test(r.command),
  }))

  const docByUri = new Map(docs.map((d) => [d.uri, d]))
  const receiptByUri = new Map(receipts.map((r) => [r.receipt_uri, r]))
  const edgesBySrc = new Map<string, StoredGovernanceEdgeRow[]>()
  for (const edge of edges) {
    const list = edgesBySrc.get(edge.src_uri) ?? []
    list.push(edge)
    edgesBySrc.set(edge.src_uri, list)
  }

  const staleCodeAnchors: GovernanceAnchorDrift[] = []
  const staleTestAnchors: GovernanceAnchorDrift[] = []
  const brokenEdges: GovernanceBrokenEdge[] = []
  const unverifiedReqAnchors: UnverifiedReqAnchor[] = []
  let ignoredSupersededCount = 0

  const collectStale = (doc: StoredGovernanceDocRow, anchors: readonly string[] | undefined, kind: "code_anchor" | "test_anchor", target: GovernanceAnchorDrift[]) => {
    for (const anchor of anchors ?? []) {
      const check = anchorExistsOnDisk(resolvedRoot, anchor)
      if (!check.exists) target.push({ docUri: doc.uri, docId: doc.id, relPath: doc.rel_path, kind, anchor, expectedPath: check.expectedPath })
    }
  }

  for (const doc of docs) {
    if (isSupersededGovernanceStatus(doc.status)) { ignoredSupersededCount += 1; continue }
    const fm = safeParseObject(doc.frontmatter_json) as Partial<ParsedYamlFrontmatter>
    const docEdges = edgesBySrc.get(doc.uri) ?? []
    collectStale(doc, fm.codeAnchors, "code_anchor", staleCodeAnchors)
    collectStale(doc, fm.testAnchors, "test_anchor", staleTestAnchors)

    for (const edge of docEdges) {
      const meta = safeParseObject(edge.metadata_json)
      const rawRef = typeof meta.rawRef === "string" && meta.rawRef.length > 0 ? meta.rawRef : edge.dst_uri
      const brokenAdr = edge.relation === "governed_by_adr" && !docByUri.has(edge.dst_uri)
      const brokenDep = edge.relation === "depends_on" && !docByUri.has(edge.dst_uri) &&
        !(edge.dst_uri.startsWith("path:") && existsWithinRoot(resolvedRoot, edge.dst_uri.slice("path:".length)))
      const brokenHm = edge.relation !== "governed_by_adr" && edge.relation !== "depends_on" &&
        edge.dst_uri.startsWith("hm://") && !edge.dst_uri.startsWith("hm://req/") && !edge.dst_uri.startsWith("hm://receipt/") &&
        !docByUri.has(edge.dst_uri)
      if (brokenAdr || brokenDep || brokenHm) {
        brokenEdges.push({ srcUri: doc.uri, srcId: doc.id, relPath: doc.rel_path, relation: edge.relation, dstUri: edge.dst_uri, rawRef })
      }
    }

    const normStatus = doc.status.trim().toLowerCase()
    if ((normStatus === "engineering_verified" || normStatus === "done") && (doc.kind.toLowerCase() === "ticket" || (fm.requirements?.length ?? 0) > 0)) {
      const reason = findUnverifiedReason(doc, fm.testAnchors ?? [], docEdges, receipts, receiptByUri)
      if (reason) {
        for (const reqId of fm.requirements && fm.requirements.length > 0 ? fm.requirements : ["(ticket)"]) {
          unverifiedReqAnchors.push({ docUri: doc.uri, docId: doc.id, relPath: doc.rel_path, status: doc.status, reqId, reason })
        }
      }
    }
  }

  const tildePathViolations = readiness.tildePathViolations
  const totalDriftCount =
    staleCodeAnchors.length + staleTestAnchors.length + brokenEdges.length + unverifiedReqAnchors.length + tildePathViolations.length
  const summary =
    totalDriftCount === 0
      ? `0 L2 drift issues (${docs.length - ignoredSupersededCount} active docs, ${ignoredSupersededCount} superseded ignored)`
      : `${totalDriftCount} L2 drift issue(s): ${staleCodeAnchors.length} code_anchor, ${staleTestAnchors.length} test_anchor, ${brokenEdges.length} broken_edge, ${unverifiedReqAnchors.length} unverified_req, ${tildePathViolations.length} tilde_path`

  return {
    projectRoot: resolvedRoot, ok: totalDriftCount === 0, totalDriftCount,
    scannedDocCount: docs.length, ignoredSupersededCount, readiness,
    staleCodeAnchors, staleTestAnchors, brokenEdges, unverifiedReqAnchors, tildePathViolations, summary,
  }
}

/** Outbox worker handler for `effect_type: "l2.drift_audit"`. */
export function processL2DriftOutboxEffect(db: Database, effect: EffectOutboxRow, projectRoot: string): L2DriftOutboxResult {
  if (effect.effect_type !== L2_DRIFT_AUDIT_EFFECT_TYPE) {
    throw new Error(`processL2DriftOutboxEffect: expected "${L2_DRIFT_AUDIT_EFFECT_TYPE}", received "${effect.effect_type}"`)
  }
  const payload = safeParseObject(effect.payload_json)
  const targetRoot = typeof payload.projectRoot === "string" && payload.projectRoot.trim().length > 0 ? payload.projectRoot : projectRoot
  const syncReport = payload.sync === false ? null : syncGovernanceGraph(db, targetRoot)
  return { effectId: effect.effect_id, effectType: L2_DRIFT_AUDIT_EFFECT_TYPE, syncReport, audit: runL2DriftAudit(db, targetRoot) }
}
