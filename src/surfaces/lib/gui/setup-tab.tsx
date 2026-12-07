/** @jsxImportSource solid-js */
import type { Context, ServerRef } from "@opencode/plugin/gui"
import { For, Show, createMemo, createSignal } from "solid-js"
import { sanitizeHumanText } from "../../../core/index.ts"
import type {
  DaemonBridgeState,
  GetEcosystemDiagnosticsResponse,
  HarnessCheck,
  InstallSkillsResponse,
  PrefetchModelsResponse,
  RunStageAInitResponse,
  SetupReadinessResponse,
  WireHarnessesResponse,
} from "./ipc-contract.ts"
import { sanitizeScrubbedError } from "./response-mappers.ts"
import { normalizeDirPath } from "./trajectory-mappers.ts"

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
  readonly runPrefetchModels: () => Promise<PrefetchModelsResponse>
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

function resolveHarnessWiredLabel(h: HarnessCheck, projectDir: string): string {
  if (!h.wired) return "Not wired"
  if (h.scope === "project") return "Wired (Project)"
  if (h.scope === "global") return "Wired (Global)"
  const normRoot = normalizeDirPath(projectDir)
  const normCfg = normalizeDirPath(h.config_path)
  if (normRoot && normCfg && (normCfg === normRoot || normCfg.startsWith(`${normRoot}/`))) {
    return "Wired (Project)"
  }
  return "Wired (Global)"
}

