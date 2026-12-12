import { describe, expect, it, vi } from "vitest";

import { fireEvent, render, screen } from "@testing-library/react";

import SurveyTypePicker from "./SurveyTypePicker.tsx";

import { SURVEY_CATEGORY_OPTIONS } from "../../lib/surveys/labels.ts";

const SHORT: Record<string, string> = {
  water: "Water",
  minerals: "Minerals",
  soil: "Soil",
  hazard: "Hazard",
};

describe("SurveyTypePicker", () => {
  it("renders the four types as plain pills with the selected one checked", () => {
    render(<SurveyTypePicker value="hazard" onChange={vi.fn()} />);
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(SURVEY_CATEGORY_OPTIONS.length);
    for (const [i, option] of SURVEY_CATEGORY_OPTIONS.entries()) {
      expect(radios[i]).toHaveTextContent(SHORT[option.id]);
      expect(radios[i]).toHaveAttribute("aria-checked", option.id === "hazard" ? "true" : "false");
    }
  });

  it("has no dropdown, search box or explanatory text", () => {
    render(<SurveyTypePicker value="water" onChange={vi.fn()} />);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByPlaceholderText(/Search survey types/)).toBeNull();
    expect(screen.queryByText(/produces/)).toBeNull();
    expect(screen.queryByText(/borehole targets/i)).toBeNull();
    expect(screen.queryByText(/deposit systems/i)).toBeNull();
  });

  it("calls onChange with the picked id", () => {
    const onChange = vi.fn();
    render(<SurveyTypePicker value="water" onChange={onChange} />);
    fireEvent.click(screen.getByRole("radio", { name: /Minerals/ }));
    expect(onChange).toHaveBeenCalledWith("minerals");
  });

  it("disables every pill when told to", () => {
    render(<SurveyTypePicker value="water" onChange={vi.fn()} disabled />);
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio).toBeDisabled();
    }
  });

  it("offers Open Sandbox as a separate button when a handler is given", () => {
    render(<SurveyTypePicker value="water" onChange={vi.fn()} onOpenSandbox={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Open Sandbox/ })).toBeTruthy();
    // It is an action, not a fifth category option.
    expect(screen.getAllByRole("radio")).toHaveLength(SURVEY_CATEGORY_OPTIONS.length);
  });

  it("opens the sandbox without changing the selected survey type", () => {
    const onOpenSandbox = vi.fn();
    const onChange = vi.fn();
    render(<SurveyTypePicker value="water" onChange={onChange} onOpenSandbox={onOpenSandbox} />);
    fireEvent.click(screen.getByRole("button", { name: /Open Sandbox/ }));
    expect(onOpenSandbox).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("radio", { name: /Water/ })).toHaveAttribute("aria-checked", "true");
  });

  it("hides Open Sandbox when no handler is given", () => {
    render(<SurveyTypePicker value="water" onChange={vi.fn()} />);
    expect(screen.queryByText("Open Sandbox")).toBeNull();
  });
});
