import type { ComponentType } from "react";
import {
  Bell,
  Building2,
  CreditCard,
  FileCheck,
  FileDown,
  FolderKanban,
  HardHat,
  MessageSquare,
  Receipt,
  Satellite,
  ShieldCheck,
  UserPlus,
  Users,
} from "lucide-react";
import type { WorkspaceView } from "../../features/workspace/types.ts";
import { isWorkspaceView } from "../../features/workspace/types.ts";
import type { NotificationRow } from "../../lib/repositories/notifications.ts";

export type NotificationCategory =
  | "chat_message"
  | "job_assigned"
  | "quote_accepted"
  | "workspace_invitation"
  | "survey"
  | "deliverable"
  | "invoice"
  | "payment"
  | "project"
  | "team"
  | "client"
  | "account"
  | "general";

export interface CategoryTheme {
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" | "false" }>;
  label: string;
  bg: string;
  text: string;
  badge: string;
}

export const NOTIFICATION_CATEGORIES: Record<NotificationCategory, CategoryTheme> = {
  survey: {
    icon: Satellite,
    label: "Surveys",
    bg: "bg-info/10",
    text: "text-info",
    badge: "Survey",
  },
  deliverable: {
    icon: FileDown,
    label: "Deliverables",
    bg: "bg-success/10",
    text: "text-success",
    badge: "File",
  },
  invoice: {
    icon: Receipt,
    label: "Invoices",
    bg: "bg-warning/10",
    text: "text-warning",
    badge: "Invoice",
  },
  payment: {
    icon: CreditCard,
    label: "Payments",
    bg: "bg-success/10",
    text: "text-success",
    badge: "Payment",
  },
  project: {
    icon: FolderKanban,
    label: "Projects",
    bg: "bg-accent-purple/10",
    text: "text-accent-purple",
    badge: "Project",
  },
  team: {
    icon: Users,
    label: "Team",
    bg: "bg-info/10",
    text: "text-info",
    badge: "Team",
  },
  client: {
    icon: Building2,
    label: "Clients",
    bg: "bg-muted",
    text: "text-muted-foreground",
    badge: "Client",
  },
  account: {
    icon: ShieldCheck,
    label: "Account",
    bg: "bg-warning/10",
    text: "text-warning",
    badge: "Account",
  },
  chat_message: {
    icon: MessageSquare,
    label: "Team Chat",
    bg: "bg-info/10",
    text: "text-info",
    badge: "Chat",
  },
  job_assigned: {
    icon: HardHat,
    label: "Job Assignment",
    bg: "bg-warning/10",
    text: "text-warning",
    badge: "Assignment",
  },
  quote_accepted: {
    icon: FileCheck,
    label: "Quotes",
    bg: "bg-success/10",
    text: "text-success",
    badge: "Quote",
  },
  workspace_invitation: {
    icon: UserPlus,
    label: "Workspace Invitation",
    bg: "bg-accent-purple/10",
    text: "text-accent-purple",
    badge: "Invite",
  },
  general: {
    icon: Bell,
    label: "Notification",
    bg: "bg-muted",
    text: "text-muted-foreground",
    badge: "General",
  },
};

/**
 * Every `metadata.type` the database writes, mapped to the category that draws
 * it. The triggers in migration 20270103000000 produce these; a type missing
 * here would still arrive, but as a generic bell.
 */
const TYPE_CATEGORY: Record<string, NotificationCategory> = {
  survey_run_created: "survey",
  survey_run_completed: "survey",
  survey_run_failed: "survey",
  survey_run_cancelled: "survey",
  deliverable_ready: "deliverable",
  invoice_issued: "invoice",
  invoice_paid: "invoice",
  invoice_overdue: "invoice",
  invoice_cancelled: "invoice",
  payment_recorded: "payment",
  payment_completed: "payment",
  payment_failed: "payment",
  payment_refunded: "payment",
  storage_purchased: "payment",
  project_created: "project",
  project_status_changed: "project",
  member_joined: "team",
  member_role_changed: "team",
  member_removed: "team",
  member_invited: "team",
  quote_sent: "quote_accepted",
  quote_accepted: "quote_accepted",
  quote_rejected: "quote_accepted",
  quote_expired: "quote_accepted",
  client_added: "client",
  account_admin_granted: "account",
  account_deletion_requested: "account",
  chat_message: "chat_message",
  job_assigned: "job_assigned",
  workspace_invitation: "workspace_invitation",
};

/** Prefix of `metadata.type` → category, for types added after this build. */
const PREFIX_CATEGORY: ReadonlyArray<readonly [string, NotificationCategory]> = [
  ["survey_run", "survey"],
  ["deliverable", "deliverable"],
  ["invoice_", "invoice"],
  ["payment_", "payment"],
  ["storage_", "payment"],
  ["project_", "project"],
  ["member_", "team"],
  ["quote_", "quote_accepted"],
  ["account_", "account"],
  ["client_", "client"],
];

function metadataOf(notification: NotificationRow): Record<string, unknown> | null {
  const metadata = notification.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  return metadata as Record<string, unknown>;
}

export function getNotificationCategory(notification: NotificationRow): NotificationCategory {
  const metadata = metadataOf(notification);
  if (!metadata) return "general";
  const type = metadata.type;
  if (typeof type !== "string" || type.length === 0) return "general";

  const known = TYPE_CATEGORY[type];
  if (known) return known;

  for (const [prefix, category] of PREFIX_CATEGORY) {
    if (type.startsWith(prefix)) return category;
  }
  return "general";
}

export function getNotificationTargetView(
  notification: NotificationRow,
): WorkspaceView | null {
  const metadata = metadataOf(notification);
  if (!metadata) return null;

  // Every database trigger states the view it belongs to.
  const view = metadata.view;
  if (isWorkspaceView(view)) return view;

  // Fallback inferences if view was omitted:
  const type = metadata.type;
  if (typeof type !== "string") return null;
  if (type === "chat_message") return "teamChat";
  if (type === "job_assigned") return "dispatch";
  if (type.startsWith("quote_")) return "quotes";
  if (type === "workspace_invitation" || type.startsWith("member_")) return "team";
  if (type.startsWith("survey_")) return "satellite";
  if (type === "deliverable_ready") return "files";
  if (type.startsWith("invoice_")) return "invoices";
  if (type.startsWith("payment_") || type === "storage_purchased") return "billing";
  if (type.startsWith("project_")) return "projects";
  if (type === "client_added") return "contacts";
  if (type.startsWith("account_")) return "profile";

  return null;
}

export function formatNotificationRelativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const diffSec = Math.round((Date.now() - then) / 1000);
  if (diffSec < 45) return "just now";
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(then).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}
