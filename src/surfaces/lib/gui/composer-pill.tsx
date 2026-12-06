/** @jsxImportSource solid-js */
import type { ComposerPill, ComposerPillMenuProps, ComposerPillProps, ComposerPillView, Context, IpcClient } from "@opencode/plugin/gui"
import { For, Show, createMemo, createSignal } from "solid-js"
import { evaluateAutoSplit, sanitizeActionCopy, sanitizeHumanText, type AutoSplitEvaluation } from "../../../core/index.ts"
import type { DaemonIpc, HubResponse } from "./ipc-contract.ts"

export interface CreateComposerPillOptions {
  readonly ctx: Context
  readonly ipc: IpcClient<typeof DaemonIpc.spec> | undefined
  readonly getHubSnapshot: (directory: string) => HubResponse | undefined
  readonly onRefresh: () => void
}

interface MatchedRunInfo {
  readonly runId: string | null
  readonly harness: string
  readonly driver: string
  readonly role: string
  readonly modelRef: string
  readonly newerCommits: number
  readonly externalOverlapRatio: number
}

interface ModelPickChoice {
  readonly providerID: string
  readonly modelID: string
  readonly variant?: string
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function readStr(obj: Record<string, unknown>, key: string): string {
  const v = obj[key]
  return typeof v === "string" ? v : ""
}

function readNum(obj: Record<string, unknown>, key: string): number {
  const v = obj[key]
  return typeof v === "number" && Number.isFinite(v) ? v : 0
}

function readJsonStrArray(obj: Record<string, unknown>, key: string): string[] {
  const v = obj[key]
  if (Array.isArray(v)) {
    return v.filter((x): x is string => typeof x === "string")
  }
  if (typeof v === "string" && v.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(v)
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
    } catch {
      // intentional: malformed JSON array field falls back to empty array
      return []
    }
  }
  return []
}

function matchesSessionUri(uri: string, sessionId: string): boolean {
  if (!uri || !sessionId) return false
  return uri === sessionId || uri === `opencode://session/${sessionId}` || uri.endsWith(`/${sessionId}`)
}

function matchesRunSession(rec: Record<string, unknown>, sessionId: string): boolean {
  if (!sessionId) return false
  if (readStr(rec, "native_ref") === sessionId) return true
  return (
    matchesSessionUri(readStr(rec, "native_uri"), sessionId) ||
    matchesSessionUri(readStr(rec, "source_uri"), sessionId)
  )
}

function resolveStewardHarnessFromLinks(
  runId: string,
  baseHarness: string,
  nestedLinks: readonly Record<string, unknown>[],
  hubLinks: readonly Record<string, unknown>[],
  runById: ReadonlyMap<string, Record<string, unknown>>,
): string {
  const normalizedBase = baseHarness.trim().toLowerCase()
  if (normalizedBase && normalizedBase !== "opencode") return baseHarness
  for (const fl of nestedLinks) {
    const h = readStr(fl, "harness") || (isRecord(fl.foreign_run) ? readStr(fl.foreign_run, "harness") : "")
    if (h && h.toLowerCase() !== "opencode") return h
  }
  for (const link of hubLinks) {
    const hostId = readStr(link, "host_run_id")
    const foreignId = readStr(link, "foreign_run_id")
    if (hostId === runId) {
      const foreignRun = foreignId ? runById.get(foreignId) : undefined
      const h = readStr(link, "harness") || (foreignRun ? readStr(foreignRun, "harness") : "")
      if (h && h.toLowerCase() !== "opencode") return h
    }
    if (foreignId === runId) {
      const hostRun = hostId ? runById.get(hostId) : undefined
      const h = (hostRun ? readStr(hostRun, "harness") : "") || readStr(link, "harness")
      if (h && h.toLowerCase() !== "opencode") return h
    }
  }
  return baseHarness
}

