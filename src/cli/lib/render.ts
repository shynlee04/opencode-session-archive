import { budgetPromptSection, estimateTokens, sanitizeHumanText } from "../../core/index.ts"

export interface CliCommandOutcome {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export const ORIENT_TOKEN_CEILING = 600
export const WARMUP_MAIN_TOKEN_CEILING = 500
export const WARMUP_SUBAGENT_TOKEN_CEILING = 450
export const SEARCH_TOKEN_CEILING = 800
export const TRAVERSE_TOKEN_CEILING = 800
export const IMPACT_TOKEN_CEILING = 800
export const RECORD_TOKEN_CEILING = 300

export function clampTokenBudget(requested: number | undefined, ceiling: number, floor = 64): number {
  if (requested === undefined || !Number.isFinite(requested)) return ceiling
  return Math.max(floor, Math.min(ceiling, Math.trunc(requested)))
}

export function serializeBudgetedJson(
  payload: Record<string, unknown>,
  maxTokens: number,
  shrinkSteps: ReadonlyArray<() => boolean>,
): { readonly json: string; readonly tokenEstimate: number; readonly truncated: boolean } {
  let truncated = false
  const render = (est: number, isTrunc: boolean): string => {
    const out = { ...payload, truncated: isTrunc, token_estimate: est }
    return `${JSON.stringify(out)}\n`
  }

  let candidate = render(maxTokens, false)
  while (estimateTokens(candidate) > maxTokens) {
    let shrank = false
    for (const step of shrinkSteps) {
      if (step()) {
        shrank = true
        truncated = true
        break
      }
    }
    if (!shrank) break
    candidate = render(estimateTokens(candidate), truncated)
  }

  let tokenEstimate = estimateTokens(candidate)
  let finalText = render(tokenEstimate, truncated)
  for (let i = 0; i < 2; i += 1) {
    const nextEst = estimateTokens(finalText)
    if (nextEst === tokenEstimate) break
    tokenEstimate = nextEst
    finalText = render(tokenEstimate, truncated)
  }

  if (estimateTokens(finalText) > maxTokens) {
    truncated = true
    const minimal = {
      ...(payload.project_id !== undefined ? { project_id: payload.project_id } : {}),
      ...(payload.bootstrapped !== undefined ? { bootstrapped: payload.bootstrapped } : {}),
      ...(payload.ok !== undefined ? { ok: payload.ok } : {}),
      ...(payload.id !== undefined ? { id: payload.id } : {}),
      truncated: true,
      token_estimate: 0,
    }
    const baseText = `${JSON.stringify(minimal)}\n`
    const finalEst = estimateTokens(baseText)
    finalText = `${JSON.stringify({ ...minimal, token_estimate: finalEst })}\n`
    tokenEstimate = estimateTokens(finalText)
  }

  return { json: finalText, tokenEstimate, truncated }
}

export function renderBudgetedText(lines: readonly string[], maxTokens: number): {
  readonly text: string
  readonly tokenEstimate: number
  readonly truncated: boolean
} {
  const raw = lines.join("\n").trim()
  const budgeted = budgetPromptSection(raw, maxTokens)
  const text = budgeted.text.endsWith("\n") ? budgeted.text : `${budgeted.text}\n`
  return {
    text,
    tokenEstimate: estimateTokens(text),
    truncated: budgeted.truncated,
  }
}

export function renderCliError(error: unknown, asJson: boolean): {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
} {
  const errObj = error instanceof Error ? error : new Error(String(error))
  const code =
    typeof (errObj as Error & { code?: unknown }).code === "string"
      ? ((errObj as Error & { code: string }).code)
      : "CLI_ERROR"
  const field =
    typeof (errObj as Error & { field?: unknown }).field === "string"
      ? ((errObj as Error & { field: string }).field)
      : undefined
  const message = sanitizeHumanText(errObj.message) || errObj.name

  if (asJson) {
    const payload = { ok: false, error: { code, message, ...(field ? { field } : {}) } }
    return {
      exitCode: 1,
      stdout: "",
      stderr: `${JSON.stringify(payload)}\n`,
    }
  }
  return {
    exitCode: 1,
    stdout: "",
    stderr: `Error [${code}]: ${message}\n`,
  }
}

export function formatImpactOutputLines(opts: {
  readonly projectId: string
  readonly targetPaths: readonly string[]
  readonly modules: ReadonlyArray<{ name: string; root_path: string; test_commands: string[]; contracts?: string[] }>
  readonly constraints: ReadonlyArray<{ rel_path: string; verdict: string; summary: string }>
  readonly callers: ReadonlyArray<{ from_module: string; to_module: string; edge_kind: string }>
  readonly cochange: ReadonlyArray<{ source: string; neighbor: string; co_commits: number; probability: number }>
  readonly receipts: ReadonlyArray<{ receipt_id: string; command: string; outcome: string; is_stale: number }>
  readonly patterns: ReadonlyArray<{ pattern_id: string; category: string; fix_rule: string }>
  readonly warnings: ReadonlyArray<{ rel_path: string; verdict: string; summary: string }>
  readonly docs: ReadonlyArray<{ rel_path: string; kind: string; freshness: string }>
}): string[] {
  return [
    `Impact (${opts.projectId}): targets=${opts.targetPaths.join(", ")}`,
    ...opts.modules.map((m) => `Module ${m.name} (${m.root_path}) tests=${m.test_commands.join("; ") || "none"}${m.contracts?.length ? ` contracts=${m.contracts.join(", ")}` : ""}`),
    ...opts.constraints.map((c) => `Constraint ${c.rel_path} [${c.verdict}]: ${c.summary}`),
    ...opts.callers.map((e) => `Caller [${e.edge_kind}]: ${e.from_module} -> ${e.to_module}`),
    ...opts.cochange.map((c) => `Co-change: ${c.source} <-> ${c.neighbor} (${c.co_commits} commits, p=${c.probability})`),
    ...opts.receipts.map((r) => `Receipt ${r.receipt_id}: ${r.command} [${r.is_stale === 1 ? "Outdated" : r.outcome}]`),
    ...opts.patterns.map((p) => `Pattern ${p.pattern_id} (${p.category}): ${p.fix_rule}`),
    ...opts.warnings.map((w) => `WARN ${w.verdict}: ${w.rel_path} (${w.summary})`),
    ...opts.docs.map((d) => `Doc ${d.rel_path} [${d.kind}/${d.freshness}]`),
  ]
}
