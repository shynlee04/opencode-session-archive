import type { AttributeInput, AttributeResult, ParsedPatchBlock, PatchUpdateChunk } from "./changes-types.ts"

export function applyEdit(content: string, oldString: string, newString: string, replaceAll: boolean): string | null {
  if (!oldString) return null
  if (!content.includes(oldString)) return null
  return replaceAll ? content.split(oldString).join(newString) : content.replace(oldString, newString)
}

function isPatchBoundary(trimmed: string): boolean {
  return (
    trimmed === "*** End Patch" ||
    trimmed.startsWith("*** Add File: ") ||
    trimmed.startsWith("*** Update File: ") ||
    trimmed.startsWith("*** Delete File: ")
  )
}

function parseUnifiedDiffBlocks(lines: readonly string[]): ParsedPatchBlock[] {
  const blocks: ParsedPatchBlock[] = []
  let i = 0
  while (i < lines.length) {
    const minus = lines[i] ?? ""
    const plus = lines[i + 1] ?? ""
    if (!minus.startsWith("--- ") || !plus.startsWith("+++ ")) {
      i++
      continue
    }
    const oldPath = minus.slice(4).trim().replace(/^a\//, "")
    const newPath = plus.slice(4).trim().replace(/^b\//, "")
    const op: "add" | "modify" | "delete" =
      oldPath === "/dev/null" ? "add" : newPath === "/dev/null" ? "delete" : "modify"
    const rawPath = op === "delete" ? oldPath : newPath
    i += 2

    const chunks: Array<{ oldLines: string[]; newLines: string[]; changeContext?: string; oldStartHint?: number }> = []
    const addedLines: string[] = []
    while (i < lines.length && !(lines[i]!.startsWith("--- ") && (lines[i + 1] ?? "").startsWith("+++ "))) {
      const line = lines[i]!
      const hunkHeader = line.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@(?:\s+.*)?$/)
      if (hunkHeader) {
        chunks.push({
          oldLines: [],
          newLines: [],
          oldStartHint: Math.max(0, Number.parseInt(hunkHeader[1]!, 10) - 1),
        })
        i++
        continue
      }
      if (line.startsWith("\\ No newline")) {
        i++
        continue
      }
      const chunk = chunks[chunks.length - 1]
      if (!chunk) {
        i++
        continue
      }
      if (line.startsWith("+")) {
        const text = line.slice(1)
        chunk.newLines.push(text)
        addedLines.push(text)
      } else if (line.startsWith("-")) {
        chunk.oldLines.push(line.slice(1))
      } else if (line.startsWith(" ")) {
        const text = line.slice(1)
        chunk.oldLines.push(text)
        chunk.newLines.push(text)
      }
      i++
    }
    const snippet = addedLines.join("\n").trim().slice(0, 200) || undefined
    blocks.push({
      rawPath,
      op,
      addedLines: op === "add" ? addedLines : undefined,
      chunks: op === "modify" ? chunks : undefined,
      newSnippet: snippet,
    })
  }
  return blocks
}

export function parsePatchBlocks(patchText: string): ParsedPatchBlock[] {
  const lines = patchText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l))

  const hasCodexMarkers = lines.some((l) => {
    const t = l.trim()
    return (
      t.startsWith("*** Add File: ") ||
      t.startsWith("*** Update File: ") ||
      t.startsWith("*** Delete File: ")
    )
  })
  if (!hasCodexMarkers) return parseUnifiedDiffBlocks(lines)

  const blocks: ParsedPatchBlock[] = []
  let i = 0
  while (i < lines.length) {
    const trimmed = lines[i]!.trim()
    if (trimmed === "*** End Patch") break

    if (trimmed.startsWith("*** Add File: ")) {
      const rawPath = trimmed.slice("*** Add File: ".length).trim()
      const addedLines: string[] = []
      i++
      while (i < lines.length && !isPatchBoundary(lines[i]!.trim())) {
        const line = lines[i]!
        if (line.startsWith("+")) addedLines.push(line.slice(1))
        i++
      }
      const snippet = addedLines.join("\n").trim().slice(0, 200) || undefined
      blocks.push({ rawPath, op: "add", addedLines, newSnippet: snippet })
      continue
    }

    if (trimmed.startsWith("*** Delete File: ")) {
      const rawPath = trimmed.slice("*** Delete File: ".length).trim()
      blocks.push({ rawPath, op: "delete" })
      i++
      continue
    }

    if (trimmed.startsWith("*** Update File: ")) {
      const rawPath = trimmed.slice("*** Update File: ".length).trim()
      i++
      let movePath: string | undefined
      if (lines[i]?.trim().startsWith("*** Move to: ")) {
        movePath = lines[i]!.trim().slice("*** Move to: ".length).trim() || undefined
        i++
      }
      const chunks: Array<{
        oldLines: string[]
        newLines: string[]
        changeContext?: string
        endOfFile?: boolean
        oldStartHint?: number
      }> = []
      const addedLines: string[] = []
      while (i < lines.length && !isPatchBoundary(lines[i]!.trim())) {
        const line = lines[i]!
        const trimEnd = line.trimEnd()
        if (trimEnd === "*** End of File") {
          const last = chunks[chunks.length - 1]
          if (last) last.endOfFile = true
          i++
          continue
        }
        const unifiedHeader = trimEnd.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@(?:\s+.*)?$/)
        if (unifiedHeader) {
          chunks.push({
            oldLines: [],
            newLines: [],
            oldStartHint: Math.max(0, Number.parseInt(unifiedHeader[1]!, 10) - 1),
          })
          i++
          continue
        }
        if (trimEnd === "@@" || trimEnd.startsWith("@@ ")) {
          chunks.push({
            oldLines: [],
            newLines: [],
            changeContext: trimEnd === "@@" ? undefined : trimEnd.slice(3).trim() || undefined,
          })
          i++
          continue
        }
        if (chunks.length === 0) chunks.push({ oldLines: [], newLines: [] })
        const chunk = chunks[chunks.length - 1]!
        if (line === "") {
          chunk.oldLines.push("")
          chunk.newLines.push("")
        } else if (line.startsWith(" ")) {
          const text = line.slice(1)
          chunk.oldLines.push(text)
          chunk.newLines.push(text)
        } else if (line.startsWith("-")) {
          chunk.oldLines.push(line.slice(1))
        } else if (line.startsWith("+")) {
          const text = line.slice(1)
          chunk.newLines.push(text)
          addedLines.push(text)
        }
        i++
      }
      const snippet = addedLines.join("\n").trim().slice(0, 200) || undefined
      blocks.push({ rawPath, movePath, op: "modify", chunks, newSnippet: snippet })
      continue
    }

    i++
  }
  return blocks
}

