/** @jsxImportSource solid-js */
import { createKeyed, type Context, type MountedSession, type SessionScreen } from "@opencode/plugin/gui"
import { For, Show, createMemo, createSignal, onCleanup } from "solid-js"
import {
  buildTrajectoryMentionNote,
  computeTrajectoryCanvasLayout,
  isHumanTopLevelSession,
  sanitizeHumanMarkdown,
  sanitizeHumanText,
  type TrajectoryCanvasEdge,
  type TrajectoryCanvasGraph,
  type TrajectoryCanvasNode,
} from "../../../core/index.ts"
import type {
  DaemonBridgeState,
  RecentHumanSessionDto,
  RecentHumanSessionsResponse,
  SessionTrajectoryResponse,
} from "./ipc-contract.ts"
import { sanitizeScrubbedError } from "./response-mappers.ts"
import { toCoreRecentSessions, toCoreSessionTrajectory } from "./trajectory-mappers.ts"
import type { RecentSessionFilterQuery } from "./trajectory-tab.tsx"

export interface CanvasTabProps {
  readonly ctx: Context
  readonly session: MountedSession
  readonly screen: SessionScreen
  readonly trajectoryRes: SessionTrajectoryResponse | undefined
  readonly bridgeState: DaemonBridgeState | undefined
  readonly loading: boolean
  readonly error: unknown
  readonly busyAction: string | null
  readonly onRetry: () => void
  readonly onStartDaemon: () => Promise<void>
  readonly onSearchRecentSessions: (filters: RecentSessionFilterQuery) => Promise<RecentHumanSessionsResponse | null>
  readonly onOpenSession: (opencodeSessionId: string) => void
}

function clampZoom(z: number): number {
  return Math.max(0.4, Math.min(1.8, Math.round(z * 100) / 100))
}

function formatDurationCompact(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "<1s"
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  if (min < 60) return rem > 0 ? `${min}m ${rem}s` : `${min}m`
  return `${Math.floor(min / 60)}h ${min % 60}m`
}

function formatTimestampShort(ts: number | null | undefined): string {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts < 1_000_000_000_000) return "—"
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, "0")
  const mm = String(d.getMinutes()).padStart(2, "0")
  const ss = String(d.getSeconds()).padStart(2, "0")
  return `${hh}:${mm}:${ss}`
}

function computeEdgeCurve(
  fromNode: TrajectoryCanvasNode,
  toNode: TrajectoryCanvasNode,
): { readonly d: string; readonly midX: number; readonly midY: number } {
  const x1 = fromNode.x + fromNode.width
  const y1 = fromNode.y + fromNode.height / 2
  const x2 = toNode.x
  const y2 = toNode.y + toNode.height / 2
  const dx = Math.max(36, Math.abs(x2 - x1) * 0.45)
  const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
  return { d, midX: (x1 + x2) / 2, midY: (y1 + y2) / 2 - 6 }
}

