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
      "Orient on live Repo/Git state, active WorkUnits, sibling-harness overlap, recent CommitBatches, run StalenessVerdicts, and module pitfalls (<= 600 tok). Auto-bootstraps cold Git repos.",
    _meta: { "antigravity/alwaysLoad": true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["repo"],
      properties: {
        repo: { type: "string", description: "Path inside the target Git repository" },
        run_id: { type: "string", description: "Optional execution run ID for epoch focus" },
        paths: { type: "array", items: { type: "string" }, description: "Optional repo-relative focus paths" },
        max_tokens: { type: "number", description: "Optional token cap (max 600)" },
      },
    },
  },
  {
    name: "hivemind_traverse",
    description:
      "Traverse 1-2 hops across WorkUnits, CommitBatches, ExecutionRuns, CompactionEpochs, VerificationReceipts, LearnedPatterns, RetrospectiveNotes, and RepoDocs with FTS5 recall (<= 800 tok).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["repo"],
      properties: {
        repo: { type: "string", description: "Path inside the target Git repository" },
        node_id: { type: "string", description: "Optional canonical ID to traverse from" },
        query: { type: "string", description: "Optional FTS5 search query" },
        depth: { type: "number", enum: [1, 2], description: "Traversal hop depth (1 or 2)" },
        kinds: { type: "array", items: { type: "string" }, description: "Optional entity kind filters" },
        max_tokens: { type: "number", description: "Optional token cap (max 800)" },
      },
    },
  },
  {
    name: "hivemind_impact",
    description:
      "Analyze polyglot CoChangeEdge neighbors, affected ModuleNodes + test commands, stale/missing VerificationReceipts, and matching LearnedPatterns for paths (<= 600 tok).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["repo", "paths"],
      properties: {
        repo: { type: "string", description: "Path inside the target Git repository" },
        paths: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          description: "Repo-relative paths to evaluate blast radius for",
        },
        max_tokens: { type: "number", description: "Optional token cap (max 600)" },
      },
    },
  },
  {
    name: "hivemind_record",
    description:
      "Git-validated atomic write for checkpoints, decisions, learned patterns, verification receipts, retrospective notes, and work units (<= 300 tok ack).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["repo", "kind", "payload"],
      properties: {
        repo: { type: "string", description: "Path inside the target Git repository" },
        kind: {
          type: "string",
          enum: ["checkpoint", "decision", "pattern", "receipt", "retro", "work_unit"],
          description: "Record type to persist",
        },
        work_unit_id: { type: "string", description: "Optional existing WorkUnit ID (wu_*)" },
        run_id: { type: "string", description: "Optional existing ExecutionRun ID (run_*)" },
        portable: { type: "boolean", description: "When true, sync scrubbed portable .hivemind/ JSONL views" },
        payload: {
          type: "object",
          additionalProperties: true,
          description:
            "Per-kind payload: " +
            "checkpoint: { summary_md|summary, touched_paths?, kind? ('auto'|'manual'|'checkpoint'|'handoff'), git_head_sha?, worktree_tree_sha?, decisions?, open_blockers?, raw_source_ref?, run_id? }; " +
            "decision|retro: { summary, target_ref?, evidence_ref?, scope? ('project'|'module'|'harness'), category? }; " +
            "pattern: { symptom, root_cause, fix_rule, category? ('pitfall'|'build'|'test'|'contract'|'tool_quirk'), trigger_glob?, normalized_sig?, module_id?, failing_receipt_id?, passing_receipt_id?, repair_diff_summary?, repair_commit_sha?, occurrences? }; " +
            "receipt: { command, exit_code?, outcome? ('pass'|'fail'|'timeout'|'cancelled'), git_head_sha?, dirty_tree_digest?, covered_paths?, duration_ms?, error_sig_normalized?, output_excerpt?, origin? ('cli'|'hook'|'ci'), module_id?, run_id? }; " +
            "work_unit: { title, slug?, kind? ('epic'|'milestone'|'pr'|'ticket'|'branch_goal'|'adhoc'), status? ('discovered'|'active'|'blocked'|'engineering_verified'|'uat_pending'|'done'|'superseded'), external_ref?, branch?, base_commit_sha?, latest_commit_sha?, target_modules? }",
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
            scope: { type: "string", enum: ["project", "module", "harness"] },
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
          },
        },
      },
    },
  },
]
