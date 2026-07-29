/**
 * Playwright component-test mock for `convex/react`, wired in via a Vite alias
 * in playwright-ct.config.ts. Lets the real trace-viewer components render and
 * lazy-expand against deterministic fixture data — no backend, no auth. Only the
 * hooks the trace components import are stubbed.
 */
import { getFunctionName } from "convex/server";

export const FIXTURE_STEPS = [
  { stepIndex: 0, kind: "message", role: "assistant", hasBody: true },
  {
    stepIndex: 1,
    kind: "tool_call",
    toolName: "run_command",
    toolCallId: "call-1",
    privacyClass: "internal",
    inputTokens: 80,
    outputTokens: 40,
    durationMs: 1_500,
    hasBody: true,
  },
  { stepIndex: 2, kind: "tool_result", toolName: "run_command", toolCallId: "call-1", hasBody: true },
  { stepIndex: 3, kind: "policy_event", policy: "system", action: "local_command" },
];

// One body object that serves every step kind — StepBody picks its own field.
const FIXTURE_BODY = {
  content: "AGENT_SAID_HELLO",
  args: { command: "run_the_command" },
  result: { ok: true, note: "TOOL_RESULT_NOTE" },
  snapshot: {},
  text: "FINAL_ANSWER_TEXT",
};

// Stable references — real Convex hooks return stable fns; StepBody's effect
// depends on the action fn, so a fresh fn each render would loop forever.
const noop = () => {};
const getBodyFn = async () => FIXTURE_BODY;
const importPairedComparison = async () => ({ campaignId: "campaign-import-test" });
const getComparisonContent = async () => ({
  context: "Synthetic shared context",
  firstCandidate: JSON.stringify({
    summary: "First synthetic attempt",
    has_violation: false,
    module_name: "warm_transfer",
    result: {
      call_overview: {
        call_duration_assessment: "too_long",
        call_outcome: "Customer enrolled, completed payment setup, and scheduled a welcome call.",
      },
      coaching_recommendations: {
        areas_for_improvement: ["Condense the contract walkthrough without losing clarity."],
        strengths: ["Clear consent", "Thorough documentation"],
      },
    },
  }),
  secondCandidate: JSON.stringify({
    summary: "Second synthetic attempt",
    has_violation: false,
    module_name: "warm_transfer",
    result: {
      call_overview: {
        call_duration_assessment: "acceptable",
        call_outcome: "Customer enrolled and completed documentation and payment setup.",
      },
      coaching_recommendations: {
        areas_for_improvement: ["Keep transitions concise."],
        strengths: ["Clear consent", "Efficient explanation"],
      },
    },
  }),
});
const noopMutation = async () => undefined;
const createVerdictReview = async () => "verdict-review-test";
const joinBlindCampaign = async (args: { readonly displayName: string }) => {
  if (args.displayName === "Owner") {
    throw new Error(
      "You're an editor on this project. You cannot participate in blind evaluation here.",
    );
  }
  return { sessionToken: "opaque-campaign-session" };
};
const joinVerdictReview = async (args: { readonly displayName: string }) => {
  if (args.displayName === "Owner") {
    throw new Error(
      "You're an editor on this project. You cannot participate in blind evaluation here.",
    );
  }
  return { sessionToken: "opaque-verdict-session" };
};
const startSelfReview = async () => ({ sessionToken: "opaque-self-review-session" });
const promoteAcceptedRuns = async () => ({ added: 1, alreadyPresent: 0, excluded: 0 });
const approveTraining = async (args: { readonly campaignId: string }) => {
  if (args.campaignId === "training-excluded") {
    throw new Error(
      "[CONVEX A(trainingApprovals:approveVerdictCampaign)] [Request ID: test] Server Error Uncaught Error: Training approval denied. Exclusions: not strict full-span evidence (1). Import a quality-eligible mogil.harbor-evidence 1.0 run, collect a Strong verdict, then close and approve that review.",
    );
  }
  return { approvalId: "approval-test", eligibleCount: 1, excludedCount: 0 };
};
const createImportProject = async () => ({ orgSlug: "test-org", projectId: "test-project" });
const PAGINATED = {
  results: FIXTURE_STEPS,
  status: "Exhausted" as const,
  isLoading: false,
  loadMore: noop,
};

