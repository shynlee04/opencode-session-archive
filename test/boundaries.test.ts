import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { builtinModules, isBuiltin } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import ts from "typescript"
import {
  CANONICAL_E4_CONTROL_PLANE_OBJECTS,
  CANONICAL_E4_SCHEMA_OBJECTS,
  CANONICAL_E4_VECTOR_OBJECTS,
} from "../src/core/index.ts"
import {
  checkpointAndClose,
  openControlPlaneStore,
  openVectorPalaceStore,
  runEcosystemConnectivityCheck,
} from "../src/store/index.ts"

export const HARD_LOC_CEILING = 1000

// Verified 0 active monoliths >= 1,000 LOC across all of src/ (final CTL5-02 split completed).
export const LEGACY_MONOLITH_ALLOWLIST: Readonly<Record<string, string>> = {}

// Verified 0 current violations under src/viewports/** and src/changes/**; keep empty so any new regression fails.
export const LEGACY_READONLY_ALLOWLIST: Readonly<Record<string, string>> = {}

export type BoundaryRuleId =
  | "gui-forbidden-import"
  | "readonly-writable-db-import"
  | "non-opencode-runtime-import"
  | "plugin-opencode-type-only"
  | "surface-opencode-isolation"
  | "loc-ceiling-exceeded"
  | "stale-monolith-allowlist"
  | "stale-readonly-allowlist"
  | "forbidden-private-store-access"
  | "observer-readonly-sqlite-required"
  | "e3-import-cycle"
  | "e3-empty-catch"
  | "steward-credential-path-forbidden"
  | "doc-consistency-violation"
  | "test-non-literal-dynamic-import"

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
  for (const rootFile of ["index.ts"]) {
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

function isGuiFile(relPath: string): boolean {
  return /^src\/surfaces\/(?:gui[^/]*\.tsx?|lib\/gui\/)/.test(relPath)
}

function isReadonlyQueryFile(relPath: string): boolean {
  return relPath === "src/store/readonly.ts" || relPath.startsWith("src/observers/")
}

function isHostFreeRuntimeFile(relPath: string): boolean {
  return (
    relPath.startsWith("src/core/") ||
    relPath.startsWith("src/store/") ||
    relPath.startsWith("src/git-intel/") ||
    relPath.startsWith("src/observers/") ||
    relPath.startsWith("src/daemon/") ||
    relPath.startsWith("src/cli/")
  )
}

function isOpenCodeSurfaceFile(relPath: string): boolean {
  return relPath === "src/surfaces/opencode.ts" || relPath.startsWith("src/surfaces/lib/opencode/")
}

function forbiddenOpenCodeSurfaceReason(ref: ModuleReference): string | null {
  if (ref.isStatementTypeOnly) return null
  if (ref.specifier === "bun:sqlite") return "bun:sqlite"
  const resolved = ref.resolvedPath
  if (resolved === null) return null
  if (/^src\/(?:store|git-intel|observers|cli)(?:\/|$)/.test(resolved)) return resolved
  if (/^src\/daemon\/index(?:\.[cm]?[jt]s)?$/.test(resolved)) return resolved
  if (/^src\/core\/crypto(?:\.[cm]?[jt]s)?$/.test(resolved)) return resolved
  if (/^src\/surfaces\/(?:gui[^/]*(?:\.[cm]?[jt]sx?)?|lib\/gui(?:\/|$))/.test(resolved)) return resolved
  return null
}

function forbiddenGuiImportReason(relPath: string, ref: ModuleReference): string | null {
  if (ref.specifier === "bun:sqlite") return "bun:sqlite"
  if (ref.specifier === "electron" || ref.specifier.startsWith("electron/")) return ref.specifier
  if (ref.specifier === "@opentui/core" || ref.specifier === "@opentui/solid" || ref.specifier.startsWith("@opentui/")) {
    return ref.specifier
  }
  if (ref.specifier.startsWith("effect/")) return `effect subpath (${ref.specifier})`
  if (ref.specifier === "hivemind-substrate" || ref.specifier === "hivemind-substrate/server") {
    return `root package self-import (${ref.specifier})`
  }
  if (ref.specifier.startsWith("node:") || isBuiltin(ref.specifier)) {
    if (relPath !== "src/surfaces/lib/gui/main-bridge.ts" || ref.kind !== "require" || !ref.specifier.startsWith("node:")) {
      return `non-lazy node builtin (${ref.specifier})`
    }
  }
  const resolved = ref.resolvedPath
  if (resolved === null) return null
  if (resolved === "." || /^index(?:\.[cm]?[jt]s)?$/.test(resolved)) return `root index barrel (${resolved})`
  if (/^src\/(?:store|git-intel|observers|daemon|cli)(?:\/|$)/.test(resolved)) return resolved
  if (/^src\/core\/crypto(?:\.[cm]?[jt]s)?$/.test(resolved)) return resolved
  if (/^src\/surfaces\/(?:opencode(?:\.[cm]?[jt]s)?|lib\/opencode(?:\/|$))/.test(resolved)) return resolved
  return null
}

const WRITABLE_DB_EXPORTS = new Set([
  "openControlPlaneStore",
  "initializeControlPlaneSchema",
  "runImmediate",
  "rebuildControlPlane",
  "checkpointAndClose",
  "upsertProject",
  "upsertWorktree",
  "upsertExecutionRun",
  "upsertForeignRunLink",
  "upsertCompactionEpoch",
  "upsertWorkingTreeDelta",
])

function writableDbImportReason(ref: ModuleReference): string | null {
  if (ref.isStatementTypeOnly) return null
  const writableNames = ref.importedNames.filter((name) => WRITABLE_DB_EXPORTS.has(name))
  if (writableNames.length > 0) {
    return `${writableNames.join(", ")} from ${ref.specifier}`
  }
  const resolved = ref.resolvedPath ?? ""
  if (/^src\/store\/(?:index|lib\/(?:ddl|views|rebuild))(?:\.[cm]?[jt]s)?$/.test(resolved)) {
    return `writable store module ${resolved}`
  }
  const isUnscopedImport = ref.isNamespaceOrDefault || ref.importedNames.length === 0
  if (isUnscopedImport && /^src\/store\/lib\/wal(?:\.[cm]?[jt]s)?$/.test(resolved)) {
    return `unscoped import from writable WAL module ${resolved}`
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

    if (isGuiFile(relPath)) {
      for (const ref of refs) {
        const reason = forbiddenGuiImportReason(relPath, ref)
        if (reason) {
          violations.push({
            rule: "gui-forbidden-import",
            file: relPath,
            line: ref.line,
            detail: `GUI surface forbids importing ${reason} (via ${ref.kind} "${ref.specifier}")`,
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

    if (isOpenCodeSurfaceFile(relPath)) {
      for (const ref of refs) {
        if (ref.specifier.startsWith("@opencode/") && !ref.isStatementTypeOnly) {
          violations.push({
            rule: "plugin-opencode-type-only",
            file: relPath,
            line: ref.line,
            detail: `${relPath} must keep "${ref.specifier}" strictly statement-level import type (found ${ref.kind})`,
          })
        }
        const isolationReason = forbiddenOpenCodeSurfaceReason(ref)
        if (isolationReason) {
          violations.push({
            rule: "surface-opencode-isolation",
            file: relPath,
            line: ref.line,
            detail: `${relPath} forbids importing ${isolationReason} (via ${ref.kind} "${ref.specifier}")`,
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

const DENYLIST_VALIDATOR_FILES = new Set(["src/observers/lib/adapter-shared.ts"])

const DENYLIST_CONST_NAMES = new Set(["VSCDB_BASE_RE"])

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

export function checkObserverReadonlySqliteBoundaries(
  files: readonly SourceFileSnapshot[],
): readonly BoundaryViolation[] {
  const violations: BoundaryViolation[] = []
  let observerDbOpens = 0

  for (const file of files) {
    const relPath = normalizePosix(file.relPath)
    if (!relPath.startsWith("src/observers/")) continue

    const scriptKind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    const sf = ts.createSourceFile(relPath, file.content, ts.ScriptTarget.Latest, true, scriptKind)
    const lineOf = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
    const sqliteBindings = collectBunSqliteBindings(sf)

    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(sf)
        if (callee === "encodeURI" || callee.endsWith(".encodeURI")) {
          violations.push({
            rule: "observer-readonly-sqlite-required",
            file: relPath,
            line: lineOf(node),
            detail: `${relPath} forbids encodeURI() in SQLite URI construction; use pathToFileURL`,
          })
        }

        const firstArg = node.arguments[0]
        const isDynamicSqlite =
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
          firstArg !== undefined &&
          ts.isStringLiteralLike(firstArg) &&
          firstArg.text === "bun:sqlite"
        if (isDynamicSqlite) {
          violations.push({
            rule: "observer-readonly-sqlite-required",
            file: relPath,
            line: lineOf(node),
            detail: `${relPath} forbids dynamic import/require of "bun:sqlite"`,
          })
        } else if (isBunSqliteOpenExpr(node.expression, sf, sqliteBindings)) {
          observerDbOpens += 1
          if (!hasReadonlyTrueArg(node.arguments)) {
            violations.push({
              rule: "observer-readonly-sqlite-required",
              file: relPath,
              line: lineOf(node),
              detail: `${relPath} MUST open SQLite strictly with { readonly: true }`,
            })
          }
        }
      } else if (ts.isNewExpression(node) && isBunSqliteOpenExpr(node.expression, sf, sqliteBindings)) {
        observerDbOpens += 1
        if (!hasReadonlyTrueArg(node.arguments)) {
          violations.push({
            rule: "observer-readonly-sqlite-required",
            file: relPath,
            line: lineOf(node),
            detail: `${relPath} MUST open SQLite strictly with { readonly: true }`,
          })
        }
      }
      ts.forEachChild(node, visit)
    }

    visit(sf)

    const refs = extractModuleReferences(relPath, file.content)
    for (const ref of refs) {
      if (ref.isStatementTypeOnly) continue
      const reason = writableDbImportReason(ref)
      if (reason) {
        violations.push({
          rule: "observer-readonly-sqlite-required",
          file: relPath,
          line: ref.line,
          detail: `${relPath} forbids importing writable store symbol/module (${reason})`,
        })
      }
    }
  }

  if (files.some((f) => normalizePosix(f.relPath) === "src/observers/lib/readonly-sqlite.ts") && observerDbOpens === 0) {
    violations.push({
      rule: "observer-readonly-sqlite-required",
      file: "src/observers/lib/readonly-sqlite.ts",
      detail: "src/observers/lib/readonly-sqlite.ts must open external SQLite strictly with { readonly: true }",
    })
  }

  return violations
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

const REPO_ROOT = path.resolve(import.meta.dir, "..")

describe("E33-03 boundaries: Blueprint Section 5 negative-case enforcement (RED proof)", () => {
  test("rejects bun:sqlite, electron, @opentui/*, node:*, src/{store,observers,git-intel,daemon,cli}/, src/core/crypto.ts, and src/surfaces/opencode.ts imports from GUI surface files", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/surfaces/lib/gui/trajectory-tab.tsx",
        content: [
          'import { Database } from "bun:sqlite"',
          'import { openControlPlaneStore } from "../../../store/index.ts"',
          'import { observeOpenCodeDb } from "../../../observers/index.ts"',
          'import plugin from "../../opencode.ts"',
          'import fs from "node:fs"',
          'import { Box } from "@opentui/solid"',
        ].join("\n"),
      },
      {
        relPath: "src/surfaces/gui.tsx",
        content: [
          'const mod = await import("bun:sqlite")',
          'export * from "../git-intel/index.ts"',
          'import { ipcMain } from "electron"',
          'import { startControlPlaneDaemon } from "../daemon/index.ts"',
          'import { sha256Hex } from "../core/crypto.ts"',
          'import { runCli } from "../cli/index.ts"',
        ].join("\n"),
      },
      {
        relPath: "src/surfaces/lib/gui/main-bridge.ts",
        content: [
          'import fs from "node:fs"',
          'export function main() { return require("node:path") }',
        ].join("\n"),
      },
    ]

    const violations = checkBoundaries(synthetic, { monolithAllowlist: {}, readonlyAllowlist: {} })
    const guiViolations = violations.filter((v) => v.rule === "gui-forbidden-import")
    expect(guiViolations.length).toBe(13)
    expect(guiViolations.some((v) => v.file === "src/surfaces/lib/gui/trajectory-tab.tsx" && v.detail.includes("bun:sqlite"))).toBe(true)
    expect(guiViolations.some((v) => v.file === "src/surfaces/lib/gui/trajectory-tab.tsx" && v.detail.includes("src/store"))).toBe(true)
    expect(guiViolations.some((v) => v.file === "src/surfaces/lib/gui/trajectory-tab.tsx" && v.detail.includes("src/observers"))).toBe(true)
    expect(guiViolations.some((v) => v.file === "src/surfaces/lib/gui/trajectory-tab.tsx" && v.detail.includes("src/surfaces/opencode.ts"))).toBe(true)
    expect(guiViolations.some((v) => v.file === "src/surfaces/lib/gui/trajectory-tab.tsx" && v.detail.includes("non-lazy node builtin"))).toBe(true)
    expect(guiViolations.some((v) => v.file === "src/surfaces/lib/gui/trajectory-tab.tsx" && v.detail.includes("@opentui/solid"))).toBe(true)
    expect(guiViolations.some((v) => v.file === "src/surfaces/gui.tsx" && v.detail.includes("electron"))).toBe(true)
    expect(guiViolations.some((v) => v.file === "src/surfaces/gui.tsx" && v.detail.includes("src/daemon"))).toBe(true)
    expect(guiViolations.some((v) => v.file === "src/surfaces/gui.tsx" && v.detail.includes("src/core/crypto"))).toBe(true)
    expect(guiViolations.some((v) => v.file === "src/surfaces/gui.tsx" && v.detail.includes("src/cli"))).toBe(true)
    // main-bridge.ts allows lazy require("node:path") (line 2), rejects top-level import "node:fs" (line 1)
    expect(guiViolations.filter((v) => v.file === "src/surfaces/lib/gui/main-bridge.ts").map((v) => v.line)).toEqual([1])
  })

  test("rejects root index barrel and bare package self-imports from src/surfaces/gui.tsx and src/surfaces/lib/gui/**", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/surfaces/gui.tsx",
        content: [
          'import plugin from "../../index.ts"',
          'import * as rootBarrel from "../.."',
          'import { createSubstratePlugin } from "hivemind-substrate"',
          'import { Schema } from "effect/Schema"',
        ].join("\n"),
      },
      {
        relPath: "src/surfaces/lib/gui/dialog.tsx",
        content: [
          'import rootDefault from "../../../../index"',
          'import server from "hivemind-substrate/server"',
        ].join("\n"),
      },
    ]

    const violations = checkBoundaries(synthetic, { monolithAllowlist: {}, readonlyAllowlist: {} })
    const guiViolations = violations.filter((v) => v.rule === "gui-forbidden-import")
    expect(guiViolations.length).toBe(6)
    expect(guiViolations.filter((v) => v.file === "src/surfaces/gui.tsx").length).toBe(4)
    expect(guiViolations.filter((v) => v.file === "src/surfaces/lib/gui/dialog.tsx").length).toBe(2)
  })

  test("rejects writable store imports in read-only query/observer modules and catches stale readonly allowlist entries", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/store/readonly.ts",
        content: [
          'import { openControlPlaneStore } from "./index.ts"',
          'import * as walNs from "./lib/wal.ts"',
          'import type { ControlPlaneStore } from "./index.ts"',
        ].join("\n"),
      },
      {
        relPath: "src/observers/lib/bad-observer.ts",
        content: [
          'import { runImmediate } from "../../store/index.ts"',
          'import { initializeControlPlaneSchema } from "../../store/lib/ddl.ts"',
        ].join("\n"),
      },
      {
        relPath: "src/observers/lib/clean.ts",
        content: 'import type { Database } from "bun:sqlite"\n',
      },
    ]

    const violations = checkBoundaries(synthetic, {
      monolithAllowlist: {},
      readonlyAllowlist: { "src/observers/lib/clean.ts": "E32-04" },
    })
    const roViolations = violations.filter((v) => v.rule === "readonly-writable-db-import")
    expect(roViolations.map((v) => `${v.file}:${v.line}`)).toEqual([
      "src/store/readonly.ts:1",
      "src/store/readonly.ts:2",
      "src/observers/lib/bad-observer.ts:1",
      "src/observers/lib/bad-observer.ts:2",
    ])
    expect(violations.filter((v) => v.rule === "stale-readonly-allowlist").map((v) => v.file)).toEqual([
      "src/observers/lib/clean.ts",
    ])
  })

  test("rejects any runtime @opencode/* imports in backend modules while allowing statement-level import type", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/observers/lib/acp-registry.ts",
        content: [
          'const p = await import("@opencode/plugin/tui")',
          'import { theme } from "@opencode/theme"',
        ].join("\n"),
      },
      {
        relPath: "src/cli/lib/commands-init.ts",
        content: [
          'import type { Plugin } from "@opencode/plugin"',
          'import type { OpenCodeClient } from "@opencode/client"',
          'const dyn = await import("@opencode/client")',
        ].join("\n"),
      },
      {
        relPath: "src/daemon/lib/bad-daemon.ts",
        content: 'import { Plugin } from "@opencode/plugin"\n',
      },
    ]

    const violations = checkBoundaries(synthetic, { monolithAllowlist: {}, readonlyAllowlist: {} })
    const runtimeViolations = violations.filter((v) => v.rule === "non-opencode-runtime-import")
    expect(runtimeViolations.map((v) => `${v.file}:${v.line}`)).toEqual([
      "src/observers/lib/acp-registry.ts:1",
      "src/observers/lib/acp-registry.ts:2",
      "src/cli/lib/commands-init.ts:3",
      "src/daemon/lib/bad-daemon.ts:1",
    ])
  })

  test("collectActiveSourceFiles scans .ts, .tsx, .mts, and .cts under src/ and index.ts", () => {
    const tempRoot = mkdtempSync(path.join(tmpdir(), "substrate-boundaries-ext-"))
    try {
      const srcDir = path.join(tempRoot, "src", "core")
      mkdirSync(srcDir, { recursive: true })
      writeFileSync(path.join(tempRoot, "index.ts"), "export const root = 1\n")
      writeFileSync(path.join(srcDir, "a.ts"), "export const a = 1\n")
      writeFileSync(path.join(srcDir, "b.tsx"), "export const b = 2\n")
      writeFileSync(path.join(srcDir, "c.mts"), "export const c = 3\n")
      writeFileSync(path.join(srcDir, "d.cts"), "export const d = 4\n")
      writeFileSync(path.join(srcDir, "ignored.txt"), "nope\n")

      const collected = collectActiveSourceFiles(tempRoot).map((f) => f.relPath)
      expect(collected).toEqual([
        "index.ts",
        "src/core/a.ts",
        "src/core/b.tsx",
        "src/core/c.mts",
        "src/core/d.cts",
      ])
    } finally {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  })

  test("rejects non-type @opencode/* imports and forbidden backend/GUI imports in src/surfaces/opencode.ts and src/surfaces/lib/opencode/**", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/surfaces/opencode.ts",
        content: [
          'import type { Plugin } from "@opencode/plugin"',
          'import { Plugin as RuntimePlugin } from "@opencode/plugin"',
          'import { type OpenCodeClient } from "@opencode/client"',
          'const dyn = await import("@opencode/plugin")',
          'import { Database } from "bun:sqlite"',
          'import { startControlPlaneDaemon } from "../daemon/index.ts"',
        ].join("\n"),
      },
      {
        relPath: "src/surfaces/lib/opencode/hooks.ts",
        content: [
          'import type { Plugin } from "@opencode/plugin"',
          'import { Tool } from "@opencode/schema/tool"',
          'import { openControlPlaneStore } from "../../../store/index.ts"',
          'import { guiPlugin } from "../../gui.tsx"',
        ].join("\n"),
      },
    ]

    const violations = checkBoundaries(synthetic, { monolithAllowlist: {}, readonlyAllowlist: {} })
    const pluginViolations = violations.filter((v) => v.rule === "plugin-opencode-type-only")
    expect(pluginViolations.map((v) => `${v.file}:${v.line}`)).toEqual([
      "src/surfaces/opencode.ts:2",
      "src/surfaces/opencode.ts:3",
      "src/surfaces/opencode.ts:4",
      "src/surfaces/lib/opencode/hooks.ts:2",
    ])
    const isoViolations = violations.filter((v) => v.rule === "surface-opencode-isolation")
    expect(isoViolations.map((v) => `${v.file}:${v.line}`)).toEqual([
      "src/surfaces/opencode.ts:5",
      "src/surfaces/opencode.ts:6",
      "src/surfaces/lib/opencode/hooks.ts:3",
      "src/surfaces/lib/opencode/hooks.ts:4",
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
        relPath: "src/surfaces/lib/gui/trajectory-tab.tsx",
        content: [
          '// import { Database } from "bun:sqlite"',
          '/* import plugin from "../../opencode.ts" */',
          'export const msg = \'import { Database } from "bun:sqlite"\'',
        ].join("\n"),
      },
      {
        relPath: "src/surfaces/opencode.ts",
        content: [
          'import type { Plugin } from "@opencode/plugin"',
          'export const doc = \'import { Plugin } from "@opencode/plugin"\'',
        ].join("\n"),
      },
    ]

    expect(checkBoundaries(synthetic, { monolithAllowlist: {}, readonlyAllowlist: {} })).toEqual([])
  })
})

