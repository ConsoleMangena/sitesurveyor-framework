import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { WorkbenchSection } from "./WorkbenchSection.tsx";

describe("WorkbenchSection", () => {
  it("folds the block and keeps its readout on the header line", () => {
    render(
      <WorkbenchSection title="Legend" count={2} summary="2 symbols · drape">
        <p>Band rows</p>
      </WorkbenchSection>,
    );

    const toggle = screen.getByRole("button", { name: /legend/i });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Band rows")).toBeInTheDocument();
    // Open, the block says it in full; the one-line readout is for the fold.
    expect(screen.queryByText("2 symbols · drape")).not.toBeInTheDocument();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Band rows")).not.toBeInTheDocument();
    expect(screen.getByText("2 symbols · drape")).toBeInTheDocument();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Band rows")).toBeInTheDocument();
    expect(screen.queryByText("2 symbols · drape")).not.toBeInTheDocument();
  });

  it("counts the block in a chip and keeps a header control outside the heading", () => {
    render(
      <WorkbenchSection
        title="Candidate attributes"
        count={4}
        actions={<button type="button">Close the attribute table</button>}
      >
        <p>Rows</p>
      </WorkbenchSection>,
    );

    expect(screen.getByText("4")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /candidate attributes/i })).toBeInTheDocument();
    // A second control in the row must not fold the block along with it.
    fireEvent.click(screen.getByRole("button", { name: /close the attribute table/i }));
    expect(screen.getByText("Rows")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /candidate attributes/i })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });
});
