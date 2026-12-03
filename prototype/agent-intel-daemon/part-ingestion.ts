// PROTOTYPE: evidential spike — not production code

import { Database } from "bun:sqlite"
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

export const DEFAULT_HOST_OPENCODE_DB = path.join(
  process.env.HOME ?? "",
  ".local/share/opencode/opencode.db",
)
export const TARGET_SAMPLE_MESSAGE_ID = "msg_23c839da9001xj2fYgwCYznv35"

export class SessionPartSchemaDriftError extends Error {
  readonly table: string
  readonly column?: string
  constructor(table: string, column?: string) {
    const detail = column
      ? `session-archive: host schema drift: ${table}.${column} missing`
      : `session-archive: host schema drift: ${table} table missing`
    super(detail)
    this.name = "SessionPartSchemaDriftError"
    this.table = table
    this.column = column
  }
}

export interface RawSessionPartRow {
  readonly message_id: string
  readonly session_id: string
  readonly ordinal: number
  readonly type: string
  readonly call_id: string | null
  readonly time_created: number
  readonly time_updated: number
  readonly data: string
}

export interface StewardBindingProjection {
  readonly kvKey: string
  readonly pluginId: string
  readonly scope: "bindings" | "root-bindings"
  readonly sessionID: string
  readonly childSessionID?: string
  readonly foreignSessionID?: string
  readonly harness?: string
  readonly turn?: number
  readonly phase?: string
}

export interface IngestionSummary {
  readonly sourcePath: string
  readonly sourceMode: "host-readonly" | "synthetic-readonly"
  readonly hostDbWrites: number
  readonly sessionsProjected: number
  readonly turnsProjected: number
  readonly itemsProjected: number
  readonly sampleMessageParts: number
  readonly sampleOrdinalsMonotonic: boolean
  readonly stewardBindingsDecoded: number
  readonly peerSessionsSampled: readonly string[]
}

const REQUIRED_COLUMNS: Record<string, readonly string[]> = {
  session_v2: ["id", "project_id", "parent_id", "title", "directory", "agent", "model", "idle_outcome", "time_created"],
  session_message: ["id", "session_id", "type", "seq", "time_created", "time_updated", "data"],
  session_part: ["message_id", "session_id", "ordinal", "type", "call_id", "time_created", "time_updated", "data"],
  kv: ["key", "value", "time_created", "time_updated"],
}

export function decodeUtf16BeHexPluginId(hexOrName: string): string {
  if (!/^[0-9a-fA-F]+$/.test(hexOrName) || hexOrName.length % 4 !== 0) {
    return hexOrName
  }
  let out = ""
  for (let i = 0; i < hexOrName.length; i += 4) {
    const code = Number.parseInt(hexOrName.slice(i, i + 4), 16)
    out += String.fromCharCode(code)
  }
  return out
}

export function encodeUtf16BeHexPluginId(name: string): string {
  let hex = ""
  for (let i = 0; i < name.length; i++) {
    hex += name.charCodeAt(i).toString(16).padStart(4, "0")
  }
  return hex
}

export function validateOpenCodeSchema(db: Database): void {
  const existingTables = new Set(
    (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
      (r) => r.name,
    ),
  )
  for (const [table, cols] of Object.entries(REQUIRED_COLUMNS)) {
    if (!existingTables.has(table)) {
      throw new SessionPartSchemaDriftError(table)
    }
    const pragmaRows = db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
    const colSet = new Set(pragmaRows.map((c) => c.name))
    for (const col of cols) {
      if (!colSet.has(col)) {
        throw new SessionPartSchemaDriftError(table, col)
      }
    }
  }
}

export function parseStewardBindingKv(key: string, valueJson: string): StewardBindingProjection | null {
  const match = key.match(/^plugin:([^:]+):(bindings|root-bindings)\/(.+)$/)
  if (!match) return null
  const pluginId = decodeUtf16BeHexPluginId(match[1])
  const scope = match[2] as "bindings" | "root-bindings"
  const keySessionID = match[3]
  try {
    const doc = JSON.parse(valueJson) as Record<string, unknown>
    const sessionID =
      typeof doc.childSessionID === "string"
        ? doc.childSessionID
        : typeof doc.sessionID === "string"
          ? doc.sessionID
          : keySessionID
    return {
      kvKey: key,
      pluginId,
      scope,
      sessionID,
      childSessionID: typeof doc.childSessionID === "string" ? doc.childSessionID : undefined,
      foreignSessionID: typeof doc.foreignSessionID === "string" ? doc.foreignSessionID : undefined,
      harness: typeof doc.harness === "string" ? doc.harness : undefined,
      turn: typeof doc.turn === "number" ? doc.turn : undefined,
      phase: typeof doc.phase === "string" ? doc.phase : undefined,
    }
  } catch {
    return null
  }
}

