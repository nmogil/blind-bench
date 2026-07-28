/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

const pairedCsv = [
  "case_id,context,candidate_a,candidate_b,candidate_a_model,candidate_b_model",
  "case-1,Synthetic context,Synthetic response A,Synthetic response B,model-a,model-b",
].join("\n");

async function seed() {
  const t = convexTest(schema);
  const ids = await t.run(async (ctx) => {
    const owner = await ctx.db.insert("users", {
      name: "Owner",
      email: "owner@example.test",
    });
    const org = await ctx.db.insert("organizations", {
      name: "Example",
      slug: "example",
      createdById: owner,
    });
    await ctx.db.insert("organizationMembers", {
      organizationId: org,
      userId: owner,
      role: "owner",
    });
    const project = await ctx.db.insert("projects", {
      organizationId: org,
      name: "Evaluation",
      createdById: owner,
    });
    await ctx.db.insert("projectCollaborators", {
      projectId: project,
      userId: owner,
      role: "owner",
      invitedById: owner,
      invitedAt: 1,
    });
    return { owner, project };
  });
  const asOwner = t.withIdentity({
    subject: `${ids.owner}|session`,
    tokenIdentifier: `test|${ids.owner}`,
  });
  return { t, ids, asOwner };
}

const headers = (token: string): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
  "Content-Type": "text/csv",
});

async function json(response: Response): Promise<Record<string, unknown>> {
  const value: unknown = await response.json();
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected object response");
  }
  return value as Record<string, unknown>;
}

