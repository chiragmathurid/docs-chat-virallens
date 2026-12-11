"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertTriangle, FileText, Loader2, RotateCcw, SearchX, Trash2 } from "lucide-react";
import type { Citation, Message, Segment } from "@/lib/api";

export interface NumberedCitation extends Citation {
  n: number;
}

/** Numbers citations in order of appearance, merging repeats of the same passage. */
export function numberCitations(segments: Segment[]) {
  const unique: NumberedCitation[] = [];
  const keyToN = new Map<string, number>();
  const perSegment = segments.map((s) =>
    s.citations.map((c) => {
      const key = `${c.versionId}::${c.citedText}`;
      let n = keyToN.get(key);
      if (n === undefined) {
        n = unique.length + 1;
        keyToN.set(key, n);
        unique.push({ ...c, n });
      }
      return n;
    }),
  );
  return { unique, perSegment };
}

/** Joins segments into markdown, placing [n](#cite-n) markers right after each cited span. */
function toMarkdown(segments: Segment[], perSegment: number[][]): string {
  return segments
    .map((s, i) => {
      const ns = [...new Set(perSegment[i])];
      if (ns.length === 0) return s.text;
      const markers = ns.map((n) => `[${n}](#cite-${n})`).join("");
      const m = s.text.match(/^([\s\S]*?)(\s*)$/)!;
      return `${m[1]}${markers}${m[2]}`;
    })
    .join("");
}

export function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-ink px-4 py-2.5 text-[15px] leading-relaxed text-on-ink">
        {text}
      </div>
    </div>
  );
}

export function AssistantMessage({
  message,
  streaming = false,
  stage,
  onCite,
  onAskAgain,
}: {
  message: Pick<Message, "status" | "segments" | "content">;
  streaming?: boolean;
  stage?: { stage: "searching" | "answering"; sources?: number } | null;
  onCite: (c: NumberedCitation) => void;
  onAskAgain?: () => void;
}) {
  const { unique, perSegment } = numberCitations(message.segments);
  const hasText = message.segments.some((s) => s.text.trim());

  if (streaming && !hasText) {
    return (
      <div className="flex items-center gap-2.5 py-2 text-sm text-muted">
        <Loader2 className="size-4 animate-spin text-accent" />
        {stage?.stage === "answering"
          ? `Reading ${stage.sources ?? ""} relevant passages and checking sources…`
          : "Searching your documents…"}
      </div>
    );
  }

  if (message.status === "redacted") {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-dashed border-line px-4 py-3 text-sm italic text-muted">
        <Trash2 className="size-4 shrink-0" />
        This answer was removed because a document it used has been deleted.
      </div>
    );
  }

  if (message.status === "error") {
    return (
      <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
        <span className="flex-1">{message.content}</span>
        {onAskAgain && (
          <button onClick={onAskAgain} className="inline-flex items-center gap-1 font-medium hover:underline">
            <RotateCcw className="size-3.5" /> Retry
          </button>
        )}
      </div>
    );
  }

  if (message.status === "not_found") {
    const related = message.segments.slice(1);
    return (
      <div className="rounded-xl border border-line bg-surface px-4 py-3.5">
        <div className="flex items-center gap-2 text-sm font-medium">
          <SearchX className="size-4 text-muted" />
          Not found in your documents
        </div>
        <p className="mt-1.5 text-sm leading-relaxed text-muted">
          {related.length === 0 ? message.content : "I couldn't find a direct answer. "}
          {related.length === 0 && " Rather than guess, I'll only answer from what your documents actually say. Try rephrasing, or check that the right document is uploaded."}
        </p>
        {related.length > 0 && (
          <>
            <div className="prose-answer mt-2 text-sm">
              <Markdown text={toMarkdown(related, perSegment.slice(1))} unique={unique} onCite={onCite} />
            </div>
            <Sources unique={unique} onCite={onCite} />
          </>
        )}
      </div>
    );
  }

  const superseded = unique.some((c) => c.superseded);
  return (
    <div>
      <div className="prose-answer text-[15px]">
        <Markdown text={toMarkdown(message.segments, perSegment)} unique={unique} onCite={onCite} />
        {streaming && <span className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse rounded-sm bg-accent/60" />}
      </div>
      {superseded && (
        <div className="mt-3 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span className="flex-1">
            Some sources for this answer have since been replaced by a newer version, so it may be out of date.
          </span>
          {onAskAgain && (
            <button onClick={onAskAgain} className="inline-flex shrink-0 items-center gap-1 font-medium hover:underline">
              <RotateCcw className="size-3.5" /> Ask again
            </button>
          )}
        </div>
      )}
      {!streaming && <Sources unique={unique} onCite={onCite} />}
    </div>
  );
}

function Markdown({
  text,
  unique,
  onCite,
}: {
  text: string;
  unique: NumberedCitation[];
  onCite: (c: NumberedCitation) => void;
}) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href, children }) => {
          const n = href?.startsWith("#cite-") ? Number(href.slice(6)) : NaN;
          const c = unique[n - 1];
          if (!c) return <span>{children}</span>;
          return (
            <button
              type="button"
              onClick={() => onCite(c)}
              title={`${c.documentTitle}${c.page ? `, page ${c.page}` : ""}`}
              className={`mx-px inline-grid h-[18px] min-w-[18px] -translate-y-px place-items-center rounded-md px-1 align-middle text-[11px] font-semibold leading-none transition ${
                c.superseded
                  ? "bg-amber-100 text-amber-800 hover:bg-amber-200"
                  : "bg-accent-soft text-accent hover:bg-accent hover:text-white"
              }`}
            >
              {n}
            </button>
          );
        },
      }}
    >
      {text}
    </ReactMarkdown>
  );
}

function Sources({ unique, onCite }: { unique: NumberedCitation[]; onCite: (c: NumberedCitation) => void }) {
  if (unique.length === 0) return null;
  return (
    <div className="mt-4">
      <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Sources</div>
      <div className="flex flex-wrap gap-1.5">
        {unique.map((c) => (
          <button
            key={c.n}
            onClick={() => onCite(c)}
            className="group inline-flex max-w-[260px] items-center gap-1.5 rounded-lg border border-line bg-surface px-2 py-1 text-xs transition hover:border-accent/40 hover:bg-accent-soft"
          >
            <span className="font-semibold text-accent">{c.n}</span>
            <FileText className="size-3 shrink-0 text-muted" />
            <span className="truncate">{c.documentTitle}</span>
            {c.page && <span className="shrink-0 text-muted">p.{c.page}</span>}
            {c.superseded && <span className="shrink-0 text-amber-700">· old version</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
