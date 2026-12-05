import { createHash, randomBytes, timingSafeEqual } from "node:crypto"

export function sha256Hex(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex")
}

export function sha256Bytes(content: string | Uint8Array): Uint8Array {
  return new Uint8Array(createHash("sha256").update(content).digest())
}

export function timingSafeTokenEqual(expected: string, actual: string): boolean {
  if (!expected || !actual) return false
  const digestExpected = createHash("sha256").update(expected, "utf8").digest()
  const digestActual = createHash("sha256").update(actual, "utf8").digest()
  return timingSafeEqual(digestExpected, digestActual) && expected.length === actual.length
}

export function randomTokenHex32(): string {
  return randomBytes(32).toString("hex")
}
