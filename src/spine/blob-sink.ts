import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import { sha256Hex } from "../archive/primitives.ts"
import type { BlobSink, HostMessageRow, HostSessionRow, SnapshotArtifactRow, SpillArtifactRow } from "../archive/types.ts"
import { hydrateMessageDataWithParts, type SessionPartRow } from "./source.ts"

const SPILL_PATH_REGEX = /full output saved to[:\s]+([^\s\]\n"']+)/i

const asObj = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

const asStr = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined)

const sha1hex = (text: string): string => createHash("sha1").update(text).digest("hex")

export function sha256hex(text: string | Uint8Array): string {
  return sha256Hex(text)
}

export const stripBlobPrefix = (ref: string): string => (ref.startsWith("blob:") ? ref.slice(5) : ref)

export const toBlobRef = (sha256: string): string => (sha256.startsWith("blob:") ? sha256 : `blob:${sha256}`)

export interface BlobWriteResult {
  readonly sha256: string
  readonly ref: string
  readonly relPath: string
  readonly written: boolean
}

export interface BlobFlushReport {
  readonly written: readonly string[]
  readonly unchanged: number
  readonly newFiles: number
}

export interface ContentAddressedBlobSink {
  readonly sink: BlobSink
  readonly sinkRaw: (text: string) => string
  readonly sinkBuffer: (buf: Buffer | Uint8Array) => string
  readonly flush: () => BlobFlushReport
  readonly read: (refOrSha: string) => string | null
  readonly pendingCount: () => number
}

export function writeBlobAtomic(archiveDir: string, content: string | Buffer | Uint8Array): BlobWriteResult {
  const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content)
  const sha = sha256hex(bytes)
  const relPath = path.join("blobs", `${sha}.txt`)
  const target = path.join(archiveDir, relPath)
  const existed = existsSync(target)

  if (existed && readFileSync(target).equals(bytes)) {
    return { sha256: sha, ref: `blob:${sha}`, relPath, written: false }
  }

  mkdirSync(path.dirname(target), { recursive: true })
  const tmp = `${target}.tmp.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}`
  try {
    writeFileSync(tmp, bytes)
    renameSync(tmp, target)
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      // best-effort temp cleanup
    }
    throw err
  }
  return { sha256: sha, ref: `blob:${sha}`, relPath, written: true }
}

export function readBlob(archiveDir: string, refOrSha: string): string | null {
  const raw = stripBlobPrefix(refOrSha)
  if (!/^[0-9a-f]{64}$/i.test(raw)) return null
  const sha = raw.toLowerCase()
  const target = path.join(archiveDir, "blobs", `${sha}.txt`)
  if (!existsSync(target)) return null
  return readFileSync(target, "utf8")
}

export function createDiskBlobSink(archiveDir: string): ContentAddressedBlobSink {
  const pending = new Map<string, Buffer>()

  const sinkBuffer = (buf: Buffer | Uint8Array): string => {
    const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
    const sha = sha256hex(bytes)
    if (!pending.has(sha)) pending.set(sha, bytes)
    return sha
  }
  const sinkRaw = (text: string): string => sinkBuffer(Buffer.from(text, "utf8"))
  const sink: BlobSink = (text) => `blob:${sinkRaw(text)}`

  const flush = (): BlobFlushReport => {
    const written: string[] = []
    let unchanged = 0
    let newFiles = 0
    for (const [sha, bytes] of pending) {
      const target = path.join(archiveDir, "blobs", `${sha}.txt`)
      const existedBefore = existsSync(target)
      const res = writeBlobAtomic(archiveDir, bytes)
      if (res.written) {
        written.push(res.relPath)
        if (!existedBefore) newFiles += 1
      } else {
        unchanged += 1
      }
    }
    pending.clear()
    return { written, unchanged, newFiles }
  }

  const read = (refOrSha: string): string | null => {
    const sha = stripBlobPrefix(refOrSha).toLowerCase()
    const buffered = pending.get(sha)
    if (buffered) return buffered.toString("utf8")
    return readBlob(archiveDir, sha)
  }

  return { sink, sinkRaw, sinkBuffer, flush, read, pendingCount: () => pending.size }
}

