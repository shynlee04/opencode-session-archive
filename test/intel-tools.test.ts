import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Database } from "bun:sqlite"
import type { Plugin } from "@opencode/plugin"
import { JIT_SKELETON_MARKER, estimateTokens } from "../src/archive/primitives.ts"
import {
  computeCodebasePageRank,
  dispatchIntelQuery,
  ensureCochangeSchema,
  ensureCodeGraphSchema,
  indexCodebase,
  initSyncDatabase,
  mineGitCochange,
  openReadOnlyIndexDatabase,
  queryIntelDrift,
  queryIntelImpact,
  queryIntelOverview,
  queryIntelSimilar,
  recordTestImpactEdges,
} from "../src/honeycomb/index.ts"
import { buildJitReadSkeletonFooterReadOnly } from "../src/opencode/lifecycle-hooks.ts"
import { runSubstrateCli } from "../src/cli.ts"
import plugin, { ValidationError } from "../src/plugin.ts"
import { addMessage, addProject, addSession, makeDbFile, makeTmpDir, PROJECT_ID } from "./helpers.ts"

function gitExec(cwd: string, args: readonly string[]): void {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Substrate Test",
      GIT_AUTHOR_EMAIL: "test@substrate.local",
      GIT_COMMITTER_NAME: "Substrate Test",
      GIT_COMMITTER_EMAIL: "test@substrate.local",
    },
  })
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString("utf8")}`)
  }
}

function makeLocFile(prefix: string, totalLines: number, importLine = ""): string {
  const lines: string[] = []
  if (importLine) lines.push(importLine)
  while (lines.length < totalLines) {
    lines.push(`const ${prefix}_${lines.length + 1} = ${lines.length + 1}`)
  }
  return `${lines.join("\n")}\n`
}

interface MockTool {
  readonly name: string
  readonly options?: { readonly namespace?: string; readonly codemode?: boolean }
  readonly execute: (input: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<{ content: unknown; metadata: Record<string, unknown> }>
}

async function setupPluginHarness(projectRoot: string) {
  const hostDir = makeTmpDir()
  const { db: hostDb, dbPath } = makeDbFile(hostDir)
  addProject(hostDb, PROJECT_ID, projectRoot)
  addSession(hostDb, { id: "ses_intel_1", directory: projectRoot, title: "CTL3-02 intel verification" })
  addMessage(hostDb, {
    id: "m1",
    session_id: "ses_intel_1",
    type: "user",
    seq: 1,
    data: { time: { created: 10 }, text: "Check code intelligence and JIT read footer." },
  })
  hostDb.close()

  const tools: MockTool[] = []
  const toolHooks = new Map<string, (event: any) => Promise<void> | void>()
  const ctx = {
    options: { dbPath },
    location: { project: { id: PROJECT_ID, canonical: projectRoot } },
    session: {
      hook: async () => ({ dispose: async () => {} }),
      context: async () => [],
      get: async (id: string) => ({ id, parentID: null }),
    },
    event: {
      subscribe: async () => ({
        [Symbol.asyncIterator]() {
          return {
            next: () => new Promise<IteratorResult<unknown>>(() => {}),
            return: async () => ({ value: undefined, done: true }),
          }
        },
      }),
    },
    rpc: { register: async () => ({ emit: () => {}, dispose: async () => {} }) },
    tool: {
      hook: async (name: string, fn: (event: any) => Promise<void> | void) => {
        toolHooks.set(name, fn)
        return { dispose: async () => {} }
      },
      transform: async (cb: (editor: any) => void) => {
        cb({
          list: () => tools,
          get: (id: string) => tools.find((t) => `${t.options?.namespace}.${t.name}` === id || t.name === id),
          namespace: () => {},
          add: (t: MockTool) => tools.push(t),
          update: () => {},
          remove: () => {},
        })
        return { dispose: async () => {} }
      },
    },
  }

  const cleanup = await plugin.setup(ctx as unknown as Plugin.Context)
  const intelTool = tools.find((t) => `${t.options?.namespace}.${t.name}` === "substrate.intel")!
  return { intelTool, toolHooks, cleanup }
}

describe("CTL3-02: Agent-only substrate.intel.{overview,impact,similar,drift} & <= 180-tok JIT read footer", () => {
  let repoRoot: string
  let dbPath: string
  let roDb: Database

  beforeAll(() => {
    repoRoot = mkdtempSync(path.join(tmpdir(), "substrate-ctl3-02-"))
    mkdirSync(path.join(repoRoot, ".planning"), { recursive: true })
    mkdirSync(path.join(repoRoot, "src", "core"), { recursive: true })
    mkdirSync(path.join(repoRoot, "src", "service"), { recursive: true })
    mkdirSync(path.join(repoRoot, "src", "api"), { recursive: true })
    mkdirSync(path.join(repoRoot, "src", "tui"), { recursive: true })
    mkdirSync(path.join(repoRoot, "src", "viewports"), { recursive: true })
    mkdirSync(path.join(repoRoot, "src", "changes"), { recursive: true })
    mkdirSync(path.join(repoRoot, "src", "honeycomb"), { recursive: true })
    mkdirSync(path.join(repoRoot, "test"), { recursive: true })

    // 1. Core hub imported by multiple consumers + tests + duplicate helpers
    writeFileSync(
      path.join(repoRoot, "src", "core", "pricing.ts"),
      [
        "export function computeDiscountedTotal(unitPrice: number, quantity: number, rate: number): number {",
        "  const subtotal = unitPrice * quantity",
        "  const clampedRate = Math.max(0, Math.min(0.8, rate))",
        "  const discount = subtotal * clampedRate",
        "  return Math.round((subtotal - discount) * 100) / 100",
        "}",
        "",
        "export function formatCurrencyAmount(amount: number, currency: string): string {",
        "  const fixed = amount.toFixed(2)",
        "  return `${currency.toUpperCase()} ${fixed}`",
        "}",
        "",
        "export function orphanLegacyDiscount(raw: number): number {",
        "  return raw * 0.5",
        "}",
        "",
      ].join("\n"),
      "utf8",
    )

    // 2. Direct dependent (1-hop) + exact normalized clone with renamed identifiers
    writeFileSync(
      path.join(repoRoot, "src", "service", "checkout.ts"),
      [
        'import { computeDiscountedTotal, formatCurrencyAmount } from "../core/pricing.ts"',
        "",
        "export function buildCheckoutLine(price: number, qty: number, promoRate: number): string {",
        "  const total = computeDiscountedTotal(price, qty, promoRate)",
        '  return formatCurrencyAmount(total, "USD")',
        "}",
        "",
        "// Exact normalized clone of computeDiscountedTotal with different param/local names",
        "export function calculateNetOrderPrice(itemCost: number, count: number, pct: number): number {",
        "  const gross = itemCost * count",
        "  const safePct = Math.max(0, Math.min(0.8, pct))",
        "  const savings = gross * safePct",
        "  return Math.round((gross - savings) * 100) / 100",
        "}",
        "",
      ].join("\n"),
      "utf8",
    )

    // 3. 2-hop transitive dependent + near-duplicate MinHash clone (minor tweak)
    writeFileSync(
      path.join(repoRoot, "src", "api", "orders-route.ts"),
      [
        'import { buildCheckoutLine } from "../service/checkout.ts"',
        "",
        "export function handleCreateOrder(price: number, qty: number): string {",
        "  return buildCheckoutLine(price, qty, 0.15)",
        "}",
        "",
        "// Near-duplicate MinHash clone of computeDiscountedTotal (adds one guard line)",
        "export function estimateInvoiceTotal(basePrice: number, units: number, rebate: number): number {",
        "  if (units <= 0) return 0",
        "  const subtotal = basePrice * units",
        "  const clampedRate = Math.max(0, Math.min(0.8, rebate))",
        "  const discount = subtotal * clampedRate",
        "  return Math.round((subtotal - discount) * 100) / 100",
        "}",
        "",
      ].join("\n"),
      "utf8",
    )

    // 4. Root entrypoint referencing api (so handleCreateOrder is live; index.ts itself exempt from dead export)
    writeFileSync(
      path.join(repoRoot, "index.ts"),
      [
        'import { handleCreateOrder } from "./src/api/orders-route.ts"',
        "export function bootServer(): string {",
        "  return handleCreateOrder(25, 2)",
        "}",
        "",
      ].join("\n"),
      "utf8",
    )

    // 5. Real A -> B -> A import cycle
    writeFileSync(
      path.join(repoRoot, "src", "core", "cycle-a.ts"),
      [
        'import { pingB } from "./cycle-b.ts"',
        "export function pingA(n: number): number {",
        "  return n <= 0 ? 0 : pingB(n - 1)",
        "}",
        "",
      ].join("\n"),
      "utf8",
    )
    writeFileSync(
      path.join(repoRoot, "src", "core", "cycle-b.ts"),
      [
        'import { pingA } from "./cycle-a.ts"',
        "export function pingB(n: number): number {",
        "  return n <= 0 ? 1 : pingA(n - 1)",
        "}",
        "",
      ].join("\n"),
      "utf8",
    )

    // 6. Architectural boundary violation fixtures
    writeFileSync(
      path.join(repoRoot, "src", "honeycomb", "schema-ddl.ts"),
      "export function initSyncDatabase(p: string): string { return p }\n",
      "utf8",
    )
    writeFileSync(
      path.join(repoRoot, "src", "tui", "bad-ui.tsx"),
      [
        'import { Database } from "bun:sqlite"',
        'import { computeDiscountedTotal } from "../core/pricing.ts"',
        "export function renderBadUi(): number {",
        "  void Database",
        "  return computeDiscountedTotal(10, 1, 0)",
        "}",
        "",
      ].join("\n"),
      "utf8",
    )
    writeFileSync(
      path.join(repoRoot, "src", "viewports", "bad-ro.ts"),
      [
        'import { initSyncDatabase } from "../honeycomb/schema-ddl.ts"',
        "export function openWritableInViewport(): string {",
        '  return initSyncDatabase(":memory:")',
        "}",
        "",
      ].join("\n"),
      "utf8",
    )
    writeFileSync(
      path.join(repoRoot, "src", "changes", "bad-host.ts"),
      [
        'import { Plugin } from "@opencode/plugin"',
        "export function touchHost(): unknown {",
        "  return Plugin",
        "}",
        "",
      ].join("\n"),
      "utf8",
    )

    // 7. Monolith fixtures (> 700 warn, >= 1000 hard) + > 1100 LOC planning doc (MUST BE EXCLUDED!)
    writeFileSync(path.join(repoRoot, "src", "core", "warn-module.ts"), makeLocFile("warnVal", 740), "utf8")
    writeFileSync(path.join(repoRoot, "src", "core", "hard-monolith.ts"), makeLocFile("hardVal", 1040), "utf8")
    writeFileSync(
      path.join(repoRoot, ".planning", "SPEC.md"),
      [
        "---",
        "id: SPEC-TEST-01",
        "---",
        "# Pricing Control Plane Spec",
        "See `src/core/pricing.ts` and `src/service/checkout.ts`.",
        ...Array.from({ length: 1150 }, (_, i) => `Requirement detail line ${i + 1} covering pricing governance.`),
      ].join("\n") + "\n",
      "utf8",
    )

    // 8. Test files: static import test, observed coverage test, co-change test
    writeFileSync(
      path.join(repoRoot, "test", "pricing-static.test.ts"),
      [
        'import { computeDiscountedTotal } from "../src/core/pricing.ts"',
        "export const checkPricing = () => computeDiscountedTotal(10, 2, 0.1)",
        "",
      ].join("\n"),
      "utf8",
    )
    writeFileSync(
      path.join(repoRoot, "test", "pricing-observed.test.ts"),
      "export const observedSuite = 'pricing-observed'\n",
      "utf8",
    )
    writeFileSync(
      path.join(repoRoot, "test", "pricing-cochange.test.ts"),
      "export const cochangeSuite = 'pricing-cochange'\n",
      "utf8",
    )

    // 9. Real git repo with 3-sector co-change commits coupling pricing.ts <-> .planning/SPEC.md <-> test/pricing-cochange.test.ts
    gitExec(repoRoot, ["init", "-q"])
    gitExec(repoRoot, ["add", "."])
    gitExec(repoRoot, ["commit", "-q", "-m", "chore: initial 3-sector repo"])

    for (let i = 1; i <= 3; i++) {
      writeFileSync(
        path.join(repoRoot, "src", "core", "pricing.ts"),
        [
          `// pricing revision ${i}`,
          "export function computeDiscountedTotal(unitPrice: number, quantity: number, rate: number): number {",
          "  const subtotal = unitPrice * quantity",
          "  const clampedRate = Math.max(0, Math.min(0.8, rate))",
          "  const discount = subtotal * clampedRate",
          "  return Math.round((subtotal - discount) * 100) / 100",
          "}",
          "",
          "export function formatCurrencyAmount(amount: number, currency: string): string {",
          "  const fixed = amount.toFixed(2)",
          "  return `${currency.toUpperCase()} ${fixed}`",
          "}",
          "",
          "export function orphanLegacyDiscount(raw: number): number {",
          "  return raw * 0.5",
          "}",
          "",
        ].join("\n"),
        "utf8",
      )
      writeFileSync(
        path.join(repoRoot, ".planning", "SPEC.md"),
        [
          "---",
          "id: SPEC-TEST-01",
          "---",
          `# Pricing Control Plane Spec (rev ${i})`,
          "See `src/core/pricing.ts` and `src/service/checkout.ts`.",
          ...Array.from({ length: 1150 }, (_, j) => `Requirement detail line ${j + 1} rev ${i}.`),
        ].join("\n") + "\n",
        "utf8",
      )
      writeFileSync(
        path.join(repoRoot, "test", "pricing-cochange.test.ts"),
        `export const cochangeSuite = 'pricing-cochange-rev-${i}'\n`,
        "utf8",
      )
      gitExec(repoRoot, ["add", "src/core/pricing.ts", ".planning/SPEC.md", "test/pricing-cochange.test.ts"])
      gitExec(repoRoot, ["commit", "-q", "-m", `feat: update pricing + spec + cochange test rev ${i}`])
    }

    // 10. Index into real .session-archive/index.sqlite, compute PageRank, mine cochange, record observed coverage
    dbPath = path.join(repoRoot, ".session-archive", "index.sqlite")
    const rwDb = initSyncDatabase(dbPath)
    try {
      ensureCodeGraphSchema(rwDb)
      ensureCochangeSchema(rwDb)
      indexCodebase(rwDb, repoRoot)
      computeCodebasePageRank(rwDb)
      mineGitCochange(rwDb, repoRoot)
      recordTestImpactEdges(
        rwDb,
        [
          {
            source_path: "src/core/pricing.ts",
            source_symbol: "computeDiscountedTotal",
            test_path: "test/pricing-observed.test.ts",
            edge_kind: "observed_coverage",
            weight: 1.0,
            last_verified_at: Date.now(),
          },
        ],
        repoRoot,
      )
    } finally {
      rwDb.close()
    }

    roDb = openReadOnlyIndexDatabase(dbPath)
  })

  afterAll(() => {
    roDb?.close()
    if (repoRoot) rmSync(repoRoot, { recursive: true, force: true })
  })

  test("1. intel.overview returns 3-sector PageRank hubs + [path:L1-L2] spans strictly <= maxTokens and truncated: true when tight", () => {
    const full = queryIntelOverview(roDb, { maxTokens: 800, rootDir: repoRoot })
    expect(full.action).toBe("overview")
    expect(full.data.indexed).toBe(true)
    expect(full.tokens).toBeLessThanOrEqual(800)
    expect(estimateTokens(full.markdown)).toBeLessThanOrEqual(800)
    expect(full.data.sectorSummary.code).toBeGreaterThan(0)
    expect(full.data.sectorSummary.test).toBeGreaterThan(0)
    expect(full.data.sectorSummary.planning).toBeGreaterThan(0)
    expect(full.data.hubs.length).toBeGreaterThan(0)
    expect(full.markdown).toContain("src/core/pricing.ts")
    expect(full.markdown).toMatch(/\[src\/core\/pricing\.ts:L\d+-L\d+\]/)

    const tight = queryIntelOverview(roDb, { maxTokens: 30, rootDir: repoRoot })
    expect(tight.truncated).toBe(true)
    expect(tight.tokens).toBeLessThanOrEqual(30)
    expect(estimateTokens(tight.markdown)).toBeLessThanOrEqual(30)

    // Cold/empty read-only DB returns honest unindexed overview without throwing or writing
    const cold = queryIntelOverview(null, { maxTokens: 200 })
    expect(cold.data.indexed).toBe(false)
    expect(cold.tokens).toBeLessThanOrEqual(200)
    expect(cold.markdown).toContain("unindexed")
  })

  test("2. intel.impact returns minimal impacted tests ranked observed_coverage > static_import > cochange, 2-hop blast radius, 3-sector hidden cochange, and throws ValidationError on empty paths", () => {
    expect(() => queryIntelImpact(roDb, { paths: [] })).toThrow(ValidationError)
    expect(() => queryIntelImpact(roDb, {})).toThrow(ValidationError)

    const res = queryIntelImpact(roDb, {
      paths: ["src/core/pricing.ts"],
      symbol: "computeDiscountedTotal",
      rootDir: repoRoot,
      maxTokens: 600,
    })

    expect(res.action).toBe("impact")
    expect(res.tokens).toBeLessThanOrEqual(600)
    expect(estimateTokens(res.markdown)).toBeLessThanOrEqual(600)

    // Minimal impacted test ranking: observed_coverage > static_import > cochange
    const testPaths = res.data.impactedTests.map((t) => t.testPath)
    expect(testPaths).toContain("test/pricing-observed.test.ts")
    expect(testPaths).toContain("test/pricing-static.test.ts")
    expect(testPaths).toContain("test/pricing-cochange.test.ts")
    expect(testPaths.indexOf("test/pricing-observed.test.ts")).toBeLessThan(testPaths.indexOf("test/pricing-static.test.ts"))
    expect(testPaths.indexOf("test/pricing-static.test.ts")).toBeLessThan(testPaths.indexOf("test/pricing-cochange.test.ts"))
    expect(res.data.testCommand).toContain("bun test")
    expect(res.data.testCommand).toContain("test/pricing-observed.test.ts")

    // 2-hop blast radius: 1-hop checkout.ts -> 2-hop orders-route.ts
    expect(res.data.directDependents.some((d) => d.path === "src/service/checkout.ts")).toBe(true)
    expect(res.data.hop2Dependents.some((d) => d.path === "src/api/orders-route.ts")).toBe(true)
    expect(res.data.callers.some((c) => c.fromPath === "src/service/checkout.ts" && c.toSymbol === "computeDiscountedTotal")).toBe(true)

    // 3-sector co-change including .planning/SPEC.md
    expect(res.data.cochange.some((c) => c.path === ".planning/SPEC.md" && c.sector === "planning")).toBe(true)
    expect(res.markdown).toMatch(/\[src\/service\/checkout\.ts:L\d+-L\d+\]/)
    expect(res.markdown).toContain(".planning/SPEC.md")
    expect(res.markdown).toContain("bun test")

    // Tight maxTokens cap must set truncated: true and never exceed budget
    const tight = queryIntelImpact(roDb, { paths: ["src/core/pricing.ts"], maxTokens: 25 })
    expect(tight.truncated).toBe(true)
    expect(tight.tokens).toBeLessThanOrEqual(25)
    expect(estimateTokens(tight.markdown)).toBeLessThanOrEqual(25)
  })

  test("3. intel.similar catches exact normalized CST clones (norm_cst_sha256) and near-duplicate MinHash helpers across files", () => {
    const res = queryIntelSimilar(roDb, {
      symbolName: "computeDiscountedTotal",
      threshold: 0.45,
      maxTokens: 600,
    })

    expect(res.action).toBe("similar")
    expect(res.tokens).toBeLessThanOrEqual(600)
    expect(estimateTokens(res.markdown)).toBeLessThanOrEqual(600)

    // Exact normalized clone with renamed vars in src/service/checkout.ts
    const exactMatch = res.data.matches.find(
      (m) => m.path === "src/service/checkout.ts" && m.qualifiedName === "calculateNetOrderPrice",
    )
    expect(exactMatch).toBeDefined()
    expect(exactMatch!.matchKind).toBe("exact_cst")
    expect(exactMatch!.similarity).toBe(1)

    // Near-duplicate MinHash helper in src/api/orders-route.ts
    const nearMatch = res.data.matches.find(
      (m) => m.path === "src/api/orders-route.ts" && m.qualifiedName === "estimateInvoiceTotal",
    )
    expect(nearMatch).toBeDefined()
    expect(nearMatch!.matchKind).toBe("minhash")
    expect(nearMatch!.similarity).toBeGreaterThanOrEqual(0.45)

    expect(res.markdown).toMatch(/\[src\/service\/checkout\.ts:L\d+-L\d+\]/)
    expect(res.markdown).toMatch(/\[src\/api\/orders-route\.ts:L\d+-L\d+\]/)

    // Repo-wide cluster scan without symbolName also discovers the exact clone cluster
    const repoWide = queryIntelSimilar(roDb, { threshold: 0.55, maxTokens: 600 })
    expect(repoWide.data.clusters.some((c) => c.matchKind === "exact_cst" && c.members.length >= 2)).toBe(true)

    // Pre-authoring codeSnippet duplicate check + path-scoped duplicate scan
    const snippetCheck = queryIntelSimilar(roDb, {
      codeSnippet: [
        "export function draftDiscount(a: number, b: number, r: number): number {",
        "  const sub = a * b",
        "  const clamped = Math.max(0, Math.min(0.8, r))",
        "  const disc = sub * clamped",
        "  return Math.round((sub - disc) * 100) / 100",
        "}",
      ].join("\n"),
      threshold: 0.45,
      maxTokens: 600,
    })
    expect(snippetCheck.data.matches.some((m) => m.path === "src/core/pricing.ts" && m.matchKind === "exact_cst")).toBe(true)

    const pathScoped = queryIntelSimilar(roDb, { path: "src/core/pricing.ts", threshold: 0.45, maxTokens: 600 })
    expect(pathScoped.data.matches.some((m) => m.path === "src/service/checkout.ts" && m.qualifiedName === "calculateNetOrderPrice")).toBe(true)

    const tight = queryIntelSimilar(roDb, { symbolName: "computeDiscountedTotal", threshold: 0.45, maxTokens: 20 })
    expect(tight.truncated).toBe(true)
    expect(tight.tokens).toBeLessThanOrEqual(20)
    expect(estimateTokens(tight.markdown)).toBeLessThanOrEqual(20)
  })

  test("4. intel.drift catches boundary violations, A->B->A import cycles, >700 / >=1000 LOC monoliths (sparing planning docs), and dead exports", () => {
    const res = queryIntelDrift(roDb, { rootDir: repoRoot, maxTokens: 800 })
    expect(res.action).toBe("drift")
    expect(res.tokens).toBeLessThanOrEqual(800)
    expect(estimateTokens(res.markdown)).toBeLessThanOrEqual(800)

    // (a) Architectural boundary violations
    expect(
      res.data.boundaryViolations.some((v) => v.rule === "tui-forbidden-import" && v.path === "src/tui/bad-ui.tsx" && v.target === "bun:sqlite"),
    ).toBe(true)
    expect(
      res.data.boundaryViolations.some((v) => v.rule === "readonly-writable-db-import" && v.path === "src/viewports/bad-ro.ts"),
    ).toBe(true)
    expect(
      res.data.boundaryViolations.some((v) => v.rule === "non-opencode-runtime-import" && v.path === "src/changes/bad-host.ts"),
    ).toBe(true)

    // (b) Import cycles (cycle-a.ts -> cycle-b.ts -> cycle-a.ts)
    expect(
      res.data.importCycles.some((c) => c.cycle.includes("src/core/cycle-a.ts") && c.cycle.includes("src/core/cycle-b.ts")),
    ).toBe(true)

    // (c) > 700 LOC warn & >= 1,000 LOC hard monoliths (sparing .planning/SPEC.md!)
    expect(res.data.monoliths.some((m) => m.path === "src/core/hard-monolith.ts" && m.severity === "high" && m.loc >= 1000)).toBe(true)
    expect(res.data.monoliths.some((m) => m.path === "src/core/warn-module.ts" && m.severity === "warn" && m.loc > 700 && m.loc < 1000)).toBe(true)
    expect(res.data.monoliths.some((m) => m.path === ".planning/SPEC.md")).toBe(false)

    // (d) Dead exports (orphanLegacyDiscount flagged; used computeDiscountedTotal & entrypoint bootServer NOT flagged)
    expect(res.data.deadExports.some((d) => d.path === "src/core/pricing.ts" && d.qualifiedName === "orphanLegacyDiscount")).toBe(true)
    expect(res.data.deadExports.some((d) => d.path === "src/core/pricing.ts" && d.qualifiedName === "computeDiscountedTotal")).toBe(false)
    expect(res.data.deadExports.some((d) => d.path === "index.ts")).toBe(false)

    // Tight maxTokens cap
    const tight = queryIntelDrift(roDb, { rootDir: repoRoot, maxTokens: 25 })
    expect(tight.truncated).toBe(true)
    expect(tight.tokens).toBeLessThanOrEqual(25)
    expect(estimateTokens(tight.markdown)).toBeLessThanOrEqual(25)
  })

  test("5. dispatchIntelQuery and substrate.intel tool throw typed ValidationError on unknown action ('bogus') and stay strictly read-only", async () => {
    expect(() => dispatchIntelQuery(roDb, "bogus")).toThrow(ValidationError)

    const mtimeBefore = statSync(dbPath).mtimeMs
    const { intelTool, toolHooks, cleanup } = await setupPluginHarness(repoRoot)
    const toolCtx = { sessionID: "ses_intel_1" }

    try {
      await expect(intelTool.execute({ action: "bogus" }, toolCtx)).rejects.toBeInstanceOf(ValidationError)
      await expect(intelTool.execute({ action: "impact", paths: [] }, toolCtx)).rejects.toBeInstanceOf(ValidationError)
      await expect(intelTool.execute({ action: "impact" }, toolCtx)).rejects.toBeInstanceOf(ValidationError)

      const impactRes = await intelTool.execute(
        { action: "impact", paths: ["src/core/pricing.ts"], symbol: "computeDiscountedTotal", maxTokens: 500 },
        toolCtx,
      )
      expect(impactRes.metadata.ok).toBe(true)
      expect(typeof impactRes.metadata.tokens).toBe("number")
      expect(typeof impactRes.metadata.truncated).toBe("boolean")
      expect(estimateTokens(String(impactRes.content))).toBeLessThanOrEqual(500)
      expect(String(impactRes.content)).toContain("test/pricing-observed.test.ts")
      expect(String(impactRes.content)).toContain(".planning/SPEC.md")

      const similarRes = await intelTool.execute(
        { action: "similar", symbolName: "computeDiscountedTotal", threshold: 0.45, maxTokens: 500 },
        toolCtx,
      )
      expect(similarRes.metadata.ok).toBe(true)
      expect(String(similarRes.content)).toContain("calculateNetOrderPrice")
      expect(estimateTokens(String(similarRes.content))).toBeLessThanOrEqual(500)

      const driftRes = await intelTool.execute({ action: "drift", maxTokens: 500 }, toolCtx)
      expect(driftRes.metadata.ok).toBe(true)
      expect(String(driftRes.content)).toContain("src/tui/bad-ui.tsx")
      expect(String(driftRes.content)).toContain("src/core/hard-monolith.ts")
      expect(estimateTokens(String(driftRes.content))).toBeLessThanOrEqual(500)

      // 6. execute.after appends <= 180-tok --- [substrate.jit-skeleton] --- footer once (idempotent) with [Lstart-Lend] + git_cochange hints
      const pricingAbs = path.join(repoRoot, "src", "core", "pricing.ts")
      const afterEvent = {
        tool: "read",
        sessionID: "ses_intel_1",
        agent: "build",
        messageID: "m_jit_1",
        id: "call_jit_1",
        input: { filePath: pricingAbs, offset: 1, limit: 6 },
        status: "completed" as const,
        result: {
          content: [
            `Read file ${pricingAbs}, lines 1-6 (of 17)`,
            "1: // pricing revision 3",
            "2: export function computeDiscountedTotal(unitPrice: number, quantity: number, rate: number): number {",
            "[Output truncated. Continue reading with offset: 7]",
          ].join("\n"),
        },
      }
      await toolHooks.get("execute.after")!(afterEvent)
      const onceText = String(afterEvent.result.content)
      expect(onceText).toContain(JIT_SKELETON_MARKER)
      expect(onceText).toContain("substrate.jit-skeleton")
      const footer = onceText.slice(onceText.indexOf(JIT_SKELETON_MARKER))
      expect(estimateTokens(footer)).toBeLessThanOrEqual(180)
      expect(footer).toMatch(/\[L\d+-L\d+\]/)
      expect(footer).toContain("cochange:")
      expect(footer).toContain(".planning/SPEC.md")
      expect(footer).toContain("substrate.intel")

      // Idempotent on re-run: JIT_SKELETON_MARKER never appended twice
      await toolHooks.get("execute.after")!(afterEvent)
      const twiceText = String(afterEvent.result.content)
      expect(twiceText).toBe(onceText)
      expect(twiceText.split(JIT_SKELETON_MARKER).length - 1).toBe(1)

      // Long path + cochange footer still strictly <= 180 tokens
      const directFooter = buildJitReadSkeletonFooterReadOnly(roDb, repoRoot, "src/core/pricing.ts", {
        startLine: 1,
        endLine: 4,
        totalLines: 17,
        isTruncated: true,
      })
      expect(directFooter).not.toBeNull()
      expect(estimateTokens(directFooter!)).toBeLessThanOrEqual(180)

      // Strictly read-only: index.sqlite was never written or touched
      expect(existsSync(dbPath)).toBe(true)
      expect(statSync(dbPath).mtimeMs).toBe(mtimeBefore)
    } finally {
      if (typeof cleanup === "function") await cleanup()
    }
  })

  test("6. SPEC-1: intel.similar filters 1-line const/type literals, scans full behavioral MinHash set, caps markdown members <= 6, fixes path-only mode, and propagates truncated", () => {
    const simRoot = mkdtempSync(path.join(tmpdir(), "substrate-ctl3-02-sim-"))
    try {
      mkdirSync(path.join(simRoot, "src", "a"), { recursive: true })
      mkdirSync(path.join(simRoot, "src", "b"), { recursive: true })
      mkdirSync(path.join(simRoot, "src", "z"), { recursive: true })

      // 40 1-line const literals + 10 1-line type aliases in alphabetically early files (> 250 total symbols before src/z/)
      const earlyConsts = [
        ...Array.from({ length: 260 }, (_, i) => `export const LITERAL_CONST_${i} = ${i}`),
        ...Array.from({ length: 20 }, (_, i) => `export type AliasType_${i} = string`),
      ].join("\n") + "\n"
      writeFileSync(path.join(simRoot, "src", "a", "consts.ts"), earlyConsts, "utf8")

      // Small 3-line helper clone pair in src/b/small.ts
      writeFileSync(
        path.join(simRoot, "src", "b", "small.ts"),
        [
          "export function tinyAddA(x: number): number {",
          "  return x + 1",
          "}",
          "",
          "export function tinyAddB(y: number): number {",
          "  return y + 1",
          "}",
          "",
        ].join("\n"),
        "utf8",
      )

      // Real multi-line duplicate helper functions in src/z/helper.ts (alphabetically past index 250!)
      writeFileSync(
        path.join(simRoot, "src", "z", "helper.ts"),
        [
          ...Array.from({ length: 16 }, (_, i) => `export const Z_FLAG_${i} = ${i}`),
          "",
          "export function computeOrderWeight(items: number[], tare: number, factor: number): number {",
          "  let sum = tare",
          "  for (const item of items) {",
          "    const adjusted = Math.max(0, item) * factor",
          "    sum += adjusted",
          "  }",
          "  return Math.round(sum * 100) / 100",
          "}",
          "",
          "export function calculateShipmentWeight(boxes: number[], base: number, mult: number): number {",
          "  let total = base",
          "  for (const box of boxes) {",
          "    const scaled = Math.max(0, box) * mult",
          "    total += scaled",
          "  }",
          "  return Math.round(total * 100) / 100",
          "}",
          "",
        ].join("\n"),
        "utf8",
      )

      // Near-duplicate MinHash helper in src/z/helper-near.ts
      writeFileSync(
        path.join(simRoot, "src", "z", "helper-near.ts"),
        [
          "export function estimatePackageWeight(units: number[], offset: number, scale: number): number {",
          "  if (units.length === 0) return offset",
          "  let total = offset",
          "  for (const unit of units) {",
          "    const scaled = Math.max(0, unit) * scale",
          "    total += scaled",
          "  }",
          "  return Math.round(total * 100) / 100",
          "}",
          "",
        ].join("\n"),
        "utf8",
      )

      // 8-member substantive clone cluster to test <= 6 rendered members + (+2 more) + truncated: true
      for (let i = 0; i < 8; i++) {
        writeFileSync(
          path.join(simRoot, "src", "z", `cluster-${i}.ts`),
          [
            `export function normalizeInvoicePayload_${i}(a: number, b: number, tax: number): number {`,
            "  const base = Math.max(0, a) + Math.max(0, b)",
            "  const clampedTax = Math.min(0.5, Math.max(0, tax))",
            "  const gross = base * (1 + clampedTax)",
            "  const rounded = Math.round(gross * 100) / 100",
            "  return rounded > 0 ? rounded : 0",
            "}",
            "",
          ].join("\n"),
          "utf8",
        )
      }

      const simDbPath = path.join(simRoot, ".session-archive", "index.sqlite")
      const simRw = initSyncDatabase(simDbPath)
      try {
        ensureCodeGraphSchema(simRw)
        indexCodebase(simRw, simRoot)
      } finally {
        simRw.close()
      }

      const simRo = openReadOnlyIndexDatabase(simDbPath)
      try {
        const repoWide = queryIntelSimilar(simRo, { threshold: 0.45, maxTokens: 1200 })
        expect(repoWide.data.matches.some((m) => m.qualifiedName.startsWith("LITERAL_CONST_"))).toBe(false)
        expect(repoWide.data.matches.some((m) => m.qualifiedName.startsWith("AliasType_"))).toBe(false)
        expect(repoWide.data.matches.some((m) => m.qualifiedName.startsWith("Z_FLAG_"))).toBe(false)

        // Real multi-line duplicates in src/z/helper.ts + near-duplicate in src/z/helper-near.ts are surfaced
        expect(
          repoWide.data.clusters.some(
            (c) =>
              c.matchKind === "exact_cst" &&
              c.members.some((m) => m.qualifiedName === "computeOrderWeight") &&
              c.members.some((m) => m.qualifiedName === "calculateShipmentWeight"),
          ),
        ).toBe(true)
        expect(
          repoWide.data.clusters.some(
            (c) =>
              c.matchKind === "minhash" &&
              c.members.some((m) => m.qualifiedName === "estimatePackageWeight") &&
              c.members.some((m) => m.path === "src/z/helper.ts"),
          ),
        ).toBe(true)

        // Substantive multi-line clones rank ahead of small 3-line declarations
        const helperIdx = repoWide.data.clusters.findIndex((c) => c.members.some((m) => m.qualifiedName === "computeOrderWeight"))
        const tinyIdx = repoWide.data.clusters.findIndex((c) => c.members.some((m) => m.qualifiedName === "tinyAddA"))
        expect(helperIdx).toBeGreaterThanOrEqual(0)
        expect(tinyIdx).toBeGreaterThan(helperIdx)

        // Rendered markdown caps 8-member cluster to <= 6 + (+2 more) and marks truncated: true
        expect(repoWide.markdown).toContain("(+2 more)")
        expect(repoWide.truncated).toBe(true)

        // path-only mode on src/z/helper.ts (which has 16 constants ahead of 2 helpers) does NOT drop the 2 helpers
        const pathHelper = queryIntelSimilar(simRo, { path: "src/z/helper.ts", threshold: 0.45, maxTokens: 800 })
        expect(pathHelper.data.matches.some((m) => m.qualifiedName === "computeOrderWeight")).toBe(true)
        expect(pathHelper.data.matches.some((m) => m.qualifiedName === "calculateShipmentWeight")).toBe(true)
        expect(pathHelper.data.matches.some((m) => m.qualifiedName.startsWith("Z_FLAG_"))).toBe(false)

        // path-only mode on near-duplicate file does NOT mislabel MinHash seed as "name_match"
        const pathNear = queryIntelSimilar(simRo, { path: "src/z/helper-near.ts", threshold: 0.45, maxTokens: 800 })
        expect(pathNear.data.matches.some((m) => m.qualifiedName === "estimatePackageWeight" && m.matchKind === "minhash")).toBe(true)
        expect(pathNear.data.matches.some((m) => m.matchKind === "name_match")).toBe(false)
      } finally {
        simRo.close()
      }

      // Fallback when code_symbol table is absent: still filters loc < 3
      const fpOnlyDb = new Database(":memory:")
      try {
        fpOnlyDb.exec(`
          CREATE TABLE code_fingerprint (
            path TEXT NOT NULL, qualified_name TEXT NOT NULL,
            start_line INTEGER NOT NULL, end_line INTEGER NOT NULL, loc INTEGER NOT NULL,
            norm_cst_sha256 TEXT NOT NULL, minhash_sig BLOB NOT NULL,
            exported INTEGER NOT NULL DEFAULT 0, in_degree INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (path, qualified_name)
          );
        `)
        const zeroSig = new Uint8Array(128)
        const ins = fpOnlyDb.query(
          "INSERT INTO code_fingerprint VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0)",
        )
        ins.run("src/a.ts", "ONE_A", 1, 1, 1, "sha_one", zeroSig)
        ins.run("src/a.ts", "ONE_B", 2, 2, 1, "sha_one", zeroSig)
        ins.run("src/b.ts", "multiA", 1, 5, 5, "sha_multi", zeroSig)
        ins.run("src/c.ts", "multiB", 1, 5, 5, "sha_multi", zeroSig)

        const fpOnly = queryIntelSimilar(fpOnlyDb, { maxTokens: 600 })
        expect(fpOnly.data.matches.some((m) => m.qualifiedName === "ONE_A")).toBe(false)
        expect(fpOnly.data.matches.some((m) => m.qualifiedName === "multiA")).toBe(true)
        expect(fpOnly.data.matches.some((m) => m.qualifiedName === "multiB")).toBe(true)
      } finally {
        fpOnlyDb.close()
      }
    } finally {
      rmSync(simRoot, { recursive: true, force: true })
    }
  })

  test("7. SPEC-2 + STD-2: intel.drift aligns Blueprint §5 boundary rules, mixed @opencode/* accuracy (with & without rootDir), barrel dead exports, and code-only monolith scope", () => {
    const driftRoot = mkdtempSync(path.join(tmpdir(), "substrate-ctl3-02-drift-"))
    try {
      mkdirSync(path.join(driftRoot, "src", "tui"), { recursive: true })
      mkdirSync(path.join(driftRoot, "src", "viewports"), { recursive: true })
      mkdirSync(path.join(driftRoot, "src", "changes"), { recursive: true })
      mkdirSync(path.join(driftRoot, "src", "honeycomb"), { recursive: true })
      mkdirSync(path.join(driftRoot, "src", "archive"), { recursive: true })
      mkdirSync(path.join(driftRoot, "src", "spine"), { recursive: true })
      mkdirSync(path.join(driftRoot, "src", "opencode"), { recursive: true })
      mkdirSync(path.join(driftRoot, "src", "core"), { recursive: true })
      mkdirSync(path.join(driftRoot, "test"), { recursive: true })

      writeFileSync(path.join(driftRoot, "index.ts"), "export const rootEntry = 1\n", "utf8")
      writeFileSync(
        path.join(driftRoot, "src", "honeycomb", "outbox-repo.ts"),
        "export function enqueueEffect(): void {}\nexport function listDeadLetterEffects(): string[] { return [] }\n",
        "utf8",
      )
      writeFileSync(
        path.join(driftRoot, "src", "honeycomb", "schema-ddl.ts"),
        "export function initSyncDatabase(): void {}\nexport function openReadOnlyIndexDatabase(): void {}\n",
        "utf8",
      )
      writeFileSync(path.join(driftRoot, "src", "archive", "index.ts"), "export function initSyncDatabase(): void {}\n", "utf8")
      writeFileSync(path.join(driftRoot, "src", "spine", "index.ts"), "export function initSyncDatabase(): void {}\n", "utf8")

      // Rule 1: UI self-imports ("hivemind-substrate", "hivemind-substrate/server") and root index barrel
      writeFileSync(
        path.join(driftRoot, "src", "tui", "self-import.tsx"),
        [
          'import { rootEntry } from "hivemind-substrate"',
          'import server from "hivemind-substrate/server"',
          'import { rootEntry as r2 } from "../../index.ts"',
          "export const uiLeak = () => [rootEntry, server, r2]",
          "",
        ].join("\n"),
        "utf8",
      )

      // Rule 2: namespace writable DB imports flagged; ensureContinuitySchema & clean read-only named imports spared
      writeFileSync(
        path.join(driftRoot, "src", "viewports", "continuity.ts"),
        "export function ensureContinuitySchema(): void {}\n",
        "utf8",
      )
      writeFileSync(
        path.join(driftRoot, "src", "viewports", "index.ts"),
        'export { ensureContinuitySchema } from "./continuity.ts"\n',
        "utf8",
      )
      writeFileSync(
        path.join(driftRoot, "src", "viewports", "ns-outbox.ts"),
        'import * as outbox from "../honeycomb/outbox-repo.ts"\nexport const badNs = () => outbox.listDeadLetterEffects()\n',
        "utf8",
      )
      writeFileSync(
        path.join(driftRoot, "src", "changes", "ns-archive.ts"),
        'import * as arch from "../archive/index.ts"\nexport const badArch = () => arch\n',
        "utf8",
      )
      writeFileSync(
        path.join(driftRoot, "src", "viewports", "ns-spine.ts"),
        'import * as spine from "../spine/index.ts"\nexport const badSpine = () => spine\n',
        "utf8",
      )
      writeFileSync(
        path.join(driftRoot, "src", "viewports", "clean-ro.ts"),
        'import { openReadOnlyIndexDatabase } from "../honeycomb/schema-ddl.ts"\nexport const okRo = () => openReadOnlyIndexDatabase()\n',
        "utf8",
      )

      // Rules 3 & 4: mixed import type + runtime @opencode/client, inline type import, and valid import type
      writeFileSync(
        path.join(driftRoot, "src", "opencode", "mixed.ts"),
        [
          'import type { Plugin } from "@opencode/plugin"',
          'import { createOpencodeClient } from "@opencode/client"',
          "export type P = Plugin",
          "export const make = () => createOpencodeClient()",
          "",
        ].join("\n"),
        "utf8",
      )
      writeFileSync(
        path.join(driftRoot, "src", "opencode", "inline-type.ts"),
        [
          'import { type Plugin } from "@opencode/plugin"',
          "export type InlineP = Plugin",
          "",
        ].join("\n"),
        "utf8",
      )
      writeFileSync(
        path.join(driftRoot, "src", "changes", "type-only.ts"),
        [
          'import type { Plugin } from "@opencode/plugin"',
          "export type AllowedType = Plugin",
          "",
        ].join("\n"),
        "utf8",
      )

      // Non-index.ts barrel re-exporting a leaf module should spare leaf exports from deadExports
      writeFileSync(
        path.join(driftRoot, "src", "archive", "valve-impl.ts"),
        "export function reExportedValveHelper(): number { return 42 }\n",
        "utf8",
      )
      writeFileSync(
        path.join(driftRoot, "src", "archive", "valve.ts"),
        'export * from "./valve-impl.ts"\n',
        "utf8",
      )

      // Large test suite (>= 1,000 LOC) must be spared from monolith alerts
      writeFileSync(path.join(driftRoot, "test", "large-suite.test.ts"), makeLocFile("testCase", 1050), "utf8")

      // > 20 dead exports to verify extraTruncated propagation on drift
      const deadBag = Array.from({ length: 24 }, (_, i) => `export function unusedDeadFn_${i}(): number { return ${i} }`).join("\n") + "\n"
      writeFileSync(path.join(driftRoot, "src", "core", "dead-bag.ts"), deadBag, "utf8")

      const driftDbPath = path.join(driftRoot, ".session-archive", "index.sqlite")
      const driftRw = initSyncDatabase(driftDbPath)
      try {
        ensureCodeGraphSchema(driftRw)
        indexCodebase(driftRw, driftRoot)
      } finally {
        driftRw.close()
      }

      const driftRo = openReadOnlyIndexDatabase(driftDbPath)
      try {
        const res = queryIntelDrift(driftRo, { rootDir: driftRoot, maxTokens: 2000 })

        // Rule 1: UI self-imports + root index barrel
        expect(
          res.data.boundaryViolations.some((v) => v.rule === "tui-forbidden-import" && v.path === "src/tui/self-import.tsx" && v.target === "hivemind-substrate"),
        ).toBe(true)
        expect(
          res.data.boundaryViolations.some((v) => v.rule === "tui-forbidden-import" && v.path === "src/tui/self-import.tsx" && v.target === "hivemind-substrate/server"),
        ).toBe(true)
        expect(
          res.data.boundaryViolations.some((v) => v.rule === "tui-forbidden-import" && v.path === "src/tui/self-import.tsx" && v.target === "index.ts"),
        ).toBe(true)

        // Rule 2: namespace writable imports caught; ensureContinuitySchema & clean read-only named imports spared
        expect(
          res.data.boundaryViolations.some((v) => v.rule === "readonly-writable-db-import" && v.path === "src/viewports/ns-outbox.ts"),
        ).toBe(true)
        expect(
          res.data.boundaryViolations.some((v) => v.rule === "readonly-writable-db-import" && v.path === "src/changes/ns-archive.ts"),
        ).toBe(true)
        expect(
          res.data.boundaryViolations.some((v) => v.rule === "readonly-writable-db-import" && v.path === "src/viewports/ns-spine.ts"),
        ).toBe(true)
        expect(
          res.data.boundaryViolations.some((v) => v.rule === "readonly-writable-db-import" && v.path === "src/viewports/index.ts"),
        ).toBe(false)
        expect(
          res.data.boundaryViolations.some((v) => v.rule === "readonly-writable-db-import" && v.path === "src/viewports/clean-ro.ts"),
        ).toBe(false)

        // Rules 3 & 4: mixed file flags ONLY @opencode/client, NOT @opencode/plugin; inline type flagged; type-only spared
        expect(
          res.data.boundaryViolations.some((v) => v.rule === "plugin-opencode-type-only" && v.path === "src/opencode/mixed.ts" && v.target === "@opencode/client"),
        ).toBe(true)
        expect(
          res.data.boundaryViolations.some((v) => v.path === "src/opencode/mixed.ts" && v.target === "@opencode/plugin"),
        ).toBe(false)
        expect(
          res.data.boundaryViolations.some((v) => v.rule === "plugin-opencode-type-only" && v.path === "src/opencode/inline-type.ts" && v.target === "@opencode/plugin"),
        ).toBe(true)
        expect(
          res.data.boundaryViolations.some((v) => v.path === "src/changes/type-only.ts"),
        ).toBe(false)

        // Without rootDir: valid import type in src/changes/type-only.ts MUST NOT false-positive!
        const noRootRes = queryIntelDrift(driftRo, { maxTokens: 2000 })
        expect(noRootRes.data.boundaryViolations.some((v) => v.path === "src/changes/type-only.ts")).toBe(false)

        // Non-index.ts barrel re-exports spared from dead exports
        expect(res.data.deadExports.some((d) => d.path === "src/archive/valve-impl.ts" && d.qualifiedName === "reExportedValveHelper")).toBe(false)

        // Large test suite spared from monolith alerts
        expect(res.data.monoliths.some((m) => m.path === "test/large-suite.test.ts")).toBe(false)

        // > 20 dead exports triggers truncated: true even when maxTokens is generous
        expect(res.data.deadExports.length).toBeGreaterThan(20)
        expect(res.truncated).toBe(true)
      } finally {
        driftRo.close()
      }
    } finally {
      rmSync(driftRoot, { recursive: true, force: true })
    }
  })

  test("8. STD-1 + SPEC-4: loud ValidationError on invalid numeric/string/array parameters across direct queries and substrate.intel tool", async () => {
    // Invalid maxTokens (0, -1, NaN)
    for (const bad of [0, -1, Number.NaN]) {
      expect(() => queryIntelOverview(roDb, { maxTokens: bad })).toThrow(ValidationError)
      expect(() => queryIntelImpact(roDb, { paths: ["src/core/pricing.ts"], maxTokens: bad })).toThrow(ValidationError)
      expect(() => queryIntelSimilar(roDb, { maxTokens: bad })).toThrow(ValidationError)
      expect(() => queryIntelDrift(roDb, { maxTokens: bad })).toThrow(ValidationError)
    }

    // Invalid threshold (-0.1, 1.5, NaN)
    for (const bad of [-0.1, 1.5, Number.NaN]) {
      expect(() => queryIntelSimilar(roDb, { threshold: bad })).toThrow(ValidationError)
    }

    // Invalid maxFiles / maxSymbolsPerFile / warnLocThreshold / hardLocThreshold
    expect(() => queryIntelOverview(roDb, { maxFiles: Number.NaN })).toThrow(ValidationError)
    expect(() => queryIntelOverview(roDb, { maxFiles: 0 })).toThrow(ValidationError)
    expect(() => queryIntelOverview(roDb, { maxSymbolsPerFile: -2 })).toThrow(ValidationError)
    expect(() => queryIntelDrift(roDb, { warnLocThreshold: 0 })).toThrow(ValidationError)
    expect(() => queryIntelDrift(roDb, { hardLocThreshold: Number.NaN })).toThrow(ValidationError)

    // Non-string elements in paths / focusPaths
    expect(() => queryIntelImpact(roDb, { paths: ["src/core/pricing.ts", 123 as unknown as string] })).toThrow(ValidationError)
    expect(() => queryIntelOverview(roDb, { focusPaths: [42 as unknown as string] })).toThrow(ValidationError)

    // Tool boundary validation via substrate.intel
    const { intelTool, cleanup } = await setupPluginHarness(repoRoot)
    const toolCtx = { sessionID: "ses_intel_1" }
    try {
      await expect(intelTool.execute({ action: "overview", maxTokens: 0 }, toolCtx)).rejects.toBeInstanceOf(ValidationError)
      await expect(intelTool.execute({ action: "overview", maxTokens: -1 }, toolCtx)).rejects.toBeInstanceOf(ValidationError)
      await expect(intelTool.execute({ action: "overview", maxTokens: Number.NaN }, toolCtx)).rejects.toBeInstanceOf(ValidationError)
      await expect(intelTool.execute({ action: "similar", threshold: -0.1 }, toolCtx)).rejects.toBeInstanceOf(ValidationError)
      await expect(intelTool.execute({ action: "similar", threshold: 1.5 }, toolCtx)).rejects.toBeInstanceOf(ValidationError)
      await expect(intelTool.execute({ action: "similar", symbolName: 123 }, toolCtx)).rejects.toBeInstanceOf(ValidationError)
      await expect(intelTool.execute({ action: "similar", path: 456 }, toolCtx)).rejects.toBeInstanceOf(ValidationError)
      await expect(intelTool.execute({ action: "similar", query: true }, toolCtx)).rejects.toBeInstanceOf(ValidationError)
      await expect(intelTool.execute({ action: "similar", codeSnippet: {} }, toolCtx)).rejects.toBeInstanceOf(ValidationError)
      await expect(intelTool.execute({ action: "impact", paths: ["src/core/pricing.ts", 99] }, toolCtx)).rejects.toBeInstanceOf(ValidationError)
      await expect(intelTool.execute({ action: "impact", paths: ["src/core/pricing.ts"], symbol: 77 }, toolCtx)).rejects.toBeInstanceOf(ValidationError)
    } finally {
      if (typeof cleanup === "function") await cleanup()
    }
  })

  test("9. SPEC-3, SPEC-5, SPEC-6, STD-5, STD-6: impact symbol isolation, cochange hidden tie-break, reverse test sourcePath, JIT long-path <= 180-tok budget, and CLI intel parity", async () => {
    // (a) Explicit symbol with 0 callers does NOT fall back to unrelated whole-file callers
    const orphanImpact = queryIntelImpact(roDb, {
      paths: ["src/core/pricing.ts"],
      symbol: "orphanLegacyDiscount",
      rootDir: repoRoot,
    })
    expect(orphanImpact.data.callers).toEqual([])

    // (b) Co-change hidden tie-break & accurate reverse test sourcePath on multi-target impact
    const memDb = new Database(":memory:")
    try {
      ensureCodeGraphSchema(memDb)
      ensureCochangeSchema(memDb)
      memDb.exec(`
        INSERT INTO code_file (path, blob_sha, loc, raw_tokens, skeleton_tokens, skeleton_text, pagerank, updated_at) VALUES
          ('src/a.ts', 's1', 20, 40, 20, '', 0.5, 1),
          ('src/b.ts', 's2', 20, 40, 20, '', 0.5, 1),
          ('src/shared.ts', 's3', 20, 40, 20, '', 0.2, 1),
          ('test/only-b.test.ts', 's4', 10, 20, 10, '', 0.1, 1);
        INSERT INTO code_import_edge (from_path, to_path, specifier, symbols_json, specifiers_json, is_type_only) VALUES
          ('test/only-b.test.ts', 'src/b.ts', '../src/b.ts', '["fnB"]', '["fnB"]', 0);
        INSERT INTO git_cochange (file_a, file_b, co_commits, commits_a, commits_b, prob_a_given_b, prob_b_given_a, jaccard, has_static_edge, recent_subjects_json) VALUES
          ('src/a.ts', 'src/shared.ts', 2, 5, 5, 0.4, 0.4, 0.25, 0, '["hidden sync"]'),
          ('src/b.ts', 'src/shared.ts', 9, 10, 10, 0.9, 0.9, 0.82, 1, '["static sync"]');
      `)
      const multi = queryIntelImpact(memDb, { paths: ["src/a.ts", "src/b.ts"] })
      const testEdge = multi.data.impactedTests.find((t) => t.testPath === "test/only-b.test.ts")
      expect(testEdge).toBeDefined()
      expect(testEdge!.sourcePath).toBe("src/b.ts")

      const sharedCo = multi.data.cochange.find((c) => c.path === "src/shared.ts")
      expect(sharedCo).toBeDefined()
      expect(sharedCo!.hidden).toBe(true)
      expect(sharedCo!.targetPath).toBe("src/a.ts")

      // (c) JIT read footer on long path + 3 long cochange paths still fits >= 2 [Lstart-Lend] spans + Hint within <= 178 tok (\n\nfooter <= 180 tok)
      const longPath = "packages/deeply/nested/control-plane/src/very-long-subsystem-controller-module.ts"
      memDb.query(
        "INSERT INTO code_file (path, blob_sha, loc, raw_tokens, skeleton_tokens, skeleton_text, pagerank, updated_at) VALUES (?, 'sl', 250, 500, 100, '', 0.4, 1)",
      ).run(longPath)
      const insSym = memDb.query(
        "INSERT INTO code_symbol (path, name, qualified_name, kind, depth, parent_symbol, exported, start_line, end_line, signature, blob_sha) VALUES (?, ?, ?, 'function', 1, NULL, 1, ?, ?, '', 'sl')",
      )
      for (let i = 0; i < 6; i++) {
        insSym.run(longPath, `handleSubsystemPhase_${i}`, `handleSubsystemPhase_${i}`, 20 + i * 30, 45 + i * 30)
      }
      const insCo = memDb.query(
        "INSERT INTO git_cochange (file_a, file_b, co_commits, commits_a, commits_b, prob_a_given_b, prob_b_given_a, jaccard, has_static_edge, recent_subjects_json) VALUES (?, ?, ?, 10, 10, 0.8, 0.8, 0.6, 0, '[]')",
      )
      insCo.run(longPath, "packages/deeply/nested/control-plane/src/companion-routing-dispatcher-service-alpha.ts", 9)
      insCo.run(longPath, "packages/deeply/nested/control-plane/src/companion-routing-dispatcher-service-beta.ts", 7)
      insCo.run(longPath, "packages/deeply/nested/control-plane/src/companion-routing-dispatcher-service-gamma.ts", 5)

      const longFooter = buildJitReadSkeletonFooterReadOnly(memDb, "/tmp/unused", longPath, {
        startLine: 1,
        endLine: 10,
        totalLines: 250,
        isTruncated: true,
      })
      expect(longFooter).not.toBeNull()
      expect(estimateTokens(longFooter!)).toBeLessThanOrEqual(178)
      expect(estimateTokens(`\n\n${longFooter!}`)).toBeLessThanOrEqual(180)
      const spanMatches = longFooter!.match(/\[L\d+-L\d+\]/g) ?? []
      expect(spanMatches.length).toBeGreaterThanOrEqual(2)
      expect(longFooter!).toContain("Hint:")
    } finally {
      memDb.close()
    }

    // (d) CLI intel parity: forwards paths, symbol, and symbolName
    const cliImpact = await runSubstrateCli(
      ["intel", "impact", "--path", "src/core/pricing.ts,src/service/checkout.ts", "--symbol", "computeDiscountedTotal", "--json"],
      { projectRoot: repoRoot },
    )
    expect(cliImpact.exitCode).toBe(0)
    const impactJson = JSON.parse(cliImpact.stdout) as { data: { targets: string[]; symbol: string | null } }
    expect(impactJson.data.targets).toEqual(["src/core/pricing.ts", "src/service/checkout.ts"])
    expect(impactJson.data.symbol).toBe("computeDiscountedTotal")

    const cliSimilar = await runSubstrateCli(
      ["intel", "similar", "--symbol", "computeDiscountedTotal", "--json"],
      { projectRoot: repoRoot },
    )
    expect(cliSimilar.exitCode).toBe(0)
    const similarJson = JSON.parse(cliSimilar.stdout) as { data: { query: string | null; matches: Array<{ qualifiedName: string }> } }
    expect(similarJson.data.query).toBe("computeDiscountedTotal")
    expect(similarJson.data.matches.some((m) => m.qualifiedName === "calculateNetOrderPrice")).toBe(true)
  })
})
