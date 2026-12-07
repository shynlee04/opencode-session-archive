/** @jsxImportSource solid-js */
import type { ComposerPill, ComposerPillMenuProps, ComposerPillProps, ComposerPillView, Context, IpcClient } from "@opencode/plugin/gui"
import { For, Show, createMemo, createSignal } from "solid-js"
import {
  evaluateStageBoundaryAutoSplit,
  sanitizeHumanMarkdown,
  sanitizeHumanText,
  scrubPortableText,
  type E4AutoSplitEvaluation,
  type HandoffAttachmentRef,
  type HandoffDeliverableItem,
  type PivotKind,
} from "../../../core/index.ts"
import type {
  DaemonIpc,
  HubResponse,
  SessionTrajectoryDto,
  SessionTrajectoryResponse,
  StageHandoffAttachment,
} from "./ipc-contract.ts"
import { sanitizeScrubbedError } from "./response-mappers.ts"

export interface CreateComposerPillOptions {
  readonly ctx: Context
  readonly ipc: IpcClient<typeof DaemonIpc.spec> | undefined
  readonly getHubSnapshot: (directory: string) => HubResponse | undefined
  readonly getTrajectorySnapshot: (sessionId: string, directory: string) => SessionTrajectoryResponse | undefined
  readonly onRefresh: () => void
}

interface MatchedRunInfo {
  readonly runId: string | null
  readonly workstreamId: string | null
  readonly status: string
  readonly harness: string
  readonly modelRef: string
  readonly stepCount: number
  readonly newerCommits: number
  readonly externalOverlapRatio: number
  readonly precedentInvalidated: boolean
}

interface ModelPickChoice {
  readonly providerID: string
  readonly modelID: string
  readonly variant?: string
}

