/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V4 */
import { useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

interface FormatAwareComparisonProps {
  readonly firstLabel: string;
  readonly firstContent: string;
  readonly secondLabel: string;
  readonly secondContent: string;
}

type JsonObject = { readonly [key: string]: JsonValue };
type JsonValue = null | boolean | number | string | ReadonlyArray<JsonValue> | JsonObject;

type JsonParseResult =
  | { readonly ok: true; readonly value: JsonValue }
  | { readonly ok: false };

type ContentFormat =
  | { readonly kind: "json"; readonly label: "Structured JSON"; readonly value: JsonValue }
  | { readonly kind: "markdown"; readonly label: "Markdown" }
  | { readonly kind: "code"; readonly label: "Code" }
  | { readonly kind: "text"; readonly label: "Plain text" };

const FAILED_JSON_PARSE: JsonParseResult = { ok: false };

function parseJsonValue(input: unknown): JsonParseResult {
  if (
    input === null
    || typeof input === "boolean"
    || typeof input === "number"
    || typeof input === "string"
  ) {
    return { ok: true, value: input };
  }

  if (Array.isArray(input)) {
    const values: JsonValue[] = [];
    for (const item of input) {
      const parsed = parseJsonValue(item);
      if (!parsed.ok) return FAILED_JSON_PARSE;
      values.push(parsed.value);
    }
    return { ok: true, value: values };
  }

  if (typeof input !== "object") return FAILED_JSON_PARSE;

  const record: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(input)) {
    const parsed = parseJsonValue(value);
    if (!parsed.ok) return FAILED_JSON_PARSE;
    record[key] = parsed.value;
  }
  return { ok: true, value: record };
}

function parseJsonDocument(source: string): JsonValue | null {
  const trimmed = source.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return null;

  try {
    const decoded: unknown = JSON.parse(trimmed);
    const parsed = parseJsonValue(decoded);
    if (!parsed.ok) return null;
    return parsed.value;
  } catch {
    return null;
  }
}

function looksLikeMarkdown(source: string): boolean {
  return /(^|\n)\s{0,3}(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|```|~~~)/m.test(source)
    || /\[[^\]]+\]\([^)]+\)/.test(source)
    || /(^|\n)\|.+\|\s*(\n|$)/m.test(source);
}

function looksLikeCode(source: string): boolean {
  const trimmed = source.trim();
  if (!trimmed.includes("\n")) return false;

  const signals = [
    /^#!\//,
    /(^|\n)\s*(import|export)\s/m,
    /(^|\n)\s*(const|let|var|function|class|interface|type)\s/m,
    /(^|\n)\s*(def|class|from|import)\s+[A-Za-z_]/m,
    /(^|\n)\s+(return|yield|raise|pass)\b/m,
    /=>|\basync\s+function\b/,
    /[{}][;,]?\s*(\n|$)/m,
    /(^|\n)\s*<\/?[A-Za-z][^>]*>/m,
    /(^|\n)\s*[A-Za-z_$][\w$]*\s*\([^)]*\)\s*[:{]/m,
  ].filter((pattern) => pattern.test(trimmed)).length;

  return signals >= 2;
}

function classifyContent(source: string): ContentFormat {
  const json = parseJsonDocument(source);
  if (json !== null) return { kind: "json", label: "Structured JSON", value: json };
  if (/(^|\n)\s{0,3}(```|~~~)/m.test(source)) return { kind: "markdown", label: "Markdown" };
  if (looksLikeCode(source)) return { kind: "code", label: "Code" };
  if (looksLikeMarkdown(source)) return { kind: "markdown", label: "Markdown" };
  return { kind: "text", label: "Plain text" };
}

function humanize(value: string): string {
  const spaced = value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  if (!spaced) return "Unnamed field";
  return `${spaced.charAt(0).toUpperCase()}${spaced.slice(1).toLowerCase()}`;
}

function isJsonArray(value: JsonValue | undefined): value is ReadonlyArray<JsonValue> {
  return Array.isArray(value);
}

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return value !== undefined && value !== null && typeof value === "object" && !isJsonArray(value);
}

