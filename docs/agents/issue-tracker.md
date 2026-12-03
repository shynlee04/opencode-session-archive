# Issue tracker convention

Primary local tracker: `.planning/phases/<slug>/TICKET-INDEX.md` and
`.planning/phases/<slug>/tickets/<ID>.md`.
Git remote `origin` currently points at `shynlee04/opencode-session-archive`
(0 issues, default GitHub labels only). Historical coordinator reference:
`shynlee04/hivemind-steward-oc-devin-dev` (0 substrate issues). Local ticket
files remain sole active source of truth (`github_issue: null`) until the owner
authorizes the target GitHub remote (rename `opencode-session-archive`, create
`shynlee04/hivemind-substrate`, or sync to coordinator) and creates `ticket` +
`phase:<slug>` labels.

**The ticket file is canonical.** The tracked issue is the pushed handle for the
same ticket. Every ticket carries `github_issue` in frontmatter (`null` until
published under explicit owner authorization).

## Labels

Apply `ticket` and `phase:<slug>` when synced to GitHub. No separate triage
label vocabulary; see `triage-labels.md`.

## Graph

`dependencies` frontmatter plus the phase's `TICKET-INDEX.md`. A ticket is on
the frontier when it is open, unclaimed, and every dependency's acceptance gate
has passed.
