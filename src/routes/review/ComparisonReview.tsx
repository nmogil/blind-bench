import { useEffect, useState } from "react";
import { useAuthActions } from "@convex-dev/auth/react";
import { useAction, useConvexAuth, useMutation, useQuery } from "convex/react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, Check, EyeOff, MessageSquarePlus } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { friendlyError } from "@/lib/errors";
import { FormatAwareComparison } from "./FormatAwareComparison";
import {
  comparisonChoiceForKey,
  type VisibleComparisonChoice,
} from "@/lib/evals/comparisonControls";

type VisibleChoice = VisibleComparisonChoice;
type SessionToken = string;

export function ComparisonReview() {
  const { shareToken = "" } = useParams<{ shareToken: string }>();
  const { isAuthenticated, isLoading } = useConvexAuth();
  const { signIn } = useAuthActions();
  const [name, setName] = useState("");
  const [started, setStarted] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const previous = document.title;
    document.title = "Evaluation";
    return () => { document.title = previous; };
  }, []);

  async function begin(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    setError("");
    try {
      if (!isAuthenticated) await signIn("anonymous");
      setStarted(true);
    } catch (cause: unknown) {
      setError(friendlyError(cause, "Could not start this review."));
    }
  }

  if (isLoading) return <ReviewShell><p className="text-sm text-muted-foreground">Preparing blind review…</p></ReviewShell>;
  if (started && isAuthenticated) return <JoinedReview shareToken={shareToken} reviewerName={name.trim()} />;

  return <ReviewShell>
    <div className="mx-auto max-w-md text-center">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary"><EyeOff className="h-6 w-6" /></div>
      <h1 className="mt-5 text-2xl font-semibold tracking-tight">Blind comparison</h1>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">Review five paired attempts without seeing which model or system produced them. Your name is shown only to the workspace owner.</p>
      <form onSubmit={begin} className="mt-6 space-y-3 text-left">
        <label htmlFor="reviewer-name" className="text-sm font-medium">Your display name</label>
        <Input id="reviewer-name" autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Dan" maxLength={80} />
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <Button className="w-full" type="submit" disabled={!name.trim()}>Start five reviews</Button>
      </form>
      <p className="mt-4 text-xs text-muted-foreground">No Blind Bench account required. This link does not grant project access.</p>
    </div>
  </ReviewShell>;
}

function JoinedReview({ shareToken, reviewerName }: { shareToken: string; reviewerName: string }) {
  const join = useMutation(api.comparisonCampaigns.joinCampaign);
  const [token, setToken] = useState<SessionToken | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    void join({ shareToken, displayName: reviewerName }).then((result) => {
      if (!cancelled) setToken(result.sessionToken);
    }).catch((cause: unknown) => {
      if (!cancelled) setError(friendlyError(cause, "This review link could not be opened."));
    });
    return () => { cancelled = true; };
  }, [join, reviewerName, shareToken]);

  if (error) return <ReviewShell><p className="text-sm text-destructive" role="alert">{error}</p></ReviewShell>;
  if (!token) return <ReviewShell><p className="text-sm text-muted-foreground">Opening review…</p></ReviewShell>;
  return <ReviewDeck token={token} />;
}

/** Authenticated project-member entry that keeps the owner shell out of memory. */
export function ComparisonSelfReview() {
  const { sessionToken = "" } = useParams<{ sessionToken: string }>();
  return <ReviewDeck token={sessionToken} restrictedSurface />;
}

