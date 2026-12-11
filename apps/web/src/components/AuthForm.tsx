"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { api, ApiError, isServerWaking, waitForServer } from "@/lib/api";
import { Logo } from "./Logo";

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [waking, setWaking] = useState(false);
  const isSignup = mode === "signup";

  // Next.js keeps this page alive (hidden) after navigating to the app, so without a reset
  // the spinner and the typed password would still be there after signing out. Clear them
  // whenever the page is hidden; the email stays as a convenience.
  useLayoutEffect(() => {
    return () => {
      setBusy(false);
      setWaking(false);
      setPassword("");
      setError(null);
    };
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const attempt = () => (isSignup ? api.signup(email, password) : api.login(email, password));
    try {
      try {
        await attempt();
      } catch (err) {
        if (!isServerWaking(err)) throw err;
        // Free hosting: the API was asleep. Wait for it to boot, then try once more.
        setWaking(true);
        await waitForServer();
        await attempt();
      }
      router.replace("/app");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
      setBusy(false);
    } finally {
      setWaking(false);
    }
  }

  return (
    <div className="flex min-h-full flex-col items-center justify-center px-6 py-12">
      <Link href="/" className="mb-8">
        <Logo className="text-lg" />
      </Link>
      <div className="w-full max-w-sm rounded-2xl border border-line bg-surface p-8 shadow-sm">
        <h1 className="text-xl font-semibold">{isSignup ? "Create your account" : "Welcome back"}</h1>
        <p className="mt-1 text-sm text-muted">
          {isSignup ? "Your documents are private to this account." : "Sign in to your documents."}
        </p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          <label className="block">
            <span className="text-sm font-medium">Email</span>
            {/* Password managers (DuckDuckGo, 1Password, ...) tag login fields before React loads. */}
            <input
              suppressHydrationWarning
              type="email"
              required
              autoComplete="email"
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-sm outline-none focus:border-accent focus:ring-4 focus:ring-accent/10"
            />
          </label>
          <label className="block">
            <span className="text-sm font-medium">Password</span>
            <input
              suppressHydrationWarning
              type="password"
              required
              minLength={8}
              autoComplete={isSignup ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-sm outline-none focus:border-accent focus:ring-4 focus:ring-accent/10"
            />
            {isSignup && <span className="mt-1 block text-xs text-muted">At least 8 characters.</span>}
          </label>
          {error && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-ink py-2.5 text-sm font-medium text-on-ink hover:bg-ink-hover disabled:opacity-60"
          >
            {busy && <Loader2 className="size-4 animate-spin" />}
            {waking ? "Starting the server…" : isSignup ? "Create account" : "Sign in"}
          </button>
          {waking && (
            <p className="text-center text-xs text-muted" role="status">
              The server sleeps when nobody is using it. Waking it takes up to a minute; you&apos;ll be signed in
              automatically.
            </p>
          )}
        </form>
      </div>
      <p className="mt-6 text-sm text-muted">
        {isSignup ? "Already have an account? " : "New here? "}
        <Link href={isSignup ? "/login" : "/signup"} className="font-medium text-accent hover:underline">
          {isSignup ? "Sign in" : "Create an account"}
        </Link>
      </p>
    </div>
  );
}
