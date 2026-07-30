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

test("fails closed for unsupported artifact input without echoing raw kind or payload", async ({ mount }) => {
  const artifacts = [
    reviewArtifactFromUnknown({
      kind: "producer_owned_react",
      html: "<script>window.__leaked = true</script>",
      provider: "fictional-provider",
      path: "/private/run.json",
    }),
    reviewArtifactFromUnknown({ kind: "fictional-provider" }),
    reviewArtifactFromUnknown({ kind: "fictional-model" }),
    reviewArtifactFromUnknown({ kind: "/private/HIDDEN_VERIFIER_CANARY_path" }),
  ];
  const component = await mount(<ReviewArtifactList artifacts={artifacts} />);

  await expect(component.getByRole("heading", { name: "Unsupported evidence" })).toHaveCount(4);
  await expect(component).toContainText("This evidence type is not supported yet.");
  await expect(component.locator("script")).toHaveCount(0);
  await expect(component.locator("[data-version-id], [data-run-id], [data-project-id], [data-trace-id]")).toHaveCount(0);
  const serialized = await component.evaluate((node) => node.textContent ?? "");
  expect(serialized).not.toMatch(/producer_owned_react|fictional-provider|fictional-model|private|HIDDEN_VERIFIER_CANARY|Received type/i);
});

const immutableHash = "a".repeat(64);

test("fails closed for unsafe immutable image sources", async ({ mount }) => {
  const component = await mount(
    <ReviewArtifactList
      artifacts={[
        { id: "remote-image", kind: "immutable_image", title: "Remote image", src: "https://evil.example/artifact.png", alt: "remote provenance" },
        { id: "svg-image", kind: "immutable_image", title: "SVG image", src: "data:image/svg+xml,<svg><script>alert(1)</script></svg>", alt: "HIDDEN_VERIFIER_CANARY_svg" },
        { id: "ftp-image", kind: "immutable_image", title: "FTP image", src: "ftp://example.com/artifact.png", alt: "unsupported scheme" },
        { id: "svg-path", kind: "immutable_image", title: "SVG path", src: `/api/review-artifacts/immutable/${immutableHash}.svg`, alt: "unsupported mime" },
      ]}
    />,
  );

  await expect(component.locator("img")).toHaveCount(0);
  await expect(component.getByRole("heading", { name: "Unsupported evidence" })).toHaveCount(4);
  const serialized = await component.evaluate((node) => node.textContent ?? "");
  expect(serialized).not.toMatch(/evil\.example|data:image|svg|ftp:\/\/|HIDDEN_VERIFIER_CANARY|unsupported scheme|unsupported mime|remote provenance/i);
});

test("renders allowlisted immutable images with generic reviewer-safe text", async ({ mount }) => {
  const component = await mount(
    <ReviewArtifactList
      artifacts={[
        {
          id: "safe-image",
          kind: "immutable_image",
          title: "Safe image",
          src: `/api/review-artifacts/immutable/${immutableHash}.png`,
          alt: "fictional-model hidden alt",
          caption: "HIDDEN_VERIFIER_CANARY_caption",
        },
      ]}
    />,
  );

  const image = component.locator("img");
  await expect(image).toHaveCount(1);
  await expect(image).toHaveAttribute("alt", "Reviewer-safe image artifact");
  await expect(image).toHaveAttribute("src", new RegExp(`/api/review-artifacts/immutable/${immutableHash}\\.png$`));
  const serialized = await component.evaluate((node) => node.textContent ?? "");
  expect(serialized).not.toMatch(/fictional-model|HIDDEN_VERIFIER_CANARY/i);
});

test("shows lifecycle states as separate evidence, verifier, and judgment readiness", async ({ mount }) => {
  const states: EvidenceLifecycleState[] = [
    { kind: "insufficient_evidence", reason: "Missing verifier log.", retainedEvidence: true },
    { kind: "verifier_failure", reason: "Check exited 1.", retainedEvidence: true },
    { kind: "verifier_unavailable", reason: "Verifier was not run.", retainedEvidence: true },
    { kind: "refreshing", reason: "A newer upload is being validated.", retainedEvidence: true },
    { kind: "archived_closed", reason: "The owner closed this review." },
  ];
  const component = await mount(<div>{states.map((state) => <EvidenceLifecycleStatus key={state.kind} state={state} />)}</div>);

  await expect(component.getByRole("heading", { name: "Insufficient evidence" })).toBeVisible();
  await expect(component.getByRole("heading", { name: "Verifier failed" })).toBeVisible();
  await expect(component.getByRole("heading", { name: "Verifier unavailable" })).toBeVisible();
  await expect(component.getByRole("heading", { name: "Refreshing evidence" })).toBeVisible();
  await expect(component.getByRole("heading", { name: "Review closed" })).toBeVisible();
  await expect(component.getByText("Prior safe evidence retained")).toHaveCount(4);
  await expect(component.getByText("Human judgment readiness")).toHaveCount(5);
});