function ReviewDeck({ token, restrictedSurface = false }: { token: SessionToken; restrictedSurface?: boolean }) {
  const review = useQuery(api.comparisonCampaigns.getReview, { sessionToken: token });
  const getContent = useAction(api.comparisonCampaigns.getCurrentContent);
  const submit = useMutation(api.comparisonCampaigns.submitChoice);
  const addFive = useMutation(api.comparisonCampaigns.extendBatch);
  const addComment = useMutation(api.comparisonCampaigns.addCurrentComment);
  const reduceMotion = useReducedMotion();
  const [content, setContent] = useState<{ context: string; firstCandidate: string; secondCandidate: string } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (review?.projectName) document.title = `Evaluation — ${review.projectName}`;
  }, [review?.projectName]);

  const position = review?.current?.position;
  const reviewStatus = review?.status;
  const showProjectMemberDisclosure = review === undefined
    ? restrictedSurface
    : review.reviewerContext !== "external";
  useEffect(() => {
    if (position === undefined || reviewStatus !== "open") { setContent(null); return; }
    let cancelled = false;
    setContent(null);
    void getContent({ sessionToken: token }).then((next) => { if (!cancelled) setContent(next); }).catch((cause: unknown) => { if (!cancelled) setError(friendlyError(cause, "Could not load this comparison.")); });
    return () => { cancelled = true; };
  }, [getContent, position, reviewStatus, token]);

  async function choose(choice: VisibleChoice) {
    if (busy || !review?.current) return;
    setBusy(true); setError("");
    try {
      await submit({ sessionToken: token, position: review.current.position, choice, note: note.trim() || undefined });
      setNote("");
    } catch (cause: unknown) { setError(friendlyError(cause, "Could not save this judgment.")); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      const target = event.target;
      if (
        event.metaKey
        || event.ctrlKey
        || event.altKey
        || (target instanceof HTMLElement && (
          target.isContentEditable
          || ["A", "BUTTON", "INPUT", "SELECT", "SUMMARY", "TEXTAREA"].includes(target.tagName)
        ))
        || window.getSelection()?.toString()
      ) return;
      const choice = comparisonChoiceForKey(event.key);
      if (choice) { event.preventDefault(); void choose(choice); }
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });

  if (review === undefined) return <ReviewShell restrictedSurface={showProjectMemberDisclosure}><p className="text-sm text-muted-foreground">Loading comparison…</p></ReviewShell>;
  if (review.status === "closed") return <ReviewShell restrictedSurface={showProjectMemberDisclosure}><div className="mx-auto max-w-md text-center"><LockNotice /></div></ReviewShell>;
  if (review.batchComplete) return <ReviewShell restrictedSurface={showProjectMemberDisclosure}>
    <div className="mx-auto max-w-md text-center"><div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary"><Check className="h-6 w-6" /></div><h1 className="mt-4 text-2xl font-semibold">Batch complete</h1><p className="mt-2 text-sm text-muted-foreground">You reviewed {review.progress.judged} of {review.progress.total} cases in this campaign.</p>{!review.allComplete && <Button className="mt-6" onClick={() => void addFive({ sessionToken: token })}>Review 5 more</Button>}</div>
  </ReviewShell>;

  const current = review.current;
  if (!current || !content) return <ReviewShell restrictedSurface={showProjectMemberDisclosure}><p className="text-sm text-muted-foreground">Loading next pair…</p></ReviewShell>;
  const commentTarget = (attempt: "first" | "second") => ({
    sessionToken: token,
    position: current.position,
    attempt,
    target: current.candidateStep.kind === "tool_call"
      ? { kind: "tool_call" as const, stepIndex: current.candidateStep.stepIndex }
      : { kind: "step" as const, stepIndex: current.candidateStep.stepIndex },
  });

  return <ReviewShell wide restrictedSurface={showProjectMemberDisclosure}>
    <header className="mb-4 flex items-center justify-between gap-4"><div><p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{review.title}</p><h1 className="text-lg font-semibold">Which attempt is better?</h1></div><div className="text-right text-xs text-muted-foreground"><div>{review.progress.judged + 1} / {review.progress.visible}</div><div className="mt-1 h-1.5 w-24 overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary" style={{ width: `${(review.progress.judged / review.progress.visible) * 100}%` }} /></div></div></header>
    {content.context && <section className="mb-4 max-h-48 overflow-auto rounded-xl border bg-muted/30 p-4"><p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Shared context</p><pre className="whitespace-pre-wrap font-sans text-sm leading-6">{content.context}</pre></section>}
    <AnimatePresence mode="wait">
      <motion.div key={current.position} initial={reduceMotion ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={reduceMotion ? undefined : { opacity: 0, scale: 0.98 }}>
        <FormatAwareComparison
          firstLabel="Attempt 1"
          firstContent={content.firstCandidate}
          secondLabel="Attempt 2"
          secondContent={content.secondCandidate}
        />
      </motion.div>
    </AnimatePresence>
    <div className="mt-3 grid gap-3 md:grid-cols-2">
      <AttemptComment label="Attempt 1" disabled={busy} onComment={(comment) => addComment({ ...commentTarget("first"), comment, label: "thought" })} />
      <AttemptComment label="Attempt 2" disabled={busy} onComment={(comment) => addComment({ ...commentTarget("second"), comment, label: "thought" })} />
    </div>
    {error && <p className="mt-3 text-sm text-destructive" role="alert">{error}</p>}
    <section className="sticky bottom-0 z-20 -mx-4 mt-4 rounded-t-xl border bg-background/95 p-3 shadow-lg backdrop-blur sm:bottom-4 sm:mx-0 sm:rounded-xl" aria-label="Choose the better attempt">
      <details>
        <summary className="min-h-9 cursor-pointer text-xs font-medium text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">Add decision note <span className="font-normal">(optional)</span></summary>
        <label htmlFor="comparison-note" className="sr-only">Decision note</label>
        <Textarea id="comparison-note" className="mt-1 min-h-20 resize-y" value={note} onChange={(event) => setNote(event.target.value)} placeholder="What made one attempt better?" maxLength={2_000} />
      </details>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
        <Button className="whitespace-nowrap" variant="outline" aria-label="Choose Attempt 1" onClick={() => void choose("first")} disabled={busy}>Attempt 1 <ArrowLeft className="h-3.5 w-3.5" /></Button>
        <Button className="whitespace-nowrap" variant="outline" aria-label="Choose Attempt 2" onClick={() => void choose("second")} disabled={busy}>Attempt 2 <ArrowRight className="h-3.5 w-3.5" /></Button>
        <Button className="whitespace-nowrap" variant="outline" onClick={() => void choose("same")} disabled={busy}>Same <kbd className="ms-1 text-[10px]">=</kbd></Button>
        <Button className="whitespace-nowrap" variant="outline" onClick={() => void choose("neither")} disabled={busy}>Neither <kbd className="ms-1 text-[10px]">N</kbd></Button>
        <Button className="col-span-2 whitespace-nowrap sm:col-span-1" variant="outline" onClick={() => void choose("cannot_judge")} disabled={busy}>Cannot judge <kbd className="ms-1 text-[10px]">S</kbd></Button>
      </div>
      <p className="mt-2 text-center text-[11px] text-muted-foreground"><ArrowLeft className="inline h-3 w-3" /> / <ArrowRight className="inline h-3 w-3" /> choose an attempt when focus is outside the review content</p>
    </section>
  </ReviewShell>;
}

