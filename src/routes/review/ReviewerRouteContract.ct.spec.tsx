import { expect, test } from "@playwright/experimental-ct-react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { OrgLayout } from "@/components/layouts/OrgLayout";
import { ComparisonReview, ComparisonSelfReview } from "./ComparisonReview";
import { VerdictReview, VerdictSelfReview } from "./VerdictReview";

test("redirects an anonymous reviewer away from owner workspace routes", async ({ mount }) => {
  const component = await mount(
    <MemoryRouter initialEntries={["/orgs/private/projects/project-1"]}>
      <Routes>
        <Route path="/orgs/:orgSlug/*" element={<OrgLayout />} />
        <Route path="/eval" element={<p>Anonymous review inbox</p>} />
      </Routes>
    </MemoryRouter>,
  );

  await expect(component.getByText("Anonymous review inbox")).toBeVisible();
});

test("shows the specified notice when a project editor opens a blind review", async ({ mount }) => {
  const component = await mount(
    <MemoryRouter initialEntries={["/review/verdict/opaque-share-token"]}>
      <VerdictReview />
    </MemoryRouter>,
  );

  await component.getByLabel("Your display name").fill("Owner");
  await component.getByRole("button", { name: "Start review" }).click();

  await expect(component).toContainText(
    "You're an editor on this project. You cannot participate in blind evaluation here.",
  );
});

test("uses the exact project-scoped title for a blind run review", async ({ mount }) => {
  const component = await mount(
    <MemoryRouter initialEntries={["/review/verdict/opaque-share-token"]}>
      <VerdictReview />
    </MemoryRouter>,
  );

  await component.getByLabel("Your display name").fill("Reviewer");
  await component.getByRole("button", { name: "Start review" }).click();

  await expect.poll(() => component.evaluate(() => document.title)).toBe(
    "Evaluation — Synthetic support quality",
  );
});

test("uses the exact project-scoped title for a blind comparison", async ({ mount }) => {
  const component = await mount(
    <MemoryRouter initialEntries={["/review/campaign/opaque-share-token"]}>
      <ComparisonReview />
    </MemoryRouter>,
  );

  await component.getByLabel("Your display name").fill("Reviewer");
  await component.getByRole("button", { name: "Start five reviews" }).click();

  await expect.poll(() => component.evaluate(() => document.title)).toBe(
    "Evaluation — Synthetic support quality",
  );
});

test("keeps native score self-review blind and discloses non-independence", async ({ mount }) => {
  const component = await mount(
    <MemoryRouter initialEntries={["/review/self/verdict/opaque-self-review-session"]}>
      <Routes><Route path="/review/self/verdict/:sessionToken" element={<VerdictSelfReview />} /></Routes>
    </MemoryRouter>,
  );

  await expect(component).toContainText("Project-member review");
  await expect(component).toContainText("your judgment is not independent");
  await expect(component).not.toContainText("claude-sonnet");
  await expect(component).not.toContainText("Source mapping");
});

test("keeps native comparison self-review blind and discloses non-independence", async ({ mount }) => {
  const component = await mount(
    <MemoryRouter initialEntries={["/review/self/campaign/opaque-self-review-session"]}>
      <Routes><Route path="/review/self/campaign/:sessionToken" element={<ComparisonSelfReview />} /></Routes>
    </MemoryRouter>,
  );

  await expect(component).toContainText("Project-member review");
  await expect(component).toContainText("your judgment is not independent");
  await expect(component).not.toContainText("gpt-4o");
  await expect(component).not.toContainText("Candidate A:");
});

test("keeps reading separate from explicit comparison choices", async ({ mount }) => {
  const component = await mount(
    <MemoryRouter initialEntries={["/review/self/campaign/opaque-self-review-session"]}>
      <Routes><Route path="/review/self/campaign/:sessionToken" element={<ComparisonSelfReview />} /></Routes>
    </MemoryRouter>,
  );

  await expect(component.getByRole("button", { name: "Choose Attempt 1" })).toBeVisible();
  await expect(component.getByRole("button", { name: "Choose Attempt 2" })).toBeVisible();
  const firstOutput = component.getByText("First synthetic attempt", { exact: true });
  await expect(firstOutput).toBeVisible();
  await expect.poll(() => firstOutput.evaluate((node) => node.closest("button") === null)).toBe(true);
});

test("keeps comparison choices usable without horizontal page scroll on mobile", async ({ mount, page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const component = await mount(
    <MemoryRouter initialEntries={["/review/self/campaign/opaque-self-review-session"]}>
      <Routes><Route path="/review/self/campaign/:sessionToken" element={<ComparisonSelfReview />} /></Routes>
    </MemoryRouter>,
  );

  await expect(component.getByRole("button", { name: "Choose Attempt 1" })).toBeVisible();
  await expect(component.getByRole("button", { name: "Cannot judge" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("shows the specified notice when a project editor opens a blind comparison", async ({ mount }) => {
  const component = await mount(
    <MemoryRouter initialEntries={["/review/campaign/opaque-share-token"]}>
      <ComparisonReview />
    </MemoryRouter>,
  );

  await component.getByLabel("Your display name").fill("Owner");
  await component.getByRole("button", { name: "Start five reviews" }).click();

  await expect(component).toContainText(
    "You're an editor on this project. You cannot participate in blind evaluation here.",
  );
});