export function SetupTab(props: SetupTabProps) {
  const [busyAction, setBusyAction] = createSignal<
    "daemon" | "stageA" | "stageB" | "skills" | "harnesses" | "prefetch" | "diagnostics" | null
  >(null)
  const [statusMessage, setStatusMessage] = createSignal<string | null>(null)
  const [actionError, setActionError] = createSignal<string | null>(null)
  const [projectScopeOptIn, setProjectScopeOptIn] = createSignal(false)
  const [showOtherHarnesses, setShowOtherHarnesses] = createSignal(false)
  const [showAcpCatalog, setShowAcpCatalog] = createSignal(false)
  const [showDiagnostics, setShowDiagnostics] = createSignal(false)

  const errorText = createMemo(() => {
    if (props.error) {
      const msg = props.error instanceof Error ? props.error.message : String(props.error)
      return sanitizeScrubbedError(msg, "Failed to load setup readiness.")
    }
    const setup = props.setup
    if (setup && !setup.ok && setup.daemonStatus !== "stopped" && setup.error) {
      return sanitizeScrubbedError(setup.error, "Setup readiness check failed.")
    }
    return null
  })

  const daemonStatus = createMemo(() => props.bridgeState?.status ?? props.setup?.daemonStatus ?? "stopped")
  const daemonStopped = createMemo(() => daemonStatus() === "stopped" || daemonStatus() === "error")

  const resolvedProject = createMemo<Record<string, unknown> | null>(() => {
    if (props.project && isRecord(props.project)) return props.project
    const setupProj = props.setup?.project && isRecord(props.setup.project) ? props.setup.project : null
    if (!setupProj) return null
    const sessDir = normalizeDirPath(props.sessionDirectory)
    if (!sessDir) return setupProj
    const setupRoot = normalizeDirPath(readStr(setupProj, "canonical_root"))
    if (setupRoot && (sessDir === setupRoot || sessDir.startsWith(`${setupRoot}/`))) return setupProj
    return null
  })

  const targetDirectory = createMemo(() => {
    const proj = resolvedProject()
    if (proj) {
      const root = readStr(proj, "canonical_root").trim()
      if (root) return root
    }
    return props.sessionDirectory
  })

  const targetProjectId = createMemo(() => {
    const proj = resolvedProject()
    if (proj) {
      const id = readStr(proj, "project_id").trim()
      if (id) return id
    }
    return undefined
  })

  const initStageLabel = createMemo(() => {
    const proj = resolvedProject()
    const raw = proj ? readStr(proj, "init_stage") : ""
    if (raw === "B_enriched") return "Stage B enriched"
    if (raw === "A_deterministic") return "Stage A deterministic"
    return "Not initialized"
  })

  const installedHarnesses = createMemo<readonly HarnessCheck[]>(() => {
    const setup = props.setup
    if (!setup) return []
    const installed = Array.isArray(setup.installed_harnesses) ? setup.installed_harnesses : []
    const uninstalled = Array.isArray(setup.uninstalled_harnesses) ? setup.uninstalled_harnesses : []
    if (installed.length > 0 || uninstalled.length > 0) return installed
    const all = Array.isArray(setup.harnesses) ? setup.harnesses : []
    return all.filter((h) => h.installed)
  })

  const uninstalledHarnesses = createMemo<readonly HarnessCheck[]>(() => {
    const setup = props.setup
    if (!setup) return []
    const installed = Array.isArray(setup.installed_harnesses) ? setup.installed_harnesses : []
    const uninstalled = Array.isArray(setup.uninstalled_harnesses) ? setup.uninstalled_harnesses : []
    if (installed.length > 0 || uninstalled.length > 0) return uninstalled
    const all = Array.isArray(setup.harnesses) ? setup.harnesses : []
    return all.filter((h) => !h.installed)
  })

  const registryEntries = createMemo<readonly NormalizedRegistryEntry[]>(() => {
    const rawEntries = props.setup?.acp_registry?.entries
    const entries = Array.isArray(rawEntries) ? rawEntries.filter(isRecord) : []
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

  const embedder = createMemo(() => props.setup?.embedder ?? null)
  const skillsPack = createMemo(() => props.setup?.skills ?? null)
  const skillItems = createMemo(() => {
    const list = skillsPack()?.skills
    return Array.isArray(list) ? list : []
  })
  const quarantinedCount = createMemo(() => {
    const count = props.setup?.acp_registry?.quarantined_count
    return typeof count === "number" && Number.isFinite(count) ? count : 0
  })
  const anyBusy = createMemo(() => busyAction() !== null)
  const activeScope = createMemo<"global" | "project">(() => (projectScopeOptIn() && targetDirectory().trim() ? "project" : "global"))

  const notifyOk = (title: string, description?: string) => {
    setStatusMessage(description ?? title)
    props.ctx.toast.show({ title, ...(description ? { description } : {}), variant: "success" })
  }

  const notifyErr = (title: string, err: unknown, fallback: string) => {
    const clean = sanitizeScrubbedError(err instanceof Error ? err.message : String(err), fallback)
    setActionError(clean)
    props.ctx.toast.show({ title, description: clean, variant: "error" })
  }

  const runSetupAction = async (
    kind: "daemon" | "stageA" | "stageB" | "skills" | "harnesses" | "prefetch" | "diagnostics",
    errTitle: string,
    fallback: string,
    fn: () => Promise<void>,
  ) => {
    setBusyAction(kind)
    setActionError(null)
    setStatusMessage(null)
    try {
      await fn()
    } catch (err) {
      notifyErr(errTitle, err, fallback)
    } finally {
      setBusyAction(null)
    }
  }

  const handleStartDaemonClick = () =>
    runSetupAction("daemon", "Daemon start failed", "Failed to start daemon.", () => props.onStartDaemon())

  const handleDeterministicInit = () =>
    runSetupAction("stageA", "Atlas init failed", "Atlas initialization failed.", async () => {
      const repoPath = targetDirectory().trim()
      if (!repoPath) {
        notifyErr("Atlas init skipped", "No repository directory available for initialization.", "No directory available.")
        return
      }
      const res = await props.runStageAInit(repoPath, targetProjectId())
      if (!res.ok) {
        notifyErr("Atlas init failed", res.error ?? "Atlas initialization failed.", "Atlas initialization failed.")
        return
      }
      notifyOk("Code Atlas refreshed", `Atlas ready: ${res.modules ?? 0} modules, ${res.commits_indexed ?? 0} commits indexed.`)
      props.onSetupMutated()
    })

  const handleInstallSkills = () =>
    runSetupAction("skills", "Skill install failed", "Skill installation failed.", async () => {
      const res = await props.runInstallSkills(activeScope(), targetDirectory().trim(), targetProjectId())
      if (!res.ok) {
        notifyErr("Skill install failed", res.error ?? "Failed to install 4-skill pack.", "Skill installation failed.")
        return
      }
      notifyOk("Skills installed", `Installed ${res.installed_count} skill(s) (${res.scope} scope).`)
      props.onSetupMutated()
    })

  const handleWireHarnesses = () =>
    runSetupAction("harnesses", "Harness wiring failed", "Harness wiring failed.", async () => {
      const scope = activeScope()
      const res = await props.runWireHarnesses(scope, targetDirectory().trim(), targetProjectId())
      if (!res.ok) {
        notifyErr("Harness wiring failed", res.error ?? "Failed to wire harness MCP configs.", "Harness wiring failed.")
        return
      }
      notifyOk("Harnesses wired", `Updated ${res.updated_count} harness config target(s) (${scope} scope).`)
      props.onSetupMutated()
    })

  const handlePrefetchModels = () =>
    runSetupAction("prefetch", "Model prefetch failed", "Unable to warm local embedding model.", async () => {
      const res = await props.runPrefetchModels()
      if (!res.ok) {
        notifyErr("Model prefetch failed", res.error ?? "Unable to warm local embedding model.", "Model prefetch failed.")
        return
      }
      notifyOk("Local models ready", `${sanitizeHumanText(res.active_model)} · ${res.with_vec}/${res.total_chunks} vectors ready.`)
      props.onSetupMutated()
    })

  const handleSemanticBootstrap = () =>
    runSetupAction("stageB", "Bootstrap failed", "Failed to launch semantic bootstrap session.", async () => {
      const server = props.server
      const directory = targetDirectory().trim()
      if (!server || !directory) {
        notifyErr("Bootstrap unavailable", "No connected OpenCode server or repository directory available.", "Bootstrap unavailable.")
        return
      }
      const created = await server.client.session.create({ location: { directory } })
      props.ctx.tabs.open({ server: server.id, id: created.id }, { focus: true })
      await server.client.session.prompt({ sessionID: created.id, text: buildSemanticBootstrapPrompt(directory) })
      notifyOk("Semantic bootstrap started", "Opened live Stage B enrichment session.")
    })

  const handleOpenDiagnosticsModal = () =>
    runSetupAction("diagnostics", "Diagnostics failed", "Unable to run health diagnostics.", async () => {
      const report = await props.runEcosystemDiagnostics(targetProjectId())
      if (!report.ok && report.error && report.checks.length === 0) {
        notifyErr("Diagnostics failed", report.error, "Unable to run health diagnostics.")
        return
      }
      props.ctx.dialogs.open((dialog) => (
        <props.ctx.ui.Dialog
          title="Health Diagnostics (Doctor)"
          description={sanitizeHumanText(report.summary, "Local storage, observer, and harness health check.")}
          size="large"
          footer={<props.ctx.ui.Button variant="contrast" size="small" onClick={() => dialog.close()}>Close</props.ctx.ui.Button>}
        >
          <div class="hm-hub-dialog" data-testid="diagnostics-modal-body">
            <div class="hm-card-head">
              <span class="hm-badge" data-tone={report.healthy ? "ok" : "warn"}>{report.healthy ? "Healthy" : "Attention needed"}</span>
              <span class="hm-muted">{report.total_objects} checks evaluated</span>
            </div>
            <Show when={report.checks.length > 0} fallback={<div class="hm-muted">All local health checks passed with zero issues.</div>}>
              <For each={report.checks}>
                {(chk) => (
                  <div class="hm-card">
                    <div class="hm-card-title">{sanitizeHumanText(readStr(chk, "name") || readStr(chk, "objectName") || readStr(chk, "object") || readStr(chk, "code") || "Check")}</div>
                    <div class="hm-muted">{sanitizeHumanText(readStr(chk, "detail") || readStr(chk, "message") || readStr(chk, "reason") || "Checked")}</div>
                  </div>
                )}
              </For>
            </Show>
          </div>
        </props.ctx.ui.Dialog>
      ))
      props.ctx.toast.show({
        title: report.healthy ? "Health diagnostics passed" : "Health diagnostics reported issues",
        description: `${report.total_objects} checks evaluated.`,
        variant: report.healthy ? "success" : "default",
      })
    })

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
          <span class="hm-muted">Checking daemon, harnesses, and local embedder...</span>
        </div>
      </Show>

      <div class="hm-card" data-testid="setup-checklist-card">
        <div class="hm-card-head">
          <span class="hm-card-title">Daemon & Code Atlas</span>
          <span class="hm-badge" data-testid="setup-daemon-badge" data-tone={daemonStopped() ? "error" : daemonStatus() === "reconnecting" ? "warn" : "ok"}>
            {daemonStatus() === "running" ? "Running" : daemonStatus() === "reconnecting" ? "Reconnecting" : daemonStatus() === "error" ? "Error" : "Stopped"}
          </span>
        </div>
        <div class="hm-muted">
          Atlas: {initStageLabel()} · Repo: {sanitizeHumanText(targetDirectory(), "unset")}
        </div>
        <div class="hm-quick-actions">
          <Show when={daemonStopped()}>
            <span data-testid="setup-start-daemon-btn">
              <props.ctx.ui.Button variant="contrast" size="small" busy={busyAction() === "daemon"} disabled={anyBusy()} onClick={() => void handleStartDaemonClick()}>
                Start Daemon
              </props.ctx.ui.Button>
            </span>
          </Show>
          <span data-testid="btn-stage-a-init" data-action-kind="audit">
            <props.ctx.ui.Button variant="contrast" size="small" busy={busyAction() === "stageA"} disabled={anyBusy() || daemonStopped()} onClick={() => void handleDeterministicInit()}>
              Refresh Atlas
            </props.ctx.ui.Button>
          </span>
          <span data-testid="btn-stage-b-bootstrap" data-action-kind="audit">
            <props.ctx.ui.Button variant="neutral" size="small" busy={busyAction() === "stageB"} disabled={anyBusy() || !props.server} onClick={() => void handleSemanticBootstrap()}>
              Run Agent Semantic Bootstrap
            </props.ctx.ui.Button>
          </span>
          <span data-testid="btn-setup-focus">
            <props.ctx.ui.Button variant="ghost-muted" size="small" disabled={anyBusy()} onClick={() => props.onFocusPanel()}>
              Focus
            </props.ctx.ui.Button>
          </span>
        </div>

        <div class="hm-scope-row">
          <label class="hm-checkbox-label">
            <input
              type="checkbox"
              data-testid="toggle-project-scope"
              checked={projectScopeOptIn()}
              onChange={(e) => setProjectScopeOptIn(e.currentTarget.checked)}
            />
            <span>Apply wiring & skills to this repo only (default: global)</span>
          </label>
        </div>

        <div class="hm-quick-actions">
          <span data-testid="btn-wire-harnesses">
            <props.ctx.ui.Button variant="neutral" size="small" busy={busyAction() === "harnesses"} disabled={anyBusy()} onClick={() => void handleWireHarnesses()}>
              {activeScope() === "project" ? "Wire Harnesses (Project)" : "Wire Harnesses (Global)"}
            </props.ctx.ui.Button>
          </span>
          <span data-testid="btn-install-skills">
            <props.ctx.ui.Button variant="neutral" size="small" busy={busyAction() === "skills"} disabled={anyBusy()} onClick={() => void handleInstallSkills()}>
              {activeScope() === "project" ? "Install 4 Skills (Project)" : "Install 4 Skills (Global)"}
            </props.ctx.ui.Button>
          </span>
        </div>

        <Show when={statusMessage()}>
          {(msg) => <div class="hm-muted" data-testid="setup-action-status">{sanitizeHumanText(msg())}</div>}
        </Show>
        <Show when={actionError()}>
          {(msg) => <div class="hm-error-banner" data-testid="setup-action-error">{msg()}</div>}
        </Show>
      </div>

      <div class="hm-card" data-testid="setup-harnesses-card">
        <div class="hm-card-head">
          <span class="hm-card-title">Installed Harnesses ({installedHarnesses().length})</span>
          <span data-testid="btn-open-steward-settings">
            <props.ctx.ui.Button
              variant="ghost-muted"
              size="small"
              icon="settings-gear"
              onClick={() => props.ctx.layout.settings("steward-acp-harnesses")}
            >
              Steward ACP
            </props.ctx.ui.Button>
          </span>
        </div>
        <Show
          when={installedHarnesses().length > 0}
          fallback={<div class="hm-muted">No external harness configs detected yet. Use Wire Harnesses (Global) to configure MCP access.</div>}
        >
          <div class="hm-lane-grid" data-testid="setup-harnesses-list">
            <For each={installedHarnesses()}>
              {(h) => (
                <div class="hm-sub-row" data-testid={`setup-harness-${h.harness}`}>
                  <span class="hm-card-title">{sanitizeHumanText(h.harness)}</span>
                  <span class="hm-badge" data-tone={h.wired ? "ok" : "warn"}>
                    {resolveHarnessWiredLabel(h, targetDirectory())}
                  </span>
                </div>
              )}
            </For>
          </div>
        </Show>

        <Show when={uninstalledHarnesses().length > 0}>
          <div class="hm-drawer-divider">
            <button
              type="button"
              class="hm-disclosure-btn hm-drawer-head"
              data-testid="setup-other-harnesses-toggle"
              aria-expanded={showOtherHarnesses()}
              onClick={() => setShowOtherHarnesses((v) => !v)}
            >
              <span class="hm-caret">{showOtherHarnesses() ? "▾" : "▸"}</span>
              <span class="hm-muted">Other Harnesses ({uninstalledHarnesses().length})</span>
            </button>
            <Show when={showOtherHarnesses()}>
              <div class="hm-drawer-body" data-testid="setup-other-harnesses-drawer">
                <For each={uninstalledHarnesses()}>
                  {(h) => (
                    <div class="hm-sub-row" data-testid={`setup-uninstalled-harness-${h.harness}`}>
                      <span>{sanitizeHumanText(h.harness)}</span>
                      <span class="hm-badge" data-tone="neutral">Not installed</span>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>
      </div>

      <div class="hm-card" data-testid="setup-embedder-card">
        <div class="hm-card-head">
          <span class="hm-card-title">Local Vector Embedder</span>
          <span class="hm-badge" data-tone={embedder()?.onnx_available ? "ok" : "neutral"}>
            {embedder()?.onnx_available ? "ONNX Ready" : "Local Fallback"}
          </span>
        </div>
        <div class="hm-muted" data-testid="embedder-active-model">Model: {sanitizeHumanText(embedder()?.active_model, "fallback:local-dense-384")}</div>
        <div class="hm-muted" data-testid="embedder-vector-coverage">Vectors indexed: {embedder()?.with_vec ?? 0} / {embedder()?.total_chunks ?? 0} chunks</div>
        <div class="hm-quick-actions">
          <span data-testid="btn-prefetch-models">
            <props.ctx.ui.Button variant="neutral" size="small" busy={busyAction() === "prefetch"} disabled={anyBusy() || daemonStopped()} onClick={() => void handlePrefetchModels()}>
              Prefetch Models
            </props.ctx.ui.Button>
          </span>
        </div>
      </div>

      <div class="hm-card" data-testid="setup-skills-card">
        <div class="hm-card-head">
          <span class="hm-card-title">Hivemind 4-Skill Pack</span>
          <span class="hm-badge" data-tone={skillsPack()?.installed ? "ok" : "warn"}>
            {skillsPack()?.installed ? `Installed (${skillsPack()?.scope ?? "global"})` : "Not installed"}
          </span>
        </div>
        <Show when={skillItems().length > 0}>
          <div class="hm-chip-row">
            <For each={skillItems()}>
              {(skill) => <span class="hm-chip" data-tone={skill.installed ? "ok" : "neutral"}>{sanitizeHumanText(skill.name)}</span>}
            </For>
          </div>
        </Show>
      </div>

      <div class="hm-card" data-testid="setup-acp-registry-card">
        <button type="button" class="hm-disclosure-btn hm-drawer-head" data-testid="setup-acp-toggle" aria-expanded={showAcpCatalog()} onClick={() => setShowAcpCatalog((v) => !v)}>
          <span class="hm-caret">{showAcpCatalog() ? "▾" : "▸"}</span>
          <span class="hm-card-title">ACP Agent Catalog ({registryEntries().length})</span>
          <Show when={quarantinedCount() > 0}>
            <span class="hm-badge" data-tone="error">{quarantinedCount()} Quarantined</span>
          </Show>
        </button>
        <Show when={showAcpCatalog()}>
          <div class="hm-drawer-body" data-testid="setup-acp-drawer">
            <Show when={registryEntries().length > 0} fallback={<div class="hm-muted">No ACP agent catalog entries available.</div>}>
              <For each={registryEntries()}>
                {(entry) => (
                  <div class="hm-subagent-card" data-testid={`acp-entry-${entry.id}`}>
                    <div class="hm-card-head">
                      <span class="hm-card-title">{entry.name}</span>
                      <span class="hm-badge" data-tone={entry.quarantined ? "error" : entry.integrity === "sha256-verified" ? "ok" : "neutral"}>
                        {entry.quarantined ? "Quarantined Harness" : entry.integrity}
                      </span>
                    </div>
                    <Show when={entry.quarantined && entry.reason}><div class="hm-muted">{entry.reason}</div></Show>
                  </div>
                )}
              </For>
            </Show>
          </div>
        </Show>
      </div>

      <div class="hm-card" data-testid="setup-diagnostics-card">
        <button type="button" class="hm-disclosure-btn hm-drawer-head" data-testid="setup-diagnostics-toggle" aria-expanded={showDiagnostics()} onClick={() => setShowDiagnostics((v) => !v)}>
          <span class="hm-caret">{showDiagnostics() ? "▾" : "▸"}</span>
          <span class="hm-card-title">Health Diagnostics (Doctor)</span>
        </button>
        <Show when={showDiagnostics()}>
          <div class="hm-drawer-body" data-testid="setup-diagnostics-drawer">
            <div class="hm-muted">Verify SQLite integrity, passive Git watchers, read-only observer health, and harness wiring in plain English.</div>
            <div class="hm-quick-actions">
              <span data-testid="btn-ecosystem-diagnostics">
                <props.ctx.ui.Button variant="neutral" size="small" busy={busyAction() === "diagnostics"} disabled={anyBusy()} onClick={() => void handleOpenDiagnosticsModal()}>
                  Run Health Diagnostics
                </props.ctx.ui.Button>
              </span>
            </div>
          </div>
        </Show>
      </div>
    </div>
  )
}
