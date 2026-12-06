import { FALLBACK_DENSE_EMBED_MODEL } from "../../core/index.ts"

export const EMBEDDER_DIM = 384
export const FALLBACK_EMBEDDER_ID = "fallback:trigram-sparse"
export const LOCAL_DENSE_EMBEDDER_ID = FALLBACK_DENSE_EMBED_MODEL

export interface LocalEmbedder {
  readonly id: string
  readonly dim: number
  readonly available: boolean
  embedBatch(texts: readonly string[]): Promise<readonly Float32Array[]>
}

export function normalizeL2Vector(raw: Float32Array, targetDim = EMBEDDER_DIM): Float32Array {
  const out = new Float32Array(targetDim)
  const copyLen = Math.min(raw.length, targetDim)
  let normSq = 0
  for (let i = 0; i < copyLen; i += 1) {
    const val = raw[i]!
    const finite = Number.isFinite(val) ? val : 0
    out[i] = finite
    normSq += finite * finite
  }
  const norm = Math.sqrt(normSq)
  if (norm > 1e-12) {
    const inv = 1 / norm
    for (let i = 0; i < copyLen; i += 1) {
      out[i] = out[i]! * inv
    }
  }
  return out
}

function fnv1a32(input: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

const MAX_LOCAL_DENSE_INPUT_CHARS = 16_384
const NON_ASCII_RE = /[^\x00-\x7f]/

function splitCamelAndTokens(raw: string): string[] {
  const expanded = raw.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
  const folded = expanded
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
  return folded
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((tok) => tok.length >= 2)
}

/**
 * Deterministic zero-dependency 384-dim signed random-projection vector using
 * word tokens + character n-grams (ASCII + folded Latin/Vietnamese + CJK), L2-normalized for int8 cosine search.
 */
export function vectorizeLocalDense384(text: string, dim = EMBEDDER_DIM): Float32Array {
  const vec = new Float32Array(dim)
  const clean = text.trim().slice(0, MAX_LOCAL_DENSE_INPUT_CHARS)
  if (!clean) return vec

  const tokens = splitCamelAndTokens(clean).slice(0, 512)
  const seenTf = new Map<string, number>()

  for (const tok of tokens) {
    const count = (seenTf.get(tok) ?? 0) + 1
    seenTf.set(tok, count)
    // Sublinear TF dampening avoids single repeated tokens dominating the projection
    const weight = 1.8 / Math.sqrt(count)
    const h1 = fnv1a32(`w:${tok}`, 0x811c9dc5)
    const h2 = fnv1a32(`w:${tok}`, 0x9e3779b1)
    const idx1 = h1 % dim
    const sign1 = (h1 & 1) === 0 ? 1 : -1
    const idx2 = h2 % dim
    const sign2 = (h2 & 1) === 0 ? 1 : -1
    vec[idx1] = vec[idx1]! + sign1 * weight
    vec[idx2] = vec[idx2]! + sign2 * (weight * 0.65)

    // Character 3-grams give substring & typo/stem tolerance (and unspaced CJK/Unicode coverage)
    const isNonAscii = NON_ASCII_RE.test(tok)
    const padded = `^${tok}$`
    const maxGrams = Math.min(padded.length - 2, isNonAscii ? 64 : 24)
    for (let i = 0; i < maxGrams; i += 1) {
      const gram = padded.slice(i, i + 3)
      const gh = fnv1a32(`g:${gram}`, 0x85ebca6b)
      const gIdx = gh % dim
      const gSign = (gh & 1) === 0 ? 1 : -1
      vec[gIdx] = vec[gIdx]! + gSign * (0.45 / Math.sqrt(count))
    }

    // Character 2-grams for unspaced non-ASCII / CJK tokens (handles 2-char CJK words and compound phrases)
    if (isNonAscii && tok.length >= 2) {
      const maxBiGrams = Math.min(tok.length - 1, 64)
      for (let i = 0; i < maxBiGrams; i += 1) {
        const bi = tok.slice(i, i + 2)
        const bh = fnv1a32(`g2:${bi}`, 0x27d4eb2f)
        const bIdx = bh % dim
        const bSign = (bh & 1) === 0 ? 1 : -1
        vec[bIdx] = vec[bIdx]! + bSign * (0.55 / Math.sqrt(count))
      }
    }
  }

  // Word bigrams capture short technical phrase proximity (e.g. "session trajectory", "vector isolation")
  for (let i = 0; i + 1 < tokens.length && i < 256; i += 1) {
    const bigram = `${tokens[i]}_${tokens[i + 1]}`
    const bh = fnv1a32(`b:${bigram}`, 0xc2b2ae35)
    const bIdx = bh % dim
    const bSign = (bh & 1) === 0 ? 1 : -1
    vec[bIdx] = vec[bIdx]! + bSign * 1.1
  }

  return normalizeL2Vector(vec, dim)
}

export function createLocalDenseFallbackEmbedder(): LocalEmbedder {
  return {
    id: LOCAL_DENSE_EMBEDDER_ID,
    dim: EMBEDDER_DIM,
    available: true,
    async embedBatch(texts: readonly string[]): Promise<readonly Float32Array[]> {
      return texts.map((text) => vectorizeLocalDense384(text, EMBEDDER_DIM))
    },
  }
}

export function createOfflineFallbackEmbedder(): LocalEmbedder {
  return {
    id: FALLBACK_EMBEDDER_ID,
    dim: EMBEDDER_DIM,
    available: false,
    async embedBatch(texts: readonly string[]): Promise<readonly Float32Array[]> {
      return texts.map(() => new Float32Array(EMBEDDER_DIM))
    },
  }
}