const lineMatchers: ReadonlyArray<(a: string, b: string) => boolean> = [
  (a, b) => a === b,
  (a, b) => a.trimEnd() === b.trimEnd(),
  (a, b) => a.trim() === b.trim(),
]

function matchesAt(
  lines: readonly string[],
  pattern: readonly string[],
  offset: number,
  cmp: (a: string, b: string) => boolean,
): boolean {
  if (offset < 0 || offset + pattern.length > lines.length) return false
  for (let i = 0; i < pattern.length; i++) {
    if (!cmp(lines[offset + i]!, pattern[i]!)) return false
  }
  return true
}

function seekLines(
  lines: readonly string[],
  pattern: readonly string[],
  start: number,
  eof = false,
  hint?: number,
): number {
  if (pattern.length === 0) return -1
  if (eof) {
    const offset = lines.length - pattern.length
    if (offset < start) return -1
    for (const cmp of lineMatchers) {
      if (matchesAt(lines, pattern, offset, cmp)) return offset
    }
    return -1
  }
  if (hint !== undefined && hint >= start) {
    for (const cmp of lineMatchers) {
      if (matchesAt(lines, pattern, hint, cmp)) return hint
    }
  }
  for (const cmp of lineMatchers) {
    for (let offset = start; offset <= lines.length - pattern.length; offset++) {
      if (matchesAt(lines, pattern, offset, cmp)) return offset
    }
  }
  return -1
}

