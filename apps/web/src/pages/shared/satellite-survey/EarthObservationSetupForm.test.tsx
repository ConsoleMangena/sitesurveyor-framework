import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

import EarthObservationSetupForm from "./EarthObservationSetupForm.tsx";
import { initialForm } from "./model.ts";
import { buildZip, syntheticShp } from "../../../test-support/shapefileZip.ts";

const surveySurfaceAreaKm2 = vi.fn();
const createJob = vi.fn();
const isTauri = vi.fn(() => false);
const invokeShell = vi.fn();

// The Sandbox opens in either host: the shell gives it a window over the local
// engine, the browser gives it the `/workbench` route over a hosted one. Only
// the transport differs, so both are exercised here.
vi.mock("@/lib/desktop/tauri", () => ({
  isTauri: () => isTauri(),
  invokeShell: (...args: unknown[]) => invokeShell(...args),
}));

vi.mock("../../../lib/repositories/satelliteSurveys.ts", () => ({
  surveySurfaceAreaKm2: (...args: unknown[]) => surveySurfaceAreaKm2(...args),
}));


vi.mock("../../../lib/repositories/jobs.ts", () => ({
  createJob: (...args: unknown[]) => createJob(...args),
}));

const MEASURED_KM2 = 668.4;

/** Where the router ended up, so a browser open can be observed. */
function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{`${location.pathname}${location.search}`}</p>;
}

function renderForm(props: Partial<React.ComponentProps<typeof EarthObservationSetupForm>> = {}) {
  return render(
    <MemoryRouter initialEntries={["/workspace/earth-observation"]}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              <LocationProbe />
              <EarthObservationSetupForm
      workspaceId="11111111-1111-1111-1111-111111111111"
      values={initialForm()}
      onChange={vi.fn()}
      onCreateSurvey={vi.fn()}
      projectContextId="project-1"
      projectName="Project One"
      busy={false}
      queueing={false}
                footprint={null}
                footprintLoading={false}
                {...props}
              />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe("Earth Observation survey creation", () => {
  beforeEach(() => {
    surveySurfaceAreaKm2.mockReset();
    surveySurfaceAreaKm2.mockResolvedValue(MEASURED_KM2);
    createJob.mockReset();
    createJob.mockResolvedValue({
      id: "survey-1",
      title: "Masvingo Groundwater Siting",
      description: "",
      location: null,
      job_type: null,
      status: "planned",
      project_id: "project-1",
      project_name: "Project One",
    });
    isTauri.mockReturnValue(false);
    invokeShell.mockReset();
    invokeShell.mockResolvedValue(null);
  });

  it("opens a project-only survey form without the legacy job picker", () => {
    renderForm();
    expect(screen.getByRole("heading", { name: "New Earth Observation survey" })).toBeInTheDocument();
    expect(screen.getByText("Project One")).toBeInTheDocument();
    expect(screen.getByLabelText(/survey name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/latitude/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/longitude/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/observation extent/i)).toBeInTheDocument();
    expect(screen.queryByText(/create new job/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/project jobs/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /select job/i })).not.toBeInTheDocument();
  });

  it("shows how much ground the specification covers, and that it is free", async () => {
    renderForm();
    await waitFor(() =>
      expect(screen.getByText(/668 km² \(66,840 ha\)/)).toBeInTheDocument(),
    );
    expect(screen.getByText(/Earth Observation analysis is free/i)).toBeInTheDocument();
    // The create button carries no price, because a survey has none.
    expect(
      screen.getByRole("button", { name: /^create & open survey$/i }),
    ).toBeInTheDocument();
  });

  it("records the specification on the survey it creates", async () => {
    const onCreateSurvey = vi.fn();
    renderForm({ onCreateSurvey });
    fireEvent.change(screen.getByLabelText(/survey name/i), {
      target: { value: "Masvingo Groundwater Siting" },
    });
    fireEvent.change(screen.getByLabelText(/latitude/i), { target: { value: "-19.5" } });
    fireEvent.change(screen.getByLabelText(/longitude/i), { target: { value: "29.85" } });
    fireEvent.change(screen.getByLabelText(/observation extent/i), { target: { value: "0.23" } });
    fireEvent.click(screen.getByRole("button", { name: /create & open survey/i }));

    await waitFor(() => expect(createJob).toHaveBeenCalledTimes(1));
    const [, input] = createJob.mock.calls[0];
    expect(JSON.parse((input as { description: string }).description)).toEqual({
      category: "water",
      latitude: -19.5,
      longitude: 29.85,
      halfDeg: 0.23,
    });
    expect(onCreateSurvey).toHaveBeenCalledWith(expect.objectContaining({ id: "survey-1", project_id: "project-1" }));
  });

  it("offers the Sandbox from a project on the web too", () => {
    renderForm({ projectContextId: null, projectName: undefined });
    expect(screen.getByRole("button", { name: /Open Sandbox/ })).toBeInTheDocument();
    expect(screen.getByText(/the Sandbox needs no project/i)).toBeInTheDocument();
  });

  it("adds the Sandbox to the survey-type picker on the web", () => {
    renderForm();
    expect(screen.getAllByRole("radio").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Open Sandbox/ })).toBeInTheDocument();
  });

  it("takes the browser to the Sandbox route, carrying the typed place", async () => {
    localStorage.clear();
    renderForm();

    fireEvent.click(screen.getByRole("button", { name: /Open Sandbox/ }));

    // The Sandbox is the project's view, so the project rides along with the
    // place; the place is still what puts the AOI on the map.
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toContain("/workbench?projectId=project-1"),
    );
    const sandboxRoute = screen.getByTestId("location").textContent ?? "";
    expect(sandboxRoute).toContain("lat=-19.50487");
    expect(sandboxRoute).toContain("lon=29.84598");
    const search = screen.getByTestId("location").textContent ?? "";
    expect(search).toContain("lon=29.84598");
    expect(search).toContain("halfDeg=0.12");
    // The engine window and the browser route read the same handoff.
    expect(invokeShell).not.toHaveBeenCalled();
  });

  it("opens the Sandbox from the desktop shell, carrying the typed place", async () => {
    isTauri.mockReturnValue(true);
    localStorage.clear();
    renderForm({ projectContextId: null, projectName: undefined });

    fireEvent.click(screen.getByRole("button", { name: /Open Sandbox/ }));

    await waitFor(() => expect(invokeShell).toHaveBeenCalledWith("workbench_open"));
    // The shell keeps one named window; the place travels as a one-shot handoff.
    expect(JSON.parse(localStorage.getItem("wb:handoff-aoi") ?? "null")).toMatchObject({
      lat: -19.50487,
      lon: 29.84598,
      halfDeg: 0.12,
    });
  });

  it("requires a project context instead of showing a project or survey picker", () => {
    renderForm({ projectContextId: null, projectName: undefined });
    expect(screen.queryByLabelText("Project")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/survey name/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /create.*survey/i })).not.toBeInTheDocument();
    expect(screen.getByText("Open Earth Observation from a project")).toBeInTheDocument();
    expect(createJob).not.toHaveBeenCalled();
  });

  it("keeps project-launched creation attached and returns to Earth Observation", async () => {
    const onNavigate = vi.fn();
    renderForm({ onNavigate });
    fireEvent.click(screen.getByRole("button", { name: "Back to project" }));
    expect(onNavigate).toHaveBeenCalledWith("projects", { projectId: "project-1", tab: "earthObservation" });
    fireEvent.change(screen.getByLabelText(/survey name/i), { target: { value: "Project survey" } });
    fireEvent.click(screen.getByRole("button", { name: /create & open survey/i }));
    await waitFor(() => expect(createJob).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ project_id: "project-1" })));
  });

  it("will not create a survey the engine could not read", async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText(/survey name/i), { target: { value: "Somewhere unreachable" } });
    fireEvent.change(screen.getByLabelText(/latitude/i), { target: { value: "60" } });
    fireEvent.change(screen.getByLabelText(/longitude/i), { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: /create & open survey/i }));
    expect(await screen.findByText(/outside the coverage the engine can read/i)).toBeInTheDocument();
    expect(createJob).not.toHaveBeenCalled();
  });
});