export function CanvasTab(props: CanvasTabProps) {
  const [expandedNodeIds, setExpandedNodeIds] = createSignal<ReadonlySet<string>>(new Set())
  const [selectedNodeId, setSelectedNodeId] = createSignal<string | null>(null)
  const [panX, setPanX] = createSignal(16)
  const [panY, setPanY] = createSignal(16)
  const [zoom, setZoom] = createSignal(1)
  const [dragging, setDragging] = createSignal(false)
  const [dragOrigin, setDragOrigin] = createSignal<{ readonly x: number; readonly y: number; readonly px: number; readonly py: number } | null>(null)
  const [blankQuery, setBlankQuery] = createSignal("")
  const [filteredRecent, setFilteredRecent] = createSignal<readonly RecentHumanSessionDto[] | null>(null)
  let searchSeq = 0
  let windowDragBound = false

  const handlePointerMove = (e: PointerEvent) => {
    const origin = dragOrigin()
    if (!dragging() || !origin) return
    setPanX(Math.round(origin.px + (e.clientX - origin.x)))
    setPanY(Math.round(origin.py + (e.clientY - origin.y)))
  }

  const stopDrag = () => {
    if (windowDragBound && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("pointermove", handlePointerMove)
      window.removeEventListener("pointerup", stopDrag)
      window.removeEventListener("pointercancel", stopDrag)
      window.removeEventListener("blur", stopDrag)
    }
    windowDragBound = false
    setDragging(false)
    setDragOrigin(null)
  }

  onCleanup(stopDrag)

  createKeyed(
    () => `${props.session.key}\u0000${props.trajectoryRes?.project_id ?? ""}`,
    () => {
      searchSeq += 1
      stopDrag()
      setExpandedNodeIds(new Set<string>())
      setSelectedNodeId(null)
      setFilteredRecent(null)
      setBlankQuery("")
      setPanX(16)
      setPanY(16)
      setZoom(1)
    },
  )

  const daemonStopped = createMemo(() =>
    props.bridgeState?.status === "stopped" ||
    props.trajectoryRes?.daemonStatus === "stopped" ||
    props.trajectoryRes?.state === "offline",
  )

  const errorText = createMemo(() => {
    if (props.error) {
      const msg = props.error instanceof Error ? props.error.message : String(props.error)
      return sanitizeScrubbedError(msg, "Failed to load trajectory map.")
    }
    const res = props.trajectoryRes
    if (res && !res.ok && res.state !== "offline" && res.daemonStatus !== "stopped" && res.error) {
      return sanitizeScrubbedError(res.error, "Failed to load trajectory map.")
    }
    return null
  })

  const visibleRecentSessions = createMemo<readonly RecentHumanSessionDto[]>(() => {
    const raw = filteredRecent() ?? props.trajectoryRes?.recent_sessions ?? []
    return raw.filter((s) =>
      isHumanTopLevelSession({
        harness: s.harness,
        title: s.title,
        promptText: s.summary,
      }),
    )
  })

  const graph = createMemo<TrajectoryCanvasGraph>(() => {
    const res = props.trajectoryRes
    const repoName = res?.pulse?.repoName ?? props.session.project?.name ?? "Repository"
    if (res?.state === "active" && res.trajectory) {
      const coreTraj = toCoreSessionTrajectory(res.trajectory)
      return computeTrajectoryCanvasLayout(coreTraj, expandedNodeIds(), [], repoName)
    }
    const coreRecent = toCoreRecentSessions(visibleRecentSessions())
    return computeTrajectoryCanvasLayout(null, expandedNodeIds(), coreRecent, repoName)
  })

  const nodeById = createMemo(() => {
    const map = new Map<string, TrajectoryCanvasNode>()
    for (const node of graph().nodes) map.set(node.id, node)
    return map
  })

  const activeSelectedNode = createMemo<TrajectoryCanvasNode | null>(() => {
    const explicit = selectedNodeId()
    if (explicit) {
      const found = nodeById().get(explicit)
      if (found) return found
    }
    return null
  })

  const connectedEdges = createMemo(() => {
    const sel = activeSelectedNode()
    const incoming: TrajectoryCanvasEdge[] = []
    const outgoing: TrajectoryCanvasEdge[] = []
    if (!sel) return { incoming, outgoing }
    for (const edge of graph().edges) {
      if (edge.toId === sel.id) incoming.push(edge)
      if (edge.fromId === sel.id) outgoing.push(edge)
    }
    return { incoming, outgoing }
  })

  const toggleExpandNode = (nodeId: string) => {
    setExpandedNodeIds((prev) => {
      const next = new Set(prev)
      if (next.has(nodeId)) next.delete(nodeId)
      else next.add(nodeId)
      return next
    })
  }

  const handleExpandActive = () => {
    const next = new Set<string>()
    const res = props.trajectoryRes
    if (res?.state === "active" && res.trajectory) {
      for (const turn of res.trajectory.turns) {
        if (turn.subagents.length > 0) {
          next.add(`turn:${turn.turnId}`)
        }
      }
    }
    setExpandedNodeIds(next)
  }

  const handleCollapseAll = () => {
    setExpandedNodeIds(new Set<string>())
  }

  const handleFitView = () => {
    const g = graph()
    const scaleX = g.width > 0 ? Math.min(1, 520 / g.width) : 1
    const scaleY = g.height > 0 ? Math.min(1, 360 / g.height) : 1
    setZoom(clampZoom(Math.min(scaleX, scaleY)))
    setPanX(12)
    setPanY(12)
  }

  const handlePointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return
    stopDrag()
    setDragging(true)
    setDragOrigin({ x: e.clientX, y: e.clientY, px: panX(), py: panY() })
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pointermove", handlePointerMove)
      window.addEventListener("pointerup", stopDrag)
      window.addEventListener("pointercancel", stopDrag)
      window.addEventListener("blur", stopDrag)
      windowDragBound = true
    }
  }

  const handleWheel = (e: WheelEvent) => {
    e.preventDefault()
    const step = e.deltaY > 0 ? -0.1 : 0.1
    setZoom((z) => clampZoom(z + step))
  }

  const handleMentionNode = (node: TrajectoryCanvasNode) => {
    const note = buildTrajectoryMentionNote(props.ctx.id, node.mentionNode)
    props.screen.composer.attach(note)
    props.screen.composer.focus()
    props.ctx.toast.show({
      title: "Mention attached",
      description: `Added ${note.label} to chat composer.`,
      variant: "success",
    })
  }

  const handleBlankSearch = async (query: string) => {
    setBlankQuery(query)
    const seq = ++searchSeq
    if (!query.trim()) {
      setFilteredRecent(null)
      return
    }
    try {
      const res = await props.onSearchRecentSessions({ query: query.trim() })
      if (seq !== searchSeq) return
      if (res && res.ok) setFilteredRecent(res.sessions)
    } catch {
      // intentional: search failure leaves existing map nodes intact without unhandled rejection
    }
  }

  const isBlankMode = createMemo(() => props.trajectoryRes?.state !== "active" || !props.trajectoryRes.trajectory)

  return (
    <div class="hm-body hm-canvas-shell" data-testid="canvas-tab-body">
      <Show when={errorText()}>
        {(msg) => (
          <div class="hm-error-banner" data-testid="canvas-error-banner">
            <div>{msg()}</div>
            <div class="hm-quick-actions">
              <span data-testid="canvas-retry-btn">
                <props.ctx.ui.Button variant="contrast" size="small" icon="refresh" onClick={() => props.onRetry()}>
                  Retry
                </props.ctx.ui.Button>
              </span>
            </div>
          </div>
        )}
      </Show>

      <Show when={daemonStopped()}>
        <div class="hm-card" data-testid="canvas-daemon-off">
          <div class="hm-card-head">
            <span class="hm-card-title">Hivemind Daemon Offline</span>
            <span class="hm-badge" data-tone="error">Stopped</span>
          </div>
          <div class="hm-muted">Start the local daemon to explore the interactive trajectory map.</div>
          <div class="hm-quick-actions">
            <span data-testid="canvas-start-daemon-btn">
              <props.ctx.ui.Button
                variant="contrast"
                size="small"
                busy={props.busyAction === "daemon"}
                disabled={props.busyAction !== null}
                onClick={() => void props.onStartDaemon()}
              >
                Start Daemon
              </props.ctx.ui.Button>
            </span>
          </div>
        </div>
      </Show>

      <Show when={!daemonStopped()}>
        <div class="hm-canvas-toolbar" data-testid="canvas-toolbar">
          <div class="hm-quick-actions">
            <span data-testid="canvas-zoom-out">
              <props.ctx.ui.Button variant="neutral" size="small" onClick={() => setZoom((z) => clampZoom(z - 0.15))}>
                -
              </props.ctx.ui.Button>
            </span>
            <span class="hm-muted" data-testid="canvas-zoom-label">{Math.round(zoom() * 100)}%</span>
            <span data-testid="canvas-zoom-in">
              <props.ctx.ui.Button variant="neutral" size="small" onClick={() => setZoom((z) => clampZoom(z + 0.15))}>
                +
              </props.ctx.ui.Button>
            </span>
            <span data-testid="canvas-fit-btn">
              <props.ctx.ui.Button variant="neutral" size="small" onClick={handleFitView}>
                Fit
              </props.ctx.ui.Button>
            </span>
            <span data-testid="canvas-collapse-all-btn">
              <props.ctx.ui.Button variant="ghost-muted" size="small" onClick={handleCollapseAll}>
                Collapse All
              </props.ctx.ui.Button>
            </span>
            <span data-testid="canvas-expand-active-btn">
              <props.ctx.ui.Button variant="ghost-muted" size="small" onClick={handleExpandActive}>
                Expand Active
              </props.ctx.ui.Button>
            </span>
          </div>
          <Show when={isBlankMode()}>
            <input
              type="search"
              class="hm-input"
              data-testid="canvas-blank-search"
              placeholder="Filter recent sessions on map..."
              value={blankQuery()}
              onInput={(e) => void handleBlankSearch(e.currentTarget.value)}
            />
          </Show>
        </div>

        <Show when={props.loading && !props.trajectoryRes}>
          <div class="hm-card" data-testid="canvas-loading">
            <props.ctx.ui.Loader size="small" />
            <span class="hm-muted">Computing trajectory map...</span>
          </div>
        </Show>

        <div
          class="hm-canvas-viewport"
          data-testid="canvas-viewport"
          data-dragging={dragging() ? "true" : "false"}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={stopDrag}
          onPointerCancel={stopDrag}
          onWheel={handleWheel}
        >
          <div
            class="hm-canvas-stage"
            data-testid="canvas-transform"
            style={{
              width: `${graph().width}px`,
              height: `${graph().height}px`,
              transform: `translate(${panX()}px, ${panY()}px) scale(${zoom()})`,
            }}
          >
            <svg
              class="hm-canvas-svg"
              width={graph().width}
              height={graph().height}
              viewBox={`0 0 ${graph().width} ${graph().height}`}
            >
              <For each={graph().edges}>
                {(edge) => {
                  const pair = createMemo(() => {
                    const fromNode = nodeById().get(edge.fromId)
                    const toNode = nodeById().get(edge.toId)
                    if (!fromNode || !toNode) return null
                    return computeEdgeCurve(fromNode, toNode)
                  })
                  return (
                    <Show when={pair()}>
                      {(geom) => (
                        <g class="hm-canvas-edge" data-edge-kind={edge.kind} data-testid={`canvas-edge-${edge.id}`}>
                          <path d={geom().d} class="hm-canvas-edge-path" data-edge-kind={edge.kind} />
                          <Show when={edge.label}>
                            <text x={geom().midX} y={geom().midY} class="hm-canvas-edge-label" text-anchor="middle">
                              {sanitizeHumanText(edge.label)}
                            </text>
                          </Show>
                        </g>
                      )}
                    </Show>
                  )
                }}
              </For>
            </svg>

            <For each={graph().nodes}>
              {(node) => {
                const isSelected = () => selectedNodeId() === node.id
                const isExpanded = () => expandedNodeIds().has(node.id)
                const tone = () => node.statusTone
                return (
                  <div
                    class="hm-canvas-node"
                    data-testid={`canvas-node-${node.id}`}
                    data-node-kind={node.kind}
                    data-tone={tone()}
                    data-selected={isSelected() ? "true" : "false"}
                    style={{
                      left: `${node.x}px`,
                      top: `${node.y}px`,
                      width: `${node.width}px`,
                      height: `${node.height}px`,
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => setSelectedNodeId(node.id)}
                  >
                    <div class="hm-canvas-node-head">
                      <span class="hm-canvas-node-kind">{sanitizeHumanText(node.harness ?? node.kind)}</span>
                      <span class="hm-badge" data-tone={tone()}>
                        {sanitizeHumanText(node.status)}
                      </span>
                    </div>
                    <div class="hm-canvas-node-label">{sanitizeHumanText(node.label, "Node")}</div>
                    <div class="hm-canvas-node-sub">
                      <span>{sanitizeHumanText(node.subtitle)}</span>
                      <Show when={node.expandable}>
                        <button
                          type="button"
                          class="hm-canvas-branch-btn"
                          data-testid={`canvas-toggle-${node.id}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleExpandNode(node.id)
                          }}
                        >
                          {isExpanded() ? "−" : `+${Math.max(1, node.hiddenChildCount)}`}
                        </button>
                      </Show>
                    </div>
                  </div>
                )
              }}
            </For>
          </div>
        </div>

        <Show when={activeSelectedNode()}>
          {(node) => {
            const isExpanded = () => expandedNodeIds().has(node().id)
            const tone = () => node().statusTone
            const endedLabel = () => formatTimestampShort(node().endedAt)
            return (
              <div class="hm-card hm-canvas-inspector" data-testid="canvas-inspector">
                <div class="hm-card-head">
                  <span class="hm-card-title" data-testid="inspector-title">
                    {sanitizeHumanText(node().label)}
                  </span>
                  <div class="hm-quick-actions">
                    <span class="hm-badge" data-testid="inspector-status-badge" data-tone={tone()}>
                      {sanitizeHumanText(node().status)}
                    </span>
                    <button
                      type="button"
                      class="hm-disclosure-btn"
                      data-testid="inspector-close-btn"
                      onClick={() => setSelectedNodeId(null)}
                    >
                      Close
                    </button>
                  </div>
                </div>

                <div class="hm-chip-row">
                  <span class="hm-chip">{node().kind}</span>
                  <Show when={node().harness}>{(h) => <span class="hm-chip">{sanitizeHumanText(h())}</span>}</Show>
                  <Show when={node().modelRef}>{(m) => <span class="hm-chip">{sanitizeHumanText(m())}</span>}</Show>
                  <span class="hm-muted" data-testid="inspector-timing">
                    {formatTimestampShort(node().startedAt)}
                    <Show when={node().endedAt !== null && endedLabel() !== "—"}>
                      <> → {endedLabel()}</>
                    </Show>
                    {" · "}
                    {formatDurationCompact(node().durationMs)}
                  </span>
                </div>

                <div class="hm-quick-actions">
                  <span data-testid="inspector-mention-btn">
                    <props.ctx.ui.Button variant="contrast" size="small" onClick={() => handleMentionNode(node())}>
                      @ Mention in Chat
                    </props.ctx.ui.Button>
                  </span>
                  <Show when={node().expandable}>
                    <span data-testid="inspector-toggle-children">
                      <props.ctx.ui.Button variant="neutral" size="small" onClick={() => toggleExpandNode(node().id)}>
                        {isExpanded() ? "Collapse Children" : "Expand Children"}
                      </props.ctx.ui.Button>
                    </span>
                  </Show>
                  <Show when={node().opencodeSessionId}>
                    {(ocId) => (
                      <span data-testid="inspector-open-session-btn">
                        <props.ctx.ui.Button
                          variant="neutral"
                          size="small"
                          onClick={() => props.onOpenSession(ocId())}
                        >
                          Open Session
                        </props.ctx.ui.Button>
                      </span>
                    )}
                  </Show>
                </div>

                <Show when={node().inputText}>
                  <div class="hm-detail-block">
                    <div class="hm-detail-label">Input Message</div>
                    <pre class="hm-detail-pre" data-testid="inspector-input">
                      {sanitizeHumanMarkdown(node().inputText)}
                    </pre>
                  </div>
                </Show>

                <Show when={node().outputText}>
                  <div class="hm-detail-block">
                    <div class="hm-detail-label">Output Summary</div>
                    <pre class="hm-detail-pre" data-testid="inspector-output">
                      {sanitizeHumanMarkdown(node().outputText)}
                    </pre>
                  </div>
                </Show>

                <Show when={node().files.length > 0 || node().commitShas.length > 0}>
                  <div class="hm-detail-block">
                    <div class="hm-detail-label">Files & Commits</div>
                    <div class="hm-chip-row">
                      <For each={node().commitShas.slice(0, 6)}>
                        {(sha) => <span class="hm-chip">{sha.slice(0, 7)}</span>}
                      </For>
                      <For each={node().files.slice(0, 8)}>
                        {(file) => <span class="hm-chip">{sanitizeHumanText(file)}</span>}
                      </For>
                    </div>
                  </div>
                </Show>

                <Show when={connectedEdges().incoming.length > 0 || connectedEdges().outgoing.length > 0}>
                  <div class="hm-detail-block">
                    <div class="hm-detail-label">Connections</div>
                    <div class="hm-chip-row">
                      <For each={connectedEdges().incoming}>
                        {(e) => (
                          <span class="hm-chip">
                            ← {sanitizeHumanText(e.label || e.kind)}
                          </span>
                        )}
                      </For>
                      <For each={connectedEdges().outgoing}>
                        {(e) => (
                          <span class="hm-chip">
                            → {sanitizeHumanText(e.label || e.kind)}
                          </span>
                        )}
                      </For>
                    </div>
                  </div>
                </Show>
              </div>
            )
          }}
        </Show>
      </Show>
    </div>
  )
}
