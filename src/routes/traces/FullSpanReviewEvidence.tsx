import type { HarborBlindReviewerProjection } from "@/lib/evals/harborEvidence";
import {
  EvidenceLifecycleStatus,
  ReviewArtifactList,
  harborProjectionToReviewArtifacts,
  lifecycleStateFromHarborProjection,
} from "@/components/review-artifacts/ReviewArtifactRenderer";

/** Render full-span producer evidence through Blind Bench's typed artifact registry. */
export function FullSpanReviewEvidence({ evidence }: { readonly evidence: HarborBlindReviewerProjection }) {
  return (
    <div className="space-y-6">
      <EvidenceLifecycleStatus state={lifecycleStateFromHarborProjection(evidence)} />
      <ReviewArtifactList artifacts={harborProjectionToReviewArtifacts(evidence)} />
    </div>
  );
}
