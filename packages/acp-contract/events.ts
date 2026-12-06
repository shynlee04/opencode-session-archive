import type { RegistryHarnessId, UntrustedWireInitializeInfo, WireDialectId } from "./registry-types.ts"
import type { FactSpellings, ForeignToolRole } from "./spellings.ts"

export type AcpProtocolVersion = "v1" | "v2"

export type AcpFailureClass = "auth" | "quota" | "refusal" | "invalid" | "retryable" | "unknown"

export type AcpCanonicalEventKind =
  | "session_start"
  | "prompt_turn"
  | "tool_call"
  | "tool_result"
  | "file_edit"
  | "permission_request"
  | "subagent_spawn"
  | "turn_complete"
  | "error"

export interface AcpCanonicalEventBase {
  readonly kind: AcpCanonicalEventKind
  readonly sessionId: string
  readonly harnessId: RegistryHarnessId
  readonly protocolVersion: AcpProtocolVersion
  readonly dialectId: WireDialectId
  readonly usedVendorRules: boolean
  readonly timestamp?: string
  readonly rawMethod?: string
}

export interface AcpSessionStartEvent extends AcpCanonicalEventBase {
  readonly kind: "session_start"
  readonly cwd?: string
  readonly model?: string
  readonly effort?: string
  readonly parentSessionId?: string
  readonly resumed?: boolean
}

export interface AcpPromptTurnEvent extends AcpCanonicalEventBase {
  readonly kind: "prompt_turn"
  readonly turnId?: string
  readonly role: "user" | "assistant" | "system"
  readonly text: string
  readonly thought?: boolean
}

export interface AcpToolCallEvent extends AcpCanonicalEventBase {
  readonly kind: "tool_call"
  readonly toolCallId: string
  readonly toolName: string
  readonly toolRole?: ForeignToolRole
  readonly acpKind?: string
  readonly status?: string
  readonly title: string
  readonly filePath?: string
  readonly command?: string
  readonly workdir?: string
  readonly summary: string
  readonly rawInput?: Readonly<Record<string, unknown>>
}

export interface AcpToolResultEvent extends AcpCanonicalEventBase {
  readonly kind: "tool_result"
  readonly toolCallId: string
  readonly toolName?: string
  readonly status: "completed" | "failed" | "canceled"
  readonly command?: string
  readonly workdir?: string
  readonly output?: string
  readonly exitCode?: number
  readonly errorMessage?: string
  readonly summary: string
}

export interface AcpFileEditEvent extends AcpCanonicalEventBase {
  readonly kind: "file_edit"
  readonly toolCallId: string
  readonly filePath: string
  readonly oldText: string
  readonly newText: string
  readonly replaceAll?: boolean
  readonly attributionSource: "standard_diff" | "vendor_tool_input" | "antigravity_target_replacement"
  readonly summary: string
}

export interface AcpPermissionOption {
  readonly optionId: string
  readonly name: string
  readonly kind?: string
}

export interface AcpPermissionRequestEvent extends AcpCanonicalEventBase {
  readonly kind: "permission_request"
  readonly requestId: string
  readonly toolCallId?: string
  readonly title: string
  readonly action?: string
  readonly targetPaths?: readonly string[]
  readonly options: readonly AcpPermissionOption[]
}

export interface AcpSubagentSpawnEvent extends AcpCanonicalEventBase {
  readonly kind: "subagent_spawn"
  readonly toolCallId: string
  readonly childSessionId?: string
  readonly parentSessionId?: string
  readonly subagentType?: string
  readonly title: string
  readonly prompt?: string
  readonly model?: string
  readonly background?: boolean
  readonly status?: "started" | "in_progress" | "completed" | "failed"
  readonly summary: string
}

export interface AcpTurnCompleteEvent extends AcpCanonicalEventBase {
  readonly kind: "turn_complete"
  readonly stopReason: string
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly cachedReadTokens?: number
  readonly costUsd?: number
  readonly summary?: string
}

export interface AcpErrorEvent extends AcpCanonicalEventBase {
  readonly kind: "error"
  readonly code?: number
  readonly failureClass: AcpFailureClass
  readonly message: string
  readonly retryable?: boolean
  readonly rawKind?: string
}

export type AcpCanonicalEvent =
  | AcpSessionStartEvent
  | AcpPromptTurnEvent
  | AcpToolCallEvent
  | AcpToolResultEvent
  | AcpFileEditEvent
  | AcpPermissionRequestEvent
  | AcpSubagentSpawnEvent
  | AcpTurnCompleteEvent
  | AcpErrorEvent