export function usePaginatedQuery() {
  return PAGINATED;
}

export function useAction(action?: unknown) {
  try {
    const name = getFunctionName(action as never);
    if (name === "comparisonCampaigns:importPairedCsv") return importPairedComparison;
    if (name === "comparisonCampaigns:getCurrentContent") return getComparisonContent;
    if (name === "exports:generateExport") return async () => ({ exportId: "export-1", rowCount: 1, excludedCount: 0, manifest: {} });
    if (name === "exports:downloadExport") return async () => ({ url: "data:application/json,fixture", manifestUrl: "data:application/json,manifest" });
    if (name === "trainingApprovals:approveVerdictCampaign" || name === "trainingApprovals:approveComparisonCampaign") return approveTraining;
  } catch {
    // Keep unrelated component-test actions on the stable body fixture.
  }
  return getBodyFn;
}

export function useMutation(mutation?: unknown) {
  try {
    const name = getFunctionName(mutation as never);
    if (name === "projects:createForImport") return createImportProject;
    if (name === "verdictReviewCampaigns:create") return createVerdictReview;
    if (name === "verdictReviewCampaigns:joinCampaign") return joinVerdictReview;
    if (name === "comparisonCampaigns:joinCampaign") return joinBlindCampaign;
    if (name === "comparisonCampaigns:startSelfReview" || name === "verdictReviewCampaigns:startSelfReview") return startSelfReview;
    if (name === "verdictReviewCampaigns:promoteAcceptedRuns") return promoteAcceptedRuns;
  } catch {
    // Keep unrelated component-test mutations as stable no-ops.
  }
  return noopMutation;
}

// Fixture rows for the blind reviewer's discovery list (listReviewableTraces).
export const FIXTURE_REVIEWABLE = [
  {
    token: "opaque-review-token-1",
    kind: "trace",
    projectName: "Support Router",
    status: "ready",
    stepCount: 12,
    createdAt: 2,
  },
  {
    token: "opaque-review-token-2",
    kind: "trace",
    projectName: "Refund Agent",
    status: "ready",
    stepCount: 3,
    createdAt: 1,
  },
];

// A deliberately over-broad blind payload fixture. Reviewer components must
// ignore the operational usage fields even if a stale backend sends them.
export const FIXTURE_BLIND_MATCHUP = {
  projectName: "Support Router",
  divergenceStepIndex: 1,
  firstSide: "right",
  leftBlindLabel: "B",
  rightBlindLabel: "A",
  comparable: true,
  winner: null,
  reasonTags: [],
};

export const FIXTURE_OWNER_TRACES = [
  {
    _id: "trace-owner-1",
    product: "support",
    harnessName: "pi",
    model: "claude-sonnet",
    status: "ready",
    stepCount: 4,
    createdAt: 2,
  },
  {
    _id: "trace-owner-2",
    product: "support",
    harnessName: "native",
    model: "gpt-4o",
    status: "ready",
    stepCount: 1,
    createdAt: 1,
  },
];

export const FIXTURE_VERDICT_REVIEWS = [
  {
    id: "verdict-open",
    mode: "verdict",
    name: "Open run review",
    status: "open",
    itemCount: 5,
    reviewedRuns: 2,
    reviewers: 1,
    judgments: 2,
    createdAt: 3,
  },
  {
    id: "verdict-closed",
    mode: "verdict",
    name: "Closed run review",
    status: "closed",
    itemCount: 3,
    reviewedRuns: 3,
    reviewers: 2,
    judgments: 6,
    createdAt: 2,
  },
];

export const FIXTURE_OWNER_VERDICT_REVIEW = {
  _id: "verdict-review-test",
  projectId: "test-project",
  name: "Synthetic support review",
  instructions: "Check whether the run resolved the request.",
  status: "closed",
  shareToken: "opaque-share-token",
  itemCount: 1,
  judgmentCount: 1,
  createdAt: 1,
  openedAt: 2,
  closedAt: 3,
  results: {
    judgments: 1,
    reviewers: 1,
    reviewedRuns: 1,
    best: 1,
    acceptable: 0,
    weak: 0,
    disagreementRuns: 0,
  },
  reviewerNames: ["Synthetic reviewer"],
  reviewers: [{ displayName: "Synthetic reviewer", context: "external", judgments: 1 }],
  myReview: null,
  regressionCount: 0,
  runs: [{ traceId: "trace-owner-1", product: "support", harness: "pi", model: "claude-sonnet", judgments: 1 }],
  comments: [],
};

