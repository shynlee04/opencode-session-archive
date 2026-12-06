import path from "node:path"
import { normalizeRepoPath } from "../../core/index.ts"
import { classifyChangeSector } from "./commit-batch.ts"

export const DEFAULT_BLOB_EXTRACTOR_VERSION = "e4-lexical-v1"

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

const SQL_KEYWORD_SKIP = new Set([
  "SELECT",
  "WHERE",
  "SET",
  "VALUES",
  "INTO",
  "FROM",
  "JOIN",
  "ON",
  "AS",
  "AND",
  "OR",
  "NOT",
  "NULL",
  "IF",
  "EXISTS",
  "TABLE",
  "DUAL",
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
  collectMatches(/\b(?:import|export)\s+(?:type\s+)?(?:[^"'`\r\n;]*?\s+from\s+)?["']([^"'\r\n]+)["']/g, content, importsSet)
  collectMatches(/\brequire\s*\(\s*["']([^"'\r\n]+)["']\s*\)/g, content, importsSet)
  collectMatches(/\bimport\s*\(\s*["']([^"'\r\n]+)["']\s*\)/g, content, importsSet)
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

function extractSqlAndTokens(content: string, exportsSet: Set<string>, contracts: Set<string>): void {
  const createRe = /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:VIRTUAL\s+)?(?:TABLE|VIEW|INDEX|TRIGGER|FUNCTION)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_."]+)/gi
  let m: RegExpExecArray | null
  while ((m = createRe.exec(content)) !== null) {
    const clean = m[1]!.replace(/["`]/g, "")
    if (clean) exportsSet.add(clean)
  }
  const tblRe = /\b(?:CREATE\s+(?:VIRTUAL\s+)?TABLE(?:\s+IF\s+NOT\s+EXISTS)?|FROM|JOIN|INTO|UPDATE)\s+([A-Za-z_][A-Za-z0-9_]*)/gi
  while ((m = tblRe.exec(content)) !== null) {
    const name = m[1]!
    if (!SQL_KEYWORD_SKIP.has(name.toUpperCase())) {
      contracts.add(`sql_table:${name.toLowerCase()}`)
    }
  }
}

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
  collectMatches(/\b(?:process|Bun|import\.meta)\.env\.([A-Z][A-Z0-9_]{1,64})\b/g, content, contracts, 1, (k) => `env:${k}`)
  collectMatches(/\b(?:os\.environ(?:\.get)?|os\.Getenv|env::var|System\.getenv)\s*[[(]\s*["']([A-Z][A-Z0-9_]{1,64})["']/g, content, contracts, 1, (k) => `env:${k}`)
  collectMatches(/\$\{\{\s*secrets\.([A-Z][A-Z0-9_]{1,64})\s*\}\}/g, content, contracts, 1, (k) => `env:${k}`)

  // SQL table refs embedded in any source language
  if (language === "sql" || /\b(?:CREATE\s+TABLE|SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET)\b/i.test(content)) {
    extractSqlAndTokens(content, language === "sql" ? exportsSet : new Set<string>(), contracts)
  }

  // Docker
  if (language === "docker") {
    collectMatches(/^\s*FROM\s+([^\s]+)/gim, content, contracts, 1, (img) => `docker_from:${img}`)
    collectMatches(/^\s*EXPOSE\s+(\d+)/gim, content, contracts, 1, (port) => `docker_expose:${port}`)
    collectMatches(/^\s*ENV\s+([A-Z][A-Z0-9_]*)/gim, content, contracts, 1, (k) => `env:${k}`)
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
    const jobsMatch = /^jobs:\s*\r?\n([\s\S]*?)(?=^\S|\Z)/m.exec(content)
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
    if (imp.startsWith(".") || imp.startsWith("src/") || imp.startsWith("packages/") || imp.startsWith("services/")) {
      targets.add(imp)
    }
  }
  collectMatches(/\b(?:describe|test|it)\s*\(\s*["'`]([^"'`\r\n]{2,100})["'`]/g, content, targets)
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
