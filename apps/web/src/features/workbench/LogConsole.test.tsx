/**
 * The output console under the script editor: one stream carrying the engine's
 * job chatter and whatever a script printed, plus the Script filter that tells
 * them apart.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import LogConsole from "./LogConsole";
import { useWorkbenchStore } from "./workbench-store";

describe("LogConsole", () => {
  beforeEach(() => {
    useWorkbenchStore.setState({
      log: ["engine ready", "fetch started", "!! script failed to compile"],
      logSources: ["engine", "engine", "script"],
      job: null,
    });
  });

  it("shows every line, whatever wrote it, until the filter is asked for", () => {
    render(<LogConsole />);
    expect(screen.getByText("engine ready")).toBeTruthy();
    expect(screen.getByText("fetch started")).toBeTruthy();
    expect(screen.getByText("!! script failed to compile")).toBeTruthy();
    expect(screen.getByText("3 lines")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Script" })).toHaveProperty(
      "ariaPressed",
      "false",
    );
  });

  it("keeps only what a script printed when the Script filter is on", async () => {
    const user = userEvent.setup();
    render(<LogConsole />);

    await user.click(screen.getByRole("button", { name: "Script" }));

    expect(screen.getByText("!! script failed to compile")).toBeTruthy();
    expect(screen.queryByText("engine ready")).toBeNull();
    expect(screen.queryByText("fetch started")).toBeNull();
    // The count follows the filter, so a run that printed one line says so.
    expect(screen.getByText("1 lines")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Script" })).toHaveProperty(
      "ariaPressed",
      "true",
    );
  });

  it("counts a line with no recorded source as the workspace's own", async () => {
    // A log set by hand carries no sources; those lines are not script output.
    useWorkbenchStore.setState({ log: ["seeded", "printed"], logSources: [] });
    const user = userEvent.setup();
    render(<LogConsole />);

    expect(screen.getByText("seeded")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Script" }));
    expect(screen.queryByText("seeded")).toBeNull();
    expect(screen.queryByText("printed")).toBeNull();
  });

  it("says what the filter found nothing rather than showing the engine's hint", async () => {
    useWorkbenchStore.setState({
      log: ["engine ready"],
      logSources: ["engine"],
    });
    const user = userEvent.setup();
    render(<LogConsole />);

    await user.click(screen.getByRole("button", { name: "Script" }));
    expect(
      screen.getByText("No script output yet — run a script and what it prints appears here."),
    ).toBeTruthy();
  });

  it("offers a fold-away control only when the rail supplies one", async () => {
    const { unmount } = render(<LogConsole />);
    expect(screen.queryByRole("button", { name: "Hide output" })).toBeNull();
    unmount();

    const onCollapse = vi.fn();
    render(<LogConsole onCollapse={onCollapse} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Hide output" }));
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it("drops the line count in a narrow rail but keeps the filter and the fold", () => {
    const onCollapse = vi.fn();
    render(<LogConsole narrow onCollapse={onCollapse} />);

    expect(screen.queryByText("3 lines")).toBeNull();
    expect(screen.getByRole("button", { name: "Script" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hide output" })).toBeTruthy();
    // The lines themselves are untouched — the count was the only casualty.
    expect(screen.getByText("engine ready")).toBeTruthy();
  });
});
