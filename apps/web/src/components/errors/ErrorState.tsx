import { useEffect, useRef } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Clock,
  Compass,
  Home,
  LifeBuoy,
  LockKeyhole,
  LogIn,
  RefreshCw,
  RotateCw,
  ServerCrash,
  WifiOff,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import AuthBackground from "@/components/AuthBackground";
import { clearSiteData } from "@/lib/clearSiteData.ts";
import { isDynamicImportError } from "@/components/appErrorUtils.ts";

export type AppErrorKind =
  | "runtime"
  | "chunk"
  | "offline"
  | "not-found"
  | "forbidden"
  | "unauthorized"
  | "server-error"
  | "maintenance";

/**
 * Where a footer action sends the reader.
 *
 * `retry` prefers the caller's `onRetry` and falls back to a reload, so the
 * same component works inside the error boundary (which can reset its own
 * state) and on a plain route (which cannot).
 */
type ErrorActionTarget =
  | "retry"
  | "home"
  | "back"
  | "workspace"
  | "login"
  | "clear-site-data";

type ErrorActionVariant = "default" | "outline" | "ghost";

interface ErrorAction {
  label: string;
  target: ErrorActionTarget;
  variant: ErrorActionVariant;
  icon: LucideIcon;
}

interface ErrorStateContent {
  /**
   * The muted status line above the heading: the numeric status followed by a
   * two-word description, or words only where the kind has no status code.
   * It carries the code so the heading never has to.
   */
  status: string;
  /** Plain-language heading. Never a status number. */
  title: string;
  /** Browser tab title, so a shared or restored tab says what went wrong. */
  documentTitle: string;
  message: string;
  steps: string[];
  actions: ErrorAction[];
  icon: LucideIcon;
}

const APP_NAME = "SiteSurveyor";

const content: Record<AppErrorKind, ErrorStateContent> = {
  runtime: {
    status: "Runtime error",
    title: "Something went wrong on this page",
    documentTitle: `Something went wrong – ${APP_NAME}`,
    message:
      "The page could not finish loading. Your work is safe. Try again or return to the home page.",
    steps: [
      "Try again — most interruptions clear on a second load.",
      "Check that your connection is stable.",
      "Go home and reopen the page you were working on.",
    ],
    actions: [
      { label: "Try again", target: "retry", variant: "default", icon: RotateCw },
      { label: "Go home", target: "home", variant: "outline", icon: Home },
    ],
    icon: AlertTriangle,
  },
  chunk: {
    status: "Update required",
    title: "This page needs a fresh copy",
    documentTitle: `Update required – ${APP_NAME}`,
    message:
      "The app was updated while this page was open. Refresh the app to load the latest version.",
    steps: [
      "Refresh the app to pull the latest version.",
      "Refreshing clears the app cache, so you may need to sign in again.",
      "Reopen the page you were working on.",
    ],
    actions: [
      {
        label: "Refresh app",
        target: "clear-site-data",
        variant: "default",
        icon: RefreshCw,
      },
    ],
    icon: RotateCw,
  },
  offline: {
    status: "Offline",
    title: "You are offline",
    documentTitle: `You are offline – ${APP_NAME}`,
    message:
      "There is no connection right now. Work you already queued is kept on this device and syncs once you are back online.",
    steps: [
      "Reconnect to Wi-Fi or mobile data.",
      "Queued changes stay on this device until they sync.",
      "Try again once you are back online.",
    ],
    actions: [
      { label: "Try again", target: "retry", variant: "default", icon: RotateCw },
      { label: "Go home", target: "home", variant: "outline", icon: Home },
    ],
    icon: WifiOff,
  },
  "not-found": {
    status: "404 Not found",
    title: "We cannot find that page",
    documentTitle: `Page not found – ${APP_NAME}`,
    message:
      "The address may be mistyped, or the page may have moved since it was saved.",
    steps: [
      "Check the address for a typo or a missing segment.",
      "Go home and open the page again from your workspace.",
      "If you followed a link here, the page may have been removed.",
    ],
    actions: [
      { label: "Go home", target: "home", variant: "default", icon: Home },
      { label: "Go back", target: "back", variant: "ghost", icon: ArrowLeft },
    ],
    icon: Compass,
  },
  forbidden: {
    status: "403 Forbidden",
    title: "You do not have access to this page",
    documentTitle: `Access denied – ${APP_NAME}`,
    message:
      "Your account is signed in but does not have permission to open this workspace resource.",
    steps: [
      "Switch to an account that belongs to this workspace.",
      "Ask a workspace administrator to grant your account access.",
      "Go to your workspace and continue from a page you can open.",
    ],
    actions: [
      {
        label: "Go to your workspace",
        target: "workspace",
        variant: "default",
        icon: Home,
      },
      {
        label: "Switch account",
        target: "login",
        variant: "outline",
        icon: LogIn,
      },
    ],
    icon: LockKeyhole,
  },
  unauthorized: {
    status: "401 Sign in required",
    title: "Please sign in to continue",
    documentTitle: `Sign in required – ${APP_NAME}`,
    message:
      "Your session has ended, so this page cannot be shown. Sign in again to pick up where you left off.",
    steps: [
      "Sign in again with the account you were using.",
      "You will return to your workspace after signing in.",
    ],
    actions: [
      { label: "Sign in again", target: "login", variant: "default", icon: LogIn },
      { label: "Go home", target: "home", variant: "outline", icon: Home },
    ],
    icon: LogIn,
  },
  "server-error": {
    status: "500 Server error",
    title: "Something went wrong on our side",
    documentTitle: `Server error – ${APP_NAME}`,
    message:
      "The server could not complete that request. Nothing you had already saved was lost.",
    steps: [
      "Try again — most of these clear on a second attempt.",
      "If it keeps failing, go home and reopen the page.",
      "Ask your workspace administrator if the problem continues.",
    ],
    actions: [
      { label: "Try again", target: "retry", variant: "default", icon: RotateCw },
      { label: "Go home", target: "home", variant: "outline", icon: Home },
    ],
    icon: ServerCrash,
  },
  maintenance: {
    status: "503 Unavailable",
    title: "We will be back shortly",
    documentTitle: `Temporarily unavailable – ${APP_NAME}`,
    message:
      "The service is briefly unavailable while we finish maintenance. Please try again shortly.",
    steps: [
      "Wait a minute or two, then try again.",
      "Saved work is not affected by this maintenance window.",
    ],
    actions: [
      { label: "Try again", target: "retry", variant: "default", icon: RotateCw },
    ],
    icon: Clock,
  },
};