describe("E33-03 boundaries: live repository structural enforcement", () => {
  const activeFiles = collectActiveSourceFiles(REPO_ROOT)
  const liveViolations = checkBoundaries(activeFiles)

  test("Rule 1: src/surfaces/gui.tsx and src/surfaces/lib/gui/** have zero forbidden imports", () => {
    expect(liveViolations.filter((v) => v.rule === "gui-forbidden-import")).toEqual([])
  })

  test("Rule 2: read-only query/observer modules have zero writable DB init imports and zero stale allowlist entries", () => {
    expect(
      liveViolations.filter((v) => v.rule === "readonly-writable-db-import" || v.rule === "stale-readonly-allowlist"),
    ).toEqual([])
  })

  test("Rule 3: backend modules have zero @opencode/* runtime imports", () => {
    expect(liveViolations.filter((v) => v.rule === "non-opencode-runtime-import")).toEqual([])
  })

  test("Rule 4: src/surfaces/opencode.ts and src/surfaces/lib/opencode/** keep @opencode/* strictly import type and isolate from backend/GUI", () => {
    expect(
      liveViolations.filter((v) => v.rule === "plugin-opencode-type-only" || v.rule === "surface-opencode-isolation"),
    ).toEqual([])
  })

  test("Rule 5: active TS/TSX files enforce < 1,000 LOC ceiling with empty legacy allowlists", () => {
    expect(
      liveViolations.filter((v) => v.rule === "loc-ceiling-exceeded" || v.rule === "stale-monolith-allowlist"),
    ).toEqual([])
    expect(LEGACY_MONOLITH_ALLOWLIST).toEqual({})
    expect(LEGACY_READONLY_ALLOWLIST).toEqual({})
    const currentMonoliths = activeFiles
      .filter((f) => countLoc(f.content) >= HARD_LOC_CEILING)
      .map((f) => f.relPath)
      .sort()
    expect(currentMonoliths).toEqual([])
  })

  test("CTL2-01: packages/acp-contract/** has 0 external or escaping deps and stays < 600 LOC", () => {
    const contractDir = path.join(path.dirname(import.meta.dir), "packages/acp-contract")
    const contractFiles: string[] = []
    const walkContract = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walkContract(abs)
        } else if (entry.isFile() && /\.(?:[cm]?ts|tsx)$/.test(entry.name)) {
          contractFiles.push(normalizePosix(path.relative(REPO_ROOT, abs)))
        }
      }
    }
    walkContract(contractDir)
    contractFiles.sort()
    expect(contractFiles.length).toBeGreaterThanOrEqual(5)
    for (const relPath of contractFiles) {
      const abs = path.join(REPO_ROOT, relPath)
      const content = readFileSync(abs, "utf8")
      expect(countLoc(content)).toBeLessThan(600)
      const refs = extractModuleReferences(relPath, content)
      expect(
        refs.filter((r) => r.resolvedPath === null || !r.resolvedPath.startsWith("packages/acp-contract/")),
      ).toEqual([])
    }
  })

  test("E33-03 hard-delete verification: all legacy E2/UI dirs/files and stale dist artifacts are removed", async () => {
    const retiredPaths = [
      "tui.tsx",
      "src/tui",
      "src/control",
      "src/rpc.ts",
      "src/archive",
      "src/changes",
      "src/honeycomb",
      "src/spine",
      "src/viewports",
      "src/governance",
      "src/kb",
      "src/registry",
      "src/opencode",
      "src/daemon/adapters",
      "src/plugin.ts",
      "src/cli.ts",
      "src/cli-renderers.ts",
      "scripts/trace-live.ts",
      "dist/tui.tsx",
      "dist/src",
      "src/surfaces/lib/gui/graph-tab.tsx",
      "src/surfaces/lib/gui/hub-tab.tsx",
    ]
    for (const rel of retiredPaths) {
      expect(existsSync(path.join(REPO_ROOT, rel))).toBe(false)
    }
    const guiEntry = readFileSync(path.join(REPO_ROOT, "src/surfaces/gui.tsx"), "utf8")
    const panelBody = readFileSync(path.join(REPO_ROOT, "src/surfaces/lib/gui/panel-body.tsx"), "utf8")
    expect(panelBody).toContain("1:Trajectory")
    expect(panelBody).toContain("2:Map")
    expect(panelBody).toContain("3:Setup")
    for (const srcText of [guiEntry, panelBody]) {
      expect(srcText).not.toContain("1:Workstreams")
      expect(srcText).not.toContain("2:Setup & Harnesses")
      expect(srcText).not.toContain("2:Graph & DB")
      expect(srcText).not.toContain("hub-tab")
    }

    const { DaemonIpc } = await import("../src/surfaces/gui-bridge.ts")
    expect(Object.keys(DaemonIpc.spec.methods).sort()).toEqual([
      "getEcosystemDiagnostics",
      "getHub",
      "getRecentHumanSessions",
      "getSessionTrajectory",
      "getSetupReadiness",
      "installSkills",
      "prefetchModels",
      "reassignWorkstream",
      "runImpactedTests",
      "runStageAInit",
      "stageHandoffPacket",
      "startDaemon",
      "wireHarnesses",
    ])
  })

  test("E44-03 bundle isolation: dist/session-archive.ts excludes daemon server, bun:sqlite, store, observers, git-intel, ONNX/tokenizers & native engines", () => {
    const bundlePath = path.join(REPO_ROOT, "dist/session-archive.ts")
    expect(existsSync(bundlePath)).toBe(true)
    const bundleContent = readFileSync(bundlePath, "utf8")
    for (const banned of [
      "src/daemon/index.ts",
      "bun:sqlite",
      "src/store/",
      "src/observers/",
      "src/git-intel/",
      "onnxruntime-node",
      "onnxruntime-web",
      "@huggingface/tokenizers",
      "@huggingface/transformers",
      "setCustomSQLite",
      "web-tree-sitter",
      "@ast-grep/napi",
      "sqlite-vec",
    ]) {
      expect(bundleContent).not.toContain(banned)
    }
    expect(bundleContent).not.toMatch(/src\/daemon\/lib\/(?!client-autostart\.ts\b)/)
  })

  test("E33-03 GUI bundle strict window-sandbox eval: zero top-level node:*/electron, zero dynamic import, lazy node:* only inside main(ctx)", async () => {
    const guiBundlePath = path.join(REPO_ROOT, "dist/gui-experimental.cjs")
    expect(existsSync(guiBundlePath)).toBe(true)
    const guiCode = readFileSync(guiBundlePath, "utf8")
    expect(guiCode).not.toContain("styles.css?inline")
    expect(guiCode).not.toContain("var __dirname =")
    expect(guiCode).not.toContain(REPO_ROOT)

    const guiModuleLists = (await import("../node_modules/@opencode/plugin/dist/gui/modules.js")) as {
      readonly pluginSharedModules: readonly string[]
      readonly pluginWindowModules: readonly string[]
    }
    const allowedGuiModules = new Set<string>([
      ...guiModuleLists.pluginSharedModules,
      ...guiModuleLists.pluginWindowModules,
    ])

    // AST check: 0 dynamic import(), 0 disallowed require(...)
    const sf = ts.createSourceFile("dist/gui-experimental.cjs", guiCode, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    const astRequires: string[] = []
    const astDynamicImports: string[] = []
    const visitAst = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const firstArg = node.arguments[0]
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          astDynamicImports.push(firstArg && ts.isStringLiteralLike(firstArg) ? firstArg.text : "<dynamic>")
        } else if (ts.isIdentifier(node.expression) && node.expression.text === "require") {
          astRequires.push(firstArg && ts.isStringLiteralLike(firstArg) ? firstArg.text : "<non-literal>")
        }
      }
      ts.forEachChild(node, visitAst)
    }
    visitAst(sf)
    expect(astDynamicImports).toEqual([])
    const disallowed = astRequires.filter(
      (spec) => !allowedGuiModules.has(spec) && spec !== "electron" && !builtinModules.includes(spec) && !spec.startsWith("node:"),
    )
    expect(disallowed).toEqual([])
    expect(astRequires.some((spec) => spec === "electron" || spec.startsWith("@opentui/"))).toBe(false)

    // Load real browser Solid-DOM & @opencode/plugin/gui runtime (ZERO node:* or electron stubs!)
    const loadCjs = <T,>(filePath: string, reqFn: (id: string) => unknown): T => {
      const m = { exports: {} as T }
      new Function("require", "module", "exports", readFileSync(filePath, "utf8"))(reqFn, m, m.exports)
      return m.exports
    }
    const solid = loadCjs<unknown>(path.join(REPO_ROOT, "node_modules/solid-js/dist/solid.cjs"), () => ({}))
    const solidStore = loadCjs<unknown>(path.join(REPO_ROOT, "node_modules/solid-js/store/dist/store.cjs"), (id) => {
      if (id === "solid-js") return solid
      throw new Error(`Unexpected solid-js/store require: ${id}`)
    })
    const solidWeb = loadCjs<unknown>(path.join(REPO_ROOT, "node_modules/solid-js/web/dist/web.cjs"), (id) => {
      if (id === "solid-js") return solid
      throw new Error(`Unexpected solid-js/web require: ${id}`)
    })
    const effect = await import("effect")
    const sdkBuild = await Bun.build({
      entrypoints: [path.join(REPO_ROOT, "node_modules/@opencode/plugin/dist/gui/index.js")],
      target: "browser",
      format: "cjs",
      external: ["effect", "solid-js", "solid-js/store"],
    })
    expect(sdkBuild.success).toBe(true)
    const sdkMod = { exports: {} as Record<string, unknown> }
    new Function("require", "module", "exports", await sdkBuild.outputs[0]!.text())(
      (id: string) => {
        if (id === "solid-js") return solid
        if (id === "solid-js/store") return solidStore
        if (id === "effect") return effect
        throw new Error(`Unexpected gui SDK require: ${id}`)
      },
      sdkMod,
      sdkMod.exports,
    )

    const hostOnlyModules: Record<string, unknown> = {
      effect,
      "solid-js": solid,
      "solid-js/web": solidWeb,
      "solid-js/store": solidStore,
      "@opencode/plugin/gui": sdkMod.exports,
      "@opencode/plugin/gui/main": sdkMod.exports,
    }

    let inMain = false
    const topLevelRequires: string[] = []
    const lazyNodeRequires: string[] = []
    const sandboxRequire = (id: string): unknown => {
      if (!inMain) topLevelRequires.push(id)
      if (id in hostOnlyModules) return hostOnlyModules[id]
      if (allowedGuiModules.has(id)) return {}
      if (inMain && id.startsWith("node:")) {
        lazyNodeRequires.push(id)
        return require(id)
      }
      throw new Error(`Window sandbox forbids require("${id}") (inMain=${inMain})`)
    }

    const prevWindowDesc = Object.getOwnPropertyDescriptor(globalThis, "window")
    const prevDocumentDesc = Object.getOwnPropertyDescriptor(globalThis, "document")
    const minimalDoc = { addEventListener() {}, removeEventListener() {} }
    Object.defineProperty(globalThis, "document", { value: minimalDoc, configurable: true, writable: true })
    Object.defineProperty(globalThis, "window", { value: { document: minimalDoc }, configurable: true, writable: true })

    const evalMod = {
      exports: {} as {
        default?: {
          setup?: (ctx: unknown) => unknown
          main?: (ctx: unknown) => unknown
        }
      },
    }
    try {
      new Function("require", "module", "exports", guiCode)(sandboxRequire, evalMod, evalMod.exports)
    } finally {
      if (prevWindowDesc) Object.defineProperty(globalThis, "window", prevWindowDesc)
      else Reflect.deleteProperty(globalThis, "window")
      if (prevDocumentDesc) Object.defineProperty(globalThis, "document", prevDocumentDesc)
      else Reflect.deleteProperty(globalThis, "document")
    }

    expect(topLevelRequires.some((id) => id.startsWith("node:") || id === "electron")).toBe(false)
    expect(topLevelRequires.every((id) => allowedGuiModules.has(id))).toBe(true)
    expect(typeof evalMod.exports.default?.setup).toBe("function")
    expect(typeof evalMod.exports.default?.main).toBe("function")

    // Verify lazy require("node:*") runs ONLY when def.main(mockMainCtx) executes,
    // sandbox require has NO .resolve, DaemonIpc.id === "hivemind-substrate.daemon.v2",
    // and real Effect 4 Schema.encodeUnknownSync / decodeUnknownSync round-trips succeed
    expect("resolve" in sandboxRequire).toBe(false)
    const tempHome = mkdtempSync(path.join(tmpdir(), "hm-sandbox-main-"))
    const prevHome = process.env.HIVEMIND_HOME
    const prevNoAutoStart = process.env.HIVEMIND_NO_AUTOSTART
    const cleanups: Array<() => unknown> = []
    try {
      process.env.HIVEMIND_HOME = tempHome
      process.env.HIVEMIND_NO_AUTOSTART = "1"
      inMain = true
      interface SandboxIpcToken {
        readonly id: string
        readonly spec: {
          readonly state?: unknown
          readonly methods: Readonly<Record<string, { readonly input?: unknown; readonly output?: unknown }>>
          readonly events: Readonly<Record<string, unknown>>
        }
      }
      interface SandboxBridgeImpl {
        state(window: number): unknown
        readonly [method: string]: unknown
      }
      const roundTrip = <T,>(schema: unknown, value: unknown): T => {
        const enc = schema as Parameters<typeof effect.Schema.encodeUnknownSync>[0]
        const dec = schema as Parameters<typeof effect.Schema.decodeUnknownSync>[0]
        const encoded = effect.Schema.encodeUnknownSync(enc)(value)
        return effect.Schema.decodeUnknownSync(dec)(encoded) as T
      }
      let capturedToken: SandboxIpcToken | null = null
      let capturedImpl: SandboxBridgeImpl | null = null
      const schemaEnforcingMainCtx = {
        id: "hivemind-substrate",
        onCleanup(fn: () => unknown) {
          cleanups.push(fn)
        },
        provide(token: SandboxIpcToken, impl: SandboxBridgeImpl) {
          capturedToken = token
          capturedImpl = impl
          return {
            changed() {},
            emit(name: string, data: unknown) {
              const evSchema = token.spec.events[name]
              if (evSchema) roundTrip(evSchema, data)
            },
            dispose() {},
          }
        },
      }
      evalMod.exports.default!.main!(schemaEnforcingMainCtx)
      expect(lazyNodeRequires.sort()).toEqual(["node:child_process", "node:fs", "node:os", "node:path"])
      expect(capturedToken).not.toBeNull()
      expect(capturedImpl).not.toBeNull()
      expect(capturedToken!.id).toBe("hivemind-substrate.daemon.v2")
      expect(Object.keys(capturedToken!.spec.methods).sort()).toEqual([
        "getEcosystemDiagnostics",
        "getHub",
        "getRecentHumanSessions",
        "getSessionTrajectory",
        "getSetupReadiness",
        "installSkills",
        "prefetchModels",
        "reassignWorkstream",
        "runImpactedTests",
        "runStageAInit",
        "stageHandoffPacket",
        "startDaemon",
        "wireHarnesses",
      ])

      const caller = { window: 1, signal: new AbortController().signal }
      const decodedState = roundTrip<{ status: string }>(capturedToken!.spec.state, capturedImpl!.state(1))
      expect(decodedState.status).toBe("stopped")

      const invokeWithSchema = async <T,>(methodName: string, rawInput: unknown): Promise<T> => {
        const mSpec = capturedToken!.spec.methods[methodName]!
        const fn = capturedImpl![methodName] as (
          input: unknown,
          caller: { window: number; signal: AbortSignal },
        ) => Promise<unknown>
        const validIn = mSpec.input ? roundTrip(mSpec.input, rawInput) : undefined
        const rawOut = await fn(validIn, caller)
        return (mSpec.output ? roundTrip(mSpec.output, rawOut) : undefined) as T
      }

      const hubOut = await invokeWithSchema<{ ok: boolean; daemonStatus: string; projects: unknown[] }>("getHub", {
        directory: tempHome,
        openDirectories: [tempHome],
      })
      expect(hubOut.ok).toBe(false)
      expect(hubOut.daemonStatus).toBe("stopped")
      expect(hubOut.projects).toEqual([])

      const recentOut = await invokeWithSchema<{ ok: boolean; daemonStatus: string; sessions: unknown[] }>(
        "getRecentHumanSessions",
        { limit: 5 },
      )
      expect(recentOut.daemonStatus).toBe("stopped")
      expect(recentOut.sessions).toEqual([])

      const setupOut = await invokeWithSchema<{
        ok: boolean
        daemonStatus: string
        installed_harnesses: unknown[]
        uninstalled_harnesses: unknown[]
      }>("getSetupReadiness", { directory: tempHome })
      expect(setupOut.ok).toBe(false)
      expect(setupOut.daemonStatus).toBe("stopped")
      expect(Array.isArray(setupOut.installed_harnesses)).toBe(true)
      expect(Array.isArray(setupOut.uninstalled_harnesses)).toBe(true)
    } finally {
      inMain = false
      for (const fn of cleanups.reverse()) await fn()
      if (prevHome === undefined) delete process.env.HIVEMIND_HOME
      else process.env.HIVEMIND_HOME = prevHome
      if (prevNoAutoStart === undefined) delete process.env.HIVEMIND_NO_AUTOSTART
      else process.env.HIVEMIND_NO_AUTOSTART = prevNoAutoStart
      rmSync(tempHome, { recursive: true, force: true })
    }
  })

  test("Universal { readonly: true } & private store negative-case proof (RED): rejects private store reads, writable/dynamic SQLite opens, encodeURI, and writable store imports across src/observers/**", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "src/observers/lib/bad-claude.ts",
        content: 'import { readFileSync } from "node:fs"\nexport const x = readFileSync("/tmp/.claude/projects/repo/s.jsonl", "utf8")\n',
      },
      {
        relPath: "src/observers/lib/bad-cursor.ts",
        content: 'import { Database } from "bun:sqlite"\nexport const d = new Database("/tmp/Cursor/state.vscdb", { readonly: true })\n',
      },
      {
        relPath: "src/observers/lib/bad-codex.ts",
        content: 'import { Database } from "bun:sqlite"\nexport const d = new Database("/tmp/.codex/state_5.sqlite", { readonly: true })\n',
      },
      {
        relPath: "src/observers/lib/bad-t3-secrets.ts",
        content: 'export const s = Bun.file("/tmp/.t3/userdata/secrets/key.json")\nexport const c = Bun.file("/tmp/.t3/userdata/clerk/auth.db")\n',
      },
      {
        relPath: "src/observers/lib/bad-split-path.ts",
        content: [
          'import path from "node:path"',
          'export const a = `${home}/.claude/projects/${proj}/${id}.jsonl`',
          'export const b = path.join(home, ".codex", "state_5.sqlite")',
          'export const c = home + "/.claude" + "/projects/" + id + ".jsonl"',
        ].join("\n"),
      },
      {
        relPath: "src/observers/lib/bad-sqlite-open.ts",
        content: [
          'import { Database as Db } from "bun:sqlite"',
          'import { openControlPlaneStore } from "../../store/index.ts"',
          'export const u = encodeURI("/tmp/a#b.db")',
          'export const d1 = new Db("/tmp/statev2.sqlite")',
          'export const d2 = Db.open("/tmp/statev2.sqlite")',
          'export const d3 = await import("bun:sqlite")',
          'export const d4 = require("bun:sqlite")',
          'export const s = openControlPlaneStore',
        ].join("\n"),
      },
    ]

    const storeViolations = checkForbiddenPrivateStoreBoundaries(synthetic).filter(
      (v) => v.rule === "forbidden-private-store-access",
    )
    expect(storeViolations.map((v) => v.file)).toEqual([
      "src/observers/lib/bad-claude.ts",
      "src/observers/lib/bad-cursor.ts",
      "src/observers/lib/bad-codex.ts",
      "src/observers/lib/bad-t3-secrets.ts",
      "src/observers/lib/bad-t3-secrets.ts",
      "src/observers/lib/bad-split-path.ts",
      "src/observers/lib/bad-split-path.ts",
      "src/observers/lib/bad-split-path.ts",
    ])

    const roViolations = checkObserverReadonlySqliteBoundaries(synthetic).filter(
      (v) => v.rule === "observer-readonly-sqlite-required",
    )
    expect(roViolations.map((v) => `${v.file}:${v.line}`)).toEqual([
      "src/observers/lib/bad-sqlite-open.ts:3",
      "src/observers/lib/bad-sqlite-open.ts:4",
      "src/observers/lib/bad-sqlite-open.ts:5",
      "src/observers/lib/bad-sqlite-open.ts:6",
      "src/observers/lib/bad-sqlite-open.ts:7",
      "src/observers/lib/bad-sqlite-open.ts:2",
    ])
  })

  test("Live observers & store hygiene: 0 forbidden private store reads across src/ and universal { readonly: true } + 0 encodeURI across src/observers/**", () => {
    expect(checkForbiddenPrivateStoreBoundaries(activeFiles)).toEqual([])
    expect(checkObserverReadonlySqliteBoundaries(activeFiles)).toEqual([])
  })
})

