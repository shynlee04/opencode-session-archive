import { Ipc } from "@opencode/plugin/gui"
import { Schema } from "effect"

const AnyRecordSchema = Schema.Record(Schema.String, Schema.Unknown)

export const DaemonStatusSchema = Schema.Literals(["running", "stopped", "reconnecting", "error"])
export type DaemonStatus = typeof DaemonStatusSchema.Type

export const DaemonBridgeStateSchema = Schema.Struct({
  status: DaemonStatusSchema,
  repoCount: Schema.Number,
  runningCount: Schema.Number,
  attentionCount: Schema.Number,
  daemonPort: Schema.NullOr(Schema.Number),
  lastError: Schema.NullOr(Schema.String),
  updatedAt: Schema.Number,
})
export type DaemonBridgeState = typeof DaemonBridgeStateSchema.Type

export const HubUpdatedEventSchema = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  kind: Schema.String,
  ts: Schema.Number,
})
export type HubUpdatedEvent = typeof HubUpdatedEventSchema.Type

export const ProjectRefInputSchema = Schema.Union([
  Schema.Struct({
    projectId: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  Schema.NullOr(Schema.String),
  Schema.Undefined,
])
export type ProjectRefInput = typeof ProjectRefInputSchema.Type

export const HubResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  daemonStatus: DaemonStatusSchema,
  error: Schema.optional(Schema.NullOr(Schema.String)),
  projects: Schema.Array(AnyRecordSchema),
  project: Schema.NullOr(AnyRecordSchema),
  worktrees: Schema.Array(AnyRecordSchema),
  workstreams: Schema.Array(AnyRecordSchema),
  work_units: Schema.Array(AnyRecordSchema),
  workflow_loops: Schema.Array(AnyRecordSchema),
  living_artifacts: Schema.Array(AnyRecordSchema),
  turn_anchors: Schema.Array(AnyRecordSchema),
  task_dispatches: Schema.Array(AnyRecordSchema),
  handoff_bundles: Schema.Array(AnyRecordSchema),
  runs: Schema.Array(AnyRecordSchema),
  foreign_run_links: Schema.Array(AnyRecordSchema),
  commit_batches: Schema.Array(AnyRecordSchema),
  deltas: Schema.Array(AnyRecordSchema),
  material_deltas: Schema.Array(AnyRecordSchema),
  noise_deltas: Schema.Array(AnyRecordSchema),
  receipts: Schema.Array(AnyRecordSchema),
  latest_receipt: Schema.NullOr(AnyRecordSchema),
  receipt_badge: Schema.String,
  receipt_health: Schema.NullOr(AnyRecordSchema),
  active_staleness: Schema.String,
  active_count: Schema.Number,
  active_only: Schema.Boolean,
  closeout_gate: Schema.NullOr(AnyRecordSchema),
  patterns: Schema.Array(AnyRecordSchema),
  notes: Schema.Array(AnyRecordSchema),
  modules: Schema.Array(AnyRecordSchema),
  docs: Schema.Array(AnyRecordSchema),
  setup: Schema.NullOr(AnyRecordSchema),
})
export type HubResponse = typeof HubResponseSchema.Type

export const QueryGraphInputSchema = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  query: Schema.optional(Schema.NullOr(Schema.String)),
  nodeId: Schema.optional(Schema.NullOr(Schema.String)),
  depth: Schema.optional(Schema.NullOr(Schema.Literals([1, 2]))),
  kinds: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  limit: Schema.optional(Schema.NullOr(Schema.Number)),
})
export type QueryGraphInput = typeof QueryGraphInputSchema.Type

export const QueryGraphResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  exists: Schema.Boolean,
  error: Schema.optional(Schema.NullOr(Schema.String)),
  nodes: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      kind: Schema.String,
      projectId: Schema.NullOr(Schema.String),
      title: Schema.String,
      summary: Schema.String,
      paths: Schema.Array(Schema.String),
      status: Schema.optional(Schema.String),
    }),
  ),
  edges: Schema.Array(
    Schema.Struct({
      src_id: Schema.String,
      dst_id: Schema.String,
      edge_kind: Schema.String,
      source: Schema.Literals(["graph_edge", "fk"]),
      weight: Schema.Number,
      confidence: Schema.Number,
      evidence_ref: Schema.NullOr(Schema.String),
    }),
  ),
  ftsHits: Schema.Array(
    Schema.Struct({
      entityId: Schema.String,
      entityKind: Schema.String,
      projectId: Schema.NullOr(Schema.String),
      title: Schema.String,
      body: Schema.String,
      paths: Schema.String,
      rank: Schema.Number,
    }),
  ),
  tableCounts: Schema.Struct({
    exists: Schema.Boolean,
    totalRows: Schema.Number,
    tables: Schema.Record(Schema.String, Schema.Number),
  }),
})
export type QueryGraphResponse = typeof QueryGraphResponseSchema.Type

