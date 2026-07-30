import type { ReviewArtifact } from "./ReviewArtifactRenderer";

/** Convert unknown producer-owned UI claims into a safe unsupported artifact. */
export function reviewArtifactFromUnknown(value: unknown): ReviewArtifact {
  const kind = value && typeof value === "object" && !Array.isArray(value) && typeof (value as { readonly kind?: unknown }).kind === "string"
    ? (value as { readonly kind: string }).kind
    : "unknown";
  return {
    kind: "unsupported",
    id: `unsupported-${kind.replace(/[^a-z0-9_-]/gi, "_").slice(0, 40) || "unknown"}`,
    title: "Unsupported evidence",
    receivedKind: kind.slice(0, 80),
    reason: "Unsupported artifact kind",
  };
}
