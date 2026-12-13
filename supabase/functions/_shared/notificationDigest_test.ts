import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";

import { buildDigestEmail, groupUnreadByUser, planDigest, type DigestSourceRow } from "./notificationDigest.ts";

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

function sourceRow(over: Partial<DigestSourceRow> & { id: string; user_id: string }): DigestSourceRow {
  return {
    title: "Something happened",
    body: null,
    created_at: "2026-12-12T06:00:00Z",
    workspace_id: "ws-1",
    workspace_name: "Acme Ops",
    ...over,
  };
}

Deno.test("planDigest needs both switches: the workspace's and the user's", () => {
  const rows = [
    sourceRow({ id: "n1", user_id: "u1" }),
    sourceRow({ id: "n2", user_id: "u2" }),
    sourceRow({ id: "n3", user_id: "u3" }),
  ];
  const workspacePrefs = new Map([["ws-1", true]]);
  const profiles = new Map([
    ["u1", { id: "u1", email: "a@example.com", full_name: null, email_notifications: true }],
    ["u2", { id: "u2", email: "b@example.com", full_name: null, email_notifications: false }],
    ["u3", { id: "u3", email: "c@example.com", full_name: null, email_notifications: null }],
  ]);

  const { byUser, skippedOptedOut } = planDigest(rows, workspacePrefs, profiles);

  assertEquals([...byUser.keys()].sort(), ["u1", "u3"]);
  assertEquals(skippedOptedOut, ["u2"]);
});

Deno.test("planDigest drops a workspace that turned email off, and treats unset as on", () => {
  const rows = [
    sourceRow({ id: "n1", user_id: "u1", workspace_id: "ws-off" }),
    sourceRow({ id: "n2", user_id: "u1", workspace_id: "ws-unset" }),
  ];
  const { byUser } = planDigest(rows, new Map([["ws-off", false]]), new Map());

  assertEquals(byUser.get("u1")?.map((item) => item.id), ["n2"]);
});

Deno.test("planDigest returns nobody when there is nothing unread", () => {
  const { byUser, skippedOptedOut } = planDigest([], new Map(), new Map());
  assertEquals(byUser.size, 0);
  assertEquals(skippedOptedOut.length, 0);
});