function summarizePart(part: RawSessionPartRow): { itemKind: string; toolName: string | null; status: string | null; summary: string } {
  try {
    const parsed = JSON.parse(part.data) as Record<string, unknown>
    const type = typeof parsed.type === "string" ? parsed.type : part.type
    if (type === "tool") {
      const toolName = typeof parsed.name === "string" ? parsed.name : "unknown_tool"
      const state = (parsed.state as Record<string, unknown> | undefined) ?? {}
      const status = typeof state.status === "string" ? state.status : parsed.executed ? "completed" : "pending"
      const native = parsed.native as Record<string, Record<string, unknown>> | undefined
      const nativeTitle = native
        ? Object.values(native).find((v) => typeof v?.title === "string")?.title
        : undefined
      const summary = typeof nativeTitle === "string" ? `${toolName}: ${nativeTitle}` : `${toolName} (${status})`
      return { itemKind: "tool", toolName, status, summary }
    }
    const text = typeof parsed.text === "string" ? parsed.text.replace(/\s+/g, " ").trim() : ""
    return {
      itemKind: type,
      toolName: null,
      status: null,
      summary: text.slice(0, 160) || `[${type}]`,
    }
  } catch {
    return { itemKind: part.type, toolName: null, status: null, summary: part.data.slice(0, 120) }
  }
}

function inferHarnessFromModel(modelJson: string | null, binding?: StewardBindingProjection): string {
  if (binding?.harness) return binding.harness
  if (modelJson) {
    try {
      const m = JSON.parse(modelJson) as { providerID?: string }
      if (m.providerID === "devin-native" || m.providerID === "devin") return "devin"
      if (m.providerID === "antigravity-native" || m.providerID === "antigravity") return "antigravity"
    } catch {
      // ignore invalid model JSON
    }
  }
  return "opencode"
}

