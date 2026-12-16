import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { AlertCircle, ArrowLeft, KeyRound, Loader2 } from "lucide-react";
import AuthShell, { AuthMark } from "../../components/auth/AuthShell";
import { Button } from "../../components/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
} from "../../components/ui/form";
import { PasswordInput } from "../../components/auth/PasswordInput";
import FieldError from "../../components/errors/FieldError.tsx";
import ErrorNotice from "../../components/errors/ErrorNotice";
import { setPassword } from "../../lib/auth/email-auth.ts";
import {
  consumePasswordRecoverySession,
  getCurrentSession,
  onAuthStateChange,
} from "../../lib/auth/session.ts";
import {
  getAuthUrlError,
  getPasswordRecoveryTokenHash,
  getPasswordRecoveryTokenType,
  hasPkceRecoveryCode,
  isPasswordRecoveryUrl,
} from "../../lib/auth/auth-url.ts";
import { formatAuthUserFacingError } from "../../lib/auth/auth-errors.ts";
import { redeemRecoveryTokenHash } from "../../lib/auth/recovery.ts";
import { useAuthStore } from "../../lib/auth/auth-store";

const resetSchema = z
  .object({
    password: z
      .string()
      .min(8, "Password must be at least 8 characters.")
      .regex(/[a-zA-Z]/, "Include at least one letter."),
    confirmPassword: z.string().min(1, "Confirm your new password."),
  })
  .superRefine((values, ctx) => {
    if (values.password !== values.confirmPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["confirmPassword"],
        message: "Passwords do not match.",
      });
    }
  });

type ResetValues = z.infer<typeof resetSchema>;

/** The order the eye reads the form, which is the order the summary lists. */
const FIELD_ORDER = ["password", "confirmPassword"] as const;

type ResetFieldName = (typeof FIELD_ORDER)[number];

const FIELD_LABELS: Record<ResetFieldName, string> = {
  password: "New password",
  confirmPassword: "Confirm new password",
};

/**
 * Stable ids for the inline messages. `aria-describedby` names these, so the
 * message is read out with the field it belongs to, and the summary can point
 * at the same text without a second copy of it.
 */
const ERROR_MESSAGE_IDS: Record<ResetFieldName, string> = {
  password: "reset-password-error",
  confirmPassword: "reset-confirm-password-error",
};

const ERROR_SUMMARY_ID = "reset-error-summary";

/**
 * Prefix the tab title while the form is showing errors, then put the original
 * back when they clear or the page unmounts. The title is the first thing a
 * screen-reader user hears on returning to a tab; "Error: " says the failed
 * submit is still on screen.
 */
function useErrorTitle(hasErrors: boolean) {
  useEffect(() => {
    if (!hasErrors) return;
    const previous = document.title;
    document.title = previous.startsWith("Error: ")
      ? previous
      : `Error: ${previous}`;
    return () => {
      document.title = previous;
    };
  }, [hasErrors]);
}

/**
 * Step 2 of password recovery: choose the new password.
 *
 * A recovery link arrives in one of three shapes, and all three end here:
 *
 * - the session in the URL fragment (`#access_token=…&type=recovery`), which
 *   `detectSessionInUrl` exchanges while the page loads;
 * - a PKCE code (`?code=…&flow_id=…`), which is exchanged the same way;
 * - a token hash (`?token_hash=…`), which this page exchanges itself.
 *
 * Without a session there is nothing to set a password against, and the honest
 * response is to say why rather than pretending the form worked.
 */
