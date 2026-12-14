import { describe, expect, it } from "vitest";
import type { NotificationRow } from "../../lib/repositories/notifications.ts";
import {
  formatNotificationRelativeTime,
  getNotificationCategory,
  getNotificationTargetView,
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
} from "./notificationTypes.tsx";

function notification(metadata: Record<string, unknown> | null): NotificationRow {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    workspace_id: "00000000-0000-4000-8000-000000000002",
    user_id: "00000000-0000-4000-8000-000000000003",
    actor_id: null,
    title: "Title",
    body: "Body",
    status: "unread",
    read_at: null,
    created_at: new Date().toISOString(),
    metadata,
  } as unknown as NotificationRow;
}

/**
 * The `metadata.type` values written by the database triggers. Each one must
 * have a category with an icon, or the inbox shows a generic bell for real
 * activity.
 */
const EVENTS: ReadonlyArray<readonly [string, NotificationCategory, string | null]> = [
  ["survey_run_created", "survey", null], // runs live in the desktop Sandbox, which has no workspace view
  ["survey_run_completed", "survey", null], // runs live in the desktop Sandbox, which has no workspace view
  ["survey_run_failed", "survey", null], // runs live in the desktop Sandbox, which has no workspace view
  ["survey_run_cancelled", "survey", null], // runs live in the desktop Sandbox, which has no workspace view
  ["deliverable_ready", "deliverable", "files"],
  ["invoice_issued", "invoice", "invoices"],
  ["invoice_paid", "invoice", "invoices"],
  ["invoice_overdue", "invoice", "invoices"],
  ["invoice_cancelled", "invoice", "invoices"],
  ["payment_recorded", "payment", "invoices"],
  ["payment_completed", "payment", "billing"],
  ["payment_failed", "payment", "billing"],
  ["payment_refunded", "payment", "billing"],
  ["storage_purchased", "payment", "billing"],
  ["project_created", "project", "projects"],
  ["project_status_changed", "project", "projects"],
  ["member_joined", "team", "team"],
  ["member_role_changed", "team", "team"],
  ["member_removed", "team", "team"],
  ["member_invited", "team", "team"],
  ["quote_sent", "quote_accepted", "quotes"],
  ["quote_rejected", "quote_accepted", "quotes"],
  ["quote_expired", "quote_accepted", "quotes"],
  ["client_added", "client", "contacts"],
  ["account_admin_granted", "account", "admin_overview"],
  ["account_deletion_requested", "account", "profile"],
  ["chat_message", "chat_message", "teamChat"],
  ["job_assigned", "job_assigned", "dispatch"],
  ["workspace_invitation", "workspace_invitation", "team"],
];

describe("notification categories", () => {
  it.each(EVENTS)("maps %s to the %s category and the %s view", (type, category, view) => {
    const row = notification({ type, view });
    expect(getNotificationCategory(row)).toBe(category);
    expect(getNotificationTargetView(row)).toBe(view);
    expect(NOTIFICATION_CATEGORIES[category].icon).toBeTruthy();
    expect(NOTIFICATION_CATEGORIES[category].badge.length).toBeGreaterThan(0);
  });

  it("falls back to the type prefix when the database adds a new kind", () => {
    expect(getNotificationCategory(notification({ type: "invoice_disputed" }))).toBe("invoice");
    expect(getNotificationCategory(notification({ type: "payment_pending" }))).toBe("payment");
    expect(getNotificationCategory(notification({ type: "survey_run_retried" }))).toBe("survey");
    expect(getNotificationCategory(notification({ type: "member_suspended" }))).toBe("team");
    expect(getNotificationTargetView(notification({ type: "payment_pending" }))).toBe("billing");
    expect(getNotificationTargetView(notification({ type: "member_suspended" }))).toBe("team");
  });

  it("does not invent a category or a view for metadata it cannot read", () => {
    expect(getNotificationCategory(notification({ type: "something_else" }))).toBe("general");
    expect(getNotificationCategory(notification({ view: "files" }))).toBe("general");
    expect(getNotificationCategory(notification(null))).toBe("general");
    expect(getNotificationTargetView(notification(null))).toBeNull();
    expect(getNotificationTargetView(notification({ type: "unknown", view: "not_a_view" }))).toBeNull();
  });

  it("keeps the view the database stated even when the type is unknown", () => {
    expect(getNotificationCategory(notification({ type: "brand_new_event", view: "files" }))).toBe("general");
    expect(getNotificationTargetView(notification({ type: "brand_new_event", view: "files" }))).toBe("files");
  });
});

describe("relative time", () => {
  it("describes recent activity in words", () => {
    expect(formatNotificationRelativeTime(new Date().toISOString())).toBe("just now");
    expect(formatNotificationRelativeTime("not a date")).toBe("");
    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    expect(formatNotificationRelativeTime(threeHoursAgo)).toBe("3h ago");
  });
});
