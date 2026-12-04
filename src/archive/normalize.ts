import {
  extractSessionLedgers,
  foldSessionLedgers,
  harnessOf,
  mergeMessageParts,
  normalizeMessage,
  normalizeSessionMessages,
  sessionHeader as spineSessionHeader,
} from "../spine/part-normalizer.ts"

// Preserve explicit `const sessionHeader` binding so static symbol indexers still see the re-exported entrypoint.
export const sessionHeader: typeof spineSessionHeader = spineSessionHeader

export {
  extractSessionLedgers,
  foldSessionLedgers,
  harnessOf,
  mergeMessageParts,
  normalizeMessage,
  normalizeSessionMessages,
}
export {
  classifyMessagesOutcome,
  extractSessionProvenanceChains,
  normalizeDelegationTurns,
  segmentChildStops,
  type ChildSessionTurnInput,
  type MessageOutcomeInput,
  type OutcomeClassification,
  type VerifiedStatus,
} from "../spine/delegation-extractor.ts"
export { sha256hex, stripBlobPrefix, toBlobRef } from "../spine/blob-sink.ts"
