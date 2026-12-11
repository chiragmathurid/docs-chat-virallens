import Link from "next/link";
import { FileStack, History, Lock, Quote, ShieldAlert, Trash2 } from "lucide-react";
import { Logo } from "@/components/Logo";

const promises = [
  {
    icon: Quote,
    title: "Every answer shows its source",
    body: "Each claim links to the exact sentence or table row it came from, with the page. If your documents don't say it, Sourced says so instead of guessing.",
  },
  {
    icon: Lock,
    title: "Your documents stay yours",
    body: "Every document, passage and answer belongs to your account alone. Text is embedded on our own server, not sent to a third-party search service.",
  },
  {
    icon: History,
    title: "Only the latest version answers",
    body: "Upload a new version and the old one stops being used right away. Older answers are marked when their source has been replaced.",
  },
  {
    icon: FileStack,
    title: "Built for long PDFs with tables",
    body: "Table rows keep their column headers, and every passage keeps its page number, so figures are quoted exactly as written.",
  },
  {
    icon: ShieldAlert,
    title: "Know what you've been sent",
    body: "Each upload gets a briefing: what it is, what to check, and a warning if it hides instructions aimed at AI tools.",
  },
  {
    icon: Trash2,
    title: "Delete means gone",
    body: "Deleting a document removes the file, every passage taken from it, and every answer that drew on it.",
  },
];

export default function Home() {
  return (
    <div className="min-h-full">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <Logo className="text-lg" />
        <nav className="flex items-center gap-2 text-sm">
          <Link href="/login" className="rounded-lg px-3 py-2 text-muted hover:text-ink">
            Sign in
          </Link>
          <Link href="/signup" className="rounded-lg bg-ink px-4 py-2 font-medium text-white hover:bg-stone-800">
            Get started
          </Link>
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-6">
        <section className="mx-auto max-w-3xl pb-16 pt-16 text-center sm:pt-24">
          <p className="mb-5 inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1 text-xs text-muted">
            <span className="size-1.5 rounded-full bg-emerald-500" /> Contracts, policies, manuals, reports
          </p>
          <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
            Answers from your documents. <span className="text-accent">With receipts.</span>
          </h1>
          <p className="mx-auto mt-6 max-w-xl text-lg text-pretty text-muted">
            Upload your files and ask in plain language. Every answer quotes the exact passage it came from, and
            when the answer isn&apos;t in your documents, Sourced tells you so.
          </p>
          <div className="mt-9 flex justify-center gap-3">
            <Link
              href="/signup"
              className="rounded-xl bg-accent px-6 py-3 font-medium text-white shadow-sm shadow-indigo-200 hover:bg-indigo-700"
            >
              Create a free account
            </Link>
            <Link href="/login" className="rounded-xl border border-line bg-surface px-6 py-3 font-medium hover:bg-stone-50">
              Sign in
            </Link>
          </div>
        </section>

        <AnswerPreview />

        <section className="grid gap-4 py-20 sm:grid-cols-2 lg:grid-cols-3">
          {promises.map(({ icon: Icon, title, body }) => (
            <div key={title} className="rounded-2xl border border-line bg-surface p-6">
              <Icon className="size-5 text-accent" />
              <h3 className="mt-4 font-semibold">{title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted">{body}</p>
            </div>
          ))}
        </section>
      </main>
      <footer className="border-t border-line py-8 text-center text-xs text-muted">
        Sourced: a first version, built for the ViralLens take-home.
      </footer>
    </div>
  );
}

/** A static illustration of what a cited answer looks like. */
function AnswerPreview() {
  return (
    <div className="mx-auto max-w-3xl rounded-2xl border border-line bg-surface p-2 shadow-xl shadow-stone-200/60">
      <div className="rounded-xl bg-canvas p-6">
        <div className="ml-auto w-fit max-w-md rounded-2xl rounded-br-md bg-ink px-4 py-2.5 text-sm text-white">
          What&apos;s the notice period if I want to terminate the contract?
        </div>
        <div className="mt-5 max-w-xl text-[15px] leading-7">
          Either party can terminate with <strong>60 days&apos; written notice</strong>
          <Chip n={1} />. If you terminate within the first 12 months, an early-termination fee of{" "}
          <strong>2 months&apos; fees</strong> applies
          <Chip n={2} />.
        </div>
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          <SourceCard n={1} doc="Master Services Agreement" page={7} quote="Either party may terminate this Agreement upon sixty (60) days' prior written notice." />
          <SourceCard n={2} doc="Master Services Agreement" page={8} quote="Early termination | Within 12 months | 2 months' fees" />
        </div>
      </div>
    </div>
  );
}

function Chip({ n }: { n: number }) {
  return (
    <sup className="ml-0.5 inline-grid size-4 place-items-center rounded bg-accent-soft text-[10px] font-semibold text-accent">
      {n}
    </sup>
  );
}

function SourceCard({ n, doc, page, quote }: { n: number; doc: string; page: number; quote: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-3 text-left">
      <div className="flex items-center gap-2 text-xs text-muted">
        <Chip n={n} /> {doc} · p. {page}
      </div>
      <p className="mt-1.5 text-sm leading-snug">
        <mark className="rounded bg-mark px-0.5">{quote}</mark>
      </p>
    </div>
  );
}
