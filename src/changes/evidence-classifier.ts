import path from "node:path"
import {
  type Attribution,
  type Change,
  type Kind,
  type Materiality,
  type RawChange,
  countBy,
  fullHash,
  shortHash,
} from "./changes-types.ts"

function globToRegExp(glob: string): RegExp {
  let out = "^"
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++
        if (glob[i + 1] === "/") {
          out += "(?:.*/)?"
          i++
        } else {
          out += ".*"
        }
      } else {
        out += "[^/]*"
      }
    } else if (c === "?") {
      out += "[^/]"
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&")
    }
  }
  return new RegExp(out + "$")
}

// Source code modules are never blocked as secrets even if named `credentials.ts`.
const SOURCE_MODULE_EXT_RE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs)$/i

const RULES: Array<{ kind: Kind; globs: string[] }> = [
  {
    kind: "secret",
    globs: [
      "**/.env",
      "**/.env.*",
      "**/*.pem",
      "**/*.key",
      "**/*.p12",
      "**/credentials",
      "**/credentials.json",
      "**/credentials.yml",
      "**/credentials.yaml",
      "**/credentials.toml",
      "**/credentials.ini",
      "**/credentials.env",
      "**/credentials.txt",
    ],
  },
  {
    kind: "ignore",
    globs: [".git/**", "**/.git/**", ".cache/**", "**/.cache/**", "tmp/**", "**/tmp/**", "**/*.log", "**/.DS_Store"],
  },
  {
    kind: "archive",
    globs: [
      ".session-archive/**",
      "**/.session-archive/**",
      ".opencode/compaction-history/**",
      "**/.opencode/compaction-history/**",
    ],
  },
  {
    kind: "generated",
    globs: [
      "dist/**",
      "**/dist/**",
      "build/**",
      "**/build/**",
      ".next/**",
      "**/.next/**",
      ".local-builds/**",
      "**/.local-builds/**",
      "coverage/**",
      "**/coverage/**",
      "**/*.snap",
      "**/*.min.js",
      "**/*.bundle.js",
    ],
  },
  {
    kind: "vendored",
    globs: ["node_modules/**", "**/node_modules/**", "vendor/**", "**/vendor/**", "third_party/**", "**/third_party/**"],
  },
  {
    kind: "config",
    globs: ["**/requirements*.txt", "**/CMakeLists.txt"],
  },
  {
    kind: "governance",
    globs: [
      "**/AGENTS.md",
      "GLOSSARY.md",
      "GLOSSARY-MAP.md",
      "PROJECT.md",
      "ROADMAP.md",
      "STATE.md",
      "STRUCTURE.md",
      "docs/agents/*.md",
      ".planning/**/SPEC.md",
      ".planning/**/SPEC-*.md",
      ".planning/**/PLAN.md",
      ".planning/**/PLAN-*.md",
      ".planning/**/ROADMAP.md",
      ".planning/**/STATE.md",
      ".planning/**/PROJECT.md",
      ".planning/**/GLOSSARY.md",
      ".planning/**/ADR-*.md",
      ".planning/**/adr-*.md",
      ".planning/**/tickets/*.md",
      ".planning/**/TICKET-INDEX.md",
      ".planning/architecture/*.md",
    ],
  },
  {
    kind: "docs",
    globs: [
      ".planning/**",
      "**/.planning/**",
      ".audit/**",
      "**/.audit/**",
      "docs/**",
      "**/docs/**",
      "**/*.md",
      "**/*.mdx",
      "**/*.txt",
      "**/*.rst",
      "**/*.adoc",
    ],
  },
  {
    kind: "test",
    globs: [
      "test/**",
      "tests/**",
      "**/__tests__/**",
      "**/*.test.*",
      "**/*.spec.*",
      "**/test_*.py",
      "**/*_test.go",
      "**/*_test.rs",
    ],
  },
  {
    kind: "config",
    globs: [
      "package.json",
      "**/package.json",
      "tsconfig*.json",
      "**/tsconfig*.json",
      "bunfig.toml",
      "**/*.config.*",
      ".github/**",
      "**/Dockerfile",
      "**/docker-compose*.yml",
      "**/*.lock",
      "**/package-lock.json",
      "**/pnpm-lock.yaml",
      ".gitignore",
      "**/.gitignore",
      ".gitattributes",
      "**/.gitattributes",
      ".editorconfig",
      "**/.editorconfig",
      ".npmrc",
      "**/.npmrc",
      ".nvmrc",
      ".prettierrc*",
      "**/.prettierrc*",
      ".prettierignore",
      ".eslintrc*",
      "biome.json*",
      "**/biome.json*",
      "opencode.json*",
      "**/opencode.json*",
      "**/Cargo.toml",
      "**/go.mod",
      "**/go.sum",
      "**/pyproject.toml",
      "Makefile",
      "justfile",
      "**/*.toml",
      "**/*.yaml",
      "**/*.yml",
    ],
  },
  {
    kind: "source",
    globs: [
      "src/**",
      "lib/**",
      "app/**",
      "pkg/**",
      "cmd/**",
      "bin/**",
      "scripts/**",
      "packages/*/src/**",
      "**/*.ts",
      "**/*.tsx",
      "**/*.js",
      "**/*.jsx",
      "**/*.mjs",
      "**/*.cjs",
      "**/*.py",
      "**/*.go",
      "**/*.rs",
      "**/*.java",
      "**/*.kt",
      "**/*.c",
      "**/*.cpp",
      "**/*.h",
      "**/*.hpp",
      "**/*.cs",
      "**/*.rb",
      "**/*.php",
      "**/*.swift",
      "**/*.scala",
      "**/*.sh",
      "**/*.bash",
      "**/*.zsh",
      "**/*.sql",
      "**/*.graphql",
      "**/*.proto",
      "**/*.vue",
      "**/*.svelte",
      "**/*.astro",
      "**/*.css",
      "**/*.scss",
      "**/*.html",
    ],
  },
]

