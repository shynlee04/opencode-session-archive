/** @jsxImportSource solid-js */
import { createKeyed, type Context, type MountedSession } from "@opencode/plugin/gui"
import { For, Show, createMemo, createSignal } from "solid-js"
import {
  classifyHumanStatusTone,
  isHumanTopLevelSession,
  sanitizeHumanMarkdown,
  sanitizeHumanText,
  type TrajectoryStatusTone,
} from "../../../core/index.ts"
import type {
  RecentHumanSessionDto,
  RecentHumanSessionsResponse,
  SessionTrajectoryResponse,
} from "./ipc-contract.ts"

export interface RecentSessionFilterQuery {
  readonly query?: string
  readonly branch?: string
  readonly moduleId?: string
  readonly stage?: string
  readonly status?: string
}

export interface BlankSessionViewProps {
  readonly ctx: Context
  readonly session: MountedSession
  readonly res: SessionTrajectoryResponse
  readonly verification: { readonly label: string; readonly tone: TrajectoryStatusTone; readonly needsCheck: boolean }
  readonly busyAction: string | null
  readonly onRunChecks: () => Promise<void>
  readonly onSearchRecentSessions: (filters: RecentSessionFilterQuery) => Promise<RecentHumanSessionsResponse | null>
  readonly onMentionRecent: (item: RecentHumanSessionDto) => void
  readonly onOpenSession: (opencodeSessionId: string) => void
}

function toggleInSet(prev: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(prev)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}

