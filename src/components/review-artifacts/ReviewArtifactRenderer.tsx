import type { ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ClipboardCheck,
  FileDiff,
  Hourglass,
  Image as ImageIcon,
  Lock,
  RefreshCw,
  Route,
  TerminalSquare,
} from "lucide-react";
import type {
  HarborBlindReviewerEvent,
  HarborBlindReviewerProjection,
} from "@/lib/evals/harborEvidence";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { cn } from "@/lib/utils";

export { reviewArtifactFromUnknown } from "./reviewArtifactModel";

type ArtifactFormat = "plain" | "markdown" | "code" | "json";

type OutcomeStatus = {
  readonly status: string;
  readonly summary?: string;
};

/** Reviewer-safe artifact contract owned by Blind Bench presentation code. */
export type ReviewArtifact =
  | {
      readonly kind: "rich_text";
      readonly id: string;
      readonly title: string;
      readonly body: string;
      readonly format: ArtifactFormat;
      readonly description?: string;
    }
  | {
      readonly kind: "ordered_trace_evidence";
      readonly id: string;
      readonly title: string;
      readonly events: ReadonlyArray<HarborBlindReviewerEvent>;
      readonly description?: string;
    }
  | {
      readonly kind: "verifier_check";
      readonly id: string;
      readonly title: string;
      readonly outcome: OutcomeStatus;
      readonly commandSummary?: string;
      readonly exitCode: number | null;
      readonly timedOut: boolean;
      readonly stdout?: string;
      readonly stderr?: string;
      readonly stdoutTruncated: boolean;
      readonly stderrTruncated: boolean;
    }
  | {
      readonly kind: "file_changes";
      readonly id: string;
      readonly title: string;
      readonly changedFiles: ReadonlyArray<{ readonly path: string; readonly status?: string }>;
      readonly patch?: string;
      readonly patchTruncated: boolean;
    }
  | {
      readonly kind: "objective_outcomes";
      readonly id: string;
      readonly title: string;
      readonly outcomes: {
        readonly process: OutcomeStatus;
        readonly verifier: OutcomeStatus;
        readonly infrastructure: OutcomeStatus;
      };
      readonly integrityStatus: string;
    }
  | {
      readonly kind: "immutable_image";
      readonly id: string;
      readonly title: string;
      readonly src: string;
      readonly alt: string;
      readonly caption?: string;
    }
  | {
      readonly kind: "unsupported";
      readonly id: string;
      readonly title: string;
      readonly reason: string;
    };

/** Explicit reviewer evidence lifecycle states kept distinct from judgments. */
export type EvidenceLifecycleState =
  | { readonly kind: "awaiting_evidence"; readonly reason?: string }
  | { readonly kind: "partially_ingested"; readonly reason?: string; readonly retainedEvidence?: boolean }
  | { readonly kind: "ready_for_review"; readonly reason?: string }
  | { readonly kind: "refreshing"; readonly reason?: string; readonly retainedEvidence: boolean }
  | { readonly kind: "interrupted_incomplete"; readonly reason?: string; readonly retainedEvidence?: boolean }
  | { readonly kind: "insufficient_evidence"; readonly reason?: string; readonly retainedEvidence?: boolean }
  | { readonly kind: "verifier_failure"; readonly reason?: string; readonly retainedEvidence?: boolean }
  | { readonly kind: "verifier_unavailable"; readonly reason?: string; readonly retainedEvidence?: boolean }
  | { readonly kind: "task_failure"; readonly reason?: string; readonly retainedEvidence?: boolean }
  | { readonly kind: "reviewer_disagreement"; readonly reason?: string; readonly retainedEvidence?: boolean }
  | { readonly kind: "archived_closed"; readonly reason?: string };

type ArtifactByKind<K extends ReviewArtifact["kind"]> = Extract<ReviewArtifact, { readonly kind: K }>;
type ArtifactRendererRegistry = {
  readonly [K in ReviewArtifact["kind"]]: (artifact: ArtifactByKind<K>) => ReactNode;
};