// =============================================================================
// Epic E3 Wave 2 Structural Gates (REQ-E3-12)
// Covers all Wave 2 E3 modules:
//   core | store | git-intel | observers | daemon | cli | surfaces/opencode | packages/acp-contract
// =============================================================================

export const E3_WAVE1_MODULE_RE = /^(?:src\/(?:core|store|git-intel|cli)\/|packages\/acp-contract\/)/
export const E3_WAVE2_MODULE_RE =
  /^(?:src\/(?:core|store|git-intel|observers|daemon|cli)\/|src\/surfaces\/(?:opencode\.ts|lib\/opencode\/)|packages\/acp-contract\/)/

export { CANONICAL_E4_SCHEMA_OBJECTS, CANONICAL_E4_CONTROL_PLANE_OBJECTS, CANONICAL_E4_VECTOR_OBJECTS }

export function isWave1E3Module(relPath: string): boolean {
  return E3_WAVE1_MODULE_RE.test(normalizePosix(relPath))
}

export function isWave2E3Module(relPath: string): boolean {
  return E3_WAVE2_MODULE_RE.test(normalizePosix(relPath))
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

export interface E4DocInputs {
  readonly glossary: string
  readonly spec: string
  readonly blueprint: string
  readonly adr007: string
  readonly adr008: string
  readonly adr009?: string
  readonly adr010?: string
  readonly adr011?: string
  readonly adr012?: string
  readonly adr013?: string
  readonly adr014?: string
  readonly storeDdl?: string
  readonly vectorsDdl?: string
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

export function checkE4DocConsistency(docs: E4DocInputs): readonly BoundaryViolation[] {
  const violations: BoundaryViolation[] = []

  const glossaryChecks: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
    { label: "repo source file path", re: /\b(?:src|packages|test|scripts)\/[a-zA-Z0-9_./-]+/ },
    { label: "code/db filename extension", re: /\b[a-zA-Z0-9_-]+\.(?:tsx?|c?js|sqlite)\b/ },
    { label: "CLI flag", re: /(?:^|[\s`(])(--[a-z][a-z0-9-]+)\b/ },
    {
      label: "programmatic ID prefix",
      re: /\b(?:prj|wu|ws|loop|run|turn|disp|ep|hnd|art|rcpt|pat|dec|retro|edge|chk)_\*?\b/,
    },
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
  if (JSON.stringify(blueprintTables) !== JSON.stringify([...CANONICAL_E4_SCHEMA_OBJECTS].sort())) {
    violations.push({
      rule: "doc-consistency-violation",
      file: ".planning/architecture/CONTROL-PLANE-BLUEPRINT.md",
      detail: `Blueprint DDL table set mismatch: got [${blueprintTables.join(", ")}]`,
    })
  }

  for (const tableName of CANONICAL_E4_SCHEMA_OBJECTS) {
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
    if (JSON.stringify(storeTables) !== JSON.stringify([...CANONICAL_E4_CONTROL_PLANE_OBJECTS].sort())) {
      violations.push({
        rule: "doc-consistency-violation",
        file: "src/store/lib/ddl.ts",
        detail: `src/store/lib/ddl.ts schema object mismatch: got [${storeTables.join(", ")}]`,
      })
    }
  }

  if (docs.vectorsDdl !== undefined) {
    const vecTables = extractSqlSchemaObjectNames(docs.vectorsDdl)
    if (JSON.stringify(vecTables) !== JSON.stringify([...CANONICAL_E4_VECTOR_OBJECTS].sort())) {
      violations.push({
        rule: "doc-consistency-violation",
        file: "src/store/lib/vectors.ts",
        detail: `src/store/lib/vectors.ts schema object mismatch: got [${vecTables.join(", ")}]`,
      })
    }
  }

  const volatileCitationRe = /hivemind-steward-oc-devin-dev\/[^\s`)]+:[0-9]+/
  const docPairs: Array<readonly [string, string]> = [
    [".planning/architecture/CONTROL-PLANE-BLUEPRINT.md", docs.blueprint],
    [".planning/architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md", docs.adr007],
    [".planning/architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md", docs.adr008],
  ]
  if (docs.adr009 !== undefined) {
    docPairs.push([
      ".planning/architecture/ADR-009-dual-engine-code-atlas-and-zero-ceremony-programmatic-projection.md",
      docs.adr009,
    ])
  }
  if (docs.adr010 !== undefined) {
    docPairs.push([
      ".planning/architecture/ADR-010-two-axis-trajectory-turn-dispatch-anchors-and-stage-namespacing.md",
      docs.adr010,
    ])
  }
  if (docs.adr011 !== undefined) {
    docPairs.push([
      ".planning/architecture/ADR-011-stage-boundary-auto-split-durable-handoff-bundles-and-workstream-gui.md",
      docs.adr011,
    ])
  }
  if (docs.adr012 !== undefined) {
    docPairs.push([
      ".planning/architecture/ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md",
      docs.adr012,
    ])
  }
  if (docs.adr013 !== undefined) {
    docPairs.push([
      ".planning/architecture/ADR-013-local-vector-memory-palace-warmup-and-minimal-mcp-surface.md",
      docs.adr013,
    ])
  }
  if (docs.adr014 !== undefined) {
    docPairs.push([
      ".planning/architecture/ADR-014-session-bound-trajectory-canvas-mention-and-ecosystem-truth.md",
      docs.adr014,
    ])
  }
  for (const [docPath, content] of docPairs) {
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

describe("E33-03 Global Wave 3 E3 structural gates (RED proof + live global checks)", () => {
  const e3AllFiles = collectActiveE3SourceFiles(REPO_ROOT)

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
    const badViolations = checkE4DocConsistency({
      glossary: "- **Bad:** `src/core/index.ts` via `--portable` with `prj_*` `ws_*`\n",
      spec: "`project` `worktree`",
      blueprint: "CREATE TABLE IF NOT EXISTS project (project_id TEXT PRIMARY KEY);",
      adr007: "clean",
      adr008: "see ../hivemind-steward-oc-devin-dev/src/opencode/runtime/mcp-bridge-session.ts:42",
      adr014: "see ../hivemind-steward-oc-devin-dev/src/opencode/runtime/adapter.ts:99",
    })
    expect(badViolations.some((v) => v.file === "GLOSSARY.md" && v.detail.includes("src/core/index.ts"))).toBe(true)
    expect(badViolations.some((v) => v.file === "GLOSSARY.md" && v.detail.includes("--portable"))).toBe(true)
    expect(badViolations.some((v) => v.file === "GLOSSARY.md" && v.detail.includes("prj_"))).toBe(true)
    expect(badViolations.some((v) => v.file.includes("CONTROL-PLANE-BLUEPRINT.md"))).toBe(true)
    expect(badViolations.some((v) => v.file === ".planning/SPEC.md")).toBe(true)
    expect(badViolations.some((v) => v.file.includes("ADR-008") && v.detail.includes(":42"))).toBe(true)
    expect(badViolations.some((v) => v.file.includes("ADR-014") && v.detail.includes(":99"))).toBe(true)
  })

  test("Live Global Wave 3 E4 gate: zero import cycles, zero bare empty catch {}, exact 25-object SQLite schema, GLOSSARY/schema docs, and packaging/snapshot parity", () => {
    expect(e3AllFiles.some((f) => f.relPath === "packages/acp-contract/steward-kv.ts")).toBe(true)
    expect(e3AllFiles.some((f) => f.relPath === "src/observers/index.ts")).toBe(true)
    expect(e3AllFiles.some((f) => f.relPath === "src/daemon/index.ts")).toBe(true)
    expect(e3AllFiles.some((f) => f.relPath === "src/surfaces/opencode.ts")).toBe(true)
    expect(e3AllFiles.some((f) => f.relPath === "src/surfaces/gui.tsx")).toBe(true)

    // Global Tarjan SCC file + dir cycle check (zero cycles across ALL active files)
    expect(checkE3ImportCycles(e3AllFiles)).toEqual([])
    // Global empty catch {} AST ban
    expect(checkE3EmptyCatchBlocks(e3AllFiles)).toEqual([])
    expect(checkObserverReadonlySqliteBoundaries(e3AllFiles)).toEqual([])
    expect(checkStewardCredentialBoundaries(e3AllFiles)).toEqual([])

    const gitIntelLibs = e3AllFiles.filter((f) => f.relPath.startsWith("src/git-intel/lib/"))
    expect(gitIntelLibs.every((f) => countLoc(f.content) < 400)).toBe(true)

    // Exact 23 relational tables + hivemind_fts (control-plane.sqlite) + memory_chunk (vectors.sqlite) = 25 objects
    const tempDbDir = mkdtempSync(path.join(tmpdir(), "hm-schema-gate-"))
    try {
      const db = openControlPlaneStore(path.join(tempDbDir, "control-plane.sqlite"))
      const vecDb = openVectorPalaceStore(path.join(tempDbDir, "vectors.sqlite"))
      try {
        const rows = db
          .query(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'hivemind_fts_%' ORDER BY name",
          )
          .all() as Array<{ name: string }>
        expect(rows.map((r) => r.name)).toEqual([...CANONICAL_E4_CONTROL_PLANE_OBJECTS].sort())

        const vecRows = vecDb
          .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
          .all() as Array<{ name: string }>
        expect(vecRows.map((r) => r.name)).toEqual([...CANONICAL_E4_VECTOR_OBJECTS])

        const audit = runEcosystemConnectivityCheck(db, vecDb, "schema_only")
        expect(audit.ok).toBe(true)
        expect(audit.registryViolations).toEqual([])
        expect(audit.runtimeViolations).toEqual([])
      } finally {
        checkpointAndClose(db)
        vecDb.close()
      }
    } finally {
      rmSync(tempDbDir, { recursive: true, force: true })
    }

    const storeDdlPath = path.join(REPO_ROOT, "src/store/lib/ddl.ts")
    const vectorsDdlPath = path.join(REPO_ROOT, "src/store/lib/vectors.ts")
    const docViolations = checkE4DocConsistency({
      glossary: readFileSync(path.join(REPO_ROOT, "GLOSSARY.md"), "utf8"),
      spec: readFileSync(path.join(REPO_ROOT, ".planning/SPEC.md"), "utf8"),
      blueprint: readFileSync(path.join(REPO_ROOT, ".planning/architecture/CONTROL-PLANE-BLUEPRINT.md"), "utf8"),
      adr007: readFileSync(path.join(REPO_ROOT, ".planning/architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md"), "utf8"),
      adr008: readFileSync(path.join(REPO_ROOT, ".planning/architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md"), "utf8"),
      adr009: readFileSync(path.join(REPO_ROOT, ".planning/architecture/ADR-009-dual-engine-code-atlas-and-zero-ceremony-programmatic-projection.md"), "utf8"),
      adr010: readFileSync(path.join(REPO_ROOT, ".planning/architecture/ADR-010-two-axis-trajectory-turn-dispatch-anchors-and-stage-namespacing.md"), "utf8"),
      adr011: readFileSync(path.join(REPO_ROOT, ".planning/architecture/ADR-011-stage-boundary-auto-split-durable-handoff-bundles-and-workstream-gui.md"), "utf8"),
      adr012: readFileSync(path.join(REPO_ROOT, ".planning/architecture/ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md"), "utf8"),
      adr013: readFileSync(path.join(REPO_ROOT, ".planning/architecture/ADR-013-local-vector-memory-palace-warmup-and-minimal-mcp-surface.md"), "utf8"),
      adr014: readFileSync(path.join(REPO_ROOT, ".planning/architecture/ADR-014-session-bound-trajectory-canvas-mention-and-ecosystem-truth.md"), "utf8"),
      ...(existsSync(storeDdlPath) ? { storeDdl: readFileSync(storeDdlPath, "utf8") } : {}),
      ...(existsSync(vectorsDdlPath) ? { vectorsDdl: readFileSync(vectorsDdlPath, "utf8") } : {}),
    })
    expect(docViolations).toEqual([])

    // Packaging & snapshot parity check
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      exports?: Record<string, string>
      bin?: Record<string, string>
      files?: string[]
      scripts?: Record<string, string>
      peerDependencies?: Record<string, string>
      devDependencies?: Record<string, string>
      overrides?: Record<string, unknown>
    }
    expect(pkg.exports?.["."]).toBe("./index.ts")
    expect(pkg.exports?.["./server"]).toBe("./index.ts")
    expect(pkg.exports?.["./gui-experimental"]).toBe("./dist/gui-experimental.cjs")
    expect(pkg.exports?.["./acp-contract"]).toBe("./packages/acp-contract/index.ts")
    expect(pkg.exports?.["./tui"]).toBeUndefined()
    expect(pkg.exports?.["./rpc"]).toBeUndefined()
    expect(pkg.bin?.hivemind).toBe("bin/hivemind.mjs")
    expect(pkg.bin?.["hivemind-substrate"]).toBe("bin/install.mjs")
    expect(pkg.files).toContain("bin")
    expect(pkg.files).toContain("dist/session-archive.ts")
    expect(pkg.files).toContain("dist/gui-experimental.cjs")
    expect(pkg.files).toContain("skills")
    expect(pkg.files).not.toContain("tui.tsx")
    const localBuildOut = execFileSync("node", ["scripts/local-build.mjs", "list"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    })
    const localBuildJson = JSON.parse(localBuildOut) as { sources?: string[]; missing?: string[] }
    expect(localBuildJson.missing).toBeUndefined()
    expect(localBuildJson.sources).toContain("bin/hivemind.mjs")
    expect(localBuildJson.sources).toContain("bin/install.mjs")
    expect(localBuildJson.sources).toContain("src/cli/index.ts")
    expect(localBuildJson.sources).toContain("src/daemon/index.ts")
    expect(localBuildJson.sources).toContain("skills/hivemind-workflow-init/SKILL.md")
    expect(localBuildJson.sources).toContain("skills/hivemind-project-init/SKILL.md")
    expect(localBuildJson.sources).toContain("skills/hivemind-breakdown-and-spec/SKILL.md")
    expect(localBuildJson.sources).toContain("skills/hivemind-loop-and-memory/SKILL.md")
    expect(localBuildJson.sources).toContain("dist/gui-experimental.cjs")
    expect(localBuildJson.sources).toContain("dist/session-archive.ts")
    expect(pkg.scripts?.typecheck).toContain("tsc -p tsconfig.gui.json --noEmit")
    expect(pkg.scripts?.prepublishOnly).toContain("typecheck")
    expect(pkg.scripts?.prepublishOnly).toContain("lint:boundaries")
    expect(pkg.scripts?.prepublishOnly).toContain("build")
    expect(pkg.scripts?.prepublishOnly).toContain("test")
    expect(pkg.peerDependencies?.["@opentui/core"]).toBeUndefined()
    expect(pkg.peerDependencies?.["@opentui/solid"]).toBeUndefined()
    expect(pkg.devDependencies?.["@opentui/core"]).toBeUndefined()
    expect(pkg.devDependencies?.["@opentui/solid"]).toBeUndefined()
    expect(pkg.overrides).toBeUndefined()

    const tsconfig = JSON.parse(readFileSync(path.join(REPO_ROOT, "tsconfig.json"), "utf8")) as {
      compilerOptions?: { jsxImportSource?: string }
      include?: string[]
      exclude?: string[]
    }
    expect(tsconfig.compilerOptions?.jsxImportSource).toBeUndefined()
    expect(tsconfig.include).not.toContain("tui.tsx")
    expect(tsconfig.exclude).toContain("src/surfaces/gui.tsx")
    expect(tsconfig.exclude).toContain("src/surfaces/lib/gui")

    const depcruiseSrc = readFileSync(path.join(REPO_ROOT, ".dependency-cruiser.cjs"), "utf8")
    expect(depcruiseSrc).toContain("const ACTIVE_WAVE = 3;")
  })

  test("Gate #10: local-build.mjs completeness & stripped-PATH bun smoke checks", () => {
    // Gate #10: local-build completeness() rejects missing runtime entrypoints AND built snapshot is runnable via bun under stripped macOS GUI PATH
    const gate10Dir = mkdtempSync(path.join(tmpdir(), "hm-gate10-"))
    try {
      const brokenCheckout = path.join(gate10Dir, "broken-checkout")
      mkdirSync(path.join(brokenCheckout, "bin"), { recursive: true })
      mkdirSync(path.join(brokenCheckout, "src", "cli"), { recursive: true })
      writeFileSync(
        path.join(brokenCheckout, "package.json"),
        JSON.stringify({
          name: "hivemind-substrate",
          version: "0.2.0-test",
          bin: { hivemind: "bin/hivemind.mjs" },
          files: ["bin/hivemind.mjs", "src/cli/index.ts"],
        }),
        "utf8",
      )
      writeFileSync(path.join(brokenCheckout, "bin", "hivemind.mjs"), "// stub\n", "utf8")
      writeFileSync(path.join(brokenCheckout, "src", "cli", "index.ts"), "export const ok = true\n", "utf8")
      const brokenRes = Bun.spawnSync(
        ["node", path.join(REPO_ROOT, "scripts/local-build.mjs"), "build", "--checkout", brokenCheckout, "--root", path.join(gate10Dir, "broken-builds")],
        { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" },
      )
      expect(brokenRes.exitCode).toBe(2)
      expect(brokenRes.stderr.toString("utf8")).toContain("src/daemon/index.ts")

      const snapRoot = path.join(gate10Dir, "snapshots")
      const snapBuildRaw = execFileSync(
        "node",
        [path.join(REPO_ROOT, "scripts/local-build.mjs"), "build", "--checkout", REPO_ROOT, "--root", snapRoot],
        { cwd: REPO_ROOT, encoding: "utf8" },
      )
      const snapBuild = JSON.parse(snapBuildRaw) as { path: string }
      expect(existsSync(path.join(snapBuild.path, "bin/hivemind.mjs"))).toBe(true)
      expect(existsSync(path.join(snapBuild.path, "src/cli/index.ts"))).toBe(true)
      expect(existsSync(path.join(snapBuild.path, "src/daemon/index.ts"))).toBe(true)

      const strippedHome = path.join(gate10Dir, "stripped-home")
      const strippedHmHome = path.join(gate10Dir, "stripped-hm-home")
      mkdirSync(strippedHome, { recursive: true })
      const strippedEnv = { HOME: strippedHome, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }

      const binStatusRaw = execFileSync(
        process.execPath,
        ["run", path.join(snapBuild.path, "bin/hivemind.mjs"), "daemon", "status", "--home", strippedHmHome, "--json"],
        { cwd: gate10Dir, env: strippedEnv, encoding: "utf8" },
      )
      const binStatus = JSON.parse(binStatusRaw) as { ok: boolean; running: boolean }
      expect(binStatus.ok).toBe(true)
      expect(binStatus.running).toBe(false)

      const cliHelpOut = execFileSync(
        process.execPath,
        ["run", path.join(snapBuild.path, "src/cli/index.ts"), "--help"],
        { cwd: gate10Dir, env: strippedEnv, encoding: "utf8" },
      )
      expect(cliHelpOut).toContain("hivemind")

      // Hardened resolveBunBinaryForSmoke(): relative PATH rejection, X_OK check, shim argv[0] preservation, HIVEMIND_BUN_BIN & Bun process.execPath precedence
      if (process.platform !== "win32") {
        const smokeCheckout = path.join(gate10Dir, "mini-substrate")
        mkdirSync(path.join(smokeCheckout, "bin"), { recursive: true })
        mkdirSync(path.join(smokeCheckout, "src", "cli"), { recursive: true })
        mkdirSync(path.join(smokeCheckout, "src", "daemon"), { recursive: true })
        mkdirSync(path.join(smokeCheckout, "node_modules"), { recursive: true })
        writeFileSync(
          path.join(smokeCheckout, "package.json"),
          JSON.stringify({
            name: "hivemind-substrate",
            version: "0.2.0-smoke",
            files: ["bin/hivemind.mjs", "src/cli/index.ts", "src/daemon/index.ts"],
          }),
          "utf8",
        )
        writeFileSync(path.join(smokeCheckout, "bin", "hivemind.mjs"), "console.log('smoke-ok')\n", "utf8")
        writeFileSync(path.join(smokeCheckout, "src", "cli", "index.ts"), "export const ok = true\n", "utf8")
        writeFileSync(path.join(smokeCheckout, "src", "daemon", "index.ts"), "export const ok = true\n", "utf8")

        const realBun = process.execPath
        const nodeBin = Bun.which("node") ?? "node"
        const emptyHome = path.join(gate10Dir, "smoke-empty-home")
        mkdirSync(emptyHome, { recursive: true })

        // (a) Relative PATH "." & BUN_INSTALL "." traps + non-executable 0644 bun skipped; Volta-style shim symlink preserves argv[0] = "bun"
        const trapCwd = path.join(gate10Dir, "trap-cwd")
        const nonExecDir = path.join(gate10Dir, "non-exec-bin")
        const shimStore = path.join(gate10Dir, "volta-tools")
        const shimBinDir = path.join(gate10Dir, "volta-bin")
        const relMarker = path.join(gate10Dir, "rel-trap.hit")
        mkdirSync(path.join(trapCwd, "bin"), { recursive: true })
        mkdirSync(nonExecDir, { recursive: true })
        mkdirSync(shimStore, { recursive: true })
        mkdirSync(shimBinDir, { recursive: true })

        const relTrapBun = path.join(trapCwd, "bun")
        writeFileSync(relTrapBun, `#!/bin/sh\necho hit > ${JSON.stringify(relMarker)}\nexit 99\n`, "utf8")
        chmodSync(relTrapBun, 0o755)
        const relBunInstallTrap = path.join(trapCwd, "bin", "bun")
        writeFileSync(relBunInstallTrap, `#!/bin/sh\necho hit > ${JSON.stringify(relMarker)}\nexit 99\n`, "utf8")
        chmodSync(relBunInstallTrap, 0o755)

        const nonExecBun = path.join(nonExecDir, "bun")
        writeFileSync(nonExecBun, "#!/bin/sh\nexit 98\n", "utf8")
        chmodSync(nonExecBun, 0o644)

        const shimTarget = path.join(shimStore, "volta-shim")
        const shimArgv0Log = path.join(gate10Dir, "shim-argv0.txt")
        writeFileSync(
          shimTarget,
          `#!/bin/sh\nprintf '%s' "$(basename "$0")" > ${JSON.stringify(shimArgv0Log)}\n[ "$(basename "$0")" = "bun" ] || exit 42\nexec ${JSON.stringify(realBun)} "$@"\n`,
          "utf8",
        )
        chmodSync(shimTarget, 0o755)
        symlinkSync(shimTarget, path.join(shimBinDir, "bun"))

        const shimRun = Bun.spawnSync(
          [nodeBin, path.join(REPO_ROOT, "scripts/local-build.mjs"), "build", "--checkout", smokeCheckout, "--root", path.join(gate10Dir, "builds-shim")],
          {
            cwd: trapCwd,
            env: {
              HOME: emptyHome,
              BUN_INSTALL: ".",
              PATH: `.:${nonExecDir}:${shimBinDir}:/usr/bin:/bin`,
            },
            stdout: "pipe",
            stderr: "pipe",
          },
        )
        expect(shimRun.exitCode).toBe(0)
        expect(existsSync(relMarker)).toBe(false)
        expect(readFileSync(shimArgv0Log, "utf8")).toBe("bun")

        // (b) HIVEMIND_BUN_BIN takes precedence BEFORE PATH/trusted dirs
        const customBunDir = path.join(gate10Dir, "custom-bun")
        mkdirSync(customBunDir, { recursive: true })
        const customBunPath = path.join(customBunDir, "my-custom-bun")
        const customMarker = path.join(gate10Dir, "custom-bun.hit")
        writeFileSync(
          customBunPath,
          `#!/bin/sh\necho custom > ${JSON.stringify(customMarker)}\nexec ${JSON.stringify(realBun)} "$@"\n`,
          "utf8",
        )
        chmodSync(customBunPath, 0o755)

        const envBunRun = Bun.spawnSync(
          [nodeBin, path.join(REPO_ROOT, "scripts/local-build.mjs"), "build", "--checkout", smokeCheckout, "--root", path.join(gate10Dir, "builds-env")],
          {
            cwd: trapCwd,
            env: {
              HOME: emptyHome,
              HIVEMIND_BUN_BIN: customBunPath,
              PATH: `${nonExecDir}:/usr/bin:/bin`,
            },
            stdout: "pipe",
            stderr: "pipe",
          },
        )
        expect(envBunRun.exitCode).toBe(0)
        expect(existsSync(customMarker)).toBe(true)

        // (c) Running local-build.mjs under Bun uses process.execPath BEFORE scanning PATH (avoids trap bun on PATH)
        const trapPathDir = path.join(gate10Dir, "trap-path-bin")
        mkdirSync(trapPathDir, { recursive: true })
        const trapPathBun = path.join(trapPathDir, "bun")
        writeFileSync(trapPathBun, "#!/bin/sh\nexit 97\n", "utf8")
        chmodSync(trapPathBun, 0o755)

        const bunSelfRun = Bun.spawnSync(
          [realBun, path.join(REPO_ROOT, "scripts/local-build.mjs"), "build", "--checkout", smokeCheckout, "--root", path.join(gate10Dir, "builds-self")],
          {
            cwd: trapCwd,
            env: {
              HOME: emptyHome,
              PATH: `${trapPathDir}:/usr/bin:/bin`,
            },
            stdout: "pipe",
            stderr: "pipe",
          },
        )
        expect(bunSelfRun.exitCode).toBe(0)
      }
    } finally {
      rmSync(gate10Dir, { recursive: true, force: true })
    }
  }, 20_000)
})

export function collectTestSourceFiles(repoRoot: string): SourceFileSnapshot[] {
  const results: SourceFileSnapshot[] = []
  const testRoot = path.join(repoRoot, "test")
  if (!existsSync(testRoot)) return results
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
  walk(testRoot)
  return results.sort((a, b) => a.relPath.localeCompare(b.relPath))
}

export const SRC_DYNAMIC_IMPORT_ALLOWLIST: Readonly<Record<string, number>> = {
  // Justified optional native/WASM runtime loader (@huggingface/tokenizers, onnxruntime-node/web) from ~/.hivemind/runtime
  "src/daemon/lib/embedder.ts": 1,
}

export function checkTestDynamicImportBoundaries(
  files: readonly SourceFileSnapshot[],
  exemptMaxCounts: Readonly<Record<string, number>> = {},
): readonly BoundaryViolation[] {
  const violations: BoundaryViolation[] = []
  const observedCounts = new Map<string, number>()

  for (const file of files) {
    const relPath = normalizePosix(file.relPath)
    const scriptKind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    const sf = ts.createSourceFile(relPath, file.content, ts.ScriptTarget.Latest, true, scriptKind)
    const lineOf = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1

    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const arg = node.arguments[0]
        if (!arg || (!ts.isStringLiteral(arg) && !ts.isNoSubstitutionTemplateLiteral(arg))) {
          const count = (observedCounts.get(relPath) ?? 0) + 1
          observedCounts.set(relPath, count)
          const allowed = exemptMaxCounts[relPath] ?? 0
          if (count > allowed) {
            violations.push({
              rule: "test-non-literal-dynamic-import",
              file: relPath,
              line: lineOf(node),
              detail: `Non-literal dynamic import(${arg ? arg.getText(sf) : ""}) is forbidden because it bypasses .dependency-cruiser.cjs`,
            })
          }
        }
      }
      ts.forEachChild(node, visit)
    }

    visit(sf)
  }

  for (const [exemptFile, expectedMax] of Object.entries(exemptMaxCounts)) {
    const seen = observedCounts.get(exemptFile) ?? 0
    if (seen === 0 && expectedMax > 0) {
      violations.push({
        rule: "test-non-literal-dynamic-import",
        file: exemptFile,
        detail: `Stale dynamic-import allowlist entry for ${exemptFile} (0 occurrences observed)`,
      })
    }
  }

  return violations
}

describe("PLAN-E33-STAB-01 boundary hardening: ban non-literal dynamic import() in test/", () => {
  test("synthetic negative proof (RED): rejects import(pathToFileURL(...)), variable, and interpolated template dynamic imports while allowing static string literals", () => {
    const synthetic: SourceFileSnapshot[] = [
      {
        relPath: "test/bad-bypass.test.ts",
        content: [
          'const url = pathToFileURL("../src/surfaces/lib/gui/main-bridge.ts").href',
          "const a = await import(url)",
          'const b = await import(pathToFileURL("../src/core/lib/ids.ts").href)',
          'const c = await import(`../src/${mod}/index.ts`)',
          'const ok1 = await import("../src/core/index.ts")',
          "const ok2 = await import(`../src/store/index.ts`)",
          'type OkType = import("solid-js").JSX.Element',
        ].join("\n"),
      },
    ]

    const violations = checkTestDynamicImportBoundaries(synthetic)
    expect(violations.map((v) => `${v.file}:${v.line}`)).toEqual([
      "test/bad-bypass.test.ts:2",
      "test/bad-bypass.test.ts:3",
      "test/bad-bypass.test.ts:4",
    ])
    expect(violations.every((v) => v.rule === "test-non-literal-dynamic-import")).toBe(true)
  })

  test("live test/**/*.ts and src/** suites have zero unexempt non-literal dynamic import(...) calls", () => {
    const testFiles = collectTestSourceFiles(REPO_ROOT)
    expect(testFiles.length).toBeGreaterThan(0)
    expect(checkTestDynamicImportBoundaries(testFiles)).toEqual([])

    const srcFiles = collectActiveSourceFiles(REPO_ROOT)
    expect(srcFiles.length).toBeGreaterThan(0)
    expect(checkTestDynamicImportBoundaries(srcFiles, SRC_DYNAMIC_IMPORT_ALLOWLIST)).toEqual([])
  })

  test("Lens 2 M6 (RED -> GREEN): catches bun:sqlite in src/surfaces/gui-bridge.ts, bare Node builtins in GUI renderer, and non-literal import(x) in src/**", () => {
    const syntheticGui: SourceFileSnapshot[] = [
      {
        relPath: "src/surfaces/gui-bridge.ts",
        content: 'import { Database } from "bun:sqlite"\nexport const db = Database\n',
      },
      {
        relPath: "src/surfaces/lib/gui/trajectory-tab.tsx",
        content: 'import fs from "fs"\nimport cp from "child_process"\nexport const x = [fs, cp]\n',
      },
      {
        relPath: "src/surfaces/gui.tsx",
        content: 'import path from "path"\nexport const p = path\n',
      },
    ]
    const guiViolations = checkBoundaries(syntheticGui, { monolithAllowlist: {}, readonlyAllowlist: {} }).filter(
      (v) => v.rule === "gui-forbidden-import",
    )
    expect(guiViolations.some((v) => v.file === "src/surfaces/gui-bridge.ts" && v.detail.includes("bun:sqlite"))).toBe(true)
    expect(guiViolations.some((v) => v.file === "src/surfaces/lib/gui/trajectory-tab.tsx" && v.detail.includes('"fs"'))).toBe(true)
    expect(guiViolations.some((v) => v.file === "src/surfaces/lib/gui/trajectory-tab.tsx" && v.detail.includes('"child_process"'))).toBe(true)
    expect(guiViolations.some((v) => v.file === "src/surfaces/gui.tsx" && v.detail.includes('"path"'))).toBe(true)

    const syntheticSrcDyn: SourceFileSnapshot[] = [
      {
        relPath: "src/core/lib/bad-dyn.ts",
        content: 'export async function load(x: string) { return await import(x) }\n',
      },
      {
        relPath: "src/surfaces/lib/gui/bad-dyn.tsx",
        content: 'export async function load(mod: string) { return await import(`./${mod}.ts`) }\n',
      },
    ]
    const dynViolations = checkTestDynamicImportBoundaries(syntheticSrcDyn)
    expect(dynViolations.map((v) => `${v.file}:${v.line}`)).toEqual([
      "src/core/lib/bad-dyn.ts:1",
      "src/surfaces/lib/gui/bad-dyn.tsx:1",
    ])
  })
})

describe("E41-04 boundaries: zero eager/alwaysLoad in setup & MCP schemas while preserving CANONICAL_E4_SCHEMA_OBJECTS", () => {
  test("setup-readiness.ts, setup.ts, mcp-stdio.ts, and mcp-schemas.ts emit zero eager:true or antigravity/alwaysLoad flags", () => {
    const checkedFiles = [
      "src/daemon/lib/setup-readiness.ts",
      "src/core/lib/mcp-schemas.ts",
      "src/cli/lib/setup.ts",
      "src/cli/lib/mcp-stdio.ts",
    ]
    for (const rel of checkedFiles) {
      const content = readFileSync(path.join(REPO_ROOT, rel), "utf8")
      expect(content).not.toMatch(/antigravity\/alwaysLoad|\beagerOrient\b|\beager\s*:\s*true/)
    }
    expect(CANONICAL_E4_SCHEMA_OBJECTS).toHaveLength(25)
  })
})
