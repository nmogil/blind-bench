import { expect, test } from "@playwright/experimental-ct-react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { OrgLayout } from "@/components/layouts/OrgLayout";
import { ComparisonReview } from "./ComparisonReview";
import { VerdictReview } from "./VerdictReview";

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