const MAX_COPY_TEXT = 256_000;
const PRODUCT_IMMUTABLE_IMAGE_SRC = /^\/api\/review-artifacts\/immutable\/[a-f0-9]{64}\.(?:png|jpe?g|webp|gif)$/;
const GENERIC_IMAGE_ALT = "Reviewer-safe image artifact";

function boundedCopyText(value: string): string {
  return value.length > MAX_COPY_TEXT ? value.slice(0, MAX_COPY_TEXT) : value;
}

function stringifyJson(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function humanize(value: string): string {
  const spaced = value.replace(/[_-]+/g, " ").trim();
  if (!spaced) return "evidence";
  return spaced;
}

function artifactShell(artifact: ReviewArtifact, children: ReactNode, icon: ReactNode, description?: string) {
  return (
    <Card aria-label={`${artifact.title} artifact`}>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle role="heading" aria-level={3} className="flex items-center gap-2 text-base">
            {icon}
            {artifact.title}
          </CardTitle>
          {description && <p className="mt-1 text-xs text-muted-foreground">{description}</p>}
        </div>
        {artifact.kind !== "unsupported" && artifact.kind !== "immutable_image" && (
          <CopyButton text={artifactText(artifact)} label="Copy visible text" />
        )}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function stripRawHtml(value: string): string {
  return value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<([A-Za-z][\w:-]*)\b[^>]*>[\s\S]*?<\/\1>/g, "")
    .replace(/<\/?[A-Za-z][^>\n]*>/g, "");
}

function findMarkdownBracketEnd(value: string, openBracketIndex: number): number {
  let depth = 0;
  for (let index = openBracketIndex; index < value.length; index += 1) {
    const current = value[index];
    if (current === "\\") {
      index += 1;
      continue;
    }
    if (current === "\n") return -1;
    if (current === "[") depth += 1;
    if (current === "]") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function findMarkdownDestinationEnd(value: string, openParenIndex: number): number {
  let depth = 0;
  for (let index = openParenIndex; index < value.length; index += 1) {
    const current = value[index];
    if (current === "\\") {
      index += 1;
      continue;
    }
    if (current === "\n") return index;
    if (current === "(") depth += 1;
    if (current === ")") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return value.length;
}

function findMalformedReferenceEnd(value: string, openBracketIndex: number): number {
  for (let index = openBracketIndex; index < value.length; index += 1) {
    if (value[index] === "\n") return index;
    if (value[index] === "]") return index + 1;
  }
  return value.length;
}

function replaceMarkdownImages(value: string): string {
  let output = "";
  let index = 0;
  while (index < value.length) {
    if (value[index] !== "!" || value[index + 1] !== "[") {
      output += value[index] ?? "";
      index += 1;
      continue;
    }

    const altEnd = findMarkdownBracketEnd(value, index + 1);
    if (altEnd === -1) {
      output += "[Image omitted]";
      index = findMalformedReferenceEnd(value, index + 2);
      continue;
    }

    const next = value[altEnd + 1];
    if (next === "(") {
      output += "[Image omitted]";
      index = findMarkdownDestinationEnd(value, altEnd + 1);
      continue;
    }
    if (next === "[") {
      output += "[Image omitted]";
      index = findMalformedReferenceEnd(value, altEnd + 1);
      continue;
    }

    output += "[Image omitted]";
    index = altEnd + 1;
  }
  return output;
}

function sanitizeMarkdownSource(value: string): string {
  return replaceMarkdownImages(stripRawHtml(value))
    .replace(/^\s*\[[^\]\n]+\]:\s*\S+.*$/gm, "")
    .replace(/\[([^\]\n]+)\]\([^\n)]*\)/g, "$1")
    .replace(/\[([^\]\n]+)\]\[[^\]\n]*\]/g, "$1")
    .replace(/\b(?:https?|ftp):\/\/[^\s<>)]+/gi, "[link omitted]")
    .replace(/\b(?:javascript|data|file|blob):[^\s<>)]+/gi, "[link omitted]");
}

