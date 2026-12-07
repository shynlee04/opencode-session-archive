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
    directory: Schema.optional(Schema.NullOr(Schema.String)),
    openDirectories: Schema.optional(Schema.Array(Schema.String)),
  }),
  Schema.NullOr(Schema.String),
  Schema.Undefined,
])
export type ProjectRefInput = typeof ProjectRefInputSchema.Type

export const ActiveStalenessSchema = Schema.Struct({
  verdict: Schema.String,
  reason: Schema.String,
  newer_commits: Schema.Number,
  freshness_pill: Schema.String,
  affected_run_ids: Schema.Array(Schema.String),
})
export type ActiveStaleness = typeof ActiveStalenessSchema.Type

export const HubResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  daemonStatus: DaemonStatusSchema,
  error: Schema.optional(Schema.NullOr(Schema.String)),
  projects: Schema.Array(AnyRecordSchema),
  project: Schema.NullOr(AnyRecordSchema),
  worktrees: Schema.Array(AnyRecordSchema),
  material_deltas: Schema.Array(AnyRecordSchema),
  patterns: Schema.Array(AnyRecordSchema),
  active_staleness: ActiveStalenessSchema,
  receipt_health: Schema.NullOr(AnyRecordSchema),
  active_count: Schema.Number,
  closeout_gate: Schema.NullOr(AnyRecordSchema),
  setup: Schema.NullOr(AnyRecordSchema),
})
export type HubResponse = typeof HubResponseSchema.Type

export const TrajectoryStatusToneSchema = Schema.Literals(["ok", "warn", "error", "neutral"])
export const TrajectoryEdgeKindSchema = Schema.Literals([
  "edited_same_files",
  "foreign_bridge",
  "shared_artifact",
  "same_branch",
])
export const TrajectoryMentionKindSchema = Schema.Literals([
  "session",
  "turn",
  "loop",
  "subagent",
  "related_run",
])
export const TrajectoryCanvasNodeKindSchema = Schema.Literals([
  "repo_root",
  "session",
  "turn",
  "subagent",
  "related_run",
])

export const TrajectoryLoopSchema = Schema.Struct({
  workflowLoopId: Schema.String,
  parentLoopId: Schema.NullOr(Schema.String),
  loopKind: Schema.String,
  orchestrationPattern: Schema.String,
  stage: Schema.String,
  exitGateStatus: Schema.String,
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  durationMs: Schema.Number,
})
export type TrajectoryLoopDto = typeof TrajectoryLoopSchema.Type

export const TrajectorySubagentSchema = Schema.Struct({
  dispatchId: Schema.String,
  childRunId: Schema.NullOr(Schema.String),
  parentRunId: Schema.String,
  turnSeq: Schema.Number,
  role: Schema.String,
  harness: Schema.String,
  modelRef: Schema.NullOr(Schema.String),
  title: Schema.String,
  status: Schema.String,
  inputPrompt: Schema.String,
  outputSummary: Schema.String,
  touchedFiles: Schema.Array(Schema.String),
  commitShas: Schema.Array(Schema.String),
  deliverableCardPath: Schema.NullOr(Schema.String),
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  durationMs: Schema.Number,
})
export type TrajectorySubagentDto = typeof TrajectorySubagentSchema.Type

export const TrajectoryCommitSchema = Schema.Struct({
  commitSha: Schema.String,
  shortSha: Schema.String,
  summary: Schema.String,
  sector: Schema.String,
  committedAt: Schema.Number,
  fileCount: Schema.Number,
  paths: Schema.Array(Schema.String),
})
export type TrajectoryCommitDto = typeof TrajectoryCommitSchema.Type

export const TrajectoryTurnSchema = Schema.Struct({
  turnId: Schema.String,
  runId: Schema.String,
  turnSeq: Schema.Number,
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  durationMs: Schema.Number,
  pivotKind: Schema.String,
  intentClass: Schema.String,
  promptHeadline: Schema.String,
  inputPrompt: Schema.String,
  assistantOutcomeSummary: Schema.String,
  agentLabel: Schema.String,
  harness: Schema.String,
  loopKind: Schema.NullOr(Schema.String),
  loopStatus: Schema.NullOr(Schema.String),
  loops: Schema.Array(TrajectoryLoopSchema),
  subagents: Schema.Array(TrajectorySubagentSchema),
  commits: Schema.Array(TrajectoryCommitSchema),
  touchedFiles: Schema.Array(Schema.String),
  counts: Schema.Struct({
    commits: Schema.Number,
    files: Schema.Number,
    subagents: Schema.Number,
  }),
})
export type TrajectoryTurnDto = typeof TrajectoryTurnSchema.Type

