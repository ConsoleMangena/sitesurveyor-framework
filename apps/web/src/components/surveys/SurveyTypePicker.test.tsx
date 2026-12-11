import { describe, expect, it, vi } from "vitest";

import { fireEvent, render, screen, within } from "@testing-library/react";

import SurveyTypePicker from "./SurveyTypePicker.tsx";

import { SURVEY_CATEGORY_OPTIONS } from "../../lib/surveys/labels.ts";

function openPicker(onChange = vi.fn()) {
  render(<SurveyTypePicker value="water" onChange={onChange} />);
  const trigger = screen.getByRole("combobox", { name: "Choose the survey type" });
  fireEvent.click(trigger);
  return { trigger, onChange };
}

describe("SurveyTypePicker", () => {
  it("shows the selected type on the trigger", () => {
    render(<SurveyTypePicker value="hazard" onChange={vi.fn()} />);
    const trigger = screen.getByRole("combobox", { name: "Choose the survey type" });
    expect(trigger).toHaveTextContent("Hazard");
  });

  it("prefixes the trigger label when asked", () => {
    render(<SurveyTypePicker value="water" onChange={vi.fn()} triggerPrefix="Process:" />);
    expect(screen.getByRole("combobox")).toHaveTextContent("Process: Water");
  });

  it("lists every survey type with its blurb and output when opened", () => {
    openPicker();
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(SURVEY_CATEGORY_OPTIONS.length);
    for (const option of SURVEY_CATEGORY_OPTIONS) {
      const item = options.find((el) => el.textContent?.includes(option.blurb));
      expect(item, `option for ${option.id}`).toBeTruthy();
    }
    // The selected type carries a check mark.
    expect(within(options[0]).getByLabelText("Selected")).toBeTruthy();
  });

  it("calls onChange with the picked id and closes", () => {
    const onChange = vi.fn();
    openPicker(onChange);
    const options = screen.getAllByRole("option");
    const minerals = options.find((el) => el.textContent?.includes("Mineral exploration"));
    fireEvent.click(minerals as HTMLElement);
    expect(onChange).toHaveBeenCalledWith("minerals");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });

  it("narrows the list as the user searches", () => {
    openPicker();
    const input = screen.getByPlaceholderText("Search survey types…");
    fireEvent.change(input, { target: { value: "prospectivity" } });
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("Mineral exploration & prospectivity");
  });

  it("shows an empty state when nothing matches the search", () => {
    openPicker();
    const input = screen.getByPlaceholderText("Search survey types…");
    fireEvent.change(input, { target: { value: "zzzz-no-such-survey" } });
    expect(screen.getByText("No survey type matches that search.")).toBeTruthy();
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });

  it("disables the trigger when told to", () => {
    render(<SurveyTypePicker value="water" onChange={vi.fn()} disabled />);
    expect(screen.getByRole("combobox")).toBeDisabled();
  });

  it("offers Open Sandbox after the survey types when a handler is given", () => {
    render(<SurveyTypePicker value="water" onChange={vi.fn()} onOpenSandbox={vi.fn()} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Choose the survey type" }));
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(SURVEY_CATEGORY_OPTIONS.length + 1);
    expect(options[options.length - 1]).toHaveTextContent("Open Sandbox");
  });

  it("opens the sandbox without changing the selected survey type", () => {
    const onOpenSandbox = vi.fn();
    const onChange = vi.fn();
    render(<SurveyTypePicker value="water" onChange={onChange} onOpenSandbox={onOpenSandbox} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Choose the survey type" }));
    fireEvent.click(screen.getByText("Open Sandbox"));
    expect(onOpenSandbox).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    // The trigger still shows the chosen type — a sandbox trip is not a selection.
    expect(screen.getByRole("combobox")).toHaveTextContent("Water");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });

  it("hides Open Sandbox when no handler is given", () => {
    openPicker();
    expect(screen.queryByText("Open Sandbox")).toBeNull();
  });
});
