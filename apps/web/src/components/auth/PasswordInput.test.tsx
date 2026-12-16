import { useState, type FormEvent } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PasswordInput } from "./PasswordInput";

/** Controlled stand-in for how the auth forms drive the field. */
function ControlledPassword() {
  const [value, setValue] = useState("");
  return (
    <PasswordInput
      id="account-password"
      aria-label="Password"
      autoComplete="current-password"
      value={value}
      onChange={(event) => setValue(event.target.value)}
    />
  );
}

describe("PasswordInput", () => {
  it("puts a reveal control inside the field and links it to the input", () => {
    render(<PasswordInput id="account-password" aria-label="Password" />);

    const input = screen.getByLabelText("Password");
    const reveal = screen.getByRole("button", { name: "Show password" });

    expect(input).toHaveAttribute("type", "password");
    expect(reveal).toHaveAttribute("type", "button");
    expect(reveal).toHaveAttribute("aria-controls", "account-password");
    expect(reveal).toHaveAttribute("aria-pressed", "false");
    // The button sits inside the input's own box, after it in focus order.
    expect(input.compareDocumentPosition(reveal)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(input.parentElement).toContainElement(reveal);
  });

  it("switches type, pressed state and name without losing the value", () => {
    render(<ControlledPassword />);

    const input = screen.getByLabelText("Password");
    fireEvent.change(input, { target: { value: "correct horse" } });

    fireEvent.click(screen.getByRole("button", { name: "Show password" }));

    expect(input).toHaveAttribute("type", "text");
    expect(input).toHaveValue("correct horse");
    expect(input).toHaveAttribute("autocomplete", "current-password");
    const hide = screen.getByRole("button", { name: "Hide password" });
    expect(hide).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(hide);

    expect(input).toHaveAttribute("type", "password");
    expect(input).toHaveValue("correct horse");
    expect(screen.getByRole("button", { name: "Show password" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("never submits the form it sits in", () => {
    const onSubmit = vi.fn((event: FormEvent) => event.preventDefault());

    render(
      <form onSubmit={onSubmit}>
        <PasswordInput id="account-password" aria-label="Password" />
        <button type="submit">Sign in</button>
      </form>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Show password" }));

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps focus on the field when the input is the focused control", () => {
    render(<PasswordInput id="account-password" aria-label="Password" />);

    const input = screen.getByLabelText("Password");
    input.focus();
    expect(input).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Show password" }));

    expect(input).toHaveAttribute("type", "text");
    expect(input).toHaveFocus();
  });

  it("gives the reveal a 40×40 hit area and a visible focus ring", () => {
    render(<PasswordInput id="account-password" aria-label="Password" />);

    const reveal = screen.getByRole("button", { name: "Show password" });

    expect(reveal.className).toContain("size-10");
    expect(reveal.className).toContain("focus-visible:ring-[3px]");
  });
  it("forwards a ref to the input so a form can focus the field", () => {
    const ref = { current: null as HTMLInputElement | null };
    render(<PasswordInput id="account-password" aria-label="Password" ref={ref} />);

    expect(ref.current).toBe(screen.getByLabelText("Password"));
    expect(ref.current?.tagName).toBe("INPUT");
  });
});
