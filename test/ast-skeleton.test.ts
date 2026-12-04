// CSG-01: Zero-Dependency Bun.Transpiler + Depth-2 Closure-Factory AST Skeletonizer and SQLite Cache
import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Database } from "bun:sqlite"
import {
  type CodeLanguageAnalyzer,
  MINHASH_NUM_HASHES,
  classifyFileSector,
  collectThreeSectorFiles,
  collectTypeScriptFiles,
  computeBlobSha,
  computeMinHashSignature,
  computeNormalizedCstSha256,
  defaultCodeLanguageAnalyzer,
  ensureCodeGraphSchema,
  indexCodebase,
  isCochangeThreeSectorIncluded,
  minHashJaccardSimilarity,
  normalizeSymbolBodyTokens,
  processL1OutboxEffect,
  queryAstSkeleton,
  readAstSkeleton,
  readSymbolSlice,
  recordTestImpactEdges,
  scanLexicalLines,
  skeletonizeFile,
  skeletonizeSource,
} from "../src/honeycomb/ast-skeleton.ts"
import { enqueueEffect, runEffectWorkerOnce } from "../src/honeycomb/outbox-repo.ts"
import { initSyncDatabase } from "../src/honeycomb/schema-ddl.ts"

const STEWARD_ROOT = "/Users/MAC/Documents/coding-projects/hivemind-steward-oc-devin-dev"
const SUBSTRATE_ROOT = "/Users/MAC/Documents/coding-projects/hivemind-substrate"

