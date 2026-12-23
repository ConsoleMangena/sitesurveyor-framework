import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import LinearLoader from "./LinearLoader";

/**
 * The template's loader, asserted where it differs from a spinner: it is one
 * status with a label, its bar is decorative, and it can pin itself to the top
 * of the window the way Mantis's `Loader` does.
 */
describe("LinearLoader", () => {
  it("is a status with a label, not a decorative ring", () => {
    render(<LinearLoader />);

    const status = screen.getByRole("status");
    expect(status).toHaveAccessibleName("Loading");
    expect(status).toHaveAttribute("aria-live", "polite");
    // The bar carries no meaning of its own; the status does the talking.
    expect(status.querySelector('[aria-hidden="true"]')).not.toBeNull();
  });

  it("pins to the top only when asked", () => {
    // Two renders, not a rerender: React keeps the same node, so a reference
    // taken before the update would show the new class on both sides.
    const inline = render(<LinearLoader />);
    expect(inline.container.firstElementChild).not.toHaveClass(
      "mantis-progress--fixed",
    );

    const pinned = render(<LinearLoader fixed />);
    expect(pinned.container.firstElementChild).toHaveClass(
      "mantis-progress--fixed",
    );
  });

  it("can announce what is actually happening", () => {
    render(<LinearLoader label="Signing in" />);

    expect(screen.getByRole("status")).toHaveAccessibleName("Signing in");
  });
});
