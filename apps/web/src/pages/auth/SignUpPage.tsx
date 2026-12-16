import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { AlertCircle, Loader2, UserPlus } from "lucide-react";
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
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group";
import { PasswordInput } from "../../components/auth/PasswordInput";
import FieldError from "../../components/errors/FieldError.tsx";
import ErrorNotice from "../../components/errors/ErrorNotice";
import { GitHubButton } from "../../components/auth/GitHubButton";
import { signUpWithEmail } from "../../lib/auth/email-auth.ts";
import { isEmailAlreadyRegistered } from "../../lib/auth/oauth.ts";
import {
  ensureAccountProvisioned,
  type AccountType,
} from "../../lib/auth/provisioning.ts";
import { formatAuthUserFacingError } from "../../lib/auth/auth-errors.ts";
import { useAuthStore } from "../../lib/auth/auth-store";

/**
 * Creation rules. 8 characters is stricter than the hosted project's
 * `minimum_password_length` of 6 on purpose — a policy the client enforces
 * can only ever be tighter than the server's, never looser, so this stays
 * compatible while setting a sensible floor for new credentials.
 */
const signUpSchema = z
  .object({
    fullName: z
      .string()
      .trim()
      .min(2, "Enter your full name or professional title."),
    accountType: z.enum(["personal", "business"]),
    companyName: z.string().optional(),
    email: z
      .string()
      .min(1, "Enter your email address.")
      .email("Enter a valid email address."),
    password: z
      .string()
      .min(8, "Password must be at least 8 characters.")
      .regex(/[a-zA-Z]/, "Include at least one letter."),
    confirmPassword: z.string().min(1, "Confirm your password."),
  })
  .superRefine((values, ctx) => {
    if (values.accountType === "business" && !values.companyName?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["companyName"],
        message: "Enter your surveying firm or company name.",
      });
    }
    if (values.password !== values.confirmPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["confirmPassword"],
        message: "Passwords do not match.",
      });
    }
  });

type SignUpValues = z.infer<typeof signUpSchema>;

/** The order the eye reads the form, which is the order the summary lists. */
const FIELD_ORDER = [
  "accountType",
  "fullName",
  "companyName",
  "email",
  "password",
  "confirmPassword",
] as const;

type SignUpFieldName = (typeof FIELD_ORDER)[number];

const FIELD_LABELS: Record<SignUpFieldName, string> = {
  accountType: "Account scope",
  fullName: "Full name / surveyor title",
  companyName: "Survey firm / organization",
  email: "Email",
  password: "Password",
  confirmPassword: "Confirm password",
};

/**
 * Stable ids for the inline messages. `aria-describedby` names these, so the
 * message is read out with the field it belongs to, and the summary can point
 * at the same text without a second copy of it.
 */
const ERROR_MESSAGE_IDS: Record<SignUpFieldName, string> = {
  accountType: "signup-account-type-error",
  fullName: "signup-full-name-error",
  companyName: "signup-company-name-error",
  email: "signup-email-error",
  password: "signup-password-error",
  confirmPassword: "signup-confirm-password-error",
};

const ERROR_SUMMARY_ID = "signup-error-summary";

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

