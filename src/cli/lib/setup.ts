import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { ValidationError } from "../../core/index.ts"
import type { CliCommandOutcome } from "./commands-init.ts"
import type { ParsedCliArgs } from "./parse.ts"

const BUNDLED_SKILL_REL = "../../../skills/hivemind-project-init/SKILL.md"

function resolveBundledSkillPath(): string {
  const candidate = path.resolve(import.meta.dir, BUNDLED_SKILL_REL)
  if (!existsSync(candidate)) {
    throw new ValidationError(`Bundled skill missing at ${candidate}`, "skill")
  }
  return candidate
}

function writeFileAtomic(dstPath: string, content: string): void {
  const dir = path.dirname(dstPath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.SKILL.md.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`)
  try {
    writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o644 })
    renameSync(tmpPath, dstPath)
  } catch (err) {
    try {
      unlinkSync(tmpPath)
    } catch {
      // intentional: best-effort cleanup of temp skill file after rename failure
    }
    throw err
  }
}

export function runSetupSkillsCommand(args: ParsedCliArgs, homeDirOverride?: string): CliCommandOutcome {
  if (args.global && args.projectDir) {
    throw new ValidationError("Specify either --global or --project <dir>, not both", "scope")
  }

  const sourcePath = resolveBundledSkillPath()
  const sourceContent = readFileSync(sourcePath, "utf8")

  const homeDir = homeDirOverride?.trim() || process.env.HOME?.trim() || os.homedir()
  const scope = args.global ? "global" : "project"
  const targetPath = args.global
    ? path.join(homeDir, ".agents", "skills", "hivemind-project-init", "SKILL.md")
    : path.join(path.resolve(args.projectDir ?? "."), ".agents", "skills", "hivemind-project-init", "SKILL.md")

  const alreadyExists = existsSync(targetPath)
  const existingContent = alreadyExists ? readFileSync(targetPath, "utf8") : null
  const upToDate = existingContent === sourceContent

  if (args.check) {
    const out = {
      ok: true,
      action: "check",
      scope,
      installed: alreadyExists,
      up_to_date: upToDate,
      target_path: targetPath,
      source_path: sourcePath,
    }
    if (args.json) {
      return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
    }
    const statusText = !alreadyExists
      ? `not installed at ${targetPath}`
      : upToDate
        ? `installed and up to date at ${targetPath}`
        : `installed but drifted at ${targetPath}`
    return { exitCode: 0, stdout: `hivemind-project-init (${scope}): ${statusText}\n`, stderr: "" }
  }

  let action: "unchanged" | "installed" | "updated"
  if (upToDate) {
    action = "unchanged"
  } else {
    writeFileAtomic(targetPath, sourceContent)
    action = alreadyExists ? "updated" : "installed"
  }

  const out = {
    ok: true,
    action,
    scope,
    installed: true,
    up_to_date: true,
    target_path: targetPath,
    source_path: sourcePath,
  }
  if (args.json) {
    return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
  }
  return {
    exitCode: 0,
    stdout: `hivemind-project-init (${scope}): ${action} -> ${targetPath}\n`,
    stderr: "",
  }
}
