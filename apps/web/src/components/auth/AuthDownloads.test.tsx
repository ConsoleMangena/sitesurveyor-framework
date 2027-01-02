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
  it("points the Windows action at the mirror and offers it while unanswered", () => {
    render(<AuthDownloads msixUrl={MSIX} verify={false} />);

    const link = screen.getByRole("link", { name: /download for windows/i });
    expect(link).toHaveAttribute("href", MSIX);
    expect(link).toHaveAttribute("download", "SiteSurveyor_2.3.0_x64.msix");
    // Nothing has been checked, so nothing is claimed.
    expect(screen.queryByText(/not published yet/i)).not.toBeInTheDocument();
  });

  it("leaves the paper to its own page", () => {
    render(<AuthDownloads msixUrl={MSIX} verify={false} />);

    // The sign-in screen offers the installer and nothing else: no second
    // download beside it, and no PDF in the row.
    expect(screen.queryByText(/white paper/i)).not.toBeInTheDocument();
    expect(document.querySelector("a[href$='.pdf']")).toBeNull();
  });

  it("badges the Windows download with the Windows mark", () => {
    render(<AuthDownloads msixUrl={MSIX} verify={false} />);

    const link = screen.getByRole("link", { name: /download for windows/i });
    const mark = link.querySelector("svg");

    // The platform is legible from the mark before the label is read, so the
    // artwork has to be inside the link, ahead of the text.
    expect(mark).not.toBeNull();
    expect(link.firstElementChild).toBe(mark);
    // Decorative: "Download for Windows" already says it out loud.
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(mark).toHaveAttribute("viewBox", "0 0 88 88");
    expect(mark?.querySelectorAll("path")).toHaveLength(1);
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

  it("renders nothing when the build has no mirror", () => {
    const fetchMock = stubFetch(ok());
    const { container } = render(<AuthDownloads msixUrl={null} verify />);

    // No installer to offer means no row: an empty one would still draw the
    // border and read as a page that failed to load.
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByText(/not published yet/i)).not.toBeInTheDocument();
    // No URL, no probe.
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
