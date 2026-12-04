import {
  type Attribution,
  type BranchView,
  type BuildInput,
  type Change,
  type Counts,
  type EvidenceState,
  type FileChange,
  type Kind,
  type PackageView,
  type ShellWrite,
  countBy,
} from "./changes-types.ts"
import { changeId, classify, materiality, renderSignal, shouldPush } from "./evidence-classifier.ts"
import { attribute } from "./hash-chain-solver.ts"

export * from "./changes-types.ts"
export * from "./evidence-classifier.ts"
export * from "./hash-chain-solver.ts"

export function buildChange(input: BuildInput): Change {
  const focus = new Set(input.focus ?? [])
  const shellWrites = input.shellWrites ?? new Map<string, ShellWrite>()
  const mtimes = input.mtimes ?? new Map<string, number>()
  const diskContents = input.diskContents ?? new Map<string, string>()

  const files: FileChange[] = input.changes.map((raw) => {
    const kind = classify(raw.path)
    const result = attribute({
      path: raw.path,
      current: raw.after,
      currentContent: diskContents.get(raw.path),
      baseline: input.baseline,
      runLedger: input.runLedger,
      otherLedger: input.otherLedger,
      shellWrites,
      runStart: input.runStart,
      headCommitMs: input.headCommitMs,
      mtime: mtimes.get(raw.path) ?? 0,
      commitFiles: input.commitFiles,
    })
    return {
      ...raw,
      worktree: input.worktree,
      kind,
      attribution: result.attribution,
      materiality: materiality(kind, result.attribution, focus.has(raw.path)),
      fresh: result.fresh,
      proof: result.proof,
    }
  })

  // The kill condition: every dirty path is in the change. The renderer may
  // bound the visible list, but the model never drops a path.
  const seen = new Set(files.map((f) => f.path))
  for (const p of input.changes.map((c) => c.path)) {
    if (!seen.has(p)) throw new Error(`change-set: path dropped from model: ${p}`)
  }

  const counts: Counts = {
    files: files.length,
    material: files.filter((f) => f.materiality === "material").length,
    context: files.filter((f) => f.materiality === "context").length,
    noise: files.filter((f) => f.materiality === "noise").length,
    blocked: files.filter((f) => f.materiality === "blocked").length,
    byKind: countBy(files.map((f) => f.kind)),
    byAttribution: countBy(files.map((f) => f.attribution)),
  }

  const id =
    input.state === "committed" && input.commit
      ? input.commit.slice(0, 12)
      : changeId(input.worktree, input.base, input.changes)

  let latestCodeMutationT = 0
  for (const f of files) {
    if (f.kind !== "source" && f.kind !== "test") continue
    if (f.attribution === "pre_existing") continue
    const t = f.proof.equal ? (f.proof.t ?? 0) : Math.max(f.proof.t ?? 0, mtimes.get(f.path) ?? 0)
    if (t > latestCodeMutationT) latestCodeMutationT = t
  }

  const evidence: EvidenceState[] = (input.evidence ?? []).map((ev) => ({
    ...ev,
    fresh:
      ev.fresh ??
      (ev.t && latestCodeMutationT > 0 && ev.t < latestCodeMutationT ? "stale" : "fresh"),
  }))

  const summary = `${files.length} files: ${counts.material} material, ${counts.context} context, ${counts.noise} noise, ${counts.blocked} blocked`

  return {
    id,
    state: input.state,
    worktree: input.worktree,
    branch: input.branch,
    base: input.base,
    commit: input.commit,
    sealedFrom: input.sealedFrom,
    session: input.session,
    root: input.root,
    t: input.t,
    summary,
    counts,
    files,
    preExisting: input.preExisting ?? [],
    worktrees: input.worktrees ?? [],
    actors: input.actors ?? [],
    evidence,
    related: input.related ?? [],
    history: input.history ?? [],
  }
}

const ATTRIBUTION_RANK: Record<Attribution, number> = {
  agent: 0,
  agent_fragment: 1,
  agent_shell: 2,
  agent_sealed: 3,
  agent_then_changed: 4,
  other_session: 5,
  owner_or_external: 6,
  unknown: 7,
  pre_existing: 8,
}

