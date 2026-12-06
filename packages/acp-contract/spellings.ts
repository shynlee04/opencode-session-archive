export type ForeignToolRole =
  | "read"
  | "write"
  | "edit"
  | "patch"
  | "shell"
  | "webfetch"
  | "subagent"

export interface FactSpellings {
  readonly command: readonly string[]
  readonly workdir: readonly string[]
  readonly path: readonly string[]
  readonly lineStart: readonly string[]
  readonly lineEnd: readonly string[]
  readonly output: readonly string[]
  readonly exitCode?: readonly string[]
  readonly content: readonly string[]
  readonly oldString: readonly string[]
  readonly newString: readonly string[]
  readonly replaceAll: readonly string[]
  readonly query: readonly string[]
  readonly url: readonly string[]
  readonly mcpServer: readonly string[]
  readonly mcpTool: readonly string[]
  readonly subagentChildId: readonly string[]
  readonly subagentChildIdMetaKeys?: readonly string[]
  readonly recipient: readonly string[]
  readonly timeout: readonly string[]
  readonly background?: readonly string[]
  readonly subagentType: readonly string[]
  readonly description: readonly string[]
  readonly prompt: readonly string[]
  readonly model: readonly string[]
  readonly subagentTools?: readonly string[]
  readonly editTools?: readonly string[]
  readonly toolRoles?: Readonly<Record<string, ForeignToolRole>>
}

export const STANDARD_SPELLINGS: FactSpellings = {
  command: ["command"],
  workdir: ["workdir", "cwd"],
  path: ["path", "file_path", "filePath"],
  lineStart: ["offset", "start_line", "startLine"],
  lineEnd: ["end_line", "endLine"],
  output: ["output", "text", "stdout", "result", "summary", "stderr"],
  exitCode: ["exitCode", "exit_code", "ExitCode", "code", "statusCode"],
  content: ["content"],
  oldString: ["oldString", "old_string", "OldString"],
  newString: ["newString", "new_string", "NewString"],
  replaceAll: ["replaceAll", "replace_all", "ReplaceAll"],
  query: ["query"],
  url: ["url"],
  mcpServer: ["mcpServer", "mcp_server", "serverName", "server_name"],
  mcpTool: ["mcpTool", "mcp_tool", "toolName", "tool_name"],
  subagentChildId: ["subagentId", "agentId", "childSessionId", "child_session_id", "sessionId", "session_id"],
  recipient: ["recipient"],
  timeout: ["timeout", "timeoutMs", "timeout_ms", "Timeout"],
  background: ["background"],
  subagentType: ["agent", "typeName", "subagent_type", "subagentType"],
  description: ["description", "role"],
  prompt: ["prompt", "message", "instruction"],
  model: ["model"],
}

export const DEVIN_SPELLINGS: FactSpellings = {
  ...STANDARD_SPELLINGS,
  command: [...STANDARD_SPELLINGS.command, "cmd", "command_line", "shell_command"],
  output: [...STANDARD_SPELLINGS.output, "combined_output", "combinedOutput"],
  exitCode: ["exit_code", "exitCode", "return_code", "code"],
  subagentChildId: [...STANDARD_SPELLINGS.subagentChildId, "agent_id", "subagent_id"],
  subagentChildIdMetaKeys: ["cognition.ai/subagent_id"],
  subagentType: ["profile", ...STANDARD_SPELLINGS.subagentType],
  description: ["title", ...STANDARD_SPELLINGS.description],
  prompt: ["task", ...STANDARD_SPELLINGS.prompt],
  background: ["is_background", ...(STANDARD_SPELLINGS.background ?? [])],
  subagentTools: ["run_subagent"],
  toolRoles: {
    run_subagent: "subagent",
    read_subagent: "read",
    get_output: "read",
    exec: "shell",
    bash: "shell",
    shell: "shell",
    run_command: "shell",
  },
}

export const ANTIGRAVITY_SPELLINGS: FactSpellings = {
  command: ["command", "command_line", "commandLine", "CommandLine", "Command"],
  workdir: ["workdir", "cwd", "working_dir", "workingDir", "WorkingDir", "WorkingDirectory", "Cwd"],
  path: ["path", "file_path", "filePath", "Path", "absolute_path", "absolutePath", "AbsolutePath", "TargetFile"],
  lineStart: ["offset", "start_line", "startLine", "StartLine"],
  lineEnd: ["end_line", "endLine", "EndLine"],
  output: [
    "output",
    "text",
    "combinedOutput",
    "combined_output",
    "CombinedOutput",
    "stdout",
    "result",
    "summary",
    "stderr",
    "outputText",
    "imagePath",
    "ImagePath",
    "image_path",
  ],
  exitCode: ["exitCode", "exit_code", "ExitCode", "returnCode", "return_code"],
  content: ["content", "Content", "CodeContent"],
  oldString: [...STANDARD_SPELLINGS.oldString, "Target", "TargetContent"],
  newString: [...STANDARD_SPELLINGS.newString, "Replacement", "ReplacementContent"],
  replaceAll: [...STANDARD_SPELLINGS.replaceAll, "AllowMultiple"],
  query: ["query", "Query"],
  url: ["url", "Url", "URL"],
  mcpServer: [...STANDARD_SPELLINGS.mcpServer, "ServerName", "McpServer"],
  mcpTool: [...STANDARD_SPELLINGS.mcpTool, "ToolName", "McpTool"],
  subagentChildId: ["conversationId", "conversation_id", "ConversationId", ...STANDARD_SPELLINGS.subagentChildId],
  recipient: ["recipient", "Recipient"],
  timeout: [...STANDARD_SPELLINGS.timeout, "WaitMsBeforeAsync"],
  background: ["background", "IsDaemon"],
  subagentType: ["agent", "TypeName", "typeName", "subagent_type"],
  description: ["description", "Description", "Role", "role"],
  prompt: ["prompt", "Prompt"],
  model: ["model", "Model"],
  subagentTools: ["invoke_subagent", "run_workflow", "swarm"],
  editTools: ["edit_file", "replace_file_content", "multi_replace_file_content"],
  toolRoles: {
    read_file: "read",
    view_file: "read",
    write_file: "write",
    create_file: "write",
    write_to_file: "write",
    edit_file: "edit",
    replace_file_content: "edit",
    multi_replace_file_content: "edit",
    run_command: "shell",
    execute_command: "shell",
    bash: "shell",
    search_web: "webfetch",
    invoke_subagent: "subagent",
    run_workflow: "subagent",
    swarm: "subagent",
    send_message: "subagent",
  },
}

export function readFirstString(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === "string" && value.length > 0) return value
  }
  return undefined
}

export function readFirstText(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === "string") return value
  }
  return undefined
}

export function readFirstBoolean(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): boolean | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === "boolean") return value
  }
  return undefined
}

export function readFirstSafeInt(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  minimum = 0,
): number | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= minimum) return value
  }
  return undefined
}