test("renders Markdown without exposing hidden hrefs, image alt text, raw URLs, or HTML", async ({ mount, page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const component = await mount(
    <ReviewArtifactList
      artifacts={[
        {
          id: "markdown-output",
          kind: "rich_text",
          title: "Markdown output",
          body: "# Safe heading\n\n[Visible label](https://fictional-provider.example/secret?model=fictional-model)\n\n![HIDDEN_VERIFIER_CANARY_image /private/image.png](data:image/svg+xml,<svg><script>window.__artifactHostile = true</script></svg>)\n\n<script>window.__artifactHostile = true</script>\n\nhttps://harbor/pi/raw-url",
          format: "markdown",
        },
      ]}
    />,
  );

  await expect(component.getByRole("heading", { name: "Safe heading" })).toBeVisible();
  await expect(component).toContainText("Visible label");
  await expect(component).toContainText("Image omitted");
  await expect(component.locator("script")).toHaveCount(0);
  await expect(component.locator("img")).toHaveCount(0);
  await expect(page.evaluate(() => (window as typeof window & { __artifactHostile?: boolean }).__artifactHostile)).resolves.toBeUndefined();
  const serialized = await component.evaluate((node) => node.textContent ?? "");
  expect(serialized).not.toMatch(/fictional-provider|fictional-model|HIDDEN_VERIFIER_CANARY|private|data:image|harbor\/pi|artifactHostile|https?:\/\//i);

  await component.getByRole("button", { name: "Copy visible text" }).click();
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboard).toContain("Safe heading");
  expect(clipboard).toContain("Visible label");
  expect(clipboard).toContain("Image omitted");
  expect(clipboard).not.toMatch(/fictional-provider|fictional-model|HIDDEN_VERIFIER_CANARY|private|data:image|harbor\/pi|artifactHostile|https?:\/\//i);
});

test("removes all Markdown image reference forms from rendered and copied text", async ({ mount, page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const component = await mount(
    <ReviewArtifactList
      artifacts={[
        {
          id: "markdown-reference-images",
          kind: "rich_text",
          title: "Markdown reference images",
          body: [
            "Intro reviewer text",
            "[Ordinary link label](https://fictional-provider.example/link?model=fictional-model)",
            "![HIDDEN_VERIFIER_CANARY_inline /private/inline.png](https://fictional-provider.example/inline.png)",
            "![HIDDEN_VERIFIER_CANARY_full /private/full.png][img-secret]",
            "![HIDDEN_VERIFIER_CANARY_collapsed /private/collapsed.png][]",
            "![HIDDEN_VERIFIER_CANARY_shortcut /private/shortcut.png]",
            "![nested [HIDDEN_VERIFIER_CANARY_nested /private/nested.png] alt][nested-ref]",
            "![unterminated HIDDEN_VERIFIER_CANARY_malformed /private/malformed.png][bad-ref",
            "[img-secret]: https://fictional-provider.example/full.png \"fictional-model title\"",
            "[HIDDEN_VERIFIER_CANARY_collapsed /private/collapsed.png]: https://fictional-provider.example/collapsed.png",
            "[nested-ref]: https://fictional-provider.example/nested.png",
          ].join("\n\n"),
          format: "markdown",
        },
      ]}
    />,
  );

  await expect(component).toContainText("Intro reviewer text");
  await expect(component).toContainText("Ordinary link label");
  const rendered = await component.evaluate((node) => node.textContent ?? "");
  expect(rendered.match(/\[Image omitted\]/g)?.length).toBe(6);
  expect(rendered).not.toMatch(/HIDDEN_VERIFIER_CANARY|fictional-provider|fictional-model|private|img-secret|nested-ref|bad-ref|https?:\/\//i);

  await component.getByRole("button", { name: "Copy visible text" }).click();
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboard).toContain("Intro reviewer text");
  expect(clipboard).toContain("Ordinary link label");
  expect(clipboard.match(/\[Image omitted\]/g)?.length).toBe(6);
  expect(clipboard).not.toMatch(/HIDDEN_VERIFIER_CANARY|fictional-provider|fictional-model|private|img-secret|nested-ref|bad-ref|https?:\/\//i);
});

test("bounds long content and supports keyboard copy activation", async ({ mount, page, context }) => {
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
  const copyButton = component.getByRole("button", { name: "Copy visible text" });
  await copyButton.focus();
  await expect(copyButton).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(async () => page.evaluate(() => navigator.clipboard.readText())).toBe(longText);
});

test("falls back to textarea clipboard copy when navigator clipboard is unavailable", async ({ mount, page }) => {
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    document.execCommand = (command: string) => {
      if (command !== "copy") return false;
      const active = document.activeElement;
      if (active instanceof HTMLTextAreaElement) {
        (window as typeof window & { __fallbackClipboard?: string }).__fallbackClipboard = active.value;
        return true;
      }
      return false;
    };
  });
  const component = await mount(
    <ReviewArtifactList
      artifacts={[
        { id: "fallback-output", kind: "rich_text", title: "Fallback output", body: "Fallback safe text", format: "plain" },
      ]}
    />,
  );

  await component.getByRole("button", { name: "Copy visible text" }).focus();
  await page.keyboard.press(" ");
  await expect.poll(async () => page.evaluate(() => (window as typeof window & { __fallbackClipboard?: string }).__fallbackClipboard)).toBe("Fallback safe text");
});