export const RunStageAInitInputSchema = Schema.Struct({
  repoPath: Schema.String,
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  portable: Schema.optional(Schema.Boolean),
})
export type RunStageAInitInput = typeof RunStageAInitInputSchema.Type

export const RunStageAInitResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.NullOr(Schema.String)),
  project_id: Schema.optional(Schema.String),
  canonical_root: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  head_sha: Schema.optional(Schema.NullOr(Schema.String)),
  init_stage: Schema.optional(Schema.String),
  worktrees: Schema.optional(Schema.Number),
  commits_indexed: Schema.optional(Schema.Number),
  modules: Schema.optional(Schema.Number),
  cochange_edges: Schema.optional(Schema.Number),
  repo_docs: Schema.optional(Schema.Number),
  deltas: Schema.optional(Schema.Number),
})
export type RunStageAInitResponse = typeof RunStageAInitResponseSchema.Type

export const AutoSplitSignalKindSchema = Schema.Literals([
  "STALE_RESUMPTION",
  "WINDOW_FATIGUE",
  "TOPIC_SWITCH",
  "MULTI_SLICE_SPLIT",
])

export const EvaluateAutoSplitInputSchema = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  repoName: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.NullOr(Schema.String)),
  headSha: Schema.optional(Schema.NullOr(Schema.String)),
  targetHarnessId: Schema.optional(Schema.String),
  goal: Schema.String,
  newerCommits: Schema.optional(Schema.Number),
  externalOverlapRatio: Schema.optional(Schema.Number),
  compactionEpochs: Schema.optional(Schema.Number),
  liveTokens: Schema.optional(Schema.Number),
  activeModelContextLimit: Schema.optional(Schema.Number),
  consecutiveFailingToolLoops: Schema.optional(Schema.Number),
  draftText: Schema.optional(Schema.String),
  draftTargets: Schema.optional(Schema.Array(Schema.String)),
  draftHasExplicitTargets: Schema.optional(Schema.Boolean),
  sessionAndCochangePaths: Schema.optional(Schema.Array(Schema.String)),
  draftTargetOverlapWithSessionAndCochange: Schema.optional(Schema.Number),
  draftDistinctTargetModules: Schema.optional(Schema.Number),
  draftTargetModules: Schema.optional(Schema.Array(Schema.String)),
  verifiedFiles: Schema.optional(Schema.Array(Schema.String)),
  unverifiedFiles: Schema.optional(Schema.Array(Schema.String)),
  blockers: Schema.optional(Schema.Array(Schema.String)),
  pitfalls: Schema.optional(Schema.Array(Schema.String)),
  recentCommits: Schema.optional(Schema.Array(Schema.String)),
})
export type EvaluateAutoSplitInput = typeof EvaluateAutoSplitInputSchema.Type

export const EvaluateAutoSplitResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.NullOr(Schema.String)),
  verdict: Schema.Literals(["stay", "suggest_split", "strong_split"]),
  activeSignals: Schema.Array(AutoSplitSignalKindSchema),
  signals: Schema.Array(
    Schema.Struct({
      kind: AutoSplitSignalKindSchema,
      active: Schema.Boolean,
      severity: Schema.Literals(["none", "moderate", "hard"]),
      reason: Schema.String,
    }),
  ),
  tokenRatio: Schema.NullOr(Schema.Number),
  reasons: Schema.Array(Schema.String),
  gitContinuityPacket: AnyRecordSchema,
  afkPacket: AnyRecordSchema,
  packet: AnyRecordSchema,
})
export type EvaluateAutoSplitResponse = typeof EvaluateAutoSplitResponseSchema.Type

export const StartDaemonResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  status: DaemonStatusSchema,
  port: Schema.NullOr(Schema.Number),
  pid: Schema.NullOr(Schema.Number),
  error: Schema.optional(Schema.NullOr(Schema.String)),
})
export type StartDaemonResponse = typeof StartDaemonResponseSchema.Type

export const SkillPackItemSchema = Schema.Struct({
  name: Schema.String,
  installed: Schema.Boolean,
  up_to_date: Schema.Boolean,
  target_path: Schema.String,
})
export type SkillPackItem = typeof SkillPackItemSchema.Type

export const SkillsReadinessSchema = Schema.Struct({
  scope: Schema.Literals(["global", "project"]),
  installed: Schema.Boolean,
  up_to_date: Schema.Boolean,
  skills_count: Schema.Number,
  skills: Schema.Array(SkillPackItemSchema),
})
export type SkillsReadiness = typeof SkillsReadinessSchema.Type

