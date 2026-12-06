/** @jsxImportSource solid-js */
import type { Context, ServerRef } from "@opencode/plugin/gui"
import { For, Show, createMemo, createSignal } from "solid-js"
import { sanitizeActionCopy, sanitizeHumanText } from "../../../core/index.ts"
import type { DaemonBridgeState, RunStageAInitResponse, SetupReadinessResponse } from "./ipc-contract.ts"

export interface SetupTabProps {
  readonly ctx: Context
  readonly setup: SetupReadinessResponse | undefined
  readonly project: Record<string, unknown> | null
  readonly sessionDirectory: string
  readonly server: ServerRef | undefined
  readonly bridgeState: DaemonBridgeState | undefined
  readonly loading: boolean
  readonly error: unknown
  readonly onRetry: () => void
  readonly onStartDaemon: () => Promise<void>
  readonly onStageAInitComplete: () => void
  readonly runStageAInit: (repoPath: string, projectId?: string) => Promise<RunStageAInitResponse>
}

interface NormalizedRegistryEntry {
  readonly id: string
  readonly name: string
  readonly integrity: string
  readonly quarantined: boolean
  readonly reason: string
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function readStr(obj: Record<string, unknown>, key: string): string {
  const v = obj[key]
  return typeof v === "string" ? v : ""
}

function readBool(obj: Record<string, unknown>, key: string): boolean {
  return obj[key] === true
}

function buildSemanticBootstrapPrompt(directory: string): string {
  return [
    `Run Hivemind Stage B semantic enrichment for repository: ${directory}`,
    "",
    "1. Inspect the repository manifest modules, architecture docs, and recent commits.",
    "2. Produce semantic module descriptions, verified test commands, and architecture notes.",
    "3. Persist the validated enrichment via `hivemind ingest-map` or `hivemind_record`.",
  ].join("\n")
}

export function SetupTab(props: SetupTabProps) {
  const [stageABusy, setStageABusy] = createSignal(false)
  const [stageBBusy, setStageBBusy] = createSignal(false)
  const [statusMessage, setStatusMessage] = createSignal<string | null>(null)
  const [actionError, setActionError] = createSignal<string | null>(null)

  const errorText = createMemo(() => {
    if (props.error) {
      const msg = props.error instanceof Error ? props.error.message : String(props.error)
      return sanitizeActionCopy(msg, "Failed to load setup readiness.")
    }
    const setup = props.setup
    if (setup && !setup.ok && setup.daemonStatus !== "stopped" && setup.error) {
      return sanitizeActionCopy(setup.error, "Setup readiness check failed.")
    }
    return null
  })

  const daemonStopped = createMemo(() => {
    return props.bridgeState?.status === "stopped" || props.setup?.daemonStatus === "stopped"
  })

  const targetDirectory = createMemo(() => {
    if (props.project && isRecord(props.project)) {
      const root = readStr(props.project, "canonical_root").trim()
      if (root) return root
    }
    if (props.setup?.project && isRecord(props.setup.project)) {
      const root = readStr(props.setup.project, "canonical_root").trim()
      if (root) return root
    }
    return props.sessionDirectory
  })

  const targetProjectId = createMemo(() => {
    if (props.project && isRecord(props.project)) {
      const id = readStr(props.project, "project_id").trim()
      if (id) return id
    }
    if (props.setup?.project && isRecord(props.setup.project)) {
      const id = readStr(props.setup.project, "project_id").trim()
      if (id) return id
    }
    return undefined
  })

  const initStageLabel = createMemo(() => {
    const raw =
      (props.project && isRecord(props.project) ? readStr(props.project, "init_stage") : "") ||
      (props.setup?.project && isRecord(props.setup.project) ? readStr(props.setup.project, "init_stage") : "")
    if (raw === "B_enriched") return "Stage B enriched"
    if (raw === "A_deterministic") return "Stage A deterministic"
    return "Not initialized"
  })

  const registryEntries = createMemo<readonly NormalizedRegistryEntry[]>(() => {
    const entries = props.setup?.acp_registry.entries ?? []
    return entries.map((entry): NormalizedRegistryEntry => {
      const rawId = readStr(entry, "id") || readStr(entry, "harness_id") || "unknown"
      const rawName = readStr(entry, "name") || rawId
      const rawIntegrity =
        readStr(entry, "integrityVerdict") ||
        readStr(entry, "integrity_verdict") ||
        readStr(entry, "integrity") ||
        "unpinned-upstream"
      const quarantineObj = isRecord(entry.quarantine) ? entry.quarantine : null
      const reason =
        (quarantineObj ? readStr(quarantineObj, "reason") : "") ||
        readStr(entry, "quarantine_reason") ||
        readStr(entry, "quarantineReason")
      const quarantined =
        readBool(entry, "isQuarantined") || readBool(entry, "quarantined") || Boolean(reason)
      return {
        id: sanitizeHumanText(rawId, "unknown"),
        name: sanitizeHumanText(rawName, rawId),
        integrity: sanitizeHumanText(rawIntegrity, "unpinned-upstream"),
        quarantined,
        reason: reason ? sanitizeHumanText(reason) : "",
      }
    })
  })

  const handleDeterministicInit = async () => {
    const repoPath = targetDirectory().trim()
    if (!repoPath) {
      setActionError("No repository directory available for initialization.")
      return
    }
    setStageABusy(true)
    setActionError(null)
    setStatusMessage(null)
    try {
      const res = await props.runStageAInit(repoPath, targetProjectId())
      if (!res.ok) {
        setActionError(sanitizeActionCopy(res.error ?? "Deterministic init failed.", "Deterministic init failed."))
        return
      }
      const modCount = res.modules ?? 0
      const commitCount = res.commits_indexed ?? 0
      setStatusMessage(`Stage A complete: ${modCount} modules, ${commitCount} commits indexed.`)
      props.onStageAInitComplete()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setActionError(sanitizeActionCopy(msg, "Deterministic init failed."))
    } finally {
      setStageABusy(false)
    }
  }

  const handleSemanticBootstrap = async () => {
    const server = props.server
    const directory = targetDirectory().trim()
    if (!server || !directory) {
      setActionError("No connected OpenCode server or repository directory available.")
      return
    }
    setStageBBusy(true)
    setActionError(null)
    setStatusMessage(null)
    try {
      const created = await server.client.session.create({
        location: { directory },
      })
      props.ctx.tabs.open({ server: server.id, id: created.id }, { focus: true })
      await server.client.session.prompt({
        sessionID: created.id,
        text: buildSemanticBootstrapPrompt(directory),
      })
      setStatusMessage("Started Stage B semantic bootstrap session.")
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setActionError(sanitizeActionCopy(msg, "Failed to launch semantic bootstrap session."))
    } finally {
      setStageBBusy(false)
    }
  }

  return (
    <div class="hm-body" data-testid="setup-tab-body">
      <Show when={errorText()}>
        {(msg) => (
          <div class="hm-error-banner" data-testid="setup-error-banner">
            <div>{msg()}</div>
            <div class="hm-quick-actions">
              <span data-testid="setup-retry-btn">
                <props.ctx.ui.Button variant="contrast" size="small" icon="refresh" onClick={() => props.onRetry()}>
                  Retry
                </props.ctx.ui.Button>
              </span>
            </div>
          </div>
        )}
      </Show>

      <Show when={props.loading && !props.setup}>
        <div class="hm-card" data-testid="setup-loading">
          <props.ctx.ui.Loader size="small" />
          <span class="hm-muted">Checking daemon and harness readiness...</span>
        </div>
      </Show>

      <div class="hm-card" data-testid="setup-checklist-card">
        <div class="hm-card-head">
          <span class="hm-card-title">Environment Readiness</span>
          <span class="hm-badge" data-tone={daemonStopped() ? "error" : "success"}>
            {daemonStopped() ? "Daemon Off" : "Daemon Running"}
          </span>
        </div>
        <div class="hm-muted">
          Init stage: {initStageLabel()} · Directory: {sanitizeHumanText(targetDirectory(), "unset")}
        </div>
        <div class="hm-quick-actions">
          <Show when={daemonStopped()}>
            <span data-testid="setup-start-daemon-btn">
              <props.ctx.ui.Button variant="contrast" size="small" onClick={() => void props.onStartDaemon()}>
                Start Daemon
              </props.ctx.ui.Button>
            </span>
          </Show>
          <span data-testid="btn-stage-a-init" data-action-kind="audit">
            <props.ctx.ui.Button
              variant="contrast"
              size="small"
              busy={stageABusy()}
              disabled={stageABusy() || daemonStopped()}
              onClick={() => void handleDeterministicInit()}
            >
              Run Deterministic Init
            </props.ctx.ui.Button>
          </span>
          <span data-testid="btn-stage-b-bootstrap" data-action-kind="audit">
            <props.ctx.ui.Button
              variant="neutral"
              size="small"
              busy={stageBBusy()}
              disabled={stageBBusy() || !props.server}
              onClick={() => void handleSemanticBootstrap()}
            >
              Run Agent Semantic Bootstrap
            </props.ctx.ui.Button>
          </span>
        </div>
        <Show when={statusMessage()}>
          {(msg) => (
            <div class="hm-muted" data-testid="setup-action-status">
              {sanitizeHumanText(msg())}
            </div>
          )}
        </Show>
        <Show when={actionError()}>
          {(msg) => (
            <div class="hm-error-banner" data-testid="setup-action-error">
              {msg()}
            </div>
          )}
        </Show>
      </div>

      <div class="hm-section-title">Native Harness MCP Wiring</div>
      <div class="hm-harness-list" data-testid="setup-harnesses-list">
        <Show
          when={(props.setup?.harnesses.length ?? 0) > 0}
          fallback={<div class="hm-muted">No harness config telemetry available yet.</div>}
        >
          <For each={props.setup?.harnesses ?? []}>
            {(item) => (
              <div class="hm-card">
                <div class="hm-card-head">
                  <span class="hm-card-title">{sanitizeHumanText(item.harness)}</span>
                  <span class="hm-badge" data-tone={item.wired ? "success" : "warning"}>
                    {item.wired ? "Wired" : item.exists ? "Not wired" : "Config missing"}
                  </span>
                </div>
                <div class="hm-muted hm-mono">{sanitizeHumanText(item.config_path)}</div>
              </div>
            )}
          </For>
        </Show>
      </div>

      <div class="hm-card" data-testid="setup-acp-registry-card">
        <div class="hm-card-head">
          <span class="hm-card-title">Hybrid ACP Registry & Steward</span>
          <span class="hm-muted">
            {props.setup?.acp_registry.entry_count ?? 0} entries ·{" "}
            {props.setup?.acp_registry.v1_verified_count ?? 0} verified ·{" "}
            {props.setup?.acp_registry.quarantined_count ?? 0} quarantined
          </span>
        </div>
        <div class="hm-quick-actions">
          <span data-testid="btn-open-steward-settings">
            <props.ctx.ui.Button
              variant="neutral"
              size="small"
              icon="settings-gear"
              onClick={() => props.ctx.layout.settings("steward-acp-harnesses")}
            >
              Open ACP Harnesses Settings
            </props.ctx.ui.Button>
          </span>
        </div>
        <Show when={registryEntries().length > 0}>
          <div class="hm-harness-list">
            <For each={registryEntries()}>
              {(entry) => (
                <div class="hm-card">
                  <div class="hm-card-head">
                    <span class="hm-card-title">{entry.name}</span>
                    <div class="hm-badges">
                      <span class="hm-badge" data-tone={entry.integrity === "sha256-verified" ? "success" : "warning"}>
                        {entry.integrity}
                      </span>
                      <Show when={entry.quarantined}>
                        <span class="hm-badge" data-tone="error">
                          Quarantined Harness
                        </span>
                      </Show>
                    </div>
                  </div>
                  <Show when={entry.reason}>
                    <div class="hm-muted">{entry.reason}</div>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
    </div>
  )
}
