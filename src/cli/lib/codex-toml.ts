import { ValidationError } from "../../core/index.ts"
import type { LaunchdLauncherInfo } from "./mcp-stdio.ts"

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function parseTomlHeaderSegments(rawHeader: string): string[] | null {
  const segments: string[] = []
  let i = 0
  const n = rawHeader.length
  while (i < n) {
    while (i < n && /\s/.test(rawHeader[i]!)) i += 1
    if (i >= n) break
    const ch = rawHeader[i]!
    if (ch === '"' || ch === "'") {
      const quote = ch
      i += 1
      let val = ""
      while (i < n && rawHeader[i] !== quote) {
        if (quote === '"' && rawHeader[i] === "\\" && i + 1 < n) {
          val += rawHeader[i + 1]!
          i += 2
          continue
        }
        val += rawHeader[i]!
        i += 1
      }
      if (i >= n || rawHeader[i] !== quote) return null
      i += 1
      segments.push(val)
    } else {
      let val = ""
      while (i < n && rawHeader[i] !== "." && !/\s/.test(rawHeader[i]!)) {
        val += rawHeader[i]!
        i += 1
      }
      if (!val) return null
      segments.push(val)
    }
    while (i < n && /\s/.test(rawHeader[i]!)) i += 1
    if (i < n) {
      if (rawHeader[i] !== ".") return null
      i += 1
    }
  }
  return segments.length > 0 ? segments : null
}

function formatTomlInlineKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key)
}

function formatInlineEnvTable(entries: Readonly<Record<string, string>>): string {
  const keys = Object.keys(entries)
  keys.sort((a, b) => (a === "PATH" ? -1 : b === "PATH" ? 1 : a.localeCompare(b)))
  const pairs = keys.map((k) => `${formatTomlInlineKey(k)} = ${JSON.stringify(entries[k]!)}`)
  return `{ ${pairs.join(", ")} }`
}

function countTomlLineBracketDelta(
  line: string,
  state: { inMultilineDouble: boolean; inMultilineSingle: boolean; bracketDepth: number },
  filePath: string,
  lineNum: number,
): { readonly stripped: string } {
  let stripped = ""
  let inDouble = false
  let inSingle = false

  for (let j = 0; j < line.length; j += 1) {
    const ch = line[j]!
    if (state.inMultilineDouble) {
      if (line.slice(j, j + 3) === '"""') {
        state.inMultilineDouble = false
        j += 2
      }
      continue
    }
    if (state.inMultilineSingle) {
      if (line.slice(j, j + 3) === "'''") {
        state.inMultilineSingle = false
        j += 2
      }
      continue
    }
    if (!inDouble && !inSingle) {
      if (line.slice(j, j + 3) === '"""') {
        state.inMultilineDouble = true
        j += 2
        continue
      }
      if (line.slice(j, j + 3) === "'''") {
        state.inMultilineSingle = true
        j += 2
        continue
      }
      if (ch === "#") break
      if (ch === '"') inDouble = true
      else if (ch === "'") inSingle = true
      else if (ch === "[") state.bracketDepth += 1
      else if (ch === "]") {
        if (state.bracketDepth === 0) {
          throw new ValidationError(`Unexpected ']' in ${filePath}:${lineNum}`, filePath)
        }
        state.bracketDepth -= 1
      }
      stripped += ch
    } else if (inDouble) {
      if (ch === "\\" && j + 1 < line.length) {
        stripped += ch + line[j + 1]!
        j += 1
        continue
      }
      if (ch === '"') {
        inDouble = false
      }
      stripped += ch
    } else if (inSingle) {
      if (ch === "'") inSingle = false
      stripped += ch
    }
  }

  if (inDouble || inSingle) {
    throw new ValidationError(`Malformed TOML string literal in ${filePath}:${lineNum}`, filePath)
  }
  return { stripped }
}