export const SetupReadinessResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  daemonStatus: DaemonStatusSchema,
  error: Schema.optional(Schema.NullOr(Schema.String)),
  daemon: Schema.NullOr(AnyRecordSchema),
  projects_count: Schema.Number,
  project: Schema.NullOr(AnyRecordSchema),
  harnesses: Schema.Array(
    Schema.Struct({
      harness: Schema.String,
      config_path: Schema.String,
      exists: Schema.Boolean,
      wired: Schema.Boolean,
    }),
  ),
  acp_registry: Schema.Struct({
    available: Schema.Boolean,
    entry_count: Schema.Number,
    quarantined_count: Schema.Number,
    v1_verified_count: Schema.Number,
    entries: Schema.Array(AnyRecordSchema),
  }),
  skills: Schema.NullOr(SkillsReadinessSchema),
  diagnostics: Schema.optional(Schema.NullOr(AnyRecordSchema)),
})
export type SetupReadinessResponse = typeof SetupReadinessResponseSchema.Type

export const RunImpactedTestsInputSchema = Schema.Struct({
  projectId: Schema.String,
  command: Schema.optional(Schema.NullOr(Schema.String)),
  paths: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  workUnitId: Schema.optional(Schema.NullOr(Schema.String)),
  runId: Schema.optional(Schema.NullOr(Schema.String)),
})
export type RunImpactedTestsInput = typeof RunImpactedTestsInputSchema.Type

export const RunImpactedTestsResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  actionKind: Schema.Literal("test"),
  error: Schema.optional(Schema.NullOr(Schema.String)),
  receipt: Schema.NullOr(AnyRecordSchema),
  stale_invalidated: Schema.optional(Schema.Number),
  synthesized_pattern_id: Schema.optional(Schema.NullOr(Schema.String)),
  closeout_gate: Schema.optional(Schema.NullOr(AnyRecordSchema)),
})
export type RunImpactedTestsResponse = typeof RunImpactedTestsResponseSchema.Type

export const StageHandoffAttachmentInputSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  mime: Schema.optional(Schema.NullOr(Schema.String)),
  path: Schema.String,
})
export type StageHandoffAttachmentInput = typeof StageHandoffAttachmentInputSchema.Type

export const StageHandoffAttachmentSchema = Schema.Struct({
  sha256: Schema.String,
  fileUri: Schema.String,
  filename: Schema.String,
  mime: Schema.String,
  exists: Schema.Boolean,
  supported: Schema.Boolean,
})
export type StageHandoffAttachment = typeof StageHandoffAttachmentSchema.Type

export const StageHandoffPacketInputSchema = Schema.Struct({
  projectId: Schema.String,
  workUnitId: Schema.optional(Schema.NullOr(Schema.String)),
  workstreamId: Schema.optional(Schema.NullOr(Schema.String)),
  targetHarness: Schema.optional(Schema.NullOr(Schema.String)),
  createSuccessorRun: Schema.optional(Schema.Boolean),
  sourceRunId: Schema.optional(Schema.NullOr(Schema.String)),
  goal: Schema.optional(Schema.NullOr(Schema.String)),
  modelRef: Schema.optional(Schema.NullOr(Schema.String)),
  attachments: Schema.optional(Schema.Array(StageHandoffAttachmentInputSchema)),
  draftText: Schema.optional(Schema.NullOr(Schema.String)),
  stageFrom: Schema.optional(Schema.NullOr(Schema.String)),
  stageTo: Schema.optional(Schema.NullOr(Schema.String)),
  triggerSignal: Schema.optional(Schema.NullOr(Schema.String)),
})
export type StageHandoffPacketInput = typeof StageHandoffPacketInputSchema.Type

export const StageHandoffPacketResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.NullOr(Schema.String)),
  project_id: Schema.optional(Schema.String),
  handoff_id: Schema.optional(Schema.NullOr(Schema.String)),
  packet: Schema.NullOr(AnyRecordSchema),
  manifest_markdown: Schema.NullOr(Schema.String),
  bundle_path: Schema.NullOr(Schema.String),
  attachments: Schema.Array(StageHandoffAttachmentSchema),
  successor_run_id: Schema.optional(Schema.NullOr(Schema.String)),
  supersedes_run_id: Schema.optional(Schema.NullOr(Schema.String)),
})
export type StageHandoffPacketResponse = typeof StageHandoffPacketResponseSchema.Type

export const GetOrientChipInputSchema = Schema.Struct({
  projectId: Schema.String,
  runId: Schema.optional(Schema.NullOr(Schema.String)),
  paths: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  maxTokens: Schema.optional(Schema.Number),
})
export type GetOrientChipInput = typeof GetOrientChipInputSchema.Type

export const GetOrientChipResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.NullOr(Schema.String)),
  project_id: Schema.optional(Schema.String),
  repo: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.NullOr(Schema.String)),
  head_sha: Schema.optional(Schema.NullOr(Schema.String)),
  receipt: Schema.optional(Schema.String),
  markdown: Schema.optional(Schema.String),
  payload: Schema.optional(Schema.NullOr(AnyRecordSchema)),
})
export type GetOrientChipResponse = typeof GetOrientChipResponseSchema.Type