export default function ResetPasswordPage() {
  const navigate = useNavigate();
  const setAuthLoading = useAuthStore((s) => s.setAuthLoading);
  const [ready, setReady] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const form = useForm<ResetValues>({
    resolver: zodResolver(resetSchema),
    defaultValues: { password: "", confirmPassword: "" },
    mode: "onSubmit",
  });

  const submitting = form.formState.isSubmitting;
  const { errors } = form.formState;

  const summaryItems = FIELD_ORDER.filter((name) => Boolean(errors[name])).map(
    (name) => ({
      name,
      label: FIELD_LABELS[name],
      message: errors[name]?.message ?? "",
    }),
  );
  const hasFieldErrors = summaryItems.length > 0;

  useErrorTitle(hasFieldErrors);

  /**
   * Move focus to an offending field. Going through react-hook-form keeps the
   * target the control the form itself registered, rather than one guessed
   * from the DOM.
   */
  function focusField(name: ResetFieldName) {
    form.setFocus(name, { shouldSelect: true });
  }

  useEffect(() => {
    let cancelled = false;
    const invalidLinkMessage =
      "This reset link is invalid or has expired. Request a new one below.";
    const urlError = getAuthUrlError();

    if (urlError) {
      setLinkError(formatAuthUserFacingError(urlError, invalidLinkMessage));
      return;
    }

    let isReady = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const markReady = () => {
      if (cancelled || isReady) return;
      isReady = true;
      if (timerId) clearTimeout(timerId);
      setReady(true);
    };

    // Subscribe before checking the URL. Supabase may finish its code exchange
    // during initialization and emit PASSWORD_RECOVERY before this effect runs.
    const subscription = onAuthStateChange((event, session) => {
      if (!cancelled && event === "PASSWORD_RECOVERY" && session) {
        markReady();
      }
    });

    if (consumePasswordRecoverySession()) {
      markReady();
    }

    // Handle the case where the PKCE exchange completed before this component
    // mounted — the PASSWORD_RECOVERY event already fired and was missed, but
    // the session is now stored. getSession() returns it directly.
    void getCurrentSession().then((session) => {
      if (!cancelled && !isReady && session) {
        markReady();
      }
    });

    // A link that carries the token hash holds nothing to redeem locally: the
    // token is exchanged for a session here, so it works in any browser.
    const tokenHash = getPasswordRecoveryTokenHash();
    if (tokenHash) {
      void redeemRecoveryTokenHash(tokenHash, getPasswordRecoveryTokenType())
        .then((session) => {
          if (cancelled) return;
          if (session) {
            markReady();
          } else {
            setLinkError(invalidLinkMessage);
          }
        })
        .catch((error) => {
          if (cancelled) return;
          setLinkError(formatAuthUserFacingError(error, invalidLinkMessage));
        });
      return () => {
        cancelled = true;
        if (timerId) clearTimeout(timerId);
        subscription.unsubscribe();
      };
    }

    if (isPasswordRecoveryUrl()) {
      // Auth normally removes code/hash parameters after exchanging them. A
      // parameter that remains means no recovery event established a session.
      timerId = setTimeout(() => {
        if (cancelled || isReady) return;
        setLinkError(
          hasPkceRecoveryCode()
            ? "This link can only be completed in the browser that requested it. Open it there, or request a new link below."
            : invalidLinkMessage,
        );
      }, 2500);
    }

    return () => {
      cancelled = true;
      if (timerId) clearTimeout(timerId);
      subscription.unsubscribe();
    };
  }, []);

  async function onSubmit(values: ResetValues) {
    setError(null);
    try {
      await setPassword(values.password);
      setDone(true);
      setAuthLoading(true);
      // The session is already live; App.tsx maps it on the next event.
      window.setTimeout(() => navigate("/workspace", { replace: true }), 900);
    } catch (err) {
      setAuthLoading(false);
      setError(
        formatAuthUserFacingError(err, "Could not set your new password. Please try again."),
      );
    }
  }

  if (done) {
    return (
      <AuthShell
        title="Password updated"
        description="You're signed in with your new password."
        footer={
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            Continue to SiteSurveyor
            <ArrowLeft className="size-4 rotate-180" aria-hidden="true" />
          </Link>
        }
      >
        <div className="auth-content auth-note">
          <AuthMark tone="success">
            <KeyRound className="size-5" aria-hidden="true" />
          </AuthMark>

          <p className="auth-note-lead">Taking you to your workspace…</p>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Choose a new password"
      description="Pick something you don't use elsewhere."
      footer={
        <Link
          to="/forgot-password"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Request a new link
        </Link>
      }
    >
      <div className="auth-content">
        {linkError ? (
          <ErrorNotice tone="danger">{linkError}</ErrorNotice>
        ) : (
          <>
            {error ? (
              <ErrorNotice tone="danger" onDismiss={() => setError(null)}>
                {error}
              </ErrorNotice>
            ) : null}

            {!ready ? (
              <p role="status" className="auth-status">
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                Verifying your reset link…
              </p>
            ) : (
              <Form {...form}>
                <form
                  onSubmit={form.handleSubmit(onSubmit)}
                  className="space-y-3"
                  noValidate
                >
                  {/* The summary lists every offending field. react-hook-form
                      has already put focus on the first of them, so this
                      reports the state and takes focus only when one of its
                      items is chosen. */}
                  {hasFieldErrors ? (
                    <div
                      role="alert"
                      aria-labelledby={ERROR_SUMMARY_ID}
                      className="rounded-md border border-destructive/40 bg-destructive/5 p-3"
                    >
                      <h2
                        id={ERROR_SUMMARY_ID}
                        className="flex items-center gap-1.5 text-sm font-medium text-destructive"
                      >
                        <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                        Check the form
                      </h2>
                      <ul className="mt-2 space-y-1 text-sm">
                        {summaryItems.map((item) => (
                          <li key={item.name}>
                            <button
                              type="button"
                              onClick={() => focusField(item.name)}
                              className="text-left text-destructive underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                            >
                              {item.label}: {item.message}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  <FormField
                    control={form.control}
                    name="password"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>New password</FormLabel>
                        <FormControl
                          aria-invalid={errors.password ? true : undefined}
                          aria-describedby={
                            errors.password
                              ? ERROR_MESSAGE_IDS.password
                              : undefined
                          }
                        >
                          <PasswordInput
                            placeholder="At least 8 characters"
                            autoComplete="new-password"
                            autoFocus
                            disabled={submitting}
                            {...field}
                          />
                        </FormControl>
                        {errors.password ? (
                          <FieldError id={ERROR_MESSAGE_IDS.password}>
                            {errors.password.message}
                          </FieldError>
                        ) : null}
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="confirmPassword"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Confirm new password</FormLabel>
                        <FormControl
                          aria-invalid={errors.confirmPassword ? true : undefined}
                          aria-describedby={
                            errors.confirmPassword
                              ? ERROR_MESSAGE_IDS.confirmPassword
                              : undefined
                          }
                        >
                          <PasswordInput
                            placeholder="Repeat your new password"
                            autoComplete="new-password"
                            disabled={submitting}
                            {...field}
                          />
                        </FormControl>
                        {errors.confirmPassword ? (
                          <FieldError id={ERROR_MESSAGE_IDS.confirmPassword}>
                            {errors.confirmPassword.message}
                          </FieldError>
                        ) : null}
                      </FormItem>
                    )}
                  />

                  <Button
                    type="submit"
                    size="lg"
                    className="w-full"
                    disabled={submitting}
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="animate-spin" aria-hidden="true" />
                        <span>Updating password…</span>
                      </>
                    ) : (
                      <>
                        <KeyRound className="size-4" aria-hidden="true" />
                        <span>Set new password</span>
                      </>
                    )}
                  </Button>
                </form>
              </Form>
            )}
          </>
        )}
      </div>
    </AuthShell>
  );
}
