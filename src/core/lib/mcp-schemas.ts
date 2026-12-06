export interface McpToolDefinition {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
  readonly _meta?: Record<string, unknown>
}

export const MCP_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: "hivemind_orient",
    description:
      "Craft cache-safe L0/L1 session warm-up for main sessions (<= 500 tok) or role-scoped subagents (<= 450 tok) with live Git pulse, active workstreams/sessions, pitfalls, and rejections. Auto-bootstraps cold Git repos.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["repo"],
      properties: {
        repo: { type: "string", description: "Path inside the target Git repository" },
        mode: {
          type: "string",
          enum: ["main", "subagent"],
          description: "Warm-up frame mode: 'main' (<= 500 tok) or 'subagent' (<= 450 tok)",
        },
        role: {
          type: "string",
          description: "Subagent role when mode is 'subagent' (e.g. executor, researcher, reviewer, planner)",
        },
        prompt_hint: {
          type: "string",
          description: "Task prompt or query hint used to rank relevant sessions, artifacts, and deliverables",
        },
        scope_paths: {
          type: "array",
          items: { type: "string" },
          description: "Target repo-relative paths for subagent contract, test, and pitfall scoping",
        },
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Optional repo-relative focus paths (alias for scope_paths)",
        },
        run_id: { type: "string", description: "Optional execution run ID for epoch and loop focus" },
        max_tokens: { type: "number", description: "Optional token cap (max 500 main / 450 subagent)" },
      },
    },
  },
  {
    name: "hivemind_search",
    description:
      "Natural-language 4-signal relevance-gated hybrid search (local vector cosine + FTS5 BM25 + graph/tunnel proximity + validity/grounding) across Palace Wings, Rooms, and Halls (<= 800 tok).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: {
          type: "string",
          description: "Natural-language or symbol query for hybrid vector, FTS5, and tunnel recall",
        },
        repo: { type: "string", description: "Optional path inside a Git repository to scope active Wing" },
        repo_path: {
          type: "string",
          description: "Optional path inside a Git repository to scope active Wing (alias for repo)",
        },
        wing_project_id: {
          type: "string",
          description: "Optional Palace Wing project_id (prj_*) filter",
        },
        room_id: {
          type: "string",
          description: "Optional Palace Room (module_id or workstream_id) filter",
        },
        hall: {
          type: "string",
          enum: [
            "code_contracts",
            "living_artifacts",
            "glossary_terms",
            "loops_gates",
            "turns_intents",
            "deliverables",
            "commits_trailers",
            "decisions_patterns",
          ],
          description: "Optional Palace Hall memory class filter",
        },
        include_history: {
          type: "boolean",
          description: "When true, include superseded, invalidated, or contradicted entries (downranked and badged)",
        },
        limit: { type: "number", description: "Maximum number of ranked hits to return (default 10, max 50)" },
        max_tokens: { type: "number", description: "Optional token cap (max 800)" },
      },
    },
  },
  {
    name: "hivemind_traverse",
    description:
      "Unified deterministic graph and impact traversal across blast radius (mode='impact'), lineage, living artifacts, nested workflow loops, and cross-wing tunnels (<= 800 tok).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["repo"],
      properties: {
        repo: { type: "string", description: "Path inside the target Git repository" },
        mode: {
          type: "string",
          enum: ["impact", "lineage", "artifacts", "loops", "tunnels"],
          description:
            "Traversal mode: 'impact' (co-change, owning modules, tests, receipts, pitfalls), 'lineage', 'artifacts', 'loops', or 'tunnels'",
        },
        node_id: { type: "string", description: "Optional canonical ID to traverse from" },
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Repo-relative paths for blast-radius impact analysis or path scoping",
        },
        query: { type: "string", description: "Optional FTS5 or identifier query" },
        depth: { type: "number", enum: [1, 2], description: "Traversal hop depth (1 or 2)" },
        kinds: { type: "array", items: { type: "string" }, description: "Optional entity kind filters" },
        max_tokens: { type: "number", description: "Optional token cap (max 800)" },
      },
    },
  },
  {
    name: "hivemind_record",
    description:
      "Explicit high-trust atomic write for decisions, retros, receipts, learned patterns, checkpoints, workstreams, loop gates, workstream reassignments, and workflow init (<= 300 tok ack).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["repo", "kind", "payload"],
      properties: {
        repo: { type: "string", description: "Path inside the target Git repository" },
        kind: {
          type: "string",
          enum: [
            "decision",
            "retro",
            "receipt",
            "pattern",
            "checkpoint",
            "workstream",
            "work_unit",
            "loop_gate",
            "workstream_reassign",
            "workflow_init",
          ],
          description: "Record type to persist",
        },
        workstream_id: { type: "string", description: "Optional existing Workstream ID (ws_*)" },
        work_unit_id: { type: "string", description: "Optional existing WorkUnit/Workstream ID" },
        run_id: { type: "string", description: "Optional existing ExecutionRun ID (run_*)" },
        portable: { type: "boolean", description: "When true, sync scrubbed portable .hivemind/ JSONL views" },
        payload: {
          type: "object",
          additionalProperties: true,
          description:
            "Per-kind payload: " +
            "decision|retro: { summary, target_ref?, evidence_ref?, scope? ('project'|'module'|'harness'|'loop'), category? }; " +
            "receipt: { command, exit_code?, outcome? ('pass'|'fail'|'timeout'|'cancelled'), git_head_sha?, dirty_tree_digest?, covered_paths?, duration_ms?, error_sig_normalized?, output_excerpt?, origin? ('cli'|'hook'|'ci'), module_id?, run_id? }; " +
            "pattern: { symptom, root_cause, fix_rule, category? ('pitfall'|'build'|'test'|'contract'|'tool_quirk'), trigger_glob?, normalized_sig?, module_id?, failing_receipt_id?, passing_receipt_id?, repair_diff_summary?, repair_commit_sha?, occurrences? }; " +
            "checkpoint: { summary_md|summary, touched_paths?, kind? ('auto'|'manual'|'checkpoint'|'handoff'), git_head_sha?, worktree_tree_sha?, decisions?, open_blockers?, raw_source_ref?, run_id? }; " +
            "workstream|work_unit: { title, slug?, kind?, status?, external_ref?, branch?, base_commit_sha?, latest_commit_sha?, target_modules? }; " +
            "loop_gate: { workflow_loop_id, gate_status, evidence_ref? }; " +
            "workstream_reassign: { run_id, to_workstream_id, from_workstream_id? }; " +
            "workflow_init: { workflow_contract_tier?, target_modules? }",
          properties: {
            summary: { type: "string" },
            summary_md: { type: "string" },
            title: { type: "string" },
            slug: { type: "string" },
            kind: { type: "string" },
            status: { type: "string" },
            external_ref: { type: "string" },
            branch: { type: "string" },
            base_commit_sha: { type: "string" },
            latest_commit_sha: { type: "string" },
            target_modules: { type: "array", items: { type: "string" } },
            target_ref: { type: "string" },
            evidence_ref: { type: "string" },
            scope: { type: "string", enum: ["project", "module", "harness", "loop"] },
            category: { type: "string" },
            touched_paths: { type: "array", items: { type: "string" } },
            decisions: { type: "array", items: { type: "string" } },
            open_blockers: { type: "array", items: { type: "string" } },
            raw_source_ref: { type: "string" },
            symptom: { type: "string" },
            root_cause: { type: "string" },
            fix_rule: { type: "string" },
            trigger_glob: { type: "string" },
            normalized_sig: { type: "string" },
            module_id: { type: "string" },
            failing_receipt_id: { type: "string" },
            passing_receipt_id: { type: "string" },
            repair_diff_summary: { type: "string" },
            repair_commit_sha: { type: "string" },
            occurrences: { type: "number" },
            command: { type: "string" },
            exit_code: { type: "number" },
            outcome: { type: "string", enum: ["pass", "fail", "timeout", "cancelled"] },
            git_head_sha: { type: "string" },
            worktree_tree_sha: { type: "string" },
            dirty_tree_digest: { type: "string" },
            covered_paths: { type: "array", items: { type: "string" } },
            duration_ms: { type: "number" },
            error_sig_normalized: { type: "string" },
            output_excerpt: { type: "string" },
            origin: { type: "string", enum: ["cli", "hook", "ci"] },
            run_id: { type: "string" },
            workflow_loop_id: { type: "string" },
            gate_status: { type: "string" },
            workstream_id: { type: "string" },
            from_workstream_id: { type: "string" },
            to_workstream_id: { type: "string" },
            workflow_contract_tier: { type: "string" },
          },
        },
      },
    },
  },
]
