import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PasswordInput } from "./password-input";

describe("PasswordInput", () => {
  it("links the reveal control to its input and exposes its pressed state", () => {
    render(<PasswordInput id="account-password" aria-label="Password" />);

    const input = screen.getByLabelText("Password");
    const reveal = screen.getByRole("button", { name: "Show password" });

    expect(input).toHaveAttribute("type", "password");
    expect(reveal).toHaveAttribute("aria-controls", "account-password");
    expect(reveal).toHaveAttribute("aria-pressed", "false");
    expect(reveal.className).toContain("h-9");
    expect(reveal.className).toContain("w-9");

    fireEvent.click(reveal);

    expect(input).toHaveAttribute("type", "text");
    expect(reveal).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Hide password" })).toBe(reveal);
  });

  it("keeps the input before the reveal control in focus order", () => {
    render(<PasswordInput aria-label="Password" />);
    const input = screen.getByLabelText("Password");
    const reveal = screen.getByRole("button", { name: "Show password" });

    expect(input.compareDocumentPosition(reveal)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(reveal).toHaveAttribute("aria-controls", input.id);
  });
});
