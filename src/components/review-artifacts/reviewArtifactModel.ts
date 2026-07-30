import type { ReviewArtifact } from "./ReviewArtifactRenderer";

/** Convert unknown producer-owned UI claims into a generic safe unsupported artifact. */
export function reviewArtifactFromUnknown(_value: unknown): ReviewArtifact {
  return {
    kind: "unsupported",
    id: "unsupported-evidence",
    title: "Unsupported evidence",
    reason: "Unsupported artifact kind",
  };
}
