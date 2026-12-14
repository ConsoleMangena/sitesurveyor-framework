import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

const isTauri = vi.fn(() => false);
const invokeShell = vi.fn();

vi.mock("@/lib/desktop/tauri", () => ({
  isTauri: () => isTauri(),
  invokeShell: (...args: unknown[]) => invokeShell(...args),
}));

import WorkbenchLauncher from "./WorkbenchLauncher";

function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{`${location.pathname}${location.search}`}</p>;
}

function renderLauncher() {
  return render(
    <MemoryRouter initialEntries={["/workspace"]}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              <LocationProbe />
              <WorkbenchLauncher />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  isTauri.mockReturnValue(false);
  localStorage.clear();
});

describe("WorkbenchLauncher", () => {
  it("is not offered in a browser, which has no Sandbox to open", () => {
    // The page ships in the desktop app only, so a browser must not be shown a
    // button that could only fail: no control, and no route to navigate to.
    renderLauncher();

    expect(screen.queryByRole("button", { name: /Sandbox/ })).not.toBeInTheDocument();
    expect(invokeShell).not.toHaveBeenCalled();
    expect(screen.getByTestId("location").textContent).toBe("/workspace");
  });

  it("asks the desktop shell for its engine window without navigating", async () => {
    isTauri.mockReturnValue(true);
    renderLauncher();

    fireEvent.click(screen.getByRole("button", { name: /Sandbox/ }));

    await waitFor(() => expect(invokeShell).toHaveBeenCalledWith("workbench_open"));
    // The shell's window is the destination: the page must not navigate too.
    expect(screen.getByTestId("location").textContent).toBe("/workspace");
  });
});