function resolveMatchedRun(hub: HubResponse | undefined, sessionId: string, metadata: unknown): MatchedRunInfo {
  const metaRec = isRecord(metadata) ? metadata : null
  const metaSteward = metaRec && isRecord(metaRec.steward) ? metaRec.steward : null
  const metaHarness =
    (metaSteward ? readStr(metaSteward, "harness") : "") || (metaRec ? readStr(metaRec, "harness") : "")

  if (!hub) {
    return {
      runId: null,
      harness: metaHarness,
      driver: "",
      role: "",
      modelRef: "",
      newerCommits: 0,
      externalOverlapRatio: 0,
    }
  }

  const runById = new Map<string, Record<string, unknown>>()
  for (const r of hub.runs) {
    const id = readStr(r, "run_id")
    if (id) runById.set(id, r)
  }

  for (const r of hub.runs) {
    const runId = readStr(r, "run_id")
    const foreignLinks = Array.isArray(r.foreign_links) ? r.foreign_links.filter(isRecord) : []
    const matchedDirect = matchesRunSession(r, sessionId)
    const matchedForeign = foreignLinks.some((fl) => {
      if (matchesRunSession(fl, sessionId)) return true
      const fr = isRecord(fl.foreign_run) ? fl.foreign_run : null
      return fr ? matchesRunSession(fr, sessionId) : false
    })
    if (matchedDirect || matchedForeign) {
      const staleness = isRecord(r.staleness) ? r.staleness : null
      const harness =
        resolveStewardHarnessFromLinks(runId, readStr(r, "harness"), foreignLinks, hub.foreign_run_links, runById) ||
        metaHarness
      return {
        runId: runId || null,
        harness,
        driver: readStr(r, "driver"),
        role: readStr(r, "role"),
        modelRef: readStr(r, "model_ref"),
        newerCommits: staleness ? readNum(staleness, "newerCommits") : 0,
        externalOverlapRatio: staleness ? readNum(staleness, "externalOverlapRatio") : 0,
      }
    }
  }

  return {
    runId: null,
    harness: metaHarness,
    driver: "",
    role: "",
    modelRef: "",
    newerCommits: 0,
    externalOverlapRatio: 0,
  }
}

function isFailedStatusRecord(rec: Record<string, unknown>): boolean {
  if (rec.error !== undefined && rec.error !== null && rec.error !== false) return true
  const status = readStr(rec, "status").toLowerCase()
  return status === "error" || status === "failed"
}

function isCompactionMessage(msg: unknown): boolean {
  if (!isRecord(msg)) return false
  const info = isRecord(msg.info) ? msg.info : null
  const isCompaction =
    readStr(msg, "role") === "compaction" ||
    readStr(msg, "type") === "compaction" ||
    (info !== null && (readStr(info, "role") === "compaction" || readStr(info, "type") === "compaction"))
  if (!isCompaction) return false
  if (isFailedStatusRecord(msg)) return false
  if (info && isFailedStatusRecord(info)) return false
  return true
}

function readToolCallStatus(part: Record<string, unknown>): "error" | "completed" | null {
  const partType = readStr(part, "type").toLowerCase()
  const partRole = readStr(part, "role").toLowerCase()
  if (partType !== "tool" && partType !== "tool-invocation" && partRole !== "tool") return null
  const stateObj = isRecord(part.state) ? part.state : null
  const status = (stateObj ? readStr(stateObj, "status") : readStr(part, "status")).toLowerCase()
  if (status === "error" || status === "failed") return "error"
  if (status === "completed" || status === "success" || status === "ok") return "completed"
  return null
}

function countConsecutiveFailingToolLoops(messages: readonly unknown[]): number {
  let trailingFailures = 0
  const applyPart = (part: unknown): void => {
    if (!isRecord(part)) return
    const st = readToolCallStatus(part)
    if (st === "error") trailingFailures += 1
    else if (st === "completed") trailingFailures = 0
  }
  for (const m of messages) {
    if (!isRecord(m)) continue
    applyPart(m)
    if (Array.isArray(m.content)) {
      for (const item of m.content) applyPart(item)
    }
    if (Array.isArray(m.parts)) {
      for (const item of m.parts) applyPart(item)
    }
  }
  return trailingFailures
}

