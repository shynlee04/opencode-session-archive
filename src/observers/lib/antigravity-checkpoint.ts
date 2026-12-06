export interface DecodedCheckpointPayload {
  readonly summaryMd: string
  readonly touchedPaths: readonly string[]
  readonly decisions: readonly string[]
  readonly openBlockers: readonly string[]
  readonly decodeMode: "protobuf" | "utf8_summary_fallback" | "empty_fallback"
}

const SUMMARY_START_TAG = "<summary>"
const SUMMARY_END_TAG = "</summary>"
const MAX_SCAN_DEPTH = 4
const MAX_FIELDS_PER_MESSAGE = 512

function readVarint(bytes: Uint8Array, startOffset: number): { readonly value: number; readonly nextOffset: number } | null {
  let offset = startOffset
  let result = 0
  let shift = 0
  while (offset < bytes.length && shift <= 49) {
    const byte = bytes[offset]!
    offset += 1
    result += (byte & 0x7f) * 2 ** shift
    if ((byte & 0x80) === 0) {
      return { value: result, nextOffset: offset }
    }
    shift += 7
  }
  return null
}

function decodeUtf8Safe(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes)
  } catch {
    // intentional: fail-soft UTF-8 decode fallback for arbitrary binary payloads
    return ""
  }
}

function isMostlyPrintableText(text: string): boolean {
  if (text.length === 0) return false
  let controlCount = 0
  const sampleLen = Math.min(text.length, 512)
  for (let i = 0; i < sampleLen; i += 1) {
    const code = text.charCodeAt(i)
    if (code === 0xfffd || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)) {
      controlCount += 1
    }
  }
  return controlCount / sampleLen <= 0.15
}

function collectWireStrings(bytes: Uint8Array): string[] {
  const collected: string[] = []
  const queue: Array<{ readonly buf: Uint8Array; readonly depth: number }> = [{ buf: bytes, depth: 0 }]

  while (queue.length > 0) {
    const item = queue.shift()!
    const { buf, depth } = item
    let offset = 0
    let fields = 0

    while (offset < buf.length && fields < MAX_FIELDS_PER_MESSAGE) {
      fields += 1
      const tagRes = readVarint(buf, offset)
      if (!tagRes || tagRes.value <= 0) break
      const wireType = tagRes.value & 0x07
      offset = tagRes.nextOffset

      if (wireType === 0) {
        const val = readVarint(buf, offset)
        if (!val) break
        offset = val.nextOffset
      } else if (wireType === 1) {
        if (offset + 8 > buf.length) break
        offset += 8
      } else if (wireType === 2) {
        const lenRes = readVarint(buf, offset)
        if (!lenRes || lenRes.value < 0 || offset >= buf.length) break
        const payloadStart = lenRes.nextOffset
        const payloadEnd = payloadStart + lenRes.value
        if (payloadEnd > buf.length || payloadEnd < payloadStart) break

        const slice = buf.subarray(payloadStart, payloadEnd)
        if (slice.length > 0) {
          const text = decodeUtf8Safe(slice)
          if (text.includes(SUMMARY_START_TAG) || isMostlyPrintableText(text)) {
            collected.push(text)
          }
          if (depth < MAX_SCAN_DEPTH && slice.length >= 2) {
            queue.push({ buf: slice, depth: depth + 1 })
          }
        }
        offset = payloadEnd
      } else if (wireType === 5) {
        if (offset + 4 > buf.length) break
        offset += 4
      } else {
        break
      }
    }
  }

  return collected
}

function extractSummaryTagBlock(text: string): string | null {
  const start = text.indexOf(SUMMARY_START_TAG)
  if (start === -1) return null
  const bodyStart = start + SUMMARY_START_TAG.length
  const end = text.indexOf(SUMMARY_END_TAG, bodyStart)
  const raw = end === -1 ? text.slice(bodyStart) : text.slice(bodyStart, end)
  const cleaned = cleanCheckpointText(raw)
  return cleaned.length > 0 ? cleaned : null
}

