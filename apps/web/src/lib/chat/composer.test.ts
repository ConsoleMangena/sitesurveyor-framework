import { describe, expect, it } from "vitest";
import {
  applyMention,
  buildMentionDirectory,
  filterMentionCandidates,
  filterSlashCommands,
  findMentionQuery,
  findSlashQuery,
  highlightMatch,
  mentionedHandles,
  mentionedUserIds,
  parseSlashCommand,
  renderableMessage,
} from "./composer.ts";

const MEMBERS = [
  { user_id: "u-tariro", full_name: "Tariro Moyo", email: "tariro@example.com" },
  { user_id: "u-tendai", full_name: "Tendai Ncube", email: "tendai@example.com" },
  { user_id: "u-tariro2", full_name: "Tariro Chuma", email: "chuma@example.com" },
  { user_id: "u-null", full_name: null, email: "driver@example.com" },
  { user_id: null, full_name: "Pending Invite", email: "invite@example.com" },
];

describe("mention directory", () => {
  it("names members by first name and numbers duplicates", () => {
    const directory = buildMentionDirectory(MEMBERS);
    expect(directory.map((entry) => entry.handle)).toEqual([
      "driver",
      "tariro",
      "tariro2",
      "tendai",
    ]);
    expect(directory.find((entry) => entry.handle === "tariro2")?.userId).toBe("u-tariro2");
  });

  it("falls back to the email local part, and leaves the author out", () => {
    const directory = buildMentionDirectory(MEMBERS, { excludeUserId: "u-tariro" });
    expect(directory.some((entry) => entry.userId === "u-tariro")).toBe(false);
    expect(directory.find((entry) => entry.userId === "u-null")?.handle).toBe("driver");
  });

  it("ranks the exact handle, then prefixes, then labels", () => {
    const directory = buildMentionDirectory(MEMBERS);
    expect(filterMentionCandidates(directory, "tar").map((c) => c.handle)).toEqual(["tariro", "tariro2"]);
    expect(filterMentionCandidates(directory, "tendai")[0]?.handle).toBe("tendai");
    expect(filterMentionCandidates(directory, "chuma")[0]?.handle).toBe("tariro2");
    expect(filterMentionCandidates(directory, "", 2)).toHaveLength(2);
    expect(filterMentionCandidates(directory, "nobody")).toEqual([]);
  });

  it("lists the whole workspace on a bare @ instead of the first few names", () => {
    const roster = Array.from({ length: 9 }, (_, index) => ({
      user_id: `user-${index}`,
      full_name: `Member Number${index}`,
      email: `member${index}@example.com`,
      role: "technician",
    }));
    const directory = buildMentionDirectory(roster);
    expect(filterMentionCandidates(directory, "")).toHaveLength(9);
  });

  it("finds people by their surname and by their address too", () => {
    const directory = buildMentionDirectory(MEMBERS);
    expect(filterMentionCandidates(directory, "ncu").map((c) => c.handle)).toEqual(["tendai"]);
    expect(filterMentionCandidates(directory, "driver").map((c) => c.handle)).toEqual(["driver"]);
    expect(filterMentionCandidates(directory, "romoyo").map((c) => c.handle)).toEqual(["tariro"]);
  });

  it("carries the role so two people with the same name can be told apart", () => {
    const directory = buildMentionDirectory([
      { user_id: "a", full_name: "Tariro Moyo", email: "a@example.com", role: "finance" },
      { user_id: "b", full_name: "Tariro Chuma", email: "b@example.com", role: "technician" },
    ]);
    expect(directory.map((entry) => entry.role)).toEqual(["finance", "technician"]);
  });
});

describe("mention query", () => {
  it("finds the token under the caret, including mid-sentence", () => {
    expect(findMentionQuery("@tar", 4)).toEqual({ query: "tar", start: 0, end: 4 });
    expect(findMentionQuery("please ask @tendai", 18)).toEqual({
      query: "tendai",
      start: 11,
      end: 18,
    });
  });

  it("ignores email addresses, finished tokens and an empty caret", () => {
    expect(findMentionQuery("mail me at someone@example.com", 30)).toBeNull();
    expect(findMentionQuery("@tariro said hi", 15)).toBeNull();
    expect(findMentionQuery("hello", 0)).toBeNull();
  });

  it("replaces the token and parks the caret after a space", () => {
    const draft = "ping @tar about it";
    const query = findMentionQuery(draft, 9);
    expect(query).not.toBeNull();
    const result = applyMention(draft, 9, query!.start, "tariro");
    expect(result.text).toBe("ping @tariro about it");
    expect(result.caret).toBe(13);
  });
});

