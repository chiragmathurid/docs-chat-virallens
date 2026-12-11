"use client";

import { useEffect, useRef, useState } from "react";
import { AlertCircle, Check, ChevronDown, FileText, Info, Loader2, MessageSquareText, X } from "lucide-react";

// ------------------------------------------------------------------ toasts

export interface Toast {
  id: number;
  kind: "success" | "error" | "info";
  title: string;
  detail?: string;
}

const TOAST_MS = 5000;

const toneStyles = {
  success: { ring: "bg-emerald-50 text-emerald-600", bar: "bg-emerald-500", Icon: Check },
  error: { ring: "bg-red-50 text-red-600", bar: "bg-red-600", Icon: AlertCircle },
  info: { ring: "bg-accent-soft text-accent", bar: "bg-accent", Icon: Info },
} as const;

function ToastCard({ toast, onDismiss }: { toast: Toast; onDismiss: () => void }) {
  const [paused, setPaused] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const remaining = useRef(toast.kind === "error" ? TOAST_MS * 1.6 : TOAST_MS);
  const startedAt = useRef(0);
  const dismissRef = useRef(onDismiss);
  useEffect(() => {
    dismissRef.current = onDismiss;
  });

  // Auto-dismiss; hovering pauses the countdown so the user can read it.
  useEffect(() => {
    if (paused || leaving) return;
    startedAt.current = performance.now();
    const t = setTimeout(() => setLeaving(true), remaining.current);
    return () => {
      clearTimeout(t);
      remaining.current -= performance.now() - startedAt.current;
    };
  }, [paused, leaving]);

  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => dismissRef.current(), 200);
    return () => clearTimeout(t);
  }, [leaving]);

  const { ring, bar, Icon } = toneStyles[toast.kind];
  const total = toast.kind === "error" ? TOAST_MS * 1.6 : TOAST_MS;
  return (
    <div
      role={toast.kind === "error" ? "alert" : "status"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className={`notify-card pointer-events-auto relative overflow-hidden ${leaving ? "animate-notify-out" : "animate-notify-in"}`}
    >
      <div className="flex items-start gap-3 p-3.5 pr-10">
        <span className={`grid size-8 shrink-0 place-items-center rounded-full ${ring}`}>
          <Icon className="size-4" strokeWidth={2.5} />
        </span>
        <div className="min-w-0 pt-1">
          <p className="text-sm font-medium leading-snug text-ink">{toast.title}</p>
          {toast.detail && <p className="mt-0.5 text-[13px] leading-snug text-muted">{toast.detail}</p>}
        </div>
      </div>
      <button
        onClick={() => setLeaving(true)}
        aria-label="Dismiss"
        className="absolute right-2.5 top-2.5 grid size-6 place-items-center rounded-md text-muted transition hover:bg-stone-100 hover:text-ink"
      >
        <X className="size-3.5" />
      </button>
      <div
        className={`absolute bottom-0 left-0 h-0.5 ${bar} opacity-60`}
        style={{
          animation: `notify-countdown ${total}ms linear forwards`,
          animationPlayState: paused || leaving ? "paused" : "running",
        }}
      />
    </div>
  );
}

// ------------------------------------------------------------------ upload tracker

export type UploadPhase = "uploading" | "processing" | "ready" | "failed";

export interface UploadItem {
  key: string;
  name: string;
  phase: UploadPhase;
  documentId?: string;
  detail?: string;
}

