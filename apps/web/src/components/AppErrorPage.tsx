import ErrorState, { type AppErrorKind } from "./errors/ErrorState.tsx";

/**
 * Every error surface the app can reach now renders through `ErrorState`.
 *
 * The four legacy pages this file used to dispatch to drew the status number as
 * a 7rem `<h1>` and set neither a page title nor focus; keeping the name here
 * means routes and the error boundary can move over without touching their
 * imports.
 */
export type ExtendedErrorKind = AppErrorKind;

export type { AppErrorKind } from "./errors/ErrorState.tsx";

interface AppErrorPageProps {
  kind?: AppErrorKind;
  error?: Error | null;
  onRetry?: () => void;
  onHome?: () => void;
}

export default function AppErrorPage({
  kind = "runtime",
  error,
  onRetry,
  onHome,
}: AppErrorPageProps) {
  return (
    <ErrorState kind={kind} error={error} onRetry={onRetry} onHome={onHome} />
  );
}
