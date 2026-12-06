/** @jsxImportSource solid-js */
import type { Context } from "@opencode/plugin/gui"
import { For, Show, createMemo } from "solid-js"
import type { QueryGraphResponse } from "./ipc-contract.ts"

export interface GraphTabProps {
  readonly ctx: Context
  readonly graph: QueryGraphResponse | undefined
  readonly loading: boolean
  readonly error: unknown
  readonly searchQuery: string
  readonly selectedNodeId: string | null
  readonly depth: 1 | 2
  readonly onSearchChange: (query: string) => void
  readonly onDepthChange: (depth: 1 | 2) => void
  readonly onSelectNode: (nodeId: string | null) => void
  readonly onRetry: () => void
}

const CANONICAL_SCHEMA_TABLES: readonly string[] = [
  "project",
  "worktree",
  "commit_batch",
  "git_file_event",
  "working_tree_delta",
  "module_node",
  "repo_doc",
  "cochange_edge",
  "work_unit",
  "execution_run",
  "foreign_run_link",
  "compaction_epoch",
  "graph_edge",
  "verification_receipt",
  "learned_pattern",
  "retrospective_note",
  "hivemind_fts",
]

export function GraphTab(props: GraphTabProps) {
  const errorText = createMemo(() => {
    if (props.error) {
      return props.error instanceof Error ? props.error.message : String(props.error)
    }
    if (props.graph && !props.graph.ok && props.graph.error) {
      return props.graph.error
    }
    return null
  })

  const tableRows = createMemo(() => {
    const rawTables = props.graph?.tableCounts.tables ?? {}
    return CANONICAL_SCHEMA_TABLES.map((name) => ({
      name,
      count: typeof rawTables[name] === "number" ? rawTables[name] : 0,
    }))
  })

  const nodes = createMemo(() => props.graph?.nodes ?? [])
  const edges = createMemo(() => props.graph?.edges ?? [])
  const ftsHits = createMemo(() => props.graph?.ftsHits ?? [])

  return (
    <div class="hm-body" data-testid="graph-tab-body">
      <Show when={errorText()}>
        {(msg) => (
          <div class="hm-error-banner" data-testid="graph-error-banner">
            <div>{msg()}</div>
            <div class="hm-quick-actions">
              <span data-testid="graph-retry-btn">
                <props.ctx.ui.Button variant="contrast" size="small" icon="refresh" onClick={() => props.onRetry()}>
                  Retry
                </props.ctx.ui.Button>
              </span>
            </div>
          </div>
        )}
      </Show>

      <div class="hm-card" data-testid="graph-controls-card">
        <div class="hm-card-head">
          <span class="hm-card-title">SQLite & Graph Inspector (Read-Only)</span>
          <span class="hm-muted">
            {props.graph?.tableCounts.totalRows ?? 0} total rows
          </span>
        </div>
        <div class="hm-quick-actions">
          <props.ctx.ui.TextInput
            label="FTS5 search"
            placeholder="Search FTS5 (work units, commits, receipts, patterns)..."
            value={props.searchQuery}
            onInput={(value) => props.onSearchChange(value)}
            onSubmit={(value) => props.onSearchChange(value)}
          />
          <span data-testid="graph-depth-1">
            <props.ctx.ui.Button
              variant={props.depth === 1 ? "contrast" : "neutral"}
              size="small"
              onClick={() => props.onDepthChange(1)}
            >
              1 hop
            </props.ctx.ui.Button>
          </span>
          <span data-testid="graph-depth-2">
            <props.ctx.ui.Button
              variant={props.depth === 2 ? "contrast" : "neutral"}
              size="small"
              onClick={() => props.onDepthChange(2)}
            >
              2 hops
            </props.ctx.ui.Button>
          </span>
          <Show when={props.selectedNodeId}>
            <span data-testid="graph-clear-node">
              <props.ctx.ui.Button variant="neutral" size="small" onClick={() => props.onSelectNode(null)}>
                Clear Node
              </props.ctx.ui.Button>
            </span>
          </Show>
        </div>
        <Show when={props.loading}>
          <div class="hm-quick-actions">
            <props.ctx.ui.Loader size="small" />
            <span class="hm-muted">Querying control-plane.sqlite...</span>
          </div>
        </Show>
      </div>

      <div class="hm-section-title">Schema Table Counts (16 Tables + FTS5)</div>
      <div class="hm-table-counts" data-testid="graph-table-counts">
        <For each={tableRows()}>
          {(row) => (
            <div class="hm-card">
              <span class="hm-mono">{row.name}</span>
              <span class="hm-card-title">{row.count}</span>
            </div>
          )}
        </For>
      </div>

      <div class="hm-section-title">Nodes ({nodes().length})</div>
      <div class="hm-graph-grid" data-testid="graph-nodes-list">
        <Show when={nodes().length > 0} fallback={<div class="hm-muted">No matching nodes.</div>}>
          <For each={nodes()}>
            {(node) => (
              <div class="hm-card" data-testid={`graph-node-${node.id}`}>
                <div class="hm-card-head">
                  <span class="hm-mono">{node.id}</span>
                  <div class="hm-badges">
                    <span class="hm-badge">{node.kind}</span>
                    <Show when={node.status}>
                      {(status) => <span class="hm-badge">{status()}</span>}
                    </Show>
                  </div>
                </div>
                <div class="hm-card-title">{node.title}</div>
                <div class="hm-muted">{node.summary}</div>
                <Show when={node.paths.length > 0}>
                  <div class="hm-mono">{node.paths.join(", ")}</div>
                </Show>
                <div class="hm-quick-actions">
                  <span data-testid={`graph-focus-${node.id}`}>
                    <props.ctx.ui.Button
                      variant="neutral"
                      size="small"
                      onClick={() => props.onSelectNode(node.id)}
                    >
                      Inspect {props.depth}-hop neighborhood
                    </props.ctx.ui.Button>
                  </span>
                </div>
              </div>
            )}
          </For>
        </Show>
      </div>

      <div class="hm-section-title">Edges ({edges().length})</div>
      <div class="hm-graph-grid" data-testid="graph-edges-list">
        <Show when={edges().length > 0} fallback={<div class="hm-muted">No edges in view.</div>}>
          <For each={edges()}>
            {(edge) => (
              <div class="hm-card">
                <div class="hm-mono">
                  {edge.src_id} --[{edge.edge_kind}]--&gt; {edge.dst_id}
                </div>
                <div class="hm-muted">
                  source: {edge.source} · weight: {edge.weight} · confidence: {edge.confidence}
                </div>
              </div>
            )}
          </For>
        </Show>
      </div>

      <div class="hm-section-title">FTS5 Hits ({ftsHits().length})</div>
      <div class="hm-graph-grid" data-testid="graph-fts-list">
        <Show when={ftsHits().length > 0} fallback={<div class="hm-muted">No FTS5 matches.</div>}>
          <For each={ftsHits()}>
            {(hit) => (
              <div class="hm-card">
                <div class="hm-card-head">
                  <span class="hm-mono">{hit.entityId}</span>
                  <span class="hm-badge">{hit.entityKind}</span>
                </div>
                <div class="hm-card-title">{hit.title}</div>
                <div class="hm-muted">{hit.body}</div>
              </div>
            )}
          </For>
        </Show>
      </div>
    </div>
  )
}
