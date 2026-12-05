import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import ts from "typescript"

export const HARD_LOC_CEILING = 1000

// Verified 0 active monoliths >= 1,000 LOC across all of src/ (final CTL5-02 split completed).
export const LEGACY_MONOLITH_ALLOWLIST: Readonly<Record<string, string>> = {}

// Verified 0 current violations under src/viewports/** and src/changes/**; keep empty so any new regression fails.
export const LEGACY_READONLY_ALLOWLIST: Readonly<Record<string, string>> = {}

export type BoundaryRuleId =
  | "tui-forbidden-import"
  | "readonly-writable-db-import"
  | "non-opencode-runtime-import"
  | "plugin-opencode-type-only"
  | "loc-ceiling-exceeded"
  | "stale-monolith-allowlist"
  | "stale-readonly-allowlist"
  | "forbidden-private-store-access"
  | "t3code-readonly-sqlite-required"
  | "e3-import-cycle"
  | "e3-empty-catch"
  | "steward-credential-path-forbidden"
  | "doc-consistency-violation"

export interface BoundaryViolation {
  readonly rule: BoundaryRuleId
  readonly file: string
  readonly line?: number
  readonly detail: string
}

export interface SourceFileSnapshot {
  readonly relPath: string
  readonly content: string
}

export interface ModuleReference {
  readonly specifier: string
  readonly resolvedPath: string | null
  readonly line: number
  readonly kind: "import" | "export" | "dynamic-import" | "require" | "import-equals" | "import-type"
  readonly isStatementTypeOnly: boolean
  readonly importedNames: readonly string[]
  readonly isNamespaceOrDefault: boolean
}

export interface BoundaryCheckOptions {
  readonly monolithAllowlist?: Readonly<Record<string, string>>
  readonly readonlyAllowlist?: Readonly<Record<string, string>>
  readonly locCeiling?: number
}

function normalizePosix(filePath: string): string {
  return filePath.split(path.sep).join("/").replace(/^\.\//, "")
}

function resolveRelativeSpecifier(relPath: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null
  const dir = path.posix.dirname(normalizePosix(relPath))
  const resolved = normalizePosix(path.posix.normalize(path.posix.join(dir, specifier))).replace(/\/+$/, "")
  return resolved === "" ? "." : resolved
}

export function countLoc(content: string): number {
  if (content.length === 0) return 0
  return content.replace(/\r?\n$/, "").split(/\r?\n/).length
}

export function extractModuleReferences(relPath: string, content: string): readonly ModuleReference[] {
  const scriptKind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, scriptKind)
  const refs: ModuleReference[] = []

  const lineOf = (node: ts.Node): number =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text
      const clause = node.importClause
      const importedNames: string[] = []
      let isNamespaceOrDefault = false

      if (clause?.name) isNamespaceOrDefault = true
      if (clause?.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          isNamespaceOrDefault = true
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            importedNames.push(el.propertyName?.text ?? el.name.text)
          }
        }
      }

      refs.push({
        specifier,
        resolvedPath: resolveRelativeSpecifier(relPath, specifier),
        line: lineOf(node),
        kind: "import",
        isStatementTypeOnly: clause?.isTypeOnly === true,
        importedNames,
        isNamespaceOrDefault,
      })
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text
      const importedNames: string[] = []
      let isNamespaceOrDefault = false

      if (!node.exportClause || ts.isNamespaceExport(node.exportClause)) {
        isNamespaceOrDefault = true
      } else if (ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) {
          importedNames.push(el.propertyName?.text ?? el.name.text)
        }
      }

      refs.push({
        specifier,
        resolvedPath: resolveRelativeSpecifier(relPath, specifier),
        line: lineOf(node),
        kind: "export",
        isStatementTypeOnly: node.isTypeOnly === true,
        importedNames,
        isNamespaceOrDefault,
      })
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      const specifier = node.moduleReference.expression.text
      refs.push({
        specifier,
        resolvedPath: resolveRelativeSpecifier(relPath, specifier),
        line: lineOf(node),
        kind: "import-equals",
        isStatementTypeOnly: node.isTypeOnly === true,
        importedNames: [],
        isNamespaceOrDefault: true,
      })
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      const specifier = node.argument.literal.text
      refs.push({
        specifier,
        resolvedPath: resolveRelativeSpecifier(relPath, specifier),
        line: lineOf(node),
        kind: "import-type",
        isStatementTypeOnly: true,
        importedNames: [],
        isNamespaceOrDefault: false,
      })
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const firstArg = node.arguments[0]
      if (firstArg && ts.isStringLiteralLike(firstArg)) {
        const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
        const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require"
        if (isDynamicImport || isRequire) {
          const specifier = firstArg.text
          refs.push({
            specifier,
            resolvedPath: resolveRelativeSpecifier(relPath, specifier),
            line: lineOf(node),
            kind: isDynamicImport ? "dynamic-import" : "require",
            isStatementTypeOnly: false,
            importedNames: [],
            isNamespaceOrDefault: true,
          })
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sf)
  return refs
}

export function collectActiveSourceFiles(repoRoot: string): SourceFileSnapshot[] {
  const results: SourceFileSnapshot[] = []
  for (const rootFile of ["index.ts", "tui.tsx"]) {
    const abs = path.join(repoRoot, rootFile)
    if (existsSync(abs) && statSync(abs).isFile()) {
      results.push({ relPath: rootFile, content: readFileSync(abs, "utf8") })
    }
  }
  const srcRoot = path.join(repoRoot, "src")
  if (existsSync(srcRoot)) {
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(abs)
        } else if (entry.isFile() && /\.(?:[cm]?ts|tsx)$/.test(entry.name)) {
          const relPath = normalizePosix(path.relative(repoRoot, abs))
          results.push({ relPath, content: readFileSync(abs, "utf8") })
        }
      }
    }
    walk(srcRoot)
  }
  return results.sort((a, b) => a.relPath.localeCompare(b.relPath))
}

function isUiFile(relPath: string): boolean {
  return relPath === "tui.tsx" || relPath.startsWith("src/tui/") || relPath.startsWith("src/ui/")
}

function isReadonlyQueryFile(relPath: string): boolean {
  return (
    relPath.startsWith("src/viewports/") ||
    relPath.startsWith("src/changes/") ||
    relPath === "src/cli-renderers.ts"
  )
}

function isHostFreeRuntimeFile(relPath: string): boolean {
  return (
    relPath.startsWith("src/changes/") ||
    relPath.startsWith("src/registry/") ||
    relPath.startsWith("src/control/")
  )
}

function forbiddenUiImportReason(ref: ModuleReference): string | null {
  if (ref.specifier === "bun:sqlite") return "bun:sqlite"
  if (ref.specifier === "hivemind-substrate" || ref.specifier === "hivemind-substrate/server") {
    return `root package self-import (${ref.specifier})`
  }
  const resolved = ref.resolvedPath
  if (resolved === null) return null
  if (resolved === "." || /^index(?:\.[cm]?[jt]s)?$/.test(resolved)) return `root index barrel (${resolved})`
  if (resolved === "src/archive" || resolved.startsWith("src/archive/")) return resolved
  if (resolved === "src/spine" || resolved.startsWith("src/spine/")) return resolved
  if (resolved === "src/honeycomb" || resolved.startsWith("src/honeycomb/")) return resolved
  if (/^src\/plugin(?:\.[cm]?[jt]s)?$/.test(resolved)) return resolved
  return null
}

const WRITABLE_DB_EXPORTS = new Set([
  "initSyncDatabase",
  "ensureHoneycombSchema",
  "runImmediateTransaction",
  "configureWalPragmas",
  "writeIncrementalIndex",
  "writeIndex",
  "applyIncrementalIndex",
  "commitWithOutbox",
  "commitWithOutboxLocked",
  "enqueueEffect",
  "acquireWriterLock",
  "acquireWriterLockAsync",
  "releaseWriterLock",
  "withWriterLock",
  "withWriterLockAsync",
  "reclaimExpiredLeases",
  "leaseNextEffect",
  "completeEffect",
  "failEffect",
  "runEffectWorkerOnce",
  "syncAnalyzedFilesToDb",
  "recordTestImpactEdges",
  "processL1OutboxEffect",
  "indexCodebase",
  "indexSingleFileSkeleton",
  "mineGitCochange",
  "updateGitCoChangeIncremental",
  "ensureCodeGraphSchema",
  "ensureCochangeSchema",
])

const WRITABLE_HONEYCOMB_MODULE_RE =
  /^src\/honeycomb(?:\/(?:index|schema-ddl|watermark-repo|outbox-repo)(?:\.[cm]?[jt]s)?)?$/

function writableDbImportReason(ref: ModuleReference): string | null {
  if (ref.isStatementTypeOnly) return null
  const writableNames = ref.importedNames.filter((name) => WRITABLE_DB_EXPORTS.has(name))
  if (writableNames.length > 0) {
    return `${writableNames.join(", ")} from ${ref.specifier}`
  }
  const resolved = ref.resolvedPath ?? ""
  if (/^src\/archive\/index-db(?:\.[cm]?[jt]s)?$/.test(resolved)) {
    return `writable DB initializer module ${resolved}`
  }
  const isUnscopedImport = ref.isNamespaceOrDefault || ref.importedNames.length === 0
  if (isUnscopedImport && /^src\/(?:archive|spine)(?:\/index(?:\.[cm]?[jt]s)?)?$/.test(resolved)) {
    return `barrel namespace/default import from ${resolved} (re-exports initSyncDatabase)`
  }
  if (
    isUnscopedImport &&
    (WRITABLE_HONEYCOMB_MODULE_RE.test(resolved) || ref.specifier.includes("outbox-repo"))
  ) {
    return `namespace/default/unscoped import from writable honeycomb module ${resolved || ref.specifier}`
  }
  return null
}