interface PromptFileAttachment {
  readonly uri: string
  readonly source: {
    readonly type: "uri"
    readonly uri: string
  }
  readonly name: string
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const readStr = (obj: Record<string, unknown>, key: string): string => (typeof obj[key] === "string" ? obj[key] : "")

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
      if (isCompactionMessage(m)) compactionEpochs += 1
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

function parsePivotKind(raw: string): PivotKind | undefined {
  if (raw === "initial" || raw === "refine" || raw === "pivot" || raw === "reject" || raw === "approve" || raw === "steer") {
    return raw
  }
  return undefined
}

const IDLE_TURN_STATUSES = new Set(["completed", "idle", "waiting_human"])
const DRAFT_PATH_TOKEN_RE = /(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+|[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|sql|json|md|toml|yaml|yml))/g

function computeDraftTargetsNewSlice(draftText: string, sessionPaths: readonly string[]): boolean {
  const targets = draftText.match(DRAFT_PATH_TOKEN_RE) ?? []
  if (targets.length === 0 || sessionPaths.length === 0) return false
  const known = new Set(sessionPaths.map((p) => p.trim()).filter(Boolean))
  return targets.some((t) => !known.has(t))
}

function resolveMatchedFromTrajectory(
  traj: SessionTrajectoryDto | null,
  hub: HubResponse | undefined,
  metadata: unknown,
): MatchedRunInfo {
  const metaRec = isRecord(metadata) ? metadata : null
  const metaSteward = metaRec && isRecord(metaRec.steward) ? metaRec.steward : null
  const metaHarness = (metaSteward ? readStr(metaSteward, "harness") : "") || (metaRec ? readStr(metaRec, "harness") : "")

  const runId = traj?.runId || null
  const activeStaleness = hub?.active_staleness
  const affectedByStaleness = Boolean(
    activeStaleness &&
      activeStaleness.verdict !== "VALID" &&
      (activeStaleness.affected_run_ids.length === 0 ||
        (runId !== null && activeStaleness.affected_run_ids.includes(runId)) ||
        (traj?.foreignBridge?.foreignRunId !== undefined &&
          activeStaleness.affected_run_ids.includes(traj.foreignBridge.foreignRunId))),
  )
  const newerCommits = affectedByStaleness && activeStaleness ? activeStaleness.newer_commits : 0
  const precedentInvalidated = Boolean(affectedByStaleness && activeStaleness?.verdict === "PRECEDENT_INVALIDATED")
  const externalOverlapRatio =
    affectedByStaleness && (activeStaleness?.verdict === "PARTIAL_DRIFT" || activeStaleness?.verdict === "PRECEDENT_INVALIDATED")
      ? 0.5
      : 0

  const resolvedHarness =
    traj?.foreignBridge?.foreignHarness?.trim() ||
    (traj?.harness && traj.harness.toLowerCase() !== "opencode" ? traj.harness : "") ||
    metaHarness ||
    traj?.harness ||
    ""

  return {
    runId,
    workstreamId: traj?.workstreamId ?? null,
    status: (traj?.status ?? "").trim().toLowerCase(),
    harness: resolvedHarness,
    modelRef: traj?.modelRef ?? "",
    stepCount: traj ? traj.turns.length + traj.totalSubagents : 0,
    newerCommits,
    externalOverlapRatio,
    precedentInvalidated,
  }
}

function evaluateSessionSplit(
  props: ComposerPillProps,
  hub: HubResponse | undefined,
  trajRes: SessionTrajectoryResponse | undefined,
): {
  readonly evaluation: E4AutoSplitEvaluation
  readonly matched: MatchedRunInfo
  readonly projectId: string | null
  readonly repoName: string
  readonly modelLabel: string
} {
  const sCtx = readSessionContext(props)
  const traj = trajRes?.state === "active" && trajRes.trajectory ? trajRes.trajectory : null
  const matched = resolveMatchedFromTrajectory(traj, hub, sCtx.metadata)

  const projectRec = hub?.project && isRecord(hub.project) ? hub.project : null
  const projectId = traj?.projectId || (projectRec ? readStr(projectRec, "project_id") || null : null) || (trajRes?.project_id || null)
  const repoName = (projectRec ? readStr(projectRec, "name") : "") || trajRes?.pulse?.repoName || "repository"
  const branch = traj?.branch ?? (projectRec ? readStr(projectRec, "default_branch") || null : null)
  const headSha = traj?.headSha ?? (projectRec ? readStr(projectRec, "last_head_sha") || null : null)

  const deltaPaths = (hub?.material_deltas ?? []).map((d) => readStr(d, "rel_path")).filter(Boolean)
  const commits = traj?.commits ?? []
  const commitPaths = commits.flatMap((c) => c.paths)
  const recentCommits = commits.slice(0, 3).map((c) => `${c.shortSha} ${c.summary}`.trim()).filter(Boolean)
  const pitfalls = (hub?.patterns ?? []).slice(0, 3).map((p) => readStr(p, "fix_rule")).filter(Boolean)

  const turns = traj?.turns ?? []
  const latestTurn = turns.at(-1)
  const latestPivot = latestTurn ? parsePivotKind(latestTurn.pivotKind) : undefined
  const intentPivots = turns
    .filter((t) => t.pivotKind === "pivot" || t.pivotKind === "reject" || t.pivotKind === "steer")
    .map((t) => t.promptHeadline || t.inputPrompt)
    .filter(Boolean)
    .slice(-3)

  const allSubagents = turns.flatMap((t) => t.subagents)
  const completedSubagents = allSubagents.filter((s) => s.status.toLowerCase() === "completed")
  const deliverables: HandoffDeliverableItem[] = completedSubagents.slice(0, 4).map((sub) => ({
    dispatchId: sub.dispatchId,
    role: sub.role || "subagent",
    modelRef: sub.modelRef,
    taskTitle: sub.title,
    promptAnchor: sub.inputPrompt,
    cardPath: sub.deliverableCardPath || "deliverables/summary.md",
    verdict: sub.status,
  }))

  const matchedLoops = turns.flatMap((t) => t.loops)
  const stageFrom = matchedLoops.at(-1)?.stage ?? "implement"
  const passedLoop = matchedLoops.some((l) => l.exitGateStatus.toLowerCase() === "passed")
  const closeoutVerified = Boolean(hub?.closeout_gate && isRecord(hub.closeout_gate) && hub.closeout_gate.verified === true)
  const healthStatus = hub?.receipt_health && isRecord(hub.receipt_health) ? readStr(hub.receipt_health, "status") : ""
  const hasPassingGateReceipt = healthStatus === "pass" || closeoutVerified
  const hasClosureSignal = closeoutVerified || passedLoop || stageFrom === "verify" || stageFrom === "commit" || stageFrom === "uat"
  const hasMidBurstTddRed =
    deltaPaths.length > 0 &&
    !closeoutVerified &&
    matchedLoops.some((l) => {
      const exitStatus = l.exitGateStatus.toLowerCase()
      return l.loopKind.toLowerCase() === "tdd" && (exitStatus === "failed" || exitStatus === "open")
    })

  const atomicCommitCount = commits.length
  const turnIdle =
    (matched.runId !== null && IDLE_TURN_STATUSES.has(matched.status)) ||
    (matched.status !== "running" && matched.status !== "compacting" && atomicCommitCount > 0)

  const attachments: HandoffAttachmentRef[] = []
  const draftText = props.screen.composer.text()
  const sessionPaths = [...deltaPaths, ...(traj?.touchedFiles ?? []), ...commitPaths]
  const draftTargetsNewSlice = computeDraftTargetsNewSlice(draftText, sessionPaths)
  const compModel = props.screen.composer.model()
  const modelLabel = compModel
    ? `${compModel.providerID}/${compModel.modelID}${compModel.variant ? `#${compModel.variant}` : ""}`
    : matched.modelRef || "Model unset"

  const evaluation = evaluateStageBoundaryAutoSplit({
    repoName,
    branch,
    headSha,
    workstreamNamespace: traj?.workstreamTitle ? `${repoName}/${traj.workstreamTitle}/${stageFrom}` : null,
    stageFrom,
    stageTo: stageFrom,
    goal: draftText.trim() || traj?.title || `Continue active work on ${repoName}`,
    mode: "interactive",
    turnIdle,
    atomicCommitCount,
    materialDirtyCount: deltaPaths.length,
    hasPassingGateReceipt,
    hasClosureSignal,
    draftTargetsNewSlice,
    ...(sessionPaths.length === 0 ? { draftHasExplicitTargets: false } : {}),
    hasMidBurstTddRed,
    majorLoopExitPassed: passedLoop,
    completedDeliverableCount: completedSubagents.length,
    stepCount: matched.stepCount,
    pivotKind: latestPivot,
    newerCommits: matched.newerCommits,
    externalOverlapRatio: matched.externalOverlapRatio,
    precedentInvalidated: matched.precedentInvalidated,
    compactionEpochs: sCtx.compactionEpochs,
    liveTokens: sCtx.liveTokens,
    activeModelContextLimit: sCtx.contextLimit,
    consecutiveFailingToolLoops: sCtx.consecutiveFailingToolLoops,
    draftText,
    sessionAndCochangePaths: sessionPaths,
    intentPivots,
    rejectedClaims: [],
    deliverables,
    recentCommits,
    unverifiedFiles: deltaPaths,
    pitfalls,
    attachments,
  })

  return { evaluation, matched, projectId, repoName, modelLabel }
}

export function buildRawHandoffPromptText(rawManifest: string, draftText: string): string {
  const trimmedDraft = draftText.trim()
  if (!trimmedDraft) return rawManifest
  if (rawManifest.includes(`## Next Turn Draft\n\n${trimmedDraft}`) || rawManifest.endsWith(trimmedDraft)) return rawManifest
  return `${rawManifest.trimEnd()}\n\n${trimmedDraft}`
}

export function filterVerifiedFileAttachments(attachments: readonly StageHandoffAttachment[] | undefined): PromptFileAttachment[] {
  if (!attachments || attachments.length === 0) return []
  return attachments
    .filter((a) => a.exists === true && a.supported === true && a.fileUri.trim().length > 0)
    .map((a) => ({ uri: a.fileUri, source: { type: "uri", uri: a.fileUri }, name: a.filename }))
}

function ComposerPillMenuBody(props: {
  readonly ctx: Context
  readonly ipc: IpcClient<typeof DaemonIpc.spec> | undefined
  readonly menuProps: ComposerPillMenuProps
  readonly getHubSnapshot: (directory: string) => HubResponse | undefined
  readonly getTrajectorySnapshot: (sessionId: string, directory: string) => SessionTrajectoryResponse | undefined
  readonly onRefresh: () => void
}) {
  const [busy, setBusy] = createSignal(false)
  const [actionError, setActionError] = createSignal<string | null>(null)
  const snapshot = createMemo(() =>
    evaluateSessionSplit(
      props.menuProps,
      props.getHubSnapshot(props.menuProps.session.directory),
      props.getTrajectorySnapshot(props.menuProps.session.id, props.menuProps.session.directory),
    ),
  )

  const handleSplitAndBundle = async () => {
    const snap = snapshot()
    const screen = props.menuProps.screen
    const session = props.menuProps.session
    const draftText = screen.composer.text()
    const scrubbedDraft = scrubPortableText(draftText, { allowSecretOnly: true })
    const compModel = screen.composer.model()
    const sCtx = readSessionContext(props.menuProps)
    setBusy(true)
    setActionError(null)
    try {
      let rawManifest = scrubPortableText(snap.evaluation.handoffManifest.manifestMarkdown, { allowSecretOnly: true })
      let fileAttachments: PromptFileAttachment[] = []
      let successorRunId: string | null = null
      if (props.ipc && snap.projectId) {
        try {
          const handoff = await props.ipc.stageHandoffPacket({
            projectId: snap.projectId,
            ...(snap.matched.workstreamId ? { workstreamId: snap.matched.workstreamId } : {}),
            createSuccessorRun: true,
            ...(snap.matched.runId ? { sourceRunId: snap.matched.runId } : {}),
            ...(snap.matched.harness ? { targetHarness: snap.matched.harness } : {}),
            goal: scrubbedDraft.trim() || `Continue active work on ${snap.repoName}`,
            ...(scrubbedDraft ? { draftText: scrubbedDraft } : {}),
            ...(compModel ? { modelRef: `${compModel.providerID}/${compModel.modelID}` } : {}),
          })
          if (handoff.ok) {
            if (typeof handoff.manifest_markdown === "string" && handoff.manifest_markdown.trim().length > 0) rawManifest = handoff.manifest_markdown
            else if (handoff.packet && typeof handoff.packet.markdown === "string") rawManifest = handoff.packet.markdown
            fileAttachments = filterVerifiedFileAttachments(handoff.attachments)
            if (handoff.successor_run_id) successorRunId = handoff.successor_run_id
          }
        } catch {
          // intentional: local handoffManifest still enables fresh linked split when daemon staging errors
        }
      }
      const metadata: Record<string, string | boolean> = {
        hivemind_linked: true,
        hivemind_verdict: snap.evaluation.verdict,
        ...(snap.projectId ? { hivemind_project_id: snap.projectId } : {}),
        ...(snap.matched.workstreamId ? { hivemind_workstream_id: snap.matched.workstreamId } : {}),
        ...(snap.matched.runId ? { hivemind_supersedes_run_id: snap.matched.runId } : {}),
        ...(successorRunId ? { hivemind_run_id: successorRunId } : {}),
      }
      const created = await session.server.client.session.create({
        location: { directory: session.directory },
        ...(compModel
          ? { model: { id: compModel.modelID, providerID: compModel.providerID, ...(compModel.variant ? { variant: compModel.variant } : {}) } }
          : {}),
        ...(sCtx.agent ? { agent: sCtx.agent } : {}),
        metadata,
      })
      props.ctx.tabs.open({ server: session.server.id, id: created.id }, { focus: true })
      const scrubbedManifest = scrubPortableText(rawManifest, { allowSecretOnly: true })
      await session.server.client.session.prompt({
        sessionID: created.id,
        text: scrubPortableText(buildRawHandoffPromptText(scrubbedManifest, scrubbedDraft), { allowSecretOnly: true }),
        ...(fileAttachments.length > 0 ? { files: fileAttachments } : {}),
      })
      screen.composer.setText("")
      props.ctx.toast.show({
        title: "Split & bundled handoff",
        description: fileAttachments.length > 0 ? `Attached ${fileAttachments.length} verified artifact(s).` : "Started fresh linked session.",
        variant: "success",
      })
      props.onRefresh()
      props.menuProps.close()
    } catch (err) {
      const msg = sanitizeScrubbedError(err instanceof Error ? err.message : String(err), "Failed to start fresh linked session; draft preserved.")
      setActionError(msg)
      props.ctx.toast.show({ title: "Split handoff failed", description: msg, variant: "error" })
    } finally {
      setBusy(false)
    }
  }

  const handleOpenFreshDraft = () => {
    const snap = snapshot()
    const scrubbedManifest = scrubPortableText(snap.evaluation.handoffManifest.manifestMarkdown, { allowSecretOnly: true })
    const scrubbedDraft = scrubPortableText(props.menuProps.screen.composer.text(), { allowSecretOnly: true })
    props.ctx.layout.draft({
      server: props.menuProps.session.server.id,
      directory: props.menuProps.session.directory,
      prompt: scrubPortableText(buildRawHandoffPromptText(scrubbedManifest, scrubbedDraft), { allowSecretOnly: true }),
    })
    props.ctx.toast.show({ title: "Opened fresh draft", description: "Raw handoff manifest staged for review.", variant: "success" })
    props.menuProps.close()
  }

  const handleContinueHereAttach = () => {
    const scrubbedManifest = scrubPortableText(snapshot().evaluation.handoffManifest.manifestMarkdown, { allowSecretOnly: true })
    props.menuProps.screen.composer.attach({
      type: "note",
      origin: props.ctx.id,
      commentID: `hm-drift-${Date.now()}`,
      label: "Drift Summary",
      title: "Session drift summary",
      subtitle: "Trajectory continuity",
      icon: "split",
      subject: sanitizeHumanMarkdown(scrubbedManifest),
      comment: "",
    })
    props.menuProps.screen.composer.focus()
    props.ctx.toast.show({ title: "Attached drift summary", description: "Added continuity note to current composer.", variant: "success" })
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
        value: { providerID: m.providerID, modelID: m.modelID, ...(m.variants[0]?.id ? { variant: m.variants[0].id } : {}) },
      }))
    } catch {
      // intentional: empty model catalog falls back to settings
    }
    if (options.length === 0) {
      props.ctx.layout.settings("steward-acp-harnesses")
      props.menuProps.close()
      return
    }
    const picked = await props.ctx.dialogs.select({ title: "Switch Harness / Model", options })
    if (picked) {
      screen.composer.setModel(picked)
      screen.composer.setVariant(picked.variant)
      props.ctx.toast.show({ title: "Switched model", description: `${picked.providerID}/${picked.modelID}`, variant: "success" })
    }
  }

  return (
    <div class="hm-composer-pill" data-verdict={snapshot().evaluation.verdict} data-testid="composer-pill-menu">
      <div class="hm-card-head">
        <span class="hm-card-title">
          {snapshot().matched.harness ? `${sanitizeHumanText(snapshot().matched.harness)} · ` : ""}
          {sanitizeHumanText(snapshot().modelLabel)}
        </span>
        <span class="hm-badge" data-tone={snapshot().evaluation.verdict === "strong_split" ? "error" : "warn"}>
          {snapshot().evaluation.verdict === "strong_split" ? "Strong split suggested" : "Split suggested"}
        </span>
      </div>
      <Show when={snapshot().evaluation.reasons.length > 0}>
        <div class="hm-harness-list">
          <For each={snapshot().evaluation.reasons}>{(reason) => <div class="hm-muted">{sanitizeHumanText(reason)}</div>}</For>
        </div>
      </Show>
      <div class="hm-notice" data-testid="pill-unsent-image-notice">
        Sent session attachments &amp; deliverables auto-bundle; drag any unsent composer image if attached before sending
      </div>
      <Show when={actionError()}>{(msg) => <div class="hm-error-banner">{msg()}</div>}</Show>
      <div class="hm-quick-actions">
        <span data-testid="pill-send-fresh">
          <props.ctx.ui.Button variant="contrast" size="small" busy={busy()} disabled={busy()} onClick={() => void handleSplitAndBundle()}>
            Split + Bundle Handoff
          </props.ctx.ui.Button>
        </span>
        <span data-testid="pill-open-draft">
          <props.ctx.ui.Button variant="neutral" size="small" disabled={busy()} onClick={() => handleOpenFreshDraft()}>
            Open Fresh Draft
          </props.ctx.ui.Button>
        </span>
        <span data-testid="pill-continue-attach">
          <props.ctx.ui.Button variant="neutral" size="small" disabled={busy()} onClick={() => handleContinueHereAttach()}>
            Continue Here + Attach Drift Summary
          </props.ctx.ui.Button>
        </span>
        <span data-testid="pill-switch-model">
          <props.ctx.ui.Button variant="neutral" size="small" disabled={busy()} onClick={() => void handleSwitchHarnessOrModel()}>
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
      const evaluated = evaluateSessionSplit(
        input,
        options.getHubSnapshot(input.session.directory),
        options.getTrajectorySnapshot(input.session.id, input.session.directory),
      )
      if (evaluated.evaluation.verdict === "stay") return undefined
      const firstReason = sanitizeHumanText(evaluated.evaluation.reasons[0] ?? "Context or stage boundary recommends a fresh session.")
      const isStrong = evaluated.evaluation.verdict === "strong_split"
      return {
        label: isStrong ? `Split suggested: ${firstReason}` : `Check split: ${firstReason}`,
        icon: isStrong ? "warning" : "split",
        tone: isStrong ? "danger" : "warning",
        title: sanitizeHumanText(`${evaluated.matched.harness ? `${evaluated.matched.harness} · ` : ""}${evaluated.modelLabel}`),
      }
    },
    menu(input: ComposerPillMenuProps) {
      return (
        <ComposerPillMenuBody
          ctx={options.ctx}
          ipc={options.ipc}
          menuProps={input}
          getHubSnapshot={options.getHubSnapshot}
          getTrajectorySnapshot={options.getTrajectorySnapshot}
          onRefresh={options.onRefresh}
        />
      )
    },
  }
}
