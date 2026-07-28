# Blind Bench customer automation API

Use this API to upload completed `eval-record` v1 artifacts, strict Harbor/Pi coding-run evidence, or paired-comparison CSVs and automate blind reviews without access to the Blind Bench backend repository.

## Prerequisite and authentication

A project owner or editor must currently issue the token in the Blind Bench app:

1. Open the project.
2. Go to **Settings → Data sources → Continuous ingest**.
3. Choose **Automation (ingest + manage reviews)**, issue the token, and copy it immediately. The full token is shown once; later lists show only a masked preview.

Send the token in either header:

```http
Authorization: Bearer $BLINDBENCH_API_TOKEN
```

or:

```http
x-blindbench-api-token: $BLINDBENCH_API_TOKEN
```

Tokens are project-scoped and use an exact capability allowlist:

| Scope | Allows |
|---|---|
| `traces:write` | Upload native `eval-record` v1, strict full-span eval runs, OTLP traces, or paired-comparison candidates |
| `reviews:write` | Create/open and close verdict reviews; close paired comparisons; open paired comparisons when combined with `traces:write` |
| `reviews:read` | Read management-safe review status |

The default **Ingest only** preset grants only `traces:write`. Tokens issued before scoped tokens existed are also ingest-only. Revocation immediately disables every endpoint.

Set the API base URL to the project's Convex HTTP Actions site, for example `https://example.convex.site`. This is the `.convex.site` URL, not `.convex.cloud`.

## Upload `eval-record` v1

```bash
curl -X POST "$BLINDBENCH_URL/ingest/v1/traces" \
  -H "Authorization: Bearer $BLINDBENCH_API_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary @eval-record.json
```

The endpoint accepts one record, a JSON array, or `{ "records": [...] }`. Its response is counts-only:

```json
{
  "traces": 1,
  "imported": 1,
  "deduped": 0,
  "steps": 2,
  "requestMissing": 0,
  "responseMissing": 0,
  "invalid": 0,
  "truncated": false
}
```

Keep the stable record/trace IDs used by your artifacts. Review creation resolves the resulting `agentTraces.traceId` values, not Blind Bench database IDs. For native records with `id: "case-123"`, the stable trace ID is `native-case-123`.

## Upload a Harbor/Pi full-span coding run

```bash
curl -X POST "$BLINDBENCH_URL/ingest/v1/eval-runs" \
  -H "Authorization: Bearer $BLINDBENCH_API_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary @harbor-evidence.json
```

This endpoint accepts exactly `{ "runs": [artifact, ...] }` with 1–50 strict `mogil.harbor-evidence` `1.0` artifacts and returns `{complete, imported, deduped, invalid}` counts. It validates chronological stable events, tool call/result linkage, termination, objective outcomes, reference/hash bindings, and coding evidence before reserving the batch. Raw evidence is retained privately and separately from the bounded blinded reviewer projection. See [`full-span-ingest.md`](./full-span-ingest.md) for the complete contract.

Keep `run.id` stable. Unlike native eval records, review creation uses this ID directly (for example `harbor-task-42`, not a prefixed ID).

## Upload and open a paired comparison

`POST /api/v1/comparisons` requires **both** `traces:write` and `reviews:write`. Legacy, ingest-only, and partial-scope tokens are rejected. The project and importing actor come from the token; the endpoint never accepts a project ID.

Pass the required 1–120 character comparison name in the non-secret `name` query parameter. Send the strict paired CSV as the raw UTF-8 `text/csv` body:

```bash
curl -X POST "$BLINDBENCH_URL/api/v1/comparisons?name=Baseline%20vs%20candidate" \
  -H "Authorization: Bearer $BLINDBENCH_API_TOKEN" \
  -H "Content-Type: text/csv" \
  --data-binary @paired-comparison.csv
```

Required columns are `case_id`, `context`, `candidate_a`, and `candidate_b`. The endpoint applies the same strict parser and exact 8 MiB UTF-8 limit as the browser importer. It retains the raw payload privately, materializes blinded candidate traces and matchups, and opens the completed comparison.

```json
{
  "comparison_id": "k57...",
  "status": "open",
  "case_count": 12,
  "imported_cases": 12,
  "deduped": false,
  "review_url": "https://blindbench.dev/review/campaign/opaque-token"
}
```

The receipt contains no CSV content or candidate provenance. SHA-256 idempotency is scoped to the token-derived project and the exact CSV bytes. Replaying the same CSV returns the same open comparison and reviewer URL with `"imported_cases": 0` and `"deduped": true`; it does not duplicate raw files, traces, or matchups. The same bytes uploaded with a token for another project create an independent comparison in that project.

## Close a paired comparison

`POST /api/v1/comparisons/close` requires `reviews:write`; `traces:write` is not required. The project comes only from the token. Send exactly one JSON field:

```bash
curl -X POST "$BLINDBENCH_URL/api/v1/comparisons/close" \
  -H "Authorization: Bearer $BLINDBENCH_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"comparison_id":"k57..."}'
```

