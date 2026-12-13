/**
 * Team chat composer grammar: @mentions and /commands.
 *
 * Pure functions only — the page owns the state, this module owns the rules, so
 * the behaviour can be tested without a DOM. Everything here must tolerate a
 * caret anywhere in the text, because a mention is typed mid-sentence.
 */

export type ChatMessageKind = "text" | "me" | "shout" | "code";

export interface MentionMember {
  user_id: string | null;
  full_name: string | null;
  email: string | null;
  /** Workspace role, shown in the picker so people can tell two names apart. */
  role?: string | null;
}

export interface MentionCandidate {
  userId: string;
  /** The token typed after @ — unique inside one workspace. */
  handle: string;
  /** What the picker shows next to the handle. */
  label: string;
  email: string | null;
  role: string | null;
}

/** Lowercase, accent-stripped, punctuation-free: what survives after @. */
function slug(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "");
}

/**
 * The handle a member answers to. First name when there is one, otherwise the
 * local part of the email; duplicates get a number so `@tariro` and `@tariro2`
 * stay distinguishable.
 */
export function buildMentionDirectory(
  members: readonly MentionMember[],
  options: { excludeUserId?: string | null } = {},
): MentionCandidate[] {
  const used = new Map<string, number>();
  const directory: MentionCandidate[] = [];
  const seenUsers = new Set<string>();

  for (const member of members) {
    const userId = member.user_id;
    if (!userId || userId === options.excludeUserId || seenUsers.has(userId)) continue;
    seenUsers.add(userId);

    const firstName = (member.full_name ?? "").trim().split(/\s+/)[0] ?? "";
    const local = (member.email ?? "").split("@")[0] ?? "";
    const base = slug(firstName) || slug(local) || "member";

    let handle = base;
    let attempt = used.get(base) ?? 1;
    while (used.has(handle)) {
      attempt += 1;
      handle = `${base}${attempt}`;
    }
    used.set(handle, attempt);

    directory.push({
      userId,
      handle,
      label: (member.full_name ?? "").trim() || member.email || handle,
      email: member.email ?? null,
      role: member.role ?? null,
    });
  }

  return directory.sort((a, b) => a.handle.localeCompare(b.handle));
}

export interface MentionQuery {
  /** Text typed after the @, possibly empty. */
  query: string;
  /** Index of the @ in the draft. */
  start: number;
  /** Caret position when the query was read. */
  end: number;
}

/** The @-token under the caret, if the caret is inside one. */
export function findMentionQuery(text: string, caret: number): MentionQuery | null {
  if (caret < 1 || caret > text.length) return null;
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;

  const between = before.slice(at + 1);
  if (/[\s]/.test(between)) return null;
  if (between.length > 32) return null;
  // `someone@example.com` is an address, not a mention: only start a mention
  // at the beginning of the draft or after whitespace.
  if (at > 0 && !/\s/.test(text[at - 1] ?? "")) return null;

  return { query: between, start: at, end: caret };
}

/**
 * The people the picker should list.
 *
 * A bare `@` lists the whole roster — that is what people expect from every
 * other chat tool — and typing narrows it. Nothing is hidden behind a small
 * default cap: the palette scrolls instead.
 */
export function filterMentionCandidates(
  directory: readonly MentionCandidate[],
  query: string,
  limit = MENTION_LIST_LIMIT,
): MentionCandidate[] {
  const needle = query.toLowerCase().trim();
  if (!needle) return directory.slice(0, limit);

  const compact = needle.replace(/\s+/g, "");
  const scored: Array<{ candidate: MentionCandidate; score: number }> = [];
  for (const candidate of directory) {
    const handle = candidate.handle.toLowerCase();
    const label = candidate.label.toLowerCase();
    const compactLabel = label.replace(/\s+/g, "");
    let score = -1;
    if (handle === needle) score = 0;
    else if (handle.startsWith(needle)) score = 1;
    else if (label.startsWith(needle)) score = 2;
    else if (compactLabel.startsWith(compact)) score = 2;
    else if (label.includes(needle)) score = 3;
    else if (compactLabel.includes(compact)) score = 3;
    else if ((candidate.email ?? "").toLowerCase().includes(needle)) score = 4;
    if (score >= 0) scored.push({ candidate, score });
  }

  // Same score keeps the roster order stable (handle), so the list does not
  // reshuffle under the arrow keys while the reader is narrowing a name.
  return scored
    .sort(
      (a, b) =>
        a.score - b.score || a.candidate.handle.localeCompare(b.candidate.handle),
    )
    .slice(0, limit)
    .map((entry) => entry.candidate);
}