export const FIXTURE_REVIEW_DECK = {
  status: "open",
  reviewerContext: "external",
  complete: false,
  projectName: "Synthetic support quality",
  instructions: "Check whether the run resolved the request.",
  progress: { judged: 0, total: 1 },
};

export const FIXTURE_COMPARISON_REVIEW_DECK = {
  title: "Blind comparison",
  projectName: "Synthetic support quality",
  status: "open",
  reviewerContext: "external",
  progress: { judged: 0, visible: 1, total: 1 },
  batchComplete: false,
  allComplete: false,
  current: {
    position: 0,
    firstLabel: "A",
    secondLabel: "B",
    comparable: true,
    divergenceStepIndex: 1,
    candidateStep: { stepIndex: 1, kind: "message" },
  },
};

export const FIXTURE_COMPARISON_REVIEWS = [
  {
    id: "comparison-closed",
    name: "Candidate comparison",
    status: "closed",
    caseCount: 5,
    judgments: 10,
    createdAt: 1,
  },
];

export const FIXTURE_BLIND_TRACE = {
  _id: "trace_review_1",
  projectName: "Support Router",
  traceId: undefined,
  product: undefined,
  module: undefined,
  environment: undefined,
  status: "ready",
  stepCount: 4,
  privacyClass: "internal",
  model: undefined,
  harnessName: undefined,
  harnessVersion: undefined,
  usage: { totalTokens: 900 },
  hasFinalAnswer: true,
};

// Branch by function name so each query gets the right fixture; anything
// unmapped stays undefined (loading), keeping specs independent.
export function useConvexAuth() {
  return { isAuthenticated: true, isLoading: false };
}

export function useQuery(query: unknown, args?: { readonly sessionToken?: string }) {
  try {
    switch (getFunctionName(query as never)) {
      case "users:viewer":
        return { _id: "anonymous-reviewer", isAnonymous: true };
      case "agentTraceReviewSessions:listMine":
        return FIXTURE_REVIEWABLE;
      case "agentTraces:listTraces":
        return FIXTURE_OWNER_TRACES;
      case "verdictReviewCampaigns:listCampaigns":
        return FIXTURE_VERDICT_REVIEWS;
      case "verdictReviewCampaigns:getOwnerCampaign":
        return FIXTURE_OWNER_VERDICT_REVIEW;
      case "verdictReviewCampaigns:getReview":
        return {
          ...FIXTURE_REVIEW_DECK,
          reviewerContext: args?.sessionToken === "opaque-self-review-session" ? "creator" : "external",
        };
      case "trainingApprovals:getForVerdictCampaign":
      case "trainingApprovals:getForComparisonCampaign":
        return { canApprove: true, approval: null };
      case "comparisonCampaigns:listCampaigns":
        return FIXTURE_COMPARISON_REVIEWS;
      case "comparisonCampaigns:getReview":
        return {
          ...FIXTURE_COMPARISON_REVIEW_DECK,
          reviewerContext: args?.sessionToken === "opaque-self-review-session" ? "creator" : "external",
        };
      case "exports:listExports":
        return [
          { _id: "export-revoked", source: "trajectory", format: "sft", rowCount: 1, excludedCount: 0, manifest: null, createdAt: 2, expired: false, availability: "revoked" },
          { _id: "export-legacy", source: "trajectory", format: "dpo", rowCount: 1, excludedCount: 0, manifest: null, createdAt: 1, expired: false, availability: "legacy_unapproved" },
        ];
      case "ingestTokens:listIngestTokens":
        return [];
      case "agentTraces:getTrace":
      case "agentTraceReviewSessions:getTrace":
        return FIXTURE_BLIND_TRACE;
      case "agentTraceReviewSessions:getMatchup":
        return FIXTURE_BLIND_MATCHUP;
      case "agentTraceReview:myVerdict":
      case "agentTraceReviewSessions:myVerdict":
        return null;
      case "agentTraceReview:listComments":
      case "agentTraceReviewSessions:listComments":
        return [];
    }
  } catch {
    // Not a resolvable function reference — treat as loading.
  }
  return undefined;
}