export interface AcpDiffContentBlock {
  readonly type: "diff"
  readonly path: string
  readonly oldText?: string
  readonly newText: string
}

export interface AcpTextContentBlock {
  readonly type: "text" | "content"
  readonly text?: string
  readonly content?: { readonly type?: string; readonly text?: string }
}

export type AcpContentBlock =
  | AcpDiffContentBlock
  | AcpTextContentBlock
  | { readonly type: string; readonly [key: string]: unknown }

export interface AcpToolCallUpdatePayload {
  readonly sessionUpdate: "tool_call" | "tool_call_update"
  readonly toolCallId: string
  readonly title: string
  readonly kind?: string
  readonly status?: string
  readonly rawInput?: Readonly<Record<string, unknown>>
  readonly rawOutput?: unknown
  readonly content?: readonly AcpContentBlock[]
  readonly locations?: readonly { readonly path: string; readonly line?: number }[]
  readonly _meta?: Readonly<Record<string, unknown>>
}

export interface AcpMessageChunkPayload {
  readonly sessionUpdate: "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk"
  readonly content?: { readonly type?: string; readonly text?: string } | string
  readonly _meta?: Readonly<Record<string, unknown>>
}

export type AcpSessionUpdatePayload =
  | AcpToolCallUpdatePayload
  | AcpMessageChunkPayload
  | { readonly sessionUpdate: string; readonly [key: string]: unknown }

export type AcpWireFrame =
  | {
      readonly frameKind: "session_start"
      readonly sessionId: string
      readonly protocolVersion?: AcpProtocolVersion
      readonly timestamp?: string
      readonly cwd?: string
      readonly model?: string
      readonly effort?: string
      readonly parentSessionId?: string
      readonly resumed?: boolean
      readonly wireAgentInfo?: UntrustedWireInitializeInfo
      readonly _meta?: Readonly<Record<string, unknown>>
    }
  | {
      readonly frameKind: "session_update"
      readonly sessionId: string
      readonly protocolVersion?: AcpProtocolVersion
      readonly timestamp?: string
      readonly update: AcpSessionUpdatePayload
      readonly wireAgentInfo?: UntrustedWireInitializeInfo
    }
  | {
      readonly frameKind: "permission_request"
      readonly sessionId: string
      readonly protocolVersion?: AcpProtocolVersion
      readonly timestamp?: string
      readonly requestId: string
      readonly toolCallId?: string
      readonly title: string
      readonly action?: string
      readonly targetPaths?: readonly string[]
      readonly options: readonly AcpPermissionOption[]
      readonly wireAgentInfo?: UntrustedWireInitializeInfo
      readonly _meta?: Readonly<Record<string, unknown>>
    }
  | {
      readonly frameKind: "turn_complete"
      readonly sessionId: string
      readonly protocolVersion?: AcpProtocolVersion
      readonly timestamp?: string
      readonly stopReason: string
      readonly usage?: {
        readonly inputTokens?: number
        readonly outputTokens?: number
        readonly cachedReadTokens?: number
        readonly costUsd?: number
      }
      readonly wireAgentInfo?: UntrustedWireInitializeInfo
      readonly _meta?: Readonly<Record<string, unknown>>
    }
  | {
      readonly frameKind: "error"
      readonly sessionId: string
      readonly protocolVersion?: AcpProtocolVersion
      readonly timestamp?: string
      readonly code?: number
      readonly message: string
      readonly data?: Readonly<Record<string, unknown>>
      readonly wireAgentInfo?: UntrustedWireInitializeInfo
    }

export interface WireDialectContext {
  readonly harnessId: RegistryHarnessId
  readonly protocolVersion: AcpProtocolVersion
}

export interface WireDialectErrorClassification {
  readonly failureClass: AcpFailureClass
  readonly retryable?: boolean
  readonly rawKind?: string
}

export interface WireDialect {
  readonly id: WireDialectId
  readonly displayName: string
  readonly spellings: FactSpellings
  readonly envPreserve?: RegExp
  readonly normalizeToolUpdate?: (
    frame: Extract<AcpWireFrame, { readonly frameKind: "session_update" }>,
    update: AcpToolCallUpdatePayload,
    ctx: WireDialectContext,
  ) => readonly AcpCanonicalEvent[] | null
  readonly classifyError?: (
    frame: Extract<AcpWireFrame, { readonly frameKind: "error" }>,
    ctx: WireDialectContext,
  ) => WireDialectErrorClassification | null
}
