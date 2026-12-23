import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";

import { NavIcon } from "./navIcons";

describe("NavIcon", () => {
  it("gives the Sandbox the engine's own logo instead of a glyph", () => {
    const { container } = render(<NavIcon icon="sandbox" />);

    const mark = container.querySelector("img");
    expect(mark).toHaveAttribute("src", "/rustengine-icon.png");
    // The nav row's label already reads "Sandbox", so the mark is decorative —
    // it must not be announced a second time.
    expect(mark).toHaveAttribute("alt", "");
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector("svg")).toBeNull();
  });

  it("keeps the satellite for the admin's EO Surveys", () => {
    // The Sandbox used to borrow this glyph; it now has its own mark, and the
    // satellite stays with the one thing it names.
    const { container } = render(<NavIcon icon="satellite" />);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("still falls back to a glyph for an unknown key", () => {
    const { container } = render(<NavIcon icon="not-a-real-icon" />);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });
});