export function createMemoryBlobSink(): ContentAddressedBlobSink & { readonly blobs: Map<string, Buffer> } {
  const blobs = new Map<string, Buffer>()
  const sinkBuffer = (buf: Buffer | Uint8Array): string => {
    const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
    const sha = sha256hex(bytes)
    if (!blobs.has(sha)) blobs.set(sha, bytes)
    return sha
  }
  const sinkRaw = (text: string): string => sinkBuffer(Buffer.from(text, "utf8"))
  const sink: BlobSink = (text) => `blob:${sinkRaw(text)}`
  return {
    blobs,
    sink,
    sinkRaw,
    sinkBuffer,
    flush: () => ({ written: [], unchanged: blobs.size, newFiles: 0 }),
    read: (refOrSha) => {
      const buf = blobs.get(stripBlobPrefix(refOrSha).toLowerCase())
      return buf ? buf.toString("utf8") : null
    },
    pendingCount: () => blobs.size,
  }
}

export function resolveShadowRepoDir(snapshotRootDir: string, projectId: string, directory: string): string | null {
  const primary = path.join(snapshotRootDir, projectId, sha1hex(directory))
  if (existsSync(path.join(primary, "objects"))) return primary

  const legacy = path.join(snapshotRootDir, projectId)
  if (existsSync(path.join(legacy, "objects"))) return legacy

  if (existsSync(legacy) && statSync(legacy).isDirectory()) {
    for (const sub of readdirSync(legacy)) {
      const candidate = path.join(legacy, sub)
      if (existsSync(path.join(candidate, "objects"))) return candidate
    }
  }
  return null
}

export function batchExtractGitBlobs(
  shadowRepoDir: string,
  specs: readonly string[],
  sinkBuffer: (content: Buffer) => string,
): Map<string, { readonly gitBlobSha: string; readonly blobSha256: string; readonly byteLen: number }> {
  const result = new Map<string, { readonly gitBlobSha: string; readonly blobSha256: string; readonly byteLen: number }>()
  if (specs.length === 0) return result

  const uniqueSpecs = [...new Set(specs)]
  const proc = Bun.spawnSync(["git", `--git-dir=${shadowRepoDir}`, "cat-file", "--batch"], {
    stdin: Buffer.from(uniqueSpecs.join("\n") + "\n"),
  })
  if (proc.exitCode !== 0) return result

  const out = Buffer.from(proc.stdout)
  let offset = 0
  const sha256ByGitSha = new Map<string, string>()

  for (const spec of uniqueSpecs) {
    const nl = out.indexOf(0x0a, offset)
    if (nl === -1) break
    const header = out.subarray(offset, nl).toString("utf8")
    offset = nl + 1
    if (header.endsWith(" missing")) continue

    const parts = header.split(" ")
    const gitBlobSha = parts[0] ?? ""
    const size = Number.parseInt(parts[2] ?? "0", 10)
    const content = out.subarray(offset, offset + size)
    offset += size + 1

    let blobSha256 = sha256ByGitSha.get(gitBlobSha)
    if (!blobSha256) {
      blobSha256 = sinkBuffer(content)
      sha256ByGitSha.set(gitBlobSha, blobSha256)
    }
    result.set(spec, { gitBlobSha, blobSha256, byteLen: content.length })
  }

  return result
}

export function sinkShadowSnapshots(
  sessions: readonly HostSessionRow[],
  messagesBySession: ReadonlyMap<string, readonly HostMessageRow[]>,
  snapshotRootDir: string,
  sinkBuffer: (content: Buffer) => string,
  sourceOrigin: "host_db" | "wf_sub_r02_fixture" = "host_db",
): SnapshotArtifactRow[] {
  interface PendingSnapshotItem {
    readonly session_id: string
    readonly message_id: string
    readonly seq: number
    readonly path: string
    readonly start_tree_sha: string
    readonly end_tree_sha: string
    readonly start_spec: string
    readonly end_spec: string
  }

  const itemsByRepo = new Map<string, PendingSnapshotItem[]>()
  for (const session of sessions) {
    const shadowRepo = resolveShadowRepoDir(snapshotRootDir, session.project_id, session.directory)
    if (!shadowRepo) continue
    for (const msg of messagesBySession.get(session.id) ?? []) {
      if (msg.type !== "assistant") continue
      const snap = asObj(msg.data.snapshot)
      const startTree = asStr(snap.start)
      const endTree = asStr(snap.end)
      const files = asArr(snap.files)
      if (!startTree || !endTree || files.length === 0) continue

      let list = itemsByRepo.get(shadowRepo)
      if (!list) {
        list = []
        itemsByRepo.set(shadowRepo, list)
      }
      for (const rawFile of files) {
        const filePath = asStr(rawFile)
        if (!filePath) continue
        list.push({
          session_id: session.id,
          message_id: msg.id,
          seq: msg.seq,
          path: filePath,
          start_tree_sha: startTree,
          end_tree_sha: endTree,
          start_spec: `${startTree}:${filePath}`,
          end_spec: `${endTree}:${filePath}`,
        })
      }
    }
  }

  const artifacts: SnapshotArtifactRow[] = []
  for (const [shadowRepo, items] of itemsByRepo) {
    const allSpecs: string[] = []
    for (const item of items) allSpecs.push(item.start_spec, item.end_spec)
    const resolved = batchExtractGitBlobs(shadowRepo, allSpecs, sinkBuffer)
    for (const item of items) {
      const startBlob = resolved.get(item.start_spec)
      const endBlob = resolved.get(item.end_spec)
      if (!startBlob && !endBlob) continue
      artifacts.push({
        session_id: item.session_id,
        message_id: item.message_id,
        seq: item.seq,
        path: item.path,
        start_tree_sha: item.start_tree_sha,
        end_tree_sha: item.end_tree_sha,
        start_blob_sha: startBlob?.blobSha256 ?? null,
        end_blob_sha: endBlob?.blobSha256 ?? null,
        start_git_blob_sha: startBlob?.gitBlobSha ?? null,
        end_git_blob_sha: endBlob?.gitBlobSha ?? null,
        start_byte_len: startBlob?.byteLen ?? null,
        end_byte_len: endBlob?.byteLen ?? null,
        byte_len: endBlob?.byteLen ?? startBlob?.byteLen ?? 0,
        source_origin: sourceOrigin,
      })
    }
  }
  return artifacts
}

