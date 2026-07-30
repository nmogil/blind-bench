import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/experimental-ct-react";
import { parseHarborEvidenceV1, toBlindHarborReviewerProjection } from "@/lib/evals/harborEvidence";
import { FullSpanReviewEvidence } from "@/routes/traces/FullSpanReviewEvidence";
import {
  EvidenceLifecycleStatus,
  ReviewArtifactList,
  type EvidenceLifecycleState,
} from "./ReviewArtifactRenderer";
import { reviewArtifactFromUnknown } from "./reviewArtifactModel";

const producerFixturePath = resolve(process.cwd(), "convex/tests/fixtures/mogil-harbor-evidence-v1.json");
const producerArtifact = (): unknown => JSON.parse(readFileSync(producerFixturePath, "utf8"));

async function reviewerEvidence() {
  const parsed = await parseHarborEvidenceV1(producerArtifact());
  return toBlindHarborReviewerProjection(parsed.projection);
}

test("renders retained producer evidence through the typed artifact registry", async ({ mount }) => {
  const evidence = await reviewerEvidence();
  const component = await mount(<FullSpanReviewEvidence evidence={evidence} />);

  await expect(component.getByRole("heading", { name: "Task" })).toBeVisible();
  await expect(component.getByRole("heading", { name: "Ordered evidence" })).toBeVisible();
  await expect(component.getByText("assistant reasoning")).toBeVisible();
  await expect(component.getByText("change_file").first()).toBeVisible();
  await expect(component.getByRole("heading", { name: "Verifier output" })).toBeVisible();
  await expect(component.getByText("hidden deterministic verifier")).toBeVisible();
  await expect(component.getByRole("heading", { name: "Final output" })).toBeVisible();
  await expect(component.getByLabel("Final output artifact").getByText("Implemented and verified fictional widget arithmetic.")).toBeVisible();

  const serialized = await component.evaluate((node) => node.textContent ?? "");
  expect(serialized).not.toMatch(/fictional-provider|fictional-model|harbor\/pi|call-1|agent\/pi\.txt/i);
  await expect(component.locator("[data-version-id], [data-run-id], [data-project-id], [data-trace-id]")).toHaveCount(0);
});

test("fails closed for unsupported artifact input without echoing raw payload", async ({ mount }) => {
  const artifact = reviewArtifactFromUnknown({
    kind: "producer_owned_react",
    html: "<script>window.__leaked = true</script>",
    provider: "fictional-provider",
    path: "/private/run.json",
  });
  const component = await mount(<ReviewArtifactList artifacts={[artifact]} />);

  await expect(component.getByRole("heading", { name: "Unsupported evidence" })).toBeVisible();
  await expect(component).toContainText("This evidence type is not supported yet.");
  await expect(component.locator("script")).toHaveCount(0);
  await expect(component.locator("[data-version-id], [data-run-id], [data-project-id], [data-trace-id]")).toHaveCount(0);
  await expect(component).not.toContainText("fictional-provider");
  await expect(component).not.toContainText("/private/run.json");
});

test("shows lifecycle states as separate evidence, verifier, and judgment readiness", async ({ mount }) => {
  const states: EvidenceLifecycleState[] = [
    { kind: "insufficient_evidence", reason: "Missing verifier log.", retainedEvidence: true },
    { kind: "verifier_failure", reason: "Check exited 1.", retainedEvidence: true },
    { kind: "refreshing", reason: "A newer upload is being validated.", retainedEvidence: true },
    { kind: "archived_closed", reason: "The owner closed this review." },
  ];
  const component = await mount(<div>{states.map((state) => <EvidenceLifecycleStatus key={state.kind} state={state} />)}</div>);

  await expect(component.getByRole("heading", { name: "Insufficient evidence" })).toBeVisible();
  await expect(component.getByRole("heading", { name: "Verifier failed" })).toBeVisible();
  await expect(component.getByRole("heading", { name: "Refreshing evidence" })).toBeVisible();
  await expect(component.getByRole("heading", { name: "Review closed" })).toBeVisible();
  await expect(component.getByText("Prior safe evidence retained")).toHaveCount(3);
  await expect(component.getByText("Human judgment readiness")).toHaveCount(4);
});

test("renders Markdown without executing arbitrary HTML or loading images", async ({ mount, page }) => {
  const component = await mount(
    <ReviewArtifactList
      artifacts={[
        {
          id: "markdown-output",
          kind: "rich_text",
          title: "Markdown output",
          body: "# Safe heading\n\n<script>window.__artifactHostile = true</script>\n\n![tracker](https://example.com/tracker.png)",
          format: "markdown",
        },
      ]}
    />,
  );

  await expect(component.getByRole("heading", { name: "Safe heading" })).toBeVisible();
  await expect(component).toContainText("Image omitted: tracker");
  await expect(component.locator("script")).toHaveCount(0);
  await expect(component.locator("img")).toHaveCount(0);
  await expect(page.evaluate(() => (window as typeof window & { __artifactHostile?: boolean }).__artifactHostile)).resolves.toBeUndefined();
});

test("bounds long content and copies only reviewer-visible text", async ({ mount, page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const longText = `Review note\n${"safe visible line\n".repeat(180)}`;
  const component = await mount(
    <ReviewArtifactList
      artifacts={[
        { id: "long-output", kind: "rich_text", title: "Long output", body: longText, format: "plain" },
      ]}
    />,
  );

  await expect(component.getByRole("heading", { name: "Long output" })).toBeVisible();
  const article = component.getByLabel("Long output artifact");
  await expect(article.locator("pre")).toHaveCSS("overflow-y", "auto");
  await component.getByRole("button", { name: "Copy visible text" }).click();
  await expect.poll(async () => page.evaluate(() => navigator.clipboard.readText())).toBe(longText);
});
