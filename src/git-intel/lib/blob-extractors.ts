import path from "node:path"
import { normalizeRepoPath } from "../../core/index.ts"
import { classifyChangeSector } from "./commit-batch.ts"

export const DEFAULT_BLOB_EXTRACTOR_VERSION = "e4-lexical-v2"

export interface BlobExtractionOutput {
  readonly language: string
  readonly exports: readonly string[]
  readonly imports: readonly string[]
  readonly contractTokens: readonly string[]
  readonly testTargets: readonly string[]
  readonly locApprox: number
}

export interface BlobExtractor {
  readonly version: string
  canHandle(relPath: string): boolean
  extract(input: { readonly relPath: string; readonly content: string }): BlobExtractionOutput
}

const DOCKERFILE_RE = /(?:^|\/)Dockerfile(?:\.[^/]+)?$/i
const COMPOSE_RE = /(?:^|\/)docker-compose[^/]*\.ya?ml$/i
const WORKFLOW_RE = /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i
const NOISY_AGENTS_REF_RE = /(?:^|\/)\.agents(?:\/|$)/i
const NOISY_TEST_TOKEN_RE = /\bexpect\s*\(\s*received\s*\)|(?:^|\/)\.agents(?:\/|$)/i

const EXT_LANGUAGE: Readonly<Record<string, string>> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".pyi": "python",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".sql": "sql",
  ".yml": "yaml",
  ".yaml": "yaml",
  ".tf": "terraform",
  ".tfvars": "terraform",
  ".json": "json",
  ".toml": "toml",
  ".md": "markdown",
  ".mdx": "markdown",
}

const SQL_CODE_LANGUAGES = new Set([
  "sql",
  "typescript",
  "javascript",
  "python",
  "go",
  "rust",
  "java",
  "kotlin",
])

const SQL_KEYWORD_AND_STOPWORD_SKIP = new Set([
  "SELECT", "WHERE", "SET", "VALUES", "INTO", "FROM", "JOIN", "ON", "AS", "AND", "OR", "NOT",
  "NULL", "IF", "EXISTS", "TABLE", "DUAL", "TEMP", "TEMPORARY", "VIRTUAL", "INDEX", "VIEW",
  "TRIGGER", "PRAGMA", "BEGIN", "COMMIT", "ROLLBACK", "PRIMARY", "FOREIGN", "KEY", "UNIQUE",
  "CHECK", "DEFAULT", "ORDER", "GROUP", "HAVING", "LIMIT", "OFFSET", "UNION", "EXCEPT",
  "INTERSECT", "CASE", "WHEN", "THEN", "ELSE", "END", "TRUE", "FALSE", "TEXT", "BLOB",
  "INTEGER", "REAL", "NUMERIC", "VARCHAR", "CHAR", "BOOLEAN", "JSON", "DATE", "TIME",
  "TIMESTAMP", "A", "AN", "THE", "THIS", "THAT", "THESE", "THOSE", "ALL", "ANY", "EACH",
  "EVERY", "SOME", "OTHER", "FINISHED", "STEWARD", "CACHE", "MEMORY", "FILE", "FILES",
  "DISK", "ENV", "PROPS", "STATE", "DATA", "LOCAL", "REMOTE", "ACTIVE", "CURRENT",
  "EXISTING", "PREVIOUS", "NEXT", "NEW", "OLD", "FIRST", "LAST", "ONLY", "BOTH", "YOUR",
  "OUR", "THEIR", "ITS", "WITH", "WITHOUT", "ROW", "ROWS", "ITEM", "ITEMS", "VALUE",
  "STRING", "NUMBER", "OBJECT", "ARRAY", "MAP", "LIST", "RESULT", "ERROR", "UNKNOWN",
])

export function detectBlobLanguage(relPath: string): string {
  const norm = normalizeRepoPath(relPath)
  if (DOCKERFILE_RE.test(norm) || COMPOSE_RE.test(norm)) return "docker"
  const ext = path.posix.extname(norm).toLowerCase()
  return EXT_LANGUAGE[ext] ?? "unknown"
}

