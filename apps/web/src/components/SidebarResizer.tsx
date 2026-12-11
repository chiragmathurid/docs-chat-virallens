"use client";

import { useEffect, useRef } from "react";
import { GripVertical } from "lucide-react";

const KEY = "sourced.sidebarWidth";
const DEFAULT = 256;
const MIN = 200;
const MAX = 440;

const clamp = (w: number) => Math.min(MAX, Math.max(MIN, Math.round(w)));

/**
 * Drag handle on the sidebar's right edge (desktop only). The width lives in the
 * --sidebar-w CSS variable, set directly while dragging so resizing stays smooth,
 * and is remembered between visits. Double-click resets; arrow keys nudge.
 */
export function SidebarResizer() {
  const handle = useRef<HTMLDivElement>(null);

  const apply = (w: number, save = false) => {
    const width = clamp(w);
    document.documentElement.style.setProperty("--sidebar-w", `${width}px`);
    handle.current?.setAttribute("aria-valuenow", String(width));
    if (save) localStorage.setItem(KEY, String(width));
  };

  useEffect(() => {
    const saved = Number(localStorage.getItem(KEY));
    if (saved) apply(saved);
  }, []);

  const current = () => handle.current?.parentElement?.getBoundingClientRect().width ?? DEFAULT;

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = current();
    el.dataset.dragging = "true";
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const move = (ev: PointerEvent) => apply(startW + ev.clientX - startX);
    const up = (ev: PointerEvent) => {
      apply(startW + ev.clientX - startX, true);
      delete el.dataset.dragging;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const step = e.shiftKey ? 48 : 16;
    if (e.key === "ArrowLeft") apply(current() - step, true);
    else if (e.key === "ArrowRight") apply(current() + step, true);
    else if (e.key === "Home") apply(MIN, true);
    else if (e.key === "End") apply(MAX, true);
    else return;
    e.preventDefault();
  }

  return (
    <div
      ref={handle}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuemin={MIN}
      aria-valuemax={MAX}
      aria-valuenow={DEFAULT}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onDoubleClick={() => apply(DEFAULT, true)}
      onKeyDown={onKeyDown}
      className="group absolute inset-y-0 -right-2 z-20 hidden w-4 cursor-col-resize touch-none outline-none md:block"
    >
      {/* Edge line: highlights on hover, focus and while dragging. */}
      <div className="mx-auto h-full w-0.5 rounded-full transition-colors group-hover:bg-accent/50 group-focus-visible:bg-accent group-data-[dragging]:bg-accent" />
      {/* Grip, so the handle is discoverable without hovering. */}
      <div className="absolute left-1/2 top-1/2 grid h-8 w-3.5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-line bg-surface text-muted shadow-sm transition group-hover:border-accent/60 group-hover:text-accent group-focus-visible:border-accent group-focus-visible:text-accent group-data-[dragging]:border-accent group-data-[dragging]:text-accent">
        <GripVertical className="size-3" />
      </div>
    </div>
  );
}
