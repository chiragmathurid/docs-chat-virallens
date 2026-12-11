"use client";

import { useEffect, useState } from "react";
import { SearchX } from "lucide-react";

/**
 * The landing page's live demo: a question is asked, the answer types out, and the
 * line it cites gets highlighted on the document page. Cycles through three cases.
 */

type Part = { text: string; cite?: number };

interface Scenario {
  tab: string;
  doc: string;
  page: number;
  question: string;
  answer: Part[];
  notFound?: boolean;
  body: React.ReactNode | ((on: (n: number) => boolean) => React.ReactNode);
}

const SCENARIOS: Scenario[] = [
  {
    tab: "A clause",
    doc: "Master Services Agreement",
    page: 7,
    question: "How much notice do I need to give to end the contract?",
    answer: [
      { text: "Sixty days, in writing.", cite: 1 },
      { text: " Anything already invoiced is still due after you leave.", cite: 2 },
    ],
    body: (on) => (
      <>
        <p className="font-serif text-xl">8. Term and termination</p>
        <p className="mt-3">
          8.1 This Agreement commences on the Effective Date and continues for thirty-six (36) months.
        </p>
        <p className="mt-2">
          <span className="hl" data-on={on(1)}>
            8.2 Either party may terminate this Agreement upon sixty (60) days&apos; prior written notice.
          </span>
        </p>
        <p className="mt-2">
          <span className="hl" data-on={on(2)}>
            8.3 Termination does not affect fees invoiced before the termination date.
          </span>
        </p>
        <p className="mt-2 text-muted/70">8.4 Sections 9 to 12 survive termination of this Agreement.</p>
      </>
    ),
  },
  {
    tab: "A table",
    doc: "Annual Report 2025",
    page: 3,
    question: "How did Europe do in Q3?",
    answer: [{ text: "Revenue was 1,640 (USD thousands), up 5.4% on the year before.", cite: 1 }],
    body: (on) => (
      <>
        <p className="font-serif text-xl">Table 4. Revenue by region, Q3 2025</p>
        <table className="mt-3 w-full border-collapse text-left text-[13px] tabular-nums">
          <thead className="text-muted">
            <tr className="border-b border-line">
              <th className="py-1.5 pl-1.5 font-medium">Region</th>
              <th className="py-1.5 font-medium">Revenue (USD k)</th>
              <th className="py-1.5 font-medium">Growth</th>
            </tr>
          </thead>
          <tbody>
            {[
              ["North America", "1,412", "4.1%"],
              ["Europe", "1,640", "5.4%"],
              ["Asia Pacific", "2,208", "7.9%"],
              ["Latin America", "604", "3.2%"],
            ].map((row) => (
              <tr
                key={row[0]}
                className={`border-b border-line/70 transition-colors duration-700 ${
                  row[0] === "Europe" && on(1) ? "bg-mark" : ""
                }`}
              >
                {row.map((cell, i) => (
                  <td key={cell} className={`py-1.5 ${i === 0 ? "pl-1.5" : ""}`}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </>
    ),
  },
  {
    tab: "Not there",
    doc: "Employee Handbook",
    page: 12,
    question: "What's the CEO's salary?",
    notFound: true,
    answer: [{ text: "I couldn't find that in your documents." }],
    body: (
      <>
        <p className="font-serif text-xl">5. Leave and time off</p>
        <p className="mt-3">5.1 Full-time employees receive 24 days of paid annual leave.</p>
        <p className="mt-2">5.2 Leave requests are approved by the employee&apos;s line manager.</p>
        <p className="mt-2">5.3 Up to five unused days may be carried into the next year.</p>
        <p className="mt-2 text-muted/70">5.4 Parental leave is described in Appendix C.</p>
      </>
    ),
  },
];

const ASK_MS = 900;
const CHAR_MS = 22;
const HOLD_MS = 4200;

function Run({ scenario, onDone }: { scenario: Scenario; onDone: () => void }) {
  const full = scenario.answer.map((p) => p.text).join("");
  const [typed, setTyped] = useState(-1); // -1: question only

  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    if (typed < 0) t = setTimeout(() => setTyped(0), ASK_MS);
    else if (typed < full.length) t = setTimeout(() => setTyped((n) => Math.min(full.length, n + 2)), CHAR_MS);
    else t = setTimeout(onDone, HOLD_MS);
    return () => clearTimeout(t);
  }, [typed, full.length, onDone]);

  // A citation (and its highlight) appears once its sentence has finished typing.
  const shown = scenario.answer.map((p, i) => {
    const start = scenario.answer.slice(0, i).reduce((n, q) => n + q.text.length, 0);
    return { ...p, visible: p.text.slice(0, Math.max(0, typed - start)), done: typed >= start + p.text.length };
  });
  const on = (n: number) => shown.some((p) => p.cite === n && p.done);
  const typing = typed >= 0 && typed < full.length;

  return (
    <div className="relative">
      {/* The document page */}
      <div className="relative rounded-2xl border border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.04),0_24px_48px_-24px_rgb(0_0_0/0.25)]">
        <div className="flex items-center justify-between border-b border-line px-5 py-3 font-mono text-[11px] uppercase tracking-wider text-muted">
          <span className="truncate">{scenario.doc}</span>
          <span>p. {scenario.page}</span>
        </div>
        <div className="min-h-[260px] px-5 pt-4 pb-10 text-[14.5px] leading-[1.7]">
          {typeof scenario.body === "function" ? scenario.body(on) : scenario.body}
        </div>
      </div>

      {/* The chat, overlapping the page */}
      <div className="relative z-10 -mt-10 ml-4 mr-0 rounded-2xl border border-line bg-canvas p-4 shadow-[0_24px_60px_-20px_rgb(0_0_0/0.35)] sm:ml-16 sm:-mr-6">
        <div className="ml-auto w-fit max-w-[85%] animate-fade-in rounded-2xl rounded-br-md bg-ink px-3.5 py-2 text-sm text-on-ink">
          {scenario.question}
        </div>
        <div className="mt-3 min-h-[3.25rem] text-[15px] leading-relaxed" aria-live="polite">
          {typed < 0 ? (
            <span className="inline-flex gap-1 pt-2" aria-label="Thinking">
              {[0, 1, 2].map((i) => (
                <span key={i} className="size-1.5 animate-pulse rounded-full bg-stone-400" style={{ animationDelay: `${i * 150}ms` }} />
              ))}
            </span>
          ) : scenario.notFound ? (
            <span className="flex items-start gap-2">
              <SearchX className="mt-0.5 size-4 shrink-0 text-muted" />
              <span className={typing ? "caret" : ""}>
                {shown[0]!.visible}
                {!typing && (
                  <span className="mt-1 block animate-fade-in text-xs text-muted">
                    Nothing is highlighted, because nothing in your files says it.
                  </span>
                )}
              </span>
            </span>
          ) : (
            <span className={typing ? "caret" : ""}>
              {shown.map((p, i) => (
                <span key={i}>
                  {p.visible}
                  {p.cite && p.done && (
                    <sup className="ml-0.5 inline-grid size-4 animate-notify-pop place-items-center rounded bg-accent text-[10px] font-semibold text-white">
                      {p.cite}
                    </sup>
                  )}
                </span>
              ))}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

export function LandingDemo() {
  const [index, setIndex] = useState(0);
  const [run, setRun] = useState(0);
  const [paused, setPaused] = useState(false);
  const scenario = SCENARIOS[index]!;

  const next = () => {
    if (paused) return setRun((r) => r + 1); // replay the same case while hovered
    setIndex((i) => (i + 1) % SCENARIOS.length);
    setRun((r) => r + 1);
  };

  return (
    <div onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <div className="mb-5 flex items-center gap-1.5" role="tablist" aria-label="Examples">
        {SCENARIOS.map((s, i) => (
          <button
            key={s.tab}
            role="tab"
            aria-selected={i === index}
            onClick={() => {
              setIndex(i);
              setRun((r) => r + 1);
            }}
            className={`rounded-full px-3 py-1 text-xs font-medium transition ${
              i === index ? "bg-ink text-on-ink" : "text-muted hover:bg-stone-100 hover:text-ink"
            }`}
          >
            {s.tab}
          </button>
        ))}
      </div>
      <Run key={`${index}-${run}`} scenario={scenario} onDone={next} />
    </div>
  );
}