function parseTomlStrict(content: string, filePath: string, label: string): Record<string, unknown> {
  try {
    const parsed = Bun.TOML.parse(content) as unknown
    if (!isPlainObject(parsed)) {
      throw new ValidationError(`${label} TOML root must be a table in ${filePath}`, filePath)
    }
    return parsed
  } catch (err) {
    if (err instanceof ValidationError) throw err
    throw new ValidationError(
      `${label} TOML parse failed in ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
      filePath,
    )
  }
}

export function validateAndMergeCodexToml(raw: string | null, filePath: string, launcher: LaunchdLauncherInfo): string {
  const mergedEnv: Record<string, string> = { PATH: launcher.pathEnv }

  const buildDesiredLines = (): string[] => [
    "[mcp_servers.hivemind]",
    `command = ${JSON.stringify(launcher.bunBin)}`,
    `args = ["run", ${JSON.stringify(launcher.cliEntry)}, "mcp-stdio"]`,
    `env = ${formatInlineEnvTable(mergedEnv)}`,
  ]

  if (raw === null || raw.trim().length === 0) {
    const fresh = `${buildDesiredLines().join("\n")}\n`
    parseTomlStrict(fresh, filePath, "Merged Codex")
    return fresh
  }

  // Validate existing TOML fail-closed and preserve existing custom env keys from [mcp_servers.hivemind.env] or inline env
  const parsedExisting = parseTomlStrict(raw, filePath, "Existing Codex")
  const existingServers = parsedExisting.mcp_servers
  if (existingServers !== undefined && !isPlainObject(existingServers)) {
    throw new ValidationError(`Conflicting non-table mcp_servers assignment in ${filePath}`, filePath)
  }
  if (isPlainObject(existingServers)) {
    const existingHivemind = existingServers.hivemind
    if (existingHivemind !== undefined && !isPlainObject(existingHivemind)) {
      throw new ValidationError(`Conflicting non-table mcp_servers.hivemind assignment in ${filePath}`, filePath)
    }
    if (isPlainObject(existingHivemind) && isPlainObject(existingHivemind.env)) {
      for (const [k, v] of Object.entries(existingHivemind.env)) {
        if (k !== "PATH" && typeof v === "string") {
          mergedEnv[k] = v
        }
      }
    }
  }

  const lines = raw.split(/\r?\n/)
  const state = { inMultilineDouble: false, inMultilineSingle: false, bracketDepth: 0 }
  interface SectionSpan {
    readonly kind: "hivemind" | "hivemind_env" | "other"
    readonly start: number
    end: number
  }
  const sections: SectionSpan[] = []
  let hivemindHeaderCount = 0

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const lineStartBracketDepth = state.bracketDepth
    const { stripped } = countTomlLineBracketDelta(line, state, filePath, i + 1)
    if (state.inMultilineDouble || state.inMultilineSingle) continue
    const trimmed = stripped.trim()
    if (!trimmed) continue

    if (lineStartBracketDepth === 0 && trimmed.startsWith("[")) {
      if (!trimmed.endsWith("]") || state.bracketDepth > 0) {
        throw new ValidationError(`Malformed TOML section header in ${filePath}:${i + 1}`, filePath)
      }
      const isArrayTable = trimmed.startsWith("[[") && trimmed.endsWith("]]")
      const headerBody = (isArrayTable ? trimmed.slice(2, -2) : trimmed.slice(1, -1)).trim()
      const segments = parseTomlHeaderSegments(headerBody)
      if (!segments) {
        throw new ValidationError(`Invalid TOML section header in ${filePath}:${i + 1}`, filePath)
      }
      if (sections.length > 0) {
        sections[sections.length - 1]!.end = i
      }
      let kind: SectionSpan["kind"] = "other"
      if (!isArrayTable && segments.length === 2 && segments[0] === "mcp_servers" && segments[1] === "hivemind") {
        hivemindHeaderCount += 1
        if (hivemindHeaderCount > 1) {
          throw new ValidationError(`Duplicate [mcp_servers.hivemind] section in ${filePath}`, filePath)
        }
        kind = "hivemind"
      } else if (
        !isArrayTable &&
        segments.length === 3 &&
        segments[0] === "mcp_servers" &&
        segments[1] === "hivemind" &&
        segments[2] === "env"
      ) {
        kind = "hivemind_env"
      }
      sections.push({ kind, start: i, end: lines.length })
    } else if (lineStartBracketDepth === 0) {
      if (sections.length === 0 && /^mcp_servers(?:\.(?:hivemind|"hivemind"|'hivemind'))?\s*=/.test(trimmed)) {
        throw new ValidationError(`Conflicting non-table mcp_servers assignment in ${filePath}:${i + 1}`, filePath)
      }
      if (!trimmed.includes("=")) {
        throw new ValidationError(`Invalid TOML statement in ${filePath}:${i + 1}`, filePath)
      }
    }
  }

  if (state.inMultilineDouble || state.inMultilineSingle || state.bracketDepth > 0) {
    throw new ValidationError(`Unterminated TOML multiline string or array in ${filePath}`, filePath)
  }

  const desiredLines = buildDesiredLines()
  const hivemindSpan = sections.find((s) => s.kind === "hivemind")
  const envSpans = sections.filter((s) => s.kind === "hivemind_env")

  const stripEnvSpansFromLines = (inputLines: string[]): string[] => {
    if (envSpans.length === 0) return inputLines
    const skip = new Set<number>()
    for (const sp of envSpans) {
      for (let idx = sp.start; idx < sp.end; idx += 1) skip.add(idx)
    }
    return inputLines.filter((_l, idx) => !skip.has(idx))
  }

  let merged: string
  if (!hivemindSpan) {
    const cleaned = stripEnvSpansFromLines(lines).join("\n").trimEnd()
    merged = cleaned.length > 0 ? `${cleaned}\n\n${desiredLines.join("\n")}\n` : `${desiredLines.join("\n")}\n`
  } else {
    const existingBody = lines.slice(hivemindSpan.start + 1, hivemindSpan.end)
    const keptExtraLines: string[] = []
    const bodyState = { inMultilineDouble: false, inMultilineSingle: false, bracketDepth: 0 }
    let skippingMultiline = false

    for (let idx = 0; idx < existingBody.length; idx += 1) {
      const l = existingBody[idx]!
      const startDepth = bodyState.bracketDepth
      const { stripped } = countTomlLineBracketDelta(l, bodyState, filePath, hivemindSpan.start + idx + 2)
      if (skippingMultiline) {
        if (bodyState.bracketDepth === 0 && !bodyState.inMultilineDouble && !bodyState.inMultilineSingle) {
          skippingMultiline = false
        }
        continue
      }
      const t = stripped.trim()
      if (startDepth === 0 && /^(?:command|args|type|env(?:\.[A-Za-z0-9_."-]+)?)\s*=/.test(t)) {
        if (bodyState.bracketDepth > 0 || bodyState.inMultilineDouble || bodyState.inMultilineSingle) {
          skippingMultiline = true
        }
        continue
      }
      keptExtraLines.push(l)
    }

    const skip = new Set<number>()
    for (const sp of envSpans) {
      for (let idx = sp.start; idx < sp.end; idx += 1) skip.add(idx)
    }
    const rebuilt: string[] = []
    for (let idx = 0; idx < lines.length; idx += 1) {
      if (idx === hivemindSpan.start) {
        rebuilt.push(...desiredLines, ...keptExtraLines)
        idx = hivemindSpan.end - 1
        continue
      }
      if (skip.has(idx)) continue
      rebuilt.push(lines[idx]!)
    }
    const joined = rebuilt.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()
    merged = `${joined}\n`
  }

  // Fail-closed final parse validation BEFORE writing to disk
  parseTomlStrict(merged, filePath, "Merged Codex")
  return merged
}