function cleanCheckpointText(raw: string): string {
  return raw
    .replace(/\u0000/g, "")
    .replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(/\uFFFD+/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .trim()
}

function extractPathsFromSummary(summaryMd: string): string[] {
  const paths = new Set<string>()
  const re = /(?:^|[\s`"'(])((?:src|packages|test|scripts|\.planning|docs|app|lib|cmd)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+)(?=$|[\s`"'),:;])/g
  let match: RegExpExecArray | null
  while ((match = re.exec(summaryMd)) !== null) {
    const p = match[1]
    if (p) paths.add(p)
    if (paths.size >= 40) break
  }
  return [...paths]
}

function extractBulletSections(summaryMd: string): {
  readonly decisions: string[]
  readonly openBlockers: string[]
} {
  const decisions: string[] = []
  const openBlockers: string[] = []
  let mode: "decisions" | "blockers" | null = null

  for (const rawLine of summaryMd.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (/^(?:#{1,6}|\d+\.|\*\*).*(?:decision|key technical|settled)/i.test(line)) {
      mode = "decisions"
      continue
    }
    if (/^(?:#{1,6}|\d+\.|\*\*).*(?:blocker|pending|next step|open issue|todo)/i.test(line)) {
      mode = "blockers"
      continue
    }
    if (/^#{1,6}\s/.test(line) || /^\d+\.\s+\*\*/.test(line)) {
      mode = null
      continue
    }
    if (line.startsWith("- ") || line.startsWith("* ")) {
      const item = line.slice(2).trim()
      if (!item) continue
      if (mode === "decisions" && decisions.length < 10) decisions.push(item)
      else if (mode === "blockers" && openBlockers.length < 10) openBlockers.push(item)
    }
  }
  return { decisions, openBlockers }
}

function normalizeBytes(input: Uint8Array | ArrayBuffer | Buffer | string | null | undefined): Uint8Array {
  if (!input) return new Uint8Array(0)
  if (typeof input === "string") return new TextEncoder().encode(input)
  if (input instanceof Uint8Array) return input
  return new Uint8Array(input)
}

export function decodeCheckpointStepPayload(
  stepPayload: Uint8Array | ArrayBuffer | Buffer | string | null | undefined,
  metadata?: Uint8Array | ArrayBuffer | Buffer | string | null | undefined,
): DecodedCheckpointPayload {
  const bytes = normalizeBytes(stepPayload)
  const metaBytes = normalizeBytes(metadata)

  if (bytes.length === 0 && metaBytes.length === 0) {
    return { summaryMd: "", touchedPaths: [], decisions: [], openBlockers: [], decodeMode: "empty_fallback" }
  }

  let wireStrings: string[] = []
  try {
    wireStrings = collectWireStrings(bytes)
  } catch {
    // intentional: fail-soft protobuf wire parser falls back to raw UTF-8 scan
    wireStrings = []
  }

  // 1. Prefer an explicit <summary>...</summary> extracted cleanly from protobuf length-delimited field
  let bestProtobufSummary: string | null = null
  for (const s of wireStrings) {
    const tagged = extractSummaryTagBlock(s)
    if (tagged && (!bestProtobufSummary || tagged.length > bestProtobufSummary.length)) {
      bestProtobufSummary = tagged
    }
  }
  if (bestProtobufSummary) {
    const sections = extractBulletSections(bestProtobufSummary)
    return {
      summaryMd: bestProtobufSummary,
      touchedPaths: extractPathsFromSummary(bestProtobufSummary),
      decisions: sections.decisions,
      openBlockers: sections.openBlockers,
      decodeMode: "protobuf",
    }
  }

  // 2. Fallback: raw UTF-8 scan across entire step_payload for <summary>...</summary>
  const rawUtf8 = decodeUtf8Safe(bytes)
  const rawTagged = extractSummaryTagBlock(rawUtf8)
  if (rawTagged) {
    const sections = extractBulletSections(rawTagged)
    return {
      summaryMd: rawTagged,
      touchedPaths: extractPathsFromSummary(rawTagged),
      decisions: sections.decisions,
      openBlockers: sections.openBlockers,
      decodeMode: "utf8_summary_fallback",
    }
  }

  // 3. Fallback: longest printable wire string from protobuf or metadata
  const longestPrintable = [...wireStrings, ...collectWireStrings(metaBytes)]
    .map((s) => cleanCheckpointText(s))
    .filter((s) => s.length >= 16 && !/^[0-9a-f-]{32,}$/i.test(s))
    .sort((a, b) => b.length - a.length)[0]

  if (longestPrintable) {
    const sections = extractBulletSections(longestPrintable)
    return {
      summaryMd: longestPrintable,
      touchedPaths: extractPathsFromSummary(longestPrintable),
      decisions: sections.decisions,
      openBlockers: sections.openBlockers,
      decodeMode: "utf8_summary_fallback",
    }
  }

  // 4. Last-resort printable UTF-8 chunk scan so corrupted/truncated protobufs never throw
  const printableRuns = rawUtf8.match(/[A-Za-z0-9_.,:;!?'"`()[\]{}\/\-\s*#]{24,}/g) ?? []
  const bestRun = printableRuns
    .map((r) => cleanCheckpointText(r))
    .filter((r) => r.length >= 20)
    .sort((a, b) => b.length - a.length)[0]

  if (bestRun) {
    const sections = extractBulletSections(bestRun)
    return {
      summaryMd: bestRun,
      touchedPaths: extractPathsFromSummary(bestRun),
      decisions: sections.decisions,
      openBlockers: sections.openBlockers,
      decodeMode: "utf8_summary_fallback",
    }
  }

  return { summaryMd: "", touchedPaths: [], decisions: [], openBlockers: [], decodeMode: "empty_fallback" }
}
