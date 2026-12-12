import { useEffect, useState, type ReactNode } from "react";
import { Loader2, ShieldCheck } from "lucide-react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import ErrorNotice from "../errors/ErrorNotice";
import { signOut } from "../../lib/auth/session.ts";
import {
  assuranceState,
  challengePhoneFactor,
  verifyPhoneFactor,
  verifiedPhoneFactor,
} from "../../lib/auth/phone-factor.ts";

/**
 * The second step of sign-in: a code, after the credential that got this far.
 *
 * The gate runs once per page load because the answer is in the session, not in
 * the route. It asks Auth how far the session has got: `aal2` means every factor
 * the account has is satisfied, so the app renders; `aal1` with a next level of
 * `aal2` means a code is still owed, and nothing else renders until it arrives.
 *
 * If the check itself fails, the app stays usable and the failure is reported.
 * That is deliberate: the protection that cannot be skipped is the `aal` claim
 * the database enforces, and pretending a broken network call protects an
 * account would only lock people out of their own work.
 */
export default function SecondFactorGate({ children }: { children: ReactNode }) {
  const [checking, setChecking] = useState(true);
  const [factorId, setFactorId] = useState<string | null>(null);
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function askForCode(id: string) {
    setChallengeId(await challengePhoneFactor(id));
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const state = await assuranceState();
        if (cancelled || !state.needsStepUp) return;
        const factor = await verifiedPhoneFactor();
        if (cancelled || !factor) return;
        const id = await challengePhoneFactor(factor.id);
        if (cancelled) return;
        setFactorId(factor.id);
        setChallengeId(id);
      } catch (err) {
        console.error("[second-factor] the session could not be read", err);
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function verify() {
    if (!factorId || !challengeId) return;
    setBusy(true);
    setError(null);
    try {
      await verifyPhoneFactor({ factorId, challengeId, code });
      setFactorId(null);
      setChallengeId(null);
      setCode("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "That code was not accepted.");
    } finally {
      setBusy(false);
    }
  }

  if (checking) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-sm text-muted-foreground">
        <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
        Checking your session…
      </div>
    );
  }

  if (!factorId || !challengeId) return <>{children}</>;

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-sm space-y-4">
        <div className="space-y-1.5">
          <h1 className="flex items-center gap-2 text-lg font-semibold">
            <ShieldCheck className="size-5 text-primary" aria-hidden="true" />
            One more step
          </h1>
          <p className="text-sm text-muted-foreground">
            We texted a code to the phone on this account. Enter it to finish signing in.
          </p>
        </div>

        {error ? (
          <ErrorNotice tone="danger" onDismiss={() => setError(null)}>
            {error}
          </ErrorNotice>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="step-up-code">Code</Label>
          <Input
            id="step-up-code"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="123456"
            className="w-32 font-mono tracking-[0.2em]"
            autoFocus
          />
        </div>

        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy || code.trim().length < 6} onClick={() => void verify()}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            Verify and continue
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setCode("");
              setError(null);
              void askForCode(factorId).catch((err: unknown) => {
                setError(err instanceof Error ? err.message : "A new code could not be sent.");
              });
            }}
          >
            Send a new code
          </Button>
        </div>

        <button
          type="button"
          className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          onClick={() => void signOut()}
        >
          Sign out instead
        </button>
      </div>
    </div>
  );
}