export function applyPatchBlock(
  block: ParsedPatchBlock,
  priorContent: string | null,
): { readonly ok: true; readonly content: string | null } | { readonly ok: false } {
  if (block.op === "delete") return { ok: true, content: null }
  if (block.op === "add") {
    const joined = (block.addedLines ?? []).join("\n")
    const content = joined === "" || joined.endsWith("\n") ? joined : `${joined}\n`
    return { ok: true, content }
  }
  if (priorContent === null || !block.chunks || block.chunks.length === 0) {
    return { ok: false }
  }

  const hadCrlf = priorContent.includes("\r\n")
  const normalized = hadCrlf ? priorContent.replace(/\r\n/g, "\n") : priorContent
  const lines = normalized.length === 0 ? [] : normalized.split("\n")
  if (normalized.endsWith("\n")) lines.pop()

  const replacements: Array<readonly [start: number, remove: number, insert: readonly string[]]> = []
  let cursor = 0
  for (const chunk of block.chunks) {
    if (chunk.oldLines.length === 0 && chunk.newLines.length === 0) return { ok: false }
    if (chunk.changeContext) {
      const ctxIdx = seekLines(lines, [chunk.changeContext], cursor)
      if (ctxIdx === -1) return { ok: false }
      cursor = ctxIdx + 1
    }
    if (chunk.oldLines.length === 0) {
      replacements.push([lines.length, 0, chunk.newLines])
      continue
    }
    let oldLines = chunk.oldLines
    let newLines = chunk.newLines
    let found = seekLines(lines, oldLines, cursor, chunk.endOfFile, chunk.oldStartHint)
    if (found === -1 && oldLines[oldLines.length - 1] === "") {
      oldLines = oldLines.slice(0, -1)
      if (newLines[newLines.length - 1] === "") newLines = newLines.slice(0, -1)
      found = seekLines(lines, oldLines, cursor, chunk.endOfFile, chunk.oldStartHint)
    }
    if (found === -1) return { ok: false }
    replacements.push([found, oldLines.length, newLines])
    cursor = found + oldLines.length
  }

  replacements.sort((a, b) => a[0] - b[0])
  for (let idx = replacements.length - 1; idx >= 0; idx--) {
    const [start, remove, insert] = replacements[idx]!
    lines.splice(start, remove, ...insert)
  }

  const eol = hadCrlf ? "\r\n" : "\n"
  const joined = lines.join(eol)
  const content = joined.length > 0 ? `${joined}${eol}` : joined
  return { ok: true, content }
}

