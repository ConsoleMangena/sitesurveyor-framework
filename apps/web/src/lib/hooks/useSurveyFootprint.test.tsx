import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { useState } from "react";

import { useSurveyFootprint } from "./useSurveyFootprint.ts";

const surveySurfaceAreaKm2 = vi.fn();

vi.mock("../repositories/satelliteSurveys.ts", () => ({
  surveySurfaceAreaKm2: (...args: unknown[]) => surveySurfaceAreaKm2(...args),
}));

/** A caller that re-renders for reasons of its own, with the same specification. */
function Station({ latitude }: { latitude: number }) {
  const [, setTick] = useState(0);
  const { footprint, loading } = useSurveyFootprint({
    categories: ["water"],
    halfDeg: 0.12,
    latitude,
  });

  return (
    <div>
      <span data-testid="area">{footprint ? footprint.surfaceAreaKm2 : "none"}</span>
      <span data-testid="loading">{loading ? "loading" : "idle"}</span>
      <button type="button" onClick={() => setTick((tick) => tick + 1)}>
        rerender
      </button>
    </div>
  );
}

describe("useSurveyFootprint", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    surveySurfaceAreaKm2.mockReset();
  });

  async function settle() {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
  }

  it("measures the ground once the specification has stopped changing", async () => {
    surveySurfaceAreaKm2.mockResolvedValue(668.4);
    render(<Station latitude={-19.5} />);

    await settle();

    expect(surveySurfaceAreaKm2).toHaveBeenCalledTimes(1);
    expect(surveySurfaceAreaKm2).toHaveBeenCalledWith({ halfDeg: 0.12, latitude: -19.5 });
    expect(screen.getByTestId("area").textContent).toBe("668.4");
    expect(screen.getByTestId("loading").textContent).toBe("idle");
  });

  it("does not measure twice when the caller re-renders with the same specification", async () => {
    surveySurfaceAreaKm2.mockResolvedValue(668.4);
    render(<Station latitude={-19.5} />);

    await settle();
    await act(async () => {
      screen.getByRole("button", { name: "rerender" }).click();
    });
    await settle();

    expect(surveySurfaceAreaKm2).toHaveBeenCalledTimes(1);
  });

  it("measures again when the specification changes", async () => {
    surveySurfaceAreaKm2.mockResolvedValue(668.4);
    const { rerender } = render(<Station latitude={-19.5} />);

    await settle();
    rerender(<Station latitude={-20.1} />);
    await settle();

    expect(surveySurfaceAreaKm2).toHaveBeenCalledTimes(2);
  });

  it("reports no footprint when the platform cannot measure the ground", async () => {
    surveySurfaceAreaKm2.mockResolvedValue(null);
    render(<Station latitude={-19.5} />);

    await settle();

    expect(screen.getByTestId("area").textContent).toBe("none");
    expect(screen.getByTestId("loading").textContent).toBe("idle");
  });

  it("reports no footprint rather than failing when the call throws", async () => {
    surveySurfaceAreaKm2.mockRejectedValue(new Error("offline"));
    render(<Station latitude={-19.5} />);

    await settle();

    expect(screen.getByTestId("area").textContent).toBe("none");
  });
});
