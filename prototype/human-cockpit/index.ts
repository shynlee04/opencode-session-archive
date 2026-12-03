// PROTOTYPE: evidential spike — not production code

import { routeNaturalLanguageIntent, buildHandoffPacket } from "./intent.ts"
import { loadRegistryCatalog, DEFAULT_REGISTRY_PATH } from "./registry.ts"
import { formatFooterPill, renderCockpitScreen } from "./render.ts"
import {
  applyIntentResult,
  createCockpitState,
  handleKeyInput,
} from "./state.ts"
import type { CockpitState, CockpitTab, ViewportSize } from "./types.ts"

export {
  applyIntentResult,
  buildHandoffPacket,
  createCockpitState,
  DEFAULT_REGISTRY_PATH,
  formatFooterPill,
  handleKeyInput,
  loadRegistryCatalog,
  renderCockpitScreen,
  routeNaturalLanguageIntent,
}
export type * from "./types.ts"

interface CliOptions {
  render: boolean
  catalog: boolean
  script: string | null
  tab: CockpitTab | null
  width: number
  height: number
  verbose: boolean
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    render: false,
    catalog: false,
    script: null,
    tab: null,
    width: process.stdout.columns || 120,
    height: process.stdout.rows || 36,
    verbose: false,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--render") opts.render = true
    else if (arg === "--catalog") opts.catalog = true
    else if (arg === "--verbose") opts.verbose = true
    else if (arg === "--script" && argv[i + 1]) {
      opts.script = argv[++i]!
    } else if (arg === "--tab" && argv[i + 1]) {
      const n = Number(argv[++i])
      if (n === 1 || n === 2 || n === 3 || n === 4) opts.tab = n
    } else if (arg === "--width" && argv[i + 1]) {
      opts.width = Math.max(80, Number(argv[++i]) || 120)
    } else if (arg === "--height" && argv[i + 1]) {
      opts.height = Math.max(24, Number(argv[++i]) || 36)
    }
  }
  return opts
}

function runScriptSteps(
  initial: CockpitState,
  script: string,
  viewport: ViewportSize,
  verbose: boolean,
): CockpitState {
  let state = initial
  const steps = script
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)

  for (const step of steps) {
    if (
      step.startsWith("p:") ||
      step.startsWith("/:") ||
      step.startsWith("nl:")
    ) {
      const promptText = step.slice(step.indexOf(":") + 1).trim()
      state = handleKeyInput(state, "p")
      for (const ch of promptText) {
        state = handleKeyInput(state, ch)
      }
      state = handleKeyInput(state, "Enter")
    } else if (step === "Esc") {
      state = handleKeyInput(state, "Escape")
    } else if (step === "Down") {
      state = handleKeyInput(state, "ArrowDown")
    } else if (step === "Up") {
      state = handleKeyInput(state, "ArrowUp")
    } else {
      state = handleKeyInput(state, step)
    }
    if (verbose) {
      console.log(`=== Step: ${step} ===`)
      console.log(renderCockpitScreen(state, viewport))
    }
  }
  return state
}

function runInteractive(initial: CockpitState): void {
  let state = initial
  const getViewport = (): ViewportSize => ({
    width: Math.max(80, process.stdout.columns || 120),
    height: Math.max(24, process.stdout.rows || 36),
  })

  const draw = () => {
    process.stdout.write("\x1b[2J\x1b[H")
    process.stdout.write(renderCockpitScreen(state, getViewport()) + "\n")
  }

  const cleanup = () => {
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(false)
    }
    process.stdin.pause()
    process.stdout.write("\x1b[?25h\n")
  }

  process.stdout.write("\x1b[?25l")
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true)
  }
  process.stdin.resume()
  process.stdin.setEncoding("utf8")

  process.on("SIGWINCH", draw)
  draw()

  process.stdin.on("data", (chunk: string) => {
    if (chunk === "\u0003") {
      cleanup()
      process.exit(0)
    }
    if (
      chunk === "q" &&
      !state.promptMode &&
      !state.handoffDraft &&
      !state.inspectingAgentId
    ) {
      cleanup()
      process.exit(0)
    }

    if (chunk === "\u001b[A") state = handleKeyInput(state, "ArrowUp")
    else if (chunk === "\u001b[B") state = handleKeyInput(state, "ArrowDown")
    else if (chunk === "\u001b") state = handleKeyInput(state, "Escape")
    else if (chunk === "\r" || chunk === "\n")
      state = handleKeyInput(state, "Enter")
    else if (chunk === "\u007f") state = handleKeyInput(state, "Backspace")
    else {
      for (const ch of chunk) {
        state = handleKeyInput(state, ch)
      }
    }
    draw()
  })
}

if (import.meta.main) {
  const opts = parseArgs(process.argv.slice(2))
  const viewport: ViewportSize = { width: opts.width, height: opts.height }
  let state = createCockpitState()

  if (opts.tab) {
    state = handleKeyInput(state, String(opts.tab))
  }

  if (opts.catalog) {
    console.log(
      `Source: ${state.catalog.source} (${state.catalog.entries.length} entries)`,
    )
    if (state.catalog.error) console.log(`Error: ${state.catalog.error}`)
    for (const entry of state.catalog.entries.slice(0, 12)) {
      console.log(
        `- ${entry.id.padEnd(18)} reg=${entry.registryVersion.padEnd(10)} proto=v${entry.protocolVersion} auth=${entry.authModes.join(",")} status=${entry.readiness}${entry.hostOverrideNote ? ` | ${entry.hostOverrideNote}` : ""}`,
      )
    }
    process.exit(0)
  }

  if (opts.script) {
    state = runScriptSteps(state, opts.script, viewport, opts.verbose)
    if (!opts.verbose) {
      console.log(renderCockpitScreen(state, viewport))
    }
    process.exit(0)
  }

  if (opts.render || !process.stdin.isTTY) {
    console.log(renderCockpitScreen(state, viewport))
    process.exit(0)
  }

  runInteractive(state)
}
