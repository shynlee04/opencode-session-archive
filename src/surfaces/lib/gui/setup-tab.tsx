/** @jsxImportSource solid-js */
import type { Context, ServerRef } from "@opencode/plugin/gui"
import { For, Show, createMemo, createSignal } from "solid-js"
import { sanitizeActionCopy, sanitizeHumanText } from "../../../core/index.ts"
import type {
  DaemonBridgeState,
  GetEcosystemDiagnosticsResponse,
  InstallSkillsResponse,
  RunStageAInitResponse,
  SetupReadinessResponse,
  WireHarnessesResponse,
} from "./ipc-contract.ts"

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
  readonly onFocusPanel: () => void
  readonly onSetupMutated: () => void
  readonly runStageAInit: (repoPath: string, projectId?: string) => Promise<RunStageAInitResponse>
  readonly runInstallSkills: (scope: "global" | "project", projectDir: string, projectId?: string) => Promise<InstallSkillsResponse>
  readonly runWireHarnesses: (scope: "global" | "project", projectDir: string, projectId?: string) => Promise<WireHarnessesResponse>
  readonly runEcosystemDiagnostics: (projectId?: string) => Promise<GetEcosystemDiagnosticsResponse>
}

interface NormalizedRegistryEntry {
  readonly id: string
  readonly name: string
  readonly integrity: string
  readonly quarantined: boolean
  readonly reason: string
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const readStr = (obj: Record<string, unknown>, key: string): string => (typeof obj[key] === "string" ? obj[key] : "")
const readBool = (obj: Record<string, unknown>, key: string): boolean => obj[key] === true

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
  const [busyAction, setBusyAction] = createSignal<
    "daemon" | "stageA" | "stageB" | "skills" | "harnesses" | "diagnostics" | null
  >(null)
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
      const quarantined = readBool(entry, "isQuarantined") || readBool(entry, "quarantined") || Boolean(reason)
      return {
        id: sanitizeHumanText(rawId, "unknown"),
        name: sanitizeHumanText(rawName, rawId),
        integrity: sanitizeHumanText(rawIntegrity, "unpinned-upstream"),
        quarantined,
        reason: reason ? sanitizeHumanText(reason) : "",
      }
    })
  })

  const skillsPack = createMemo(() => props.setup?.skills ?? null)
  const anyBusy = createMemo(() => busyAction() !== null)

  const notifyOk = (title: string, description?: string) => {
    setStatusMessage(description ?? title)
    props.ctx.toast.show({ title, ...(description ? { description } : {}), variant: "success" })
  }

  const notifyErr = (title: string, err: unknown, fallback: string) => {
    const clean = sanitizeActionCopy(err instanceof Error ? err.message : String(err), fallback)
    setActionError(clean)
    props.ctx.toast.show({ title, description: clean, variant: "error" })
  }

  const handleStartDaemonClick = async () => {
    setBusyAction("daemon")
    setActionError(null)
    setStatusMessage(null)
    try {
      await props.onStartDaemon()
    } finally {
      setBusyAction(null)
    }
  }

  const handleDeterministicInit = async () => {
    const repoPath = targetDirectory().trim()
    if (!repoPath) {
      notifyErr("Atlas init skipped", "No repository directory available for initialization.", "No directory available.")
      return
    }
    setBusyAction("stageA")
    setActionError(null)
    setStatusMessage(null)
    try {
      const res = await props.runStageAInit(repoPath, targetProjectId())
      if (!res.ok) {
        notifyErr("Atlas init failed", res.error ?? "Atlas initialization failed.", "Atlas initialization failed.")
        return
      }
      const desc = `Atlas ready: ${res.modules ?? 0} modules, ${res.commits_indexed ?? 0} commits indexed.`
      notifyOk("Code Atlas refreshed", desc)
      props.onSetupMutated()
    } catch (err) {
      notifyErr("Atlas init failed", err, "Atlas initialization failed.")
    } finally {
      setBusyAction(null)
    }
  }

  const handleInstallSkills = async () => {
    const repoPath = targetDirectory().trim()
    setBusyAction("skills")
    setActionError(null)
    setStatusMessage(null)
    try {
      const scope: "global" | "project" = repoPath ? "project" : "global"
      const res = await props.runInstallSkills(scope, repoPath, targetProjectId())
      if (!res.ok) {
        notifyErr("Skill install failed", res.error ?? "Failed to install 4-skill pack.", "Skill installation failed.")
        return
      }
      notifyOk("Skills installed", `Installed ${res.installed_count} skill(s) (${res.scope} scope).`)
      props.onSetupMutated()
    } catch (err) {
      notifyErr("Skill install failed", err, "Skill installation failed.")
    } finally {
      setBusyAction(null)
    }
  }

  const handleWireHarnesses = async () => {
    const repoPath = targetDirectory().trim()
    setBusyAction("harnesses")
    setActionError(null)
    setStatusMessage(null)
    try {
      const scope: "global" | "project" = repoPath ? "project" : "global"
      const res = await props.runWireHarnesses(scope, repoPath, targetProjectId())
      if (!res.ok) {
        notifyErr("Harness wiring failed", res.error ?? "Failed to wire harness MCP configs.", "Harness wiring failed.")
        return
      }
      notifyOk("Harnesses wired", `Updated ${res.updated_count} harness config target(s).`)
      props.onSetupMutated()
    } catch (err) {
      notifyErr("Harness wiring failed", err, "Harness wiring failed.")
    } finally {
      setBusyAction(null)
    }
  }

  const handleSemanticBootstrap = async () => {
    const server = props.server
    const directory = targetDirectory().trim()
    if (!server || !directory) {
      notifyErr("Bootstrap unavailable", "No connected OpenCode server or repository directory available.", "Bootstrap unavailable.")
      return
    }
    setBusyAction("stageB")
    setActionError(null)
    setStatusMessage(null)
    try {
      const created = await server.client.session.create({ location: { directory } })
      props.ctx.tabs.open({ server: server.id, id: created.id }, { focus: true })
      await server.client.session.prompt({
        sessionID: created.id,
        text: buildSemanticBootstrapPrompt(directory),
      })
      notifyOk("Semantic bootstrap started", "Opened live Stage B enrichment session.")
    } catch (err) {
      notifyErr("Bootstrap failed", err, "Failed to launch semantic bootstrap session.")
    } finally {
      setBusyAction(null)
    }
  }

  const handleOpenDiagnosticsModal = async () => {
    setBusyAction("diagnostics")
    setActionError(null)
    try {
      const report = await props.runEcosystemDiagnostics(targetProjectId())
      if (!report.ok && report.error && report.checks.length === 0) {
        notifyErr("Diagnostics failed", report.error, "Unable to run ecosystem diagnostics.")
        return
      }
      props.ctx.dialogs.open((dialog) => (
        <props.ctx.ui.Dialog
          title="Ecosystem Diagnostics (25-Object Audit)"
          description={sanitizeHumanText(report.summary, "Strict ecosystem and SQLite integrity report.")}
          size="large"
          footer={
            <props.ctx.ui.Button variant="contrast" size="small" onClick={() => dialog.close()}>
              Close
            </props.ctx.ui.Button>
          }
        >
          <div class="hm-hub-dialog" data-testid="diagnostics-modal-body">
            <div class="hm-card-head">
              <span class="hm-badge" data-tone={report.healthy ? "success" : "warning"}>
                {report.healthy ? "Healthy" : "Attention needed"}
              </span>
              <span class="hm-muted">{report.total_objects} objects checked</span>
            </div>
            <Show
              when={report.checks.length > 0}
              fallback={<div class="hm-muted">All ecosystem object checks completed with zero issues.</div>}
            >
              <For each={report.checks}>
                {(chk) => (
                  <div class="hm-card">
                    <div class="hm-card-title">{sanitizeHumanText(readStr(chk, "name") || readStr(chk, "object") || readStr(chk, "code") || "Check")}</div>
                    <div class="hm-muted">{sanitizeHumanText(readStr(chk, "detail") || readStr(chk, "message") || readStr(chk, "reason") || "Checked")}</div>
                  </div>
                )}
              </For>
            </Show>
          </div>
        </props.ctx.ui.Dialog>
      ))
      props.ctx.toast.show({
        title: report.healthy ? "Diagnostics healthy" : "Diagnostics reported warnings",
        description: `${report.total_objects} ecosystem objects checked.`,
        variant: report.healthy ? "success" : "default",
      })
    } catch (err) {
      notifyErr("Diagnostics failed", err, "Unable to run ecosystem diagnostics.")
    } finally {
      setBusyAction(null)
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
          <span class="hm-muted">Checking daemon, skills, and harness readiness...</span>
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
          Atlas: {initStageLabel()} · Directory: {sanitizeHumanText(targetDirectory(), "unset")}
        </div>
        <div class="hm-quick-actions">
          <Show when={daemonStopped()}>
            <span data-testid="setup-start-daemon-btn">
              <props.ctx.ui.Button
                variant="contrast"
                size="small"
                busy={busyAction() === "daemon"}
                disabled={anyBusy()}
                onClick={() => void handleStartDaemonClick()}
              >
                Start Daemon
              </props.ctx.ui.Button>
            </span>
          </Show>
          <span data-testid="btn-stage-a-init" data-action-kind="audit">
            <props.ctx.ui.Button
              variant="contrast"
              size="small"
              busy={busyAction() === "stageA"}
              disabled={anyBusy() || daemonStopped()}
              onClick={() => void handleDeterministicInit()}
            >
              Init / Refresh Atlas
            </props.ctx.ui.Button>
          </span>
          <span data-testid="btn-install-skills">
            <props.ctx.ui.Button
              variant="neutral"
              size="small"
              busy={busyAction() === "skills"}
              disabled={anyBusy()}
              onClick={() => void handleInstallSkills()}
            >
              Install 4 Skills
            </props.ctx.ui.Button>
          </span>
          <span data-testid="btn-wire-harnesses">
            <props.ctx.ui.Button
              variant="neutral"
              size="small"
              busy={busyAction() === "harnesses"}
              disabled={anyBusy()}
              onClick={() => void handleWireHarnesses()}
            >
              Wire Harnesses
            </props.ctx.ui.Button>
          </span>
          <span data-testid="btn-stage-b-bootstrap" data-action-kind="audit">
            <props.ctx.ui.Button
              variant="neutral"
              size="small"
              busy={busyAction() === "stageB"}
              disabled={anyBusy() || !props.server}
              onClick={() => void handleSemanticBootstrap()}
            >
              Run Agent Semantic Bootstrap
            </props.ctx.ui.Button>
          </span>
          <span data-testid="btn-setup-focus">
            <props.ctx.ui.Button
              variant="neutral"
              size="small"
              disabled={anyBusy()}
              onClick={() => props.onFocusPanel()}
            >
              Focus
            </props.ctx.ui.Button>
          </span>
          <span data-testid="btn-ecosystem-diagnostics">
            <props.ctx.ui.Button
              variant="ghost-muted"
              size="small"
              busy={busyAction() === "diagnostics"}
              disabled={anyBusy()}
              onClick={() => void handleOpenDiagnosticsModal()}
            >
              Ecosystem Diagnostics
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

      <div class="hm-card" data-testid="setup-skills-card">
        <div class="hm-card-head">
          <span class="hm-card-title">Hivemind 4-Skill Pack</span>
          <span class="hm-badge" data-tone={skillsPack()?.installed ? "success" : "warning"}>
            {skillsPack()?.installed ? `Installed (${skillsPack()?.scope ?? "global"})` : "Not installed"}
          </span>
        </div>
        <Show
          when={(skillsPack()?.skills.length ?? 0) > 0}
          fallback={<div class="hm-muted">4-skill pack status will populate after readiness check.</div>}
        >
          <div class="hm-lane-grid">
            <For each={skillsPack()?.skills ?? []}>
              {(sk) => (
                <span class="hm-badge" data-tone={sk.installed ? "success" : "warning"}>
                  {sanitizeHumanText(sk.name)}: {sk.installed ? "Ready" : "Missing"}
                </span>
              )}
            </For>
          </div>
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
