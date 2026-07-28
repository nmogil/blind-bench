import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parseArgs, runCli } from "./blindbench";

function harness(responses: ReadonlyArray<{ readonly status?: number; readonly body: unknown }>) {
  const output: string[] = [];
  const errors: string[] = [];
  const requests: Array<{ readonly url: string; readonly init?: RequestInit }> = [];
  let index = 0;
  const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    requests.push({ url: String(input), init });
    const next = responses[index];
    index++;
    if (!next) throw new Error("Unexpected request");
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200, headers: { "Content-Type": "application/json" } });
  };
  return {
    output,
    errors,
    requests,
    fetcher,
    io: { out: (text: string) => output.push(text), error: (text: string) => errors.push(text) },
    env: { BLINDBENCH_URL: "http://127.0.0.1:9000/", BLINDBENCH_API_TOKEN: "secret-api-token" },
  };
}

describe("Blind Bench customer CLI", () => {
  test("prints help and rejects arguments deterministically", () => {
    expect(parseArgs(["--help"])).toMatchObject({ ok: true, command: { kind: "help" } });
    expect(parseArgs(["comparison-upload", "paired.csv", "--name", "Synthetic comparison"]))
      .toMatchObject({
        ok: true,
        command: {
          kind: "comparison-upload",
          path: "paired.csv",
          name: "Synthetic comparison",
        },
      });
    expect(parseArgs(["comparison-close", "--comparison-id", "comparison-1"]))
      .toEqual({
        ok: true,
        command: { kind: "comparison-close", comparisonId: "comparison-1" },
      });
    expect(parseArgs(["comparison-close", "--comparison-id", "one", "--comparison-id", "two"]))
      .toEqual({ ok: false, error: "Duplicate argument: --comparison-id" });
    expect(parseArgs(["comparison-close"]))
      .toEqual({ ok: false, error: "comparison-close requires --comparison-id" });
    expect(parseArgs(["create", "--name", "Example"])).toEqual({ ok: false, error: "create requires --idempotency-key" });
    expect(parseArgs(["status", "--review-id", "one", "--review-id", "two"])).toEqual({ ok: false, error: "Duplicate argument: --review-id" });
    expect(parseArgs(["close", "--unknown", "x"])).toEqual({ ok: false, error: "Unknown argument: --unknown" });
  });

  test("uploads a synthetic eval-record without echoing the token or record content", async () => {
    const dir = await mkdtemp(join(tmpdir(), "blindbench-cli-"));
    const path = join(dir, "record.json");
    const sentinel = "PRIVATE-SYNTHETIC-CONTENT";
    await writeFile(path, JSON.stringify({ version: "1", id: "synthetic-1", input: { messages: [{ role: "user", content: sentinel }] }, output: { content: "Synthetic answer" } }));
    const h = harness([{ body: { imported: 1, deduped: 0, invalid: 0, truncated: false, malicious: sentinel } }]);
    expect(await runCli(["upload", path], h.env, h.io, h.fetcher)).toBe(0);
    expect(h.requests[0]?.url).toBe("http://127.0.0.1:9000/ingest/v1/traces");
    expect(h.requests[0]?.init?.body).toContain(sentinel);
    const rendered = [...h.output, ...h.errors].join("\n");
    expect(rendered).toContain("imported=1");
    expect(rendered).not.toContain(sentinel);
    expect(rendered).not.toContain("secret-api-token");
  });

  test("uploads a paired CSV and prints only its content-free comparison receipt", async () => {
    const dir = await mkdtemp(join(tmpdir(), "blindbench-cli-"));
    const path = join(dir, "paired.csv");
    const sentinel = "PRIVATE-SYNTHETIC-CANDIDATE";
    await writeFile(path, [
      "case_id,context,candidate_a,candidate_b",
      `case-1,Synthetic context,Synthetic response,${sentinel}`,
    ].join("\n"));
    const h = harness([{ body: {
      comparison_id: "comparison-1",
      status: "open",
      case_count: 1,
      imported_cases: 1,
      deduped: false,
      review_url: "https://blindbench.dev/review/campaign/opaque",
      malicious: sentinel,
    } }]);

    expect(await runCli(
      ["comparison-upload", path, "--name", "Synthetic / comparison"],
      h.env,
      h.io,
      h.fetcher,
    )).toBe(0);
    expect(h.requests[0]?.url).toBe(
      "http://127.0.0.1:9000/api/v1/comparisons?name=Synthetic+%2F+comparison",
    );
    expect(h.requests[0]?.init?.headers).toMatchObject({
      Authorization: "Bearer secret-api-token",
      "Content-Type": "text/csv",
    });
    expect(h.requests[0]?.init?.body).toContain(sentinel);
    const rendered = [...h.output, ...h.errors].join("\n");
    expect(rendered).toContain("Comparison comparison-1 is open");
    expect(rendered).toContain("cases=1 imported=1 deduped=0");
    expect(rendered).toContain(
      "Reviewer URL: https://blindbench.dev/review/campaign/opaque",
    );
    expect(rendered).not.toContain(sentinel);
    expect(rendered).not.toContain("secret-api-token");
  });

  test("closes a comparison with an exact request and safe projected output", async () => {
    const sentinel = "PRIVATE-COMPARISON-CONTENT";
    const h = harness([{ body: {
      comparison_id: "comparison-1",
      status: "closed",
      case_count: 4,
      judgment_count: 3,
      share_token: "PRIVATE-SHARE-TOKEN",
      candidate: sentinel,
      reviewer: "PRIVATE-REVIEWER",
      note: "PRIVATE-NOTE",
    } }]);

    expect(await runCli(
      ["comparison-close", "--comparison-id", "comparison-1"],
      h.env,
      h.io,
      h.fetcher,
    )).toBe(0);
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]?.url).toBe(
      "http://127.0.0.1:9000/api/v1/comparisons/close",
    );
    expect(h.requests[0]?.init).toMatchObject({
      method: "POST",
      headers: {
        Authorization: "Bearer secret-api-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ comparison_id: "comparison-1" }),
    });
    expect(h.output).toEqual([
      "Comparison comparison-1 is closed: cases=4 judgments=3.",
    ]);
    const rendered = [...h.output, ...h.errors].join("\n");
    for (const privateValue of [
      sentinel,
      "PRIVATE-SHARE-TOKEN",
      "PRIVATE-REVIEWER",
      "PRIVATE-NOTE",
      "secret-api-token",
    ]) {
      expect(rendered).not.toContain(privateValue);
    }
  });

  test("comparison close failures redact provider bodies and unsafe responses", async () => {
    const failed = harness([{
      status: 409,
      body: { error: "PRIVATE-LIFECYCLE-DETAIL secret-api-token" },
    }]);
    expect(await runCli(
      ["comparison-close", "--comparison-id", "comparison-1"],
      failed.env,
      failed.io,
      failed.fetcher,
    )).toBe(1);
    expect(failed.output).toEqual([]);
    expect(failed.errors).toEqual([
      "Blind Bench request failed (HTTP 409).",
    ]);

    const malformed = harness([{
      body: {
        comparison_id: "comparison-1",
        status: "open",
        case_count: 1,
        judgment_count: 0,
        error: "PRIVATE-PROVIDER-CONTENT",
      },
    }]);
    expect(await runCli(
      ["comparison-close", "--comparison-id", "comparison-1"],
      malformed.env,
      malformed.io,
      malformed.fetcher,
    )).toBe(1);
    expect(malformed.output).toEqual([]);
    expect(malformed.errors).toEqual([
      "Blind Bench returned an invalid response.",
    ]);
    expect([...failed.errors, ...malformed.errors].join("\n"))
      .not.toContain("PRIVATE");
  });

  test("comparison upload failures never print CSV, token, path, or provider content", async () => {
    const dir = await mkdtemp(join(tmpdir(), "blindbench-cli-private-path-"));
    const path = join(dir, "private-paired.csv");
    const sentinel = "PRIVATE-SYNTHETIC-CANDIDATE";
    await writeFile(path, `case_id,context,candidate_a,candidate_b\ncase-1,context,a,${sentinel}`);
    const failed = harness([{
      status: 400,
      body: { error: `${sentinel} secret-api-token ${path}` },
    }]);
    expect(await runCli(
      ["comparison-upload", path, "--name", "Synthetic"],
      failed.env,
      failed.io,
      failed.fetcher,
    )).toBe(1);
    expect(failed.errors).toEqual(["Blind Bench request failed (HTTP 400)."]);
    const rendered = [...failed.output, ...failed.errors].join("\n");
    expect(rendered).not.toContain(sentinel);
    expect(rendered).not.toContain("secret-api-token");
    expect(rendered).not.toContain(path);

    const invalidUtf8Path = join(dir, "invalid.csv");
    await writeFile(invalidUtf8Path, new Uint8Array([0xff]));
    const invalidUtf8 = harness([]);
    expect(await runCli(
      ["comparison-upload", invalidUtf8Path, "--name", "Synthetic"],
      invalidUtf8.env,
      invalidUtf8.io,
      invalidUtf8.fetcher,
    )).toBe(2);
    expect(invalidUtf8.requests).toHaveLength(0);
    expect(invalidUtf8.errors).toEqual(["Could not read a valid UTF-8 paired CSV."]);
  });

  test("wraps create, status, and close with safe projected output", async () => {
    const h = harness([
      { body: { review_id: "review-1", status: "open", item_count: 2, review_url: "https://blindbench.dev/review/verdict/opaque", raw: "DO-NOT-PRINT" } },
      { body: { review_id: "review-1", status: "open", item_count: 2, judgment_count: 1, reviewed_item_count: 1, aggregate: { best: 1, acceptable: 0, weak: 0, disagreement: 0 }, comments: "DO-NOT-PRINT" } },
      { body: { review_id: "review-1", status: "closed", item_count: 2, judgment_count: 1, reviewed_item_count: 1, aggregate: { best: 1, acceptable: 0, weak: 0, disagreement: 0 } } },
    ]);
    expect(await runCli(["create", "--name", "Example", "--idempotency-key", "ci-1", "--trace-id", "trace-a", "--trace-id", "trace-b"], h.env, h.io, h.fetcher)).toBe(0);
    expect(await runCli(["status", "--review-id", "review-1"], h.env, h.io, h.fetcher)).toBe(0);
    expect(await runCli(["close", "--review-id", "review-1"], h.env, h.io, h.fetcher)).toBe(0);
    expect(h.requests.map((request) => request.url)).toEqual([
      "http://127.0.0.1:9000/api/v1/reviews",
      "http://127.0.0.1:9000/api/v1/reviews?id=review-1",
      "http://127.0.0.1:9000/api/v1/reviews/close",
    ]);
    const rendered = [...h.output, ...h.errors].join("\n");
    expect(rendered).toContain("Reviewer URL: https://blindbench.dev/review/verdict/opaque");
    expect(rendered).not.toContain("DO-NOT-PRINT");
    expect(rendered).not.toContain("secret-api-token");
  });

  test("HTTP failures never print response bodies", async () => {
    const h = harness([{ status: 400, body: { error: "PRIVATE-CONTENT secret-api-token" } }]);
    expect(await runCli(["status", "--review-id", "review-1"], h.env, h.io, h.fetcher)).toBe(1);
    expect(h.errors).toEqual(["Blind Bench request failed (HTTP 400)."]);
  });

  test("rejects insecure remote URLs and partial uploads", async () => {
    const insecure = harness([]);
    expect(await runCli(
      ["status", "--review-id", "review-1"],
      { ...insecure.env, BLINDBENCH_URL: "http://example.test" },
      insecure.io,
      insecure.fetcher,
    )).toBe(2);
    expect(insecure.requests).toHaveLength(0);

    const dir = await mkdtemp(join(tmpdir(), "blindbench-cli-"));
    const path = join(dir, "record.json");
    await writeFile(path, JSON.stringify({
      version: "1",
      input: { messages: [{ role: "user", content: "Synthetic" }] },
    }));
    const partial = harness([
      { body: { imported: 0, deduped: 0, invalid: 1, truncated: false } },
    ]);
    expect(await runCli(["upload", path], partial.env, partial.io, partial.fetcher)).toBe(1);
    expect(partial.errors).toEqual([
      "Blind Bench rejected or truncated part of the upload.",
    ]);
  });

  test("fails closed on malformed successful responses", async () => {
    const malformed = harness([{ body: {} }]);
    expect(await runCli(
      ["create", "--name", "Example", "--idempotency-key", "key", "--trace-id", "trace-a"],
      malformed.env,
      malformed.io,
      malformed.fetcher,
    )).toBe(1);
    expect(malformed.output).toEqual([]);
    expect(malformed.errors).toEqual(["Blind Bench returned an invalid response."]);
  });
});
