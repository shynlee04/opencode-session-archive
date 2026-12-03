// PROTOTYPE: evidential spike — not production code

import type { ActionItem, AgentRun, TimelineEntry } from "./types.ts"

export function createInitialAgents(): AgentRun[] {
  return [
    {
      id: "opencode",
      name: "Lead",
      harness: "opencode",
      harnessLabel: "OpenCode",
      role: "Coordinator",
      status: "Working",
      currentTask: "Coordinating session auth redirect fix across harnesses",
      changedFilesSummary: "auth/session.ts (+2 files)",
      changedPaths: [
        "src/auth/session.ts",
        "src/auth/oauth-callback.ts",
        "src/tui/panel.tsx",
      ],
      latestCheck: "Checks stale — 3 impacted tests not run",
      verifiedOutcome: false,
      lastUpdated: "just now",
    },
    {
      id: "devin",
      name: "Devin",
      harness: "devin",
      harnessLabel: "Steward devin",
      role: "Auth Reviewer",
      status: "Working",
      currentTask: "Auditing OAuth token refresh and redirect edge cases",
      changedFilesSummary: "auth/oauth-callback.ts (+1 file)",
      changedPaths: ["src/auth/oauth-callback.ts", "src/auth/session.ts"],
      latestCheck: "3 impacted tests queued",
      verifiedOutcome: false,
      lastUpdated: "1m ago",
    },
    {
      id: "antigravity",
      name: "Antigravity",
      harness: "antigravity",
      harnessLabel: "Steward agy",
      role: "Integration Runner",
      status: "Waiting for you",
      currentTask: "Waiting to run login redirect integration tests",
      changedFilesSummary: "auth/session.ts",
      changedPaths: ["src/auth/session.ts"],
      latestCheck: "Awaiting approval to run test command",
      verifiedOutcome: false,
      lastUpdated: "2m ago",
      blocker:
        "Login redirect integration test has not passed yet; awaiting command approval.",
    },
    {
      id: "claude-acp",
      name: "Claude Code",
      harness: "claude-acp",
      harnessLabel: "ACP claude-acp",
      role: "PKCE Specialist",
      status: "Verified pass",
      currentTask: "Added PKCE state validation and unit coverage",
      changedFilesSummary: "auth/pkce.ts (+1 file)",
      changedPaths: ["src/auth/pkce.ts", "test/auth-pkce.test.ts"],
      latestCheck: "Exit 0 · 6/6 PKCE unit tests passed",
      verifiedOutcome: true,
      lastUpdated: "4m ago",
    },
    {
      id: "codex-acp",
      name: "Codex",
      harness: "codex-acp",
      harnessLabel: "ACP codex-acp",
      role: "Cookie Helper",
      status: "Claimed done — check failed (exit 1)",
      currentTask: "Updated session cookie expiry helper",
      changedFilesSummary: "auth/cookies.ts",
      changedPaths: ["src/auth/cookies.ts"],
      latestCheck: "Exit 1 · test_cookie_expiry failed",
      verifiedOutcome: false,
      lastUpdated: "6m ago",
      blocker:
        "Reported completion in chat, but test_cookie_expiry failed with exit code 1.",
    },
    {
      id: "cursor",
      name: "Cursor",
      harness: "cursor",
      harnessLabel: "ACP cursor",
      role: "UI Helper",
      status: "Blocked",
      currentTask: "Update auth banner status copy",
      changedFilesSummary: "0 files changed",
      changedPaths: [],
      latestCheck: "Sign-in required for Cursor ACP",
      verifiedOutcome: false,
      lastUpdated: "9m ago",
      blocker: "Cursor ACP requires authentication before launching.",
    },
  ]
}

export function createInitialTimeline(): TimelineEntry[] {
  return [
    {
      id: "tl-1",
      time: "14:02",
      kind: "goal",
      actor: "You",
      summary: "Goal: Fix session auth redirect loop and verify impacted tests",
    },
    {
      id: "tl-2",
      time: "14:04",
      kind: "verified",
      actor: "Claude Code",
      summary: "Verified pass: PKCE state validation added (6/6 tests passed)",
      detail: "Changed auth/pkce.ts (+1 file)",
    },
    {
      id: "tl-3",
      time: "14:06",
      kind: "warning",
      actor: "Codex",
      summary:
        "Claimed done on cookie expiry, but test_cookie_expiry failed (exit 1)",
      detail: "Needs follow-up before handoff or closeout",
    },
    {
      id: "tl-4",
      time: "14:08",
      kind: "delegation",
      actor: "Devin",
      summary: "Reviewing auth/oauth-callback.ts (+1 file) for refresh races",
    },
    {
      id: "tl-5",
      time: "14:10",
      kind: "warning",
      actor: "Workflow",
      summary:
        "auth/session.ts edited after last check — 3 impacted tests need re-run",
    },
  ]
}

export function createInitialActions(): ActionItem[] {
  return [
    {
      id: "act-perm-1",
      kind: "permission",
      title: "Antigravity requests permission to run auth integration tests",
      detail: "Command: bun test test/auth-redirect.test.ts (workspace-scoped)",
      agentId: "antigravity",
      harness: "antigravity",
      resolved: false,
      primaryKey: "a",
      hint: "[a] Approve once  [A] Always  [d] Deny",
    },
    {
      id: "act-nudge-tests",
      kind: "nudge",
      title:
        "You edited src/auth.ts after the last test run — Run the 3 impacted tests?",
      detail: "Unchecked edits in auth/session.ts and auth/oauth-callback.ts",
      agentId: "opencode",
      harness: "opencode",
      resolved: false,
      primaryKey: "y",
      hint: "[y] Run now  [Enter] Details",
    },
    {
      id: "act-nudge-arch",
      kind: "nudge",
      title:
        "Architecture check: UI module imported SQLite directly — Ask agent to fix?",
      detail:
        "src/tui/panel.tsx should query the read-only snapshot bridge instead",
      agentId: "devin",
      harness: "devin",
      resolved: false,
      primaryKey: "p",
      hint: "[p] Ask agent to fix  [Enter] Details",
    },
  ]
}