function UploadRow({ item, onAsk }: { item: UploadItem; onAsk: (documentId: string) => void }) {
  const label = {
    uploading: "Uploading…",
    processing: "Reading and indexing…",
    ready: "Ready to answer questions",
    failed: item.detail ?? "Couldn't be processed",
  }[item.phase];
  const busy = item.phase === "uploading" || item.phase === "processing";
  return (
    <li className="flex items-center gap-3 px-3.5 py-2.5">
      <span
        className={`grid size-8 shrink-0 place-items-center rounded-lg transition-colors ${
          item.phase === "ready"
            ? "bg-emerald-50 text-emerald-600"
            : item.phase === "failed"
              ? "bg-red-50 text-red-600"
              : "bg-stone-100 text-muted"
        }`}
      >
        {item.phase === "ready" ? (
          <Check className="size-4 animate-notify-pop" strokeWidth={2.5} />
        ) : item.phase === "failed" ? (
          <AlertCircle className="size-4" />
        ) : (
          <FileText className="size-4" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-ink" title={item.name}>
          {item.name}
        </p>
        <p className={`truncate text-xs ${item.phase === "failed" ? "text-red-600" : "text-muted"}`} title={label}>
          {label}
        </p>
        {busy && (
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-stone-100">
            <div className={`h-full rounded-full bg-accent ${item.phase === "uploading" ? "w-1/4 animate-pulse" : "notify-indeterminate"}`} />
          </div>
        )}
      </div>
      {busy && <Loader2 className="size-4 shrink-0 animate-spin text-muted" />}
      {item.phase === "ready" && item.documentId && (
        <button
          onClick={() => onAsk(item.documentId!)}
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-accent transition hover:bg-accent-soft"
        >
          <MessageSquareText className="size-3.5" /> Ask
        </button>
      )}
    </li>
  );
}

function UploadTracker({
  items,
  onClose,
  onAsk,
}: {
  items: UploadItem[];
  onClose: () => void;
  onAsk: (documentId: string) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [hovered, setHovered] = useState(false);
  const busy = items.filter((i) => i.phase === "uploading" || i.phase === "processing").length;
  const failed = items.filter((i) => i.phase === "failed").length;
  const ready = items.length - busy - failed;
  const n = (k: number) => `${k} document${k === 1 ? "" : "s"}`;

  const title = busy
    ? `Reading ${n(busy)}…`
    : failed
      ? ready
        ? `${ready} ready, ${failed} failed`
        : `${n(failed)} couldn't be processed`
      : `${n(ready)} ready`;
  const subtitle = busy ? "You can keep working. We'll let you know when they're ready." : "Ask a question to get cited answers.";

  // Once everything has finished, close by itself unless the user is looking at it.
  useEffect(() => {
    if (busy || hovered || failed) return;
    const t = setTimeout(onClose, 6000);
    return () => clearTimeout(t);
  }, [busy, hovered, failed, onClose]);

  return (
    <section
      aria-live="polite"
      aria-label="Uploads"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="notify-card pointer-events-auto animate-notify-in overflow-hidden"
    >
      <header className="flex items-center gap-3 px-3.5 py-3">
        <span
          className={`grid size-8 shrink-0 place-items-center rounded-full ${
            busy ? "bg-accent-soft text-accent" : failed ? "bg-red-50 text-red-600" : "bg-emerald-50 text-emerald-600"
          }`}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : failed ? <AlertCircle className="size-4" /> : <Check className="size-4" strokeWidth={2.5} />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-ink">{title}</p>
          {!collapsed && <p className="text-xs text-muted">{subtitle}</p>}
        </div>
        <button
          onClick={() => setCollapsed((c) => !c)}
          aria-label={collapsed ? "Show uploads" : "Hide upload details"}
          aria-expanded={!collapsed}
          className="grid size-7 place-items-center rounded-md text-muted transition hover:bg-stone-100 hover:text-ink"
        >
          <ChevronDown className={`size-4 transition-transform ${collapsed ? "rotate-180" : ""}`} />
        </button>
        <button
          onClick={onClose}
          aria-label="Close"
          className="grid size-7 place-items-center rounded-md text-muted transition hover:bg-stone-100 hover:text-ink"
        >
          <X className="size-4" />
        </button>
      </header>
      {!collapsed && (
        <ul className="thin-scroll max-h-72 divide-y divide-line overflow-y-auto border-t border-line">
          {items.map((item) => (
            <UploadRow key={item.key} item={item} onAsk={onAsk} />
          ))}
        </ul>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ stack

export function Notifications({
  toasts,
  dismissToast,
  uploads,
  clearUploads,
  onAsk,
}: {
  toasts: Toast[];
  dismissToast: (id: number) => void;
  uploads: UploadItem[];
  clearUploads: () => void;
  onAsk: (documentId: string) => void;
}) {
  return (
    <div className="pointer-events-none fixed inset-x-3 bottom-28 z-50 flex flex-col-reverse gap-2 sm:inset-x-auto sm:bottom-5 sm:right-5 sm:w-[22rem]">
      {uploads.length > 0 && <UploadTracker items={uploads} onClose={clearUploads} onAsk={onAsk} />}
      {toasts.map((t) => (
        <ToastCard key={t.id} toast={t} onDismiss={() => dismissToast(t.id)} />
      ))}
    </div>
  );
}
