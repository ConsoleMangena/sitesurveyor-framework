import type { AppUserContext } from "../../lib/auth/app-user.ts";
import {
  isRecognisedWalletAccount,
  resolveWalletIdentity,
} from "../../lib/auth/wallet-recognition.ts";
import type {
  AccountType,
  SignupAccountType,
  UiUser,
  WorkspaceView,
} from "./types.ts";

function normalizeSignupAccountType(
  raw: string | null | undefined,
): SignupAccountType | null {
  if (raw == null || raw === "") return null;
  const v = String(raw).trim().toLowerCase();
  if (v === "personal" || v === "business" || v === "platform_admin") return v;
  return null;
}

function resolveSignupAccountType(input: {
  profile: { auth_signup_account_type?: string | null } | null;
  metadata: Record<string, unknown>;
}): SignupAccountType | null {
  const fromProfile = normalizeSignupAccountType(
    input.profile?.auth_signup_account_type ?? undefined,
  );
  if (fromProfile) return fromProfile;
  const meta = input.metadata.account_type;
  return normalizeSignupAccountType(
    typeof meta === "string" ? meta : undefined,
  );
}

export const SHARED_VIEWS: WorkspaceView[] = [
  "dashboard",
  "assistant",
  "teamChat",
  "notifications",
  "files",
  "quotes",
  "projects",
  "assets",
  "marketplace",
  "professionals",
  "profile",
  "portfolio",
  "schedule",
  "billing",
  "timeTracking",
  "team",
  // Satellite surveying is a feature of the platform, not a page someone enables:
  // every account can queue a survey and read its own workspace's results.
  "satellite",
  "settings",
];

export const PERSONAL_ONLY_VIEWS: WorkspaceView[] = ["invoices", "contacts"];

export const BUSINESS_ONLY_VIEWS: WorkspaceView[] = ["dispatch"];

export const ADMIN_PLATFORM_VIEWS: WorkspaceView[] = [
  "admin_academy",
  "admin_overview",
  "admin_pricing",
  "admin_billing",
  "admin_marketplace",
  "admin_surveys",
  "admin_transport",
  "admin_activity",
  "admin_users",
  "admin_workspaces",
  "admin_settings",
  "admin_ops",
  "admin_audit",
];

function mergePlatformAdminViews(
  views: Set<WorkspaceView>,
  isPlatformAdmin: boolean,
): Set<WorkspaceView> {
  if (!isPlatformAdmin) return views;
  const next = new Set(views);
  ADMIN_PLATFORM_VIEWS.forEach((view) => next.add(view));
  return next;
}

/**
 * Every feature is available to every account in the open-source app.
 * Access is scoped only by account type (personal vs business) and
 * platform-admin status. Monetization happens at the hosting layer, not
 * through in-app feature gating.
 */
export function getAllowedViews(
  accountType: AccountType,
  isPlatformAdmin = false,
): Set<WorkspaceView> {
  const accountViews = new Set(
    accountType === "business"
      ? [...SHARED_VIEWS, ...BUSINESS_ONLY_VIEWS]
      : [...SHARED_VIEWS, ...PERSONAL_ONLY_VIEWS],
  );

  return mergePlatformAdminViews(accountViews, isPlatformAdmin);
}

export function getAccessibleView(
  accountType: AccountType,
  requestedView: WorkspaceView,
  isPlatformAdmin = false,
): WorkspaceView {
  return getAllowedViews(accountType, isPlatformAdmin).has(requestedView)
    ? requestedView
    : "dashboard";
}

export function getAccountTypeLabel(accountType: AccountType): string {
  return accountType === "business" ? "Business account" : "Personal account";
}

/** Shell header label aligned with signup paths. */
export function getWorkspaceShellAccountLabel(user: UiUser): string {
  if (user.signupAccountType === "platform_admin") {
    return "Platform administration";
  }
  return getAccountTypeLabel(user.accountType);
}

/**
 * Profile-only platform operators may have `is_platform_admin` without
 * `default_workspace_id` or `workspace_members` (SQL grant). Workspace-scoped
 * queries use this id and typically return no rows; admin console pages do not
 * depend on `workspaceId`.
 */
export const PLATFORM_ADMIN_FALLBACK_WORKSPACE_ID =
  "00000000-0000-0000-0000-000000000000";

export function mapAppUserToUiUser(input: AppUserContext): UiUser | null {
  if (!input.session) return null;

  const metadata = (input.session.user.user_metadata ?? {}) as Record<
    string,
    unknown
  >;
  const workspace =
    input.defaultWorkspace ?? input.workspaces[0]?.workspace ?? null;

  // Profile rows can lag behind signup (SIWS used to swallow write errors), so
  // identity falls back to the auth metadata that signup also stored.
  const identity = resolveWalletIdentity({
    profile: input.profile,
    metadata,
    sessionEmail: input.session.user.email,
  });

  // Block sessions whose wallet has no name, email, or account type on record.
  // Such wallets must complete the Create Account flow before using the app.
  if (!isRecognisedWalletAccount(identity)) {
    return null;
  }

  const email = identity.email ?? "";
  const name = identity.name ?? (email.split("@")[0] || "User");
  const signupAccountType = resolveSignupAccountType({
    profile: input.profile,
    metadata,
  });

  const accountType: AccountType =
    workspace?.type === "business"
      ? "business"
      : metadata["account_type"] === "business"
        ? "business"
        : "personal";

  const workspaceId =
    workspace?.id ?? input.workspaces[0]?.workspaceId ?? "";

  if (!workspaceId) {
    if (!input.profile?.is_platform_admin) return null;

    return {
      id: input.session.user.id,
      workspaceId: PLATFORM_ADMIN_FALLBACK_WORKSPACE_ID,
      name,
      email,
      company: "Platform operator",
      accountType,
      signupAccountType,
      isPlatformAdmin: true,
    };
  }

  return {
    id: input.session.user.id,
    workspaceId,
    name,
    email,
    company:
      accountType === "business"
        ? workspace?.name ||
          (typeof metadata.workspace_name === "string"
            ? metadata.workspace_name
            : "") ||
          (typeof metadata.company === "string" ? metadata.company : "") ||
          "My Workspace"
        : "Independent Surveyor",
    accountType,
    signupAccountType,
    isPlatformAdmin: Boolean(input.profile?.is_platform_admin),
  };
}