describe("AOI definition method", () => {
  it("hides the coordinate fields when shapefile upload is selected and applies the parsed bbox", async () => {
    renderForm();
    expect(screen.getByLabelText(/latitude/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: /shapefile upload/i }));
    expect(screen.queryByLabelText(/latitude/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/longitude/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/observation extent/i)).not.toBeInTheDocument();

    const zip = await buildZip(
      "aoi.shp",
      syntheticShp({ west: 29.5, south: -19.8, east: 30.2, north: -19.2 }),
      8,
    );
    const file = new File([zip.slice().buffer as ArrayBuffer], "my-aoi.zip", {
      type: "application/zip",
    });
    fireEvent.change(screen.getByLabelText(/shapefile of the area/i), {
      target: { files: [file] },
    });

    expect(await screen.findByText("my-aoi.zip")).toBeInTheDocument();
    expect(screen.getByText(/W 29\.50000/)).toBeInTheDocument();
    // The coordinate fields stay hidden — the methods are mutually exclusive.
    expect(screen.queryByLabelText(/latitude/i)).not.toBeInTheDocument();
  });

  it("blocks creation in shapefile mode until a shapefile is uploaded", async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText(/survey name/i), { target: { value: "Shp survey" } });
    fireEvent.click(screen.getByRole("radio", { name: /shapefile upload/i }));
    fireEvent.click(screen.getByRole("button", { name: /create & open survey/i }));
    expect(await screen.findByText(/upload a shapefile of the area/i)).toBeInTheDocument();
    expect(createJob).not.toHaveBeenCalled();
  });
});

describe("Setup panels", () => {
  it("folds the area panel but keeps the centre and extent on its header", () => {
    renderForm();
    expect(screen.getByLabelText(/latitude/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /area to be analysed/i }));

    // The inputs are gone; the answer is not — the header still states the place.
    expect(screen.queryByLabelText(/latitude/i)).not.toBeInTheDocument();
    expect(screen.getByText("-19.50487, 29.84598 ±0.12°")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /area to be analysed/i }));

    expect(screen.getByLabelText(/latitude/i)).toBeInTheDocument();
    expect(screen.queryByText("-19.50487, 29.84598 ±0.12°")).not.toBeInTheDocument();
  });

  it("takes the feeds control away with the feeds it edits", () => {
    renderForm();
    expect(screen.getByRole("button", { name: /customize feeds/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /earth observation data inputs/i }));

    expect(screen.queryByRole("button", { name: /customize feeds/i })).not.toBeInTheDocument();
    expect(screen.queryByText("Active feeds:")).not.toBeInTheDocument();
  });
});