function readSessionContext(props: ComposerPillProps): {
  readonly contextLimit: number | undefined
  readonly liveTokens: number
  readonly compactionEpochs: number
  readonly consecutiveFailingToolLoops: number
  readonly agent: string | undefined
  readonly metadata: unknown
} {
  const sessionId = props.session.id
  const directory = props.session.directory
  const data = props.session.server.data

  let metadata: unknown = undefined
  let agent: string | undefined = undefined
  let liveTokens = 0
  try {
    const info = data.session.get(sessionId)
    if (info) {
      metadata = info.metadata
      agent = info.agent
      const tok = info.tokens
      liveTokens =
        (tok.input ?? 0) +
        (tok.output ?? 0) +
        (tok.reasoning ?? 0) +
        (tok.cache?.read ?? 0) +
        (tok.cache?.write ?? 0)
    }
  } catch {
    // intentional: session store entry may not be hydrated yet
  }

  let compactionEpochs = 0
  let consecutiveFailingToolLoops = 0
  try {
    const messages = data.session.message.list(sessionId)
    for (const m of messages) {
      if (isCompactionMessage(m)) {
        compactionEpochs += 1
      }
    }
    consecutiveFailingToolLoops = countConsecutiveFailingToolLoops(messages)
  } catch {
    // intentional: message list may not be loaded yet
  }

  const compModel = props.screen.composer.model()
  let contextLimit: number | undefined = undefined
  if (compModel) {
    try {
      const models = data.location.model.list({ directory }) ?? []
      const match = models.find(
        (m) => m.providerID === compModel.providerID && (m.modelID === compModel.modelID || m.id === compModel.modelID),
      )
      if (match && typeof match.limit?.context === "number" && Number.isFinite(match.limit.context) && match.limit.context > 0) {
        contextLimit = match.limit.context
      }
    } catch {
      // intentional: model catalog may not be loaded yet
    }
  }

  return { contextLimit, liveTokens, compactionEpochs, consecutiveFailingToolLoops, agent, metadata }
}

function evaluateSessionSplit(
  props: ComposerPillProps,
  hub: HubResponse | undefined,
): {
  readonly evaluation: AutoSplitEvaluation
  readonly matched: MatchedRunInfo
  readonly projectId: string | null
  readonly repoName: string
  readonly modelLabel: string
} {
  const sCtx = readSessionContext(props)
  const matched = resolveMatchedRun(hub, props.session.id, sCtx.metadata)
  const projectRec = hub?.project && isRecord(hub.project) ? hub.project : null
  const projectId = projectRec ? readStr(projectRec, "project_id") || null : null
  const repoName = (projectRec ? readStr(projectRec, "name") : "") || "repository"
  const branch = projectRec ? readStr(projectRec, "default_branch") || null : null
  const headSha = projectRec ? readStr(projectRec, "last_head_sha") || null : null

  const deltaPaths = (hub?.material_deltas ?? []).map((d) => readStr(d, "rel_path")).filter(Boolean)
  const commitPaths = (hub?.commit_batches ?? []).flatMap((c) => readJsonStrArray(c, "paths_json"))
  const recentCommits = (hub?.commit_batches ?? [])
    .slice(0, 3)
    .map((c) => `${readStr(c, "commit_sha").slice(0, 8)} ${readStr(c, "summary")}`.trim())
    .filter(Boolean)
  const pitfalls = (hub?.patterns ?? [])
    .slice(0, 3)
    .map((p) => readStr(p, "fix_rule"))
    .filter(Boolean)

  const draftText = props.screen.composer.text()
  const compModel = props.screen.composer.model()
  const modelLabel = compModel
    ? `${compModel.providerID}/${compModel.modelID}${compModel.variant ? `#${compModel.variant}` : ""}`
    : matched.modelRef || "Model unset"

  const evaluation = evaluateAutoSplit({
    repoName,
    branch,
    headSha,
    targetHarnessId: matched.harness || undefined,
    goal: draftText.trim() || `Continue active work on ${repoName}`,
    newerCommits: matched.newerCommits,
    externalOverlapRatio: matched.externalOverlapRatio,
    compactionEpochs: sCtx.compactionEpochs,
    liveTokens: sCtx.liveTokens,
    activeModelContextLimit: sCtx.contextLimit,
    consecutiveFailingToolLoops: sCtx.consecutiveFailingToolLoops,
    draftText,
    sessionAndCochangePaths: [...deltaPaths, ...commitPaths],
    recentCommits,
    pitfalls,
  })

  return {
    evaluation,
    matched,
    projectId,
    repoName,
    modelLabel,
  }
}