function collectMatches(re: RegExp, content: string, out: Set<string>, group = 1, transform?: (v: string) => string): void {
  let m: RegExpExecArray | null
  while ((m = re.exec(content)) !== null) {
    const raw = m[group]?.trim()
    if (!raw) continue
    const val = transform ? transform(raw) : raw
    if (val) out.add(val)
  }
}

function stripCodeCommentsForSqlScan(content: string, language: string): string {
  const out: string[] = []
  const len = content.length
  let i = 0
  const isSql = language === "sql"
  const isPy = language === "python"

  while (i < len) {
    const ch = content[i]!
    const next = content[i + 1] ?? ""

    const isRustLifetime = language === "rust" && ch === "'" && next !== "\\" && content[i + 2] !== "'"
    const isQuote =
      isSql || isPy ? ch === "'" || ch === '"' : (ch === '"' || ch === "'" || ch === "`") && !isRustLifetime
    if (isQuote) {
      const triple = isPy && next === ch && content[i + 2] === ch
      const delim = triple ? ch + ch + ch : ch
      const backslashEscapes = !isSql && !(language === "go" && ch === "`")
      out.push(delim)
      i += delim.length
      while (i < len) {
        const c = content[i]!
        if (backslashEscapes && c === "\\" && i + 1 < len) {
          out.push(c, content[i + 1]!)
          i += 2
          continue
        }
        if (triple ? content.startsWith(delim, i) : c === ch) {
          out.push(delim)
          i += delim.length
          if (isSql && content[i] === ch) {
            out.push(ch)
            i += 1
            continue
          }
          break
        }
        out.push(c)
        i += 1
      }
      continue
    }

    if (!isPy && ch === "/" && next === "*") {
      i += 2
      while (i < len && !(content[i] === "*" && content[i + 1] === "/")) i += 1
      if (i < len) i += 2
      out.push(" ")
      continue
    }
    if ((isSql && ch === "-" && next === "-") || (isPy && ch === "#") || (!isSql && !isPy && ch === "/" && next === "/")) {
      while (i < len && content[i] !== "\n" && content[i] !== "\r") i += 1
      out.push(" ")
      continue
    }
    out.push(ch)
    i += 1
  }
  return out.join("")
}

function isValidSqlTableIdentifier(name: string): boolean {
  if (!name || name.length < 2) return false
  if (SQL_KEYWORD_AND_STOPWORD_SKIP.has(name.toUpperCase())) return false
  if (/^\d/.test(name)) return false
  return true
}