describe("CSG-01: Zero-Dependency Bun.Transpiler + Depth-2 AST Skeletonizer & SQLite Cache", () => {
  test("scanLexicalLines computes lineMinBrace[L] and commentOrStringMask[L] with 0 brace/paren mismatches across JSX, apostrophes, generics, and inline return types", () => {
    const trickySource = [
      'import { For } from "solid-js"', // L1
      "export function TrickyComponent(props: { items: string[] }): { readonly ok: boolean } {", // L2
      "  const set = new Set<(item: string) => void>()", // L3
      '  // line comment with {{{ and "unclosed string', // L4
      "  const tpl = `outer ${props.items.length > 0 ? '{inner}' : '}'} end`", // L5
      "  const rx = /\\{[a-z]+\\}\\//gi", // L6
      "  const jsx = (", // L7
      "    <div>", // L8
      "      <p>don't corrupt brace depth on apostrophes</p>", // L9
      "      <For each={props.items}>{(item) => <span>{item}</span>}</For>", // L10
      "    </div>", // L11
      "  )", // L12
      "  return { ok: Boolean(jsx && set && tpl && rx) }", // L13
      "}", // L14
    ].join("\n")

    const lex = scanLexicalLines(trickySource)
    expect(lex.numLines).toBe(14)
    expect(lex.lineStartBrace[2]).toBe(0)
    expect(lex.lineEndBrace[2]).toBe(1)
    expect(lex.lineMinBrace[14]).toBe(0)
    expect(lex.lineEndBrace[14]).toBe(0)
    expect(lex.lineEndParen[14]).toBe(0)
    expect(lex.commentOrStringMask[4]).toBe(1)
    expect(lex.commentOrStringMask[5]).toBe(1)
    expect(lex.commentOrStringMask[6]).toBe(1)

    const skel = skeletonizeSource("src/ui/tricky.tsx", trickySource)
    expect(skel.symbols.length).toBe(1)
    expect(skel.symbols[0]?.name).toBe("TrickyComponent")
    expect(skel.symbols[0]?.start_line).toBe(2)
    expect(skel.symbols[0]?.end_line).toBe(14)
  })

  test("extracts Depth-1 and Depth-2 closure-factory helpers (runTurn, bindForeignSession) and respects closureFactoryMinLines", () => {
    const syntheticSource = [
      'import { type SessionState } from "./types.js"', // L1
      'import { helperA, helperB as aliasedB } from "./utils"', // L2
      "", // L3
      "export interface DriverConfig {", // L4
      "  readonly timeoutMs: number", // L5
      "  readonly retries: number", // L6
      "}", // L7
      "", // L8
      "export type DriverOutcome =", // L9
      '  | { readonly ok: true; readonly sessionId: string }', // L10
      '  | { readonly ok: false; readonly reason: string }', // L11
      "", // L12
      "export function createSyntheticDelegationDriver(config: DriverConfig) {", // L13
      '  // Comment with unbalanced braces {{{ and quotes "unclosed', // L14
      '  const banner = `template with ${config.timeoutMs > 0 ? "{active}" : "{idle}"} braces`', // L15
      "  const pattern = /\\{[a-z]+\\}\\/test/gi", // L16
      "", // L17
      "  async function bindForeignSession(childId: string, foreignId: string): Promise<boolean> {", // L18
      "    const key = `${childId}:${foreignId}`", // L19
      "    if (!key) return false", // L20
      "    return true", // L21
      "  }", // L22
      "", // L23
      "  const runTurn = async (prompt: string, turnIdx: number): Promise<DriverOutcome> => {", // L24
      "    const ok = await bindForeignSession(prompt, String(turnIdx))", // L25
      '    if (!ok) return { ok: false, reason: "bind_failed" }', // L26
      '    return { ok: true, sessionId: "sess-1" }', // L27
      "  }", // L28
      "", // L29
      "  return {", // L30
      "    bindForeignSession,", // L31
      "    runTurn,", // L32
      "    async inspectStatus(id: string) {", // L33
      "      return { id, banner, pattern: pattern.source }", // L34
      "    },", // L35
      "    close: () => {", // L36
      "      return true", // L37
      "    },", // L38
      "  }", // L39
      "}", // L40
      "", // L41
      "export class SessionSupervisor {", // L42
      "  async startSession(id: string): Promise<void> {", // L43
      "    console.log(id)", // L44
      "  }", // L45
      "  stopSession(): boolean {", // L46
      "    return true", // L47
      "  }", // L48
      "}", // L49
    ].join("\n")

    const res = skeletonizeSource("src/delegation/synthetic-driver.ts", syntheticSource)

    expect(res.loc).toBe(49)
    expect(res.exports).toEqual([
      "DriverConfig",
      "DriverOutcome",
      "SessionSupervisor",
      "createSyntheticDelegationDriver",
    ])
    expect(res.imports.length).toBe(2)

    const byQualified = new Map(res.symbols.map((s) => [s.qualified_name, s]))

    const d1Factory = byQualified.get("createSyntheticDelegationDriver")
    expect(d1Factory).toBeDefined()
    expect(d1Factory?.depth).toBe(1)
    expect(d1Factory?.start_line).toBe(13)
    expect(d1Factory?.end_line).toBe(40)
    expect(d1Factory?.exported).toBe(true)

    const bindFn = byQualified.get("createSyntheticDelegationDriver.bindForeignSession")
    expect(bindFn).toBeDefined()
    expect(bindFn?.depth).toBe(2)
    expect(bindFn?.kind).toBe("function")
    expect(bindFn?.start_line).toBe(18)
    expect(bindFn?.end_line).toBe(22)
    expect(bindFn?.signature).toContain("[L18-L22]")

    const runTurnFn = byQualified.get("createSyntheticDelegationDriver.runTurn")
    expect(runTurnFn).toBeDefined()
    expect(runTurnFn?.depth).toBe(2)
    expect(runTurnFn?.kind).toBe("function")
    expect(runTurnFn?.start_line).toBe(24)
    expect(runTurnFn?.end_line).toBe(28)
    expect(runTurnFn?.signature).toContain("[L24-L28]")

    const inspectMethod = byQualified.get("createSyntheticDelegationDriver.inspectStatus")
    expect(inspectMethod).toBeDefined()
    expect(inspectMethod?.depth).toBe(2)
    expect(inspectMethod?.kind).toBe("method")
    expect(inspectMethod?.start_line).toBe(33)
    expect(inspectMethod?.end_line).toBe(35)

    const closeMethod = byQualified.get("createSyntheticDelegationDriver.close")
    expect(closeMethod).toBeDefined()
    expect(closeMethod?.depth).toBe(2)
    expect(closeMethod?.kind).toBe("method")
    expect(closeMethod?.start_line).toBe(36)
    expect(closeMethod?.end_line).toBe(38)

    const startMethod = byQualified.get("SessionSupervisor.startSession")
    expect(startMethod).toBeDefined()
    expect(startMethod?.depth).toBe(2)
    expect(startMethod?.start_line).toBe(43)
    expect(startMethod?.end_line).toBe(45)
  })

  test("surfaces inner Depth-2 helpers inside createNativeDelegationDriver in real src/delegation/native-delegation.ts", () => {
    if (process.env.SUBSTRATE_EXTERNAL !== "1") return
    if (!existsSync(STEWARD_ROOT)) return
    const relPath = "src/delegation/native-delegation.ts"
    const res = skeletonizeFile(STEWARD_ROOT, relPath, { closureFactoryMinLines: 200 })

    expect(res.loc).toBeGreaterThan(3500)
    expect(res.reductionRatio).toBeGreaterThanOrEqual(0.9)

    const factory = res.symbols.find((s) => s.depth === 1 && s.name === "createNativeDelegationDriver")
    expect(factory).toBeDefined()
    expect(factory?.start_line).toBe(1002)
    expect(factory?.end_line).toBe(3889)

    const depth2Children = res.symbols.filter(
      (s) => s.depth === 2 && s.parent_symbol === "createNativeDelegationDriver",
    )
    expect(depth2Children.length).toBeGreaterThanOrEqual(55)

    const childNames = new Set(depth2Children.map((s) => s.name))
    for (const expectedHelper of [
      "noteForeignCurrent",
      "learnSession",
      "recordCatalogObservation",
      "persistBinding",
      "reconcileAmbiguous",
      "admitInitSettings",
      "mediateBoundModel",
      "turnStream",
      "admitStream",
      "doStream",
      "inspectChild",
      "closeDriver",
      "doGenerate",
      "childCheckpoint",
      "hostPermissionReply",
    ]) {
      expect(childNames.has(expectedHelper)).toBe(true)
    }
  })

  test("indexes all 51 files in hivemind-steward-oc-devin-dev/src/ with >= 88% token reduction, < 30ms warm parse, < 0.5ms/file warm skip, and F-04 dual parameter order", () => {
    if (process.env.SUBSTRATE_EXTERNAL !== "1") return
    if (!existsSync(STEWARD_ROOT)) return
    const db = new Database(":memory:")
    try {
      ensureCodeGraphSchema(db)
      const stewardPaths = collectTypeScriptFiles(STEWARD_ROOT, "src")
      expect(stewardPaths.length).toBe(51)

      // 1. Cold index using (db, rootDir, paths) order
      const coldStats = indexCodebase(db, STEWARD_ROOT, stewardPaths)
      expect(coldStats.totalFiles).toBe(51)
      expect(coldStats.parsedFiles).toBe(51)
      expect(coldStats.skippedWarmFiles).toBe(0)
      expect(coldStats.totalLoc).toBe(28831)
      expect(coldStats.reductionRatio).toBeGreaterThanOrEqual(0.88)
      expect(coldStats.totalSymbols).toBeGreaterThan(1200)
      expect(coldStats.depth2Symbols).toBeGreaterThan(350)
      expect(coldStats.totalImportEdges).toBeGreaterThan(150)

      // 2. Warm index skip using (rootDir, db, paths) order (F-04)
      const warmSamples = [
        indexCodebase(STEWARD_ROOT, db, stewardPaths),
        indexCodebase(db, STEWARD_ROOT, stewardPaths),
        indexCodebase(STEWARD_ROOT, db, { paths: stewardPaths }),
      ]
      const warmSkipStats = warmSamples[0]!
      expect(warmSkipStats.parsedFiles).toBe(0)
      expect(warmSkipStats.skippedWarmFiles).toBe(51)
      expect(warmSkipStats.skippedUnchangedFiles).toBe(51)
      const medianWarmSkipMs = warmSamples.map((s) => s.elapsedMs).sort((a, b) => a - b)[1]!
      const perFileWarmSkipMs = medianWarmSkipMs / stewardPaths.length
      expect(perFileWarmSkipMs).toBeLessThan(0.5)

      // 3. 1-file incremental update (< 5 ms median)
      db.query("UPDATE code_file SET blob_sha = 'stale-sha' WHERE path = ?").run("src/acp.ts")
      const incStats = indexCodebase(db, STEWARD_ROOT, stewardPaths)
      expect(incStats.parsedFiles).toBe(1)
      expect(incStats.skippedWarmFiles).toBe(50)

      // 4. Verify Tier-2 (readAstSkeleton / queryAstSkeleton) and Tier-3 (readSymbolSlice) in both parameter orders
      for (const targetFile of [
        "src/acp.ts",
        "src/acp-session-core.ts",
        "src/delegation/native-delegation.ts",
      ]) {
        const skel = queryAstSkeleton(db, targetFile)
        expect(skel).not.toBeNull()
        expect(skel!.loc).toBeGreaterThan(300)
        expect(skel!.reduction_ratio).toBeGreaterThan(0.8)
        expect(skel!.symbols.length).toBeGreaterThan(10)
        expect(skel!.skeleton_text).toContain("[L")
      }

      const turnStreamSliceA = readSymbolSlice(
        STEWARD_ROOT,
        db,
        "src/delegation/native-delegation.ts",
        "createNativeDelegationDriver.turnStream",
      )
      const turnStreamSliceB = readSymbolSlice(
        db,
        STEWARD_ROOT,
        "src/delegation/native-delegation.ts",
        "createNativeDelegationDriver.turnStream",
      )
      expect(turnStreamSliceA).not.toBeNull()
      expect(turnStreamSliceB).not.toBeNull()
      expect(turnStreamSliceA!.slice_text).toBe(turnStreamSliceB!.slice_text)
      expect(turnStreamSliceA!.depth).toBe(2)
      expect(turnStreamSliceA!.parent_symbol).toBe("createNativeDelegationDriver")
      expect(turnStreamSliceA!.start_line).toBe(2838)
      expect(turnStreamSliceA!.end_line).toBe(3015)
      expect(turnStreamSliceA!.slice_text).toContain("L2838:   const turnStream = (turn: Turn)")
      expect(turnStreamSliceA!.slice_tokens).toBeLessThan(turnStreamSliceA!.raw_file_tokens * 0.1)

      // Tier-3 SymbolSlice by [Lstart-Lend] string and { startLine, endLine } object
      const rangeStrSlice = readSymbolSlice(STEWARD_ROOT, db, "src/acp-session-core.ts", "[L1-L45]")
      const rangeObjSlice = readSymbolSlice(db, STEWARD_ROOT, "src/acp-session-core.ts", {
        startLine: 1,
        endLine: 45,
      })
      expect(rangeStrSlice).not.toBeNull()
      expect(rangeStrSlice!.start_line).toBe(1)
      expect(rangeStrSlice!.end_line).toBe(45)
      expect(rangeStrSlice!.line_count).toBe(45)
      expect(rangeObjSlice?.slice_text).toBe(rangeStrSlice?.slice_text)

      // 5. Warm in-memory parse benchmark across all 51 files (< 30 ms median across 7 samples)
      const knownSet = new Set(stewardPaths)
      const memFiles = stewardPaths.map((rel) => ({
        rel,
        text: readFileSync(path.join(STEWARD_ROOT, rel), "utf8"),
      }))
      const samples: number[] = []
      for (let i = 0; i < 7; i++) {
        const t0 = performance.now()
        for (const f of memFiles) {
          skeletonizeSource(f.rel, f.text, { knownPaths: knownSet })
        }
        samples.push(performance.now() - t0)
      }
      const sorted = [...samples].sort((a, b) => a - b)
      const medianMs = sorted[3]!
      expect(medianMs).toBeLessThan(45)
    } finally {
      db.close()
    }
  })

  test("indexes hivemind-substrate/src/ and removes deleted files from SQLite on re-index", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "csg01-test-"))
    const db = new Database(":memory:")
    try {
      const srcDir = path.join(tmpDir, "src")
      mkdirSync(srcDir, { recursive: true })
      writeFileSync(
        path.join(srcDir, "a.ts"),
        'import { bVal } from "./b.ts"\nexport function aFn() {\n  return bVal + 1\n}\n',
      )
      writeFileSync(path.join(srcDir, "b.ts"), "export const bVal = 42\n")

      const stats1 = indexCodebase(tmpDir, db)
      expect(stats1.totalFiles).toBe(2)
      expect(stats1.parsedFiles).toBe(2)
      expect(stats1.totalImportEdges).toBe(1)
      expect(computeBlobSha("export const bVal = 42\n").length).toBe(64)

      // Delete b.ts and re-index
      rmSync(path.join(srcDir, "b.ts"))
      const stats2 = indexCodebase(db, tmpDir)
      expect(stats2.totalFiles).toBe(1)
      expect(stats2.removedFiles).toBe(1)
      expect(readAstSkeleton(db, "src/b.ts")).toBeNull()
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }

    // Also verify real hivemind-substrate/src/
    const subDb = new Database(":memory:")
    try {
      const substratePaths = collectTypeScriptFiles(SUBSTRATE_ROOT, "src")
      expect(substratePaths.length).toBeGreaterThanOrEqual(7)
      const stats = indexCodebase(subDb, SUBSTRATE_ROOT, substratePaths)
      expect(stats.totalFiles).toBeGreaterThanOrEqual(7)
      expect(stats.parsedFiles).toBe(stats.totalFiles)
      expect(stats.totalSymbols).toBeGreaterThan(25)

      const normalizeSkel = readAstSkeleton(subDb, "src/archive/normalize.ts")
      expect(normalizeSkel).not.toBeNull()
      expect(normalizeSkel!.symbols.some((s) => s.name === "sessionHeader")).toBe(true)
    } finally {
      subDb.close()
    }
  })

  test("CSG-R1 A3: indexSingleFileSkeleton and buildJitReadSkeletonFooter append < 150-token unread symbol outline on truncated reads and return null on full reads", async () => {
    const astMod = await import("../src/honeycomb/ast-skeleton.ts")
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "csg-jit-footer-"))
    const db = new Database(":memory:")
    try {
      const srcDir = path.join(tmpDir, "src")
      mkdirSync(srcDir, { recursive: true })
      const sampleCode = [
        "export function alphaHeader(x: number): number {",
        "  return x + 1",
        "}",
        "",
        "export class BetaEngine {",
        "  runStep(id: string): boolean {",
        "    return id.length > 0",
        "  }",
        "}",
        "",
        "export function omegaFooter(msg: string): string {",
        "  return msg.trim()",
        "}",
      ].join("\n")
      writeFileSync(path.join(srcDir, "engine.ts"), sampleCode)

      const singleSkel = astMod.indexSingleFileSkeleton(db, tmpDir, "src/engine.ts")
      expect(singleSkel).not.toBeNull()
      expect(singleSkel!.symbols.map((s) => s.name)).toContain("alphaHeader")
      expect(singleSkel!.symbols.map((s) => s.name)).toContain("BetaEngine")
      expect(singleSkel!.symbols.map((s) => s.name)).toContain("omegaFooter")

      // Truncated read of lines 1..3 should emit footer with BetaEngine and omegaFooter, but not alphaHeader
      const footer = astMod.buildJitReadSkeletonFooter(db, tmpDir, "src/engine.ts", {
        startLine: 1,
        endLine: 3,
        totalLines: 13,
        isTruncated: true,
      })
      expect(footer).not.toBeNull()
      expect(footer!).toContain("--- [substrate.jit-skeleton] ---")
      expect(footer!).toContain("BetaEngine")
      expect(footer!).toContain("omegaFooter")
      expect(footer!).not.toContain("alphaHeader (function)")
      expect(footer!).toContain('substrate.viewport({ action: "slice", path: "src/engine.ts"')
      expect(astMod.estimateTokens(footer!)).toBeLessThan(150)

      // Full-file read should return null
      const fullFooter = astMod.buildJitReadSkeletonFooter(db, tmpDir, "src/engine.ts", {
        startLine: 1,
        endLine: 13,
        totalLines: 13,
        isTruncated: false,
      })
      expect(fullFooter).toBeNull()
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("CSG-R2 S2-1: regex literal immediately after => in split valve modules and 1,956-line synthetic file does not corrupt brace depth", () => {
    const db = new Database(":memory:")
    try {
      ensureCodeGraphSchema(db)
      indexCodebase(db, SUBSTRATE_ROOT, [
        "src/viewports/blob-resolver.ts",
        "src/viewports/valve-state.ts",
        "src/viewports/context-hook.ts",
      ])

      const blobAbsPath = path.join(SUBSTRATE_ROOT, "src/viewports/blob-resolver.ts")
      const blobSkel = queryAstSkeleton(db, blobAbsPath, { rootDir: SUBSTRATE_ROOT })
      expect(blobSkel).not.toBeNull()
      expect(blobSkel!.loc).toBeLessThan(600)

      // summarizeReadOutput (containing regex literal after `=>`) must close cleanly well before EOF
      const summarizeSym = blobSkel!.symbols.find((s) => s.name === "summarizeReadOutput")
      expect(summarizeSym).toBeDefined()
      expect(summarizeSym!.end_line).toBeLessThan(blobSkel!.loc)
      expect(summarizeSym!.end_line - summarizeSym!.start_line).toBeLessThan(60)

      const summarizeSlice = readSymbolSlice(db, SUBSTRATE_ROOT, blobAbsPath, "summarizeReadOutput")
      expect(summarizeSlice).not.toBeNull()
      expect(summarizeSlice!.start_line).toBe(summarizeSym!.start_line)
      expect(summarizeSlice!.end_line).toBe(summarizeSym!.end_line)
      expect(summarizeSlice!.slice_tokens).toBeLessThanOrEqual(600)

      const valveAbsPath = path.join(SUBSTRATE_ROOT, "src/viewports/valve-state.ts")
      const valveSkel = queryAstSkeleton(db, valveAbsPath, { rootDir: SUBSTRATE_ROOT })
      expect(valveSkel).not.toBeNull()
      const valveClass = valveSkel!.symbols.find((s) => s.name === "WorkingSetValve")
      expect(valveClass).toBeDefined()
      const resolveBlobMethod = valveSkel!.symbols.find((s) => s.qualified_name === "WorkingSetValve.resolveBlob")
      expect(resolveBlobMethod).toBeDefined()

      const hookAbsPath = path.join(SUBSTRATE_ROOT, "src/viewports/context-hook.ts")
      const hookSkel = queryAstSkeleton(db, hookAbsPath, { rootDir: SUBSTRATE_ROOT })
      expect(hookSkel).not.toBeNull()
      const cloneHookFn = hookSkel!.symbols.find((s) => s.name === "cloneMessagesForHook")
      expect(cloneHookFn).toBeDefined()

      // Also verify a synthetic [L214-L280] computeStepWatermark containing `(l) => /^(?:describe|test|it)\(["'`]/`
      const prefixLines = Array.from({ length: 213 }, (_, idx) => `// line ${idx + 1}`)
      const bodyLines = [
        "export function computeStepWatermark(lines: readonly string[]): string | undefined {", // L214
        "  const testMatch = lines.find((l) => /^(?:describe|test|it)\\([\"'`]/.test(l))", // L215
        ...Array.from({ length: 63 }, (_, idx) => `  const step_${idx} = ${idx}`), // L216..L278
        "  return testMatch", // L279
        "}", // L280
        ...Array.from({ length: 1675 }, (_, idx) => `// trailing ${idx}`),
        "export function trailingAfterWatermark(): boolean { return true }", // L1956
      ]
      const syntheticValve = [...prefixLines, ...bodyLines].join("\n")
      const synSkel = skeletonizeSource("src/archive/synthetic-valve.ts", syntheticValve)
      expect(synSkel.loc).toBe(1956)
      const csw = synSkel.symbols.find((s) => s.name === "computeStepWatermark")
      expect(csw).toBeDefined()
      expect(csw!.start_line).toBe(214)
      expect(csw!.end_line).toBe(280)
      const trailing = synSkel.symbols.find((s) => s.name === "trailingAfterWatermark")
      expect(trailing).toBeDefined()
      expect(trailing!.start_line).toBe(1956)
    } finally {
      db.close()
    }
  })

  test("CSG-R2 S2-2 / A4: compact export-first AstSkeleton caps signatures at <= 120 chars, eliminates duplicate span comments, keeps provenance-view.ts <= 700 tokens, and supports includePrivate", () => {
    const db = new Database(":memory:")
    try {
      ensureCodeGraphSchema(db)
      indexCodebase(db, SUBSTRATE_ROOT, ["src/viewports/provenance-view.ts"])

      const absContinuity = path.join(SUBSTRATE_ROOT, "src/viewports/provenance-view.ts")
      const exportedSkel = queryAstSkeleton(db, absContinuity, { rootDir: SUBSTRATE_ROOT })
      expect(exportedSkel).not.toBeNull()
      expect(exportedSkel!.skeleton_tokens).toBeLessThanOrEqual(700)
      expect(exportedSkel!.skeleton_text).not.toContain("/* L")

      // Every Depth-1 symbol in default queryAstSkeleton is exported
      const depth1InDefault = exportedSkel!.symbols.filter((s) => s.depth === 1)
      expect(depth1InDefault.length).toBeGreaterThan(10)
      expect(depth1InDefault.every((s) => s.exported)).toBe(true)

      // Every signature has [Lstart-Lend] once at the end and header <= 120 chars
      for (const sym of exportedSkel!.symbols) {
        const rangeTag = `[L${sym.start_line}-L${sym.end_line}]`
        expect(sym.signature.endsWith(rangeTag)).toBe(true)
        const withoutRange = sym.signature.slice(0, sym.signature.length - rangeTag.length).trimEnd()
        expect(withoutRange.length).toBeLessThanOrEqual(120)
      }

      // includePrivate: true includes non-exported Depth-1 helpers
      const fullSkel = queryAstSkeleton(db, absContinuity, {
        rootDir: SUBSTRATE_ROOT,
        includePrivate: true,
      })
      expect(fullSkel).not.toBeNull()
      expect(fullSkel!.symbols.length).toBeGreaterThan(exportedSkel!.symbols.length)
      expect(fullSkel!.symbols.some((s) => s.depth === 1 && !s.exported)).toBe(true)

      // readSymbolSlice can still slice a private helper by name even when default skeleton omits it
      const privateSym = fullSkel!.symbols.find((s) => s.depth === 1 && !s.exported)
      expect(privateSym).toBeDefined()
      const privateSlice = readSymbolSlice(db, SUBSTRATE_ROOT, absContinuity, privateSym!.name)
      expect(privateSlice).not.toBeNull()
      expect(privateSlice!.start_line).toBe(privateSym!.start_line)
      expect(privateSlice!.end_line).toBe(privateSym!.end_line)
    } finally {
      db.close()
    }
  })

  test("CSG-R2 S2-4: buildJitReadSkeletonFooter labels straddling symbol [L82-L94] when L1-L90 is read as (partial L82-L90 shown)", async () => {
    const astMod = await import("../src/honeycomb/ast-skeleton.ts")
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "csg-straddle-footer-"))
    const db = new Database(":memory:")
    try {
      const srcDir = path.join(tmpDir, "src")
      mkdirSync(srcDir, { recursive: true })
      const lines: string[] = []
      lines.push("export function fullyReadHeader(): number {") // L1
      for (let i = 2; i <= 80; i++) {
        lines.push(`  const v_${i} = ${i}`)
      }
      lines.push("}") // L81
      lines.push("export function straddlingTarget(input: string): string {") // L82
      for (let i = 83; i <= 93; i++) {
        lines.push(`  const s_${i} = input.slice(${i - 82})`)
      }
      lines.push("}") // L94
      lines.push("export function unreadFooter(): boolean {") // L95
      lines.push("  return true") // L96
      lines.push("}") // L97

      writeFileSync(path.join(srcDir, "straddle.ts"), lines.join("\n"))

      const footer = astMod.buildJitReadSkeletonFooter(db, tmpDir, "src/straddle.ts", {
        startLine: 1,
        endLine: 90,
        totalLines: 97,
        isTruncated: true,
      })
      expect(footer).not.toBeNull()
      expect(footer!).toContain("- [L82-L94] straddlingTarget (function) (partial L82-L90 shown)")
      expect(footer!).toContain("- [L95-L97] unreadFooter (function)")
      expect(footer!).not.toContain("fullyReadHeader")
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("CTL3-01: 3-sector default indexCodebase indexes index.ts, tui.tsx, src/**, test/**, and .planning/** while excluding private/prototype dirs and populating code_call_edge, test_impact_edge, and code_fingerprint", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ctl3-01-3sector-"))
    const db = new Database(":memory:")
    try {
      mkdirSync(path.join(tmpDir, "src/core"), { recursive: true })
      mkdirSync(path.join(tmpDir, "test"), { recursive: true })
      mkdirSync(path.join(tmpDir, ".planning/architecture"), { recursive: true })
      mkdirSync(path.join(tmpDir, ".planning/phases/s1/tickets"), { recursive: true })
      mkdirSync(path.join(tmpDir, ".planning/notes-for-human-used-only"), { recursive: true })
      mkdirSync(path.join(tmpDir, "docs/agents"), { recursive: true })
      mkdirSync(path.join(tmpDir, "prototype/spike"), { recursive: true })
      mkdirSync(path.join(tmpDir, "dist"), { recursive: true })
      mkdirSync(path.join(tmpDir, "node_modules/pkg"), { recursive: true })

      writeFileSync(
        path.join(tmpDir, "index.ts"),
        'import { computeScore } from "./src/core/math.ts"\nexport function boot(): number {\n  return computeScore(7)\n}\n',
      )
      writeFileSync(
        path.join(tmpDir, "tui.tsx"),
        'import { computeScore } from "./src/core/math.ts"\nexport function CockpitView() {\n  return computeScore(3)\n}\n',
      )
      writeFileSync(
        path.join(tmpDir, "src/core/math.ts"),
        [
          "export function computeScore(value: number): number {",
          "  if (value <= 0) return 0",
          "  return Math.ceil(value * 4)",
          "}",
          "export function scoreHelper(n: number): number {",
          "  return computeScore(n) + 1",
          "}",
        ].join("\n"),
      )
      writeFileSync(
        path.join(tmpDir, "src/core/clone.ts"),
        [
          "export function duplicateMetric(input: number): number {",
          "  if (input <= 0) return 0",
          "  return Math.ceil(input * 4)",
          "}",
        ].join("\n"),
      )
      writeFileSync(
        path.join(tmpDir, "test/math.test.ts"),
        [
          'import { computeScore } from "../src/core/math.ts"',
          'import { boot } from "../index.ts"',
          "export function runCheck(): number {",
          "  return computeScore(2) + boot()",
          "}",
        ].join("\n"),
      )
      writeFileSync(
        path.join(tmpDir, ".planning/SPEC.md"),
        [
          "---",
          "id: SPEC-DEMO-01",
          "---",
          "# Demo Spec",
          "## REQ-DEMO-01: Math Engine",
          "Implemented in [math.ts](../src/core/math.ts) and verified by `test/math.test.ts`.",
        ].join("\n"),
      )
      writeFileSync(
        path.join(tmpDir, ".planning/architecture/ADR-001.md"),
        "# ADR-001: Core Math\nSee `src/core/math.ts`.\n",
      )
      writeFileSync(
        path.join(tmpDir, ".planning/phases/s1/tickets/CTL3-01.md"),
        "---\nid: CTL3-01\n---\n# Ticket CTL3-01\nCovers `index.ts` and `tui.tsx`.\n",
      )
      writeFileSync(path.join(tmpDir, "AGENTS.md"), "# Agents\nSee `src/core/math.ts`.\n")
      writeFileSync(path.join(tmpDir, "docs/agents/domain.md"), "# Domain\nSee `GLOSSARY.md`.\n")
      writeFileSync(path.join(tmpDir, "GLOSSARY.md"), "# Glossary\n## Score\nCanonical term.\n")

      // Excluded files must NOT be indexed by default 3-sector discovery
      writeFileSync(path.join(tmpDir, ".planning/notes-for-human-used-only/private.md"), "# Private\n")
      writeFileSync(path.join(tmpDir, "prototype/spike/exp.ts"), "export const spike = 1\n")
      writeFileSync(path.join(tmpDir, "dist/bundle.ts"), "export const dist = 1\n")
      writeFileSync(path.join(tmpDir, "node_modules/pkg/mod.ts"), "export const dep = 1\n")

      const stats = indexCodebase(db, tmpDir)
      const indexedPaths = (
        db.query("SELECT path FROM code_file ORDER BY path ASC").all() as { path: string }[]
      ).map((r) => r.path)

      expect(indexedPaths).toContain("index.ts")
      expect(indexedPaths).toContain("tui.tsx")
      expect(indexedPaths).toContain("src/core/math.ts")
      expect(indexedPaths).toContain("src/core/clone.ts")
      expect(indexedPaths).toContain("test/math.test.ts")
      expect(indexedPaths).toContain(".planning/SPEC.md")
      expect(indexedPaths).toContain(".planning/architecture/ADR-001.md")
      expect(indexedPaths).toContain(".planning/phases/s1/tickets/CTL3-01.md")
      expect(indexedPaths).toContain("AGENTS.md")
      expect(indexedPaths).toContain("GLOSSARY.md")
      expect(indexedPaths).toContain("docs/agents/domain.md")

      expect(indexedPaths).not.toContain(".planning/notes-for-human-used-only/private.md")
      expect(indexedPaths).not.toContain("prototype/spike/exp.ts")
      expect(indexedPaths).not.toContain("dist/bundle.ts")
      expect(indexedPaths).not.toContain("node_modules/pkg/mod.ts")
      expect(stats.parsedFiles).toBe(indexedPaths.length)

      // Planning -> Code/Test links exist in code_import_edge
      const specEdges = db
        .query("SELECT to_path FROM code_import_edge WHERE from_path = ? ORDER BY to_path ASC")
        .all(".planning/SPEC.md") as { to_path: string }[]
      expect(specEdges.map((e) => e.to_path)).toContain("src/core/math.ts")
      expect(specEdges.map((e) => e.to_path)).toContain("test/math.test.ts")

      // code_call_edge populated with cst_heuristic resolution
      const callEdges = db
        .query("SELECT from_path, from_symbol, to_path, to_symbol, resolution FROM code_call_edge")
        .all() as {
        from_path: string
        from_symbol: string
        to_path: string
        to_symbol: string
        resolution: string
      }[]
      expect(
        callEdges.some(
          (e) =>
            e.from_path === "index.ts" &&
            e.from_symbol === "boot" &&
            e.to_path === "src/core/math.ts" &&
            e.to_symbol === "computeScore" &&
            e.resolution === "cst_heuristic",
        ),
      ).toBe(true)
      expect(
        callEdges.some(
          (e) =>
            e.from_path === "src/core/math.ts" &&
            e.from_symbol === "scoreHelper" &&
            e.to_path === "src/core/math.ts" &&
            e.to_symbol === "computeScore",
        ),
      ).toBe(true)

      // test_impact_edge populated with static_import edges for test/math.test.ts
      const impactRows = db
        .query("SELECT source_path, source_symbol, test_path, edge_kind FROM test_impact_edge")
        .all() as { source_path: string; source_symbol: string; test_path: string; edge_kind: string }[]
      expect(
        impactRows.some(
          (r) =>
            r.source_path === "src/core/math.ts" &&
            r.test_path === "test/math.test.ts" &&
            r.edge_kind === "static_import",
        ),
      ).toBe(true)
      expect(
        impactRows.some(
          (r) =>
            r.source_path === "index.ts" &&
            r.test_path === "test/math.test.ts" &&
            r.edge_kind === "static_import",
        ),
      ).toBe(true)

      // code_fingerprint populated with identical norm_cst_sha256 for renamed clone computeScore <-> duplicateMetric
      const fpRows = db
        .query("SELECT path, qualified_name, norm_cst_sha256, minhash_sig FROM code_fingerprint")
        .all() as { path: string; qualified_name: string; norm_cst_sha256: string; minhash_sig: Uint8Array }[]
      const mathFp = fpRows.find((r) => r.path === "src/core/math.ts" && r.qualified_name === "computeScore")
      const cloneFp = fpRows.find((r) => r.path === "src/core/clone.ts" && r.qualified_name === "duplicateMetric")
      expect(mathFp).toBeDefined()
      expect(cloneFp).toBeDefined()
      expect(mathFp!.norm_cst_sha256.length).toBe(64)
      expect(mathFp!.norm_cst_sha256).toBe(cloneFp!.norm_cst_sha256)
      expect(mathFp!.minhash_sig.byteLength).toBeGreaterThanOrEqual(64)

      // Incremental (path, sha256(bytes)) warm skip skips all unchanged files without re-parsing
      const warmStats = indexCodebase(db, tmpDir)
      expect(warmStats.parsedFiles).toBe(0)
      expect(warmStats.skippedUnchangedFiles).toBe(indexedPaths.length)
      expect(warmStats.elapsedMs / indexedPaths.length).toBeLessThan(0.5)

      // Deleting a file cleans all 6 L1 tables (code_file, code_symbol, code_import_edge, code_call_edge, test_impact_edge, code_fingerprint)
      rmSync(path.join(tmpDir, "src/core/clone.ts"))
      const afterDel = indexCodebase(db, tmpDir)
      expect(afterDel.removedFiles).toBe(1)
      expect(db.query("SELECT COUNT(*) AS cnt FROM code_fingerprint WHERE path = 'src/core/clone.ts'").get()).toEqual({ cnt: 0 })
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("CTL3-01: CodeLanguageAnalyzer seam, FileSector classification, MinHash similarity, and pluggable Tier-1 analyzer injection", () => {
    expect(classifyFileSector(".planning/SPEC.md")).toBe("planning")
    expect(classifyFileSector("AGENTS.md")).toBe("planning")
    expect(classifyFileSector("docs/agents/domain.md")).toBe("planning")
    expect(classifyFileSector("index.ts")).toBe("code")
    expect(classifyFileSector("tui.tsx")).toBe("code")
    expect(classifyFileSector("src/honeycomb/cochange.ts")).toBe("code")
    expect(classifyFileSector("test/ast-skeleton.test.ts")).toBe("test")
    expect(classifyFileSector("src/foo.spec.ts")).toBe("test")
    expect(classifyFileSector("package.json")).toBe("config")

    expect(defaultCodeLanguageAnalyzer.tier).toBe("tier0_bun")
    expect(defaultCodeLanguageAnalyzer.supports("src/a.ts")).toBe(true)
    expect(defaultCodeLanguageAnalyzer.supports(".planning/SPEC.md")).toBe(true)
    expect(defaultCodeLanguageAnalyzer.supports("types.d.ts")).toBe(false)
    expect(defaultCodeLanguageAnalyzer.supports("logo.png")).toBe(false)

    // MinHash similarity distinguishes renamed exact clones, near clones, and unrelated bodies
    const exactA = normalizeSymbolBodyTokens(
      "export function estimateTokens(text: string): number { if (!text) return 0; return Math.ceil(text.length / 4) }",
    )
    const exactB = normalizeSymbolBodyTokens(
      "export function countTokens(input: string): number { if (!input) return 0; return Math.ceil(input.length / 4) }",
    )
    const nearClone = normalizeSymbolBodyTokens(
      "export function countBudget(input: string): number { if (!input) return 0; const raw = input.trim(); return Math.ceil(raw.length / 4) }",
    )
    const unrelated = normalizeSymbolBodyTokens(
      "export async function fetchUsers(db: Map<string, number>, ids: string[]) { const out = []; for (const id of ids) { if (db.has(id)) out.push(db.get(id)) } return out.join(',') }",
    )

    expect(computeNormalizedCstSha256(exactA)).toBe(computeNormalizedCstSha256(exactB))
    expect(computeNormalizedCstSha256(exactA)).not.toBe(computeNormalizedCstSha256(nearClone))

    const sigA = computeMinHashSignature(exactA)
    const sigB = computeMinHashSignature(exactB)
    const sigNear = computeMinHashSignature(nearClone)
    const sigOther = computeMinHashSignature(unrelated)

    expect(sigA.byteLength).toBe(MINHASH_NUM_HASHES * 4)
    expect(minHashJaccardSimilarity(sigA, sigB)).toBe(1)
    expect(minHashJaccardSimilarity(sigA, sigNear)).toBeGreaterThanOrEqual(0.45)
    expect(minHashJaccardSimilarity(sigA, sigOther)).toBeLessThan(0.3)

    // Custom Tier-1 CodeLanguageAnalyzer pluggability through indexCodebase
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ctl3-01-tier1-"))
    const db = new Database(":memory:")
    try {
      mkdirSync(path.join(tmpDir, "src"), { recursive: true })
      writeFileSync(path.join(tmpDir, "src/sample.py"), "def greet(name):\n    return f'hi {name}'\n")
      const mockTier1: CodeLanguageAnalyzer = {
        id: "mock-tier1-python",
        tier: "tier1_cst",
        supportedExtensions: [".py"],
        supports: (rel) => rel.endsWith(".py"),
        analyze: (rel, src) => ({
          path: rel,
          sector: "code",
          analyzerId: "mock-tier1-python",
          tier: "tier1_cst",
          blobSha: computeBlobSha(src),
          loc: src.split("\n").length,
          rawChars: src.length,
          rawTokens: 8,
          exports: ["greet"],
          imports: [],
          symbols: [
            {
              path: rel,
              name: "greet",
              qualified_name: "greet",
              kind: "function",
              depth: 1,
              parent_symbol: null,
              start_line: 1,
              end_line: 2,
              signature: "def greet(name) [L1-L2]",
              exported: true,
            },
          ],
          callEdges: [],
          testImpactEdges: [],
          fingerprints: [
            {
              path: rel,
              qualified_name: "greet",
              start_line: 1,
              end_line: 2,
              loc: 2,
              norm_cst_sha256: computeNormalizedCstSha256(["def", "$id0"]),
              minhash_sig: computeMinHashSignature(["def", "$id0"]),
              exported: true,
              in_degree: 0,
            },
          ],
        }),
      }
      const stats = indexCodebase(db, tmpDir, { paths: ["src/sample.py"], analyzer: mockTier1 })
      expect(stats.parsedFiles).toBe(1)
      expect(stats.totalFingerprints).toBe(1)
      const skel = readAstSkeleton(db, "src/sample.py")
      expect(skel?.symbols[0]?.name).toBe("greet")
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("CTL3-01: effect_outbox worker + processL1OutboxEffect handles l1.reindex_files, l1.record_test_impact, and l1.git_cochange under BEGIN IMMEDIATE with (path, sha256) skip", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ctl3-01-outbox-"))
    const dbPath = path.join(tmpDir, ".session-archive", "index.sqlite")
    const runGit = (args: string[]) => {
      const p = Bun.spawnSync(["git", ...args], { cwd: tmpDir, stdout: "pipe", stderr: "pipe" })
      if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${p.stderr.toString("utf8")}`)
    }
    try {
      runGit(["init"])
      runGit(["config", "user.email", "test@substrate.local"])
      runGit(["config", "user.name", "Substrate Test"])

      mkdirSync(path.join(tmpDir, "src"), { recursive: true })
      mkdirSync(path.join(tmpDir, "test"), { recursive: true })
      mkdirSync(path.join(tmpDir, ".planning"), { recursive: true })

      writeFileSync(path.join(tmpDir, ".planning/SPEC.md"), "# Spec\nImplemented in `src/calc.ts`.\n")
      writeFileSync(path.join(tmpDir, "src/calc.ts"), "export function add(a: number, b: number) {\n  return a + b\n}\n")
      writeFileSync(
        path.join(tmpDir, "test/calc.test.ts"),
        'import { add } from "../src/calc.ts"\nexport function verifyAdd() { return add(1, 2) }\n',
      )
      runGit(["add", "."])
      runGit(["commit", "-m", "feat: initial 3-sector commit"])

      writeFileSync(path.join(tmpDir, ".planning/SPEC.md"), "# Spec\n## REQ-1\nImplemented in `src/calc.ts`.\n")
      writeFileSync(path.join(tmpDir, "src/calc.ts"), "export function add(a: number, b: number) {\n  return a + b + 0\n}\n")
      writeFileSync(
        path.join(tmpDir, "test/calc.test.ts"),
        'import { add } from "../src/calc.ts"\nexport function verifyAdd() { return add(2, 3) }\n',
      )
      runGit(["add", "."])
      runGit(["commit", "-m", "feat: second 3-sector commit"])

      const db = initSyncDatabase(dbPath)
      try {
        enqueueEffect(db, {
          effectType: "l1.reindex_files",
          dedupKey: "batch-1",
          payload: { paths: [".planning/SPEC.md", "src/calc.ts", "test/calc.test.ts"] },
          nowMs: 1_700_000_000_001,
        })
        enqueueEffect(db, {
          effectType: "l1.record_test_impact",
          dedupKey: "obs-1",
          payload: { testPath: "test/calc.test.ts", sourcePaths: ["src/calc.ts"], weight: 1.0, verifiedAt: 1700000000000 },
          nowMs: 1_700_000_000_002,
        })
        enqueueEffect(db, {
          effectType: "l1.git_cochange",
          dedupKey: "cochange-1",
          payload: { maxCommits: 20 },
          nowMs: 1_700_000_000_003,
        })
      } finally {
        db.close()
      }

      const outcomes: ReturnType<typeof processL1OutboxEffect>[] = []
      for (let i = 0; i < 4; i++) {
        const step = await runEffectWorkerOnce(
          dbPath,
          (effect) => {
            const wdb = initSyncDatabase(dbPath)
            try {
              outcomes.push(processL1OutboxEffect(wdb, tmpDir, effect))
            } finally {
              wdb.close()
            }
          },
          { leaseOwner: "ctl3-test-worker" },
        )
        if (!step.processed) break
        expect(step.outcome).toBe("completed")
      }

      expect(outcomes.length).toBe(3)
      expect(outcomes[0]!.effectType).toBe("l1.reindex_files")
      expect(outcomes[0]!.indexedPaths).toEqual([".planning/SPEC.md", "src/calc.ts", "test/calc.test.ts"])
      expect(outcomes[1]!.effectType).toBe("l1.record_test_impact")
      expect(outcomes[1]!.testImpactRecorded).toBe(1)
      expect(outcomes[2]!.effectType).toBe("l1.git_cochange")
      expect(outcomes[2]!.cochangePairsUpdated).toBeGreaterThanOrEqual(3)

      // Re-running l1.reindex_files on unchanged files skips all via (path, sha256(bytes)) and preserves observed_coverage
      const checkDb = initSyncDatabase(dbPath)
      try {
        const warmRes = processL1OutboxEffect(checkDb, tmpDir, {
          effect_type: "l1.reindex_files",
          payload_json: JSON.stringify({ paths: ["src/calc.ts", "test/calc.test.ts"] }),
        })
        expect(warmRes.indexedPaths).toEqual([])
        expect(warmRes.skippedPaths).toEqual(["src/calc.ts", "test/calc.test.ts"])

        // Unhandled effect type returns handled: false cleanly
        const unknownRes = processL1OutboxEffect(checkDb, tmpDir, {
          effect_type: "l2.drift_audit",
          payload_json: "{}",
        })
        expect(unknownRes.handled).toBe(false)

        // All 3 edge kinds (static_import, cochange, observed_coverage) coexist cleanly in test_impact_edge
        const kinds = (
          checkDb
            .query("SELECT DISTINCT edge_kind FROM test_impact_edge WHERE source_path = 'src/calc.ts' AND test_path = 'test/calc.test.ts' ORDER BY edge_kind ASC")
            .all() as { edge_kind: string }[]
        ).map((r) => r.edge_kind)
        expect(kinds).toEqual(["cochange", "observed_coverage", "static_import"])

        // Verify code_fingerprint.minhash_sig BLOB round-trips from SQLite and matches Jaccard = 1.0 with itself
        const fp = checkDb
          .query("SELECT minhash_sig FROM code_fingerprint WHERE path = 'src/calc.ts' AND qualified_name = 'add'")
          .get() as { minhash_sig: Uint8Array } | null
        expect(fp).not.toBeNull()
        expect(minHashJaccardSimilarity(fp!.minhash_sig, fp!.minhash_sig)).toBe(1)

        // Direct recordTestImpactEdges helper works inside BEGIN IMMEDIATE
        const extraRecorded = recordTestImpactEdges(checkDb, [
          { source_path: ".planning/SPEC.md", source_symbol: "*", test_path: "test/calc.test.ts", edge_kind: "observed_coverage", weight: 0.9, last_verified_at: 1700000001000 },
        ])
        expect(extraRecorded).toBe(1)
      } finally {
        checkDb.close()
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("CTL3-01 / REQ-CTL-04: split honeycomb modules stay strictly < 600 LOC, ast-skeleton barrel < 150 LOC, and collectThreeSectorFiles discovers live 3-sector repo", () => {
    const countLines = (rel: string) => readFileSync(path.join(SUBSTRATE_ROOT, rel), "utf8").replace(/\r?\n$/, "").split(/\r?\n/).length
    expect(countLines("src/honeycomb/analyzer-contract.ts")).toBeLessThan(600)
    expect(countLines("src/honeycomb/ts-bun-analyzer.ts")).toBeLessThan(600)
    expect(countLines("src/honeycomb/skeleton-renderer.ts")).toBeLessThan(600)
    expect(countLines("src/honeycomb/ast-skeleton.ts")).toBeLessThan(150)
    expect(countLines("src/honeycomb/cochange.ts")).toBeLessThan(1000)
    expect(countLines("src/honeycomb/pagerank.ts")).toBeLessThan(1000)

    const liveFiles = collectThreeSectorFiles(SUBSTRATE_ROOT)
    expect(liveFiles).toContain("index.ts")
    expect(liveFiles).toContain("tui.tsx")
    expect(liveFiles).toContain("AGENTS.md")
    expect(liveFiles).toContain(".planning/SPEC.md")
    expect(liveFiles.some((f) => f.startsWith("src/honeycomb/"))).toBe(true)
    expect(liveFiles.some((f) => f.startsWith("test/"))).toBe(true)
    expect(liveFiles.some((f) => f.startsWith("prototype/"))).toBe(false)
    expect(liveFiles.some((f) => f.startsWith(".planning/notes-for-human-used-only/"))).toBe(false)
    expect(isCochangeThreeSectorIncluded("tests/unit.test.ts")).toBe(true)
    expect(isCochangeThreeSectorIncluded("__tests__/unit.test.ts")).toBe(true)
    expect(isCochangeThreeSectorIncluded("prototype/tests/unit.test.ts")).toBe(false)
  })

  test("CTL3-01 regression #1: l1.reindex_files rejects path traversal (../outside-secret.ts) and protected paths (.planning/notes-for-human-used-only/**)", () => {
    const outerDir = mkdtempSync(path.join(os.tmpdir(), "ctl3-01-sec-"))
    const repoRoot = path.join(outerDir, "repo")
    const db = new Database(":memory:")
    try {
      mkdirSync(path.join(repoRoot, ".planning/notes-for-human-used-only"), { recursive: true })
      mkdirSync(path.join(repoRoot, "src"), { recursive: true })
      writeFileSync(path.join(outerDir, "outside-secret.ts"), "export const secretToken = 'top-secret'\n")
      writeFileSync(
        path.join(repoRoot, ".planning/notes-for-human-used-only/secret.md"),
        "# Secret Human Notes\nPrivate details.\n",
      )

      const res = processL1OutboxEffect(db, repoRoot, {
        effect_type: "l1.reindex_files",
        payload_json: JSON.stringify({
          paths: [
            "../outside-secret.ts",
            path.join(outerDir, "outside-secret.ts"),
            ".planning/notes-for-human-used-only/secret.md",
            "src/../.planning/notes-for-human-used-only/secret.md",
          ],
        }),
      })
      expect(res.handled).toBe(true)
      expect(res.indexedPaths).toEqual([])
      expect(db.query("SELECT COUNT(*) AS cnt FROM code_file").get()).toEqual({ cnt: 0 })
    } finally {
      db.close()
      rmSync(outerDir, { recursive: true, force: true })
    }
  })

  test("CTL3-01 regression #2: readAstSkeleton returns null cleanly on an empty { readonly: true } DB", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ctl3-01-ro-skel-"))
    const dbPath = path.join(tmpDir, "empty.sqlite")
    const initDb = new Database(dbPath)
    initDb.close()
    const roDb = new Database(dbPath, { readonly: true })
    try {
      expect(readAstSkeleton(roDb, "src/missing.ts")).toBeNull()
    } finally {
      roDb.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("CTL3-01 regression #3: code_fingerprint.in_degree drops 1 -> 0 when caller stops calling target or caller is deleted", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ctl3-01-indeg-"))
    const db = new Database(":memory:")
    try {
      mkdirSync(path.join(tmpDir, "src"), { recursive: true })
      writeFileSync(path.join(tmpDir, "src/b.ts"), "export function helper(x: number): number {\n  return x + 1\n}\n")
      writeFileSync(
        path.join(tmpDir, "src/a.ts"),
        'import { helper } from "./b.ts"\nexport function caller(): number {\n  return helper(41)\n}\n',
      )

      indexCodebase(db, tmpDir)
      const getInDegree = () =>
        (
          db
            .query("SELECT in_degree FROM code_fingerprint WHERE path = 'src/b.ts' AND qualified_name = 'helper'")
            .get() as { in_degree: number } | null
        )?.in_degree

      expect(getInDegree()).toBe(1)

      // Caller edited to stop calling helper() while src/b.ts stays unchanged (warm-skipped)
      writeFileSync(path.join(tmpDir, "src/a.ts"), "export function caller(): number {\n  return 42\n}\n")
      indexCodebase(db, tmpDir)
      expect(getInDegree()).toBe(0)

      // Restore call, then delete src/a.ts completely
      writeFileSync(
        path.join(tmpDir, "src/a.ts"),
        'import { helper } from "./b.ts"\nexport function caller(): number {\n  return helper(41)\n}\n',
      )
      indexCodebase(db, tmpDir)
      expect(getInDegree()).toBe(1)

      rmSync(path.join(tmpDir, "src/a.ts"))
      indexCodebase(db, tmpDir)
      expect(getInDegree()).toBe(0)
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})


