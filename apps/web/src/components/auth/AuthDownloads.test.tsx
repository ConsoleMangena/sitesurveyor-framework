import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import AuthDownloads from "./AuthDownloads";

const MSIX =
  "https://project.supabase.co/storage/v1/object/public/downloads/v2.3.0/SiteSurveyor_2.3.0_x64.msix";

function stubFetch(answer: Response | Error) {
  const fetchMock = vi.fn(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function ok() {
  return new Response(null, { status: 200 });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AuthDownloads", () => {
  it("offers the white paper out of the app's own bundle", () => {
    render(<AuthDownloads msixUrl={null} />);

    const link = screen.getByRole("link", { name: /download white paper/i });
    expect(link).toHaveAttribute("href", "/paper/sitesurveyor-preprint.pdf");
    // The served file keeps the repo's name; the download is named for a reader.
    expect(link).toHaveAttribute("download", "SiteSurveyor-white-paper.pdf");
  });

  it("points the Windows action at the mirror and offers it while unanswered", () => {
    render(<AuthDownloads msixUrl={MSIX} verify={false} />);

    const link = screen.getByRole("link", { name: /download for windows/i });
    expect(link).toHaveAttribute("href", MSIX);
    expect(link).toHaveAttribute("download", "SiteSurveyor_2.3.0_x64.msix");
    // Nothing has been checked, so nothing is claimed.
    expect(screen.queryByText(/not published yet/i)).not.toBeInTheDocument();
  });

  it("keeps the Windows action when the bucket has the object", async () => {
    const fetchMock = stubFetch(ok());
    render(<AuthDownloads msixUrl={MSIX} verify />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0]).toEqual([
      MSIX,
      expect.objectContaining({ method: "HEAD" }),
    ]);
    expect(screen.getByRole("link", { name: /download for windows/i })).toBeInTheDocument();
    expect(screen.queryByText(/not published yet/i)).not.toBeInTheDocument();
  });

  it("replaces the Windows action with a note on a definitive 404", async () => {
    stubFetch(new Response(null, { status: 404 }));
    render(<AuthDownloads msixUrl={MSIX} verify />);

    // A missing object answers a public bucket URL with a 404-shaped body, so
    // the button would have downloaded a JSON error page.
    expect(await screen.findByText(/not published yet/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /download for windows/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /download white paper/i })).toBeInTheDocument();
  });

  it("keeps the Windows action when the probe cannot answer", async () => {
    const fetchMock = stubFetch(new TypeError("Failed to fetch"));
    render(<AuthDownloads msixUrl={MSIX} verify />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // Offline, CORS or a proxy: hiding a download we could not check is worse
    // than offering one that may be there.
    expect(screen.getByRole("link", { name: /download for windows/i })).toBeInTheDocument();
    expect(screen.queryByText(/not published yet/i)).not.toBeInTheDocument();
  });

  it("offers only the paper when the build has no mirror", () => {
    const fetchMock = stubFetch(ok());
    render(<AuthDownloads msixUrl={null} verify />);

    expect(screen.getByRole("link", { name: /download white paper/i })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /download for windows/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/not published yet/i)).not.toBeInTheDocument();
    // No URL, no probe.
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