function extractTsJs(content: string, exportsSet: Set<string>, importsSet: Set<string>): void {
  collectMatches(/\bexport\s+(?:declare\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|type|interface|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g, content, exportsSet)
  collectMatches(/\bexport\s+default\s+(?:async\s+)?(?:class|function)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g, content, exportsSet)
  let m: RegExpExecArray | null
  const bracedRe = /\bexport\s+(?:type\s+)?\{([^}]{1,400})\}/g
  while ((m = bracedRe.exec(content)) !== null) {
    for (const part of m[1]!.split(",")) {
      const alias = part.trim().split(/\s+as\s+/i).pop()?.trim()
      if (alias && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(alias)) exportsSet.add(alias)
    }
  }
  const addCleanImport = (imp: string) => (NOISY_AGENTS_REF_RE.test(imp) ? "" : imp)
  collectMatches(/\b(?:import|export)\s+(?:type\s+)?(?:[^"'`\r\n;]*?\s+from\s+)?["']([^"'\r\n]+)["']/g, content, importsSet, 1, addCleanImport)
  collectMatches(/\brequire\s*\(\s*["']([^"'\r\n]+)["']\s*\)/g, content, importsSet, 1, addCleanImport)
  collectMatches(/\bimport\s*\(\s*["']([^"'\r\n]+)["']\s*\)/g, content, importsSet, 1, addCleanImport)
}

function extractPython(content: string, exportsSet: Set<string>, importsSet: Set<string>): void {
  collectMatches(/^(?:async\s+)?def\s+([A-Za-z][A-Za-z0-9_]*)\s*\(/gm, content, exportsSet)
  collectMatches(/^class\s+([A-Za-z][A-Za-z0-9_]*)\b/gm, content, exportsSet)
  collectMatches(/^\s*from\s+([A-Za-z0-9_.]+)\s+import\b/gm, content, importsSet)
  const impRe = /^\s*import\s+([A-Za-z0-9_.,\s]+)/gm
  let m: RegExpExecArray | null
  while ((m = impRe.exec(content)) !== null) {
    for (const part of m[1]!.split(",")) {
      const mod = part.trim().split(/\s+as\s+/i)[0]?.trim()
      if (mod) importsSet.add(mod)
    }
  }
}

function extractGo(content: string, exportsSet: Set<string>, importsSet: Set<string>): void {
  collectMatches(/^func\s+(?:\([^)]+\)\s*)?([A-Z][A-Za-z0-9_]*)\s*\(/gm, content, exportsSet)
  collectMatches(/^type\s+([A-Z][A-Za-z0-9_]*)\b/gm, content, exportsSet)
  collectMatches(/^\s*import\s+(?:[A-Za-z_][A-Za-z0-9_]*\s+)?"([^"\r\n]+)"/gm, content, importsSet)
  const blockRe = /\bimport\s*\(([\s\S]*?)\)/g
  let m: RegExpExecArray | null
  while ((m = blockRe.exec(content)) !== null) {
    collectMatches(/"([^"\r\n]+)"/g, m[1]!, importsSet)
  }
}

function extractRust(content: string, exportsSet: Set<string>, importsSet: Set<string>): void {
  collectMatches(
    /\bpub(?:\([^)]*\))?\s+(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|trait|type|const|static|mod)\s+([A-Za-z_][A-Za-z0-9_]*)/g,
    content,
    exportsSet,
  )
  collectMatches(/^\s*(?:pub\s+)?use\s+([A-Za-z0-9_:]+)/gm, content, importsSet)
  collectMatches(/^\s*(?:pub\s+)?mod\s+([A-Za-z0-9_]+)\s*;/gm, content, importsSet)
}

function extractJvm(content: string, exportsSet: Set<string>, importsSet: Set<string>): void {
  collectMatches(
    /(?:^|\s)(?:public|open|data|sealed|abstract|final)?\s*(?:class|interface|enum|object|record)\s+([A-Za-z_][A-Za-z0-9_]*)/gm,
    content,
    exportsSet,
  )
  collectMatches(/^\s*(?:public\s+|suspend\s+)?fun\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm, content, exportsSet)
  collectMatches(/^\s*import\s+([A-Za-z0-9_.*]+)/gm, content, importsSet)
}

