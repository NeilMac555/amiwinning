"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { applyTheme } from "@/lib/settings";
import { BRAND } from "@/lib/brand";
import { UtmCapture } from "@/components/UtmCapture";
import { rememberReturnTo, sanitizeReturnTo } from "@/lib/return-to";

// The ?returnTo= on this page's own URL, if it is a safe profile path.
// Read from window.location rather than useSearchParams so the page
// doesn't need a Suspense boundary to prerender.
function returnToFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  return sanitizeReturnTo(
    new URLSearchParams(window.location.search).get("returnTo"),
  );
}

export default function SignInPage() {
  const router = useRouter();
  const { user, loading, configured, signInWithEmail } = useAuth();
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    applyTheme();
    // Park the profile the visitor came from so the magic-link callback
    // can send them back to it. No returnTo clears any older one.
    rememberReturnTo(returnToFromUrl());
  }, []);

  // UTM capture also runs here (the <UtmCapture /> below) in case the
  // user landed directly on /sign-in from a marketing link rather than
  // the landing page. Idempotent: an earlier capture is preserved.

  // If already signed in, bounce back to where they came from, or to
  // the dashboard when they didn't come from a profile.
  useEffect(() => {
    if (!loading && user) router.replace(returnToFromUrl() ?? "/");
  }, [loading, user, router]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    const { error } = await signInWithEmail(email);
    if (error) {
      setError(error);
      setSubmitting(false);
      return;
    }
    setSent(true);
    setSubmitting(false);
  };

  return <div className="public-auth-page">
    <UtmCapture />
    <header className="public-auth-header"><Link href="/" className="brand"><span className="brand-mark" aria-hidden="true"/>{BRAND.name}</Link><Link href="/sample">Sample profile</Link></header>
    <main className="public-auth-layout"><section className="public-auth-intro"><h1>Your record.<br/>Your perspective.</h1><p>One place to log your bets, understand your performance and follow shared records.</p><Link href="/">Back to Am I Up →</Link></section>
    <section className="public-auth-panel">{!configured?<NotConfiguredPanel/>:sent?<div role="status"><SentPanel email={email} onUseDifferent={()=>setSent(false)}/></div>:<form onSubmit={submit}>
      <h2>Create an account<br/>or sign in.</h2><p>Enter your email for a sign-in link. New here? The same flow creates your account. No password to remember.</p>
      <label htmlFor="signin-email">Email address</label><input id="signin-email" type="email" autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@example.com" required/>
      {error&&<p className="auth-error" role="alert">{error}</p>}
      <button className="btn-primary" type="submit" disabled={submitting||!email.trim()}>{submitting?"Sending link…":"Email me a sign-in link"}</button>
      <p className="auth-fine">By signing in you agree to keep your bet log honest.</p>
    </form>}</section></main>
    <footer className="public-auth-footer"><Link href="/terms">Terms</Link><Link href="/privacy">Privacy</Link></footer>
  </div>;
}

function SentPanel({
  email,
  onUseDifferent,
}: {
  email: string;
  onUseDifferent: () => void;
}) {
  return (
    <>
      <div
        style={{
          fontSize: 18,
          fontWeight: 600,
          letterSpacing: "-0.015em",
          marginBottom: 6,
          fontFamily: "var(--serif)",
          fontVariationSettings: '"opsz" 36',
        }}
      >
        Check your email
      </div>
      <div
        style={{
          fontSize: 13,
          color: "var(--text-muted)",
          marginBottom: 18,
        }}
      >
        We sent a sign-in link to{" "}
        <span className="mono" style={{ color: "var(--text)" }}>
          {email}
        </span>
        . Click it and you&rsquo;re in. Link expires in an hour.
      </div>
      <button
        onClick={onUseDifferent}
        style={{
          fontSize: 12,
          color: "var(--text-muted)",
          background: "none",
          border: 0,
          padding: 0,
          cursor: "pointer",
          textDecoration: "underline",
        }}
      >
        Use a different email
      </button>
    </>
  );
}

function NotConfiguredPanel() {
  return (
    <>
      <div
        style={{
          fontSize: 18,
          fontWeight: 600,
          letterSpacing: "-0.015em",
          marginBottom: 6,
          fontFamily: "var(--serif)",
          fontVariationSettings: '"opsz" 36',
        }}
      >
        Auth isn&rsquo;t wired up yet
      </div>
      <div
        style={{
          fontSize: 12.5,
          color: "var(--text-muted)",
          lineHeight: 1.5,
          marginBottom: 14,
        }}
      >
        To enable email sign-in, create a Supabase project and add these to
        your <span className="mono">.env.local</span>:
      </div>
      <pre
        className="mono"
        style={{
          fontSize: 11.5,
          padding: 12,
          background: "var(--surface-2)",
          border: "var(--border-w) solid var(--border)",
          borderRadius: 5,
          margin: 0,
          color: "var(--text-muted)",
          whiteSpace: "pre-wrap",
        }}
      >{`NEXT_PUBLIC_SUPABASE_URL=https://...
NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJh...`}</pre>
      <div
        style={{
          fontSize: 11.5,
          color: "var(--text-faint)",
          marginTop: 12,
        }}
      >
        Restart the dev server after pasting them in. Until then, the dashboard
        runs on localStorage only.
      </div>
    </>
  );
}