export function initTrajectoryProjectionDb(dbPath: string): Database {
  const target = new Database(dbPath)
  target.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS trajectory_session (
      session_id TEXT PRIMARY KEY,
      parent_session_id TEXT,
      harness TEXT NOT NULL,
      foreign_session_id TEXT,
      model TEXT,
      directory TEXT,
      title TEXT,
      idle_outcome TEXT,
      binding_phase TEXT,
      binding_turn INTEGER,
      raw_ref_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS trajectory_turn (
      turn_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      raw_ref_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS trajectory_item (
      item_id TEXT PRIMARY KEY,
      turn_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      item_kind TEXT NOT NULL,
      tool_name TEXT,
      call_id TEXT,
      status TEXT,
      summary TEXT NOT NULL,
      raw_ref_json TEXT NOT NULL
    );
  `)
  return target
}

export function createSyntheticOpenCodeDb(dbPath: string, omitSessionPart = false): void {
  const db = new Database(dbPath)
  db.exec(`
    CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, sandboxes TEXT NOT NULL);
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT, slug TEXT NOT NULL,
      directory TEXT NOT NULL, title TEXT, version TEXT NOT NULL, model TEXT, agent TEXT,
      idle_outcome TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
  `)
  if (!omitSessionPart) {
    db.exec(`
      CREATE TABLE session_part (
        message_id TEXT NOT NULL, session_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
        type TEXT NOT NULL, call_id TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL,
        data TEXT NOT NULL, PRIMARY KEY(message_id, ordinal)
      );
    `)
  }
  const now = Date.now()
  db.query("INSERT INTO project VALUES (?, ?, ?, ?, ?)").run("proj_1", "/tmp/repo", now, now, "[]")
  db.query("INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    "ses_root_1", "proj_1", null, "root-slug", "/tmp/repo", "Primary task", "2.4.4",
    JSON.stringify({ id: "gpt-6.2-sol", providerID: "openai" }), "orchestrator", "succeeded", now, now,
  )
  db.query("INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    "ses_child_agy", "proj_1", "ses_root_1", "child-slug", "/tmp/repo", "Agy child", "2.4.4",
    JSON.stringify({ id: "gemini-4-neon", providerID: "antigravity" }), "executor", "succeeded", now + 1, now + 2,
  )
  db.query("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    TARGET_SAMPLE_MESSAGE_ID, "ses_child_agy", "assistant", 1, now + 1, now + 2, JSON.stringify({ role: "assistant", content: [] }),
  )
  db.query("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    "msg_peer_1", "ses_root_1", "assistant", 1, now, now + 1, JSON.stringify({ role: "assistant", content: [] }),
  )
  if (!omitSessionPart) {
    const insertPart = db.query("INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    for (let ord = 0; ord < 48; ord++) {
      const isTool = ord >= 3
      const payload = isTool
        ? JSON.stringify({ type: "tool", id: `call_${ord}`, name: ord % 2 === 0 ? "read" : "edit", executed: true, state: { status: "completed" } })
        : JSON.stringify({ type: ord === 2 ? "reasoning" : "text", text: `Synthetic part ${ord}` })
      insertPart.run(
        TARGET_SAMPLE_MESSAGE_ID, "ses_child_agy", ord, isTool ? "tool" : ord === 2 ? "reasoning" : "text",
        isTool ? `call_${ord}` : null, now + ord, now + ord, payload,
      )
    }
    insertPart.run("msg_peer_1", "ses_root_1", 0, "text", null, now, now, JSON.stringify({ type: "text", text: "Root plan" }))
  }
  const stewardKey = `plugin:${encodeUtf16BeHexPluginId("hivemind-steward-oc-devin")}:bindings/ses_child_agy`
  db.query("INSERT INTO kv VALUES (?, ?, ?, ?)").run(
    stewardKey,
    JSON.stringify({ version: 1, childSessionID: "ses_child_agy", foreignSessionID: "agy-conv-1", turn: 1, phase: "acknowledged" }),
    now,
    now,
  )
  db.close()
}

export function runPartIngestion(options?: { readonly sourceDbPath?: string; readonly useSynthetic?: boolean }): IngestionSummary {
  const tempDir = mkdtempSync(path.join(tmpdir(), "substrate-proto-ingest-"))
  try {
    const useHost =
      !options?.useSynthetic &&
      existsSync(options?.sourceDbPath ?? DEFAULT_HOST_OPENCODE_DB)
    const sourcePath = useHost
      ? (options?.sourceDbPath ?? DEFAULT_HOST_OPENCODE_DB)
      : path.join(tempDir, "synthetic-opencode.db")

    if (!useHost) {
      createSyntheticOpenCodeDb(sourcePath)
    }

    const beforeStat = statSync(sourcePath)
    const srcDb = new Database(sourcePath, { readonly: true })
    try {
      validateOpenCodeSchema(srcDb)
      const dataVersionBefore = (srcDb.query("PRAGMA data_version").get() as { data_version: number }).data_version

      const kvRows = srcDb
        .query("SELECT key, value FROM kv WHERE key LIKE 'plugin:%:bindings/%' OR key LIKE 'plugin:%:root-bindings/%' LIMIT 200")
        .all() as Array<{ key: string; value: string }>
      const bindingsBySession = new Map<string, StewardBindingProjection>()
      for (const row of kvRows) {
        const parsed = parseStewardBindingKv(row.key, row.value)
        if (parsed) bindingsBySession.set(parsed.sessionID, parsed)
      }

      const sampleParts = srcDb
        .query(
          "SELECT message_id, session_id, ordinal, type, call_id, time_created, time_updated, data FROM session_part WHERE message_id = ? ORDER BY ordinal ASC",
        )
        .all(TARGET_SAMPLE_MESSAGE_ID) as RawSessionPartRow[]

      const peerSessions = srcDb
        .query(
          `SELECT sp.session_id, count(*) as cnt
           FROM session_part sp
           GROUP BY sp.session_id
           ORDER BY cnt DESC
           LIMIT 3`,
        )
        .all() as Array<{ session_id: string; cnt: number }>

      const sessionIds = new Set<string>(peerSessions.map((r) => r.session_id))
      for (const p of sampleParts) sessionIds.add(p.session_id)

      const projDb = initTrajectoryProjectionDb(path.join(tempDir, "trajectory-proj.sqlite"))
      try {
        const insertSession = projDb.query(
          "INSERT OR REPLACE INTO trajectory_session VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        const insertTurn = projDb.query(
          "INSERT OR REPLACE INTO trajectory_turn VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        const insertItem = projDb.query(
          "INSERT OR REPLACE INTO trajectory_item VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )

        let sessionsProjected = 0
        let turnsProjected = 0
        let itemsProjected = 0

        const tx = projDb.transaction(() => {
          for (const sid of sessionIds) {
            const sRow = srcDb
              .query("SELECT id, parent_id, title, directory, model, idle_outcome FROM session_v2 WHERE id = ?")
              .get(sid) as
              | { id: string; parent_id: string | null; title: string | null; directory: string; model: string | null; idle_outcome: string | null }
              | null
            if (!sRow) continue
            const binding = bindingsBySession.get(sid)
            const harness = inferHarnessFromModel(sRow.model, binding)
            insertSession.run(
              sRow.id,
              sRow.parent_id,
              harness,
              binding?.foreignSessionID ?? null,
              sRow.model,
              sRow.directory,
              sRow.title,
              sRow.idle_outcome,
              binding?.phase ?? null,
              binding?.turn ?? null,
              JSON.stringify({ table: "session_v2", session_id: sRow.id, kv_key: binding?.kvKey ?? null }),
            )
            sessionsProjected++

            const msgs = srcDb
              .query("SELECT id, session_id, type, seq, time_created FROM session_message WHERE session_id = ? ORDER BY seq ASC LIMIT 10")
              .all(sid) as Array<{ id: string; session_id: string; type: string; seq: number; time_created: number }>
            for (const msg of msgs) {
              const turnId = `${sid}:${msg.id}`
              insertTurn.run(
                turnId,
                sid,
                msg.id,
                msg.seq,
                msg.type,
                msg.time_created,
                JSON.stringify({ session_id: sid, message_id: msg.id, seq: msg.seq }),
              )
              turnsProjected++

              const parts = srcDb
                .query(
                  "SELECT message_id, session_id, ordinal, type, call_id, time_created, time_updated, data FROM session_part WHERE message_id = ? ORDER BY ordinal ASC LIMIT 120",
                )
                .all(msg.id) as RawSessionPartRow[]
              for (const part of parts) {
                const s = summarizePart(part)
                insertItem.run(
                  `${msg.id}#${part.ordinal}`,
                  turnId,
                  sid,
                  msg.id,
                  part.ordinal,
                  s.itemKind,
                  s.toolName,
                  part.call_id,
                  s.status,
                  s.summary,
                  JSON.stringify({ session_id: sid, message_id: msg.id, ordinal: part.ordinal }),
                )
                itemsProjected++
              }
            }
          }
        })
        tx()

        let sampleOrdinalsMonotonic = true
        for (let i = 1; i < sampleParts.length; i++) {
          if (sampleParts[i].ordinal <= sampleParts[i - 1].ordinal) {
            sampleOrdinalsMonotonic = false
            break
          }
        }

        const dataVersionAfter = (srcDb.query("PRAGMA data_version").get() as { data_version: number }).data_version
        const afterStat = statSync(sourcePath)
        const hostDbWrites =
          dataVersionAfter !== dataVersionBefore ||
          (sourcePath !== path.join(tempDir, "synthetic-opencode.db") && afterStat.mtimeMs !== beforeStat.mtimeMs && afterStat.size !== beforeStat.size)
            ? 1
            : 0

        return {
          sourcePath,
          sourceMode: useHost ? "host-readonly" : "synthetic-readonly",
          hostDbWrites,
          sessionsProjected,
          turnsProjected,
          itemsProjected,
          sampleMessageParts: sampleParts.length,
          sampleOrdinalsMonotonic,
          stewardBindingsDecoded: bindingsBySession.size,
          peerSessionsSampled: [...sessionIds],
        }
      } finally {
        projDb.close()
      }
    } finally {
      srcDb.close()
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}
