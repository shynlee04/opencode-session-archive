---
id: RF-SUB-12
kind: research
uri: hm://coding-projects/hivemind-substrate/research/RF-SUB-12
title: "Pre-E4.4 Bun ONNX Local Embedder Spike (`ADR-013`, `D-E4-7`)"
status: current
date: 2026-12-06
evidence_sources:
  - "Pre-E4.4 unsandboxed Bun spike on bun@1.4.5 (a7733435c), Darwin 27.3.0 arm64 (Apple Silicon)"
  - "Xenova/all-MiniLM-L6-v2 (dtype: q8, 384-dim, 23 MB cached weights)"
  - "onnxruntime-node@1.30.0, onnxruntime-web, @huggingface/tokenizers, @huggingface/transformers"
  - "38-chunk real E4 corpus x 10 natural-language paraphrase/exact queries"
---

# RF-SUB-12: Pre-E4.4 Bun ONNX Local Embedder Spike (`ADR-013`, `D-E4-7`)

- **Target:** `bun@1.4.5` (`a7733435c`), macOS `Darwin 27.3.0 arm64` (Apple Silicon), `Xenova/all-MiniLM-L6-v2` (`dtype: "q8"`, 384-dim).
- **Executive Verdict:** **`GO` for `D-E4-7` using `onnxruntime-node@1.30.0` (`device: "cpu"`) + `@huggingface/tokenizers` as Tier 1A primary.** Avoid `@huggingface/transformers` as a hard dependency (`511 MB` bloat including `sharp`) and avoid `device: "coreml"`. Load `onnxruntime-node` + `@huggingface/tokenizers` lazily/optionally inside the daemon background worker only (zero imports in `dist/session-archive.ts` or `dist/gui-experimental.cjs`).

---

## 1. Runtime Verdict & Architectural Findings

1. **`onnxruntime-node@1.30.0` (`device: "cpu"`) Works Out of the Box in `bun@1.4.5`:**
   - Succeeds on macOS `arm64` even with postinstall scripts blocked (`darwin/arm64` N-API v6 binaries ship inside the tarball).
   - Delivers **~7x faster** single-query inference (`1.63 ms` vs `11.51 ms` p50) and **~11x–16x faster** 50-chunk batch inference (`5.18–5.37 ms/chunk` vs `58.74–88.73 ms/chunk`) than `onnxruntime-web` WASM.
2. **Reject `device: "coreml"`:**
   - CoreML execution measured `loadMs = 654.79 ms` and `inferMs = 83.8 ms` (**10x slower load** and **17x slower inference** than CPU). `device: "cpu"` is mandatory.
3. **Lean Packaging (Zero `511 MB` Hard Bloat):**
   - `@huggingface/transformers` pulls `511 MB` of transitive dependencies (including `sharp`).
   - Direct `onnxruntime-node` + `@huggingface/tokenizers` (`600 KB`) or lazy runtime installation under `~/.hivemind/runtime/` eliminates bloat while maintaining **`3.7e-8` max float32 delta** against `@huggingface/transformers` and `onnxruntime-web + tokenizers`.
   - `dist/session-archive.ts` and `dist/gui-experimental.cjs` MUST retain zero ONNX/tokenizer imports.
4. **WASM & `@huggingface/transformers` Caveats in Bun:**
   - In Bun, `@huggingface/transformers` throws `Unsupported device: "wasm"` because `IS_NODE_ENV=true`.
   - If `onnxruntime-web` WASM fallback is ever invoked on unsupported platforms, call `onnxruntime-web` + `@huggingface/tokenizers` directly with **`numThreads: 1`** (`numThreads: 4` regresses **3.8x** in Bun) and local `wasmPaths` (never `cdn.jsdelivr.net`).
5. **Batching & Cron Scheduling:**
   - Sequential `1x50` encoding (`5.18 ms/chunk`) slightly outperforms padded `batch=50` (`5.37 ms/chunk`) and avoids attention-tensor RSS spikes. Daemon background cron workers should embed small batches (`batch = 1..8`) with `setTimeout` yields between batches.

---

## 2. Measured Performance & Footprint (`bun@1.4.5`, macOS `arm64`)

| Metric | `onnxruntime-node` (`device: "cpu"`) | `onnxruntime-web` (`numThreads: 1`) | Notes |
|---|---:|---:|---|
| **Model Cache (`Xenova/all-MiniLM-L6-v2` `q8`)** | `23 MB` | `23 MB` | `model_quantized.onnx` `22 MB`, `tokenizer.json` `695 KB`, configs `1 KB`; initial download+init `1,860.0 ms` |
| **Cold Load** | **`67.02 ms`** | `153.55 ms` | `coreml` regresses to `654.79 ms` |
| **1st Warm Query** | **`4.75 ms`** | `19.94 ms` | — |
| **Single-Query Latency** | **`1.39` min / `1.63` p50 / `1.91 ms` p95** | `11.51` p50 / `12.72 ms` p95 | ~7x faster on `onnxruntime-node` CPU |
| **50-Chunk Sequential Batch** | **`259.13 ms` (`5.18 ms/chunk`)** | `2,936.99 ms` (`58.74 ms/chunk`) | Padded `batch=50`: `5.37 ms/chunk`; `numThreads: 4` WASM regresses 3.8x |
| **Peak JS RSS** | `280.64 MB` (`+250.44 MB`) | `306.16 MB` | Within daemon budget when loaded lazily in daemon worker |
| **OS Max RSS** | `377.9 MB` | `425.5 MB` | — |

---

## 3. Quantization Fidelity & Retrieval Quality (`38` Chunks, `10` NL Queries)

### 3.1 `quantizeNormalizedVectorInt8` vs `fp32` (`380` Pairs)
- `maxCosineAbsError` = **`0.001824`**
- `meanCosineAbsError` = **`0.000396`**
- `top1Agreement` = **`10/10 (100%)`**
- `top5Overlap` = **`100.0%`**

### 3.2 Retrieval Benchmark (`Hit@5` / `R@5` / `R@1` / `MRR`)

| Retrieval Mode | `Hit@5` | `R@5` | `R@1` | `MRR` | Notes |
|---|---:|---:|---:|---:|---|
| **`ONNX fp32`** | `1.00` | `1.000` | `1.000` | `1.000` | Reference precision |
| **`ONNX int8`** | `1.00` | **`1.000`** | `1.000` | **`1.000`** | Zero degradation vs `fp32` on quantized BLOBs |
| **`Hybrid (ONNX int8 + FTS5-OR RRF, cos >= 0.25)`** | `1.00` | `0.950` | `1.000` | **`1.000`** | Exact + NL paraphrase recall |
| **`Tier 2 Offline (FTS5-OR + Char Trigram RRF)`** | `0.90` | `0.800` | `0.800` | `0.848` | Graceful air-gapped fallback |
| `FTS5 OR` | `0.90` | `0.750` | `0.800` | `0.834` | Lexical-only baseline |
| `FTS5 AND` | `0.10` | `0.067` | `0.100` | `0.100` | Unusable on NL queries (`90%` miss) |

### 3.3 Relevance Gate Threshold (`theta_vec`)
- Zero-lexical-overlap paraphrases scored **`0.346–0.628`** cosine similarity.
- Sets the production vector relevance gate floor at **`theta_vec = 0.25`** (safely below zero-lexical-overlap paraphrases while pruning unrelated noise before 4-signal RRF fusion).