export function attribute(input: AttributeInput): AttributeResult {
  const {
    path,
    current,
    currentContent,
    baseline,
    runLedger,
    otherLedger,
    shellWrites,
    runStart,
    headCommitMs = 0,
    mtime,
    commitFiles,
  } = input

  // Ledger order is chronological and is the tie-break for tool calls that
  // share the same message timestamp.
  const rows = runLedger.filter((e) => e.path === path && e.scope !== "none")
  const latest = rows[rows.length - 1]
  let lastExactIdx = -1
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i]!.scope === "file") {
      lastExactIdx = i
      break
    }
  }

  if (commitFiles?.has(path)) {
    const expected = commitFiles.get(path) ?? null
    const matchingExact = [...rows].reverse().find((r) => r.scope === "file" && r.after === expected)
    if (matchingExact) {
      return {
        attribution: "agent_sealed",
        fresh: expected === current ? "fresh" : "stale",
        proof: {
          rule: "commit",
          current,
          expected,
          equal: expected === current,
          session: matchingExact.session,
          t: matchingExact.t,
          tool: matchingExact.tool,
          scope: "file",
        },
      }
    }

    const matchingFragment = rows
      .slice(lastExactIdx + 1)
      .reverse()
      .find(
        (r) =>
          r.scope === "fragment" &&
          typeof r.newSnippet === "string" &&
          r.newSnippet.length > 0 &&
          typeof currentContent === "string" &&
          currentContent.includes(r.newSnippet),
      )
    if (matchingFragment) {
      return {
        attribution: "agent_sealed",
        fresh: expected === current ? "fresh" : "stale",
        proof: {
          rule: "commit",
          current,
          expected,
          equal: expected === current,
          session: matchingFragment.session,
          t: matchingFragment.t,
          tool: matchingFragment.tool,
          scope: "fragment",
        },
      }
    }

    const commitShell = shellWrites.get(path)
    if (commitShell && (!commitShell.known || commitShell.after === expected)) {
      return {
        attribution: "agent_sealed",
        fresh: expected === current ? "fresh" : "stale",
        proof: {
          rule: "commit",
          current,
          expected,
          equal: expected === current,
          command: commitShell.command,
          t: commitShell.t,
        },
      }
    }

    if (latest) {
      return {
        attribution: "agent_then_changed",
        fresh: "stale",
        proof: {
          rule: "commit",
          current,
          expected: latest.scope === "file" ? latest.after : null,
          equal: false,
          session: latest.session,
          t: latest.t,
          tool: latest.tool,
          scope: latest.scope,
        },
      }
    }

    return {
      attribution: "owner_or_external",
      fresh: "stale",
      proof: {
        rule: "commit",
        current,
        expected: null,
        equal: false,
      },
    }
  }

  const exact = lastExactIdx >= 0 ? rows[lastExactIdx] : undefined
  if (exact) {
    if (latest && latest.scope === "fragment" && rows.length - 1 > lastExactIdx) {
      const snippetPresent =
        typeof latest.newSnippet === "string" &&
        latest.newSnippet.length > 0 &&
        typeof currentContent === "string" &&
        currentContent.includes(latest.newSnippet)
      return {
        attribution: snippetPresent ? "agent_fragment" : "agent_then_changed",
        fresh: snippetPresent ? "fresh" : "stale",
        proof: {
          rule: "ledger-fragment",
          current,
          expected: exact.after,
          equal: exact.after === current,
          session: latest.session,
          t: latest.t,
          tool: latest.tool,
          scope: "fragment",
        },
      }
    }
    const laterShell = shellWrites.get(path)
    if (exact.after !== current && laterShell && laterShell.t >= exact.t) {
      return {
        attribution: "agent_shell",
        fresh: "fresh",
        proof: {
          rule: "shell",
          current,
          expected: current,
          equal: true,
          session: exact.session,
          t: laterShell.t,
          command: laterShell.command,
        },
      }
    }
    return {
      attribution: exact.after === current ? "agent" : "agent_then_changed",
      fresh: exact.after === current ? "fresh" : "stale",
      proof: {
        rule: "ledger",
        current,
        expected: exact.after,
        equal: exact.after === current,
        session: exact.session,
        t: exact.t,
        tool: exact.tool,
        scope: "file",
      },
    }
  }
  if (latest) {
    const snippetPresent =
      typeof latest.newSnippet === "string" &&
      latest.newSnippet.length > 0 &&
      typeof currentContent === "string" &&
      currentContent.includes(latest.newSnippet)
    return {
      attribution: snippetPresent ? "agent_fragment" : "agent_then_changed",
      fresh: snippetPresent ? "fresh" : "stale",
      proof: {
        rule: "ledger-fragment",
        current,
        expected: null,
        equal: snippetPresent,
        session: latest.session,
        t: latest.t,
        tool: latest.tool,
        scope: "fragment",
      },
    }
  }

  const shell = shellWrites.get(path)
  if (shell && shell.t >= runStart) {
    if (!shell.known) {
      return {
        attribution: "agent_shell",
        fresh: "fresh",
        proof: { rule: "shell", current, expected: current, equal: true, command: shell.command, t: shell.t },
      }
    }
    const expected = shell.after ?? null
    return {
      attribution: "agent_shell",
      fresh: expected === current ? "fresh" : "stale",
      proof: { rule: "shell", current, expected, equal: expected === current, command: shell.command, t: shell.t },
    }
  }

  // Only attribute to `other_session` if the other session touched the file
  // after the base HEAD commit AND during/after `runStart` (or if it is newer than disk mtime).
  const effectiveBaselineMs = Math.max(runStart, headCommitMs)
  const other = otherLedger.find((e) => e.path === path && (effectiveBaselineMs === 0 || e.t >= effectiveBaselineMs))
  if (other) {
    return {
      attribution: "other_session",
      fresh: other.after === current ? "fresh" : "stale",
      proof: {
        rule: "other-session",
        current,
        expected: other.after,
        equal: other.after === current,
        session: other.session,
        t: other.t,
      },
    }
  }

  if (baseline.has(path)) {
    const expected = baseline.get(path) ?? null
    if (expected === current) {
      return {
        attribution: "pre_existing",
        fresh: "fresh",
        proof: { rule: "baseline", current, expected, equal: true, baseline: expected },
      }
    }
    if (effectiveBaselineMs > 0 && mtime > 0 && mtime < effectiveBaselineMs) {
      return {
        attribution: "pre_existing",
        fresh: "fresh",
        proof: { rule: "mtime", current, expected, equal: false, baseline: expected, t: mtime },
      }
    }
    return {
      attribution: "owner_or_external",
      fresh: "stale",
      proof: { rule: "baseline", current, expected, equal: false, baseline: expected },
    }
  }

  if (effectiveBaselineMs > 0 && mtime > 0 && mtime < effectiveBaselineMs) {
    return {
      attribution: "pre_existing",
      fresh: "fresh",
      proof: { rule: "mtime", current, expected: null, equal: false, t: mtime },
    }
  }

  if (mtime >= effectiveBaselineMs && mtime > 0) {
    return {
      attribution: "owner_or_external",
      fresh: "stale",
      proof: { rule: "mtime", current, expected: null, equal: false, t: mtime },
    }
  }

  return {
    attribution: "unknown",
    fresh: "stale",
    proof: { rule: "none", current, expected: null, equal: false, t: mtime },
  }
}
