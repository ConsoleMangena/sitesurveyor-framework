import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Loader2, ShieldCheck, ShieldX, Globe } from "lucide-react";

import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import ErrorNotice from "@/components/errors/ErrorNotice.tsx";
import AuthShell, { AuthMark } from "../../components/auth/AuthShell.tsx";
import { useAuthStore } from "../../lib/auth/auth-store.ts";
import { supabase } from "../../lib/supabase/client.ts";
import { usePublicMeta } from "../../hooks/usePublicMeta.ts";

type Details = {
  authorization_id: string;
  redirect_uri: string;
  client: { id: string; name: string; uri: string; logo_uri: string };
  user: { id: string; email: string };
  scope: string;
};

const SCOPE_LABELS: Record<string, string> = {
  openid: "Verify your identity",
  profile: "Read your name and avatar",
  email: "Read your email address",
};

/**
 * OAuth 2.1 consent screen — SiteSurveyor acting as an identity provider.
 *
 * When a third-party app starts "Sign in with SiteSurveyor", Supabase Auth
 * redirects the user's browser here (Site URL + authorization path,
 * `/oauth/consent?authorization_id=…`). We show what the client asks for and
 * call approve/deny; Supabase then redirects the browser back to the client
 * with the code. Not related to our own Google/GitHub sign-in — that is us
 * as an OAuth *client*; this page is us as the *provider*.
 */
export default function OAuthConsentPage() {
  const [params] = useSearchParams();
  const authorizationId = params.get("authorization_id") ?? "";
  const user = useAuthStore((s) => s.user);
  const authLoading = useAuthStore((s) => s.isAuthLoading);
  const [details, setDetails] = useState<Details | null>(null);
  const [loading, setLoading] = useState(true);
  const [deciding, setDeciding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loaded = useRef(false);

  usePublicMeta("/oauth/consent", { title: "Authorize an application" });

  const returnTo = `/oauth/consent${window.location.search}`;

  useEffect(() => {
    if (loaded.current || !authorizationId || !user) return;
    loaded.current = true;
    void (async () => {
      setLoading(true);
      try {
        const { data, error: detailsError } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
        if (detailsError) throw detailsError;
        if (!data) throw new Error("No authorization request found.");
        if ("redirect_url" in data) {
          // Previously consented — go straight back to the client.
          window.location.assign(data.redirect_url);
          return;
        }
        setDetails(data as Details);
      } catch (err) {
        setError(err instanceof Error ? err.message : "This authorization request is invalid or has expired.");
      } finally {
        setLoading(false);
      }
    })();
  }, [authorizationId, user]);

  async function decide(approve: boolean) {
    if (!authorizationId || deciding) return;
    setDeciding(true);
    setError(null);
    try {
      const { error: decideError } = approve
        ? await supabase.auth.oauth.approveAuthorization(authorizationId)
        : await supabase.auth.oauth.denyAuthorization(authorizationId);
      if (decideError) throw decideError;
      // approve/deny redirect the browser themselves; if they did not (e.g.
      // skipBrowserRedirect), send the user home.
      window.location.assign("/");
    } catch (err) {
      setDeciding(false);
      setError(err instanceof Error ? err.message : "Could not record your decision. Please try again.");
    }
  }

  const scopes = (details?.scope ?? "").split(" ").map((s) => s.trim()).filter(Boolean);

  return (
    <AuthShell
      title="Authorize an application"
      description="A third-party app wants to sign you in with your SiteSurveyor account."
      footer={<AuthMark>SiteSurveyor</AuthMark>}
    >
      {!authorizationId ? (
        <ErrorNotice title="Invalid authorization link">This link is missing its identifier. Start the sign-in again from the application you are trying to use.</ErrorNotice>
      ) : authLoading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Checking your session…
        </p>
      ) : !user ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            You need to sign in before you can approve this request.
          </p>
          <Button asChild className="gap-1.5">
            <Link to="/login" state={{ from: returnTo }}>Sign in to continue</Link>
          </Button>
          <p className="text-xs text-muted-foreground">
            New to SiteSurveyor?{" "}
            <Link to="/signup" state={{ from: returnTo }} className="text-primary underline-offset-4 hover:underline">
              Create an account
            </Link>
          </p>
        </div>
      ) : loading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Loading the request…
        </p>
      ) : error && !details ? (
        <ErrorNotice title="Something went wrong">{error}</ErrorNotice>
      ) : details ? (
        <Card>
          <CardHeader className="flex flex-row items-center gap-3">
            {details.client.logo_uri ? (
              <img src={details.client.logo_uri} alt="" className="size-10 rounded-lg border border-border object-cover" />
            ) : (
              <Globe className="size-8 text-muted-foreground" aria-hidden="true" />
            )}
            <div className="min-w-0">
              <CardTitle className="truncate text-base">{details.client.name}</CardTitle>
              <p className="truncate text-xs text-muted-foreground">{details.client.uri || details.redirect_uri}</p>
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">{details.client.name}</strong> is requesting access to your
              SiteSurveyor account (<span className="font-medium text-foreground">{details.user.email}</span>).
            </p>
            {scopes.length > 0 ? (
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Requested permissions</p>
                <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm text-foreground">
                  {scopes.map((scope) => (
                    <li key={scope}>{SCOPE_LABELS[scope] ?? scope}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <p className="text-xs text-muted-foreground">
              After you approve, you will be redirected to <span className="font-mono break-all">{details.redirect_uri}</span>
            </p>
            {error ? <ErrorNotice title="Something went wrong">{error}</ErrorNotice> : null}
            <div className="flex flex-wrap gap-2">
              <Button type="button" className="gap-1.5" disabled={deciding} onClick={() => void decide(true)}>
                {deciding ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />}
                Approve
              </Button>
              <Button type="button" variant="outline" className="gap-1.5" disabled={deciding} onClick={() => void decide(false)}>
                <ShieldX className="size-4" /> Deny
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </AuthShell>
  );
}