function topFiles(files: FileChange[]): unknown[] {
  return [...files]
    .sort(
      (a, b) =>
        ATTRIBUTION_RANK[a.attribution] - ATTRIBUTION_RANK[b.attribution] ||
        (b.proof.t ?? 0) - (a.proof.t ?? 0) ||
        a.path.localeCompare(b.path),
    )
    .slice(0, 3)
    .map((f) => ({
      path: f.path,
      op: f.op,
      attribution: f.attribution,
      fresh: f.fresh,
      adds: f.adds,
      dels: f.dels,
    }))
}

export function renderPackage(change: Change): PackageView {
  const branches: BranchView[] = []

  for (const kind of ["source", "test", "governance", "config", "docs"] as Kind[]) {
    const files = change.files.filter(
      (f) =>
        f.kind === kind &&
        f.attribution !== "pre_existing" &&
        f.materiality !== "noise" &&
        f.materiality !== "blocked",
    )
    if (files.length === 0) continue
    branches.push({
      name: kind,
      count: files.length,
      top: topFiles(files),
      handle: `${change.id}:${kind}`,
    })
  }

  const unknownFiles = change.files.filter(
    (f) =>
      f.kind === "unknown" &&
      f.attribution !== "pre_existing" &&
      f.materiality !== "noise" &&
      f.materiality !== "blocked",
  )
  if (unknownFiles.length > 0) {
    branches.push({
      name: "unknown",
      count: unknownFiles.length,
      top: topFiles(unknownFiles),
      handle: `${change.id}:unknown`,
    })
  }

  const ownerFiles = change.files.filter(
    (f) =>
      (f.attribution === "owner_or_external" || f.attribution === "agent_then_changed") &&
      f.materiality !== "noise" &&
      f.materiality !== "blocked",
  )
  if (ownerFiles.length > 0) {
    branches.push({
      name: "owner",
      count: ownerFiles.length,
      top: topFiles(ownerFiles),
      handle: `${change.id}:owner`,
    })
  }

  if (change.evidence.length > 0) {
    branches.push({
      name: "evidence",
      count: change.evidence.length,
      top: change.evidence.slice(-4).reverse(),
      handle: `${change.id}:evidence`,
    })
  }

  if (change.actors.length > 0) {
    const sortedActors = [...change.actors].sort((a, b) => {
      if (a.role === "root" && b.role !== "root") return -1
      if (b.role === "root" && a.role !== "root") return 1
      const aActive = (a.filesTouched ?? 0) > 0 || (a.checksRun ?? 0) > 0 ? 0 : 1
      const bActive = (b.filesTouched ?? 0) > 0 || (b.checksRun ?? 0) > 0 ? 0 : 1
      if (aActive !== bActive) return aActive - bActive
      return (
        (b.updatedAt ?? 0) - (a.updatedAt ?? 0) ||
        (b.filesTouched ?? 0) - (a.filesTouched ?? 0) ||
        (b.checksRun ?? 0) - (a.checksRun ?? 0)
      )
    })
    branches.push({
      name: "actors",
      count: change.actors.length,
      top: sortedActors.slice(0, 4),
      handle: `${change.id}:actors`,
    })
  }

  if (change.preExisting.length > 0) {
    branches.push({
      name: "pre-existing",
      count: change.preExisting.length,
      top: change.preExisting.slice(0, 4),
      handle: `${change.id}:pre-existing`,
    })
  }

  const noiseFiles = change.files.filter((f) => f.materiality === "noise")
  if (noiseFiles.length > 0) {
    const groups = Object.entries(countBy(noiseFiles.map((f) => f.kind))).map(([kind, count]) => ({
      kind,
      count,
      sample: noiseFiles.find((f) => f.kind === kind)?.path,
    }))
    branches.push({
      name: "noise",
      count: noiseFiles.length,
      top: groups.slice(0, 3),
      handle: `${change.id}:noise`,
    })
  }

  const blockedFiles = change.files.filter((f) => f.materiality === "blocked")
  if (blockedFiles.length > 0) {
    branches.push({
      name: "blocked",
      count: blockedFiles.length,
      top: blockedFiles.slice(0, 3).map((f) => ({ path: f.path, blocked: true })),
      handle: `${change.id}:blocked`,
    })
  }

  if (change.worktrees.length > 0) {
    branches.push({
      name: "worktrees",
      count: change.worktrees.length,
      top: change.worktrees.slice(0, 4),
      handle: `${change.id}:worktrees`,
    })
  }
  if (change.related.length > 0) {
    branches.push({
      name: "related",
      count: change.related.length,
      top: change.related.slice(0, 4),
      handle: `${change.id}:related`,
    })
  }
  if (change.history.length > 0) {
    branches.push({
      name: "history",
      count: change.history.length,
      top: change.history.slice(0, 4),
      handle: `${change.id}:history`,
    })
  }

  return {
    change: {
      id: change.id,
      state: change.state,
      worktree: change.worktree,
      branch: change.branch,
      base: change.base,
      commit: change.commit,
      sealedFrom: change.sealedFrom,
      session: change.session,
      root: change.root,
      t: change.t,
      summary: change.summary,
    },
    counts: change.counts,
    branches,
  }
}