const REGEX_CACHE = new Map<string, RegExp>()

function matches(glob: string, p: string): boolean {
  let re = REGEX_CACHE.get(glob)
  if (!re) {
    re = globToRegExp(glob)
    REGEX_CACHE.set(glob, re)
  }
  return re.test(p)
}

export function classify(p: string): Kind {
  const normalized = p
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^(?:\.worktrees?|worktrees?)\/[^/]+\//, "")
    .replace(/^@[^/]+\//, "")
  for (const rule of RULES) {
    if (rule.kind === "secret" && SOURCE_MODULE_EXT_RE.test(normalized)) continue
    for (const glob of rule.globs) {
      if (matches(glob, normalized)) return rule.kind
    }
  }
  return "unknown"
}

export function materiality(kind: Kind, attribution: Attribution, focus: boolean): Materiality {
  if (kind === "secret") return "blocked"
  if (kind === "ignore" || kind === "archive" || kind === "generated" || kind === "vendored") {
    return "noise"
  }
  if (attribution === "pre_existing" || attribution === "other_session" || attribution === "unknown") {
    return "context"
  }
  if (attribution === "owner_or_external") return "context"
  if (kind === "docs" && !focus) return "context"
  if (kind === "config" && !focus) return "context"
  return "material"
}

export function changeId(worktree: string, base: string, files: RawChange[]): string {
  // Noise must not participate in identity: persisting the archive itself, a
  // build output or a vendored dependency must never churn the change id.
  const identity = files.filter((f) => {
    const kind = classify(f.path)
    return kind !== "archive" && kind !== "generated" && kind !== "vendored" && kind !== "ignore"
  })
  const payload = [
    worktree,
    base,
    ...identity.map((f) => `${f.path}\u0000${f.after ?? "∅"}`).sort(),
  ].join("\n")
  return shortHash(fullHash(payload))
}

export function shouldPush(change: Change): boolean {
  return (
    change.counts.material > 0 ||
    (change.counts.byAttribution.agent_then_changed ?? 0) > 0 ||
    change.evidence.some((e) => e.outcome === "fail")
  )
}

export function renderSignal(change: Change): string | null {
  if (!shouldPush(change)) return null
  const kinds: Kind[] = ["source", "test", "governance", "config", "docs", "unknown"]
  const activeByKind = countBy(
    change.files
      .filter((f) => f.attribution !== "pre_existing" && f.materiality !== "noise" && f.materiality !== "blocked")
      .map((f) => f.kind),
  )
  const parts = kinds
    .filter((k) => (activeByKind[k] ?? 0) > 0)
    .map((k) => `${activeByKind[k]} ${k}`)

  const owner =
    (change.counts.byAttribution.owner_or_external ?? 0) +
    (change.counts.byAttribution.agent_then_changed ?? 0)
  const extras: string[] = []
  const agent =
    (change.counts.byAttribution.agent ?? 0) +
    (change.counts.byAttribution.agent_sealed ?? 0) +
    (change.counts.byAttribution.agent_shell ?? 0) +
    (change.counts.byAttribution.agent_fragment ?? 0)
  if (agent > 0) extras.push(`${agent} agent`)
  if (owner > 0) extras.push(`${owner} owner-touched`)
  const preExistingCount = change.counts.byAttribution.pre_existing ?? 0
  if (preExistingCount > 0) extras.push(`${preExistingCount} pre-existing`)
  if (change.evidence.length > 0) {
    const passed = change.evidence.filter((e) => e.outcome === "pass").length
    const failed = change.evidence.filter((e) => e.outcome === "fail").length
    const stale = change.evidence.filter((e) => e.fresh === "stale").length
    extras.push(`checks ${passed} pass/${failed} fail${stale > 0 ? ` (${stale} stale)` : ""}`)
  }
  if (change.counts.noise > 0) extras.push(`${change.counts.noise} generated ignored`)
  if (change.counts.blocked > 0) extras.push(`${change.counts.blocked} secret blocked`)

  const head = change.state === "committed" ? `commit ${change.id}` : `${change.state} ${change.id}`
  const call =
    change.state === "committed" && change.commit
      ? `trace({commit:"${change.commit.slice(0, 12)}"})`
      : `trace({change:"${change.id}"})`
  const body =
    parts.length > 0 && extras.length > 0
      ? `${parts.join(", ")}; ${extras.join(", ")}`
      : parts.length > 0
        ? parts.join(", ")
        : extras.join(", ")
  return `[substrate] ${head} (${change.worktree}): ${body}. ${call}`
}

const VERIFICATION_SEGMENT_RE =
  /\b((?:bun\s+(?:run\s+)?(?:test|typecheck|build|check)|npm\s+(?:run\s+)?(?:test|typecheck|build|check|lint)|pnpm\s+(?:run\s+)?(?:test|typecheck|build|check|lint)|yarn\s+(?:run\s+)?(?:test|typecheck|build|check|lint)|npx\s+(?:tsc|vitest|jest|playwright)|tsc\b|vitest\b|jest\b|pytest\b|cargo\s+(?:test|check|clippy|build)|go\s+(?:test|vet|build)|make\s+(?:test|check|build))[^;&|\n]*)/i

const VERIFICATION_CMD_RE =
  /(?:^|[;&|\n]\s*|\b(?:&&|\|\|)\s*)(?:(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*(?:cd\s+\S+\s*&&\s*)?)(?:bun\s+(?:run\s+)?(?:test|typecheck|build|check)|npm\s+(?:run\s+)?(?:test|typecheck|build|check|lint)|pnpm\s+(?:run\s+)?(?:test|typecheck|build|check|lint)|yarn\s+(?:run\s+)?(?:test|typecheck|build|check|lint)|npx\s+(?:tsc|vitest|jest|playwright)|tsc\b|vitest\b|jest\b|pytest\b|cargo\s+(?:test|check|clippy|build)|go\s+(?:test|vet|build)|make\s+(?:test|check|build))\b/i

function stripQuotedLiterals(command: string): string {
  return command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, '""')
}

export function isVerificationCommand(command: string): boolean {
  return VERIFICATION_CMD_RE.test(stripQuotedLiterals(command))
}

export function formatVerificationCommand(command: string, shellDir: string, root: string): string {
  const trimmed = command.replace(/\s+/g, " ").trim()
  const hasLeadingSetup =
    /^\s*(?:cd\s+|set\s+|[A-Za-z_][A-Za-z0-9_]*=)/.test(trimmed) || trimmed.includes("&&") || trimmed.includes(";")
  if (!hasLeadingSetup && trimmed.length <= 80) {
    return trimmed
  }
  const cleaned = trimmed.replace(/\s+\d*>&\d+/g, "")
  const segMatch = cleaned.match(VERIFICATION_SEGMENT_RE)
  const coreCmd = (segMatch?.[1] ?? cleaned).replace(/\s*>\s*\S+.*$/, "").trim()
  const relDir = path.relative(root, shellDir).split(path.sep).join("/")
  if (relDir && relDir !== "." && !relDir.startsWith("..") && !path.isAbsolute(relDir)) {
    const laneName = relDir.replace(/^\.worktree\//, "")
    return `[${laneName}] ${coreCmd}`.slice(0, 160)
  }
  return coreCmd.slice(0, 160)
}

export function parseCommandVerification(
  _command: string,
  state: Record<string, unknown>,
  outputText: string,
): { exit: number; outcome: "pass" | "fail" | "unknown"; summary: string } {
  const metadata =
    state.metadata !== null && typeof state.metadata === "object" && !Array.isArray(state.metadata)
      ? (state.metadata as Record<string, unknown>)
      : {}
  const rawExit =
    typeof metadata.exitCode === "number"
      ? metadata.exitCode
      : typeof metadata.exit === "number"
        ? metadata.exit
        : typeof state.exitCode === "number"
          ? state.exitCode
          : null

  const exitMatch =
    outputText.match(/Command exited with code\s+(-?\d+)/i) ??
    outputText.match(/\bexit(?:\s+code)?[:=\s]+(-?\d+)/i)
  const parsedExit = exitMatch ? Number.parseInt(exitMatch[1] ?? "0", 10) : null
  const hasFailSignal = /\b(?:FAIL|FAILED|ERR!|error\s+TS\d+|[1-9]\d*\s+fail(?:ed|ures?)?)\b/.test(outputText)
  const hasPassSignal = /\b(?:\d+\s+pass(?:ed)?|0\s+fail|All\s+tests\s+passed|OK)\b/i.test(outputText)

  const knownExit = rawExit ?? parsedExit
  const outcome: "pass" | "fail" | "unknown" =
    knownExit !== null
      ? knownExit !== 0 || hasFailSignal
        ? "fail"
        : "pass"
      : hasFailSignal
        ? "fail"
        : hasPassSignal
          ? "pass"
          : "unknown"
  const exit = knownExit !== null ? knownExit : outcome === "fail" ? 1 : outcome === "pass" ? 0 : -1

  const lines = outputText
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
  const summaryLine =
    lines.find((l) => /\b(?:\d+\s+pass|\d+\s+fail|error\s+TS|Ran\s+\d+\s+tests)/i.test(l)) ??
    lines[lines.length - 1] ??
    ""
  return { exit, outcome, summary: summaryLine.slice(0, 140) }
}