export default function SignUpPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const setAuthLoading = useAuthStore((s) => s.setAuthLoading);
  const [error, setError] = useState<string | null>(null);

  const form = useForm<SignUpValues>({
    resolver: zodResolver(signUpSchema),
    defaultValues: {
      fullName: "",
      accountType: "personal",
      companyName: "",
      email: "",
      password: "",
      confirmPassword: "",
    },
    mode: "onSubmit",
  });

  const submitting = form.formState.isSubmitting;
  const accountType = form.watch("accountType");
  const { errors } = form.formState;

  // Only the fields on screen can be fixed from here: a firm name error left
  // behind by switching the scope back to personal is not one to point at.
  const summaryItems = FIELD_ORDER.filter(
    (name) => name !== "companyName" || accountType === "business",
  )
    .filter((name) => Boolean(errors[name]))
    .map((name) => ({
      name,
      label: FIELD_LABELS[name],
      message: errors[name]?.message ?? "",
    }));
  const hasFieldErrors = summaryItems.length > 0;

  useErrorTitle(hasFieldErrors);

  /**
   * Move focus to an offending field. Going through react-hook-form keeps the
   * target the control the form itself registered, rather than one guessed
   * from the DOM — except for the scope group, whose root is a plain
   * `role="radiogroup"` box that cannot take focus; there the chosen radio is
   * the right place to land.
   */
  function focusField(name: SignUpFieldName) {
    if (name === "accountType") {
      const scope = form.getValues("accountType");
      document.getElementById(`signup-scope-${scope}`)?.focus();
      return;
    }
    form.setFocus(name, { shouldSelect: true });
  }

  async function onSubmit(values: SignUpValues) {
    setError(null);
    // Wallet accounts keep their email only on the profile, and a provider
    // account whose email was claimed is refused at signup — so check the
    // profile mirror here and stop early with the fix in the message.
    try {
      if (await isEmailAlreadyRegistered(values.email)) {
        setError(
          "An account with this email already exists. Sign in instead — if you used a wallet with this address, sign in that way and add this email from Account settings.",
        );
        return;
      }
    } catch {
      // Unreachable: the helper fails open, but do not block signup on it.
    }
    try {
      const result = await signUpWithEmail({
        email: values.email,
        password: values.password,
        fullName: values.fullName,
        accountType: values.accountType as AccountType,
        companyName: values.companyName?.trim() || undefined,
        referralCode: searchParams.get("ref") ?? undefined,
      });

      // Email confirmation required: no session yet, so there is nothing to
      // provision — hand off to the verify screen instead.
      if (result.needsEmailVerification || !result.session) {
        navigate(
          `/verify-email?email=${encodeURIComponent(values.email.trim().toLowerCase())}`,
          { replace: true },
        );
        return;
      }

      if (result.user) {
        setAuthLoading(true);
        try {
          await ensureAccountProvisioned(result.user, {
            fullName: values.fullName.trim(),
            accountType: values.accountType as AccountType,
            companyName: values.companyName?.trim() || undefined,
            email: values.email.trim().toLowerCase(),
          });
        } finally {
          setAuthLoading(false);
        }
      }
      navigate("/workspace", { replace: true });
    } catch (err) {
      setAuthLoading(false);
      setError(
        formatAuthUserFacingError(err, "Could not create your account. Please try again."),
      );
    }
  }

  return (
    <AuthShell
      wide
      title="Create your account"
      footer={
        <p className="text-sm text-muted-foreground">
          Already have an account?{" "}
          <Link
            to="/login"
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            Sign in
          </Link>
        </p>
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
            className="grid grid-cols-1 items-start gap-x-3 gap-y-3 min-[520px]:grid-cols-2 sm:gap-x-4"
            noValidate
          >
            {/* The summary lists every offending field. react-hook-form has
                already put focus on the first of them, so this reports the
                state and takes focus only when one of its items is chosen. */}
            {hasFieldErrors ? (
              <div
                role="alert"
                aria-labelledby={ERROR_SUMMARY_ID}
                className="col-span-full rounded-md border border-destructive/40 bg-destructive/5 p-3"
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
              name="accountType"
              render={({ field }) => (
                <FormItem className="col-span-full gap-1.5">
                  <FormLabel>Account scope</FormLabel>
                  <FormControl
                    aria-invalid={errors.accountType ? true : undefined}
                    aria-describedby={
                      errors.accountType
                        ? ERROR_MESSAGE_IDS.accountType
                        : undefined
                    }
                  >
                    <RadioGroup
                      value={field.value}
                      onValueChange={field.onChange}
                      disabled={submitting}
                      className="auth-choice-set grid-cols-1 min-[420px]:grid-cols-2"
                    >
                      <LabelCard
                        id="signup-scope-personal"
                        value="personal"
                        current={field.value}
                        title="Personal"
                        subtitle="Independent surveyor"
                      />
                      <LabelCard
                        id="signup-scope-business"
                        value="business"
                        current={field.value}
                        title="Business Firm"
                        subtitle="Crews & dispatch"
                      />
                    </RadioGroup>
                  </FormControl>
                  {errors.accountType ? (
                    <FieldError id={ERROR_MESSAGE_IDS.accountType}>
                      {errors.accountType.message}
                    </FieldError>
                  ) : null}
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="fullName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Full name / surveyor title</FormLabel>
                  <FormControl
                    aria-invalid={errors.fullName ? true : undefined}
                    aria-describedby={
                      errors.fullName ? ERROR_MESSAGE_IDS.fullName : undefined
                    }
                  >
                    <Input
                      placeholder="e.g. Samuel Vance, PLS"
                      autoComplete="name"
                      disabled={submitting}
                      {...field}
                    />
                  </FormControl>
                  {errors.fullName ? (
                    <FieldError id={ERROR_MESSAGE_IDS.fullName}>
                      {errors.fullName.message}
                    </FieldError>
                  ) : null}
                </FormItem>
              )}
            />

            {accountType === "business" ? (
              <FormField
                control={form.control}
                name="companyName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Survey firm / organization</FormLabel>
                    <FormControl
                      aria-invalid={errors.companyName ? true : undefined}
                      aria-describedby={
                        errors.companyName
                          ? ERROR_MESSAGE_IDS.companyName
                          : undefined
                      }
                    >
                      <Input
                        placeholder="e.g. Apex Geospatial Engineering LLC"
                        autoComplete="organization"
                        disabled={submitting}
                        {...field}
                      />
                    </FormControl>
                    {errors.companyName ? (
                      <FieldError id={ERROR_MESSAGE_IDS.companyName}>
                        {errors.companyName.message}
                      </FieldError>
                    ) : null}
                  </FormItem>
                )}
              />
            ) : null}

            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem className={accountType === "business" ? "col-span-full" : undefined}>
                  <FormLabel>Email</FormLabel>
                  <FormControl
                    aria-invalid={errors.email ? true : undefined}
                    aria-describedby={
                      errors.email ? ERROR_MESSAGE_IDS.email : undefined
                    }
                  >
                    <Input
                      type="email"
                      placeholder="name@example.com"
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
                <FormItem>
                  <FormLabel>Password</FormLabel>
                  <FormControl
                    aria-invalid={errors.password ? true : undefined}
                    aria-describedby={
                      errors.password ? ERROR_MESSAGE_IDS.password : undefined
                    }
                  >
                    <PasswordInput
                      placeholder="At least 8 characters"
                      autoComplete="new-password"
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
                  <FormLabel>Confirm password</FormLabel>
                  <FormControl
                    aria-invalid={errors.confirmPassword ? true : undefined}
                    aria-describedby={
                      errors.confirmPassword
                        ? ERROR_MESSAGE_IDS.confirmPassword
                        : undefined
                    }
                  >
                    <PasswordInput
                      placeholder="Repeat your password"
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

            <Button type="submit" size="lg" className="col-span-full w-full" disabled={submitting}>
              {submitting ? (
                <>
                  <Loader2 className="animate-spin" aria-hidden="true" />
                  <span>Creating account…</span>
                </>
              ) : (
                <>
                  <UserPlus className="size-4" aria-hidden="true" />
                  <span>Create account</span>
                </>
              )}
            </Button>
          </form>
        </Form>

        <AuthRule>Or sign up with</AuthRule>

        <GitHubButton disabled={submitting} />
      </div>
    </AuthShell>
  );
}

/** Selectable personal / business card used by the scope radio group. */
function LabelCard({
  id,
  value,
  current,
  title,
  subtitle,
}: {
  id: string;
  value: AccountType;
  current: string;
  title: string;
  subtitle: string;
}) {
  const selected = current === value;
  return (
    <label
      htmlFor={id}
      className="auth-choice"
      data-selected={selected ? "true" : undefined}
    >
      <RadioGroupItem value={value} id={id} className="mt-0.5" />
      <span className="min-w-0">
        <span className="auth-choice-title">{title}</span>
        <span className="auth-choice-sub">{subtitle}</span>
      </span>
    </label>
  );
}