interface ErrorStateProps {
  kind?: AppErrorKind;
  error?: Error | null;
  onRetry?: () => void;
  onHome?: () => void;
}

export default function ErrorState({
  kind = "runtime",
  error,
  onRetry,
  onHome,
}: ErrorStateProps) {
  const resolvedKind: AppErrorKind =
    kind === "runtime" && error && isDynamicImportError(error) ? "chunk" : kind;
  const copy = content[resolvedKind];
  const Icon = copy.icon;
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Focus follows the view: on mount, and again whenever the kind changes
  // underneath a rendered error page. The heading is a tab stop target only
  // (tabIndex -1), so keyboard order after it is unchanged.
  useEffect(() => {
    headingRef.current?.focus();
  }, [resolvedKind]);

  // A tab that reads "SiteSurveyor" says nothing about the error it is showing,
  // so each kind names itself. The previous title comes back on unmount.
  useEffect(() => {
    const previousTitle = document.title;
    document.title = copy.documentTitle;
    return () => {
      document.title = previousTitle;
    };
  }, [copy.documentTitle]);

  const handleHome = () => {
    if (onHome) {
      onHome();
      return;
    }
    window.location.assign("/");
  };

  const handleBack = () => {
    if (window.history.length > 1) {
      window.history.back();
      return;
    }
    handleHome();
  };

  const handleAction = (target: ErrorActionTarget) => {
    switch (target) {
      case "clear-site-data":
        void clearSiteData();
        return;
      case "back":
        handleBack();
        return;
      case "home":
        handleHome();
        return;
      case "workspace":
        window.location.assign("/workspace");
        return;
      case "login":
        window.location.assign("/login");
        return;
      case "retry":
        if (onRetry) {
          onRetry();
          return;
        }
        window.location.reload();
    }
  };

  return (
    <main
      aria-labelledby="error-state-title"
      className="auth-board error-page"
    >
      {/* The same pastel chevron wash the auth screens sit on: in the
          template, every full-page surface shares `AuthBackground`, and an
          error page is a full-page surface. */}
      <AuthBackground />

      <div className="auth-stage">
        <div className="auth-col auth-col--wide">
          <div className="flex items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
              <Icon className="size-5" aria-hidden="true" />
            </div>
            <p
              id="error-state-status"
              className="font-mono text-xs font-medium tracking-wide text-muted-foreground uppercase"
            >
              {copy.status}
            </p>
          </div>

          <h1
            ref={headingRef}
            id="error-state-title"
            tabIndex={-1}
            aria-describedby="error-state-status"
            className="auth-title"
          >
            {copy.title}
          </h1>

          <p className="-mt-3 text-sm leading-relaxed text-muted-foreground">
            {copy.message}
          </p>

          <div className="space-y-3">
            <h2 className="text-sm font-medium text-foreground">
              What you can try
            </h2>
            <ol className="space-y-2">
              {copy.steps.map((step, index) => (
                <li key={step} className="flex gap-3 text-sm text-muted-foreground">
                  <span
                    aria-hidden="true"
                    className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded bg-muted text-xs font-medium tabular-nums text-muted-foreground"
                  >
                    {index + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          </div>

          {import.meta.env.DEV && error ? (
            <details className="rounded border bg-muted/40 p-3 text-sm">
              <summary className="cursor-pointer font-medium text-foreground">
                Technical details
              </summary>
              <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">
                {error.message}
              </pre>
            </details>
          ) : null}

          <div className="flex flex-wrap gap-2 border-t border-border pt-5">
            {copy.actions.map((action) => {
              const ActionIcon = action.icon;
              return (
                <Button
                  key={action.label}
                  type="button"
                  variant={action.variant}
                  onClick={() => handleAction(action.target)}
                >
                  <ActionIcon size={16} aria-hidden="true" />
                  {action.label}
                </Button>
              );
            })}
          </div>

          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <LifeBuoy
              size={14}
              aria-hidden="true"
              className="mt-0.5 shrink-0"
            />
            <span>
              Still stuck? Ask your workspace administrator for help with this
              page.
            </span>
          </p>
        </div>
      </div>
    </main>
  );
}