/** How many names the palette keeps at once; it scrolls past this. */
export const MENTION_LIST_LIMIT = 50;

export interface MatchHighlight {
  before: string;
  match: string;
  after: string;
}

/**
 * Split a label around what the reader typed, so the picker can show why a name
 * matched (`Blessing` in "Blessing Ncube" for `@ble`, "Ncube" for `@ncu`).
 */
export function highlightMatch(text: string, query: string): MatchHighlight {
  const needle = query.trim().toLowerCase();
  if (!needle) return { before: text, match: "", after: "" };

  const haystack = text.toLowerCase();
  const direct = haystack.indexOf(needle);
  if (direct >= 0) {
    return {
      before: text.slice(0, direct),
      match: text.slice(direct, direct + needle.length),
      after: text.slice(direct + needle.length),
    };
  }

  // `@tariromoyo` should mark the whole "Tariro Moyo": search the words joined
  // together, then map the hit back to the original positions.
  const compactNeedle = needle.replace(/\s+/g, "");
  if (!compactNeedle) return { before: text, match: "", after: "" };
  const compactChars: string[] = [];
  const origin: number[] = [];
  for (let index = 0; index < haystack.length; index += 1) {
    const char = haystack[index]!;
    if (/\s/.test(char)) continue;
    compactChars.push(char);
    origin.push(index);
  }
  const hit = compactChars.join("").indexOf(compactNeedle);
  if (hit < 0) return { before: text, match: "", after: "" };

  const startAt = origin[hit]!;
  const endAt = origin[hit + compactNeedle.length - 1]! + 1;
  return {
    before: text.slice(0, startAt),
    match: text.slice(startAt, endAt),
    after: text.slice(endAt),
  };
}

/** Replace the @-token under the caret with a chosen handle and a trailing space. */
export function applyMention(
  text: string,
  caret: number,
  start: number,
  handle: string,
): { text: string; caret: number } {
  const inserted = `@${handle} `;
  // A mention replaces the token, not the space that already follows it, so
  // accepting a suggestion mid-sentence does not leave a double space.
  const rest = text.slice(caret);
  const tail = rest.startsWith(" ") ? rest.slice(1) : rest;
  const next = `${text.slice(0, start)}${inserted}${tail}`;
  return { text: next, caret: start + inserted.length };
}

