"use client";

import { useEffect, useRef } from "react";
import { CheckCircle2, Info, Loader2, X, XCircle } from "lucide-react";
import type { VersionStatus } from "@/lib/api";

export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  footer: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    ref.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]" onMouseDown={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-md animate-fade-in rounded-2xl border border-line bg-surface p-6 shadow-2xl"
      >
        <h2 className="text-lg font-semibold">{title}</h2>
        <div className="mt-2 text-sm leading-relaxed text-muted">{children}</div>
        <div className="mt-6 flex flex-wrap justify-end gap-2">{footer}</div>
      </div>
    </div>
  );
}

export function Button({
  variant = "secondary",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" | "ghost" }) {
  const styles = {
    primary: "bg-ink text-on-ink hover:bg-ink-hover",
    secondary: "border border-line bg-surface hover:bg-stone-50",
    danger: "bg-red-600 text-white hover:bg-red-600/90",
    ghost: "text-muted hover:bg-stone-100 hover:text-ink",
  }[variant];
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${styles} ${className}`}
    />
  );
}

export interface Toast {
  id: number;
  kind: "success" | "error" | "info";
  text: string;
}

export function Toasts({ toasts, dismiss }: { toasts: Toast[]; dismiss: (id: number) => void }) {
  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-28 z-50 flex flex-col gap-2 sm:inset-x-auto sm:bottom-auto sm:right-4 sm:top-4 sm:w-full sm:max-w-sm">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className="pointer-events-auto flex animate-fade-in items-start gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-sm shadow-lg"
        >
          {t.kind === "success" && <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" />}
          {t.kind === "error" && <XCircle className="mt-0.5 size-4 shrink-0 text-red-600" />}
          {t.kind === "info" && <Info className="mt-0.5 size-4 shrink-0 text-accent" />}
          <span className="flex-1">{t.text}</span>
          <button onClick={() => dismiss(t.id)} className="text-muted hover:text-ink" aria-label="Dismiss">
            <X className="size-4" />
          </button>
        </div>
      ))}
    </div>
  );
}

export function StatusBadge({ status }: { status: VersionStatus }) {
  if (status === "processing")
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
        <Loader2 className="size-3 animate-spin" /> Processing
      </span>
    );
  if (status === "failed")
    return <span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-700">Failed</span>;
  return <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">Ready</span>;
}

/** Renders a cited passage. Table rows ("a | b | c") render as a one-row table. */
export function Passage({ text }: { text: string }) {
  const lines = text.split("\n").filter(Boolean);
  const isTable = lines.every((l) => l.includes(" | "));
  if (isTable) {
    return (
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                {l.split(" | ").map((cell, j) => (
                  <td key={j} className="border border-amber-200 bg-mark/70 px-2 py-1 align-top">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <p className="leading-relaxed">
      <mark className="rounded bg-mark box-decoration-clone px-1 py-0.5">{text}</mark>
    </p>
  );
}

export function timeAgo(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