export const RelatedCrossHarnessRunSchema = Schema.Struct({
  runId: Schema.String,
  opencodeSessionId: Schema.NullOr(Schema.String),
  title: Schema.String,
  harness: Schema.String,
  modelRef: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  headSha: Schema.NullOr(Schema.String),
  status: Schema.String,
  edgeKind: TrajectoryEdgeKindSchema,
  edgeLabel: Schema.String,
  sharedTargets: Schema.Array(Schema.String),
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  durationMs: Schema.Number,
  summary: Schema.String,
})
export type RelatedCrossHarnessRunDto = typeof RelatedCrossHarnessRunSchema.Type

export const ForeignBridgeSchema = Schema.Struct({
  hostRunId: Schema.String,
  foreignRunId: Schema.String,
  foreignHarness: Schema.String,
  bridgeKind: Schema.String,
})

export const SessionTrajectorySchema = Schema.Struct({
  projectId: Schema.String,
  sessionId: Schema.String,
  runId: Schema.String,
  opencodeSessionId: Schema.NullOr(Schema.String),
  workstreamId: Schema.NullOr(Schema.String),
  workstreamTitle: Schema.NullOr(Schema.String),
  assignmentState: Schema.Literals(["confirmed", "ambiguous"]),
  candidateWorkstreamIds: Schema.Array(Schema.String),
  title: Schema.String,
  harness: Schema.String,
  modelRef: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  headSha: Schema.NullOr(Schema.String),
  shortSha: Schema.NullOr(Schema.String),
  status: Schema.String,
  statusLabel: Schema.String,
  statusTone: TrajectoryStatusToneSchema,
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  durationMs: Schema.Number,
  turns: Schema.Array(TrajectoryTurnSchema),
  relatedRuns: Schema.Array(RelatedCrossHarnessRunSchema),
  touchedFiles: Schema.Array(Schema.String),
  commits: Schema.Array(TrajectoryCommitSchema),
  totalSubagents: Schema.Number,
  foreignBridge: Schema.optional(Schema.NullOr(ForeignBridgeSchema)),
})
export type SessionTrajectoryDto = typeof SessionTrajectorySchema.Type

export const BlankSessionPulseSchema = Schema.Struct({
  repoName: Schema.String,
  branch: Schema.NullOr(Schema.String),
  headSha: Schema.NullOr(Schema.String),
  shortSha: Schema.NullOr(Schema.String),
  verificationLabel: Schema.String,
  verificationTone: TrajectoryStatusToneSchema,
  materialDirtyCount: Schema.Number,
  activeRunCount: Schema.Number,
})
export type BlankSessionPulseDto = typeof BlankSessionPulseSchema.Type

export const RecentHumanSessionSchema = Schema.Struct({
  runId: Schema.String,
  sessionId: Schema.String,
  opencodeSessionId: Schema.NullOr(Schema.String),
  title: Schema.String,
  harness: Schema.String,
  modelRef: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  headSha: Schema.NullOr(Schema.String),
  moduleScope: Schema.NullOr(Schema.String),
  stage: Schema.String,
  workstreamId: Schema.NullOr(Schema.String),
  workstreamTitle: Schema.NullOr(Schema.String),
  tickets: Schema.Array(Schema.String),
  verificationStatus: Schema.String,
  verificationTone: TrajectoryStatusToneSchema,
  status: Schema.String,
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  durationMs: Schema.Number,
  turnCount: Schema.Number,
  subagentCount: Schema.Number,
  commitCount: Schema.Number,
  summary: Schema.String,
  touchedFiles: Schema.Array(Schema.String),
})
export type RecentHumanSessionDto = typeof RecentHumanSessionSchema.Type