/** Handles the text mentions, ignoring `someone@example.com` addresses. */
export function mentionedHandles(text: string): string[] {
  const handles: string[] = [];
  for (const match of text.matchAll(/(^|[\s(])@([a-z0-9._-]+)/gi)) {
    const handle = (match[2] ?? "").toLowerCase();
    if (handle && !handles.includes(handle)) handles.push(handle);
  }
  return handles;
}

/**
 * Resolve the tokens in a draft to the members they name.
 *
 * An exact handle wins. Failing that — somebody typed `@moyo` and pressed send
 * without picking from the list — the token is matched against names and email
 * addresses, and only accepted when exactly one member answers to it: a guess
 * between two people would notify the wrong one.
 */
export function mentionedUserIds(
  text: string,
  directory: readonly MentionCandidate[],
): string[] {
  const byHandle = new Map(directory.map((candidate) => [candidate.handle.toLowerCase(), candidate.userId]));
  const ids: string[] = [];

  const resolve = (token: string): string | null => {
    const exact = byHandle.get(token);
    if (exact) return exact;

    const matches = new Set<string>();
    for (const candidate of directory) {
      const compactLabel = candidate.label.toLowerCase().replace(/\s+/g, "");
      const local = (candidate.email ?? "").split("@")[0]?.toLowerCase() ?? "";
      if (compactLabel.includes(token) || (local && local.includes(token))) {
        matches.add(candidate.userId);
      }
    }
    return matches.size === 1 ? [...matches][0]! : null;
  };

  for (const handle of mentionedHandles(text)) {
    const userId = resolve(handle);
    if (userId && !ids.includes(userId)) ids.push(userId);
  }
  return ids;
}

export interface SlashQuery {
  query: string;
  start: number;
  end: number;
}

/** The command token under the caret, when the draft is still just `/name`. */
export function findSlashQuery(text: string, caret: number): SlashQuery | null {
  if (!text.startsWith("/")) return null;
  if (caret > text.length) return null;
  const before = text.slice(0, caret);
  if (/\s/.test(before)) return null;
  return { query: before.slice(1), start: 0, end: caret };
}

export interface SlashCommandSpec {
  name: string;
  usage: string;
  description: string;
  kind: ChatMessageKind;
}

export const SLASH_COMMANDS: readonly SlashCommandSpec[] = [
  {
    name: "me",
    usage: "/me is reviewing the site",
    description: "Say what you are doing, in italics",
    kind: "me",
  },
  {
    name: "shout",
    usage: "/shout Site visit is cancelled",
    description: "Make it loud: bold and upper case",
    kind: "shout",
  },
  {
    name: "code",
    usage: "/code SELECT * FROM projects",
    description: "Share it as a code block",
    kind: "code",
  },
  {
    name: "help",
    usage: "/help",
    description: "List the commands this room understands",
    kind: "text",
  },
];

export type ParsedSlashCommand =
  | { type: "message"; kind: ChatMessageKind; content: string }
  | { type: "help" }
  | { type: "error"; message: string };

/** Read a draft that starts with `/`. Anything else is a normal message. */
export function parseSlashCommand(input: string): ParsedSlashCommand | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith("/")) return null;

  const withoutSlash = trimmed.slice(1);
  const space = withoutSlash.indexOf(" ");
  const name = (space < 0 ? withoutSlash : withoutSlash.slice(0, space)).toLowerCase();
  const args = space < 0 ? "" : withoutSlash.slice(space + 1).trim();

  if (!name) {
    return { type: "error", message: "Type a command after / — try /help." };
  }
  if (name === "help") return { type: "help" };

  const spec = SLASH_COMMANDS.find((command) => command.name === name);
  if (!spec) {
    return { type: "error", message: `Unknown command /${name}. Try /help.` };
  }
  if (!args) {
    return { type: "error", message: `/${name} needs a message, e.g. ${spec.usage}` };
  }

  return { type: "message", kind: spec.kind, content: args };
}

export function filterSlashCommands(
  query: string,
  limit = 5,
): SlashCommandSpec[] {
  const needle = query.toLowerCase();
  return SLASH_COMMANDS.filter((command) => command.name.startsWith(needle)).slice(0, limit);
}

/**
 * The markdown a bubble renders.
 *
 * Mentions become `[@handle](mention:<userId>)` links, which the message
 * renderer draws as chips instead of navigating. The other kinds reuse markdown
 * rather than inventing a second rendering path: /shout is bold upper case,
 * /me is italic, /code is a fenced block.
 */
export function renderableMessage(
  message: { content: string; kind: ChatMessageKind; senderName?: string },
  directory: readonly MentionCandidate[],
): string {
  const handles = new Map(directory.map((candidate) => [candidate.handle.toLowerCase(), candidate]));

  const withMentions = (text: string) =>
    text.replace(/(^|[\s(])@([a-z0-9._-]+)/gi, (whole, lead: string, raw: string) => {
      const candidate = handles.get(raw.toLowerCase());
      if (!candidate) return whole;
      return `${lead}[@${raw}](mention:${candidate.userId})`;
    });

  if (message.kind === "code") {
    const fence = "```";
    return `${fence}\n${message.content.replaceAll(fence, "'''")}\n${fence}`;
  }
  if (message.kind === "shout") {
    return `**${withMentions(message.content).toUpperCase()}**`;
  }
  if (message.kind === "me") {
    const name = message.senderName?.trim();
    const body = withMentions(message.content);
    return `*${name ? `${name} ` : ""}${body}*`;
  }
  return withMentions(message.content);
}