describe("customer comparisons HTTP API", () => {
  test("requires a valid token with both trace and review write scopes", async () => {
    const { t, ids, asOwner } = await seed();
    const missing = await t.fetch("/api/v1/comparisons?name=Synthetic", {
      method: "POST",
      headers: { "Content-Type": "text/csv" },
      body: pairedCsv,
    });
    expect(missing.status).toBe(401);

    const legacy = await asOwner.mutation(api.ingestTokens.issueIngestToken, {
      projectId: ids.project,
      label: "legacy",
    });
    const traceOnly = await t.fetch("/api/v1/comparisons?name=Synthetic", {
      method: "POST",
      headers: headers(legacy.token),
      body: pairedCsv,
    });
    expect(traceOnly.status).toBe(403);

    const reviewOnly = await asOwner.mutation(api.ingestTokens.issueIngestToken, {
      projectId: ids.project,
      label: "review-only",
      scopes: ["reviews:write"],
    });
    const denied = await t.fetch("/api/v1/comparisons?name=Synthetic", {
      method: "POST",
      headers: headers(reviewOnly.token),
      body: pairedCsv,
    });
    expect(denied.status).toBe(403);

    const invalid = await t.fetch("/api/v1/comparisons?name=Synthetic", {
      method: "POST",
      headers: headers("invalid-token"),
      body: pairedCsv,
    });
    expect(invalid.status).toBe(401);
    expect(JSON.stringify(await json(invalid))).not.toContain(pairedCsv);
  });

  test("imports and opens once, then returns a content-free deduplicated receipt", async () => {
    const { t, ids, asOwner } = await seed();
    const issued = await asOwner.mutation(api.ingestTokens.issueIngestToken, {
      projectId: ids.project,
      label: "automation",
      scopes: ["traces:write", "reviews:write"],
    });
    const privateSentinel = "PRIVATE-SYNTHETIC-CANDIDATE";
    const csv = pairedCsv.replace("Synthetic response B", privateSentinel);
    const path = "/api/v1/comparisons?name=Synthetic%20comparison";

    const first = await t.fetch(path, {
      method: "POST",
      headers: headers(issued.token),
      body: csv,
    });
    expect(first.status).toBe(200);
    const created = await json(first);
    expect(created).toMatchObject({
      status: "open",
      case_count: 1,
      imported_cases: 1,
      deduped: false,
    });
    expect(created.review_url).toMatch(
      /^https:\/\/blindbench\.dev\/review\/campaign\/[a-f0-9]{32}$/,
    );
    expect(Object.keys(created).sort()).toEqual([
      "case_count",
      "comparison_id",
      "deduped",
      "imported_cases",
      "review_url",
      "status",
    ]);
    const serialized = JSON.stringify(created);
    expect(serialized).not.toContain(privateSentinel);
    expect(serialized).not.toContain(issued.token);

    const beforeReplay = await t.run(async (ctx) => ({
      storage: (await ctx.db.system.query("_storage").collect()).length,
      campaigns: await ctx.db.query("comparisonCampaigns").collect(),
      traces: await ctx.db.query("agentTraces").collect(),
      matchups: await ctx.db.query("agentTraceMatchups").collect(),
    }));
    expect(beforeReplay.campaigns).toHaveLength(1);
    expect(beforeReplay.campaigns[0]).toMatchObject({
      projectId: ids.project,
      status: "open",
      caseCount: 1,
      createdById: ids.owner,
    });
    expect(beforeReplay.traces).toHaveLength(2);
    expect(beforeReplay.matchups).toHaveLength(1);

    const replay = await t.fetch(path, {
      method: "POST",
      headers: {
        "x-blindbench-api-token": issued.token,
        "Content-Type": "text/csv; charset=utf-8",
      },
      body: csv,
    });
    expect(replay.status).toBe(200);
    const replayed = await json(replay);
    expect(replayed).toEqual({
      ...created,
      imported_cases: 0,
      deduped: true,
    });
    const afterReplay = await t.run(async (ctx) => ({
      storage: (await ctx.db.system.query("_storage").collect()).length,
      campaigns: (await ctx.db.query("comparisonCampaigns").collect()).length,
      traces: (await ctx.db.query("agentTraces").collect()).length,
      matchups: (await ctx.db.query("agentTraceMatchups").collect()).length,
    }));
    expect(afterReplay).toEqual({
      storage: beforeReplay.storage,
      campaigns: 1,
      traces: 2,
      matchups: 1,
    });
  });

  test("closes its own open comparison idempotently with a content-free receipt", async () => {
    const { t, ids, asOwner } = await seed();
    const issued = await asOwner.mutation(api.ingestTokens.issueIngestToken, {
      projectId: ids.project,
      label: "comparison-manager",
      scopes: ["traces:write", "reviews:write"],
    });
    const candidateSentinel = "PRIVATE-CANDIDATE-CONTENT";
    const noteSentinel = "PRIVATE-JUDGMENT-NOTE";
    const createdResponse = await t.fetch("/api/v1/comparisons?name=Private%20comparison", {
      method: "POST",
      headers: headers(issued.token),
      body: pairedCsv.replace("Synthetic response B", candidateSentinel),
    });
    const created = await json(createdResponse);
    const comparisonId = typeof created.comparison_id === "string"
      ? created.comparison_id
      : "";
    expect(comparisonId).not.toBe("");

    const before = await t.run(async (ctx) => {
      const campaignId = ctx.db.normalizeId("comparisonCampaigns", comparisonId);
      if (!campaignId) throw new Error("Missing comparison campaign");
      const campaign = await ctx.db.get(campaignId);
      if (!campaign) throw new Error("Missing comparison campaign");
      const matchup = await ctx.db
        .query("agentTraceMatchups")
        .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
        .unique();
      if (!matchup) throw new Error("Missing comparison matchup");
      const reviewer = await ctx.db.insert("users", {
        name: "PRIVATE-REVIEWER",
        email: "private-reviewer@example.test",
      });
      const decisionId = await ctx.db.insert("agentTraceMatchupDecisions", {
        matchupId: matchup._id,
        projectId: ids.project,
        userId: reviewer,
        winner: "left",
        note: noteSentinel,
        reasonTags: [],
        decidedAt: 2,
      });
      await ctx.db.patch(campaignId, { judgmentCount: 1 });
      return {
        campaign: await ctx.db.get(campaignId),
        decision: await ctx.db.get(decisionId),
      };
    });

    const close = () => t.fetch("/api/v1/comparisons/close", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${issued.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ comparison_id: comparisonId }),
    });
    const first = await close();
    expect(first.status).toBe(200);
    const receipt = await json(first);
    expect(receipt).toEqual({
      comparison_id: comparisonId,
      status: "closed",
      case_count: 1,
      judgment_count: 1,
    });
    const serialized = JSON.stringify(receipt);
    for (const privateValue of [
      issued.token,
      candidateSentinel,
      noteSentinel,
      "PRIVATE-REVIEWER",
      "Private comparison",
      "shareToken",
      "share_token",
      "reviewer",
      "note",
      "candidate",
      "provenance",
    ]) {
      expect(serialized).not.toContain(privateValue);
    }

    const firstClosedAt = await t.run(async (ctx) => {
      const campaignId = ctx.db.normalizeId("comparisonCampaigns", comparisonId);
      if (!campaignId) throw new Error("Missing comparison campaign");
      return (await ctx.db.get(campaignId))?.closedAt;
    });
    expect(firstClosedAt).toEqual(expect.any(Number));
    expect(await json(await close())).toEqual(receipt);

    const after = await t.run(async (ctx) => {
      const campaignId = ctx.db.normalizeId("comparisonCampaigns", comparisonId);
      if (!campaignId) throw new Error("Missing comparison campaign");
      const campaign = await ctx.db.get(campaignId);
      const decisions = await ctx.db.query("agentTraceMatchupDecisions").collect();
      return { campaign, decision: decisions[0] };
    });
    expect(after.campaign).toEqual({
      ...before.campaign,
      status: "closed",
      closedAt: firstClosedAt,
      judgmentCount: 1,
    });
    expect(after.decision).toEqual(before.decision);
  });

  test("requires a valid non-revoked token with reviews write scope", async () => {
    const { t, ids, asOwner } = await seed();
    const comparisonId = await t.run(async (ctx) => await ctx.db.insert("comparisonCampaigns", {
      projectId: ids.project,
      name: "Auth fixture",
      status: "open",
      shareToken: "PRIVATE-AUTH-SHARE-TOKEN",
      importKey: "auth-fixture",
      caseCount: 0,
      judgmentCount: 0,
      createdById: ids.owner,
      createdAt: 1,
      openedAt: 1,
    }));
    const body = JSON.stringify({ comparison_id: comparisonId });
    const closeWith = (token?: string) => t.fetch("/api/v1/comparisons/close", {
      method: "POST",
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        "Content-Type": "application/json",
      },
      body,
    });

    expect((await closeWith()).status).toBe(401);
    const invalid = await closeWith("invalid-private-token");
    expect(invalid.status).toBe(401);
    expect(JSON.stringify(await json(invalid))).not.toContain("invalid-private-token");

    const legacy = await asOwner.mutation(api.ingestTokens.issueIngestToken, {
      projectId: ids.project,
      label: "legacy-ingest-only",
    });
    expect((await closeWith(legacy.token)).status).toBe(403);
    const readOnly = await asOwner.mutation(api.ingestTokens.issueIngestToken, {
      projectId: ids.project,
      label: "comparison-reader",
      scopes: ["reviews:read"],
    });
    expect((await closeWith(readOnly.token)).status).toBe(403);

    const writer = await asOwner.mutation(api.ingestTokens.issueIngestToken, {
      projectId: ids.project,
      label: "comparison-writer",
      scopes: ["reviews:write"],
    });
    const allowed = await t.fetch("/api/v1/comparisons/close", {
      method: "POST",
      headers: {
        "x-blindbench-api-token": writer.token,
        "Content-Type": "application/json",
      },
      body,
    });
    expect(allowed.status).toBe(200);

    const listed = await asOwner.query(api.ingestTokens.listIngestTokens, {
      projectId: ids.project,
    });
    const writerId = listed.find((row) => row.label === "comparison-writer")?._id;
    if (!writerId) throw new Error("Missing comparison writer token");
    await asOwner.mutation(api.ingestTokens.revokeIngestToken, { tokenId: writerId });
    const revoked = await closeWith(writer.token);
    expect(revoked.status).toBe(401);
    expect(JSON.stringify(await json(revoked))).not.toContain(writer.token);
  });

  test("makes malformed, missing, and cross-project comparison IDs indistinguishable", async () => {
    const { t, ids, asOwner } = await seed();
    const inaccessible = await t.run(async (ctx) => {
      const sourceProject = await ctx.db.get(ids.project);
      if (!sourceProject) throw new Error("Missing source project");
      const otherProject = await ctx.db.insert("projects", {
        organizationId: sourceProject.organizationId,
        name: "Other project",
        createdById: ids.owner,
      });
      const crossProjectId = await ctx.db.insert("comparisonCampaigns", {
        projectId: otherProject,
        name: "Cross-project private comparison",
        status: "open",
        shareToken: "PRIVATE-CROSS-PROJECT-SHARE",
        importKey: "cross-project-fixture",
        caseCount: 2,
        judgmentCount: 1,
        createdById: ids.owner,
        createdAt: 1,
        openedAt: 1,
      });
      const missingId = await ctx.db.insert("comparisonCampaigns", {
        projectId: ids.project,
        name: "Deleted fixture",
        status: "open",
        shareToken: "deleted-fixture-share",
        importKey: "deleted-fixture",
        caseCount: 0,
        judgmentCount: 0,
        createdById: ids.owner,
        createdAt: 1,
        openedAt: 1,
      });
      await ctx.db.delete(missingId);
      return { crossProjectId, missingId };
    });
    const writer = await asOwner.mutation(api.ingestTokens.issueIngestToken, {
      projectId: ids.project,
      label: "tenant-writer",
      scopes: ["reviews:write"],
    });
    const close = (comparisonId: string) => t.fetch("/api/v1/comparisons/close", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${writer.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ comparison_id: comparisonId }),
    });

    const responses = await Promise.all([
      close("not-a-convex-id"),
      close(String(inaccessible.missingId)),
      close(String(inaccessible.crossProjectId)),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(404);
      expect(await json(response)).toEqual({ error: "Comparison not found" });
    }
    const crossProject = await t.run(async (ctx) =>
      await ctx.db.get(inaccessible.crossProjectId)
    );
    expect(crossProject).toMatchObject({
      status: "open",
      caseCount: 2,
      judgmentCount: 1,
    });
    expect(crossProject?.closedAt).toBeUndefined();
  });

  test("rejects draft and importing lifecycle states without changing them", async () => {
    const { t, ids, asOwner } = await seed();
    const campaigns = await t.run(async (ctx) => ({
      draft: await ctx.db.insert("comparisonCampaigns", {
        projectId: ids.project,
        name: "Draft fixture",
        status: "draft",
        shareToken: "PRIVATE-DRAFT-SHARE",
        importKey: "draft-fixture",
        caseCount: 3,
        judgmentCount: 2,
        createdById: ids.owner,
        createdAt: 1,
      }),
      importing: await ctx.db.insert("comparisonCampaigns", {
        projectId: ids.project,
        name: "Importing fixture",
        status: "importing",
        shareToken: "PRIVATE-IMPORTING-SHARE",
        importKey: "importing-fixture",
        caseCount: 0,
        judgmentCount: 0,
        createdById: ids.owner,
        createdAt: 1,
      }),
    }));
    const writer = await asOwner.mutation(api.ingestTokens.issueIngestToken, {
      projectId: ids.project,
      label: "lifecycle-writer",
      scopes: ["reviews:write"],
    });
    const close = (comparisonId: string) => t.fetch("/api/v1/comparisons/close", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${writer.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ comparison_id: comparisonId }),
    });

    for (const comparisonId of [campaigns.draft, campaigns.importing]) {
      const response = await close(String(comparisonId));
      expect(response.status).toBe(409);
      expect(await json(response)).toEqual({ error: "Comparison is not open" });
    }
    const unchanged = await t.run(async (ctx) => ({
      draft: await ctx.db.get(campaigns.draft),
      importing: await ctx.db.get(campaigns.importing),
    }));
    expect(unchanged.draft).toMatchObject({
      status: "draft",
      caseCount: 3,
      judgmentCount: 2,
      shareToken: "PRIVATE-DRAFT-SHARE",
    });
    expect(unchanged.importing).toMatchObject({
      status: "importing",
      shareToken: "PRIVATE-IMPORTING-SHARE",
    });
    expect(unchanged.draft?.closedAt).toBeUndefined();
    expect(unchanged.importing?.closedAt).toBeUndefined();
  });

  test("accepts only the strict comparison close JSON body", async () => {
    const { t, ids, asOwner } = await seed();
    const writer = await asOwner.mutation(api.ingestTokens.issueIngestToken, {
      projectId: ids.project,
      label: "strict-body-writer",
      scopes: ["reviews:write"],
    });
    const post = (body: string, extraHeaders: Record<string, string> = {}) =>
      t.fetch("/api/v1/comparisons/close", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${writer.token}`,
          "Content-Type": "application/json",
          ...extraHeaders,
        },
        body,
      });

    for (const invalidBody of [
      "",
      "not-json",
      "null",
      "[]",
      "{}",
      JSON.stringify({ comparisonId: "x" }),
      JSON.stringify({ comparison_id: "x", project_id: ids.project }),
    ]) {
      expect((await post(invalidBody)).status).toBe(400);
    }
    expect((await post(JSON.stringify({ comparison_id: 42 }))).status).toBe(404);
    expect((await post(
      JSON.stringify({ comparison_id: "x" }),
      { "Content-Length": String(256 * 1024 + 1) },
    )).status).toBe(413);
    expect((await post(JSON.stringify({ comparison_id: "x".repeat(256 * 1024) }))).status)
      .toBe(413);
  });

  test("racing replays converge without duplicate resources or orphaned blobs", async () => {
    const { t, ids, asOwner } = await seed();
    const issued = await asOwner.mutation(api.ingestTokens.issueIngestToken, {
      projectId: ids.project,
      label: "automation",
      scopes: ["traces:write", "reviews:write"],
    });
    const path = "/api/v1/comparisons?name=Concurrent";
    const responses = await Promise.all([
      t.fetch(path, { method: "POST", headers: headers(issued.token), body: pairedCsv }),
      t.fetch(path, { method: "POST", headers: headers(issued.token), body: pairedCsv }),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const receipts = await Promise.all(responses.map(json));
    expect(receipts[0]?.comparison_id).toBe(receipts[1]?.comparison_id);
    expect(receipts[0]?.review_url).toBe(receipts[1]?.review_url);

    const resources = await t.run(async (ctx) => {
      const campaigns = await ctx.db.query("comparisonCampaigns").collect();
      const traces = await ctx.db.query("agentTraces").collect();
      const steps = await ctx.db.query("agentTraceSteps").collect();
      const matchups = await ctx.db.query("agentTraceMatchups").collect();
      const stored = await ctx.db.system.query("_storage").collect();
      const referenced = new Set<string>();
      for (const campaign of campaigns) {
        if (campaign.rawPayloadStorageId) referenced.add(String(campaign.rawPayloadStorageId));
      }
      for (const trace of traces) {
        if (trace.finalAnswerStorageId) referenced.add(String(trace.finalAnswerStorageId));
        if (trace.finalAnswerBlindStorageId) referenced.add(String(trace.finalAnswerBlindStorageId));
      }
      for (const step of steps) {
        if (step.fullBodyStorageId) referenced.add(String(step.fullBodyStorageId));
        if (step.blindBodyStorageId) referenced.add(String(step.blindBodyStorageId));
      }
      return {
        campaigns: campaigns.length,
        traces: traces.length,
        matchups: matchups.length,
        stored: stored.map((row) => String(row._id)).sort(),
        referenced: [...referenced].sort(),
      };
    });
    expect(resources).toMatchObject({ campaigns: 1, traces: 2, matchups: 1 });
    expect(resources.stored).toEqual(resources.referenced);
  });

  test("rejects invalid names, media types, UTF-8, CSV rows, and oversized bodies before persistence", async () => {
    const { t, ids, asOwner } = await seed();
    const issued = await asOwner.mutation(api.ingestTokens.issueIngestToken, {
      projectId: ids.project,
      label: "automation",
      scopes: ["traces:write", "reviews:write"],
    });
    const post = (
      path: string,
      body: BodyInit,
      requestHeaders: Record<string, string> = headers(issued.token),
    ) => t.fetch(path, { method: "POST", headers: requestHeaders, body });

    expect((await post("/api/v1/comparisons", pairedCsv)).status).toBe(400);
    expect((await post(
      `/api/v1/comparisons?name=${"x".repeat(121)}`,
      pairedCsv,
    )).status).toBe(400);
    expect((await post(
      "/api/v1/comparisons?name=Synthetic",
      pairedCsv,
      { Authorization: `Bearer ${issued.token}`, "Content-Type": "application/json" },
    )).status).toBe(415);
    expect((await post(
      "/api/v1/comparisons?name=Synthetic",
      new Uint8Array([0xff]),
    )).status).toBe(400);
    expect((await post(
      "/api/v1/comparisons?name=Synthetic",
      "case_id,context,candidate_a,candidate_b\ncase-1,\"unterminated",
    )).status).toBe(400);
    const invalidSentinel = "PRIVATE-INVALID-CSV-CONTENT";
    const invalid = await post(
      "/api/v1/comparisons?name=Synthetic",
      `case_id,context,candidate_a,candidate_b\ncase-1,${invalidSentinel},,response`,
    );
    expect(invalid.status).toBe(400);
    expect(JSON.stringify(await json(invalid))).not.toContain(invalidSentinel);
    expect((await post(
      "/api/v1/comparisons?name=Synthetic",
      "",
    )).status).toBe(400);
    expect((await post(
      "/api/v1/comparisons?name=Synthetic",
      pairedCsv,
      {
        ...headers(issued.token),
        "Content-Length": String(8 * 1024 * 1024 + 1),
      },
    )).status).toBe(413);
    const oversized = `${pairedCsv}${"x".repeat(8 * 1024 * 1024)}`;
    expect((await post(
      "/api/v1/comparisons?name=Synthetic",
      oversized,
    )).status).toBe(413);

    const persisted = await t.run(async (ctx) => ({
      campaigns: (await ctx.db.query("comparisonCampaigns").collect()).length,
      traces: (await ctx.db.query("agentTraces").collect()).length,
      matchups: (await ctx.db.query("agentTraceMatchups").collect()).length,
      storage: (await ctx.db.system.query("_storage").collect()).length,
    }));
    expect(persisted).toEqual({ campaigns: 0, traces: 0, matchups: 0, storage: 0 });
  });

  test("derives tenancy from each token and rejects a revoked token", async () => {
    const { t, ids, asOwner } = await seed();
    const first = await asOwner.mutation(api.ingestTokens.issueIngestToken, {
      projectId: ids.project,
      label: "first",
      scopes: ["traces:write", "reviews:write"],
    });
    const otherProject = await t.run(async (ctx) => {
      const sourceProject = await ctx.db.get(ids.project);
      if (!sourceProject) throw new Error("Missing project");
      const project = await ctx.db.insert("projects", {
        organizationId: sourceProject.organizationId,
        name: "Other",
        createdById: ids.owner,
      });
      await ctx.db.insert("projectCollaborators", {
        projectId: project,
        userId: ids.owner,
        role: "owner",
        invitedById: ids.owner,
        invitedAt: 1,
      });
      return project;
    });
    const second = await asOwner.mutation(api.ingestTokens.issueIngestToken, {
      projectId: otherProject,
      label: "second",
      scopes: ["traces:write", "reviews:write"],
    });
    const path = "/api/v1/comparisons?name=Synthetic";
    const firstResponse = await t.fetch(path, {
      method: "POST",
      headers: headers(first.token),
      body: pairedCsv,
    });
    const secondResponse = await t.fetch(path, {
      method: "POST",
      headers: headers(second.token),
      body: pairedCsv,
    });
    expect(firstResponse.status).toBe(200);
    expect(secondResponse.status).toBe(200);
    expect((await json(firstResponse)).comparison_id)
      .not.toBe((await json(secondResponse)).comparison_id);
    const tenants = await t.run(async (ctx) => ({
      campaigns: (await ctx.db.query("comparisonCampaigns").collect())
        .map((campaign) => campaign.projectId),
      traces: (await ctx.db.query("agentTraces").collect())
        .map((trace) => trace.projectId),
    }));
    expect(new Set(tenants.campaigns)).toEqual(new Set([ids.project, otherProject]));
    expect(tenants.traces.filter((projectId) => projectId === ids.project)).toHaveLength(2);
    expect(tenants.traces.filter((projectId) => projectId === otherProject)).toHaveLength(2);

    const listed = await asOwner.query(api.ingestTokens.listIngestTokens, {
      projectId: ids.project,
    });
    const firstTokenId = listed.find((row) => row.label === "first")?._id;
    if (!firstTokenId) throw new Error("Missing token");
    await asOwner.mutation(api.ingestTokens.revokeIngestToken, {
      tokenId: firstTokenId,
    });
    const revoked = await t.fetch(path, {
      method: "POST",
      headers: headers(first.token),
      body: pairedCsv,
    });
    expect(revoked.status).toBe(401);
    expect(JSON.stringify(await json(revoked))).not.toContain(first.token);
  });
});