export const TrajectoryMentionNodeSchema = Schema.Struct({
  kind: TrajectoryMentionKindSchema,
  id: Schema.String,
  title: Schema.String,
  sessionId: Schema.optional(Schema.NullOr(Schema.String)),
  runId: Schema.optional(Schema.NullOr(Schema.String)),
  turnSeq: Schema.optional(Schema.NullOr(Schema.Number)),
  role: Schema.optional(Schema.NullOr(Schema.String)),
  harness: Schema.optional(Schema.NullOr(Schema.String)),
  modelRef: Schema.optional(Schema.NullOr(Schema.String)),
  branch: Schema.optional(Schema.NullOr(Schema.String)),
  headSha: Schema.optional(Schema.NullOr(Schema.String)),
  loopKind: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(Schema.NullOr(Schema.String)),
  edgeKind: Schema.optional(Schema.NullOr(TrajectoryEdgeKindSchema)),
  files: Schema.optional(Schema.Array(Schema.String)),
  commitShas: Schema.optional(Schema.Array(Schema.String)),
  summary: Schema.optional(Schema.NullOr(Schema.String)),
  inputPrompt: Schema.optional(Schema.NullOr(Schema.String)),
  outputSummary: Schema.optional(Schema.NullOr(Schema.String)),
})

export const TrajectoryCanvasNodeSchema = Schema.Struct({
  id: Schema.String,
  kind: TrajectoryCanvasNodeKindSchema,
  parentId: Schema.NullOr(Schema.String),
  label: Schema.String,
  subtitle: Schema.String,
  harness: Schema.NullOr(Schema.String),
  modelRef: Schema.NullOr(Schema.String),
  status: Schema.String,
  statusTone: TrajectoryStatusToneSchema,
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
  depth: Schema.Number,
  collapsed: Schema.Boolean,
  hiddenChildCount: Schema.Number,
  expandable: Schema.Boolean,
  opencodeSessionId: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.Number),
  endedAt: Schema.NullOr(Schema.Number),
  durationMs: Schema.Number,
  inputText: Schema.String,
  outputText: Schema.String,
  files: Schema.Array(Schema.String),
  commitShas: Schema.Array(Schema.String),
  mentionNode: TrajectoryMentionNodeSchema,
})

export const TrajectoryCanvasEdgeSchema = Schema.Struct({
  id: Schema.String,
  fromId: Schema.String,
  toId: Schema.String,
  kind: Schema.Literals(["hierarchy", "edited_same_files", "foreign_bridge", "shared_artifact", "same_branch"]),
  label: Schema.String,
})

export const TrajectoryCanvasGraphSchema = Schema.Struct({
  anchorId: Schema.String,
  width: Schema.Number,
  height: Schema.Number,
  nodes: Schema.Array(TrajectoryCanvasNodeSchema),
  edges: Schema.Array(TrajectoryCanvasEdgeSchema),
})
export type TrajectoryCanvasGraphDto = typeof TrajectoryCanvasGraphSchema.Type

export const GetSessionTrajectoryInputSchema = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  sessionId: Schema.String,
  directory: Schema.String,
})
export type GetSessionTrajectoryInput = typeof GetSessionTrajectoryInputSchema.Type

export const SessionTrajectoryResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  daemonStatus: DaemonStatusSchema,
  state: Schema.Literals(["active", "blank", "offline", "error"]),
  error: Schema.optional(Schema.NullOr(Schema.String)),
  project_id: Schema.String,
  session_id: Schema.String,
  trajectory: Schema.NullOr(SessionTrajectorySchema),
  pulse: Schema.NullOr(BlankSessionPulseSchema),
  recent_sessions: Schema.Array(RecentHumanSessionSchema),
  canvas: Schema.NullOr(TrajectoryCanvasGraphSchema),
})
export type SessionTrajectoryResponse = typeof SessionTrajectoryResponseSchema.Type

export const GetRecentHumanSessionsInputSchema = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  directory: Schema.optional(Schema.NullOr(Schema.String)),
  query: Schema.optional(Schema.NullOr(Schema.String)),
  branch: Schema.optional(Schema.NullOr(Schema.String)),
  moduleId: Schema.optional(Schema.NullOr(Schema.String)),
  stage: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(Schema.NullOr(Schema.String)),
  harness: Schema.optional(Schema.NullOr(Schema.String)),
  limit: Schema.optional(Schema.NullOr(Schema.Number)),
})
export type GetRecentHumanSessionsInput = typeof GetRecentHumanSessionsInputSchema.Type

