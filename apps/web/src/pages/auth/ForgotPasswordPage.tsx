import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, Loader2, Mail } from "lucide-react";
import AuthShell, { AuthMark } from "../../components/auth/AuthShell";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
} from "../../components/ui/form";
import FieldError from "../../components/errors/FieldError.tsx";
import ErrorNotice from "../../components/errors/ErrorNotice";
import { sendPasswordReset } from "../../lib/auth/email-auth.ts";
import { formatAuthUserFacingError } from "../../lib/auth/auth-errors.ts";

const forgotSchema = z.object({
  email: z
    .string()
    .min(1, "Enter your email address.")
    .email("Enter a valid email address."),
});

type ForgotValues = z.infer<typeof forgotSchema>;

const EMAIL_LABEL = "Email";

/**
 * Stable id for the inline message. `aria-describedby` names it, so the
 * message is read out with the field it belongs to, and the summary points at
 * the same text without a second copy of it.
 */
const EMAIL_ERROR_ID = "forgot-email-error";
const ERROR_SUMMARY_ID = "forgot-error-summary";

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
 * Step 1 of password recovery: request the link.
 *
 * GoTrue intentionally returns success for unknown addresses so this screen
 * cannot be used to enumerate accounts — the confirmation text below is
 * therefore identical whether or not the address exists.
 */
export default function ForgotPasswordPage() {
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  const form = useForm<ForgotValues>({
    resolver: zodResolver(forgotSchema),
    defaultValues: { email: "" },
    mode: "onSubmit",
  });

  const submitting = form.formState.isSubmitting;
  const { errors } = form.formState;

  const emailError = errors.email?.message;
  const hasFieldErrors = Boolean(emailError);

  useErrorTitle(hasFieldErrors);

  async function onSubmit(values: ForgotValues) {
    setError(null);
    try {
      await sendPasswordReset(values.email);
      setSentTo(values.email.trim().toLowerCase());
    } catch (err) {
      setError(
        formatAuthUserFacingError(err, "Could not send the reset link. Please try again."),
      );
    }
  }

  if (sentTo) {
    return (
      <AuthShell
        title="Check your email"
        description="We sent a password reset link."
        footer={
          <Link
            to="/login"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            Back to sign in
          </Link>
        }
      >
        <div className="auth-content auth-note">
          <AuthMark tone="success">
            <CheckCircle2 className="size-5" aria-hidden="true" />
          </AuthMark>

          <div className="auth-note-body">
            <h2 className="auth-note-title">Reset link sent</h2>
            <p className="auth-note-lead">
              If an account exists for <span className="auth-value">{sentTo}</span>, a
              link to set a new password is on its way. It expires shortly.
            </p>
            <p className="auth-note-fine">
              Didn&apos;t get it? Check spam, or{" "}
              <button
                type="button"
                className="font-medium text-foreground underline-offset-4 hover:underline"
                onClick={() => {
                  setSentTo(null);
                  form.reset({ email: sentTo });
                }}
              >
                try another address
              </button>
              .
            </p>
          </div>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Reset your password"
      description="We'll email you a link to set a new one."
      footer={
        <Link
          to="/login"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back to sign in
        </Link>
      }
    >
      <div className="auth-content">
        {error ? (
          <ErrorNotice tone="danger" onDismiss={() => setError(null)}>
            {error}
          </ErrorNotice>
        ) : null}

        <Form {...form}>
          <form
            onSubmit={form.handleSubmit(onSubmit)}
            className="space-y-3"
            noValidate
          >
            {/* The summary lists every offending field. react-hook-form has
                already put focus on the first of them, so this reports the
                state and takes focus only when one of its items is chosen. */}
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
                  <li>
                    <button
                      type="button"
                      onClick={() => form.setFocus("email", { shouldSelect: true })}
                      className="text-left text-destructive underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      {EMAIL_LABEL}: {emailError}
                    </button>
                  </li>
                </ul>
              </div>
            ) : null}

            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Email</FormLabel>
                  <FormControl
                    aria-invalid={emailError ? true : undefined}
                    aria-describedby={emailError ? EMAIL_ERROR_ID : undefined}
                  >
                    <Input
                      type="email"
                      placeholder="name@example.com"
                      autoComplete="email"
                      inputMode="email"
                      autoFocus
                      disabled={submitting}
                      {...field}
                    />
                  </FormControl>
                  {emailError ? (
                    <FieldError id={EMAIL_ERROR_ID}>{emailError}</FieldError>
                  ) : null}
                </FormItem>
              )}
            />

            <Button type="submit" size="lg" className="w-full" disabled={submitting}>
              {submitting ? (
                <>
                  <Loader2 className="animate-spin" aria-hidden="true" />
                  <span>Sending link…</span>
                </>
              ) : (
                <>
                  <Mail className="size-4" aria-hidden="true" />
                  <span>Send reset link</span>
                </>
              )}
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="lg"
              className="w-full"
              disabled={submitting}
              asChild
            >
              <Link to="/login">
                <ArrowRight className="size-4" aria-hidden="true" />
                <span>I remember my password</span>
              </Link>
            </Button>
          </form>
        </Form>
      </div>
    </AuthShell>
  );
}
