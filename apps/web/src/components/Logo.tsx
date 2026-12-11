export function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-semibold tracking-tight ${className}`}>
      <span className="grid size-7 place-items-center rounded-lg bg-ink text-on-ink">
        <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2.2}>
          <path d="M7 4h7l4 4v12H7z" strokeLinejoin="round" />
          <path d="M10 13l2 2 3.5-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      Sourced
    </span>
  );
}