export const RecentHumanSessionsResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  daemonStatus: DaemonStatusSchema,
  error: Schema.optional(Schema.NullOr(Schema.String)),
  project_id: Schema.String,
  sessions: Schema.Array(RecentHumanSessionSchema),
  total: Schema.Number,
})
export type RecentHumanSessionsResponse = typeof RecentHumanSessionsResponseSchema.Type

export const PrefetchModelsInputSchema = Schema.Union([
  Schema.Struct({
    offline: Schema.optional(Schema.Boolean),
    repo: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  Schema.Undefined,
])
export type PrefetchModelsInput = typeof PrefetchModelsInputSchema.Type

export const PrefetchModelsResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.NullOr(Schema.String)),
  prefetch_ok: Schema.Boolean,
  cached: Schema.Boolean,
  active_model: Schema.String,
  onnx_available: Schema.Boolean,
  requeued: Schema.Number,
  embedded: Schema.Number,
  with_vec: Schema.Number,
  total_chunks: Schema.Number,
})
export type PrefetchModelsResponse = typeof PrefetchModelsResponseSchema.Type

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

export const HarnessCheckSchema = Schema.Struct({
  harness: Schema.String,
  config_path: Schema.String,
  exists: Schema.Boolean,
  installed: Schema.Boolean,
  wired: Schema.Boolean,
  scope: Schema.optional(Schema.Literals(["global", "project"])),
})
export type HarnessCheck = typeof HarnessCheckSchema.Type

export const EmbedderReadinessSchema = Schema.Struct({
  active_model: Schema.String,
  with_vec: Schema.Number,
  total_chunks: Schema.Number,
  onnx_available: Schema.Boolean,
})
export type EmbedderReadiness = typeof EmbedderReadinessSchema.Type

export const SetupReadinessResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  daemonStatus: DaemonStatusSchema,
  error: Schema.optional(Schema.NullOr(Schema.String)),
  daemon: Schema.NullOr(AnyRecordSchema),
  projects_count: Schema.Number,
  project: Schema.NullOr(AnyRecordSchema),
  harnesses: Schema.Array(HarnessCheckSchema),
  installed_harnesses: Schema.Array(HarnessCheckSchema),
  uninstalled_harnesses: Schema.Array(HarnessCheckSchema),
  embedder: Schema.NullOr(EmbedderReadinessSchema),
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
  id: "hivemind-substrate.daemon.v2",
  state: DaemonBridgeStateSchema,
  methods: {
    getHub: { input: ProjectRefInputSchema, output: HubResponseSchema },
    getSessionTrajectory: { input: GetSessionTrajectoryInputSchema, output: SessionTrajectoryResponseSchema },
    getRecentHumanSessions: { input: GetRecentHumanSessionsInputSchema, output: RecentHumanSessionsResponseSchema },
    getSetupReadiness: { input: ProjectRefInputSchema, output: SetupReadinessResponseSchema },
    runStageAInit: { input: RunStageAInitInputSchema, output: RunStageAInitResponseSchema },
    runImpactedTests: { input: RunImpactedTestsInputSchema, output: RunImpactedTestsResponseSchema },
    stageHandoffPacket: { input: StageHandoffPacketInputSchema, output: StageHandoffPacketResponseSchema },
    reassignWorkstream: { input: ReassignWorkstreamInputSchema, output: ReassignWorkstreamResponseSchema },
    installSkills: { input: InstallSkillsInputSchema, output: InstallSkillsResponseSchema },
    wireHarnesses: { input: WireHarnessesInputSchema, output: WireHarnessesResponseSchema },
    prefetchModels: { input: PrefetchModelsInputSchema, output: PrefetchModelsResponseSchema },
    getEcosystemDiagnostics: { input: GetEcosystemDiagnosticsInputSchema, output: GetEcosystemDiagnosticsResponseSchema },
    startDaemon: { output: StartDaemonResponseSchema },
  },
  events: {
    hubUpdated: HubUpdatedEventSchema,
  },
})

export const HivemindDaemonIpc = DaemonIpc
