"use client";

import { useEffect, useRef, useState } from "react";
import { AlertCircle, Check, Info, X } from "lucide-react";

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

// ------------------------------------------------------------------ stack

export function Notifications({ toasts, dismissToast }: { toasts: Toast[]; dismissToast: (id: number) => void }) {
  return (
    <div className="pointer-events-none fixed inset-x-3 top-3 z-50 flex flex-col gap-2 sm:inset-x-auto sm:top-auto sm:bottom-5 sm:right-5 sm:w-[22rem]">
      {toasts.map((t) => (
        <ToastCard key={t.id} toast={t} onDismiss={() => dismissToast(t.id)} />
      ))}
    </div>
  );
}