function extractSqlAndTokens(content: string, language: string, exportsSet: Set<string>, contracts: Set<string>): void {
  const cleaned = stripCodeCommentsForSqlScan(content, language)
  const createRe = /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+|VIRTUAL\s+)?(?:TABLE|VIEW|INDEX|TRIGGER|FUNCTION)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_."]+)/gi
  let m: RegExpExecArray | null
  while ((m = createRe.exec(cleaned)) !== null) {
    const clean = m[1]!.replace(/["`]/g, "")
    if (clean && language === "sql") exportsSet.add(clean)
  }

  const addTable = (rawName: string | undefined) => {
    const clean = (rawName ?? "").replace(/["`]/g, "").split(".").pop()?.trim() ?? ""
    if (isValidSqlTableIdentifier(clean)) {
      contracts.add(`sql_table:${clean.toLowerCase()}`)
    }
  }

  const patterns: readonly RegExp[] = [
    /\bCREATE\s+(?:TEMP(?:ORARY)?\s+|VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)(?:\.["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)?)/gi,
    /\bINSERT\s+(?:OR\s+(?:IGNORE|REPLACE|ABORT|FAIL|ROLLBACK)\s+)?INTO\s+((?:["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)(?:\.["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)?)/gi,
    /\bDELETE\s+FROM\s+((?:["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)(?:\.["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)?)/gi,
    /\bUPDATE\s+((?:["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)(?:\.["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)?)\s+SET\b/gi,
    /\bSELECT\s+[^;'"`]{1,220}?\s+FROM\s+((?:["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)(?:\.["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)?)/gi,
    /\b(?:(?:INNER|LEFT|RIGHT|FULL|CROSS)(?:\s+OUTER)?\s+)?JOIN\s+((?:["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)(?:\.["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)?)\s+(?:AS\s+[A-Za-z_][A-Za-z0-9_]*\s+)?(?:ON|USING)\b/gi,
    /\b(?:(?:INNER|LEFT|RIGHT|FULL|CROSS)(?:\s+OUTER)?\s+)?JOIN\s+((?:["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)(?:\.["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)?)\s+[A-Za-z_][A-Za-z0-9_]*\s+ON\b/gi,
  ]

  for (const re of patterns) {
    while ((m = re.exec(cleaned)) !== null) {
      addTable(m[1])
    }
  }
}

const UBIQUITOUS_OS_ENV_VARS = new Set(["HOME", "PATH", "TMPDIR", "USER", "PWD", "NODE_ENV", "CI", "SHELL", "LANG", "TERM"])
const toContractEnvToken = (k: string): string => (UBIQUITOUS_OS_ENV_VARS.has(k) || k.startsWith("XDG_") ? "" : `env:${k}`)

function extractInfraAndCrossCuttingTokens(relPath: string, content: string, language: string, contracts: Set<string>, exportsSet: Set<string>): void {
  // HTTP routes across TS/JS/Python/Go/Rust/Java
  collectMatches(/\b(?:app|router|fastify|hono)\.(?:get|post|put|patch|delete|all|route)\s*\(\s*["'`](\/[A-Za-z0-9_/:{}.-]*)["'`]/g, content, contracts, 1, (p) => `http_route:${p}`)
  collectMatches(/@(?:GetMapping|PostMapping|PutMapping|DeleteMapping|RequestMapping|app\.route)\s*\(\s*["'](\/[A-Za-z0-9_/:{}.-]*)["']/g, content, contracts, 1, (p) => `http_route:${p}`)
  collectMatches(/(?:ROUTE|ENDPOINT|PATH)\s*=\s*["'`](\/api\/[A-Za-z0-9_/:{}.-]+)["'`]/g, content, contracts, 1, (p) => `http_route:${p}`)

  // IPC / RPC channels
  collectMatches(/Ipc\.define\(\s*\{\s*id:\s*["']([A-Za-z0-9_.:-]+)["']/g, content, contracts, 1, (c) => `ipc_channel:${c}`)
  collectMatches(/\b(?:ipcMain\.handle|ipcRenderer\.invoke|ipcMain\.on)\s*\(\s*["']([A-Za-z0-9_.:-]+)["']/g, content, contracts, 1, (c) => `ipc_channel:${c}`)
  collectMatches(/CHANNEL\s*=\s*["']([A-Za-z0-9_.:-]+\.[A-Za-z0-9_.:-]+)["']/g, content, contracts, 1, (c) => `ipc_channel:${c}`)

  // Environment variable keys
  collectMatches(/\b(?:process|Bun|import\.meta)\.env\.([A-Z][A-Z0-9_]{1,64})\b/g, content, contracts, 1, toContractEnvToken)
  collectMatches(/\b(?:os\.environ(?:\.get)?|os\.Getenv|env::var|System\.getenv)\s*[[(]\s*["']([A-Z][A-Z0-9_]{1,64})["']/g, content, contracts, 1, toContractEnvToken)
  collectMatches(/\$\{\{\s*secrets\.([A-Z][A-Z0-9_]{1,64})\s*\}\}/g, content, contracts, 1, toContractEnvToken)

  // SQL table refs embedded strictly in SQL or supported source code languages (never markdown prose)
  if (
    SQL_CODE_LANGUAGES.has(language) &&
    (language === "sql" ||
      /\b(?:CREATE\s+(?:TEMP(?:ORARY)?\s+|VIRTUAL\s+)?TABLE|SELECT\s+[^;'"`]{1,220}?\s+FROM|INSERT\s+(?:OR\s+\w+\s+)?INTO|DELETE\s+FROM|UPDATE\s+(?:["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)(?:\.["`]?[A-Za-z_][A-Za-z0-9_]*["`]?)?\s+SET)\b/i.test(
        content,
      ))
  ) {
    extractSqlAndTokens(content, language, language === "sql" ? exportsSet : new Set<string>(), contracts)
  }

  // Docker
  if (language === "docker") {
    collectMatches(/^\s*FROM\s+([^\s]+)/gim, content, contracts, 1, (img) => `docker_from:${img}`)
    collectMatches(/^\s*EXPOSE\s+(\d+)/gim, content, contracts, 1, (port) => `docker_expose:${port}`)
    collectMatches(/^\s*ENV\s+([A-Z][A-Z0-9_]*)/gim, content, contracts, 1, toContractEnvToken)
  }

  // Terraform
  if (language === "terraform") {
    const tfRe = /^\s*(resource|data)\s+"([^"]+)"\s+"([^"]+)"/gm
    let m: RegExpExecArray | null
    while ((m = tfRe.exec(content)) !== null) {
      exportsSet.add(`${m[2]}.${m[3]}`)
      contracts.add(`tf_${m[1]}:${m[2]}.${m[3]}`)
    }
    collectMatches(/^\s*module\s+"([^"]+)"/gm, content, contracts, 1, (mod) => `tf_module:${mod}`)
  }

  // GitHub Workflows / YAML CI
  if (WORKFLOW_RE.test(relPath) || (language === "yaml" && /^\s*jobs:\s*$/m.test(content))) {
    const jobsMatch = /(?:^|\r?\n)jobs:[ \t]*\r?\n([\s\S]*?)(?=\r?\n\S|$)/.exec(content)
    if (jobsMatch) {
      collectMatches(/^ {2}([A-Za-z0-9_-]+):\s*$/gm, jobsMatch[1]!, contracts, 1, (job) => {
        exportsSet.add(job)
        return `ci_job:${job}`
      })
    }
  }
}

function extractTestTargets(relPath: string, content: string, importsSet: ReadonlySet<string>): string[] {
  if (classifyChangeSector(relPath) !== "test") return []
  const targets = new Set<string>()
  for (const imp of importsSet) {
    if (NOISY_AGENTS_REF_RE.test(imp)) continue
    if (imp.startsWith(".") || imp.startsWith("src/") || imp.startsWith("packages/") || imp.startsWith("services/")) {
      targets.add(imp)
    }
  }
  const cleanTestTitle = (val: string) => (NOISY_TEST_TOKEN_RE.test(val) ? "" : val)
  collectMatches(/\b(?:describe|test|it)\s*\(\s*["'`]([^"'`\r\n]{2,100})["'`]/g, content, targets, 1, cleanTestTitle)
  collectMatches(/^(?:async\s+)?def\s+(test_[A-Za-z0-9_]+)\s*\(/gm, content, targets)
  collectMatches(/^func\s+(Test[A-Za-z0-9_]+)\s*\(/gm, content, targets)
  return [...targets].slice(0, 50)
}

export function createLexicalBlobExtractor(version = DEFAULT_BLOB_EXTRACTOR_VERSION): BlobExtractor {
  return {
    version,
    canHandle(relPath: string): boolean {
      return detectBlobLanguage(relPath) !== "unknown"
    },
    extract({ relPath, content }): BlobExtractionOutput {
      const language = detectBlobLanguage(relPath)
      const exportsSet = new Set<string>()
      const importsSet = new Set<string>()
      const contractsSet = new Set<string>()

      if (language === "typescript" || language === "javascript") {
        extractTsJs(content, exportsSet, importsSet)
      } else if (language === "python") {
        extractPython(content, exportsSet, importsSet)
      } else if (language === "go") {
        extractGo(content, exportsSet, importsSet)
      } else if (language === "rust") {
        extractRust(content, exportsSet, importsSet)
      } else if (language === "java" || language === "kotlin") {
        extractJvm(content, exportsSet, importsSet)
      }

      extractInfraAndCrossCuttingTokens(relPath, content, language, contractsSet, exportsSet)
      const testTargets = extractTestTargets(relPath, content, importsSet)
      const locApprox = content.length === 0 ? 0 : content.replace(/\r?\n$/, "").split(/\r?\n/).length

      return {
        language,
        exports: [...exportsSet].slice(0, 200),
        imports: [...importsSet].slice(0, 200),
        contractTokens: [...contractsSet].slice(0, 100),
        testTargets,
        locApprox,
      }
    },
  }
}
