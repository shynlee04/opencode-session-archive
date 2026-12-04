import { describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { sqliteSource } from "../src/archive/index.ts"
import {
  addKv,
  addMessage,
  addProject,
  addSession,
  addSessionPart,
  addStewardKv,
  encodeUtf16BeHex,
  makeDbFile,
  makeTmpDir,
  PROJECT_ID,
} from "./helpers.ts"
import {
  decodeHostKvKey,
  decodeUtf16BeHex,
  hydrateMessageDataWithParts,
  listStewardKvRecords,
  parseStewardKvRow,
  SessionPartSchemaDriftError,
  type SessionPartRow,
} from "../src/spine/source.ts"

describe("sqliteSource", () => {
  test("reads project, sessions, children ordered by time_created and messages ordered by seq", () => {
    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db, PROJECT_ID, "/repo")
    addSession(db, { id: "ses_root", directory: "/repo" })
    addSession(db, { id: "ses_b", parent_id: "ses_root", time_created: 2000 })
    addSession(db, { id: "ses_a", parent_id: "ses_root", time_created: 1000 })
    addMessage(db, { id: "m2", session_id: "ses_root", type: "user", seq: 2, data: { text: "b" } })
    addMessage(db, { id: "m1", session_id: "ses_root", type: "user", seq: 1, data: { text: "a" } })
    db.close()

    const source = sqliteSource(dbPath)
    expect(source.project(PROJECT_ID)?.worktree).toBe("/repo")
    expect(source.project("nope")).toBeUndefined()
    expect(source.session("nope")).toBeUndefined()
    expect(source.session("ses_root")?.model?.providerID).toBe("openai")
    expect(source.children("ses_root").map((s) => s.id)).toEqual(["ses_a", "ses_b"])
    const messages = source.messages("ses_root")
    expect(messages.map((m) => m.id)).toEqual(["m1", "m2"])
    expect(messages[0].data).toEqual({ text: "a" })
    source.close()
  })

  test("throws a schema-drift error naming the first missing required column", () => {
    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    db.exec("ALTER TABLE session_v2 DROP COLUMN resume_attempts")
    db.close()
    expect(() => sqliteSource(dbPath)).toThrow("session-archive: host schema drift: session_v2.resume_attempts missing")
  })

  test("throws a schema-drift error when session_message loses a column", () => {
    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    db.exec("ALTER TABLE session_message DROP COLUMN data")
    db.close()
    expect(() => sqliteSource(dbPath)).toThrow("session-archive: host schema drift: session_message.data missing")
  })

  test("TWM-01: throws a schema-drift error when kv loses a required column", () => {
    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    db.exec("ALTER TABLE kv DROP COLUMN value")
    db.close()
    expect(() => sqliteSource(dbPath)).toThrow("session-archive: host schema drift: kv.value missing")
  })

  test("TWM-01: decodes UTF-16BE plugin:<hex>:bindings/<childSessionID>, delegate-mode/child/<id>, foreign-session-index, and context-prune keys via PK-bounded probes", () => {
    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db, PROJECT_ID, "/repo")
    addSession(db, { id: "ses_parent", directory: "/repo" })
    addSession(db, {
      id: "ses_child_agy",
      parent_id: "ses_parent",
      directory: "/repo",
      agent: "antigravity-native",
      model: { id: "gemini-3.1-pro", providerID: "antigravity-native" },
    })

    const pluginHex = encodeUtf16BeHex("hivemind-steward")
    addKv(db, {
      key: `plugin:${pluginHex}:bindings/ses_child_agy`,
      value: {
        foreignSessionID: "agy-foreign-001",
        harness: "antigravity",
        parentSessionID: "ses_parent",
        callID: "call_01",
        turn: 2,
        phase: "idle",
        foreignAck: { turn: 2, stopReason: "end_turn" },
        servingWitness: { model: "gemini-3.1-pro", observedAt: "2026-10-18T12:00:00Z" },
        consumedInputs: ["msg_1", "msg_2"],
      },
      time_created: 1100,
      time_updated: 2200,
    })
    addKv(db, {
      key: `plugin:${pluginHex}:foreign-session-index`,
      value: {
        "antigravity:agy-foreign-001": "ses_child_agy",
      },
      time_created: 1100,
      time_updated: 2200,
    })
    addKv(db, {
      key: "session:ses_parent:context-prune:ses_parent",
      value: {
        mode: "step-window",
        anchorMessageID: "msg_anchor_08",
        recordedAt: "2026-10-18T12:05:00Z",
      },
      time_created: 1200,
      time_updated: 2500,
    })
    db.close()

    expect(typeof decodeHostKvKey).toBe("function")
    expect(decodeHostKvKey(`plugin:${pluginHex}:bindings/ses_child_agy`)).toEqual({
      scope: "plugin:hivemind-steward",
      logicalKey: "bindings/ses_child_agy",
    })

    const source = sqliteSource(dbPath)
    expect(typeof source.kvState).toBe("function")
    const kv = source.kvState!(["ses_parent", "ses_child_agy"])
    expect(kv.bindings.length).toBe(1)
    expect(kv.bindings[0]?.child_session_id).toBe("ses_child_agy")
    expect(kv.bindings[0]?.foreign_session_id).toBe("agy-foreign-001")
    expect(kv.bindings[0]?.harness).toBe("antigravity")
    expect(kv.bindings[0]?.turn).toBe(2)
    expect(kv.bindings[0]?.serving_witness_model).toBe("gemini-3.1-pro")
    expect(kv.foreignIndex).toEqual([
      {
        harness: "antigravity",
        foreign_session_id: "agy-foreign-001",
        child_session_id: "ses_child_agy",
        raw_key: `plugin:${pluginHex}:foreign-session-index`,
      },
    ])
    expect(kv.contextPrunes.length).toBe(1)
    expect(kv.contextPrunes[0]?.session_id).toBe("ses_parent")
    expect(kv.contextPrunes[0]?.anchor_message_id).toBe("msg_anchor_08")

    // Watermark-filtered probe returns 0 rows when sinceTimeUpdated >= 2500
    const watermarked = source.kvState!(["ses_parent", "ses_child_agy"], 2500)
    expect(watermarked.bindings.length).toBe(0)
    expect(watermarked.contextPrunes.length).toBe(0)
    source.close()
  })

  test("CTL0-02: fixture DDL matches OpenCode v2.4.4 (37-col session_v2 + 8-col session_part + worktree/workspace/blob)", () => {
    const dir = makeTmpDir()
    const { db } = makeDbFile(dir)
    const sessionCols = db.query("PRAGMA table_info(session_v2)").all() as Array<{ name: string }>
    const partCols = db.query("PRAGMA table_info(session_part)").all() as Array<{ name: string }>
    const tables = new Set(
      (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
        (r) => r.name,
      ),
    )
    db.close()

    expect(sessionCols).toHaveLength(37)
    expect(sessionCols.some((c) => c.name === "time_busy")).toBe(true)
    expect(partCols.map((c) => c.name)).toEqual([
      "message_id",
      "session_id",
      "ordinal",
      "type",
      "call_id",
      "time_created",
      "time_updated",
      "data",
    ])
    for (const tbl of ["project", "session_v2", "session_message", "session_part", "kv", "worktree", "workspace", "blob"]) {
      expect(tables.has(tbl)).toBe(true)
    }
  })

  test("CTL0-02: throws typed SessionPartSchemaDriftError when session_part table or required column is missing", () => {
    const dir1 = makeTmpDir()
    const { db: db1, dbPath: dbPath1 } = makeDbFile(dir1)
    db1.exec("DROP TABLE session_part")
    db1.close()

    let err1: unknown = null
    try {
      sqliteSource(dbPath1)
    } catch (e) {
      err1 = e
    }
    expect(err1).toBeInstanceOf(SessionPartSchemaDriftError)
    expect((err1 as Error).message).toBe("session-archive: host schema drift: session_part table missing")

    const dir2 = makeTmpDir()
    const { db: db2, dbPath: dbPath2 } = makeDbFile(dir2)
    db2.exec("ALTER TABLE session_part DROP COLUMN call_id")
    db2.close()

    let err2: unknown = null
    try {
      sqliteSource(dbPath2)
    } catch (e) {
      err2 = e
    }
    expect(err2).toBeInstanceOf(SessionPartSchemaDriftError)
    expect((err2 as Error).message).toBe("session-archive: host schema drift: session_part.call_id missing")

    const dir3 = makeTmpDir()
    const { db: db3, dbPath: dbPath3 } = makeDbFile(dir3)
    db3.exec("ALTER TABLE session_v2 DROP COLUMN resume_attempts")
    db3.close()

    let err3: unknown = null
    try {
      sqliteSource(dbPath3)
    } catch (e) {
      err3 = e
    }
    expect(err3).toBeInstanceOf(SessionPartSchemaDriftError)
    expect((err3 as Error).message).toBe("session-archive: host schema drift: session_v2.resume_attempts missing")
  })

  test("CTL0-02: joins session_part ordered ascending by (session_id, message_id, ordinal) when data.content is empty or partial, preserving legacy inline rows", () => {
    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db, PROJECT_ID, "/repo")
    addSession(db, { id: "ses_v244", directory: "/repo" })

    // Message 1: v2.4.4 empty inline content; parts live exclusively in session_part (inserted out of order)
    addMessage(db, {
      id: "msg_parts_only",
      session_id: "ses_v244",
      type: "assistant",
      seq: 1,
      data: { agent: "build", content: [], time: { created: 1000, completed: 1200 } },
    })
    addSessionPart(db, {
      message_id: "msg_parts_only",
      session_id: "ses_v244",
      ordinal: 2,
      type: "tool",
      call_id: "call_edit_2",
      data: {
        type: "tool",
        id: "call_edit_2",
        name: "edit",
        state: { status: "completed", input: { filePath: "src/a.ts" }, content: [{ type: "text", text: "ok" }] },
      },
    })
    addSessionPart(db, {
      message_id: "msg_parts_only",
      session_id: "ses_v244",
      ordinal: 0,
      type: "reasoning",
      data: { type: "reasoning", text: "Plan step 0" },
    })
    addSessionPart(db, {
      message_id: "msg_parts_only",
      session_id: "ses_v244",
      ordinal: 1,
      type: "text",
      data: { type: "text", text: "Step 1 narration" },
    })

    // Message 2: partial inline content + session_part rows (merges without duplicating call_id)
    addMessage(db, {
      id: "msg_partial",
      session_id: "ses_v244",
      type: "assistant",
      seq: 2,
      data: {
        agent: "build",
        content: [
          { type: "tool", id: "call_dup", name: "read", state: { status: "completed", input: { filePath: "src/dup.ts" }, content: [] } },
          { type: "text", text: "Trailing inline summary" },
        ],
      },
    })
    addSessionPart(db, {
      message_id: "msg_partial",
      session_id: "ses_v244",
      ordinal: 0,
      type: "tool",
      call_id: "call_dup",
      data: { type: "tool", id: "call_dup", name: "read", state: { status: "completed", input: { filePath: "src/dup.ts" }, content: [{ type: "text", text: "from part" }] } },
    })

    // Message 3: legacy inline-only message (zero session_part rows)
    addMessage(db, {
      id: "msg_legacy_inline",
      session_id: "ses_v244",
      type: "assistant",
      seq: 3,
      data: { agent: "build", content: [{ type: "text", text: "Legacy inline text" }] },
    })
    db.close()

    const probeBefore = new Database(dbPath, { readonly: true })
    const dvBefore = (probeBefore.query("PRAGMA data_version").get() as { data_version: number }).data_version
    probeBefore.close()

    const source = sqliteSource(dbPath)
    const msgs = source.messages("ses_v244")
    expect(msgs.map((m) => m.id)).toEqual(["msg_parts_only", "msg_partial", "msg_legacy_inline"])

    const c1 = (msgs[0]!.data as { content: Array<Record<string, unknown>> }).content
    expect(c1).toHaveLength(3)
    expect(c1.map((p) => p.type)).toEqual(["reasoning", "text", "tool"])
    expect(c1[0]!.text).toBe("Plan step 0")
    expect(c1[1]!.text).toBe("Step 1 narration")
    expect(c1[2]!.id).toBe("call_edit_2")

    const c2 = (msgs[1]!.data as { content: Array<Record<string, unknown>> }).content
    expect(c2).toHaveLength(2)
    expect(c2[0]!.id).toBe("call_dup")
    expect((c2[0]!.state as { content: Array<{ text: string }> }).content[0]!.text).toBe("from part")
    expect(c2[1]!.text).toBe("Trailing inline summary")

    const c3 = (msgs[2]!.data as { content: Array<Record<string, unknown>> }).content
    expect(c3).toEqual([{ type: "text", text: "Legacy inline text" }])

    // Empty messageIDs filter returns [] immediately rather than returning all session parts
    expect(source.parts!("ses_v244", [])).toEqual([])

    source.close()

    const probeAfter = new Database(dbPath, { readonly: true })
    const dvAfter = (probeAfter.query("PRAGMA data_version").get() as { data_version: number }).data_version
    probeAfter.close()
    expect(dvAfter).toBe(dvBefore)
  })

  test("CTL0-02: decodes Steward UTF-16BE kv families (bindings, root-bindings, delegate-mode, catalog-evidence, auth-state) via exact PK lookup & safe listing, failing closed on corrupt rows", () => {
    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db, PROJECT_ID, "/repo")
    addSession(db, { id: "ses_root_steward", directory: "/repo" })
    addSession(db, {
      id: "ses_child_devin",
      parent_id: "ses_root_steward",
      directory: "/repo",
      model: { id: "swe-2-high", providerID: "devin-native" },
    })

    const pluginId = "hivemind-steward-oc-devin"
    addStewardKv(db, {
      pluginId,
      logicalKey: "bindings/ses_child_devin",
      value: {
        version: 1,
        harness: "devin",
        childSessionID: "ses_child_devin",
        foreignSessionID: "atlantic-seashore",
        turn: 3,
        phase: "acknowledged",
        digest: "abc123",
        foreignAck: { turn: 3, stopReason: "end_turn" },
        servingWitness: { model: "swe-2-high", observedAt: "2026-10-20T10:00:00.000Z" },
      },
      time_created: 1000,
      time_updated: 2000,
    })
    addStewardKv(db, {
      pluginId,
      logicalKey: "root-bindings/ses_root_steward",
      value: {
        version: 1,
        harness: "antigravity",
        childSessionID: "ses_root_steward",
        foreignSessionID: "4c741e32-2460-4394-b155-2216594c2dd8",
        turn: 1,
        phase: "acknowledged",
        digest: "def456",
        foreignAck: { turn: 1, stopReason: "end_turn" },
      },
      time_created: 1100,
      time_updated: 2100,
    })
    addStewardKv(db, {
      pluginId,
      logicalKey: "delegate-mode/child/ses_child_devin",
      value: {
        v: 1,
        kind: "released",
        subject: "child",
        childSessionID: "ses_child_devin",
        parentSessionID: "ses_root_steward",
        callID: "call_dm_1",
        launchMode: "background",
        createdAt: 1000,
        releasedAt: 1900,
      },
      time_created: 1200,
      time_updated: 2200,
    })
    addStewardKv(db, {
      pluginId,
      logicalKey: "catalog-evidence/antigravity",
      value: {
        v: 1,
        harness: "antigravity",
        observedAt: "2026-10-26T18:58:38.522Z",
        authEpoch: 7,
        cwd: "/repo",
        acpBinary: { path: "/Users/MAC/.local/bin/agy", version: "1.5.23" },
        models: ["gemini-4-neon", "gemini-4-pro"],
        currentModel: "gemini-4-neon",
        updates: [{ source: "session/new", observedAt: "2026-10-26T18:58:38.522Z", foreignSessionID: "f1" }],
      },
      time_created: 1300,
      time_updated: 2300,
    })
    addStewardKv(db, {
      pluginId,
      logicalKey: "auth-state/antigravity",
      value: {
        v: 1,
        harness: "antigravity",
        state: "signed-in",
        recordedAt: "2026-10-26T18:58:38.522Z",
        authEpoch: 7,
      },
      time_created: 1400,
      time_updated: 2400,
    })
    // Corrupt binding (bad version + invalid phase) must decode as null (fail closed)
    addStewardKv(db, {
      pluginId,
      logicalKey: "bindings/ses_corrupt",
      value: { version: 99, childSessionID: "", phase: "bogus", turn: -1 },
      time_created: 1500,
      time_updated: 2500,
    })
    db.close()

    const source = sqliteSource(dbPath)

    expect(typeof source.stewardBinding).toBe("function")
    expect(typeof source.stewardDelegateMode).toBe("function")
    expect(typeof source.stewardCatalogEvidence).toBe("function")
    expect(typeof source.stewardAuthState).toBe("function")
    expect(typeof source.listStewardKv).toBe("function")

    const childBinding = source.stewardBinding!(pluginId, "ses_child_devin", "bindings")
    expect(childBinding).toMatchObject({
      kind: "binding",
      scope: "bindings",
      pluginId,
      childSessionID: "ses_child_devin",
      foreignSessionID: "atlantic-seashore",
      harness: "devin",
      turn: 3,
      phase: "acknowledged",
    })

    const rootBinding = source.stewardBinding!(pluginId, "ses_root_steward", "root-bindings")
    expect(rootBinding).toMatchObject({
      kind: "binding",
      scope: "root-bindings",
      pluginId,
      sessionID: "ses_root_steward",
      foreignSessionID: "4c741e32-2460-4394-b155-2216594c2dd8",
      harness: "antigravity",
      turn: 1,
      phase: "acknowledged",
    })

    const dm = source.stewardDelegateMode!(pluginId, "child/ses_child_devin")
    expect(dm).toMatchObject({
      kind: "delegate-mode",
      pluginId,
      subkey: "child/ses_child_devin",
      entryKind: "released",
      childSessionID: "ses_child_devin",
      parentSessionID: "ses_root_steward",
      callID: "call_dm_1",
      launchMode: "background",
    })

    const cat = source.stewardCatalogEvidence!(pluginId, "antigravity")
    expect(cat).toMatchObject({
      kind: "catalog-evidence",
      pluginId,
      harness: "antigravity",
      authEpoch: 7,
      currentModel: "gemini-4-neon",
      updateCount: 1,
    })

    const auth = source.stewardAuthState!(pluginId, "antigravity")
    expect(auth).toMatchObject({
      kind: "auth-state",
      pluginId,
      harness: "antigravity",
      state: "signed-in",
      authEpoch: 7,
    })

    // Corrupt row fails closed to null
    expect(source.stewardBinding!(pluginId, "ses_corrupt", "bindings")).toBeNull()

    // Safe listing helper returns all 5 valid typed records and omits corrupt row
    const listed = source.listStewardKv!({ pluginId })
    expect(listed).toHaveLength(5)
    expect(listed.map((r) => r.kind).sort()).toEqual([
      "auth-state",
      "binding",
      "binding",
      "catalog-evidence",
      "delegate-mode",
    ])

    // kvState also includes root-bindings alongside bindings
    const kv = source.kvState!(["ses_root_steward", "ses_child_devin"])
    expect(kv.bindings.some((b) => b.child_session_id === "ses_root_steward" && b.driver_kind === "root-binding")).toBe(
      true,
    )
    source.close()
  })

  test("CTL0-02 remediation: listStewardKvRecords does not truncate by SQL LIMIT before kinds filter and preserves time_updated=0 rows", () => {
    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    const pluginId = "hivemind-steward-oc-devin"

    // Seed more bindings/* rows than limit=5 so alphabetical bindings/* precede catalog-evidence/* and delegate-mode/*
    for (let i = 0; i < 12; i += 1) {
      const sid = `ses_b_${String(i).padStart(2, "0")}`
      addStewardKv(db, {
        pluginId,
        logicalKey: `bindings/${sid}`,
        value: {
          version: 1,
          harness: "devin",
          childSessionID: sid,
          foreignSessionID: `foreign_${i}`,
          turn: 1,
          phase: "acknowledged",
          digest: `dig_${i}`,
          foreignAck: { turn: 1, stopReason: "end_turn" },
        },
        time_created: 1000 + i,
        time_updated: 2000 + i,
      })
    }

    addStewardKv(db, {
      pluginId,
      logicalKey: "catalog-evidence/antigravity",
      value: { v: 1, harness: "antigravity", models: ["gemini-4-neon"], updates: [] },
      time_created: 0,
      time_updated: 0,
    })
    addStewardKv(db, {
      pluginId,
      logicalKey: "catalog-evidence/devin",
      value: { v: 1, harness: "devin", models: ["swe-2"], updates: [] },
      time_created: 100,
      time_updated: 3000,
    })
    addStewardKv(db, {
      pluginId,
      logicalKey: "catalog-evidence/freebuff",
      value: { v: 1, harness: "freebuff", models: ["fb-1"], updates: [] },
      time_created: 200,
      time_updated: 3100,
    })
    addStewardKv(db, {
      pluginId,
      logicalKey: "delegate-mode/child/ses_b_01",
      value: { v: 1, kind: "active", childSessionID: "ses_b_01" },
      time_created: 0,
      time_updated: 0,
    })
    addStewardKv(db, {
      pluginId,
      logicalKey: "delegate-mode/child/ses_b_02",
      value: { v: 1, kind: "released", childSessionID: "ses_b_02" },
      time_created: 300,
      time_updated: 3200,
    })

    const ro = new Database(dbPath, { readonly: true })
    try {
      // With pluginId + kinds + small limit: returns all 3 catalog-evidence rows (including time_updated=0)
      const catWithPlugin = listStewardKvRecords(ro, { pluginId, kinds: ["catalog-evidence"], limit: 5 })
      expect(catWithPlugin.map((r) => (r.kind === "catalog-evidence" ? r.harness : null))).toEqual([
        "antigravity",
        "devin",
        "freebuff",
      ])

      // Without pluginId + kinds + small limit: lazy scan still finds all 3 rows past 12 bindings/* rows
      const catNoPlugin = listStewardKvRecords(ro, { kinds: ["catalog-evidence"], limit: 5 })
      expect(catNoPlugin).toHaveLength(3)

      // Delegate-mode rows also found past 12 bindings/* rows, including time_updated=0
      const dmRows = listStewardKvRecords(ro, { pluginId, kinds: ["delegate-mode"], limit: 5 })
      expect(dmRows).toHaveLength(2)

      // Explicit sinceTimeUpdated: 0 excludes time_updated=0 rows
      const catAfterZero = listStewardKvRecords(ro, {
        pluginId,
        kinds: ["catalog-evidence"],
        sinceTimeUpdated: 0,
        limit: 5,
      })
      expect(catAfterZero.map((r) => (r.kind === "catalog-evidence" ? r.harness : null))).toEqual(["devin", "freebuff"])

      // Empty kinds list yields empty result
      expect(listStewardKvRecords(ro, { pluginId, kinds: [], limit: 5 })).toEqual([])
    } finally {
      ro.close()
      db.close()
    }
  })

  test("CTL0-02 remediation: hydrateMessageDataWithParts deduplicates overlapping non-tool & id-less tool parts and is strictly idempotent", () => {
    const parts: SessionPartRow[] = [
      {
        message_id: "m1",
        session_id: "s1",
        ordinal: 0,
        type: "reasoning",
        call_id: null,
        time_created: 1,
        time_updated: 1,
        data: { type: "reasoning", text: "Think first", state: { reasoningEncryptedContent: "ENC" } },
      },
      {
        message_id: "m1",
        session_id: "s1",
        ordinal: 1,
        type: "text",
        call_id: null,
        time_created: 2,
        time_updated: 2,
        data: { type: "text", text: "ping" },
      },
      {
        message_id: "m1",
        session_id: "s1",
        ordinal: 2,
        type: "tool",
        call_id: null,
        time_created: 3,
        time_updated: 3,
        data: { type: "tool", name: "bash", state: { status: "completed", input: { command: "ls" } } },
      },
      {
        message_id: "m1",
        session_id: "s1",
        ordinal: 3,
        type: "step-start",
        call_id: null,
        time_created: 4,
        time_updated: 4,
        data: { type: "step-start", meta: { b: 2, a: 1 } },
      },
    ]

    // Partial inline overlaps reasoning, one copy of "ping", id-less tool, and unknown part (different key order),
    // while carrying a genuinely distinct second "ping" and an extra trailing text item.
    const rawData = {
      agent: "build",
      content: [
        { type: "reasoning", text: "Think first", state: { reasoningEncryptedContent: "ENC" } },
        { type: "text", text: "ping" },
        { type: "text", text: "ping" },
        { type: "tool", name: "bash", state: { input: { command: "ls" }, status: "completed" } },
        { type: "step-start", meta: { a: 1, b: 2 } },
        { type: "text", text: "trailing-only" },
      ],
    }

    const once = hydrateMessageDataWithParts(rawData, parts) as { content: Array<Record<string, unknown>> }
    expect(once.content).toHaveLength(6)
    expect(once.content.map((p) => p.type)).toEqual(["reasoning", "text", "tool", "step-start", "text", "text"])
    expect(once.content[1]!.text).toBe("ping")
    expect(once.content[4]!.text).toBe("ping")
    expect(once.content[5]!.text).toBe("trailing-only")

    // Double hydration must be strictly idempotent (identical length and items)
    const twice = hydrateMessageDataWithParts(once, parts)
    expect(twice).toEqual(once)

    // Empty-inline double hydration is also strictly idempotent
    const emptyOnce = hydrateMessageDataWithParts({ agent: "build", content: [] }, parts)
    const emptyTwice = hydrateMessageDataWithParts(emptyOnce, parts)
    expect(emptyTwice).toEqual(emptyOnce)
  })

  test("CTL0-02 remediation: parseStewardKvRow fails closed on invalid optional field types and UTF-16BE handles surrogates & large strings", () => {
    const pluginId = "hivemind-steward-oc-devin"
    const hex = encodeUtf16BeHex(pluginId)
    const validBinding = {
      version: 1,
      harness: "devin",
      childSessionID: "ses_c1",
      foreignSessionID: "f_1",
      turn: 1,
      phase: "acknowledged",
      digest: "d1",
      foreignAck: { turn: 1, stopReason: "end_turn" },
    }

    expect(
      parseStewardKvRow(`plugin:${hex}:bindings/ses_c1`, JSON.stringify({ ...validBinding, foreignExecuted: false })),
    ).toBeNull()
    expect(
      parseStewardKvRow(`plugin:${hex}:bindings/ses_c1`, JSON.stringify({ ...validBinding, foreignExecuted: "true" })),
    ).toBeNull()
    expect(
      parseStewardKvRow(`plugin:${hex}:bindings/ses_c1`, JSON.stringify({ ...validBinding, creationRefusal: "" })),
    ).toBeNull()
    expect(
      parseStewardKvRow(`plugin:${hex}:bindings/ses_c1`, JSON.stringify({ ...validBinding, creationRefusal: 42 })),
    ).toBeNull()
    expect(
      parseStewardKvRow(
        `plugin:${hex}:bindings/ses_c1`,
        JSON.stringify({ ...validBinding, foreignExecuted: true, creationRefusal: "policy denied" }),
      ),
    ).toMatchObject({ kind: "binding", foreignExecuted: true, creationRefusal: "policy denied" })

    expect(
      parseStewardKvRow(
        `plugin:${hex}:catalog-evidence/devin`,
        JSON.stringify({ v: 1, harness: "devin", models: "swe-2", updates: [] }),
      ),
    ).toBeNull()
    expect(
      parseStewardKvRow(
        `plugin:${hex}:catalog-evidence/devin`,
        JSON.stringify({ v: 1, harness: "devin", thinking: { high: true }, updates: [] }),
      ),
    ).toBeNull()

    // UTF-16BE round-trip preserves surrogate pairs (emoji) and long strings without call-stack overflow
    const withSurrogate = "steward-🚀-plugin"
    expect(decodeUtf16BeHex(encodeUtf16BeHex(withSurrogate))).toBe(withSurrogate)
    const longStr = "a".repeat(150_000)
    expect(decodeUtf16BeHex(encodeUtf16BeHex(longStr))).toBe(longStr)
  })
})