export function sinkExternalSpills(
  sessions: readonly HostSessionRow[],
  messagesBySession: ReadonlyMap<string, readonly HostMessageRow[]>,
  opencodeDataDir: string,
  sinkBuffer: (content: Buffer) => string,
  sourceOrigin: "host_db" | "wf_sub_r02_fixture" = "host_db",
  partsByMessage?: ReadonlyMap<string, readonly SessionPartRow[]>,
): SpillArtifactRow[] {
  const spills: SpillArtifactRow[] = []

  for (const session of sessions) {
    for (const msg of messagesBySession.get(session.id) ?? []) {
      if (msg.type !== "assistant") continue
      const msgParts = partsByMessage?.get(msg.id)
      const effectiveData =
        msgParts && msgParts.length > 0 ? asObj(hydrateMessageDataWithParts(msg.data, msgParts)) : msg.data
      for (const rawPart of asArr(effectiveData.content)) {
        const part = asObj(rawPart)
        if (part.type !== "tool") continue
        const callId = asStr(part.id) ?? ""
        const toolName = asStr(part.name) ?? "tool"
        const state = asObj(part.state)
        const meta = asObj(state.metadata)
        const inlineText = asArr(state.content)
          .flatMap((c) => {
            const obj = asObj(c)
            return typeof obj.text === "string" ? [obj.text] : []
          })
          .join("")

        const candidates: Array<{ path: string; kind: "tool-output" | "shell" }> = []
        const metaPath = asStr(meta.outputPath)
        if (metaPath) {
          candidates.push({ path: metaPath, kind: metaPath.includes("/shell/") ? "shell" : "tool-output" })
        }
        const regexMatch = inlineText.match(SPILL_PATH_REGEX)
        if (regexMatch?.[1]) {
          candidates.push({
            path: regexMatch[1],
            kind: regexMatch[1].includes("/shell/") ? "shell" : "tool-output",
          })
        }
        if (callId.length > 0) {
          const cleanId = callId.replace(/^tool_/, "")
          candidates.push(
            { path: path.join(opencodeDataDir, "tool-output", `tool_${cleanId}`), kind: "tool-output" },
            { path: path.join(opencodeDataDir, "tool-output", callId), kind: "tool-output" },
            { path: path.join(opencodeDataDir, `tool_${cleanId}`), kind: "tool-output" },
            { path: path.join(opencodeDataDir, callId), kind: "tool-output" },
            { path: path.join(opencodeDataDir, "shell", `${callId}.txt`), kind: "shell" },
            { path: path.join(opencodeDataDir, "shell", session.project_id, `${callId}.out`), kind: "shell" },
          )
        }

        for (const cand of candidates) {
          if (existsSync(cand.path) && statSync(cand.path).isFile()) {
            const bytes = readFileSync(cand.path)
            spills.push({
              session_id: session.id,
              call_id: callId || path.basename(cand.path),
              message_id: msg.id,
              seq: msg.seq,
              tool_name: toolName,
              spill_kind: cand.kind,
              spill_source: cand.path,
              inline_byte_len: Buffer.byteLength(inlineText, "utf8"),
              full_byte_len: bytes.length,
              blob_sha: sinkBuffer(bytes),
              source_origin: sourceOrigin,
            })
            break
          }
        }
      }
    }
  }
  return spills
}