function hasJsonKey(value: JsonObject, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function jsonEqual(first: JsonValue | undefined, second: JsonValue | undefined): boolean {
  if (first === second) return true;
  if (first === undefined || second === undefined) return false;
  if (isJsonArray(first) || isJsonArray(second)) {
    if (!isJsonArray(first) || !isJsonArray(second) || first.length !== second.length) return false;
    return first.every((item, index) => jsonEqual(item, second[index]));
  }
  if (isJsonObject(first) || isJsonObject(second)) {
    if (!isJsonObject(first) || !isJsonObject(second)) return false;
    const firstKeys = Object.keys(first);
    const secondKeys = Object.keys(second);
    if (firstKeys.length !== secondKeys.length) return false;
    return firstKeys.every((key) => hasJsonKey(second, key) && jsonEqual(first[key], second[key]));
  }
  return false;
}

function JsonValueView({ value, missing = false }: { readonly value?: JsonValue; readonly missing?: boolean }) {
  if (missing || value === undefined) return <span className="text-muted-foreground">Not provided</span>;
  if (value === null) return <span className="text-muted-foreground">Null</span>;
  if (typeof value === "boolean") {
    return <span className="inline-flex rounded-md border bg-muted/40 px-2 py-0.5 text-xs font-medium">{value ? "Yes" : "No"}</span>;
  }
  if (typeof value === "number") {
    const displayValue = Number.isInteger(value) ? value.toLocaleString() : String(value);
    return <span className="tabular-nums">{displayValue}</span>;
  }
  if (typeof value === "string") {
    if (!value) return <span className="text-muted-foreground">Empty</span>;
    return <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{value}</span>;
  }
  if (isJsonArray(value)) {
    if (value.length === 0) return <span className="text-muted-foreground">None</span>;
    return (
      <ol className="space-y-2 pl-5 marker:text-muted-foreground">
        {value.map((item, index) => (
          <li key={index} className="pl-1">
            {isJsonObject(item) ? (
              <details className="group">
                <summary className="cursor-pointer font-medium marker:text-muted-foreground">Item {index + 1}</summary>
                <div className="mt-2 border-s ps-3"><SingleJsonObject value={item} /></div>
              </details>
            ) : <JsonValueView value={item} />}
          </li>
        ))}
      </ol>
    );
  }
  return <SingleJsonObject value={value} />;
}

function SingleJsonObject({ value }: { readonly value: JsonObject }) {
  return (
    <dl className="divide-y divide-border/70">
      {Object.entries(value).map(([key, item]) => (
        <div key={key} className="py-2 first:pt-0 last:pb-0">
          <dt className="text-xs font-medium text-muted-foreground">{humanize(key)}</dt>
          <dd className="mt-1 text-sm leading-6"><JsonValueView value={item} /></dd>
        </div>
      ))}
    </dl>
  );
}

function JsonObjectRows({
  first,
  second,
  firstLabel,
  secondLabel,
  depth,
}: {
  readonly first?: JsonObject;
  readonly second?: JsonObject;
  readonly firstLabel: string;
  readonly secondLabel: string;
  readonly depth: number;
}) {
  const keys = [...new Set([...Object.keys(first ?? {}), ...Object.keys(second ?? {})])];

  return keys.map((key) => {
    const firstHasKey = first !== undefined && hasJsonKey(first, key);
    const secondHasKey = second !== undefined && hasJsonKey(second, key);
    const firstValue = firstHasKey ? first[key] : undefined;
    const secondValue = secondHasKey ? second[key] : undefined;
    const firstObject = isJsonObject(firstValue) ? firstValue : undefined;
    const secondObject = isJsonObject(secondValue) ? secondValue : undefined;
    const comparableObjects = (firstObject !== undefined || secondObject !== undefined)
      && (firstObject !== undefined || !firstHasKey)
      && (secondObject !== undefined || !secondHasKey);

    if (comparableObjects) {
      const fieldCount = new Set([
        ...Object.keys(firstObject ?? {}),
        ...Object.keys(secondObject ?? {}),
      ]).size;
      return (
        <details key={key} open={depth === 0} className="border-b last:border-b-0">
          <summary className="cursor-pointer px-4 py-3 font-medium outline-none hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-5">
            <span>{humanize(key)}</span>
            <span className="ms-2 text-xs font-normal text-muted-foreground">{fieldCount} field{fieldCount === 1 ? "" : "s"}</span>
          </summary>
          <div className="border-t bg-muted/[0.12] ps-3 sm:ps-5">
            <JsonObjectRows first={firstObject} second={secondObject} firstLabel={firstLabel} secondLabel={secondLabel} depth={depth + 1} />
          </div>
        </details>
      );
    }

    const different = !jsonEqual(firstValue, secondValue);
    return (
      <div key={key} className={`border-b last:border-b-0 ${different ? "bg-primary/[0.035]" : ""}`}>
        <div className="flex min-w-0 items-center gap-2 px-4 pt-3 text-xs font-medium text-muted-foreground sm:px-5">
          <span className="[overflow-wrap:anywhere]">{humanize(key)}</span>
          {different && <span className="rounded border px-1.5 py-0.5 text-[10px] font-normal uppercase tracking-wide">Different</span>}
        </div>
        <div className="grid min-w-0 md:grid-cols-2">
          <div className="min-w-0 px-4 pb-4 pt-2 text-sm leading-6 sm:px-5">
            <p className="mb-1 text-[11px] font-medium text-muted-foreground md:hidden">{firstLabel}</p>
            <JsonValueView value={firstValue} missing={!firstHasKey} />
          </div>
          <div className="min-w-0 border-t px-4 pb-4 pt-2 text-sm leading-6 md:border-s md:border-t-0 sm:px-5">
            <p className="mb-1 text-[11px] font-medium text-muted-foreground md:hidden">{secondLabel}</p>
            <JsonValueView value={secondValue} missing={!secondHasKey} />
          </div>
        </div>
      </div>
    );
  });
}

function ReadableJsonComparison({
  firstLabel,
  first,
  secondLabel,
  second,
}: {
  readonly firstLabel: string;
  readonly first: JsonValue;
  readonly secondLabel: string;
  readonly second: JsonValue;
}) {
  const firstObject = isJsonObject(first) ? first : undefined;
  const secondObject = isJsonObject(second) ? second : undefined;

  return (
    <div>
      <ComparisonColumnHeadings firstLabel={firstLabel} secondLabel={secondLabel} />
      {firstObject !== undefined || secondObject !== undefined ? (
        <JsonObjectRows first={firstObject} second={secondObject} firstLabel={firstLabel} secondLabel={secondLabel} depth={0} />
      ) : (
        <div className="grid md:grid-cols-2">
          <div className="min-w-0 p-4 text-sm leading-6 sm:p-5"><p className="mb-1 text-[11px] font-medium text-muted-foreground md:hidden">{firstLabel}</p><JsonValueView value={first} /></div>
          <div className="min-w-0 border-t p-4 text-sm leading-6 md:border-s md:border-t-0 sm:p-5"><p className="mb-1 text-[11px] font-medium text-muted-foreground md:hidden">{secondLabel}</p><JsonValueView value={second} /></div>
        </div>
      )}
    </div>
  );
}

function ComparisonColumnHeadings({ firstLabel, secondLabel }: { readonly firstLabel: string; readonly secondLabel: string }) {
  return (
    <div className="grid border-b bg-background md:sticky md:top-0 md:z-10 md:grid-cols-2">
      <div className="px-4 py-3 text-sm font-semibold sm:px-5">{firstLabel}</div>
      <div className="border-t px-4 py-3 text-sm font-semibold md:border-s md:border-t-0 sm:px-5">{secondLabel}</div>
    </div>
  );
}

function MarkdownView({ source }: { readonly source: string }) {
  return (
    <div className="space-y-3 text-[0.9375rem] leading-7 [overflow-wrap:anywhere] [&_blockquote]:border-s-2 [&_blockquote]:border-border [&_blockquote]:ps-4 [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:font-semibold [&_hr]:border-border [&_li]:my-1 [&_ol]:list-decimal [&_ol]:ps-5 [&_p]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-4 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_table]:text-sm [&_td]:border [&_td]:p-2 [&_th]:border [&_th]:bg-muted [&_th]:p-2 [&_ul]:list-disc [&_ul]:ps-5">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ children, href }) => <span>{children}{href ? <span className="text-muted-foreground"> ({href})</span> : null}</span>,
          img: ({ alt }) => <span className="text-muted-foreground">[Image omitted{alt ? `: ${alt}` : ""}]</span>,
        }}
      >
        {source}
      </Markdown>
    </div>
  );
}