const FILE_KINDS = new Set<Kind>(["source", "test", "governance", "config", "docs"])

function clamp(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 1))}…`
}

function baseName(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? p
}

export function formatPackage(pkg: PackageView): string {
  const c = pkg.counts
  const extras = [
    `${c.material} material`,
    `${c.context} context`,
    c.noise > 0 ? `${c.noise} noise` : null,
    c.blocked > 0 ? `${c.blocked} blocked` : null,
  ].filter(Boolean)
  const lines = [
    `change ${pkg.change.id} ${pkg.change.state} ${baseName(pkg.change.worktree)} — ${c.files} files (${extras.join(", ")})`,
  ]
  for (const branch of pkg.branches) {
    const topN = FILE_KINDS.has(branch.name as Kind) || branch.name === "owner" ? 2 : 3
    const items = branch.top.slice(0, topN).map((v) => short(v))
    lines.push(
      `  ${branch.name.padEnd(12)} ${String(branch.count).padStart(3)}  ${items.join(" · ")}  [${branch.handle}]`,
    )
  }
  return lines.join("\n")
}

export function short(value: unknown): string {
  if (typeof value !== "object" || value === null) return clamp(String(value), 64)
  const o = value as Record<string, unknown>
  if ("path" in o) {
    const p = clamp(String(o.path), 62)
    if (o.blocked) return `${p} (blocked)`
    const op = o.op === "add" ? "A" : o.op === "delete" ? "D" : o.op === "rename" ? "R" : o.op ? "M" : ""
    const attr = String(o.attribution ?? "")
    const suffix =
      attr === "" || attr === "agent"
        ? ""
        : attr === "agent_sealed"
          ? " sealed"
          : attr === "owner_or_external"
            ? " owner"
            : attr === "other_session"
              ? " other"
              : attr === "unknown"
                ? " unknown"
                : attr === "agent_then_changed"
                  ? " stale"
                  : attr === "agent_shell"
                    ? " shell"
                    : attr === "agent_fragment"
                      ? " fragment"
                      : ` ${attr}`
    return `${op ? `${op} ` : ""}${p}${suffix}`.trim()
  }
  if ("command" in o && "outcome" in o) {
    const freshTag = o.fresh === "stale" ? "(stale)" : ""
    return clamp(`${o.outcome}${freshTag}:${o.command}`, 54)
  }
  if ("session" in o) {
    const role = o.role ?? o.reason
    const touches = typeof o.filesTouched === "number" && o.filesTouched > 0 ? ` ${o.filesTouched}f` : ""
    const checks = typeof o.checksRun === "number" && o.checksRun > 0 ? ` ${o.checksRun}chk` : ""
    return clamp(`${o.session}${role ? `(${role}${touches}${checks})` : ""}`, 54)
  }
  if ("root" in o) return clamp(`${baseName(String(o.root))}@${o.branch ?? ""}`, 46)
  if ("commit" in o) return clamp(`${o.commit} ${o.subject ?? ""}`, 48)
  if ("kind" in o) return `${o.kind}×${o.count}`
  if ("command" in o) return clamp(`${o.command} exit ${o.exit ?? "?"}`, 48)
  return clamp(JSON.stringify(o), 48)
}

export function leaf(change: Change, branch: string, path?: string): unknown {
  // Top-level secret redaction guard: any blocked/secret file queried on ANY branch
  // must never expose proof hashes or diff excerpts.
  if (path) {
    const direct = change.files.find((f) => f.path === path)
    if (direct && (direct.materiality === "blocked" || direct.kind === "secret")) {
      return { branch: "blocked", file: { path: direct.path, kind: direct.kind, materiality: "blocked", blocked: true } }
    }
  }

  if (branch === "blocked" || branch === "secret") {
    const files = change.files.filter((f) => f.materiality === "blocked" || f.kind === "secret")
    if (path) {
      const found = files.find((f) => f.path === path)
      return found
        ? { branch: "blocked", file: { path: found.path, kind: found.kind, materiality: "blocked", blocked: true } }
        : { error: "not found", branch: "blocked", path }
    }
    return files.map((f) => ({ path: f.path, blocked: true }))
  }
  if (branch === "noise") {
    const files = change.files.filter((f) => f.materiality === "noise")
    return files
      .filter((f) => !path || f.path === path)
      .map((f) => ({ path: f.path, kind: f.kind, attribution: f.attribution }))
  }
  if (branch === "pre-existing") {
    if (path) {
      const found = change.files.find((f) => f.path === path && f.materiality !== "blocked")
      return found ? { branch, file: found } : { error: "not found", branch, path }
    }
    return change.preExisting
  }
  if (branch === "worktrees") return change.worktrees
  if (branch === "actors") {
    if (path) {
      const actor = change.actors.find((a) => a.session === path || a.session.startsWith(path))
      if (!actor) return { error: "not found", branch: "actors", session: path }
      const actorFiles = change.files
        .filter(
          (f) =>
            f.materiality !== "blocked" &&
            (f.proof.session === actor.session || (actor.paths ?? []).includes(f.path)),
        )
        .map((f) => ({ path: f.path, op: f.op, attribution: f.attribution, fresh: f.fresh }))
      const actorEvidence = change.evidence.filter((e) => e.session === actor.session)
      return { branch: "actors", actor, files: actorFiles, evidence: actorEvidence }
    }
    return change.actors
  }
  if (branch === "related") return change.related
  if (branch === "evidence") {
    if (path) {
      const items = change.evidence.filter((e) => e.command.includes(path) || e.session === path)
      return { branch: "evidence", evidence: items, items }
    }
    return { branch: "evidence", evidence: change.evidence, items: change.evidence }
  }
  if (branch === "history") return change.history

  const files = change.files.filter((f) => {
    if (f.materiality === "blocked") return false
    if (branch === "owner") {
      return f.attribution === "owner_or_external" || f.attribution === "agent_then_changed"
    }
    return f.kind === branch
  })
  const found = path
    ? files.find((f) => f.path === path) ?? change.files.find((f) => f.path === path && f.materiality !== "blocked")
    : undefined
  if (path && !found) return { error: "not found", branch, path }
  if (found) return { branch, file: found }
  return { branch, files }
}

export function resolveHandle(change: Change, handle: string | undefined, branch?: string, path?: string): unknown {
  if (!handle) return leaf(change, branch ?? "source", path)
  const idx = handle.indexOf(":")
  if (idx === -1) return leaf(change, handle, path)
  const id = handle.slice(0, idx)
  const rest = handle.slice(idx + 1)
  if (id !== change.id) return { error: "stale-handle", expected: change.id, got: id }
  return leaf(change, rest, path)
}

export { renderSignal, shouldPush }
