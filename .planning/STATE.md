---
id: STATE
kind: state
uri: hm://coding-projects/hivemind-substrate/state
title: "State — hivemind-substrate"
status: READY_FOR_IMPLEMENTATION
uat_status: SPEC_APPROVED_TICKETS_READY
updated: 2026-12-06
---

# State — `hivemind-substrate`

Updated: 2026-12-06. Rewritten in place (`<= 60` lines strict).

## Position

- **Epic / phase:** **Epic `E4`** (`SPEC-E4-01` & `UI-SPEC-E4-01` `approved`; `ADR-009..013` `accepted`; `E4.1..E4.5` sliced into 20 tickets) -> next: **`E4.1`** (`E41-01..E41-04`)
- **Status:** `READY_FOR_IMPLEMENTATION` · **Owner acceptance:** `UAT_FAILED` (E3 baseline at `73292a4`; E4 approved for execution)
- **Git anchors:** `main` (`41dfc9b` + E4 spec/ADR/tickets) · rollback refs `archive/e2-baseline` (`e00d212`) & `archive/e2-gui-wip` (`1150534`)
- **Snapshot:** `.local-builds/42ad5d6d9db9e90855c8c56e27489ced89eb6f52a5bcdd5a10abb0a77f5f2f39`

## Last Landed & Spec/ADR Gate

- **Pre-`E4.4` Bun ONNX Spike ([`RF-SUB-12`](./research/RF-SUB-12-bun-onnx-embedder-spike.md)):** `D-E4-7` confirmed **`GO`** on `bun@1.4.5` (`arm64`) using `onnxruntime-node@1.30.0` (`device: "cpu"`) + `@huggingface/tokenizers` (`67.02 ms` load, `1.63 ms` p50 query, `5.18 ms/chunk` seq, `maxCosineAbsError = 0.001824`, `100%` top-5 overlap, `R@5 = 1.000`, `MRR = 1.000`, `theta_vec = 0.25`; zero `511 MB` `@huggingface/transformers` hard bloat, zero `coreml`, `numThreads: 1` WASM caveat).
- **Authoritative Specs & Review ([`SPEC-REVIEW-E4.md`](./reviews/SPEC-REVIEW-E4.md)):** Independent `spec-review` Pass #2 returned **`PASS`** (`7/7` Pass #1 findings resolved). [`SPEC.md`](./SPEC.md) (`SPEC-E4-01`), [`UI-SPEC.md`](./UI-SPEC.md) (`UI-SPEC-E4-01`), and [`ADR-009..013`](./architecture/INDEX.md) are approved/accepted (`decisions.tsv` `#25`).
- **Sliced Phases ([`phases/INDEX.md`](./phases/INDEX.md)):** `E4.1` (`E41-01..04`), `E4.2` (`E42-01..04`), `E4.3` (`E43-01..05`), `E4.4` (`E44-01..04`), `E4.5` (`E45-01..03`) with disjoint per-ticket `write_lease`s covering `REQ-E4-01..12`, `J1..J4`, and `S1..S14`.

## Blockers & Human Gates

- **External / protected gates still requiring explicit authorization:** remote `git push`, npm publish, GitHub tracker mutations, sibling `../hivemind-steward-oc-devin-dev` `D5` passthrough, and stale worktree `hivemind-substrate-prototype-change-trace`.

## Next Action

- Execute `E4.1` (`E41-01` -> parallel `E41-02` & `E41-03` -> `E41-04`), followed sequentially by `E4.2` -> `E4.3` -> `E4.4` -> `E4.5` with `bun run prepublishOnly` and Journeys `J1..J4`.
