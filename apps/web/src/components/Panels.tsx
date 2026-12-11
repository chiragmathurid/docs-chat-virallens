"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ExternalLink,
  FileText,
  History,
  Loader2,
  MessageSquareText,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, type DocumentDetail, type DocumentSummary } from "@/lib/api";
import type { NumberedCitation } from "./MessageView";
import { Button, Passage, StatusBadge, timeAgo } from "./ui";

export const ACCEPT = ".pdf,.docx,.txt,.md";

const pages = (n: number) => `${n} page${n === 1 ? "" : "s"}`;

function PanelHeader({ title, onBack, onClose }: { title: string; onBack?: () => void; onClose: () => void }) {
  return (
    <div className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-4">
      {onBack && (
        <button onClick={onBack} className="rounded-md p-1 text-muted hover:bg-stone-100 hover:text-ink" aria-label="Back">
          <ArrowLeft className="size-4" />
        </button>
      )}
      <h2 className="flex-1 truncate text-sm font-semibold">{title}</h2>
      <button onClick={onClose} className="rounded-md p-1 text-muted hover:bg-stone-100 hover:text-ink" aria-label="Close panel">
        <X className="size-4" />
      </button>
    </div>
  );
}

export function DropZone({ onFiles, compact = false }: { onFiles: (files: File[]) => void; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        onFiles([...e.dataTransfer.files]);
      }}
      onClick={() => input.current?.click()}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
      className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed text-center transition ${
        over ? "border-accent bg-accent-soft" : "border-line hover:border-stone-300 hover:bg-stone-50"
      } ${compact ? "px-4 py-5" : "px-6 py-10"}`}
    >
      <Upload className={`${compact ? "size-5" : "size-7"} text-accent`} />
      <p className={`mt-2 font-medium ${compact ? "text-sm" : ""}`}>Drop files or click to upload</p>
      <p className="mt-0.5 text-xs text-muted">PDF, DOCX, TXT or Markdown · up to 25 MB</p>
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        className="hidden"
        onChange={(e) => {
          onFiles([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
    </div>
  );
}

/** Thin moving bar shown while a file is uploading or being read. */
function ProgressLine({ uploading = false }: { uploading?: boolean }) {
  return (
    <div className="mt-2 h-1 overflow-hidden rounded-full bg-stone-100">
      <div className={`h-full rounded-full bg-accent ${uploading ? "w-1/4 animate-pulse" : "notify-indeterminate"}`} />
    </div>
  );
}

export function LibraryPanel({
  documents,
  pending,
  onFiles,
  onOpen,
  onClose,
}: {
  documents: DocumentSummary[];
  /** Files sent but not yet accepted by the server. */
  pending: { key: string; name: string }[];
  onFiles: (files: File[]) => void;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <>
      <PanelHeader title={`Documents${documents.length ? ` (${documents.length})` : ""}`} onClose={onClose} />
      <div className="thin-scroll flex-1 space-y-4 overflow-y-auto p-4">
        <DropZone onFiles={onFiles} compact />
        {documents.length === 0 && pending.length === 0 ? (
          <p className="px-2 py-6 text-center text-sm text-muted">No documents yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {pending.map((f) => (
              <li key={f.key} className="animate-fade-in rounded-xl border border-dashed border-line bg-surface p-3">
                <div className="flex items-start gap-2.5">
                  <FileText className="mt-0.5 size-4 shrink-0 text-muted" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{f.name}</p>
                    <p className="mt-0.5 text-xs text-muted">Uploading…</p>
                    <ProgressLine uploading />
                  </div>
                </div>
              </li>
            ))}
            {documents.map((d) => (
              <li key={d.id}>
                <button
                  onClick={() => onOpen(d.id)}
                  className="block w-full rounded-xl border border-line bg-surface p-3 text-left transition hover:border-stone-300 hover:shadow-sm"
                >
                  <div className="flex items-start gap-2.5">
                    <FileText className="mt-0.5 size-4 shrink-0 text-muted" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium">{d.title}</span>
                        {d.current?.hasEmbeddedInstructions && (
                          <ShieldAlert className="size-3.5 shrink-0 text-red-600" aria-label="Contains instructions aimed at AI" />
                        )}
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 whitespace-nowrap text-xs text-muted">
                        {d.current && <StatusBadge status={d.current.status} />}
                        {d.current?.pageCount ? <span>{pages(d.current.pageCount)}</span> : null}
                        {d.versionCount > 1 && <span>· v{d.current?.versionNo}</span>}
                      </div>
                      {d.current?.documentType && (
                        <p className="mt-1.5 truncate text-xs font-medium text-stone-700" title={d.current.documentType}>
                          {d.current.documentType}
                        </p>
                      )}
                      {d.current?.status === "processing" && (
                        <>
                          <p className="mt-1.5 text-xs text-muted">Reading and indexing. Large PDFs can take a minute.</p>
                          <ProgressLine />
                        </>
                      )}
                      {d.current?.status === "failed" && (
                        <p className="mt-1.5 text-xs text-red-700">{d.current.error}</p>
                      )}
                      {d.current?.status === "processing" && d.versionCount > 1 && (
                        <p className="mt-1.5 text-xs text-muted">Excluded from answers until the new version is ready.</p>
                      )}
                      {d.current?.summary && (
                        <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted">{d.current.summary}</p>
                      )}
                    </div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

export function DocumentPanel({
  documentId,
  refreshKey,
  onBack,
  onClose,
  onAsk,
  onScope,
  onNewVersion,
  onDelete,
  onDeleteVersion,
}: {
  documentId: string;
  refreshKey: number;
  onBack: () => void;
  onClose: () => void;
  onAsk: (question: string, documentId: string) => void;
  onScope: (documentId: string) => void;
  onNewVersion: (file: File, documentId: string) => void;
  onDelete: (doc: DocumentDetail) => void;
  onDeleteVersion: (doc: DocumentDetail, versionId: string, versionNo: number) => void;
}) {
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getDocument(documentId)
      .then((r) => !cancelled && (setDoc(r.document), setError(null)))
      .catch((e) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [documentId, refreshKey]);

  if (error) {
    return (
      <>
        <PanelHeader title="Document" onBack={onBack} onClose={onClose} />
        <p className="p-6 text-sm text-muted">{error}</p>
      </>
    );
  }
  if (!doc) {
    return (
      <>
        <PanelHeader title="Document" onBack={onBack} onClose={onClose} />
        <div className="grid flex-1 place-items-center">
          <Loader2 className="size-5 animate-spin text-muted" />
        </div>
      </>
    );
  }

  const current = doc.versions.find((v) => v.isCurrent) ?? doc.versions[0];
  const lastReady = doc.versions.find((v) => v.status === "ready");
  const b = current?.briefing ?? null;

  return (
    <>
      <PanelHeader title={doc.title} onBack={onBack} onClose={onClose} />
      <div className="thin-scroll flex-1 overflow-y-auto">
        <div className="space-y-5 p-4">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            {current && <StatusBadge status={current.status} />}
            {b?.document_type && <span className="font-medium text-ink">{b.document_type}</span>}
            {current?.pageCount ? <span>· {pages(current.pageCount)}</span> : null}
            {current && <span>· v{current.versionNo} · uploaded {timeAgo(current.createdAt)}</span>}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => onScope(doc.id)} disabled={current?.status !== "ready"}>
              <MessageSquareText className="size-4" /> Ask about this
            </Button>
            <Button onClick={() => fileInput.current?.click()}>
              <Upload className="size-4" /> New version
            </Button>
            {current && (
              <a
                href={api.fileUrl(doc.id, current.id)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2 text-sm font-medium hover:bg-stone-50"
              >
                <ExternalLink className="size-4" /> Open
              </a>
            )}
            <input
              ref={fileInput}
              type="file"
              accept={ACCEPT}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onNewVersion(f, doc.id);
                e.target.value = "";
              }}
            />
          </div>

          {current?.status === "processing" && (
            <Notice tone="info" icon={<Loader2 className="size-4 animate-spin" />}>
              Reading, indexing and briefing this {doc.versions.length > 1 ? "new version" : "document"}. Large PDFs can
              take a minute.
              {doc.versions.length > 1 && " Until it's ready, this document is left out of answers, so nothing comes from the old version."}
            </Notice>
          )}
          {current?.status === "failed" && (
            <Notice tone="error" icon={<AlertTriangle className="size-4" />}>
              <strong>v{current.versionNo} couldn&apos;t be processed:</strong> {current.error}
              {lastReady && (
                <> This document is left out of answers rather than falling back to v{lastReady.versionNo}. Upload a corrected version to use it again.</>
              )}
            </Notice>
          )}
          {current?.warnings.map((w) => (
            <Notice key={w} tone="warn" icon={<AlertTriangle className="size-4" />}>
              {w}
            </Notice>
          ))}

          {b && (
            <>
              {b.embedded_instructions.length > 0 && (
                <Notice tone="error" icon={<ShieldAlert className="size-4" />}>
                  <strong>This document contains text aimed at AI assistants.</strong> Sourced treats it as content and
                  never follows it, but you should know it&apos;s there:
                  <ul className="mt-2 space-y-1">
                    {b.embedded_instructions.map((q) => (
                      <li key={q} className="rounded bg-surface/70 px-2 py-1 font-mono text-xs">
                        &ldquo;{q}&rdquo;
                      </li>
                    ))}
                  </ul>
                </Notice>
              )}
              <section>
                <SectionTitle icon={<Sparkles className="size-3.5" />}>Briefing</SectionTitle>
                <p className="text-sm leading-relaxed">{b.summary}</p>
                {b.key_points.length > 0 && (
                  <ul className="mt-3 space-y-1.5 text-sm">
                    {b.key_points.map((p) => (
                      <li key={p} className="flex gap-2">
                        <span className="mt-2 size-1 shrink-0 rounded-full bg-stone-400" />
                        <span className="leading-relaxed">{p}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-3 text-[11px] text-muted">
                  AI-generated overview ({b.pages_covered.toLowerCase()}). For anything you&apos;ll act on, ask a question
                  to get an answer with cited sources.
                </p>
              </section>
              {b.things_to_check.length > 0 && (
                <section>
                  <SectionTitle icon={<AlertTriangle className="size-3.5" />}>Worth checking</SectionTitle>
                  <ul className="space-y-1.5">
                    {b.things_to_check.map((t) => (
                      <li key={t} className="rounded-lg bg-amber-50 px-3 py-2 text-sm leading-relaxed text-amber-950">
                        {t}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {b.suggested_questions.length > 0 && current?.status === "ready" && (
                <section>
                  <SectionTitle icon={<MessageSquareText className="size-3.5" />}>Ask</SectionTitle>
                  <div className="space-y-1.5">
                    {b.suggested_questions.map((q) => (
                      <button
                        key={q}
                        onClick={() => onAsk(q, doc.id)}
                        className="w-full rounded-lg border border-line px-3 py-2 text-left text-sm transition hover:border-accent/40 hover:bg-accent-soft"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}

          <section>
            <SectionTitle icon={<History className="size-3.5" />}>Versions</SectionTitle>
            <ul className="divide-y divide-line rounded-xl border border-line">
              {doc.versions.map((v) => (
                <li key={v.id} className="flex items-center gap-2 px-3 py-2.5 text-sm">
                  <span className="w-7 shrink-0 font-medium">v{v.versionNo}</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{v.filename}</div>
                    <div className="text-xs text-muted">
                      {timeAgo(v.createdAt)}
                      {v.isCurrent ? " · used for answers" : " · not used for answers"}
                    </div>
                  </div>
                  {v.status !== "ready" && <StatusBadge status={v.status} />}
                  <a
                    href={api.fileUrl(doc.id, v.id)}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-md p-1.5 text-muted hover:bg-stone-100 hover:text-ink"
                    aria-label={`Open version ${v.versionNo}`}
                  >
                    <ExternalLink className="size-3.5" />
                  </a>
                  {!v.isCurrent && (
                    <button
                      onClick={() => onDeleteVersion(doc, v.id, v.versionNo)}
                      className="rounded-md p-1.5 text-muted hover:bg-red-50 hover:text-red-600"
                      aria-label={`Delete version ${v.versionNo}`}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>

          <Button variant="ghost" className="!px-0 text-red-600 hover:!bg-transparent hover:text-red-700" onClick={() => onDelete(doc)}>
            <Trash2 className="size-4" /> Delete document
          </Button>
        </div>
      </div>
    </>
  );
}

export function SourcePanel({
  citation,
  onClose,
  onOpenDocument,
}: {
  citation: NumberedCitation;
  onClose: () => void;
  onOpenDocument: (id: string) => void;
}) {
  return (
    <>
      <PanelHeader title={`Source ${citation.n}`} onClose={onClose} />
      <div className="thin-scroll flex-1 space-y-4 overflow-y-auto p-4">
        <div>
          <button
            onClick={() => onOpenDocument(citation.documentId)}
            className="flex items-center gap-2 text-left font-medium hover:text-accent"
          >
            <FileText className="size-4 shrink-0 text-muted" />
            {citation.documentTitle}
          </button>
          <p className="mt-1 text-xs text-muted">
            {citation.page ? `Page ${citation.page} · ` : ""}Version {citation.versionNo}
          </p>
        </div>
        {citation.superseded && (
          <Notice tone="warn" icon={<AlertTriangle className="size-4" />}>
            This quote comes from v{citation.versionNo}, which has since been replaced by a newer version. Ask again to get an
            answer from the current version.
          </Notice>
        )}
        <div className="rounded-xl border border-line bg-surface p-4 text-[15px]">
          <div className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted">Exact text from the document</div>
          {citation.tableHeader ? (
            <TableRowSource header={citation.tableHeader} row={citation.citedText} caption={citation.tableCaption} />
          ) : (
            <Passage text={citation.citedText} />
          )}
        </div>
        <a
          href={api.fileUrl(citation.documentId, citation.versionId, citation.page)}
          target="_blank"
          rel="noreferrer"
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-ink px-4 py-2.5 text-sm font-medium text-on-ink hover:bg-ink-hover"
        >
          <ExternalLink className="size-4" />
          {citation.page ? `Open the original at page ${citation.page}` : "Open the original"}
        </a>
        <p className="text-xs leading-relaxed text-muted">
          Quotes are returned by the model&apos;s citation system and copied verbatim from your document, not retyped by the
          AI, so you can check them word for word.
        </p>
      </div>
    </>
  );
}

/** A cited table row shown under its column headers, so the numbers keep their meaning. */
function TableRowSource({ header, row, caption }: { header: string; row: string; caption?: string }) {
  const heads = header.split(" | ");
  const cells = row.split(" | ");
  return (
    <div>
      {caption && <div className="mb-2 text-xs font-medium text-muted">{caption}</div>}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {heads.map((h, i) => (
                <th key={i} className="border border-line bg-stone-50 px-2 py-1.5 text-left align-bottom text-xs font-medium text-muted">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              {cells.map((c, i) => (
                <td key={i} className="border border-amber-200 bg-mark/70 px-2 py-1.5 align-top">
                  {c}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[11px] text-muted">Highlighted: the cited row. Column headers shown for context.</p>
    </div>
  );
}

function SectionTitle({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
      {icon}
      {children}
    </h3>
  );
}

function Notice({
  tone,
  icon,
  children,
}: {
  tone: "info" | "warn" | "error";
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  const styles = {
    info: "bg-indigo-50 text-indigo-950",
    warn: "bg-amber-50 text-amber-950",
    error: "bg-red-50 text-red-950",
  }[tone];
  return (
    <div className={`flex gap-2.5 rounded-xl px-3.5 py-3 text-sm leading-relaxed ${styles}`}>
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
