#!/usr/bin/env bun
import { readFileSync } from "node:fs"
import path from "node:path"
import { runInitCommand, runIngestMapCommand, runRebuildCommand, type CliCommandOutcome } from "./lib/commands-init.ts"
import { runImpactCommand, runOrientCommand, runTraverseCommand } from "./lib/commands-query.ts"
import { runRecordCommand, runVerifyCommand } from "./lib/commands-record.ts"
import { parseCliArgs, renderHelpText } from "./lib/parse.ts"
import { renderCliError } from "./lib/render.ts"
import { runSetupSkillsCommand } from "./lib/setup.ts"

export interface RunCliOptions {
  readonly hivemindHome?: string
  readonly homeDir?: string
  readonly stdinText?: string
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
        return runInitCommand(args, options.hivemindHome)
      case "rebuild":
        return runRebuildCommand(args, options.hivemindHome)
      case "ingest-map":
        return await runIngestMapCommand(args, options.stdinText, options.hivemindHome)
      case "orient":
        return runOrientCommand(args, options.hivemindHome)
      case "traverse":
        return runTraverseCommand(args, options.hivemindHome)
      case "impact":
        return runImpactCommand(args, options.hivemindHome)
      case "record":
        return await runRecordCommand(args, options.stdinText, options.hivemindHome)
      case "run":
        return await runVerifyCommand(args, options.hivemindHome)
      case "setup-skills":
        return runSetupSkillsCommand(args, options.homeDir)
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