function FormattedContent({ source, format }: { readonly source: string; readonly format: ContentFormat }) {
  if (format.kind === "markdown") return <MarkdownView source={source} />;
  if (format.kind === "code") {
    return <pre className="max-w-full overflow-x-auto whitespace-pre text-sm leading-6"><code>{source}</code></pre>;
  }
  if (format.kind === "json") return <JsonValueView value={format.value} />;
  return <div className="max-w-[75ch] whitespace-pre-wrap text-[0.9375rem] leading-7 [overflow-wrap:anywhere]">{source}</div>;
}

function SideBySideContent({
  firstLabel,
  firstContent,
  firstFormat,
  secondLabel,
  secondContent,
  secondFormat,
}: {
  readonly firstLabel: string;
  readonly firstContent: string;
  readonly firstFormat: ContentFormat;
  readonly secondLabel: string;
  readonly secondContent: string;
  readonly secondFormat: ContentFormat;
}) {
  return (
    <div>
      <ComparisonColumnHeadings firstLabel={firstLabel} secondLabel={secondLabel} />
      <div className="grid min-w-0 md:grid-cols-2">
        <OutputColumn format={firstFormat}><FormattedContent source={firstContent} format={firstFormat} /></OutputColumn>
        <OutputColumn format={secondFormat} divided><FormattedContent source={secondContent} format={secondFormat} /></OutputColumn>
      </div>
    </div>
  );
}

