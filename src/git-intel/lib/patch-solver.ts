export interface ParsedPatchBlock {
  readonly rawPath: string
  readonly movePath?: string
  readonly op: "add" | "modify" | "delete"
  readonly addedLines?: readonly string[]
  readonly chunks?: ReadonlyArray<{
    readonly oldLines: readonly string[]
    readonly newLines: readonly string[]
    readonly changeContext?: string
    readonly endOfFile?: boolean
    readonly oldStartHint?: number
  }>
  readonly newSnippet?: string
}

const isPatchBoundary = (t: string): boolean =>
  t === "*** End Patch" || t.startsWith("*** Add File: ") || t.startsWith("*** Update File: ") || t.startsWith("*** Delete File: ")

export function parsePatchBlocks(patchText: string): ParsedPatchBlock[] {
  const lines = patchText.replace(/\r\n/g, "\n").split("\n")
  const hasCodex = lines.some((l) => isPatchBoundary(l.trim()) && l.trim() !== "*** End Patch")
  if (!hasCodex) {
    const blocks: ParsedPatchBlock[] = []
    for (let i = 0; i < lines.length; ) {
      const minus = lines[i] ?? ""
      const plus = lines[i + 1] ?? ""
      if (!minus.startsWith("--- ") || !plus.startsWith("+++ ")) {
        i += 1
        continue
      }
      const oldP = minus.slice(4).trim().replace(/^a\//, "")
      const newP = plus.slice(4).trim().replace(/^b\//, "")
      const op: "add" | "modify" | "delete" = oldP === "/dev/null" ? "add" : newP === "/dev/null" ? "delete" : "modify"
      const rawPath = op === "delete" ? oldP : newP
      i += 2
      const chunks: Array<{ oldLines: string[]; newLines: string[]; oldStartHint?: number }> = []
      const addedLines: string[] = []
      while (i < lines.length && !(lines[i]!.startsWith("--- ") && (lines[i + 1] ?? "").startsWith("+++ "))) {
        const line = lines[i]!
        const hdr = /^@@\s+-(\d+)(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/.exec(line)
        if (hdr) {
          chunks.push({ oldLines: [], newLines: [], oldStartHint: Math.max(0, Number.parseInt(hdr[1]!, 10) - 1) })
        } else if (chunks.length > 0 && !line.startsWith("\\ No newline")) {
          const ch = chunks[chunks.length - 1]!
          if (line.startsWith("+")) {
            ch.newLines.push(line.slice(1))
            addedLines.push(line.slice(1))
          } else if (line.startsWith("-")) ch.oldLines.push(line.slice(1))
          else if (line.startsWith(" ")) {
            ch.oldLines.push(line.slice(1))
            ch.newLines.push(line.slice(1))
          }
        }
        i += 1
      }
      blocks.push({
        rawPath,
        op,
        addedLines: op === "add" ? addedLines : undefined,
        chunks: op === "modify" ? chunks : undefined,
        newSnippet: addedLines.join("\n").trim().slice(0, 200) || undefined,
      })
    }
    return blocks
  }

  const blocks: ParsedPatchBlock[] = []
  for (let i = 0; i < lines.length; ) {
    const trimmed = lines[i]!.trim()
    if (trimmed === "*** End Patch") break
    if (trimmed.startsWith("*** Add File: ")) {
      const rawPath = trimmed.slice(14).trim()
      const addedLines: string[] = []
      for (i += 1; i < lines.length && !isPatchBoundary(lines[i]!.trim()); i += 1) {
        if (lines[i]!.startsWith("+")) addedLines.push(lines[i]!.slice(1))
      }
      blocks.push({ rawPath, op: "add", addedLines, newSnippet: addedLines.join("\n").trim().slice(0, 200) || undefined })
      continue
    }
    if (trimmed.startsWith("*** Delete File: ")) {
      blocks.push({ rawPath: trimmed.slice(17).trim(), op: "delete" })
      i += 1
      continue
    }
    if (trimmed.startsWith("*** Update File: ")) {
      const rawPath = trimmed.slice(17).trim()
      i += 1
      let movePath: string | undefined
      if (lines[i]?.trim().startsWith("*** Move to: ")) {
        movePath = lines[i]!.trim().slice(13).trim() || undefined
        i += 1
      }
      const chunks: Array<{ oldLines: string[]; newLines: string[]; changeContext?: string; endOfFile?: boolean; oldStartHint?: number }> = []
      const addedLines: string[] = []
      for (; i < lines.length && !isPatchBoundary(lines[i]!.trim()); i += 1) {
        const line = lines[i]!
        const trimEnd = line.trimEnd()
        if (trimEnd === "*** End of File") {
          if (chunks.length > 0) chunks[chunks.length - 1]!.endOfFile = true
          continue
        }
        const hdr = /^@@\s+-(\d+)(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/.exec(trimEnd)
        if (hdr) {
          chunks.push({ oldLines: [], newLines: [], oldStartHint: Math.max(0, Number.parseInt(hdr[1]!, 10) - 1) })
          continue
        }
        if (trimEnd === "@@" || trimEnd.startsWith("@@ ")) {
          chunks.push({ oldLines: [], newLines: [], changeContext: trimEnd === "@@" ? undefined : trimEnd.slice(3).trim() || undefined })
          continue
        }
        if (chunks.length === 0) chunks.push({ oldLines: [], newLines: [] })
        const ch = chunks[chunks.length - 1]!
        if (line === "") { ch.oldLines.push(""); ch.newLines.push("") }
        else if (line.startsWith(" ")) { ch.oldLines.push(line.slice(1)); ch.newLines.push(line.slice(1)) }
        else if (line.startsWith("-")) ch.oldLines.push(line.slice(1))
        else if (line.startsWith("+")) { ch.newLines.push(line.slice(1)); addedLines.push(line.slice(1)) }
      }
      blocks.push({ rawPath, movePath, op: "modify", chunks, newSnippet: addedLines.join("\n").trim().slice(0, 200) || undefined })
      continue
    }
    i += 1
  }
  return blocks
}

const lineMatchers: ReadonlyArray<(a: string, b: string) => boolean> = [(a, b) => a === b, (a, b) => a.trimEnd() === b.trimEnd(), (a, b) => a.trim() === b.trim()]

function seekLines(lines: readonly string[], pattern: readonly string[], start: number, eof = false, hint?: number): number {
  if (pattern.length === 0) return -1
  const matchesAt = (offset: number, cmp: (a: string, b: string) => boolean) =>
    offset >= 0 && offset + pattern.length <= lines.length && pattern.every((p, idx) => cmp(lines[offset + idx]!, p))
  if (eof) {
    const off = lines.length - pattern.length
    return off >= start && lineMatchers.some((c) => matchesAt(off, c)) ? off : -1
  }
  if (hint !== undefined && hint >= start && lineMatchers.some((c) => matchesAt(hint, c))) return hint
  for (const cmp of lineMatchers) {
    for (let off = start; off <= lines.length - pattern.length; off += 1) if (matchesAt(off, cmp)) return off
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
    return { ok: true, content: joined === "" || joined.endsWith("\n") ? joined : `${joined}\n` }
  }
  if (priorContent === null || !block.chunks || block.chunks.length === 0) return { ok: false }
  const hadCrlf = priorContent.includes("\r\n")
  const normalized = hadCrlf ? priorContent.replace(/\r\n/g, "\n") : priorContent
  const lines = normalized.length === 0 ? [] : normalized.split("\n")
  if (normalized.endsWith("\n")) lines.pop()
  const replacements: Array<[number, number, readonly string[]]> = []
  let cursor = 0
  for (const ch of block.chunks) {
    if (ch.oldLines.length === 0 && ch.newLines.length === 0) return { ok: false }
    if (ch.changeContext) {
      const ctx = seekLines(lines, [ch.changeContext], cursor)
      if (ctx === -1) return { ok: false }
      cursor = ctx + 1
    }
    if (ch.oldLines.length === 0) {
      replacements.push([lines.length, 0, ch.newLines])
      continue
    }
    const found = seekLines(lines, ch.oldLines, cursor, ch.endOfFile, ch.oldStartHint)
    if (found === -1) return { ok: false }
    replacements.push([found, ch.oldLines.length, ch.newLines])
    cursor = found + ch.oldLines.length
  }
  replacements.sort((a, b) => a[0] - b[0])
  for (let i = replacements.length - 1; i >= 0; i -= 1) lines.splice(replacements[i]![0], replacements[i]![1], ...replacements[i]![2])
  const eol = hadCrlf ? "\r\n" : "\n"
  const joined = lines.join(eol)
  return { ok: true, content: joined.length > 0 ? `${joined}${eol}` : joined }
}
