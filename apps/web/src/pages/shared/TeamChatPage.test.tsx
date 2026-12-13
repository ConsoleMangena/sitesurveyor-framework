import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TeamChatPage from "./TeamChatPage.tsx";
import { sendChatMessage } from "../../lib/repositories/chat.ts";
import { notifyChatMessage } from "../../lib/repositories/notificationEvents.ts";

vi.mock("../../lib/repositories/chat.ts", () => ({
  listChatMessages: vi.fn(async () => ({ messages: [], hasMore: false })),
  sendChatMessage: vi.fn(),
  deleteChatMessage: vi.fn(),
  editChatMessage: vi.fn(),
  subscribeWorkspaceChat: vi.fn(() => () => {}),
  subscribeChatTyping: vi.fn(() => ({
    send: vi.fn(),
    onEvent: vi.fn(() => () => {}),
    unsubscribe: vi.fn(),
  })),
}));

vi.mock("../../lib/repositories/workspaceMembers.ts", () => ({
  listWorkspaceMembers: vi.fn(async () => [
    {
      id: "member-1",
      user_id: "user-me",
      full_name: "Tariro Moyo",
      email: "tariro@example.com",
      professional_title: null,
      promo_code: null,
      phone: null,
      role: "owner",
      status: "active",
    },
    {
      id: "member-2",
      user_id: "user-blessing",
      full_name: "Blessing Ncube",
      email: "blessing@example.com",
      professional_title: null,
      promo_code: null,
      phone: null,
      role: "technician",
      status: "active",
    },
    {
      id: "member-3",
      user_id: "user-rudo",
      full_name: "Rudo Chuma",
      email: "rudo@example.com",
      professional_title: null,
      promo_code: null,
      phone: null,
      role: "viewer",
      status: "active",
    },
    {
      id: "member-4",
      user_id: "user-farai",
      full_name: "Farai Moyo",
      email: "farai@example.com",
      professional_title: null,
      promo_code: null,
      phone: null,
      role: "finance",
      status: "active",
    },
  ]),
}));

vi.mock("../../lib/repositories/notificationEvents.ts", () => ({
  notifyChatMessage: vi.fn(async () => {}),
}));

vi.mock("../../lib/repositories/notifications.ts", () => ({
  markChatNotificationsRead: vi.fn(async () => {}),
}));

vi.mock("../../lib/auth/session.ts", () => ({
  getCurrentUser: vi.fn(async () => ({
    id: "user-me",
    email: "tariro@example.com",
    user_metadata: { full_name: "Tariro Moyo" },
  })),
}));

const sentRow = {
  id: "message-1",
  workspace_id: "workspace-1",
  user_id: "user-me",
  content: "ask @blessing to call",
  created_at: new Date().toISOString(),
  edited_at: null,
  kind: "text",
  mentions: ["user-blessing"],
  reply_to_id: null,
};

describe("TeamChatPage mentions and commands", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sendChatMessage).mockResolvedValue(sentRow as never);
  });

  function renderChat() {
    return render(<TeamChatPage workspaceId="workspace-1" workspaceName="Harare" />);
  }

  it("offers teammates on @, and sends the mention to the database", async () => {
    const user = userEvent.setup();
    renderChat();

    const composer = await screen.findByLabelText("Chat message");
    await user.type(composer, "ask @bless");

    const option = await screen.findByRole("option", { name: /blessing/i });
    expect(option).toBeTruthy();

    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(composer).toHaveValue("ask @blessing "),
    );

    await user.keyboard("{Enter}");
    await waitFor(() => expect(sendChatMessage).toHaveBeenCalledTimes(1));
    expect(vi.mocked(sendChatMessage).mock.calls[0]?.[1]).toEqual({
      content: "ask @blessing",
      mentions: ["user-blessing"],
      kind: "text",
      replyToId: null,
    });
    expect(notifyChatMessage).toHaveBeenCalledWith(
      expect.objectContaining({ exceptUserIds: ["user-blessing"] }),
    );
  });

  it("lists everyone in the workspace the moment @ is typed", async () => {
    const user = userEvent.setup();
    renderChat();

    const composer = await screen.findByLabelText("Chat message");
    await user.type(composer, "@");

    expect(await screen.findByText("3 in this workspace")).toBeTruthy();
    const list = within(await screen.findByRole("listbox", { name: "Mention a teammate" }));
    for (const name of ["Blessing Ncube", "Rudo Chuma", "Farai Moyo"]) {
      expect(list.getByText(name)).toBeTruthy();
    }
    // You cannot tag yourself, even though the roster lists you.
    expect(list.queryByText("Tariro Moyo")).toBeNull();
  });

  it("finds a teammate by surname and inserts their handle", async () => {
    const user = userEvent.setup();
    renderChat();

    const composer = await screen.findByLabelText("Chat message");
    await user.type(composer, "@ncu");

    expect(await screen.findByRole("option", { name: /blessing ncube/i })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /rudo chuma/i })).toBeNull();

    await user.keyboard("{Enter}");
    await waitFor(() => expect(composer).toHaveValue("@blessing "));
  });

  it("says so when nobody matches, instead of showing nothing", async () => {
    const user = userEvent.setup();
    renderChat();

    const composer = await screen.findByLabelText("Chat message");
    await user.type(composer, "@zzz");

    expect(await screen.findByText(/No teammate matches/i)).toBeTruthy();
  });

  it("turns /shout into a loud message instead of sending the command", async () => {
    const user = userEvent.setup();
    renderChat();

    const composer = await screen.findByLabelText("Chat message");
    await user.type(composer, "/shout site visit cancelled");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(sendChatMessage).toHaveBeenCalledTimes(1));
    expect(vi.mocked(sendChatMessage).mock.calls[0]?.[1]).toEqual({
      content: "site visit cancelled",
      mentions: [],
      kind: "shout",
      replyToId: null,
    });
  });

  it("offers commands while their name is typed, and explains a mistake", async () => {
    const user = userEvent.setup();
    renderChat();

    const composer = await screen.findByLabelText("Chat message");
    await user.type(composer, "/sh");
    expect(await screen.findByRole("option", { name: /shout/i })).toBeTruthy();

    await user.clear(composer);
    await user.type(composer, "/nope");
    await user.keyboard("{Enter}");

    expect(await screen.findByText(/Unknown command \/nope/i)).toBeTruthy();
    expect(sendChatMessage).not.toHaveBeenCalled();
  });

  it("asks for the text a command needs instead of posting the bare command", async () => {
    const user = userEvent.setup();
    renderChat();

    const composer = await screen.findByLabelText("Chat message");
    await user.type(composer, "/me");
    await user.keyboard("{Enter}");

    expect(await screen.findByText(/\/me needs a message/i)).toBeTruthy();
    expect(sendChatMessage).not.toHaveBeenCalled();
  });

  it("shows the command reference for /help without posting anything", async () => {
    const user = userEvent.setup();
    renderChat();

    const composer = await screen.findByLabelText("Chat message");
    await user.type(composer, "/help");
    await user.keyboard("{Enter}");

    expect(await screen.findByText("Chat commands")).toBeTruthy();
    expect(await screen.findByText("/shout Site visit is cancelled")).toBeTruthy();
    expect(sendChatMessage).not.toHaveBeenCalled();
  });
});
