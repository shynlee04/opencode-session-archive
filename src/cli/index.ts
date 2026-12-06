#!/usr/bin/env bun
import { readFileSync } from "node:fs"
import path from "node:path"
import { ValidationError } from "../core/index.ts"
import { discoverDaemon, fetchDaemonApi } from "../daemon/client.ts"
import { reassignWorkstreamInTx } from "../daemon/index.ts"
import { inspectRepositoryGitIdentity } from "../git-intel/index.ts"
import { checkpointAndClose, openControlPlaneStore, resolveHivemindHome } from "../store/index.ts"
import { runDaemonCommand } from "./lib/commands-daemon.ts"
import { runDoctorCommand } from "./lib/commands-doctor.ts"
import { runHookCommand } from "./lib/commands-hook.ts"
import { refreshProjectViews, runIgnoreCommand, runInitCommand, runIngestMapCommand, runModelsCommand, runRebuildCommand } from "./lib/commands-init.ts"
import { runImpactCommand, runOrientCommand, runTraverseCommand } from "./lib/commands-query.ts"
import { runSearchCommand, runWarmupCommand } from "./lib/commands-search.ts"
import { runRecordCommand, runVerifyCommand } from "./lib/commands-record.ts"
import { buildMcpStdioServerConfig, runMcpStdioCommand } from "./lib/mcp-stdio.ts"
import { parseCliArgs, renderHelpText, type ParsedCliArgs } from "./lib/parse.ts"
import { renderCliError, type CliCommandOutcome } from "./lib/render.ts"
import { runSetupCommand, runSetupSkillsCommand } from "./lib/setup.ts"

export { buildMcpStdioServerConfig }

export interface RunCliOptions {
  readonly hivemindHome?: string
  readonly homeDir?: string
  readonly stdinText?: string
}

async function runWorkstreamCommand(args: ParsedCliArgs, homeDirInput?: string): Promise<CliCommandOutcome> {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const subcommand = args.positionals[0]?.trim().toLowerCase() ?? ""
  if (subcommand !== "reassign") {
    throw new ValidationError(
      `Unsupported workstream subcommand "${subcommand || "(none)"}". Expected: hivemind workstream reassign --run <id> --workstream <id>`,
      "workstream",
    )
  }
  const runId = args.runId?.trim() ?? ""
  const workstreamId = (args.workstreamId ?? args.workUnitId)?.trim() ?? ""
  if (!runId || !workstreamId) {
    throw new ValidationError("workstream reassign requires --run <id> and --workstream <id>", "workstream")
  }
  const identity = inspectRepositoryGitIdentity(args.repo)
  const liveDaemon = await discoverDaemon({ homeDir })
  if (liveDaemon) {
    const res = await fetchDaemonApi<{
      ok: boolean
      project_id: string
      run_id: string
      workstream_id: string
      canonical_namespace: string
      assignment_state: string
      updated_loops: number
      updated_commits: number
      updated_receipts: number
    }>("/api/workstreams/reassign", {
      homeDir,
      method: "POST",
      body: { repo: identity.canonicalRoot, project_id: identity.projectId, run_id: runId, workstream_id: workstreamId },
    })
    if (args.json) return { exitCode: 0, stdout: `${JSON.stringify(res)}\n`, stderr: "" }
    return {
      exitCode: 0,
      stdout: `Reassigned ${res.run_id} -> ${res.workstream_id} (${res.canonical_namespace}) [loops=${res.updated_loops}, commits=${res.updated_commits}]\n`,
      stderr: "",
    }
  }

  const db = openControlPlaneStore({ homeDir })
  try {
    const out = reassignWorkstreamInTx(db, homeDir, {
      projectId: identity.projectId,
      runId,
      workstreamId,
    })
    refreshProjectViews(db, homeDir, identity.projectId, identity.canonicalRoot, args.portable)

    if (args.json) return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
    return {
      exitCode: 0,
      stdout: `Reassigned ${out.run_id} -> ${out.workstream_id} (${out.canonical_namespace}) [loops=${out.updated_loops}, commits=${out.updated_commits}]\n`,
      stderr: "",
    }
  } finally {
    checkpointAndClose(db)
  }
}

function readPackageVersion(): string {
  try {
    const pkgPath = path.resolve(import.meta.dir, "../../package.json")
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string }
    return pkg.version ?? "0.0.0"
  } catch {
    // intentional: fallback version when package.json cannot be read
    return "0.0.0"
  }
}

export async function runCli(
  argv: readonly string[],
  options: RunCliOptions = {},
): Promise<CliCommandOutcome> {
  let wantsJson = argv.includes("--json")
  try {
    const args = parseCliArgs(argv)
    wantsJson = args.json

    switch (args.command) {
      case "help": {
        const text = renderHelpText(args.positionals[0])
        return {
          exitCode: 0,
          stdout: args.json ? `${JSON.stringify({ ok: true, help: text.trim() })}\n` : text,
          stderr: "",
        }
      }
      case "version": {
        const version = readPackageVersion()
        return {
          exitCode: 0,
          stdout: args.json ? `${JSON.stringify({ ok: true, version })}\n` : `${version}\n`,
          stderr: "",
        }
      }
      case "init":
        return await runInitCommand(args, options.hivemindHome)
      case "rebuild":
        return await runRebuildCommand(args, options.hivemindHome, options.homeDir)
      case "ingest-map":
        return await runIngestMapCommand(args, options.stdinText, options.hivemindHome)
      case "ignore":
        return runIgnoreCommand(args, options.hivemindHome)
      case "doctor":
        return runDoctorCommand(args, options.hivemindHome)
      case "orient":
        return await runOrientCommand(args, options.hivemindHome)
      case "search":
        return await runSearchCommand(args, options.hivemindHome)
      case "warmup":
        return await runWarmupCommand(args, options.hivemindHome)
      case "models":
        return await runModelsCommand(args, options.hivemindHome)
      case "traverse":
        return await runTraverseCommand(args, options.hivemindHome)
      case "impact":
        return await runImpactCommand(args, options.hivemindHome)
      case "record":
        return await runRecordCommand(args, options.stdinText, options.hivemindHome)
      case "run":
        return await runVerifyCommand(args, options.hivemindHome)
      case "workstream":
        return await runWorkstreamCommand(args, options.hivemindHome)
      case "setup-skills":
        return runSetupSkillsCommand(args, options.homeDir)
      case "mcp-stdio":
        return await runMcpStdioCommand(args, options.stdinText, options.hivemindHome)
      case "daemon":
        return await runDaemonCommand(args, options.hivemindHome)
      case "hook":
        return await runHookCommand(args, options.stdinText, options.hivemindHome)
      case "setup":
        return runSetupCommand(args, options.homeDir)
    }
  } catch (error) {
    return renderCliError(error, wantsJson)
  }
}

if (import.meta.main) {
  const outcome = await runCli(process.argv.slice(2))
  if (outcome.stdout) process.stdout.write(outcome.stdout)
  if (outcome.stderr) process.stderr.write(outcome.stderr)
  process.exit(outcome.exitCode)
}
