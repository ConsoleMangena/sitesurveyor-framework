import { useCallback, useEffect, useState } from "react";
import { Loader2, MessageSquare, ShieldCheck, Trash2 } from "lucide-react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Badge } from "../ui/badge";
import ErrorNotice from "../errors/ErrorNotice";
import {
  enrolPhoneFactor,
  listPhoneFactors,
  removePhoneFactor,
  verifyPhoneFactor,
  type PhoneFactor,
} from "../../lib/auth/phone-factor.ts";

/**
 * "Two-factor authentication" — the phone that receives a code after the
 * password is accepted.
 *
 * The number is not a way in; it is the thing asked for *after* a way in. So the
 * copy never offers it as a sign-in method, and removing it only costs the
 * second step, never access.
 */
export default function PhoneTwoFactor({
  onChanged,
}: {
  onChanged?: () => void | Promise<void>;
}) {
  const [factors, setFactors] = useState<PhoneFactor[]>([]);
  const [loading, setLoading] = useState(true);
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState<{ factorId: string; challengeId: string } | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setFactors(await listPhoneFactors());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Your second factor could not be read.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const active = factors.find((factor) => factor.verified) ?? null;

  async function sendCode() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const started = await enrolPhoneFactor(phone);
      setPending(started);
      setNotice(`We texted a code to ${phone.trim()}. It expires in a few minutes.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The code could not be sent.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmCode() {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      await verifyPhoneFactor({ ...pending, code });
      setPending(null);
      setCode("");
      setPhone("");
      setNotice("Two-factor authentication is on. Sign-in will now ask for a code.");
      await refresh();
      await onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That code was not accepted.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!active) return;
    setBusy(true);
    setError(null);
    try {
      await removePhoneFactor(active.id);
      setConfirmingRemove(false);
      setNotice("The phone factor was removed. Sign-in no longer asks for a code.");
      await refresh();
      await onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The factor could not be removed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="border-b pb-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <ShieldCheck className="size-4 text-primary" aria-hidden="true" />
          Two-factor authentication
        </h3>
        <p className="text-xs text-muted-foreground">
          A code sent by text message, asked for after your password. It is never a way
          in on its own.
        </p>
      </div>

      {error ? (
        <div className="pt-3">
          <ErrorNotice tone="danger" onDismiss={() => setError(null)}>
            {error}
          </ErrorNotice>
        </div>
      ) : null}
      {notice && !error ? (
        <div className="pt-3">
          <ErrorNotice tone="success" onDismiss={() => setNotice(null)}>
            {notice}
          </ErrorNotice>
        </div>
      ) : null}

      {loading ? (
        <p className="flex items-center gap-2 py-3 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          Reading your factors…
        </p>
      ) : pending ? (
        <div className="space-y-2 py-3">
          <Label htmlFor="mfa-code">Code from the message</Label>
          <Input
            id="mfa-code"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="123456"
            className="w-32 font-mono tracking-[0.2em]"
          />
          <div className="flex flex-wrap gap-2 pt-1">
            <Button type="button" disabled={busy || code.trim().length < 6} onClick={() => void confirmCode()}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              Turn on
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setPending(null);
                setCode("");
                setNotice(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : active ? (
        <div className="flex flex-wrap items-center gap-3 py-3">
          <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
            <MessageSquare className="size-4" aria-hidden="true" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-2 text-sm font-medium">
              Text message
              <Badge variant="secondary" className="text-[10px]">
                On
              </Badge>
            </span>
            <span className="truncate font-mono text-xs text-muted-foreground">
              {active.phone ?? "number hidden"}
            </span>
          </span>
          {confirmingRemove ? (
            <span className="flex items-center gap-2">
              <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => void remove()}>
                Remove it
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmingRemove(false)}>
                Keep it
              </Button>
            </span>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-2"
              disabled={busy}
              onClick={() => setConfirmingRemove(true)}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              Remove
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-2 py-3">
          <Label htmlFor="mfa-phone">Phone number</Label>
          <Input
            id="mfa-phone"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            inputMode="tel"
            autoComplete="tel"
            placeholder="+263771234567"
            className="max-w-xs font-mono"
          />
          <p className="text-xs text-muted-foreground">
            Include the country code. We send one code to prove the number is yours.
          </p>
          <Button type="button" disabled={busy || phone.trim().length < 8} onClick={() => void sendCode()}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            Send code
          </Button>
        </div>
      )}
    </div>
  );
}
