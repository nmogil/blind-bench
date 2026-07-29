import { expect, test } from "@playwright/experimental-ct-react";
import { FormatAwareComparison } from "./FormatAwareComparison";

const firstJson = JSON.stringify({
  has_violation: false,
  result: {
    call_overview: {
      call_duration_assessment: "too_long",
      call_outcome: "Customer enrolled and scheduled a welcome call.",
    },
    strengths: ["Clear consent", "Thorough documentation"],
  },
});

const secondJson = JSON.stringify({
  has_violation: false,
  result: {
    call_overview: {
      call_duration_assessment: "acceptable",
      call_outcome: "Customer enrolled and completed payment setup.",
    },
    strengths: ["Clear consent", "Efficient explanation"],
  },
});

test("renders JSON as an aligned, human-readable comparison with an exact raw view", async ({ mount }) => {
  const component = await mount(
    <FormatAwareComparison
      firstLabel="Attempt 1"
      firstContent={firstJson}
      secondLabel="Attempt 2"
      secondContent={secondJson}
    />,
  );

  await expect(component.getByText("Structured JSON")).toBeVisible();
  await component.getByText("Call overview").click();
  await expect(component.getByText("Call duration assessment")).toBeVisible();
  await expect(component.getByText("too_long")).toBeVisible();
  await expect(component.getByText(firstJson, { exact: true })).not.toBeVisible();

  await component.getByRole("button", { name: "Raw" }).click();

  await expect(component.getByText(firstJson, { exact: true })).toBeVisible();
  await expect(component.getByText(secondJson, { exact: true })).toBeVisible();
});

test("renders Markdown safely beside bare code", async ({ mount }) => {
  const markdown = "# Review summary\n\n- Clear outcome\n- [Source](https://example.com)\n\n![remote](https://example.com/tracker.png)";
  const code = "export function total(values: number[]) {\n  return values.reduce((sum, value) => sum + value, 0);\n}";
  const component = await mount(
    <FormatAwareComparison
      firstLabel="Attempt 1"
      firstContent={markdown}
      secondLabel="Attempt 2"
      secondContent={code}
    />,
  );

  await expect(component.getByText("Markdown · Code")).toBeVisible();
  await expect(component.getByRole("heading", { name: "Review summary" })).toBeVisible();
  await expect(component.getByText("Image omitted: remote", { exact: false })).toBeVisible();
  await expect(component.locator("img")).toHaveCount(0);
  await expect(component.locator("pre code")).toContainText("export function total");
});

test("keeps precise numbers and enum-like strings distinct", async ({ mount }) => {
  const component = await mount(
    <FormatAwareComparison
      firstLabel="Attempt 1"
      firstContent={JSON.stringify({ score: 0.99991, status: "too_long" })}
      secondLabel="Attempt 2"
      secondContent={JSON.stringify({ score: 0.99992, status: "too long" })}
    />,
  );

  await expect(component.getByText("0.99991", { exact: true })).toBeVisible();
  await expect(component.getByText("0.99992", { exact: true })).toBeVisible();
  await expect(component.getByText("too_long", { exact: true })).toBeVisible();
  await expect(component.getByText("too long", { exact: true })).toBeVisible();
});

test("recognizes code with hash comments instead of rendering a Markdown heading", async ({ mount }) => {
  const python = "# Calculate total\n\ndef total(values):\n    return sum(values)";
  const component = await mount(
    <FormatAwareComparison
      firstLabel="Attempt 1"
      firstContent={python}
      secondLabel="Attempt 2"
      secondContent={python.replace("sum(values)", "sum(values) / len(values)")}
    />,
  );

  await expect(component.getByText("Code")).toHaveCount(3);
  await expect(component.locator("pre code").first()).toContainText("# Calculate total");
  await expect(component.getByRole("heading", { name: "Calculate total" })).toHaveCount(0);
});

test("does not execute or load raw HTML in Markdown", async ({ mount }) => {
  const hostileMarkdown = "# Safe heading\n\n<script>window.hostile = true</script>\n<img src=\"https://example.com/beacon.png\" onerror=\"window.hostile = true\">";
  const component = await mount(
    <FormatAwareComparison
      firstLabel="Attempt 1"
      firstContent={hostileMarkdown}
      secondLabel="Attempt 2"
      secondContent={hostileMarkdown}
    />,
  );

  await expect(component.getByRole("heading", { name: "Safe heading" }).first()).toBeVisible();
  await expect(component.locator("script")).toHaveCount(0);
  await expect(component.locator("img")).toHaveCount(0);
});

test("preserves plain text and malformed structured content without guessing", async ({ mount }) => {
  const plain = "Direction: unknown | Disposition: Autocomplete\nReviewer note stays exactly as written.";
  const malformedJson = "{\"result\": \"truncated";
  const component = await mount(
    <FormatAwareComparison
      firstLabel="Attempt 1"
      firstContent={plain}
      secondLabel="Attempt 2"
      secondContent={malformedJson}
    />,
  );

  await expect(component.getByText("Plain text")).toHaveCount(3);
  await expect(component.getByText(plain, { exact: true })).toBeVisible();
  await expect(component.getByText(malformedJson, { exact: true })).toBeVisible();
});