export function checkBoundaries(
  files: readonly SourceFileSnapshot[],
  options: BoundaryCheckOptions = {},
): readonly BoundaryViolation[] {
  const monolithAllowlist = options.monolithAllowlist ?? LEGACY_MONOLITH_ALLOWLIST
  const readonlyAllowlist = options.readonlyAllowlist ?? LEGACY_READONLY_ALLOWLIST
  const locCeiling = options.locCeiling ?? HARD_LOC_CEILING

  const violations: BoundaryViolation[] = []
  const seenAllowlistedMonoliths = new Set<string>()
  const seenAllowlistedReadonly = new Set<string>()

  for (const file of files) {
    const relPath = normalizePosix(file.relPath)
    const loc = countLoc(file.content)

    if (loc >= locCeiling) {
      if (relPath in monolithAllowlist) {
        seenAllowlistedMonoliths.add(relPath)
      } else {
        violations.push({
          rule: "loc-ceiling-exceeded",
          file: relPath,
          detail: `${loc} LOC reaches hard ceiling (>= ${locCeiling} LOC); split into < 600 LOC deep modules`,
        })
      }
    }

    const refs = extractModuleReferences(relPath, file.content)

    if (isUiFile(relPath)) {
      for (const ref of refs) {
        const reason = forbiddenUiImportReason(ref)
        if (reason) {
          violations.push({
            rule: "tui-forbidden-import",
            file: relPath,
            line: ref.line,
            detail: `UI module forbids importing ${reason} (via ${ref.kind} "${ref.specifier}")`,
          })
        }
      }
    }

    if (isReadonlyQueryFile(relPath)) {
      for (const ref of refs) {
        const reason = writableDbImportReason(ref)
        if (reason) {
          if (relPath in readonlyAllowlist) {
            seenAllowlistedReadonly.add(relPath)
          } else {
            violations.push({
              rule: "readonly-writable-db-import",
              file: relPath,
              line: ref.line,
              detail: `Read-only query module forbids importing ${reason}`,
            })
          }
        }
      }
    }

    if (isHostFreeRuntimeFile(relPath)) {
      for (const ref of refs) {
        if (ref.specifier.startsWith("@opencode/") && !ref.isStatementTypeOnly) {
          violations.push({
            rule: "non-opencode-runtime-import",
            file: relPath,
            line: ref.line,
            detail: `Module forbids runtime import from "${ref.specifier}" (${ref.kind}); use statement-level import type only if needed`,
          })
        }
      }
    }

    if (relPath === "src/plugin.ts" || relPath.startsWith("src/opencode/")) {
      for (const ref of refs) {
        if (ref.specifier.startsWith("@opencode/") && !ref.isStatementTypeOnly) {
          violations.push({
            rule: "plugin-opencode-type-only",
            file: relPath,
            line: ref.line,
            detail: `${relPath} must keep "${ref.specifier}" strictly statement-level import type (found ${ref.kind})`,
          })
        }
      }
    }
  }

  for (const [allowPath, ticket] of Object.entries(monolithAllowlist)) {
    if (!seenAllowlistedMonoliths.has(allowPath)) {
      violations.push({
        rule: "stale-monolith-allowlist",
        file: allowPath,
        detail: `LEGACY_MONOLITH_ALLOWLIST entry (${ticket}) is now < ${locCeiling} LOC or deleted; remove it to lock the burn-down`,
      })
    }
  }

  for (const [allowPath, ticket] of Object.entries(readonlyAllowlist)) {
    if (!seenAllowlistedReadonly.has(allowPath)) {
      violations.push({
        rule: "stale-readonly-allowlist",
        file: allowPath,
        detail: `LEGACY_READONLY_ALLOWLIST entry (${ticket}) no longer violates read-only isolation; remove it`,
      })
    }
  }

  return violations
}

const FORBIDDEN_STORE_LITERAL_CHECKS: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
  { label: ".claude/projects/.../*.jsonl", re: /\.claude(?:\/|\\|\[\\\\\/\])projects.*jsonl/i },
  { label: "Cursor state.vscdb", re: /state\\?\.vscdb/i },
  { label: ".codex/*.sqlite", re: /\.codex(?:\/|\\|\[\\\\\/\]).*(?:sqlite|\bdb\b)/i },
  { label: ".codex/sessions/.../*.jsonl", re: /\.codex(?:\/|\\|\[\\\\\/\])sessions.*jsonl/i },
  { label: "userdata/secrets", re: /userdata(?:\/|\\|\[\\\\\/\])secrets/i },
  { label: "userdata/clerk", re: /userdata(?:\/|\\|\[\\\\\/\])clerk/i },
]

const DENYLIST_VALIDATOR_FILES = new Set([
  "src/daemon/adapters/index.ts",
  "src/daemon/adapters/t3code.ts",
])

const DENYLIST_CONST_NAMES = new Set([
  "FORBIDDEN_PRIVATE_STORE_PATTERNS",
  "T3_FORBIDDEN_PATH_PATTERNS",
])

function foldPlusStringExpr(node: ts.Expression): string {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map((s) => `\${_}${s.literal.text}`).join("")
  }
  if (ts.isParenthesizedExpression(node)) return foldPlusStringExpr(node.expression)
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return foldPlusStringExpr(node.left) + foldPlusStringExpr(node.right)
  }
  return "${_}"
}

function collectBunSqliteBindings(sf: ts.SourceFile): {
  readonly direct: Set<string>
  readonly namespaces: Set<string>
} {
  const direct = new Set<string>(["Database"])
  const namespaces = new Set<string>()
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.moduleSpecifier.text !== "bun:sqlite") {
      continue
    }
    const clause = stmt.importClause
    if (!clause || clause.isTypeOnly) continue
    if (clause.name) direct.add(clause.name.text)
    if (clause.namedBindings) {
      if (ts.isNamespaceImport(clause.namedBindings)) {
        namespaces.add(clause.namedBindings.name.text)
      } else if (ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          if (!el.isTypeOnly) direct.add(el.name.text)
        }
      }
    }
  }
  return { direct, namespaces }
}

function isBunSqliteOpenExpr(
  expr: ts.Expression,
  sf: ts.SourceFile,
  bindings: { readonly direct: ReadonlySet<string>; readonly namespaces: ReadonlySet<string> },
): boolean {
  const text = expr.getText(sf).trim()
  for (const name of bindings.direct) {
    if (text === name || text === `${name}.open`) return true
  }
  for (const ns of bindings.namespaces) {
    if (text === `${ns}.Database` || text === `${ns}.Database.open` || text === `${ns}.default` || text === `${ns}.default.open`) {
      return true
    }
  }
  return false
}

function isInsideAllowedDenylistRegex(relPath: string, node: ts.Node): boolean {
  if (!DENYLIST_VALIDATOR_FILES.has(relPath) || !ts.isRegularExpressionLiteral(node)) return false
  let cur: ts.Node | undefined = node.parent
  while (cur) {
    if (ts.isVariableDeclaration(cur) && ts.isIdentifier(cur.name) && DENYLIST_CONST_NAMES.has(cur.name.text)) {
      return true
    }
    cur = cur.parent
  }
  return false
}

function hasReadonlyTrueArg(args: ts.NodeArray<ts.Expression> | undefined): boolean {
  if (!args || args.length < 2) return false
  const opts = args[1]
  if (!opts || !ts.isObjectLiteralExpression(opts)) return false
  return opts.properties.some(
    (prop) =>
      ts.isPropertyAssignment(prop) &&
      ((ts.isIdentifier(prop.name) && prop.name.text === "readonly") ||
        (ts.isStringLiteral(prop.name) && prop.name.text === "readonly")) &&
      prop.initializer.kind === ts.SyntaxKind.TrueKeyword,
  )
}

