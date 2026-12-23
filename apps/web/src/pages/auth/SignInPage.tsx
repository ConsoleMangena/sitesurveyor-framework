import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { AlertCircle, Loader2 } from "lucide-react";
import AuthShell, { AuthRule } from "../../components/auth/AuthShell";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
} from "../../components/ui/form";
import { PasswordInput } from "../../components/auth/PasswordInput";
import { Checkbox } from "../../components/ui/checkbox";
import { Label } from "../../components/ui/label";
import FieldError from "../../components/errors/FieldError.tsx";
import ErrorNotice from "../../components/errors/ErrorNotice";
import { GitHubButton } from "../../components/auth/GitHubButton";
import { signInWithEmail, type EmailSignInInput } from "../../lib/auth/email-auth.ts";
import { ensureAccountProvisioned } from "../../lib/auth/provisioning.ts";
import { formatAuthUserFacingError } from "../../lib/auth/auth-errors.ts";
import { useAuthStore } from "../../lib/auth/auth-store";
import { setRememberDevice } from "../../lib/auth/sessionPersistence.ts";
import { isTauri } from "../../lib/desktop/tauri";

/**
 * Sign-in schema. The password floor is deliberately 1 character: this form
 * only ever *checks* an existing credential, and rejecting a legitimate
 * short password here would lock people out of accounts they already have.
 * (Creating one uses the stricter 8-character rule on the sign-up form.)
 */
const signInSchema = z.object({
  email: z
    .string()
    .min(1, "Enter your email address.")
    .email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
});

type SignInValues = z.infer<typeof signInSchema>;

/** The order the eye reads the form, which is the order the summary lists. */
const FIELD_ORDER = ["email", "password"] as const;

type SignInFieldName = (typeof FIELD_ORDER)[number];

const FIELD_LABELS: Record<SignInFieldName, string> = {
  email: "Email Address",
  password: "Password",
};

/**
 * Stable ids for the inline messages. `aria-describedby` names these, so the
 * message is read out with the field it belongs to, and the summary can point
 * at the same text without a second copy of it.
 */
const ERROR_MESSAGE_IDS: Record<SignInFieldName, string> = {
  email: "signin-email-error",
  password: "signin-password-error",
};

const ERROR_SUMMARY_ID = "signin-error-summary";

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
 * The sign-in screen, laid out as the Mantis template's Login page: the
 * heading and the cross-link on one baseline, label-above-field rows, the
 * secondary action on its own line under the fields, and one full-width
 * button.
 *
 * The template's form is a Formik demo that submits nowhere; this keeps the
 * screen and swaps in the real credential flow — email sign-in, provisioning,
 * and the GitHub provider below the rule.
 *
 * The template's "Keep me sign in" box is here and does what it says: the
 * choice is handed to the auth storage adapter (`lib/auth/sessionPersistence`)
 * before the request that writes a token, so an unticked box puts the session
 * in `sessionStorage` and the tab's close ends it. It is hidden in the desktop
 * shell, whose session lives in the OS keychain and has no tab-scoped
 * equivalent.
 */
export default function SignInPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const setAuthLoading = useAuthStore((s) => s.setAuthLoading);
  const [error, setError] = useState<string | null>(null);
  // Remembered by default: that is what the app did before the box existed, so
  // the control can only ever opt *out* of a longer-lived session.
  const [remember, setRemember] = useState(true);
  // The desktop shell keeps the session in the OS keychain, which has no
  // tab-scoped equivalent, so the box would change nothing there.
  const showRemember = !isTauri();

  const form = useForm<SignInValues>({
    resolver: zodResolver(signInSchema),
    defaultValues: { email: "", password: "" },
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
  function focusField(name: SignInFieldName) {
    form.setFocus(name, { shouldSelect: true });
  }

  async function onSubmit(values: SignInValues) {
    setError(null);
    // Read by the auth storage adapter as the session is written, so it has to
    // be set before the sign-in that creates it.
    setRememberDevice(remember);
    try {
      const { user } = await signInWithEmail(values as EmailSignInInput);
      if (!user) throw new Error("Sign-in did not return an account.");

      // The workspace mapping refuses sessions without a profile, so make
      // sure this account has one before handing control to the router.
      setAuthLoading(true);
      try {
        await ensureAccountProvisioned(user);
      } finally {
        setAuthLoading(false);
      }
      const requestedPath = (location.state as { from?: unknown } | null)?.from;
      const returnTo = typeof requestedPath === "string" && requestedPath.startsWith("/") && !requestedPath.startsWith("//")
        ? requestedPath
        : "/";
      navigate(returnTo, { replace: true });
    } catch (err) {
      setAuthLoading(false);
      setError(formatAuthUserFacingError(err, "Sign-in failed. Check your email and password and try again."));
    }
  }

  return (
    <AuthShell
      title="Login"
      headingAside={
        <Link to="/signup" className="auth-head-link">
          Don&apos;t have an account?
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
            className="space-y-6"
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
              name="email"
              render={({ field }) => (
                <FormItem className="gap-2">
                  <FormLabel>Email Address</FormLabel>
                  <FormControl
                    aria-invalid={errors.email ? true : undefined}
                    aria-describedby={
                      errors.email ? ERROR_MESSAGE_IDS.email : undefined
                    }
                  >
                    <Input
                      type="email"
                      placeholder="Enter email address"
                      autoComplete="email"
                      inputMode="email"
                      disabled={submitting}
                      {...field}
                    />
                  </FormControl>
                  {errors.email ? (
                    <FieldError id={ERROR_MESSAGE_IDS.email}>
                      {errors.email.message}
                    </FieldError>
                  ) : null}
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem className="gap-2">
                  <FormLabel>Password</FormLabel>
                  <FormControl
                    aria-invalid={errors.password ? true : undefined}
                    aria-describedby={
                      errors.password ? ERROR_MESSAGE_IDS.password : undefined
                    }
                  >
                    <PasswordInput
                      placeholder="Enter password"
                      autoComplete="current-password"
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

            {/* The template's own row: the persistence checkbox on the left,
                the cross-link to recovery on the right. */}
            <div className="flex items-center justify-between gap-3">
              {showRemember ? (
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="keep-signed-in"
                    checked={remember}
                    onCheckedChange={(checked) => setRemember(checked === true)}
                    disabled={submitting}
                  />
                  <Label
                    htmlFor="keep-signed-in"
                    className="text-sm font-normal text-muted-foreground"
                  >
                    Keep me sign in
                  </Label>
                </div>
              ) : (
                <span aria-hidden="true" />
              )}
              <Link
                to="/forgot-password"
                className="text-sm font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              >
                Forgot Password?
              </Link>
            </div>

            <Button type="submit" size="lg" className="w-full" disabled={submitting}>
              {submitting ? (
                <>
                  <Loader2 className="animate-spin" aria-hidden="true" />
                  <span>Signing in…</span>
                </>
              ) : (
                <span>Login</span>
              )}
            </Button>
          </form>
        </Form>

        <AuthRule>Or continue with</AuthRule>

        <GitHubButton disabled={submitting} />
      </div>
    </AuthShell>
  );
}
