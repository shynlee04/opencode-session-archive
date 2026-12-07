export const GENERIC_TUNNEL_SLUGS = new Set([
  "root",
  "main",
  "master",
  "default",
  "core",
  "src",
  "app",
  "lib",
  "test",
  "tests",
  "docs",
  "shared",
  "common",
  "utils",
  "workstream",
  "project",
  "repo",
  "index",
])

const UBIQUITOUS_OS_ENV_VARS = new Set([
  "home",
  "path",
  "tmpdir",
  "user",
  "pwd",
  "node_env",
  "ci",
  "shell",
  "lang",
  "term",
])

const TUNNEL_NOISE_RE = /(?:^|[/\s])\.agents(?:\/|$)|expect\(received\)|^\s*(?:expected|received):/i
const SHORT_SQL_TABLE_TOKEN_RE = /^sql_table:[a-z0-9_]$/i

export function isNoisyTunnelToken(raw: string): boolean {
  const lower = raw.trim().toLowerCase()
  if (!lower) return true
  if (TUNNEL_NOISE_RE.test(lower)) return true
  if (SHORT_SQL_TABLE_TOKEN_RE.test(lower)) return true
  if (lower.startsWith("env:")) {
    const envName = lower.slice(4)
    if (UBIQUITOUS_OS_ENV_VARS.has(envName) || envName.startsWith("xdg_")) return true
  }
  return false
}
