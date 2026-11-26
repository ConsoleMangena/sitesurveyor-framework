import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";

import { buildDigestEmail, groupUnreadByUser } from "./notificationDigest.ts";

Deno.test("groupUnreadByUser groups per user and drops workspaces that opted out of email", () => {
  const rows = [
    { id: "n1", title: "Quote accepted", body: "Acme accepted", created_at: "2026-12-12T06:00:00Z", user_id: "u1", workspace_name: "Acme Ops", email_notifications: true },
    { id: "n2", title: "Chat message", body: null, created_at: "2026-12-12T06:05:00Z", user_id: "u1", workspace_name: "Acme Ops", email_notifications: null },
    { id: "n3", title: "Muted workspace item", body: null, created_at: "2026-12-12T06:06:00Z", user_id: "u1", workspace_name: "Muted WS", email_notifications: false },
    { id: "n4", title: "Invoice paid", body: null, created_at: "2026-12-12T06:07:00Z", user_id: "u2", workspace_name: "Beta Ltd", email_notifications: true },
  ];
  const grouped = groupUnreadByUser(rows);
  assertEquals(grouped.size, 2);
  assertEquals(grouped.get("u1")?.map((n) => n.id), ["n1", "n2"]);
  assertEquals(grouped.get("u2")?.map((n) => n.id), ["n4"]);
});

Deno.test("groupUnreadByUser returns nothing when every workspace opted out", () => {
  const grouped = groupUnreadByUser([
    { id: "n1", title: "x", body: null, created_at: "2026-12-12T06:00:00Z", user_id: "u1", workspace_name: "WS", email_notifications: false },
  ]);
  assertEquals(grouped.size, 0);
});

Deno.test("buildDigestEmail summarizes the count and lists every item, escaping markup", () => {
  const email = buildDigestEmail(
    { userId: "u1", email: "ada@example.com", name: "Ada <b>" },
    [
      { id: "n1", title: "Quote accepted", body: "Acme & Sons", created_at: "2026-12-12T06:00:00Z", workspaceName: "Acme Ops" },
      { id: "n2", title: "Survey finished", body: null, created_at: "2026-12-12T06:05:00Z", workspaceName: null },
    ],
    "https://app.example.com",
  );
  assertEquals(email.subject, "2 unread notifications on SiteSurveyor");
  assertStringIncludes(email.html, "Quote accepted");
  assertStringIncludes(email.html, "Acme Ops");
  assertStringIncludes(email.html, "Acme &amp; Sons");
  assertStringIncludes(email.html, "Ada &lt;b&gt;");
  assertStringIncludes(email.html, "https://app.example.com/notifications");
  assertStringIncludes(email.text, "- Survey finished");
  assert(!email.html.includes("Acme & Sons"), "raw ampersand must be escaped");
});

Deno.test("buildDigestEmail singularizes a single notification", () => {
  const email = buildDigestEmail(
    { userId: "u1", email: "ada@example.com", name: null },
    [{ id: "n1", title: "One thing", body: null, created_at: "2026-12-12T06:00:00Z", workspaceName: null }],
    "https://app.example.com",
  );
  assertEquals(email.subject, "1 unread notification on SiteSurveyor");
  assertStringIncludes(email.html, "Hi ada@example.com");
});