```json
{
  "comparison_id": "k57...",
  "status": "closed",
  "case_count": 12,
  "judgment_count": 8
}
```

Closing an open comparison records its close time and prevents further judgments. Retrying an already closed comparison succeeds with the same safe receipt and does not replace the original close time. Draft or still-importing comparisons return HTTP `409`; malformed, nonexistent, and other-project IDs all return the same HTTP `404`. Closing never deletes or returns retained CSV, candidates, share tokens, provenance, reviewer identities, notes, or judgments.

## Create and open a review

`POST /api/v1/reviews` requires `reviews:write`.

```bash
curl -X POST "$BLINDBENCH_URL/api/v1/reviews" \
  -H "Authorization: Bearer $BLINDBENCH_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Release candidate review",
    "instructions": "Judge correctness and completeness.",
    "trace_ids": ["native-case-123", "native-case-124"],
    "idempotency_key": "release-2026-07-11"
  }'
```

All trace IDs must resolve to ready runs in the token's project. A review contains 1–50 unique runs. Creation opens the review immediately.

```json
{
  "review_id": "k57...",
  "status": "open",
  "item_count": 2,
  "review_url": "https://blindbench.dev/review/verdict/opaque-token"
}
```

Give `review_url` to reviewers. The share token is deliberately not returned as a separate field.

`idempotency_key` is scoped to the project. Retrying an identical request with the same key returns the same review and URL. Reusing the key with a different name, instructions, or trace list returns HTTP `409`.

## Read safe status

`GET /api/v1/reviews?id=<review_id>` requires `reviews:read`.

```bash
curl "$BLINDBENCH_URL/api/v1/reviews?id=k57..." \
  -H "Authorization: Bearer $BLINDBENCH_API_TOKEN"
```

```json
{
  "review_id": "k57...",
  "status": "open",
  "item_count": 2,
  "judgment_count": 3,
  "reviewed_item_count": 2,
  "aggregate": {
    "best": 1,
    "acceptable": 1,
    "weak": 1,
    "insufficient_evidence": 0,
    "disagreement": 1
  }
}
```

`aggregate.insufficient_evidence` counts explicit evidence-limitation judgments; these are separate from task-success verdicts. `aggregate.disagreement` counts reviewed runs that received more than one distinct verdict. This management projection never includes prompts, outputs, instructions, comments, reviewer names, model/harness/source provenance, source IDs, run IDs, or the share token.

## Close a review

`POST /api/v1/reviews/close` requires `reviews:write`.

```bash
curl -X POST "$BLINDBENCH_URL/api/v1/reviews/close" \
  -H "Authorization: Bearer $BLINDBENCH_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"review_id":"k57..."}'
```

The response has the same safe shape as status with `"status": "closed"`. Closing an already closed review succeeds and returns the same state. A closed review preserves submitted judgments and accepts no new ones.

## CLI

The repository includes a standalone, dependency-light TypeScript CLI. It imports no Convex backend modules and can be copied into an independent package with a TypeScript runner.

```bash
export BLINDBENCH_URL="https://example.convex.site"
export BLINDBENCH_API_TOKEN="..."

npm run blindbench -- --help
npm run blindbench -- upload ./eval-record.json
npm run blindbench -- comparison-upload ./paired-comparison.csv \
  --name "Baseline vs candidate"
npm run blindbench -- comparison-close --comparison-id 'k57...'
npm run blindbench -- create \
  --name "Release candidate review" \
  --instructions "Judge correctness and completeness." \
  --idempotency-key "release-2026-07-11" \
  --trace-id native-case-123 \
  --trace-id native-case-124
npm run blindbench -- status --review-id 'k57...'
npm run blindbench -- close --review-id 'k57...'
```

The CLI never prints the API token, CSV content, raw artifact records, or provider error bodies. Tokens are read only from `BLINDBENCH_API_TOKEN`; CSV contents are read from disk and never enter argv. Upload output is counts-only; review and comparison-close output is restricted to IDs and safe status/counts (plus reviewer URLs only for create/open commands).

## Errors and limits

All endpoint errors are JSON: `{ "error": "..." }`.

| HTTP status | Meaning |
|---|---|
| `400` | Invalid request fields, name, UTF-8, JSON, CSV, or duplicate trace ID |
| `401` | Missing, invalid, or revoked token |
| `403` | Token lacks the exact required scope |
| `404` | Review, comparison, or trace is absent from the token's project; malformed comparison IDs and cross-project IDs use this same response |
| `409` | Trace is not ready, idempotency conflict, or invalid lifecycle transition |
| `413` | JSON/CSV request body is too large or more than 50 trace IDs were supplied |
| `415` | Comparison upload is missing `Content-Type: text/csv` |

Automation API endpoints do not expose wildcard CORS headers. Call them from server-side automation or the CLI, not untrusted browser code.