function AttemptComment({ label, disabled, onComment }: { label: string; disabled: boolean; onComment: (comment: string) => Promise<unknown> }) {
  const [commenting, setCommenting] = useState(false);
  const [comment, setComment] = useState("");
  const [commentError, setCommentError] = useState("");
  const [saving, setSaving] = useState(false);

  async function saveComment() {
    if (!comment.trim() || saving) return;
    setSaving(true);
    setCommentError("");
    try {
      await onComment(comment.trim());
      setComment("");
      setCommenting(false);
    } catch (cause: unknown) {
      setCommentError(friendlyError(cause, `Could not save the comment on ${label}.`));
    } finally {
      setSaving(false);
    }
  }

  return <article className="rounded-xl border bg-background p-3">{commenting ? <><label htmlFor={`comment-${label}`} className="text-xs font-medium">Comment on {label}</label><div className="mt-2 flex flex-col gap-2 sm:flex-row"><Input id={`comment-${label}`} autoFocus value={comment} onChange={(event) => setComment(event.target.value)} placeholder="What should the owner notice?" maxLength={2_000} /><div className="flex gap-2"><Button className="min-h-11" variant="outline" disabled={saving || !comment.trim()} onClick={() => void saveComment()}>Save comment</Button><Button className="min-h-11" variant="ghost" disabled={saving} onClick={() => { setCommenting(false); setCommentError(""); }}>Cancel</Button></div></div>{commentError && <p className="mt-2 text-xs text-destructive" role="alert">{commentError}</p>}</> : <button type="button" disabled={disabled} onClick={() => setCommenting(true)} className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-md px-2 text-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"><MessageSquarePlus className="h-4 w-4" /> Comment on {label}</button>}</article>;
}

function LockNotice() {
  return <><div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-muted text-muted-foreground"><Check className="h-6 w-6" /></div><h1 className="mt-4 text-2xl font-semibold">Review closed</h1><p className="mt-2 text-sm text-muted-foreground">The workspace owner has closed this comparison. Your saved judgments are preserved.</p></>;
}

function ReviewShell({ children, wide = false, restrictedSurface = false }: { children: React.ReactNode; wide?: boolean; restrictedSurface?: boolean }) {
  return <main className="min-h-screen bg-muted/20 p-4 sm:p-8"><div className={`mx-auto ${wide ? "max-w-6xl" : "max-w-xl"}`}><div className="mb-8 flex items-center gap-2 text-sm font-semibold"><EyeOff className="h-4 w-4 text-primary" /> Blind Bench</div>{restrictedSurface && <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/20 bg-primary/5 px-4 py-3 text-sm"><p><strong>Project-member review.</strong> Provenance is hidden here, but your judgment is not independent.</p><Button type="button" size="sm" variant="outline" onClick={() => { if (window.history.length > 1) window.history.back(); else window.location.assign("/"); }}>Return to results</Button></div>}{children}</div></main>;
}