function ComposerPillMenuBody(props: {
  readonly ctx: Context
  readonly ipc: IpcClient<typeof DaemonIpc.spec> | undefined
  readonly menuProps: ComposerPillMenuProps
  readonly getHubSnapshot: (directory: string) => HubResponse | undefined
  readonly onRefresh: () => void
}) {
  const [busy, setBusy] = createSignal(false)
  const [actionError, setActionError] = createSignal<string | null>(null)

  const snapshot = createMemo(() => {
    const hub = props.getHubSnapshot(props.menuProps.session.directory)
    return evaluateSessionSplit(props.menuProps, hub)
  })

  const buildPromptPayload = (draftText: string, packetMarkdown: string): string => {
    const cleanPacket = sanitizeHumanText(packetMarkdown)
    const trimmedDraft = draftText.trim()
    return trimmedDraft ? `${cleanPacket}\n\n${trimmedDraft}` : cleanPacket
  }

  const handleSendFreshLinked = async () => {
    const snap = snapshot()
    const screen = props.menuProps.screen
    const session = props.menuProps.session
    const draftText = screen.composer.text()
    const compModel = screen.composer.model()
    const sCtx = readSessionContext(props.menuProps)

    setBusy(true)
    setActionError(null)
    try {
      let packetMarkdown = snap.evaluation.gitContinuityPacket.markdown
      let successorRunId: string | null = null

      if (props.ipc && snap.projectId) {
        try {
          const handoff = await props.ipc.stageHandoffPacket({
            projectId: snap.projectId,
            createSuccessorRun: true,
            ...(snap.matched.runId ? { sourceRunId: snap.matched.runId } : {}),
            ...(snap.matched.harness ? { targetHarness: snap.matched.harness } : {}),
            goal: draftText.trim() || `Continue active work on ${snap.repoName}`,
            ...(compModel ? { modelRef: `${compModel.providerID}/${compModel.modelID}` } : {}),
          })
          if (handoff.ok && handoff.packet && typeof handoff.packet.markdown === "string") {
            packetMarkdown = handoff.packet.markdown
          }
          if (handoff.successor_run_id) {
            successorRunId = handoff.successor_run_id
          }
        } catch {
          // intentional: local gitContinuityPacket still allows fresh linked session creation
        }
      }

      const metadata: Record<string, string | boolean> = {
        hivemind_linked: true,
        hivemind_verdict: snap.evaluation.verdict,
        ...(snap.projectId ? { hivemind_project_id: snap.projectId } : {}),
        ...(snap.matched.runId ? { hivemind_supersedes_run_id: snap.matched.runId } : {}),
        ...(successorRunId ? { hivemind_run_id: successorRunId } : {}),
      }

      const created = await session.server.client.session.create({
        location: { directory: session.directory },
        ...(compModel
          ? {
              model: {
                id: compModel.modelID,
                providerID: compModel.providerID,
                ...(compModel.variant ? { variant: compModel.variant } : {}),
              },
            }
          : {}),
        ...(sCtx.agent ? { agent: sCtx.agent } : {}),
        metadata,
      })

      props.ctx.tabs.open({ server: session.server.id, id: created.id }, { focus: true })

      await session.server.client.session.prompt({
        sessionID: created.id,
        text: buildPromptPayload(draftText, packetMarkdown),
      })

      // Clear source draft ONLY after session.prompt succeeds
      screen.composer.setText("")
      props.onRefresh()
      props.menuProps.close()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setActionError(sanitizeActionCopy(msg, "Failed to start fresh linked session; draft preserved."))
    } finally {
      setBusy(false)
    }
  }

  const handleOpenFreshDraft = () => {
    const snap = snapshot()
    const draftText = props.menuProps.screen.composer.text()
    props.ctx.layout.draft({
      server: props.menuProps.session.server.id,
      directory: props.menuProps.session.directory,
      prompt: buildPromptPayload(draftText, snap.evaluation.gitContinuityPacket.markdown),
    })
    props.menuProps.close()
  }

  const handleContinueHereAttach = () => {
    const snap = snapshot()
    const summaryText = sanitizeHumanText(snap.evaluation.gitContinuityPacket.markdown)
    props.menuProps.screen.composer.attach({
      type: "note",
      origin: props.ctx.id,
      commentID: `hm-drift-${Date.now()}`,
      label: "Drift Summary",
      title: "Repository drift summary",
      subtitle: "Git continuity",
      icon: "split",
      subject: summaryText,
      comment: "",
    })
    props.menuProps.close()
  }

  const handleSwitchHarnessOrModel = async () => {
    const session = props.menuProps.session
    const screen = props.menuProps.screen
    let options: Array<{ title: string; description: string; value: ModelPickChoice }> = []
    try {
      const models = session.server.data.location.model.list({ directory: session.directory }) ?? []
      options = models.map((m) => ({
        title: `${m.providerID}/${m.modelID}`,
        description: sanitizeHumanText(m.name),
        value: {
          providerID: m.providerID,
          modelID: m.modelID,
          ...(m.variants[0]?.id ? { variant: m.variants[0].id } : {}),
        },
      }))
    } catch {
      // intentional: empty model catalog falls back to settings or toast
    }

    if (options.length === 0) {
      props.ctx.layout.settings("steward-acp-harnesses")
      props.menuProps.close()
      return
    }

    const picked = await props.ctx.dialogs.select({
      title: "Switch Harness / Model",
      options,
    })
    if (picked) {
      screen.composer.setModel(picked)
      screen.composer.setVariant(picked.variant)
    }
  }

  return (
    <div class="hm-composer-pill" data-verdict={snapshot().evaluation.verdict} data-testid="composer-pill-menu">
      <div class="hm-card-head">
        <span class="hm-card-title">
          {snapshot().matched.harness ? `${sanitizeHumanText(snapshot().matched.harness)} · ` : ""}
          {sanitizeHumanText(snapshot().modelLabel)}
        </span>
        <span class="hm-badge" data-tone={snapshot().evaluation.verdict === "strong_split" ? "error" : "warning"}>
          {snapshot().evaluation.verdict === "strong_split" ? "Strong split suggested" : "Split suggested"}
        </span>
      </div>

      <Show when={snapshot().evaluation.reasons.length > 0}>
        <div class="hm-harness-list">
          <For each={snapshot().evaluation.reasons}>
            {(reason) => <div class="hm-muted">{sanitizeHumanText(reason)}</div>}
          </For>
        </div>
      </Show>

      <Show when={actionError()}>
        {(msg) => <div class="hm-error-banner">{msg()}</div>}
      </Show>

      <div class="hm-quick-actions">
        <span data-testid="pill-send-fresh">
          <props.ctx.ui.Button
            variant="contrast"
            size="small"
            busy={busy()}
            disabled={busy()}
            onClick={() => void handleSendFreshLinked()}
          >
            Send in Fresh Linked Session
          </props.ctx.ui.Button>
        </span>
        <span data-testid="pill-open-draft">
          <props.ctx.ui.Button
            variant="neutral"
            size="small"
            disabled={busy()}
            onClick={() => handleOpenFreshDraft()}
          >
            Open Fresh Draft
          </props.ctx.ui.Button>
        </span>
        <span data-testid="pill-continue-attach">
          <props.ctx.ui.Button
            variant="neutral"
            size="small"
            disabled={busy()}
            onClick={() => handleContinueHereAttach()}
          >
            Continue Here + Attach Drift Summary
          </props.ctx.ui.Button>
        </span>
        <span data-testid="pill-switch-model">
          <props.ctx.ui.Button
            variant="neutral"
            size="small"
            disabled={busy()}
            onClick={() => void handleSwitchHarnessOrModel()}
          >
            Switch Harness / Model
          </props.ctx.ui.Button>
        </span>
      </div>
    </div>
  )
}