describe("mentions in a sent message", () => {
  const directory = buildMentionDirectory(MEMBERS);

  it("resolves handles to users, once each, and skips strangers", () => {
    expect(mentionedHandles("@tariro and @tariro2, not @nobody")).toEqual(["tariro", "tariro2", "nobody"]);
    expect(mentionedUserIds("@tariro @tariro2 @nobody @tariro", directory)).toEqual([
      "u-tariro",
      "u-tariro2",
    ]);
    expect(mentionedUserIds("write to tariro@example.com", directory)).toEqual([]);
  });

  it("resolves a typed name even when the reader never picked it", () => {
    expect(mentionedUserIds("@ncu can you check", directory)).toEqual(["u-tendai"]);
    expect(mentionedUserIds("@chuma please", directory)).toEqual(["u-tariro2"]);
    expect(mentionedUserIds("@tariro hi", directory)).toEqual(["u-tariro"]);
    // "ta" fits two names, so a guess could notify the wrong person.
    expect(mentionedUserIds("@ta hi", directory)).toEqual([]);
  });

  it("marks the part of the name that matched", () => {
    expect(highlightMatch("Blessing Ncube", "ble")).toEqual({
      before: "",
      match: "Ble",
      after: "ssing Ncube",
    });
    expect(highlightMatch("Blessing Ncube", "ncu")).toEqual({
      before: "Blessing ",
      match: "Ncu",
      after: "be",
    });
    expect(highlightMatch("Tariro Moyo", "tariromoyo")).toEqual({
      before: "",
      match: "Tariro Moyo",
      after: "",
    });
    // Matched across the space: "ro Mo" comes from "Tariro Moyo".
    expect(highlightMatch("Tariro Moyo", "romo")).toEqual({
      before: "Tari",
      match: "ro Mo",
      after: "yo",
    });
    expect(highlightMatch("Tariro Moyo", "")).toEqual({ before: "Tariro Moyo", match: "", after: "" });
  });
});

describe("slash commands", () => {
  it("only offers the palette while the command name is being typed", () => {
    expect(findSlashQuery("/sh", 3)).toEqual({ query: "sh", start: 0, end: 3 });
    expect(findSlashQuery("/shout hello", 12)).toBeNull();
    expect(findSlashQuery("hey /sh", 7)).toBeNull();
    expect(filterSlashCommands("sh").map((command) => command.name)).toEqual(["shout"]);
    expect(filterSlashCommands("").length).toBeGreaterThan(3);
  });

  it("turns a command into the message it means", () => {
    expect(parseSlashCommand("/me is on site")).toEqual({
      type: "message",
      kind: "me",
      content: "is on site",
    });
    expect(parseSlashCommand("/shout SITE VISIT CANCELLED")).toEqual({
      type: "message",
      kind: "shout",
      content: "SITE VISIT CANCELLED",
    });
    expect(parseSlashCommand("/code SELECT 1")).toEqual({
      type: "message",
      kind: "code",
      content: "SELECT 1",
    });
    expect(parseSlashCommand("/help")).toEqual({ type: "help" });
    expect(parseSlashCommand("plain message")).toBeNull();
  });

  it("explains what went wrong instead of sending it", () => {
    expect(parseSlashCommand("/nope")).toEqual({
      type: "error",
      message: "Unknown command /nope. Try /help.",
    });
    expect(parseSlashCommand("/me")).toEqual({
      type: "error",
      message: "/me needs a message, e.g. /me is reviewing the site",
    });
    expect(parseSlashCommand("/")).toEqual({
      type: "error",
      message: "Type a command after / — try /help.",
    });
  });
});

describe("rendering", () => {
  const directory = buildMentionDirectory(MEMBERS);

  it("links mentions so the bubble can draw chips", () => {
    expect(renderableMessage({ content: "ask @tendai about it", kind: "text" }, directory)).toBe(
      "ask [@tendai](mention:u-tendai) about it",
    );
    expect(renderableMessage({ content: "ask @nobody", kind: "text" }, directory)).toBe("ask @nobody");
  });

  it("reuses markdown for the other kinds", () => {
    expect(renderableMessage({ content: "on site", kind: "me", senderName: "Tariro" }, directory)).toBe(
      "*Tariro on site*",
    );
    expect(renderableMessage({ content: "quiet", kind: "shout" }, directory)).toBe("**QUIET**");
    expect(renderableMessage({ content: "SELECT 1", kind: "code" }, directory)).toBe(
      "```\nSELECT 1\n```",
    );
    expect(renderableMessage({ content: "``` broken", kind: "code" }, directory)).toBe(
      "```\n''' broken\n```",
    );
  });
});