export function BlankSessionView(props: BlankSessionViewProps) {
  const [expandedRecent, setExpandedRecent] = createSignal<ReadonlySet<string>>(new Set())
  const [searchQuery, setSearchQuery] = createSignal("")
  const [branchFilter, setBranchFilter] = createSignal("")
  const [moduleFilter, setModuleFilter] = createSignal("")
  const [stageFilter, setStageFilter] = createSignal("")
  const [statusFilter, setStatusFilter] = createSignal("")
  const [filteredRecent, setFilteredRecent] = createSignal<readonly RecentHumanSessionDto[] | null>(null)
  const [searchingRecent, setSearchingRecent] = createSignal(false)
  let searchSeq = 0

  createKeyed(
    () => `${props.session.key}\u0000${props.res.project_id}`,
    () => {
      searchSeq += 1
      setExpandedRecent(new Set<string>())
      setSearchQuery("")
      setBranchFilter("")
      setModuleFilter("")
      setStageFilter("")
      setStatusFilter("")
      setFilteredRecent(null)
      setSearchingRecent(false)
    },
  )

  const baseRecentSessions = createMemo<readonly RecentHumanSessionDto[]>(() => {
    const raw = filteredRecent() ?? props.res.recent_sessions
    return raw.filter((s) =>
      isHumanTopLevelSession({
        harness: s.harness,
        title: s.title,
        promptText: s.summary,
      }),
    )
  })

  const facetOptions = createMemo(() => {
    const source = props.res.recent_sessions
    const branches = new Set<string>()
    const modules = new Set<string>()
    const stages = new Set<string>()
    const statuses = new Set<string>()
    for (const item of source) {
      if (item.branch) branches.add(item.branch)
      if (item.moduleScope) modules.add(item.moduleScope)
      if (item.stage) stages.add(item.stage)
      if (item.verificationStatus) statuses.add(item.verificationStatus)
    }
    return {
      branches: [...branches].sort(),
      modules: [...modules].sort(),
      stages: [...stages].sort(),
      statuses: [...statuses].sort(),
    }
  })

  const runRecentSearch = async (overrides?: Partial<RecentSessionFilterQuery>) => {
    const query = overrides?.query !== undefined ? overrides.query : searchQuery()
    const branch = overrides?.branch !== undefined ? overrides.branch : branchFilter()
    const moduleId = overrides?.moduleId !== undefined ? overrides.moduleId : moduleFilter()
    const stage = overrides?.stage !== undefined ? overrides.stage : stageFilter()
    const status = overrides?.status !== undefined ? overrides.status : statusFilter()

    const seq = ++searchSeq
    if (!query.trim() && !branch && !moduleId && !stage && !status) {
      setFilteredRecent(null)
      setSearchingRecent(false)
      return
    }
    setSearchingRecent(true)
    try {
      const res = await props.onSearchRecentSessions({
        ...(query.trim() ? { query: query.trim() } : {}),
        ...(branch ? { branch } : {}),
        ...(moduleId ? { moduleId } : {}),
        ...(stage ? { stage } : {}),
        ...(status ? { status } : {}),
      })
      if (seq !== searchSeq) return
      if (res && res.ok) setFilteredRecent(res.sessions)
    } catch {
      // intentional: search failure leaves prior recent sessions visible without unhandled rejection
    } finally {
      if (seq === searchSeq) setSearchingRecent(false)
    }
  }

  return (
    <>
      <div class="hm-card" data-testid="blank-session-pulse">
        <div class="hm-card-head">
          <span class="hm-card-title">{sanitizeHumanText(props.res.pulse?.repoName, "Repository")}</span>
          <span
            class="hm-badge"
            data-testid="blank-verification-badge"
            data-tone={classifyHumanStatusTone(props.res.pulse?.verificationLabel ?? props.verification.label)}
          >
            {sanitizeHumanText(props.res.pulse?.verificationLabel, props.verification.label)}
          </span>
        </div>
        <div class="hm-chip-row">
          <span class="hm-chip">
            {sanitizeHumanText(props.res.pulse?.branch ?? "", "HEAD")}
            <Show when={props.res.pulse?.shortSha}>{(sha) => <>@{sha()}</>}</Show>
          </span>
          <Show when={(props.res.pulse?.materialDirtyCount ?? 0) > 0}>
            <span class="hm-chip">{props.res.pulse?.materialDirtyCount} uncommitted</span>
          </Show>
          <Show when={(props.res.pulse?.activeRunCount ?? 0) > 0}>
            <span class="hm-chip">{props.res.pulse?.activeRunCount} active</span>
          </Show>
        </div>
        <Show when={props.verification.needsCheck}>
          <div class="hm-quick-actions">
            <span data-testid="btn-run-checks">
              <props.ctx.ui.Button
                variant="contrast"
                size="small"
                busy={props.busyAction === "checks"}
                disabled={props.busyAction !== null}
                onClick={() => void props.onRunChecks()}
              >
                Run Checks
              </props.ctx.ui.Button>
            </span>
          </div>
        </Show>
      </div>

      <div class="hm-card" data-testid="blank-recent-sessions">
        <div class="hm-card-head">
          <span class="hm-card-title">Recent Human Sessions ({baseRecentSessions().length})</span>
          <Show when={searchingRecent()}>
            <span class="hm-muted">Filtering...</span>
          </Show>
        </div>
        <div class="hm-filter-grid">
          <input
            type="search"
            class="hm-input"
            data-testid="recent-sessions-search"
            placeholder="Search sessions, branches, tickets..."
            value={searchQuery()}
            onInput={(e) => {
              const val = e.currentTarget.value
              setSearchQuery(val)
              void runRecentSearch({ query: val })
            }}
          />
          <div class="hm-filter-row">
            <select
              class="hm-select"
              data-testid="filter-branch"
              value={branchFilter()}
              onChange={(e) => {
                const val = e.currentTarget.value
                setBranchFilter(val)
                void runRecentSearch({ branch: val })
              }}
            >
              <option value="">All Branches</option>
              <For each={facetOptions().branches}>{(b) => <option value={b}>{b}</option>}</For>
            </select>
            <select
              class="hm-select"
              data-testid="filter-module"
              value={moduleFilter()}
              onChange={(e) => {
                const val = e.currentTarget.value
                setModuleFilter(val)
                void runRecentSearch({ moduleId: val })
              }}
            >
              <option value="">All Modules</option>
              <For each={facetOptions().modules}>{(m) => <option value={m}>{m}</option>}</For>
            </select>
            <select
              class="hm-select"
              data-testid="filter-stage"
              value={stageFilter()}
              onChange={(e) => {
                const val = e.currentTarget.value
                setStageFilter(val)
                void runRecentSearch({ stage: val })
              }}
            >
              <option value="">All Stages</option>
              <For each={facetOptions().stages}>{(s) => <option value={s}>{s}</option>}</For>
            </select>
            <select
              class="hm-select"
              data-testid="filter-status"
              value={statusFilter()}
              onChange={(e) => {
                const val = e.currentTarget.value
                setStatusFilter(val)
                void runRecentSearch({ status: val })
              }}
            >
              <option value="">All Verification</option>
              <For each={facetOptions().statuses}>{(st) => <option value={st}>{st}</option>}</For>
            </select>
          </div>
        </div>

        <Show
          when={baseRecentSessions().length > 0}
          fallback={<div class="hm-muted">No recent human sessions match the current filters.</div>}
        >
          <For each={baseRecentSessions()}>
            {(item) => {
              const isOpen = () => expandedRecent().has(item.runId)
              return (
                <div class="hm-subagent-card" data-testid={`recent-session-${item.runId}`}>
                  <div class="hm-turn-row">
                    <button
                      type="button"
                      class="hm-disclosure-btn"
                      data-testid={`recent-toggle-${item.runId}`}
                      aria-expanded={isOpen()}
                      onClick={() => setExpandedRecent((prev) => toggleInSet(prev, item.runId))}
                    >
                      <span class="hm-caret">{isOpen() ? "▾" : "▸"}</span>
                      <span class="hm-turn-headline">{sanitizeHumanText(item.title)}</span>
                    </button>
                    <span class="hm-badge" data-tone={classifyHumanStatusTone(item.verificationStatus)}>
                      {sanitizeHumanText(item.verificationStatus)}
                    </span>
                  </div>
                  <div class="hm-muted">
                    {sanitizeHumanText(item.harness)}
                    <Show when={item.branch}>{(b) => <> · {sanitizeHumanText(b())}</>}</Show>
                    <Show when={item.moduleScope}>{(m) => <> · {sanitizeHumanText(m())}</>}</Show>
                    {" · "}
                    {sanitizeHumanText(item.stage)} · {item.turnCount}t · {item.commitCount}c
                  </div>
                  <div class="hm-quick-actions">
                    <span data-testid={`mention-recent-${item.runId}`}>
                      <props.ctx.ui.Button variant="neutral" size="small" onClick={() => props.onMentionRecent(item)}>
                        @ Mention
                      </props.ctx.ui.Button>
                    </span>
                    <Show when={item.opencodeSessionId}>
                      {(ocId) => (
                        <span data-testid={`open-recent-${item.runId}`}>
                          <props.ctx.ui.Button
                            variant="ghost-muted"
                            size="small"
                            onClick={() => props.onOpenSession(ocId())}
                          >
                            Open Session
                          </props.ctx.ui.Button>
                        </span>
                      )}
                    </Show>
                  </div>
                  <Show when={isOpen()}>
                    <div class="hm-subagent-detail" data-testid={`recent-detail-${item.runId}`}>
                      <pre class="hm-detail-pre">{sanitizeHumanMarkdown(item.summary, "No summary recorded.")}</pre>
                      <Show when={item.touchedFiles.length > 0}>
                        <div class="hm-chip-row">
                          <For each={item.touchedFiles.slice(0, 6)}>
                            {(f) => <span class="hm-chip">{sanitizeHumanText(f)}</span>}
                          </For>
                        </div>
                      </Show>
                    </div>
                  </Show>
                </div>
              )
            }}
          </For>
        </Show>
      </div>
    </>
  )
}