function markdownVisibleText(value: string): string {
  return sanitizeMarkdownSource(value)
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`~]+/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function SafeMarkdown({ source }: { readonly source: string }) {
  const sanitizedSource = sanitizeMarkdownSource(source);
  return (
    <div className="space-y-3 text-sm leading-7 [overflow-wrap:anywhere] [&_blockquote]:border-s-2 [&_blockquote]:border-border [&_blockquote]:ps-4 [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:my-1 [&_ol]:list-decimal [&_ol]:ps-5 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_td]:border [&_td]:p-2 [&_th]:border [&_th]:bg-muted [&_th]:p-2 [&_ul]:list-disc [&_ul]:ps-5">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ children }) => <span>{children}</span>,
          img: () => <span className="text-muted-foreground">[Image omitted]</span>,
        }}
      >
        {sanitizedSource}
      </Markdown>
    </div>
  );
}

function ArtifactBody({ value, format }: { readonly value: string; readonly format: ArtifactFormat }) {
  if (format === "markdown") return <SafeMarkdown source={value} />;
  if (format === "json" || format === "code") {
    return (
      <pre className="whitespace-pre-wrap rounded-md bg-muted/50 p-3 font-mono text-xs [overflow-wrap:anywhere]" style={{ maxHeight: "32rem", overflowY: "auto", overflowX: "auto" }}>
        <code>{value}</code>
      </pre>
    );
  }
  return (
    <pre className="whitespace-pre-wrap rounded-md bg-muted/50 p-3 font-sans text-sm leading-6 [overflow-wrap:anywhere]" style={{ maxHeight: "32rem", overflowY: "auto", overflowX: "auto" }}>
      {value}
    </pre>
  );
}

function eventDetail(event: HarborBlindReviewerEvent): string {
  if (event.arguments !== undefined) return stringifyJson(event.arguments);
  if (event.result !== undefined) return stringifyJson(event.result);
  if (event.error !== undefined) return event.error;
  if (event.status !== undefined) return event.status;
  if (event.content !== undefined) return event.content;
  if (event.reason !== undefined) return event.reason;
  return "";
}

function renderRichText(artifact: ArtifactByKind<"rich_text">) {
  return artifactShell(
    artifact,
    <ArtifactBody value={artifact.body} format={artifact.format} />,
    <ClipboardCheck aria-hidden="true" className="h-4 w-4 text-primary" />,
    artifact.description,
  );
}

function renderOrderedTraceEvidence(artifact: ArtifactByKind<"ordered_trace_evidence">) {
  return artifactShell(
    artifact,
    <ol className="space-y-2">
      {artifact.events.map((event) => {
        const detail = eventDetail(event);
        const toolEvent = event.kind === "tool_call" || event.kind === "tool_result" || event.kind === "tool_error";
        return (
          <li key={event.sequence} className="rounded-lg border bg-card px-3 py-2">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-mono text-xs text-muted-foreground">{event.sequence}</span>
              <span className="font-medium">{humanize(event.kind)}</span>
              {event.role && <Badge variant="outline" className="text-[10px]">{event.role}</Badge>}
              {event.toolName && <span className="font-mono text-xs text-muted-foreground">{event.toolName}</span>}
              {event.callId && <span className="ml-auto font-mono text-xs text-muted-foreground">{event.callId}</span>}
            </div>
            {toolEvent && detail ? (
              <details className="mt-1">
                <summary className="cursor-pointer text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">Show sanitized detail</summary>
                <ArtifactBody value={detail} format="json" />
              </details>
            ) : detail ? (
              <p className="mt-1 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{detail}</p>
            ) : null}
          </li>
        );
      })}
    </ol>,
    <Route aria-hidden="true" className="h-4 w-4 text-primary" />,
    artifact.description,
  );
}

function renderVerifierCheck(artifact: ArtifactByKind<"verifier_check">) {
  const passed = artifact.outcome.status === "passed" && artifact.exitCode === 0 && !artifact.timedOut;
  const unavailable = artifact.outcome.status === "not_run";
  const logText = [artifact.stdout, artifact.stderr].filter((item): item is string => item !== undefined && item.length > 0).join("\n");
  return artifactShell(
    artifact,
    <div className="space-y-3 text-sm">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatusBlock title="Verifier" value={unavailable ? "not run" : artifact.outcome.status} detail={artifact.outcome.summary} tone={passed ? "ok" : unavailable ? "neutral" : "warn"} />
        <StatusBlock title="Exit" value={artifact.timedOut ? "Timed out" : artifact.exitCode === null ? "Not reported" : String(artifact.exitCode)} tone={passed ? "ok" : unavailable ? "neutral" : "warn"} />
        <StatusBlock title="Log retention" value={logText ? "Retained" : "Not provided"} detail={artifact.stdoutTruncated || artifact.stderrTruncated ? "Preview truncated" : undefined} />
      </div>
      {artifact.commandSummary && <p className="font-medium">{artifact.commandSummary}</p>}
      {logText ? (
        <details>
          <summary className="cursor-pointer text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">Show sanitized log summary{artifact.stdoutTruncated || artifact.stderrTruncated ? " (preview truncated)" : ""}</summary>
          <ArtifactBody value={logText} format="code" />
        </details>
      ) : <p className="text-sm text-muted-foreground">The upload did not include verifier evidence.</p>}
    </div>,
    <TerminalSquare aria-hidden="true" className="h-4 w-4 text-primary" />,
  );
}

function renderFileChanges(artifact: ArtifactByKind<"file_changes">) {
  return artifactShell(
    artifact,
    <div className="space-y-3">
      {artifact.changedFiles.length > 0 ? (
        <ul className="space-y-1 font-mono text-xs">
          {artifact.changedFiles.map((file, index) => <li key={`${index}-${file.path}`}>{file.status ? `${file.status} · ` : ""}{file.path}</li>)}
        </ul>
      ) : <p className="text-sm text-muted-foreground">The upload did not include a changed-files manifest.</p>}
      {artifact.patch ? (
        <details>
          <summary className="cursor-pointer text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">Show bounded patch{artifact.patchTruncated ? " (preview truncated; integrity hash covers the full artifact)" : ""}</summary>
          <ArtifactBody value={artifact.patch} format="code" />
        </details>
      ) : null}
    </div>,
    <FileDiff aria-hidden="true" className="h-4 w-4 text-primary" />,
  );
}

function renderObjectiveOutcomes(artifact: ArtifactByKind<"objective_outcomes">) {
  return artifactShell(
    artifact,
    <div className="grid gap-3 text-sm sm:grid-cols-4">
      <StatusBlock title="Process" value={artifact.outcomes.process.status} detail={artifact.outcomes.process.summary} />
      <StatusBlock title="Verifier" value={artifact.outcomes.verifier.status} detail={artifact.outcomes.verifier.summary} />
      <StatusBlock title="Infrastructure" value={artifact.outcomes.infrastructure.status} detail={artifact.outcomes.infrastructure.summary} />
      <StatusBlock title="Evidence integrity" value={artifact.integrityStatus} />
    </div>,
    <CheckCircle2 aria-hidden="true" className="h-4 w-4 text-primary" />,
  );
}

function renderImmutableImage(artifact: ArtifactByKind<"immutable_image">) {
  if (!PRODUCT_IMMUTABLE_IMAGE_SRC.test(artifact.src)) {
    return renderUnsupported({
      kind: "unsupported",
      id: `${artifact.id}-unsupported`,
      title: "Unsupported evidence",
      reason: "Unsupported image source",
    });
  }
  return artifactShell(
    artifact,
    <figure className="space-y-2">
      <img src={artifact.src} alt={GENERIC_IMAGE_ALT} className="max-h-[32rem] rounded-lg border object-contain" />
      <figcaption className="text-xs text-muted-foreground">Image evidence retained by Blind Bench.</figcaption>
    </figure>,
    <ImageIcon aria-hidden="true" className="h-4 w-4 text-primary" />,
  );
}

function renderUnsupported(artifact: ArtifactByKind<"unsupported">) {
  return artifactShell(
    artifact,
    <div className="rounded-lg border border-dashed bg-muted/30 p-3 text-sm text-muted-foreground" role="note">
      <p className="font-medium text-foreground">This evidence type is not supported yet.</p>
      <p className="mt-1">Ask the workspace owner to re-import with a supported Blind Bench artifact contract. Raw payload data was withheld.</p>
    </div>,
    <AlertTriangle aria-hidden="true" className="h-4 w-4 text-amber-600" />,
    artifact.reason,
  );
}

const REVIEW_ARTIFACT_RENDERERS = {
  rich_text: renderRichText,
  ordered_trace_evidence: renderOrderedTraceEvidence,
  verifier_check: renderVerifierCheck,
  file_changes: renderFileChanges,
  objective_outcomes: renderObjectiveOutcomes,
  immutable_image: renderImmutableImage,
  unsupported: renderUnsupported,
} satisfies ArtifactRendererRegistry;

function artifactText(artifact: ReviewArtifact): string {
  switch (artifact.kind) {
    case "rich_text":
      return boundedCopyText(artifact.format === "markdown" ? markdownVisibleText(artifact.body) : artifact.body);
    case "ordered_trace_evidence":
      return boundedCopyText(artifact.events.map((event) => [event.sequence, humanize(event.kind), event.toolName, event.callId, event.content ?? event.reason].filter(Boolean).join(" · ")).join("\n"));
    case "verifier_check":
      return boundedCopyText([artifact.outcome.status, artifact.commandSummary, artifact.exitCode === null ? "Exit not reported" : `Exit ${artifact.exitCode}`, artifact.timedOut ? "Timed out" : undefined, artifact.stdout, artifact.stderr].filter(Boolean).join("\n"));
    case "file_changes":
      return boundedCopyText([...artifact.changedFiles.map((file) => `${file.status ? `${file.status} · ` : ""}${file.path}`), artifact.patch].filter(Boolean).join("\n"));
    case "objective_outcomes":
      return boundedCopyText([
        `Process: ${artifact.outcomes.process.status}`,
        `Verifier: ${artifact.outcomes.verifier.status}`,
        `Infrastructure: ${artifact.outcomes.infrastructure.status}`,
        `Evidence integrity: ${artifact.integrityStatus}`,
      ].join("\n"));
    case "immutable_image":
      return GENERIC_IMAGE_ALT;
    case "unsupported":
      return "Unsupported evidence type. Raw payload withheld.";
    default:
      return assertNever(artifact);
  }
}

function assertNever(_value: never): never {
  throw new Error("Unhandled review artifact kind");
}

/** Render one artifact through the closed product-owned registry. */
export function ReviewArtifactRenderer({ artifact }: { readonly artifact: ReviewArtifact }) {
  switch (artifact.kind) {
    case "rich_text":
      return REVIEW_ARTIFACT_RENDERERS.rich_text(artifact);
    case "ordered_trace_evidence":
      return REVIEW_ARTIFACT_RENDERERS.ordered_trace_evidence(artifact);
    case "verifier_check":
      return REVIEW_ARTIFACT_RENDERERS.verifier_check(artifact);
    case "file_changes":
      return REVIEW_ARTIFACT_RENDERERS.file_changes(artifact);
    case "objective_outcomes":
      return REVIEW_ARTIFACT_RENDERERS.objective_outcomes(artifact);
    case "immutable_image":
      return REVIEW_ARTIFACT_RENDERERS.immutable_image(artifact);
    case "unsupported":
      return REVIEW_ARTIFACT_RENDERERS.unsupported(artifact);
    default:
      return assertNever(artifact);
  }
}

/** Render a reviewer-safe sequence of artifacts with shared spacing policy. */
export function ReviewArtifactList({ artifacts }: { readonly artifacts: ReadonlyArray<ReviewArtifact> }) {
  if (artifacts.length === 0) {
    return (
      <Card className="border-dashed">
        <CardContent className="pt-6 text-sm text-muted-foreground">Evidence is still being prepared. Refresh shortly, or ask the owner to re-import the run.</CardContent>
      </Card>
    );
  }
  return <div className="space-y-6">{artifacts.map((artifact, index) => <ReviewArtifactRenderer key={`${artifact.id}-${index}`} artifact={artifact} />)}</div>;
}

/** Project a retained Harbor reviewer record into typed product-owned artifacts. */
export function harborProjectionToReviewArtifacts(evidence: HarborBlindReviewerProjection): ReadonlyArray<ReviewArtifact> {
  return [
    {
      kind: "rich_text",
      id: "task",
      title: "Task",
      body: evidence.taskPrompt,
      format: "plain",
      description: "Reviewer-safe task brief supplied by the producer.",
    },
    {
      kind: "ordered_trace_evidence",
      id: "ordered-evidence",
      title: "Ordered evidence",
      events: evidence.events,
      description: "Process and behavior evidence in producer order.",
    },
    {
      kind: "rich_text",
      id: "final-output",
      title: "Final output",
      body: evidence.finalOutput,
      format: "plain",
    },
    {
      kind: "objective_outcomes",
      id: "objective-outcomes",
      title: "Objective outcomes",
      outcomes: evidence.outcomes,
      integrityStatus: evidence.integrity.status,
    },
    verifierArtifact(evidence),
    {
      kind: "file_changes",
      id: "file-changes",
      title: "Workspace changes",
      changedFiles: evidence.changedFiles,
      patch: evidence.patch,
      patchTruncated: evidence.patchTruncated,
    },
  ];
}

function verifierArtifact(evidence: HarborBlindReviewerProjection): ReviewArtifact {
  const verifier = evidence.verifierEvidence;
  return {
    kind: "verifier_check",
    id: "verifier-check",
    title: "Verifier output",
    outcome: evidence.outcomes.verifier,
    commandSummary: verifier?.commandSummary,
    exitCode: verifier?.exitCode ?? null,
    timedOut: verifier?.timedOut ?? false,
    stdout: verifier?.stdout,
    stderr: verifier?.stderr,
    stdoutTruncated: verifier?.stdoutTruncated ?? false,
    stderrTruncated: verifier?.stderrTruncated ?? false,
  };
}

/** Derive display lifecycle from a retained reviewer-safe Harbor projection. */
export function lifecycleStateFromHarborProjection(evidence: HarborBlindReviewerProjection): EvidenceLifecycleState {
  if (evidence.outcomes.verifier.status === "not_run") {
    return withOptionalReason({ kind: "verifier_unavailable", retainedEvidence: true }, evidence.outcomes.verifier.summary ?? evidence.evidenceWarning);
  }
  if (evidence.outcomes.verifier.status === "failed") {
    return withOptionalReason({ kind: "verifier_failure", retainedEvidence: true }, evidence.outcomes.verifier.summary ?? evidence.evidenceWarning);
  }
  if (evidence.outcomes.process.status === "failed") {
    return withOptionalReason({ kind: "task_failure", retainedEvidence: true }, evidence.outcomes.process.summary ?? evidence.evidenceWarning);
  }
  if (evidence.termination.status === "failed" || /interrupt|incomplete|timeout/i.test(evidence.termination.reason)) {
    return { kind: "interrupted_incomplete", reason: evidence.termination.reason, retainedEvidence: true };
  }
  if (evidence.runQualification === "insufficient" || evidence.evidenceCompleteness === "insufficient") {
    return withOptionalReason({ kind: "insufficient_evidence", retainedEvidence: true }, evidence.evidenceWarning);
  }
  if (evidence.runQualification === "fixture_only") {
    return withOptionalReason({ kind: "insufficient_evidence", retainedEvidence: true }, evidence.evidenceWarning);
  }
  return { kind: "ready_for_review", reason: "Retained evidence is ready for human judgment." };
}

function withOptionalReason<T extends EvidenceLifecycleState>(state: T, reason: string | undefined): T {
  if (reason === undefined) return state;
  return { ...state, reason };
}

function lifecycleCopy(state: EvidenceLifecycleState): {
  readonly title: string;
  readonly icon: typeof CheckCircle2;
  readonly tone: "default" | "warning" | "muted";
  readonly transport: string;
  readonly evidence: string;
  readonly objective: string;
  readonly judgment: string;
} {
  switch (state.kind) {
    case "awaiting_evidence":
      return { title: "Awaiting evidence", icon: Hourglass, tone: "muted", transport: "Waiting for ingest", evidence: "Not retained yet", objective: "Not evaluated", judgment: "Not ready" };
    case "partially_ingested":
      return { title: "Partially ingested", icon: AlertTriangle, tone: "warning", transport: "Incomplete ingest", evidence: "Partial evidence retained", objective: "Not complete", judgment: "Qualitative only" };
    case "ready_for_review":
      return { title: "Ready for review", icon: CheckCircle2, tone: "default", transport: "Ingest complete", evidence: "Complete", objective: "Available", judgment: "Ready" };
    case "refreshing":
      return { title: "Refreshing evidence", icon: RefreshCw, tone: "muted", transport: "Revalidating", evidence: "Prior safe evidence retained", objective: "Prior result retained", judgment: "Use caution" };
    case "interrupted_incomplete":
      return { title: "Interrupted execution", icon: AlertTriangle, tone: "warning", transport: "Execution incomplete", evidence: "Partial evidence retained", objective: "Incomplete", judgment: "Qualitative only" };
    case "insufficient_evidence":
      return { title: "Insufficient evidence", icon: AlertTriangle, tone: "warning", transport: "Ingest complete", evidence: state.retainedEvidence ? "Prior safe evidence retained" : "Insufficient", objective: "Not enough retained evidence", judgment: "Qualitative only" };
    case "verifier_failure":
      return { title: "Verifier failed", icon: AlertTriangle, tone: "warning", transport: "Ingest complete", evidence: state.retainedEvidence ? "Prior safe evidence retained" : "Retained", objective: "Verifier failed", judgment: "Review verifier separately" };
    case "verifier_unavailable":
      return { title: "Verifier unavailable", icon: Hourglass, tone: "muted", transport: "Ingest complete", evidence: state.retainedEvidence ? "Prior safe evidence retained" : "Retained", objective: "Verifier not run", judgment: "Qualitative only" };
    case "task_failure":
      return { title: "Task failed", icon: AlertTriangle, tone: "warning", transport: "Ingest complete", evidence: state.retainedEvidence ? "Prior safe evidence retained" : "Retained", objective: "Task failure", judgment: "Judge failure cause" };
    case "reviewer_disagreement":
      return { title: "Reviewer disagreement", icon: AlertTriangle, tone: "warning", transport: "Ingest complete", evidence: state.retainedEvidence ? "Prior safe evidence retained" : "Retained", objective: "Available", judgment: "Needs resolution" };
    case "archived_closed":
      return { title: "Review closed", icon: Archive, tone: "muted", transport: "Closed", evidence: "Retained", objective: "Frozen", judgment: "Archived" };
    default:
      return assertNever(state);
  }
}

/** Render transport, evidence, objective outcome, and judgment readiness separately. */
export function EvidenceLifecycleStatus({ state }: { readonly state: EvidenceLifecycleState }) {
  const copy = lifecycleCopy(state);
  const Icon = copy.icon;
  return (
    <Card className={cn(
      copy.tone === "warning" && "border-amber-500/40 bg-amber-500/5",
      copy.tone === "muted" && "border-dashed bg-muted/20",
    )}>
      <CardHeader>
        <CardTitle role="heading" aria-level={3} className="flex items-center gap-2 text-base">
          <Icon aria-hidden="true" className={cn("h-4 w-4", copy.tone === "warning" ? "text-amber-600" : "text-primary")} />
          {copy.title}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-2 text-sm sm:grid-cols-4">
          <StatusBlock title="Transport" value={copy.transport} />
          <StatusBlock title="Evidence completeness" value={copy.evidence} />
          <StatusBlock title="Objective outcome" value={copy.objective} />
          <StatusBlock title="Human judgment readiness" value={copy.judgment} />
        </div>
        {state.reason && <p className="text-sm text-muted-foreground"><Lock aria-hidden="true" className="mr-1 inline h-3 w-3" />{state.reason}</p>}
      </CardContent>
    </Card>
  );
}

function StatusBlock({ title, value, detail, tone = "neutral" }: { readonly title: string; readonly value: string; readonly detail?: string; readonly tone?: "neutral" | "ok" | "warn" }) {
  return (
    <div className="rounded-md border bg-background/70 p-3">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</p>
      <p className={cn("mt-1 font-medium", tone === "ok" && "text-primary", tone === "warn" && "text-amber-700 dark:text-amber-300")}>{value}</p>
      {detail && <p className="mt-1 text-xs text-muted-foreground">{detail}</p>}
    </div>
  );
}