function OutputColumn({ children, format, divided = false }: { readonly children: ReactNode; readonly format: ContentFormat; readonly divided?: boolean }) {
  return (
    <section className={`max-h-[70dvh] min-w-0 overflow-auto p-4 sm:p-5 ${divided ? "border-t md:border-s md:border-t-0" : ""}`}>
      <p className="mb-4 text-xs font-medium text-muted-foreground">{format.label}</p>
      {children}
    </section>
  );
}

function RawComparison({
  firstLabel,
  firstContent,
  secondLabel,
  secondContent,
}: {
  readonly firstLabel: string;
  readonly firstContent: string;
  readonly secondLabel: string;
  readonly secondContent: string;
}) {
  return (
    <div>
      <ComparisonColumnHeadings firstLabel={firstLabel} secondLabel={secondLabel} />
      <div className="grid min-w-0 md:grid-cols-2">
        <pre className="max-h-[70dvh] min-w-0 overflow-auto whitespace-pre-wrap p-4 font-mono text-sm leading-6 [overflow-wrap:anywhere] sm:p-5">{firstContent}</pre>
        <pre className="max-h-[70dvh] min-w-0 overflow-auto whitespace-pre-wrap border-t p-4 font-mono text-sm leading-6 [overflow-wrap:anywhere] md:border-s md:border-t-0 sm:p-5">{secondContent}</pre>
      </div>
    </div>
  );
}

/**
 * Renders two blinded outputs in a faithful readable view, aligning object
 * fields when both outputs are JSON and preserving the exact source in Raw.
 */
export function FormatAwareComparison({
  firstLabel,
  firstContent,
  secondLabel,
  secondContent,
}: FormatAwareComparisonProps) {
  const [view, setView] = useState<"readable" | "raw">("readable");
  const firstFormat = classifyContent(firstContent);
  const secondFormat = classifyContent(secondContent);
  const bothJson = firstFormat.kind === "json" && secondFormat.kind === "json";
  const formatLabel = firstFormat.label === secondFormat.label
    ? firstFormat.label
    : `${firstFormat.label} · ${secondFormat.label}`;

  return (
    <section className="overflow-clip rounded-xl border bg-background shadow-sm" aria-label="Attempt comparison">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-muted/20 px-4 py-3 sm:px-5">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Detected format</p>
          <p className="mt-0.5 text-sm font-medium">{formatLabel}</p>
        </div>
        <div className="inline-flex rounded-lg border bg-background p-1" role="group" aria-label="Output view">
          <button
            type="button"
            aria-pressed={view === "readable"}
            className="min-h-9 whitespace-nowrap rounded-md px-3 text-xs font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-foreground aria-pressed:text-background"
            onClick={() => setView("readable")}
          >
            Readable
          </button>
          <button
            type="button"
            aria-pressed={view === "raw"}
            className="min-h-9 whitespace-nowrap rounded-md px-3 text-xs font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-foreground aria-pressed:text-background"
            onClick={() => setView("raw")}
          >
            Raw
          </button>
        </div>
      </div>

      {view === "raw" ? (
        <RawComparison firstLabel={firstLabel} firstContent={firstContent} secondLabel={secondLabel} secondContent={secondContent} />
      ) : bothJson ? (
        <ReadableJsonComparison firstLabel={firstLabel} first={firstFormat.value} secondLabel={secondLabel} second={secondFormat.value} />
      ) : (
        <SideBySideContent
          firstLabel={firstLabel}
          firstContent={firstContent}
          firstFormat={firstFormat}
          secondLabel={secondLabel}
          secondContent={secondContent}
          secondFormat={secondFormat}
        />
      )}
    </section>
  );
}
