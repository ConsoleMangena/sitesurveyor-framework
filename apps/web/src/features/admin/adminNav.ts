import type { WorkspaceNavGroup } from "../workspace/types.ts";

export const platformAdminNavGroup: WorkspaceNavGroup = {
  label: "ADMIN",
  items: [
    { view: "admin_overview", label: "Overview", icon: "shield" },
    { view: "admin_academy", label: "Academy", icon: "academy" },
    { view: "admin_pricing", label: "Pricing", icon: "billing" },
    { view: "admin_billing", label: "Credits & Money", icon: "billing" },
    { view: "admin_marketplace", label: "Marketplace", icon: "marketplace" },
    { view: "admin_surveys", label: "EO Surveys", icon: "satellite" },
    { view: "admin_transport", label: "Transport", icon: "truck" },
    { view: "admin_activity", label: "Activity", icon: "activity" },
    { view: "admin_users", label: "Users", icon: "users" },
    { view: "admin_workspaces", label: "Workspaces", icon: "building" },
    { view: "admin_settings", label: "Platform Settings", icon: "settings" },
    { view: "admin_ops", label: "Ops & Health", icon: "gauge" },
    { view: "admin_audit", label: "Audit Log", icon: "clipboard" },
  ],
};
