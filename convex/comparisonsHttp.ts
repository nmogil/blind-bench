/** Public HTTP boundary for token-authenticated paired-comparison imports. */
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import {
  ComparisonImportError,
  importPairedComparisonCsv,
  PAIRED_COMPARISON_CSV_MAX_BYTES,
} from "./comparisonCampaigns";
import { json } from "./otlpIngest";

function apiToken(req: Request): string | null {
  const authorization = req.headers.get("authorization");
  if (authorization?.toLowerCase().startsWith("bearer ")) {
    return authorization.slice(7).trim() || null;
  }
  return req.headers.get("x-blindbench-api-token")?.trim() || null;
}

function comparisonName(req: Request): string | null {
  const name = new URL(req.url).searchParams.get("name")?.trim() ?? "";
  return name.length >= 1 && name.length <= 120 ? name : null;
}

function acceptsCsv(req: Request): boolean {
  const mediaType = req.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  return mediaType === "text/csv";
}

async function readCsv(req: Request): Promise<
  | { readonly ok: true; readonly csv: string }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string }
> {
  const declaredLength = Number(req.headers.get("content-length"));
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > PAIRED_COMPARISON_CSV_MAX_BYTES
  ) {
    return { ok: false, status: 413, error: "Payload too large" };
  }
  let bytes: ArrayBuffer;
  try {
    bytes = await req.arrayBuffer();
  } catch {
    return { ok: false, status: 400, error: "Could not read CSV body" };
  }
  if (bytes.byteLength > PAIRED_COMPARISON_CSV_MAX_BYTES) {
    return { ok: false, status: 413, error: "Payload too large" };
  }
  try {
    return {
      ok: true,
      csv: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    };
  } catch {
    return { ok: false, status: 400, error: "CSV body must be valid UTF-8" };
  }
}

function siteUrl(): string {
  const configured = process.env.SITE_URL?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === "https:") return parsed.toString().replace(/\/+$/, "");
    } catch {
      // Fall through to the fixed public HTTPS origin.
    }
  }
  return "https://blindbench.dev";
}

/** POST /api/v1/comparisons. */
export const createComparisonHandler = httpAction(async (ctx, req) => {
  const token = apiToken(req);
  if (!token) return json({ error: "Missing API token" }, 401);
  const principal = await ctx.runQuery(internal.otlpIngest.resolveIngestToken, {
    token,
  });
  if (!principal) return json({ error: "Invalid or revoked API token" }, 401);
  if (
    !principal.scopes.includes("traces:write") ||
    !principal.scopes.includes("reviews:write")
  ) {
    return json({ error: "Token lacks required comparison scopes" }, 403);
  }

  const name = comparisonName(req);
  if (!name) return json({ error: "name must be 1 to 120 characters" }, 400);
  if (!acceptsCsv(req)) {
    return json({ error: "Content-Type must be text/csv" }, 415);
  }
  const body = await readCsv(req);
  if (!body.ok) return json({ error: body.error }, body.status);

  try {
    const result = await importPairedComparisonCsv(ctx, {
      projectId: principal.projectId,
      actorUserId: principal.createdById,
      name,
      csv: body.csv,
      open: true,
    });
    await ctx.runMutation(internal.otlpIngest.touchIngestToken, { token });
    return json({
      comparison_id: result.campaignId,
      status: result.status,
      case_count: result.caseCount,
      imported_cases: result.importedCases,
      deduped: result.deduped,
      review_url: `${siteUrl()}/review/campaign/${result.shareToken}`,
    }, 200);
  } catch (cause: unknown) {
    if (cause instanceof ComparisonImportError) {
      return json({ error: cause.message }, cause.status);
    }
    return json({ error: "Comparison could not be imported" }, 500);
  }
});
