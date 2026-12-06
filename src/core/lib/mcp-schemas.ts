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
      "Get a concise briefing for the current repository or task: live branch and verification status, recent commits, active or related prior sessions, relevant decisions, known pitfalls, and rejected approaches. Automatically indexes unindexed Git repositories.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["repo"],
      properties: {
        repo: {
          type: "string",
          description: "Path or name of the target Git repository (use '.' for the current repository)",
        },
        mode: {
          type: "string",
          enum: ["main", "subagent"],
          description: "Briefing mode: 'main' for a top-level session (<= 500 tokens) or 'subagent' for a focused worker (<= 450 tokens)",
        },
        role: {
          type: "string",
          description: "Worker role when mode is 'subagent' (for example: executor, researcher, reviewer, planner)",
        },
        prompt_hint: {
          type: "string",
          description: "Short description of the current user request or task to rank the most relevant prior sessions and docs",
        },
        scope_paths: {
          type: "array",
          items: { type: "string" },
          description: "Repository-relative file or directory paths to focus contracts, covering tests, and pitfalls",
        },
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Optional repository-relative focus paths (alias for scope_paths)",
        },
        run_id: {
          type: "string",
          description: "Optional active run ID to narrow session and loop context",
        },
        max_tokens: {
          type: "number",
          description: "Optional response token cap (maximum 500 for main, 450 for subagent)",
        },
      },
    },
  },
  {
    name: "hivemind_search",
    description:
      "Search past sessions, architectural decisions, specs, commits, code contracts, deliverables, and recorded lessons across one repository or all tracked repositories using plain English or code identifiers (<= 800 tokens).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: {
          type: "string",
          description: "Plain-English question, error message, or code identifier to search for",
        },
        repo: {
          type: "string",
          description: "Optional repository path or name to restrict search to one repo (use '.' for the current repository; omit to search across repos)",
        },
        repo_path: {
          type: "string",
          description: "Optional repository path to restrict search to one repo (alias for repo)",
        },
        wing_project_id: {
          type: "string",
          description: "Optional tracked repository ID (prj_*) filter",
        },
        room_id: {
          type: "string",
          description: "Optional module ID (mod_*) or workstream ID (ws_*) filter",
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
          description: "Optional category filter for the type of memory entry to return",
        },
        include_history: {
          type: "boolean",
          description: "When true, also include superseded or invalidated historical entries (badged and downranked)",
        },
        limit: {
          type: "number",
          description: "Maximum number of results to return (default 10, maximum 50)",
        },
        max_tokens: {
          type: "number",
          description: "Optional response token cap (maximum 800)",
        },
      },
    },
  },
  {
    name: "hivemind_traverse",
    description:
      "Inspect structured repository dependencies and history: file blast-radius impact (mode='impact'), commit/session lineage, linked specs/tickets, workflow loops, or cross-repository links (<= 800 tokens).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["repo"],
      properties: {
        repo: {
          type: "string",
          description: "Path or name of the target Git repository (use '.' for the current repository)",
        },
        mode: {
          type: "string",
          enum: ["impact", "lineage", "artifacts", "loops", "tunnels"],
          description:
            "Inspection mode: 'impact' (owning modules, contracts, callers, co-changed files, covering tests, pitfalls), 'lineage', 'artifacts', 'loops', or 'tunnels' (related links across modules or repos)",
        },
        node_id: {
          type: "string",
          description: "Optional entity ID (module, artifact, workstream, loop, or run) to traverse from",
        },
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Repository-relative file paths for impact analysis or scoped traversal",
        },
        query: {
          type: "string",
          description: "Optional plain-English or identifier filter to locate starting nodes",
        },
        depth: {
          type: "number",
          enum: [1, 2],
          description: "Graph hop depth (1 or 2)",
        },
        kinds: {
          type: "array",
          items: { type: "string" },
          description: "Optional entity kind filters",
        },
        max_tokens: {
          type: "number",
          description: "Optional response token cap (maximum 800)",
        },
      },
    },
  },
  {
    name: "hivemind_record",
    description:
      "Save an explicit architectural decision, retrospective lesson, verification receipt, pitfall pattern, checkpoint, workstream update, loop gate result, workstream reassignment, or workflow setup update (<= 300 tokens).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["repo", "kind", "payload"],
      properties: {
        repo: {
          type: "string",
          description: "Path or name of the target Git repository (use '.' for the current repository)",
        },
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
          description: "Type of record to save",
        },
        workstream_id: { type: "string", description: "Optional existing workstream ID (ws_*)" },
        work_unit_id: { type: "string", description: "Optional legacy work unit or workstream ID" },
        run_id: { type: "string", description: "Optional existing run ID (run_*)" },
        portable: { type: "boolean", description: "When true, export secret-scrubbed team files under .hivemind/" },
        payload: {
          type: "object",
          additionalProperties: true,
          description:
            "Fields by kind: " +
            "decision|retro: { summary, target_ref?, evidence_ref?, scope? ('project'|'module'|'harness'|'loop'), category? }; " +
            "receipt: { command, exit_code?, outcome? ('pass'|'fail'|'timeout'|'cancelled'), git_head_sha?, dirty_tree_digest?, covered_paths?, duration_ms?, error_sig_normalized?, output_excerpt?, origin? ('cli'|'hook'|'ci'), module_id?, run_id? }; " +
            "pattern: { symptom, root_cause, fix_rule, category? ('pitfall'|'build'|'test'|'contract'|'tool_quirk'), trigger_glob?, normalized_sig?, module_id?, failing_receipt_id?, passing_receipt_id?, repair_diff_summary?, repair_commit_sha?, occurrences? }; " +
            "checkpoint: { summary_md|summary, touched_paths?, kind? ('auto'|'manual'|'checkpoint'|'handoff'), git_head_sha?, worktree_tree_sha?, decisions?, open_blockers?, raw_source_ref?, run_id? }; " +
            "workstream|work_unit: { title, slug?, kind?, status?, external_ref?, branch?, base_commit_sha?, latest_commit_sha?, target_modules? }; " +
            "loop_gate: { workflow_loop_id, gate_status, exit_gate_status?, preflight_gate_status?, evidence_ref? }; " +
            "workstream_reassign: { run_id, to_workstream_id, from_workstream_id?, workstream_id? }; " +
            "workflow_init: { workflow_contract_tier?, target_modules?, summary? }",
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
            exit_gate_status: { type: "string" },
            preflight_gate_status: { type: "string" },
            next_recommended_loop_kind: { type: "string" },
            next_continuation_target: { type: "string" },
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
