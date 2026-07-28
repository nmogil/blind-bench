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