export function createHivemindComposerPill(options: CreateComposerPillOptions): ComposerPill {
  return {
    id: "hivemind-autosplit",
    order: 10,
    show(input: ComposerPillProps): ComposerPillView | undefined {
      const hub = options.getHubSnapshot(input.session.directory)
      const evaluated = evaluateSessionSplit(input, hub)
      if (evaluated.evaluation.verdict === "stay") {
        return undefined
      }
      const firstReason = sanitizeHumanText(
        evaluated.evaluation.reasons[0] ?? "Context or repository drift recommends a fresh session.",
      )
      const isStrong = evaluated.evaluation.verdict === "strong_split"
      return {
        label: isStrong ? `Split suggested: ${firstReason}` : `Check split: ${firstReason}`,
        icon: isStrong ? "warning" : "split",
        tone: isStrong ? "danger" : "warning",
        title: sanitizeHumanText(
          `${evaluated.matched.harness ? `${evaluated.matched.harness} · ` : ""}${evaluated.modelLabel}`,
        ),
      }
    },
    menu(input: ComposerPillMenuProps) {
      return (
        <ComposerPillMenuBody
          ctx={options.ctx}
          ipc={options.ipc}
          menuProps={input}
          getHubSnapshot={options.getHubSnapshot}
          onRefresh={options.onRefresh}
        />
      )
    },
  }
}