export function checkForbiddenPrivateStoreBoundaries(
  files: readonly SourceFileSnapshot[],
): readonly BoundaryViolation[] {
  const violations: BoundaryViolation[] = []

  for (const file of files) {
    const relPath = normalizePosix(file.relPath)
    const scriptKind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    const sf = ts.createSourceFile(relPath, file.content, ts.ScriptTarget.Latest, true, scriptKind)
    const lineOf = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1

    const checkText = (node: ts.Node, text: string): void => {
      if (isInsideAllowedDenylistRegex(relPath, node)) return
      for (const check of FORBIDDEN_STORE_LITERAL_CHECKS) {
        if (check.re.test(text)) {
          violations.push({
            rule: "forbidden-private-store-access",
            file: relPath,
            line: lineOf(node),
            detail: `Forbidden UNKNOWN/UNVERIFIED private store reference (${check.label}) outside explicit denylist regex`,
          })
        }
      }
    }

    let t3DbOpens = 0
    const sqliteBindings = relPath === "src/daemon/adapters/t3code.ts" ? collectBunSqliteBindings(sf) : null

    const isPlusChild = (n: ts.Node): boolean =>
      Boolean(
        n.parent &&
          ts.isBinaryExpression(n.parent) &&
          n.parent.operatorToken.kind === ts.SyntaxKind.PlusToken,
      )

    const visit = (node: ts.Node): void => {
      if (
        (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
        !isPlusChild(node)
      ) {
        checkText(node, node.text)
      } else if (ts.isRegularExpressionLiteral(node)) {
        checkText(node, node.text)
      } else if (ts.isTemplateExpression(node) && !isPlusChild(node)) {
        const joined = node.head.text + node.templateSpans.map((s) => `\${_}${s.literal.text}`).join("")
        checkText(node, joined)
      } else if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
        !isPlusChild(node)
      ) {
        checkText(node, foldPlusStringExpr(node))
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(sf)
        if (callee === "join" || callee === "resolve" || callee.endsWith(".join") || callee.endsWith(".resolve")) {
          const litParts = node.arguments.map((arg) =>
            ts.isStringLiteralLike(arg) ? arg.text : "${_}",
          )
          if (litParts.length > 0) checkText(node, litParts.join("/"))
        }
        if (sqliteBindings) {
          const firstArg = node.arguments[0]
          const isDynamicSqlite =
            (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
              (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
            firstArg !== undefined &&
            ts.isStringLiteralLike(firstArg) &&
            firstArg.text === "bun:sqlite"
          if (isDynamicSqlite) {
            violations.push({
              rule: "t3code-readonly-sqlite-required",
              file: relPath,
              line: lineOf(node),
              detail: 'src/daemon/adapters/t3code.ts forbids dynamic import/require of "bun:sqlite"',
            })
          } else if (isBunSqliteOpenExpr(node.expression, sf, sqliteBindings)) {
            t3DbOpens += 1
            if (!hasReadonlyTrueArg(node.arguments)) {
              violations.push({
                rule: "t3code-readonly-sqlite-required",
                file: relPath,
                line: lineOf(node),
                detail: "src/daemon/adapters/t3code.ts MUST open SQLite strictly with { readonly: true }",
              })
            }
          }
        }
      }

      if (sqliteBindings && ts.isNewExpression(node) && isBunSqliteOpenExpr(node.expression, sf, sqliteBindings)) {
        t3DbOpens += 1
        if (!hasReadonlyTrueArg(node.arguments)) {
          violations.push({
            rule: "t3code-readonly-sqlite-required",
            file: relPath,
            line: lineOf(node),
            detail: "src/daemon/adapters/t3code.ts MUST open SQLite strictly with { readonly: true }",
          })
        }
      }

      ts.forEachChild(node, visit)
    }

    visit(sf)

    if (relPath === "src/daemon/adapters/t3code.ts") {
      const refs = extractModuleReferences(relPath, file.content)
      for (const ref of refs) {
        if (ref.isStatementTypeOnly) continue
        const bad = ref.importedNames.filter((n) => n === "initSyncDatabase" || n === "ensureHoneycombSchema" || n === "configureWalPragmas")
        if (bad.length > 0) {
          violations.push({
            rule: "t3code-readonly-sqlite-required",
            file: relPath,
            line: ref.line,
            detail: `src/daemon/adapters/t3code.ts forbids importing writable DB initializer (${bad.join(", ")})`,
          })
        }
      }
      if (t3DbOpens === 0) {
        violations.push({
          rule: "t3code-readonly-sqlite-required",
          file: relPath,
          detail: "src/daemon/adapters/t3code.ts must open statev2.sqlite via new Database(dbPath, { readonly: true })",
        })
      }
    }
  }

  return violations
}

const REPO_ROOT = path.resolve(import.meta.dir, "..")

describe("CTL0-01 boundaries: Blueprint Section 5 negative-case enforcement (RED proof)", () => {
  test("rejects bun:sqlite, src/archive/**, src/honeycomb/**, and src/plugin.ts imports from src/tui/**, src/ui/**, and tui.tsx", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/tui/panel.tsx",
        content: [
          'import { Database } from "bun:sqlite"',
          'import { persist } from "../archive/index.ts"',
          'import { renderRepoMap } from "../honeycomb/pagerank.ts"',
          'import plugin from "../plugin.ts"',
        ].join("\n"),
      },
      {
        relPath: "src/ui/app.tsx",
        content: 'const mod = await import("bun:sqlite")\nexport * from "../archive/primitives.ts"\n',
      },
      {
        relPath: "tui.tsx",
        content: 'import type { Plugin } from "./src/plugin.ts"\n',
      },
    ]

    const violations = checkBoundaries(synthetic, { monolithAllowlist: {}, readonlyAllowlist: {} })
    const tuiViolations = violations.filter((v) => v.rule === "tui-forbidden-import")
    expect(tuiViolations.length).toBe(7)
    expect(tuiViolations.some((v) => v.file === "src/tui/panel.tsx" && v.detail.includes("bun:sqlite"))).toBe(true)
    expect(tuiViolations.some((v) => v.file === "src/tui/panel.tsx" && v.detail.includes("src/archive"))).toBe(true)
    expect(tuiViolations.some((v) => v.file === "src/tui/panel.tsx" && v.detail.includes("src/honeycomb"))).toBe(true)
    expect(tuiViolations.some((v) => v.file === "src/tui/panel.tsx" && v.detail.includes("src/plugin.ts"))).toBe(true)
    expect(tuiViolations.some((v) => v.file === "src/ui/app.tsx" && v.detail.includes("bun:sqlite"))).toBe(true)
    expect(tuiViolations.some((v) => v.file === "src/ui/app.tsx" && v.detail.includes("src/archive"))).toBe(true)
    expect(tuiViolations.some((v) => v.file === "tui.tsx" && v.detail.includes("src/plugin.ts"))).toBe(true)
  })

  test("rejects root index barrel and bare package self-imports from tui.tsx, src/tui/**, and src/ui/**", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "tui.tsx",
        content: [
          'import plugin from "./index.ts"',
          'import * as rootBarrel from "."',
          'import { createSubstratePlugin } from "hivemind-substrate"',
        ].join("\n"),
      },
      {
        relPath: "src/tui/panel.tsx",
        content: [
          'import rootDefault from "../../index"',
          'import * as rootDir from "../../"',
          'import server from "hivemind-substrate/server"',
        ].join("\n"),
      },
      {
        relPath: "src/ui/cockpit.tsx",
        content: 'const rootMod = await import("../../index.ts")\n',
      },
    ]

    const violations = checkBoundaries(synthetic, { monolithAllowlist: {}, readonlyAllowlist: {} })
    const tuiViolations = violations.filter((v) => v.rule === "tui-forbidden-import")
    expect(tuiViolations.length).toBe(7)
    expect(tuiViolations.filter((v) => v.file === "tui.tsx").length).toBe(3)
    expect(tuiViolations.filter((v) => v.file === "src/tui/panel.tsx").length).toBe(3)
    expect(tuiViolations.filter((v) => v.file === "src/ui/cockpit.tsx").length).toBe(1)
  })

  test("rejects namespace and default barrel imports from src/archive/index or src/spine/index in read-only query modules", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/viewports/recall.ts",
        content: [
          'import * as archive from "../archive/index.ts"',
          'import spineDefault from "../spine/index.ts"',
          'import type * as archiveTypes from "../archive/index.ts"',
        ].join("\n"),
      },
      {
        relPath: "src/changes/trace.ts",
        content: 'import * as spine from "../spine"\nconst dyn = await import("../archive/index.ts")\n',
      },
      {
        relPath: "src/cli-renderers.ts",
        content: 'import * as archiveBarrel from "./archive/index"\nexport * from "./spine/index.ts"\n',
      },
    ]

    const violations = checkBoundaries(synthetic, { monolithAllowlist: {}, readonlyAllowlist: {} })
    const roViolations = violations.filter((v) => v.rule === "readonly-writable-db-import")
    expect(roViolations.length).toBe(6)
    expect(roViolations.filter((v) => v.file === "src/viewports/recall.ts").map((v) => v.line)).toEqual([1, 2])
    expect(roViolations.filter((v) => v.file === "src/changes/trace.ts").map((v) => v.line)).toEqual([1, 2])
    expect(roViolations.filter((v) => v.file === "src/cli-renderers.ts").map((v) => v.line)).toEqual([1, 2])
  })

  test("rejects writable DB initializers (initSyncDatabase, outbox-repo) in read-only query modules and catches stale readonly allowlist entries", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/viewports/recall.ts",
        content: 'import { initSyncDatabase as openDb } from "../archive/index.ts"\n',
      },
      {
        relPath: "src/changes/trace.ts",
        content: 'import { enqueueEffect } from "../honeycomb/outbox-repo.ts"\n',
      },
      {
        relPath: "src/cli-renderers.ts",
        content: 'import * as indexDb from "./archive/index-db.ts"\n',
      },
      {
        relPath: "src/viewports/clean.ts",
        content: 'import type { Database } from "bun:sqlite"\n',
      },
    ]

    const violations = checkBoundaries(synthetic, {
      monolithAllowlist: {},
      readonlyAllowlist: { "src/viewports/clean.ts": "CTL0-04" },
    })
    const roViolations = violations.filter((v) => v.rule === "readonly-writable-db-import")
    expect(roViolations.map((v) => v.file)).toEqual([
      "src/viewports/recall.ts",
      "src/changes/trace.ts",
      "src/cli-renderers.ts",
    ])
    expect(violations.filter((v) => v.rule === "stale-readonly-allowlist").map((v) => v.file)).toEqual([
      "src/viewports/clean.ts",
    ])
  })

  test("rejects writable exports and namespace/default imports from split src/honeycomb/{schema-ddl,watermark-repo,outbox-repo,index} while allowing read-only named imports and import type", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/viewports/bad-ddl.ts",
        content: [
          'import { initSyncDatabase, ensureHoneycombSchema, runImmediateTransaction, configureWalPragmas } from "../honeycomb/schema-ddl.ts"',
          'import * as ddlNs from "../honeycomb/schema-ddl.ts"',
          'import { openReadOnlyIndexDatabase } from "../honeycomb/schema-ddl.ts"',
          'import type { WalPragmaStatus } from "../honeycomb/schema-ddl.ts"',
        ].join("\n"),
      },
      {
        relPath: "src/changes/bad-wm.ts",
        content: [
          'import { writeIncrementalIndex, writeIndex, applyIncrementalIndex } from "../honeycomb/watermark-repo.ts"',
          'import * as wmNs from "../honeycomb/watermark-repo.ts"',
          'import { readRootWatermarks } from "../honeycomb/watermark-repo.ts"',
          'import type { RootWatermarksSnapshot } from "../honeycomb/watermark-repo.ts"',
        ].join("\n"),
      },
      {
        relPath: "src/viewports/bad-outbox.ts",
        content: [
          'import { commitWithOutbox, enqueueEffect, acquireWriterLock, withWriterLock } from "../honeycomb/outbox-repo.ts"',
          'import * as outboxNs from "../honeycomb/outbox-repo.ts"',
          'import { listDeadLetterEffects } from "../honeycomb/outbox-repo.ts"',
          'import type { EffectOutboxRow } from "../honeycomb/outbox-repo.ts"',
        ].join("\n"),
      },
      {
        relPath: "src/cli-renderers.ts",
        content: [
          'import * as honeycombRoot from "./honeycomb"',
          'import honeycombDefault from "./honeycomb/index.ts"',
          'import { commitWithOutbox } from "./honeycomb/index.ts"',
          'import { openReadOnlyIndexDatabase, readRootWatermarks, listDeadLetterEffects } from "./honeycomb/index.ts"',
          'import type * as honeycombTypes from "./honeycomb/index.ts"',
        ].join("\n"),
      },
    ]

    const violations = checkBoundaries(synthetic, { monolithAllowlist: {}, readonlyAllowlist: {} })
    const roViolations = violations.filter((v) => v.rule === "readonly-writable-db-import")
    expect(roViolations.map((v) => `${v.file}:${v.line}`)).toEqual([
      "src/viewports/bad-ddl.ts:1",
      "src/viewports/bad-ddl.ts:2",
      "src/changes/bad-wm.ts:1",
      "src/changes/bad-wm.ts:2",
      "src/viewports/bad-outbox.ts:1",
      "src/viewports/bad-outbox.ts:2",
      "src/cli-renderers.ts:1",
      "src/cli-renderers.ts:2",
      "src/cli-renderers.ts:3",
    ])
  })

  test("rejects any runtime @opencode/* imports in src/changes/**, src/registry/**, and src/control/** while allowing statement-level import type", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/changes/model.ts",
        content: [
          'import { Plugin } from "@opencode/plugin"',
          'import { OpenCode } from "@opencode/client"',
          'import { type OpenCodeClient } from "@opencode/client"',
        ].join("\n"),
      },
      {
        relPath: "src/registry/acp-registry.ts",
        content: [
          'const p = await import("@opencode/plugin/tui")',
          'import { theme } from "@opencode/theme"',
        ].join("\n"),
      },
      {
        relPath: "src/control/intent-router.ts",
        content: [
          'import type { Plugin } from "@opencode/plugin"',
          'import type { OpenCodeClient } from "@opencode/client"',
          'const dyn = await import("@opencode/client")',
        ].join("\n"),
      },
    ]

    const violations = checkBoundaries(synthetic, { monolithAllowlist: {}, readonlyAllowlist: {} })
    const runtimeViolations = violations.filter((v) => v.rule === "non-opencode-runtime-import")
    expect(runtimeViolations.map((v) => `${v.file}:${v.line}`)).toEqual([
      "src/changes/model.ts:1",
      "src/changes/model.ts:2",
      "src/changes/model.ts:3",
      "src/registry/acp-registry.ts:1",
      "src/registry/acp-registry.ts:2",
      "src/control/intent-router.ts:3",
    ])
  })

  test("collectActiveSourceFiles scans .ts, .tsx, .mts, and .cts under src/", () => {
    const tempRoot = mkdtempSync(path.join(tmpdir(), "substrate-boundaries-ext-"))
    try {
      const srcDir = path.join(tempRoot, "src", "control")
      mkdirSync(srcDir, { recursive: true })
      writeFileSync(path.join(srcDir, "a.ts"), "export const a = 1\n")
      writeFileSync(path.join(srcDir, "b.tsx"), "export const b = 2\n")
      writeFileSync(path.join(srcDir, "c.mts"), "export const c = 3\n")
      writeFileSync(path.join(srcDir, "d.cts"), "export const d = 4\n")
      writeFileSync(path.join(srcDir, "ignored.txt"), "nope\n")

      const collected = collectActiveSourceFiles(tempRoot).map((f) => f.relPath)
      expect(collected).toEqual([
        "src/control/a.ts",
        "src/control/b.tsx",
        "src/control/c.mts",
        "src/control/d.cts",
      ])
    } finally {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  })

  test("rejects non-type @opencode/* imports in src/plugin.ts and src/opencode/** while allowing statement-level import type", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/plugin.ts",
        content: [
          'import type { Plugin } from "@opencode/plugin"',
          'import { Plugin as RuntimePlugin } from "@opencode/plugin"',
          'import { type OpenCodeClient } from "@opencode/client"',
          'const dyn = await import("@opencode/plugin")',
        ].join("\n"),
      },
      {
        relPath: "src/opencode/tool-router.ts",
        content: [
          'import type { Plugin } from "@opencode/plugin"',
          'import { Tool } from "@opencode/schema/tool"',
        ].join("\n"),
      },
    ]

    const violations = checkBoundaries(synthetic, { monolithAllowlist: {}, readonlyAllowlist: {} })
    const pluginViolations = violations.filter((v) => v.rule === "plugin-opencode-type-only")
    expect(pluginViolations.length).toBe(4)
    expect(pluginViolations.map((v) => `${v.file}:${v.line}`)).toEqual([
      "src/plugin.ts:2",
      "src/plugin.ts:3",
      "src/plugin.ts:4",
      "src/opencode/tool-router.ts:2",
    ])
  })

  test("enforces hard < 1,000 LOC ceiling and bidirectional monolith allowlist ratchet", () => {
    const makeLines = (n: number) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i}`).join("\n") + "\n"
    const synthetic: SourceFileSnapshot[] = [
      { relPath: "src/new-monolith.ts", content: makeLines(1000) },
      { relPath: "src/just-under.ts", content: makeLines(999) },
      { relPath: "src/already-split.ts", content: makeLines(550) },
      { relPath: "src/still-large.ts", content: makeLines(1200) },
    ]

    const violations = checkBoundaries(synthetic, {
      monolithAllowlist: {
        "src/already-split.ts": "CTL0-02",
        "src/deleted-monolith.ts": "CTL0-03",
        "src/still-large.ts": "CTL0-04",
      },
      readonlyAllowlist: {},
    })

    expect(violations.filter((v) => v.rule === "loc-ceiling-exceeded").map((v) => v.file)).toEqual([
      "src/new-monolith.ts",
    ])
    expect(violations.filter((v) => v.rule === "stale-monolith-allowlist").map((v) => v.file).sort()).toEqual([
      "src/already-split.ts",
      "src/deleted-monolith.ts",
    ])
  })

  test("ignores comments and string literals mentioning forbidden module names", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/tui/panel.tsx",
        content: [
          '// import { Database } from "bun:sqlite"',
          '/* import plugin from "../plugin.ts" */',
          'export const msg = \'import { Database } from "bun:sqlite"\'',
        ].join("\n"),
      },
      {
        relPath: "src/plugin.ts",
        content: [
          'import type { Plugin } from "@opencode/plugin"',
          'export const doc = \'import { Plugin } from "@opencode/plugin"\'',
        ].join("\n"),
      },
    ]

    expect(checkBoundaries(synthetic, { monolithAllowlist: {}, readonlyAllowlist: {} })).toEqual([])
  })
})

describe("CTL0-01 boundaries: live repository structural enforcement", () => {
  const activeFiles = collectActiveSourceFiles(REPO_ROOT)
  const liveViolations = checkBoundaries(activeFiles)

  test("Rule 1: src/tui/**, src/ui/**, and tui.tsx have zero forbidden imports", () => {
    expect(liveViolations.filter((v) => v.rule === "tui-forbidden-import")).toEqual([])
  })

  test("Rule 2: read-only query modules have zero unallowlisted writable DB init imports and zero stale allowlist entries", () => {
    expect(
      liveViolations.filter((v) => v.rule === "readonly-writable-db-import" || v.rule === "stale-readonly-allowlist"),
    ).toEqual([])
  })

  test("Rule 3: src/changes/**, src/registry/**, and src/control/** have zero @opencode/* runtime imports", () => {
    expect(liveViolations.filter((v) => v.rule === "non-opencode-runtime-import")).toEqual([])
  })

  test("Rule 4: src/plugin.ts and src/opencode/** keep all @opencode/* imports strictly statement-level import type", () => {
    expect(liveViolations.filter((v) => v.rule === "plugin-opencode-type-only")).toEqual([])
  })

  test("Rule 5: active TS/TSX files enforce < 1,000 LOC ceiling matching exact LEGACY_MONOLITH_ALLOWLIST", () => {
    expect(
      liveViolations.filter((v) => v.rule === "loc-ceiling-exceeded" || v.rule === "stale-monolith-allowlist"),
    ).toEqual([])
    const currentMonoliths = activeFiles
      .filter((f) => countLoc(f.content) >= HARD_LOC_CEILING)
      .map((f) => f.relPath)
      .sort()
    expect(currentMonoliths).toEqual(Object.keys(LEGACY_MONOLITH_ALLOWLIST).sort())
  })

  test("CTL0-02: every src/spine/*.ts module is strictly < 600 LOC and archive barrels stay < 100 LOC", () => {
    const spineFiles = activeFiles.filter((f) => f.relPath.startsWith("src/spine/"))
    expect(spineFiles.map((f) => f.relPath).sort()).toEqual([
      "src/spine/blob-sink.ts",
      "src/spine/delegation-extractor.ts",
      "src/spine/index.ts",
      "src/spine/part-normalizer.ts",
      "src/spine/source.ts",
    ])
    const oversizedSpine = spineFiles
      .map((f) => ({ relPath: f.relPath, loc: countLoc(f.content) }))
      .filter((entry) => entry.loc >= 600)
    expect(oversizedSpine).toEqual([])

    const normalizeBarrel = activeFiles.find((f) => f.relPath === "src/archive/normalize.ts")
    const sourceBarrel = activeFiles.find((f) => f.relPath === "src/archive/source.ts")
    expect(normalizeBarrel).toBeDefined()
    expect(sourceBarrel).toBeDefined()
    expect(countLoc(normalizeBarrel!.content)).toBeLessThan(100)
    expect(countLoc(sourceBarrel!.content)).toBeLessThan(100)
  })

  test("CTL0-03: split src/changes/ modules stay < 600 LOC", () => {
    const splitPaths = [
      "src/changes/changes-types.ts",
      "src/changes/evidence-classifier.ts",
      "src/changes/hash-chain-solver.ts",
      "src/changes/model.ts",
    ]
    for (const relPath of splitPaths) {
      const file = activeFiles.find((f) => f.relPath === relPath)
      expect(file).toBeDefined()
      expect(countLoc(file!.content)).toBeLessThan(600)
    }
  })

  test("CTL0-04: split src/honeycomb/{schema-ddl,watermark-repo,outbox-repo}.ts stay < 600 LOC and index-db barrel < 150 LOC", () => {
    for (const relPath of [
      "src/honeycomb/schema-ddl.ts",
      "src/honeycomb/watermark-repo.ts",
      "src/honeycomb/outbox-repo.ts",
    ]) {
      const file = activeFiles.find((f) => f.relPath === relPath)
      expect(file).toBeDefined()
      expect(countLoc(file!.content)).toBeLessThan(600)
    }
    const indexDbBarrel = activeFiles.find((f) => f.relPath === "src/archive/index-db.ts")
    expect(indexDbBarrel).toBeDefined()
    expect(countLoc(indexDbBarrel!.content)).toBeLessThan(150)
  })

  test("CTL0-05: split src/viewports/{valve-state,context-hook,blob-resolver}.ts stay < 600 LOC and src/archive/valve.ts barrel < 150 LOC", () => {
    for (const relPath of [
      "src/viewports/valve-state.ts",
      "src/viewports/context-hook.ts",
      "src/viewports/blob-resolver.ts",
    ]) {
      const file = activeFiles.find((f) => f.relPath === relPath)
      expect(file).toBeDefined()
      expect(countLoc(file!.content)).toBeLessThan(600)
      expect(file!.content).not.toMatch(/\bfunction\s+estimateTokens\s*\(/)
    }
    const valveBarrel = activeFiles.find((f) => f.relPath === "src/archive/valve.ts")
    expect(valveBarrel).toBeDefined()
    expect(countLoc(valveBarrel!.content)).toBeLessThan(150)
    expect(valveBarrel!.content).not.toMatch(/\bfunction\s+estimateTokens\s*\(/)
  })

  test("CTL0-06: src/plugin.ts < 250 LOC and all src/opencode/*.ts + src/cli.ts + src/cli-renderers.ts stay < 600 LOC with zero @opencode/* runtime imports", () => {
    const pluginFile = activeFiles.find((f) => f.relPath === "src/plugin.ts")
    expect(pluginFile).toBeDefined()
    expect(countLoc(pluginFile!.content)).toBeLessThan(250)

    const opencodeFiles = activeFiles.filter((f) => f.relPath.startsWith("src/opencode/"))
    expect(opencodeFiles.map((f) => f.relPath)).toContain("src/opencode/cockpit-rpc.ts")
    for (const file of opencodeFiles) {
      expect(countLoc(file.content)).toBeLessThan(600)
      const refs = extractModuleReferences(file.relPath, file.content)
      expect(refs.filter((r) => !r.isStatementTypeOnly && r.specifier.startsWith("@opencode/"))).toEqual([])
    }

    for (const relPath of [
      "src/opencode/tool-router.ts",
      "src/opencode/lifecycle-hooks.ts",
      "src/opencode/background-worker.ts",
      "src/opencode/cockpit-rpc.ts",
      "src/cli.ts",
      "src/cli-renderers.ts",
    ]) {
      const file = activeFiles.find((f) => f.relPath === relPath)
      expect(file).toBeDefined()
      expect(countLoc(file!.content)).toBeLessThan(600)
    }
  })

  test("CTL1-01: src/rpc.ts and all src/control/** files stay < 600 LOC with zero bun:sqlite imports", () => {
    const controlFiles = activeFiles.filter((f) => f.relPath === "src/rpc.ts" || f.relPath.startsWith("src/control/"))
    expect(controlFiles.map((f) => f.relPath)).toContain("src/rpc.ts")
    expect(controlFiles.map((f) => f.relPath)).toContain("src/control/cockpit-state.ts")
    expect(controlFiles.map((f) => f.relPath)).toContain("src/control/intent-router.ts")
    expect(controlFiles.map((f) => f.relPath)).toContain("src/control/action-dispatch.ts")
    for (const file of controlFiles) {
      expect(countLoc(file.content)).toBeLessThan(600)
      const refs = extractModuleReferences(file.relPath, file.content)
      expect(refs.some((r) => r.specifier === "bun:sqlite")).toBe(false)
    }
  })

  test("CTL2-01: packages/acp-contract/** has 0 external or escaping deps and src/registry/** stays < 600 LOC", () => {
    const registryFiles = activeFiles.filter((f) => f.relPath.startsWith("src/registry/"))
    expect(registryFiles.length).toBeGreaterThanOrEqual(2)
    for (const file of registryFiles) {
      expect(countLoc(file.content)).toBeLessThan(600)
    }
    const contractDir = path.join(path.dirname(import.meta.dir), "packages/acp-contract")
    const contractFiles = readdirSync(contractDir)
      .filter((name) => /\.(?:[cm]?ts|tsx)$/.test(name))
      .sort()
    expect(contractFiles.length).toBeGreaterThanOrEqual(5)
    for (const name of contractFiles) {
      const abs = path.join(contractDir, name)
      const content = readFileSync(abs, "utf8")
      expect(countLoc(content)).toBeLessThan(600)
      const relPath = `packages/acp-contract/${name}`
      const refs = extractModuleReferences(relPath, content)
      expect(
        refs.filter((r) => r.resolvedPath === null || !r.resolvedPath.startsWith("packages/acp-contract/")),
      ).toEqual([])
    }
  })

  test("CTL3-01: split src/honeycomb/{analyzer-contract,ts-bun-analyzer,skeleton-renderer}.ts stay < 600 LOC and ast-skeleton barrel < 150 LOC", () => {
    for (const relPath of [
      "src/honeycomb/analyzer-contract.ts",
      "src/honeycomb/ts-bun-analyzer.ts",
      "src/honeycomb/skeleton-renderer.ts",
    ]) {
      const file = activeFiles.find((f) => f.relPath === relPath)
      expect(file).toBeDefined()
      expect(countLoc(file!.content)).toBeLessThan(600)
      expect(file!.content).not.toMatch(/\bfunction\s+estimateTokens\s*\(/)
    }
    const astBarrel = activeFiles.find((f) => f.relPath === "src/honeycomb/ast-skeleton.ts")
    expect(astBarrel).toBeDefined()
    expect(countLoc(astBarrel!.content)).toBeLessThan(150)
    expect(astBarrel!.content).not.toMatch(/\bfunction\s+estimateTokens\s*\(/)
  })

  test("CTL1-02: tui.tsx and all src/tui/*.tsx stay < 600 LOC with zero forbidden imports", () => {
    expect(liveViolations.filter((v) => v.rule === "tui-forbidden-import")).toEqual([])
    const tuiFiles = activeFiles.filter((f) => f.relPath === "tui.tsx" || f.relPath.startsWith("src/tui/"))
    expect(tuiFiles.map((f) => f.relPath)).toContain("tui.tsx")
    expect(tuiFiles.map((f) => f.relPath)).toContain("src/tui/cockpit-view.tsx")
    for (const file of tuiFiles) {
      expect(countLoc(file.content)).toBeLessThan(600)
    }
  })

  test("CTL3-02: src/honeycomb/intel-{queries,drift}.ts, src/opencode/{tool-router,lifecycle-hooks}.ts, and src/viewports/brief.ts stay < 600 LOC", () => {
    for (const relPath of [
      "src/honeycomb/intel-queries.ts",
      "src/honeycomb/intel-drift.ts",
      "src/opencode/tool-router.ts",
      "src/opencode/lifecycle-hooks.ts",
      "src/viewports/brief.ts",
    ]) {
      const file = activeFiles.find((f) => f.relPath === relPath)
      expect(file).toBeDefined()
      expect(countLoc(file!.content)).toBeLessThan(600)
    }
  })

  test("CTL2-02: split src/viewports/{compaction-packet,continuity-queries,provenance-view}.ts and src/control/handoff.ts stay < 600 LOC and continuity barrel < 150 LOC", () => {
    for (const relPath of [
      "src/viewports/compaction-packet.ts",
      "src/viewports/continuity-queries.ts",
      "src/viewports/provenance-view.ts",
      "src/control/handoff.ts",
    ]) {
      const file = activeFiles.find((f) => f.relPath === relPath)
      expect(file).toBeDefined()
      expect(countLoc(file!.content)).toBeLessThan(600)
    }
    const continuityBarrel = activeFiles.find((f) => f.relPath === "src/viewports/continuity.ts")
    expect(continuityBarrel).toBeDefined()
    expect(countLoc(continuityBarrel!.content)).toBeLessThan(150)
  })

  test("CTL4-01: src/governance/*.ts stay < 600 LOC with zero @opencode/* runtime imports", () => {
    const govFiles = activeFiles.filter((f) => f.relPath.startsWith("src/governance/"))
    expect(govFiles.map((f) => f.relPath)).toContain("src/governance/readiness.ts")
    expect(govFiles.map((f) => f.relPath)).toContain("src/governance/frontmatter-graph.ts")
    expect(govFiles.map((f) => f.relPath)).toContain("src/governance/onboarding.ts")
    for (const file of govFiles) {
      expect(countLoc(file.content)).toBeLessThan(600)
      const refs = extractModuleReferences(file.relPath, file.content)
      expect(refs.filter((r) => !r.isStatementTypeOnly && r.specifier.startsWith("@opencode/"))).toEqual([])
    }
  })

  test("CTL4-02: src/kb/*.ts and src/governance/closeout-gate.ts stay < 600 LOC with zero @opencode/* runtime imports", () => {
    const kbFiles = activeFiles.filter((f) => f.relPath.startsWith("src/kb/"))
    expect(kbFiles.map((f) => f.relPath).sort()).toEqual([
      "src/kb/error-patterns.ts",
      "src/kb/index.ts",
      "src/kb/reference-pins.ts",
    ])
    const closeoutFile = activeFiles.find((f) => f.relPath === "src/governance/closeout-gate.ts")
    expect(closeoutFile).toBeDefined()
    for (const file of [...kbFiles, closeoutFile!]) {
      expect(countLoc(file.content)).toBeLessThan(600)
      const refs = extractModuleReferences(file.relPath, file.content)
      expect(refs.filter((r) => !r.isStatementTypeOnly && r.specifier.startsWith("@opencode/"))).toEqual([])
    }
  })

  test("CTL5-01: src/daemon/*.ts stay < 600 LOC (index < 100 LOC) with 0 @opencode/* runtime imports and dist/session-archive.ts excludes src/daemon/ & setCustomSQLite", () => {
    const daemonFiles = activeFiles.filter(
      (f) => f.relPath.startsWith("src/daemon/") && !f.relPath.startsWith("src/daemon/adapters/"),
    )
    expect(daemonFiles.map((f) => f.relPath).sort()).toEqual([
      "src/daemon/daemon-ctl.ts",
      "src/daemon/effect-worker.ts",
      "src/daemon/index.ts",
      "src/daemon/mcp.ts",
      "src/daemon/native-engines.ts",
      "src/daemon/server.ts",
    ])
    for (const file of daemonFiles) {
      expect(countLoc(file.content)).toBeLessThan(600)
      if (file.relPath === "src/daemon/index.ts") {
        expect(countLoc(file.content)).toBeLessThan(100)
      }
      const refs = extractModuleReferences(file.relPath, file.content)
      expect(refs.filter((r) => !r.isStatementTypeOnly && r.specifier.startsWith("@opencode/"))).toEqual([])
    }

    const cliFile = activeFiles.find((f) => f.relPath === "src/cli.ts")
    expect(cliFile).toBeDefined()
    expect(countLoc(cliFile!.content)).toBeLessThan(600)

    const bundlePath = path.join(REPO_ROOT, "dist/session-archive.ts")
    expect(existsSync(bundlePath)).toBe(true)
    const bundleContent = readFileSync(bundlePath, "utf8")
    expect(bundleContent).not.toContain("setCustomSQLite")
    expect(bundleContent).not.toContain("src/daemon/")
    expect(bundleContent).not.toContain("web-tree-sitter")
    expect(bundleContent).not.toContain("@ast-grep/napi")
    expect(bundleContent).not.toContain("sqlite-vec")
  })

  test("CTL5-02: LEGACY_MONOLITH_ALLOWLIST is empty (0 files >= 1,000 LOC across all of src/), split digest/rrf modules < 600 LOC, semantic-digest barrel < 150 LOC", () => {
    expect(Object.keys(LEGACY_MONOLITH_ALLOWLIST)).toEqual([])
    const oversizedAll = activeFiles
      .map((f) => ({ relPath: f.relPath, loc: countLoc(f.content) }))
      .filter((entry) => entry.loc >= HARD_LOC_CEILING)
    expect(oversizedAll).toEqual([])

    for (const relPath of [
      "src/viewports/digest-incremental.ts",
      "src/viewports/rrf-recall.ts",
      "src/viewports/digest-vibe.ts",
    ]) {
      const file = activeFiles.find((f) => f.relPath === relPath)
      expect(file).toBeDefined()
      expect(countLoc(file!.content)).toBeLessThan(600)
      expect(file!.content).not.toMatch(/\bfunction\s+estimateTokens\s*\(/)
    }

    const barrel = activeFiles.find((f) => f.relPath === "src/viewports/semantic-digest.ts")
    expect(barrel).toBeDefined()
    expect(countLoc(barrel!.content)).toBeLessThan(150)

    for (const wired of ["src/opencode/tool-router.ts", "src/daemon/mcp.ts"]) {
      const file = activeFiles.find((f) => f.relPath === wired)
      expect(file).toBeDefined()
      expect(countLoc(file!.content)).toBeLessThan(600)
    }
  })

  test("CTL5-03 negative-case proof: rejects forbidden private store reads and writable T3 Code SQLite opens", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/daemon/adapters/bad-claude.ts",
        content: 'import { readFileSync } from "node:fs"\nexport const x = readFileSync("/tmp/.claude/projects/repo/s.jsonl", "utf8")\n',
      },
      {
        relPath: "src/daemon/adapters/bad-cursor.ts",
        content: 'import { Database } from "bun:sqlite"\nexport const d = new Database("/tmp/Cursor/state.vscdb", { readonly: true })\n',
      },
      {
        relPath: "src/daemon/adapters/bad-codex.ts",
        content: 'import { Database } from "bun:sqlite"\nexport const d = new Database("/tmp/.codex/state_5.sqlite", { readonly: true })\n',
      },
      {
        relPath: "src/daemon/adapters/bad-t3-secrets.ts",
        content: 'export const s = Bun.file("/tmp/.t3/userdata/secrets/key.json")\nexport const c = Bun.file("/tmp/.t3/userdata/clerk/auth.db")\n',
      },
      {
        relPath: "src/daemon/adapters/bad-split-path.ts",
        content: [
          'import path from "node:path"',
          'export const a = `${home}/.claude/projects/${proj}/${id}.jsonl`',
          'export const b = path.join(home, ".codex", "state_5.sqlite")',
          'export const c = home + "/.claude" + "/projects/" + id + ".jsonl"',
        ].join("\n"),
      },
      {
        relPath: "src/daemon/adapters/t3code.ts",
        content: [
          'import { Database as Db } from "bun:sqlite"',
          'export const d1 = new Db("/tmp/statev2.sqlite")',
          'export const d2 = Db.open("/tmp/statev2.sqlite")',
          'export const d3 = await import("bun:sqlite")',
        ].join("\n"),
      },
    ]

    const violations = checkForbiddenPrivateStoreBoundaries(synthetic)
    const storeViolations = violations.filter((v) => v.rule === "forbidden-private-store-access")
    expect(storeViolations.map((v) => v.file)).toEqual([
      "src/daemon/adapters/bad-claude.ts",
      "src/daemon/adapters/bad-cursor.ts",
      "src/daemon/adapters/bad-codex.ts",
      "src/daemon/adapters/bad-t3-secrets.ts",
      "src/daemon/adapters/bad-t3-secrets.ts",
      "src/daemon/adapters/bad-split-path.ts",
      "src/daemon/adapters/bad-split-path.ts",
      "src/daemon/adapters/bad-split-path.ts",
    ])
    const roViolations = violations.filter((v) => v.rule === "t3code-readonly-sqlite-required")
    expect(roViolations).toHaveLength(3)
    expect(roViolations.every((v) => v.file === "src/daemon/adapters/t3code.ts")).toBe(true)
  })

  test("CTL5-03: src/daemon/adapters/*.ts stay < 600 LOC with 0 @opencode/* runtime imports, 0 forbidden private store reads across src/, and strictly { readonly: true } SQLite in t3code.ts", () => {
    const adapterFiles = activeFiles.filter((f) => f.relPath.startsWith("src/daemon/adapters/"))
    expect(adapterFiles.map((f) => f.relPath).sort()).toEqual([
      "src/daemon/adapters/acp-generic.ts",
      "src/daemon/adapters/claude-code.ts",
      "src/daemon/adapters/codex.ts",
      "src/daemon/adapters/cursor.ts",
      "src/daemon/adapters/index.ts",
      "src/daemon/adapters/t3code.ts",
    ])

    for (const file of adapterFiles) {
      expect(countLoc(file.content)).toBeLessThan(600)
      const refs = extractModuleReferences(file.relPath, file.content)
      expect(refs.filter((r) => !r.isStatementTypeOnly && r.specifier.startsWith("@opencode/"))).toEqual([])
    }

    expect(checkForbiddenPrivateStoreBoundaries(activeFiles)).toEqual([])
  })
})

// =============================================================================
// Epic E3 Wave 1 Structural Gates (REQ-E3-12)
// Scoped to active E3 modules (^src/(?:core|store|git-intel|cli)/ + ^packages/acp-contract/)
// during Wave 1 so frozen legacy E2 directories stay untouched until Waves 2-3.
// =============================================================================

export const E3_WAVE1_MODULE_RE = /^(?:src\/(?:core|store|git-intel|cli)\/|packages\/acp-contract\/)/

export const CANONICAL_E3_SCHEMA_OBJECTS = [
  "cochange_edge",
  "commit_batch",
  "compaction_epoch",
  "execution_run",
  "foreign_run_link",
  "git_file_event",
  "graph_edge",
  "hivemind_fts",
  "learned_pattern",
  "module_node",
  "project",
  "repo_doc",
  "retrospective_note",
  "verification_receipt",
  "work_unit",
  "working_tree_delta",
  "worktree",
] as const

export function isWave1E3Module(relPath: string): boolean {
  return E3_WAVE1_MODULE_RE.test(normalizePosix(relPath))
}

export function collectActiveE3SourceFiles(repoRoot: string): SourceFileSnapshot[] {
  const results = collectActiveSourceFiles(repoRoot)
  const packagesDir = path.join(repoRoot, "packages")
  if (existsSync(packagesDir)) {
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(abs)
        } else if (entry.isFile() && /\.(?:[cm]?ts|tsx)$/.test(entry.name)) {
          const relPath = normalizePosix(path.relative(repoRoot, abs))
          results.push({ relPath, content: readFileSync(abs, "utf8") })
        }
      }
    }
    walk(packagesDir)
  }
  return results.sort((a, b) => a.relPath.localeCompare(b.relPath))
}

function resolveSnapshotImport(
  resolvedPath: string | null,
  knownFiles: ReadonlySet<string>,
): string | null {
  if (!resolvedPath) return null
  if (knownFiles.has(resolvedPath)) return resolvedPath
  const exts = [".ts", ".tsx", ".mts", ".cts"]
  for (const ext of exts) {
    if (knownFiles.has(`${resolvedPath}${ext}`)) return `${resolvedPath}${ext}`
  }
  for (const ext of exts) {
    if (knownFiles.has(`${resolvedPath}/index${ext}`)) return `${resolvedPath}/index${ext}`
  }
  return null
}

function tarjanSccs(nodes: readonly string[], edges: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  let index = 0
  const indices = new Map<string, number>()
  const lowlink = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const cycles: string[][] = []

  const strongConnect = (v: string): void => {
    indices.set(v, index)
    lowlink.set(v, index)
    index += 1
    stack.push(v)
    onStack.add(v)

    const neighbors = edges.get(v)
    if (neighbors) {
      for (const w of neighbors) {
        if (!indices.has(w)) {
          strongConnect(w)
          lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!))
        } else if (onStack.has(w)) {
          lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!))
        }
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc: string[] = []
      while (stack.length > 0) {
        const w = stack.pop()!
        onStack.delete(w)
        scc.push(w)
        if (w === v) break
      }
      scc.sort()
      const isSelfLoop = scc.length === 1 && (edges.get(scc[0]!)?.has(scc[0]!) ?? false)
      if (scc.length > 1 || isSelfLoop) {
        cycles.push(scc)
      }
    }
  }

  for (const node of nodes) {
    if (!indices.has(node)) strongConnect(node)
  }

  return cycles.sort((a, b) => a[0]!.localeCompare(b[0]!))
}

export function checkE3ImportCycles(files: readonly SourceFileSnapshot[]): readonly BoundaryViolation[] {
  const normalized = files.map((f) => ({ relPath: normalizePosix(f.relPath), content: f.content }))
  const knownFiles = new Set(normalized.map((f) => f.relPath))
  const fileEdges = new Map<string, Set<string>>()
  const dirEdges = new Map<string, Set<string>>()
  const dirs = new Set<string>()

  for (const f of normalized) {
    fileEdges.set(f.relPath, new Set())
    const dir = path.posix.dirname(f.relPath)
    dirs.add(dir)
    if (!dirEdges.has(dir)) dirEdges.set(dir, new Set())
  }

  for (const f of normalized) {
    const fromDir = path.posix.dirname(f.relPath)
    const refs = extractModuleReferences(f.relPath, f.content)
    for (const ref of refs) {
      const target = resolveSnapshotImport(ref.resolvedPath, knownFiles)
      if (!target) continue
      fileEdges.get(f.relPath)!.add(target)
      const toDir = path.posix.dirname(target)
      if (toDir !== fromDir) {
        dirEdges.get(fromDir)!.add(toDir)
      }
    }
  }

  const violations: BoundaryViolation[] = []
  for (const scc of tarjanSccs([...knownFiles].sort(), fileEdges)) {
    violations.push({
      rule: "e3-import-cycle",
      file: scc[0]!,
      detail: `File-level Tarjan SCC cycle detected: ${scc.join(" <-> ")}`,
    })
  }
  for (const scc of tarjanSccs([...dirs].sort(), dirEdges)) {
    violations.push({
      rule: "e3-import-cycle",
      file: scc[0]!,
      detail: `Directory-level Tarjan SCC cycle detected: ${scc.join(" <-> ")}`,
    })
  }
  return violations
}

export function checkE3EmptyCatchBlocks(files: readonly SourceFileSnapshot[]): readonly BoundaryViolation[] {
  const violations: BoundaryViolation[] = []

  for (const file of files) {
    const relPath = normalizePosix(file.relPath)
    const scriptKind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    const sf = ts.createSourceFile(relPath, file.content, ts.ScriptTarget.Latest, true, scriptKind)

    const visit = (node: ts.Node): void => {
      if (ts.isCatchClause(node) && node.block.statements.length === 0) {
        const blockText = file.content.slice(node.block.getStart(sf), node.block.getEnd())
        if (!/\/\/\s*intentional:/.test(blockText)) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
          violations.push({
            rule: "e3-empty-catch",
            file: relPath,
            line,
            detail: "Empty catch {} block is forbidden in active E3 modules unless annotated with // intentional: <reason>",
          })
        }
      }
      ts.forEachChild(node, visit)
    }

    visit(sf)
  }

  return violations
}

const STEWARD_ROOT_RE = /hivemind-steward-oc-devin(?:\/|\\|\[\\\\\/\])/i
const STEWARD_ACCOUNTS_RE = /hivemind-steward-oc-devin(?:\/|\\|\[\\\\\/\])accounts(?:\/|\\|$)/i
const STEWARD_FORBIDDEN_SEGMENT_RE = /(?:^|\/|\\)(?:auth-state[^/\\]*|oauth[^/\\]*|credentials?[^/\\]*|tokens?[^/\\]*|secrets?[^/\\]*)(?:\/|\\|$|\.)/i
const STEWARD_ALLOWED_ACP_SUBPATH_RE =
  /hivemind-steward-oc-devin(?:\/|\\)accounts(?:\/|\\)[^/\\]+(?:\/|\\)[^/\\]+(?:\/|\\)antigravity-acp(?:$|\/|\\)(?:$|conversation_summaries\.db|conversations(?:$|\/|\\)|transcript\.jsonl|scratch(?:$|\/|\\)teamwork|\$\{_\})/i

function isForbiddenStewardCredentialLiteral(text: string): string | null {
  if (!STEWARD_ROOT_RE.test(text)) return null
  if (STEWARD_FORBIDDEN_SEGMENT_RE.test(text)) {
    return "Steward on-disk OAuth/credential/auth-state path is forbidden"
  }
  if (STEWARD_ACCOUNTS_RE.test(text) && !STEWARD_ALLOWED_ACP_SUBPATH_RE.test(text)) {
    return "Steward accounts/ path outside bounded antigravity-acp/{conversation_summaries.db,conversations/,transcript.jsonl,scratch/teamwork/} allowlist is forbidden"
  }
  return null
}

export function checkStewardCredentialBoundaries(
  files: readonly SourceFileSnapshot[],
): readonly BoundaryViolation[] {
  const violations: BoundaryViolation[] = []

  for (const file of files) {
    const relPath = normalizePosix(file.relPath)
    const scriptKind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    const sf = ts.createSourceFile(relPath, file.content, ts.ScriptTarget.Latest, true, scriptKind)
    const lineOf = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1

    const checkText = (node: ts.Node, text: string): void => {
      if (isInsideAllowedDenylistRegex(relPath, node)) return
      const reason = isForbiddenStewardCredentialLiteral(text)
      if (reason) {
        violations.push({
          rule: "steward-credential-path-forbidden",
          file: relPath,
          line: lineOf(node),
          detail: `${reason} (matched: ${text})`,
        })
      }
    }

    const isPlusChild = (n: ts.Node): boolean =>
      Boolean(
        n.parent &&
          ts.isBinaryExpression(n.parent) &&
          n.parent.operatorToken.kind === ts.SyntaxKind.PlusToken,
      )

    const visit = (node: ts.Node): void => {
      if (
        (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
        !isPlusChild(node)
      ) {
        checkText(node, node.text)
      } else if (ts.isRegularExpressionLiteral(node)) {
        checkText(node, node.text)
      } else if (ts.isTemplateExpression(node) && !isPlusChild(node)) {
        const joined = node.head.text + node.templateSpans.map((s) => `\${_}${s.literal.text}`).join("")
        checkText(node, joined)
      } else if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
        !isPlusChild(node)
      ) {
        checkText(node, foldPlusStringExpr(node))
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(sf)
        if (callee === "join" || callee === "resolve" || callee.endsWith(".join") || callee.endsWith(".resolve")) {
          const litParts = node.arguments.map((arg) =>
            ts.isStringLiteralLike(arg) ? arg.text : "${_}",
          )
          if (litParts.length > 0) checkText(node, litParts.join("/"))
        }
      }
      ts.forEachChild(node, visit)
    }

    visit(sf)
  }

  return violations
}

export interface E3DocInputs {
  readonly glossary: string
  readonly spec: string
  readonly blueprint: string
  readonly adr007: string
  readonly adr008: string
  readonly storeDdl?: string
}

export function extractSqlSchemaObjectNames(sqlSource: string): string[] {
  const names = new Set<string>()
  const tableRe = /CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)/gi
  let match: RegExpExecArray | null
  while ((match = tableRe.exec(sqlSource)) !== null) {
    names.add(match[1]!.toLowerCase())
  }
  return [...names].sort()
}

export function checkE3DocConsistency(docs: E3DocInputs): readonly BoundaryViolation[] {
  const violations: BoundaryViolation[] = []

  const glossaryChecks: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
    { label: "repo source file path", re: /\b(?:src|packages|test|scripts)\/[a-zA-Z0-9_./-]+/ },
    { label: "code/db filename extension", re: /\b[a-zA-Z0-9_-]+\.(?:tsx?|c?js|sqlite)\b/ },
    { label: "CLI flag", re: /(?:^|[\s`(])(--[a-z][a-z0-9-]+)\b/ },
    { label: "programmatic ID prefix", re: /\b(?:prj|wu|run|ep|rcpt|pat|dec|retro)_\*?\b/ },
  ]
  for (const check of glossaryChecks) {
    const hit = check.re.exec(docs.glossary)
    if (hit) {
      violations.push({
        rule: "doc-consistency-violation",
        file: "GLOSSARY.md",
        detail: `GLOSSARY.md purity violation (${check.label}: "${(hit[1] ?? hit[0]).trim()}")`,
      })
    }
  }

  const blueprintTables = extractSqlSchemaObjectNames(docs.blueprint)
  if (JSON.stringify(blueprintTables) !== JSON.stringify([...CANONICAL_E3_SCHEMA_OBJECTS])) {
    violations.push({
      rule: "doc-consistency-violation",
      file: ".planning/architecture/CONTROL-PLANE-BLUEPRINT.md",
      detail: `Blueprint DDL table set mismatch: got [${blueprintTables.join(", ")}]`,
    })
  }

  for (const tableName of CANONICAL_E3_SCHEMA_OBJECTS) {
    const tableMentionRe = new RegExp(`\\\`${tableName}\\\``)
    if (!tableMentionRe.test(docs.spec)) {
      violations.push({
        rule: "doc-consistency-violation",
        file: ".planning/SPEC.md",
        detail: `SPEC.md missing canonical schema object \`${tableName}\``,
      })
    }
  }

  if (docs.storeDdl !== undefined) {
    const storeTables = extractSqlSchemaObjectNames(docs.storeDdl)
    if (JSON.stringify(storeTables) !== JSON.stringify([...CANONICAL_E3_SCHEMA_OBJECTS])) {
      violations.push({
        rule: "doc-consistency-violation",
        file: "src/store/lib/ddl.ts",
        detail: `src/store/lib/ddl.ts schema object mismatch: got [${storeTables.join(", ")}]`,
      })
    }
  }

  const volatileCitationRe = /hivemind-steward-oc-devin-dev\/[^\s`)]+:[0-9]+/
  for (const [docPath, content] of [
    [".planning/architecture/CONTROL-PLANE-BLUEPRINT.md", docs.blueprint],
    [".planning/architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md", docs.adr007],
    [".planning/architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md", docs.adr008],
  ] as const) {
    const m = volatileCitationRe.exec(content)
    if (m) {
      violations.push({
        rule: "doc-consistency-violation",
        file: docPath,
        detail: `Volatile sibling line citation found: ${m[0]}`,
      })
    }
  }

  return violations
}

describe("E31-01 Wave 1 E3 structural gates (RED proof + live checks)", () => {
  const e3AllFiles = collectActiveE3SourceFiles(REPO_ROOT)
  const wave1Files = e3AllFiles.filter((f) => isWave1E3Module(f.relPath))

  test("Tarjan SCC synthetic negative proof: rejects file-level and directory-level import cycles in active E3 modules", () => {
    const cyclic: SourceFileSnapshot[] = [
      {
        relPath: "src/core/lib/a.ts",
        content: 'import { b } from "./b.ts"\nexport const a = () => b()\n',
      },
      {
        relPath: "src/core/lib/b.ts",
        content: 'import { a } from "./a.ts"\nexport const b = () => a()\n',
      },
      {
        relPath: "src/store/index.ts",
        content: 'import { g } from "../git-intel/index.ts"\nexport const s = () => g()\n',
      },
      {
        relPath: "src/git-intel/index.ts",
        content: 'import { s } from "../store/index.ts"\nexport const g = () => s()\n',
      },
    ]

    const violations = checkE3ImportCycles(cyclic)
    expect(violations.filter((v) => v.rule === "e3-import-cycle").length).toBeGreaterThanOrEqual(3)
    expect(violations.some((v) => v.detail.includes("src/core/lib/a.ts <-> src/core/lib/b.ts"))).toBe(true)
    expect(violations.some((v) => v.detail.includes("src/git-intel <-> src/store"))).toBe(true)

    const acyclic: SourceFileSnapshot[] = [
      { relPath: "src/core/lib/impl.ts", content: "export const impl = 1\n" },
      { relPath: "src/core/index.ts", content: 'import { impl } from "./lib/impl.ts"\nexport { impl }\n' },
      { relPath: "src/store/index.ts", content: 'import { impl } from "../core/index.ts"\nexport const s = impl\n' },
    ]
    expect(checkE3ImportCycles(acyclic)).toEqual([])
  })

  test("Empty catch {} synthetic negative proof: rejects bare empty catch while allowing // intentional: and non-empty recovery", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/core/lib/bad.ts",
        content: [
          "export function bad1() { try { return 1 } catch {} }",
          "export function bad2() { try { return 1 } catch (err) { /* swallowed */ } }",
          "export function okIntentional() { try { return 1 } catch {\n  // intentional: fail-soft protobuf decode fallback\n} }",
          "export function okReturning() { try { return JSON.parse('{}') } catch { return undefined } }",
        ].join("\n"),
      },
    ]

    const violations = checkE3EmptyCatchBlocks(synthetic)
    expect(violations.map((v) => `${v.file}:${v.line}`)).toEqual([
      "src/core/lib/bad.ts:1",
      "src/core/lib/bad.ts:2",
    ])
  })

  test("Steward OAuth/credential/auth-state synthetic negative proof: rejects on-disk credentials while permitting kv 'auth-state/' logical prefix & bounded antigravity-acp trajectories", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/observers/lib/bad-steward.ts",
        content: [
          'import path from "node:path"',
          'export const p1 = "/Users/x/.local/share/opencode/hivemind-steward-oc-devin/accounts/a1/devin/oauth.json"',
          'export const p2 = `${dataDir}/hivemind-steward-oc-devin/accounts/${acct}/antigravity/auth-state.json`',
          'export const p3 = path.join(dataDir, "hivemind-steward-oc-devin", "accounts", acct, "antigravity-acp", "credentials.json")',
          'export const p4 = dataDir + "/hivemind-steward-oc-devin/auth-state/devin.json"',
          'export const p5 = path.join(dataDir, "hivemind-steward-oc-devin", "accounts", acct, "devin", "session.db")',
        ].join("\n"),
      },
      {
        relPath: "src/observers/lib/good-steward.ts",
        content: [
          'import path from "node:path"',
          'export const kvPrefix = "auth-state/"',
          'export const ok1 = `${dataDir}/hivemind-steward-oc-devin/accounts/${acct}/${prov}/antigravity-acp/conversation_summaries.db`',
          'export const ok2 = path.join(dataDir, "hivemind-steward-oc-devin", "accounts", acct, prov, "antigravity-acp", "conversations")',
          'export const ok3 = `${dataDir}/hivemind-steward-oc-devin/accounts/${acct}/${prov}/antigravity-acp/transcript.jsonl`',
        ].join("\n"),
      },
    ]

    const violations = checkStewardCredentialBoundaries(synthetic)
    expect(violations.map((v) => `${v.file}:${v.line}`)).toEqual([
      "src/observers/lib/bad-steward.ts:2",
      "src/observers/lib/bad-steward.ts:3",
      "src/observers/lib/bad-steward.ts:4",
      "src/observers/lib/bad-steward.ts:5",
      "src/observers/lib/bad-steward.ts:6",
    ])
  })

  test("GLOSSARY.md & schema doc-consistency synthetic negative proof: catches leaked paths/flags/IDs, schema drift, and volatile line citations", () => {
    const badViolations = checkE3DocConsistency({
      glossary: "- **Bad:** `src/core/index.ts` via `--portable` with `prj_*`\n",
      spec: "`project` `worktree`",
      blueprint: "CREATE TABLE IF NOT EXISTS project (project_id TEXT PRIMARY KEY);",
      adr007: "clean",
      adr008: "see ../hivemind-steward-oc-devin-dev/src/opencode/runtime/mcp-bridge-session.ts:42",
    })
    expect(badViolations.some((v) => v.file === "GLOSSARY.md" && v.detail.includes("src/core/index.ts"))).toBe(true)
    expect(badViolations.some((v) => v.file === "GLOSSARY.md" && v.detail.includes("--portable"))).toBe(true)
    expect(badViolations.some((v) => v.file === "GLOSSARY.md" && v.detail.includes("prj_"))).toBe(true)
    expect(badViolations.some((v) => v.file.includes("CONTROL-PLANE-BLUEPRINT.md"))).toBe(true)
    expect(badViolations.some((v) => v.file === ".planning/SPEC.md")).toBe(true)
    expect(badViolations.some((v) => v.file.includes("ADR-008") && v.detail.includes(":42"))).toBe(true)
  })

  test("Live Wave 1 E3 gate: zero import cycles, zero bare empty catch {}, zero Steward credential leaks, and GLOSSARY/schema docs consistent", () => {
    expect(wave1Files.some((f) => f.relPath === "packages/acp-contract/steward-kv.ts")).toBe(true)
    expect(checkE3ImportCycles(wave1Files)).toEqual([])
    expect(checkE3EmptyCatchBlocks(wave1Files)).toEqual([])
    expect(checkStewardCredentialBoundaries(e3AllFiles)).toEqual([])

    const storeDdlPath = path.join(REPO_ROOT, "src/store/lib/ddl.ts")
    const docViolations = checkE3DocConsistency({
      glossary: readFileSync(path.join(REPO_ROOT, "GLOSSARY.md"), "utf8"),
      spec: readFileSync(path.join(REPO_ROOT, ".planning/SPEC.md"), "utf8"),
      blueprint: readFileSync(path.join(REPO_ROOT, ".planning/architecture/CONTROL-PLANE-BLUEPRINT.md"), "utf8"),
      adr007: readFileSync(path.join(REPO_ROOT, ".planning/architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md"), "utf8"),
      adr008: readFileSync(path.join(REPO_ROOT, ".planning/architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md"), "utf8"),
      ...(existsSync(storeDdlPath) ? { storeDdl: readFileSync(storeDdlPath, "utf8") } : {}),
    })
    expect(docViolations).toEqual([])
  })
})