export const ReassignWorkstreamInputSchema = Schema.Struct({
  projectId: Schema.String,
  runId: Schema.String,
  targetWorkstreamId: Schema.String,
})
export type ReassignWorkstreamInput = typeof ReassignWorkstreamInputSchema.Type

export const ReassignWorkstreamResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.NullOr(Schema.String)),
  project_id: Schema.optional(Schema.String),
  run_id: Schema.optional(Schema.String),
  workstream_id: Schema.optional(Schema.String),
  canonical_namespace: Schema.optional(Schema.String),
  assignment_state: Schema.optional(Schema.String),
  updated_loops: Schema.optional(Schema.Number),
  updated_commits: Schema.optional(Schema.Number),
  updated_receipts: Schema.optional(Schema.Number),
})
export type ReassignWorkstreamResponse = typeof ReassignWorkstreamResponseSchema.Type

export const InstallSkillsInputSchema = Schema.Struct({
  scope: Schema.Literals(["global", "project"]),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  projectDir: Schema.optional(Schema.NullOr(Schema.String)),
})
export type InstallSkillsInput = typeof InstallSkillsInputSchema.Type

export const InstallSkillsResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.NullOr(Schema.String)),
  scope: Schema.Literals(["global", "project"]),
  installed_count: Schema.Number,
  skills: Schema.Array(AnyRecordSchema),
})
export type InstallSkillsResponse = typeof InstallSkillsResponseSchema.Type

export const WireHarnessesInputSchema = Schema.Struct({
  scope: Schema.optional(Schema.Literals(["global", "project"])),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  projectDir: Schema.optional(Schema.NullOr(Schema.String)),
  includeOpencode: Schema.optional(Schema.Boolean),
})
export type WireHarnessesInput = typeof WireHarnessesInputSchema.Type

export const WireHarnessesResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.NullOr(Schema.String)),
  updated_count: Schema.Number,
  targets: Schema.Array(AnyRecordSchema),
})
export type WireHarnessesResponse = typeof WireHarnessesResponseSchema.Type

export const GetEcosystemDiagnosticsInputSchema = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  strict: Schema.optional(Schema.Boolean),
})
export type GetEcosystemDiagnosticsInput = typeof GetEcosystemDiagnosticsInputSchema.Type

export const GetEcosystemDiagnosticsResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.NullOr(Schema.String)),
  healthy: Schema.Boolean,
  total_objects: Schema.Number,
  checks: Schema.Array(AnyRecordSchema),
  summary: Schema.String,
  report: Schema.NullOr(AnyRecordSchema),
})
export type GetEcosystemDiagnosticsResponse = typeof GetEcosystemDiagnosticsResponseSchema.Type

export const DaemonIpc = Ipc.define({
  id: "hivemind-substrate.daemon",
  state: DaemonBridgeStateSchema,
  methods: {
    getHub: {
      input: ProjectRefInputSchema,
      output: HubResponseSchema,
    },
    queryGraph: {
      input: QueryGraphInputSchema,
      output: QueryGraphResponseSchema,
    },
    runStageAInit: {
      input: RunStageAInitInputSchema,
      output: RunStageAInitResponseSchema,
    },
    evaluateAutoSplit: {
      input: EvaluateAutoSplitInputSchema,
      output: EvaluateAutoSplitResponseSchema,
    },
    startDaemon: {
      output: StartDaemonResponseSchema,
    },
    getSetupReadiness: {
      input: ProjectRefInputSchema,
      output: SetupReadinessResponseSchema,
    },
    runImpactedTests: {
      input: RunImpactedTestsInputSchema,
      output: RunImpactedTestsResponseSchema,
    },
    stageHandoffPacket: {
      input: StageHandoffPacketInputSchema,
      output: StageHandoffPacketResponseSchema,
    },
    getOrientChip: {
      input: GetOrientChipInputSchema,
      output: GetOrientChipResponseSchema,
    },
    reassignWorkstream: {
      input: ReassignWorkstreamInputSchema,
      output: ReassignWorkstreamResponseSchema,
    },
    installSkills: {
      input: InstallSkillsInputSchema,
      output: InstallSkillsResponseSchema,
    },
    wireHarnesses: {
      input: WireHarnessesInputSchema,
      output: WireHarnessesResponseSchema,
    },
    getEcosystemDiagnostics: {
      input: GetEcosystemDiagnosticsInputSchema,
      output: GetEcosystemDiagnosticsResponseSchema,
    },
  },
  events: {
    hubUpdated: HubUpdatedEventSchema,
  },
})

export const HivemindDaemonIpc = DaemonIpc
